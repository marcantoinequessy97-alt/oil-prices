// Collects prices from free sources and writes site/data.json. No packages, keys or accounts needed.
// Each source is independent: if one fails, its previous values are kept with their own date.
import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
const STATIONS = new URL('./site/stations.json', import.meta.url), FILE = new URL('./site/data.json', import.meta.url), TZ = 'America/Toronto';

export const local = (d = new Date(), tz = TZ) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(25000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) { if (i + 1 >= tries) throw new Error(`${new URL(url).hostname}: ${e.message}`); await sleep(2000 * 2 ** i); }
  }
}
const text = async u => (await get(u)).toString('utf8'), round = (v, n = 2) => +v.toFixed(n), pct = (a, b) => b > 0 ? round((a / b - 1) * 100) : null;

// Yahoo Finance chart JSON -> price, changes and daily closes
export function quote(json) {
  const r = json?.chart?.result?.[0], m = r?.meta, p = m?.regularMarketPrice, now = m?.regularMarketTime;
  if (!(p > 0) || !now) throw new Error('no quote');
  const off = m.gmtoffset ?? 0, day = s => new Date((s + off) * 1000).toISOString().slice(0, 10), today = day(now);
  const c = (r.timestamp || []).map((s, i) => [day(s), r.indicators?.quote?.[0]?.close?.[i]]).filter(x => x[1] > 0);
  const before = c.filter(x => x[0] < today), ago = n => { const lim = day(now - n * 86400); const a = before.filter(x => x[0] <= lim).at(-1); return a && Date.parse(lim) - Date.parse(a[0]) < 10 * 864e5 ? a[1] : null; };
  const div = Object.values(r.events?.dividends || {}).filter(x => x.date > now - 365 * 86400).reduce((s, x) => s + x.amount, 0);
  return { p, d: pct(p, before.at(-1)?.[1]), w: pct(p, ago(7)), m: pct(p, ago(30)), y: pct(p, ago(364)), div, t: local(new Date(now * 1000)), closes: [...before, [today, p]] };
}
const yahoo = async (s, tries) => quote(JSON.parse(await get(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?range=1y&interval=1d&events=div`, tries)));
const page = s => 'https://finance.yahoo.com/quote/' + encodeURIComponent(s);
// Refuses absurd jumps from a value less than two weeks old, and quotes older than the one on file
export function ok(old, p, t, max = .4) {
  if (!(p > 0)) return false; if (!old?.p || !old.t) return true;
  if (t.slice(0, 10) < old.t.slice(0, 10)) return false;
  return Date.parse(t.slice(0, 10)) - Date.parse(old.t.slice(0, 10)) > 14 * 864e5 || Math.abs(p / old.p - 1) <= max;
}
export const fred = csv => csv.trim().split('\n').slice(1).map(l => l.split(',')).filter(x => /^\d{4}-/.test(x[0]) && +x[1] > 0).map(x => [x[0], +x[1]]);

// Front futures contract, so that the day's change compares the same contract with itself
export function contract(k, d = local()) {
  let [y, m, day] = d.slice(0, 10).split('-').map(Number), add = k === 'brent' ? (day >= 28 ? 3 : 2) : (day >= 20 ? 2 : 1);
  m += add; if (m > 12) { m -= 12; y++; } return `${k === 'brent' ? 'BZ' : 'CL'}${'FGHJKMNQUVXZ'[m - 1]}${String(y).slice(2)}.NYM`;
}
async function market(D) {
  const S = { brent: 'BZ=F', wti: 'CL=F', gaz: 'NG=F', ess: 'RB=F' }; let n = 0, err;
  for (const [k, s] of Object.entries(S)) try {
    const q = await yahoo(s); if (k === 'brent' || k === 'wti') try { const c = await yahoo(contract(k), 2); console.log(`        ${contract(k)} ${c.p} (${c.d}%), continuous ${q.p}`); if (c.d != null && Math.abs(c.p / q.p - 1) < .1) { const b = q.closes.slice(0, -1); Object.assign(q, { p: c.p, d: c.d, t: c.t, m: q.m == null ? null : round(((1 + q.m / 100) * c.p / q.p - 1) * 100), y: q.y == null ? null : round(((1 + q.y / 100) * c.p / q.p - 1) * 100), closes: [...b, [c.t.slice(0, 10), c.p]] }); } } catch (e) { console.log('        contract unavailable -', e.message); }
    if (!ok(D.oil[k], q.p, q.t)) continue;
    Object.assign(D.oil[k], { p: round(q.p), d: q.d, m: q.m, y: q.y, t: q.t, u: page(s) }); if (k === 'brent' || k === 'wti') D.year[k] = q.closes.map(x => [x[0], round(x[1])]); n++;
  } catch (e) { err = e; }
  for (const [k, id] of [['brent', 'DCOILBRENTEU'], ['wti', 'DCOILWTICO']]) if (D.oil[k].t.slice(0, 10) < local(new Date(Date.now() - 6 * 864e5)).slice(0, 10)) try { // official but a few days late
    const a = fred(await text(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`)), [t, p] = a.at(-1);
    if (ok(D.oil[k], p, t, .6)) { Object.assign(D.oil[k], { p, d: pct(p, a.at(-2)[1]), m: null, y: null, t, u: 'https://fred.stlouisfed.org/series/' + id }); D.year[k] = a.slice(-250); n++; }
  } catch (e) { err ??= e; }
  for (const [s, put] of [['CAD=X', q => Object.assign(D.oil.cad, { p: round(1 / q.p, 4), t: q.t, u: page('CAD=X') })], ['EURCAD=X', q => { D.fx.eur = round(q.p, 4); }], ['GBPCAD=X', q => { D.fx.gbp = round(q.p, 4); }]]) try { put(await yahoo(s)); } catch (e) { err ??= e; }
  if (!n) throw err || new Error('nothing newer');
}
const SYM = { TTE: 'TTE.PA', BP: 'BP.L', 2222: '2222.SR' };
async function stocks(D) {
  let n = 0, miss = 0, err;
  for (const [k, o] of Object.entries(D.co)) {
    const s = SYM[k] || (o.r === 'CA' ? k + '.TO' : k);
    try {
      const q = await yahoo(s, 2); if (!ok(o, q.p, q.t)) continue;
      if (o.mc && o.p) o.mc = round(o.mc * q.p / o.p, 1); // approximation: share count held constant
      Object.assign(o, { p: round(q.p), d: q.d, w: q.w, y: q.y, t: q.t, u: page(s) }); if (o.c !== 'GBX') o.dv = q.div > 0 && q.div / q.p < .15 ? round(q.div / q.p * 100, 1) : null; n++; miss = 0;
    } catch (e) { err = e; if (++miss > 4) break; }
    await sleep(250);
  }
  if (!n) throw err || new Error('nothing newer');
}
const plain = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\bste\b/g, 'sainte').replace(/\bst\b/g, 'saint').replace(/[^a-z]/g, '');
export function stations(j) {
  const reg = {}, city = {}, all = [], list = [], add = (o, k, v) => (o[k] ??= []).push(v);
  for (const f of j.features || []) {
    const q = f.properties || {}, [x, y] = f.geometry?.coordinates || []; if (!(y > 44 && y < 63.5 && x > -80 && x < -56.5) || (q.Status && q.Status !== 'En opération')) continue;
    const e = (q.Prices || []).find(z => z.GasType === 'Régulier'); if (!e || e.IsAvailable === false) continue;
    const v = parseFloat(String(e.Price).replace(/[¢\s]/g, '').replace(',', '.')); if (!(v > 60 && v < 400)) continue;
    const town = String(q.Address || '').split(',').at(-1), brand = /^(aucune?|ind[ée]pendant)$/i.test(String(q.brand || '').trim()) ? '' : String(q.brand || '').trim();
    list.push({ r: plain(q.Region), c: plain(town), n: String(q.Name || '').trim(), b: brand, a: String(q.Address || '').trim(), p: v, y: round(y, 5), x: round(x, 5), z: String(q.PostalCode || '').replace(/\s/g, '').toUpperCase() });
    all.push(v); add(reg, plain(q.Region), v); add(city, plain(String(q.Address || '').split(',').at(-1)), v);
  }
  return { reg, city, all, list };
}
async function gasQC(D) {
  try { await readQC(D); } catch (e) { // keep the station list already online
    const [o, r] = (process.env.GITHUB_REPOSITORY || '').split('/'); if (o) try { await writeFile(STATIONS, JSON.stringify(JSON.parse(await get(`https://${o}.github.io/${r}/stations.json`, 1)))); } catch {}
    throw e;
  }
}
async function readQC(D) {
  let b = await get('https://regieessencequebec.ca/stations.geojson.gz'); if (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b);
  const j = JSON.parse(b), { reg, city, all, list } = stations(j); if (all.length < 500) throw new Error(`only ${all.length} stations`);
  const g = Date.parse(j.metadata?.generated_at), t = local(g ? new Date(g) : new Date()).slice(0, 10), avg = a => round(a.reduce((x, y) => x + y, 0) / a.length, 1), u = 'https://regieessencequebec.ca/', now = { qc: avg(all) };
  const alias = { gaspesieetiles: 'gaspesieilesdelamadeleine' };
  for (const [k, o] of Object.entries(D.pump)) if (o.r === 'QC') { const n = plain(o.n.replace(/ \(.*/, '')), a = (o.g === 'Villes' ? city : reg)[o.g === 'Villes' ? n : alias[n] || n]; if (a?.length) now[k] = avg(a); }
  const old = Object.keys(D.gasDays).filter(x => { const a = (Date.parse(t) - Date.parse(x)) / 864e5; return a >= 6 && a <= 9; }).sort().at(-1);
  for (const [k, p] of Object.entries(now)) { const b7 = D.gasDays[old]?.[k]; Object.assign(D.pump[k], { p, v: b7 ? round(p - b7, 1) : null, h: 'en 7 jours', t, u }); }
  // One small file for the page: every station, linked to its region and city rows, with its position and postal code
  const keyOf = g => Object.fromEntries(Object.entries(D.pump).filter(([, o]) => o.r === 'QC' && o.g === g).map(([k, o]) => { const n = plain(o.n.replace(/ \(.*/, '')); return [alias[n] || n, k]; })), R = keyOf('Régions'), C = keyOf('Villes');
  await writeFile(STATIONS, JSON.stringify({ t: local(g ? new Date(g) : new Date()), s: list.map(x => [R[x.r] || '', C[x.c] || '', x.n, x.b, x.a, x.p, x.y, x.x, x.z]).sort((a, b) => a[5] - b[5]) }));
  console.log(`        ${list.length} stations, ${list.filter(x => !R[x.r]).length} without a region; Mauricie:`, JSON.stringify(list.filter(x => x.r === 'mauricie').sort((a, b) => a.p - b.p).slice(0, 5).map(x => [x.b || x.n, x.a, x.p])));
  D.gasDays[t] = now; for (const x of Object.keys(D.gasDays).sort().slice(0, -12)) delete D.gasDays[x];
}
async function gasUSavg(D) {
  const a = fred(await text('https://fred.stlouisfed.org/graph/fredgraph.csv?id=GASREGW')), [t, p] = a.at(-1), o = D.pump.usa;
  if (t > o.t) Object.assign(o, { p, v: round((p - a.at(-2)[1]) * 100, 1), h: 'en 7 jours', t, u: 'https://fred.stlouisfed.org/series/GASREGW' });
}
const dec = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
export function rss(x, o) {
  const tag = (i, n) => dec(i.match(new RegExp(`<${n}(?: [^>]*)?>([\\s\\S]*?)</${n}>`))?.[1] || '');
  return [...x.matchAll(/<item[\s>][\s\S]*?<\/item>/g)].map(([i]) => ({ t: tag(i, 'title'), u: tag(i, 'link'), at: new Date(tag(i, 'pubDate')), s: tag(i, 'description'), o })).filter(n => n.t && /^https:\/\//.test(n.u) && +n.at && +n.at < Date.now() + 36e5);
}
// No free automatic source allows access, so the WCS discount is typed in wcs-discount.json
async function canadian(D) {
  const j = JSON.parse(await readFile(new URL('./wcs-discount.json', import.meta.url), 'utf8')), p = +j.discount_usd, t = String(j.date);
  if (!(p > 0 && p < 80) || !/^\d{4}-\d\d-\d\d$/.test(t)) throw new Error('check wcs-discount.json');
  if (t !== D.oil.rabais.t.slice(0, 10) || p !== D.oil.rabais.p) Object.assign(D.oil.rabais, { p, t, u: '' });
}
async function news(D) {
  const F = [['https://oilprice.com/rss/main', 'OilPrice']], got = [], err = [];
  for (const [u, o] of F) try { const a = rss(await text(u, 2), o); console.log(`        ${o}: ${a.length} items`); got.push(...a.sort((x, y) => y.at - x.at).slice(0, 6)); } catch (e) { err.push(e); }
  if (got.length) D.news = got.sort((x, y) => y.at - x.at).map(n => ({ t: n.t.slice(0, 200), s: '', o: n.o, u: n.u, d: local(n.at).slice(0, 10) })); if (err.length) throw err[0];
}
export function wcs(D) { // WCS at Hardisty = WTI minus the last reported discount
  const { wti, rabais } = D.oil, p = round(wti.p - rabais.p), t = wti.t.slice(0, 10), prev = D.wcsDays.filter(x => x[0] < t).at(-1);
  if (!(p > 0)) return; Object.assign(D.oil.wcs, { p, d: prev && Date.parse(t) - Date.parse(prev[0]) < 5 * 864e5 ? pct(p, prev[1]) : null, m: null, y: null, t: wti.t, u: rabais.u });
  D.wcsDays = [...D.wcsDays.filter(x => x[0] !== t), [t, p]].sort((a, b) => a[0] < b[0] ? -1 : 1).slice(-260);
}
export async function main() {
  const D = JSON.parse(await readFile(FILE, 'utf8')), jobs = { 'Oil and currencies': market, Stocks: stocks, 'Quebec gas': gasQC, 'US gas average': gasUSavg, 'WCS discount': canadian, News: news }; let good = 0; D.failed = [];
  for (const [n, f] of Object.entries(jobs)) try { await f(D); good++; console.log('OK     ', n); } catch (e) { D.failed.push(n); console.log('FAILED ', n, '-', e.message); }
  wcs(D); if (good) D.at = local(); await writeFile(FILE, JSON.stringify(D)); if (!good) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
