package run.tuki.wear

import org.json.JSONArray
import org.json.JSONObject
import run.tuki.companion.MAX_BYTES
import java.util.UUID

data class Summary(val id: String, val title: String, val status: String, val project: String?) {
    constructor(o: JSONObject) : this(o.getString("id"), o.getString("title"), o.getString("status"), o.text("project"))

    val label get() = when (status) {
        "running" -> "Working"
        "waiting" -> "Needs you"
        "finished" -> "Done"
        else -> null
    }
}

data class Project(val root: String, val title: String)
data class Message(val role: String, val text: String)
data class Choice(val value: String, val title: String)
data class Custom(val name: String, val title: String)
data class Field(val name: String, val title: String, val optional: Boolean, val options: List<Choice>, val custom: Custom?)
data class Ask(
    val id: String, val permission: Boolean, val title: String, val detail: String,
    val canAllow: Boolean, val fields: List<Field>
)
data class Prompt(val thread: String, val destination: String, val ask: String)
data class Detail(
    val thread: Summary, val destination: String, val messages: List<Message>, val doing: String?, val ask: Ask?,
    val held: Int, val canSend: Boolean, val canStop: Boolean
) {
    val prompt get() = ask?.let { Prompt(thread.id, destination, it.id) }
    val reply get() = Draft("", thread.id, null, destination)
    val answer get() = messages.lastOrNull { it.role == "agent" }?.text
    val progress get() = if (ask != null) null else doing ?: "Thinking…".takeIf { thread.status == "running" }
}

private fun JSONObject.text(name: String) = if (isNull(name)) null else getString(name)
private fun <T> JSONArray?.mapObjects(transform: (JSONObject) -> T) =
    List(this?.length() ?: 0) { transform(this!!.getJSONObject(it)) }

data class View(
    val updatedAt: Long, val threads: List<Summary>, val projects: List<Project>, val detail: Detail?
) {
    constructor(o: JSONObject) : this(
        o.getLong("updatedAt"),
        o.getJSONArray("threads").mapObjects(::Summary),
        o.optJSONArray("projects").mapObjects { Project(it.getString("root"), it.getString("title")) },
        o.optJSONObject("detail")?.let { d ->
            Detail(
                Summary(d), d.getString("destination"),
                d.getJSONArray("messages").mapObjects { Message(it.getString("role"), it.getString("text")) },
                d.text("doing"),
                d.optJSONObject("ask")?.let { a ->
                    Ask(a.getString("id"), a.getString("type") == "permission", a.getString("title"),
                        a.getString("detail"), a.getBoolean("canAllow"),
                        a.getJSONArray("fields").mapObjects { f ->
                            Field(f.getString("name"), f.getString("title"), f.getBoolean("optional"),
                                f.optJSONArray("options").mapObjects { Choice(it.getString("value"), it.getString("title")) },
                                f.optJSONObject("custom")?.let { Custom(it.getString("name"), it.getString("title")) })
                        })
                },
                d.getInt("held"), d.getBoolean("canSend"), d.getBoolean("canStop")
            )
        }
    )
}

// What the phone sent, either as an answer to a request or when something changed.
data class Update(
    val state: String, val updatedAt: Long, val view: View?, val reply: String?, val result: String?, val note: String?
) {
    companion object {
        fun decode(bytes: ByteArray): Update? = runCatching {
            require(bytes.size in 1..MAX_BYTES)
            val o = JSONObject(bytes.decodeToString(throwOnInvalidSequence = true))
            val state = o.getString("state")
            Update(state, o.getLong("updatedAt"), if (state == "ready") View(o) else null,
                o.text("reply"), o.text("result"), o.text("note"))
        }.getOrNull()
    }
}

data class Request(
    val action: String, val open: String? = null, val text: String? = null, val root: String? = null,
    val ask: String? = null, val allow: Boolean? = null, val values: Map<String, String>? = null,
    val destination: String? = null,
    val id: String = UUID.randomUUID().toString()
) {
    fun bytes() = JSONObject().put("id", id).put("action", action).put("open", open).put("text", text)
        .put("root", root).put("ask", ask).put("allow", allow).put("values", values?.let { JSONObject(it) })
        .put("destination", destination).toString().encodeToByteArray()
}

// Where a dictated message will go. A null conversation starts a new one.
data class Draft(val text: String, val open: String?, val root: String?, val destination: String? = null)

data class WatchState(
    val view: View? = null,
    private val endedAt: Long? = null,
    val trouble: String? = null,
    val open: String? = null,
    val creating: Boolean = false,
    val draft: Draft? = null,
    val answers: Map<String, String> = emptyMap(),
    val answering: Prompt? = null,
    val pending: Request? = null,
    val notice: String? = null
) {
    val detail get() = view?.detail?.takeIf { it.thread.id == open }
    val busy get() = pending != null
    val working get() = detail?.thread?.status == "running" || pending?.action == "send" || pending?.action == "create"

    val threads get() = view?.threads.orEmpty()

    // A question is answered one field at a time. The next one without an answer is on screen.
    val field get() = detail?.ask?.takeIf { it.canAllow }?.fields?.firstOrNull { it.name !in given }
    private val given get() = if (answering == detail?.prompt) answers else emptyMap()

    fun show(id: String?) = copy(open = id, creating = false, draft = null, notice = null)

    fun write(input: Draft, words: String) =
        if (open != input.open || (open == null && !creating)) this else copy(draft = input.copy(text = words))

    fun begin(request: Request) = if (busy) this else copy(pending = request, draft = null, notice = null)

    fun confirm(): WatchState {
        val message = draft ?: return this
        return begin(
            if (message.open != null) Request("send", message.open, message.text, destination = message.destination)
            else Request("create", null, message.text, message.root)
        )
    }

    fun respond(prompt: Prompt, allow: Boolean?): WatchState {
        if (prompt != detail?.prompt) return this
        return begin(Request(if (allow == null) "answer" else "respond", prompt.thread,
            ask = prompt.ask, allow = allow, destination = prompt.destination))
    }

    // Dictation can finish after another viewer has answered or the watch has moved on.
    fun answer(prompt: Prompt, name: String, value: String?): WatchState {
        val current = field ?: return this
        if (busy || prompt != detail?.prompt || (name != current.name && name != current.custom?.name)) return this
        if (value == null && (!current.optional || name != current.name)) return this
        if (value != null && value.isBlank()) return this
        val ask = detail?.ask ?: return this
        // An empty entry advances past a skipped choice or a choice answered with custom text.
        val next = given + (current.name to "") + (name to value.orEmpty())
        if (ask.fields.all { it.name in next })
            return copy(answers = emptyMap(), answering = null)
                .begin(Request("answer", prompt.thread, ask = prompt.ask, values = next.filterValues { it.isNotEmpty() },
                    destination = prompt.destination))
        return copy(answers = next, answering = prompt, notice = null)
    }

    // The phone was out of reach, so the request never left the watch.
    fun unsent(request: Request) = copy(trouble = "unreachable")
        .let { if (pending == request) it.refused("Couldn’t reach your phone. Nothing was sent.") else it }

    // The phone may have acted on a request without the watch hearing about it.
    fun lost(request: Request) = copy(trouble = "unreachable").let { if (pending == request) it.uncertain() else it }

    private fun uncertain() = copy(pending = null, creating = false, notice = UNCERTAIN)

    // Nothing happened, so keep the words for another try.
    private fun refused(reason: String): WatchState {
        val words = pending?.text?.let { Draft(it, pending.open, pending.root, pending.destination) }
        return copy(pending = null, draft = words, notice = reason)
    }

    private fun settle(update: Update): WatchState {
        val request = pending?.takeIf { it.id == update.reply } ?: return this
        return when {
            update.state == "handoff" -> copy(pending = null, notice = "Unlock Tuki on your phone to continue there.")
            update.result == "failed" ->
                refused(update.note ?: "That didn’t work. Try again.")
            update.result != "ok" -> uncertain()
            request.action == "create" -> copy(pending = null, creating = false, open = update.view?.detail?.thread?.id)
            else -> copy(pending = null)
        }
    }

    fun receive(update: Update): WatchState {
        if (endedAt != null && update.updatedAt <= endedAt) return this
        if (update.state in ENDED) {
            if (view != null && update.updatedAt < view.updatedAt) return this
            return WatchState(trouble = update.state, endedAt = update.updatedAt)
        }
        val settled = settle(update)
        if (update.state == "handoff") return settled
        // Keep the last conversation on screen while the connection comes back.
        if (update.view == null) return settled.copy(trouble = update.state)
        if (update.view.updatedAt < (view?.updatedAt ?: 0)) return settled
        return settled.copy(view = update.view, trouble = null)
    }

    // Changes that deserve a tap on the wrist.
    fun alerts(previous: WatchState): Boolean {
        val before = previous.detail ?: return false
        val now = detail?.takeIf { it.thread.id == before.thread.id } ?: return false
        return (now.ask != null && now.ask.id != before.ask?.id) ||
            (before.thread.status == "running" && now.thread.status != "running")
    }

    companion object {
        const val UNCERTAIN = "No confirmation. Check the conversation before you send it again."
        private val ENDED = setOf("disabled", "revoked")
    }
}

fun explain(trouble: String) = when (trouble) {
    "disabled" -> "Open Tuki on your phone. Make sure it’s paired, then turn on Watch and widgets in Thread options."
    "revoked" -> "This phone lost access. Pair it again from your computer."
    "update" -> "Update Tuki on your phone and computer."
    "offline" -> "Can’t reach your computer. Trying again…"
    else -> "Can’t reach your phone. Trying again…"
}
