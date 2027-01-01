import { planOrderSettlement } from "../../shared/order-lifecycle.mjs";
import { useEffect, useMemo, useRef, useState } from "react";
import { calculateOrderPricing } from "../../shared/pricing-core.mjs";
import { createUserWithEmailAndPassword, EmailAuthProvider, getAdditionalUserInfo, GoogleAuthProvider, linkWithCredential, onAuthStateChanged, reauthenticateWithPopup, signInWithEmailAndPassword, signInWithPopup, signOut, type User } from "firebase/auth";
import { auth, db, firebaseConfig, firebaseVapidKey, functions } from "./firebase";
import { getMessaging, getToken, isSupported, onMessage } from "firebase/messaging";
import { httpsCallable } from "firebase/functions";
import { getCategoryArtwork } from "./categoryArtwork";
import LegalPage from "./LegalPage";
import FaqPage from "./FaqPage";
import ApprovedAlayhamCatalog from "./ApprovedAlayhamCatalog";
import StoreCategoryManagement from "./StoreCategoryManagement";
import {
  addDoc, collection, doc, documentId, getDoc, getDocs, onSnapshot, orderBy, query,
  serverTimestamp, setDoc, updateDoc, deleteDoc, where, limit, startAfter, runTransaction
} from "firebase/firestore";

const STORE_OWNER_ADMIN_UID = "MSch8kbQtcbJd8bZwZUyMqIahcs2";

type Profile = { uid: string; accountNumber?: number; email: string; displayName?: string; customerName?: string; surname?: string; birthDate?: string; applicationId?: string; applicationName?: string; photoDataUrl?: string; role: "customer" | "admin"; customPrices?: Record<string, number>; customMarkupPercent?: number; customServiceMarkupPercents?: Record<string, number> };


type Service = { id: string; name: string; category: string; storeCategory?: string; description?: string; imageUrl?: string; catalogVisible?: boolean; packageQuantity?: number; price: number; currency: string; enabled: boolean; allowCustomAmount?: boolean; minimumOrderAmount?: number; minQuantity?: number; maxQuantity?: number; pricingMode?: string; quantityTiers?: Array<{ minQuantity: number; maxQuantity: number; unitPrice: string }>; serviceFee?: number; estimatedTime?: string; refundPolicy?: string; provider?: string; supplierProductId?: string; supplierPrice?: string; supplierCurrency?: string; supplierProductType?: string; supplierParams?: string[]; supplierQtyValues?: any; supplierAvailable?: boolean; supplierUnavailable?: boolean; supplierOrderable?: boolean; supplierAutoDisabled?: boolean; pricePending?: boolean; supplierPriceReady?: boolean };
type Order = { id: string; displayId?: number; userId: string; customerEmail?: string; customerName?: string; serviceId: string; supplierProductId?: string; serviceName: string; target: string; quantity?: number; packageQuantity?: number; unitPrice?: number; unitPriceExact?: string; serviceFee?: number; amount: number; amountExact?: string; currency: string; serviceAmount?: number; serviceAmountExact?: string; serviceCurrency?: string; exchangeRate?: number; status: string; fulfillment?: "manual" | "api"; executionChannel?: string; phoneExecutionStatus?: string; phoneExecutionDetail?: string; phoneCustomerReply?: string; phoneProofAvailable?: boolean; supplierStatus?: string; supplierOrderId?: string; supplierManualDecision?: string; supplierManualReviewedBy?: string; supplierStatusDetail?: string; supplierCode?: string; supplierMessage?: string; supplierReply?: string[]; estimatedTime?: string; refundPolicy?: string; createdAt?: any; };
type ExactOrderPricing = ReturnType<typeof calculateOrderPricing> & { unitPriceExact: string; totalExact: string };
type Wallet = { walletType?: "prepaid" | "postpaid"; creditLimit?: number; creditLimitCurrency?: string; balances?: Record<string, number>; reservedBalances?: Record<string, number>; debts?: Record<string, number> };
type DepositRequest = { id: string; displayId?: number; userId: string; amount: number; currency: string; method: string; reference: string; receiptImageDataUrl?: string; walletDepositRate?: { usdFrom: number; usdToTry: number; sypFrom: number; sypToTry: number }; status: string; createdAt?: any };
type WalletTransaction = { id: string; type: string; amount: number; currency: string; description: string; serviceName?: string; displayId?: number | string; balanceBefore?: number; balanceAfter?: number; debtBefore?: number; debtAfter?: number; amountAppliedToDebt?: number; relatedRequestId?: string; relatedOrderId?: string; createdAt?: any };
type UserNotification = { id: string; title: string; message: string; kind: string; read?: boolean; createdAt?: any };

function PhoneOrderProof({ orderId, user }: { orderId: string; user: User }) {
  const [imageDataUrl, setImageDataUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void (async () => {
      try {
        const idToken = await user.getIdToken();
        const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/store/orders/" + encodeURIComponent(orderId) + "/phone-proof", {
          headers: { Authorization: "Bearer " + idToken, Accept: "application/json" },
          signal: controller.signal
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result?.ok !== true || typeof result.imageDataUrl !== "string" || !result.imageDataUrl.startsWith("data:image/png;base64,")) {
          throw new Error(result?.error || "تعذر تحميل صورة إثبات الشحن.");
        }
        if (active) setImageDataUrl(result.imageDataUrl);
      } catch {
        if (active) setFailed(true);
      }
    })();
    return () => { active = false; controller.abort(); };
  }, [orderId, user]);
  return <div className="yaahlan-order-reply"><p>تم الشحن بنجاح</p>{imageDataUrl ? <a href={imageDataUrl} target="_blank" rel="noreferrer"><img src={imageDataUrl} alt="إثبات شحن الماسات من تطبيق ياأهلان" loading="lazy" decoding="async" /></a> : <p className="muted">{failed ? "تعذر تحميل صورة إثبات الشحن." : "جار تحميل صورة إثبات الشحن..."}</p>}</div>;
}
type Announcement = { id: string; title: string; message: string; createdAt?: any; createdBy?: string };


type ServiceArtworkProps = { name: string; imageUrl?: string; category?: string; serviceId?: string; className?: string };
const catalogArtworkByName: Record<string, string> = {
  "nimo tv": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/nimo-tv.png",
  "recharge num store": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/recharge-num-store.svg",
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
  "BIGO LIVE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/bigo-live.png",
  "MICO": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mico.png",
  "YAAHLAN CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yaahlan.png",
  "AHLAN CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/ahlan-chat.png",
  "Yalla Ludo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yalla-ludo.png",
  "HAGO": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/hago.png",
  "Nimo TV": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/nimo-tv.png",
  "SUGO": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/sugo.png",
  "Poppo Live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/poppo-live.png",
  "MTN": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mtn.png",
  "SYRIATEL": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "LIKEE LIVE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/likee.png",
  "YOHO WAKA": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "TOPTOP CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/toptop.png",
  "HAYA CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/haya.jpg",
  "MIGO LIVE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/migo-live.png",
  "SOYO": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/soyo.png",
  "CHAMET": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/chamet.png",
  "UP LIVE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/uplive.png",
  "KWAI LIVE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/kwai.jpg",
  "ASHA LIVE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/asha-live.png",
  "MANGO LIVE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mango-live.jpg",
  "LIVEME": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/liveme.png",
  "JACO": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/jaco.png",
  "FALLA": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-falla.png",
  "HABBY CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-habby-chat.png",
  "7STAR": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-7star.jpg",
  "MAZAG": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-mazag.png",
  "PARTY HERO": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-party-hero.png",
  "SAMA CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-sama-chat.png",
  "SOMATCH": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-somatch.png",
  "TOP VOICE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-top-voice.png",
  "WIKOO": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-wikoo.png",
  "YAZA CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-yaza-chat.png",
  "NABD CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-nabd-chat.png",
  "VONE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-vone.png",
  "TALA PARTY": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-tala-party.webp",
  "SOHHA": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-sohha.webp",
  "MICO CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-mico-chat.webp",
  "AMAR": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-amar.webp",
  "HAMSTER LIVE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-hamster-live.webp",
  "HATI Chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-hati-chat.webp",
  "MASTI CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-masti-chat.webp",
  "SAADA CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-saada-chat.webp",
  "SANGO CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-sango-chat.webp",
  "TAYA CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-taya-chat.webp",
  "wahda": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-wahda.webp",
  "WEGO": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-wego.webp",
  "SAWALFNA CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-clickstore-sawalfna-chat.webp",
  "MAJLIS": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-majlis.webp",
  "ASWAT CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-aswat-chat.webp",
  "IMO": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-imo.webp",
  "JAWAKER": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-jawaker.webp",
  "MAZYOUN": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-mazyoun.webp",
  "PUBG TR 60": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-pubg-tr.webp",
  "EZZO CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-ezzo-chat.jpg",
  "CHATA CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-chata-chat.jpg",
  "HIGO LIVE": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-higo-live.jpg",
  "HIHA CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hiha-chat.png",
  "WANASAH CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-wanasah-chat.jpg",
  "WOHO CHAT": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-woho-chat.png",
  "AZAR": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-azar-chat.jpg",
  "LAMA LUDO": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lama-ludo.jpg",
  "Telegram followers 500": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-telegram.svg",
  "Telegram followers 1000": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-telegram.svg",
  "MTN 1 second": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/mtn.png",
  "Syriatel 1 second": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "YouTube social services": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "Facebook social services": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-facebook.svg",
  "WhatsApp social services": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-whatsapp.svg",
  "Shahid VIP subscriptions": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-shahid-vip.svg",
  "500 متابع تلجرام": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-telegram.svg",
  "1000 متابع تلجرام": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-telegram.svg",
  "LAMA LODU COIN": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lama-ludo.jpg",
  "LAMA LODU DIAMOND": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-lama-ludo.jpg",
  "أشتراك 3 أشهر": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-shahid-vip.svg",
  "أشتراك 6 أشهر": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-shahid-vip.svg",
  "اشتراك سنة": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-shahid-vip.svg",
  "اشتراك شهر": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-shahid-vip.svg",
  "اعضاء قنوات واتساب": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-whatsapp.svg",
  "تعليقات يوتيوب": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "تفاعل على منشور واتساب": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-whatsapp.svg",
  "رصيد سيريتل": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/syriatel.png",
  "لايكات يوتيوب": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "متابعين حساب فيسبوك": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-facebook.svg",
  "متابعين لصفحة فيسبوك": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-facebook.svg",
  "متابعين يوتيوب": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "متابعين يوتيوب VIP": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "مشاهدات يوتيوب": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-youtube.svg",
  "فك حظر عادي": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-whatsapp.svg",
  "Bulala_بولالا": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/clickstore-bulala.webp",
  "دانا_DANA": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-dana.png",
  "ayome": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-ayome-chat.png",
  "boli live": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-boli.png",
  "cocco l ve": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-cocco-live.png",
  "hapi live ar": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hapi-live.png",
  "hiyoo chat chat chill": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-hiyoo-chat.png",
  "party you": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-partyu.png",
  "solfa chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-soulfa.png",
  "soul crystal": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-soul-chill-crystal.webp",
  "soul elmas": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/reference-soul-chill-crystal.webp",
  "karawan chat": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-karawan.png",
  "n mo tv": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/nimo-tv.png",
  "sugo tr": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/sugo.png",
  "yaahlan chat a1": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yaahlan.png",
  "yaahlan chat a2": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yaahlan.png",
  "yoho chat a": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "yoho chat b": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "yoho chat c": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "yoho chat d": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "yoho chat e": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "yoho chat f": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yoho.png",
  "i mo": "https://ibnalarabstore-telegram.onrender.com/store-assets/products/catalog-be4-imo.webp",
};
const normalizeServiceArtworkName = (value: string): string =>
  String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase("en")
    .replace(/\u0307/g, "")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .trim();

const catalogArtworkByNormalizedName: Record<string, string> = Object.fromEntries(
  Object.entries(catalogArtworkByName).map(([name, image]) => [normalizeServiceArtworkName(name), image])
);
const getVerifiedServiceArtwork = (name: string, category = "", imageUrl = ""): string | undefined => {
  const suppliedImage = String(imageUrl || "").trim();
  if (/^(https?:\/\/|\/)/i.test(suppliedImage)) return suppliedImage;
  const normalized = normalizeServiceArtworkName(name);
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
  if (category === "ياأهلان") return "/yaahlan-official-icon.png";
  if (/\byaahlan\b/.test(normalized)) return "/yaahlan-official-icon.png";
  if (/\bahlan chat\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/ahlan-chat.png";
  if (/\byalla ludo\b/.test(normalized)) return "https://ibnalarabstore-telegram.onrender.com/store-assets/products/yalla-ludo.png";
  if (catalogArtworkByNormalizedName[normalized]) return catalogArtworkByNormalizedName[normalized];
  return getCategoryArtwork(category);
};
function ServiceArtwork({ name, imageUrl, category = "", className = "" }: ServiceArtworkProps) {
  const image = getVerifiedServiceArtwork(name, category, imageUrl);
  if (!image) return null;
  return <img className={["service-artwork", className].filter(Boolean).join(" ")} src={image} alt={name} loading="lazy" decoding="async" />;
}
type CategoryArtworkProps = { name: string; imageUrl?: string; displayName?: string };
function CategoryArtwork({ name, displayName }: CategoryArtworkProps) {
  const image = getCategoryArtwork(name, displayName);
  if (!image) return null;
  return <img src={image} alt={displayName || name} loading="eager" decoding="sync" fetchPriority="high" />;
}

const istanbulDayKey = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const value = (type: string) => parts.find(part => part.type === type)?.value || "00";
  return value("year") + "-" + value("month") + "-" + value("day");
};
const money = (n: number, currency: string) => new Intl.NumberFormat("ar-u-nu-latn", { maximumFractionDigits: 2 }).format(n) + " " + currency;
const unitMoney = (n: number, currency: string) => new Intl.NumberFormat("ar-u-nu-latn", { maximumFractionDigits: 6 }).format(n) + " " + currency;
const formatExactMoney = (value: string, currency: string) => {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value ?? "").trim());
  if (!match) return money(Number(value) || 0, currency);
  const integer = BigInt(match[2]).toLocaleString("ar-u-nu-latn");
  const fraction = (match[3] || "").replace(/0+$/, "");
  return (match[1] || "") + integer + (fraction ? "." + fraction : "") + " " + currency;
};
const walletDateTime = (value: any) => { try { const date = value?.toDate ? value.toDate() : value instanceof Date ? value : value?.seconds ? new Date(value.seconds * 1000) : null; return date ? new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(date).replace(",", "") : "التاريخ غير متوفر"; } catch { return "التاريخ غير متوفر"; } };
const walletTransactionTitle = (t: WalletTransaction) => t.type === "payment" ? "Payment ID : " + (t.displayId ?? t.relatedRequestId ?? t.id.slice(0, 8)) : t.type === "admin_credit" ? (t.displayId ? "قيد " + t.displayId : "قيد إضافة رصيد") : t.type === "purchase" ? (t.serviceName || t.description || "عملية شحن") : (t.description || "حركة محفظة");
const walletSignedAmount = (t: WalletTransaction) => (t.amount > 0 ? "+" : "") + unitMoney(t.amount, t.currency);
const convertWalletCurrencyAmount = (amount: number, from: string, to: string, rates: { usdToTry?: number; usdToSyp?: number }) => {
  const perUsd: Record<string, number> = { USD: 1, TRY: Number(rates.usdToTry), SYP: Number(rates.usdToSyp) };
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(perUsd[from]) || !Number.isFinite(perUsd[to]) || perUsd[from] <= 0 || perUsd[to] <= 0) return null;
  const converted = amount / perUsd[from] * perUsd[to];
  return Number.isFinite(converted) && converted > 0 ? Math.ceil((converted - 1e-9) * 100) / 100 : null;
};
const orderDateKey = (value: any) => { try { const date = value?.toDate ? value.toDate() : value instanceof Date ? value : value?.seconds ? new Date(value.seconds * 1000) : null; return date ? new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit" }).format(date) : ""; } catch { return ""; } };
const orderDateTime = (value: any) => { try { const date = value?.toDate ? value.toDate() : value instanceof Date ? value : value?.seconds ? new Date(value.seconds * 1000) : null; return date ? new Intl.DateTimeFormat("ar-u-nu-latn", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: true }).format(date) : "التاريخ غير متوفر"; } catch { return "التاريخ غير متوفر"; } };
const statusName: Record<string,string> = { pending: "قيد المراجعة", processing: "قيد التنفيذ", completed: "مكتمل", rejected: "مرفوض" };
const YAAHLAN_PHONE_SERVICE_ID = "yaahlan_diamonds_direct_v1";
const YAAHLAN_PHONE_PROVIDER = "yaahlan_phone";
const isQuantityPricedService = (service: Service) =>
  service.pricingMode === "fixed_quantity_rate" || service.pricingMode === "quantity_tiers";
const phoneExecutionStatusName: Record<string, string> = {
  queued: "بانتظار الهاتف",
  claimed: "استلم الهاتف الطلب",
  executing: "جارٍ التحويل من الهاتف",
  completed: "تم التحويل بنجاح",
  rejected: "فشل التحويل وأُعيد المبلغ",
  uncertain: "النتيجة غير مؤكدة وتحتاج مراجعة"
};
const getMainServiceCategory = (service: Pick<Service, "name" | "category"> & { storeCategory?: string; provider?: string }) => {
  const storedCategory = String(service.storeCategory || "").trim();
  if (storedCategory) return storedCategory;
  const value = (String(service.category || "") + " " + String(service.name || "")).toLocaleLowerCase("ar");
  if (/(pubg|free fire|freefire|mobile legends|mlbb|roblox|fortnite|valorant|steam wallet|playstation|xbox game|brawl stars|clash of|genshin|call of duty|\bgame\b|games|ألعاب|العاب|ببجي|بوبجي|فري فاير|شحن لعبة|شحن ألعاب)/i.test(value)) return "شحن الألعاب";
  if (/(syriatel|mtn|syr|zain|asia ?cell|asiasell|touch|alfa|mtc|turkcell|vodafone|orange|telekom|talk ?talk|mobile balance|phone balance|mobile top.?up|top.?up|recharge|رصيد هاتف|شحن رصيد|اتصالات|فواتير الكهرباء|electricity bill)/i.test(value)) return "الاتصالات وشحن الرصيد";
  if (/(itunes|apple gift|app store|google play|play store|gift ?card|steam card|raz(er)? gold|riot points|nintendo|بطاقات رقمية|بطاقة هدية|بطاقات هدايا|متجر التطبيقات)/i.test(value)) return "البطاقات والمتاجر الرقمية";
  if (/(netflix|shahid|osn|tod|spotify|youtube premium|prime video|disney|crunchyroll|iptv|tv subscription|اشتراك|اشتراكات|بث ومشاهدة|streaming)/i.test(value)) return "الاشتراكات والتطبيقات";
  if (/(papara|paycell|wallet|e.?wallet|iban|bank transfer|محفظة|محافظ إلكترونية|دفع إلكتروني|مدفوعات إلكترونية)/i.test(value)) return "المحافظ والمدفوعات الإلكترونية";
  if (/(tiktok|instagram|facebook|youtube views|followers|likes|social media|telegram members|متابع|مشاهد|إعجاب|لايك|سوشيال|انستغرام|تيك توك)/i.test(value)) return "خدمات السوشيال ميديا";
  return "تطبيقات الدردشة";
};

function formatMaintenanceCountdown(ms: number) { const t=Math.max(0,Math.ceil(ms/1000)),d=Math.floor(t/86400),h=Math.floor(t%86400/3600),m=Math.floor(t%3600/60),sec=t%60; return [d?String(d).padStart(2,"0"):null,String(h).padStart(2,"0"),String(m).padStart(2,"0"),String(sec).padStart(2,"0")].filter(Boolean).join(":"); }

function YaahlanCatalogManagement({ user }: { user: User | null }) {
  const [enabled, setEnabled] = useState(true);
  const [tiers, setTiers] = useState<Array<{ minQuantity: number; maxQuantity: number; unitPrice: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const endpoint = "https://ibnalarabstore-telegram.onrender.com/api/admin/ibnalarab-catalog/yaahlan";
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (!user) throw new Error("سجّل الدخول بحساب الإدارة أولاً.");
        const token = await user.getIdToken();
        const response = await fetch(endpoint, { headers: { Authorization: "Bearer " + token, Accept: "application/json" }, cache: "no-store" });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result?.ok !== true || !result.data) throw new Error(result?.error || "تعذر تحميل إعدادات الخدمة.");
        if (active) {
          setEnabled(result.data.enabled === true);
          setTiers(Array.isArray(result.data.quantityTiers) ? result.data.quantityTiers.map((tier: any) => ({
            minQuantity: Number(tier.minQuantity), maxQuantity: Number(tier.maxQuantity), unitPrice: String(tier.unitPrice)
          })) : []);
        }
      } catch (err) { if (active) setError(err instanceof Error ? err.message : "تعذر تحميل إعدادات الخدمة."); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [user]);
  const updateTierPrice = (index: number, value: string) =>
    setTiers(current => current.map((tier, i) => i === index ? { ...tier, unitPrice: value } : tier));
  async function saveChanges(event: any) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      if (!user) throw new Error("انتهت جلسة الإدارة؛ سجّل الدخول مجدداً.");
      if (tiers.length !== 4) throw new Error("تعذر تحميل الشرائح الأربع كاملة.");
      for (const [index, tier] of tiers.entries()) {
        if (!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,24})?$/.test(tier.unitPrice.trim()) || !Number.isFinite(Number(tier.unitPrice)) || Number(tier.unitPrice) <= 0 || Number(tier.unitPrice) > 100000000) {
          throw new Error("تحقق من سعر الماسة في الشريحة رقم " + (index + 1) + ".");
        }
      }
      const token = await user.getIdToken();
      const response = await fetch(endpoint, { method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ enabled, quantityTiers: tiers }), cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result?.ok !== true || result?.saved !== true) throw new Error(result?.error || "لم يتم تأكيد حفظ التعديلات.");
      setNotice("تم حفظ التعديلات ونشرها للعملاء مباشرة.");
    } catch (err) { setError(err instanceof Error ? err.message : "تعذر حفظ التعديلات."); }
    finally { setSaving(false); }
  }
  return <section className="page-card">
    <h3>كتالوج ابن العرب</h3><h4>خدمة يا أهلاً</h4>
    <p className="muted">السعر المدخل هو سعر الماسة الواحدة داخل كل شريحة.</p>
    {error && <p className="error" role="alert">{error}</p>}{notice && <p className="notice" role="status">{notice}</p>}
    {loading ? <p className="muted">جارٍ تحميل إعدادات الخدمة...</p> : <form onSubmit={saveChanges}>
      <label className="service-actions"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} /><span>{enabled ? "الخدمة متاحة للعملاء" : "الخدمة متوقفة عن العملاء"}</span></label>
      <div className="table-wrap"><table><thead><tr><th>الشريحة</th><th>الكمية من</th><th>الكمية إلى</th><th>سعر الماسة الواحدة (TRY)</th></tr></thead>
      <tbody>{tiers.map((tier, index) => <tr key={tier.minQuantity}><td>{index + 1}</td><td>{tier.minQuantity.toLocaleString("en-US")}</td><td>{tier.maxQuantity.toLocaleString("en-US")}</td>
      <td><input type="text" inputMode="decimal" autoComplete="off" spellCheck={false} value={tier.unitPrice} onChange={event => updateTierPrice(index, event.target.value)} aria-label={"سعر الماسة للشريحة " + (index + 1)} required /></td></tr>)}</tbody></table></div>
      <p className="muted">حدود الشرائح ثابتة. يطبق السعر على كامل كمية الطلب وفق الشريحة المطابقة مع الحفاظ على الدقة العشرية.</p>
      <div className="service-actions"><button type="submit" disabled={saving || tiers.length !== 4}>{saving ? "جارٍ حفظ التعديلات..." : "حفظ التعديلات"}</button></div>
    </form>}
  </section>;
}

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
          const title = payload.data?.title || payload.notification?.title || "ابن العرب ستور";
          const body = payload.data?.body || payload.notification?.body || "لديك إشعار جديد";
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
            setNotice(title + " — " + body);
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
  const [catalogMenuOpen, setCatalogMenuOpen] = useState(false);
  const [adminTab, setAdminTab] = useState<"home" | "orders" | "deposits" | "users" | "wallets" | "announcements" | "exchange" | "alayhamcellCatalog" | "ibnalarabCatalog" | "categories" | "store" | "walletRates" | "maintenance">("home");
  const [maintenanceStatus, setMaintenanceStatus] = useState<{active:boolean;endsAtMs:number;serverNowMs:number}>({active:false,endsAtMs:0,serverNowMs:Date.now()});
  const [maintenanceChecked,setMaintenanceChecked]=useState(false); const [maintenanceClock,setMaintenanceClock]=useState(Date.now()); const [maintenanceOffsetMs,setMaintenanceOffsetMs]=useState(0);
  const [maintenanceDurationMinutes,setMaintenanceDurationMinutes]=useState("60"); const [maintenanceBusy,setMaintenanceBusy]=useState(false);
  const [desktopLayout, setDesktopLayout] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 760px)").matches);
    const isStoreOwnerAdmin = user?.uid === STORE_OWNER_ADMIN_UID && String(profile?.role || "").toLowerCase() === "admin";
  const isAdminStorefrontMode = isStoreOwnerAdmin && adminTab === "store";
  const maintenanceLocked = !isStoreOwnerAdmin && (maintenanceStatus.active || (!!user && !maintenanceChecked));
  const maintenanceRemainingMs = Math.max(0,maintenanceStatus.endsAtMs-(maintenanceClock+maintenanceOffsetMs));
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
  const [walletUsersCursor, setWalletUsersCursor] = useState<any>(null);
  const [walletUsersHasMore, setWalletUsersHasMore] = useState(false);
  const [adminUsersLoadingMore, setAdminUsersLoadingMore] = useState(false);
  const walletUsersFirstPageIdsRef = useRef<Set<string>>(new Set());
  const walletUsersLoadedPageCountRef = useRef(1);
  const [selectedDeleteUserIds, setSelectedDeleteUserIds] = useState<string[]>([]);
  const [deleteAccountsBusy, setDeleteAccountsBusy] = useState(false);
  const [walletTotals, setWalletTotals] = useState<{ TRY: number; USD: number; SYP: number; walletCount: number } | null>(null);
  const [walletTotalsBusy, setWalletTotalsBusy] = useState(false);
  const [depositAmount, setDepositAmount] = useState("");
  const [depositCurrency, setDepositCurrency] = useState("TRY");
  const [depositMethod, setDepositMethod] = useState("تحويل يدوي");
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
  const [dailyCounters, setDailyCounters] = useState({
    dateKey: "", deposits: 0, shipments: 0, depositAmountTry: 0,
    shipmentAmounts: { TRY: 0, USD: 0, SYP: 0 }
  });
  const [storeGreeting, setStoreGreeting] = useState("");
  const [istanbulToday, setIstanbulToday] = useState(() => istanbulDayKey());

  const navigationHistoryRef = useRef(false);
  const lastNavigationSnapshotRef = useRef("");
  const menuOpenRef = useRef(menuOpen);
  const catalogMenuOpenRef = useRef(catalogMenuOpen);
  const notificationOpenRef = useRef(notificationOpen);
  useEffect(() => { menuOpenRef.current = menuOpen; }, [menuOpen]);
  useEffect(() => { catalogMenuOpenRef.current = catalogMenuOpen; }, [catalogMenuOpen]);
  useEffect(() => { notificationOpenRef.current = notificationOpen; }, [notificationOpen]);
  useEffect(() => {
    type NavigationSnapshot = {
      customerPage: typeof customerPage;
      adminTab: typeof adminTab;
      activeCategory: string;
      selected: string;
      orderModalOpen: boolean;
    };
    const capture = (): NavigationSnapshot => ({
      customerPage, adminTab, activeCategory, selected, orderModalOpen
    });
    const serialize = (snapshot: NavigationSnapshot) => JSON.stringify(snapshot);
    const writeCurrentEntry = (snapshot: NavigationSnapshot, replace = false) => {
      const state = window.history.state && typeof window.history.state === "object"
        ? window.history.state : {};
      const nextState = { ...state, ibnalarabStoreNavigation: snapshot };
      if (replace) window.history.replaceState(nextState, "", window.location.href);
      else window.history.pushState(nextState, "", window.location.href);
    };
    const initialSnapshot = capture();
    lastNavigationSnapshotRef.current = serialize(initialSnapshot);
    // Keep a same-document safety entry behind the initial screen. This prevents
    // Android/browser Back from leaving the app while the user is still at its root.
    writeCurrentEntry(initialSnapshot, true);
    writeCurrentEntry(initialSnapshot);

    const onPopState = (event: PopStateEvent) => {
      const current = lastNavigationSnapshotRef.current
        ? JSON.parse(lastNavigationSnapshotRef.current) as NavigationSnapshot
        : capture();
      if (catalogMenuOpenRef.current || menuOpenRef.current || notificationOpenRef.current) {
        writeCurrentEntry(current);
        if (catalogMenuOpenRef.current) setCatalogMenuOpen(false);
        else if (menuOpenRef.current) setMenuOpen(false);
        else if (notificationOpenRef.current) setNotificationOpen(false);
        return;
      }
      const state = event.state && typeof event.state === "object" ? event.state : {};
      const snapshot = (state as { ibnalarabStoreNavigation?: Partial<NavigationSnapshot> }).ibnalarabStoreNavigation;
      const validSnapshot = !!snapshot &&
        ["home", "orders", "wallet", "deposit", "account", "about", "favorites"].includes(String(snapshot.customerPage)) &&
        ["home", "orders", "deposits", "users", "wallets", "announcements", "exchange", "alayhamcellCatalog", "ibnalarabCatalog", "categories", "store", "walletRates", "maintenance"].includes(String(snapshot.adminTab)) &&
        typeof snapshot.activeCategory === "string" && typeof snapshot.selected === "string" &&
        typeof snapshot.orderModalOpen === "boolean";
      // Missing/foreign history state must never fall through to browser navigation.
      // Re-arm the current app state instead of allowing an accidental app exit.
      if (!validSnapshot) {
        writeCurrentEntry(current);
        return;
      }
      const next = snapshot as NavigationSnapshot;
      // At the app root, the safety entry can point to the same screen. Re-arm it
      // so repeated Android Back presses cannot escape the storefront accidentally.
      if (serialize(next) === lastNavigationSnapshotRef.current) {
        writeCurrentEntry(current);
        return;
      }
      navigationHistoryRef.current = true;
      setCustomerPage(next.customerPage);
      setAdminTab(next.adminTab);
      setActiveCategory(next.activeCategory);
      setSelected(next.selected);
      setOrderModalOpen(next.orderModalOpen);
    };
    window.addEventListener("popstate", onPopState);

    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    const snapshot = { customerPage, adminTab, activeCategory, selected, orderModalOpen };
    const serialized = JSON.stringify(snapshot);
    if (navigationHistoryRef.current) {
      navigationHistoryRef.current = false;
      lastNavigationSnapshotRef.current = serialized;
      return;
    }
    if (lastNavigationSnapshotRef.current && lastNavigationSnapshotRef.current !== serialized) {
      const state = window.history.state && typeof window.history.state === "object"
        ? window.history.state : {};
      window.history.pushState({ ...state, ibnalarabStoreNavigation: snapshot }, "", window.location.href);
    }
    lastNavigationSnapshotRef.current = serialized;
  }, [customerPage, adminTab, activeCategory, selected, orderModalOpen]);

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
    const greetingName = customerDisplayName ? " يا " + customerDisplayName : "";
    if (hour >= 5 && hour < 12) {
      setStoreGreeting("صباح الخير" + greetingName + " 🌹 نورت متجر ابن العرب، نتمنى لك يوماً جميلاً ومليئاً بالخير والنجاح.");
    } else if (hour >= 12 && hour < 18) {
      setStoreGreeting("أهلاً وسهلاً" + greetingName + " ☀️ نورت ابن العرب، نتمنى لك وقتاً سعيداً وتجربة تسوق ممتعة.");
    } else {
      setStoreGreeting("مساء الخير" + greetingName + " 🌙 سعداء بزيارتك لمتجر ابن العرب، نتمنى لك أمسية سعيدة وتجربة تسوق ممتعة.");
    }
  }, [user?.uid, profile?.role, profile?.displayName, profile?.customerName, profile?.surname, customerPage]);
  // These public, low-change documents are fetched once per page session instead
  // of holding global snapshot listeners open for every visitor.
  useEffect(() => {
    if (!maintenanceChecked || (maintenanceStatus.active && !isStoreOwnerAdmin)) return;
    getDoc(doc(db, "settings", "exchangeRates")).then(snap => {
      const data = snap.exists() ? snap.data() : null;
      if (data && Number(data.usdToTry) > 0 && Number(data.usdToSyp) > 0) { setExchangeRates(data as any); setRateTry(String(data.usdToTry)); setRateSyp(String(data.usdToSyp)); }
      else setExchangeRates(null);
    }).catch(e => console.warn("تعذر تحميل أسعار الصرف:", e.message));
    getDoc(doc(db, "settings", "walletDepositRates")).then(snap => {
      const data = snap.exists() ? snap.data() : {};
      setWalletDepositRates({ usdFrom: Number(data.usdFrom) > 0 ? Number(data.usdFrom) : 164, usdToTry: Number(data.usdToTry) > 0 ? Number(data.usdToTry) : 8190, sypFrom: Number(data.sypFrom) > 0 ? Number(data.sypFrom) : 30000, sypToTry: Number(data.sypToTry) > 0 ? Number(data.sypToTry) : 9080 });
    }).catch(e => console.warn("Wallet deposit rates load failed:", e.message));
  }, [maintenanceChecked, maintenanceStatus.active, isStoreOwnerAdmin]);
  // Render streams the public daily achievements so each browser avoids its own Firestore listener.
  useEffect(() => {
    if (!maintenanceChecked || (maintenanceStatus.active && !isStoreOwnerAdmin)) return;
    const stream = new EventSource("https://ibnalarabstore-telegram.onrender.com/api/public-stats/daily/stream");
    const handleDailyStats = (event: MessageEvent<string>) => {
      try {
        const data = JSON.parse(event.data) as {
          dateKey?: string;
          deposits?: number;
          shipments?: number;
          depositAmountTry?: number;
          shipmentAmounts?: { TRY?: number; USD?: number; SYP?: number };
        };
        setDailyCounters({
          dateKey: String(data.dateKey || ""),
          deposits: Number(data.deposits || 0),
          shipments: Number(data.shipments || 0),
          depositAmountTry: Number(data.depositAmountTry || 0),
          shipmentAmounts: {
            TRY: Number(data.shipmentAmounts?.TRY || 0),
            USD: Number(data.shipmentAmounts?.USD || 0),
            SYP: Number(data.shipmentAmounts?.SYP || 0)
          }
        });
      } catch (error) {
        console.warn("Daily achievements stream payload failed:", error);
      }
    };
    stream.addEventListener("daily-stats", handleDailyStats as EventListener);
    return () => {
      stream.removeEventListener("daily-stats", handleDailyStats as EventListener);
      stream.close();
    };
  }, [maintenanceChecked, maintenanceStatus.active, profile?.role]);
  useEffect(() => {
    if (!user || !isStoreOwnerAdmin) return;
    let active = true;
    void (async () => {
      try {
        const idToken = await user.getIdToken();
        const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/wallet-deposit-rates", { headers: { Authorization: "Bearer " + idToken } });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.ok) throw new Error(result.error || "تعذر تحميل أسعار صرف المحافظ.");
        const data = result.rates || {};
        if (active) {
          setWalletRateUsdFrom(String(data.usdFrom || 164));
          setWalletRateUsdTo(String(data.usdToTry || 8190));
          setWalletRateSypFrom(String(data.sypFrom || 30000));
          setWalletRateSypTo(String(data.sypToTry || 9080));
        }
      } catch (error) {
        if (active) console.warn("تعذر تحميل أسعار صرف المحافظ:", error instanceof Error ? error.message : error);
      }
    })();
    return () => { active = false; };
  }, [user, isStoreOwnerAdmin]);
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


  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const r = await fetch((["127.0.0.1", "localhost"].includes(window.location.hostname)
          ? "/__local_api/api/store/maintenance"
          : "https://ibnalarabstore-telegram.onrender.com/api/store/maintenance"), {
          headers: { Accept: "application/json" },
          cache: "no-store"
        });
        const v = await r.json().catch(() => ({}));
        if (!r.ok || v.ok !== true) throw new Error("تعذر جلب حالة الصيانة.");
        if (active) {
          setMaintenanceStatus({
            active: v.active === true,
            endsAtMs: Number(v.endsAtMs || 0),
            serverNowMs: Number(v.serverNowMs || Date.now())
          });
          setMaintenanceOffsetMs(Number(v.serverNowMs || Date.now()) - Date.now());
          setMaintenanceChecked(true);
          if (v.active) setMode("login");
        }
      } catch {
        // A failed status request is a connectivity diagnostic, never proof that maintenance is active.
        if (active) setMaintenanceChecked(true);
      }
    };
    void refresh();
    const clock = window.setInterval(() => setMaintenanceClock(Date.now()), 1000);
    return () => {
      active = false;
      window.clearInterval(clock);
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
          const isOwnerAdmin = current.uid === STORE_OWNER_ADMIN_UID && role === "admin";
          if (isOwnerAdmin || data.accountNumber !== undefined) {
            setProfile({ ...data, role: isOwnerAdmin ? "admin" : "customer" } as Profile);
          } else {
            let resolvedProfile: Profile | null = null;
            await runTransaction(db, async tx => {
              const latest = await tx.get(ref);
              if (!latest.exists()) throw new Error("ملف الحساب غير موجود؛ أعد تسجيل الدخول.");
              const latestData = latest.data();
              if (latestData.accountNumber !== undefined) {
                resolvedProfile = { ...latestData, role: current.uid === STORE_OWNER_ADMIN_UID && String(latestData.role || "").toLowerCase() === "admin" ? "admin" : "customer" } as Profile;
                return;
              }
              const counterRef = doc(db, "counters", "accounts");
              const counterSnap = await tx.get(counterRef);
              const accountNumber = (counterSnap.exists() ? Number(counterSnap.data().value) : 99) + 1;
              tx.set(counterRef, { value: accountNumber, updatedAt: serverTimestamp() });
              tx.set(doc(db, "counterMetadata", "accounts"), { lastDocumentId: current.uid, updatedAt: serverTimestamp() });
              tx.update(ref, { accountNumber });
              resolvedProfile = { ...latestData, accountNumber, role: current.uid === STORE_OWNER_ADMIN_UID && String(latestData.role || "").toLowerCase() === "admin" ? "admin" : "customer" } as Profile;
            });
            if (resolvedProfile) setProfile(resolvedProfile);
          }
        } else {
          let resolvedProfile: Profile | null = null;
          await runTransaction(db, async tx => {
            const latest = await tx.get(ref);
            if (latest.exists()) {
              const data = latest.data();
              resolvedProfile = { ...data, role: current.uid === STORE_OWNER_ADMIN_UID && String(data.role || "customer").toLowerCase() === "admin" ? "admin" : "customer" } as Profile;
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
        setError(e instanceof Error ? e.message : "تعذر تحميل ملف الحساب");
        console.error("تعذر تحميل ملف الحساب:", e);
      }
    }
    setAuthReady(true);
  }), []);

  useEffect(() => {
    if (!user || !profile) {
      setServices([]); setOrders([]); setDepositRequests([]); setWalletTransactions([]);
      return;
    }
    const isAdmin = isStoreOwnerAdmin;
    if (!isAdmin && maintenanceLocked) { setFavoriteServiceIds([]); setOrders([]); setDepositRequests([]); setWalletTransactions([]); setNotifications([]); setAnnouncements([]); return; }
    const cleanups: Array<() => void> = [];

    const customerStorefrontActive = !isAdmin || isAdminStorefrontMode;
    if (customerStorefrontActive && (customerPage === "home" || customerPage === "favorites")) {
      cleanups.push(onSnapshot(query(collection(db, "users", user.uid, "favorites"), limit(100)), snap =>
        setFavoriteServiceIds(snap.docs.map(item => item.id)),
        e => setError("تعذر تحميل الخدمات المفضلة: " + e.message)));
    } else if (!customerStorefrontActive || customerPage !== "home" && customerPage !== "favorites") setFavoriteServiceIds([]);

    // Customer pages load their own records only when opened.
    if (customerStorefrontActive && customerPage === "orders") {
      cleanups.push(onSnapshot(query(collection(db, "orders"), where("userId", "==", user.uid), orderBy("createdAt", "desc"), limit(50)), snap =>
        setOrders(snap.docs.map(d => ({ id: d.id, ...d.data() } as Order))),
        e => setError("تعذر تحميل الطلبات: " + e.message)));
    } else if (customerPage !== "orders") setOrders([]);

    // Pending-deposit state is needed only on the deposit screen; avoid a
    // permanent per-customer listener on every other page.
    if (customerStorefrontActive && customerPage === "deposit") {
      cleanups.push(onSnapshot(query(collection(db, "depositRequests"), where("userId", "==", user.uid), limit(50)), snap =>
        setDepositRequests(snap.docs.map(d => ({ id: d.id, ...d.data() } as DepositRequest))),
        e => setError("تعذر تحميل طلبات الإيداع: " + e.message)));
    } else setDepositRequests([]);

    if (customerStorefrontActive && customerPage === "wallet") {
      cleanups.push(onSnapshot(doc(db, "wallets", user.uid), snap =>
        setWalletData(snap.exists() ? snap.data() as Wallet : { walletType: "prepaid", creditLimit: 0, balances: { TRY: 0, USD: 0, SYP: 0 } }),
        e => setError("تعذر تحميل المحفظة: " + e.message)));
      cleanups.push(onSnapshot(query(collection(db, "walletTransactions"), where("userId", "==", user.uid), orderBy("createdAt", "desc"), limit(50)), snap => {
        setWalletTransactions(snap.docs.map(d => ({ id: d.id, ...d.data() } as WalletTransaction)));
        setWalletTransactionsCursor(snap.docs[snap.docs.length - 1] || null);
        setWalletTransactionsHasMore(snap.docs.length === 50);
      }, e => setError("تعذر تحميل سجل المحفظة: " + e.message)));
    } else { setWalletTransactions([]); setWalletTransactionsCursor(null); setWalletTransactionsHasMore(false); setCustomerWalletTransactionsPage(1); }

    if (notificationOpen) {
      cleanups.push(onSnapshot(query(collection(db, "users", user.uid, "notifications"), orderBy("createdAt", "desc"), limit(50)), snap =>
        setNotifications(snap.docs.map(d => ({ id: d.id, ...d.data() } as UserNotification)).slice(0, 50)),
        e => setError("تعذر تحميل الإشعارات: " + e.message)));
      cleanups.push(onSnapshot(query(collection(db, "announcements"), orderBy("createdAt", "desc"), limit(20)), snap =>
        setAnnouncements(snap.docs.map(d => ({ id: d.id, ...d.data() } as Announcement)).slice(0, 20)),
        e => setError("تعذر تحميل الإعلانات: " + e.message)));
      if (isAdmin) cleanups.push(onSnapshot(query(collection(db, "adminInbox"), orderBy("createdAt", "desc"), limit(50)), snap =>
        setAdminInbox(snap.docs.map(d => ({ id: d.id, ...d.data() } as UserNotification)).slice(0, 50)),
        e => setError("تعذر تحميل تنبيهات الإدارة: " + e.message)));
    } else {
      setNotifications([]); setAnnouncements([]); setAdminInbox([]);
    }

    return () => cleanups.forEach(unsubscribe => unsubscribe());
  }, [user, profile?.role, customerPage, notificationOpen, isAdminStorefrontMode, maintenanceLocked]);

  // The approved private GitHub JSON catalog is the only storefront source.
  useEffect(() => {
    if (!user || !profile) return;
    const isAdmin = isStoreOwnerAdmin;
    if (!isAdmin && maintenanceLocked) { setServices([]); return; }
    const storefrontOpen = isAdmin
      ? adminTab === "store"
      : customerPage === "home" || customerPage === "favorites";
    if (!storefrontOpen) return;

    let active = true;
    let loading = false;
    let reloadAfterCurrent = false;
    let pricedCatalogRevision = "";
    let pricedCatalogStatusSignature = "";
    let pricedServices: Service[] | null = null;
    const controller = new AbortController();
    const accountHasAssignedMarkup = isStoreOwnerAdmin ||
      Number.isFinite(profile?.customMarkupPercent) ||
      Object.values(profile?.customServiceMarkupPercents || {}).some(value => Number.isFinite(value));
    const loadPublicServices = async () => {
      if (loading) { reloadAfterCurrent = true; return; }
      loading = true;
      try {
        const response = await fetch((["127.0.0.1", "localhost"].includes(window.location.hostname))
          ? "/__local_api/api/store/services"
          : "https://ibnalarabstore-telegram.onrender.com/api/store/services", {
          method: "GET", headers: { Accept: "application/json" }, signal: controller.signal
        });
        const result = await response.json();
        if (!response.ok || result?.ok !== true || !Array.isArray(result.data)) {
          throw new Error(result?.error || "تعذر تحميل الكتالوج المعتمد.");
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
            throw new Error(pricingResult?.error || "تعذر حساب أسعار الخدمات لهذا الحساب.");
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
          setError("تعذر تحميل الكتالوج المعتمد أو التحقق من سعر الخدمة. حاول تحديث الصفحة بعد قليل.");
        }
      } finally {
        loading = false;
        if (active && reloadAfterCurrent) {
          reloadAfterCurrent = false;
          void loadPublicServices();
        }
      }
    };

    void loadPublicServices();
    const catalogEvents = new EventSource((["127.0.0.1", "localhost"].includes(window.location.hostname)) ? "/__local_api/api/store/services/events" : "https://ibnalarabstore-telegram.onrender.com/api/store/services/events");
    const onCatalogUpdated = () => { pricedCatalogRevision = ""; pricedCatalogStatusSignature = ""; pricedServices = null; void loadPublicServices(); };
    catalogEvents.addEventListener("catalog-updated", onCatalogUpdated as EventListener);
    const refreshTimer = window.setInterval(() => { void loadPublicServices(); }, 60_000);
    return () => {
      active = false;
      controller.abort();
      catalogEvents.removeEventListener("catalog-updated", onCatalogUpdated as EventListener);
      catalogEvents.close();
      window.clearInterval(refreshTimer);
    };
  }, [user, profile?.role, profile?.customMarkupPercent, JSON.stringify(profile?.customServiceMarkupPercents || {}), JSON.stringify(profile?.customPrices || {}), adminTab, customerPage, maintenanceLocked]);


  useEffect(() => {
    // Heavy admin collections are live-loaded only while their section is open.
    if (!user || !isStoreOwnerAdmin) return;
    const cleanups: Array<() => void> = [];
    if (adminTab === "orders") {
      cleanups.push(onSnapshot(query(collection(db, "orders"), orderBy("createdAt", "desc"), limit(100)), snap =>
        setOrders(snap.docs.map(d => ({ id: d.id, ...d.data() } as Order))),
        e => setError("تعذر تحميل الطلبات: " + e.message)));
    }
    if (adminTab === "deposits") {
      cleanups.push(onSnapshot(query(collection(db, "depositRequests"), orderBy("createdAt", "desc"), limit(100)), snap =>
        setDepositRequests(snap.docs.map(d => ({ id: d.id, ...d.data() } as DepositRequest))),
        e => setError("تعذر تحميل طلبات الإيداع: " + e.message)));
      cleanups.push(onSnapshot(query(collection(db, "users"), limit(100)), snap =>
        setWalletUsers(snap.docs.map(d => d.data() as Profile)),
        e => setError("تعذر تحميل بيانات أصحاب الإيداعات: " + e.message)));
    }
    if (adminTab === "users" || adminTab === "wallets") {
      walletUsersFirstPageIdsRef.current = new Set();
      walletUsersLoadedPageCountRef.current = 1;
      setWalletUsers([]);
      setWalletUsersCursor(null);
      setWalletUsersHasMore(false);
      cleanups.push(onSnapshot(query(collection(db, "users"), orderBy(documentId()), limit(100)), snap => {
        const previousFirstPageIds = walletUsersFirstPageIdsRef.current;
        const pageIds = new Set(snap.docs.map(item => item.id));
        setWalletUsers(previous => {
          const retained = previous.filter(item => !previousFirstPageIds.has(item.uid) || pageIds.has(item.uid));
          const merged = new Map(retained.map(item => [item.uid, item]));
          snap.docs.forEach(item => merged.set(item.id, { ...item.data(), uid: item.id } as Profile));
          return Array.from(merged.values());
        });
        walletUsersFirstPageIdsRef.current = pageIds;
        if (walletUsersLoadedPageCountRef.current <= 1) {
          setWalletUsersCursor(snap.docs[snap.docs.length - 1] || null);
          setWalletUsersHasMore(snap.docs.length === 100);
        }
      }, e => setError("تعذر تحميل قائمة المستخدمين: " + e.message)));
    }
    return () => cleanups.forEach(unsubscribe => unsubscribe());
  }, [user, profile?.role, adminTab]);

  useEffect(() => {
    if (!user || !isStoreOwnerAdmin || adminTab !== "users") setSelectedDeleteUserIds([]);
    if (!user || user.uid !== STORE_OWNER_ADMIN_UID) setWalletTotals(null);
  }, [user?.uid, isStoreOwnerAdmin, adminTab]);

  useEffect(() => {
    if (!user || !isStoreOwnerAdmin || adminTab !== "wallets" || !walletTarget) {
      setAdminWalletData({ walletType: "prepaid", creditLimit: 0, balances: { TRY: 0, USD: 0, SYP: 0 }, debts: { TRY: 0, USD: 0, SYP: 0 } });
      setAdminWalletTransactions([]);
      return;
    }
    const walletRef = doc(db, "wallets", walletTarget);
    const ledgerQuery = query(collection(db, "walletTransactions"), where("userId", "==", walletTarget), orderBy("createdAt", "desc"), limit(50));
    const stopWallet = onSnapshot(walletRef, snap => { const data = snap.exists() ? snap.data() as Wallet : { walletType: "prepaid" as const, creditLimit: 0, creditLimitCurrency: "TRY", balances: { TRY: 0, USD: 0, SYP: 0 }, debts: { TRY: 0, USD: 0, SYP: 0 } }; setAdminWalletData(data); setWalletTypeEdit(data.walletType || "prepaid"); setWalletCreditLimit(String(data.creditLimit || 0)); setWalletCreditCurrency(data.creditLimitCurrency || "TRY"); }, e => setError("تعذر تحميل بيانات المحفظة المحددة: " + e.message));
    setAdminWalletTransactions([]); setAdminWalletTransactionsCursor(null); setAdminWalletTransactionsHasMore(false);
    const stopLedger = onSnapshot(ledgerQuery, snap => {
      setAdminWalletTransactions(snap.docs.map(d => ({ id: d.id, ...d.data() } as WalletTransaction)));
      setAdminWalletTransactionsCursor(snap.docs[snap.docs.length - 1] || null);
      setAdminWalletTransactionsHasMore(snap.docs.length === 50);
    }, e => setError("تعذر تحميل سجل المحفظة المحددة: " + e.message));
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
    ? (isStoreOwnerAdmin ||
        Number.isFinite(profile?.customMarkupPercent) ||
        Number.isFinite(profile?.customServiceMarkupPercents?.[service.id])) &&
      service.catalogVisible !== false && service.supplierAvailable !== false &&
      service.supplierUnavailable !== true && service.supplierPriceReady === true
    : (service.enabled || service.catalogVisible === true);
  const categoryLabel = (category: string) => category;
  const catalogDerivedCategories = useMemo(() => {
    const seen = new Set<string>();
    for (const service of services) {
      if (!["alayhamcell", YAAHLAN_PHONE_PROVIDER].includes(String(service.provider || "")) ||
          !isCustomerCatalogServiceVisible(service)) continue;
      const category = String(service.storeCategory || service.category || "").trim();
      if (category) seen.add(category);
    }
    return Array.from(seen).sort((a, b) => a.localeCompare(b, "ar"));
  }, [services]);
  const storeCategories = catalogDerivedCategories;
  const toggleFavorite = async (serviceId: string) => {
    if (!user || (isStoreOwnerAdmin && !isAdminStorefrontMode)) return;
    try {
      const ref = doc(db, "users", user.uid, "favorites", serviceId);
      if (favoriteServiceIds.includes(serviceId)) await deleteDoc(ref);
      else await setDoc(ref, { serviceId, createdAt: serverTimestamp() });
    } catch (err: any) { setError("تعذر تحديث المفضلة: " + (err?.message || "خطأ غير معروف")); }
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
      name: String(service.name || "").replace(/ — شحن .+$/, "").trim()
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
      const appName = appWords.join(" ") || entry.name || "تطبيق";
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
      if (term && ![order.displayId, order.id, order.customerName, order.customerEmail, order.userId, order.serviceName, order.serviceId, order.target, statusName[order.status], source === "api" ? "api" : "يدوي"].some(value => String(value ?? "").toLocaleLowerCase("ar").includes(term))) return false;
      return true;
    });
  }, [orders, orderDateFrom, orderDateTo, orderSearch, orderStatusFilter, orderSourceFilter]);

  const filteredAdminUsers = useMemo(() => {
    const term = userSearch.trim().toLocaleLowerCase("ar");
    if (!term) return walletUsers;
    return walletUsers.filter(item =>
      [item.email, item.displayName, item.customerName, item.surname, item.accountNumber, item.uid]
        .some(value => String(value ?? "").toLocaleLowerCase("ar").includes(term))
    );
  }, [walletUsers, userSearch]);

  const globalSearchResults = useMemo(() => {
    const term = globalSearch.trim().toLocaleLowerCase("ar");
    if (!term) return [] as { kind: string; title: string; detail: string; id: string }[];
    const matches = (value: unknown) => String(value ?? "").toLocaleLowerCase("ar").includes(term);
    const results: { kind: string; title: string; detail: string; id: string }[] = [];
    for (const s of services) {
      if (s.provider === "alayhamcell" && !isCustomerCatalogServiceVisible(s)) continue;
      if (matches(s.name) || matches(s.id) || matches(s.category)) {
        results.push({ kind: "خدمة / تطبيق", title: s.name, detail: "معرّف التطبيق: " + s.id + " · " + s.category, id: s.id });
      }
    }
    const searchableProfiles = isStoreOwnerAdmin ? walletUsers : (profile ? [profile] : []);
    for (const u of searchableProfiles) {
      if (matches(u.accountNumber) || matches(u.applicationName) || matches(u.applicationId) || matches(u.email) || matches(u.displayName)) {
        results.push({ kind: "حساب عميل", title: u.displayName || u.email || "عميل", detail: "رقم الحساب: " + (u.accountNumber || "قيد الإنشاء") + " · أيدي التطبيق: " + (u.applicationId || "غير مسجل") + " · " + (u.email || ""), id: u.uid });
      }
    }
    for (const o of orders) {
      if (matches(o.displayId) || matches(o.id) || matches(o.serviceName) || matches(o.serviceId) || matches(o.target) || matches(o.customerName) || matches(o.customerEmail)) {
        results.push({ kind: "عملية شحن", title: o.serviceName, detail: "رقم العملية: " + (o.displayId || o.id) + " · " + (o.customerName || o.customerEmail || "طلب العميل") + " · " + (statusName[o.status] || o.status), id: o.id });
      }
    }
    for (const d of depositRequests) {
      if (matches(d.displayId) || matches(d.id) || matches(d.reference) || matches(d.method) || matches(d.userId)) {
        results.push({ kind: "عملية إيداع", title: money(d.amount, d.currency), detail: "رقم العملية: " + (d.displayId || d.id) + " · المرجع: " + (d.reference || "بدون مرجع") + " · " + (d.status === "pending" ? "قيد المراجعة" : d.status === "approved" ? "مقبول" : "مرفوض"), id: d.id });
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
    const quantityPriced = isQuantityPricedService(service);
    const minimum = quantityPriced ? Number(service.minQuantity ?? 1000) : 1;
    const maximum = quantityPriced ? Number(service.maxQuantity ?? 10000000) : 100000000;
    if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
      return quantityPriced
        ? "أدخل كمية صحيحة من " + minimum.toLocaleString("ar-u-nu-latn") + " إلى " + maximum.toLocaleString("ar-u-nu-latn") + "."
        : "أدخل كمية صحيحة من 1 إلى 100000000.";
    }
    if (service.provider === "alayhamcell") {
      const options = service.supplierQtyValues;
      if (Array.isArray(options) && !options.some((option: any) => Number(option) === parsed)) {
        return "هذه الكمية غير متاحة لهذه الخدمة. اختر إحدى الكميات المحددة.";
      }
      if (options && typeof options === "object" && !Array.isArray(options)) {
        const min = Number(options.min ?? 1);
        const max = Number(options.max ?? min);
        if (Number.isSafeInteger(min) && Number.isSafeInteger(max) && min >= 1 && max >= min) {
          if (parsed < min) return "الحد الأدنى لهذه الخدمة هو " + min.toLocaleString("ar-u-nu-latn") + ".";
          if (parsed > max) return "الحد الأعلى لهذه الخدمة هو " + max.toLocaleString("ar-u-nu-latn") + ".";
        }
      } else if (!options && parsed !== 1) {
        return "هذه الخدمة تقبل كمية واحدة فقط.";
      }
    }
    return "";
  };

  const quantityValidationError = chosen && orderModalOpen && !chosen.allowCustomAmount
    ? getQuantityValidationError(chosen, quantity)
    : "";
  const customAmountValidationError = chosen?.allowCustomAmount && orderModalOpen && billingAmount.trim()
    ? (!Number.isFinite(Number(billingAmount)) || Number(billingAmount) < Number(chosen.minimumOrderAmount ?? 500) || Number(billingAmount) > 100000000
      ? "أدخل مبلغاً صحيحاً بين الحد الأدنى والحد الأعلى المسموح."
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
      const quantityPriced = isQuantityPricedService(service);
      const maximumQuantity = quantityPriced ? Number(service.maxQuantity ?? 10000000) : 100000000;
      const minimumQuantity = quantityPriced ? Number(service.minQuantity ?? 1000) : 1;
      if (!Number.isSafeInteger(previewQuantity) || previewQuantity < minimumQuantity || previewQuantity > maximumQuantity) {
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

  const getOrderPreviewPricing = (service: Service, quantityValue: string, amountValue: string) => {
    try {
      const rawService = services.find(item => item.id === service.id) || service;
      if (service.allowCustomAmount) {
        const amount = Number(amountValue);
        if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) return null;
        return calculateOrderPricing({ service: rawService, profile, serviceId: service.id, quantity: 1, requestedAmount: amount }) as ExactOrderPricing;
      }
      const previewQuantity = Number(quantityValue);
      const minimum = isQuantityPricedService(service) ? Number(service.minQuantity ?? 1000) : 1;
      const maximum = isQuantityPricedService(service) ? Number(service.maxQuantity ?? 10000000) : 100000000;
      if (!Number.isSafeInteger(previewQuantity) || previewQuantity < minimum || previewQuantity > maximum) return null;
      return calculateOrderPricing({ service: rawService, profile, serviceId: service.id, quantity: previewQuantity }) as ExactOrderPricing;
    } catch {
      return null;
    }
  };

  async function enablePushNotifications() {
    if (!user) { setPushStatus("سجّل الدخول أولاً لتفعيل إشعارات الهاتف."); return; }
    setBusy(true); setPushStatus("");
    try {
      if (!("Notification" in window) || !("serviceWorker" in navigator)) throw new Error("المتصفح لا يدعم إشعارات الويب. جرّب Chrome على Android.");
      if (!(await isSupported())) throw new Error("خدمة Firebase Push غير مدعومة في هذا المتصفح أو هذا الوضع.");
      const vapidKey = firebaseVapidKey;
      if (!vapidKey || vapidKey.length < 80) throw new Error("مفتاح VAPID غير مضبوط. تحقق من إعدادات Web Push في Firebase.");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("لم تمنح إذن الإشعارات. اسمح للموقع بالإشعارات من إعدادات المتصفح.");
      const workerUrl = new URL("/firebase-messaging-sw.js", window.location.origin);
      Object.entries(firebaseConfig).forEach(([key, value]) => { if (value) workerUrl.searchParams.set(key, String(value)); });
      const registration = await navigator.serviceWorker.register(workerUrl.toString(), { scope: "/" });
      const messaging = getMessaging();
      const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
      if (!token) throw new Error("لم يصدر Firebase رمز تسجيل لهذا الجهاز.");
      await setDoc(doc(db, "users", user.uid, "pushTokens", encodeURIComponent(token)), {
        token, platform: "web", updatedAt: serverTimestamp(), createdAt: serverTimestamp()
      }, { merge: true });
      setPushListenerEnabled(true);
      // Foreground listener is attached once permission is granted and is
      // restored automatically after reload; avoid duplicate subscriptions here.
      setPushStatus("تم تفعيل إشعارات هذا الجهاز وحفظ تسجيله في Firebase.");
    } catch (e) {
      const message = e instanceof Error ? e.message : "تعذر تفعيل إشعارات الهاتف";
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
      console.warn("تعذر حذف تسجيل إشعارات الجهاز أثناء تسجيل الخروج:", cleanupError);
    }
    setPushListenerEnabled(false);
    await signOut(auth);
  }

  const getAuthErrorMessage = (authError: unknown) => {
    const code = typeof authError === "object" && authError !== null && "code" in authError
      ? String((authError as { code?: unknown }).code || "")
      : "";
    const messages: Record<string, string> = {
      "auth/email-already-in-use": "هذا الحساب مسجّل مسبقاً، اضغط على تسجيل الدخول.",
      "auth/invalid-email": "البريد الإلكتروني غير صحيح.",
      "auth/weak-password": "كلمة المرور ضعيفة؛ استخدم 6 أحرف على الأقل.",
      "auth/user-not-found": "لا يوجد حساب بهذا البريد الإلكتروني. يمكنك إنشاء حساب جديد.",
      "auth/wrong-password": "كلمة المرور غير صحيحة.",
      "auth/invalid-credential": "بيانات تسجيل الدخول غير صحيحة.",
      "auth/popup-closed-by-user": "تم إغلاق نافذة Google قبل إكمال تسجيل الدخول.",
      "auth/popup-blocked": "المتصفح منع نافذة Google؛ اسمح بالنوافذ المنبثقة ثم حاول مجدداً.",
      "auth/account-exists-with-different-credential": "هذا البريد مسجّل بطريقة دخول أخرى. سجّل الدخول بالطريقة الأصلية أولاً.",
      "auth/operation-not-allowed": "طريقة تسجيل الدخول هذه غير مفعّلة حالياً في إعدادات Firebase.",
      "auth/network-request-failed": "تعذر الاتصال بخدمة تسجيل الدخول. تحقق من اتصال الإنترنت وحاول مجدداً."
    };
    return messages[code] || (authError instanceof Error ? authError.message : "تعذر إتمام العملية.");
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
    e.preventDefault(); if (maintenanceStatus.active && mode === "register") { setError("التسجيل متوقف أثناء الصيانة. يمكنك تسجيل الدخول إلى حسابك الحالي فقط."); return; } setBusy(true); setError("");
    try {
      if (mode === "register") {
        // onAuthStateChanged owns profile bootstrap; avoid a duplicate create race.
        const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
        try {
          await sendNotificationEvent(credential.user, "signup");
        } catch (notificationError) {
          console.warn("تعذر إرسال إشعار تسجيل العميل إلى تيليجرام:", notificationError);
        }
      } else await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (authError) { setError(getAuthErrorMessage(authError)); }
    finally { setBusy(false); }
  }

  async function signInWithGoogle() {
    if (maintenanceStatus.active) { setError("تسجيل الدخول عبر Google متوقف أثناء الصيانة. استخدم تسجيل الدخول بالبريد الإلكتروني وكلمة المرور."); return; }
    setBusy(true); setError("");
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      const credential = await signInWithPopup(auth, provider);
      if (getAdditionalUserInfo(credential)?.isNewUser) {
        try {
          await sendNotificationEvent(credential.user, "signup");
        } catch (notificationError) {
          console.warn("تعذر إرسال إشعار تسجيل حساب Google الجديد إلى تيليجرام:", notificationError);
        }
      }
    } catch (authError) { setError(getAuthErrorMessage(authError)); }
    finally { setBusy(false); }
  }


  async function updateMaintenance(action: "start" | "extend" | "stop") {
    if(!isStoreOwnerAdmin)return; const durationMinutes=Number(maintenanceDurationMinutes);
    if(action!=="stop"&&(!Number.isInteger(durationMinutes)||durationMinutes<1||durationMinutes>10080)){setError("يجب أن تكون مدة الصيانة بين دقيقة و7 أيام.");return;}
    setMaintenanceBusy(true);setError("");setNotice("");try{const token=await user.getIdToken();const r=await fetch(( ["127.0.0.1","localhost"].includes(window.location.hostname) ? "/__local_api/api/admin/maintenance" : "https://ibnalarabstore-telegram.onrender.com/api/admin/maintenance"),{method:"PUT",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({action,durationMinutes})});const v=await r.json().catch(()=>({}));if(!r.ok||v.ok!==true)throw Error(v.error||"تعذر تحديث حالة الصيانة.");setMaintenanceStatus({active:v.active===true,endsAtMs:Number(v.endsAtMs||0),serverNowMs:Number(v.serverNowMs||Date.now())});setMaintenanceOffsetMs(Number(v.serverNowMs||Date.now())-Date.now());setMaintenanceChecked(true);setNotice(action==="stop"?"تم إيقاف الصيانة وإعادة فتح المتجر.":action==="extend"?"تم تمديد فترة الصيانة بنجاح.":"تم تفعيل وضع الصيانة للمدة المحددة.");}catch(e){setError(e instanceof Error?e.message:"تعذر تنفيذ طلب الصيانة.");}finally{setMaintenanceBusy(false);}
  }

  async function linkAdminEmailPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!user || user.uid !== STORE_OWNER_ADMIN_UID || !isStoreOwnerAdmin) {
      setError("هذه العملية متاحة لحساب المدير المحدد فقط.");
      return;
    }
    const adminEmail = user.email;
    if (!adminEmail) {
      setError("لا يوجد بريد إلكتروني مرتبط بحساب المدير. أضف بريدًا للحساب أولًا ثم أعد المحاولة.");
      return;
    }
    if (adminPassword.length < 6) { setError("كلمة المرور يجب ألا تقل عن 6 أحرف."); return; }
    if (adminPassword !== adminPasswordConfirm) { setError("تأكيد كلمة المرور غير مطابق."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const googleProvider = new GoogleAuthProvider();
      googleProvider.setCustomParameters({ prompt: "select_account" });
      await reauthenticateWithPopup(user, googleProvider);
      const emailCredential = EmailAuthProvider.credential(adminEmail, adminPassword);
      const linkedCredential = await linkWithCredential(user, emailCredential);
      setUser(linkedCredential.user);
      setAdminPassword("");
      setAdminPasswordConfirm("");
      setNotice("تم ربط البريد وكلمة المرور بحساب المدير الحالي بنجاح. بقي UID والصلاحيات كما هي.");
    } catch (authError) {
      const code = (authError as { code?: string })?.code;
      if (code === "auth/provider-already-linked") setError("مزود البريد وكلمة المرور مرتبط بهذا الحساب بالفعل.");
      else if (code === "auth/credential-already-in-use" || code === "auth/email-already-in-use") setError("هذا البريد مرتبط بحساب Firebase آخر. لم يتم دمج الحسابات أو تغيير أي بيانات.");
      else setError(getAuthErrorMessage(authError));
    } finally { setBusy(false); }
  }

  async function saveCustomerProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    if (!customerName.trim() || !surname.trim()) { setError("يرجى إدخال اسم العميل والكنية."); return; }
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
      setNotice("تم حفظ الملف الشخصي بنجاح.");
      setCustomerProfileEditing(false);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر حفظ الملف الشخصي"); }
    finally { setBusy(false); }
  }

  async function chooseProfilePhoto(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setError("اختر صورة بصيغة صحيحة."); return; }
    if (file.size > 8 * 1024 * 1024) { setError("حجم الصورة الأصلية يجب ألا يتجاوز 8 ميغابايت."); return; }
    setBusy(true); setError("");
    try {
      const compressed = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("تعذرت قراءة الصورة."));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error("صيغة الصورة غير مدعومة."));
          img.onload = () => {
            const scale = Math.min(1, 320 / Math.max(img.width, img.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            const ctx = canvas.getContext("2d");
            if (!ctx) { reject(new Error("تعذر تجهيز الصورة.")); return; }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL("image/webp", 0.58));
          };
          img.src = String(reader.result);
        };
        reader.readAsDataURL(file);
      });
      if (compressed.length > 240000) throw new Error("الصورة ما زالت كبيرة. اختر صورة أصغر أو اضغطها.");
      setPhotoDataUrl(compressed);
      setNotice("تم تجهيز الصورة. اضغط حفظ الملف الشخصي لتثبيتها.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تجهيز الصورة"); }
    finally { setBusy(false); }
  }

  async function createOrder(e: React.FormEvent) {
    e.preventDefault();
    if (!user) { setError("انتهت جلسة تسجيل الدخول. سجّل الدخول مجدداً."); return; }
    if (!chosen) { setError("اختر خدمة أولاً قبل إرسال الطلب."); return; }
    const isYaahlanPhone = chosen.id === YAAHLAN_PHONE_SERVICE_ID && chosen.provider === YAAHLAN_PHONE_PROVIDER;
    if (!isYaahlanPhone && chosen.provider !== "alayhamcell") { setError("الخدمة المحددة غير مدعومة في مسار الشراء."); return; }
    if (!isYaahlanPhone && chosen.supplierPriceReady !== true) { setError("سعر الخدمة قيد التحقق؛ لا يمكن إرسال الطلب حالياً."); return; }
    const submittedTarget = target.trim();
    const submittedSupplierParams = { ...supplierParamValues };
    const isCustomAmount = chosen.allowCustomAmount === true;
    const qty = isCustomAmount ? 1 : Number(quantity);
    const requestedAmount = Number(billingAmount);
    const minimumQuantity = isYaahlanPhone ? Number(chosen.minQuantity ?? 1000) : 1;
    const maximumQuantity = isYaahlanPhone ? Number(chosen.maxQuantity ?? 10000000) : 100000000;
    if (isCustomAmount
      ? (!Number.isFinite(requestedAmount) || requestedAmount < Number(chosen.minimumOrderAmount ?? 500) || requestedAmount > 100000000)
      : (!Number.isSafeInteger(qty) || qty < minimumQuantity || qty > maximumQuantity)) {
      setError(isCustomAmount
        ? "أدخل مبلغاً صحيحاً لا يقل عن الحد الأدنى المعروض."
        : isYaahlanPhone
          ? "أدخل كمية ماسات صحيحة بين 1,000 و10,000,000."
          : "أدخل كمية صحيحة من 1 إلى 100000000.");
      return;
    }
    // Validate supplier quantity options before closing the checkout modal or
    // contacting the order endpoint. The server repeats this check as authority.
    if (!isCustomAmount && !isYaahlanPhone) {
      const qtyOptions = chosen.supplierQtyValues;
      if (Array.isArray(qtyOptions)) {
        const options = qtyOptions.map((value: any) => Number(value));
        if (!options.includes(qty)) {
          setError("الكمية التي أدخلتها غير متاحة لهذه الخدمة. اختر إحدى الكميات المحددة في القائمة.");
          return;
        }
      } else if (qtyOptions && typeof qtyOptions === "object") {
        const min = Number(qtyOptions.min ?? 1);
        const max = Number(qtyOptions.max ?? min);
        if (Number.isSafeInteger(min) && Number.isSafeInteger(max) && min >= 1 && max >= min &&
            (qty < min || qty > max)) {
          setError("الكمية غير مسموحة لهذه الخدمة. الحد الأدنى " + min.toLocaleString("ar-u-nu-latn") +
            " والحد الأعلى " + max.toLocaleString("ar-u-nu-latn") + ".");
          return;
        }
      } else if (qty !== 1) {
        setError("هذه الخدمة تقبل كمية واحدة فقط.");
        return;
      }
    }
    const requiredSupplierParams = isYaahlanPhone ? [] : Array.isArray(chosen.supplierParams)
      ? chosen.supplierParams.map(value => String(value).trim()).filter(Boolean)
      : [];
      const missingSupplierParam = requiredSupplierParams.find(key => !String(submittedSupplierParams[key] || "").trim());
      if (missingSupplierParam) { setError("أدخل البيانات المطلوبة: " + missingSupplierParam); return; }
      const playerIdParam = requiredSupplierParams.find(key =>
        ["playerid", "userid", "uid", "الايدي", "الاي دي", "معرفاللاعب", "رقماللاعب", "معرفالمستخدم", "رقمالمستخدم"]
          .includes(String(key).normalize("NFKC").replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا").toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""))
      );
      if (playerIdParam && !/^\d+$/.test(String(submittedSupplierParams[playerIdParam] ?? "").trim())) {
        setError("معرّف اللاعب غير صالح؛ أدخل أرقام المعرّف فقط دون أسماء أو كلمات.");
        return;
      }
    if (isYaahlanPhone && !submittedTarget) {
      setError("أدخل User ID الخاص بحساب ياأهلان.");
      return;
    }
    if (!isYaahlanPhone && !requiredSupplierParams.length && chosen.supplierProductType !== "amount" && !submittedTarget) {
      setError("أدخل رقم الهاتف أو رقم الاشتراك/الفاتورة أو تفاصيل الطلب.");
      return;
    }
    if (submittedTarget.length > (isYaahlanPhone ? 100 : 2000)) {
      setError(isYaahlanPhone ? "User ID طويل أكثر من الحد المسموح." : "البيانات المدخلة طويلة جداً؛ اختصرها إلى 2000 حرف.");
      return;
    }
    // طلب الإيداع المعلّق لا يُعد رصيداً متاحاً للشحن.
    if (depositRequests.some(request => request.userId === user.uid && request.status === "pending")) {
      setError("لا يوجد رصيد كافي");
      setNotice("");
      return;
    }

    let orderStage = "بدء العملية";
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
    setNotice("جار تنفيد الطلب يا غالي");
    try {
      orderStage = "إرسال طلب شراء آمن إلى Render";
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
                  throw new Error("تعذر التحقق من المحاولة السابقة لهذا الحساب. تواصل مع الإدارة.");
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
              (storageError.message.includes("محاولة شراء سابقة") || storageError.message.includes("تعذر التحقق"))) throw storageError;
          throw new Error("تعذر التحقق من حالة محاولة الشراء السابقة. افتح طلباتي وتأكد من حالتها ثم أعد المحاولة.");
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
          throw new Error(result?.error || "تعذر إرسال طلب الشراء إلى الخادم.");
        }
        if (result.supplierStatus === "reject") {
          try { sessionStorage.removeItem(storageKey); sessionStorage.removeItem(storageKey + ":fingerprint"); } catch {}
        }
        setTarget(""); setSupplierParamValues({}); setQuantity("1"); setBillingAmount("");
        setSelected(""); setOrderModalOpen(false); setActiveCategory(""); setCustomerPage("orders");
        if (result.executionChannel === YAAHLAN_PHONE_PROVIDER) {
          setNotice("تم تسجيل طلب ياأهلان وإرساله إلى طابور الهاتف. الحالة: " +
            (phoneExecutionStatusName[result.phoneExecutionStatus] || "بانتظار الهاتف") +
            ". لن تُعاد محاولة التحويل تلقائياً إذا انقطعت العملية أثناء التنفيذ.");
        } else {
          setNotice(result.blocked === true
            ? "تعذر إتمام الطلب حالياً. يرجى المحاولة لاحقاً."
            : result.supplierStatus === "reject"
              ? "تعذر إتمام الطلب حالياً. تم تحرير المبلغ المحجوز إلى محفظتك."
              : "تم تسجيل طلب الشراء وإرساله من الخادم الآمن. حالة الطلب: " +
              (result.supplierStatus === "accept" ? "أكد المورد إتمام الشحن وتم إكمال الطلب تلقائياً" :
               result.supplierStatus === "wait" ? "بانتظار تأكيد المورد" : "قيد التحقق من المورد") +
              ". لن يُعاد إرسال عملية الشراء عند انقطاع الاتصال.");
        }
        return;
    } catch (e) {
      const err = e as { code?: string; message?: string };
      const code = err?.code ? String(err.code) : "validation";
      const message = err?.message ? String(err.message) : "حدث خطأ غير معروف";
      setNotice("");
      const insufficientFunds =
        message.includes("رصيدك المتاح غير كافٍ") ||
        message.includes("الحد الائتماني المتاح غير كافٍ") ||
        message.includes("لا توجد محفظة مفعّلة") ||
        message.includes("طلب إيداع قيد المراجعة");
      setError(insufficientFunds ? "لا يوجد رصيد كافي" : `فشل الطلب أثناء مرحلة: ${orderStage} [${code}]: ${message}`);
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
    if (!user) { setError("سجّل الدخول أولاً لإرسال طلب الإيداع."); return; }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) { setError("أدخل مبلغ إيداع صحيحاً أكبر من الصفر."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const latestRatesSnap = await getDoc(doc(db, "settings", "walletDepositRates"));
      const latestRatesData = latestRatesSnap.exists() ? latestRatesSnap.data() : {};
      const latestRates = { usdFrom: Number(latestRatesData.usdFrom) > 0 ? Number(latestRatesData.usdFrom) : 164, usdToTry: Number(latestRatesData.usdToTry) > 0 ? Number(latestRatesData.usdToTry) : 8190, sypFrom: Number(latestRatesData.sypFrom) > 0 ? Number(latestRatesData.sypFrom) : 30000, sypToTry: Number(latestRatesData.sypToTry) > 0 ? Number(latestRatesData.sypToTry) : 9080 };
      if (JSON.stringify(latestRates) !== JSON.stringify(ratesSnapshot)) { setWalletDepositRates(latestRates); throw new Error("\u062a\u063a\u064a\u0651\u0631 \u0633\u0639\u0631 \u0635\u0631\u0641 \u0627\u0644\u0645\u062d\u0627\u0641\u0638. \u0631\u0627\u062c\u0639 \u0627\u0644\u0645\u0628\u0644\u063a \u0627\u0644\u0645\u062d\u062f\u0651\u062b \u062b\u0645 \u0623\u0639\u062f \u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u0637\u0644\u0628."); }
      // Check legacy requests as well as the transactional lock used for all new requests.
      const pendingQuery = query(collection(db, "depositRequests"), where("userId", "==", user.uid), where("status", "==", "pending"), limit(1));
      const pendingSnapshot = await getDocs(pendingQuery);
      if (pendingSnapshot.docs.some(d => d.data().status === "pending")) throw new Error("لديك طلب إيداع قيد المراجعة بالفعل. انتظر قبول الطلب أو رفضه قبل إرسال طلب جديد.");
      const requestRef = doc(collection(db, "depositRequests"));
      const lockRef = doc(db, "depositLocks", user.uid);
      await runTransaction(db, async tx => {
        const counterRef = doc(db, "counters", "deposits");
        const lockSnap = await tx.get(lockRef);
        const counterSnap = await tx.get(counterRef);
        if (lockSnap.exists()) throw new Error("لديك طلب إيداع قيد المراجعة بالفعل. انتظر قبول الطلب أو رفضه قبل إرسال طلب جديد.");
        const displayId = (counterSnap.exists() ? Number(counterSnap.data().value) : 999) + 1;
        tx.set(counterRef, { value: displayId, updatedAt: serverTimestamp() });
        tx.set(doc(db, "counterMetadata", "deposits"), { lastDocumentId: requestRef.id, updatedAt: serverTimestamp() });
        tx.set(lockRef, { requestId: requestRef.id, userId: user.uid, createdAt: serverTimestamp() });
        tx.set(requestRef, { displayId, userId: user.uid, amount, currency: depositCurrency, method: depositMethod, reference: "", receiptImageDataUrl: depositReceiptDataUrl, walletDepositRate: ratesSnapshot, status: "pending", createdAt: serverTimestamp() });
      });
      try {
        await sendNotificationEvent(user, "deposit", { requestId: requestRef.id });
      } catch (notificationError) {
        console.warn("تعذر إرسال إشعار طلب إضافة الرصيد إلى تيليجرام:", notificationError);
      }
      setDepositAmount(""); setDepositReceiptDataUrl("");
      setNotice("تم إرسال طلب الإيداع للمراجعة. لا يمكنك إرسال طلب آخر حتى تتم مراجعة هذا الطلب.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر إرسال طلب الإيداع"); }
    finally { setBusy(false); }
  }

  async function reviewDeposit(r: DepositRequest, decision: "approved" | "rejected") {
    if (!window.confirm(decision === "approved" ? "اعتماد الإيداع وإضافة المبلغ إلى المحفظة؟" : "هل تريد رفض طلب الإيداع؟")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const idToken = await user!.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/deposits/review", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + idToken }, body: JSON.stringify({ requestId: r.id, decision }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || "تعذرت مراجعة طلب الإيداع.");
      try {
        await sendNotificationEvent(user!, "deposit-status", { requestId: r.id });
      } catch (notificationError) {
        console.warn("تعذر إرسال إشعار حالة الإيداع إلى المتصفح:", notificationError);
      }
      setNotice(decision === "approved" ? "تم اعتماد الإيداع وتحديث رصيد المستخدم." : "تم رفض طلب الإيداع.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذرت مراجعة طلب الإيداع"); }
    finally { setBusy(false); }
  }

    async function addWalletBalance(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(walletAddAmount);
    if (!walletTarget || !Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
      setError("اختر مستخدماً وأدخل مبلغاً صحيحاً أكبر من الصفر."); return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const ledgerRef = doc(collection(db, "walletTransactions"));
      await runTransaction(db, async tx => {
        const userRef = doc(db, "users", walletTarget);
        const walletRef = doc(db, "wallets", walletTarget);
        const statsRef = doc(db, "publicStats", "daily");
        const [userSnap, walletSnap, statsSnap] = await Promise.all([
          tx.get(userRef), tx.get(walletRef), tx.get(statsRef)
        ]);
        if (!userSnap.exists()) throw new Error("المستخدم غير موجود.");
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
        tx.set(ledgerRef, { userId: walletTarget, type: "admin_credit", amount, currency: walletAddCurrency, amountAppliedToDebt: appliedToDebt, description: appliedToDebt > 0 ? "قيد من الإدارة؛ سداد دين " + appliedToDebt + " " + walletAddCurrency + " وإضافة المتبقي للرصيد" : "إضافة رصيد من الإدارة", balanceBefore, balanceAfter: Number(balances[walletAddCurrency] || 0), debtBefore, debtAfter: Number(debts[walletAddCurrency] || 0), createdAt: serverTimestamp(), createdBy: user!.uid });

        const usdFrom = Number(walletDepositRates.usdFrom);
        const usdToTry = Number(walletDepositRates.usdToTry);
        const sypFrom = Number(walletDepositRates.sypFrom);
        const sypToTry = Number(walletDepositRates.sypToTry);
        const amountTry = walletAddCurrency === "TRY" ? amount
          : walletAddCurrency === "USD" && usdFrom > 0 && usdToTry > 0 ? amount * usdToTry / usdFrom
          : walletAddCurrency === "SYP" && sypFrom > 0 && sypToTry > 0 ? amount * sypToTry / sypFrom
          : NaN;
        if (!Number.isFinite(amountTry) || amountTry <= 0) throw new Error("تعذر تحويل مبلغ إضافة الإدارة إلى الليرة التركية لتسجيل إحصائية اليوم.");
        const previousStats = statsSnap.exists() ? statsSnap.data() : {};
        const sameDay = previousStats.dateKey === istanbulDayKey();
        tx.set(statsRef, {
          dateKey: istanbulDayKey(),
          deposits: (sameDay ? Number(previousStats.deposits || 0) : 0) + 1,
          depositAmountTry: (sameDay ? Number(previousStats.depositAmountTry || 0) : 0) + Math.round((amountTry + Number.EPSILON) * 100) / 100,
          shipments: sameDay ? Number(previousStats.shipments || 0) : 0,
          shipmentAmounts: sameDay
            ? { TRY: Number(previousStats.shipmentAmounts?.TRY || 0), USD: Number(previousStats.shipmentAmounts?.USD || 0), SYP: Number(previousStats.shipmentAmounts?.SYP || 0) }
            : { TRY: 0, USD: 0, SYP: 0 }
        }, { merge: true });
      });
      try {
        await sendNotificationEvent(user!, "admin-credit", { transactionId: ledgerRef.id });
      } catch (notificationError) {
        console.warn("تعذر إرسال إشعار إضافة رصيد المحفظة إلى تيليجرام:", notificationError);
      }
      setWalletAddAmount("");
      setNotice("تمت إضافة الرصيد. إذا كانت المحفظة آجلة فسيُسدد الدين أولاً ثم يضاف المتبقي كرصيد متاح.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذرت إضافة الرصيد"); }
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
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تحميل بقية سجل المحفظة"); }
  }

  async function loadMoreAdminWalletTransactions() {
    if (!walletTarget || !adminWalletTransactionsCursor || !adminWalletTransactionsHasMore) return;
    try {
      const next = await getDocs(query(collection(db, "walletTransactions"), where("userId", "==", walletTarget), orderBy("createdAt", "desc"), startAfter(adminWalletTransactionsCursor), limit(50)));
      const items = next.docs.map(d => ({ id: d.id, ...d.data() } as WalletTransaction));
      setAdminWalletTransactions(previous => { const seen = new Set(previous.map(item => item.id)); return [...previous, ...items.filter(item => !seen.has(item.id))]; });
      setAdminWalletTransactionsCursor(next.docs[next.docs.length - 1] || adminWalletTransactionsCursor);
      setAdminWalletTransactionsHasMore(next.docs.length === 50);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تحميل بقية سجل المحفظة المحدد"); }
  }
    async function saveUserGeneralMarkup(e: React.FormEvent) {
    e.preventDefault();
    const percent = Number(pricingGeneralPercent);
    if (!selectedPricingUser || pricingGeneralPercent.trim() === "" || !Number.isFinite(percent) || percent < 0 || percent > 1000) { setError("أدخل نسبة ربح عامة صحيحة بين 0 و1000%."); return; }
    setBusy(true); setError(""); setNotice("");
    try { await updateDoc(doc(db, "users", selectedPricingUser), { customMarkupPercent: percent, updatedAt: serverTimestamp() }); setNotice("تم حفظ نسبة الربح العامة لهذا المستخدم."); }
    catch (e) { setError(e instanceof Error ? e.message : "تعذر حفظ نسبة الربح العامة"); }
    finally { setBusy(false); }
  }

  async function saveUserAppMarkup(e: React.FormEvent) {
    e.preventDefault();
    const percent = Number(pricingAppPercent);
    const group = customerSearchAppGroups.find(item => item.appName === pricingAppName);
    if (!selectedPricingUser || !group || pricingAppPercent.trim() === "" || !Number.isFinite(percent) || percent < 0 || percent > 1000) { setError("اختر تطبيقاً وأدخل نسبة ربح صحيحة بين 0 و1000%."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const currentUser = walletUsers.find(item => item.uid === selectedPricingUser);
      const customServiceMarkupPercents = { ...(currentUser?.customServiceMarkupPercents || {}) };
      group.services.forEach(service => { customServiceMarkupPercents[service.id] = percent; });
      await updateDoc(doc(db, "users", selectedPricingUser), { customServiceMarkupPercents, updatedAt: serverTimestamp() });
      setNotice("تم حفظ نسبة ربح " + percent + "% لتطبيق " + group.appName + " على " + group.services.length + " خدمة.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر حفظ نسبة ربح التطبيق"); }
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
      setNotice("تم إلغاء نسبة التطبيق المحدد، وسيعود إلى النسبة العامة إن وُجدت.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر إلغاء نسبة التطبيق"); }
    finally { setBusy(false); }
  }

    async function loadMoreAdminUsers() {
    if (!user || user.uid !== STORE_OWNER_ADMIN_UID || !walletUsersCursor || !walletUsersHasMore || adminUsersLoadingMore) return;
    setAdminUsersLoadingMore(true);
    try {
      const snapshot = await getDocs(query(collection(db, "users"), orderBy(documentId()), startAfter(walletUsersCursor), limit(100)));
      setWalletUsers(previous => {
        const merged = new Map(previous.map(item => [item.uid, item]));
        snapshot.docs.forEach(item => merged.set(item.id, { ...item.data(), uid: item.id } as Profile));
        return Array.from(merged.values());
      });
      if (snapshot.docs.length) {
        walletUsersLoadedPageCountRef.current += 1;
        setWalletUsersCursor(snapshot.docs[snapshot.docs.length - 1]);
      }
      setWalletUsersHasMore(snapshot.docs.length === 100);
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تحميل بقية الحسابات.");
    } finally {
      setAdminUsersLoadingMore(false);
    }
  }

  async function refreshCustomerWalletTotals() {
    if (!user || user.uid !== STORE_OWNER_ADMIN_UID || !isStoreOwnerAdmin) {
      setError("عرض إجمالي الأرصدة متاح لحساب المالك الإداري الأساسي فقط.");
      return;
    }
    setWalletTotalsBusy(true);
    setError("");
    try {
      const callable = httpsCallable(functions, "adminGetWalletTotals");
      const response = await callable({});
      const result = response.data as { totals: { TRY: number; USD: number; SYP: number }; walletCount: number };
      setWalletTotals({
        TRY: Number(result.totals?.TRY || 0),
        USD: Number(result.totals?.USD || 0),
        SYP: Number(result.totals?.SYP || 0),
        walletCount: Number(result.walletCount || 0)
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تحميل إجمالي الأرصدة.");
    } finally {
      setWalletTotalsBusy(false);
    }
  }

  async function deleteSelectedAccounts() {
    if (!user || user.uid !== STORE_OWNER_ADMIN_UID || !isStoreOwnerAdmin) {
      setError("حذف الحسابات متاح لحساب المالك الإداري الأساسي فقط.");
      return;
    }
    const targets = Array.from(new Set(selectedDeleteUserIds)).filter(uid => uid && uid !== STORE_OWNER_ADMIN_UID);
    if (!targets.length) {
      setError("حدد حساباً واحداً على الأقل للحذف.");
      return;
    }
    const targetSummary = targets.slice(0, 10).map(uid => {
      const item = walletUsers.find(entry => entry.uid === uid);
      const label = item?.email || item?.displayName || [item?.customerName, item?.surname].filter(Boolean).join(" ") || uid;
      return label + " (" + uid + ")";
    }).join("\n");
    const additionalTargets = targets.length > 10 ? "\n... و" + (targets.length - 10) + " حسابات أخرى" : "";
    const confirmed = window.confirm(
      "تأكيد حذف " + targets.length + " حساب نهائياً من Firebase Authentication؟\n\n" +
      targetSummary + additionalTargets + "\n\n" +
      "سيُحذف ملف الحساب وبياناته الفرعية. ستُحفظ المحفظة كسجل مؤرشف، وتبقى الطلبات والحركات المالية مرتبطة بمعرّف الحساب للتدقيق، وتُرفض طلبات الإيداع المعلقة. لا يمكن التراجع عن حذف تسجيل الدخول."
    );
    if (!confirmed) return;
    setDeleteAccountsBusy(true);
    setError("");
    setNotice("");
    const deleted: string[] = [];
    const failed: Array<{ uid: string; reason: string }> = [];
    try {
      const callable = httpsCallable(functions, "adminDeleteAccounts");
      for (let offset = 0; offset < targets.length; offset += 50) {
        const response = await callable({ uids: targets.slice(offset, offset + 50) });
        const result = response.data as { deleted?: string[]; failed?: Array<{ uid: string; reason: string }> };
        deleted.push(...(result.deleted || []));
        failed.push(...(result.failed || []));
      }
      if (deleted.length) {
        const removed = new Set(deleted);
        setWalletUsers(previous => previous.filter(item => !removed.has(item.uid)));
        setSelectedDeleteUserIds(previous => previous.filter(uid => !removed.has(uid)));
        setNotice("تم حذف " + deleted.length + " حساب بنجاح، مع الاحتفاظ بسجلات الطلبات والحركات المالية.");
        if (walletTotals) await refreshCustomerWalletTotals();
      }
      if (failed.length) setError("تعذر حذف " + failed.length + " حساب: " + failed.map(item => item.uid + " — " + item.reason).join("؛ "));
      if (!deleted.length && !failed.length) setNotice("لم تُنفذ أي عملية حذف.");
    } catch (err) {
      if (deleted.length) {
        const removed = new Set(deleted);
        setWalletUsers(previous => previous.filter(item => !removed.has(item.uid)));
        setSelectedDeleteUserIds(previous => previous.filter(uid => !removed.has(uid)));
        setNotice("تم حذف " + deleted.length + " حساب قبل تعذر إكمال بقية الدفعات.");
        if (walletTotals) await refreshCustomerWalletTotals();
      }
      setError(err instanceof Error ? err.message : "تعذر تنفيذ حذف الحسابات.");
    } finally {
      setDeleteAccountsBusy(false);
    }
  }

  async function saveWalletSettings(e: React.FormEvent) {
    e.preventDefault();
    const limit = Number(walletCreditLimit);
    if (!walletTarget || !Number.isFinite(limit) || limit < 0 || limit > 100000000) { setError("اختر مستخدماً وأدخل حداً ائتمانياً صحيحاً."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      await runTransaction(db, async tx => {
        const userRef = doc(db, "users", walletTarget);
        const walletRef = doc(db, "wallets", walletTarget);
        const [userSnap, walletSnap] = await Promise.all([tx.get(userRef), tx.get(walletRef)]);
        if (!userSnap.exists()) throw new Error("المستخدم غير موجود.");
        const wallet = walletSnap.exists() ? walletSnap.data() : {};
        const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };
        const reserved = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
        if (walletTypeEdit === "prepaid" && (Object.values(debts).some(value => Number(value) > 0) || Object.values(reserved).some(value => Number(value) > 0))) {
          throw new Error("لا يمكن تحويل المحفظة إلى مسبقة الدفع قبل تسوية الديون وتحرير جميع المبالغ المحجوزة.");
        }
        if (walletTypeEdit === "postpaid") {
          if (Object.entries(reserved).some(([currency, value]) => Number(value) > 0 && currency !== walletCreditCurrency)) throw new Error("لا يمكن تغيير عملة الحد الائتماني مع وجود طلبات محجوزة بعملة أخرى.");
          const committed = Number(debts[walletCreditCurrency] || 0) + Number(reserved[walletCreditCurrency] || 0);
          if (committed > limit) throw new Error("الحد الائتماني الجديد أقل من الديون والمبالغ المحجوزة الحالية.");
        }
        tx.set(walletRef, { walletType: walletTypeEdit, creditLimit: limit, creditLimitCurrency: walletCreditCurrency, balances: { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) }, reservedBalances: reserved, debts, updatedAt: serverTimestamp() }, { merge: true });
      });
      setNotice("تم حفظ إعدادات المحفظة للمستخدم.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر حفظ إعدادات المحفظة"); }
    finally { setBusy(false); }
  }

    async function saveExchangeRates(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !isStoreOwnerAdmin) { setError("تعديل أسعار الصرف متاح للإدارة فقط."); return; }
    const usdToTry = Number(rateTry), usdToSyp = Number(rateSyp);
    if (!Number.isFinite(usdToTry) || !Number.isFinite(usdToSyp) || usdToTry <= 0 || usdToSyp <= 0 || usdToTry > 100000000 || usdToSyp > 100000000) { setError("أدخل أسعار صرف صحيحة وأكبر من الصفر."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      await setDoc(doc(db, "settings", "exchangeRates"), { baseCurrency: "USD", usdToTry, usdToSyp, updatedAt: serverTimestamp(), updatedBy: user.uid });
      setExchangeRates({ usdToTry, usdToSyp });
      setNotice("تم حفظ أسعار الصرف. ستُستخدم الأسعار الجديدة في عمليات الشراء الجديدة فقط، وتبقى الطلبات السابقة على سعرها المسجل.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر حفظ أسعار الصرف"); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (!user || !isStoreOwnerAdmin || adminTab !== "announcements" || announcementMode !== "single") return;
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
      .catch(error => { if (active) setError(error instanceof Error ? error.message : "تعذر تحميل حسابات المستخدمين"); })
      .finally(() => { if (active) setDirectMessageUsersLoading(false); });
    return () => { active = false; };
  }, [user, profile?.role, adminTab, announcementMode]);

  async function sendAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    const message = announcementMessage.trim();
    if (!message) { setError("اكتب نص الرسالة."); return; }
    if (message.length > 1200) { setError("نص الرسالة يجب ألا يتجاوز 1200 حرف."); return; }
    if (announcementMode === "single" && !directMessageUsers.some(item => item.uid === directMessageUserId)) {
      setError("حدد حساب المستخدم الذي تريد مراسلته."); return;
    }
    if (announcementMode !== "all" && announcementMode !== "single") return;
    setBusy(true); setError(""); setNotice("");
    try {
      if (announcementMode === "all") {
        const announcementRef = await addDoc(collection(db, "announcements"), { title: "رسالة مباشرة", message, createdAt: serverTimestamp(), createdBy: user!.uid });
        try {
          const push = await sendNotificationEvent(user!, "announcement", { announcementId: announcementRef.id });
          if (push.noTokens) setNotice("تم نشر الرسالة لجميع المستخدمين داخل المتجر، لكن لا توجد أجهزة فعّلت الإشعارات بعد.");
          else if (push.duplicate) setNotice("تم نشر الرسالة، وإشعارها سبق إرساله.");
          else setNotice("تم نشر الرسالة وإرسال إشعار فوري إلى " + Number(push.sent || 0).toLocaleString("ar-u-nu-latn") + " جهاز.");
        } catch (pushError) {
          console.warn("تعذر إرسال إشعار الرسالة العامة:", pushError);
          setNotice("تم نشر الرسالة داخل المتجر، لكن تعذر إرسال إشعارات المتصفح حالياً.");
        }
      } else {
        const notificationRef = await addDoc(collection(db, "users", directMessageUserId, "notifications"), {
          title: "رسالة مباشرة", message, kind: "direct", read: false, createdAt: serverTimestamp(), createdBy: user!.uid
        });
        try {
          const push = await sendNotificationEvent(user!, "direct-message", { userId: directMessageUserId, notificationId: notificationRef.id });
          if (push.noTokens) setNotice("تم إرسال الرسالة إلى صندوق إشعارات المستخدم، لكنه لم يفعّل الإشعارات على أي جهاز.");
          else if (push.duplicate) setNotice("تم إرسال الرسالة، وإشعارها سبق إرساله.");
          else setNotice("تم إرسال الرسالة وإشعار فوري إلى " + Number(push.sent || 0).toLocaleString("ar-u-nu-latn") + " جهاز للمستخدم المحدد.");
        } catch (pushError) {
          console.warn("تعذر إرسال إشعار الرسالة الخاصة:", pushError);
          setNotice("تم حفظ الرسالة للمستخدم المحدد، لكن تعذر إرسال إشعار المتصفح حالياً.");
        }
      }
      setAnnouncementMessage("");
      if (announcementMode === "single") setDirectMessageUserId("");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر حفظ الرسالة"); }
    finally { setBusy(false); }
  }

  async function markNotificationRead(n: UserNotification) {
    if (!user || n.read) return;
    try { await updateDoc(doc(db, "users", user.uid, "notifications", n.id), { read: true }); }
    catch (e) { setError(e instanceof Error ? e.message : "تعذر تحديث الإشعار"); }
  }

  function exportOrdersCsv() {
    const headers = ["رقم الطلب","التاريخ والوقت (إسطنبول)","العميل","البريد الإلكتروني","الخدمة","البيان","الكمية","الإجمالي","العملة","المصدر","الحالة"];
    const rows = adminOrdersFiltered.map(o => [o.displayId || o.id, orderDateTime(o.createdAt), o.customerName || "", o.customerEmail || "", o.serviceName, o.target, o.quantity ?? 1, o.amount, o.currency, o.fulfillment === "api" ? "API" : "يدوي", statusName[o.status] || o.status]);
    const csv = "\uFEFF" + [headers, ...rows].map(row => row.map(value => `"${String(value ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a"); link.href = url; link.download = "طلبات-ابن-العرب.csv"; link.click(); URL.revokeObjectURL(url);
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
      if (!response.ok || result?.ok !== true) throw new Error(result?.error || "تعذر فحص حالة المورد.");
      const checkResult = result.result || {};
      if (checkResult.uncertain) {
        setError("لم تصل نتيجة مؤكدة من المورد أو تعذر حفظ نتيجة الفحص. بقي الطلب قيد التنفيذ والمبلغ محجوزاً. لا تعاود إرسال طلب الشراء.");
      } else if (checkResult.skipped) {
        setError("لا يوجد معرّف طلب محفوظ لدى المورد، لذلك تعذر فحصه. لم نُعد إرسال الطلب.");
      } else if (checkResult.terminal) {
        setNotice(checkResult.status === "completed"
          ? "الطلب مسجل كمكتمل بالفعل."
          : "الطلب مسجل كمرفوض بالفعل.");
      } else if (checkResult.supplierStatus === "accept") {
        setNotice("أكد المورد قبول الطلب. بقي الطلب قيد التنفيذ والمبلغ محجوزاً حتى تؤكد الإدارة تنفيذ الخدمة؛ لم يُخصم الرصيد نهائياً.");
      } else if (checkResult.supplierStatus === "reject") {
        setNotice("أكد المورد رفض الطلب وتم تحرير المبلغ المحجوز إلى المحفظة.");
      } else if (checkResult.supplierStatus === "wait") {
        setNotice("رد المورد أن الطلب ما زال قيد الانتظار. بقي الطلب قيد التنفيذ والمبلغ محجوزاً.");
      } else {
        setNotice("لم تصل حالة مفهومة أو مؤكدة من المورد. بقي الطلب قيد التنفيذ والمبلغ محجوزاً. لا تعاود إرسال طلب الشراء.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر فحص حالة الطلب.");
    } finally { setOrderCheckBusyId(null); }
  }

  async function manuallyCheckProcessingApiOrders() {
    if (!user || !isStoreOwnerAdmin) { setError("هذه العملية متاحة للمدير فقط."); return; }
    const candidates = orders.filter(order =>
      order.status === "processing" && order.fulfillment === "api" &&
      !["reject", "rejected"].includes(String(order.supplierStatus || ""))
    );
    if (!candidates.length) { setNotice("لا توجد طلبات API قيد التنفيذ تحتاج إلى فحص."); return; }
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
      if (!response.ok || result?.ok !== true) throw new Error(result?.error || "تعذر فحص الطلبات.");
      setManualOrderCheckOffset(offset + selectedOrders.length >= candidates.length ? 0 : offset + selectedOrders.length);
      const rejected = Number(result.rejected || 0);
      const checked = Number(result.checked || 0);
      const skipped = Array.isArray(result.results) ? result.results.filter((item: any) => item.outcome === "skipped" || item.outcome === "not_found").length : 0;
      const uncertain = Array.isArray(result.results) ? result.results.filter((item: any) => item.outcome === "uncertain").length : 0;
      setNotice("اكتمل الفحص اليدوي: " + checked + " طلب. حالات رفض مؤكدة: " + rejected +
        ". طلبات تم تجاوزها: " + skipped + ". نتائج غير مؤكدة: " + uncertain +
        (candidates.length > selectedOrders.length ? "؛ توجد طلبات إضافية، اضغط بعد 60 ثانية لفحص الدفعة التالية." : "") +
        " لا يتم إرسال طلب شراء جديد.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر فحص الطلبات قيد التنفيذ.");
    } finally { setManualOrderCheckBusy(false); }
  }

  async function changeStatus(o: Order, status: string) {
    if (o.status !== "processing") { setError("يمكن للإدارة تعديل الطلبات قيد التنفيذ فقط."); return; }
    if (!["completed", "rejected"].includes(status)) { setError("يمكن تغيير الطلب قيد التنفيذ إلى مكتمل أو مرفوض فقط."); return; }
    if (o.fulfillment === "api" && status === "rejected" && o.supplierStatus !== "reject" && o.supplierStatus !== "unknown") { setError("لا يمكن تحرير الحجز إلا بعد رفض مؤكد من المورد أو نتيجة مجهولة يراجعها المدير يدوياً."); return; }
    if (o.fulfillment === "api" && status === "completed" && o.supplierStatus !== "accept" && o.supplierStatus !== "unknown") { setError("لا يمكن إكمال الطلب إلا بعد قبول المورد أو نتيجة مجهولة يتحقق منها المدير يدوياً."); return; }
    if (status === "completed" && o.fulfillment !== "api" && !window.confirm("تأكيد إتمام الطلب بعد تنفيذ الخدمة فعلياً؟ عند التأكيد سيُخصم المبلغ المحجوز من محفظة العميل.")) return;
    if (status === "rejected" && o.fulfillment === "api" && o.supplierStatus === "unknown" &&
        !window.confirm("نتيجة المورد غير معروفة. هل تحققت يدوياً من لوحة AlayhamCell وتأكدت أن العملية فشلت؟ عند التأكيد سيُحرر المبلغ المحجوز للعميل.")) return;
    if (status === "completed" && o.fulfillment === "api" && !window.confirm(o.supplierStatus === "unknown"
      ? "نتيجة المورد غير معروفة. هل تحققت يدوياً من لوحة AlayhamCell وتأكدت أن الشحن تم فعلياً؟ سيُخصم المبلغ المحجوز عند التأكيد."
      : "المورد أكد إتمام الشحن. هل تريد تثبيت إكمال الطلب؟ سيُخصم المبلغ المحجوز عند التأكيد.")) return;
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
        if (!orderSnap.exists()) throw new Error("الطلب غير موجود.");
        const order = orderSnap.data();
        if (order.status !== "processing") throw new Error("يمكن للإدارة تعديل الطلبات قيد التنفيذ فقط، والطلبات المكتملة أو المرفوضة نهائياً.");
        if (!["completed", "rejected"].includes(status)) throw new Error("يمكن تغيير الطلب قيد التنفيذ إلى مكتمل أو مرفوض فقط.");
        const walletRef = doc(db, "wallets", order.userId);
        const walletSnap = (status === "completed" || status === "rejected") ? await tx.get(walletRef) : null;
        const statsRef = doc(db, "publicStats", "daily");
        const statsSnap = status === "completed" ? await tx.get(statsRef) : null;
        const supplierLockRef = supplierLockId ? doc(db, "supplierOrderLocks", supplierLockId) : null;
        const supplierLockSnap = supplierLockRef ? await tx.get(supplierLockRef) : null;
        if (status === "completed" || status === "rejected") {
          const wallet = walletSnap?.exists() ? walletSnap.data() : {};
          const manualUnknownDecision = order.fulfillment === "api" && order.supplierStatus === "unknown";
          const manualUnknownRejection = manualUnknownDecision && status === "rejected";
          if (manualUnknownRejection && o.supplierStatus !== "unknown") {
            throw new Error("تغيرت نتيجة المورد منذ فتح الطلب. أعد فتح الطلب وتحقق من النتيجة قبل الرفض اليدوي.");
          }
          const settlement = planOrderSettlement(order as any, wallet as any, status as "completed" | "rejected", {
            allowUnknownApiRejection: manualUnknownRejection
          });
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
              description: "خصم مقابل طلب خدمة", serviceName: order.serviceName, displayId: order.displayId,
              balanceBefore, balanceAfter, debtBefore, debtAfter,
              relatedOrderId: o.id, createdAt: serverTimestamp(), createdBy: user!.uid
            });
            const previousStats = statsSnap?.exists() ? statsSnap.data() : {};
            const sameDay = previousStats.dateKey === istanbulDayKey();
            const previousShipmentAmounts = sameDay ? (previousStats.shipmentAmounts || {}) : {};
            const shipmentAmounts = {
              TRY: Number(previousShipmentAmounts.TRY || 0),
              USD: Number(previousShipmentAmounts.USD || 0),
              SYP: Number(previousShipmentAmounts.SYP || 0)
            };
            const shipmentCurrency = String(order.currency || "");
            if (shipmentCurrency === "TRY" || shipmentCurrency === "USD" || shipmentCurrency === "SYP") {
              shipmentAmounts[shipmentCurrency] += Number(settlement.capturedAmount || 0);
            }
            tx.set(statsRef, {
              dateKey: istanbulDayKey(),
              deposits: sameDay ? Number(previousStats.deposits || 0) : 0,
              depositAmountTry: sameDay ? Number(previousStats.depositAmountTry || 0) : 0,
              shipments: (sameDay ? Number(previousStats.shipments || 0) : 0) + 1,
              shipmentAmounts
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
        tx.set(notificationRef, { title: "تحديث حالة طلب الخدمة", message: "طلب " + order.serviceName + " (" + o.id + ") أصبح: " + (statusName[status] || status) + (status === "rejected" ? " وتم تحرير المبلغ المحجوز." : ""), kind: "order_" + status, read: false, createdAt: serverTimestamp(), createdBy: user!.uid });
      });
      try {
        await sendNotificationEvent(user!, "order-status", { orderId: o.id });
      } catch (notificationError) {
        console.warn("تعذر إرسال إشعار حالة الطلب إلى المتصفح:", notificationError);
      }
      setNotice(status === "completed" ? "تم إكمال الطلب وتثبيت الخصم دون تكرار." : status === "rejected" ? "تم رفض الطلب وإعادة المبلغ المحجوز إلى الرصيد المتاح." : "تم تحديث حالة الطلب وإرسال إشعار للعميل.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تحديث الطلب"); }
    finally { setBusy(false); }
  }

    const isAdminStorefront = isAdminStorefrontMode;
    const isAdminDashboard = isStoreOwnerAdmin && !isAdminStorefront;
    const legalPath = window.location.pathname.endsWith("/") && window.location.pathname !== "/" ? window.location.pathname.slice(0, -1) : window.location.pathname;
    if (!authReady || (user && !profile)) return <main className="shell"><p>جارٍ تحميل المنصة...</p></main>;
  if (maintenanceLocked) return <main className="shell maintenance-customer-shell" dir="rtl"><section className="maintenance-customer-card"><div className="maintenance-customer-icon">🛠️</div><span className="eyebrow">IBN-ALARAB STORE</span><h1>المتجر تحت الصيانة</h1><p>نعمل حالياً على تحسين المتجر. ستعود الخدمات تلقائياً عند انتهاء الوقت المحدد.</p><div className="maintenance-countdown"><span>{maintenanceStatus.endsAtMs>0?"الوقت المتبقي":"تم إيقاف المتجر مؤقتاً للصيانة"}</span><strong>{maintenanceStatus.endsAtMs>0?formatMaintenanceCountdown(maintenanceRemainingMs):"..."}</strong></div>{!user?<><h2>تسجيل الدخول</h2>{error&&<p className="error" role="alert">{error}</p>}<form onSubmit={submitAuth}><label>البريد الإلكتروني<input type="text" inputMode="email" autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={email} onChange={e=>setEmail(e.target.value)} required/></label><label>كلمة المرور<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label><button disabled={busy}>{busy?"جارٍ تسجيل الدخول...":"تسجيل الدخول"}</button></form></>:<button type="button" className="secondary" onClick={()=>void signOut(auth)}>تسجيل الخروج</button>}</section></main>;
    if (legalPath === "/privacy-policy") return <LegalPage kind="privacy" />;
    if (legalPath === "/terms") return <LegalPage kind="terms" />;
    if (legalPath === "/faq") return <FaqPage />;
  return <main className={"shell " + (desktopLayout ? "layout-desktop" : "layout-mobile")}>
    <header><div className="mark">I</div><div className="brand-copy"><h1 className="store-brand-title">متجر ابن العرب ستور | İbnalarabStore</h1></div>{user && isAdminStorefront && <button type="button" className="secondary small admin-store-return" onClick={() => {setAdminTab("home");setCustomerPage("home");setActiveCategory("");setSelected("");setOrderModalOpen(false);setMenuOpen(false);}}>↩ الإدارة</button>}{user && <button type="button" className="notification-trigger" onClick={() => setNotificationOpen(v => !v)} aria-label="الإشعارات">🔔{(notifications.filter(n => !n.read).length + (isAdminDashboard ? adminInbox.filter(n => !n.read).length : 0)) > 0 && <i>{notifications.filter(n => !n.read).length + (isAdminDashboard ? adminInbox.filter(n => !n.read).length : 0)}</i>}</button>}{user && <button type="button" className="menu-trigger" onClick={() => setMenuOpen(v => !v)} aria-label="فتح القائمة">☰</button>}<button type="button" className="theme-toggle" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label="تبديل المظهر">{theme === "dark" ? "☀️" : "🌙"}</button></header>
    <div className="shipping-agent-logo"><img src="/ibn-alarab-shipping-logo.webp" alt="وكيل شحن IBN-ALARAB" /></div>
    <section className="daily-counter-strip" aria-label="إحصائيات اليوم"><div className="daily-counter-heading"><span>إنجازاتنا اليوم</span><small>تتجدد يومياً عند منتصف الليل بتوقيت إسطنبول</small></div><div className="daily-counter-grid"><article className="daily-counter-card"><span className="daily-counter-icon">↗</span><div><strong>{money(dailyCounters.dateKey === istanbulToday ? dailyCounters.depositAmountTry : 0, "TRY")}</strong><small>إجمالي مبالغ الإيداعات المعتمدة</small></div></article><article className="daily-counter-card"><span className="daily-counter-icon">✓</span><div><strong>{(dailyCounters.dateKey === istanbulToday ? (["TRY", "USD", "SYP"] as const).filter(currency => Number(dailyCounters.shipmentAmounts[currency] || 0) > 0).map(currency => money(dailyCounters.shipmentAmounts[currency], currency)).join(" · ") : "") || money(0, "TRY")}</strong><small>قيمة طلبات الشحن المكتملة</small></div></article></div></section>
    <div className="shipping-marquee" role="region" aria-label="إعلان التواصل والطلب"><div className="shipping-marquee-track"><span>وكيل شحن IBN-ALARAB · شحن 105854105 · للطلب والاستعلام واتس <a href="https://wa.me/905366303897" target="_blank" rel="noreferrer">+905366303897</a></span><span aria-hidden="true">وكيل شحن IBN-ALARAB · شحن 105854105 · للطلب والاستعلام واتس <a href="https://wa.me/905366303897" tabIndex={-1} aria-hidden="true">+905366303897</a></span></div></div>
    {notificationOpen && user && <section className="notification-panel"><div className="notification-panel-head"><b>الإشعارات والرسائل العامة</b><button type="button" className="secondary small" onClick={() => setNotificationOpen(false)}>إغلاق</button></div><div className="push-enable-row"><button type="button" className="secondary small" disabled={busy} onClick={enablePushNotifications}>{busy ? "جارٍ التفعيل..." : "تفعيل إشعارات الهاتف 🔔"}</button>{pushStatus && <p className="muted push-status">{pushStatus}</p>}</div>{announcements.map(a => <article className="announcement-item" key={a.id}><b>{a.title}</b><p>{a.message}</p><small>رسالة من إدارة المنصة</small></article>)}{notifications.map(n => <article className={n.read ? "notification-item read" : "notification-item unread"} key={n.id} onClick={() => markNotificationRead(n)}><b>{n.title}</b><p>{n.message}</p><small>{n.read ? "تمت القراءة" : "جديد · اضغط لتحديده كمقروء"}</small></article>)}{isAdminDashboard && adminInbox.map(n => <article className="notification-item unread" key={n.id}><b>{n.title}</b><p>{n.message}</p><small>تنبيه وارد للإدارة</small></article>)}{!announcements.length && !notifications.length && !adminInbox.length && <p className="muted">لا توجد إشعارات حالياً.</p>}</section>}
    {menuOpen && <><button className="menu-backdrop" aria-label="إغلاق القائمة" onClick={() => setMenuOpen(false)} /><aside className="side-menu"><div className="side-menu-head"><div className="mark">I</div><div><b>{profile?.displayName || user?.email}</b><p className="side-menu-greeting">مرحبا بك يا {[profile?.customerName, profile?.surname].map(value => String(value || "").trim()).filter(Boolean).join(" ") || profile?.displayName || user?.email?.split("@")[0] || "عميلنا"} في متجر ابن العرب ستور | İbnalarabStore</p></div><button className="menu-close" onClick={() => setMenuOpen(false)}>×</button></div>{isStoreOwnerAdmin && !isAdminStorefront ? <>
        <button type="button" className={adminTab === "home" ? "side-menu-item admin-home-menu-item active" : "side-menu-item admin-home-menu-item"} onClick={() => {setAdminTab("home");setMenuOpen(false);}}><span>الصفحة الرئيسية</span><b>⌂</b></button>
        {([{id:"orders",label:"لوحة الطلبات",icon:"🛒"},{id:"deposits",label:"طلبات الإيداع",icon:"＋"},{id:"users",label:"إدارة المستخدمين",icon:"♙"},{id:"wallets",label:"إدارة المحافظ",icon:"▣"},{id:"exchange",label:"أسعار صرف العملات",icon:"⇄"},{id:"walletRates",label:"سعر صرف المحافظ",icon:"⇄"},{id:"categories",label:"إدارة الأقسام",icon:"▦"},{id:"announcements",label:"رسائل مباشرة",icon:"✉"}] as const).map(item => <button key={item.id} className={adminTab===item.id?"side-menu-item active":"side-menu-item"} onClick={() => {setAdminTab(item.id);setMenuOpen(false);}}><span>{item.label}</span><b>{item.icon}</b></button>)}
        <button type="button" className={catalogMenuOpen || adminTab === "alayhamcellCatalog" || adminTab === "ibnalarabCatalog" ? "side-menu-item active" : "side-menu-item"} aria-expanded={catalogMenuOpen} onClick={() => setCatalogMenuOpen(value => !value)}><span>قسم الكتالوجات</span><b>▤</b></button>
        {catalogMenuOpen && <div className="side-menu-subitems">
          <button type="button" className={adminTab === "alayhamcellCatalog" ? "side-menu-item active" : "side-menu-item"} onClick={() => {setAdminTab("alayhamcellCatalog");setMenuOpen(false);}}><span>كتالوج الأيهم سيل</span><b>◇</b></button>
          <button type="button" className={adminTab === "ibnalarabCatalog" ? "side-menu-item active" : "side-menu-item"} onClick={() => {setAdminTab("ibnalarabCatalog");setMenuOpen(false);}}><span>كتالوج ابن العرب</span><b>◇</b></button>
        </div>}
        <button type="button" className={adminTab==="maintenance"?"side-menu-item active":"side-menu-item"} onClick={()=>{setAdminTab("maintenance");setMenuOpen(false);}}><span>قسم الصيانة</span><b>🛠️</b></button>
         <button className={adminTab==="store"?"side-menu-item active":"side-menu-item"} onClick={() => {setAdminTab("store");setCustomerPage("home");setActiveCategory("");setSelected("");setMenuOpen(false);}}><span>دخول إلى المتجر</span><b>🏪</b></button>
      </> : <>
        {([{id:"home",label:"الرئيسية",icon:"⌂"},{id:"favorites",label:"خدماتي المفضلة",icon:"♥"},{id:"deposit",label:"إضافة رصيد",icon:"＋"},{id:"orders",label:"طلباتي",icon:"🛒"},{id:"wallet",label:"محفظتي",icon:"▣"},{id:"account",label:"حسابي",icon:"♙"},{id:"about",label:"من نحن",icon:"ⓘ"}] as const).map(item => <button key={item.id} className={customerPage===item.id?"side-menu-item active":"side-menu-item"} onClick={() => {setCustomerPage(item.id);if (item.id === "home") {setActiveCategory("");setSelectedSearchApp("");setOrderModalOpen(false);}setMenuOpen(false);setSelected("");}}><span>{item.label}</span><b>{item.icon}</b></button>)}
        <a className="side-menu-item side-menu-link" href="/terms" onClick={() => setMenuOpen(false)}><span>شروط الاستخدام</span><b>▤</b></a><a className="side-menu-item side-menu-link" href="/privacy-policy" onClick={() => setMenuOpen(false)}><span>سياسة الخصوصية</span><b>♧</b></a><a className="side-menu-item side-menu-link whatsapp-menu-link" href="https://chat.whatsapp.com/Jr9RDhKEsVc1cszYWFYPBd?s=cl&p=a&iam=2" target="_blank" rel="noopener noreferrer" onClick={() => setMenuOpen(false)}><span>قناة ابن العرب ستور للاستعلامات</span><b>◉</b></a><a className="side-menu-item side-menu-link whatsapp-menu-link" href="https://wa.me/905366303897" target="_blank" rel="noreferrer"><span>تواصل مع الإدارة عبر واتساب</span><b>☏</b></a>
      </>}<div className="side-menu-bottom"><button type="button" className="secondary layout-mode-toggle" aria-pressed={desktopLayout} onClick={() => { setDesktopLayout(value => !value); setMenuOpen(false); }}><span>{desktopLayout ? "عرض الهاتف" : "عرض الكمبيوتر"}</span><b>{desktopLayout ? "▯" : "▭"}</b></button><button className="secondary" onClick={() => setTheme(theme==="dark"?"light":"dark")}>{theme==="dark"?"☀️ الوضع الفاتح":"🌙 الوضع الداكن"}</button><button className="secondary" onClick={() => void signOutWithPushCleanup()}>تسجيل الخروج</button></div></aside></>}
    {isAdminDashboard && adminTab === "home" ? null : !user ? <section className="panel">
      <span className="eyebrow">الحساب</span><h2>{mode === "register" ? "إنشاء حساب جديد" : "تسجيل الدخول"}</h2>
      <p className="muted">أنشئ حسابك للوصول إلى خدمات المنصة.</p>
      {error && <p className="error auth-error-banner" role="alert" aria-live="polite">{error}</p>}
      <form onSubmit={submitAuth}>
        <label>البريد الإلكتروني<input type="text" inputMode="email" autoComplete="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={email} onChange={e => setEmail(e.target.value)} required /></label>
        <label>كلمة المرور<input type="password" minLength={6} value={password} onChange={e => setPassword(e.target.value)} required /></label>
        <button disabled={busy}>{busy ? "يرجى الانتظار..." : mode === "register" ? "إنشاء الحساب" : "دخول"}</button>
      </form>
      <div className="auth-divider"><span>أو</span></div>
      <button type="button" className="secondary google-auth-button" disabled={busy} onClick={() => void signInWithGoogle()}>
        {busy ? "يرجى الانتظار..." : "المتابعة باستخدام Google"}
      </button>
      <button type="button" className="link" disabled={busy} onClick={() => {setMode(mode === "register" ? "login" : "register");setError("");}}>{mode === "register" ? "لديك حساب؟ سجّل الدخول" : "ليس لديك حساب؟ أنشئ حساباً"}</button>
    </section> : <section className="panel dashboard">
      <div className="dash-head"><div className="store-welcome-copy"><h2 className="store-welcome-title">الأقسام والخدمات</h2></div></div>
      {profile?.role === "customer" && customerPage === "home" && storeGreeting && <section className="page-card store-greeting" role="status" aria-live="polite"><p>{storeGreeting}</p></section>}
      {customerPage !== "wallet" && customerPage !== "account" && !(isAdminDashboard && adminTab === "wallets") && <section className="global-search-panel" aria-label="البحث العام">
        <label htmlFor="global-site-search">البحث العام في الموقع</label>
        <input id="global-site-search" type="search" value={globalSearch} onChange={e => setGlobalSearch(e.target.value)} placeholder={isAdminDashboard ? "ابحث عن خدمة أو طلب أو حساب..." : "اكتب اسم التطبيق لعرض خدمات الشحن الخاصة به..."} />
        {globalSearch.trim() && !(isAdminDashboard && adminTab === "alayhamcellCatalog") && <div className="global-search-results">
          {isAdminDashboard ? <>
            <p className="muted">نتائج البحث: {globalSearchResults.length}</p>
            {globalSearchResults.length ? globalSearchResults.map((item, index) => <div className="global-search-result" key={item.kind + item.id + index}>
              <div><span className="global-search-kind">{item.kind}</span><b>{item.title}</b><p className="muted">{item.detail}</p>
                {item.kind === "خدمة / تطبيق" && (() => { const service = services.find(s => s.id === item.id); return service ? <div className="service-actions search-service-actions"><button type="button" className="secondary small" onClick={() => { setAdminTab("store"); setCustomerPage("home"); setActiveCategory(getMainServiceCategory(service)); setSelected(""); setGlobalSearch(""); }}>فتح في المتجر</button></div> : null; })()}
              </div>
            </div>) : <p className="muted">لا توجد نتائج مطابقة ضمن البيانات المتاحة لحسابك.</p>}
            {globalSearchResults.length === 60 && <p className="muted">تم عرض أول 60 نتيجة فقط. أضف تفاصيل أكثر لتضييق البحث.</p>}
          </> : <>
            <p className="muted">التطبيقات المطابقة: {customerSearchAppGroups.filter(group => group.appName.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")) || group.services.some(service => service.name.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")))).length}</p>
            {customerSearchAppGroups.filter(group => group.appName.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")) || group.services.some(service => service.name.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")))).length ? customerSearchAppGroups.filter(group => group.appName.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")) || group.services.some(service => service.name.toLocaleLowerCase("ar").includes(globalSearch.trim().toLocaleLowerCase("ar")))).slice(0, 40).map(group => <button type="button" className="global-search-result" key={group.appName} onClick={() => { setCustomerPage("home"); setActiveCategory("__search_app__"); setSelectedSearchApp(group.appName); setGlobalSearch(""); setSelected(""); setQuantity("1"); setOrderModalOpen(false); }}>
              <span className="global-search-kind">تطبيق</span><b>{group.appName}</b><p className="muted">{group.services.length} خدمة شحن متاحة · اضغط لعرض خدمات التطبيق</p>
            </button>) : <p className="muted">ما لقينا تطبيق بهذا الاسم ضمن الخدمات المعروضة.</p>}
          </>}
        </div>}
      </section>}
      {error && <p className="error">{error}</p>}{notice && <p className="notice">{notice}</p>}
      {isStoreOwnerAdmin && adminTab === "maintenance" ? <>
        <h3>قسم الصيانة</h3><section className="page-card maintenance-admin-card"><p className="muted">يمكنك تفعيل الصيانة لمدة محددة، وسيظهر للعملاء عدّاد تنازلي حتى انتهاء المدة. يمكنك تمديدها أو إيقافها في أي وقت.</p>
          <div className={maintenanceStatus.active?"maintenance-admin-status active":"maintenance-admin-status"}><b>{maintenanceStatus.active?"الصيانة مفعّلة":"الصيانة غير مفعّلة حالياً"}</b>{maintenanceStatus.active&&maintenanceStatus.endsAtMs>0&&<strong>{formatMaintenanceCountdown(maintenanceRemainingMs)}</strong>}{maintenanceStatus.active&&maintenanceStatus.endsAtMs<=0&&<small>لم يتم تحديد وقت انتهاء الصيانة.</small>}</div>
          <label>مدة الصيانة بالدقائق<input type="number" min="1" max="10080" step="1" value={maintenanceDurationMinutes} onChange={e=>setMaintenanceDurationMinutes(e.target.value)}/></label>
          <div className="service-actions maintenance-admin-actions"><button type="button" disabled={maintenanceBusy||maintenanceStatus.active} onClick={()=>void updateMaintenance("start")}>تفعيل الصيانة</button><button type="button" className="secondary" disabled={maintenanceBusy||!maintenanceStatus.active} onClick={()=>void updateMaintenance("extend")}>تمديد الوقت</button><button type="button" className="danger" disabled={maintenanceBusy||!maintenanceStatus.active} onClick={()=>void updateMaintenance("stop")}>إيقاف الصيانة الآن</button></div></section>
      </> : isStoreOwnerAdmin && adminTab === "alayhamcellCatalog" ? <ApprovedAlayhamCatalog user={user} globalSearch={globalSearch} /> : isStoreOwnerAdmin && adminTab === "ibnalarabCatalog" ? <YaahlanCatalogManagement user={user} /> : isStoreOwnerAdmin && adminTab === "categories" ? <StoreCategoryManagement user={user} /> : isStoreOwnerAdmin && adminTab === "exchange" ? <>
         <h3>إدارة أسعار صرف العملات</h3>
         <section className="page-card"><p className="muted">أدخل قيمة العملات مقابل دولار أمريكي واحد. مثال توضيحي فقط؛ أدخل أسعارك الفعلية قبل تفعيل التحويلات.</p>
           <form onSubmit={saveExchangeRates}>
             <label>كل 1 دولار أمريكي يساوي كم ليرة تركية؟<input type="number" min="0.000001" max="100000000" step="0.000001" value={rateTry} onChange={e=>setRateTry(e.target.value)} required /></label>
             <label>كل 1 دولار أمريكي يساوي كم ليرة سورية؟<input type="number" min="0.000001" max="100000000" step="0.000001" value={rateSyp} onChange={e=>setRateSyp(e.target.value)} required /></label>
             <p className="muted">سعر 1 USD = {rateTry || "—"} TRY · {rateSyp || "—"} SYP. ويمكن حساب سعر الليرة التركية مقابل السورية من هذين السعرين.</p>
             {exchangeRates?.updatedAt && <p className="muted">آخر تحديث محفوظ. لن تتغير سجلات العمليات السابقة عند تعديل الأسعار.</p>}
             <button disabled={busy}>حفظ أسعار الصرف</button>
           </form>
         </section>
       </> : isStoreOwnerAdmin && adminTab === "walletRates" ? <>
         <h3>سعر صرف المحافظ</h3>
         <section className="page-card">
           <p className="muted">هذه الأسعار مستقلة عن أسعار صرف العملات العامة، وتُستخدم فقط عند اعتماد الإيداعات. يتم تحويل USD وSYP إلى TRY، بينما يضاف إيداع TRY كما هو.</p>
           <form onSubmit={async e => { e.preventDefault(); if (!user || !isStoreOwnerAdmin) return; const values = [Number(walletRateUsdFrom), Number(walletRateUsdTo), Number(walletRateSypFrom), Number(walletRateSypTo)]; if (values.some(n => !Number.isFinite(n) || n <= 0 || n > 1000000000000)) { setError("أدخل قيماً موجبة وصحيحة."); return; } setBusy(true); setError(""); setNotice(""); try { const idToken = await user.getIdToken(); const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/wallet-deposit-rates", { method: "PUT", headers: { "Content-Type": "application/json", Authorization: "Bearer " + idToken }, body: JSON.stringify({ usdFrom: values[0], usdToTry: values[1], sypFrom: values[2], sypToTry: values[3] }) }); const result = await response.json().catch(() => ({})); if (!response.ok || !result.ok) throw new Error(result.error || "تعذر حفظ أسعار الصرف."); setNotice("تم حفظ أسعار صرف المحافظ، وستُطبق عند اعتماد طلبات الإيداع."); } catch (err) { setError(err instanceof Error ? err.message : "تعذر حفظ الأسعار."); } finally { setBusy(false); } }}>
             <h4>الدولار الأمريكي إلى الليرة التركية</h4>
             <div className="two"><label>المبلغ المرسل بالدولار<input type="number" min="0.01" step="0.01" value={walletRateUsdFrom} onChange={e => setWalletRateUsdFrom(e.target.value)} required /></label><label>المبلغ المضاف بالليرة التركية<input type="number" min="0.01" step="0.01" value={walletRateUsdTo} onChange={e => setWalletRateUsdTo(e.target.value)} required /></label></div>
             <p className="muted">معاينة التحويل: {walletRateUsdFrom || "0"} USD = {walletRateUsdTo || "0"} TRY</p>
             <hr />
             <h4>الليرة السورية إلى الليرة التركية</h4>
             <div className="two"><label>المبلغ المرسل بالليرة السورية<input type="number" min="0.01" step="0.01" value={walletRateSypFrom} onChange={e => setWalletRateSypFrom(e.target.value)} required /></label><label>المبلغ المضاف بالليرة التركية<input type="number" min="0.01" step="0.01" value={walletRateSypTo} onChange={e => setWalletRateSypTo(e.target.value)} required /></label></div>
             <p className="muted">معاينة التحويل: {walletRateSypFrom || "0"} SYP = {walletRateSypTo || "0"} TRY</p>
             <hr />
             <p className="muted">يُحفظ المبلغ الأصلي والعملة والمبلغ المحوّل وسعر التحويل في سجل المحفظة. تعديل الأسعار لا يغيّر الإيداعات السابقة.</p>
             <button disabled={busy}>حفظ سعر صرف المحافظ</button>
           </form>
         </section>
       </> : isStoreOwnerAdmin && adminTab === "announcements" ? <>
        <h3>رسائل مباشرة</h3>
        <section className="page-card">
          {announcementMode === "choose" ? <div className="service-actions">
            <button type="button" onClick={() => setAnnouncementMode("all")}>رسالة إلى جميع المستخدمين</button>
            <button type="button" className="secondary" onClick={() => setAnnouncementMode("single")}>رسالة إلى مستخدم محدد</button>
          </div> : <>
            <button type="button" className="secondary small" onClick={() => { setAnnouncementMode("choose"); setAnnouncementMessage(""); setDirectMessageUserId(""); }}>رجوع</button>
            {announcementMode === "single" && <label>اختر حساب المستخدم<select value={directMessageUserId} onChange={e => setDirectMessageUserId(e.target.value)} required disabled={directMessageUsersLoading || busy}>
              <option value="">{directMessageUsersLoading ? "جارٍ تحميل الحسابات..." : "اختر المستخدم"}</option>
              {directMessageUsers.map(item => <option key={item.uid} value={item.uid}>{[item.accountNumber ? "#" + item.accountNumber : "", [item.customerName, item.surname].filter(Boolean).join(" ") || item.displayName || "مستخدم", item.email].filter(Boolean).join(" — ")}</option>)}
            </select></label>}
            {announcementMode === "single" && !directMessageUsersLoading && !directMessageUsers.length && <p className="muted">لا توجد حسابات مستخدمين متاحة.</p>}
            <form onSubmit={sendAnnouncement}>
              <label>نص الرسالة<textarea value={announcementMessage} onChange={e=>setAnnouncementMessage(e.target.value)} maxLength={1200} rows={4} required /></label>
              <button disabled={busy || (announcementMode === "single" && (!directMessageUserId || directMessageUsersLoading))}>{busy ? "جارٍ الإرسال..." : "إرسال"}</button>
            </form>
          </>}
        </section>
      </> : isStoreOwnerAdmin && adminTab === "orders" ? <>
        <h3>الطلبات</h3>
        <section className="manual-order-check-panel" aria-label="الفحص اليدوي لطلبات المورد">
          <div className="manual-order-check-copy">
            <strong>فحص حالة طلبات المورد</strong>
          </div>
          <button type="button" className="manual-order-check-button" onClick={manuallyCheckProcessingApiOrders} disabled={manualOrderCheckBusy || !orders.some(o=>o.status==="processing" && o.fulfillment==="api" && !["reject","rejected"].includes(String(o.supplierStatus||"")))}>
            {manualOrderCheckBusy ? "جارٍ الفحص..." : "فحص الطلبات الآن"}
          </button>
        </section>
        <section className="admin-orders-toolbar">
          <div className="admin-orders-dates"><label>من تاريخ<input type="date" value={orderDateFrom} onChange={e=>setOrderDateFrom(e.target.value)} /></label><label>إلى تاريخ<input type="date" value={orderDateTo} onChange={e=>setOrderDateTo(e.target.value)} /></label><button type="button" className="admin-orders-search-button" aria-label="بحث" onClick={()=>setOrderSearch(value=>value.trim())}>⌕</button></div>
          <label className="admin-orders-search">بحث<input type="search" value={orderSearch} onChange={e=>setOrderSearch(e.target.value)} placeholder="رقم الطلب أو العميل أو الخدمة أو البيان..." /></label>
        </section>
        <div className="admin-order-filter-row">{[["all","الكل"],["pending","انتظار"],["processing","قيد التنفيذ"],["completed","مقبول"],["rejected","مرفوض"]].map(([value,label])=><button type="button" key={value} className={orderStatusFilter===value?"active":""} onClick={()=>setOrderStatusFilter(value)}><span>{value==="all"?orders.length:orders.filter(o=>o.status===value).length}</span>{label}</button>)}</div>
        <div className="admin-order-filter-row admin-order-source-row">{[["all","الكل"],["manual","يدوي"],["api","API"]].map(([value,label])=><button type="button" key={value} className={orderSourceFilter===value?"active":""} onClick={()=>setOrderSourceFilter(value)}><span>{value==="all"?orders.length:orders.filter(o=>(o.fulfillment==="api"?"api":"manual")===value).length}</span>{label}</button>)}</div>
        <div className="admin-orders-total"><strong>إجمالي المعروض: {(["TRY","USD","SYP"] as const).filter(currency=>adminOrdersFiltered.some(o=>o.currency===currency)).map(currency=>money(adminOrdersFiltered.filter(o=>o.currency===currency).reduce((sum,o)=>sum+Number(o.amount||0),0),currency)).join(" · ") || "0"}</strong><button type="button" onClick={exportOrdersCsv} disabled={!adminOrdersFiltered.length}>تصدير Excel</button></div>
        <p className="muted admin-orders-count">عرض {adminOrdersFiltered.length} من أصل {orders.length} طلب · الأوقات بتوقيت إسطنبول</p>
        {adminOrdersFiltered.length ? adminOrdersFiltered.map(o => <article className="order-row admin-order-card" key={o.id}><div className="admin-order-main"><div className="admin-order-title"><b>رقم عملية الشحن {o.supplierOrderId || o.displayId || o.id}</b><span className={"admin-order-status status-"+o.status}>{statusName[o.status] ?? o.status}</span></div><p className="muted">{o.serviceName}</p>{o.supplierProductId && <p className="muted">معرّف المنتج لدى المورد: {o.supplierProductId}</p>}<p className="muted">التاريخ والوقت: <b>{orderDateTime(o.createdAt)}</b></p><p className="muted">العميل: {o.customerName || o.customerEmail || o.userId}</p><p className="muted">البريد: {o.customerEmail || "غير متوفر"}</p><p className="muted">البيان: {o.target}</p><p className="muted">الكمية: {o.quantity ?? 1} × {(o.executionChannel === YAAHLAN_PHONE_PROVIDER ? (o.unitPriceExact ? formatExactMoney(o.unitPriceExact,o.currency) : unitMoney(o.unitPrice ?? o.amount,o.currency)) : money(o.unitPrice ?? o.amount,o.currency))}</p>{Number(o.serviceFee ?? 0)>0&&<p className="muted">رسوم الخدمة: {money(Number(o.serviceFee),o.currency)}</p>}<p className="muted admin-order-amount">الإجمالي: {(o.executionChannel === YAAHLAN_PHONE_PROVIDER ? (o.amountExact ? formatExactMoney(o.amountExact,o.currency) : unitMoney(o.amount,o.currency)) : money(o.amount,o.currency))}</p>{o.serviceCurrency && o.serviceCurrency !== o.currency && <p className="muted">سعر الخدمة الأصلي: {money(Number(o.serviceAmount || 0),o.serviceCurrency)} · معامل التحويل: {Number(o.exchangeRate || 0).toLocaleString("ar-u-nu-latn",{maximumFractionDigits:6})}</p>}<p className="muted">نوع التنفيذ: {o.executionChannel === YAAHLAN_PHONE_PROVIDER ? "أتمتة الهاتف المباشرة" : o.fulfillment==="api"?"شراء مباشر عبر API":"يدوي"}</p>{o.executionChannel === YAAHLAN_PHONE_PROVIDER && <p className="muted">حالة الهاتف: {phoneExecutionStatusName[["completed", "rejected"].includes(o.status) ? o.status : o.phoneExecutionStatus || "queued"] || "قيد المتابعة"}{o.phoneExecutionDetail ? " · " + o.phoneExecutionDetail : ""}</p>}{o.fulfillment==="api" && o.supplierOrderId && <p className="muted">رقم عملية المورد: <b>{o.supplierOrderId}</b></p>}{o.fulfillment==="api" && <p className="muted">حالة المورد: {o.supplierStatus==="accept"?"اكتمل الشحن":o.supplierStatus==="reject"?"رفض":o.supplierStatus==="wait"?"انتظار":o.supplierStatus==="dispatching"?"جارٍ الإرسال":"قيد التحقق"}</p>}</div>{o.status === "processing" && o.executionChannel === YAAHLAN_PHONE_PROVIDER && o.phoneExecutionStatus === "executing" ? <span className="muted">الهاتف ينفذ التحويل حالياً؛ لا تغيّر الحالة أثناء التنفيذ.</span> : o.status === "processing" ? <select aria-label={"تغيير حالة الطلب "+(o.displayId||o.id)} value={o.status} onChange={e=>changeStatus(o,e.target.value)}><option value="processing">قيد التنفيذ</option>{o.executionChannel !== YAAHLAN_PHONE_PROVIDER && <option value="completed">مكتمل</option>}<option value="rejected">مرفوض</option></select> : <span className="muted" aria-label="حالة نهائية غير قابلة للتعديل">{statusName[o.status] ?? o.status} · نهائي</span>}</article>) : <p className="muted">لا توجد طلبات تطابق البحث والفلاتر المحددة.</p>}
      </> : isStoreOwnerAdmin && adminTab === "deposits" ? <>
        <h3>طلبات إيداع الرصيد</h3>
        {depositRequests.length ? depositRequests.map(r => <div className="order-row" key={r.id}><div><b>رقم الإيداع: {r.displayId || r.id}</b><p className="muted">{walletUsers.find(u => u.uid === r.userId)?.email || r.userId}</p><p className="muted">المبلغ: {money(r.amount,r.currency)} · الطريقة: {r.method}</p>{r.receiptImageDataUrl && <a className="deposit-receipt-link" href={r.receiptImageDataUrl} target="_blank" rel="noreferrer"><img className="deposit-receipt-thumbnail" src={r.receiptImageDataUrl} alt="Transfer receipt" />{String.fromCharCode(0x0639,0x0631,0x0636,0x0020,0x0635,0x0648,0x0631,0x0629,0x0020,0x0627,0x0644,0x0625,0x0634,0x0639,0x0627,0x0631)}</a>}<p className="muted">المرجع: {r.reference || "لم يضف مرجعاً"} · الحالة: {r.status === "pending" ? "قيد المراجعة" : r.status === "approved" ? "مقبول" : "مرفوض"}</p></div>{r.status === "pending" && <div className="service-actions"><button className="small" disabled={busy} onClick={() => reviewDeposit(r,"approved")}>اعتماد وإضافة الرصيد</button><button className="secondary small danger-button" disabled={busy} onClick={() => reviewDeposit(r,"rejected")}>رفض</button></div>}</div>) : <p className="muted">لا توجد طلبات إيداع.</p>}
      </> : isStoreOwnerAdmin && adminTab === "users" ? <>
        <h3>إدارة المستخدمين</h3>
        <p className="muted">عرض حسابات المسجلين في المنصة والانتقال مباشرة إلى إدارة محفظة كل مستخدم.</p>
        <label>بحث بالبريد الإلكتروني أو الاسم أو رقم الحساب<input value={userSearch} onChange={e => setUserSearch(e.target.value)} placeholder="اكتب للبحث..." /></label>
        {isStoreOwnerAdmin && <div className="service-actions admin-account-tools">
          <button type="button" className="secondary small" onClick={() => void refreshCustomerWalletTotals()} disabled={walletTotalsBusy}>{walletTotalsBusy ? "جارٍ حساب الأرصدة..." : "عرض إجمالي الأرصدة المتاحة"}</button>
          <button type="button" className="danger small" onClick={() => void deleteSelectedAccounts()} disabled={deleteAccountsBusy || selectedDeleteUserIds.length === 0}>{deleteAccountsBusy ? "جارٍ حذف الحسابات..." : "حذف الحسابات (" + selectedDeleteUserIds.length + ")"}</button>
          <button type="button" className="secondary small" onClick={() => setSelectedDeleteUserIds(previous => Array.from(new Set([...previous, ...filteredAdminUsers.filter(item => item.uid !== STORE_OWNER_ADMIN_UID).map(item => item.uid)])))} disabled={deleteAccountsBusy || !filteredAdminUsers.some(item => item.uid !== STORE_OWNER_ADMIN_UID)}>تحديد الحسابات المعروضة</button>
          <button type="button" className="secondary small" onClick={() => setSelectedDeleteUserIds([])} disabled={deleteAccountsBusy || selectedDeleteUserIds.length === 0}>إلغاء التحديد</button>
        </div>}
        {walletTotals && isStoreOwnerAdmin && <section className="page-card wallet-card">
          <div className="wallet-heading"><div><span className="eyebrow">إجمالي الأرصدة المتاحة الحالية</span><h3>أرصدة جميع الحسابات النشطة</h3></div><span className="status">{walletTotals.walletCount} محفظة</span></div>
          <div className="wallet-balances">{(["TRY", "USD", "SYP"] as const).map(currency => <div className="wallet-balance" key={currency}><small>المتاح · {currency}</small><strong>{unitMoney(walletTotals[currency], currency)}</strong></div>)}</div>
          <p className="muted">المتاح = الرصيد الحالي ناقص المحجوز. لا تدخل الأرصدة المؤرشفة أو الديون أو حدود الائتمان أو مبالغ الإيداعات التاريخية في الحساب. تُعرض كل عملة مستقلة.</p>
        </section>}
        <p className="muted">الحسابات المحمّلة: {walletUsers.length}{walletUsersHasMore ? " · توجد حسابات أخرى يمكن تحميلها" : " · تم تحميل القائمة كاملة"}.</p>
        
        {selectedPricingUser && <section className="panel user-pricing-panel"><div className="section-heading"><h3>تحديد نسب الربح للمستخدم</h3><button type="button" className="secondary small" onClick={() => setSelectedPricingUser("")}>إغلاق</button></div>
          <label>المستخدم<select value={selectedPricingUser} onChange={e => { const nextUser = walletUsers.find(x => x.uid === e.target.value); setSelectedPricingUser(e.target.value); setPricingGeneralPercent(nextUser?.customMarkupPercent !== undefined ? String(nextUser.customMarkupPercent) : ""); setPricingAppPercent(""); }}><option value="">اختر مستخدماً</option>{walletUsers.map(u => <option key={u.uid} value={u.uid}>{u.email || u.uid}</option>)}</select></label>
          <div className="service-actions pricing-mode-actions"><button type="button" className={pricingMode === "general" ? "" : "secondary"} aria-pressed={pricingMode === "general"} onClick={() => setPricingMode("general")}>نسبة ربح عامة %</button><button type="button" className={pricingMode === "app" ? "" : "secondary"} aria-pressed={pricingMode === "app"} onClick={() => setPricingMode("app")}>نسبة ربح لكل تطبيق %</button></div>
          {pricingMode === "general" ? <form onSubmit={saveUserGeneralMarkup}><p className="muted">تُضاف هذه النسبة إلى السعر الأساسي لجميع تطبيقات وخدمات المستخدم، ما لم تحدد نسبة خاصة لتطبيق معين.</p><label>نسبة الربح العامة %<input type="number" min="0" max="1000" step="0.000000000001" value={pricingGeneralPercent} onChange={e => setPricingGeneralPercent(e.target.value)} placeholder="مثال: 20" required /></label><p className="muted">النسبة المحفوظة حالياً: {walletUsers.find(u => u.uid === selectedPricingUser)?.customMarkupPercent !== undefined ? Number(walletUsers.find(u => u.uid === selectedPricingUser)?.customMarkupPercent) + "%" : "لم يتم تحديد نسبة عامة"}</p><button disabled={busy}>حفظ النسبة العامة</button></form> : <form onSubmit={saveUserAppMarkup}><p className="muted">حدد التطبيق ثم نسبة الربح. تُطبّق على جميع خدمات هذا التطبيق، وتكون لها الأولوية على النسبة العامة.</p><label>التطبيق<select value={pricingAppName} onChange={e => { setPricingAppName(e.target.value); const group = customerSearchAppGroups.find(item => item.appName === e.target.value); const u = walletUsers.find(item => item.uid === selectedPricingUser); const values = group?.services.map(service => u?.customServiceMarkupPercents?.[service.id]).filter(value => value !== undefined) ?? []; setPricingAppPercent(values.length && values.every(value => value === values[0]) ? String(values[0]) : ""); }} required><option value="">اختر التطبيق</option>{customerSearchAppGroups.map(group => <option key={group.appName} value={group.appName}>{group.appName} ({group.services.length} خدمة)</option>)}</select></label><label>نسبة ربح التطبيق %<input type="number" min="0" max="1000" step="0.000000000001" value={pricingAppPercent} onChange={e => setPricingAppPercent(e.target.value)} placeholder="مثال: 30" required /></label><div className="service-actions"><button disabled={busy || !pricingAppName}>حفظ نسبة التطبيق</button><button type="button" className="secondary" disabled={busy || !pricingAppName} onClick={resetUserAppMarkup}>إلغاء نسبة التطبيق</button></div></form>}
        </section>}
        {filteredAdminUsers.length ? filteredAdminUsers.map(u => <div className="order-row" key={u.uid}><div><b>{u.displayName || [u.customerName, u.surname].filter(Boolean).join(" ") || "مستخدم بدون اسم"}</b><p className="muted">{u.email || "بدون بريد إلكتروني"}</p><p className="muted">رقم الحساب: {u.accountNumber || "قيد الإنشاء"}</p><span className="status">{String(u.role).toLowerCase() === "admin" ? "مدير" : "مستخدم"}</span></div><div className="service-actions">{isStoreOwnerAdmin && <label className="admin-account-delete-select"><input type="checkbox" checked={selectedDeleteUserIds.includes(u.uid)} disabled={u.uid === STORE_OWNER_ADMIN_UID || deleteAccountsBusy} onChange={e => setSelectedDeleteUserIds(previous => e.target.checked ? Array.from(new Set([...previous, u.uid])) : previous.filter(uid => uid !== u.uid))} />{u.uid === STORE_OWNER_ADMIN_UID ? "حساب المالك محمي" : "تحديد للحذف"}</label>}<button type="button" className="secondary small" onClick={() => { setWalletTarget(u.uid); setAdminTab("wallets"); }}>إدارة المحفظة</button><button type="button" className="secondary small" aria-expanded={selectedPricingUser === u.uid} onClick={() => { setSelectedPricingUser(u.uid); setPricingMode("general"); setPricingGeneralPercent(u.customMarkupPercent !== undefined ? String(u.customMarkupPercent) : ""); setPricingAppName(customerSearchAppGroups[0]?.appName || ""); setPricingAppPercent(""); }}>تحديد نسب الربح</button></div></div>) : <p className="muted">لا يوجد مستخدمون مطابقون لبحثك.</p>}
        {walletUsersHasMore && <button type="button" className="secondary small" onClick={() => void loadMoreAdminUsers()} disabled={adminUsersLoadingMore}>{adminUsersLoadingMore ? "جارٍ تحميل الحسابات..." : "تحميل 100 حساب إضافي"}</button>}      </> : isStoreOwnerAdmin && adminTab === "wallets" ? <>
        <h3>إدارة المحافظ</h3><p className="muted">اختر المستخدم لتحديد نوع محفظته (مسبقة أو آجلة)، وتعيين الحد الائتماني أو إضافة رصيد مباشر.</p>
        <form onSubmit={saveWalletSettings}>
          <label>اختر المستخدم<select value={walletTarget} onChange={e => setWalletTarget(e.target.value)} required><option value="">اختر حساباً</option><option value={user?.uid || ""}>محفظة حساب الإدارة الحالية</option>{walletUsers.filter(u => u.uid !== user?.uid).map(u => <option key={u.uid} value={u.uid}>{u.email || u.uid}</option>)}</select></label>
          <label>نوع المحفظة<select value={walletTypeEdit} onChange={e => setWalletTypeEdit(e.target.value as "prepaid" | "postpaid")}><option value="prepaid">مسبقة الدفع</option><option value="postpaid">آجلة الدفع</option></select></label>
          {walletTypeEdit === "postpaid" && <><label>الحد الائتماني<input type="number" min="0" step="0.01" value={walletCreditLimit} onChange={e => setWalletCreditLimit(e.target.value)} /></label><label>عملة الحد الائتماني<select value={walletCreditCurrency} onChange={e => setWalletCreditCurrency(e.target.value)}><option>TRY</option><option>USD</option><option>SYP</option></select></label></>}
          <button disabled={busy || !walletTarget}>حفظ إعدادات المحفظة</button>
        </form>
        <p className="notice">تغيير نوع المحفظة لا يضيف أموالاً. المحفظة المسبقة تعتمد على الرصيد المتاح، والآجلة تسمح بالشراء ضمن الحد الائتماني. عند إضافة رصيد لمحفظة آجلة يُسدد الدين أولاً.</p>
        <h3>إضافة رصيد للمستخدم</h3>
        <form onSubmit={addWalletBalance}>
          <div className="two"><label>المبلغ<input type="number" min="0.01" max="100000000" step="0.01" value={walletAddAmount} onChange={e => setWalletAddAmount(e.target.value)} required /></label><label>العملة<select value={walletAddCurrency} onChange={e => setWalletAddCurrency(e.target.value)}><option>TRY</option><option>USD</option><option>SYP</option></select></label></div>
          <button disabled={busy || !walletTarget}>إضافة الرصيد إلى المحفظة</button>
        </form>
        {walletTarget && <section className="page-card wallet-card admin-wallet-ledger">
          <div className="wallet-heading"><div><span className="eyebrow">{walletTarget === user?.uid ? "محفظة الإدارة" : "محفظة العميل المحدد"}</span><h3>ملخص المحفظة</h3></div><span className="status">{adminWalletData.walletType === "postpaid" ? "آجلة الدفع" : "مسبقة الدفع"}</span></div>
          <div className="wallet-balances">{["TRY","USD","SYP"].map(c => <div className="wallet-balance" key={c}><small>الرصيد · {c}</small><strong>{unitMoney(Number(adminWalletData.balances?.[c] || 0),c)}</strong><small>محجوز: {unitMoney(Number(adminWalletData.reservedBalances?.[c] || 0),c)}</small><small>مدين: {unitMoney(Number(adminWalletData.debts?.[c] || 0),c)}</small></div>)}</div>
          {adminWalletData.walletType === "postpaid" && <p className="muted">الحد الائتماني: {unitMoney(Number(adminWalletData.creditLimit || 0),adminWalletData.creditLimitCurrency || "TRY")} · عملة الحد: {adminWalletData.creditLimitCurrency || "TRY"}</p>}
          <h3>ملخص الحركات · آخر 50 حركة</h3><div className="wallet-balances wallet-ledger-summary">{["TRY","USD","SYP"].map(c => <div className="wallet-balance" key={c}><small>مشتريات · {c}</small><strong>{unitMoney(adminWalletTransactions.filter(t => t.type === "purchase" && t.currency === c).reduce((n,t) => n + Math.abs(Number(t.amount || 0)),0),c)}</strong><small>وارد: {unitMoney(adminWalletTransactions.filter(t => t.currency === c && t.amount > 0).reduce((n,t) => n + Number(t.amount || 0),0),c)}</small><small>صادر: {unitMoney(adminWalletTransactions.filter(t => t.currency === c && t.amount < 0).reduce((n,t) => n + Math.abs(Number(t.amount || 0)),0),c)}</small><small>مدين: {unitMoney(Number(adminWalletData.debts?.[c] || 0),c)}</small></div>)}</div><h3>سجل عمليات المحفظة</h3>{adminWalletTransactions.length ? adminWalletTransactions.map(t => <div className="wallet-history wallet-ledger-row" key={t.id}><div><b>{walletTransactionTitle(t)}</b><small>{walletDateTime(t.createdAt)}</small>{(t.balanceBefore !== undefined || t.balanceAfter !== undefined) && <small><s>{t.balanceBefore !== undefined ? unitMoney(t.balanceBefore,t.currency) : "—"}</s> → {t.balanceAfter !== undefined ? unitMoney(t.balanceAfter,t.currency) : "—"}</small>}{t.description && <small>{t.description}</small>}</div><strong className={t.amount < 0 ? "wallet-amount-out" : "wallet-amount-in"}>{walletSignedAmount(t)}</strong></div>) : <p className="muted">لا توجد حركات مسجلة لهذا الحساب.</p>}{adminWalletTransactionsHasMore && <button type="button" className="secondary small" onClick={() => void loadMoreAdminWalletTransactions()}>تحميل 50 حركة إضافية</button>}
        </section>}
      </> : <>
        {customerPage === "about" && <section className="page-card about-page"><span className="eyebrow">İbnalarabstore</span><h3>من نحن</h3><p>ابن العرب ستور منصة إلكترونية للشحن والخدمات الرقمية، تهدف إلى تسهيل وصول العملاء إلى الخدمات والمنتجات الرقمية من خلال حساب واحد.</p><p>توفر المنصة كتالوجاً للخدمات، ومحفظة متعددة العملات، وإمكانية إرسال طلبات الإيداع ومتابعة طلبات الشحن من داخل الحساب.</p><p>تُراجع طلبات الإيداع من الإدارة قبل إضافة الرصيد، وتظهر حالة الطلبات وسجل العمليات ضمن حساب العميل.</p><p className="muted">للاستفسارات أو المساعدة، يمكن التواصل مع الإدارة مباشرة عبر زر واتساب الموجود في القائمة الجانبية.</p><a className="side-menu-item side-menu-link whatsapp-menu-link" href="https://wa.me/905366303897" target="_blank" rel="noreferrer">تواصل مع الإدارة عبر واتساب</a><button type="button" className="secondary" onClick={() => {setCustomerPage("home");setMenuOpen(false);}}>العودة إلى الرئيسية</button></section>}
        {customerPage === "home" && <>
          {!activeCategory ? <>
            <div className="storefront-intro"><span className="store-badge">I</span><div><b>İbnalarabstore</b><p>اختر القسم المناسب لطلب خدمتك</p></div></div>
            <div className="category-grid">{visibleStoreCategories.map(category => <button type="button" className="category-card storefront-category-card" key={category} onClick={() => { setActiveCategory(category); setSelected(""); setQuantity("1"); }}>
              <span className="category-image"><CategoryArtwork name={category} displayName={categoryLabel(category)}  /></span><strong>{categoryLabel(category)}</strong>
            </button>)}</div>
          </> : <>
            <div className="category-page-head"><button type="button" className="secondary small" onClick={() => { setActiveCategory(""); setSelectedSearchApp(""); setSelected(""); }}>← العودة إلى الأقسام</button><h3>{selectedSearchApp || categoryLabel(activeCategory)}</h3><p className="muted">{selectedSearchApp ? "خدمات الشحن الخاصة بهذا التطبيق فقط" : "الخدمات المتاحة ضمن هذا القسم فقط"}</p></div>
            <div className="service-catalog-grid">
              {activeStorefrontServices.map(s => <div className="service-catalog-card-shell" key={s.id}><button type="button" className={`service-catalog-card ${selected===s.id ? "selected" : ""} ${!s.enabled ? "unavailable" : ""}`} key={s.id} disabled={!s.enabled || (s.provider === "alayhamcell" && s.supplierPriceReady !== true)} onClick={() => { if (!s.enabled || (s.provider === "alayhamcell" && s.supplierPriceReady !== true)) return; setSelected(s.id); setQuantity(isQuantityPricedService(s) ? String(s.minQuantity ?? 1000) : Array.isArray(s.supplierQtyValues) && s.supplierQtyValues.length ? String(s.supplierQtyValues[0]) : String(Number(s.supplierQtyValues?.min ?? 1))); setBillingAmount(""); setTarget(""); setSupplierParamValues({}); setError(""); setNotice(""); setOrderModalOpen(true); }}>
                <ServiceArtwork name={s.name} imageUrl={s.imageUrl} category={s.category} serviceId={s.supplierProductId || s.id} />
                <span className="service-catalog-name">{s.name.replace(/ — شحن .+$/,"")}</span>
                {selected===s.id && <span className="service-catalog-state">تم الاختيار</span>}
                {!s.enabled && <span className="service-catalog-state">{s.pricePending ? "تحديث السعر جارٍ" : "غير متاح حالياً"}</span>}
              </button></div>)}
            </div>
            {activeStorefrontServices.length === 0 && <section className="page-card"><p className="muted">لا توجد منتجات معروضة في هذا القسم حالياً.</p></section>}
            {orderModalOpen && chosen && <div className="order-modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) { setOrderModalOpen(false); setSelected(""); } }}>
              <section className="order-modal" role="dialog" aria-modal="true" aria-labelledby="order-modal-title">
                <div className="order-modal-head"><span className="order-price-badge">{chosen.allowCustomAmount ? "حسب المبلغ" : chosen.pricingMode === "quantity_tiers" ? "سعر حسب كمية الماسات" : chosen.pricingMode === "fixed_quantity_rate" ? "10,000 ماسة = " + money(chosen.price,chosen.currency) : money(chosen.price,chosen.currency)}</span><div className="order-modal-service"><button type="button" className={`order-heart order-favorite-toggle ${favoriteServiceIds.includes(chosen.id) ? "is-favorite" : ""}`} aria-label={favoriteServiceIds.includes(chosen.id) ? "\u0625\u0632\u0627\u0644\u0629 \u0645\u0646 \u0627\u0644\u0645\u0641\u0636\u0644\u0629" : "\u0625\u0636\u0627\u0641\u0629 \u0625\u0644\u0649 \u0627\u0644\u0645\u0641\u0636\u0644\u0629"} aria-pressed={favoriteServiceIds.includes(chosen.id)} onClick={() => void toggleFavorite(chosen.id)}>{favoriteServiceIds.includes(chosen.id) ? "\u2665" : "\u2661"}</button><b id="order-modal-title">{chosen.name}</b></div></div>
                <form onSubmit={createOrder} className="order-modal-form">
                  <div className="order-modal-summary">
                    <label><span>الإجمالي</span><strong>{chosen.pricingMode === "quantity_tiers"
                      ? formatExactMoney(getOrderPreviewPricing(chosen, quantity, billingAmount)?.totalExact ?? "0", chosen.currency)
                      : (chosen.pricingMode === "fixed_quantity_rate" ? unitMoney : money)(getOrderPreviewTotal(chosen, quantity, billingAmount),chosen.currency)}</strong></label>
                    {chosen.allowCustomAmount ? <label><span>المبلغ</span><input className="modal-number" type="number" inputMode="decimal" min={chosen.minimumOrderAmount??500} max="100000000" step="0.01" value={billingAmount} onChange={e=>{setBillingAmount(e.target.value);setError("");}} aria-invalid={Boolean(customAmountValidationError)} required /></label> : Array.isArray(chosen.supplierQtyValues) && chosen.supplierQtyValues.length > 0 ? <label><span>الكمية</span><select className="modal-number" value={quantity} onChange={e=>{setQuantity(e.target.value);setError("");}} aria-invalid={Boolean(quantityValidationError)} required>{chosen.supplierQtyValues.map((value: any) => <option key={String(value)} value={String(value)}>{String(value)}</option>)}</select></label> : <label><span>الكمية</span><input className="modal-number" type="number" inputMode="numeric" min={isQuantityPricedService(chosen) ? Number(chosen.minQuantity ?? 1000) : chosen.supplierQtyValues && typeof chosen.supplierQtyValues === "object" ? Number(chosen.supplierQtyValues.min ?? 1) : 1} max={isQuantityPricedService(chosen) ? Number(chosen.maxQuantity ?? 10000000) : chosen.supplierQtyValues && typeof chosen.supplierQtyValues === "object" ? Number(chosen.supplierQtyValues.max ?? chosen.supplierQtyValues.min ?? 1) : 1} step="1" value={quantity} onChange={e=>{setQuantity(e.target.value);setError("");}} aria-invalid={Boolean(quantityValidationError)} required /></label>}
                  </div>
                  {!chosen.allowCustomAmount && <p className="order-modal-hint">{chosen.pricingMode === "quantity_tiers"
                    ? (getOrderPreviewPricing(chosen, quantity, billingAmount)?.unitPriceExact ? "سعر الماسة في الشريحة الحالية: " + formatExactMoney(getOrderPreviewPricing(chosen, quantity, billingAmount)!.unitPriceExact, chosen.currency) : "أدخل كمية صحيحة لعرض سعر الشريحة")
                    : chosen.pricingMode === "fixed_quantity_rate"
                      ? "سعر 10,000 ماسة: " + money(chosen.price,chosen.currency) + " · سعر الماسة: " + unitMoney(chosen.price/(chosen.packageQuantity??1),chosen.currency)
                      : "سعر الوحدة: " + unitMoney(chosen.price/(chosen.packageQuantity??1),chosen.currency) + " · رسوم الخدمة: " + money(Number(chosen.serviceFee??0),chosen.currency)}</p>}{chosen.currency === "TRY" && exchangeRates && Number(exchangeRates.usdToTry) > 0 && <p className="order-modal-hint">القيمة التقريبية بالدولار: {money((getOrderPreviewTotal(chosen, quantity, billingAmount))/exchangeRates.usdToTry,"USD")} · إذا لم يكفِ رصيد الليرة وكان رصيد الدولار متاحاً، سيُخصم المبلغ المحوّل بالدولار وفق سعر الصرف المحفوظ.</p>}
                  <div className="service-terms-inline"><p><b>وقت التنفيذ المتوقع:</b> {chosen.estimatedTime || "غير محدد بعد؛ اسأل الإدارة قبل تأكيد الطلب."}</p><p><b>سياسة الاسترداد:</b> {chosen.refundPolicy || "تُراجع الحالة وفق شروط الاستخدام وطبيعة الخدمة. تواصل مع الإدارة قبل الطلب."}</p></div>
                  {Array.isArray(chosen.supplierParams) && chosen.supplierParams.length > 0 ? chosen.supplierParams.map((param: string) => <label className="order-target-field" key={param}>{param}<input value={supplierParamValues[param] || ""} onChange={e=>setSupplierParamValues(current=>({ ...current, [param]: e.target.value }))} placeholder="" required /></label>) : <label className="order-target-field"><input value={target} onChange={e=>setTarget(e.target.value)} placeholder={chosen.provider === YAAHLAN_PHONE_PROVIDER ? "أدخل User ID في ياأهلان" : chosen.allowCustomAmount?"أدخل رقم الهاتف أو رقم الاشتراك / الفاتورة":chosen.provider === "alayhamcell"?"بيانات إضافية (إن لزمت)":"يرجى إدخال معرّف الـ ID المستخدم"} required={chosen.provider !== "alayhamcell"} /></label>}
                  {quantityValidationError && <p className="error" role="alert" aria-live="polite">{quantityValidationError}</p>}
                  {customAmountValidationError && <p className="error" role="alert" aria-live="polite">{customAmountValidationError}</p>}
                  {error && <p className="error" role="alert">{error}</p>}
                  <div className="order-modal-actions"><button type="button" className="order-cancel" disabled={busy} onClick={()=>{setOrderModalOpen(false);setSelected("");setError("");}}>إلغاء</button><button type="submit" className="order-buy" disabled={busy || checkoutInputInvalid || (chosen.provider === "alayhamcell" && chosen.supplierPriceReady !== true)}>{busy?"جارٍ الإرسال...":chosen.provider === "alayhamcell" || chosen.provider === YAAHLAN_PHONE_PROVIDER ? "شحن مباشر" : "إرسال الطلب"}</button></div>
                  <div className="order-modal-foot"><span className="order-auto-dot">●</span><b>{chosen.provider === "alayhamcell" ? "شراء مباشر آمن عبر المورد" : chosen.provider === YAAHLAN_PHONE_PROVIDER ? "تنفيذ تلقائي عبر الهاتف المتصل" : "طلب يدوي: تراجعه الإدارة قبل التنفيذ"}</b></div>
                </form>
              </section>
            </div>}
          </>}
        </>}
        {customerPage === "favorites" && <section className="page-card"><h3>خدماتي المفضلة</h3><p className="muted">الخدمات التي حفظتها للوصول السريع إليها.</p>{services.filter(service => isCustomerCatalogServiceVisible(service) && favoriteServiceIds.includes(service.id)).map(service => <div className="order-row" key={service.id}><div><b>{service.name}</b><p className="muted">{categoryLabel(getMainServiceCategory(service))} · {service.provider === "alayhamcell" && service.supplierPriceReady !== true ? "السعر قيد التحقق" : service.pricingMode === "quantity_tiers" ? "سعر متدرج حسب الكمية" : money(getEffectiveUserServicePrice(service),service.currency)}</p></div><div className="service-actions"><button type="button" className="secondary small" disabled={service.provider === "alayhamcell" && service.supplierPriceReady !== true} onClick={() => {if (service.provider === "alayhamcell" && service.supplierPriceReady !== true) return;setCustomerPage("home");setActiveCategory(getMainServiceCategory(service));setSelected(service.id);setQuantity(isQuantityPricedService(service) ? String(service.minQuantity ?? 1000) : Array.isArray(service.supplierQtyValues) && service.supplierQtyValues.length ? String(service.supplierQtyValues[0]) : String(Number(service.supplierQtyValues?.min ?? 1)));setBillingAmount("");setTarget("");setSupplierParamValues({});setError("");setNotice("");setOrderModalOpen(true);}}>فتح الخدمة</button><button type="button" className="secondary small" onClick={() => void toggleFavorite(service.id)}>إزالة ♥</button></div></div>)}{favoriteServiceIds.length === 0 && <p className="muted">لم تضف خدمات إلى المفضلة بعد. اضغط على القلب بجانب أي خدمة لحفظها.</p>}</section>}
        {customerPage === "orders" && <section className="page-card"><h3>طلباتي</h3>{orders.length ? <><div className="customer-order-history-list">{orders.slice((customerOrdersPage - 1) * 10, customerOrdersPage * 10).map((o, index) => <div className="order-row" key={o.id}><div><b className="customer-order-number">الطلب رقم {(customerOrdersPage - 1) * 10 + index + 1}</b><b>{o.serviceName}</b><p className="muted">رقم عملية الشحن: <b>{o.supplierOrderId || o.displayId || o.id}</b></p>{o.supplierOrderId && <p className="muted">رقم الطلب الداخلي: {o.displayId || o.id}</p>}<p className="muted">تاريخ ووقت الطلب: <b>{orderDateTime(o.createdAt)}</b></p><p className="muted">{o.target}</p>{o.executionChannel === YAAHLAN_PHONE_PROVIDER && o.status === "rejected" && <p className="muted">{o.phoneCustomerReply || "تعذر الشحن، تحقق من الآيدي الصحيح."}</p>}{o.executionChannel === YAAHLAN_PHONE_PROVIDER && !["completed", "rejected"].includes(o.status) && <p className="muted">حالة أتمتة الهاتف: {phoneExecutionStatusName[o.phoneExecutionStatus || "queued"] || "قيد المتابعة"}{o.phoneExecutionDetail ? " · " + o.phoneExecutionDetail : ""}</p>}{o.executionChannel === YAAHLAN_PHONE_PROVIDER && o.status === "completed" && o.phoneProofAvailable === true && user && <PhoneOrderProof orderId={o.id} user={user} />}<p className="muted">الكمية: {o.quantity ?? 1} × {(o.executionChannel === YAAHLAN_PHONE_PROVIDER ? (o.unitPriceExact ? formatExactMoney(o.unitPriceExact,o.currency) : unitMoney(o.unitPrice ?? o.amount,o.currency)) : money(o.unitPrice ?? o.amount,o.currency))}</p>{Number(o.serviceFee ?? 0) > 0 && <p className="muted">رسوم الخدمة: {money(Number(o.serviceFee),o.currency)}</p>}<p className="muted">الإجمالي: {(o.executionChannel === YAAHLAN_PHONE_PROVIDER ? (o.amountExact ? formatExactMoney(o.amountExact,o.currency) : unitMoney(o.amount,o.currency)) : money(o.amount,o.currency))}</p>{o.serviceCurrency && o.serviceCurrency !== o.currency && <p className="muted">سعر الخدمة الأصلي: {money(Number(o.serviceAmount || 0),o.serviceCurrency)} · سعر الصرف وقت الطلب: {Number(o.exchangeRate || 0).toLocaleString("ar-u-nu-latn",{maximumFractionDigits:6})}</p>}{o.fulfillment === "api" && o.supplierOrderId && <p className="muted">رقم عملية المورد: <b>{o.supplierOrderId}</b></p>}{o.fulfillment === "api" && o.supplierManualDecision && <p className="muted">القرار النهائي: حُسم يدوياً من الإدارة ({o.supplierManualDecision === "completed" ? "نجاح" : "فشل"})</p>}{o.fulfillment === "api" && <p className="muted">حالة المورد: {o.supplierStatus === "accept" ? "تم الشحن والإكمال تلقائياً" : o.supplierStatus === "reject" ? "رفض المورد الطلب وتم تحرير الحجز" : o.supplierStatus === "wait" ? "بانتظار نتيجة المورد" : "جارٍ التحقق من حالة المورد"}</p>}{o.fulfillment === "api" && Array.isArray(o.supplierReply) && o.supplierReply.length > 0 && <p className="muted"><b>رد المورد:</b> {o.supplierReply.join(" | ")}</p>}{o.fulfillment === "api" && o.status === "rejected" && o.supplierStatusDetail && <p className="muted">سبب الرفض: {o.supplierStatusDetail}</p>}{o.estimatedTime && <p className="muted">وقت التنفيذ المتوقع عند الطلب: {o.estimatedTime}</p>}{o.refundPolicy && <p className="muted">سياسة الاسترداد: {o.refundPolicy}</p>}{o.fulfillment === "api" && !["completed","rejected"].includes(o.status) && <button type="button" className="secondary small" disabled={orderCheckBusyId === o.id} onClick={() => void checkSupplierOrderStatus(o)}>{orderCheckBusyId === o.id ? "جارٍ فحص حالة المورد..." : "فحص حالة المورد الآن"}</button>}</div><span className="status">{statusName[o.status] ?? o.status}</span></div>)}</div>{Math.ceil(orders.length / 10) > 1 && <nav className="customer-order-pagination" aria-label="صفحات سجل الطلبات">{Array.from({ length: Math.ceil(orders.length / 10) }, (_, index) => index + 1).map(page => <button type="button" key={page} className={customerOrdersPage === page ? "active" : "secondary"} aria-current={customerOrdersPage === page ? "page" : undefined} onClick={() => setCustomerOrdersPage(page)}>{page}</button>)}</nav>}</> : <p className="muted">لا توجد طلبات بعد.</p>}</section>}{customerPage === "wallet" && <section className="wallet-card page-card">
          <div className="wallet-heading"><div><span className="eyebrow">محفظتي</span><h3>رصيدك الحالي</h3></div><span className="status">{walletData.walletType === "postpaid" ? "آجلة الدفع" : "مسبقة الدفع"}</span></div>
          <div className="wallet-balances">{["TRY","USD","SYP"].map(c => {
            const balance = Number(walletData.balances?.[c] || 0);
            const reserved = Number(walletData.reservedBalances?.[c] || 0);
            return <div className="wallet-balance" key={c}><small>{c}</small><strong>{unitMoney(balance,c)}</strong><small>محجوز: {unitMoney(reserved,c)}</small><small>متاح: {unitMoney(Math.max(0,balance-reserved),c)}</small></div>;
          })}</div>
          {walletData.walletType === "postpaid" && <p className="muted">الحد الائتماني: {unitMoney(Number(walletData.creditLimit || 0), walletData.creditLimitCurrency || "TRY")} · المستحق: {unitMoney(Number(walletData.debts?.[walletData.creditLimitCurrency || "TRY"] || 0), walletData.creditLimitCurrency || "TRY")}</p>}
          <h3>ملخص الحركات · آخر 50 حركة</h3>
          <div className="wallet-balances wallet-ledger-summary">
            {["TRY","USD","SYP"].map(c => <div className="wallet-balance" key={c}><small>إجمالي المشتريات · {c}</small><strong>{unitMoney(walletTransactions.filter(t => t.type === "purchase" && t.currency === c).reduce((n,t) => n + Math.abs(Number(t.amount || 0)),0),c)}</strong><small>الوارد: {unitMoney(walletTransactions.filter(t => t.currency === c && t.amount > 0).reduce((n,t) => n + Number(t.amount || 0),0),c)}</small><small>الصادر: {unitMoney(walletTransactions.filter(t => t.currency === c && t.amount < 0).reduce((n,t) => n + Math.abs(Number(t.amount || 0)),0),c)}</small><small>مدين: {unitMoney(Number(walletData.debts?.[c] || 0),c)}</small></div>)}
          </div>
          <h3>سجل عمليات المحفظة</h3>{walletTransactions.length ? walletTransactions.slice((customerWalletTransactionsPage - 1) * 10, customerWalletTransactionsPage * 10).map((t, index) => <div className="wallet-history wallet-ledger-row" key={t.id}><div><b className="wallet-transaction-number">{"\u0627\u0644\u0639\u0645\u0644\u064a\u0629 \u0631\u0642\u0645 " + ((customerWalletTransactionsPage - 1) * 10 + index + 1)}</b><b>{walletTransactionTitle(t)}</b><small>{walletDateTime(t.createdAt)}</small>{(t.balanceBefore !== undefined || t.balanceAfter !== undefined) && <small><s>{t.balanceBefore !== undefined ? unitMoney(t.balanceBefore,t.currency) : "—"}</s> → {t.balanceAfter !== undefined ? unitMoney(t.balanceAfter,t.currency) : "—"}</small>}{t.description && <small>{t.description}</small>}</div><strong className={t.amount < 0 ? "wallet-amount-out" : "wallet-amount-in"}>{walletSignedAmount(t)}</strong></div>) : <p className="muted">لا توجد حركات مالية بعد.</p>}{walletTransactions.length > 10 && <nav className="customer-order-pagination wallet-transaction-pagination" aria-label="Wallet transaction pages">{Array.from({ length: Math.ceil(walletTransactions.length / 10) }, (_, index) => index + 1).map(page => <button type="button" key={page} className={customerWalletTransactionsPage === page ? "active" : "secondary"} aria-current={customerWalletTransactionsPage === page ? "page" : undefined} onClick={() => setCustomerWalletTransactionsPage(page)}>{page}</button>)}</nav>}{walletTransactionsHasMore && <button type="button" className="secondary small" onClick={() => void loadMoreWalletTransactions()}>تحميل 50 حركة إضافية</button>}<p className="muted wallet-ledger-footnote">الإجماليات محسوبة من الحركات المحمّلة حتى الآن.</p>
        </section>}
        {customerPage === "deposit" && <section className="page-card"><h3>إضافة رصيد</h3><p className="muted">أرسل طلب الإيداع وسيتم مراجعته من الإدارة قبل إضافة الرصيد.</p>
          {depositRequests.some(r => r.status === "pending") ? <div className="notice"><strong>لديك طلب إيداع قيد المراجعة.</strong><p>لا يمكنك إرسال طلب جديد قبل أن تقبل الإدارة طلبك الحالي أو ترفضه. تابع حالة طلبك أدناه.</p></div> : <form onSubmit={submitDepositRequest}>
            <div className="two"><label>المبلغ<input type="number" min="0.01" step="0.01" value={depositAmount} onChange={e => setDepositAmount(e.target.value)} required /></label><label>العملة<select value={depositCurrency} onChange={e => setDepositCurrency(e.target.value)}><option>TRY</option><option>USD</option><option>SYP</option></select></label></div>
             {depositPreviewCredit && <button type="button" className="secondary deposit-credit-preview" onClick={() => setNotice("\u0627\u0644\u0645\u0628\u0644\u063a \u0645\u062d\u0633\u0648\u0628 \u0648\u0641\u0642 \u0633\u0639\u0631 \u0635\u0631\u0641 \u0627\u0644\u0645\u062d\u0627\u0641\u0638 \u0627\u0644\u062d\u0627\u0644\u064a.")}>{String.fromCharCode(0x0627,0x0644,0x0645,0x0628,0x0644,0x063a,0x0020,0x0627,0x0644,0x0630,0x064a,0x0020,0x0633,0x064a,0x064f,0x0636,0x0627,0x0641,0x0020,0x0641,0x0639,0x0644,0x064a,0x0627,0x064b,0x0020,0x0644,0x0644,0x0645,0x062d,0x0641,0x0638,0x0629,0x003a)} {money(depositPreviewCredit.addedToBalance, "TRY")}</button>}{depositPreviewCredit && depositPreviewCredit.appliedToDebt > 0 && <p className="muted">{String.fromCharCode(0x0633,0x064a,0x064f,0x062e,0x0635,0x064e,0x0645,0x0020,0x0645,0x0646,0x0020,0x0627,0x0644,0x0645,0x0628,0x0644,0x063a,0x0020,0x0644,0x0633,0x062f,0x0627,0x062f,0x0020,0x0627,0x0644,0x0645,0x0633,0x062a,0x062d,0x0642,0x0627,0x062a,0x003a)} {money(depositPreviewCredit.appliedToDebt, "TRY")}.</p>}
            <label>طريقة الإيداع<select value={depositMethod} onChange={e => setDepositMethod(e.target.value)}><option>تحويل يدوي</option><option>شام كاش - طلب يدوي</option><option>نقداً</option></select></label>
             <label className="deposit-receipt-upload"><span>{String.fromCharCode(0x0631,0x0641,0x0639,0x0020,0x0645,0x0644,0x0641,0x0020,0x0625,0x0634,0x0639,0x0627,0x0631,0x0020,0x0627,0x0644,0x062a,0x062d,0x0648,0x064a,0x0644)}</span><input type="file" accept="image/*" onChange={e => { void chooseDepositReceipt(e.target.files?.[0]); e.currentTarget.value = ""; }} /></label>
             {depositReceiptDataUrl && <div className="deposit-receipt-preview"><img src={depositReceiptDataUrl} alt="Transfer receipt preview" /><button type="button" className="secondary small" onClick={() => setDepositReceiptDataUrl("")}>{String.fromCharCode(0x0625,0x0632,0x0627,0x0644,0x0629,0x0020,0x0627,0x0644,0x0635,0x0648,0x0631,0x0629)}</button></div>}
            <p className="muted">لا ترسل كلمة مرور أو رمز تحقق أو بيانات دخول. هذا طلب مراجعة فقط.</p><button disabled={busy || !depositReceiptDataUrl}>إرسال طلب الإيداع</button>
          </form>}
          <h3>سجل طلبات الإيداع</h3>{depositRequests.length ? depositRequests.map(r => <div className="wallet-history" key={r.id}><span>رقم الإيداع: {r.displayId || r.id} · {r.method} · {r.status === "pending" ? "قيد المراجعة" : r.status === "approved" ? "تم الاعتماد" : "مرفوض"}</span><small>تاريخ ووقت العملية: {orderDateTime(r.createdAt)}</small><b>{money(r.amount,r.currency)}</b></div>) : <p className="muted">لا توجد طلبات إيداع.</p>}
        </section>}
        {customerPage === "account" && <section className="page-card account-page"><div className="account-avatar">{photoDataUrl ? <img src={photoDataUrl} alt="الصورة الشخصية" /> : "♙"}</div>
          <h3>{profile?.displayName || "ملفي الشخصي"}</h3><p className="muted">{user.email}</p><p className="status">رقم حسابك: {profile?.accountNumber || "جارٍ التجهيز..."}</p>
          {!customerProfileEditing ? <button type="button" className="profile-edit-toggle" onClick={() => { setCustomerProfileEditing(true); setError(""); setNotice(""); }}>تعديل الملف الشخصي</button> : <form className="profile-form" onSubmit={saveCustomerProfile}>
            <label>الصورة الشخصية<input type="file" accept="image/*" onChange={e => chooseProfilePhoto(e.target.files?.[0])} /></label>
            {photoDataUrl && <button type="button" className="secondary small" onClick={() => setPhotoDataUrl("")}>إزالة الصورة</button>}
            <div className="two"><label>اسم العميل<input value={customerName} onChange={e => setCustomerName(e.target.value)} maxLength={80} required /></label><label>الكنية<input value={surname} onChange={e => setSurname(e.target.value)} maxLength={80} required /></label></div>
            <label>تاريخ الميلاد<input type="date" value={birthDate} onChange={e => setBirthDate(e.target.value)} /></label>
            <label>أيدي التطبيق<input value={applicationId} onChange={e => setApplicationId(e.target.value)} maxLength={100} placeholder="أدخل أيدي التطبيق" /></label>
            <label>اسم التطبيق<input value={applicationName} onChange={e => setApplicationName(e.target.value)} maxLength={100} placeholder="أدخل اسم التطبيق" /></label>
            <label>البريد الإلكتروني<input value={user.email || ""} readOnly /></label>
            <label>رقم حساب العميل<input value={profile?.accountNumber ?? "جارٍ التجهيز..."} readOnly /></label>
            <button disabled={busy}>{busy ? "جارٍ الحفظ..." : "حفظ الملف الشخصي"}</button>
          </form>}
          </section>}
      </>}
    </section>}
    {user && (!isStoreOwnerAdmin || isAdminStorefront) && <nav className="bottom-nav"><button className={customerPage==="home"?"selected":""} type="button" onClick={() => {setCustomerPage("home");setActiveCategory("");setSelectedSearchApp("");setOrderModalOpen(false);setSelected("");}}>⌂<small>الرئيسية</small></button><button className={customerPage==="orders"?"selected":""} type="button" onClick={() => setCustomerPage("orders")}>🛒<small>طلباتي</small></button><button className={customerPage==="wallet"?"selected":""} type="button" onClick={() => setCustomerPage("wallet")}>▣<small>محفظتي</small></button><button className={customerPage==="account"?"selected":""} type="button" onClick={() => setCustomerPage("account")}>♙<small>حسابي</small></button></nav>}
    <footer>© İbnalarabstore · منصة الشحن والخدمات الرقمية · <a href="/faq">الأسئلة الشائعة</a> · <a href="/terms">شروط الاستخدام</a> · <a href="/privacy-policy">سياسة الخصوصية</a> · <a href="https://wa.me/905366303897" target="_blank" rel="noreferrer">تواصل معنا</a></footer>
  </main>;
}
