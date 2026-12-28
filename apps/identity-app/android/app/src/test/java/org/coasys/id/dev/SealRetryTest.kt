package org.coasys.id.dev

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A keystore stand-in. `failEncrypt` throws from encrypt for every key. */
class FakeSlotKeys : SlotKeys {
    private val store = HashMap<String, String>()
    var failEncrypt: Boolean = false
    var deleted: Int = 0

    fun putExisting(slot: String) {
        store[slot] = "existing"
    }

    override fun exists(slot: String): Boolean = store.containsKey(slot)

    override fun create(slot: String, strongBox: Boolean): Boolean {
        if (store.containsKey(slot)) return false
        store[slot] = if (strongBox) "strong" else "plain"
        return true
    }

    override fun encrypt(slot: String, plain: ByteArray): SealedBytes {
        if (failEncrypt) throw IllegalStateException("encrypt failed")
        return SealedBytes(byteArrayOf(9), plain.copyOf())
    }

    override fun delete(slot: String) {
        if (store.remove(slot) != null) deleted += 1
    }
}

class SealRetryTest {
    @Test
    fun discardsAKeyOnlyWhenThisCallCreatedIt() {
        assertFalse(shouldDiscardKey(false))
        assertTrue(shouldDiscardKey(true))
    }

    @Test
    fun anExistingKeySurvivesWhenEncryptThrows() {
        val keys = FakeSlotKeys()
        keys.putExisting("current")
        keys.failEncrypt = true
        val error = runCatching { SealRetry(keys).seal("current", byteArrayOf(1, 2, 3)) }.exceptionOrNull()
        assertNotNull(error)
        assertTrue(keys.exists("current"))
        assertEquals(0, keys.deleted)
    }

    @Test
    fun aKeyThisCallCreatedIsRemovedWhenEncryptThrows() {
        val keys = FakeSlotKeys()
        keys.failEncrypt = true
        val error = runCatching { SealRetry(keys).seal("fresh", byteArrayOf(4)) }.exceptionOrNull()
        assertNotNull(error)
        assertFalse(keys.exists("fresh"))
        assertTrue(keys.deleted >= 1)
    }
}
