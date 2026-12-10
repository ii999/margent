package app.margent.android.reader

import android.annotation.SuppressLint
import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Color
import android.net.http.SslError
import android.os.Message
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.margent.android.protocol.HostClient
import app.margent.android.protocol.PinnedConnection
import app.margent.android.protocol.UpdateTarget
import app.margent.android.storage.PairedDesktop
import app.margent.android.storage.ReaderPlaceStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The reader for one paired desktop: its pinned connection, its isolated WebView, and the checks
 * that decide whether the view may show. A retired session ignores every late callback.
 */
class ReaderSession(
  private val appContext: Context,
  val desktop: PairedDesktop,
  private val placeStore: ReaderPlaceStore,
  private val isInForeground: () -> Boolean,
  private val onRevoked: (ReaderSession) -> Unit,
  private val onShowComputers: () -> Unit,
  private val onOpenExternal: (String) -> Unit,
) {
  sealed interface Phase {
    data object Checking : Phase
    data object Loading : Phase
    data object Live : Phase
    data object Unreachable : Phase
    data class Incompatible(val target: UpdateTarget) : Phase
    data object IdentityChanged : Phase
    data object Failed : Phase
  }

  data class UiState(
    val phase: Phase = Phase.Checking,
    val pageColor: Int? = null,
    val hasModal: Boolean = false,
    val route: String = "/",
    val localNetworkDenied: Boolean = false,
    val webView: WebView? = null,
  )

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private val endpoint = desktop.parsedEndpoint
    ?: error("Saved desktop ${desktop.pin} lacks a canonical endpoint")
  private val connection = PinnedConnection(endpoint = endpoint, pin = desktop.pin)
  private val client = HostClient(connection)

  private val _state = MutableStateFlow(UiState())
  val state: StateFlow<UiState> = _state.asStateFlow()

  private var transport: ReaderTransport? = null
  private var webViewContext: MutableContextWrapper? = null
  private var retired = false
  private var checkJob: Job? = null
  private var startupJob: Job? = null
  private var lastInsets: InsetsPx? = null

  data class InsetsPx(val top: Int, val right: Int, val bottom: Int, val left: Int)

  /** Binds the active Activity context so WebView dialogs (e.g. HTML `<select>`) have a window token. */
  fun attachActivityContext(activityContext: Context) {
    if (!retired) {
      webViewContext?.baseContext = activityContext
    }
  }

  /** Resets the WebView context back to [appContext] on detach so destroyed Activities are never leaked. */
  fun detachActivityContext() {
    webViewContext?.baseContext = appContext
  }

  fun restoreVisibleIfLive() {
    if (!retired && _state.value.phase == Phase.Live) {
      _state.value.webView?.visibility = View.VISIBLE
    }
  }

  fun start() {
    if (retired) return
    if (_state.value.webView == null) {
      _state.update { it.copy(phase = Phase.Checking) }
    }
    checkJob?.cancel()
    checkJob = scope.launch { checkBeforeLoad() }
  }

  fun retry() {
    if (retired) return
    when (_state.value.phase) {
      is Phase.Unreachable,
      is Phase.Incompatible,
      is Phase.IdentityChanged,
      is Phase.Failed,
      -> {
        if (_state.value.webView == null) {
          _state.update { it.copy(phase = Phase.Checking) }
        }
        start()
      }
      else -> Unit
    }
  }

  fun updateSafeAreaInsets(topPx: Int, rightPx: Int, bottomPx: Int, leftPx: Int) {
    val next = InsetsPx(topPx, rightPx, bottomPx, leftPx)
    lastInsets = next
    transport?.sendSafeAreaInsets(topPx, rightPx, bottomPx, leftPx)
  }

  fun dismissModal() {
    transport?.sendDismissModal()
  }

  fun navigateLibrary() {
    transport?.sendNavigateLibrary()
  }

  /**
   * Flushes the reader's latest position to this desktop before leaving it, bounded by [SAVE_BOUND_MS].
   * Returns whether the desktop acknowledged the save (or no write was needed).
   */
  suspend fun leave(): Boolean {
    if (retired) return true
    val currentTransport = transport ?: return true
    _state.value.webView?.visibility = View.INVISIBLE
    val deadline = SystemClock.elapsedRealtime() + SAVE_BOUND_MS
    val prepared = currentTransport.requestPrepareToClose()
    val prepareFinished = withTimeoutOrNull(SAVE_BOUND_MS) { prepared.await() } != null
    while (
      currentTransport.positionWrite == ReaderTransport.PositionWrite.PENDING &&
      SystemClock.elapsedRealtime() < deadline
    ) {
      delay(50)
    }
    if (!prepareFinished) return false
    return when (currentTransport.positionWrite) {
      ReaderTransport.PositionWrite.SAVED,
      ReaderTransport.PositionWrite.NONE,
      -> true
      ReaderTransport.PositionWrite.PENDING,
      ReaderTransport.PositionWrite.FAILED,
      -> false
    }
  }

  fun retire() {
    if (retired) return
    retired = true
    checkJob?.cancel()
    startupJob?.cancel()
    tearDownWebView()
    connection.invalidate()
    scope.cancel()
  }

  private suspend fun checkBeforeLoad() {
    while (true) {
      val result = client.checkSession(desktop.credential)
      if (retired) return
      if (result is HostClient.Check.Unreachable) {
        if (_state.value.webView != null) return
        _state.update { it.copy(phase = Phase.Unreachable) }
        delay(RETRY_DELAY_MS)
        // A backgrounded app stops polling; `onForegroundChanged(true)` retries on return.
        if (retired || _state.value.phase != Phase.Unreachable || !isInForeground()) return
        continue
      }
      applyCheck(result)
      return
    }
  }

  private fun applyCheck(result: HostClient.Check) {
    when (result) {
      HostClient.Check.Ready -> {
        _state.update { it.copy(localNetworkDenied = false) }
        if (_state.value.webView == null) {
          loadWebView()
        } else if (_state.value.phase != Phase.Live) {
          _state.update { it.copy(phase = Phase.Loading) }
        }
      }
      HostClient.Check.Revoked -> revoke()
      is HostClient.Check.Incompatible -> {
        _state.value.webView?.visibility = View.INVISIBLE
        _state.update { it.copy(phase = Phase.Incompatible(result.target)) }
      }
      HostClient.Check.IdentityChanged -> {
        _state.value.webView?.visibility = View.INVISIBLE
        _state.update { it.copy(phase = Phase.IdentityChanged) }
      }
      is HostClient.Check.Unreachable -> Unit
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun loadWebView() {
    if (retired) return
    if (
      !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
      !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
    ) {
      _state.update { it.copy(phase = Phase.Failed) }
      return
    }
    val bridgeScript = loadBridgeScript(appContext)
    if (bridgeScript == null) {
      _state.update { it.copy(phase = Phase.Failed) }
      return
    }

    _state.update { it.copy(phase = Phase.Loading) }
    ReaderTransport.installServiceWorkerLockdown()
    purgeWebViewStorage()

    val nextTransport = ReaderTransport(
      connection = connection,
      credential = desktop.credential,
      scope = scope,
      onRevoked = { scope.launch { revoke() } },
      onConnectionEvent = { event -> handleConnectionEvent(event) },
      onOpenExternal = { url -> if (!retired) onOpenExternal(url) },
      onThemeColor = { cssColor ->
        if (!retired) {
          val parsed = runCatching { Color.parseColor(cssColor) }.getOrNull()
          if (parsed != null) _state.update { it.copy(pageColor = parsed) }
        }
      },
      onUiState = { route, hasModal ->
        if (!retired) {
          placeStore.setRoute(desktop.pin, route.takeIf { it.startsWith("/read/") })
          _state.update { it.copy(route = route, hasModal = hasModal) }
        }
      },
    )

    val contextWrapper = MutableContextWrapper(appContext)
    webViewContext = contextWrapper

    val view = WebView(contextWrapper).apply {
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
      visibility = View.INVISIBLE
      setBackgroundColor(Color.TRANSPARENT)
      isHorizontalScrollBarEnabled = false
      overScrollMode = View.OVER_SCROLL_NEVER

      settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = false
        @Suppress("DEPRECATION")
        databaseEnabled = false
        cacheMode = WebSettings.LOAD_NO_CACHE
        allowFileAccess = false
        allowContentAccess = false
        setGeolocationEnabled(false)
        setSupportMultipleWindows(false)
        javaScriptCanOpenWindowsAutomatically = false
        mediaPlaybackRequiresUserGesture = true
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      }

      runCatching { CookieManager.getInstance().setAcceptThirdPartyCookies(this, false) }

      clearCache(true)
      clearHistory()
      clearFormData()

      webChromeClient = object : WebChromeClient() {
        override fun onCreateWindow(
          view: WebView?,
          isDialog: Boolean,
          isUserGesture: Boolean,
          resultMsg: Message?,
        ): Boolean = false
      }

      webViewClient = object : WebViewClient() {
        override fun shouldInterceptRequest(
          view: WebView,
          request: WebResourceRequest,
        ): WebResourceResponse = nextTransport.interceptRequest(request)

        override fun shouldOverrideUrlLoading(
          view: WebView,
          request: WebResourceRequest,
        ): Boolean {
          val uri = request.url ?: return true
          if (request.isForMainFrame && ReaderTransport.isLocalUri(uri)) {
            return false
          }
          val raw = uri.toString()
          if (request.hasGesture() && ReaderTransport.isAllowedExternalUrl(raw)) {
            onOpenExternal(raw)
          }
          return true
        }

        override fun onReceivedSslError(
          view: WebView,
          handler: SslErrorHandler,
          error: SslError,
        ) {
          // Certificate errors are unconditionally fatal in WebView.
          handler.cancel()
        }

        override fun onReceivedError(
          view: WebView,
          request: WebResourceRequest,
          error: WebResourceError,
        ) {
          if (retired || view !== _state.value.webView) return
          if (request.isForMainFrame && _state.value.phase != Phase.Live) {
            reloadAfter(Phase.Unreachable)
          }
        }

        override fun onReceivedHttpError(
          view: WebView,
          request: WebResourceRequest,
          errorResponse: WebResourceResponse,
        ) {
          if (retired || view !== _state.value.webView) return
          if (
            request.isForMainFrame &&
            _state.value.phase != Phase.Live &&
            errorResponse.statusCode >= 400 &&
            errorResponse.statusCode != 401
          ) {
            reloadAfter(Phase.Unreachable)
          }
        }

        override fun onRenderProcessGone(
          view: WebView,
          detail: RenderProcessGoneDetail,
        ): Boolean {
          if (view === _state.value.webView && !retired) {
            reloadAfter(Phase.Checking)
          }
          return true
        }
      }
    }

    val allowedOrigins = setOf(ReaderTransport.READER_ORIGIN)
    WebViewCompat.addWebMessageListener(
      view,
      ReaderTransport.BRIDGE_OBJECT_NAME,
      allowedOrigins,
      nextTransport,
    )
    WebViewCompat.addDocumentStartJavaScript(view, bridgeScript, allowedOrigins)

    transport = nextTransport
    _state.update { it.copy(webView = view) }

    val savedRoute = placeStore.route(desktop.pin)
    val startUrl = if (savedRoute != null) {
      "${ReaderTransport.READER_ORIGIN}/#$savedRoute"
    } else {
      "${ReaderTransport.READER_ORIGIN}/"
    }
    view.loadUrl(startUrl)

    startupJob?.cancel()
    startupJob = scope.launch {
      delay(STARTUP_BOUND_MS)
      if (!retired && _state.value.phase == Phase.Loading) {
        reloadAfter(Phase.Unreachable)
      }
    }
  }

  private suspend fun handleConnectionEvent(event: String): Boolean {
    if (retired) return false
    return when (event) {
      "authorize" -> authorize()
      "live" -> {
        startupJob?.cancel()
        _state.value.webView?.visibility = View.VISIBLE
        _state.update { it.copy(phase = Phase.Live) }
        lastInsets?.let { transport?.sendSafeAreaInsets(it.top, it.right, it.bottom, it.left) }
        true
      }
      "offline" -> true
      "revoked" -> {
        scope.launch { confirmRevocation() }
        false
      }
      "computers" -> {
        onShowComputers()
        true
      }
      else -> false
    }
  }

  private suspend fun authorize(): Boolean {
    val result = client.checkSession(desktop.credential)
    if (retired) return false
    when (result) {
      HostClient.Check.Ready -> {
        _state.update { it.copy(localNetworkDenied = false) }
        if (_state.value.phase != Phase.Live && _state.value.phase != Phase.Loading) {
          _state.update { it.copy(phase = Phase.Loading) }
        }
        return isInForeground()
      }
      HostClient.Check.Revoked -> revoke()
      is HostClient.Check.Incompatible -> {
        _state.value.webView?.visibility = View.INVISIBLE
        _state.update { it.copy(phase = Phase.Incompatible(result.target)) }
      }
      HostClient.Check.IdentityChanged -> {
        _state.value.webView?.visibility = View.INVISIBLE
        _state.update { it.copy(phase = Phase.IdentityChanged) }
      }
      is HostClient.Check.Unreachable -> Unit
    }
    return false
  }

  private suspend fun confirmRevocation() {
    if (retired) return
    if (client.checkSession(desktop.credential) == HostClient.Check.Revoked) {
      revoke()
    }
  }

  private fun reloadAfter(next: Phase) {
    tearDownWebView()
    _state.update { it.copy(phase = next, hasModal = false, route = "/") }
    start()
  }

  private fun tearDownWebView() {
    startupJob?.cancel()
    startupJob = null
    transport?.invalidate()
    transport = null
    webViewContext?.baseContext = appContext
    webViewContext = null
    val view = _state.value.webView
    _state.update { it.copy(webView = null) }
    if (view != null) {
      runCatching {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
          WebViewCompat.removeWebMessageListener(view, ReaderTransport.BRIDGE_OBJECT_NAME)
        }
      }
      view.stopLoading()
      // Keep a fail-closed WebViewClient until destroy() completes.
      view.webViewClient = FailClosedWebViewClient
      view.webChromeClient = null
      (view.parent as? ViewGroup)?.removeView(view)
      view.clearHistory()
      view.clearFormData()
      view.clearCache(true)
      view.destroy()
    }
    purgeWebViewStorage()
  }

  private fun revoke() {
    if (retired) return
    retire()
    onRevoked(this)
  }

  companion object {
    const val SAVE_BOUND_MS = 3_000L
    private const val STARTUP_BOUND_MS = 20_000L
    private const val RETRY_DELAY_MS = 3_000L

    private val FailClosedWebViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest,
      ): WebResourceResponse = ReaderTransport.blockedResponse()

      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true

      override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
        handler.cancel()
      }
    }

    private fun loadBridgeScript(context: Context): String? = runCatching {
      context.assets.open("reader-bridge.js").bufferedReader(Charsets.UTF_8).use { it.readText() }
    }.getOrNull()

    fun purgeWebViewStorage() {
      runCatching {
        CookieManager.getInstance().apply {
          setAcceptCookie(false)
          removeAllCookies(null)
          flush()
        }
      }
      runCatching { WebStorage.getInstance().deleteAllData() }
    }
  }
}
