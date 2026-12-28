package org.coasys.id.dev

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * NativeKeyWrap on Android. One AES-256-GCM key per slot, in the Android Keystore.
 * The key is not exportable. StrongBox is used when the device has it.
 * Phase 1 does not ask for a biometric or a device credential.
 * Phase 2 sets setUserAuthenticationRequired(true) and runs a BiometricPrompt before Cipher.init.
 * The stash is the sealed blob only, in noBackupFilesDir.
 */
@CapacitorPlugin(name = "NativeKeyWrap")
class NativeKeyWrapPlugin : Plugin() {
    /** False until `load` has seen an origin-restricted bridge. Every call fails closed before that. */
    private var originRestricted = false

    override fun load() {
        val major = try {
            webViewMajor(WebViewCompat.getCurrentWebViewPackage(context)?.versionName)
        } catch (_: Exception) {
            0
        }
        val legacy = try {
            bridge.config.isUsingLegacyBridge
        } catch (_: Exception) {
            true
        }
        val feature = try {
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
        } catch (_: Exception) {
            false
        }
        originRestricted = bridgeIsOriginRestricted(feature, legacy, major)
    }

    /** Rejects the call when a frame outside the app origin could reach this plugin. */
    private fun refuse(call: PluginCall): Boolean {
        if (originRestricted) return false
        call.reject(BRIDGE_REFUSAL)
        return true
    }

    /** Class name only. A message can carry caller bytes, so it stays out of the log. */
    @PluginMethod
    fun available(call: PluginCall) {
        if (refuse(call)) return
        val result = JSObject()
        result.put("kind", "keystore")
        call.resolve(result)
    }

    @PluginMethod
    fun seal(call: PluginCall) {
        if (refuse(call)) return
        val slot = call.getString("slot")
        val plain = call.getString("plain")
        if (slot.isNullOrEmpty() || plain == null) {
            call.reject("seal failed")
            return
        }
        val raw = try {
            Base64.decode(plain, Base64.DEFAULT)
        } catch (_: Exception) {
            call.reject("seal failed")
            return
        }
        try {
            // A StrongBox key that this call made and the cipher cannot use is dropped once.
            // A key that was already in the slot is left in place.
            val bytes = SealRetry(AndroidSlots()).seal(slot, raw, strongBox = true)
            call.resolve(sealed(bytes.iv, bytes.data))
        } catch (error: Exception) {
            Log.w(TAG, "seal ${error.javaClass.name}")
            call.reject("seal failed")
        } finally {
            raw.fill(0)
        }
    }

    @PluginMethod
    fun open(call: PluginCall) {
        if (refuse(call)) return
        val slot = call.getString("slot")
        val ivText = call.getString("iv")
        val dataText = call.getString("data")
        if (slot.isNullOrEmpty() || ivText.isNullOrEmpty() || dataText.isNullOrEmpty()) {
            call.reject("open failed")
            return
        }
        try {
            val key = keyFor(slot)
            val iv = Base64.decode(ivText, Base64.DEFAULT)
            val data = Base64.decode(dataText, Base64.DEFAULT)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            val plain = cipher.doFinal(data)
            val result = JSObject()
            result.put("plain", Base64.encodeToString(plain, Base64.NO_WRAP))
            plain.fill(0)
            call.resolve(result)
        } catch (_: Exception) {
            call.reject("open failed")
        }
    }

    @PluginMethod
    fun forget(call: PluginCall) {
        if (refuse(call)) return
        val slot = call.getString("slot")
        if (slot.isNullOrEmpty()) {
            call.reject("forget failed")
            return
        }
        try {
            val store = keyStore()
            val name = alias(slot)
            if (store.containsAlias(name)) store.deleteEntry(name)
            fileFor(slot).delete()
            call.resolve()
        } catch (_: Exception) {
            call.reject("forget failed")
        }
    }

    @PluginMethod
    fun stash(call: PluginCall) {
        if (refuse(call)) return
        val slot = call.getString("slot")
        val ivText = call.getString("iv")
        val dataText = call.getString("data")
        if (slot.isNullOrEmpty() || ivText.isNullOrEmpty() || dataText.isNullOrEmpty()) {
            call.reject("stash failed")
            return
        }
        try {
            val iv = Base64.decode(ivText, Base64.DEFAULT)
            val data = Base64.decode(dataText, Base64.DEFAULT)
            if (iv.size != 12) {
                call.reject("stash failed")
                return
            }
            val body = ByteArray(4 + iv.size + 4 + data.size)
            body[0] = 'C'.code.toByte()
            body[1] = 'W'.code.toByte()
            body[2] = 'S'.code.toByte()
            body[3] = '1'.code.toByte()
            System.arraycopy(iv, 0, body, 4, iv.size)
            val length = data.size
            body[16] = (length shr 24).toByte()
            body[17] = (length shr 16).toByte()
            body[18] = (length shr 8).toByte()
            body[19] = length.toByte()
            System.arraycopy(data, 0, body, 20, data.size)
            val file = fileFor(slot)
            file.parentFile?.mkdirs()
            file.writeBytes(body)
            call.resolve()
        } catch (_: Exception) {
            call.reject("stash failed")
        }
    }

    @PluginMethod
    fun unstash(call: PluginCall) {
        if (refuse(call)) return
        val slot = call.getString("slot")
        if (slot.isNullOrEmpty()) {
            call.reject("unstash failed")
            return
        }
        try {
            val file = fileFor(slot)
            if (!file.isFile) {
                call.resolve(JSObject())
                return
            }
            val body = file.readBytes()
            if (
                body.size < 20 ||
                body[0] != 'C'.code.toByte() ||
                body[1] != 'W'.code.toByte() ||
                body[2] != 'S'.code.toByte() ||
                body[3] != '1'.code.toByte()
            ) {
                call.resolve(JSObject())
                return
            }
            val iv = body.copyOfRange(4, 16)
            val length = ((body[16].toInt() and 0xff) shl 24) or
                ((body[17].toInt() and 0xff) shl 16) or
                ((body[18].toInt() and 0xff) shl 8) or
                (body[19].toInt() and 0xff)
            if (length < 0 || body.size != 20 + length) {
                call.resolve(JSObject())
                return
            }
            call.resolve(sealed(iv, body.copyOfRange(20, body.size)))
        } catch (_: Exception) {
            call.reject("unstash failed")
        }
    }

    private fun sealed(iv: ByteArray, data: ByteArray): JSObject {
        val result = JSObject()
        result.put("iv", Base64.encodeToString(iv, Base64.NO_WRAP))
        result.put("data", Base64.encodeToString(data, Base64.NO_WRAP))
        return result
    }

    /**
     * The keystore behind [SealRetry]. `create` is true only when this call made the key.
     * A StrongBox failure deletes that new alias and makes the key again without StrongBox.
     */
    private inner class AndroidSlots : SlotKeys {
        override fun exists(slot: String): Boolean = keyStore().containsAlias(alias(slot))

        override fun create(slot: String, strongBox: Boolean): Boolean {
            if (exists(slot)) return false
            val name = alias(slot)
            if (!strongBox || Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
                generate(name, strongBox = false)
                return true
            }
            return try {
                generate(name, strongBox = true)
                true
            } catch (error: Exception) {
                Log.w(TAG, "strongbox ${error.javaClass.name}")
                val store = keyStore()
                if (store.containsAlias(name)) store.deleteEntry(name)
                generate(name, strongBox = false)
                true
            }
        }

        override fun encrypt(slot: String, plain: ByteArray): SealedBytes {
            val key = keyStore().getKey(alias(slot), null) as SecretKey
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            // The Keystore makes the IV when encryption is randomized. Passing one is rejected.
            cipher.init(Cipher.ENCRYPT_MODE, key)
            return SealedBytes(cipher.iv, cipher.doFinal(plain))
        }

        override fun delete(slot: String) {
            val store = keyStore()
            val name = alias(slot)
            if (store.containsAlias(name)) store.deleteEntry(name)
        }
    }

    private fun keyFor(slot: String): SecretKey {
        val existing = keyStore().getKey(alias(slot), null) as? SecretKey
        if (existing != null) return existing
        throw IllegalStateException("no key")
    }

    private fun generate(alias: String, strongBox: Boolean): SecretKey {
        val builder = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
        // The key works only while the phone is unlocked. Android 15 and newer only: before that, removing the lock
        // screen deleted such keys (see `unlockedDeviceRequired`). There is no biometric prompt.
        if (unlockedDeviceRequired(Build.VERSION.SDK_INT)) builder.setUnlockedDeviceRequired(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && strongBox) builder.setIsStrongBoxBacked(true)
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(builder.build())
        return generator.generateKey()
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    companion object {
        private const val TAG = "NativeKeyWrap"
    }

    private fun alias(slot: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(slot.toByteArray(Charsets.UTF_8))
        val hex = digest.joinToString("") { "%02x".format(it) }
        return "coasys-wrap-$hex"
    }

    private fun fileFor(slot: String): File = File(context.noBackupFilesDir, alias(slot) + ".seal")
}
