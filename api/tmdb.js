// The only code that sees TMDB_TOKEN. The page calls /api/tmdb?op=...
const wait = ms => new Promise(r => setTimeout(r, ms));

async function tmdb(path, tries = 5) {
  const key = process.env.TMDB_TOKEN.trim(), url = new URL('https://api.themoviedb.org/3' + path);
  const long = key.startsWith('ey'); // long read token, or the short API key
  if (!long) url.searchParams.set('api_key', key);
  const r = await fetch(url, long ? { headers: { Authorization: 'Bearer ' + key } } : {});
  if (r.status === 429 && tries > 1) { await wait(1000 * (Number(r.headers.get('retry-after')) || 1)); return tmdb(path, tries - 1); }
  if (!r.ok) throw Object.assign(new Error('TMDB ' + r.status), { status: r.status });
  return r.json();
}

// Acting roles in released or dated movies; no documentaries, no playing themselves
function films(credits, max) {
  const seen = new Map();
  for (const c of credits?.cast || []) {
    if (!c.release_date || c.video || c.adult || c.genre_ids?.includes(99)) continue;
    if (/\b(self|himself|herself|themselves|archive footage)\b/i.test(c.character || '')) continue;
    if (!seen.has(c.id)) seen.set(c.id, { id: c.id, t: c.title, d: c.release_date, v: c.vote_count || 0, img: c.poster_path, as: c.character });
  }
  return [...seen.values()].sort((a, b) => b.v - a.v).slice(0, max);
}

// TV roles of three or more episodes; no talk, news, reality or documentary shows
function shows(credits, max) {
  const seen = new Map();
  for (const c of credits?.cast || []) {
    const d = c.first_credit_air_date || c.first_air_date;
    if (!d || c.adult || !c.character || (c.episode_count || 0) < 3) continue;
    if (c.genre_ids?.some(g => [99, 10763, 10764, 10767].includes(g))) continue;
    if (/\b(self|himself|herself|themselves|host|archive footage)\b/i.test(c.character)) continue;
    const old = seen.get(c.id);
    if (old) { old.n += c.episode_count; if (d < old.d) old.d = d; continue; }
    seen.set(c.id, { k: 't', id: c.id, t: c.name, d, e: d, n: c.episode_count, v: c.vote_count || 0, img: c.poster_path, as: c.character });
  }
  return [...seen.values()].sort((a, b) => b.v - a.v).slice(0, max);
}

const known = new Map(); // season lists, kept while this server instance is warm
async function seasons(id) {
  if (!known.has(id)) {
    if (known.size > 3000) known.clear();
    const t = await tmdb('/tv/' + id);
    known.set(id, t.seasons.filter(x => x.season_number > 0 && x.air_date && x.episode_count));
  }
  return known.get(id);
}

// TMDB says when someone joined a show and for how many episodes, not when they left.
// So count their episodes forward through the seasons to estimate their last one.
async function span(show) {
  try {
    const all = await seasons(show.id);
    if (!all.length) return;
    let i = Math.max(0, all.findLastIndex(x => x.air_date <= show.d)), left = show.n;
    show.s = all[i].season_number;
    while ((left -= all[i].episode_count) > 0 && i < all.length - 1) i++;
    if (all[i].air_date > show.d) show.e = all[i].air_date;
  } catch {} // no season list: the show just counts at the age they joined
}

async function person(id, max, lookups) {
  const p = await tmdb(`/person/${id}?append_to_response=movie_credits,tv_credits,external_ids`);
  const tv = shows(p.tv_credits, max);
  await Promise.all(tv.slice(0, lookups).map(span));
  return { id: p.id, n: p.name, b: p.birthday, x: p.deathday, img: p.profile_path, imdb: p.external_ids?.imdb_id, wd: p.external_ids?.wikidata_id, films: [...films(p.movie_credits, max), ...tv] };
}
const people = async (ids, max) => (await Promise.allSettled(ids.map(i => person(i, max, 3)))).filter(r => r.status === 'fulfilled').map(r => r.value);
const card = m => ({ id: m.id, t: m.title, d: m.release_date, img: m.poster_path });
const tvCard = t => ({ k: 't', id: t.id, t: t.name, d: t.first_air_date, img: t.poster_path });

const ops = {
  async home() {
    const [m, t] = await Promise.all([tmdb('/trending/movie/week'), tmdb('/trending/tv/week')]);
    return { m: m.results.filter(x => x.release_date).slice(0, 12).map(card), t: t.results.filter(x => x.first_air_date).slice(0, 12).map(tvCard) };
  },
  async search({ q }) {
    const r = await tmdb('/search/multi?include_adult=false&query=' + encodeURIComponent(String(q || '').slice(0, 80)));
    return r.results.filter(x => x.media_type === 'person' || (x.media_type === 'movie' && x.release_date) || (x.media_type === 'tv' && x.first_air_date)).slice(0, 8)
      .map(x => x.media_type === 'person' ? { k: 'p', id: x.id, t: x.name, img: x.profile_path } : x.media_type === 'tv' ? tvCard(x) : { k: 'm', ...card(x) });
  },
  async movie({ id }) {
    const m = await tmdb(`/movie/${id}?append_to_response=credits,external_ids`);
    const cast = m.credits.cast.filter((c, i, a) => a.findIndex(o => o.id === c.id) === i).slice(0, 16);
    const roles = Object.fromEntries(cast.map(c => [c.id, c.character]));
    const ppl = await people(cast.map(c => c.id), 80);
    return { ...card(m), imdb: m.external_ids?.imdb_id, wd: m.external_ids?.wikidata_id, cast: ppl.map(p => ({ ...p, as: roles[p.id] })) };
  },
  async tv({ id, season }) {
    const t = await tmdb(`/tv/${id}?append_to_response=external_ids`);
    const list = t.seasons.filter(x => x.season_number > 0 && x.air_date).map(x => ({ n: x.season_number, d: x.air_date }));
    const now = list.find(x => x.n === Number(season)) || list[0];
    let c = now ? (await tmdb(`/tv/${id}/season/${now.n}/aggregate_credits`)).cast : [];
    if (!c?.length) c = (await tmdb(`/tv/${id}/aggregate_credits`)).cast || [];
    c = c.slice(0, 16);
    const roles = Object.fromEntries(c.map(x => [x.id, (x.roles || []).map(o => o.character).filter(Boolean).slice(0, 2).join(' / ')]));
    const ppl = await people(c.map(x => x.id), 80);
    return { ...tvCard(t), d: now?.d || t.first_air_date, s: now?.n, seasons: list, imdb: t.external_ids?.imdb_id, wd: t.external_ids?.wikidata_id, cast: ppl.map(p => ({ ...p, as: roles[p.id] })) };
  },
  person: ({ id }) => person(id, 400, 15),
  async popular({ page }) {
    const r = await tmdb('/person/popular?page=' + page);
    return people(r.results.filter(p => p.known_for_department === 'Acting' && !p.adult).map(p => p.id), 80);
  }
};

export default async function handler(req, res) {
  const { op, id, page = '1' } = req.query;
  if (!Object.hasOwn(ops, op || '')) return res.status(400).json({ error: 'Unknown request' });
  if (['movie', 'person', 'tv'].includes(op) && !/^\d{1,9}$/.test(id || '')) return res.status(400).json({ error: 'Bad id' });
  if (op === 'tv' && !/^\d{0,4}$/.test(req.query.season || '')) return res.status(400).json({ error: 'Bad season' });
  if (op === 'popular' && !/^([1-9]|10)$/.test(page)) return res.status(400).json({ error: 'Bad page' });
  if (!process.env.TMDB_TOKEN) return res.status(503).json({ error: 'no-token' });
  try {
    const out = await ops[op]({ ...req.query, page });
    res.setHeader('Cache-Control', `public, max-age=300, s-maxage=${op === 'home' || op === 'search' ? 86400 : 604800}`);
    res.status(200).json(out);
  } catch (e) {
    console.error(op, e.message);
    res.status(e.status === 404 ? 404 : 502).json({ error: e.status === 401 ? 'bad-token' : e.status === 404 ? 'not-found' : 'tmdb-down' });
  }
}
