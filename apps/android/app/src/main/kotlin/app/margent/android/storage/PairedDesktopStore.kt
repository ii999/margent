package app.margent.android.storage

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.io.FileOutputStream
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

class StorageException(message: String, cause: Throwable? = null) : Exception(message, cause)

/** Encrypts and authenticates the serialized paired-desktops blob. */
interface DesktopCipher {
  fun encrypt(plaintext: ByteArray, aad: ByteArray): ByteArray
  fun decrypt(ciphertext: ByteArray, aad: ByteArray): ByteArray
}

/**
 * Encrypts paired desktop credentials with an app-specific AES-256-GCM key stored in
 * `AndroidKeyStore`. Each write uses a fresh random 12-byte IV, a 128-bit GCM authentication tag,
 * and schema-bound AAD.
 */
class AndroidKeystoreCipher(
  private val keyAlias: String = DEFAULT_KEY_ALIAS,
) : DesktopCipher {
  private fun getExistingKey(): SecretKey {
    val store = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    return store.getKey(keyAlias, null) as? SecretKey
      ?: throw StorageException("Android Keystore key is unavailable.")
  }

  private fun getOrCreateKey(): SecretKey {
    val store = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    val existing = store.getKey(keyAlias, null) as? SecretKey
    if (existing != null) return existing

    val spec = KeyGenParameterSpec.Builder(
      keyAlias,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .setRandomizedEncryptionRequired(true)
      .build()
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    generator.init(spec)
    return generator.generateKey()
  }

  override fun encrypt(plaintext: ByteArray, aad: ByteArray): ByteArray {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
    cipher.updateAAD(aad)
    val iv = cipher.iv
    if (iv.size != IV_BYTES) {
      throw StorageException("Unexpected GCM IV length: ${iv.size}")
    }
    val encrypted = cipher.doFinal(plaintext)
    val out = ByteArray(1 + IV_BYTES + encrypted.size)
    out[0] = FORMAT_VERSION
    System.arraycopy(iv, 0, out, 1, IV_BYTES)
    System.arraycopy(encrypted, 0, out, 1 + IV_BYTES, encrypted.size)
    return out
  }

  override fun decrypt(ciphertext: ByteArray, aad: ByteArray): ByteArray {
    if (ciphertext.size < 1 + IV_BYTES + TAG_BYTES || ciphertext[0] != FORMAT_VERSION) {
      throw StorageException("Invalid encrypted pairings format.")
    }
    val iv = ciphertext.copyOfRange(1, 1 + IV_BYTES)
    val payload = ciphertext.copyOfRange(1 + IV_BYTES, ciphertext.size)
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, getExistingKey(), GCMParameterSpec(TAG_BITS, iv))
    cipher.updateAAD(aad)
    return cipher.doFinal(payload)
  }

  companion object {
    const val DEFAULT_KEY_ALIAS = "app.margent.android.paired-desktops.v1"
    const val FORMAT_VERSION: Byte = 1
    const val IV_BYTES = 12
    const val TAG_BITS = 128
    const val TAG_BYTES = TAG_BITS / 8
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
  }
}

interface PairedDesktopStore {
  @Throws(StorageException::class)
  fun all(): List<PairedDesktop>

  @Throws(StorageException::class)
  fun save(desktop: PairedDesktop)

  @Throws(StorageException::class)
  fun remove(pin: String)
}

/**
 * Persists paired desktops in one encrypted private file, replaced atomically via a temporary
 * sibling file. Corrupt or unreadable storage throws [StorageException] rather than wiping records.
 */
class FilePairedDesktopStore(
  private val file: File,
  private val cipher: DesktopCipher,
  private val placeStore: ReaderPlaceStore? = null,
) : PairedDesktopStore {
  private val lock = Any()
  private val json = Json { ignoreUnknownKeys = true }

  override fun all(): List<PairedDesktop> = synchronized(lock) {
    readAllLocked()
  }

  override fun save(desktop: PairedDesktop) = synchronized(lock) {
    val current = readAllLocked().filterNot { it.pin == desktop.pin } + desktop
    writeAllLocked(current)
  }

  override fun remove(pin: String) {
    synchronized(lock) {
      val current = readAllLocked()
      val updated = current.filterNot { it.pin == pin }
      if (updated.size != current.size) {
        writeAllLocked(updated)
      }
      placeStore?.forget(pin)
    }
  }

  private fun readAllLocked(): List<PairedDesktop> {
    if (!file.exists()) return emptyList()
    return try {
      val encrypted = file.readBytes()
      if (encrypted.isEmpty()) throw StorageException("Paired desktops storage file is empty.")
      val plaintext = cipher.decrypt(encrypted, SCHEMA_AAD)
      val items = json.decodeFromString<List<PairedDesktop>>(plaintext.toString(Charsets.UTF_8))
      items.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
    } catch (error: StorageException) {
      throw error
    } catch (error: Exception) {
      throw StorageException("Failed to read paired desktops.", error)
    }
  }

  private fun writeAllLocked(items: List<PairedDesktop>) {
    try {
      val parent = file.parentFile ?: throw StorageException("Missing storage directory.")
      if (!parent.exists() && !parent.mkdirs()) {
        throw StorageException("Could not create storage directory.")
      }
      val sorted = items.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
      val plaintext = json.encodeToString(sorted).toByteArray(Charsets.UTF_8)
      val encrypted = cipher.encrypt(plaintext, SCHEMA_AAD)
      val temp = File.createTempFile("paired-desktops-", ".tmp", parent)
      try {
        FileOutputStream(temp).use { out ->
          out.write(encrypted)
          out.flush()
          out.fd.sync()
        }
        try {
          Files.move(
            temp.toPath(),
            file.toPath(),
            StandardCopyOption.REPLACE_EXISTING,
            StandardCopyOption.ATOMIC_MOVE,
          )
        } catch (_: AtomicMoveNotSupportedException) {
          Files.move(temp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
        }
      } finally {
        if (temp.exists()) temp.delete()
      }
    } catch (error: StorageException) {
      throw error
    } catch (error: Exception) {
      throw StorageException("Failed to write paired desktops.", error)
    }
  }

  companion object {
    val SCHEMA_AAD: ByteArray = "margent-paired-desktops-v1".toByteArray(Charsets.UTF_8)

    fun create(context: Context, placeStore: ReaderPlaceStore): FilePairedDesktopStore {
      val dir = File(context.noBackupFilesDir, "margent")
      return FilePairedDesktopStore(
        file = File(dir, "paired-desktops.bin"),
        cipher = AndroidKeystoreCipher(),
        placeStore = placeStore,
      )
    }
  }
}
