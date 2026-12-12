package app.margent.android.protocol

import app.margent.android.storage.DesktopRoutes
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * The two native HTTPS requests of the mobile pairing protocol, executed strictly over
 * a [PinnedConnection].
 */
class HostClient(val connection: PinnedConnection) {
  sealed interface Check {
    data object Ready : Check
    data object Revoked : Check
    data class Incompatible(val target: UpdateTarget) : Check
    data object IdentityChanged : Check
    data class Unreachable(val cause: Throwable? = null) : Check
  }

  sealed interface Pairing {
    data class Paired(val deviceId: String, val credential: String) : Pairing
    data object Refused : Pairing
    data class Incompatible(val target: UpdateTarget) : Pairing
    data object IdentityChanged : Pairing
    data class Unreachable(val cause: Throwable? = null) : Pairing
  }

  @Serializable
  private data class SessionResponse(val deviceId: String, val routes: DesktopRoutes? = null)

  suspend fun checkSession(
    credential: String,
    onReady: (DesktopRoutes?) -> Unit = {},
  ): Check = withContext(Dispatchers.IO) {
    if (!connection.prepare()) return@withContext Check.Unreachable()
    val body = json.encodeToString(MobileVersions.SUPPORTED).toRequestBody(JSON_MEDIA_TYPE)
    val request = Request.Builder()
      .url(connection.endpoint.url("/mobile/session"))
      .post(body)
      .header("Authorization", "Bearer $credential")
      .build()
    val beforeMismatches = connection.mismatches
    try {
      val call = connection.httpClient.newCall(request)
      if (connection.pairingVersion == MobileVersions.PAIRING) call.timeout().timeout(3, TimeUnit.SECONDS)
      call.execute().use { response ->
        val text = response.body?.string().orEmpty()
        when (response.code) {
          200 -> {
            val session = runCatching { json.decodeFromString<SessionResponse>(text) }.getOrNull()
              ?: return@withContext Check.Unreachable()
            onReady(session.routes)
            Check.Ready
          }
          401 -> Check.Revoked
          409 -> Check.Incompatible(decodeIncompatible(text))
          else -> Check.Unreachable()
        }
      }
    } catch (error: IOException) {
      if (connection.mismatches > beforeMismatches) {
        Check.IdentityChanged
      } else {
        Check.Unreachable(error)
      }
    }
  }

  /**
   * Redeems a single-use pairing [secret]. [proof] is the saved credential for this pin, sent only
   * after `checkSession` confirmed it at the new endpoint so the desktop preserves the device ID
   * and reading positions.
   */
  suspend fun pair(secret: String, name: String, proof: String?): Pairing =
    withContext(Dispatchers.IO) {
      if (!connection.prepare()) return@withContext Pairing.Unreachable()
      val payload = PairRequest(
        version = connection.pairingVersion,
        name = MobileVersions.sanitizeDeviceName(name),
        secret = secret,
        versions = MobileVersions.SUPPORTED,
      )
      val requestBuilder = Request.Builder()
        .url(connection.endpoint.url("/mobile/pair"))
        .post(json.encodeToString(payload).toRequestBody(JSON_MEDIA_TYPE))
      if (proof != null) {
        requestBuilder.header("Authorization", "Bearer $proof")
      }
      val beforeMismatches = connection.mismatches
      try {
        connection.httpClient.newCall(requestBuilder.build()).execute().use { response ->
          val text = response.body?.string().orEmpty()
          when (response.code) {
            200 -> {
              val enrollment = runCatching { json.decodeFromString<EnrollmentResponse>(text) }
                .getOrNull()
              if (
                enrollment == null ||
                !DEVICE_ID_REGEX.matches(enrollment.deviceId) ||
                !PairingCode.isHex64(enrollment.credential)
              ) {
                Pairing.Unreachable()
              } else {
                Pairing.Paired(
                  deviceId = enrollment.deviceId,
                  credential = enrollment.credential,
                )
              }
            }
            403 -> Pairing.Refused
            409 -> Pairing.Incompatible(decodeIncompatible(text))
            else -> Pairing.Unreachable()
          }
        }
      } catch (error: IOException) {
        if (connection.mismatches > beforeMismatches) {
          Pairing.IdentityChanged
        } else {
          Pairing.Unreachable(error)
        }
      }
    }

  private fun decodeIncompatible(body: String): UpdateTarget =
    runCatching { json.decodeFromString<IncompatibleResponse>(body).update }
      .getOrDefault(UpdateTarget.PHONE)

  @Serializable
  private data class PairRequest(
    val version: Int,
    val name: String,
    val secret: String,
    val versions: MobileVersionRanges,
  )

  @Serializable
  private data class EnrollmentResponse(
    val deviceId: String,
    val credential: String,
  )

  @Serializable
  private data class IncompatibleResponse(val update: UpdateTarget)

  companion object {
    private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    private val DEVICE_ID_REGEX = Regex("^[a-f0-9]{32}$")
    private val json = Json { ignoreUnknownKeys = true }
  }
}
