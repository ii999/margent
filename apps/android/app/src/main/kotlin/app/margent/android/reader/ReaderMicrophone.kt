package app.margent.android.reader

import android.webkit.PermissionRequest

/** A permission dialog may outlive the document that requested the microphone. */
internal class ReaderMicrophone(private val activeRoute: () -> String?) {
  private class Pending(val request: PermissionRequest, val route: String)
  private var pending: Pending? = null

  fun request(request: PermissionRequest, prompt: (() -> Unit)?) {
    val route = activeRoute()
    if (prompt == null || pending != null || route == null ||
      !ReaderTransport.isLocalUri(request.origin) ||
      request.resources.singleOrNull() != PermissionRequest.RESOURCE_AUDIO_CAPTURE
    ) {
      request.deny()
      return
    }
    pending = Pending(request, route)
    prompt()
  }

  fun cancel(request: PermissionRequest) {
    if (pending?.request === request) pending = null
  }

  fun resolve(granted: Boolean) {
    val current = pending ?: return
    pending = null
    if (granted && current.route == activeRoute()) {
      current.request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
    } else {
      current.request.deny()
    }
  }
}
