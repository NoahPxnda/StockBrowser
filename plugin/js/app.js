// Stock Browser panel (renderer). Talks to the main process only through window.stockAPI.
(() => {
    const api = window.stockAPI;
    const $ = sel => document.querySelector(sel);

    const SITE_LABEL = {
        all: 'All sites', pexels: 'Pexels', pixabay: 'Pixabay', freesound: 'Freesound',
        nasa: 'NASA', archive: 'Internet Archive', openverse: 'Openverse', library: 'Library',
        polyhaven: 'Poly Haven', ambientcg: 'ambientCG', folders: 'Your folders',
        unsplash: 'Unsplash', youtube: 'YouTube', wikimedia: 'Wikimedia Commons', met: 'The Met',
        jamendo: 'Jamendo', giphy: 'GIPHY', klipy: 'KLIPY', link: 'Link',
    };
    // Shorter names for the tab row.
    const TAB_LABEL = { archive: 'Archive', wikimedia: 'Wikimedia', folders: 'Folders' };
    const TAB_TIP = {
        nasa: 'Public domain space and Earth footage, no key needed', archive: 'Public domain and Creative Commons films and audio, no key needed',
        openverse: 'Openly licensed music, sounds and images from many sites, no key needed', polyhaven: 'CC0 textures, no key needed',
        ambientcg: 'CC0 textures, no key needed', folders: 'Files in folders on this PC that you added in Settings',
        wikimedia: 'Free photos, video and audio; licenses vary', met: 'Public-domain art from The Met',
        jamendo: 'Creative Commons music; most tracks are not for commercial use', giphy: 'GIFs and stickers; check the rights yourself', klipy: 'GIFs and stickers (what Discord uses); check the rights yourself',
    };
    const ORIGIN_LABEL = { jamendo: 'Jamendo', wikimedia: 'Wikimedia', wikimedia_audio: 'Wikimedia', flickr: 'Flickr', ccmixter: 'ccMixter', freesound: 'Freesound' };
    const KIND_LABEL = { video: 'videos', image: 'images', texture: 'textures', gif: 'GIFs', audio: 'sound effects', music: 'music' };
    const COUNT_LABEL = { music: 'tracks' };
    const ALL_KINDS = ['video', 'image', 'texture', 'gif', 'audio', 'music'];
    const DEFAULT_FILTERS = {
        hideAi: true, commercialOnly: false, hideShortForm: false, orientation: '', minQuality: '', maxLength: 0,
        sort: 'popular', cc0Only: false, exclude: '', gifType: 'gifs',
    };
    // Sound and Music are both sounds: waveform cards, sound filters.
    const isSound = kind => kind === 'audio' || kind === 'music';
    const isLink = text => /^https?:\/\/\S+$/i.test(String(text || '').trim());

    const state = {
        site: 'all', kind: 'video', query: '',
        filters: { ...DEFAULT_FILTERS },
        filteredPages: 0,    // pages in a row where the filters hid everything
        hiddenCount: 0,
        page: 1, items: [], keys: new Set(), exhausted: [], hasMore: false,
        loading: false, reqId: 0,
        settings: {}, sources: [], resolve: { connected: false }, inResolve: false,
        busy: new Map(),     // key -> fraction (null = unknown)
        playerIndex: -1,
    };

    // ---------- helpers ----------
    function h(tag, attrs = {}, ...children) {
        const el = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs)) {
            if (v == null || v === false) continue;
            if (k === 'class') el.className = v;
            else if (k === 'text') el.textContent = v;
            else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
            else el.setAttribute(k, v === true ? '' : v);
        }
        for (const c of children.flat()) if (c != null) el.append(c);
        return el;
    }

    function icon(id) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('class', 'ico');
        const use = document.createElementNS(ns, 'use');
        use.setAttribute('href', `#i-${id}`);
        svg.append(use);
        return svg;
    }

    function fileUrl(p) {
        if (!p) return '';
        if (/^(https?|data|blob):/i.test(p)) return p;
        return 'file:///' + encodeURI(p.replace(/\\/g, '/')).replace(/#/g, '%23').replace(/\?/g, '%3F');
    }

    function fmtDuration(s, kind) {
        if (!s) return '';
        if (s < 10 && kind === 'audio') return `${s.toFixed(1)} s`;
        const m = Math.floor(s / 60);
        const sec = Math.round(s % 60);
        return `${m}:${String(sec).padStart(2, '0')}`;
    }

    function qualityText(q) {
        return { '4k': '4K', sd: 'SD', 'hq-mp3': 'MP3', original: 'Original', large: 'Large', 'on disk': 'On disk' }[q] || (/^\d+k$/.test(q || '') ? q.toUpperCase() : q || '');
    }

    function toast(msg, kind = '', action = null) {
        const el = h('div', { class: `toast ${kind}` }, h('span', { text: msg }),
            action ? h('button', { class: 'btn', text: action.label, onclick: () => { el.remove(); action.run(); } }) : null);
        $('#toasts').append(el);
        setTimeout(() => el.remove(), action ? 12000 : kind === 'err' ? 7000 : 3800);
    }

    // Errors from YouTube downloads that a newer yt-dlp usually fixes get an "Update yt-dlp" button.
    function errorToast(e) {
        const msg = e.message || String(e);
        if (/yt-dlp/.test(msg) && /updat/i.test(msg)) {
            toast(msg, 'err', { label: 'Update yt-dlp', run: async () => {
                toast('Updating yt-dlp…');
                try { const r = await api.updateYtdlp(); toast(r.message, r.ok ? 'ok' : 'err'); } catch (err) { toast(err.message, 'err'); }
            } });
        } else {
            toast(msg, 'err');
        }
    }

    // "16:9", "9:16", ... for a size; '' when unknown.
    function shapeOf(w, hgt) {
        if (!w || !hgt) return '';
        const r = w / hgt;
        const known = [[16 / 9, '16:9'], [9 / 16, '9:16'], [1, '1:1'], [4 / 3, '4:3'], [3 / 4, '3:4'], [21 / 9, '21:9'], [4 / 5, '4:5'], [5 / 4, '5:4']];
        let best = known[0];
        for (const k of known) if (Math.abs(Math.log(r / k[0])) < Math.abs(Math.log(r / best[0]))) best = k;
        return Math.abs(Math.log(r / best[0])) < 0.06 ? best[1] : `${w}×${hgt}`;
    }

    // Cards only show the shape when it isn't the usual 16:9 (vertical clips are shown whole anyway).
    function cardShape(w, hgt) {
        return shapeOf(w, hgt) === '16:9' ? '' : shapeText(w, hgt);
    }

    function shapeText(w, hgt) {
        const sh = shapeOf(w, hgt);
        if (!sh) return '';
        return hgt > w * 1.05 ? `${sh} vertical` : sh;
    }

    function itemByKey(key) { return state.items.find(i => i.key === key); }

    const SITE_WHAT = {
        pexels: 'videos, images', pixabay: 'videos, images', freesound: 'sound effects',
        nasa: 'space videos, images', archive: 'old films, audio', openverse: 'music, sounds, images',
        polyhaven: 'textures', ambientcg: 'textures', folders: 'files on this PC',
        unsplash: 'photos', youtube: 'videos, music, sounds', wikimedia: 'photos, video, audio', met: 'public-domain art',
        jamendo: 'music', giphy: 'GIFs, stickers', klipy: 'GIFs, stickers (what Discord uses)',
    };

    function siteOn(name) {
        return !(state.settings.disabledSources || []).includes(name);
    }

    // Sites that need a key only count once one is saved (no key = no tab, not searched).
    function hasKey(name) {
        const src = state.sources.find(s => s.name === name);
        return !src || !src.needsKey || !!(state.settings[src.keySetting] || '').trim();
    }

    function siteUsable(name) {
        return siteOn(name) && hasKey(name);
    }

    function siteKinds(site) {
        if (site === 'all' || site === 'library') return ALL_KINDS;
        return (state.sources.find(s => s.name === site) || {}).kinds || [];
    }

    function savePrefs() {
        api.saveSettings({ lastSite: state.site, lastKind: state.kind }).catch(() => {});
    }

    // ---------- controls ----------
    function buildTabs() {
        const tab = (site, label, tip) => h('button', { role: 'tab', 'data-site': site, title: tip || null, text: label });
        const sites = state.sources.filter(s => s.name !== 'folders');
        $('#siteTabs').replaceChildren(
            tab('all', 'All'),
            ...sites.map(s => tab(s.name, TAB_LABEL[s.name] || s.label, TAB_TIP[s.name])),
            h('span', { class: 'sep' }),
            tab('folders', 'Folders', TAB_TIP.folders),
            tab('library', 'Library', 'Everything you\'ve downloaded, for every project'));
    }

    function syncControls() {
        if (!['all', 'library'].includes(state.site) && !siteUsable(state.site)) state.site = 'all';
        for (const b of document.querySelectorAll('#siteTabs button')) {
            b.setAttribute('aria-selected', String(b.dataset.site === state.site));
            // Only sites that are on, have their key and have the chosen type get a tab, so the row stays short.
            const always = ['all', 'library'].includes(b.dataset.site);
            b.hidden = !always && (!siteUsable(b.dataset.site) || !siteKinds(b.dataset.site).includes(state.kind));
        }
        const kinds = siteKinds(state.site);
        for (const b of document.querySelectorAll('#kindChips button')) {
            b.setAttribute('aria-checked', String(b.dataset.kind === state.kind));
            b.classList.toggle('unavailable', !kinds.includes(b.dataset.kind));
            b.title = kinds.includes(b.dataset.kind) ? '' : `${SITE_LABEL[state.site]} has no ${KIND_LABEL[b.dataset.kind]}`;
        }
        const audio = isSound(state.kind);
        const show = {
            visual: !audio, audio: audio && state.site !== 'library', gif: state.kind === 'gif',
            timed: state.kind === 'video' || audio, search: state.site !== 'library',
            shortform: state.kind === 'video' || (audio && siteUsable('youtube') && ['all', 'youtube', 'library'].includes(state.site)),
        };
        for (const el of document.querySelectorAll('#filtersPanel [data-for]')) el.hidden = !show[el.dataset.for];
        $('#grid').classList.toggle('audio', audio);
        // GIPHY's and KLIPY's rules: "Powered by ..." wherever their results show.
        const gifSites = ['giphy', 'klipy'].filter(n => siteUsable(n) && (state.site === n || (state.site === 'all' && !(state.settings.notInAll || []).includes(n))));
        $('#giphyMark').hidden = state.kind !== 'gif' || !gifSites.length;
        $('#giphyMark').textContent = `Powered by ${gifSites.map(n => SITE_LABEL[n]).join(' · ')}`;
        paintFilterCount();
    }

    $('#siteTabs').addEventListener('click', e => {
        const b = e.target.closest('button[data-site]');
        if (!b || b.dataset.site === state.site) return;
        state.site = b.dataset.site;
        // Picking Freesound while on Video jumps to Sound, and back.
        const kinds = siteKinds(state.site);
        if (!kinds.includes(state.kind)) state.kind = kinds[0];
        savePrefs();
        syncControls();
        runSearch(true);
    });

    $('#kindChips').addEventListener('click', e => {
        const b = e.target.closest('button[data-kind]');
        if (!b || b.dataset.kind === state.kind) return;
        state.kind = b.dataset.kind;
        if (!siteKinds(state.site).includes(state.kind)) state.site = 'all';
        savePrefs();
        syncControls();
        runSearch(true);
    });

    $('#q').addEventListener('input', () => {
        $('#searchForm').classList.toggle('is-link', isLink($('#q').value));
    });
    $('#searchForm').addEventListener('submit', e => {
        e.preventDefault();
        state.query = $('#q').value.trim();
        runSearch(true);
    });

    // ---------- preview volume + normalize (top bar) ----------
    const plainMedia = new Set(); // previews not routed through Web Audio: their .volume follows the knob
    let muted = false;

    function previewVolume() {
        return muted ? 0 : Number(state.settings.hoverVolume ?? 0.5);
    }

    function applyVolume() {
        const v = previewVolume();
        if (window.PreviewLevel) window.PreviewLevel.setVolume(v);
        for (const m of plainMedia) { if (m.isConnected || m === hover.audio) m.volume = Math.min(1, v * (m._gain ?? 1)); else plainMedia.delete(m); }
        $('#muteBtn').setAttribute('aria-pressed', String(muted));
        $('#muteBtn').querySelector('use').setAttribute('href', muted || !v ? '#i-mute' : '#i-volume');
        $('#muteBtn').title = muted ? 'Unmute previews' : 'Mute previews';
    }

    // A sound that turned out too loud is turned down while it plays (turning up needs Web Audio,
    // which only works on the next play, once the sound is cached).
    function turnDown(el, gainDb) {
        el._gain = Math.min(1, Math.pow(10, gainDb / 20));
        el.volume = Math.min(1, previewVolume() * el._gain);
    }

    function playPlain(el) {
        el.volume = Math.min(1, previewVolume() * (el._gain ?? 1));
        plainMedia.add(el);
    }

    function paintSoundControls() {
        $('#volume').value = String(state.settings.hoverVolume ?? 0.5);
        const on = state.settings.levelPreviews !== false;
        $('#normBtn').setAttribute('aria-pressed', String(on));
        $('#normBtn').textContent = on ? 'Normalize: on' : 'Normalize: off';
        applyVolume();
    }

    let volSave = 0;
    $('#volume').addEventListener('input', e => {
        state.settings.hoverVolume = Number(e.target.value);
        if (muted && state.settings.hoverVolume > 0) muted = false;
        applyVolume();
        clearTimeout(volSave);
        volSave = setTimeout(() => api.saveSettings({ hoverVolume: state.settings.hoverVolume }).catch(() => {}), 400);
    });
    $('#muteBtn').addEventListener('click', () => { muted = !muted; applyVolume(); });
    $('#normBtn').addEventListener('click', () => {
        state.settings.levelPreviews = state.settings.levelPreviews === false;
        paintSoundControls();
        api.saveSettings({ levelPreviews: state.settings.levelPreviews }).catch(() => {});
        toast(state.settings.levelPreviews ? 'Normalize on: every sound you hover or play comes out at the same loudness.' : 'Normalize off: sounds play at their own level.');
    });

    // ---------- filters ----------
    // Only filters that apply to the current type count (Shape doesn't for sounds, etc.).
    function activeFilters() {
        const f = state.filters;
        const audio = isSound(state.kind);
        return [
            f.hideAi, f.commercialOnly, (state.kind === 'video' || (audio && siteUsable('youtube'))) && f.hideShortForm, !audio && f.orientation, !audio && f.minQuality, (state.kind === 'video' || audio) && Number(f.maxLength),
            state.site !== 'library' && f.sort === 'latest', audio && f.cc0Only, state.kind === 'gif' && f.gifType === 'stickers', f.exclude.trim(),
        ].filter(Boolean).length;
    }

    function paintFilterCount() {
        const n = activeFilters();
        $('#filterCount').hidden = !n;
        $('#filterCount').textContent = n;
    }

    function fillFilters() {
        for (const el of document.querySelectorAll('#filtersPanel [data-f]')) {
            const v = state.filters[el.dataset.f];
            if (el.type === 'checkbox') el.checked = !!v;
            else el.value = String(v ?? '');
        }
    }

    function setFiltersOpen(open) {
        $('#filtersPanel').hidden = !open;
        $('#filtersBtn').setAttribute('aria-expanded', String(open));
        if (open) fillFilters();
    }

    function filtersChanged() {
        paintFilterCount();
        api.saveSettings({ filters: state.filters }).catch(() => {});
        runSearch(true);
    }

    $('#filtersBtn').addEventListener('click', () => setFiltersOpen($('#filtersPanel').hidden));
    $('#filtersDone').addEventListener('click', () => setFiltersOpen(false));
    $('#filtersReset').addEventListener('click', () => {
        state.filters = { ...DEFAULT_FILTERS };
        fillFilters();
        filtersChanged();
    });
    $('#filtersPanel').addEventListener('change', e => {
        const el = e.target.closest('[data-f]');
        if (!el) return;
        const k = el.dataset.f;
        state.filters[k] = el.type === 'checkbox' ? el.checked : k === 'maxLength' ? Number(el.value) : el.value;
        filtersChanged();
    });
    $('#filtersPanel').addEventListener('keydown', e => {
        if (e.key === 'Escape') { setFiltersOpen(false); $('#filtersBtn').focus(); }
    });
    document.addEventListener('mousedown', e => {
        if (!$('#filtersPanel').hidden && !e.target.closest('.filters')) setFiltersOpen(false);
    });

    // ---------- searching ----------

    // "All" asks every site separately and shows each site's results as soon as they arrive,
    // so one slow site (Openverse can take 15 s) doesn't hold up the rest.
    async function runSearch(reset) {
        if (isLink(state.query)) return runLink(state.query);
        const req = ++state.reqId;
        if (reset) {
            state.page = 1; state.items = []; state.keys = new Set(); state.exhausted = []; state.hasMore = false;
            state.dupeCount = 0; state.hiddenCount = 0;
            stopHover();
            $('#grid').replaceChildren(...Array.from({ length: 12 }, () => h('div', { class: 'skeleton' })));
            $('#empty').hidden = true;
            $('#notices').replaceChildren();
            $('#scroller').scrollTop = 0;
        }
        state.loading = true;
        $('#moreBtn').hidden = true;

        const f = state.filters;
        const audio = isSound(state.kind);
        const filters = {
            hideAi: f.hideAi, exclude: f.exclude, commercialOnly: f.commercialOnly, hideShortForm: !!f.hideShortForm,
            minQuality: audio ? '' : f.minQuality,
            maxLength: state.kind === 'video' || audio ? Number(f.maxLength) || 0 : 0,
        };
        const params = {
            query: state.query, kind: state.kind, page: state.page,
            orientation: audio ? undefined : f.orientation || undefined,
            minQuality: filters.minQuality || undefined,
            sort: f.sort,
            maxDuration: audio && filters.maxLength ? filters.maxLength : undefined,
            cc0Only: audio && f.cc0Only,
            commercialOnly: f.commercialOnly,
            gifType: state.kind === 'gif' ? f.gifType || 'gifs' : undefined,
            filters,
        };

        const agg = { errors: [], hidden: 0, hasMore: false, exhausted: [...state.exhausted], totals: {}, unsupported: null, missingKeys: [] };
        let calls;
        if (state.site === 'library') {
            calls = [{ name: 'library', run: () => api.library({ query: state.query, kind: state.kind, filters }) }];
        } else if (state.site === 'all') {
            const inAll = n => !(state.settings.notInAll || []).includes(n);
            const names = state.sources.filter(src => siteOn(src.name) && inAll(src.name) && src.kinds.includes(state.kind) && !state.exhausted.includes(src.name)).map(src => src.name);
            agg.missingKeys = names.filter(n => !hasKey(n));
            agg.exhausted.push(...agg.missingKeys);
            calls = names.filter(n => !agg.missingKeys.includes(n))
                .map(n => ({ name: n, run: () => api.search({ ...params, site: n, forAll: true }) }));
            if (!calls.length && !agg.missingKeys.length) agg.unsupported = `None of the sites offer ${KIND_LABEL[state.kind]}.`;
        } else {
            calls = [{ name: state.site, run: () => api.search({ ...params, site: state.site, skip: state.exhausted }) }];
        }

        let cleared = !reset;
        const clearSkeletons = () => { if (!cleared) { $('#grid').replaceChildren(); cleared = true; } };

        await Promise.all(calls.map(c => c.run().then(r => {
            if (req !== state.reqId) return;
            clearSkeletons();
            // Same key from two sites (or two pages) = same clip: shown once.
            const fresh = r.items.filter(i => !state.keys.has(i.key));
            for (const i of fresh) state.keys.add(i.key);
            state.items.push(...fresh);
            $('#grid').append(...fresh.map(cardFor));
            agg.errors.push(...(r.errors || []));
            agg.hidden += r.hidden || 0;
            agg.hasMore = agg.hasMore || !!r.hasMore;
            agg.unsupported = agg.unsupported || r.unsupported || null;
            Object.assign(agg.totals, r.totals || {});
            if (state.site === 'all') { if (!r.hasMore) agg.exhausted.push(c.name); } else agg.exhausted = r.exhausted || [];
            agg.fresh = (agg.fresh || 0) + fresh.length;
            state.dupeCount += (r.duplicates || 0) + r.items.length - fresh.length;
            state.hiddenCount += r.hidden || 0;
            updateResultInfo(agg);
            if (fresh.length) $('#empty').hidden = true;
        }).catch(e => {
            if (req === state.reqId) agg.errors.push({ source: c.name, message: `${SITE_LABEL[c.name] || c.name}: ${e.message}` });
        })));

        if (req !== state.reqId) return; // a newer search started meanwhile
        state.loading = false;
        clearSkeletons();
        state.exhausted = agg.exhausted;
        state.hasMore = agg.hasMore;
        // Sites without a key are simply left out (Settings → Sites says "needs a free key").
        if (reset || agg.errors.length) showNotices(agg.errors);
        updateResultInfo(agg);

        // The filters hid a whole page: fetch the next one by itself (a few times at most).
        if (!agg.fresh && agg.hidden && state.hasMore && state.filteredPages < 4) {
            state.filteredPages += 1;
            state.page += 1;
            runSearch(false);
            return;
        }
        state.filteredPages = 0;

        if (!state.items.length) {
            if (agg.unsupported) {
                showEmpty(`No ${KIND_LABEL[state.kind]} on ${SITE_LABEL[state.site]}`, agg.unsupported, suggestionFor());
            } else if (state.site === 'folders' && !(state.settings.localFolders || []).length) {
                showEmpty('No folders added yet', 'Add folders with your own textures, packs or downloads. They become searchable here and in “All”, and files are used where they are.',
                    h('button', { class: 'btn primary', text: 'Add a folder…', onclick: addFolder }));
            } else if (state.site === 'library') {
                showEmpty('Nothing here yet', state.query ? `No downloaded ${KIND_LABEL[state.kind]} match “${state.query}”.` : `${cap(KIND_LABEL[state.kind])} you download or add to a timeline show up here, for every project.`);
            } else if (state.hiddenCount) {
                showEmpty('Everything was filtered out', `The filters hid ${state.hiddenCount} results.`,
                    h('button', { class: 'btn', text: 'Open filters', onclick: () => setFiltersOpen(true) }));
            } else if (!agg.errors.length) {
                showEmpty('No results', state.query ? `Nothing for “${state.query}”. Try a simpler word.` : '');
            } else {
                showEmpty('No results', 'See the message above.');
            }
        } else {
            $('#empty').hidden = true;
        }
        $('#moreBtn').hidden = !state.hasMore;
        // Short first page: fill the screen.
        requestAnimationFrame(maybeLoadMore);
    }

    // A pasted link: what's behind it, as one or two cards (a YouTube link with a playlist gives both).
    async function runLink(url) {
        const req = ++state.reqId;
        state.page = 1; state.items = []; state.keys = new Set(); state.exhausted = []; state.hasMore = false;
        state.dupeCount = 0; state.hiddenCount = 0; state.loading = true;
        stopHover();
        $('#grid').replaceChildren(h('div', { class: 'skeleton' }));
        $('#empty').hidden = true;
        $('#notices').replaceChildren();
        $('#moreBtn').hidden = true;
        $('#resultInfo').replaceChildren('Looking up the link…');
        try {
            const r = await api.resolveLink(url, state.kind);
            if (req !== state.reqId) return;
            state.items = r.items;
            for (const i of r.items) state.keys.add(i.key);
            $('#grid').replaceChildren(...r.items.map(cardFor));
            $('#resultInfo').replaceChildren(r.items.length > 1 ? 'From the link: the video and its playlist' : 'From the link');
        } catch (e) {
            if (req !== state.reqId) return;
            $('#grid').replaceChildren();
            $('#resultInfo').replaceChildren('');
            showEmpty('Nothing to download at that link', e.message);
        } finally {
            if (req === state.reqId) state.loading = false;
        }
    }

    function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

    function suggestionFor() {
        if (isSound(state.kind)) return h('button', { class: 'btn', text: `Search ${KIND_LABEL[state.kind]} on all sites`, onclick: () => switchTo('all', state.kind) });
        return h('button', { class: 'btn', text: `Search ${KIND_LABEL[state.kind]} on all sites`, onclick: () => switchTo('all', state.kind) });
    }

    function switchTo(site, kind) {
        state.site = site; state.kind = kind;
        savePrefs(); syncControls(); runSearch(true);
    }

    function showEmpty(title, text, extra) {
        const el = $('#empty');
        el.replaceChildren(h('h3', { text: title }), h('div', { text: text || '' }), extra || '');
        el.hidden = false;
    }

    function showNotices(errors, missingKeys = []) {
        const box = $('#notices');
        const rows = errors.map(e => h('div', { class: 'notice' },
            h('span', { text: e.message }),
            e.needsKey ? h('button', { class: 'btn', text: 'Open settings', onclick: () => openSettings('sites') }) : null));
        if (missingKeys.length && !hintDismissed) {
            rows.push(h('div', { class: 'notice soft' },
                h('span', { text: `Also searching ${missingKeys.join(' and ')} needs a free API key.` }),
                h('button', { class: 'btn', text: 'Add keys', onclick: () => openSettings('sites') }),
                h('button', { class: 'btn ghost', text: 'Hide', onclick: e => { hintDismissed = true; e.target.closest('.notice').remove(); } })));
        }
        box.replaceChildren(...rows);
    }
    let hintDismissed = false;

    function updateResultInfo(result) {
        const n = state.items.length;
        let txt = n ? `${n} ${COUNT_LABEL[state.kind] || KIND_LABEL[state.kind]}` : '';
        if (result.totals && state.site === 'all') {
            const parts = Object.entries(result.totals).filter(([, t]) => t).map(([s, t]) => `${SITE_LABEL[s]} ${t.toLocaleString()}`);
            if (parts.length) txt += ` · ${parts.join(' · ')}`;
        }
        $('#resultInfo').replaceChildren(txt);
        if (state.dupeCount) $('#resultInfo').append(' · ', h('span', { title: 'The same clip found on two sites is shown once', text: `${state.dupeCount} duplicate${state.dupeCount === 1 ? '' : 's'} merged` }));
        if (state.hiddenCount) $('#resultInfo').append(' · ', h('span', { class: 'hidden-note', text: `${state.hiddenCount} hidden by filters` }));
    }

    function maybeLoadMore() {
        if (state.loading || !state.hasMore || state.site === 'library') return;
        const s = $('#sentinel').getBoundingClientRect();
        if (s.top < window.innerHeight + 400) {
            state.page += 1;
            runSearch(false);
        }
    }
    $('#scroller').addEventListener('scroll', () => maybeLoadMore(), { passive: true });
    $('#moreBtn').addEventListener('click', () => { state.page += 1; runSearch(false); });

    // ---------- cards ----------
    function cardFor(item) {
        const media = h('div', { class: 'media' });
        const thumb = item.localThumb ? fileUrl(item.localThumb) : item.thumb;
        if (!thumb && item.source === 'folders' && item.kind !== 'audio') {
            // Your own images and videos: a small thumbnail is made in the background when the card shows.
            media.append(h('img', { alt: '', draggable: 'false', class: 'thumb pending' }));
        }
        if (item.playlist) {
            // A playlist: its cover, how many videos, and "Download all".
            if (thumb) media.append(h('img', { src: thumb, alt: '', loading: 'lazy', draggable: 'false', class: 'thumb' }));
            media.classList.add('playlist');
        } else if (item.kind === 'audio') {
            // Sounds always show a waveform the panel draws itself; a cover, if there is one, sits beside it.
            const cover = item.thumbIsArt && thumb ? thumb : '';
            if (cover) media.style.setProperty('--cover', `url("${cover}")`);
            media.classList.toggle('has-cover', !!cover);
            media.append(h('div', { class: 'audio-face' },
                cover ? h('img', { class: 'cover', src: cover, alt: '', loading: 'lazy', draggable: 'false' }) : null,
                h('canvas', { class: 'wave' })));
        } else if (thumb) {
            media.append(h('img', { src: thumb, alt: '', loading: 'lazy', draggable: 'false', class: 'thumb' }));
        }
        if (item.sticker) media.classList.add('sticker'); // see-through background shows as a checkerboard
        media.append(h('span', { class: `badge src ${item.source}`, text: SITE_LABEL[item.source] || item.source }));
        if (item.playlist) media.append(h('span', { class: 'badge dur', text: item.playlist.count ? `Playlist · ${item.playlist.count}` : 'Playlist' }));
        else if (item.duration) media.append(h('span', { class: 'badge dur', text: fmtDuration(item.duration, item.kind) }));
        if (item.kind === 'video') media.append(h('span', { class: 'badge shape', text: cardShape(item.width, item.height), hidden: !cardShape(item.width, item.height) }));
        media.append(h('div', { class: 'flags' }));
        media.append(h('div', { class: 'playline' }));
        media.append(h('div', { class: 'progress' }, h('span')));

        const res = item.width && item.height && !item.sizeIsShape ? `${Math.min(item.width, item.height)}p` : '';
        const sub = h('div', { class: 'sub' }, item.author || SITE_LABEL[item.source]);
        if (item.source === 'openverse' && item.origin) sub.append(` · ${ORIGIN_LABEL[item.origin] || item.origin}`);
        if (item.source === 'link' && item.site) sub.append(` · ${item.site}`);
        // Library and "Your folders" show both kinds together: say which one it is.
        if (item.kind === 'audio' && !item.playlist && (state.site === 'library' || item.source === 'folders') && item.category) sub.append(item.category === 'music' ? ' · music' : ' · sound effect');
        if (item.kind === 'video' && res) sub.append(` · ${res}`);
        if (item.rightsUnknown) sub.append(' · ', h('span', { class: 'credit', text: 'check the rights', title: item.license }));
        else if (item.nc) sub.append(' · ', h('span', { class: 'credit', text: 'no commercial use', title: item.license }));
        else if (item.credit) sub.append(' · ', h('span', { class: 'credit', text: 'credit needed', title: item.license }));

        const card = h('div', {
            class: `card kind-${item.kind}${item.height > item.width * 1.05 ? ' tall' : ''}`, tabindex: '0', 'data-key': item.key,
        },
        media,
        h('div', { class: 'info' }, h('div', { class: 'title', text: item.title }), sub),
        h('div', { class: 'actions' },
            item.playlist
                ? h('button', { class: 'btn add', 'data-act': 'playlist', title: 'Download every video of this playlist into its own folder' }, icon('down'), 'Download all')
                : h('button', { class: 'btn add', 'data-act': 'add', title: 'Add at the playhead in the current timeline' }, icon('plus'), 'Add to timeline'),
            item.source === 'folders' || item.playlist ? null : h('button', { class: 'btn icon', 'data-act': 'download', title: 'Download to library', 'aria-label': 'Download' }, icon('down')),
            h('button', { class: 'btn icon', 'data-act': 'open', title: 'Preview', 'aria-label': 'Preview' }, icon('expand'))));

        paintFlags(card, item);
        card.addEventListener('mouseenter', () => startHover(card, item));
        card.addEventListener('mouseleave', () => stopHover(card));
        card.addEventListener('dragstart', e => e.preventDefault()); // dragging is handled below (needs a clear move)
        card.addEventListener('pointerdown', e => armDrag(e, card, () => item));
        if (item.kind === 'audio' && !item.playlist) waveObserver.observe(card);
        if (media.querySelector('img.pending')) thumbObserver.observe(card);
        // Sounds: right-click to correct music / sound effect.
        if (item.kind === 'audio' && !item.playlist) card.addEventListener('contextmenu', e => { e.preventDefault(); openCardMenu(e, item); });
        card.addEventListener('keydown', e => {
            if (e.key === 'Enter') openPlayer(item.key);
        });
        return card;
    }

    function paintFlags(card, item) {
        const flags = card.querySelector('.flags');
        flags.replaceChildren();
        if (item.inProject) flags.append(h('span', { class: 'badge inproj', title: 'Already in this project\'s Media Pool, it will be reused', text: 'In project' }));
        if (item.downloaded) flags.append(h('span', { class: 'badge have', title: `In your library (${qualityText(item.downloaded)}), no download needed` }, icon('check'), qualityText(item.downloaded)));
        const add = card.querySelector('[data-act=add]');
        if (add) {
            add.disabled = !state.resolve.connected;
            add.title = state.resolve.connected ? 'Add at the playhead in the current timeline' : 'Open this panel from Resolve (Workspace → Workflow Integrations) to add to the timeline';
        }
        const busy = state.busy.has(item.key);
        card.classList.toggle('busy', busy);
        const prog = card.querySelector('.progress');
        const f = state.busy.get(item.key);
        prog.classList.toggle('indeterminate', busy && f == null);
        prog.firstChild.style.width = f != null ? `${Math.round(f * 100)}%` : '';
    }

    function repaint(key) {
        const item = itemByKey(key);
        const card = document.querySelector(`.card[data-key="${CSS.escape(key)}"]`);
        if (item && card) paintFlags(card, item);
        if (state.playerIndex >= 0 && state.items[state.playerIndex]?.key === key) paintPlayer();
    }

    $('#grid').addEventListener('click', e => {
        const card = e.target.closest('.card');
        if (!card) return;
        if (dragJustHappened) { dragJustHappened = false; return; }
        const key = card.dataset.key;
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'add') return doAction('add', key);
        if (act === 'download') return doAction('download', key);
        if (act === 'playlist') return downloadAll(key);
        // An audio card's waveform seeks instead of opening the player.
        if (!act && itemByKey(key)?.kind === 'audio' && e.target.closest('.media') && hover.audio && hover.card === card) {
            // Measured on the waveform itself: on cards with a cover it sits beside the cover.
            const r = card.querySelector('canvas.wave').getBoundingClientRect();
            const at = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
            if (hover.audio.duration) hover.audio.currentTime = at * hover.audio.duration;
            return;
        }
        openPlayer(key);
    });

    // ---------- hover previews ----------
    const hover = { card: null, timer: null, video: null, audio: null, raf: 0 };

    // Every preview element made (hover, player), so closing can silence them all. Each one also
    // stops itself if it starts while no longer the current one (its audio, levelled copy or
    // YouTube link arrived after the player was closed or moved on).
    const previewEls = new Set();
    function trackPreview(el, isCurrent) {
        previewEls.add(el);
        el.addEventListener('play', () => { if (!isCurrent()) unloadMedia(el); });
        return el;
    }
    function unloadMedia(el) {
        previewEls.delete(el);
        el.pause();
        if (el.hasAttribute('src')) { el.removeAttribute('src'); el.load?.(); }
    }
    // Closing the player leaves the pointer over a card: no preview starts from that for a moment.
    let hoverQuietUntil = 0;

    function startHover(card, item) {
        if (performance.now() < hoverQuietUntil || !$('#player').hidden) return;
        stopHover();
        hover.card = card;
        hover.timer = setTimeout(async () => {
            if (!item.preview && item.lazy && !item.localFile && item.kind !== 'image') {
                if (!(await lookUpFiles(item)) || hover.card !== card) return;
            }
            if (item.hoverImage) {
                // Stickers: their animated picture (keeps the see-through background).
                const img = card.querySelector('img.thumb');
                if (img) { img.dataset.still = img.src; img.src = item.hoverImage; hover.img = img; }
                return;
            }
            if (item.playlist) return;
            let src = item.localFile && item.kind !== 'image' ? fileUrl(item.localFile) : item.preview;
            // YouTube and other yt-dlp sounds: a direct link to their audio (looked up ahead, see pumpWaves).
            if (!src && item.kind === 'audio' && item.ytdlp) {
                card.classList.add('loading');
                src = await stream(item);
                card.classList.remove('loading');
                if (hover.card !== card) return;
            }
            if (!src || item.kind === 'image') return;
            if (item.kind === 'video' && item.source === 'youtube') return; // YouTube plays in the big player
            if (item.kind === 'video') {
                const v = trackPreview(h('video', { src, muted: true, loop: true, playsinline: true, preload: 'auto' }), () => hover.video === v);
                v.muted = true;
                card.querySelector('.media').insertBefore(v, card.querySelector('.badge'));
                v.addEventListener('loadedmetadata', () => learnShape(item, v.videoWidth, v.videoHeight));
                v.play().catch(() => {});
                hover.video = v;
            } else if (item.kind === 'audio') {
                const which = whichFor(item) || 'preview';
                // Files on disk are measured in a moment; sites' previews start right away and are
                // levelled as soon as the measurement is in (cached after the first time).
                const level = which === 'local' ? await levelFor(item, which) : knownLevel(item, which);
                if (hover.card !== card) return;
                const a = trackPreview(new Audio(level ? level.url : src), () => hover.audio === a && hover.card === card);
                if (level) {
                    window.PreviewLevel.attach(a, level.gainDb);
                    if (level.peaks) setPeaks(item, level.peaks, true);
                } else {
                    playPlain(a);
                    if (which !== 'local') whenLevelled(item, which, a);
                }
                a.play().catch(() => {});
                hover.audio = a;
                card.classList.add('playing');
                const line = card.querySelector('.playline');
                const wave = card.querySelector('canvas.wave');
                const tick = () => {
                    // Across the waveform only (it starts after the cover, if the card has one).
                    if (a.duration) line.style.left = `${wave.offsetLeft + (a.currentTime / a.duration) * wave.offsetWidth}px`;
                    hover.raf = requestAnimationFrame(tick);
                };
                tick();
                a.addEventListener('ended', () => card.classList.remove('playing'));
            }
        }, item.kind === 'audio' ? 120 : 220);
    }

    // The audio link of a yt-dlp result (YouTube...), or null. Asked once per result.
    const streams = new Map();
    function stream(item) {
        if (!streams.has(item.key)) streams.set(item.key, api.previewStream(item.key).catch(() => null));
        return streams.get(item.key);
    }

    // Levels already measured this session (key|which -> result), so the next play is levelled from the start.
    const levelsKnown = new Map();
    function knownLevel(item, which) {
        return state.settings.levelPreviews === false ? null : levelsKnown.get(`${item.key}|${which}`) || null;
    }

    // Playing plainly now: turn it down once its loudness is known, draw its waveform, and remember the
    // level for the next play.
    function whenLevelled(item, which, el) {
        if (state.settings.levelPreviews === false || !window.PreviewLevel) {
            if (item.ytdlp) backgroundWave(item, which, true).then(w => w && w.peaks && setPeaks(item, w.peaks, true));
            return;
        }
        backgroundWave(item, which, true).then(w => {
            if (w && w.peaks) setPeaks(item, w.peaks, true);
            if (w && w.gainDb != null && w.gainDb < 0 && (hover.audio === el || playerMedia === el)) turnDown(el, w.gainDb);
        });
        levelFor(item, which).catch(() => null);
    }

    // Levelled preview ({ url, gainDb, peaks }) when Normalize is on, else null.
    async function levelFor(item, which) {
        if (state.settings.levelPreviews === false || !window.PreviewLevel) return null;
        const id = `${item.key}|${which}`;
        if (levelsKnown.has(id)) return levelsKnown.get(id);
        const r = await measureLevel(item, which);
        if (r) levelsKnown.set(id, r);
        return r;
    }

    async function measureLevel(item, which) {
        // Measured in the background; the panel only fetches the bytes (no decoding here).
        const w = await backgroundWave(item, which, true);
        if (w && w.gainDb != null) return window.PreviewLevel.prepareGiven(item.key, which, w.gainDb);
        return window.PreviewLevel.prepare(item.key, which); // no ffmpeg: measured in the panel
    }

    // Waveform + loudness from the main process (cached there): the file on disk, or the site's
    // preview (the big player's larger preview is the same sound, so it shares the measurement).
    // forLevel: the loudness is needed too (a site's waveform picture only gives the shape).
    const bgWaves = new Map();
    function backgroundWave(item, which, forLevel = false) {
        const local = which === 'local';
        const id = `${local ? 'l' : forLevel ? 'v' : 'p'}|${item.key}`;
        const call = local ? api.localWave : forLevel ? api.previewLevel : api.previewWave;
        if (!bgWaves.has(id)) bgWaves.set(id, call(item.key).catch(() => null));
        return bgWaves.get(id);
    }

    // Which audio the panel can read for this item: the file on disk, the site's preview, or none
    // (YouTube before downloading).
    function whichFor(item) {
        if (item.localFile || item.ready) return 'local';
        return item.preview ? 'preview' : null;
    }

    // ---------- shapes ----------
    function learnShape(item, w, hgt) {
        if (!w || !hgt || (item.width === w && item.height === hgt)) return;
        item.width = w; item.height = hgt;
        const card = document.querySelector(`.card[data-key="${CSS.escape(item.key)}"]`);
        if (card) {
            card.classList.toggle('tall', hgt > w * 1.05);
            const b = card.querySelector('.badge.shape');
            if (b) { b.textContent = cardShape(w, hgt); b.hidden = !b.textContent; }
        }
        if (state.playerIndex >= 0 && state.items[state.playerIndex] === item) paintPlayer();
    }

    // ---------- waveforms ----------
    // Drawn by the panel for every sound, from the same audio the levelling uses. Kept per
    // item so each sound is measured once; remembered between sessions in localStorage.
    const WAVES_KEY = 'sb-waves';
    const waves = (() => { try { return new Map(Object.entries(JSON.parse(localStorage.getItem(WAVES_KEY) || '{}'))); } catch { return new Map(); } })();
    let wavesSave = 0;

    // onlyNew: peaks that come with the levelling (hover, player) only fill in a missing waveform;
    // they'd look a bit different from the site's picture, so a drawn waveform isn't redrawn.
    function setPeaks(item, peaks, onlyNew = false) {
        if (!peaks || (onlyNew && waves.has(item.key))) return;
        waves.set(item.key, peaks);
        const card = document.querySelector(`.card[data-key="${CSS.escape(item.key)}"]`);
        if (card) drawWave(card.querySelector('canvas.wave'), peaks);
        if (state.playerIndex >= 0 && state.items[state.playerIndex] === item) drawWave($('#pStage canvas.wave'), peaks);
        clearTimeout(wavesSave);
        wavesSave = setTimeout(() => {
            try {
                while (waves.size > 1500) waves.delete(waves.keys().next().value);
                localStorage.setItem(WAVES_KEY, JSON.stringify(Object.fromEntries(waves)));
            } catch { /* storage full or blocked: waveforms are just redrawn next time */ }
        }, 1000);
    }

    function drawWave(canvas, peaks) {
        if (!canvas) return;
        const w = canvas.clientWidth || 300;
        const hgt = canvas.clientHeight || 60;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(hgt * dpr);
        const g = canvas.getContext('2d');
        g.scale(dpr, dpr);
        g.clearRect(0, 0, w, hgt);
        const color = getComputedStyle(canvas).color || '#9a9aa2';
        g.fillStyle = color;
        const bars = peaks ? peaks.length : 80;
        const bw = w / bars;
        for (let i = 0; i < bars; i++) {
            // No data yet: a flat, faint line.
            const v = peaks ? Math.max(0.04, peaks[i] / 255) : 0.03;
            const bh = v * (hgt - 4);
            g.globalAlpha = peaks ? 0.9 : 0.4;
            g.fillRect(i * bw + bw * 0.15, (hgt - bh) / 2, Math.max(1, bw * 0.7), bh);
        }
    }

    // Your own files: thumbnails made in the background when the card scrolls into view.
    const thumbObserver = new IntersectionObserver(entries => {
        for (const en of entries) {
            if (!en.isIntersecting) continue;
            thumbObserver.unobserve(en.target);
            const img = en.target.querySelector('img.pending');
            api.localThumb(en.target.dataset.key).then(p => {
                if (!p || !img) return;
                img.onload = () => {
                    img.classList.remove('pending');
                    const item = itemByKey(en.target.dataset.key);
                    // A video's thumbnail has its shape.
                    if (item && item.kind === 'video') learnShape(item, img.naturalWidth, img.naturalHeight);
                };
                img.src = fileUrl(p);
            }).catch(() => {});
        }
    }, { rootMargin: '300px' });

    // Cards on screen get their waveform, made in the background a few at a time. Cards scrolled
    // past before their turn leave the queue, so the ones you're looking at come first.
    let waveQueue = [];
    let waveBusy = 0;
    const waveObserver = new IntersectionObserver(entries => {
        for (const en of entries) {
            const item = itemByKey(en.target.dataset.key);
            if (!item) { waveObserver.unobserve(en.target); continue; }
            if (!en.isIntersecting) { waveQueue = waveQueue.filter(i => i !== item); continue; }
            const canvas = en.target.querySelector('canvas.wave');
            if (waves.has(item.key)) { waveObserver.unobserve(en.target); drawWave(canvas, waves.get(item.key)); continue; }
            if (item.peaks) { waveObserver.unobserve(en.target); setPeaks(item, item.peaks); continue; }
            drawWave(canvas, null);
            if (!waveQueue.includes(item)) waveQueue.push(item);
        }
        pumpWaves();
    }, { rootMargin: '200px' });

    async function pumpWaves() {
        while (waveBusy < 6 && waveQueue.length) {
            const item = waveQueue.shift();
            if (waves.has(item.key)) continue;
            waveBusy++;
            (async () => {
                try {
                    if (item.lazy && !item.localFile) await lookUpFiles(item, { quiet: true });
                    // YouTube sounds: only the link now (so hovering plays at once); their waveform comes
                    // from the audio once you've listened.
                    if (item.ytdlp && !item.preview && !item.localFile && !item.ready) { await stream(item); return; }
                    const which = whichFor(item);
                    const w = which && await backgroundWave(item, which);
                    if (w && w.peaks) setPeaks(item, w.peaks);
                    else if (which && !w && window.PreviewLevel) {
                        // No ffmpeg: the panel decodes it itself (slower).
                        const r = await window.PreviewLevel.prepare(item.key, which);
                        if (r && r.peaks) setPeaks(item, r.peaks);
                    }
                } catch { /* no waveform for this one */ } finally {
                    waveBusy--;
                    pumpWaves();
                }
            })();
        }
    }

    function fmtGain(db) {
        if (Math.abs(db) < 0.5) return 'already at a normal level';
        return `${db > 0 ? 'turned up' : 'turned down'} ${Math.abs(db).toFixed(1)} dB`;
    }

    // NASA/Archive results only get their file list when first previewed.
    async function lookUpFiles(item, { quiet = false } = {}) {
        if (!item.lazy) return true;
        try {
            Object.assign(item, await api.resolvePreview(item.key));
            const card = document.querySelector(`.card[data-key="${CSS.escape(item.key)}"]`);
            const dur = card && card.querySelector('.badge.dur');
            if (card && item.duration && !dur) card.querySelector('.media').append(h('span', { class: 'badge dur', text: fmtDuration(item.duration, item.kind) }));
            return true;
        } catch (e) {
            if (!quiet) toast(e.message, 'err');
            return false;
        }
    }

    function stopHover(card) {
        if (card && hover.card !== card) return;
        clearTimeout(hover.timer);
        cancelAnimationFrame(hover.raf);
        if (hover.video) { unloadMedia(hover.video); hover.video.remove(); }
        if (hover.audio) unloadMedia(hover.audio);
        if (hover.img && hover.img.dataset.still) hover.img.src = hover.img.dataset.still;
        if (hover.card) hover.card.classList.remove('playing');
        hover.card = hover.video = hover.audio = hover.img = null;
    }

    // ---------- actions ----------
    async function doAction(act, key, opts) {
        const item = itemByKey(key);
        if (!item) return;
        if (state.busy.has(key) && act === 'download') return;
        if (!item.downloaded) { state.busy.set(key, null); repaint(key); }
        try {
            if (act === 'download') {
                const r = await api.download(key, opts);
                item.downloaded = r.quality; item.ready = true;
                const norm = r.normalized ? ' and normalized' : '';
                toast(r.reused ? `Already in your library (${qualityText(r.quality)})${norm}, nothing downloaded.` : `Downloaded ${qualityText(r.quality)}${norm}.`, 'ok');
            } else if (act === 'add') {
                const r = await api.addToTimeline(key, opts);
                item.downloaded = r.quality; item.ready = true; item.inProject = true;
                const where = `${r.trackType === 'audio' ? 'A' : 'V'}${r.track}`;
                const from = r.reused ? 'from your library' : 'downloaded';
                toast(`Added to ${where} at the playhead (${from}${r.imported ? '' : ', reused the clip already in this project'}).`, 'ok');
            } else if (act === 'import') {
                const r = await api.importToPool(key, opts);
                item.downloaded = r.quality; item.ready = true; item.inProject = true;
                toast(r.imported ? 'Imported into the Media Pool (Stock Library bin).' : 'Already in this project\'s Media Pool.', 'ok');
            }
        } catch (e) {
            errorToast(e);
        } finally {
            state.busy.delete(key);
            repaint(key);
            // A freshly downloaded sound can now be read from disk: draw its waveform.
            if (item.kind === 'audio' && item.ready && !waves.has(item.key)) { waveQueue.push(item); pumpWaves(); }
        }
    }

    // Every video of a playlist, into a folder named after it. Tracks you already have are skipped.
    async function downloadAll(key, opts) {
        const item = itemByKey(key);
        if (!item || state.busy.has(key)) return;
        state.busy.set(key, null); repaint(key);
        toast(`Downloading “${item.title}”… tracks you already have are skipped.`);
        try {
            const r = await api.downloadPlaylist(key, opts || playlistOpts(item));
            const parts = [`${r.downloaded} downloaded`];
            if (r.already) parts.push(`${r.already} already there`);
            if (r.failed.length) parts.push(`${r.failed.length} failed`);
            toast(`“${item.title}”: ${parts.join(', ')}.`, r.failed.length ? '' : 'ok', { label: 'Show folder', run: () => api.openPlaylistFolder(key).catch(e => toast(e.message, 'err')) });
            if (r.failed.length) {
                const list = r.failed.slice(0, 6).map(f => `${f.title} (${f.reason})`).join('; ');
                showNotices([{ message: `Not downloaded from “${item.title}”: ${list}${r.failed.length > 6 ? `; and ${r.failed.length - 6} more` : ''}` }]);
                if (r.updateYtdlp) errorToast(new Error('yt-dlp couldn\'t download these. Updating yt-dlp usually fixes it.'));
            }
        } catch (e) {
            errorToast(e);
        } finally {
            state.busy.delete(key);
            repaint(key);
        }
    }

    function playlistOpts(item) {
        const open = state.items[state.playerIndex] === item && !$('#player').hidden;
        const opts = {};
        if (open && item.kind !== 'audio') opts.mode = $('#pYtMode').value;
        if (open && !$('#pSaveAsRow').hidden) opts.category = $('#pSaveAs').value;
        return opts;
    }

    const CAT_WORD = { music: 'music', sfx: 'a sound effect' };
    const CAT_FOLDER = { music: 'Music', sfx: 'Sound effects' };

    // Music or sound effect, corrected. A downloaded file moves to the right folder unless a
    // Resolve project already uses it (then it stays put, so nothing goes offline).
    async function setCategory(item, category) {
        if (!item || (item.category === 'music') === (category === 'music')) return;
        try {
            const r = await api.setCategory(item.key, category);
            item.category = category;
            let msg = `Marked as ${CAT_WORD[category]}.`;
            if (r.ownFile) msg += ' It\'s your own file, so it stays where it is.';
            else if (!r.downloaded) msg += ` It'll be saved to your ${CAT_FOLDER[category]} folder.`;
            else if (r.moved) msg += ` Moved it to your ${CAT_FOLDER[category]} folder.`;
            else if (r.inUse) msg += ' The file stays where it is, because a Resolve project uses it.';
            const tab = category === 'music' ? 'Music' : 'Sound';
            if (isSound(state.kind) && state.kind !== (category === 'music' ? 'music' : 'audio') && item.source !== 'folders') msg += ` From now on it shows under ${tab}.`;
            toast(msg, 'ok');
            const card = document.querySelector(`.card[data-key="${CSS.escape(item.key)}"]`);
            if (card) card.classList.toggle('moved-away', isSound(state.kind) && state.site !== 'library' && item.source !== 'folders' && state.kind !== (category === 'music' ? 'music' : 'audio'));
            if (state.items[state.playerIndex] === item) paintPlayer();
        } catch (e) { toast(e.message, 'err'); }
    }

    function openCardMenu(e, item) {
        const menu = $('#cardMenu');
        const music = item.category === 'music';
        const opt = (cat, label) => h('button', { role: 'menuitemradio', 'aria-checked': String((cat === 'music') === music), onclick: () => { closeCardMenu(); setCategory(item, cat); } }, label);
        menu.replaceChildren(h('div', { class: 'menu-head', text: 'This is…' }), opt('sfx', 'A sound effect'), opt('music', 'Music'));
        menu.hidden = false;
        const r = menu.getBoundingClientRect();
        menu.style.left = `${Math.min(e.clientX, window.innerWidth - r.width - 8)}px`;
        menu.style.top = `${Math.min(e.clientY, window.innerHeight - r.height - 8)}px`;
        menu.querySelector('button').focus();
    }
    function closeCardMenu() { $('#cardMenu').hidden = true; }
    document.addEventListener('mousedown', e => { if (!e.target.closest('#cardMenu')) closeCardMenu(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeCardMenu(); });
    $('#scroller').addEventListener('scroll', closeCardMenu, { passive: true });

    api.onProgress(({ key, fraction, done, quality }) => {
        if (done) {
            state.busy.delete(key);
            const item = itemByKey(key);
            if (item && quality) item.downloaded = quality;
        } else {
            state.busy.set(key, fraction);
        }
        repaint(key);
    });

    // Dragging starts only after a clear move (15 px with the button held), so a click with a
    // little wobble is still a click. A clip that isn't on disk yet only starts downloading
    // on a longer drag (40 px or out of the card), then you drag it again when it's ready.
    const DRAG_PX = 15;
    const DOWNLOAD_DRAG_PX = 40;
    let drag = null;
    let dragJustHappened = false;

    function armDrag(e, el, getItem) {
        if (e.button !== 0 || e.target.closest('button, input, select, a, iframe, audio, video[controls]')) return;
        drag = { x: e.clientX, y: e.clientY, el, getItem, asked: false };
    }

    document.addEventListener('pointermove', e => {
        if (!drag) return;
        if (!(e.buttons & 1)) { drag = null; return; }
        const dist = Math.hypot(e.clientX - drag.x, e.clientY - drag.y);
        if (dist < DRAG_PX) return;
        dragJustHappened = true; // moved this far: it's a drag, never a click
        const item = drag.getItem();
        if (!item) { drag = null; return; }
        if (item.ready) {
            stopHover();
            dragJustHappened = true;
            drag = null;
            api.startDrag(item.key);
            return;
        }
        const outside = !drag.el.contains(document.elementFromPoint(e.clientX, e.clientY));
        if (!drag.asked && (dist >= DOWNLOAD_DRAG_PX || outside)) {
            drag.asked = true;
            dragJustHappened = true;
            stopHover();
            if (state.busy.has(item.key)) toast('Still downloading, drag it again in a moment.');
            else {
                toast(item.downloaded ? 'Preparing the file… drag it again in a moment.' : 'Downloading… drag it again once the green check appears.');
                doAction('download', item.key, playerOpts(item));
            }
        }
    });
    document.addEventListener('pointerup', () => {
        drag = null;
        // A click event follows pointerup; let it see dragJustHappened, then forget it.
        setTimeout(() => { dragJustHappened = false; }, 0);
    });

    // ---------- player ----------
    let playerMedia = null;
    let playerRaf = 0;

    function openPlayer(key) {
        const idx = state.items.findIndex(i => i.key === key);
        if (idx < 0) return;
        stopHover();
        state.playerIndex = idx;
        $('#player').hidden = false;
        buildStage();
        paintPlayer();
        $('#pClose').focus();
        refreshLazyStage();
    }

    async function refreshLazyStage() {
        const item = state.items[state.playerIndex];
        if (!item || !item.lazy || item.localFile) return;
        if (await lookUpFiles(item) && state.items[state.playerIndex] === item) { buildStage(); paintPlayer(); }
    }

    function closePlayer() {
        cancelAnimationFrame(playerRaf);
        playerMedia = null;
        stopHover();
        for (const el of [...previewEls]) unloadMedia(el);
        hoverQuietUntil = performance.now() + 400;
        $('#pStage').replaceChildren();
        $('#player').hidden = true;
        const key = state.items[state.playerIndex]?.key;
        state.playerIndex = -1;
        if (key) document.querySelector(`.card[data-key="${CSS.escape(key)}"]`)?.focus();
    }

    function stepPlayer(d) {
        const n = state.playerIndex + d;
        if (n < 0 || n >= state.items.length) return;
        state.playerIndex = n;
        buildStage();
        paintPlayer();
        refreshLazyStage();
    }

    function buildStage() {
        cancelAnimationFrame(playerRaf);
        if (playerMedia) unloadMedia(playerMedia);
        const item = state.items[state.playerIndex];
        const stage = $('#pStage');
        const local = item.localFile ? fileUrl(item.localFile) : '';
        const embedded = item.kind !== 'image' && item.embed && !local && (item.kind !== 'audio' || item.playlist || item.noStream);
        if (item.stillPreview && !local) {
            // Stickers: the animated picture on a checkerboard, so the see-through parts show.
            playerMedia = null;
            stage.className = 'stage sticker';
            stage.replaceChildren(h('img', { src: item.stillPreview, alt: item.title }));
            paintYtRow(item);
            return;
        }
        stage.className = 'stage' + (item.kind === 'audio' && !embedded ? ' audio' : '');
        if (embedded) {
            // YouTube before downloading (videos and sounds): their own player.
            playerMedia = null;
            stage.replaceChildren(h('iframe', {
                src: item.embed, class: 'yt-frame', title: item.title, allow: 'autoplay; encrypted-media; picture-in-picture', allowfullscreen: true,
                referrerpolicy: 'strict-origin-when-cross-origin',
            }));
        } else if (item.kind === 'video' && !local && !item.previewLarge && !item.preview) {
            // A pasted link (yt-dlp): no preview before downloading, just its picture.
            playerMedia = null;
            stage.replaceChildren(item.thumb ? h('img', { src: item.thumb, alt: item.title }) : '', h('div', { class: 'level-note muted small', text: 'Download it (or press Add to timeline) to watch it here, or open it on the site.' }));
        } else if (item.kind === 'video') {
            const v = trackPreview(h('video', { src: local || item.previewLarge || item.preview, poster: item.thumb || '', controls: true, autoplay: true, loop: true, playsinline: true }), () => playerMedia === v);
            playerMedia = v;
            playPlain(playerMedia);
            playerMedia.addEventListener('loadedmetadata', () => learnShape(item, v.videoWidth, v.videoHeight));
            stage.replaceChildren(playerMedia);
        } else if (item.kind === 'image') {
            playerMedia = null;
            stage.replaceChildren(h('img', { src: local || item.previewLarge || item.preview || item.thumb, alt: item.title }),
                item.previewNote ? h('div', { class: 'level-note muted small', text: item.previewNote }) : '');
        } else {
            const line = h('div', { class: 'playline' });
            const canvas = h('canvas', { class: 'wave' });
            const wave = h('div', { class: 'wave-box' }, canvas, line);
            const note = h('div', { class: 'level-note muted small' });
            const me = trackPreview(h('audio', { controls: true, autoplay: true }), () => playerMedia === me);
            playerMedia = me;
            const which = item.localFile || item.ready ? 'local' : item.previewLarge ? 'previewLarge' : 'preview';
            (async () => {
                // Plays at once: files on disk levelled (quick), sites' previews plainly until measured.
                let level = which === 'local' ? await levelFor(item, which) : knownLevel(item, which);
                let plain = local || item.previewLarge || item.preview;
                if (!level && !plain && item.ytdlp) {
                    note.textContent = 'Getting the audio…';
                    plain = await stream(item);
                    if (!plain && item.embed) { item.noStream = true; if (playerMedia === me) buildStage(); return; }
                    note.textContent = '';
                }
                if (playerMedia !== me) return; // moved on to another result meanwhile
                if (level) {
                    me.src = level.url;
                    window.PreviewLevel.attach(me, level.gainDb);
                    note.textContent = `Normalize: ${fmtGain(level.gainDb)}`;
                    if (level.peaks) setPeaks(item, level.peaks, true);
                } else if (plain) {
                    me.src = plain;
                    playPlain(me);
                    if (which !== 'local') whenLevelled(item, which, me);
                } else {
                    note.textContent = item.ytdlp ? 'Download it (or press Add to timeline) to hear it here, or open it on the site.' : 'No preview available.';
                }
                if (me.src) me.play().catch(() => {});
            })();
            let pick = null;
            const at = e => { const r = wave.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
            wave.addEventListener('pointerdown', e => { if (e.button === 0) { pick = { from: at(e), moved: false }; wave.setPointerCapture(e.pointerId); } });
            wave.addEventListener('pointermove', e => {
                const dur = playerMedia && playerMedia.duration;
                if (!pick || !dur) return;
                const to = at(e);
                if (Math.abs(to - pick.from) * wave.clientWidth < 5 && !pick.moved) return;
                pick.moved = true;
                $('#pPartStart').value = fmtTime(Math.min(pick.from, to) * dur);
                $('#pPartEnd').value = fmtTime(Math.max(pick.from, to) * dur);
                paintPartMark();
            });
            wave.addEventListener('pointerup', e => {
                const dur = playerMedia && playerMedia.duration;
                if (pick && !pick.moved && dur) { playerMedia.currentTime = at(e) * dur; playerMedia.play(); }
                // A picked part plays from its start.
                if (pick && pick.moved && dur) { playerMedia.currentTime = parseTime($('#pPartStart').value) || 0; playerMedia.play(); }
                pick = null;
            });
            me.addEventListener('loadedmetadata', paintPartMark);
            const tick = () => {
                if (playerMedia && playerMedia.duration) line.style.left = `${(playerMedia.currentTime / playerMedia.duration) * 100}%`;
                playerRaf = requestAnimationFrame(tick);
            };
            tick();
            stage.replaceChildren(wave, playerMedia, note);
            requestAnimationFrame(() => drawWave(canvas, waves.get(item.key) || null));
        }
        paintYtRow(item);
    }

    // yt-dlp downloads (YouTube, pasted links): per-clip download choice, reset for each clip.
    function paintYtRow(item) {
        const yt = !!item.ytdlp;
        $('#pYt').hidden = !yt;
        if (yt) {
            const audioOnly = item.kind === 'audio' || (item.source === 'link' && !item.hasVideo && !item.playlist);
            $('#pYtMode').value = audioOnly ? 'audio' : state.settings.youtubeMode || 'av';
            $('#pYtMode').disabled = audioOnly;
        }
        paintSaveAs(item);
        paintPartRow(item);
    }

    // "Save as: sound effect / music": for sounds, and audio-only downloads of videos and playlists.
    function paintSaveAs(item) {
        const audio = item.kind === 'audio' || (item.ytdlp && $('#pYtMode').value === 'audio');
        $('#pSaveAsRow').hidden = !audio || item.texture;
        $('#pSaveAs').value = item.category === 'music' ? 'music' : 'sfx';
    }
    $('#pYtMode').addEventListener('change', () => { const item = current(); if (item) paintSaveAs(item); });
    $('#pSaveAs').addEventListener('change', () => {
        const item = current();
        if (!item) return;
        // A playlist isn't a library entry: its choice is used when "Download all" runs.
        if (item.playlist) { item.category = $('#pSaveAs').value; paintPlayer(); return; }
        setCategory(item, $('#pSaveAs').value);
    });

    // "1:20", "80" or "1:02:03" -> seconds; NaN when unreadable.
    function parseTime(t) {
        const parts = String(t || '').trim().split(':').map(Number);
        if (!parts.length || parts.some(x => !Number.isFinite(x) || x < 0)) return NaN;
        return parts.reduce((acc, x) => acc * 60 + x, 0);
    }

    // The choices in the open player for this item: the yt-dlp version, and the part for the timeline
    // (the whole file is always downloaded). Nothing when the player isn't showing it (Settings decide).
    function playerOpts(item) {
        if (!item || state.items[state.playerIndex] !== item || $('#player').hidden) return undefined;
        const opts = {};
        if (item.ytdlp) opts.mode = $('#pYtMode').value;
        const part = readPart(item);
        if (part === null) return null;
        if (part) opts.part = part;
        return opts;
    }

    // ---------- only a part on the timeline ----------
    // { start, end } in seconds, undefined when no part is set, null (with a message) when it doesn't make sense.
    function readPart(item, quiet = false) {
        if ($('#pPart').hidden) return undefined;
        const a = $('#pPartStart').value.trim();
        const b = $('#pPartEnd').value.trim();
        if (!a && !b) return undefined;
        const start = a ? parseTime(a) : 0;
        const end = b ? parseTime(b) : item.duration || (playerMedia && playerMedia.duration) || NaN;
        if (!(end > start)) {
            if (!quiet) toast('“Only a part”: the end has to be after the start, e.g. 1:20 to 1:45.', 'err');
            return null;
        }
        return { start, end };
    }

    function fmtTime(sec) {
        const m = Math.floor(sec / 60);
        const s = sec - m * 60;
        return `${m}:${s < 10 ? '0' : ''}${s.toFixed(s % 1 ? 1 : 0)}`;
    }

    function paintPartRow(item) {
        const can = (item.kind === 'audio' || item.kind === 'video') && !item.playlist && !item.sticker && !item.gif;
        $('#pPart').hidden = !can;
        $('#pPartStart').value = '';
        $('#pPartEnd').value = '';
        // "Start/End here" need a preview the panel plays itself (not YouTube's own player).
        $('#pPartBtns').hidden = !playerMedia;
        $('#pPartHint').textContent = item.kind === 'audio'
            ? 'The whole file is downloaded once; only this part goes on the timeline. Drag across the waveform to pick it.'
            : 'The whole file is downloaded once; only this part goes on the timeline.';
        paintPartMark();
    }

    // The picked part, shaded on the player's waveform.
    function paintPartMark() {
        const box = $('#pStage .wave-box');
        if (!box) return;
        let mark = box.querySelector('.part-mark');
        const item = current();
        const part = item && readPart(item, true);
        const dur = (playerMedia && playerMedia.duration) || (item && item.duration) || 0;
        if (!part || !dur) { if (mark) mark.remove(); return; }
        if (!mark) { mark = h('div', { class: 'part-mark' }); box.append(mark); }
        mark.style.left = `${Math.max(0, part.start / dur) * 100}%`;
        mark.style.width = `${Math.max(0, Math.min(1, part.end / dur) - part.start / dur) * 100}%`;
    }

    for (const id of ['#pPartStart', '#pPartEnd']) $(id).addEventListener('input', paintPartMark);
    $('#pPartIn').addEventListener('click', () => { if (playerMedia) { $('#pPartStart').value = fmtTime(playerMedia.currentTime); paintPartMark(); } });
    $('#pPartOut').addEventListener('click', () => { if (playerMedia) { $('#pPartEnd').value = fmtTime(playerMedia.currentTime); paintPartMark(); } });
    $('#pPartClear').addEventListener('click', () => { $('#pPartStart').value = ''; $('#pPartEnd').value = ''; paintPartMark(); });

    function playerAction(act) {
        const item = current();
        const opts = playerOpts(item);
        if (opts === null) return;
        doAction(act, item.key, opts);
    }

    function paintPlayer() {
        const item = state.items[state.playerIndex];
        if (!item) return;
        $('#pTitle').replaceChildren(
            item.kind === 'audio' && item.thumbIsArt && item.thumb ? h('img', { class: 'p-cover', src: item.thumb, alt: '' }) : '',
            h('span', { text: item.title }));
        const by = $('#pByline');
        by.replaceChildren('by ');
        by.append(item.authorUrl ? h('a', { text: item.author || 'unknown', onclick: () => api.openExternal(item.authorUrl) }) : (item.author || 'unknown'));
        by.append(` on ${SITE_LABEL[item.source]}`);

        const facts = [
            ['Type', item.playlist ? `Playlist${item.playlist.count ? ` · ${item.playlist.count} videos` : ''}` : item.texture ? 'Texture' : item.gif ? (item.sticker ? 'Sticker (see-through background)' : 'GIF (downloads as MP4)') : { video: 'Video', image: 'Image', audio: item.category === 'music' ? 'Music' : 'Sound effect' }[item.kind]],
            item.duration ? ['Length', fmtDuration(item.duration, item.kind)] : null,
            item.kind === 'video' ? ['Shape', shapeText(item.width, item.height) || 'shown once the video loads'] : null,
            item.width && item.height && !item.sizeIsShape ? ['Size', `${item.width} × ${item.height}`] : null,
            ['License', item.license, item.credit ? 'Credit the author' : 'No credit needed'],
            item.playlist ? ['Saved to', `${playlistFolder(item)}\\${item.title}`, 'tracks you already have are skipped']
                : ['Library', item.downloaded === 'your file' ? 'Found in your yt-dlp folder, will be used' : item.downloaded ? `Downloaded (${qualityText(item.downloaded)}), will be reused` : 'Not downloaded yet'],
            state.resolve.connected && !item.playlist ? ['This project', item.inProject ? 'Already in the Media Pool' : 'Not in the Media Pool yet'] : null,
        ].filter(Boolean);
        $('#pFacts').replaceChildren(...facts.flatMap(([k, v, note]) => [
            h('dt', { text: k }),
            h('dd', {}, v, note ? h('span', { class: item.credit ? 'warn' : 'muted', text: ` · ${note}` }) : null),
        ]));

        const pl = !!item.playlist;
        for (const id of ['#pAdd', '#pImport', '#pDownload', '#pFolder', '#pDrag']) $(id).hidden = pl;
        $('#pDownloadAll').hidden = !pl;
        $('#pDownloadAll').disabled = state.busy.has(item.key);
        $('#pAdd').disabled = !state.resolve.connected;
        $('#pAdd').title = state.resolve.connected ? '' : 'Open this panel from Resolve to add to the timeline';
        $('#pImport').disabled = !state.resolve.connected;
        $('#pDownload').disabled = !!item.downloaded && item.source !== 'youtube';
        $('#pDownload').hidden = pl || item.source === 'folders';
        $('#pDownload').lastChild.textContent = item.downloaded ? 'In library' : 'Download';
        $('#pFolder').disabled = !item.downloaded;
        $('#pPage').disabled = !item.pageUrl;
        $('#pPrev').disabled = state.playerIndex <= 0;
        $('#pNext').disabled = state.playerIndex >= state.items.length - 1;
        const busy = state.busy.has(item.key);
        $('#pProgress').hidden = !busy;
        const f = state.busy.get(item.key);
        $('#pProgress').firstChild.style.width = f != null ? `${Math.round(f * 100)}%` : '35%';
        $('#pDrag').querySelector('span').textContent = item.ready ? 'Drag into Resolve' : item.downloaded ? 'Drag into Resolve (prepares the file first)' : 'Drag into Resolve (downloads first)';
        $('#pPage').lastChild.textContent = item.source === 'youtube' ? 'Open on YouTube' : 'Open on site';
    }

    // Where a playlist's folder goes, for the player's facts (the main process decides for real).
    function playlistFolder(item) {
        const s = state.settings;
        const group = $('#pYtMode').value === 'audio' || item.kind === 'audio' ? (item.category === 'music' ? 'music' : 'sfx') : 'video';
        return (s.saveDirs || {})[group] || joinPath(s.libraryDir || '', SAVE_SUB[group]);
    }

    const current = () => state.items[state.playerIndex];
    $('#pClose').addEventListener('click', closePlayer);
    $('#player').addEventListener('click', e => { if (e.target.id === 'player') closePlayer(); });
    $('#pPrev').addEventListener('click', () => stepPlayer(-1));
    $('#pNext').addEventListener('click', () => stepPlayer(1));
    $('#pAdd').addEventListener('click', () => playerAction('add'));
    $('#pImport').addEventListener('click', () => playerAction('import'));
    $('#pDownload').addEventListener('click', () => playerAction('download'));
    $('#pDownloadAll').addEventListener('click', () => { const item = current(); if (item) downloadAll(item.key, playlistOpts(item)); });
    $('#pFolder').addEventListener('click', () => api.showInFolder(current().key).catch(e => toast(e.message, 'err')));
    $('#pPage').addEventListener('click', () => api.openExternal(current().pageUrl));
    $('#pDrag').addEventListener('pointerdown', e => armDrag(e, $('#pDrag'), current));

    document.addEventListener('keydown', e => {
        if ($('#player').hidden || $('#settings').open || $('#creditsDlg').open) {
            if (e.key === '/' && document.activeElement !== $('#q')) { e.preventDefault(); $('#q').focus(); }
            return;
        }
        if (e.key === 'Escape') closePlayer();
        else if (e.key === 'ArrowRight') stepPlayer(1);
        else if (e.key === 'ArrowLeft') stepPlayer(-1);
        else if (e.key === ' ' && playerMedia && !['BUTTON', 'INPUT', 'SELECT'].includes(e.target.tagName) && e.target !== playerMedia) {
            e.preventDefault();
            playerMedia.paused ? playerMedia.play() : playerMedia.pause();
        }
    });

    // ---------- settings ----------
    const form = $('#settingsForm');

    const SAVE_LABEL = { video: 'Videos', sfx: 'Sound effects', music: 'Music', image: 'Images & textures' };
    const SAVE_SUB = { video: 'Videos', sfx: 'Sound Effects', music: 'Music', image: 'Images' };

    function status(el, ok, text) {
        el.textContent = text || '';
        el.classList.toggle('ok', ok === true);
        el.classList.toggle('bad', ok === false);
    }

    function joinPath(a, b) { return `${String(a).replace(/[\\/]+$/, '')}\\${b}`; }

    function fillSettings() {
        const s = state.settings;
        paintKeys();
        for (const el of form.elements) {
            if (!el.name || !(el.name in s)) continue;
            if (el.type === 'checkbox') el.checked = !!s[el.name];
            else el.value = s[el.name] ?? '';
        }
        paintSites();
        // Where files go
        const dirs = s.saveDirs || {};
        $('#saveDirs').replaceChildren(
            h('div', { class: 'dir-row' }, h('span', { class: 'dir-name', text: 'Library folder' }),
                h('code', { text: s.libraryDir, title: 'The list of what you have, thumbnails, and the default place for the folders below' }),
                h('span', { class: 'dir-btns' },
                    h('button', { class: 'btn', type: 'button', text: 'Change…', onclick: chooseLibrary }),
                    h('button', { class: 'btn', type: 'button', text: 'Open', onclick: () => api.openLibraryFolder().catch(e => toast(e.message, 'err')) }))),
            ...Object.keys(SAVE_LABEL).map(g => h('div', { class: 'dir-row' },
                h('span', { class: 'dir-name', text: SAVE_LABEL[g] }),
                h('code', { text: dirs[g] || joinPath(s.libraryDir, SAVE_SUB[g]), class: dirs[g] ? '' : 'default' }),
                h('span', { class: 'dir-btns' },
                    h('button', { class: 'btn', type: 'button', text: 'Change…', onclick: () => chooseSaveDir(g, false) }),
                    dirs[g] ? h('button', { class: 'btn ghost', type: 'button', text: 'Default', onclick: () => chooseSaveDir(g, true) }) : null))));
        paintFolders();
        paintBins();
        status($('#fsState'), s.freesoundToken ? true : null, s.freesoundToken ? 'Logged in: original files are on' : 'Not logged in (you get high-quality MP3s)');
        $('#fsLogin').textContent = s.freesoundToken ? 'Log out' : 'Log in to Freesound';
        paintTools();
    }

    // ---------- Media Pool bins ----------
    const BIN_LABEL = { video: 'Videos', sfx: 'Sound effects', music: 'Music', image: 'Images & textures', gif: 'GIFs' };
    const BIN_DEFAULT = { video: 'Stock Library/Videos', sfx: 'Stock Library/Sounds', music: 'Stock Library/Music', image: 'Stock Library/Images', gif: 'Stock Library/GIFs' };

    // The bins being edited: this project's own (when "Only for this project" is on), else everyone's.
    function binConfig() {
        const s = state.settings;
        const own = state.resolve.projectId && (s.projectBins || {})[state.resolve.projectId];
        return own ? { own: true, bins: own.bins || {}, current: !!own.current } : { own: false, bins: s.poolBins || {}, current: !!s.poolBinsCurrent };
    }

    function paintBins() {
        const cfg = binConfig();
        const pid = state.resolve.projectId;
        $('#binsProject').disabled = !pid;
        $('#binsProject').checked = cfg.own;
        $('#binsProjectText').textContent = pid ? `Only for this project (${state.resolve.project})` : 'Only for this project (open the panel from Resolve with a project open)';
        $('#binsCurrent').checked = cfg.current;
        $('#poolBins').replaceChildren(...Object.keys(BIN_LABEL).map(g => h('div', { class: 'dir-row' },
            h('span', { class: 'dir-name', text: BIN_LABEL[g] }),
            h('input', { 'data-bin': g, value: cfg.bins[g] || '', placeholder: BIN_DEFAULT[g], spellcheck: 'false', disabled: cfg.current, 'aria-label': `Media Pool bin for ${BIN_LABEL[g]}` }),
            h('span'))));
    }

    async function saveBins({ own = binConfig().own } = {}) {
        const bins = Object.fromEntries([...document.querySelectorAll('#poolBins [data-bin]')].map(i => [i.dataset.bin, i.value.trim().replace(/\\/g, '/')]));
        const current = $('#binsCurrent').checked;
        const pid = state.resolve.projectId;
        const projectBins = { ...(state.settings.projectBins || {}) };
        let patch;
        if (own && pid) {
            projectBins[pid] = { bins, current };
            patch = { projectBins };
        } else {
            if (pid) delete projectBins[pid];
            patch = { poolBins: bins, poolBinsCurrent: current, projectBins };
        }
        try { state.settings = await api.saveSettings(patch); flashSaved(); } catch (e) { toast(e.message, 'err'); }
        paintBins();
    }
    $('#poolBins').addEventListener('change', () => saveBins());
    $('#binsCurrent').addEventListener('change', () => saveBins());
    // Switching "only this project" on starts from everyone's bins; switching it off drops this project's own.
    $('#binsProject').addEventListener('change', () => saveBins({ own: $('#binsProject').checked }));

    async function chooseSaveDir(group, reset) {
        try { state.settings = await api.chooseSaveDir(group, reset); fillSettings(); } catch (e) { toast(e.message, 'err'); }
    }

    async function chooseLibrary() {
        try { state.settings = await api.chooseLibraryDir(); fillSettings(); } catch (e) { toast(e.message, 'err'); }
    }

    // ffmpeg / yt-dlp found? In plain words, green or red.
    async function paintTools() {
        status($('#ffmpegState'), null, 'Looking for ffmpeg…');
        status($('#ytdlpState'), null, 'Looking for yt-dlp…');
        try {
            const t = await api.toolStatus();
            status($('#ffmpegState'), t.ffmpeg.ok, t.ffmpeg.ok ? 'ffmpeg found' : t.ffmpeg.message);
            status($('#ytdlpState'), t.ytdlp.ok, t.ytdlp.message);
            $('#ytdlpUpdate').hidden = !t.ytdlp.ok;
        } catch (e) {
            status($('#ffmpegState'), false, e.message);
        }
    }

    $('#ytdlpUpdate').addEventListener('click', async () => {
        status($('#ytdlpState'), null, 'Updating yt-dlp…');
        try {
            const r = await api.updateYtdlp();
            status($('#ytdlpState'), r.ok, r.message);
        } catch (e) { status($('#ytdlpState'), false, e.message); }
    });
    for (const name of ['ffmpegPath', 'ytdlpPath']) {
        form.elements[name].addEventListener('change', async () => {
            await api.saveSettings({ [name]: form.elements[name].value.trim() }).catch(() => {});
            paintTools();
        });
    }
    // ---------- sites and keys ----------
    // Sites by what they offer. Sites that need a key you haven't added aren't listed: they wait under
    // "Add a key to use these sites" and move here once their key works.
    const SITE_GROUPS = [
        ['Video & photos', ['pexels', 'pixabay', 'unsplash', 'nasa', 'youtube']],
        ['Sound & music', ['freesound', 'jamendo', 'archive', 'openverse']],
        ['GIFs', ['giphy', 'klipy']],
        ['Textures & art', ['polyhaven', 'ambientcg', 'met', 'wikimedia']],
        ['Your files', ['folders']],
    ];
    const KEY_HINT = {
        freesound: 'the “Client secret / Api key”', unsplash: 'the “Access Key”',
        youtube: 'a Google Cloud key with “YouTube Data API v3” switched on', jamendo: 'the “Client ID” of an app you create there',
        giphy: 'create an “API” app', klipy: 'create an app in the partner panel',
    };
    const keyResults = new Map(); // site -> { ok, text } of the last check, so it survives redrawing
    const keyTested = new Map();  // site -> the value last checked

    function paintSites() {
        const notInAll = state.settings.notInAll || [];
        const listed = new Set(SITE_GROUPS.flatMap(([, names]) => names));
        const groups = [...SITE_GROUPS, ['Other', state.sources.map(x => x.name).filter(n => !listed.has(n))]];
        const rows = [h('div', { class: 'site-head' }, h('span', { text: 'Site' }), h('span', { text: 'On' }), h('span', { text: 'In All' }))];
        for (const [title, names] of groups) {
            const srcs = names.map(n => state.sources.find(x => x.name === n)).filter(x => x && hasKey(x.name));
            if (!srcs.length) continue;
            rows.push(h('div', { class: 'site-group', text: title }));
            for (const src of srcs) {
                rows.push(h('div', { class: 'site-row' },
                    h('span', {}, src.label, ' ', h('span', { class: 'what', text: SITE_WHAT[src.name] || '' })),
                    h('input', { type: 'checkbox', 'data-on': src.name, checked: siteOn(src.name), 'aria-label': `${src.label} on` }),
                    h('input', { type: 'checkbox', 'data-all': src.name, checked: !notInAll.includes(src.name), 'aria-label': `${src.label} in All` })));
            }
        }
        $('#siteToggles').replaceChildren(...rows);
    }

    function paintKeys() {
        const s = state.settings;
        const keyed = state.sources.filter(x => x.needsKey);
        const row = src => {
            const r = keyResults.get(src.name);
            const out = h('span', { class: 'status', 'data-test-result': src.name });
            if (r) status(out, r.ok, r.text);
            return h('div', { class: 'keyrow', 'data-site': src.name },
                h('label', {},
                    h('span', { class: 'key-name' }, src.label, ' ', h('span', { class: 'what', text: SITE_WHAT[src.name] || '' }), ' ',
                        src.keyUrl ? h('a', { 'data-href': src.keyUrl, text: 'get one' }) : null,
                        KEY_HINT[src.name] ? h('span', { class: 'muted small', text: ` (${KEY_HINT[src.name]})` }) : null),
                    h('input', { name: src.keySetting, type: 'password', autocomplete: 'off', spellcheck: 'false', value: s[src.keySetting] || '' })),
                out);
        };
        const have = keyed.filter(x => (s[x.keySetting] || '').trim());
        const missing = keyed.filter(x => !(s[x.keySetting] || '').trim());
        $('#keyRows').replaceChildren(
            have.length ? h('div', { class: 'key-group' }, h('h4', { text: 'Your keys' }), ...have.map(row)) : '',
            missing.length ? h('div', { class: 'key-group' }, h('h4', { text: 'Add a key to use these sites' }),
                h('p', { class: 'muted small', text: 'Each site shows up (and is switched on) as soon as its key works.' }), ...missing.map(row)) : '');
    }

    // Keys are checked as soon as they're pasted or typed (when you leave the field or press Enter).
    async function checkKey(input) {
        const row = input.closest('.keyrow');
        const site = row && row.dataset.site;
        if (!site) return;
        const value = input.value.trim();
        const out = row.querySelector('[data-test-result]');
        if (keyTested.get(site) === value) return;
        keyTested.set(site, value);
        if (!value) { keyResults.delete(site); status(out, null, ''); await applySettings(); paintSites(); return; }
        status(out, null, 'Checking…');
        const wasMissing = !(state.settings[state.sources.find(x => x.name === site).keySetting] || '').trim();
        await applySettings();
        let r;
        try { r = await api.testKey(site, value); } catch (err) { r = { ok: false, message: err.message }; }
        if (keyTested.get(site) !== value) return; // changed again meanwhile
        keyResults.set(site, { ok: r.ok, text: r.ok ? '✓ Works' : `✗ ${r.message}` });
        status(out, r.ok, keyResults.get(site).text);
        if (r.ok && wasMissing && !siteOn(site)) {
            // A new key that works: the site is wanted, so switch it on.
            state.settings = await api.saveSettings({ disabledSources: (state.settings.disabledSources || []).filter(n => n !== site) });
            toast(`${SITE_LABEL[site] || site} is on now.`, 'ok');
            syncControls();
            runSearch(true);
        }
        paintSites();
        // Move the row to "Your keys" (or back) once you're done with it.
        if (!row.contains(document.activeElement)) paintKeys();
        paintKeyReminder();
    }
    form.addEventListener('paste', e => {
        if (e.target.closest('.keyrow input')) setTimeout(() => checkKey(e.target), 0);
    });
    form.addEventListener('change', e => {
        if (e.target.closest('.keyrow input')) checkKey(e.target);
    });
    // Leaving the keys: rows move to "Your keys" / "Add a key" by whether they have one now.
    $('#keyRows').addEventListener('focusout', () => setTimeout(() => {
        if ($('#keyRows').contains(document.activeElement)) return;
        const misplaced = [...document.querySelectorAll('#keyRows .key-group')].some(g => {
            const isHave = g.querySelector('h4').textContent === 'Your keys';
            return [...g.querySelectorAll('.keyrow input')].some(inp => !!inp.value.trim() !== isHave);
        });
        if (misplaced) paintKeys();
    }, 0));

    // A reminder above the results while sites wait for a key, until "Don't remind me again".
    let reminderHidden = false;
    function paintKeyReminder() {
        const box = $('#keyReminder');
        const missing = state.sources.filter(x => x.needsKey && !hasKey(x.name));
        if (reminderHidden || state.settings.keyReminder === false || !missing.length) { box.replaceChildren(); return; }
        const names = missing.map(x => x.label);
        const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(' and ').replace(/ and (?=.* and )/g, ', ');
        box.replaceChildren(h('div', { class: 'notice soft' },
            h('span', { text: `${list} need${missing.length === 1 ? 's' : ''} a free API key to show up here.` }),
            h('button', { class: 'btn', type: 'button', text: 'Add keys', onclick: () => openSettings('sites') }),
            h('button', { class: 'btn ghost', type: 'button', text: 'Not now', onclick: () => { reminderHidden = true; paintKeyReminder(); } }),
            h('button', { class: 'btn ghost', type: 'button', text: 'Don\'t remind me again', onclick: async () => {
                state.settings = await api.saveSettings({ keyReminder: false }).catch(() => state.settings);
                paintKeyReminder();
                toast('No more key reminders. You can turn them back on in Settings → Sites & keys.');
            } })));
    }

    function paintFolders() {
        const list = state.settings.localFolders || [];
        $('#folderList').replaceChildren(...(list.length ? list.map(f => h('div', { class: 'folder-row' },
            h('code', { text: f }),
            h('button', { class: 'btn icon', type: 'button', title: 'Remove', 'aria-label': `Remove ${f}`, onclick: () => removeFolder(f) }, icon('close'))))
            : [h('span', { class: 'muted small', text: 'None yet.' })]));
    }

    async function addFolder() {
        try {
            const before = (state.settings.localFolders || []).length;
            state.settings = await api.addLocalFolder();
            paintFolders();
            if ((state.settings.localFolders || []).length !== before) { syncControls(); runSearch(true); }
        } catch (e) { toast(e.message, 'err'); }
    }

    async function removeFolder(f) {
        try {
            state.settings = await api.saveSettings({ localFolders: (state.settings.localFolders || []).filter(x => x !== f) });
            paintFolders();
            runSearch(true);
        } catch (e) { toast(e.message, 'err'); }
    }
    $('#folderAdd').addEventListener('click', addFolder);
    $('#folderRescan').addEventListener('click', async () => {
        await api.rescanFolders().catch(() => {});
        toast('Your folders will be scanned again on the next search.');
    });

    // Settings come in pages (tabs); the last one you looked at opens again.
    function showSettingsPage(name) {
        const pages = [...document.querySelectorAll('#settings .set-page')];
        if (!pages.some(p => p.dataset.page === name)) name = 'sites';
        for (const p of pages) p.hidden = p.dataset.page !== name;
        for (const b of document.querySelectorAll('#setTabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
        try { localStorage.setItem('sb-settings-page', name); } catch { /* not remembered */ }
    }
    $('#setTabs').addEventListener('click', e => {
        const b = e.target.closest('button[data-tab]');
        if (b) showSettingsPage(b.dataset.tab);
    });

    function openSettings(page) {
        fillSettings();
        $('#versionText').textContent = state.version ? `Version ${state.version} ·` : '';
        let last = 'sites';
        try { last = localStorage.getItem('sb-settings-page') || 'sites'; } catch { /* first time */ }
        showSettingsPage(typeof page === 'string' ? page : last);
        $('#settings').showModal();
    }

    function collectSettings() {
        const patch = {};
        for (const el of form.elements) {
            if (!el.name) continue;
            if (el.tagName === 'BUTTON') continue;
            if (el.type === 'checkbox') patch[el.name] = el.checked;
            else if (el.type === 'range') patch[el.name] = Number(el.value);
            else patch[el.name] = el.value.trim();
        }
        const kept = (list, attr) => {
            const shown = [...document.querySelectorAll(`#siteToggles [data-${attr}]`)];
            const names = new Set(shown.map(i => i.dataset[attr]));
            return [...(list || []).filter(n => !names.has(n)), ...shown.filter(i => !i.checked).map(i => i.dataset[attr])];
        };
        patch.disabledSources = kept(state.settings.disabledSources, 'on');
        patch.notInAll = kept(state.settings.notInAll, 'all');
        return patch;
    }

    $('#settingsBtn').addEventListener('click', () => openSettings());
    // Every change is saved and applied right away; there's no Save button.
    // Text fields (keys, paths) count when you leave the field or press Enter.
    let applying = Promise.resolve();

    function applySettings() {
        applying = applying.then(async () => {
            const patch = collectSettings();
            const before = state.settings;
            if (Object.entries(patch).every(([k, v]) => JSON.stringify(v) === JSON.stringify(before[k]))) return;
            try {
                state.settings = await api.saveSettings(patch);
            } catch (e) {
                toast(e.message, 'err');
                return;
            }
            flashSaved();
            const changed = k => JSON.stringify(before[k]) !== JSON.stringify(state.settings[k]);
            const keysChanged = state.sources.filter(x => x.keySetting).map(x => x.keySetting).some(changed);
            const sitesChanged = ['disabledSources', 'notInAll', 'localFolders'].some(changed);
            if (sitesChanged || keysChanged) {
                syncControls(); // a new key or a switched-on site brings its tab back
                paintKeyReminder();
            }
            if (changed('keyReminder')) { reminderHidden = false; paintKeyReminder(); }
            const searchChanged = ['videoQuality', 'imageQuality', 'textureQuality', 'soundQuality', 'libraryDir', 'youtubePlaylists'].some(changed);
            if (keysChanged || sitesChanged || searchChanged) runSearch(true);
            else if (['normalizeSounds', 'saveDirs'].some(changed)) refreshAllFlags();
        });
        return applying;
    }

    let savedTimer = 0;
    function flashSaved() {
        const el = $('#settingsSaved');
        el.hidden = false;
        clearTimeout(savedTimer);
        savedTimer = setTimeout(() => { el.hidden = true; }, 1500);
    }


    form.addEventListener('change', e => {
        if (e.target.closest('.dir-btns, .keyrow, #poolBins, #binsCurrent, #binsProject')) return; // these save themselves
        applySettings();
    });
    form.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); e.target.blur(); }
    });
    // Closing with Esc doesn't blur the field you were typing in, so apply that too.
    $('#settings').addEventListener('close', () => applySettings());

    form.addEventListener('click', e => {
        const a = e.target.closest('a[data-href]');
        if (a) { e.preventDefault(); api.openExternal(a.dataset.href); }
    });
    $('#fsLogin').addEventListener('click', async () => {
        try {
            // Save typed keys first, the login needs them.
            state.settings = await api.saveSettings(collectSettings());
            state.settings = state.settings.freesoundToken ? await api.freesoundLogout() : await api.freesoundLogin();
            fillSettings();
        } catch (e) { toast(e.message, 'err'); }
    });

    // ---------- credits for this timeline ----------
    let creditLines = { needed: '', all: '' };

    async function openCredits() {
        const body = $('#creditsBody');
        body.replaceChildren(h('p', { class: 'muted', text: 'Reading the timeline…' }));
        $('#creditsNote').textContent = '';
        $('#creditsDlg').showModal();
        try {
            const r = await api.timelineCredits();
            $('#creditsTitle').textContent = `Credits for “${r.timeline}”`;
            const line = c => `"${c.title}" by ${c.author || 'unknown'} (${c.site}), ${c.license}${c.link ? ` – ${c.link}` : ''}`;
            creditLines = { needed: r.list.filter(c => c.credit).map(line).join('\n'), all: r.list.map(line).join('\n') };
            if (!r.list.length) {
                body.replaceChildren(h('p', { text: 'No stock clips from Stock Browser on this timeline.' }));
            } else {
                body.replaceChildren(h('ul', { class: 'credit-list' }, ...r.list.map(c => h('li', { class: c.credit ? 'needs' : '' },
                    h('div', { class: 'c-title', text: c.title }),
                    h('div', { class: 'c-meta' }, `${c.author ? `${c.author} · ` : ''}${c.site} · ${c.license}`,
                        h('span', { class: c.credit ? 'tag warn' : 'tag', text: c.credit ? 'credit needed' : 'no credit needed' })),
                    c.link ? h('a', { class: 'c-link', text: c.link, onclick: () => api.openExternal(c.link) }) : null))));
            }
            const n = r.list.filter(c => c.credit).length;
            $('#creditsNote').textContent = !r.list.length ? '' : `${r.list.length} stock clip${r.list.length === 1 ? '' : 's'} on this timeline, ${n} need${n === 1 ? 's' : ''} credit` + (r.otherClips > 0 ? ` · ${r.otherClips} other clip${r.otherClips === 1 ? '' : 's'} not from here` : '');
            $('#creditsCopy').disabled = !n;
            $('#creditsCopyAll').disabled = !r.list.length;
        } catch (e) {
            body.replaceChildren(h('p', { class: 'bad', text: e.message }));
        }
    }
    $('#creditsBtn').addEventListener('click', openCredits);
    $('#creditsCopy').addEventListener('click', async () => { await api.copyText(creditLines.needed); toast('Copied the credits that are needed.', 'ok'); });
    $('#creditsCopyAll').addEventListener('click', async () => { await api.copyText(creditLines.all); toast('Copied all credits.', 'ok'); });

    // ---------- updates ----------
    async function checkUpdates(force) {
        try {
            const r = await api.checkUpdate(force);
            if (force) status($('#updateState'), r.available ? null : true, r.available ? `Version ${r.version} is available` : r.reason || 'You have the latest version');
            paintUpdateNotice(r.available ? r : null);
        } catch (e) {
            if (force) status($('#updateState'), false, e.message);
        }
    }

    function paintUpdateNotice(info) {
        const box = $('#updateNotice');
        if (!info) { box.replaceChildren(); return; }
        const go = h('button', { class: 'btn primary', type: 'button', text: 'Update', onclick: async () => {
            go.disabled = true;
            go.textContent = 'Updating…';
            try {
                const r = await api.installUpdate();
                box.replaceChildren(h('div', { class: 'notice soft' }, h('span', { text: r.updated ? `Updated to ${r.version}. Close this panel and open it again (Workspace → Workflow Integrations) to use it.` : 'You already have the latest version.' })));
            } catch (e) {
                go.disabled = false;
                go.textContent = 'Update';
                toast(e.message, 'err');
            }
        } });
        box.replaceChildren(h('div', { class: 'notice soft' },
            h('span', { text: `Stock Browser ${info.version} is available (you have ${info.current}).${info.notes ? ` ${info.notes}` : ''}` }),
            go, h('button', { class: 'btn ghost', type: 'button', text: 'Later', onclick: () => box.replaceChildren() })));
    }
    $('#updateCheck').addEventListener('click', () => { status($('#updateState'), null, 'Checking…'); checkUpdates(true); });

    // ---------- Resolve status ----------
    function paintResolve() {
        const el = $('#resolveStatus');
        const r = state.resolve;
        el.classList.toggle('on', !!r.project);
        el.classList.toggle('off', !r.project);
        let txt;
        if (r.project) txt = `Resolve · ${r.project}${r.timeline ? ` · ${r.timeline}` : ' · no timeline open'}`;
        else if (state.inResolve) txt = 'Resolve · no project open';
        else txt = 'Standalone · drag files into any editor (open from Resolve\'s Workspace → Workflow Integrations to add to the timeline)';
        el.querySelector('.txt').textContent = txt;
        for (const card of document.querySelectorAll('.card')) {
            const item = itemByKey(card.dataset.key);
            if (item) paintFlags(card, item);
        }
    }

    // The main process finished reading this project's Media Pool: update the "In project" badges.
    async function refreshAllFlags() {
        if (!state.items.length) return;
        try {
            const flags = await api.refreshFlags(state.items.map(i => i.key));
            for (const f of flags) Object.assign(itemByKey(f.key) || {}, f);
            paintResolve();
            if (state.playerIndex >= 0) paintPlayer();
        } catch { /* badges stay as they are */ }
    }
    if (api.onPoolFresh) api.onPoolFresh(refreshAllFlags);

    async function pollResolve() {
        if (!state.inResolve) return;
        try {
            const prev = state.resolve;
            state.resolve = await api.resolveStatus();
            if (prev.project !== state.resolve.project || prev.timeline !== state.resolve.timeline) {
                // Different project: "In project" badges have to be checked again.
                if (state.items.length) {
                    const flags = await api.refreshFlags(state.items.map(i => i.key));
                    for (const f of flags) Object.assign(itemByKey(f.key) || {}, f);
                }
                paintResolve();
                if (state.playerIndex >= 0) paintPlayer();
            }
        } catch { /* keep the old status */ }
    }

    // ---------- start ----------
    async function init() {
        try {
            const s = await api.state();
            state.settings = s.settings;
            state.sources = s.sources;
            state.resolve = s.resolve;
            state.inResolve = s.inResolve;
            state.version = s.version;
            state.filters = { ...DEFAULT_FILTERS, ...(s.settings.filters || {}) };
            if (state.filters.hideShorts && !state.filters.hideShortForm) state.filters.hideShortForm = true;
            state.site = SITE_LABEL[s.settings.lastSite] ? s.settings.lastSite : 'all';
            state.kind = KIND_LABEL[s.settings.lastKind] ? s.settings.lastKind : 'video';
            if (!siteKinds(state.site).includes(state.kind)) state.kind = siteKinds(state.site)[0];
        } catch (e) {
            toast(e.message, 'err');
        }
        buildTabs();
        syncControls();
        paintSoundControls();
        paintResolve();
        $('#creditsBtn').hidden = !state.inResolve;
        runSearch(true);
        paintKeyReminder();
        setTimeout(() => checkUpdates(false), 8000);
        setInterval(pollResolve, 4000);
        $('#q').focus();
    }

    init();
})();
