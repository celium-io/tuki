package run.tuki.companion

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener

// Own a single utterance. A late callback from an interrupted reader cannot
// resolve a newer request. All state transitions run on the main thread.
class Speaker(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    private var pending: ((Boolean) -> Unit)? = null
    private var generation = 0L

    fun interrupt() {
        generation++
        val finish = pending
        pending = null
        tts?.stop()
        tts?.shutdown()
        tts = null
        finish?.invoke(false)
    }

    fun read(text: String, finish: (Boolean) -> Unit) {
        interrupt()
        if (text.isBlank()) return finish(false)
        pending = finish
        val serial = generation
        fun complete(success: Boolean) {
            if (generation != serial) return
            pending = null
            interrupt()
            finish(success)
        }

        val parts = text.chunked(2000)
        val listener = object : UtteranceProgressListener() {
            override fun onStart(id: String) {}
            override fun onDone(id: String) {
                if (id == parts.lastIndex.toString()) main.post { complete(true) }
            }
            @Deprecated("Used by legacy speech engines")
            override fun onError(id: String) { main.post { complete(false) } }
            override fun onStop(id: String, interrupted: Boolean) { main.post { complete(false) } }
        }
        tts = TextToSpeech(context.applicationContext) { status ->
            main.post {
                if (serial != generation) return@post
                val engine = tts
                if (status != TextToSpeech.SUCCESS || engine == null) return@post complete(false)
                engine.setOnUtteranceProgressListener(listener)
                for ((index, part) in parts.withIndex()) {
                    if (engine.speak(part, TextToSpeech.QUEUE_ADD, null, index.toString()) != TextToSpeech.SUCCESS) {
                        return@post complete(false)
                    }
                }
            }
        }
    }
}
