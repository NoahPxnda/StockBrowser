// Picks tags from how close a file's embedding is to each label's embedding (CLIP / CLAP).
// Used by the panel's model worker and by the tests; no model code in here.

function normalize(v) {
    let n = 0;
    for (let i = 0; i < v.length; i++) n += v[i] * v[i];
    n = Math.sqrt(n) || 1;
    const out = new Float32Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
    return out;
}

function dot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
}

// sims: cosine similarity per label. scale: the model's logit scale (CLIP 100).
// A label is kept when it's likely on its own (minP) and not far behind the best one (rel),
// at most `max` of them; the best one is always kept unless even it is a guess (floor).
function pickTags(sims, names, { scale = 100, max = 5, minP = 0.06, rel = 0.25, floor = 0.02 } = {}) {
    const top = Math.max(...sims);
    const exps = sims.map(s => Math.exp((s - top) * scale));
    const sum = exps.reduce((a, b) => a + b, 0);
    const ranked = exps.map((e, i) => ({ name: names[i], p: e / sum })).sort((a, b) => b.p - a.p);
    if (!ranked.length || ranked[0].p < floor) return [];
    const best = ranked[0].p;
    const standsOut = 1.5 / ranked.length; // a few labels all about the same: only the best one
    return ranked.filter((r, i) => i === 0 || (r.p >= minP && r.p >= standsOut && r.p >= best * rel)).slice(0, max).map(r => r.name);
}

// How sure the best label is (0..1): its share of the softmax. Below ~0.35 the model is guessing.
function topP(sims, scale = 100) {
    if (!sims.length) return 0;
    const top = Math.max(...sims);
    const exps = sims.map(s => Math.exp((s - top) * scale));
    return 1 / exps.reduce((a, b) => a + b, 0);
}

module.exports = { normalize, dot, pickTags, topP };
