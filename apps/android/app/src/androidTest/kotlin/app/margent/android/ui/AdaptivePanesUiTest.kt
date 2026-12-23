package app.margent.android.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.unit.dp
import app.margent.android.R
import app.margent.android.reader.ReaderSession
import app.margent.android.reader.parsePaperColor
import app.margent.android.storage.InMemoryReaderPlaceStore
import app.margent.android.storage.PairedDesktop
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class AdaptivePanesUiTest {
  @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

  @Test
  fun inlineContentsShareThePaperAcrossThemeChanges() {
    val paper = mutableStateOf(PaperTheme.Light)
    compose.setContent {
      val theme = paper.value
      val css = if (theme == PaperTheme.Oled) "#000" else theme.paperColor.toCssHex()
      val pageColor = Color(checkNotNull(parsePaperColor(css)))
      BoxWithConstraints(Modifier.fillMaxSize().background(pageColor)) {
        val hinge = maxWidth / 2
        IndexSheet(
          chapters = listOf(ChromeChapter("c1", "First", null, emptyList())),
          currentChapterId = "c1",
          isFileSet = false,
          preferences = MobilePreferences(theme = theme),
          accentColor = ColorPreset.Teal.color(theme),
          onSelect = { _, _ -> },
          panes = windowPanes(maxWidth, maxHeight, Fold(true, hinge, hinge), false),
          onDismiss = null,
        )
      }
    }
    for (theme in PaperTheme.entries) {
      compose.runOnIdle { paper.value = theme }
      compose.onNodeWithText("First").assertIsDisplayed()
      val pixels = compose.onRoot().captureToImage().toPixelMap()
      // Sample the empty margin inside the panel, the hinge gutter and the document.
      for (x in listOf(2, pixels.width / 2, pixels.width * 3 / 4)) {
        assertEquals(theme.name, theme.paperColor.toArgb(), pixels[x, pixels.height / 2].toArgb())
      }
    }
  }

  @Test
  fun filteredContentsSurviveSwitchingBetweenSidePanelAndBottomSheet() {
    val panes = mutableStateOf(Panes(tools = PaddingValues.Absolute()))
    val chapters = (1..9).map { ChromeChapter("c$it", "Chapter $it", null, emptyList()) }
    var selected: String? = null
    compose.setContent {
      IndexSheet(
        chapters = chapters,
        currentChapterId = "c1",
        isFileSet = false,
        preferences = MobilePreferences(),
        accentColor = Color.Blue,
        onSelect = { chapter, _ -> selected = chapter },
        panes = panes.value,
        onDismiss = {},
      )
    }

    val filter = compose.activity.getString(R.string.index_filter_placeholder)
    compose.onNodeWithContentDescription(filter).performTextInput("9")
    compose.onNodeWithText("Chapter 1").assertDoesNotExist()
    compose.runOnIdle { panes.value = Panes() }
    compose.onNodeWithText("Chapter 1").assertDoesNotExist()
    compose.onNodeWithText("Chapter 9").assertIsDisplayed().performClick()
    compose.runOnIdle { assertEquals("c9", selected) }
  }

  @Test
  fun appearanceCanBeSwipedAndAlsoOperatedByTappingTheTabs() {
    showAppearance()
    compose.onNode(hasScrollToIndexAction()).performTouchInput { swipeLeft() }
    compose.onNodeWithText(compose.activity.getString(R.string.appearance_typography)).assertIsSelected()
    val reading = compose.onNodeWithText(compose.activity.getString(R.string.appearance_reading))
    reading.performClick()
    reading.assertIsSelected()
  }

  @Test
  fun twoPagesFollowsAvailableSpaceWithoutLosingTheSavedChoice() {
    val wide = mutableStateOf(false)
    showAppearance(canSpread = { wide.value }, twoPage = true)
    val spread = compose.onNodeWithText(compose.activity.getString(R.string.appearance_two_page))
    val hint = compose.onNodeWithText(compose.activity.getString(R.string.appearance_needs_landscape))
    spread.performScrollTo().assertIsNotEnabled().assertIsOff()
    hint.assertIsDisplayed()
    compose.runOnIdle { wide.value = true }
    spread.assertIsEnabled().assertIsOn()
    hint.assertDoesNotExist()
    compose.runOnIdle { wide.value = false }
    spread.assertIsNotEnabled().assertIsOff()
  }

  @Test
  fun readerKeepsItsMicrophoneLauncherWhenChangingLanguage() {
    val language = mutableStateOf("system")
    val session = readerSession()
    compose.setContent {
      DisposableEffect(session) {
        onDispose { session.retire() }
      }
      ProvideMargentLocale(rememberLocalizedContext(language.value)) {
        ReaderScreen(session, Panes(), onOpenSettings = {}, onShowComputers = {})
      }
    }
    compose.runOnIdle { language.value = "zh-Hans" }
    compose.onNodeWithText("正在连接“Laptop”").assertIsDisplayed()
    compose.runOnIdle { language.value = "en" }
    compose.onNodeWithText("Connecting to “Laptop”").assertIsDisplayed()
  }

  private fun readerSession() = ReaderSession(
    appContext = compose.activity.applicationContext,
    desktop = PairedDesktop("a".repeat(64), "https://192.0.2.1:48620", "Laptop", "id", "test"),
    placeStore = InMemoryReaderPlaceStore(),
    isInForeground = { true },
    onRevoked = {},
    onShowComputers = {},
    onOpenExternal = {},
    onVerified = { it },
  )

  private fun showAppearance(canSpread: () -> Boolean = { false }, twoPage: Boolean = false) {
    val session = readerSession()
    compose.setContent {
      DisposableEffect(session) {
        onDispose { session.retire() }
      }
      AppearanceSheet(
        session = session,
        preferences = MobilePreferences(),
        activeView = "pages",
        canSpread = canSpread(),
        twoPage = twoPage,
        accentColor = Color.Blue,
        systemAccents = null,
        panel = PaddingValues(0.dp),
        onDismiss = {},
      )
    }
  }
}
