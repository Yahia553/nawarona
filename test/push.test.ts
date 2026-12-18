import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { adminCookie, call, createOrder } from './helpers';
import { encryptPayload, validSub } from '../src/lib/push';

const enc = new TextEncoder();
const b64u = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const webp = () => { const b = new Uint8Array(2048); b.set([...'RIFF'].map(c => c.charCodeAt(0))); b.set([...'WEBP'].map(c => c.charCodeAt(0)), 8); return b; };

/** جهاز وهمي: مفاتيحه زي اللي المتصفح بيعملها، وبيفك الرسالة بنفس طريقة المتصفح (RFC 8291) */
async function fakeDevice(endpoint = 'https://fcm.googleapis.com/fcm/send/device-' + crypto.randomUUID()) {
  const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const hkdf = async (ikm: ArrayBuffer | Uint8Array, salt: Uint8Array, info: Uint8Array, n: number) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), n * 8));
  return {
    sub: { endpoint, keys: { p256dh: b64u(pub), auth: b64u(auth) } },
    async decrypt(body: Uint8Array) {
      const salt = body.slice(0, 16), idlen = body[20], asPub = body.slice(21, 21 + idlen), cipher = body.slice(21 + idlen);
      const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey } as any, kp.privateKey, 256);
      const ikm = await hkdf(shared, auth, cat(enc.encode('WebPush: info\0'), pub, asPub), 32);
      const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
      const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), cipher));
      expect(plain[plain.length - 1]).toBe(2);
      return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
    },
  };
}

describe('تشفير الإشعار', () => {
  it('الجهاز بيقدر يفك الرسالة بمفاتيحه', async () => {
    const d = await fakeDevice();
    const body = await encryptPayload(d.sub.keys, enc.encode(JSON.stringify({ title: 'حجز جديد' })));
    expect(new DataView(body.buffer).getUint32(16)).toBe(4096);
    expect(await d.decrypt(body)).toEqual({ title: 'حجز جديد' });
  });

  it('عنوان جهاز غلط بيترفض', async () => {
    const d = await fakeDevice();
    expect(validSub(d.sub, 'nawarona.test')).toMatchObject({ endpoint: d.sub.endpoint });
    expect(validSub({ ...d.sub, endpoint: 'http://fcm.googleapis.com/x' }, 'nawarona.test')).toBeNull();
    expect(validSub({ ...d.sub, endpoint: 'https://nawarona.test/api/admin/orders' }, 'nawarona.test')).toBeNull();
    expect(validSub({ ...d.sub, keys: { p256dh: 'abc', auth: d.sub.keys.auth } }, 'nawarona.test')).toBeNull();
  });
});

describe('إشعارات موبايل الأدمن', () => {
  let pushed: { url: string; headers: Headers; body: Uint8Array }[] = [];
  let reply = 201;
  const wait = async (n: number) => { for (let i = 0; i < 60 && pushed.length < n; i++) await new Promise(r => setTimeout(r, 20)); return pushed; };

  beforeEach(async () => {
    pushed = []; reply = 201;
    await env.DB.prepare('DELETE FROM push_subs').run();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('https://fcm.googleapis.com/')) {
        pushed.push({ url, headers: new Headers(init.headers), body: new Uint8Array(init.body) });
        return new Response(null, { status: reply });
      }
      throw new Error('unexpected fetch ' + url);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('من غير دخول: مفيش مفتاح ولا تسجيل جهاز', async () => {
    expect((await call('/api/admin/push/key')).status).toBe(401);
    const d = await fakeDevice();
    expect((await call('/api/admin/push/sub', { method: 'POST', body: d.sub, headers: { origin: 'https://nawarona.test' } })).status).toBe(401);
  });

  it('حجز جديد وصورة تحويل بيبعتوا إشعار مشفّر بتوقيع VAPID، والدوسة بتفتح الطلب', async () => {
    const h = await adminCookie();
    const d = await fakeDevice();
    const key = (await call('/api/admin/push/key', { headers: h })).json.key as string;
    expect(unb64(key)).toHaveLength(65);
    expect((await call('/api/admin/push/key', { headers: h })).json.key).toBe(key); // نفس المفتاح كل مرة
    expect((await call('/api/admin/push/sub', { method: 'POST', body: d.sub, headers: h })).status).toBe(200);

    const o = await createOrder();
    const [p] = await wait(1);
    expect(p.url).toBe(d.sub.endpoint);
    expect(p.headers.get('content-encoding')).toBe('aes128gcm');
    expect(p.headers.get('ttl')).toBe('86400');
    const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(p.headers.get('authorization')!)!;
    expect(m[4]).toBe(key);
    const claims = JSON.parse(new TextDecoder().decode(unb64(m[2])));
    expect(claims.aud).toBe('https://fcm.googleapis.com');
    expect(claims.exp).toBeGreaterThan(Date.now() / 1000);
    const pubKey = await crypto.subtle.importKey('raw', unb64(key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, unb64(m[3]), enc.encode(`${m[1]}.${m[2]}`))).toBe(true);
    expect(await d.decrypt(p.body)).toMatchObject({ title: `حجز جديد ${o.code}`, body: 'أحمد وسارة، ٢٩٩ ج. لسه مدفعش', url: `/admin#${o.code}`, tag: o.code });

    const r = await call(`/api/d/${o.invitations[0].slug}/receipt`, { method: 'POST', raw: webp(), type: 'image/webp', headers: o.invitations[0].auth });
    expect(r.status).toBe(200);
    const note = await d.decrypt((await wait(2))[1].body);
    expect(note).toMatchObject({ title: `إيصال مستني التأكيد ${o.code}`, url: `/admin#${o.code}` });
    expect(note.badge).toBeGreaterThanOrEqual(1);
  });

  it('الجهاز اللي اتشال (410) بيتمسح، وإشعار التجربة بيقول لو مفيش أجهزة', async () => {
    const h = await adminCookie();
    const d = await fakeDevice();
    await call('/api/admin/push/sub', { method: 'POST', body: d.sub, headers: h });
    reply = 410;
    expect((await call('/api/admin/push/test', { method: 'POST', body: {}, headers: h })).json).toMatchObject({ ok: true, devices: 1 });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs').first('n')).toBe(0);
    expect((await call('/api/admin/push/test', { method: 'POST', body: {}, headers: h })).status).toBe(400);
  });

  it('وقف الإشعارات بيمسح الجهاز', async () => {
    const h = await adminCookie();
    const d = await fakeDevice();
    await call('/api/admin/push/sub', { method: 'POST', body: d.sub, headers: h });
    await call('/api/admin/push/unsub', { method: 'POST', body: { endpoint: d.sub.endpoint }, headers: h });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs').first('n')).toBe(0);
  });
});
