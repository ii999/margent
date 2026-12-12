package app.margent.android.storage

import app.margent.android.protocol.CanonicalEndpoint
import kotlinx.serialization.Serializable

@Serializable
data class DesktopRoutes(
  val name: String,
  val automatic: Boolean,
  val local: String? = null,
  val domain: String? = null,
)

/**
 * A desktop this phone has paired with. The desktop's TLS public-key [pin] identifies it;
 * [endpoint] can change when the desktop moves to another address.
 */
@Serializable
data class PairedDesktop(
  val pin: String,
  val endpoint: String,
  val name: String,
  val deviceId: String,
  val credential: String,
  val routes: DesktopRoutes? = null,
  val customName: Boolean? = null,
) {
  val parsedEndpoint: CanonicalEndpoint?
    get() = CanonicalEndpoint.parse(endpoint)

  // Older apps retained the first IP in a generated label even after a rescan.
  val usesGeneratedName: Boolean
    get() {
      customName?.let { return !it }
      val host = when {
        name.startsWith("Computer at ") -> name.removePrefix("Computer at ")
        name.startsWith("位于 ") && name.endsWith(" 的电脑") -> name.removePrefix("位于 ").removeSuffix(" 的电脑")
        else -> return false
      }
      return CanonicalEndpoint.parse("https://$host:1024") != null ||
        CanonicalEndpoint.parse("https://$host") != null
    }

  val local: CanonicalEndpoint?
    get() = routes?.local?.let { CanonicalEndpoint.parse(it) }?.takeUnless { it.tunneled }
      ?: parsedEndpoint?.takeUnless { it.tunneled }

  val domain: CanonicalEndpoint?
    get() = routes?.domain?.let { CanonicalEndpoint.parse(it) }?.takeIf { it.tunneled }
      ?: parsedEndpoint?.takeIf { it.tunneled }

  fun recognizes(origin: String): Boolean =
    endpoint == origin || local?.origin == origin || domain?.origin == origin

  val displayHost: String
    get() = parsedEndpoint?.displayHost ?: endpoint

  override fun toString(): String =
    "PairedDesktop(pin=${pin.take(8)}…, endpoint=$endpoint, name=$name, deviceId=$deviceId)"
}
