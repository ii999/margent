package app.margent.android.storage

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PairedDesktopStoreTest {
  @get:Rule
  val tempFolder = TemporaryFolder()

  @Test
  fun savesSortsUpdatesAndRemovesDesktops() {
    val file = File(tempFolder.root, "nested/paired-desktops.bin")
    val places = InMemoryReaderPlaceStore()
    val store = FilePairedDesktopStore(file, JvmAesGcmCipher(), places)

    val mac = PairedDesktop(
      pin = "a".repeat(64),
      endpoint = "https://192.168.1.10:4318",
      name = "Work Mac",
      deviceId = "1".repeat(32),
      credential = "2".repeat(64),
    )
    val pc = PairedDesktop(
      pin = "b".repeat(64),
      endpoint = "https://192.168.1.20:4318",
      name = "Home PC",
      deviceId = "3".repeat(32),
      credential = "4".repeat(64),
    )

    store.save(mac)
    store.save(pc)
    assertEquals(listOf("Home PC", "Work Mac"), store.all().map { it.name })

    store.save(mac.copy(name = "Alpha Mac"))
    assertEquals(listOf("Alpha Mac", "Home PC"), store.all().map { it.name })

    places.lastDesktop = mac.pin
    places.setRoute(mac.pin, "/read/abc1234567")
    store.remove(mac.pin)
    assertEquals(listOf("Home PC"), store.all().map { it.name })
    assertNull(places.lastDesktop)
    assertNull(places.route(mac.pin))
  }

  @Test
  fun tamperedCiphertextThrowsWithoutWipingFile() {
    val file = File(tempFolder.root, "paired-desktops.bin")
    val store = FilePairedDesktopStore(file, JvmAesGcmCipher())
    store.save(
      PairedDesktop(
        pin = "a".repeat(64),
        endpoint = "https://127.0.0.1:4318",
        name = "Desktop",
        deviceId = "1".repeat(32),
        credential = "2".repeat(64),
      ),
    )
    val bytes = file.readBytes()
    bytes[bytes.lastIndex] = (bytes[bytes.lastIndex].toInt() xor 0xFF).toByte()
    file.writeBytes(bytes)

    try {
      store.all()
      fail("Expected StorageException on tampered ciphertext")
    } catch (_: StorageException) {
      assertTrue(file.exists())
      assertTrue(file.length() > 0)
    }

    // An existing 0-byte file must also fail explicitly as corruption.
    file.writeBytes(ByteArray(0))
    try {
      store.all()
      fail("Expected StorageException on 0-byte storage file")
    } catch (_: StorageException) {
      assertTrue(file.exists())
    }
  }
}
