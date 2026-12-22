package app.margent.android.ui

import android.Manifest
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.exclude
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.margent.android.reader.ReaderSession
import kotlin.math.ceil

@Composable
internal fun ReaderScreen(
  session: ReaderSession,
  panes: Panes,
  onOpenSettings: () -> Unit,
  onShowComputers: () -> Unit,
) {
  val state by session.state.collectAsStateWithLifecycle()
  val activityContext = LocalContext.current
  val density = LocalDensity.current
  val layoutDirection = LocalLayoutDirection.current
  val reader = (state.chromeState as? MobileChromeState.Reader)?.state
  val acrossHinge = panes.spansHinge(reader) && reader?.overlayOpen == false && state.activeSheet == null
  val primary = if (acrossHinge) PaddingValues.Absolute() else panes.primary
  val bounds = LocalWindowInfo.current.containerSize
  val safe = WindowInsets.systemBars.union(WindowInsets.displayCutout)
  val fullLeft = safe.getLeft(density, layoutDirection)
  val fullRight = safe.getRight(density, layoutDirection)
  // The appearance sheet can shrink the WebView. Evaluate the space available after dismissal.
  val fullWidth = bounds.width - fullLeft - fullRight
  val fullHeight = bounds.height - safe.getTop(density) - safe.getBottom(density)
  val hingeGap = with(density) {
    panes.gutter(bounds.width.toDp(), fullLeft.toDp(), fullRight.toDp()).roundToPx()
  }
  val paneInsets = WindowInsets(
    left = primary.calculateLeftPadding(layoutDirection),
    top = primary.calculateTopPadding(),
    right = primary.calculateRightPadding(layoutDirection),
    bottom = primary.calculateBottomPadding(),
  )
  val insets = safe.exclude(paneInsets)
  val imeInsets = WindowInsets.ime
  val topPx = insets.getTop(density)
  val bottomPx = insets.getBottom(density)
  val imeVisible by remember(imeInsets, density) {
    derivedStateOf { imeInsets.getBottom(density) > 0 }
  }
  val effectiveBottomPx = if (imeVisible) 0 else bottomPx
  val leftPx = insets.getLeft(density, layoutDirection)
  val rightPx = insets.getRight(density, layoutDirection)

  val microphone = rememberLauncherForActivityResult(
    ActivityResultContracts.RequestPermission(),
    session::resolveMicrophonePermission,
  )
  DisposableEffect(session, activityContext, state.webView) {
    session.attachActivityContext(activityContext) {
      microphone.launch(Manifest.permission.RECORD_AUDIO)
    }
    onDispose {
      session.detachActivityContext()
    }
  }

  val scale = density.density.coerceAtLeast(1f)
  fun css(pixels: Int) = ceil(pixels / scale).toInt()
  val layout = ReaderSession.InsetsPx(
    top = css(topPx),
    right = css(rightPx),
    bottom = css(effectiveBottomPx),
    left = css(leftPx),
    readingWidth = css(fullWidth),
    readingHeight = css(
      if (panes.tabletop) bounds.height - paneInsets.getBottom(density) - topPx else fullHeight,
    ),
    hingeGap = css(hingeGap),
  )
  LaunchedEffect(session, layout, state.phase) {
    session.updateSafeAreaInsets(layout)
  }

  val paperColor = if (state.phase == ReaderSession.Phase.Live && state.pageColor != null) {
    Color(state.pageColor!!)
  } else {
    MaterialTheme.colorScheme.background
  }

  Box(
    modifier = Modifier
      .fillMaxSize()
      .background(paperColor),
  ) {
    AndroidView(
      modifier = Modifier
        .fillMaxSize()
        .inPane(primary)
        .imePadding(),
      factory = { context -> FrameLayout(context) },
      update = { container ->
        val webView = state.webView
        if (webView == null) {
          container.removeAllViews()
        } else if (webView.parent !== container) {
          (webView.parent as? ViewGroup)?.removeView(webView)
          container.removeAllViews()
          container.addView(
            webView,
            FrameLayout.LayoutParams(
              ViewGroup.LayoutParams.MATCH_PARENT,
              ViewGroup.LayoutParams.MATCH_PARENT,
            ),
          )
        }
      },
    )

    if (state.phase == ReaderSession.Phase.Live) {
      MobileChromeOverlay(
        session = session,
        panes = panes,
        onShowComputers = onShowComputers,
      )
    } else {
      Box(Modifier.fillMaxSize().inPane(primary)) {
        ConnectionStateOverlay(
          desktopName = session.desktop.name,
          displayHost = session.desktop.displayHost,
          phase = state.phase,
          localNetworkDenied = state.localNetworkDenied,
          onRetry = { session.retry() },
          onOpenSettings = onOpenSettings,
          onShowComputers = onShowComputers,
        )
      }
    }
  }
}
