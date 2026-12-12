package app.margent.android.protocol

import java.net.InetAddress
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import okhttp3.HttpUrl

/**
 * Direct IP origins carry an explicit port. Tunnel origins use a DNS name and implicit HTTPS port.
 */
data class CanonicalEndpoint(
  val origin: String,
  val bareHost: String,
  val port: Int,
) {
  val tunneled: Boolean get() = port == 443

  /** Host formatted for readers and HTTP headers, with brackets around IPv6 literals. */
  val displayHost: String
    get() = if (bareHost.contains(':')) "[$bareHost]" else bareHost

  val authority: String
    get() = if (tunneled) displayHost else "$displayHost:$port"

  val address: InetAddress by lazy { InetAddress.getByName(bareHost) }

  fun url(path: String, encodedQuery: String? = null): HttpUrl {
    val cleanPath = if (path.startsWith('/')) path else "/$path"
    val builder = HttpUrl.Builder()
      .scheme("https")
      .host(bareHost)
      .port(port)
      .encodedPath(cleanPath)
    if (encodedQuery != null) {
      builder.encodedQuery(encodedQuery)
    }
    return builder.build()
  }

  companion object {
    private val PUBLIC_ORIGIN =
      Regex("https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}")
    private val ORIGIN_REGEX =
      Regex("^https://(\\d{1,3}(?:\\.\\d{1,3}){3}|\\[[0-9a-f:]+]):([1-9]\\d{3,4})$")
    private val IPV4_LITERAL = Regex("^\\d{1,3}(?:\\.\\d{1,3}){3}$")
    private val IPV6_LITERAL = Regex("^[0-9a-f:]+$")

    /** Whether [bareHost] syntactically looks like a numeric IPv4 or bare IPv6 literal (no DNS names). */
    fun isNumericIpLiteral(bareHost: String): Boolean {
      if (IPV4_LITERAL.matches(bareHost)) {
        return bareHost.split('.').all { part ->
          !(part.length > 1 && part.startsWith('0')) && (part.toIntOrNull() in 0..255)
        }
      }
      return bareHost.contains(':') && IPV6_LITERAL.matches(bareHost)
    }

    fun parse(text: String): CanonicalEndpoint? {
      if (text.length <= 261 && PUBLIC_ORIGIN.matches(text)) {
        return CanonicalEndpoint(text, text.removePrefix("https://"), 443)
      }
      val match = ORIGIN_REGEX.matchEntire(text) ?: return null
      val hostToken = match.groupValues[1]
      val port = match.groupValues[2].toIntOrNull() ?: return null
      if (port !in 1024..65535) return null

      val bareHost =
        if (hostToken.startsWith('[')) {
          val inner = hostToken.removePrefix("[").removeSuffix("]")
          if (!inner.contains(':')) return null
          inner
        } else {
          val parts = hostToken.split('.')
          if (parts.size != 4) return null
          for (part in parts) {
            if (part.length > 1 && part.startsWith('0')) return null
            val octet = part.toIntOrNull() ?: return null
            if (octet !in 0..255) return null
          }
          hostToken
        }

      val built = runCatching {
        HttpUrl.Builder()
          .scheme("https")
          .host(bareHost)
          .port(port)
          .build()
      }.getOrNull() ?: return null

      // Ensure the canonical serialized origin matches the input string (e.g. canonical IPv6).
      val canonical = "https://${if (built.host.contains(':')) "[${built.host}]" else built.host}:${built.port}"
      if (canonical != text) return null

      // Ensure InetAddress accepts the numeric literal (4-byte IPv4 or 16-byte IPv6) without DNS.
      val resolved = runCatching { InetAddress.getByName(bareHost) }.getOrNull() ?: return null
      if (resolved.address.size != 4 && resolved.address.size != 16) return null

      return CanonicalEndpoint(origin = text, bareHost = built.host, port = port)
    }
  }
}

/**
 * A pairing code: the desktop's HTTPS origin, the SHA-256 pin of its TLS public key,
 * and a single-use secret. `docs/mobile-pairing-protocol.md` describes the encoding.
 */
data class PairingCode(
  val endpoint: CanonicalEndpoint,
  val pin: String,
  val secret: String,
) {
  override fun toString(): String = "PairingCode(endpoint=${endpoint.origin}, pin=${pin.take(8)}…)"

  sealed interface Scan {
    data class Pair(val code: PairingCode) : Scan
    data class Update(val target: UpdateTarget) : Scan
    data object Invalid : Scan
  }

  companion object {
    private val HEX64 = Regex("^[0-9a-f]{64}$")
    private val json = Json { ignoreUnknownKeys = true }

    fun decode(payload: ByteArray): Scan = decode(payload.toString(Charsets.UTF_8))

    /**
     * Reads `version` before any other field so a code from a newer or older desktop identifies
     * which application to update without exchanging secrets.
     */
    fun decode(text: String): Scan {
      val root = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull()
        ?: return Scan.Invalid
      val versionElement = root["version"] as? JsonPrimitive ?: return Scan.Invalid
      if (versionElement.isString) return Scan.Invalid
      val rawContent = versionElement.content
      if (rawContent == "true" || rawContent == "false") return Scan.Invalid
      val doubleVal = versionElement.doubleOrNull ?: return Scan.Invalid
      if (!doubleVal.isFinite() || doubleVal < 0.0 || doubleVal > 65535.0) return Scan.Invalid
      val version = doubleVal.toInt()
      if (version.toDouble() != doubleVal) return Scan.Invalid

      if (version != MobileVersions.PAIRING && version != MobileVersions.TUNNEL) {
        return Scan.Update(
          if (version > MobileVersions.TUNNEL) UpdateTarget.PHONE else UpdateTarget.DESKTOP,
        )
      }

      val endpointText = (root["endpoint"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        ?: return Scan.Invalid
      val pin = (root["pin"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        ?: return Scan.Invalid
      val secret = (root["secret"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        ?: return Scan.Invalid
      if (!isHex64(pin) || !isHex64(secret)) return Scan.Invalid
      val endpoint = CanonicalEndpoint.parse(endpointText) ?: return Scan.Invalid
      if (endpoint.tunneled != (version == MobileVersions.TUNNEL)) return Scan.Invalid
      return Scan.Pair(PairingCode(endpoint = endpoint, pin = pin, secret = secret))
    }

    fun isHex64(value: String): Boolean = HEX64.matches(value)
  }
}
