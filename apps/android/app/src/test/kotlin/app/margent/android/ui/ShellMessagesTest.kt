package app.margent.android.ui

import java.lang.reflect.Modifier
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The application reads every field of the messages in `packages/protocol/fixtures/shell`. */
class ShellMessagesTest {
  @Test
  fun readsEveryChromeState() {
    for (message in samples("mobile")) {
      val decoded: Any? = when (val state = MobileChromeState.parse(message)) {
        is MobileChromeState.Library -> state.state
        is MobileChromeState.Reader -> state.state
        null -> null
      }
      val expected = JsonObject(message - setOf("screen", "preferences", "settingsSections"))
      assertEquals(expected, decoded?.let(::plain))
    }
  }

  @Test
  fun readsEveryPreference() {
    // The web core alone uses these on a phone.
    val unused = setOf(
      "systemAccent",
      "twoPage",
      "updateCheck",
      "voiceAuthorized",
      "voiceModel",
      "voiceSpeaker",
      "welcomeClosed",
    )
    var preferences = MobilePreferences()
    for (message in samples("preferences").filter { it.isNotEmpty() }) {
      preferences = preferences.withApplied(message)
      assertEquals(JsonObject(message - unused), plain(preferences))
    }
  }

  private fun samples(name: String): List<JsonObject> {
    val text = checkNotNull(javaClass.getResource("/shell/$name.json")).readText()
    val messages = Json.parseToJsonElement(text).jsonArray.map { it.jsonObject }
    assertTrue(messages.isNotEmpty())
    return messages
  }

  /** The decoded value in the form of the message it came from; an absent field stays absent. */
  private fun plain(value: Any): JsonElement = when (value) {
    is String -> JsonPrimitive(value)
    is Number -> JsonPrimitive(value)
    is Boolean -> JsonPrimitive(value)
    is List<*> -> JsonArray(value.map { plain(checkNotNull(it)) })
    is Enum<*> -> plain(checkNotNull(value.javaClass.getMethod("getId").invoke(value)))
    else -> JsonObject(
      value.javaClass.declaredFields
        .filterNot { Modifier.isStatic(it.modifiers) }
        .mapNotNull { field ->
          field.isAccessible = true
          field.get(value)?.let { field.name to plain(it) }
        }
        .toMap(),
    )
  }
}
