package net.ibnalarabstore.yaahlanagent

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

data class PhoneExecutionReport(val state: String, val message: String)

object PhoneOrderExecutionCoordinator {
    private const val PACKAGE = "com.immomo.biz.yaahlan"
    private const val WAIT_AFTER_LAUNCH_MS = 6_000L
    private const val WAIT_BETWEEN_NAV_MS = 3_000L
    private const val NAVIGATION_DIAGNOSTIC_ONLY = true

    fun execute(
        token: String,
        order: PendingPhoneOrder,
        onProgress: (String) -> Unit = {}
    ): PhoneExecutionReport {
        if (!order.targetUserId.matches(Regex("^[A-Za-z0-9._-]{1,100}$")) ||
            order.diamonds !in 1_000L..1_000_000_000L) {
            return PhoneExecutionReport("blocked", "بيانات طلب ياهلا غير صالحة؛ لم يتم استلام الطلب.")
        }
        if (android.os.Build.VERSION.SDK_INT < 30 && !ScreenCaptureProvider.isReady) {
            return PhoneExecutionReport("waiting", "يلزم تفعيل إذن التقاط الشاشة أولاً؛ لم يتم استلام الطلب.")
        }
        var claimToken: String? = null
        var started = false
        try {
            onProgress("بدأ مسار التنقل التشخيصي؛ لن يتم إدخال بيانات أو تنفيذ تحويل.")
            val screen = openAndReachTransferScreen(onProgr���q�^