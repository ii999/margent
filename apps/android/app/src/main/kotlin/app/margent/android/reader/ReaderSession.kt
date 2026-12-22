package app.margent.android.reader

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.MutableContextWrapper
import android.graphics.Color
import android.graphics.Rect
import android.net.http.SslError
import android.os.Message
import android.os.SystemClock
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
import android.webkit.CookieManager
import android.webkit.PermissionRequest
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
import app.margent.android.protocol.CanonicalEndpoint
import app.margent.android.protocol.HostClient
import app.margent.android.protocol.discoverDesktop
import app.margent.android.storage.DesktopRoutes
import app.margent.android.protocol.PinnedConnection
import app.margent.android.protocol.UpdateTarget
import app.margent.android.storage.PairedDesktop
import app.margent.android.storage.ReaderPlaceStore
import app.margent.android.storage.ReadingCache
import app.margent.android.ui.ActiveChromeSheet
import app.margent.android.ui.MobileChromeState
import app.margent.android.ui.MobilePreferences
import app.margent.android.ui.boolValue
import app.margent.android.ui.resolveSystemAccentColors
import app.margent.android.ui.stringValue
import app.margent.android.ui.toCssHex
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The web build shortens colors such as OLED black to #000. Android needs #RRGGBB. */
internal fun parsePaperColor(cssColor: String): Int? {
  val color = if (cssColor.length == 4 && cssColor.startsWith('#')) {
    buildString(7) {
      append('#')
      for (digit in cssColor.drop(1)) append(digit).append(digit)
    }
  } else {
    cssColor
  }
  return runCatching { Color.parseColor(color) }.getOrNull()
}

/**
 * The reader for one paired desktop: its pinned connection, its isolated WebView, and the checks
 * that decide whether the view may show. A retired session ignores every late callback.
 */
class ReaderSession(
  private val appContext: Context,
  desktop: PairedDesktop,
  private val placeStore: ReaderPlaceStore,
  private val isInForeground: () -> Boolean,
  private val onRevoked: (ReaderSession) -> Unit,
  private val onShowComputers: () -> Unit,
  private val onOpenExternal: (String) -> Unit,
  private val onVerified: (PairedDesktop) -> PairedDesktop,
) {
  var desktop = desktop
    private set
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
    val findingDesktop: Boolean = false,
    val streamOffline: Boolean = false,
    val webView: WebView? = null,
    val chromeState: MobileChromeState? = null,
    val preferences: MobilePreferences = MobilePreferences(),
    val readerChromeVisible: Boolean = false,
    val activeSheet: ActiveChromeSheet? = null,
    val librarySearchFocused: Boolean = false,
  )

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private val endpoint = desktop.parsedEndpoint
    ?: error("Saved desktop ${desktop.pin} lacks a canonical endpoint")
  private var connection = PinnedConnection(endpoint = endpoint, pin = desktop.pin)
  private val client get() = HostClient(connection)
  private var checkingRoutes = false

  private val _state = MutableStateFlow(UiState())
  val state: StateFlow<UiState> = _state.asStateFlow()

  private var transport: ReaderTransport? = null
  private var webViewContext: MutableContextWrapper? = null
  private var askForMicrophone: (() -> Unit)? = null
  private val microphone = ReaderMicrophone {
    val state = _state.value
    state.route.takeIf {
      !retired && state.phase == Phase.Live && !state.streamOffline &&
        it.startsWith("/read/") && (state.chromeState as? MobileChromeState.Reader)?.state?.ready == true &&
        state.webView?.isShown == true
    }
  }
  private var retired = false
  private var useSavedReader = true
  private var readerReady = false
  private var checkJob: Job? = null
  private var startupJob: Job? = null
  private var chromeAutoHideJob: Job? = null
  private var activeReaderKey: String? = null
  private var lastInsets: InsetsPx? = null

  data class InsetsPx(
    val top: Int,
    val right: Int,
    val bottom: Int,
    val left: Int,
    val readingWidth: Int,
    val readingHeight: Int,
    val hingeGap: Int,
  )

  /** Binds the active Activity context so WebView dialogs (e.g. HTML `<select>`) have a window token. */
  fun attachActivityContext(activityContext: Context, askForMicrophone: () -> Unit) {
    if (!retired) {
      this.askForMicrophone = askForMicrophone
      webViewContext?.baseContext = activityContext
    }
  }

  /** Resets the WebView context back to [appContext] on detach so destroyed Activities are never leaked. */
  fun detachActivityContext() {
    askForMicrophone = null
    resolveMicrophonePermission(false)
    webViewContext?.baseContext = appContext
  }

  fun resolveMicrophonePermission(granted: Boolean) {
    microphone.resolve(granted)
  }

  fun stopVoice() {
    microphone.resolve(false)
    dispatchAction(buildJsonObject { put("type", "stopVoice") })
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

  fun updateSafeAreaInsets(insets: InsetsPx) {
    lastInsets = insets
    transport?.sendSafeAreaInsets(insets)
  }

  fun dismissModal() {
    transport?.sendDismissModal()
  }

  fun navigateLibrary() {
    transport?.sendNavigateLibrary()
  }

  fun dispatchAction(action: JsonObject) {
    if (retired) return
    transport?.sendDispatchAction(action)
  }

  fun applyPreferences(changes: JsonObject) {
    if (retired) return
    _state.update { it.copy(preferences = it.preferences.withApplied(changes)) }
    transport?.sendApplyPreferences(changes)
  }

  fun setActiveSheet(sheet: ActiveChromeSheet?) {
    if (retired) return
    val previous = _state.value.activeSheet
    _state.update { it.copy(activeSheet = sheet) }
    if (sheet != null) {
      cancelReaderChromeAutoHide()
    } else if (
      previous != null &&
      _state.value.chromeState is MobileChromeState.Reader &&
      _state.value.readerChromeVisible
    ) {
      keepReaderChromeAlive(SHEET_CLOSE_HIDE_MS)
    }
  }

  fun setLibrarySearchFocused(focused: Boolean) {
    if (retired) return
    _state.update { it.copy(librarySearchFocused = focused) }
  }

  fun clearLibrarySearch() {
    if (retired) return
    _state.update { current ->
      val updatedChrome = when (val cs = current.chromeState) {
        is MobileChromeState.Library -> cs.copy(state = cs.state.copy(search = ""))
        else -> cs
      }
      current.copy(librarySearchFocused = false, chromeState = updatedChrome)
    }
    dispatchAction(
      buildJsonObject {
        put("type", "setLibrarySearch")
        put("query", "")
      },
    )
  }

  fun toggleReaderChrome() {
    if (retired) return
    cancelReaderChromeAutoHide()
    if (_state.value.readerChromeVisible) {
      _state.update { it.copy(readerChromeVisible = false) }
    } else {
      _state.update { it.copy(readerChromeVisible = true) }
      scheduleReaderChromeAutoHide(INTERACTIVE_HIDE_MS)
    }
  }

  fun hideReaderChrome() {
    if (retired) return
    cancelReaderChromeAutoHide()
    if (_state.value.readerChromeVisible) {
      _state.update { it.copy(readerChromeVisible = false) }
    }
  }

  fun keepReaderChromeAlive(delayMs: Long = INTERACTIVE_HIDE_MS) {
    if (retired) return
    _state.update { it.copy(readerChromeVisible = true) }
    scheduleReaderChromeAutoHide(delayMs)
  }

  fun cancelReaderChromeAutoHide() {
    chromeAutoHideJob?.cancel()
    chromeAutoHideJob = null
  }

  private fun scheduleReaderChromeAutoHide(delayMs: Long) {
    cancelReaderChromeAutoHide()
    val accessibility = appContext.getSystemService(AccessibilityManager::class.java)
    if (accessibility?.isTouchExplorationEnabled == true) return
    val timeout = accessibility?.getRecommendedTimeoutMillis(
      delayMs.toInt(),
      AccessibilityManager.FLAG_CONTENT_CONTROLS or AccessibilityManager.FLAG_CONTENT_TEXT or
        AccessibilityManager.FLAG_CONTENT_ICONS,
    )?.toLong() ?: delayMs
    chromeAutoHideJob = scope.launch {
      delay(timeout)
      if (retired) return@launch
      val current = _state.value
      val reader = current.chromeState as? MobileChromeState.Reader ?: return@launch
      if (!reader.state.overlayOpen && current.activeSheet == null) {
        _state.update { it.copy(readerChromeVisible = false) }
      }
    }
  }

  private fun handleChromeMessage(payload: JsonObject) {
    if (retired) return
    when (payload.stringValue("event")) {
      "toggleReaderChrome" -> {
        toggleReaderChrome()
        return
      }
      "hideReaderChrome" -> {
        hideReaderChrome()
        return
      }
    }
    val nextState = MobileChromeState.parse(payload) ?: return
    val previousOverlayOpen = _state.value.chromeState?.overlayOpen == true
    val prefDict = payload["preferences"] as? JsonObject
    _state.update { current ->
      current.copy(
        chromeState = nextState,
        preferences = if (prefDict != null) current.preferences.withApplied(prefDict) else current.preferences,
        activeSheet = current.activeSheet?.takeIf { sheet ->
          !nextState.overlayOpen &&
            (sheet == ActiveChromeSheet.LibraryDisplay) == (nextState is MobileChromeState.Library)
        },
      )
    }
    when (nextState) {
      is MobileChromeState.Library -> {
        cancelReaderChromeAutoHide()
        activeReaderKey = null
        _state.update { it.copy(readerChromeVisible = false) }
      }
      is MobileChromeState.Reader -> {
        val reader = nextState.state
        if (reader.overlayOpen) {
          cancelReaderChromeAutoHide()
        } else if (reader.ready) {
          val routeKey = _state.value.route.takeIf { it.startsWith("/read/") } ?: reader.title
          val key = routeKey.ifEmpty { "__ready__" }
          if (activeReaderKey != key) {
            activeReaderKey = key
            hideReaderChrome()
          } else if (previousOverlayOpen && _state.value.readerChromeVisible) {
            scheduleReaderChromeAutoHide(SHEET_CLOSE_HIDE_MS)
          }
        }
      }
    }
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

  /** A route becomes active only after pinned TLS and the saved session both succeed. */
  private suspend fun reconnect(): HostClient.Check {
    if (checkingRoutes || retired) return HostClient.Check.Unreachable()
    checkingRoutes = true
    val tried = mutableSetOf<String>()
    var failure: HostClient.Check = HostClient.Check.Unreachable()
    suspend fun attempt(target: CanonicalEndpoint): HostClient.Check? {
      if (retired || !tried.add(target.origin)) return null
      val candidate = if (target.origin == desktop.endpoint) connection
        else PinnedConnection(target, desktop.pin)
      try {
        var routes: DesktopRoutes? = null
        val result = HostClient(candidate).checkSession(desktop.credential) { routes = it }
        if (retired) return HostClient.Check.Unreachable()
        when (result) {
          HostClient.Check.Ready -> {
            if (candidate !== connection) {
              val previous = connection
              connection = candidate
              transport?.connection = candidate
              previous.invalidate()
            }
            desktop = onVerified(desktop.copy(endpoint = target.origin, routes = routes))
            return result
          }
          HostClient.Check.Revoked, is HostClient.Check.Incompatible -> return result
          HostClient.Check.IdentityChanged, is HostClient.Check.Unreachable -> {
            if (target.origin == desktop.endpoint) failure = result
            return null
          }
        }
      } finally {
        if (candidate !== connection) candidate.invalidate()
      }
    }
    try {
      desktop.local?.let { target -> attempt(target)?.let { return it } }
      // A domain-only record may predate discovery. Try its known route before browsing.
      if (desktop.local == null && desktop.routes?.automatic != true) {
        desktop.domain?.let { target -> attempt(target)?.let { return it } }
      }
      if (isInForeground()) {
        _state.update { it.copy(findingDesktop = true) }
        val candidates = discoverDesktop(appContext, desktop.pin)
        _state.update { it.copy(findingDesktop = false) }
        for (candidate in candidates) {
          attempt(candidate)?.let { return it }
        }
      }
      desktop.domain?.let { target -> attempt(target)?.let { return it } }
      return failure
    } finally {
      checkingRoutes = false
      _state.update { it.copy(findingDesktop = false) }
    }
  }

  private suspend fun CoroutineScope.checkBeforeLoad() {
    // Run the Keystore read and the first TLS check concurrently. A slow discovery or domain
    // connection should not delay opening a saved book.
    val saved = if (useSavedReader && _state.value.webView == null) {
      val cache = ReadingCache.create(appContext, desktop)
      async(Dispatchers.IO) { cache.canRestore() }
    } else null
    while (true) {
      val fallback = if (saved != null) launch {
        delay(650)
        if (saved.await() && !retired && _state.value.phase == Phase.Checking) loadWebView(cached = true)
      } else null
      val result = try {
        reconnect()
      } finally {
        fallback?.cancel()
      }
      if (retired) return
      if (result is HostClient.Check.Unreachable || result == HostClient.Check.IdentityChanged) {
        if (_state.value.webView != null) {
          if (result == HostClient.Check.IdentityChanged) applyCheck(result)
          return
        }
        if (result is HostClient.Check.Unreachable && saved?.await() == true && !retired &&
          _state.value.phase == Phase.Checking) {
          loadWebView(cached = true)
          return
        }
        val phase = if (result == HostClient.Check.IdentityChanged) Phase.IdentityChanged else Phase.Unreachable
        _state.update { it.copy(phase = phase) }
        delay(RETRY_DELAY_MS)
        // A backgrounded app stops polling; `onForegroundChanged(true)` retries on return.
        if (retired || _state.value.phase != phase || !isInForeground()) return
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
  private fun loadWebView(cached: Boolean = false) {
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

    _state.update { it.copy(phase = Phase.Loading, streamOffline = cached) }
    ReaderTransport.installServiceWorkerLockdown()
    purgeWebViewStorage()

    val nextTransport = ReaderTransport(
      connection = connection,
      credential = desktop.credential,
      cache = ReadingCache.create(appContext, desktop),
      online = !cached,
      scope = scope,
      onRevoked = { scope.launch { revoke() } },
      onConnectionEvent = { event -> handleConnectionEvent(event) },
      onOpenExternal = { url -> if (!retired) onOpenExternal(url) },
      onThemeColor = { cssColor ->
        if (!retired) {
          val parsed = parsePaperColor(cssColor)
          if (parsed != null) _state.update { it.copy(pageColor = parsed) }
        }
      },
      onUiState = { route, hasModal ->
        if (!retired) {
          placeStore.setRoute(desktop.pin, route.takeIf { it.startsWith("/read/") })
          _state.update { it.copy(route = route, hasModal = hasModal) }
        }
      },
      onChromeMessage = { payload ->
        scope.launch(Dispatchers.Main.immediate) { handleChromeMessage(payload) }
      },
      onHello = {
        scope.launch(Dispatchers.Main.immediate) {
          if (retired) return@launch
          resolveSystemAccentColors(appContext)?.let { (light, dark) ->
            transport?.sendSystemAccent(light.toCssHex(), dark.toCssHex())
          }
          lastInsets?.let { transport?.sendSafeAreaInsets(it) }
        }
      },
      onCopyText = { text ->
        scope.launch(Dispatchers.Main.immediate) {
          if (retired) return@launch
          val clipboard = appContext.getSystemService(ClipboardManager::class.java)
          clipboard?.setPrimaryClip(ClipData.newPlainText("Margent", text))
        }
      },
    )

    val contextWrapper = MutableContextWrapper(appContext)
    webViewContext = contextWrapper

    val view = ReaderWebView(
      context = contextWrapper,
      shouldSuppressSystemSelectionMenu = {
        val current = _state.value
        val reader = (current.chromeState as? MobileChromeState.Reader)?.state
        reader != null && !reader.readOnly && !current.streamOffline && !current.hasModal
      },
    ).apply {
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
        override fun onPermissionRequest(request: PermissionRequest) {
          val prompt = askForMicrophone.takeIf { this@apply === _state.value.webView && isInForeground() }
          microphone.request(request, prompt)
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
          microphone.cancel(request)
        }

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
    val script = if (cached) "window.__margentOffline = true;\n$bridgeScript" else bridgeScript
    WebViewCompat.addDocumentStartJavaScript(view, script, allowedOrigins)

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
      delay(if (cached) 6000L else STARTUP_BOUND_MS)
      if (!retired && _state.value.phase == Phase.Loading) {
        reloadAfter(Phase.Unreachable)
      }
    }
  }

  private fun revealReader() {
    if (_state.value.phase != Phase.Loading) return
    startupJob?.cancel()
    _state.value.webView?.visibility = View.VISIBLE
    _state.update { it.copy(phase = Phase.Live) }
    lastInsets?.let { transport?.sendSafeAreaInsets(it) }
  }

  private suspend fun handleConnectionEvent(event: String): Boolean {
    if (retired) return false
    return when (event) {
      "authorize" -> authorize()
      "cached" -> {
        readerReady = true
        transport?.commitReader()
        if (_state.value.streamOffline) revealReader()
        true
      }
      "live" -> {
        transport?.online = true
        _state.update { it.copy(streamOffline = false) }
        revealReader()
        true
      }
      "offline" -> {
        transport?.online = false
        _state.update { it.copy(streamOffline = true) }
        if (readerReady) revealReader()
        true
      }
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
    if (!isInForeground()) return false
    val result = reconnect()
    if (retired) return false
    when (result) {
      HostClient.Check.Ready -> {
        transport?.online = true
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
    useSavedReader = _state.value.phase == Phase.Live || !_state.value.streamOffline
    tearDownWebView()
    _state.update {
      it.copy(
        phase = next,
        hasModal = false,
        route = "/",
        chromeState = null,
        readerChromeVisible = false,
        activeSheet = null,
        librarySearchFocused = false,
      )
    }
    start()
  }

  private fun tearDownWebView() {
    resolveMicrophonePermission(false)
    readerReady = false
    startupJob?.cancel()
    startupJob = null
    cancelReaderChromeAutoHide()
    activeReaderKey = null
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
    private const val INTERACTIVE_HIDE_MS = 5_500L
    private const val SHEET_CLOSE_HIDE_MS = 3_500L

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

/**
 * Custom [WebView] that suppresses Android's duplicate floating text-selection toolbar (`Copy /
 * Share / Translate`) while reading a writable document where Margent's own `SelectionPill` owns
 * selection actions, keeping the native touch drag handles active. Selections inside editable
 * inputs (`Cut / Paste`) or read-only documents retain the native system menu untouched.
 */
private class ReaderWebView(
  context: Context,
  private val shouldSuppressSystemSelectionMenu: () -> Boolean,
) : WebView(context) {
  override fun startActionMode(callback: ActionMode.Callback?, type: Int): ActionMode? {
    if (callback == null || type != ActionMode.TYPE_FLOATING) {
      return super.startActionMode(callback, type)
    }
    var suppressMenu = false
    val wrapped = object : ActionMode.Callback2() {
      override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
        val created = callback.onCreateActionMode(mode, menu)
        if (!created) return false
        suppressMenu = !hasEditableActions(menu) && shouldSuppressSystemSelectionMenu()
        if (suppressMenu) {
          menu.clear()
        }
        return true
      }

      override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
        val prepared = callback.onPrepareActionMode(mode, menu)
        if (hasEditableActions(menu)) {
          suppressMenu = false
          return prepared
        }
        suppressMenu = shouldSuppressSystemSelectionMenu()
        if (suppressMenu) {
          menu.clear()
          return true
        }
        return prepared
      }

      override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean =
        callback.onActionItemClicked(mode, item)

      override fun onDestroyActionMode(mode: ActionMode) {
        suppressMenu = false
        callback.onDestroyActionMode(mode)
      }

      override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
        if (callback is ActionMode.Callback2) {
          callback.onGetContentRect(mode, view, outRect)
        } else {
          super.onGetContentRect(mode, view, outRect)
        }
      }
    }
    return super.startActionMode(wrapped, type)
  }

  private fun hasEditableActions(menu: Menu): Boolean {
    if (
      menu.findItem(android.R.id.paste) != null ||
      menu.findItem(android.R.id.cut) != null ||
      menu.findItem(android.R.id.pasteAsPlainText) != null ||
      menu.findItem(android.R.id.replaceText) != null
    ) {
      return true
    }
    return false
  }
}
