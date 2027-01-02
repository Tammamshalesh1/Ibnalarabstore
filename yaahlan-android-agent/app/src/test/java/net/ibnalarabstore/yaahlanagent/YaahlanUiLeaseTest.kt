package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class YaahlanUiLeaseTest {
    @Test
    fun leaseIsExclusiveAndReportsCurrentOwner() {
        val first = YaahlanUiLease.tryAcquire("game-monitor")
        assertNotNull(first)
        assertEquals("game-monitor", YaahlanUiLease.owner())
        assertNull(YaahlanUiLease.tryAcquire("order:123"))
        first!!.close()
        assertNull(YaahlanUiLease.owner())

        val order = YaahlanUiLease.tryAcquire("order:123")
        assertNotNull(order)
        assertEquals("order:123", YaahlanUiLease.owner())
        order!!.close()
    }

    @Test
    fun closingLeaseTwiceDoesNotReleaseAnotherOwnersSlot() {
        val first = YaahlanUiLease.tryAcquire("first")
        assertNotNull(first)
        first!!.close()
        first.close()

        val second = YaahlanUiLease.tryAcquire("second")
        assertNotNull(second)
        assertNull(YaahlanUiLease.tryAcquire("third"))
        second!!.close()
    }

    @Test(expected = IllegalArgumentException::class)
    fun blankOwnerIsRejected() {
        YaahlanUiLease.tryAcquire(" ")
    }
}
