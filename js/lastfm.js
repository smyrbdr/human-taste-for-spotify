const API = 'https://ws.audioscrobbler.com/2.0/';

async function call(params, key) {
  const r = await fetch(API + '?' + new URLSearchParams({ ...params, api_key: key, format: 'json', autocorrect: 1 }));
  if (!r.ok) throw new Error('Last.fm ' + r.status);
  const j = await r.json();
  if (j.error) throw new Error('Last.fm: ' + j.message);
  return j;
}

// [[tag, weight 0-100], ...]
export async function topTags(artist, title, key) {
  try {
    const j = await call({ method: 'track.getTopTags', artist, track: title }, key);
    let tags = (j.toptags?.tag || []).map(t => [t.name.toLowerCase(), +t.count || 0]);
    if (!tags.length) {
      const a = await call({ method: 'artist.getTopTags', artist }, key);
      tags = (a.toptags?.tag || []).map(t => [t.name.toLowerCase(), (+t.count || 0) / 2]);
    }
    return tags.filter(([, c]) => c > 0).slice(0, 20);
  } catch {
    return [];
  }
}

export async function similar(artist, title, key, limit = 8) {
  try {
    const j = await call({ method: 'track.getSimilar', artist, track: title, limit }, key);
    return (j.similartracks?.track || []).map(t => ({
      artist: t.artist?.name || '',
      title: t.name,
      seed: `${artist} – ${title}`,
      why: 'Last.fm similar track',
      source: 'lastfm',
      explore: false,
    }));
  } catch {
    return [];
  }
}
