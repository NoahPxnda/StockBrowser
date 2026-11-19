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

// Preset swatches for the main and playhead colours (first = the stock orange).
const PRESETS = ['#e0703c', '#e5484d', '#e5a23c', '#4cae6a', '#2fa7a0', '#4c8be0', '#8b6be0', '#d65fa0'];
const dist = (a, b) => [1, 3, 5].reduce((n, i) => n + (parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) ** 2, 0);
// Any saved colour → the closest preset ('' and bad input stay '').
function nearestPreset(hex) {
    const d = derive(hex);
    return d ? PRESETS.reduce((best, p) => (dist(d.accent, p) < dist(d.accent, best) ? p : best)) : '';
}

// Style choices shown as small preview images (inline SVG, drawn in the current theme colours).
const CHOICES = { panelTone: ['charcoal', 'warm', 'slate'], playheadStyle: PLAYHEAD_STYLES, libraryView: ['current', 'rail', 'inline'] };
const TONE_FILL = { charcoal: { bg: '#18181a', panel: '#212124', line: '#313137' }, warm: TONES.warm, slate: TONES.slate };
const svg = body => `<svg viewBox="0 0 64 40" aria-hidden="true">${body}</svg>`;
const box = (x, y, w, h, f = 'var(--panel-2)') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="${f}"/>`;
function preview(name, value) {
    if (name === 'panelTone') {
        const t = TONE_FILL[value] || TONE_FILL.charcoal;
        return svg(`<rect width="64" height="40" fill="${t.bg}"/><rect x="6" y="6" width="52" height="28" rx="3" fill="${t.panel}" stroke="${t.line}"/><rect x="12" y="12" width="24" height="4" rx="2" fill="${t.line}"/><rect x="12" y="20" width="40" height="4" rx="2" fill="${t.line}"/>`);
    }
    if (name === 'playheadStyle') {
        const bar = box(4, 17, 56, 6, 'var(--panel-2)');
        if (value === 'glow') return svg(`${bar}<rect class="ph-halo" x="28" y="4" width="8" height="32" fill="var(--accent)" opacity=".3"/><rect class="ph-mark" x="31" y="4" width="2" height="32" fill="var(--accent)"/>`);
        if (value === 'capsule') return svg(`${bar}<rect class="ph-mark ph-capsule" x="29" y="4" width="6" height="32" rx="3" fill="var(--accent)"/>`);
        return svg(`${bar}<rect class="ph-mark" x="31" y="4" width="2" height="32" fill="var(--accent)"/>`);
    }
    const cards = (x, y, c, r) => Array.from({ length: c * r }, (_, i) => box(x + (i % c) * 14, y + Math.floor(i / c) * 14, 12, 12)).join('');
    if (value === 'rail') return svg(`${box(3, 3, 16, 34, 'var(--panel)')}${box(5, 6, 12, 4, 'var(--accent)')}${box(5, 13, 12, 4)}${box(5, 20, 12, 4)}${cards(23, 5, 3, 2)}`);
    if (value === 'inline') return svg(`${box(4, 4, 56, 6, 'var(--accent)')}${cards(4, 13, 4, 1)}${box(4, 29, 56, 6, 'var(--accent)')}`);
    return svg(cards(5, 5, 4, 2));
}

const tone = name => TONES[name] || null;

// Every setting → what to paint: CSS variables to set (the rest are cleared) and the data-* attributes.
function appearance(s) {
    const vars = {};
    const d = derive(s.accent);
    if (d) Object.assign(vars, { '--accent': d.accent, '--accent-text': d.accentText, '--accent-tint': d.tint, '--accent-edge': d.edge, '--accent-ring': d.ring });
    const t = tone(s.panelTone);
    if (t) Object.assign(vars, { '--bg': t.bg, '--panel': t.panel, '--panel-2': t.panel2, '--line': t.line,
        '--field-bg': t.bg, '--btn-bg': t.panel2, '--btn-bg-hover': t.line });
    const ph = derive(s.playheadColor);
    if (ph) vars['--ph-color'] = ph.accent;
    const w = Math.round(Number(s.playheadWidth));
    if (w >= 1 && w <= 6 && w !== 2) vars['--ph-w'] = w + 'px';
    const r = Math.round(Number(s.cardRound));
    if (r >= 4 && r <= 18 && r !== 10) vars['--r-card'] = r + 'px';
    return { vars, playhead: PLAYHEAD_STYLES.includes(s.playheadStyle) ? s.playheadStyle : 'line' };
}

// Sparse choices preserve existing groups until their presentation is explicitly edited.
const GROUP_DEFAULTS = Object.fromEntries(['regular', 'franchise', 'album'].map(type => [type, { artwork: 'cover', size: 'comfortable', details: true }]));
function mergeGroupAppearance(current, patch) {
    const object = value => value && typeof value === 'object' && !Array.isArray(value);
    if (!object(patch)) throw new Error('Invalid group appearance');
    const result = { ...current };
    for (const [type, fields] of Object.entries(patch)) {
        if (!Object.hasOwn(GROUP_DEFAULTS, type) || !object(fields)) throw new Error('Invalid group appearance');
        for (const [key, value] of Object.entries(fields)) {
            if (!(key === 'artwork' && ['cover', 'collage', 'folder'].includes(value))
                && !(key === 'size' && ['comfortable', 'compact'].includes(value))
                && !(key === 'details' && typeof value === 'boolean')) throw new Error('Invalid group appearance');
        }
        result[type] = { ...result[type], ...fields };
    }
    return result;
}
function groupType(item) {
    if (!item?.playlist?.folder) return null;
    if (item.group?.type === 'album' || item.playlist.folder === 'album') return 'album';
    return item.group?.type === 'franchise' || item.playlist.folder === 'franchise' || item.group?.franchise ? 'franchise' : 'regular';
}
function groupChoices(settings, type) {
    const saved = settings.groupAppearance?.[type] || {};
    return { artwork: ['cover', 'collage', 'folder'].includes(saved.artwork) ? saved.artwork : 'cover',
        size: saved.size === 'compact' ? 'compact' : 'comfortable', details: saved.details !== false };
}
function groupPresentation(item, settings, children = []) {
    const type = groupType(item);
    if (!type) return null;
    const choice = groupChoices(settings, type);
    const cover = item.localThumb || item.thumb;
    const images = choice.artwork === 'folder' ? [] : choice.artwork === 'cover' ? (cover ? [cover] : [])
        : [...children].sort((a, b) => { // the franchise's own collage picks lead, the rest keep the stable order
            const pa = item.group?.collage?.indexOf(a.group?.id) ?? -1, pb = item.group?.collage?.indexOf(b.group?.id) ?? -1;
            return (pa < 0 ? Infinity : pa) - (pb < 0 ? Infinity : pb) || String(a.key).localeCompare(String(b.key));
        }).map(child => child.localThumb || child.thumb).filter(Boolean).filter((src, i, all) => all.indexOf(src) === i).slice(0, 4);
    return { ...choice, type, artwork: images.length ? choice.artwork : 'folder', images, explicit: !!settings.groupAppearance?.[type] };
}

const KEYS = ['accent', 'playheadColor', 'playheadStyle', 'playheadWidth', 'panelTone', 'cardRound', 'groupAppearance', 'musicLayout', 'albumTracks', 'libraryView', 'showResultCount', 'tagsOnCards', 'showUngroupedPanel', 'focusGlow'];
const DEFAULTS = { accent: '', playheadColor: '', playheadStyle: 'line', playheadWidth: 2, panelTone: 'charcoal', cardRound: 10, groupAppearance: GROUP_DEFAULTS, musicLayout: 'list', albumTracks: 'list', libraryView: 'current', showResultCount: true, tagsOnCards: false, showUngroupedPanel: true, focusGlow: false };
const api = { GROUP_DEFAULTS, mergeGroupAppearance, groupType, groupChoices, groupPresentation, PRESETS, nearestPreset, CHOICES, preview, derive, DEFAULTS, tone, appearance, KEYS, TONES };
if (typeof module !== 'undefined') module.exports = api;
else window.StockAppearance = api;
