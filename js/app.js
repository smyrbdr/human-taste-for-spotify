import * as S from './store.js';
import * as SP from './spotify.js';
import * as C from './claude.js';
import * as LF from './lastfm.js';
import * as M from './model.js';
import * as X from './extras.js';

const $ = (sel, el = document) => el.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const main = $('#main');

let settings = S.getSettings();
let tags = S.getTags();
let user = null;
let cur = null; // { id, name, image, tracks, st }
let tab = 'rate';
let filter = 'all';
let busy = false;
let logText = '';
let knownIds = null; // liked / played track ids, fetched once per session

const cfg = () => ({ mode: settings.aiMode, key: settings.claudeKey, model: settings.model });

/* ---------- small ui helpers ---------- */

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 8000 : 3500);
}

function log(msg) {
  logText += msg + '\n';
  const el = $('#log');
  if (!el) return;
  el.hidden = false;
  el.textContent = logText;
  el.scrollTop = el.scrollHeight;
}

function modal(html, onOk, okText = 'OK') {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal">${html}<div class="modal-actions">
    <button class="btn ghost" data-x>Cancel</button><button class="btn primary" data-ok>${esc(okText)}</button></div></div>`;
  document.body.append(wrap);
  wrap.addEventListener('click', async e => {
    if (e.target === wrap || e.target.closest('[data-x]')) wrap.remove();
    if (e.target.closest('[data-ok]')) {
      try {
        if ((await onOk(wrap)) !== false) wrap.remove();
      } catch (err) {
        toast(err.message, 'err');
      }
    }
  });
  return wrap;
}

async function guard(fn) {
  if (busy) return;
  busy = true;
  document.body.classList.add('busy');
  try {
    await fn();
  } catch (e) {
    if (e instanceof SP.AuthError) {
      toast('Spotify session ended, please connect again.', 'err');
      renderLogin();
    } else {
      console.error(e);
      toast(e.message || String(e), 'err');
      log('Error: ' + (e.message || e));
    }
  } finally {
    busy = false;
    document.body.classList.remove('busy');
  }
}

function setHeader() {
  $('#user').innerHTML = user
    ? `<span class="muted">${esc(user.display_name || user.id)}</span>
       <button class="btn ghost sm" id="btn-home">My playlists</button>
       <button class="btn ghost sm" id="btn-logout">Log out</button>`
    : '';
}

/* ---------- copy-and-paste bridge ---------- */

function pasteBridge({ label, text }) {
  return new Promise((resolve, reject) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.innerHTML = `<div class="modal wide">
      <h2>Ask Claude: ${esc(label)}</h2>
      <ol class="steps">
        <li>Copy the prompt <button class="btn sm" data-copy>Copy</button></li>
        <li>Paste it into a Claude chat <a class="btn sm ghost" href="https://claude.ai/new" target="_blank" rel="noopener">Open claude.ai</a></li>
        <li>Paste Claude's whole answer below</li>
      </ol>
      <details><summary>Show prompt</summary><textarea readonly rows="8" class="prompt">${esc(text)}</textarea></details>
      <textarea rows="8" class="answer" placeholder="Paste Claude's answer here"></textarea>
      <div class="modal-actions">
        <button class="btn ghost" data-x>Cancel</button>
        <button class="btn primary" data-ok>Use this answer</button>
      </div></div>`;
    document.body.append(wrap);
    wrap.addEventListener('click', async e => {
      if (e.target.closest('[data-copy]')) {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const ta = wrap.querySelector('.prompt');
          wrap.querySelector('details').open = true;
          ta.select();
          document.execCommand('copy');
        }
        e.target.textContent = 'Copied';
      }
      if (e.target.closest('[data-x]')) {
        wrap.remove();
        reject(new Error('Cancelled.'));
      }
      if (e.target.closest('[data-ok]')) {
        const v = wrap.querySelector('.answer').value.trim();
        if (!v) return toast('Paste the answer first.', 'err');
        wrap.remove();
        resolve(v);
      }
    });
  });
}
C.setBridge(pasteBridge);

/* ---------- settings ---------- */

function settingsForm() {
  return `
  <label>Spotify Client ID
    <input id="f-client" value="${esc(settings.clientId)}" placeholder="developer.spotify.com → your app → Client ID" autocomplete="off">
  </label>
  <p class="hint">Add this redirect URI to your Spotify app settings:<br><code>${esc(SP.redirectUri())}</code></p>
  <label>How to reach Claude
    <select id="f-mode">
      <option value="paste" ${settings.aiMode !== 'api' ? 'selected' : ''}>Copy and paste into a Claude chat (no API key)</option>
      <option value="api" ${settings.aiMode === 'api' ? 'selected' : ''}>Claude API key (automatic)</option>
    </select>
  </label>
  <div id="api-fields" ${settings.aiMode === 'api' ? '' : 'hidden'}>
  <label>Claude API key
    <input id="f-claude" type="password" value="${esc(settings.claudeKey)}" placeholder="sk-ant-..." autocomplete="off">
  </label>
  <label>Claude model
    <select id="f-model">${C.MODELS.map(([v, l]) => `<option value="${v}" ${v === settings.model ? 'selected' : ''}>${l}</option>`).join('')}</select>
  </label>
  </div>
  <label>Last.fm API key <span class="muted">(optional: similar tracks and tags)</span>
    <input id="f-lastfm" type="password" value="${esc(settings.lastfmKey)}" autocomplete="off">
  </label>
  <p class="hint">Keys are stored only in this browser. There is no server; they are used only for direct requests to Anthropic and Last.fm.</p>`;
}

function readSettings(root) {
  settings = {
    ...settings,
    clientId: $('#f-client', root).value.trim(),
    aiMode: $('#f-mode', root).value,
    claudeKey: $('#f-claude', root).value.trim(),
    model: $('#f-model', root).value,
    lastfmKey: $('#f-lastfm', root).value.trim(),
  };
  S.saveSettings(settings);
  SP.setClientId(settings.clientId);
}

function bindModeToggle(root) {
  $('#f-mode', root).onchange = e => { $('#api-fields', root).hidden = e.target.value !== 'api'; };
}

function openSettings() {
  const m = modal(`<h2>Settings</h2>${settingsForm()}
    <hr>
    <p class="hint">Using a shared computer? This removes your Claude and Last.fm keys and the Spotify session from this browser. Your ratings stay; delete them under History if you want.</p>
    <button class="btn danger sm" id="btn-forget">Forget keys and log out</button>`,
  root => { readSettings(root); toast('Saved'); }, 'Save');
  bindModeToggle(m);
  $('#btn-forget', m).onclick = () => {
    settings = { ...settings, claudeKey: '', lastfmKey: '' };
    S.saveSettings(settings);
    SP.logout();
    knownIds = null;
    m.remove();
    toast('Keys and Spotify session removed from this browser.');
    renderLogin();
  };
}

function renderSetup() {
  user = null; setHeader();
  main.innerHTML = `
  <section class="card narrow">
    <h1>Setup</h1>
    <p>This tool learns your taste from your own ratings of your Spotify playlists and suggests tracks that fit. To start you need a Spotify app Client ID. Claude can be used by copy and paste in a normal Claude chat, or with an API key.</p>
    <div id="setup">${settingsForm()}</div>
    <button class="btn primary" id="btn-setup">Save and continue</button>
  </section>`;
  bindModeToggle($('#setup'));
  $('#btn-setup').onclick = () => {
    readSettings($('#setup'));
    if (!settings.clientId) return toast('Client ID is required.', 'err');
    init();
  };
}

function renderLogin() {
  user = null; setHeader();
  main.innerHTML = `
  <section class="card narrow center">
    <h1>Playlists that learn your taste</h1>
    <p class="muted">Rate your playlist, say why, and get suggestions that actually fit.</p>
    <button class="btn spotify" id="btn-login">
      <img src="assets/spotify-logo-green.png" alt="Spotify" onerror="this.replaceWith('Spotify')"> Connect with Spotify
    </button>
    <p><button class="btn ghost sm" id="btn-settings2">Settings</button></p>
  </section>`;
  $('#btn-login').onclick = () => SP.login();
  $('#btn-settings2').onclick = openSettings;
}

/* ---------- playlists ---------- */

async function renderHome() {
  cur = null; setHeader();
  main.innerHTML = `<section><h1>My playlists</h1><p class="muted">Only playlists you own are shown; Spotify no longer returns the tracks of other people's playlists.</p><div class="grid" id="pls">Loading…</div></section>`;
  const pls = (await SP.myPlaylists()).filter(p => p.owner?.id === user.id);
  $('#pls').innerHTML = pls.length ? pls.map(p => {
    const st = S.getPlaylistState(p.id);
    const rated = Object.values(st.ratings).filter(r => r.score != null).length;
    const img = p.images?.[0]?.url || '';
    return `<button class="pl" data-id="${esc(p.id)}">
      ${img ? `<img src="${esc(img)}" alt="">` : '<div class="noimg"></div>'}
      <span class="pl-name">${esc(p.name)}</span>
      <span class="muted sm">${rated ? `${rated} rated` : ''}</span>
    </button>`;
  }).join('') : '<p>No playlists found.</p>';
  $('#pls').onclick = e => {
    const b = e.target.closest('.pl');
    if (b) guard(() => openPlaylist(pls.find(p => p.id === b.dataset.id)));
  };
}

async function openPlaylist(p) {
  main.innerHTML = '<p>Loading playlist…</p>';
  const tracks = await SP.playlistTracks(p.id);
  const st = S.getPlaylistState(p.id);
  for (const t of tracks) st.tracks[t.id] = { ...st.tracks[t.id], ...t, inPlaylist: true };
  S.savePlaylistState(p.id, st);
  cur = { id: p.id, name: p.name, image: p.images?.[0]?.url || '', tracks, st };
  tab = 'rate';
  logText = '';
  renderWorkspace();
}

const persist = () => S.savePlaylistState(cur.id, cur.st);

function ratedList() {
  return Object.entries(cur.st.ratings)
    .filter(([, r]) => r.score != null)
    .map(([id, r]) => ({ id, ...cur.st.tracks[id], ...r }))
    .filter(r => r.name);
}

function setRating(id, patch) {
  const r = cur.st.ratings[id] || { score: null, tags: [], note: '' };
  cur.st.ratings[id] = { ...r, ...patch, t: Date.now() };
  persist();
}

/* ---------- workspace ---------- */

function renderWorkspace() {
  const rated = ratedList().filter(r => cur.st.tracks[r.id]?.inPlaylist).length;
  main.innerHTML = `
  <section class="ws-head">
    ${cur.image ? `<img src="${esc(cur.image)}" alt="">` : ''}
    <div>
      <h1>${esc(cur.name)}</h1>
      <p class="muted">${cur.tracks.length} tracks · ${rated} rated</p>
    </div>
  </section>
  <nav class="tabs">
    ${[['rate', 'Rate'], ['profile', 'Taste'], ['recs', 'Suggestions'], ['history', 'History']]
      .map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}
  </nav>
  <div id="tab"></div>`;
  $('.tabs').onclick = e => {
    const b = e.target.closest('[data-tab]');
    if (b) { tab = b.dataset.tab; renderWorkspace(); }
  };
  ({ rate: renderRate, profile: renderProfile, recs: renderRecs, history: renderHistory })[tab]();
}

function scoreButtons(score) {
  return `<div class="score">${Array.from({ length: 10 }, (_, i) => i + 1)
    .map(n => `<button data-score="${n}" class="${score === n ? 'on' : ''} s${n}">${n}</button>`).join('')}</div>`;
}

function tagChips(sel = []) {
  const chip = (t, kind) => `<button data-tag="${esc(t)}" class="chip ${kind} ${sel.includes(t) ? 'on' : ''}">${esc(t)}</button>`;
  return `<div class="chips">${tags.pos.map(t => chip(t, 'pos')).join('')}${tags.neg.map(t => chip(t, 'neg')).join('')}</div>`;
}

function trackRow(t, extra = '') {
  const r = cur.st.ratings[t.id] || {};
  return `<div class="row" data-id="${esc(t.id)}">
    <div class="row-top">
      ${t.image ? `<img src="${esc(t.image)}" alt="">` : '<div class="noimg sm"></div>'}
      <div class="meta">
        <a class="t" href="${esc(t.url)}" target="_blank" rel="noopener">${esc(t.name)}</a>
        <div class="a">${esc(t.artist)}</div>
      </div>
      ${scoreButtons(r.score)}
    </div>
    ${extra}
    <details ${r.tags?.length || r.note ? 'open' : ''}>
      <summary>why</summary>
      ${tagChips(r.tags || [])}
      <input class="note" placeholder="your note (e.g. great sound but not enough solo)" value="${esc(r.note || '')}">
    </details>
  </div>`;
}

function bindRows(container, onScore) {
  container.addEventListener('click', e => {
    const row = e.target.closest('.row');
    if (!row) return;
    const id = row.dataset.id;
    const sb = e.target.closest('[data-score]');
    if (sb) {
      const n = +sb.dataset.score;
      const old = cur.st.ratings[id]?.score;
      setRating(id, { score: old === n ? null : n });
      row.querySelectorAll('[data-score]').forEach(b => b.classList.toggle('on', +b.dataset.score === cur.st.ratings[id].score));
      onScore?.(id, cur.st.ratings[id].score, row);
    }
    const tb = e.target.closest('[data-tag]');
    if (tb) {
      const cur_t = new Set(cur.st.ratings[id]?.tags || []);
      cur_t.has(tb.dataset.tag) ? cur_t.delete(tb.dataset.tag) : cur_t.add(tb.dataset.tag);
      setRating(id, { tags: [...cur_t] });
      tb.classList.toggle('on');
    }
  });
  container.addEventListener('change', e => {
    if (e.target.classList.contains('note')) setRating(e.target.closest('.row').dataset.id, { note: e.target.value.trim() });
  });
}

function renderRate() {
  const list = cur.tracks.filter(t => filter === 'all' || (filter === 'todo' ? cur.st.ratings[t.id]?.score == null : cur.st.ratings[t.id]?.score != null));
  $('#tab').innerHTML = `
  <div class="bar">
    <p class="muted">Rate each track 1–10 for how well it fits this playlist. The reason tags carry the most information for the model.</p>
    <select id="filter">
      <option value="all" ${filter === 'all' ? 'selected' : ''}>All</option>
      <option value="todo" ${filter === 'todo' ? 'selected' : ''}>Unrated</option>
      <option value="done" ${filter === 'done' ? 'selected' : ''}>Rated</option>
    </select>
  </div>
  <div id="rows">${list.map(t => trackRow(t)).join('') || '<p class="muted">No tracks in this filter.</p>'}</div>`;
  $('#filter').onchange = e => { filter = e.target.value; renderRate(); };
  bindRows($('#rows'), () => {
    const n = cur.tracks.filter(t => cur.st.ratings[t.id]?.score != null).length;
    $('.ws-head .muted').textContent = `${cur.tracks.length} tracks · ${n} rated`;
  });
}

function renderProfile() {
  $('#tab').innerHTML = `
  <section class="card">
    <h2>Taste profile</h2>
    <p class="muted">Claude writes this profile from your ratings and reasons. Edit it freely; suggestions follow this text.</p>
    <textarea id="profile" rows="12" placeholder="No profile yet.">${esc(cur.st.profile)}</textarea>
    <div class="actions">
      <button class="btn" id="btn-prof">Build profile from ratings</button>
      <button class="btn primary" id="btn-prof-save">Save</button>
    </div>
  </section>
  <section class="card">
    <h2>Reason tags</h2>
    <p class="muted">In your own words. Shared across all playlists.</p>
    <div class="tag-edit">
      <div><h3>Positive</h3><div class="chips">${tags.pos.map(t => `<span class="chip pos on">${esc(t)} <button data-del-pos="${esc(t)}">×</button></span>`).join('')}</div>
        <input id="new-pos" placeholder="new positive tag"></div>
      <div><h3>Negative</h3><div class="chips">${tags.neg.map(t => `<span class="chip neg on">${esc(t)} <button data-del-neg="${esc(t)}">×</button></span>`).join('')}</div>
        <input id="new-neg" placeholder="new negative tag"></div>
    </div>
  </section>`;
  $('#btn-prof-save').onclick = () => { cur.st.profile = $('#profile').value.trim(); persist(); toast('Profile saved'); };
  $('#btn-prof').onclick = () => guard(async () => {
    const rated = ratedList();
    if (rated.length < 5) throw new Error('Rate at least 5 tracks to build a profile.');
    $('#profile').value = 'Claude is writing the profile…';
    cur.st.profile = await C.profile(cfg(), rated, cur.name);
    persist();
    $('#profile').value = cur.st.profile;
    toast('Profile ready; review and edit as you like.');
  });
  const add = (kind, input) => {
    const v = input.value.trim();
    if (v && !tags[kind].includes(v)) { tags[kind].push(v); S.saveTags(tags); renderProfile(); }
  };
  $('#new-pos').onkeydown = e => e.key === 'Enter' && add('pos', e.target);
  $('#new-neg').onkeydown = e => e.key === 'Enter' && add('neg', e.target);
  $('#tab').querySelectorAll('[data-del-pos],[data-del-neg]').forEach(b => {
    b.onclick = () => {
      const kind = b.dataset.delPos ? 'pos' : 'neg';
      const v = b.dataset.delPos || b.dataset.delNeg;
      tags[kind] = tags[kind].filter(t => t !== v);
      S.saveTags(tags);
      renderProfile();
    };
  });
}

/* ---------- recommendations ---------- */

function knownNames() {
  return Object.values(cur.st.tracks).filter(t => t.name).slice(0, 250).map(t => `${t.artist} – ${t.name}`);
}

async function runRound(n, useLastfm) {
  const st = cur.st;
  const rated = ratedList();
  if (rated.filter(r => r.score >= 7).length < 3) throw new Error('First give at least 3 tracks a rating of 7 or more.');
  logText = '';

  if (!st.profile.trim()) {
    log('No taste profile yet, building it first…');
    st.profile = await C.profile(cfg(), rated, cur.name);
    persist();
  }

  const seeds = M.seedWeights(rated, n);
  log(`${seeds.length} seed tracks; candidates requested in proportion to their ratings.`);
  log('Claude is proposing candidates…');
  let cands = await C.candidates(cfg(), {
    profileText: st.profile,
    seeds,
    avoid: rated.filter(r => r.score <= 4).slice(0, 15),
    exclude: knownNames(),
    n,
  });
  log(`Claude proposed ${cands.length} candidates.`);

  if (useLastfm && settings.lastfmKey) {
    for (const s of seeds.slice(0, 5)) {
      const sim = await LF.similar(s.artist.split(',')[0], s.name, settings.lastfmKey, Math.max(3, s.count));
      cands.push(...sim);
    }
    log(`${cands.length} candidates including Last.fm.`);
  }

  const seen = new Set(Object.values(st.tracks).map(t => SP.norm(t.artist.split(',')[0]) + '|' + SP.norm(t.name)));
  cands = cands.filter(c => {
    const k = SP.norm(c.artist) + '|' + SP.norm(c.title);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  log(`Verifying ${cands.length} candidates on Spotify…`);
  const verified = [];
  const ids = new Set();
  let missed = 0;
  for (const c of cands) {
    const t = await SP.findTrack(c.title, c.artist);
    if (t && !st.tracks[t.id] && !ids.has(t.id)) {
      ids.add(t.id);
      verified.push({ ...c, ...t });
    } else if (!t) missed++;
    await sleep(120);
  }
  log(`${verified.length} verified; ${missed} dropped because they were not found on Spotify.`);

  if (settings.skipLiked || settings.skipPlayed) {
    if (!knownIds || knownIds.flags !== `${settings.skipLiked}|${settings.skipPlayed}`) {
      log('Reading your library and listening history (used only as a filter)…');
      knownIds = { liked: new Set(), played: new Set() };
      if (settings.skipLiked) knownIds.liked = await SP.savedTrackIds();
      if (settings.skipPlayed) knownIds.played = await SP.recentAndTopIds();
      knownIds.flags = `${settings.skipLiked}|${settings.skipPlayed}`;
    }
    const before = verified.length;
    for (let i = verified.length - 1; i >= 0; i--) {
      const id = verified[i].id;
      if ((settings.skipLiked && knownIds.liked.has(id)) || (settings.skipPlayed && knownIds.played.has(id))) verified.splice(i, 1);
    }
    if (before !== verified.length) log(`${before - verified.length} dropped as already known to you.`);
  }
  if (!verified.length) throw new Error('No new candidate left; review the profile or the ratings.');

  const feats = S.getFeatures();
  const needDesc = rated.filter(r => !feats[r.id]?.f);
  if (needDesc.length) {
    log(`Estimating features for ${needDesc.length} rated tracks…`);
    const d = await C.describe(cfg(), needDesc);
    for (const [id, v] of Object.entries(d)) feats[id] = { ...feats[id], ...v };
  }

  log('Claude is judging candidates against the profile…');
  const j = await C.judge(cfg(), verified, st.profile, rated);
  for (const c of verified) {
    if (j[c.id]) {
      c.fit = j[c.id].fit;
      c.why = j[c.id].why || c.why;
      feats[c.id] = { ...feats[c.id], f: j[c.id].f };
    }
  }

  if (settings.lastfmKey) {
    const needTags = [...rated, ...verified].filter(t => !feats[t.id]?.tags);
    if (needTags.length) log(`Fetching Last.fm tags for ${needTags.length} tracks…`);
    for (const t of needTags) {
      feats[t.id] = { ...feats[t.id], tags: await LF.topTags(t.artist.split(',')[0], t.name, settings.lastfmKey) };
      await sleep(80);
    }
  }
  S.saveFeatures(feats);

  const model = M.buildModel(rated, feats);
  if (model) log(`Model: ${model.n} rated tracks, ${model.tags} tags. Leave-one-out error ${model.mae.toFixed(2)} points (constant baseline ${model.base.toFixed(2)}).`);
  else log('The model needs at least 6 rated tracks; using Claude\'s judgement only for now.');

  const round = st.rounds.length + 1;
  st.candidates = verified.map(c => {
    const p = model ? model.predict(c.id) : null;
    const fit = c.fit ?? 5;
    return {
      id: c.id, uri: c.uri, name: c.name, artist: c.artist, image: c.image, url: c.url,
      seed: c.seed, why: c.why, source: c.source, explore: c.explore,
      fit, ml: p ? +p.pred.toFixed(2) : null,
      nearest: p ? `${p.nearest.artist} – ${p.nearest.name} (${p.nearest.score})` : '',
      final: +M.combine(fit, p ? p.pred : null, settings.alpha).toFixed(2),
      pick: false, round,
    };
  }).sort((a, b) => b.final - a.final).slice(0, Math.round(n * 1.2));
  st.lastModel = model ? { n: model.n, mae: model.mae, base: model.base } : null;
  persist();
  log('Done.');
}

function recRow(c) {
  const badges = [
    c.explore ? '<span class="badge explore">exploration</span>' : '',
    c.source === 'lastfm' ? '<span class="badge">Last.fm</span>' : '',
  ].join('');
  const extra = `<div class="rec-info">
    <span class="final" title="Combined score">${c.final.toFixed(1)}</span>
    <span class="muted sm">Claude ${c.fit}${c.ml != null ? ` · model ${c.ml.toFixed(1)}` : ''}</span>
    ${badges}
    <button class="btn ghost sm" data-queue title="Add to your Spotify queue">+ queue</button>
    <label class="pick"><input type="checkbox" data-pick ${c.pick ? 'checked' : ''}> pick</label>
    <div class="why">${esc(c.why)}</div>
    <div class="muted sm">${c.seed ? `seed: ${esc(c.seed)}` : ''}${c.nearest ? ` · nearest: ${esc(c.nearest)}` : ''}</div>
  </div>`;
  return trackRow(c, extra);
}

function renderRecs() {
  const st = cur.st;
  for (const c of st.candidates) if (!st.tracks[c.id]) st.tracks[c.id] = { ...c, inPlaylist: false };
  const picked = st.candidates.filter(c => c.pick).length;
  $('#tab').innerHTML = `
  <section class="card controls">
    <label>Candidates <input id="n" type="number" min="10" max="60" value="30"></label>
    <label class="grow">Claude ↔ model weight
      <input id="alpha" type="range" min="0" max="1" step="0.1" value="${settings.alpha}">
      <span class="muted sm" id="alpha-v">Claude ${Math.round(settings.alpha * 100)}% · model ${Math.round((1 - settings.alpha) * 100)}%</span>
    </label>
    <div class="checks">
      <label class="${settings.lastfmKey ? '' : 'disabled'}"><input type="checkbox" id="lf" ${settings.lastfmKey ? 'checked' : 'disabled'}> Last.fm candidates</label>
      <label title="Only used as a filter, never as a taste signal"><input type="checkbox" id="skip-liked" ${settings.skipLiked ? 'checked' : ''}> Skip my Liked Songs</label>
      <label title="Only used as a filter, never as a taste signal"><input type="checkbox" id="skip-played" ${settings.skipPlayed ? 'checked' : ''}> Skip recently played and top tracks</label>
    </div>
    <button class="btn primary" id="btn-run">New round</button>
  </section>
  <pre id="log" class="log" ${logText ? '' : 'hidden'}>${esc(logText)}</pre>
  ${st.candidates.length ? `
  <div class="bar">
    <p class="muted">Listen and rate the candidates; your ratings feed the next round. A rating of 7 or more ticks "pick" automatically.</p>
    <div class="bar-btns">
    <button class="btn" id="btn-queue-all" title="Queue unrated candidates in your active Spotify player">Queue unrated</button>
    <button class="btn spotify-out" id="btn-write" ${picked ? '' : 'disabled'}>Write picks to Spotify (${picked})</button>
    </div>
  </div>
  <div id="rows">${st.candidates.map(recRow).join('')}</div>` : '<p class="muted">No suggestions yet. Once you have rated enough tracks, press "New round".</p>'}`;

  $('#alpha').oninput = e => {
    settings.alpha = +e.target.value;
    S.saveSettings(settings);
    $('#alpha-v').textContent = `Claude ${Math.round(settings.alpha * 100)}% · model ${Math.round((1 - settings.alpha) * 100)}%`;
  };
  $('#alpha').onchange = () => {
    for (const c of st.candidates) c.final = +M.combine(c.fit, c.ml, settings.alpha).toFixed(2);
    st.candidates.sort((a, b) => b.final - a.final);
    persist();
    renderRecs();
  };
  const saveChecks = () => {
    settings.skipLiked = $('#skip-liked').checked;
    settings.skipPlayed = $('#skip-played').checked;
    S.saveSettings(settings);
  };
  $('#skip-liked').onchange = saveChecks;
  $('#skip-played').onchange = saveChecks;
  $('#btn-run').onclick = () => guard(async () => {
    const n = Math.min(60, Math.max(10, +$('#n').value || 30));
    await runRound(n, $('#lf').checked);
    renderRecs();
  });
  if (!st.candidates.length) return;

  const rows = $('#rows');
  bindRows(rows, (id, score, row) => {
    const c = st.candidates.find(x => x.id === id);
    if (!c || score == null) return;
    if (score >= 7) c.pick = true;
    if (score <= 4) c.pick = false;
    row.querySelector('[data-pick]').checked = c.pick;
    persist();
    updateWriteBtn();
  });
  rows.addEventListener('click', e => {
    const q = e.target.closest('[data-queue]');
    if (!q) return;
    const c = st.candidates.find(x => x.id === q.closest('.row').dataset.id);
    guard(async () => {
      await SP.queue(c.uri);
      q.textContent = 'queued';
      q.disabled = true;
    });
  });
  $('#btn-queue-all').onclick = () => guard(async () => {
    const todo = st.candidates.filter(c => st.ratings[c.id]?.score == null).slice(0, 20);
    if (!todo.length) throw new Error('Every candidate is already rated.');
    for (const c of todo) {
      await SP.queue(c.uri);
      await sleep(150);
    }
    toast(`${todo.length} tracks added to your Spotify queue.`);
  });
  rows.addEventListener('change', e => {
    if (!e.target.matches('[data-pick]')) return;
    const c = st.candidates.find(x => x.id === e.target.closest('.row').dataset.id);
    c.pick = e.target.checked;
    persist();
    updateWriteBtn();
  });
  $('#btn-write').onclick = writeToSpotify;
}

function updateWriteBtn() {
  const n = cur.st.candidates.filter(c => c.pick).length;
  const b = $('#btn-write');
  b.disabled = !n;
  b.textContent = `Write picks to Spotify (${n})`;
}

function writeToSpotify() {
  const st = cur.st;
  const picks = st.candidates.filter(c => c.pick);
  const round = st.rounds.length + 1;
  modal(`
    <h2>Write to Spotify</h2>
    <p>${picks.length} tracks will be written.</p>
    <label class="radio"><input type="radio" name="dest" value="new" checked> New private playlist</label>
    <input id="pl-name" value="${esc(`Human Taste · ${cur.name} · round ${round}`)}">
    <label class="radio"><input type="radio" name="dest" value="src"> Append to "${esc(cur.name)}"</label>
    <hr>
    <label class="radio"><input type="checkbox" id="o-flow" checked> Order by flow (smooth changes in energy, tempo and mood)</label>
    <label class="radio"><input type="checkbox" id="o-desc" checked> Put a taste-profile summary in the description <span class="muted sm">(new playlist only)</span></label>
    <label class="radio"><input type="checkbox" id="o-cover" checked> Generate a cover <span class="muted sm">(new playlist only)</span></label>`,
  async root => {
    const dest = root.querySelector('input[name=dest]:checked').value;
    const feats = S.getFeatures();
    const ordered = root.querySelector('#o-flow').checked ? X.flowOrder(picks, feats) : picks;
    const uris = ordered.map(c => c.uri);
    let target = cur.id;
    if (dest === 'new') {
      const name = root.querySelector('#pl-name').value.trim() || `Human Taste · round ${round}`;
      const desc = root.querySelector('#o-desc').checked && st.profile
        ? X.description(st.profile, cur.name, round)
        : `Human Taste picks for "${cur.name}", round ${round}.`;
      const p = await SP.createPlaylist(name, desc);
      target = p.id;
      await SP.addTracks(target, uris);
      if (root.querySelector('#o-cover').checked) {
        try {
          await SP.uploadCover(target, X.makeCover(name, round, ordered, feats));
        } catch (err) {
          toast('Playlist written, but the cover upload failed: ' + err.message, 'err');
        }
      }
    } else {
      await SP.addTracks(target, uris);
    }
    const ratedCands = st.candidates.filter(c => st.ratings[c.id]?.score != null);
    st.rounds.push({
      n: round,
      date: new Date().toISOString(),
      shown: st.candidates.length,
      picked: picks.length,
      rated: ratedCands.length,
      avg: ratedCands.length ? ratedCands.reduce((s, c) => s + st.ratings[c.id].score, 0) / ratedCands.length : null,
      target,
      dest,
      mae: st.lastModel?.mae ?? null,
    });
    if (dest === 'src') for (const c of picks) st.tracks[c.id] = { ...st.tracks[c.id], inPlaylist: true };
    persist();
    toast(`${picks.length} tracks written to Spotify.`);
    if (dest === 'src') await openPlaylist({ id: cur.id, name: cur.name, images: cur.image ? [{ url: cur.image }] : [] });
    else renderWorkspace();
  }, 'Write');
}

/* ---------- history ---------- */

function renderHistory() {
  const st = cur.st;
  const rated = ratedList();
  const model = M.buildModel(rated, S.getFeatures());
  $('#tab').innerHTML = `
  <section class="card">
    <h2>Model</h2>
    ${model
      ? `<p>Leave-one-out error on ${model.n} rated tracks: <b>${model.mae.toFixed(2)}</b> points. A constant guess (always the mean) scores ${model.base.toFixed(2)}. The bigger the gap, the better the model captures your taste.</p>`
      : '<p class="muted">The model needs at least 6 rated tracks with estimated features. It shows up here after the first round.</p>'}
  </section>
  <section class="card">
    <h2>Rounds</h2>
    ${st.rounds.length ? `<table><thead><tr><th>Round</th><th>Date</th><th>Shown</th><th>Rated</th><th>Avg rating</th><th>Picked</th><th>Keep rate</th></tr></thead><tbody>
      ${st.rounds.map(r => `<tr><td>${r.n}</td><td>${new Date(r.date).toLocaleDateString()}</td><td>${r.shown}</td><td>${r.rated}</td>
        <td>${r.avg != null ? r.avg.toFixed(1) : '–'}</td><td>${r.picked}</td><td>${r.rated ? Math.round(100 * r.picked / r.rated) + '%' : '–'}</td></tr>`).join('')}
    </tbody></table>` : '<p class="muted">No round written to Spotify yet.</p>'}
  </section>
  <section class="card">
    <h2>Data</h2>
    <p class="muted">Ratings, profiles and features live in this browser. Export them to back up or move to another device. Keys are never written to the file.</p>
    <div class="actions">
      <button class="btn" id="btn-exp">Export (JSON)</button>
      <label class="btn">Import<input type="file" id="imp" accept=".json" hidden></label>
      <button class="btn danger" id="btn-wipe">Delete all data</button>
    </div>
  </section>`;
  $('#btn-exp').onclick = () => {
    const blob = new Blob([JSON.stringify(S.exportAll(), null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `human-taste-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $('#imp').onchange = async e => {
    try {
      S.importAll(JSON.parse(await e.target.files[0].text()));
      tags = S.getTags();
      cur.st = S.getPlaylistState(cur.id);
      toast('Imported.');
      renderWorkspace();
    } catch (err) {
      toast(err.message, 'err');
    }
  };
  $('#btn-wipe').onclick = () => modal('<h2>Are you sure?</h2><p>Ratings, profiles and suggestions for all playlists will be deleted. Settings are kept.</p>', () => {
    S.wipeData();
    tags = S.getTags();
    cur.st = S.getPlaylistState(cur.id);
    renderWorkspace();
  }, 'Delete');
}

/* ---------- boot ---------- */

document.addEventListener('click', e => {
  if (e.target.closest('#btn-home')) guard(renderHome);
  if (e.target.closest('#btn-logout')) { SP.logout(); renderLogin(); }
  if (e.target.closest('#btn-settings')) openSettings();
});

async function init() {
  settings = S.getSettings();
  if (!settings.clientId) return renderSetup();
  SP.setClientId(settings.clientId);
  await guard(async () => {
    if (await SP.handleRedirect()) toast('Spotify connected.');
    if (SP.needsReconsent()) {
      SP.logout();
      toast('This version needs a few more Spotify permissions (playback queue, library, cover upload). Please connect again.');
    }
    if (!SP.hasToken()) return renderLogin();
    user = await SP.me();
    await renderHome();
  });
  if (!user && !main.innerHTML.trim()) renderLogin();
}

init();
