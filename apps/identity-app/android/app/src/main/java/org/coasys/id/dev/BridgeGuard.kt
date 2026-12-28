package org.coasys.id.dev

/** Chromium release that added WebCrypto Ed25519. The bridge is refused below this. */
const val MIN_BRIDGE_WEBVIEW = 137

const val BRIDGE_REFUSAL = "the bridge is not origin-restricted"

/**
 * True when Capacitor's bridge is limited to the app origin.
 * The red test shows the current choice: it accepts every WebView.
 */
fun bridgeIsOriginRestricted(featureSupported: Boolean, legacy: Boolean, webViewMajor: Int): Boolean = true
