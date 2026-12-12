package app.margent.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.margent.android.R
import app.margent.android.storage.PairedDesktop

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ComputersSheet(
  desktops: List<PairedDesktop>,
  activePin: String?,
  connectionStatus: Int,
  pairing: Boolean,
  onSelect: (PairedDesktop) -> Unit,
  onPair: () -> Unit,
  onRename: (PairedDesktop, String) -> Unit,
  onForget: (PairedDesktop) -> Unit,
  onDismiss: () -> Unit,
) {
  var renaming by remember { mutableStateOf<PairedDesktop?>(null) }
  var renameText by remember { mutableStateOf("") }
  var forgetting by remember { mutableStateOf<PairedDesktop?>(null) }
  val screenHeightDp = LocalConfiguration.current.screenHeightDp.dp

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false),
    containerColor = MaterialTheme.colorScheme.surface,
    contentColor = MaterialTheme.colorScheme.onSurface,
    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
    dragHandle = {
      ProvideMargentLocale {
        BottomSheetDefaults.DragHandle(
          color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f),
        )
      }
    },
  ) {
    ProvideMargentLocale {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .heightIn(max = screenHeightDp * 0.85f)
        .navigationBarsPadding()
        .padding(bottom = 16.dp),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 20.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = stringResource(R.string.desktops_title),
          style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        )
        TextButton(onClick = onDismiss) {
          Text(
            text = stringResource(R.string.action_done),
            fontWeight = FontWeight.SemiBold,
          )
        }
      }

      LazyColumn(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f, fill = false),
      ) {
        items(desktops, key = { it.pin }) { desktop ->
          val isCurrent = desktop.pin == activePin
          var menuExpanded by remember { mutableStateOf(false) }

          ListItem(
            colors = ListItemDefaults.colors(containerColor = Color.Transparent),
            modifier = Modifier.clickable { onSelect(desktop) },
            leadingContent = {
              Icon(
                imageVector = Icons.Outlined.Computer,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
              )
            },
            headlineContent = {
              Text(
                text = desktop.name,
                fontWeight = if (isCurrent) FontWeight.SemiBold else FontWeight.Normal,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
              )
            },
            supportingContent = {
              Text(
                text = stringResource(if (isCurrent) connectionStatus else R.string.desktops_paired),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            },
            trailingContent = {
              Row(verticalAlignment = Alignment.CenterVertically) {
                if (isCurrent) {
                  Icon(
                    imageVector = Icons.Outlined.Check,
                    contentDescription = stringResource(R.string.desktops_current),
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(20.dp),
                  )
                }
                Box {
                  IconButton(onClick = { menuExpanded = true }) {
                    Icon(
                      imageVector = Icons.Outlined.MoreVert,
                      contentDescription = stringResource(R.string.desktops_more_actions),
                    )
                  }
                  DropdownMenu(
                    expanded = menuExpanded,
                    onDismissRequest = { menuExpanded = false },
                    containerColor = MaterialTheme.colorScheme.surface,
                  ) {
                    ProvideMargentLocale {
                    DropdownMenuItem(text = { Text(desktop.endpoint) }, enabled = false, onClick = {})
                    DropdownMenuItem(
                      text = { Text(stringResource(R.string.desktops_rename)) },
                      leadingIcon = { Icon(Icons.Outlined.Edit, contentDescription = null) },
                      onClick = {
                        menuExpanded = false
                        renameText = desktop.name
                        renaming = desktop
                      },
                    )
                    DropdownMenuItem(
                      text = {
                        Text(
                          text = stringResource(R.string.desktops_forget),
                          color = MaterialTheme.colorScheme.error,
                        )
                      },
                      leadingIcon = {
                        Icon(
                          Icons.Outlined.Delete,
                          contentDescription = null,
                          tint = MaterialTheme.colorScheme.error,
                        )
                      },
                      onClick = {
                        menuExpanded = false
                        forgetting = desktop
                      },
                    )
                    }
                  }
                }
              }
            },
          )
        }

        item {
          HorizontalDivider(
            modifier = Modifier.padding(vertical = 4.dp),
            color = MaterialTheme.colorScheme.outlineVariant,
          )
          ListItem(
            colors = ListItemDefaults.colors(containerColor = Color.Transparent),
            modifier = Modifier.clickable(enabled = !pairing) { onPair() },
            leadingContent = {
              Icon(
                imageVector = Icons.Outlined.QrCodeScanner,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
              )
            },
            headlineContent = {
              Text(
                text = stringResource(R.string.desktops_pair),
                color = MaterialTheme.colorScheme.primary,
                fontWeight = FontWeight.Medium,
              )
            },
          )
          Spacer(modifier = Modifier.height(6.dp))
          Text(
            text = stringResource(R.string.desktops_footer),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
          )
        }
      }
    }
    }
  }

  renaming?.let { desktop ->
    MargentAlertDialog(
      onDismissRequest = { renaming = null },
      title = { Text(stringResource(R.string.desktops_rename_title)) },
      text = {
        OutlinedTextField(
          value = renameText,
          onValueChange = { renameText = it },
          singleLine = true,
          placeholder = { Text(stringResource(R.string.desktops_rename_placeholder)) },
          modifier = Modifier.fillMaxWidth(),
        )
      },
      confirmButton = {
        TextButton(
          onClick = {
            onRename(desktop, renameText)
            renaming = null
          },
        ) {
          Text(stringResource(R.string.action_save))
        }
      },
      dismissButton = {
        TextButton(onClick = { renaming = null }) {
          Text(stringResource(R.string.action_cancel))
        }
      },
    )
  }

  forgetting?.let { desktop ->
    MargentAlertDialog(
      onDismissRequest = { forgetting = null },
      title = { Text(stringResource(R.string.desktops_forget_title)) },
      text = { Text(stringResource(R.string.desktops_forget_body, desktop.name)) },
      confirmButton = {
        TextButton(
          onClick = {
            onForget(desktop)
            forgetting = null
          },
        ) {
          Text(
            text = stringResource(R.string.desktops_forget),
            color = MaterialTheme.colorScheme.error,
          )
        }
      },
      dismissButton = {
        TextButton(onClick = { forgetting = null }) {
          Text(stringResource(R.string.action_cancel))
        }
      },
    )
  }
}
