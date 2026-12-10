package app.margent.android.storage

import android.content.Context
import android.content.SharedPreferences

/**
 * Remembers which desktop was open last and the opaque document route fragment (`/read/...`)
 * open there, holding no library text or credentials.
 */
interface ReaderPlaceStore {
  var lastDesktop: String?
  fun route(pin: String): String?
  fun setRoute(pin: String, route: String?)
  fun forget(pin: String)
}

class SharedPrefsReaderPlaceStore(context: Context) : ReaderPlaceStore {
  private val prefs: SharedPreferences =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  override var lastDesktop: String?
    get() = prefs.getString(KEY_LAST_DESKTOP, null)
    set(value) {
      prefs.edit().apply {
        if (value == null) remove(KEY_LAST_DESKTOP) else putString(KEY_LAST_DESKTOP, value)
      }.apply()
    }

  override fun route(pin: String): String? =
    prefs.getString(routeKey(pin), null)?.takeIf { it.startsWith("/read/") }

  override fun setRoute(pin: String, route: String?) {
    val safeRoute = route?.takeIf { it.startsWith("/read/") }
    prefs.edit().apply {
      if (safeRoute == null) remove(routeKey(pin)) else putString(routeKey(pin), safeRoute)
    }.apply()
  }

  override fun forget(pin: String) {
    prefs.edit().apply {
      remove(routeKey(pin))
      if (prefs.getString(KEY_LAST_DESKTOP, null) == pin) remove(KEY_LAST_DESKTOP)
    }.apply()
  }

  private fun routeKey(pin: String): String = "route.$pin"

  companion object {
    private const val PREFS_NAME = "margent_reader_place"
    private const val KEY_LAST_DESKTOP = "lastDesktop"
  }
}

class InMemoryReaderPlaceStore : ReaderPlaceStore {
  override var lastDesktop: String? = null
  private val routes = mutableMapOf<String, String>()

  override fun route(pin: String): String? = routes[pin]

  override fun setRoute(pin: String, route: String?) {
    val safeRoute = route?.takeIf { it.startsWith("/read/") }
    if (safeRoute == null) routes.remove(pin) else routes[pin] = safeRoute
  }

  override fun forget(pin: String) {
    routes.remove(pin)
    if (lastDesktop == pin) lastDesktop = null
  }
}
