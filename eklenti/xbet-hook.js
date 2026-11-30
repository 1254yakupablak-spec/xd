// KOKLEYİCİ SPORTS · 1xBet sekmesinde, sayfanın kendi içinde (MAIN world) çalışır.
// Sayfanın Fetch/XHR ile aldığı JSON yanıtlarının bir kopyasını eklentinin okuyucusuna (xbet.js) iletir ve
// sayfanın "maç" isteğinin kalıbını (adres + başlıklar) öğrenir. xbet.js isteyince aynı kalıpla maç listesi ve
// maç oranları ister (arbitraj için). Bahis yapmaz, sayfanın isteklerini değiştirmez.
(() => {
  if (window.__kxHook || !/1xbet/i.test(location.hostname)) return;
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
    if (!text || text.length > MAX_CHARS || !/^\s*[{[]/.test(text)) return;
    try { forward(url, JSON.parse(text), tag); } catch { /* JSON değil */ }
  }
  function headersOf(h) {
    const out = {};
    if (!h) return out;
    if (h instanceof Headers) h.forEach((v, k) => { out[k] = v; });
    else if (Array.isArray(h)) for (const [k, v] of h) out[k] = v;
    else if (typeof h === 'object') Object.assign(out, h);
    return out;
  }
  const tellTpl = () => post({ __kxTpl: { game: !!tpl.game, gamePath: tpl.game?.path || '', params: tpl.params || null } });

  // Sayfanın isteklerinden: maç isteği (adresinde "game" + maç numarası) ve 1xBet'in ortak parametreleri
  // (partner, country, gr …) öğrenilir.
  function learn(url, method, headers) {
    if (String(method || 'GET').toUpperCase() !== 'GET') return;
    let u;
    try { u = new URL(url, location.href); } catch { return; }
    if (u.origin !== location.origin) return;
    const p = Object.fromEntries([...u.searchParams].filter(([k]) => /^(partner|country|gr|ref|cfview|whence)$/i.test(k)));
    if (Object.keys(p).length && /feed/i.test(u.pathname)) { tpl.params = { ...(tpl.params || {}), ...p }; tpl.headers = headers || tpl.headers; }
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
      if (res.ok && !SKIP.test(url)) {
        res.clone().text().then((t) => forwardText(url, t), () => {});
        learn(url, args[1]?.method || a?.method, headersOf(args[1]?.headers || a?.headers));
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
        if (this.status < 200 || this.status >= 300) return;
        if (this.responseType === 'json') forward(url, this.response);
        else if (this.responseType === '' || this.responseType === 'text') forwardText(url, this.responseText);
        learn(url, this.__kxM, this.__kxH);
      });
    }
    return origSend.call(this, body);
  };

  // xbet.js'ten istek: { __kxRun: { kind: 'list', sport } | { kind: 'game', id }, tag }.
  // Cevap: aynı tag ile __kxFeed (veri) ya da __kxFail.
  const qs = (o) => Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  async function get(url, tag, headers) {
    try {
      const r = await origFetch(url, { credentials: 'include', headers: headers || {} });
      if (!r.ok) { post({ __kxFail: true, tag, status: r.status, url }); return; }
      forwardText(url, await r.text(), tag);
    } catch (e) {
      post({ __kxFail: true, tag, status: 0, url, err: String(e?.message || e) });
    }
  }
  window.addEventListener('message', (ev) => {
    const run = ev.source === window && ev.data?.__kxRun;
    if (!run) return;
    const base = { lng: 'en', ...(tpl.params || {}) };
    if (run.kind === 'hello') { tellTpl(); return; }
    if (run.kind === 'sports') {
      get(`${location.origin}/service-api/LineFeed/GetSportsShortZip?${qs({ gr: 1, ...base })}`, run.tag, tpl.headers);
      return;
    }
    if (run.kind === 'list') {
      const u = `${location.origin}/service-api/LineFeed/Get1x2_VZip?${qs({ sports: run.sport, count: 2000, mode: 4, getEmpty: true, ...base })}`;
      get(u, run.tag, tpl.headers);
      return;
    }
    if (run.kind === 'game') {
      if (tpl.game) {
        const u = new URL(tpl.game.url);
        u.searchParams.set(tpl.game.param, String(run.id));
        if (u.searchParams.has('lng')) u.searchParams.set('lng', 'en');
        get(u.href, run.tag, tpl.game.headers);
      } else {
        const u = `${location.origin}/service-api/LineFeed/GetGameZip?${qs({ id: run.id, isSubGames: true, GroupEvents: true, countevents: 1000, grMode: 4, marketType: 1, ...base })}`;
        get(u, run.tag, tpl.headers);
      }
    }
  });
  setTimeout(tellTpl, 1000);
})();
