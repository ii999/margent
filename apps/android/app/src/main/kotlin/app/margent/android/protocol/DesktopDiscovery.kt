package app.margent.android.protocol

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.util.Log
import java.net.Inet6Address
import java.security.MessageDigest
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl

/** DNS-SD identifies candidates only. The caller still authenticates every connection. */
@Suppress("DEPRECATION") // Android 13 supports the original resolveService API.
internal suspend fun discoverDesktop(context: Context, pin: String): List<CanonicalEndpoint> {
  val manager = context.getSystemService(NsdManager::class.java) ?: return emptyList()
  val result = CompletableDeferred<List<CanonicalEndpoint>>()
  val resolver = object : NsdManager.ResolveListener {
    override fun onResolveFailed(info: NsdServiceInfo, code: Int) {
      Log.w("MargentDiscovery", "Service resolution failed ($code)")
      result.complete(emptyList())
    }

    override fun onServiceResolved(info: NsdServiceInfo) {
      val addresses = if (Build.VERSION.SDK_INT >= 34) info.hostAddresses else listOfNotNull(info.host)
      if (info.port !in 1024..65535) {
        result.complete(emptyList())
        return
      }
      result.complete(addresses.sortedBy { it is Inet6Address }.mapNotNull { address ->
        val lan = if (address is Inet6Address) {
          (address.address[0].toInt() and 0xfe) == 0xfc
        } else {
          address.isSiteLocalAddress
        }
        if (!lan) return@mapNotNull null
        val ip = address.hostAddress?.substringBefore('%') ?: return@mapNotNull null
        val url = HttpUrl.Builder().scheme("https").host(ip).port(info.port).build()
        CanonicalEndpoint.parse(url.toString().removeSuffix("/"))
      }.distinct())
    }
  }
  val listener = object : NsdManager.DiscoveryListener {
    override fun onDiscoveryStarted(type: String) = Unit
    override fun onDiscoveryStopped(type: String) = Unit
    override fun onServiceLost(info: NsdServiceInfo) = Unit
    override fun onStartDiscoveryFailed(type: String, code: Int) {
      Log.w("MargentDiscovery", "Discovery could not start ($code)")
      result.complete(emptyList())
    }
    override fun onStopDiscoveryFailed(type: String, code: Int) {
      Log.w("MargentDiscovery", "Discovery could not stop ($code)")
    }

    override fun onServiceFound(info: NsdServiceInfo) {
      if (!result.isActive) return
      val parts = info.serviceName.split('-')
      if (parts.size != 3 || !parts[0].equals("Margent", ignoreCase = true) || parts[1].length != 16) return
      val hint = MessageDigest.getInstance("SHA-256").digest((parts[1] + pin).toByteArray())
        .take(8).joinToString("") { "%02x".format(it) }
      if (parts[2] != hint) return
      try {
        manager.resolveService(info, resolver)
      } catch (error: IllegalArgumentException) {
        Log.w("MargentDiscovery", "Could not start another resolver", error)
      } catch (error: SecurityException) {
        result.complete(emptyList())
      }
    }
  }
  var started = false
  return try {
    manager.discoverServices("_margent._tcp", NsdManager.PROTOCOL_DNS_SD, listener)
    started = true
    withTimeoutOrNull(1800) { result.await() }.orEmpty()
  } catch (error: SecurityException) {
    Log.w("MargentDiscovery", "Local service discovery denied", error)
    emptyList()
  } finally {
    result.cancel()
    if (started) {
      try {
        manager.stopServiceDiscovery(listener)
      } catch (error: IllegalArgumentException) {
        Log.w("MargentDiscovery", "Service discovery already stopped", error)
      }
    }
  }
}
