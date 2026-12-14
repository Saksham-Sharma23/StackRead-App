import { Alert, Linking } from 'react-native'

/**
 * Offers an external link from a document to the user — never opens it unasked.
 *
 * The viewer intercepts every link tap ([AUDIT4 B6](../../docs/history/AUDIT4.md)). Before
 * that, an external link failed the WebView's origin whitelist and
 * `react-native-webview` passed it straight to the OS, so a document could
 * launch the browser, the dialler or the store with a URL of its choosing.
 *
 * Only `http(s)` is offered. A document has no legitimate reason to start a
 * call or an app install, and `intent:`-style schemes are exactly what a
 * hostile file would use. The URL is shown before anything opens, truncated so
 * a long one cannot push the buttons off screen.
 *
 * Shared by both renderers that show documents with links. PDFs had no
 * handler at all, and react-native-pdf's default does nothing, so a reference
 * or DOI in a paper could not be followed ([AUDIT5 A8](../../AUDIT5.md)).
 */
export function offerExternalLink(href: string): void {
  const url = href.trim().slice(0, 2048)
  if (!/^https?:\/\//i.test(url)) {
    Alert.alert('Link not opened', 'StackRead only opens web links from documents.')
    return
  }
  const shown = url.length > 200 ? `${url.slice(0, 200)}…` : url
  Alert.alert('Open this link in your browser?', shown, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Open', onPress: () => void Linking.openURL(url).catch(() => {}) },
  ])
}
