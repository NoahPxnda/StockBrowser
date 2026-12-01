// The cover framing tool (drag to centre, slider or wheel to zoom) used by the crop dialog and "Use as cover".
// app.js creates it once with the panel's helpers.
window.StockCoverEdit = function createCoverEdit({ h }) {
    // The framing tool (chunk 221): a square frame over a picture; drag to move, slider to zoom.
    // Returns a controller; `load(src)` swaps the picture (every cover source lands in the same frame).
    const FRAME = 248, GROUND = '#0f0f10';
    function frameEditor(host, onChange) {
        const img = new Image(), S = FRAME;
        let z = 1, cx = 0, cy = 0, ready = false, touched = false;
        const picture = size => {
            const n = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
            n.setAttribute('class', 'ico'); n.setAttribute('aria-hidden', 'true'); n.style.cssText = `width:${size}px;height:${size}px`;
            use.setAttribute('href', '#i-image'); n.append(use);
            return n;
        };
        const ghostImg = h('img', { alt: '', draggable: 'false' }), clipImg = h('img', { alt: '', draggable: 'false' });
        const clip = h('div', { class: 'ce-clip' }, clipImg);
        const zoom = h('input', { type: 'range', class: 'zr', min: '1', max: '4', step: '0.01', value: '1', 'aria-label': 'Zoom' });
        const el = h('div', { class: 'ce-wrap' },
            h('div', { class: 'ce', role: 'img', 'aria-label': 'Cover, drag to move' }, h('div', { class: 'ce-ghost' }, ghostImg), clip, h('div', { class: 'ce-frame' })),
            h('div', { class: 'zoom', role: 'group', 'aria-label': 'Zoom' }, picture(12), zoom, picture(18)));
        const base = () => S / Math.min(img.width, img.height);
        const clamp = () => {
            const sc = base() * z;
            for (const [dim, set] of [[img.width, v => { cx = v; }], [img.height, v => { cy = v; }]]) {
                const half = S / (2 * sc), cur = dim === img.width ? cx : cy;
                set(dim * sc <= S ? dim / 2 : Math.min(Math.max(cur, half), dim - half));
            }
        };
        const paint = () => {
            if (!ready) return;
            clamp();
            const sc = base() * z, left = S / 2 - cx * sc, top = S / 2 - cy * sc;
            for (const [node, o] of [[clipImg, 0], [ghostImg, 24]]) node.style.cssText = `left:${left + o}px;top:${top + o}px;width:${img.width * sc}px;height:${img.height * sc}px`;
            onChange?.();
        };
        const reset = () => { z = 1; zoom.value = '1'; cx = img.width / 2; cy = img.height / 2; touched = false; paint(); };
        let drag = null;
        clip.onpointerdown = e => { drag = { x: e.clientX, y: e.clientY }; clip.setPointerCapture?.(e.pointerId); };
        clip.onpointermove = e => {
            if (!drag) return;
            const k = 1 / (base() * z) * (S / (clip.getBoundingClientRect().width || S));
            cx -= (e.clientX - drag.x) * k; cy -= (e.clientY - drag.y) * k; drag = { x: e.clientX, y: e.clientY }; touched = true; paint();
        };
        clip.onpointerup = clip.onpointercancel = () => { drag = null; };
        zoom.oninput = () => { z = Number(zoom.value); touched = true; paint(); };
        clip.addEventListener('wheel', e => {
            e.preventDefault();
            zoom.value = String(Math.min(4, Math.max(1, z - e.deltaY / 500)));
            zoom.oninput();
        }, { passive: false });
        const ctl = {
            el,
            async load(src) {
                await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('That picture could not be opened.')); img.src = src; });
                clipImg.src = ghostImg.src = src; ready = true; reset();
            },
            reset,
            changed: () => touched,
            // The visible square, small: the crop dialog's preview.
            draw(canvas) {
                const c = canvas.getContext('2d'), k = canvas.width / S, sc = base() * z * k;
                c.fillStyle = GROUND; c.fillRect(0, 0, canvas.width, canvas.height);
                c.drawImage(img, canvas.width / 2 - cx * sc, canvas.height / 2 - cy * sc, img.width * sc, img.height * sc);
            },
            toDataURL() {
                const out = document.createElement('canvas'), size = Math.min(800, Math.round(Math.min(img.width, img.height) / z));
                out.width = out.height = Math.max(64, size);
                const c = out.getContext('2d'), k = out.width / S, sc = base() * z * k;
                c.fillStyle = GROUND; c.fillRect(0, 0, out.width, out.width);
                c.drawImage(img, out.width / 2 - cx * sc, out.width / 2 - cy * sc, img.width * sc, img.height * sc);
                return out.toDataURL('image/jpeg', 0.92);
            },
        };
        host?.append(el);
        return ctl;
    }

    return { frameEditor };
};
