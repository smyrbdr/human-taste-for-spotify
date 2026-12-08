const P = 'ht:';

export function load(key, fallback) {
  try {
    const v = localStorage.getItem(P + key);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
}

export function save(key, value) {
  try {
    localStorage.setItem(P + key, JSON.stringify(value));
  } catch {
    // storage full or blocked
  }
}

export function remove(key) {
  try {
    localStorage.removeItem(P + key);
  } catch {}
}

const DEFAULT_SETTINGS = {
  clientId: '',
  aiMode: 'paste',
  claudeKey: '',
  model: 'claude-sonnet-5-5',
  lastfmKey: '',
  alpha: 0.6,
};

export const DEFAULT_TAGS = {
  pos: ['flows well', 'great sound', 'great solo', 'easy groove', 'daytime feel', 'adds color'],
  neg: ['feels like midnight', 'smoky late-night bar', 'too rhythmic', 'not enough solo',
        'heavy melody', 'tearful / depressing', 'too hard', 'too upbeat', 'too slow'],
};

export const getSettings = () => ({ ...DEFAULT_SETTINGS, ...load('settings', {}) });
export const saveSettings = s => save('settings', s);

export const getTags = () => load('tags', DEFAULT_TAGS);
export const saveTags = t => save('tags', t);

export function getPlaylistState(id) {
  return { ratings: {}, tracks: {}, profile: '', candidates: [], rounds: [], ...load('pl:' + id, {}) };
}
export const savePlaylistState = (id, st) => save('pl:' + id, st);

export const getFeatures = () => load('features', {});
export const saveFeatures = f => save('features', f);

// everything except keys and tokens
export function exportAll() {
  const out = { version: 1, exported: new Date().toISOString(), tags: getTags(), features: getFeatures(), playlists: {} };
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(P + 'pl:')) out.playlists[k.slice(P.length + 3)] = load(k.slice(P.length), {});
  }
  return out;
}

export function importAll(data) {
  if (!data || data.version !== 1) throw new Error('Unrecognized file format.');
  if (data.tags) saveTags(data.tags);
  if (data.features) saveFeatures({ ...getFeatures(), ...data.features });
  for (const [id, st] of Object.entries(data.playlists || {})) savePlaylistState(id, st);
}

export function wipeData() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(P) && k !== P + 'settings') keys.push(k);
  }
  keys.forEach(k => localStorage.removeItem(k));
}
