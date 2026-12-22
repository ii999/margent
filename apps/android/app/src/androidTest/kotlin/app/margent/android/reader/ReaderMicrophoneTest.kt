package app.margent.android.reader

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.webkit.PermissionRequest
import android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE
import android.webkit.PermissionRequest.RESOURCE_VIDEO_CAPTURE
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReaderMicrophoneTest {
  @Test
  fun webViewCanSelectAnAudioDeviceOnceTheReaderGrantsMicrophoneAccess() {
    val app = ApplicationProvider.getApplicationContext<Context>()
    assertEquals(
      PackageManager.PERMISSION_GRANTED,
      app.checkSelfPermission(Manifest.permission.MODIFY_AUDIO_SETTINGS),
    )
  }

  private class Request(
    val url: String = ReaderTransport.READER_ORIGIN,
    val permissions: Array<String> = arrayOf(RESOURCE_AUDIO_CAPTURE),
  ) : PermissionRequest() {
    var result: List<String>? = null

    override fun getOrigin(): Uri = Uri.parse(url)
    override fun getResources(): Array<String> = permissions
    override fun grant(resources: Array<String>) {
      result = resources.toList()
    }

    override fun deny() {
      result = emptyList()
    }
  }

  @Test
  fun onlyOneLocalMicrophoneRequestCanPromptForAccess() {
    val mic = ReaderMicrophone { "/read/a" }
    var prompts = 0
    val local = Request()
    val refused = listOf(
      Request("https://other.example"),
      Request("http://reader.margent.internal"),
      Request(permissions = arrayOf(RESOURCE_VIDEO_CAPTURE, RESOURCE_AUDIO_CAPTURE)),
      Request(permissions = arrayOf(RESOURCE_VIDEO_CAPTURE)),
    )
    for (request in refused) {
      mic.request(request) { prompts++ }
      assertEquals(emptyList<String>(), request.result)
    }
    mic.request(local) { prompts++ }
    val concurrent = Request()
    mic.request(concurrent) { prompts++ }
    assertEquals(1, prompts)
    assertNull(local.result)
    assertEquals(emptyList<String>(), concurrent.result)
    mic.resolve(true)
    assertEquals(listOf(RESOURCE_AUDIO_CAPTURE), local.result)
  }

  @Test
  fun aLatePermissionResultNeverTransfersToAnotherBook() {
    var route: String? = "/read/a"
    val mic = ReaderMicrophone { route }
    val initial = Request()
    mic.request(initial) {}
    route = "/read/b"
    mic.resolve(true)
    assertEquals(emptyList<String>(), initial.result)
    val cancelled = Request()
    mic.request(cancelled) {}
    mic.cancel(cancelled)
    mic.resolve(true)
    assertNull(cancelled.result)
    val denied = Request()
    mic.request(denied) {}
    mic.resolve(false)
    assertEquals(emptyList<String>(), denied.result)
    route = null
    val hidden = Request()
    mic.request(hidden) { error("No active reader") }
    assertEquals(emptyList<String>(), hidden.result)
  }
}
