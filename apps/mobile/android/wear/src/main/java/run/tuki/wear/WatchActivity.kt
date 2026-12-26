package run.tuki.wear

import android.app.RemoteInput
import android.content.ActivityNotFoundException
import android.os.Bundle
import android.view.HapticFeedbackConstants
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.wear.input.RemoteInputIntentHelper
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.MessageClient
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull
import run.tuki.companion.REQUEST
import run.tuki.companion.Speaker
import run.tuki.companion.VIEW

private const val PATIENCE = 20_000L
private const val INPUT = "message"

class WatchActivity : ComponentActivity(), MessageClient.OnMessageReceivedListener {
    private val messages by lazy { Wearable.getMessageClient(this) }
    private val speaker by lazy { Speaker(this) }
    private var state by mutableStateOf(WatchState())
    private var reading by mutableStateOf(false)
    private var following: Job? = null
    private var written: ((String) -> Unit)? = null

    private val input = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val words = result.data?.let { RemoteInput.getResultsFromIntent(it) }?.getCharSequence(INPUT)?.trim()
        val receive = written
        written = null
        if (!words.isNullOrEmpty()) receive?.invoke(words.take(2000).toString())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        // The watch owns what is on screen. Ask for it again whenever Tuki is in front.
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                messages.addListener(this@WatchActivity)
                try {
                    follow()
                    awaitCancellation()
                } finally {
                    following?.cancel()
                    messages.removeListener(this@WatchActivity)
                }
            }
        }
        setContent {
            WatchScreen(state, reading, WatchActions(
                back = ::back,
                open = { show(it) },
                create = ::create,
                write = { draft -> write { state = state.write(draft, it) } },
                confirm = { act(state.confirm()) },
                choose = { prompt, field, value -> act(state.answer(prompt, field, value)) },
                dictate = { prompt, field -> write { act(state.answer(prompt, field, it)) } },
                respond = { prompt, allow -> act(state.respond(prompt, allow)) },
                act = { act(state.begin(it)) },
                read = ::read
            ))
        }
    }

    override fun onPause() {
        speaker.interrupt()
        super.onPause()
    }

    private fun follow() {
        following?.cancel()
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
        following = lifecycleScope.launch {
            while (true) {
                if (!state.busy) send(Request("sync", state.open))
                delay(if (state.working || state.trouble != null) 5_000 else 20_000)
            }
        }
    }

    // Reads repeat on their own. A message or an answer is sent only once.
    private suspend fun send(request: Request) {
        val phone = attempt(5_000) {
            Wearable.getCapabilityClient(this).getCapability("tuki_phone", CapabilityClient.FILTER_REACHABLE).await()
                .nodes.run { firstOrNull { it.isNearby } ?: firstOrNull() }
        }
        if (phone == null) {
            state = state.unsent(request)
            return
        }
        val answer = attempt(PATIENCE) { messages.sendRequest(phone.id, REQUEST, request.bytes()).await() }
        val update = answer?.let(Update::decode)
        if (update == null) state = state.lost(request) else receive(update)
    }

    private suspend fun <T> attempt(limit: Long, block: suspend () -> T?): T? = try {
        withTimeoutOrNull(limit) { block() }
    } catch (error: CancellationException) {
        throw error
    } catch (_: Exception) {
        null
    }

    private fun act(next: WatchState) {
        val request = next.pending
        val started = request != null && request != state.pending
        state = next
        if (started) lifecycleScope.launch {
            send(request)
            follow()
        }
    }

    override fun onMessageReceived(event: MessageEvent) {
        if (event.path == VIEW) Update.decode(event.data)?.let(::receive)
    }

    private fun receive(update: Update) {
        val previous = state
        state = state.receive(update)
        if (previous.detail?.answer != state.detail?.answer) speaker.interrupt()
        if (state.alerts(previous)) window.decorView.performHapticFeedback(HapticFeedbackConstants.CONFIRM)
    }

    private fun show(id: String?) {
        speaker.interrupt()
        state = state.show(id)
        follow()
    }

    private fun create() {
        state = state.copy(creating = true, notice = null)
    }

    private fun write(receive: (String) -> Unit) {
        speaker.interrupt()
        written = receive
        val intent = RemoteInputIntentHelper.createActionRemoteInputIntent()
        RemoteInputIntentHelper.putRemoteInputsExtra(intent, listOf(
            RemoteInput.Builder(INPUT).setLabel("Message").build()
        ))
        try {
            input.launch(intent)
        } catch (_: ActivityNotFoundException) {
            state = state.copy(notice = "Text input is unavailable on this watch.")
        }
    }

    private fun read(text: String) {
        if (reading) return speaker.interrupt()
        reading = true
        speaker.read(text) { reading = false }
    }

    private fun back() {
        when {
            state.draft != null -> state = state.copy(draft = null)
            state.creating -> state = state.copy(creating = false)
            state.open != null -> show(null)
            else -> finish()
        }
    }
}
