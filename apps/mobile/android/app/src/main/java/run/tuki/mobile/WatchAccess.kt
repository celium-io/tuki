package run.tuki.mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// A copy of the pairing that the watch can use while the phone is locked. It exists
// only while watch access is on. The key stays in the Android Keystore.
object WatchAccess {
    private const val KEY = "tuki.watch"
    private const val HANDOFF = 10 * 60_000L

    private fun saved(context: Context) = context.getSharedPreferences("watch", 0)
    private fun keys() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun key() = keys().getKey(KEY, null) as? SecretKey
        ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()

    private fun cipher() = Cipher.getInstance("AES/GCM/NoPadding")

    fun save(context: Context, pairing: String) {
        val cipher = cipher().apply { init(Cipher.ENCRYPT_MODE, key()) }
        val data = cipher.iv + cipher.doFinal(pairing.encodeToByteArray())
        check(saved(context).edit().putString("pairing", Base64.encodeToString(data, Base64.NO_WRAP)).commit())
    }

    fun load(context: Context): String? = runCatching {
        val data = Base64.decode(saved(context).getString("pairing", null) ?: return null, Base64.NO_WRAP)
        val cipher = cipher().apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data, 0, 12)) }
        cipher.doFinal(data, 12, data.size - 12).decodeToString()
    }.getOrNull()

    fun clear(context: Context) {
        saved(context).edit().clear().commit()
        runCatching { keys().deleteEntry(KEY) }
    }

    // The phone can be locked when the watch asks for a conversation. Open it the next
    // time Tuki is unlocked, unless that is much later.
    fun handOff(context: Context, thread: String) = saved(context).edit()
        .putString("thread", thread).putLong("at", System.currentTimeMillis()).apply()

    fun takeThread(context: Context): String? {
        val thread = saved(context).getString("thread", null) ?: return null
        val recent = System.currentTimeMillis() - saved(context).getLong("at", 0) in 0..HANDOFF
        saved(context).edit().remove("thread").remove("at").apply()
        return thread.takeIf { recent }
    }
}
