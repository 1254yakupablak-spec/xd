// KOKLEYİCİ SPORTS · 1xBet sekmesinde, sayfanın kendi içinde (MAIN world) çalışır.
// Sayfanın Fetch/XHR ile aldığı JSON yanıtlarının bir kopyasını eklentinin okuyucusuna (xbet.js) iletir ve
// sayfanın "maç" isteğinin kalıbını (adres + başlıklar) öğrenir. xbet.js isteyince aynı kalıpla maç listesi ve
// maç oranları ister (arbitraj için). Bahis yapmaz, sayfanın isteklerini değiştirmez.
// Tanı için sitedeki veri isteklerinin adresini (parametre adlarıyla) ve durumunu kaydeder; çerez/kimlik yazılmaz.
(() => {
  if (window.__kxHook || !/1xbet|1xlite|^(www\.)?1x[a-z]*-\d+\./i.test(location.hostname)) return;
  window.__kxHook = true;

  const SKIP = /genfiles|dictionary|analytics|fatman|sys-icons|licenses|\.svg|\.png|\.css|\.js(\?|$)/i;
  const MAX_CHARS = 4_000_000;
  const TPL_KEY = 'kxTpl';
  const NOT_ODDS = /info|stat|h2h|preview|live/i;
  let tpl = {};
  try { tpl = JSON.parse(localStorage.getItem(TPL_KEY) || '{}') || {}; } catch { tpl = {}; }

  const post = (msg) => { try { window.postMessage(msg, location.origin); } catch { /* klonlanamadı */ } };
  const forward = (url, data, tag = null) => post({ __kxFeed: true, url: String(url), data, tag });
  function forwardText(url, text, tag) {
    if (!text || text.length > MAX_CHARS || !/^\s*[{[]/.test(text)) return false;
    try { forward(url, JSON.parse(text), tag); return true; } catch { return false; }
  }
  function headersOf(h) {
    const out = {};
    if (!h) return out;
    if (h instanceof Headers) h.forEach((v, k) => { out[k] = v; });
    else if (Array.isArray(h)) for (const [k, v] of h) out[k] = v;
    else if (typeof h === 'object') Object.assign(out, h);
    return out;
  }
  const tellTpl = () => post({ __kxTpl: { game: !!tpl.game, gamePath: tpl.game?.path || '', list: !!tpl.list, listPath: tpl.list?.path || '', params: tpl.params || null } });

  // ---------- tanı ----------
  const diag = [];
  let diagT = null;
  const SHOW = /^(sports|lng|mode|count|gr|partner|country|getempty|grmode|markettype|issubgames|groupevents|countevents|virtualsports|champs|cfview|ref|sport|sportid|type|selectedms|champs|champids|sportids|ms|subsportid|champ)$/i;
  function note(url, status, size, src, hdrs = null) {
    let u;
    try { u = new URL(url, location.href); } catch { return; }
    if (u.origin !== location.origin || SKIP.test(u.pathname) || !/service-api|feed|line|game|sport|event|champ/i.test(u.pathname)) return;
    const q = [...u.searchParams].map(([k, v]) => (SHOW.test(k) ? `${k}=${v.slice(0, 24)}` : k)).join('&');
    const key = src === 'ext' ? `${src} ${u.pathname}?${q}` : `${src} ${u.pathname}`;
    const i = diag.findIndex((d) => d.key === key);
    if (i >= 0) diag.splice(i, 1);
    diag.push({ key, p: u.pathname, q, st: status, n: size, src, h: hdrs ? Object.keys(hdrs).join(',') : undefined, at: Date.now() });
    while (diag.length > 60) diag.shift();
    clearTimeout(diagT);
    diagT = setTimeout(() => post({ __kxDiag: diag.map(({ key, ...d }) => d) }), 500);
  }

  // Sayfanın isteklerinden: maç isteği (adresinde "game" + maç numarası) ve 1xBet'in ortak parametreleri
  // (partner, country, gr …) öğrenilir.
  function learn(url, method, headers) {
    if (String(method || 'GET').toUpperCase() !== 'GET') return;
    let u;
    try { u = new URL(url, location.href); } catch { return; }
    if (u.origin !== location.origin) return;
    const p = Object.fromEntries([...u.searchParams].filter(([k]) => /^(partner|country|gr|ref|cfview|whence)$/i.test(k)));
    if (Object.keys(p).length && /feed/i.test(u.pathname)) { tpl.params = { ...(tpl.params || {}), ...p }; tpl.headers = headers || tpl.headers; }
    // Maç listesi isteği (yeni: main-line-feed/v3/games1x2, eski: LineFeed/Get1x2_VZip). Canlı akış değil.
    if (/\/(games1x2|Get1x2_VZip)$/i.test(u.pathname) && !/live/i.test(u.pathname)) {
      const cnt = Number(u.searchParams.get('count')) || 0;
      if (!tpl.list || cnt >= (tpl.list.count || 0) || Date.now() - (tpl.list.at || 0) > 3600e3) tpl.list = { url: u.href, path: u.pathname, headers, count: cnt, at: Date.now() };
    }
    if (/game/i.test(u.pathname) && !NOT_ODDS.test(u.pathname)) {
      const param = [...u.searchParams].find(([k, v]) => /^(id|gameid|eventid|game|i)$/i.test(k) && /^\d{6,}$/.test(v))?.[0];
      if (param) tpl.game = { url: u.href, param, path: u.pathname, headers, at: Date.now() };
    }
    try { localStorage.setItem(TPL_KEY, JSON.stringify(tpl)); } catch { /* yer yok */ }
    tellTpl();
  }

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      const a = args[0];
      const url = typeof a === 'string' ? a : (a?.url || String(a));
      const hd = headersOf(args[1]?.headers || a?.headers);
      note(url, res.status, Number(res.headers.get('content-length')) || null, 'site', hd);
      if (res.ok && !SKIP.test(url)) {
        res.clone().text().then((t) => forwardText(url, t), () => {});
        learn(url, args[1]?.method || a?.method, hd);
      }
    } catch { /* sayfayı etkilemesin */ }
    return res;
  };
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const origSet = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (m, url, ...rest) { this.__kxUrl = String(url); this.__kxM = m; this.__kxH = {}; return origOpen.call(this, m, url, ...rest); };
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) { if (this.__kxH) this.__kxH[k] = v; return origSet.call(this, k, v); };
  XMLHttpRequest.prototype.send = function (body) {
    const url = this.__kxUrl;
    if (url && !SKIP.test(url)) {
      this.addEventListener('load', () => {
        let size = null;
        try { size = this.responseType === '' || this.responseType === 'text' ? this.responseText.length : null; } catch { size = null; }
        note(url, this.status, size, 'site', this.__kxH);
        if (this.status < 200 || this.status >= 300) return;
        if (this.responseType === 'json') forward(url, this.response);
        else if (this.responseType === '' || this.responseType === 'text') forwardText(url, this.responseText);
        learn(url, this.__kxM, this.__kxH);
      });
    }
    return origSend.call(this, body);
  };

  // ---------- eklentinin istekleri ----------
  // xbet.js'ten istek: { __kxRun: { kind: 'sports' | 'list' | 'game', sport?, id? , tag } }.
  // Cevap: aynı tag ile __kxFeed (veri) ya da __kxFail.
  const qs = (o) => Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  // quiet: başarısızlık bildirilmez (sıradaki yol denenecek). Başarıda true.
  async function get(url, tag, headers, quiet = false) {
    try {
      const r = await origFetch(url, { credentials: 'include', headers: headers || {} });
      const t = r.ok ? await r.text() : '';
      note(url, r.status, t.length || null, 'ext', headers);
      if (r.ok && forwardText(url, t, tag)) return true;
      if (!quiet) post({ __kxFail: true, tag, status: r.ok ? 'JSON değil' : r.status, url });
      return false;
    } catch (e) {
      note(url, 0, null, 'ext', headers);
      if (!quiet) post({ __kxFail: true, tag, status: 0, url, err: String(e?.message || e) });
      return false;
    }
  }
  // Yolları sırayla dener; çalışan yol hatırlanır ve sonraki seferde önce o denenir.
  async function tryAll(kind, urls, tag) {
    const first = Math.min(tpl[`ok_${kind}`] || 0, urls.length - 1);
    const order = [first, ...urls.map((_, i) => i).filter((i) => i !== first)];
    for (let n = 0; n < order.length; n++) {
      const [u, hd] = urls[order[n]];
      if (await get(u, tag, hd, n < order.length - 1)) {
        tpl[`ok_${kind}`] = order[n];
        try { localStorage.setItem(TPL_KEY, JSON.stringify(tpl)); } catch { /* yer yok */ }
        return;
      }
    }
  }
  const JH = { Accept: 'application/json, text/plain, */*' };
  window.addEventListener('message', (ev) => {
    const run = ev.source === window && ev.data?.__kxRun;
    if (!run) return;
    const O = location.origin;
    const base = { lng: 'en', ...(tpl.params || {}) };
    const min = { lng: 'en', country: base.country || 1, partner: base.partner || 1 };
    if (run.kind === 'hello') { tellTpl(); return; }
    if (run.kind === 'sports') {
      const p = qs({ gr: base.gr || 1, ...base });
      tryAll('sports', [
        [`${O}/service-api/LineFeed/GetSportsShortZip?${p}`, tpl.headers],
        [`${O}/service-api/LineFeed/GetSportsShortZip?${p}`, JH],
        [`${O}/service-api/LineFeed/GetSportsShortZip?${qs(min)}`, JH],
        [`${O}/LineFeed/GetSportsShortZip?${qs(min)}`, JH],
      ], run.tag);
      return;
    }
    // Menü ve lig listesi (yeni site): selectedMs = "bölüm.branş" ya da "bölüm.branş.lig" (bölüm 2 = TOP, 1 = A-Z).
    if ((run.kind === 'menu' || (run.kind === 'list' && 'ms' in run)) && tpl.list) {
      const u = new URL(tpl.list.url);
      u.searchParams.set('lng', 'en');
      if (run.ms) u.searchParams.set('selectedMs', run.ms); else u.searchParams.delete('selectedMs');
      if (run.kind === 'menu') {
        u.pathname = u.pathname.replace(/[^/]+$/, 'leftMenuSports');
        for (const k of ['cfView', 'count', 'grMode']) u.searchParams.delete(k);
      }
      get(u.href, run.tag, tpl.list.headers);
      return;
    }
    if (run.kind === 'menu') { post({ __kxFail: true, tag: run.tag, status: 'kalıp yok' }); return; }
    if (run.kind === 'list') {
      // Sayfanın kendi liste isteği öğrenildiyse: aynı adres ve başlıklarla, daha çok maç (count) ve İngilizce adlarla.
      // Site değiştirilmiş isteği kabul etmezse sırayla daha az değişikliğe, en sonda isteğin aynısına düşülür.
      if (tpl.list) {
        // sport: branş numarası (sitenin parametre adı bilinmiyor: sırayla sports / sportId / sport denenir).
        const v = (count, en, sk) => {
          const u = new URL(tpl.list.url);
          if (count && u.searchParams.has('count')) u.searchParams.set('count', String(count));
          if (en && u.searchParams.has('lng')) u.searchParams.set('lng', 'en');
          if (sk) u.searchParams.set(sk, String(run.sport));
          return [u.href, tpl.list.headers];
        };
        if (run.sport) tryAll('listSp', [v(0, true, 'sports'), v(0, true, 'sportId'), v(0, true, 'sport')], run.tag);
        else tryAll('list3', [v(0, true), v(0, false)], run.tag);
        return;
      }
      if (!run.sport) { post({ __kxFail: true, tag: run.tag, status: 'kalıp yok' }); return; }
      const p = qs({ sports: run.sport, count: 1000, mode: 4, getEmpty: true, ...base });
      const p2 = qs({ sports: run.sport, count: 1000, mode: 4, getEmpty: true, ...min });
      tryAll('list', [
        [`${O}/service-api/LineFeed/Get1x2_VZip?${p}`, tpl.headers],
        [`${O}/service-api/LineFeed/Get1x2_VZip?${p}`, JH],
        [`${O}/service-api/LineFeed/Get1x2_VZip?${p2}`, JH],
        [`${O}/LineFeed/Get1x2_VZip?${p2}`, JH],
      ], run.tag);
      return;
    }
    if (run.kind === 'game') {
      const urls = [];
      if (tpl.game) {
        for (const en of [true, false]) {
          const u = new URL(tpl.game.url);
          u.searchParams.set(tpl.game.param, String(run.id));
          if (en && u.searchParams.has('lng')) u.searchParams.set('lng', 'en');
          urls.push([u.href, tpl.game.headers]);
        }
      }
      const p = qs({ id: run.id, isSubGames: true, GroupEvents: true, countevents: 1000, grMode: 4, marketType: 1, ...base });
      urls.push([`${O}/service-api/LineFeed/GetGameZip?${p}`, tpl.headers], [`${O}/service-api/LineFeed/GetGameZip?${p}`, JH]);
      tryAll('game', urls, run.tag);
    }
  });
  setTimeout(tellTpl, 1000);
})();
