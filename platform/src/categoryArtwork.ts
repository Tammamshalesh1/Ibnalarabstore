const palettes: Record<string, [string, string, string]> = {
  "باقات زين - الأردن": ["#0b8f83", "#63e6be", "#063f49"],
  "باقات زين - العراق": ["#b87922", "#ffd166", "#633b12"],
  "قسم الأرصدة": ["#1677d2", "#75c7ff", "#123b78"],
  "قسم الدردشة": ["#8b5cf6", "#d8b4fe", "#43217e"],
  "قسم الألعاب": ["#e34b77", "#ffb4c8", "#721d4b"],
  "Google Play": ["#168b82", "#8be4cf", "#07534f"],
  "ITUNES": ["#7956d8", "#c7b4ff", "#38216f"],
  "العملات الرقمية والبطاقات الإلكترونية": ["#bd8a2c", "#ffe08a", "#624315"],
  "عالم اشتراكات الـ TV": ["#3868c8", "#9cbcff", "#1c3472"],
  "MTC & ALFA": ["#bd3d43", "#ff9b9f", "#681e2a"],
  "دعم السوشيال ميديا": ["#267bc2", "#8bd5ff", "#123f70"],
  "متابعين تيك توك": ["#333344", "#9ea0b8", "#101018"],
  "أرقام مغربية مكفولة": ["#bd4545", "#ffc1a6", "#672326"],
  "فك حظر واتساب": ["#169c69", "#8be6b1", "#07583d"],
  "شحن رصيد الهاتف - تركيا": ["#df4b4b", "#ffaaa0", "#792525"],
  "شحن رصيد الهاتف - سوريا": ["#238b62", "#9be3a7", "#145236"],
  "فواتير الكهرباء - تركيا": ["#d99a25", "#ffe28a", "#71450d"],
  "فواتير المياه - تركيا": ["#258ac6", "#a3e4ff", "#16496e"],
  "فواتير الهاتف والإنترنت - تركيا": ["#5866c9", "#b7c1ff", "#292e75"],
  "فواتير الكهرباء - سوريا": ["#c58b28", "#ffe09a", "#6b4813"],
  "فواتير المياه - سوريا": ["#2589a8", "#a4eaff", "#164d63"],
  "فواتير الهاتف والإنترنت - سوريا": ["#5570ba", "#b6c9ff", "#293b75"]
};

const symbols = [
  '<path d="M36 74h48M44 74V49l16-12 16 12v25M53 58h14v16H53" />',
  '<path d="M60 25v70M25 60h70M35 35l50 50M85 35 35 85" />',
  '<rect x="37" y="27" width="46" height="66" rx="9"/><path d="M51 38h18M54 80h12"/>',
  '<path d="M29 39h62v39H57L42 91V78H29z"/><path d="M43 52h34M43 65h22"/>',
  '<path d="M60 24 94 60 60 96 26 60z"/><path d="m48 60 8 8 17-19"/>',
  '<path d="M34 35h52v50H34z"/><path d="m43 52 11 10 23-22"/>',
  '<path d="M60 25c-19 0-31 14-31 32 0 22 31 39 31 39s31-17 31-39c0-18-12-32-31-32z"/><circle cx="60" cy="57" r="11"/>',
  '<path d="M60 23 91 40v40L60 97 29 80V40z"/><path d="m43 60 11 11 24-25"/>',
  '<rect x="24" y="34" width="72" height="52" rx="8"/><path d="m51 47 23 13-23 13z"/>',
  '<path d="M60 25v70M25 60h70"/><circle cx="60" cy="60" r="27"/>',
  '<circle cx="43" cy="45" r="12"/><circle cx="77" cy="45" r="12"/><circle cx="60" cy="78" r="12"/><path d="m52 51 8 17 9-17"/>',
  '<path d="M32 76V47l28-19 28 19v29H32z"/><path d="M48 76V58h24v18"/>',
  '<path d="M60 23 92 38v24c0 19-14 30-32 39-18-9-32-20-32-39V38z"/><path d="m45 60 10 10 21-23"/>',
  '<path d="M60 23c-20 0-36 16-36 36s16 36 36 36 36-16 36-36S80 23 60 23z"/><path d="M42 60h36M60 42v36"/>',
  '<path d="M35 34h50v52H35z"/><path d="M45 45h30M45 57h30M45 69h18"/>',
  '<path d="M28 42h64v37H28z"/><path d="m48 52 24 17M72 52 48 69"/>',
  '<path d="M60 22 82 42 60 62 38 42z"/><path d="M38 60 60 80 82 60M60 62v31"/>',
  '<path d="M34 80 50 48l12 18 10-29 16 43z"/><path d="M32 88h56"/>',
  '<path d="M30 45h60v42H30z"/><path d="M45 45V32h30v13M45 60h30M45 73h18"/>',
  '<path d="M60 22v76M22 60h76"/><path d="m42 42 36 36M78 42 42 78"/>',
  '<path d="M33 37h54v48H33z"/><path d="M43 48h34M43 60h34M43 72h20"/>',
  '<path d="M30 35h60v50H30z"/><path d="M40 48h40M40 60h25M40 72h32"/>'
];

export function getCategoryArtwork(category: string): string {
  const [a, b, dark] = palettes[category] || ["#526b9c", "#b7c9ef", "#263b67"];
  const index = Object.keys(palettes).indexOf(category);
  const symbol = symbols[(index < 0 ? 0 : index) % symbols.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${dark}"/></linearGradient><radialGradient id="glow"><stop stop-color="${b}" stop-opacity=".9"/><stop offset="1" stop-color="${b}" stop-opacity="0"/></radialGradient></defs><rect width="120" height="120" rx="22" fill="url(#g)"/><circle cx="91" cy="24" r="48" fill="url(#glow)"/><circle cx="18" cy="102" r="34" fill="${b}" opacity=".12"/><path d="M12 91Q58 65 108 91" fill="none" stroke="${b}" stroke-opacity=".22" stroke-width="2"/><g fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" opacity=".96">${symbol}</g><circle cx="91" cy="91" r="4" fill="${b}"/><circle cx="24" cy="23" r="2.5" fill="#fff" opacity=".7"/></svg>`;
  return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
}
