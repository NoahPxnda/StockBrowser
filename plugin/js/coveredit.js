// The cover editor (drag to centre, slider to zoom) and the "Find covers online" choices for an album / series card.
// app.js creates it once with the panel's helpers.
window.StockCoverEdit = function createCoverEdit({ api, $, h, toast }) {
    // Cover editor: the picture sits in a square frame; drag to centre, slider to zoom. The saved cover is the visible square.
    async function openCoverEditor(item, applyHow, how, arg) {
        let src;
        try { src = await api.coverImage(how, arg); } catch (err) { toast(err.message, 'err'); return; }
        if (src === undefined) return; // file dialog cancelled
        const img = new Image();
        try { await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('That picture could not be opened.')); img.src = src; }); } catch (err) { toast(err.message, 'err'); return; }
        const dlg = $('#cropDlg'), cv = $('#cropCanvas'), ctx = cv.getContext('2d'), zoom = $('#cropZoom'), S = cv.width;
        const base = S / Math.min(img.width, img.height); // "cover" fit at zoom 1
        let z = 1, cx = img.width / 2, cy = img.height / 2; // cx, cy: the picture point at the frame centre
        const clamp = () => {
            const half = S / (2 * base * z);
            cx = Math.min(Math.max(cx, half), Math.max(img.width - half, half));
            cy = Math.min(Math.max(cy, half), Math.max(img.height - half, half));
        };
        const draw = (c, size) => {
            const k = size / S, sc = base * z * k;
            c.fillStyle = '#0f0f10'; c.fillRect(0, 0, size, size);
            c.drawImage(img, size / 2 - cx * sc, size / 2 - cy * sc, img.width * sc, img.height * sc);
        };
        const paint = () => { clamp(); draw(ctx, S); };
        const reset = () => { z = 1; zoom.value = 1; cx = img.width / 2; cy = img.height / 2; paint(); };
        reset();
        zoom.oninput = () => { z = Number(zoom.value); paint(); };
        let drag = null;
        cv.onpointerdown = e => { drag = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); };
        cv.onpointermove = e => {
            if (!drag) return;
            const r = cv.getBoundingClientRect(), k = S / r.width / (base * z);
            cx -= (e.clientX - drag.x) * k; cy -= (e.clientY - drag.y) * k;
            drag = { x: e.clientX, y: e.clientY }; paint();
        };
        cv.onpointerup = cv.onpointercancel = () => { drag = null; };
        $('#cropFit').onclick = reset;
        $('#cropSave').onclick = async () => {
            const out = document.createElement('canvas');
            out.width = out.height = Math.min(800, Math.round(Math.min(img.width, img.height) / z));
            draw(out.getContext('2d'), out.width);
            dlg.close();
            await applyHow('data', out.toDataURL('image/jpeg', 0.92))();
        };
        dlg.showModal();
    }

    // Covers found online (MusicBrainz / Cover Art Archive for albums, TVmaze for shows): click one to use it.
    async function openCoverChoices(item, applyHow) {
        const dlg = $('#coverDlg');
        $('#coverTitle').textContent = `Covers for “${item.title}”`;
        const box = $('#coverList');
        box.replaceChildren(h('p', { class: 'muted', text: 'Looking…' }));
        const query = $('#coverQuery'), albums = $('#coverSrcAlbums'), yt = $('#coverSrcYoutube');
        query.value = [item.title, item.artist].filter(Boolean).join(' ');
        let source = 'albums';
        const show = list => {
            if (!list.length) { box.replaceChildren(h('p', { class: 'muted', text: 'Nothing found. Try other words, another source, or choose a picture from a file or paste one.' })); return; }
            box.replaceChildren(...list.map(c => h('button', { type: 'button', class: 'cover-choice', title: c.label, onclick: () => { dlg.close(); openCoverEditor(item, applyHow, 'url', c.url); } },
                h('img', { src: c.thumb, alt: '', loading: 'lazy', onerror: e => e.target.closest('button').remove() }), h('span', { text: c.label }))));
        };
        const search = async () => {
            albums.classList.toggle('on', source === 'albums');
            yt.classList.toggle('on', source === 'youtube');
            box.replaceChildren(h('p', { class: 'muted', text: 'Looking…' }));
            try { show(await api.coverSearch(query.value, source)); } catch (err) { box.replaceChildren(h('p', { class: 'muted', text: err.message })); }
        };
        $('#coverGo').onclick = search;
        query.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); search(); } };
        albums.onclick = () => { source = 'albums'; search(); };
        yt.onclick = () => { source = 'youtube'; search(); };
        dlg.showModal();
        // First the choices made for this card (exact album tags, TVmaze for shows); the search box is for anything else.
        try { show(await api.coverChoices(item.key)); } catch (err) { box.replaceChildren(h('p', { class: 'muted', text: err.message })); }
    }

    return { openCoverEditor, openCoverChoices };
};
