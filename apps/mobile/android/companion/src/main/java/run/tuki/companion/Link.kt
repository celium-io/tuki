package run.tuki.companion

import android.content.Context
import org.json.JSONObject

const val REQUEST = "/tuki/request"
const val VIEW = "/tuki/view"
const val COUNTS = "/tuki/counts"
const val TTL = 60_000L
const val MAX_BYTES = 60 * 1024

// Run on the phone's main queue. A callback from a destroyed WebView can
// already be queued when the user enables a new pairing.
class RelaySlot<T : Any> {
    var current: T? = null

    fun callback(owner: T, action: () -> Unit) = Runnable {
        if (current === owner) action()
    }
}

// The only data a widget, tile or complication can retain.
data class Counts(val updatedAt: Long, val running: Int, val waiting: Int, val completed: Int) {
    init {
        require(updatedAt > 0 && minOf(running, waiting, completed) >= 0)
    }

    fun fresh(now: Long) = now - updatedAt in 0 until TTL

    fun encode() = JSONObject()
        .put("updatedAt", updatedAt)
        .put("running", running)
        .put("waiting", waiting)
        .put("completed", completed)
        .toString()

    companion object {
        fun from(data: JSONObject) = Counts(
            data.getLong("updatedAt"), data.getInt("running"),
            data.getInt("waiting"), data.getInt("completed")
        )

        fun load(context: Context): Counts? {
            val value = context.getSharedPreferences("status", 0).getString("counts", null) ?: return null
            return runCatching { JSONObject(value).takeUnless { it.optBoolean("cleared") }?.let(::from) }.getOrNull()
                ?.takeIf { it.fresh(System.currentTimeMillis()) }
        }

        fun clear(now: Long) = JSONObject().put("updatedAt", now).put("cleared", true).toString()

        fun store(context: Context, counts: Counts?): ByteArray {
            val value = counts?.encode() ?: clear(System.currentTimeMillis())
            context.getSharedPreferences("status", 0).edit().putString("counts", value).apply()
            return value.encodeToByteArray()
        }

        // Keep the clear itself as the ordering marker. An in-flight status
        // from before Disable must not restore the tile, even after a restart.
        fun newer(previous: String?, bytes: ByteArray, now: Long): String? = runCatching {
            require(bytes.size in 1..256)
            val next = JSONObject(bytes.decodeToString(throwOnInvalidSequence = true))
            val time = next.getLong("updatedAt")
            val last = previous?.let { JSONObject(it).getLong("updatedAt") } ?: 0
            val cleared = next.optBoolean("cleared")
            require(time > 0 && (time > last || (time == last && cleared)))
            if (cleared) clear(time)
            else from(next).takeIf { it.fresh(now) }?.encode()
        }.getOrNull()

        fun receive(context: Context, bytes: ByteArray): Boolean {
            val saved = context.getSharedPreferences("status", 0)
            val value = newer(saved.getString("counts", null), bytes, System.currentTimeMillis()) ?: return false
            saved.edit().putString("counts", value).apply()
            return true
        }
    }
}
