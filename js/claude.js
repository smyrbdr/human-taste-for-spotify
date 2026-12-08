import { DIMS } from './model.js';

const URL = 'https://api.anthropic.com/v1/messages';

export const MODELS = [
  ['claude-sonnet-5-5', 'Sonnet (recommended)'],
  ['claude-opus-5-5', 'Opus (strongest, pricier)'],
  ['claude-haiku-5-5', 'Haiku (fast, cheap)'],
];

// In "paste" mode the app supplies a function that shows the prompt,
// lets the user run it in a Claude chat and returns the pasted answer.
let bridge = null;
export const setBridge = fn => { bridge = fn; };

export async function ask({ mode, key, model, system, prompt, maxTokens = 6000, label = '' }) {
  if (mode !== 'api') {
    if (!bridge) throw new Error('Copy-and-paste mode is not available.');
    return bridge({ label, text: `${system}\n\n${prompt}` });
  }
  if (!key) throw new Error('Enter your Claude API key in Settings, or switch to copy-and-paste mode.');
  const r = await fetch(URL, {
    method: 'POST',
    headers: {
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!r.ok) {
    let msg = '';
    try { msg = (await r.json()).error?.message || ''; } catch {}
    throw new Error(`Claude ${r.status}${msg ? ': ' + msg : ''}`);
  }
  const j = await r.json();
  return (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
}

export function parseJSON(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  let s = fenced ? fenced[1] : text;
  const start = s.search(/[[{]/);
  const end = Math.max(s.lastIndexOf(']'), s.lastIndexOf('}'));
  if (start < 0 || end < start) throw new Error('Could not read the Claude response.');
  return JSON.parse(s.slice(start, end + 1));
}

const CURATOR = `You are a meticulous music curator with refined taste. You work from the user's own ratings and reasons. What matters is this user's particular taste, not generic best-of lists. You only mention recordings that really exist.`;

const line = r => {
  const bits = [`${r.score}/10 | ${r.artist} – ${r.name}`];
  if (r.tags?.length) bits.push('tags: ' + r.tags.join(', '));
  if (r.note) bits.push('note: ' + r.note);
  return bits.join(' | ');
};

const dimHelp = `energy (intensity, hardness), tempo (speed), night (0 daytime feel, 1 late-night/bar feel), melancholy (sadness, tearfulness), solo (weight of guitar solos), rhythm (rhythmic dominance), groove (flow, shuffle feel), acoustic (acousticness), vocal (vocal prominence), jazz (jazziness)`;

export async function profile(cfg, rated, playlistName) {
  const sorted = [...rated].sort((a, b) => b.score - a.score);
  const prompt = `Playlist: "${playlistName}"
The user's fit ratings for this playlist (1-10), with reason tags and notes:

${sorted.map(line).join('\n')}

From these ratings, write the playlist's taste profile in English as short bullet points under these headings:
Wants:
Avoids:
Fine points:
Tolerance for variety:
Stay under 180 words. Do not invent anything the ratings and reasons do not support. Output only the profile.`;
  return (await ask({ ...cfg, system: CURATOR, prompt, maxTokens: 1500, label: 'Taste profile' })).trim();
}

export async function candidates(cfg, { profileText, seeds, avoid, exclude, n }) {
  const prompt = `Taste profile:
${profileText}

Seed tracks (with the number of candidates wanted from each):
${seeds.map(s => `- ${s.artist} – ${s.name} (rating ${s.score}) → ${s.count} candidates`).join('\n')}

Examples to steer away from (low ratings and their reasons):
${avoid.length ? avoid.map(line).join('\n') : '- none'}

Already known, do NOT suggest:
${exclude.join('; ')}

Suggest about ${n} candidates in total. Rules:
- Every candidate must be a real recording that can be found on Spotify. If unsure, leave it out.
- Stay close to the seed's feel but avoid repeating the same artist; artist variety matters.
- About 15% should be "exploration" picks that add color, a bit different but within the profile's limits (explore: true).
- Put a reason of at most 12 words in "why".

Return only a JSON array:
[{"artist":"...","title":"...","seed":"Artist – Track","why":"...","explore":false}]`;
  const out = parseJSON(await ask({ ...cfg, system: CURATOR, prompt, maxTokens: 8000, label: 'Candidates' }));
  return (Array.isArray(out) ? out : []).filter(c => c && c.artist && c.title).map(c => ({
    artist: String(c.artist), title: String(c.title), seed: c.seed || '', why: c.why || '',
    explore: !!c.explore, source: 'claude',
  }));
}

function cleanDims(f) {
  const out = {};
  for (const k of DIMS) {
    const v = Number(f?.[k]);
    out[k] = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5;
  }
  return out;
}

// audio-feature-like descriptors for tracks
export async function describe(cfg, tracks) {
  const result = {};
  const size = cfg.mode === 'api' ? 25 : 80;
  for (let i = 0; i < tracks.length; i += size) {
    const batch = tracks.slice(i, i + size);
    const prompt = `For each track, estimate these dimensions between 0 and 1: ${dimHelp}.
If you do not know the recording, estimate from the artist's typical style of that period and set "known": false.

${batch.map((t, j) => `${j}. ${t.artist} – ${t.name}`).join('\n')}

Return only a JSON array: [{"i":0,"f":{"energy":0.4,...},"known":true}]`;
    const out = parseJSON(await ask({ ...cfg, system: CURATOR, prompt, label: 'Track features' }));
    for (const o of Array.isArray(out) ? out : []) {
      const t = batch[o.i];
      if (t) result[t.id] = { f: cleanDims(o.f), known: o.known !== false };
    }
  }
  return result;
}

// expected rating + descriptors for candidates
export async function judge(cfg, cands, profileText, rated) {
  const top = [...rated].sort((a, b) => b.score - a.score).slice(0, 8);
  const low = [...rated].sort((a, b) => a.score - b.score).filter(r => r.score <= 5).slice(0, 6);
  const result = {};
  const size = cfg.mode === 'api' ? 20 : 80;
  for (let i = 0; i < cands.length; i += size) {
    const batch = cands.slice(i, i + size);
    const prompt = `Taste profile:
${profileText}

The user's favourites:
${top.map(line).join('\n')}

Examples the user rejected:
${low.length ? low.map(line).join('\n') : '- none'}

For each candidate below give:
- "fit": the rating (1-10) you expect the user to give it for this playlist. Do not be generous; a candidate that breaks the profile's limits gets a low score.
- "why": a reason of at most 15 words, naming which point of the profile it meets or misses.
- "f": these dimensions between 0 and 1: ${dimHelp}.

${batch.map((c, j) => `${j}. ${c.artist} – ${c.name}`).join('\n')}

Return only a JSON array: [{"i":0,"fit":7,"why":"...","f":{"energy":0.4,...}}]`;
    const out = parseJSON(await ask({ ...cfg, system: CURATOR, prompt, label: 'Judging candidates' }));
    for (const o of Array.isArray(out) ? out : []) {
      const c = batch[o.i];
      if (!c) continue;
      const fit = Math.min(10, Math.max(1, Number(o.fit) || 5));
      result[c.id] = { fit, why: String(o.why || ''), f: cleanDims(o.f) };
    }
  }
  return result;
}
