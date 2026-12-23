package app.margent.android.ui

import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MobileChromeModelsTest {
  @Test
  fun parsesLibraryAndReaderChromeStates() {
    val libraryJson = Json.parseToJsonElement(
      """
      {
        "screen": "library",
        "filter": "docs",
        "search": "field notes",
        "totalCount": 14,
        "overlayOpen": false
      }
      """.trimIndent(),
    ).jsonObject

    val parsedLibrary = MobileChromeState.parse(libraryJson) as? MobileChromeState.Library
    assertNotNull(parsedLibrary)
    assertEquals(LibraryFilter.Docs, parsedLibrary!!.state.filter)
    assertEquals("field notes", parsedLibrary.state.search)
    assertEquals(14, parsedLibrary.state.totalCount)
    assertFalse(parsedLibrary.overlayOpen)

    val readerJson = Json.parseToJsonElement(
      """
      {
        "screen": "reader",
        "title": "Pocket Monograph",
        "authors": ["Ada Lovelace"],
        "chapters": [
          {
            "id": "ch1",
            "title": "Introduction",
            "path": "docs/intro.md",
            "headings": [
              { "blockId": "h1", "level": 1, "text": "Introduction" },
              { "blockId": "h2", "level": 2, "text": "Analytical Engine" }
            ]
          }
        ],
        "chapterId": "ch1",
        "readOnly": false,
        "canGoBack": true,
        "detachedCount": 2,
        "ruleCount": 3,
        "patchCount": 5,
        "chatOpen": false,
        "view": "pages",
        "canSpread": true,
        "twoPage": true,
        "isBook": false,
        "isFileSet": true,
        "ready": true,
        "overlayOpen": false,
        "page": {
          "number": 3,
          "count": 12,
          "label": "Page 3 of 12",
          "canTurnBack": true,
          "canTurnForward": true
        }
      }
      """.trimIndent(),
    ).jsonObject

    val parsedReader = MobileChromeState.parse(readerJson) as? MobileChromeState.Reader
    assertNotNull(parsedReader)
    val reader = parsedReader!!.state
    assertEquals("Pocket Monograph", reader.title)
    assertEquals(listOf("Ada Lovelace"), reader.authors)
    assertEquals(1, reader.chapters.size)
    assertEquals("docs/intro.md", reader.chapters[0].path)
    assertEquals(2, reader.chapters[0].headings.size)
    assertTrue(reader.canGoBack)
    assertEquals(2, reader.detachedCount)
    assertEquals(3, reader.ruleCount)
    assertEquals(5, reader.patchCount)
    assertEquals("pages", reader.view)
    val openBook = windowPanes(900.dp, 720.dp, Fold(true, 448.dp, 452.dp), false)
    assertTrue(openBook.spansHinge(reader))
    assertFalse(openBook.spansHinge(reader.copy(view = "scroll")))
    assertFalse(openBook.spansHinge(reader.copy(twoPage = false)))
    assertFalse(openBook.spansHinge(reader.copy(canSpread = false)))
    assertTrue(reader.isFileSet)
    assertNotNull(reader.page)
    assertEquals("Page 3 of 12", reader.page!!.label)

    val unknown = Json.parseToJsonElement("""{"screen":"unknown"}""").jsonObject
    assertNull(MobileChromeState.parse(unknown))
  }

  @Test
  fun appliesPreferencesAndStepsTextSizesWithinBounds() {
    val base = MobilePreferences()
    assertTrue(base.isDefaultTypography)
    assertEquals(16, base.steppedTextSize(-1))
    assertEquals(20, base.steppedTextSize(1))

    val patch = Json.parseToJsonElement(
      """
      {
        "language": "zh-Hans",
        "theme": "sepia",
        "accent": "forest",
        "agentColor": "plum",
        "fontFamily": "charter",
        "textSize": 32,
        "lineHeight": "relaxed",
        "view": "pages",
        "libraryLayout": "list"
      }
      """.trimIndent(),
    ).jsonObject

    val updated = base.withApplied(patch)
    assertFalse(updated.isDefaultTypography)
    assertEquals("zh-Hans", updated.language)
    assertEquals(PaperTheme.Sepia, updated.theme)
    assertEquals(AccentColorChoice.Forest, updated.accent)
    assertEquals(AgentColorChoice.Plum, updated.agentColor)
    assertEquals(ReaderFontChoice.Charter, updated.fontFamily)
    assertEquals(32, updated.textSize)
    assertEquals(32, updated.steppedTextSize(1))
    assertEquals("list", updated.libraryLayout)

    val reset = updated.withApplied(MobilePreferences.defaultTypographyJson())
    assertTrue(reset.isDefaultTypography)
    assertEquals(PaperTheme.Sepia, reset.theme)
  }

  @Test
  fun buildsFolderGroupedOutlineAndDeduplicatesLeadingTitleHeading() {
    val chapters = listOf(
      ChromeChapter(
        id = "c1",
        title = "Overview",
        path = "guide/overview.md",
        headings = listOf(
          ChromeHeading("b0", 1, "Overview"),
          ChromeHeading("b1", 2, "Architecture"),
        ),
      ),
      ChromeChapter(
        id = "c2",
        title = "Pairing",
        path = "guide/mobile/pairing.md",
        headings = listOf(
          ChromeHeading("b2", 2, "QR Exchange"),
        ),
      ),
    )

    val tree = OutlineTreeBuilder.build(chapters, currentChapterId = "c2", query = "")
    assertTrue(tree.hasFolders)
    assertTrue(tree.hasPaths)
    assertEquals(listOf("guide", "guide/mobile"), tree.allFolderPaths)

    val expanded = OutlineTreeBuilder.defaultExpandedFolders(tree, chapters.size)
    val rows = OutlineTreeBuilder.flatten(
      nodes = tree.nodes,
      currentChapterId = "c2",
      expandedFolders = expanded,
      isFiltering = false,
    )
    // guide folder -> c1 file (not current, headings collapsed) -> mobile folder -> c2 file -> QR Exchange heading
    assertEquals(5, rows.size)
    assertTrue((rows[0] as OutlineRow.Folder).containsCurrent)
    assertEquals(1, (rows[1] as OutlineRow.File).item.headings.size)
    assertEquals("Architecture", (rows[1] as OutlineRow.File).item.headings[0].text)
    assertEquals("QR Exchange", (rows[4] as OutlineRow.Heading).heading.text)

    val filtered = OutlineTreeBuilder.build(chapters, currentChapterId = "c2", query = "architecture")
    assertEquals(1, filtered.matchedFiles)
    val filteredRows = OutlineTreeBuilder.flatten(
      nodes = filtered.nodes,
      currentChapterId = "c2",
      expandedFolders = emptySet(),
      isFiltering = true,
    )
    assertTrue(filteredRows.any { it is OutlineRow.Heading && it.heading.text == "Architecture" })
  }
}
