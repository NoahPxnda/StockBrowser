// Custom Randomizer: random clips from a franchise, a group or a divider, shown as a strip first and then placed on the timeline.
// Picking is in core/randomizer.js, placing in core/resolve.js addClips. app.js creates this once with the panel's helpers.
window.StockRandomizer = function createRandomizer({ api, h, icon, toast, fileUrl, state, plural }) {
    const P = window.StockRandomPicker, FPS = 24, NOT_CONNECTED = 'Open this panel from Resolve to add to the timeline';
    const MIN_PICTURE_PX = 12, LENGTHS_AT_ONCE = 24, FRAMES_AT_ONCE = 3;
    // Kept while the panel is open, except audio and the source list: those start off and closed each time.
    const LENGTHS = { min: '2', max: '4', total: '1:00' }, o = { ...LENGTHS, audio: false, place: 'playhead' };
    const clock = s => window.StockDuration.clock(Math.round(s)) || '0:00';
    const long = s => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);
    const at = s => `${clock(s.start / FPS)}–${clock((s.start + s.len) / FPS)}`;

    // scope: { name, type, groups: [{ name, section, color, items }] }
    function open(scope) {
        const colorsOnly = !!state.settings.randomizerColorsOnly;
        const groups = scope.groups.map((g, gi) => {
            const color = g.color || `oklch(.6 .12 ${Math.round(gi * 137.5 + 25) % 360})`;
            // One colour per season, a slightly different shade per episode.
            const files = g.items.map((item, i) => ({ key: item.key, title: item.title, path: item.localFile, seconds: 0, frames: 0, shade: `color-mix(in oklab, ${color} ${100 - i * 5 % 4 * 11}%, #15121c)` }));
            return { ...g, files };
        });
        const all = groups.flatMap(g => g.files), off = new Set(), stills = new Map(), live = [];
        let mix = null, loading = true, adding = false, srcOpen = false;
        const files = () => all.filter(f => !off.has(f));
        const usable = () => files().filter(f => f.frames > 0);
        o.audio = false;
        // A typo from last time is not worth keeping.
        if (check().bad) Object.assign(o, LENGTHS);

        function check() {
            const q = { min: P.secs(o.min), max: P.secs(o.max), total: P.secs(o.total) };
            const bad = [q.min, q.max, q.total].some(x => !(x > 0)) ? 'Use seconds or minutes:seconds, above zero.' : q.min > q.max ? 'The shortest clip is longer than the longest.'
                : q.total < q.min ? 'The total is shorter than the shortest clip.'
                : q.total > 43200 ? 'The total can be 12 hours at most.' : !files().length ? 'Tick at least one source.' : '';
            return { q, bad };
        }
        function reroll() {
            const { q, bad } = check(), n = x => Math.max(1, Math.round(x * FPS));
            mix = bad ? null : P.makeMix(usable(), { min: n(q.min), max: n(q.max), total: n(q.total) });
            if (mix) mix.short = mix.len < n(q.total);
        }
        function status() {
            const { bad } = check();
            if (bad) return ['err', bad];
            if (loading && (!mix.list.length || mix.short)) return ['', 'Reading video lengths…'];
            if (!mix.list.length) return ['err', 'No video is long enough. Use shorter clips.'];
            if (mix.short) {
                const length = mix.len % FPS === 0 ? clock(mix.len / FPS) : `${(mix.len / FPS).toFixed(2)} s`;
                return ['warn', `Only ${length} fits with the selected clip lengths and sources.`];
            }
            return ['', `${plural(mix.list.length, 'clip')} from ${plural(new Set(mix.list.map(s => s.file)).size, 'video')}`];
        }
        // Typing repaints everything except the text boxes, so the cursor stays put.
        const watch = f => { live.push(f); };
        const paint = () => live.forEach(f => f());
        const refresh = () => { reroll(); paint(); };

        const box = (key, label, cls = '') => {
            const i = h('input', { class: `input ${cls}`, 'aria-label': label, autocomplete: 'off', oninput: () => { o[key] = i.value; refresh(); } });
            watch(() => { if (i.value !== o[key]) i.value = o[key]; i.setAttribute('aria-invalid', String(!(P.secs(o[key]) > 0))); });
            return i;
        };
        const presets = list => h('div', { class: 'rc-pre' }, ...list.map(([text, set]) => {
            const b = h('button', { type: 'button', text, onclick: () => { Object.assign(o, set); refresh(); } });
            watch(() => { const on = Object.entries(set).every(([k, v]) => P.secs(o[k]) === P.secs(v)); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
            return b;
        }));
        const column = (label, ...kids) => h('div', {}, h('span', { class: 'lab', text: label }), ...kids);
        const audioSwitch = () => {
            const b = h('button', { type: 'button', class: 'toggle', role: 'switch', 'aria-label': 'Include audio', onclick: () => { o.audio = !o.audio; paint(); } }), t = h('span');
            watch(() => { b.classList.toggle('on', o.audio); b.setAttribute('aria-checked', String(o.audio)); t.textContent = o.audio ? "Each clip's own sound" : 'Picture only'; });
            return h('div', { class: 'rc-line' }, b, t);
        };
        const place = () => h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Put them' }, ...[['playhead', 'At the playhead'], ['new', 'New timeline']].map(([v, text]) => {
            const b = h('button', { type: 'button', role: 'radio', text, onclick: () => { o.place = v; paint(); } });
            watch(() => { b.classList.toggle('on', o.place === v); b.setAttribute('aria-checked', String(o.place === v)); });
            return b;
        }));

        // ---- pictures: a still of each clip's first frame, a few at a time, only for the mix on screen ----
        const stillId = s => `${s.file.key}|${s.start}`;
        let wanted = [], running = 0;
        function nextStill() {
            while (running < FRAMES_AT_ONCE && wanted.length) {
                const { s, b } = wanted.shift();
                if (!b.isConnected) continue;
                running++;
                api.clipFrame(s.file.key, s.start / FPS).catch(() => null).then(url => {
                    running--;
                    if (url && b.isConnected) { stills.set(stillId(s), url); b.style.backgroundImage = `url("${url}")`; }
                    nextStill();
                });
            }
        }
        // ---- hover: the video itself, at the moment under the pointer ----
        const video = colorsOnly ? null : h('video', { playsinline: true, preload: 'auto' });
        const still = colorsOnly ? null : h('img', { alt: '', hidden: true });
        const peekBox = h('div', { class: `rc-peek${colorsOnly ? ' plain' : ''}`, hidden: true }, video, still, h('div', { class: 'trunc' }), h('div', { class: 't3' }));
        const hover = { file: null, time: 0, broken: false, asking: false };
        // Moves faster than the video can follow skip ahead to the newest moment.
        const seek = () => { if (video.readyState && !video.seeking && Math.abs(video.currentTime - hover.time) > 0.02) video.currentTime = hover.time; };
        // A video this panel can't play (some HEVC files) shows ffmpeg's stills instead.
        async function seekStill() {
            if (hover.asking) return;
            hover.asking = true;
            let shown = null;
            while (hover.broken && hover.file && shown !== hover.time) {
                const { file, time } = hover, url = await api.clipFrame(file.key, time).catch(() => null);
                shown = time;
                if (url && hover.broken && hover.file === file) { still.src = url; still.hidden = false; video.hidden = true; }
            }
            hover.asking = false;
        }
        const broke = () => { if (hover.file) { hover.broken = true; seekStill(); } };
        if (video) {
            video.muted = true;
            video.addEventListener('loadedmetadata', () => (video.videoWidth ? seek() : broke()));
            video.addEventListener('seeked', seek);
            video.addEventListener('error', broke);
        }
        const unpeek = () => { peekBox.hidden = true; };
        function peek(b, s, x) {
            const r = b.getBoundingClientRect(), d = dlg.getBoundingClientRect();
            const f = Math.round(Math.max(0, Math.min(1, ((x ?? r.left) - r.left) / r.width)) * (s.len - 1));
            const time = (s.start + f) / FPS;
            if (!colorsOnly) {
                hover.time = time;
                if (hover.file !== s.file) {
                    Object.assign(hover, { file: s.file, broken: false });
                    video.hidden = false; still.hidden = true;
                    video.src = `${fileUrl(s.file.path)}#t=${time}`;
                    video.poster = stills.get(stillId(s)) || '';
                }
                if (hover.broken) seekStill(); else seek();
            }
            peekBox.querySelector('.trunc').textContent = s.file.title;
            peekBox.querySelector('.t3').textContent = `${clock(time)} · clip ${at(s)}`;
            peekBox.hidden = false;
            peekBox.style.left = `${Math.max(8 - d.left, Math.min((x ?? r.left + r.width / 2) - d.left - peekBox.offsetWidth / 2, innerWidth - d.left - peekBox.offsetWidth - 10))}px`;
            peekBox.style.bottom = `${d.bottom - r.top + 6}px`;
        }

        const strip = h('div', { class: 'rc-track' }), sound = h('div', { class: 'rc-track a', 'aria-hidden': 'true' }), ruler = h('div', { class: 'rc-ruler', 'aria-hidden': 'true' });
        let shownList = null;
        function paintStrip() {
            const list = mix?.list || [];
            sound.hidden = !o.audio;
            const id = list.map(stillId).join() + '|' + (mix?.len || 0);
            if (id === shownList) return;
            shownList = id;
            unpeek();
            wanted = [];
            const keep = new Set(list.map(stillId));
            for (const k of stills.keys()) if (!keep.has(k)) stills.delete(k);
            const width = strip.clientWidth || 686, px = s => s.len / mix.len * width;
            for (const el of [strip, sound]) el.classList.toggle('dense', list.length * 4 > width);
            strip.replaceChildren(...list.map((s, i) => {
                const b = h('button', { type: 'button', class: 'rc-seg', style: `flex:${s.len} 0 0;--c:${s.file.shade}`, 'aria-label': `${s.file.title}, ${at(s)}`,
                    onclick: () => swap(i), onpointerenter: e => peek(b, s, e.clientX), onpointermove: e => peek(b, s, e.clientX), onpointerleave: unpeek, onfocus: () => { if (b.matches(':focus-visible')) peek(b, s); }, onblur: unpeek },
                    px(s) > 48 ? h('span', { text: s.file.title }) : null);
                // Slivers keep their color: a picture would not be recognizable and long mixes have thousands.
                if (!colorsOnly && px(s) >= MIN_PICTURE_PX) { const url = stills.get(stillId(s)); if (url) b.style.backgroundImage = `url("${url}")`; else wanted.push({ s, b }); }
                return b;
            }));
            sound.replaceChildren(...list.map(s => h('span', { class: 'rc-seg', style: `flex:${s.len} 0 0` })));
            ruler.replaceChildren(...[0, .25, .5, .75, 1].map(x => h('span', { text: clock((mix?.len || 0) / FPS * x) })));
            nextStill();
        }
        function swap(i) {
            const s = P.swap(usable(), mix.list, i);
            if (!s) return;
            mix.list[i] = s;
            paint();
            strip.children[i].focus({ focusVisible: false });
        }

        // ---- sources: a franchise or divider lists its groups, a single group its videos ----
        const secIds = [...new Set(groups.map(g => g.section || ''))];
        const tick = (cls, list, text) => {
            const c = h('input', { type: 'checkbox', onchange: () => { for (const f of list) if (c.checked) off.delete(f); else off.add(f); refresh(); } }), n = h('span', { class: 'n' });
            watch(() => { const on = list.filter(f => !off.has(f)).length; c.checked = on === list.length; c.indeterminate = on > 0 && on < list.length; n.textContent = cls === 'v' ? (list[0].seconds ? clock(list[0].seconds) : '') : String(list.length); });
            return h('label', { class: cls, title: text }, c, h('span', { class: 'trunc', text }), n);
        };
        const sources = () => h('div', { class: 'rc-src', id: 'rcSrc', role: 'group', 'aria-label': 'Take clips from' }, h('div', { class: 'rc-src-in' }, tick('all', all, 'All sources'),
            ...(groups.length === 1 ? all.map(f => tick('v', [f], f.title)) : secIds.flatMap(id => {
                const list = groups.filter(g => (g.section || '') === id), named = id && secIds.length > 1;
                return [named ? tick('sec', list.flatMap(g => g.files), id) : null, ...list.map(g => tick(named ? 'g' : '', g.files, g.name))];
            }))));
        const srcBtn = h('button', { type: 'button', class: 'btn icon ghost sm rc-srcbtn', 'aria-label': 'Sources', 'aria-controls': 'rcSrc', onclick: () => { srcOpen = !srcOpen; showSources(); } }, icon('sidebar'));
        const showSources = () => { dlg.classList.toggle('src-open', srcOpen); srcBtn.setAttribute('aria-expanded', String(srcOpen)); dlg.querySelector('.rc-src').inert = !srcOpen; };
        watch(() => { const on = files().length; srcBtn.title = on < all.length ? `Sources: ${on} of ${plural(all.length, 'video')}` : 'Sources'; srcBtn.classList.toggle('some', on < all.length); });

        const facts = h('div', { class: 't3 cv-facts' }), note = h('span', { class: 'rc-note', role: 'status' });
        const go = h('button', { type: 'submit', class: 'btn primary', text: 'Add clips' });
        watch(() => {
            const list = files(), lost = loading ? 0 : list.filter(f => !f.seconds).length;
            facts.textContent = [scope.type, plural(list.length, 'video'), loading ? 'reading lengths…' : long(list.reduce((sum, f) => sum + f.seconds, 0)), lost ? `${lost} can’t be read` : ''].filter(Boolean).join(' · ');
            const [cls, text] = status();
            note.className = `rc-note ${cls}`; note.textContent = text;
            go.disabled = adding || !mix?.list.length || !state.resolve.connected;
            go.title = state.resolve.connected ? '' : NOT_CONNECTED;
            go.textContent = adding ? 'Adding…' : 'Add clips';
        });
        async function add(e) {
            e.preventDefault();
            if (go.disabled) return;
            adding = true; paint();
            try {
                const r = await api.addRandomClips({ clips: mix.list.map(s => ({ key: s.file.key, start: s.start / FPS, length: s.len / FPS })), audio: o.audio, newTimeline: o.place === 'new', name: `${scope.name} random clips` });
                if (r.cancelled) return;
                dlg.close();
                const where = `“${r.timeline}”`;
                if (r.placed < r.wanted) toast(`Only ${r.placed} of ${plural(r.wanted, 'clip')} could be added to ${where}.`, 'err');
                else toast(`Added ${plural(r.placed, 'random clip')} to ${where}.`, 'ok');
            } catch (err) { toast(err.message, 'err'); } finally { adding = false; paint(); }
        }

        const dlg = h('dialog', { class: 'dlg rc-dlg', 'aria-labelledby': 'rcTitle', onclose: () => {
            // Lets go of the video file and every picture.
            hover.file = null; wanted = []; stills.clear();
            if (video) { video.removeAttribute('src'); video.load(); }
            dlg.remove();
        } },
            h('form', { method: 'dialog', onsubmit: add },
                h('div', { class: 'dlg-h' }, srcBtn, h('span', { class: 'grow', id: 'rcTitle', text: 'Custom Randomizer' })),
                h('div', { class: 'rc-b' },
                    h('div', { class: 'rc-top' }, h('div', { class: 'grow' }, h('div', { class: 'trunc cv-title', text: scope.name, title: scope.name }), facts), h('button', { type: 'button', class: 'btn', text: 'Shuffle again', onclick: refresh })),
                    h('div', { class: 'rc-tl' }, ruler, strip, sound), h('div', { class: 'rc-note', text: 'Click a clip to swap it for another random one.' }),
                    h('div', { class: 'rc-cols' },
                        column('Clip length', h('div', { class: 'rc-line' }, box('min', 'Shortest clip, seconds'), 'to', box('max', 'Longest clip, seconds'), 'seconds'), presets([['2–4 s', { min: '2', max: '4' }], ['3–7 s', { min: '3', max: '7' }], ['10–14 s', { min: '10', max: '14' }]])),
                        column('Total length', h('div', { class: 'rc-line' }, box('total', 'Total length', 'len'), 'min:sec'), presets([['0:30', { total: '0:30' }], ['1:00', { total: '1:00' }], ['5:00', { total: '5:00' }]])),
                        column('Include audio', audioSwitch())),
                    h('div', { class: 'rc-top' }, h('span', { class: 'lab', text: 'Put them' }), place())),
                h('div', { class: 'dlg-f' }, note, h('button', { type: 'button', class: 'btn ghost', text: 'Cancel', onclick: () => dlg.close() }), go)),
            sources(), peekBox);
        document.body.append(dlg);
        showSources();
        dlg.showModal();
        watch(paintStrip);
        refresh();
        dlg.querySelector('input.input').focus();

        // Lengths come in random order, so the first mix already draws from everywhere before a big franchise is read completely.
        (async () => {
            const queue = [...all];
            for (let i = queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [queue[i], queue[j]] = [queue[j], queue[i]]; }
            while (queue.length && dlg.open) {
                const batch = queue.splice(0, LENGTHS_AT_ONCE), got = await api.clipLengths(batch.map(f => f.key)).catch(() => ({}));
                for (const f of batch) { f.seconds = got[f.key] || 0; f.frames = Math.max(0, Math.floor(f.seconds * FPS)); }
                loading = queue.length > 0;
                if (!dlg.open) return;
                if (!mix || !mix.list.length || mix.short) refresh(); else paint();
            }
        })();
    }
    return { open };
};
