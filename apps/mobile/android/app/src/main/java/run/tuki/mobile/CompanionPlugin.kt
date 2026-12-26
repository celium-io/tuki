package run.tuki.mobile

import android.os.Handler
import android.os.Looper
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import run.tuki.companion.Counts
import run.tuki.companion.Speaker

@CapacitorPlugin(name = "TukiCompanion")
class CompanionPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private val speaker by lazy { Speaker(context) }
    private var resumed = false

    override fun handleOnResume() {
        resumed = true
        WatchHost.opened = { notifyListeners("open", JSObject()) }
    }

    override fun handleOnPause() {
        resumed = false
        WatchHost.opened = null
        speaker.interrupt()
    }

    override fun handleOnDestroy() {
        handleOnPause()
    }

    @PluginMethod
    fun watch(call: PluginCall) {
        call.resolve(JSObject().put("enabled", WatchAccess.load(context) != null))
    }

    @PluginMethod
    fun setWatch(call: PluginCall) {
        val pairing = call.getString("pairing")
        main.post {
            WatchHost.stop()
            runCatching {
                if (pairing != null) WatchAccess.save(context, pairing)
                else {
                    WatchAccess.clear(context)
                    PhoneStatus.update(context, null)
                }
            }.fold({ call.resolve() }, { call.reject("Could not change watch access.") })
        }
    }

    @PluginMethod
    fun status(call: PluginCall) {
        val counts = runCatching { Counts.from(JSONObject(call.getString("counts").orEmpty())) }.getOrNull()
        main.post {
            if (counts != null && resumed && WatchAccess.load(context) != null) PhoneStatus.update(context, counts)
            call.resolve()
        }
    }

    @PluginMethod
    fun takeThread(call: PluginCall) {
        val thread = if (resumed) WatchAccess.takeThread(context) else null
        call.resolve(JSObject().apply { if (thread != null) put("threadId", thread) })
    }

    @PluginMethod
    fun speak(call: PluginCall) {
        main.post {
            if (!resumed) return@post call.reject("Open Tuki to read aloud.")
            speaker.read(call.getString("text").orEmpty()) { ok ->
                if (ok) call.resolve() else call.reject("Speech stopped or unavailable.")
            }
        }
    }

    @PluginMethod
    fun interrupt(call: PluginCall) {
        main.post {
            speaker.interrupt()
            call.resolve()
        }
    }
}
