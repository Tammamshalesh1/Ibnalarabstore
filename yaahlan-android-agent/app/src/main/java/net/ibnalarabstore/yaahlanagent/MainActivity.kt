package net.ibnalarabstore.yaahlanagent

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

class MainActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var screenSummary: TextView
    private lateinit var ocrSummary: TextView
    private lateinit var tokenInput: EditText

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
            text = "إصدار تجريبي آمن — اتصال قراءة فقط. لا يستلم الطلبات للتنفيذ ولا ينفذ تحويلات."
            textSize = 16f
            setPadding(0, 16, 0, 20)
        })

        status = TextView(this).apply {
            textSize = 15f
            setPadding(0, 8, 0, 12)
        }
        root.addView(status)

        root.addView(TextView(this).apply {
            text = "رمز اتصال الوكيل"
            textSize = 15f
        })
        tokenInput = EditText(this).apply {
            hint = "أدخل الرمز يدوياً"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            singleLine = true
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
            text = "قراءة عدد الطلبات المنتظرة"
            setOnClickListener { refreshQueueCount() }
        })
        root.addView(Button(this).apply {
            text = "مسح رمز الاتصال المحفوظ"
            setOnClickListener {
                AgentCredentialStore.clear(this@MainActivity)
                tokenInput.text.clear()
                status.text = "تم مسح بيانات الاتصال المحفوظة من التطبيق."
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
        root.addView(ocrSummary)

        root.addView(Button(this).apply {
            text = "فتح إعدادات إمكانية الوصول"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }
        })
        root.addView(TextView(this).apply {
            text = "الأمان: الاتصال يستخدم HTTPS. يُشفّر الرمز محلياً بمفتاح Android Keystore ولا يظهر في السجلات. قراءة الطابور لا تنفذ claim أو start أو result، ولا تضغط داخل ياهلا شات."
            setPadding(0, 20, 0, 0)
            textSize = 13f
        })

        setContentView(root)
        refreshStatus()
    }

    override fun onResume() {
        super.onResume()
        if (::status.isInitialized) refreshStatus()
    }

    private fun refreshStatus() {
        status.text = if (YaahlanAccessibilityService.isRunning) {
            "حالة الشاشة: خدمة المراقبة تعمل. التنفيذ الحقيقي معطّل."
        } else {
            "حالة الشاشة: خدمة المراقبة غير مفعّلة."
        }
        screenSummary.text = "قراءة الشاشة: " + YaahlanAccessibilityService.latestUiSummary
        ocrSummary.text = YaahlanAccessibilityService.latestOcrSummary
    }

    private fun testAndSaveCredential() {
        val token = tokenInput.text.toString().trim()
        if (token.length < 32) {
            status.text = "أدخل رمز الاتصال الكامل أولاً."
            return
        }
        runQueueRead(token) { count ->
            AgentCredentialStore.save(this, token)
            tokenInput.text.clear()
            status.text = "نجح الاتصال وتم حفظ الرمز مشفّراً. عدد الطلبات المنتظرة: $count. لم يتم استلام أو تنفيذ أي طلب."
        }
    }

    private fun refreshQueueCount() {
        val token = AgentCredentialStore.load(this)
        if (token.isNullOrBlank()) {
            status.text = "لا يوجد رمز محفوظ. أدخله واختبر الاتصال أولاً."
            return
        }
        runQueueRead(token) { count ->
            status.text = "الاتصال سليم. عدد الطلبات المنتظرة: $count. القراءة فقط؛ لم يتم استلام أو تنفيذ أي طلب."
        }
    }

    private fun runQueueRead(token: String, onSuccess: (Int) -> Unit) {
        status.text = "جارٍ الاتصال بالخادم عبر HTTPS..."
        Thread {
            try {
                val count = PhoneAgentApi.readPendingCount(token)
                runOnUiThread { onSuccess(count) }
            } catch (error: Exception) {
                val message = error.message?.take(180) ?: "تعذر الاتصال بالخادم."
                runOnUiThread { status.text = "فشل الاتصال: $message" }
            }
        }.start()
    }
}
