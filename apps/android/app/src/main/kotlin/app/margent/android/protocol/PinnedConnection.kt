package app.margent.android.protocol

import java.io.IOException
import java.math.BigInteger
import java.net.InetAddress
import java.net.Proxy
import java.net.Socket
import java.security.AlgorithmParameters
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSession
import javax.net.ssl.X509ExtendedTrustManager
import okhttp3.ConnectionPool
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.WebSocket

/**
 * Extracts and hashes the uncompressed 65-byte X9.63 P-256 public key point from a leaf
 * certificate, matching `packages/protocol/src/mobile.ts` and `apps/ios/Margent/PinnedConnection.swift`.
 */
object P256Pin {
  private val P256_SPEC: ECParameterSpec by lazy {
    AlgorithmParameters.getInstance("EC").apply {
      init(ECGenParameterSpec("secp256r1"))
    }.getParameterSpec(ECParameterSpec::class.java)
  }

  fun sha256Hex(certificate: X509Certificate): String? {
    val key = certificate.publicKey as? ECPublicKey ?: return null
    val params = key.params ?: return null
    val expected = P256_SPEC
    if (
      params.curve != expected.curve ||
      params.generator != expected.generator ||
      params.order != expected.order ||
      params.cofactor != expected.cofactor
    ) {
      return null
    }
    val x = toUnsigned32(key.w.affineX) ?: return null
    val y = toUnsigned32(key.w.affineY) ?: return null
    val x963 = ByteArray(65)
    x963[0] = 0x04
    System.arraycopy(x, 0, x963, 1, 32)
    System.arraycopy(y, 0, x963, 33, 32)
    val digest = MessageDigest.getInstance("SHA-256").digest(x963)
    return digest.joinToString(separator = "") { "%02x".format(it) }
  }

  private fun toUnsigned32(value: BigInteger): ByteArray? {
    if (value.signum() < 0) return null
    val raw = value.toByteArray()
    val start = if (raw.size > 1 && raw[0] == 0.toByte()) 1 else 0
    val length = raw.size - start
    if (length > 32) return null
    val out = ByteArray(32)
    System.arraycopy(raw, start, out, 32 - length, length)
    return out
  }
}

/**
 * One HTTP and WebSocket transport confined to a single desktop endpoint and pinned to its TLS
 * public key. Three layers enforce confinement before any secret, credential, or body is sent:
 *
 * 1. A pre-connect URL interceptor verifying HTTPS, canonical numeric IP host, exact port, and no userinfo.
 * 2. A peer-aware `X509ExtendedTrustManager` checking the socket/engine peer address, peer port,
 *    and the leaf certificate's P-256 X9.63 SHA-256 pin.
 * 3. A strict `HostnameVerifier` verifying the canonical bare IP host, `session.peerPort`, and leaf
 *    certificate pin.
 */
class PinnedConnection internal constructor(
  endpoint: CanonicalEndpoint,
  val pin: String,
  private val disableSessionResumption: Boolean = false,
  relayFactory: WebSocket.Factory? = null,
) {
  val pairingVersion = if (endpoint.tunneled) MobileVersions.TUNNEL else MobileVersions.PAIRING
  private val tunnel = if (endpoint.tunneled) MobileTunnel(endpoint, relayFactory) else null
  // Persist only the scanned origin. HTTPS and WSS always use the pinned inner endpoint.
  private val selected = endpoint
  val endpoint: CanonicalEndpoint get() = tunnel?.local ?: selected
  internal fun prepare(): Boolean = tunnel?.start() ?: true
  private val mismatchCount = AtomicInteger(0)
  private val expectedAddress: InetAddress by lazy { this.endpoint.address }

  /** Number of handshakes rejected specifically because the peer presented a different key. */
  val mismatches: Int
    get() = mismatchCount.get()

  val httpClient: OkHttpClient
  val webSocketClient: OkHttpClient

  init {
    val trustManager = PinnedTrustManager()
    val sslContext = SSLContext.getInstance("TLS")
    sslContext.init(null, arrayOf(trustManager), SecureRandom())

    val confinementInterceptor = Interceptor { chain ->
      val request = chain.request()
      if (!contains(request.url)) {
        throw IOException("Blocked request outside pinned desktop endpoint.")
      }
      chain.proceed(request)
    }

    val verifier = HostnameVerifier { hostname, session ->
      verifyHostnameAndSession(hostname, session)
    }

    httpClient = OkHttpClient.Builder()
      .sslSocketFactory(sslContext.socketFactory, trustManager)
      .hostnameVerifier(verifier)
      .addInterceptor(confinementInterceptor)
      .proxy(Proxy.NO_PROXY)
      .cache(null)
      .cookieJar(CookieJar.NO_COOKIES)
      .followRedirects(false)
      .followSslRedirects(false)
      .protocols(listOf(Protocol.HTTP_1_1))
      .connectionPool(
        if (disableSessionResumption) {
          ConnectionPool(0, 1, TimeUnit.MILLISECONDS)
        } else {
          ConnectionPool(4, 1, TimeUnit.MINUTES)
        },
      )
      .connectTimeout(8, TimeUnit.SECONDS)
      .readTimeout(8, TimeUnit.SECONDS)
      .writeTimeout(8, TimeUnit.SECONDS)
      .build()

    // Long-lived WebSocket streams must not be terminated by the 8-second HTTP read timeout.
    webSocketClient = httpClient.newBuilder()
      .readTimeout(0, TimeUnit.MILLISECONDS)
      .build()
  }

  /** Whether [url] targets exactly this desktop's HTTPS/WSS endpoint with no userinfo. */
  fun contains(url: HttpUrl): Boolean {
    if (url.scheme != "https") return false
    if (url.port != endpoint.port) return false
    if (url.username.isNotEmpty() || url.password.isNotEmpty()) return false
    return hostMatches(url.host)
  }

  fun invalidate() {
    tunnel?.close()
    httpClient.dispatcher.cancelAll()
    webSocketClient.dispatcher.cancelAll()
    val pool = httpClient.connectionPool
    val executor = httpClient.dispatcher.executorService
    Thread(
      {
        runCatching { pool.evictAll() }
        runCatching { executor.shutdown() }
      },
      "margent-conn-cleanup",
    ).apply {
      isDaemon = true
      start()
    }
  }

  /**
   * Matches only numeric IPv4 or IPv6 literals against [endpoint.bareHost] without ever invoking DNS.
   */
  private fun hostMatches(rawHost: String?): Boolean {
    if (rawHost.isNullOrEmpty()) return false
    val bare = rawHost.trimStart('[').trimEnd(']').lowercase()
    if (bare == endpoint.bareHost) return true
    if (!CanonicalEndpoint.isNumericIpLiteral(bare)) return false
    val canonical = runCatching {
      HttpUrl.Builder().scheme("https").host(bare).port(endpoint.port).build().host
    }.getOrNull() ?: return false
    return canonical == endpoint.bareHost
  }

  private fun verifyLeafPin(chain: Array<out X509Certificate>?): Boolean {
    val leaf = chain?.firstOrNull()
    val actualPin = leaf?.let { P256Pin.sha256Hex(it) }
    if (actualPin == pin) return true
    mismatchCount.incrementAndGet()
    return false
  }

  private fun verifyHostnameAndSession(hostname: String?, session: SSLSession?): Boolean {
    if (session == null) return false
    if (disableSessionResumption) {
      session.invalidate()
    }
    if (!hostMatches(hostname) || session.peerPort != endpoint.port) return false
    val peerCert = runCatching { session.peerCertificates.firstOrNull() as? X509Certificate }
      .getOrNull() ?: return false
    return P256Pin.sha256Hex(peerCert) == pin
  }

  private inner class PinnedTrustManager : X509ExtendedTrustManager() {
    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
      throw CertificateException("Client certificate authentication is not supported.")
    }

    override fun checkClientTrusted(
      chain: Array<out X509Certificate>?,
      authType: String?,
      socket: Socket?,
    ) {
      throw CertificateException("Client certificate authentication is not supported.")
    }

    override fun checkClientTrusted(
      chain: Array<out X509Certificate>?,
      authType: String?,
      engine: SSLEngine?,
    ) {
      throw CertificateException("Client certificate authentication is not supported.")
    }

    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
      if (!verifyLeafPin(chain)) {
        throw CertificateException("Desktop TLS public key did not match pin.")
      }
    }

    override fun checkServerTrusted(
      chain: Array<out X509Certificate>?,
      authType: String?,
      socket: Socket?,
    ) {
      val peerAddress = socket?.inetAddress
      val peerPort = socket?.port ?: -1
      if (peerAddress != expectedAddress || peerPort != endpoint.port) {
        throw CertificateException("Connected peer did not match pinned endpoint.")
      }
      if (!verifyLeafPin(chain)) {
        throw CertificateException("Desktop TLS public key did not match pin.")
      }
    }

    override fun checkServerTrusted(
      chain: Array<out X509Certificate>?,
      authType: String?,
      engine: SSLEngine?,
    ) {
      val peerHost = engine?.peerHost
      val peerPort = engine?.peerPort ?: -1
      if (!hostMatches(peerHost) || peerPort != endpoint.port) {
        throw CertificateException("SSL engine peer did not match pinned endpoint.")
      }
      if (!verifyLeafPin(chain)) {
        throw CertificateException("Desktop TLS public key did not match pin.")
      }
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
  }
}
