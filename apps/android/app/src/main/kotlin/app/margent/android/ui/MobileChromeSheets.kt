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
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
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
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalHapticFeedback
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.margent.android.R
import app.margent.android.reader.ReaderSession
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// MARK: - Contents & Folder-Grouped File Tree Sheet

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun IndexSheet(
  chapters: List<ChromeChapter>,
  currentChapterId: String?,
  isFileSet: Boolean,
  preferences: MobilePreferences,
  accentColor: Color,
  onSelect: (chapterId: String, blockId: String?) -> Unit,
  onDismiss: () -> Unit,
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
  LaunchedEffect(currentChapterId, fullTree) {
    if (currentChapterId != null) {
      val index = rows.indexOfFirst { it is OutlineRow.File && it.item.chapter.id == currentChapterId }
      if (index > 0) {
        val target = (index - 2).coerceAtLeast(0)
        runCatching { listState.scrollToItem(target) }
      }
    }
  }

  val screenHeightDp = LocalConfiguration.current.screenHeightDp.dp
  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false),
    containerColor = theme.surfaceColor,
    contentColor = theme.inkColor,
    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
    dragHandle = {
      ProvideMargentLocale {
        BottomSheetDefaults.DragHandle(color = theme.secondaryInkColor.copy(alpha = 0.4f))
      }
    },
  ) {
    ProvideMargentLocale {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .heightIn(max = screenHeightDp * 0.86f)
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

        TextButton(onClick = onDismiss) {
          Text(
            text = stringResource(R.string.action_done),
            color = accentColor,
            fontWeight = FontWeight.SemiBold,
          )
        }
      }

      // Filter search field for books with >4 chapters or Markdown file sets
      if (chapters.size > 4 || activeTree.hasPaths) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp)
            .height(40.dp)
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
                text = stringResource(
                  if (activeTree.hasPaths) {
                    R.string.index_files_filter_placeholder
                  } else {
                    R.string.index_filter_placeholder
                  },
                ),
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
              modifier = Modifier.fillMaxWidth(),
            )
          }
          if (query.isNotEmpty()) {
            Box(
              modifier = Modifier
                .size(26.dp)
                .clip(CircleShape)
                .clickable(
                  role = Role.Button,
                  onClickLabel = stringResource(R.string.action_dismiss),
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
              if (activeTree.hasPaths) R.string.index_files_empty else R.string.index_empty,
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
              onSelect = onSelect,
            )
          }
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
      val rowBg = if (isCurrent) {
        accentColor.copy(alpha = if (theme.isDark) 0.20f else 0.12f)
      } else {
        Color.Transparent
      }

      Row(
        modifier = Modifier
          .fillMaxWidth()
          .clip(RoundedCornerShape(12.dp))
          .background(rowBg, RoundedCornerShape(12.dp))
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AppearanceSheet(
  session: ReaderSession,
  preferences: MobilePreferences,
  activeView: String,
  accentColor: Color,
  systemAccents: Pair<Color, Color>?,
  onDismiss: () -> Unit,
) {
  val theme = preferences.theme
  val haptics = LocalHapticFeedback.current
  val currentView = if (activeView == "pages") "pages" else "scroll"
  val previewGlyph = stringResource(R.string.appearance_font_preview)
  val minSize = MobilePreferences.TEXT_SIZE_STEPS.first()
  val maxSize = MobilePreferences.TEXT_SIZE_STEPS.last()
  val screenHeightDp = LocalConfiguration.current.screenHeightDp.dp
  val screenWidthDp = LocalConfiguration.current.screenWidthDp.dp

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false),
    containerColor = theme.surfaceColor,
    contentColor = theme.inkColor,
    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
    dragHandle = {
      ProvideMargentLocale {
        BottomSheetDefaults.DragHandle(color = theme.secondaryInkColor.copy(alpha = 0.4f))
      }
    },
  ) {
    ProvideMargentLocale {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .heightIn(max = screenHeightDp * 0.88f)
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
        )
        TextButton(onClick = onDismiss) {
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
          .verticalScroll(rememberScrollState())
          .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
      ) {
        // 1. Paper theme & color palettes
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
                    text = "Aa",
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

          HorizontalDivider(color = theme.borderColor)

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

        // 2. Reading view & page turn animation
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

        // 3. Typography & spacing
        SheetInsetCard(theme = theme) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            SectionLabel(text = stringResource(R.string.appearance_typography), theme = theme)
            if (!preferences.isDefaultTypography) {
              Surface(
                shape = CircleShape,
                color = theme.surfaceColor,
                border = BorderStroke(1.dp, theme.borderColor),
              ) {
                Row(
                  modifier = Modifier
                    .clickable {
                      haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                      session.applyPreferences(MobilePreferences.defaultTypographyJson())
                    }
                    .padding(horizontal = 10.dp, vertical = 5.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                  Icon(
                    imageVector = Icons.Outlined.RestartAlt,
                    contentDescription = null,
                    tint = theme.inkColor,
                    modifier = Modifier.size(14.dp),
                  )
                  Text(
                    text = stringResource(R.string.appearance_reset_typography),
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                    color = theme.inkColor,
                  )
                }
              }
            }
          }

          // Font family tiles (horizontally scrollable on ultra-narrow <340dp phones so labels never clip)
          Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            SectionLabel(text = stringResource(R.string.appearance_font), theme = theme)
            val useHorizontalFontScroll = screenWidthDp < 350.dp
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
                  Modifier.width(64.dp)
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

          // Text size stepper
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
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

        // 4. Annotation & inserted block styles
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
    }
    }
  }
}

// MARK: - Library Display Options Sheet

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryDisplaySheet(
  session: ReaderSession,
  preferences: MobilePreferences,
  accentColor: Color,
  onDismiss: () -> Unit,
) {
  val theme = preferences.theme
  val haptics = LocalHapticFeedback.current

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
    containerColor = theme.surfaceColor,
    contentColor = theme.inkColor,
    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
    dragHandle = {
      ProvideMargentLocale {
        BottomSheetDefaults.DragHandle(color = theme.secondaryInkColor.copy(alpha = 0.4f))
      }
    },
  ) {
    ProvideMargentLocale {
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
        )
        TextButton(onClick = onDismiss) {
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
}

// MARK: - Sheet Building Blocks

@Composable
private fun SheetInsetCard(
  theme: PaperTheme,
  content: @Composable ColumnScope.() -> Unit,
) {
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .background(theme.cardColor, RoundedCornerShape(18.dp))
      .border(1.dp, theme.borderColor, RoundedCornerShape(18.dp))
      .padding(15.dp),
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
    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
    color = theme.secondaryInkColor,
  )
}

/**
 * Compact segmented selector without bulky leading checkmarks, keeping 2-, 3-, and 4-option rows
 * on a single line without clipping or wrapping on narrow phone viewports.
 */
@Composable
private fun MargentSegmentedControl(
  title: String,
  theme: PaperTheme,
  selectedKey: String,
  options: List<Pair<String, String>>,
  onSelect: (String) -> Unit,
) {
  val trackColor = if (theme.isDark) {
    Color.White.copy(alpha = 0.07f)
  } else {
    Color.Black.copy(alpha = 0.055f)
  }

  Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    SectionLabel(text = title, theme = theme)
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .background(trackColor, RoundedCornerShape(11.dp))
        .padding(3.dp),
      horizontalArrangement = Arrangement.spacedBy(3.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      for ((key, label) in options) {
        val isSelected = key == selectedKey
        val interactionSource = remember { MutableInteractionSource() }
        val pressed by interactionSource.collectIsPressedAsState()
        val scale by animateFloatAsState(
          targetValue = if (pressed) 0.97f else 1f,
          animationSpec = tween(110),
          label = "segmentPress",
        )

        Surface(
          modifier = Modifier
            .weight(1f)
            .defaultMinSize(minHeight = 34.dp)
            .graphicsLayer {
              scaleX = scale
              scaleY = scale
            }
            .semantics { this.selected = isSelected },
          shape = RoundedCornerShape(8.5.dp),
          color = if (isSelected) theme.surfaceColor else Color.Transparent,
          border = if (isSelected) BorderStroke(0.8.dp, theme.borderColor) else null,
          shadowElevation = if (isSelected) 2.dp else 0.dp,
        ) {
          Box(
            modifier = Modifier
              .clickable(
                interactionSource = interactionSource,
                indication = androidx.compose.material3.ripple(),
                role = Role.RadioButton,
                onClick = { if (!isSelected) onSelect(key) },
              )
              .padding(horizontal = 4.dp, vertical = 7.dp),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = label,
              style = MaterialTheme.typography.labelMedium.copy(
                fontSize = 12.5.sp,
                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
              ),
              color = if (isSelected) theme.inkColor else theme.secondaryInkColor,
              textAlign = TextAlign.Center,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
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
      .defaultMinSize(minWidth = 42.dp, minHeight = 34.dp)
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
