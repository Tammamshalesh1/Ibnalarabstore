package net.ibnalarabstore.yaahlanagent

import java.util.concurrent.Semaphore
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Exclusive, non-blocking ownership of Yaahlan's single interactive UI.
 * Queue execution and read-only game snapshots must use the same lease.
 */
internal object YaahlanUiLease {
    private val semaphore = Semaphore(1, true)
    private val currentOwner = AtomicReference<String?>(null)

    fun tryAcquire(owner: String): Lease? {
        require(owner.isNotBlank()) { "UI lease owner must not be blank." }
        if (!semaphore.tryAcquire()) return null
        currentOwner.set(owner)
        return Lease {
            currentOwner.compareAndSet(owner, null)
            semaphore.release()
        }
    }

    fun owner(): String? = currentOwner.get()

    class Lease internal constructor(
        private val releaseAction: () -> Unit
    ) : AutoCloseable {
        private val closed = AtomicBoolean(false)

        override fun close() {
            if (closed.compareAndSet(false, true)) releaseAction()
        }
    }
}
