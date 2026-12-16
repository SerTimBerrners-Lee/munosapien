package com.munosapien.app

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DomainTest {
    @Test
    fun oneNano() {
        assertEquals(1L, "0,000000001".nanos())
        assertEquals("12.000000003", (12L * GRAM + 3).grams())
        assertEquals("0", 0L.grams())
    }

    @Test
    fun rejectInvalidAmounts() {
        listOf("-2", "0.1234567890", "", "NaN", "1e-8", "9999999", "1,5,0").forEach {
            assertEquals(0L, it.nanos())
        }
    }

    @Test
    fun quoteUsesCeiling() {
        assertEquals(3L * GRAM, quote(12 * GRAM, 900))
        assertEquals(1L, quote(1, 1))
        assertEquals(2000L * GRAM, quote(1000 * GRAM, 7200))
        assertThrows(IllegalArgumentException::class.java) { quote(1001L * GRAM, 60) }
    }

    @Test
    fun timers() {
        assertEquals("00:00", clockText(-1))
        assertEquals("59:59", clockText(3599))
        assertEquals("2:00:00", clockText(7200))
    }

    @Test
    fun eventExpires() {
        val event =
            Event(
                JSONObject(
                    """{"seq":5,"category":"command","body":"Go","code":"MOVE_FORWARD","created_at":"2026-03-01T10:00:00Z","valid_until":"2026-03-01T10:00:05Z"}"""
                )
            )
        assertTrue(event.current(event.created + 4))
        assertFalse(event.current(event.created + 5))
    }

    @Test
    fun stopSupersedesAndCannotLeapBetweenOrders() {
        val order =
            Order(
                JSONObject(
                    """
            {
                "id":"a","status":"live","lat":35.6,"lon":139.7,"my_role":"provider","customer_name":"Max",
                "city":"tokyo","label":"Tokyo","kind":"errand","task":"Walk","demo":false,
                "amount":5000000000,"duration":1800,"final_cost":0,"elapsed":0,"fee":0,"rate":10000000000,"server_time":"2026-03-01T10:00:00Z",
                "scheduled_at":"2026-03-01T10:00:00Z","deadline":"2026-03-01T10:30:00Z",
                "events":[{"seq":5,"category":"command","body":"Go","code":"MOVE_FORWARD",
                    "created_at":"2026-03-01T10:00:00Z","valid_until":"2026-03-01T10:00:05Z"}]
            }
        """
                )
            )
        val stop =
            JSONObject(
                """
            {"id":"a","status":"live","control_version":2,"supersedes":true,"event":{
               "seq":6,"category":"command","code":"STOP","body":"Stop",
               "created_at":"2026-03-01T10:00:01Z","valid_until":"2026-03-01T10:00:06Z"
            }}
        """
            )
        val changed = requireNotNull(order.receive(stop))
        val at = changed.events[1].created
        assertTrue(order.events.first().current(at))
        assertFalse(changed.events.first().current(at))
        assertTrue(changed.events.last().current(at))
        assertSame(changed, changed.receive(stop))
        assertEquals(2L, changed.commandContext().getLong("control_version"))
        val stale = JSONObject(stop.toString()).put("control_version", 1)
        stale.getJSONObject("event").put("seq", 7)
        assertSame(changed, changed.receive(stale))
        assertNull(changed.receive(stop.put("id", "another")))
    }

    @Test
    fun profileRetainsDeviceAndPrice() {
        val job =
            Work("tokyo", Geo(35.65, 139.7), "Asia/Tokyo", "2,17", device = "glasses", eta = 10)
        val wire = job.body().put("quality", 0)
        assertEquals(2170000000L, wire.getLong("hourly"))
        assertEquals(job.copy(hourly = "2.17"), Work(wire))
    }
}
