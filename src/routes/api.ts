import { Hono, type Context } from 'hono';
import { BUNDLES, ADDON_PER_INVITATION, orderTotal } from '../pricing';
import { validateOrder, validateRsvp } from '../lib/validate';
import { baseSlug, pickSlug } from '../lib/slug';
import { keyHash, previewToken, randomInt, randomToken, ulid } from '../lib/crypto';
import { allow, clientIp } from '../lib/ratelimit';
import { effectiveStatus } from '../db';
import { cleanAttribution, parseAttribution, sendCapi, userFromOrder } from '../lib/meta';
import { notifyOrder } from '../lib/push';

export const api = new Hono<{ Bindings: Env }>();
const HOUR = 36e5;

const MAX_BODY = 64 * 1024;
export async function readJson(req: Request): Promise<any> {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_BODY) return null;
  const text = await req.text();
  if (text.length > MAX_BODY) return null;
  try { return JSON.parse(text); } catch { return null; }
}

export const fail = (error: string, status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 500 = 400) =>
  new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

api.get('/config', c => c.json(
  { bundles: BUNDLES, addon: ADDON_PER_INVITATION, instapay: c.env.INSTAPAY, vfcash: c.env.VFCASH, whatsapp: c.env.WHATSAPP, domain: c.env.PUBLIC_DOMAIN, instapayLink: c.env.INSTAPAY_LINK || null, pixel: c.env.META_PIXEL_ID || null },
  200, { 'Cache-Control': 'public, max-age=300' },
));

// ===== الطلب: بيعمل الدعوات pending والطلب، وبيرجّع مفتاح لوحة العرسان مرة واحدة بس =====
api.post('/orders', async c => {
  const body = await readJson(c.req.raw);
  if (!body) return fail('الطلب مش مفهوم');
  const v = validateOrder(body);
  if (!v.ok) return fail(v.error);
  const order = v.value, now = Date.now(), db = c.env.DB;
  // بيانات الإعلان (fbclid/fbc/fbp/UTM) من المتصفح + IP والمتصفح من الطلب نفسه
  const attr = cleanAttribution(body.attribution, new URL(c.req.url).origin, c.req.raw);

  // الـ slugs: كل الأسامي المشابهة الموجودة في query واحدة
  const bases = [...new Set(order.invitations.map(i => baseSlug(i.groom, i.bride)))];
  const like = bases.map(() => '(slug = ? OR slug LIKE ?)').join(' OR ');
  const existing = await db.prepare(`SELECT slug FROM invitations WHERE ${like}`).bind(...bases.flatMap(b => [b, `${b}-%`])).all<{ slug: string }>();
  const taken = new Set(existing.results.map(r => r.slug));

  const orderId = ulid(now), origin = new URL(c.req.url).origin;
  const total = orderTotal(order.package, order.addon);
  const made: { slug: string; key: string; id: string }[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (const inv of order.invitations) {
    const slug = pickSlug(baseSlug(inv.groom, inv.bride), taken); taken.add(slug);
    const key = randomToken(32), id = ulid(now);
    made.push({ slug, key, id });
    stmts.push(db.prepare(
      `INSERT INTO invitations (id, slug, status, occasion, template, wording, groom, bride, events, show_program, program, notes, media, edit_token_hash, order_id, created_at)
       VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    ).bind(id, slug, inv.occasion, inv.template, inv.wording, inv.groom, inv.bride, JSON.stringify(inv.events), inv.show_program ? 1 : 0,
      JSON.stringify(inv.program), JSON.stringify(inv.notes), await keyHash(c.env.KEY_PEPPER, key), orderId, now));
  }

  // كود الطلب: Z-4821. لو اتكرر (نادر) بنجرب تاني
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = `Z-${attempt < 4 ? 1000 + randomInt(9000) : 100000 + randomInt(900000)}`;
    try {
      await db.batch([
        db.prepare('INSERT INTO orders (id, code, package, addon, total, status, contact_phone, created_at, attribution) VALUES (?, ?, ?, ?, ?, \'pending\', ?, ?, ?)')
          .bind(orderId, code, order.package, order.addon ? 1 : 0, total, order.contact_phone, now, attr ? JSON.stringify(attr) : null),
        ...stmts,
      ]);
      const invitations = await Promise.all(made.map(async m => ({
        slug: m.slug,
        previewUrl: `${origin}/${m.slug}?preview=${await previewToken(c.env.SESSION_SECRET, m.slug)}`,
        dashboardUrl: `${origin}/d/${m.slug}?k=${m.key}`,
      })));
      // Lead: نفس event_id اللي المتصفح بيبعته (order-كود الطلب)
      c.executionCtx.waitUntil(sendCapi(c.env, [{
        event_name: 'Lead', event_id: `order-${code}`, event_source_url: attr?.landing || `${origin}/start`,
        user: userFromOrder(attr || {}, order.contact_phone, orderId),
        custom_data: { value: total, currency: 'EGP', num_items: order.invitations.length },
      }]));
      c.executionCtx.waitUntil(notifyOrder(c.env, orderId, 'new'));
      return c.json({ orderCode: code, total, invitations }, 201);
    } catch (e) {
      const msg = String((e as Error)?.message || e);
      if (msg.includes('orders.code')) continue;          // الكود اتكرر
      if (msg.includes('invitations.slug')) return fail('حصل تعارض في اللينك، جرّبوا تاني', 409);
      throw e;
    }
  }
  return fail('حصلت مشكلة، جرّبوا تاني', 500);
});

// ===== أحداث المتصفح لميتا (Conversions API) =====
// البيكسل بيبعت الحدث من المتصفح، وده بيبعت نفسه من السيرفر بنفس event_id. أحداث الفلوس (Lead و AddPaymentInfo و Purchase)
// مش هنا: بتتبعت من السيرفر في مكانها (الطلب، صورة التحويل، تأكيد الأدمن) عشان محدش يقدر يزوّرها
const BROWSER_EVENTS = new Set(['PageView', 'ViewContent', 'StartDesign', 'InitiateCheckout', 'Contact']);
const EVENT_PARAMS = new Set(['value', 'currency', 'content_name', 'content_type', 'num_items']);

api.post('/ev', async c => {
  const origin = new URL(c.req.url).origin;
  if (c.req.header('origin') !== origin) return fail('مش مسموح', 403);
  const b = await readJson(c.req.raw);
  if (!b || typeof b.id !== 'string' || !/^[\w-]{6,80}$/.test(b.id)) return fail('الحدث مش مفهوم');
  if (b.name === 'AddPaymentInfo') return payClick(c, b);
  if (!BROWSER_EVENTS.has(b.name)) return fail('الحدث مش مفهوم');
  if (!(await allow(c.env, c.executionCtx, { ip: clientIp(c.req.raw), scope: 'ev', limit: 120, windowMs: HOUR }))) return fail('محاولات كتير', 429);
  const custom: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(b.params && typeof b.params === 'object' ? b.params : {})) {
    if (!EVENT_PARAMS.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e6) custom[k] = v;
    else if (typeof v === 'string' && v.length <= 60) custom[k] = v;
  }
  const a = cleanAttribution({ fbc: b.fbc, fbp: b.fbp, landing: b.url }, origin, c.req.raw) || {};
  c.executionCtx.waitUntil(sendCapi(c.env, [{
    event_name: b.name, event_id: b.id, event_source_url: a.landing || origin + '/',
    user: { ip: a.ip, ua: a.ua, fbc: a.fbc, fbp: a.fbp },
    ...(Object.keys(custom).length ? { custom_data: custom } : {}),
  }]));
  return c.body(null, 204);
});

/** دوسة «ادفعوا بإنستاباي»: AddPaymentInfo بنفس event_id بتاع صورة التحويل (pay-كود الطلب)، فميتا بتعدّها مرة واحدة للطلب.
 * المبلغ وبيانات الإعلان من الطلب نفسه في الداتابيز، مش من المتصفح، والطلب لازم يكون لسه مستني الدفع */
async function payClick(c: Context<{ Bindings: Env }>, b: any) {
  const m = /^pay-(Z-\d{4,6})$/.exec(b.id);
  if (!m) return fail('الحدث مش مفهوم');
  if (!(await allow(c.env, c.executionCtx, { ip: clientIp(c.req.raw), scope: 'ev-pay', limit: 20, windowMs: HOUR }))) return fail('محاولات كتير', 429);
  const o = await c.env.DB.prepare("SELECT id, code, total, contact_phone, attribution FROM orders WHERE code = ? AND status = 'pending'").bind(m[1])
    .first<{ id: string; code: string; total: number; contact_phone: string; attribution: string | null }>();
  if (!o) return c.body(null, 204);
  const origin = new URL(c.req.url).origin;
  const a = parseAttribution(o.attribution);
  const now = cleanAttribution({ fbc: b.fbc, fbp: b.fbp }, origin, c.req.raw) || {};
  c.executionCtx.waitUntil(sendCapi(c.env, [{
    event_name: 'AddPaymentInfo', event_id: `pay-${o.code}`, event_source_url: a.landing || `${origin}/start`,
    user: { ...userFromOrder(a, o.contact_phone, o.id), ip: now.ip || a.ip, ua: now.ua || a.ua, fbc: a.fbc || now.fbc, fbp: a.fbp || now.fbp },
    custom_data: { value: o.total, currency: 'EGP', content_name: 'instapay' },
  }]));
  return c.body(null, 204);
}

// ===== تأكيد الحضور =====
const RSVP_LIMIT = 10;

api.post('/i/:slug/rsvp', async c => {
  const body = await readJson(c.req.raw);
  if (!body) return fail('الرد مش مفهوم');
  const v = validateRsvp(body);
  if (!v.ok) return fail(v.error);
  const db = c.env.DB, now = Date.now();
  const inv = await db.prepare('SELECT id, status, expires_at, rsvp_open FROM invitations WHERE slug = ?')
    .bind(c.req.param('slug')).first<{ id: string; status: 'active'; expires_at: number | null; rsvp_open: number }>();
  if (!inv) return fail('الدعوة مش موجودة', 404);
  if (effectiveStatus(inv, now) !== 'active' || !inv.rsvp_open) return fail('باب الردود اتقفل', 403);

  // أقصى ١٠ ردود في الساعة من نفس الـ IP على نفس الدعوة
  if (!(await allow(c.env, c.executionCtx, { ip: clientIp(c.req.raw), scope: `rsvp:${inv.id}`, limit: RSVP_LIMIT, windowMs: HOUR })))
    return fail('محاولات كتير، جرّب كمان شوية', 429);

  const r = v.value;
  await db.prepare(
    `INSERT INTO rsvps (id, invitation_id, name, side, count, attending, message, device_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (invitation_id, device_id) DO UPDATE SET
       name = excluded.name, side = excluded.side, count = excluded.count, attending = excluded.attending,
       message = excluded.message, updated_at = excluded.updated_at`,
  ).bind(ulid(now), inv.id, r.name, r.side, r.count, r.attending ? 1 : 0, r.message, r.device_id, now, now).run();
  return c.json({ ok: true });
});
