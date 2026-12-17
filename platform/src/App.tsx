import { planOrderSettlement } from "../../shared/order-lifecycle.mjs";
import { calculateCatalogPrice, calculateOrderPricing, calculateServicePackagePrice } from "../../shared/pricing-core.mjs";
import { useEffect, useMemo, useRef, useState } from "react";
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
  serverTimestamp, setDoc, updateDoc, deleteDoc, where, limit, startAfter, runTransaction, writeBatch
} from "firebase/firestore";

type Profile = { uid: string; accountNumber?: number; email: string; displayName?: string; customerName?: string; surname?: string; birthDate?: string; applicationId?: string; applicationName?: string; photoDataUrl?: string; role: "customer" | "admin"; customPrices?: Record<string, number>; customMarkupPercent?: number; customServiceMarkupPercents?: Record<string, number> };
const getAlayhamcellServiceId = (item: any): string =>
  String(item?.providerProductId ?? item?.id ?? "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);

// Artwork is generated locally; no remote image catalog is fetched.

type Service = { id: string; name: string; category: string; storeCategory?: string; description?: string; imageUrl?: string; catalogVisible?: boolean; packageQuantity?: number; price: number; currency: string; enabled: boolean; allowCustomAmount?: boolean; minimumOrderAmount?: number; serviceFee?: number; estimatedTime?: string; refundPolicy?: string; provider?: string; supplierProductId?: string; supplierPrice?: string; supplierCurrency?: string; supplierProductType?: string; supplierParams?: string[]; supplierQtyValues?: any; supplierAvailable?: boolean; supplierUnavailable?: boolean; supplierOrderable?: boolean; supplierAutoDisabled?: boolean; pricePending?: boolean; supplierPriceReady?: boolean };
type Order = { id: string; displayId?: number; userId: string; customerEmail?: string; customerName?: string; serviceId: string; serviceName: string; target: string; quantity?: number; packageQuantity?: number; unitPrice?: number; serviceFee?: number; amount: number; currency: string; serviceAmount?: number; serviceCurrency?: string; exchangeRate?: number; status: string; fulfillment?: "manual" | "api"; supplierStatus?: string; supplierOrderId?: string; supplierManualDecision?: string; supplierManualReviewedBy?: string; supplierStatusDetail?: string; supplierCode?: string; supplierMessage?: string; supplierReply?: string[]; estimatedTime?: string; refundPolicy?: string; createdAt?: any; };
type Wallet = { walletType?: "prepaid" | "postpaid"; creditLimit?: number; creditLimitCurrency?: string; balances?: Record<string, number>; reservedBalances?: Record<string, number>; debts?: Record<string, number> };
type DepositRequest = { id: string; displayId?: number; userId: string; amount: number; currency: string; method: string; reference: string; status: string; createdAt?: any };
type WalletTransaction = { id: string; type: string; amount: number; currency: string; description: string; serviceName?: string; displayId?: number | string; balanceBefore?: number; balanceAfter?: number; debtBefore?: number; debtAfter?: number; amountAppliedToDebt?: number; relatedRequestId?: string; relatedOrderId?: string; createdAt?: any };
type UserNotification = { id: string; title: string; message: string; kind: string; read?: boolean; createdAt?: any };
type Announcement = { id: string; title: string; message: string; createdAt?: any; createdBy?: string };
type CategoryImages = Record<string, string>;
const CATALOG_OPERATIONS_PAUSED = true;
// Separate build-time opt-in for the approved private catalog; does not unpause admin imports or sync.
const APPROVED_CATALOG_MODE_ENABLED = import.meta.env.VITE_APPROVED_CATALOG_MODE_ENABLED === "true";
const CATALOG_PAUSED_MESSAGE = "استيراد الخدمات ومزامنتها متوقفان بأمان حتى يطلب المالك إعادة تشغيلهما. لم يتم تغيير بيانات المورد المحفوظة.";
const PROTECTED_AUDIT_COLLECTIONS = ["orders", "users", "wallets", "depositRequests", "walletTransactions", "supplierCatalogStaging", "settings", "adminSettings", "announcements", "publicStats", "counters", "counterMetadata"];

// All artwork is generated locally as SVG data URLs. No remote image hosts or image API calls.
const escapeSvgText = (value: string) => value.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[char] || char));
const makeLocalServiceArtwork = (name: string, category = "") => {
  const source = (name + "|" + category).trim();
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  const hue = Math.abs(hash) % 360;
  const initials = escapeSvgText((name.trim() || "خدمة").slice(0, 2));
  const title = escapeSvgText(name.trim().slice(0, 28));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="hsl(${hue} 68% 19%)"/><stop offset="1" stop-color="hsl(${(hue + 48) % 360} 76% 42%)"/></linearGradient><radialGradient id="r"><stop stop-color="white" stop-opacity=".24"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient></defs><rect width="240" height="240" rx="34" fill="url(#g)"/><circle cx="188" cy="42" r="105" fill="url(#r)"/><circle cx="120" cy="104" r="65" fill="white" fill-opacity=".10" stroke="white" stroke-opacity=".35" stroke-width="2"/><text x="120" y="126" text-anchor="middle" font-family="Arial,sans-serif" font-size="52" font-weight="800" fill="white">${initials}</text><path d="M42 176h156" stroke="white" stroke-opacity=".35" stroke-width="2" stroke-linecap="round"/><text x="120" y="202" text-anchor="middle" font-family="Arial,sans-serif" font-size="11" font-weight="700" fill="white">${title}</text></svg>`;
  return "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg);
};
type ServiceArtworkProps = { name: string; imageUrl?: string; category?: string; serviceId?: string; className?: string };
function ServiceArtwork({ name, category = "", className = "" }: ServiceArtworkProps) {
  return <img className={className} src={makeLocalServiceArtwork(name, category)} alt={name} loading="eager" decoding="sync" />;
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
const orderDateTime = (value: any) => { try { const date = value?.toDate ? value.toDate() : value instanceof Date ? value : value?.seconds ? new Date(value.seconds * 1000) : null; return date ? new Intl.DateTimeFormat("ar", { timeZone: "Europe/Istanbul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: true }).format(date) : "التاريخ غير متوفر"; } catch { return "التاريخ غير متوفر"; } };
const statusName: Record<string,string> = { pending: "قيد المراجعة", processing: "قيد التنفيذ", completed: "مكتمل", rejected: "مرفوض" };
const mainStoreCategories = ["شحن الألعاب", "الاتصالات وشحن الرصيد", "البطاقات والمتاجر الرقمية", "الاشتراكات والتطبيقات", "المحافظ والمدفوعات الإلكترونية", "خدمات السوشيال ميديا", "تطبيقات الدردشة"];
const getMainServiceCategory = (service: Pick<Service, "name" | "category"> & { storeCategory?: string; provider?: string }) => {
  // Supplier categories are authoritative only in approved-catalog mode.
  // Keep the legacy category mapping unchanged when that mode is not enabled.
  if (APPROVED_CATALOG_MODE_ENABLED && service.provider === "alayhamcell") {
    return String(service.storeCategory ?? service.category ?? "");
  }
  const storedCategory = String(service.storeCategory || "").trim();
  if (storedCategory && (service.provider !== "alayhamcell" || mainStoreCategories.includes(storedCategory))) return storedCategory;
  const value = (String(service.category || "") + " " + String(service.name || "")).toLocaleLowerCase("ar");
  if (/(pubg|free fire|freefire|mobile legends|mlbb|roblox|fortnite|valorant|steam wallet|playstation|xbox game|brawl stars|clash of|genshin|call of duty|\bgame\b|games|ألعاب|العاب|ببجي|بوبجي|فري فاير|شحن لعبة|شحن ألعاب)/i.test(value)) return "شحن الألعاب";
  if (/(syriatel|mtn|syr|zain|asia ?cell|asiasell|touch|alfa|mtc|turkcell|vodafone|orange|telekom|talk ?talk|mobile balance|phone balance|mobile top.?up|top.?up|recharge|رصيد هاتف|شحن رصيد|اتصالات|فواتير الكهرباء|electricity bill)/i.test(value)) return "الاتصالات وشحن الرصيد";
  if (/(itunes|apple gift|app store|google play|play store|gift ?card|steam card|raz(er)? gold|riot points|nintendo|بطاقات رقمية|بطاقة هدية|بطاقات هدايا|متجر التطبيقات)/i.test(value)) return "البطاقات والمتاجر الرقمية";
  if (/(netflix|shahid|osn|tod|spotify|youtube premium|prime video|disney|crunchyroll|iptv|tv subscription|اشتراك|اشتراكات|بث ومشاهدة|streaming)/i.test(value)) return "الاشتراكات والتطبيقات";
  if (/(papara|paycell|wallet|e.?wallet|iban|bank transfer|محفظة|محافظ إلكترونية|دفع إلكتروني|مدفوعات إلكترونية)/i.test(value)) return "المحافظ والمدفوعات الإلكترونية";
  if (/(tiktok|instagram|facebook|youtube views|followers|likes|social media|telegram members|متابع|مشاهد|إعجاب|لايك|سوشيال|انستغرام|تيك توك)/i.test(value)) return "خدمات السوشيال ميديا";
  return "تطبيقات الدردشة";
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
        pushMessageUnsubscribeRef.current = onMessage(getMessaging(), payload => {
          const title = payload.data?.title || payload.notification?.title || "ابن العرب ستور";
          const body = payload.data?.body || payload.notification?.body || "لديك إشعار جديد";
          setNotice(title + " — " + body);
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
  const [globalSearch, setGlobalSearch] = useState("");
  const [selectedSearchApp, setSelectedSearchApp] = useState("");
  const [services, setServices] = useState<Service[]>([]);
  const [servicesPageCursor, setServicesPageCursor] = useState<string | null>(null);
  const [servicesHasMore, setServicesHasMore] = useState(false);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [servicesDeletionPreflight, setServicesDeletionPreflight] = useState<{ projectId: string; servicesCount: number; protectedCounts: Record<string, number> } | null>(null);
  const [servicesDeletionBusy, setServicesDeletionBusy] = useState(false);
  const [servicesDeletionResult, setServicesDeletionResult] = useState<{ deletedServices: number; protectedCountsBefore: Record<string, number>; protectedCountsAfter: Record<string, number>; protectedCountsUnchanged: boolean } | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [orderCheckBusyId, setOrderCheckBusyId] = useState<string | null>(null);
  const [manualOrderCheckBusy, setManualOrderCheckBusy] = useState(false);
  const [manualOrderCheckOffset, setManualOrderCheckOffset] = useState(0);
  const [selected, setSelected] = useState("");
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState("");
  const [categoryImages, setCategoryImages] = useState<CategoryImages>({});
  const [target, setTarget] = useState("");
  const [supplierParamValues, setSupplierParamValues] = useState<Record<string, string>>({});
  const [quantity, setQuantity] = useState("1");
  const [billingAmount, setBillingAmount] = useState("");
  const [adminTab, setAdminTab] = useState<"services" | "orders" | "deposits" | "users" | "wallets" | "announcements" | "exchange" | "apiPricing" | "alayhamcellCatalog" | "categories" | "store" | "walletRates">("services");
  const [apiMarkupPercent, setApiMarkupPercent] = useState("20");
  const [apiServiceMarkupOverrides, setApiServiceMarkupOverrides] = useState<Record<string, string>>({});
  const [allowApiForMappedServices, setAllowApiForMappedServices] = useState(false);
  const [supplierApiEnabled, setSupplierApiEnabled] = useState(false);
  const [supplierApiEndpoints, setSupplierApiEndpoints] = useState<Record<string, string>>({ catalog: "", balance: "", submitOrder: "", orderStatus: "", cancelOrder: "", accountInfo: "" });
  const [orderDateFrom, setOrderDateFrom] = useState(() => istanbulDayKey());
  const [orderDateTo, setOrderDateTo] = useState(() => istanbulDayKey());
  const [orderSearch, setOrderSearch] = useState("");
  const [orderStatusFilter, setOrderStatusFilter] = useState("all");
  const [orderSourceFilter, setOrderSourceFilter] = useState("all");
  const [apiPricingUpdatedAt, setApiPricingUpdatedAt] = useState<any>(null);
  const [alayhamcellBusy, setAlayhamcellBusy] = useState(false);
  const [alayhamcellCurrency, setAlayhamcellCurrency] = useState("TRY");
  const [alayhamcellProfile, setAlayhamcellProfile] = useState<any>(null);
  const [alayhamcellProducts, setAlayhamcellProducts] = useState<any[]>([]);
  const [alayhamcellError, setAlayhamcellError] = useState("");
  const [alayhamcellNotice, setAlayhamcellNotice] = useState("");
  const [alayhamcellSearch, setAlayhamcellSearch] = useState("");
  const [alayhamcellCategory, setAlayhamcellCategory] = useState("all");
  const [alayhamcellShowUnavailable, setAlayhamcellShowUnavailable] = useState(false);
  const [alayhamcellSelectedIds, setAlayhamcellSelectedIds] = useState<string[]>([]);
  const [alayhamcellImportBusy, setAlayhamcellImportBusy] = useState(false);
  const [alayhamcellPage, setAlayhamcellPage] = useState(1);
  const [savedAlayhamcellProducts, setSavedAlayhamcellProducts] = useState<any[]>([]);
  const [savedAlayhamcellBusy, setSavedAlayhamcellBusy] = useState(false);
  const [publishAlayhamcellBusy, setPublishAlayhamcellBusy] = useState(false);
  const [savedAlayhamcellSearch, setSavedAlayhamcellSearch] = useState("");
  const [savedAlayhamcellPage, setSavedAlayhamcellPage] = useState(1);
  const [savedAlayhamcellCategory, setSavedAlayhamcellCategory] = useState("all");
  const [selectedSavedAlayhamcellIds, setSelectedSavedAlayhamcellIds] = useState<string[]>([]);
  const [savedProductsTargetCategory, setSavedProductsTargetCategory] = useState(mainStoreCategories[0]);
  const [savedArabicDrafts, setSavedArabicDrafts] = useState<Record<string, { nameAr: string; categoryNameAr: string }>>({});
  const [savedArabicBusyId, setSavedArabicBusyId] = useState<string | null>(null);
  const [savedArabicImportBusy, setSavedArabicImportBusy] = useState(false);
  const [catalogAudit, setCatalogAudit] = useState<any>(null);
  const [catalogAuditBusy, setCatalogAuditBusy] = useState(false);
  const arabicCsvInputRef = useRef<HTMLInputElement | null>(null);

  const [exchangeRates, setExchangeRates] = useState<{usdToTry:number;usdToSyp:number;updatedAt?:any;updatedBy?:string}|null>(null);
  const [rateTry, setRateTry] = useState("40");
  const [rateSyp, setRateSyp] = useState("12000");
  const [newName, setNewName] = useState("");
  const [walletRateUsdFrom, setWalletRateUsdFrom] = useState("164");
  const [walletRateUsdTo, setWalletRateUsdTo] = useState("8190");
  const [walletRateSypFrom, setWalletRateSypFrom] = useState("30000");
  const [walletRateSypTo, setWalletRateSypTo] = useState("9080");
  const [newCategory, setNewCategory] = useState("شحن ألعاب");
  const [newPrice, setNewPrice] = useState("0");
  const [newPackageQuantity, setNewPackageQuantity] = useState("500");
  const [newCurrency, setNewCurrency] = useState("TRY");
  const [editingService, setEditingService] = useState<string | null>(null);
  const [adminCategoryFilter, setAdminCategoryFilter] = useState("الكل");
  const [adminCategoryModal, setAdminCategoryModal] = useState<string | null>(null);
  const [selectedAdminServiceIds, setSelectedAdminServiceIds] = useState<string[]>([]);
  const [moveServicesToCategory, setMoveServicesToCategory] = useState(mainStoreCategories[0]);
  const [categoryRenameBase, setCategoryRenameBase] = useState(mainStoreCategories[0]);
  const [categoryRenameValue, setCategoryRenameValue] = useState("");
  const [storeCategoryNames, setStoreCategoryNames] = useState<Record<string, string>>({});
  const [customStoreCategories, setCustomStoreCategories] = useState<string[]>([]);
  const [hiddenStoreCategories, setHiddenStoreCategories] = useState<string[]>([]);
  const [storeCategoryOrder, setStoreCategoryOrder] = useState<string[]>([]);
  const [newStoreCategoryName, setNewStoreCategoryName] = useState("");
  const [deleteCategoryTarget, setDeleteCategoryTarget] = useState(mainStoreCategories[0]);
  const [favoriteServiceIds, setFavoriteServiceIds] = useState<string[]>([]);
  const [adminServiceModalId, setAdminServiceModalId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editCategory, setEditCategory] = useState("شحن ألعاب");
  const [editPackageQuantity, setEditPackageQuantity] = useState("500");
  const [editPrice, setEditPrice] = useState("0");
  const [editCurrency, setEditCurrency] = useState("TRY");
  const [newEstimatedTime, setNewEstimatedTime] = useState("");
  const [newRefundPolicy, setNewRefundPolicy] = useState("");
  const [editEstimatedTime, setEditEstimatedTime] = useState("");
  const [editRefundPolicy, setEditRefundPolicy] = useState("");
  const [walletData, setWalletData] = useState<Wallet>({ walletType: "prepaid", creditLimit: 0, balances: { TRY: 0, USD: 0, SYP: 0 } });
  const [depositRequests, setDepositRequests] = useState<DepositRequest[]>([]);
  const [walletTransactions, setWalletTransactions] = useState<WalletTransaction[]>([]);
  const [walletTransactionsCursor, setWalletTransactionsCursor] = useState<any>(null);
  const [walletTransactionsHasMore, setWalletTransactionsHasMore] = useState(false);
  const [adminWalletData, setAdminWalletData] = useState<Wallet>({ walletType: "prepaid", creditLimit: 0, balances: { TRY: 0, USD: 0, SYP: 0 }, debts: { TRY: 0, USD: 0, SYP: 0 } });
  const [adminWalletTransactions, setAdminWalletTransactions] = useState<WalletTransaction[]>([]);
  const [adminWalletTransactionsCursor, setAdminWalletTransactionsCursor] = useState<any>(null);
  const [adminWalletTransactionsHasMore, setAdminWalletTransactionsHasMore] = useState(false);
  const [walletUsers, setWalletUsers] = useState<Profile[]>([]);
  const [depositAmount, setDepositAmount] = useState("");
  const [depositCurrency, setDepositCurrency] = useState("TRY");
  const [depositMethod, setDepositMethod] = useState("تحويل يدوي");
  const [depositReference, setDepositReference] = useState("");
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
  const [announcementTitle, setAnnouncementTitle] = useState("");
  const [announcementMessage, setAnnouncementMessage] = useState("");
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
    const greetingName = customerDisplayName ? " يا " + customerDisplayName : "";
    if (hour >= 5 && hour < 12) {
      setStoreGreeting("صباح الخير" + greetingName + " 🌹 نورت متجر ابن العرب، نتمنى لك يوماً جميلاً ومليئاً بالخير والنجاح.");
    } else if (hour >= 12 && hour < 18) {
      setStoreGreeting("أهلاً وسهلاً" + greetingName + " ☀️ نورت ابن العرب، نتمنى لك وقتاً سعيداً وتجربة تسوق ممتعة.");
    } else {
      setStoreGreeting("مساء الخير" + greetingName + " 🌙 سعداء بزيارتك لمتجر ابن العرب، نتمنى لك أمسية سعيدة وتجربة تسوق ممتعة.");
    }
  }, [user?.uid, profile?.role, profile?.displayName, profile?.customerName, profile?.surname, customerPage]);
  useEffect(() => {
    if (profile?.role !== "admin") return;
    const applyApiPricingData = (data: Record<string, any>) => {
      const margin = Number(data.defaultMarkupPercent);
      setApiMarkupPercent(String(Number.isFinite(margin) && margin >= 0 && margin <= 500 ? margin : 20));
      setAllowApiForMappedServices(data.allowApiForMappedServices === true);
      setSupplierApiEnabled(data.supplierApiEnabled === true);
      const savedEndpoints = data.supplierApiEndpoints && typeof data.supplierApiEndpoints === "object" ? data.supplierApiEndpoints : {};
      setSupplierApiEndpoints({ catalog: String(savedEndpoints.catalog || ""), balance: String(savedEndpoints.balance || ""), submitOrder: String(savedEndpoints.submitOrder || ""), orderStatus: String(savedEndpoints.orderStatus || ""), cancelOrder: String(savedEndpoints.cancelOrder || ""), accountInfo: String(savedEndpoints.accountInfo || "") });
      const overrides = data.serviceMarkupPercentages && typeof data.serviceMarkupPercentages === "object" ? data.serviceMarkupPercentages : {};
      setApiServiceMarkupOverrides(Object.fromEntries(Object.entries(overrides).map(([id, value]) => [id, String(value)])));
      setApiPricingUpdatedAt(data.updatedAt ?? null);
    };
    return onSnapshot(doc(db, "adminSettings", "apiPricing"), snap => {
      if (snap.exists()) {
        applyApiPricingData(snap.data());
        return;
      }
      // Preserve the existing supplier configuration without exposing it to customers.
      getDoc(doc(db, "settings", "apiPricing")).then(legacy => {
        if (legacy.exists()) applyApiPricingData(legacy.data());
      }).catch(e => console.warn("تعذر تحميل إعدادات API القديمة:", e.message));
    }, e => console.warn("تعذر تحميل إعدادات تسعير API:", e.message));
  }, [profile?.role]);

  // These public, low-change documents are fetched once per page session instead
  // of holding global snapshot listeners open for every visitor.
  useEffect(() => {
    getDoc(doc(db, "settings", "exchangeRates")).then(snap => {
      const data = snap.exists() ? snap.data() : null;
      if (data && Number(data.usdToTry) > 0 && Number(data.usdToSyp) > 0) { setExchangeRates(data as any); setRateTry(String(data.usdToTry)); setRateSyp(String(data.usdToSyp)); }
      else setExchangeRates(null);
    }).catch(e => console.warn("تعذر تحميل أسعار الصرف:", e.message));
    getDoc(doc(db, "publicStats", "daily")).then(snap => {
      const data = snap.exists() ? snap.data() : {};
      setDailyCounters({ dateKey: String(data.dateKey || ""), deposits: Number(data.deposits || 0), shipments: Number(data.shipments || 0) });
    }).catch(e => console.warn("تعذر تحميل العدادات العامة:", e.message));
  }, []);
  useEffect(() => {
    if (!user || !["admin", "Admin"].includes(String(profile?.role || ""))) return;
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
              if (!latest.exists()) throw new Error("ملف الحساب غير موجود؛ أعد تسجيل الدخول.");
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
    const isAdmin = profile.role === "admin";
    const cleanups: Array<() => void> = [];

    // Admin catalog writes remain paused independently of the customer approved-catalog read path.
    if (!APPROVED_CATALOG_MODE_ENABLED && (isAdmin || customerPage === "home" || customerPage === "favorites")) {
      cleanups.push(onSnapshot(doc(db, "settings", "categoryImages"), snap =>
        setCategoryImages((snap.exists() ? snap.data().images : {}) || {}),
        e => setError("تعذر تحميل صور الأقسام: " + e.message)));
    }
    if (!APPROVED_CATALOG_MODE_ENABLED) {
      cleanups.push(onSnapshot(doc(db, "settings", "storeCategories"), snap => {
        const data = snap.exists() ? snap.data() : {};
        setStoreCategoryNames(data.names || {});
        setCustomStoreCategories(Array.isArray(data.custom) ? data.custom.filter((v: any) => typeof v === "string" && v.trim()) : []);
        setHiddenStoreCategories(Array.isArray(data.hidden) ? data.hidden.filter((v: any) => typeof v === "string") : []);
        setStoreCategoryOrder(Array.isArray(data.order) ? data.order.filter((v: any) => typeof v === "string") : []);
      }, e => setError("تعذر تحميل إعدادات الأقسام: " + e.message)));
    }
    if (!isAdmin && (customerPage === "home" || customerPage === "favorites")) {
      cleanups.push(onSnapshot(query(collection(db, "users", user.uid, "favorites"), limit(100)), snap =>
        setFavoriteServiceIds(snap.docs.map(item => item.id)),
        e => setError("تعذر تحميل الخدمات المفضلة: " + e.message)));
    } else if (isAdmin || customerPage !== "home" && customerPage !== "favorites") setFavoriteServiceIds([]);

    // Customer pages load their own records only when opened.
    if (!isAdmin && customerPage === "orders") {
      cleanups.push(onSnapshot(query(collection(db, "orders"), where("userId", "==", user.uid), orderBy("createdAt", "desc"), limit(50)), snap =>
        setOrders(snap.docs.map(d => ({ id: d.id, ...d.data() } as Order))),
        e => setError("تعذر تحميل الطلبات: " + e.message)));
    } else if (customerPage !== "orders") setOrders([]);

    // Pending-deposit state is needed only on the deposit screen; avoid a
    // permanent per-customer listener on every other page.
    if (!isAdmin && customerPage === "deposit") {
      cleanups.push(onSnapshot(query(collection(db, "depositRequests"), where("userId", "==", user.uid), limit(50)), snap =>
        setDepositRequests(snap.docs.map(d => ({ id: d.id, ...d.data() } as DepositRequest))),
        e => setError("تعذر تحميل طلبات الإيداع: " + e.message)));
    } else setDepositRequests([]);

    if (!isAdmin && customerPage === "wallet") {
      cleanups.push(onSnapshot(doc(db, "wallets", user.uid), snap =>
        setWalletData(snap.exists() ? snap.data() as Wallet : { walletType: "prepaid", creditLimit: 0, balances: { TRY: 0, USD: 0, SYP: 0 } }),
        e => setError("تعذر تحميل المحفظة: " + e.message)));
      cleanups.push(onSnapshot(query(collection(db, "walletTransactions"), where("userId", "==", user.uid), orderBy("createdAt", "desc"), limit(50)), snap => {
        setWalletTransactions(snap.docs.map(d => ({ id: d.id, ...d.data() } as WalletTransaction)));
        setWalletTransactionsCursor(snap.docs[snap.docs.length - 1] || null);
        setWalletTransactionsHasMore(snap.docs.length === 50);
      }, e => setError("تعذر تحميل سجل المحفظة: " + e.message)));
    } else { setWalletTransactions([]); setWalletTransactionsCursor(null); setWalletTransactionsHasMore(false); }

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
  }, [user, profile?.role, customerPage, notificationOpen]);

  // Keep the catalog loader separate from Firestore listeners. The adminTab
  // dependency is required so the admin storefront loads when opened, without
  // restarting unrelated Firestore subscriptions on every admin-tab change.
  useEffect(() => {
    if (!user || !profile) return;
    const isAdmin = profile.role === "admin";
    const storefrontOpen = isAdmin
      ? adminTab === "store" || (APPROVED_CATALOG_MODE_ENABLED && adminTab === "services")
      : customerPage === "home" || customerPage === "favorites";
    if (!storefrontOpen || (CATALOG_OPERATIONS_PAUSED && !APPROVED_CATALOG_MODE_ENABLED)) return;

    const cacheKey = "ibnalarabstore:public-services:v1";
    const browserCacheTtlMs = 15 * 60_000;
    let active = true;
    let loading = false;
    let hasLoadedServices = false;
    let cachedAt = 0;
    let pricedCatalogRevision = "";
    let pricedCatalogStatusSignature = "";
    let pricedServices: Service[] | null = null;
    const controller = new AbortController();
    try {
      const raw = window.localStorage.getItem(cacheKey);
      const saved = raw ? JSON.parse(raw) : null;
      const cachedData = Array.isArray(saved) ? saved : saved?.data;
      if (!APPROVED_CATALOG_MODE_ENABLED && Array.isArray(cachedData) && cachedData.length > 0) {
        setServices(cachedData as Service[]);
        hasLoadedServices = true;
        cachedAt = Array.isArray(saved) ? 0 : Number(saved.savedAt || 0);
      }
    } catch (_) {}

    const loadPublicServices = async () => {
      if (loading || (!APPROVED_CATALOG_MODE_ENABLED && hasLoadedServices && cachedAt > 0 &&
          Date.now() - cachedAt < browserCacheTtlMs)) return;
      loading = true;
      try {
        const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/store/services", {
          method: "GET", headers: { Accept: "application/json" }, signal: controller.signal
        });
        const result = await response.json();
        if (!response.ok || result?.ok !== true || !Array.isArray(result.data) || result.paused === true) {
          throw new Error(result?.error || "تعذر تحميل كتالوج الخدمات.");
        }
        if (active && (result.data.length > 0 || !hasLoadedServices)) {
          const publicCatalog = result.data as Service[];
          let customerCatalog = publicCatalog.map(item => item.provider === "alayhamcell" ? { ...item, supplierPriceReady: false } : item);
          if (APPROVED_CATALOG_MODE_ENABLED) {
            const supplierIds = publicCatalog.filter(item => item.provider === "alayhamcell").map(item => item.id);
            const statusSignature = publicCatalog.filter(item => item.provider === "alayhamcell").map(item => item.id + ":" + (item.pricePending === true ? "pending" : "ready")).join("|");
            if (supplierIds.length) {
              if (!pricedCatalogRevision || pricedCatalogRevision !== String(result.catalogRevision || "") || statusSignature !== pricedCatalogStatusSignature) {
                const idToken = await user.getIdToken();
                const pricingResponse = await fetch("https://ibnalarabstore-telegram.onrender.com/api/store/prices", {
                  method: "POST",
                  headers: { Authorization: "Bearer " + idToken, "Content-Type": "application/json", Accept: "application/json" },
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
              customerCatalog = pricedServices || customerCatalog;
            }
          }
          setServices(customerCatalog);
          hasLoadedServices = true;
          cachedAt = Date.now();
          try {
            // Persist only the public catalog, never customer-specific prices.
            window.localStorage.setItem(cacheKey, JSON.stringify({ version: 1, savedAt: cachedAt, data: publicCatalog }));
          } catch (_) {}
          if (result.stale !== true) setError("");
        }
      } catch (err: any) {
        if (active && !hasLoadedServices && err?.name !== "AbortError") {
          setError("تعذر تحميل كتالوج الخدمات حالياً. ستبقى آخر نسخة محفوظة متاحة عند توفرها.");
        }
      } finally {
        loading = false;
      }
    };

    void loadPublicServices();
    const refreshIntervalMs = APPROVED_CATALOG_MODE_ENABLED ? 60_000 : browserCacheTtlMs;
    const refreshTimer = window.setInterval(() => { void loadPublicServices(); }, refreshIntervalMs);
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
      cleanups.push(onSnapshot(query(collection(db, "users"), limit(100)), snap =>
        setWalletUsers(snap.docs.map(d => d.data() as Profile)),
        e => setError("تعذر تحميل قائمة المستخدمين: " + e.message)));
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
    // Keep every approved, supplier-available item visible in the storefront, even
    // when checkout is deliberately disabled pending a verified supplier flow.
    ? service.catalogVisible !== false && service.supplierAvailable !== false && service.supplierUnavailable !== true
    : (service.enabled || service.catalogVisible === true);

  const categoryLabel = (category: string) => APPROVED_CATALOG_MODE_ENABLED ? category : storeCategoryNames[category] || category;
  const catalogDerivedCategories = useMemo(() => {
    const seen = new Set<string>();
    for (const service of services) {
      if (service.provider !== "alayhamcell" || !isCustomerCatalogServiceVisible(service)) continue;
      const category = String(service.storeCategory ?? "");
      if (category) seen.add(category);
    }
    return Array.from(seen).sort((a, b) => a.localeCompare(b, "ar"));
  }, [services]);
  const storeCategories = useMemo(() => {
    if (APPROVED_CATALOG_MODE_ENABLED) return catalogDerivedCategories;
    const available = [...mainStoreCategories.filter(category => !hiddenStoreCategories.includes(category)), ...customStoreCategories.filter(category => !hiddenStoreCategories.includes(category) && !mainStoreCategories.includes(category))];
    const ordered = storeCategoryOrder.filter(category => available.includes(category));
    return [...ordered, ...available.filter(category => !ordered.includes(category))];
  }, [catalogDerivedCategories, customStoreCategories, hiddenStoreCategories, storeCategoryOrder]);
  const toggleFavorite = async (serviceId: string) => {
    if (!user || profile?.role === "admin") return;
    try {
      const ref = doc(db, "users", user.uid, "favorites", serviceId);
      if (favoriteServiceIds.includes(serviceId)) await deleteDoc(ref);
      else await setDoc(ref, { serviceId, createdAt: serverTimestamp() });
    } catch (err: any) { setError("تعذر تحديث المفضلة: " + (err?.message || "خطأ غير معروف")); }
  };
  const saveCategoryRename = async (event: any) => {
    event.preventDefault();
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return; }
    const name = categoryRenameValue.trim();
    if (!name) return;
    setBusy(true);
    try {
      await setDoc(doc(db, "settings", "storeCategories"), { names: { ...storeCategoryNames, [categoryRenameBase]: name }, updatedAt: serverTimestamp() }, { merge: true });
      setNotice("تم حفظ اسم القسم الجديد.");
      setCategoryRenameValue("");
    } catch (err: any) { setError("تعذر تعديل اسم القسم: " + (err?.message || "خطأ غير معروف")); }
    finally { setBusy(false); }
  };
  const addStoreCategory = async (event: any) => {
    event.preventDefault();
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return; }
    const name = newStoreCategoryName.trim();
    if (!name || name.length > 60 || storeCategories.includes(name)) return;
    setBusy(true);
    try {
      await setDoc(doc(db, "settings", "storeCategories"), { custom: [...customStoreCategories, name], hidden: hiddenStoreCategories.filter(value => value !== name), order: [...storeCategories, name], updatedAt: serverTimestamp() }, { merge: true });
      setNewStoreCategoryName("");
      setNotice("تمت إضافة القسم. يمكنك الآن نقل الخدمات إليه من إدارة الكتالوج.");
    } catch (err: any) { setError("تعذرت إضافة القسم: " + (err?.message || "خطأ غير معروف")); }
    finally { setBusy(false); }
  };
  const deleteStoreCategory = async () => {
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return; }
    const target = deleteCategoryTarget;
    if (!target || target === moveServicesToCategory) { setError("اختر قسماً آخر لنقل الخدمات إليه قبل حذف القسم."); return; }
    const affected = services.filter(service => getMainServiceCategory(service) === target);
    setBusy(true);
    try {
      for (let i = 0; i < affected.length; i += 400) {
        const batch = writeBatch(db);
        affected.slice(i, i + 400).forEach(service => batch.update(doc(db, "services", service.id), { storeCategory: moveServicesToCategory, updatedAt: serverTimestamp() }));
        await batch.commit();
      }
      await setDoc(doc(db, "settings", "storeCategories"), { custom: customStoreCategories.filter(value => value !== target), hidden: [...new Set([...hiddenStoreCategories, target])], order: storeCategories.filter(value => value !== target), names: Object.fromEntries(Object.entries(storeCategoryNames).filter(([key]) => key !== target)), updatedAt: serverTimestamp() }, { merge: true });
      setNotice("تم حذف القسم ونقل " + affected.length + " خدمة إلى " + categoryLabel(moveServicesToCategory) + ". لم تُحذف أي خدمة أو طلب.");
    } catch (err: any) { setError("تعذر حذف القسم: " + (err?.message || "خطأ غير معروف")); }
    finally { setBusy(false); }
  };
  const moveStoreCategory = async (category: string, direction: -1 | 1) => {
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return; }
    const index = storeCategories.indexOf(category), next = index + direction;
    if (index < 0 || next < 0 || next >= storeCategories.length) return;
    const reordered = [...storeCategories];
    [reordered[index], reordered[next]] = [reordered[next], reordered[index]];
    setBusy(true);
    try { await setDoc(doc(db, "settings", "storeCategories"), { order: reordered, updatedAt: serverTimestamp() }, { merge: true }); setNotice("تم تحديث ترتيب الأقسام في المتجر."); }
    catch (err: any) { setError("تعذر نقل القسم: " + (err?.message || "خطأ غير معروف")); }
    finally { setBusy(false); }
  };
  const moveSelectedServices = async () => {
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return; }
    if (!selectedAdminServiceIds.length) return;
    setBusy(true);
    try {
      for (let i = 0; i < selectedAdminServiceIds.length; i += 400) {
        const batch = writeBatch(db);
        selectedAdminServiceIds.slice(i, i + 400).forEach(id => batch.update(doc(db, "services", id), { storeCategory: moveServicesToCategory, updatedAt: serverTimestamp() }));
        await batch.commit();
      }
      setNotice("تم نقل " + selectedAdminServiceIds.length + " خدمة إلى قسم " + categoryLabel(moveServicesToCategory) + ".");
      setSelectedAdminServiceIds([]);
    } catch (err: any) { setError("تعذر نقل الخدمات المحددة: " + (err?.message || "خطأ غير معروف")); }
    finally { setBusy(false); }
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

  const adminServiceGroups = useMemo(() => storeCategories.map(category => ({
    category,
    services: services.filter(service => getMainServiceCategory(service) === category)
  })).filter(group => group.services.length > 0), [services, storeCategories]);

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

  const globalSearchResults = useMemo(() => {
    const term = globalSearch.trim().toLocaleLowerCase("ar");
    if (!term) return [] as { kind: string; title: string; detail: string; id: string }[];
    const matches = (value: unknown) => String(value ?? "").toLocaleLowerCase("ar").includes(term);
    const results: { kind: string; title: string; detail: string; id: string }[] = [];
    for (const s of services) {
      if (matches(s.name) || matches(s.id) || matches(s.category)) {
        results.push({ kind: "خدمة / تطبيق", title: s.name, detail: "معرّف التطبيق: " + s.id + " · " + s.category, id: s.id });
      }
    }
    const searchableProfiles = profile?.role === "admin" ? walletUsers : (profile ? [profile] : []);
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

  const alayhamcellCategories = useMemo(() => Array.from(new Set(alayhamcellProducts.map(item => String(item.category_name || item.categor_name || "غير مصنف")))).sort((a, b) => a.localeCompare(b, "ar")), [alayhamcellProducts]);
  const alayhamcellFilteredProducts = useMemo(() => {
    const term = alayhamcellSearch.trim().toLocaleLowerCase("ar");
    return alayhamcellProducts.filter(item => {
      const unavailable = item.available === false || item.available === 0 || item.available === "0" || item.available === "false";
      if (!alayhamcellShowUnavailable && unavailable) return false;
      if (alayhamcellCategory !== "all" && String(item.category_name || item.categor_name || "غير مصنف") !== alayhamcellCategory) return false;
      if (term) {
        const searchable = [item.id, item.name, item.category_name, item.product_type, item.parent_id, JSON.stringify(item.params ?? ""), JSON.stringify(item.qty_values ?? "")].join(" ").toLocaleLowerCase("ar");
        if (!searchable.includes(term)) return false;
      }
      return true;
    });
  }, [alayhamcellProducts, alayhamcellSearch, alayhamcellCategory, alayhamcellShowUnavailable]);
  const alayhamcellPageSize = 50;
  const alayhamcellPageCount = Math.max(1, Math.ceil(alayhamcellFilteredProducts.length / alayhamcellPageSize));
  const alayhamcellVisibleProducts = alayhamcellFilteredProducts.slice((alayhamcellPage - 1) * alayhamcellPageSize, alayhamcellPage * alayhamcellPageSize);

  const adminModalService = useMemo(() => services.find(service => service.id === adminServiceModalId), [services, adminServiceModalId]);

  const getEffectiveUserServicePrice = (service: Service, pricingProfile: Profile | null | undefined = profile) => {
    // Supplier-backed prices are already resolved privately by Render for this
    // authenticated customer. Never derive or expose supplier cost in the browser.
    if (service.provider === "alayhamcell") return Number(service.price);
    return calculateServicePackagePrice({ service, profile: pricingProfile, serviceId: service.id });
  };
  const chosen = useMemo(() => {
    const service = services.find(s => s.id === selected);
    return service ? { ...service, price: getEffectiveUserServicePrice(service) } : undefined;
  }, [services, selected, profile?.customPrices, profile?.customMarkupPercent, profile?.customServiceMarkupPercents]);

  const getQuantityValidationError = (service: Service, rawValue: string) => {
    const value = rawValue.trim();
    if (!value) return "";
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100000000) {
      return "أدخل كمية صحيحة من 1 إلى 100000000.";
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
          if (parsed < min) return "الحد الأدنى لهذه الخدمة هو " + min.toLocaleString("ar") + ".";
          if (parsed > max) return "الحد الأعلى لهذه الخدمة هو " + max.toLocaleString("ar") + ".";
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
      // A malformed legacy service record must not crash the entire storefront.
      return fallbackTotal;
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

  async function sendNotificationEvent(authUser: User, endpoint: string, payload?: Record<string, string>) {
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
      if (response.ok) return;
      lastError = new Error("Telegram notification endpoint returned HTTP " + response.status);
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
          console.warn("تعذر إرسال إشعار تسجيل العميل إلى تيليجرام:", notificationError);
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
          console.warn("تعذر إرسال إشعار تسجيل حساب Google الجديد إلى تيليجرام:", notificationError);
        }
      }
    } catch (authError) { setError(getAuthErrorMessage(authError)); }
    finally { setBusy(false); }
  }


  async function linkAdminEmailPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!user || user.uid !== "MSch8kbQtcbJd8bZwZUyMqIahcs2" || user.email?.toLowerCase() !== "tammamshalesh1@gmail.com" || profile?.role !== "admin") {
      setError("هذه العملية متاحة لحساب المدير المحدد فقط.");
      return;
    }
    if (adminPassword.length < 6) { setError("كلمة المرور يجب ألا تقل عن 6 أحرف."); return; }
    if (adminPassword !== adminPasswordConfirm) { setError("تأكيد كلمة المرور غير مطابق."); return; }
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
    if (APPROVED_CATALOG_MODE_ENABLED && chosen.provider === "alayhamcell" && chosen.supplierPriceReady !== true) { setError("سعر الخدمة قيد التحقق؛ لا يمكن إرسال الطلب حالياً."); return; }
    const submittedTarget = target.trim();
    const submittedSupplierParams = { ...supplierParamValues };
    let targetValue = submittedTarget;
    const isCustomAmount = chosen.allowCustomAmount === true;
    const qty = isCustomAmount ? 1 : Number(quantity);
    const requestedAmount = Number(billingAmount);
    if (isCustomAmount ? (!Number.isFinite(requestedAmount) || requestedAmount < Number(chosen.minimumOrderAmount ?? 500) || requestedAmount > 100000000) : (!Number.isSafeInteger(qty) || qty < 1 || qty > 100000000)) {
      setError(isCustomAmount ? "أدخل مبلغاً صحيحاً لا يقل عن الحد الأدنى المعروض." : "أدخل كمية صحيحة من 1 إلى 100000000."); return;
    }
    // Validate supplier quantity options before closing the checkout modal or
    // contacting the order endpoint. The server repeats this check as authority.
    if (chosen.provider === "alayhamcell" && !isCustomAmount) {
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
          setError("الكمية غير مسموحة لهذه الخدمة. الحد الأدنى " + min.toLocaleString("ar") +
            " والحد الأعلى " + max.toLocaleString("ar") + ".");
          return;
        }
      } else if (qty !== 1) {
        setError("هذه الخدمة تقبل كمية واحدة فقط.");
        return;
      }
    }
    if (!targetValue && chosen.provider !== "alayhamcell") { setError("أدخل رقم الهاتف أو رقم الاشتراك/الفاتورة أو تفاصيل الطلب."); return; }
    if (chosen.provider === "alayhamcell") {
      const requiredSupplierParams = Array.isArray(chosen.supplierParams)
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
      if (!requiredSupplierParams.length && chosen.supplierProductType !== "amount" && !submittedTarget) {
        setError("أدخل رقم الهاتف أو رقم الاشتراك/الفاتورة أو تفاصيل الطلب.");
        return;
      }
    }
    if (submittedTarget.length > 2000) { setError("البيانات المدخلة طويلة جداً؛ اختصرها إلى 2000 حرف."); return; }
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
      if (chosen.provider === "alayhamcell") {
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
        setNotice(result.blocked === true
          ? "تعذر إتمام الطلب حالياً. يرجى المحاولة لاحقاً."
          : result.supplierStatus === "reject"
            ? "تعذر إتمام الطلب حالياً. تم تحرير المبلغ المحجوز إلى محفظتك."
            : "تم تسجيل طلب الشراء وإرساله من الخادم الآمن. حالة الطلب: " +
            (result.supplierStatus === "accept" ? "أكد المورد إتمام الشحن وتم إكمال الطلب تلقائياً" :
             result.supplierStatus === "wait" ? "بانتظار تأكيد المورد" : "قيد التحقق من المورد") +
            ". لن يُعاد إرسال عملية الشراء عند انقطاع الاتصال.");
        return;
      }
      // اقرأ أحدث نسخة من مستند الخدمة وملف العميل لتجنب إرسال بيانات قديمة من الواجهة.
      orderStage = "قراءة بيانات الخدمة وملف العميل";
      const [serviceSnap, userSnap] = await Promise.all([
        getDoc(doc(db, "services", chosen.id)),
        getDoc(doc(db, "users", user.uid))
      ]);
      if (!serviceSnap.exists()) throw new Error("الخدمة لم تعد موجودة في قاعدة البيانات. حدّث الصفحة واختر خدمة أخرى.");
      if (!userSnap.exists()) throw new Error("ملف العميل غير موجود في Firestore. سجّل الخروج ثم الدخول، وإذا استمرت المشكلة أخبر الإدارة.");
      const serviceData = serviceSnap.data();
      const userData = userSnap.data();
      if (serviceData.enabled !== true) throw new Error("هذه الخدمة غير مفعّلة حالياً.");
      if (serviceData.provider === "alayhamcell" && (serviceData.supplierAvailable !== true || serviceData.supplierOrderable !== true || serviceData.supplierUnavailable === true)) {
        throw new Error("الخدمة غير متاحة حالياً لدى المورد. حدّث الصفحة واختر خدمة متاحة.");
      }
      const supplierParams = Array.isArray(serviceData.supplierParams) ? serviceData.supplierParams.map((value: any) => String(value).trim()).filter(Boolean) : [];
      if (supplierParams.length) {
        const missing = supplierParams.find((key: string) => !String(submittedSupplierParams[key] || "").trim());
        if (missing) throw new Error("أدخل البيانات المطلوبة: " + missing);
        targetValue = supplierParams.map((key: string) => key + ": " + String(submittedSupplierParams[key]).trim()).join(" | ");
      } else if (serviceData.provider === "alayhamcell") {
        targetValue = submittedTarget || "لا يتطلب بيانات إضافية";
      }
      if (!targetValue) throw new Error("أدخل البيانات المطلوبة للخدمة.");
      if (targetValue.length > 2000) throw new Error("البيانات المدخلة طويلة جداً؛ اختصرها إلى 2000 حرف.");
      const supplierQtyValues = serviceData.supplierQtyValues;
      if (Array.isArray(supplierQtyValues)) {
        const options = supplierQtyValues.map((value: any) => Number(value));
        if (!options.includes(qty)) throw new Error("اختر كمية من الخيارات المتاحة لهذه الخدمة.");
      } else if (supplierQtyValues && typeof supplierQtyValues === "object") {
        const min = Number(supplierQtyValues.min ?? 1), max = Number(supplierQtyValues.max ?? min);
        if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || qty < min || qty > max) throw new Error("الكمية يجب أن تكون بين " + min + " و" + max + ".");
      } else if (qty !== 1) {
        throw new Error("هذه الخدمة لا تقبل إلا كمية واحدة.");
      }
      // Firestore Rules تقارن القيم الخام المخزنة، لذلك لا نحول النصوص إلى أرقام بصمت.
      const rawPackageQuantity = serviceData.packageQuantity ?? 1;
      const rawServicePrice = serviceData.price;
      if (typeof rawPackageQuantity !== "number" || !Number.isSafeInteger(rawPackageQuantity)) {
        throw new Error("قيمة كمية الباقة في قاعدة البيانات ليست رقماً صحيحاً. افتح الخدمة من لوحة الإدارة واضغط تعديل ثم حفظ لتصحيحها.");
      }
      if (typeof rawServicePrice !== "number" || !Number.isFinite(rawServicePrice) || rawServicePrice <= 0) {
        throw new Error("سعر الخدمة العام في قاعدة البيانات ليس رقماً صالحاً. افتح الخدمة من لوحة الإدارة واضغط تعديل ثم حفظ لتصحيحه.");
      }
      if (typeof serviceData.currency !== "string" || !serviceData.currency.trim()) throw new Error("عملة الخدمة غير محددة.");
      const currency = serviceData.currency;
      const customAmountService = serviceData.allowCustomAmount === true;
      const pricing = calculateOrderPricing({
        service: { ...serviceData, id: chosen.id, price: rawServicePrice as number, packageQuantity: rawPackageQuantity as number },
        profile: userData,
        serviceId: chosen.id,
        quantity: qty,
        requestedAmount: isCustomAmount ? requestedAmount : null
      });
      const packageQuantity = pricing.packageQuantity;
      const unitPrice = pricing.unitPrice;
      const serviceFee = pricing.serviceFee;
      const total = pricing.total;

      orderStage = "حجز المبلغ وحفظ الطلب بمعاملة ذرية";
      const orderRef = doc(collection(db, "orders"));
      await runTransaction(db, async tx => {
        const walletRef = doc(db, "wallets", user.uid);
        const counterRef = doc(db, "counters", "orders");
        const walletSnap = await tx.get(walletRef);
        const counterSnap = await tx.get(counterRef);
        const displayId = (counterSnap.exists() ? Number(counterSnap.data().value) : 499) + 1;
        if (!walletSnap.exists()) throw new Error("لا توجد محفظة مفعّلة لهذا الحساب. تواصل مع الإدارة لتفعيل المحفظة.");
        const wallet = walletSnap.data();
        const currencyBalances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.balances || {}) };
        const reservedBalances = { TRY: 0, USD: 0, SYP: 0, ...(wallet.reservedBalances || {}) };
        const debts = { TRY: 0, USD: 0, SYP: 0, ...(wallet.debts || {}) };
        let paymentCurrency = currency;
        let paymentTotal = total;
        const walletType = wallet.walletType || "prepaid";
        const reservedFor = (code: string) => Number(reservedBalances[code] || 0);
        const rateSnapshot = async () => {
          const snap = await tx.get(doc(db, "settings", "exchangeRates"));
          const data = snap.exists() ? snap.data() : {};
          if (!Number.isFinite(Number(data.usdToTry)) || Number(data.usdToTry) <= 0 || !Number.isFinite(Number(data.usdToSyp)) || Number(data.usdToSyp) <= 0) {
            throw new Error("لا يمكن الدفع بعملة مختلفة حالياً؛ على الإدارة ضبط أسعار الصرف أولاً.");
          }
          return { usdToTry: Number(data.usdToTry), usdToSyp: Number(data.usdToSyp) };
        };
        if (walletType === "prepaid") {
          const reservedBefore = reservedFor(currency);
          if (!Number.isFinite(reservedBefore) || reservedBefore < 0) throw new Error("بيانات المبالغ المحجوزة في المحفظة غير سليمة. تواصل مع الإدارة.");
          const available = Number(currencyBalances[currency] || 0) - reservedBefore;
          if (!Number.isFinite(available)) throw new Error("بيانات رصيد المحفظة غير سليمة.");
          if (available + 0.000001 < total) {
            const rates = await rateSnapshot();
            const candidates = ["USD", "TRY", "SYP"].filter(code => code !== currency);
            const alternative = candidates.map(code => ({ code, amount: convertWalletCurrencyAmount(total, currency, code, rates) }))
              .find(item => item.amount !== null && Number(currencyBalances[item.code] || 0) - reservedFor(item.code) + 0.000001 >= Number(item.amount));
            if (!alternative) {
              throw new Error("رصيدك غير كافٍ بالعملة المطلوبة أو العملات المتاحة. المطلوب: " + money(total, currency) + "، المتاح: " + money(Math.max(0, available), currency) + "، ويمكن الدفع بعملة أخرى عند توفر رصيد وسعر صرف معتمد.");
            }
            paymentCurrency = alternative.code;
            paymentTotal = Number(alternative.amount);
          }
        } else if (walletType === "postpaid") {
          const limitCurrency = String(wallet.creditLimitCurrency || "TRY");
          const limit = Number(wallet.creditLimit || 0);
          const reservedBefore = reservedFor(limitCurrency);
          if (!Number.isFinite(reservedBefore) || reservedBefore < 0) throw new Error("بيانات المبالغ المحجوزة في المحفظة غير سليمة.");
          if (limitCurrency !== currency) {
            const rates = await rateSnapshot();
            const converted = convertWalletCurrencyAmount(total, currency, limitCurrency, rates);
            if (converted === null) throw new Error("تعذر تحويل مبلغ الطلب إلى عملة الحد الائتماني.");
            paymentCurrency = limitCurrency;
            paymentTotal = converted;
          }
          const creditAvailable = limit - Number(debts[limitCurrency] || 0) - reservedBefore;
          if (!Number.isFinite(creditAvailable) || creditAvailable + 0.000001 < paymentTotal) throw new Error("الحد الائتماني المتاح غير كافٍ بعد احتساب الطلبات المحجوزة.");
        } else {
          throw new Error("نوع المحفظة غير معروف. أوقفنا الطلب لحماية الرصيد.");
        }
        const paymentFactor = paymentTotal / total;
        reservedBalances[paymentCurrency] = reservedFor(paymentCurrency) + paymentTotal;
        tx.update(walletRef, { reservedBalances, lastReservationOrderId: orderRef.id, updatedAt: serverTimestamp() });
        tx.set(counterRef, { value: displayId, updatedAt: serverTimestamp() });
        tx.set(doc(db, "counterMetadata", "orders"), { lastDocumentId: orderRef.id, updatedAt: serverTimestamp() });
        tx.set(orderRef, {
          displayId,
          userId: user.uid,
          customerEmail: (user.email ?? "").slice(0, 254),
          customerName: String(userData.displayName || userData.customerName || "").slice(0, 160),
          serviceId: chosen.id,
          serviceName: String(serviceData.name ?? chosen.name),
          target: targetValue,
          quantity: qty,
          packageQuantity,
          unitPrice: unitPrice * paymentFactor,
          serviceFee: serviceFee * paymentFactor,
          ...(customAmountService ? { baseAmount: requestedAmount } : {}),
          amount: paymentTotal,
          reservedAmount: paymentTotal,
          serviceAmount: total,
          serviceCurrency: currency,
          exchangeRate: paymentFactor,
          reservationStatus: "held",
          fulfillment: "manual",
          currency: paymentCurrency,
          estimatedTime: String(serviceData.estimatedTime || ""),
          refundPolicy: String(serviceData.refundPolicy || ""),
          status: "pending",
          createdAt: serverTimestamp()
        });
      });
      try {
        await sendNotificationEvent(user, "order", { orderId: orderRef.id });
      } catch (notificationError) {
        console.warn("تعذر إرسال إشعار طلب الشحن إلى تيليجرام:", notificationError);
      }
      setTarget(""); setSupplierParamValues({}); setQuantity("1"); setBillingAmount(""); setSelected(""); setOrderModalOpen(false); setActiveCategory("");
      setCustomerPage("orders");
      setNotice("تم إرسال طلبك وحفظه بنجاح. الطلب بانتظار مراجعة الإدارة والتنفيذ اليدوي؛ لم يتم إرسال طلب شراء آلي إلى المورد.");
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

  const liveAppCatalog: Array<[string, string]> = [["BIGO LIVE","ماس/Beans"],["Poppo Live","كوينز"],["Likee","Diamonds"],["MICO","Diamonds"],["Tango","Coins"],["TikTok LIVE","Coins"],["StreamKar","Coins"],["LiveMe","Coins"],["Mango Live","Coins"],["JACO","Coins"],["Twitch","Bits"],["YouNow","Coins"],["Yalla","Gold"],["WePlay","Coins"],["TopTop","Coins"],["SUGO","Coins"],["YoYo","Coins"],["YoHo","Coins"],["SoulChill","Coins"],["HelloYo","Coins"],["Hala","Coins"],["StarChat","Coins"],["Taka","Coins"],["PotaLive","Coins"],["Junko","Coins"],["Habi","Coins"],["Saya","Coins"],["Vone","Coins"],["MIGO Live","Coins"],["Amar","Coins"],["Yaahlan","Coins"],["SK Lite","Coins"],["Ligo Live","Coins"],["Tiki","Coins"],["Wyak","Coins"],["Hiya","Coins"],["ChillChat","Coins"],["FunUp","Coins"],["Chamet","Diamonds"],["Azar","Gems"],["LivU","Coins"],["Minichat","غير قابل للشحن"],["OmeTV","غير قابل للشحن"],["BuzzCast","Coins"],["Plamfy","Coins"],["GOGO LIVE","Coins"],["PandaLive","غير قابل للشحن"],["MeetMe","Coins"],["Peachat","Coins"],["Nozy","Coins"],["Veego","Coins"],["Waha","Coins"],["Asha Live","Coins"],["Vava.chat","Coins"],["Gem Space","غير قابل للشحن"],["Hago","Coins"],["Litmatch","Beans"],["Wakie","Coins"],["StarMaker","Coins"],["SuperLive","Coins"],["Crush Live","Coins"],["Xena Live","Coins"],["Spark Live","Diamonds"],["Ahlan","Coins"],["4Fun","Coins"],["Hawa","Coins"],["HalaMe","Coins"],["Wafa Ludo","Coins"],["Timo","Coins"],["PopUp","Coins"],["Koko","Coins"],["Tigo Live","Coins"],["Wigo Live","Coins"],["Kiko","Coins"],["BIBO","Coins"],["Catchii","Coins"],["Juno","Coins"],["Dana","Coins"],["Yoki","Coins"],["Haza","Coins"],["Chatna","Coins"],["Diya","Coins"],["Fomi Party","Coins"],["Rooh","Coins"],["SoulStar","Coins"],["Yami Star","Coins"],["Waki Star","Coins"],["Nimo TV","Coins"],["Uplive","غير قابل للشحن"],["Hakuna","غير قابل للشحن"],["Smule","VIP/Coins"],["Spoon","Spoon"],["SUGO Lite","Coins"],["Migu","Coins"],["Mimi","غير قابل للشحن"],["NiuChat","Coins"],["Waky Pro","Coins"],["Sohha","Coins"],["TanChat","Coins"],["TakaLite","Coins"],["Timo Lite","Coins"],["Timo Club","Coins"],["Layla","Coins"],["DiDO","Coins"],["Qahwat Al Arab","Coins"],["HATO","Coins"],["Mekan","Coins"],["Muhabbo","غير قابل للشحن"],["YallaChat","Coins"],["Amar Lite","Coins"]];

  const liveAppImageUrls: Record<string, string> = {
    "BIGO LIVE": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/88/0a/e5/880ae53a-131f-de0a-b9e2-fecb52ec57f8/AppIcon-0-0-1x_U007epad-0-1-0-85-220.png/1200x630wa.jpg",
    "Poppo Live": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/f8/60/fa/f860fa6b-8855-cd9e-8ab2-cc4fac9937d1/AppIcon-0-0-1x_U007epad-0-1-0-85-220.png/1200x630wa.jpg",
    "Yalla": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/a2/00/9e/a2009e68-2d3c-b86e-0b56-2a53e2fadbb7/AppIcon-Yalla-0-0-1x_U007ephone-0-1-0-sRGB-85-220.png/1200x630wa.png",
    "SoulChill": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/cb/0b/b2/cb0bb2f6-b966-4d12-13d1-dcf509058aec/AppIcon-0-0-1x_U007ephone-0-1-0-85-220.png/1200x630wa.png",
    "SUGO": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/29/13/e8/2913e8bd-3106-6bd7-cd10-34366fae53ad/AppIcon-0-0-1x_U007emarketing-0-6-0-85-220.png/0x0ss-85.png",
    "Hala": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/5e/3a/08/5e3a0888-20ec-30b7-cc6d-cf1912a270cf/AppIcon-0-0-1x_U007epad-0-1-0-85-220.png/1200x630wa.png",
    "DiDO": "https://play-lh.googleusercontent.com/ghQqcMLz63G-DCXOFqcKzfh7QKIc0YZRaecjmztsOKsnZg42GlDU9oQSpWcJzGzIfUw9VNghMmyvm4A0uoKn=w240-h480",
    "YallaChat": "https://play-lh.googleusercontent.com/YAY-iboURsyUx6zsfahyhipS7Q139Zhx5IwShLjMPuJqZQJsya_DHvQlTbX-zkZAU7PaIWjT4V2ADGo7q4GYHQ=w240-h480",
    "Tango": "https://upload.wikimedia.org/wikipedia/commons/thumb/7/72/Tango_live_logo.svg/3840px-Tango_live_logo.svg.png",
    "YoYo": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/ab/60/d3/ab60d3fa-f86c-bb15-2967-061ebed071a7/AppIcon-1x_U007emarketing-0-6-0-0-0-85-220-0.png/1200x630wa.png",
    "StarChat": "https://is2-ssl.mzstatic.com/image/thumb/Purple116/v4/75/22/96/75229692-4ab2-40bc-3e2a-5038331bc7e5/AppIcon-0-0-1x_U007emarketing-0-0-0-7-0-0-sRGB-0-0-0-GLES2_U002c0-512MB-85-220-0-0.png/1200x630wa.png",
    "TopTop": "https://is1-ssl.mzstatic.com/image/thumb/Purple116/v4/0c/06/8f/0c068ff4-afca-2788-a3c4-603ca0f678dc/AppIcon-0-0-1x_U007emarketing-0-0-0-5-0-0-sRGB-0-0-0-GLES2_U002c0-512MB-85-220-0-0.png/1200x630wa.png",
    "Vone": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/e7/03/cb/e703cb2d-4133-a2c5-4592-45946e6de514/AppIcon-0-0-1x_U007epad-0-1-0-85-220.png/1200x630wa.png",
    "FunUp": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/ee/ea/66/eeea662a-fa8c-1a42-6326-abae8273656a/AppIcon-0-0-1x_U007ephone-0-1-0-85-220.png/1200x630wa.png",
    "Wyak": "https://is1-ssl.mzstatic.com/image/thumb/Purple126/v4/6e/62/3d/6e623d29-3c04-9f4e-564c-deab3752c3cc/AppIcon-0-0-1x_U007emarketing-0-2-0-85-220.png/1200x630wa.png",
    "MIGO Live": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/e5/b7/86/e5b786c3-9aa8-363a-2c25-a6970f524ad7/AppIcon-1x_U007ephone-0-1-0-0-85-220-0.png/1200x630wa.png",
    "Nimo TV": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/8e/58/73/8e587318-5da4-ca9a-db6d-8c5c547b2589/AppIcon-0-0-1x_U007emarketing-0-8-0-0-85-220.png/1200x630wa.png",
    "Hago": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/2f/5c/98/2f5c98a9-467a-816e-45f8-01b7873523a7/AppIcon-0-0-1x_U007ephone-0-1-0-0-85-220.png/1200x630wa.png",
    "Wakie": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/89/c0/02/89c00235-a234-94df-edbf-ddd50c37d074/AppIcon-0-0-1x_U007emarketing-0-6-0-0-85-220.png/1200x630wa.png",
    "Amar Lite": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/e4/16/3d/e4163d00-e3ce-a003-1ed5-56db2864b896/AppIcon-0-0-1x_U007epad-0-1-85-220.png/1200x630wa.png",
    "Asha Live": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/a9/7a/35/a97a35a9-ade6-739d-6b53-cfbd9b509f70/AppIcon-1x_U007ephone-0-1-0-sRGB-0-85-220-0.png/1200x630wa.png",
    "Likee": "https://is3-ssl.mzstatic.com/image/thumb/Purple112/v4/df/65/b6/df65b6e6-46a5-00ca-dcd7-31a6e1d3db6a/AppIcon-0-0-1x_U007emarketing-0-0-0-10-0-0-sRGB-0-0-0-GLES2_U002c0-512MB-85-220-0-0.png/1200x630wa.png",
    "LiveMe": "https://miro.medium.com/v2/resize%3Afit%3A1024/1%2ADbf9tERjqxY0kDnj4eEy0w.png",
    "JACO": "https://fastly.mwm-storage.mwmcdn.com/raw_files/d9b1ea4c-d3b9-4901-ad54-f4a0899f5a57",
    "MICO": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/8b/8c/d9/8b8cd992-d40c-f00a-fd75-845cae0e8f80/AppIcon-0-0-1x_U007emarketing-0-4-0-0-85-220.png/1200x630wa.png",
    "YouNow": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/46/35/b4/4635b420-de93-a8a1-8e02-c3c61c05dc59/AppIcon-0-0-1x_U007emarketing-0-8-0-0-85-220.png/1200x630wa.png",
    "Chamet": "https://dl.memuplay.com/new_market/img/com.hkfuliao.chamet.icon.2024-01-17-01-22-25.png",
    "StreamKar": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/9c/85/9f/9c859fae-bff1-788a-2fee-01021d181874/AppIcon-1x_U007emarketing-0-6-0-85-220-0.png/1200x630wa.png",
    "HelloYo": "https://is1-ssl.mzstatic.com/image/thumb/Purple126/v4/eb/2a/54/eb2a54b4-991e-8e3a-40c6-de2aff5613e6/AppIcon-0-0-1x_U007emarketing-0-0-0-6-0-0-sRGB-0-0-0-GLES2_U002c0-512MB-85-220-0-0.png/1200x630wa.png",
    "Taka": "https://img.utdstc.com/icon/b20/a8e/b20a8e77ccc60bd5757a2268982cc5e8f2a77373f4886f725a89c393c3716006:600",
    "Mango Live": "https://pic.bittopup.com/bitnews/1773631350501.jpg",
    "SUGO Lite": "https://dl.memuplay.com/new_market/img/com.fiya.android.icon.2024-07-10-17-51-41.png",
    "Peachat": "https://static.rustore.ru/imgproxy/nhe7uid3yBfLWIWFCo_2tJS3aP6niu8l2GVQS0Ox034/preset%3Avk_og_img/plain/https%3A/static.rustore.ru/2026/2/11/61/apk/2063694979/content/ICON/b20f550d-599d-49cd-bdb8-5f765bb9e834.jpeg%40webp",
    "Litmatch": "https://img.utdstc.com/icon/232/fa4/232fa466797e1198dc225c1475eea25fa207c4488ea9127c56744cc95479dbf3%3A600",
    "GOGO LIVE": "https://is3-ssl.mzstatic.com/image/thumb/Purple126/v4/4f/3b/fa/4f3bfa24-b790-6f66-793b-2ec2436ac534/AppIcon-0-0-1x_U007emarketing-0-0-0-5-0-0-sRGB-0-0-0-GLES2_U002c0-512MB-85-220-0-0.png/512x512bb.jpg",
    "Pota Live": "https://fastly.mwm-storage.mwmcdn.com/raw_files/a3b7164a-1737-43a1-8b00-44f77873af7d?format=webp&height=640",
    "Plamfy": "https://fastly.mwm-storage.mwmcdn.com/raw_files/722afdc5-c3e0-42ff-8a0c-ff51ac2636f8",
    "Hiya": "https://is1-ssl.mzstatic.com/image/thumb/Purple116/v4/9d/a0/cb/9da0cbe3-2fec-ae2e-7006-e88ed40ba3ed/AppIcon-0-0-1x_U007emarketing-0-0-0-5-0-0-sRGB-0-0-0-GLES2_U002c0-512MB-85-220-0-0.png/1200x630wa.png",
    "Yaahlan": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/d5/24/f5/d524f554-e51c-b884-1573-b4aac509fc3d/AppIcon-1x_U007emarketing-0-5-0-0-85-220-0.png/1200x630wa.png",
    "WePlay": "https://is1-ssl.mzstatic.com/image/thumb/Purple116/v4/e8/2f/61/e82f61a5-e4ae-6ac0-3603-f70a68ef013d/AppIcon-0-0-1x_U007emarketing-0-0-0-7-0-0-sRGB-0-0-0-GLES2_U002c0-512MB-85-220-0-0.png/1200x630wa.png",
    "Ahlan": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/97/90/45/979045ad-f927-4cca-79ab-1c2d4fe6b86a/AppIcon-0-0-1x_U007emarketing-0-6-0-0-sRGB-0-85-220.png/1200x630wa.png",
    "Saya": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/4c/50/28/4c502826-6482-0304-116e-f1e98b70a9e3/AppIcon-0-0-1x_U007epad-0-1-0-85-220.png/1200x630wa.png",
    "Junko": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/c6/e3/c2/c6e3c21a-45c2-2874-246d-4b48107b6c00/AppIcon-1x_U007emarketing-0-5-85-220-0.png/1200x630wa.png",
    "YoHo": "https://media.zid.store/34b13695-12b9-48e8-a540-4dd908e060da/e7ecc392-3c5f-45f2-88ed-41d08f97b73c.png",
    "Habi": "https://aslan.lol/uploads/service/44f3NcyrhdY4rrG91338611729196873_1471503.jpg",
    "Waki Star": "https://aslan.lol/uploads/service/3IrBIxzoHg6qAuW11428031776178050_7853480.jpeg",
    "Yami Star": "https://aslan.lol/uploads/service/1RTVwuNOXuOcl0637966131776369803_2306173.png",
    "Amar": "https://aslan.lol/uploads/service/c25kuZ2xsiLYXsm98288081735917667_6811417.jpg",
    "Layla": "https://aslan.lol/uploads/service/QQFfaXpaeqJFr9653466541716295707_2597725.jpg",
    "Waha": "https://aslan.lol/uploads/service/iINPOk0PH77q51a85871331706908760_5519572.jpeg",
    "Rooh": "https://aslan.lol/uploads/service/pu69DBH8d5FUIAY40403761766242480_8983890.jpeg",
    "Dana": "https://aslan.lol/uploads/service/p3rZZsXw5XMU1wG47929061763986238_1041178.jpg",
    "4Fun": "https://aslan.lol/uploads/service/9i4Pcnmydz26wa890225621694432370_8526367.jpeg",
    "Qahwat Al Arab": "https://play-lh.googleusercontent.com/W2H9wes9EYj-bkH3Bw5vpfklSm1ehzZ3BRzPFNgmoE2xbP-3-kKJckx_AbLojxm4mmSQ2l7hLbCtuxq5Cl0X=w240-h480",
    "HATO": "https://play-lh.googleusercontent.com/vv_Q3SpQO5wVbsds2-WE3jjsT0Tc-M6aIm9b7GXjmkUbh6juPMfNxJYK41-U99LtO2jQrtCpl01alNaBAy1F_g=w240-h480",
    "Timo Club": "https://play-lh.googleusercontent.com/JfthXuB8mqaY-N2CN6zA1n94Ti5tHWYbRcTpp9U_8i7EXsWHTTf2toHn8l0fSuyFBTvsnVPjPjEGsF9-b3fC=w240-h480",
    "LivU": "https://play-lh.googleusercontent.com/CM2ukI9O7tsAIIQ7pqT7Azn_YQKY6WVp3D84z5L7IANxP0QBf4lXx9e1dnVc1_bAI6K0vpWqcT9gaXNIXrWLzQ=w240-h480",
    "Azar": "https://play-lh.googleusercontent.com/GfgLRTewZ9-xBUCTxJSDdObbVEaQ9YnVPkbfy9KpqD6F0ueKWGuTQYQcjbIBgcu1C-K0qIhYwXvzqAhGWw=w240-h480",
    "BuzzCast": "https://play-lh.googleusercontent.com/_l6D_7UScwuYnEKxsAyuwHfcmkbjxi1Qd4uhE_BgpuT6nzDF_84npRopB6jc6ACJTKpYtvoN4nqGiPfmbJzg=w240-h480",
    "OmeTV": "https://play-lh.googleusercontent.com/wKHibL8GcGM3vwlUwAEBDP27UJw9DCCrcKW2Bugc09x6xDDISqLqkC2WxfOAigZulpJoHn3oq899xlpE3NhuBg=w240-h480",
    "Twitch": "https://play-lh.googleusercontent.com/ii5k3zcHiswGTgLkaQJDUm_nVBR_mo8u_M2M7oPWYuQWm8aviaSLd_ldf8PO_U1-lOdVLzZ6DARs_UxMG9sL=w240-h480",
    "Ligo Live": "https://aslan.lol/uploads/service/mTQOKSdtOIpU3DM29383321692959883_2218192.jpeg",
    "StarMaker": "https://aslan.lol/uploads/service/Q2JLYzqHHRK1QZJ41411591706913913_6168667.png",
    "SoulStar": "https://aslan.lol/uploads/service/YsHu6OytW2EtnnW90681271738003502_9503116.jpg",
    "PotaLive": "https://aslan.lol/uploads/service/YOericjzncZx3YI88453991767872455_4458740.png",
    "TikTok LIVE": "https://play-lh.googleusercontent.com/2o7iuqPe-0msP3DvNhzoOgNo4eZ6GkL_RtGVeKyBn5UBQAW5cw-GW5V3wDOHB1yTQuqWzrFLFOv2u4_5ea1uhg=w240-h480",
    "Tiki": "https://play-lh.googleusercontent.com/6GhudAMgbdIOXg2wNda9R0xtp3THom7n0vO48ZpF6m7UYrMNxt0miUF8kbaIBL7rE-6bwQ6nOH09MUG9bdz5QOE=w240-h480",
    "Minichat": "https://play-lh.googleusercontent.com/JkPn_Px-pLRf36Q_P0zWxrMAxp0VM-dfLPjmZnDVleaKxrG3fgBWHMmpIQahJdstAmpESvbWOtTIgp5-1c27gzo=w240-h480",
    "ChillChat": "https://play-lh.googleusercontent.com/8w9Ype_aF_PIa31rVfSV0O9c5CZJp9RiSkKWnNdOvZKRp6VSeZzrgejdTPYMC7-46RB6Pb8FzwSQTH8r5AHr=w240-h480",
    "MeetMe": "https://play-lh.googleusercontent.com/timZGctUBFh09V6LFxYLpOJvfQHi1J-0td_7FAUzAAFAuxoSYQ0FW3NeNGw3dbWky0AZCExQyRlReZiy5-pg=w240-h480",
    "Gem Space": "https://play-lh.googleusercontent.com/UAvProivIQLALkB9xUSd7WH5hUBty_xIy7Z_qrcbhcKA-A6K811JgKPVr6ne_I8jCvXAVeHtyLGu8TQv7T9eBA=w240-h480",
    "PandaLive": "https://play-lh.googleusercontent.com/HdFQmHog_nhbKJKqnxhyBVDoFeWGDSc5k6Tm_jynSQLvOJ_JQxyRq1otzFK26oTAv5_jz7luQ9vPgD6Sv7nrUw=w240-h480",
    "Xena Live": "https://play-lh.googleusercontent.com/4nlW3UjzWlyTcD_20H8SWWefoNgonQvp2MsODMu9KQITlJdcRS-oMsIgXqGYsgRLrtb-AzTu52wmjKIK55kuvQ=w240-h480",
    "Yalla Ludo": "https://play-lh.googleusercontent.com/_B8WTUQVNhy4frnK0ekTvxNUpYDL-HYfeJvM8jo7Zw58N-RoAWD2gC4ksVp5KDNdtiYDGBMo3DVBo8bcBkxBLw=w240-h480",
    "Hawa": "https://aslan.lol/uploads/service/2fDSh9XlH1Qx8oa42606961679086513_7346106.png",
    "SuperLive": "https://aslan.lol/uploads/service/1IPf7egeJx8j8ZN15284501685226358_2771893.png",
    "Timo": "https://play-lh.googleusercontent.com/YEY8E2urQyB7PctD5YyZLa6TFqcHcI-7uUL_jZTfGOgKkxSSGUBbzhfZ7fezeS2eY1a2wQhol-9GSXir8-2jfQ=w240-h480",
    "Nozy": "https://play-lh.googleusercontent.com/uoD1KYT03lgaEcmBhJF6Of5SkidNSM3_PnTcCpSVavXGgNARuMwDeUV0XUnf4IOe-M_nuPmETbt3dLncdENKiko=w240-h480",
    "Veego": "https://play-lh.googleusercontent.com/fNfvUhtEdNNuRlNaLHuP2SqQgg1weCUpo2qTv_OADlHnKTVSK8Ll85MAnek8q4LaRqc=w240-h480",
    "Vava.chat": "https://play-lh.googleusercontent.com/mPl1kTMtPTioFvQr2wGvk_IAKZ27abE1-I6bxVMPTfE0ocpYkSQphE4OYHuLAY8ImhrY9xC8BvVcNpdVJmAt=w240-h480",
    "Crush Live": "https://play-lh.googleusercontent.com/898b3HLokGj9svtpXoi2NEKr6nufoNy4Kp47bE9wIpngmSWNa2GS9QmpDUKkTUilWfO0Pq6j2-uCA8Jv454zpQ=w240-h480",
    "HalaMe": "https://play-lh.googleusercontent.com/k4KYRVR9TOQyKojcP9WYPX59nmGZ8SPMPwdUA7hM0cm1atGuDdbjt-0vGHbvdrhhPh9F1jNE6lFqj2h2KxUz98k=w240-h480",
    "Yoki": "https://play-lh.googleusercontent.com/kNQLezc9B2pWleso7Ixf_aRxOm_YFWtH-Cmu1mGuNbqO9AmWjM9TyYDmj9NViV171ep2r_C-KOjCvTf2QdtSLA=w240-h480",
    "Wafa Ludo": "https://play-lh.googleusercontent.com/_sckXqU_qJp9nSKjxdat3_m9P32yaj_XdZkHmXQOm4-iv9rnBPkSYbyHyXFo-nE5TS6m6UFMRZgVl-i_vqnV=w240-h480",
    "Juno": "https://play-lh.googleusercontent.com/tffWZ_XjRdOcgYqFqrQlP4n2A-d4PLJ_Us6bR6z3iQCak0a-p12RfaAeF0LAvxphp4mKZ-7GcPWdR6Y7gfN6=w240-h480",
    "NiuChat": "https://play-lh.googleusercontent.com/N8D14DoxStLb5JpRCZ2wNmowz-YX7uEFGfwGlvElYXSsPLk6I-u1SSlLt4jA62b8YnUOe1Pb_zk8aasEM3KkRw=w240-h480",
    "Waky Pro": "https://play-lh.googleusercontent.com/rHg2dRsUBbzgCsre75mTgNXzAXAw_Y6dfRtMoQ6D679lKCQRzEKnAYYADQ1Qh8I7T28WxgrSJ5cK8fSeeeNZ=w240-h480",
    "Sohha": "https://play-lh.googleusercontent.com/96AEuHV2J_Q-XTBXtJDWN7a4KrnogsRT-20A9gEn8WOgSWDylTp4Hca_NjJnrUL7gvzjjKKxnbVHcWFfmlqV=w240-h480",
    "TanChat": "https://play-lh.googleusercontent.com/tpgYrTc5BEPHkTIiQIZPi9JzwGOo9IhfoVDOnhRoaeIoM1gaG1ouVFCUdHiOIN8-_Fr4CbTdSSAXcJctH-ekvg=w240-h480",
    "Spark Live": "https://play-lh.googleusercontent.com/GnumAAcM5pngt8E7wbdmeUcqiyhQRC3dJZh7iKAPRUcyM3x46K4-e5u_cd-ONoFNobH1NY_B_30kMmMREi35OQ=w240-h480",
    "Smule": "https://play-lh.googleusercontent.com/Utd6tTtOeFyUgCditoIWQAx05T3V-QmAEit64ksdx0HnQ9SS4MeifkC8SVBRxm4QLjvpscr7zp1t-apYP6S21w=w240-h480",
    "Mekan": "https://play-lh.googleusercontent.com/mYGo4i6ZJXs_GxPYthVbuFRLofndcFORlnYpbUQgogyli4wGdz3wURdsPRr9EdzkdcBwkBiDS9BVMOksETZ=w240-h480",
    "Haza": "https://play-lh.googleusercontent.com/uCcIHgj_nUCqFBafg7e-HTaaJ20iLLfpNUAOFiEBBSmOVhutOh6xw4FdQ-Ivh4_6GnxW6tQT-qkUWfo23WasL0A=w240-h480",
    "Fomi Party": "https://play-lh.googleusercontent.com/THm_8jHdAWYUVGd3ZfIhHRIyLH6mpqN0UzI3ZC-qTLyt8F50AvqocBMpU-Dbfw8kCKzWStDZu8nYyjj2txiO7g=w240-h480",
    "Diya": "https://play-lh.googleusercontent.com/N-p3OGiFTb0DMAVAW5WFhuanESNQWBQ3ShJJNxPKwjc3FXDzhMBFOzZ3XZ17iXSJb93hixFla-3G_zvI-vgxbqI=w240-h480",
    "Timo Lite": "https://play-lh.googleusercontent.com/-7Zgi4UEq883GFsKaQwX-jlGWIuyZJkY-DSXNfT0OEsawx8_i5HJOGEISWOpEteLCR1Qr0raJ9UF0LX1VUHX1Jw=w240-h480",
    "TakaLite": "https://play-lh.googleusercontent.com/MVQ8cKVY_xX73Wb4uQNURpaQ5MXNsakqOKKL_f8oKscbIEDrklBnNtDQgk3FHwxXU5oCnNmaBu6_E0JpsE4pnA=w240-h480",
    "Migu": "https://play-lh.googleusercontent.com/mI1D7rug1KKJAns2k9mQGQih3vK7B32DIgpU8PwaaVmPN0EMzKGG8zKCGlyCqJcbuBXZQMq9Q3jBOuARYv0d-g=w240-h480",
    "SK Lite": "https://play-lh.googleusercontent.com/TR_wZeOUFl42qQcBifKGKEZ5aDAigUSCdRKeLNCWkcGCdz2hxVLmTXyS42BXidfiYVVvvwy2gliexyUG5xdgGZk=w240-h480",
    "PopUp": "https://play-lh.googleusercontent.com/xdobEMsAey1PzgkmGnNi_WqU8dznlsYm_JFHacjkNQRmq_kqeiH5QrtIbk4ylPG5WmR77dCMIdaDVqAfQq_PdQ=w240-h480",
    "Kiko": "https://play-lh.googleusercontent.com/kYqsklW4fkVHTqoxDmwUYlKQB9lH2OcF8pXCqbD8mp1BPSajsJaV22s7X4mYfX9yvFaHkVYhbx8znPDhYeXvsA=w240-h480",
    "Tigo Live": "https://play-lh.googleusercontent.com/yiEnrznwmp85bkn6tkiuUAHM1XisE07XBqhjNlldPTeQGCq5K6jTWLDy9KtG2XuXlp7l0kRhGBH8w5p00cOVdsA=w240-h480",
    "Koko": "https://play-lh.googleusercontent.com/MVQ8cKVY_xX73Wb4uQNURpaQ5MXNsakqOKKL_f8oKscbIEDrklBnNtDQgk3FHwxXU5oCnNmaBu6_E0JpsE4pnA=w240-h480",
    "Wigo Live": "https://play-lh.googleusercontent.com/fwMSEZYKqRTubZ_XM1JK8C1gNpw0z2ehvN6g5kjfyLWkKFWFY8I1GxwS2HyIcry402BofycdClCQgZAMViCs-Q=w240-h480",
    "Spoon": "https://play-lh.googleusercontent.com/MyIESrFI_CiaGGDDFunBqwLEmKMYq9oUHCa9pLQf2QThy0JJsv8EOTI5PRKlH6dozWHEjKr34sR5zhGD7bN-KA=w240-h480",
    "BIBO": "https://play-lh.googleusercontent.com/pcsb/AEecpha1AxJ191dMi52jZ5gILApl04PXhRYEz3Lc9GpNxTpWBwtXLinB5StRKvUpsxtHfJVNdZYhqKKkfjG7o3iHggt6_9hCWJ0=w240-h480",
    "Catchii": "https://play-lh.googleusercontent.com/hiGm7IsH1bVqFMzSm14UNzHVlBiH6hSAMA0ywONXQGKaHLB1mjRpViCWkSDuNZYX35BIr60tMVWpnb3ZsiVZFg=w240-h480",
    "Chatna": "https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/53/01/9c/53019c3c-af80-445f-a410-64dd0211bf49/AppIcon-0-0-1x_U007ephone-0-11-0-85-220.png/1200x630wa.png",
    "Uplive": "https://img.tw.my-best.com/product_images/3c60708d536a6f14bc610d3cb65220ea.png?fit=clip&h=800&ixlib=rails-4.3.1&lossless=0&q=70&s=aaf9b25ad058a9bf9e35f25f15966d2f&w=800",
    "Hakuna": "https://prcdn.freetls.fastly.net/release_image/46978/92/46978-92-dd88c770edd886ed955313f54f1b4bda-1703x1709.png?auto=webp&fit=bounds&format=jpeg&height=1350&quality=85%2C65&width=1950",
  };

  async function importLiveAppCatalog(): Promise<boolean> {
    let success = false;
    if (!user || profile?.role !== "admin") { setError("هذه العملية متاحة للإدارة فقط."); return false; }
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return false; }
    setBusy(true); setError(""); setNotice("");
    try {
      for (const [name, currencyType] of liveAppCatalog) {
        const serviceId = "live-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        const serviceRef = doc(db, "services", serviceId);
        const oldSnap = await getDoc(serviceRef);
        const oldData = oldSnap.exists() ? oldSnap.data() : null;
        const wasImportedWithDemoPrice = oldData?.sourceCatalog === "live-apps" && oldData?.pricingNote === "47.3 TRY لكل 1000 وحدة؛ الحد الأدنى للطلب 500 TRY";
        const hasExistingAdminPrice = !!oldData && Number(oldData.price) > 0 && !wasImportedWithDemoPrice;
        const isNotRechargeable = currencyType === "غير قابل للشحن";
        await setDoc(serviceRef, {
          name: name + (isNotRechargeable ? " — غير قابل للشحن المباشر" : " — شحن " + currencyType),
          category: "تطبيقات بث ومحادثة",
          imageUrl: liveAppImageUrls[name] ?? (name === "Mimi" || name === "Muhabbo" ? "" : oldData?.imageUrl ?? ""),
          catalogVisible: true,
          packageQuantity: oldData?.packageQuantity ?? 1000,
          price: hasExistingAdminPrice && !isNotRechargeable ? Number(oldData.price) : 0,
          currency: hasExistingAdminPrice ? (oldData.currency ?? "TRY") : "TRY",
          enabled: hasExistingAdminPrice && !isNotRechargeable ? (oldData.enabled === true) : false,
          minimumOrderAmount: oldData?.minimumOrderAmount ?? 1,
          pricingNote: isNotRechargeable ? "لا توجد خدمة شحن خارجي مؤكدة أو التطبيق متوقف؛ العرض للمعرفة فقط ولا يمكن الطلب." : hasExistingAdminPrice ? (oldData.pricingNote ?? "سعر محفوظ من إعداد الإدارة") : "بانتظار تأكيد المورّد وسعر الباقة وطريقة الشحن؛ الخدمة غير مفعّلة للبيع حالياً.",
          fulfillment: "manual",
          sourceCatalog: "live-apps",
          updatedAt: serverTimestamp()
        }, { merge: true });
      }
      for (const legacyId of ["live-yalla-ludo", "live-pota-live"]) {
        const legacyRef = doc(db, "services", legacyId);
        const legacySnap = await getDoc(legacyRef);
        if (legacySnap.exists()) await updateDoc(legacyRef, { enabled: false, catalogVisible: false, category: "مؤرشف - إزالة تكرار" });
      }
      success = true;
      setNotice(`تم استيراد ${liveAppCatalog.length} تطبيقاً إلى كتالوج العملاء، وربط ${liveAppCatalog.filter(([name]) => !!liveAppImageUrls[name]).length} صورة حقيقية من مصادر التطبيقات. ستظهر الخدمات غير المسعّرة للعميل بحالة غير متاحة حالياً، ولن يمكن طلبها حتى تفعيلها بعد التحقق من السعر والمورّد.`);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذرت إضافة كتالوج التطبيقات"); }
    finally { setBusy(false); }
    return success;
  }
  const gameTopUpCatalog: Array<[string, string]> = [
    ["PUBG MOBILE", "UC"],
    ["PUBG MOBILE KR", "UC"],
    ["PUBG MOBILE VN", "UC"],
    ["PUBG MOBILE Taiwan", "UC"],
    ["PUBG NEW STATE", "NC"],
    ["Free Fire", "Diamonds"],
    ["Free Fire MAX", "Diamonds"],
    ["Mobile Legends: Bang Bang", "Diamonds"],
    ["Mobile Legends Adventure", "Diamonds"],
    ["Call of Duty Mobile", "CP"],
    ["Roblox", "Robux"],
    ["Standoff 2", "Gold"],
    ["Blood Strike", "Gold"],
    ["Arena Breakout", "Bonds"],
    ["Delta Force", "Delta Coins"],
    ["Honor of Kings", "Tokens"],
    ["League of Legends: Wild Rift", "Wild Cores"],
    ["Brawl Stars", "Gems"],
    ["Clash of Clans", "Gems"],
    ["Clash Royale", "Gems"],
    ["Genshin Impact", "Genesis Crystals"],
    ["Honkai: Star Rail", "Oneiric Shards"],
    ["Zenless Zone Zero", "Monochrome"],
    ["Honkai Impact 3rd", "Crystals"],
    ["Wuthering Waves", "Lunites"],
    ["Tower of Fantasy", "Tanium"],
    ["AFK Journey", "Dragon Crystals"],
    ["RAID: Shadow Legends", "Gems"],
    ["Rise of Kingdoms", "Gems"],
    ["Lords Mobile", "Gems"],
    ["Evony: The King's Return", "Gems"],
    ["Whiteout Survival", "Gems"],
    ["Kingshot", "Gems"],
    ["Last War: Survival Game", "Gems"],
    ["Top War: Battle Game", "Diamonds"],
    ["State of Survival", "Biocaps"],
    ["Last Z: Survival Shooter", "Diamonds"],
    ["War Robots", "Gold"],
    ["World of Tanks Blitz", "Gold"],
    ["War Thunder Mobile", "Golden Eagles"],
    ["eFootball", "Coins"],
    ["EA SPORTS FC Mobile", "FC Points"],
    ["Dream League Soccer", "Coins"],
    ["8 Ball Pool", "Coins"],
    ["Carrom Pool", "Coins"],
    ["101 Okey Plus", "Chips"],
    ["Yalla Ludo", "Gold"],
    ["Coin Master", "Spins"],
    ["MONOPOLY GO!", "Dice"],
    ["Pokémon GO", "PokéCoins"],
    ["Minecraft", "Minecoins"],
    ["Candy Crush Saga", "Gold Bars"],
    ["Royal Match", "Coins"],
    ["Gossip Harbor", "Energy/Coins"],
    ["Township", "Cash"],
    ["Homescapes", "Coins"],
    ["Gardenscapes", "Coins"],
    ["Dragon Ball Legends", "Chrono Crystals"],
    ["AFK Arena", "Diamonds"],
    ["Fortnite", "V-Bucks"],
    ["Stumble Guys", "Gems"],
    ["Among Us", "Stars"],
    ["Identity V", "Echoes"],
    ["LifeAfter", "Credits"],
    ["逆水寒手游 (Justice Mobile)", "Jade"],
    ["Sky: Children of the Light", "Candles"],
    ["Undawn", "RC"],
    ["Black Desert Mobile", "Black Pearls"],
    ["Summoners War", "Crystals"],
    ["Summoners War: Chronicles", "Crystals"],
    ["Mobile Royale", "Gems"],
    ["Call of Dragons", "Gems"],
    ["Viking Rise", "Gems"],
    ["Age of Origins", "Gold"],
    ["Puzzles & Survival", "Diamonds"],
    ["Puzzles & Chaos", "Diamonds"],
    ["Guns of Glory", "Diamonds"],
    ["King of Avalon", "Diamonds"],
    ["Stormshot", "Diamonds"],
    ["Mafia City", "Gold"],
    ["The Grand Mafia", "Gold"],
    ["Warpath", "Gold"],
    ["Doomsday: Last Survivors", "Gems"],
    ["Top Heroes", "Gems"],
    ["Legend of Mushroom", "Diamonds"],
    ["Watcher of Realms", "Diamonds"],
    ["Dragonheir: Silent Gods", "Dragon Crystals"],
    ["MU ORIGIN 3", "Diamonds"],
    ["Ragnarok Origin", "Nyan Berry"],
    ["Ragnarok X: Next Generation", "Nyan Berry"],
    ["Dragon Raja", "Coupons"],
    ["MIR4", "Gold"],
    ["Ni no Kuni: Cross Worlds", "Territe"],
    ["Albion Online", "Gold"],
    ["Old School RuneScape", "Bonds"],
    ["RuneScape", "RuneCoins"],
    ["Warframe", "Platinum"],
    ["Asphalt Legends", "Tokens"],
    ["CarX Street", "Coins"],
    ["Car Parking Multiplayer", "Coins"],
    ["Chess.com", "Membership"],
    ["Top Eleven", "Tokens"],
    ["EA SPORTS FC Tactical", "Points"],
    ["MLB 9 Innings", "Stars"],
    ["eFootball CHAMPION SQUADS", "Coins"],
    ["Madden NFL  Mobile", "Cash"],
    ["NBA 2K Mobile", "Coins"],
    ["Golf Clash", "Gems"],
    ["World of Kings", "Diamonds"],
    ["Dragon City", "Gems"],
    ["Monster Legends", "Gems"],
    ["Empires & Puzzles", "Gems"],
    ["Lords & Knights", "Gold"],
    ["Forge of Empires", "Diamonds"],
    ["Big Farm: Mobile Harvest", "Diamonds"],
    ["Klondike Adventures", "Emeralds"],
    ["Family Island", "Rubies"],
    ["Travel Town", "Energy"],
    ["Match Masters", "Coins"],
    ["Royal Kingdom", "Coins"],
    ["Hay Day", "Diamonds"],
    ["FarmVille 3", "Gems"],
    ["Design Home", "Diamonds"],
    ["Project Makeover", "Cash"],
    ["June's Journey", "Diamonds"],
    ["Seekers Notes", "Rubies"],
    ["Fishdom", "Diamonds"],
    ["Toon Blast", "Coins"],
    ["Angry Birds 2", "Gems"],
    ["Hill Climb Racing 2", "Gems"],
    ["Geometry Dash", "Coins"],
    ["Toca Boca World", "In-app packs"],
    ["PK XD", "Gems"],
    ["Avakin Life", "Coins"],
    ["IMVU", "Credits"],
    ["ZEPETO", "ZEM"],
    ["Play Together", "Gems"],
    ["HAGO", "Coins"]
  ];

  const gameTopUpImageUrls: Record<string, string> = {
    "PUBG MOBILE": "https://play-lh.googleusercontent.com/Se7jR6A5R0Mk9ClaIguf46yi2K3k32JsqKb3gAtrktIh3JwnFfxrQRmG9GLvdMpbxbMrReUOxzDkStxGxNo-5Q=w240-h480",
    "Free Fire": "https://play-lh.googleusercontent.com/hnnIRd5AAf7T2gWzwki00aA9aWMX9JUbr8N42WjGqSVEq36Ey5_T0GCvyekeBkn_rSknR3vXvF4zTkZh4j-KRw=w240-h480",
    "Roblox": "https://play-lh.googleusercontent.com/QqZj22aXblAyYDxLQw-Gg0ycW0QkKhrDnwqgERZU9BMRXZnMlgXfq-94sikG5mEpt_I0lzZxcUzfLblmQgwYzUE=w240-h480",
    "Clash Royale": "https://play-lh.googleusercontent.com/z0rspJKftanEI7MA4WOdypbaaHfeKy4UjoawRGKf4Ys3v6LrrcleZWOfms7XK-J33Oqyfm3DlFd4Z_eKWafVFg=w240-h480",
    "Standoff 2": "https://play-lh.googleusercontent.com/ZkqAnO0IfcLGSln-tZfFXSrnUPs9aOrjBokhHB6BIEv6_UCfdQISbGnQztK80ceCZ915U3Pkj-ZeLH9xTVUzFw=w240-h480",
    "Clash of Clans": "https://play-lh.googleusercontent.com/gX_sXesdzLc9C4tancLSiJKZom_gLi7Uc5cMfaC-zaY0gvFbXV_DTRZFNqlVx6USMWkqglYgr-k0NeaUq5zE=w240-h480",
    "Call of Duty Mobile": "https://play-lh.googleusercontent.com/cKXlbU72_2wSXdjcD_zPWED3EVaaOQVqqHgiA9JoRQMprYen49arNUMTngcRc9UWLnv-ANT9gyQBDQpvAn61lg=w240-h480",
    "Mobile Legends: Bang Bang": "https://play-lh.googleusercontent.com/r3VU-78TGaJWewvEll8oNl0SF-ESsOiS--jQkdcSOSblzu9fY0j3xWA49pIjsGXOfheldafcPQHV_eegp_Z-MQ=w240-h480",
    "Genshin Impact": "https://play-lh.googleusercontent.com/YQqyKaXX-63krqsfIzUEJWUWLINxcb5tbS6QVySdxbS7eZV7YB2dUjUvX27xA0TIGtfxQ5v-tQjwlT5tTB-O=w240-h480",
    "Yalla Ludo": liveAppImageUrls["Yalla Ludo"] ?? ""
  };

  const telecomUtilityCatalog: Array<{ id: string; name: string; category: string; currency: string; serviceFee: number; price?: number; packageQuantity?: number }> = [
    // Turkey mobile operators: prepaid credit and postpaid invoice are separate services.
    { id: "tr-turkcell-prepaid", name: "Turkcell — شحن رصيد وباقات مسبقة الدفع", category: "شحن رصيد الهاتف - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-turk-telekom-prepaid", name: "Türk Telekom Mobil — شحن رصيد وباقات مسبقة الدفع", category: "شحن رصيد الهاتف - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-vodafone-prepaid", name: "Vodafone Türkiye — شحن رصيد وباقات مسبقة الدفع", category: "شحن رصيد الهاتف - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "sy-syriatel-prepaid", name: "Syriatel — شحن رصيد وباقات مسبقة الدفع", category: "شحن رصيد الهاتف - سوريا", currency: "SYP", serviceFee: 300 },
    { id: "sy-mtn-prepaid", name: "MTN Syria — شحن رصيد (مرحلة انتقالية)", category: "شحن رصيد الهاتف - سوريا", currency: "SYP", serviceFee: 300 },

    // Turkey electricity distributors. No generic duplicate service: choose the distributor printed on the bill.
    { id: "tr-electricity-bedas", name: "كهرباء BEDAŞ — إسطنبول الأوروبية", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-ayedas", name: "كهرباء AYEDAŞ — إسطنبول الآسيوية", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-baskent", name: "كهرباء Başkent EDAŞ — أنقرة ومناطقها", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-toroslar", name: "كهرباء Toroslar EDAŞ — مرسين وأضنة وهاتاي", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-gediz", name: "كهرباء Gediz Elektrik — إزمير ومانيسا", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-aydem", name: "كهرباء Aydem — دنيزلي وأيدين وموغلا", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-aras", name: "كهرباء Aras EDAŞ — شرق الأناضول", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-dicle", name: "كهرباء Dicle EDAŞ — جنوب شرق تركيا", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-firat", name: "كهرباء Aksa Fırat — إيلازيغ وملاطيا وبينغول وتونجلي", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-akdeniz", name: "كهرباء CK Akdeniz — أنطاليا وبوردور وإسبرطة", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-uludag", name: "كهرباء Uludağ — بورصة وباليكسير ويالوفا وجناق قلعة", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-electricity-yepas", name: "كهرباء Yeşilırmak — سامسون وتوكات وأوردو وأماسيا", category: "فواتير الكهرباء - تركيا", currency: "TRY", serviceFee: 75 },

    // Turkey water authorities.
    { id: "tr-water-iski", name: "مياه İSKİ — إسطنبول", category: "فواتير المياه - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-water-aski", name: "مياه ASKİ — أنقرة", category: "فواتير المياه - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-water-izsu", name: "مياه İZSU — إزمير", category: "فواتير المياه - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-water-buski", name: "مياه BUSKİ — بورصة", category: "فواتير المياه - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-water-hatsu", name: "مياه HATSU — هاتاي", category: "فواتير المياه - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-water-gaski", name: "مياه GASKİ — غازي عنتاب", category: "فواتير المياه - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-water-isu", name: "مياه İSU — كوجالي", category: "فواتير المياه - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-water-asat", name: "مياه ASAT — أنطاليا", category: "فواتير المياه - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-water-aski-aydin", name: "مياه ASKİ — أيدن", category: "فواتير المياه - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-water-saski", name: "مياه SASKİ — صقاريا", category: "فواتير المياه - تركيا", currency: "TRY", serviceFee: 75 },

    // Turkey mobile, fixed-line and home internet invoices.
    { id: "tr-phone-turkcell", name: "فاتورة خط Turkcell المفوتر", category: "فواتير الهاتف والإنترنت - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-phone-turk-telekom", name: "فاتورة خط Türk Telekom Mobil", category: "فواتير الهاتف والإنترنت - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-phone-vodafone", name: "فاتورة خط Vodafone Türkiye", category: "فواتير الهاتف والإنترنت - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-landline-turk-telekom", name: "فاتورة الهاتف الأرضي Türk Telekom", category: "فواتير الهاتف والإنترنت - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-internet-ttnet", name: "إنترنت TTNET / Türk Telekom Ev İnterneti", category: "فواتير الهاتف والإنترنت - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-internet-superonline", name: "إنترنت Turkcell Superonline", category: "فواتير الهاتف والإنترنت - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-internet-vodafone-net", name: "إنترنت Vodafone Net", category: "فواتير الهاتف والإنترنت - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-internet-turksat", name: "إنترنت Türksat Kablo", category: "فواتير الهاتف والإنترنت - تركيا", currency: "TRY", serviceFee: 75 },
    { id: "tr-internet-turknet", name: "إنترنت TurkNet", category: "فواتير الهاتف والإنترنت - تركيا", currency: "TRY", serviceFee: 75 },

    // Syria: provider names are confirmed; bill settlement remains manual until provider access is contracted.
    { id: "sy-electricity", name: "فاتورة الكهرباء — الشركة العامة للكهرباء حسب المحافظة", category: "فواتير الكهرباء - سوريا", currency: "SYP", serviceFee: 300 },
    { id: "sy-water", name: "فاتورة المياه — مؤسسة المياه حسب المحافظة", category: "فواتير المياه - سوريا", currency: "SYP", serviceFee: 300 },
    { id: "sy-landline", name: "فاتورة الهاتف الأرضي — السورية للاتصالات", category: "فواتير الهاتف والإنترنت - سوريا", currency: "SYP", serviceFee: 300 },
    { id: "sy-internet-adsl", name: "فاتورة الإنترنت ADSL — السورية للاتصالات", category: "فواتير الهاتف والإنترنت - سوريا", currency: "SYP", serviceFee: 300 },
    { id: "sy-syriatel-bill", name: "فاتورة خط Syriatel المفوتر", category: "فواتير الهاتف والإنترنت - سوريا", currency: "SYP", serviceFee: 300 },
    { id: "sy-mtn-bill", name: "فاتورة خط MTN Syria (مرحلة انتقالية)", category: "فواتير الهاتف والإنترنت - سوريا", currency: "SYP", serviceFee: 300 },

    // Zain Jordan: published prepaid internet bundles (JOD; promotional prices/eligibility can change).
    { id: "jo-zain-500mb-30d", name: "زين الأردن — 500MB / 30 يوم", category: "باقات زين - الأردن", currency: "JOD", price: 2, serviceFee: 4, packageQuantity: 1 },
    { id: "jo-zain-40gb-30d", name: "زين الأردن — 40GB / 30 يوم (عرض أول 3 اشتراكات)", category: "باقات زين - الأردن", currency: "JOD", price: 4, serviceFee: 4, packageQuantity: 1 },
    { id: "jo-zain-120gb-30d", name: "زين الأردن — 120GB / 30 يوم (عرض أول 3 اشتراكات)", category: "باقات زين - الأردن", currency: "JOD", price: 5.5, serviceFee: 4, packageQuantity: 1 },
    { id: "jo-zain-250gb-5g-30d", name: "زين الأردن — 5G 250GB / 30 يوم", category: "باقات زين - الأردن", currency: "JOD", price: 10, serviceFee: 4, packageQuantity: 1 },
    { id: "jo-zain-500gb-60d", name: "زين الأردن — 500GB / 60 يوم (عرض أول 3 اشتراكات)", category: "باقات زين - الأردن", currency: "JOD", price: 8.5, serviceFee: 4, packageQuantity: 1 },
    { id: "jo-zain-700gb-30d", name: "زين الأردن — 700GB / 30 يوم (عرض أول 3 اشتراكات)", category: "باقات زين - الأردن", currency: "JOD", price: 9.5, serviceFee: 4, packageQuantity: 1 },
    { id: "jo-zain-500gb-5g-30d", name: "زين الأردن — 5G 500GB / 30 يوم", category: "باقات زين - الأردن", currency: "JOD", price: 12, serviceFee: 4, packageQuantity: 1 },
    // Zain Iraq: official KAFOO bundle prices in IQD; 4,000 IQD platform fee is added separately.
    { id: "iq-zain-kafoo-10", name: "زين العراق — KAFOO 10", category: "باقات زين - العراق", currency: "IQD", price: 25000, serviceFee: 4000, packageQuantity: 1 },
    { id: "iq-zain-kafoo-15", name: "زين العراق — KAFOO 15", category: "باقات زين - العراق", currency: "IQD", price: 45000, serviceFee: 4000, packageQuantity: 1 },
    { id: "iq-zain-kafoo-18", name: "زين العراق — KAFOO 18", category: "باقات زين - العراق", currency: "IQD", price: 50000, serviceFee: 4000, packageQuantity: 1 },
    { id: "iq-zain-kafoo-20", name: "زين العراق — KAFOO 20", category: "باقات زين - العراق", currency: "IQD", price: 60000, serviceFee: 4000, packageQuantity: 1 },
    { id: "iq-zain-kafoo-25", name: "زين العراق — KAFOO 25", category: "باقات زين - العراق", currency: "IQD", price: 90000, serviceFee: 4000, packageQuantity: 1 },
    { id: "iq-zain-kafoo-30", name: "زين العراق — KAFOO 30", category: "باقات زين - العراق", currency: "IQD", price: 120000, serviceFee: 4000, packageQuantity: 1 },
    { id: "iq-zain-kafoo-40", name: "زين العراق — KAFOO 40", category: "باقات زين - العراق", currency: "IQD", price: 160000, serviceFee: 4000, packageQuantity: 1 },
    // Zain Iraq internet data bundles; official listed package prices in IQD.
    { id: "iq-zain-data-5gb-social", name: "زين العراق — 5GB + سوشيال", category: "باقات زين - العراق", currency: "IQD", price: 10000, serviceFee: 4000, packageQuantity: 1 },
    { id: "iq-zain-data-10gb", name: "زين العراق — إنترنت 10GB", category: "باقات زين - العراق", currency: "IQD", price: 15000, serviceFee: 4000, packageQuantity: 1 },
    { id: "iq-zain-data-20gb", name: "زين العراق — إنترنت 20GB", category: "باقات زين - العراق", currency: "IQD", price: 25000, serviceFee: 4000, packageQuantity: 1 },
    { id: "iq-zain-data-30gb", name: "زين العراق — إنترنت 30GB", category: "باقات زين - العراق", currency: "IQD", price: 30000, serviceFee: 4000, packageQuantity: 1 },
    { id: "iq-zain-data-50gb", name: "زين العراق — إنترنت 50GB", category: "باقات زين - العراق", currency: "IQD", price: 35000, serviceFee: 4000, packageQuantity: 1 }
  ];

  const telecomServiceImageUrls: Record<string, string> = {
    "tr-turkcell-prepaid": "https://play-lh.googleusercontent.com/DCTRBGIYXgqCzoQyE-zde8dEXWxTk2vgfW_6ui9awo4bTR2dS6V1btX4AtmNlrsDUlncDxGarlkVzYrXShoUmw=w240-h480",
    "tr-phone-turkcell": "https://play-lh.googleusercontent.com/DCTRBGIYXgqCzoQyE-zde8dEXWxTk2vgfW_6ui9awo4bTR2dS6V1btX4AtmNlrsDUlncDxGarlkVzYrXShoUmw=w240-h480",
    "tr-turk-telekom-prepaid": "https://play-lh.googleusercontent.com/zsm48UPqJAlPIrYA7sSjzylrLoG-mvDiX_QAB4VQgaTMoLy_KSRywIDQwrfku18wcvLiTg3IL_KjxFfO87j00Q=w240-h480",
    "tr-phone-turk-telekom": "https://play-lh.googleusercontent.com/zsm48UPqJAlPIrYA7sSjzylrLoG-mvDiX_QAB4VQgaTMoLy_KSRywIDQwrfku18wcvLiTg3IL_KjxFfO87j00Q=w240-h480",
    "tr-landline-turk-telekom": "https://play-lh.googleusercontent.com/zsm48UPqJAlPIrYA7sSjzylrLoG-mvDiX_QAB4VQgaTMoLy_KSRywIDQwrfku18wcvLiTg3IL_KjxFfO87j00Q=w240-h480",
    "tr-internet-ttnet": "https://play-lh.googleusercontent.com/zsm48UPqJAlPIrYA7sSjzylrLoG-mvDiX_QAB4VQgaTMoLy_KSRywIDQwrfku18wcvLiTg3IL_KjxFfO87j00Q=w240-h480",
    "tr-vodafone-prepaid": "https://play-lh.googleusercontent.com/KArbqy5aSo0cq6llP1KsS210bIkVd04DmgAi7Gmin14Alsl18_urXupXVyoMkVFnEwBucvz42w_FWiJyrZ1SOA=w240-h480",
    "tr-phone-vodafone": "https://play-lh.googleusercontent.com/KArbqy5aSo0cq6llP1KsS210bIkVd04DmgAi7Gmin14Alsl18_urXupXVyoMkVFnEwBucvz42w_FWiJyrZ1SOA=w240-h480",
    "jo-zain-500mb-30d": "https://play-lh.googleusercontent.com/nggjegSdtNYzedhpG0HV9yO6vuZ80QTP52EK4bD82MFTrEEFL5iN63iViXzaTx7bsnF6sGSzk58NkE8osTxXIao=w240-h480",
    "jo-zain-40gb-30d": "https://play-lh.googleusercontent.com/nggjegSdtNYzedhpG0HV9yO6vuZ80QTP52EK4bD82MFTrEEFL5iN63iViXzaTx7bsnF6sGSzk58NkE8osTxXIao=w240-h480",
    "jo-zain-120gb-30d": "https://play-lh.googleusercontent.com/nggjegSdtNYzedhpG0HV9yO6vuZ80QTP52EK4bD82MFTrEEFL5iN63iViXzaTx7bsnF6sGSzk58NkE8osTxXIao=w240-h480",
    "jo-zain-250gb-5g-30d": "https://play-lh.googleusercontent.com/nggjegSdtNYzedhpG0HV9yO6vuZ80QTP52EK4bD82MFTrEEFL5iN63iViXzaTx7bsnF6sGSzk58NkE8osTxXIao=w240-h480",
    "jo-zain-500gb-60d": "https://play-lh.googleusercontent.com/nggjegSdtNYzedhpG0HV9yO6vuZ80QTP52EK4bD82MFTrEEFL5iN63iViXzaTx7bsnF6sGSzk58NkE8osTxXIao=w240-h480",
    "jo-zain-700gb-30d": "https://play-lh.googleusercontent.com/nggjegSdtNYzedhpG0HV9yO6vuZ80QTP52EK4bD82MFTrEEFL5iN63iViXzaTx7bsnF6sGSzk58NkE8osTxXIao=w240-h480",
    "jo-zain-500gb-5g-30d": "https://play-lh.googleusercontent.com/nggjegSdtNYzedhpG0HV9yO6vuZ80QTP52EK4bD82MFTrEEFL5iN63iViXzaTx7bsnF6sGSzk58NkE8osTxXIao=w240-h480",
    "iq-zain-kafoo-10": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-kafoo-15": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-kafoo-18": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-kafoo-20": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-kafoo-25": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-kafoo-30": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-kafoo-40": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-data-5gb-social": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-data-10gb": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-data-20gb": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-data-30gb": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480",
    "iq-zain-data-50gb": "https://play-lh.googleusercontent.com/sno91UssuNT8N2Ogh-Dk90WjAEeY0CUvh8FT1XQRuc38kvOXW8-ORW3OXgrECyi40bbmetPK2mDmM3XHzul6LQ=w240-h480"
  };

  type DigitalCodeItem = { id: string; name: string; category: string; currency: string; description: string };
  const digitalCodeCatalog: DigitalCodeItem[] = [
    { id: "gp-tr-25", name: "Google Play تركيا — بطاقة 25 TRY", category: "Google Play", currency: "TRY", description: "بطاقة تركية؛ لا تُسترد إلا على حساب Google Play التركي." },
    { id: "gp-tr-50", name: "Google Play تركيا — بطاقة 50 TRY", category: "Google Play", currency: "TRY", description: "بطاقة تركية؛ لا تُسترد إلا على حساب Google Play التركي." },
    { id: "gp-tr-100", name: "Google Play تركيا — بطاقة 100 TRY", category: "Google Play", currency: "TRY", description: "بطاقة تركية؛ لا تُسترد إلا على حساب Google Play التركي." },
    { id: "gp-tr-variable", name: "Google Play تركيا — قيمة مرنة 25–250 TRY", category: "Google Play", currency: "TRY", description: "قيمة ضمن نطاق البطاقة الرسمي؛ الحساب التركي فقط." },
    { id: "gp-iq-2000", name: "Google Play العراق — بطاقة 2,000 IQD", category: "Google Play", currency: "IQD", description: "بطاقة عراقية؛ لا تُسترد إلا على حساب Google Play العراقي." },
    { id: "gp-iq-5000", name: "Google Play العراق — بطاقة 5,000 IQD", category: "Google Play", currency: "IQD", description: "بطاقة عراقية؛ لا تُسترد إلا على حساب Google Play العراقي." },
    { id: "gp-iq-10000", name: "Google Play العراق — بطاقة 10,000 IQD", category: "Google Play", currency: "IQD", description: "بطاقة عراقية؛ لا تُسترد إلا على حساب Google Play العراقي." },
    { id: "gp-iq-25000", name: "Google Play العراق — بطاقة 25,000 IQD", category: "Google Play", currency: "IQD", description: "بطاقة عراقية؛ لا تُسترد إلا على حساب Google Play العراقي." },
    { id: "gp-iq-50000", name: "Google Play العراق — بطاقة 50,000 IQD", category: "Google Play", currency: "IQD", description: "بطاقة عراقية؛ لا تُسترد إلا على حساب Google Play العراقي." },
    { id: "gp-iq-100000", name: "Google Play العراق — بطاقة 100,000 IQD", category: "Google Play", currency: "IQD", description: "بطاقة عراقية؛ لا تُسترد إلا على حساب Google Play العراقي." },
    { id: "gp-iq-150000", name: "Google Play العراق — بطاقة 150,000 IQD", category: "Google Play", currency: "IQD", description: "بطاقة عراقية؛ لا تُسترد إلا على حساب Google Play العراقي." },
    { id: "gp-sa-20", name: "Google Play السعودية — بطاقة 20 SAR", category: "Google Play", currency: "SAR", description: "بطاقة سعودية؛ لا تُسترد إلا على حساب Google Play السعودي." },
    { id: "gp-sa-50", name: "Google Play السعودية — بطاقة 50 SAR", category: "Google Play", currency: "SAR", description: "بطاقة سعودية؛ لا تُسترد إلا على حساب Google Play السعودي." },
    { id: "gp-sa-100", name: "Google Play السعودية — بطاقة 100 SAR", category: "Google Play", currency: "SAR", description: "بطاقة سعودية؛ لا تُسترد إلا على حساب Google Play السعودي." },
    { id: "gp-sa-300", name: "Google Play السعودية — بطاقة 300 SAR", category: "Google Play", currency: "SAR", description: "بطاقة سعودية؛ لا تُسترد إلا على حساب Google Play السعودي." },
    { id: "gp-sa-400", name: "Google Play السعودية — بطاقة 400 SAR", category: "Google Play", currency: "SAR", description: "بطاقة سعودية؛ لا تُسترد إلا على حساب Google Play السعودي." },
    { id: "gp-sa-variable", name: "Google Play السعودية — قيمة مرنة 5–1,000 SAR", category: "Google Play", currency: "SAR", description: "قيمة ضمن نطاق البطاقة الرسمي؛ الحساب السعودي فقط." },
    { id: "gp-ae-30", name: "Google Play الإمارات — بطاقة 30 AED", category: "Google Play", currency: "AED", description: "بطاقة إماراتية؛ لا تُسترد إلا على حساب Google Play الإماراتي." },
    { id: "gp-ae-50", name: "Google Play الإمارات — بطاقة 50 AED", category: "Google Play", currency: "AED", description: "بطاقة إماراتية؛ لا تُسترد إلا على حساب Google Play الإماراتي." },
    { id: "gp-ae-100", name: "Google Play الإمارات — بطاقة 100 AED", category: "Google Play", currency: "AED", description: "بطاقة إماراتية؛ لا تُسترد إلا على حساب Google Play الإماراتي." },
    { id: "gp-ae-300", name: "Google Play الإمارات — بطاقة 300 AED", category: "Google Play", currency: "AED", description: "بطاقة إماراتية؛ لا تُسترد إلا على حساب Google Play الإماراتي." },
    { id: "gp-ae-500", name: "Google Play الإمارات — بطاقة 500 AED", category: "Google Play", currency: "AED", description: "بطاقة إماراتية؛ لا تُسترد إلا على حساب Google Play الإماراتي." },
    { id: "itunes-tr", name: "Apple App Store Card — تركيا", category: "ITUNES", currency: "TRY", description: "رصيد Apple تركي؛ أكواد وبطاقات تركيا تُستخدم على حساب Apple تركي فقط." },
    { id: "itunes-sa", name: "Apple App Store & iTunes Card — السعودية", category: "ITUNES", currency: "SAR", description: "بطاقة سعودية؛ تُستخدم على حساب Apple سعودي فقط." },
    { id: "itunes-ae", name: "Apple Gift Card — الإمارات", category: "ITUNES", currency: "AED", description: "بطاقة إماراتية؛ تُستخدم على حساب Apple الإماراتي فقط." }
  ];

  const digitalCodeImageUrls: Record<string, string> = {
    "Google Play": "https://s7d9.scene7.com/is/image/dolgen/dg-37393301-1",
    "ITUNES": "https://store.storeimages.cdn-apple.com/1/as-images.apple.com/is/itunes-gift-cards-201809_GEO_TR?.v=MFY4ZHBzaWlaSEoxbHNGN0hFK2htZjhZdlBnQUVXUFk5ZUFRYVRKUVV5eG5EMUtDY3NvOVplZ3JUWUVEamkyVmZaMmlMZGx5eWZpb1IrM2gwMXRuZ2Y0Zlh1ZDVKbjZ3T1pJd3Zoc3RxWGVINUhveGhFc1lXWld4RkQ2dkFBMi8&fmt=jpeg&hei=1472&qlt=90&wid=1998"
  };

  async function importTelecomUtilityCatalog(): Promise<boolean> {
    if (!user || profile?.role !== "admin") { setError("هذه العملية متاحة للإدارة فقط."); return false; }
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return false; }
    let success = false;
    setBusy(true); setError(""); setNotice("");
    try {
      await setDoc(doc(db, "services", "tr-electricity-general"), { enabled: false, catalogVisible: false, category: "مؤرشف - لا تعرض" }, { merge: true });
      await setDoc(doc(db, "services", "tr-water-general"), { enabled: false, catalogVisible: false, category: "مؤرشف - لا تعرض" }, { merge: true });
      for (const item of telecomUtilityCatalog) {
        const serviceRef = doc(db, "services", item.id);
        const oldSnap = await getDoc(serviceRef);
        const oldData = oldSnap.exists() ? oldSnap.data() : null;
        await setDoc(serviceRef, {
          name: item.name, category: item.category, packageQuantity: item.packageQuantity ?? 1,
          price: item.price ?? 0, currency: item.currency,
          enabled: oldData ? oldData.enabled !== false : true,
          catalogVisible: true,
          imageUrl: telecomServiceImageUrls[item.id] ?? oldData?.imageUrl ?? "",
          allowCustomAmount: item.price === undefined,
          minimumOrderAmount: item.price === undefined ? 1 : 0,
          serviceFee: item.serviceFee, fulfillment: "manual",
          description: item.price !== undefined ? "سعر باقة منشور سابقاً ويجب تأكيده قبل التنفيذ؛ تضاف رسوم المنصة بشكل منفصل." : item.id.includes("mtn") ? "خدمة انتقالية لخطوط MTN القائمة فقط؛ يجب تأكيد قبول الرقم والشحن يدوياً قبل التحصيل." : "أدخل مبلغ الشحن أو الفاتورة كما يظهر لدى الجهة. التنفيذ يدوي بعد التحقق من الرقم والمبلغ؛ لا يوجد ربط دفع مباشر مع الشركة.",
          pricingNote: item.price !== undefined ? `سعر الباقة: ${item.price} ${item.currency} + رسوم المنصة: ${item.serviceFee} ${item.currency}` : item.currency === "TRY" ? "رسوم الخدمة المضافة: 75 TRY فوق مبلغ الفاتورة/الشحن" : "رسوم الخدمة المضافة: 300 SYP فوق مبلغ الفاتورة/الشحن",
          sourceCatalog: "telecom-utilities",
          updatedAt: serverTimestamp()
        }, { merge: true });
      }
      setNotice(`تم تحديث ${telecomUtilityCatalog.length} خدمة اتصالات وفواتير وباقات بمعرّفات ثابتة دون تكرار. رسوم زين الأردن 4 JOD ورسوم زين العراق 4,000 IQD فوق سعر كل باقة. التنفيذ يدوي ويجب التحقق من أهلية الخط.`);
      success = true;
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر استيراد خدمات الاتصالات والفواتير"); }
    finally { setBusy(false); }
    return success;
  }

  async function importGameTopUpCatalog(): Promise<boolean> {
    if (!user || profile?.role !== "admin") { setError("هذه العملية متاحة للإدارة فقط."); return false; }
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return false; }
    let success = false;
    setBusy(true); setError(""); setNotice("");
    try {
      for (const [name, currencyType] of gameTopUpCatalog) {
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "game";
        const serviceRef = doc(db, "services", "game-" + slug);
        const oldSnap = await getDoc(serviceRef);
        const oldData = oldSnap.exists() ? oldSnap.data() : null;
        const wasDemoPrice = oldData?.sourceCatalog === "games" && Number(oldData.price) === 47.3 && oldData.pricingNote === "47.3 TRY لكل 1000 وحدة؛ الحد الأدنى للطلب 500 TRY";
        const hasVerifiedPrice = !!oldData && Number(oldData.price) > 0 && !wasDemoPrice;
        const imageUrl = gameTopUpImageUrls[name] || (name === "Yalla Ludo" ? liveAppImageUrls[name] : "") || oldData?.imageUrl || "";
        await setDoc(serviceRef, {
          name: name + " — شحن " + currencyType,
          category: "قسم الألعاب",
          packageQuantity: oldData?.packageQuantity ?? 1000,
          price: hasVerifiedPrice ? Number(oldData.price) : 0,
          currency: hasVerifiedPrice ? (oldData.currency ?? "TRY") : "TRY",
          enabled: hasVerifiedPrice && oldData?.enabled === true,
          catalogVisible: true,
          imageUrl,
          minimumOrderAmount: oldData?.minimumOrderAmount ?? 1,
          pricingNote: hasVerifiedPrice ? (oldData?.pricingNote ?? "سعر محفوظ من الإدارة") : "بانتظار سعر موثوق ومورّد مؤكد وطريقة شحن قابلة للتنفيذ؛ لن يمكن الطلب قبل تفعيل الخدمة.",
          fulfillment: "manual",
          sourceCatalog: "games",
          updatedAt: serverTimestamp()
        }, { merge: true });
      }
      setNotice(`تم تحديث ${gameTopUpCatalog.length} لعبة بمعرّفات ثابتة دون تكرار. أزلت السعر التجريبي الموحد وأبقيت الألعاب غير المسعّرة معطّلة حتى إدخال سعر ومورّد صحيحين.`);
      success = true;
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر استيراد كتالوج الألعاب"); }
    finally { setBusy(false); }
    return success;
  }

  async function importDigitalCodeCatalog(): Promise<boolean> {
    if (!user || profile?.role !== "admin") { setError("هذه العملية متاحة للإدارة فقط."); return false; }
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return false; }
    let success = false;
    setBusy(true); setError(""); setNotice("");
    try {
      for (const item of digitalCodeCatalog) {
        const serviceRef = doc(db, "services", item.id);
        const oldSnap = await getDoc(serviceRef);
        const oldData = oldSnap.exists() ? oldSnap.data() : null;
        const hasVerifiedPrice = !!oldData && Number(oldData.price) > 0 && oldData.sourceCatalog !== "digital-codes";
        await setDoc(serviceRef, {
          name: item.name, category: item.category, currency: item.currency, packageQuantity: 1,
          price: hasVerifiedPrice ? Number(oldData.price) : 0,
          enabled: hasVerifiedPrice && oldData?.enabled === true,
          catalogVisible: true, imageUrl: digitalCodeImageUrls[item.category],
          allowCustomAmount: false, minimumOrderAmount: 0,
          description: item.description + " يجب تأكيد مورد الأكواد وتوفر المنطقة قبل البيع.",
          pricingNote: hasVerifiedPrice ? (oldData?.pricingNote ?? "سعر محفوظ من الإدارة") : "بانتظار مورد أكواد موثوق وسعر بيع معتمد؛ الخدمة معروضة للمعرفة فقط وغير متاحة للطلب.",
          fulfillment: "manual", sourceCatalog: "digital-codes", updatedAt: serverTimestamp()
        }, { merge: true });
      }
      setNotice(`تم تحديث ${digitalCodeCatalog.length} بطاقة Google Play وApple بمعرّفات ثابتة دون تكرار. جميعها غير مفعّلة للبيع حتى تأكيد المورد والسعر.`);
      success = true;
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر استيراد كتالوج البطاقات الرقمية"); }
    finally { setBusy(false); }
    return success;
  }

  async function importAllCatalogs(): Promise<boolean> {
    if (!user || profile?.role !== "admin") { setError("هذه العملية متاحة للإدارة فقط."); return false; }
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return false; }
    setError(""); setNotice("");
    const importers: Array<() => Promise<boolean>> = [
      importDigitalCodeCatalog,
      importTelecomUtilityCatalog,
      importGameTopUpCatalog,
      importLiveAppCatalog
    ];
    let completed = 0;
    for (const importer of importers) {
      const ok = await importer();
      if (!ok) {
        setNotice(`اكتملت ${completed} من 4 كتالوجات؛ راجع رسالة الخطأ ثم أعد المحاولة. لم نحذف أي خدمة موجودة.`);
        return false;
      }
      completed += 1;
    }
    setNotice("تم تحديث جميع الكتالوجات الأربعة بنجاح: البطاقات الرقمية، الاتصالات والفواتير، الألعاب، وتطبيقات البث والدردشة. لم يتم حذف الخدمات أو الطلبات السابقة.");
    return true;
  }

  // Legacy catalog auto-import is intentionally disabled: AlayhamCell is the only active catalog source.


  async function loadAdminServicesPage(reset = false) {
    if (!user || profile?.role !== "admin") { setError("هذه العملية متاحة للمدير فقط."); return; }
    if (servicesLoading) return;
    setServicesLoading(true); setError(""); setNotice("");
    try {
      const cursor = reset ? "" : servicesPageCursor || "";
      const params = new URLSearchParams({ limit: "50" });
      if (cursor) params.set("cursor", cursor);
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/services/list?" + params.toString(), {
        method: "GET", headers: { Authorization: "Bearer " + idToken, Accept: "application/json" }
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || !Array.isArray(result.data) ||
          result.data.some((item: any) => !item || typeof item.id !== "string")) {
        throw new Error(result?.error || "تعذر تحميل صفحة الخدمات.");
      }
      const page = result.data as Service[];
      setServices(current => {
        if (reset) return page;
        const ids = new Set(current.map(item => item.id));
        return [...current, ...page.filter(item => !ids.has(item.id))];
      });
      setServicesPageCursor(typeof result.nextCursor === "string" ? result.nextCursor : null);
      setServicesHasMore(typeof result.nextCursor === "string" && page.length > 0);
      setNotice("تم تحميل " + page.length.toLocaleString("ar") + " خدمة في هذه الصفحة. إجمالي ما تم تحميله في الواجهة: " + (reset ? page.length : services.length + page.length).toLocaleString("ar") + ". لا يوجد مستمع مباشر؛ تُقرأ الصفحة عند طلبك فقط.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر تحميل الخدمات.");
    } finally { setServicesLoading(false); }
  }

  async function readServicesDeletionCount() {
    if (CATALOG_OPERATIONS_PAUSED) {
      setError("عمليات الكتالوج متوقفة للحماية. لم يتم إرسال أي طلب إلى الخادم.");
      return;
    }
    if (!user || profile?.role !== "admin") { setError("هذه العملية متاحة للمدير فقط."); return; }
    setServicesDeletionBusy(true); setServicesDeletionResult(null); setError(""); setNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/services/deletion/count", {
        method: "GET", headers: { Authorization: "Bearer " + idToken, Accept: "application/json" }
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || result?.readOnly !== true || result?.projectId !== firebaseConfig.projectId || !Number.isSafeInteger(result?.servicesCount) || !result?.protectedCounts || !PROTECTED_AUDIT_COLLECTIONS.every(name => Number.isSafeInteger(result.protectedCounts[name]))) {
        throw new Error(result?.error || "تعذر التحقق من عدد الخدمات وهوية المشروع.");
      }
      setServicesDeletionPreflight({ projectId: result.projectId, servicesCount: result.servicesCount, protectedCounts: result.protectedCounts || {} });
      setNotice("اكتمل العدّ للقراءة فقط في " + result.projectId + ": " + result.servicesCount.toLocaleString("ar") + " مستند خدمة. لم يتغير أي مستند.");
    } catch (err) {
      setServicesDeletionPreflight(null);
      setError(err instanceof Error ? err.message : "تعذر عدّ الخدمات.");
    } finally { setServicesDeletionBusy(false); }
  }

  async function deleteServicesDirectly() {
    if (CATALOG_OPERATIONS_PAUSED) {
      setError("الحذف معطّل أثناء حماية الكتالوج. لم يتم إرسال أي طلب إلى الخادم.");
      return;
    }
    if (!user || profile?.role !== "admin") { setError("هذه العملية متاحة للمدير فقط."); return; }
    const preflight = servicesDeletionPreflight;
    if (!preflight || preflight.projectId !== firebaseConfig.projectId) {
      setError("أعد العدّ للقراءة فقط في المشروع الصحيح قبل طلب الحذف."); return;
    }
    if (!window.confirm("سيتم حذف " + preflight.servicesCount.toLocaleString("ar") + " مستنداً من services فقط في المشروع " + preflight.projectId + ". لن تُنشأ نسخة احتياطية، ولن تُفحص أو تُحذف المجموعات الفرعية. هل تؤكد الحذف؟")) return;
    setServicesDeletionBusy(true); setError(""); setNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/services/deletion/direct", {
        method: "POST",
        headers: { Authorization: "Bearer " + idToken, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ projectId: preflight.projectId, expectedCount: preflight.servicesCount, confirmation: "DELETE_ALL_SERVICES_ROOT_DOCUMENTS_ONLY" })
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || result?.projectId !== preflight.projectId || result?.remainingServices !== 0 || result?.deletedServices !== preflight.servicesCount || result?.subcollectionsInspected !== false || result?.otherCollectionsChanged !== false) {
        const partialCount = Number(result?.deletedServices || 0);
        const detail = result?.error || "لم تتطابق نتيجة الحذف مع نطاق services المتوقع.";
        throw new Error(partialCount > 0 ? detail + " تم حذف " + partialCount.toLocaleString("ar") + " مستنداً قبل التوقف؛ لا تعاود المحاولة قبل إعادة العد والتحقق." : detail);
      }
      setServices([]);
      setServicesDeletionPreflight(null);
      await new Promise(resolve => window.setTimeout(resolve, 1700));
      const verifyToken = await user.getIdToken();
      const verifyResponse = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/services/deletion/count", {
        method: "GET", headers: { Authorization: "Bearer " + verifyToken, Accept: "application/json" }
      });
      const verification = await verifyResponse.json();
      if (!verifyResponse.ok || verification?.ok !== true || verification?.projectId !== preflight.projectId || verification?.servicesCount !== 0) {
        throw new Error("اكتمل حذف " + result.deletedServices + " مستنداً لكن تعذر تأكيد العدّ النهائي للكتالوج.");
      }
      const names = Object.keys(preflight.protectedCounts);
      const protectedCountsUnchanged = names.every(name => verification.protectedCounts?.[name] === preflight.protectedCounts[name]);
      setServicesDeletionResult({ deletedServices: result.deletedServices, protectedCountsBefore: preflight.protectedCounts, protectedCountsAfter: verification.protectedCounts || {}, protectedCountsUnchanged });
      setNotice("تم حذف " + result.deletedServices.toLocaleString("ar") + " مستند خدمة. أصبحت services فارغة، والاستيراد والمزامنة ما زالا متوقفين.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذر إكمال الحذف أو التحقق منه.");
    } finally { setServicesDeletionBusy(false); }
  }

  async function addService(e: React.FormEvent) {
    e.preventDefault();
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const packageQuantity = Number(newPackageQuantity);
      const packagePrice = Number(newPrice);
      if (!Number.isSafeInteger(packageQuantity) || packageQuantity < 1 || packageQuantity > 100000000 || !Number.isFinite(packagePrice) || packagePrice <= 0) { setError("أدخل كمية باقة وسعراً صحيحين أكبر من الصفر."); setBusy(false); return; }
      if (newEstimatedTime.length > 120 || newRefundPolicy.length > 500) throw new Error("وقت التنفيذ حتى 120 حرفاً وسياسة الاسترداد حتى 500 حرف.");
      await addDoc(collection(db, "services"), { name: newName.trim(), category: newCategory, packageQuantity, price: packagePrice, currency: newCurrency, estimatedTime: newEstimatedTime.trim(), refundPolicy: newRefundPolicy.trim(), enabled: true, createdAt: serverTimestamp() });
      setNewName(""); setNewPrice("0"); setNewPackageQuantity("500"); setNewEstimatedTime(""); setNewRefundPolicy(""); setNotice("تمت إضافة الخدمة.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذرت إضافة الخدمة"); }
    finally { setBusy(false); }
  }

  function startEditService(s: Service) {
    setEditingService(s.id); setEditName(s.name); setEditCategory(s.category);
    setEditPackageQuantity(String(s.packageQuantity ?? 1)); setEditPrice(String(s.price)); setEditCurrency(s.currency); setEditEstimatedTime(s.estimatedTime || ""); setEditRefundPolicy(s.refundPolicy || "");
    setError(""); setNotice("");
  }

  async function saveServiceEdit(e: React.FormEvent) {
    e.preventDefault();
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return; }
    if (!editingService) return;
    const packageQuantity = Number(editPackageQuantity);
    const price = Number(editPrice);
    if (!editName.trim() || !Number.isSafeInteger(packageQuantity) || packageQuantity < 1 || packageQuantity > 100000000 || !Number.isFinite(price) || price <= 0 || price > 100000000) {
      setError("تحقق من اسم الخدمة وكمية الباقة والسعر؛ يجب أن يكون السعر أكبر من صفر ولا يتجاوز 100,000,000 TRY."); return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      if (editEstimatedTime.length > 120 || editRefundPolicy.length > 500) throw new Error("وقت التنفيذ حتى 120 حرفاً وسياسة الاسترداد حتى 500 حرف.");
      await updateDoc(doc(db, "services", editingService), { name: editName.trim(), category: editCategory, packageQuantity, price, currency: editCurrency, estimatedTime: editEstimatedTime.trim(), refundPolicy: editRefundPolicy.trim() });
      setEditingService(null); setNotice("تم حفظ تعديلات الخدمة بنجاح.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تعديل الخدمة"); }
    finally { setBusy(false); }
  }

  async function removeService(s: Service) {
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return; }
    if (!window.confirm(`هل أنت متأكد من حذف خدمة "${s.name}"؟ لن يتم حذف الطلبات السابقة المرتبطة بها.`)) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await deleteDoc(doc(db, "services", s.id));
      if (selected === s.id) setSelected("");
      if (editingService === s.id) setEditingService(null);
      setNotice("تم حذف الخدمة. بقيت الطلبات السابقة محفوظة.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر حذف الخدمة"); }
    finally { setBusy(false); }
  }

  async function toggleService(s: Service) {
    if (CATALOG_OPERATIONS_PAUSED) { setError(CATALOG_PAUSED_MESSAGE); return; }
    if (!s.enabled && s.provider === "alayhamcell" && (s.supplierAvailable === false || s.supplierOrderable === false || s.supplierUnavailable === true)) {
      setError("لا يمكن تفعيل هذه الخدمة لأنها غير متاحة حالياً لدى المورد. ستعود تلقائياً عند توفرها.");
      return;
    }
    if (!s.enabled && (!Number.isFinite(Number(s.price)) || Number(s.price) <= 0 || Number(s.price) > 100000000)) {
      setError("لا يمكن تفعيل الخدمة قبل إدخال سعر بيع صالح لا يتجاوز 100,000,000 TRY."); return;
    }
    try {
      await updateDoc(doc(db, "services", s.id), { enabled: !s.enabled, supplierAutoDisabled: false });
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تعديل الخدمة"); }
  }

  async function submitDepositRequest(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(depositAmount);
    if (!user) { setError("سجّل الدخول أولاً لإرسال طلب الإيداع."); return; }
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) { setError("أدخل مبلغ إيداع صحيحاً أكبر من الصفر."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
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
        tx.set(requestRef, { displayId, userId: user.uid, amount, currency: depositCurrency, method: depositMethod, reference: depositReference.trim(), status: "pending", createdAt: serverTimestamp() });
      });
      try {
        await sendNotificationEvent(user, "deposit", { requestId: requestRef.id });
      } catch (notificationError) {
        console.warn("تعذر إرسال إشعار طلب إضافة الرصيد إلى تيليجرام:", notificationError);
      }
      setDepositAmount(""); setDepositReference("");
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
        const [userSnap, walletSnap] = await Promise.all([tx.get(userRef), tx.get(walletRef)]);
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
    if (!user || profile?.role !== "admin") { setError("تعديل أسعار الصرف متاح للإدارة فقط."); return; }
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

  async function loadAlayhamcellData(kind: "profile" | "products") {
    if (!user || profile?.role !== "admin") { setAlayhamcellError("هذه العملية متاحة للمدير فقط."); return; }
    setAlayhamcellBusy(true); setAlayhamcellError(""); setAlayhamcellNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch(`https://ibnalarabstore-telegram.onrender.com/api/alayhamcell/${kind}`, {
        method: "GET",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" }
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true) throw new Error(result?.error || "تعذر قراءة بيانات AlayhamCell.");
      if (kind === "profile") {
        setAlayhamcellProfile(result.data);
        setAlayhamcellCurrency("TRY");
        setAlayhamcellNotice("تم جلب بيانات الحساب والرصيد بنجاح. العملة المعتمدة للمتجر: TRY.");
      } else {
        const payload = result.data;
        const products = (Array.isArray(payload) ? payload : Array.isArray(payload?.products) ? payload.products : Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.items) ? payload.items : []) .map((item: any) => ({ ...item, currency: "TRY" }));
        setAlayhamcellCurrency("TRY");
        setAlayhamcellProducts(products);
        setAlayhamcellPage(1);
        setAlayhamcellNotice(products.length
          ? "تم جلب " + products.length + " منتجاً للعرض والمراجعة فقط. لم يتم إنشاء خدمات أو تنفيذ أي طلب."
          : "تم الاتصال، لكن استجابة المورد لم تتضمن قائمة منتجات مفهومة. راجع الاستجابة قبل الاستيراد.");
      }
    } catch (err) {
      setAlayhamcellError(err instanceof Error ? err.message : "تعذر الاتصال بمورّد AlayhamCell.");
    } finally { setAlayhamcellBusy(false); }
  }

  async function importSelectedAlayhamcellProducts() {
    if (!user || profile?.role !== "admin") { setAlayhamcellError("هذه العملية متاحة للمدير فقط."); return; }
    if (CATALOG_OPERATIONS_PAUSED) { setAlayhamcellError(CATALOG_PAUSED_MESSAGE); return; }
    const selectedProducts = alayhamcellProducts.filter(item => alayhamcellSelectedIds.includes(String(item.id)));
    if (!selectedProducts.length) { setAlayhamcellError("حدد منتجاً واحداً على الأقل قبل الاستيراد."); return; }
    if (selectedProducts.length > 400) { setAlayhamcellError("يمكن استيراد 400 منتج كحد أقصى في الدفعة الواحدة."); return; }
    setAlayhamcellImportBusy(true); setAlayhamcellError(""); setAlayhamcellNotice("");
    try {
      const batch = writeBatch(db);
      for (const item of selectedProducts) {
        const supplierId = String(item.id);
        const safeId = supplierId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
        if (!safeId) throw new Error("أحد المنتجات لا يحتوي على معرّف مورد صالح.");
        const ref = doc(db, "supplierCatalogStaging", "alayhamcell-" + safeId);
        batch.set(ref, {
          provider: "alayhamcell",
          providerProductId: supplierId,
          name: String(item.name || "منتج بدون اسم"),
          categoryName: String(item.category_name || item.categor_name || "غير مصنف"),
          supplierPrice: item.price === undefined || item.price === null ? null : String(item.price),
          supplierCurrency: "TRY",
          available: !(item.available === false || item.available === 0 || item.available === "0" || item.available === "false"),
          productType: item.product_type === undefined ? null : String(item.product_type),
          parentId: item.parent_id === undefined || item.parent_id === null ? null : String(item.parent_id),
          params: item.params ?? null,
          qtyValues: item.qty_values ?? null,
          reviewStatus: "pending_review",
          importedAt: serverTimestamp(),
          importedBy: user.uid
        }, { merge: true });
      }
      await batch.commit();
      setAlayhamcellSelectedIds([]);
      setAlayhamcellNotice("تم حفظ " + selectedProducts.length + " منتجاً في قائمة مراجعة AlayhamCell المنفصلة. لم تُنشأ خدمات في المتجر ولم تتغير الخدمات الحالية أو الأسعار.");
    } catch (err) {
      setAlayhamcellError(err instanceof Error ? err.message : "تعذر حفظ المنتجات في قائمة المراجعة.");
    } finally { setAlayhamcellImportBusy(false); }
  }


  function exportSavedAlayhamcellCsv() {
    if (!savedAlayhamcellProducts.length) { setAlayhamcellError("لا توجد منتجات محفوظة لتصديرها. اعرض المنتجات المحفوظة أولاً."); return; }
    const columns = [
      ["معرّف المورد", "providerProductId"],
      ["اسم المنتج الأصلي", "name"],
      ["الاسم العربي", "nameAr"],
      ["القسم الأصلي", "categoryName"],
      ["القسم بالعربية", "categoryNameAr"],
      ["سعر المورد", "supplierPrice"],
      ["العملة", "supplierCurrency"],
      ["متاح", "available"],
      ["نوع المنتج", "productType"],
      ["معرّف المنتج الأب", "parentId"],
      ["المعاملات params", "params"],
      ["الكميات qty_values", "qtyValues"],
      ["حالة المراجعة", "reviewStatus"]
    ];
    const cell = (value: any) => {
      let raw = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
      if (/^[=+\-@\t\r]/.test(raw)) raw = "'" + raw;
      return '"' + raw.replace(/"/g, '""') + '"';
    };
    const rows = [columns.map(([label]) => cell(label)).join(",")];
    for (const item of savedAlayhamcellProducts) {
      rows.push(columns.map(([, key]) => cell((item as any)[key])).join(","));
    }
    const blob = new Blob(["\uFEFF" + rows.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "alayhamcell-catalog-review-" + new Date().toISOString().slice(0, 10) + ".csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setAlayhamcellNotice("تم تجهيز ملف CSV لجميع المنتجات المحفوظة وعددها " + savedAlayhamcellProducts.length.toLocaleString("ar") + ". لم يتم تعديل قاعدة البيانات.");
  }

  async function importSavedArabicCsv(file: File) {
    if (!user || profile?.role !== "admin") { setAlayhamcellError("هذه العملية متاحة للمدير فقط."); return; }
    if (CATALOG_OPERATIONS_PAUSED) { setAlayhamcellError(CATALOG_PAUSED_MESSAGE); return; }
    if (!savedAlayhamcellProducts.length) { setAlayhamcellError("اعرض المنتجات المحفوظة أولاً قبل استيراد التعريب."); return; }
    setSavedArabicImportBusy(true); setAlayhamcellError(""); setAlayhamcellNotice("");
    try {
      const source = (await file.text()).replace(/^\uFEFF/, "");
      const rows: string[][] = [];
      let row: string[] = [], field = "", quoted = false;
      for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (quoted) {
          if (ch === '"' && source[i + 1] === '"') { field += '"'; i++; }
          else if (ch === '"') quoted = false;
          else field += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ",") { row.push(field); field = ""; }
        else if (ch === "\n" || ch === "\r") {
          if (ch === "\r" && source[i + 1] === "\n") i++;
          row.push(field); field = "";
          if (row.some(value => value.trim() !== "")) rows.push(row);
          row = [];
        } else field += ch;
      }
      row.push(field);
      if (row.some(value => value.trim() !== "")) rows.push(row);
      if (quoted || rows.length < 2) throw new Error("ملف CSV غير مكتمل أو لا يحتوي على صفوف منتجات.");
      const headers = rows[0].map(value => value.trim());
      const idIndex = headers.indexOf("معرّف المورد");
      const nameIndex = headers.indexOf("الاسم العربي");
      const categoryIndex = headers.indexOf("القسم بالعربية");
      if (idIndex < 0 || nameIndex < 0 || categoryIndex < 0) throw new Error("عناوين الأعمدة غير مطابقة. استخدم ملف CSV الذي صدر من لوحة المتجر ولا تغيّر أسماء الأعمدة.");
      const bySupplierId = new Map(savedAlayhamcellProducts.map((item: any) => [String(item.providerProductId), item]));
      const updates = new Map<string, { item: any; nameAr: string; categoryNameAr: string }>();
      for (let index = 1; index < rows.length; index++) {
        const values = rows[index];
        const supplierId = String(values[idIndex] ?? "").trim();
        if (!supplierId) continue;
        const item = bySupplierId.get(supplierId);
        if (!item) throw new Error("معرّف المورد " + supplierId + " غير موجود في قائمة المنتجات المحفوظة. لم يتم حفظ أي تعديل.");
        const nameAr = String(values[nameIndex] ?? "").trim().replace(/^'/, "");
        const categoryNameAr = String(values[categoryIndex] ?? "").trim().replace(/^'/, "");
        if (!nameAr) throw new Error("الاسم العربي فارغ للمنتج ذي معرّف المورد " + supplierId + ". لم يتم حفظ أي تعديل.");
        if (updates.has(item.id)) throw new Error("يوجد معرّف مورد مكرر في الملف: " + supplierId + ". لم يتم حفظ أي تعديل.");
        updates.set(item.id, { item, nameAr, categoryNameAr });
      }
      if (!updates.size) throw new Error("لم أجد صفوفاً تحتوي على أسماء عربية.");
      const entries = Array.from(updates.values());
      for (let offset = 0; offset < entries.length; offset += 400) {
        const batch = writeBatch(db);
        for (const entry of entries.slice(offset, offset + 400)) {
          batch.update(doc(db, "supplierCatalogStaging", entry.item.id), {
            nameAr: entry.nameAr,
            categoryNameAr: entry.categoryNameAr,
            reviewStatus: "arabic_reviewed",
            arabicReviewedAt: serverTimestamp(),
            arabicReviewedBy: user.uid
          });
        }
        await batch.commit();
      }
      setSavedAlayhamcellProducts(current => current.map((item: any) => {
        const update = updates.get(item.id);
        return update ? { ...item, nameAr: update.nameAr, categoryNameAr: update.categoryNameAr, reviewStatus: "arabic_reviewed" } : item;
      }));
      setAlayhamcellNotice("تم استيراد التعريب وحفظه لـ " + entries.length.toLocaleString("ar") + " منتجاً في قائمة المراجعة فقط. لم يتم نشر الخدمات للعملاء.");
    } catch (err) {
      setAlayhamcellError(err instanceof Error ? err.message : "تعذر استيراد ملف التعريب.");
    } finally { setSavedArabicImportBusy(false); }
  }

  async function saveSavedAlayhamcellArabic(item: any) {
    if (!user || profile?.role !== "admin") { setAlayhamcellError("هذه العملية متاحة للمدير فقط."); return; }
    if (CATALOG_OPERATIONS_PAUSED) { setAlayhamcellError(CATALOG_PAUSED_MESSAGE); return; }
    const draft = savedArabicDrafts[item.id] || { nameAr: item.nameAr || "", categoryNameAr: item.categoryNameAr || "" };
    if (!draft.nameAr.trim()) { setAlayhamcellError("اكتب الاسم العربي للمنتج قبل الحفظ."); return; }
    setSavedArabicBusyId(item.id); setAlayhamcellError(""); setAlayhamcellNotice("");
    try {
      await updateDoc(doc(db, "supplierCatalogStaging", item.id), {
        nameAr: draft.nameAr.trim(),
        categoryNameAr: draft.categoryNameAr.trim(),
        reviewStatus: "arabic_reviewed",
        arabicReviewedAt: serverTimestamp(),
        arabicReviewedBy: user.uid
      });
      setSavedAlayhamcellProducts(current => current.map(product => product.id === item.id ? { ...product, nameAr: draft.nameAr.trim(), categoryNameAr: draft.categoryNameAr.trim(), reviewStatus: "arabic_reviewed" } : product));
      setAlayhamcellNotice("تم حفظ التعريب ضمن قائمة المراجعة فقط. لم يتم نشر المنتج للعملاء.");
    } catch (err) {
      setAlayhamcellError(err instanceof Error ? err.message : "تعذر حفظ الاسم العربي.");
    } finally { setSavedArabicBusyId(null); }
  }

  async function loadSavedAlayhamcellProducts() {
    if (!user || profile?.role !== "admin") { setAlayhamcellError("هذه العملية متاحة للمدير فقط."); return; }
    setSavedAlayhamcellBusy(true); setAlayhamcellError(""); setAlayhamcellNotice("");
    try {
      const snapshot = await getDocs(query(collection(db, "supplierCatalogStaging"), where("provider", "==", "alayhamcell"), limit(100)));
      const products = snapshot.docs
        .map(item => ({ id: item.id, ...item.data() }))
        .filter((item: any) => item.provider === "alayhamcell")
        .sort((a: any, b: any) => String(a.name || "").localeCompare(String(b.name || ""), "ar"));
      setSavedAlayhamcellProducts(products);
      setSavedAlayhamcellPage(1);
      setAlayhamcellNotice("تمت قراءة المنتجات المحفوظة فعلياً من قاعدة البيانات: " + products.length.toLocaleString("ar") + " منتجاً.");
    } catch (err) {
      setAlayhamcellError(err instanceof Error ? err.message : "تعذرت قراءة قائمة المنتجات المحفوظة.");
    } finally { setSavedAlayhamcellBusy(false); }
  }
  async function moveSelectedSavedAlayhamcellProducts() {
    if (!user || profile?.role !== "admin") { setAlayhamcellError("هذه العملية متاحة للمدير فقط."); return; }
    if (CATALOG_OPERATIONS_PAUSED) { setAlayhamcellError(CATALOG_PAUSED_MESSAGE); return; }
    if (!selectedSavedAlayhamcellIds.length) { setAlayhamcellError("حدد منتجات من الكتالوج أولاً."); return; }
    if (!storeCategories.includes(savedProductsTargetCategory)) { setAlayhamcellError("اختر قسماً صالحاً من أقسام المتجر."); return; }
    const selectedItems = savedAlayhamcellProducts.filter((item: any) => selectedSavedAlayhamcellIds.includes(String(item.id)));
    if (!selectedItems.length) { setAlayhamcellError("لم يتم العثور على المنتجات المحددة في قائمة المراجعة."); return; }
    if (!window.confirm("سيتم وضع المنتجات المحددة والمتاحة ذات السعر الصالح ضمن قسم «" + categoryLabel(savedProductsTargetCategory) + "». المنتجات المنشورة ستُنقل للقسم، وغير المنشورة سيتم إنشاء خدمات لها. لن تُحذف أي خدمة أو طلب أو رصيد، ولن يُرسل أي طلب للمورّد. متابعة؟")) return;
    setPublishAlayhamcellBusy(true); setAlayhamcellError(""); setAlayhamcellNotice("");
    try {
      const existing = new Set<string>();
      let moved = 0, created = 0, skipped = 0;
      for (const item of selectedItems) {
        const serviceId = getAlayhamcellServiceId(item);
        if (!serviceId) { skipped++; continue; }
        const serviceSnap = await getDoc(doc(db, "services", serviceId));
        if (serviceSnap.exists()) existing.add(serviceId);
      }
      for (let offset = 0; offset < selectedItems.length; offset += 400) {
        const batch = writeBatch(db);
        let writes = 0;
        for (const item of selectedItems.slice(offset, offset + 400) as any[]) {
          const id = getAlayhamcellServiceId(item);
          if (item.provider !== "alayhamcell" || item.available !== true || !id) { skipped++; continue; }
          if (existing.has(id)) {
            batch.set(doc(db, "services", id), { storeCategory: savedProductsTargetCategory, updatedAt: serverTimestamp() }, { merge: true });
            moved++; writes++; continue;
          }
          const productType = String(item.productType || "").toLowerCase();
          const rawPrice = item.supplierPrice === null || item.supplierPrice === undefined ? "" : String(item.supplierPrice).trim();
          const supplierPrice = Number(rawPrice);
          if (!["package", "amount", "specificpackage"].includes(productType) || !rawPrice || !Number.isFinite(supplierPrice) || supplierPrice <= 0) { skipped++; continue; }
          const qtyValues = item.qtyValues ?? null;
          let validQtyValues = true;
          if (Array.isArray(qtyValues)) validQtyValues = qtyValues.length > 0 && qtyValues.every((value: any) => Number.isSafeInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 100000000);
          else if (qtyValues && typeof qtyValues === "object") {
            const min = Number(qtyValues.min ?? 1), max = Number(qtyValues.max ?? min);
            validQtyValues = Number.isSafeInteger(min) && Number.isSafeInteger(max) && min >= 1 && max >= min && max <= 100000000;
          }
          if (!validQtyValues) { skipped++; continue; }
          const markupRaw = apiServiceMarkupOverrides[id] ?? apiMarkupPercent;
          const markupPercent = Number(markupRaw);
          if (!Number.isFinite(markupPercent) || markupPercent < 0 || markupPercent > 500) { skipped++; continue; }
          const customerPrice = calculateCatalogPrice(supplierPrice, markupPercent);
          if (!Number.isFinite(customerPrice) || customerPrice <= 0 || customerPrice > 100000000) { skipped++; continue; }
          const imageUrl = ""; // Ignore supplier image URLs; artwork is rendered locally.
          const params = Array.isArray(item.params) ? item.params.map((value: any) => String(value).trim()).filter(Boolean) : item.params && typeof item.params === "object" ? Object.keys(item.params).map(String) : [];
          batch.set(doc(db, "services", id), {
            provider: "alayhamcell", supplierProductId: String(item.providerProductId), supplierPrice: rawPrice,
            supplierCurrency: "TRY", supplierProductType: productType, supplierParams: params, supplierQtyValues: qtyValues,
            name: String(item.name || "Unnamed product"), category: String(item.categoryName || "غير مصنف"),
            storeCategory: savedProductsTargetCategory, ...(imageUrl ? { imageUrl, imageSyncedAt: serverTimestamp() } : {}),
            packageQuantity: 1, price: customerPrice, currency: "TRY",
            minimumOrderAmount: 0, serviceFee: 0, catalogVisible: true, enabled: true,
            fulfillment: "manual", estimatedTime: "بعد مراجعة الطلب يدوياً",
            refundPolicy: "يتم تنفيذ الطلب يدوياً بعد مراجعة الإدارة. لا يُخصم الرصيد نهائياً إلا بعد تأكيد إتمام الطلب.",
            createdAt: serverTimestamp(), updatedAt: serverTimestamp()
          });
          created++; writes++;
        }
        if (writes) await batch.commit();
      }
      setSelectedSavedAlayhamcellIds([]);
      setAlayhamcellNotice("اكتمل التوزيع: نُقلت " + moved.toLocaleString("ar") + " خدمة منشورة، وأُنشئت " + created.toLocaleString("ar") + " خدمة جديدة ضمن قسم «" + categoryLabel(savedProductsTargetCategory) + "»، وتم تجاوز " + skipped.toLocaleString("ar") + " منتج غير متاح أو غير صالح. لم تُحذف أي بيانات ولم يُرسل أي طلب للمورّد.");
    } catch (err: any) {
      setAlayhamcellError(err instanceof Error ? err.message : "تعذر نقل المنتجات المحددة إلى القسم.");
    } finally { setPublishAlayhamcellBusy(false); }
  }

  async function runAlayhamcellCatalogAudit() {
    if (!user || profile?.role !== "admin") { setAlayhamcellError("هذه العملية متاحة للمدير فقط."); return; }
    setCatalogAuditBusy(true); setAlayhamcellError(""); setAlayhamcellNotice("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/alayhamcell/catalog-audit", {
        method: "GET",
        headers: { Authorization: "Bearer " + idToken, Accept: "application/json" }
      });
      const result = await response.json();
      if (!response.ok || result?.ok !== true || result?.readOnly !== true) throw new Error(result?.error || "تعذر تدقيق كتالوج AlayhamCell.");
      setCatalogAudit(result);
      setAlayhamcellNotice("اكتمل تدقيق الكتالوج المحفوظ. التقرير للقراءة فقط ولم يتم تعديل أي منتج أو خدمة أو رصيد.");
    } catch (err) {
      setAlayhamcellError(err instanceof Error ? err.message : "تعذر تنفيذ تدقيق الكتالوج.");
    } finally { setCatalogAuditBusy(false); }
  }

  async function saveApiPricingSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!user || profile?.role !== "admin") { setError("إعدادات API متاحة للمدير فقط."); return; }
    const margin = Number(apiMarkupPercent);
    if (!Number.isFinite(margin) || margin < 0 || margin > 500) { setError("أدخل هامش ربح عام من 0 إلى 500%."); return; }
    const serviceMarkupPercentages: Record<string, number> = {};
    for (const [serviceId, rawValue] of Object.entries(apiServiceMarkupOverrides)) {
      if (rawValue.trim() === "") continue;
      const value = Number(rawValue);
      if (!Number.isFinite(value) || value < 0 || value > 500) { setError("تحقق من نسب الربح الخاصة بالخدمات؛ يجب أن تكون بين 0 و500% أو فارغة لاستخدام النسبة العامة."); return; }
      serviceMarkupPercentages[serviceId] = value;
    }
    const endpointLabels: Record<string, string> = { catalog: "كتالوج الخدمات", balance: "الاستعلام عن الرصيد", submitOrder: "إرسال طلب شحن", orderStatus: "الاستعلام عن حالة الطلب", cancelOrder: "إلغاء الطلب", accountInfo: "معلومات الحساب" };
    for (const [key, rawUrl] of Object.entries(supplierApiEndpoints)) {
      const value = rawUrl.trim();
      if (!value) continue;
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password || /token|api[_-]?key|password|secret|authorization/i.test(parsed.search)) throw new Error();
      } catch { setError(`رابط API غير آمن أو غير صحيح في خانة ${endpointLabels[key] || key}. استخدم رابط HTTPS دون وضع كلمة مرور أو مفتاح سري داخله.`); return; }
    }
    if (supplierApiEnabled && !Object.values(supplierApiEndpoints).some(value => value.trim())) { setError("أدخل رابط API واحداً على الأقل قبل تفعيل الربط."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      await setDoc(doc(db, "adminSettings", "apiPricing"), {
        defaultMarkupPercent: margin,
        serviceMarkupPercentages,
        allowApiForMappedServices,
        supplierApiEnabled,
        supplierApiEndpoints: Object.fromEntries(Object.entries(supplierApiEndpoints).map(([key, value]) => [key, value.trim()])),
        updatedAt: serverTimestamp(),
        updatedBy: user.uid
      }, { merge: true });
      setNotice("تم حفظ إعدادات API وروابط المورد. زر التفعيل يحفظ اختيارك فقط؛ لن تُرسل طلبات حقيقية حتى نكمل مطابقة طريقة الاتصال والحقول والاستجابات مع وثائق المورد ونختبرها.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر حفظ إعدادات API"); }
    finally { setBusy(false); }
  }

  async function sendAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    const title = announcementTitle.trim(), message = announcementMessage.trim();
    if (!title || !message) { setError("اكتب عنوان الرسالة ونصها."); return; }
    if (title.length > 100 || message.length > 1200) { setError("العنوان حتى 100 حرف والرسالة حتى 1200 حرف."); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      await addDoc(collection(db, "announcements"), { title, message, createdAt: serverTimestamp(), createdBy: user!.uid });
      setAnnouncementTitle(""); setAnnouncementMessage("");
      setNotice("تم إرسال الرسالة وستظهر فوراً لجميع المستخدمين المسجلين.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر إرسال الرسالة العامة"); }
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
    if (!user || profile?.role !== "admin") { setError("هذه العملية متاحة للمدير فقط."); return; }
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
              description: "خصم مقابل طلب خدمة", serviceName: order.serviceName, displayId: order.displayId,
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
        tx.set(notificationRef, { title: "تحديث حالة طلب الخدمة", message: "طلب " + order.serviceName + " (" + o.id + ") أصبح: " + (statusName[status] || status) + (status === "rejected" ? " وتم تحرير المبلغ المحجوز." : ""), kind: "order_" + status, read: false, createdAt: serverTimestamp() });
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

    const legalPath = window.location.pathname.endsWith("/") && window.location.pathname !== "/" ? window.location.pathname.slice(0, -1) : window.location.pathname;
    if (legalPath === "/privacy-policy") return <LegalPage kind="privacy" />;
    if (legalPath === "/terms") return <LegalPage kind="terms" />;
    if (legalPath === "/faq") return <FaqPage />;
    if (!authReady || (user && !profile)) return <main className="shell"><p>جارٍ تحميل المنصة...</p></main>;
  return <main className="shell">
    <header><div className="mark">I</div><div className="brand-copy"><h1>İbnalarabstore</h1><p>منصة الشحن والخدمات الرقمية</p></div>{user && <button type="button" className="notification-trigger" onClick={() => setNotificationOpen(v => !v)} aria-label="الإشعارات">🔔{(notifications.filter(n => !n.read).length + (profile?.role === "admin" ? adminInbox.filter(n => !n.read).length : 0)) > 0 && <i>{notifications.filter(n => !n.read).length + (profile?.role === "admin" ? adminInbox.filter(n => !n.read).length : 0)}</i>}</button>}{user && <button type="button" className="menu-trigger" onClick={() => setMenuOpen(v => !v)} aria-label="فتح القائمة">☰</button>}<button type="button" className="theme-toggle" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label="تبديل المظهر">{theme === "dark" ? "☀️" : "🌙"}</button></header>
    <section className="daily-counter-strip" aria-label="إحصائيات اليوم"><div className="daily-counter-heading"><span>إنجازاتنا اليوم</span><small>تتجدد يومياً عند منتصف الليل بتوقيت إسطنبول</small></div><div className="daily-counter-grid"><article className="daily-counter-card"><span className="daily-counter-icon">↗</span><div><strong>{dailyCounters.dateKey === istanbulToday ? dailyCounters.deposits.toLocaleString("ar") : "٠"}</strong><small>عملية إيداع معتمدة</small></div></article><article className="daily-counter-card"><span className="daily-counter-icon">✓</span><div><strong>{dailyCounters.dateKey === istanbulToday ? dailyCounters.shipments.toLocaleString("ar") : "٠"}</strong><small>عملية شحن مكتملة</small></div></article></div></section>
    <div className="shipping-marquee" role="region" aria-label="إعلان التواصل والطلب"><div className="shipping-marquee-track"><span>وكيل شحن IBN-ALARAB · شحن 105854105 · للطلب والاستعلام واتس <a href="https://wa.me/905366303897" target="_blank" rel="noreferrer">+905366303897</a></span><span aria-hidden="true">وكيل شحن IBN-ALARAB · شحن 105854105 · للطلب والاستعلام واتس <a href="https://wa.me/905366303897" tabIndex={-1} aria-hidden="true">+905366303897</a></span></div></div>
    {notificationOpen && user && <section className="notification-panel"><div className="notification-panel-head"><b>الإشعارات والرسائل العامة</b><button type="button" className="secondary small" onClick={() => setNotificationOpen(false)}>إغلاق</button></div><div className="push-enable-row"><button type="button" className="secondary small" disabled={busy} onClick={enablePushNotifications}>{busy ? "جارٍ التفعيل..." : "تفعيل إشعارات الهاتف 🔔"}</button>{pushStatus && <p className="muted push-status">{pushStatus}</p>}</div>{announcements.map(a => <article className="announcement-item" key={a.id}><b>{a.title}</b><p>{a.message}</p><small>رسالة من إدارة المنصة</small></article>)}{notifications.map(n => <article className={n.read ? "notification-item read" : "notification-item unread"} key={n.id} onClick={() => markNotificationRead(n)}><b>{n.title}</b><p>{n.message}</p><small>{n.read ? "تمت القراءة" : "جديد · اضغط لتحديده كمقروء"}</small></article>)}{profile?.role === "admin" && adminInbox.map(n => <article className="notification-item unread" key={n.id}><b>{n.title}</b><p>{n.message}</p><small>تنبيه وارد للإدارة</small></article>)}{!announcements.length && !notifications.length && !adminInbox.length && <p className="muted">لا توجد إشعارات حالياً.</p>}</section>}
    {menuOpen && <><button className="menu-backdrop" aria-label="إغلاق القائمة" onClick={() => setMenuOpen(false)} /><aside className="side-menu"><div className="side-menu-head"><div className="mark">I</div><div><b>{profile?.displayName || user?.email}</b><p className="muted">مرحباً بك في İbnalarabstore</p></div><button className="menu-close" onClick={() => setMenuOpen(false)}>×</button></div>{["admin", "Admin"].includes(String(profile?.role || "")) ? <>
        {([{id:"orders",label:"لوحة الطلبات",icon:"🛒"},{id:"services",label:"إدارة الخدمات",icon:"▦"},{id:"deposits",label:"طلبات الإيداع",icon:"＋"},{id:"users",label:"إدارة المستخدمين",icon:"♙"},{id:"wallets",label:"إدارة المحافظ",icon:"▣"},{id:"exchange",label:"أسعار صرف العملات",icon:"⇄"},{id:"walletRates",label:"سعر صرف المحافظ",icon:"⇄"},{id:"apiPricing",label:"تسعير API والأرباح",icon:"٪"},{id:"alayhamcellCatalog",label:"كتالوج AlayhamCell",icon:"▤"},{id:"categories",label:"إدارة الأقسام",icon:"▦"},{id:"announcements",label:"رسالة لجميع المستخدمين",icon:"✉"}] as const).map(item => <button key={item.id} className={adminTab===item.id?"side-menu-item active":"side-menu-item"} onClick={() => {setAdminTab(item.id);setMenuOpen(false);}}><span>{item.label}</span><b>{item.icon}</b></button>)}
        <button className={adminTab==="store"?"side-menu-item active":"side-menu-item"} onClick={() => {setAdminTab("store");setCustomerPage("home");setActiveCategory("");setSelected("");setMenuOpen(false);}}><span>دخول إلى المتجر</span><b>🏪</b></button>
      </> : <>
        {([{id:"home",label:"الرئيسية",icon:"⌂"},{id:"favorites",label:"خدماتي المفضلة",icon:"♥"},{id:"deposit",label:"إضافة رصيد",icon:"＋"},{id:"orders",label:"طلباتي",icon:"🛒"},{id:"wallet",label:"محفظتي",icon:"▣"},{id:"account",label:"حسابي",icon:"♙"},{id:"about",label:"من نحن",icon:"ⓘ"}] as const).map(item => <button key={item.id} className={customerPage===item.id?"side-menu-item active":"side-menu-item"} onClick={() => {setCustomerPage(item.id);setMenuOpen(false);setSelected("");}}><span>{item.label}</span><b>{item.icon}</b></button>)}
        <a className="side-menu-item side-menu-link" href="/terms" onClick={() => setMenuOpen(false)}><span>شروط الاستخدام</span><b>▤</b></a><a className="side-menu-item side-menu-link" href="/privacy-policy" onClick={() => setMenuOpen(false)}><span>سياسة الخصوصية</span><b>♧</b></a><a className="side-menu-item side-menu-link whatsapp-menu-link" href="https://wa.me/905366303897" target="_blank" rel="noreferrer"><span>تواصل مع الإدارة عبر واتساب</span><b>☏</b></a>
      </>}<div className="side-menu-bottom"><button className="secondary" onClick={() => setTheme(theme==="dark"?"light":"dark")}>{theme==="dark"?"☀️ الوضع الفاتح":"🌙 الوضع الداكن"}</button><button className="secondary" onClick={() => void signOutWithPushCleanup()}>تسجيل الخروج</button></div></aside></>}
    {!user ? <section className="panel">
      <span className="eyebrow">الحساب</span><h2>{mode === "register" ? "إنشاء حساب جديد" : "تسجيل الدخول"}</h2>
      <p className="muted">أنشئ حسابك للوصول إلى خدمات المنصة.</p>
      {error && <p className="error auth-error-banner" role="alert" aria-live="polite">{error}</p>}
      <form onSubmit={submitAuth}>
        <label>البريد الإلكتروني<input type="email" value={email} onChange={e => setEmail(e.target.value)} required /></label>
        <label>كلمة المرور<input type="password" minLength={6} value={password} onChange={e => setPassword(e.target.value)} required /></label>
        <button disabled={busy}>{busy ? "يرجى الانتظار..." : mode === "register" ? "إنشاء الحساب" : "دخول"}</button>
      </form>
      <div className="auth-divider"><span>أو</span></div>
      <button type="button" className="secondary google-auth-button" disabled={busy} onClick={() => void signInWithGoogle()}>
        {busy ? "يرجى الانتظار..." : "المتابعة باستخدام Google"}
      </button>
      <button type="button" className="link" disabled={busy} onClick={() => {setMode(mode === "register" ? "login" : "register");setError("");}}>{mode === "register" ? "لديك حساب؟ سجّل الدخول" : "ليس لديك حساب؟ أنشئ حساباً"}</button>
    </section> : <section className="panel dashboard">
      <div className="dash-head"><div><span className="eyebrow">{profile?.role === "admin" ? "لوحة الإدارة" : "حساب العميل"}</span><h2>أهلاً بك في منصتك</h2><p className="muted">{user.email}</p></div><button className="secondary small" onClick={() => void signOutWithPushCleanup()}>تسجيل الخروج</button></div>
      {profile?.role === "admin" && user.uid === "MSch8kbQtcbJd8bZwZUyMqIahcs2" && user.email?.toLowerCase() === "tammamshalesh1@gmail.com" && <section className="page-card">
        <h3>إعداد الدخول بالبريد وكلمة المرور</h3>
        {user.providerData.some(provider => provider.providerId === "password")
          ? <p className="notice" role="status">البريد وكلمة المرور مرتبطان بهذا الحساب بالفعل. يمكنك تسجيل الخروج والدخول بالبريد وكلمة المرور.</p>
          : <>
            <p className="muted">أنت مسجل الدخول بحساب Google الحالي. أضف كلمة مرور لربط مزود Password بنفس حساب Firebase دون إنشاء حساب جديد أو تغيير UID أو صلاحيات المدير.</p>
            <form onSubmit={linkAdminEmailPassword}>
              <label>كلمة المرور الجديدة<input type="password" autoComplete="new-password" minLength={6} value={adminPassword} onChange={e => setAdminPassword(e.target.value)} required /></label>
              <label>تأكيد كلمة المرور<input type="password" autoComplete="new-password" minLength={6} value={adminPasswordConfirm} onChange={e => setAdminPasswordConfirm(e.target.value)} required /></label>
              <button disabled={busy || !adminPassword || !adminPasswordConfirm}>{busy ? "جارٍ ربط كلمة المرور..." : "ربط البريد وكلمة المرور بحسابي"}</button>
            </form>
            <p className="muted">قد يطلب Google تأكيد هويتك في نافذة منبثقة. لا تشارك كلمة المرور مع أي شخص.</p>
          </>}
      </section>}
      {profile?.role === "customer" && customerPage === "home" && storeGreeting && <section className="page-card store-greeting" role="status" aria-live="polite"><p>{storeGreeting}</p></section>}
      <section className="global-search-panel" aria-label="البحث العام">
        <label htmlFor="global-site-search">البحث العام في الموقع</label>
        <input id="global-site-search" type="search" value={globalSearch} onChange={e => setGlobalSearch(e.target.value)} placeholder={profile?.role === "admin" ? "ابحث عن اسم الخدمة أو أيديها لتعديلها أو تفعيلها أو حذفها..." : "اكتب اسم التطبيق لعرض خدمات الشحن الخاصة به..."} />
        {globalSearch.trim() && <div className="global-search-results">
          {profile?.role === "admin" ? <>
            <p className="muted">نتائج البحث: {globalSearchResults.length}</p>
            {globalSearchResults.length ? globalSearchResults.map((item, index) => <div className="global-search-result" key={item.kind + item.id + index}>
              <div><span className="global-search-kind">{item.kind}</span><b>{item.title}</b><p className="muted">{item.detail}</p>
                {item.kind === "خدمة / تطبيق" && (() => { const service = services.find(s => s.id === item.id); return service ? <div className="service-actions search-service-actions"><button type="button" className="secondary small" onClick={() => { setAdminTab("services"); setAdminCategoryModal(adminServiceGroups.find(g => g.services.some(s => s.id === service.id))?.category || "غير مصنف"); setAdminServiceModalId(service.id); }}>فتح</button><button type="button" className="secondary small" disabled={CATALOG_OPERATIONS_PAUSED} onClick={() => { setAdminTab("services"); setAdminServiceModalId(service.id); startEditService(service); }}>تعديل</button><button type="button" className="secondary small" disabled={CATALOG_OPERATIONS_PAUSED || busy} onClick={() => toggleService(service)}>{service.enabled ? "إيقاف" : "تفعيل"}</button><button type="button" className="secondary small danger-button" disabled={CATALOG_OPERATIONS_PAUSED || busy} onClick={() => removeService(service)}>حذف</button></div> : null; })()}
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
      </section>
      {error && <p className="error">{error}</p>}{notice && <p className="notice">{notice}</p>}
      {profile?.role === "admin" && adminTab === "apiPricing" ? <>
        <h3>تسعير API وهامش الربح</h3>
        <section className="page-card">
          <h4>اتصال AlayhamCell — قراءة فقط</h4>
          <p className="muted">يستخدم المفتاح السري المحفوظ على Render. هذه الأزرار تقرأ بيانات الحساب والمنتجات فقط؛ لا تنشئ طلبات شراء ولا تخصم رصيداً.</p>
          <div className="service-actions">
            <button type="button" disabled={alayhamcellBusy} onClick={() => loadAlayhamcellData("profile")}>{alayhamcellBusy ? "جارٍ الاتصال..." : "فحص الاتصال وقراءة الرصيد"}</button>
            <button type="button" className="secondary" disabled={alayhamcellBusy} onClick={() => loadAlayhamcellData("products")}>جلب كتالوج المنتجات</button>
          </div>
          {alayhamcellError && <p className="error">{alayhamcellError}</p>}
          {alayhamcellNotice && <p className="notice">{alayhamcellNotice}</p>}
          {alayhamcellProfile && <div className="page-card"><b>بيانات حساب المورد</b><p>الرصيد: {alayhamcellProfile.balance ?? "غير متوفر"} {alayhamcellCurrency || "عملة غير محددة"}</p><p>البريد: {alayhamcellProfile.email ?? "غير متوفر"}</p></div>}
          {alayhamcellProducts.length > 0 && <div className="page-card"><b>المنتجات المسترجعة: {alayhamcellProducts.length}</b><div className="table-wrap"><table><thead><tr><th>معرّف المورد</th><th>اسم المنتج</th><th>القسم</th><th>السعر</th><th>التوفر</th></tr></thead><tbody>{alayhamcellProducts.slice(0, 100).map((item: any, index: number) => <tr key={String(item.id ?? index)}><td>{item.id ?? "—"}</td><td>{item.name ?? "—"}</td><td>{item.category_name ?? "—"}</td><td>{item.price ?? "—"}</td><td>{item.available === false ? "غير متاح" : "متاح"}</td></tr>)}</tbody></table></div>{alayhamcellProducts.length > 100 && <p className="muted">يعرض أول 100 منتج فقط في هذه الشاشة.</p>}</div>}
        </section>

        <section className="page-card">
          <p className="muted">هذه الإعدادات لا تغيّر أسعار خدمات AlayhamCell المنشورة. أسعار البيع لهذه الخدمات تُعدّل يدوياً من إدارة الخدمات، ولا نطبق هامشاً تلقائياً عليها.</p>
          <form onSubmit={saveApiPricingSettings}>
            <section className="page-card">
              <h4>اتصال المورد API</h4>
              <label className="checkbox-label"><input type="checkbox" checked={supplierApiEnabled} onChange={e => setSupplierApiEnabled(e.target.checked)} /> تفعيل ربط API الرئيسي</label>
              <p className="muted">اتركه متوقفاً إلى أن تُدخل الروابط ونكمل إعداد طريقة المصادقة والطلبات. إيقافه يمنع اعتماد الربط الآلي عند اكتمال التكامل.</p>
              {([
                ["catalog", "1. رابط كتالوج الخدمات"],
                ["balance", "2. رابط الاستعلام عن الرصيد"],
                ["submitOrder", "3. رابط إرسال طلب الشحن"],
                ["orderStatus", "4. رابط الاستعلام عن حالة الطلب"],
                ["cancelOrder", "5. رابط إلغاء الطلب (إن كان مدعوماً)"],
                ["accountInfo", "6. رابط معلومات الحساب (إن كان مدعوماً)"]
              ] as [string, string][]).map(([key, label]) => <label key={key}>{label}<input type="url" inputMode="url" autoComplete="off" placeholder="https://..." value={supplierApiEndpoints[key] || ""} onChange={e => setSupplierApiEndpoints(current => ({ ...current, [key]: e.target.value }))} /></label>)}
              <p className="muted">أدخل الروابط بالترتيب الذي يرسله لك المورد. اترك أي رابط غير متوفر فارغاً. لا تضع مفتاح API أو كلمة المرور داخل الرابط؛ سنضيف بيانات المصادقة لاحقاً في الخادم بشكل سري.</p>
            </section>
            <label>هامش الربح العام الافتراضي لجميع خدمات API (%)<input type="number" min="0" max="500" step="0.01" value={apiMarkupPercent} onChange={e => setApiMarkupPercent(e.target.value)} required /></label>
            <p className="muted">يمكنك تخصيص نسبة مستقلة لأي خدمة أدناه. اترك الحقل فارغاً لتستخدم الخدمة النسبة العامة ({apiMarkupPercent || "20"}%). النسبة الخاصة تتقدم على النسبة العامة.</p>
            <div className="api-service-markups">{services.length === 0 ? <p className="muted">لا توجد خدمات محمّلة حالياً.</p> : services.map(service => <div className="api-service-markup-row" key={service.id}><div><b>{service.name}</b><p className="muted">{service.category} · {service.currency}</p></div><label>نسبة هذه الخدمة (%)<input aria-label={`نسبة ربح ${service.name}`} type="number" min="0" max="500" step="0.01" placeholder={`عام: ${apiMarkupPercent || "20"}%`} value={apiServiceMarkupOverrides[service.id] ?? ""} onChange={e => setApiServiceMarkupOverrides(current => ({ ...current, [service.id]: e.target.value }))} /></label><button type="button" className="secondary small" disabled={!apiServiceMarkupOverrides[service.id]} onClick={() => setApiServiceMarkupOverrides(current => { const next = { ...current }; delete next[service.id]; return next; })}>استخدام العام</button></div>)}</div>
            <label className="checkbox-label"><input type="checkbox" checked={allowApiForMappedServices} onChange={e => setAllowApiForMappedServices(e.target.checked)} /> السماح باستخدام API للخدمات التي يكتمل ربطها فقط</label>
            <p className="muted">مثال: تكلفة 100 TRY × (1 + 20 ÷ 100) = سعر بيع 120 TRY، والربح الإجمالي 20 TRY.</p>
            <p className="muted">حالة الربط: بانتظار وثائق API الرسمية من المزوّد. هذا الإعداد لا يفعّل إرسال الطلبات تلقائياً ولا يغيّر أسعار الخدمات الحالية.</p>
            {apiPricingUpdatedAt && <p className="muted">تم حفظ إعدادات التسعير مسبقاً.</p>}
            <button disabled={busy}>حفظ إعدادات تسعير API</button>
          </form>
        </section>
      </> : profile?.role === "admin" && adminTab === "alayhamcellCatalog" ? <ApprovedAlayhamCatalog user={user} /> : profile?.role === "admin" && adminTab === "categories" ? <StoreCategoryManagement user={user} /> : profile?.role === "admin" && adminTab === "exchange" ? <>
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
       </> : ["admin", "Admin"].includes(String(profile?.role || "")) && adminTab === "walletRates" ? <>
         <h3>سعر صرف المحافظ</h3>
         <section className="page-card">
           <p className="muted">هذه الأسعار مستقلة عن أسعار صرف العملات العامة، وتُستخدم فقط عند اعتماد الإيداعات. يتم تحويل USD وSYP إلى TRY، بينما يضاف إيداع TRY كما هو.</p>
           <form onSubmit={async e => { e.preventDefault(); if (!user || !["admin", "Admin"].includes(String(profile?.role || ""))) return; const values = [Number(walletRateUsdFrom), Number(walletRateUsdTo), Number(walletRateSypFrom), Number(walletRateSypTo)]; if (values.some(n => !Number.isFinite(n) || n <= 0 || n > 1000000000000)) { setError("أدخل قيماً موجبة وصحيحة."); return; } setBusy(true); setError(""); setNotice(""); try { const idToken = await user.getIdToken(); const response = await fetch("https://ibnalarabstore-telegram.onrender.com/api/admin/wallet-deposit-rates", { method: "PUT", headers: { "Content-Type": "application/json", Authorization: "Bearer " + idToken }, body: JSON.stringify({ usdFrom: values[0], usdToTry: values[1], sypFrom: values[2], sypToTry: values[3] }) }); const result = await response.json().catch(() => ({})); if (!response.ok || !result.ok) throw new Error(result.error || "تعذر حفظ أسعار الصرف."); setNotice("تم حفظ أسعار صرف المحافظ، وستُطبق عند اعتماد طلبات الإيداع."); } catch (err) { setError(err instanceof Error ? err.message : "تعذر حفظ الأسعار."); } finally { setBusy(false); } }}>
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
       </> : profile?.role === "admin" && adminTab === "announcements" ? <>
        <h3>إرسال رسالة عامة لجميع المستخدمين</h3>
        <section className="page-card"><p className="muted">ستظهر الرسالة فوراً في مركز الإشعارات لدى جميع المستخدمين المسجلين، ويمكن استخدامها للإعلانات والتنبيهات والصيانة.</p>
          <form onSubmit={sendAnnouncement}><label>عنوان الرسالة<input value={announcementTitle} onChange={e=>setAnnouncementTitle(e.target.value)} maxLength={100} required /></label><label>نص الرسالة<textarea value={announcementMessage} onChange={e=>setAnnouncementMessage(e.target.value)} maxLength={1200} rows={4} required /></label><button disabled={busy}>إرسال للجميع</button></form>
        </section>
      </> : profile?.role === "admin" && adminTab === "services" ? <>
        <section className="page-card"><h3>حالة الكتالوج وإدارة الخدمات</h3>
          <p className="muted">{CATALOG_PAUSED_MESSAGE} تم تعطيل الحذف والمزامنة. {APPROVED_CATALOG_MODE_ENABLED ? "الكتالوج المعتمد يُعرض من الخادم للقراءة فقط." : "تحميل الخدمات متاح يدوياً على صفحات محدودة فقط، دون مستمع مباشر أو مسح كامل تلقائي."}</p>
          {APPROVED_CATALOG_MODE_ENABLED ? <p className="muted">تُحمّل المنتجات المعتمدة من واجهة الكتالوج العامة للقراءة فقط؛ لا حاجة لقراءة مستندات services من Firestore.</p> : <>
            <div className="service-actions">
              <button type="button" className="secondary" disabled={servicesLoading} onClick={() => void loadAdminServicesPage(true)}>{servicesLoading ? "جارٍ تحميل الصفحة..." : services.length ? "إعادة تحميل أول 50 خدمة" : "تحميل أول 50 خدمة"}</button>
              {servicesHasMore && <button type="button" className="secondary" disabled={servicesLoading} onClick={() => void loadAdminServicesPage(false)}>{servicesLoading ? "جارٍ التحميل..." : "تحميل 50 خدمة إضافية"}</button>}
            </div>
            <p className="muted">المحمّل حالياً: {services.length.toLocaleString("ar")} خدمة. كل ضغطة تقرأ حتى 50 مستنداً من Firestore، ولا يتم تحميل صفحات إضافية إلا بطلبك.</p>
          </>}
        </section>
        <section className="page-card"><h3>إدارة أقسام المتجر</h3>
           {APPROVED_CATALOG_MODE_ENABLED ? <>
             <p className="muted">الأقسام تُستخرج تلقائياً من تصنيفات المنتجات المعتمدة لدى المورد. الأسماء والترتيب مطابقان لملف الاستيراد، ولا تُقرأ إعدادات الأقسام القديمة من Firestore ولا تُجرى أي كتابة عليها.</p>
             <div className="admin-modal-service-list">{storeCategories.map(category=><div className="admin-modal-service-item" key={category}><span><b>{category}</b><small>{services.filter(service=>getMainServiceCategory(service)===category && isCustomerCatalogServiceVisible(service)).length} منتجاً منشوراً</small></span></div>)}</div>
             {!storeCategories.length && <p className="muted">لا توجد تصنيفات في الكتالوج المنشور حالياً.</p>}
           </> : <>
             <p className="muted">تعديلات الأقسام والنقل متوقفة مع الكتالوج.</p>
             <form onSubmit={addStoreCategory}><label>اسم القسم الجديد<input value={newStoreCategoryName} onChange={e=>setNewStoreCategoryName(e.target.value)} maxLength={60} placeholder="مثال: بطاقات الألعاب" required /></label><button disabled={CATALOG_OPERATIONS_PAUSED || busy || !newStoreCategoryName.trim()}>إضافة قسم</button></form>
             <div className="admin-modal-service-list">{storeCategories.map((category,index)=><div className="admin-modal-service-item" key={category}><span><b>{categoryLabel(category)}</b><small>{services.filter(service=>getMainServiceCategory(service)===category).length} خدمة</small></span><button type="button" className="secondary small" disabled={CATALOG_OPERATIONS_PAUSED || busy || index===0} onClick={()=>moveStoreCategory(category,-1)}>↑</button><button type="button" className="secondary small" disabled={CATALOG_OPERATIONS_PAUSED || busy || index===storeCategories.length-1} onClick={()=>moveStoreCategory(category,1)}>↓</button></div>)}</div>
             <label>القسم المراد حذفه<select value={deleteCategoryTarget} onChange={e=>setDeleteCategoryTarget(e.target.value)}>{storeCategories.map(category=><option key={category} value={category}>{categoryLabel(category)}</option>)}</select></label>
             <label>نقل خدماته إلى<select value={moveServicesToCategory} onChange={e=>setMoveServicesToCategory(e.target.value)}>{storeCategories.filter(category=>category!==deleteCategoryTarget).map(category=><option key={category} value={category}>{categoryLabel(category)}</option>)}</select></label>
             <button type="button" className="danger" disabled={CATALOG_OPERATIONS_PAUSED || busy || storeCategories.length<2} onClick={deleteStoreCategory}>حذف القسم ونقل خدماته</button>
             <hr /><p className="muted">تعديل اسم قسم موجود:</p><form onSubmit={saveCategoryRename}><label>القسم<select value={categoryRenameBase} onChange={e => {setCategoryRenameBase(e.target.value);setCategoryRenameValue(storeCategoryNames[e.target.value] || e.target.value);}}>{storeCategories.map(category => <option key={category} value={category}>{categoryLabel(category)}</option>)}</select></label><label>الاسم الجديد<input value={categoryRenameValue} onChange={e=>setCategoryRenameValue(e.target.value)} maxLength={60} required /></label><button disabled={CATALOG_OPERATIONS_PAUSED || busy || !categoryRenameValue.trim()}>حفظ اسم القسم</button></form>
           </>}
         </section><h3>إضافة خدمة جديدة</h3>
        <p className="muted">عمليات نشر وتعديل الكتالوج متوقفة حتى يطلب المالك إعادة تشغيلها.</p>
          <form onSubmit={addService}>
          <label>اسم الخدمة<input value={newName} onChange={e => setNewName(e.target.value)} required /></label>
          <label>التصنيف<select value={newCategory} onChange={e => setNewCategory(e.target.value)}>{mainStoreCategories.map(category => <option key={category}>{category}</option>)}<option>شحن ألعاب</option><option>تطبيقات بث ومحادثة</option><option>رصيد هاتف تركي</option><option>رصيد هاتف سوري</option><option>تحويل شام كاش - طلب يدوي</option></select></label>
          <div className="two"><label>كمية الباقة (مثلاً 500 ماسة)<input type="number" min="1" step="1" value={newPackageQuantity} onChange={e => setNewPackageQuantity(e.target.value)} required /></label><label>سعر الباقة بالكامل<input type="number" min="0.01" step="0.01" value={newPrice} onChange={e => setNewPrice(e.target.value)} required /></label></div><label>العملة<select value={newCurrency} onChange={e => setNewCurrency(e.target.value)}><option>TRY</option><option>USD</option><option>SYP</option></select></label>
          <label>وقت التنفيذ المتوقع<input value={newEstimatedTime} onChange={e=>setNewEstimatedTime(e.target.value)} maxLength={120} placeholder="مثال: من 5 إلى 30 دقيقة، أو حسب المزود" /></label>
          <label>سياسة الاسترداد لهذه الخدمة<textarea value={newRefundPolicy} onChange={e=>setNewRefundPolicy(e.target.value)} maxLength={500} rows={3} placeholder="وضح متى يمكن الإلغاء أو الاسترداد وفق طبيعة الخدمة" /></label>
          <button disabled={CATALOG_OPERATIONS_PAUSED || busy}>إضافة الخدمة</button>
        </form>
        <h3>الخدمات المضافة</h3>
        <p className="muted">اضغط على أي قسم لفتح نافذة خدماته، ثم اضغط على الخدمة لفتح نافذة الشحن والتفاصيل الخاصة بها وإجراءات إدارتها.</p>
        <div className="category-grid admin-category-grid">
          <button type="button" className="category-card" onClick={() => setAdminCategoryModal("الكل")}><span className="category-image">☷</span><strong>كل الأقسام</strong><span className="category-open-hint">{services.length} خدمة · فتح الخدمات</span></button>
          {adminServiceGroups.map(group => <button type="button" className="category-card" key={group.category} onClick={() => setAdminCategoryModal(group.category)}>
            <span className="category-image">{group.category === "غير مصنف" ? "?" : <CategoryArtwork name={group.category} displayName={categoryLabel(group.category)} imageUrl={categoryImages[group.category]} />}</span>
            <strong>{categoryLabel(group.category)}</strong><span className="category-open-hint">{group.services.length} خدمة · فتح الخدمات</span>
          </button>)}
        </div>
        {adminCategoryModal && <div className="order-modal-backdrop admin-catalog-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) setAdminCategoryModal(null); }}>
          <section className="order-modal admin-catalog-modal" role="dialog" aria-modal="true" aria-labelledby="admin-category-modal-title">
            <div className="order-modal-head"><div className="order-modal-service"><b id="admin-category-modal-title">{adminCategoryModal === "الكل" ? "جميع الخدمات" : categoryLabel(adminCategoryModal)}</b></div><button type="button" className="secondary small" onClick={() => setAdminCategoryModal(null)}>إغلاق</button></div>
            <p className="muted">{adminServiceGroups.filter(group => adminCategoryModal === "الكل" || group.category === adminCategoryModal).reduce((total, group) => total + group.services.length, 0)} خدمة ضمن هذا العرض. اختر خدمة لفتح نافذتها.</p>
            <div className="service-actions" style={{alignItems:"center",flexWrap:"wrap",marginBottom:12}}>
              <label><input type="checkbox" checked={adminServiceGroups.filter(group => adminCategoryModal === "الكل" || group.category === adminCategoryModal).flatMap(group => group.services).length > 0 && adminServiceGroups.filter(group => adminCategoryModal === "الكل" || group.category === adminCategoryModal).flatMap(group => group.services).every(service => selectedAdminServiceIds.includes(service.id))} onChange={e => setSelectedAdminServiceIds(e.target.checked ? adminServiceGroups.filter(group => adminCategoryModal === "الكل" || group.category === adminCategoryModal).flatMap(group => group.services).map(service => service.id) : [])} /> تحديد كل المنتجات</label>
              <select value={moveServicesToCategory} onChange={e => setMoveServicesToCategory(e.target.value)}>{storeCategories.map(category => <option key={category} value={category}>{categoryLabel(category)}</option>)}</select>
              <button type="button" className="secondary small" disabled={CATALOG_OPERATIONS_PAUSED || busy || selectedAdminServiceIds.length === 0} onClick={moveSelectedServices}>نقل المحدد ({selectedAdminServiceIds.length})</button>
            </div>
            <div className="admin-modal-service-list">
              {adminServiceGroups.filter(group => adminCategoryModal === "الكل" || group.category === adminCategoryModal).flatMap(group => group.services).map(service => <div className="admin-modal-service-item" key={service.id}>
                <input type="checkbox" aria-label={"تحديد " + service.name} checked={selectedAdminServiceIds.includes(service.id)} onChange={e => setSelectedAdminServiceIds(current => e.target.checked ? [...current, service.id] : current.filter(id => id !== service.id))} />
                <ServiceArtwork name={service.name} imageUrl={service.imageUrl} category={service.category} serviceId={service.supplierProductId || service.id} />
                <span><b>{service.name}</b><small>{categoryLabel(getMainServiceCategory(service))} · {money(service.price,service.currency)}</small><small>{service.enabled ? "مفعّلة" : "متوقفة"}</small></span>
                <button type="button" className="secondary small" onClick={() => setAdminServiceModalId(service.id)}>فتح ←</button>
              </div>)}
              {adminServiceGroups.filter(group => adminCategoryModal === "الكل" || group.category === adminCategoryModal).every(group => group.services.length === 0) && <p className="muted">لا توجد خدمات في هذا القسم.</p>}
            </div>
          </section>
        </div>}
        {adminModalService && <div className="order-modal-backdrop admin-service-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) { setAdminServiceModalId(null); setEditingService(null); } }}>
          <section className="order-modal admin-service-modal" role="dialog" aria-modal="true" aria-labelledby="admin-service-modal-title">
            <div className="order-modal-head">
              <span className="order-price-badge">{money(adminModalService.price,adminModalService.currency)}</span>
              <div className="order-modal-service"><ServiceArtwork name={adminModalService.name} imageUrl={adminModalService.imageUrl} category={adminModalService.category} serviceId={adminModalService.supplierProductId || adminModalService.id} className="admin-service-artwork" /><b id="admin-service-modal-title">{adminModalService.name}</b></div>
            </div>
            <div className="order-modal-summary">
              <label><span>القسم</span><strong>{adminModalService.category}</strong></label>
              <label><span>حالة الخدمة</span><strong>{adminModalService.enabled ? "مفعّلة" : "متوقفة"}</strong></label>
              <label><span>كمية الباقة</span><strong>{adminModalService.packageQuantity ?? 1}</strong></label>
              <label><span>رسوم الخدمة</span><strong>{money(Number(adminModalService.serviceFee ?? 0),adminModalService.currency)}</strong></label>
              {adminModalService.provider === "alayhamcell" && <label><span>سعر المورد الأصلي</span><strong>{adminModalService.supplierPrice ?? "غير متوفر"} TRY</strong></label>}
            </div>
            <div className="service-terms-inline"><p><b>نافذة الشحن:</b> هذه هي معلومات الخدمة التي تظهر للعميل عند فتح نافذة الشحن.</p><p><b>بيانات مطلوبة:</b> رقم الهاتف أو معرّف الحساب أو الاشتراك/الفاتورة بحسب نوع الخدمة.</p><p><b>وقت التنفيذ المتوقع:</b> {adminModalService.estimatedTime || "غير محدد بعد"}</p><p><b>سياسة الاسترداد:</b> {adminModalService.refundPolicy || "تُراجع الحالة وفق شروط الاستخدام وطبيعة الخدمة."}</p></div>\n            <div className="order-modal-form admin-shipping-preview"><h4>معاينة نافذة الشحن</h4><div className="order-modal-summary"><label><span>السعر</span><strong>{adminModalService.allowCustomAmount ? "حسب المبلغ" : money(adminModalService.price,adminModalService.currency)}</strong></label><label><span>الكمية</span><input className="modal-number" type="number" value="1" disabled /></label></div><label className="order-target-field"><input disabled placeholder={adminModalService.allowCustomAmount ? "رقم الهاتف أو رقم الاشتراك / الفاتورة" : "معرّف الحساب أو التطبيق المطلوب شحنه"} /></label><p className="muted">هذه معاينة لشكل نافذة الشحن فقط؛ لا تنشئ طلباً ولا تخصم أي رصيد من لوحة المدير.</p></div>
            <div className="service-actions admin-service-modal-actions">
              <button type="button" className="secondary small" disabled={CATALOG_OPERATIONS_PAUSED || busy} onClick={() => startEditService(adminModalService)}>تعديل الخدمة</button>
              <button type="button" className="secondary small" disabled={CATALOG_OPERATIONS_PAUSED || busy} onClick={() => toggleService(adminModalService)}>{adminModalService.enabled ? "إيقاف الخدمة" : "تفعيل الخدمة"}</button>
              <button type="button" className="secondary small danger-button" disabled={CATALOG_OPERATIONS_PAUSED || busy} onClick={() => removeService(adminModalService)}>حذف الخدمة</button>
              <button type="button" className="secondary small" onClick={() => { setAdminServiceModalId(null); setEditingService(null); }}>إغلاق</button>
            </div>
            {editingService === adminModalService.id && <form className="edit-service-form" onSubmit={saveServiceEdit}><h4>تعديل الخدمة</h4>{adminModalService.provider === "alayhamcell" && <p className="muted">سعر المورد الأصلي: {adminModalService.supplierPrice ?? "غير متوفر"} TRY. عدّل سعر البيع بحرية؛ لن تتغير تكلفة المورد المحفوظة.</p>}<label>اسم الخدمة<input value={editName} onChange={e => setEditName(e.target.value)} required /></label><label>التصنيف<select value={editCategory} onChange={e => setEditCategory(e.target.value)}>{mainStoreCategories.map(category => <option key={category}>{category}</option>)}<option>شحن ألعاب</option><option>تطبيقات بث ومحادثة</option><option>رصيد هاتف تركي</option><option>رصيد هاتف سوري</option><option>تحويل شام كاش - طلب يدوي</option></select></label><div className="two"><label>كمية الباقة<input type="number" min="1" step="1" value={editPackageQuantity} onChange={e => setEditPackageQuantity(e.target.value)} required /></label><label>سعر الباقة بالكامل<input type="number" min="0.01" step="0.01" value={editPrice} onChange={e => setEditPrice(e.target.value)} max="100000000" required /></label></div><label>العملة<select value={editCurrency} onChange={e => setEditCurrency(e.target.value)}><option>TRY</option><option>USD</option><option>SYP</option></select></label><label>وقت التنفيذ المتوقع<input value={editEstimatedTime} onChange={e=>setEditEstimatedTime(e.target.value)} maxLength={120} /></label><label>سياسة الاسترداد<textarea value={editRefundPolicy} onChange={e=>setEditRefundPolicy(e.target.value)} maxLength={500} rows={3} /></label><div className="service-actions"><button disabled={CATALOG_OPERATIONS_PAUSED || busy}>حفظ التعديلات</button><button type="button" className="secondary" onClick={() => setEditingService(null)}>إلغاء</button></div></form>}
          </section>
        </div>}
      </> : profile?.role === "admin" && adminTab === "orders" ? <>
        <h3>الطلبات</h3>
        <section className="manual-order-check-panel" aria-label="الفحص اليدوي لطلبات المورد">
          <div className="manual-order-check-copy">
            <strong>فحص حالة طلبات المورد</strong>
            <p>الطلبات الآلية قيد التنفيذ فقط · حتى 10 طلبات في كل ضغطة</p>
          </div>
          <button type="button" className="manual-order-check-button" onClick={manuallyCheckProcessingApiOrders} disabled={manualOrderCheckBusy || !orders.some(o=>o.status==="processing" && o.fulfillment==="api" && !["reject","rejected"].includes(String(o.supplierStatus||"")))}>
            {manualOrderCheckBusy ? "جارٍ الفحص..." : "فحص الطلبات الآن"}
          </button>
          <p className="manual-order-check-note">تعمل متابعة نتائج AlayhamCell تلقائياً كل 15 دقيقة بحد أقصى 10 طلبات في الدفعة، دون إرسال طلب شراء جديد. تبقى النتائج غير المعروفة قيد التنفيذ حتى تراجعها الإدارة. ويمكن إجراء فحص يدوي محدود عند الحاجة.</p>
        </section>
        <section className="admin-orders-toolbar">
          <div className="admin-orders-dates"><label>من تاريخ<input type="date" value={orderDateFrom} onChange={e=>setOrderDateFrom(e.target.value)} /></label><label>إلى تاريخ<input type="date" value={orderDateTo} onChange={e=>setOrderDateTo(e.target.value)} /></label><button type="button" className="admin-orders-search-button" aria-label="بحث" onClick={()=>setOrderSearch(value=>value.trim())}>⌕</button></div>
          <label className="admin-orders-search">بحث<input type="search" value={orderSearch} onChange={e=>setOrderSearch(e.target.value)} placeholder="رقم الطلب أو العميل أو الخدمة أو البيان..." /></label>
        </section>
        <div className="admin-order-filter-row">{[["all","الكل"],["pending","انتظار"],["processing","قيد التنفيذ"],["completed","مقبول"],["rejected","مرفوض"]].map(([value,label])=><button type="button" key={value} className={orderStatusFilter===value?"active":""} onClick={()=>setOrderStatusFilter(value)}><span>{value==="all"?orders.length:orders.filter(o=>o.status===value).length}</span>{label}</button>)}</div>
        <div className="admin-order-filter-row admin-order-source-row">{[["all","الكل"],["manual","يدوي"],["api","API"]].map(([value,label])=><button type="button" key={value} className={orderSourceFilter===value?"active":""} onClick={()=>setOrderSourceFilter(value)}><span>{value==="all"?orders.length:orders.filter(o=>(o.fulfillment==="api"?"api":"manual")===value).length}</span>{label}</button>)}</div>
        <div className="admin-orders-total"><strong>إجمالي المعروض: {(["TRY","USD","SYP"] as const).filter(currency=>adminOrdersFiltered.some(o=>o.currency===currency)).map(currency=>money(adminOrdersFiltered.filter(o=>o.currency===currency).reduce((sum,o)=>sum+Number(o.amount||0),0),currency)).join(" · ") || "0"}</strong><button type="button" onClick={exportOrdersCsv} disabled={!adminOrdersFiltered.length}>تصدير Excel</button></div>
        <p className="muted admin-orders-count">عرض {adminOrdersFiltered.length} من أصل {orders.length} طلب · الأوقات بتوقيت إسطنبول</p>
        {adminOrdersFiltered.length ? adminOrdersFiltered.map(o => <article className="order-row admin-order-card" key={o.id}><div className="admin-order-main"><div className="admin-order-title"><b>رقم عملية الشحن {o.supplierOrderId || o.displayId || o.id}</b><span className={"admin-order-status status-"+o.status}>{statusName[o.status] ?? o.status}</span></div><p className="muted">{o.serviceName}</p>{(() => { const supplierProductId = services.find(service => service.id === o.serviceId)?.supplierProductId; return supplierProductId ? <p className="muted">معرّف المنتج لدى المورد: {supplierProductId}</p> : null; })()}<p className="muted">التاريخ والوقت: <b>{orderDateTime(o.createdAt)}</b></p><p className="muted">العميل: {o.customerName || o.customerEmail || o.userId}</p><p className="muted">البريد: {o.customerEmail || "غير متوفر"}</p><p className="muted">البيان: {o.target}</p><p className="muted">الكمية: {o.quantity ?? 1} × {money(o.unitPrice ?? o.amount,o.currency)}</p>{Number(o.serviceFee ?? 0)>0&&<p className="muted">رسوم الخدمة: {money(Number(o.serviceFee),o.currency)}</p>}<p className="muted admin-order-amount">الإجمالي: {money(o.amount,o.currency)}</p>{o.serviceCurrency && o.serviceCurrency !== o.currency && <p className="muted">سعر الخدمة الأصلي: {money(Number(o.serviceAmount || 0),o.serviceCurrency)} · معامل التحويل: {Number(o.exchangeRate || 0).toLocaleString("ar",{maximumFractionDigits:6})}</p>}<p className="muted">نوع التنفيذ: {o.fulfillment==="api"?"شراء مباشر عبر API":"يدوي"}</p>{o.fulfillment==="api" && o.supplierOrderId && <p className="muted">رقم عملية المورد: <b>{o.supplierOrderId}</b></p>}{o.fulfillment==="api" && <p className="muted">حالة المورد: {o.supplierStatus==="accept"?"اكتمل الشحن":o.supplierStatus==="reject"?"رفض":o.supplierStatus==="wait"?"انتظار":o.supplierStatus==="dispatching"?"جارٍ الإرسال":"قيد التحقق"}</p>}</div>{o.status === "processing" ? <select aria-label={"تغيير حالة الطلب "+(o.displayId||o.id)} value={o.status} onChange={e=>changeStatus(o,e.target.value)}><option value="processing">قيد التنفيذ</option><option value="completed">مكتمل</option><option value="rejected">مرفوض</option></select> : <span className="muted" aria-label="حالة نهائية غير قابلة للتعديل">{statusName[o.status] ?? o.status} · نهائي</span>}</article>) : <p className="muted">لا توجد طلبات تطابق البحث والفلاتر المحددة.</p>}
      </> : profile?.role === "admin" && adminTab === "deposits" ? <>
        <h3>طلبات إيداع الرصيد</h3>
        {depositRequests.length ? depositRequests.map(r => <div className="order-row" key={r.id}><div><b>رقم الإيداع: {r.displayId || r.id}</b><p className="muted">{walletUsers.find(u => u.uid === r.userId)?.email || r.userId}</p><p className="muted">المبلغ: {money(r.amount,r.currency)} · الطريقة: {r.method}</p><p className="muted">المرجع: {r.reference || "لم يضف مرجعاً"} · الحالة: {r.status === "pending" ? "قيد المراجعة" : r.status === "approved" ? "مقبول" : "مرفوض"}</p></div>{r.status === "pending" && <div className="service-actions"><button className="small" disabled={busy} onClick={() => reviewDeposit(r,"approved")}>اعتماد وإضافة الرصيد</button><button className="secondary small danger-button" disabled={busy} onClick={() => reviewDeposit(r,"rejected")}>رفض</button></div>}</div>) : <p className="muted">لا توجد طلبات إيداع.</p>}
      </> : profile?.role === "admin" && adminTab === "users" ? <>
        <h3>إدارة المستخدمين</h3>
        <p className="muted">عرض حسابات المسجلين في المنصة والانتقال مباشرة إلى إدارة محفظة كل مستخدم.</p>
        <label>بحث بالبريد الإلكتروني أو الاسم أو رقم الحساب<input value={userSearch} onChange={e => setUserSearch(e.target.value)} placeholder="اكتب للبحث..." /></label>
        
        {selectedPricingUser && <section className="panel user-pricing-panel"><div className="section-heading"><h3>تحديد نسب الربح للمستخدم</h3><button type="button" className="secondary small" onClick={() => setSelectedPricingUser("")}>إغلاق</button></div>
          <label>المستخدم<select value={selectedPricingUser} onChange={e => { const nextUser = walletUsers.find(x => x.uid === e.target.value); setSelectedPricingUser(e.target.value); setPricingGeneralPercent(nextUser?.customMarkupPercent !== undefined ? String(nextUser.customMarkupPercent) : ""); setPricingAppPercent(""); }}><option value="">اختر مستخدماً</option>{walletUsers.map(u => <option key={u.uid} value={u.uid}>{u.email || u.uid}</option>)}</select></label>
          <div className="service-actions pricing-mode-actions"><button type="button" className={pricingMode === "general" ? "" : "secondary"} aria-pressed={pricingMode === "general"} onClick={() => setPricingMode("general")}>نسبة ربح عامة %</button><button type="button" className={pricingMode === "app" ? "" : "secondary"} aria-pressed={pricingMode === "app"} onClick={() => setPricingMode("app")}>نسبة ربح لكل تطبيق %</button></div>
          {pricingMode === "general" ? <form onSubmit={saveUserGeneralMarkup}><p className="muted">تُضاف هذه النسبة إلى السعر الأساسي لجميع تطبيقات وخدمات المستخدم، ما لم تحدد نسبة خاصة لتطبيق معين.</p><label>نسبة الربح العامة %<input type="number" min="0" max="1000" step="0.01" value={pricingGeneralPercent} onChange={e => setPricingGeneralPercent(e.target.value)} placeholder="مثال: 20" required /></label><p className="muted">النسبة المحفوظة حالياً: {walletUsers.find(u => u.uid === selectedPricingUser)?.customMarkupPercent !== undefined ? Number(walletUsers.find(u => u.uid === selectedPricingUser)?.customMarkupPercent) + "%" : "لم يتم تحديد نسبة عامة"}</p><button disabled={busy}>حفظ النسبة العامة</button></form> : <form onSubmit={saveUserAppMarkup}><p className="muted">حدد التطبيق ثم نسبة الربح. تُطبّق على جميع خدمات هذا التطبيق، وتكون لها الأولوية على النسبة العامة.</p><label>التطبيق<select value={pricingAppName} onChange={e => { setPricingAppName(e.target.value); const group = customerSearchAppGroups.find(item => item.appName === e.target.value); const u = walletUsers.find(item => item.uid === selectedPricingUser); const values = group?.services.map(service => u?.customServiceMarkupPercents?.[service.id]).filter(value => value !== undefined) ?? []; setPricingAppPercent(values.length && values.every(value => value === values[0]) ? String(values[0]) : ""); }} required><option value="">اختر التطبيق</option>{customerSearchAppGroups.map(group => <option key={group.appName} value={group.appName}>{group.appName} ({group.services.length} خدمة)</option>)}</select></label><label>نسبة ربح التطبيق %<input type="number" min="0" max="1000" step="0.01" value={pricingAppPercent} onChange={e => setPricingAppPercent(e.target.value)} placeholder="مثال: 30" required /></label><div className="service-actions"><button disabled={busy || !pricingAppName}>حفظ نسبة التطبيق</button><button type="button" className="secondary" disabled={busy || !pricingAppName} onClick={resetUserAppMarkup}>إلغاء نسبة التطبيق</button></div></form>}
        </section>}
        {walletUsers.filter(u => ((u.email || "") + " " + (u.displayName || "") + " " + (u.accountNumber || "") + " " + u.uid).toLowerCase().includes(userSearch.trim().toLowerCase())).length ? walletUsers.filter(u => ((u.email || "") + " " + (u.displayName || "") + " " + u.uid).toLowerCase().includes(userSearch.trim().toLowerCase())).map(u => <div className="order-row" key={u.uid}><div><b>{u.displayName || "مستخدم بدون اسم"}</b><p className="muted">{u.email || "بدون بريد إلكتروني"}</p><p className="muted">رقم الحساب: {u.accountNumber || "قيد الإنشاء"}</p><span className="status">{String(u.role).toLowerCase() === "admin" ? "مدير" : "مستخدم"}</span></div><div className="service-actions"><button type="button" className="secondary small" onClick={() => { setWalletTarget(u.uid); setAdminTab("wallets"); }}>إدارة المحفظة</button><button type="button" className="secondary small" aria-expanded={selectedPricingUser === u.uid} onClick={() => { setSelectedPricingUser(u.uid); setPricingMode("general"); setPricingGeneralPercent(u.customMarkupPercent !== undefined ? String(u.customMarkupPercent) : ""); setPricingAppName(customerSearchAppGroups[0]?.appName || ""); setPricingAppPercent(""); }}>تحديد نسب الربح</button></div></div>) : <p className="muted">لا يوجد مستخدمون مطابقون لبحثك.</p>}      </> : profile?.role === "admin" && adminTab === "wallets" ? <>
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
            <div className="storefront-intro"><span className="store-badge">I</span><div><b>İbnalarabstore</b><p>{profile?.role === "admin" ? "وضع المتجر — الطلبات من حساب المدير ومحفظته" : "اختر القسم المناسب لطلب خدمتك"}</p></div>{profile?.role === "admin" && <button type="button" className="secondary small" onClick={() => {setAdminTab("services");setActiveCategory("");}}>العودة إلى لوحة الإدارة</button>}</div>
            <div className="category-grid">{visibleStoreCategories.map(category => <button type="button" className="category-card" key={category} onClick={() => { setActiveCategory(category); setSelected(""); setQuantity("1"); }}>
              <span className="category-image"><CategoryArtwork name={category} displayName={categoryLabel(category)} imageUrl={categoryImages[category]} /></span><strong>{categoryLabel(category)}</strong><span className="category-open-hint">عرض الخدمات ←</span>
            </button>)}</div>
          </> : <>
            <div className="category-page-head"><button type="button" className="secondary small" onClick={() => { setActiveCategory(""); setSelectedSearchApp(""); setSelected(""); }}>← العودة إلى الأقسام</button><h3>{selectedSearchApp || categoryLabel(activeCategory)}</h3><p className="muted">{selectedSearchApp ? "خدمات الشحن الخاصة بهذا التطبيق فقط" : "الخدمات المتاحة ضمن هذا القسم فقط"}</p></div>
            <div className="service-catalog-grid">
              {activeStorefrontServices.map(s => <div className="service-catalog-card-shell" key={s.id}><button type="button" className={`service-catalog-card ${selected===s.id ? "selected" : ""} ${!s.enabled ? "unavailable" : ""}`} key={s.id} disabled={!s.enabled || (APPROVED_CATALOG_MODE_ENABLED && s.provider === "alayhamcell" && s.supplierPriceReady !== true)} onClick={() => { if (!s.enabled || (APPROVED_CATALOG_MODE_ENABLED && s.provider === "alayhamcell" && s.supplierPriceReady !== true)) return; setSelected(s.id); setQuantity(Array.isArray(s.supplierQtyValues) && s.supplierQtyValues.length ? String(s.supplierQtyValues[0]) : String(Number(s.supplierQtyValues?.min ?? 1))); setBillingAmount(""); setTarget(""); setSupplierParamValues({}); setError(""); setNotice(""); setOrderModalOpen(true); }}>
                <ServiceArtwork name={s.name} imageUrl={s.imageUrl} category={s.category} serviceId={s.supplierProductId || s.id} />
                <span className="service-catalog-name">{s.name.replace(/ — شحن .+$/,"")}</span>
                {(s.enabled || s.provider === "alayhamcell") && <span className="service-catalog-price">{APPROVED_CATALOG_MODE_ENABLED && s.provider === "alayhamcell" && s.supplierPriceReady !== true ? "السعر قيد التحقق" : s.allowCustomAmount ? "مبلغ حسب الطلب" : money(getEffectiveUserServicePrice(s),s.currency)}</span>}
                {selected===s.id && <span className="service-catalog-state">تم الاختيار</span>}
                {!s.enabled && <span className="service-catalog-state">{s.pricePending ? "تحديث السعر جارٍ" : "غير متاح حالياً"}</span>}
              </button><button type="button" className="favorite-service-toggle" aria-label={favoriteServiceIds.includes(s.id) ? "إزالة من المفضلة" : "إضافة إلى المفضلة"} onClick={() => void toggleFavorite(s.id)}>{favoriteServiceIds.includes(s.id) ? "♥" : "♡"}</button></div>)}
            </div>
            {activeStorefrontServices.length === 0 && <section className="page-card"><p className="muted">لا توجد منتجات معروضة في هذا القسم حالياً.</p></section>}
            {orderModalOpen && chosen && <div className="order-modal-backdrop" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) { setOrderModalOpen(false); setSelected(""); } }}>
              <section className="order-modal" role="dialog" aria-modal="true" aria-labelledby="order-modal-title">
                <div className="order-modal-head"><span className="order-price-badge">{chosen.allowCustomAmount ? "حسب المبلغ" : money(chosen.price,chosen.currency)}</span><div className="order-modal-service"><span className="order-heart">♥</span><b id="order-modal-title">{chosen.name}</b></div></div>
                <form onSubmit={createOrder} className="order-modal-form">
                  <div className="order-modal-summary">
                    <label><span>الإجمالي</span><strong>{money(getOrderPreviewTotal(chosen, quantity, billingAmount),chosen.currency)}</strong></label>
                    {chosen.allowCustomAmount ? <label><span>المبلغ</span><input className="modal-number" type="number" inputMode="decimal" min={chosen.minimumOrderAmount??500} max="100000000" step="0.01" value={billingAmount} onChange={e=>{setBillingAmount(e.target.value);setError("");}} aria-invalid={Boolean(customAmountValidationError)} required /></label> : Array.isArray(chosen.supplierQtyValues) && chosen.supplierQtyValues.length > 0 ? <label><span>الكمية</span><select className="modal-number" value={quantity} onChange={e=>{setQuantity(e.target.value);setError("");}} aria-invalid={Boolean(quantityValidationError)} required>{chosen.supplierQtyValues.map((value: any) => <option key={String(value)} value={String(value)}>{String(value)}</option>)}</select></label> : <label><span>الكمية</span><input className="modal-number" type="number" inputMode="numeric" min={chosen.supplierQtyValues && typeof chosen.supplierQtyValues === "object" ? Number(chosen.supplierQtyValues.min ?? 1) : 1} max={chosen.supplierQtyValues && typeof chosen.supplierQtyValues === "object" ? Number(chosen.supplierQtyValues.max ?? chosen.supplierQtyValues.min ?? 1) : 1} step="1" value={quantity} onChange={e=>{setQuantity(e.target.value);setError("");}} aria-invalid={Boolean(quantityValidationError)} required /></label>}
                  </div>
                  {!chosen.allowCustomAmount && <p className="order-modal-hint">سعر الوحدة: {unitMoney(chosen.price/(chosen.packageQuantity??1),chosen.currency)} · رسوم الخدمة: {money(Number(chosen.serviceFee??0),chosen.currency)}</p>}{chosen.currency === "TRY" && exchangeRates && Number(exchangeRates.usdToTry) > 0 && <p className="order-modal-hint">القيمة التقريبية بالدولار: {money((getOrderPreviewTotal(chosen, quantity, billingAmount))/exchangeRates.usdToTry,"USD")} · إذا لم يكفِ رصيد الليرة وكان رصيد الدولار متاحاً، سيُخصم المبلغ المحوّل بالدولار وفق سعر الصرف المحفوظ.</p>}
                  <div className="service-terms-inline"><p><b>وقت التنفيذ المتوقع:</b> {chosen.estimatedTime || "غير محدد بعد؛ اسأل الإدارة قبل تأكيد الطلب."}</p><p><b>سياسة الاسترداد:</b> {chosen.refundPolicy || "تُراجع الحالة وفق شروط الاستخدام وطبيعة الخدمة. تواصل مع الإدارة قبل الطلب."}</p></div>
                  {Array.isArray(chosen.supplierParams) && chosen.supplierParams.length > 0 ? chosen.supplierParams.map((param: string) => <label className="order-target-field" key={param}>{param}<input value={supplierParamValues[param] || ""} onChange={e=>setSupplierParamValues(current=>({ ...current, [param]: e.target.value }))} placeholder="" required /></label>) : <label className="order-target-field"><input value={target} onChange={e=>setTarget(e.target.value)} placeholder={chosen.allowCustomAmount?"أدخل رقم الهاتف أو رقم الاشتراك / الفاتورة":chosen.provider === "alayhamcell"?"بيانات إضافية (إن لزمت)":"يرجى إدخال معرّف الـ ID المستخدم"} required={chosen.provider !== "alayhamcell"} /></label>}
                  {quantityValidationError && <p className="error" role="alert" aria-live="polite">{quantityValidationError}</p>}
                  {customAmountValidationError && <p className="error" role="alert" aria-live="polite">{customAmountValidationError}</p>}
                  {error && <p className="error" role="alert">{error}</p>}
                  <div className="order-modal-actions"><button type="button" className="order-cancel" disabled={busy} onClick={()=>{setOrderModalOpen(false);setSelected("");setError("");}}>إلغاء</button><button type="submit" className="order-buy" disabled={busy || checkoutInputInvalid || (APPROVED_CATALOG_MODE_ENABLED && chosen.provider === "alayhamcell" && chosen.supplierPriceReady !== true)}>{busy?"جارٍ الإرسال...":chosen.provider === "alayhamcell" ? "شراء مباشر" : "إرسال الطلب"}</button></div>
                  <div className="order-modal-foot"><span className="order-auto-dot">●</span><b>{chosen.provider === "alayhamcell" ? "شراء مباشر آمن عبر المورد" : "طلب يدوي: تراجعه الإدارة قبل التنفيذ"}</b></div>
                </form>
              </section>
            </div>}
          </>}
        </>}
        {customerPage === "favorites" && <section className="page-card"><h3>خدماتي المفضلة</h3><p className="muted">الخدمات التي حفظتها للوصول السريع إليها.</p>{services.filter(service => favoriteServiceIds.includes(service.id)).map(service => <div className="order-row" key={service.id}><div><b>{service.name}</b><p className="muted">{categoryLabel(getMainServiceCategory(service))} · {APPROVED_CATALOG_MODE_ENABLED && service.provider === "alayhamcell" && service.supplierPriceReady !== true ? "السعر قيد التحقق" : money(getEffectiveUserServicePrice(service),service.currency)}</p></div><div className="service-actions"><button type="button" className="secondary small" disabled={APPROVED_CATALOG_MODE_ENABLED && service.provider === "alayhamcell" && service.supplierPriceReady !== true} onClick={() => {if (APPROVED_CATALOG_MODE_ENABLED && service.provider === "alayhamcell" && service.supplierPriceReady !== true) return;setCustomerPage("home");setActiveCategory(getMainServiceCategory(service));setSelected(service.id);setQuantity(Array.isArray(service.supplierQtyValues) && service.supplierQtyValues.length ? String(service.supplierQtyValues[0]) : String(Number(service.supplierQtyValues?.min ?? 1)));setBillingAmount("");setTarget("");setSupplierParamValues({});setError("");setNotice("");setOrderModalOpen(true);}}>فتح الخدمة</button><button type="button" className="secondary small" onClick={() => void toggleFavorite(service.id)}>إزالة ♥</button></div></div>)}{favoriteServiceIds.length === 0 && <p className="muted">لم تضف خدمات إلى المفضلة بعد. اضغط على القلب بجانب أي خدمة لحفظها.</p>}</section>}
        {customerPage === "orders" && <section className="page-card"><h3>طلباتي</h3>{orders.length ? orders.map(o => <div className="order-row" key={o.id}><div><b>{o.serviceName}</b><p className="muted">رقم عملية الشحن: <b>{o.supplierOrderId || o.displayId || o.id}</b></p>{o.supplierOrderId && <p className="muted">رقم الطلب الداخلي: {o.displayId || o.id}</p>}<p className="muted">{o.target}</p><p className="muted">الكمية: {o.quantity ?? 1} × {money(o.unitPrice ?? o.amount,o.currency)}</p>{Number(o.serviceFee ?? 0) > 0 && <p className="muted">رسوم الخدمة: {money(Number(o.serviceFee),o.currency)}</p>}<p className="muted">الإجمالي: {money(o.amount,o.currency)}</p>{o.serviceCurrency && o.serviceCurrency !== o.currency && <p className="muted">سعر الخدمة الأصلي: {money(Number(o.serviceAmount || 0),o.serviceCurrency)} · سعر الصرف وقت الطلب: {Number(o.exchangeRate || 0).toLocaleString("ar",{maximumFractionDigits:6})}</p>}{o.fulfillment === "api" && o.supplierOrderId && <p className="muted">رقم عملية المورد: <b>{o.supplierOrderId}</b></p>}{o.fulfillment === "api" && o.supplierManualDecision && <p className="muted">القرار النهائي: حُسم يدوياً من الإدارة ({o.supplierManualDecision === "completed" ? "نجاح" : "فشل"})</p>}{o.fulfillment === "api" && <p className="muted">حالة المورد: {o.supplierStatus === "accept" ? "تم الشحن والإكمال تلقائياً" : o.supplierStatus === "reject" ? "رفض المورد الطلب وتم تحرير الحجز" : o.supplierStatus === "wait" ? "بانتظار نتيجة المورد" : "جارٍ التحقق من حالة المورد"}</p>}{o.fulfillment === "api" && Array.isArray(o.supplierReply) && o.supplierReply.length > 0 && <p className="muted"><b>رد المورد:</b> {o.supplierReply.join(" | ")}</p>}{o.fulfillment === "api" && o.status === "rejected" && o.supplierStatusDetail && <p className="muted">سبب الرفض: {o.supplierStatusDetail}</p>}{o.estimatedTime && <p className="muted">وقت التنفيذ المتوقع عند الطلب: {o.estimatedTime}</p>}{o.refundPolicy && <p className="muted">سياسة الاسترداد: {o.refundPolicy}</p>}{o.fulfillment === "api" && !["completed","rejected"].includes(o.status) && <button type="button" className="secondary small" disabled={orderCheckBusyId === o.id} onClick={() => void checkSupplierOrderStatus(o)}>{orderCheckBusyId === o.id ? "جارٍ فحص حالة المورد..." : "فحص حالة المورد الآن"}</button>}</div><span className="status">{statusName[o.status] ?? o.status}</span></div>) : <p className="muted">لم ترسل أي طلبات بعد.</p>}</section>}
        {customerPage === "wallet" && <section className="wallet-card page-card">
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
          <h3>سجل عمليات المحفظة</h3>{walletTransactions.length ? walletTransactions.map(t => <div className="wallet-history wallet-ledger-row" key={t.id}><div><b>{walletTransactionTitle(t)}</b><small>{walletDateTime(t.createdAt)}</small>{(t.balanceBefore !== undefined || t.balanceAfter !== undefined) && <small><s>{t.balanceBefore !== undefined ? unitMoney(t.balanceBefore,t.currency) : "—"}</s> → {t.balanceAfter !== undefined ? unitMoney(t.balanceAfter,t.currency) : "—"}</small>}{t.description && <small>{t.description}</small>}</div><strong className={t.amount < 0 ? "wallet-amount-out" : "wallet-amount-in"}>{walletSignedAmount(t)}</strong></div>) : <p className="muted">لا توجد حركات مالية بعد.</p>}{walletTransactionsHasMore && <button type="button" className="secondary small" onClick={() => void loadMoreWalletTransactions()}>تحميل 50 حركة إضافية</button>}<p className="muted wallet-ledger-footnote">الإجماليات محسوبة من الحركات المحمّلة حتى الآن.</p>
        </section>}
        {customerPage === "deposit" && <section className="page-card"><h3>إضافة رصيد</h3><p className="muted">أرسل طلب الإيداع وسيتم مراجعته من الإدارة قبل إضافة الرصيد.</p>
          {depositRequests.some(r => r.status === "pending") ? <div className="notice"><strong>لديك طلب إيداع قيد المراجعة.</strong><p>لا يمكنك إرسال طلب جديد قبل أن تقبل الإدارة طلبك الحالي أو ترفضه. تابع حالة طلبك أدناه.</p></div> : <form onSubmit={submitDepositRequest}>
            <div className="two"><label>المبلغ<input type="number" min="0.01" step="0.01" value={depositAmount} onChange={e => setDepositAmount(e.target.value)} required /></label><label>العملة<select value={depositCurrency} onChange={e => setDepositCurrency(e.target.value)}><option>TRY</option><option>USD</option><option>SYP</option></select></label></div>
            <label>طريقة الإيداع<select value={depositMethod} onChange={e => setDepositMethod(e.target.value)}><option>تحويل يدوي</option><option>شام كاش - طلب يدوي</option><option>نقداً</option></select></label>
            <label>رقم مرجعي أو ملاحظة (اختياري)<input value={depositReference} onChange={e => setDepositReference(e.target.value)} maxLength={300} /></label>
            <p className="muted">لا ترسل كلمة مرور أو رمز تحقق أو بيانات دخول. هذا طلب مراجعة فقط.</p><button disabled={busy}>إرسال طلب الإيداع</button>
          </form>}
          <h3>سجل طلبات الإيداع</h3>{depositRequests.length ? depositRequests.map(r => <div className="wallet-history" key={r.id}><span>رقم الإيداع: {r.displayId || r.id} · {r.method} · {r.status === "pending" ? "قيد المراجعة" : r.status === "approved" ? "تم الاعتماد" : "مرفوض"}</span><b>{money(r.amount,r.currency)}</b></div>) : <p className="muted">لا توجد طلبات إيداع.</p>}
        </section>}
        {customerPage === "account" && <section className="page-card account-page"><div className="account-avatar">{photoDataUrl ? <img src={photoDataUrl} alt="الصورة الشخصية" /> : "♙"}</div>
          <h3>{profile?.displayName || "ملفي الشخصي"}</h3><p className="muted">{user.email}</p><p className="status">رقم حسابك: {profile?.accountNumber || "جارٍ التجهيز..."}</p>
          <form className="profile-form" onSubmit={saveCustomerProfile}>
            <label>الصورة الشخصية<input type="file" accept="image/*" onChange={e => chooseProfilePhoto(e.target.files?.[0])} /></label>
            {photoDataUrl && <button type="button" className="secondary small" onClick={() => setPhotoDataUrl("")}>إزالة الصورة</button>}
            <div className="two"><label>اسم العميل<input value={customerName} onChange={e => setCustomerName(e.target.value)} maxLength={80} required /></label><label>الكنية<input value={surname} onChange={e => setSurname(e.target.value)} maxLength={80} required /></label></div>
            <label>تاريخ الميلاد<input type="date" value={birthDate} onChange={e => setBirthDate(e.target.value)} /></label>
            <label>أيدي التطبيق<input value={applicationId} onChange={e => setApplicationId(e.target.value)} maxLength={100} placeholder="أدخل أيدي التطبيق" /></label>
            <label>اسم التطبيق<input value={applicationName} onChange={e => setApplicationName(e.target.value)} maxLength={100} placeholder="أدخل اسم التطبيق" /></label>
            <label>البريد الإلكتروني<input value={user.email || ""} readOnly /></label>
            <label>رقم حساب العميل<input value={profile?.accountNumber ?? "جارٍ التجهيز..."} readOnly /></label>
            <button disabled={busy}>{busy ? "جارٍ الحفظ..." : "حفظ الملف الشخصي"}</button>
          </form>
          <button className="secondary" onClick={() => void signOutWithPushCleanup()}>تسجيل الخروج</button></section>}
      </>}
    </section>}
    {user && profile?.role !== "admin" && <nav className="bottom-nav"><button className={customerPage==="home"?"selected":""} type="button" onClick={() => {setCustomerPage("home");setActiveCategory("");setSelected("");}}>⌂<small>الرئيسية</small></button><button className={customerPage==="orders"?"selected":""} type="button" onClick={() => setCustomerPage("orders")}>🛒<small>طلباتي</small></button><button className={customerPage==="wallet"?"selected":""} type="button" onClick={() => setCustomerPage("wallet")}>▣<small>محفظتي</small></button><button className={customerPage==="account"?"selected":""} type="button" onClick={() => setCustomerPage("account")}>♙<small>حسابي</small></button></nav>}
    <footer>© İbnalarabstore · منصة الشحن والخدمات الرقمية · <a href="/faq">الأسئلة الشائعة</a> · <a href="/terms">شروط الاستخدام</a> · <a href="/privacy-policy">سياسة الخصوصية</a> · <a href="https://wa.me/905366303897" target="_blank" rel="noreferrer">تواصل معنا</a></footer>
  </main>;
}
