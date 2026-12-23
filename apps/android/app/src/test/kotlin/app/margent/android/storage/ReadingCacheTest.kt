package app.margent.android.storage

import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ReadingCacheTest {
  @get:Rule val temporary = TemporaryFolder()
  private val cipher = JvmAesGcmCipher()
  private val book = "source0001/version001"
  private val picture = "a".repeat(32) + ".png"
  private val asset = requireNotNull(ReadingCache.resourceKey("/api/sources/source0001/versions/version001/assets/$picture"))
  private val index = requireNotNull(ReadingCache.resourceKey("/"))
  private val content = ReadingCache.Resource(
    mapOf("Content-Type" to "text/html", "Content-Security-Policy" to "default-src 'none'"),
    "Private content".encodeToByteArray(),
  )

  private fun reader(pin: String = "first", device: String = "phone") =
    ReadingCache(temporary.root, pin, device, cipher)

  @Test fun anEnrollmentCanRestartOfflineWithoutSharingRecordsOrExecutableContent() {
    val original = reader()
    original.store(index, content)
    assertFalse(original.canRestore())
    original.perform("write", "library", "Private library")
    original.perform("write", "$book/chapter-9", "Private chapter")
    original.store(asset, content)
    original.close()

    val restored = reader()
    assertTrue(restored.canRestore())
    assertEquals("Private chapter", restored.perform("read", "$book/chapter-9", null))
    assertEquals(content.headers, restored.resource(index)?.headers)
    assertArrayEquals(content.bytes, restored.resource(asset)?.bytes)
    for (other in listOf(reader("second"), reader(device = "another enrollment"))) {
      assertFalse(other.canRestore())
      assertNull(other.perform("read", "library", null))
      assertNull(other.resource(asset))
    }
    assertFalse(temporary.root.walkTopDown().filter(File::isFile).any { "Private" in it.readText() })
    assertThrows(IllegalStateException::class.java) { original.perform("write", "positions", "late") }
  }

  @Test fun onlyTheTransportCanPublishReaderCodeAndImageBytes() {
    val reader = reader()
    for (key in listOf("web/index", asset, "../other/library", "$book/../../web/index", "/library")) {
      assertThrows(IllegalArgumentException::class.java) { reader.perform("write", key, "other") }
      assertThrows(IllegalArgumentException::class.java) { reader.perform("discard", key, null) }
    }
    for (path in listOf("/api/settings", "/mobile/session", "/api/library", "/assets/../index.html")) {
      assertNull(ReadingCache.resourceKey(path))
    }
  }

  @Test fun retiringAVersionAndForgettingAComputerHaveDifferentScopes() {
    val first = reader()
    val other = reader("second")
    for (cache in listOf(first, other)) {
      cache.perform("write", "library", "Shelf")
      cache.perform("write", "$book/outline", "First edition")
      cache.perform("write", "source0001/version002/outline", "Second edition")
      cache.store(index, content)
      cache.store(asset, content)
    }
    first.perform("discard", book, null)
    assertNull(first.resource(asset))
    assertNull(first.perform("read", "$book/outline", null))
    assertEquals("Second edition", first.perform("read", "source0001/version002/outline", null))
    assertTrue(first.canRestore())
    first.close()
    ReadingCache.forget(temporary.root, "first")
    assertFalse(reader().canRestore())
    assertNull(reader().perform("read", "source0001/version002/outline", null))
    assertTrue(other.canRestore())
    assertArrayEquals(content.bytes, other.resource(asset)?.bytes)
  }
}
