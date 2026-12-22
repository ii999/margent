package app.margent.android.ui

import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.automirrored.outlined.FormatListBulleted
import androidx.compose.material.icons.automirrored.outlined.LibraryBooks
import androidx.compose.material.icons.automirrored.outlined.MenuBook
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.filled.ChatBubble
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ChevronLeft
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.FindInPage
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.FormatSize
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Layers
import androidx.compose.material.icons.outlined.MicNone
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.margent.android.R
import app.margent.android.reader.ReaderSession
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private val ReaderAmberLight = Color(0xFF9A5E06)
private val ReaderAmberDark = Color(0xFFE09F2D)
internal val ChromeEaseOut = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)

@Composable
internal fun MobileChromeOverlay(
  panes: Panes,
  session: ReaderSession,
  onShowComputers: () -> Unit,
) {
  val state by session.state.collectAsStateWithLifecycle()
  if (state.phase != ReaderSession.Phase.Live) return

  val baseContext = LocalContext.current
  val prefs = state.preferences
  val systemAccents = remember(baseContext) { resolveSystemAccentColors(baseContext) }
  val accentColor = prefs.accent.resolveColor(
    theme = prefs.theme,
    systemLight = systemAccents?.first,
    systemDark = systemAccents?.second,
  )

  val chrome = state.chromeState
  val inline = panes.tools != null
  val chromeVisible = chrome != null && !chrome.overlayOpen && (inline || state.activeSheet == null)
  val accessibility = baseContext.getSystemService(AccessibilityManager::class.java)
  var touchExploration by remember(accessibility) {
    mutableStateOf(accessibility?.isTouchExplorationEnabled == true)
  }
  DisposableEffect(accessibility) {
    val listener = AccessibilityManager.TouchExplorationStateChangeListener { touchExploration = it }
    accessibility?.addTouchExplorationStateChangeListener(listener)
    onDispose { accessibility?.removeTouchExplorationStateChangeListener(listener) }
  }
  val readerTools = state.readerChromeVisible ||
    (chrome as? MobileChromeState.Reader)?.state?.toolsVisible == true ||
    touchExploration
  val showReaderTools = chromeVisible && readerTools
  LaunchedEffect(session, chrome is MobileChromeState.Reader, showReaderTools) {
    if (chrome is MobileChromeState.Reader) {
      session.dispatchAction(buildJsonObject {
        put("type", "readerToolsVisibility")
        put("visible", showReaderTools)
      })
    }
  }
  val defaultSheet = when {
    !panes.separated || !chromeVisible -> null
    chrome is MobileChromeState.Library -> ActiveChromeSheet.LibraryDisplay
    chrome is MobileChromeState.Reader && readerTools && !panes.spansHinge(chrome.state) ->
      ActiveChromeSheet.Index
    else -> null
  }
  val sheet = state.activeSheet ?: defaultSheet
  val pinned = defaultSheet != null && sheet == defaultSheet
  val dismiss = { session.setActiveSheet(null) }
  fun toggle(target: ActiveChromeSheet) {
    session.setActiveSheet(target.takeUnless { it == sheet || it == defaultSheet })
  }

  // An open sheet can become a permanent companion pane while folding. Back should then
  // navigate the reader immediately, without first closing an invisible modal destination.
  LaunchedEffect(session, defaultSheet, state.activeSheet) {
    if (pinned && state.activeSheet != null) dismiss()
  }

  Box(Modifier.fillMaxSize().inPane(panes.primary)) {
    when (chrome) {
      is MobileChromeState.Library -> {
        LibraryChromeOverlay(
          session = session,
          offline = state.streamOffline,
          library = chrome.state,
          preferences = prefs,
          accentColor = accentColor,
          visible = chromeVisible,
          externalSearchFocused = state.librarySearchFocused,
          onOpenDisplay = if (pinned) null else ({ toggle(ActiveChromeSheet.LibraryDisplay) }),
          onShowComputers = onShowComputers,
        )
      }
      is MobileChromeState.Reader -> {
        ReaderChromeOverlay(
          session = session,
          offline = state.streamOffline,
          reader = chrome.state,
          preferences = prefs,
          accentColor = accentColor,
          visible = showReaderTools,
          onOpenIndex = if (pinned) null else ({ toggle(ActiveChromeSheet.Index) }),
          onOpenAppearance = { toggle(ActiveChromeSheet.Appearance) },
          onShowComputers = onShowComputers,
        )
      }
      null -> Unit
    }
  }

  when (sheet) {
    ActiveChromeSheet.Index -> {
      val readerState = (state.chromeState as? MobileChromeState.Reader)?.state
      if (readerState != null) {
        IndexSheet(
          chapters = readerState.chapters,
          currentChapterId = readerState.chapterId,
          isFileSet = readerState.isFileSet,
          preferences = prefs,
          accentColor = accentColor,
          onSelect = { chapterId, blockId ->
            session.dispatchAction(
              buildJsonObject {
                put("type", "openChapter")
                put("chapterId", chapterId)
                if (blockId != null) put("blockId", blockId)
              },
            )
            if (!inline) dismiss()
            session.hideReaderChrome()
          },
          panes = panes,
          onDismiss = if (pinned) null else dismiss,
        )
      } else {
        LaunchedEffect(Unit) { session.setActiveSheet(null) }
      }
    }
    ActiveChromeSheet.Appearance -> {
      val reader = (chrome as? MobileChromeState.Reader)?.state
      AppearanceSheet(
        session = session,
        preferences = prefs,
        activeView = reader?.view ?: prefs.view,
        canSpread = reader?.canSpread == true,
        twoPage = reader?.twoPage == true,
        accentColor = accentColor,
        systemAccents = systemAccents,
        panel = panes.tools,
        onDismiss = dismiss,
      )
    }
    ActiveChromeSheet.LibraryDisplay -> {
      LibraryDisplaySheet(
        session = session,
        preferences = prefs,
        accentColor = accentColor,
        panel = panes.tools,
        onDismiss = if (pinned) null else dismiss,
      )
    }
    null -> Unit
  }
}

// MARK: - Library Native Floating Chrome

@Composable
private fun LibraryChromeOverlay(
  session: ReaderSession,
  offline: Boolean,
  library: MobileLibraryChromeState,
  preferences: MobilePreferences,
  accentColor: Color,
  visible: Boolean,
  externalSearchFocused: Boolean,
  onOpenDisplay: (() -> Unit)?,
  onShowComputers: () -> VoidUnit,
) {
  val theme = preferences.theme
  val focusManager = LocalFocusManager.current
  val haptics = LocalHapticFeedback.current

  var filterMenuOpen by remember { mutableStateOf(false) }
  var moreMenuOpen by remember { mutableStateOf(false) }
  var searchText by remember { mutableStateOf(library.search) }
  var searchFocused by remember { mutableStateOf(false) }

  // The IME owns the field until it loses focus. Back can also clear it from the session.
  LaunchedEffect(library.search, externalSearchFocused) {
    if (!externalSearchFocused) {
      if (searchFocused) focusManager.clearFocus()
      searchText = library.search
    }
  }
  LaunchedEffect(visible) {
    if (!visible) {
      moreMenuOpen = false
      filterMenuOpen = false
      focusManager.clearFocus()
    }
  }

  val safeInsets = WindowInsets.systemBars
    .union(WindowInsets.displayCutout)
    .union(WindowInsets.ime)

  val searchLabel = stringResource(R.string.mobile_search_library_placeholder)

  BoxWithConstraints(
    modifier = Modifier
      .fillMaxSize()
      .windowInsetsPadding(safeInsets),
  ) {
    val compactWidth = maxWidth < 360.dp
    val hideTopForKeyboard = searchFocused && maxHeight < 240.dp
    val showDisplay = maxWidth >= 320.dp
    val outerHorizontal = if (compactWidth) 12.dp else 18.dp
    val all = library.filter == LibraryFilter.All
    val title = stringResource(if (all) R.string.toolbar_back_to_library else library.filter.titleRes)

    AnimatedVisibility(
      visible = visible && !hideTopForKeyboard,
      modifier = Modifier.align(Alignment.TopCenter),
      enter = fadeIn(tween(150, easing = ChromeEaseOut)),
      exit = fadeOut(tween(110, easing = ChromeEaseOut)),
    ) {
      Box(modifier = Modifier.fillMaxWidth()) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .height(72.dp)
            .background(
              Brush.verticalGradient(
                0f to theme.paperColor,
                0.72f to theme.paperColor.copy(alpha = 0.98f),
                1f to Color.Transparent,
              ),
            ),
        )
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = outerHorizontal, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Box(modifier = Modifier.weight(1f)) {
            val filterLabel = stringResource(R.string.toolbar_filter)
            Row(
              modifier = Modifier
                .defaultMinSize(minHeight = 48.dp)
                .clip(CircleShape)
                .clickable(role = Role.Button, onClickLabel = filterLabel) { filterMenuOpen = true }
                .padding(horizontal = 4.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Text(
                text = title,
                style = MaterialTheme.typography.headlineSmall.copy(
                  fontFamily = FontFamily.Serif,
                  fontWeight = FontWeight.Bold,
                  fontSize = if (compactWidth) 20.sp else 23.sp,
                ),
                color = theme.inkColor,
                modifier = Modifier.weight(1f, fill = false),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              Icon(Icons.Outlined.ExpandMore, null, Modifier.size(20.dp), tint = theme.secondaryInkColor)
            }

            DropdownMenu(
              expanded = filterMenuOpen,
              onDismissRequest = { filterMenuOpen = false },
              containerColor = theme.surfaceColor,
            ) {
              ProvideMargentLocale {
                for (option in LibraryFilter.entries) {
                  val selected = option == library.filter
                  DropdownMenuItem(
                    text = {
                      Text(
                        text = stringResource(option.titleRes),
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (selected) accentColor else theme.inkColor,
                      )
                    },
                    leadingIcon = {
                      Icon(
                        imageVector = if (selected) Icons.Outlined.Check else option.icon(),
                        contentDescription = null,
                        tint = if (selected) accentColor else theme.secondaryInkColor,
                        modifier = Modifier.size(18.dp),
                      )
                    },
                    onClick = {
                      filterMenuOpen = false
                      haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                      session.dispatchAction(
                        buildJsonObject {
                          put("type", "setLibraryFilter")
                          put("filter", option.id)
                        },
                      )
                    },
                  )
                }
              }
            }
          }
          GlassCapsuleGroup(theme = theme, height = 48.dp) {
            if (onOpenDisplay != null && showDisplay) ChromeToolIconButton(
              icon = if (preferences.libraryLayout == "list") {
                Icons.AutoMirrored.Outlined.FormatListBulleted
              } else {
                Icons.Outlined.GridView
              },
              label = stringResource(R.string.toolbar_display),
              tint = theme.inkColor,
              onClick = onOpenDisplay,
            )
            Box {
              ChromeToolIconButton(
                icon = Icons.Outlined.MoreHoriz,
                label = stringResource(R.string.mobile_more_tools),
                tint = theme.inkColor,
                onClick = { moreMenuOpen = true },
              )
              DropdownMenu(
                expanded = moreMenuOpen,
                onDismissRequest = { moreMenuOpen = false },
                containerColor = theme.surfaceColor,
              ) {
                ProvideMargentLocale {
                  if (!showDisplay && onOpenDisplay != null) {
                    DropdownMenuItem(
                      text = { Text(stringResource(R.string.toolbar_display)) },
                      leadingIcon = { Icon(Icons.Outlined.GridView, null) },
                      onClick = {
                        moreMenuOpen = false
                        onOpenDisplay()
                      },
                    )
                  }
                  DropdownMenuItem(
                    enabled = !offline,
                    text = { Text(stringResource(R.string.mobile_refresh_library)) },
                    leadingIcon = { Icon(Icons.Outlined.Refresh, null) },
                    onClick = {
                      moreMenuOpen = false
                      session.dispatchAction(buildJsonObject { put("type", "refreshLibrary") })
                    },
                  )
                  HorizontalDivider(color = theme.borderColor)
                  DropdownMenuItem(
                    text = { Text(stringResource(R.string.desktops_title)) },
                    leadingIcon = { Icon(Icons.Outlined.Computer, null) },
                    onClick = {
                      moreMenuOpen = false
                      focusManager.clearFocus()
                      onShowComputers()
                    },
                  )
                  DropdownMenuItem(
                    text = { Text(stringResource(R.string.toolbar_settings)) },
                    leadingIcon = { Icon(Icons.Outlined.Settings, null) },
                    onClick = {
                      moreMenuOpen = false
                      session.dispatchAction(buildJsonObject { put("type", "openLibrarySettings") })
                    },
                  )
                }
              }
            }
          }
          ProminentCircleButton(
            fill = accentColor,
            foreground = preferences.accent.foregroundFor(accentColor),
            size = 48.dp,
            enabled = !offline,
            label = stringResource(R.string.mobile_import_web_page),
            icon = Icons.Outlined.Add,
            onClick = {
              session.dispatchAction(buildJsonObject {
                put("type", "import")
                put("kind", "address")
              })
            },
          )
        }
      }
    }

    AnimatedVisibility(
      visible = visible,
      modifier = Modifier.align(Alignment.BottomCenter),
      enter = fadeIn(tween(150, easing = ChromeEaseOut)),
      exit = fadeOut(tween(110, easing = ChromeEaseOut)),
    ) {
      Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.BottomCenter) {
        Box(
          Modifier
            .fillMaxWidth()
            .height(84.dp)
            .background(
              Brush.verticalGradient(
                0f to Color.Transparent,
                0.5f to theme.paperColor.copy(alpha = 0.86f),
                1f to theme.paperColor,
              ),
            ),
        )
        Row(
          modifier = Modifier
            .widthIn(max = 600.dp)
            .fillMaxWidth()
            .padding(horizontal = outerHorizontal, vertical = 10.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Surface(
            modifier = Modifier.weight(1f),
            shape = CircleShape,
            color = theme.glassFillColor,
            border = BorderStroke(if (searchFocused) 2.dp else 1.dp, if (searchFocused) accentColor else theme.glassBorderColor),
            shadowElevation = 3.dp,
          ) {
            BasicTextField(
              value = searchText,
              onValueChange = { next ->
                // Send every edit, including a rapid deletion back to the last acknowledged value.
                searchText = next
                session.dispatchAction(buildJsonObject {
                  put("type", "setLibrarySearch")
                  put("query", next)
                })
              },
              singleLine = true,
              textStyle = MaterialTheme.typography.bodyLarge.copy(color = theme.inkColor),
              cursorBrush = SolidColor(accentColor),
              keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Search),
              keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
              modifier = Modifier
                .fillMaxWidth()
                .semantics { contentDescription = searchLabel }
                .onFocusChanged {
                  searchFocused = it.isFocused
                  session.setLibrarySearchFocused(it.isFocused)
                },
              decorationBox = { input ->
                Row(
                  Modifier.defaultMinSize(minHeight = 52.dp).padding(start = 16.dp, end = 4.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                  Icon(Icons.Outlined.Search, null, Modifier.size(21.dp), tint = theme.secondaryInkColor)
                  Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (searchText.isEmpty()) {
                      Text(
                        text = searchLabel,
                        style = MaterialTheme.typography.bodyLarge,
                        color = theme.secondaryInkColor,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                      )
                    }
                    input()
                  }
                  if (searchText.isNotEmpty()) {
                    ChromeToolIconButton(
                      icon = Icons.Outlined.Close,
                      label = stringResource(R.string.action_clear_search),
                      tint = theme.secondaryInkColor,
                      onClick = {
                        searchText = ""
                        session.dispatchAction(buildJsonObject {
                          put("type", "setLibrarySearch")
                          put("query", "")
                        })
                      },
                    )
                  }
                }
              },
            )
          }
          GlassCircleButton(
            theme = theme,
            size = 52.dp,
            icon = Icons.Outlined.FindInPage,
            label = stringResource(R.string.mobile_find_in_library),
            onClick = {
              focusManager.clearFocus()
              session.dispatchAction(buildJsonObject {
                put("type", "openFind")
                if (searchText.isNotBlank()) put("query", searchText.trim())
              })
            },
          )
        }
      }
    }
  }
}

// MARK: - Reader Native Floating Chrome

@Composable
private fun ReaderChromeOverlay(
  session: ReaderSession,
  offline: Boolean,
  reader: MobileReaderChromeState,
  preferences: MobilePreferences,
  accentColor: Color,
  visible: Boolean,
  onOpenIndex: (() -> Unit)?,
  onOpenAppearance: () -> VoidUnit,
  onShowComputers: () -> VoidUnit,
) {
  val theme = preferences.theme
  val haptics = LocalHapticFeedback.current
  val amberColor = if (theme.isDark) ReaderAmberDark else ReaderAmberLight
  var moreMenuOpen by remember { mutableStateOf(false) }

  LaunchedEffect(visible) {
    if (!visible) moreMenuOpen = false
  }

  val safeInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout)
  val currentChapterTitle = reader.chapters.firstOrNull { it.id == reader.chapterId }?.title
    ?.takeIf { it.isNotBlank() }
    ?: reader.title

  BoxWithConstraints(
    modifier = Modifier
      .fillMaxSize()
      .windowInsetsPadding(safeInsets),
  ) {
    // Use the actual safe width, including in split screen and beside a landscape cutout.
    val outerHorizontal = if (maxWidth < 380.dp) 8.dp else 16.dp
    val circleSize = 48.dp
    val innerWidth = (maxWidth - outerHorizontal * 2).coerceAtLeast(0.dp)
    val showChat = !reader.readOnly && innerWidth >= 280.dp
    val showAppearance = innerWidth >= 232.dp
    val showIndex = onOpenIndex != null && innerWidth >= 184.dp
    val showHistory = reader.canGoBack && innerWidth >= 336.dp
    val showFolio = innerWidth >= (if (showHistory) 386.dp else 332.dp)
    val showFilePicker = onOpenIndex != null && reader.isFileSet &&
      reader.chapters.size > 1 && innerWidth >= 560.dp

    // Top floating reader toolbar
    AnimatedVisibility(
      visible = visible,
      modifier = Modifier.align(Alignment.TopCenter),
      enter = fadeIn(tween(160, easing = ChromeEaseOut)) +
        slideInVertically(tween(180, easing = ChromeEaseOut)) { -it / 4 },
      exit = fadeOut(tween(120, easing = ChromeEaseOut)) +
        slideOutVertically(tween(130, easing = ChromeEaseOut)) { -it / 4 },
    ) {
      Box(modifier = Modifier.fillMaxWidth()) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .height(74.dp)
            .background(
              Brush.verticalGradient(
                0f to theme.paperColor.copy(alpha = 0.95f),
                0.62f to theme.paperColor.copy(alpha = 0.62f),
                1f to Color.Transparent,
              ),
            ),
        )
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = outerHorizontal, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
        // Navigation and reading controls
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          GlassCircleButton(
            theme = theme,
            size = circleSize,
            icon = Icons.AutoMirrored.Outlined.ArrowBack,
            label = stringResource(R.string.toolbar_back_to_library),
            onClick = {
              session.dispatchAction(buildJsonObject { put("type", "navigateLibrary") })
            },
          )

          AnimatedVisibility(
            visible = showHistory,
            enter = fadeIn(tween(140, easing = ChromeEaseOut)),
            exit = fadeOut(tween(110, easing = ChromeEaseOut)),
          ) {
            GlassCircleButton(
              theme = theme,
              size = circleSize,
              icon = Icons.AutoMirrored.Outlined.Undo,
              label = stringResource(R.string.toolbar_go_back),
              onClick = {
                session.dispatchAction(buildJsonObject { put("type", "goBack") })
              },
            )
          }

          if (showIndex || showAppearance) GlassCapsuleGroup(theme = theme, height = circleSize) {
            if (showIndex) ChromeToolIconButton(
              icon = if (reader.isFileSet) {
                Icons.Outlined.Folder
              } else {
                Icons.AutoMirrored.Outlined.FormatListBulleted
              },
              label = stringResource(
                if (reader.isFileSet) R.string.index_files else R.string.toolbar_contents,
              ),
              tint = theme.inkColor,
              onClick = onOpenIndex,
            )
            if (showAppearance) ChromeToolIconButton(
              icon = Icons.Outlined.FormatSize,
              label = stringResource(R.string.toolbar_appearance),
              tint = theme.inkColor,
              onClick = onOpenAppearance,
            )
          }
        }

        // Center: File switcher pill when reading a multi-file Markdown set with sufficient width
        if (showFilePicker) {
          Box(
            modifier = Modifier.weight(1f),
            contentAlignment = Alignment.Center,
          ) {
            GlassPillButton(
              theme = theme,
              height = 48.dp,
              contentDescription = stringResource(R.string.toolbar_switch_file),
              onClick = onOpenIndex,
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
              ) {
                Text(
                  text = currentChapterTitle,
                  style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                  color = theme.inkColor,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f, fill = false),
                )
                Icon(
                  imageVector = Icons.Outlined.ExpandMore,
                  contentDescription = null,
                  tint = theme.secondaryInkColor,
                  modifier = Modifier.size(15.dp),
                )
              }
            }
          }
        } else {
          Spacer(modifier = Modifier.weight(1f))
        }

        // Right: [Folio (with badges) | Chat | More]
        GlassCapsuleGroup(theme = theme, height = circleSize) {
          if (showFolio) FolioToolButton(
            reader = reader,
            theme = theme,
            accentColor = accentColor,
            amberColor = amberColor,
            buttonWidth = circleSize,
            onClick = {
              val tab = if (reader.detachedCount > 0) FolioTab.Detached else FolioTab.Patches
              session.hideReaderChrome()
              session.dispatchAction(
                buildJsonObject {
                  put("type", "openFolio")
                  put("tab", tab.id)
                },
              )
            },
          )

          if (showChat) {
            ChromeToolIconButton(
              enabled = !offline,
              icon = if (reader.chatOpen) Icons.Filled.ChatBubble else Icons.AutoMirrored.Outlined.Chat,
              label = stringResource(R.string.toolbar_chat),
              tint = if (reader.chatOpen) accentColor else theme.inkColor,
              activeBackground = if (reader.chatOpen) accentColor.copy(alpha = 0.16f) else Color.Transparent,
              onClick = {
                session.hideReaderChrome()
                session.dispatchAction(buildJsonObject { put("type", "toggleChat") })
              },
            )
          }

          Box {
            ChromeToolIconButton(
              icon = Icons.Outlined.MoreHoriz,
              label = stringResource(R.string.mobile_more_tools),
              tint = theme.inkColor,
              onClick = {
                session.cancelReaderChromeAutoHide()
                moreMenuOpen = true
              },
            )

            DropdownMenu(
              expanded = moreMenuOpen,
              onDismissRequest = {
                moreMenuOpen = false
                if (visible) session.keepReaderChromeAlive(3_500L)
              },
              containerColor = theme.surfaceColor,
            ) {
              ProvideMargentLocale {
              if (!showIndex && onOpenIndex != null) {
                DropdownMenuItem(
                  text = { Text(stringResource(if (reader.isFileSet) R.string.index_files else R.string.toolbar_contents)) },
                  leadingIcon = { Icon(Icons.AutoMirrored.Outlined.FormatListBulleted, null) },
                  onClick = {
                    moreMenuOpen = false
                    onOpenIndex()
                  },
                )
              }
              if (!showAppearance) {
                DropdownMenuItem(
                  text = { Text(stringResource(R.string.toolbar_appearance)) },
                  leadingIcon = { Icon(Icons.Outlined.FormatSize, null) },
                  onClick = {
                    moreMenuOpen = false
                    onOpenAppearance()
                  },
                )
              }
              DropdownMenuItem(
                text = { Text(stringResource(R.string.toolbar_voice)) },
                leadingIcon = { Icon(Icons.Outlined.MicNone, null) },
                onClick = {
                  moreMenuOpen = false
                  session.hideReaderChrome()
                  session.dispatchAction(buildJsonObject { put("type", "toggleVoice") })
                },
              )
              if (!reader.readOnly && !showChat) {
                DropdownMenuItem(
                  enabled = !offline,
                  text = { Text(stringResource(R.string.toolbar_chat)) },
                  leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Chat, null) },
                  onClick = {
                    moreMenuOpen = false
                    session.hideReaderChrome()
                    session.dispatchAction(buildJsonObject { put("type", "toggleChat") })
                  },
                )
              }
              if (reader.canGoBack && !showHistory) {
                DropdownMenuItem(
                  text = { Text(stringResource(R.string.toolbar_go_back)) },
                  leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Undo, null) },
                  onClick = {
                    moreMenuOpen = false
                    session.keepReaderChromeAlive()
                    session.dispatchAction(buildJsonObject { put("type", "goBack") })
                  },
                )
              }
              DropdownMenuItem(
                text = { Text(stringResource(R.string.mobile_find_in_document), color = theme.inkColor) },
                leadingIcon = {
                  Icon(
                    imageVector = Icons.Outlined.Search,
                    contentDescription = null,
                    tint = theme.secondaryInkColor,
                  )
                },
                onClick = {
                  moreMenuOpen = false
                  session.hideReaderChrome()
                  session.dispatchAction(buildJsonObject { put("type", "openFind") })
                },
              )

              HorizontalDivider(color = theme.borderColor)

              if (reader.detachedCount > 0) {
                DropdownMenuItem(
                  text = {
                    Text(
                      text = stringResource(R.string.toolbar_detached_tooltip, reader.detachedCount),
                      color = amberColor,
                    )
                  },
                  leadingIcon = {
                    Icon(
                      imageVector = Icons.Outlined.WarningAmber,
                      contentDescription = null,
                      tint = amberColor,
                    )
                  },
                  onClick = {
                    moreMenuOpen = false
                    session.hideReaderChrome()
                    session.dispatchAction(
                      buildJsonObject {
                        put("type", "openFolio")
                        put("tab", FolioTab.Detached.id)
                      },
                    )
                  },
                )
              }

              val patchesBase = stringResource(R.string.toolbar_patches)
              val patchesLabel = if (reader.patchCount > 0) {
                "$patchesBase (${reader.patchCount})"
              } else {
                patchesBase
              }
              DropdownMenuItem(
                text = { Text(patchesLabel, color = theme.inkColor) },
                leadingIcon = {
                  Icon(
                    imageVector = Icons.Outlined.Layers,
                    contentDescription = null,
                    tint = theme.secondaryInkColor,
                  )
                },
                onClick = {
                  moreMenuOpen = false
                  session.hideReaderChrome()
                  session.dispatchAction(
                    buildJsonObject {
                      put("type", "openFolio")
                      put("tab", FolioTab.Patches.id)
                    },
                  )
                },
              )

              if (!reader.readOnly) {
                val rulesBase = stringResource(R.string.toolbar_rules)
                val rulesLabel = if (reader.ruleCount > 0) {
                  "$rulesBase (${reader.ruleCount})"
                } else {
                  rulesBase
                }
                DropdownMenuItem(
                  enabled = !offline,
                  text = { Text(rulesLabel) },
                  leadingIcon = {
                    Icon(
                      imageVector = Icons.Outlined.Tune,
                      contentDescription = null,
                    )
                  },
                  onClick = {
                    moreMenuOpen = false
                    session.hideReaderChrome()
                    session.dispatchAction(
                      buildJsonObject {
                        put("type", "openFolio")
                        put("tab", FolioTab.Rules.id)
                      },
                    )
                  },
                )
              }

              DropdownMenuItem(
                enabled = !offline,
                text = { Text(stringResource(R.string.toolbar_versions)) },
                leadingIcon = {
                  Icon(
                    imageVector = Icons.Outlined.History,
                    contentDescription = null,
                  )
                },
                onClick = {
                  moreMenuOpen = false
                  session.hideReaderChrome()
                  session.dispatchAction(
                    buildJsonObject {
                      put("type", "openFolio")
                      put("tab", FolioTab.Versions.id)
                    },
                  )
                },
              )

              HorizontalDivider(color = theme.borderColor)

              DropdownMenuItem(
                text = { Text(stringResource(R.string.toolbar_commands), color = theme.inkColor) },
                leadingIcon = {
                  Icon(
                    imageVector = Icons.Outlined.Terminal,
                    contentDescription = null,
                    tint = theme.secondaryInkColor,
                  )
                },
                onClick = {
                  moreMenuOpen = false
                  session.hideReaderChrome()
                  session.dispatchAction(buildJsonObject { put("type", "openCommandPalette") })
                },
              )

              DropdownMenuItem(
                text = { Text(stringResource(R.string.toolbar_settings), color = theme.inkColor) },
                leadingIcon = {
                  Icon(
                    imageVector = Icons.Outlined.Settings,
                    contentDescription = null,
                    tint = theme.secondaryInkColor,
                  )
                },
                onClick = {
                  moreMenuOpen = false
                  session.hideReaderChrome()
                  session.dispatchAction(buildJsonObject { put("type", "openLibrarySettings") })
                },
              )

              DropdownMenuItem(
                text = { Text(stringResource(R.string.desktops_title), color = theme.inkColor) },
                leadingIcon = {
                  Icon(
                    imageVector = Icons.Outlined.Computer,
                    contentDescription = null,
                    tint = theme.secondaryInkColor,
                  )
                },
                onClick = {
                  moreMenuOpen = false
                  onShowComputers()
                },
              )
              }
            }
          }
        }
      }
      }
    }

    // Bottom floating pagination capsule (paginated mode only)
    val page = reader.page
    val showPagination = visible && reader.ready && reader.view == "pages" && page != null
    AnimatedVisibility(
      visible = showPagination,
      modifier = Modifier.align(Alignment.BottomCenter),
      enter = fadeIn(tween(160, easing = ChromeEaseOut)) +
        slideInVertically(tween(180, easing = ChromeEaseOut)) { it / 4 },
      exit = fadeOut(tween(120, easing = ChromeEaseOut)) +
        slideOutVertically(tween(130, easing = ChromeEaseOut)) { it / 4 },
    ) {
      if (page != null) {
        Box(
          modifier = Modifier
            .padding(horizontal = outerHorizontal, vertical = 8.dp)
            .widthIn(max = (maxWidth - outerHorizontal * 2).coerceAtLeast(0.dp)),
        ) {
          GlassCapsuleGroup(theme = theme, height = 48.dp) {
            ChromeToolIconButton(
              icon = Icons.Outlined.ChevronLeft,
              label = stringResource(R.string.mobile_previous_page),
              tint = theme.inkColor,
              enabled = page.canTurnBack,
              onClick = {
                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                session.keepReaderChromeAlive()
                session.dispatchAction(
                  buildJsonObject {
                    put("type", "turnPage")
                    put("direction", -1)
                  },
                )
              },
            )

            Box(
              modifier = Modifier
                .weight(1f, fill = false)
                .defaultMinSize(minWidth = 104.dp, minHeight = 48.dp)
                .clip(CircleShape)
                .then(
                  if (onOpenIndex == null) Modifier else Modifier.clickable(
                    role = Role.Button,
                    onClickLabel = stringResource(R.string.toolbar_contents),
                    onClick = onOpenIndex,
                  ),
                )
                .padding(horizontal = 10.dp),
              contentAlignment = Alignment.Center,
            ) {
              Text(
                text = page.label,
                style = MaterialTheme.typography.labelMedium.copy(
                  fontWeight = FontWeight.Medium,
                  fontFeatureSettings = "tnum",
                ),
                color = theme.inkColor.copy(alpha = 0.86f),
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }

            ChromeToolIconButton(
              icon = Icons.Outlined.ChevronRight,
              label = stringResource(R.string.mobile_next_page),
              tint = theme.inkColor,
              enabled = page.canTurnForward,
              onClick = {
                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                session.keepReaderChromeAlive()
                session.dispatchAction(
                  buildJsonObject {
                    put("type", "turnPage")
                    put("direction", 1)
                  },
                )
              },
            )
          }
        }
      }
    }
  }
}

private typealias VoidUnit = Unit

// MARK: - Shared Translucent Glass Pill Primitives

@Composable
private fun FolioToolButton(
  reader: MobileReaderChromeState,
  theme: PaperTheme,
  accentColor: Color,
  amberColor: Color,
  buttonWidth: Dp,
  onClick: () -> Unit,
) {
  val label = if (reader.detachedCount > 0) {
    stringResource(R.string.toolbar_detached_tooltip, reader.detachedCount)
  } else {
    stringResource(R.string.menu_folio)
  }
  val interactionSource = remember { MutableInteractionSource() }
  val pressed by interactionSource.collectIsPressedAsState()
  val scale by animateFloatAsState(
    targetValue = if (pressed) 0.94f else 1f,
    animationSpec = tween(120, easing = ChromeEaseOut),
    label = "folioPress",
  )

  Box(
    modifier = Modifier
      .size(width = buttonWidth, height = 48.dp)
      .graphicsLayer {
        scaleX = scale
        scaleY = scale
      }
      .clip(CircleShape)
      .clickable(
        interactionSource = interactionSource,
        indication = androidx.compose.material3.ripple(),
        role = Role.Button,
        onClick = onClick,
      )
      .semantics { contentDescription = label },
    contentAlignment = Alignment.Center,
  ) {
    Icon(
      imageVector = if (reader.detachedCount > 0) Icons.Filled.Warning else Icons.Outlined.Layers,
      contentDescription = null,
      tint = if (reader.detachedCount > 0) amberColor else theme.inkColor,
      modifier = Modifier.size(19.dp),
    )

    when {
      reader.detachedCount > 0 -> {
        CountBadgePill(
          count = reader.detachedCount,
          background = amberColor,
          foreground = theme.paperColor,
          modifier = Modifier
            .align(Alignment.TopEnd)
            .offset(x = (-1).dp, y = 2.dp),
        )
      }
      reader.ruleCount > 0 -> {
        CountBadgePill(
          count = reader.ruleCount,
          background = accentColor,
          foreground = if (accentColor == Color.Unspecified) Color.White else AccentColorChoice.Teal.foregroundFor(accentColor),
          modifier = Modifier
            .align(Alignment.TopEnd)
            .offset(x = (-1).dp, y = 2.dp),
        )
      }
      reader.patchCount > 0 -> {
        Box(
          modifier = Modifier
            .align(Alignment.TopEnd)
            .offset(x = (-5).dp, y = 5.dp)
            .size(6.dp)
            .background(amberColor, CircleShape),
        )
      }
    }
  }
}

@Composable
private fun CountBadgePill(
  count: Int,
  background: Color,
  foreground: Color,
  modifier: Modifier = Modifier,
) {
  Box(
    modifier = modifier
      .defaultMinSize(minWidth = 15.dp, minHeight = 15.dp)
      .background(background, CircleShape)
      .padding(horizontal = 4.dp),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = count.toString(),
      fontSize = 9.5.sp,
      lineHeight = 11.sp,
      fontWeight = FontWeight.Bold,
      color = foreground,
      maxLines = 1,
    )
  }
}

@Composable
internal fun GlassCapsuleGroup(
  theme: PaperTheme,
  height: Dp = 48.dp,
  modifier: Modifier = Modifier,
  content: @Composable RowScope.() -> Unit,
) {
  Surface(
    modifier = modifier.height(height),
    shape = CircleShape,
    color = theme.glassFillColor,
    border = BorderStroke(1.dp, theme.glassBorderColor),
    shadowElevation = 3.dp,
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 4.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(1.dp),
      content = content,
    )
  }
}

@Composable
internal fun GlassPillButton(
  theme: PaperTheme,
  height: Dp = 48.dp,
  shape: Shape = CircleShape,
  contentDescription: String? = null,
  enabled: Boolean = true,
  onClick: () -> Unit,
  content: @Composable () -> Unit,
) {
  val interactionSource = remember { MutableInteractionSource() }
  val pressed by interactionSource.collectIsPressedAsState()
  val scale by animateFloatAsState(
    targetValue = if (pressed && enabled) 0.96f else 1f,
    animationSpec = tween(120, easing = ChromeEaseOut),
    label = "pillPress",
  )

  Surface(
    modifier = Modifier
      .height(height)
      .graphicsLayer {
        scaleX = scale
        scaleY = scale
      }
      .alpha(if (enabled) 1f else 0.4f),
    shape = shape,
    color = theme.glassFillColor,
    border = BorderStroke(1.dp, theme.glassBorderColor),
    shadowElevation = 3.dp,
  ) {
    Box(
      modifier = Modifier
        .semantics { if (contentDescription != null) this.contentDescription = contentDescription }
        .clickable(
          interactionSource = interactionSource,
          indication = androidx.compose.material3.ripple(),
          enabled = enabled,
          role = Role.Button,
          onClick = onClick,
        ),
      contentAlignment = Alignment.Center,
    ) {
      content()
    }
  }
}

@Composable
internal fun GlassCircleButton(
  theme: PaperTheme,
  size: Dp = 48.dp,
  icon: ImageVector,
  label: String,
  onClick: () -> Unit,
) {
  GlassPillButton(
    theme = theme,
    height = size,
    contentDescription = label,
    onClick = onClick,
  ) {
    Box(
      modifier = Modifier.size(size),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        imageVector = icon,
        contentDescription = null,
        tint = theme.inkColor,
        modifier = Modifier.size(19.dp),
      )
    }
  }
}

@Composable
private fun ProminentCircleButton(
  enabled: Boolean,
  fill: Color,
  foreground: Color,
  size: Dp,
  label: String,
  icon: ImageVector,
  onClick: () -> Unit,
) {
  val interactionSource = remember { MutableInteractionSource() }
  val pressed by interactionSource.collectIsPressedAsState()
  val scale by animateFloatAsState(
    targetValue = if (pressed) 0.95f else 1f,
    animationSpec = tween(120, easing = ChromeEaseOut),
    label = "prominentPress",
  )

  Surface(
    modifier = Modifier
      .size(size)
      .graphicsLayer {
        scaleX = scale
        scaleY = scale
      },
    shape = CircleShape,
    color = if (enabled) fill else fill.copy(alpha = 0.35f),
    shadowElevation = if (enabled) 3.dp else 0.dp,
  ) {
    Box(
      modifier = Modifier
        .fillMaxSize()
        .semantics { contentDescription = label }
        .clickable(
          enabled = enabled,
          interactionSource = interactionSource,
          indication = androidx.compose.material3.ripple(),
          role = Role.Button,
          onClick = onClick,
        ),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        imageVector = icon,
        contentDescription = null,
        tint = foreground,
        // Round both insets identically, including at fractional display densities.
        modifier = Modifier.fillMaxSize().padding(size / 4),
      )
    }
  }
}

@Composable
internal fun ChromeToolIconButton(
  icon: ImageVector,
  label: String,
  tint: Color,
  activeBackground: Color = Color.Transparent,
  enabled: Boolean = true,
  buttonWidth: Dp = 48.dp,
  buttonHeight: Dp = 48.dp,
  onClick: () -> Unit,
) {
  val interactionSource = remember { MutableInteractionSource() }
  val pressed by interactionSource.collectIsPressedAsState()
  val scale by animateFloatAsState(
    targetValue = if (pressed && enabled) 0.94f else 1f,
    animationSpec = tween(120, easing = ChromeEaseOut),
    label = "toolIconPress",
  )

  Box(
    modifier = Modifier
      .size(width = buttonWidth, height = buttonHeight)
      .graphicsLayer {
        scaleX = scale
        scaleY = scale
      }
      .alpha(if (enabled) 1f else 0.35f)
      .clip(CircleShape)
      .background(activeBackground, CircleShape)
      .clickable(
        interactionSource = interactionSource,
        indication = androidx.compose.material3.ripple(),
        enabled = enabled,
        role = Role.Button,
        onClick = onClick,
      )
      .semantics { contentDescription = label },
    contentAlignment = Alignment.Center,
  ) {
    Icon(
      imageVector = icon,
      contentDescription = null,
      tint = tint,
      modifier = Modifier.size(19.dp),
    )
  }
}

private fun LibraryFilter.icon(): ImageVector = when (this) {
  LibraryFilter.All -> Icons.AutoMirrored.Outlined.LibraryBooks
  LibraryFilter.Books -> Icons.AutoMirrored.Outlined.MenuBook
  LibraryFilter.Docs -> Icons.Outlined.Description
  LibraryFilter.Own -> Icons.Outlined.EditNote
}
