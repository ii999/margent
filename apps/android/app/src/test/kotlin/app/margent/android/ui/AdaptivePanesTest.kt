package app.margent.android.ui

import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AdaptivePanesTest {
  @Test
  fun coverAndShortWindowsKeepSheetsWhileWideWindowsOnlySplitOnRequest() {
    assertNull(windowPanes(320.dp, 860.dp, null, true).tools)
    assertNull(windowPanes(620.dp, 740.dp, null, true).tools)
    assertNull(windowPanes(840.dp, 252.dp, null, true).tools)
    assertNull(windowPanes(840.dp, 700.dp, null, false).tools)
    assertNull(windowPanes(659.dp, 740.dp, null, true).tools)
    for (width in listOf(660, 674, 720, 840, 1280, 1920)) {
      val panes = windowPanes(width.dp, 360.dp, null, true)
      assertFalse(panes.separated)
      val panel = width.dp - checkNotNull(panes.tools).calculateRightPadding(LayoutDirection.Ltr)
      assertTrue(panel in 300.dp..400.dp)
      assertEquals(panel.value, panes.primary.calculateLeftPadding(LayoutDirection.Ltr).value, 0.001f)
      assertTrue(width.dp - panel >= 360.dp)
    }
  }

  @Test
  fun bookPostureUsesTheReportedHingeIncludingItsWidthAndKeepsPhysicalSides() {
    for (direction in LayoutDirection.entries) {
      val panes = windowPanes(810.dp, 730.dp, Fold(true, 350.dp, 372.dp), false)
      assertTrue(panes.separated)
      // The two pages share the narrower available width on either side.
      assertEquals(142.dp, panes.gutter(810.dp, 0.dp, 0.dp))
      assertEquals(162.dp, panes.gutter(810.dp, 20.dp, 0.dp))
      assertFalse(panes.tabletop)
      assertEquals(378.dp, panes.primary.calculateLeftPadding(direction))
      assertEquals(466.dp, checkNotNull(panes.tools).calculateRightPadding(direction))
    }
  }

  @Test
  fun tabletopSeparatesTheReaderAboveAZeroWidthFoldFromControlsBelow() {
    val panes = windowPanes(840.dp, 674.dp, Fold(false, 337.dp, 337.dp), true)
    assertTrue(panes.tabletop)
    assertEquals(0.dp, panes.gutter(840.dp, 0.dp, 0.dp))
    assertEquals(343.dp, panes.primary.calculateBottomPadding())
    assertEquals(343.dp, checkNotNull(panes.tools).calculateTopPadding())
  }

  @Test
  fun staleHingeBoundsDoNotCoverTheNewWindowAfterRotation() {
    val stale = Fold(true, 410.dp, 432.dp)
    assertEquals(Panes(), windowPanes(336.dp, 820.dp, stale, true))
    assertFalse(windowPanes(682.dp, 390.dp, stale.copy(vertical = false), true).separated)
  }
}
