/* Luisart · robot de veille (actualités de l'art et appels à candidatures)
   Tourne chaque jour sur GitHub Actions, sans Claude ni serveur.
   Lit des flux RSS fiables, trie, classe, détecte les dates limites,
   et écrit data/news-auto.json que l'application affiche. */
import fs from 'node:fs/promises';

const OUT = 'data/news-auto.json';
const NOW = Date.now();
const DAY = 86400000;
const MAX_ITEMS = 80;          // nombre d'actualités gardées
const CALL_FRESH_DAYS = 10;    // un appel sans date limite trouvée n'est gardé que s'il a moins de 10 jours
const MAX_AGE_DAYS = 40;       // âge max d'un article sans date limite
const TIMEOUT = 15000;

const gn = (q, lang = 'fr', gl = 'CI') =>
  `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=${lang}&gl=${gl}&ceid=${gl}:${lang}`;

/* Sources : flux spécialisés + recherches ciblées (Côte d'Ivoire, Afrique, appels) */
const SOURCES = [
  // Appels à candidatures, résidences, prix
  { url: gn('"appel à candidatures" artistes Afrique'), src: 'Google Actualités', hint: 'call' },
  { url: gn('"appel à candidatures" résidence artistique'), src: 'Google Actualités', hint: 'call' },
  { url: gn('"open call" African artists', 'en', 'NG'), src: 'Google News', hint: 'call' },
  { url: gn('artist residency "open call" 2027', 'en', 'US'), src: 'Google News', hint: 'call' },
  { url: gn('prix art contemporain Afrique candidature'), src: 'Google Actualités', hint: 'call' },
  // Sites qui publient les appels eux-mêmes (avec date limite)
  { url: 'https://on-the-move.org/feed', src: 'On the Move', hint: 'call', dedic: 1 },
  { url: 'https://www.opportunitiesforafricans.com/feed/', src: 'Opportunities for Africans', hint: 'call', dedic: 1 },
  { url: 'https://opportunitydesk.org/feed/', src: 'Opportunity Desk', hint: 'call', dedic: 1 },
  { url: gn('"appel à candidatures" artistes "date limite"'), src: 'Google Actualités', hint: 'call' },
  { url: gn('"call for artists" deadline Africa', 'en', 'GH'), src: 'Google News', hint: 'call' },
  // Côte d'Ivoire
  { url: gn('exposition Abidjan'), src: 'Google Actualités', hint: 'local' },
  { url: gn('vernissage Abidjan'), src: 'Google Actualités', hint: 'local' },
  { url: gn('artiste ivoirien peinture'), src: 'Google Actualités', hint: 'local' },
  { url: gn('art contemporain "Côte d\'Ivoire"'), src: 'Google Actualités', hint: 'local' },
  // Afrique et monde
  { url: gn('art contemporain africain'), src: 'Google Actualités' },
  { url: gn('biennale Dak\'Art OR "biennale de Dakar" OR "Biennale de Lubumbashi"'), src: 'Google Actualités', hint: 'major' },
  { url: gn('"contemporary African art"', 'en', 'GB'), src: 'Google News' },
  { url: 'https://contemporaryand.com/feed/', src: 'Contemporary And' },
  { url: 'https://www.artnews.com/feed/', src: 'ARTnews', hint: 'world' },
  { url: 'https://hyperallergic.com/feed/', src: 'Hyperallergic', hint: 'world' },
  { url: 'https://www.beauxarts.com/feed/', src: 'Beaux Arts Magazine', hint: 'world' },
  { url: 'https://www.connaissancedesarts.com/feed/', src: 'Connaissance des Arts', hint: 'world' },
];

/* ---------------- lecture XML (RSS 2.0 et Atom), sans dépendance ---------------- */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', laquo: '«', raquo: '»', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê', hellip: '…', ndash: '–', mdash: '—' };
const decode = s => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
const strip = s => decode(decode(s)).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const tag = (x, n) => { const m = x.match(new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${n}>`, 'i')); return m ? m[1] : ''; };
const attr = (x, n, a) => { const m = x.match(new RegExp(`<${n}\\b[^>]*\\b${a}=["']([^"']+)["']`, 'i')); return m ? decode(m[1]) : ''; };

function parseFeed(xml) {
  const items = [];
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks) {
    let link = strip(tag(b, 'link')) || attr(b, 'link', 'href');
    const title = strip(tag(b, 'title'));
    const desc = strip(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content:encoded') || tag(b, 'content'));
    const date = Date.parse(strip(tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date'))) || 0;
    const img = attr(b, 'media:content', 'url') || attr(b, 'media:thumbnail', 'url') || attr(b, 'enclosure', 'url') || ((tag(b, 'content:encoded') || tag(b, 'description')).match(/<img[^>]+src=["']([^"']+)/i) || [])[1] || '';
    const source = strip(tag(b, 'source'));
    if (title && link) items.push({ title, link: link.trim(), desc, date, img: decode(img), source });
  }
  return items;
}

async function get(url) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'user-agent': 'Mozilla/5.0 (LuisartVeille; +https://amourdvine-alt.github.io/luisart/)', accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(t); }
}

/* ---------------- ArtRabbit : page de liste des appels (pas de flux RSS) ---------------- */
function parseArtRabbit(html) {
  const out = []; const re = /<span class="l_blue">\s*Deadline\s*([^<]+)<\/span>/gi; let m;
  while ((m = re.exec(html))) {
    const before = html.slice(Math.max(0, m.index - 9000), m.index), after = html.slice(m.index, m.index + 3000);
    const hs = [...before.matchAll(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi)]; if (!hs.length) continue;
    const h = hs[hs.length - 1], title = strip(h[1]); const body = before.slice(before.lastIndexOf(h[0]) + h[0].length);
    const apply = (after.match(/<a\s+href=["']?([^"' >]+)["']?[^>]*class="b_submit/i) || [])[1] || 'https://www.artrabbit.com/artist-opportunities';
    const org = strip((after.match(/Organiser:\s*([^<]+)/i) || [])[1] || ''), loc = strip((after.match(/Locations?:\s*([^<]+)/i) || [])[1] || '');
    if (!title || title.length < 6) continue;
    const ah = apply.trim(); out.push({ title, link: /^https?:\/\//i.test(ah) ? ah : /^[\w-]+(\.[\w-]+)+(\/|$)/.test(ah) ? 'https://' + ah : 'https://www.artrabbit.com' + (ah.startsWith('/') ? '' : '/') + ah, desc: strip(body).slice(0, 700) + ` Deadline ${strip(m[1])}.` + (org ? ` Organisateur : ${org}.` : '') + (loc ? ` Lieu : ${loc}.` : ''), date: NOW, img: '', source: 'ArtRabbit' });
  }
  return out;
}
const HTML_SOURCES = [{ url: 'https://www.artrabbit.com/artist-opportunities', src: 'ArtRabbit', hint: 'call', dedic: 1, parse: parseArtRabbit }];

/* ---------------- intelligence : classement, dates limites, pertinence ---------------- */
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const RX = new Map();
const has = (t, words) => { let r = RX.get(words); if (!r) { r = new RegExp('(^|[^a-z0-9])(' + words.map(w => w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'i'); RX.set(words, r); } return r.test(t); };
const W = {
  call: ['appel a candidature', 'appels a candidature', 'appel a projet', 'appel a participation', 'open call', 'call for', 'candidatez', 'candidatures ouvertes', 'inscriptions ouvertes', 'apply now', 'apply by', 'applications open', 'deadline', 'date limite', 'opportunities for artists', 'opportunites pour artistes'],
  call2: ['residence', 'residency', 'bourse', 'grant', 'fellowship', 'prix', 'prize', 'award', 'concours', 'competition'],
  callApply: ['candidat', 'apply', 'application', 'submit', 'soumettre', 'inscri', 'postuler', 'eligib'],
  notCall: ['laureat', 'laureate', 'winner', 'wins ', 'won ', 'awarded', 'remporte', 'sacre', 'decerne', 'announces new', 'devoile les', 'prized', 'hard truths', 'should a ', 'how to ', 'programs to apply', 'graduate programs', 'mfa, ma', 'phd programs', 'freelance', 'coordinator', 'research associate', 'short courses', 'survey', 'vacancy', 'job offer', 'offre d\'emploi', 'startup', 'start-up', 'opportunities: open calls', 'opportunities for artists in'],
  perf: ['theatre', 'theater', 'dance', 'danse', 'performances', 'performing arts', 'arts de la scene', 'music', 'musique', 'playwright', 'circus', 'cirque', 'opera'],
  visual: ['visual art', 'visual artist', 'arts visuels', 'arts plastiques', 'plasticien', 'painting', 'painter', 'peint', 'photograph', 'sculpt', 'drawing', 'dessin', 'illustrat', 'printmak', 'textile', 'ceramic', 'mixed media', 'installation'],
  // appels réservés à d'autres pays : inutiles pour les artistes de Luisart
  closed: ['u.s. citizens', 'us citizens', 'american citizens', 'us-based', 'u.s.-based', 'us residents', 'u.s. residents', 'residents of the united states', 'based in the united states', 'uk-based', 'uk residents', 'based in the uk', 'resident in the uk', 'canadian citizens', 'canadian artists', 'residents of canada', 'australian artists', 'australian citizens', 'new zealand artists', 'eu citizens', 'citizens of the eu', 'new york-based', 'nyc-based', 'chicago-based', 'los angeles-based', 'michigan', 'local artists', 'artistes locaux', 'resident anywhere in the uk', 'living and working in the united states', 'living in the uk', 'strong connection to', 'arts council england', 'teenagers', 'aged 13', 'under 18', 'st helens', 'must be a resident', 'residents of the city', 'reserve aux habitants', 'national park'],
  open: ['international', 'all nationalities', 'toutes nationalites', 'worldwide', 'open to artists from', 'africa', 'afrique', 'african', 'africain', 'cote d\'ivoire', 'ivory coast', 'west africa', 'francophone', 'global south', 'any country', 'emerging artists from'],
  ci: ['abidjan', 'cote d\'ivoire', 'cote divoire', 'ivoirien', 'ivoirienne', 'ivory coast', 'bingerville', 'grand-bassam', 'yamoussoukro', 'bouake', 'insaac'],
  africa: ['afrique', 'africa', 'african', 'africain', 'dakar', 'lagos', 'accra', 'bamako', 'ouagadougou', 'kinshasa', 'lubumbashi', 'nairobi', 'johannesburg', 'cotonou', 'lome', 'douala', 'yaounde', 'marrakech', 'diaspora', 'senegal', 'nigeria', 'ghana', 'benin', 'cameroun', 'mali', 'burkina'],
  art: ['art ', 'arts', 'art,', 'art.', 'artiste', 'artistic', 'artistique', 'artist', 'peint', 'paint', 'exposition', 'exhibition', 'galerie', 'gallery', 'musee', 'museum', 'sculpt', 'photograph', 'biennale', 'biennial', 'vernissage', 'curat', 'commissaire', 'oeuvre', 'artwork', 'collection'],
  local: ['vernissage', 'exposition ', 'galerie', 'exhibition', 'photo', 'peint', 'sculpt', 'atelier'],
  major: ['biennale', 'biennial', 'documenta', 'retrospective', 'museum', 'musee', 'louvre', 'tate', 'moma', 'pompidou', 'zeitz', 'mocaa', 'art basel', 'frieze', '1-54'],
  event: ['festival', 'foire', 'art fair', 'salon', 'rencontre', 'conference', 'atelier', 'workshop', 'masterclass', 'forum'],
  junk: ['concert', 'gospel', 'music conference', 'agroalimentaire', 'salon de l\'auto', 'football', 'match', 'election', 'crypto', 'horoscope', 'recette', 'martial art', 'state of the art', 'art of the deal', 'mma', 'politique', 'tribunal', 'accident'],
};

const MONTHS = { janvier: 0, fevrier: 1, mars: 2, avril: 3, mai: 4, juin: 5, juillet: 6, aout: 7, septembre: 8, octobre: 9, novembre: 10, decembre: 11,
  january: 0, february: 1, march: 2, april: 3, may: 4, june: 5, july: 6, august: 7, september: 8, october: 9, november: 10, december: 11,
  jan: 0, feb: 1, mar: 2, apr: 3, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const MN = '(' + Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|') + ')\\.?';
function findDates(t) {
  const out = [];
  let m;
  const r1 = new RegExp(`(\\d{1,2})(?:er|st|nd|rd|th)?\\s+${MN}\\s*,?\\s*(20\\d\\d)?`, 'g');
  while ((m = r1.exec(t))) out.push({ i: m.index, d: mk(+m[3] || 0, MONTHS[m[2]], +m[1]) });
  const r2 = new RegExp(`${MN}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*(20\\d\\d)?`, 'g');
  while ((m = r2.exec(t))) out.push({ i: m.index, d: mk(+m[3] || 0, MONTHS[m[1]], +m[2]) });
  const r3 = /(\d{1,2})[\/.](\d{1,2})[\/.](20\d\d)/g;
  while ((m = r3.exec(t))) out.push({ i: m.index, d: mk(+m[3], +m[2] - 1, +m[1]) });
  return out.filter(x => x.d);
}
function mk(y, mo, d) {
  if (mo == null || d < 1 || d > 31) return 0;
  const now = new Date(NOW);
  if (!y) { y = now.getUTCFullYear(); if (Date.UTC(y, mo, d) < NOW - 60 * DAY) y++; }
  const v = Date.UTC(y, mo, d, 23, 59);
  return (v > NOW - 400 * DAY && v < NOW + 800 * DAY) ? v : 0;
}
function deadline(t) {
  const ds = findDates(t); if (!ds.length) return 0;
  const k = /(date limite|deadline|cloture|clôture|avant le|jusqu'?au|until|apply by|apply before|submit by|closing date|applications close|due|closes?|limite de depot|au plus tard)/g;
  let m, best = 0;
  while ((m = k.exec(t))) { const near = ds.filter(x => x.i > m.index && x.i - m.index < 60).sort((a, b) => a.i - b.i)[0]; if (near) { best = near.d; break; } }
  return best;
}
function period(t) {
  const ds = findDates(t).map(x => x.d).filter(d => d > NOW - 30 * DAY).sort((a, b) => a - b);
  if (!ds.length) return {};
  const r = /(du|from)\s/.test(t) && ds.length > 1 ? { start: ds[0], end: ds[ds.length - 1] } : { start: ds[0] };
  return r;
}
const iso = v => v ? new Date(v).toISOString().slice(0, 10) : '';
const fr = v => { const d = new Date(v); return d.getUTCDate() + ' ' + ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'][d.getUTCMonth()] + ' ' + d.getUTCFullYear(); };

function classify(it, hint, dedic) {
  const t = norm(it.title + ' ' + it.desc);
  const tt = norm(it.title);
  if (has(tt, W.junk) || has(tt, ['parc des expositions', 'music', 'musique', 'chanteur', 'chanteuse'])) return null;
  if (has(t, W.junk) && !has(t, W.art.slice(1))) return null;
  if (!has(t, W.art)) return null;
  const ci = has(t, W.ci), af = ci || has(t, W.africa);
  const call = !has(t, W.notCall) && (has(t, W.call) || (has(t, W.call2) && has(t, W.callApply)) || (dedic && (has(t, W.call2) || has(t, W.callApply))));
  let cat;
  if (call) cat = 'Appels à candidatures';
  else if (ci && has(t, W.local)) cat = 'Vernissages locaux';
  else if (has(t, W.major)) cat = 'Expositions majeures';
  else if (has(t, W.event)) cat = 'Événements';
  else if (af) cat = 'Nouveautés';
  else cat = 'Art mondial';
  let score = 0;
  if (ci) score += 6; if (af) score += 3; if (cat === 'Appels à candidatures') score += 4;
  if (hint === 'local' && ci) score += 2;
  const age = it.date ? (NOW - it.date) / DAY : 20;
  score += Math.max(0, 5 - age / 4);
  if (it.img) score += 0.5;
  return { cat, score, ci, af, t };
}

const KEYW = t => new Set(norm(t).replace(/[^a-z0-9 ]/g, ' ').split(' ').filter(w => w.length > 3));
const similar = (a, b) => { const A = KEYW(a), B = KEYW(b); if (!A.size || !B.size) return false; let n = 0; A.forEach(w => B.has(w) && n++); return n / Math.min(A.size, B.size) >= 0.7; };
const hash = s => { let h = 5381; for (const c of s) h = ((h << 5) + h + c.charCodeAt(0)) >>> 0; return h.toString(36); };

function cleanTitle(it) {
  let t = it.title.replace(/^\s*\[(news|projects|actualites?)\]\s*/i, ''), src = it.source;
  const m = t.match(/^(.*)\s[-–|]\s([^-–|]{2,60})$/);   // « Titre - Journal » (Google Actualités)
  if (m && (!src || norm(m[2]).includes(norm(src).slice(0, 6)) || it.link.includes('news.google'))) { t = m[1]; src = src || m[2]; }
  return { title: t.trim(), source: src };
}
const cut = (s, n) => s.length <= n ? s : s.slice(0, s.lastIndexOf(' ', n)).replace(/[,;:]$/, '') + '…';


/* ---------------- images : pour les annonces sans photo, on lit l'article d'origine ---------------- */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
async function fetchT(url, opt = {}, ms = 12000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { redirect: 'follow', signal: ctl.signal, ...opt, headers: { 'user-agent': UA, 'accept-language': 'fr,en;q=0.8', ...(opt.headers || {}) } });
    if (!r.ok) throw new Error('HTTP ' + r.status); return { text: await r.text(), url: r.url }; }
  finally { clearTimeout(t); }
}
/* Les liens Google Actualités sont des redirections : on retrouve l'adresse réelle de l'article */
async function gnReal(link) {
  const m = link.match(/news\.google\.com\/(?:rss\/)?articles\/([^?/]+)/); if (!m) return link;
  const id = m[1];
  const { text } = await fetchT(`https://news.google.com/rss/articles/${id}`);
  const sg = (text.match(/data-n-a-sg="([^"]+)"/) || [])[1], ts = (text.match(/data-n-a-ts="([^"]+)"/) || [])[1];
  if (!sg || !ts) throw new Error('signature Google absente');
  const req = [[['Fbv4je', JSON.stringify(['garturlreq', [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, +ts, sg]), null, 'generic']]];
  const r = await fetchT('https://news.google.com/_/DotsSplashUi/data/batchexecute', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body: 'f.req=' + encodeURIComponent(JSON.stringify(req)) });
  const part = r.text.split('\n\n')[1]; const arr = JSON.parse(part);
  const real = JSON.parse(arr[0][2])[1];
  if (!/^https?:\/\//.test(real)) throw new Error('adresse non décodée');
  return real;
}
const metaImg = (html, base) => {
  const pick = n => { const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${n}["'][^>]*content=["']([^"']+)`, 'i'), re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${n}["']`, 'i');
    const x = html.match(re1) || html.match(re2); return x ? decode(x[1]).trim() : ''; };
  let u = pick('og:image:secure_url') || pick('og:image') || pick('twitter:image') || pick('twitter:image:src');
  if (!u) { const l = html.match(/<link[^>]+rel=["']image_src["'][^>]*href=["']([^"']+)/i); u = l ? decode(l[1]) : ''; }
  if (!u) return '';
  try { u = new URL(u, base).href; } catch { return ''; }
  if (u.startsWith('http://')) u = 'https://' + u.slice(7);
  if (!/^https:\/\//.test(u) || /logo|favicon|placeholder|default[-_]?(og|share)|blank\.(png|gif)/i.test(u)) return '';
  return u;
};
async function enrichImages(items, previous) {
  const old = new Map(previous.filter(p => p.img).map(p => [p.id, p]));
  const todo = items.filter(it => !it.img);
  let ok = 0, reused = 0, fail = 0;
  for (const it of todo) { const p = old.get(it.id); if (p) { it.img = p.img; if (p.link && !p.link.includes('news.google')) it.link = p.link; reused++; } }
  const queue = todo.filter(it => !it.img); const N = 4; let micro = 0, mlq = Promise.resolve();
  await Promise.all(Array.from({ length: N }, async () => {
    while (queue.length) { const it = queue.shift();
      let real = it.link, img = '', why = '';
      try { real = await gnReal(it.link); if (real !== it.link) it.link = real; } catch (e) { why = 'lien Google ' + String(e.message || e).slice(0, 40); }
      if (!why) try {
        const page = await fetchT(real, { headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'upgrade-insecure-requests': '1' } });
        img = metaImg(page.text.slice(0, 600000), page.url || real); if (!img) why = 'pas d’image dans la page';
      } catch (e) { why = 'site ' + String(e.message || e).slice(0, 40); }
      if (!img && micro < 40) { micro++;   // second essai : service Microlink (gratuit, ~50 liens par jour)
        await (mlq = mlq.then(() => new Promise(r => setTimeout(r, 2500))));   // un appel à la fois, espacés
        try { const r = await fetchT('https://api.microlink.io/?url=' + encodeURIComponent(real), { headers: { accept: 'application/json' } }, 20000);
          const j = JSON.parse(r.text); const u = j && j.data && ((j.data.image && j.data.image.url) || (j.data.logo && 0));
          if (u && /^https:\/\//.test(u) && !/logo|favicon/i.test(u)) { img = u; why = ''; if (j.data.url && /^https?:/.test(j.data.url) && it.link.includes('news.google')) it.link = j.data.url; }
        } catch (e) { why += ' · microlink ' + String(e.message || e).slice(0, 30); } }
      if (img) { it.img = img; ok++; } else { fail++; console.warn('  image ✗', it.src, why); }
    }
  }));
  console.log(`Images : ${ok} trouvées, ${reused} reprises, ${fail} sans image`);
}

/* ---------------- lien direct pour postuler : on cherche le bouton ou le formulaire sur la page ---------------- */
const FORM_HOSTS = /(submittable\.com|callforentry\.org|forms\.gle|docs\.google\.com\/forms|typeform\.com|jotform\.|airtable\.com\/(shr|app)|zealous\.co|smapply\.|fluxx\.io|artcall\.org|entrythingy\.com|formstack\.com|wufoo\.com|cognitoforms\.com|tally\.so|hsforms\.|forms\.office\.com|forms\.microsoft\.com|surveymonkey\.|surveycake\.com|filmfreeway\.com|entry-forms|survey\.alchemer|fillout\.com|paperform\.co|kizeoforms|framaforms|culture\.gouv\.fr\/.*demarche|demarches-simplifiees\.fr|opencall\.|apply\.)/i;
const APPLY_TXT = /(apply now|apply here|apply online|apply today|submit (your )?(application|proposal|work|entry)|application form|start (your )?application|^\s*apply\s*$|^\s*submit\s*$|enter now|^\s*register\s*$|postuler|candidater|je candidate|deposer (ma|votre|une) candidature|formulaire|dossier de candidature|s'?inscrire|inscription en ligne|telecharger le dossier)/;
const APPLY_URL = /\/(apply|application|applications|candidature|candidatures|postuler|submit|submission|submissions|inscription|register|entry|entries|form|formulaire)(\/|\?|#|$|-|\.)/i;
const BAD_URL = /(facebook\.com\/sharer|twitter\.com\/intent|x\.com\/intent|linkedin\.com\/share|whatsapp|t\.me\/share|pinterest\.com\/pin|\/tag\/|\/category\/|\/author\/|\/feed|wp-login|\/login|\/signin|newsletter|subscribe|mailchimp|\/cart|\/donate|privacy|cookie|\/terms|javascript:|\/help\/|\/support\/|\/faq|zoom\.us|teams\.microsoft|meet\.google|webinar|calendar)/i;
// liens candidats, du plus probable au moins probable
function applyLinks(html, base) {
  const out = []; const host = (() => { try { return new URL(base).host; } catch { return ''; } })();
  const re = /<a\b([^>]*?)href\s*=\s*["']?([^"' >]+)["']?([^>]*)>([\s\S]*?)<\/a>/gi; let m;
  while ((m = re.exec(html))) {
    let href = m[2].replace(/&amp;/g, '&').trim(); const attrs = m[1] + ' ' + m[3]; const txt = norm(strip(m[4] + ' ' + ((attrs.match(/(?:title|aria-label)\s*=\s*["']([^"']+)/i) || [])[1] || ''))).trim().slice(0, 120);
    if (!href || href.startsWith('#') && !/apply|candidat|postul|form|inscri/i.test(href)) continue;
    let u; try { u = new URL(href, base); } catch { continue; }
    if (/accounts\.google\.com/.test(u.host) && u.searchParams.get('continue')) { try { u = new URL(u.searchParams.get('continue')); } catch { continue; } }
    if (!/^https?:$|^mailto:$/.test(u.protocol)) continue;
    const full = u.href.trim(); if (BAD_URL.test(full)) continue;
    let sc = 0;
    if (FORM_HOSTS.test(full)) sc += 6;
    if (APPLY_TXT.test(txt)) sc += 5;
    if (APPLY_URL.test(u.pathname + u.search + u.hash)) sc += 3;
    if (/class\s*=\s*["'][^"']*(btn|button|cta|wp-block-button|apply)/i.test(attrs)) sc += 1;
    if (u.protocol === 'mailto:') sc = APPLY_TXT.test(txt) || /candidat|apply|submission|open ?call|entr/i.test(full) ? 4 : 0;
    if (u.host === host && !APPLY_TXT.test(txt) && !FORM_HOSTS.test(full)) sc -= 2;
    if (/read more|lire la suite|en savoir plus|learn more|share|partager|comment|faq|webinar|info session/.test(txt)) sc -= 4;
    if (sc >= 3 && !out.some(o => o.url === full)) out.push({ url: full, sc, txt });
  }
  return out.sort((a, b) => b.sc - a.sc);
}
// La page contient-elle vraiment un formulaire de candidature à remplir ?
function formIn(html, base) {
  // formulaire intégré (Typeform, JotForm, Google Forms… dans un cadre) : on donne directement son adresse
  const ifr = [...html.matchAll(/<iframe\b[^>]*src\s*=\s*["']([^"']+)["']/gi)].map(x => x[1]).find(x => FORM_HOSTS.test(x) && !BAD_URL.test(x));
  if (ifr) { try { return new URL(ifr.replace(/&amp;/g, '&'), base).href; } catch {} }
  for (const f of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)) {
    const at = f[1], b = f[2];
    if (/search|newsletter|subscribe|login|signin|mc-embedded|comment|mailchimp|klaviyo/i.test(at) || /type\s*=\s*["']?password|newsletter|subscribe|mailing list|abonn|sign up for|inscrivez-vous a notre/i.test(b)) continue;
    const fields = (b.match(/<(input|textarea|select)\b/gi) || []).length - (b.match(/type\s*=\s*["']?(hidden|submit|button|search|checkbox|radio)/gi) || []).length;
    const file = /type\s*=\s*["']?file/i.test(b), app = /(portfolio|statement|biograph|\bcv\b|resume|curriculum|artwork|project|proposal|first.?name|last.?name|nom|prenom|telephone|phone)/i.test(b);
    if (file || (fields >= 5 && app) || fields >= 8) { const id = (at.match(/\bid\s*=\s*["']([^"']+)/i) || [])[1]; try { const u = new URL(base); if (id) u.hash = id; return u.href; } catch { return base; } }
  }
  return '';
}
// Cherche le formulaire en suivant au plus 2 niveaux de liens, et ne retient que ce qui est vérifié
// Lien qui ouvre la page directement sur la partie « comment postuler », surlignée (fragment de texte : Chrome, Safari, Edge)
const ENT2 = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', ecirc: 'ê' };
const dec2 = t => t.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&([a-z]+);/gi, (m, n) => ENT2[n.toLowerCase()] ?? m);
const vis = h => dec2(h.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
const HEAD_RE = /^(how to (apply|submit|enter|participate)|to apply|apply|apply now|application(s| process| procedure| guidelines| requirements| details| information| instructions)?|submission(s| guidelines| process| requirements)?|how to make an application|eligibility (and|&) (application|how to apply)|comment (postuler|candidater|participer|s.inscrire)|candidature(s)?|modalit[ée]s (de candidature|de participation|d.inscription)|dossier de candidature|pour postuler|pour candidater|inscription(s)?|conditions de participation)\b/i;
const SENT_RE = /\b(to apply,|to apply (please|you|for)|applications? (should|must|can|are to) be|apply (online |here )?(by|before|via|through|using)|submit (your|an|the) (application|proposal|portfolio)|please send|send (your|an) (application|email)|les candidatures (doivent|sont)|pour (postuler|candidater)|envoyer (votre|le) dossier|dossier (doit|est) .{0,20}(envoy|adress))/i;
function sectionLink(html, base) {
  const id = html.match(/\bid\s*=\s*["']((?:how-to-)?(?:apply|application|candidature|postuler|comment-postuler|submission|submit)[\w-]*)["']/i);
  if (id) { try { const u = new URL(base); u.hash = id[1]; return u.href; } catch {} }
  const all = vis(html).toLowerCase(); const count = t => all.split(t.toLowerCase()).length - 1;
  const frag = t => { try { const u = new URL(base); u.hash = ''; return u.href + '#:~:text=' + encodeURIComponent(t).replace(/-/g, '%2D').replace(/,/g, '%2C').replace(/&/g, '%26'); } catch { return ''; } };
  const body = html.replace(/<(nav|header|footer|aside|form)\b[\s\S]*?<\/\1>/gi, ' ');
  // 1. un intertitre « How to apply », « Comment postuler »…
  for (const m of body.matchAll(/<(h[1-6]|strong|b|dt|summary|th)\b[^>]*>([\s\S]{2,160}?)<\/\1>/gi)) {
    const t = vis(m[2]).trim().replace(/[:\s]+$/, ''); if (t.length < 3 || t.length > 70 || !HEAD_RE.test(t) || /deadline|date limite|close|closed|clôtur|fees?$|frais/i.test(t)) continue;
    if (count(t) === 1 || (t.split(' ').length >= 2 && count(t) <= 2 && all.indexOf(t.toLowerCase()) > all.length * 0.15)) return frag(t);
  }
  // 2. sinon la phrase qui explique comment postuler
  const txt = vis(body); const m = txt.match(new RegExp('[^.!?]{0,80}' + SENT_RE.source + '[^.!?]{0,120}', 'i'));
  if (m) { const words = m[0].trim().split(' ').filter(Boolean); for (let n = 5; n <= 9; n++) { const t = words.slice(0, n).join(' ').replace(/[,;:]+$/, ''); if (t.length >= 15 && count(t) === 1) return frag(t); } }
  return '';
}

async function resolveApply(it, html, pageUrl) {
  let fetches = 0; const seen = new Set();
  const get = async u => { if (fetches >= 6 || seen.has(u)) return null; seen.add(u); fetches++; try { const p = await fetchT(u, { headers: { accept: 'text/html' } }, 12000); return { html: p.text.slice(0, 3000000), url: p.url || u }; } catch { return null; } };
  const tOf = h => strip((h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  const judge = async (u, depth) => {
    if (u.startsWith('mailto:')) return { kind: 'mail', url: u };
    if (/\.(pdf|docx?)($|\?)/i.test(u)) return { kind: 'pdf', url: u };
    let p = await get(u);
    if (!p && FORM_HOSTS.test(u)) { try { const r = await fetchT(u, { headers: { accept: 'text/html' } }, 12000); p = { html: r.text.slice(0, 3000000), url: r.url || u }; } catch {} }
    const CLOSED = /(no longer accepting|not accepting|form is (now )?closed|currently unavailable|this form is closed|closed for submissions|n.accepte plus de reponses|formulaire est ferme)/i;
    if (p && CLOSED.test(p.html)) return null;
    if (FORM_HOSTS.test(u)) { if (p && /(no longer accepting|not accepting (new )?(responses|submissions)|form is (now )?closed|currently unavailable|this form is closed|n.accepte plus de reponses|formulaire est ferme)/.test(norm(strip(p.html.slice(0, 200000))))) return null; return { kind: 'form', url: u, ft: p ? tOf(p.html) : '' }; }
    if (!p) return FORM_HOSTS.test(u) ? { kind: 'form', url: u, ft: '' } : null;
    const f = formIn(p.html, p.url); if (f) { if (FORM_HOSTS.test(f) && f !== u) return judge(f, 0); return { kind: 'form', url: f, ft: tOf(p.html) }; }
    if (depth > 0) for (const c of applyLinks(p.html, p.url).slice(0, 3)) { const r = await judge(c.url, depth - 1); if (r && r.kind !== 'section') return r; }
    const sl = sectionLink(p.html, p.url); if (sl) return { kind: 'section', url: sl };
    const sec = null;
    if (sec) { try { const x = new URL(p.url); x.hash = sec[1]; return { kind: 'section', url: x.href }; } catch {} }
    return null;
  };
  let best = null;
  if (FORM_HOSTS.test(it.link || '') && !BAD_URL.test(it.link)) { const r = await judge(it.link.trim(), 0); if (r) best = r; }
  const own = formIn(html, pageUrl); if (own) best = FORM_HOSTS.test(own) ? await judge(own, 0) : { kind: 'form', url: own, ft: tOf(html) };
  if (!best) for (const c of applyLinks(html, pageUrl).slice(0, 3)) { const r = await judge(c.url, 1); if (r && (!best || best.kind === 'section')) best = r; if (best && best.kind !== 'section') break; }
  // site relais (On the Move…) : on va sur le site de l'organisateur
  if (!best || best.kind === 'section') {
    const host = (() => { try { return new URL(pageUrl).host.replace(/^www\./, ''); } catch { return ''; } })();
    const re = /<a\b[^>]*href\s*=\s*["']?(https?:\/\/[^"' >]+)["']?[^>]*>([\s\S]*?)<\/a>/gi; let m;
    while ((m = re.exec(html))) { let u; try { u = new URL(m[1].replace(/&amp;/g, '&')); } catch { continue; } if (u.host.replace(/^www\./, '') === host || BAD_URL.test(u.href) || /(facebook|instagram|twitter|x\.com|linkedin|youtube|tiktok|whatsapp|t\.me|pinterest|google|feedburner|wordpress|gravatar)/i.test(u.host)) continue;
      const t = norm(strip(m[2])); if (/(more info|more information|plus d'?info|official|site officiel|details|apply|postuler|candidat|call|appel|website|site web|guidelines|open call|read more about|en savoir plus sur|full details)/.test(t)) { const r = await judge(u.href, 1); if (r && (!best || r.kind !== 'section')) { best = r; break; } } }
  }
  if (!best && /artrabbit/i.test(it.src || '') && it.link) { const r = await judge(it.link, 1); if (r) best = r; }
  if (!best || best.kind === 'section') { const sl = sectionLink(html, pageUrl); if (sl && !best) best = { kind: 'section', url: sl }; }
  if (best && best.kind === 'form' && best.ft) {
    // le formulaire doit parler de CET appel : au moins un mot en commun avec le titre de l'appel
    const A = KEYW(it.title), F = KEYW(best.ft); let n = 0; F.forEach(w => A.has(w) && n++);
    const generic = /^(form|formulaire|application|candidature|submission manager|interface form|loading|apply|typeform|jotform|google forms?)\b/i.test(best.ft.trim()) || F.size <= 2;
    if (!n && !generic) best = null;
    else it._ft = best.ft;
  }
  if (best) { it.apply = best.url.trim(); it.applyKind = best.kind; }
}

/* ---------------- appels : on lit la vraie page pour trouver la date limite et les conditions ---------------- */
async function verifyCalls(list) {
  const calls = list.filter(x => x.cat === 'Appels à candidatures');
  const q = calls.slice(); let opened = 0, past = 0, closed = 0, nodl = 0, kept = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (q.length) { const it = q.shift(); let txt = it._t || '';
      it.link = String(it.link || '').trim();
      try { let real = it.link; try { real = await gnReal(it.link); if (real !== it.link) it.link = real; } catch {}
        const page = await fetchT(real, { headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } }, 15000); opened++; it._pg = 'lue ' + Math.round(page.text.length / 1000) + ' ko';
        const body = page.text.slice(0, 400000).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<nav[\s\S]*?<\/nav>|<footer[\s\S]*?<\/footer>/gi, ' ');
        txt = norm(strip(body)).slice(0, 60000) + ' ' + txt;
        try { await resolveApply(it, page.text.slice(0, 600000), page.url || real); } catch {}
        if (!it.img) it.img = metaImg(page.text.slice(0, 600000), page.url || real) || '';
      } catch (e) { it._pg = 'refusée (' + String(e.message || e).slice(0, 40) + ')'; if (FORM_HOSTS.test(it.link) && !BAD_URL.test(it.link)) { it.apply = it.link; it.applyKind = 'form'; } }
      const dl = it.deadline ? Date.parse(it.deadline) : (deadline(norm(it._t || '')) || deadline(txt));
      if (dl && dl < NOW - DAY) { it._drop = 'clos'; past++; continue; }
      const head = norm(it.title + ' ' + (it._t || '')) + ' ' + txt.slice(0, 20000);
      if (has(head, W.closed) && !has(head, W.open)) { it._drop = 'réservé à un autre pays'; closed++; continue; }
      if (has(norm(it.title + ' ' + (it._t || '')), W.notCall) || (has(head, W.perf) && !has(head, W.visual)) || (has(norm(it.title), W.perf) && !has(norm(it.title), W.visual))) { it._drop = 'hors sujet'; closed++; continue; }
      if (dl) { it.deadline = iso(dl); it.date = 'Date limite : ' + fr(dl); it._score += 3 + Math.max(0, 3 - (dl - NOW) / DAY / 20); }
      else { const age = (NOW - (it.ts || NOW)) / DAY; if (age > (it._dedic ? CALL_FRESH_DAYS : 5)) { it._drop = 'sans date limite'; nodl++; continue; } it.date = (it.date ? it.date + ' · ' : '') + 'Date limite : voir l’annonce'; }
      if (has(txt.slice(0, 20000), ['africa', 'afrique', 'african', 'africain', 'cote d\'ivoire', 'ivory coast'])) it._score += 3;
      if (has(txt.slice(0, 20000), ['international', 'all nationalities', 'toutes nationalites', 'worldwide'])) it._score += 1.5;
      kept++;
    }
  }));
  for (let i = list.length - 1; i >= 0; i--) if (list[i]._drop) list.splice(i, 1);
  const byAp = {}; list.forEach(x => x.apply && x.applyKind === 'form' && (byAp[x.apply] = byAp[x.apply] || []).push(x));
  Object.values(byAp).filter(g => g.length > 1).forEach(g => { const sc = x => { const F = KEYW(x._ft || ''), A = KEYW(x.title); let n = 0; A.forEach(w => F.has(w) && n++); return n; }; g.sort((a, b) => sc(b) - sc(a)); g.slice(sc(g[0]) > sc(g[1]) ? 1 : 0).forEach(x => { console.log('  formulaire partagé retiré :', x.title.slice(0, 50)); delete x.apply; delete x.applyKind; }); });
  list.forEach(x => delete x._ft);
  { const cl = list.filter(x => x.cat === 'Appels à candidatures'), k = t => cl.filter(x => x.applyKind === t).length; console.log(`Liens vérifiés : ${k('form')} formulaires, ${k('mail')} par e-mail, ${k('pdf')} dossiers à télécharger, ${k('section')} sections « comment postuler », ${cl.length - cl.filter(x => x.apply).length} sans lien direct / ${cl.length}`); cl.forEach(x => console.log('  ', x.applyKind || 'AUCUN', '|', x.title.slice(0, 40), '|', (x.apply || x.link).slice(0, 120), x.apply ? '' : '| page ' + (x._pg || '?'))); }
  console.log(`Appels : ${calls.length} trouvés, ${opened} pages lues, ${kept} gardés, ${past} déjà clos, ${closed} réservés à d'autres pays ou hors sujet, ${nodl} sans date et trop anciens`);
}

/* ---------------- programme principal ---------------- */
async function main() {
  let previous = [];
  try { previous = JSON.parse(await fs.readFile(OUT, 'utf8')).items || []; } catch {}
  const stats = { ok: 0, fail: 0, read: 0 };
  const results = await Promise.allSettled(SOURCES.map(async s => {
    const xml = await get(s.url); const items = parseFeed(xml);
    stats.ok++; stats.read += items.length; return items.map(i => ({ ...i, _s: s }));
  }));
  results.forEach((r, k) => { if (r.status === 'rejected') { stats.fail++; console.warn('✗', SOURCES[k].src, SOURCES[k].url.slice(0, 90), String(r.reason).slice(0, 80)); } });
  const raw = results.flatMap(r => r.status === 'fulfilled' ? r.value : []);
  for (const s of HTML_SOURCES) { try { const html = (await fetchT(s.url, { headers: { accept: 'text/html' } }, 20000)).text; const l = s.parse(html); stats.ok++; stats.read += l.length; l.forEach(i => raw.push({ ...i, _s: s })); console.log(s.src, ':', l.length, 'appels lus'); } catch (e) { stats.fail++; console.warn('✗', s.src, String(e.message || e).slice(0, 80)); } }

  const fresh = [];
  for (const it of raw) {
    const c = classify(it, it._s.hint, it._s.dedic); if (!c) continue;
    const { title, source } = cleanTitle(it);
    const dl = c.cat === 'Appels à candidatures' ? deadline(c.t) : 0;
    if (dl && dl < NOW - DAY) continue;                                    // appel déjà clos
    if (!dl && it.date && NOW - it.date > MAX_AGE_DAYS * DAY) continue;    // trop ancien
    const pr = c.cat === 'Appels à candidatures' ? {} : period(c.t);
    if (pr.end && pr.end < NOW - DAY) continue;                             // événement terminé
    const date = dl ? 'Date limite : ' + fr(dl)
      : pr.end ? 'Du ' + fr(pr.start) + ' au ' + fr(pr.end)
      : pr.start && pr.start > NOW ? 'À partir du ' + fr(pr.start)
      : it.date ? 'Publié le ' + fr(it.date) : '';
    fresh.push({
      id: 'auto_' + hash(it.link),
      cat: c.cat, title: cut(title, 140), sub: source || it._s.src,
      text: cut(it.desc && norm(it.desc) !== norm(title) ? it.desc : '', 420),
      date, deadline: iso(dl), start: iso(pr.start), end: iso(pr.end),
      place: c.ci ? "Côte d'Ivoire" : '', country: c.ci ? "Côte d'Ivoire" : '',
      link: it.link, src: source || it._s.src, img: /^https:\/\//.test(it.img) ? it.img : '',
      ts: it.date || NOW, auto: 1, _score: c.score, _dedic: !!it._s.dedic, _t: c.t,
    });
  }
  await verifyCalls(fresh);

  // On garde les anciennes encore valides si une source tombe en panne
  for (const p of previous) {
    if (p.deadline && Date.parse(p.deadline) < NOW - DAY) continue;
    if (p.apply && !p.applyKind) { delete p.apply; }
    p.title = String(p.title || '').replace(/^\s*\[(news|projects|actualites?)\]\s*/i, '');
    if (p.cat === 'Appels à candidatures' && has(norm(p.title), W.perf) && !has(norm(p.title), W.visual)) continue;
    if (p.cat === 'Appels à candidatures' && (!p.deadline || has(norm(p.title + ' ' + p.text), W.notCall) || has(norm(p.title + ' ' + p.text), W.closed))) continue;
    if (p.end && Date.parse(p.end) < NOW - DAY) continue;
    if (!p.deadline && NOW - (p.ts || 0) > MAX_AGE_DAYS * DAY) continue;
    fresh.push({ ...p, _score: (p._score || 2) - 1.5 });
  }

  fresh.sort((a, b) => b._score - a._score || b.ts - a.ts);
  const kept = [];
  for (const it of fresh) {
    if (kept.some(k => k.id === it.id || k.link === it.link || similar(k.title, it.title))) continue;
    kept.push(it);
  }
  // équilibre : au moins quelques appels et quelques nouvelles locales en tête
  const byCat = c => kept.filter(k => k.cat === c);
  const world = new Set(byCat('Art mondial').slice(12));
  const final = [...new Set([...byCat('Appels à candidatures').slice(0, 30), ...byCat('Vernissages locaux').slice(0, 10), ...kept.filter(k => !world.has(k))])].slice(0, MAX_ITEMS);
  { const seenL = new Set(); for (let i = final.length - 1; i >= 0; i--) { const k = (final[i].link || '').trim().replace(/[#?].*$/, '').replace(/\/$/, '') + '|' + norm(final[i].title).slice(0, 40); if (seenL.has(k)) final.splice(i, 1); else seenL.add(k); } }

  try { await enrichImages(final, previous); } catch (e) { console.warn('Images : étape ignorée', e.message); }
  if (!final.length && previous.length) { console.warn('Aucune nouvelle donnée : on garde le fichier précédent.'); return; }
  const out = { updated: new Date(NOW).toISOString(), sources: { ok: stats.ok, fail: stats.fail, read: stats.read }, count: final.length,
    items: final.sort((a, b) => b.ts - a.ts).map(({ _score, _dedic, _t, _drop, _pg, ...x }) => ({ ...x, _score: Math.round(_score * 10) / 10 })) };
  await fs.mkdir('data', { recursive: true });
  await fs.writeFile(OUT, JSON.stringify(out, null, 1));
  const cats = {}; final.forEach(f => cats[f.cat] = (cats[f.cat] || 0) + 1);
  console.log(`Sources OK ${stats.ok}/${SOURCES.length}, articles lus ${stats.read}, gardés ${final.length}`, cats);
}
main().catch(e => { console.error(e); process.exit(1); });
