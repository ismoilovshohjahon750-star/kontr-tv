/**
 * Dust Duel 3D — Cloud (Render) & LAN Node.js + Express + WebSocket Server
 * Serves the 2-player split-screen 3D game to PC/TV browsers and pairs mobile
 * controllers across any Wi-Fi or mobile internet network via a shared Room Code.
 */

const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const app = express();
app.set('trust proxy', 1);

// Serve self-contained ./public for Render deploys, falling back to Android assets during local dev
const localPublic = path.join(__dirname, 'public');
const androidWebAssets = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'web');
const webRoot = fs.existsSync(path.join(localPublic, 'index.html')) ? localPublic : androidWebAssets;

app.use(
  express.static(webRoot, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html') || filePath.endsWith('game.js')) {
        res.setHeader('Cache-Control', 'no-store');
      }
    },
  })
);

function getLanIp() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(nets)) {
    const lower = name.toLowerCase();
    const priority = lower.startsWith('eth')
      ? 0
      : lower.startsWith('wlan') || lower.startsWith('wi-fi')
      ? 1
      : lower.startsWith('en')
      ? 2
      : 5;
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        candidates.push({ priority, address: net.address });
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.address || '127.0.0.1';
}

const envCode = String(process.env.ROOM_CODE || '').trim().toUpperCase().slice(0, 4);
const roomCode = /^[A-Z0-9]{4}$/.test(envCode)
  ? envCode
  : String(Math.floor(1000 + Math.random() * 9000));
const lanIp = getLanIp();

function isLoopbackHost(host) {
  if (!host) return true;
  const hostname = host.split(':')[0].toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '0.0.0.0';
}

function resolveBaseUrlFromHeaders(headers, fallbackProtocol = 'http') {
  const envUrl = String(process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (envUrl) return envUrl;

  const host = headers['x-forwarded-host'] || headers.host;
  const protoHeader = String(headers['x-forwarded-proto'] || fallbackProtocol).split(',')[0].trim();
  if (host && !isLoopbackHost(host)) {
    return `${protoHeader || 'https'}://${host}`;
  }
  return `http://${lanIp}:${PORT}`;
}

function buildControllerUrl(baseUrl) {
  return `${baseUrl}/controller.html?room=${roomCode}`;
}

const tvClients = new Set();
let p1Controller = null;
let p2Controller = null;
let lastTvPhase = 'lobby';

app.get('/controller', (_req, res) => {
  res.sendFile(path.join(webRoot, 'controller.html'));
});

app.get('/favicon.ico', (_req, res) => {
  res.status(204).end();
});

app.get('/health', (_req, res) => {
  res.status(200).json({
    ok: true,
    roomCode,
    tvConnected: tvClients.size,
    p1Paired: Boolean(p1Controller),
    p2Paired: Boolean(p2Controller),
  });
});

app.get('/api/room', (req, res) => {
  const baseUrl = resolveBaseUrlFromHeaders(req.headers, req.protocol);
  res.json({
    roomCode,
    controllerUrl: buildControllerUrl(baseUrl),
    p1Paired: Boolean(p1Controller),
    p2Paired: Boolean(p2Controller),
  });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function sendJson(ws, payload) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastSlotStatus() {
  const msg = {
    type: 'slot_status',
    p1: Boolean(p1Controller),
    p2: Boolean(p2Controller),
  };
  wss.clients.forEach((client) => sendJson(client, msg));
}

function releaseSlot(ws) {
  let changed = false;
  if (p1Controller === ws) {
    p1Controller = null;
    changed = true;
  }
  if (p2Controller === ws) {
    p2Controller = null;
    changed = true;
  }
  return changed;
}

wss.on('connection', (ws, req) => {
  ws.role = 'unknown';
  ws.playerSlot = 0;
  ws.clientId = '';
  ws.isAlive = true;
  ws.upgradeBaseUrl = resolveBaseUrlFromHeaders(req.headers, 'http');

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  sendJson(ws, { type: 'room_hint', roomCode });
  sendJson(ws, { type: 'slot_status', p1: Boolean(p1Controller), p2: Boolean(p2Controller) });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    switch (msg.type) {
      case 'ping': {
        sendJson(ws, { type: 'pong', ts: msg.ts || Date.now() });
        break;
      }

      case 'register_tv': {
        ws.role = 'tv';
        tvClients.add(ws);
        sendJson(ws, {
          type: 'room_info',
          roomCode,
          controllerUrl: buildControllerUrl(ws.upgradeBaseUrl),
        });
        sendJson(ws, { type: 'slot_status', p1: Boolean(p1Controller), p2: Boolean(p2Controller) });
        break;
      }

      case 'join_controller': {
        const code = String(msg.roomCode || '').trim().toUpperCase();
        const player = Number(msg.player);
        const clientId = String(msg.clientId || '').trim();
        if (code !== roomCode) {
          sendJson(ws, { type: 'join_error', message: 'Invalid Room Code. Check the main screen.' });
          return;
        }

        if (player === 1) {
          const sameClientReconnecting = clientId && p1Controller && p1Controller.clientId === clientId;
          if (p1Controller && p1Controller !== ws && !sameClientReconnecting) {
            sendJson(ws, { type: 'join_error', message: 'Player 1 slot is already occupied.' });
            return;
          }
          if (sameClientReconnecting && p1Controller !== ws) {
            try { p1Controller.terminate(); } catch {}
          }
          if (p2Controller === ws) p2Controller = null;
          p1Controller = ws;
        } else if (player === 2) {
          const sameClientReconnecting = clientId && p2Controller && p2Controller.clientId === clientId;
          if (p2Controller && p2Controller !== ws && !sameClientReconnecting) {
            sendJson(ws, { type: 'join_error', message: 'Player 2 slot is already occupied.' });
            return;
          }
          if (sameClientReconnecting && p2Controller !== ws) {
            try { p2Controller.terminate(); } catch {}
          }
          if (p1Controller === ws) p1Controller = null;
          p2Controller = ws;
        } else {
          return;
        }

        ws.role = 'controller';
        ws.playerSlot = player;
        ws.clientId = clientId;
        sendJson(ws, { type: 'joined', player, roomCode });
        sendJson(ws, { type: 'game_state', phase: lastTvPhase });
        broadcastSlotStatus();
        break;
      }

      case 'leave_controller': {
        const changed = releaseSlot(ws);
        ws.playerSlot = 0;
        ws.role = 'unknown';
        if (changed) broadcastSlotStatus();
        break;
      }

      case 'input': {
        if (String(msg.roomCode || '').toUpperCase() !== roomCode) return;
        if (ws.playerSlot !== 1 && ws.playerSlot !== 2) return;
        msg.player = ws.playerSlot;
        const serialized = JSON.stringify(msg);
        tvClients.forEach((tv) => {
          if (tv.readyState === 1) tv.send(serialized);
        });
        break;
      }

      case 'game_control': {
        if (String(msg.roomCode || '').toUpperCase() !== roomCode) return;
        if (ws.playerSlot !== 1 && ws.playerSlot !== 2) return;
        msg.player = ws.playerSlot;
        const serialized = JSON.stringify(msg);
        tvClients.forEach((tv) => {
          if (tv.readyState === 1) tv.send(serialized);
        });
        break;
      }

      case 'game_state': {
        if (ws.role !== 'tv') return;
        if (msg.phase) lastTvPhase = String(msg.phase);
        const serialized = JSON.stringify(msg);
        wss.clients.forEach((client) => {
          if (client.role === 'controller' && client.readyState === 1) {
            client.send(serialized);
          }
        });
        break;
      }
    }
  });

  ws.on('close', () => {
    tvClients.delete(ws);
    if (releaseSlot(ws)) broadcastSlotStatus();
  });
});

// Keep WebSocket connections alive across Render proxy idle timeouts
const heartbeatTimer = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) {
      tvClients.delete(ws);
      const changed = releaseSlot(ws);
      ws.terminate();
      if (changed) broadcastSlotStatus();
      return;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {}
  });
}, 25000);

wss.on('close', () => clearInterval(heartbeatTimer));

process.on('SIGTERM', () => {
  clearInterval(heartbeatTimer);
  wss.close(() => {
    server.close(() => process.exit(0));
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const previewBase = resolveBaseUrlFromHeaders({}, 'http');
  console.log(`\nDust Duel 3D Server listening on 0.0.0.0:${PORT}`);
  console.log(`  Game Arena:     ${previewBase}/`);
  console.log(`  Phone Gamepad:  ${buildControllerUrl(previewBase)}`);
  console.log(`  Shared Room:    ${roomCode}\n`);
});
