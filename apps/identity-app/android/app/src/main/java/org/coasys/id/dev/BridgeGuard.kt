package org.coasys.id.dev

/** Chromium release that added WebCrypto Ed25519. The bridge is refused below this. */
const val MIN_BRIDGE_WEBVIEW = 137

const val BRIDGE_REFUSAL = "the bridge is not origin-restricted"

/**
 * True when Capacitor can limit the bridge to the app origin.
 * The listener exists, the legacy JavaScript interface is off, and the WebView is new enough.
 */
fun bridgeIsOriginRestricted(featureSupported: Boolean, legacy: Boolean, webViewMajor: Int): Boolean =
    featureSupported && !legacy && webViewMajor >= MIN_BRIDGE_WEBVIEW

/** The first number in a WebView `versionName`, or 0 when there is none. */
fun webViewMajor(versionName: String?): Int {
    if (versionName.isNullOrBlank()) return 0
    val head = versionName.takeWhile { it.isDigit() }
    return head.toIntOrNull() ?: 0
}

/**
 * Whether a key may be made with `setUnlockedDeviceRequired(true)`. Only from Android 15 (API 35): Android 12 to 14
 * delete all such keys when the secure lock screen is removed (documented bug), and here the key is the only copy next
 * to the 12 words. Below 35 the key works while the phone is locked.
 */
fun unlockedDeviceRequired(sdk: Int): Boolean = sdk >= 35
