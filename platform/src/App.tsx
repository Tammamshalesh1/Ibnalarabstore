import { planOrderSettlement } from "../../shared/order-lifecycle.mjs";
import { useEffect, useMemo, useRef, useState } from "react";
import { calculateOrderPricing } from "../../shared/pricing-core.mjs";
import { createUserWithEmailAndPassword, EmailAuthProvider, getAdditionalUserInfo, GoogleAuthProvider, linkWithCredential, onAuthStateChanged, reauthenticateWithPopup, signInWithEmailAndPassword, signInWithPopup, signOut, type User } from "firebase/auth";
import { auth, db, firebaseConfig, firebaseVapidKey } from "./firebase";
import { getMessaging, getToken, isSupported, onMessage } from "firebase/messaging";
import { getCategoryArtwork } from "./categoryArtwork";
import LegalPage from "./LegalPage";
import FaqPage from "./FaqPage";
import ApprovedAlayhamCatalog from "./ApprovedAlayhamCatalog";
import StoreCategoryManagement from "./StoreCategoryManagement";
import {
  addDoc, collection, doc, getDoc, getDocs, onSnapshot, orderBy, query,
  serverTimestamp, setDoc, updateDoc, deleteDoc, where, limit, startAfter, runTransaction
} from "firebase/firestore";

type Profile = { uid: string; accountNumber?: number; email: string; displayName?: string; customerName?: string; surname?: string; birthDate?: string; applicationId?: string; applicationName?: string; photoDataUrl?: string; role: "customer" | "admin"; customPrices?: Record<string, number>; customMarkupPercent?: number; customServiceMarkupPercents?: Record<string, number> };

// Artwork is generated locally; no remote image catalog is fetched.

type Service = { id: string; name: string; category: string; storeCategory?: string; description?: string; imageUrl?: string; catalogVisible?: boolean; packageQuantity?: number; price: number; currency: string; enabled: boolean; allowCustomAmount?: boolean; minimumOrderAmount?: number; serviceFee?: number; estimatedTime?: string; refundPolicy?: string; provider?: string; supplierProductId?: string; supplierPrice?: string; supplierCurrency?: string; supplierProductType?: string; supplierParams?: string[]; supplierQtyValues?: any; supplierAvailable?: boolean; supplierUnavailable?: boolean; supplierOrderable?: boolean; supplierAutoDisabled?: boolean; pricePending?: boolean; supplierPriceReady?: boolean };
type Order = { id: string; displayId?: number; userId: string; customerEmail?: string; customerName?: string; serviceId: string; supplierProductId?: string; serviceName: string; target: string; quantity?: number; packageQuantity?: number; unitPrice?: number; serviceFee?: number; amount: number; currency: string; serviceAmount?: number; serviceCurrency?: string; exchangeRate?: number; status: string; fulfillment?: "manual" | "api"; supplierStatus?: string; supplierOrderId?: string; supplierManualDecision?: string; supplierManualReviewedBy?: string; supplierStatusDetail?: string; supplierCode?: string; supplierMessage?: string; supplierReply?: string[]; estimatedTime?: string; refundPolicy?: string; createdAt?: any; };
type Wallet = { walletType?: "prepaid" | "postpaid"; creditLimit?: number; creditLimitCurrency?: string; balances?: Record<string, number>; reservedBalances?: Record<string, number>; debts?: Record<string, number> };
type DepositRequest = { id: string; displayId?: number; userId: string; amount: number; currency: string; method: string; reference: string; receiptImageDataUrl?: string; walletDepositRate?: { usdFrom: number; usdToTry: number; sypFrom: number; sypToTry: number }; status: string; createdAt?: any };
type WalletTransaction = { id: string; type: string; amount: number; currency: string; description: string; serviceName?: string; displayId?: number | string; balanceBefore?: number; balanceAfter?: number; debtBefore?: number; debtAfter?: number; amountAppliedToDebt?: number; relatedRequestId?: string; relatedOrderId?: string; createdAt?: any };
type UserNotification = { id: string; title: string; message: string; kind: string; read?: boolean; createdAt?: any };
type Announcement = { id: string; title: string; message: string; createdAt?: any; createdBy?: string };


// All artwork is generated locally as SVG data URLs. No remote image hosts or image API calls.
const escapeSvgText = (value: string) => value.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[char] || char));
const makeLocalServiceArtwork = (name: string, category = "") => {
  const source = (name + "|" + category).trim();
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  const hue = Math.abs(hash) % 360;
  const initials = escapeSvgText((name.trim() || "ط·آ®ط·آ¯ط¸â€¦ط·آ©").slice(0, 2));
  const title = escapeSvgText(name.trim().slice(0, 28));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="hsl(${hue} 68% 19%)"/><stop offset="1" stop-color="hsl(${(hue + 48) % 360} 76% 42%)"/></linearGradient><radialGradient id="r"><stop stop-color="white" stop-opacity=".24"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient></defs><rect width="240" height="240" rx="34" fill="url(#g)"/><circle cx="188" cy="42" r="105" fill="url(#r)"/><circle cx="120" cy="104" r="65" fill="white" fill-opacity=".10" stroke="white" stroke-opacity=".35" stroke-width="2"/><text x="120" y="126" text-anchor="middle" font-family="Arial,sans-serif" font-size="52" font-weight="800" fill="white">${initials}</text><path d="M42 176h156" stroke="white" stroke-opacity=".35" stroke-width="2" stroke-linecap="round"/><text x="120" y="202" text-anchor="middle" font-family="Arial,sans-serif" font-size="11" font-weight="700" fill="white">${title}</text></svg>`;
  return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
};
type ServiceArtworkProps = { name: string; imageUrl?: string; category?: string; serviceId?: string; className?: string };
const catalogArtworkByName: Record<string, string> = {
  "1star chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-1star-chat.jpg",
  "4fun chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-4fun-chat.jpg",
  "4party chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-4party-chat.jpg",
  "allo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-allo-chat.jpg",
  "amisu party": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-amisu-party.jpg",
  "aria chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-aria-chat.jpg",
  "arza live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-arza-live.jpg",
  "ayome chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-ayome-chat.png",
  "azal live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-azal-live.png",
  "beela chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-beela-chat.png",
  "binmo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-binmo-chat.png",
  "bobo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-bobo-chat.png",
  "boli": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-boli.png",
  "chirp": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-chirp.png",
  "cocco live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-cocco-live.png",
  "crush live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-crush-live.png",
  "dana": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-dana.png",
  "dawa chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-dawa-chat.png",
  "dido chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-dido-chat.png",
  "dika live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-dika-live.png",
  "ditto live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-ditto-live.png",
  "doli live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-doli-live.png",
  "dream chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-dream-chat.png",
  "fancy live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-fancy-live.png",
  "fofo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-fofo-chat.png",
  "fun star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-fun-star.png",
  "fun up": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-fun-up.png",
  "gala star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-gala-star.png",
  "gamet": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-gamet.png",
  "ghanny live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-ghanny-live.webp",
  "gimme live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-gimme-live.png",
  "habi chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-habi-chat.png",
  "haki chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-haki-chat.png",
  "hala me": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hala-me.png",
  "halo star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-halo-star.png",
  "hami party": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hami-party.png",
  "hamster": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hamster.jpg",
  "hart live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hart-live.png",
  "hati": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hati.png",
  "hawa chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hawa-chat.png",
  "hayuki": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hayuki.png",
  "higo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-higo-chat.png",
  "hiplay chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hiplay-chat.png",
  "hiya chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hiya-chat.png",
  "hiyoo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hiyoo-chat.png",
  "hoby chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hoby-chat.png",
  "honey jar": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-honey-jar.jpg",
  "imu chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-imu-chat.png",
  "infun": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-infun.png",
  "junko": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-junko.png",
  "karawan": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-karawan.png",
  "kessmet chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-kessmet-chat.png",
  "kiyo live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-kiyo-live.png",
  "lado chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lado-chat.png",
  "lama chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lama-chat.png",
  "lami chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lami-chat.webp",
  "layam": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-layam.png",
  "leeski": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-leeski.png",
  "light chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-light-chat.png",
  "ligo live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-ligo-live.png",
  "lions chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lions-chat.png",
  "lit chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lit-chat.png",
  "litme": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-litme.png",
  "lklk": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lklk.png",
  "lotfun chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lotfun-chat.png",
  "maan chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-maan-chat.png",
  "majlis chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-majlis-chat.png",
  "mango star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-mango-star.png",
  "maza": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-maza.png",
  "mazyoun zina": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-mazyoun-zina.webp",
  "mikoo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-mikoo-chat.png",
  "moli star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-moli-star.webp",
  "moma live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-moma-live.png",
  "naddy star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-naddy-star.png",
  "nahki chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-nahki-chat.png",
  "nawa live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-nawa-live.png",
  "opa live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-opa-live.png",
  "our talk": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-our-talk.png",
  "party star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-party-star.jpg",
  "pawa live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-pawa-live.png",
  "pep live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-pep-live.png",
  "pika star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-pika-star.webp",
  "pota live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-pota-live.png",
  "rostar": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-rostar.png",
  "saada": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-saada.png",
  "saba chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-saba-chat.png",
  "salam chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-salam-chat.png",
  "sawalfna": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-sawalfna.png",
  "saya likee": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-saya-likee.png",
  "shila chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-shila-chat.png",
  "sky chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-sky-chat.png",
  "sodfa chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-sodfa-chat.png",
  "soul chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-soul-chat.png",
  "soul star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-soul-star.png",
  "soul u": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-soul-u.png",
  "sparty chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-sparty-chat.webp",
  "super live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-super-live.png",
  "tada chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-tada-chat.png",
  "taka live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-taka-live.jpg",
  "talk talk": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-talk-talk.png",
  "tami chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-tami-chat.png",
  "tango": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-tango.jpg",
  "ti live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-ti-live.png",
  "tomohi": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-tomohi.png",
  "up fun": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-up-fun.png",
  "voca": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-voca.webp",
  "vova": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-vova.png",
  "waaw chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-waaw-chat.png",
  "waho chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-waho-chat.png",
  "wasla chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-wasla-chat.jpg",
  "wego party": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-wego-party.jpg",
  "westar": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-westar.png",
  "will chill": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-will-chill.png",
  "winko": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-winko.jpg",
  "wyak chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-wyak-chat.png",
  "xena live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-xena-live.png",
  "yeeha": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yeeha.png",
  "yo2": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yo2.png",
  "yobi chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yobi-chat.png",
  "yohoo star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yohoo-star.png",
  "yolo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yolo.png",
  "yooy chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yooy-chat.png",
  "yoparti": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yoparti.png",
  "yoyo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yoyo-chat.png",
  "yudo fun": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yudo-fun.png",
  "zaar": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-zaar.png",
  "zaffa live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-zaffa-live.png",
  "amo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-amo.webp",
  "baat live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-baat-live.webp",
  "bulala": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-bulala.webp",
  "carni live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-carni-live.webp",
  "cloz chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-cloz-chat.webp",
  "dimo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-dimo-chat.webp",
  "gogo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-gogo-chat.webp",
  "gold chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-gold-chat.webp",
  "hilla chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-hilla-chat.webp",
  "hoki chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-hoki-chat.webp",
  "kafu": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-kafu.webp",
  "karak chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-karak-chat.webp",
  "kiti": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-kiti.webp",
  "kola party": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-kola-party.webp",
  "laka chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-laka-chat.webp",
  "laki chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-laki-chat.webp",
  "matemet": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-matemet.webp",
  "olamet": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-olamet.webp",
  "oohla chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-oohla-chat.webp",
  "party go": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-party-go.webp",
  "pocket chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-pocket-chat.webp",
  "roka live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-roka-live.webp",
  "rooh chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-rooh-chat.webp",
  "shabab chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-shabab-chat.webp",
  "siya chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-siya-chat.webp",
  "so match": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-so-match.webp",
  "star maker": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-star-maker.webp",
  "taala chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-taala-chat.webp",
  "ulfaa chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-ulfaa-chat.webp",
  "ume": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-ume.webp",
  "vilaa chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-vilaa-chat.webp",
  "wadi chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-wadi-chat.webp",
  "yayya chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-yayya-chat.webp",
  "yena chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-yena-chat.webp",
  "yigo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-yigo-chat.webp",
  "yoki chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-yoki-chat.webp",
  "yoso chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-yoso-chat.webp",
  "yula chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-yula-chat.webp",
  "hiparty": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-hiparty.jpg",
  "ifun chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-ifun-chat.jpg",
  "joyo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-joyo.jpg",
  "sahra": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-sahra.png",
  "soul chill crystal": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-soul-chill-crystal.webp",
  "waha chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-waha-chat.png",
  "7hz live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-7hz-live.webp",
  "4party": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-4party.jpg",
  "echo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-echo-chat.jpg",
  "soulstar": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-soulstar.jpg",
  "mr7ba chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-mr7ba-chat.jpg",
  "layla chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-layla-chat.png",
  "chillchat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-chillchat.png",
  "amar chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-amar-chat.jpg",
  "hapi live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-hapi-live.jpg",
  "gamet live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-gamet-live.png",
  "rixo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-rixo-chat.jpg",
  "sama": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-sama.png",
  "sama voice": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-sama-voice.png",
  "waaw": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-waaw.png",
  "biubiu club": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-biubiu-club.jpg",
  "weso": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-weso.jpg",
  "alulu chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-alulu-chat.png",
  "diwan": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-diwan.jpg",
  "hayyakom live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-hayyakom-live.jpg",
  "nabd chat hoob": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-nabd-hoob.png",
  "yahala": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-yahala.jpg",
  "e party": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-e-party.jpg",
  "halla": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-halla.webp",
  "high chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-high-chat.webp",
  "vvparty": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-vvparty.png",
  "yudo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-yudo-chat.png",
  "yahlla chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-yahlla-chat.png",
  "yabi": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-yabi.png",
  "soulfa": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-soulfa.png",
  "partyu": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-partyu.png",
  "sala chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-sala-chat.jpg",
  "hgs": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-hgs.jpg",
  "micu": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-micu.webp",
  "haza": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-haza-chat.jpg",
  "haza chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-haza-chat.jpg",
  "sahi": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-sahi-chat.jpg",
  "sahi chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-sahi-chat.jpg",
  "veco": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-veco-chat.jpg",
  "veco chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-veco-chat.jpg",
  "500": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-telegram.svg",
  "1000": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-telegram.svg",
  "mtn 1": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-mtn-balance.png",
  "syriatel 1": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-syriatel-balance.jpg",
  "500 \u0645\u062a\u0627\u0628\u0639 \u062a\u0644\u062c\u0631\u0627\u0645": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-telegram.svg",
  "1000 \u0645\u062a\u0627\u0628\u0639 \u062a\u0644\u062c\u0631\u0627\u0645": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-telegram.svg",
  "bulala \u0628\u0648\u0644\u0627\u0644\u0627": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-bulala.webp",
  "\u062f\u0627\u0646\u0627 dana": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-dana.png",
  "\u0645\u062a\u0627\u0628\u0639\u064a\u0646 \u062d\u0633\u0627\u0628 \u0641\u064a\u0633\u0628\u0648\u0643": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-facebook.svg",
  "\u0645\u062a\u0627\u0628\u0639\u064a\u0646 \u0644\u0635\u0641\u062d\u0629 \u0641\u064a\u0633\u0628\u0648\u0643": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-facebook.svg",
  "\u0645\u062a\u0627\u0628\u0639\u064a\u0646 \u064a\u0648\u062a\u064a\u0648\u0628": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "\u0645\u062a\u0627\u0628\u0639\u064a\u0646 \u064a\u0648\u062a\u064a\u0648\u0628 VIP": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "\u0645\u0634\u0627\u0647\u062f\u0627\u062a \u064a\u0648\u062a\u064a\u0648\u0628": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "\u062a\u0639\u0644\u064a\u0642\u0627\u062a \u064a\u0648\u062a\u064a\u0648\u0628": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "\u0644\u0627\u064a\u0643\u0627\u062a \u064a\u0648\u062a\u064a\u0648\u0628": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "\u0627\u0639\u0636\u0627\u0621 \u0642\u0646\u0648\u0627\u062a \u0648\u0627\u062a\u0633\u0627\u0628": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-whatsapp.svg",
  "\u062a\u0641\u0627\u0639\u0644 \u0639\u0644\u0649 \u0645\u0646\u0634\u0648\u0631 \u0648\u0627\u062a\u0633\u0627\u0628": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-whatsapp.svg",
  "\u0631\u0635\u064a\u062f \u0633\u064a\u0631\u064a\u062a\u0644": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-syriatel-balance.jpg",
  "\u0641\u0643 \u062d\u0638\u0631 \u0639\u0627\u062f\u064a": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-whatsapp.svg",
  "\u0623\u0634\u062a\u0631\u0627\u0643 3 \u0623\u0634\u0647\u0631": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-shahid-vip.svg",
  "\u0623\u0634\u062a\u0631\u0627\u0643 6 \u0623\u0634\u0647\u0631": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-shahid-vip.svg",
  "\u0627\u0634\u062a\u0631\u0627\u0643 \u0633\u0646\u0629": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-shahid-vip.svg",
  "\u0627\u0634\u062a\u0631\u0627\u0643 \u0634\u0647\u0631": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-shahid-vip.svg",
  "lama lodu coin": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lama-ludo.jpg",
  "lama lodu diamond": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lama-ludo.jpg",
  "ezzo chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-ezzo-chat.jpg",
  "chata chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-chata-chat.jpg",
  "higo live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-higo-live.jpg",
  "hiha chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hiha-chat.png",
  "wanasah chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-wanasah-chat.jpg",
  "woho chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-woho-chat.png",
  "hapi live ar": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hapi-live.png",
  "azar chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-azar-chat.jpg",
  "azar chat440": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-azar-chat.jpg",
  "lama lodo coin": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lama-ludo.jpg",
  "lama lodo diamond": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lama-ludo.jpg",
  "yoho chat d": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "soul crystal": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-soul-chill-crystal.webp",
  "solfa chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-soulfa.png",
  "soul elmas": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-soul-chill-crystal.webp",
  "yoho chat e": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "n mo tv": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/nimo-tv.png",
  "yoho chat f": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "boli live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-boli.png",
  "yoho chat b": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "cocco l ve": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-cocco-live.png",
  "yaahlan chat a1": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yaahlan.png",
  "yoho chat a": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "yoho chat c": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "party you": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-partyu.png",
  "ayome": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-ayome-chat.png",
  "hiyoo chat chat chill": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hiyoo-chat.png",
  "sugo tr": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/sugo.png",
  "yaahlan chat a2": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yaahlan.png",
  "karawan chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-karawan.png",
  "majlis": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-majlis.webp",
  "aswat chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-aswat-chat.webp",
  "imo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-imo.webp",
  "jawaker": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-jawaker.webp",
  "mazyoun": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-mazyoun.webp",
  "pubg tr 60": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-pubg-tr.webp",
  "jawaker ط·آ¬ط¸ث†ط·آ§ط¸ئ’ط·آ± ط·آ³ط¸ث†ط·آ±ط¸ظ¹ط·آ§": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-jawaker.webp",
  "i mo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-imo.webp",
  "tala party": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-tala-party.webp",
  "sohha": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-sohha.webp",
  "mico chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-mico-chat.webp",
  "amar": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-amar.webp",
  "hamster live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-hamster-live.webp",
  "hati chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-hati-chat.webp",
  "masti chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-masti-chat.webp",
  "saada chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-saada-chat.webp",
  "sango chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-sango-chat.webp",
  "taya chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-taya-chat.webp",
  "wahda": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-wahda.webp",
  "wego": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-wego.webp",
  "sawalfna chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-sawalfna-chat.webp",
  "falla": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-falla.png",
  "habby chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-habby-chat.png",
  "7star": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-7star.jpg",
  "mazag": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-mazag.png",
  "party hero": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-party-hero.png",
  "sama chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-sama-chat.png",
  "somatch": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-somatch.png",
  "top voice": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-top-voice.png",
  "wikoo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-wikoo.png",
  "yaza chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yaza-chat.png",
  "nabd chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-nabd-chat.png",
  "vone": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-vone.png",
  "bigo live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/bigo-live.png",
  "mico": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mico.png",
  "yaahlan chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yaahlan.png",
  "ahlan chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/ahlan-chat.png",
  "yalla ludo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yalla-ludo.png",
  "hago": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/hago.png",
  "nimo tv": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/nimo-tv.png",
  "sugo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/sugo.png",
  "poppo live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/poppo-live.png",
  "mtn": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mtn.png",
  "syriatel": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "likee live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/likee.png",
  "yoho waka": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "toptop chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/toptop.png",
  "haya chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/haya.jpg",
  "migo live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/migo-live.png",
  "soyo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/soyo.png",
  "chamet": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/chamet.png",
  "up live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/uplive.png",
  "kwai live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/kwai.jpg",
  "asha live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/asha-live.png",
  "mango live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mango-live.jpg",
  "liveme": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/liveme.png",
  "jaco": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/jaco.png",
};
const getVerifiedServiceArtwork = (name: string, category = "") => {
  const normalized = String(name || "").normalize("NFKC").toLocaleLowerCase("en").replace(/[\u064B-\u065F\u0670]/g, "").replace(/[^a-z0-9\u0600-\u06FF]+/g, " ").trim();
  if (/\bmtn\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mtn.png";
  if (/\bsyriatel\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png";
  if (/\bhaya\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/haya.jpg";
  if (/\bmigo\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/migo-live.png";
  if (/\bsoyo\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/soyo.png";
  if (/\bchamet\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/chamet.png";
  if (/\buplive\b|\bup live\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/uplive.png";
  if (/\bkwai\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/kwai.jpg";
  if (/\basha\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/asha-live.png";
  if (/\bmango\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mango-live.jpg";
  if (/\bliveme\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/liveme.png";
  if (/\bjaco\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/jaco.png";
  if (/\bbigo\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/bigo-live.png";
  if (/\bmico\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mico.png";
  if (/\blikee\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/likee.png";
  if (/\byoho\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png";
  if (/\btoptop\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/toptop.png";
  if (/\bhago\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/hago.png";
  if (/\bnimo\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/nimo-tv.png";
  if (/\bsugo\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/sugo.png";
  if (/\bpoppo\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/poppo-live.png";
  if (/\byaahlan\b/.test(normalized)) return "/yaahlan-official-icon.png";
  if (/\bahlan chat\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/ahlan-chat.png";
  if (/\byalla ludo\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yalla-ludo.png";
  if (catalogArtworkByName[normalized]) return catalogArtworkByName[normalized];
  if (/\b8 ?ball pool\b/.test(normalized) || category === "8Ball Pool Coins") return getCategoryArtwork("8Ball Pool Coins");
  if (/\bfree ?fire\b/.test(normalized) || category === "FREE FIRE") return getCategoryArtwork("FREE FIRE");
  if (/\bpubg\b/.test(normalized) || category === "PUBG GLOBAL") return getCategoryArtwork("PUBG GLOBAL");
  if (/\bjawaker\b/.test(normalized) || category === "Jawaker") return getCategoryArtwork("Jawaker");
  if (category.toLocaleLowerCase("en") === "chat section") return getCategoryArtwork("chat section");
  return makeLocalServiceArtwork(name, category);
};
function ServiceArtwork({ name, category = "", className = "" }: ServiceArtworkProps) {
  return <img className={["service-artwork", className].filter(Boolean).join(" ")} src={getVerifiedServiceArtwork(name, category)} alt={name} loading="lazy" decoding="async" />;
}
type CategoryArtworkProps = { name: string; imageUrl?: string; displayName?: string };
function CategoryArtwork({ name, displayName }: CategoryArtworkProps) {
  return <img src={getCategoryArtwork(name, displayName)} alt={displayName || name} loading="eager" decoding="sync" fetchPriority="high" />;
}

const istanbulDayKey = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const value = (type: string) => parts.find(part => part.type === type)?.value || "00";
  return value("year") + "-" + value("month") + "-" + value("day");
};
const money = (n: number, currency: string) => new Intl.NumberFormat("ar", { maximumFractionDigits: 2 }).format(n) + " " + currency;
const unitMoney = (n: number, currency: string) => new Intl.NumberFormat("ar", { maximumFractionDigits: 6 }).format(n) + " " + currency;
const walletDateTime = (value: any) => { try { const date = value?.toDate ? value.toDate() : value instanceof Date ? value : value?.seconds ? new Date(value.seconds * 1000) : null; return date ? new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(date).replace(",", "") : "ط·آ§ط¸â€‍ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ® ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·ع¾ط¸ث†ط¸ظ¾ط·آ±"; } catch { return "ط·آ§ط¸â€‍ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ® ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·ع¾ط¸ث†ط¸ظ¾ط·آ±"; } };
const walletTransactionTitle = (t: WalletTransaction) => t.type === "payment" ? "Payment ID : " + (t.displayId ?? t.relatedRequestId ?? t.id.slice(0, 8)) : t.type === "admin_credit" ? (t.displayId ? "ط¸â€ڑط¸ظ¹ط·آ¯ " + t.displayId : "ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ±ط·آµط¸ظ¹ط·آ¯") : t.type === "purchase" ? (t.serviceName || t.description || "ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط·آ´ط·آ­ط¸â€ ") : (t.description || "ط·آ­ط·آ±ط¸ئ’ط·آ© ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©");
const walletSignedAmount = (t: WalletTransaction) => (t.amount > 0 ? "+" : "") + unitMoney(t.amount, t.currency);
const convertWalletCurrencyAmount = (amount: number, from: string, to: string, rates: { usdToTry?: number; usdToSyp?: number }) => {
  const perUsd: Record<string, number> = { USD: 1, TRY: Number(rates.usdToTry), SYP: Number(rates.usdToSyp) };
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(perUsd[from]) || !Number.isFinite(perUsd[to]) || perUsd[from] <= 0 || perUsd[to] <= 0) return null;
  const converted = amount / perUsd[from] * perUsd[to];
  return Number.isFinite(converted) && converted > 0 ? Math.ceil((converted - 1e-9) * 100) / 100 : null;
};
const orderDateKey = (value: any) => { try { const date = value?.toDate ? value.toDate() : value instanceof Date ? value : value?.seconds ? new Date(value.seconds * 1000) : null; return date ? new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).format(date) : ""; } catch { return ""; } };
const orderDateTime = (value: any) => { try { const date = value?.toDate ? value.toDate() : value instanceof Date ? value : value?.seconds ? new Date(value.seconds * 1000) : null; return date ? new Intl.DateTimeFormat("ar", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: true }).format(date) : "ط·آ§ط¸â€‍ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ® ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·ع¾ط¸ث†ط¸ظ¾ط·آ±"; } catch { return "ط·آ§ط¸â€‍ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ® ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·ع¾ط¸ث†ط¸ظ¾ط·آ±"; } };
const statusName: Record<string,string> = { pending: "ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ©", processing: "ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ°", completed: "ط¸â€¦ط¸ئ’ط·ع¾ط¸â€¦ط¸â€‍", rejected: "ط¸â€¦ط·آ±ط¸ظ¾ط¸ث†ط·آ¶" };
const getMainServiceCategory = (service: Pick<Service, "name" | "category"> & { storeCategory?: string; provider?: string }) => {
  const storedCategory = String(service.storeCategory || "").trim();
  if (storedCategory) return storedCategory;
  const value = (String(service.category || "") + " " + String(service.name || "")).toLocaleLowerCase("ar");
  if (/(pubg|free fire|freefire|mobile legends|mlbb|roblox|fortnite|valorant|steam wallet|playstation|xbox game|brawl stars|clash of|genshin|call of duty|\bgame\b|games|ط·آ£ط¸â€‍ط·آ¹ط·آ§ط·آ¨|ط·آ§ط¸â€‍ط·آ¹ط·آ§ط·آ¨|ط·آ¨ط·آ¨ط·آ¬ط¸ظ¹|ط·آ¨ط¸ث†ط·آ¨ط·آ¬ط¸ظ¹|ط¸ظ¾ط·آ±ط¸ظ¹ ط¸ظ¾ط·آ§ط¸ظ¹ط·آ±|ط·آ´ط·آ­ط¸â€  ط¸â€‍ط·آ¹ط·آ¨ط·آ©|ط·آ´ط·آ­ط¸â€  ط·آ£ط¸â€‍ط·آ¹ط·آ§ط·آ¨)/i.test(value)) return "ط·آ´ط·آ­ط¸â€  ط·آ§ط¸â€‍ط·آ£ط¸â€‍ط·آ¹ط·آ§ط·آ¨";
  if (/(syriatel|mtn|syr|zain|asia ?cell|asiasell|touch|alfa|mtc|turkcell|vodafone|orange|telekom|talk ?talk|mobile balance|phone balance|mobile top.?up|top.?up|recharge|ط·آ±ط·آµط¸ظ¹ط·آ¯ ط¸â€،ط·آ§ط·ع¾ط¸ظ¾|ط·آ´ط·آ­ط¸â€  ط·آ±ط·آµط¸ظ¹ط·آ¯|ط·آ§ط·ع¾ط·آµط·آ§ط¸â€‍ط·آ§ط·ع¾|ط¸ظ¾ط¸ث†ط·آ§ط·ع¾ط¸ظ¹ط·آ± ط·آ§ط¸â€‍ط¸ئ’ط¸â€،ط·آ±ط·آ¨ط·آ§ط·طŒ|electricity bill)/i.test(value)) return "ط·آ§ط¸â€‍ط·آ§ط·ع¾ط·آµط·آ§ط¸â€‍ط·آ§ط·ع¾ ط¸ث†ط·آ´ط·آ­ط¸â€  ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯";
  if (/(itunes|apple gift|app store|google play|play store|gift ?card|steam card|raz(er)? gold|riot points|nintendo|ط·آ¨ط·آ·ط·آ§ط¸â€ڑط·آ§ط·ع¾ ط·آ±ط¸â€ڑط¸â€¦ط¸ظ¹ط·آ©|ط·آ¨ط·آ·ط·آ§ط¸â€ڑط·آ© ط¸â€،ط·آ¯ط¸ظ¹ط·آ©|ط·آ¨ط·آ·ط·آ§ط¸â€ڑط·آ§ط·ع¾ ط¸â€،ط·آ¯ط·آ§ط¸ظ¹ط·آ§|ط¸â€¦ط·ع¾ط·آ¬ط·آ± ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑط·آ§ط·ع¾)/i.test(value)) return "ط·آ§ط¸â€‍ط·آ¨ط·آ·ط·آ§ط¸â€ڑط·آ§ط·ع¾ ط¸ث†ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ§ط·آ¬ط·آ± ط·آ§ط¸â€‍ط·آ±ط¸â€ڑط¸â€¦ط¸ظ¹ط·آ©";
  if (/(netflix|shahid|osn|tod|spotify|youtube premium|prime video|disney|crunchyroll|iptv|tv subscription|ط·آ§ط·آ´ط·ع¾ط·آ±ط·آ§ط¸ئ’|ط·آ§ط·آ´ط·ع¾ط·آ±ط·آ§ط¸ئ’ط·آ§ط·ع¾|ط·آ¨ط·آ« ط¸ث†ط¸â€¦ط·آ´ط·آ§ط¸â€،ط·آ¯ط·آ©|streaming)/i.test(value)) return "ط·آ§ط¸â€‍ط·آ§ط·آ´ط·ع¾ط·آ±ط·آ§ط¸ئ’ط·آ§ط·ع¾ ط¸ث†ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑط·آ§ط·ع¾";
  if (/(papara|paycell|wallet|e.?wallet|iban|bank transfer|ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©|ط¸â€¦ط·آ­ط·آ§ط¸ظ¾ط·آ¸ ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹ط·آ©|ط·آ¯ط¸ظ¾ط·آ¹ ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹|ط¸â€¦ط·آ¯ط¸ظ¾ط¸ث†ط·آ¹ط·آ§ط·ع¾ ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹ط·آ©)/i.test(value)) return "ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ظ¾ط·آ¸ ط¸ث†ط·آ§ط¸â€‍ط¸â€¦ط·آ¯ط¸ظ¾ط¸ث†ط·آ¹ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹ط·آ©";
  if (/(tiktok|instagram|facebook|youtube views|followers|likes|social media|telegram members|ط¸â€¦ط·ع¾ط·آ§ط·آ¨ط·آ¹|ط¸â€¦ط·آ´ط·آ§ط¸â€،ط·آ¯|ط·آ¥ط·آ¹ط·آ¬ط·آ§ط·آ¨|ط¸â€‍ط·آ§ط¸ظ¹ط¸ئ’|ط·آ³ط¸ث†ط·آ´ط¸ظ¹ط·آ§ط¸â€‍|ط·آ§ط¸â€ ط·آ³ط·ع¾ط·ط›ط·آ±ط·آ§ط¸â€¦|ط·ع¾ط¸ظ¹ط¸ئ’ ط·ع¾ط¸ث†ط¸ئ’)/i.test(value)) return "ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ³ط¸ث†ط·آ´ط¸ظ¹ط·آ§ط¸â€‍ ط¸â€¦ط¸ظ¹ط·آ¯ط¸ظ¹ط·آ§";
  return "ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¯ط·آ±ط·آ¯ط·آ´ط·آ©";
};

export default function App() {
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try { return (localStorage.getItem("ibnalarabstore-theme") as "dark" | "light") || "dark"; }
    catch { return "dark"; }
  });
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [adminPasswordConfirm, setAdminPasswordConfirm] = useState("");
  const [mode, setMode] = useState<"login" | "register">("login");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pushListenerEnabled, setPushListenerEnabled] = useState(false);
  const pushMessageUnsubscribeRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    let active = true;
    const attachForegroundListener = async () => {
      if (!user || !("Notification" in window) || Notification.permission !== "granted") return;
      try {
        if (!(await isSupported()) || !active) return;
        pushMessageUnsubscribeRef.current?.();
        pushMessageUnsubscribeRef.current = onMessage(getMessaging(), async payload => {
          const title = payload.data?.title || payload.notification?.title || "ط·آ§ط·آ¨ط¸â€  ط·آ§ط¸â€‍ط·آ¹ط·آ±ط·آ¨ ط·آ³ط·ع¾ط¸ث†ط·آ±";
          const body = payload.data?.body || payload.notification?.body || "ط¸â€‍ط·آ¯ط¸ظ¹ط¸ئ’ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯";
          try {
            const registration = await navigator.serviceWorker.getRegistration("/");
            if (!registration || Notification.permission !== "granted") throw new Error("Browser notification is unavailable.");
            await registration.showNotification(title, {
              body,
              icon: "/favicon.svg",
              badge: "/favicon.svg",
              data: payload.data || { url: "/" }
            });
          } catch {
            setNotice(title + " أ¢â‚¬â€‌ " + body);
          }
        });
      } catch {
        // Push is optional; an unsupported browser must not affect storefront use.
      }
    };
    void attachForegroundListener();
    return () => {
      active = false;
      pushMessageUnsubscribeRef.current?.();
      pushMessageUnsubscribeRef.current = null;
    };
  }, [user, pushListenerEnabled]);
  useEffect(() => {
    if (!error && !notice) return;
    const timeout = window.setTimeout(() => {
      setError("");
      setNotice("");
    }, 3000);
    return () => window.clearTimeout(timeout);
  }, [error, notice]);
  const [globalSearch, setGlobalSearch] = useState("");
  const [selectedSearchApp, setSelectedSearchApp] = useState("");
  const [services, setServices] = useState<Service[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [orderCheckBusyId, setOrderCheckBusyId] = useState<string | null>(null);
  const [manualOrderCheckBusy, setManualOrderCheckBusy] = useState(false);
  const [manualOrderCheckOffset, setManualOrderCheckOffset] = useState(0);
  const [selected, setSelected] = useState("");
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState("");
  const [target, setTarget] = useState("");
  const [supplierParamValues, setSupplierParamValues] = useState<Record<string, string>>({});
  const [quantity, setQuantity] = useState("1");
  const [billingAmount, setBillingAmount] = useState("");
  const [adminTab, setAdminTab] = useState<"orders" | "deposits" | "users" | "wallets" | "announcements" | "exchange" | "alayhamcellCatalog" | "categories" | "store" | "walletRates">("alayhamcellCatalog");
  const [desktopLayout, setDesktopLayout] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 760px)").matches);
  const isAdminStorefrontMode = profile?.role === "admin" && adminTab === "store";
  const [orderDateFrom, setOrderDateFrom] = useState(() => istanbulDayKey());
  const [orderDateTo, setOrderDateTo] = useState(() => istanbulDayKey());
  const [orderSearch, setOrderSearch] = useState("");
  const [orderStatusFilter, setOrderStatusFilter] = useState("all");
  const [orderSourceFilter, setOrderSourceFilter] = useState("all");

  const [exchangeRates, setExchangeRates] = useState<{usdToTry:number;usdToSyp:number;updatedAt?:any;updatedBy?:string}|null>(null);
  const [rateTry, setRateTry] = useState("40");
  const [rateSyp, setRateSyp] = useState("12000");
  const [favoriteServiceIds, setFavoriteServiceIds] = useState<string[]>([]);
  const [walletData, setWalletData] = useState<Wallet>({ walletType: "prepaid", creditLimit: 0, balances: { TRY: 0, USD: 0, SYP: 0 } });
  const [depositRequests, setDepositRequests] = useState<DepositRequest[]>([]);
  const [customerOrdersPage, setCustomerOrdersPage] = useState(1);
  const [walletTransactions, setWalletTransactions] = useState<WalletTransaction[]>([]);
  const [customerWalletTransactionsPage, setCustomerWalletTransactionsPage] = useState(1);
  const [walletTransactionsCursor, setWalletTransactionsCursor] = useState<any>(null);
  const [walletTransactionsHasMore, setWalletTransactionsHasMore] = useState(false);
  const [adminWalletData, setAdminWalletData] = useState<Wallet>({ walletType: "prepaid", creditLimit: 0, balances: { TRY: 0, USD: 0, SYP: 0 }, debts: { TRY: 0, USD: 0, SYP: 0 } });
  const [adminWalletTransactions, setAdminWalletTransactions] = useState<WalletTransaction[]>([]);
  const [adminWalletTransactionsCursor, setAdminWalletTransactionsCursor] = useState<any>(null);
  const [adminWalletTransactionsHasMore, setAdminWalletTransactionsHasMore] = useState(false);
  const [walletUsers, setWalletUsers] = useState<Profile[]>([]);
  const [depositAmount, setDepositAmount] = useState("");
  const [depositCurrency, setDepositCurrency] = useState("TRY");
  const [depositMethod, setDepositMethod] = useState("ط·ع¾ط·آ­ط¸ث†ط¸ظ¹ط¸â€‍ ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹");
  const [depositReceiptDataUrl, setDepositReceiptDataUrl] = useState("");
  const [walletDepositRates, setWalletDepositRates] = useState({ usdFrom: 164, usdToTry: 8190, sypFrom: 30000, sypToTry: 9080 });
  const [walletRateUsdFrom, setWalletRateUsdFrom] = useState('164');
  const [walletRateUsdTo, setWalletRateUsdTo] = useState('8190');
  const [walletRateSypFrom, setWalletRateSypFrom] = useState('30000');
  const [walletRateSypTo, setWalletRateSypTo] = useState('9080');
  const depositPreviewCredit = (() => {
    const amount = Number(depositAmount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return null;
    const converted = depositCurrency === "USD" ? amount * walletDepositRates.usdToTry / walletDepositRates.usdFrom : depositCurrency === "SYP" ? amount * walletDepositRates.sypToTry / walletDepositRates.sypFrom : amount;
    const credited = Math.round((converted + Number.EPSILON) * 100) / 100;
    const appliedToDebt = walletData.walletType === "postpaid" ? Math.min(Number(walletData.debts?.TRY || 0), credited) : 0;
    return { credited, appliedToDebt, addedToBalance: Math.max(0, credited - appliedToDebt) };
  })();
  const [walletTarget, setWalletTarget] = useState("");
  const [walletTypeEdit, setWalletTypeEdit] = useState<"prepaid" | "postpaid">("prepaid");
  const [walletCreditLimit, setWalletCreditLimit] = useState("0");
  const [walletCreditCurrency, setWalletCreditCurrency] = useState("TRY");
  const [userSearch, setUserSearch] = useState("");
  const [selectedPricingUser, setSelectedPricingUser] = useState("");
  const [pricingServiceId, setPricingServiceId] = useState("");
  const [pricingAmount, setPricingAmount] = useState("");
  const [pricingMode, setPricingMode] = useState<"general" | "app">("general");
  const [pricingGeneralPercent, setPricingGeneralPercent] = useState("");
  const [pricingAppName, setPricingAppName] = useState("");
  const [pricingAppPercent, setPricingAppPercent] = useState("");
  const [walletAddAmount, setWalletAddAmount] = useState("");
  const [walletAddCurrency, setWalletAddCurrency] = useState("TRY");
  const [customerPage, setCustomerPage] = useState<"home" | "orders" | "wallet" | "deposit" | "account" | "about" | "favorites">("home");
  const [menuOpen, setMenuOpen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [customerProfileEditing, setCustomerProfileEditing] = useState(false);
  const [surname, setSurname] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [applicationId, setApplicationId] = useState("");
  const [applicationName, setApplicationName] = useState("");
  const [photoDataUrl, setPhotoDataUrl] = useState("");
  const [notifications, setNotifications] = useState<UserNotification[]>([]);
  const [adminInbox, setAdminInbox] = useState<UserNotification[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [pushStatus, setPushStatus] = useState("");
  const [announcementMessage, setAnnouncementMessage] = useState("");
  const [announcementMode, setAnnouncementMode] = useState<"choose" | "all" | "single">("choose");
  const [directMessageUsers, setDirectMessageUsers] = useState<Profile[]>([]);
  const [directMessageUserId, setDirectMessageUserId] = useState("");
  const [directMessageUsersLoading, setDirectMessageUsersLoading] = useState(false);
  const [dailyCounters, setDailyCounters] = useState({ dateKey: "", deposits: 0, shipments: 0 });
  const [storeGreeting, setStoreGreeting] = useState("");
  const [istanbulToday, setIstanbulToday] = useState(() => istanbulDayKey());

  useEffect(() => {
    const refreshDay = () => setIstanbulToday(istanbulDayKey());
    refreshDay();
    const timer = window.setInterval(refreshDay, 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!user || profile?.role !== "customer" || customerPage !== "home") {
      setStoreGreeting("");
      return;
    }
    const hourParts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Istanbul", hour: "2-digit", hourCycle: "h23"
    }).formatToParts(new Date());
    const hour = Number(hourParts.find(part => part.type === "hour")?.value ?? 0);
    const customerDisplayName = [profile.customerName, profile.surname]
      .map(value => String(value || "").trim()).filter(Boolean).join(" ") || String(profile.displayName || "").trim();
    const greetingName = customerDisplayName ? " ط¸ظ¹ط·آ§ " + customerDisplayName : "";
    if (hour >= 5 && hour < 12) {
      setStoreGreeting("ط·آµط·آ¨ط·آ§ط·آ­ ط·آ§ط¸â€‍ط·آ®ط¸ظ¹ط·آ±" + greetingName + " ظ‹ع؛إ’آ¹ ط¸â€ ط¸ث†ط·آ±ط·ع¾ ط¸â€¦ط·ع¾ط·آ¬ط·آ± ط·آ§ط·آ¨ط¸â€  ط·آ§ط¸â€‍ط·آ¹ط·آ±ط·آ¨ط·إ’ ط¸â€ ط·ع¾ط¸â€¦ط¸â€ ط¸â€° ط¸â€‍ط¸ئ’ ط¸ظ¹ط¸ث†ط¸â€¦ط·آ§ط¸â€¹ ط·آ¬ط¸â€¦ط¸ظ¹ط¸â€‍ط·آ§ط¸â€¹ ط¸ث†ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ¦ط·آ§ط¸â€¹ ط·آ¨ط·آ§ط¸â€‍ط·آ®ط¸ظ¹ط·آ± ط¸ث†ط·آ§ط¸â€‍ط¸â€ ط·آ¬ط·آ§ط·آ­.");
    } else if (hour >= 12 && hour < 18) {
      setStoreGreeting("ط·آ£ط¸â€،ط¸â€‍ط·آ§ط¸â€¹ ط¸ث†ط·آ³ط¸â€،ط¸â€‍ط·آ§ط¸â€¹" + greetingName + " أ¢ع©â‚¬أ¯آ¸عˆ ط¸â€ ط¸ث†ط·آ±ط·ع¾ ط·آ§ط·آ¨ط¸â€  ط·آ§ط¸â€‍ط·آ¹ط·آ±ط·آ¨ط·إ’ ط¸â€ ط·ع¾ط¸â€¦ط¸â€ ط¸â€° ط¸â€‍ط¸ئ’ ط¸ث†ط¸â€ڑط·ع¾ط·آ§ط¸â€¹ ط·آ³ط·آ¹ط¸ظ¹ط·آ¯ط·آ§ط¸â€¹ ط¸ث†ط·ع¾ط·آ¬ط·آ±ط·آ¨ط·آ© ط·ع¾ط·آ³ط¸ث†ط¸â€ڑ ط¸â€¦ط¸â€¦ط·ع¾ط·آ¹ط·آ©.");
    } else {
      setStoreGreeting("ط¸â€¦ط·آ³ط·آ§ط·طŒ ط·آ§ط¸â€‍ط·آ®ط¸ظ¹ط·آ±" + greetingName + " ظ‹ع؛إ’â„¢ ط·آ³ط·آ¹ط·آ¯ط·آ§ط·طŒ ط·آ¨ط·آ²ط¸ظ¹ط·آ§ط·آ±ط·ع¾ط¸ئ’ ط¸â€‍ط¸â€¦ط·ع¾ط·آ¬ط·آ± ط·آ§ط·آ¨ط¸â€  ط·آ§ط¸â€‍ط·آ¹ط·آ±ط·آ¨ط·إ’ ط¸â€ ط·ع¾ط¸â€¦ط¸â€ ط¸â€° ط¸â€‍ط¸ئ’ ط·آ£ط¸â€¦ط·آ³ط¸ظ¹ط·آ© ط·آ³ط·آ¹ط¸ظ¹ط·آ¯ط·آ© ط¸ث†ط·ع¾ط·آ¬ط·آ±ط·آ¨ط·آ© ط·ع¾ط·آ³ط¸ث†ط¸â€ڑ ط¸â€¦ط¸â€¦ط·ع¾ط·آ¹ط·آ©.");
    }
  }, [user?.uid, profile?.role, profile?.displayName, profile?.customerName, profile?.surname, customerPage]);
  // These public, low-change documents are fetched once per page session instead
  // of holding global snapshot listeners open for every visitor.
  useEffect(() => {
    getDoc(doc(db, "settings", "exchangeRates")).then(snap => {
      const data = snap.exists() ? snap.data() : null;
      if (data && Number(data.usdToTry) > 0 && Number(data.usdToSyp) > 0) { setExchangeRates(data as any); setRateTry(String(data.usdToTry)); setRateSyp(String(data.usdToSyp)); }
      else setExchangeRates(null);
    }).catch(e => console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آµط·آ±ط¸ظ¾:", e.message));
    getDoc(doc(db, "settings", "walletDepositRates")).then(snap => {
      const data = snap.exists() ? snap.data() : {};
      setWalletDepositRates({ usdFrom: Number(data.usdFrom) > 0 ? Number(data.usdFrom) : 164, usdToTry: Number(data.usdToTry) > 0 ? Number(data.usdToTry) : 8190, sypFrom: Number(data.sypFrom) > 0 ? Number(data.sypFrom) : 30000, sypToTry: Number(data.sypToTry) > 0 ? Number(data.sypToTry) : 9080 });
    }).catch(e => console.warn("Wallet deposit rates load failed:", e.message));
    getDoc(doc(db, "publicStats", "daily")).then(snap => {
      const data = snap.exists() ? snap.data() : {};
      setDailyCounters({ dateKey: String(data.dateKey || ""), deposits: Number(data.deposits || 0), shipments: Number(data.shipments || 0) });
    }).catch(e => console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¹ط·آ¯ط·آ§ط·آ¯ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ط·آ©:", e.message));
  }, []);
  useEffect(() => {
    if (!user || !["admin", "Admin"].includes(String(profile?.role || ""))) return;
    let active = true;
    void (async () => {
      try {
        const idToken = await user.getIdToken();
        const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/wallet-deposit-rates", { headers: { Authorization: "Bearer " + idToken } });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok) throw new Error(result.error || "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آµط·آ±ط¸ظ¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ظ¾ط·آ¸.");
        const data = result.rates || {};
        if (active) {
          setWalletRateUsdFrom(String(data.usdFrom || 164));
          setWalletRateUsdTo(String(data.usdToTry || 8190));
          setWalletRateSypFrom(String(data.sypFrom || 30000));
          setWalletRateSypTo(String(data.sypToTry || 9080));
        }
      } catch (error) {
        if (active) console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آµط·آ±ط¸ظ¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ظ¾ط·آ¸:", error instanceof Error ? error.message : error);
      }
    })();
    return () => { active = false; };
  }, [user, profile?.role]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("ibnalarabstore-theme", theme); } catch {}
  }, [theme]);
  useEffect(() => {
    const viewport = document.querySelector('meta[name="viewport"]') as HTMLMetaElement | null;
    if (!viewport) return;
    const setZoom = (scale: number) => {
      viewport.content = `width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=5, user-scalable=yes, viewport-fit=cover`;
      if (scale !== 1) viewport.content = `width=device-width, initial-scale=${scale}, minimum-scale=1, maximum-scale=5, user-scalable=yes, viewport-fit=cover`;
    };
    let lastTap = 0;
    let zoomed = false;
    const toggleZoom = () => { zoomed = !zoomed; setZoom(zoomed ? 1.6 : 1); };
    const onTouchEnd = (event: TouchEvent) => {
      if (event.changedTouches.length !== 1) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, button, a")) { lastTap = 0; return; }
      const now = Date.now();
      if (now - lastTap < 320) { toggleZoom(); lastTap = 0; }
      else lastTap = now;
    };
    const onDoubleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest("input, textarea, select, button, a")) toggleZoom();
    };
    setZoom(1);
    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("dblclick", onDoubleClick);
    return () => {
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("dblclick", onDoubleClick);
    };
  }, []);


  useEffect(() => onAuthStateChanged(auth, async current => {
    setUser(current); setProfile(null); setError("");
    if (current) {
      try {
        const ref = doc(db, "users", current.uid);
        // Existing accounts (especially admin) need only a read, not a transaction.
        const existing = await getDoc(ref);
        if (existing.exists()) {
          const data = existing.data();
          const role = String(data.role || "customer").toLowerCase();
          if (role === "admin" || data.accountNumber !== undefined) {
            setProfile({ ...data, role: role === "admin" ? "admin" : "customer" } as Profile);
          } else {
            let resolvedProfile: Profile | null = null;
            await runTransaction(db, async tx => {
              const latest = await tx.get(ref);
              if (!latest.exists()) throw new Error("ط¸â€¦ط¸â€‍ط¸ظ¾ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨ ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط¸ث†ط·آ¬ط¸ث†ط·آ¯ط·â€؛ ط·آ£ط·آ¹ط·آ¯ ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍.");
              const latestData = latest.data();
              if (latestData.accountNumber !== undefined) {
                resolvedProfile = { ...latestData, role: "customer" } as Profile;
                return;
              }
              const counterRef = doc(db, "counters", "accounts");
              const counterSnap = await tx.get(counterRef);
              const accountNumber = (counterSnap.exists() ? Number(counterSnap.data().value) : 99) + 1;
              tx.set(counterRef, { value: accountNumber, updatedAt: serverTimestamp() });
              tx.set(doc(db, "counterMetadata", "accounts"), { lastDocumentId: current.uid, updatedAt: serverTimestamp() });
              tx.update(ref, { accountNumber });
              resolvedProfile = { ...latestData, accountNumber, role: "customer" } as Profile;
            });
            if (resolvedProfile) setProfile(resolvedProfile);
          }
        } else {
          let resolvedProfile: Profile | null = null;
          await runTransaction(db, async tx => {
            const latest = await tx.get(ref);
            if (latest.exists()) {
              const data = latest.data();
              resolvedProfile = { ...data, role: String(data.role || "customer").toLowerCase() === "admin" ? "admin" : "customer" } as Profile;
              return;
            }
            const counterRef = doc(db, "counters", "accounts");
            const counterSnap = await tx.get(counterRef);
            const accountNumber = (counterSnap.exists() ? Number(counterSnap.data().value) : 99) + 1;
            const fresh = { uid: current.uid, accountNumber, email: current.email ?? "", displayName: "", role: "customer", createdAt: serverTimestamp() };
            tx.set(counterRef, { value: accountNumber, updatedAt: serverTimestamp() });
              tx.set(doc(db, "counterMetadata", "accounts"), { lastDocumentId: current.uid, updatedAt: serverTimestamp() });
            tx.set(ref, fresh);
            resolvedProfile = fresh as Profile;
          });
          if (resolvedProfile) setProfile(resolvedProfile);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط¸â€¦ط¸â€‍ط¸ظ¾ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨");
        console.error("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط¸â€¦ط¸â€‍ط¸ظ¾ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨:", e);
      }
    }
    setAuthReady(true);
  }), []);

  useEffect(() => {
    if (!user || !profile) {
      setServices([]); setOrders([]); setDepositRequests([]); setWalletTransactions([]);
      return;
    }
    const isAdmin = profile.role === "admin";
    const cleanups: Array<() => void> = [];

    const customerStorefrontActive = !isAdmin || isAdminStorefrontMode;
    if (customerStorefrontActive && (customerPage === "home" || customerPage === "favorites")) {
      cleanups.push(onSnapshot(query(collection(db, "users", user.uid, "favorites"), limit(100)), snap =>
        setFavoriteServiceIds(snap.docs.map(item => item.id)),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط¸ظ¾ط·آ¶ط¸â€‍ط·آ©: " + e.message)));
    } else if (!customerStorefrontActive || customerPage !== "home" && customerPage !== "favorites") setFavoriteServiceIds([]);

    // Customer pages load their own records only when opened.
    if (customerStorefrontActive && customerPage === "orders") {
      cleanups.push(onSnapshot(query(collection(db, "orders"), where("userId", "==", user.uid), orderBy("createdAt", "desc"), limit(50)), snap =>
        setOrders(snap.docs.map(d => ({ id: d.id, ...d.data() } as Order))),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾: " + e.message)));
    } else if (customerPage !== "orders") setOrders([]);

    // Pending-deposit state is needed only on the deposit screen; avoid a
    // permanent per-customer listener on every other page.
    if (customerStorefrontActive && customerPage === "deposit") {
      cleanups.push(onSnapshot(query(collection(db, "depositRequests"), where("userId", "==", user.uid), limit(50)), snap =>
        setDepositRequests(snap.docs.map(d => ({ id: d.id, ...d.data() } as DepositRequest))),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹: " + e.message)));
    } else setDepositRequests([]);

    if (customerStorefrontActive && customerPage === "wallet") {
      cleanups.push(onSnapshot(doc(db, "wallets", user.uid), snap =>
        setWalletData(snap.exists() ? snap.data() as Wallet : { walletType: "prepaid", creditLimit: 0, balances: { TRY: 0, USD: 0, SYP: 0 } }),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©: " + e.message)));
      cleanups.push(onSnapshot(query(collection(db, "walletTransactions"), where("userId", "==", user.uid), orderBy("createdAt", "desc"), limit(50)), snap => {
        setWalletTransactions(snap.docs.map(d => ({ id: d.id, ...d.data() } as WalletTransaction)));
        setWalletTransactionsCursor(snap.docs[snap.docs.length - 1] || null);
        setWalletTransactionsHasMore(snap.docs.length === 50);
      }, e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ³ط·آ¬ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©: " + e.message)));
    } else { setWalletTransactions([]); setWalletTransactionsCursor(null); setWalletTransactionsHasMore(false); setCustomerWalletTransactionsPage(1); }

    if (notificationOpen) {
      cleanups.push(onSnapshot(query(collection(db, "users", user.uid, "notifications"), orderBy("createdAt", "desc"), limit(50)), snap =>
        setNotifications(snap.docs.map(d => ({ id: d.id, ...d.data() } as UserNotification)).slice(0, 50)),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾: " + e.message)));
      cleanups.push(onSnapshot(query(collection(db, "announcements"), orderBy("createdAt", "desc"), limit(20)), snap =>
        setAnnouncements(snap.docs.map(d => ({ id: d.id, ...d.data() } as Announcement)).slice(0, 20)),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¥ط·آ¹ط¸â€‍ط·آ§ط¸â€ ط·آ§ط·ع¾: " + e.message)));
      if (isAdmin) cleanups.push(onSnapshot(query(collection(db, "adminInbox"), orderBy("createdAt", "desc"), limit(50)), snap =>
        setAdminInbox(snap.docs.map(d => ({ id: d.id, ...d.data() } as UserNotification)).slice(0, 50)),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·ع¾ط¸â€ ط·آ¨ط¸ظ¹ط¸â€،ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ©: " + e.message)));
    } else {
      setNotifications([]); setAnnouncements([]); setAdminInbox([]);
    }

    return () => cleanups.forEach(unsubscribe => unsubscribe());
  }, [user, profile?.role, customerPage, notificationOpen, isAdminStorefrontMode]);

  // The approved private GitHub JSON catalog is the only storefront source.
  useEffect(() => {
    if (!user || !profile) return;
    const isAdmin = profile.role === "admin";
    const storefrontOpen = isAdmin
      ? adminTab === "store"
      : customerPage === "home" || customerPage === "favorites";
    if (!storefrontOpen) return;

    let active = true;
    let loading = false;
    let pricedCatalogRevision = "";
    let pricedCatalogStatusSignature = "";
    let pricedServices: Service[] | null = null;
    const controller = new AbortController();
    const accountHasAssignedMarkup = profile?.role === "admin" ||
      Number.isFinite(profile?.customMarkupPercent) ||
      Object.values(profile?.customServiceMarkupPercents || {}).some(value => Number.isFinite(value));
    const loadPublicServices = async () => {
      if (loading) return;
      loading = true;
      try {
        const response = await fetch((["127.0.0.1", "localhost"].includes(window.location.hostname))
          ? "/__local_api/api/store/services"
          : "https://ibnalarabstore-telegram.onrender.com/api/store/services", {
          method: "GET", headers: { Accept: "application/json" }, signal: controller.signal
        });
        const result = await response.json();
        if (!response.ok || result?.ok !== true || !Array.isArray(result.data)) {
          throw new Error(result?.error || "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط¸ئ’ط·ع¾ط·آ§ط¸â€‍ط¸ث†ط·آ¬ ط·آ§ط¸â€‍ط¸â€¦ط·آ¹ط·ع¾ط¸â€¦ط·آ¯.");
        }

        const publicCatalog = result.data as Service[];
        let customerCatalog = publicCatalog.map(item => item.provider === "alayhamcell"
          ? { ...item, supplierPriceReady: false }
          : item);

        // Show the approved public products immediately; customer-specific prices
        // are applied only after the authenticated pricing endpoint verifies them.
        if (active) setServices(customerCatalog);

        const supplierProducts = publicCatalog.filter(item => item.provider === "alayhamcell");
        const statusSignature = supplierProducts.map(item =>
          item.id + ":" + (item.pricePending === true ? "pending" : "ready")
        ).join("|");

        if (supplierProducts.length && accountHasAssignedMarkup && (
          !pricedCatalogRevision ||
          pricedCatalogRevision !== String(result.catalogRevision || "") ||
          statusSignature !== pricedCatalogStatusSignature
        )) {
          const idToken = await user.getIdToken();
          const pricingResponse = await fetch("https://ibnalarabstore-telegram.onrender.com/api/store/prices", {
            method: "POST",
            headers: {
              Authorization: "Bearer " + idToken,
              "Content-Type": "application/json",
              Accept: "application/json"
            },
            body: JSON.stringify({}),
            signal: controller.signal
          });
          const pricingResult = await pricingResponse.json().catch(() => ({}));
          if (!pricingResponse.ok || pricingResult?.ok !== true || !pricingResult.prices ||
              String(pricingResult.catalogRevision || "") !== String(result.catalogRevision || "")) {
            throw new Error(pricingResult?.error || "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط¸â€‍ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨.");
          }
          pricedServices = publicCatalog.map(item => {
            if (item.provider !== "alayhamcell") return item;
            const price = pricingResult.prices[item.id];
            const ready = item.pricePending !== true && typeof price === "number" && Number.isFinite(price) && price > 0;
            return { ...item, ...(ready ? { price } : {}), supplierPriceReady: ready };
          });
          pricedCatalogRevision = String(result.catalogRevision || "");
          pricedCatalogStatusSignature = statusSignature;
        }

        if (active) {
          customerCatalog = pricedServices || customerCatalog;
          setServices(customerCatalog);
          if (result.stale !== true) setError("");
        }
      } catch (err: any) {
        if (active && err?.name !== "AbortError") {
          setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط¸ئ’ط·ع¾ط·آ§ط¸â€‍ط¸ث†ط·آ¬ ط·آ§ط¸â€‍ط¸â€¦ط·آ¹ط·ع¾ط¸â€¦ط·آ¯ ط·آ£ط¸ث† ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ ط¸â€¦ط¸â€  ط·آ³ط·آ¹ط·آ± ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©. ط·آ­ط·آ§ط¸ث†ط¸â€‍ ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ« ط·آ§ط¸â€‍ط·آµط¸ظ¾ط·آ­ط·آ© ط·آ¨ط·آ¹ط·آ¯ ط¸â€ڑط¸â€‍ط¸ظ¹ط¸â€‍.");
        }
      } finally {
        loading = false;
      }
    };

    void loadPublicServices();
    const refreshTimer = window.setInterval(() => { void loadPublicServices(); }, 60_000);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(refreshTimer);
    };
  }, [user, profile?.role, profile?.customMarkupPercent, JSON.stringify(profile?.customServiceMarkupPercents || {}), JSON.stringify(profile?.customPrices || {}), adminTab, customerPage]);


  useEffect(() => {
    // Heavy admin collections are live-loaded only while their section is open.
    if (!user || profile?.role !== "admin") return;
    const cleanups: Array<() => void> = [];
    if (adminTab === "orders") {
      cleanups.push(onSnapshot(query(collection(db, "orders"), orderBy("createdAt", "desc"), limit(100)), snap =>
        setOrders(snap.docs.map(d => ({ id: d.id, ...d.data() } as Order))),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾: " + e.message)));
    }
    if (adminTab === "deposits") {
      cleanups.push(onSnapshot(query(collection(db, "depositRequests"), orderBy("createdAt", "desc"), limit(100)), snap =>
        setDepositRequests(snap.docs.map(d => ({ id: d.id, ...d.data() } as DepositRequest))),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹: " + e.message)));
      cleanups.push(onSnapshot(query(collection(db, "users"), limit(100)), snap =>
        setWalletUsers(snap.docs.map(d => d.data() as Profile)),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ط·آ§ط·ع¾ ط·آ£ط·آµط·آ­ط·آ§ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ط·آ§ط·ع¾: " + e.message)));
    }
    if (adminTab === "users" || adminTab === "wallets") {
      cleanups.push(onSnapshot(query(collection(db, "users"), limit(100)), snap =>
        setWalletUsers(snap.docs.map(d => d.data() as Profile)),
        e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط¸â€ڑط·آ§ط·آ¦ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط¸ظ¹ط¸â€ : " + e.message)));
    }
    return () => cleanups.forEach(unsubscribe => unsubscribe());
  }, [user, profile?.role, adminTab]);

  useEffect(() => {
    if (!user || profile?.role !== "admin" || adminTab !== "wallets" || !walletTarget) {
      setAdminWalletData({ walletType: "prepaid", creditLimit: 0, balances: { TRY: 0, USD: 0, SYP: 0 }, debts: { TRY: 0, USD: 0, SYP: 0 } });
      setAdminWalletTransactions([]);
      return;
    }
    const walletRef = doc(db, "wallets", walletTarget);
    const ledgerQuery = query(collection(db, "walletTransactions"), where("userId", "==", walletTarget), orderBy("createdAt", "desc"), limit(50));
    const stopWallet = onSnapshot(walletRef, snap => { const data = snap.exists() ? snap.data() as Wallet : { walletType: "prepaid" as const, creditLimit: 0, creditLimitCurrency: "TRY", balances: { TRY: 0, USD: 0, SYP: 0 }, debts: { TRY: 0, USD: 0, SYP: 0 } }; setAdminWalletData(data); setWalletTypeEdit(data.walletType || "prepaid"); setWalletCreditLimit(String(data.creditLimit || 0)); setWalletCreditCurrency(data.creditLimitCurrency || "TRY"); }, e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯ط·آ©: " + e.message));
    setAdminWalletTransactions([]); setAdminWalletTransactionsCursor(null); setAdminWalletTransactionsHasMore(false);
    const stopLedger = onSnapshot(ledgerQuery, snap => {
      setAdminWalletTransactions(snap.docs.map(d => ({ id: d.id, ...d.data() } as WalletTransaction)));
      setAdminWalletTransactionsCursor(snap.docs[snap.docs.length - 1] || null);
      setAdminWalletTransactionsHasMore(snap.docs.length === 50);
    }, e => setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ³ط·آ¬ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯ط·آ©: " + e.message));
    return () => { stopWallet(); stopLedger(); };
  }, [user, profile?.role, adminTab, walletTarget]);

  useEffect(() => {
    setCustomerName(profile?.customerName || profile?.displayName || "");
    setSurname(profile?.surname || "");
    setBirthDate(profile?.birthDate || "");
    setApplicationId(profile?.applicationId || "");
    setApplicationName(profile?.applicationName || "");
    setPhotoDataUrl(profile?.photoDataUrl || "");
  }, [profile?.uid]);

  const isCustomerCatalogServiceVisible = (service: Service) => service.provider === "alayhamcell"
    // A customer must have a percentage explicitly assigned in User Management:
    // either a general percentage or an override for this exact service.
    // A supplier price response alone must never make an unpriced account visible.
    ? (profile?.role === "admin" ||
        Number.isFinite(profile?.customMarkupPercent) ||
        Number.isFinite(profile?.customServiceMarkupPercents?.[service.id])) &&
      service.catalogVisible !== false && service.supplierAvailable !== false &&
      service.supplierUnavailable !== true && service.supplierPriceReady === true
    : (service.enabled || service.catalogVisible === true);
  const categoryLabel = (category: string) => category;
  const catalogDerivedCategories = useMemo(() => {
    const seen = new Set<string>();
    for (const service of services) {
      if (service.provider !== "alayhamcell" || !isCustomerCatalogServiceVisible(service)) continue;
      const category = String(service.storeCategory || service.category || "").trim();
      if (category) seen.add(category);
    }
    return Array.from(seen).sort((a, b) => a.localeCompare(b, "ar"));
  }, [services]);
  const storeCategories = catalogDerivedCategories;
  const toggleFavorite = async (serviceId: string) => {
    if (!user || (profile?.role === "admin" && !isAdminStorefrontMode)) return;
    try {
      const ref = doc(db, "users", user.uid, "favorites", serviceId);
      if (favoriteServiceIds.includes(serviceId)) await deleteDoc(ref);
      else await setDoc(ref, { serviceId, createdAt: serverTimestamp() });
    } catch (err: any) { setError("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ« ط·آ§ط¸â€‍ط¸â€¦ط¸ظ¾ط·آ¶ط¸â€‍ط·آ©: " + (err?.message || "ط·آ®ط·آ·ط·آ£ ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ¹ط·آ±ط¸ث†ط¸ظ¾")); }
  };
  // Approved AlayhamCell products are authoritative customer catalog entries.
  // Do not let an old hidden-category preference suppress their storefront sections.
  const visibleStoreCategories = storeCategories.filter(category =>
    services.some(service => getMainServiceCategory(service) === category && isCustomerCatalogServiceVisible(service))
  );

  // Build application groups from the already-loaded public catalog only.
  // Shared leading words distinguish an app name from package/quantity suffixes.
  const customerSearchAppGroups = useMemo(() => {
    const visible = services.filter(isCustomerCatalogServiceVisible);
    const names = visible.map(service => ({
      service,
      name: String(service.name || "").replace(/ أ¢â‚¬â€‌ ط·آ´ط·آ­ط¸â€  .+$/, "").trim()
    })).map(entry => ({ ...entry, words: entry.name.split(/\s+/).filter(Boolean) }));
    // Count all leading prefixes once instead of comparing every service with
    // every other service (which becomes expensive on a large supplier catalog).
    const prefixCounts = new Map<string, number>();
    for (const entry of names) {
      for (let length = 1; length <= entry.words.length; length++) {
        const key = entry.words.slice(0, length).join(" ").toLocaleLowerCase("ar");
        prefixCounts.set(key, (prefixCounts.get(key) || 0) + 1);
      }
    }
    const groups = new Map<string, { appName: string; services: Service[] }>();
    for (const entry of names) {
      let appWords = entry.words;
      for (let length = entry.words.length; length > 0; length--) {
        const key = entry.words.slice(0, length).join(" ").toLocaleLowerCase("ar");
        if ((prefixCounts.get(key) || 0) > 1) {
          appWords = entry.words.slice(0, length);
          break;
        }
      }
      const appName = appWords.join(" ") || entry.name || "ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ";
      const key = appName.toLocaleLowerCase("ar");
      const existing = groups.get(key);
      if (existing) existing.services.push(entry.service);
      else groups.set(key, { appName, services: [entry.service] });
    }
    return Array.from(groups.values()).sort((a, b) => a.appName.localeCompare(b.appName, "ar"));
  }, [services]);

  const activeStorefrontServices = selectedSearchApp
    ? customerSearchAppGroups.find(group => group.appName === selectedSearchApp)?.services ?? []
    : services.filter(service => getMainServiceCategory(service) === activeCategory && isCustomerCatalogServiceVisible(service));

  const adminOrdersFiltered = useMemo(() => {
    const term = orderSearch.trim().toLocaleLowerCase("ar");
    return orders.filter(order => {
      const day = orderDateKey(order.createdAt);
      if (orderDateFrom && day && day < orderDateFrom) return false;
      if (orderDateTo && day && day > orderDateTo) return false;
      if (orderStatusFilter !== "all" && order.status !== orderStatusFilter) return false;
      const source = order.fulfillment === "api" ? "api" : "manual";
      if (orderSourceFilter !== "all" && source !== orderSourceFilter) return false;
      if (term && ![order.displayId, order.id, order.customerName, order.customerEmail, order.userId, order.serviceName, order.serviceId, order.target, statusName[order.status], source === "api" ? "api" : "ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹"].some(value => String(value ?? "").toLocaleLowerCase("ar").includes(term))) return false;
      return true;
    });
  }, [orders, orderDateFrom, orderDateTo, orderSearch, orderStatusFilter, orderSourceFilter]);

  const globalSearchResults = useMemo(() => {
    const term = globalSearch.trim().toLocaleLowerCase("ar");
    if (!term) return [] as { kind: string; title: string; detail: string; id: string }[];
    const matches = (value: unknown) => String(value ?? "").toLocaleLowerCase("ar").includes(term);
    const results: { kind: string; title: string; detail: string; id: string }[] = [];
    for (const s of services) {
      if (s.provider === "alayhamcell" && !isCustomerCatalogServiceVisible(s)) continue;
      if (matches(s.name) || matches(s.id) || matches(s.category)) {
        results.push({ kind: "ط·آ®ط·آ¯ط¸â€¦ط·آ© / ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ", title: s.name, detail: "ط¸â€¦ط·آ¹ط·آ±ط¸â€کط¸ظ¾ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ: " + s.id + " ط¢آ· " + s.category, id: s.id });
      }
    }
    const searchableProfiles = profile?.role === "admin" ? walletUsers : (profile ? [profile] : []);
    for (const u of searchableProfiles) {
      if (matches(u.accountNumber) || matches(u.applicationName) || matches(u.applicationId) || matches(u.email) || matches(u.displayName)) {
        results.push({ kind: "ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍", title: u.displayName || u.email || "ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍", detail: "ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨: " + (u.accountNumber || "ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸â€ ط·آ´ط·آ§ط·طŒ") + " ط¢آ· ط·آ£ط¸ظ¹ط·آ¯ط¸ظ¹ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ: " + (u.applicationId || "ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ³ط·آ¬ط¸â€‍") + " ط¢آ· " + (u.email || ""), id: u.uid });
      }
    }
    for (const o of orders) {
      if (matches(o.displayId) || matches(o.id) || matches(o.serviceName) || matches(o.serviceId) || matches(o.target) || matches(o.customerName) || matches(o.customerEmail)) {
        results.push({ kind: "ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط·آ´ط·آ­ط¸â€ ", title: o.serviceName, detail: "ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ©: " + (o.displayId || o.id) + " ط¢آ· " + (o.customerName || o.customerEmail || "ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍") + " ط¢آ· " + (statusName[o.status] || o.status), id: o.id });
      }
    }
    for (const d of depositRequests) {
      if (matches(d.displayId) || matches(d.id) || matches(d.reference) || matches(d.method) || matches(d.userId)) {
        results.push({ kind: "ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹", title: money(d.amount, d.currency), detail: "ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ©: " + (d.displayId || d.id) + " ط¢آ· ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ¬ط·آ¹: " + (d.reference || "ط·آ¨ط·آ¯ط¸ث†ط¸â€  ط¸â€¦ط·آ±ط·آ¬ط·آ¹") + " ط¢آ· " + (d.status === "pending" ? "ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ©" : d.status === "approved" ? "ط¸â€¦ط¸â€ڑط·آ¨ط¸ث†ط¸â€‍" : "ط¸â€¦ط·آ±ط¸ظ¾ط¸ث†ط·آ¶"), id: d.id });
      }
    }
    return results.slice(0, 60);
  }, [globalSearch, services, profile, walletUsers, orders, depositRequests]);

  const getEffectiveUserServicePrice = (service: Service) => Number(service.price);
  const chosen = useMemo(() => {
    const service = services.find(s => s.id === selected);
    return service ? { ...service, price: getEffectiveUserServicePrice(service) } : undefined;
  }, [services, selected, profile?.customPrices, profile?.customMarkupPercent, profile?.customServiceMarkupPercents]);

  const getQuantityValidationError = (service: Service, rawValue: string) => {
    const value = rawValue.trim();
    if (!value) return "";
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100000000) {
      return "ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ© ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ© ط¸â€¦ط¸â€  1 ط·آ¥ط¸â€‍ط¸â€° 100000000.";
    }
    if (service.provider === "alayhamcell") {
      const options = service.supplierQtyValues;
      if (Array.isArray(options) && !options.some((option: any) => Number(option) === parsed)) {
        return "ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ© ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·آ© ط¸â€‍ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©. ط·آ§ط·آ®ط·ع¾ط·آ± ط·آ¥ط·آ­ط·آ¯ط¸â€° ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯ط·آ©.";
      }
      if (options && typeof options === "object" && !Array.isArray(options)) {
        const min = Number(options.min ?? 1);
        const max = Number(options.max ?? min);
        if (Number.isSafeInteger(min) && Number.isSafeInteger(max) && min >= 1 && max >= min) {
          if (parsed < min) return "ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ£ط·آ¯ط¸â€ ط¸â€° ط¸â€‍ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ© ط¸â€،ط¸ث† " + min.toLocaleString("ar") + ".";
          if (parsed > max) return "ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ£ط·آ¹ط¸â€‍ط¸â€° ط¸â€‍ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ© ط¸â€،ط¸ث† " + max.toLocaleString("ar") + ".";
        }
      } else if (!options && parsed !== 1) {
        return "ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ© ط·ع¾ط¸â€ڑط·آ¨ط¸â€‍ ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ© ط¸ث†ط·آ§ط·آ­ط·آ¯ط·آ© ط¸ظ¾ط¸â€ڑط·آ·.";
      }
    }
    return "";
  };

  const quantityValidationError = chosen && orderModalOpen && !chosen.allowCustomAmount
    ? getQuantityValidationError(chosen, quantity)
    : "";
  const customAmountValidationError = chosen?.allowCustomAmount && orderModalOpen && billingAmount.trim()
    ? (!Number.isFinite(Number(billingAmount)) || Number(billingAmount) < Number(chosen.minimumOrderAmount ?? 500) || Number(billingAmount) > 100000000
      ? "ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط¸â€¦ط·آ¨ط¸â€‍ط·ط›ط·آ§ط¸â€¹ ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ§ط¸â€¹ ط·آ¨ط¸ظ¹ط¸â€  ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ£ط·آ¯ط¸â€ ط¸â€° ط¸ث†ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ£ط·آ¹ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط¸â€¦ط¸ث†ط·آ­."
      : "")
    : "";
  const checkoutInputInvalid = Boolean(
    chosen && (chosen.allowCustomAmount
      ? !billingAmount.trim() || Boolean(customAmountValidationError)
      : !quantity.trim() || Boolean(quantityValidationError))
  );

  const getOrderPreviewTotal = (service: Service, quantityValue: string, amountValue: string) => {
    const fallbackTotal = Number.isFinite(Number(service.serviceFee)) ? Number(service.serviceFee) : 0;
    try {
      if (service.allowCustomAmount) {
        const amount = Number(amountValue);
        if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return fallbackTotal;
        const rawService = services.find(item => item.id === service.id) || service;
        return calculateOrderPricing({
          service: rawService,
          profile,
          serviceId: service.id,
          quantity: 1,
          requestedAmount: amount
        }).total;
      }

      // The preview runs during React render, while the customer may temporarily
      // enter an empty, fractional, negative, or oversized value. Never pass an
      // invalid input to the strict pricing function from render.
      const previewQuantity = Number(quantityValue);
      if (!Number.isSafeInteger(previewQuantity) || previewQuantity < 1 || previewQuantity > 100000000) {
        return fallbackTotal;
      }
      if (service.provider === "alayhamcell") {
        const options = service.supplierQtyValues;
        if (Array.isArray(options) && !options.some((value: any) => Number(value) === previewQuantity)) return fallbackTotal;
        if (options && typeof options === "object" && !Array.isArray(options)) {
          const min = Number(options.min ?? 1);
          const max = Number(options.max ?? min);
          if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max < min ||
              previewQuantity < min || previewQuantity > max) return fallbackTotal;
        }
        if (!options && previewQuantity !== 1) return fallbackTotal;
      }

      const rawService = services.find(item => item.id === service.id) || service;
      const pricedService = service.provider === "alayhamcell"
        ? { ...service, provider: "manual" }
        : rawService;
      return calculateOrderPricing({
        service: pricedService,
        profile: service.provider === "alayhamcell" ? {} : profile,
        serviceId: service.id,
        quantity: previewQuantity
      }).total;
    } catch {
      // Invalid product data must not crash the storefront.
      return fallbackTotal;
    }
  };

  async function enablePushNotifications() {
    if (!user) { setPushStatus("ط·آ³ط·آ¬ط¸â€کط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍ ط·آ£ط¸ث†ط¸â€‍ط·آ§ط¸â€¹ ط¸â€‍ط·ع¾ط¸ظ¾ط·آ¹ط¸ظ¹ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€،ط·آ§ط·ع¾ط¸ظ¾."); return; }
    setBusy(true); setPushStatus("");
    try {
      if (!("Notification" in window) || !("serviceWorker" in navigator)) throw new Error("ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آµط¸ظ¾ط·آ­ ط¸â€‍ط·آ§ ط¸ظ¹ط·آ¯ط·آ¹ط¸â€¦ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸ث†ط¸ظ¹ط·آ¨. ط·آ¬ط·آ±ط¸â€کط·آ¨ Chrome ط·آ¹ط¸â€‍ط¸â€° Android.");
      if (!(await isSupported())) throw new Error("ط·آ®ط·آ¯ط¸â€¦ط·آ© Firebase Push ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ¯ط·آ¹ط¸ث†ط¸â€¦ط·آ© ط¸ظ¾ط¸ظ¹ ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آµط¸ظ¾ط·آ­ ط·آ£ط¸ث† ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط¸ث†ط·آ¶ط·آ¹.");
      const vapidKey = firebaseVapidKey;
      if (!vapidKey || vapidKey.length < 80) throw new Error("ط¸â€¦ط¸ظ¾ط·ع¾ط·آ§ط·آ­ VAPID ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ¶ط·آ¨ط¸ث†ط·آ·. ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ ط¸â€¦ط¸â€  ط·آ¥ط·آ¹ط·آ¯ط·آ§ط·آ¯ط·آ§ط·ع¾ Web Push ط¸ظ¾ط¸ظ¹ Firebase.");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("ط¸â€‍ط¸â€¦ ط·ع¾ط¸â€¦ط¸â€ ط·آ­ ط·آ¥ط·آ°ط¸â€  ط·آ§ط¸â€‍ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾. ط·آ§ط·آ³ط¸â€¦ط·آ­ ط¸â€‍ط¸â€‍ط¸â€¦ط¸ث†ط¸â€ڑط·آ¹ ط·آ¨ط·آ§ط¸â€‍ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط¸â€¦ط¸â€  ط·آ¥ط·آ¹ط·آ¯ط·آ§ط·آ¯ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آµط¸ظ¾ط·آ­.");
      const workerUrl = new URL("/firebase-messaging-sw.js", window.location.origin);
      Object.entries(firebaseConfig).forEach(([key, value]) => { if (value) workerUrl.searchParams.set(key, String(value)); });
      const registration = await navigator.serviceWorker.register(workerUrl.toString(), { scope: "/" });
      const messaging = getMessaging();
      const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
      if (!token) throw new Error("ط¸â€‍ط¸â€¦ ط¸ظ¹ط·آµط·آ¯ط·آ± Firebase ط·آ±ط¸â€¦ط·آ² ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط¸â€‍ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ¬ط¸â€،ط·آ§ط·آ².");
      await setDoc(doc(db, "users", user.uid, "pushTokens", encodeURIComponent(token)), {
        token, platform: "web", updatedAt: serverTimestamp(), createdAt: serverTimestamp()
      }, { merge: true });
      setPushListenerEnabled(true);
      // Foreground listener is attached once permission is granted and is
      // restored automatically after reload; avoid duplicate subscriptions here.
      setPushStatus("ط·ع¾ط¸â€¦ ط·ع¾ط¸ظ¾ط·آ¹ط¸ظ¹ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ¬ط¸â€،ط·آ§ط·آ² ط¸ث†ط·آ­ط¸ظ¾ط·آ¸ ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ط¸â€، ط¸ظ¾ط¸ظ¹ Firebase.");
    } catch (e) {
      const message = e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط¸ظ¾ط·آ¹ط¸ظ¹ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€،ط·آ§ط·ع¾ط¸ظ¾";
      setPushStatus(message);
    } finally { setBusy(false); }
  }

  async function signOutWithPushCleanup() {
    const currentUser = auth.currentUser;
    try {
      if (currentUser && "Notification" in window && Notification.permission === "granted" &&
          "serviceWorker" in navigator && await isSupported()) {
        const registration = await navigator.serviceWorker.getRegistration("/");
        if (registration) {
          const token = await getToken(getMessaging(), {
            vapidKey: firebaseVapidKey,
            serviceWorkerRegistration: registration
          });
          if (token) {
            await deleteDoc(doc(db, "users", currentUser.uid, "pushTokens", encodeURIComponent(token)));
          }
        }
      }
    } catch (cleanupError) {
      // Sign-out must remain available even when the browser is offline.
      console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط·آ°ط¸ظ¾ ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¬ط¸â€،ط·آ§ط·آ² ط·آ£ط·آ«ط¸â€ ط·آ§ط·طŒ ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ®ط·آ±ط¸ث†ط·آ¬:", cleanupError);
    }
    setPushListenerEnabled(false);
    await signOut(auth);
  }

  const getAuthErrorMessage = (authError: unknown) => {
    const code = typeof authError === "object" && authError !== null && "code" in authError
      ? String((authError as { code?: unknown }).code || "")
      : "";
    const messages: Record<string, string> = {
      "auth/email-already-in-use": "ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨ ط¸â€¦ط·آ³ط·آ¬ط¸â€کط¸â€‍ ط¸â€¦ط·آ³ط·آ¨ط¸â€ڑط·آ§ط¸â€¹ط·إ’ ط·آ§ط·آ¶ط·ط›ط·آ· ط·آ¹ط¸â€‍ط¸â€° ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍.",
      "auth/invalid-email": "ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹ ط·ط›ط¸ظ¹ط·آ± ط·آµط·آ­ط¸ظ¹ط·آ­.",
      "auth/weak-password": "ط¸ئ’ط¸â€‍ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط¸ث†ط·آ± ط·آ¶ط·آ¹ط¸ظ¹ط¸ظ¾ط·آ©ط·â€؛ ط·آ§ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ 6 ط·آ£ط·آ­ط·آ±ط¸ظ¾ ط·آ¹ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط·آ£ط¸â€ڑط¸â€‍.",
      "auth/user-not-found": "ط¸â€‍ط·آ§ ط¸ظ¹ط¸ث†ط·آ¬ط·آ¯ ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ¨ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹. ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€ ط¸ئ’ ط·آ¥ط¸â€ ط·آ´ط·آ§ط·طŒ ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯.",
      "auth/wrong-password": "ط¸ئ’ط¸â€‍ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط¸ث†ط·آ± ط·ط›ط¸ظ¹ط·آ± ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ©.",
      "auth/invalid-credential": "ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ط·آ§ط·ع¾ ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍ ط·ط›ط¸ظ¹ط·آ± ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ©.",
      "auth/popup-closed-by-user": "ط·ع¾ط¸â€¦ ط·آ¥ط·ط›ط¸â€‍ط·آ§ط¸â€ڑ ط¸â€ ط·آ§ط¸ظ¾ط·آ°ط·آ© Google ط¸â€ڑط·آ¨ط¸â€‍ ط·آ¥ط¸ئ’ط¸â€¦ط·آ§ط¸â€‍ ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍.",
      "auth/popup-blocked": "ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آµط¸ظ¾ط·آ­ ط¸â€¦ط¸â€ ط·آ¹ ط¸â€ ط·آ§ط¸ظ¾ط·آ°ط·آ© Googleط·â€؛ ط·آ§ط·آ³ط¸â€¦ط·آ­ ط·آ¨ط·آ§ط¸â€‍ط¸â€ ط¸ث†ط·آ§ط¸ظ¾ط·آ° ط·آ§ط¸â€‍ط¸â€¦ط¸â€ ط·آ¨ط·آ«ط¸â€ڑط·آ© ط·آ«ط¸â€¦ ط·آ­ط·آ§ط¸ث†ط¸â€‍ ط¸â€¦ط·آ¬ط·آ¯ط·آ¯ط·آ§ط¸â€¹.",
      "auth/account-exists-with-different-credential": "ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط¸â€¦ط·آ³ط·آ¬ط¸â€کط¸â€‍ ط·آ¨ط·آ·ط·آ±ط¸ظ¹ط¸â€ڑط·آ© ط·آ¯ط·آ®ط¸ث†ط¸â€‍ ط·آ£ط·آ®ط·آ±ط¸â€°. ط·آ³ط·آ¬ط¸â€کط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍ ط·آ¨ط·آ§ط¸â€‍ط·آ·ط·آ±ط¸ظ¹ط¸â€ڑط·آ© ط·آ§ط¸â€‍ط·آ£ط·آµط¸â€‍ط¸ظ¹ط·آ© ط·آ£ط¸ث†ط¸â€‍ط·آ§ط¸â€¹.",
      "auth/operation-not-allowed": "ط·آ·ط·آ±ط¸ظ¹ط¸â€ڑط·آ© ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍ ط¸â€،ط·آ°ط¸â€، ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط¸ظ¾ط·آ¹ط¸â€کط¸â€‍ط·آ© ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹ ط¸ظ¾ط¸ظ¹ ط·آ¥ط·آ¹ط·آ¯ط·آ§ط·آ¯ط·آ§ط·ع¾ Firebase.",
      "auth/network-request-failed": "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ§ط¸â€‍ط·آ§ط·ع¾ط·آµط·آ§ط¸â€‍ ط·آ¨ط·آ®ط·آ¯ط¸â€¦ط·آ© ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍. ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ ط¸â€¦ط¸â€  ط·آ§ط·ع¾ط·آµط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ¥ط¸â€ ط·ع¾ط·آ±ط¸â€ ط·ع¾ ط¸ث†ط·آ­ط·آ§ط¸ث†ط¸â€‍ ط¸â€¦ط·آ¬ط·آ¯ط·آ¯ط·آ§ط¸â€¹."
    };
    return messages[code] || (authError instanceof Error ? authError.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·ع¾ط¸â€¦ط·آ§ط¸â€¦ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ©.");
  };

  async function sendNotificationEvent(authUser: User, endpoint: string, payload?: Record<string, string>): Promise<any> {
    const idToken = await authUser.getIdToken();
    let lastError: Error = new Error("Notification event could not be delivered.");
    for (let attempt = 0; attempt < 2; attempt++) {
      let response: Response;
      try {
        response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/notifications/" + endpoint, {
          method: "POST",
          headers: { Authorization: "Bearer " + idToken, "Content-Type": "application/json", Accept: "application/json" },
          ...(payload ? { body: JSON.stringify(payload) } : {})
        });
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 350));
        continue;
      }
      if (response.ok) return await response.json().catch(() => ({ ok: true }));
      lastError = new Error("Notification endpoint returned HTTP " + response.status);
      if (response.status < 500 && response.status !== 429) throw lastError;
      if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 350));
    }
    throw lastError;
  }

  async function submitAuth(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      if (mode === "register") {
        // onAuthStateChanged owns profile bootstrap; avoid a duplicate create race.
        const credential = await createUserWithEmailAndPassword(auth, email, password);
        try {
          await sendNotificationEvent(credential.user, "signup");
        } catch (notificationError) {
          console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ¥ط¸â€‍ط¸â€° ط·ع¾ط¸ظ¹ط¸â€‍ط¸ظ¹ط·آ¬ط·آ±ط·آ§ط¸â€¦:", notificationError);
        }
      } else await signInWithEmailAndPassword(auth, email, password);
    } catch (authError) { setError(getAuthErrorMessage(authError)); }
    finally { setBusy(false); }
  }

  async function signInWithGoogle() {
    setBusy(true); setError("");
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      const credential = await signInWithPopup(auth, provider);
      if (getAdditionalUserInfo(credential)?.isNewUser) {
        try {
          await sendNotificationEvent(credential.user, "signup");
        } catch (notificationError) {
          console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ­ط·آ³ط·آ§ط·آ¨ Google ط·آ§ط¸â€‍ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯ ط·آ¥ط¸â€‍ط¸â€° ط·ع¾ط¸ظ¹ط¸â€‍ط¸ظ¹ط·آ¬ط·آ±ط·آ§ط¸â€¦:", notificationError);
        }
      }
    } catch (authError) { setError(getAuthErrorMessage(authError)); }
    finally { setBusy(false); }
  }


  async function linkAdminEmailPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!user || user.uid !== "MSch8kbQtcbJd8bZwZUyMqIahcs2" || user.email?.toLowerCase() !== "tammamshalesh1@gmail.com" || profile?.role !== "admin") {
      setError("ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·آ© ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ§ط¸â€‍ط¸â€¦ط·آ¯ط¸ظ¹ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯ ط¸ظ¾ط¸â€ڑط·آ·.");
      return;
    }
    if (adminPassword.length < 6) { setError("ط¸ئ’ط¸â€‍ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط¸ث†ط·آ± ط¸ظ¹ط·آ¬ط·آ¨ ط·آ£ط¸â€‍ط·آ§ ط·ع¾ط¸â€ڑط¸â€‍ ط·آ¹ط¸â€  6 ط·آ£ط·آ­ط·آ±ط¸ظ¾."); return; }
    if (adminPassword !== adminPasswordConfirm) { setError("ط·ع¾ط·آ£ط¸ئ’ط¸ظ¹ط·آ¯ ط¸ئ’ط¸â€‍ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط¸ث†ط·آ± ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ·ط·آ§ط·آ¨ط¸â€ڑ."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const googleProvider = new GoogleAuthProvider();
      googleProvider.setCustomParameters({ prompt: "select_account" });
      await reauthenticateWithPopup(user, googleProvider);
      const emailCredential = EmailAuthProvider.credential(user.email, adminPassword);
      const linkedCredential = await linkWithCredential(user, emailCredential);
      setUser(linkedCredential.user);
      setAdminPassword("");
      setAdminPasswordConfirm("");
      setNotice("ط·ع¾ط¸â€¦ ط·آ±ط·آ¨ط·آ· ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط¸ث†ط¸ئ’ط¸â€‍ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط¸ث†ط·آ± ط·آ¨ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ§ط¸â€‍ط¸â€¦ط·آ¯ط¸ظ¹ط·آ± ط·آ§ط¸â€‍ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ ط·آ¨ط¸â€ ط·آ¬ط·آ§ط·آ­. ط·آ¨ط¸â€ڑط¸ظ¹ UID ط¸ث†ط·آ§ط¸â€‍ط·آµط¸â€‍ط·آ§ط·آ­ط¸ظ¹ط·آ§ط·ع¾ ط¸ئ’ط¸â€¦ط·آ§ ط¸â€،ط¸ظ¹.");
    } catch (authError) {
      const code = (authError as { code?: string })?.code;
      if (code === "auth/provider-already-linked") setError("ط¸â€¦ط·آ²ط¸ث†ط·آ¯ ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط¸ث†ط¸ئ’ط¸â€‍ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط¸ث†ط·آ± ط¸â€¦ط·آ±ط·ع¾ط·آ¨ط·آ· ط·آ¨ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ¨ط·آ§ط¸â€‍ط¸ظ¾ط·آ¹ط¸â€‍.");
      else if (code === "auth/credential-already-in-use" || code === "auth/email-already-in-use") setError("ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط¸â€¦ط·آ±ط·ع¾ط·آ¨ط·آ· ط·آ¨ط·آ­ط·آ³ط·آ§ط·آ¨ Firebase ط·آ¢ط·آ®ط·آ±. ط¸â€‍ط¸â€¦ ط¸ظ¹ط·ع¾ط¸â€¦ ط·آ¯ط¸â€¦ط·آ¬ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨ط·آ§ط·ع¾ ط·آ£ط¸ث† ط·ع¾ط·ط›ط¸ظ¹ط¸ظ¹ط·آ± ط·آ£ط¸ظ¹ ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ط·آ§ط·ع¾.");
      else setError(getAuthErrorMessage(authError));
    } finally { setBusy(false); }
  }

  async function saveCustomerProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    if (!customerName.trim() || !surname.trim()) { setError("ط¸ظ¹ط·آ±ط·آ¬ط¸â€° ط·آ¥ط·آ¯ط·آ®ط·آ§ط¸â€‍ ط·آ§ط·آ³ط¸â€¦ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍ ط¸ث†ط·آ§ط¸â€‍ط¸ئ’ط¸â€ ط¸ظ¹ط·آ©."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const values = {
        customerName: customerName.trim(),
        displayName: customerName.trim() + " " + surname.trim(),
        surname: surname.trim(),
        birthDate,
        applicationId: applicationId.trim(),
        applicationName: applicationName.trim(),
        photoDataUrl,
        updatedAt: serverTimestamp()
      };
      await updateDoc(doc(db, "users", user.uid), values);
      setProfile(previous => previous ? { ...previous, ...values } : previous);
      setNotice("ط·ع¾ط¸â€¦ ط·آ­ط¸ظ¾ط·آ¸ ط·آ§ط¸â€‍ط¸â€¦ط¸â€‍ط¸ظ¾ ط·آ§ط¸â€‍ط·آ´ط·آ®ط·آµط¸ظ¹ ط·آ¨ط¸â€ ط·آ¬ط·آ§ط·آ­.");
      setCustomerProfileEditing(false);
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط¸ظ¾ط·آ¸ ط·آ§ط¸â€‍ط¸â€¦ط¸â€‍ط¸ظ¾ ط·آ§ط¸â€‍ط·آ´ط·آ®ط·آµط¸ظ¹"); }
    finally { setBusy(false); }
  }

  async function chooseProfilePhoto(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setError("ط·آ§ط·آ®ط·ع¾ط·آ± ط·آµط¸ث†ط·آ±ط·آ© ط·آ¨ط·آµط¸ظ¹ط·ط›ط·آ© ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ©."); return; }
    if (file.size > 8 * 1024 * 1024) { setError("ط·آ­ط·آ¬ط¸â€¦ ط·آ§ط¸â€‍ط·آµط¸ث†ط·آ±ط·آ© ط·آ§ط¸â€‍ط·آ£ط·آµط¸â€‍ط¸ظ¹ط·آ© ط¸ظ¹ط·آ¬ط·آ¨ ط·آ£ط¸â€‍ط·آ§ ط¸ظ¹ط·ع¾ط·آ¬ط·آ§ط¸ث†ط·آ² 8 ط¸â€¦ط¸ظ¹ط·ط›ط·آ§ط·آ¨ط·آ§ط¸ظ¹ط·ع¾."); return; }
    setBusy(true); setError("");
    try {
      const compressed = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("ط·ع¾ط·آ¹ط·آ°ط·آ±ط·ع¾ ط¸â€ڑط·آ±ط·آ§ط·طŒط·آ© ط·آ§ط¸â€‍ط·آµط¸ث†ط·آ±ط·آ©."));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error("ط·آµط¸ظ¹ط·ط›ط·آ© ط·آ§ط¸â€‍ط·آµط¸ث†ط·آ±ط·آ© ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ¯ط·آ¹ط¸ث†ط¸â€¦ط·آ©."));
          img.onload = () => {
            const scale = Math.min(1, 320 / Math.max(img.width, img.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            const ctx = canvas.getContext("2d");
            if (!ctx) { reject(new Error("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ¬ط¸â€،ط¸ظ¹ط·آ² ط·آ§ط¸â€‍ط·آµط¸ث†ط·آ±ط·آ©.")); return; }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL("image/webp", 0.58));
          };
          img.src = String(reader.result);
        };
        reader.readAsDataURL(file);
      });
      if (compressed.length > 240000) throw new Error("ط·آ§ط¸â€‍ط·آµط¸ث†ط·آ±ط·آ© ط¸â€¦ط·آ§ ط·آ²ط·آ§ط¸â€‍ط·ع¾ ط¸ئ’ط·آ¨ط¸ظ¹ط·آ±ط·آ©. ط·آ§ط·آ®ط·ع¾ط·آ± ط·آµط¸ث†ط·آ±ط·آ© ط·آ£ط·آµط·ط›ط·آ± ط·آ£ط¸ث† ط·آ§ط·آ¶ط·ط›ط·آ·ط¸â€،ط·آ§.");
      setPhotoDataUrl(compressed);
      setNotice("ط·ع¾ط¸â€¦ ط·ع¾ط·آ¬ط¸â€،ط¸ظ¹ط·آ² ط·آ§ط¸â€‍ط·آµط¸ث†ط·آ±ط·آ©. ط·آ§ط·آ¶ط·ط›ط·آ· ط·آ­ط¸ظ¾ط·آ¸ ط·آ§ط¸â€‍ط¸â€¦ط¸â€‍ط¸ظ¾ ط·آ§ط¸â€‍ط·آ´ط·آ®ط·آµط¸ظ¹ ط¸â€‍ط·ع¾ط·آ«ط·آ¨ط¸ظ¹ط·ع¾ط¸â€،ط·آ§.");
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ¬ط¸â€،ط¸ظ¹ط·آ² ط·آ§ط¸â€‍ط·آµط¸ث†ط·آ±ط·آ©"); }
    finally { setBusy(false); }
  }

  async function createOrder(e: React.FormEvent) {
    e.preventDefault();
    if (!user) { setError("ط·آ§ط¸â€ ط·ع¾ط¸â€،ط·ع¾ ط·آ¬ط¸â€‍ط·آ³ط·آ© ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍. ط·آ³ط·آ¬ط¸â€کط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍ ط¸â€¦ط·آ¬ط·آ¯ط·آ¯ط·آ§ط¸â€¹."); return; }
    if (!chosen) { setError("ط·آ§ط·آ®ط·ع¾ط·آ± ط·آ®ط·آ¯ط¸â€¦ط·آ© ط·آ£ط¸ث†ط¸â€‍ط·آ§ط¸â€¹ ط¸â€ڑط·آ¨ط¸â€‍ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨."); return; }
    if (chosen.provider !== "alayhamcell") { setError("ط·آ§ط¸â€‍ط·آ´ط·آ±ط·آ§ط·طŒ ط¸â€¦ط·ع¾ط·آ§ط·آ­ ط¸ظ¾ط¸â€ڑط·آ· ط¸â€‍ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ¬ط¸ث†ط·آ¯ط·آ© ط¸ظ¾ط¸ظ¹ ط·آ§ط¸â€‍ط¸ئ’ط·ع¾ط·آ§ط¸â€‍ط¸ث†ط·آ¬ ط·آ§ط¸â€‍ط¸â€¦ط·آ¹ط·ع¾ط¸â€¦ط·آ¯."); return; }
    if (chosen.supplierPriceReady !== true) { setError("ط·آ³ط·آ¹ط·آ± ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ© ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑط·â€؛ ط¸â€‍ط·آ§ ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹."); return; }
    const submittedTarget = target.trim();
    const submittedSupplierParams = { ...supplierParamValues };
    const isCustomAmount = chosen.allowCustomAmount === true;
    const qty = isCustomAmount ? 1 : Number(quantity);
    const requestedAmount = Number(billingAmount);
    if (isCustomAmount ? (!Number.isFinite(requestedAmount) || requestedAmount < Number(chosen.minimumOrderAmount ?? 500) || requestedAmount > 100000000) : (!Number.isSafeInteger(qty) || qty < 1 || qty > 100000000)) {
      setError(isCustomAmount ? "ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط¸â€¦ط·آ¨ط¸â€‍ط·ط›ط·آ§ط¸â€¹ ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ§ط¸â€¹ ط¸â€‍ط·آ§ ط¸ظ¹ط¸â€ڑط¸â€‍ ط·آ¹ط¸â€  ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ£ط·آ¯ط¸â€ ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط·آ¹ط·آ±ط¸ث†ط·آ¶." : "ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ© ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ© ط¸â€¦ط¸â€  1 ط·آ¥ط¸â€‍ط¸â€° 100000000."); return;
    }
    // Validate supplier quantity options before closing the checkout modal or
    // contacting the order endpoint. The server repeats this check as authority.
    if (!isCustomAmount) {
      const qtyOptions = chosen.supplierQtyValues;
      if (Array.isArray(qtyOptions)) {
        const options = qtyOptions.map((value: any) => Number(value));
        if (!options.includes(qty)) {
          setError("ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ© ط·آ§ط¸â€‍ط·ع¾ط¸ظ¹ ط·آ£ط·آ¯ط·آ®ط¸â€‍ط·ع¾ط¸â€،ط·آ§ ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·آ© ط¸â€‍ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©. ط·آ§ط·آ®ط·ع¾ط·آ± ط·آ¥ط·آ­ط·آ¯ط¸â€° ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯ط·آ© ط¸ظ¾ط¸ظ¹ ط·آ§ط¸â€‍ط¸â€ڑط·آ§ط·آ¦ط¸â€¦ط·آ©.");
          return;
        }
      } else if (qtyOptions && typeof qtyOptions === "object") {
        const min = Number(qtyOptions.min ?? 1);
        const max = Number(qtyOptions.max ?? min);
        if (Number.isSafeInteger(min) && Number.isSafeInteger(max) && min >= 1 && max >= min &&
            (qty < min || qty > max)) {
          setError("ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ© ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ³ط¸â€¦ط¸ث†ط·آ­ط·آ© ط¸â€‍ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©. ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ£ط·آ¯ط¸â€ ط¸â€° " + min.toLocaleString("ar") +
            " ط¸ث†ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ£ط·آ¹ط¸â€‍ط¸â€° " + max.toLocaleString("ar") + ".");
          return;
        }
      } else if (qty !== 1) {
        setError("ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ© ط·ع¾ط¸â€ڑط·آ¨ط¸â€‍ ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ© ط¸ث†ط·آ§ط·آ­ط·آ¯ط·آ© ط¸ظ¾ط¸â€ڑط·آ·.");
        return;
      }
    }
    const requiredSupplierParams = Array.isArray(chosen.supplierParams)
        ? chosen.supplierParams.map(value => String(value).trim()).filter(Boolean)
        : [];
      const missingSupplierParam = requiredSupplierParams.find(key => !String(submittedSupplierParams[key] || "").trim());
      if (missingSupplierParam) { setError("ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط·آ§ط¸â€‍ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ·ط¸â€‍ط¸ث†ط·آ¨ط·آ©: " + missingSupplierParam); return; }
      const playerIdParam = requiredSupplierParams.find(key =>
        ["playerid", "userid", "uid", "ط·آ§ط¸â€‍ط·آ§ط¸ظ¹ط·آ¯ط¸ظ¹", "ط·آ§ط¸â€‍ط·آ§ط¸ظ¹ ط·آ¯ط¸ظ¹", "ط¸â€¦ط·آ¹ط·آ±ط¸ظ¾ط·آ§ط¸â€‍ط¸â€‍ط·آ§ط·آ¹ط·آ¨", "ط·آ±ط¸â€ڑط¸â€¦ط·آ§ط¸â€‍ط¸â€‍ط·آ§ط·آ¹ط·آ¨", "ط¸â€¦ط·آ¹ط·آ±ط¸ظ¾ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦", "ط·آ±ط¸â€ڑط¸â€¦ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦"]
          .includes(String(key).normalize("NFKC").replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[ط·آ£ط·آ¥ط·آ¢ط¸آ±]/g, "ط·آ§").toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""))
      );
      if (playerIdParam && !/^\d+$/.test(String(submittedSupplierParams[playerIdParam] ?? "").trim())) {
        setError("ط¸â€¦ط·آ¹ط·آ±ط¸â€کط¸ظ¾ ط·آ§ط¸â€‍ط¸â€‍ط·آ§ط·آ¹ط·آ¨ ط·ط›ط¸ظ¹ط·آ± ط·آµط·آ§ط¸â€‍ط·آ­ط·â€؛ ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط·آ£ط·آ±ط¸â€ڑط·آ§ط¸â€¦ ط·آ§ط¸â€‍ط¸â€¦ط·آ¹ط·آ±ط¸â€کط¸ظ¾ ط¸ظ¾ط¸â€ڑط·آ· ط·آ¯ط¸ث†ط¸â€  ط·آ£ط·آ³ط¸â€¦ط·آ§ط·طŒ ط·آ£ط¸ث† ط¸ئ’ط¸â€‍ط¸â€¦ط·آ§ط·ع¾.");
        return;
      }
      if (!requiredSupplierParams.length && chosen.supplierProductType !== "amount" && !submittedTarget) {
        setError("ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط¸â€،ط·آ§ط·ع¾ط¸ظ¾ ط·آ£ط¸ث† ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ§ط·آ´ط·ع¾ط·آ±ط·آ§ط¸ئ’/ط·آ§ط¸â€‍ط¸ظ¾ط·آ§ط·ع¾ط¸ث†ط·آ±ط·آ© ط·آ£ط¸ث† ط·ع¾ط¸ظ¾ط·آ§ط·آµط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨.");
        return;
      }
    if (submittedTarget.length > 2000) { setError("ط·آ§ط¸â€‍ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ¯ط·آ®ط¸â€‍ط·آ© ط·آ·ط¸ث†ط¸ظ¹ط¸â€‍ط·آ© ط·آ¬ط·آ¯ط·آ§ط¸â€¹ط·â€؛ ط·آ§ط·آ®ط·ع¾ط·آµط·آ±ط¸â€،ط·آ§ ط·آ¥ط¸â€‍ط¸â€° 2000 ط·آ­ط·آ±ط¸ظ¾."); return; }
    // ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط·آ§ط¸â€‍ط¸â€¦ط·آ¹ط¸â€‍ط¸â€کط¸â€ڑ ط¸â€‍ط·آ§ ط¸ظ¹ط¸عˆط·آ¹ط·آ¯ ط·آ±ط·آµط¸ظ¹ط·آ¯ط·آ§ط¸â€¹ ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·آ§ط¸â€¹ ط¸â€‍ط¸â€‍ط·آ´ط·آ­ط¸â€ .
    if (depositRequests.some(request => request.userId === user.uid && request.status === "pending")) {
      setError("ط¸â€‍ط·آ§ ط¸ظ¹ط¸ث†ط·آ¬ط·آ¯ ط·آ±ط·آµط¸ظ¹ط·آ¯ ط¸ئ’ط·آ§ط¸ظ¾ط¸ظ¹");
      setNotice("");
      return;
    }

    let orderStage = "ط·آ¨ط·آ¯ط·طŒ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ©";
    setBusy(true);
    setError("");
    setTarget("");
    setSupplierParamValues({});
    setQuantity("1");
    setBillingAmount("");
    setSelected("");
    setOrderModalOpen(false);
    setActiveCategory("");
    setCustomerPage("orders");
    setNotice("ط·آ¬ط·آ§ط·آ± ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸ظ¹ط·آ§ ط·ط›ط·آ§ط¸â€‍ط¸ظ¹");
    try {
      orderStage = "ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ´ط·آ±ط·آ§ط·طŒ ط·آ¢ط¸â€¦ط¸â€  ط·آ¥ط¸â€‍ط¸â€° Render";
        const requestFingerprint = JSON.stringify({
          uid: user.uid, serviceId: chosen.id, quantity: qty, amount: isCustomAmount ? requestedAmount : null,
          target: submittedTarget, supplierParams: submittedSupplierParams
        });
        const storageKey = "ibnalarabstore-pending-order:" + user.uid + ":" + chosen.id;
        let requestId = "";
        try {
          let previousId = sessionStorage.getItem(storageKey) || "";
          const previousFingerprint = sessionStorage.getItem(storageKey + ":fingerprint") || "";
          if (previousId) {
            // Reuse the same key only for an identical retry (idempotency).
            // A different request always receives a fresh key, even if the
            // previous order is still processing or its supplier result is unknown.
            if (previousFingerprint !== requestFingerprint) {
              previousId = "";
            } else {
              const previousOrderSnap = await getDoc(doc(db, "orders", previousId));
              if (previousOrderSnap.exists()) {
                const previousOrder = previousOrderSnap.data();
                if (String(previousOrder.userId || "") !== user.uid) {
                  throw new Error("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ث†ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ³ط·آ§ط·آ¨ط¸â€ڑط·آ© ط¸â€‍ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨. ط·ع¾ط¸ث†ط·آ§ط·آµط¸â€‍ ط¸â€¦ط·آ¹ ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ©.");
                }
                if (["completed", "rejected"].includes(String(previousOrder.status || ""))) previousId = "";
              } else {
                previousId = "";
              }
            }
          }
          requestId = previousId || crypto.randomUUID();
          sessionStorage.setItem(storageKey, requestId);
          sessionStorage.setItem(storageKey + ":fingerprint", requestFingerprint);
        } catch (storageError) {
          if (storageError instanceof Error &&
              (storageError.message.includes("ط¸â€¦ط·آ­ط·آ§ط¸ث†ط¸â€‍ط·آ© ط·آ´ط·آ±ط·آ§ط·طŒ ط·آ³ط·آ§ط·آ¨ط¸â€ڑط·آ©") || storageError.message.includes("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ"))) throw storageError;
          throw new Error("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ ط¸â€¦ط¸â€  ط·آ­ط·آ§ط¸â€‍ط·آ© ط¸â€¦ط·آ­ط·آ§ط¸ث†ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ´ط·آ±ط·آ§ط·طŒ ط·آ§ط¸â€‍ط·آ³ط·آ§ط·آ¨ط¸â€ڑط·آ©. ط·آ§ط¸ظ¾ط·ع¾ط·آ­ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ط¸ظ¹ ط¸ث†ط·ع¾ط·آ£ط¸ئ’ط·آ¯ ط¸â€¦ط¸â€  ط·آ­ط·آ§ط¸â€‍ط·ع¾ط¸â€،ط·آ§ ط·آ«ط¸â€¦ ط·آ£ط·آ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ث†ط¸â€‍ط·آ©.");
        }
        const idToken = await user.getIdToken();
        const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/store/orders", {
          method: "POST",
          headers: { Authorization: "Bearer " + idToken, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            requestId, serviceId: chosen.id, quantity: qty,
            amount: isCustomAmount ? requestedAmount : null,
            target: submittedTarget, supplierParams: submittedSupplierParams
          })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result?.ok !== true) {
          if ([400, 401, 403].includes(response.status)) {
            try { sessionStorage.removeItem(storageKey); sessionStorage.removeItem(storageKey + ":fingerprint"); } catch {}
          }
          throw new Error(result?.error || "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ´ط·آ±ط·آ§ط·طŒ ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط·آ®ط·آ§ط·آ¯ط¸â€¦.");
        }
        if (result.supplierStatus === "reject") {
          try { sessionStorage.removeItem(storageKey); sessionStorage.removeItem(storageKey + ":fingerprint"); } catch {}
        }
        setTarget(""); setSupplierParamValues({}); setQuantity("1"); setBillingAmount("");
        setSelected(""); setOrderModalOpen(false); setActiveCategory(""); setCustomerPage("orders");
        setNotice(result.blocked === true
          ? "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·ع¾ط¸â€¦ط·آ§ط¸â€¦ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹. ط¸ظ¹ط·آ±ط·آ¬ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ث†ط¸â€‍ط·آ© ط¸â€‍ط·آ§ط·آ­ط¸â€ڑط·آ§ط¸â€¹."
          : result.supplierStatus === "reject"
            ? "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·ع¾ط¸â€¦ط·آ§ط¸â€¦ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹. ط·ع¾ط¸â€¦ ط·ع¾ط·آ­ط·آ±ط¸ظ¹ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ² ط·آ¥ط¸â€‍ط¸â€° ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·ع¾ط¸ئ’."
            : "ط·ع¾ط¸â€¦ ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ´ط·آ±ط·آ§ط·طŒ ط¸ث†ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ط¸â€، ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ®ط·آ§ط·آ¯ط¸â€¦ ط·آ§ط¸â€‍ط·آ¢ط¸â€¦ط¸â€ . ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨: " +
            (result.supplierStatus === "accept" ? "ط·آ£ط¸ئ’ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·آ¥ط·ع¾ط¸â€¦ط·آ§ط¸â€¦ ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€  ط¸ث†ط·ع¾ط¸â€¦ ط·آ¥ط¸ئ’ط¸â€¦ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·ع¾ط¸â€‍ط¸â€ڑط·آ§ط·آ¦ط¸ظ¹ط·آ§ط¸â€¹" :
             result.supplierStatus === "wait" ? "ط·آ¨ط·آ§ط¸â€ ط·ع¾ط·آ¸ط·آ§ط·آ± ط·ع¾ط·آ£ط¸ئ’ط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯" : "ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯") +
            ". ط¸â€‍ط¸â€  ط¸ظ¹ط¸عˆط·آ¹ط·آ§ط·آ¯ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط·آ§ط¸â€‍ط·آ´ط·آ±ط·آ§ط·طŒ ط·آ¹ط¸â€ ط·آ¯ ط·آ§ط¸â€ ط¸â€ڑط·آ·ط·آ§ط·آ¹ ط·آ§ط¸â€‍ط·آ§ط·ع¾ط·آµط·آ§ط¸â€‍.");
        return;
    } catch (e) {
      const err = e as { code?: string; message?: string };
      const code = err?.code ? String(err.code) : "validation";
      const message = err?.message ? String(err.message) : "ط·آ­ط·آ¯ط·آ« ط·آ®ط·آ·ط·آ£ ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ¹ط·آ±ط¸ث†ط¸ظ¾";
      setNotice("");
      const insufficientFunds =
        message.includes("ط·آ±ط·آµط¸ظ¹ط·آ¯ط¸ئ’ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ§ط·آ­ ط·ط›ط¸ظ¹ط·آ± ط¸ئ’ط·آ§ط¸ظ¾ط¸ع†") ||
        message.includes("ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ§ط·آ¦ط·ع¾ط¸â€¦ط·آ§ط¸â€ ط¸ظ¹ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ§ط·آ­ ط·ط›ط¸ظ¹ط·آ± ط¸ئ’ط·آ§ط¸ظ¾ط¸ع†") ||
        message.includes("ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط¸â€¦ط¸ظ¾ط·آ¹ط¸â€کط¸â€‍ط·آ©") ||
        message.includes("ط·آ·ط¸â€‍ط·آ¨ ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ©");
      setError(insufficientFunds ? "ط¸â€‍ط·آ§ ط¸ظ¹ط¸ث†ط·آ¬ط·آ¯ ط·آ±ط·آµط¸ظ¹ط·آ¯ ط¸ئ’ط·آ§ط¸ظ¾ط¸ظ¹" : `ط¸ظ¾ط·آ´ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ£ط·آ«ط¸â€ ط·آ§ط·طŒ ط¸â€¦ط·آ±ط·آ­ط¸â€‍ط·آ©: ${orderStage} [${code}]: ${message}`);
    } finally {
      setBusy(false);
    }
  }



  async function chooseDepositReceipt(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setError("\u0627\u0644\u0631\u062c\u0627\u0621 \u0627\u062e\u062a\u064a\u0627\u0631 \u0635\u0648\u0631\u0629 \u0635\u0627\u0644\u062d\u0629."); return; }
    if (file.size > 8 * 1024 * 1024) { setError("\u062d\u062c\u0645 \u0627\u0644\u0635\u0648\u0631\u0629 \u064a\u062c\u0628 \u0623\u0644\u0627 \u064a\u062a\u062c\u0627\u0648\u0632 8 \u0645\u064a\u063a\u0627\u0628\u0627\u064a\u062a."); return; }
    setBusy(true); setError("");
    try {
      const compressed = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("Could not read image."));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error("Could not open selected image."));
          img.onload = () => {
            const scale = Math.min(1, 1000 / Math.max(img.width, img.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            const ctx = canvas.getContext("2d");
            if (!ctx) { reject(new Error("Could not process image.")); return; }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL("image/webp", 0.52));
          };
          img.src = String(reader.result);
        };
        reader.readAsDataURL(file);
      });
      if (compressed.length > 220000) throw new Error("Compressed image is still too large. Choose a smaller image.");
      setDepositReceiptDataUrl(compressed);
      setNotice(String.fromCharCode(0x062a,0x0645,0x0020,0x0625,0x0631,0x0641,0x0627,0x0642,0x0020,0x0635,0x0648,0x0631,0x0629,0x0020,0x0627,0x0644,0x0625,0x0634,0x0639,0x0627,0x0631));
    } catch (error) { setError(error instanceof Error ? error.message : "Image processing failed."); }
    finally { setBusy(false); }
  }
  async function submitDepositRequest(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(depositAmount);
    if (!depositReceiptDataUrl) { setError("\u064a\u062c\u0628 \u0625\u0631\u0641\u0627\u0642 \u0635\u0648\u0631\u0629 \u0625\u0634\u0639\u0627\u0631 \u0627\u0644\u062a\u062d\u0648\u064a\u0644."); return; }
    const ratesSnapshot = { ...walletDepositRates };
    if (!user) { setError("ط·آ³ط·آ¬ط¸â€کط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍ ط·آ£ط¸ث†ط¸â€‍ط·آ§ط¸â€¹ ط¸â€‍ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹."); return; }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) { setError("ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ§ط¸â€¹ ط·آ£ط¸ئ’ط·آ¨ط·آ± ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آµط¸ظ¾ط·آ±."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const latestRatesSnap = await getDoc(doc(db, "settings", "walletDepositRates"));
      const latestRatesData = latestRatesSnap.exists() ? latestRatesSnap.data() : {};
      const latestRates = { usdFrom: Number(latestRatesData.usdFrom) > 0 ? Number(latestRatesData.usdFrom) : 164, usdToTry: Number(latestRatesData.usdToTry) > 0 ? Number(latestRatesData.usdToTry) : 8190, sypFrom: Number(latestRatesData.sypFrom) > 0 ? Number(latestRatesData.sypFrom) : 30000, sypToTry: Number(latestRatesData.sypToTry) > 0 ? Number(latestRatesData.sypToTry) : 9080 };
      if (JSON.stringify(latestRates) !== JSON.stringify(ratesSnapshot)) { setWalletDepositRates(latestRates); throw new Error("\u062a\u063a\u064a\u0651\u0631 \u0633\u0639\u0631 \u0635\u0631\u0641 \u0627\u0644\u0645\u062d\u0627\u0641\u0638. \u0631\u0627\u062c\u0639 \u0627\u0644\u0645\u0628\u0644\u063a \u0627\u0644\u0645\u062d\u062f\u0651\u062b \u062b\u0645 \u0623\u0639\u062f \u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u0637\u0644\u0628."); }
      // Check legacy requests as well as the transactional lock used for all new requests.
      const pendingQuery = query(collection(db, "depositRequests"), where("userId", "==", user.uid), where("status", "==", "pending"), limit(1));
      const pendingSnapshot = await getDocs(pendingQuery);
      if (pendingSnapshot.docs.some(d => d.data().status === "pending")) throw new Error("ط¸â€‍ط·آ¯ط¸ظ¹ط¸ئ’ ط·آ·ط¸â€‍ط·آ¨ ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ© ط·آ¨ط·آ§ط¸â€‍ط¸ظ¾ط·آ¹ط¸â€‍. ط·آ§ط¸â€ ط·ع¾ط·آ¸ط·آ± ط¸â€ڑط·آ¨ط¸ث†ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ£ط¸ث† ط·آ±ط¸ظ¾ط·آ¶ط¸â€، ط¸â€ڑط·آ¨ط¸â€‍ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯.");
      const requestRef = doc(collection(db, "depositRequests"));
      const lockRef = doc(db, "depositLocks", user.uid);
      await runTransaction(db, async tx => {
        const counterRef = doc(db, "counters", "deposits");
        const lockSnap = await tx.get(lockRef);
        const counterSnap = await tx.get(counterRef);
        if (lockSnap.exists()) throw new Error("ط¸â€‍ط·آ¯ط¸ظ¹ط¸ئ’ ط·آ·ط¸â€‍ط·آ¨ ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ© ط·آ¨ط·آ§ط¸â€‍ط¸ظ¾ط·آ¹ط¸â€‍. ط·آ§ط¸â€ ط·ع¾ط·آ¸ط·آ± ط¸â€ڑط·آ¨ط¸ث†ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ£ط¸ث† ط·آ±ط¸ظ¾ط·آ¶ط¸â€، ط¸â€ڑط·آ¨ط¸â€‍ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯.");
        const displayId = (counterSnap.exists() ? Number(counterSnap.data().value) : 999) + 1;
        tx.set(counterRef, { value: displayId, updatedAt: serverTimestamp() });
        tx.set(doc(db, "counterMetadata", "deposits"), { lastDocumentId: requestRef.id, updatedAt: serverTimestamp() });
        tx.set(lockRef, { requestId: requestRef.id, userId: user.uid, createdAt: serverTimestamp() });
        tx.set(requestRef, { displayId, userId: user.uid, amount, currency: depositCurrency, method: depositMethod, reference: "", receiptImageDataUrl: depositReceiptDataUrl, walletDepositRate: ratesSnapshot, status: "pending", createdAt: serverTimestamp() });
      });
      try {
        await sendNotificationEvent(user, "deposit", { requestId: requestRef.id });
      } catch (notificationError) {
        console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط·آ·ط¸â€‍ط·آ¨ ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯ ط·آ¥ط¸â€‍ط¸â€° ط·ع¾ط¸ظ¹ط¸â€‍ط¸ظ¹ط·آ¬ط·آ±ط·آ§ط¸â€¦:", notificationError);
      }
      setDepositAmount(""); setDepositReceiptDataUrl("");
      setNotice("ط·ع¾ط¸â€¦ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸â€‍ط¸â€‍ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ©. ط¸â€‍ط·آ§ ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€ ط¸ئ’ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ¢ط·آ®ط·آ± ط·آ­ط·ع¾ط¸â€° ط·ع¾ط·ع¾ط¸â€¦ ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ© ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨.");
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹"); }
    finally { setBusy(false); }
  }

  async function reviewDeposit(r: DepositRequest, decision: "approved" | "rejected") {
    if (!window.confirm(decision === "approved" ? "ط·آ§ط·آ¹ط·ع¾ط¸â€¦ط·آ§ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸ث†ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©ط·ع؛" : "ط¸â€،ط¸â€‍ ط·ع¾ط·آ±ط¸ظ¹ط·آ¯ ط·آ±ط¸ظ¾ط·آ¶ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ط·ع؛")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const idToken = await user!.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/deposits/review", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + idToken }, body: JSON.stringify({ requestId: r.id, decision }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || "ط·ع¾ط·آ¹ط·آ°ط·آ±ط·ع¾ ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ© ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹.");
      try {
        await sendNotificationEvent(user!, "deposit-status", { requestId: r.id });
      } catch (notificationError) {
        console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آµط¸ظ¾ط·آ­:", notificationError);
      }
      setNotice(decision === "approved" ? "ط·ع¾ط¸â€¦ ط·آ§ط·آ¹ط·ع¾ط¸â€¦ط·آ§ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸ث†ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ« ط·آ±ط·آµط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦." : "ط·ع¾ط¸â€¦ ط·آ±ط¸ظ¾ط·آ¶ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹.");
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ±ط·ع¾ ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ© ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹"); }
    finally { setBusy(false); }
  }

    async function addWalletBalance(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(walletAddAmount);
    if (!walletTarget || !Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
      setError("ط·آ§ط·آ®ط·ع¾ط·آ± ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط·آ§ط¸â€¹ ط¸ث†ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط¸â€¦ط·آ¨ط¸â€‍ط·ط›ط·آ§ط¸â€¹ ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ§ط¸â€¹ ط·آ£ط¸ئ’ط·آ¨ط·آ± ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آµط¸ظ¾ط·آ±."); return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const ledgerRef = doc(collection(db, "walletTransactions"));
      await runTransaction(db, async tx => {
        const userRef = doc(db, "users", walletTarget);
        const walletRef = doc(db, "wallets", walletTarget);
        const [userSnap, walletSnap] = await Promise.all([tx.get(userRef), tx.get(walletRef)]);
        if (!userSnap.exists()) throw new Error("ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط¸ث†ط·آ¬ط¸ث†ط·آ¯.");
        const wallet = walletSnap.exists() ? walletSnap.data() : {};
        const balances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) };
        const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };
        const balanceBefore = Number(balances[walletAddCurrency] || 0);
        const debtBefore = Number(debts[walletAddCurrency] || 0);
        let appliedToDebt = 0;
        if ((wallet.walletType || "prepaid") === "postpaid") {
          const due = Number(debts[walletAddCurrency] || 0);
          appliedToDebt = Math.min(due, amount);
          debts[walletAddCurrency] = due - appliedToDebt;
        }
        balances[walletAddCurrency] = Number(balances[walletAddCurrency] || 0) + amount - appliedToDebt;
        tx.set(walletRef, { walletType: wallet.walletType || "prepaid", creditLimit: Number(wallet.creditLimit || 0), creditLimitCurrency: wallet.creditLimitCurrency || "TRY", balances, debts, updatedAt: serverTimestamp() }, { merge: true });
        tx.set(ledgerRef, { userId: walletTarget, type: "admin_credit", amount, currency: walletAddCurrency, amountAppliedToDebt: appliedToDebt, description: appliedToDebt > 0 ? "ط¸â€ڑط¸ظ¹ط·آ¯ ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ©ط·â€؛ ط·آ³ط·آ¯ط·آ§ط·آ¯ ط·آ¯ط¸ظ¹ط¸â€  " + appliedToDebt + " " + walletAddCurrency + " ط¸ث†ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ¨ط¸â€ڑط¸ظ¹ ط¸â€‍ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯" : "ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ±ط·آµط¸ظ¹ط·آ¯ ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ©", balanceBefore, balanceAfter: Number(balances[walletAddCurrency] || 0), debtBefore, debtAfter: Number(debts[walletAddCurrency] || 0), createdAt: serverTimestamp(), createdBy: user!.uid });
      });
      try {
        await sendNotificationEvent(user!, "admin-credit", { transactionId: ledgerRef.id });
      } catch (notificationError) {
        console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ±ط·آµط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ¥ط¸â€‍ط¸â€° ط·ع¾ط¸ظ¹ط¸â€‍ط¸ظ¹ط·آ¬ط·آ±ط·آ§ط¸â€¦:", notificationError);
      }
      setWalletAddAmount("");
      setNotice("ط·ع¾ط¸â€¦ط·ع¾ ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯. ط·آ¥ط·آ°ط·آ§ ط¸ئ’ط·آ§ط¸â€ ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ¢ط·آ¬ط¸â€‍ط·آ© ط¸ظ¾ط·آ³ط¸ظ¹ط¸عˆط·آ³ط·آ¯ط·آ¯ ط·آ§ط¸â€‍ط·آ¯ط¸ظ¹ط¸â€  ط·آ£ط¸ث†ط¸â€‍ط·آ§ط¸â€¹ ط·آ«ط¸â€¦ ط¸ظ¹ط·آ¶ط·آ§ط¸ظ¾ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ¨ط¸â€ڑط¸ظ¹ ط¸ئ’ط·آ±ط·آµط¸ظ¹ط·آ¯ ط¸â€¦ط·ع¾ط·آ§ط·آ­.");
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ±ط·ع¾ ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯"); }
    finally { setBusy(false); }
  }

  async function loadMoreWalletTransactions() {
    if (!user || !walletTransactionsCursor || !walletTransactionsHasMore) return;
    try {
      const next = await getDocs(query(collection(db, "walletTransactions"), where("userId", "==", user.uid), orderBy("createdAt", "desc"), startAfter(walletTransactionsCursor), limit(50)));
      const items = next.docs.map(d => ({ id: d.id, ...d.data() } as WalletTransaction));
      setWalletTransactions(previous => { const seen = new Set(previous.map(item => item.id)); return [...previous, ...items.filter(item => !seen.has(item.id))]; });
      setWalletTransactionsCursor(next.docs[next.docs.length - 1] || walletTransactionsCursor);
      setWalletTransactionsHasMore(next.docs.length === 50);
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ¨ط¸â€ڑط¸ظ¹ط·آ© ط·آ³ط·آ¬ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©"); }
  }

  async function loadMoreAdminWalletTransactions() {
    if (!walletTarget || !adminWalletTransactionsCursor || !adminWalletTransactionsHasMore) return;
    try {
      const next = await getDocs(query(collection(db, "walletTransactions"), where("userId", "==", walletTarget), orderBy("createdAt", "desc"), startAfter(adminWalletTransactionsCursor), limit(50)));
      const items = next.docs.map(d => ({ id: d.id, ...d.data() } as WalletTransaction));
      setAdminWalletTransactions(previous => { const seen = new Set(previous.map(item => item.id)); return [...previous, ...items.filter(item => !seen.has(item.id))]; });
      setAdminWalletTransactionsCursor(next.docs[next.docs.length - 1] || adminWalletTransactionsCursor);
      setAdminWalletTransactionsHasMore(next.docs.length === 50);
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ¨ط¸â€ڑط¸ظ¹ط·آ© ط·آ³ط·آ¬ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯"); }
  }
    async function saveUserGeneralMarkup(e: React.FormEvent) {
    e.preventDefault();
    const percent = Number(pricingGeneralPercent);
    if (!selectedPricingUser || pricingGeneralPercent.trim() === "" || !Number.isFinite(percent) || percent < 0 || percent > 1000) { setError("ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ±ط·آ¨ط·آ­ ط·آ¹ط·آ§ط¸â€¦ط·آ© ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ© ط·آ¨ط¸ظ¹ط¸â€  0 ط¸ث†1000%."); return; }
    setBusy(true); setError(""); setNotice("");
    try { await updateDoc(doc(db, "users", selectedPricingUser), { customMarkupPercent: percent, updatedAt: serverTimestamp() }); setNotice("ط·ع¾ط¸â€¦ ط·آ­ط¸ظ¾ط·آ¸ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آ¨ط·آ­ ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ط·آ© ط¸â€‍ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦."); }
    catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط¸ظ¾ط·آ¸ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آ¨ط·آ­ ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ط·آ©"); }
    finally { setBusy(false); }
  }

  async function saveUserAppMarkup(e: React.FormEvent) {
    e.preventDefault();
    const percent = Number(pricingAppPercent);
    const group = customerSearchAppGroups.find(item => item.appName === pricingAppName);
    if (!selectedPricingUser || !group || pricingAppPercent.trim() === "" || !Number.isFinite(percent) || percent < 0 || percent > 1000) { setError("ط·آ§ط·آ®ط·ع¾ط·آ± ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑط·آ§ط¸â€¹ ط¸ث†ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ±ط·آ¨ط·آ­ ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ© ط·آ¨ط¸ظ¹ط¸â€  0 ط¸ث†1000%."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const currentUser = walletUsers.find(item => item.uid === selectedPricingUser);
      const customServiceMarkupPercents = { ...(currentUser?.customServiceMarkupPercents || {}) };
      group.services.forEach(service => { customServiceMarkupPercents[service.id] = percent; });
      await updateDoc(doc(db, "users", selectedPricingUser), { customServiceMarkupPercents, updatedAt: serverTimestamp() });
      setNotice("ط·ع¾ط¸â€¦ ط·آ­ط¸ظ¾ط·آ¸ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ±ط·آ¨ط·آ­ " + percent + "% ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ " + group.appName + " ط·آ¹ط¸â€‍ط¸â€° " + group.services.length + " ط·آ®ط·آ¯ط¸â€¦ط·آ©.");
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط¸ظ¾ط·آ¸ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ±ط·آ¨ط·آ­ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ"); }
    finally { setBusy(false); }
  }

  async function resetUserAppMarkup() {
    const group = customerSearchAppGroups.find(item => item.appName === pricingAppName);
    if (!selectedPricingUser || !group) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const currentUser = walletUsers.find(item => item.uid === selectedPricingUser);
      const customServiceMarkupPercents = { ...(currentUser?.customServiceMarkupPercents || {}) };
      group.services.forEach(service => { delete customServiceMarkupPercents[service.id]; });
      await updateDoc(doc(db, "users", selectedPricingUser), { customServiceMarkupPercents, updatedAt: serverTimestamp() });
      setPricingAppPercent("");
      setNotice("ط·ع¾ط¸â€¦ ط·آ¥ط¸â€‍ط·ط›ط·آ§ط·طŒ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯ط·إ’ ط¸ث†ط·آ³ط¸ظ¹ط·آ¹ط¸ث†ط·آ¯ ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ط·آ© ط·آ¥ط¸â€  ط¸ث†ط¸عˆط·آ¬ط·آ¯ط·ع¾.");
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط¸â€‍ط·ط›ط·آ§ط·طŒ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ"); }
    finally { setBusy(false); }
  }

    async function saveWalletSettings(e: React.FormEvent) {
    e.preventDefault();
    const limit = Number(walletCreditLimit);
    if (!walletTarget || !Number.isFinite(limit) || limit < 0 || limit > 100000000) { setError("ط·آ§ط·آ®ط·ع¾ط·آ± ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط·آ§ط¸â€¹ ط¸ث†ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط·آ­ط·آ¯ط·آ§ط¸â€¹ ط·آ§ط·آ¦ط·ع¾ط¸â€¦ط·آ§ط¸â€ ط¸ظ¹ط·آ§ط¸â€¹ ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ§ط¸â€¹."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      await runTransaction(db, async tx => {
        const userRef = doc(db, "users", walletTarget);
        const walletRef = doc(db, "wallets", walletTarget);
        const [userSnap, walletSnap] = await Promise.all([tx.get(userRef), tx.get(walletRef)]);
        if (!userSnap.exists()) throw new Error("ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط¸ث†ط·آ¬ط¸ث†ط·آ¯.");
        const wallet = walletSnap.exists() ? walletSnap.data() : {};
        const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };
        const reserved = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
        if (walletTypeEdit === "prepaid" && (Object.values(debts).some(value => Number(value) > 0) || Object.values(reserved).some(value => Number(value) > 0))) {
          throw new Error("ط¸â€‍ط·آ§ ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط·ع¾ط·آ­ط¸ث†ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ¥ط¸â€‍ط¸â€° ط¸â€¦ط·آ³ط·آ¨ط¸â€ڑط·آ© ط·آ§ط¸â€‍ط·آ¯ط¸ظ¾ط·آ¹ ط¸â€ڑط·آ¨ط¸â€‍ ط·ع¾ط·آ³ط¸ث†ط¸ظ¹ط·آ© ط·آ§ط¸â€‍ط·آ¯ط¸ظ¹ط¸ث†ط¸â€  ط¸ث†ط·ع¾ط·آ­ط·آ±ط¸ظ¹ط·آ± ط·آ¬ط¸â€¦ط¸ظ¹ط·آ¹ ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط·آ§ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ²ط·آ©.");
        }
        if (walletTypeEdit === "postpaid") {
          if (Object.entries(reserved).some(([currency, value]) => Number(value) > 0 && currency !== walletCreditCurrency)) throw new Error("ط¸â€‍ط·آ§ ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط·ع¾ط·ط›ط¸ظ¹ط¸ظ¹ط·آ± ط·آ¹ط¸â€¦ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ§ط·آ¦ط·ع¾ط¸â€¦ط·آ§ط¸â€ ط¸ظ¹ ط¸â€¦ط·آ¹ ط¸ث†ط·آ¬ط¸ث†ط·آ¯ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ²ط·آ© ط·آ¨ط·آ¹ط¸â€¦ط¸â€‍ط·آ© ط·آ£ط·آ®ط·آ±ط¸â€°.");
          const committed = Number(debts[walletCreditCurrency] || 0) + Number(reserved[walletCreditCurrency] || 0);
          if (committed > limit) throw new Error("ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ§ط·آ¦ط·ع¾ط¸â€¦ط·آ§ط¸â€ ط¸ظ¹ ط·آ§ط¸â€‍ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯ ط·آ£ط¸â€ڑط¸â€‍ ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ¯ط¸ظ¹ط¸ث†ط¸â€  ط¸ث†ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط·آ§ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ²ط·آ© ط·آ§ط¸â€‍ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ©.");
        }
        tx.set(walletRef, { walletType: walletTypeEdit, creditLimit: limit, creditLimitCurrency: walletCreditCurrency, balances: { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) }, reservedBalances: reserved, debts, updatedAt: serverTimestamp() }, { merge: true });
      });
      setNotice("ط·ع¾ط¸â€¦ ط·آ­ط¸ظ¾ط·آ¸ ط·آ¥ط·آ¹ط·آ¯ط·آ§ط·آ¯ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط¸â€‍ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦.");
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط¸ظ¾ط·آ¸ ط·آ¥ط·آ¹ط·آ¯ط·آ§ط·آ¯ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©"); }
    finally { setBusy(false); }
  }

    async function saveExchangeRates(e: React.FormEvent) {
    e.preventDefault();
    if (!user || profile?.role !== "admin") { setError("ط·ع¾ط·آ¹ط·آ¯ط¸ظ¹ط¸â€‍ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آµط·آ±ط¸ظ¾ ط¸â€¦ط·ع¾ط·آ§ط·آ­ ط¸â€‍ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط¸ظ¾ط¸â€ڑط·آ·."); return; }
    const usdToTry = Number(rateTry), usdToSyp = Number(rateSyp);
    if (!Number.isFinite(usdToTry) || !Number.isFinite(usdToSyp) || usdToTry <= 0 || usdToSyp <= 0 || usdToTry > 100000000 || usdToSyp > 100000000) { setError("ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آµط·آ±ط¸ظ¾ ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ© ط¸ث†ط·آ£ط¸ئ’ط·آ¨ط·آ± ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آµط¸ظ¾ط·آ±."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      await setDoc(doc(db, "settings", "exchangeRates"), { baseCurrency: "USD", usdToTry, usdToSyp, updatedAt: serverTimestamp(), updatedBy: user.uid });
      setExchangeRates({ usdToTry, usdToSyp });
      setNotice("ط·ع¾ط¸â€¦ ط·آ­ط¸ظ¾ط·آ¸ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آµط·آ±ط¸ظ¾. ط·آ³ط·ع¾ط¸عˆط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ ط·آ§ط¸â€‍ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯ط·آ© ط¸ظ¾ط¸ظ¹ ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ´ط·آ±ط·آ§ط·طŒ ط·آ§ط¸â€‍ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯ط·آ© ط¸ظ¾ط¸â€ڑط·آ·ط·إ’ ط¸ث†ط·ع¾ط·آ¨ط¸â€ڑط¸â€° ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ³ط·آ§ط·آ¨ط¸â€ڑط·آ© ط·آ¹ط¸â€‍ط¸â€° ط·آ³ط·آ¹ط·آ±ط¸â€،ط·آ§ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·آ¬ط¸â€‍.");
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط¸ظ¾ط·آ¸ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آµط·آ±ط¸ظ¾"); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (!user || profile?.role !== "admin" || adminTab !== "announcements" || announcementMode !== "single") return;
    let active = true;
    setDirectMessageUsersLoading(true);
    void getDocs(query(collection(db, "users"), limit(500)))
      .then(snapshot => {
        if (!active) return;
        const customers = snapshot.docs
          .map(item => ({ uid: item.id, ...item.data() } as Profile))
          .filter(item => item.role === "customer")
          .sort((a, b) => Number(a.accountNumber || 0) - Number(b.accountNumber || 0));
        setDirectMessageUsers(customers);
        setDirectMessageUserId(current => customers.some(item => item.uid === current) ? current : "");
      })
      .catch(error => { if (active) setError(error instanceof Error ? error.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ­ط·آ³ط·آ§ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط¸ظ¹ط¸â€ "); })
      .finally(() => { if (active) setDirectMessageUsersLoading(false); });
    return () => { active = false; };
  }, [user, profile?.role, adminTab, announcementMode]);

  async function sendAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    const message = announcementMessage.trim();
    if (!message) { setError("ط·آ§ط¸ئ’ط·ع¾ط·آ¨ ط¸â€ ط·آµ ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ©."); return; }
    if (message.length > 1200) { setError("ط¸â€ ط·آµ ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط¸ظ¹ط·آ¬ط·آ¨ ط·آ£ط¸â€‍ط·آ§ ط¸ظ¹ط·ع¾ط·آ¬ط·آ§ط¸ث†ط·آ² 1200 ط·آ­ط·آ±ط¸ظ¾."); return; }
    if (announcementMode === "single" && !directMessageUsers.some(item => item.uid === directMessageUserId)) {
      setError("ط·آ­ط·آ¯ط·آ¯ ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ ط·آ§ط¸â€‍ط·آ°ط¸ظ¹ ط·ع¾ط·آ±ط¸ظ¹ط·آ¯ ط¸â€¦ط·آ±ط·آ§ط·آ³ط¸â€‍ط·ع¾ط¸â€،."); return;
    }
    if (announcementMode !== "all" && announcementMode !== "single") return;
    setBusy(true); setError(""); setNotice("");
    try {
      if (announcementMode === "all") {
        const announcementRef = await addDoc(collection(db, "announcements"), { title: "ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط¸â€¦ط·آ¨ط·آ§ط·آ´ط·آ±ط·آ©", message, createdAt: serverTimestamp(), createdBy: user!.uid });
        try {
          const push = await sendNotificationEvent(user!, "announcement", { announcementId: announcementRef.id });
          if (push.noTokens) setNotice("ط·ع¾ط¸â€¦ ط¸â€ ط·آ´ط·آ± ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط¸â€‍ط·آ¬ط¸â€¦ط¸ظ¹ط·آ¹ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط¸ظ¹ط¸â€  ط·آ¯ط·آ§ط·آ®ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ¬ط·آ±ط·إ’ ط¸â€‍ط¸ئ’ط¸â€  ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ£ط·آ¬ط¸â€،ط·آ²ط·آ© ط¸ظ¾ط·آ¹ط¸â€کط¸â€‍ط·ع¾ ط·آ§ط¸â€‍ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ¨ط·آ¹ط·آ¯.");
          else if (push.duplicate) setNotice("ط·ع¾ط¸â€¦ ط¸â€ ط·آ´ط·آ± ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ©ط·إ’ ط¸ث†ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط¸â€،ط·آ§ ط·آ³ط·آ¨ط¸â€ڑ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ط¸â€،.");
          else setNotice("ط·ع¾ط¸â€¦ ط¸â€ ط·آ´ط·آ± ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط¸ث†ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط¸ظ¾ط¸ث†ط·آ±ط¸ظ¹ ط·آ¥ط¸â€‍ط¸â€° " + Number(push.sent || 0).toLocaleString("ar") + " ط·آ¬ط¸â€،ط·آ§ط·آ².");
        } catch (pushError) {
          console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ط·آ©:", pushError);
          setNotice("ط·ع¾ط¸â€¦ ط¸â€ ط·آ´ط·آ± ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط·آ¯ط·آ§ط·آ®ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ¬ط·آ±ط·إ’ ط¸â€‍ط¸ئ’ط¸â€  ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آµط¸ظ¾ط·آ­ ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹.");
        }
      } else {
        const notificationRef = await addDoc(collection(db, "users", directMessageUserId, "notifications"), {
          title: "ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط¸â€¦ط·آ¨ط·آ§ط·آ´ط·آ±ط·آ©", message, kind: "direct", read: false, createdAt: serverTimestamp(), createdBy: user!.uid
        });
        try {
          const push = await sendNotificationEvent(user!, "direct-message", { userId: directMessageUserId, notificationId: notificationRef.id });
          if (push.noTokens) setNotice("ط·ع¾ط¸â€¦ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط·آ¥ط¸â€‍ط¸â€° ط·آµط¸â€ ط·آ¯ط¸ث†ط¸â€ڑ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط·إ’ ط¸â€‍ط¸ئ’ط¸â€ ط¸â€، ط¸â€‍ط¸â€¦ ط¸ظ¹ط¸ظ¾ط·آ¹ط¸â€کط¸â€‍ ط·آ§ط¸â€‍ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ¹ط¸â€‍ط¸â€° ط·آ£ط¸ظ¹ ط·آ¬ط¸â€،ط·آ§ط·آ².");
          else if (push.duplicate) setNotice("ط·ع¾ط¸â€¦ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ©ط·إ’ ط¸ث†ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط¸â€،ط·آ§ ط·آ³ط·آ¨ط¸â€ڑ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ط¸â€،.");
          else setNotice("ط·ع¾ط¸â€¦ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط¸ث†ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط¸ظ¾ط¸ث†ط·آ±ط¸ظ¹ ط·آ¥ط¸â€‍ط¸â€° " + Number(push.sent || 0).toLocaleString("ar") + " ط·آ¬ط¸â€،ط·آ§ط·آ² ط¸â€‍ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯.");
        } catch (pushError) {
          console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ®ط·آ§ط·آµط·آ©:", pushError);
          setNotice("ط·ع¾ط¸â€¦ ط·آ­ط¸ظ¾ط·آ¸ ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط¸â€‍ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯ط·إ’ ط¸â€‍ط¸ئ’ط¸â€  ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آµط¸ظ¾ط·آ­ ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹.");
        }
      }
      setAnnouncementMessage("");
      if (announcementMode === "single") setDirectMessageUserId("");
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط¸ظ¾ط·آ¸ ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ©"); }
    finally { setBusy(false); }
  }

  async function markNotificationRead(n: UserNotification) {
    if (!user || n.read) return;
    try { await updateDoc(doc(db, "users", user.uid, "notifications", n.id), { read: true }); }
    catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ« ط·آ§ط¸â€‍ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±"); }
  }

  function exportOrdersCsv() {
    const headers = ["ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨","ط·آ§ط¸â€‍ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ® ط¸ث†ط·آ§ط¸â€‍ط¸ث†ط¸â€ڑط·ع¾ (ط·آ¥ط·آ³ط·آ·ط¸â€ ط·آ¨ط¸ث†ط¸â€‍)","ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍","ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹","ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©","ط·آ§ط¸â€‍ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ","ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ©","ط·آ§ط¸â€‍ط·آ¥ط·آ¬ط¸â€¦ط·آ§ط¸â€‍ط¸ظ¹","ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط·آ©","ط·آ§ط¸â€‍ط¸â€¦ط·آµط·آ¯ط·آ±","ط·آ§ط¸â€‍ط·آ­ط·آ§ط¸â€‍ط·آ©"];
    const rows = adminOrdersFiltered.map(o => [o.displayId || o.id, orderDateTime(o.createdAt), o.customerName || "", o.customerEmail || "", o.serviceName, o.target, o.quantity ?? 1, o.amount, o.currency, o.fulfillment === "api" ? "API" : "ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹", statusName[o.status] || o.status]);
    const csv = "\uFEFF" + [headers, ...rows].map(row => row.map(value => `"${String(value ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a"); link.href = url; link.download = "ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾-ط·آ§ط·آ¨ط¸â€ -ط·آ§ط¸â€‍ط·آ¹ط·آ±ط·آ¨.csv"; link.click(); URL.revokeObjectURL(url);
  }

  async function checkSupplierOrderStatus(order: Order) {
    if (!user || order.fulfillment !== "api" || ["completed", "rejected"].includes(order.status)) return;
    setOrderCheckBusyId(order.id); setError(""); setNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/store/orders/" + encodeURIComponent(order.id) + "/check", {
        method: "POST",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" }
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result?.ok !== true) throw new Error(result?.error || "ط·ع¾ط·آ¹ط·آ°ط·آ± ط¸ظ¾ط·آ­ط·آµ ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯.");
      const checkResult = result.result || {};
      if (checkResult.uncertain) {
        setError("ط¸â€‍ط¸â€¦ ط·ع¾ط·آµط¸â€‍ ط¸â€ ط·ع¾ط¸ظ¹ط·آ¬ط·آ© ط¸â€¦ط·آ¤ط¸ئ’ط·آ¯ط·آ© ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·آ£ط¸ث† ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط¸ظ¾ط·آ¸ ط¸â€ ط·ع¾ط¸ظ¹ط·آ¬ط·آ© ط·آ§ط¸â€‍ط¸ظ¾ط·آ­ط·آµ. ط·آ¨ط¸â€ڑط¸ظ¹ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط¸ث†ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ²ط·آ§ط¸â€¹. ط¸â€‍ط·آ§ ط·ع¾ط·آ¹ط·آ§ط¸ث†ط·آ¯ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ´ط·آ±ط·آ§ط·طŒ.");
      } else if (checkResult.skipped) {
        setError("ط¸â€‍ط·آ§ ط¸ظ¹ط¸ث†ط·آ¬ط·آ¯ ط¸â€¦ط·آ¹ط·آ±ط¸â€کط¸ظ¾ ط·آ·ط¸â€‍ط·آ¨ ط¸â€¦ط·آ­ط¸ظ¾ط¸ث†ط·آ¸ ط¸â€‍ط·آ¯ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ط·إ’ ط¸â€‍ط·آ°ط¸â€‍ط¸ئ’ ط·ع¾ط·آ¹ط·آ°ط·آ± ط¸ظ¾ط·آ­ط·آµط¸â€،. ط¸â€‍ط¸â€¦ ط¸â€ ط¸عˆط·آ¹ط·آ¯ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨.");
      } else if (checkResult.terminal) {
        setNotice(checkResult.status === "completed"
          ? "ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸â€¦ط·آ³ط·آ¬ط¸â€‍ ط¸ئ’ط¸â€¦ط¸ئ’ط·ع¾ط¸â€¦ط¸â€‍ ط·آ¨ط·آ§ط¸â€‍ط¸ظ¾ط·آ¹ط¸â€‍."
          : "ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸â€¦ط·آ³ط·آ¬ط¸â€‍ ط¸ئ’ط¸â€¦ط·آ±ط¸ظ¾ط¸ث†ط·آ¶ ط·آ¨ط·آ§ط¸â€‍ط¸ظ¾ط·آ¹ط¸â€‍.");
      } else if (checkResult.supplierStatus === "accept") {
        setNotice("ط·آ£ط¸ئ’ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط¸â€ڑط·آ¨ط¸ث†ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨. ط·آ¨ط¸â€ڑط¸ظ¹ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط¸ث†ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ²ط·آ§ط¸â€¹ ط·آ­ط·ع¾ط¸â€° ط·ع¾ط·آ¤ط¸ئ’ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©ط·â€؛ ط¸â€‍ط¸â€¦ ط¸ظ¹ط¸عˆط·آ®ط·آµط¸â€¦ ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯ ط¸â€ ط¸â€،ط·آ§ط·آ¦ط¸ظ¹ط·آ§ط¸â€¹.");
      } else if (checkResult.supplierStatus === "reject") {
        setNotice("ط·آ£ط¸ئ’ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·آ±ط¸ظ¾ط·آ¶ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸ث†ط·ع¾ط¸â€¦ ط·ع¾ط·آ­ط·آ±ط¸ظ¹ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ² ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©.");
      } else if (checkResult.supplierStatus === "wait") {
        setNotice("ط·آ±ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·آ£ط¸â€  ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸â€¦ط·آ§ ط·آ²ط·آ§ط¸â€‍ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ§ط¸â€ ط·ع¾ط·آ¸ط·آ§ط·آ±. ط·آ¨ط¸â€ڑط¸ظ¹ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط¸ث†ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ²ط·آ§ط¸â€¹.");
      } else {
        setNotice("ط¸â€‍ط¸â€¦ ط·ع¾ط·آµط¸â€‍ ط·آ­ط·آ§ط¸â€‍ط·آ© ط¸â€¦ط¸ظ¾ط¸â€،ط¸ث†ط¸â€¦ط·آ© ط·آ£ط¸ث† ط¸â€¦ط·آ¤ط¸ئ’ط·آ¯ط·آ© ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯. ط·آ¨ط¸â€ڑط¸ظ¹ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط¸ث†ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ²ط·آ§ط¸â€¹. ط¸â€‍ط·آ§ ط·ع¾ط·آ¹ط·آ§ط¸ث†ط·آ¯ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ´ط·آ±ط·آ§ط·طŒ.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط¸ظ¾ط·آ­ط·آµ ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨.");
    } finally { setOrderCheckBusyId(null); }
  }

  async function manuallyCheckProcessingApiOrders() {
    if (!user || profile?.role !== "admin") { setError("ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·آ© ط¸â€‍ط¸â€‍ط¸â€¦ط·آ¯ط¸ظ¹ط·آ± ط¸ظ¾ط¸â€ڑط·آ·."); return; }
    const candidates = orders.filter(order =>
      order.status === "processing" && order.fulfillment === "api" &&
      !["reject", "rejected"].includes(String(order.supplierStatus || ""))
    );
    if (!candidates.length) { setNotice("ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ API ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط·ع¾ط·آ­ط·ع¾ط·آ§ط·آ¬ ط·آ¥ط¸â€‍ط¸â€° ط¸ظ¾ط·آ­ط·آµ."); return; }
    const offset = manualOrderCheckOffset % candidates.length;
    const selectedOrders = candidates.slice(offset, offset + 10);
    setManualOrderCheckBusy(true); setError(""); setNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/orders/reconcile", {
        method: "POST",
        headers: { Authorization: "Bearer " + idToken, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ orderIds: selectedOrders.map(order => order.id) })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result?.ok !== true) throw new Error(result?.error || "ط·ع¾ط·آ¹ط·آ°ط·آ± ط¸ظ¾ط·آ­ط·آµ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾.");
      setManualOrderCheckOffset(offset + selectedOrders.length >= candidates.length ? 0 : offset + selectedOrders.length);
      const rejected = Number(result.rejected || 0);
      const checked = Number(result.checked || 0);
      const skipped = Array.isArray(result.results) ? result.results.filter((item: any) => item.outcome === "skipped" || item.outcome === "not_found").length : 0;
      const uncertain = Array.isArray(result.results) ? result.results.filter((item: any) => item.outcome === "uncertain").length : 0;
      setNotice("ط·آ§ط¸ئ’ط·ع¾ط¸â€¦ط¸â€‍ ط·آ§ط¸â€‍ط¸ظ¾ط·آ­ط·آµ ط·آ§ط¸â€‍ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹: " + checked + " ط·آ·ط¸â€‍ط·آ¨. ط·آ­ط·آ§ط¸â€‍ط·آ§ط·ع¾ ط·آ±ط¸ظ¾ط·آ¶ ط¸â€¦ط·آ¤ط¸ئ’ط·آ¯ط·آ©: " + rejected +
        ". ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·ع¾ط¸â€¦ ط·ع¾ط·آ¬ط·آ§ط¸ث†ط·آ²ط¸â€،ط·آ§: " + skipped + ". ط¸â€ ط·ع¾ط·آ§ط·آ¦ط·آ¬ ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ¤ط¸ئ’ط·آ¯ط·آ©: " + uncertain +
        (candidates.length > selectedOrders.length ? "ط·â€؛ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط¸ظ¹ط·آ©ط·إ’ ط·آ§ط·آ¶ط·ط›ط·آ· ط·آ¨ط·آ¹ط·آ¯ 60 ط·آ«ط·آ§ط¸â€ ط¸ظ¹ط·آ© ط¸â€‍ط¸ظ¾ط·آ­ط·آµ ط·آ§ط¸â€‍ط·آ¯ط¸ظ¾ط·آ¹ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ§ط¸â€‍ط¸ظ¹ط·آ©." : "") +
        " ط¸â€‍ط·آ§ ط¸ظ¹ط·ع¾ط¸â€¦ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ´ط·آ±ط·آ§ط·طŒ ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط¸ظ¾ط·آ­ط·آµ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ°.");
    } finally { setManualOrderCheckBusy(false); }
  }

  async function changeStatus(o: Order, status: string) {
    if (o.status !== "processing") { setError("ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط¸â€‍ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·ع¾ط·آ¹ط·آ¯ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط¸ظ¾ط¸â€ڑط·آ·."); return; }
    if (!["completed", "rejected"].includes(status)) { setError("ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط·ع¾ط·ط›ط¸ظ¹ط¸ظ¹ط·آ± ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط·آ¥ط¸â€‍ط¸â€° ط¸â€¦ط¸ئ’ط·ع¾ط¸â€¦ط¸â€‍ ط·آ£ط¸ث† ط¸â€¦ط·آ±ط¸ظ¾ط¸ث†ط·آ¶ ط¸ظ¾ط¸â€ڑط·آ·."); return; }
    if (o.fulfillment === "api" && status === "rejected" && o.supplierStatus !== "reject" && o.supplierStatus !== "unknown") { setError("ط¸â€‍ط·آ§ ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط·ع¾ط·آ­ط·آ±ط¸ظ¹ط·آ± ط·آ§ط¸â€‍ط·آ­ط·آ¬ط·آ² ط·آ¥ط¸â€‍ط·آ§ ط·آ¨ط·آ¹ط·آ¯ ط·آ±ط¸ظ¾ط·آ¶ ط¸â€¦ط·آ¤ط¸ئ’ط·آ¯ ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·آ£ط¸ث† ط¸â€ ط·ع¾ط¸ظ¹ط·آ¬ط·آ© ط¸â€¦ط·آ¬ط¸â€،ط¸ث†ط¸â€‍ط·آ© ط¸ظ¹ط·آ±ط·آ§ط·آ¬ط·آ¹ط¸â€،ط·آ§ ط·آ§ط¸â€‍ط¸â€¦ط·آ¯ط¸ظ¹ط·آ± ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹ط·آ§ط¸â€¹."); return; }
    if (o.fulfillment === "api" && status === "completed" && o.supplierStatus !== "accept" && o.supplierStatus !== "unknown") { setError("ط¸â€‍ط·آ§ ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط·آ¥ط¸ئ’ط¸â€¦ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ¥ط¸â€‍ط·آ§ ط·آ¨ط·آ¹ط·آ¯ ط¸â€ڑط·آ¨ط¸ث†ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·آ£ط¸ث† ط¸â€ ط·ع¾ط¸ظ¹ط·آ¬ط·آ© ط¸â€¦ط·آ¬ط¸â€،ط¸ث†ط¸â€‍ط·آ© ط¸ظ¹ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ ط¸â€¦ط¸â€ ط¸â€،ط·آ§ ط·آ§ط¸â€‍ط¸â€¦ط·آ¯ط¸ظ¹ط·آ± ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹ط·آ§ط¸â€¹."); return; }
    if (status === "completed" && o.fulfillment !== "api" && !window.confirm("ط·ع¾ط·آ£ط¸ئ’ط¸ظ¹ط·آ¯ ط·آ¥ط·ع¾ط¸â€¦ط·آ§ط¸â€¦ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ¨ط·آ¹ط·آ¯ ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ© ط¸ظ¾ط·آ¹ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹ط·ع؛ ط·آ¹ط¸â€ ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط·آ£ط¸ئ’ط¸ظ¹ط·آ¯ ط·آ³ط¸ظ¹ط¸عˆط·آ®ط·آµط¸â€¦ ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ² ط¸â€¦ط¸â€  ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍.")) return;
    if (status === "rejected" && o.fulfillment === "api" && o.supplierStatus === "unknown" &&
        !window.confirm("ط¸â€ ط·ع¾ط¸ظ¹ط·آ¬ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ¹ط·آ±ط¸ث†ط¸ظ¾ط·آ©. ط¸â€،ط¸â€‍ ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑط·ع¾ ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹ط·آ§ط¸â€¹ ط¸â€¦ط¸â€  ط¸â€‍ط¸ث†ط·آ­ط·آ© AlayhamCell ط¸ث†ط·ع¾ط·آ£ط¸ئ’ط·آ¯ط·ع¾ ط·آ£ط¸â€  ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط¸ظ¾ط·آ´ط¸â€‍ط·ع¾ط·ع؛ ط·آ¹ط¸â€ ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط·آ£ط¸ئ’ط¸ظ¹ط·آ¯ ط·آ³ط¸ظ¹ط¸عˆط·آ­ط·آ±ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ² ط¸â€‍ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍.")) return;
    if (status === "completed" && o.fulfillment === "api" && !window.confirm(o.supplierStatus === "unknown"
      ? "ط¸â€ ط·ع¾ط¸ظ¹ط·آ¬ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ¹ط·آ±ط¸ث†ط¸ظ¾ط·آ©. ط¸â€،ط¸â€‍ ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑط·ع¾ ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹ط·آ§ط¸â€¹ ط¸â€¦ط¸â€  ط¸â€‍ط¸ث†ط·آ­ط·آ© AlayhamCell ط¸ث†ط·ع¾ط·آ£ط¸ئ’ط·آ¯ط·ع¾ ط·آ£ط¸â€  ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€  ط·ع¾ط¸â€¦ ط¸ظ¾ط·آ¹ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹ط·ع؛ ط·آ³ط¸ظ¹ط¸عˆط·آ®ط·آµط¸â€¦ ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ² ط·آ¹ط¸â€ ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط·آ£ط¸ئ’ط¸ظ¹ط·آ¯."
      : "ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·آ£ط¸ئ’ط·آ¯ ط·آ¥ط·ع¾ط¸â€¦ط·آ§ط¸â€¦ ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€ . ط¸â€،ط¸â€‍ ط·ع¾ط·آ±ط¸ظ¹ط·آ¯ ط·ع¾ط·آ«ط·آ¨ط¸ظ¹ط·ع¾ ط·آ¥ط¸ئ’ط¸â€¦ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·ع؛ ط·آ³ط¸ظ¹ط¸عˆط·آ®ط·آµط¸â€¦ ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ² ط·آ¹ط¸â€ ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط·آ£ط¸ئ’ط¸ظ¹ط·آ¯.")) return;
    // Match the server's SHA-256 lock key so an accepted supplier order releases
    // its one-order lock atomically with the terminal order status.
    let supplierLockId = "";
    if (o.fulfillment === "api" && ["completed", "rejected"].includes(status)) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(o.userId) + ":" + String(o.serviceId)));
      supplierLockId = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    }
    setBusy(true); setError(""); setNotice("");
    try {
      await runTransaction(db, async tx => {
        const orderRef = doc(db, "orders", o.id);
        const orderSnap = await tx.get(orderRef);
        if (!orderSnap.exists()) throw new Error("ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط¸ث†ط·آ¬ط¸ث†ط·آ¯.");
        const order = orderSnap.data();
        if (order.status !== "processing") throw new Error("ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط¸â€‍ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·ع¾ط·آ¹ط·آ¯ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط¸ظ¾ط¸â€ڑط·آ·ط·إ’ ط¸ث†ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط¸ئ’ط·ع¾ط¸â€¦ط¸â€‍ط·آ© ط·آ£ط¸ث† ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط¸ظ¾ط¸ث†ط·آ¶ط·آ© ط¸â€ ط¸â€،ط·آ§ط·آ¦ط¸ظ¹ط·آ§ط¸â€¹.");
        if (!["completed", "rejected"].includes(status)) throw new Error("ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط·ع¾ط·ط›ط¸ظ¹ط¸ظ¹ط·آ± ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط·آ¥ط¸â€‍ط¸â€° ط¸â€¦ط¸ئ’ط·ع¾ط¸â€¦ط¸â€‍ ط·آ£ط¸ث† ط¸â€¦ط·آ±ط¸ظ¾ط¸ث†ط·آ¶ ط¸ظ¾ط¸â€ڑط·آ·.");
        const walletRef = doc(db, "wallets", order.userId);
        const walletSnap = (status === "completed" || status === "rejected") ? await tx.get(walletRef) : null;
        const statsRef = doc(db, "publicStats", "daily");
        const statsSnap = status === "completed" ? await tx.get(statsRef) : null;
        const supplierLockRef = supplierLockId ? doc(db, "supplierOrderLocks", supplierLockId) : null;
        const supplierLockSnap = supplierLockRef ? await tx.get(supplierLockRef) : null;
        if (status === "completed" || status === "rejected") {
          const wallet = walletSnap?.exists() ? walletSnap.data() : {};
          const manualUnknownDecision = order.fulfillment === "api" && order.supplierStatus === "unknown";
          const settlement = planOrderSettlement(order as any, wallet as any, status as "completed" | "rejected");
          if (settlement.walletPatch) {
            tx.update(walletRef, { ...settlement.walletPatch, updatedAt: serverTimestamp() });
          }
          if (settlement.createLedger) {
            const ledgerRef = doc(collection(db, "walletTransactions"));
            const balanceBefore = Number(wallet.balances?.[order.currency] || 0);
            const balanceAfter = Number(settlement.walletPatch?.balances?.[order.currency] ?? balanceBefore);
            const debtBefore = Number(wallet.debts?.[order.currency] || 0);
            const debtAfter = Number(settlement.walletPatch?.debts?.[order.currency] ?? debtBefore);
            tx.set(ledgerRef, {
              userId: order.userId, type: "purchase", amount: -settlement.capturedAmount, currency: order.currency,
              description: "ط·آ®ط·آµط¸â€¦ ط¸â€¦ط¸â€ڑط·آ§ط·آ¨ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ®ط·آ¯ط¸â€¦ط·آ©", serviceName: order.serviceName, displayId: order.displayId,
              balanceBefore, balanceAfter, debtBefore, debtAfter,
              relatedOrderId: o.id, createdAt: serverTimestamp(), createdBy: user!.uid
            });
            const previousStats = statsSnap?.exists() ? statsSnap.data() : {};
            const sameDay = previousStats.dateKey === istanbulDayKey();
            tx.set(statsRef, {
              dateKey: istanbulDayKey(),
              deposits: sameDay ? Number(previousStats.deposits || 0) : 0,
              shipments: (sameDay ? Number(previousStats.shipments || 0) : 0) + 1
            });
          }
          tx.update(orderRef, {
            status,
            reservationStatus: settlement.reservationStatus,
            reviewedAt: serverTimestamp(),
            reviewedBy: user!.uid,
            ...(manualUnknownDecision ? { supplierManualDecision: status, supplierManualReviewedBy: user!.uid } : {})
          });
        } else {
          tx.update(orderRef, { status, reviewedAt: serverTimestamp(), reviewedBy: user!.uid });
        }
        if (supplierLockRef && supplierLockSnap?.exists() &&
            String(supplierLockSnap.data().activeOrderId || "") === o.id) {
          tx.delete(supplierLockRef);
        }
        const notificationRef = doc(collection(db, "users", order.userId, "notifications"));
        tx.set(notificationRef, { title: "ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ« ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©", message: "ط·آ·ط¸â€‍ط·آ¨ " + order.serviceName + " (" + o.id + ") ط·آ£ط·آµط·آ¨ط·آ­: " + (statusName[status] || status) + (status === "rejected" ? " ط¸ث†ط·ع¾ط¸â€¦ ط·ع¾ط·آ­ط·آ±ط¸ظ¹ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ²." : ""), kind: "order_" + status, read: false, createdAt: serverTimestamp(), createdBy: user!.uid });
      });
      try {
        await sendNotificationEvent(user!, "order-status", { orderId: o.id });
      } catch (notificationError) {
        console.warn("ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آµط¸ظ¾ط·آ­:", notificationError);
      }
      setNotice(status === "completed" ? "ط·ع¾ط¸â€¦ ط·آ¥ط¸ئ’ط¸â€¦ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸ث†ط·ع¾ط·آ«ط·آ¨ط¸ظ¹ط·ع¾ ط·آ§ط¸â€‍ط·آ®ط·آµط¸â€¦ ط·آ¯ط¸ث†ط¸â€  ط·ع¾ط¸ئ’ط·آ±ط·آ§ط·آ±." : status === "rejected" ? "ط·ع¾ط¸â€¦ ط·آ±ط¸ظ¾ط·آ¶ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸ث†ط·آ¥ط·آ¹ط·آ§ط·آ¯ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ² ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ§ط·آ­." : "ط·ع¾ط¸â€¦ ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ« ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸ث†ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ± ط¸â€‍ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍.");
    } catch (e) { setError(e instanceof Error ? e.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ« ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨"); }
    finally { setBusy(false); }
  }

    const isAdminStorefront = isAdminStorefrontMode;
    const isAdminDashboard = profile?.role === "admin" && !isAdminStorefront;
    const legalPath = window.location.pathname.endsWith("/") && window.location.pathname !== "/" ? window.location.pathname.slice(0, -1) : window.location.pathname;
    if (legalPath === "/privacy-policy") return <LegalPage kind="privacy" />;
    if (legalPath === "/terms") return <LegalPage kind="terms" />;
    if (legalPath === "/faq") return <FaqPage />;
    if (!authReady || (user && !profile)) return <main className="shell"><p>ط·آ¬ط·آ§ط·آ±ط¸ع† ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط¸â€ ط·آµط·آ©...</p></main>;
  return <main className={"shell " + (desktopLayout ? "layout-desktop" : "layout-mobile")}>
    <header><div className="mark">I</div><div className="brand-copy"><h1 className="store-brand-title">ط¸â€¦ط·ع¾ط·آ¬ط·آ± ط·آ§ط·آ¨ط¸â€  ط·آ§ط¸â€‍ط·آ¹ط·آ±ط·آ¨ ط·آ³ط·ع¾ط¸ث†ط·آ± | ط¤آ°bnalarabStore</h1></div>{user && isAdminStorefront && <button type="button" className="secondary small admin-store-return" onClick={() => {setAdminTab("alayhamcellCatalog");setCustomerPage("home");setActiveCategory("");setSelected("");setOrderModalOpen(false);setMenuOpen(false);}}>أ¢â€ آ© ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ©</button>}{user && <button type="button" className="notification-trigger" onClick={() => setNotificationOpen(v => !v)} aria-label="ط·آ§ط¸â€‍ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾">ظ‹ع؛â€‌â€‌{(notifications.filter(n => !n.read).length + (isAdminDashboard ? adminInbox.filter(n => !n.read).length : 0)) > 0 && <i>{notifications.filter(n => !n.read).length + (isAdminDashboard ? adminInbox.filter(n => !n.read).length : 0)}</i>}</button>}{user && <button type="button" className="menu-trigger" onClick={() => setMenuOpen(v => !v)} aria-label="ط¸ظ¾ط·ع¾ط·آ­ ط·آ§ط¸â€‍ط¸â€ڑط·آ§ط·آ¦ط¸â€¦ط·آ©">أ¢ع©آ°</button>}<button type="button" className="theme-toggle" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label="ط·ع¾ط·آ¨ط·آ¯ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·آ¸ط¸â€،ط·آ±">{theme === "dark" ? "أ¢ع©â‚¬أ¯آ¸عˆ" : "ظ‹ع؛إ’â„¢"}</button></header>
    <section className="daily-counter-strip" aria-label="ط·آ¥ط·آ­ط·آµط·آ§ط·آ¦ط¸ظ¹ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸ظ¹ط¸ث†ط¸â€¦"><div className="daily-counter-heading"><span>ط·آ¥ط¸â€ ط·آ¬ط·آ§ط·آ²ط·آ§ط·ع¾ط¸â€ ط·آ§ ط·آ§ط¸â€‍ط¸ظ¹ط¸ث†ط¸â€¦</span><small>ط·ع¾ط·ع¾ط·آ¬ط·آ¯ط·آ¯ ط¸ظ¹ط¸ث†ط¸â€¦ط¸ظ¹ط·آ§ط¸â€¹ ط·آ¹ط¸â€ ط·آ¯ ط¸â€¦ط¸â€ ط·ع¾ط·آµط¸ظ¾ ط·آ§ط¸â€‍ط¸â€‍ط¸ظ¹ط¸â€‍ ط·آ¨ط·ع¾ط¸ث†ط¸â€ڑط¸ظ¹ط·ع¾ ط·آ¥ط·آ³ط·آ·ط¸â€ ط·آ¨ط¸ث†ط¸â€‍</small></div><div className="daily-counter-grid"><article className="daily-counter-card"><span className="daily-counter-icon">أ¢â€ â€”</span><div><strong>{dailyCounters.dateKey === istanbulToday ? dailyCounters.deposits.toLocaleString("ar") : "ط¸آ "}</strong><small>ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸â€¦ط·آ¹ط·ع¾ط¸â€¦ط·آ¯ط·آ©</small></div></article><article className="daily-counter-card"><span className="daily-counter-icon">أ¢إ“â€œ</span><div><strong>{dailyCounters.dateKey === istanbulToday ? dailyCounters.shipments.toLocaleString("ar") : "ط¸آ "}</strong><small>ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط·آ´ط·آ­ط¸â€  ط¸â€¦ط¸ئ’ط·ع¾ط¸â€¦ط¸â€‍ط·آ©</small></div></article></div></section>
    <div className="shipping-marquee" role="region" aria-label="ط·آ¥ط·آ¹ط¸â€‍ط·آ§ط¸â€  ط·آ§ط¸â€‍ط·ع¾ط¸ث†ط·آ§ط·آµط¸â€‍ ط¸ث†ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨"><div className="shipping-marquee-track"><span>ط¸ث†ط¸ئ’ط¸ظ¹ط¸â€‍ ط·آ´ط·آ­ط¸â€  IBN-ALARAB ط¢آ· ط·آ´ط·آ­ط¸â€  105854105 ط¢آ· ط¸â€‍ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸ث†ط·آ§ط¸â€‍ط·آ§ط·آ³ط·ع¾ط·آ¹ط¸â€‍ط·آ§ط¸â€¦ ط¸ث†ط·آ§ط·ع¾ط·آ³ <a href="https://wa.me/905366303897" target="_blank" rel="noreferrer">+905366303897</a></span><span aria-hidden="true">ط¸ث†ط¸ئ’ط¸ظ¹ط¸â€‍ ط·آ´ط·آ­ط¸â€  IBN-ALARAB ط¢آ· ط·آ´ط·آ­ط¸â€  105854105 ط¢آ· ط¸â€‍ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸ث†ط·آ§ط¸â€‍ط·آ§ط·آ³ط·ع¾ط·آ¹ط¸â€‍ط·آ§ط¸â€¦ ط¸ث†ط·آ§ط·ع¾ط·آ³ <a href="https://wa.me/905366303897" tabIndex={-1} aria-hidden="true">+905366303897</a></span></div></div>
    {notificationOpen && user && <section className="notification-panel"><div className="notification-panel-head"><b>ط·آ§ط¸â€‍ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط¸ث†ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط·آ¦ط¸â€‍ ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ط·آ©</b><button type="button" className="secondary small" onClick={() => setNotificationOpen(false)}>ط·آ¥ط·ط›ط¸â€‍ط·آ§ط¸â€ڑ</button></div><div className="push-enable-row"><button type="button" className="secondary small" disabled={busy} onClick={enablePushNotifications}>{busy ? "ط·آ¬ط·آ§ط·آ±ط¸ع† ط·آ§ط¸â€‍ط·ع¾ط¸ظ¾ط·آ¹ط¸ظ¹ط¸â€‍..." : "ط·ع¾ط¸ظ¾ط·آ¹ط¸ظ¹ط¸â€‍ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€،ط·آ§ط·ع¾ط¸ظ¾ ظ‹ع؛â€‌â€‌"}</button>{pushStatus && <p className="muted push-status">{pushStatus}</p>}</div>{announcements.map(a => <article className="announcement-item" key={a.id}><b>{a.title}</b><p>{a.message}</p><small>ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط¸â€¦ط¸â€  ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸â€ ط·آµط·آ©</small></article>)}{notifications.map(n => <article className={n.read ? "notification-item read" : "notification-item unread"} key={n.id} onClick={() => markNotificationRead(n)}><b>{n.title}</b><p>{n.message}</p><small>{n.read ? "ط·ع¾ط¸â€¦ط·ع¾ ط·آ§ط¸â€‍ط¸â€ڑط·آ±ط·آ§ط·طŒط·آ©" : "ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯ ط¢آ· ط·آ§ط·آ¶ط·ط›ط·آ· ط¸â€‍ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ¯ط¸â€، ط¸ئ’ط¸â€¦ط¸â€ڑط·آ±ط¸ث†ط·طŒ"}</small></article>)}{isAdminDashboard && adminInbox.map(n => <article className="notification-item unread" key={n.id}><b>{n.title}</b><p>{n.message}</p><small>ط·ع¾ط¸â€ ط·آ¨ط¸ظ¹ط¸â€، ط¸ث†ط·آ§ط·آ±ط·آ¯ ط¸â€‍ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ©</small></article>)}{!announcements.length && !notifications.length && !adminInbox.length && <p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ¥ط·آ´ط·آ¹ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹.</p>}</section>}
    {menuOpen && <><button className="menu-backdrop" aria-label="ط·آ¥ط·ط›ط¸â€‍ط·آ§ط¸â€ڑ ط·آ§ط¸â€‍ط¸â€ڑط·آ§ط·آ¦ط¸â€¦ط·آ©" onClick={() => setMenuOpen(false)} /><aside className="side-menu"><div className="side-menu-head"><div className="mark">I</div><div><b>{profile?.displayName || user?.email}</b><p className="side-menu-greeting">ط¸â€¦ط·آ±ط·آ­ط·آ¨ط·آ§ ط·آ¨ط¸ئ’ ط¸ظ¹ط·آ§ {[profile?.customerName, profile?.surname].map(value => String(value || "").trim()).filter(Boolean).join(" ") || profile?.displayName || user?.email?.split("@")[0] || "ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍ط¸â€ ط·آ§"} ط¸ظ¾ط¸ظ¹ ط¸â€¦ط·ع¾ط·آ¬ط·آ± ط·آ§ط·آ¨ط¸â€  ط·آ§ط¸â€‍ط·آ¹ط·آ±ط·آ¨ ط·آ³ط·ع¾ط¸ث†ط·آ± | ط¤آ°bnalarabStore</p></div><button className="menu-close" onClick={() => setMenuOpen(false)}>ط£â€”</button></div>{["admin", "Admin"].includes(String(profile?.role || "")) && !isAdminStorefront ? <>
        <button type="button" className="side-menu-item admin-home-menu-item" onClick={() => {setAdminTab("alayhamcellCatalog");setMenuOpen(false);}}><span>ط·آ§ط¸â€‍ط·آµط¸ظ¾ط·آ­ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آ¦ط¸ظ¹ط·آ³ط¸ظ¹ط·آ©</span><b>أ¢إ’â€ڑ</b></button>
        {([{id:"orders",label:"ط¸â€‍ط¸ث†ط·آ­ط·آ© ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾",icon:"ظ‹ع؛â€؛â€™"},{id:"deposits",label:"ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹",icon:"أ¯آ¼â€¹"},{id:"users",label:"ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط¸ظ¹ط¸â€ ",icon:"أ¢â„¢â„¢"},{id:"wallets",label:"ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ظ¾ط·آ¸",icon:"أ¢â€“آ£"},{id:"exchange",label:"ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آµط·آ±ط¸ظ¾ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط·آ§ط·ع¾",icon:"أ¢â€،â€‍"},{id:"walletRates",label:"ط·آ³ط·آ¹ط·آ± ط·آµط·آ±ط¸ظ¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ظ¾ط·آ¸",icon:"أ¢â€،â€‍"},{id:"alayhamcellCatalog",label:"ط¸ئ’ط·ع¾ط·آ§ط¸â€‍ط¸ث†ط·آ¬ AlayhamCell",icon:"أ¢â€“آ¤"},{id:"categories",label:"ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ§ط¸â€‍ط·آ£ط¸â€ڑط·آ³ط·آ§ط¸â€¦",icon:"أ¢â€“آ¦"},{id:"announcements",label:"ط·آ±ط·آ³ط·آ§ط·آ¦ط¸â€‍ ط¸â€¦ط·آ¨ط·آ§ط·آ´ط·آ±ط·آ©",icon:"أ¢إ“â€°"}] as const).map(item => <button key={item.id} className={adminTab===item.id?"side-menu-item active":"side-menu-item"} onClick={() => {setAdminTab(item.id);setMenuOpen(false);}}><span>{item.label}</span><b>{item.icon}</b></button>)}
        <button className={adminTab==="store"?"side-menu-item active":"side-menu-item"} onClick={() => {setAdminTab("store");setCustomerPage("home");setActiveCategory("");setSelected("");setMenuOpen(false);}}><span>ط·آ¯ط·آ®ط¸ث†ط¸â€‍ ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ¬ط·آ±</span><b>ظ‹ع؛عˆع¾</b></button>
      </> : <>
        {([{id:"home",label:"ط·آ§ط¸â€‍ط·آ±ط·آ¦ط¸ظ¹ط·آ³ط¸ظ¹ط·آ©",icon:"أ¢إ’â€ڑ"},{id:"favorites",label:"ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ط¸ظ¹ ط·آ§ط¸â€‍ط¸â€¦ط¸ظ¾ط·آ¶ط¸â€‍ط·آ©",icon:"أ¢â„¢آ¥"},{id:"deposit",label:"ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ±ط·آµط¸ظ¹ط·آ¯",icon:"أ¯آ¼â€¹"},{id:"orders",label:"ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ط¸ظ¹",icon:"ظ‹ع؛â€؛â€™"},{id:"wallet",label:"ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·ع¾ط¸ظ¹",icon:"أ¢â€“آ£"},{id:"account",label:"ط·آ­ط·آ³ط·آ§ط·آ¨ط¸ظ¹",icon:"أ¢â„¢â„¢"},{id:"about",label:"ط¸â€¦ط¸â€  ط¸â€ ط·آ­ط¸â€ ",icon:"أ¢â€œع©"}] as const).map(item => <button key={item.id} className={customerPage===item.id?"side-menu-item active":"side-menu-item"} onClick={() => {setCustomerPage(item.id);if (item.id === "home") {setActiveCategory("");setSelectedSearchApp("");setOrderModalOpen(false);}setMenuOpen(false);setSelected("");}}><span>{item.label}</span><b>{item.icon}</b></button>)}
        <a className="side-menu-item side-menu-link" href="/terms" onClick={() => setMenuOpen(false)}><span>ط·آ´ط·آ±ط¸ث†ط·آ· ط·آ§ط¸â€‍ط·آ§ط·آ³ط·ع¾ط·آ®ط·آ¯ط·آ§ط¸â€¦</span><b>أ¢â€“آ¤</b></a><a className="side-menu-item side-menu-link" href="/privacy-policy" onClick={() => setMenuOpen(false)}><span>ط·آ³ط¸ظ¹ط·آ§ط·آ³ط·آ© ط·آ§ط¸â€‍ط·آ®ط·آµط¸ث†ط·آµط¸ظ¹ط·آ©</span><b>أ¢â„¢آ§</b></a><a className="side-menu-item side-menu-link whatsapp-menu-link" href="https://chat.whatsapp.com/Jr9RDhKEsVc1cszYWFYPBd?s=cl&p=a&iam=2" target="_blank" rel="noopener noreferrer" onClick={() => setMenuOpen(false)}><span>ط¸â€ڑط¸â€ ط·آ§ط·آ© ط·آ§ط·آ¨ط¸â€  ط·آ§ط¸â€‍ط·آ¹ط·آ±ط·آ¨ ط·آ³ط·ع¾ط¸ث†ط·آ± ط¸â€‍ط¸â€‍ط·آ§ط·آ³ط·ع¾ط·آ¹ط¸â€‍ط·آ§ط¸â€¦ط·آ§ط·ع¾</span><b>أ¢â€”â€°</b></a><a className="side-menu-item side-menu-link whatsapp-menu-link" href="https://wa.me/905366303897" target="_blank" rel="noreferrer"><span>ط·ع¾ط¸ث†ط·آ§ط·آµط¸â€‍ ط¸â€¦ط·آ¹ ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ¹ط·آ¨ط·آ± ط¸ث†ط·آ§ط·ع¾ط·آ³ط·آ§ط·آ¨</span><b>أ¢ع©عˆ</b></a>
      </>}<div className="side-menu-bottom"><button type="button" className="secondary layout-mode-toggle" aria-pressed={desktopLayout} onClick={() => { setDesktopLayout(value => !value); setMenuOpen(false); }}><span>{desktopLayout ? "ط·آ¹ط·آ±ط·آ¶ ط·آ§ط¸â€‍ط¸â€،ط·آ§ط·ع¾ط¸ظ¾" : "ط·آ¹ط·آ±ط·آ¶ ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط·آ¨ط¸ظ¹ط¸ث†ط·ع¾ط·آ±"}</span><b>{desktopLayout ? "أ¢â€“آ¯" : "أ¢â€“آ­"}</b></button><button className="secondary" onClick={() => setTheme(theme==="dark"?"light":"dark")}>{theme==="dark"?"أ¢ع©â‚¬أ¯آ¸عˆ ط·آ§ط¸â€‍ط¸ث†ط·آ¶ط·آ¹ ط·آ§ط¸â€‍ط¸ظ¾ط·آ§ط·ع¾ط·آ­":"ظ‹ع؛إ’â„¢ ط·آ§ط¸â€‍ط¸ث†ط·آ¶ط·آ¹ ط·آ§ط¸â€‍ط·آ¯ط·آ§ط¸ئ’ط¸â€ "}</button><button className="secondary" onClick={() => void signOutWithPushCleanup()}>ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ®ط·آ±ط¸ث†ط·آ¬</button></div></aside></>}
    {!user ? <section className="panel">
      <span className="eyebrow">ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨</span><h2>{mode === "register" ? "ط·آ¥ط¸â€ ط·آ´ط·آ§ط·طŒ ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯" : "ط·ع¾ط·آ³ط·آ¬ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍"}</h2>
      <p className="muted">ط·آ£ط¸â€ ط·آ´ط·آ¦ ط·آ­ط·آ³ط·آ§ط·آ¨ط¸ئ’ ط¸â€‍ط¸â€‍ط¸ث†ط·آµط¸ث†ط¸â€‍ ط·آ¥ط¸â€‍ط¸â€° ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط¸â€ ط·آµط·آ©.</p>
      {error && <p className="error auth-error-banner" role="alert" aria-live="polite">{error}</p>}
      <form onSubmit={submitAuth}>
        <label>ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹<input type="email" value={email} onChange={e => setEmail(e.target.value)} required /></label>
        <label>ط¸ئ’ط¸â€‍ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط¸ث†ط·آ±<input type="password" minLength={6} value={password} onChange={e => setPassword(e.target.value)} required /></label>
        <button disabled={busy}>{busy ? "ط¸ظ¹ط·آ±ط·آ¬ط¸â€° ط·آ§ط¸â€‍ط·آ§ط¸â€ ط·ع¾ط·آ¸ط·آ§ط·آ±..." : mode === "register" ? "ط·آ¥ط¸â€ ط·آ´ط·آ§ط·طŒ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨" : "ط·آ¯ط·آ®ط¸ث†ط¸â€‍"}</button>
      </form>
      <div className="auth-divider"><span>ط·آ£ط¸ث†</span></div>
      <button type="button" className="secondary google-auth-button" disabled={busy} onClick={() => void signInWithGoogle()}>
        {busy ? "ط¸ظ¹ط·آ±ط·آ¬ط¸â€° ط·آ§ط¸â€‍ط·آ§ط¸â€ ط·ع¾ط·آ¸ط·آ§ط·آ±..." : "ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ§ط·آ¨ط·آ¹ط·آ© ط·آ¨ط·آ§ط·آ³ط·ع¾ط·آ®ط·آ¯ط·آ§ط¸â€¦ Google"}
      </button>
      <button type="button" className="link" disabled={busy} onClick={() => {setMode(mode === "register" ? "login" : "register");setError("");}}>{mode === "register" ? "ط¸â€‍ط·آ¯ط¸ظ¹ط¸ئ’ ط·آ­ط·آ³ط·آ§ط·آ¨ط·ع؛ ط·آ³ط·آ¬ط¸â€کط¸â€‍ ط·آ§ط¸â€‍ط·آ¯ط·آ®ط¸ث†ط¸â€‍" : "ط¸â€‍ط¸ظ¹ط·آ³ ط¸â€‍ط·آ¯ط¸ظ¹ط¸ئ’ ط·آ­ط·آ³ط·آ§ط·آ¨ط·ع؛ ط·آ£ط¸â€ ط·آ´ط·آ¦ ط·آ­ط·آ³ط·آ§ط·آ¨ط·آ§ط¸â€¹"}</button>
    </section> : <section className="panel dashboard">
      <div className="dash-head"><div className="store-welcome-copy"><h2 className="store-welcome-title">ط·آ§ط¸â€‍ط·آ£ط¸â€ڑط·آ³ط·آ§ط¸â€¦ ط¸ث†ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾</h2></div></div>
      {profile?.role === "customer" && customerPage === "home" && storeGreeting && <section className="page-card store-greeting" role="status" aria-live="polite"><p>{storeGreeting}</p></section>}
      {customerPage !== "wallet" && customerPage !== "account" && !(isAdminDashboard && adminTab === "wallets") && <section className="global-search-panel" aria-label="ط·آ§ط¸â€‍ط·آ¨ط·آ­ط·آ« ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦">
        <label htmlFor="global-site-search">ط·آ§ط¸â€‍ط·آ¨ط·آ­ط·آ« ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ ط¸ظ¾ط¸ظ¹ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط¸â€ڑط·آ¹</label>
        <input id="global-site-search" type="search" value={globalSearch} onChange={e => setGlobalSearch(e.target.value)} placeholder={isAdminDashboard ? "ط·آ§ط·آ¨ط·آ­ط·آ« ط·آ¹ط¸â€  ط·آ®ط·آ¯ط¸â€¦ط·آ© ط·آ£ط¸ث† ط·آ·ط¸â€‍ط·آ¨ ط·آ£ط¸ث† ط·آ­ط·آ³ط·آ§ط·آ¨..." : "ط·آ§ط¸ئ’ط·ع¾ط·آ¨ ط·آ§ط·آ³ط¸â€¦ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ ط¸â€‍ط·آ¹ط·آ±ط·آ¶ ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€  ط·آ§ط¸â€‍ط·آ®ط·آ§ط·آµط·آ© ط·آ¨ط¸â€،..."} />
        {globalSearch.trim() && !(isAdminDashboard && adminTab === "alayhamcellCatalog") && <div className="global-search-results">
          {isAdminDashboard ? <>
            <p className="muted">ط¸â€ ط·ع¾ط·آ§ط·آ¦ط·آ¬ ط·آ§ط¸â€‍ط·آ¨ط·آ­ط·آ«: {globalSearchResults.length}</p>
            {globalSearchResults.length ? globalSearchResults.map((item, index) => <div className="global-search-result" key={item.kind + item.id + index}>
              <div><span className="global-search-kind">{item.kind}</span><b>{item.title}</b><p className="muted">{item.detail}</p>
                {item.kind === "ط·آ®ط·آ¯ط¸â€¦ط·آ© / ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ" && (() => { const service = services.find(s => s.id === item.id); return service ? <div className="service-actions search-service-actions"><button type="button" className="secondary small" onClick={() => { setAdminTab("store"); setCustomerPage("home"); setActiveCategory(getMainServiceCategory(service)); setSelected(""); setGlobalSearch(""); }}>ط¸ظ¾ط·ع¾ط·آ­ ط¸ظ¾ط¸ظ¹ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ¬ط·آ±</button></div> : null; })()}
              </div>
            </div>) : <p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط¸â€ ط·ع¾ط·آ§ط·آ¦ط·آ¬ ط¸â€¦ط·آ·ط·آ§ط·آ¨ط¸â€ڑط·آ© ط·آ¶ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·آ© ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨ط¸ئ’.</p>}
            {globalSearchResults.length === 60 && <p className="muted">ط·ع¾ط¸â€¦ ط·آ¹ط·آ±ط·آ¶ ط·آ£ط¸ث†ط¸â€‍ 60 ط¸â€ ط·ع¾ط¸ظ¹ط·آ¬ط·آ© ط¸ظ¾ط¸â€ڑط·آ·. ط·آ£ط·آ¶ط¸ظ¾ ط·ع¾ط¸ظ¾ط·آ§ط·آµط¸ظ¹ط¸â€‍ ط·آ£ط¸ئ’ط·آ«ط·آ± ط¸â€‍ط·ع¾ط·آ¶ط¸ظ¹ط¸ظ¹ط¸â€ڑ ط·آ§ط¸â€‍ط·آ¨ط·آ­ط·آ«.</p>}
          </> : <>
            <p className="muted">ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ·ط·آ§ط·آ¨ط¸â€ڑط·آ©: {customerSearchAppGroups.filter(group => group.appName.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")) || group.services.some(service => service.name.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")))).length}</p>
            {customerSearchAppGroups.filter(group => group.appName.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")) || group.services.some(service => service.name.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")))).length ? customerSearchAppGroups.filter(group => group.appName.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")) || group.services.some(service => service.name.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")))).slice(0, 40).map(group => <button type="button" className="global-search-result" key={group.appName} onClick={() => { setCustomerPage("home"); setActiveCategory("__search_app__"); setSelectedSearchApp(group.appName); setGlobalSearch(""); setSelected(""); setQuantity("1"); setOrderModalOpen(false); }}>
              <span className="global-search-kind">ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ</span><b>{group.appName}</b><p className="muted">{group.services.length} ط·آ®ط·آ¯ط¸â€¦ط·آ© ط·آ´ط·آ­ط¸â€  ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·آ© ط¢آ· ط·آ§ط·آ¶ط·ط›ط·آ· ط¸â€‍ط·آ¹ط·آ±ط·آ¶ ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ</p>
            </button>) : <p className="muted">ط¸â€¦ط·آ§ ط¸â€‍ط¸â€ڑط¸ظ¹ط¸â€ ط·آ§ ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ ط·آ¨ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ§ط·آ³ط¸â€¦ ط·آ¶ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ¹ط·آ±ط¸ث†ط·آ¶ط·آ©.</p>}
          </>}
        </div>}
      </section>}
      {error && <p className="error">{error}</p>}{notice && <p className="notice">{notice}</p>}
      {profile?.role === "admin" && adminTab === "alayhamcellCatalog" ? <ApprovedAlayhamCatalog user={user} globalSearch={globalSearch} /> : profile?.role === "admin" && adminTab === "categories" ? <StoreCategoryManagement user={user} /> : profile?.role === "admin" && adminTab === "exchange" ? <>
         <h3>ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آµط·آ±ط¸ظ¾ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط·آ§ط·ع¾</h3>
         <section className="page-card"><p className="muted">ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط¸â€ڑط¸ظ¹ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط·آ§ط·ع¾ ط¸â€¦ط¸â€ڑط·آ§ط·آ¨ط¸â€‍ ط·آ¯ط¸ث†ط¸â€‍ط·آ§ط·آ± ط·آ£ط¸â€¦ط·آ±ط¸ظ¹ط¸ئ’ط¸ظ¹ ط¸ث†ط·آ§ط·آ­ط·آ¯. ط¸â€¦ط·آ«ط·آ§ط¸â€‍ ط·ع¾ط¸ث†ط·آ¶ط¸ظ¹ط·آ­ط¸ظ¹ ط¸ظ¾ط¸â€ڑط·آ·ط·â€؛ ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ±ط¸ئ’ ط·آ§ط¸â€‍ط¸ظ¾ط·آ¹ط¸â€‍ط¸ظ¹ط·آ© ط¸â€ڑط·آ¨ط¸â€‍ ط·ع¾ط¸ظ¾ط·آ¹ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸ث†ط¸ظ¹ط¸â€‍ط·آ§ط·ع¾.</p>
           <form onSubmit={saveExchangeRates}>
             <label>ط¸ئ’ط¸â€‍ 1 ط·آ¯ط¸ث†ط¸â€‍ط·آ§ط·آ± ط·آ£ط¸â€¦ط·آ±ط¸ظ¹ط¸ئ’ط¸ظ¹ ط¸ظ¹ط·آ³ط·آ§ط¸ث†ط¸ظ¹ ط¸ئ’ط¸â€¦ ط¸â€‍ط¸ظ¹ط·آ±ط·آ© ط·ع¾ط·آ±ط¸ئ’ط¸ظ¹ط·آ©ط·ع؛<input type="number" min="0.000001" max="100000000" step="0.000001" value={rateTry} onChange={e=>setRateTry(e.target.value)} required /></label>
             <label>ط¸ئ’ط¸â€‍ 1 ط·آ¯ط¸ث†ط¸â€‍ط·آ§ط·آ± ط·آ£ط¸â€¦ط·آ±ط¸ظ¹ط¸ئ’ط¸ظ¹ ط¸ظ¹ط·آ³ط·آ§ط¸ث†ط¸ظ¹ ط¸ئ’ط¸â€¦ ط¸â€‍ط¸ظ¹ط·آ±ط·آ© ط·آ³ط¸ث†ط·آ±ط¸ظ¹ط·آ©ط·ع؛<input type="number" min="0.000001" max="100000000" step="0.000001" value={rateSyp} onChange={e=>setRateSyp(e.target.value)} required /></label>
             <p className="muted">ط·آ³ط·آ¹ط·آ± 1 USD = {rateTry || "أ¢â‚¬â€‌"} TRY ط¢آ· {rateSyp || "أ¢â‚¬â€‌"} SYP. ط¸ث†ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ³ط·آ¹ط·آ± ط·آ§ط¸â€‍ط¸â€‍ط¸ظ¹ط·آ±ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ±ط¸ئ’ط¸ظ¹ط·آ© ط¸â€¦ط¸â€ڑط·آ§ط·آ¨ط¸â€‍ ط·آ§ط¸â€‍ط·آ³ط¸ث†ط·آ±ط¸ظ¹ط·آ© ط¸â€¦ط¸â€  ط¸â€،ط·آ°ط¸ظ¹ط¸â€  ط·آ§ط¸â€‍ط·آ³ط·آ¹ط·آ±ط¸ظ¹ط¸â€ .</p>
             {exchangeRates?.updatedAt && <p className="muted">ط·آ¢ط·آ®ط·آ± ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ« ط¸â€¦ط·آ­ط¸ظ¾ط¸ث†ط·آ¸. ط¸â€‍ط¸â€  ط·ع¾ط·ع¾ط·ط›ط¸ظ¹ط·آ± ط·آ³ط·آ¬ط¸â€‍ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ³ط·آ§ط·آ¨ط¸â€ڑط·آ© ط·آ¹ط¸â€ ط·آ¯ ط·ع¾ط·آ¹ط·آ¯ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ±.</p>}
             <button disabled={busy}>ط·آ­ط¸ظ¾ط·آ¸ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آµط·آ±ط¸ظ¾</button>
           </form>
         </section>
       </> : ["admin", "Admin"].includes(String(profile?.role || "")) && adminTab === "walletRates" ? <>
         <h3>ط·آ³ط·آ¹ط·آ± ط·آµط·آ±ط¸ظ¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ظ¾ط·آ¸</h3>
         <section className="page-card">
           <p className="muted">ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط¸â€¦ط·آ³ط·ع¾ط¸â€ڑط¸â€‍ط·آ© ط·آ¹ط¸â€  ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آµط·آ±ط¸ظ¾ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ط·آ©ط·إ’ ط¸ث†ط·ع¾ط¸عˆط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ ط¸ظ¾ط¸â€ڑط·آ· ط·آ¹ط¸â€ ط·آ¯ ط·آ§ط·آ¹ط·ع¾ط¸â€¦ط·آ§ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ط·آ§ط·ع¾. ط¸ظ¹ط·ع¾ط¸â€¦ ط·ع¾ط·آ­ط¸ث†ط¸ظ¹ط¸â€‍ USD ط¸ث†SYP ط·آ¥ط¸â€‍ط¸â€° TRYط·إ’ ط·آ¨ط¸ظ¹ط¸â€ ط¸â€¦ط·آ§ ط¸ظ¹ط·آ¶ط·آ§ط¸ظ¾ ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ TRY ط¸ئ’ط¸â€¦ط·آ§ ط¸â€،ط¸ث†.</p>
           <form onSubmit={async e => { e.preventDefault(); if (!user || !["admin", "Admin"].includes(String(profile?.role || ""))) return; const values = [Number(walletRateUsdFrom), Number(walletRateUsdTo), Number(walletRateSypFrom), Number(walletRateSypTo)]; if (values.some(n => !Number.isFinite(n) || n <= 0 || n > 1000000000000)) { setError("ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط¸â€ڑط¸ظ¹ط¸â€¦ط·آ§ط¸â€¹ ط¸â€¦ط¸ث†ط·آ¬ط·آ¨ط·آ© ط¸ث†ط·آµط·آ­ط¸ظ¹ط·آ­ط·آ©."); return; } setBusy(true); setError(""); setNotice(""); try { const idToken = await user.getIdToken(); const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/wallet-deposit-rates", { method: "PUT", headers: { "Content-Type": "application/json", Authorization: "Bearer " + idToken }, body: JSON.stringify({ usdFrom: values[0], usdToTry: values[1], sypFrom: values[2], sypToTry: values[3] }) }); const result = await response.json().catch(() => ({})); if (!response.ok || !result.ok) throw new Error(result.error || "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط¸ظ¾ط·آ¸ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آµط·آ±ط¸ظ¾."); setNotice("ط·ع¾ط¸â€¦ ط·آ­ط¸ظ¾ط·آ¸ ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط·آµط·آ±ط¸ظ¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ظ¾ط·آ¸ط·إ’ ط¸ث†ط·آ³ط·ع¾ط¸عˆط·آ·ط·آ¨ط¸â€ڑ ط·آ¹ط¸â€ ط·آ¯ ط·آ§ط·آ¹ط·ع¾ط¸â€¦ط·آ§ط·آ¯ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹."); } catch (err) { setError(err instanceof Error ? err.message : "ط·ع¾ط·آ¹ط·آ°ط·آ± ط·آ­ط¸ظ¾ط·آ¸ ط·آ§ط¸â€‍ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ±."); } finally { setBusy(false); } }}>
             <h4>ط·آ§ط¸â€‍ط·آ¯ط¸ث†ط¸â€‍ط·آ§ط·آ± ط·آ§ط¸â€‍ط·آ£ط¸â€¦ط·آ±ط¸ظ¹ط¸ئ’ط¸ظ¹ ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€‍ط¸ظ¹ط·آ±ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ±ط¸ئ’ط¸ظ¹ط·آ©</h4>
             <div className="two"><label>ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ³ط¸â€‍ ط·آ¨ط·آ§ط¸â€‍ط·آ¯ط¸ث†ط¸â€‍ط·آ§ط·آ±<input type="number" min="0.01" step="0.01" value={walletRateUsdFrom} onChange={e => setWalletRateUsdFrom(e.target.value)} required /></label><label>ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ¶ط·آ§ط¸ظ¾ ط·آ¨ط·آ§ط¸â€‍ط¸â€‍ط¸ظ¹ط·آ±ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ±ط¸ئ’ط¸ظ¹ط·آ©<input type="number" min="0.01" step="0.01" value={walletRateUsdTo} onChange={e => setWalletRateUsdTo(e.target.value)} required /></label></div>
             <p className="muted">ط¸â€¦ط·آ¹ط·آ§ط¸ظ¹ط¸â€ ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸ث†ط¸ظ¹ط¸â€‍: {walletRateUsdFrom || "0"} USD = {walletRateUsdTo || "0"} TRY</p>
             <hr />
             <h4>ط·آ§ط¸â€‍ط¸â€‍ط¸ظ¹ط·آ±ط·آ© ط·آ§ط¸â€‍ط·آ³ط¸ث†ط·آ±ط¸ظ¹ط·آ© ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€‍ط¸ظ¹ط·آ±ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ±ط¸ئ’ط¸ظ¹ط·آ©</h4>
             <div className="two"><label>ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ³ط¸â€‍ ط·آ¨ط·آ§ط¸â€‍ط¸â€‍ط¸ظ¹ط·آ±ط·آ© ط·آ§ط¸â€‍ط·آ³ط¸ث†ط·آ±ط¸ظ¹ط·آ©<input type="number" min="0.01" step="0.01" value={walletRateSypFrom} onChange={e => setWalletRateSypFrom(e.target.value)} required /></label><label>ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ¶ط·آ§ط¸ظ¾ ط·آ¨ط·آ§ط¸â€‍ط¸â€‍ط¸ظ¹ط·آ±ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ±ط¸ئ’ط¸ظ¹ط·آ©<input type="number" min="0.01" step="0.01" value={walletRateSypTo} onChange={e => setWalletRateSypTo(e.target.value)} required /></label></div>
             <p className="muted">ط¸â€¦ط·آ¹ط·آ§ط¸ظ¹ط¸â€ ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸ث†ط¸ظ¹ط¸â€‍: {walletRateSypFrom || "0"} SYP = {walletRateSypTo || "0"} TRY</p>
             <hr />
             <p className="muted">ط¸ظ¹ط¸عˆط·آ­ط¸ظ¾ط·آ¸ ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط·آ£ط·آµط¸â€‍ط¸ظ¹ ط¸ث†ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط·آ© ط¸ث†ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ث†ط¸â€کط¸â€‍ ط¸ث†ط·آ³ط·آ¹ط·آ± ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸ث†ط¸ظ¹ط¸â€‍ ط¸ظ¾ط¸ظ¹ ط·آ³ط·آ¬ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©. ط·ع¾ط·آ¹ط·آ¯ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ£ط·آ³ط·آ¹ط·آ§ط·آ± ط¸â€‍ط·آ§ ط¸ظ¹ط·ط›ط¸ظ¹ط¸â€کط·آ± ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ³ط·آ§ط·آ¨ط¸â€ڑط·آ©.</p>
             <button disabled={busy}>ط·آ­ط¸ظ¾ط·آ¸ ط·آ³ط·آ¹ط·آ± ط·آµط·آ±ط¸ظ¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ظ¾ط·آ¸</button>
           </form>
         </section>
       </> : profile?.role === "admin" && adminTab === "announcements" ? <>
        <h3>ط·آ±ط·آ³ط·آ§ط·آ¦ط¸â€‍ ط¸â€¦ط·آ¨ط·آ§ط·آ´ط·آ±ط·آ©</h3>
        <section className="page-card">
          {announcementMode === "choose" ? <div className="service-actions">
            <button type="button" onClick={() => setAnnouncementMode("all")}>ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط·آ¥ط¸â€‍ط¸â€° ط·آ¬ط¸â€¦ط¸ظ¹ط·آ¹ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط¸ظ¹ط¸â€ </button>
            <button type="button" className="secondary" onClick={() => setAnnouncementMode("single")}>ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ© ط·آ¥ط¸â€‍ط¸â€° ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ ط¸â€¦ط·آ­ط·آ¯ط·آ¯</button>
          </div> : <>
            <button type="button" className="secondary small" onClick={() => { setAnnouncementMode("choose"); setAnnouncementMessage(""); setDirectMessageUserId(""); }}>ط·آ±ط·آ¬ط¸ث†ط·آ¹</button>
            {announcementMode === "single" && <label>ط·آ§ط·آ®ط·ع¾ط·آ± ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦<select value={directMessageUserId} onChange={e => setDirectMessageUserId(e.target.value)} required disabled={directMessageUsersLoading || busy}>
              <option value="">{directMessageUsersLoading ? "ط·آ¬ط·آ§ط·آ±ط¸ع† ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨ط·آ§ط·ع¾..." : "ط·آ§ط·آ®ط·ع¾ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦"}</option>
              {directMessageUsers.map(item => <option key={item.uid} value={item.uid}>{[item.accountNumber ? "#" + item.accountNumber : "", [item.customerName, item.surname].filter(Boolean).join(" ") || item.displayName || "ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦", item.email].filter(Boolean).join(" أ¢â‚¬â€‌ ")}</option>)}
            </select></label>}
            {announcementMode === "single" && !directMessageUsersLoading && !directMessageUsers.length && <p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ­ط·آ³ط·آ§ط·آ¨ط·آ§ط·ع¾ ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط¸ظ¹ط¸â€  ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·آ©.</p>}
            <form onSubmit={sendAnnouncement}>
              <label>ط¸â€ ط·آµ ط·آ§ط¸â€‍ط·آ±ط·آ³ط·آ§ط¸â€‍ط·آ©<textarea value={announcementMessage} onChange={e=>setAnnouncementMessage(e.target.value)} maxLength={1200} rows={4} required /></label>
              <button disabled={busy || (announcementMode === "single" && (!directMessageUserId || directMessageUsersLoading))}>{busy ? "ط·آ¬ط·آ§ط·آ±ط¸ع† ط·آ§ط¸â€‍ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍..." : "ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍"}</button>
            </form>
          </>}
        </section>
      </> : profile?.role === "admin" && adminTab === "orders" ? <>
        <h3>ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾</h3>
        <section className="manual-order-check-panel" aria-label="ط·آ§ط¸â€‍ط¸ظ¾ط·آ­ط·آµ ط·آ§ط¸â€‍ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹ ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯">
          <div className="manual-order-check-copy">
            <strong>ط¸ظ¾ط·آ­ط·آµ ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯</strong>
          </div>
          <button type="button" className="manual-order-check-button" onClick={manuallyCheckProcessingApiOrders} disabled={manualOrderCheckBusy || !orders.some(o=>o.status==="processing" && o.fulfillment==="api" && !["reject","rejected"].includes(String(o.supplierStatus||"")))}>
            {manualOrderCheckBusy ? "ط·آ¬ط·آ§ط·آ±ط¸ع† ط·آ§ط¸â€‍ط¸ظ¾ط·آ­ط·آµ..." : "ط¸ظ¾ط·آ­ط·آµ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¢ط¸â€ "}
          </button>
        </section>
        <section className="admin-orders-toolbar">
          <div className="admin-orders-dates"><label>ط¸â€¦ط¸â€  ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ®<input type="date" value={orderDateFrom} onChange={e=>setOrderDateFrom(e.target.value)} /></label><label>ط·آ¥ط¸â€‍ط¸â€° ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ®<input type="date" value={orderDateTo} onChange={e=>setOrderDateTo(e.target.value)} /></label><button type="button" className="admin-orders-search-button" aria-label="ط·آ¨ط·آ­ط·آ«" onClick={()=>setOrderSearch(value=>value.trim())}>أ¢إ’â€¢</button></div>
          <label className="admin-orders-search">ط·آ¨ط·آ­ط·آ«<input type="search" value={orderSearch} onChange={e=>setOrderSearch(e.target.value)} placeholder="ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ£ط¸ث† ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ£ط¸ث† ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ© ط·آ£ط¸ث† ط·آ§ط¸â€‍ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ..." /></label>
        </section>
        <div className="admin-order-filter-row">{[["all","ط·آ§ط¸â€‍ط¸ئ’ط¸â€‍"],["pending","ط·آ§ط¸â€ ط·ع¾ط·آ¸ط·آ§ط·آ±"],["processing","ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ°"],["completed","ط¸â€¦ط¸â€ڑط·آ¨ط¸ث†ط¸â€‍"],["rejected","ط¸â€¦ط·آ±ط¸ظ¾ط¸ث†ط·آ¶"]].map(([value,label])=><button type="button" key={value} className={orderStatusFilter===value?"active":""} onClick={()=>setOrderStatusFilter(value)}><span>{value==="all"?orders.length:orders.filter(o=>o.status===value).length}</span>{label}</button>)}</div>
        <div className="admin-order-filter-row admin-order-source-row">{[["all","ط·آ§ط¸â€‍ط¸ئ’ط¸â€‍"],["manual","ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹"],["api","API"]].map(([value,label])=><button type="button" key={value} className={orderSourceFilter===value?"active":""} onClick={()=>setOrderSourceFilter(value)}><span>{value==="all"?orders.length:orders.filter(o=>(o.fulfillment==="api"?"api":"manual")===value).length}</span>{label}</button>)}</div>
        <div className="admin-orders-total"><strong>ط·آ¥ط·آ¬ط¸â€¦ط·آ§ط¸â€‍ط¸ظ¹ ط·آ§ط¸â€‍ط¸â€¦ط·آ¹ط·آ±ط¸ث†ط·آ¶: {(["TRY","USD","SYP"] as const).filter(currency=>adminOrdersFiltered.some(o=>o.currency===currency)).map(currency=>money(adminOrdersFiltered.filter(o=>o.currency===currency).reduce((sum,o)=>sum+Number(o.amount||0),0),currency)).join(" ط¢آ· ") || "0"}</strong><button type="button" onClick={exportOrdersCsv} disabled={!adminOrdersFiltered.length}>ط·ع¾ط·آµط·آ¯ط¸ظ¹ط·آ± Excel</button></div>
        <p className="muted admin-orders-count">ط·آ¹ط·آ±ط·آ¶ {adminOrdersFiltered.length} ط¸â€¦ط¸â€  ط·آ£ط·آµط¸â€‍ {orders.length} ط·آ·ط¸â€‍ط·آ¨ ط¢آ· ط·آ§ط¸â€‍ط·آ£ط¸ث†ط¸â€ڑط·آ§ط·ع¾ ط·آ¨ط·ع¾ط¸ث†ط¸â€ڑط¸ظ¹ط·ع¾ ط·آ¥ط·آ³ط·آ·ط¸â€ ط·آ¨ط¸ث†ط¸â€‍</p>
        {adminOrdersFiltered.length ? adminOrdersFiltered.map(o => <article className="order-row admin-order-card" key={o.id}><div className="admin-order-main"><div className="admin-order-title"><b>ط·آ±ط¸â€ڑط¸â€¦ ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€  {o.supplierOrderId || o.displayId || o.id}</b><span className={"admin-order-status status-"+o.status}>{statusName[o.status] ?? o.status}</span></div><p className="muted">{o.serviceName}</p>{o.supplierProductId && <p className="muted">ط¸â€¦ط·آ¹ط·آ±ط¸â€کط¸ظ¾ ط·آ§ط¸â€‍ط¸â€¦ط¸â€ ط·ع¾ط·آ¬ ط¸â€‍ط·آ¯ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯: {o.supplierProductId}</p>}<p className="muted">ط·آ§ط¸â€‍ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ® ط¸ث†ط·آ§ط¸â€‍ط¸ث†ط¸â€ڑط·ع¾: <b>{orderDateTime(o.createdAt)}</b></p><p className="muted">ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍: {o.customerName || o.customerEmail || o.userId}</p><p className="muted">ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯: {o.customerEmail || "ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·ع¾ط¸ث†ط¸ظ¾ط·آ±"}</p><p className="muted">ط·آ§ط¸â€‍ط·آ¨ط¸ظ¹ط·آ§ط¸â€ : {o.target}</p><p className="muted">ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ©: {o.quantity ?? 1} ط£â€” {money(o.unitPrice ?? o.amount,o.currency)}</p>{Number(o.serviceFee ?? 0)>0&&<p className="muted">ط·آ±ط·آ³ط¸ث†ط¸â€¦ ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©: {money(Number(o.serviceFee),o.currency)}</p>}<p className="muted admin-order-amount">ط·آ§ط¸â€‍ط·آ¥ط·آ¬ط¸â€¦ط·آ§ط¸â€‍ط¸ظ¹: {money(o.amount,o.currency)}</p>{o.serviceCurrency && o.serviceCurrency !== o.currency && <p className="muted">ط·آ³ط·آ¹ط·آ± ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط·آ£ط·آµط¸â€‍ط¸ظ¹: {money(Number(o.serviceAmount || 0),o.serviceCurrency)} ط¢آ· ط¸â€¦ط·آ¹ط·آ§ط¸â€¦ط¸â€‍ ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸ث†ط¸ظ¹ط¸â€‍: {Number(o.exchangeRate || 0).toLocaleString("ar",{maximumFractionDigits:6})}</p>}<p className="muted">ط¸â€ ط¸ث†ط·آ¹ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ°: {o.fulfillment==="api"?"ط·آ´ط·آ±ط·آ§ط·طŒ ط¸â€¦ط·آ¨ط·آ§ط·آ´ط·آ± ط·آ¹ط·آ¨ط·آ± API":"ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹"}</p>{o.fulfillment==="api" && o.supplierOrderId && <p className="muted">ط·آ±ط¸â€ڑط¸â€¦ ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯: <b>{o.supplierOrderId}</b></p>}{o.fulfillment==="api" && <p className="muted">ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯: {o.supplierStatus==="accept"?"ط·آ§ط¸ئ’ط·ع¾ط¸â€¦ط¸â€‍ ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€ ":o.supplierStatus==="reject"?"ط·آ±ط¸ظ¾ط·آ¶":o.supplierStatus==="wait"?"ط·آ§ط¸â€ ط·ع¾ط·آ¸ط·آ§ط·آ±":o.supplierStatus==="dispatching"?"ط·آ¬ط·آ§ط·آ±ط¸ع† ط·آ§ط¸â€‍ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍":"ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ"}</p>}</div>{o.status === "processing" ? <select aria-label={"ط·ع¾ط·ط›ط¸ظ¹ط¸ظ¹ط·آ± ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ "+(o.displayId||o.id)} value={o.status} onChange={e=>changeStatus(o,e.target.value)}><option value="processing">ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ°</option><option value="completed">ط¸â€¦ط¸ئ’ط·ع¾ط¸â€¦ط¸â€‍</option><option value="rejected">ط¸â€¦ط·آ±ط¸ظ¾ط¸ث†ط·آ¶</option></select> : <span className="muted" aria-label="ط·آ­ط·آ§ط¸â€‍ط·آ© ط¸â€ ط¸â€،ط·آ§ط·آ¦ط¸ظ¹ط·آ© ط·ط›ط¸ظ¹ط·آ± ط¸â€ڑط·آ§ط·آ¨ط¸â€‍ط·آ© ط¸â€‍ط¸â€‍ط·ع¾ط·آ¹ط·آ¯ط¸ظ¹ط¸â€‍">{statusName[o.status] ?? o.status} ط¢آ· ط¸â€ ط¸â€،ط·آ§ط·آ¦ط¸ظ¹</span>}</article>) : <p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·ع¾ط·آ·ط·آ§ط·آ¨ط¸â€ڑ ط·آ§ط¸â€‍ط·آ¨ط·آ­ط·آ« ط¸ث†ط·آ§ط¸â€‍ط¸ظ¾ط¸â€‍ط·آ§ط·ع¾ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯ط·آ©.</p>}
      </> : profile?.role === "admin" && adminTab === "deposits" ? <>
        <h3>ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯</h3>
        {depositRequests.length ? depositRequests.map(r => <div className="order-row" key={r.id}><div><b>ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹: {r.displayId || r.id}</b><p className="muted">{walletUsers.find(u => u.uid === r.userId)?.email || r.userId}</p><p className="muted">ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط›: {money(r.amount,r.currency)} ط¢آ· ط·آ§ط¸â€‍ط·آ·ط·آ±ط¸ظ¹ط¸â€ڑط·آ©: {r.method}</p>{r.receiptImageDataUrl && <a className="deposit-receipt-link" href={r.receiptImageDataUrl} target="_blank" rel="noreferrer"><img className="deposit-receipt-thumbnail" src={r.receiptImageDataUrl} alt="Transfer receipt" />{String.fromCharCode(0x0639,0x0631,0x0636,0x0020,0x0635,0x0648,0x0631,0x0629,0x0020,0x0627,0x0644,0x0625,0x0634,0x0639,0x0627,0x0631)}</a>}<p className="muted">ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ¬ط·آ¹: {r.reference || "ط¸â€‍ط¸â€¦ ط¸ظ¹ط·آ¶ط¸ظ¾ ط¸â€¦ط·آ±ط·آ¬ط·آ¹ط·آ§ط¸â€¹"} ط¢آ· ط·آ§ط¸â€‍ط·آ­ط·آ§ط¸â€‍ط·آ©: {r.status === "pending" ? "ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ©" : r.status === "approved" ? "ط¸â€¦ط¸â€ڑط·آ¨ط¸ث†ط¸â€‍" : "ط¸â€¦ط·آ±ط¸ظ¾ط¸ث†ط·آ¶"}</p></div>{r.status === "pending" && <div className="service-actions"><button className="small" disabled={busy} onClick={() => reviewDeposit(r,"approved")}>ط·آ§ط·آ¹ط·ع¾ط¸â€¦ط·آ§ط·آ¯ ط¸ث†ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯</button><button className="secondary small danger-button" disabled={busy} onClick={() => reviewDeposit(r,"rejected")}>ط·آ±ط¸ظ¾ط·آ¶</button></div>}</div>) : <p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹.</p>}
      </> : profile?.role === "admin" && adminTab === "users" ? <>
        <h3>ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط¸ظ¹ط¸â€ </h3>
        <p className="muted">ط·آ¹ط·آ±ط·آ¶ ط·آ­ط·آ³ط·آ§ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·آ¬ط¸â€‍ط¸ظ¹ط¸â€  ط¸ظ¾ط¸ظ¹ ط·آ§ط¸â€‍ط¸â€¦ط¸â€ ط·آµط·آ© ط¸ث†ط·آ§ط¸â€‍ط·آ§ط¸â€ ط·ع¾ط¸â€ڑط·آ§ط¸â€‍ ط¸â€¦ط·آ¨ط·آ§ط·آ´ط·آ±ط·آ© ط·آ¥ط¸â€‍ط¸â€° ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط¸ئ’ط¸â€‍ ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦.</p>
        <label>ط·آ¨ط·آ­ط·آ« ط·آ¨ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹ ط·آ£ط¸ث† ط·آ§ط¸â€‍ط·آ§ط·آ³ط¸â€¦ ط·آ£ط¸ث† ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨<input value={userSearch} onChange={e => setUserSearch(e.target.value)} placeholder="ط·آ§ط¸ئ’ط·ع¾ط·آ¨ ط¸â€‍ط¸â€‍ط·آ¨ط·آ­ط·آ«..." /></label>
        
        {selectedPricingUser && <section className="panel user-pricing-panel"><div className="section-heading"><h3>ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ¯ ط¸â€ ط·آ³ط·آ¨ ط·آ§ط¸â€‍ط·آ±ط·آ¨ط·آ­ ط¸â€‍ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦</h3><button type="button" className="secondary small" onClick={() => setSelectedPricingUser("")}>ط·آ¥ط·ط›ط¸â€‍ط·آ§ط¸â€ڑ</button></div>
          <label>ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦<select value={selectedPricingUser} onChange={e => { const nextUser = walletUsers.find(x => x.uid === e.target.value); setSelectedPricingUser(e.target.value); setPricingGeneralPercent(nextUser?.customMarkupPercent !== undefined ? String(nextUser.customMarkupPercent) : ""); setPricingAppPercent(""); }}><option value="">ط·آ§ط·آ®ط·ع¾ط·آ± ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط·آ§ط¸â€¹</option>{walletUsers.map(u => <option key={u.uid} value={u.uid}>{u.email || u.uid}</option>)}</select></label>
          <div className="service-actions pricing-mode-actions"><button type="button" className={pricingMode === "general" ? "" : "secondary"} aria-pressed={pricingMode === "general"} onClick={() => setPricingMode("general")}>ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ±ط·آ¨ط·آ­ ط·آ¹ط·آ§ط¸â€¦ط·آ© %</button><button type="button" className={pricingMode === "app" ? "" : "secondary"} aria-pressed={pricingMode === "app"} onClick={() => setPricingMode("app")}>ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ±ط·آ¨ط·آ­ ط¸â€‍ط¸ئ’ط¸â€‍ ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ %</button></div>
          {pricingMode === "general" ? <form onSubmit={saveUserGeneralMarkup}><p className="muted">ط·ع¾ط¸عˆط·آ¶ط·آ§ط¸ظ¾ ط¸â€،ط·آ°ط¸â€، ط·آ§ط¸â€‍ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط·آ³ط·آ¹ط·آ± ط·آ§ط¸â€‍ط·آ£ط·آ³ط·آ§ط·آ³ط¸ظ¹ ط¸â€‍ط·آ¬ط¸â€¦ط¸ظ¹ط·آ¹ ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑط·آ§ط·ع¾ ط¸ث†ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط·إ’ ط¸â€¦ط·آ§ ط¸â€‍ط¸â€¦ ط·ع¾ط·آ­ط·آ¯ط·آ¯ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ®ط·آ§ط·آµط·آ© ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ ط¸â€¦ط·آ¹ط¸ظ¹ط¸â€ .</p><label>ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آ¨ط·آ­ ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ط·آ© %<input type="number" min="0" max="1000" step="0.01" value={pricingGeneralPercent} onChange={e => setPricingGeneralPercent(e.target.value)} placeholder="ط¸â€¦ط·آ«ط·آ§ط¸â€‍: 20" required /></label><p className="muted">ط·آ§ط¸â€‍ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط¸ث†ط·آ¸ط·آ© ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹: {walletUsers.find(u => u.uid === selectedPricingUser)?.customMarkupPercent !== undefined ? Number(walletUsers.find(u => u.uid === selectedPricingUser)?.customMarkupPercent) + "%" : "ط¸â€‍ط¸â€¦ ط¸ظ¹ط·ع¾ط¸â€¦ ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ¯ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ¹ط·آ§ط¸â€¦ط·آ©"}</p><button disabled={busy}>ط·آ­ط¸ظ¾ط·آ¸ ط·آ§ط¸â€‍ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ط·آ©</button></form> : <form onSubmit={saveUserAppMarkup}><p className="muted">ط·آ­ط·آ¯ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ ط·آ«ط¸â€¦ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آ¨ط·آ­. ط·ع¾ط¸عˆط·آ·ط·آ¨ط¸â€کط¸â€ڑ ط·آ¹ط¸â€‍ط¸â€° ط·آ¬ط¸â€¦ط¸ظ¹ط·آ¹ ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑط·إ’ ط¸ث†ط·ع¾ط¸ئ’ط¸ث†ط¸â€  ط¸â€‍ط¸â€،ط·آ§ ط·آ§ط¸â€‍ط·آ£ط¸ث†ط¸â€‍ط¸ث†ط¸ظ¹ط·آ© ط·آ¹ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·آ¹ط·آ§ط¸â€¦ط·آ©.</p><label>ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ<select value={pricingAppName} onChange={e => { setPricingAppName(e.target.value); const group = customerSearchAppGroups.find(item => item.appName === e.target.value); const u = walletUsers.find(item => item.uid === selectedPricingUser); const values = group?.services.map(service => u?.customServiceMarkupPercents?.[service.id]).filter(value => value !== undefined) ?? []; setPricingAppPercent(values.length && values.every(value => value === values[0]) ? String(values[0]) : ""); }} required><option value="">ط·آ§ط·آ®ط·ع¾ط·آ± ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ</option>{customerSearchAppGroups.map(group => <option key={group.appName} value={group.appName}>{group.appName} ({group.services.length} ط·آ®ط·آ¯ط¸â€¦ط·آ©)</option>)}</select></label><label>ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ±ط·آ¨ط·آ­ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ %<input type="number" min="0" max="1000" step="0.01" value={pricingAppPercent} onChange={e => setPricingAppPercent(e.target.value)} placeholder="ط¸â€¦ط·آ«ط·آ§ط¸â€‍: 30" required /></label><div className="service-actions"><button disabled={busy || !pricingAppName}>ط·آ­ط¸ظ¾ط·آ¸ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ</button><button type="button" className="secondary" disabled={busy || !pricingAppName} onClick={resetUserAppMarkup}>ط·آ¥ط¸â€‍ط·ط›ط·آ§ط·طŒ ط¸â€ ط·آ³ط·آ¨ط·آ© ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ</button></div></form>}
        </section>}
        {walletUsers.filter(u => ((u.email || "") + " " + (u.displayName || "") + " " + (u.accountNumber || "") + " " + u.uid).toLowerCase().includes(userSearch.trim().toLowerCase())).length ? walletUsers.filter(u => ((u.email || "") + " " + (u.displayName || "") + " " + u.uid).toLowerCase().includes(userSearch.trim().toLowerCase())).map(u => <div className="order-row" key={u.uid}><div><b>{u.displayName || "ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ ط·آ¨ط·آ¯ط¸ث†ط¸â€  ط·آ§ط·آ³ط¸â€¦"}</b><p className="muted">{u.email || "ط·آ¨ط·آ¯ط¸ث†ط¸â€  ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹"}</p><p className="muted">ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨: {u.accountNumber || "ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸â€ ط·آ´ط·آ§ط·طŒ"}</p><span className="status">{String(u.role).toLowerCase() === "admin" ? "ط¸â€¦ط·آ¯ط¸ظ¹ط·آ±" : "ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦"}</span></div><div className="service-actions"><button type="button" className="secondary small" onClick={() => { setWalletTarget(u.uid); setAdminTab("wallets"); }}>ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©</button><button type="button" className="secondary small" aria-expanded={selectedPricingUser === u.uid} onClick={() => { setSelectedPricingUser(u.uid); setPricingMode("general"); setPricingGeneralPercent(u.customMarkupPercent !== undefined ? String(u.customMarkupPercent) : ""); setPricingAppName(customerSearchAppGroups[0]?.appName || ""); setPricingAppPercent(""); }}>ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ¯ ط¸â€ ط·آ³ط·آ¨ ط·آ§ط¸â€‍ط·آ±ط·آ¨ط·آ­</button></div></div>) : <p className="muted">ط¸â€‍ط·آ§ ط¸ظ¹ط¸ث†ط·آ¬ط·آ¯ ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ط¸ث†ط¸â€  ط¸â€¦ط·آ·ط·آ§ط·آ¨ط¸â€ڑط¸ث†ط¸â€  ط¸â€‍ط·آ¨ط·آ­ط·آ«ط¸ئ’.</p>}      </> : profile?.role === "admin" && adminTab === "wallets" ? <>
        <h3>ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ§ط¸ظ¾ط·آ¸</h3><p className="muted">ط·آ§ط·آ®ط·ع¾ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦ ط¸â€‍ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ¯ ط¸â€ ط¸ث†ط·آ¹ ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·ع¾ط¸â€، (ط¸â€¦ط·آ³ط·آ¨ط¸â€ڑط·آ© ط·آ£ط¸ث† ط·آ¢ط·آ¬ط¸â€‍ط·آ©)ط·إ’ ط¸ث†ط·ع¾ط·آ¹ط¸ظ¹ط¸ظ¹ط¸â€  ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ§ط·آ¦ط·ع¾ط¸â€¦ط·آ§ط¸â€ ط¸ظ¹ ط·آ£ط¸ث† ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ±ط·آµط¸ظ¹ط·آ¯ ط¸â€¦ط·آ¨ط·آ§ط·آ´ط·آ±.</p>
        <form onSubmit={saveWalletSettings}>
          <label>ط·آ§ط·آ®ط·ع¾ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦<select value={walletTarget} onChange={e => setWalletTarget(e.target.value)} required><option value="">ط·آ§ط·آ®ط·ع¾ط·آ± ط·آ­ط·آ³ط·آ§ط·آ¨ط·آ§ط¸â€¹</option><option value={user?.uid || ""}>ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ§ط¸â€‍ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ©</option>{walletUsers.filter(u => u.uid !== user?.uid).map(u => <option key={u.uid} value={u.uid}>{u.email || u.uid}</option>)}</select></label>
          <label>ط¸â€ ط¸ث†ط·آ¹ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©<select value={walletTypeEdit} onChange={e => setWalletTypeEdit(e.target.value as "prepaid" | "postpaid")}><option value="prepaid">ط¸â€¦ط·آ³ط·آ¨ط¸â€ڑط·آ© ط·آ§ط¸â€‍ط·آ¯ط¸ظ¾ط·آ¹</option><option value="postpaid">ط·آ¢ط·آ¬ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ¯ط¸ظ¾ط·آ¹</option></select></label>
          {walletTypeEdit === "postpaid" && <><label>ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ§ط·آ¦ط·ع¾ط¸â€¦ط·آ§ط¸â€ ط¸ظ¹<input type="number" min="0" step="0.01" value={walletCreditLimit} onChange={e => setWalletCreditLimit(e.target.value)} /></label><label>ط·آ¹ط¸â€¦ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ§ط·آ¦ط·ع¾ط¸â€¦ط·آ§ط¸â€ ط¸ظ¹<select value={walletCreditCurrency} onChange={e => setWalletCreditCurrency(e.target.value)}><option>TRY</option><option>USD</option><option>SYP</option></select></label></>}
          <button disabled={busy || !walletTarget}>ط·آ­ط¸ظ¾ط·آ¸ ط·آ¥ط·آ¹ط·آ¯ط·آ§ط·آ¯ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©</button>
        </form>
        <p className="notice">ط·ع¾ط·ط›ط¸ظ¹ط¸ظ¹ط·آ± ط¸â€ ط¸ث†ط·آ¹ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط¸â€‍ط·آ§ ط¸ظ¹ط·آ¶ط¸ظ¹ط¸ظ¾ ط·آ£ط¸â€¦ط¸ث†ط·آ§ط¸â€‍ط·آ§ط¸â€¹. ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·آ¨ط¸â€ڑط·آ© ط·ع¾ط·آ¹ط·ع¾ط¸â€¦ط·آ¯ ط·آ¹ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·إ’ ط¸ث†ط·آ§ط¸â€‍ط·آ¢ط·آ¬ط¸â€‍ط·آ© ط·ع¾ط·آ³ط¸â€¦ط·آ­ ط·آ¨ط·آ§ط¸â€‍ط·آ´ط·آ±ط·آ§ط·طŒ ط·آ¶ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ§ط·آ¦ط·ع¾ط¸â€¦ط·آ§ط¸â€ ط¸ظ¹. ط·آ¹ط¸â€ ط·آ¯ ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ±ط·آµط¸ظ¹ط·آ¯ ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ¢ط·آ¬ط¸â€‍ط·آ© ط¸ظ¹ط¸عˆط·آ³ط·آ¯ط·آ¯ ط·آ§ط¸â€‍ط·آ¯ط¸ظ¹ط¸â€  ط·آ£ط¸ث†ط¸â€‍ط·آ§ط¸â€¹.</p>
        <h3>ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ±ط·آµط¸ظ¹ط·آ¯ ط¸â€‍ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦</h3>
        <form onSubmit={addWalletBalance}>
          <div className="two"><label>ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط›<input type="number" min="0.01" max="100000000" step="0.01" value={walletAddAmount} onChange={e => setWalletAddAmount(e.target.value)} required /></label><label>ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط·آ©<select value={walletAddCurrency} onChange={e => setWalletAddCurrency(e.target.value)}><option>TRY</option><option>USD</option><option>SYP</option></select></label></div>
          <button disabled={busy || !walletTarget}>ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯ ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©</button>
        </form>
        {walletTarget && <section className="page-card wallet-card admin-wallet-ledger">
          <div className="wallet-heading"><div><span className="eyebrow">{walletTarget === user?.uid ? "ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ©" : "ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط·آ¯ط·آ¯"}</span><h3>ط¸â€¦ط¸â€‍ط·آ®ط·آµ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©</h3></div><span className="status">{adminWalletData.walletType === "postpaid" ? "ط·آ¢ط·آ¬ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ¯ط¸ظ¾ط·آ¹" : "ط¸â€¦ط·آ³ط·آ¨ط¸â€ڑط·آ© ط·آ§ط¸â€‍ط·آ¯ط¸ظ¾ط·آ¹"}</span></div>
          <div className="wallet-balances">{["TRY","USD","SYP"].map(c => <div className="wallet-balance" key={c}><small>ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯ ط¢آ· {c}</small><strong>{unitMoney(Number(adminWalletData.balances?.[c] || 0),c)}</strong><small>ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ²: {unitMoney(Number(adminWalletData.reservedBalances?.[c] || 0),c)}</small><small>ط¸â€¦ط·آ¯ط¸ظ¹ط¸â€ : {unitMoney(Number(adminWalletData.debts?.[c] || 0),c)}</small></div>)}</div>
          {adminWalletData.walletType === "postpaid" && <p className="muted">ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ§ط·آ¦ط·ع¾ط¸â€¦ط·آ§ط¸â€ ط¸ظ¹: {unitMoney(Number(adminWalletData.creditLimit || 0),adminWalletData.creditLimitCurrency || "TRY")} ط¢آ· ط·آ¹ط¸â€¦ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ­ط·آ¯: {adminWalletData.creditLimitCurrency || "TRY"}</p>}
          <h3>ط¸â€¦ط¸â€‍ط·آ®ط·آµ ط·آ§ط¸â€‍ط·آ­ط·آ±ط¸ئ’ط·آ§ط·ع¾ ط¢آ· ط·آ¢ط·آ®ط·آ± 50 ط·آ­ط·آ±ط¸ئ’ط·آ©</h3><div className="wallet-balances wallet-ledger-summary">{["TRY","USD","SYP"].map(c => <div className="wallet-balance" key={c}><small>ط¸â€¦ط·آ´ط·ع¾ط·آ±ط¸ظ¹ط·آ§ط·ع¾ ط¢آ· {c}</small><strong>{unitMoney(adminWalletTransactions.filter(t => t.type === "purchase" && t.currency === c).reduce((n,t) => n + Math.abs(Number(t.amount || 0)),0),c)}</strong><small>ط¸ث†ط·آ§ط·آ±ط·آ¯: {unitMoney(adminWalletTransactions.filter(t => t.currency === c && t.amount > 0).reduce((n,t) => n + Number(t.amount || 0),0),c)}</small><small>ط·آµط·آ§ط·آ¯ط·آ±: {unitMoney(adminWalletTransactions.filter(t => t.currency === c && t.amount < 0).reduce((n,t) => n + Math.abs(Number(t.amount || 0)),0),c)}</small><small>ط¸â€¦ط·آ¯ط¸ظ¹ط¸â€ : {unitMoney(Number(adminWalletData.debts?.[c] || 0),c)}</small></div>)}</div><h3>ط·آ³ط·آ¬ط¸â€‍ ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©</h3>{adminWalletTransactions.length ? adminWalletTransactions.map(t => <div className="wallet-history wallet-ledger-row" key={t.id}><div><b>{walletTransactionTitle(t)}</b><small>{walletDateTime(t.createdAt)}</small>{(t.balanceBefore !== undefined || t.balanceAfter !== undefined) && <small><s>{t.balanceBefore !== undefined ? unitMoney(t.balanceBefore,t.currency) : "أ¢â‚¬â€‌"}</s> أ¢â€ â€™ {t.balanceAfter !== undefined ? unitMoney(t.balanceAfter,t.currency) : "أ¢â‚¬â€‌"}</small>}{t.description && <small>{t.description}</small>}</div><strong className={t.amount < 0 ? "wallet-amount-out" : "wallet-amount-in"}>{walletSignedAmount(t)}</strong></div>) : <p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ­ط·آ±ط¸ئ’ط·آ§ط·ع¾ ط¸â€¦ط·آ³ط·آ¬ط¸â€‍ط·آ© ط¸â€‍ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨.</p>}{adminWalletTransactionsHasMore && <button type="button" className="secondary small" onClick={() => void loadMoreAdminWalletTransactions()}>ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ 50 ط·آ­ط·آ±ط¸ئ’ط·آ© ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط¸ظ¹ط·آ©</button>}
        </section>}
      </> : <>
        {customerPage === "about" && <section className="page-card about-page"><span className="eyebrow">ط¤آ°bnalarabstore</span><h3>ط¸â€¦ط¸â€  ط¸â€ ط·آ­ط¸â€ </h3><p>ط·آ§ط·آ¨ط¸â€  ط·آ§ط¸â€‍ط·آ¹ط·آ±ط·آ¨ ط·آ³ط·ع¾ط¸ث†ط·آ± ط¸â€¦ط¸â€ ط·آµط·آ© ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹ط·آ© ط¸â€‍ط¸â€‍ط·آ´ط·آ­ط¸â€  ط¸ث†ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ±ط¸â€ڑط¸â€¦ط¸ظ¹ط·آ©ط·إ’ ط·ع¾ط¸â€،ط·آ¯ط¸ظ¾ ط·آ¥ط¸â€‍ط¸â€° ط·ع¾ط·آ³ط¸â€،ط¸ظ¹ط¸â€‍ ط¸ث†ط·آµط¸ث†ط¸â€‍ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط·آ§ط·طŒ ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط¸ث†ط·آ§ط¸â€‍ط¸â€¦ط¸â€ ط·ع¾ط·آ¬ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ±ط¸â€ڑط¸â€¦ط¸ظ¹ط·آ© ط¸â€¦ط¸â€  ط·آ®ط¸â€‍ط·آ§ط¸â€‍ ط·آ­ط·آ³ط·آ§ط·آ¨ ط¸ث†ط·آ§ط·آ­ط·آ¯.</p><p>ط·ع¾ط¸ث†ط¸ظ¾ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط¸â€ ط·آµط·آ© ط¸ئ’ط·ع¾ط·آ§ط¸â€‍ط¸ث†ط·آ¬ط·آ§ط¸â€¹ ط¸â€‍ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ط·إ’ ط¸ث†ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ© ط¸â€¦ط·ع¾ط·آ¹ط·آ¯ط·آ¯ط·آ© ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط·آ§ط·ع¾ط·إ’ ط¸ث†ط·آ¥ط¸â€¦ط¸ئ’ط·آ§ط¸â€ ط¸ظ¹ط·آ© ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸ث†ط¸â€¦ط·ع¾ط·آ§ط·آ¨ط·آ¹ط·آ© ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€  ط¸â€¦ط¸â€  ط·آ¯ط·آ§ط·آ®ط¸â€‍ ط·آ§ط¸â€‍ط·آ­ط·آ³ط·آ§ط·آ¨.</p><p>ط·ع¾ط¸عˆط·آ±ط·آ§ط·آ¬ط·آ¹ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط¸â€ڑط·آ¨ط¸â€‍ ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯ط·إ’ ط¸ث†ط·ع¾ط·آ¸ط¸â€،ط·آ± ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط¸ث†ط·آ³ط·آ¬ط¸â€‍ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ§ط·ع¾ ط·آ¶ط¸â€¦ط¸â€  ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍.</p><p className="muted">ط¸â€‍ط¸â€‍ط·آ§ط·آ³ط·ع¾ط¸ظ¾ط·آ³ط·آ§ط·آ±ط·آ§ط·ع¾ ط·آ£ط¸ث† ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·آ§ط·آ¹ط·آ¯ط·آ©ط·إ’ ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€  ط·آ§ط¸â€‍ط·ع¾ط¸ث†ط·آ§ط·آµط¸â€‍ ط¸â€¦ط·آ¹ ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط¸â€¦ط·آ¨ط·آ§ط·آ´ط·آ±ط·آ© ط·آ¹ط·آ¨ط·آ± ط·آ²ط·آ± ط¸ث†ط·آ§ط·ع¾ط·آ³ط·آ§ط·آ¨ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ¬ط¸ث†ط·آ¯ ط¸ظ¾ط¸ظ¹ ط·آ§ط¸â€‍ط¸â€ڑط·آ§ط·آ¦ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط·آ¬ط·آ§ط¸â€ ط·آ¨ط¸ظ¹ط·آ©.</p><a className="side-menu-item side-menu-link whatsapp-menu-link" href="https://wa.me/905366303897" target="_blank" rel="noreferrer">ط·ع¾ط¸ث†ط·آ§ط·آµط¸â€‍ ط¸â€¦ط·آ¹ ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ¹ط·آ¨ط·آ± ط¸ث†ط·آ§ط·ع¾ط·آ³ط·آ§ط·آ¨</a><button type="button" className="secondary" onClick={() => {setCustomerPage("home");setMenuOpen(false);}}>ط·آ§ط¸â€‍ط·آ¹ط¸ث†ط·آ¯ط·آ© ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط·آ±ط·آ¦ط¸ظ¹ط·آ³ط¸ظ¹ط·آ©</button></section>}
        {customerPage === "home" && <>
          {!activeCategory ? <>
            <div className="storefront-intro"><span className="store-badge">I</span><div><b>ط¤آ°bnalarabstore</b><p>ط·آ§ط·آ®ط·ع¾ط·آ± ط·آ§ط¸â€‍ط¸â€ڑط·آ³ط¸â€¦ ط·آ§ط¸â€‍ط¸â€¦ط¸â€ ط·آ§ط·آ³ط·آ¨ ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ®ط·آ¯ط¸â€¦ط·ع¾ط¸ئ’</p></div></div>
            <div className="category-grid">{visibleStoreCategories.map(category => <button type="button" className="category-card storefront-category-card" key={category} onClick={() => { setActiveCategory(category); setSelected(""); setQuantity("1"); }}>
              <span className="category-image"><CategoryArtwork name={category} displayName={categoryLabel(category)}  /></span><strong>{categoryLabel(category)}</strong>
            </button>)}</div>
          </> : <>
            <div className="category-page-head"><button type="button" className="secondary small" onClick={() => { setActiveCategory(""); setSelectedSearchApp(""); setSelected(""); }}>أ¢â€ ع¯ ط·آ§ط¸â€‍ط·آ¹ط¸ث†ط·آ¯ط·آ© ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط·آ£ط¸â€ڑط·آ³ط·آ§ط¸â€¦</button><h3>{selectedSearchApp || categoryLabel(activeCategory)}</h3><p className="muted">{selectedSearchApp ? "ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€  ط·آ§ط¸â€‍ط·آ®ط·آ§ط·آµط·آ© ط·آ¨ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ ط¸ظ¾ط¸â€ڑط·آ·" : "ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·آ© ط·آ¶ط¸â€¦ط¸â€  ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط¸â€ڑط·آ³ط¸â€¦ ط¸ظ¾ط¸â€ڑط·آ·"}</p></div>
            <div className="service-catalog-grid">
              {activeStorefrontServices.map(s => <div className="service-catalog-card-shell" key={s.id}><button type="button" className={`service-catalog-card ${selected===s.id ? "selected" : ""} ${!s.enabled ? "unavailable" : ""}`} key={s.id} disabled={!s.enabled || (s.provider === "alayhamcell" && s.supplierPriceReady !== true)} onClick={() => { if (!s.enabled || (s.provider === "alayhamcell" && s.supplierPriceReady !== true)) return; setSelected(s.id); setQuantity(Array.isArray(s.supplierQtyValues) && s.supplierQtyValues.length ? String(s.supplierQtyValues[0]) : String(Number(s.supplierQtyValues?.min ?? 1))); setBillingAmount(""); setTarget(""); setSupplierParamValues({}); setError(""); setNotice(""); setOrderModalOpen(true); }}>
                <ServiceArtwork name={s.name} imageUrl={s.imageUrl} category={s.category} serviceId={s.supplierProductId || s.id} />
                <span className="service-catalog-name">{s.name.replace(/ أ¢â‚¬â€‌ ط·آ´ط·آ­ط¸â€  .+$/,"")}</span>
                {selected===s.id && <span className="service-catalog-state">ط·ع¾ط¸â€¦ ط·آ§ط¸â€‍ط·آ§ط·آ®ط·ع¾ط¸ظ¹ط·آ§ط·آ±</span>}
                {!s.enabled && <span className="service-catalog-state">{s.pricePending ? "ط·ع¾ط·آ­ط·آ¯ط¸ظ¹ط·آ« ط·آ§ط¸â€‍ط·آ³ط·آ¹ط·آ± ط·آ¬ط·آ§ط·آ±ط¸ع†" : "ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·ع¾ط·آ§ط·آ­ ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹"}</span>}
              </button></div>)}
            </div>
            {activeStorefrontServices.length === 0 && <section className="page-card"><p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط¸â€¦ط¸â€ ط·ع¾ط·آ¬ط·آ§ط·ع¾ ط¸â€¦ط·آ¹ط·آ±ط¸ث†ط·آ¶ط·آ© ط¸ظ¾ط¸ظ¹ ط¸â€،ط·آ°ط·آ§ ط·آ§ط¸â€‍ط¸â€ڑط·آ³ط¸â€¦ ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط¸â€¹.</p></section>}
            {orderModalOpen && chosen && <div className="order-modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) { setOrderModalOpen(false); setSelected(""); } }}>
              <section className="order-modal" role="dialog" aria-modal="true" aria-labelledby="order-modal-title">
                <div className="order-modal-head"><span className="order-price-badge">{chosen.allowCustomAmount ? "ط·آ­ط·آ³ط·آ¨ ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط›" : money(chosen.price,chosen.currency)}</span><div className="order-modal-service"><button type="button" className={`order-heart order-favorite-toggle ${favoriteServiceIds.includes(chosen.id) ? "is-favorite" : ""}`} aria-label={favoriteServiceIds.includes(chosen.id) ? "\u0625\u0632\u0627\u0644\u0629 \u0645\u0646 \u0627\u0644\u0645\u0641\u0636\u0644\u0629" : "\u0625\u0636\u0627\u0641\u0629 \u0625\u0644\u0649 \u0627\u0644\u0645\u0641\u0636\u0644\u0629"} aria-pressed={favoriteServiceIds.includes(chosen.id)} onClick={() => void toggleFavorite(chosen.id)}>{favoriteServiceIds.includes(chosen.id) ? "\u2665" : "\u2661"}</button><b id="order-modal-title">{chosen.name}</b></div></div>
                <form onSubmit={createOrder} className="order-modal-form">
                  <div className="order-modal-summary">
                    <label><span>ط·آ§ط¸â€‍ط·آ¥ط·آ¬ط¸â€¦ط·آ§ط¸â€‍ط¸ظ¹</span><strong>{money(getOrderPreviewTotal(chosen, quantity, billingAmount),chosen.currency)}</strong></label>
                    {chosen.allowCustomAmount ? <label><span>ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط›</span><input className="modal-number" type="number" inputMode="decimal" min={chosen.minimumOrderAmount??500} max="100000000" step="0.01" value={billingAmount} onChange={e=>{setBillingAmount(e.target.value);setError("");}} aria-invalid={Boolean(customAmountValidationError)} required /></label> : Array.isArray(chosen.supplierQtyValues) && chosen.supplierQtyValues.length > 0 ? <label><span>ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ©</span><select className="modal-number" value={quantity} onChange={e=>{setQuantity(e.target.value);setError("");}} aria-invalid={Boolean(quantityValidationError)} required>{chosen.supplierQtyValues.map((value: any) => <option key={String(value)} value={String(value)}>{String(value)}</option>)}</select></label> : <label><span>ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ©</span><input className="modal-number" type="number" inputMode="numeric" min={chosen.supplierQtyValues && typeof chosen.supplierQtyValues === "object" ? Number(chosen.supplierQtyValues.min ?? 1) : 1} max={chosen.supplierQtyValues && typeof chosen.supplierQtyValues === "object" ? Number(chosen.supplierQtyValues.max ?? chosen.supplierQtyValues.min ?? 1) : 1} step="1" value={quantity} onChange={e=>{setQuantity(e.target.value);setError("");}} aria-invalid={Boolean(quantityValidationError)} required /></label>}
                  </div>
                  {!chosen.allowCustomAmount && <p className="order-modal-hint">ط·آ³ط·آ¹ط·آ± ط·آ§ط¸â€‍ط¸ث†ط·آ­ط·آ¯ط·آ©: {unitMoney(chosen.price/(chosen.packageQuantity??1),chosen.currency)} ط¢آ· ط·آ±ط·آ³ط¸ث†ط¸â€¦ ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©: {money(Number(chosen.serviceFee??0),chosen.currency)}</p>}{chosen.currency === "TRY" && exchangeRates && Number(exchangeRates.usdToTry) > 0 && <p className="order-modal-hint">ط·آ§ط¸â€‍ط¸â€ڑط¸ظ¹ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط·ع¾ط¸â€ڑط·آ±ط¸ظ¹ط·آ¨ط¸ظ¹ط·آ© ط·آ¨ط·آ§ط¸â€‍ط·آ¯ط¸ث†ط¸â€‍ط·آ§ط·آ±: {money((getOrderPreviewTotal(chosen, quantity, billingAmount))/exchangeRates.usdToTry,"USD")} ط¢آ· ط·آ¥ط·آ°ط·آ§ ط¸â€‍ط¸â€¦ ط¸ظ¹ط¸ئ’ط¸ظ¾ط¸ع¯ ط·آ±ط·آµط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€‍ط¸ظ¹ط·آ±ط·آ© ط¸ث†ط¸ئ’ط·آ§ط¸â€  ط·آ±ط·آµط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ¯ط¸ث†ط¸â€‍ط·آ§ط·آ± ط¸â€¦ط·ع¾ط·آ§ط·آ­ط·آ§ط¸â€¹ط·إ’ ط·آ³ط¸ظ¹ط¸عˆط·آ®ط·آµط¸â€¦ ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط› ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ث†ط¸â€کط¸â€‍ ط·آ¨ط·آ§ط¸â€‍ط·آ¯ط¸ث†ط¸â€‍ط·آ§ط·آ± ط¸ث†ط¸ظ¾ط¸â€ڑ ط·آ³ط·آ¹ط·آ± ط·آ§ط¸â€‍ط·آµط·آ±ط¸ظ¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط¸ث†ط·آ¸.</p>}
                  <div className="service-terms-inline"><p><b>ط¸ث†ط¸â€ڑط·ع¾ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط¸ث†ط¸â€ڑط·آ¹:</b> {chosen.estimatedTime || "ط·ط›ط¸ظ¹ط·آ± ط¸â€¦ط·آ­ط·آ¯ط·آ¯ ط·آ¨ط·آ¹ط·آ¯ط·â€؛ ط·آ§ط·آ³ط·آ£ط¸â€‍ ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط¸â€ڑط·آ¨ط¸â€‍ ط·ع¾ط·آ£ط¸ئ’ط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨."}</p><p><b>ط·آ³ط¸ظ¹ط·آ§ط·آ³ط·آ© ط·آ§ط¸â€‍ط·آ§ط·آ³ط·ع¾ط·آ±ط·آ¯ط·آ§ط·آ¯:</b> {chosen.refundPolicy || "ط·ع¾ط¸عˆط·آ±ط·آ§ط·آ¬ط·آ¹ ط·آ§ط¸â€‍ط·آ­ط·آ§ط¸â€‍ط·آ© ط¸ث†ط¸ظ¾ط¸â€ڑ ط·آ´ط·آ±ط¸ث†ط·آ· ط·آ§ط¸â€‍ط·آ§ط·آ³ط·ع¾ط·آ®ط·آ¯ط·آ§ط¸â€¦ ط¸ث†ط·آ·ط·آ¨ط¸ظ¹ط·آ¹ط·آ© ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©. ط·ع¾ط¸ث†ط·آ§ط·آµط¸â€‍ ط¸â€¦ط·آ¹ ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط¸â€ڑط·آ¨ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨."}</p></div>
                  {Array.isArray(chosen.supplierParams) && chosen.supplierParams.length > 0 ? chosen.supplierParams.map((param: string) => <label className="order-target-field" key={param}>{param}<input value={supplierParamValues[param] || ""} onChange={e=>setSupplierParamValues(current=>({ ...current, [param]: e.target.value }))} placeholder="" required /></label>) : <label className="order-target-field"><input value={target} onChange={e=>setTarget(e.target.value)} placeholder={chosen.allowCustomAmount?"ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط¸â€،ط·آ§ط·ع¾ط¸ظ¾ ط·آ£ط¸ث† ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ§ط·آ´ط·ع¾ط·آ±ط·آ§ط¸ئ’ / ط·آ§ط¸â€‍ط¸ظ¾ط·آ§ط·ع¾ط¸ث†ط·آ±ط·آ©":chosen.provider === "alayhamcell"?"ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ط·آ§ط·ع¾ ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط¸ظ¹ط·آ© (ط·آ¥ط¸â€  ط¸â€‍ط·آ²ط¸â€¦ط·ع¾)":"ط¸ظ¹ط·آ±ط·آ¬ط¸â€° ط·آ¥ط·آ¯ط·آ®ط·آ§ط¸â€‍ ط¸â€¦ط·آ¹ط·آ±ط¸â€کط¸ظ¾ ط·آ§ط¸â€‍ط¸â‚¬ ID ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ®ط·آ¯ط¸â€¦"} required={chosen.provider !== "alayhamcell"} /></label>}
                  {quantityValidationError && <p className="error" role="alert" aria-live="polite">{quantityValidationError}</p>}
                  {customAmountValidationError && <p className="error" role="alert" aria-live="polite">{customAmountValidationError}</p>}
                  {error && <p className="error" role="alert">{error}</p>}
                  <div className="order-modal-actions"><button type="button" className="order-cancel" disabled={busy} onClick={()=>{setOrderModalOpen(false);setSelected("");setError("");}}>ط·آ¥ط¸â€‍ط·ط›ط·آ§ط·طŒ</button><button type="submit" className="order-buy" disabled={busy || checkoutInputInvalid || (chosen.provider === "alayhamcell" && chosen.supplierPriceReady !== true)}>{busy?"ط·آ¬ط·آ§ط·آ±ط¸ع† ط·آ§ط¸â€‍ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍...":chosen.provider === "alayhamcell" ? "ط·آ´ط·آ±ط·آ§ط·طŒ ط¸â€¦ط·آ¨ط·آ§ط·آ´ط·آ±" : "ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨"}</button></div>
                  <div className="order-modal-foot"><span className="order-auto-dot">أ¢â€”عˆ</span><b>{chosen.provider === "alayhamcell" ? "ط·آ´ط·آ±ط·آ§ط·طŒ ط¸â€¦ط·آ¨ط·آ§ط·آ´ط·آ± ط·آ¢ط¸â€¦ط¸â€  ط·آ¹ط·آ¨ط·آ± ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯" : "ط·آ·ط¸â€‍ط·آ¨ ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹: ط·ع¾ط·آ±ط·آ§ط·آ¬ط·آ¹ط¸â€، ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط¸â€ڑط·آ¨ط¸â€‍ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ°"}</b></div>
                </form>
              </section>
            </div>}
          </>}
        </>}
        {customerPage === "favorites" && <section className="page-card"><h3>ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ط¸ظ¹ ط·آ§ط¸â€‍ط¸â€¦ط¸ظ¾ط·آ¶ط¸â€‍ط·آ©</h3><p className="muted">ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·ع¾ط¸ظ¹ ط·آ­ط¸ظ¾ط·آ¸ط·ع¾ط¸â€،ط·آ§ ط¸â€‍ط¸â€‍ط¸ث†ط·آµط¸ث†ط¸â€‍ ط·آ§ط¸â€‍ط·آ³ط·آ±ط¸ظ¹ط·آ¹ ط·آ¥ط¸â€‍ط¸ظ¹ط¸â€،ط·آ§.</p>{services.filter(service => isCustomerCatalogServiceVisible(service) && favoriteServiceIds.includes(service.id)).map(service => <div className="order-row" key={service.id}><div><b>{service.name}</b><p className="muted">{categoryLabel(getMainServiceCategory(service))} ط¢آ· {service.provider === "alayhamcell" && service.supplierPriceReady !== true ? "ط·آ§ط¸â€‍ط·آ³ط·آ¹ط·آ± ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ" : money(getEffectiveUserServicePrice(service),service.currency)}</p></div><div className="service-actions"><button type="button" className="secondary small" disabled={service.provider === "alayhamcell" && service.supplierPriceReady !== true} onClick={() => {if (service.provider === "alayhamcell" && service.supplierPriceReady !== true) return;setCustomerPage("home");setActiveCategory(getMainServiceCategory(service));setSelected(service.id);setQuantity(Array.isArray(service.supplierQtyValues) && service.supplierQtyValues.length ? String(service.supplierQtyValues[0]) : String(Number(service.supplierQtyValues?.min ?? 1)));setBillingAmount("");setTarget("");setSupplierParamValues({});setError("");setNotice("");setOrderModalOpen(true);}}>ط¸ظ¾ط·ع¾ط·آ­ ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©</button><button type="button" className="secondary small" onClick={() => void toggleFavorite(service.id)}>ط·آ¥ط·آ²ط·آ§ط¸â€‍ط·آ© أ¢â„¢آ¥</button></div></div>)}{favoriteServiceIds.length === 0 && <p className="muted">ط¸â€‍ط¸â€¦ ط·ع¾ط·آ¶ط¸ظ¾ ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ¥ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€¦ط¸ظ¾ط·آ¶ط¸â€‍ط·آ© ط·آ¨ط·آ¹ط·آ¯. ط·آ§ط·آ¶ط·ط›ط·آ· ط·آ¹ط¸â€‍ط¸â€° ط·آ§ط¸â€‍ط¸â€ڑط¸â€‍ط·آ¨ ط·آ¨ط·آ¬ط·آ§ط¸â€ ط·آ¨ ط·آ£ط¸ظ¹ ط·آ®ط·آ¯ط¸â€¦ط·آ© ط¸â€‍ط·آ­ط¸ظ¾ط·آ¸ط¸â€،ط·آ§.</p>}</section>}
        {customerPage === "orders" && <section className="page-card"><h3>ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ط¸ظ¹</h3>{orders.length ? <><div className="customer-order-history-list">{orders.slice((customerOrdersPage - 1) * 10, customerOrdersPage * 10).map((o, index) => <div className="order-row" key={o.id}><div><b className="customer-order-number">ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ±ط¸â€ڑط¸â€¦ {(customerOrdersPage - 1) * 10 + index + 1}</b><b>{o.serviceName}</b><p className="muted">ط·آ±ط¸â€ڑط¸â€¦ ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€ : <b>{o.supplierOrderId || o.displayId || o.id}</b></p>{o.supplierOrderId && <p className="muted">ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¯ط·آ§ط·آ®ط¸â€‍ط¸ظ¹: {o.displayId || o.id}</p>}<p className="muted">ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ® ط¸ث†ط¸ث†ط¸â€ڑط·ع¾ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨: <b>{orderDateTime(o.createdAt)}</b></p><p className="muted">{o.target}</p><p className="muted">ط·آ§ط¸â€‍ط¸ئ’ط¸â€¦ط¸ظ¹ط·آ©: {o.quantity ?? 1} ط£â€” {money(o.unitPrice ?? o.amount,o.currency)}</p>{Number(o.serviceFee ?? 0) > 0 && <p className="muted">ط·آ±ط·آ³ط¸ث†ط¸â€¦ ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ©: {money(Number(o.serviceFee),o.currency)}</p>}<p className="muted">ط·آ§ط¸â€‍ط·آ¥ط·آ¬ط¸â€¦ط·آ§ط¸â€‍ط¸ظ¹: {money(o.amount,o.currency)}</p>{o.serviceCurrency && o.serviceCurrency !== o.currency && <p className="muted">ط·آ³ط·آ¹ط·آ± ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ© ط·آ§ط¸â€‍ط·آ£ط·آµط¸â€‍ط¸ظ¹: {money(Number(o.serviceAmount || 0),o.serviceCurrency)} ط¢آ· ط·آ³ط·آ¹ط·آ± ط·آ§ط¸â€‍ط·آµط·آ±ط¸ظ¾ ط¸ث†ط¸â€ڑط·ع¾ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨: {Number(o.exchangeRate || 0).toLocaleString("ar",{maximumFractionDigits:6})}</p>}{o.fulfillment === "api" && o.supplierOrderId && <p className="muted">ط·آ±ط¸â€ڑط¸â€¦ ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯: <b>{o.supplierOrderId}</b></p>}{o.fulfillment === "api" && o.supplierManualDecision && <p className="muted">ط·آ§ط¸â€‍ط¸â€ڑط·آ±ط·آ§ط·آ± ط·آ§ط¸â€‍ط¸â€ ط¸â€،ط·آ§ط·آ¦ط¸ظ¹: ط·آ­ط¸عˆط·آ³ط¸â€¦ ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹ط·آ§ط¸â€¹ ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ({o.supplierManualDecision === "completed" ? "ط¸â€ ط·آ¬ط·آ§ط·آ­" : "ط¸ظ¾ط·آ´ط¸â€‍"})</p>}{o.fulfillment === "api" && <p className="muted">ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯: {o.supplierStatus === "accept" ? "ط·ع¾ط¸â€¦ ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€  ط¸ث†ط·آ§ط¸â€‍ط·آ¥ط¸ئ’ط¸â€¦ط·آ§ط¸â€‍ ط·ع¾ط¸â€‍ط¸â€ڑط·آ§ط·آ¦ط¸ظ¹ط·آ§ط¸â€¹" : o.supplierStatus === "reject" ? "ط·آ±ط¸ظ¾ط·آ¶ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ ط¸ث†ط·ع¾ط¸â€¦ ط·ع¾ط·آ­ط·آ±ط¸ظ¹ط·آ± ط·آ§ط¸â€‍ط·آ­ط·آ¬ط·آ²" : o.supplierStatus === "wait" ? "ط·آ¨ط·آ§ط¸â€ ط·ع¾ط·آ¸ط·آ§ط·آ± ط¸â€ ط·ع¾ط¸ظ¹ط·آ¬ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯" : "ط·آ¬ط·آ§ط·آ±ط¸ع† ط·آ§ط¸â€‍ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ ط¸â€¦ط¸â€  ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯"}</p>}{o.fulfillment === "api" && Array.isArray(o.supplierReply) && o.supplierReply.length > 0 && <p className="muted"><b>ط·آ±ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯:</b> {o.supplierReply.join(" | ")}</p>}{o.fulfillment === "api" && o.status === "rejected" && o.supplierStatusDetail && <p className="muted">ط·آ³ط·آ¨ط·آ¨ ط·آ§ط¸â€‍ط·آ±ط¸ظ¾ط·آ¶: {o.supplierStatusDetail}</p>}{o.estimatedTime && <p className="muted">ط¸ث†ط¸â€ڑط·ع¾ ط·آ§ط¸â€‍ط·ع¾ط¸â€ ط¸ظ¾ط¸ظ¹ط·آ° ط·آ§ط¸â€‍ط¸â€¦ط·ع¾ط¸ث†ط¸â€ڑط·آ¹ ط·آ¹ط¸â€ ط·آ¯ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨: {o.estimatedTime}</p>}{o.refundPolicy && <p className="muted">ط·آ³ط¸ظ¹ط·آ§ط·آ³ط·آ© ط·آ§ط¸â€‍ط·آ§ط·آ³ط·ع¾ط·آ±ط·آ¯ط·آ§ط·آ¯: {o.refundPolicy}</p>}{o.fulfillment === "api" && !["completed","rejected"].includes(o.status) && <button type="button" className="secondary small" disabled={orderCheckBusyId === o.id} onClick={() => void checkSupplierOrderStatus(o)}>{orderCheckBusyId === o.id ? "ط·آ¬ط·آ§ط·آ±ط¸ع† ط¸ظ¾ط·آ­ط·آµ ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯..." : "ط¸ظ¾ط·آ­ط·آµ ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط¸â€¦ط¸ث†ط·آ±ط·آ¯ ط·آ§ط¸â€‍ط·آ¢ط¸â€ "}</button>}</div><span className="status">{statusName[o.status] ?? o.status}</span></div>)}</div>{Math.ceil(orders.length / 10) > 1 && <nav className="customer-order-pagination" aria-label="ط·آµط¸ظ¾ط·آ­ط·آ§ط·ع¾ ط·آ³ط·آ¬ط¸â€‍ ط·آ§ط¸â€‍ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾">{Array.from({ length: Math.ceil(orders.length / 10) }, (_, index) => index + 1).map(page => <button type="button" key={page} className={customerOrdersPage === page ? "active" : "secondary"} aria-current={customerOrdersPage === page ? "page" : undefined} onClick={() => setCustomerOrdersPage(page)}>{page}</button>)}</nav>}</> : <p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ¨ط·آ¹ط·آ¯.</p>}</section>}{customerPage === "wallet" && <section className="wallet-card page-card">
          <div className="wallet-heading"><div><span className="eyebrow">ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·ع¾ط¸ظ¹</span><h3>ط·آ±ط·آµط¸ظ¹ط·آ¯ط¸ئ’ ط·آ§ط¸â€‍ط·آ­ط·آ§ط¸â€‍ط¸ظ¹</h3></div><span className="status">{walletData.walletType === "postpaid" ? "ط·آ¢ط·آ¬ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ¯ط¸ظ¾ط·آ¹" : "ط¸â€¦ط·آ³ط·آ¨ط¸â€ڑط·آ© ط·آ§ط¸â€‍ط·آ¯ط¸ظ¾ط·آ¹"}</span></div>
          <div className="wallet-balances">{["TRY","USD","SYP"].map(c => {
            const balance = Number(walletData.balances?.[c] || 0);
            const reserved = Number(walletData.reservedBalances?.[c] || 0);
            return <div className="wallet-balance" key={c}><small>{c}</small><strong>{unitMoney(balance,c)}</strong><small>ط¸â€¦ط·آ­ط·آ¬ط¸ث†ط·آ²: {unitMoney(reserved,c)}</small><small>ط¸â€¦ط·ع¾ط·آ§ط·آ­: {unitMoney(Math.max(0,balance-reserved),c)}</small></div>;
          })}</div>
          {walletData.walletType === "postpaid" && <p className="muted">ط·آ§ط¸â€‍ط·آ­ط·آ¯ ط·آ§ط¸â€‍ط·آ§ط·آ¦ط·ع¾ط¸â€¦ط·آ§ط¸â€ ط¸ظ¹: {unitMoney(Number(walletData.creditLimit || 0), walletData.creditLimitCurrency || "TRY")} ط¢آ· ط·آ§ط¸â€‍ط¸â€¦ط·آ³ط·ع¾ط·آ­ط¸â€ڑ: {unitMoney(Number(walletData.debts?.[walletData.creditLimitCurrency || "TRY"] || 0), walletData.creditLimitCurrency || "TRY")}</p>}
          <h3>ط¸â€¦ط¸â€‍ط·آ®ط·آµ ط·آ§ط¸â€‍ط·آ­ط·آ±ط¸ئ’ط·آ§ط·ع¾ ط¢آ· ط·آ¢ط·آ®ط·آ± 50 ط·آ­ط·آ±ط¸ئ’ط·آ©</h3>
          <div className="wallet-balances wallet-ledger-summary">
            {["TRY","USD","SYP"].map(c => <div className="wallet-balance" key={c}><small>ط·آ¥ط·آ¬ط¸â€¦ط·آ§ط¸â€‍ط¸ظ¹ ط·آ§ط¸â€‍ط¸â€¦ط·آ´ط·ع¾ط·آ±ط¸ظ¹ط·آ§ط·ع¾ ط¢آ· {c}</small><strong>{unitMoney(walletTransactions.filter(t => t.type === "purchase" && t.currency === c).reduce((n,t) => n + Math.abs(Number(t.amount || 0)),0),c)}</strong><small>ط·آ§ط¸â€‍ط¸ث†ط·آ§ط·آ±ط·آ¯: {unitMoney(walletTransactions.filter(t => t.currency === c && t.amount > 0).reduce((n,t) => n + Number(t.amount || 0),0),c)}</small><small>ط·آ§ط¸â€‍ط·آµط·آ§ط·آ¯ط·آ±: {unitMoney(walletTransactions.filter(t => t.currency === c && t.amount < 0).reduce((n,t) => n + Math.abs(Number(t.amount || 0)),0),c)}</small><small>ط¸â€¦ط·آ¯ط¸ظ¹ط¸â€ : {unitMoney(Number(walletData.debts?.[c] || 0),c)}</small></div>)}
          </div>
          <h3>ط·آ³ط·آ¬ط¸â€‍ ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·آ©</h3>{walletTransactions.length ? walletTransactions.slice((customerWalletTransactionsPage - 1) * 10, customerWalletTransactionsPage * 10).map((t, index) => <div className="wallet-history wallet-ledger-row" key={t.id}><div><b className="wallet-transaction-number">{"\u0627\u0644\u0639\u0645\u0644\u064a\u0629 \u0631\u0642\u0645 " + ((customerWalletTransactionsPage - 1) * 10 + index + 1)}</b><b>{walletTransactionTitle(t)}</b><small>{walletDateTime(t.createdAt)}</small>{(t.balanceBefore !== undefined || t.balanceAfter !== undefined) && <small><s>{t.balanceBefore !== undefined ? unitMoney(t.balanceBefore,t.currency) : "أ¢â‚¬â€‌"}</s> أ¢â€ â€™ {t.balanceAfter !== undefined ? unitMoney(t.balanceAfter,t.currency) : "أ¢â‚¬â€‌"}</small>}{t.description && <small>{t.description}</small>}</div><strong className={t.amount < 0 ? "wallet-amount-out" : "wallet-amount-in"}>{walletSignedAmount(t)}</strong></div>) : <p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ­ط·آ±ط¸ئ’ط·آ§ط·ع¾ ط¸â€¦ط·آ§ط¸â€‍ط¸ظ¹ط·آ© ط·آ¨ط·آ¹ط·آ¯.</p>}{walletTransactions.length > 10 && <nav className="customer-order-pagination wallet-transaction-pagination" aria-label="Wallet transaction pages">{Array.from({ length: Math.ceil(walletTransactions.length / 10) }, (_, index) => index + 1).map(page => <button type="button" key={page} className={customerWalletTransactionsPage === page ? "active" : "secondary"} aria-current={customerWalletTransactionsPage === page ? "page" : undefined} onClick={() => setCustomerWalletTransactionsPage(page)}>{page}</button>)}</nav>}{walletTransactionsHasMore && <button type="button" className="secondary small" onClick={() => void loadMoreWalletTransactions()}>ط·ع¾ط·آ­ط¸â€¦ط¸ظ¹ط¸â€‍ 50 ط·آ­ط·آ±ط¸ئ’ط·آ© ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط¸ظ¹ط·آ©</button>}<p className="muted wallet-ledger-footnote">ط·آ§ط¸â€‍ط·آ¥ط·آ¬ط¸â€¦ط·آ§ط¸â€‍ط¸ظ¹ط·آ§ط·ع¾ ط¸â€¦ط·آ­ط·آ³ط¸ث†ط·آ¨ط·آ© ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ­ط·آ±ط¸ئ’ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط¸â€¦ط·آ­ط¸â€¦ط¸â€کط¸â€‍ط·آ© ط·آ­ط·ع¾ط¸â€° ط·آ§ط¸â€‍ط·آ¢ط¸â€ .</p>
        </section>}
        {customerPage === "deposit" && <section className="page-card"><h3>ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ±ط·آµط¸ظ¹ط·آ¯</h3><p className="muted">ط·آ£ط·آ±ط·آ³ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸ث†ط·آ³ط¸ظ¹ط·ع¾ط¸â€¦ ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·ع¾ط¸â€، ط¸â€¦ط¸â€  ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط¸â€ڑط·آ¨ط¸â€‍ ط·آ¥ط·آ¶ط·آ§ط¸ظ¾ط·آ© ط·آ§ط¸â€‍ط·آ±ط·آµط¸ظ¹ط·آ¯.</p>
          {depositRequests.some(r => r.status === "pending") ? <div className="notice"><strong>ط¸â€‍ط·آ¯ط¸ظ¹ط¸ئ’ ط·آ·ط¸â€‍ط·آ¨ ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹ ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ©.</strong><p>ط¸â€‍ط·آ§ ط¸ظ¹ط¸â€¦ط¸ئ’ط¸â€ ط¸ئ’ ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ¬ط·آ¯ط¸ظ¹ط·آ¯ ط¸â€ڑط·آ¨ط¸â€‍ ط·آ£ط¸â€  ط·ع¾ط¸â€ڑط·آ¨ط¸â€‍ ط·آ§ط¸â€‍ط·آ¥ط·آ¯ط·آ§ط·آ±ط·آ© ط·آ·ط¸â€‍ط·آ¨ط¸ئ’ ط·آ§ط¸â€‍ط·آ­ط·آ§ط¸â€‍ط¸ظ¹ ط·آ£ط¸ث† ط·ع¾ط·آ±ط¸ظ¾ط·آ¶ط¸â€،. ط·ع¾ط·آ§ط·آ¨ط·آ¹ ط·آ­ط·آ§ط¸â€‍ط·آ© ط·آ·ط¸â€‍ط·آ¨ط¸ئ’ ط·آ£ط·آ¯ط¸â€ ط·آ§ط¸â€،.</p></div> : <form onSubmit={submitDepositRequest}>
            <div className="two"><label>ط·آ§ط¸â€‍ط¸â€¦ط·آ¨ط¸â€‍ط·ط›<input type="number" min="0.01" step="0.01" value={depositAmount} onChange={e => setDepositAmount(e.target.value)} required /></label><label>ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط·آ©<select value={depositCurrency} onChange={e => setDepositCurrency(e.target.value)}><option>TRY</option><option>USD</option><option>SYP</option></select></label></div>
             {depositPreviewCredit && <button type="button" className="secondary deposit-credit-preview" onClick={() => setNotice("\u0627\u0644\u0645\u0628\u0644\u063a \u0645\u062d\u0633\u0648\u0628 \u0648\u0641\u0642 \u0633\u0639\u0631 \u0635\u0631\u0641 \u0627\u0644\u0645\u062d\u0627\u0641\u0638 \u0627\u0644\u062d\u0627\u0644\u064a.")}>{String.fromCharCode(0x0627,0x0644,0x0645,0x0628,0x0644,0x063a,0x0020,0x0627,0x0644,0x0630,0x064a,0x0020,0x0633,0x064a,0x064f,0x0636,0x0627,0x0641,0x0020,0x0641,0x0639,0x0644,0x064a,0x0627,0x064b,0x0020,0x0644,0x0644,0x0645,0x062d,0x0641,0x0638,0x0629,0x003a)} {money(depositPreviewCredit.addedToBalance, "TRY")}</button>}{depositPreviewCredit && depositPreviewCredit.appliedToDebt > 0 && <p className="muted">{String.fromCharCode(0x0633,0x064a,0x064f,0x062e,0x0635,0x064e,0x0645,0x0020,0x0645,0x0646,0x0020,0x0627,0x0644,0x0645,0x0628,0x0644,0x063a,0x0020,0x0644,0x0633,0x062f,0x0627,0x062f,0x0020,0x0627,0x0644,0x0645,0x0633,0x062a,0x062d,0x0642,0x0627,0x062a,0x003a)} {money(depositPreviewCredit.appliedToDebt, "TRY")}.</p>}
            <label>ط·آ·ط·آ±ط¸ظ¹ط¸â€ڑط·آ© ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹<select value={depositMethod} onChange={e => setDepositMethod(e.target.value)}><option>ط·ع¾ط·آ­ط¸ث†ط¸ظ¹ط¸â€‍ ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹</option><option>ط·آ´ط·آ§ط¸â€¦ ط¸ئ’ط·آ§ط·آ´ - ط·آ·ط¸â€‍ط·آ¨ ط¸ظ¹ط·آ¯ط¸ث†ط¸ظ¹</option><option>ط¸â€ ط¸â€ڑط·آ¯ط·آ§ط¸â€¹</option></select></label>
             <label className="deposit-receipt-upload"><span>{String.fromCharCode(0x0631,0x0641,0x0639,0x0020,0x0645,0x0644,0x0641,0x0020,0x0625,0x0634,0x0639,0x0627,0x0631,0x0020,0x0627,0x0644,0x062a,0x062d,0x0648,0x064a,0x0644)}</span><input type="file" accept="image/*" onChange={e => { void chooseDepositReceipt(e.target.files?.[0]); e.currentTarget.value = ""; }} /></label>
             {depositReceiptDataUrl && <div className="deposit-receipt-preview"><img src={depositReceiptDataUrl} alt="Transfer receipt preview" /><button type="button" className="secondary small" onClick={() => setDepositReceiptDataUrl("")}>{String.fromCharCode(0x0625,0x0632,0x0627,0x0644,0x0629,0x0020,0x0627,0x0644,0x0635,0x0648,0x0631,0x0629)}</button></div>}
            <p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط·آ±ط·آ³ط¸â€‍ ط¸ئ’ط¸â€‍ط¸â€¦ط·آ© ط¸â€¦ط·آ±ط¸ث†ط·آ± ط·آ£ط¸ث† ط·آ±ط¸â€¦ط·آ² ط·ع¾ط·آ­ط¸â€ڑط¸â€ڑ ط·آ£ط¸ث† ط·آ¨ط¸ظ¹ط·آ§ط¸â€ ط·آ§ط·ع¾ ط·آ¯ط·آ®ط¸ث†ط¸â€‍. ط¸â€،ط·آ°ط·آ§ ط·آ·ط¸â€‍ط·آ¨ ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ© ط¸ظ¾ط¸â€ڑط·آ·.</p><button disabled={busy || !depositReceiptDataUrl}>ط·آ¥ط·آ±ط·آ³ط·آ§ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹</button>
          </form>}
          <h3>ط·آ³ط·آ¬ط¸â€‍ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹</h3>{depositRequests.length ? depositRequests.map(r => <div className="wallet-history" key={r.id}><span>ط·آ±ط¸â€ڑط¸â€¦ ط·آ§ط¸â€‍ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹: {r.displayId || r.id} ط¢آ· {r.method} ط¢آ· {r.status === "pending" ? "ط¸â€ڑط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط¸â€¦ط·آ±ط·آ§ط·آ¬ط·آ¹ط·آ©" : r.status === "approved" ? "ط·ع¾ط¸â€¦ ط·آ§ط¸â€‍ط·آ§ط·آ¹ط·ع¾ط¸â€¦ط·آ§ط·آ¯" : "ط¸â€¦ط·آ±ط¸ظ¾ط¸ث†ط·آ¶"}</span><small>ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ® ط¸ث†ط¸ث†ط¸â€ڑط·ع¾ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸â€‍ط¸ظ¹ط·آ©: {orderDateTime(r.createdAt)}</small><b>{money(r.amount,r.currency)}</b></div>) : <p className="muted">ط¸â€‍ط·آ§ ط·ع¾ط¸ث†ط·آ¬ط·آ¯ ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ ط·آ¥ط¸ظ¹ط·آ¯ط·آ§ط·آ¹.</p>}
        </section>}
        {customerPage === "account" && <section className="page-card account-page"><div className="account-avatar">{photoDataUrl ? <img src={photoDataUrl} alt="ط·آ§ط¸â€‍ط·آµط¸ث†ط·آ±ط·آ© ط·آ§ط¸â€‍ط·آ´ط·آ®ط·آµط¸ظ¹ط·آ©" /> : "أ¢â„¢â„¢"}</div>
          <h3>{profile?.displayName || "ط¸â€¦ط¸â€‍ط¸ظ¾ط¸ظ¹ ط·آ§ط¸â€‍ط·آ´ط·آ®ط·آµط¸ظ¹"}</h3><p className="muted">{user.email}</p><p className="status">ط·آ±ط¸â€ڑط¸â€¦ ط·آ­ط·آ³ط·آ§ط·آ¨ط¸ئ’: {profile?.accountNumber || "ط·آ¬ط·آ§ط·آ±ط¸ع† ط·آ§ط¸â€‍ط·ع¾ط·آ¬ط¸â€،ط¸ظ¹ط·آ²..."}</p>
          {!customerProfileEditing ? <button type="button" className="profile-edit-toggle" onClick={() => { setCustomerProfileEditing(true); setError(""); setNotice(""); }}>ط·ع¾ط·آ¹ط·آ¯ط¸ظ¹ط¸â€‍ ط·آ§ط¸â€‍ط¸â€¦ط¸â€‍ط¸ظ¾ ط·آ§ط¸â€‍ط·آ´ط·آ®ط·آµط¸ظ¹</button> : <form className="profile-form" onSubmit={saveCustomerProfile}>
            <label>ط·آ§ط¸â€‍ط·آµط¸ث†ط·آ±ط·آ© ط·آ§ط¸â€‍ط·آ´ط·آ®ط·آµط¸ظ¹ط·آ©<input type="file" accept="image/*" onChange={e => chooseProfilePhoto(e.target.files?.[0])} /></label>
            {photoDataUrl && <button type="button" className="secondary small" onClick={() => setPhotoDataUrl("")}>ط·آ¥ط·آ²ط·آ§ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آµط¸ث†ط·آ±ط·آ©</button>}
            <div className="two"><label>ط·آ§ط·آ³ط¸â€¦ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍<input value={customerName} onChange={e => setCustomerName(e.target.value)} maxLength={80} required /></label><label>ط·آ§ط¸â€‍ط¸ئ’ط¸â€ ط¸ظ¹ط·آ©<input value={surname} onChange={e => setSurname(e.target.value)} maxLength={80} required /></label></div>
            <label>ط·ع¾ط·آ§ط·آ±ط¸ظ¹ط·آ® ط·آ§ط¸â€‍ط¸â€¦ط¸ظ¹ط¸â€‍ط·آ§ط·آ¯<input type="date" value={birthDate} onChange={e => setBirthDate(e.target.value)} /></label>
            <label>ط·آ£ط¸ظ¹ط·آ¯ط¸ظ¹ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ<input value={applicationId} onChange={e => setApplicationId(e.target.value)} maxLength={100} placeholder="ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط·آ£ط¸ظ¹ط·آ¯ط¸ظ¹ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ" /></label>
            <label>ط·آ§ط·آ³ط¸â€¦ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ<input value={applicationName} onChange={e => setApplicationName(e.target.value)} maxLength={100} placeholder="ط·آ£ط·آ¯ط·آ®ط¸â€‍ ط·آ§ط·آ³ط¸â€¦ ط·آ§ط¸â€‍ط·ع¾ط·آ·ط·آ¨ط¸ظ¹ط¸â€ڑ" /></label>
            <label>ط·آ§ط¸â€‍ط·آ¨ط·آ±ط¸ظ¹ط·آ¯ ط·آ§ط¸â€‍ط·آ¥ط¸â€‍ط¸ئ’ط·ع¾ط·آ±ط¸ث†ط¸â€ ط¸ظ¹<input value={user.email || ""} readOnly /></label>
            <label>ط·آ±ط¸â€ڑط¸â€¦ ط·آ­ط·آ³ط·آ§ط·آ¨ ط·آ§ط¸â€‍ط·آ¹ط¸â€¦ط¸ظ¹ط¸â€‍<input value={profile?.accountNumber ?? "ط·آ¬ط·آ§ط·آ±ط¸ع† ط·آ§ط¸â€‍ط·ع¾ط·آ¬ط¸â€،ط¸ظ¹ط·آ²..."} readOnly /></label>
            <button disabled={busy}>{busy ? "ط·آ¬ط·آ§ط·آ±ط¸ع† ط·آ§ط¸â€‍ط·آ­ط¸ظ¾ط·آ¸..." : "ط·آ­ط¸ظ¾ط·آ¸ ط·آ§ط¸â€‍ط¸â€¦ط¸â€‍ط¸ظ¾ ط·آ§ط¸â€‍ط·آ´ط·آ®ط·آµط¸ظ¹"}</button>
          </form>}
          </section>}
      </>}
    </section>}
    {user && (profile?.role !== "admin" || isAdminStorefront) && <nav className="bottom-nav"><button className={customerPage==="home"?"selected":""} type="button" onClick={() => {setCustomerPage("home");setActiveCategory("");setSelectedSearchApp("");setOrderModalOpen(false);setSelected("");}}>أ¢إ’â€ڑ<small>ط·آ§ط¸â€‍ط·آ±ط·آ¦ط¸ظ¹ط·آ³ط¸ظ¹ط·آ©</small></button><button className={customerPage==="orders"?"selected":""} type="button" onClick={() => setCustomerPage("orders")}>ظ‹ع؛â€؛â€™<small>ط·آ·ط¸â€‍ط·آ¨ط·آ§ط·ع¾ط¸ظ¹</small></button><button className={customerPage==="wallet"?"selected":""} type="button" onClick={() => setCustomerPage("wallet")}>أ¢â€“آ£<small>ط¸â€¦ط·آ­ط¸ظ¾ط·آ¸ط·ع¾ط¸ظ¹</small></button><button className={customerPage==="account"?"selected":""} type="button" onClick={() => setCustomerPage("account")}>أ¢â„¢â„¢<small>ط·آ­ط·آ³ط·آ§ط·آ¨ط¸ظ¹</small></button></nav>}
    <footer>ط¢آ© ط¤آ°bnalarabstore ط¢آ· ط¸â€¦ط¸â€ ط·آµط·آ© ط·آ§ط¸â€‍ط·آ´ط·آ­ط¸â€  ط¸ث†ط·آ§ط¸â€‍ط·آ®ط·آ¯ط¸â€¦ط·آ§ط·ع¾ ط·آ§ط¸â€‍ط·آ±ط¸â€ڑط¸â€¦ط¸ظ¹ط·آ© ط¢آ· <a href="/faq">ط·آ§ط¸â€‍ط·آ£ط·آ³ط·آ¦ط¸â€‍ط·آ© ط·آ§ط¸â€‍ط·آ´ط·آ§ط·آ¦ط·آ¹ط·آ©</a> ط¢آ· <a href="/terms">ط·آ´ط·آ±ط¸ث†ط·آ· ط·آ§ط¸â€‍ط·آ§ط·آ³ط·ع¾ط·آ®ط·آ¯ط·آ§ط¸â€¦</a> ط¢آ· <a href="/privacy-policy">ط·آ³ط¸ظ¹ط·آ§ط·آ³ط·آ© ط·آ§ط¸â€‍ط·آ®ط·آµط¸ث†ط·آµط¸ظ¹ط·آ©</a> ط¢آ· <a href="https://wa.me/905366303897" target="_blank" rel="noreferrer">ط·ع¾ط¸ث†ط·آ§ط·آµط¸â€‍ ط¸â€¦ط·آ¹ط¸â€ ط·آ§</a></footer>
  </main>;
}