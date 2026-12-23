package app.margent.android.storage

import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class JvmAesGcmCipher : DesktopCipher {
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
