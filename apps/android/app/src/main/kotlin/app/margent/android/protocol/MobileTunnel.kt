package app.margent.android.protocol

import java.io.Closeable
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString

/**
 * An ephemeral loopback adapter lets the existing pinned HTTP client perform TLS
 * end to end. Only TLS records go over the public WebSocket, never HTTP headers.
 * The outer client uses system trust, no cookies, no redirects and no device proof.
 */
internal class MobileTunnel(
  private val remote: CanonicalEndpoint,
  factory: WebSocket.Factory?,
) : Closeable {
  private val edge = factory ?: OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    .connectTimeout(8, TimeUnit.SECONDS)
    .pingInterval(25, TimeUnit.SECONDS)
    .build()
  private val clients = ConcurrentHashMap.newKeySet<Socket>()
  private var listener: ServerSocket? = null
  private var closed = false
  @Volatile lateinit var local: CanonicalEndpoint
    private set

  /** Bind on the host client's IO dispatcher. A bind failure never exposes the public origin. */
  @Synchronized
  fun start(): Boolean {
    if (closed) return false
    if (listener != null) return true
    val server = try {
      ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
    } catch (_: IOException) {
      return false
    }
    local = CanonicalEndpoint.parse("https://127.0.0.1:${server.localPort}") ?: run {
      server.close()
      return false
    }
    listener = server
    thread(isDaemon = true, name = "margent-tunnel") {
      try {
        while (!server.isClosed) {
          val socket = server.accept()
          clients.add(socket)
          if (server.isClosed || clients.size > 16) {
            clients.remove(socket)
            socket.close()
            continue
          }
          thread(isDaemon = true, name = "margent-tunnel-stream") {
            try {
              socket.use { forward(it) }
            } catch (_: IOException) {
              // EOF on the local socket makes the pinned client retry through its normal path.
            } finally {
              clients.remove(socket)
            }
          }
        }
      } catch (_: IOException) {
        close()
      }
    }
    return true
  }

  private fun forward(socket: Socket) {
    socket.tcpNoDelay = true
    val input = socket.getInputStream()
    val output = socket.getOutputStream()
    val request = Request.Builder()
      .url(remote.url("/mobile/tunnel"))
      .header("X-Margent-Port", local.port.toString())
      .build()
    val ws = edge.newWebSocket(request, object : WebSocketListener() {
      override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
        try {
          bytes.write(output)
        } catch (_: IOException) {
          webSocket.cancel()
          socket.close()
        }
      }

      override fun onMessage(webSocket: WebSocket, text: String) = socket.close()
      override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = socket.close()
      override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = socket.close()
    })
    try {
      val buffer = ByteArray(32768)
      while (!socket.isClosed) {
        val count = input.read(buffer)
        if (count < 0 || !ws.send(buffer.toByteString(0, count))) break
        while (!socket.isClosed && ws.queueSize() > 512 * 1024) Thread.sleep(10)
      }
    } finally {
      ws.cancel()
    }
  }

  @Synchronized
  override fun close() {
    closed = true
    runCatching { listener?.close() }
    clients.forEach { runCatching { it.close() } }
  }
}
