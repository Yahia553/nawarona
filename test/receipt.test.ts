import { describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { adminCookie, call, createOrder, invitation } from './helpers';

const webp = () => { const b = new Uint8Array(2048); b.set([...'RIFF'].map(c => c.charCodeAt(0))); b.set([...'WEBP'].map(c => c.charCodeAt(0)), 8); return b; };
const png = () => { const b = new Uint8Array(2048); b.set([0x89, 0x50, 0x4e, 0x47]); return b; };

type Order = Awaited<ReturnType<typeof createOrder>>;
const send = (o: Order, body: Uint8Array, n = 0) =>
  call(`/api/d/${o.invitations[n].slug}/receipt`, { method: 'POST', raw: body, type: 'image/webp', headers: o.invitations[n].auth });

describe('صورة التحويل', () => {
  it('قبل الدفع اللوحة فيها المبلغ ورقم التحويل، وبعد الصورة «بنراجعها»، وبعد التفعيل لأ', async () => {
    const o = await createOrder();
    const dash = async () => (await call(`/api/d/${o.invitations[0].slug}`, { headers: o.invitations[0].auth })).json;
    expect((await dash()).pay).toEqual({ total: o.total, instapay: env.INSTAPAY, vfcash: env.VFCASH, instapayLink: env.INSTAPAY_LINK, review: false });
    await send(o, webp());
    expect((await dash()).pay.review).toBe(true);
    await call(`/api/admin/orders/${o.code}/paid`, { method: 'POST', body: {}, headers: await adminCookie() });
    expect((await dash()).pay).toBeNull();
  });

  it('رفعها مش بيفعّل حاجة: الطلب بيستنى الأدمن، ومفيش لينكات للمعازيم لحد «تم الدفع»', async () => {
    const o = await createOrder({ invitations: [invitation(), invitation({ occasion: 'katb', template: 'katb', groom: 'عمر', bride: 'منى' })] });
    const r = await send(o, webp());
    expect(r.status).toBe(200);
    expect(r.json.invitation.status).toBe('pending');
    expect(r.json.links).toEqual([]);
    expect((await call('/' + o.invitations[1].slug)).text).not.toContain('"rsvp_open":true');
    const h = await adminCookie();
    const d = await call(`/api/admin/orders/${o.code}`, { headers: h });
    expect(d.json.order.status).toBe('pending');
    expect(d.json.order.receipt).toBe(true);
    expect(d.json.order.receipt_at).toBeTypeOf('number');
    // الأدمن بيلاقيه في «راجع التحويل» وفي الإحصائيات
    expect((await call('/api/admin/orders?status=review', { headers: h })).json.orders.map((x: any) => x.code)).toEqual([o.code]);
    expect((await call('/api/admin/stats', { headers: h })).json.review).toBe(1);
    // «تم الدفع» هو اللي بيفعّل الدعوات كلها، وبعدها مفيش صورة تانية بتتحفظ
    await call(`/api/admin/orders/${o.code}/paid`, { method: 'POST', body: {}, headers: h });
    const again = await send(o, new Uint8Array(0), 1);
    expect(again.status).toBe(200);
    expect(again.json.invitation.status).toBe('active');
    expect(again.json.links.map((l: any) => l.shareUrl)).toEqual(o.invitations.map(i => `https://nawarona.test/${i.slug}`));
    const id = (await env.DB.prepare('SELECT id FROM orders WHERE code = ?').bind(o.code).first<{ id: string }>())!.id;
    expect((await env.MEDIA.list({ prefix: `receipts/${id}/` })).objects).toHaveLength(1);
  });

  it('«الصورة غلط» بترجّع الطلب مستني الدفع، ويقدروا يرفعوا صورة تانية', async () => {
    const o = await createOrder(), h = await adminCookie();
    await send(o, webp());
    const r = await call(`/api/admin/orders/${o.code}/reject-receipt`, { method: 'POST', body: {}, headers: h });
    expect(r.status).toBe(200);
    expect(r.json.order.status).toBe('pending');
    expect(r.json.order.receipt_at).toBeNull();
    expect((await call('/api/admin/orders?status=review', { headers: h })).json.orders).toEqual([]);
    expect((await call(`/api/d/${o.invitations[0].slug}`, { headers: o.invitations[0].auth })).json.pay.review).toBe(false);
    expect((await send(o, webp())).json.pay.review).toBe(true);
    // بعد التفعيل مفيش رفض
    await call(`/api/admin/orders/${o.code}/paid`, { method: 'POST', body: {}, headers: h });
    expect((await call(`/api/admin/orders/${o.code}/reject-receipt`, { method: 'POST', body: {}, headers: h })).status).toBe(409);
  });

  it('أكتر من ٥ صور لنفس الطلب بيترفض', async () => {
    const o = await createOrder();
    for (let n = 0; n < 5; n++) expect((await send(o, webp())).status).toBe(200);
    expect((await send(o, webp())).status).toBe(429);
  });

  it('الأدمن بيشوف الصورة، ومش متاحة على /media', async () => {
    const o = await createOrder(), h = await adminCookie();
    expect((await call(`/api/admin/orders/${o.code}/receipt`, { headers: h })).status).toBe(404);
    expect((await call(`/api/admin/orders/${o.code}`, { headers: h })).json.order.receipt).toBe(false);
    await send(o, webp());
    const img = await call(`/api/admin/orders/${o.code}/receipt`, { headers: h });
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/webp');
    expect(img.headers.get('cache-control')).toBe('no-store');
    expect((await call(`/api/admin/orders/${o.code}/receipt`)).status).toBe(401);
    const key = (await env.MEDIA.list({ prefix: 'receipts/' })).objects[0].key;
    expect((await call('/media/' + key)).status).toBe(404);
  });

  it('بيرفض: نوع غلط، مفتاح غلط، وطلب ملغي', async () => {
    const o = await createOrder();
    expect((await send(o, png())).status).toBe(400);
    const bad = await call(`/api/d/${o.invitations[0].slug}/receipt`, { method: 'POST', raw: webp(), type: 'image/webp', headers: { authorization: 'Bearer ' + 'x'.repeat(43) } });
    expect(bad.status).toBe(401);
    expect((await call(`/api/d/${o.invitations[0].slug}`, { headers: o.invitations[0].auth })).json.invitation.status).toBe('pending');
    await call(`/api/admin/orders/${o.code}/cancel`, { method: 'POST', body: {}, headers: await adminCookie() });
    expect((await send(o, webp())).status).toBe(403);
  });
});
