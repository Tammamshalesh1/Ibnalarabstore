package net.ibnalarabstore.yaahlanagent

import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.app.NotificationManager
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.IntentFilter
import android.os.Environment
import android.widget.Toast
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import android.net.ConnectivityManager
import android.net.Uri
import android.media.projection.MediaProjectionManager
import android.content.ContentResolver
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

class MainActivity : ComponentActivity() {
    private lateinit var status: TextView
    private lateinit var screenSummary: TextView
    private lateinit var ocrSummary: TextView
    private lateinit var tokenInput: EditText
    private lateinit var queueSummary: TextView
    private lateinit var monitorStatus: TextView
    private lateinit var learningSummary: TextView
    private lateinit var trainingRecordingStatus: TextView
    private lateinit var trainingStopStatus: TextView
    private lateinit var trainingImportStatus: TextView
    private lateinit var trainingAnalysisStatus: TextView
    private lateinit var trainingArchiveStatus: TextView
    private lateinit var trainingBackupStatus: TextView
    private lateinit var permissionsSummary: TextView
    private var pendingPermissionGroupLabel: String = ""
    private var pendingLearningBackupPassphrase: String? = null

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density + 0.5f).toInt()

    private lateinit var pageContainer: LinearLayout
    private lateinit var drawerPanel: LinearLayout
    private lateinit var navigationHistory: NavigationHistory
    private var updateDownloadId: Long = -1L
    private var updateStatusView: TextView? = null
    private var updateActionButton: Button? = null
    private var updateApkUrl: String? = null
    private var updateApkFileName: String = "IbnAlArab-Yaahlan-Agent-update.apk"
    private val updatePrefs by lazy { getSharedPreferences("agent_updates", MODE_PRIVATE) }
    private val downloadCompleteReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val completedId = intent?.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L) ?: -1L
            if (completedId == updateDownloadId && completedId != -1L) openDownloadedUpdate(completedId)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = handleSystemBack()
        })
        updateDownloadId = updatePrefs.getLong("download_id", -1L)
        androidx.core.content.ContextCompat.registerReceiver(
            this, downloadCompleteReceiver, IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE),
            androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED
        )
        val shell = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(android.graphics.Color.rgb(246, 247, 249))
        }
        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(8), dp(12), dp(8))
            minimumHeight = dp(64)
            setBackgroundColor(android.graphics.Color.rgb(20, 29, 43))
        }
        val menuButton = Button(this).apply {
            text = "☰"
            textSize = 26f
            isAllCaps = false
            gravity = Gravity.CENTER
            minWidth = dp(48)
            minHeight = dp(48)
            setPadding(dp(4), dp(4), dp(4), dp(4))
            setTextColor(android.graphics.Color.WHITE)
            setBackgroundColor(android.graphics.Color.TRANSPARENT)
            contentDescription = "فتح القائمة الجانبية"
            setOnClickListener {
                val opening = drawerPanel.visibility != android.view.View.VISIBLE
                drawerPanel.visibility = if (opening) android.view.View.VISIBLE else android.view.View.GONE
                contentDescription = if (opening) "إغلاق القائمة الجانبية" else "فتح القائمة الجانبية"
                isSelected = opening
            }
        }
        toolbar.addView(menuButton, LinearLayout.LayoutParams(dp(56), dp(56)))
        toolbar.addView(TextView(this).apply {
            text = "وسيط ياأهلان  |  ابن العرب ستور"
            textSize = 18f
            setTextColor(android.graphics.Color.WHITE)
            gravity = Gravity.CENTER_VERTICAL
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        shell.addView(toolbar)

        drawerPanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(10), dp(14), dp(10))
            setBackgroundColor(android.graphics.Color.rgb(232, 237, 243))
            visibility = android.view.View.GONE
        }
        fun addDrawerItem(name: String, subtitle: String, action: () -> Unit) {
            val item = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(14), dp(10), dp(14), dp(10))
                setBackgroundColor(android.graphics.Color.WHITE)
                isClickable = true
                isFocusable = true
                setOnClickListener {
                    drawerPanel.visibility = android.view.View.GONE
                    action()
                }
            }
            item.addView(TextView(this).apply { text = name; textSize = 16f; setTextColor(android.graphics.Color.rgb(25, 40, 58)) })
            item.addView(TextView(this).apply { text = subtitle; textSize = 12f; setTextColor(android.graphics.Color.DKGRAY) })
            val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            lp.bottomMargin = dp(7)
            drawerPanel.addView(item, lp)
        }

        // واجهات التطبيق الثلاث: المراقبة، التعلّم، والاختبار/ربط الرمز.
        addDrawerItem("الرئيسية", "لوحة حالة الوكيل والطابور") { showPage("الرئيسية") }
        addDrawerItem("المراقبة", "مراقبة الطلبات ونتائج التنفيذ") { showPage("الطلبات والتنفيذ") }
        addDrawerItem("التعلّم", "فهم الشاشة وذاكرة التعلّم المحلي") { showPage("الذكاء والتعلّم") }
        addDrawerItem("الاختبار والربط", "اختبار الاتصال وإضافة رمز الربط") { showPage("الاتصال والأمان") }

        val settingsHeading = TextView(this).apply {
            text = "إعدادات الهاتف — تفتح مباشرة في Android"
            textSize = 13f
            setPadding(dp(8), dp(12), dp(8), dp(8))
            setTextColor(android.graphics.Color.DKGRAY)
        }
        drawerPanel.addView(settingsHeading)
        addDrawerItem("معلومات التطبيق والصلاحيات", "فتح صفحة معلومات هذا التطبيق في الهاتف") { openNativeAppPermissions() }
        addDrawerItem("إمكانية الوصول", "فتح إعدادات إمكانية الوصول في Android") {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }
        addDrawerItem("الإشعارات", "فتح إعدادات إشعارات هذا التطبيق في Android") {
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            runCatching { startActivity(intent) }.onFailure { openNativeAppPermissions() }
        }
        addDrawerItem("الظهور فوق التطبيقات", "فتح إذن الظهور فوق التطبيقات في Android") { openOverlayPermissionSettings() }
        addDrawerItem("السماح بالعمل دون تحسين البطارية", "فتح إعدادات استثناء البطارية في Android") { requestBatteryExemption() }
        addDrawerItem("بيانات الخلفية", "فتح إعدادات بيانات التطبيق في Android") { openBackgroundDataSettings() }
        addDrawerItem("التشغيل بالخلفية والتشغيل التلقائي", "فتح إعدادات التطبيق الأصلية في الهاتف") { openAppSystemSettings() }
        addDrawerItem("الوصول إلى كل الملفات", "فتح إذن إدارة الملفات في Android") {
            openSpecialPermissionSettings(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, 30, true)
        }
        addDrawerItem("إدارة الوسائط", "فتح إذن إدارة الوسائط في Android") {
            openSpecialPermissionSettings(Settings.ACTION_REQUEST_MANAGE_MEDIA, 31, true)
        }
        addDrawerItem("تعديل إعدادات النظام", "فتح إذن تعديل إعدادات النظام في Android") {
            openSpecialPermissionSettings(Settings.ACTION_MANAGE_WRITE_SETTINGS, 23, true)
        }
        addDrawerItem("المنبهات الدقيقة", "فتح إذن جدولة المنبهات الدقيقة في Android") {
            openSpecialPermissionSettings(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, 31, true)
        }
        addDrawerItem("الوصول إلى وضع عدم الإزعاج", "فتح إعدادات سياسة الإشعارات في Android") {
            openSpecialPermissionSettings(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS, 23, false)
        }
        addDrawerItem("إحصاءات استخدام التطبيقات", "فتح إعدادات الوصول إلى بيانات الاستخدام في Android") {
            openSpecialPermissionSettings(Settings.ACTION_USAGE_ACCESS_SETTINGS, 21, false)
        }
        addDrawerItem("تثبيت تطبيقات من هذا المصدر", "فتح إذن تثبيت التطبيقات لهذا التطبيق في Android") {
            openSpecialPermissionSettings(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, 26, true)
        }
        addDrawerItem("إشعارات ملء الشاشة", "فتح إعداد إذن إشعارات ملء الشاشة في Android") {
            openSpecialPermissionSettings(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, 34, true)
        }
        shell.addView(drawerPanel)

        pageContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(18, 18, 18, 28)
        }
        val scroll = ScrollView(this).apply { addView(pageContainer) }
        shell.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(shell)
        navigationHistory = NavigationHistory()
        showPage("الرئيسية")
    }

    private fun showPage(page: String, addToHistory: Boolean = true) {
        if (!navigationHistory.navigate(page, addToHistory)) {
            drawerPanel.visibility = android.view.View.GONE
            return
        }
        drawerPanel.visibility = android.view.View.GONE
        pageContainer.removeAllViews()
        pageContainer.addView(TextView(this).apply {
            text = page
            textSize = 23f
            setTextColor(android.graphics.Color.rgb(20, 37, 56))
            setPadding(0, 0, 0, 5)
        })
        when (page) {
            "الرئيسية" -> buildHomePage()
            "الطلبات والتنفيذ" -> buildOrdersPage()
            "الذكاء والتعلّم" -> buildLearningPage()
            "الاتصال والأمان" -> buildConnectionPage()
            "التحديثات" -> buildUpdatesPage()
            "سياسة الخصوصية" -> buildPrivacyPage()
            "من نحن" -> buildAboutPage()
        }
        refreshStatus()
    }

    private fun handleSystemBack() {
        if (::drawerPanel.isInitialized && drawerPanel.visibility == android.view.View.VISIBLE) {
            drawerPanel.visibility = android.view.View.GONE
            return
        }
        if (!::navigationHistory.isInitialized) {
            finish()
            return
        }
        val previousPage = navigationHistory.goBack()
        if (previousPage != null) {
            showPage(previousPage, addToHistory = false)
            return
        }
        if (navigationHistory.currentPage != "الرئيسية") {
            showPage("الرئيسية", addToHistory = false)
            return
        }
        finish()
    }

    private fun pageIntro(value: String) {
        pageContainer.addView(TextView(this).apply {
            text = value
            textSize = 14f
            setTextColor(android.graphics.Color.rgb(83, 96, 110))
            setPadding(0, 5, 0, 16)
        })
    }

    private fun pageSection(value: String) {
        pageContainer.addView(TextView(this).apply {
            text = value
            textSize = 17f
            setTextColor(android.graphics.Color.rgb(29, 54, 79))
            setPadding(0, 18, 0, 7)
        })
    }

    private fun pageButton(value: String, action: () -> Unit) {
        val button = Button(this).apply {
            text = value
            textSize = 14f
            isAllCaps = false
            setOnClickListener { action() }
        }
        val lp = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        lp.bottomMargin = 7
        pageContainer.addView(button, lp)
    }

    private fun pageInfo(value: String) {
        pageContainer.addView(TextView(this).apply {
            text = value
            textSize = 14f
            setTextColor(android.graphics.Color.rgb(48, 61, 75))
            setPadding(0, 8, 0, 12)
        })
    }

    private fun buildHomePage() {
        pageIntro("روبوت تنفيذ أوامر الشحن لمتجر ابن العرب ستور عبر حساب الوكالة المخصص في Yaahlan.")
        status = TextView(this).apply { textSize = 15f; setPadding(0, 10, 0, 12) }
        queueSummary = TextView(this).apply { textSize = 14f; setPadding(0, 8, 0, 12); text = "لم تتم قراءة تفاصيل الطابور بعد." }
        monitorStatus = TextView(this).apply { textSize = 14f; setPadding(0, 8, 0, 12); text = PhoneQueueMonitorService.lastStatus }
        pageSection("حالة الوكيل")
        pageContainer.addView(status)
        pageContainer.addView(monitorStatus)
        pageSection("ملخص الطلبات")
        pageContainer.addView(queueSummary)
        pageButton("تحديث حالة الاتصال والطابور") { refreshStatus(); refreshQueueCount() }
        pageButton("فتح قسم الطلبات والتنفيذ") { showPage("الطلبات والتنفيذ") }
    }

    private fun buildOrdersPage() {
        pageIntro("إدارة استقبال أوامر الشحن من خادم المتجر ومراقبة الوكيل. لا يُعد استلام الطلب دليلاً على اكتمال التحويل؛ يجب التحقق من نتيجة Yaahlan.")
        monitorStatus = TextView(this).apply { textSize = 14f; setPadding(0, 8, 0, 12); text = PhoneQueueMonitorService.lastStatus }
        queueSummary = TextView(this).apply { textSize = 14f; setPadding(0, 8, 0, 12); text = "لم تتم قراءة تفاصيل الطابور بعد." }
        pageSection("حالة المراقبة")
        pageContainer.addView(monitorStatus)
        pageSection("الطلبات")
        pageContainer.addView(queueSummary)
        pageButton("بدء مراقبة وتنفيذ طلبات ياهلا تلقائياً") { requestAndStartQueueMonitoring() }
        pageButton("إيقاف مراقبة الطلبات") {
            stopService(Intent(this, PhoneQueueMonitorService::class.java))
            monitorStatus.text = "تم طلب إيقاف المراقبة."
            if (::status.isInitialized) status.text = "المراقبة متوقفة."
        }
        pageButton("عرض الطلبات المنتظرة") { refreshQueueCount() }
        pageInfo("ضوابط التنفيذ: لا يُعتمد نجاح الضغط وحده. يجب التحقق من المستلم والكمية وظهور العملية في سجل الماسات. عند النتيجة الملتبسة يتوقف الوكيل للمراجعة ولا يعيد التحويل تلقائياً.")
    }

    private fun buildLearningPage() {
        pageIntro("يعتمد الوكيل على فهم الواجهة وقراءة النصوص والتعلّم المحلي لتحسين التنقل. لا تحذف بيانات التعلّم عند تحديث التطبيق.")
        screenSummary = TextView(this).apply { textSize = 14f; setPadding(0, 8, 0, 12) }
        learningSummary = TextView(this).apply { textSize = 14f; setPadding(0, 8, 0, 12) }
        ocrSummary = TextView(this).apply { textSize = 14f; setPadding(0, 8, 0, 12) }
        pageSection("فهم الشاشة")
        pageContainer.addView(screenSummary)
        pageContainer.addView(ocrSummary)
        pageSection("ذاكرة التعلّم المحلي")
        pageContainer.addView(learningSummary)
        pageButton("تعليم أو تصحيح الواجهة الحالية") { showUiLearningChoices() }
        pageSection("التعلّم المباشر من خطواتك داخل يا أهلان")
        pageInfo("ابدأ جلسة التعلّم ثم انتقل إلى تطبيق يا أهلان ونفّذ خطوة الشحن يدوياً. يسجل التطبيق ترتيب النقر والتركيز وتغيّر حقول الإدخال ومعرّفات عناصر الواجهة فقط. لا يحفظ رقم اللاعب أو كمية الماسات أو أي نص تكتبه أو كلمات مرور. أوقف الجلسة بعد إكمال الخطوات؛ وتبقى المعرفة محفوظة محلياً للمراجعة والتحسين، ولا تُنفذ أي عملية شحن من التسجيل وحده.")
        val actionLearningStatus = trainingStatusView(VideoLearningArchive.lastActionLearningSummary(this))
        pageContainer.addView(actionLearningStatus)
        pageButton("بدء تعلّم الخطوات اليدوية") {
            if (!YaahlanAccessibilityService.isRunning) {
                actionLearningStatus.text = "فعّل خدمة إمكانية الوصول أولاً من إعدادات أندرويد."
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            } else {
                try {
                    val id = VideoLearningArchive.beginActionLearningSession(this)
                    actionLearningStatus.text = "جلسة التعلّم نشطة ($id). افتح يا أهلان ونفّذ التسلسل اليدوي مرة واحدة، ثم ارجع واضغط إيقاف وحفظ."
                } catch (error: Exception) {
                    actionLearningStatus.text = error.message ?: "تعذر بدء جلسة التعلّم."
                }
            }
        }
        pageButton("إيقاف التعلّم وحفظ الخطوات") {
            val count = VideoLearningArchive.stopActionLearningSession(this)
            actionLearningStatus.text = when {
                count > 0 -> VideoLearningArchive.lastActionLearningSummary(this) + "\n\nتم حفظ $count حدث واجهة محلياً. لم تُحفظ قيم الحقول أو بيانات اللاعب. أصبحت معرّفات العناصر المؤهلة متاحة كمحددات مساعدة، ولا تُستخدم إلا بعد مطابقتها مع شجرة الواجهة الحالية."
                count == 0 -> "لا توجد جلسة تعلّم مباشر نشطة."
                else -> "الجلسة الحالية لتسجيل فيديو؛ أوقف تسجيل الفيديو من زر إيقاف التسجيل المخصص له."
            }
        }
        pageSection("التعلّم من فيديو الشاشة")
        pageInfo("سجّل خطواتك داخل تطبيق Yaahlan، ثم أوقف التسجيل وأرسل الفيديو للتحليل المحلي. تُحفظ كل جلسة منفصلة، وتُكتشف النسخ المكررة ببصمة الملف، ولا تُستبدل أي معرفة سابقة.")
        pageButton("بدء تسجيل شاشة الهاتف") { requestTrainingScreenRecording() }
        trainingRecordingStatus = trainingStatusView("لم يبدأ التسجيل بعد.")
        pageContainer.addView(trainingRecordingStatus)
        pageButton("إيقاف التسجيل وحفظ الفيديو") { stopTrainingScreenRecording() }
        trainingStopStatus = trainingStatusView("لم يتم طلب إيقاف التسجيل بعد.")
        pageContainer.addView(trainingStopStatus)
        pageButton("اختيار فيديو من الهاتف") { chooseTrainingVideo() }
        trainingImportStatus = trainingStatusView("لم يتم اختيار فيديو بعد.")
        pageContainer.addView(trainingImportStatus)
        pageButton("إرسال الفيديوهات الجديدة إلى الذكاء") { analyzeTrainingVideos() }
        trainingAnalysisStatus = trainingStatusView("لا يوجد تحليل جارٍ حالياً.")
        pageContainer.addView(trainingAnalysisStatus)
        trainingArchiveStatus = trainingStatusView(VideoLearningArchive.allRecordDetails(this))
        pageContainer.addView(trainingArchiveStatus)
        pageSection("حماية بيانات التعلّم")
        pageInfo("أنشئ نسخة احتياطية مشفّرة بكلمة حماية، تحفظ ذاكرة الواجهات وسجل جلسات التدريب وفيديوهاتها الأصلية مع بصمات SHA-256. الاستعادة مخصصة للتثبيت الجديد ذي الذاكرة الفارغة، وترفض الكتابة فوق أي تعلّم موجود.")
        pageButton("تصدير نسخة احتياطية كاملة لبيانات التعلّم") { exportLearningBackup() }
        pageButton("استعادة نسخة احتياطية على تثبيت جديد") { confirmLearningRestore() }
        trainingBackupStatus = trainingStatusView("لم يتم إنشاء نسخة احتياطية أو استعادة بيانات بعد.")
        pageContainer.addView(trainingBackupStatus)
    }

    private fun buildConnectionPage() {
        pageIntro("اربط هذا الهاتف بوكيل متجر ابن العرب ستور باستخدام رمز الاتصال المخصص. يُحفظ الرمز محلياً بطريقة آمنة ولا تعرضه للآخرين.")
        pageSection("رمز اتصال الوكيل")
        tokenInput = EditText(this).apply {
            hint = "أدخل الرمز يدوياً"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            isSingleLine = true
            textSize = 14f
        }
        pageContainer.addView(tokenInput, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        pageButton("اختبار الاتصال وحفظ الرمز بأمان") { testAndSaveCredential() }
        pageButton("مسح رمز الاتصال المحفوظ") {
            AgentCredentialStore.clear(this)
            tokenInput.text.clear()
            if (::status.isInitialized) status.text = "تم مسح بيانات الاتصال المحفوظة من التطبيق."
            if (::queueSummary.isInitialized) queueSummary.text = "تم إخفاء بيانات الطابور من الشاشة."
        }
        pageSection("صيانة التطبيق")
        pageButton("مسح ذاكرة التخزين المؤقت للوكيل") { confirmClearAgentCache() }
        pageInfo("لا يمسح هذا الإجراء ذاكرة التعلّم الدائمة. تجنب مشاركة رمز الاتصال أو لقطات الشاشة التي قد تحتوي على بيانات حساسة.")
    }

    private fun buildUpdatesPage() {
        val currentVersion = try { packageManager.getPackageInfo(packageName, 0).versionName ?: "غير معروف" } catch (_: Exception) { "غير معروف" }
        pageIntro("تحديثات وسيط ياأهلان الرسمية لمتجر ابن العرب ستور. اضغط للتحقق من وجود إصدار أحدث، ثم نزّله وثبّته بموافقتك.")
        pageSection("الإصدار المثبّت")
        pageInfo("الإصدار الحالي: $currentVersion")
        updateStatusView = TextView(this).apply {
            text = "اضغط على زر التحقق لمعرفة ما إذا كان هناك تحديث جديد."
            textSize = 14f
            setTextColor(android.graphics.Color.rgb(48, 61, 75))
            setPadding(0, 8, 0, 12)
        }
        pageContainer.addView(updateStatusView)
        pageSection("إدارة التحديث")
        pageButton("التحقق من وجود تحديث") { checkForAgentUpdate() }
        updateActionButton = Button(this).apply {
            text = "تنزيل وتثبيت التحديث"
            isAllCaps = false
            isEnabled = false
            setOnClickListener { downloadAndInstallUpdate() }
        }
        pageContainer.addView(updateActionButton)
        pageInfo("يتم فحص ملف الإصدار من خادم التحديثات الرسمي على Firebase Hosting. عند توفر إصدار أحدث، ينزّله التطبيق ويفتح مثبت Android؛ ويظل التثبيت النهائي بموافقتك.")
    }

    private fun checkForAgentUpdate() {
        updateStatusView?.text = "جارٍ الاتصال بخادم التحديثات والتحقق..."
        updateActionButton?.isEnabled = false
        Thread {
            var connection: HttpURLConnection? = null
            try {
                val manifestUrl = "https://ibnalarabstore-agent-updates.web.app/agent/update.json?check=${System.currentTimeMillis()}"
                connection = (URL(manifestUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 15000
                    readTimeout = 15000
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty("Cache-Control", "no-cache")
                    setRequestProperty("Pragma", "no-cache")
                    setRequestProperty("User-Agent", "IbnAlArabStore-Yaahlan-Agent")
                }
                if (connection.responseCode != HttpURLConnection.HTTP_OK) {
                    throw IllegalStateException("HTTP ${connection.responseCode}")
                }
                val manifest = connection.inputStream.bufferedReader().use { it.readText() }.let(::JSONObject)
                val remoteCode = manifest.optInt("versionCode", -1)
                val remoteVersion = manifest.optString("versionName", "").trim()
                val remotePackage = manifest.optString("packageName", "").trim()
                val apkUrl = manifest.optString("apkUrl", "").trim()
                val expectedHost = "ibnalarabstore-agent-updates.web.app"
                val parsedApkUrl = runCatching { Uri.parse(apkUrl) }.getOrNull()
                if (remotePackage != packageName) throw IllegalStateException("packageName mismatch")
                if (remoteCode <= 0 || remoteVersion.isBlank()) throw IllegalStateException("بيانات الإصدار غير صالحة")
                if (parsedApkUrl?.scheme != "https" || parsedApkUrl.host != expectedHost || !parsedApkUrl.path.orEmpty().startsWith("/agent/")) {
                    throw IllegalStateException("رابط APK غير موثوق")
                }
                val currentInfo = packageManager.getPackageInfo(packageName, 0)
                val currentCode = if (android.os.Build.VERSION.SDK_INT >= 28) currentInfo.longVersionCode.toInt() else currentInfo.versionCode
                val currentVersion = currentInfo.versionName ?: "0.0.0"
                runOnUiThread {
                    if (remoteCode > currentCode) {
                        updateApkUrl = apkUrl
                        updateApkFileName = "IbnAlArab-Yaahlan-Agent-v${remoteVersion.replace(Regex("[^A-Za-z0-9._-]"), "_")}.apk"
                        val notes = manifest.optString("releaseNotes", "").trim()
                        updateStatusView?.text = "يتوفر تحديث جديد: $remoteVersion (رقم $remoteCode). الإصدار المثبّت: $currentVersion. ${if (notes.isNotBlank()) notes else "اضغط تنزيل وتثبيت التحديث للمتابعة."}"
                        updateActionButton?.isEnabled = true
                    } else {
                        updateApkUrl = null
                        updateStatusView?.text = "أنت تستخدم أحدث إصدار منشور حالياً ($currentVersion)."
                        updateActionButton?.isEnabled = false
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    updateApkUrl = null
                    updateStatusView?.text = "تعذر التحقق من التحديثات. تحقق من الإنترنت أو بيانات الإصدار. (${e.message ?: e.javaClass.simpleName})"
                    updateActionButton?.isEnabled = false
                }
            } finally {
                connection?.disconnect()
            }
        }.start()
    }

    private fun compareVersions(remote: String, local: String): Int {
        fun parts(value: String) = Regex("\\d+").findAll(value).map { it.value.toIntOrNull() ?: 0 }.toList()
        val a = parts(remote)
        val b = parts(local)
        for (i in 0 until maxOf(a.size, b.size)) {
            val av = a.getOrElse(i) { 0 }
            val bv = b.getOrElse(i) { 0 }
            if (av != bv) return av.compareTo(bv)
        }
        return 0
    }

    private fun downloadAndInstallUpdate() {
        val url = updateApkUrl ?: return
        try {
            val request = DownloadManager.Request(Uri.parse(url)).apply {
                setTitle("تحديث وسيط ياأهلان")
                setDescription("جارٍ تنزيل تحديث ابن العرب ستور")
                setMimeType("application/vnd.android.package-archive")
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, updateApkFileName)
                setAllowedOverMetered(true)
                setAllowedOverRoaming(false)
            }
            val manager = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
            updateDownloadId = manager.enqueue(request)
            updatePrefs.edit().putLong("download_id", updateDownloadId).apply()
            updateStatusView?.text = "بدأ تنزيل التحديث. سيظهر إشعار عند اكتمال التنزيل، ثم يفتح مثبت Android."
            updateActionButton?.isEnabled = false
            Toast.makeText(this, "بدأ تنزيل التحديث", Toast.LENGTH_LONG).show()
        } catch (e: Exception) {
            updateStatusView?.text = "تعذر بدء تنزيل التحديث: ${e.message ?: "خطأ غير معروف"}"
        }
    }

    private fun openDownloadedUpdate(downloadId: Long) {
        try {
            val manager = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
            val query = DownloadManager.Query().setFilterById(downloadId)
            manager.query(query).use { cursor ->
                if (!cursor.moveToFirst()) return
                val statusIndex = cursor.getColumnIndex(DownloadManager.COLUMN_STATUS)
                if (statusIndex < 0 || cursor.getInt(statusIndex) != DownloadManager.STATUS_SUCCESSFUL) {
                    updateStatusView?.text = "فشل تنزيل التحديث. يمكنك إعادة المحاولة من صفحة التحديثات."
                    return
                }
            }
            val apkUri = manager.getUriForDownloadedFile(downloadId) ?: return
            val installIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(apkUri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            startActivity(installIntent)
        } catch (e: Exception) {
            updateStatusView?.text = "اكتمل التنزيل. افتح إشعار التنزيل لتثبيت الملف، وتأكد من السماح بالتثبيت من هذا المصدر."
        }
    }

    override fun onDestroy() {
        try { unregisterReceiver(downloadCompleteReceiver) } catch (_: Exception) { }
        super.onDestroy()
    }

    private fun buildPrivacyPage() {
        pageIntro("ملف سياسة الخصوصية المرفق مع التطبيق.")
        pageInfo(assets.open("privacy_policy_ar.txt").bufferedReader(Charsets.UTF_8).use { it.readText() })
    }

    private fun buildAboutPage() {
        pageIntro("ملف التعريف بالجهة المشغّلة ومهمة التطبيق.")
        pageInfo(assets.open("about_ar.txt").bufferedReader(Charsets.UTF_8).use { it.readText() })
    }

    override fun onResume() {
        super.onResume()
        if (::status.isInitialized) refreshStatus()
    }

    private fun refreshStatus() {
        if (::status.isInitialized) status.text = if (YaahlanAccessibilityService.isRunning) {
            "حالة الشاشة: خدمة إمكانية الوصول متصلة؛ يمكن للوكيل تنفيذ الطلبات بعد التحقق."
        } else {
            "حالة الشاشة: خدمة المراقبة غير مفعّلة."
        }
        if (::screenSummary.isInitialized) screenSummary.text = "قراءة الشاشة: " + YaahlanAccessibilityService.latestUiSummary
        if (::ocrSummary.isInitialized) ocrSummary.text = YaahlanAccessibilityService.latestOcrSummary
        if (::monitorStatus.isInitialized) {
            monitorStatus.text = PhoneQueueMonitorService.lastStatus
        }
        if (::learningSummary.isInitialized) {
            learningSummary.text = LocalUiLearningStore.currentSummary(this)
        }
        if (::monitorStatus.isInitialized) {
            monitorStatus.text = PhoneQueueMonitorService.lastStatus + "\n" + backgroundPermissionSummary()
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
            "فئات الأذونات الأخرى معلنة ويمكنك طلبها يدويًا من الأزرار أدناه. قد يمنع Android منح بعض الصلاحيات المقيّدة، أو يطلب دورًا خاصًا أو موافقة من النظام."
    }

    private fun addPermissionControls(root: LinearLayout) {
        fun heading(label: String) {
            root.addView(TextView(this).apply {
                text = label
                textSize = 16f
                setPadding(0, 16, 0, 4)
            })
        }
        fun permissionButton(label: String, group: String, vararg permissions: String) {
            root.addView(Button(this).apply {
                text = label
                setOnClickListener { requestPermissionGroup(group, *permissions) }
            })
        }
        fun settingsButton(label: String, action: String, minSdk: Int = 0, packageUri: Boolean = false) {
            root.addView(Button(this).apply {
                text = label
                setOnClickListener { openSpecialPermissionSettings(action, minSdk, packageUri) }
            })
        }

        heading("أذونات Android العادية")
        root.addView(Button(this).apply {
            text = "فتح معلومات التطبيق الأصلية — أذونات التطبيق"
            setOnClickListener { openNativeAppPermissions() }
        })
        permissionButton("الموقع أثناء الاستخدام", "الموقع", android.Manifest.permission.ACCESS_COARSE_LOCATION, android.Manifest.permission.ACCESS_FINE_LOCATION)
        permissionButton("الموقع في الخلفية — بعد منح الموقع أثناء الاستخدام", "الموقع بالخلفية", android.Manifest.permission.ACCESS_BACKGROUND_LOCATION)
        permissionButton("الملفات والصور والفيديو والصوت", "الملفات والوسائط", android.Manifest.permission.READ_EXTERNAL_STORAGE, android.Manifest.permission.READ_MEDIA_IMAGES, android.Manifest.permission.READ_MEDIA_VIDEO, android.Manifest.permission.READ_MEDIA_AUDIO, android.Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED, android.Manifest.permission.ACCESS_MEDIA_LOCATION)
        permissionButton("الهاتف وحالة الشريحة وإجراء المكالمات", "الهاتف", android.Manifest.permission.READ_PHONE_STATE, android.Manifest.permission.READ_PHONE_NUMBERS, android.Manifest.permission.CALL_PHONE, android.Manifest.permission.ANSWER_PHONE_CALLS)
        permissionButton("سجل المكالمات والبريد الصوتي", "سجل المكالمات", android.Manifest.permission.READ_CALL_LOG, android.Manifest.permission.WRITE_CALL_LOG, android.Manifest.permission.ADD_VOICEMAIL, android.Manifest.permission.USE_SIP)
        permissionButton("الرسائل النصية ورسائل الوسائط SMS/MMS", "الرسائل", android.Manifest.permission.SEND_SMS, android.Manifest.permission.RECEIVE_SMS, android.Manifest.permission.READ_SMS, android.Manifest.permission.RECEIVE_MMS, android.Manifest.permission.RECEIVE_WAP_PUSH)
        permissionButton("جهات الاتصال والحسابات", "جهات الاتصال", android.Manifest.permission.READ_CONTACTS, android.Manifest.permission.WRITE_CONTACTS, android.Manifest.permission.GET_ACCOUNTS)
        permissionButton("الكاميرا", "الكاميرا", android.Manifest.permission.CAMERA)
        permissionButton("الميكروفون وتسجيل الصوت", "الميكروفون", android.Manifest.permission.RECORD_AUDIO)
        permissionButton("التقويم والمواعيد", "التقويم", android.Manifest.permission.READ_CALENDAR, android.Manifest.permission.WRITE_CALENDAR)
        permissionButton("الأجهزة القريبة والبلوتوث وWi-Fi", "الأجهزة القريبة", android.Manifest.permission.BLUETOOTH_SCAN, android.Manifest.permission.BLUETOOTH_CONNECT, android.Manifest.permission.BLUETOOTH_ADVERTISE, android.Manifest.permission.NEARBY_WIFI_DEVICES, android.Manifest.permission.UWB_RANGING)
        permissionButton("النشاط البدني ومستشعرات الجسم", "النشاط والمستشعرات", android.Manifest.permission.ACTIVITY_RECOGNITION, android.Manifest.permission.BODY_SENSORS)
        permissionButton("مستشعرات الجسم في الخلفية", "مستشعرات الخلفية", android.Manifest.permission.BODY_SENSORS_BACKGROUND)

        heading("أذونات الوصول الخاص في إعدادات Android")
        root.addView(TextView(this).apply {
            text = "هذه الصلاحيات تفتح صفحات نظام منفصلة عن صفحة أذونات التطبيق العادية. وقد تبقى بعض الصلاحيات الحساسة مثل SMS وسجل المكالمات أو بعض صلاحيات الخلفية محظورة بقرار من Android أو الشركة المصنّعة."
            textSize = 13f
            setPadding(0, 0, 0, 8)
        })
        settingsButton("الوصول إلى كل الملفات", Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, 30, true)
        settingsButton("السماح بإدارة الوسائط", Settings.ACTION_REQUEST_MANAGE_MEDIA, 31)
        settingsButton("تعديل إعدادات النظام", Settings.ACTION_MANAGE_WRITE_SETTINGS, 23, true)
        settingsButton("جدولة المنبهات الدقيقة", Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, 31, true)
        settingsButton("الوصول إلى وضع عدم الإزعاج", Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS, 23)
        settingsButton("الوصول إلى إحصاءات استخدام التطبيقات", Settings.ACTION_USAGE_ACCESS_SETTINGS, 21)
        settingsButton("السماح بتثبيت تطبيقات من هذا المصدر", Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, 26, true)
        settingsButton("السماح بإشعارات ملء الشاشة", Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, 34, true)
    }

    private fun isPermissionAvailable(permission: String): Boolean {
        val sdk = android.os.Build.VERSION.SDK_INT
        return when (permission) {
            android.Manifest.permission.ACCESS_BACKGROUND_LOCATION -> sdk >= 29
            android.Manifest.permission.READ_EXTERNAL_STORAGE -> sdk <= 32
            android.Manifest.permission.WRITE_EXTERNAL_STORAGE -> sdk <= 28
            android.Manifest.permission.ACCESS_MEDIA_LOCATION -> sdk >= 29
            android.Manifest.permission.READ_MEDIA_IMAGES,
            android.Manifest.permission.READ_MEDIA_VIDEO,
            android.Manifest.permission.READ_MEDIA_AUDIO -> sdk >= 33
            android.Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED -> sdk >= 34
            android.Manifest.permission.READ_PHONE_NUMBERS,
            android.Manifest.permission.ANSWER_PHONE_CALLS -> sdk >= 26
            android.Manifest.permission.BLUETOOTH_SCAN,
            android.Manifest.permission.BLUETOOTH_CONNECT,
            android.Manifest.permission.BLUETOOTH_ADVERTISE,
            android.Manifest.permission.UWB_RANGING -> sdk >= 31
            android.Manifest.permission.NEARBY_WIFI_DEVICES,
            android.Manifest.permission.BODY_SENSORS_BACKGROUND -> sdk >= 33
            android.Manifest.permission.ACTIVITY_RECOGNITION -> sdk >= 29
            android.Manifest.permission.POST_NOTIFICATIONS -> sdk >= 33
            else -> true
        }
    }

    private fun requestPermissionGroup(label: String, vararg permissions: String) {
        if (label == "الموقع بالخلفية" && android.os.Build.VERSION.SDK_INT >= 29 &&
            checkSelfPermission(android.Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED &&
            checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
        ) {
            status.text = "امنح الموقع أثناء الاستخدام أولًا، ثم اطلب إذن الموقع في الخلفية بشكل منفصل."
            return
        }
        if (label == "مستشعرات الخلفية" && android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.BODY_SENSORS) != PackageManager.PERMISSION_GRANTED
        ) {
            status.text = "امنح إذن مستشعرات الجسم أولًا، ثم اطلب إذن الخلفية بشكل منفصل."
            return
        }
        val available = permissions.filter { isPermissionAvailable(it) }
        val missing = available.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isEmpty()) {
            status.text = "أذونات فئة $label ممنوحة بالفعل أو غير مطلوبة على إصدار Android هذا."
            refreshStatus()
            return
        }
        pendingPermissionGroupLabel = label
        try {
            requestPermissions(missing.toTypedArray(), REQUEST_PERMISSION_GROUP)
        } catch (error: SecurityException) {
            status.text = "رفض Android طلب فئة $label بسبب قيد نظامي: ${error.message ?: "صلاحية مقيّدة"}"
        }
    }

    private fun openNativeAppPermissions() {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:$packageName")
        }
        startActivity(intent)
    }

    private fun openSpecialPermissionSettings(action: String, minSdk: Int, packageUri: Boolean) {
        if (android.os.Build.VERSION.SDK_INT < minSdk) {
            status.text = "هذا الإعداد غير متاح على إصدار Android الموجود في الهاتف."
            return
        }
        val intent = Intent(action)
        if (packageUri) intent.data = Uri.parse("package:$packageName")
        try {
            startActivity(intent)
        } catch (error: Exception) {
            status.text = "لم يستطع Android فتح صفحة هذا الإذن على هذا الجهاز: ${error.message ?: "غير متاح"}"
            runCatching { openNativeAppPermissions() }
        }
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

    private fun backgroundPermissionSummary(): String {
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
            "شاشة المحفظة",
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
        if (requestCode == REQUEST_TRAINING_RECORD) {
            if (resultCode != RESULT_OK || data == null) {
                trainingRecordingStatus.text = "لم تمنح إذن تسجيل الشاشة؛ لم يبدأ التسجيل."
                status.text = "لم تمنح إذن تسجيل الشاشة؛ لم يبدأ التسجيل."
                return
            }
            val recordingIntent = Intent(this, TrainingScreenRecordingService::class.java).apply {
                action = TrainingScreenRecordingService.ACTION_START
                putExtra(TrainingScreenRecordingService.EXTRA_RESULT_CODE, resultCode)
                putExtra(TrainingScreenRecordingService.EXTRA_RESULT_DATA, data)
            }
            try {
                ContextCompat.startForegroundService(this, recordingIntent)
                trainingRecordingStatus.text = "جارٍ بدء خدمة تسجيل الشاشة..."
                awaitTrainingRecordingStarted(0)
                status.text = "جارٍ بدء تسجيل الشاشة؛ انتظر تأكيد حالة التسجيل."
            } catch (e: Exception) {
                trainingRecordingStatus.text = "تعذر بدء التسجيل: " + (e.message ?: e.javaClass.simpleName)
            }
            return
        }
        if (requestCode == REQUEST_LEARNING_BACKUP_EXPORT) {
            if (resultCode != RESULT_OK || data?.data == null) {
                pendingLearningBackupPassphrase = null
                trainingBackupStatus.text = "أُلغيت عملية حفظ النسخة الاحتياطية؛ لم يتم تغيير بيانات التعلّم."
                return
            }
            val passphrase = pendingLearningBackupPassphrase
            pendingLearningBackupPassphrase = null
            if (passphrase == null) { trainingBackupStatus.text = "انتهت جلسة حماية النسخة؛ أعد المحاولة."; return }
            val uri = data.data!!
            trainingBackupStatus.text = "جارٍ إنشاء النسخة الاحتياطية المشفّرة والتحقق من ملفات التدريب..."
            Thread {
                val result = try { LearningDataBackup.exportToUri(this, uri, passphrase) }
                catch (e: Exception) { "تعذر إنشاء النسخة الاحتياطية: " + (e.message ?: e.javaClass.simpleName) }
                runOnUiThread { trainingBackupStatus.text = result; status.text = result }
            }.start()
            return
        }
        if (requestCode == REQUEST_LEARNING_BACKUP_RESTORE) {
            if (resultCode != RESULT_OK || data?.data == null) {
                pendingLearningBackupPassphrase = null
                trainingBackupStatus.text = "أُلغيت الاستعادة؛ لم يتم تغيير بيانات التعلّم."
                return
            }
            val passphrase = pendingLearningBackupPassphrase
            pendingLearningBackupPassphrase = null
            if (passphrase == null) { trainingBackupStatus.text = "لم تُدخل كلمة حماية النسخة؛ أعد المحاولة."; return }
            val uri = data.data!!
            trainingBackupStatus.text = "جارٍ فك تشفير النسخة وفحص سلامة ملفاتها..."
            Thread {
                val result = try { LearningDataBackup.restoreFromUri(this, uri, passphrase) }
                catch (e: Exception) { "تعذرت استعادة النسخة الاحتياطية: " + (e.message ?: e.javaClass.simpleName) }
                runOnUiThread {
                    trainingBackupStatus.text = result
                    trainingArchiveStatus.text = VideoLearningArchive.allRecordDetails(this)
                    learningSummary.text = LocalUiLearningStore.currentSummary(this)
                    status.text = result
                }
            }.start()
            return
        }
        if (requestCode == REQUEST_TRAINING_IMPORT) {
            if (resultCode != RESULT_OK || data?.data == null) {
                trainingImportStatus.text = "لم يتم اختيار فيديو؛ لم يُضف أي ملف إلى الأرشيف."
                return
            }
            if (resultCode == RESULT_OK && data.data != null) {
                val uri = data.data!!
                try {
                    if ((data.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0) {
                        contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                } catch (_: Exception) { /* Providers without persistable grants are copied immediately below. */ }
                Thread {
                    val result = try {
                        val id = VideoLearningArchive.importUri(this, uri)
                        "تم استيراد الفيديو ونسخه إلى مساحة التطبيق.\n" + VideoLearningArchive.describeRecord(this, id)
                    } catch (e: Exception) { "تعذر استيراد الفيديو: " + (e.message ?: e.javaClass.simpleName) }
                    runOnUiThread {
                        trainingImportStatus.text = result
                        trainingArchiveStatus.text = VideoLearningArchive.allRecordDetails(this)
                        status.text = result
                        if (::learningSummary.isInitialized) learningSummary.text = LocalUiLearningStore.currentSummary(this)
                    }
                }.start()
            }
            return
        }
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



    private fun exportLearningBackup() {
        val password = EditText(this).apply {
            hint = "كلمة حماية النسخة (12 حرفاً على الأقل)"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            isSingleLine = true
        }
        val confirmation = EditText(this).apply {
            hint = "أعد كتابة كلمة الحماية"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            isSingleLine = true
        }
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), 0)
            addView(password)
            addView(confirmation)
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("تشفير النسخة الاحتياطية")
            .setMessage("ستُشفّر ذاكرة التعلّم والفيديوهات بتشفير AES-256-GCM. احتفظ بكلمة الحماية؛ لا يمكن استعادة النسخة دونها.")
            .setView(content)
            .setPositiveButton("متابعة", null)
            .setNegativeButton("إلغاء", null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val first = password.text.toString()
                val second = confirmation.text.toString()
                if (first.length < 12 || first != second) {
                    trainingBackupStatus.text = "تأكد من تطابق كلمتي الحماية وأن يكون طولها 12 حرفاً على الأقل."
                    return@setOnClickListener
                }
                pendingLearningBackupPassphrase = first
                password.text.clear()
                confirmation.text.clear()
                dialog.dismiss()
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "application/octet-stream"
                    putExtra(Intent.EXTRA_TITLE, "yaahlan-learning-backup-" + System.currentTimeMillis() + ".yabk")
                }
                try { startActivityForResult(intent, REQUEST_LEARNING_BACKUP_EXPORT) }
                catch (e: Exception) {
                    pendingLearningBackupPassphrase = null
                    trainingBackupStatus.text = "تعذر فتح نافذة حفظ النسخة: " + (e.message ?: e.javaClass.simpleName)
                }
            }
        }
        dialog.show()
    }

    private fun confirmLearningRestore() {
        val password = EditText(this).apply {
            hint = "أدخل كلمة حماية النسخة"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            isSingleLine = true
        }
        AlertDialog.Builder(this)
            .setTitle("استعادة ذاكرة التعلّم")
            .setMessage("الاستعادة مخصصة لتثبيت جديد بذاكرة تعلّم فارغة فقط، وترفض الكتابة فوق أي بيانات موجودة. أدخل كلمة حماية ملف النسخة.")
            .setView(password)
            .setPositiveButton("اختيار النسخة") { _, _ ->
                val passphrase = password.text.toString()
                password.text.clear()
                if (passphrase.length < 12) {
                    trainingBackupStatus.text = "كلمة الحماية غير صالحة."
                    return@setPositiveButton
                }
                pendingLearningBackupPassphrase = passphrase
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "application/octet-stream"
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                try { startActivityForResult(intent, REQUEST_LEARNING_BACKUP_RESTORE) }
                catch (e: Exception) {
                    pendingLearningBackupPassphrase = null
                    trainingBackupStatus.text = "تعذر فتح نافذة اختيار النسخة: " + (e.message ?: e.javaClass.simpleName)
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun trainingStatusView(initialText: String): TextView =
        TextView(this).apply { text = initialText; textSize = 13f; setPadding(dp(8), dp(6), dp(8), dp(10)) }

    private fun requestTrainingScreenRecording() {
        val state = getSharedPreferences("training_recording", MODE_PRIVATE).getString("state", "")
        if (state == "recording" || state == "starting") {
            trainingRecordingStatus.text = "التسجيل يعمل بالفعل."
            return
        }
        trainingRecordingStatus.text = "بانتظار موافقتك على إذن تسجيل الشاشة من Android..."
        val manager = getSystemService(MediaProjectionManager::class.java)
        startActivityForResult(manager.createScreenCaptureIntent(), REQUEST_TRAINING_RECORD)
    }

    private fun stopTrainingScreenRecording() {
        trainingStopStatus.text = "أطلب إيقاف التسجيل، وأتحقق من اكتمال حفظ الملف..."
        try {
            startService(Intent(this, TrainingScreenRecordingService::class.java).setAction(TrainingScreenRecordingService.ACTION_STOP))
            awaitTrainingRecordingSaved(0)
        } catch (e: Exception) {
            trainingStopStatus.text = "تعذر إيقاف التسجيل: " + (e.message ?: e.javaClass.simpleName)
        }
    }

    private fun awaitTrainingRecordingStarted(attempt: Int) {
        android.os.Handler(mainLooper).postDelayed({
            val prefs = getSharedPreferences("training_recording", MODE_PRIVATE)
            when (prefs.getString("state", "")) {
                "recording" -> trainingRecordingStatus.text = "التسجيل يعمل الآن. انتقل إلى Yaahlan ونفّذ الخطوات، ثم ارجع واضغط إيقاف التسجيل وحفظ الفيديو."
                "error" -> trainingRecordingStatus.text = "فشل بدء التسجيل: " + prefs.getString("last_error", "سبب غير معروف")
                else -> if (attempt < 20) awaitTrainingRecordingStarted(attempt + 1)
                    else trainingRecordingStatus.text = "لم يصل تأكيد بدء التسجيل؛ لم أعتبره يعمل."
            }
        }, 300)
    }

    private fun awaitTrainingRecordingSaved(attempt: Int) {
        android.os.Handler(mainLooper).postDelayed({
            val prefs = getSharedPreferences("training_recording", MODE_PRIVATE)
            when (prefs.getString("state", "")) {
                "saved" -> {
                    val id = prefs.getString("last_record_id", "").orEmpty()
                    trainingStopStatus.text = if (id.isNotBlank())
                        "تم إيقاف التسجيل وحفظ الفيديو والتحقق من وجوده في الأرشيف.\n" + VideoLearningArchive.describeRecord(this, id)
                    else "تم الحفظ لكن لم يصل معرّف سجل الفيديو؛ راجع الأرشيف."
                    trainingArchiveStatus.text = VideoLearningArchive.allRecordDetails(this)
                }
                "error" -> trainingStopStatus.text = "فشل حفظ التسجيل: " + prefs.getString("last_error", "سبب غير معروف")
                "not_recording" -> trainingStopStatus.text = "لا يوجد تسجيل نشط لإيقافه."
                else -> if (attempt < 30) awaitTrainingRecordingSaved(attempt + 1)
                    else trainingStopStatus.text = "لم يصل تأكيد الحفظ بعد. لا أعتبر الفيديو محفوظاً حتى يظهر في الأرشيف."
            }
        }, 300)
    }

    private fun chooseTrainingVideo() {
        trainingImportStatus.text = "افتح المعرض واختر ملف فيديو؛ سأتحقق من نسخه إلى أرشيف التعليم بعد الاختيار."
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "video/*"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        }
        try { startActivityForResult(intent, REQUEST_TRAINING_IMPORT) }
        catch (e: Exception) { trainingImportStatus.text = "تعذر فتح منتقي ملفات الفيديو: " + (e.message ?: e.javaClass.simpleName) }
    }

    private fun analyzeTrainingVideos() {
        trainingAnalysisStatus.text = "جارٍ تحليل الفيديوهات الجديدة على الهاتف محلياً..."
        VideoLearningArchive.processPending(this) { result ->
            trainingAnalysisStatus.text = result + "\n\nتفاصيل كل فيديو:\n" + VideoLearningArchive.allRecordDetails(this)
            trainingArchiveStatus.text = VideoLearningArchive.allRecordDetails(this)
            status.text = result
            if (::learningSummary.isInitialized) learningSummary.text = LocalUiLearningStore.currentSummary(this)
        }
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
        permissions: Array<String>,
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
        } else if (requestCode == REQUEST_PERMISSION_GROUP) {
            val granted = grantResults.count { it == PackageManager.PERMISSION_GRANTED }
            val denied = grantResults.size - granted
            status.text = "نتيجة طلب فئة ${pendingPermissionGroupLabel}: مُنح $granted، ورُفض أو قُيّد $denied. يمكنك تغيير الأذونات المتاحة من معلومات التطبيق في Android."
            pendingPermissionGroupLabel = ""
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
        private const val REQUEST_TRAINING_RECORD = 8805
        private const val REQUEST_TRAINING_IMPORT = 8806
        private const val REQUEST_LEARNING_BACKUP_EXPORT = 8807
        private const val REQUEST_LEARNING_BACKUP_RESTORE = 8808
        private const val REQUEST_PERMISSION_DASHBOARD = 8803
        private const val REQUEST_PERMISSION_GROUP = 8804
    }
}

