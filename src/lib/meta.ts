// Meta Conversions API: نفس أحداث البيكسل بتتبعت من السيرفر بنفس event_id، فميتا بتحسب الحدث مرة واحدة.
// رقم البيكسل والتوكن secrets (META_PIXEL_ID و META_CAPI_TOKEN). من غيرهم كل حاجة هنا مبتعملش حاجة (زي التجارب على الجهاز).
// META_TEST_CODE (اختياري): كود Test Events من Events Manager. طول ما هو موجود الأحداث بتظهر هناك بس، فامسحه بعد التجربة.

/** بيانات الإعلان اللي الزائر جه بيها، بتتحفظ مع الطلب (orders.attribution) */
export type Attribution = {
  fbclid?: string; fbc?: string; fbp?: string;
  utm_source?: string; utm_medium?: string; utm_campaign?: string; utm_content?: string; utm_term?: string;
  landing?: string; ref?: string;
  /** من الطلب نفسه وقت تأكيد الأوردر (مش من المتصفح): بيتبعتوا مع Purchase عشان ميتا تربطه بنفس الشخص */
  ip?: string; ua?: string;
  at?: number;
};

const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'] as const;
const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined);
const FBC_RE = /^fb\.\d\.\d{10,13}\.[\w.-]{10,500}$/;
const FBP_RE = /^fb\.\d\.\d{10,13}\.\d{5,25}$/;

/** اللي جاي من المتصفح مش موثوق: كل قيمة بتتشيّك وطولها محدود، واللينكات لازم تكون على موقعنا */
export function cleanAttribution(raw: unknown, origin: string, req?: Request): Attribution | null {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const a: Attribution = {};
  const fbclid = str(r.fbclid, 500);
  if (fbclid && /^[\w.-]+$/.test(fbclid)) a.fbclid = fbclid;
  const fbc = str(r.fbc, 600);
  if (fbc && FBC_RE.test(fbc)) a.fbc = fbc;
  else if (a.fbclid) a.fbc = `fb.1.${Date.now()}.${a.fbclid}`;
  const fbp = str(r.fbp, 60);
  if (fbp && FBP_RE.test(fbp)) a.fbp = fbp;
  for (const k of UTM) { const v = str(r[k], 120); if (v) a[k] = v; }
  const landing = str(r.landing, 600);
  if (landing) { try { if (new URL(landing).origin === origin) a.landing = landing; } catch {} }
  const ref = str(r.ref, 300);
  if (ref) { try { a.ref = new URL(ref).origin; } catch {} }
  if (typeof r.at === 'number' && r.at > 1.6e12 && r.at < Date.now() + 864e5) a.at = Math.round(r.at);
  if (req) {
    const ip = req.headers.get('cf-connecting-ip'), ua = req.headers.get('user-agent');
    if (ip) a.ip = ip.slice(0, 64);
    if (ua) a.ua = ua.slice(0, 400);
  }
  return Object.keys(a).length ? a : null;
}

export function parseAttribution(s: string | null | undefined): Attribution {
  if (!s) return {};
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

/** المصدر اللي بيظهر جنب الطلب في الأدمن */
export function sourceOf(a: Attribution): string {
  if (a.utm_source) return [a.utm_source, a.utm_campaign].filter(Boolean).join(' / ');
  if (a.fbclid || a.fbc) return 'facebook (إعلان)';
  if (a.ref) { try { return new URL(a.ref).hostname.replace(/^www\./, ''); } catch {} }
  return 'مباشر';
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
export const sha256 = async (s: string) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
/** 01012345678 → 201012345678 (الصيغة اللي ميتا عايزاها قبل الـ hash) */
export const metaPhone = (p: string) => (p.startsWith('0') ? '20' + p.slice(1) : p);

export type CapiEvent = {
  event_name: string; event_id: string; event_time?: number; event_source_url?: string;
  user?: { ip?: string; ua?: string; fbc?: string; fbp?: string; phone?: string; external_id?: string };
  custom_data?: Record<string, string | number>;
};

export const capiEnabled = (env: Env) => !!(env.META_PIXEL_ID && env.META_CAPI_TOKEN);

/** الشكل اللي Graph API عايزه. الموبايل والـ external_id بيتعملهم hash، والباقي زي ما هو */
export async function capiPayload(env: Env, events: CapiEvent[]) {
  const data = await Promise.all(events.map(async e => {
    const u = e.user || {}, user_data: Record<string, unknown> = {};
    if (u.ip) user_data.client_ip_address = u.ip;
    if (u.ua) user_data.client_user_agent = u.ua;
    if (u.fbc) user_data.fbc = u.fbc;
    if (u.fbp) user_data.fbp = u.fbp;
    if (u.phone) user_data.ph = [await sha256(metaPhone(u.phone))];
    if (u.external_id) user_data.external_id = [await sha256(u.external_id)];
    return {
      event_name: e.event_name, event_id: e.event_id, event_time: e.event_time ?? Math.floor(Date.now() / 1000),
      action_source: 'website', ...(e.event_source_url ? { event_source_url: e.event_source_url } : {}),
      user_data, ...(e.custom_data ? { custom_data: e.custom_data } : {}),
    };
  }));
  return { data, ...(env.META_TEST_CODE ? { test_event_code: env.META_TEST_CODE } : {}) };
}

/** بيبعت لميتا. أي غلط بيتسجل في اللوج بس، عمره ما بيوقّف الطلب أو الدفع */
export async function sendCapi(env: Env, events: CapiEvent[]) {
  if (!capiEnabled(env) || !events.length) return;
  const v = env.META_API_VERSION || 'v24.0';
  try {
    const res = await fetch(`https://graph.facebook.com/${v}/${encodeURIComponent(env.META_PIXEL_ID!)}/events?access_token=${encodeURIComponent(env.META_CAPI_TOKEN!)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(await capiPayload(env, events)),
    });
    if (!res.ok) console.error('capi', events.map(e => e.event_name).join(','), res.status, (await res.text()).slice(0, 500));
  } catch (e) { console.error('capi', e); }
}

/** بيانات الشخص من الطلب المحفوظ (للأحداث اللي بتتبعت من السيرفر بس، زي Purchase) */
export const userFromOrder = (a: Attribution, phone: string, orderId: string) =>
  ({ ip: a.ip, ua: a.ua, fbc: a.fbc, fbp: a.fbp, phone, external_id: orderId });
