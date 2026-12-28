package org.coasys.id.dev

/** One sealed blob. The IV is the 12 bytes the cipher chose. */
data class SealedBytes(val iv: ByteArray, val data: ByteArray)

/**
 * The keystore calls `seal` needs, so a JVM test can stand in for AndroidKeyStore.
 * `create` returns true only when this call made the key.
 */
interface SlotKeys {
    fun exists(slot: String): Boolean
    fun create(slot: String, strongBox: Boolean): Boolean
    fun encrypt(slot: String, plain: ByteArray): SealedBytes
    fun delete(slot: String)
}

/**
 * True when a failed encrypt may delete the slot.
 * The red test shows the current choice: it deletes even a key this call did not make.
 */
fun shouldDiscardKey(createdByThisCall: Boolean): Boolean = true

/**
 * Encrypts with the slot's key. A StrongBox key the cipher cannot use is deleted and tried once
 * without StrongBox, and only when this call created that key.
 */
class SealRetry(private val keys: SlotKeys) {
    fun seal(slot: String, plain: ByteArray, strongBox: Boolean = true): SealedBytes {
        val created = if (keys.exists(slot)) false else keys.create(slot, strongBox)
        try {
            return keys.encrypt(slot, plain)
        } catch (error: Exception) {
            if (!shouldDiscardKey(created)) throw error
            keys.delete(slot)
            if (!strongBox) throw error
            return seal(slot, plain, strongBox = false)
        }
    }
}
