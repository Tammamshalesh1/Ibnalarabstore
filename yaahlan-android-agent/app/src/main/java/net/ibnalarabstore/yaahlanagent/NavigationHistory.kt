package net.ibnalarabstore.yaahlanagent

import java.util.ArrayDeque

/** In-app navigation history; page rendering and Android Back dispatch remain in MainActivity. */
class NavigationHistory(
    initialPage: String = "",
    private val maxEntries: Int = 30
) {
    private val backStack = ArrayDeque<String>()

    var currentPage: String = initialPage
        private set

    val canGoBack: Boolean
        get() = backStack.isNotEmpty()

    init {
        require(maxEntries > 0) { "Maximum history size must be positive" }
    }

    fun navigate(page: String, addToHistory: Boolean = true): Boolean {
        require(page.isNotBlank()) { "Page name must not be blank" }
        if (page == currentPage) return false
        if (addToHistory && currentPage.isNotBlank()) {
            backStack.addLast(currentPage)
            if (backStack.size > maxEntries) backStack.removeFirst()
        }
        currentPage = page
        return true
    }

    fun goBack(): String? {
        if (backStack.isEmpty()) return null
        currentPage = backStack.removeLast()
        return currentPage
    }
}
