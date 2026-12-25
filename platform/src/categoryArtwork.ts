const renderCategoryImage = (fileName: string): string =>
  "https://ibnalarabstore-telegram.onrender.com/store-assets/categories/" + encodeURIComponent(fileName);


const uploadedCategoryArtwork: Record<string, string> = {
  "8Ball Pool Coins": renderCategoryImage("H4lBFd1iqi9ukAhJaHAHpfVlWdvPLiP3Qi_k3eOEUgpiMGX2_FoUCXnfOMttVSZqmIG8hWDyCk9Kjac0NwLsZTGrur62bXNasZRYKYcl1SMtcB5gqtwjZ46-PtIgIqFjgMEyAUAGQ2Ug9pDV6mcpKUp_rZTdM7RsbqX7e5YSo2wglu1EdaGqFgMES9I3_coI.jpeg"),
  "FREE FIRE": renderCategoryImage("g_QZAPrF38IwcXiPdYQUa7U_RcYrpmwUwyKQOFf1D_65p8fCoQWA3Aow12eAKwOGnh6XLwb4cLt-lfgvmp9iJ05yFN6vYBW_L70I9MH7Cq377pSD5j4TQ8UtiQfXmt4XmvJ_2iJBmr8hjmpievrhqpSq1Uot4-xFz_uxUpXq7Z_R6d6Nfl-cCdV_cD6P2v5x.jpeg"),
  "Jawaker": renderCategoryImage("mZbxtO7j4PtXNlVUlLD6HfKfGGevoYf3G6-R2ZfNVGZ_77vga7PXz9-6blFIG1WFh0OG7Qx-_FzRsBe3zeNtGL-yzPhA9IBYKlWJEULB5C1RfAMY8jYuxrId4ouL7hgeXHE_1i_12pitMXfBJI0icq_6PEHjtTE8Anj7pylaeZrwtCDLeOnHpnpkmnKDsNYb.jpeg"),
  "PUBG GLOBAL": renderCategoryImage("yOqZP-Kv5-7cqBWTuhcQxkkIvMFWcnp3kaHOPb5AKlyU3zRPB_Eo9HDZHSis2udMJO5YW-wpO1xn2XCLm2yFmCYZCCOOEcqtbQ7S1Df6iaIKfasSCcCErUba_B_F0fOddhMetYyRfze3UFH3MpvaKtqTMCywkWY-Iyt18ekqTVFxho5FIOzzYtEq1S5fokiY.jpeg"),
  "تطبيقات الدردشة": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/nimo-tv.png",
  "برامج الدردشة": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/nimo-tv.png",
  "قسم برامج الدردشة": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/nimo-tv.png",
  "رصيد mtn": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mtn.png",
  "MTN": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mtn.png",
  "قسم MTN": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mtn.png",
  "رصيد syriatel": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "السورية تيل": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "السورية تيليكوم": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "قسم السورية تيل": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "syriatel رصيد": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "SYRIATEL": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "قسم ال SYRIATEL": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "chat section": renderCategoryImage("yoho-chat.png"),
  "قسم الدردشة": renderCategoryImage("yoho-chat.png"),
  "yaahlan chat": "/yaahlan-official-icon.png",
  "ياأهلان": "/yaahlan-official-icon.png",
  "Recharge apps": renderCategoryImage("google-play.svg"),
  "Games section": renderCategoryImage("google-play-games.svg"),
  "yoho chat": renderCategoryImage("yoho-chat.png"),
  "\u0634\u0627\u0645\u0646\u0627 TV": renderCategoryImage("shamna-tv.png"),
  "\u0634\u0627\u0647\u062f Vip": renderCategoryImage("shahid-vip.svg"),
  "\u064a\u0648\u062a\u064a\u0648\u0628": renderCategoryImage("youtube.svg"),
  "\u0648\u0627\u062a\u0633 \u0627\u0628": renderCategoryImage("whatsapp.svg"),
  "\u0641\u0643 \u062d\u0638\u0631 \u0648\u0627\u062a\u0633\u0627\u0628": renderCategoryImage("whatsapp.svg"),
  "\u0645\u062a\u0627\u0628\u0639\u064a\u0646 \u062d\u0633\u0627\u0628 \u0641\u064a\u0633\u0628\u0648\u0643": renderCategoryImage("facebook.svg"),
  "\u0645\u062a\u0627\u0628\u0639\u064a\u0646 \u0644\u0635\u0641\u062d\u0629 \u0641\u064a\u0633\u0628\u0648\u0643": renderCategoryImage("facebook.svg"),
  "\u0645\u062a\u0627\u0628\u0639\u064a\u0646 \u064a\u0648\u062a\u064a\u0648\u0628": renderCategoryImage("youtube.svg"),
  "\u062f\u0639\u0645 \u0627\u0644\u0633\u0648\u0634\u064a\u0627\u0644 \u0645\u064a\u062f\u064a\u0627": renderCategoryImage("meta.svg"),
  "\u0631\u0635\u064a\u062f \u0633\u0648\u0631\u064a": renderCategoryImage("syria-flag.png"),
  "ياأهلان شات": "/yaahlan-official-icon.png",
  "ياهلان شات": "/yaahlan-official-icon.png",
  "FC MOBILE": renderCategoryImage("fc-mobile.png"),
  "LORDS MOBILE": renderCategoryImage("lords-mobile.png"),
  "LUDO DIAMONDS": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yalla-ludo.png",
  "mobile legends": renderCategoryImage("mobile-legends.jpg"),
  "TiK TOK": renderCategoryImage("tiktok.png"),
  "Global pubg": renderCategoryImage("yOqZP-Kv5-7cqBWTuhcQxkkIvMFWcnp3kaHOPb5AKlyU3zRPB_Eo9HDZHSis2udMJO5YW-wpO1xn2XCLm2yFmCYZCCOOEcqtbQ7S1Df6iaIKfasSCcCErUba_B_F0fOddhMetYyRfze3UFH3MpvaKtqTMCywkWY-Iyt18ekqTVFxho5FIOzzYtEq1S5fokiY.jpeg"),
  "PUBG MANUAL": renderCategoryImage("yOqZP-Kv5-7cqBWTuhcQxkkIvMFWcnp3kaHOPb5AKlyU3zRPB_Eo9HDZHSis2udMJO5YW-wpO1xn2XCLm2yFmCYZCCOOEcqtbQ7S1Df6iaIKfasSCcCErUba_B_F0fOddhMetYyRfze3UFH3MpvaKtqTMCywkWY-Iyt18ekqTVFxho5FIOzzYtEq1S5fokiY.jpeg"),
  "PUBG MOBILE": renderCategoryImage("yOqZP-Kv5-7cqBWTuhcQxkkIvMFWcnp3kaHOPb5AKlyU3zRPB_Eo9HDZHSis2udMJO5YW-wpO1xn2XCLm2yFmCYZCCOOEcqtbQ7S1Df6iaIKfasSCcCErUba_B_F0fOddhMetYyRfze3UFH3MpvaKtqTMCywkWY-Iyt18ekqTVFxho5FIOzzYtEq1S5fokiY.jpeg"),
  "Turkish pubg": renderCategoryImage("yOqZP-Kv5-7cqBWTuhcQxkkIvMFWcnp3kaHOPb5AKlyU3zRPB_Eo9HDZHSis2udMJO5YW-wpO1xn2XCLm2yFmCYZCCOOEcqtbQ7S1Df6iaIKfasSCcCErUba_B_F0fOddhMetYyRfze3UFH3MpvaKtqTMCywkWY-Iyt18ekqTVFxho5FIOzzYtEq1S5fokiY.jpeg"),
  "\u0628\u0628\u062C\u064A \u062A\u0631\u0643\u064A": renderCategoryImage("yOqZP-Kv5-7cqBWTuhcQxkkIvMFWcnp3kaHOPb5AKlyU3zRPB_Eo9HDZHSis2udMJO5YW-wpO1xn2XCLm2yFmCYZCCOOEcqtbQ7S1Df6iaIKfasSCcCErUba_B_F0fOddhMetYyRfze3UFH3MpvaKtqTMCywkWY-Iyt18ekqTVFxho5FIOzzYtEq1S5fokiY.jpeg"),
  "\u0628\u0628\u062C\u064A \u0645\u0648\u0628\u0627\u064A\u0644 \u0627\u0644\u0639\u0627\u0644\u0645\u064A\u0629": renderCategoryImage("yOqZP-Kv5-7cqBWTuhcQxkkIvMFWcnp3kaHOPb5AKlyU3zRPB_Eo9HDZHSis2udMJO5YW-wpO1xn2XCLm2yFmCYZCCOOEcqtbQ7S1Df6iaIKfasSCcCErUba_B_F0fOddhMetYyRfze3UFH3MpvaKtqTMCywkWY-Iyt18ekqTVFxho5FIOzzYtEq1S5fokiY.jpeg"),
};

const normalizeCategoryArtworkName = (value: string): string =>
  String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase("ar")
    .replace(/[\u0640\u064B-\u065F\u0670]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");

const uploadedCategoryArtworkAliases = Object.entries(uploadedCategoryArtwork).map(([name, image]) => ({
  name: normalizeCategoryArtworkName(name),
  image
}));

const findUploadedCategoryArtwork = (value: string): string | undefined => {
  const normalized = normalizeCategoryArtworkName(value);
  if (!normalized) return undefined;

  const exactMatch = uploadedCategoryArtworkAliases.find(alias => alias.name === normalized);
  if (exactMatch) return exactMatch.image;

  // Handles combined display labels such as "YAAHLAN CHAT – ياأهلان شات".
  const containedMatches = uploadedCategoryArtworkAliases.filter(alias =>
    normalized.startsWith(alias.name + " ") ||
    normalized.endsWith(" " + alias.name) ||
    normalized.includes(" " + alias.name + " ")
  );
  const uniqueImages = [...new Set(containedMatches.map(alias => alias.image))];
  return uniqueImages.length === 1 ? uniqueImages[0] : undefined;
};

export function getCategoryArtwork(category: string, displayName?: string): string | undefined {
  return findUploadedCategoryArtwork(category) ||
    (displayName ? findUploadedCategoryArtwork(displayName) : undefined);
}
