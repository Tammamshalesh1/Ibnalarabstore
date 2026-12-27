package net.ibnalarabstore.yaahlanagent

import java.util.ArrayDeque

/**
 * Deterministic navigation history for the app's in-app pages.
 * Android UI rendering stays in MainActivity; this class owns page history only.
 */
class NavigationHistory(initialPage: String) {
    private val backStack = ArrayDeque<String>()

    var currentPage: String = initialPage
        private set

    val canGoBack: Boolean
        get() = backStack.isNotEmpty()

    fun navigate(page: String): Boolean {
        require(page.isNotBlank()) { "Page name must not be blank" }
        if (page == currentPage) return false
        backStack.addLast(currentPage)
        currentPage = page
        return true
    }

    fun goBack(): String? {
        if (backStack.isEmpty()) return null
        currentPage = backStack.removeLast()
        return currentPage
    }
}
