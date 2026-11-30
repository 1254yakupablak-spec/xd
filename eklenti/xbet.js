// KOKLEYİCİ SPORTS · 1xBet sekmesinde çalışan okuyucu (arbitraj için).
// xbet-hook.js'in ilettiği yanıtlardan maçları (futbol, basketbol) ve maçların bütün oranlarını çıkarır,
// chrome.storage'a yazar (xbGames, xbOdds, xbMeta). 6q sayfasındaki eklenti eşleşen maçların listesini
// (xbWant) yazar; bu okuyucu o maçların oranlarını sırayla ister. Bahis yapmaz.
(() => {
  if (window.top !== window || window.__kxReader || !/1xbet|1xlite|^(www\.)?1x[a-z]*-\d+\./i.test(location.hostname)) return;
  window.__kxReader = true;

  // 1xBet branş no → ad (maç listesi gelince 1xBet'in kendi adlarıyla güncellenir).
  const SPORT_NAMES = { 1: 'Football', 2: 'Ice Hockey', 3: 'Basketball', 4: 'Tennis', 6: 'Volleyball', 8: 'Handball' };
  const LIST_EVERY = 5 * 60 * 1000;
  const KEEP_PAST = 3 * 3600 * 1000;
  let games = {};
  let odds = {};
  let meta = { host: location.hostname, listOk: null, listAt: 0, gameTpl: false, err: null, fails: 0 };
  let dirty = false;
  let alive = true;

  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const nameOf = (v) => str(v) || str(v?.fullName) || str(v?.name) || str(v?.opps?.[0]?.name) || str(v?.title) || str(v?.N);
  const engOf = (v) => str(v?.fullNameEng) || '';
  function startOf(o) {
    for (const src of [o, o.matchInfo]) {
      if (!src || typeof src !== 'object') continue;
      for (const k of ['S', 'startDate', 'start', 'dateStart', 'startTime', 'date']) if (src[k] != null) return src[k];
    }
    return null;
  }
  function asGame(o) {
    const home = str(o.O1) || nameOf(o.opponent1) || nameOf(o.opp1) || nameOf(o.team1);
    const away = str(o.O2) || nameOf(o.opponent2) || nameOf(o.opp2) || nameOf(o.team2);
    if (!home || !away || home === away) return null;
    let start = startOf(o);
    if (typeof start === 'string') start = Date.parse(start) / 1000;
    if (start > 1e11) start /= 1000;
    const id = o.I ?? o.id ?? o.gameId ?? o.matchInfo?.id;
    if (id == null || !(start > 1e9)) return null;
    const si = o.SI ?? o.sportId ?? o.sport?.id ?? o.matchInfo?.sportId;
    return {
      id: String(id), home, away, start,
      homeEng: str(o.O1E) || engOf(o.opponent1), awayEng: str(o.O2E) || engOf(o.opponent2),
      league: str(o.L) || str(o.LE) || nameOf(o.liga) || nameOf(o.league) || '',
      si: si ?? null,
      sportName: str(o.SE) || str(o.SN) || str(o.sportName) || str(o.sport?.name) || SPORT_NAMES[si] || null,
      sub: !!(str(o.TG) || str(o.PN)), // alt oyun (yarı, korner …): ana maç değil
    };
  }
  // Oran: { T: tür, P: çizgi, C: oran, G: grup, B: kapalı }. Yeni biçim: { type, parameter, cf, groupId, blocked }.
  function addOdd(rec, o, g) {
    const t = o.T ?? o.type;
    const c = o.C ?? o.cf ?? o.coef;
    if (t == null || typeof c !== 'number' || !(c > 1) || o.B === true || o.blocked === true) return;
    const p = o.P ?? o.parameter ?? o.param ?? '';
    rec[`${t}|${p}`] = c;
    void g;
  }
  function oddsDeep(rec, node, depth = 0) {
    if (depth > 9 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) oddsDeep(rec, x, depth + 1); return; }
    if ((node.T ?? node.type) != null && (node.C ?? node.cf) != null) { addOdd(rec, node); return; }
    for (const k in node) {
      if (/^(sg|subgames?|SG)$/i.test(k)) continue; // alt oyunlar (1. yarı, korner) maç sonu oranı değil
      const v = node[k];
      if (v && typeof v === 'object') oddsDeep(rec, v, depth + 1);
    }
  }
  // Yanıttaki bütün maçları bulur; maçın oranlarını (E, AE, GE, eventGroups) alır.
  function absorb(node, depth = 0, found = []) {
    if (depth > 8 || !node || typeof node !== 'object') return found;
    if (Array.isArray(node)) { for (const x of node) absorb(x, depth + 1, found); return found; }
    const g = asGame(node);
    if (g && !g.sub) {
      const old = games[g.id] || {};
      games[g.id] = { ...old, ...g, sportName: g.sportName || old.sportName || null, seenAt: Date.now() };
      const rec = {};
      for (const k of ['E', 'AE', 'GE', 'eventGroups', 'centralBlockEventGroups', 'events']) if (node[k]) oddsDeep(rec, node[k]);
      if (Object.keys(rec).length) {
        // Liste yanıtı sadece ana oranları verir: maçın ayrıntılı oranlarını silmesin, birleştirilir.
        const full = !!node.GE || !!node.eventGroups;
        odds[g.id] = { at: Date.now(), full: full || !!odds[g.id]?.full, o: full ? rec : { ...(odds[g.id]?.o || {}), ...rec } };
      }
      found.push(g.id);
      dirty = true;
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object' && !(g && ['E', 'AE', 'GE', 'SG', 'eventGroups', 'centralBlockEventGroups', 'events', 'opponent1', 'opponent2'].includes(k))) absorb(v, depth + 1, found);
    }
    return found;
  }

  // ---------- kayıt ----------
  async function load() {
    try {
      const s = await chrome.storage.local.get(['xbGames', 'xbOdds']);
      games = { ...(s.xbGames || {}), ...games };
      odds = { ...(s.xbOdds || {}), ...odds };
    } catch { alive = false; }
  }
  // Birden çok 1xBet sekmesi açık olabilir: kayıt her seferinde depodakiyle birleştirilir (biri öbürünün maçlarını
  // silmesin). Her sekmenin durumu ayrı (xbMetaBy[adres]); xbMeta en çok maç okuyan sekmenin durumudur.
  let mineG = 0;
  let mineO = 0;
  async function save() {
    if (!dirty || !alive) return;
    dirty = false;
    const now = Date.now();
    let st = {};
    try { st = await chrome.storage.local.get(['xbGames', 'xbOdds', 'xbMetaBy']); } catch { alive = false; return; }
    mineG = Object.keys(games).length;
    mineO = Object.values(odds).filter((v) => v.full).length;
    const G = { ...(st.xbGames || {}), ...games };
    const O = { ...(st.xbOdds || {}) };
    for (const [id, v] of Object.entries(odds)) if (!O[id] || (v.at >= O[id].at && (v.full || !O[id].full))) O[id] = v;
    for (const [id, g] of Object.entries(G)) if (g.start * 1000 < now - KEEP_PAST) { delete G[id]; delete O[id]; }
    for (const [id, v] of Object.entries(O)) if (!G[id] || now - v.at > 24 * 3600 * 1000) delete O[id];
    games = G;
    odds = O;
    meta = { ...meta, at: now, mineGames: mineG, mineOdds: mineO, games: Object.keys(G).length, odds: Object.values(O).filter((v) => v.full).length };
    const by = Object.fromEntries(Object.entries(st.xbMetaBy || {}).filter(([h, m]) => h !== meta.host && now - (m.at || 0) < 30 * 60 * 1000));
    by[meta.host] = meta;
    const best = Object.values(by).sort((a, b) => (b.mineGames || 0) - (a.mineGames || 0) || (b.at || 0) - (a.at || 0))[0];
    try { await chrome.storage.local.set({ xbGames: G, xbOdds: O, xbMetaBy: by, xbMeta: { ...best, games: meta.games, odds: meta.odds, at: Math.max(...Object.values(by).map((m) => m.at || 0)) } }); } catch { alive = false; }
  }
  setInterval(save, 3000);

  // ---------- istekler ----------
  const waiting = new Map();
  let seq = 0;
  function run(req) {
    const tag = `kx${++seq}`;
    return new Promise((resolve) => {
      const t = setTimeout(() => { waiting.delete(tag); resolve({ ok: false, status: 'zaman aşımı' }); }, 15000);
      waiting.set(tag, (r) => { clearTimeout(t); resolve(r); });
      window.postMessage({ __kxRun: { ...req, tag } }, location.origin);
    });
  }
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data) return;
    const d = ev.data;
    if (d.__kxTpl) { meta.gameTpl = !!d.__kxTpl.game; meta.gamePath = d.__kxTpl.gamePath || ''; dirty = true; return; }
    if (d.__kxDiag) { meta.diag = d.__kxDiag; dirty = true; return; }
    if (d.__kxFeed) {
      const ids = absorb(d.data);
      shape(d.url, d.data, ids.length, !!d.tag);
      const cb = d.tag && waiting.get(d.tag);
      if (cb) { waiting.delete(d.tag); cb({ ok: true, ids, data: d.data }); }
      return;
    }
    if (d.__kxFail) {
      const cb = d.tag && waiting.get(d.tag);
      if (cb) { waiting.delete(d.tag); cb({ ok: false, status: d.status }); }
    }
  });

  // Bütün branşlar: önce 1xBet'in branş listesi (adlarıyla), sonra her branşın maç listesi.
  // Tanı: gelen verinin biçimi (adres, üst düzey alan adları, ilk kaydın alan adları, bulunan maç sayısı).
  function shape(url, data, found, ext) {
    let p = '';
    try { p = new URL(url, location.href).pathname; } catch { p = String(url).slice(0, 80); }
    const top = data && typeof data === 'object' ? Object.keys(data).slice(0, 12) : [typeof data];
    let arr = Array.isArray(data) ? data : null;
    if (!arr && data && typeof data === 'object') {
      for (const k of ['Value', 'items', 'data', 'games', 'events', 'result']) if (Array.isArray(data[k])) { arr = data[k]; break; }
    }
    const first = arr?.[0] && typeof arr[0] === 'object' ? Object.keys(arr[0]).slice(0, 30) : null;
    const list = (meta.shapes || []).filter((sh) => sh.p !== p);
    list.push({ p, ext, top, first, n: arr ? arr.length : null, found, at: Date.now() });
    meta.shapes = list.slice(-20);
    dirty = true;
  }
  async function refreshList() {
    let ok = false;
    let ids = [];
    const sr = await run({ kind: 'sports' });
    const arr = sr.ok ? (Array.isArray(sr.data?.Value) ? sr.data.Value : Array.isArray(sr.data) ? sr.data : []) : [];
    for (const x of arr) {
      const id = x.I ?? x.id;
      const nm = str(x.N) || str(x.name);
      if (id != null && nm) { SPORT_NAMES[id] = nm; ids.push(id); }
    }
    if (!ids.length) ids = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 26, 29, 30, 31, 40, 66];
    meta.sports = ids.length;
    for (const sp of ids) {
      const r = await run({ kind: 'list', sport: sp });
      if (r.ok && r.ids.length) ok = true;
      else if (!r.ok) meta.err = `maç listesi alınamadı (${r.status})`;
    }
    if (!ok && !meta.err) meta.err = 'maç listesi boş geldi';
    meta.listOk = ok;
    meta.listAt = Date.now();
    if (ok) meta.err = null;
    dirty = true;
  }

  // 6q'daki eklentinin istediği maçlar: yakın maçların oranı 3 dakikada, uzaktakiler 10 dakikada bir yenilenir.
  let want = [];
  let busy = false;
  const ttl = (g) => ((g.start * 1000 - Date.now()) < 24 * 3600 * 1000 ? 3 * 60 * 1000 : 10 * 60 * 1000);
  async function pump() {
    if (busy || !alive) return;
    busy = true;
    try {
      const due = want.filter((id) => games[id] && (!odds[id]?.full || Date.now() - odds[id].at > ttl(games[id])));
      let i = 0;
      const worker = async () => {
        while (i < due.length && alive) {
          const id = due[i++];
          const r = await run({ kind: 'game', id });
          if (!r.ok) { meta.fails++; meta.err = `maç oranı alınamadı (${r.status})`; }
        }
      };
      await Promise.all([worker(), worker()]);
    } finally { busy = false; }
  }
  async function readWant() {
    try { want = ((await chrome.storage.local.get('xbWant')).xbWant || []).map(String); } catch { alive = false; }
  }
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.xbWant) { want = (ch.xbWant.newValue || []).map(String); pump(); }
  });

  (async () => {
    await load();
    window.postMessage({ __kxRun: { kind: 'hello' } }, location.origin);
    await readWant();
    await refreshList();
    pump();
    setInterval(async () => { dirty = true; if (Date.now() - meta.listAt > LIST_EVERY) await refreshList(); pump(); }, 60 * 1000);
  })();
})();
