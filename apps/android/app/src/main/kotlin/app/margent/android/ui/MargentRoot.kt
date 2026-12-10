package app.margent.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.margent.android.R

@Composable
fun MargentRoot(
  viewModel: AppViewModel,
  onOpenSettings: () -> Unit,
) {
  val ui by viewModel.uiState.collectAsStateWithLifecycle()

  Box(modifier = Modifier.fillMaxSize()) {
    val session = ui.session
    if (session != null) {
      ReaderScreen(
        session = session,
        onOpenSettings = onOpenSettings,
        onShowComputers = { viewModel.showComputers(true) },
      )
    } else {
      WelcomeScreen(
        pairing = ui.pairing,
        onPair = { viewModel.showScanner(true) },
      )
    }

    if (ui.showingComputers) {
      ComputersSheet(
        desktops = ui.desktops,
        activePin = ui.session?.desktop?.pin,
        pairing = ui.pairing,
        onSelect = { viewModel.switchTo(it) },
        onPair = { viewModel.showScanner(true) },
        onRename = { desktop, name -> viewModel.rename(desktop, name) },
        onForget = { viewModel.forget(it) },
        onDismiss = { viewModel.showComputers(false) },
      )
    }

    if (ui.scanning) {
      PairingScannerScreen(
        onScan = { viewModel.scanned(it) },
        onCancel = { viewModel.showScanner(false) },
        onOpenSettings = onOpenSettings,
      )
    }

    if (ui.pairing) {
      Surface(
        modifier = Modifier.align(Alignment.Center),
        shape = RoundedCornerShape(16.dp),
        tonalElevation = 6.dp,
        shadowElevation = 6.dp,
      ) {
        Column(
          modifier = Modifier.padding(24.dp),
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

  ui.pairingProblem?.let { problem ->
    AlertDialog(
      onDismissRequest = { viewModel.dismissPairingProblem() },
      title = { Text(stringResource(R.string.pair_problem_title)) },
      text = {
        Text(
          text = when (problem) {
            AppViewModel.PairingProblem.InvalidCode -> stringResource(R.string.pair_problem_invalid)
            is AppViewModel.PairingProblem.Update -> updateTargetMessage(problem.target)
            AppViewModel.PairingProblem.Refused -> stringResource(R.string.pair_problem_refused)
            AppViewModel.PairingProblem.IdentityChanged ->
              stringResource(R.string.pair_problem_identity)
            is AppViewModel.PairingProblem.Unreachable ->
              stringResource(
                if (problem.localNetworkDenied) R.string.network_denied else R.string.pair_problem_unreachable,
              )
            AppViewModel.PairingProblem.StorageFailed -> stringResource(R.string.notice_storage)
          },
        )
      },
      confirmButton = {
        when (problem) {
          is AppViewModel.PairingProblem.Unreachable -> {
            if (problem.localNetworkDenied) {
              TextButton(
                onClick = {
                  viewModel.dismissPairingProblem()
                  onOpenSettings()
                },
              ) {
                Text(stringResource(R.string.action_open_settings))
              }
            }
          }
          AppViewModel.PairingProblem.Refused,
          AppViewModel.PairingProblem.InvalidCode,
          -> {
            TextButton(
              onClick = {
                viewModel.dismissPairingProblem()
                viewModel.showScanner(true)
              },
            ) {
              Text(stringResource(R.string.pair_scan_again))
            }
          }
          else -> Unit
        }
        TextButton(onClick = { viewModel.dismissPairingProblem() }) {
          Text(stringResource(R.string.action_ok))
        }
      },
    )
  }

  ui.identityChoice?.let { choice ->
    AlertDialog(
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
    AlertDialog(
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
