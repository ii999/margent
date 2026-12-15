package app.margent.android.ui

import android.content.ClipData
import android.content.ClipboardManager
import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import app.margent.android.R
import app.margent.android.storage.PairedDesktop
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class ComputersSheetTest {
  @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

  @Test
  fun pasteRetriesWithoutOpeningScannerAndStopsWhilePairing() {
    val clipboard = checkNotNull(compose.activity.getSystemService(ClipboardManager::class.java))
    val paste = compose.onNodeWithText(compose.activity.getString(R.string.welcome_paste))
    val empty = compose.onNodeWithText(compose.activity.getString(R.string.scan_empty_clipboard))
    val pairing = mutableStateOf(false)
    val pasted = mutableListOf<String>()
    val desktop = PairedDesktop("pin", "https://192.0.2.1:48620", "Laptop", "id", "credential")
    compose.setContent {
      ComputersSheet(
        desktops = listOf(desktop),
        activePin = desktop.pin,
        connectionStatus = R.string.desktops_offline,
        pairing = pairing.value,
        onSelect = {},
        onPair = { error("Paste opened the scanner") },
        onPaste = {
          pasted.add(it)
          pairing.value = true
        },
        onRename = { _, _ -> },
        onForget = {},
        onDismiss = {},
      )
    }

    val previous = compose.runOnIdle { clipboard.primaryClip }
    try {
      compose.runOnIdle { clipboard.clearPrimaryClip() }
      paste.performScrollTo().performClick()
      empty.performScrollTo().assertIsDisplayed()
      compose.runOnIdle {
        assertEquals(0, pasted.size)
        clipboard.setPrimaryClip(ClipData.newPlainText("Margent test", "  pairing payload\n"))
      }
      paste.performScrollTo().performClick()
      empty.assertDoesNotExist()
      paste.assertIsNotEnabled()
      compose.runOnIdle { assertEquals(listOf("pairing payload"), pasted) }
    } finally {
      compose.runOnIdle {
        if (!clipboard.hasPrimaryClip() || clipboard.primaryClipDescription?.label == "Margent test") {
          if (previous == null) clipboard.clearPrimaryClip() else clipboard.setPrimaryClip(previous)
        }
      }
    }
  }
}
