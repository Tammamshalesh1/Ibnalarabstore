const renderCategoryImage = (fileName: string): string =>
  "https://ibnalarabstore-telegram.onrender.com/store-assets/categories/" + encodeURIComponent(fileName);


type Art = { colors: [string,string,string,string]; icon: string; accent: string };

const designs: Record<string, Art> = {
  "باقات زين - الأردن": { colors:["#052e35","#087e78","#3df0c2","#b5fff0"], accent:"#63f4d1", icon:'<path d="M200 74 285 111v77c0 66-38 111-85 139-47-28-85-73-85-139v-77z"/><path d="m157 195 29 29 59-66"/><path d="M200 32v25M70 200h25M305 200h25"/>' },
  "باقات زين - العراق": { colors:["#38220a","#9a5a13","#ffca63","#fff0c2"], accent:"#ffd16e", icon:'<path d="M200 74 285 111v77c0 66-38 111-85 139-47-28-85-73-85-139v-77z"/><path d="M200 128v88M157 172h86M168 245l32 29 32-29"/><path d="M88 93 66 71M312 93l22-22"/>' },
  "قسم الأرصدة": { colors:["#08264b","#126fc2","#72d5ff","#c7efff"], accent:"#83dcff", icon:'<rect x="116" y="66" width="168" height="268" rx="28"/><path d="M143 111h114v145H143z"/><path d="M166 145h68M166 177h42M166 210h56M177 294h46"/><circle cx="200" cy="282" r="7"/>' },
  "أرصدة الهاتف": { colors:["#06143b","#075fc5","#21c9ff","#e8fbff"], accent:"#28caff", icon:'<rect x="82" y="46" width="145" height="286" rx="27"/><rect x="98" y="77" width="113" height="210" rx="13"/><path d="M136 305h38"/><path d="M250 145h72v93h-72z" stroke-width="9"/><path d="M264 160h44M264 184h44M264 208h44" stroke-width="7"/><path d="M250 145l72 93M322 145l-72 93" stroke-width="4"/><path d="M230 94q34-28 67 0M242 116q22-17 43 0" stroke-width="7"/><path d="M250 272h74M287 235v74" stroke-width="8"/>' },
  "قسم الدردشة": { colors:["#28104e","#7441c6","#d6a7ff","#f3dcff"], accent:"#d9b4ff", icon:'<path d="M78 105q0-25 25-25h194q25 0 25 25v133q0 25-25 25H174l-72 55v-55q-24-2-24-25z"/><path d="M130 148h140M130 190h96"/><circle cx="142" cy="235" r="8"/><circle cx="200" cy="235" r="8"/><circle cx="258" cy="235" r="8"/>' },
  "قسم الألعاب": { colors:["#3a103b","#ad276e","#ff83b7","#ffd4e7"], accent:"#ff91c4", icon:'<path d="M102 130q0-35 35-35h126q35 0 35 35l25 115q8 38-24 48-24 8-42-16l-22-30h-70l-22 30q-18 24-42 16-32-10-24-48z"/><path d="M142 170v64M110 202h64"/><circle cx="252" cy="185" r="12"/><circle cx="280" cy="220" r="12"/>' },
  "Google Play": { colors:["#073c3a","#078c7a","#70f0cb","#d1fff0"], accent:"#76f3d0", icon:'<path d="M130 82 282 185q19 13 0 26L130 318q-18 12-18-10V92q0-22 18-10z"/><path d="m112 92 132 108M112 308l132-108"/><path d="m244 200 55-31M244 200l55 31"/>' },
  "ITUNES": { colors:["#25134b","#6b42bd","#c6a3ff","#f1e3ff"], accent:"#c9a7ff", icon:'<path d="M226 90v171q0 28-36 37-31 8-42-12-12-23 20-37 20-9 39-5V123l99-21v132q0 28-36 37-31 8-42-12-12-23 20-37 20-9 39-5V90z"/><path d="M114 105q-24 22-24 54M286 65q24 22 24 54"/>' },
  "العملات الرقمية والبطاقات الإلكترونية": { colors:["#382609","#9a681b","#ffd36e","#fff0bc"], accent:"#ffdc83", icon:'<path d="m200 68 105 61v122l-105 61-105-61V129z"/><path d="m200 68 0 244M95 129l210 122M305 129 95 251"/><circle cx="200" cy="190" r="42"/><path d="M218 170q-8-12-25-8-23 5-14 23 4 9 25 13 27 6 19 27-8 20-35 14-13-3-19-13M200 146v94"/>' },
  "عالم اشتراكات الـ TV": { colors:["#101d49","#315dc0","#91b9ff","#e1eaff"], accent:"#9cc2ff", icon:'<rect x="72" y="105" width="256" height="178" rx="24"/><path d="m162 70 38 35 38-35M104 316h192"/><path d="m174 151 76 43-76 43z"/><circle cx="294" cy="132" r="6"/>' },
  "MTC & ALFA": { colors:["#42111c","#b52f43","#ff9aa2","#ffe1e2"], accent:"#ff9da4", icon:'<path d="M110 110h180v180H110z"/><path d="M145 255V145l55 65 55-65v110"/><path d="M80 200h30M290 200h30"/><circle cx="200" cy="200" r="137"/>' },
  "دعم السوشيال ميديا": { colors:["#0a294a","#1676b9","#73d5ff","#d7f3ff"], accent:"#7bdbff", icon:'<circle cx="122" cy="123" r="35"/><circle cx="278" cy="123" r="35"/><circle cx="200" cy="270" r="35"/><path d="m151 143 31 94M249 143l-31 94M157 123h86"/><path d="M90 200q110-95 220 0"/>' },
  "متابعين تيك توك": { colors:["#171724","#4c4b67","#c6c7e4","#f6f5ff"], accent:"#d1d1f2", icon:'<path d="M218 82v151q0 42-42 49-37 6-48-24-10-28 20-44 18-10 42-4V82z"/><path d="M218 105q20 47 68 51v-43q-28-5-40-34M102 300q98 40 196-8"/>' },
  "أرقام مغربية مكفولة": { colors:["#43121b","#a92e43","#ffaaa0","#ffe0d4"], accent:"#ffb6a9", icon:'<path d="M110 76h180v248H110z"/><path d="M145 126h110M145 170h70M145 214h110"/><path d="M170 264h60"/><circle cx="260" cy="270" r="34"/><path d="m244 270 11 11 22-25"/>' },
  "فك حظر واتساب": { colors:["#063b2a","#138b5b","#7af0ac","#d7ffe6"], accent:"#8cf4b3", icon:'<path d="M200 72a126 126 0 0 0-108 191l-18 64 66-17A126 126 0 1 0 200 72z"/><path d="M158 145q-15 15 6 50t55 43q16 5 27-12l-25-19-18 13q-22-11-32-34l13-17z"/>' },
  "شحن رصيد الهاتف - تركيا": { colors:["#45151b","#b62d39","#ff9d9d","#ffe1e1"], accent:"#ffa5a5", icon:'<rect x="126" y="65" width="148" height="270" rx="28"/><path d="M151 112h98v166h-98z"/><path d="m203 140-29 57h29l-8 42 35-62h-29z"/><path d="M180 302h40"/>' },
  "شحن رصيد الهاتف - سوريا": { colors:["#0a3828","#18774c","#8ce8a4","#e1ffe5"], accent:"#9cf0b1", icon:'<rect x="126" y="65" width="148" height="270" rx="28"/><path d="M151 112h98v166h-98z"/><path d="m203 140-29 57h29l-8 42 35-62h-29z"/><path d="M180 302h40"/>' },
  "فواتير الكهرباء - تركيا": { colors:["#402b08","#a7771b","#ffdb70","#fff2c2"], accent:"#ffdf84", icon:'<path d="M217 55 106 220h78l-15 125 115-181h-78z"/><path d="M80 300q120-40 240 0"/>' },
  "فواتير المياه - تركيا": { colors:["#082e4b","#1478a9","#79d8ff","#d7f5ff"], accent:"#85e1ff", icon:'<path d="M200 55S98 178 98 237a102 102 0 0 0 204 0C302 178 200 55 200 55z"/><path d="M145 247q5 48 55 51"/><path d="M164 184q18-24 36-40"/>' },
  "فواتير الهاتف والإنترنت - تركيا": { colors:["#171d4b","#4c5dc0","#a6b7ff","#e6eaff"], accent:"#b5c2ff", icon:'<path d="M88 165q112-104 224 0M126 205q74-69 148 0M164 246q36-34 72 0"/><circle cx="200" cy="290" r="10"/><path d="M200 70v38"/>' },
  "فواتير الكهرباء - سوريا": { colors:["#3b2a0b","#98701e","#ffdc81","#fff2c9"], accent:"#ffe08e", icon:'<path d="M217 55 106 220h78l-15 125 115-181h-78z"/><path d="M80 300q120-40 240 0"/>' },
  "فواتير المياه - سوريا": { colors:["#082f45","#167b92","#8ceaff","#d9fbff"], accent:"#9aeeff", icon:'<path d="M200 55S98 178 98 237a102 102 0 0 0 204 0C302 178 200 55 200 55z"/><path d="M145 247q5 48 55 51"/><path d="M164 184q18-24 36-40"/>' },
  "فواتير الهاتف والإنترنت - سوريا": { colors:["#171d45","#5267a8","#b4c8ff","#e5edff"], accent:"#bdceff", icon:'<path d="M88 165q112-104 224 0M126 205q74-69 148 0M164 246q36-34 72 0"/><circle cx="200" cy="290" r="10"/><path d="M200 70v38"/>' }
};


const uploadedCategoryArtwork: Record<string, string> = {
  "8Ball Pool Coins": renderCategoryImage("H4lBFd1iqi9ukAhJaHAHpfVlWdvPLiP3Qi_k3eOEUgpiMGX2_FoUCXnfOMttVSZqmIG8hWDyCk9Kjac0NwLsZTGrur62bXNasZRYKYcl1SMtcB5gqtwjZ46-PtIgIqFjgMEyAUAGQ2Ug9pDV6mcpKUp_rZTdM7RsbqX7e5YSo2wglu1EdaGqFgMES9I3_coI.jpeg"),
  "FREE FIRE": renderCategoryImage("g_QZAPrF38IwcXiPdYQUa7U_RcYrpmwUwyKQOFf1D_65p8fCoQWA3Aow12eAKwOGnh6XLwb4cLt-lfgvmp9iJ05yFN6vYBW_L70I9MH7Cq377pSD5j4TQ8UtiQfXmt4XmvJ_2iJBmr8hjmpievrhqpSq1Uot4-xFz_uxUpXq7Z_R6d6Nfl-cCdV_cD6P2v5x.jpeg"),
  "Jawaker": renderCategoryImage("mZbxtO7j4PtXNlVUlLD6HfKfGGevoYf3G6-R2ZfNVGZ_77vga7PXz9-6blFIG1WFh0OG7Qx-_FzRsBe3zeNtGL-yzPhA9IBYKlWJEULB5C1RfAMY8jYuxrId4ouL7hgeXHE_1i_12pitMXfBJI0icq_6PEHjtTE8Anj7pylaeZrwtCDLeOnHpnpkmnKDsNYb.jpeg"),
  "PUBG GLOBAL": renderCategoryImage("yOqZP-Kv5-7cqBWTuhcQxkkIvMFWcnp3kaHOPb5AKlyU3zRPB_Eo9HDZHSis2udMJO5YW-wpO1xn2XCLm2yFmCYZCCOOEcqtbQ7S1Df6iaIKfasSCcCErUba_B_F0fOddhMetYyRfze3UFH3MpvaKtqTMCywkWY-Iyt18ekqTVFxho5FIOzzYtEq1S5fokiY.jpeg"),
  "تطبيقات الدردشة": renderCategoryImage("chat-apps.png"),
  "برامج الدردشة": renderCategoryImage("chat-apps.png"),
  "قسم برامج الدردشة": renderCategoryImage("chat-apps.png"),
  "رصيد mtn": renderCategoryImage("mtn-balance.png"),
  "MTN": renderCategoryImage("mtn-balance.png"),
  "قسم MTN": renderCategoryImage("mtn-balance.png"),
  "رصيد syriatel": renderCategoryImage("syriatel-balance.png"),
  "السورية تيل": renderCategoryImage("syriatel-balance.png"),
  "السورية تيليكوم": renderCategoryImage("syriatel-balance.png"),
  "قسم السورية تيل": renderCategoryImage("syriatel-balance.png"),
  "syriatel رصيد": renderCategoryImage("syriatel-balance.png"),
  "SYRIATEL": renderCategoryImage("syriatel-balance.png"),
  "قسم ال SYRIATEL": renderCategoryImage("syriatel-balance.png"),
  "chat section": renderCategoryImage("chat-section.png"),
  "قسم الدردشة": renderCategoryImage("chat-section.png"),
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
  "ياهلان شات": "/yaahlan-official-icon.png"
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

export function getCategoryArtwork(category: string, displayName?: string): string {
  const uploadedImage = findUploadedCategoryArtwork(category) ||
    (displayName ? findUploadedCategoryArtwork(displayName) : undefined);
  if (uploadedImage) return uploadedImage;
  const design = designs[category] || { colors:["#142b3a","#416b8c","#a6d9f4","#e4f6ff"], accent:"#b7e4ff", icon:'<rect x="112" y="112" width="176" height="176" rx="42"/><path d="M150 200h100M200 150v100"/>' };
  const [deep, mid, glow, pale] = design.colors;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${deep}"/><stop offset=".56" stop-color="${mid}"/><stop offset="1" stop-color="${deep}"/></linearGradient>
    <radialGradient id="halo"><stop stop-color="${glow}" stop-opacity=".8"/><stop offset="1" stop-color="${glow}" stop-opacity="0"/></radialGradient>
    <linearGradient id="glass" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fff" stop-opacity=".25"/><stop offset="1" stop-color="#fff" stop-opacity=".04"/></linearGradient>
    <linearGradient id="metal" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${pale}"/><stop offset="1" stop-color="${glow}"/></linearGradient>
    <pattern id="grid" width="34" height="34" patternUnits="userSpaceOnUse"><path d="M34 0H0V34" fill="none" stroke="#fff" stroke-opacity=".055" stroke-width="1"/></pattern>
    <filter id="shadow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="12"/></filter>
  </defs>
  <rect width="400" height="400" rx="42" fill="url(#bg)"/>
  <rect width="400" height="400" rx="42" fill="url(#grid)"/>
  <circle cx="310" cy="80" r="160" fill="url(#halo)"/>
  <circle cx="75" cy="335" r="125" fill="url(#halo)" opacity=".55"/>
  <path d="M-20 290Q120 210 230 300T430 265" fill="none" stroke="${glow}" stroke-opacity=".25" stroke-width="3"/>
  <path d="M-10 320Q125 245 245 330T420 300" fill="none" stroke="#fff" stroke-opacity=".1" stroke-width="2"/>
  <circle cx="200" cy="196" r="132" fill="none" stroke="#fff" stroke-opacity=".15" stroke-width="1.5" stroke-dasharray="3 12"/>
  <circle cx="200" cy="196" r="111" fill="none" stroke="${glow}" stroke-opacity=".25" stroke-width="2"/>
  <ellipse cx="200" cy="324" rx="90" ry="18" fill="#000" opacity=".22" filter="url(#shadow)"/>
  <rect x="91" y="86" width="218" height="218" rx="58" fill="url(#glass)" stroke="#fff" stroke-opacity=".32" stroke-width="2"/>
  <rect x="101" y="96" width="198" height="198" rx="50" fill="none" stroke="${pale}" stroke-opacity=".23" stroke-width="1.5"/>
  <g fill="none" stroke="url(#metal)" stroke-width="10" stroke-linecap="round" stroke-linejoin="round">${design.icon}</g>
  <g fill="${pale}"><circle cx="70" cy="102" r="5"/><circle cx="327" cy="257" r="4"/><circle cx="307" cy="65" r="3"/><path d="M326 119v18m-9-9h18M68 246v14m-7-7h14" stroke="${pale}" stroke-width="3" stroke-linecap="round"/></g>
  <path d="M120 350h160" stroke="#fff" stroke-opacity=".25" stroke-width="2" stroke-linecap="round"/>
  <path d="M145 350h110" stroke="${glow}" stroke-width="4" stroke-linecap="round"/>
</svg>`;
  return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
}
