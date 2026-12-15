package app.margent.android.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.margent.android.R
import app.margent.android.reader.ReaderSession
import app.margent.android.ui.theme.MargentTheme
import kotlinx.coroutines.flow.MutableStateFlow

private val EmptySessionState = MutableStateFlow(ReaderSession.UiState())

@Composable
fun MargentRoot(
  viewModel: AppViewModel,
  onOpenSettings: () -> Unit,
) {
  val ui by viewModel.uiState.collectAsStateWithLifecycle()
  val session = ui.session
  val readerState by (session?.state ?: EmptySessionState).collectAsStateWithLifecycle()
  val systemDark = isSystemInDarkTheme()
  val baseContext = LocalContext.current

  val isLive = session != null && readerState.phase == ReaderSession.Phase.Live
  val panes = currentPanes(toolsOpen = isLive && readerState.activeSheet != null)
  val dialogPane = panes.primary.takeIf { panes.separated }
  val activeLanguage = if (isLive) readerState.preferences.language else "system"
  val localizedContext = rememberLocalizedContext(activeLanguage)
  val systemAccents = remember(baseContext) { resolveSystemAccentColors(baseContext) }
  val activePaperTheme = if (isLive) {
    readerState.preferences.theme
  } else if (systemDark) {
    PaperTheme.Dark
  } else {
    PaperTheme.Light
  }
  val activeAccent = if (isLive) {
    readerState.preferences.accent.resolveColor(
      theme = activePaperTheme,
      systemLight = systemAccents?.first,
      systemDark = systemAccents?.second,
    )
  } else {
    ColorPreset.Teal.color(activePaperTheme)
  }

  ProvideMargentLocale(localizedContext) {
    MargentTheme(
      darkTheme = activePaperTheme.isDark,
      paperTheme = activePaperTheme,
      accentColor = activeAccent,
    ) {
      Box(modifier = Modifier.fillMaxSize()) {
        if (session != null) {
          ReaderScreen(
            session = session,
            panes = panes,
            onOpenSettings = onOpenSettings,
            onShowComputers = { viewModel.showComputers(true) },
          )
        } else {
          WelcomeScreen(
            panes = panes,
            pairing = ui.pairing,
            onPair = { viewModel.showScanner(true) },
            onPaste = viewModel::scanned,
          )
        }

        if (ui.showingComputers) {
          ComputersSheet(
            panes = panes,
            desktops = ui.desktops,
            activePin = ui.session?.desktop?.pin,
            connectionStatus = when {
              readerState.findingDesktop || readerState.phase == ReaderSession.Phase.Checking ||
                readerState.phase == ReaderSession.Phase.Loading -> R.string.desktops_finding
              isLive && !readerState.streamOffline -> R.string.desktops_connected
              else -> R.string.desktops_offline
            },
            pairing = ui.pairing,
            onSelect = { viewModel.switchTo(it) },
            onPair = { viewModel.showScanner(true) },
            onPaste = viewModel::scanned,
            onRename = { desktop, name -> viewModel.rename(desktop, name) },
            onForget = { viewModel.forget(it) },
            onDismiss = { viewModel.showComputers(false) },
          )
        }

        if (ui.scanning) {
          Surface(Modifier.fillMaxSize()) {
            PairingScannerScreen(
              modifier = if (dialogPane != null) Modifier.inPane(dialogPane) else Modifier,
              onScan = { viewModel.scanned(it) },
              onCancel = { viewModel.showScanner(false) },
              onOpenSettings = onOpenSettings,
            )
          }
        }

        if (ui.pairing) {
          Dialog(
            onDismissRequest = {},
            properties = DialogProperties(usePlatformDefaultWidth = dialogPane == null),
          ) {
            Surface(
              modifier = if (dialogPane != null) Modifier.padding(dialogPane) else Modifier,
              shape = RoundedCornerShape(20.dp),
              color = MaterialTheme.colorScheme.surface,
              tonalElevation = 6.dp,
              shadowElevation = 8.dp,
            ) {
              Column(
                modifier = Modifier.padding(horizontal = 28.dp, vertical = 22.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
              ) {
                CircularProgressIndicator()
                Text(
                  text = stringResource(R.string.pair_in_progress),
                  style = MaterialTheme.typography.bodyMedium,
                )
              }
            }
          }
        }
      }

      ui.pairingProblem?.let { problem ->
        val hasOpenSettings =
          problem is AppViewModel.PairingProblem.Unreachable && problem.localNetworkDenied
        val hasScanAgain =
          problem == AppViewModel.PairingProblem.Refused ||
            problem == AppViewModel.PairingProblem.InvalidCode

        MargentAlertDialog(
          pane = dialogPane,
          onDismissRequest = { viewModel.dismissPairingProblem() },
          title = { Text(stringResource(R.string.pair_problem_title)) },
          text = {
            Text(
              text = when (problem) {
                AppViewModel.PairingProblem.InvalidCode ->
                  stringResource(R.string.pair_problem_invalid)
                is AppViewModel.PairingProblem.Update -> updateTargetMessage(problem.target)
                AppViewModel.PairingProblem.Refused -> stringResource(R.string.pair_problem_refused)
                AppViewModel.PairingProblem.IdentityChanged ->
                  stringResource(R.string.pair_problem_identity)
                is AppViewModel.PairingProblem.Unreachable ->
                  stringResource(
                    if (problem.localNetworkDenied) {
                      R.string.network_denied
                    } else {
                      R.string.pair_problem_unreachable
                    },
                  )
                AppViewModel.PairingProblem.StorageFailed -> stringResource(R.string.notice_storage)
              },
            )
          },
          confirmButton = {
            when {
              hasOpenSettings -> {
                TextButton(
                  onClick = {
                    viewModel.dismissPairingProblem()
                    onOpenSettings()
                  },
                ) {
                  Text(stringResource(R.string.action_open_settings))
                }
              }
              hasScanAgain -> {
                TextButton(
                  onClick = {
                    viewModel.dismissPairingProblem()
                    viewModel.showScanner(true)
                  },
                ) {
                  Text(stringResource(R.string.pair_scan_again))
                }
              }
              else -> {
                TextButton(onClick = { viewModel.dismissPairingProblem() }) {
                  Text(stringResource(R.string.action_ok))
                }
              }
            }
          },
          dismissButton = if (hasOpenSettings || hasScanAgain) {
            {
              TextButton(onClick = { viewModel.dismissPairingProblem() }) {
                Text(stringResource(R.string.action_ok))
              }
            }
          } else {
            null
          },
        )
      }

      ui.identityChoice?.let { choice ->
        MargentAlertDialog(
          pane = dialogPane,
          onDismissRequest = { viewModel.dismissIdentityChoice() },
          title = { Text(stringResource(R.string.pair_identity_title)) },
          text = { Text(stringResource(R.string.pair_identity_body, choice.previous.name)) },
          confirmButton = {
            TextButton(onClick = { viewModel.pairWithNewIdentity(choice) }) {
              Text(stringResource(R.string.pair_identity_confirm))
            }
          },
          dismissButton = {
            TextButton(onClick = { viewModel.dismissIdentityChoice() }) {
              Text(stringResource(R.string.action_cancel))
            }
          },
        )
      }

      ui.notice?.let { notice ->
        val title = when (notice) {
          is AppViewModel.Notice.Revoked -> stringResource(R.string.notice_revoked_title)
          is AppViewModel.Notice.PositionUnconfirmed ->
            stringResource(R.string.notice_position_unconfirmed_title)
          AppViewModel.Notice.StorageFailed -> stringResource(R.string.notice_storage_title)
        }
        val body = when (notice) {
          is AppViewModel.Notice.Revoked -> stringResource(R.string.notice_revoked, notice.name)
          is AppViewModel.Notice.PositionUnconfirmed ->
            stringResource(R.string.notice_position_unconfirmed, notice.name)
          AppViewModel.Notice.StorageFailed -> stringResource(R.string.notice_storage)
        }
        MargentAlertDialog(
          pane = dialogPane,
          onDismissRequest = { viewModel.dismissNotice() },
          title = { Text(title) },
          text = { Text(body) },
          confirmButton = {
            TextButton(onClick = { viewModel.dismissNotice() }) {
              Text(stringResource(R.string.action_ok))
            }
          },
        )
      }
    }
  }
}
