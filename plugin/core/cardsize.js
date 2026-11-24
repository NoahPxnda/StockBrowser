// Result size steps (XS..XL) for the results grid. Pure, so the panel page loads it as a plain
// script (window.StockCardSize) and the tests require() it.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockCardSize = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const LABELS = ['XS', 'S', 'M', 'L', 'XL'];
    const DEFAULT_STEP = 2;
    const GAPS = [6, 8, 14, 16, 20];
    const COVERS = [48, 56, 64, 80, 96];
    // Library album covers (chunk 217 bands); M is the board's 132 px.
    const ALBUM_COVERS = [96, 112, 132, 160, 196];
    const STEPS = {
        visual: { min: [140, 180, 232, 320, 440], gap: GAPS, cover: [96, 96, 96, 96, 96] },
        audio: { min: [170, 200, 214, 300, 400], gap: GAPS, cover: COVERS },
        music: { min: [150, 175, 200, 260, 340], gap: GAPS, cover: COVERS },
    };

    function groupOf(kind) {
        return kind === 'audio' || kind === 'sound' ? 'audio' : kind === 'music' ? 'music' : 'visual';
    }

    function clampStep(n) {
        const v = Math.round(Number(n));
        if (!Number.isFinite(v) || n === null || n === '' || typeof n === 'boolean') return DEFAULT_STEP;
        return Math.max(0, Math.min(4, v));
    }

    function stepFor(prefs, key) { return clampStep(prefs && prefs[key]); }

    function withStep(prefs, key, step) {
        return Object.assign({}, prefs || {}, { [key]: clampStep(step) });
    }

    function vars(key, step) {
        const g = STEPS[groupOf(key)];
        const s = clampStep(step);
        return { '--card-min': g.min[s] + 'px', '--grid-gap': g.gap[s] + 'px', '--group-cover': g.cover[s] + 'px', '--cover': ALBUM_COVERS[s] + 'px' };
    }

    // -> +1 | -1 | 'reset' | null
    function keyStep(e) {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
        if (e.key === '=' || e.key === '+' || e.code === 'NumpadAdd') return 1;
        if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') return -1;
        if (e.key === '0' || e.code === 'Numpad0') return 'reset';
        return null;
    }

    // st = { acc, lastStepAt, lastEventAt }. Wheel up = bigger. One step per notch; touchpads don't race.
    function wheel(st, e) {
        let { acc = 0, lastStepAt = -Infinity, lastEventAt = -Infinity } = st || {};
        const dy = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1);
        if (e.now - lastEventAt > 250) acc = 0;
        acc += dy;
        let step = 0;
        if (Math.abs(acc) >= 100 && e.now - lastStepAt >= 120) {
            step = acc < 0 ? 1 : -1;
            acc = 0;
            lastStepAt = e.now;
        }
        return { st: { acc, lastStepAt, lastEventAt: e.now }, step };
    }

    return { LABELS, DEFAULT_STEP, STEPS, groupOf, clampStep, stepFor, withStep, vars, keyStep, wheel };
});
