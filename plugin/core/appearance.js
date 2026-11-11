'use strict';
// Appearance settings → CSS values (Settings → Appearance). Pure: app.js applies the result.
// Empty / default choices return no override, so the stock look is untouched.

const HEX = /^#[0-9a-f]{6}$/i;
const TONES = {
    warm: { bg: '#1c1917', panel: '#262220', panel2: '#302b28', line: '#3a3430' },
    slate: { bg: '#15181d', panel: '#1e232a', panel2: '#272d36', line: '#303843' },
};
const PLAYHEAD_STYLES = ['line', 'glow', 'capsule'];

const channel = c => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };

// Main colour → the accent tokens. Dark text on light colours, white on dark ones. Bad input → null.
function derive(hex) {
    if (typeof hex !== 'string' || !HEX.test(hex.trim())) return null;
    const h = hex.trim().toLowerCase();
    const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const lum = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    const a = al => `rgba(${r},${g},${b},${al})`;
    return { accent: h, accentText: lum > 0.35 ? '#1a0d06' : '#ffffff', tint: a(0.16), edge: a(0.6), ring: a(0.28) };
}

const tone = name => TONES[name] || null;

// Every setting → what to paint: CSS variables to set (the rest are cleared) and the data-* attributes.
function appearance(s) {
    const vars = {};
    const d = derive(s.accent);
    if (d) Object.assign(vars, { '--accent': d.accent, '--accent-text': d.accentText, '--accent-tint': d.tint, '--accent-edge': d.edge, '--accent-ring': d.ring });
    const t = tone(s.panelTone);
    if (t) Object.assign(vars, { '--bg': t.bg, '--panel': t.panel, '--panel-2': t.panel2, '--line': t.line });
    const ph = derive(s.playheadColor);
    if (ph) vars['--ph-color'] = ph.accent;
    const w = Math.round(Number(s.playheadWidth));
    if (w >= 1 && w <= 6 && w !== 2) vars['--ph-w'] = w + 'px';
    const r = Math.round(Number(s.cardRound));
    if (r >= 4 && r <= 18 && r !== 10) vars['--r-card'] = r + 'px';
    return { vars, playhead: PLAYHEAD_STYLES.includes(s.playheadStyle) ? s.playheadStyle : 'line' };
}

const KEYS = ['accent', 'playheadColor', 'playheadStyle', 'playheadWidth', 'panelTone', 'cardRound'];
const DEFAULTS = { accent: '', playheadColor: '', playheadStyle: 'line', playheadWidth: 2, panelTone: 'charcoal', cardRound: 10 };
const api = { derive, DEFAULTS, tone, appearance, KEYS, TONES };
if (typeof module !== 'undefined') module.exports = api;
else window.StockAppearance = api;
