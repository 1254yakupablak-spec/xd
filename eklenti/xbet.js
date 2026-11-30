// KOKLEYİCİ SPORTS · 1xBet sekmesinde çalışan okuyucu (arbitraj için).
// xbet-hook.js'in ilettiği yanıtlardan maçları (bütün branşlar) ve maçların bütün oranlarını çıkarır,
// chrome.storage'a yazar (xbGames, xbOdds, xbMeta, xbMetaBy). 6q sayfasındaki eklenti eşleşen maçların listesini
// (xbWant) yazar; bu okuyucu o maçların oranlarını sırayla ister. Bahis yapmaz.
// 1xBet'in iki biçimi okunur: eski LineFeed (I, O1, O2, S, GE: [{ G, E: [[{ T, C, P }]] }]) ve yeni main-line-feed/v3
// (id, opponent1, opponent2, startTs, sport, eventGroups … { groupId, type, parameter, cf }); tür kodları aynı.
(() => {
  if (window.top !== window || window.__kxReader || !/1xbet|1xlite|^(www\.)?1x[a-z]*-\d+\./i.test(location.hostname)) return;
  window.__kxReader = true;

  const SPORT_NAMES = { 1: 'Football', 2: 'Ice Hockey', 3: 'Basketball', 4: 'Tennis', 6: 'Volleyball', 8: 'Handball' };
  const LIST_EVERY = 60 * 60 * 1000; // bütün liglerin taranması
  // 1xBet çok istek görünce "aşırı yük" (529) ya da bağlantı hatası döndürüyor: art arda 5 hatada istekler 10 dk durur.
  let failRun = 0;
  let pauseUntil = 0;
  const paused = () => Date.now() < pauseUntil;
  function noteResult(r) {
    if (r.ok) { failRun = 0; return; }
    if (r.status === 529 || r.status === 429 || r.status === 0 || r.status === 'zaman aşımı') failRun++;
    if (failRun >= 5) {
      pauseUntil = Date.now() + 10 * 60 * 1000;
      failRun = 0;
      meta.err = '1xBet istekleri reddediyor (' + r.status + '); 10 dk bekleniyor. Sürerse 1xBet sekmesini yenile.';
      meta.pausedAt = Date.now();
      dirty = true;
    }
  }
  const KEEP_PAST = 3 * 3600 * 1000;
  const FEED = /line-?feed|gameEvents|GetGameZip|Get1x2/i; // sadece maç bülteni yanıtları (istatistik, banner vb. değil)
  // Maçın bütün (karşılaştırılan) oranları: yeni sitede lig listesi (games1x2) de maç sonucu, çifte şans, handikap,
  // Alt/Üst, takım Alt/Üst ve karşılıklı golü veriyor.
  const FULL = /gameEvents|GetGameZip|games1x2/i;
  let games = {};
  let odds = {};
  let meta = { ver: (() => { try { return chrome.runtime.getManifest().version; } catch { return '?'; } })(), host: location.hostname, listOk: null, listAt: 0, gameTpl: false, listTpl: false, err: null, fails: 0 };
  let dirty = false;
  let alive = true;

  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const nameOf = (v) => str(v) || str(v?.fullName) || str(v?.name) || str(v?.opps?.[0]?.name) || str(v?.title) || str(v?.N);
  const engOf = (v) => str(v?.fullNameEng) || str(v?.nameEng) || str(v?.opps?.[0]?.nameEng) || '';
  function startOf(o) {
    for (const src of [o, o.matchInfo, o.matchInfoObj]) {
      if (!src || typeof src !== 'object') continue;
      for (const k of ['S', 'startTs', 'startDate', 'start', 'dateStart', 'startTime', 'date']) if (src[k] != null) return src[k];
    }
    return null;
  }
  function asGame(o) {
    const home = str(o.O1) || nameOf(o.opponent1) || nameOf(o.opp1) || nameOf(o.team1);
    const away = str(o.O2) || nameOf(o.opponent2) || nameOf(o.opp2) || nameOf(o.team2);
    if (!home || !away || home === away) return null;
    let start = startOf(o);
    if (typeof start === 'string') start = /^\d+$/.test(start) ? Number(start) : Date.parse(start) / 1000;
    if (start > 1e11) start /= 1000;
    const id = o.I ?? o.id ?? o.gameId;
    if (id == null || !(start > 1e9)) return null;
    const so = o.sport && typeof o.sport === 'object' ? o.sport : null;
    const si = o.SI ?? o.sportId ?? so?.id ?? (typeof o.sport === 'number' ? o.sport : null);
    const main = o.mainGameId ?? o.mainConstId;
    return {
      id: String(id), home, away, start,
      homeEng: str(o.O1E) || engOf(o.opponent1), awayEng: str(o.O2E) || engOf(o.opponent2),
      league: str(o.L) || str(o.LE) || str(o.liga?.nameEng) || nameOf(o.liga) || nameOf(o.league) || '',
      si: si ?? null,
      sportName: str(o.SE) || str(so?.nameEng) || str(o.sportNameEng) || str(so?.name) || str(o.SN) || str(o.sportName) || SPORT_NAMES[si] || null,
      // alt oyun (yarı, korner …): ana maç değil
      cid: o.constId ?? o.mainConstId ?? o.CI ?? null,
      lid: o.liga?.id ?? o.LI ?? null,
      sub: !!(str(o.TG) || str(o.PN) || (o.mainGameId != null && o.id != null && String(o.mainGameId) !== String(o.id))),
      v: 2,
    };
    void main;
  }
  // Oran: { T: tür, P: çizgi, C: oran, B: kapalı } ya da { type, parameter, cf, blocked }.
  function addOdd(rec, o) {
    const t = o.T ?? o.type;
    const c = o.C ?? o.cf ?? o.coef;
    if (t == null || typeof c !== 'number' || !(c > 1) || o.B === true || o.blocked === true) return;
    const p = o.P ?? o.parameter ?? o.param ?? '';
    rec[`${t}|${p}`] = c;
  }
  function oddsDeep(rec, node, depth = 0) {
    if (depth > 10 || !node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) oddsDeep(rec, x, depth + 1); return; }
    if ((node.T ?? node.type) != null && (node.C ?? node.cf) != null) { addOdd(rec, node); return; }
    for (const k in node) {
      if (/^(sg|subgames?|subGamesForMainGame)$/i.test(k)) continue; // alt oyunlar maç sonu oranı değil
      const v = node[k];
      if (v && typeof v === 'object') oddsDeep(rec, v, depth + 1);
    }
  }
  const ODD_KEYS = ['E', 'AE', 'GE', 'eventGroups', 'centralBlockEventGroups', 'events'];
  function putOdds(id, node, full) {
    const rec = {};
    for (const k of ODD_KEYS) if (node[k]) oddsDeep(rec, node[k]);
    if (!Object.keys(rec).length) return;
    const old = odds[id];
    // Liste yanıtı sadece ana oranları verir: ayrıntılı oranları silmesin, birleştirilir.
    odds[id] = full ? { v: 2, at: Date.now(), full: true, o: rec } : { v: 2, at: old?.full ? old.at : Date.now(), full: !!old?.full, o: { ...(old?.o || {}), ...rec } };
    dirty = true;
  }
  // Yanıttaki bütün maçları bulur; maçın oranlarını alır. Maç oranı yanıtında (gameEvents) takım adı yoksa maç
  // numarasıyla daha önce okunan maça bağlanır.
  function absorb(node, full, depth = 0, found = []) {
    if (depth > 8 || !node || typeof node !== 'object') return found;
    if (Array.isArray(node)) { for (const x of node) absorb(x, full, depth + 1, found); return found; }
    const g = asGame(node);
    if (g && !g.sub) {
      const old = games[g.id] || {};
      games[g.id] = { ...old, ...g, sportName: g.sportName || old.sportName || null, seenAt: Date.now() };
      putOdds(g.id, node, full);
      found.push(g.id);
      dirty = true;
    } else if (!g && full && depth <= 2) {
      const id = node.id ?? node.I;
      if (id != null && games[String(id)] && ODD_KEYS.some((k) => node[k])) { putOdds(String(id), node, true); found.push(String(id)); }
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object' && !/^(sg|subGamesForMainGame)$/i.test(k) && !(g && [...ODD_KEYS, 'SG', 'opponent1', 'opponent2'].includes(k))) absorb(v, full, depth + 1, found);
    }
    return found;
  }

  // ---------- kayıt ----------
  async function load() {
    try {
      const s = await chrome.storage.local.get(['xbGames', 'xbOdds']);
      // Eski sürümlerin yanlış okuduğu kayıtlar (istatistik sayfasındaki maçlar) alınmaz.
      games = { ...Object.fromEntries(Object.entries(s.xbGames || {}).filter(([, g]) => g.v === 2)), ...games };
      odds = { ...Object.fromEntries(Object.entries(s.xbOdds || {}).filter(([id, v]) => games[id] && v.v === 2)), ...odds };
    } catch { alive = false; }
  }
  // Birden çok 1xBet sekmesi açık olabilir: kayıt her seferinde depodakiyle birleştirilir (biri öbürünün maçlarını
  // silmesin). Her sekmenin durumu ayrı (xbMetaBy[adres]); xbMeta en çok maç okuyan sekmenin durumudur.
  async function save() {
    if (!dirty || !alive) return;
    dirty = false;
    const now = Date.now();
    let st = {};
    try { st = await chrome.storage.local.get(['xbGames', 'xbOdds', 'xbMetaBy']); } catch { alive = false; return; }
    const mineG = Object.keys(games).length;
    const mineO = Object.values(odds).filter((v) => v.full).length;
    const G = { ...Object.fromEntries(Object.entries(st.xbGames || {}).filter(([, g]) => g.v === 2)), ...games };
    const O = Object.fromEntries(Object.entries(st.xbOdds || {}).filter(([, v]) => v.v === 2));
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
      const t = setTimeout(() => { waiting.delete(tag); resolve({ ok: false, status: 'zaman aşımı' }); }, 20000);
      waiting.set(tag, (r) => { clearTimeout(t); resolve(r); });
      window.postMessage({ __kxRun: { ...req, tag } }, location.origin);
    });
  }
  // Tanı: gelen verinin biçimi (adres, üst düzey alan adları, ilk kaydın alan adları, bulunan maç sayısı).
  const sportIds = new Set();
  function learnSports(data) {
    const walk = (n, d = 0) => {
      if (!n || typeof n !== 'object' || d > 4) return;
      if (Array.isArray(n)) { n.forEach((v) => walk(v, d + 1)); return; }
      if (n.sportId != null) sportIds.add(Number(n.sportId));
      if (Array.isArray(n.sports)) for (const s of n.sports) if (s && s.id != null) sportIds.add(Number(s.id));
    };
    walk(data);
    meta.sportIds = sportIds.size;
  }
  function shape(url, data, found, ext) {
    let p = '';
    try { p = new URL(url, location.href).pathname; } catch { p = String(url).slice(0, 80); }
    if (!FEED.test(p) && !ext) return;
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
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data) return;
    const d = ev.data;
    if (d.__kxTpl) {
      const firstList = !meta.listTpl && !!d.__kxTpl.list;
      meta.gameTpl = !!d.__kxTpl.game; meta.gamePath = d.__kxTpl.gamePath || ''; meta.listTpl = !!d.__kxTpl.list; meta.listPath = d.__kxTpl.listPath || '';
      dirty = true;
      // Liste kalıbı ilk öğrenildiğinde hemen istenir (arka plandaki sekmede zamanlayıcılar yavaşlayabiliyor).
      if (firstList && !listing) refreshList().then(pump);
      return;
    }
    if (d.__kxDiag) { meta.diag = d.__kxDiag; dirty = true; return; }
    if (d.__kxFeed) {
      let path = '';
      try { path = new URL(d.url, location.href).pathname; } catch { path = String(d.url); }
      const ids = FEED.test(path) ? absorb(d.data, FULL.test(path)) : [];
      if (/leftMenuSports|champsBar|topChamps/i.test(path)) learnSports(d.data);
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

  // Maç listesi: sayfanın kendi liste isteğinin kalıbıyla (öğrenildiyse), daha çok maç isteyerek.
  let listing = false;
  // Bütün ligler: menüden (bölüm → branş → lig / ülke grubu → alt lig) gezilir, her ligin maçları ayrı istenir.
  // Sadece 6q'da da olan branşlar. Ülke grubunda (ör. İngiltere) maç gelmez; grubun alt ligleri istenir.
  const CRAWL_SPORTS = /^(football|basketball|tennis|ice hockey|volleyball|handball|baseball|american football|esports|cricket|rugby|water polo|bandy|floorball|boxing|australian rules)$/i;
  const secOf = (data, s) => (Array.isArray(data) ? data.find((x) => x.menuSectionId === s) : null);
  const ligasOf = (data, s, sp) => (secOf(data, s)?.sports || []).find((x) => x.id === sp)?.ligas || [];
  async function crawl() {
    if (listing) return;
    listing = true;
    const t0 = Date.now();
    let reqs = 0;
    let leagues = 0;
    let found = 0;
    const R = async (req) => { reqs++; if (paused() || meta.blocked) return { ok: false, status: 'duraklatıldı', ids: [] }; const r = await run(req); noteResult(r); return r; };
    const take = (r, ms) => {
      if (!(r.ok && r.ids.length)) return false;
      leagues++;
      found += r.ids.length;
      for (const id of r.ids) if (games[id]) games[id].ms = ms;
      return true;
    };
    try {
      const top = await R({ kind: 'menu', ms: null });
      if (!top.ok) { meta.err = 'menü alınamadı (' + top.status + ')'; return; }
      const jobs = [];
      for (const s of [2, 1]) for (const sp of secOf(top.data, s)?.sports || []) if (CRAWL_SPORTS.test(String(sp.name || '')) && sp.gamesCount > 0) jobs.push([s, sp.id, sp.name]);
      for (const [s, sp, name] of jobs) {
        const m = await R({ kind: 'menu', ms: s + '.' + sp });
        const ligas = ligasOf(m.data, s, sp).filter((l) => l.gamesCount > 0);
        let i = 0;
        const worker = async () => {
          while (i < ligas.length && alive) {
            const l = ligas[i++];
            const lms = s + '.' + sp + '.' + l.id;
            if (take(await R({ kind: 'list', ms: lms }), lms)) continue;
            const g = await R({ kind: 'menu', ms: s + '.' + sp + '.' + l.id });
            const subs = (ligasOf(g.data, s, sp).find((x) => x.id === l.id)?.subLigas || []).filter((x) => x.gamesCount > 0);
            for (const su of subs) { const sms = s + '.' + sp + '.' + su.id; take(await R({ kind: 'list', ms: sms }), sms); }
          }
        };
        await worker(); // tek tek: 1xBet yoğun isteği engelliyor
        if (paused()) break;
        meta.crawl = { running: true, at: t0, reqs, leagues, found, now: name };
        dirty = true;
      }
      meta.crawl = { at: Date.now(), took: Math.round((Date.now() - t0) / 1000), sports: jobs.length, reqs, leagues, found };
      meta.listOk = found > 0;
      meta.err = found > 0 ? null : 'tarama maç bulamadı';
    } finally {
      listing = false;
      meta.listAt = Date.now();
      dirty = true;
    }
  }
  async function refreshList() {
    if (meta.listTpl) return crawl();
    if (listing) return;
    listing = true;
    meta.listTry = Date.now();
    let r;
    const bySport = {};
    try {
      r = await run({ kind: 'list' });
    } finally { listing = false; }
    delete meta.listBySport;
    void bySport;
    const ok = r.ok && r.ids.length > 0;
    meta.listOk = ok;
    meta.listAt = Date.now();
    meta.err = ok ? null : r.ok ? 'maç listesi boş geldi' : r.status === 'kalıp yok' ? null : `maç listesi alınamadı (${r.status})`;
    dirty = true;
  }

  // 6q'daki eklentinin istediği maçlar: yakın maçların oranı 3 dakikada, uzaktakiler 10 dakikada bir yenilenir.
  let want = [];
  let forceAt = 0; // 6q'da "Tara"ya basıldı: bundan eski oranlar hemen yenilenir
  let busy = false;
  const ttl = (g) => ((g.start * 1000 - Date.now()) < 24 * 3600 * 1000 ? 3 * 60 * 1000 : 10 * 60 * 1000);
  async function pump() {
    if (busy || !alive) return;
    busy = true;
    try {
      const due = want.filter((id) => games[id] && (!odds[id]?.full || odds[id].at < forceAt || Date.now() - odds[id].at > ttl(games[id])));
      meta.due = due.length;
      meta.pumpAt = Date.now();
      dirty = true;
      const byMs = new Map();
      const noMs = [];
      for (const id of due) {
        const ms = games[id].ms;
        if (ms) { if (!byMs.has(ms)) byMs.set(ms, 0); byMs.set(ms, byMs.get(ms) + 1); } else noMs.push(id);
      }
      // Çok maç isteyen lig önce.
      const leaguesDue = [...byMs.entries()].sort((a, b) => b[1] - a[1]).map(([ms]) => ms);
      meta.dueLeagues = leaguesDue.length;
      for (const ms of leaguesDue) {
        if (paused() || meta.blocked || !alive) break;
        meta.gameTry = Date.now();
        const r = await run({ kind: 'list', ms });
        noteResult(r);
        if (!r.ok) { meta.fails++; meta.err = `lig oranları alınamadı (${r.status})`; dirty = true; }
        else if (meta.err && /alınamadı/.test(meta.err)) meta.err = null;
      }
      for (const id of noMs.slice(0, 20)) {
        if (paused() || meta.blocked || !alive) break;
        meta.gameTry = Date.now();
        const r = await run({ kind: 'game', id });
        noteResult(r);
        if (!r.ok) { meta.fails++; meta.err = `maç oranı alınamadı (${r.status})`; dirty = true; }
      }
    } finally { busy = false; }
  }
  async function readWant() {
    try { want = ((await chrome.storage.local.get('xbWant')).xbWant || []).map(String); } catch { alive = false; }
    meta.want = want.length;
    meta.wantKnown = want.filter((id) => games[id]).length;
  }
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area === 'local' && ch.xbForce) { forceAt = Number(ch.xbForce.newValue) || 0; meta.forceAt = forceAt; dirty = true; pump(); }
    if (area === 'local' && ch.xbWant) { want = (ch.xbWant.newValue || []).map(String); meta.want = want.length; dirty = true; pump(); }
  });

  // 1xBet sekmeyi engelleyip /block sayfasına yönlendirdiyse: durum yazılır, istek atılmaz.
  const checkBlocked = () => {
    const b = /\/block(\/|$)/.test(location.pathname) || /Erişim reddedildi|Access denied/i.test(document.title + ' ' + (document.body?.innerText || '').slice(0, 300));
    if (b !== !!meta.blocked) { meta.blocked = b; if (b) meta.err = '1xBet erişimi engelledi'; dirty = true; }
    return b;
  };
  setInterval(checkBlocked, 15000);
  (async () => {
    await load();
    if (checkBlocked()) { dirty = true; return; }
    window.postMessage({ __kxRun: { kind: 'hello' } }, location.origin);
    await readWant();
    // Sayfa kendi listesini yüklesin, kalıp öğrenilsin diye biraz beklenir.
    setTimeout(async () => { await refreshList(); pump(); }, 6000);
    setInterval(async () => { dirty = true; await readWant(); if (Date.now() - meta.listAt > LIST_EVERY) await refreshList(); pump(); }, 60 * 1000);
  })();
})();
