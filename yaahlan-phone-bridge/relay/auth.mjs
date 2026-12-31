"use strict";

import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { firestoreAdapter } from "better-auth-firestore";
import { cert, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const STORE_FIREBASE_PROJECT_ID = "ibnalarabstore-d92cf";

function requiredEnv(name) {
  const value = String(process.env[name] || "").trim();
  if (!value) throw new Error("Missing required bridge authentication setting: " + name);
  return value;
}

export function isAllowedGoogleOwner(source, allowedEmail, allowedSub) {
  const oauth = source && source.oauth;
  const profile = oauth && oauth.profile;
  return Boolean(
    oauth &&
    oauth.providerId === "google" &&
    profile &&
    typeof profile.sub === "string" &&
    profile.sub.length > 0 &&
    profile.sub === allowedSub &&
    typeof profile.email === "string" &&
    profile.email.trim().toLowerCase() === allowedEmail.toLowerCase() &&
    profile.email_verified === true
  );
}

export function isDedicatedBridgeProject(projectId) {
  return typeof projectId === "string" &&
    projectId.length > 0 &&
    projectId !== STORE_FIREBASE_PROJECT_ID;
}

function resolveAuthConfig() {
  const baseURL = requiredEnv("BETTER_AUTH_URL").replace(/\/$/, "");
  const parsedBase = new URL(baseURL);
  if ((parsedBase.protocol !== "https:" && parsedBase.hostname !== "localhost" && parsedBase.hostname !== "127.0.0.1") ||
      parsedBase.pathname !== "/" || parsedBase.search || parsedBase.hash || parsedBase.username || parsedBase.password) {
    throw new Error("BETTER_AUTH_URL must be a canonical HTTPS origin without a path, query, fragment, or credentials.");
  }

  const resource = requiredEnv("MCP_RESOURCE_URL");
  const parsedResource = new URL(resource);
  if (parsedResource.protocol !== "https:" || parsedResource.search || parsedResource.hash || parsedResource.username || parsedResource.password) {
    throw new Error("MCP_RESOURCE_URL must be a canonical HTTPS resource URL without query, fragment, or credentials.");
  }
  if (parsedResource.origin !== parsedBase.origin || parsedResource.pathname !== "/mcp") {
    throw new Error("MCP_RESOURCE_URL must be the /mcp resource on the Better Auth relay origin.");
  }

  const firebaseProjectId = requiredEnv("YAH_PHONE_FIREBASE_PROJECT_ID");
  if (!isDedicatedBridgeProject(firebaseProjectId)) {
    throw new Error("The phone bridge must use a separate Firebase project, never the production store project.");
  }

  return {
    baseURL,
    resource,
    firebaseProjectId,
    firebaseClientEmail: requiredEnv("YAH_PHONE_FIREBASE_CLIENT_EMAIL"),
    firebasePrivateKey: requiredEnv("YAH_PHONE_FIREBASE_PRIVATE_KEY").replace(/\\n/g, "\n"),
    googleClientId: requiredEnv("GOOGLE_CLIENT_ID"),
    googleClientSecret: requiredEnv("GOOGLE_CLIENT_SECRET"),
    googleAllowedEmail: requiredEnv("GOOGLE_ALLOWED_EMAIL").toLowerCase(),
    googleAllowedSub: requiredEnv("GOOGLE_ALLOWED_SUB"),
    secret: requiredEnv("BETTER_AUTH_SECRET"),
  };
}

export function initializeBridgeAuth() {
  const config = resolveAuthConfig();
  if (config.secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters.");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.googleAllowedEmail)) {
    throw new Error("GOOGLE_ALLOWED_EMAIL must be one exact valid email address.");
  }

  if (config.googleAllowedSub.length > 255) {
    throw new Error("GOOGLE_ALLOWED_SUB must be one exact Google subject no longer than 255 characters.");
  }

  const firebaseApp = initializeApp({
    credential: cert({
      projectId: config.firebaseProjectId,
      clientEmail: config.firebaseClientEmail,
      privateKey: config.firebasePrivateKey,
    }),
    projectId: config.firebaseProjectId,
  }, "yaahlan-phone-bridge-auth");

  // The Firebase Console database ID is "default" (not the special "(default)")
  // so pass its exact ID instead of letting the Admin SDK select "(default)".
  const firestore = getFirestore(firebaseApp);
  // Diagnostic-only handle for the explicitly named database used by the
  // previous deployment. The runtime probes it read-only before choosing a
  // database; the auth adapter continues using the standard database above.
  const namedDefaultFirestore = getFirestore(firebaseApp, "default");
  const firebaseServiceAccountProjectMatch =
    config.firebaseClientEmail.endsWith("@" + config.firebaseProjectId + ".iam.gserviceaccount.com");
  const auth = betterAuth({
    appName: "Yaahlan Secure Phone Bridge",
    baseURL: config.baseURL,
    secret: config.secret,
    database: firestoreAdapter({ firestore }),
    trustedOrigins: [config.baseURL],
    disabledPaths: ["/token"],
    emailAndPassword: { enabled: false },
    account: {
      encryptOAuthTokens: true,
      updateAccountOnSignIn: false,
      accountLinking: { enabled: false },
    },
    socialProviders: {
      google: {
        clientId: config.googleClientId,
        clientSecret: config.googleClientSecret,
        scope: ["openid", "email", "profile"],
        prompt: "select_account",
      },
    },
    user: {
      validateUserInfo: ({ source }) => {
        if (!isAllowedGoogleOwner(source, config.googleAllowedEmail, config.googleAllowedSub)) {
          return {
            error: "owner_only",
            errorDescription: "This Google account is not authorized to own this phone bridge.",
          };
        }
      },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: config.resource,
        // Firestore omits undefined optional fields. Use a stable consent
        // reference so the adapter can reliably match the saved approval.
        postLogin: {
          page: "/sign-in",
          shouldRedirect: async ({ isContinuation }) => !isContinuation,
          consentReferenceId: () => "yaahlan-phone-bridge-owner",
        },
        scopes: ["openid", "profile", "offline_access", "phone:control"],
        accessTokenExpiresIn: 600,
        refreshTokenExpiresIn: 60 * 60 * 24 * 30,
        refreshTokenReuseInterval: 0,
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });

  return {
    auth,
    resource: config.resource,
    firestore,
    namedDefaultFirestore,
    firestoreDatabaseId: "(default)",
    firebaseProjectId: config.firebaseProjectId,
    firebaseServiceAccountProjectMatch,
  };
}

export async function verifyConsentQuery(auth, requestUrl) {
  const params = new URL(requestUrl, "https://bridge.invalid").searchParams;
  const signedKeys = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const signedQuery = new URLSearchParams(
    [...params].filter(([key]) => signedKeys.has(key)),
  ).toString();
  if (!signedQuery) return null;

  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(signedQuery, secret))) return null;
  return new URLSearchParams(signedQuery);
}
