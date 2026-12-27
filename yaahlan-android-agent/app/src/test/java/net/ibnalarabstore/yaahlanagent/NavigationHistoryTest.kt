package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NavigationHistoryTest {
    @Test fun startsAtConfiguredRootPage() {
        val history = NavigationHistory("الرئيسية")
        assertEquals("الرئيسية", history.currentPage)
        assertFalse(history.canGoBack)
        assertNull(history.goBack())
    }

    @Test fun navigatingToAnotherPageMakesPreviousPageAvailable() {
        val history = NavigationHistory("الرئيسية")
        assertTrue(history.navigate("الطلبات والتنفيذ"))
        assertEquals("الطلبات والتنفيذ", history.currentPage)
        assertTrue(history.canGoBack)
        assertEquals("الرئيسية", history.goBack())
        assertEquals("الرئيسية", history.currentPage)
        assertFalse(history.canGoBack)
    }

    @Test fun backRestoresPagesInReverseNavigationOrder() {
        val history = NavigationHistory("الرئيسية")
        history.navigate("الطلبات والتنفيذ")
        history.navigate("الذكاء والتعلّم")
        history.navigate("الاتصال والأمان")
        assertEquals("الاتصال والأمان", history.currentPage)
        assertEquals("الذكاء والتعلّم", history.goBack())
        assertEquals("الطلبات والتنفيذ", history.goBack())
        assertEquals("الرئيسية", history.goBack())
        assertNull(history.goBack())
    }

    @Test fun navigatingToCurrentPageDoesNotCreateDuplicateHistoryEntry() {
        val history = NavigationHistory("الرئيسية")
        history.navigate("الطلبات والتنفيذ")
        assertFalse(history.navigate("الطلبات والتنفيذ"))
        assertEquals("الرئيسية", history.goBack())
        assertNull(history.goBack())
    }

    @Test fun nonHistoryNavigationDoesNotPolluteBackStack() {
        val history = NavigationHistory("الرئيسية")
        assertTrue(history.navigate("التحديثات", addToHistory = false))
        assertFalse(history.canGoBack)
        assertNull(history.goBack())
        assertEquals("التحديثات", history.currentPage)
    }

    @Test fun historyRetainsOnlyTheMostRecentConfiguredEntries() {
        val history = NavigationHistory("الرئيسية", maxEntries = 2)
        history.navigate("الطلبات")
        history.navigate("التعلّم")
        history.navigate("الاتصال")
        assertEquals("التعلّم", history.goBack())
        assertEquals("الطلبات", history.goBack())
        assertNull(history.goBack())
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsBlankPageNames() {
        NavigationHistory("الرئيسية").navigate("   ")
    }
}
