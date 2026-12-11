package com.example.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable

private val TacticalDarkColorScheme =
  darkColorScheme(
    primary = CtBlue,
    onPrimary = ObsidianBg,
    secondary = TOrange,
    onSecondary = ObsidianBg,
    tertiary = TacticalGold,
    background = ObsidianBg,
    onBackground = SlateText,
    surface = ObsidianSurface,
    onSurface = SlateText,
    surfaceVariant = ObsidianSurfaceHigh,
    onSurfaceVariant = MutedSlate,
  )

@Composable
fun MyApplicationTheme(
  content: @Composable () -> Unit,
) {
  MaterialTheme(
    colorScheme = TacticalDarkColorScheme,
    typography = Typography,
    content = content,
  )
}
