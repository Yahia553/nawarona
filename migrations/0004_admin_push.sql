-- إشعارات موبايل الأدمن: كل جهاز فعّل الإشعارات من لوحة الأدمن، ومفاتيح VAPID (بتتعمل لوحدها أول مرة)
CREATE TABLE push_subs (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  label TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE settings (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
