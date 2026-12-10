package app.margent.android.storage

import java.io.File
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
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

  private class JvmAesGcmCipher : DesktopCipher {
    private val key: SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val random = SecureRandom()

    override fun encrypt(plaintext: ByteArray, aad: ByteArray): ByteArray {
      val iv = ByteArray(12).also { random.nextBytes(it) }
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(128, iv))
      cipher.updateAAD(aad)
      val encrypted = cipher.doFinal(plaintext)
      return byteArrayOf(1) + iv + encrypted
    }

    override fun decrypt(ciphertext: ByteArray, aad: ByteArray): ByteArray {
      if (ciphertext.size < 1 + 12 + 16 || ciphertext[0] != 1.toByte()) {
        throw StorageException("Bad envelope")
      }
      val iv = ciphertext.copyOfRange(1, 13)
      val payload = ciphertext.copyOfRange(13, ciphertext.size)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
      cipher.updateAAD(aad)
      return cipher.doFinal(payload)
    }
  }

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
