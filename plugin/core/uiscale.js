'use strict';
// Interface scale for the panel window (chunk 48). Pure: no Electron import.
// All inputs are device-independent pixels (DIP), never the renderer's devicePixelRatio,
// because page zoom changes that and would feed back into the result.

const MODES = ['auto', 'smaller', 'larger', 'fixed'];

/** Linear interpolation over sorted [x, y] points, clamped at both ends. */
function lerp(x, points) {
    if (x <= points[0][0]) return points[0][1];
    const last = points[points.length - 1];
    if (x >= last[0]) return last[1];
    for (let i = 1; i < points.length; i++) {
        const [x1, y1] = points[i];
        if (x <= x1) {
            const [x0, y0] = points[i - 1];
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
        }
    }
    return last[1];
}

const SCREEN = [[800, 0.95], [1080, 1.0], [1440, 1.1], [2160, 1.25]];
const PANEL_W = [[640, 0.9], [1000, 1.0]];
const PANEL_H = [[520, 0.9], [720, 1.0]];

/** Zoom factor (0.8 to 1.5, 5% steps) for a display height and panel content size. */
function uiScale({ displayHeightDip, contentW, contentH, mode }) {
    if (mode === 'fixed') return 1;
    const auto = lerp(displayHeightDip, SCREEN) * Math.min(lerp(contentW, PANEL_W), lerp(contentH, PANEL_H));
    const x = mode === 'smaller' ? auto * 0.88 : mode === 'larger' ? auto * 1.15 : auto;
    return Math.min(1.5, Math.max(0.8, Math.round(x * 20) / 20));
}

module.exports = { uiScale, MODES };
