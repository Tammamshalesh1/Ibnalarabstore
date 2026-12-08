import { initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";

export const isLocalFirebaseEmulator =
  import.meta.env.DEV || import.meta.env.VITE_USE_FIREBASE_EMULATOR === "true";

export const firebaseConfig = {
  apiKey: isLocalFirebaseEmulator ? "demo-api-key" : import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: isLocalFirebaseEmulator ? "localhost" : import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: isLocalFirebaseEmulator ? "demo-ibnalarabstore-local" : import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: isLocalFirebaseEmulator ? "demo-ibnalarabstore-local.appspot.com" : import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: isLocalFirebaseEmulator ? "000000000000" : import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: isLocalFirebaseEmulator ? "1:000000000000:web:local-emulator" : import.meta.env.VITE_FIREBASE_APP_ID
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

if (isLocalFirebaseEmulator) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

// Public Web Push VAPID key from Firebase Console > Cloud Messaging.
export const firebaseVapidKey = "BP0OfPWGNSos0YvXdlQ8bNmJqLDF8NamgKflgMjj6LBV_G9QB2kyZr7GVluS40VcuNMn-X3EucbWvfUBwRdqhj4";
