package app.margent.android.storage

import android.content.Context
import android.util.Log
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** The cache is scoped to an enrollment. Only the transport can store executable resources. */
class ReadingCache(
  root: File,
  pin: String,
  deviceId: String,
  private val cipher: DesktopCipher = AndroidKeystoreCipher("app.margent.android.reading-cache.v1"),
) {
  data class Resource(val headers: Map<String, String>, val bytes: ByteArray)

  private val owner = digest(pin) + "/" + digest(deviceId)
  private val directory = File(root, owner)
  @Volatile private var closed = false

  fun close() {
    closed = true
  }

  fun canRestore(): Boolean =
    File(directory, "library").isFile && resource("web/index") != null

  fun perform(operation: String, key: String, value: String?): String? {
    if (operation == "discard" && BOOK.matches(key)) {
      synchronized(lock) {
        check(!closed)
        remove(File(directory, key))
      }
      return null
    }
    require(RECORD.matches(key)) { "Invalid reading cache key." }
    return when (operation) {
      "read" -> read(key)?.decodeToString()
      "write" -> {
        write(key, requireNotNull(value).encodeToByteArray())
        null
      }
      else -> throw IllegalArgumentException("Unknown reading cache operation.")
    }
  }

  fun resource(key: String): Resource? {
    return try {
      val bytes = read(key) ?: return null
      DataInputStream(ByteArrayInputStream(bytes)).use { stream ->
        Resource(Json.decodeFromString(stream.readUTF()), stream.readBytes())
      }
    } catch (error: Exception) {
      Log.w(TAG, "Could not read a cached reader resource.", error)
      null
    }
  }

  fun store(key: String, resource: Resource) {
    val out = ByteArrayOutputStream()
    DataOutputStream(out).use { stream ->
      stream.writeUTF(Json.encodeToString(resource.headers))
      stream.write(resource.bytes)
    }
    write(key, out.toByteArray())
  }

  private fun read(key: String): ByteArray? {
    val file = File(directory, key)
    if (!file.isFile || closed) return null
    return cipher.decrypt(file.readBytes(), (owner + "/" + key).encodeToByteArray())
  }

  private fun write(key: String, data: ByteArray) {
    val file = File(directory, key)
    synchronized(lock) {
      check(!closed)
      // Only one first write may create the keystore key for the cache.
      val encrypted = cipher.encrypt(data, (owner + "/" + key).encodeToByteArray())
      val parent = requireNotNull(file.parentFile)
      Files.createDirectories(parent.toPath())
      val temp = File.createTempFile("reading-", ".tmp", parent)
      try {
        temp.writeBytes(encrypted)
        Files.move(
          temp.toPath(), file.toPath(),
          StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING,
        )
      } finally {
        Files.deleteIfExists(temp.toPath())
      }
    }
  }

  companion object {
    private const val TAG = "ReadingCache"
    private const val ID = "[a-z0-9]{10}"
    private const val IMAGE = "[a-f0-9]{32}\\.(?:png|jpg|gif|webp|avif|svg)"
    private val BOOK = Regex("$ID(?:/$ID)?")
    private val RECORD = Regex("library|preferences|positions|$ID/$ID/(?:outline|layer|chapter-[0-9]+)")
    private val STATIC = Regex("/assets/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*")
    private val ASSET = Regex("/api/sources/($ID)/versions/($ID)/assets/$IMAGE")
    private val FETCHED = Regex("/api/sources/($ID)/fetched/$ID/$IMAGE")
    private val lock = Any()

    private fun digest(input: String) = MessageDigest.getInstance("SHA-256")
      .digest(input.encodeToByteArray()).joinToString("") { "%02x".format(it) }

    private fun root(context: Context) = File(context.noBackupFilesDir, "margent/reading-v1")

    fun create(context: Context, desktop: PairedDesktop) =
      ReadingCache(root(context), desktop.pin, desktop.deviceId)

    fun forget(context: Context, pin: String) = forget(root(context), pin)

    internal fun forget(root: File, pin: String) {
      synchronized(lock) { remove(File(root, digest(pin))) }
    }

    private fun remove(file: File) {
      if (file.exists() && !file.deleteRecursively()) throw IOException("Could not remove saved reading content.")
    }

    fun resourceKey(path: String): String? {
      if (path == "/") return "web/index"
      if (STATIC.matches(path)) return "web/" + digest(path)
      ASSET.matchEntire(path)?.let {
        return it.groupValues[1] + "/" + it.groupValues[2] + "/image-" + digest(path)
      }
      FETCHED.matchEntire(path)?.let { return it.groupValues[1] + "/image-" + digest(path) }
      return null
    }
  }
}
