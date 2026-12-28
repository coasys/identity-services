package org.coasys.id.dev

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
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
    /** Class name only. A message can carry caller bytes, so it stays out of the log. */
    @PluginMethod
    fun available(call: PluginCall) {
        val result = JSObject()
        result.put("kind", "keystore")
        call.resolve(result)
    }

    @PluginMethod
    fun seal(call: PluginCall) {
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
            // A StrongBox key that the cipher cannot use is dropped. The next key is not StrongBox.
            try {
                call.resolve(encrypt(slot, raw, allowStrongBox = true))
            } catch (error: Exception) {
                Log.w(TAG, "seal-retry ${error.javaClass.name}")
                val store = keyStore()
                val name = alias(slot)
                if (store.containsAlias(name)) store.deleteEntry(name)
                call.resolve(encrypt(slot, raw, allowStrongBox = false))
            }
        } catch (error: Exception) {
            Log.w(TAG, "seal ${error.javaClass.name}")
            call.reject("seal failed")
        } finally {
            raw.fill(0)
        }
    }

    @PluginMethod
    fun open(call: PluginCall) {
        val slot = call.getString("slot")
        val ivText = call.getString("iv")
        val dataText = call.getString("data")
        if (slot.isNullOrEmpty() || ivText.isNullOrEmpty() || dataText.isNullOrEmpty()) {
            call.reject("open failed")
            return
        }
        try {
            val key = keyFor(slot, create = false)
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

    private fun encrypt(slot: String, raw: ByteArray, allowStrongBox: Boolean): JSObject {
        val key = keyFor(slot, create = true, allowStrongBox = allowStrongBox)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        // The Keystore makes the IV when encryption is randomized. Passing one is rejected.
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv
        return sealed(iv, cipher.doFinal(raw))
    }

    private fun keyFor(slot: String, create: Boolean, allowStrongBox: Boolean = true): SecretKey {
        val name = alias(slot)
        val store = keyStore()
        val existing = store.getKey(name, null) as? SecretKey
        if (existing != null) return existing
        if (!create) throw IllegalStateException("no key")
        if (!allowStrongBox || Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return generate(name, strongBox = false)
        return try {
            generate(name, strongBox = true)
        } catch (error: Exception) {
            Log.w(TAG, "strongbox ${error.javaClass.name}")
            if (store.containsAlias(name)) store.deleteEntry(name)
            generate(name, strongBox = false)
        }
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
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && strongBox) {
            builder.setIsStrongBoxBacked(true)
        }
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
