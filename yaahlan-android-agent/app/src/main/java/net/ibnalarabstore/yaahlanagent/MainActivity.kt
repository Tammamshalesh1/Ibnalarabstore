package net.ibnalarabstore.yaahlanagent

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.app.NotificationManager
import android.net.ConnectivityManager
import android.net.Uri
import android.media.projection.MediaProjectionManager
import android.os.PowerManager
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.app.NotificationManagerCompat

class MainActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var screenSummary: TextView
    private lateinit var ocrSummary: TextView
    private lateinit var tokenInput: EditText
    private lateinit var queueSummary: TextView
    private lateinit var monitorStatus: TextView
    private lateinit var learningSummary: TextView
    private lateinit var permissionsSummary: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.TOP
            setPadding(28, 40, 28, 24)
        }

        root.addView(TextView(this).apply {
            text = "وسيط ياأهلان"
            textSize = 24f
        })
        root.addView(TextView(this).apply {
            text = "وكيل ياهلا — يراقب الطابور وينفذ طلبات الشحن على الهاتف بعد التحقق من الرصيد والبيانات."
            textSize = 16f
            setPadding(0, 16, 0, 20)
        })

        status = TextView(this).apply {
            textSize = 15f
            setPadding(0, 8, 0, 12)
        }
        root.addView(status)
        queueSummary = TextView(this).apply {
            textSize = 14f
            setPadding(0, 8, 0, 16)
            text = "لم تتم قراءة تفاصيل الطابور بعد."
        }
        root.addView(queueSummary)
        monitorStatus = TextView(this).apply {
            textSize = 14f
            setPadding(0, 4, 0, 12)
            text = PhoneQueueMonitorService.lastStatus
        }
        root.addView(monitorStatus)
        root.addView(Button(this).apply {
            text = "بدء مراقبة وتنفيذ طلبات ياهلا تلقائياً"
            setOnClickListener { requestAndStartQueueMonitoring() }
        })
        root.addView(Button(this).apply {
            text = "إيقاف مراقبة الطلبات"
            setOnClickListener {
                stopService(Intent(this@MainActivity, PhoneQueueMonitorService::class.java))
                monitorStatus.text = "تم طلب إيقاف المراقبة."
                status.text = "المراقبة متوقفة."
            }
        })
        root.addView(TextView(this).apply {
            text = "الأذونات والصلاحيات"
            textSize = 19f
            setPadding(0, 20, 0, 8)
        })
        root.addView(TextView(this).apply {
            text = "هذه قائمة واضحة بكل فئات الأذونات المهمة. الوكيل يطلب الصلاحيات التشغيلية عند الحاجة فقط، ولن يطلب الموقع أو الرسائل أو جهات الاتصال أو الميكروفون أو الكاميرا أو ملفاتك لأنها غير لازمة لمهمته الحالية."
            textSize = 13f
            setPadding(0, 0, 0, 10)
        })
        permissionsSummary = TextView(this).apply {
            textSize = 14f
            setPadding(0, 8, 0, 12)
        }
        root.addView(permissionsSummary)
        root.addView(Button(this).apply {
            text = "طلب إذن الإشعارات"
            setOnClickListener { requestNotificationPermissionFromSettings() }
        })
        root.addView(Button(this).apply {
            text = "إذن إمكانية الوصول — ضروري للتحكم بواجهة ياهلا"
            setOnClickListener { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        })
        root.addView(Button(this).apply {
            text = "السماح بالظهور فوق التطبيقات الأخرى"
            setOnClickListener { openOverlayPermissionSettings() }
        })
        root.addView(Button(this).apply {
            text = "السماح بالعمل دون تحسين البطارية"
            setOnClickListener { requestBatteryExemption() }
        })
        root.addView(Button(this).apply {
            text = "السماح باستخدام بيانات الخلفية"
            setOnClickListener { openBackgroundDataSettings() }
        })
        root.addView(Button(this).apply {
            text = "إعدادات الخلفية والتشغيل التلقائي للهاتف"
            setOnClickListener { openAppSystemSettings() }
        })

        root.addView(Button(this).apply {
            text = "مسح ذاكرة التخزين المؤقت للوكيل"
            setOnClickListener { confirmClearAgentCache() }
        })

        root.addView(TextView(this).apply {
            text = "رمز اتصال الوكيل"
            textSize = 15f
        })
        tokenInput = EditText(this).apply {
            hint = "أدخل الرمز يدوياً"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            isSingleLine = true
            textSize = 14f
        }
        root.addView(tokenInput, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ))

        root.addView(Button(this).apply {
            text = "اختبار الاتصال وحفظ الرمز بأمان"
            setOnClickListener { testAndSaveCredential() }
        })
        root.addView(Button(this).apply {
            text = "عرض الطلبات المنتظرة"
            setOnClickListener { refreshQueueCount() }
        })
        root.addView(Button(this).apply {
            text = "مسح رمز الاتصال المحفوظ"
            setOnClickListener {
                AgentCredentialStore.clear(this@MainActivity)
                tokenInput.text.clear()
                status.text = "تم مسح بيانات الاتصال المحفوظة من التطبيق."
                queueSummary.text = "تم إخفاء بيانات الطابور من الشاشة."
            }
        })

        screenSummary = TextView(this).apply {
            textSize = 15f
            setPadding(0, 20, 0, 0)
        }
        ocrSummary = TextView(this).apply {
            textSize = 14f
            setPadding(0, 12, 0, 0)
        }
        root.addView(screenSummary)
        learningSummary = TextView(this).apply {
            textSize = 14f
            setPadding(0, 12, 0, 0)
        }
        root.addView(learningSummary)
        root.addView(Button(this).apply {
            text = "تعليم أو تصحيح الواجهة الحالية"
            setOnClickListener { showUiLearningChoices() }
        })
        root.addView(ocrSummary)

        root.addView(Button(this).apply {
            text = "فتح إعدادات إمكانية الوصول"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }
        })
        root.addView(TextView(this).apply {
            text = "الأمان: الرمز مشفّر محلياً. لا يبدأ الوكيل التحويل إلا بعد التحقق من شاشة ياهلا والرصيد والحقول. أي نتيجة غير مؤكدة تبقى للمراجعة ولا يعاد الشحن تلقائياً."
            setPadding(0, 20, 0, 0)
            textSize = 13f
        })

        val scroll = ScrollView(this).apply { addView(root) }
        setContentView(scroll)
        refreshStatus()
    }

    override fun onResume() {
        super.onResume()
        if (::status.isInitialized) refreshStatus()
    }

    private fun refreshStatus() {
        status.text = if (YaahlanAccessibilityService.isRunning) {
            "حالة الشاشة: خدمة إمكانية الوصول متصلة؛ يمكن للوكيل تنفيذ الطلبات بعد التحقق."
        } else {
            "حالة الشاشة: خدمة المراقبة غير مفعّلة."
        }
        screenSummary.text = "قراءة الشاشة: " + YaahlanAccessibilityService.latestUiSummary
        ocrSummary.text = YaahlanAccessibilityService.latestOcrSummary
        if (::monitorStatus.isInitialized) {
            monitorStatus.text = PhoneQueueMonitorService.lastStatus
        }
        if (::learningSummary.isInitialized) {
            learningSummary.text = LocalUiLearningStore.currentSummary(this)
        }
        if (::monitorStatus.isInitialized) {
            monitorStatus.text = PhoneQueueMonitorService.lastStatus + "\n" + backgroundPermissionSummary()
        }
        if (::permissionsSummary.isInitialized) {
            permissionsSummary.text = permissionsOverview()
        }
    }

    private fun permissionsOverview(): String {
        val notifications = NotificationManagerCompat.from(this).areNotificationsEnabled() &&
            (android.os.Build.VERSION.SDK_INT < 33 || checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
        val accessibility = YaahlanAccessibilityService.isRunning
        val overlay = android.os.Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this)
        val battery = android.os.Build.VERSION.SDK_INT < 23 ||
            getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
        fun state(ok: Boolean) = if (ok) "ممنوح" else "غير ممنوح"
        return "الصلاحيات التشغيلية\n" +
            "• الإنترنت وحالة الشبكة: مضمّنة في التطبيق\n" +
            "• الإشعارات: ${state(notifications)}\n" +
            "• إمكانية الوصول والتحكم بواجهة ياهلا: ${state(accessibility)}\n" +
            "• الظهور فوق التطبيقات الأخرى: ${state(overlay)}\n" +
            "• استثناء تحسين البطارية: ${state(battery)}\n" +
            "• التقاط الشاشة: موافقة مؤقتة يطلبها Android عند بدء المراقبة\n" +
            "• بيانات الخلفية والتشغيل التلقائي: حسب إعدادات الشركة المصنّعة\n\n" +
            "صلاحيات لا يحتاجها الوكيل حاليًا ولن يطلبها: الموقع، SMS والرسائل، جهات الاتصال، الهاتف وسجل المكالمات، الميكروفون، الكاميرا، الصور والاستوديو، الفيديو والوسائط، وقراءة كل الملفات."
    }

    private fun requestNotificationPermissionFromSettings() {
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), REQUEST_PERMISSION_DASHBOARD)
        } else if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) {
            startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
        } else {
            status.text = "إذن الإشعارات ممنوح بالفعل."
            refreshStatus()
        }
    }

        val batteryAllowed = android.os.Build.VERSION.SDK_INT < 23 ||
            getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
        val dataStatus = getSystemService(ConnectivityManager::class.java).restrictBackgroundStatus
        val dataText = when (dataStatus) {
            ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED -> "توفير البيانات غير مفعّل"
            ConnectivityManager.RESTRICT_BACKGROUND_STATUS_WHITELISTED -> "التطبيق مسموح له ببيانات الخلفية أثناء توفير البيانات"
            ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED -> "توفير البيانات مفعّل؛ راجع السماح غير المقيّد للتطبيق"
            else -> "حالة بيانات الخلفية غير معروفة"
        }
        val overlayAllowed = android.os.Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this)
        return "الظهور فوق التطبيقات الأخرى: ${if (overlayAllowed) "مسموح" else "غير ممنوح"}\nاستثناء تحسين البطارية: ${if (batteryAllowed) "مسموح" else "غير ممنوح"}\n$dataText"
    }

    private fun openOverlayPermissionSettings() {
        if (android.os.Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(this)) {
            status.text = "إذن الظهور فوق التطبيقات الأخرى مسموح بالفعل أو غير مطلوب على هذا الإصدار."
            refreshStatus()
            return
        }
        try {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION)
                .setData(Uri.parse("package:$packageName")))
        } catch (_: Exception) {
            openAppSystemSettings()
        }
    }

    private fun requestBatteryExemption() {
        if (android.os.Build.VERSION.SDK_INT < 23 ||
            getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)
        ) {
            status.text = "استثناء تحسين البطارية ممنوح بالفعل أو غير مطلوب على هذا الإصدار."
            return
        }
        try {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                .setData(Uri.parse("package:$packageName")))
        } catch (_: Exception) {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    private fun openBackgroundDataSettings() {
        try {
            startActivity(Intent(Settings.ACTION_IGNORE_BACKGROUND_DATA_RESTRICTIONS_SETTINGS)
                .setData(Uri.parse("package:$packageName")))
        } catch (_: Exception) {
            openAppSystemSettings()
        }
    }

    private fun openAppSystemSettings() {
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
            .setData(Uri.parse("package:$packageName")))
    }

    private fun confirmClearAgentCache() {
        AlertDialog.Builder(this)
            .setTitle("مسح ذاكرة التخزين المؤقت")
            .setMessage(
                "سيتم حذف الملفات المؤقتة الخاصة بتطبيق الوكيل فقط. " +
                    "لن تُحذف بيانات التعلّم المحلي أو التصنيفات أو سجل التصحيحات أو رمز الاتصال أو إعدادات التطبيق."
            )
            .setPositiveButton("مسح الكاش") { _, _ ->
                status.text = "جارٍ مسح الملفات المؤقتة للوكيل فقط..."
                Thread {
                    val internalCleared = clearCacheDirectory(cacheDir)
                    val externalCleared = externalCacheDir?.let { clearCacheDirectory(it) } ?: true
                    val cleared = internalCleared && externalCleared
                    runOnUiThread {
                        status.text = if (cleared) {
                            "تم مسح ذاكرة التخزين المؤقت للوكيل. بيانات التعلّم والإعدادات والرمز المحفوظ لم تتغير."
                        } else {
                            "اكتمل جزء من مسح الكاش وتعذر حذف بعض الملفات المؤقتة؛ بيانات التعلّم والإعدادات لم تُمس."
                        }
                    }
                }.start()
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun clearCacheDirectory(directory: java.io.File): Boolean {
        if (!directory.exists()) return true
        val entries = directory.listFiles() ?: return false
        var success = true
        for (entry in entries) {
            if (!deleteCacheEntry(entry)) success = false
        }
        return success
    }

    private fun deleteCacheEntry(entry: java.io.File): Boolean {
        if (entry.isDirectory) {
            val children = entry.listFiles() ?: return false
            var success = true
            for (child in children) {
                if (!deleteCacheEntry(child)) success = false
            }
            return entry.delete() && success
        }
        return entry.delete()
    }

    private fun showUiLearningChoices() {
        val categories = arrayOf(
            "شاشة أنا",
            "شاشة محفظتي",
            "شاشة المساعد",
            "شاشة تحويل",
            "إعلان البداية — تخطي بعد التحقق فقط",
            "المهمة اليومية",
            "عرض أو شراء — تجاهل",
            "نافذة غير معروفة — توقف دون تفاعل",
            "تصنيف جديد..."
        )
        AlertDialog.Builder(this)
            .setTitle("ما التصنيف الصحيح لهذه الواجهة؟")
            .setItems(categories) { _, which ->
                if (which == categories.lastIndex) {
                    showCustomUiLearningCategory()
                } else {
                    saveUiLearningCategory(categories[which])
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun showCustomUiLearningCategory() {
        val categoryInput = EditText(this).apply {
            hint = "اكتب اسماً مختصراً للتصنيف"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            filters = arrayOf(android.text.InputFilter.LengthFilter(40))
            isSingleLine = true
        }
        AlertDialog.Builder(this)
            .setTitle("إضافة تصنيف تعلّم جديد")
            .setMessage("سيُحفظ اسم التصنيف محلياً فقط، ولن تُحفظ نصوص الشاشة الحرة أو بيانات العملاء.")
            .setView(categoryInput)
            .setPositiveButton("حفظ التصنيف") { _, _ ->
                val category = categoryInput.text.toString().trim()
                if (category.isBlank()) {
                    status.text = "اكتب اسماً للتصنيف أولاً."
                } else {
                    saveUiLearningCategory(category)
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun saveUiLearningCategory(category: String) {
        val saved = LocalUiLearningStore.teachCurrentScreen(this, category)
        if (saved) {
            status.text = "تم حفظ التصنيف محلياً. لن ينفذ الوكيل أي ضغط أو إجراء بناءً على هذا التعلم وحده."
            refreshStatus()
        } else {
            status.text = "لم تُحفظ الواجهة: افتح الشاشة المطلوبة في ياهلا شات ثم ارجع مباشرةً وعلّمها خلال دقيقتين."
        }
    }

    private fun requestAndStartQueueMonitoring() {
        if (!YaahlanAccessibilityService.isRunning) {
            status.text = "فعّل خدمة إمكانية الوصول الخاصة بوسيط ياهلا أولاً."
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            return
        }
        if (AgentCredentialStore.load(this).isNullOrBlank()) {
            status.text = "احفظ رمز الوكيل واختبر الاتصال أولاً قبل تشغيل المراقبة."
            return
        }
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
            return
        }
        startQueueMonitoringService()
    }

    private fun startQueueMonitoringService() {
        if (android.os.Build.VERSION.SDK_INT < 30 && !ScreenCaptureProvider.isReady) {
            val manager = getSystemService(MediaProjectionManager::class.java)
            startActivityForResult(manager.createScreenCaptureIntent(), REQUEST_SCREEN_CAPTURE)
            status.text = "يلزم السماح بالتقاط الشاشة كي يرسل الوكيل إثباتاً مقصوصاً بعد نجاح الشحن."
            return
        }
        if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) {
            status.text = "إشعارات التطبيق معطّلة؛ فعّلها أولاً حتى تظهر مراقبة الطابور بوضوح."
            if (android.os.Build.VERSION.SDK_INT >= 26) {
                startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
            }
            return
        }
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            val channel = getSystemService(NotificationManager::class.java)
                .getNotificationChannel("yaahlan_queue_monitor")
            if (channel?.importance == NotificationManager.IMPORTANCE_NONE) {
                status.text = "قناة إشعار المراقبة معطّلة؛ فعّلها ثم أعد تشغيل المراقبة."
                startActivity(Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                    .putExtra(Settings.EXTRA_CHANNEL_ID, "yaahlan_queue_monitor"))
                return
            }
        }
        val intent = Intent(this, PhoneQueueMonitorService::class.java)
        ContextCompat.startForegroundService(this, intent)
        monitorStatus.text = "تم تشغيل خدمة المراقبة؛ انتظر أول فحص للطابور."
        status.text = "المراقبة والتنفيذ التلقائي يعملان بإشعار دائم. لن ينفذ الوكيل إلا خدمة ياهلا المحددة."
    }

    @Deprecated("Use Activity Result APIs for new code.")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQUEST_SCREEN_CAPTURE) return
        if (resultCode != RESULT_OK || data == null) {
            status.text = "لم يُمنح إذن التقاط الشاشة؛ لم يبدأ التنفيذ التلقائي."
            return
        }
        val captureIntent = Intent(this, YaahlanScreenCaptureService::class.java).apply {
            action = YaahlanScreenCaptureService.ACTION_START
            putExtra(YaahlanScreenCaptureService.EXTRA_RESULT_CODE, resultCode)
            putExtra(YaahlanScreenCaptureService.EXTRA_RESULT_DATA, data)
        }
        ContextCompat.startForegroundService(this, captureIntent)
        status.text = "جارٍ تهيئة التقاط الإثبات الآمن..."
        awaitScreenCaptureReady(0)
    }

    private fun awaitScreenCaptureReady(attempt: Int) {
        android.os.Handler(mainLooper).postDelayed({
            if (ScreenCaptureProvider.isReady) {
                startQueueMonitoringService()
            } else if (attempt < 12) {
                awaitScreenCaptureReady(attempt + 1)
            } else {
                status.text = "تعذر تهيئة التقاط الإثبات؛ لم يبدأ التنفيذ. أعد المحاولة."
            }
        }, 250)
    }

    @Deprecated("Use the platform permission result for this legacy Activity.")
    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_NOTIFICATIONS) {
            if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
                startQueueMonitoringService()
            } else {
                status.text = "لم تُمنح صلاحية الإشعارات؛ لم تبدأ المراقبة حتى لا تعمل دون إشعار واضح."
            }
        } else if (requestCode == REQUEST_PERMISSION_DASHBOARD) {
            status.text = if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
                "تم منح إذن الإشعارات."
            } else {
                "لم يتم منح إذن الإشعارات؛ يمكنك تغييره لاحقًا من إعدادات Android."
            }
            refreshStatus()
        }
    }

    private fun testAndSaveCredential() {
        val token = tokenInput.text.toString().trim()
        if (token.length < 32) {
            status.text = "أدخل رمز الاتصال الكامل أولاً."
            return
        }
        runQueueRead(token) { orders ->
            AgentCredentialStore.save(this, token)
            tokenInput.text.clear()
            status.text = "نجح الاتصال وتم حفظ الرمز مشفّراً. عدد الطلبات المنتظرة: ${orders.size}. لم يتم استلام أو تنفيذ أي طلب."
            renderOrders(orders)
        }
    }

    private fun refreshQueueCount() {
        val token = AgentCredentialStore.load(this)
        if (token.isNullOrBlank()) {
            status.text = "لا يوجد رمز محفوظ. أدخله واختبر الاتصال أولاً."
            return
        }
        runQueueRead(token) { orders ->
            status.text = "الاتصال سليم. عدد الطلبات المنتظرة: ${orders.size}. هذا العرض اليدوي لا يستلم الطلبات للتنفيذ."
            renderOrders(orders)
        }
    }

    private fun renderOrders(orders: List<PendingPhoneOrder>) {
        queueSummary.text = if (orders.isEmpty()) {
            "لا توجد طلبات منتظرة حالياً."
        } else {
            orders.take(40).mapIndexed { index, order ->
                (index + 1).toString() + ") رقم الطلب: " + order.orderId + "\n" +
                    "User ID: " + order.targetUserId + "\n" +
                    "الكمية: " + String.format(java.util.Locale.US, "%,d", order.diamonds) + " ماسة"
            }.joinToString("\n\n") +
                "\n\nملاحظة: يتولى الوكيل فحص الرصيد والتحقق من شاشة التحويل قبل استلام الطلب وبدء الشحن."
        }
    }

    private fun runQueueRead(token: String, onSuccess: (List<PendingPhoneOrder>) -> Unit) {
        status.text = "جارٍ الاتصال بالخادم عبر HTTPS..."
        queueSummary.text = "جارٍ تحديث قائمة الطلبات..."
        Thread {
            try {
                val orders = PhoneAgentApi.readPendingOrders(token)
                runOnUiThread { onSuccess(orders) }
            } catch (error: Exception) {
                val message = error.message?.take(180) ?: "تعذر الاتصال بالخادم."
                runOnUiThread {
                    status.text = "فشل الاتصال: $message"
                    queueSummary.text = "تعذر تحديث الطلبات؛ البيانات السابقة غير معروضة."
                }
            }
        }.start()
    }

    companion object {
        private const val REQUEST_NOTIFICATIONS = 8801
        private const val REQUEST_SCREEN_CAPTURE = 8802
        private const val REQUEST_PERMISSION_DASHBOARD = 8803
    }
}

