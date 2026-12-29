package run.tuki.companion

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class LinkTest {
    @Test fun delayedRevocationOnlyStopsTheOriginalRelay() {
        val relay = RelaySlot<Any>()
        val first = Any()
        val next = Any()
        var stops = 0
        val stop = {
            stops++
            relay.current = null
        }
        relay.current = first
        val late = relay.callback(first, stop)
        val stalePublish = relay.callback(first) { fail("old relay published after replacement") }
        relay.current = null
        relay.current = next
        stalePublish.run()
        late.run()
        assertSame(next, relay.current)
        assertEquals(0, stops)
        val current = relay.callback(next, stop)
        current.run()
        current.run()
        assertNull(relay.current)
        assertEquals(1, stops)
    }

    @Test fun delayedCountsCannotUndoDisableAndAnOlderClearCannotEraseNewCounts() {
        val counts = Counts(1000, 2, 1, 0)
        val first = counts.encode()
        val disable = Counts.clear(1001).encodeToByteArray()
        val marker = Counts.newer(first, disable, 1002)!!
        assertTrue(JSONObject(marker).getBoolean("cleared"))
        assertEquals(1001L, JSONObject(marker).getLong("updatedAt"))
        assertFalse(JSONObject(marker).has("running"))
        assertNull(Counts.newer(marker, first.encodeToByteArray(), 1003))
        val simultaneous = counts.copy(updatedAt = 1001).encode()
        assertNull(Counts.newer(marker, simultaneous.encodeToByteArray(), 1003))
        assertEquals(marker, Counts.newer(simultaneous, disable, 1003))
        val newer = counts.copy(updatedAt = 1004).encode()
        assertEquals(newer, Counts.newer(marker, newer.encodeToByteArray(), 1005))
        assertNull(Counts.newer(newer, disable, 1006))
        assertNull(Counts.newer(newer, byteArrayOf(), 1006))
    }

    @Test fun onlyCountsAndTimestampSurviveForSurfaces() {
        val input = JSONObject("""{
            "updatedAt":1000,"running":3,"waiting":1,"completed":2,
            "threads":[{"title":"A title"}],"detail":{"messages":[{"text":"A reply"}]},
            "revision":"draft","token":"not-for-the-watch"
        }""")
        val counts = Counts.from(input)
        val generic = JSONObject(counts.encode())
        assertEquals(setOf("updatedAt", "running", "waiting", "completed"), generic.keys().asSequence().toSet())
        assertEquals(Counts(1000, 3, 1, 2), Counts.from(generic))
        assertFalse(counts.fresh(999))
        assertTrue(counts.fresh(60999))
        assertFalse(counts.fresh(61000))
        assertThrows(IllegalArgumentException::class.java) { Counts.from(input.put("waiting", -1)) }
    }
}
