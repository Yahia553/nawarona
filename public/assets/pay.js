// لينك الدفع (/pay/Z-1234?t=…): المبلغ ورقم التحويل، ورفع صورة التحويل، وبعد ما الأدمن يراجعها لينك الدعوة.
(() => {
  const { esc, ar, OCC, shrinkImage, instapayLink, openPreview } = window.Nawarona;
  const $ = (s, r = document) => r.querySelector(s);
  const app = $('#app');
  const code = decodeURIComponent(location.pathname.split('/')[2] || '');
  const token = new URLSearchParams(location.search).get('t') || '';
  const LOGO = '<a class="logo" href="/" style="font-size:24px"><img src="/img/logo-mark.webp" alt="" width="57" height="64"><img class="word" src="/img/logo-word.webp" alt="نورونا" width="266" height="96"></a>';
  let tt;
  function toast(msg) { let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); } t.textContent = msg; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), 2600); }
  const names = d => d.invitations.map(i => `${i.groom} و${i.bride}`).join(' · ');

  function shell(inner, d) {
    app.innerHTML = `<header class="dbar"><div class="wrap">${LOGO}<span class="t">${d ? 'طلب ' + esc(d.code) : ''}</span></div></header>
      <main class="wrap dmain">${d ? `<section class="hero-d"><p class="eyebrow">${esc((OCC[d.invitations[0]?.occasion] || OCC.hennawed).name)}</p><h1 class="names foilp">${esc(names(d))}</h1></section>` : ''}${inner}</main>`;
  }
  function denied(msg) {
    shell(`<div class="card" style="text-align:center;align-items:center;margin-top:12vh"><h2>مش قادرين نفتح اللينك</h2><p class="muted">${esc(msg || 'اللينك ده مش صحيح، اتأكدوا إنه نفس اللينك اللي وصلكم.')}</p></div>`);
  }

  // نفس الجهاز اللي اتعمل منه الطلب: مفتاح اللوحة محفوظ عليه، فبيشوفوا دعوتهم كاملة هنا. أي حد تاني معاه لينك الدفع مش بيظهرله الزرار
  const mine = (() => {
    try {
      const o = JSON.parse(localStorage.getItem('zaffa-orders') || '[]').find(x => x.code === code);
      return ((o && o.invitations) || []).map(x => { const u = new URL(x.dashboardUrl, location.href); return { label: x.label, slug: decodeURIComponent(u.pathname.split('/')[2] || ''), key: u.searchParams.get('k') }; }).filter(x => x.slug && x.key);
    } catch (e) { return []; }
  })();
  const pvHTML = () => mine.length ? `<div class="acts">${mine.map((x, i) => `<button class="btn btn-ghost" type="button" data-pv="${i}">شوفوا دعوتكم كاملة${mine.length > 1 && x.label ? '، ' + esc(x.label) : ''}</button>`).join('')}</div>` : '';
  app.addEventListener('click', async e => {
    const b = e.target.closest('[data-pv]'); if (!b || b.disabled) return;
    const x = mine[+b.dataset.pv]; b.disabled = true;
    try {
      const res = await fetch(`/api/d/${encodeURIComponent(x.slug)}`, { headers: { Authorization: 'Bearer ' + x.key } });
      if (!res.ok) throw new Error('المعاينة مش بتفتح دلوقتي، جرّبوا تاني');
      openPreview((await res.json()).invitation, () => toast('دي تجربة، الرد ما اتسجّلش'));
    } catch (er) { toast(er instanceof TypeError ? 'النت فاصل؟ جرّبوا تاني' : er.message); }
    finally { b.disabled = false; }
  });

  function render(d) {
    if (d.status === 'paid') return paid(d);
    if (d.status === 'cancelled') return shell('<section class="card"><p class="notebox">الطلب ده اتلغى. لو محتاجين حاجة كلّمونا واتساب.</p></section>', d);
    if (d.review) return review(d);
    const ip = d.instapayLink ? instapayLink(d.instapayLink) : null;
    const how = `إنستاباي على <b dir="ltr">${esc(d.instapay)}</b>${d.vfcash ? ` أو فودافون كاش على <b dir="ltr">${esc(d.vfcash)}</b>` : ''}`;
    shell(`<section class="card">
        <h2>دعوتكم جاهزة، فاضل الدفع بس</h2>
        ${pvHTML()}
        <p class="muted">${d.instapayLink ? `ادفعوا <b>${ar(d.total)} ج</b> بإنستاباي من الزرار ده` : `حوّلوا <b>${ar(d.total)} ج</b> ${how}`}، وارفعوا سكرين شوت التحويل هنا. بنراجعه ونفعّل دعوتكم، ويوصلكم لينكها تبعتوه لكل المعازيم.</p>
        ${d.instapayLink ? `<div class="acts"><a class="btn btn-gold" href="${esc(ip.href)}" target="${ip.app ? '_self' : '_blank'}" rel="noopener">ادفعوا ${ar(d.total)} ج بإنستاباي</a></div>
        <p class="muted small">${ip.hint || 'بيفتح إنستاباي على حسابنا على طول. '}لو ما فتحش، حوّلوا على الرقم ده:</p>` : ''}
        <div class="linkrow"><input class="inp" id="ip" readonly value="${esc(d.instapay)}" aria-label="رقم إنستاباي"><button class="btn btn-ghost sm" type="button" id="copy-ip">انسخ الرقم</button></div>
        <div class="acts"><label class="btn ${d.instapayLink ? 'btn-ghost' : 'btn-gold'} file">ارفعوا صورة التحويل<input class="vh" type="file" accept="image/*" id="receipt"></label></div>
        <p class="muted small" id="rstatus" role="status" hidden></p>
      </section>`, d);
    $('#copy-ip').addEventListener('click', () => copy($('#ip'), 'اتنسخ الرقم'));
    $('#receipt').addEventListener('change', e => { if (e.target.files.length) send(e.target.files[0]); });
  }

  // رفعوا الصورة وبنراجعها: يقدروا يرفعوا صورة تانية لو الأولى غلط
  function review(d) {
    shell(`<section class="card">
        <h2>وصلتنا صورة التحويل</h2>
        <p class="notebox">وصلتنا صورة التحويل 🤍 بنراجعها ونفعّل الدعوة في خلال ساعة (من ١٢ الضهر لـ ١٢ بالليل)، وهنبعتلكم رسالة واتساب أول ما تشتغل.</p>
        ${pvHTML()}
        <p class="muted small">ارجعوا للينك ده في أي وقت، ولما الدعوة تشتغل هتلاقوا لينكها هنا.</p>
        <div class="acts"><label class="btn btn-ghost sm file">رفعتوا صورة غلط؟ ارفعوا الصح<input class="vh" type="file" accept="image/*" id="receipt"></label></div>
        <p class="muted small" id="rstatus" role="status" hidden></p>
      </section>`, d);
    $('#receipt').addEventListener('change', e => { if (e.target.files.length) send(e.target.files[0]); });
  }

  function paid(d) {
    shell(`<section class="card">
        <h2>تمام كده، اتأكد الدفع 🎉</h2>
        <p class="muted">${d.links.length > 1 ? 'دعواتكم اشتغلت. دي لينكاتها، ابعتوها لكل المعازيم:' : 'دعوتكم اشتغلت. ده لينكها، ابعتوه لكل المعازيم:'}</p>
        ${d.links.map((l, i) => {
          const o = OCC[l.occasion] || OCC.hennawed, msg = `${o.tag}: ${l.groom} و${l.bride}\nاتفضلوا دعوتنا 💛\n${l.shareUrl}`;
          return `<div class="linkrow"><input class="inp" id="l${i}" readonly value="${esc(l.shareUrl)}" aria-label="لينك الدعوة"><button class="btn btn-ghost sm" type="button" data-copy="l${i}">انسخ</button></div>
            <div class="acts"><a class="btn btn-gold" href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">ابعتوها واتساب</a><a class="btn btn-ghost" href="${esc(l.shareUrl)}" target="_blank" rel="noopener">افتحوا الدعوة</a></div>`;
        }).join('')}
        <p class="notebox">لوحة المعازيم (مين جاي من الطرفين) لينكها محفوظ على الجهاز اللي عملتوا منه الطلب. لو محتاجينه كلّمونا واتساب.</p>
      </section>`, d);
    app.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => copy($('#' + b.dataset.copy), 'اتنسخ اللينك')));
  }

  function copy(input, ok) {
    const fallback = () => { input.focus(); input.select(); toast('متحدد، انسخوه'); };
    try { navigator.clipboard.writeText(input.value).then(() => toast(ok), fallback); } catch (e) { fallback(); }
  }

  function upload(blob, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', `/api/pay/${encodeURIComponent(code)}/receipt`);
      x.setRequestHeader('Authorization', 'Bearer ' + token);
      x.setRequestHeader('Content-Type', blob.type || 'image/jpeg');
      x.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      x.onload = () => {
        let j = {}; try { j = JSON.parse(x.responseText); } catch (e) {}
        if (x.status === 401) { denied(j.error); reject(new Error('auth')); }
        else if (x.status === 200) resolve(j); else reject(new Error(j.error || 'الرفع فشل، جرّبوا تاني'));
      };
      x.onerror = () => reject(new Error('النت فاصل؟ جرّبوا تاني'));
      x.send(blob);
    });
  }
  async function send(file) {
    const inp = $('#receipt'), say = t => { const st = $('#rstatus'); if (st) { st.hidden = false; st.textContent = t; } };
    inp.disabled = true;
    try {
      say('بنجهّز الصورة…');
      const d = await upload(await shrinkImage(file), p => say(`بنرفع… ${ar(Math.round(p * 100))}٪`));
      render(d);
      scrollTo({ top: 0, behavior: 'smooth' });
    } catch (er) { if (er.message !== 'auth') { say(er.message); inp.disabled = false; inp.value = ''; } }
  }

  (async () => {
    try {
      const res = await fetch(`/api/pay/${encodeURIComponent(code)}?t=${encodeURIComponent(token)}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return denied(j.error);
      render(j);
    } catch (e) { denied('النت فاصل؟ جرّبوا تفتحوا اللينك تاني.'); }
  })();
})();
