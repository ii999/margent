package app.margent.android.reader

import android.net.Uri
import android.util.Log
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.margent.android.protocol.PinnedConnection
import app.margent.android.storage.ReadingCache
import java.io.ByteArrayInputStream
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * Carries one reader's HTTP resources, `/api/` `fetch` calls, and `/events` WebSocket stream to
 * a single desktop over [PinnedConnection]. WebView sees only the isolated synthetic origin
 * `https://reader.margent.internal` and never receives the credential or the desktop endpoint.
 */
class ReaderTransport(
  @Volatile var connection: PinnedConnection,
  private val credential: String,
  private val cache: ReadingCache,
  @Volatile var online: Boolean,
  private val scope: CoroutineScope,
  private val onRevoked: () -> Unit,
  private val onConnectionEvent: suspend (String) -> Boolean,
  private val onOpenExternal: (String) -> Unit,
  private val onThemeColor: (String) -> Unit,
  private val onUiState: (route: String, hasModal: Boolean) -> Unit,
  private val onChromeMessage: (JsonObject) -> Unit = {},
  private val onHello: () -> Unit = {},
  private val onCopyText: (String) -> Unit = {},
) : WebViewCompat.WebMessageListener {
  enum class PositionWrite { NONE, PENDING, SAVED, FAILED }

  @Volatile private var pendingIndex: ReadingCache.Resource? = null
  @Volatile private var staticWriteFailed = false
  private val invalidated = AtomicBoolean(false)
  private val replyProxyRef = AtomicReference<JavaScriptReplyProxy?>(null)
  private val activeCalls = ConcurrentHashMap.newKeySet<Call>()
  private val fetchCalls = ConcurrentHashMap<String, Call>()
  private val pendingPrepares = ConcurrentHashMap<String, CompletableDeferred<Unit>>()
  private val prepareCounter = AtomicInteger(0)

  private val socketLock = Any()
  private var activeSocket: WebSocket? = null
  private var activeSocketId: String? = null

  private val positionLock = Any()
  private var pendingPositionWrites = 0
  private var anyPositionWriteAttempted = false
  private var lastPositionFailed = false

  val positionWrite: PositionWrite
    get() = synchronized(positionLock) {
      when {
        pendingPositionWrites > 0 -> PositionWrite.PENDING
        !anyPositionWriteAttempted -> PositionWrite.NONE
        lastPositionFailed -> PositionWrite.FAILED
        else -> PositionWrite.SAVED
      }
    }

  /**
   * Fail-closed resource interceptor for WebView. Never returns `null`, ensuring Chromium never
   * resolves `reader.margent.internal` or contacts any network host directly.
   */
  fun interceptRequest(request: WebResourceRequest): WebResourceResponse {
    if (invalidated.get()) return blockedResponse()
    val method = request.method.uppercase()
    if (method != "GET" && method != "HEAD") return blockedResponse()
    val local = request.url ?: return blockedResponse()
    if (!isLocalUri(local)) return blockedResponse()
    val key = if (method == "GET" && local.encodedQuery == null) {
      ReadingCache.resourceKey(local.encodedPath ?: "/")
    } else null
    if (key != null && (key != "web/index" || !online)) {
      cache.resource(key)?.let { saved ->
        if (invalidated.get()) return blockedResponse()
        val (mime, encoding) = splitContentType(saved.headers["Content-Type"])
        return WebResourceResponse(mime, encoding, 200, "OK", saved.headers, ByteArrayInputStream(saved.bytes))
      }
    }
    if (!online || invalidated.get()) return errorResponse(503, "Offline")
    val connection = this.connection
    val remote = mapLocalToRemote(local, connection) ?: return blockedResponse()

    val upstreamBuilder = Request.Builder()
      .url(remote)
      .header("Authorization", "Bearer $credential")
    if (method == "HEAD") upstreamBuilder.head() else upstreamBuilder.get()
    for (name in FORWARDED_HEADERS) {
      val headerValue = request.requestHeaders?.entries
        ?.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
      if (headerValue != null) {
        if (runCatching { upstreamBuilder.header(name, headerValue) }.isFailure) {
          return blockedResponse()
        }
      }
    }

    val call = connection.httpClient.newCall(upstreamBuilder.build())
    activeCalls.add(call)
    return try {
      call.execute().use { response ->
        if (invalidated.get()) return blockedResponse()
        if (response.code in 300..399) return errorResponse(502, "Bad Gateway")
        if (response.code == 401) {
          onRevoked()
          return errorResponse(401, "Unauthorized")
        }
        val bodyBytes = if (method == "HEAD") ByteArray(0) else (response.body?.bytes() ?: ByteArray(0))
        val headers = LinkedHashMap<String, String>()
        headers["Cache-Control"] = "no-store"
        for (name in listOf("Content-Type", "X-Content-Type-Options", "Referrer-Policy")) {
          response.header(name)?.let { headers[name] = it }
        }
        val policies = response.headers("Content-Security-Policy")
        if (policies.isNotEmpty()) {
          headers["Content-Security-Policy"] = policies.joinToString(", ") { policy ->
            rewriteCsp(policy, connection.endpoint.origin)
          }
        }
        if (key != null && response.code == 200) {
          val resource = ReadingCache.Resource(headers, bodyBytes)
          if (key == "web/index") pendingIndex = resource else store(key, resource)
        }
        if (invalidated.get()) return blockedResponse()
        val (mimeType, encoding) = splitContentType(response.header("Content-Type"))
        WebResourceResponse(
          mimeType,
          encoding,
          response.code,
          response.message.ifBlank { reasonPhraseFor(response.code) },
          headers,
          ByteArrayInputStream(bodyBytes),
        )
      }
    } catch (_: IOException) {
      errorResponse(502, "Bad Gateway")
    } finally {
      activeCalls.remove(call)
    }
  }

  /** A working previous entry point survives a partial web core download. */
  fun commitReader() {
    val index = pendingIndex ?: return
    if (staticWriteFailed || invalidated.get()) return
    pendingIndex = null
    scope.launch(Dispatchers.IO) { store("web/index", index) }
  }

  private fun store(key: String, resource: ReadingCache.Resource) {
    try {
      cache.store(key, resource)
    } catch (error: Exception) {
      if (key.startsWith("web/")) staticWriteFailed = true
      Log.w("ReaderTransport", "Could not save a reader resource.", error)
    }
  }

  override fun onPostMessage(
    view: android.webkit.WebView,
    message: WebMessageCompat,
    sourceOrigin: Uri,
    isMainFrame: Boolean,
    replyProxy: JavaScriptReplyProxy,
  ) {
    if (invalidated.get() || !isMainFrame || sourceOrigin.toString() != READER_ORIGIN) {
      return
    }
    replyProxyRef.set(replyProxy)
    val raw = message.data ?: return
    val obj = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return
    val type = obj.stringOrNull("type") ?: return

    when (type) {
      "hello" -> onHello()
      "connection" -> handleConnection(obj, replyProxy)
      "chrome" -> {
        val payload = obj["payload"] as? JsonObject ?: return
        onChromeMessage(payload)
      }
      "openExternal" -> {
        val url = obj.stringOrNull("url")
        if (url != null && isAllowedExternalUrl(url)) onOpenExternal(url)
      }
      "copyText" -> {
        val text = obj.stringOrNull("text")
        if (!text.isNullOrEmpty() && text.length <= MAX_BODY_BYTES) onCopyText(text)
      }
      "cache" -> handleCache(obj, replyProxy)
      "fetch" -> handleFetch(obj, replyProxy)
      "fetchAbort" -> {
        val id = obj.stringOrNull("id") ?: return
        fetchCalls.remove(id)?.cancel()
      }
      "wsOpen" -> handleWsOpen(obj, replyProxy)
      "wsSend" -> handleWsSend(obj)
      "wsClose" -> handleWsClose(obj)
      "themeColor" -> obj.stringOrNull("color")?.let(onThemeColor)
      "uiState" -> {
        val route = obj.stringOrNull("route") ?: "/"
        val hasModal = (obj["hasModal"] as? JsonPrimitive)?.content == "true"
        onUiState(route, hasModal)
      }
      "prepareDone" -> {
        val id = obj.stringOrNull("id") ?: return
        pendingPrepares.remove(id)?.complete(Unit)
      }
    }
  }

  private fun handleConnection(obj: JsonObject, replyProxy: JavaScriptReplyProxy) {
    val id = obj.stringOrNull("id") ?: return
    val event = obj.stringOrNull("event") ?: return
    scope.launch(Dispatchers.Main.immediate) {
      val ok = if (invalidated.get()) false else onConnectionEvent(event)
      postToPage(
        replyProxy,
        buildJsonObject {
          put("type", "connectionReply")
          put("id", id)
          put("ok", ok)
        },
      )
    }
  }

  private fun handleCache(obj: JsonObject, replyProxy: JavaScriptReplyProxy) {
    val id = obj.stringOrNull("id") ?: return
    val operation = obj.stringOrNull("operation") ?: return
    val key = obj.stringOrNull("key") ?: return
    scope.launch(Dispatchers.IO) {
      if (invalidated.get()) return@launch
      val response = runCatching { cache.perform(operation, key, obj.stringOrNull("value")) }
      response.exceptionOrNull()?.let { Log.w("ReaderTransport", "Reading cache operation failed.", it) }
      postToPage(replyProxy, buildJsonObject {
        put("type", "cacheReply")
        put("id", id)
        put("ok", response.isSuccess)
        response.getOrNull()?.let { put("value", it) }
      })
    }
  }

  private fun handleFetch(obj: JsonObject, replyProxy: JavaScriptReplyProxy) {
    val id = obj.stringOrNull("id") ?: return
    if (!online) {
      postFetchError(replyProxy, id, "Reader offline.")
      return
    }
    val method = obj.stringOrNull("method")?.uppercase() ?: return
    val rawPath = obj.stringOrNull("path") ?: return
    val normalized = normalizeApiPath(rawPath)
    if (method !in ALLOWED_METHODS || normalized == null) {
      postFetchError(replyProxy, id, "Blocked reader API request.")
      return
    }
    val bodyString = obj.stringOrNull("body")
    val bodyBytes = bodyString?.toByteArray(Charsets.UTF_8)
    if (bodyBytes != null && bodyBytes.size > MAX_BODY_BYTES) {
      postFetchError(replyProxy, id, "Request body exceeds limit.")
      return
    }

    val (encodedPath, encodedQuery) = normalized
    val connection = this.connection
    val remoteUrl = runCatching { connection.endpoint.url(encodedPath, encodedQuery) }.getOrNull()
    if (remoteUrl == null) {
      postFetchError(replyProxy, id, "Blocked reader API request.")
      return
    }
    val headersObj = obj["headers"] as? JsonObject
    val contentTypeHeader = headersObj?.entries
      ?.firstOrNull { it.key.equals("Content-Type", ignoreCase = true) }
      ?.value?.let { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
    val requestBody = when {
      method == "GET" || method == "HEAD" -> null
      bodyBytes != null -> bodyBytes.toRequestBody(contentTypeHeader?.toMediaTypeOrNull())
      else -> ByteArray(0).toRequestBody(null)
    }

    val builder = Request.Builder()
      .url(remoteUrl)
      .method(method, requestBody)
      .header("Authorization", "Bearer $credential")
    if (headersObj != null) {
      for ((key, value) in headersObj) {
        val str = (value as? JsonPrimitive)?.takeIf { it.isString }?.content ?: continue
        if (FORWARDED_HEADERS.any { it.equals(key, ignoreCase = true) }) {
          if (runCatching { builder.header(key, str) }.isFailure) {
            postFetchError(replyProxy, id, "Invalid request header.")
            return
          }
        }
      }
    }

    val tracksPosition = method == "PUT" && POSITION_PATH_REGEX.matches(encodedPath)
    if (tracksPosition) {
      synchronized(positionLock) {
        anyPositionWriteAttempted = true
        pendingPositionWrites += 1
      }
    }

    val call = connection.httpClient.newCall(builder.build())
    activeCalls.add(call)
    fetchCalls[id] = call

    scope.launch(Dispatchers.IO) {
      var positionSucceeded = false
      try {
        call.execute().use { response ->
          if (invalidated.get()) return@use
          if (response.code in 300..399) {
            postFetchError(replyProxy, id, "Unexpected redirect.")
            return@use
          }
          if (response.code == 401) {
            postFetchError(replyProxy, id, "Authentication required.")
            onRevoked()
            return@use
          }
          positionSucceeded = response.code in 200..299
          val respBody = if (response.code == 204 || method == "HEAD") null else response.body?.string()
          val respHeaders = buildJsonObject {
            put("cache-control", "no-store")
            response.header("Content-Type")?.let { put("content-type", it) }
          }
          postToPage(
            replyProxy,
            buildJsonObject {
              put("type", "fetchReply")
              put("id", id)
              put("status", response.code)
              put("headers", respHeaders)
              if (respBody != null) put("body", respBody)
            },
          )
        }
      } catch (_: IOException) {
        if (!invalidated.get()) {
          postFetchError(replyProxy, id, "Request failed.")
        }
      } finally {
        activeCalls.remove(call)
        fetchCalls.remove(id)
        if (tracksPosition && !invalidated.get()) {
          synchronized(positionLock) {
            pendingPositionWrites = (pendingPositionWrites - 1).coerceAtLeast(0)
            lastPositionFailed = !positionSucceeded
          }
        }
      }
    }
  }

  private fun handleWsOpen(obj: JsonObject, replyProxy: JavaScriptReplyProxy) {
    val id = obj.stringOrNull("id") ?: return
    val rawUrl = obj.stringOrNull("url") ?: return
    val local = rawUrl.toHttpUrlOrNull()
    if (
      !online || local == null ||
      local.scheme != "https" ||
      local.host != READER_HOST ||
      local.port != 443 ||
      local.username.isNotEmpty() ||
      local.password.isNotEmpty() ||
      local.encodedPath != "/events"
    ) {
      postToPage(
        replyProxy,
        buildJsonObject {
          put("type", "wsClose")
          put("id", id)
          put("code", 1006)
        },
      )
      return
    }

    val connection = this.connection
    val remoteUrl = runCatching { connection.endpoint.url("/events", local.encodedQuery) }.getOrNull()
    if (remoteUrl == null) {
      postToPage(
        replyProxy,
        buildJsonObject {
          put("type", "wsClose")
          put("id", id)
          put("code", 1006)
        },
      )
      return
    }
    val request = Request.Builder()
      .url(remoteUrl)
      .header("Authorization", "Bearer $credential")
      .build()

    val listener = object : WebSocketListener() {
      private val closedEmitted = AtomicBoolean(false)

      private fun isCurrent(ws: WebSocket): Boolean = synchronized(socketLock) {
        !invalidated.get() && activeSocket === ws && activeSocketId == id
      }

      private fun emitClose(ws: WebSocket, code: Int) {
        if (!closedEmitted.compareAndSet(false, true)) return
        val current = synchronized(socketLock) {
          val match = !invalidated.get() && activeSocket === ws && activeSocketId == id
          if (match) {
            activeSocket = null
            activeSocketId = null
          }
          match
        }
        if (current) {
          postToPage(
            replyProxy,
            buildJsonObject {
              put("type", "wsClose")
              put("id", id)
              put("code", code)
            },
          )
        }
      }

      override fun onOpen(webSocket: WebSocket, response: Response) {
        if (!isCurrent(webSocket)) {
          webSocket.close(1001, null)
          return
        }
        postToPage(
          replyProxy,
          buildJsonObject {
            put("type", "wsOpen")
            put("id", id)
          },
        )
      }

      override fun onMessage(webSocket: WebSocket, text: String) {
        if (!isCurrent(webSocket)) return
        postToPage(
          replyProxy,
          buildJsonObject {
            put("type", "wsMessage")
            put("id", id)
            put("text", text)
          },
        )
      }

      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
        webSocket.close(1000, null)
        emitClose(webSocket, code)
      }

      override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
        emitClose(webSocket, code)
      }

      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
        if (response?.code == 401 && !invalidated.get()) {
          onRevoked()
        }
        emitClose(webSocket, 1006)
      }
    }

    // Hold `socketLock` across `newWebSocket` and `activeSocket` assignment so fast callbacks on
    // OkHttp's thread cannot race ahead of `activeSocket = socket`.
    synchronized(socketLock) {
      activeSocket?.close(1001, null)
      activeSocket = null
      activeSocketId = null
      if (invalidated.get()) return
      activeSocketId = id
      activeSocket = connection.webSocketClient.newWebSocket(request, listener)
    }
  }

  private fun handleWsSend(obj: JsonObject) {
    val id = obj.stringOrNull("id") ?: return
    val text = obj.stringOrNull("text") ?: return
    val socket = synchronized(socketLock) {
      if (!invalidated.get() && activeSocketId == id) activeSocket else null
    }
    socket?.send(text)
  }

  private fun handleWsClose(obj: JsonObject) {
    val id = obj.stringOrNull("id") ?: return
    val socket = synchronized(socketLock) {
      if (activeSocketId == id) {
        val current = activeSocket
        activeSocket = null
        activeSocketId = null
        current
      } else {
        null
      }
    }
    socket?.close(1000, null)
  }

  /** Asks the page to flush its reading position before switching desktops. */
  fun requestPrepareToClose(): CompletableDeferred<Unit> {
    val deferred = CompletableDeferred<Unit>()
    val proxy = replyProxyRef.get()
    if (invalidated.get() || proxy == null) {
      deferred.complete(Unit)
      return deferred
    }
    val id = prepareCounter.incrementAndGet().toString()
    pendingPrepares[id] = deferred
    postToPage(
      proxy,
      buildJsonObject {
        put("type", "prepareToClose")
        put("id", id)
      },
    )
    return deferred
  }

  fun sendDismissModal() {
    val proxy = replyProxyRef.get() ?: return
    postToPage(proxy, buildJsonObject { put("type", "dismissModal") })
  }

  fun sendNavigateLibrary() {
    val proxy = replyProxyRef.get() ?: return
    postToPage(proxy, buildJsonObject { put("type", "navigateLibrary") })
  }

  fun sendDispatchAction(action: JsonObject) {
    val proxy = replyProxyRef.get() ?: return
    postToPage(
      proxy,
      buildJsonObject {
        put("type", "dispatchAction")
        put("action", action)
      },
    )
  }

  fun sendApplyPreferences(preferences: JsonObject) {
    val proxy = replyProxyRef.get() ?: return
    postToPage(
      proxy,
      buildJsonObject {
        put("type", "applyPreferences")
        put("preferences", preferences)
      },
    )
  }

  fun sendSystemAccent(lightHex: String, darkHex: String) {
    val proxy = replyProxyRef.get() ?: return
    postToPage(
      proxy,
      buildJsonObject {
        put("type", "systemAccent")
        put("light", lightHex)
        put("dark", darkHex)
      },
    )
  }

  fun sendSafeAreaInsets(insets: ReaderSession.InsetsPx) {
    val proxy = replyProxyRef.get() ?: return
    postToPage(
      proxy,
      buildJsonObject {
        put("type", "safeAreaInsets")
        put("top", insets.top)
        put("right", insets.right)
        put("bottom", insets.bottom)
        put("left", insets.left)
        put("readingWidth", insets.readingWidth)
        put("readingHeight", insets.readingHeight)
        put("hingeGap", insets.hingeGap)
      },
    )
  }

  /** Stops every request, WebSocket, and pending callback so retired sessions cannot affect state. */
  fun invalidate() {
    if (!invalidated.compareAndSet(false, true)) return
    cache.close()
    replyProxyRef.set(null)
    for (call in activeCalls) call.cancel()
    activeCalls.clear()
    fetchCalls.clear()
    for (deferred in pendingPrepares.values) deferred.complete(Unit)
    pendingPrepares.clear()
    val socket = synchronized(socketLock) {
      val s = activeSocket
      activeSocket = null
      activeSocketId = null
      s
    }
    socket?.cancel()
  }

  private fun mapLocalToRemote(uri: Uri, connection: PinnedConnection): HttpUrl? {
    val parsed = uri.toString().toHttpUrlOrNull() ?: return null
    if (
      parsed.scheme != READER_SCHEME ||
      parsed.host != READER_HOST ||
      parsed.port != 443 ||
      parsed.username.isNotEmpty() ||
      parsed.password.isNotEmpty()
    ) {
      return null
    }
    return runCatching { connection.endpoint.url(parsed.encodedPath, parsed.encodedQuery) }.getOrNull()
  }

  private fun postFetchError(replyProxy: JavaScriptReplyProxy, id: String, message: String) {
    postToPage(
      replyProxy,
      buildJsonObject {
        put("type", "fetchError")
        put("id", id)
        put("message", message)
      },
    )
  }

  private fun postToPage(replyProxy: JavaScriptReplyProxy, payload: JsonObject) {
    if (invalidated.get()) return
    val encoded = json.encodeToString(payload)
    scope.launch(Dispatchers.Main.immediate) {
      if (!invalidated.get()) {
        runCatching { replyProxy.postMessage(encoded) }
      }
    }
  }

  private fun JsonObject.stringOrNull(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

  companion object {
    const val READER_SCHEME = "https"
    const val READER_HOST = "reader.margent.internal"
    const val READER_ORIGIN = "https://reader.margent.internal"
    const val BRIDGE_OBJECT_NAME = "__margentAndroidBridge"
    const val MAX_BODY_BYTES = 2 * 1024 * 1024

    val ALLOWED_METHODS = setOf("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE")
    val FORWARDED_HEADERS = listOf("Content-Type", "Accept", "X-Margent-Client")
    val POSITION_PATH_REGEX = Regex("^/api/sources/[^/]+/position$")

    private val json = Json { ignoreUnknownKeys = true }
    private val serviceWorkerLocked = AtomicBoolean(false)

    fun isLocalUri(uri: Uri?): Boolean {
      val parsed = uri?.toString()?.toHttpUrlOrNull() ?: return false
      return parsed.scheme == READER_SCHEME &&
        parsed.host == READER_HOST &&
        parsed.port == 443 &&
        parsed.username.isEmpty() &&
        parsed.password.isEmpty()
    }

    /**
     * Rewrites the desktop HTTPS origin in `Content-Security-Policy` to [READER_ORIGIN] and strips
     * the desktop `wss://` origin so WebView never sees the desktop endpoint and Chromium's CSP
     * blocks direct WebSocket handshakes.
     */
    fun rewriteCsp(policy: String, desktopOrigin: String): String {
      val wssOrigin = desktopOrigin.replaceFirst("https://", "wss://", ignoreCase = true)
      return policy
        .replace(wssOrigin, "", ignoreCase = true)
        .replace(desktopOrigin, READER_ORIGIN, ignoreCase = true)
        .replace(Regex("[ \\t]{2,}"), " ")
        .replace(Regex(" ;"), ";")
        .trim()
    }

    /**
     * Normalizes a relative `/api/` request path and rejects absolute URLs, host overrides, or
     * path traversal escaping `/api/`.
     */
    fun normalizeApiPath(rawPath: String): Pair<String, String?>? {
      if (!rawPath.startsWith('/') || rawPath.startsWith("//") || rawPath.contains('\\')) {
        return null
      }
      val parsed = "$READER_ORIGIN$rawPath".toHttpUrlOrNull() ?: return null
      if (parsed.scheme != READER_SCHEME || parsed.host != READER_HOST || parsed.port != 443) {
        return null
      }
      if (!parsed.encodedPath.startsWith("/api/")) return null
      return parsed.encodedPath to parsed.encodedQuery
    }

    fun isAllowedExternalUrl(raw: String): Boolean {
      val trimmed = raw.trim()
      if (trimmed.isEmpty()) return false
      val colon = trimmed.indexOf(':')
      if (colon <= 0) return false
      val scheme = trimmed.substring(0, colon).lowercase()
      if (scheme == "mailto") return trimmed.substring(colon + 1).isNotBlank()
      if (scheme != "http" && scheme != "https") return false
      val parsed = trimmed.toHttpUrlOrNull() ?: return false
      return parsed.host.isNotEmpty()
    }

    fun splitContentType(header: String?): Pair<String, String?> {
      if (header.isNullOrBlank()) return "application/octet-stream" to null
      val parts = header.split(';')
      val mime = parts.first().trim().lowercase().ifEmpty { "application/octet-stream" }
      val charsetParam = parts.drop(1)
        .map { it.trim() }
        .firstOrNull { it.startsWith("charset=", ignoreCase = true) }
        ?.substringAfter('=')
        ?.trim()
        ?.trim('"')
      val isTextLike = mime.startsWith("text/") ||
        mime == "application/javascript" ||
        mime == "application/json" ||
        mime == "image/svg+xml" ||
        mime.endsWith("+json") ||
        mime.endsWith("+xml")
      val encoding = charsetParam ?: if (isTextLike) "utf-8" else null
      return mime to encoding
    }

    fun blockedResponse(): WebResourceResponse = errorResponse(403, "Forbidden")

    fun errorResponse(status: Int, reason: String): WebResourceResponse = WebResourceResponse(
      "text/plain",
      "utf-8",
      status,
      reason.ifBlank { reasonPhraseFor(status) },
      mapOf("Cache-Control" to "no-store"),
      ByteArrayInputStream(ByteArray(0)),
    )

    private fun reasonPhraseFor(code: Int): String = when (code) {
      200 -> "OK"
      201 -> "Created"
      204 -> "No Content"
      400 -> "Bad Request"
      401 -> "Unauthorized"
      403 -> "Forbidden"
      404 -> "Not Found"
      409 -> "Conflict"
      410 -> "Gone"
      422 -> "Unprocessable Content"
      500 -> "Internal Server Error"
      502 -> "Bad Gateway"
      503 -> "Service Unavailable"
      else -> "Status $code"
    }

    /** Locks down WebView Service Workers globally so `https://reader.margent.internal` cannot cache offline. */
    fun installServiceWorkerLockdown() {
      if (!serviceWorkerLocked.compareAndSet(false, true)) return
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) return
      val controller = ServiceWorkerControllerCompat.getInstance()
      if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_CACHE_MODE)) {
        controller.serviceWorkerWebSettings.cacheMode = WebSettings.LOAD_NO_CACHE
      }
      if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_FILE_ACCESS)) {
        controller.serviceWorkerWebSettings.allowFileAccess = false
      }
      if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_CONTENT_ACCESS)) {
        controller.serviceWorkerWebSettings.allowContentAccess = false
      }
      if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
        controller.setServiceWorkerClient(
          object : ServiceWorkerClientCompat() {
            override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse =
              blockedResponse()
          },
        )
      }
    }
  }
}
