"use strict";

const crypto = require("crypto");

const MAX_ATTEMPTS = 12;
const MAX_PENDING_BATCH = 3;
const MAX_EXPIRED_BATCH = 2;
const LEASE_MS = 90_000;
const BASE_RETRY_MS = 60_000;
const MAX_RETRY_MS = 6 * 60 * 60 * 1000;

function eventDocumentId(orderId, outcome) {
  return crypto.createHash("sha256").update("yaahlan-phone-order:" + String(orderId) + ":" + String(outcome)).digest("hex");
}

function createYaahlanPushOutbox({ db, admin, logger = console, now = () => Date.now() }) {
  function enqueueInTransaction(tx, { orderId, userId, outcome }) {
    if (!db || !admin || !orderId || !userId || !["completed", "rejected"].includes(outcome)) {
      throw new Error("Invalid Yaahlan push outbox event.");
    }
    const ref = db.collection("yaahlanPushOutbox").doc(eventDocumentId(orderId, outcome));
    tx.create(ref, {
      orderId: String(orderId),
      uid: String(userId),
      title: outcome === "completed" ? "ابن العرب ستور" : "تعذر شحن الماسات",
      body: outcome === "completed" ? "تم الشحن بنجاح" : "تعذر الشحن، تحقق من الآيدي الصحيح.",
      kind: "order",
      status: "pending",
      pendingTokenIds: null,
      attemptCount: 0,
      nextAttemptAt: admin.firestore.Timestamp.fromMillis(now()),
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    return ref;
  }

  async function claim(ref) {
    return db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const data = snap.data();
      if (data.status === "sent" || data.status === "dead") return null;
      const currentTime = now();
      const nextAttempt = data.nextAttemptAt?.toMillis?.() ?? 0;
      const leaseUntil = data.leaseUntil?.toMillis?.() ?? 0;
      if (nextAttempt > currentTime || (data.status === "processing" && leaseUntil > currentTime)) return null;
      const attemptCount = Number(data.attemptCount || 0) + 1;
      tx.update(ref, {
        status: "processing",
        attemptCount,
        leaseUntil: admin.firestore.Timestamp.fromMillis(currentTime + LEASE_MS),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { ...data, attemptCount };
    });
  }

  async function defer(ref, data, error, pendingTokenIds = data.pendingTokenIds) {
    const delay = Math.min(MAX_RETRY_MS, BASE_RETRY_MS * (2 ** Math.max(0, Number(data.attemptCount || 1) - 1)));
    const dead = Number(data.attemptCount || 0) >= MAX_ATTEMPTS;
    await ref.update({
      status: dead ? "dead" : "pending",
      pendingTokenIds: Array.isArray(pendingTokenIds) ? pendingTokenIds : null,
      nextAttemptAt: admin.firestore.Timestamp.fromMillis(now() + delay),
      leaseUntil: admin.firestore.FieldValue.delete(),
      lastError: String(error?.code || error?.message || "delivery_failed").slice(0, 180),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    if (dead) logger.error("Yaahlan push outbox event moved to dead letter:", ref.id);
  }

  async function processOne(ref) {
    const event = await claim(ref);
    if (!event) return { skipped: true };
    const tokenCollection = db.collection("users").doc(String(event.uid)).collection("pushTokens");
    let tokenDocs;
    try {
      if (Array.isArray(event.pendingTokenIds)) {
        const snapshots = await Promise.all(event.pendingTokenIds.map(id => tokenCollection.doc(String(id)).get()));
        tokenDocs = snapshots.filter(snap => snap.exists);
      } else {
        const snapshot = await tokenCollection.get();
        tokenDocs = snapshot.docs;
      }
      if (!tokenDocs.length) {
        if (Array.isArray(event.pendingTokenIds)) {
          await ref.update({
            status: "sent",
            pendingTokenIds: [],
            sentAt: admin.firestore.FieldValue.serverTimestamp(),
            leaseUntil: admin.firestore.FieldValue.delete(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
          return { sent: 0, noRemainingTokens: true };
        }
        await defer(ref, event, "no_registered_tokens", null);
        return { deferred: true, noTokens: true };
      }

      const failedTokenIds = [];
      let successCount = 0;
      for (let offset = 0; offset < tokenDocs.length; offset += 500) {
        const chunk = tokenDocs.slice(offset, offset + 500);
        const tokens = chunk.map(doc => String(doc.get("token") || "").trim());
        const classified = chunk.map((doc, index) => ({ doc, token: tokens[index] }));
        // FCM registration-token length is not a safe local validity test.
        // Only empty registrations are discarded here; let FCM classify non-empty values.
        const valid = classified.filter(item => item.token.length > 0);
        const malformed = classified.filter(item => item.token.length === 0);
        // Never mark an event delivered while silently retaining registrations
        // that were skipped locally and therefore never reached FCM.
        await Promise.all(malformed.map(item => item.doc.ref.delete()));
        if (!valid.length) continue;
        const response = await admin.messaging().sendEachForMulticast({
          tokens: valid.map(item => item.token),
          data: {
            title: String(event.title || "ابن العرب ستور").slice(0, 120),
            body: String(event.body || "لديك إشعار جديد").slice(0, 1200),
            kind: String(event.kind || "order"),
            url: "/",
            orderId: String(event.orderId)
          },
          webpush: { headers: { TTL: "86400" } }
        });
        successCount += response.successCount;
        for (let index = 0; index < response.responses.length; index += 1) {
          const result = response.responses[index];
          const registration = valid[index];
          if (result.success) continue;
          const code = result.error?.code || "messaging/unknown-error";
          if (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token") {
            await registration.doc.ref.delete().catch(() => {});
          } else {
            failedTokenIds.push(registration.doc.id);
          }
        }
      }
      if (failedTokenIds.length) {
        await defer(ref, event, "partial_or_total_fcm_failure", failedTokenIds);
        return { sent: successCount, failed: failedTokenIds.length, deferred: true };
      }
      await ref.update({
        status: "sent",
        pendingTokenIds: [],
        sentAt: admin.firestore.FieldValue.serverTimestamp(),
        leaseUntil: admin.firestore.FieldValue.delete(),
        lastError: admin.firestore.FieldValue.delete(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { sent: successCount, failed: 0 };
    } catch (err) {
      await defer(ref, event, err).catch(updateError => logger.error("Could not defer Yaahlan push outbox event:", updateError.code || updateError.message));
      throw err;
    }
  }

  async function runOnce() {
    if (!db) return { skipped: true };
    const dueAt = admin.firestore.Timestamp.fromMillis(now());
    const [pending, processing] = await Promise.all([
      db.collection("yaahlanPushOutbox")
        .where("status", "==", "pending")
        .where("nextAttemptAt", "<=", dueAt)
        .orderBy("nextAttemptAt", "asc")
        .limit(MAX_PENDING_BATCH).get(),
      db.collection("yaahlanPushOutbox")
        .where("status", "==", "processing")
        .where("leaseUntil", "<=", dueAt)
        .orderBy("leaseUntil", "asc")
        .limit(MAX_EXPIRED_BATCH).get()
    ]);
    const docs = [...pending.docs, ...processing.docs];
    const results = [];
    for (const doc of docs) {
      try {
        results.push(await processOne(doc.ref));
      } catch (err) {
        logger.warn("Yaahlan push outbox delivery deferred:", doc.id, err.code || err.message);
      }
    }
    return { scanned: docs.length, results };
  }

  function start({ intervalMs = 60_000 } = {}) {
    if (!db) return null;
    let running = false;
    const timer = setInterval(async () => {
      if (running) return;
      running = true;
      try { await runOnce(); }
      catch (err) { logger.warn("Yaahlan push outbox worker failed:", err.code || err.message); }
      finally { running = false; }
    }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
    const initial = setTimeout(() => runOnce().catch(err => logger.warn("Initial Yaahlan push outbox pass failed:", err.code || err.message)), 15_000);
    if (typeof initial.unref === "function") initial.unref();
    return timer;
  }

  return { enqueueInTransaction, processOne, runOnce, start };
}

module.exports = { createYaahlanPushOutbox, eventDocumentId };
