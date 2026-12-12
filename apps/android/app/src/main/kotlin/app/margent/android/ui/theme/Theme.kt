package app.margent.android.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import app.margent.android.ui.ColorPreset
import app.margent.android.ui.PaperTheme
import app.margent.android.ui.margentChromeColorScheme

@Composable
fun MargentTheme(
  darkTheme: Boolean = isSystemInDarkTheme(),
  paperTheme: PaperTheme = if (darkTheme) PaperTheme.Dark else PaperTheme.Light,
  accentColor: androidx.compose.ui.graphics.Color = ColorPreset.Teal.color(paperTheme),
  content: @Composable () -> Unit,
) {
  val colorScheme = margentChromeColorScheme(
    theme = paperTheme,
    accent = accentColor,
  )

  MaterialTheme(
    colorScheme = colorScheme,
    typography = Typography,
    content = content,
  )
}
