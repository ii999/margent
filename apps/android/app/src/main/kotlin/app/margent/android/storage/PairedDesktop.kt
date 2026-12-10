package app.margent.android.storage

import app.margent.android.protocol.CanonicalEndpoint
import kotlinx.serialization.Serializable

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
) {
  val parsedEndpoint: CanonicalEndpoint?
    get() = CanonicalEndpoint.parse(endpoint)

  val displayHost: String
    get() = parsedEndpoint?.displayHost ?: endpoint

  override fun toString(): String =
    "PairedDesktop(pin=${pin.take(8)}…, endpoint=$endpoint, name=$name, deviceId=$deviceId)"
}
