package app.margent.android.ui

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import kotlinx.coroutines.flow.map

/** Window-relative distances, including both edges of an occluding hinge. */
internal data class Fold(val vertical: Boolean, val start: Dp, val end: Dp)

@Composable
private fun rememberSeparatingFold(): Fold? {
  val activity = LocalActivity.current ?: return null
  val features = remember(activity) {
    WindowInfoTracker.getOrCreate(activity).windowLayoutInfo(activity).map { info ->
      info.displayFeatures.filterIsInstance<FoldingFeature>().firstOrNull { it.isSeparating }
    }
  }
  val feature by features.collectAsStateWithLifecycle(initialValue = null)
  val hinge = feature ?: return null
  return with(LocalDensity.current) {
    val bounds = hinge.bounds
    if (hinge.orientation == FoldingFeature.Orientation.VERTICAL) {
      Fold(true, bounds.left.toDp(), bounds.right.toDp())
    } else {
      Fold(false, bounds.top.toDp(), bounds.bottom.toDp())
    }
  }
}

internal data class Panes(
  val primary: PaddingValues.Absolute = PaddingValues.Absolute(),
  val tools: PaddingValues.Absolute? = null,
  val separated: Boolean = false,
) {
  val tabletop: Boolean get() = primary.calculateBottomPadding() > 0.dp

  fun spansHinge(reader: MobileReaderChromeState?): Boolean =
    separated && !tabletop && reader?.view == "pages" && reader.canSpread && reader.twoPage

  /** Center the gutter on the usable page even when the fold or cutout is off-center. */
  fun gutter(width: Dp, safeLeft: Dp, safeRight: Dp): Dp {
    if (!separated || tabletop) return 0.dp
    val center = (width + safeLeft - safeRight) / 2
    val start = width - checkNotNull(tools).calculateRightPadding(LayoutDirection.Ltr)
    val end = primary.calculateLeftPadding(LayoutDirection.Ltr)
    return (maxOf(center - start, end - center) + 10.dp) * 2
  }
}

// Match physical hinge coordinates even if the interface language uses RTL. Insets on an
// interior edge (including the IME below a tabletop reader) must not be applied a second time.
internal fun Modifier.inPane(padding: PaddingValues): Modifier =
  padding(padding).consumeWindowInsets(padding)

@Composable
internal fun currentPanes(toolsOpen: Boolean): Panes {
  val bounds = LocalWindowInfo.current.containerSize
  val fold = rememberSeparatingFold()
  return with(LocalDensity.current) {
    windowPanes(bounds.width.toDp(), bounds.height.toDp(), fold, toolsOpen)
  }
}

@Composable
internal fun windowHeight(): Dp = with(LocalDensity.current) {
  LocalWindowInfo.current.containerSize.height.toDp()
}

internal fun windowPanes(width: Dp, height: Dp, fold: Fold?, toolsOpen: Boolean): Panes {
  if (fold != null) {
    val span = if (fold.vertical) width else height
    // A rotation can deliver new constraints one frame before the new feature bounds.
    val gap = 6.dp
    if (fold.start > gap && fold.end >= fold.start && fold.end + gap < span) {
      return if (fold.vertical) {
        Panes(
          primary = PaddingValues.Absolute(left = fold.end + gap),
          tools = PaddingValues.Absolute(right = width - fold.start + gap),
          separated = true,
        )
      } else {
        Panes(
          primary = PaddingValues.Absolute(bottom = height - fold.start + gap),
          tools = PaddingValues.Absolute(top = fold.end + gap),
          separated = true,
        )
      }
    }
  }
  // Leave at least 360 dp for the live document and 300 dp for the controls.
  if (!toolsOpen || width < 660.dp || height < 300.dp) return Panes()
  val panel = (width * 0.38f).coerceIn(300.dp, 400.dp)
  return Panes(
    primary = PaddingValues.Absolute(left = panel),
    tools = PaddingValues.Absolute(right = width - panel),
  )
}
