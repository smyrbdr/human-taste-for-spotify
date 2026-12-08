// Small taste model trained on the user's own ratings.
// Features: Claude descriptors (a stand-in for the retired audio features)
// plus optional Last.fm tags as tf-idf. Predictor: weighted kNN regression.

export const DIMS = ['energy', 'tempo', 'night', 'melancholy', 'solo', 'rhythm', 'groove', 'acoustic', 'vocal', 'jazz'];

export const DIM_LABELS = {
  energy: 'energy', tempo: 'tempo', night: 'night feel', melancholy: 'melancholy', solo: 'solo',
  rhythm: 'rhythm', groove: 'groove', acoustic: 'acoustic', vocal: 'vocal', jazz: 'jazz',
};

export function seedWeights(rated, total, maxSeeds = 15) {
  const seeds = rated.filter(r => r.score >= 7).sort((a, b) => b.score - a.score).slice(0, maxSeeds);
  const wsum = seeds.reduce((s, r) => s + (r.score - 6), 0) || 1;
  return seeds.map(r => ({ ...r, count: Math.max(1, Math.round(total * (r.score - 6) / wsum)) }));
}

function tagVocab(tagLists, size) {
  const df = new Map();
  for (const tags of tagLists) for (const [t] of tags) df.set(t, (df.get(t) || 0) + 1);
  const n = tagLists.length;
  return [...df.entries()]
    .filter(([, d]) => d >= 2 && d < n)
    .sort((a, b) => b[1] - a[1])
    .slice(0, size)
    .map(([t, d]) => ({ t, idf: Math.log((1 + n) / (1 + d)) + 1 }));
}

function tagVec(tags, vocab) {
  const m = new Map(tags);
  const v = vocab.map(({ t, idf }) => ((m.get(t) || 0) / 100) * idf);
  const len = Math.hypot(...v) || 1;
  return v.map(x => (x / len) * 0.6);
}

const cos = (a, b) => {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
};

export function buildModel(rated, features) {
  const docs = rated.filter(r => features[r.id]?.f);
  if (docs.length < 6) return null;

  const vocab = tagVocab(docs.map(d => features[d.id].tags || []), 60);
  const raw = id => [
    ...DIMS.map(k => features[id]?.f?.[k] ?? 0.5),
    ...tagVec(features[id]?.tags || [], vocab),
  ];

  const X = docs.map(d => raw(d.id));
  const m = X[0].length;
  const mu = Array(m).fill(0), sd = Array(m).fill(0);
  X.forEach(r => r.forEach((x, j) => { mu[j] += x / X.length; }));
  X.forEach(r => r.forEach((x, j) => { sd[j] += (x - mu[j]) ** 2 / X.length; }));
  for (let j = 0; j < m; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  const z = v => v.map((x, j) => (x - mu[j]) / sd[j]);
  const Z = X.map(z);
  const y = docs.map(d => d.score);
  const k = Math.min(7, docs.length - 1);

  function knn(v, skip = -1) {
    const sims = Z.map((r, i) => [i === skip ? -Infinity : cos(v, r), i]).sort((a, b) => b[0] - a[0]).slice(0, k);
    let ws = 0, s = 0;
    for (const [sim, i] of sims) {
      const w = Math.max(sim, 0) ** 2 + 1e-6;
      ws += w; s += w * y[i];
    }
    const [bestSim, best] = sims[0];
    return { pred: s / ws, nearest: docs[best], sim: bestSim };
  }

  const meanY = y.reduce((a, b) => a + b, 0) / y.length;
  const mae = y.reduce((s, yi, i) => s + Math.abs(knn(Z[i], i).pred - yi), 0) / y.length;
  const base = y.reduce((s, yi) => s + Math.abs(meanY - yi), 0) / y.length;

  return {
    n: docs.length,
    tags: vocab.length,
    mae,
    base,
    predict: id => (features[id]?.f ? knn(z(raw(id))) : null),
  };
}

export function combine(fit, ml, alpha) {
  if (ml == null) return fit;
  return alpha * fit + (1 - alpha) * ml;
}
