const crypto = require("crypto");

function createSendPushToAll({ db, admin, cryptoModule = crypto }) {
  return async function sendPushToAll(payload, eventKey) {
    if (!db || !eventKey) return { sent: 0, skipped: true };
    const eventId = cryptoModule.createHash("sha256").update(String(eventKey)).digest("hex");
    const eventRef = db.collection("pushNotificationEvents").doc(eventId);
    try {
      await eventRef.create({ audience: "all_opted_in_devices", kind: String(payload.kind || "general"), status: "claimed", createdAt: admin.firestore.FieldValue.serverTimestamp() });
    } catch (err) {
      if (err.code === 6 || String(err.code || "").toLowerCase().includes("already-exists")) return { sent: 0, duplicate: true };
      throw err;
    }

    try {
      // Read only opted-in device registrations, not customer profiles or unrelated user data.
      const tokenSnapshot = await db.collectionGroup("pushTokens").get();
      const byToken = new Map();
      for (const tokenDoc of tokenSnapshot.docs) {
        const token = String(tokenDoc.get("token") || "").trim();
        if (token.length < 80 || token.length > 4096) continue;
        const entry = byToken.get(token) || { token, refs: [] };
        entry.refs.push(tokenDoc.ref);
        byToken.set(token, entry);
      }
      const registrations = [...byToken.values()];
      if (!registrations.length) {
        await eventRef.delete();
        return { sent: 0, failed: 0, noTokens: true };
      }

      let successCount = 0;
      let failureCount = 0;
      for (let offset = 0; offset < registrations.length; offset += 500) {
        const chunk = registrations.slice(offset, offset + 500);
        const response = await admin.messaging().sendEachForMulticast({
          tokens: chunk.map(entry => entry.token),
          data: {
            title: String(payload.title || "ابن العرب ستور").slice(0, 120),
            body: String(payload.body || "لديك إشعار جديد").slice(0, 1200),
            kind: String(payload.kind || "general"),
            url: "/"
          },
          webpush: { headers: { TTL: "86400" } }
        });
        successCount += response.successCount;
        failureCount += response.failureCount;
        const staleRefs = response.responses.flatMap((result, index) => {
          if (result.success || !["messaging/registration-token-not-registered", "messaging/invalid-registration-token"].includes(result.error?.code)) return [];
          return chunk[index].refs;
        });
        for (let index = 0; index < staleRefs.length; index += 450) {
          const batch = db.batch();
          staleRefs.slice(index, index + 450).forEach(ref => batch.delete(ref));
          await batch.commit();
        }
      }
      if (successCount === 0 && failureCount > 0) throw new Error("FCM did not accept the notification for any registered device.");
      return { sent: successCount, failed: failureCount, devices: registrations.length };
    } catch (err) {
      await eventRef.delete().catch(cleanupError => console.warn("Could not release broadcast push claim:", cleanupError.code || cleanupError.message));
      throw err;
    }
  };
}

module.exports = { createSendPushToAll };
