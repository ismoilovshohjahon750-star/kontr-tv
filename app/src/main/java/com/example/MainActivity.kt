package com.example

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.WifiTethering
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.server.ServerUiState
import com.example.ui.theme.CtBlue
import com.example.ui.theme.MyApplicationTheme
import com.example.ui.theme.ObsidianBg
import com.example.ui.theme.ObsidianSurface
import com.example.ui.theme.TOrange
import com.example.ui.theme.TacticalGold
import com.example.ui.theme.TacticalGreen

class MainActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    enableEdgeToEdge()

    setContent {
      MyApplicationTheme {
        DustDuelHostScreen()
      }
    }

    window.decorView.post { hideSystemBarsIfVisible() }
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      window.decorView.post { hideSystemBarsIfVisible() }
    }
  }

  private fun hideSystemBarsIfVisible() {
    val insets = ViewCompat.getRootWindowInsets(window.decorView)
    val barsVisible = insets == null || insets.isVisible(WindowInsetsCompat.Type.systemBars())
    if (!barsVisible) return
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.systemBarsBehavior =
      WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    controller.hide(WindowInsetsCompat.Type.systemBars())
  }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun DustDuelHostScreen(vm: DustDuelViewModel = viewModel()) {
  val serverState by vm.serverState.collectAsStateWithLifecycle()
  val showLanDialog by vm.showLanDialog.collectAsStateWithLifecycle()
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  var webViewRef by remember { mutableStateOf<WebView?>(null) }
  var loadedUrl by remember { mutableStateOf("") }

  DisposableEffect(lifecycleOwner, webViewRef) {
    val wv = webViewRef
    val observer = LifecycleEventObserver { _, event ->
      when (event) {
        Lifecycle.Event.ON_RESUME -> {
          wv?.onResume()
          wv?.evaluateJavascript("window.DustDuelBridge && window.DustDuelBridge.onHostResume && window.DustDuelBridge.onHostResume();", null)
        }
        Lifecycle.Event.ON_PAUSE,
        Lifecycle.Event.ON_STOP -> {
          wv?.evaluateJavascript("window.DustDuelBridge && window.DustDuelBridge.onHostPause && window.DustDuelBridge.onHostPause();", null)
          wv?.onPause()
        }
        else -> Unit
      }
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose {
      lifecycleOwner.lifecycle.removeObserver(observer)
    }
  }

  BackHandler(enabled = showLanDialog || webViewRef != null) {
    if (showLanDialog) {
      vm.setShowLanDialog(false)
    } else {
      webViewRef?.evaluateJavascript(
        "(function(){ return window.DustDuelBridge ? window.DustDuelBridge.handleBack() : false; })();"
      ) { result ->
        if (result != "true") {
          (context as? ComponentActivity)?.moveTaskToBack(true)
        }
      }
    }
  }

  Box(
    modifier =
      Modifier.fillMaxSize()
        .background(ObsidianBg)
  ) {
    if (serverState.isRunning && serverState.localGameUrl.isNotEmpty()) {
      AndroidView(
        modifier = Modifier.fillMaxSize().testTag("game_webview"),
        factory = { ctx ->
          WebView(ctx).apply {
            layoutParams =
              ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
              )
            setBackgroundColor(android.graphics.Color.parseColor("#0A0E17"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            webChromeClient =
              object : WebChromeClient() {
                override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
                  if (consoleMessage.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    Log.e(
                      "DustDuelWeb",
                      "${consoleMessage.message()} (${consoleMessage.sourceId()}:${consoleMessage.lineNumber()})",
                    )
                  }
                  return super.onConsoleMessage(consoleMessage)
                }
              }
            webViewClient =
              object : WebViewClient() {
                override fun onReceivedError(
                  view: WebView?,
                  request: WebResourceRequest?,
                  error: WebResourceError?,
                ) {
                  if (request?.isForMainFrame == true) {
                    Log.e("DustDuelWeb", "Main frame load error: ${error?.description}")
                  }
                }

                override fun onRenderProcessGone(
                  view: WebView?,
                  detail: RenderProcessGoneDetail?,
                ): Boolean {
                  Log.w("DustDuelWeb", "WebView renderer gone (didCrash=${detail?.didCrash()}), reloading")
                  loadedUrl = ""
                  if (serverState.localGameUrl.isNotEmpty()) {
                    view?.loadUrl(serverState.localGameUrl)
                    loadedUrl = serverState.localGameUrl
                  }
                  return true
                }
              }
            webViewRef = this
          }
        },
        update = { webView ->
          webViewRef = webView
          if (loadedUrl != serverState.localGameUrl) {
            loadedUrl = serverState.localGameUrl
            webView.loadUrl(serverState.localGameUrl)
          }
        },
        onRelease = { webView ->
          if (webViewRef === webView) webViewRef = null
          webView.destroy()
        },
      )
    } else {
      Column(
        modifier = Modifier.align(Alignment.Center),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        CircularProgressIndicator(color = MaterialTheme.colorScheme.primary)
        Text(
          text = stringResource(R.string.starting_server_msg),
          color = MaterialTheme.colorScheme.onBackground,
          style = MaterialTheme.typography.bodyLarge,
        )
      }
    }

    // Floating LAN Pairing Pill centered cleanly along the bottom seam
    Surface(
      modifier =
        Modifier.align(Alignment.BottomCenter)
          .windowInsetsPadding(WindowInsets.safeDrawing)
          .padding(bottom = 12.dp)
          .minimumInteractiveComponentSize()
          .clip(RoundedCornerShape(999.dp))
          .clickable { vm.setShowLanDialog(true) }
          .testTag("lan_info_button"),
      color = ObsidianSurface.copy(alpha = 0.84f),
      shape = RoundedCornerShape(999.dp),
      border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.4f)),
      tonalElevation = 6.dp,
    ) {
      Row(
        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Icon(
          imageVector = Icons.Rounded.WifiTethering,
          contentDescription = stringResource(R.string.lan_pill_cd),
          tint = MaterialTheme.colorScheme.primary,
          modifier = Modifier.size(16.dp),
        )
        Text(
          text = stringResource(R.string.lan_pill_label, serverState.roomCode),
          color = MaterialTheme.colorScheme.onSurface,
          fontSize = 11.sp,
          fontWeight = FontWeight.Bold,
          letterSpacing = 0.8.sp,
        )
      }
    }

    if (showLanDialog) {
      LanPairingDialog(
        serverState = serverState,
        onDismiss = { vm.setShowLanDialog(false) },
        onCopyUrl = {
          val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
          cm.setPrimaryClip(ClipData.newPlainText("DustDuelURL", serverState.lanControllerUrl))
          Toast.makeText(context, context.getString(R.string.url_copied_toast), Toast.LENGTH_SHORT)
            .show()
        },
        onShare = {
          val intent =
            Intent(Intent.ACTION_SEND).apply {
              type = "text/plain"
              putExtra(Intent.EXTRA_SUBJECT, context.getString(R.string.share_setup_subject))
              putExtra(Intent.EXTRA_TEXT, vm.buildShareText())
            }
          context.startActivity(Intent.createChooser(intent, null))
        },
      )
    }
  }
}

@Composable
private fun LanPairingDialog(
  serverState: ServerUiState,
  onDismiss: () -> Unit,
  onCopyUrl: () -> Unit,
  onShare: () -> Unit,
) {
  Dialog(onDismissRequest = onDismiss) {
    Surface(
      modifier = Modifier.widthIn(max = 520.dp).fillMaxWidth(),
      shape = RoundedCornerShape(20.dp),
      color = ObsidianSurface,
      border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
      tonalElevation = 8.dp,
    ) {
      Column(
        modifier = Modifier.padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            text = stringResource(R.string.lan_sheet_title),
            fontSize = 14.sp,
            fontWeight = FontWeight.ExtraBold,
            letterSpacing = 1.2.sp,
            color = MaterialTheme.colorScheme.primary,
          )
          IconButton(
            onClick = onDismiss,
            modifier = Modifier.minimumInteractiveComponentSize().testTag("close_lan_dialog"),
          ) {
            Icon(
              imageVector = Icons.Rounded.Close,
              contentDescription = stringResource(R.string.close_action),
              tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }

        Text(
          text = stringResource(R.string.lan_sheet_subtitle),
          fontSize = 13.sp,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        Row(
          modifier =
            Modifier.fillMaxWidth()
              .clip(RoundedCornerShape(12.dp))
              .background(ObsidianBg)
              .padding(14.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(
              text = stringResource(R.string.room_code_label),
              fontSize = 10.sp,
              fontWeight = FontWeight.Bold,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
              text = serverState.roomCode,
              fontSize = 28.sp,
              fontWeight = FontWeight.Black,
              letterSpacing = 4.sp,
              color = TacticalGold,
            )
          }
          Column(
            horizontalAlignment = Alignment.End,
            verticalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            SlotStatusBadge(
              label = stringResource(R.string.p1_slot_label),
              paired = serverState.p1Paired,
              accent = CtBlue,
            )
            SlotStatusBadge(
              label = stringResource(R.string.p2_slot_label),
              paired = serverState.p2Paired,
              accent = TOrange,
            )
          }
        }

        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Text(
            text = stringResource(R.string.controller_url_label),
            fontSize = 10.sp,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Text(
            text = serverState.lanControllerUrl,
            fontSize = 13.sp,
            fontFamily = FontFamily.Monospace,
            color = MaterialTheme.colorScheme.primary,
          )
        }

        Spacer(modifier = Modifier.height(2.dp))

        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Button(
            onClick = onCopyUrl,
            modifier = Modifier.weight(1f).minimumInteractiveComponentSize().testTag("copy_lan_url_button"),
            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primary),
          ) {
            Icon(
              imageVector = Icons.Rounded.ContentCopy,
              contentDescription = null,
              modifier = Modifier.size(16.dp),
            )
            Spacer(modifier = Modifier.size(6.dp))
            Text(text = stringResource(R.string.copy_url_action), fontWeight = FontWeight.Bold)
          }

          OutlinedButton(
            onClick = onShare,
            modifier =
              Modifier.weight(1f).minimumInteractiveComponentSize().testTag("share_standalone_button"),
          ) {
            Icon(
              imageVector = Icons.Rounded.Share,
              contentDescription = null,
              modifier = Modifier.size(16.dp),
            )
            Spacer(modifier = Modifier.size(6.dp))
            Text(text = stringResource(R.string.share_standalone_action), fontWeight = FontWeight.Bold)
          }
        }
      }
    }
  }
}

@Composable
private fun SlotStatusBadge(label: String, paired: Boolean, accent: Color) {
  Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Box(
      modifier =
        Modifier.size(8.dp)
          .clip(CircleShape)
          .background(if (paired) TacticalGreen else accent.copy(alpha = 0.45f))
    )
    Text(
      text = "$label · ${if (paired) stringResource(R.string.slot_paired) else stringResource(R.string.slot_waiting)}",
      fontSize = 12.sp,
      fontWeight = FontWeight.SemiBold,
      color = if (paired) TacticalGreen else MaterialTheme.colorScheme.onSurfaceVariant,
    )
  }
}
