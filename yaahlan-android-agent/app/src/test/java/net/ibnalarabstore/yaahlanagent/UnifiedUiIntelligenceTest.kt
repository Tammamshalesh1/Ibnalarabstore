package net.ibnalarabstore.yaahlanagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class UnifiedUiIntelligenceTest {
    private val yaahlanPackage = "com.immomo.biz.yaahlan"
    private val arabicMainTabs = listOf("الألعاب", "الغرف", "الرسائل", "المنشورات", "انا")

    private fun snapshot(
        texts: List<String>,
        fields: List<String> = emptyList(),
        elements: List<AgentUiElement> = emptyList(),
        packageName: String? = yaahlanPackage
    ) = AgentUiSnapshot(packageName, texts, fields, null, false, elements)

    private fun mainTabs(selected: String) = listOf(
        "tab_game", "tab_room", "tab_msg", "tab_feed", "tab_profile"
    ).map { tabId ->
        AgentUiElement(
            text = "",
            description = "",
            className = "android.widget.FrameLayout",
            clickable = true,
            enabled = true,
            left = 0,
            top = 0,
            right = 100,
            bottom = 100,
            selected = tabId == selected,
            resourceId = "$yaahlanPackage:id/$tabId"
        )
    }

    @Test
    fun selectedGameTabUsesResourceIdEvenWhenLabelsAreEmpty() {
        val result = UnifiedUiIntelligence.local(
            snapshot(texts = emptyList(), elements = mainTabs("tab_game"))
        )
        assertEquals("home", result.screen)
    }

    @Test
    fun selectedRoomTabIsNotMistakenForHome() {
        val result = UnifiedUiIntelligence.local(
            snapshot(texts = arabicMainTabs, elements = mainTabs("tab_room"))
        )
        assertEquals("room_hub", result.screen)
    }

    @Test
    fun selectedMessageTabIsRecognized() {
        val result = UnifiedUiIntelligence.local(
            snapshot(texts = arabicMainTabs, elements = mainTabs("tab_msg"))
        )
        assertEquals("chat_list", result.screen)
    }

    @Test
    fun selectedFeedAndProfileTabsAreRecognized() {
        val feed = UnifiedUiIntelligence.local(
            snapshot(texts = arabicMainTabs, elements = mainTabs("tab_feed"))
        )
        val profile = UnifiedUiIntelligence.local(
            snapshot(texts = arabicMainTabs, elements = mainTabs("tab_profile"))
        )
        assertEquals("feed", feed.screen)
        assertEquals("profile", profile.screen)
    }

    @Test
    fun arabicMessageListLabelsAreRecognized() {
        val result = UnifiedUiIntelligence.local(snapshot(listOf("الرسائل", "الأصدقاء")))
        assertEquals("chat_list", result.screen)
    }

    @Test
    fun conversationRequiresMessageInputAndSendEvidence() {
        val result = UnifiedUiIntelligence.local(
            snapshot(texts = listOf("Sohbet", "Gönder"), fields = listOf(""))
        )
        assertEquals("chat_conversation", result.screen)
    }

    @Test
    fun voiceRoomRequiresTwoIndependentSignals() {
        val result = UnifiedUiIntelligence.local(
            snapshot(texts = listOf("Oda", "Mikrofon", "Koltuk"))
        )
        assertEquals("voice_room", result.screen)
    }

    @Test
    fun gameRoomRequiresReadyAndInviteEvidence() {
        val result = UnifiedUiIntelligence.local(
            snapshot(texts = listOf("Oyun", "Oda", "Hazır", "Davet"))
        )
        assertEquals("game_room", result.screen)
    }

    @Test
    fun gameCenterAndFeedUseLocalizedLabels() {
        val game = UnifiedUiIntelligence.local(snapshot(listOf("Oyun Merkezi")))
        val feed = UnifiedUiIntelligence.local(snapshot(listOf("Anlar", "Tüm konular")))
        assertEquals("game_center", game.screen)
        assertEquals("feed", feed.screen)
    }

    @Test
    fun giftAndDiamondScreensAreClassifiedWithoutExecutingActions() {
        val gift = UnifiedUiIntelligence.local(snapshot(listOf("Hediye", "Elmaslar")))
        val diamonds = UnifiedUiIntelligence.local(snapshot(listOf("Elmaslar", "Geçmiş")))
        assertEquals("gift_panel", gift.screen)
        assertEquals("diamond_activity", diamonds.screen)
    }

    @Test
    fun taskAndSettingsScreensAreClassified() {
        val tasks = UnifiedUiIntelligence.local(snapshot(listOf("Görevler", "Günlük")))
        val settings = UnifiedUiIntelligence.local(snapshot(listOf("Ayarlar", "Hesap")))
        assertEquals("task_center", tasks.screen)
        assertEquals("settings", settings.screen)
    }

    @Test
    fun mainTabPlannerCreatesOnlyOneAllowlistedStep() {
        val current = snapshot(texts = emptyList(), elements = mainTabs("tab_game"))
        val plan = UnifiedUiIntelligence.planMainTabNavigation(current, "الرسائل")
        val turkishPlan = UnifiedUiIntelligence.planMainTabNavigation(current, "Mesajlar")
        assertEquals(true, plan.allowed)
        assertEquals(1, plan.steps.size)
        assertEquals("select_main_tab:tab_msg", plan.steps.single().action)
        assertEquals("select_main_tab:tab_msg", turkishPlan.steps.single().action)
    }

    @Test
    fun mainTabPlannerSupportsAllFiveObservedMainTabs() {
        val cases = listOf(
            "الألعاب" to "tab_game",
            "الغرف" to "tab_room",
            "الرسائل" to "tab_msg",
            "المنشورات" to "tab_feed",
            "انا" to "tab_profile"
        )
        cases.forEach { (goal, expectedTab) ->
            val selectedBefore = if (expectedTab == "tab_game") "tab_profile" else "tab_game"
            val current = snapshot(texts = emptyList(), elements = mainTabs(selectedBefore))
            val plan = UnifiedUiIntelligence.planMainTabNavigation(current, goal)
            assertEquals(true, plan.allowed)
            assertEquals("select_main_tab:$expectedTab", plan.steps.single().action)
        }
    }

    @Test
    fun mainTabGoalResolverSupportsEnglishAndTurkishLabels() {
        val aliases = listOf(
            "Game" to "tab_game",
            "Oyun" to "tab_game",
            "Room" to "tab_room",
            "Oda" to "tab_room",
            "Messages" to "tab_msg",
            "Mesajlar" to "tab_msg",
            "Feed" to "tab_feed",
            "Anlar" to "tab_feed",
            "Profile" to "tab_profile",
            "Profil" to "tab_profile"
        )
        aliases.forEach { (label, expected) ->
            assertEquals(expected, UnifiedUiIntelligence.mainTabIdForGoal(label))
        }
    }

    @Test
    fun mainTabGoalResolverRejectsUnknownLabels() {
        assertEquals("tab_profile", UnifiedUiIntelligence.mainTabIdForGoal("انا"))
        assertEquals("tab_msg", UnifiedUiIntelligence.mainTabIdForGoal("Mesajlar"))
        assertEquals(null, UnifiedUiIntelligence.mainTabIdForGoal("شراء ماسات"))
    }

    @Test
    fun mainTabPlannerBlocksWhenActualTabResourceSetIsIncomplete() {
        val partial = snapshot(
            texts = arabicMainTabs,
            elements = mainTabs("tab_game").filterNot {
                it.resourceId.endsWith("/tab_profile")
            }
        )
        assertEquals(false, UnifiedUiIntelligence.planMainTabNavigation(partial, "الرسائل").allowed)
    }

    @Test
    fun mainTabPlannerReturnsNoStepWhenTargetAlreadySelected() {
        val current = snapshot(texts = emptyList(), elements = mainTabs("tab_game"))
        val plan = UnifiedUiIntelligence.planMainTabNavigation(current, "Oyun")
        assertEquals(true, plan.allowed)
        assertEquals(0, plan.steps.size)
    }

    @Test
    fun mainTabPlannerBlocksSensitiveGiftAndTransferScreens() {
        val gift = snapshot(texts = listOf("Hediye", "Elmaslar"), elements = mainTabs("tab_game"))
        val voiceRoom = snapshot(texts = listOf("Oda", "Mikrofon", "Koltuk"), elements = mainTabs("tab_room"))
        val conversation = snapshot(
            texts = listOf("Sohbet", "Gönder"),
            fields = listOf(""),
            elements = mainTabs("tab_msg")
        )
        val transfer = AgentUiSnapshot(yaahlanPackage, emptyList(), emptyList(), null, true, mainTabs("tab_game"))
        assertEquals(false, UnifiedUiIntelligence.planMainTabNavigation(gift, "Mesajlar").allowed)
        assertEquals(false, UnifiedUiIntelligence.planMainTabNavigation(voiceRoom, "Mesajlar").allowed)
        assertEquals(false, UnifiedUiIntelligence.planMainTabNavigation(conversation, "Mesajlar").allowed)
        assertEquals(false, UnifiedUiIntelligence.planMainTabNavigation(transfer, "Mesajlar").allowed)
    }

    @Test
    fun anotherPackageCannotUseYaahlanChatScreenProfile() {
        val result = UnifiedUiIntelligence.local(
            snapshot(
                texts = arabicMainTabs,
                elements = mainTabs("tab_game"),
                packageName = "com.example.other"
            )
        )
        assertNotEquals("home", result.screen)
    }
}
