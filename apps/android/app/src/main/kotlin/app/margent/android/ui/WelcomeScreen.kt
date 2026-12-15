package app.margent.android.ui

import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.Image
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.margent.android.R

@Composable
internal fun WelcomeScreen(
  panes: Panes,
  pairing: Boolean,
  onPair: () -> Unit,
  onPaste: (String) -> Unit,
) {
  val context = LocalContext.current
  var emptyClipboard by remember { mutableStateOf(false) }
  Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
    BoxWithConstraints(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
      val compact = maxHeight < 680.dp || panes.separated
      val intro = @Composable {
        Image(
          painter = painterResource(R.drawable.library_books),
          contentDescription = null,
          modifier = Modifier.width(if (compact) 124.dp else 176.dp),
        )
        Text(
          text = stringResource(R.string.app_name),
          style = MaterialTheme.typography.displaySmall.copy(
            fontFamily = FontFamily.Serif,
            fontWeight = FontWeight.SemiBold,
          ),
          modifier = Modifier.padding(top = 14.dp),
        )
        Text(
          text = stringResource(R.string.welcome_body),
          style = MaterialTheme.typography.bodyLarge,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          textAlign = TextAlign.Center,
          modifier = Modifier.widthIn(max = 340.dp).padding(top = 10.dp),
        )
      }
      val actions = @Composable {
        Surface(
          modifier = Modifier.fillMaxWidth().padding(vertical = if (compact) 20.dp else 32.dp),
          shape = RoundedCornerShape(20.dp),
          color = MaterialTheme.colorScheme.primary.copy(alpha = 0.065f),
        ) {
          Column(
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
          ) {
            SetupStep(
              Icons.Outlined.Computer,
              stringResource(R.string.welcome_settings_title),
              stringResource(R.string.welcome_settings),
            )
            SetupStep(
              Icons.Outlined.QrCodeScanner,
              stringResource(R.string.welcome_code_title),
              stringResource(R.string.welcome_footer),
            )
          }
        }
        Button(
          onClick = {
            emptyClipboard = false
            onPair()
          },
          enabled = !pairing,
          shape = CircleShape,
          modifier = Modifier.fillMaxWidth().defaultMinSize(minHeight = 54.dp),
        ) {
          Icon(Icons.Outlined.QrCodeScanner, null, Modifier.size(21.dp))
          Spacer(Modifier.width(10.dp))
          Text(
            text = stringResource(R.string.welcome_scan),
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
            textAlign = TextAlign.Center,
          )
        }
        TextButton(
          onClick = {
            val code = clipboardPairingCode(context)
            emptyClipboard = code == null
            if (code != null) onPaste(code)
          },
          enabled = !pairing,
          modifier = Modifier.padding(top = 6.dp),
        ) {
          Text(stringResource(R.string.welcome_paste))
        }
        if (emptyClipboard) {
          Text(
            text = stringResource(R.string.scan_empty_clipboard),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
          )
        }
      }
      val safeInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout)
      if (panes.separated) {
        val tools = checkNotNull(panes.tools)
        val first = if (panes.tabletop) panes.primary else tools
        val second = if (panes.tabletop) tools else panes.primary
        Box(Modifier.fillMaxSize().inPane(first).windowInsetsPadding(safeInsets), Alignment.Center) {
          WelcomeColumn(content = intro)
        }
        Box(Modifier.fillMaxSize().inPane(second).windowInsetsPadding(safeInsets), Alignment.Center) {
          WelcomeColumn(content = actions)
        }
      } else if (maxWidth >= 640.dp) {
        Row(
          modifier = Modifier.windowInsetsPadding(safeInsets).widthIn(max = 900.dp).fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          WelcomeColumn(Modifier.weight(1f), intro)
          WelcomeColumn(Modifier.weight(1.2f), actions)
        }
      } else {
        WelcomeColumn(Modifier.windowInsetsPadding(safeInsets)) {
          intro()
          actions()
        }
      }
    }
  }
}

@Composable
private fun WelcomeColumn(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
  Column(
    modifier = modifier
      .widthIn(max = 440.dp)
      .fillMaxWidth()
      .verticalScroll(rememberScrollState())
      .padding(horizontal = 20.dp, vertical = 16.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    content()
  }
}

@Composable
private fun SetupStep(icon: ImageVector, title: String, hint: String) {
  Row(
    verticalAlignment = Alignment.Top,
    horizontalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    Icon(icon, null, Modifier.size(22.dp), tint = MaterialTheme.colorScheme.primary)
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
      Text(
        hint,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

// Read plain text only on explicit paste. A URI on the clipboard is not a pairing code.
internal fun clipboardPairingCode(context: Context): String? {
  val clip = context.getSystemService(ClipboardManager::class.java)?.primaryClip ?: return null
  if (clip.itemCount == 0) return null
  return clip.getItemAt(0).text?.toString()?.trim()?.takeIf { it.isNotEmpty() }
}
