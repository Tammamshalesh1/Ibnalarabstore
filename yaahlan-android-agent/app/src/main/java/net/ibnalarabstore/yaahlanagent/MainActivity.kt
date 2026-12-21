package net.ibnalarabstore.yaahlanagent

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

class MainActivity : Activity() {
    private lateinit var status: TextView
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.TOP
            setPadding(28, 48, 28, 24)
        }
        root.addView(TextView(this).apply { text = "وسيط ياأهلان"; textSize = 24f })
        root.addView(TextView(this).apply {
            text = "إصدار تجريبي آمن — وضع الفحص فقط. لا يستلم طلبات ولا ينفذ تحويلات."
            textSize = 16f
            setPadding(0, 20, 0, 20)
        })
        status = TextView(this).apply { textSize = 15f; text = "الحالة: بانتظار تفعيل خدمة إمكانية الوصول." }
        root.addView(status)
        root.addView(Button(this).apply {
            text = "فتح إعدادات إمكانية الوصول"
            setOnClickListener { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        })
        root.addView(Button(this).apply {
            text = "فحص حالة الوسيط"
            setOnClickListener {
                status.text = if (YaahlanAccessibilityService.isRunning)
                    "الحالة: خدمة المراقبة تعمل. التنفيذ الحقيقي معطّل."
                else "الحالة: خدمة المراقبة غير مفعّلة."
            }
        })
        root.addView(TextView(this).apply {
            text = "الأمان: لا توجد بيانات دخول أو مفاتيح API داخل التطبيق، ولا يوجد اتصال بطابور الطلبات في هذا الإصدار."
            setPadding(0, 24, 0, 0)
        })
        setContentView(root)
    }
    override fun onResume() {
        super.onResume()
        if (::status.isInitialized) status.text = if (YaahlanAccessibilityService.isRunning)
            "الحالة: خدمة المراقبة تعمل. التنفيذ الحقيقي معطّل."
        else "الحالة: خدمة المراقبة غير مفعّلة."
    }
}
