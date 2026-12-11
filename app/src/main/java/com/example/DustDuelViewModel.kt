package com.example

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.server.LocalGameServer
import com.example.server.ServerUiState
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class DustDuelViewModel(application: Application) : AndroidViewModel(application) {

  private val server = LocalGameServer(application.applicationContext)

  val serverState: StateFlow<ServerUiState> = server.uiState

  private val _showLanDialog = MutableStateFlow(false)
  val showLanDialog: StateFlow<Boolean> = _showLanDialog.asStateFlow()

  init {
    viewModelScope.launch(Dispatchers.IO) {
      runCatching {
        val webViewDir = File(application.applicationInfo.dataDir, "app_webview")
        listOf("variations_seed", "variations_seed_new", "variations_stamp").forEach { name ->
          val f = File(webViewDir, name)
          if (f.exists()) f.delete()
        }
      }
      server.start()
    }
  }

  fun setShowLanDialog(show: Boolean) {
    _showLanDialog.value = show
  }

  fun buildShareText(): String {
    val s = serverState.value
    return "Join Dust Duel 3D on your phone browser:\n" +
      "URL: ${s.lanControllerUrl}\n" +
      "Room Code: ${s.roomCode}"
  }

  override fun onCleared() {
    server.stop()
    super.onCleared()
  }
}
