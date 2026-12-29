package org.coasys.id.dev

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KeyFlagTest {
    @Test
    fun theUnlockedDeviceFlagIsOnlyForAndroid15AndNewer() {
        // Android 12 to 14 delete such keys when the lock screen is removed (the 12 words would be the only copy).
        assertFalse(unlockedDeviceRequired(26))
        assertFalse(unlockedDeviceRequired(28))
        assertFalse(unlockedDeviceRequired(31))
        assertFalse(unlockedDeviceRequired(34))
        assertTrue(unlockedDeviceRequired(35))
        assertTrue(unlockedDeviceRequired(36))
    }
}
