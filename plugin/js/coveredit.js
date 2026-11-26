// The cover editor (drag to centre, slider to zoom) and the "Find covers online" choices for an album / series card.
// app.js creates it once with the panel's helpers.
window.StockCoverEdit = function createCoverEdit({ api, $, h, toast, settings = () => ({}) }) {
    // The framing tool (chunk 221): a square frame over a picture; drag to move, slider to zoom, Fill / Fit / Reset.
    // Returns a controller; `load(src)` swaps the picture (every cover source lands in the same frame).
    const FRAME = 248, GROUND = '#0f0f10';
    function frameEditor(host) {
        const img = new Image(), S = FRAME;
        let mode = 'fill', z = 1, cx = 0, cy = 0, ready = false, touched = false;
        const sv = (size, attrs, ...kids) => { const n = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); for (const [k, v] of Object.entries({ width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'var(--text-3)', 'aria-hidden': 'true', ...attrs })) n.setAttribute(k, v); return n; };
        const rect = (n, a) => { const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); for (const [k, v] of Object.entries(a)) r.setAttribute(k, v); n.append(r); return n; };
        const small = () => rect(sv(12, { 'stroke-width': '1.6' }), { x: 3, y: 3, width: 10, height: 10, rx: 1.5 });
        const big = () => rect(sv(16, { 'stroke-width': '1.5' }), { x: 1.5, y: 1.5, width: 13, height: 13, rx: 2 });
        const ghostImg = h('img', { alt: '', draggable: 'false' }), clipImg = h('img', { alt: '', draggable: 'false' });
        const clip = h('div', { class: 'ce-clip' }, clipImg);
        const zoom = h('input', { type: 'range', class: 'zr', min: '1', max: '4', step: '0.01', value: '1', 'aria-label': 'Zoom' });
        const el = h('div', { class: 'ce-wrap' },
            h('div', { class: 'ce', role: 'img', 'aria-label': 'Cover, drag to move' }, h('div', { class: 'ce-ghost' }, ghostImg), clip, h('div', { class: 'ce-frame' })),
            h('div', { class: 'zoom', role: 'group', 'aria-label': 'Zoom' }, small(), zoom, big()));
        const base = () => S / (mode === 'fit' ? Math.max(img.width, img.height) : Math.min(img.width, img.height));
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
        };
        const reset = () => { mode = 'fill'; z = 1; zoom.value = '1'; zoom.style.setProperty('--p', '0%'); cx = img.width / 2; cy = img.height / 2; touched = false; paint(); };
        let drag = null;
        clip.onpointerdown = e => { drag = { x: e.clientX, y: e.clientY }; clip.setPointerCapture?.(e.pointerId); };
        clip.onpointermove = e => {
            if (!drag) return;
            const k = 1 / (base() * z) * (S / (clip.getBoundingClientRect().width || S));
            cx -= (e.clientX - drag.x) * k; cy -= (e.clientY - drag.y) * k; drag = { x: e.clientX, y: e.clientY }; touched = true; paint();
        };
        clip.onpointerup = clip.onpointercancel = () => { drag = null; };
        zoom.oninput = () => { z = Number(zoom.value); zoom.style.setProperty('--p', (z - 1) / 3 * 100 + '%'); touched = true; paint(); };
        const ctl = {
            el, get mode() { return mode; },
            async load(src) {
                await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('That picture could not be opened.')); img.src = src; });
                clipImg.src = ghostImg.src = src; ready = true; reset();
            },
            fill() { mode = 'fill'; z = 1; zoom.value = '1'; zoom.style.setProperty('--p', '0%'); cx = img.width / 2; cy = img.height / 2; touched = true; paint(); },
            fit() { mode = 'fit'; z = 1; zoom.value = '1'; zoom.style.setProperty('--p', '0%'); cx = img.width / 2; cy = img.height / 2; touched = true; paint(); },
            reset,
            changed: () => touched,
            toDataURL() {
                const out = document.createElement('canvas'), size = Math.min(800, Math.round(Math.min(img.width, img.height) / (mode === 'fit' ? 1 : z)));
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

    // Cover editor: the picture sits in a square frame; drag to centre, slider to zoom. The saved cover is the visible square.
    async function openCoverEditor(item, applyHow, how, arg) {
        let src;
        try { src = await api.coverImage(how, arg); } catch (err) { toast(err.message, 'err'); return; }
        if (src === undefined) return; // file dialog cancelled
        const dlg = $('#cropDlg'), host = $('#cropFrame'), frame = frameEditor();
        host.replaceChildren(frame.el);
        try { await frame.load(src); } catch (err) { toast(err.message, 'err'); return; }
        $('#cropFit').onclick = frame.reset;
        $('#cropSave').onclick = async () => { dlg.close(); await applyHow('data', frame.toDataURL())(); };
        dlg.showModal();
    }

    // Covers found online (MusicBrainz / Cover Art Archive for albums, TVmaze for shows): click one to use it.
    async function openCoverChoices(item, applyHow, onPick) {
        const dlg = $('#coverDlg');
        $('#coverTitle').textContent = `Covers for “${item.title}”`;
        const box = $('#coverList');
        box.replaceChildren(h('p', { class: 'muted', text: 'Looking…' }));
        const query = $('#coverQuery'), albums = $('#coverSrcAlbums'), yt = $('#coverSrcYoutube'), web = $('#coverSrcBrave');
        const s = settings();
        web.hidden = !String(s.braveKey || '').trim() || (s.disabledSources || []).includes('brave'); // only when Brave is on with a key
        query.value = [item.title, item.artist].filter(Boolean).join(' ');
        let source = 'albums';
        const show = list => {
            if (!list.length) { box.replaceChildren(h('p', { class: 'muted', text: 'Nothing found. Try other words, another source, or choose a picture from a file or paste one.' })); return; }
            box.replaceChildren(...list.map(c => h('button', { type: 'button', class: 'cover-choice', title: c.label, onclick: () => { dlg.close(); if (onPick) onPick(c.url); else openCoverEditor(item, applyHow, 'url', c.url); } },
                h('img', { src: c.thumb, alt: '', loading: 'lazy', onerror: e => e.target.closest('button').remove() }), h('span', { text: c.label }))));
        };
        const search = async () => {
            albums.classList.toggle('on', source === 'albums');
            yt.classList.toggle('on', source === 'youtube');
            web.classList.toggle('on', source === 'brave');
            box.replaceChildren(h('p', { class: 'muted', text: 'Looking…' }));
            try { show(await api.coverSearch(query.value, source)); } catch (err) { box.replaceChildren(h('p', { class: 'muted', text: err.message })); }
        };
        $('#coverGo').onclick = search;
        query.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); search(); } };
        albums.onclick = () => { source = 'albums'; search(); };
        yt.onclick = () => { source = 'youtube'; search(); };
        web.onclick = () => { source = 'brave'; search(); };
        dlg.showModal();
        // First the choices made for this card (exact album tags, TVmaze for shows); the search box is for anything else.
        try { show(await api.coverChoices(item.key)); } catch (err) { box.replaceChildren(h('p', { class: 'muted', text: err.message })); }
    }

    return { openCoverEditor, openCoverChoices, frameEditor };
};
