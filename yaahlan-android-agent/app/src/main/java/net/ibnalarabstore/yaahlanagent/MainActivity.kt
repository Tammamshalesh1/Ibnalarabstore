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
    private var pendingPermissionGroupLabel: String = ""

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.TOP
            setPadding(28, 40, 28, 24¶»§q«^