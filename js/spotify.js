import { load, save, remove } from './store.js';

const AUTH = 'https://accounts.spotify.com/authorize';
const TOKEN = 'https://accounts.spotify.com/api/token';
const API = 'https://api.spotify.com/v1';
const SCOPES = [
  'user-read-private',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-private',
  'playlist-modify-public',
  'user-library-read',
  'user-top-read',
  'user-read-recently-played',
  'user-read-playback-state',
  'user-modify-playback-state',
  'ugc-image-upload',
].join(' ');

let clientId = '';
export const setClientId = id => { clientId = id; };

export class AuthError extends Error {
  constructor() { super('No Spotify session, or it has expired.'); }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

function b64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(n) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return b64url(a);
}

async function challengeFor(verifier) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(d));
}

export async function login() {
  const verifier = randomString(64);
  const state = randomString(16);
  sessionStorage.setItem('ht:verifier', verifier);
  sessionStorage.setItem('ht:state', state);
  const q = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri(),
    code_challenge_method: 'S256',
    code_challenge: await challengeFor(verifier),
    scope: SCOPES,
    state,
  });
  location.href = `${AUTH}?${q}`;
}

async function requestToken(body) {
  const r = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!r.ok) {
    remove('token');
    throw new AuthError();
  }
  const j = await r.json();
  const old = load('token', {});
  const tok = {
    access: j.access_token,
    refresh: j.refresh_token || old.refresh,
    exp: Date.now() + (j.expires_in - 60) * 1000,
    scope: j.scope || old.scope || '',
  };
  save('token', tok);
  return tok;
}

// returns true if we just came back from the Spotify login page
export async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return false;
  history.replaceState(null, '', redirectUri());
  if (q.get('error')) throw new Error('Spotify login was not completed: ' + q.get('error'));
  if (q.get('state') !== sessionStorage.getItem('ht:state')) throw new Error('Could not verify the login, please try again.');
  await requestToken(new URLSearchParams({
    grant_type: 'authorization_code',
    code: q.get('code'),
    redirect_uri: redirectUri(),
    client_id: clientId,
    code_verifier: sessionStorage.getItem('ht:verifier') || '',
  }));
  sessionStorage.removeItem('ht:verifier');
  sessionStorage.removeItem('ht:state');
  return true;
}

export const hasToken = () => !!load('token', null);

// true if the stored token lacks scopes added in a newer version
export function needsReconsent() {
  const t = load('token', null);
  if (!t || !t.scope) return !!t;
  const have = new Set(t.scope.split(' '));
  return SCOPES.split(' ').some(s => !have.has(s));
}
export const logout = () => remove('token');

async function accessToken() {
  let t = load('token', null);
  if (!t) throw new AuthError();
  if (Date.now() > t.exp) {
    if (!t.refresh) throw new AuthError();
    t = await requestToken(new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: t.refresh,
      client_id: clientId,
    }));
  }
  return t.access;
}

async function api(path, { method = 'GET', body, raw, contentType } = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const headers = { Authorization: 'Bearer ' + await accessToken() };
    if (body) headers['Content-Type'] = 'application/json';
    if (raw) headers['Content-Type'] = contentType;
    const r = await fetch(path.startsWith('http') ? path : API + path, {
      method, headers, body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    if (r.status === 429) {
      await sleep((+r.headers.get('Retry-After') || 2) * 1000);
      continue;
    }
    if (r.status === 401) {
      remove('token');
      throw new AuthError();
    }
    if (!r.ok) {
      let msg = '', reason = '';
      try { const e = (await r.json()).error || {}; msg = e.message || ''; reason = e.reason || ''; } catch {}
      if (reason === 'NO_ACTIVE_DEVICE' || (r.status === 404 && path.includes('/me/player/queue'))) {
        throw new Error('No active Spotify device. Start playing something in Spotify on any device, then try again.');
      }
      if (reason === 'PREMIUM_REQUIRED') throw new Error('Playback control needs Spotify Premium.');
      throw new Error(`Spotify ${r.status}${msg ? ': ' + msg : ''}`);
    }
    if (r.status === 204 || r.status === 202) return null;
    const text = await r.text();
    try { return text ? JSON.parse(text) : null; } catch { return null; }
  }
  throw new Error('Hit the Spotify rate limit, please try again shortly.');
}

export function toTrack(t) {
  if (!t || !t.id || t.type === 'episode') return null;
  const imgs = t.album?.images || [];
  const img = imgs.length ? imgs[imgs.length - 1].url : '';
  const big = imgs.length ? imgs[0].url : '';
  return {
    id: t.id,
    uri: t.uri,
    name: t.name,
    artist: (t.artists || []).map(a => a.name).join(', '),
    album: t.album?.name || '',
    image: img,
    imageBig: big,
    url: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
  };
}

export const me = () => api('/me');

export async function myPlaylists() {
  const out = [];
  let url = '/me/playlists?limit=50';
  while (url) {
    const j = await api(url);
    out.push(...(j.items || []).filter(Boolean));
    url = j.next;
  }
  return out;
}

export async function playlist(id) {
  return api(`/playlists/${id}`);
}

export async function playlistTracks(id) {
  const out = [];
  let url = `/playlists/${id}/items?limit=100`;
  while (url) {
    const j = await api(url);
    for (const it of j.items || []) {
      const t = toTrack(it.item || it.track);
      if (t) out.push(t);
    }
    url = j.next;
  }
  return out;
}

export function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\s-\s.*$/, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9ı ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matches(t, title, artist) {
  const nt = norm(t.name), na = norm(t.artist);
  const wt = norm(title), wa = norm(artist).split(' ')[0] || '';
  const titleOk = nt === wt || nt.startsWith(wt) || wt.startsWith(nt);
  return titleOk && (!wa || na.includes(wa));
}

export async function findTrack(title, artist) {
  const queries = [`track:${title} artist:${artist}`, `${artist} ${title}`];
  for (const q of queries) {
    const j = await api(`/search?type=track&limit=10&q=${encodeURIComponent(q)}`);
    const hit = (j.tracks?.items || []).map(toTrack).filter(Boolean).find(t => matches(t, title, artist));
    if (hit) return hit;
  }
  return null;
}

export async function createPlaylist(name, description) {
  return api('/me/playlists', { method: 'POST', body: { name, description, public: false } });
}

export async function addTracks(playlistId, uris) {
  for (let i = 0; i < uris.length; i += 100) {
    await api(`/playlists/${playlistId}/items`, { method: 'POST', body: { uris: uris.slice(i, i + 100) } });
  }
}

export async function changeDetails(playlistId, details) {
  return api(`/playlists/${playlistId}`, { method: 'PUT', body: details });
}

// base64 JPEG without the data: prefix, max 256 KB
export async function uploadCover(playlistId, b64) {
  return api(`/playlists/${playlistId}/images`, { method: 'PUT', raw: b64, contentType: 'image/jpeg' });
}

export async function queue(uri) {
  return api(`/me/player/queue?uri=${encodeURIComponent(uri)}`, { method: 'POST' });
}

export async function savedTrackIds(max = 3000) {
  const ids = new Set();
  let url = '/me/tracks?limit=50';
  while (url && ids.size < max) {
    const j = await api(url);
    for (const it of j.items || []) if (it.track?.id || it.item?.id) ids.add((it.track || it.item).id);
    url = j.next;
  }
  return ids;
}

export async function recentAndTopIds() {
  const ids = new Set();
  const recent = await api('/me/player/recently-played?limit=50');
  for (const it of recent.items || []) if (it.track?.id) ids.add(it.track.id);
  for (const range of ['short_term', 'medium_term', 'long_term']) {
    const j = await api(`/me/top/tracks?limit=50&time_range=${range}`);
    for (const t of j.items || []) if (t.id) ids.add(t.id);
  }
  return ids;
}
