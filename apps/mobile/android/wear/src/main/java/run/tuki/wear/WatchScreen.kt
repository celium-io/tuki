package run.tuki.wear

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.ScrollInfoProvider
import androidx.wear.compose.foundation.requestFocusOnHierarchyActive
import androidx.wear.compose.foundation.rotary.RotaryScrollableDefaults
import androidx.wear.compose.foundation.rotary.rotaryScrollable
import androidx.wear.compose.material3.AppScaffold
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.ColorScheme
import androidx.wear.compose.material3.EdgeButton
import androidx.wear.compose.material3.FilledTonalButton
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.ScreenScaffold
import androidx.wear.compose.material3.SwipeToDismissBox
import androidx.wear.compose.material3.Text

private val ink = Color(0xff080b16)
private val cream = Color(0xfffff8ec)
private val lime = Color(0xffa4f542)
private val orange = Color(0xffff8755)
private val pink = Color(0xffff4274)

class WatchActions(
    val back: () -> Unit, val open: (String) -> Unit, val create: () -> Unit,
    // Speak or type a message for the open conversation, or for a new one in this project.
    val write: (Draft) -> Unit,
    val confirm: () -> Unit,
    val choose: (Prompt, String, String?) -> Unit, val dictate: (Prompt, String) -> Unit,
    val respond: (Prompt, Boolean?) -> Unit,
    val act: (Request) -> Unit, val read: (String) -> Unit
)

@Composable
private fun Line(text: String, color: Color = cream) = Text(text, Modifier.fillMaxWidth(),
    textAlign = TextAlign.Center, color = color, style = MaterialTheme.typography.bodyMedium)

@Composable
private fun Heading(text: String) = Text(text, Modifier.fillMaxWidth().padding(horizontal = 16.dp),
    textAlign = TextAlign.Center, color = lime, maxLines = 2, overflow = TextOverflow.Ellipsis,
    style = MaterialTheme.typography.titleSmall)

@Composable
private fun Action(title: String, enabled: Boolean = true, maxLines: Int = 3, onClick: () -> Unit) =
    FilledTonalButton(onClick, Modifier.fillMaxWidth(), enabled = enabled) {
        Text(title, Modifier.fillMaxWidth(), textAlign = TextAlign.Center, maxLines = maxLines)
    }

@Composable
private fun Primary(title: String, enabled: Boolean = true, onClick: () -> Unit) =
    Button(onClick, Modifier.fillMaxWidth(), enabled = enabled) {
        Text(title, Modifier.fillMaxWidth(), textAlign = TextAlign.Center)
    }

// An action for the whole screen sits in the curve at its end.
@Composable
private fun Page(
    scroll: ScrollState, action: String?, enabled: Boolean, onAction: () -> Unit,
    content: @Composable ColumnScope.() -> Unit
) {
    val focus = remember { FocusRequester() }
    val density = LocalDensity.current
    var button by remember { mutableFloatStateOf(0f) }
    val body: @Composable (PaddingValues) -> Unit = { padding ->
        // The button grows into the space below the last line.
        SideEffect { if (action != null) button = with(density) { padding.calculateBottomPadding().toPx() } }
        Column(
            Modifier.fillMaxSize().background(ink)
                .rotaryScrollable(RotaryScrollableDefaults.behavior(scroll), focus)
                .requestFocusOnHierarchyActive()
                .verticalScroll(scroll).padding(padding),
            Arrangement.spacedBy(6.dp), content = content
        )
    }
    val padding = PaddingValues(start = 14.dp, end = 14.dp, top = 32.dp, bottom = 36.dp)
    val info = remember(scroll) {
        object : ScrollInfoProvider by ScrollInfoProvider(scroll) {
            override val lastItemOffset get() = (button - scroll.maxValue + scroll.value).coerceAtLeast(0f)
        }
    }
    if (action == null) ScreenScaffold(scrollInfoProvider = info, contentPadding = padding) { body(it) }
    else ScreenScaffold(info, { EdgeButton(onAction, enabled = enabled) { Text(action) } }, contentPadding = padding) { body(it) }
}

@Composable
private fun Threads(state: WatchState, on: WatchActions) =
    Page(rememberScrollState(), "New".takeIf { state.view != null }, !state.busy, on.create) {
        Heading("Tuki")
        Notes(state)
        if (state.view != null && state.threads.isEmpty()) Line("No conversations yet.")
        for (thread in state.threads) FilledTonalButton(
            onClick = { on.open(thread.id) }, modifier = Modifier.fillMaxWidth(),
            secondaryLabel = listOfNotNull(thread.label, thread.project).joinToString(" · ").takeIf { it.isNotEmpty() }?.let {
                { Text(it, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    color = if (thread.status == "waiting") orange else if (thread.status == "running") lime else cream) }
            }
        ) { Text(thread.title, maxLines = 2, overflow = TextOverflow.Ellipsis) }
    }

@Composable
private fun Notes(state: WatchState) {
    if (state.notice != null) Line(state.notice, orange)
    if (state.trouble != null) Line(explain(state.trouble), orange)
    else if (state.view == null) Line("Connecting…")
}

@Composable
private fun Projects(state: WatchState, on: WatchActions) = Page(rememberScrollState(), null, true, {}) {
    Heading("New conversation")
    Notes(state)
    Primary("No project") { on.write(Draft("", null, null)) }
    for (project in state.view?.projects.orEmpty()) Action(project.title) { on.write(Draft("", null, project.root)) }
}

@Composable
private fun Confirm(state: WatchState, draft: Draft, on: WatchActions) =
    Page(rememberScrollState(), null, true, {}) {
        Heading(when {
            draft.open != null -> state.detail?.thread?.title ?: "Your message"
            draft.root != null -> state.view?.projects?.find { it.root == draft.root }?.title ?: "New conversation"
            else -> "New conversation"
        })
        if (state.notice != null) Line(state.notice, orange)
        Line(draft.text)
        Primary("Send", !state.busy, on.confirm)
        Action("Change") { on.write(draft) }
    }

@Composable
private fun Sent(text: String) = Text(text, Modifier.fillMaxWidth().padding(start = 18.dp)
    .background(pink.copy(alpha = 0.28f), RoundedCornerShape(14.dp)).padding(horizontal = 12.dp, vertical = 8.dp),
    color = cream, style = MaterialTheme.typography.bodyMedium)

@Composable
private fun Conversation(state: WatchState, reading: Boolean, on: WatchActions) {
    val scroll = rememberScrollState()
    val detail = state.detail
    val top = with(LocalDensity.current) { 40.dp.roundToPx() }
    var latest by remember { mutableIntStateOf(0) }
    val mark = Modifier.onPlaced { latest = it.positionInParent().y.toInt() }
    val sending = state.pending?.takeIf { it.action == "send" }?.text
    val last = detail?.messages?.lastOrNull()
    // Start at the newest message or request. Earlier messages are above it. An answer that
    // grows while it is on screen keeps the reading position.
    LaunchedEffect(sending, detail?.ask?.id, state.field?.name, last?.role, detail?.messages?.findLast { it.role == "user" }) {
        withFrameNanos {}
        scroll.scrollTo((latest - top).coerceAtLeast(0))
    }
    Page(scroll, null, true, {}) {
        Heading(detail?.thread?.title ?: state.threads.find { it.id == state.open }?.title ?: "Tuki")
        if (detail == null) {
            Notes(state)
            if (state.view != null && state.trouble == null) Line("Opening…")
            return@Page
        }
        for (message in detail.messages) Column(
            if (message === last && sending == null && detail.ask == null) mark else Modifier
        ) {
            when (message.role) {
                "user" -> Sent(message.text)
                "notice" -> Line(message.text, orange)
                else -> Text(message.text, color = cream, style = MaterialTheme.typography.bodyMedium)
            }
        }
        if (detail.messages.isEmpty() && detail.canSend && sending == null) Line("No messages yet.")
        if (sending != null) {
            Column(mark) { Sent(sending) }
            Line("Sending…", lime)
        }
        val prompt = detail.prompt
        if (prompt != null && detail.ask != null) {
            key(prompt, state.field?.name) { Asked(prompt, detail.ask, state, mark, on) }
        }
        detail.progress?.let {
            Line(it, lime)
            if (detail.canStop) Action("Stop", !state.busy) {
                on.act(Request("stop", detail.thread.id, destination = detail.destination))
            }
        }
        if (detail.held > 0) {
            Line(if (detail.held == 1) "1 message is waiting." else "${detail.held} messages are waiting.")
            Action("Send waiting messages", !state.busy) {
                on.act(Request("resume", detail.thread.id, destination = detail.destination))
            }
        }
        Notes(state)
        if (detail.canSend && sending == null) Primary("Reply", !state.busy) { on.write(detail.reply) }
        detail.answer?.takeIf { detail.ask == null }?.let {
            Action(if (reading) "Stop listening" else "Listen") { on.read(it) }
        }
        Action("Open on phone", !state.busy) { on.act(Request("phone", detail.thread.id)) }
    }
}

@Composable
private fun Asked(prompt: Prompt, ask: Ask, state: WatchState, mark: Modifier, on: WatchActions) {
    val field = state.field
    Text(ask.title, mark, color = orange, style = MaterialTheme.typography.titleSmall)
    if (ask.detail.isNotEmpty()) Text(ask.detail, Modifier.fillMaxWidth()
        .background(cream.copy(alpha = 0.1f), RoundedCornerShape(10.dp)).padding(8.dp),
        color = cream, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
    if (!ask.canAllow) Line("Open this on your phone to see all of it.")
    if (ask.permission) {
        if (ask.canAllow) Primary("Allow once", !state.busy) { on.respond(prompt, true) }
        Action("Deny", !state.busy) { on.respond(prompt, false) }
        return
    }
    if (field != null) {
        Text(field.title, color = cream, style = MaterialTheme.typography.bodyMedium)
        for (choice in field.options) Action(choice.title, !state.busy, maxLines = Int.MAX_VALUE) {
            on.choose(prompt, field.name, choice.value)
        }
        if (field.options.isEmpty()) Primary("Answer", !state.busy) { on.dictate(prompt, field.name) }
        field.custom?.let { Action(it.title, !state.busy, maxLines = Int.MAX_VALUE) { on.dictate(prompt, it.name) } }
        if (field.optional) Action("Skip", !state.busy) { on.choose(prompt, field.name, null) }
    }
    Action("Decline", !state.busy) { on.respond(prompt, null) }
}

@Composable
fun WatchScreen(state: WatchState, reading: Boolean, on: WatchActions) {
    BackHandler(enabled = state.open != null || state.creating || state.draft != null, onBack = on.back)
    MaterialTheme(ColorScheme(primary = lime, onPrimary = ink, background = ink, onBackground = cream)) {
        AppScaffold {
            val starting = state.pending?.action == "create"
            key(state.open, state.creating, state.draft != null, starting) {
                SwipeToDismissBox(onDismissed = on.back) { background ->
                    when {
                        background -> {}
                        state.draft != null -> Confirm(state, state.draft, on)
                        starting -> Page(rememberScrollState(), null, true, {}) {
                            Heading("New conversation")
                            Sent(state.pending?.text.orEmpty())
                            Line("Sending…", lime)
                        }
                        state.open != null -> Conversation(state, reading, on)
                        state.creating -> Projects(state, on)
                        else -> Threads(state, on)
                    }
                }
            }
        }
    }
}
