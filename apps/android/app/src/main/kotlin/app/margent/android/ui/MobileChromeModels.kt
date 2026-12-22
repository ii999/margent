package app.margent.android.ui

import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.os.LocaleList
import android.view.ContextThemeWrapper
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.DeviceFontFamilyName
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import app.margent.android.R
import java.util.Locale
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

val LocalMargentLocalizedContext = staticCompositionLocalOf<Context?> { null }

/**
 * Returns a [Context] configured for Margent's explicit interface language (`"en"` or `"zh-Hans"`),
 * or the ambient [LocalContext] when `"system"` is active.
 */
@Composable
fun rememberLocalizedContext(language: String): Context {
  val base = LocalContext.current
  val configuration = LocalConfiguration.current
  val locale = remember(language) {
    when (language) {
      "en" -> Locale.ENGLISH
      "zh-Hans" -> Locale.SIMPLIFIED_CHINESE
      else -> null
    }
  }
  return remember(base, configuration, locale) {
    if (locale == null) {
      base
    } else {
      val config = Configuration(configuration)
      config.setLocales(LocaleList(locale))
      // Permission launchers need to find the host Activity through the localized context.
      ContextThemeWrapper(base, 0).apply { applyOverrideConfiguration(config) }
    }
  }
}

/**
 * Propagates Margent's active localized [Context] and [Configuration] into compositions and
 * subwindows (`ModalBottomSheet`, `DropdownMenu`, `AlertDialog`), where Compose's
 * `ProvideAndroidCompositionLocals` otherwise resets `LocalContext` to the host `Activity`.
 */
@Composable
fun ProvideMargentLocale(
  context: Context = LocalMargentLocalizedContext.current ?: LocalContext.current,
  content: @Composable () -> Unit,
) {
  CompositionLocalProvider(
    LocalMargentLocalizedContext provides context,
    LocalContext provides context,
    LocalConfiguration provides context.resources.configuration,
    content = content,
  )
}

@Composable
fun MargentAlertDialog(
  onDismissRequest: () -> Unit,
  confirmButton: @Composable () -> Unit,
  dismissButton: (@Composable () -> Unit)? = null,
  title: (@Composable () -> Unit)? = null,
  text: (@Composable () -> Unit)? = null,
  pane: PaddingValues? = null,
) {
  AlertDialog(
    modifier = if (pane != null) Modifier.padding(pane).padding(horizontal = 12.dp) else Modifier,
    properties = DialogProperties(usePlatformDefaultWidth = pane == null),
    onDismissRequest = onDismissRequest,
    confirmButton = { ProvideMargentLocale { confirmButton() } },
    dismissButton = dismissButton?.let { button -> { ProvideMargentLocale { button() } } },
    title = title?.let { slot -> { ProvideMargentLocale { slot() } } },
    text = text?.let { slot -> { ProvideMargentLocale { slot() } } },
  )
}

@Composable
fun isChineseInterface(language: String): Boolean {
  return when (language) {
    "zh-Hans" -> true
    "en" -> false
    else -> {
      val primary = LocalConfiguration.current.locales[0]
      primary?.language?.startsWith("zh") == true
    }
  }
}

/** The four paper themes of the reading surface, calibrated to `packages/web/src/palette.ts`. */
enum class PaperTheme(
  val id: String,
  val isDark: Boolean,
  val paperColor: Color,
  val surfaceColor: Color,
  val cardColor: Color,
  val inkColor: Color,
  val secondaryInkColor: Color,
  val borderColor: Color,
  val glassFillColor: Color,
  val glassBorderColor: Color,
  val titleRes: Int,
) {
  Light(
    id = "light",
    isDark = false,
    paperColor = Color(0xFFFAF8F3),
    surfaceColor = Color(0xFFFFFFFF),
    cardColor = Color(0xFFF3EFE7),
    inkColor = Color(0xFF1E1C19),
    secondaryInkColor = Color(0xFF5F5A52),
    borderColor = Color(0x281E1C19),
    glassFillColor = Color(0xFCFFFFFF),
    glassBorderColor = Color(0x301E1C19),
    titleRes = R.string.appearance_theme_light,
  ),
  Sepia(
    id = "sepia",
    isDark = false,
    paperColor = Color(0xFFF4ECDC),
    surfaceColor = Color(0xFFFAF3E5),
    cardColor = Color(0xFFECE2CE),
    inkColor = Color(0xFF342A1E),
    secondaryInkColor = Color(0xFF6A5B49),
    borderColor = Color(0x32342A1E),
    glassFillColor = Color(0xFCFCF7EC),
    glassBorderColor = Color(0x38342A1E),
    titleRes = R.string.appearance_theme_sepia,
  ),
  Dark(
    id = "dark",
    isDark = true,
    paperColor = Color(0xFF181715),
    surfaceColor = Color(0xFF22211E),
    cardColor = Color(0xFF2A2825),
    inkColor = Color(0xFFEAE5DC),
    secondaryInkColor = Color(0xFFA9A297),
    borderColor = Color(0x33EAE5DC),
    glassFillColor = Color(0xFA2C2A26),
    glassBorderColor = Color(0x45EAE5DC),
    titleRes = R.string.appearance_theme_dark,
  ),
  Oled(
    id = "oled",
    isDark = true,
    paperColor = Color(0xFF000000),
    surfaceColor = Color(0xFF0E0E0D),
    cardColor = Color(0xFF171715),
    inkColor = Color(0xFFE5E1D8),
    secondaryInkColor = Color(0xFFA09A90),
    borderColor = Color(0x3DFFFFFF),
    glassFillColor = Color(0xFA1F1F1C),
    glassBorderColor = Color(0x4DFFFFFF),
    titleRes = R.string.appearance_theme_oled,
  ),
  ;

  companion object {
    fun fromId(raw: String?): PaperTheme? = entries.firstOrNull { it.id == raw }
  }
}

/** Curated ink palettes calibrated across all four paper themes to match `packages/web/src/palette.ts`. */
enum class ColorPreset(val id: String) {
  Teal("teal"),
  Cobalt("cobalt"),
  Forest("forest"),
  Indigo("indigo"),
  Plum("plum"),
  Graphite("graphite"),
  ;

  fun color(theme: PaperTheme): Color = when (this) {
    Teal -> when (theme) {
      PaperTheme.Light -> Color(0xFF1C6E77)
      PaperTheme.Sepia -> Color(0xFF1B615D)
      PaperTheme.Dark, PaperTheme.Oled -> Color(0xFF78C6CE)
    }
    Cobalt -> when (theme) {
      PaperTheme.Light -> Color(0xFF1F568A)
      PaperTheme.Sepia -> Color(0xFF21507E)
      PaperTheme.Dark, PaperTheme.Oled -> Color(0xFF7BB5EB)
    }
    Forest -> when (theme) {
      PaperTheme.Light -> Color(0xFF23684A)
      PaperTheme.Sepia -> Color(0xFF245F43)
      PaperTheme.Dark, PaperTheme.Oled -> Color(0xFF75C79F)
    }
    Indigo -> when (theme) {
      PaperTheme.Light -> Color(0xFF464998)
      PaperTheme.Sepia -> Color(0xFF43448A)
      PaperTheme.Dark, PaperTheme.Oled -> Color(0xFF9FA3EF)
    }
    Plum -> when (theme) {
      PaperTheme.Light -> Color(0xFF7D3559)
      PaperTheme.Sepia -> Color(0xFF733252)
      PaperTheme.Dark, PaperTheme.Oled -> Color(0xFFDD90B6)
    }
    Graphite -> when (theme) {
      PaperTheme.Light -> Color(0xFF3D3A35)
      PaperTheme.Sepia -> Color(0xFF463C30)
      PaperTheme.Dark -> Color(0xFFCDC6BC)
      PaperTheme.Oled -> Color(0xFFD1CBC1)
    }
  }

  companion object {
    fun fromId(raw: String?): ColorPreset? = entries.firstOrNull { it.id == raw }
  }
}

enum class AccentColorChoice(val id: String, val titleRes: Int) {
  System("system", R.string.appearance_color_system),
  Teal("teal", R.string.appearance_color_teal),
  Cobalt("cobalt", R.string.appearance_color_cobalt),
  Forest("forest", R.string.appearance_color_forest),
  Indigo("indigo", R.string.appearance_color_indigo),
  Plum("plum", R.string.appearance_color_plum),
  Graphite("graphite", R.string.appearance_color_graphite),
  ;

  val preset: ColorPreset?
    get() = ColorPreset.fromId(id)

  fun resolveColor(theme: PaperTheme, systemLight: Color?, systemDark: Color?): Color {
    val presetColor = preset?.color(theme)
    if (presetColor != null) return presetColor
    val dynamic = if (theme.isDark) systemDark else systemLight
    return dynamic ?: ColorPreset.Teal.color(theme)
  }

  fun foregroundFor(fill: Color): Color =
    if (fill.luminance() > 0.42f) Color(0xFF141412) else Color(0xFFFAF8F3)

  companion object {
    fun fromId(raw: String?): AccentColorChoice? = entries.firstOrNull { it.id == raw }
  }
}

enum class AgentColorChoice(val id: String, val titleRes: Int) {
  Match("match", R.string.appearance_color_match),
  Teal("teal", R.string.appearance_color_teal),
  Cobalt("cobalt", R.string.appearance_color_cobalt),
  Forest("forest", R.string.appearance_color_forest),
  Indigo("indigo", R.string.appearance_color_indigo),
  Plum("plum", R.string.appearance_color_plum),
  Graphite("graphite", R.string.appearance_color_graphite),
  ;

  val preset: ColorPreset?
    get() = ColorPreset.fromId(id)

  fun resolveColor(
    theme: PaperTheme,
    accent: AccentColorChoice,
    systemLight: Color?,
    systemDark: Color?,
  ): Color = preset?.color(theme) ?: accent.resolveColor(theme, systemLight, systemDark)

  companion object {
    fun fromId(raw: String?): AgentColorChoice? = entries.firstOrNull { it.id == raw }
  }
}

enum class ReaderFontChoice(
  val id: String,
  val titleRes: Int,
  val previewFontFamily: FontFamily,
) {
  Serif("serif", R.string.appearance_font_serif, FontFamily.Serif),
  Charter("charter", R.string.appearance_font_charter, FontFamily(Font(DeviceFontFamilyName("serif-monospace")))),
  Sans("sans", R.string.appearance_font_sans, FontFamily.SansSerif),
  Kai("kai", R.string.appearance_font_kai, FontFamily.Cursive),
  Mono("mono", R.string.appearance_font_mono, FontFamily.Monospace),
  ;

  companion object {
    fun fromId(raw: String?): ReaderFontChoice? = entries.firstOrNull { it.id == raw }
  }
}

enum class LibraryFilter(val id: String, val titleRes: Int) {
  All("all", R.string.toolbar_filter_all),
  Books("books", R.string.toolbar_filter_books),
  Docs("docs", R.string.toolbar_filter_docs),
  Own("own", R.string.toolbar_filter_own),
  ;

  companion object {
    fun fromId(raw: String?): LibraryFilter? = entries.firstOrNull { it.id == raw }
  }
}

enum class FolioTab(val id: String) {
  Patches("patches"),
  Detached("detached"),
  Rules("rules"),
  Versions("versions"),
}

enum class ActiveChromeSheet {
  Index,
  Appearance,
  LibraryDisplay,
}

/** Resolves the Android 12+ Material You system primary accent colors as `(light, dark)`. */
fun resolveSystemAccentColors(context: Context): Pair<Color, Color>? {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
  return runCatching {
    val light = dynamicLightColorScheme(context).primary
    val dark = dynamicDarkColorScheme(context).primary
    light to dark
  }.getOrNull()
}

fun Color.toCssHex(): String {
  val argb = toArgb()
  val r = (argb shr 16) and 0xFF
  val g = (argb shr 8) and 0xFF
  val b = argb and 0xFF
  return String.format(Locale.US, "#%02x%02x%02x", r, g, b)
}

/** Builds a Material 3 [ColorScheme] harmonized with Margent's active [PaperTheme] and accent color. */
fun margentChromeColorScheme(theme: PaperTheme, accent: Color): ColorScheme {
  val onAccent = if (accent.luminance() > 0.42f) Color(0xFF141412) else Color(0xFFFAF8F3)
  val accentContainer = accent.copy(alpha = if (theme.isDark) 0.24f else 0.14f)
  return if (theme.isDark) {
    darkColorScheme(
      primary = accent,
      onPrimary = onAccent,
      primaryContainer = accentContainer,
      onPrimaryContainer = theme.inkColor,
      secondary = accent,
      onSecondary = onAccent,
      secondaryContainer = accentContainer,
      onSecondaryContainer = theme.inkColor,
      background = theme.paperColor,
      onBackground = theme.inkColor,
      surface = theme.surfaceColor,
      onSurface = theme.inkColor,
      surfaceVariant = theme.cardColor,
      onSurfaceVariant = theme.secondaryInkColor,
      surfaceContainerLow = theme.surfaceColor,
      surfaceContainer = theme.cardColor,
      surfaceContainerHigh = theme.cardColor,
      outline = theme.borderColor,
      outlineVariant = theme.borderColor,
    )
  } else {
    lightColorScheme(
      primary = accent,
      onPrimary = onAccent,
      primaryContainer = accentContainer,
      onPrimaryContainer = theme.inkColor,
      secondary = accent,
      onSecondary = onAccent,
      secondaryContainer = accentContainer,
      onSecondaryContainer = theme.inkColor,
      background = theme.paperColor,
      onBackground = theme.inkColor,
      surface = theme.surfaceColor,
      onSurface = theme.inkColor,
      surfaceVariant = theme.cardColor,
      onSurfaceVariant = theme.secondaryInkColor,
      surfaceContainerLow = theme.surfaceColor,
      surfaceContainer = theme.cardColor,
      surfaceContainerHigh = theme.cardColor,
      outline = theme.borderColor,
      outlineVariant = theme.borderColor,
    )
  }
}

/** Active reading and library display preferences synchronized with the web core. */
data class MobilePreferences(
  val language: String = "system",
  val theme: PaperTheme = PaperTheme.Light,
  val accent: AccentColorChoice = AccentColorChoice.Teal,
  val agentColor: AgentColorChoice = AgentColorChoice.Teal,
  val fontFamily: ReaderFontChoice = ReaderFontChoice.Serif,
  val textSize: Int = DEFAULT_TEXT_SIZE,
  val lineHeight: String = "standard",
  val paragraphSpacing: String = "standard",
  val letterSpacing: String = "normal",
  val contentWidth: String = "standard",
  val textAlign: String = "start",
  val view: String = "scroll",
  val pageTurnAnimation: String = "slide",
  val insertedBlockStyle: String = "rule",
  val marginNoteStyle: String = "rule",
  val libraryLayout: String = "grid",
  val librarySize: String = "medium",
  val librarySort: String = "recent",
) {
  val isDefaultTypography: Boolean
    get() = fontFamily == ReaderFontChoice.Serif &&
      textSize == DEFAULT_TEXT_SIZE &&
      lineHeight == "standard" &&
      paragraphSpacing == "standard" &&
      letterSpacing == "normal" &&
      contentWidth == "standard" &&
      textAlign == "start"

  fun steppedTextSize(direction: Int): Int {
    val index = TEXT_SIZE_STEPS.indexOf(textSize).takeIf { it >= 0 }
      ?: TEXT_SIZE_STEPS.indexOfFirst { it >= textSize }.takeIf { it >= 0 }
      ?: 2
    val next = (index + direction).coerceIn(0, TEXT_SIZE_STEPS.lastIndex)
    return TEXT_SIZE_STEPS[next]
  }

  fun withApplied(dict: JsonObject): MobilePreferences {
    var next = this
    dict.stringValue("language")?.takeIf { it in LANGUAGES }?.let { next = next.copy(language = it) }
    PaperTheme.fromId(dict.stringValue("theme"))?.let { next = next.copy(theme = it) }
    AccentColorChoice.fromId(dict.stringValue("accent"))?.let { next = next.copy(accent = it) }
    AgentColorChoice.fromId(dict.stringValue("agentColor"))?.let { next = next.copy(agentColor = it) }
    ReaderFontChoice.fromId(dict.stringValue("fontFamily"))?.let { next = next.copy(fontFamily = it) }
    dict.intValue("textSize")?.takeIf { it in TEXT_SIZE_STEPS }?.let { next = next.copy(textSize = it) }
    dict.stringValue("lineHeight")?.takeIf { it in LINE_HEIGHTS }?.let { next = next.copy(lineHeight = it) }
    dict.stringValue("paragraphSpacing")?.takeIf { it in PARAGRAPH_SPACINGS }?.let {
      next = next.copy(paragraphSpacing = it)
    }
    dict.stringValue("letterSpacing")?.takeIf { it in LETTER_SPACINGS }?.let {
      next = next.copy(letterSpacing = it)
    }
    dict.stringValue("contentWidth")?.takeIf { it in CONTENT_WIDTHS }?.let {
      next = next.copy(contentWidth = it)
    }
    dict.stringValue("textAlign")?.takeIf { it in TEXT_ALIGNS }?.let { next = next.copy(textAlign = it) }
    dict.stringValue("view")?.takeIf { it in VIEWS }?.let { next = next.copy(view = it) }
    dict.stringValue("pageTurnAnimation")?.takeIf { it in PAGE_TURNS }?.let {
      next = next.copy(pageTurnAnimation = it)
    }
    dict.stringValue("insertedBlockStyle")?.takeIf { it in INSERTED_STYLES }?.let {
      next = next.copy(insertedBlockStyle = it)
    }
    dict.stringValue("marginNoteStyle")?.takeIf { it in MARGIN_STYLES }?.let {
      next = next.copy(marginNoteStyle = it)
    }
    dict.stringValue("libraryLayout")?.takeIf { it in LIBRARY_LAYOUTS }?.let {
      next = next.copy(libraryLayout = it)
    }
    dict.stringValue("librarySize")?.takeIf { it in LIBRARY_SIZES }?.let {
      next = next.copy(librarySize = it)
    }
    dict.stringValue("librarySort")?.takeIf { it in LIBRARY_SORTS }?.let {
      next = next.copy(librarySort = it)
    }
    return next
  }

  companion object {
    const val DEFAULT_TEXT_SIZE = 18
    val TEXT_SIZE_STEPS = listOf(14, 16, 18, 20, 22, 24, 28, 32)

    private val LANGUAGES = setOf("system", "en", "zh-Hans")
    private val LINE_HEIGHTS = setOf("compact", "standard", "relaxed", "loose")
    private val PARAGRAPH_SPACINGS = setOf("tight", "standard", "wide")
    private val LETTER_SPACINGS = setOf("normal", "relaxed", "wide")
    private val CONTENT_WIDTHS = setOf("narrow", "standard", "wide")
    private val TEXT_ALIGNS = setOf("start", "justify")
    private val VIEWS = setOf("scroll", "pages")
    private val PAGE_TURNS = setOf("none", "fade", "slide", "cover")
    private val INSERTED_STYLES = setOf("rule", "sheet", "indented")
    private val MARGIN_STYLES = setOf("rule", "card", "plain")
    private val LIBRARY_LAYOUTS = setOf("grid", "list")
    private val LIBRARY_SIZES = setOf("small", "medium", "large")
    private val LIBRARY_SORTS = setOf("recent", "title", "author")

    fun defaultTypographyJson(): JsonObject = buildJsonObject {
      put("fontFamily", "serif")
      put("textSize", DEFAULT_TEXT_SIZE)
      put("lineHeight", "standard")
      put("paragraphSpacing", "standard")
      put("letterSpacing", "normal")
      put("contentWidth", "standard")
      put("textAlign", "start")
    }
  }
}

data class ChromeHeading(
  val blockId: String,
  val level: Int,
  val text: String,
)

data class ChromeChapter(
  val id: String,
  val title: String,
  val path: String?,
  val headings: List<ChromeHeading>,
)

data class MobilePageState(
  val number: Int,
  val count: Int,
  val label: String,
  val canTurnBack: Boolean,
  val canTurnForward: Boolean,
)

data class MobileLibraryChromeState(
  val filter: LibraryFilter,
  val search: String,
  val totalCount: Int,
  val overlayOpen: Boolean,
)

data class MobileReaderChromeState(
  val title: String,
  val authors: List<String>,
  val chapters: List<ChromeChapter>,
  val chapterId: String?,
  val readOnly: Boolean,
  val canGoBack: Boolean,
  val detachedCount: Int,
  val ruleCount: Int,
  val patchCount: Int,
  val chatOpen: Boolean,
  val toolsVisible: Boolean,
  val canSpread: Boolean,
  val twoPage: Boolean,
  val view: String,
  val isBook: Boolean,
  val isFileSet: Boolean,
  val ready: Boolean,
  val overlayOpen: Boolean,
  val page: MobilePageState?,
)

sealed interface MobileChromeState {
  val overlayOpen: Boolean

  data class Library(val state: MobileLibraryChromeState) : MobileChromeState {
    override val overlayOpen: Boolean get() = state.overlayOpen
  }

  data class Reader(val state: MobileReaderChromeState) : MobileChromeState {
    override val overlayOpen: Boolean get() = state.overlayOpen
  }

  companion object {
    private const val MAX_CHAPTERS = 5_000
    private const val MAX_HEADINGS_PER_CHAPTER = 500
    private const val MAX_STRING_LENGTH = 500

    fun parse(message: JsonObject): MobileChromeState? {
      return when (message.stringValue("screen")) {
        "library" -> {
          val filter = LibraryFilter.fromId(message.stringValue("filter")) ?: LibraryFilter.All
          val search = message.cappedString("search", 200) ?: ""
          val totalCount = (message.intValue("totalCount") ?: 0).coerceAtLeast(0)
          val overlayOpen = message.boolValue("overlayOpen")
          Library(
            MobileLibraryChromeState(
              filter = filter,
              search = search,
              totalCount = totalCount,
              overlayOpen = overlayOpen,
            ),
          )
        }
        "reader" -> {
          val title = message.cappedString("title", MAX_STRING_LENGTH) ?: ""
          val authors = (message["authors"] as? JsonArray)
            ?.take(50)
            ?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.take(200) }
            ?: emptyList()

          val chapters = (message["chapters"] as? JsonArray)
            ?.take(MAX_CHAPTERS)
            ?.mapNotNull { item ->
              val dict = item as? JsonObject ?: return@mapNotNull null
              val id = dict.cappedString("id", 200)?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
              val chapterTitle = dict.cappedString("title", MAX_STRING_LENGTH) ?: return@mapNotNull null
              val headings = (dict["headings"] as? JsonArray)
                ?.take(MAX_HEADINGS_PER_CHAPTER)
                ?.mapNotNull { hItem ->
                  val hDict = hItem as? JsonObject ?: return@mapNotNull null
                  val blockId = hDict.cappedString("blockId", 200)?.takeIf { it.isNotEmpty() }
                    ?: return@mapNotNull null
                  val text = hDict.cappedString("text", MAX_STRING_LENGTH) ?: return@mapNotNull null
                  val level = (hDict.intValue("level") ?: 2).coerceIn(1, 6)
                  ChromeHeading(blockId = blockId, level = level, text = text)
                }
                ?: emptyList()
              val path = dict.cappedString("path", MAX_STRING_LENGTH)?.takeIf { it.isNotEmpty() }
              ChromeChapter(
                id = id,
                title = chapterTitle,
                path = path,
                headings = headings,
              )
            }
            ?: emptyList()

          val chapterId = message.cappedString("chapterId", 200)?.takeIf { it.isNotEmpty() }
          val rawView = message.stringValue("view")
          val view = if (rawView == "pages") "pages" else "scroll"
          val pageState = (message["page"] as? JsonObject)?.let { pageDict ->
            val label = pageDict.cappedString("label", 120) ?: return@let null
            MobilePageState(
              number = (pageDict.intValue("number") ?: 1).coerceAtLeast(1),
              count = (pageDict.intValue("count") ?: 1).coerceAtLeast(1),
              label = label,
              canTurnBack = pageDict.boolValue("canTurnBack"),
              canTurnForward = pageDict.boolValue("canTurnForward"),
            )
          }
          Reader(
            MobileReaderChromeState(
              title = title,
              authors = authors,
              chapters = chapters,
              chapterId = chapterId,
              readOnly = message.boolValue("readOnly"),
              canGoBack = message.boolValue("canGoBack"),
              detachedCount = (message.intValue("detachedCount") ?: 0).coerceAtLeast(0),
              ruleCount = (message.intValue("ruleCount") ?: 0).coerceAtLeast(0),
              patchCount = (message.intValue("patchCount") ?: 0).coerceAtLeast(0),
              chatOpen = message.boolValue("chatOpen"),
              toolsVisible = message.boolValue("toolsVisible"),
              canSpread = message.boolValue("canSpread"),
              twoPage = message.boolValue("twoPage"),
              view = view,
              isBook = message.boolValue("isBook"),
              isFileSet = message.boolValue("isFileSet"),
              ready = message.boolValue("ready"),
              overlayOpen = message.boolValue("overlayOpen"),
              page = pageState,
            ),
          )
        }
        else -> null
      }
    }
  }
}

// MARK: - Contents & Folder-Grouped File Tree Builder

data class OutlineFileItem(
  val chapter: ChromeChapter,
  val path: String?,
  val fileName: String?,
  val headings: List<ChromeHeading>,
  val forceExpandHeadings: Boolean,
)

data class OutlineFolderItem(
  val path: String,
  val name: String,
  val children: List<OutlineNode>,
  val fileCount: Int,
  val containsCurrent: Boolean,
)

sealed interface OutlineNode {
  data class Folder(val folder: OutlineFolderItem) : OutlineNode
  data class File(val file: OutlineFileItem) : OutlineNode
}

data class OutlineTree(
  val nodes: List<OutlineNode>,
  val hasFolders: Boolean,
  val hasPaths: Boolean,
  val matchedFiles: Int,
  val allFolderPaths: List<String>,
)

sealed interface OutlineRow {
  val key: String

  data class Folder(
    val path: String,
    val name: String,
    val depth: Int,
    val fileCount: Int,
    val containsCurrent: Boolean,
    val isExpanded: Boolean,
  ) : OutlineRow {
    override val key: String get() = "folder:$path"
  }

  data class File(
    val item: OutlineFileItem,
    val depth: Int,
  ) : OutlineRow {
    override val key: String get() = "file:${item.chapter.id}"
  }

  data class Heading(
    val chapterId: String,
    val heading: ChromeHeading,
    val depth: Int,
  ) : OutlineRow {
    override val key: String get() = "heading:$chapterId:${heading.blockId}"
  }
}

object OutlineTreeBuilder {
  private const val AUTO_EXPAND_ALL_LIMIT = 12

  private class FolderDraft(val path: String, val name: String) {
    val children = mutableListOf<ChildDraft>()
    val subFolders = linkedMapOf<String, FolderDraft>()
  }

  private sealed interface ChildDraft {
    data class Folder(val draft: FolderDraft) : ChildDraft
    data class File(val item: OutlineFileItem) : ChildDraft
  }

  fun build(
    chapters: List<ChromeChapter>,
    currentChapterId: String?,
    query: String,
  ): OutlineTree {
    val needle = query.trim().lowercase()
    val hasPaths = chapters.any { !it.path.isNullOrEmpty() }
    val hasFolders = chapters.any { it.path?.contains('/') == true }

    val rootChildren = mutableListOf<ChildDraft>()
    val rootFolders = linkedMapOf<String, FolderDraft>()
    var matchedFiles = 0

    for (chapter in chapters) {
      val dedupedHeadings = if (chapter.headings.firstOrNull()?.text == chapter.title) {
        chapter.headings.drop(1)
      } else {
        chapter.headings
      }
      val rawPath = chapter.path?.takeIf { it.isNotEmpty() }

      val visibleHeadings: List<ChromeHeading>
      val forceExpandHeadings: Boolean
      if (needle.isEmpty()) {
        visibleHeadings = dedupedHeadings
        forceExpandHeadings = false
      } else {
        val titleMatches = chapter.title.lowercase().contains(needle)
        val pathMatches = rawPath?.lowercase()?.contains(needle) == true
        val matchedHeadings = dedupedHeadings.filter { it.text.lowercase().contains(needle) }
        if (!titleMatches && !pathMatches && matchedHeadings.isEmpty()) {
          continue
        }
        visibleHeadings = if (titleMatches || pathMatches) dedupedHeadings else matchedHeadings
        forceExpandHeadings = matchedHeadings.isNotEmpty()
      }

      matchedFiles += 1
      val segments = rawPath?.split('/')?.filter { it.isNotEmpty() } ?: emptyList()
      val dirSegments = if (segments.size > 1) segments.dropLast(1) else emptyList()
      val fileName = segments.lastOrNull()

      val fileItem = OutlineFileItem(
        chapter = chapter,
        path = rawPath,
        fileName = fileName,
        headings = visibleHeadings,
        forceExpandHeadings = forceExpandHeadings,
      )

      if (!hasFolders || dirSegments.isEmpty()) {
        rootChildren += ChildDraft.File(fileItem)
        continue
      }

      var prefix = ""
      var currentFolder: FolderDraft? = null
      for (segment in dirSegments) {
        prefix = if (prefix.isEmpty()) segment else "$prefix/$segment"
        val parent = currentFolder
        currentFolder = if (parent != null) {
          parent.subFolders.getOrPut(segment) {
            FolderDraft(prefix, segment).also { parent.children += ChildDraft.Folder(it) }
          }
        } else {
          rootFolders.getOrPut(segment) {
            FolderDraft(prefix, segment).also { rootChildren += ChildDraft.Folder(it) }
          }
        }
      }
      currentFolder?.children?.add(ChildDraft.File(fileItem))
    }

    val allFolderPaths = mutableListOf<String>()
    val nodes = rootChildren.map { finalize(it, currentChapterId, allFolderPaths) }
    return OutlineTree(
      nodes = nodes,
      hasFolders = hasFolders,
      hasPaths = hasPaths,
      matchedFiles = matchedFiles,
      allFolderPaths = allFolderPaths,
    )
  }

  private fun finalize(
    draft: ChildDraft,
    currentChapterId: String?,
    allFolderPaths: MutableList<String>,
  ): OutlineNode = when (draft) {
    is ChildDraft.File -> OutlineNode.File(draft.item)
    is ChildDraft.Folder -> {
      val folderDraft = draft.draft
      allFolderPaths += folderDraft.path
      var fileCount = 0
      var containsCurrent = false
      val children = folderDraft.children.map { child ->
        val node = finalize(child, currentChapterId, allFolderPaths)
        when (node) {
          is OutlineNode.File -> {
            fileCount += 1
            if (node.file.chapter.id == currentChapterId) containsCurrent = true
          }
          is OutlineNode.Folder -> {
            fileCount += node.folder.fileCount
            if (node.folder.containsCurrent) containsCurrent = true
          }
        }
        node
      }
      OutlineNode.Folder(
        OutlineFolderItem(
          path = folderDraft.path,
          name = folderDraft.name,
          children = children,
          fileCount = fileCount,
          containsCurrent = containsCurrent,
        ),
      )
    }
  }

  fun defaultExpandedFolders(tree: OutlineTree, totalFiles: Int): Set<String> {
    if (!tree.hasFolders) return emptySet()
    if (totalFiles <= AUTO_EXPAND_ALL_LIMIT) return tree.allFolderPaths.toSet()
    val expanded = linkedSetOf<String>()
    fun collect(nodes: List<OutlineNode>) {
      for (node in nodes) {
        if (node is OutlineNode.Folder) {
          if (node.folder.containsCurrent) expanded += node.folder.path
          collect(node.folder.children)
        }
      }
    }
    collect(tree.nodes)
    val onlyRoot = tree.nodes.singleOrNull() as? OutlineNode.Folder
    if (onlyRoot != null) expanded += onlyRoot.folder.path
    return expanded
  }

  fun flatten(
    nodes: List<OutlineNode>,
    currentChapterId: String?,
    expandedFolders: Set<String>,
    isFiltering: Boolean,
    depth: Int = 0,
  ): List<OutlineRow> {
    val rows = mutableListOf<OutlineRow>()
    for (node in nodes) {
      when (node) {
        is OutlineNode.Folder -> {
          val folder = node.folder
          val isExpanded = isFiltering || folder.path in expandedFolders
          rows += OutlineRow.Folder(
            path = folder.path,
            name = folder.name,
            depth = depth,
            fileCount = folder.fileCount,
            containsCurrent = folder.containsCurrent,
            isExpanded = isExpanded,
          )
          if (isExpanded) {
            rows += flatten(
              nodes = folder.children,
              currentChapterId = currentChapterId,
              expandedFolders = expandedFolders,
              isFiltering = isFiltering,
              depth = depth + 1,
            )
          }
        }
        is OutlineNode.File -> {
          val item = node.file
          rows += OutlineRow.File(item = item, depth = depth)
          val isCurrent = item.chapter.id == currentChapterId
          if ((isCurrent || item.forceExpandHeadings) && item.headings.isNotEmpty()) {
            for (heading in item.headings) {
              rows += OutlineRow.Heading(
                chapterId = item.chapter.id,
                heading = heading,
                depth = depth,
              )
            }
          }
        }
      }
    }
    return rows
  }
}

internal fun JsonObject.stringValue(key: String): String? =
  (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

internal fun JsonObject.cappedString(key: String, maxLength: Int): String? {
  val text = stringValue(key) ?: return null
  return if (text.length <= maxLength) text else text.take(maxLength)
}

internal fun JsonObject.intValue(key: String): Int? {
  val prim = this[key] as? JsonPrimitive ?: return null
  if (prim.isString) return null
  return prim.content.toIntOrNull() ?: prim.content.toDoubleOrNull()?.toInt()
}

internal fun JsonObject.boolValue(key: String): Boolean {
  val prim = this[key] as? JsonPrimitive ?: return false
  return !prim.isString && prim.content == "true"
}
