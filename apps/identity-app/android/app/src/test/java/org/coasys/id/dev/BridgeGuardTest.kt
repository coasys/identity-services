package org.coasys.id.dev

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BridgeGuardTest {
    @Test
    fun allowsTheBridgeOnlyWhenTheListenerIsThereLegacyIsOffAndTheWebViewIs137() {
        assertTrue(bridgeIsOriginRestricted(featureSupported = true, legacy = false, webViewMajor = 137))
        assertTrue(bridgeIsOriginRestricted(featureSupported = true, legacy = false, webViewMajor = 140))
        assertFalse(bridgeIsOriginRestricted(featureSupported = true, legacy = false, webViewMajor = 136))
        assertFalse(bridgeIsOriginRestricted(featureSupported = true, legacy = false, webViewMajor = 124))
        assertFalse(bridgeIsOriginRestricted(featureSupported = true, legacy = true, webViewMajor = 140))
        assertFalse(bridgeIsOriginRestricted(featureSupported = false, legacy = false, webViewMajor = 140))
        assertFalse(bridgeIsOriginRestricted(featureSupported = false, legacy = true, webViewMajor = 100))
    }
}
