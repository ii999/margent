package app.margent.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.SystemUpdate
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material.icons.outlined.WifiOff
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.margent.android.R
import app.margent.android.protocol.UpdateTarget
import app.margent.android.reader.ReaderSession

@Composable
fun ConnectionStateOverlay(
  desktopName: String,
  displayHost: String,
  phase: ReaderSession.Phase,
  localNetworkDenied: Boolean,
  onRetry: () -> Unit,
  onOpenSettings: () -> Unit,
  onShowComputers: () -> Unit,
) {
  if (phase == ReaderSession.Phase.Live) return

  val safeInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout)

  Surface(
    modifier = Modifier.fillMaxSize(),
    color = MaterialTheme.colorScheme.background,
  ) {
    Column(
      modifier = Modifier
        .fillMaxSize()
        .windowInsetsPadding(safeInsets),
    ) {
      // Dedicated top action bar so "Computers" never overlaps centered status content in landscape
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.End,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        OutlinedButton(
          onClick = onShowComputers,
          shape = CircleShape,
          modifier = Modifier.defaultMinSize(minHeight = 48.dp),
        ) {
          Icon(
            imageVector = Icons.Outlined.Computer,
            contentDescription = null,
            modifier = Modifier.size(18.dp),
          )
          Spacer(modifier = Modifier.width(8.dp))
          Text(
            text = stringResource(R.string.desktops_title),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }

      BoxWithConstraints(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f),
      ) {
        val minBodyHeight = maxHeight
        Box(
          modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .heightIn(min = minBodyHeight)
            .padding(horizontal = 28.dp, vertical = 16.dp),
          contentAlignment = Alignment.Center,
        ) {
          when (phase) {
            ReaderSession.Phase.Checking, ReaderSession.Phase.Loading -> {
              Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(16.dp),
                modifier = Modifier.widthIn(max = 340.dp),
              ) {
                CircularProgressIndicator()
                Text(
                  text = stringResource(R.string.reader_connecting, desktopName),
                  style = MaterialTheme.typography.bodyLarge,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  textAlign = TextAlign.Center,
                )
              }
            }
            ReaderSession.Phase.Unreachable -> {
              StatusMessage(
                icon = Icons.Outlined.WifiOff,
                title = stringResource(R.string.reader_unreachable_title, desktopName),
                body = stringResource(
                  if (localNetworkDenied) R.string.network_denied else R.string.reader_unreachable_body,
                ),
                primaryLabel = if (localNetworkDenied) {
                  stringResource(R.string.action_open_settings)
                } else {
                  stringResource(R.string.action_retry)
                },
                onPrimary = if (localNetworkDenied) onOpenSettings else onRetry,
                secondaryLabel = if (localNetworkDenied) stringResource(R.string.action_retry) else null,
                onSecondary = if (localNetworkDenied) onRetry else null,
              )
            }
            is ReaderSession.Phase.Incompatible -> {
              StatusMessage(
                icon = Icons.Outlined.SystemUpdate,
                title = stringResource(R.string.update_title),
                body = updateTargetMessage(phase.target),
                primaryLabel = stringResource(R.string.update_check),
                onPrimary = onRetry,
              )
            }
            ReaderSession.Phase.IdentityChanged -> {
              StatusMessage(
                icon = Icons.Outlined.Lock,
                title = stringResource(R.string.reader_identity_title),
                body = stringResource(R.string.reader_identity_body, displayHost),
                primaryLabel = stringResource(R.string.action_retry),
                onPrimary = onRetry,
              )
            }
            ReaderSession.Phase.Failed -> {
              StatusMessage(
                icon = Icons.Outlined.WarningAmber,
                title = stringResource(R.string.reader_failed_title),
                body = stringResource(R.string.reader_failed_body),
                primaryLabel = stringResource(R.string.action_retry),
                onPrimary = onRetry,
              )
            }
            ReaderSession.Phase.Live -> Unit
          }
        }
      }
    }
  }
}

@Composable
private fun StatusMessage(
  modifier: Modifier = Modifier,
  icon: ImageVector,
  title: String,
  body: String,
  primaryLabel: String? = null,
  onPrimary: (() -> Unit)? = null,
  secondaryLabel: String? = null,
  onSecondary: (() -> Unit)? = null,
) {
  Column(
    modifier = modifier.widthIn(max = 360.dp).semantics { liveRegion = LiveRegionMode.Polite },
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primaryContainer) {
      Icon(
        imageVector = icon,
        contentDescription = null,
        modifier = Modifier.padding(18.dp).size(32.dp),
        tint = MaterialTheme.colorScheme.primary,
      )
    }
    Text(
      text = title,
      style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
      textAlign = TextAlign.Center,
    )
    Text(
      text = body,
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
    )
    Spacer(modifier = Modifier.height(4.dp))
    if (primaryLabel != null && onPrimary != null) {
      Button(
        onClick = onPrimary,
        shape = CircleShape,
        modifier = Modifier.defaultMinSize(minWidth = 148.dp, minHeight = 48.dp),
      ) {
        Text(primaryLabel)
      }
    }
    if (secondaryLabel != null && onSecondary != null) {
      OutlinedButton(
        onClick = onSecondary,
        shape = CircleShape,
        modifier = Modifier.defaultMinSize(minWidth = 148.dp, minHeight = 48.dp),
      ) {
        Text(secondaryLabel)
      }
    }
  }
}

@Composable
fun updateTargetMessage(target: UpdateTarget): String = when (target) {
  UpdateTarget.PHONE -> stringResource(R.string.update_phone)
  UpdateTarget.DESKTOP -> stringResource(R.string.update_desktop)
  UpdateTarget.BOTH -> stringResource(R.string.update_both)
}
