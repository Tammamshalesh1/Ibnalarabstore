package net.ibnalarabstore.yaahlanagent

import android.content.Intent
import android.os.Bundle
import android.graphics.Rect
import android.graphics.Path
import android.graphics.RectF
import android.accessibilityservice.GestureDescription
import android.view.accessibility.AccessibilityNodeInfo

data class AgentUiSnapshot(
    val packageName: String?,
    val texts: List<String>,
    val fields: List<String>,
    val merchantBalance: Long?,
    val isTransferScreen: Boolean,
    val elements: List<AgentUiElement> = emptyList()
)

data class AgentUiElement(
    val text: String, val description: String, val className: String,
    val clickable: Boolean, val enabled: Boolean,
    val left: Int, val top: Int, val right: Int, val bottom: Int
)

object YaahlanUiBridge {
    private const val PACKAGE = "com.immomo.biz.yaahlan"
    private const val MAX_DEPTH = 24
    private const val MAX_NODES = 500

    fun launch(service: YaahlanAccessibilityService): Boolean {
        val intent = service.packageManager.getLaunchIntentForPackage(PACKAGE) ?: return false
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try { service.startActivity(intent); true } catch (_: Exception) { false }
    }

    fun inspect(service: YaahlanAccessibilityService): AgentUiSnapshot {
        val root = service.rootInActiveWindow
            ?: return AgentUiSnapshot(null, emptyList(), emptyList(), null, false)
        val texts = mutableListOf<String>()
        val fields = mutableListOf¶»§q«^