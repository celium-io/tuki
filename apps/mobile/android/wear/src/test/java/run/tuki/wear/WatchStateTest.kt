package run.tuki.wear

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import run.tuki.companion.MAX_BYTES

class WatchStateTest {
    private fun update(
        at: Long = 9000, reply: String? = null, result: String? = null, status: String = "finished",
        ask: String = "null", id: String = "trail", answer: String = "The southern path", doing: String? = null,
        destination: String = "first"
    ) = Update.decode("""{
        "state":"ready","updatedAt":$at,"running":1,"waiting":0,"completed":1,
        "threads":[{"id":"trail","title":"Trail map","project":"Maps","status":"$status"},
                   {"id":"lake","title":"Lake map","status":"waiting"}],
        "projects":[{"root":"/maps","title":"Maps"}],
        "detail":{"id":"$id","destination":"$destination","title":"Trail map","status":"$status","ask":$ask,"held":0,
          "doing":${doing?.let { "\"$it\"" }},
          "canSend":true,"canStop":false,"messages":[{"role":"user","text":"Where?"},
            {"role":"agent","text":"$answer"}]},
        "reply":${reply?.let { "\"$it\"" }},"result":${result?.let { "\"$it\"" }},"note":null
    }""".encodeToByteArray())!!

    private val permission = """{"id":"p1","type":"permission","title":"Run a command",
        "detail":"make map","canAllow":true,"fields":[]}"""
    private val question = """{"id":"q1","type":"question","title":"Pick a map","detail":"","canAllow":true,
        "fields":[{"name":"kind","title":"Kind","optional":false,"options":[{"value":"a","title":"Trail"}]},
                  {"name":"note","title":"Note","optional":true}]}"""
    private val reading = WatchState(open = "trail").receive(update())
    private fun data(request: Request) = JSONObject(request.bytes().decodeToString())

    @Test fun readsWhatThePhoneSendsAndDropsAnythingElse() {
        assertEquals(listOf("trail", "lake"), reading.threads.map { it.id })
        assertEquals("Maps", reading.threads[0].project)
        assertEquals("Needs you", reading.threads[1].label)
        assertEquals("The southern path", reading.detail!!.answer)
        assertNull(reading.trouble)
        assertNull(Update.decode(byteArrayOf()))
        assertNull(Update.decode(byteArrayOf(123, -128)))
        assertNull(Update.decode("""{"state":"ready"}""".encodeToByteArray()))
        assertNull(Update.decode(ByteArray(MAX_BYTES + 1) { 32 }))
    }

    @Test fun aPausedConversationSaysWhatItIsWaitingFor() {
        fun progress(update: Update) = WatchState(open = "trail").receive(update).detail!!.progress
        assertEquals("Usage limit reached.", progress(update(status = "waiting", doing = "Usage limit reached.")))
        assertEquals("Waiting for the reset.", progress(update(status = "idle", doing = "Waiting for the reset.")))
        assertEquals("Thinking…", progress(update(status = "running")))
        assertNull(progress(update()))
        assertNull(progress(update(status = "waiting", doing = "Waiting", ask = permission)))
    }

    @Test fun anotherConversationNeverAppearsUnderTheOpenTitle() {
        assertNull(reading.show("lake").detail)
        assertNull(reading.show("lake").receive(update(at = 9001)).detail)
    }

    @Test fun anOlderViewCannotReplaceANewerOne() {
        assertEquals(reading, reading.receive(update(at = 8999, answer = "The northern path")))
        assertEquals("The northern path", reading.receive(update(at = 9001, answer = "The northern path")).detail!!.answer)
    }

    @Test fun aConfirmedMessageIsSentOnceToTheConversationItWasWrittenFor() {
        val draft = reading.write(reading.detail!!.reply, "Try the lake")
        assertNull(draft.pending)
        val sent = draft.confirm()
        val request = sent.pending!!
        assertNull(sent.draft)
        assertEquals("send", data(request).getString("action"))
        assertEquals("trail", data(request).getString("open"))
        assertEquals("first", data(request).getString("destination"))
        assertEquals("Try the lake", data(request).getString("text"))
        assertSame(sent, sent.confirm())
        assertSame(sent, sent.begin(Request("stop", "trail")))
        assertEquals(request, sent.receive(update(at = 9001)).pending)
        assertEquals(request, sent.receive(update(at = 9001, reply = "other", result = "ok")).pending)
        val done = sent.receive(update(at = 9002, reply = request.id, result = "ok", status = "running"))
        assertNull(done.pending)
        assertNull(done.notice)
        assertTrue(done.working)
    }

    @Test fun aRefusedMessageKeepsItsWordsAndAnUncertainOneIsNeverOfferedAgain() {
        val sent = reading.write(reading.detail!!.reply, "Try the lake").confirm()
        val request = sent.pending!!
        for (state in listOf(sent.receive(update(at = 9001, reply = request.id, result = "failed")), sent.unsent(request))) {
            assertEquals(Draft("Try the lake", "trail", null, "first"), state.draft)
            assertNotNull(state.notice)
            assertNull(state.pending)
        }
        // The note stays beside the unsent words, so it must read true after reconnecting.
        val back = sent.unsent(request).receive(update(at = 9002))
        assertNull(back.trouble)
        assertEquals("Couldn’t reach your phone. Nothing was sent.", back.notice)
        for (state in listOf(sent.receive(update(at = 9001, reply = request.id, result = "uncertain")), sent.lost(request))) {
            assertNull(state.draft)
            assertNull(state.pending)
            assertEquals(WatchState.UNCERTAIN, state.notice)
        }
    }

    @Test fun dictationEditsAndRetryStayWithTheOriginalAgent() {
        val input = reading.detail!!.reply
        val changed = reading.receive(update(at = 9001, destination = "second"))
        val sent = changed.write(input, "Try the lake").confirm()
        assertEquals("first", data(sent.pending!!).getString("destination"))
        val refused = sent.receive(update(at = 9002, reply = sent.pending!!.id, result = "failed", destination = "second"))
        val retry = refused.write(refused.draft!!, "Try the summit").confirm()
        assertEquals("first", data(retry.pending!!).getString("destination"))
        assertEquals("Try the summit", retry.pending!!.text)
        assertNull(reading.show("lake").write(input, "Wrong conversation").draft)
    }

    @Test fun aNewConversationOpensOnceItExists() {
        val sent = WatchState(creating = true, draft = Draft("Plan a hike", null, "/maps")).confirm()
        assertEquals("create", data(sent.pending!!).getString("action"))
        assertEquals("/maps", data(sent.pending!!).getString("root"))
        assertFalse(data(sent.pending!!).has("open"))
        assertFalse(data(sent.pending!!).has("destination"))
        val opened = sent.receive(update(reply = sent.pending!!.id, result = "ok", id = "hike"))
        assertEquals("hike", opened.open)
        assertEquals("hike", opened.detail!!.thread.id)
        assertFalse(opened.creating)
        val uncertain = sent.lost(sent.pending!!)
        assertNull(uncertain.open)
        assertFalse(uncertain.creating)
    }

    @Test fun troubleKeepsTheConversationUntilAccessEnds() {
        fun state(name: String) = reading.receive(Update.decode("""{"state":"$name","updatedAt":9001}""".encodeToByteArray())!!)
        assertEquals("offline", state("offline").trouble)
        assertNotNull(state("offline").detail)
        assertNull(state("offline").receive(update(at = 9002)).trouble)
        assertNotNull(reading.lost(Request("sync")).detail)
        assertNull(reading.lost(Request("sync")).notice)
        for (ended in listOf("disabled", "revoked")) {
            val closed = state(ended)
            assertNull(closed.view)
            for (at in listOf(9000L, 9001L)) assertSame(closed, closed.receive(update(at = at)))
            assertNotNull(closed.receive(update(at = 9002)).view)
            val end = Update.decode("""{"state":"$ended","updatedAt":9001}""".encodeToByteArray())!!
            val draft = reading.write(reading.detail!!.reply, "Try the lake")
            assertNull(draft.receive(end).draft)
            val sent = draft.confirm()
            val cleared = sent.receive(end)
            assertEquals(closed, cleared)
            assertNull(cleared.receive(update(at = 9002, result = "failed", reply = sent.pending!!.id)).draft)
            val asked = reading.receive(update(ask = question))
            val half = asked.answer(asked.detail!!.prompt!!, "kind", "a")
            assertEquals(closed, half.receive(end))
        }
        // Revoking deletes the shared pairing, so the phone soon reports the switch as off.
        assertTrue(explain("disabled").contains("paired"))
    }

    @Test fun lateDictationCannotAnswerAReplacementWithTheSameField() {
        val prompt = """{"id":"q1","type":"question","title":"Which trail?","detail":"","canAllow":true,
            "fields":[{"name":"note","title":"Note","optional":false}]}"""
        val displayed = reading.receive(update(at = 9001, ask = prompt))
        val captured = displayed.detail!!.prompt!!
        val finish = { state: WatchState -> state.answer(captured, "note", "The lake") }
        val replaced = displayed.receive(update(at = 9002, ask = prompt.replace("q1", "q2")))
        assertNull(finish(replaced).pending)
        assertNull(replaced.respond(captured, null).pending)
        assertNull(finish(displayed.show("lake").receive(update(at = 9002, id = "lake", ask = prompt))).pending)
        assertNull(finish(displayed.receive(update(at = 9002, destination = "second", ask = prompt))).pending)
        assertEquals("q1", finish(displayed).pending!!.ask)
        assertEquals("first", data(finish(displayed).pending!!).getString("destination"))
    }

    @Test fun permissionButtonsStayWithTheDisplayedCommand() {
        val displayed = reading.receive(update(at = 9001, ask = permission))
        val captured = displayed.detail!!.prompt!!
        val replaced = displayed.receive(update(at = 9002, ask = permission.replace("p1", "p2")))
        for (allow in listOf(true, false)) {
            assertSame(replaced, replaced.respond(captured, allow))
            val sent = data(displayed.respond(captured, allow).pending!!)
            assertEquals("p1", sent.getString("ask"))
            assertEquals("first", sent.getString("destination"))
            assertEquals(allow, sent.getBoolean("allow"))
        }
    }

    @Test fun customTextAndSkipAreDifferentFromBlankDictation() {
        val form = """{"id":"q1","type":"question","title":"Plan","detail":"","canAllow":true,
            "fields":[{"name":"question_0","title":"Route","optional":true,
              "options":[{"value":" a ","title":"Trail"}],"custom":{"name":"question_0_custom","title":"Other"}},
              {"name":"note","title":"Note","optional":true}]}"""
        val asked = reading.receive(update(ask = form, answer = "npm run deploy"))
        assertEquals("npm run deploy", asked.detail!!.answer)
        val prompt = asked.detail!!.prompt!!
        val other = asked.field!!.custom!!
        assertEquals("Other", other.title)
        assertSame(asked, asked.answer(prompt, other.name, "  "))
        val custom = asked.answer(prompt, other.name, "Lake")
        assertEquals("note", custom.field!!.name)
        assertSame(custom, custom.answer(prompt, other.name, "Late"))
        fun finish(state: WatchState) = data(state.answer(prompt, "note", null).pending!!).getJSONObject("values")
        assertEquals("""{"question_0_custom":"Lake"}""", finish(custom).toString())
        assertEquals(" a ", finish(asked.answer(prompt, "question_0", " a ")).getString("question_0"))
        assertEquals("{}", finish(asked.answer(prompt, "question_0", null)).toString())
        val replaced = asked.receive(update(at = 9002, ask = form.replace("q1", "q2")))
        assertSame(replaced, replaced.answer(prompt, other.name, "Late"))
    }

    @Test fun questionsAreAnsweredOneFieldAtATime() {
        val asked = reading.receive(update(at = 9001, status = "waiting", ask = question))
        assertEquals("kind", asked.field!!.name)
        val prompt = asked.detail!!.prompt!!
        val half = asked.answer(prompt, "kind", "a")
        assertNull(half.pending)
        assertEquals("note", half.field!!.name)
        assertSame(half, half.answer(prompt, "kind", "a"))
        val request = half.answer(prompt, "note", null).pending!!
        assertEquals("answer", data(request).getString("action"))
        assertEquals("q1", data(request).getString("ask"))
        assertEquals(setOf("kind"), data(request).getJSONObject("values").keys().asSequence().toSet())
        val replaced = half.receive(update(at = 9002, status = "waiting", ask = question.replace("q1", "q2")))
        assertEquals("a new question starts over", "kind", replaced.field!!.name)
    }

    @Test fun theWristIsTappedForAnswersAndRequestsInTheOpenConversation() {
        val running = reading.receive(update(at = 9001, status = "running"))
        assertFalse(running.alerts(reading))
        assertTrue(running.receive(update(at = 9002)).alerts(running))
        val asked = running.receive(update(at = 9002, status = "waiting", ask = permission))
        assertTrue(asked.alerts(running))
        assertFalse(asked.receive(update(at = 9003, status = "waiting", ask = permission)).alerts(asked))
        assertFalse(running.show("lake").alerts(running))
    }
}
