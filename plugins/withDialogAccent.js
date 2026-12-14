/**
 * The accent Android's own dialogs and text fields draw with.
 *
 * Every `Alert.alert` in the app is an AppCompat AlertDialog, and its buttons
 * take `colorAccent` from the activity theme. The generated theme sets none,
 * so they fell back to AppCompat's teal (#009688) — the one colour on screen
 * that belonged to no look. The same attribute colours a text field's cursor
 * and selection handles.
 *
 * Folio's accent, light and dark (looks/palettes.ts FOLIO_PALETTES), because
 * Folio is the default look; the dialogs follow the phone's own light/dark,
 * as AppCompat DayNight does. A plugin rather than a hand edit because
 * android/ is generated: `prebuild` would throw an edit away (CLAUDE.md §6).
 * Takes effect on the next native build.
 */
const { AndroidConfig, withAndroidColors, withAndroidColorsNight, withAndroidStyles } = require('expo/config-plugins')

const LIGHT = '#2D5BFF'
const DARK = '#7B96FF'

const color = (value) => ({ name: 'colorAccent', value })

module.exports = function withDialogAccent(config) {
  config = withAndroidColors(config, (c) => {
    c.modResults = AndroidConfig.Colors.assignColorValue(c.modResults, color(LIGHT))
    return c
  })
  config = withAndroidColorsNight(config, (c) => {
    c.modResults = AndroidConfig.Colors.assignColorValue(c.modResults, color(DARK))
    return c
  })
  config = withAndroidStyles(config, (c) => {
    c.modResults = AndroidConfig.Styles.assignStylesValue(c.modResults, {
      add: true,
      parent: AndroidConfig.Styles.getAppThemeGroup(),
      name: 'colorAccent',
      value: '@color/colorAccent',
    })
    return c
  })
  return config
}

module.exports.LIGHT = LIGHT
module.exports.DARK = DARK
