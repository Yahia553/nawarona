// إشعارات موبايل الأدمن (Web Push) من غير أي مكتبة: VAPID (RFC 8292) وتشفير الرسالة aes128gcm (RFC 8291).
// مفاتيح VAPID بتتعمل لوحدها أول مرة وبتتحفظ في D1 (جدول settings)، فمفيش secret زيادة محتاج يتحط.
import { b64url } from './crypto';

const enc = new TextEncoder();
const VAPID_KEY = 'vapid';

export type PushSub = { endpoint: string; p256dh: string; auth: string };
export type AdminNote = { title: string; body: string; url: string; tag: string; badge?: number };

const unb64 = (s: string) => {
  const t = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(t, ch => ch.charCodeAt(0));
};
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

type Vapid = { jwk: JsonWebKey; pub: string };

/** مفاتيح VAPID: لو مش موجودة بتتعمل وتتحفظ. INSERT OR IGNORE عشان لو طلبين عملوها في نفس اللحظة يفضل مفتاح واحد */
export async function vapidKeys(db: D1Database): Promise<Vapid> {
  const read = async () => {
    const r = await db.prepare('SELECT v FROM settings WHERE k = ?').bind(VAPID_KEY).first<{ v: string }>();
    return r ? (JSON.parse(r.v) as Vapid) : null;
  };
  const have = await read();
  if (have) return have;
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey) as JsonWebKey;
  const pub = b64url(await crypto.subtle.exportKey('raw', kp.publicKey) as ArrayBuffer);
  await db.prepare('INSERT OR IGNORE INTO settings (k, v) VALUES (?, ?)').bind(VAPID_KEY, JSON.stringify({ jwk, pub })).run();
  return (await read())!;
}

async function vapidHeader(v: Vapid, endpoint: string, subject: string) {
  const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o: object) => b64url(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64url(sig)}, k=${v.pub}`;
}

const hkdf = async (ikm: Uint8Array | ArrayBuffer, salt: Uint8Array, info: Uint8Array, bytes: number) =>
  new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info },
    await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bytes * 8));

/** تشفير الرسالة لجهاز واحد (RFC 8291، record واحد) */
export async function encryptPayload(sub: Pick<PushSub, 'p256dh' | 'auth'>, plaintext: Uint8Array) {
  const uaPublic = unb64(sub.p256dh), authSecret = unb64(sub.auth);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as any, local.privateKey, 256);
  const ikm = await hkdf(shared, authSecret, cat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, cat(plaintext, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // 4096
  return cat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

/** عنوان الجهاز لازم يكون https ومش على موقعنا (الـ Worker مش هيكلّم نفسه) */
export function validSub(raw: any, ownHost: string): PushSub | null {
  const endpoint = raw?.endpoint, p256dh = raw?.keys?.p256dh, auth = raw?.keys?.auth;
  if (typeof endpoint !== 'string' || endpoint.length > 1000 || typeof p256dh !== 'string' || typeof auth !== 'string') return null;
  let u: URL;
  try { u = new URL(endpoint); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname === ownHost || u.hostname.endsWith('.' + ownHost)) return null;
  if (!/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{16,30}$/.test(auth)) return null;
  if (unb64(p256dh).length !== 65 || unb64(auth).length !== 16) return null;
  return { endpoint, p256dh, auth };
}

/** إشعار لكل أجهزة الأدمن. الأجهزة اللي اتشالت (404/410) بتتمسح. الغلط بيتكتب في اللوج بس، والطلب نفسه بيكمّل عادي */
export async function notifyAdmin(env: Env, note: AdminNote) {
  try {
    const subs = (await env.DB.prepare('SELECT endpoint, p256dh, auth FROM push_subs').all<PushSub>()).results;
    if (!subs.length) return;
    const v = await vapidKeys(env.DB);
    const body = enc.encode(JSON.stringify(note));
    await Promise.all(subs.map(async s => {
      try {
        const res = await fetch(s.endpoint, {
          method: 'POST',
          headers: {
            Authorization: await vapidHeader(v, s.endpoint, `https://${env.PUBLIC_DOMAIN || 'nawarona.com'}`),
            'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high',
          },
          body: await encryptPayload(s, body),
        });
        if (res.status === 404 || res.status === 410) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(s.endpoint).run();
        else if (!res.ok) console.error('push', res.status, new URL(s.endpoint).host, (await res.text()).slice(0, 200));
      } catch (e) { console.error('push', e); }
    }));
  } catch (e) { console.error('push', e); }
}

/** عدد الإيصالات اللي مستنية مراجعة (بيظهر رقم على أيقونة الأبلكيشن) */
export async function reviewCount(db: D1Database) {
  const r = await db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'pending' AND receipt_at IS NOT NULL").first<{ n: number }>();
  return r?.n ?? 0;
}

const arNum = (n: number) => String(n).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[+d]);

/** إشعار لطلب معيّن: «حجز جديد» أو «إيصال مستني التأكيد». بيفتح الطلب في اللوحة لما الأدمن يدوس عليه */
export async function notifyOrder(env: Env, orderId: string, kind: 'new' | 'receipt') {
  try {
    const o = await env.DB.prepare('SELECT code, total FROM orders WHERE id = ?').bind(orderId).first<{ code: string; total: number }>();
    if (!o) return;
    const inv = await env.DB.prepare('SELECT groom, bride FROM invitations WHERE order_id = ? ORDER BY created_at, slug LIMIT 1').bind(orderId)
      .first<{ groom: string; bride: string }>();
    const names = inv ? [inv.groom, inv.bride].filter(Boolean).join(' و') : '';
    const money = `${arNum(o.total)} ج`;
    await notifyAdmin(env, kind === 'new'
      ? { title: `حجز جديد ${o.code}`, body: `${names || 'عرسان جداد'}، ${money}. لسه مدفعش`, url: `/admin#${o.code}`, tag: o.code, badge: await reviewCount(env.DB) }
      : { title: `إيصال مستني التأكيد ${o.code}`, body: `${names || 'العرسان'} رفعوا صورة التحويل (${money}). افتح وأكّد الدفع`, url: `/admin#${o.code}`, tag: o.code, badge: await reviewCount(env.DB) });
  } catch (e) { console.error('push', e); }
}
