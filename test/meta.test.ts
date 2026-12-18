import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { BASE, ORIGIN, adminCookie, call, invitation } from './helpers';
import { capiPayload, cleanAttribution, sha256, sourceOf } from '../src/lib/meta';

const FBC = 'fb.1.1765000000000.IwAR0abcdefghijkLMNOP';
const FBP = 'fb.1.1765000000000.1234567890';

async function order(attribution: unknown, headers: Record<string, string> = {}) {
  const r = await call('/api/orders', {
    method: 'POST', headers: { 'cf-connecting-ip': '41.1.2.3', 'user-agent': 'TestPhone/1.0', ...headers },
    body: { package: 1, addon: false, contact_phone: '01001234567', invitations: [invitation()], attribution },
  });
  expect(r.status).toBe(201);
  return r.json as { orderCode: string; total: number };
}
const saved = async (code: string) =>
  JSON.parse((await env.DB.prepare('SELECT attribution FROM orders WHERE code = ?').bind(code).first<{ attribution: string }>())!.attribution);

// الأحداث اللي اتبعتت لميتا في التست ده (fetch متراقب ومش بيطلع برّه)
let sent: { url: string; body: any }[] = [];
const graph = async (n: number) => {
  for (let i = 0; i < 50 && sent.length < n; i++) await new Promise(r => setTimeout(r, 20));
  return sent;
};

describe('بيانات الإعلان مع الطلب', () => {
  it('fbclid و fbc و fbp و UTM واللاندينج بيتحفظوا، ومعاهم IP والمتصفح من الطلب نفسه', async () => {
    const j = await order({ fbclid: 'IwAR0abcdefghijkLMNOP', fbc: FBC, fbp: FBP, utm_source: 'facebook', utm_campaign: 'test1', utm_content: 'A1', landing: `${BASE}/start?utm_source=facebook`, ref: 'https://l.facebook.com/x?y=z' });
    expect(await saved(j.orderCode)).toMatchObject({
      fbclid: 'IwAR0abcdefghijkLMNOP', fbc: FBC, fbp: FBP, utm_source: 'facebook', utm_campaign: 'test1', utm_content: 'A1',
      landing: `${BASE}/start?utm_source=facebook`, ref: 'https://l.facebook.com', ip: '41.1.2.3', ua: 'TestPhone/1.0',
    });
  });

  it('القيم الغلط بتترمي: fbc مش بالشكل الصح، لاندينج على موقع تاني، UTM طويل', async () => {
    const j = await order({ fbc: 'evil', fbp: 'x', landing: 'https://evil.example/start', utm_source: 'x'.repeat(500), fbclid: 'abc"<>' });
    const a = await saved(j.orderCode);
    expect(a.fbc).toBeUndefined(); expect(a.fbp).toBeUndefined(); expect(a.landing).toBeUndefined();
    expect(a.utm_source).toBeUndefined(); expect(a.fbclid).toBeUndefined();
  });

  it('لو فيه fbclid من غير fbc السيرفر بيعمل fbc منه', () => {
    expect(cleanAttribution({ fbclid: 'IwAR0abcdefghijkLMNOP' }, BASE)!.fbc).toMatch(/^fb\.1\.\d{13}\.IwAR0abcdefghijkLMNOP$/);
  });

  it('المصدر اللي بيظهر في الأدمن', async () => {
    expect(sourceOf({ utm_source: 'facebook', utm_campaign: 'test1' })).toBe('facebook / test1');
    expect(sourceOf({ fbclid: 'x' })).toBe('facebook (إعلان)');
    expect(sourceOf({ ref: 'https://www.google.com' })).toBe('google.com');
    expect(sourceOf({})).toBe('مباشر');
    const j = await order({ utm_source: 'invite', utm_medium: 'footer', utm_campaign: 'ahmd-sara' });
    const h = await adminCookie();
    const list = (await call('/api/admin/orders?status=unpaid', { headers: h })).json;
    const row = list.orders.find((o: any) => o.code === j.orderCode);
    expect(row.source).toBe('invite / ahmd-sara');
    expect(row.payUrl).toContain(`/pay/${j.orderCode}`);
    expect(row.invitations[0].previewUrl).toContain('?preview=');
    const d = (await call(`/api/admin/orders/${j.orderCode}`, { headers: h })).json;
    expect(d.order.attribution).toMatchObject({ utm_source: 'invite', utm_medium: 'footer' });
    expect(d.order.attribution.ip).toBeUndefined();
    expect(d.order.attribution.ua).toBeUndefined();
  });

  it('«صمّم ومدفعش» مفيهاش اللي رفعوا صورة تحويل', async () => {
    const j = await order(null);
    const h = await adminCookie();
    await env.DB.prepare('UPDATE orders SET receipt_at = ? WHERE code = ?').bind(Date.now(), j.orderCode).run();
    expect((await call('/api/admin/orders?status=unpaid', { headers: h })).json.orders.some((o: any) => o.code === j.orderCode)).toBe(false);
    expect((await call('/api/admin/orders?status=review', { headers: h })).json.orders.some((o: any) => o.code === j.orderCode)).toBe(true);
  });
});

describe('/api/ev (أحداث المتصفح)', () => {
  it('من موقع تاني مرفوض، والأحداث اللي فيها فلوس مش مسموحة من المتصفح', async () => {
    expect((await call('/api/ev', { method: 'POST', body: { name: 'PageView', id: 'PageView-abc123' } })).status).toBe(403);
    for (const name of ['Purchase', 'Lead', 'AddPaymentInfo', 'Hack'])
      expect((await call('/api/ev', { method: 'POST', body: { name, id: 'x-abc123' }, headers: ORIGIN })).status).toBe(400);
    expect((await call('/api/ev', { method: 'POST', body: { name: 'StartDesign', id: 'StartDesign-abc123' }, headers: ORIGIN })).status).toBe(204);
  });
});

describe('Conversions API (لما الـ secrets موجودين)', () => {
  beforeEach(() => {
    sent = [];
    Object.assign(env, { META_PIXEL_ID: '111222333', META_CAPI_TOKEN: 'test-token' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('https://graph.facebook.com/')) { sent.push({ url, body: JSON.parse(init.body) }); return new Response('{"events_received":1}'); }
      throw new Error('unexpected fetch ' + url);
    });
  });
  afterEach(() => { vi.restoreAllMocks(); delete (env as any).META_PIXEL_ID; delete (env as any).META_CAPI_TOKEN; delete (env as any).META_TEST_CODE; });

  it('رحلة كاملة: Lead مع الطلب، AddPaymentInfo مع الصورة، و Purchase من السيرفر بعد تأكيد الأدمن بقيم الإعلان المحفوظة', async () => {
    const j = await order({ fbc: FBC, fbp: FBP, landing: `${BASE}/start?fbclid=IwAR0abcdefghijkLMNOP` });
    const lead = (await graph(1))[0];
    expect(lead.url).toBe('https://graph.facebook.com/v24.0/111222333/events?access_token=test-token');
    expect(lead.body.data[0]).toMatchObject({ event_name: 'Lead', event_id: `order-${j.orderCode}`, action_source: 'website', custom_data: { value: j.total, currency: 'EGP' } });

    const dash = (await env.DB.prepare('SELECT id FROM orders WHERE code = ?').bind(j.orderCode).first<{ id: string }>())!;
    expect(dash.id).toBeTruthy();
    // الأدمن بيأكّد من جهاز تاني: Purchase لازم يروح بـ IP والمتصفح بتوع العريس مش الأدمن
    const h = await adminCookie();
    const r = await call(`/api/admin/orders/${j.orderCode}/paid`, { method: 'POST', body: {}, headers: { ...h, 'cf-connecting-ip': '9.9.9.9', 'user-agent': 'AdminLaptop' } });
    expect(r.status).toBe(200);
    const p = (await graph(2)).map(x => x.body.data[0]).find(e => e.event_name === 'Purchase');
    expect(p).toMatchObject({
      event_id: `paid-${j.orderCode}`, action_source: 'website', event_source_url: `${BASE}/start?fbclid=IwAR0abcdefghijkLMNOP`,
      custom_data: { value: j.total, currency: 'EGP', order_id: j.orderCode },
      user_data: { fbc: FBC, fbp: FBP, client_ip_address: '41.1.2.3', client_user_agent: 'TestPhone/1.0', ph: [await sha256('201001234567')] },
    });
    // تأكيد تاني لنفس الطلب مرفوض، فمفيش Purchase مكرر
    expect((await call(`/api/admin/orders/${j.orderCode}/paid`, { method: 'POST', body: {}, headers: h })).status).toBe(409);
  });

  it('أحداث المتصفح بتتبعت بنفس الـ event_id ومعاها fbc/fbp و IP المتصفح', async () => {
    const r = await call('/api/ev', { method: 'POST', headers: { ...ORIGIN, 'cf-connecting-ip': '41.5.5.5', 'user-agent': 'UA' },
      body: { name: 'InitiateCheckout', id: 'InitiateCheckout-abc123', params: { value: 299, currency: 'EGP', evil: 'x' }, url: `${BASE}/start`, fbc: FBC, fbp: FBP } });
    expect(r.status).toBe(204);
    const e = (await graph(1))[0].body.data[0];
    expect(e).toMatchObject({ event_name: 'InitiateCheckout', event_id: 'InitiateCheckout-abc123', event_source_url: `${BASE}/start`,
      custom_data: { value: 299, currency: 'EGP' }, user_data: { fbc: FBC, fbp: FBP, client_ip_address: '41.5.5.5', client_user_agent: 'UA' } });
    expect(e.custom_data.evil).toBeUndefined();
  });

  it('دوسة إنستاباي: AddPaymentInfo بمبلغ الطلب من الداتابيز ونفس event_id بتاع صورة التحويل، والطلب المدفوع أو الغلط مبيتبعتش', async () => {
    const j = await order({ fbc: FBC, fbp: FBP });
    await graph(1); sent = [];
    const r = await call('/api/ev', { method: 'POST', body: { name: 'AddPaymentInfo', id: `pay-${j.orderCode}`, params: { value: 1 } }, headers: { ...ORIGIN, 'cf-connecting-ip': '41.9.9.9' } });
    expect(r.status).toBe(204);
    const ev = (await graph(1))[0].body.data[0];
    expect(ev).toMatchObject({ event_name: 'AddPaymentInfo', event_id: `pay-${j.orderCode}`, custom_data: { value: j.total, currency: 'EGP', content_name: 'instapay' } });
    expect(ev.user_data).toMatchObject({ fbc: FBC, fbp: FBP, client_ip_address: '41.9.9.9' });
    sent = [];
    expect((await call('/api/ev', { method: 'POST', body: { name: 'AddPaymentInfo', id: 'pay-Z-0000' }, headers: ORIGIN })).status).toBe(204);
    expect((await call('/api/ev', { method: 'POST', body: { name: 'AddPaymentInfo', id: 'pay-whatever' }, headers: ORIGIN })).status).toBe(400);
    await new Promise(r => setTimeout(r, 100));
    expect(sent).toHaveLength(0);
  });

  it('META_TEST_CODE بيروح مع الأحداث عشان تظهر في Test Events', async () => {
    (env as any).META_TEST_CODE = 'TEST123';
    expect((await capiPayload(env, [{ event_name: 'PageView', event_id: 'x' }])).test_event_code).toBe('TEST123');
  });
});
