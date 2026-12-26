package run.tuki.mobile

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.TaskCompletionSource
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import com.google.android.gms.wearable.WearableListenerService
import org.json.JSONObject
import run.tuki.companion.COUNTS
import run.tuki.companion.Counts
import run.tuki.companion.MAX_BYTES
import run.tuki.companion.REQUEST
import run.tuki.companion.VIEW

// Google Play services starts this for a watch request, even while the phone is
// locked and Tuki is closed. It stays bound until the returned task finishes.
class WatchService : WearableListenerService() {
    override fun onRequest(node: String, path: String, data: ByteArray): Task<ByteArray>? {
        if (path != REQUEST || data.size !in 1..MAX_BYTES) return null
        val answer = TaskCompletionSource<ByteArray>()
        WatchHost.receive(applicationContext, node, data.decodeToString(), answer)
        return answer.task
    }

    override fun onMessageReceived(event: MessageEvent) {}
}

// Runs watch.js, the shared relay, in a WebView without a screen.
@SuppressLint("StaticFieldLeak") // Always the application context.
object WatchHost {
    private val main = Handler(Looper.getMainLooper())
    private val answers = mutableMapOf<String, TaskCompletionSource<ByteArray>>()
    private val waiting = mutableListOf<String>()
    private var web: WebView? = null
    private var loaded = false
    private var watch: String? = null
    var opened: (() -> Unit)? = null

    private fun state(name: String, id: String) = JSONObject().put("state", name).put("reply", id)
        .put("updatedAt", System.currentTimeMillis()).toString().encodeToByteArray()

    fun receive(context: Context, node: String, json: String, answer: TaskCompletionSource<ByteArray>) = main.post {
        val request = runCatching { JSONObject(json) }.getOrNull()
        val id = request?.optString("id").orEmpty()
        if (request == null || id.isEmpty()) {
            answer.trySetException(IllegalArgumentException("Invalid watch request."))
            return@post
        }
        val pairing = WatchAccess.load(context)
        if (pairing == null) {
            answer.trySetResult(state("disabled", id))
            return@post
        }
        if (request.optString("action") == "phone") {
            WatchAccess.handOff(context, request.optString("open"))
            opened?.invoke()
            answer.trySetResult(state("handoff", id))
            return@post
        }
        watch = node
        answers[id] = answer
        val script = "tukiReceive(${JSONObject.quote(pairing)},${JSONObject.quote(json)})"
        val view = web ?: start(context).also { web = it }
        if (loaded) view.evaluateJavascript(script, null) else waiting.add(script)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun start(context: Context) = WebView(context).apply {
        settings.javaScriptEnabled = true
        addJavascriptInterface(Bridge(context), "tukiHost")
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
            // Without this, Android ends the whole app when it needs the memory.
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (view === web) stop()
                return true
            }
            override fun onPageFinished(view: WebView, url: String) {
                if (view !== web || loaded) return
                loaded = true
                for (script in waiting) view.evaluateJavascript(script, null)
                waiting.clear()
            }
        }
        val relay = context.assets.open("public/watch.js").bufferedReader().readText()
        val page = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; " +
            "script-src 'unsafe-inline'; connect-src wss:\"><script>$relay</script>"
        loadDataWithBaseURL("https://localhost/", page, "text/html", "utf-8", null)
    }

    fun stop() {
        web?.destroy()
        web = null
        loaded = false
        waiting.clear()
        for (answer in answers.values) answer.trySetException(IllegalStateException("Watch access ended."))
        answers.clear()
    }

    private class Bridge(private val context: Context) {
        @JavascriptInterface
        fun publish(json: String) {
            main.post {
                val view = runCatching { JSONObject(json) }.getOrNull() ?: return@post
                if (view.optString("state") == "ready") {
                    runCatching { Counts.from(view) }.getOrNull()?.let { PhoneStatus.update(context, it) }
                }
                val data = json.encodeToByteArray()
                val answer = answers.remove(view.optString("reply"))
                if (answer != null) answer.trySetResult(data)
                else watch?.let { Wearable.getMessageClient(context).sendMessage(it, VIEW, data) }
            }
        }

        @JavascriptInterface
        fun closed(reason: String) {
            main.post {
                // A phone that slept can report a quiet watch just as its next request arrives.
                if (reason != "revoked") return@post if (answers.isEmpty()) stop() else Unit
                // Let the relay tell the watch why before the view goes away.
                WatchAccess.clear(context)
                PhoneStatus.update(context, null)
                main.postDelayed(::stop, 2000)
            }
        }
    }
}

object PhoneStatus {
    private var previous: Counts? = null

    fun update(context: Context, counts: Counts?) {
        val old = previous
        if (counts != null && old != null && counts.updatedAt - old.updatedAt in 0..24_999 &&
            old.copy(updatedAt = counts.updatedAt) == counts) return
        previous = counts
        val data = Counts.store(context, counts)
        StatusWidget.update(context)
        Wearable.getNodeClient(context).connectedNodes.addOnSuccessListener { nodes ->
            if (previous === counts) {
                for (node in nodes) Wearable.getMessageClient(context).sendMessage(node.id, COUNTS, data)
            }
        }
    }
}
