package app.margent.android.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Cancel
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.RestartAlt
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.UnfoldLess
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import app.margent.android.R
import app.margent.android.reader.ReaderSession
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// MARK: - Contents & Folder-Grouped File Tree Sheet

@Composable
internal fun IndexSheet(
  chapters: List<ChromeChapter>,
  currentChapterId: String?,
  isFileSet: Boolean,
  preferences: MobilePreferences,
  accentColor: Color,
  onSelect: (chapterId: String, blockId: String?) -> Unit,
  panes: Panes,
  onDismiss: (() -> Unit)?,
) {
  val theme = preferences.theme
  var query by remember { mutableStateOf("") }
  val isFiltering = query.trim().isNotEmpty()

  val fullTree = remember(chapters, currentChapterId) {
    OutlineTreeBuilder.build(chapters = chapters, currentChapterId = currentChapterId, query = "")
  }
  var expandedFolders by remember(fullTree) {
    mutableStateOf(OutlineTreeBuilder.defaultExpandedFolders(fullTree, chapters.size))
  }
  val activeTree = remember(fullTree, chapters, currentChapterId, query, isFiltering) {
    if (isFiltering) {
      OutlineTreeBuilder.build(chapters = chapters, currentChapterId = currentChapterId, query = query)
    } else {
      fullTree
    }
  }
  val rows = remember(activeTree, currentChapterId, expandedFolders, isFiltering) {
    OutlineTreeBuilder.flatten(
      nodes = activeTree.nodes,
      currentChapterId = currentChapterId,
      expandedFolders = expandedFolders,
      isFiltering = isFiltering,
    )
  }
  val allExpanded = activeTree.hasFolders &&
    activeTree.allFolderPaths.isNotEmpty() &&
    activeTree.allFolderPaths.all { it in expandedFolders }

  val listState = rememberLazyListState()
  val focusManager = LocalFocusManager.current
  LaunchedEffect(currentChapterId, fullTree, query) {
    if (isFiltering) {
      listState.scrollToItem(0)
    } else if (currentChapterId != null) {
      val index = rows.indexOfFirst { it is OutlineRow.File && it.item.chapter.id == currentChapterId }
      if (index >= 0) {
        val target = (index - 2).coerceAtLeast(0)
        listState.scrollToItem(target)
      }
    }
  }

  val height = windowHeight()
  // In tabletop posture the keyboard can fill the lower pane. Move the existing field and
  // results together, retaining focus, query and the scroll position until the IME closes.
  var searchFocused by remember { mutableStateOf(false) }
  val liftSearch = panes.tabletop && searchFocused && WindowInsets.ime.getBottom(LocalDensity.current) > 0
  val panel = if (liftSearch) panes.primary else panes.tools
  PaperSheet(theme, panel, onDismiss) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .then(
          if (panel == null) Modifier.heightIn(max = height * 0.86f) else Modifier.fillMaxHeight(),
        )
        .navigationBarsPadding(),
    ) {
      // Sheet header
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 16.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (activeTree.hasFolders && !isFiltering) {
          IconButton(
            onClick = {
              expandedFolders = if (allExpanded) emptySet() else activeTree.allFolderPaths.toSet()
            },
          ) {
            Icon(
              imageVector = if (allExpanded) Icons.Outlined.UnfoldLess else Icons.Outlined.UnfoldMore,
              contentDescription = stringResource(
                if (allExpanded) R.string.index_collapse_folders else R.string.index_expand_folders,
              ),
              tint = theme.secondaryInkColor,
            )
          }
        } else {
          Spacer(modifier = Modifier.width(8.dp))
        }

        Text(
          text = stringResource(if (isFileSet) R.string.index_files else R.string.toolbar_contents),
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
          color = theme.inkColor,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )

        if (onDismiss != null) TextButton(onClick = onDismiss) {
          Text(
            text = stringResource(R.string.action_done),
            color = accentColor,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }

      // Keep the field mounted when a query filters out all files or headings.
      if (fullTree.hasPaths || chapters.size + chapters.sumOf { it.headings.size } > 4) {
        val searchLabel = stringResource(
          if (fullTree.hasPaths) R.string.index_files_filter_placeholder else R.string.index_filter_placeholder,
        )
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp)
            .heightIn(min = 48.dp)
            .background(theme.cardColor, CircleShape)
            .border(1.dp, theme.borderColor, CircleShape)
            .padding(horizontal = 12.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Icon(
            imageVector = Icons.Outlined.Search,
            contentDescription = null,
            tint = theme.secondaryInkColor,
            modifier = Modifier.size(17.dp),
          )
          Box(
            modifier = Modifier.weight(1f),
            contentAlignment = Alignment.CenterStart,
          ) {
            if (query.isEmpty()) {
              Text(
                text = searchLabel,
                style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp),
                color = theme.secondaryInkColor.copy(alpha = 0.8f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            BasicTextField(
              value = query,
              onValueChange = { query = it },
              singleLine = true,
              textStyle = MaterialTheme.typography.bodyMedium.copy(
                fontSize = 14.sp,
                color = theme.inkColor,
              ),
              cursorBrush = SolidColor(accentColor),
              keyboardOptions = KeyboardOptions(
                autoCorrectEnabled = false,
                imeAction = ImeAction.Search,
              ),
              keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
              modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .onFocusChanged { searchFocused = it.isFocused }
                .semantics { contentDescription = searchLabel },
              decorationBox = { field -> Box(contentAlignment = Alignment.CenterStart) { field() } },
            )
          }
          if (query.isNotEmpty()) {
            Box(
              modifier = Modifier
                .size(48.dp)
                .clip(CircleShape)
                .clickable(
                  role = Role.Button,
                  onClickLabel = stringResource(R.string.action_clear_search),
                  onClick = { query = "" },
                ),
              contentAlignment = Alignment.Center,
            ) {
              Icon(
                imageVector = Icons.Outlined.Cancel,
                contentDescription = null,
                tint = theme.secondaryInkColor,
                modifier = Modifier.size(17.dp),
              )
            }
          }
        }
      }

      if (rows.isEmpty()) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp, vertical = 40.dp),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            text = stringResource(
              if (fullTree.hasPaths) R.string.index_files_empty else R.string.index_empty,
            ),
            style = MaterialTheme.typography.bodyMedium,
            color = theme.secondaryInkColor,
            textAlign = TextAlign.Center,
          )
        }
      } else {
        LazyColumn(
          state = listState,
          modifier = Modifier
            .fillMaxWidth()
            .weight(1f, fill = false),
          contentPadding = PaddingValues(start = 14.dp, end = 14.dp, top = 4.dp, bottom = 24.dp),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          items(rows, key = { it.key }) { row ->
            OutlineRowItem(
              row = row,
              tree = activeTree,
              currentChapterId = currentChapterId,
              theme = theme,
              accentColor = accentColor,
              isFiltering = isFiltering,
              onToggleFolder = { path ->
                expandedFolders = if (path in expandedFolders) {
                  expandedFolders - path
                } else {
                  expandedFolders + path
                }
              },
              onSelect = { chapter, block ->
                focusManager.clearFocus()
                onSelect(chapter, block)
              },
            )
          }
        }
      }
    }
  }
}

@Composable
private fun OutlineRowItem(
  row: OutlineRow,
  tree: OutlineTree,
  currentChapterId: String?,
  theme: PaperTheme,
  accentColor: Color,
  isFiltering: Boolean,
  onToggleFolder: (String) -> Unit,
  onSelect: (chapterId: String, blockId: String?) -> Unit,
) {
  when (row) {
    is OutlineRow.Folder -> {
      val indent = (10 + row.depth * 14).coerceAtMost(72).dp
      val chevronAngle by animateFloatAsState(
        targetValue = if (row.isExpanded) 90f else 0f,
        animationSpec = tween(160),
        label = "folderChevron",
      )
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(12.dp))
          .heightIn(min = 48.dp)
          .clickable(enabled = !isFiltering) { onToggleFolder(row.path) }
          .padding(start = indent, end = 12.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Icon(
          imageVector = Icons.Outlined.ChevronRight,
          contentDescription = null,
          tint = theme.secondaryInkColor,
          modifier = Modifier
            .size(16.dp)
            .rotate(chevronAngle),
        )
        Icon(
          imageVector = Icons.Outlined.Folder,
          contentDescription = null,
          tint = if (row.containsCurrent) accentColor else theme.secondaryInkColor,
          modifier = Modifier.size(18.dp),
        )
        Text(
          text = row.name,
          style = MaterialTheme.typography.bodyMedium.copy(
            fontWeight = if (row.containsCurrent) FontWeight.SemiBold else FontWeight.Medium,
          ),
          color = theme.inkColor,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        Text(
          text = row.fileCount.toString(),
          style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
          color = theme.secondaryInkColor,
        )
      }
    }

    is OutlineRow.File -> {
      val item = row.item
      val isCurrent = item.chapter.id == currentChapterId
      val showFileName = tree.hasFolders && item.fileName != null && item.fileName != item.chapter.title
      val showPath = !tree.hasFolders && item.path != null && item.path != item.chapter.title
      val indent = if (tree.hasFolders) (22 + row.depth * 14).coerceAtMost(84).dp else 12.dp
      val rowBg = if (isCurrent && !LocalInlinePanel.current) {
        accentColor.copy(alpha = if (theme.isDark) 0.20f else 0.12f)
      } else {
        Color.Transparent
      }

      Row(
        modifier = Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(12.dp))
          .background(rowBg, RoundedCornerShape(12.dp))
          .heightIn(min = 48.dp)
          .clickable { onSelect(item.chapter.id, null) }
          .padding(start = indent, end = 12.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        if (tree.hasPaths) {
          Icon(
            imageVector = Icons.Outlined.Description,
            contentDescription = null,
            tint = if (isCurrent) accentColor else theme.secondaryInkColor,
            modifier = Modifier.size(18.dp),
          )
        }
        Column(
          modifier = Modifier.weight(1f),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          Text(
            text = item.chapter.title,
            style = MaterialTheme.typography.bodyLarge.copy(
              fontSize = 15.sp,
              lineHeight = 20.sp,
              fontWeight = if (isCurrent) FontWeight.SemiBold else FontWeight.Normal,
            ),
            color = if (isCurrent) accentColor else theme.inkColor,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
          )
          val subtitle = when {
            showFileName -> item.fileName
            showPath -> item.path
            else -> null
          }
          if (subtitle != null) {
            Text(
              text = subtitle,
              style = MaterialTheme.typography.bodySmall,
              color = theme.secondaryInkColor,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
        if (isCurrent) {
          Icon(
            imageVector = Icons.Outlined.Check,
            contentDescription = null,
            tint = accentColor,
            modifier = Modifier.size(18.dp),
          )
        }
      }
    }

    is OutlineRow.Heading -> {
      val baseIndent = when {
        tree.hasFolders -> 34 + row.depth * 14
        tree.hasPaths -> 30
        else -> 22
      }
      val extraIndent = ((row.heading.level - 2).coerceAtLeast(0)) * 12
      val indent = (baseIndent + extraIndent).coerceAtMost(104).dp

      Row(
        modifier = Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(10.dp))
          .heightIn(min = 48.dp)
          .clickable { onSelect(row.chapterId, row.heading.blockId) }
          .padding(start = indent, end = 12.dp, top = 8.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Box(
          modifier = Modifier
            .size(4.dp)
            .background(theme.secondaryInkColor.copy(alpha = 0.5f), CircleShape),
        )
        Text(
          text = row.heading.text,
          style = MaterialTheme.typography.bodyMedium.copy(fontSize = 14.sp),
          color = theme.secondaryInkColor,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
      }
    }
  }
}

// MARK: - Appearance (`Aa`) Sheet

@Composable
fun AppearanceSheet(
  session: ReaderSession,
  preferences: MobilePreferences,
  activeView: String,
  canSpread: Boolean,
  twoPage: Boolean,
  accentColor: Color,
  systemAccents: Pair<Color, Color>?,
  panel: PaddingValues?,
  onDismiss: () -> Unit,
) {
  val theme = preferences.theme
  val height = windowHeight()
  val sections = listOf(
    "reading" to stringResource(R.string.appearance_reading),
    "type" to stringResource(R.string.appearance_typography),
    "style" to stringResource(R.string.appearance_styles),
  )
  val pager = rememberPagerState { sections.size }
  val scope = rememberCoroutineScope()

  PaperSheet(theme, panel, onDismiss) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .then(
          if (panel != null) Modifier.fillMaxHeight()
          else Modifier.height(minOf(610.dp, height * if (height < 480.dp) 0.94f else 0.80f)),
        )
        .navigationBarsPadding(),
    ) {
      // Header
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 20.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = stringResource(R.string.toolbar_appearance),
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
          color = theme.inkColor,
          modifier = Modifier.weight(1f),
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        TextButton(onClick = onDismiss) {
          Text(
            text = stringResource(R.string.action_done),
            color = accentColor,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }

      Box(Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) {
        MargentSegmentedControl(
          theme = theme,
          selectedKey = sections[pager.currentPage].first,
          options = sections,
          pagePosition = { pager.currentPage + pager.currentPageOffsetFraction },
          onSelect = { key ->
            scope.launch { pager.animateScrollToPage(sections.indexOfFirst { it.first == key }) }
          },
        )
      }

      HorizontalPager(
        state = pager,
        modifier = Modifier.fillMaxWidth().weight(1f),
        verticalAlignment = Alignment.Top,
      ) { index ->
        Column(
          modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp),
          verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
          when (sections[index].first) {
            "reading" -> ReadingOptions(session, preferences, accentColor, activeView, canSpread, twoPage)
            "type" -> TypographyOptions(session, preferences, accentColor)
            "style" -> AnnotationOptions(session, preferences, accentColor, systemAccents)
          }
        }
      }
    }
  }
}

@Composable
private fun ReadingOptions(
  session: ReaderSession,
  preferences: MobilePreferences,
  accentColor: Color,
  activeView: String,
  canSpread: Boolean,
  twoPage: Boolean,
) {
  val theme = preferences.theme
  val haptics = LocalHapticFeedback.current
  val currentView = if (activeView == "pages") "pages" else "scroll"
  val previewGlyph = stringResource(R.string.appearance_font_preview)
  val minSize = MobilePreferences.TEXT_SIZE_STEPS.first()
  val maxSize = MobilePreferences.TEXT_SIZE_STEPS.last()

  SheetInsetCard(theme = theme) {
    SectionLabel(text = stringResource(R.string.appearance_paper), theme = theme)

    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      for (option in PaperTheme.entries) {
        val selected = preferences.theme == option
        Column(
          modifier = Modifier
            .weight(1f)
            .clip(RoundedCornerShape(12.dp))
            .clickable {
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              session.applyPreferences(
                buildJsonObject { put("theme", option.id) },
              )
            }
            .semantics { this.selected = selected },
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Box(
            modifier = Modifier
              .fillMaxWidth()
              .height(46.dp)
              .background(option.paperColor, RoundedCornerShape(12.dp))
              .border(
                width = if (selected) 2.dp else 1.dp,
                color = if (selected) accentColor else theme.borderColor,
                shape = RoundedCornerShape(12.dp),
              ),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = previewGlyph,
              fontSize = 16.sp,
              fontFamily = FontFamily.Serif,
              fontWeight = FontWeight.SemiBold,
              color = option.inkColor,
            )
          }
          Text(
            text = stringResource(option.titleRes),
            style = MaterialTheme.typography.labelSmall.copy(
              fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
            ),
            color = if (selected) theme.inkColor else theme.secondaryInkColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }

    androidx.compose.foundation.layout.FlowRow(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.SpaceBetween,
      itemVerticalAlignment = Alignment.CenterVertically,
    ) {
      SectionLabel(text = stringResource(R.string.appearance_text_size), theme = theme)
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        StepperPillButton(
          label = "A−",
          contentDescription = stringResource(R.string.menu_smaller_text),
          theme = theme,
          enabled = preferences.textSize > minSize,
          onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            val next = preferences.steppedTextSize(-1)
            session.applyPreferences(buildJsonObject { put("textSize", next) })
          },
        )
        Text(
          text = "${preferences.textSize} px",
          style = MaterialTheme.typography.bodyMedium.copy(
            fontWeight = FontWeight.Medium,
            fontFeatureSettings = "tnum",
          ),
          color = theme.inkColor,
          textAlign = TextAlign.Center,
          modifier = Modifier.defaultMinSize(minWidth = 52.dp),
        )
        StepperPillButton(
          label = "A+",
          contentDescription = stringResource(R.string.menu_larger_text),
          theme = theme,
          enabled = preferences.textSize < maxSize,
          onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            val next = preferences.steppedTextSize(1)
            session.applyPreferences(buildJsonObject { put("textSize", next) })
          },
        )
      }
    }
  }

  SheetInsetCard(theme = theme) {
    MargentSegmentedControl(
      title = stringResource(R.string.appearance_view),
      theme = theme,
      selectedKey = currentView,
      options = listOf(
        "scroll" to stringResource(R.string.appearance_view_scroll),
        "pages" to stringResource(R.string.appearance_view_pages),
      ),
      onSelect = { next ->
        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        session.dispatchAction(
          buildJsonObject {
            put("type", "setView")
            put("view", next)
          },
        )
      },
    )

    if (currentView == "pages") {
      val checked = canSpread && twoPage
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 48.dp)
          .toggleable(
            value = checked,
            enabled = canSpread,
            role = Role.Switch,
            onValueChange = {
              session.dispatchAction(buildJsonObject { put("type", "toggleSpread") })
            },
          ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Column(Modifier.weight(1f)) {
          Text(
            stringResource(R.string.appearance_two_page),
            style = MaterialTheme.typography.bodyMedium,
            color = if (canSpread) theme.inkColor else theme.secondaryInkColor,
          )
          if (!canSpread) {
            Text(
              stringResource(R.string.appearance_needs_landscape),
              style = MaterialTheme.typography.bodySmall,
              color = theme.secondaryInkColor,
            )
          }
        }
        Switch(checked = checked, enabled = canSpread, onCheckedChange = null)
      }
    }

    AnimatedVisibility(
      visible = currentView == "pages",
      enter = fadeIn(tween(160)) + expandVertically(tween(180)),
      exit = fadeOut(tween(120)) + shrinkVertically(tween(150)),
    ) {
      MargentSegmentedControl(
        title = stringResource(R.string.appearance_page_turn_animation),
        theme = theme,
        selectedKey = preferences.pageTurnAnimation,
        options = listOf(
          "none" to stringResource(R.string.appearance_page_turn_animation_none),
          "fade" to stringResource(R.string.appearance_page_turn_animation_fade),
          "slide" to stringResource(R.string.appearance_page_turn_animation_slide),
          "cover" to stringResource(R.string.appearance_page_turn_animation_cover),
        ),
        onSelect = { next ->
          haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
          session.applyPreferences(
            buildJsonObject { put("pageTurnAnimation", next) },
          )
        },
      )
    }
  }
}

@Composable
private fun TypographyOptions(
  session: ReaderSession,
  preferences: MobilePreferences,
  accentColor: Color,
) {
  val theme = preferences.theme
  val haptics = LocalHapticFeedback.current
  val previewGlyph = stringResource(R.string.appearance_font_preview)
  val fontScale = LocalDensity.current.fontScale

  SheetInsetCard(theme = theme) {
    Row(
      modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp),
      horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      SectionLabel(text = stringResource(R.string.appearance_font), theme = theme)
      if (!preferences.isDefaultTypography) {
        TextButton(
          onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            session.applyPreferences(MobilePreferences.defaultTypographyJson())
          },
        ) {
          Icon(
            imageVector = Icons.Outlined.RestartAlt,
            contentDescription = null,
            tint = accentColor,
            modifier = Modifier.size(16.dp),
          )
          Spacer(Modifier.width(4.dp))
          Text(
            text = stringResource(R.string.appearance_reset_typography),
            color = accentColor,
          )
        }
      }
    }

    // Preserve legible labels on narrow screens and at larger font scales.
    BoxWithConstraints(Modifier.fillMaxWidth()) {
      val useHorizontalFontScroll = maxWidth < 64.dp * ReaderFontChoice.entries.size * fontScale + 24.dp
      Row(
        modifier = if (useHorizontalFontScroll) {
          Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
        } else {
          Modifier.fillMaxWidth()
        },
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        for (option in ReaderFontChoice.entries) {
          val selected = option == preferences.fontFamily
          val tileModifier = if (useHorizontalFontScroll) {
            Modifier.width(68.dp * fontScale.coerceAtLeast(1f))
          } else {
            Modifier.weight(1f)
          }
          Column(
            modifier = tileModifier
              .clip(RoundedCornerShape(11.dp))
              .background(
                if (selected) accentColor.copy(alpha = 0.15f) else theme.surfaceColor.copy(alpha = 0.7f),
                RoundedCornerShape(11.dp),
              )
              .border(
                width = if (selected) 1.5.dp else 1.dp,
                color = if (selected) accentColor else theme.borderColor,
                shape = RoundedCornerShape(11.dp),
              )
              .clickable {
                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                session.applyPreferences(
                  buildJsonObject { put("fontFamily", option.id) },
                )
              }
              .padding(vertical = 8.dp, horizontal = 4.dp)
              .semantics { this.selected = selected },
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(3.dp),
          ) {
            Text(
              text = previewGlyph,
              fontSize = 16.sp,
              fontFamily = option.previewFontFamily,
              color = if (selected) theme.inkColor else theme.secondaryInkColor,
            )
            Text(
              text = stringResource(option.titleRes),
              fontSize = 11.sp,
              lineHeight = 14.sp,
              fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
              color = if (selected) theme.inkColor else theme.secondaryInkColor,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
    }

    MargentSegmentedControl(
      title = stringResource(R.string.appearance_line_height),
      theme = theme,
      selectedKey = preferences.lineHeight,
      options = listOf(
        "compact" to stringResource(R.string.appearance_line_height_compact),
        "standard" to stringResource(R.string.appearance_line_height_standard),
        "relaxed" to stringResource(R.string.appearance_line_height_relaxed),
        "loose" to stringResource(R.string.appearance_line_height_loose),
      ),
      onSelect = { next ->
        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        session.applyPreferences(buildJsonObject { put("lineHeight", next) })
      },
    )

    MargentSegmentedControl(
      title = stringResource(R.string.appearance_paragraph_spacing),
      theme = theme,
      selectedKey = preferences.paragraphSpacing,
      options = listOf(
        "tight" to stringResource(R.string.appearance_paragraph_spacing_tight),
        "standard" to stringResource(R.string.appearance_paragraph_spacing_standard),
        "wide" to stringResource(R.string.appearance_paragraph_spacing_wide),
      ),
      onSelect = { next ->
        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        session.applyPreferences(buildJsonObject { put("paragraphSpacing", next) })
      },
    )

    MargentSegmentedControl(
      title = stringResource(R.string.appearance_letter_spacing),
      theme = theme,
      selectedKey = preferences.letterSpacing,
      options = listOf(
        "normal" to stringResource(R.string.appearance_letter_spacing_normal),
        "relaxed" to stringResource(R.string.appearance_letter_spacing_relaxed),
        "wide" to stringResource(R.string.appearance_letter_spacing_wide),
      ),
      onSelect = { next ->
        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        session.applyPreferences(buildJsonObject { put("letterSpacing", next) })
      },
    )

    MargentSegmentedControl(
      title = stringResource(R.string.appearance_content_width),
      theme = theme,
      selectedKey = preferences.contentWidth,
      options = listOf(
        "narrow" to stringResource(R.string.appearance_content_width_narrow),
        "standard" to stringResource(R.string.appearance_content_width_standard),
        "wide" to stringResource(R.string.appearance_content_width_wide),
      ),
      onSelect = { next ->
        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        session.applyPreferences(buildJsonObject { put("contentWidth", next) })
      },
    )

    MargentSegmentedControl(
      title = stringResource(R.string.appearance_text_align),
      theme = theme,
      selectedKey = preferences.textAlign,
      options = listOf(
        "start" to stringResource(R.string.appearance_text_align_start),
        "justify" to stringResource(R.string.appearance_text_align_justify),
      ),
      onSelect = { next ->
        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        session.applyPreferences(buildJsonObject { put("textAlign", next) })
      },
    )
  }
}

@Composable
private fun AnnotationOptions(
  session: ReaderSession,
  preferences: MobilePreferences,
  accentColor: Color,
  systemAccents: Pair<Color, Color>?,
) {
  val theme = preferences.theme
  val haptics = LocalHapticFeedback.current

  SheetInsetCard(theme = theme) {
    // Accent color swatches
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        SectionLabel(text = stringResource(R.string.appearance_accent), theme = theme)
        Text(
          text = stringResource(preferences.accent.titleRes),
          style = MaterialTheme.typography.labelSmall,
          color = theme.secondaryInkColor,
        )
      }
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        for (option in AccentColorChoice.entries) {
          val swatchFill = option.resolveColor(
            theme = theme,
            systemLight = systemAccents?.first,
            systemDark = systemAccents?.second,
          )
          ColorSwatchDot(
            fill = swatchFill,
            foreground = option.foregroundFor(swatchFill),
            ringColor = accentColor,
            borderColor = theme.borderColor,
            selected = option == preferences.accent,
            symbol = if (option == AccentColorChoice.System) Icons.Outlined.PhoneAndroid else null,
            label = stringResource(option.titleRes),
            onClick = {
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              session.applyPreferences(
                buildJsonObject { put("accent", option.id) },
              )
            },
          )
        }
      }
    }

    // Agent annotation color swatches
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        SectionLabel(text = stringResource(R.string.appearance_agent_color), theme = theme)
        Text(
          text = stringResource(preferences.agentColor.titleRes),
          style = MaterialTheme.typography.labelSmall,
          color = theme.secondaryInkColor,
        )
      }
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        for (option in AgentColorChoice.entries) {
          val swatchFill = option.resolveColor(
            theme = theme,
            accent = preferences.accent,
            systemLight = systemAccents?.first,
            systemDark = systemAccents?.second,
          )
          ColorSwatchDot(
            fill = swatchFill,
            foreground = AccentColorChoice.Teal.foregroundFor(swatchFill),
            ringColor = accentColor,
            borderColor = theme.borderColor,
            selected = option == preferences.agentColor,
            symbol = if (option == AgentColorChoice.Match) Icons.Outlined.Link else null,
            label = stringResource(option.titleRes),
            onClick = {
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              session.applyPreferences(
                buildJsonObject { put("agentColor", option.id) },
              )
            },
          )
        }
      }
    }
  }

  SheetInsetCard(theme = theme) {
    MargentSegmentedControl(
      title = stringResource(R.string.appearance_inserted_blocks),
      theme = theme,
      selectedKey = preferences.insertedBlockStyle,
      options = listOf(
        "rule" to stringResource(R.string.appearance_style_rule),
        "sheet" to stringResource(R.string.appearance_style_sheet),
        "indented" to stringResource(R.string.appearance_style_indented),
      ),
      onSelect = { next ->
        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        session.applyPreferences(buildJsonObject { put("insertedBlockStyle", next) })
      },
    )

    MargentSegmentedControl(
      title = stringResource(R.string.appearance_margin_notes),
      theme = theme,
      selectedKey = preferences.marginNoteStyle,
      options = listOf(
        "rule" to stringResource(R.string.appearance_style_rule),
        "card" to stringResource(R.string.appearance_style_card),
        "plain" to stringResource(R.string.appearance_style_plain),
      ),
      onSelect = { next ->
        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
        session.applyPreferences(buildJsonObject { put("marginNoteStyle", next) })
      },
    )
  }
}

// MARK: - Library Display Options Sheet

@Composable
fun LibraryDisplaySheet(
  session: ReaderSession,
  preferences: MobilePreferences,
  accentColor: Color,
  panel: PaddingValues?,
  onDismiss: (() -> Unit)?,
) {
  val theme = preferences.theme
  val haptics = LocalHapticFeedback.current

  PaperSheet(theme, panel, onDismiss) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        .navigationBarsPadding()
        .padding(bottom = 24.dp),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 20.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = stringResource(R.string.toolbar_display),
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
          color = theme.inkColor,
          modifier = Modifier.weight(1f),
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        if (onDismiss != null) TextButton(onClick = onDismiss) {
          Text(
            text = stringResource(R.string.action_done),
            color = accentColor,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }

      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 16.dp, vertical = 6.dp),
      ) {
        SheetInsetCard(theme = theme) {
          MargentSegmentedControl(
            title = stringResource(R.string.library_display_layout),
            theme = theme,
            selectedKey = preferences.libraryLayout,
            options = listOf(
              "grid" to stringResource(R.string.library_display_layout_grid),
              "list" to stringResource(R.string.library_display_layout_list),
            ),
            onSelect = { next ->
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              session.applyPreferences(buildJsonObject { put("libraryLayout", next) })
            },
          )

          MargentSegmentedControl(
            title = stringResource(R.string.library_display_size),
            theme = theme,
            selectedKey = preferences.librarySize,
            options = listOf(
              "small" to stringResource(R.string.library_display_size_small),
              "medium" to stringResource(R.string.library_display_size_medium),
              "large" to stringResource(R.string.library_display_size_large),
            ),
            onSelect = { next ->
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              session.applyPreferences(buildJsonObject { put("librarySize", next) })
            },
          )

          MargentSegmentedControl(
            title = stringResource(R.string.library_display_sort),
            theme = theme,
            selectedKey = preferences.librarySort,
            options = listOf(
              "recent" to stringResource(R.string.library_display_sort_recent),
              "title" to stringResource(R.string.library_display_sort_title),
              "author" to stringResource(R.string.library_display_sort_author),
            ),
            onSelect = { next ->
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              session.applyPreferences(buildJsonObject { put("librarySort", next) })
            },
          )
        }
      }
    }
  }
}

// MARK: - Sheet Building Blocks

private val LocalInlinePanel = staticCompositionLocalOf { false }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PaperSheet(
  theme: PaperTheme,
  panel: PaddingValues?,
  onDismiss: (() -> Unit)?,
  content: @Composable () -> Unit,
) {
  if (panel != null) {
    Box(
      modifier = Modifier
        .fillMaxSize()
        .inPane(panel)
        // Match the document and hinge gutter. Stay opaque when the keyboard lifts
        // the contents filter over the document in tabletop posture.
        .background(theme.paperColor)
        .windowInsetsPadding(WindowInsets.safeDrawing),
      contentAlignment = Alignment.TopCenter,
    ) {
      CompositionLocalProvider(LocalInlinePanel provides true) {
        Box(Modifier.widthIn(max = 640.dp).padding(top = 8.dp)) { content() }
      }
    }
    return
  }
  ModalBottomSheet(
    onDismissRequest = checkNotNull(onDismiss),
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    properties = ModalBottomSheetProperties(
      isAppearanceLightStatusBars = !theme.isDark,
      isAppearanceLightNavigationBars = !theme.isDark,
    ),
    containerColor = theme.surfaceColor,
    contentColor = theme.inkColor,
    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
    dragHandle = {
      ProvideMargentLocale {
        BottomSheetDefaults.DragHandle(color = theme.secondaryInkColor.copy(alpha = 0.4f))
      }
    },
  ) {
    // The sheet has its own window. Material reads the initial bar colors when it opens.
    val view = LocalView.current
    LaunchedEffect(view, theme.isDark) {
      val window = (view.parent as? DialogWindowProvider)?.window ?: return@LaunchedEffect
      val bars = WindowCompat.getInsetsController(window, view)
      bars.isAppearanceLightStatusBars = !theme.isDark
      bars.isAppearanceLightNavigationBars = !theme.isDark
    }
    ProvideMargentLocale { content() }
  }
}

@Composable
private fun SheetInsetCard(
  theme: PaperTheme,
  content: @Composable ColumnScope.() -> Unit,
) {
  val group = if (LocalInlinePanel.current) {
    Modifier.padding(horizontal = 4.dp, vertical = 8.dp)
  } else {
    Modifier.background(theme.cardColor, RoundedCornerShape(18.dp)).padding(15.dp)
  }
  Column(
    modifier = Modifier.fillMaxWidth().then(group),
    verticalArrangement = Arrangement.spacedBy(13.dp),
    content = content,
  )
}

@Composable
private fun SectionLabel(
  text: String,
  theme: PaperTheme,
) {
  Text(
    text = text,
    style = MaterialTheme.typography.labelLarge,
    color = theme.inkColor,
  )
}

/** The moving plate follows selection, while every option keeps its own fixed touch target. */
@Composable
private fun MargentSegmentedControl(
  title: String? = null,
  theme: PaperTheme,
  selectedKey: String,
  options: List<Pair<String, String>>,
  pagePosition: (() -> Float)? = null,
  onSelect: (String) -> Unit,
) {
  val index = options.indexOfFirst { it.first == selectedKey }
  val position: () -> Float = pagePosition ?: run {
    val animated = animateFloatAsState(
      targetValue = index.coerceAtLeast(0).toFloat(),
      animationSpec = tween(180, easing = ChromeEaseOut),
      label = "selectedSegment",
    )
    animated::value
  }
  val direction = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1f else 1f
  val shape = RoundedCornerShape(10.dp)
  val choices = @Composable {
    Box(
      Modifier
        .fillMaxWidth()
        .background(theme.inkColor.copy(alpha = if (theme.isDark) 0.09f else 0.06f), RoundedCornerShape(13.dp))
        .padding(3.dp),
    ) {
      if (index >= 0) {
        Box(Modifier.matchParentSize()) {
          Surface(
            modifier = Modifier
              .fillMaxHeight()
              .fillMaxWidth(1f / options.size)
              .graphicsLayer { translationX = direction * size.width * position() },
            shape = shape,
            color = theme.surfaceColor,
            border = BorderStroke(1.dp, theme.borderColor),
            shadowElevation = 1.dp,
          ) {}
        }
      }
      Row(
        modifier = Modifier.fillMaxWidth().selectableGroup(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        for ((key, label) in options) {
          val isSelected = key == selectedKey
          Box(
            modifier = Modifier
              .weight(1f)
              .defaultMinSize(minHeight = 48.dp)
              .clip(shape)
              .clickable(role = Role.RadioButton) { if (!isSelected) onSelect(key) }
              .semantics { selected = isSelected }
              .padding(horizontal = 3.dp, vertical = 7.dp),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = label,
              style = MaterialTheme.typography.labelMedium.copy(fontSize = 13.sp, fontWeight = FontWeight.Medium),
              color = if (isSelected) theme.inkColor else theme.secondaryInkColor,
              textAlign = TextAlign.Center,
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
    }
  }
  if (title == null) {
    choices()
  } else {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
      if (maxWidth >= 480.dp && LocalDensity.current.fontScale <= 1.3f) {
        Row(verticalAlignment = Alignment.CenterVertically) {
          Box(Modifier.width(132.dp)) { SectionLabel(title, theme) }
          choices()
        }
      } else {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
          SectionLabel(title, theme)
          choices()
        }
      }
    }
  }
}

@Composable
private fun StepperPillButton(
  label: String,
  contentDescription: String,
  theme: PaperTheme,
  enabled: Boolean,
  onClick: () -> Unit,
) {
  val interactionSource = remember { MutableInteractionSource() }
  val pressed by interactionSource.collectIsPressedAsState()
  val scale by animateFloatAsState(
    targetValue = if (pressed && enabled) 0.94f else 1f,
    animationSpec = tween(110),
    label = "stepperPress",
  )

  Surface(
    modifier = Modifier
      .defaultMinSize(minWidth = 48.dp, minHeight = 46.dp)
      .graphicsLayer {
        scaleX = scale
        scaleY = scale
      }
      .alpha(if (enabled) 1f else 0.38f)
      .semantics { this.contentDescription = contentDescription },
    shape = CircleShape,
    color = theme.surfaceColor,
    border = BorderStroke(1.dp, theme.borderColor),
    shadowElevation = if (enabled) 1.dp else 0.dp,
  ) {
    Box(
      modifier = Modifier
        .clickable(
          interactionSource = interactionSource,
          indication = androidx.compose.material3.ripple(),
          enabled = enabled,
          role = Role.Button,
          onClick = onClick,
        )
        .padding(horizontal = 12.dp, vertical = 6.dp),
      contentAlignment = Alignment.Center,
    ) {
      Text(
        text = label,
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
        color = theme.inkColor,
      )
    }
  }
}

@Composable
private fun ColorSwatchDot(
  fill: Color,
  foreground: Color,
  ringColor: Color,
  borderColor: Color,
  selected: Boolean,
  symbol: ImageVector?,
  label: String,
  onClick: () -> Unit,
) {
  val scale by animateFloatAsState(
    targetValue = if (selected) 1.06f else 1f,
    animationSpec = tween(150),
    label = "swatchScale",
  )

  Box(
    modifier = Modifier
      .size(40.dp)
      .graphicsLayer {
        scaleX = scale
        scaleY = scale
      }
      .clip(CircleShape)
      .clickable(role = Role.RadioButton, onClick = onClick)
      .semantics {
        contentDescription = label
        this.selected = selected
      },
    contentAlignment = Alignment.Center,
  ) {
    Box(
      modifier = Modifier
        .size(36.dp)
        .border(
          width = if (selected) 2.dp else 0.dp,
          color = if (selected) ringColor else Color.Transparent,
          shape = CircleShape,
        ),
      contentAlignment = Alignment.Center,
    ) {
      Box(
        modifier = Modifier
          .size(29.dp)
          .background(fill, CircleShape)
          .border(1.dp, borderColor, CircleShape),
        contentAlignment = Alignment.Center,
      ) {
        when {
          selected -> {
            Icon(
              imageVector = Icons.Outlined.Check,
              contentDescription = null,
              tint = foreground,
              modifier = Modifier.size(14.dp),
            )
          }
          symbol != null -> {
            Icon(
              imageVector = symbol,
              contentDescription = null,
              tint = foreground,
              modifier = Modifier.size(14.dp),
            )
          }
        }
      }
    }
  }
}
