// The only code that sees TMDB_TOKEN. The page calls /api/tmdb?op=...
const wait = ms => new Promise(r => setTimeout(r, ms));

async function tmdb(path, tries = 3) {
  const key = process.env.TMDB_TOKEN.trim(), url = new URL('https://api.themoviedb.org/3' + path);
  const long = key.startsWith('ey'); // long read token, or the short API key
  if (!long) url.searchParams.set('api_key', key);
  const r = await fetch(url, long ? { headers: { Authorization: 'Bearer ' + key } } : {});
  if (r.status === 429 && tries > 1) { await wait(1000); return tmdb(path, tries - 1); }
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

async function person(id, max) {
  const p = await tmdb(`/person/${id}?append_to_response=movie_credits,external_ids`);
  return { id: p.id, n: p.name, b: p.birthday, x: p.deathday, img: p.profile_path, imdb: p.external_ids?.imdb_id, wd: p.external_ids?.wikidata_id, films: films(p.movie_credits, max) };
}
const people = async (ids, max) => (await Promise.allSettled(ids.map(i => person(i, max)))).filter(r => r.status === 'fulfilled').map(r => r.value);
const card = m => ({ id: m.id, t: m.title, d: m.release_date, img: m.poster_path });

const ops = {
  async home() { return (await tmdb('/trending/movie/week')).results.filter(m => m.release_date).slice(0, 18).map(card); },
  async search({ q }) {
    const r = await tmdb('/search/multi?include_adult=false&query=' + encodeURIComponent(String(q || '').slice(0, 80)));
    return r.results.filter(x => x.media_type === 'person' || (x.media_type === 'movie' && x.release_date)).slice(0, 8)
      .map(x => x.media_type === 'person' ? { k: 'p', id: x.id, t: x.name, img: x.profile_path } : { k: 'm', ...card(x) });
  },
  async movie({ id }) {
    const m = await tmdb(`/movie/${id}?append_to_response=credits,external_ids`);
    const cast = m.credits.cast.filter((c, i, a) => a.findIndex(o => o.id === c.id) === i).slice(0, 16);
    const roles = Object.fromEntries(cast.map(c => [c.id, c.character]));
    const ppl = await people(cast.map(c => c.id), 80);
    return { ...card(m), imdb: m.external_ids?.imdb_id, wd: m.external_ids?.wikidata_id, cast: ppl.map(p => ({ ...p, as: roles[p.id] })) };
  },
  person: ({ id }) => person(id, 400),
  async popular({ page }) {
    const r = await tmdb('/person/popular?page=' + page);
    return people(r.results.filter(p => p.known_for_department === 'Acting' && !p.adult).map(p => p.id), 80);
  }
};

export default async function handler(req, res) {
  const { op, id, page = '1' } = req.query;
  if (!Object.hasOwn(ops, op || '')) return res.status(400).json({ error: 'Unknown request' });
  if ((op === 'movie' || op === 'person') && !/^\d{1,9}$/.test(id || '')) return res.status(400).json({ error: 'Bad id' });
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
