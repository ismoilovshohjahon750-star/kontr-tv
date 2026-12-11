package com.example.server

import android.content.Context
import android.util.Base64
import android.util.Log
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.json.JSONObject

data class ServerUiState(
  val isRunning: Boolean = false,
  val port: Int = 8080,
  val roomCode: String = "0000",
  val localGameUrl: String = "",
  val lanControllerUrl: String = "",
  val p1Paired: Boolean = false,
  val p2Paired: Boolean = false,
)

/**
 * Lightweight embedded HTTP + RFC 6455 WebSocket server for Dust Duel.
 * Serves the Three.js game to the local WebView and pairs two mobile browsers
 * on the local Wi-Fi network as wireless gamepads using a 4-digit Room Code.
 */
class LocalGameServer(private val context: Context) {

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private var acceptJob: Job? = null
  private var serverSocket: ServerSocket? = null

  private val roomCode: String = Random.nextInt(1000, 10000).toString()
  private val clients = CopyOnWriteArrayList<WsClient>()
  private var p1Client: WsClient? = null
  private var p2Client: WsClient? = null

  private val _uiState = MutableStateFlow(ServerUiState(roomCode = roomCode))
  val uiState: StateFlow<ServerUiState> = _uiState.asStateFlow()

  fun start() {
    if (acceptJob != null) return

    acceptJob =
      scope.launch {
        try {
          val socket = openServerSocket()
          serverSocket = socket
          val port = socket.localPort
          val lanIp = resolveLanIpv4() ?: "127.0.0.1"

          _uiState.value =
            ServerUiState(
              isRunning = true,
              port = port,
              roomCode = roomCode,
              localGameUrl = "http://127.0.0.1:$port/index.html",
              lanControllerUrl = "http://$lanIp:$port/controller.html?room=$roomCode",
              p1Paired = false,
              p2Paired = false,
            )

          while (!socket.isClosed) {
            val client = socket.accept()
            launch { handleConnection(client) }
          }
        } catch (e: Exception) {
          Log.e(TAG, "Server stopped: ${e.message}")
        }
      }
  }

  fun stop() {
    try {
      serverSocket?.close()
    } catch (_: Exception) {}
    clients.forEach { it.closeQuietly() }
    clients.clear()
    acceptJob?.cancel()
    acceptJob = null
    _uiState.value = _uiState.value.copy(isRunning = false)
  }

  private fun openServerSocket(): ServerSocket {
    return try {
      ServerSocket(8080)
    } catch (_: Exception) {
      ServerSocket(0)
    }
  }

  private fun resolveLanIpv4(): String? {
    return try {
      val candidates = mutableListOf<Pair<Int, String>>()
      val interfaces = Collections.list(NetworkInterface.getNetworkInterfaces())
      for (ni in interfaces) {
        if (!ni.isUp || ni.isLoopback) continue
        val name = ni.name.lowercase()
        val priority =
          when {
            name.startsWith("eth") -> 0
            name.startsWith("wlan") -> 1
            name.startsWith("ap") || name.startsWith("swlan") -> 2
            name.startsWith("tun") || name.startsWith("ppp") || name.startsWith("rmnet") -> 9
            else -> 4
          }
        for (addr in Collections.list(ni.inetAddresses)) {
          if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) {
            candidates.add(priority to addr.hostAddress!!)
          }
        }
      }
      candidates.minByOrNull { it.first }?.second
    } catch (_: Exception) {
      null
    }
  }

  private fun handleConnection(socket: Socket) {
    try {
      socket.tcpNoDelay = true
      val input = BufferedInputStream(socket.getInputStream())
      val output = socket.getOutputStream()

      val requestHeaders = readHttpHeaders(input) ?: run {
        socket.close()
        return
      }

      val requestLine = requestHeaders.firstOrNull() ?: return
      val parts = requestLine.split(" ")
      if (parts.size < 2) {
        socket.close()
        return
      }
      val rawPath = parts[1].substringBefore("?")
      val headerMap = mutableMapOf<String, String>()
      for (i in 1 until requestHeaders.size) {
        val line = requestHeaders[i]
        val idx = line.indexOf(':')
        if (idx > 0) {
          headerMap[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
        }
      }

      val upgrade = headerMap["upgrade"]?.lowercase()
      val wsKey = headerMap["sec-websocket-key"]
      if (upgrade == "websocket" && wsKey != null) {
        performWsHandshake(output, wsKey)
        val wsClient = WsClient(socket, input, output)
        clients.add(wsClient)
        runWsLoop(wsClient)
      } else {
        serveStaticAsset(output, rawPath)
        socket.close()
      }
    } catch (_: Exception) {
      try {
        socket.close()
      } catch (_: Exception) {}
    }
  }

  private fun readHttpHeaders(input: InputStream): List<String>? {
    val lines = mutableListOf<String>()
    val buf = ByteArrayOutputStream()
    var prev = -1
    var total = 0
    while (total < 16384) {
      val b = input.read()
      if (b == -1) return null
      total++
      if (b == '\n'.code) {
        val raw = buf.toString(StandardCharsets.UTF_8.name()).trimEnd('\r')
        buf.reset()
        if (raw.isEmpty()) {
          return if (lines.isEmpty()) null else lines
        }
        lines.add(raw)
      } else {
        buf.write(b)
      }
      prev = b
    }
    return if (lines.isEmpty() || prev == -2) null else lines
  }

  private fun serveStaticAsset(output: OutputStream, rawPath: String) {
    if (rawPath == "/favicon.ico") {
      val header =
        "HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
          .toByteArray(StandardCharsets.UTF_8)
      output.write(header)
      output.flush()
      return
    }

    val assetPath =
      when (rawPath) {
        "/", "/index.html" -> "web/index.html"
        "/style.css" -> "web/style.css"
        "/game.js" -> "web/game.js"
        "/three.min.js" -> "web/three.min.js"
        "/qrcode.min.js" -> "web/qrcode.min.js"
        "/controller", "/controller.html" -> "web/controller.html"
        else -> null
      }

    if (assetPath == null) {
      val body = "404 Not Found".toByteArray(StandardCharsets.UTF_8)
      val header =
        "HTTP/1.1 404 Not Found\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
          .toByteArray(StandardCharsets.UTF_8)
      output.write(header)
      output.write(body)
      output.flush()
      return
    }

    val mime =
      when {
        assetPath.endsWith(".html") -> "text/html; charset=utf-8"
        assetPath.endsWith(".css") -> "text/css; charset=utf-8"
        assetPath.endsWith(".js") -> "application/javascript; charset=utf-8"
        else -> "application/octet-stream"
      }

    val bytes = context.assets.open(assetPath).use { it.readBytes() }
    val header =
      ("HTTP/1.1 200 OK\r\n" +
          "Content-Type: $mime\r\n" +
          "Content-Length: ${bytes.size}\r\n" +
          "Cache-Control: no-store\r\n" +
          "Connection: close\r\n\r\n")
        .toByteArray(StandardCharsets.UTF_8)
    output.write(header)
    output.write(bytes)
    output.flush()
  }

  private fun performWsHandshake(output: OutputStream, wsKey: String) {
    val magic = wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
    val digest = MessageDigest.getInstance("SHA-1").digest(magic.toByteArray(StandardCharsets.UTF_8))
    val accept = Base64.encodeToString(digest, Base64.NO_WRAP)
    val resp =
      ("HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          "Sec-WebSocket-Accept: $accept\r\n\r\n")
        .toByteArray(StandardCharsets.UTF_8)
    output.write(resp)
    output.flush()
  }

  private fun runWsLoop(client: WsClient) {
    try {
      // Send initial room hint and slot status to new client
      client.sendJson(
        JSONObject().apply {
          put("type", "room_hint")
          put("roomCode", roomCode)
        }
      )
      client.sendJson(buildSlotStatusJson())

      while (!client.socket.isClosed) {
        val frame = readWsFrame(client.input) ?: break
        when (frame.opcode) {
          0x8 -> break // Close
          0x9 -> client.sendPong(frame.payload) // Ping
          0x1 -> handleWsMessage(client, String(frame.payload, StandardCharsets.UTF_8))
        }
      }
    } catch (_: Exception) {
      // Connection closed
    } finally {
      onClientDisconnected(client)
    }
  }

  private fun handleWsMessage(client: WsClient, rawJson: String) {
    val msg = try {
      JSONObject(rawJson)
    } catch (_: Exception) {
      return
    }
    when (msg.optString("type")) {
      "ping" -> {
        client.sendJson(JSONObject().apply { put("type", "pong") })
      }
      "register_tv" -> {
        client.role = ClientRole.TV
        client.sendJson(
          JSONObject().apply {
            put("type", "room_info")
            put("roomCode", roomCode)
            put("controllerUrl", _uiState.value.lanControllerUrl)
          }
        )
        client.sendJson(buildSlotStatusJson())
      }
      "join_controller" -> {
        val code = msg.optString("roomCode").trim().uppercase()
        val player = msg.optInt("player", 0)
        if (code != roomCode) {
          client.sendJson(
            JSONObject().apply {
              put("type", "join_error")
              put("message", "Invalid Room Code. Check the TV screen.")
            }
          )
          return
        }
        synchronized(this) {
          if (player == 1) {
            if (p1Client != null && p1Client != client) {
              client.sendJson(
                JSONObject().apply {
                  put("type", "join_error")
                  put("message", "Player 1 slot is already occupied.")
                }
              )
              return
            }
            if (p2Client == client) p2Client = null
            p1Client = client
            client.role = ClientRole.CONTROLLER
            client.playerSlot = 1
          } else if (player == 2) {
            if (p2Client != null && p2Client != client) {
              client.sendJson(
                JSONObject().apply {
                  put("type", "join_error")
                  put("message", "Player 2 slot is already occupied.")
                }
              )
              return
            }
            if (p1Client == client) p1Client = null
            p2Client = client
            client.role = ClientRole.CONTROLLER
            client.playerSlot = 2
          } else {
            return
          }
        }
        client.sendJson(
          JSONObject().apply {
            put("type", "joined")
            put("player", player)
            put("roomCode", roomCode)
          }
        )
        broadcastSlotStatus()
      }
      "leave_controller" -> {
        synchronized(this) {
          if (p1Client == client) p1Client = null
          if (p2Client == client) p2Client = null
          client.playerSlot = 0
        }
        broadcastSlotStatus()
      }
      "input" -> {
        if (msg.optString("roomCode") != roomCode) return
        val slot = client.playerSlot
        if (slot != 1 && slot != 2) return
        // Ensure trusted player slot
        msg.put("player", slot)
        val payload = msg.toString()
        for (c in clients) {
          if (c.role == ClientRole.TV) {
            c.sendText(payload)
          }
        }
      }
      "game_control" -> {
        if (msg.optString("roomCode") != roomCode) return
        val slot = client.playerSlot
        if (slot != 1 && slot != 2) return
        msg.put("player", slot)
        val payload = msg.toString()
        for (c in clients) {
          if (c.role == ClientRole.TV) {
            c.sendText(payload)
          }
        }
      }
      "game_state" -> {
        if (client.role != ClientRole.TV) return
        val payload = msg.toString()
        for (c in clients) {
          if (c.role == ClientRole.CONTROLLER) {
            c.sendText(payload)
          }
        }
      }
    }
  }

  private fun onClientDisconnected(client: WsClient) {
    clients.remove(client)
    var changed = false
    synchronized(this) {
      if (p1Client == client) {
        p1Client = null
        changed = true
      }
      if (p2Client == client) {
        p2Client = null
        changed = true
      }
    }
    client.closeQuietly()
    if (changed) {
      broadcastSlotStatus()
    }
  }

  private fun buildSlotStatusJson(): JSONObject {
    val p1 = p1Client != null
    val p2 = p2Client != null
    _uiState.value = _uiState.value.copy(p1Paired = p1, p2Paired = p2)
    return JSONObject().apply {
      put("type", "slot_status")
      put("p1", p1)
      put("p2", p2)
    }
  }

  private fun broadcastSlotStatus() {
    val json = buildSlotStatusJson().toString()
    for (c in clients) {
      c.sendText(json)
    }
  }

  private fun readExact(input: InputStream, len: Int): ByteArray {
    val data = ByteArray(len)
    var offset = 0
    while (offset < len) {
      val r = input.read(data, offset, len - offset)
      if (r == -1) throw EOFException("Stream ended")
      offset += r
    }
    return data
  }

  private fun readWsFrame(input: InputStream): WsFrame? {
    val b0 = input.read()
    if (b0 == -1) return null
    val b1 = input.read()
    if (b1 == -1) return null

    val opcode = b0 and 0x0F
    val masked = (b1 and 0x80) != 0
    var payloadLen = (b1 and 0x7F).toLong()

    if (payloadLen == 126L) {
      val ext = readExact(input, 2)
      payloadLen = (((ext[0].toInt() and 0xFF) shl 8) or (ext[1].toInt() and 0xFF)).toLong()
    } else if (payloadLen == 127L) {
      val ext = readExact(input, 8)
      var len = 0L
      for (i in 0 until 8) {
        len = (len shl 8) or (ext[i].toLong() and 0xFFL)
      }
      payloadLen = len
    }

    if (payloadLen < 0 || payloadLen > 1024 * 1024) return null

    val maskKey = if (masked) readExact(input, 4) else null
    val payload = readExact(input, payloadLen.toInt())
    if (maskKey != null) {
      for (i in payload.indices) {
        payload[i] = (payload[i].toInt() xor (maskKey[i % 4].toInt() and 0xFF)).toByte()
      }
    }
    return WsFrame(opcode, payload)
  }

  private enum class ClientRole {
    UNKNOWN,
    TV,
    CONTROLLER,
  }

  private data class WsFrame(val opcode: Int, val payload: ByteArray)

  private class WsClient(
    val socket: Socket,
    val input: InputStream,
    private val output: OutputStream,
  ) {
    var role: ClientRole = ClientRole.UNKNOWN
    var playerSlot: Int = 0
    private val writeLock = Any()

    fun sendJson(obj: JSONObject) = sendText(obj.toString())

    fun sendText(text: String) {
      sendFrame(0x1, text.toByteArray(StandardCharsets.UTF_8))
    }

    fun sendPong(payload: ByteArray) {
      sendFrame(0xA, payload)
    }

    private fun sendFrame(opcode: Int, payload: ByteArray) {
      synchronized(writeLock) {
        try {
          val header = ByteArrayOutputStream()
          header.write(0x80 or (opcode and 0x0F))
          val len = payload.size
          when {
            len <= 125 -> header.write(len)
            len <= 65535 -> {
              header.write(126)
              header.write((len shr 8) and 0xFF)
              header.write(len and 0xFF)
            }
            else -> {
              header.write(127)
              for (i in 7 downTo 0) {
                header.write(((len.toLong() shr (i * 8)) and 0xFF).toInt())
              }
            }
          }
          output.write(header.toByteArray())
          output.write(payload)
          output.flush()
        } catch (_: Exception) {
          closeQuietly()
        }
      }
    }

    fun closeQuietly() {
      try {
        socket.close()
      } catch (_: Exception) {}
    }
  }

  companion object {
    private const val TAG = "LocalGameServer"
  }
}
