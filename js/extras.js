// Flow ordering, playlist description and generated cover art.

const FLOW_DIMS = ['energy', 'tempo', 'night', 'melancholy', 'groove'];

const vec = (id, feats) => FLOW_DIMS.map(k => feats[id]?.f?.[k] ?? 0.5);
const dist = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));

// Greedy nearest-neighbour path from the gentlest track, then a light 2-opt pass,
// so neighbouring tracks change mood smoothly.
export function flowOrder(tracks, feats) {
  if (tracks.length < 3) return [...tracks];
  const pts = tracks.map(t => vec(t.id, feats));
  const left = new Set(tracks.map((_, i) => i));
  let cur = [...left].sort((a, b) => (pts[a][0] + pts[a][1]) - (pts[b][0] + pts[b][1]))[0];
  const path = [cur];
  left.delete(cur);
  while (left.size) {
    let best = null, bd = Infinity;
    for (const i of left) {
      const d = dist(pts[cur], pts[i]);
      if (d < bd) { bd = d; best = i; }
    }
    path.push(best);
    left.delete(best);
    cur = best;
  }
  const len = p => p.slice(1).reduce((s, x, i) => s + dist(pts[p[i]], pts[x]), 0);
  let improved = true, rounds = 0;
  while (improved && rounds++ < 20) {
    improved = false;
    for (let i = 1; i < path.length - 2; i++) {
      for (let j = i + 1; j < path.length - 1; j++) {
        const cand = [...path.slice(0, i), ...path.slice(i, j + 1).reverse(), ...path.slice(j + 1)];
        if (len(cand) < len(path) - 1e-9) { path.splice(0, path.length, ...cand); improved = true; }
      }
    }
  }
  return path.map(i => tracks[i]);
}

export function description(profile, playlistName, round) {
  const head = `Human Taste picks for "${playlistName}", round ${round}. `;
  const wants = (profile.match(/Wants:\s*([\s\S]*?)(?:\n\s*\n|Avoids:|$)/i) || [])[1] || profile;
  const body = wants.replace(/^[\s\-•*]+/gm, '').replace(/\s*\n\s*/g, ' · ').replace(/\s+/g, ' ').trim();
  const text = (head + body).replace(/[<>]/g, '');
  return text.length > 300 ? text.slice(0, 297).replace(/\s\S*$/, '') + '…' : text;
}

// 640x640 JPEG: one band per track; height = energy, hue = night feel, lightness = solo weight.
export function makeCover(title, round, tracks, feats) {
  const S = 640;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#0f1312';
  g.fillRect(0, 0, S, S);

  const n = Math.max(tracks.length, 1);
  const w = (S - 80) / n;
  tracks.forEach((t, i) => {
    const f = feats[t.id]?.f || {};
    const energy = f.energy ?? 0.5, night = f.night ?? 0.5, solo = f.solo ?? 0.5;
    const h = 120 + energy * 260;
    const hue = 150 + night * 40;
    const light = 34 + solo * 26;
    g.fillStyle = `hsl(${hue}, 55%, ${light}%)`;
    const x = 40 + i * w;
    g.globalAlpha = 0.9;
    g.fillRect(x + w * 0.12, 470 - h, w * 0.76, h);
  });
  g.globalAlpha = 1;

  g.fillStyle = '#2fa37a';
  g.fillRect(40, 500, S - 80, 3);
  g.fillStyle = '#ecf2ef';
  g.font = '600 34px system-ui, sans-serif';
  const words = title.split(' ');
  let line = '', y = 556;
  for (const word of words) {
    if (g.measureText(line + word).width > S - 80 && line) {
      g.fillText(line.trim(), 40, y);
      line = '';
      y += 40;
      if (y > 600) break;
    }
    line += word + ' ';
  }
  if (y <= 600) g.fillText(line.trim(), 40, y);
  g.fillStyle = '#94a59f';
  g.font = '20px system-ui, sans-serif';
  g.fillText(`human taste · round ${round}`, 40, 60);

  let q = 0.9, url = c.toDataURL('image/jpeg', q);
  while (url.length * 0.75 > 250_000 && q > 0.4) { q -= 0.1; url = c.toDataURL('image/jpeg', q); }
  return url.split(',')[1];
}
