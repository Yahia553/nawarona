// Meta Pixel + Conversions API، على صفحة اللاندينج و /start بس (مش على الدعوات ولا لوحة العرسان). الـ CSP بتاعه في public/_headers
// - بيانات الإعلان (fbclid و UTM) بتتحفظ أول ما الزائر يدخل، وبتتبعت مع الطلب (window.nwAttr) عشان الشراء يتربط بالإعلان
// - كل حدث بيتبعت من المتصفح (fbq) ومن السيرفر (/api/ev) بنفس eventID، فميتا بتحسبه مرة واحدة
// - رقم البيكسل جاي من السيرفر (secret اسمه META_PIXEL_ID). لو مش موجود البيكسل مقفول
(() => {
  // ===== بيانات الإعلان: على أي دومين (عشان التجارب على الجهاز تتحفظ في الداتابيز برضه) =====
  const KEY = 'nw-attr', DAY = 864e5, KEEP = 90 * DAY;
  const UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
  const read = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); return v && Date.now() - (v.at || 0) < KEEP ? v : null; } catch (e) { return null; } };
  const cookie = n => (document.cookie.match(new RegExp('(?:^|; )' + n + '=([^;]*)')) || [])[1];
  const setCookie = (n, v) => { document.cookie = `${n}=${v}; max-age=${KEEP / 1000}; path=/; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`; };
  const q = new URLSearchParams(location.search), fbclid = q.get('fbclid');
  // زيارة جاية من إعلان أو لينك عليه UTM بتغطّي على القديمة. الزيارة العادية بتسيب القديمة زي ما هي
  if (fbclid || UTM.some(k => q.get(k))) {
    const a = { at: Date.now(), landing: location.origin + location.pathname + location.search };
    if (fbclid) { a.fbclid = fbclid; a.fbc = `fb.1.${Date.now()}.${fbclid}`; }
    UTM.forEach(k => { const v = q.get(k); if (v) a[k] = v.slice(0, 120); });
    if (document.referrer && !document.referrer.startsWith(location.origin)) a.ref = document.referrer.slice(0, 300);
    if (!fbclid) { const old = read(); if (old && old.fbc) { a.fbc = old.fbc; a.fbclid = old.fbclid; } }
    try { localStorage.setItem(KEY, JSON.stringify(a)); } catch (e) {}
  } else if (!read() && document.referrer && !document.referrer.startsWith(location.origin)) {
    try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), landing: location.href.slice(0, 600), ref: document.referrer.slice(0, 300) })); } catch (e) {}
  }
  // نفس الكوكيز اللي البيكسل بيستخدمها: لو عملناها إحنا الأول البيكسل بيكمّل بيها، والسيرفر بيبعت نفس القيم
  const stored = read();
  if (stored && stored.fbc && !cookie('_fbc')) setCookie('_fbc', stored.fbc);
  if (!cookie('_fbp')) setCookie('_fbp', `fb.1.${Date.now()}.${Math.floor(Math.random() * 1e10)}`);
  window.nwAttr = () => ({ ...(read() || {}), fbc: cookie('_fbc') || (read() || {}).fbc, fbp: cookie('_fbp') });

  // ===== الأحداث =====
  window.nwTrack = () => {};
  // على الدومين الحقيقي بس: التجارب على localhost كانت بتتحسب طلبات ودفع حقيقي وبتلخبط تعلّم الإعلانات
  if (!/(^|\.)nawarona\.com$/.test(location.hostname)) return;
  const STANDARD = new Set(['PageView', 'ViewContent', 'InitiateCheckout', 'AddPaymentInfo', 'Lead', 'Contact', 'Purchase']);
  // دول بس اللي المتصفح بيبعتهم للسيرفر. Lead السيرفر بيبعته لوحده مع الطلب. AddPaymentInfo (دوسة إنستاباي) السيرفر بياخد مبلغه من الطلب نفسه
  const MIRROR = new Set(['PageView', 'ViewContent', 'StartDesign', 'InitiateCheckout', 'Contact', 'AddPaymentInfo']);
  const newId = name => `${name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let fbq = null;
  const queue = [];
  function send(name, params, eventID) {
    if (fbq) fbq(STANDARD.has(name) ? 'track' : 'trackCustom', name, params || {}, { eventID });
    if (MIRROR.has(name)) {
      const a = window.nwAttr();
      fetch('/api/ev', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, id: eventID, params: params || {}, url: location.href.slice(0, 600), fbc: a.fbc, fbp: a.fbp }) }).catch(() => {});
    }
  }
  window.nwTrack = (name, params, eventID) => {
    const id = eventID || newId(name);
    if (fbq) send(name, params, id); else queue.push([name, params, id]);
  };
  fetch('/api/config').then(r => r.json()).then(cfg => {
    const PIXEL_ID = cfg && cfg.pixel;
    if (!PIXEL_ID) return;
    const f = window.fbq = function () { f.callMethod ? f.callMethod.apply(f, arguments) : f.queue.push(arguments); };
    if (!window._fbq) window._fbq = f;
    f.push = f; f.loaded = true; f.version = '2.0'; f.queue = [];
    const s = document.createElement('script');
    s.async = true; s.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(s);
    // من غيره البيكسل بيقرا الزراير والخانات لوحده، وفيها رقم موبايل العرسان
    f('set', 'autoConfig', false, PIXEL_ID);
    f('init', PIXEL_ID);
    fbq = f;
    queue.splice(0).forEach(x => send(...x));
  }).catch(() => {});
  window.nwTrack('PageView');
})();
