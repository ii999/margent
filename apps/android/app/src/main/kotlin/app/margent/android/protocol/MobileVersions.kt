package app.margent.android.protocol

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** Which application must be updated before a phone and a desktop can talk. */
@Serializable
enum class UpdateTarget {
  @SerialName("phone")
  PHONE,

  @SerialName("desktop")
  DESKTOP,

  @SerialName("both")
  BOTH,
}

@Serializable
data class VersionRange(val min: Int, val max: Int)

@Serializable
data class MobileVersionRanges(val service: VersionRange, val bridge: VersionRange)

/**
 * The protocol versions this build supports, sent on pairing and on each session check.
 * `packages/protocol/src/mobile.ts` defines the matching ranges for the desktop.
 */
object MobileVersions {
  const val PAIRING: Int = 1
  const val TUNNEL: Int = 2
  const val REVOKED_CLOSE_CODE: Int = 4001
  val SUPPORTED = MobileVersionRanges(
    service = VersionRange(min = 1, max = 1),
    bridge = VersionRange(min = 1, max = 1),
  )

  private val CONTROL_CHARS = Regex("[\\u0000-\\u001F\\u007F]")

  /** Sanitizes a device display name to satisfy `MobilePairRequest.name` (1..100 non-control chars). */
  fun sanitizeDeviceName(raw: String?): String {
    val cleaned = raw.orEmpty().replace(CONTROL_CHARS, "").trim().take(100)
    return cleaned.ifEmpty { "Android" }
  }
}
