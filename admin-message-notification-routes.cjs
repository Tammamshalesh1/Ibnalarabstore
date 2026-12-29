function createAdminMessageHandlers({ db, verifyNotificationEventToken, sendPushToUser, sendPushToAll, ownerAdminUid, now = () => Date.now() }) {
  async function requireAdmin(uid) {
    if (!ownerAdminUid || String(uid) !== String(ownerAdminUid)) return false;
    const adminSnap = await db.collection("users").doc(String(uid)).get();
    return adminSnap.exists && ["admin", "Admin"].includes(String(adminSnap.get("role") || ""));
  }
  function recentTimestamp(value) {
    const timestamp = value && typeof value.toMillis === "function" ? value.toMillis() : Date.parse(value || "");
    return Number.isFinite(timestamp) && now() - timestamp <= 15 * 60 * 1000 && timestamp <= now() + 60 * 1000;
  }
  return {
    directMessage: async (req, res) => {
      try {
        const decoded = await verifyNotificationEventToken(req);
        if (!await requireAdmin(decoded.uid)) return res.status(403).json({ ok: false, error: "Administrator access required." });
        const userId = String(req.body?.userId || "");
        const notificationId = String(req.body?.notificationId || "");
        if (!userId || userId.length > 128 || userId.includes("/") || !/^[A-Za-z0-9_-]{1,150}$/.test(notificationId)) {
          return res.status(400).json({ ok: false, error: "Invalid direct-message target." });
        }
        const customerSnap = await db.collection("users").doc(userId).get();
        if (!customerSnap.exists || String(customerSnap.get("role") || "").toLowerCase() !== "customer") {
          return res.status(404).json({ ok: false, error: "Customer account not found." });
        }
        const notificationSnap = await db.collection("users").doc(userId).collection("notifications").doc(notificationId).get();
        if (!notificationSnap.exists) return res.status(404).json({ ok: false, error: "Direct message not found." });
        const notification = notificationSnap.data();
        if (notification.kind !== "direct" || String(notification.createdBy || "") !== decoded.uid ||
            typeof notification.message !== "string" || !notification.message.trim()) {
          return res.status(403).json({ ok: false, error: "This direct message is not authorized for push delivery." });
        }
        if (!recentTimestamp(notification.createdAt)) return res.status(403).json({ ok: false, error: "Only newly created direct messages can trigger notifications." });
        const push = await sendPushToUser(userId, {
          title: "رسالة مباشرة من ابن العرب ستور", body: notification.message, kind: "direct_message"
        }, "admin-direct-message:" + userId + ":" + notificationId);
        return res.status(200).json({ ok: true, ...push });
      } catch (err) {
        console.warn("Direct customer message push failed:", err.code || err.statusCode || err.message);
        return res.status(err.statusCode || 503).json({ ok: false, error: "Direct-message notification could not be processed." });
      }
    },
    announcement: async (req, res) => {
      try {
        const decoded = await verifyNotificationEventToken(req);
        if (!await requireAdmin(decoded.uid)) return res.status(403).json({ ok: false, error: "Administrator access required." });
        const announcementId = String(req.body?.announcementId || "");
        if (!/^[A-Za-z0-9_-]{1,150}$/.test(announcementId)) return res.status(400).json({ ok: false, error: "Invalid announcement ID." });
        const announcementSnap = await db.collection("announcements").doc(announcementId).get();
        if (!announcementSnap.exists) return res.status(404).json({ ok: false, error: "Announcement not found." });
        const announcement = announcementSnap.data();
        if (String(announcement.createdBy || "") !== decoded.uid || typeof announcement.message !== "string" || !announcement.message.trim()) {
          return res.status(403).json({ ok: false, error: "This announcement is not authorized for push delivery." });
        }
        if (!recentTimestamp(announcement.createdAt)) return res.status(403).json({ ok: false, error: "Only newly created announcements can trigger notifications." });
        const push = await sendPushToAll({
          title: "رسالة مباشرة من ابن العرب ستور", body: announcement.message, kind: "announcement"
        }, "admin-announcement:" + announcementId);
        return res.status(200).json({ ok: true, ...push });
      } catch (err) {
        console.warn("Store announcement push failed:", err.code || err.statusCode || err.message);
        return res.status(err.statusCode || 503).json({ ok: false, error: "Announcement notification could not be processed." });
      }
    }
  };
}

module.exports = { createAdminMessageHandlers };
