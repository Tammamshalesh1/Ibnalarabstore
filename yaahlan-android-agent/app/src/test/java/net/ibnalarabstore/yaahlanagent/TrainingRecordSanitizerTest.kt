package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TrainingRecordSanitizerTest {
    @Test fun onlyAllowlistedUiLabelsAreStored() {
        assertEquals("أنا", TrainingRecordSanitizer.safeActionLabel("أَنَا"))
        assertEquals("المحفظة", TrainingRecordSanitizer.safeActionLabel("محفظتي"))
        assertNull(TrainingRecordSanitizer.safeActionLabel("كلمة المرور"))
        assertNull(TrainingRecordSanitizer.safeActionLabel("رمز اتصال ABC123"))
        assertNull(TrainingRecordSanitizer.safeActionLabel("owner@example.com"))
        assertNull(TrainingRecordSanitizer.safeActionLabel("+00000000000"))
        assertNull(TrainingRecordSanitizer.safeActionLabel("123456789"))
    }

    @Test fun navigationSectionLabelsAreRecordedAsSafeTargets() {
        listOf("الألعاب", "ألعاب", "الغرف", "الرسائل", "المنشورات", "المجموعات", "الدردشات", "المحادثات").forEach { label ->
            assertEquals(label, TrainingRecordSanitizer.safeActionLabel(label))
        }
    }

    @Test fun launcherDrawerControlsUseANarrowAllowlist() {
        assertEquals("Apps", TrainingRecordSanitizer.safeLauncherDrawerLabel("Apps"))
        assertEquals("All apps", TrainingRecordSanitizer.safeLauncherDrawerLabel("ALL APPS"))
        assertEquals("التطبيقات", TrainingRecordSanitizer.safeLauncherDrawerLabel("التطبيقات"))
        assertNull(TrainingRecordSanitizer.safeLauncherDrawerLabel("Install now"))
        assertNull(TrainingRecordSanitizer.safeLauncherDrawerLabel("كلمة المرور"))
    }

    @Test fun descriptionsMustRepeatOnlyTheAcceptedUiLabel() {
        assertEquals("المساعد", TrainingRecordSanitizer.safeDescription("المساعد", "المساعد"))
        assertEquals("", TrainingRecordSanitizer.safeDescription("رمز الاتصال: ABC123", "المساعد"))
    }
}
