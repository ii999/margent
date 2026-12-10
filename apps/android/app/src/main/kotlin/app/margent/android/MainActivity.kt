package app.margent.android

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.core.graphics.ColorUtils
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.margent.android.reader.ReaderSession
import app.margent.android.reader.ReaderTransport
import app.margent.android.ui.AppViewModel
import app.margent.android.ui.MargentRoot
import app.margent.android.ui.theme.MargentTheme
import kotlinx.coroutines.flow.MutableStateFlow

class MainActivity : ComponentActivity() {
  private val viewModel: AppViewModel by viewModels()

  private val backCallback = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() {
      val ui = viewModel.uiState.value
      when {
        ui.scanning -> viewModel.showScanner(false)
        ui.showingComputers -> viewModel.showComputers(false)
        ui.session != null -> {
          val readerState = ui.session.state.value
          if (readerState.phase == ReaderSession.Phase.Live) {
            when {
              readerState.hasModal -> ui.session.dismissModal()
              readerState.route.startsWith("/read/") -> ui.session.navigateLibrary()
            }
          }
        }
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Keep library content out of Android Recents previews (native on API 33+).
    setRecentsScreenshotEnabled(false)

    // Never allow saved WebView state or residual cookies across cold starts.
    ReaderSession.purgeWebViewStorage()

    viewModel.onOpenExternal = { url -> openExternalUrl(url) }
    onBackPressedDispatcher.addCallback(this, backCallback)

    if (savedInstanceState == null) {
      viewModel.restore()
    }
    handleDebugPairingIntent(intent)

    setContent {
      MargentTheme {
        val ui by viewModel.uiState.collectAsStateWithLifecycle()
        val session = ui.session
        val readerStateFlow = session?.state ?: EmptyReaderState
        val readerState by readerStateFlow.collectAsStateWithLifecycle()
        val systemDark = isSystemInDarkTheme()

        // Keep predictive back enabled synchronously only when an in-app back destination is visible.
        LaunchedEffect(
          ui.scanning,
          ui.showingComputers,
          session,
          readerState.phase,
          readerState.hasModal,
          readerState.route,
        ) {
          backCallback.isEnabled =
            ui.scanning ||
              ui.showingComputers ||
              (
                session != null &&
                  readerState.phase == ReaderSession.Phase.Live &&
                  (readerState.hasModal || readerState.route.startsWith("/read/"))
                )
        }

        // Sync status bar and navigation bar icon contrast to the reader's published paper color.
        LaunchedEffect(session, readerState.phase, readerState.pageColor, systemDark) {
          val useLightBars = if (
            session != null &&
            readerState.phase == ReaderSession.Phase.Live &&
            readerState.pageColor != null
          ) {
            ColorUtils.calculateLuminance(readerState.pageColor!!) >= 0.5
          } else {
            !systemDark
          }
          val controller = WindowCompat.getInsetsController(window, window.decorView)
          controller.isAppearanceLightStatusBars = useLightBars
          controller.isAppearanceLightNavigationBars = useLightBars
        }

        MargentRoot(
          viewModel = viewModel,
          onOpenSettings = { openAppSettings() },
        )
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    handleDebugPairingIntent(intent)
  }

  override fun onResume() {
    super.onResume()
    viewModel.onForegroundChanged(true)
  }

  override fun onPause() {
    viewModel.onForegroundChanged(false)
    super.onPause()
  }

  override fun onDestroy() {
    viewModel.onOpenExternal = null
    super.onDestroy()
  }

  private fun openExternalUrl(url: String) {
    val trimmed = url.trim()
    if (!ReaderTransport.isAllowedExternalUrl(trimmed)) return
    val uri = Uri.parse(trimmed)
    val intent = Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (uri.scheme.equals("http", ignoreCase = true) || uri.scheme.equals("https", ignoreCase = true)) {
      intent.addCategory(Intent.CATEGORY_BROWSABLE)
    }
    runCatching { startActivity(intent) }
  }

  private fun openAppSettings() {
    val intent = Intent(
      Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
      Uri.fromParts("package", packageName, null),
    )
    runCatching { startActivity(intent) }
  }

  private fun handleDebugPairingIntent(intent: Intent?) {
    if (!BuildConfig.DEBUG) return
    val payload = intent?.getStringExtra(EXTRA_DEBUG_PAIRING_CODE) ?: return
    intent.removeExtra(EXTRA_DEBUG_PAIRING_CODE)
    viewModel.scanned(payload)
  }

  companion object {
    private const val EXTRA_DEBUG_PAIRING_CODE = "pairing_code"
    private val EmptyReaderState = MutableStateFlow(ReaderSession.UiState())
  }
}
