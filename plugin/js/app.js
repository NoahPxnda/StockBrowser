// Stock Browser panel (renderer). Talks to the main process only through window.stockAPI.
(() => {
    const api = window.stockAPI;
    // Register before renderer startup so initialization failures retain a safe stack.
    window.addEventListener('error', event => api.rendererError({ kind: 'error', message: event.message,
        stack: event.error && event.error.stack }));
    window.addEventListener('unhandledrejection', event => api.rendererError({ kind: 'rejection',
        stack: event.reason && event.reason.stack }));
    const $ = sel => document.querySelector(sel);

    const SITE_LABEL = {
        all: 'All sites', pexels: 'Pexels', pixabay: 'Pixabay', freesound: 'Freesound',
        nasa: 'NASA', archive: 'Internet Archive', openverse: 'Openverse', library: 'Project', collections: 'Collections',
        polyhaven: 'Poly Haven', ambientcg: 'ambientCG', folders: 'Library',
        unsplash: 'Unsplash', youtube: 'YouTube', wikimedia: 'Wikimedia Commons', met: 'The Met',
        jamendo: 'Jamendo', giphy: 'GIPHY', klipy: 'KLIPY', link: 'Link',
        flickr: 'Flickr', smithsonian: 'Smithsonian', cleveland: 'Cleveland Museum', shutterstock: 'Shutterstock',
    };
    // Shorter names for the tab row.
    const TAB_LABEL = { archive: 'Archive', wikimedia: 'Wikimedia', folders: 'Library' };
    const TAB_TIP = {
        nasa: 'Public domain space and Earth footage, no key needed', archive: 'Public domain and Creative Commons films and audio, no key needed',
        openverse: 'Openly licensed music, sounds and images from many sites, no key needed', polyhaven: 'CC0 textures, no key needed',
        ambientcg: 'CC0 textures, no key needed', folders: 'Files in folders on this PC that you added in Settings (your own library)',
        wikimedia: 'Free photos, video and audio; licenses vary', met: 'Public-domain art from The Met',
        flickr: 'Creative Commons, public-domain and no-known-copyright photos; licenses vary', smithsonian: 'CC0 images from the Smithsonian museums',
        cleveland: 'CC0 art from the Cleveland Museum of Art, no key needed',
        jamendo: 'Creative Commons music; most tracks are not for commercial use', giphy: 'GIFs and stickers; check the rights yourself', klipy: 'GIFs and stickers (what Discord uses); check the rights yourself',
    };
    const ORIGIN_LABEL = { jamendo: 'Jamendo', wikimedia: 'Wikimedia', wikimedia_audio: 'Wikimedia', flickr: 'Flickr', ccmixter: 'ccMixter', freesound: 'Freesound' };
    const KIND_LABEL = { video: 'videos', image: 'images', illustration: 'illustrations', texture: 'textures', gif: 'GIFs', audio: 'sound effects', music: 'music' };
    const COUNT_LABEL = { music: 'tracks' };
    const ALL_KINDS = ['video', 'image', 'illustration', 'texture', 'gif', 'audio', 'music'];
    const DEFAULT_FILTERS = {
        hideAi: true, commercialOnly: false, hideShortForm: false, orientation: '', minQuality: '', maxLength: 0,
        sort: 'popular', cc0Only: false, exclude: '', gifType: 'gifs', tag: '', project: 'current', libShow: '',
    };
    // The Tag filter (AI and own tags) is for what's on this computer: the Library and your folders.
    const taggable = () => ['library', 'folders'].includes(state.site);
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
        collections: [],     // [{ id, name, keys }]
        collection: '',      // the one open on the Collections tab
        collKind: '',        // optional type filter there ('' = every type)
    };

    // The basket: picked cards, kept across searches and tabs (see core/selection.js).
    const Sel = window.StockSelection;
    const basket = { sel: Sel.empty(), items: new Map(), run: null };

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

    // Developer notices: on in the dev build (running from the repo), off for everyone else, unless switched in Settings → General.
    function devOn() { return state.settings.devMode ?? !!state.devDefault; }

    // Dev-mode log of what Organize did (button is hidden by CSS unless dev mode is on).
    async function showOrganizeLog() {
        const rows = (await api.organizeLog()) || [];
        $('#orgLogText').textContent = rows.length ? rows.map(({ t, event, area, lvl, sessionId, schemaVersion, msg, seq, ...f }) => `${String(t || '').slice(11, 23)}  ${event}  ${Object.entries(f).map(([k, v]) => `${k}=${v}`).join(' ')}`).join('\n') : 'No Organize activity logged yet.';
        const dlg = $('#orgLogDlg'); if (!dlg.open) dlg.showModal();
    }
    $('#orgLogBtn').addEventListener('click', () => showOrganizeLog().catch(e => toast(e.message)));
    $('#orgLogRefresh').addEventListener('click', () => showOrganizeLog().catch(e => toast(e.message)));
    $('#orgLogCopy').addEventListener('click', () => navigator.clipboard.writeText($('#orgLogText').textContent).then(() => toast('Log copied'), () => toast('Could not copy')));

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

    // Picked clips (the basket) can come from earlier searches, so they're found there too.
    function itemByKey(key) {
        return state.items.find(i => i.key === key) || basket.items.get(key) || (listView && listView.item.key === key ? listView.item : undefined);
    }

    const SITE_WHAT = {
        pexels: 'videos, images', pixabay: 'videos, images', freesound: 'sound effects',
        nasa: 'space videos, images', archive: 'old films, audio', openverse: 'music, sounds, images',
        polyhaven: 'textures', ambientcg: 'textures', folders: 'files on this PC',
        unsplash: 'photos', youtube: 'videos, music, sounds', wikimedia: 'photos, video, audio', met: 'public-domain art', cleveland: 'CC0 art',
        flickr: 'CC photos', smithsonian: 'CC0 museum images', shutterstock: 'paid stock images',
        jamendo: 'music', giphy: 'GIFs, stickers', klipy: 'GIFs, stickers (what Discord uses)',
        lastfm: 'music moods',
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
        if (['all', 'library', 'collections'].includes(site)) return ALL_KINDS;
        return (state.sources.find(s => s.name === site) || {}).kinds || [];
    }

    function savePrefs() {
        api.saveSettings({ lastSite: state.site, lastKind: state.kind }).catch(() => {});
    }

    // ---------- controls ----------
    function buildTabs() {
        const tab = (site, label, tip) => h('button', { type: 'button', class: 'menu-item', role: 'menuitemradio', 'aria-checked': 'false', 'data-site': site, title: tip || null, text: label });
        const sites = state.sources.filter(s => s.name !== 'folders');
        const byName = Object.fromEntries(sites.map(s => [s.name, s]));
        const { inAll, others } = StockSiteSplit.splitByAll(sites.map(s => s.name), state.settings.notInAll);
        const row = n => tab(n, TAB_LABEL[n] || byName[n].label, TAB_TIP[n]);
        // A plain untitled line between the sites searched under All and the rest; syncControls hides it when it has no neighbours.
        const divider = inAll.length && others.length ? [h('div', { class: 'menu-sep', role: 'separator', 'data-site-divider': '' })] : [];
        $('#siteTabs').replaceChildren(tab('all', 'All'), ...inAll.map(row), ...divider, ...others.map(row));
    }

    // Scopes (where to look) are not sites: Online has the site tabs, the other three are views of your own stuff.
    const scopeOf = site => ({ folders: 'folders', library: 'library', collections: 'collections' })[site] || 'online';
    let lastOnline = 'all';
    function goSite(site) {
        if (site === state.site) return;
        state.site = site;
        // Picking Freesound while on Video jumps to Sound, and back.
        const kinds = siteKinds(state.site);
        if (!kinds.includes(state.kind)) state.kind = kinds[0];
        savePrefs();
        syncControls();
        runSearch(true);
    }
    function goScope(scope) {
        goSite(scope === 'online' ? (siteUsable(lastOnline) || lastOnline === 'all' ? lastOnline : 'all') : scope);
    }
    $('#scopeTabs').addEventListener('click', e => {
        const b = e.target.closest('button[data-scope]');
        if (b) goScope(b.dataset.scope);
    });
    $('#scopeSelect').addEventListener('change', e => goScope(e.target.value));

    function syncControls() {
        if (!['all', 'library', 'collections'].includes(state.site) && !siteUsable(state.site)) state.site = 'all';
        const scope = scopeOf(state.site);
        if (scope === 'online') lastOnline = state.site;
        for (const b of document.querySelectorAll('#scopeTabs button')) b.setAttribute('aria-selected', String(b.dataset.scope === scope));
        $('#scopeSelect').value = scope;
        $('#siteWrap').hidden = scope !== 'online';
        $('#siteBtnLabel').textContent = state.site === 'all' ? 'All sites' : (TAB_LABEL[state.site] || SITE_LABEL[state.site] || state.site);
        for (const b of document.querySelectorAll('#siteTabs button')) {
            b.setAttribute('aria-checked', String(b.dataset.site === state.site));
            // Only sites that are on, have their key and have the chosen type get a tab, so the row stays short.
            b.hidden = b.dataset.site !== 'all' && (!siteUsable(b.dataset.site) || !siteKinds(b.dataset.site).includes(state.kind));
        }
        // The divider only shows when a visible site sits on both sides of it.
        const kids = [...$('#siteTabs').children];
        const div = kids.find(c => c.hasAttribute('data-site-divider'));
        if (div) { const at = kids.indexOf(div); div.hidden = !kids.slice(0, at).some(c => !c.hidden) || !kids.slice(at + 1).some(c => !c.hidden); }
        if (!$('#siteTabs').hidden && $('#siteTabs button[aria-checked="true"]')?.hidden) closeMenus();
        // Collections hold every type: the type chips there are an optional filter (click the lit one again to see all).
        const coll = state.site === 'collections';
        const kinds = siteKinds(state.site);
        const curKind = coll ? state.collKind : state.kind;
        for (const b of document.querySelectorAll('#kindChips button')) {
            if (b.dataset.kind === 'all') { b.hidden = !coll; b.setAttribute('aria-checked', String(!state.collKind)); b.title = 'Everything you starred'; continue; }
            b.setAttribute('aria-checked', String(b.dataset.kind === curKind));
            b.classList.toggle('unavailable', !kinds.includes(b.dataset.kind));
            b.title = kinds.includes(b.dataset.kind) ? (coll ? 'Show only this type (click again for all)' : '') : `${SITE_LABEL[state.site]} has no ${KIND_LABEL[b.dataset.kind]}`;
        }
        const audio = isSound(curKind);
        const show = filterShow();
        for (const el of document.querySelectorAll('#filtersPanel [data-for], #resultsBar [data-for]')) el.hidden = !show[el.dataset.for];
        $('#collBar').hidden = !coll;
        // Organization lives in Ctrl+K (and Settings) now, so the browsing view stays clean.
        $('#organizationActions').hidden = true;
        paintLibraryLine();
        syncOrganizeScope();
        if (coll) paintCollBar();
        $('#grid').classList.toggle('audio', audio && !coll);
        paintMusicLayout();
        $('#sortSelect').value = state.filters.sort || 'popular';
        paintCardSize();
        // GIPHY's and KLIPY's rules: "Powered by ..." wherever their results show.
        const gifSites = ['giphy', 'klipy'].filter(n => siteUsable(n) && (state.site === n || (state.site === 'all' && !(state.settings.notInAll || []).includes(n))));
        $('#giphyMark').hidden = state.kind !== 'gif' || !gifSites.length;
        $('#giphyMark').textContent = `Powered by ${gifSites.map(n => SITE_LABEL[n]).join(' · ')}`;
        paintSoundControls();
        paintPills();
    }

    // Settings → Music layout: "grid" shows albums as covers-on-top cards and an opened album's tracks as cards; "list" as rows.
    const trackRows = () => state.settings.musicLayout !== 'grid';
    function paintMusicLayout() { document.body.dataset.musicLayout = trackRows() ? 'list' : 'grid'; }

    $('#siteTabs').addEventListener('click', e => {
        const b = e.target.closest('button[data-site]');
        if (b) { closeMenus(); $('#siteBtn').focus(); goSite(b.dataset.site); }
    });

    $('#kindChips').addEventListener('click', e => {
        const b = e.target.closest('button[data-kind]');
        if (b && state.site === 'collections') {
            state.collKind = b.dataset.kind === 'all' || state.collKind === b.dataset.kind ? '' : b.dataset.kind;
            syncControls();
            runSearch(true);
            return;
        }
        if (!b || b.dataset.kind === state.kind) return;
        state.kind = b.dataset.kind;
        if (!siteKinds(state.site).includes(state.kind)) state.site = 'all';
        savePrefs();
        syncControls();
        runSearch(true);
    });

    // An emptied search bar (typed away or its ✕) brings back what the tab shows when it opens.
    $('#q').addEventListener('input', () => {
        $('#searchForm').classList.toggle('is-link', isLink($('#q').value));
        if (!$('#q').value.trim() && state.query) { state.query = ''; runSearch(true); }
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
        $('#soundBtn').querySelector('use').setAttribute('href', muted || !v ? '#i-mute' : '#i-volume');
        for (const r of document.querySelectorAll('.pvol input')) r.value = String(state.settings.hoverVolume ?? 0.5);
        for (const b of document.querySelectorAll('.pvol button use')) b.setAttribute('href', muted || !v ? '#i-mute' : '#i-volume');
    }

    // A sound that turned out too loud is turned down while it plays (turning up needs Web Audio,
    // which only works on the next play, once the sound is cached).
    // A sound whose loudness isn't known yet starts quietly (QUIET_START_DB) and glides to its level
    // once measured, so a loud one never blasts for a second. Plain elements can only go down
    // (turning up needs Web Audio, used from the next play on, once the sound is cached).
    const QUIET_START_DB = -12;
    function startQuiet(el) {
        if (state.settings.levelPreviews !== false && window.PreviewLevel) el._gain = Math.pow(10, QUIET_START_DB / 20);
    }
    function glideTo(el, gainDb, ms = 350) {
        const from = el._gain ?? 1;
        const to = Math.min(1, Math.pow(10, gainDb / 20));
        const t0 = performance.now();
        const step = now => {
            const k = Math.min(1, (now - t0) / ms);
            el._gain = from + (to - from) * k * (2 - k); // eases out
            el.volume = Math.min(1, previewVolume() * el._gain);
            if (k < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    }

    function playPlain(el) {
        el.volume = Math.min(1, previewVolume() * (el._gain ?? 1));
        plainMedia.add(el);
    }

    function paintSoundControls() {
        $('#volume').value = String(state.settings.hoverVolume ?? 0.5);
        const on = state.settings.levelPreviews !== false;
        $('#normBtn').setAttribute('aria-pressed', String(on));
        $('#compBtn').setAttribute('aria-pressed', String(!!state.settings.compressVolume));
        $('#skipBtn').setAttribute('aria-pressed', String(!!state.settings.skipSilence));
        $('#skipBtn').disabled = !isSound(state.site === 'collections' ? (state.collKind || 'audio') : state.kind);
        $('#pinBtn').setAttribute('aria-checked', String(!!state.settings.alwaysOnTop));
        if (window.PreviewLevel) window.PreviewLevel.setCompress(!!state.settings.compressVolume);
        applyVolume();
    }

    let volSave = 0;
    function setVolumeFromUi(v) {
        state.settings.hoverVolume = v;
        if (muted && state.settings.hoverVolume > 0) muted = false;
        applyVolume();
        clearTimeout(volSave);
        volSave = setTimeout(() => api.saveSettings({ hoverVolume: state.settings.hoverVolume }).catch(() => {}), 400);
    }
    $('#volume').addEventListener('input', e => setVolumeFromUi(Number(e.target.value)));
    $('#muteBtn').addEventListener('click', () => { muted = !muted; applyVolume(); });
    $('#normBtn').addEventListener('click', () => {
        state.settings.levelPreviews = state.settings.levelPreviews === false;
        paintSoundControls();
        api.saveSettings({ levelPreviews: state.settings.levelPreviews }).catch(() => {});
        if (devOn()) toast(state.settings.levelPreviews ? 'Normalize on: every sound you hover or play comes out at the same loudness.' : 'Normalize off: sounds play at their own level.');
    });
    $('#compBtn').addEventListener('click', () => {
        state.settings.compressVolume = !state.settings.compressVolume;
        paintSoundControls();
        api.saveSettings({ compressVolume: state.settings.compressVolume }).catch(() => {});
        if (devOn()) toast(state.settings.compressVolume ? 'Compress volume on: loud and quiet parts come out closer together.' : 'Compress volume off: sounds keep their own loudness range.');
    });
    $('#pinBtn').addEventListener('click', () => {
        state.settings.alwaysOnTop = !state.settings.alwaysOnTop;
        paintSoundControls();
        api.saveSettings({ alwaysOnTop: state.settings.alwaysOnTop }).catch(e => toast(e.message, 'err'));
        toast(state.settings.alwaysOnTop ? 'Pinned: the panel stays above Resolve.' : 'Unpinned: Resolve can cover the panel again.');
    });
    $('#skipBtn').addEventListener('click', () => {
        state.settings.skipSilence = !state.settings.skipSilence;
        paintSoundControls();
        api.saveSettings({ skipSilence: state.settings.skipSilence }).catch(() => {});
        toast(state.settings.skipSilence ? 'Skip silence on: sounds start at the first sound (your files stay unchanged).' : 'Skip silence off: sounds play from their very start.');
    });

    // Skip silence: a sound starts where its waveform first shows sound instead of a silent run-up.
    // Needs the waveform (no waveform yet: plays from the start). Only what you hear, never the file.
    // Until the seek is done el.skipTo holds where it goes (a fraction), so playheads draw there from
    // the first frame instead of at 0 and then jumping (see playFraction).
    function skipLeadingSilence(el, item) {
        if (!state.settings.skipSilence || !window.Loudness) return;
        const adv = state.settings.soundAdvanced || {};
        const f = window.Loudness.firstSoundAt(waves.get(item.key) || item.peaks, adv.silenceDb ?? -24);
        if (!f) return;
        // Settings → Sound → Advanced: a silent start shorter than this is kept.
        const minSec = Number(adv.silenceMin) || 0;
        if (minSec && item.duration && f * item.duration < minSec) return;
        el.skipTo = f;
        const go = () => {
            el.skipTo = null;
            // Local waveforms cover at most the first hour; beyond that the fraction wouldn't fit.
            if (!Number.isFinite(el.duration) || el.duration > 3600 || el.currentTime > 0.05) return;
            if (minSec && f * el.duration < minSec) return;
            el.currentTime = f * el.duration;
        };
        if (el.readyState >= 1) go(); else el.addEventListener('loadedmetadata', go, { once: true });
    }
    // How far a playing element is (0..1), counting a pending Skip silence seek as done.
    const playFraction = (el, dur = el.duration) => (el.skipTo != null ? el.skipTo : dur ? Math.min(1, el.currentTime / dur) : 0);

    // ---------- filters ----------
    // Which filters apply to this view, which are on and how they look as pills: core/filterpills.js.
    let pillMenuKey = '', hiddenActive = [];
    const FP = StockFilterPills;
    const filterShow = () => FP.visibleGroups({ site: state.site, kind: state.site === 'collections' ? state.collKind : state.kind, youtube: siteUsable('youtube'), taggable: taggable() });
    const ctl = key => $('#filtersPanel [data-f=' + key + ']');
    const optText = key => {
        const el = ctl(key);
        if (!el || el.tagName !== 'SELECT') return '';
        const o = [...el.options].find(x => x.value === String(state.filters[key] ?? ''));
        return o ? o.textContent : '';
    };
    // The one way to change a filter from a pill: write the panel control and let onFilterChange do the rest.
    function setControl(key, v) {
        const el = ctl(key);
        if (!el) return;
        if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v);
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function clearFilters() {
        state.filters = FP.clearAll(state.filters, FP.activeKeys(state.filters, filterShow()));
        fillFilters();
        filtersChanged();
    }

    const pillLabel = k => FP.label(k, state.filters[k], optText(k));
    function paintPills() {
        closePillMenu();
        const show = filterShow();
        const keys = FP.activeKeys(state.filters, show);
        const quick = FP.quickKeys(show).filter(k => !keys.includes(k));
        $('#pillActive').replaceChildren(...keys.map(k => {
            const text = pillLabel(k);
            const isCtl = ctl(k)?.tagName === 'SELECT' || k === 'exclude';
            const lbl = isCtl
                ? h('button', { class: 'pill-lbl', type: 'button', 'data-act': 'open', 'aria-haspopup': 'true', 'aria-expanded': 'false', text })
                : h('span', { class: 'pill-lbl', text });
            const x = h('button', { class: 'pill-x', type: 'button', 'data-act': 'remove', 'aria-label': `Remove ${text}`, text: '×' });
            return h('span', { class: 'pill-wrap', 'data-key': k }, h('span', { class: 'pill on' }, lbl, x));
        }));
        $('#pillQuick').replaceChildren(...quick.map(k => {
            const tog = FP.TOGGLE.has(k);
            const b = h('button', tog ? { class: 'pill', type: 'button', 'data-act': 'toggle' }
                : { class: 'pill', type: 'button', 'data-act': 'open', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, h('span', { text: FP.QUICK_LABEL[k] }));
            if (!tog) b.appendChild(icon('i-chev'));
            return h('span', { class: 'pill-wrap', 'data-key': k }, b);
        }));
        $('#pillClear').hidden = !keys.length;
        fitPills();
    }
    function fitPills() {
        const bar = $('#pillBar');
        const act = [...$('#pillActive').children], qk = [...$('#pillQuick').children], more = $('#pillMoreWrap');
        for (const el of [...act, ...qk]) el.hidden = false;
        more.hidden = false;
        const cs = getComputedStyle(bar);
        const avail = bar.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
        const w = el => el.getBoundingClientRect().width;
        const gap = parseFloat(cs.columnGap) || 6;
        const res = FP.fit({ active: act.map(w), quick: qk.map(w), fixed: [w($('#pillBar .filters')), w($('#pillClear'))], arrow: w(more), gap }, avail);
        act.forEach((el, i) => { el.hidden = i >= res.active; });
        qk.forEach((el, i) => { el.hidden = i >= res.quick; });
        hiddenActive = act.slice(res.active).map(el => el.dataset.key);
        $('#pillMore .n').textContent = `+${hiddenActive.length}`;
        $('#pillMore').setAttribute('aria-label', `${hiddenActive.length} more filters`);
        more.hidden = !hiddenActive.length;
    }
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => requestAnimationFrame(fitPills)).observe($('#pillBar'));

    function closePillMenu() {
        const m = $('#pillMenu');
        m.hidden = true;
        if (m.parentElement !== $('#pillBar')) $('#pillBar').appendChild(m);
        pillMenuKey = '';
        for (const b of document.querySelectorAll('#pillBar [aria-haspopup][aria-expanded]')) b.setAttribute('aria-expanded', 'false');
    }
    function renderPillMenu() {
        const m = $('#pillMenu'), key = pillMenuKey;
        if (key === '+more') {
            m.replaceChildren(...hiddenActive.map(k => h('div', { class: 'pm-row' },
                h('span', { class: 'menu-item', text: pillLabel(k) }),
                h('button', { class: 'pill-x', type: 'button', 'data-act': 'remove', 'data-key': k, 'aria-label': `Remove ${pillLabel(k)}`, text: '×' }))));
            return;
        }
        const sel = ctl(key);
        const cur = String(state.filters[key] ?? '');
        const search = key === 'tag' ? $('#pillTagSearch') || h('input', { type: 'search', id: 'pillTagSearch', placeholder: 'Search tags…', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search tags' }) : null;
        const q = search ? search.value.trim().toLowerCase() : '';
        const items = [...sel.options].filter(o => !q || o.value === ' more' || o.textContent.toLowerCase().includes(q))
            .map(o => h('button', { class: 'menu-item', type: 'button', role: 'menuitemradio', 'aria-checked': String(o.value === cur), 'data-v': o.value }, h('span', { text: o.textContent })));
        for (const c of [...m.children]) if (c !== search) c.remove();
        if (search && search.parentElement !== m) m.prepend(search);
        m.append(...items);
    }
    async function openPillMenu(wrap, key) {
        if (pillMenuKey === key && !$('#pillMenu').hidden) { closePillMenu(); return; }
        if (key === 'exclude') {
            closePillMenu(); closeMenus();
            setFiltersOpen(true);
            $('#moreFilters').open = true;
            ctl('exclude').focus();
            return;
        }
        closeMenus(); setFiltersOpen(false);
        pillMenuKey = key;
        if (key === 'tag') await fillTagOptions();
        else if (key === 'project') await fillProjectOptions();
        if (pillMenuKey !== key) return;
        const m = $('#pillMenu'), bar = $('#pillBar');
        wrap.appendChild(m);
        m.classList.toggle('end', wrap.getBoundingClientRect().left - bar.getBoundingClientRect().left > bar.clientWidth / 2);
        m.hidden = false;
        wrap.querySelector('[aria-expanded]')?.setAttribute('aria-expanded', 'true');
        if (key === 'tag') $('#pillTagSearch')?.remove();
        renderPillMenu();
        (key === 'tag' ? $('#pillTagSearch') : m.querySelector('.menu-item, .pill-x'))?.focus();
    }
    $('#pillBar').addEventListener('input', e => { if (e.target.id === 'pillTagSearch') renderPillMenu(); });
    $('#pillBar').addEventListener('click', async e => {
        const t = e.target.closest('button');
        if (!t) return;
        if (t.id === 'pillClear') { clearFilters(); return; }
        if (t.id === 'pillMore') { openPillMenu(t.closest('.pill-wrap'), '+more'); return; }
        const act = t.dataset.act;
        if (act === 'remove') {
            const key = t.dataset.key || t.closest('.pill-wrap').dataset.key;
            setControl(key, FP.OFF[key]);
            return;
        }
        if (act === 'open') { openPillMenu(t.closest('.pill-wrap'), t.closest('.pill-wrap').dataset.key); return; }
        if (act === 'toggle') { setControl(t.closest('.pill-wrap').dataset.key, true); return; }
        if (t.closest('#pillMenu') && t.dataset.v !== undefined) {
            const key = pillMenuKey, v = t.dataset.v;
            if (key === 'tag' && v === ' more') {
                rareTags = true;
                await fillTagOptions();
                renderPillMenu();
                return;
            }
            closePillMenu();
            setControl(key, v);
            $(`#pillBar [data-key=${key}] button`)?.focus();
        }
    });
    document.addEventListener('mousedown', e => { if (!e.target.closest('.pill-wrap')) closePillMenu(); });
    $('#pillBar').addEventListener('keydown', e => {
        if (e.key !== 'Escape' || $('#pillMenu').hidden) return;
        e.stopPropagation();
        const wrap = $('#pillMenu').parentElement;
        closePillMenu();
        wrap?.querySelector('button')?.focus();
    });

    function fillFilters() {
        for (const el of document.querySelectorAll('#filtersPanel [data-f], #resultsBar [data-f]')) {
            const v = state.filters[el.dataset.f];
            if (el.type === 'checkbox') el.checked = !!v;
            else el.value = String(v ?? '');
        }
        // A rarely used filter that is in use is never hidden behind "More filters".
        const more = $('#moreFilters');
        if ([...more.querySelectorAll('[data-f]')].some(el => (el.type === 'checkbox' ? el.checked : el.value !== ''))) more.open = true;
    }

    // Small popover menus (sound, more): one open at a time, closed by a click elsewhere or Escape.
    function closeMenus(except) {
        closePillMenu();
        for (const b of document.querySelectorAll('[data-menu]')) {
            const panel = $('#' + b.dataset.menu);
            if (panel === except) continue;
            panel.hidden = true;
            b.setAttribute('aria-expanded', 'false');
        }
    }
    document.addEventListener('click', e => {
        const b = e.target.closest('[data-menu]');
        if (!b) return;
        const panel = $('#' + b.dataset.menu);
        closeMenus(panel);
        setFiltersOpen(false);
        panel.hidden = !panel.hidden;
        b.setAttribute('aria-expanded', String(!panel.hidden));
        if (!panel.hidden && panel.getAttribute('role') === 'menu') (panel.querySelector('.menu-item[aria-checked="true"]:not([hidden])') || menuItems(panel)[0])?.focus();
    });
    const menuItems = p => [...p.querySelectorAll('.menu-item')].filter(b => !b.hidden && !b.disabled && b.offsetParent);
    document.addEventListener('mousedown', e => { if (!e.target.closest('.menu-wrap')) closeMenus(); });
    document.addEventListener('keydown', e => {
        const wrap = e.target.closest('.menu-wrap');
        if (e.key === 'Escape') {
            if (!wrap) return;
            const btn = wrap.querySelector('[data-menu]');
            closeMenus();
            btn.focus();
            return;
        }
        const menu = e.target.closest('.menu-panel[role=menu]');
        if (menu) {
            if (e.key === 'Tab') { closeMenus(); return; }
            const items = menuItems(menu);
            if (e.target.tagName === 'INPUT') {
                if (e.key === 'ArrowDown' && items.length) { e.preventDefault(); items[0].focus(); }
                return;
            }
            const i = StockMenuNav.step(items.length, items.indexOf(document.activeElement), e.key);
            if (i >= 0) { e.preventDefault(); items[i].focus(); }
            return;
        }
        const opener = e.target.closest('[data-menu][aria-haspopup]');
        if (opener && e.key === 'ArrowDown' && opener.getAttribute('aria-expanded') !== 'true') { e.preventDefault(); opener.click(); return; }
        const row = e.target.closest('#scopeTabs, #kindChips');
        if (row) {
            const btns = [...row.querySelectorAll('button')].filter(b => !b.hidden);
            const i = StockMenuNav.step(btns.length, btns.indexOf(e.target), e.key, 'h');
            if (i >= 0) { e.preventDefault(); btns[i].focus(); }
        }
    });

    function setFiltersOpen(open) {
        $('#filtersPanel').hidden = !open;
        $('#filtersBtn').setAttribute('aria-expanded', String(open));
        if (open) { closePillMenu(); closeMenus(); fillFilters(); fillTagOptions(); fillProjectOptions(); }
    }

    // The Tag filter's list: tags used more than once (and yours), most used first; the rest under "More tags…".
    let rareTags = false;
    async function fillTagOptions() {
        const list = await api.tagList().catch(() => []);
        const sel = $('#filtersPanel [data-f=tag]');
        const cur = state.filters.tag || '';
        const q = ($('#tagSearch')?.value || '').trim().toLowerCase();
        // Typing in the search box looks through every tag, rare ones too.
        const common = q ? list.filter(t => t.name.toLowerCase().includes(q))
            : list.filter(t => rareTags || t.count > 1 || !t.ai || t.name.toLowerCase() === cur.toLowerCase());
        const names = common.map(t => t.name);
        if (cur && !names.some(n => n.toLowerCase() === cur.toLowerCase())) names.unshift(cur);
        const opts = names.map(n => { const t = list.find(x => x.name === n); return h('option', { value: n, text: t ? `${n} (${t.count})` : n }); });
        if (!q && !rareTags && common.length < list.length) opts.push(h('option', { value: ' more', text: `More tags… (${list.length - common.length} used once)` }));
        sel.replaceChildren(h('option', { value: '', text: list.length ? 'Any' : 'Any (no tags yet: see Settings → AI → Tagging)' }), ...opts);
        sel.value = cur;
    }

    // The Project filter's list: this project, all, then every project that has used something.
    async function fillProjectOptions() {
        const list = await api.projectList().catch(() => []);
        const sel = $('#filtersPanel [data-f=project]');
        const cur = state.filters.project || 'current';
        sel.replaceChildren(h('option', { value: 'current', text: 'This project' }), h('option', { value: 'all', text: 'All projects' }),
            ...list.map(p => h('option', { value: p.id, text: `${p.name} (${p.count})` })));
        sel.value = [...sel.options].some(o => o.value === cur) ? cur : 'current';
    }

    // Click on a card's tag: everything with that tag, in the Library or your folders.
    function showTag(name, item) {
        if (!taggable()) state.site = item && item.source === 'folders' ? 'folders' : 'library';
        state.filters.tag = name;
        savePrefs(); syncControls();
        filtersChanged();
        toast(`Showing everything tagged “${name}”.`, '', { label: 'Show all', run: () => { state.filters.tag = ''; filtersChanged(); } });
    }

    function filtersChanged() {
        paintPills();
        api.saveSettings({ filters: state.filters }).catch(() => {});
        runSearch(true);
    }

    $('#filtersBtn').addEventListener('click', () => setFiltersOpen($('#filtersPanel').hidden));
    $('#filtersDone').addEventListener('click', () => setFiltersOpen(false));
    $('#filtersReset').addEventListener('click', clearFilters);
    function onFilterChange(e) {
        const el = e.target.closest('[data-f]');
        if (!el) return;
        const k = el.dataset.f;
        if (k === 'tag' && el.value === ' more') { rareTags = true; el.value = state.filters.tag || ''; fillTagOptions(); return; }
        state.filters[k] = el.type === 'checkbox' ? el.checked : k === 'maxLength' ? Number(el.value) : el.value;
        filtersChanged();
    }
    $('#filtersPanel').addEventListener('change', onFilterChange);
    $('#resultsBar').addEventListener('change', onFilterChange);
    $('#tagSearch').addEventListener('input', () => fillTagOptions());
    $('#filtersPanel').addEventListener('keydown', e => {
        if (e.key === 'Escape') { setFiltersOpen(false); $('#filtersBtn').focus(); }
    });
    document.addEventListener('mousedown', e => {
        if (!$('#filtersPanel').hidden && !e.target.closest('.filters')) setFiltersOpen(false);
    });

    // ---------- searching ----------

    // What a search for `query` on `page` sends: the current type and filters (also used by the action palette's random picks).
    function searchParams(query, page) {
        const f = state.filters;
        const audio = isSound(state.kind);
        const filters = {
            hideAi: f.hideAi, exclude: f.exclude, commercialOnly: f.commercialOnly, hideShortForm: !!f.hideShortForm,
            libShow: state.site === 'folders' && state.kind === 'video' ? f.libShow || '' : '',
            minQuality: audio ? '' : f.minQuality,
            maxLength: state.kind === 'video' || audio ? Number(f.maxLength) || 0 : 0,
        };
        return {
            query, kind: state.kind, page,
            orientation: audio ? undefined : f.orientation || undefined,
            minQuality: filters.minQuality || undefined,
            sort: f.sort,
            maxDuration: audio && filters.maxLength ? filters.maxLength : undefined,
            cc0Only: audio && f.cc0Only,
            commercialOnly: f.commercialOnly,
            gifType: state.kind === 'gif' ? f.gifType || 'gifs' : undefined,
            tag: taggable() ? f.tag || '' : undefined,
            filters,
        };
    }

    // "All" asks every site separately and shows each site's results as soon as they arrive,
    // so one slow site (Openverse can take 15 s) doesn't hold up the rest.
    async function runSearch(reset) {
        // A new search (also a tab or type switch) is for what the bar shows now.
        if (reset) state.query = $('#q').value.trim();
        if (reset) { leavePlaylistView(); if (groupSel.size) clearGroupSel(); inlineOpen.clear(); inlineCache.clear(); inlineApplied = false; }
        if (isLink(state.query)) return runLink(state.query);
        const req = ++state.reqId;
        if (reset) {
            state.filteredPages = 0;
            state.page = 1; state.items = []; state.keys = new Set(); state.exhausted = []; state.hasMore = false;
            state.dupeCount = 0; state.hiddenCount = 0;
            stopHover();
            fetchAllAhead([], true);
            $('#grid').replaceChildren(...Array.from({ length: 12 }, () => h('div', { class: 'skeleton' })));
            $('#grid').classList.remove('tracklist');
            $('#resultInfo').replaceChildren(''); // the old count must not name the new type
            $('#empty').hidden = true;
            $('#notices').replaceChildren();
            $('#scroller').scrollTop = 0;
        }
        state.loading = true;
        $('#moreBtn').hidden = true;

        const params = searchParams(state.query, state.page);
        const filters = params.filters;

        const agg = { errors: [], hidden: 0, hasMore: false, exhausted: [...state.exhausted], totals: {}, unsupported: null, missingKeys: [] };
        let calls;
        if (state.site === 'collections') {
            calls = currentCollection() ? [{ name: 'collections', run: () => api.collectionItems({ id: state.collection, query: state.query, kind: state.collKind, filters }) }] : [];
        } else if (state.site === 'library') {
            calls = [{ name: 'library', run: () => api.library({ query: state.query, kind: state.kind, filters, tag: params.tag, project: state.filters.project || 'current' }) }];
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

        agg.pending = new Set(state.site === 'all' ? calls.map(c => c.name) : []);
        agg.started = performance.now();
        let cleared = !reset;
        const clearSkeletons = () => { if (!cleared) { $('#grid').replaceChildren(); cleared = true; } };

        // After the soft budget the result line names the sites still working (nothing is dropped).
        const budget = setTimeout(() => { if (req === state.reqId) updateResultInfo(agg); }, StockSearchWait.SOFT_BUDGET_MS);
        await Promise.all(calls.map(c => c.run().then(r => {
            agg.pending.delete(c.name);
            if (req !== state.reqId) return;
            clearSkeletons();
            // Same key from two sites (or two pages) = same clip: shown once.
            const fresh = r.items.filter(i => !state.keys.has(i.key));
            for (const i of fresh) state.keys.add(i.key);
            state.items.push(...fresh);
            $('#grid').append(...fresh.map(cardFor));
            fetchAllAhead(fresh);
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
            paintLibView();
        }).catch(e => {
            agg.pending.delete(c.name);
            if (req !== state.reqId) return;
            agg.errors.push({ source: c.name, message: `${SITE_LABEL[c.name] || c.name}: ${e.message}` });
            updateResultInfo(agg);
        })));
        clearTimeout(budget);

        if (req !== state.reqId) return; // a newer search started meanwhile
        state.loading = false;
        if (['folders', 'library'].includes(state.site)) refreshOrganizationActions();
        clearSkeletons();
        state.exhausted = agg.exhausted;
        state.hasMore = agg.hasMore;
        // Sites without a key are simply left out (Settings → Sites says "needs a free key").
        if (reset || agg.errors.length) showNotices(agg.errors);
        updateResultInfo(agg);

        // The filters hid a whole page: fetch the next one by itself (a few times at most).
        if (!agg.fresh && agg.hidden && state.hasMore && state.filteredPages < StockLoadMore.filteredRetries(asksYoutube())) {
            state.filteredPages += 1;
            state.page += 1;
            runSearch(false);
            return;
        }
        state.filteredPages = 0;
        if (state.site === 'collections') $('#grid').classList.toggle('audio', state.items.length > 0 && state.items.every(i => i.kind === 'audio'));

        if (!state.items.length) {
            if (agg.unsupported) {
                showEmpty(`No ${KIND_LABEL[state.kind]} on ${SITE_LABEL[state.site]}`, agg.unsupported, suggestionFor());
            } else if (state.site === 'folders' && !(state.settings.localFolders || []).length) {
                showEmpty('No folders added yet', 'Add folders with your own textures, packs or downloads. They become searchable here and in “All”, and files are used where they are.',
                    h('button', { class: 'btn primary', text: 'Add a folder…', onclick: addFolder }));
            } else if (state.site === 'collections') {
                showCollectionsEmpty();
            } else if (state.site === 'library') {
                showEmpty('Nothing here yet', state.query ? `No ${KIND_LABEL[state.kind]} in this view match “${state.query}”.` : (state.filters.project || 'current') === 'current' ? `${cap(KIND_LABEL[state.kind])} you add to this project show up here. The Project filter above the results can show other projects.` : `No ${KIND_LABEL[state.kind]} used in that project yet.`);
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
        // A short page doesn't fetch the next one by itself (see core/loadmore.js): "Load more" does.
        $('#moreBtn').hidden = !state.hasMore;
        paintLibView();
    }

    // A pasted link: what's behind it, as one or two cards (a YouTube link with a playlist gives both).
    async function runLink(url) {
        leavePlaylistView();
        inlineOpen.clear(); inlineCache.clear(); inlineApplied = false;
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
            fetchAllAhead(r.items, true);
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
        const bot = botNotice();
        if (bot) rows.unshift(bot);
        box.replaceChildren(...rows);
    }
    let hintDismissed = false;

    // YouTube's bot check: one message (kept over new searches) while the main process pauses its
    // lookups, instead of previews quietly not playing.
    let botUntil = 0;
    function botNotice() {
        if (Date.now() >= botUntil) return null;
        const at = new Date(botUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        return h('div', { class: 'notice', 'data-bot': '' },
            h('span', { text: `YouTube asked for a “not a bot” check. To avoid making it worse, the panel won't contact YouTube until ${at}: no new YouTube previews or downloads until then. Cached previews and files you already have still work. Updating yt-dlp can help.` }),
            h('button', { class: 'btn', text: 'Update yt-dlp', onclick: async e => {
                e.target.disabled = true;
                try { const r = await api.updateYtdlp(); toast(r.message, r.ok ? 'ok' : 'err'); } catch (err) { toast(err.message, 'err'); }
                e.target.disabled = false;
            } }));
    }
    api.onYtdlpNotice(({ botCheckUntil, resumed }) => {
        const fresh = Date.now() >= botUntil;
        botUntil = botCheckUntil;
        $('#notices').querySelector('[data-bot]')?.remove();
        const n = botNotice();
        if (n) $('#notices').prepend(n);
        if (fresh && !resumed) toast('YouTube asked for a bot check: YouTube previews are paused for a few minutes.', 'err');
        clearTimeout(botNotice.timer);
        botNotice.timer = setTimeout(() => $('#notices').querySelector('[data-bot]')?.remove(), Math.max(0, botUntil - Date.now()));
    });

    function updateResultInfo(result) {
        const n = state.items.filter(i => !i.inlineOf).length;
        let txt = n ? `${n} ${state.site === 'collections' ? (n === 1 ? 'item' : 'items') : COUNT_LABEL[state.kind] || KIND_LABEL[state.kind]}` : '';
        if (result.totals && state.site === 'all') {
            const parts = Object.entries(result.totals).filter(([, t]) => t).map(([s, t]) => `${SITE_LABEL[s]} ${t.toLocaleString()}`);
            if (parts.length) txt += ` · ${parts.join(' · ')}`;
        }
        $('#resultInfo').replaceChildren(txt);
        if (state.dupeCount) $('#resultInfo').append(' · ', h('span', { title: 'The same clip found on two sites is shown once', text: `${state.dupeCount} duplicate${state.dupeCount === 1 ? '' : 's'} merged` }));
        if (state.hiddenCount) $('#resultInfo').append(' · ', h('span', { class: 'hidden-note', text: `${state.hiddenCount} hidden by filters` }));
        const wait = StockSearchWait.pendingNote({ site: state.site, pending: [...(result.pending || [])], elapsedMs: performance.now() - (result.started || 0), labels: SITE_LABEL });
        if (wait) {
            const line = $('#resultInfo');
            if (line.textContent) line.append(' · ');
            line.append(h('span', { class: 'pending-note', text: wait }));
        }
    }

    // Whether this search asks YouTube for its next page (YouTube's tab, or "All" with YouTube in it).
    function asksYoutube() {
        if (state.site === 'youtube') return true;
        if (state.site !== 'all' || state.exhausted.includes('youtube') || !siteOn('youtube') || !hasKey('youtube')) return false;
        const src = state.sources.find(x => x.name === 'youtube');
        return !!src && src.kinds.includes(state.kind) && !(state.settings.notInAll || []).includes('youtube');
    }

    // Only scrolling down fetches the next page (resetting to the top, or new cards, never do).
    let lastScrollTop = 0;
    $('#scroller').addEventListener('scroll', () => {
        const top = $('#scroller').scrollTop;
        const byScroll = top > lastScrollTop;
        lastScrollTop = top;
        if (StockLoadMore.shouldLoad({
            loading: state.loading, hasMore: state.hasMore, site: state.site, page: state.page, byScroll,
            sentinelTop: $('#sentinel').getBoundingClientRect().top, viewport: window.innerHeight, youtube: asksYoutube(),
        })) {
            state.page += 1;
            runSearch(false);
        }
    }, { passive: true });
    $('#moreBtn').addEventListener('click', () => { state.page += 1; runSearch(false); });

    // ---------- result size ----------
    const sizeKey = () => state.site === 'collections' ? 'coll' : state.kind;
    let shownSize = '';
    function paintCardSize(anchor) {
        const key = sizeKey(), step = StockCardSize.stepFor(state.settings.cardSize, key);
        if (key + step === shownSize) return;
        shownSize = key + step;
        const grid = $('#grid'), sc = $('#scroller');
        let card = null, off = 0;
        if (anchor) {
            const top = sc.getBoundingClientRect().top;
            card = [...grid.children].find(c => c.getBoundingClientRect().bottom > top) || null;
            if (card) off = card.getBoundingClientRect().top - top;
        }
        for (const [k, v] of Object.entries(StockCardSize.vars(key, step))) grid.style.setProperty(k, v);
        grid.dataset.size = StockCardSize.LABELS[step].toLowerCase();
        $('#cardSize').value = step;
        $('#cardSize').setAttribute('aria-valuetext', StockCardSize.LABELS[step]);
        $('#cardSizeLabel').textContent = StockCardSize.LABELS[step];
        if (card) sc.scrollTop += card.getBoundingClientRect().top - sc.getBoundingClientRect().top - off;
    }
    let sizeSaveTimer = 0;
    const currentStep = () => StockCardSize.stepFor(state.settings.cardSize, sizeKey());
    function setCardSize(step) {
        state.settings.cardSize = StockCardSize.withStep(state.settings.cardSize, sizeKey(), step);
        paintCardSize(true);
        redrawWaves();
        clearTimeout(sizeSaveTimer);
        sizeSaveTimer = setTimeout(() => api.saveSettings({ cardSize: state.settings.cardSize }).catch(() => {}), 400);
    }
    function redrawWaves() {
        requestAnimationFrame(() => {
            for (const c of $('#grid').querySelectorAll('.card.kind-audio')) { const p = waves.get(c.dataset.key); if (p) drawWave(c.querySelector('canvas.wave'), p); }
        });
    }
    $('#cardSize').addEventListener('input', e => setCardSize(Number(e.target.value)));
    let wheelSt = {};
    $('#scroller').addEventListener('wheel', e => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const r = StockCardSize.wheel(wheelSt, { deltaY: e.deltaY, deltaMode: e.deltaMode, now: performance.now() });
        wheelSt = r.st;
        if (r.step) setCardSize(currentStep() + r.step);
    }, { passive: false });
    document.addEventListener('keydown', e => {
        if (e.target.matches && e.target.matches('input:not([type=range]):not([type=checkbox]), textarea, select, [contenteditable]')) return;
        if (!$('#player').hidden || document.querySelector('dialog[open]')) return;
        const k = { 'card.bigger': 1, 'card.smaller': -1, 'card.reset': 'reset' }[Shortcuts.actionFor(e, state.settings, ['card.bigger', 'card.smaller', 'card.reset'])];
        if (!k) return;
        e.preventDefault();
        setCardSize(k === 'reset' ? StockCardSize.DEFAULT_STEP : currentStep() + k);
    });

    // ---------- cards ----------
    // Playlists, and albums / series / seasons from your folders (they open the same way).
    const GROUP_NAME = { album: 'Album', series: 'Series', season: 'Season', pack: 'Pack', franchise: 'Franchise' };
    // A season folder under OVA & Movies or Clips is not a season: it says what it is.
    const extraSection = item => (item.playlist && item.playlist.folder === 'season' && item.section && item.section !== 'Episodes') ? item.section : '';
    const isFranchiseSeries = item => !!(item.group && item.group.franchise && item.playlist && item.playlist.folder === 'series');
    const groupName = item => extraSection(item) || (isFranchiseSeries(item) ? 'Franchise' : GROUP_NAME[item.playlist && item.playlist.folder]) || 'Playlist';
    const groupWord = item => extraSection(item) ? 'folder' : groupName(item).toLowerCase();
    const openWord = item => extraSection(item) ? (item.section === 'Clips' ? 'clips' : 'OVAs & movies') : groupWord(item);
    // The card's title without the show name a season repeats ("Cowboy Bebop · Season 1": the bar names the show once).
    const cardTitle = item => (item.show && item.title.startsWith(`${item.show} · `)) ? item.title.slice(item.show.length + 3) : item.title;
    const listUnit = item => (item.playlist && item.playlist.unit) || (item.kind === 'audio' ? 'track' : 'video');
    const isFolderGroup = item => !!(item.playlist && item.playlist.folder);
    // What a group holds, counted per kind: "3 seasons · 152 episodes · 2 OVAs · 19 clips".
    function countText(item) {
        const pl = item.playlist;
        if (!pl) return '';
        const p = pl.parts;
        if (p) {
            const music = isFranchiseSeries(item) && item.group.music ? plural(item.group.music, 'track') : '';
            return [p.seasons ? `${plural(p.seasons, 'season')} · ${plural(p.episodes, 'episode')}` : '', p.extras ? plural(p.extras, 'OVA') : '', p.clips ? plural(p.clips, 'clip') : '', music].filter(Boolean).join(' · ') || '0 seasons';
        }
        return pl.count ? plural(pl.count, listUnit(item)) : '';
    }

    function cardFor(item, opts = {}) {
        const media = h('div', { class: 'media' });
        const thumb = item.localThumb ? fileUrl(item.localThumb) : item.thumb;
        if (!thumb && item.source === 'folders' && (item.kind !== 'audio' || item.playlist)) {
            // Your own images and videos (and album / series covers): made in the background when the card shows.
            media.append(h('img', { alt: '', draggable: 'false', class: 'thumb pending' }));
        }
        if (item.playlist) {
            // A playlist: its cover, how many videos, and "Open playlist".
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
        // The corner names the source; on your own groups it says what the card is (Album, Series, Season, Clips...).
        // In the Library scope your own files need no "Library" label. Counts and shape go under the title, not on the picture.
        if (isFolderGroup(item)) media.append(h('span', { class: `badge src ${item.source}`, text: groupName(item) }));
        else if (!(state.site === 'library' && item.source === 'folders')) media.append(h('span', { class: `badge src ${item.source}`, text: SITE_LABEL[item.source] || item.source }));
        if (!item.playlist && item.duration) media.append(h('span', { class: 'badge dur', text: StockDuration.roughDuration(item.duration), title: fmtDuration(item.duration, item.kind) }));
        media.append(h('div', { class: 'flags' }));
        if (!item.playlist) media.append(starButton(item));
        if (!item.playlist) media.append(h('button', { class: 'pick', 'data-act': 'pick', title: 'Pick (or Ctrl-click the card; Shift-click: a range). While anything is picked, a click adds or removes; Esc ends', 'aria-label': 'Pick' }, icon('check')));
        media.append(h('div', { class: 'playline' }));
        if (canMark(item)) media.append(h('div', { class: 'mark-band', hidden: true, title: 'Marked in / out: only this part is added' }));
        media.append(h('div', { class: 'progress' }, h('span')));
        media.append(h('button', { class: 'cancel-dl', 'data-act': 'cancel', title: 'Cancel download', 'aria-label': 'Cancel download' }, icon('close')));

        const res = item.width && item.height && !item.sizeIsShape ? `${Math.min(item.width, item.height)}p` : '';
        const epCode = item.epTitle ? `S${String(item.season ?? 1).padStart(2, '0')}E${String(item.episode ?? 0).padStart(2, '0')} · ${item.epTitle}` : '';
        const folderSeries = item.playlist && item.playlist.folder === 'series';
        const sub = h('div', { class: 'sub', title: item.summary || '' }, item.playlist ? [countText(item), folderSeries ? '' : item.author, item.albumInfo && item.albumInfo.year || ''].filter(Boolean).join(' · ') : epCode || item.author || SITE_LABEL[item.source]);
        if (item.source === 'openverse' && item.origin) sub.append(` · ${ORIGIN_LABEL[item.origin] || item.origin}`);
        if (item.source === 'link' && item.site) sub.append(` · ${item.site}`);
        // Library and "Your folders" show both kinds together: say which one it is.
        if (item.kind === 'audio' && !item.playlist && (['library', 'collections'].includes(state.site) || item.source === 'folders') && item.category) sub.append(item.category === 'music' ? ' · music' : ' · sound effect');
        if (!item.playlist && item.organizationPath && (state.site === 'library' || state.site === 'folders') && (state.query || state.filters.tag)) sub.append(' · ', h('span', { class: 'credit', text: item.organizationPath, title: `In ${item.organizationPath}` }));
        if (item.group && (item.group.ai || item.group.mine)) sub.append(' · ', h('span', { class: 'credit', text: item.group.ai ? 'Grouped by AI' : 'Edited by you', title: 'Right-click for Rename, Merge into…, Move or Ungroup.' }));
        if (item.kind === 'video' && res) sub.append(` · ${res}`);
        if (item.kind === 'video' && !item.playlist) sub.append(h('span', { class: 'shape-txt', text: cardShape(item.width, item.height) ? ` · ${cardShape(item.width, item.height)}` : '' }));
        if (item.rightsUnknown) sub.append(' · ', h('span', { class: 'credit', text: 'check the rights', title: item.license }));
        else if (item.nc) sub.append(' · ', h('span', { class: 'credit', text: 'no commercial use', title: item.license }));
        else if (item.credit) sub.append(' · ', h('span', { class: 'credit', text: 'credit needed', title: item.license }));

        const actions = h('div', { class: 'actions' },
            isFolderGroup(item) && state.site === 'folders' ? h('button', { class: 'btn inline-toggle', type: 'button', 'data-act': 'inline-toggle', 'aria-expanded': String(inlineOpen.has(item.key)), title: 'Show what is in it here (Shift+Enter: open)' }, inlineOpen.has(item.key) ? '▾ Collapse' : '▸ Expand') : null,
            item.playlist
                ? h('button', { class: 'btn add', 'data-act': 'openlist', title: isFolderGroup(item) ? `See the ${listUnit(item)}s in this ${groupWord(item)}` : 'See the videos in this playlist, pick some or download all' }, icon('stack'), h('span', { class: 'lbl', text: `Open ${openWord(item)}` }))
                : h('button', { class: 'btn add', 'data-act': 'add', title: hasSound(item) ? 'Add at the playhead in the current timeline (right-click: only video or only audio)' : 'Add at the playhead in the current timeline' }, icon('plus'), h('span', { class: 'lbl', text: 'Add to timeline' })),
            isFolderGroup(item) ? h('button', { class: 'btn group-edit', type: 'button', 'data-act': 'edit-group', title: 'Edit group', 'aria-label': 'Edit group' }, 'Edit group') : item.playlist ? h('button', { class: 'btn icon', 'data-act': 'playlist', title: 'Download all: every video into a folder named after the playlist', 'aria-label': 'Download all' }, icon('down'))
                : item.source === 'folders' ? null : h('button', { class: 'btn icon', 'data-act': 'download', title: 'Download to library', 'aria-label': 'Download' }, icon('down')),
            isFolderGroup(item) ? null : h('button', { class: 'btn icon', 'data-act': 'open', title: 'Preview', 'aria-label': 'Preview' }, icon('expand')));

        const card = h('div', {
            class: `card kind-${item.kind}${opts.row ? ' row' : ''}${item.playlist ? ' is-playlist' : ''}${isFolderGroup(item) ? ' is-folder-group' : ''}${groupSel.has(item.key) ? ' picked' : ''}${item.playlist && item.playlist.folder ? ` is-${item.playlist.folder}` : ''}${item.height > item.width * 1.05 ? ' tall' : ''}`, tabindex: '0', 'data-key': item.key,
        },
        opts.row ? h('span', { class: 'trk-num', text: String(opts.row) }) : null,
        media,
        h('div', { class: 'info' }, h('div', { class: 'title', text: cardTitle(item), title: item.title }), sub, opts.row ? null : actions),
        tagRow(item),
        opts.row ? h('span', { class: 'trk-dur', text: item.duration ? fmtDuration(item.duration, item.kind) : '' }) : null,
        opts.row ? actions : null);

        if (organizationEligible(item)) {
            const checkbox = h('input', { type: 'checkbox', 'data-act': 'organize-pick', 'aria-label': 'Select ' + item.title });
            checkbox.checked = groupSel.has(item.key) || basket.items.has(item.key);
            card.prepend(h('label', { class: 'organization-pick', 'data-act': 'organize-pick', hidden: !organizeMode }, checkbox, 'Select'));
            if (!item.group || !['franchise', 'series'].includes(item.group.type)) card.prepend(h('button', {
                class: 'organization-move-handle', type: 'button', draggable: 'true',
                title: 'Drag to move', 'aria-label': 'Move ' + item.title, hidden: !organizeMode,
                ondragstart: e => beginMoveDrag(e, item),
                ondragend: () => { if (moveBusy) clearMoveVisuals(); else cancelMoveDrag(); },
                onclick: e => { e.stopPropagation(); e.preventDefault(); openGroupEditor([item], 'move'); },
                onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openGroupEditor([item], 'move'); } },
            }, icon('grip')));
        }
        if (item.group?.stable) {
            card.addEventListener('dragover', e => moveOver(e, { id: item.group.id }));
            card.addEventListener('dragleave', e => { e.currentTarget.classList.remove('move-drag-over', 'move-invalid'); });
            card.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); moveSubmit({ id: item.group.id }); });
        }
        paintFlags(card, item);
        if (basket.items.has(item.key)) { basket.items.set(item.key, item); card.classList.add('picked'); }
        card.addEventListener('mouseenter', () => { startHover(card, item); if (marks.has(item.key)) paintCardMark(card, item); });
        if (marks.has(item.key)) requestAnimationFrame(() => paintCardMark(card, item));
        card.addEventListener('mouseleave', () => stopHover(card));
        card.addEventListener('dragstart', e => e.preventDefault()); // dragging is handled below (needs a clear move)
        card.addEventListener('pointerdown', e => armDrag(e, card, () => item));
        card.addEventListener('mousedown', e => {
            // A mouse click shouldn't leave the card focused: that keeps its "Add to timeline" actions
            // on screen after the pointer moves on. Tab still focuses it for keyboard users.
            if (e.button === 0 && !e.target.closest('button, input, select, a, textarea, [data-act]')) e.preventDefault();
        });
        if (item.kind === 'audio' && !item.playlist) waveObserver.observe(card);
        if (media.querySelector('img.pending')) thumbObserver.observe(card);
        // Right-click: star into collections (sounds: also correct music / sound effect).
        if (!item.playlist) card.addEventListener('contextmenu', e => { e.preventDefault(); if (!e.target.closest('.media')) openCardMenu(e, item); });
        else if (item.group && item.group.id) card.addEventListener('contextmenu', e => { e.preventDefault(); coverMenu(e, item); });
        const addBtn = card.querySelector('.btn.add');
        if (addBtn && canConvert(item)) addBtn.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); openAddMenu(e, item, () => ({})); });
        card.addEventListener('keydown', e => {
            if (e.target !== card) return; // Buttons handle their own keyboard activation.
            if (e.key === 'Enter' && item.playlist && inlineActive() && !e.shiftKey) return toggleInline(item.key, card);
            if (e.key === 'Enter') return item.playlist ? openPlaylistView(item.key) : openPlayer(item.key);
        });
        return card;
    }

    function paintFlags(card, item) {
        const flags = card.querySelector('.flags');
        flags.replaceChildren();
        if (item.paid && !item.downloaded) flags.append(h('span', { class: 'badge paid', title: 'Paid: the preview is watermarked. Downloading asks first, then licenses it on your own account (once; the file is kept in your library).', text: 'Paid' }));
        if (item.ai) flags.append(h('span', { class: 'badge', title: 'Every sound on this site is AI generated', text: 'AI only' }));
        if (item.inProject) flags.append(h('span', { class: 'badge inproj', title: 'Already in this project\'s Media Pool, it will be reused', text: 'In project' }));
        // Your own files are on disk by definition, and everything in the Library is: a badge only when a file is missing.
        const inLib = state.site === 'library';
        if (inLib && !item.downloaded && item.source !== 'folders') flags.append(h('span', { class: 'badge missing', title: 'The file is not on this PC any more', text: 'Not on disk' }));
        if (item.downloaded && !inLib && item.downloaded !== 'on disk') flags.append(h('span', { class: 'badge have', title: `In your library (${qualityText(item.downloaded)}), no download needed` }, icon('check'), qualityText(item.downloaded)));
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
        if (listView && listView.item.key === key) paintListBar();
        if (!$('#basketList').hidden && basket.items.has(key)) paintBasketList();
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
        if (act === 'openlist') return openPlaylistView(key);
        if (act === 'inline-toggle') return toggleInline(key, card);
        if (act === 'edit-group') return openGroupActions(itemByKey(key));
        if (act === 'organize-pick') { if (e.target.tagName !== 'INPUT') e.preventDefault(); return toggleOrganizationItem(key); }
        if (act === 'cancel') return cancelDownload(key);
        if (act === 'star') return openStarMenu(e, itemByKey(key));
        if (act === 'open') return openPlayer(key);
        if (act === 'tags-edit') return openTags(itemByKey(key));
        if (act === 'tag') return showTag(e.target.closest('[data-tag]').dataset.tag, itemByKey(key));
        if (act && act !== 'pick') return;
        const item = itemByKey(key);
        // Playlists aren't picked: a click opens them (their videos can be picked).
        if (!item) return;
        // Group cards (albums, shows, packs): Ctrl / Shift-click, the tick, or any click while some are picked, selects them for Ungroup / Merge.
        if (!organizeMode && item.group && (e.ctrlKey || e.metaKey || e.shiftKey || act === 'pick' || groupSel.size)) return pickGroup(key, e.shiftKey);
        if (item.playlist) return inlineActive() ? toggleInline(key, card) : openPlaylistView(key);
        if (organizeMode) return openPlayer(key);
        const ctrl = e.ctrlKey || e.metaKey || act === 'pick';
        // A plain click on a playing hover preview moves its playhead there (also in selection mode).
        if (!ctrl && !e.shiftKey && seekHover(e, card, item)) return;
        // Elsewhere a click opens the player; Ctrl / Shift-click (or the tick) picks, see Sel.intent.
        const mods = !basket.run && Sel.intent(basket.sel, { ctrl, shift: e.shiftKey });
        if (mods) return pick(key, mods);
        openPlayer(key);
    });
    // ---------- picked group cards (Ungroup / Merge several at once) ----------
    const groupSel = new Set();
    let groupAnchor = null;
    let organizeMode = false, organizeScope = '', manualChoices = null;
    const organizationEligible = item => ['folders', 'library'].includes(state.site) &&
        (item.group?.stable || (!item.playlist && (item.source === 'folders' || !!item.downloaded)));
    const manualSelection = () => [...groupSel].map(itemByKey).filter(Boolean).concat(basketItems());
    function clearOrganizationSelection() { groupSel.clear(); groupAnchor = null; setBasket(Sel.empty()); paintGroupSel(); }
    function syncOrganizeScope() {
        const scope = state.site + ':' + state.kind;
        if (organizeScope === scope) return;
        organizeScope = scope;
        if (!organizeMode) return;
        if (!['folders', 'library'].includes(state.site)) organizeMode = false;
        if (moveDrag) cancelMoveDrag();
        clearOrganizationSelection(); paintManualOrganization();
    }
    async function setOrganizeMode(enabled) {
        organizeMode = enabled && ['folders', 'library'].includes(state.site) && !basket.run;
        organizeScope = state.site + ':' + state.kind;
        if (typeof drag !== 'undefined') drag = null;
        if (moveDrag) cancelMoveDrag();
        clearOrganizationSelection(); paintManualOrganization(); paintLibView();
        if (organizeMode) {
            manualChoices = await api.groupEditChoices().catch(() => null);
            paintManualOrganization();
        }
    }
    function toggleOrganizationItem(key) {
        const item = itemByKey(key);
        if (!organizeMode || !item || !organizationEligible(item)) return;
        if (item.group) pickGroup(key, false);
        else { const visible = state.items.filter(organizationEligible).map(i => i.key); setBasket(Sel.click(basket.sel, key, { ctrl: true }, visible)); }
        paintManualOrganization();
    }
    function manualActionReason(items, action, choices = manualChoices) {
        if (!items.length) return 'Select local files or groups.';
        const groups = items.every(i => i.group?.stable);
        if (!groups && items.some(i => i.group || !organizationEligible(i))) return 'Select groups or files, not both.';
        const division = i => i.group?.division || i.division || i.category || i.kind;
        if (items.some(i => division(i) !== division(items[0]))) return 'Select one media division.';
        if (groups && items.some(i => i.group.role !== items[0].group.role)) return 'Select groups with the same role.';
        if (['rename', 'merge', 'ungroup'].includes(action) && !groups) return 'Select groups for this action.';
        if (['rename', 'ungroup'].includes(action) && items.length !== 1) return 'Select one group.';
        if (groups && ['create', 'move', 'remove'].includes(action) && items[0].group.role !== 'set') return 'Select leaf groups for this action.';
        if (['move', 'merge'].includes(action)) {
            if (!choices) return 'Group choices are unavailable. Reopen Organize to refresh.';
            const role = action === 'merge' ? items[0].group.role : groups ? 'umbrella' : 'set';
            if (!choices.groups.some(g => g.division === division(items[0]) && g.role === role && (action === 'merge' && items.length > 1 || !items.some(i => i.group?.id === g.id)))) return 'No compatible target group exists.';
        }
        return '';
    }
    function paintManualOrganization() {
        const toggle = $('#organizationToggle');
        toggle.setAttribute('aria-pressed', String(organizeMode)); toggle.disabled = !!basket.run;
        document.body.classList.toggle('organizing', organizeMode);
        const bar = $('#manualOrganization'); bar.hidden = !organizeMode;
        for (const card of document.querySelectorAll('#grid .card')) {
            if (organizeMode) card.classList.toggle('picked', groupSel.has(card.dataset.key) || basket.items.has(card.dataset.key));
            const label = card.querySelector('.organization-pick');
            if (label) { label.hidden = !organizeMode; label.querySelector('input').checked = groupSel.has(card.dataset.key) || basket.items.has(card.dataset.key); }
            const handle = card.querySelector('.organization-move-handle');
            if (handle) handle.hidden = !organizeMode;
        }
        paintMoveShelf();
        if (!organizeMode) return;
        const items = manualSelection();
        const reasons = new Set();
        const controls = [['create', 'Create group'], ['move', 'Move to group'], ['remove', 'Remove from group'], ['rename', 'Rename'], ['merge', 'Merge']].map(([action, label]) => {
            const reason = manualActionReason(items, action); if (reason) reasons.add(reason);
            return h('button', { type: 'button', class: 'btn small', disabled: !!reason, title: reason || label, onclick: () => openGroupEditor(manualSelection(), action) }, label);
        });
        bar.replaceChildren(...[h('span', { class: 'manual-count', text: items.length + ' selected', 'aria-live': 'polite' }), ...controls,
            listView?.item?.group?.stable ? h('button', { type: 'button', class: 'btn small', disabled: !items.length || !!manualActionReason(items, 'remove'), onclick: () => openSectionDialog('assign', null, manualSelection()) }, 'Move to section') : null,
            h('button', { type: 'button', class: 'btn small ghost', onclick: clearOrganizationSelection }, 'Clear'),
            h('span', { class: 'manual-reason muted small', role: 'status', text: [...reasons].join(' ') })].filter(Boolean));
    }
    $('#organizationToggle').addEventListener('click', () => setOrganizeMode(!organizeMode));
    async function refreshManualView() {
        const top = $('#scroller').scrollTop;
        const selected = organizeMode ? manualSelection() : [];
        const choices = await api.groupEditChoices().catch(() => null);
        if (listView?.item?.group?.stable && choices?.groups.some(g => g.id === listView.item.group.id)) {
            listView.saved.organizationDirty = true;
            for (const parent of listStack) parent.saved.organizationDirty = true;
            await reopenAlbum();
        } else { if (listView) leavePlaylistView(); await runSearch(true); }
        if (organizeMode) {
            groupSel.clear();
            const files = [];
            for (const old of selected) {
                const item = state.items.find(i => i.key === old.key);
                if (!item || !organizationEligible(item)) continue;
                if (item.group) groupSel.add(item.key); else files.push(item.key);
            }
            setBasket({ keys: files, anchor: files[0] || null });
        }
        if (document.activeElement === document.body || !document.activeElement?.isConnected) {
            (organizeMode ? document.querySelector('#manualOrganization button') : $('#q'))?.focus({ preventScroll: true });
        }
        $('#scroller').scrollTop = top;
        manualChoices = await api.groupEditChoices().catch(() => null);
        refreshOrganizationActions(); paintManualOrganization();
    }
    // ---------- Move destinations (drag and drop) ----------
    const MOVE_MIME = 'application/x-stock-browser-organization';
    let moveDrag = null, moveBusy = false, moveFilter = '', moveShelfBuilt = false;
    if (typeof window !== 'undefined') window.addEventListener('blur', () => { moveDrag = null; clearMoveVisuals(); });

    function moveSources(item) {
        if (!item) return [];
        const picked = item.group ? groupSel.has(item.key) : basket.items.has(item.key);
        return picked ? manualSelection() : [item];
    }

    function moveSessionFor(item) {
        if (!organizeMode || !item) return null;
        const sources = moveSources(item);
        if (!sources.length) return null;
        if (sources.some(i => !organizationEligible(i))) return { error: 'Select local files or groups.' };
        const groups = sources.every(i => i.group?.stable);
        if (!groups && sources.some(i => i.group)) return { error: 'Select groups or files, not both.' };
        const division = i => i.group?.division || i.division || i.category || i.kind;
        if (sources.some(i => division(i) !== division(sources[0]))) return { error: 'Select one media division.' };
        if (!manualChoices) return { error: 'Group choices are unavailable. Reopen Organize to refresh.' };
        let keys, groupSelection;
        if (groups) {
            const metas = sources.map(i => manualChoices.groups.find(g => g.id === i.group.id));
            if (metas.some(m => !m)) return { error: 'A selected group changed. Refresh and try again.' };
            if (metas.some(m => m.role !== metas[0].role)) return { error: 'Select groups with the same role.' };
            if (metas[0].role !== 'set') return { error: 'Select leaf groups to move.' };
            keys = metas.map(m => m.id);
            groupSelection = true;
        } else {
            keys = sources.map(i => i.key);
            groupSelection = false;
        }
        return { sources, keys, groupSelection, division: division(sources[0]), revision: manualChoices.revision, site: state.site, kind: state.kind, reqId: state.reqId, count: sources.length, token: Math.random().toString(36).slice(2) + Date.now().toString(36) };
    }

    function beginMoveDrag(e, item) {
        if (!organizeMode) { e.preventDefault(); return; }
        if (!manualChoices) { e.preventDefault(); toast('Group choices are unavailable. Reopen Organize to refresh.', 'err'); return; }
        const session = moveSessionFor(item);
        if (!session || session.error) { e.preventDefault(); if (session?.error) toast(session.error, 'err'); return; }
        moveDrag = session;
        e.dataTransfer.setData(MOVE_MIME, session.token);
        e.dataTransfer.effectAllowed = 'move';
        document.body.classList.add('moving');
        e.stopPropagation();
    }

    function moveTargetReason(target) {
        if (!moveDrag) return 'No active move.';
        if (target.root) return '';
        const g = manualChoices?.groups.find(x => x.id === target.id);
        if (!g) return 'That destination changed. Refresh and try again.';
        if (g.division !== moveDrag.division) return 'Different media division.';
        const need = moveDrag.groupSelection ? 'umbrella' : 'set';
        if (g.role !== need) return moveDrag.groupSelection ? 'Groups move under an umbrella.' : 'Files move into a set.';
        return '';
    }

    function moveOver(e, target) {
        if (!moveDrag) return;
        const el = e.currentTarget;
        const reason = moveTargetReason(target);
        if (reason) {
            e.dataTransfer.dropEffect = 'none';
            el.classList.add('move-invalid');
            el.classList.remove('move-drag-over');
            el.title = reason;
        } else {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            el.classList.add('move-drag-over');
            el.classList.remove('move-invalid');
            el.title = '';
        }
    }

    function clearMoveVisuals() {
        document.body.classList.remove('moving');
        for (const el of document.querySelectorAll('.move-drag-over, .move-invalid')) { el.classList.remove('move-drag-over', 'move-invalid'); el.title = ''; }
    }
    function cancelMoveDrag() { moveDrag = null; clearMoveVisuals(); }

    async function moveSubmit(target) {
        if (!moveDrag || moveBusy) return;
        if (moveDrag.reqId !== state.reqId || moveDrag.site !== state.site || moveDrag.kind !== state.kind) { cancelMoveDrag(); return; }
        const reason = moveTargetReason(target);
        if (reason) { toast(reason, 'err'); return; }
        const session = moveDrag;
        const label = target.root ? (session.groupSelection ? 'Root groups' : 'Ungrouped files') : (manualChoices.groups.find(x => x.id === target.id)?.name || 'group');
        moveBusy = true;
        try {
            await api.editGroups({ action: target.root ? 'remove' : 'move', keys: session.keys, expectedRevision: session.revision, ...(target.root ? {} : { targetId: target.id }) });
            moveDrag = null;
            clearMoveVisuals();
            try {
                await refreshManualView();
                toast(`Moved ${session.count} ${session.groupSelection ? 'group' : 'file'}${session.count === 1 ? '' : 's'} to ${label}. Undo is available from Organization.`, 'ok');
            } catch {
                toast('Move saved. Refresh the view to see it.', 'err', { label: 'Refresh', run: () => refreshManualView() });
            }
        } catch (err) {
            moveDrag = null;
            clearMoveVisuals();
            if (/stale|changed|refresh/i.test(err.message)) {
                try { manualChoices = await api.groupEditChoices().catch(() => null); await refreshManualView(); } catch { /* keep going */ }
                toast(err.message, 'err');
            } else {
                toast(err.message, 'err');
            }
        } finally {
            moveBusy = false;
        }
    }

    function moveTargetRow(target, label, roleLabel) {
        return h('div', {
            class: 'move-target',
            ondragover: e => moveOver(e, target),
            ondragleave: e => e.currentTarget.classList.remove('move-drag-over', 'move-invalid'),
            ondrop: e => { e.preventDefault(); moveSubmit(target); },
        }, h('span', { class: 'move-path', text: label }), roleLabel ? h('span', { class: 'move-role muted', text: roleLabel }) : null);
    }

    function paintMoveShelfList() {
        const groups = manualChoices?.groups || [];
        const q = moveFilter.toLowerCase();
        const filtered = groups.filter(g => !q || g.name.toLowerCase().includes(q) || g.division.toLowerCase().includes(q));
        const rows = filtered.map(g => {
            const parent = g.parentId ? groups.find(p => p.id === g.parentId) : null;
            return moveTargetRow({ id: g.id }, parent ? `${parent.name} / ${g.name}` : g.name, g.role === 'umbrella' ? 'Umbrella' : 'Set');
        });
        $('#moveShelfList').replaceChildren(...(rows.length ? rows : [h('p', { class: 'muted small', text: 'No matching destinations.' })]));
    }

    function paintMoveShelf() {
        const shelf = $('#moveShelf');
        shelf.hidden = !organizeMode;
        if (!organizeMode) return;
        if (moveShelfBuilt) { paintMoveShelfList(); return; }
        moveShelfBuilt = true;
        shelf.replaceChildren(
            h('div', { class: 'move-shelf-head' },
                h('input', { class: 'move-filter', type: 'search', placeholder: 'Filter destinations', 'aria-label': 'Filter move destinations', value: moveFilter, oninput: e => { moveFilter = e.target.value; paintMoveShelfList(); } }),
                h('span', { class: 'move-shelf-hint muted small', text: 'Drop a selection here, or onto a matching group card.' })),
            moveTargetRow({ root: true }, 'Ungrouped files', 'files'),
            moveTargetRow({ root: true }, 'Root groups', 'sets'),
            h('div', { class: 'move-list', id: 'moveShelfList' }));
        paintMoveShelfList();
    }

    async function openGroupActions(item) {
        if (!item?.group?.stable) return;
        const opener = document.activeElement;
        const choices = await api.groupEditChoices().catch(() => null);
        const dlg = h('dialog', { class: 'settings tags-dlg group-editor', 'aria-label': 'Group actions' });
        const buttons = [['rename', 'Rename'], ['create', 'Create parent group'], ['move', 'Move to group'], ['remove', 'Remove from group'], ['merge', 'Merge'], ['ungroup', 'Ungroup']].map(([action, label]) => {
            const reason = manualActionReason([item], action, choices);
            return h('button', { type: 'button', class: 'btn', disabled: !!reason, title: reason || label, onclick: () => { dlg.close(); openGroupEditor([item], action); } }, label);
        });
        dlg.append(h('header', {}, h('h2', { text: 'Edit ' + item.title })), h('div', { class: 'group-action-list' }, ...buttons, h('p', { class: 'muted small' }, ...[...new Set(buttons.filter(b => b.disabled).map(b => b.title))].map(text => h('span', { text: text + ' ' })))),
            h('footer', {}, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Close')));
        dlg.addEventListener('close', () => { dlg.remove(); opener?.focus({ preventScroll: true }); }, { once: true });
        document.body.append(dlg); dlg.showModal();
    }
    function pickGroup(key, range) {
        const keys = [...document.querySelectorAll('#grid .card')].filter(c => itemByKey(c.dataset.key)?.group).map(c => c.dataset.key);
        if (range && groupAnchor && keys.includes(groupAnchor) && keys.includes(key)) {
            const [a, b] = [keys.indexOf(groupAnchor), keys.indexOf(key)].sort((x, y) => x - y);
            for (const k of keys.slice(a, b + 1)) groupSel.add(k);
        } else {
            if (groupSel.has(key)) groupSel.delete(key); else groupSel.add(key);
            groupAnchor = key;
        }
        paintGroupSel();
    }
    function clearGroupSel() { groupSel.clear(); groupAnchor = null; paintGroupSel(); }
    function paintGroupSel() {
        if (organizeMode) { $('#groupBar')?.remove(); paintManualOrganization(); return; }
        for (const c of document.querySelectorAll('#grid .card')) c.classList.toggle('picked', groupSel.has(c.dataset.key) || (!itemByKey(c.dataset.key)?.group && c.classList.contains('picked')));
        let bar = $('#groupBar');
        if (!groupSel.size) { if (bar) bar.remove(); return; }
        if (!bar) { bar = h('div', { id: 'groupBar', class: 'group-bar', role: 'toolbar', 'aria-label': 'Picked groups' }); document.body.append(bar); }
        const n = groupSel.size;
        const selected = () => [...groupSel].map(itemByKey).filter(Boolean);
        bar.replaceChildren(
            h('span', { class: 'group-bar-n', text: `${n} group${n === 1 ? '' : 's'} picked` }),
            h('button', { class: 'btn', onclick: () => openGroupEditor(selected(), 'create') }, 'Create group'),
            h('button', { class: 'btn', onclick: () => openGroupEditor(selected(), 'move') }, 'Move to…'),
            h('button', { class: 'btn', onclick: () => openGroupEditor(selected(), 'remove') }, 'Remove from group'),
            h('button', { class: 'btn', onclick: () => openGroupEditor(selected(), 'merge') }, 'Merge into…'),
            h('button', { class: 'btn', onclick: () => {
                const items = selected();
                if (items.length !== 1) return toast('Pick one group to review.', 'err');
                organizeFolders({ scope: orgDivision(items[0]), target: { groupId: items[0].group.id } });
            } }, 'Review organization…'),
            listView?.item?.group?.stable ? h('button', { class: 'btn', onclick: () => openSectionDialog('assign', null, selected()) }, 'Move to section…') : null,
            h('button', { class: 'btn', onclick: clearGroupSel }, 'Clear'));
    }
    async function undoGroupEdit() {
        try {
            const { revision, canUndo } = await api.groupEditChoices();
            if (!canUndo) return toast('No group edit to undo.', 'err');
            await api.undoOrganization(revision);
            clearOrganizationSelection(); await refreshManualView();
            toast('Group edit undone.', 'ok');
            refreshOrganizationActions();
        } catch (err) { toast(err.message, 'err'); }
    }

    async function saveSectionEdit(edit) {
        try {
            const owner = listView?.item?.group;
            if (!owner?.stable) throw new Error('Open a local group first.');
            await api.editSections({ ...edit, groupId: owner.id, expectedRevision: owner.revision });
            if (!organizeMode) clearGroupSel();
            await refreshManualView();
            toast('Section edit saved. Undo is available from Organization.', 'ok');
        } catch (err) { if (/stale|changed|refresh/i.test(err.message)) await refreshManualView(); toast(err.message, 'err'); }
    }
    function openSectionDialog(action, section = null, selected = []) {
        let owner = listView?.item?.group;
        const opener = document.activeElement;
        if (!owner?.stable) return toast('Open a local group first.', 'err');
        let sections = listView.sections || [];
        const dlg = h('dialog', { class: 'settings tags-dlg group-editor', 'aria-label': 'Edit section' });
        const name = h('input', { 'aria-label': 'Section name', autocomplete: 'off', placeholder: 'Section name' });
        name.value = action === 'rename' ? section.label : '';
        const destination = h('select', { 'aria-label': 'Destination section' }, h('option', { value: '', text: 'Unsectioned' }), ...sections.filter(s => s.id !== section?.id).map(s => h('option', { value: s.id, text: s.label })));
        const titles = { create: 'Create section', rename: 'Rename section', remove: 'Remove section', assign: 'Move to section' };
        const error = h('p', { class: 'muted small', role: 'alert' });
        const submit = async () => {
            const button = dlg.querySelector('button[type="submit"]'); button.disabled = true;
            const keys = selected.map(i => i.group?.stable ? i.group.id : i.key);
            try {
                await api.editSections({ action, groupId: owner.id, sectionId: section?.id, label: name.value, destinationId: destination.value || null, keys, expectedRevision: owner.revision });
                dlg.close(); if (!organizeMode) { clearGroupSel(); clearBasket(); } await refreshManualView(); toast('Section edit saved. Undo is available from Organization.', 'ok');
            } catch (err) {
                button.disabled = false;
                if (/stale|changed|refresh/i.test(err.message)) {
                    try {
                        const fresh = await api.openPlaylist(listView.item.key, { category: listView.item.category });
                        owner = fresh.group?.group; sections = fresh.sections || [];
                        destination.replaceChildren(h('option', { value: '', text: 'Unsectioned' }), ...sections.filter(s => s.id !== section?.id).map(s => h('option', { value: s.id, text: s.label })));
                        button.disabled = !owner?.stable || (!!section && !sections.some(s => s.id === section.id));
                    } catch { button.disabled = true; }
                }
                error.textContent = err.message + ' Check the refreshed choices and submit again.';
                toast(err.message, 'err');
            }
        };
        dlg.append(h('form', { method: 'dialog', onsubmit: e => { e.preventDefault(); return submit(); } },
            h('header', {}, h('h2', { text: titles[action] }), h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('close'))),
            error,
            ['create', 'rename'].includes(action) ? h('div', { class: 'row' }, name) : h('div', { class: 'row' }, destination),
            h('p', { class: 'muted small', text: action === 'remove' ? 'Members move to the selected destination. Nothing changes on disk.' : 'Nothing changes on disk.' }),
            h('footer', {}, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save'))));
        dlg.addEventListener('close', () => { dlg.remove(); opener?.focus({ preventScroll: true }); }, { once: true });
        document.body.append(dlg); dlg.showModal(); (['create', 'rename'].includes(action) ? name : destination).focus();
    }

    async function openGroupEditor(items, action) {
        if (!items.length) return toast('Select groups or local files first.', 'err');
        try {
            const opener = document.activeElement;
            let { revision, groups } = await api.groupEditChoices();
            const selectedGroups = items.every(i => i.group?.stable);
            if (!selectedGroups && items.some(i => i.group || (i.source !== 'folders' && !i.downloaded))) throw new Error('Select groups or downloaded files, not both.');
            const keys = selectedGroups ? items.map(i => i.group.id) : items.map(i => i.key);
            const selected = selectedGroups ? keys.map(key => groups.find(g => g.id === key)) : [];
            if (selected.some(g => !g)) throw new Error('A selected group changed. Refresh and try again.');
            const division = selectedGroups ? selected[0].division : (items[0].division || items[0].category || items[0].kind);
            const role = selectedGroups ? selected[0].role : 'set';
            if (items.some((i, index) => (selectedGroups ? selected[index].division : (i.division || i.category || i.kind)) !== division)) throw new Error('Select one media division.');
            if (selectedGroups && ['create', 'move', 'remove'].includes(action) && role !== 'set') throw new Error('Select leaf groups for this action.');
            if (action === 'rename' && keys.length !== 1) throw new Error('Select one group to rename.');
            let targets = groups.filter(g => g.division === division && g.role === (action === 'merge' ? role : selectedGroups ? 'umbrella' : 'set') && (action === 'merge' && keys.length > 1 || !keys.includes(g.id)));
            if (['move', 'merge'].includes(action) && !targets.length) throw new Error('No compatible target group exists.');
            if (selectedGroups && selected.some(g => g.role !== role)) throw new Error('Select groups with the same role.');
            const dlg = h('dialog', { class: 'settings tags-dlg group-editor', 'aria-label': 'Edit grouping' });
            const title = { create: 'Create group', move: 'Move to group', remove: 'Remove from group', rename: 'Rename group', merge: 'Merge groups', ungroup: 'Ungroup' }[action];
            const name = h('input', { 'aria-label': 'Group name', placeholder: 'Group name', autocomplete: 'off' });
            if (action === 'rename') name.value = selected[0].name;
            const target = h('select', { 'aria-label': 'Target group' }, ...targets.map(g => h('option', { value: g.id, text: g.name })));
            const error = h('p', { class: 'muted small', role: 'alert' });
            const save = async () => {
                const submit = dlg.querySelector('button[type="submit"]');
                submit.disabled = true;
                try {
                    await api.editGroups({ action, keys: action === 'merge' ? keys.filter(key => key !== target.value) : keys, expectedRevision: revision, ...(['create', 'rename'].includes(action) ? { label: name.value } : {}), ...(['move', 'merge'].includes(action) ? { targetId: target.value } : {}) });
                    dlg.close(); if (!organizeMode) { clearGroupSel(); clearBasket(); } await refreshManualView();
                    toast('Group edit saved. Undo is available from Organization.', 'ok');
                } catch (err) {
                    if (/stale|changed|refresh/i.test(err.message)) {
                        try {
                            const fresh = await api.groupEditChoices(); revision = fresh.revision; groups = fresh.groups;
                            targets = groups.filter(g => g.division === division && g.role === (action === 'merge' ? role : selectedGroups ? 'umbrella' : 'set') && (action === 'merge' && keys.length > 1 || !keys.includes(g.id)));
                            target.replaceChildren(...targets.map(g => h('option', { value: g.id, text: g.name })));
                            submit.disabled = selectedGroups && keys.some(key => !groups.some(g => g.id === key)) || (['move', 'merge'].includes(action) && !targets.length);
                        } catch { submit.disabled = true; }
                    } else submit.disabled = false;
                    error.textContent = err.message + ' Check the refreshed choices and submit again.';
                    toast(err.message, 'err');
                }
            };
            dlg.append(h('form', { method: 'dialog', onsubmit: e => { e.preventDefault(); return save(); } },
                h('header', {}, h('h2', { text: title }), h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('close'))),
                error,
                ['create', 'rename'].includes(action) ? h('div', { class: 'row' }, name) : null,
                ['move', 'merge'].includes(action) ? h('div', { class: 'row' }, target) : null,
                h('p', { class: 'muted small', text: 'Nothing changes on disk.' }),
                h('footer', {}, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, action === 'remove' ? 'Remove' : 'Save'))));
            dlg.addEventListener('close', () => { dlg.remove(); opener?.focus({ preventScroll: true }); }, { once: true });
            document.body.append(dlg); dlg.showModal();
            (['create', 'rename'].includes(action) ? name : ['move', 'merge'].includes(action) ? target : dlg.querySelector('footer button:last-child')).focus();
        } catch (err) { toast(err.message, 'err'); }
    }
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
        if (moveDrag) { e.preventDefault(); cancelMoveDrag(); return; }
        if (organizeMode) { e.preventDefault(); setOrganizeMode(false); $('#q').focus(); }
        else if (groupSel.size) clearGroupSel();
    });
    // Where a horizontal position sits in the card's playing preview: seconds into the audio or video,
    // or null when that spot doesn't map to the preview (no preview yet, or an audio cover).
    function hoverTimeAt(card, item, clientX) {
        const media = item.kind === 'audio' ? hover.audio : item.kind === 'video' ? hover.video : null;
        if (!media || !Number.isFinite(media.duration) || !media.duration) return null;
        const r = (item.kind === 'audio' ? card.querySelector('canvas.wave') || card.querySelector('.media') : card.querySelector('.media')).getBoundingClientRect();
        if (!r.width || clientX < r.left) return null;
        const at = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
        return at * media.duration;
    }
    function seekHoverAt(card, item, clientX) {
        const t = hoverTimeAt(card, item, clientX);
        if (t == null) return false;
        const media = item.kind === 'audio' ? hover.audio : hover.video;
        media.currentTime = t;
        media.skipTo = null;
        return true;
    }
    // Seeks the card's playing hover preview to the clicked spot: an audio card's waveform, or a
    // video's picture (it stays silent). False when the click wasn't on a playing preview.
    function seekHover(e, card, item) {
        if (hover.card !== card || !e.target.closest('.media')) return false;
        if (item.kind === 'audio' && hover.audio) {
            const r = card.querySelector('canvas.wave').getBoundingClientRect();
            if (e.clientX < r.left) return false; // on the cover: opens the player
        }
        return seekHoverAt(card, item, e.clientX);
    }
    // Alt over a playing preview: press it once to jump the playhead to the pointer, or hold it and
    // move the mouse to drag the playhead. This works without opening the full player.
    let lastPointerX = 0;
    const hoveredCard = () => hover.card || document.querySelector('.card:hover');
    document.addEventListener('pointermove', e => {
        lastPointerX = e.clientX;
        if (!e.altKey || cardRangeDrag || !$('#player').hidden || document.querySelector('dialog[open]')) return;
        const card = hoveredCard();
        if (!card || card !== hover.card) return;
        const item = itemByKey(card.dataset.key);
        if (item) seekHoverAt(card, item, e.clientX);
    }, { passive: true });
    document.addEventListener('keydown', e => {
        if (e.key !== 'Alt' || e.repeat || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
        if (!$('#player').hidden || document.querySelector('dialog[open]')) return;
        const card = hoveredCard();
        if (!card || card !== hover.card) return;
        const item = itemByKey(card.dataset.key);
        if (item) seekHoverAt(card, item, lastPointerX);
    });
    // Double-click opens the player (also on a playing preview, and in selection mode).
    $('#grid').addEventListener('dblclick', e => {
        const card = e.target.closest('.card');
        if (card && !e.target.closest('[data-act]')) (itemByKey(card.dataset.key)?.playlist ? openPlaylistView : openPlayer)(card.dataset.key);
    });
    // A click on empty space between the cards clears the basket (with Undo).
    $('#scroller').addEventListener('click', e => {
        if ((e.target === $('#scroller') || e.target === $('#grid')) && basket.sel.keys.length && !basket.run) clearBasket();
    });

    // Alt + right-click drag across a playing preview sets In and Out, like the player's scrub bar.
    // A single Alt + right-click (no drag) clears the marks; while dragging, the preview seeks so you
    // can see the frame each point lands on.
    let cardRangeDrag = null;
    // The context menu opens on mouse-up, after the drag already ended: block it for a moment, and while a drag is on.
    let markMenuBlockUntil = 0;
    document.addEventListener('contextmenu', e => {
        if (performance.now() < markMenuBlockUntil || cardRangeDrag || playerRangeDrag) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    $('#grid').addEventListener('pointerdown', e => {
        if (e.button !== 2 || !e.altKey) return;
        const card = e.target.closest('.card');
        if (!card || card !== hover.card || !e.target.closest('.media')) return;
        const item = itemByKey(card.dataset.key);
        const from = item && hoverTimeAt(card, item, e.clientX);
        if (from == null || !canMark(item)) return;
        e.preventDefault();
        e.stopPropagation();
        cardRangeDrag = { card, item, from, moved: false, pointerId: e.pointerId, dur: item.kind === 'audio' ? hover.audio.duration : hover.video.duration };
        card.setPointerCapture(e.pointerId);
        card.classList.add('marking');
    });
    $('#grid').addEventListener('pointermove', e => {
        if (!cardRangeDrag) return;
        const { card, item } = cardRangeDrag;
        const t = hoverTimeAt(card, item, e.clientX);
        if (t == null) return;
        cardRangeDrag.moved = true;
        seekHoverAt(card, item, e.clientX); // show the frame under the pointer as the range is drawn
        const fps = markFps(item);
        const a = Marks.snap(Math.min(t, cardRangeDrag.from), fps);
        const b = Marks.snap(Math.max(t, cardRangeDrag.from), fps);
        setMark(item, { in: a, out: b }, cardRangeDrag.dur);
    });
    function endCardRange() {
        if (!cardRangeDrag) return;
        const { card, item, moved, pointerId } = cardRangeDrag;
        markMenuBlockUntil = performance.now() + 500;
        // A click with no drag clears the marks (a drag already set them in pointermove).
        if (!moved) setMark(item, null);
        cardRangeDrag = null;
        card.classList.remove('marking');
        if (card.hasPointerCapture?.(pointerId)) card.releasePointerCapture(pointerId);
    }
    $('#grid').addEventListener('pointerup', endCardRange);
    $('#grid').addEventListener('pointercancel', endCardRange);
    $('#grid').addEventListener('contextmenu', e => {
        if (cardRangeDrag || (e.altKey && e.target.closest('.card .media'))) e.preventDefault();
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
        if (state.settings.hoverPreviews === false || performance.now() < hoverQuietUntil || !$('#player').hidden) return;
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
            let src = item.localFile && item.kind !== 'image' ? fileUrl(item.localFile)
                : item.previewFile ? fileUrl(item.previewFile) : item.preview; // previewFile: fetched ahead
            // YouTube and other yt-dlp results: a direct link to their audio, or for YouTube videos a
            // small MP4 (both looked up ahead, see fetchAhead).
            if (!src && item.ytdlp && (item.kind === 'audio' || (item.kind === 'video' && item.source === 'youtube'))) {
                card.classList.add('loading');
                src = await (item.kind === 'audio' ? stream(item, true) : videoStream(item, true));
                card.classList.remove('loading');
                if (hover.card !== card) return;
            }
            if (!src || item.kind === 'image') return;
            if (item.kind === 'video') {
                const v = trackPreview(h('video', { src, muted: true, loop: true, playsinline: true, preload: 'auto' }), () => hover.video === v);
                v.muted = true;
                card.querySelector('.media').insertBefore(v, card.querySelector('.badge'));
                v.addEventListener('loadedmetadata', () => learnShape(item, v.videoWidth, v.videoHeight));
                v.play().catch(() => {});
                hover.video = v;
                card.classList.add('playing');
                const line = card.querySelector('.playline');
                const tick = () => {
                    const at = Number.isFinite(v.duration) && v.duration ? v.currentTime / v.duration : 0;
                    line.style.left = `${at * v.offsetWidth}px`;
                    hover.raf = requestAnimationFrame(tick);
                };
                tick();
            } else if (item.kind === 'audio') {
                const which = whichFor(item) || 'preview';
                // Files on disk, and sites' previews already measured (fetched ahead), play levelled from
                // the start; the rest start quietly and glide to their level once it's measured.
                const level = (which === 'local' || readyAhead(item) || state.settings.compressVolume) ? await quickly(levelFor(item, which)) : knownLevel(item, which);
                if (hover.card !== card) return;
                const a = trackPreview(new Audio(level ? level.url : src), () => hover.audio === a && hover.card === card);
                if (level) {
                    window.PreviewLevel.attach(a, level.gainDb);
                    if (level.peaks) setPeaks(item, level.peaks, true);
                } else {
                    startQuiet(a);
                    playPlain(a);
                    whenLevelled(item, which, a);
                }
                skipLeadingSilence(a, item);
                a.play().catch(() => {});
                hover.audio = a;
                card.classList.add('playing');
                const line = card.querySelector('.playline');
                const wave = card.querySelector('canvas.wave');
                const tick = () => {
                    // Across the waveform only (it starts after the cover, if the card has one); at its
                    // start while the sound is still loading.
                    const at = playFraction(a);
                    line.style.left = `${wave.offsetLeft + at * wave.offsetWidth}px`;
                    hover.raf = requestAnimationFrame(tick);
                };
                tick();
                a.addEventListener('ended', () => card.classList.remove('playing'));
            }
        }, item.kind === 'audio' ? 120 : 220);
    }

    // The audio link of a yt-dlp result (YouTube...), or null. A failed lookup (timed out, dropped by
    // a new search) isn't remembered, so hovering again asks again. `urgent` (hover, player) always asks
    // the main process: it answers from its cache, skips the queue, and knows when a link expires.
    const streams = new Map();
    function stream(item, urgent = false) { return askStream(streams, item, 'audio', urgent); }
    // A YouTube video's small MP4 for hovering, or null.
    const videoStreams = new Map();
    function videoStream(item, urgent = false) { return askStream(videoStreams, item, 'video', urgent); }
    function askStream(known, item, kind, urgent) {
        if (known.has(item.key) && !urgent) return known.get(item.key);
        const p = api.previewStream(item.key, kind, urgent).catch(() => null).then(url => {
            if (!url && known.get(item.key) === p) known.delete(item.key);
            return url;
        });
        known.set(item.key, p);
        return p;
    }

    // ---------- previews fetched ahead ----------
    // Every result's preview is fetched as soon as the result arrives, a few at a time, in the order
    // shown; a new search drops the rest of the queue. Sounds are downloaded and measured in the
    // background (into the preview cache on disk, kept a day), so hovering plays at once, levelled,
    // with its final waveform; videos' small previews are downloaded so hovering plays from disk.
    // yt-dlp results (YouTube) only once their card is near the screen: every lookup is a yt-dlp run
    // against YouTube, and a whole page of them is what gets the bot check.
    // Previews of anything longer than half an hour aren't worth fetching ahead: they're fetched
    // only when hovered or opened.
    let aheadQueue = [];
    let aheadBusy = 0;
    const AHEAD_AT_ONCE = 6;
    const AHEAD_MAX_SECONDS = 30 * 60;
    const AHEAD_GIVE_UP_MS = 90 * 1000;
    // YouTube sounds are streamed and decoded in full to draw their waveform: only short ones ahead
    // (long ones get theirs once hovered or opened).
    const AHEAD_MAX_YT_SECONDS = 8 * 60;
    const tooLongAhead = item => item.duration > (item.ytdlp ? AHEAD_MAX_YT_SECONDS : AHEAD_MAX_SECONDS);
    // A card that comes into view goes to the front of the queue.
    function aheadFirst(item) {
        const i = aheadQueue.indexOf(item);
        if (i > 0) { aheadQueue.splice(i, 1); aheadQueue.unshift(item); }
    }
    function fetchAllAhead(items, reset = false) {
        if (reset) { aheadQueue = []; nearObserver.disconnect(); api.dropPreviewQueue(); } // the old results' links aren't needed now
        const wanted = items.filter(i => !i.playlist && !i.gif && !i.sticker && (i.kind === 'audio' || i.kind === 'video') && !i.localFile && !i.ready && !tooLongAhead(i));
        for (const i of wanted) {
            const card = i.ytdlp && !i.preview && document.querySelector(`.card[data-key="${CSS.escape(i.key)}"]`);
            if (card) nearObserver.observe(card);
        }
        aheadQueue.push(...wanted.filter(i => !i.ytdlp || i.preview));
        pumpAhead();
    }
    // About a screen around what's shown (the main process looks the links up in batches).
    const nearObserver = new IntersectionObserver(entries => {
        for (const en of entries) {
            if (!en.isIntersecting) continue;
            nearObserver.unobserve(en.target);
            const item = itemByKey(en.target.dataset.key);
            if (item && !aheadQueue.includes(item)) aheadQueue.unshift(item);
        }
        pumpAhead();
    }, { rootMargin: '0px 0px 25% 0px' });

    // Sounds measured ahead whose preview is in the cache on disk: they play levelled from the start.
    const cachedAhead = new Set();
    function readyAhead(item) { return measured.has(item.key) && cachedAhead.has(item.key); }
    // Hovering never waits more than a moment: past that it starts quietly and glides (see startQuiet).
    function quickly(p, ms = 400) {
        return Promise.race([p, new Promise(res => setTimeout(() => res(null), ms))]);
    }
    function pumpAhead() {
        while (aheadBusy < AHEAD_AT_ONCE && aheadQueue.length) {
            const item = aheadQueue.shift();
            aheadBusy++;
            // A fetch that hangs (a stuck download, a lost reply) gives its slot back after a while.
            const giveUp = new Promise(res => setTimeout(res, AHEAD_GIVE_UP_MS));
            Promise.race([fetchAhead(item).catch(() => {}), giveUp]).finally(() => { aheadBusy--; pumpAhead(); });
        }
    }
    async function fetchAhead(item) {
        if (item.localFile || item.ready) return; // on disk already
        if (item.lazy && !(await lookUpFiles(item, { quiet: true }))) return;
        if (tooLongAhead(item)) return; // its length may only be known now
        if (item.kind === 'audio') {
            if (item.ytdlp && !item.preview && !(await stream(item))) return;
            if (state.settings.levelPreviews === false && item.peaks) return;
            const w = await backgroundWave(item, 'preview', true);
            if (w && w.peaks) setPeaks(item, w.peaks, true);
            // The measurement may be remembered from an earlier day: make sure the file is here too.
            if (await api.previewFile(item.key).catch(() => null)) cachedAhead.add(item.key);
        } else if (item.ytdlp) {
            if (item.source === 'youtube') await videoStream(item);
        } else if (item.preview) {
            const f = await api.previewFile(item.key).catch(() => null);
            if (f) item.previewFile = f;
        }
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
            // Not measurable (no ffmpeg, too big): back up to the normal volume.
            if (hover.audio === el || playerMedia === el) glideTo(el, w && w.gainDb != null ? w.gainDb : 0);
        });
        levelFor(item, which).catch(() => null);
    }

    // A video on disk plays at the normalized level too: its loudness comes from the background
    // measurement (the file itself is not loaded into the panel), applied through Web Audio.
    function levelLocalVideo(item, v, isLocal) {
        if (!isLocal || !window.PreviewLevel) return;
        const normalize = state.settings.levelPreviews !== false;
        if (!normalize && !state.settings.compressVolume) return;
        backgroundWave(item, 'local', true).then(w => {
            if (!w || (normalize && w.gainDb == null) || playerMedia !== v || !v.isConnected) return;
            plainMedia.delete(v);
            v.volume = 1;
            window.PreviewLevel.attach(v, normalize ? w.gainDb : 0);
        }).catch(() => {});
    }

    // Levelled preview ({ url, gainDb, peaks }) when Normalize or Compress volume is on, else null.
    // With only Compress volume on, gainDb is 0 (no levelling) but the URL is still a same-origin blob
    // so the sound can go through the Web Audio compressor.
    async function levelFor(item, which) {
        if (!window.PreviewLevel) return null;
        const normalize = state.settings.levelPreviews !== false;
        if (!normalize && !state.settings.compressVolume) return null;
        const id = `${item.key}|${which}`;
        if (normalize && levelsKnown.has(id)) return levelsKnown.get(id);
        const r = await measureLevel(item, which);
        if (!r) return null;
        const out = normalize ? r : { url: r.url, gainDb: 0, peaks: r.peaks };
        if (normalize) levelsKnown.set(id, out);
        return out;
    }

    async function measureLevel(item, which) {
        // Compress only: no loudness needed, just the same-origin bytes for Web Audio.
        if (state.settings.levelPreviews === false) return window.PreviewLevel.prepare(item.key, which);
        // Measured in the background; the panel only fetches the bytes (no decoding here).
        const w = await backgroundWave(item, which, true);
        if (w && w.gainDb != null) return window.PreviewLevel.prepareGiven(item.key, which, w.gainDb);
        return window.PreviewLevel.prepare(item.key, which); // no ffmpeg: measured in the panel
    }

    // Waveform + loudness from the main process (cached there): the file on disk, or the site's
    // preview (the big player's larger preview is the same sound, so it shares the measurement).
    // forLevel: the loudness is needed too (a site's waveform picture only gives the shape).
    const bgWaves = new Map();
    const measured = new Set(); // keys whose site preview was measured (and is in the preview cache)
    function backgroundWave(item, which, forLevel = false) {
        const local = which === 'local';
        const id = `${local ? 'l' : forLevel ? 'v' : 'p'}|${item.key}`;
        const call = local ? api.localWave : forLevel ? api.previewLevel : api.previewWave;
        if (!bgWaves.has(id)) {
            bgWaves.set(id, call(item.key).catch(() => null).then(w => {
                if (forLevel && !local && w && w.gainDb != null) measured.add(item.key);
                return w;
            }));
        }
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
            const b = card.querySelector('.shape-txt');
            if (b) b.textContent = cardShape(w, hgt) ? ` · ${cardShape(w, hgt)}` : '';
        }
        if (state.playerIndex >= 0 && state.items[state.playerIndex] === item) paintPlayer();
    }

    // ---------- waveforms ----------
    // Drawn by the panel for every sound, from the same audio the levelling uses. Kept per
    // item so each sound is measured once; remembered between sessions in localStorage.
    const WAVES_KEY = 'sb-waves-2'; // -2: all drawn from the audio now (older ones partly from site pictures)
    try { localStorage.removeItem('sb-waves'); } catch { /* blocked: nothing to clean */ }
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
                const it = itemByKey(en.target.dataset.key);
                if (it && it.playlist) it.localThumb = p;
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
            aheadFirst(item);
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
            if (card && item.duration && !dur) card.querySelector('.media').append(h('span', { class: 'badge dur', text: StockDuration.roughDuration(item.duration), title: fmtDuration(item.duration, item.kind) }));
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
        if (act === 'add' || act === 'import') {
            opts = withPart(item, opts, true);
            if (opts === null) return;
        }
        if (!item.downloaded || act !== 'download') { state.busy.set(key, null); repaint(key); }
        try {
            if (act === 'download') {
                const r = await api.download(key, opts);
                item.downloaded = r.quality; item.ready = true;
                const norm = r.normalized ? ' and normalized' : '';
                toast((r.reused ? `Already in your library (${qualityText(r.quality)})${norm}, nothing downloaded.` : `Downloaded ${qualityText(r.quality)}${norm}.`) + silentNote(r), 'ok');
            } else if (act === 'add') {
                const r = await api.addToTimeline(key, opts);
                item.downloaded = r.quality; item.ready = true; item.inProject = true;
                const where = `${r.trackType === 'audio' ? 'A' : 'V'}${r.track}${r.audioTrack ? ` + A${r.audioTrack}` : ''}`;
                const from = r.reused ? 'from your library' : 'downloaded';
                toast(`Added to ${where} at the playhead (${from}${r.imported ? '' : ', reused the clip already in this project'}).` + silentNote(r), 'ok');
            } else if (act === 'import') {
                const r = await api.importToPool(key, opts);
                item.downloaded = r.quality; item.ready = true; item.inProject = true;
                toast((r.imported ? 'Imported into the Media Pool (Stock Library bin).' : 'Already in this project\'s Media Pool.') + silentNote(r), 'ok');
            }
        } catch (e) {
            if (isCancel(e)) toast(`Cancelled “${item.title}”.`);
            else errorToast(e);
        } finally {
            state.busy.delete(key);
            repaint(key);
            // A freshly downloaded sound can now be read from disk: draw its waveform.
            if (item.kind === 'audio' && item.ready && !waves.has(item.key)) { waveQueue.push(item); pumpWaves(); }
        }
    }

    // Stops a running download; the main process removes the half file and the action ends as "Cancelled".
    async function cancelDownload(key) {
        if (!state.busy.has(key)) return;
        try { await api.cancelDownload(key); } catch (e) { toast(e.message, 'err'); }
    }
    const isCancel = e => /download cancelled/i.test(e && e.message);

    // Most stock-site videos come without sound; said so a silent clip isn't taken for a broken download.
    const silentNote = r => (r.silent ? ' This video has no sound: the site offers it without audio.' : '');

    // ---------- basket (picked cards) ----------
    // Picking: core/selection.js. The bar at the bottom works on everything picked, also clips
    // picked in earlier searches; downloads run a few at a time, placing goes one by one in order.
    const BASKET_PARALLEL = 3;
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    function setBasket(sel) {
        const before = new Set(basket.sel.keys);
        basket.sel = sel;
        const now = new Set(sel.keys);
        for (const k of [...basket.items.keys()]) if (!now.has(k)) basket.items.delete(k);
        for (const k of sel.keys) if (!basket.items.has(k)) { const it = itemByKey(k); if (it) basket.items.set(k, it); }
        for (const k of new Set([...before, ...now])) {
            if (before.has(k) === now.has(k)) continue;
            document.querySelector(`.card[data-key="${CSS.escape(k)}"]`)?.classList.toggle('picked', now.has(k));
        }
        paintBasket();
        if (organizeMode) paintManualOrganization();
    }

    function pick(key, mods) {
        if (basket.run) return; // the list doesn't change while it's being worked through
        const visible = state.items.filter(i => !i.playlist).map(i => i.key);
        setBasket(Sel.click(basket.sel, key, mods, visible));
    }

    function clearBasket() {
        const saved = basket.sel;
        const items = new Map(basket.items);
        if (!saved.keys.length) return;
        setBasket(Sel.empty());
        $('#basketList').hidden = true;
        toast(`Cleared ${plural(saved.keys.length, 'picked clip')}.`, '', { label: 'Undo', run: () => {
            for (const [k, it] of items) basket.items.set(k, it);
            setBasket(saved);
        } });
    }

    const basketItems = () => basket.sel.keys.map(k => basket.items.get(k)).filter(Boolean);
    const ownFile = item => item.source === 'folders';

    function paintBasket() {
        const items = basketItems();
        const n = items.length;
        const bar = $('#basket');
        bar.hidden = organizeMode || (!n && !basket.run);
        document.body.classList.toggle('has-basket', !bar.hidden);
        if (bar.hidden) { $('#basketList').hidden = true; return; }
        const run = basket.run;
        const connected = state.resolve.connected;
        const fetchable = items.filter(i => !ownFile(i)).length;
        const btn = (label, ico, attrs) => h('button', { type: 'button', class: 'btn', ...attrs }, ico ? icon(ico) : null, label);
        $('#basketBar').replaceChildren(
            h('button', { type: 'button', class: 'basket-count', 'aria-expanded': String(!$('#basketList').hidden), title: 'See what\'s picked', onclick: toggleBasketList },
                h('span', { class: 'n', text: String(n) }), 'picked'),
            ...(run ? [
                h('span', { class: 'basket-progress', text: `${run.label} ${run.done} / ${run.total}…` }),
                btn(run.stop ? 'Stopping…' : 'Stop', 'close', { disabled: run.stop, onclick: stopBasket }),
            ] : [
                btn(`Download ${fetchable}`, 'down', { disabled: !fetchable, title: fetchable < n ? 'Your own files are skipped: they\'re already on this PC' : 'Download to your library', onclick: () => runBasket('download') }),
                btn(`Add ${n} to timeline`, 'plus', { class: 'btn primary', disabled: !connected, title: connected ? 'Place them at the playhead' : 'Open this panel from Resolve to add to the timeline', onclick: askAddBasket }),
                btn(`Import ${n}`, 'pool', { disabled: !connected, title: connected ? 'Into the Media Pool, not on the timeline' : 'Open this panel from Resolve to import', onclick: () => runBasket('import') }),
                btn('Create group', null, { disabled: !items.every(i => i.source === 'folders' || i.downloaded), onclick: () => openGroupEditor(items, 'create') }),
                btn('Move to…', null, { disabled: !items.every(i => i.source === 'folders' || i.downloaded), onclick: () => openGroupEditor(items, 'move') }),
                btn('Remove from group', null, { disabled: !items.every(i => i.source === 'folders' || i.downloaded), onclick: () => openGroupEditor(items, 'remove') }),
                btn('Review organization…', null, { disabled: !items.every(i => i.source === 'folders' || i.downloaded), onclick: () => {
                    const divisions = new Set(items.map(orgDivision));
                    if (divisions.size !== 1) return toast('Pick files in one media division.', 'err');
                    organizeFolders({ scope: [...divisions][0], target: { assetKeys: items.map(i => i.key) } });
                } }),
                h('button', { type: 'button', class: 'btn icon', title: 'Star them into a collection', 'aria-label': 'Add to collection', onclick: openBasketCollectMenu }, icon('star')),
                h('button', { type: 'button', class: 'btn ghost', title: 'Empty the basket (Esc)', onclick: clearBasket }, 'Clear'),
            ]));
        if (!$('#basketList').hidden) paintBasketList();
    }

    function toggleBasketList() {
        $('#basketList').hidden = !$('#basketList').hidden;
        paintBasket();
    }

    function paintBasketList() {
        const rows = basketItems().map(item => {
            const thumb = item.localThumb ? fileUrl(item.localThumb) : item.thumb;
            const pic = thumb && (item.kind !== 'audio' || item.thumbIsArt);
            return h('li', { class: state.busy.has(item.key) ? 'busy' : '' },
                pic ? h('img', { src: thumb, alt: '', draggable: 'false' }) : h('span', { class: 'b-ico' }, icon(item.kind === 'audio' ? 'sound' : 'expand')),
                h('div', { class: 'b-text' },
                    h('div', { class: 'b-title', text: item.title }),
                    h('div', { class: 'b-sub', text: `${SITE_LABEL[item.source] || item.source}${item.downloaded ? ' · in your library' : ''}` })),
                h('button', { type: 'button', class: 'btn icon ghost', title: 'Take it out', 'aria-label': 'Take it out', disabled: !!basket.run, onclick: () => setBasket(Sel.remove(basket.sel, item.key)) }, icon('close')));
        });
        $('#basketList').replaceChildren(h('ul', {}, ...rows));
    }

    // "Add N to timeline" asks once how: one after another, or stacked on top of each other.
    function askAddBasket(e) {
        const n = basketItems().length;
        if (n === 1) return runBasket('add', 'single');
        const r = e.currentTarget.getBoundingClientRect();
        const opt = (how, label, note) => h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); runBasket('add', how); } }, label, h('div', { class: 'menu-sub', text: note }));
        showMenu({ clientX: r.left, clientY: r.top - 140 }, h('div', { class: 'menu-head', text: `Add ${n} to the timeline` }),
            opt('sequence', 'One after another', 'From the playhead, each after the one before'),
            opt('stack', 'Stacked', 'All at the playhead, each on its own track'));
    }

    function stopBasket() {
        if (!basket.run) return;
        basket.run.stop = true;
        for (const item of basketItems()) if (state.busy.has(item.key)) api.cancelDownload(item.key).catch(() => {});
        paintBasket();
    }

    // act: download | add | import; how (add): sequence | stack | single.
    async function runBasket(act, how) {
        if (basket.run) return;
        const items = basketItems();
        const label = { download: 'Downloading', add: 'Adding', import: 'Importing' }[act];
        const toFetch = items.filter(i => !ownFile(i));
        const run = basket.run = { label: 'Downloading', done: 0, total: act === 'download' ? toFetch.length : items.length, stop: false };
        const failed = [];
        let cancelled = 0;
        const fail = (item, err) => { if (isCancel(err)) cancelled += 1; else failed.push(`${item.title} (${err.message})`); };
        paintBasket();

        // 1. Get the files, a few at a time (each card shows its own progress). Your own files are already here.
        const got = new Set(items.filter(ownFile).map(i => i.key));
        let fresh = 0;
        let reused = 0;
        await Sel.pool(toFetch, BASKET_PARALLEL, async item => {
            if (run.stop) return;
            state.busy.set(item.key, null); repaint(item.key);
            try {
                const r = await api.download(item.key);
                item.downloaded = r.quality; item.ready = true;
                if (r.reused) reused += 1; else fresh += 1;
                got.add(item.key);
            } catch (err) { fail(item, err); } finally {
                state.busy.delete(item.key); repaint(item.key);
                if (act === 'download') run.done += 1;
                paintBasket();
                if (item.kind === 'audio' && item.ready && !waves.has(item.key)) { waveQueue.push(item); pumpWaves(); }
            }
        });

        // 2. Place or import them one by one, in the order they were picked.
        let placed = 0;
        if (act !== 'download') {
            run.label = label;
            const opts = how === 'sequence' ? { sequence: true } : how === 'stack' ? { stack: true } : undefined;
            for (const item of items) {
                if (run.stop) break;
                if (!got.has(item.key)) { run.done += 1; continue; }
                state.busy.set(item.key, null); repaint(item.key);
                try {
                    const o = withPart(item, opts) || opts; // a clip whose marks make no part goes on whole
                    const r = act === 'add' ? await api.addToTimeline(item.key, o) : await api.importToPool(item.key, o);
                    item.downloaded = r.quality; item.ready = true; item.inProject = true;
                    placed += 1;
                } catch (err) {
                    fail(item, err);
                    if (!placed) break; // the first one failed: most likely no timeline, no point trying the rest
                } finally {
                    state.busy.delete(item.key); repaint(item.key);
                    run.done += 1;
                    paintBasket();
                }
            }
        }
        const stopped = run.stop || cancelled > 0;
        basket.run = null;
        paintBasket();

        const tail = [failed.length ? `${failed.length} failed` : '', stopped ? 'stopped' : ''].filter(Boolean).join(', ');
        let msg;
        if (act === 'download') msg = `Downloaded ${fresh}${reused ? `, ${reused} already in your library` : ''}`;
        else if (act === 'import') msg = `Imported ${plural(placed, 'clip')} into the Media Pool`;
        else msg = `Added ${plural(placed, 'clip')}${how === 'stack' ? ' stacked at the playhead' : how === 'sequence' ? ' one after another' : ''}`;
        toast(`${msg}${tail ? ` (${tail})` : ''}.`, failed.length ? '' : 'ok');
        if (failed.length) showNotices([{ message: `Not done: ${failed.slice(0, 4).join('; ')}${failed.length > 4 ? `; and ${failed.length - 4} more` : ''}` }]);
    }

    // Star everything picked into one collection (or a new one).
    function openBasketCollectMenu(e) {
        const r = e.currentTarget.getBoundingClientRect();
        const keys = basket.sel.keys.slice();
        const into = async id => {
            try {
                for (const k of keys) state.collections = await api.collect(id, k, true);
                const c = state.collections.find(x => x.id === id);
                toast(`Starred ${plural(keys.length, 'clip')} into “${c.name}”.`, 'ok');
                for (const k of keys) afterCollect(k, id, true);
                if (state.site === 'collections') paintCollBar();
            } catch (err) { toast(err.message, 'err'); }
        };
        const ticks = state.collections.map(c => h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); into(c.id); } }, c.name));
        const add = h('button', { role: 'menuitem', class: 'menu-new', onclick: ev => {
            ev.stopPropagation();
            const field = nameField('', async name => {
                closeCardMenu();
                if (!name) return;
                try { const res = await api.createCollection(name); state.collections = res.list; into(res.id); } catch (err) { toast(err.message, 'err'); }
            }, true);
            add.replaceWith(h('div', { class: 'menu-field' }, field));
            field.focus();
        } }, icon('plus'), 'New collection…');
        showMenu({ clientX: r.left, clientY: r.top - 44 - 30 * (ticks.length + 1) }, h('div', { class: 'menu-head', text: `Star ${plural(keys.length, 'clip')} into` }), ...ticks, add);
    }

    // Esc empties the basket, unless it first closes something else (a menu, the player, a dialog).
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !basket.sel.keys.length || basket.run) return;
        if (!$('#cardMenu').hidden || !$('#player').hidden || document.querySelector('dialog[open]') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
        e.preventDefault(); // handled: an opened playlist stays open
        if (!$('#basketList').hidden) { $('#basketList').hidden = true; paintBasket(); return; }
        clearBasket();
    }, true);

    // Every video of a playlist, into a folder named after it. Tracks you already have are skipped.
    async function downloadAll(key, opts) {
        const item = itemByKey(key);
        if (!item || state.busy.has(key)) return;
        state.busy.set(key, null); repaint(key);
        toast(`Downloading “${item.title}”… tracks you already have are skipped.`);
        try {
            const r = await api.downloadPlaylist(key, opts || playlistOpts(item));
            const parts = [`${r.downloaded} downloaded`];
            if (r.cancelled) parts.unshift('cancelled');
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

    // ---------- an opened playlist ----------
    // Its videos replace the results as normal cards (hover, player, picking) until "Back", which
    // brings the results back as they were, scroll position included.
    let listView = null; // { item, title, count, loading, saved }
    let listStack = [];  // the views a series' season was opened from (Back returns to them)

    function openPlaylistView(key) {
        const item = itemByKey(key);
        if (organizeMode) clearOrganizationSelection();
        if (!item || !item.playlist) return Promise.resolve();
        return openListView(item, () => api.openPlaylist(key, { category: item.category }));
    }

    // Shows `item`'s list in place of the results: a playlist (load = its videos) or a random pick (see the action palette).
    async function openListView(item, load) {
        const key = item.key;
        if (!$('#player').hidden) closePlayer();
        const req = ++state.reqId;
        stopHover();
        if (listView && listView.item.key !== key) { listStack.push(listView); listView = null; }
        if (!listView) {
            listView = { saved: {
                items: state.items, keys: state.keys, hasMore: state.hasMore, page: state.page, exhausted: state.exhausted,
                dupeCount: state.dupeCount, hiddenCount: state.hiddenCount, scroll: $('#scroller').scrollTop,
                nodes: [...$('#grid').children], info: [...$('#resultInfo').childNodes], more: !$('#moreBtn').hidden, empty: !$('#empty').hidden,
                audio: $('#grid').classList.contains('audio'),
            } };
        }
        Object.assign(listView, { item, title: item.title, count: item.playlist.count || 0, loading: true });
        state.items = []; state.keys = new Set(); state.hasMore = false; state.loading = true;
        $('#moreBtn').hidden = true;
        $('#empty').hidden = true;
        $('#grid').replaceChildren(...Array.from({ length: Math.min(12, listView.count || 12) }, () => h('div', { class: 'skeleton' })));
        $('#scroller').scrollTop = 0;
        $('#resultInfo').replaceChildren(item.random ? 'Picking…' : `Opening the ${groupWord(item)}…`);
        paintListBar();
        try {
            const r = await load();
            if (req !== state.reqId) return;
            state.items = r.items;
            for (const i of r.items) state.keys.add(i.key);
            Object.assign(listView, { title: r.title || item.title, count: r.items.length, sections: r.sections || [] });
            if (r.group?.group?.stable) listView.item = r.group;
            const { nodes, tracks, soundGrid } = listNodes(item, r, { editable: !!r.group?.group?.stable });
            $('#grid').replaceChildren(...nodes);
            $('#grid').classList.toggle('audio', soundGrid);
            $('#grid').classList.toggle('tracklist', tracks);
            fetchAllAhead(r.items, true);
            $('#resultInfo').replaceChildren(item.random ? r.info || '' : `${plural(r.items.length, listUnit(item))} in the ${groupWord(item)}`);
        } catch (e) {
            if (req !== state.reqId) return;
            $('#grid').replaceChildren();
            $('#resultInfo').replaceChildren('');
            showEmpty(item.random ? "Couldn't pick random items" : `Couldn't open the ${groupWord(item)}`, e.message);
        } finally {
            if (req === state.reqId && listView) { state.loading = false; listView.loading = false; paintListBar(); paintManualOrganization(); }
        }
    }

    // The rows of an opened group (section headings, disc dividers, track rows; editing controls when
    // `editable`). Current / Group rail use it through openListView, Inline with editable: false.
    function listNodes(item, r, { editable }) {
        // A franchise lists its seasons under sub-group headings (Episodes / OVA & Movies / Clips).
        const nodes = [];
        let section = null;
        const tracks = !item.random && item.kind === 'audio' && listUnit(item) === 'track' && state.settings.albumTracks !== 'grid';
        const soundGrid = item.random ? !!r.items.length && r.items.every(i => i.kind === 'audio') : tracks;
        const secCount = name => r.items.filter(i => i.section === name).length;
        const inFranchise = item.playlist.folder === 'franchise';
        const memberId = it => it.group?.stable ? it.group.id : it.key;
        const move = (items, current, step, action, sectionId) => {
            const order = items.map(memberId), at = order.indexOf(current), next = at + step;
            if (at < 0 || next < 0 || next >= order.length) return;
            [order[at], order[next]] = [order[next], order[at]];
            saveSectionEdit({ action, sectionId, order });
        };
        const sectionHead = (sec, name) => {
            const siblings = r.sections || [], index = siblings.findIndex(s => s.id === sec?.id);
            const head = h('h3', { class: 'grid-head section-head' }, h('span', { text: `${name} · ${secCount(name)}` }));
            if (sec && editable) {
                const shift = step => {
                    const order = siblings.map(s => s.id), next = index + step;
                    if (next < 0 || next >= order.length) return;
                    [order[index], order[next]] = [order[next], order[index]];
                    saveSectionEdit({ action: 'reorderSections', order });
                };
                head.append(h('button', { class: 'section-handle', type: 'button', draggable: 'true', title: 'Drag section', 'aria-label': `Drag ${name}`, ondragstart: e => { e.stopPropagation(); e.dataTransfer.setData('text/plain', `section:${sec.id}`); } }, '⋮⋮'),
                    h('button', { class: 'section-control', type: 'button', 'aria-label': `Move ${name} up`, disabled: index === 0, onclick: () => shift(-1) }, '↑'),
                    h('button', { class: 'section-control', type: 'button', 'aria-label': `Move ${name} down`, disabled: index === siblings.length - 1, onclick: () => shift(1) }, '↓'),
                    h('button', { class: 'section-control', type: 'button', 'aria-label': `Rename ${name}`, onclick: () => openSectionDialog('rename', sec) }, 'Rename'),
                    h('button', { class: 'section-control', type: 'button', 'aria-label': `Remove ${name}`, onclick: () => openSectionDialog('remove', sec) }, 'Remove'));
                head.ondragover = e => { if (e.dataTransfer.types.includes('text/plain')) e.preventDefault(); };
                head.ondrop = e => {
                    e.preventDefault(); const source = e.dataTransfer.getData('text/plain').replace(/^section:/, '');
                    if (!siblings.some(s => s.id === source) || source === sec.id) return;
                    const order = siblings.map(s => s.id); order.splice(order.indexOf(source), 1); order.splice(order.indexOf(sec.id), 0, source);
                    saveSectionEdit({ action: 'reorderSections', order });
                };
            }
            return head;
        };
        if (editable) nodes.push(h('div', { class: 'grid-head section-toolbar', 'aria-label': 'Manage sections' }, h('span', { text: 'Manage sections' }), h('button', { class: 'btn', type: 'button', onclick: () => openSectionDialog('create') }, 'New section')));
        const rows = editable && r.sections?.length ? [
            ...r.sections.flatMap(sec => [{ heading: sec }, ...r.items.filter(it => it.sectionId === sec.id).map(it => ({ it }))]),
            ...(r.items.some(it => !it.sectionId) ? [{ heading: { id: null, label: inFranchise ? 'Albums' : 'Unsectioned' } }, ...r.items.filter(it => !it.sectionId).map(it => ({ it }))] : []),
        ] : r.items.map(it => ({ it }));
        rows.forEach(({ it, heading }) => {
            if (heading) { nodes.push(sectionHead(heading.id ? heading : null, heading.label)); return; }
            const n = r.items.indexOf(it);
            if (inFranchise) it.franchiseName = item.title;
            const label = it.section || (editable && r.sections?.length ? (inFranchise ? 'Albums' : 'Unsectioned') : '');
            if ((!editable || !r.sections?.length) && label && label !== section && (inFranchise || item.playlist.folder === 'series' || editable)) nodes.push(sectionHead(r.sections?.find(s => s.id === it.sectionId), label));
            section = label;
            if (item.playlist.folder === 'album' && it.divider) nodes.push(h('div', { class: 'grid-divider', role: 'separator', 'aria-label': it.divider, text: it.divider, title: 'Right-click to rename or remove', oncontextmenu: e => { e.preventDefault(); showMenu(e, ...dividerButtons(it)); } }));
            const card = cardFor(it, tracks ? { row: n + 1 } : {});
            if (editable) {
                const peers = r.items.filter(i => (i.sectionId || null) === (it.sectionId || null));
                const controls = h('div', { class: 'section-card-controls' },
                    h('button', { class: 'section-handle', type: 'button', draggable: 'true', title: 'Drag to reorder', 'aria-label': `Drag ${it.title}`, ondragstart: e => { e.stopPropagation(); e.dataTransfer.setData('text/plain', `member:${memberId(it)}`); } }, '⋮⋮'),
                    h('button', { class: 'section-control', type: 'button', 'aria-label': `Move ${it.title} up`, disabled: peers[0] === it, onclick: e => { e.stopPropagation(); move(peers, memberId(it), -1, 'reorderMembers', it.sectionId); } }, '↑'),
                    h('button', { class: 'section-control', type: 'button', 'aria-label': `Move ${it.title} down`, disabled: peers.at(-1) === it, onclick: e => { e.stopPropagation(); move(peers, memberId(it), 1, 'reorderMembers', it.sectionId); } }, '↓'),
                    h('button', { class: 'section-control', type: 'button', 'aria-label': `Move ${it.title} to section`, onclick: e => { e.stopPropagation(); openSectionDialog('assign', null, [it]); } }, 'Section…'));
                controls.ondragover = e => { if (e.dataTransfer.types.includes('text/plain')) e.preventDefault(); };
                controls.ondrop = e => {
                    e.preventDefault(); e.stopPropagation(); const source = e.dataTransfer.getData('text/plain').replace(/^member:/, '');
                    if (!peers.some(i => memberId(i) === source) || source === memberId(it)) return;
                    const order = peers.map(memberId); order.splice(order.indexOf(source), 1); order.splice(order.indexOf(memberId(it)), 0, source);
                    saveSectionEdit({ action: 'reorderMembers', sectionId: it.sectionId, order });
                };
                card.append(controls);
            }
            nodes.push(card);
        });
        return { nodes, tracks, soundGrid };
    }

    // ---------- Library view: Current / Group rail / Inline (chunk 80) ----------
    // Presentation only. Rail and Inline reuse the result cards, openListView and listNodes; Organize
    // mode and random picks always show Current (see core/libraryview.js).
    const LV = StockLibraryView;
    const inlineOpen = new Set();   // groups expanded inline this session (cleared by a new search)
    const inlineCache = new Map();  // group key -> its openPlaylist result, until the next search
    let inlineApplied = false;      // whether the root results currently carry inline expansions
    const chosenView = () => LV.normalize(state.settings.libraryView);
    const viewRoot = () => listStack[0] || listView;
    const shownView = () => {
        const eff = LV.effective(chosenView(), { site: state.site, organizeMode, random: !!viewRoot()?.item?.random });
        return eff === 'inline' && listView ? 'current' : eff;
    };
    const inlineActive = () => shownView() === 'inline';
    const blockOf = key => $('#grid').querySelector(`.inline-group[data-of="${CSS.escape(key)}"]`);
    const libraryRoot = () => viewRoot() ? viewRoot().saved.items : state.items;

    function paintLibView() {
        const shown = shownView(), lib = state.site === 'folders';
        document.body.dataset.libView = shown;
        $('#libViewNote').hidden = !(lib && organizeMode && chosenView() !== 'current');
        if (!listView && (shown === 'inline') !== inlineApplied) applyInline(shown === 'inline');
        const railRoot = shown === 'rail' && !listView;
        $('#grid').classList.toggle('rail-root', railRoot);
        $('#grid').classList.toggle('rail-only', railRoot && !state.loading && !state.items.some(i => !i.playlist));
        paintRail(shown === 'rail');
    }

    function paintRail(on) {
        const rail = $('#libRail');
        rail.hidden = !on;
        if (!on) { rail.replaceChildren(); return; }
        const focused = rail.contains(document.activeElement) ? document.activeElement.dataset.key : null;
        const openKey = viewRoot()?.item.key || '';
        const more = viewRoot() ? viewRoot().saved.hasMore : state.hasMore;
        const row = (key, thumb, title, sub, current, onclick) => h('button', {
            class: 'rail-row', type: 'button', 'data-key': key, 'aria-current': current ? 'true' : null, title, onclick,
        }, thumb ? h('img', { class: 'rail-thumb', src: thumb, alt: '', draggable: 'false' }) : h('span', { class: 'rail-thumb' }),
        h('span', { class: 'rail-text' }, h('span', { class: 'rail-title', text: title }), h('span', { class: 'rail-sub', text: sub })));
        const rows = LV.railRows(libraryRoot()).map(r => r.ungrouped
            ? row('', '', 'Ungrouped files', plural(r.count, 'file'), !openKey, railShowRoot)
            : row(r.key, r.localThumb ? fileUrl(r.localThumb) : r.thumb, cardTitle(r), countText(r) || groupName(r), r.key === openKey, () => railOpen(r.key)));
        if (!rows.length) rows.push(h('div', { class: 'rail-empty', text: state.loading ? 'Loading…' : 'No groups here.' }));
        if (more) rows.push(h('button', { class: 'btn ghost rail-more', type: 'button', onclick: railMore }, 'Load more groups'));
        rail.replaceChildren(...rows);
        if (focused != null) rail.querySelector(`.rail-row[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    function railShowRoot() { while (listView) leavePlaylistView(true); }
    function railOpen(key) { railShowRoot(); return openPlaylistView(key); }
    function railMore() { railShowRoot(); state.page += 1; runSearch(false); }
    $('#libRail').addEventListener('keydown', e => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        const rows = [...$('#libRail').querySelectorAll('button')], at = rows.indexOf(document.activeElement);
        const next = rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) { e.preventDefault(); next.focus(); }
    });

    // Switching (in Settings, already saved) keeps the query, filters, size and picks; an open group stays open (Inline: expanded).
    function applyLibView(before) {
        const view = chosenView();
        if (view === before) return;
        const root = viewRoot(), keep = root && !root.item.random ? root.item.key : null;
        const held = document.activeElement?.closest?.('#grid > .inline-group')?.dataset.of || null;
        if (before === 'inline') inlineOpen.clear();
        const toInline = view === 'inline' && keep && LV.effective(view, { site: state.site, organizeMode }) === 'inline';
        if (toInline) { inlineOpen.add(keep); railShowRoot(); } // the key first: returning to the root expands it
        paintLibView();
        if (before === 'inline' && held && state.site === 'folders' && !organizeMode) openPlaylistView(held);
        else if (toInline) document.querySelector(`#grid > .card[data-key="${CSS.escape(keep)}"]`)?.scrollIntoView({ block: 'start' });
        else if (!keep) $('#scroller').scrollTop = 0;
    }

    // Inline: a group's members go into state.items right after it (so hover, the player, picking,
    // Add to timeline and the card menu work unchanged) and its rows into a block after its card.
    function applyInline(on) {
        inlineApplied = on;
        if (!on) {
            for (const b of $('#grid').querySelectorAll(':scope > .inline-group')) b.remove();
            state.items = state.items.filter(i => !i.inlineOf);
            for (const t of $('#grid').querySelectorAll('.inline-toggle')) paintToggle(t, false);
            return;
        }
        for (const key of inlineOpen) {
            const card = $('#grid').querySelector(`:scope > .card[data-key="${CSS.escape(key)}"]`);
            if (card && !blockOf(key)) expandInline(key, card);
        }
    }
    function paintToggle(t, open) {
        if (!t) return;
        t.setAttribute('aria-expanded', String(open));
        t.textContent = open ? '▾ Collapse' : '▸ Expand';
    }
    function toggleInline(key, card) {
        if (blockOf(key)) return collapseInline(key);
        let depth = 0;
        for (let el = card.parentElement; el; el = el.parentElement) if (el.classList.contains('inline-group')) depth++;
        return depth >= 2 ? openPlaylistView(key) : expandInline(key, card);
    }
    async function expandInline(key, card) {
        const item = itemByKey(key);
        if (!item || !item.playlist) return;
        inlineOpen.add(key);
        paintToggle(card.querySelector('.inline-toggle'), true);
        const grid = h('div', { class: 'grid inline-grid' }, ...Array.from({ length: Math.min(6, item.playlist.count || 6) }, () => h('div', { class: 'skeleton' })));
        const block = h('div', { class: 'inline-group', 'data-of': key, role: 'group', 'aria-label': cardTitle(item) },
            h('div', { class: 'inline-head' },
                h('span', { class: 'inline-title', text: cardTitle(item), title: item.title }),
                h('span', { class: 'inline-count', text: countText(item) || groupName(item) }),
                h('button', { class: 'btn', type: 'button', title: 'Open with its sections and editing (Shift+Enter on the card)', onclick: () => openPlaylistView(key) }, `Open ${openWord(item)}`),
                h('button', { class: 'btn ghost', type: 'button', onclick: () => collapseInline(key) }, 'Collapse')),
            grid);
        card.after(block);
        const req = state.reqId;
        try {
            let r = inlineCache.get(key);
            if (!r) { r = await api.openPlaylist(key, { category: item.category }); inlineCache.set(key, r); }
            if (req !== state.reqId || !block.isConnected) return;
            state.items = LV.insertMembers(state.items, key, r.items);
            const members = state.items.filter(i => i.inlineOf === key);
            const { nodes, tracks, soundGrid } = listNodes(item, { ...r, items: members }, { editable: false });
            grid.replaceChildren(...(members.length ? nodes : [h('div', { class: 'inline-note', text: `This ${groupWord(item)} is empty.` })]));
            grid.classList.toggle('audio', soundGrid);
            grid.classList.toggle('tracklist', tracks);
            fetchAllAhead(members);
            for (const m of members) {
                const c = inlineOpen.has(m.key) && grid.querySelector(`:scope > .card[data-key="${CSS.escape(m.key)}"]`);
                if (c) expandInline(m.key, c);
            }
        } catch (e) {
            if (req !== state.reqId || !block.isConnected) return;
            grid.replaceChildren(h('div', { class: 'inline-note err' }, `Couldn't open the ${groupWord(item)}: ${e.message} `,
                h('button', { class: 'btn', type: 'button', onclick: () => { collapseInline(key); expandInline(key, card); } }, 'Retry')));
        }
    }
    function collapseInline(key) {
        inlineOpen.delete(key);
        const block = blockOf(key);
        if (block) { for (const b of block.querySelectorAll('.inline-group')) inlineOpen.delete(b.dataset.of); block.remove(); }
        state.items = LV.removeMembers(state.items, key);
        const card = $('#grid').querySelector(`.card[data-key="${CSS.escape(key)}"]`);
        paintToggle(card?.querySelector('.inline-toggle'), false);
    }

    // Back to the results the playlist was opened from (restore: false = a new search replaces them).
    function leavePlaylistView(restore = false) {
        if (organizeMode) clearOrganizationSelection();
        if (!listView) return;
        const { saved, item } = listView;
        listView = restore ? listStack.pop() || null : null;
        if (!restore) listStack = [];
        $('#listBar').hidden = true;
        if (!restore) return;
        ++state.reqId;
        stopHover();
        Object.assign(state, {
            items: saved.items, keys: saved.keys, hasMore: saved.hasMore, page: saved.page, exhausted: saved.exhausted,
            dupeCount: saved.dupeCount, hiddenCount: saved.hiddenCount, loading: false,
        });
        $('#grid').replaceChildren(...saved.nodes);
        $('#grid').classList.toggle('audio', saved.audio);
        $('#grid').classList.remove('tracklist');
        $('#resultInfo').replaceChildren(...saved.info);
        $('#moreBtn').hidden = !saved.more;
        $('#empty').hidden = !saved.empty;
        $('#scroller').scrollTop = saved.scroll;
        fetchAllAhead(state.items, true);
        // Videos downloaded inside the playlist may be in these results too.
        refreshAllFlags();
        paintListBar(); paintManualOrganization();
        if (saved.organizationDirty) {
            const refresh = listView?.item?.group?.stable ? reopenAlbum() : runSearch(true);
            refresh.then(() => { $('#scroller').scrollTop = saved.scroll; });
        }
        document.querySelector(`.card[data-key="${CSS.escape(item.key)}"]`)?.focus({ preventScroll: true });
    }

    function paintListBar() {
        const bar = $('#listBar');
        paintLibView();
        if (!listView) { bar.hidden = true; return; }
        const { item } = listView;
        if (item.random) {
            bar.replaceChildren(
                h('button', { class: 'btn', title: 'Back to the results (Esc)', onclick: () => leavePlaylistView(true) }, icon('back'), 'Back'),
                h('div', { class: 'list-head' }, h('div', { class: 'list-title', text: item.title }), h('div', { class: 'list-sub', text: item.random.where })),
                h('button', { class: 'btn', disabled: listView.loading, title: 'Pick a new set', onclick: () => shuffleAgain() }, 'Shuffle again'),
                h('button', { class: 'btn', disabled: listView.loading || !state.items.length || !!basket.run, title: 'Pick everything shown here', onclick: pickAllShown }, icon('check'), 'Pick all'));
            bar.hidden = false;
            return;
        }
        const busy = state.busy.has(item.key);
        const f = state.busy.get(item.key);
        const what = listUnit(item);
        const folder = isFolderGroup(item);
        const pickable = what !== 'season';
        const cover = item.localThumb ? fileUrl(item.localThumb) : item.thumb;
        const sub = [item.show, countText(item) || groupName(item), folderSeriesBar(item) ? '' : item.author, pickable ? '' : 'click a season to see its episodes'].filter(Boolean).join(' · ');
        bar.replaceChildren(...[
            h('button', { class: 'btn', title: 'Back to the results (Esc)', onclick: () => leavePlaylistView(true) }, icon('back'), 'Back'),
            cover ? h('img', { class: `list-cover${item.group && ['album', 'pack'].includes(item.group.type) ? ' square' : ''}${item.group && item.group.id ? ' changeable' : ''}`, src: cover, alt: '', draggable: 'false', title: item.group && item.group.id ? 'Click (or right-click the card) to change the cover' : '', onclick: e => { if (item.group && item.group.id) coverMenu(e, item); } }) : null,
            h('div', { class: 'list-head' }, h('div', { class: 'list-title', text: item.show ? cardTitle(item) : listView.title }), h('div', { class: 'list-sub', text: sub })),
            folder ? h('button', { class: 'btn', onclick: () => openGroupActions(item) }, 'Edit group') : null,
            pickable ? h('button', { class: 'btn', disabled: listView.loading || !state.items.length || !!basket.run, title: `Pick every ${what} shown here`, onclick: pickAllShown }, icon('check'), 'Pick all') : null,
            folder ? null : busy
                ? h('button', { class: 'btn', title: 'Stop downloading the playlist (finished videos stay)', onclick: () => cancelDownload(item.key) }, icon('close'), f != null ? `Stop · ${Math.round(f * 100)}%` : 'Stop')
                : h('button', { class: 'btn primary', title: 'Every video into a folder named after the playlist (ones you have are skipped)', onclick: () => downloadAll(item.key) }, icon('down'), 'Download all')].filter(Boolean));
        bar.hidden = false;
    }

    const folderSeriesBar = item => item.playlist && item.playlist.folder === 'series';

    function pickAllShown() {
        if (basket.run) return;
        if (organizeMode) {
            let sel = basket.sel;
            const shown = state.items.filter(organizationEligible);
            for (const item of shown) {
                if (item.group) groupSel.add(item.key);
                else if (!sel.keys.includes(item.key)) sel = Sel.click(sel, item.key, { ctrl: true }, shown.map(i => i.key));
            }
            setBasket(sel); paintManualOrganization(); return;
        }
        const shown = state.items.map(i => i.key);
        let sel = basket.sel;
        for (const k of shown) if (!sel.keys.includes(k)) sel = Sel.click(sel, k, { ctrl: true }, shown);
        setBasket(sel);
    }

    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !listView || e.defaultPrevented) return;
        if (!$('#cardMenu').hidden || !$('#player').hidden || document.querySelector('dialog[open]') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
        leavePlaylistView(true);
    });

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

    // A card's tags (AI ones dashed): the first two, then "+N" (opens Edit tags); a click on a tag shows everything with it.
    const CARD_TAGS = 2;
    function tagRow(item) {
        if (state.site === 'library' || state.site === 'folders' || item.source === 'folders') return null;
        const list = item.aiTags || [];
        const genres = (item.albumInfo && item.albumInfo.genres) || [];   // album cards: genres from the album cache
        if (!list.length && genres.length) {
            return h('div', { class: 'tags-wrap' }, h('div', { class: 'tags' }, ...genres.map(g => h('span', { class: 'tag', text: g, title: 'Genre (from Last.fm / MusicBrainz)' }))));
        }
        if (!list.length) return null;
        const chips = list.slice(0, CARD_TAGS).map(t => h('button', {
            class: `tag${t.franchise ? ' franchise' : t.ai ? ' ai' : ''}`, type: 'button', 'data-act': 'tag', 'data-tag': t.name, text: t.name,
            title: t.franchise ? `Franchise: show everything of “${t.name}”` : `${t.ai ? 'AI tag' : 'Your tag'}: show everything tagged “${t.name}” (right-click the card to edit)`,
        }));
        if (list.length > CARD_TAGS) chips.push(h('button', {
            class: 'tag more', type: 'button', 'data-act': 'tags-edit', text: `+${list.length - CARD_TAGS}`,
            title: list.slice(CARD_TAGS).map(t => t.name).join(', '),
        }));
        return h('div', { class: 'tags-wrap' }, h('div', { class: 'tags' }, ...chips));
    }

    // New tags for a key (AI tagging finished it, or edited by hand): the card shows them right away.
    function setTags(key, list) {
        const item = itemByKey(key);
        if (!item) return;
        item.aiTags = list || [];
        const card = document.querySelector(`.card[data-key="${CSS.escape(key)}"]`);
        if (!card) return;
        const row = tagRow(item);
        const old = card.querySelector('.tags-wrap');
        if (old) old.replaceWith(row || ''); else if (row) card.querySelector('.info').after(row);
    }

    // ---------- tag editor (right-click → Edit tags…) ----------
    let tagsFor = null;
    function openTags(item) {
        tagsFor = item;
        $('#tagsTitle').textContent = `Tags of “${item.title}”`;
        paintTagEditor();
        $('#tagsInput').value = '';
        $('#tagsDlg').showModal();
        $('#tagsInput').focus();
    }
    function paintTagEditor() {
        const list = tagsFor.aiTags || [];
        $('#tagsList').replaceChildren(...(list.length ? list.map(t => h('span', { class: `tag${t.franchise ? ' franchise' : t.ai ? ' ai' : ''}`, title: t.franchise ? 'Franchise tag: change it from the card\'s menu' : t.ai ? 'Made by the AI' : 'Added by you' }, t.name,
            t.franchise ? null : h('button', { type: 'button', title: `Remove “${t.name}”`, 'aria-label': `Remove ${t.name}`, text: '×', onclick: () => editTags(api.tagRemove(tagsFor.key, t.name)) })))
            : [h('span', { class: 'none', text: state.settings.aiTagging ? 'No tags yet: the AI tags it when it gets to it, or add your own.' : 'No tags yet. Add your own, or switch on AI tags under Settings → AI.' })]));
    }
    async function editTags(promise) {
        try {
            const list = await promise;
            setTags(tagsFor.key, list);
            tagsFor.aiTags = list;
            paintTagEditor();
        } catch (e) { toast(e.message, 'err'); }
    }
    function addTypedTag() {
        const v = $('#tagsInput').value.trim();
        if (!v) return;
        $('#tagsInput').value = '';
        editTags(api.tagAdd(tagsFor.key, v));
    }
    $('#tagsAdd').addEventListener('click', addTypedTag);
    $('#tagsInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addTypedTag(); } });
    $('#tagsRetag').addEventListener('click', async () => {
        await editTags(api.aiRetag(tagsFor.key));
        AiTagger.poke();
        toast(state.settings.aiTagging ? 'It gets new AI tags in a moment (your own edits stay).' : 'Switch on AI tags under Settings → AI → Tagging to tag it.');
    });

    function findSimilar(item) {
        const q = Similar.similarQuery(item);
        if (!q) { toast('Nothing to compare this with.'); return; }
        if (!$('#player').hidden) closePlayer();
        $('#q').value = q;
        state.query = q;
        runSearch(true);
    }

    async function openCardMenu(e, item) {
        const canUndo = (item.source === 'folders' || item.downloaded) && (await api.groupEditChoices().catch(() => ({ canUndo: false }))).canUndo;
        const music = item.category === 'music';
        const opt = (cat, label) => h('button', { role: 'menuitemradio', 'aria-checked': String((cat === 'music') === music), onclick: () => { closeCardMenu(); setCategory(item, cat); } }, label);
        const sound = item.kind === 'audio' ? [h('div', { class: 'menu-head', text: 'This is…' }), opt('sfx', 'A sound effect'), opt('music', 'Music'), h('div', { class: 'menu-sep' })] : [];
        const tagItem = h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openTags(item); } }, 'Edit tags…');
        const similar = item.playlist ? null : h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); findSimilar(item); } }, 'Find similar');
        const site = item.key ? [h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); api.showInFolder(item.key).catch(e => toast(e.message, 'err')); } }, 'Open in Explorer'), h('div', { class: 'menu-sep' })] : [];
        const grouping = (item.source === 'folders' || item.downloaded) && !item.playlist ? [
            h('div', { class: 'menu-head', text: 'Grouping' }),
            ...[['create', 'Create group…'], ['move', 'Move to group…'], ['remove', 'Remove from group']].map(([action, label]) => h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openGroupEditor([item], action); } }, label)),
            canUndo ? h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); undoGroupEdit(); } }, 'Undo last group edit') : null,
            h('div', { class: 'menu-sep' })] : [];
        const mine = item.source === 'folders' && item.kind === 'video' && !item.playlist ? [
            h('div', { class: 'menu-head', text: 'Group' }),
            ...[['episode', 'An episode'], ['ova', 'An OVA / movie'], ['clip', 'A clip']].map(([k, label]) => h('button', { role: 'menuitem', title: 'Keep it in its franchise, in this sub-group.', onclick: async () => { closeCardMenu(); try { await api.setVideoKind([item.key], k); toast(`Now ${label.toLowerCase()}.`, 'ok'); runSearch(true); } catch (err) { toast(err.message, 'err'); } } }, `Make this ${label.toLowerCase()}`)),
            h('div', { class: 'menu-sep' })] : [];
        const song = item.source === 'folders' && item.kind === 'audio' && !item.playlist ? [
            h('div', { class: 'menu-head', text: 'Franchise' }),
            h('button', { role: 'menuitem', title: 'Link this song to a franchise (a game or anime): it gets the franchise tag.', onclick: () => { closeCardMenu(); openMoveDialog(item, 'franchise'); } }, 'Add to franchise…'),
            h('div', { class: 'menu-sep' })] : [];
        const inAlbum = !!(listView && listView.item.playlist && listView.item.playlist.folder === 'album' && item.source === 'folders' && item.kind === 'audio' && !item.playlist);
        const divider = inAlbum ? [h('div', { class: 'menu-head', text: 'Divider' }), ...dividerButtons(item), h('div', { class: 'menu-sep' })] : [];
        showMenu(e, ...sound, tagItem, similar, h('div', { class: 'menu-sep' }), ...grouping, ...mine, ...song, ...divider, ...site, ...collectionMenuItems(item));
    }

    // Disc / part divider lines inside an opened album (panel only: never a bin or folder in Resolve).
    function dividerButtons(it) {
        if (!it.divider) return [h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openMoveDialog(it, 'divider'); } }, 'Start a divider here…')];
        return [
            h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openMoveDialog(it, 'divider'); } }, 'Rename divider…'),
            h('button', { role: 'menuitem', onclick: async () => { closeCardMenu(); try { await api.setDivider(it.key, ''); await reopenAlbum(); } catch (err) { toast(err.message, 'err'); } } }, 'Remove divider'),
        ];
    }
    // Right-click on a franchise section heading: rename (onto an existing name it merges) or remove (albums stay, unsectioned).
    const sectionButtons = (franchiseItem, name) => [
        h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openMoveDialog({ key: franchiseItem.key, title: name, sectionFrom: name }, 'renameSection'); } }, 'Rename section…'),
        h('button', { role: 'menuitem', onclick: async () => { closeCardMenu(); try { await api.removeSection(franchiseItem.key, name); await reopenAlbum(); } catch (err) { toast(err.message, 'err'); } } }, 'Remove section'),
    ];
    const nextDiscLabel = it => `Disc ${state.items.slice(0, Math.max(0, state.items.indexOf(it))).filter(x => x.divider).length + (state.items[0] && state.items[0].divider ? 1 : 2)}`;
    // Open the same album again (after a divider edit) and keep the scroll position.
    async function reopenAlbum() {
        const top = $('#scroller').scrollTop, it = listView.item;
        await openListView(it, () => api.openPlaylist(it.key, { category: it.category }));
        $('#scroller').scrollTop = top;
    }

    // Videos that may have sound (not GIFs, playlists or stickers): "Add to timeline" can place the picture, the sound, or both.
    function hasSound(item) { return item.kind === 'video' && !item.gif && !item.playlist; }
    // Clips that "Convert on add" can make a Resolve-friendly copy of (same as the backend: not stickers / pictures).
    function canConvert(item) { return (item.kind === 'video' || item.kind === 'audio') && !item.gif && !item.playlist; }
    const CONVERT_CHOICES = {
        video: [['dnxhr', 'DNxHR HQ (.mov)'], ['prores', 'ProRes 422 (.mov)'], ['mp4', 'MP4 H.264']],
        audio: [['wav', 'WAV 48 kHz']],
    };

    // "Convert to…": format and its settings, then an explicit "Convert and add". preset: the format to start on.
    // baseOpts: the player's other choices (a part), or {} on cards; null = they don't make sense (the player says why).
    function openConvertDialog(item, baseOpts, preset) {
        if (!item || !canConvert(item) || baseOpts() === null) return;
        const O = StockConvertOpts, dlg = $('#convertDlg'), body = $('#convertBody');
        const sound = hasSound(item);
        const mode0 = sound ? (baseOpts() || {}).mode : null;
        const chosen = { mode: ['av', 'video', 'audio'].includes(mode0) ? mode0 : 'av', format: preset, values: {} };
        const kindNow = () => (item.kind === 'audio' || chosen.mode === 'audio' ? 'audio' : 'video');
        const select = (choices, value, onchange) => {
            const s = h('select', {}, ...choices.map(([v, label]) => h('option', { value: String(v) }, label)));
            s.value = String(value);
            s.addEventListener('change', () => onchange(s.value));
            return s;
        };
        const paint = () => {
            const formats = O.formatsFor(kindNow());
            if (!formats.some(f => f[0] === chosen.format)) chosen.format = formats[0][0];
            const rows = [];
            if (sound) rows.push(h('label', {}, 'Add', select([['av', 'Video and audio'], ['video', 'Only video'], ['audio', 'Only audio']], chosen.mode, v => { chosen.mode = v; paint(); })));
            rows.push(h('label', {}, 'Format', select(formats.map(f => [f[0], f[1]]), chosen.format, v => { chosen.format = v; paint(); })));
            for (const k of O.fieldsFor(chosen.format)) {
                const f = O.FIELDS[k];
                const cur = chosen.values[k] === undefined ? f.def : chosen.values[k];
                rows.push(h('label', {}, f.label, select(f.choices, cur, v => { chosen.values[k] = f.choices.find(c => String(c[0]) === v)[0]; })));
            }
            const ext = chosen.format === 'mp4' ? '.mp4' : chosen.format === 'wav' ? '.wav' : '.mov';
            rows.push(h('p', { class: 'convert-note', text: `A converted copy (${ext}) is saved in your library's Converted folder and added to the timeline. The original file is not changed.` }));
            body.replaceChildren(...rows);
        };
        paint();
        $('#convertGo').disabled = false;
        $('#convertCancel').onclick = () => dlg.close();
        $('#convertForm').onsubmit = e => {
            e.preventDefault();
            const base = baseOpts();
            if (base === null) return;
            const settings = {};
            for (const k of O.fieldsFor(chosen.format)) settings[k] = chosen.values[k] === undefined ? O.FIELDS[k].def : chosen.values[k];
            $('#convertGo').disabled = true;
            dlg.close();
            doAction('add', item.key, { ...base, ...(sound ? { mode: chosen.mode } : {}), convert: chosen.format, convertOptions: settings });
        };
        dlg.showModal();
    }

    // Right-click on "Add to timeline". baseOpts: the player's other choices (a part), or {} on cards;
    // returns null when they don't make sense (the player says why).
    function openAddMenu(e, item, baseOpts) {
        const add = (extra, label) => h('button', { role: 'menuitem', onclick: () => {
            closeCardMenu();
            const opts = baseOpts();
            if (opts !== null) doAction('add', item.key, { ...opts, ...extra });
        } }, label);
        const modes = hasSound(item)
            ? [add({ mode: 'av' }, 'Video and audio'), add({ mode: 'video' }, 'Only video'), add({ mode: 'audio' }, 'Only audio'), h('div', { class: 'menu-sep' })]
            : [];
        const convert = canConvert(item)
            ? [h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openConvertDialog(item, baseOpts); } }, 'Convert to…'),
                h('div', { class: 'menu-sep' })]
            : [];
        showMenu(e, h('div', { class: 'menu-head', text: 'Add to timeline' }), ...modes, ...convert, ...collectionMenuItems(item));
    }

    // "Change cover" on an album / series card (or a click on its cover in the opened view).
    async function coverMenu(e, item) {
        if (!item || !item.group) return;
        e.stopPropagation();
        const canUndo = (await api.groupEditChoices().catch(() => ({ canUndo: false }))).canUndo;
        const go = (how, arg) => async () => {
            closeCardMenu();
            try {
                const path = await api.setCover(item.key, how, arg);
                if (path === undefined) return; // the dialog was cancelled
                item.localThumb = path || null;
                const card = document.querySelector(`.card[data-key="${CSS.escape(item.key)}"]`);
                const img = card && card.querySelector('img.thumb');
                if (img && path) img.src = `${fileUrl(path)}?${Date.now()}`;
                else if (!path) { const p = await api.localThumb(item.key).catch(() => null); if (p) { item.localThumb = p; if (img) img.src = `${fileUrl(p)}?${Date.now()}`; } }
                if (listView && listView.item.key === item.key) paintListBar();
                toast(how === 'clear' ? 'Back to the automatic cover.' : 'Cover changed.', 'ok');
            } catch (err) { toast(err.message, 'err'); }
        };
        const edit = (it, goFn, how, arg) => { closeCardMenu(); openCoverEditor(it, goFn, how, arg); };
        showMenu(e, h('div', { class: 'menu-head', text: 'Cover' }),
            h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openCoverChoices(item, go); } }, 'Find covers online…'),
            h('button', { role: 'menuitem', onclick: () => edit(item, go, 'pick') }, 'Choose a picture from a file…'),
            h('button', { role: 'menuitem', onclick: () => edit(item, go, 'paste') }, 'Paste a picture from the clipboard'),
            h('button', { role: 'menuitem', onclick: go('clear') }, 'Use the automatic cover'),
            h('div', { class: 'menu-sep' }),
            ['series', 'season'].includes(item.group.type)
                ? h('button', { role: 'menuitem', onclick: async () => { closeCardMenu(); try { await api.lookupAgain(item.key); toast('Asking TVmaze again. Open the show again to see it.', 'ok'); } catch (err) { toast(err.message, 'err'); } } }, 'Look this show up again')
                : null,
            h('div', { class: 'menu-sep' }),
            h('div', { class: 'menu-head', text: 'Edit this group' }),
            h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openGroupEditor([item], 'rename'); } }, 'Rename group…'),
            h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openGroupEditor([item], 'merge'); } }, 'Merge into…'),
            !['franchise', 'series'].includes(item.group.type) ? h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openGroupEditor([item], 'create'); } }, 'Create parent group…') : null,
            !['franchise', 'series'].includes(item.group.type) ? h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openGroupEditor([item], 'move'); } }, 'Move to group…') : null,
            !['franchise', 'series'].includes(item.group.type) ? h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openGroupEditor([item], 'remove'); } }, 'Remove from parent group') : null,
            item.group.type === 'album' && item.franchiseName ? h('button', { role: 'menuitem', title: 'File this album under a section of its franchise. Only a heading in this panel.', onclick: () => { closeCardMenu(); item.group.stable ? openSectionDialog('assign', null, [item]) : openMoveDialog(item, 'section'); } }, 'Move to section…') : null,
            item.group.franchise && ['series', 'season', 'franchise'].includes(item.group.type) ? h('button', { role: 'menuitem', title: 'The short tag this franchise puts on its songs, albums and videos.', onclick: () => { closeCardMenu(); openMoveDialog(item, 'tag'); } }, 'Franchise tag…') : null,
            h('button', { role: 'menuitem', title: 'Takes this card apart: its videos, tracks or sounds become single files again. Nothing on disk changes.', onclick: async () => { closeCardMenu(); try { await api.ungroup(item.key); toast('Ungrouped.', 'ok'); leavePlaylistView(); runSearch(true); } catch (err) { toast(err.message, 'err'); } } }, 'Ungroup'),
            canUndo ? h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); undoGroupEdit(); } }, 'Undo last group edit') : null,
            h('button', { role: 'menuitem', title: 'Review this group in its exact media division. No file moves.', onclick: () => { closeCardMenu(); organizeFolders({ scope: orgDivision(item), target: orgTarget(item) }); } }, 'Review organization…'));
    }

    // Welcome flow: shown once on a fresh install (librarySetup 'pending'), replayable from Settings → General → Help and Ctrl+K.
    // Replay never touches librarySetup; only what the user edits inside a step is saved.
    let welcomeOpener = null;
    let welcomeSaving = false;
    let welcomeAt = 0;
    let welcomeChoice = 'folders'; // the Organize step's pick: ai | folders | later
    let welcomeReplay = false;
    let welcomeTools = {};
    async function saveLibrarySetup(value) {
        const next = await api.saveSettings({ librarySetup: value });
        state.settings = next;
    }
    function paintWelcomeFolders() {
        const folders = state.settings.localFolders || [];
        $('#welcomeFolders').replaceChildren(...folders.map(folder => h('div', { class: 'row' }, h('div', { class: 'ico', text: '▣' }), h('div', { class: 't' }, h('b', { text: folder })))));
    }
    function showWelcomeStep(i) {
        stopWelcomeDemo();
        welcomeAt = i;
        const last = Welcome.STEPS.length - 1, step = Welcome.STEPS[i];
        Welcome.STEPS.forEach((st, k) => { $('#welcomeStep-' + st.id).className = k === i ? 'wstep on' : 'wstep'; });
        [...$('#welcomeDots').children].forEach((d, k) => { d.className = k === step.dot ? 'on' : k < step.dot ? 'done' : ''; });
        $('#welcomeBack').hidden = i === 0;
        $('#welcomeSkip').hidden = i === last;
        $('#welcomeNext').textContent = i === 0 ? 'Get started' : i === last ? (welcomeReplay ? 'Close' : 'Start searching') : 'Continue';
        $('#welcomeDlg .wcard').scrollTop = 0;
        if (step.id === 'welcome') paintWelcomeChips();
        if (step.id === 'sites') paintWelcomeSites();
        if (step.id === 'folders') paintWelcomeFolders();
        if (step.id === 'searching') runWelcomeDemo(0);
        if (step.id === 'organize') paintWelcomeChoice();
        if (step.id === 'ai') paintWelcomeAi();
        $('#welcomeNext').disabled = false;
        if (step.id === 'first') enterWelcomeFirst();
        if (step.id === 'covers') paintWelcomeLastfm();
        if (step.id === 'tagging') { paintWelcomeTagging(); (welcomeTagDemo ||= Welcome.tagDemo($('#welcomeTagScene'))).run(); }
    }
    function openWelcome(replay) {
        welcomeReplay = !!replay;
        Object.assign(welcomeFirst, { phase: 'idle', plan: null, overview: null, rows: [], picked: null, token: welcomeFirst.token + 1 });
        welcomeOpener = document.activeElement;
        $('#welcomeReplayTag').hidden = !welcomeReplay;
        api.toolStatus().then(t => { welcomeTools = t || {}; if (welcomeAt === 0) paintWelcomeChips(); if (Welcome.STEPS[welcomeAt].id === 'sites') paintWelcomeSites(); }).catch(() => {});
        showWelcomeStep(0);
        $('#welcomeDlg').showModal();
        $('#welcomeNext').focus();
    }
    async function offerWelcome() {
        if (state.settings.librarySetup !== 'pending' || welcomeSaving) return;
        welcomeSaving = true;
        try {
            await saveLibrarySetup('offered');
            openWelcome(false);
        } catch (err) { toast('Could not save library setup: ' + err.message, 'err'); }
        finally { welcomeSaving = false; }
    }
    // value: 'skipped' or 'completed'. A failed save still closes the flow; the state stays 'offered' so it is not shown again.
    async function endWelcome(value) {
        if (welcomeSaving) return;
        welcomeSaving = true;
        try { if (!welcomeReplay) await saveLibrarySetup(value); }
        catch (err) { toast('Could not save library setup: ' + err.message, 'err'); }
        finally { welcomeSaving = false; $('#welcomeDlg').close(); if (aiPending) { aiPending = aiSwapped = false; AiTagger.settingsChanged(); } }
    }
    $('#welcomeAddFolder').addEventListener('click', addFolder);
    $('#welcomeAddFolder').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); addFolder(); } });
    $('#welcomeSkip').addEventListener('click', () => endWelcome('skipped'));
    $('#welcomeBack').addEventListener('click', () => { cancelWelcomeFirst(); showWelcomeStep(Welcome.prevStep(welcomeAt, welcomeChoice)); });
    $('#welcomeNext').addEventListener('click', () => {
        if (welcomeAt === Welcome.STEPS.length - 1) return endWelcome('completed');
        if (Welcome.STEPS[welcomeAt].id === 'first') {
            const f = welcomeFirst;
            if (f.phase === 'idle' && welcomeMode() === 'ai') return startWelcomeFirst();
            if (f.phase === 'review') return acceptWelcomeFirst();
        }
        showWelcomeStep(Welcome.nextStep(welcomeAt, welcomeChoice));
    });
    $('#welcomeDlg').addEventListener('cancel', e => { e.preventDefault(); return endWelcome('skipped'); });
    $('#welcomeDlg').addEventListener('close', () => { stopWelcomeDemo(); welcomeOpener?.focus(); });
    // ---------- welcome flow: your first organization ----------
    // phase: idle | running | review | done. AI mode runs the real preview/apply; folder mode shows the groups the scan already made.
    const welcomeFirst = { phase: 'idle', plan: null, overview: null, tab: null, picked: null, token: 0, rows: [] };
    const welcomeMode = () => welcomeChoice === 'ai' ? 'ai' : 'folders';
    function paintWelcomeFirstButton() {
        const f = welcomeFirst, n = f.rows.filter(r => r.check.checked).length;
        const b = Welcome.firstButton(f.phase, welcomeMode(), n);
        const failed = f.phase === 'review' && f.plan?.outcomes?.failed;
        $('#welcomeNext').textContent = b.label;
        $('#welcomeNext').disabled = b.disabled || !!failed;
    }
    function paintWelcomeFirst() {
        const f = welcomeFirst, ai = welcomeMode() === 'ai';
        $('#welcomeFirstText').textContent = f.phase === 'done'
            ? (ai ? 'Organized. Fix anything by hand below; Undo takes it all back.' : 'Your folders became these groups. Fix anything by hand below.')
            : f.phase === 'review' ? 'Nothing changes until you press Accept. Untick anything you do not want.' + (f.fixedNote ? ' ' + f.fixedNote + '.' : '')
            : f.phase === 'running' ? 'The AI is looking at file names and folders. Media files are not uploaded or moved.'
            : 'Stock Browser will propose Series, Albums and Packs from your file and folder names, and you review the result before anything changes.';
        const sp = state.settings.aiSpend || {}, month = new Date().toISOString().slice(0, 7);
        const used = sp.month === month ? (sp.input || 0) + (sp.output || 0) : 0, budget = Math.max(0, Number(state.settings.aiBudgetK) || 0) * 1000;
        $('#welcomeSpend').hidden = !(ai && f.phase === 'idle');
        $('#welcomeSpend').textContent = `This month: about ${Math.round(used / 1000).toLocaleString('en-US')} thousand tokens used` + (budget ? ` of your ${Math.round(budget / 1000).toLocaleString('en-US')} thousand limit.` : ' (no monthly limit set).');
        $('#welcomeRun').hidden = f.phase !== 'running';
        $('#welcomeProposals').hidden = f.phase !== 'review';
        $('#welcomeMini').hidden = f.phase !== 'done';
        paintWelcomeFirstButton();
    }
    async function enterWelcomeFirst() {
        const f = welcomeFirst;
        welcomeFirstFail('');
        if (f.phase === 'running') return paintWelcomeFirst();
        if (welcomeReplay || welcomeMode() === 'folders') { f.phase = 'done'; paintWelcomeFirst(); return loadWelcomeMini(); }
        if (f.phase === 'done') loadWelcomeMini();
        paintWelcomeFirst();
    }
    function welcomeFirstFail(message) { const e = $('#welcomeFirstErr'); e.textContent = message; e.hidden = !message; }
    async function startWelcomeFirst(useFixes = false) {
        const f = welcomeFirst, token = ++f.token;
        f.phase = 'running'; welcomeFirstFail(''); paintWelcomeFirst();
        $('#welcomeRunLabel').textContent = 'Reviewing organization…'; $('#welcomeRunBar').style.width = '0';
        const percent = orgPercent();
        orgProgress = p => { if (token !== f.token) return; $('#welcomeRunLabel').textContent = p?.label || 'Reviewing organization…'; $('#welcomeRunBar').style.width = percent(p) + '%'; };
        try {
            const rules = orgRulesGet();
            const plan = await api.organizePreview({ mode: 'organize', scope: 'all', notes: orgNotesGet(), ...(useFixes ? { useFixes: true } : {}), ...(rules.instructions ? { rules: { instructions: rules.instructions } } : {}) });
            if (token !== f.token) return;
            f.plan = plan; f.phase = 'review';
            f.rows = (plan.proposals || []).map(p => ({ proposal: p, check: h('input', { type: 'checkbox', checked: !p.status || p.status === 'changed', disabled: !!p.status && p.status !== 'changed', 'aria-label': 'Accept ' + p.name }) }));
            for (const r of f.rows) r.check.addEventListener('change', paintWelcomeFirstButton);
            $('#welcomeProposals').replaceChildren(...(f.rows.length ? f.rows.map(({ proposal: p, check }) => h('label', {}, check, h('b', { text: p.name || 'Group' }), h('small', { text: orgReadable(p.after) }))) : [h('p', { class: 'set-note', text: 'Nothing to change: your files are already grouped as well as the AI can tell.' })]));
            if (plan.fixed) f.fixedNote = 'Applied your fixes to ' + plan.fixed + ' more files';
            if (plan.outcomes?.failed) welcomeFirstFail('A generation step failed, so this review cannot be accepted. Press Back and try again.');
        } catch (err) {
            if (token !== f.token) return;
            f.phase = 'idle';
            if (!/cancel/i.test(err.message)) welcomeFirstFail('Could not organize: ' + err.message);
        }
        paintWelcomeFirst();
    }
    async function acceptWelcomeFirst() {
        const f = welcomeFirst, picks = f.rows.filter(r => r.check.checked).map(r => ({ id: r.proposal.id }));
        if (!picks.length || welcomeSaving) return;
        welcomeSaving = true; $('#welcomeNext').disabled = true;
        try {
            await api.organizeApply({ id: f.plan.id, picks });
            if (!welcomeReplay) { try { await saveLibrarySetup('completed'); } catch (err) { toast('Organization saved, but setup could not be marked complete: ' + err.message, 'err'); } }
            f.phase = 'done'; paintWelcomeFirst();
            await loadWelcomeMini();
            refreshOrganizationActions();
            if (state.site === 'folders') runSearch(true);
        } catch (err) { welcomeFirstFail('Nothing saved: ' + err.message); paintWelcomeFirst(); }
        finally { welcomeSaving = false; paintWelcomeFirstButton(); }
    }
    function cancelWelcomeFirst() { if (welcomeFirst.phase !== 'running') return; welcomeFirst.token++; welcomeFirst.phase = 'idle'; api.organizeCancel().catch(() => {}); paintWelcomeFirst(); }
    async function loadWelcomeMini(status) {
        const f = welcomeFirst;
        try { f.overview = await api.organizationOverview(); welcomeFirstFail(''); }
        catch (err) { f.overview = null; welcomeFirstFail(err.message); }
        f.picked = null;
        paintWelcomeMini(status);
    }
    async function welcomeEdit(call, status) {
        try { await call(); welcomeFirst.edited = true; await loadWelcomeMini(status); refreshOrganizationActions(); if (state.site === 'folders') runSearch(true); }
        catch (err) { await loadWelcomeMini('Not saved: ' + err.message); }
    }
    function paintWelcomeMini(status = '') {
        const f = welcomeFirst, o = f.overview;
        const tabs = o ? Welcome.miniTabs(o) : [];
        if (!tabs.some(t => t.id === f.tab)) f.tab = tabs[0]?.id || null;
        $('#welcomeMiniStatus').textContent = status || (o ? `${o.organized} files in groups${o.ungrouped ? ` · ${o.ungrouped} not grouped` : ''}` : '');
        $('#welcomeUndo').disabled = !o?.canUndo;
        $('#welcomeReorg').hidden = !(welcomeMode() === 'ai' && f.edited && f.phase === 'done');
        $('#welcomeMiniTabs').replaceChildren(...tabs.map(t => h('button', { type: 'button', role: 'tab', 'aria-selected': String(t.id === f.tab), text: t.label, onclick: () => { f.tab = t.id; f.picked = null; paintWelcomeMini(); } })));
        if (!o || !tabs.length) { $('#welcomeMiniGroups').replaceChildren(h('p', { class: 'set-note', text: o ? 'No groups yet. Add a folder with media in an earlier step.' : '' })); return; }
        const move = (fileKey, group) => welcomeEdit(() => api.editGroups({ action: 'move', keys: [fileKey], targetId: group.id, expectedRevision: o.revision }), 'Moved to ' + group.name + '.');
        const cards = o.divisions[f.tab].map(g => {
            const edit = h('button', { type: 'button', class: 'btn small ghost', text: 'Edit', 'aria-label': 'Rename ' + g.name });
            const head = h('header', {}, h('b', { text: g.name }), edit);
            edit.onclick = e => {
                e.stopPropagation();
                const input = h('input', { type: 'text', value: g.name, maxlength: '120', 'aria-label': 'Group name' });
                let done = false;
                const finish = save => { if (done) return; done = true; const v = input.value.trim(); if (save && v && v !== g.name) welcomeEdit(() => api.editGroups({ action: 'rename', keys: [g.key], label: v, expectedRevision: o.revision }), 'Renamed.'); else paintWelcomeMini(); };
                input.addEventListener('keydown', ev => { if (ev.key === 'Enter') finish(true); else if (ev.key === 'Escape') { ev.stopPropagation(); finish(false); } });
                input.addEventListener('blur', () => finish(true));
                head.replaceChildren(input); input.focus(); input.select();
            };
            const chips = g.files.map(file => h('button', { type: 'button', class: 'wchip' + (f.picked === file.key ? ' picked' : ''), draggable: 'true', title: file.name, text: file.name,
                onclick: e => { e.stopPropagation(); f.picked = f.picked === file.key ? null : file.key; paintWelcomeMini(f.picked ? 'Now click the group to move it to.' : ''); },
                ondragstart: e => { f.picked = file.key; e.dataTransfer.setData('text/plain', file.key); e.dataTransfer.effectAllowed = 'move'; } }));
            const card = h('div', { class: 'wgroup' + (f.picked ? ' target' : ''), tabindex: '0', role: 'group', 'aria-label': g.name },
                head, g.folder ? h('div', { class: 'wpath', title: g.folder, text: g.folder }) : null,
                h('div', { class: 'wchips' }, ...chips, g.more ? h('small', { class: 'set-note', text: `+${g.more} more` }) : null));
            const owns = key => g.files.some(x => x.key === key);
            const drop = () => { if (f.picked && !owns(f.picked)) move(f.picked, g); };
            card.addEventListener('click', drop);
            card.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === card) drop(); });
            card.addEventListener('dragover', e => { e.preventDefault(); card.classList.add('drop'); });
            card.addEventListener('dragleave', () => card.classList.remove('drop'));
            card.addEventListener('drop', e => { e.preventDefault(); card.classList.remove('drop'); const key = e.dataTransfer.getData('text/plain') || f.picked; if (key && !owns(key)) move(key, g); });
            return card;
        });
        $('#welcomeMiniGroups').replaceChildren(...cards);
    }
    $('#welcomeReorg').addEventListener('click', () => { welcomeFirst.fixedNote = ''; startWelcomeFirst(true); });
    $('#welcomeUndo').addEventListener('click', () => { const rev = welcomeFirst.overview?.revision; if (rev != null) welcomeEdit(() => api.undoOrganization(rev), 'Undone.'); });
    $('#welcomeReplay').addEventListener('click', () => { $('#settings').close(); openWelcome(true); });

    // A run owns one exact scope. The host keeps the candidate until explicit acceptance.
    let orgBusy = false;
    let orgMutation = false;
    let orgProgress = () => {};
    // Bar share: group suggestions fill 0-70%, the global review 70-100%; callers without a phase keep the plain ratio. Never goes backwards.
    const orgPercent = () => { let last = 0; return p => {
        const ratio = Math.min(1, (p?.step || 0) / Math.max(1, p?.steps || 1));
        const pct = p?.phase === 1 ? 70 * ratio : p?.phase === 2 ? 70 + 30 * ratio : 100 * ratio;
        return last = Math.max(last, Math.round(pct));
    }; };
    let orgSession = 0;
    let orgOpener = null;
    async function refreshOrganizationActions() {
        const choices = await api.groupEditChoices().catch(() => null);
        $('#organizationUndo').disabled = !choices?.canUndo;
        libraryOverview = await api.organizationOverview().catch(() => null);
        paintLibraryLine();
    }
    let libraryOverview = null;
    function paintLibraryLine() {
        const o = libraryOverview, show = state.site === 'folders' && !!o?.organized;
        $('#libraryLine').hidden = !show;
        if (show) $('#libraryLine').textContent = ` · ${o.organized.toLocaleString('en-US')} files organized · ${o.ungrouped.toLocaleString('en-US')} need review`;
    }
    const browsingOrganizationScope = () => state.kind === 'audio' ? 'sfx' : state.kind === 'all' ? '' : state.kind;
    $('#organizationReview').addEventListener('click', () => organizeFolders({ scope: browsingOrganizationScope() }));
    $('#organizationReset').addEventListener('click', () => organizeFolders({ mode: 'remove', scope: browsingOrganizationScope() }));
    $('#organizationUndo').addEventListener('click', undoGroupEdit);
    const orgNotesGet = () => { try { return localStorage.getItem('orgNotes') || ''; } catch { return ''; } };
    const orgNotesSet = v => { try { localStorage.setItem('orgNotes', v); } catch { /* not saved */ } };
    const orgRulesGet = () => { try { return JSON.parse(localStorage.getItem('orgRules') || '{}') || {}; } catch { return {}; } };
    const orgRulesSet = v => { try { localStorage.setItem('orgRules', JSON.stringify(v)); } catch { /* not saved */ } };
    const orgDivision = item => item.division || (item.kind === 'audio' ? item.category === 'music' ? 'music' : 'sfx' : item.kind);
    const orgScopeLabel = { video: 'Video', music: 'Music', sfx: 'Sound', image: 'Image', texture: 'Texture', gif: 'GIF', all: 'whole library' };
    const orgReadable = value => {
        if (value == null) return 'None';
        if (typeof value === 'string' || typeof value === 'number') return String(value);
        if (Array.isArray(value)) return value.map(orgReadable).join(' · ') || 'None';
        if (value.display) return value.display;
        return Object.entries(value).map(([key, part]) => key + ': ' + orgReadable(part)).join(' · ') || 'None';
    };
    const orgOutcomes = outcomes => ['changed', 'unchanged', 'uncertain', 'skipped', 'failed']
        .map(key => h('span', { class: 'org-outcome', text: key + ': ' + (outcomes?.[key] || 0) }));
    const orgSide = (title, lines, raw, empty) => h('div', {}, h('strong', { text: title }),
        lines ? (lines.length ? h('ul', { class: 'org-lines' }, ...lines.map(line => h('li', { text: line }))) : h('span', { text: empty })) : h('span', { text: orgReadable(raw) }));
    const orgSkipped = (n, why) => {
        if (!n) return null;
        const parts = [[why?.protected, 'would change your own edits'], [why?.invalid, 'were invalid AI answers'], [why?.unreadable, 'AI answers were unreadable'], [why?.dropped, 'clashed with other changes']]
            .filter(([count]) => count).map(([count, text]) => count + ' ' + text);
        return h('p', { class: 'org-note', text: 'Skipped ' + n + (parts.length ? ': ' + parts.join(', ') + '.' : '.') });
    };
    const orgCoverage = coverage => {
        if (!coverage || (!coverage.divisions && !coverage.calls)) return null;
        const parts = [];
        if (coverage.reviewed || coverage.windows) parts.push(coverage.reviewed + ' groups in ' + coverage.windows + ' window' + (coverage.windows === 1 ? '' : 's'));
        if (coverage.calls) parts.push(coverage.calls + ' extra call' + (coverage.calls === 1 ? '' : 's'));
        if (coverage.skippedRelations) parts.push(coverage.skippedRelations + ' relation' + (coverage.skippedRelations === 1 ? '' : 's') + ' skipped');
        if (coverage.unreviewed) parts.push(coverage.unreviewed + ' unreviewed');
        if (coverage.estimated?.input) parts.push('~' + Math.max(1, Math.round(coverage.estimated.input / 1024)) + ' KiB review');
        const tail = coverage.incomplete ? ' (incomplete — first-pass proposals are still shown)' : ' (cross-batch)';
        return h('p', { class: 'org-note', text: 'Review: ' + (parts.length ? parts.join(', ') + tail : tail) });
    };
    const orgTarget = item => item.group?.stable ? { groupId: item.group.id } : { assetKeys: [item.key] };

    async function organizeFolders(options = {}) {
        if (typeof options === 'boolean') options = {};
        const dlg = $('#orgDlg'), body = $('#orgBody'), accept = $('#orgAccept'), reject = $('#orgReject');
        if (orgBusy) { if (!dlg.open) dlg.showModal(); return; }
        if (!dlg.open) orgOpener = document.activeElement;
        const session = ++orgSession;
        accept.hidden = reject.hidden = true;
        $('#orgCancel').textContent = 'Cancel';
        const fixed = options.target && options.scope;
        const scope = h('select', { 'aria-label': 'Exact organization scope' },
            h('option', { value: '', text: 'Choose exact scope…' }),
            ...Object.entries(orgScopeLabel).map(([value, label]) => h('option', { value, text: label === 'whole library' ? 'Whole library' : label })));
        scope.value = options.scope ?? $('#folderScope').value ?? '';
        scope.disabled = !!fixed;
        if (options.mode === 'remove') return renderOrganizationReset(options, scope, session);
        const mode = h('select', { 'aria-label': 'Organization action' },
            h('option', { value: 'organize', text: 'Review and organize' }),
            h('option', { value: 'rebuild', text: 'Rebuild AI organization' }),
            h('option', { value: 'enrich', text: 'Review album details and covers' }),
            h('option', { value: 'remove', text: 'Reset organization' }));
        mode.value = options.mode || 'organize';
        const notes = h('textarea', { rows: '3', spellcheck: 'true', placeholder: 'Optional instructions for the AI' });
        notes.value = orgNotesGet();
        const ruleArea = h('textarea', { rows: '5', spellcheck: 'true', 'aria-label': 'Default AI instructions' });
        const ruleDetails = h('details', { class: 'org-instr' }, h('summary', { text: 'AI instructions' }), ruleArea);
        const ruleInfo = h('p', { class: 'org-note', text: 'Loading instructions…' });
        const info = await api.organizeInfo(scope.value || 'all').catch(() => null);
        if (session !== orgSession) return;
        const defaults = info?.rules || {};
        const mine = orgRulesGet();
        ruleArea.value = mine.instructions || Object.values(defaults).filter(Boolean).join('\n\n');
        const sentText = info?.sent || 'AI receives file names, folder names and group labels. Media files are not uploaded or moved.';
        const useFixes = h('input', { type: 'checkbox', checked: true });
        const fixesLabel = h('label', { class: 'org-note' }, useFixes, ` Use my recent fixes (${info?.fixes || 0})`);
        const notesLabel = h('label', { class: 'org-note' }, 'Your instructions', notes);
        const refresh = () => {
            const enrich = mode.value === 'enrich';
            accept.disabled = !scope.value || (enrich && !['music', 'all'].includes(scope.value));
            notesLabel.hidden = ruleDetails.hidden = enrich;
            fixesLabel.hidden = !(info?.fixes > 0) || mode.value !== 'organize';
            ruleInfo.textContent = enrich
                ? [info?.enrich?.sent, info?.enrich?.allowance, scope.value === 'all' ? 'The whole-library scope evaluates only Music albums.' : scope.value && scope.value !== 'music' ? 'Choose Music or Whole library for album details.' : ''].filter(Boolean).join(' ')
                : sentText;
            $('#orgTitle').textContent = mode.value === 'remove' ? 'Reset organization' : mode.value === 'rebuild' ? 'Rebuild organization' : enrich ? 'Review album details and covers' : 'Review organization';
        };
        mode.addEventListener('change', () => mode.value === 'remove'
            ? organizeFolders({ ...options, mode: 'remove', scope: scope.value }) : refresh());
        scope.addEventListener('change', refresh);
        body.replaceChildren(
            h('p', { class: 'org-note', text: fixed ? 'This review is limited to the selected ' + (options.target.groupId ? 'group and its descendants.' : 'items.') : 'Choose one exact media division or explicitly select the whole library.' }),
            h('div', { class: 'org-pickers' }, h('label', {}, 'Scope', scope), h('label', {}, 'Action', mode)),
            h('p', { class: 'org-note', text: 'Review changes before saving. Accepting changes replaces the previous undo.' }),
            h('div', { class: 'org-reply' }, h('button', { type: 'button', class: 'help', 'aria-label': 'Help: Organization review', 'data-tip': 'AI can suggest placements for ungrouped items. Only accepted placements release their protection; rejected and uncertain items stay ungrouped.', text: '?' }),
            h('button', { type: 'button', class: 'help dev-note', 'aria-label': 'Developer note: Organization snapshots', 'data-tip': 'Review captures exact scope, targets, revision and inventory. Acceptance validates that snapshot before committing any changes.', text: '?' })),
            ruleInfo,
            fixesLabel, notesLabel, ruleDetails);
        if (!dlg.open) dlg.showModal();
        refresh();
        accept.textContent = 'Preview';
        accept.hidden = false;
        accept.focus();
        accept.onclick = async () => {
            if (!scope.value) { scope.focus(); return; }
            const selectedScope = scope.value, selectedMode = mode.value;
            if (selectedMode === 'enrich') {
                await orgStep('Reading album tags…', () => api.organizePreview({ mode: 'enrich', scope: selectedScope }),
                    plan => renderOrgPlan(plan, 'enrich', { scope: selectedScope }));
                return;
            }
            orgNotesSet(notes.value);
            orgRulesSet({ ...mine, instructions: ruleArea.value });
            await orgStep('Reviewing organization…',
                () => api.organizePreview({ mode: selectedMode, scope: selectedScope, ...(fixed ? { target: options.target } : {}),
                    notes: notes.value, ...(selectedMode === 'organize' && info?.fixes > 0 && useFixes.checked ? { useFixes: true } : {}),
                    rules: { instructions: ruleArea.value } }),
                plan => renderOrgPlan(plan, selectedMode, { scope: selectedScope, target: options.target, setup: options.setup, notes: notes.value, rules: { instructions: ruleArea.value } }));
        };
    }
    api.onOrganizeProgress(p => orgProgress(p));
    api.onAutoFiled(({ count, label }) => toast(`Filed ${count} new file${count === 1 ? '' : 's'} into ${label}`, 'ok', { label: 'Undo', run: undoGroupEdit }));

    async function renderOrganizationReset(options, scope, session) {
        const dlg = $('#orgDlg'), body = $('#orgBody'), accept = $('#orgAccept'), reject = $('#orgReject');
        const target = options.target ? { ...options.target, ...(options.target.assetKeys ? { assetKeys: [...options.target.assetKeys] } : {}) } : null;
        const include = h('input', { type: 'checkbox' });
        const status = h('p', { class: 'org-note', role: 'status' });
        const error = h('p', { class: 'org-note', role: 'alert' });
        const retry = h('button', { type: 'button', class: 'btn small', text: 'Retry', hidden: true });
        const helpText = 'Scans and restarts keep reset items ungrouped. You can explicitly review with AI later; nothing runs automatically.';
        let prepared = null;
        const current = () => session === orgSession && dlg.open;
        const controls = busy => {
            scope.disabled = busy || !!target;
            include.disabled = busy;
            retry.disabled = busy;
            accept.disabled = busy || !prepared;
        };
        const prepare = async () => {
            if (orgBusy || !current()) return;
            prepared = null;
            error.textContent = '';
            retry.hidden = true;
            controls(true);
            if (!scope.value) { status.textContent = 'Choose an exact scope to reset.'; controls(false); return; }
            const confirmed = { scope: scope.value, target, includeProtected: include.checked };
            orgBusy = true;
            status.textContent = 'Checking organization…';
            try {
                const plan = await api.organizePreview({ mode: 'remove', ...confirmed });
                if (!current()) return;
                if (plan.outcomes?.failed) throw new Error('Organization could not be checked. Retry before resetting.');
                const removal = plan.proposals?.find(p => p.id === 'remove-scope' && p.status === 'changed');
                if (removal && !plan.outcomes?.failed) prepared = { ...confirmed, id: plan.id, evidence: [...(removal.evidence || [])] };
                status.textContent = prepared
                    ? 'Reset ' + orgScopeLabel[confirmed.scope] + (target ? ' · selected target' : '') + '? ' + (confirmed.includeProtected
                        ? 'Manual and preserved legacy organization will also be cleared.' : 'Manual and preserved legacy organization stays protected.')
                    : 'Nothing to reset in this scope with these options.';
            } catch (err) {
                if (!current()) return;
                status.textContent = '';
                error.textContent = 'Could not prepare reset: ' + err.message;
                retry.hidden = false;
            } finally {
                if (current()) { orgBusy = false; controls(false); }
            }
        };
        scope.addEventListener('change', prepare);
        include.addEventListener('change', prepare);
        retry.addEventListener('click', prepare);
        $('#orgTitle').textContent = 'Reset organization';
        body.replaceChildren(
            h('p', { class: 'org-note', text: target ? 'Reset only the selected group and its descendants, or selected items.' : 'Choose one exact media division or explicitly select the whole library.' }),
            h('div', { class: 'org-pickers' }, h('label', {}, 'Scope', scope)),
            h('label', { class: 'check org-protected' }, include, ' Include manual and preserved legacy decisions'),
            h('p', { class: 'org-note', text: 'Clears grouping, sections, ordering and organization labels in the selected scope. Media files, downloads, history, queue, tags, collections, project references, media types and covers stay intact.' }),
            h('p', { class: 'org-note', text: 'Reset replaces the previous undo. You can undo this reset until another organization edit is accepted.' }),
            h('div', { class: 'org-reply' }, h('button', { type: 'button', class: 'help', 'data-tip': helpText, 'aria-label': 'Help: Reset organization', text: '?' }),
            h('button', { type: 'button', class: 'help dev-note', 'aria-label': 'Developer note: Prepared reset', 'data-tip': 'Reset prepares a transaction without AI. Acceptance checks the captured revision and inventory; a stale snapshot requires a new confirmation. Selected-target follow-up uses captured asset evidence after groups are removed.', text: '?' })),
            status, error, retry);
        accept.textContent = 'Reset organization';
        accept.hidden = false;
        reject.hidden = true;
        accept.onclick = async () => {
            if (orgBusy || orgMutation || !prepared || !current()) return;
            const confirmed = prepared;
            prepared = null;
            orgBusy = orgMutation = true;
            controls(true);
            $('#orgCancel').disabled = $('#orgDlg header button').disabled = true;
            try {
                const result = await api.organizeApply({ id: confirmed.id, picks: [{ id: 'remove-scope' }] });
                if (!current()) return;
                accept.hidden = reject.hidden = true;
                $('#orgCancel').textContent = 'Done';
                const review = h('button', { type: 'button', class: 'btn primary', text: 'Review with AI…',
                    disabled: !!target && !confirmed.evidence.length,
                    onclick: () => organizeFolders({ scope: confirmed.scope, ...(target ? { target: { assetKeys: confirmed.evidence } } : {}) }) });
                body.replaceChildren(
                    h('p', { class: 'org-note', role: 'status', text: 'Organization reset for ' + orgScopeLabel[confirmed.scope] + '. Media and download records are unchanged.' }),
                    h('p', { class: 'org-note', text: 'Review with AI when ready. Nothing runs automatically. Accepting new placements replaces Undo reset.' }),
                    h('div', { class: 'org-reply' }, review, h('button', { type: 'button', class: 'btn', text: 'Undo reset', onclick: async () => { $('#orgDlg').close(); await undoGroupEdit(); } })));
                review.focus();
                toast(result?.changes + ' organization changes saved.', 'ok');
                refreshOrganizationActions();
                if (state.site === 'folders') runSearch(true);
            } catch (err) {
                if (!current()) return;
                orgBusy = orgMutation = false;
                $('#orgCancel').disabled = $('#orgDlg header button').disabled = false;
                await prepare();
                if (current()) error.textContent = 'Nothing saved: ' + err.message + '. Check the refreshed scope and confirm again.';
            } finally {
                if (current()) {
                    orgBusy = orgMutation = false;
                    $('#orgCancel').disabled = $('#orgDlg header button').disabled = false;
                    controls(false);
                }
            }
        };
        if (!dlg.open) dlg.showModal();
        (target ? include : scope).focus();
        await prepare();
    }

    async function orgStep(labelText, call, show) {
        const dlg = $('#orgDlg'), body = $('#orgBody'), accept = $('#orgAccept'), reject = $('#orgReject');
        const session = orgSession;
        orgBusy = true;
        accept.hidden = reject.hidden = true;
        $('#orgCancel').textContent = 'Cancel';
        const bar = h('i'), label = h('p', { class: 'org-note', text: labelText });
        body.replaceChildren(label, h('div', { class: 'org-progress' }, bar));
        const percent = orgPercent();
        orgProgress = p => { label.textContent = p?.label || labelText; bar.style.width = percent(p) + '%'; };
        try {
            const result = await call();
            if (session === orgSession) orgBusy = false;
            if (session === orgSession && dlg.open) show(result);
        } catch (err) {
            if (session === orgSession && dlg.open) {
                body.replaceChildren(h('p', { class: 'org-note', text: 'Preview failed: ' + err.message }));
                $('#orgCancel').textContent = 'Close';
            }
            if (!/cancel/i.test(err.message)) toast(err.message, 'err');
        } finally { if (session === orgSession) orgBusy = false; }
    }

    function renderOrgPlan(plan, mode, options) {
        const body = $('#orgBody'), accept = $('#orgAccept'), reject = $('#orgReject');
        const proposals = plan.proposals || [];
        const failures = plan.outcomes?.failed || 0;
        const summary = h('div', { class: 'org-outcomes', role: 'status', 'aria-label': 'Review outcomes' }, ...orgOutcomes(plan.outcomes), ...(plan.fixed > 0 ? [h('span', { text: 'Applied your fixes to ' + plan.fixed + ' more files' })] : []));
        const rows = [];
        const list = h('div', { class: 'org-groups' });
        const update = () => {
            const n = rows.filter(r => r.check.checked).length;
            accept.textContent = 'Accept selected (' + n + ')';
            accept.disabled = !n || !!failures || orgBusy;
        };
        for (const proposal of proposals) {
            const check = h('input', { type: 'checkbox', checked: !proposal.status || proposal.status === 'changed', disabled: proposal.status && proposal.status !== 'changed',
                'aria-label': 'Accept ' + proposal.name });
            const name = h('input', { type: 'text', value: proposal.name || '', spellcheck: 'false', 'aria-label': 'Proposed name' });
            if (!proposal.create?.some(group => group.kind === 'group')) name.readOnly = true;
            const details = h('details', { class: 'org-tree' }, h('summary', { text: 'Affected files, groups and evidence' }));
            for (const section of proposal.tree || [{ label: 'Affected IDs', items: proposal.affected || proposal.evidence || [] }]) details.append(h('div', { class: 'org-sec' },
                h('strong', { text: section.label || 'Affected' }),
                h('ul', {}, ...(section.items || []).map(item => h('li', { text: orgReadable(item) })),
                    section.more ? h('li', { text: '+' + section.more + ' more' }) : null)));
            // Album-details units may carry a staged cover: the picture and each part can be accepted or rejected on its own.
            const parts = proposal.cover ? [...(proposal.fields?.length ? [{ fields: proposal.fields.map(f => f.field), text: 'Album details' }] : []), { fields: ['cover'], text: 'Cover from ' + proposal.cover.source }]
                .map(part => ({ ...part, box: h('input', { type: 'checkbox', checked: true }) })) : [];
            for (const part of parts) part.box.addEventListener('change', () => { if (!parts.some(x => x.box.checked)) check.checked = false; else check.checked = true; update(); });
            const row = h('div', { class: 'org-prop' },
                h('label', { class: 'check org-row-head' }, check, name),
                proposal.cover?.thumb ? h('img', { class: 'org-cover', src: proposal.cover.thumb, alt: 'Proposed cover from ' + proposal.cover.source, width: '96', height: '96' }) : null,
                parts.length > 1 || proposal.cover ? h('div', { class: 'org-parts' }, ...parts.map(part => h('label', { class: 'check' }, part.box, part.text))) : null,
                h('div', { class: 'org-kind', text: (proposal.status || 'changed') + ' · ' + (proposal.count || proposal.affected?.length || 0) + ' affected' }),
                h('div', { class: 'org-diff' },
                    orgSide('Before', proposal.beforeLines, proposal.before, 'Nothing yet'),
                    orgSide('After', proposal.afterLines, proposal.after, 'No change')),
                proposal.why ? h('p', { class: 'org-why', text: orgReadable(proposal.why) }) : null, details);
            check.addEventListener('change', update);
            rows.push({ proposal, check, name, parts });
            list.append(row);
        }
        const note = h('p', { class: 'org-note', text: failures
            ? 'A generation step failed. This review cannot be accepted. Close and refresh it.'
            : proposals.length ? 'Choose each change to accept or reject. No change is saved until acceptance.'
                : 'No changes proposed for the evaluated scope. Unchanged, uncertain and skipped counts are separate; this does not certify existing grouping.' });
        const ask = h('input', { type: 'text', class: 'org-ask', maxlength: '1000', placeholder: 'Ask for a change to this preview…', 'aria-label': 'Refine preview' });
        const send = h('button', { type: 'button', class: 'btn small', text: 'Refine' });
        const said = h('p', { class: 'org-note', role: 'status' });
        send.onclick = async () => {
            if (!ask.value.trim() || orgBusy) return;
            const names = Object.fromEntries(rows.filter(r => r.name.value.trim() && r.name.value.trim() !== r.proposal.name)
                .map(r => [r.proposal.id, r.name.value.trim()]));
            orgBusy = true; send.disabled = accept.disabled = true;
            try {
                const result = await api.organizeRefine({ id: plan.id, text: ask.value.trim(), names });
                if (!$('#orgDlg').open) return;
                renderOrgPlan({ ...plan, proposals: result.proposals }, mode, options);
                toast(result.applied ? result.applied + ' changes refined.' : 'No changes refined.', result.applied ? 'ok' : '');
            } catch (err) { if (!/cancel/i.test(err.message)) said.textContent = err.message; }
            finally { orgBusy = false; send.disabled = false; update(); }
        };
        ask.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); send.click(); } });
        body.replaceChildren(
            h('p', { class: 'org-note', text: (orgScopeLabel[options.scope] || options.scope) + ' · ' + mode + (options.target ? ' · selected target' : '') }),
            summary, orgSkipped(plan.outcomes?.skipped, plan.outcomes?.skippedWhy) || '', orgCoverage(plan.coverage) || '', note,
            h('p', { class: 'org-note', text: mode === 'enrich' ? 'Accepting album details separately replaces the previous undo, including grouping\'s.' : 'Accepting changes replaces the previous undo.' }), list,
            mode === 'enrich' ? h('p', { class: 'org-note', text: plan.usage ? 'AI calls: ' + plan.usage.calls + (plan.usage.estimated ? ' (usage not reported)' : ' · ' + (plan.usage.input + plan.usage.output) + ' tokens') : 'No AI call was needed.' })
                : h('div', { class: 'org-reply' }, ask, send), said);
        if (plan.suppressed?.length) body.insertBefore(h('details', { class: 'org-tree' },
            h('summary', { text: plan.suppressed.length + ' protected ungrouped items included in this explicit AI review' }),
            h('p', { class: 'org-note', text: 'Only accepted placements clear their ungrouped protection. Rejected, uncertain and failed items stay ungrouped.' }),
            h('ul', {}, ...plan.suppressed.map(item => h('li', { text: item.name })))), summary);
        $('#orgCancel').textContent = 'Close';
        reject.hidden = !proposals.length;
        reject.onclick = () => $('#orgDlg').close();
        accept.hidden = !proposals.length;
        accept.onclick = async () => {
            const picks = rows.filter(r => r.check.checked).map(r => ({ id: r.proposal.id, ...(r.parts.length ? { fields: r.parts.filter(x => x.box.checked).flatMap(x => x.fields) } : {}), ...(r.name.value.trim() && r.name.value.trim() !== r.proposal.name ? { name: r.name.value.trim() } : {}) }));
            if (orgBusy || orgMutation || !picks.length || failures) return;
            orgBusy = orgMutation = true; accept.disabled = reject.disabled = $('#orgCancel').disabled = $('#orgDlg header button').disabled = true;
            try {
                const result = await api.organizeApply({ id: plan.id, picks });
                if (options.setup) {
                    try { await saveLibrarySetup('completed'); }
                    catch (err) { toast('Organization saved, but setup completion could not be saved: ' + err.message + '. Undo remains available.', 'err'); }
                }
                orgBusy = orgMutation = false;
                reject.disabled = $('#orgCancel').disabled = $('#orgDlg header button').disabled = false;
                $('#orgDlg').close();
                toast(result?.changes ? result.changes + ' organization changes saved.' : picks.length + ' organization changes saved.', 'ok');
                refreshOrganizationActions();
                if (state.site === 'folders') runSearch(true);
            } catch (err) {
                orgBusy = orgMutation = false; reject.disabled = $('#orgCancel').disabled = $('#orgDlg header button').disabled = false; update();
                body.prepend(h('p', { class: 'org-note', role: 'alert', text: 'Nothing saved: ' + err.message }));
            }
        };
        update();
        accept.focus();
    }
    $('#orgCancel').addEventListener('click', () => { if (!orgMutation) $('#orgDlg').close(); });
    $('#orgDlg').addEventListener('cancel', e => { if (orgMutation) e.preventDefault(); });
    $('#orgDlg').addEventListener('close', () => {
        ++orgSession;
        orgBusy = false;
        orgMutation = false;
        $('#orgCancel').disabled = false;
        $('#orgDlg header button').disabled = false;
        $('#orgReject').disabled = false;
        api.organizeCancel().catch(() => {});
        orgOpener?.focus();
    });
    $('#folderOrganize').addEventListener('click', () => organizeFolders());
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

    // Metadata and older video-kind actions share a small name dialog. No media file is touched.
    const MOVE_MODES = {
        franchise: { title: i => `Add “${i.title}” to a franchise`, ok: 'Add', hint: 'Type a franchise name, such as the game or anime. Leave it empty to take it out of its franchise.', start: () => '' },
        tag: { title: i => `Franchise tag of “${i.title}”`, ok: 'Save', hint: 'A short tag such as JOJO. Leave empty to use the franchise name.', start: i => (i.group && i.group.tag) || '' },
        divider: { title: i => i.divider ? `Rename the divider “${i.divider}”` : `Divider before “${i.title}”`, ok: 'Save', hint: 'A short label such as Disc 2, Part 2 or Act II. It is only a line in this panel: nothing changes in Resolve or on disk.', start: i => i.divider || nextDiscLabel(i) },
        section: { title: i => `Section of “${i.title}”`, ok: 'Move', hint: 'Pick or type a section name (Show, Games, Movies...). Leave it empty to take the album out of its section. Only a heading in this panel.', start: i => (i.section && i.section !== 'Albums' ? i.section : '') },
        renameSection: { title: i => `Rename the section “${i.title}”`, ok: 'Rename', hint: 'Type the new name. A name that already exists joins the two sections.', start: i => i.title },
    };
    async function openMoveDialog(item, mode) {
        const dlg = $('#moveDlg'), input = $('#moveName'), spec = MOVE_MODES[mode];
        $('#moveTitle').textContent = spec.title(item);
        $('#moveHint').textContent = spec.hint;
        input.value = spec.start(item);
        const list = $('#moveNames');
        list.replaceChildren();
        let names = [];
        if (mode === 'section') names = [...new Set(state.items.map(i => i.section).filter(s => s && s !== 'Albums'))].map(name => ({ name }));
        else if (mode !== 'divider' && mode !== 'renameSection') try {
            const r = await api.groupNames(item.key);
            names = mode === 'tag' ? [] : mode === 'franchise' ? (r.franchises || []) : (r.names || []);
        } catch (err) { toast(err.message, 'err'); return; }
        for (const n of names) list.append(h('option', { value: n.name, label: n.artist ? `${n.name} · ${n.artist}` : n.name }));
        dlg.showModal();
        input.focus();
        input.select();
        $('#moveOk').textContent = spec.ok;
        $('#moveOk').onclick = async () => {
            const name = input.value.trim();
            if (!name && !['franchise', 'tag', 'section'].includes(mode)) return;
            const matches = names.filter(n => n.name.toLowerCase() === name.toLowerCase());
            if (mode === 'franchise' && matches.length > 1) return toast('Pick one unambiguous existing group.', 'err');
            const target = matches[0];
            const destination = target ? target.id : name;
            const revision = item.group?.revision ?? target?.revision;
            try {
                if (mode === 'divider') {
                    await api.setDivider(item.key, name);
                    dlg.close();
                    toast(`Divider: “${name}”.`, 'ok');
                    await reopenAlbum();
                    return;
                }
                if (mode === 'section' || mode === 'renameSection') {
                    if (mode === 'section') await api.setSection(item.key, item.franchiseName, name);
                    else await api.renameSection(item.key, item.sectionFrom, name);
                    dlg.close();
                    toast(name ? `Section: “${name}”.` : 'Taken out of its section.', 'ok');
                    await reopenAlbum();
                    return;
                }
                if (mode === 'franchise') await api.setFranchise(item.key, destination, revision);
                else if (mode === 'tag') await api.setFranchiseTag(item.key, name);
                else throw new Error('Unknown edit action.');
                dlg.close();
                toast(mode === 'tag' ? (name ? `Tag: “${name}”.` : 'Using the franchise name.') : name ? `Done: “${name}”.` : 'Taken out of its franchise.', 'ok');
                leavePlaylistView();
                runSearch(true);
            } catch (err) { toast(err.message, 'err'); }
        };
    }

    function showMenu(e, ...children) {
        const menu = $('#cardMenu');
        // Skip empty entries (a conditional item that doesn't apply) and doubled or edge separators.
        const kept = [];
        for (const c of children.flat()) {
            if (c == null || c === false) continue;
            const sep = c.classList && c.classList.contains('menu-sep');
            if (sep && (!kept.length || kept[kept.length - 1].classList.contains('menu-sep'))) continue;
            kept.push(c);
        }
        while (kept.length && kept[kept.length - 1].classList.contains('menu-sep')) kept.pop();
        menu.replaceChildren(...kept);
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
        if (done) AiTagger.poke(); // new downloads are tagged first
    });

    // Dragging starts only after a clear move (15 px with the button held), so a click with a
    // little wobble is still a click. A clip that isn't on disk yet only starts downloading
    // on a longer drag (40 px or out of the card), then you drag it again when it's ready.
    const DRAG_PX = 15;
    const DOWNLOAD_DRAG_PX = 40;
    let drag = null;
    let dragJustHappened = false;

    function armDrag(e, el, getItem) {
        if (organizeMode) return;
        if (e.button !== 0 || e.target.closest('button, input, select, a, iframe, audio, video[controls], .organization-pick')) return;
        drag = { x: e.clientX, y: e.clientY, el, getItem, asked: false };
    }

    document.addEventListener('pointermove', e => {
        if (!drag) return;
        if (!(e.buttons & 1)) { drag = null; return; }
        const dist = Math.hypot(e.clientX - drag.x, e.clientY - drag.y);
        if (dist < DRAG_PX) return;
        dragJustHappened = true; // moved this far: it's a drag, never a click
        const item = drag.getItem();
        if (!item || item.playlist) { drag = null; return; }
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
                // The same download as the Download button (same options, so the same library folder).
                const opts = playerOpts(item);
                if (opts === null) return;
                toast(item.downloaded ? 'Preparing the file… drag it again in a moment.' : 'Downloading… drag it again once the green check appears.');
                doAction('download', item.key, opts);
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
        // A failed lookup (timeout, pause, dropped) isn't permanent: opening again tries the custom player again.
        state.items[idx].noVideoStream = false;
        state.items[idx].srcRetried = false;
        buildStage();
        paintPlayer();
        // Focus the player itself, not the X: Space would press the focused button and close the clip.
        $('#player .player-card').focus({ preventScroll: true });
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
        const card = key ? document.querySelector(`.card[data-key="${CSS.escape(key)}"]`) : null;
        if (card) {
            // Return focus for keyboard users, without painting a ring after a pointer close.
            card.classList.add('quiet-focus');
            card.addEventListener('blur', () => card.classList.remove('quiet-focus'), { once: true });
            card.focus({ preventScroll: true });
        }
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
        // YouTube videos play in the panel's own player from their small MP4 (like hovering), so in / out
        // can be marked; YouTube's player only when that link can't be had.
        const ytVideo = item.kind === 'video' && item.source === 'youtube' && !item.playlist;
        const embedded = item.kind !== 'image' && item.embed && !local && !item.playerSrc
            && (ytVideo ? item.noVideoStream : item.kind !== 'audio' || item.playlist || item.noStream);
        shuttleRate = 0;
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
            }), ytVideo ? h('div', { class: 'level-note muted small', text: 'Playing on YouTube: the panel’s own player could not get this video just now. Reopen it to try again.' }) : '');
        } else if (ytVideo && item.embed && !local && !item.playerSrc) {
            playerMedia = null;
            stage.replaceChildren(item.thumb ? h('img', { src: item.thumb, alt: item.title }) : '', h('div', { class: 'level-note muted small', text: 'Loading the preview…' }));
            (async () => {
                // One retry: the first ask can lose to a busy queue or a dropped lookup.
                const url = await quickly(videoStream(item, true), 12000) || await quickly(videoStream(item, true), 12000);
                if (url) item.playerSrc = url; else item.noVideoStream = true;
                if (state.items[state.playerIndex] === item && !$('#player').hidden) { buildStage(); }
            })();
        } else if (item.kind === 'video' && !local && !item.playerSrc && !item.previewLarge && !item.preview) {
            // A pasted link (yt-dlp): no preview before downloading, just its picture.
            playerMedia = null;
            stage.replaceChildren(item.thumb ? h('img', { src: item.thumb, alt: item.title }) : '', h('div', { class: 'level-note muted small', text: 'Download it (or press Add to timeline) to watch it here, or open it on the site.' }));
        } else if (item.kind === 'video') {
            const v = trackPreview(h('video', { src: local || item.playerSrc || item.previewLarge || item.preview, poster: item.thumb || '', autoplay: true, loop: true, playsinline: true }), () => playerMedia === v);
            playerMedia = v;
            playPlain(playerMedia);
            levelLocalVideo(item, v, !!local);
            playerMedia.addEventListener('loadedmetadata', () => learnShape(item, v.videoWidth, v.videoHeight));
            if (ytVideo && item.playerSrc && !local) {
                // An expired or refused link: look it up once more, else fall back to YouTube's player.
                v.addEventListener('error', () => {
                    if (playerMedia !== v) return;
                    if (item.srcRetried) item.noVideoStream = true;
                    item.srcRetried = true;
                    item.playerSrc = null;
                    videoStreams.delete(item.key);
                    buildStage();
                }, { once: true });
            }
            v.addEventListener('click', togglePlay);
            stage.replaceChildren(playerMedia, buildTransport(item, v, false)); applyVolume();
        } else if (item.kind === 'image') {
            playerMedia = null;
            stage.replaceChildren(h('img', { src: local || item.previewLarge || item.preview || item.thumb, alt: item.title }),
                item.previewNote ? h('div', { class: 'level-note muted small', text: item.previewNote }) : '');
        } else {
            const note = h('div', { class: 'level-note muted small' });
            const me = trackPreview(h('audio', { autoplay: true }), () => playerMedia === me);
            playerMedia = me;
            const which = item.localFile || item.ready ? 'local' : item.previewLarge ? 'previewLarge' : 'preview';
            (async () => {
                // Plays at once: files on disk levelled (quick), sites' previews plainly until measured.
                let level = (which === 'local' || readyAhead(item) || state.settings.compressVolume) ? await quickly(levelFor(item, which)) : knownLevel(item, which);
                let plain = local || item.previewLarge || item.preview;
                if (!level && !plain && item.ytdlp) {
                    note.textContent = 'Getting the audio…';
                    plain = await stream(item, true);
                    if (!plain && item.embed) { item.noStream = true; if (playerMedia === me) buildStage(); return; }
                    note.textContent = '';
                }
                if (playerMedia !== me) return; // moved on to another result meanwhile
                if (level) {
                    me.src = level.url;
                    window.PreviewLevel.attach(me, level.gainDb);
                    note.textContent = state.settings.levelPreviews === false ? 'Compress volume' : `Normalize: ${fmtGain(level.gainDb)}`;
                    if (level.peaks) setPeaks(item, level.peaks, true);
                } else if (plain) {
                    me.src = plain;
                    startQuiet(me);
                    playPlain(me);
                    whenLevelled(item, which, me);
                } else {
                    note.textContent = item.ytdlp ? 'Download it (or press Add to timeline) to hear it here, or open it on the site.' : 'No preview available.';
                }
                if (me.src) { skipLeadingSilence(me, item); me.play().catch(() => {}); }
            })();
            stage.replaceChildren(buildTransport(item, me, true), note); applyVolume();
        }
        paintYtRow(item);
        paintPlayerMarks(item);
    }

    // ---------- the player's transport: scrub bar, in / out, J K L ----------
    // In / out per clip (seconds, see js/marks.js), kept until the panel closes. dur: the clip's length
    // when it was marked, for cards whose site doesn't say how long they are.
    const marks = new Map();
    // J K L speed: > 0 forward (the media's own playbackRate), < 0 backward (stepped by the panel,
    // media can't play backward), 0 stopped / plain play.
    let shuttleRate = 0;
    let lastTick = 0;

    const markFps = item => (item.kind === 'video' ? item.fps || item.guessedFps || 0 : 0);
    const mediaDur = () => (playerMedia && Number.isFinite(playerMedia.duration) && playerMedia.duration) || current()?.duration || 0;
    const canMark = item => (item.kind === 'audio' || item.kind === 'video') && !item.playlist && !item.sticker && !item.gif && !item.texture;

    function buildTransport(item, media, isWave) {
        const canvas = h('canvas', { class: isWave ? 'wave' : 'thumbs' });
        const bar = h('div', { class: `scrub${isWave ? ' wave-box' : ''}` }, canvas,
            h('div', { class: 'mark-range', hidden: true }),
            h('div', { class: 'handle h-in unset', title: 'In (I) · drag to move it · double right-click to remove' }),
            h('div', { class: 'handle h-out unset', title: 'Out (O) · drag to move it · double right-click to remove' }),
            h('div', { class: 'playline' }));
        const chip = (which, label) => h('button', {
            class: 'mark-chip', type: 'button', 'data-mark': which, title: `Go to the ${label} point · double right-click to remove`,
            onclick: () => { const m = marks.get(item.key); if (m && m[which] != null) seekTo(m[which]); },
        });
        const el = h('div', { class: 'transport' }, bar,
            h('div', { class: 'tbar' },
                h('button', { class: 'btn icon tplay', type: 'button', 'aria-label': 'Play or pause (Space)', onclick: togglePlay }, icon('pause')),
                h('span', { class: 'tc' }),
                h('span', { class: 'speed' }),
                h('span', { class: 'pvol' },
                    h('button', { class: 'btn icon ghost', type: 'button', 'aria-label': 'Mute', title: 'Mute', onclick: () => { muted = !muted; applyVolume(); } }, icon('volume')),
                    h('input', { id: 'pVolume', type: 'range', min: 0, max: 1, step: 0.01, value: String(state.settings.hoverVolume ?? 0.5), 'aria-label': 'Volume', oninput: e => setVolumeFromUi(Number(e.target.value)) })),
                h('span', { class: 'marks', title: 'Mark In / Out with I and O, or right-drag on the picture' }, chip('in', 'in'), chip('out', 'out'), h('span', { class: 'mark-len muted' }),
                    h('button', { class: 'btn ghost small', type: 'button', 'data-clear': '', title: 'Clear in and out (Alt+X)', onclick: () => setMark(item, null) }, 'Clear'))));

        // Two right-clicks within 400 ms on a handle or chip remove that one point.
        const clearOnDoubleRightClick = (target, which) => {
            let last = 0;
            target.addEventListener('contextmenu', e => {
                e.preventDefault();
                const now = performance.now();
                if (now - last < 400) { last = 0; setMark(item, Marks.clearOne(marks.get(item.key), which), mediaDur()); } else last = now;
            });
        };
        clearOnDoubleRightClick(bar.querySelector('.h-in'), 'in');
        clearOnDoubleRightClick(bar.querySelector('.h-out'), 'out');
        el.querySelectorAll('.mark-chip').forEach(c => clearOnDoubleRightClick(c, c.dataset.mark));

        // Drag on the bar: scrub. On a handle: move that mark. Shift-drag: mark the dragged range.
        const at = e => { const r = bar.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * mediaDur(); };
        let drag = null;
        bar.addEventListener('pointerdown', e => {
            if (e.button !== 0 || !mediaDur()) return;
            e.preventDefault();
            const handle = e.target.closest('.handle');
            if (handle) drag = { mode: handle.classList.contains('h-in') ? 'in' : 'out' };
            else if (e.shiftKey) drag = { mode: 'range', from: at(e) };
            else { drag = { mode: 'scrub', wasPlaying: !media.paused && shuttleRate >= 0 }; setShuttle(0); seekTo(at(e)); }
            bar.setPointerCapture(e.pointerId);
            bar.classList.add('dragging');
        });
        bar.addEventListener('pointermove', e => {
            if (!drag) return;
            const t = at(e);
            if (drag.mode === 'scrub') seekTo(t);
            else if (drag.mode === 'range') {
                if (Math.abs(t - drag.from) / mediaDur() * bar.clientWidth < 5) return;
                const fps = markFps(item);
                setMark(item, { in: Marks.snap(Math.min(t, drag.from), fps), out: Marks.snap(Math.max(t, drag.from), fps) }, mediaDur());
            } else moveMark(item, drag.mode, t);
        });
        const end = () => {
            if (!drag) return;
            if (drag.mode === 'scrub' && drag.wasPlaying) setShuttle(1);
            // A freshly marked range plays from its start.
            if (drag.mode === 'range' && marks.has(item.key)) { seekTo(marks.get(item.key).in); setShuttle(1); }
            drag = null;
            bar.classList.remove('dragging');
        };
        bar.addEventListener('pointerup', end);
        bar.addEventListener('pointercancel', end);

        media.addEventListener('loadedmetadata', () => paintMarks(item));
        for (const ev of ['play', 'pause', 'ratechange']) media.addEventListener(ev, paintSpeed);
        if (isWave) requestAnimationFrame(() => drawWave(canvas, waves.get(item.key) || null));
        else {
            media.addEventListener('loadedmetadata', () => drawThumbs(canvas, media), { once: true });
            watchFps(item, media);
        }
        lastTick = 0;
        playerRaf = requestAnimationFrame(tick);
        requestAnimationFrame(() => paintMarks(item));
        return el;
    }

    // The playhead and the clock every frame; backward shuttle steps the media back meanwhile.
    function tick(now) {
        const m = playerMedia;
        const el = $('#pStage .transport');
        if (m && el) {
            if (shuttleRate < 0 && lastTick) {
                const t = Math.max(0, m.currentTime + shuttleRate * (now - lastTick) / 1000);
                m.currentTime = t;
                if (t <= 0) setShuttle(0);
            }
            const dur = mediaDur();
            const fps = markFps(current() || {});
            el.querySelector('.playline').style.left = `${playFraction(m, dur) * 100}%`;
            el.querySelector('.tc').textContent = `${Marks.timecode(m.currentTime, fps)} / ${Marks.timecode(dur, fps)}`;
        }
        lastTick = now;
        playerRaf = requestAnimationFrame(tick);
    }

    function seekTo(t) {
        if (!playerMedia) return;
        const dur = mediaDur();
        playerMedia.currentTime = Math.max(0, dur ? Math.min(t, dur) : t);
    }

    function setShuttle(rate) {
        const m = playerMedia;
        if (!m) return;
        shuttleRate = rate < 0 ? rate : 0;
        if (rate > 0) { m.playbackRate = rate; m.play().catch(() => {}); } else { m.pause(); m.playbackRate = 1; }
        paintSpeed();
    }

    // The speed now, counting plain play (Space, autoplay) as 1×.
    const playRate = () => (shuttleRate < 0 ? shuttleRate : !playerMedia || playerMedia.paused ? 0 : playerMedia.playbackRate);

    function togglePlay() { if (playerMedia) setShuttle(playRate() > 0 ? 0 : 1); }

    function stepFrame(d) {
        if (!playerMedia) return;
        const item = current();
        const fps = markFps(item);
        setShuttle(0);
        seekTo(Marks.snap(playerMedia.currentTime + d / (fps || 30), fps));
    }

    function paintSpeed() {
        const el = $('#pStage .transport');
        if (!el) return;
        const rate = playRate();
        el.querySelector('.tplay use').setAttribute('href', rate > 0 ? '#i-pause' : '#i-play');
        el.querySelector('.speed').textContent = rate && rate !== 1 ? `${rate < 0 ? '◀' : '▶'} ${Math.abs(rate)}×` : '';
    }

    // Frame rate of a video from the frames it shows (sites rarely say), for frame steps and timecode.
    function watchFps(item, v) {
        if (item.fps || item.guessedFps || !v.requestVideoFrameCallback) return;
        const steps = [];
        let last = null;
        const onFrame = (_, meta) => {
            if (playerMedia !== v) return;
            if (last != null && v.playbackRate === 1) steps.push(meta.mediaTime - last);
            last = meta.mediaTime;
            if (steps.length < 20) { v.requestVideoFrameCallback(onFrame); return; }
            const fps = Marks.guessFps(steps);
            if (fps) { item.guessedFps = fps; paintMarks(item); }
        };
        v.requestVideoFrameCallback(onFrame);
    }

    // A row of frames along a video's bar, taken from a second, silent copy of the preview.
    async function drawThumbs(canvas, media) {
        const src = media.currentSrc || media.src;
        const w = canvas.clientWidth;
        const hgt = canvas.clientHeight;
        if (!src || !w || !hgt || !media.videoWidth) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(hgt * dpr);
        const g = canvas.getContext('2d');
        g.scale(dpr, dpr);
        const tw = hgt * (media.videoWidth / media.videoHeight);
        const n = Math.min(24, Math.ceil(w / tw));
        const v = h('video', { src, muted: true, preload: 'auto', playsinline: true });
        v.muted = true;
        try {
            await new Promise((res, rej) => { v.addEventListener('loadeddata', res, { once: true }); v.addEventListener('error', rej, { once: true }); });
            for (let i = 0; i < n; i++) {
                if (playerMedia !== media) break; // moved on
                v.currentTime = Math.min(v.duration - 0.05, ((i + 0.5) * tw / w) * v.duration);
                await new Promise(res => v.addEventListener('seeked', res, { once: true }));
                g.drawImage(v, i * tw, 0, tw, hgt);
            }
        } catch { /* no frames: the bar stays plain */ } finally {
            v.removeAttribute('src');
            v.load();
        }
    }

    // ---------- in / out marks ----------
    function setMark(item, mark, dur) {
        if (Marks.isSet(mark)) marks.set(item.key, { in: mark.in, out: mark.out, dur: dur || marks.get(item.key)?.dur || item.duration || 0 });
        else marks.delete(item.key);
        paintMarks(item);
    }

    // I / O: the mark at time t (the player's or the hovering preview's playhead).
    function markAt(item, which, t, dur) {
        const fn = which === 'in' ? Marks.setIn : Marks.setOut;
        setMark(item, fn(marks.get(item.key), t, { dur, fps: markFps(item) }), dur);
    }

    // Dragging a handle: stops one frame short of the other mark instead of dropping it.
    function moveMark(item, which, t) {
        const m = marks.get(item.key) || {};
        const gap = 1 / (markFps(item) || 30);
        if (which === 'in' && m.out != null) t = Math.min(t, m.out - gap);
        if (which === 'out' && m.in != null) t = Math.max(t, m.in + gap);
        markAt(item, which, t, mediaDur());
    }

    // The part for "Add to timeline" / "Media Pool only": undefined (whole clip), { start, end }, or
    // null when the marks can't make one.
    function markPart(item) {
        const m = marks.get(item.key);
        return Marks.toPart(m, (m && m.dur) || item.duration || 0);
    }

    // opts with the clip's marked part added; null (said why, when loud) when its marks make none.
    function withPart(item, opts, loud = false) {
        const part = markPart(item);
        if (part === null) {
            if (loud) toast('Only an in point is marked and the clip’s length isn’t known yet: mark an out too (O), or clear the marks (Alt+X).', 'err');
            return null;
        }
        return part ? { ...(opts || {}), part } : opts;
    }

    function paintMarks(item) {
        if (!item) return;
        const card = document.querySelector(`.card[data-key="${CSS.escape(item.key)}"]`);
        if (card) paintCardMark(card, item);
        if (current() === item) paintPlayerMarks(item);
    }

    function paintPlayerMarks(item) {
        const el = $('#pStage .transport');
        if (!el) return;
        const dur = mediaDur();
        const m = marks.get(item.key) || {};
        const fps = markFps(item);
        const pct = t => `${dur ? Math.min(1, Math.max(0, t / dur)) * 100 : 0}%`;
        const inT = m.in ?? 0;
        const outT = m.out ?? dur;
        const set = Marks.isSet(m) && dur > 0;
        const hin = el.querySelector('.h-in');
        const hout = el.querySelector('.h-out');
        hin.style.left = pct(inT); hin.classList.toggle('unset', m.in == null);
        hout.style.left = pct(outT); hout.classList.toggle('unset', m.out == null);
        const range = el.querySelector('.mark-range');
        range.hidden = !set;
        if (set) { range.style.left = pct(inT); range.style.width = `calc(${pct(outT)} - ${pct(inT)})`; }
        el.querySelector('[data-mark=in]').textContent = `In ${m.in != null ? Marks.timecode(m.in, fps) : '–'}`;
        el.querySelector('[data-mark=out]').textContent = `Out ${m.out != null ? Marks.timecode(m.out, fps) : '–'}`;
        el.querySelector('.mark-len').textContent = set ? `${Marks.timecode(outT - inT, fps)} long` : '';
        el.querySelector('[data-clear]').disabled = !Marks.isSet(m);
    }

    // The marked part on a card: across its waveform (beside the cover, if any) or along the video's bottom.
    function paintCardMark(card, item) {
        const band = card.querySelector('.mark-band');
        if (!band) return;
        const m = marks.get(item.key);
        const dur = (m && m.dur) || item.duration || 0;
        if (!Marks.isSet(m) || !dur) { band.hidden = true; return; }
        const a = Math.max(0, (m.in ?? 0) / dur);
        const b = Math.min(1, (m.out ?? dur) / dur);
        const wave = item.kind === 'audio' && card.querySelector('canvas.wave');
        if (wave && wave.offsetWidth) {
            band.style.left = `${wave.offsetLeft + a * wave.offsetWidth}px`;
            band.style.width = `${(b - a) * wave.offsetWidth}px`;
        } else {
            band.style.left = `${a * 100}%`;
            band.style.width = `${(b - a) * 100}%`;
        }
        band.classList.toggle('on-wave', !!wave);
        band.hidden = false;
    }

    // I, O and Alt+X: in the player, or on the card the pointer is over (at its preview's playhead).
    document.addEventListener('keydown', e => {
        if (e.ctrlKey || e.metaKey || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
        const k = e.key.toLowerCase();
        const clear = e.altKey && (k === 'x' || e.code === 'KeyX');
        if (!clear && (e.altKey || (k !== 'i' && k !== 'o'))) return;
        if ($('#settings').open || $('#convertDlg').open || $('#creditsDlg').open || $('#helpDlg').open) return;
        let item; let media;
        if (!$('#player').hidden) { item = current(); media = playerMedia; }
        else {
            // Right after the player closes no preview runs yet: Alt+X still clears the card under the pointer.
            const card = hover.card || document.querySelector('.card:hover');
            if (card) { item = itemByKey(card.dataset.key); media = hover.card === card ? hover.audio || hover.video : null; }
        }
        if (!item || !canMark(item)) return;
        e.preventDefault();
        if (clear) { setMark(item, null); return; }
        const dur = media && Number.isFinite(media.duration) ? media.duration : 0;
        if (!media || !dur) {
            if (!$('#player').hidden) toast('In / out need the preview playing here: download it first, or open it once the preview loads.');
            return;
        }
        markAt(item, k === 'i' ? 'in' : 'out', media.currentTime, dur);
    });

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

    // The choices in the open player for this item: the yt-dlp version (the part comes from its in / out
    // marks, see doAction). Nothing when the player isn't showing it (Settings decide).
    function playerOpts(item) {
        if (!item || state.items[state.playerIndex] !== item || $('#player').hidden) return undefined;
        const opts = {};
        if (item.ytdlp) opts.mode = $('#pYtMode').value;
        return opts;
    }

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

        const typeLong = item.playlist ? `Playlist${item.playlist.count ? ` · ${item.playlist.count} videos` : ''}` : item.texture ? 'Texture' : item.gif ? (item.sticker ? 'Sticker (see-through background)' : 'GIF (downloads as MP4)') : { video: 'Video', image: 'Image', audio: item.category === 'music' ? 'Music' : 'Sound effect' }[item.kind];
        const typeShort = item.playlist ? 'Playlist' : item.texture ? 'Texture' : item.gif ? (item.sticker ? 'Sticker' : 'GIF') : typeLong;
        const shape = item.kind === 'video' ? (shapeText(item.width, item.height) || 'shown once the video loads') : '';
        const size = item.width && item.height && !item.sizeIsShape ? `${item.width} × ${item.height}` : '';
        const chips = [
            [typeShort, typeLong],
            item.duration ? [StockDuration.roughDuration(item.duration), `Length ${fmtDuration(item.duration, item.kind)}`] : null,
            shape ? [shape, 'Shape'] : null,
            size ? [size, 'Size in pixels'] : null,
            item.license ? [item.license, 'License'] : null,
            [item.credit ? 'Credit needed' : 'No credit needed', item.credit ? 'Credit the author' : 'No credit needed', item.credit ? 'warn' : 'ok'],
        ].filter(Boolean);
        $('#pChips').replaceChildren(...chips.map(([text, title, tone]) => h('span', { class: `chip${tone ? ` ${tone}` : ''}`, title, text })));

        const dot = h('span', { class: `status-dot ${item.downloaded ? 'on' : 'off'}` });
        const rows = [
            item.show ? ['Show', `${item.show} · season ${item.season}${item.episode != null ? `, episode ${item.episode}` : ''}${item.epTitle ? ` · ${item.epTitle}` : ''}`] : null,
            item.summary ? ['About', h('span', { class: 'about' }, item.summary), 'from TVmaze'] : null,
            item.playlist ? ['Saved to', `${playlistFolder(item)}\${item.title}`, 'tracks you already have are skipped']
                : ['Library', h('span', {}, dot, item.downloaded === 'your file' ? 'Found in your folder, will be used' : item.downloaded ? `Downloaded (${qualityText(item.downloaded)}), will be reused` : 'Not downloaded yet')],
            state.resolve.connected && !item.playlist ? ['This project', item.inProject ? 'Already in the Media Pool' : 'Not in the Media Pool yet'] : null,
        ].filter(Boolean);
        $('#pFacts').replaceChildren(...rows.flatMap(([k, v, note]) => [
            h('dt', { text: k }),
            h('dd', {}, v, note ? h('span', { class: 'muted', text: ` · ${note}` }) : null),
        ]));
        const about = $('#pFacts .about');
        if (about && item.summary.length > 280) {
            about.classList.add('clamp');
            about.after(h('button', { class: 'link', text: ' More', onclick: e => { e.currentTarget.remove(); about.classList.remove('clamp'); } }));
        }

        const pl = !!item.playlist;
        for (const id of ['#pAdd', '#pImport', '#pDownload', '#pFolder', '#pDrag', '#pSimilar']) $(id).hidden = pl;
        $('#pDownloadAll').hidden = !pl;
        $('#pOpenList').hidden = !pl;
        $('#pDownloadAll').disabled = state.busy.has(item.key);
        $('#pAdd').disabled = !state.resolve.connected;
        $('#pAdd').title = !state.resolve.connected ? 'Open this panel from Resolve to add to the timeline' : canConvert(item) || hasSound(item) ? 'Right-click for more options: convert, only video or only audio' : '';
        $('#pImport').disabled = !state.resolve.connected;
        $('#pDownload').disabled = !!item.downloaded && item.source !== 'youtube';
        $('#pDownload').hidden = pl || item.source === 'folders';
        $('#pDownload').lastChild.textContent = item.downloaded ? 'In library' : 'Download';
        // Show file only makes sense for a file that is actually on this PC.
        $('#pFolder').hidden = !(item.localFile || item.source === 'folders' || item.downloaded);
        $('#pPage').disabled = !item.pageUrl;
        $('#pPrev').disabled = state.playerIndex <= 0;
        $('#pNext').disabled = state.playerIndex >= state.items.length - 1;
        const busy = state.busy.has(item.key);
        $('#pProgress').hidden = !busy;
        $('#pCancel').hidden = !busy;
        const f = state.busy.get(item.key);
        $('#pProgress').firstChild.style.width = f != null ? `${Math.round(f * 100)}%` : '35%';
        $('#pDrag').querySelector('span').textContent = item.ready ? 'Drag into Resolve' : item.downloaded ? 'Drag into Resolve (prepares the file first)' : 'Drag into Resolve (downloads first)';
        $('#pPage').lastChild.textContent = item.source === 'youtube' || /youtube\.com/.test(item.pageUrl || '') ? 'Open on YouTube' : 'Open on site';
        paintPlayerStar(item);
    }

    // Where a playlist's folder goes, for the player's facts (the main process decides for real).
    function playlistFolder(item) {
        const s = state.settings;
        const group = $('#pYtMode').value === 'audio' || item.kind === 'audio' ? (item.category === 'music' ? 'music' : 'sfx') : 'video';
        return (s.saveDirs || {})[group] || joinPath(s.libraryDir || '', SAVE_SUB[group]);
    }

    const current = () => state.items[state.playerIndex];
    $('#pClose').addEventListener('click', closePlayer);
    $('#pKeysBtn').addEventListener('click', () => { $('#pKeys').hidden = !$('#pKeys').hidden; });
    $('#pMore').addEventListener('click', e => { if (e.target.closest('.more-pop button, .more-pop select') && !e.target.closest('select')) $('#pMore').open = false; });
    document.addEventListener('click', e => { const m = $('#pMore'); if (m.open && !m.contains(e.target)) m.open = false; });
    $('#pCancel').addEventListener('click', () => { const it = current(); if (it) cancelDownload(it.key); });
    $('#player').addEventListener('click', e => { if (e.target.id === 'player') closePlayer(); });
    $('#pPrev').addEventListener('click', () => stepPlayer(-1));
    $('#pNext').addEventListener('click', () => stepPlayer(1));

    // Right-click drag across the player's picture sets In and Out. On a hover preview the same
    // gesture needs Alt held (see the grid's pointer handlers).
    let playerRangeDrag = null;
    const playerTimeAt = e => {
        const r = $('#pStage').getBoundingClientRect();
        if (!r.width) return 0;
        return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * mediaDur();
    };
    $('#pStage').addEventListener('pointerdown', e => {
        if (e.button !== 2) return;
        const item = current();
        if (!item || !canMark(item) || !mediaDur()) return;
        e.preventDefault();
        playerRangeDrag = { item, from: playerTimeAt(e), pointerId: e.pointerId };
        $('#pStage').setPointerCapture(e.pointerId);
        $('#pStage').classList.add('marking');
    });
    $('#pStage').addEventListener('pointermove', e => {
        if (!playerRangeDrag) return;
        const { item, from } = playerRangeDrag;
        const t = playerTimeAt(e);
        const fps = markFps(item);
        setMark(item, { in: Marks.snap(Math.min(t, from), fps), out: Marks.snap(Math.max(t, from), fps) }, mediaDur());
    });
    function endPlayerRange() {
        if (!playerRangeDrag) return;
        const { item, pointerId } = playerRangeDrag;
        markMenuBlockUntil = performance.now() + 500;
        if ($('#pStage').hasPointerCapture?.(pointerId)) $('#pStage').releasePointerCapture(pointerId);
        playerRangeDrag = null;
        $('#pStage').classList.remove('marking');
        const m = marks.get(item.key);
        if (m) seekTo(m.in);
    }
    $('#pStage').addEventListener('pointerup', endPlayerRange);
    $('#pStage').addEventListener('pointercancel', endPlayerRange);
    $('#pStage').addEventListener('contextmenu', e => e.preventDefault());
    $('#pAdd').addEventListener('click', () => playerAction('add'));
    $('#pAdd').addEventListener('contextmenu', e => {
        const item = current();
        if (!item || !canConvert(item) || $('#pAdd').disabled) return;
        e.preventDefault();
        openAddMenu(e, item, () => { const o = playerOpts(item); return o === null ? null : o || {}; });
    });
    $('#pSimilar').addEventListener('click', () => { const item = current(); if (item) findSimilar(item); });
    $('#pImport').addEventListener('click', () => playerAction('import'));
    $('#pDownload').addEventListener('click', () => playerAction('download'));
    $('#pOpenList').addEventListener('click', () => { const item = current(); if (item) openPlaylistView(item.key); });
    $('#pDownloadAll').addEventListener('click', () => { const item = current(); if (item) downloadAll(item.key, playlistOpts(item)); });
    $('#pFolder').addEventListener('click', () => api.showInFolder(current().key).catch(e => toast(e.message, 'err')));
    $('#pPage').addEventListener('click', () => api.openExternal(current().pageUrl));
    $('#pStar').addEventListener('click', e => { const item = current(); if (item) openStarMenu(e, item); });
    $('#pDrag').addEventListener('pointerdown', e => armDrag(e, $('#pDrag'), current));

    const PLAYER_ACTS = ['player.play', 'player.back', 'player.pause', 'player.fwd', 'player.start', 'player.end'];
    const PLAYER_SHUTTLE = { 'player.back': 'j', 'player.pause': 'k', 'player.fwd': 'l' };
    document.addEventListener('keydown', e => {
        if ($('#player').hidden || $('#settings').open || $('#creditsDlg').open || $('#helpDlg').open || $('#actionDlg').open) {
            if (e.key === '/' && document.activeElement !== $('#q')) { e.preventDefault(); $('#q').focus(); }
            return;
        }
        if (e.key === 'Escape') { closePlayer(); return; }
        if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
        const act = Shortcuts.actionFor(e, state.settings, PLAYER_ACTS);
        if (!act && (e.ctrlKey || e.metaKey || e.altKey)) return;
        const k = e.key;
        // ↑ ↓ and ← → browse between clips. Shift + ← → steps a frame when the panel plays the
        // clip itself (pictures and YouTube's own player simply browse).
        if (k === 'ArrowDown' || k === 'PageDown') { e.preventDefault(); stepPlayer(1); }
        else if (k === 'ArrowUp' || k === 'PageUp') { e.preventDefault(); stepPlayer(-1); }
        else if (k === 'ArrowRight' || k === 'ArrowLeft') {
            e.preventDefault();
            const d = k === 'ArrowRight' ? 1 : -1;
            // Left / right move between clips; Shift steps a frame when the panel owns the media.
            if (playerMedia && e.shiftKey) stepFrame(d); else stepPlayer(d);
        } else if (!playerMedia) return;
        else if (act === 'player.back' || act === 'player.pause' || act === 'player.fwd') { e.preventDefault(); setShuttle(Marks.shuttle(playRate(), PLAYER_SHUTTLE[act])); }
        else if (act === 'player.start') { e.preventDefault(); seekTo(0); }
        else if (act === 'player.end') { e.preventDefault(); seekTo(mediaDur()); }
        else if (act === 'player.play' && (e.target.tagName !== 'BUTTON' || e.target.id === 'pClose')) { e.preventDefault(); togglePlay(); }
    });

    // The hover key switches hover previews on and off (rebindable in Settings → General).
    const RESERVED_KEYS = new Set(['i', 'o', 'j', 'k', 'l', 'x', ' ', '/']);
    function setHoverPreviews(on) {
        state.settings.hoverPreviews = on;
        if (!on) stopHover();
        api.saveSettings({ hoverPreviews: on }).catch(e => toast(e.message, 'err'));
        toast(on ? 'Hover previews on.' : 'Hover previews off. Press the hover key again to switch them back on.');
    }
    document.addEventListener('keydown', e => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.key.length !== 1 || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
        if (e.key.toLowerCase() !== String(state.settings.hoverKey || 'p').toLowerCase()) return;
        if (!$('#player').hidden || document.querySelector('dialog[open]')) return;
        e.preventDefault();
        setHoverPreviews(state.settings.hoverPreviews === false);
    });

    // ---------- action palette ----------
    // Ctrl+K opens a search bar that runs actions for the section you are in (pure logic: core/actions.js).
    const Act = window.StockActions;
    const actions = Act.createRegistry();
    const paletteCtx = () => ({
        site: state.site, scope: scopeOf(state.site), kind: state.site === 'collections' ? state.collKind : state.kind,
        query: state.query, randomOpen: !!(listView && listView.item.random),
    });
    const sectionLabel = ctx => {
        const where = ctx.scope === 'online' ? (ctx.site === 'all' ? 'Online' : SITE_LABEL[ctx.site] || ctx.site) : SITE_LABEL[ctx.site];
        return [where, ctx.kind ? cap(KIND_LABEL[ctx.kind]) : ctx.scope === 'collections' ? 'Everything' : ''].filter(Boolean).join(' · ');
    };

    // The results the section showed before a random list replaced them.
    const baseItems = () => ((listStack[0] || listView) || {}).saved?.items || state.items;

    // N random single items for the section's current search text, filters and type.
    async function randomItems(ctx, count) {
        const n = Act.clampCount(count);
        const nouns = Act.noun(ctx.kind, n);
        if (ctx.scope !== 'online') {
            const p = searchParams(ctx.query, 1);
            const r = await api.randomItems({ site: ctx.site, kind: ctx.kind, query: ctx.query, filters: p.filters, tag: p.tag, project: state.filters.project || 'current', collection: state.collection, count: n });
            return { items: r.items, info: `${r.items.length} random ${nouns} from ${r.total.toLocaleString()}` };
        }
        if (ctx.query) {
            const pool = baseItems();
            const items = Act.sample(pool.filter(i => !i.playlist), n);
            return { items, info: `${items.length} random ${nouns} from the ${pool.length} loaded` };
        }
        const word = Act.seedWord(ctx.kind);
        const r = await api.search({ ...searchParams(word, 1), site: ctx.site });
        const items = Act.sample((r.items || []).filter(i => !i.playlist), n);
        return { items, info: `${items.length} random ${nouns} for “${word}”`, word };
    }

    async function listRandom(ctx, count, play = false) {
        const n = Act.clampCount(count);
        let r;
        try { r = await randomItems(ctx, n); } catch (e) { toast(e.message, 'err'); return; }
        if (!r.items.length) { toast('Nothing to pick from here.'); return; }
        const item = {
            key: 'random:list', kind: ctx.kind || 'video', title: `Random ${Act.noun(ctx.kind, 2)}`,
            random: { ctx, count: n, where: sectionLabel(ctx) }, playlist: { count: r.items.length, unit: Act.noun(ctx.kind, 1) },
        };
        await openListView(item, async () => r);
        if (play && listView && listView.item.key === item.key && state.items.length) openPlayer(state.items[0].key);
    }
    const shuffleAgain = () => {
        if (!listView || !listView.item.random) return undefined;
        const { ctx, count } = listView.item.random;
        return listRandom(ctx, count);
    };

    actions.add({ id: 'list-random', title: ctx => `List random ${Act.noun(ctx.kind, 2)}`, keywords: 'shuffle pick', hint: (ctx, arg) => `${Act.clampCount(arg.count)} shown`, run: (ctx, arg) => listRandom(ctx, arg.count) });
    actions.add({ id: 'random', title: ctx => `Random ${Act.noun(ctx.kind, 1)}`, keywords: 'shuffle pick play', hint: 'opens the player', run: ctx => listRandom(ctx, 25, true) });
    actions.add({ id: 'shuffle-again', title: 'Shuffle again', keywords: 'random new', when: ctx => ctx.randomOpen, run: () => shuffleAgain() });
    const inOrganizationScope = ctx => ctx.scope === 'folders' || ctx.scope === 'library';
    actions.add({ id: 'organize-ai', title: 'Organize with AI…', keywords: 'organise organization organise with ai review proposals groups albums', hint: 'library', when: inOrganizationScope, run: () => organizeFolders({ scope: browsingOrganizationScope() }) });
    actions.add({ id: 'organize-manual', title: () => (organizeMode ? 'Finish organizing manually' : 'Organize manually'), keywords: 'organise organization select groups move', hint: 'library', when: inOrganizationScope, run: () => setOrganizeMode(!organizeMode) });
    actions.add({ id: 'organize-album-details', title: 'Review album details…', keywords: 'organise album title artist tags metadata review enrich', hint: 'library', when: inOrganizationScope, run: () => organizeFolders({ mode: 'enrich', scope: 'music' }) });
    actions.add({ id: 'organize-reset', title: 'Reset organization…', keywords: 'organise organization undo ai groups albums rebuild', hint: 'library', when: inOrganizationScope, run: () => organizeFolders({ mode: 'remove', scope: browsingOrganizationScope() }) });
    actions.add({ id: 'organize-undo', title: 'Undo last organization edit', keywords: 'organise organization undo revert', hint: 'library', when: ctx => inOrganizationScope(ctx) && !$('#organizationUndo').disabled, run: () => undoGroupEdit() });
    for (const [scope, label] of [['online', 'Online'], ['folders', 'Library'], ['library', 'Project'], ['collections', 'Collections']]) {
        actions.add({ id: `go-${scope}`, title: `Go to ${label}`, keywords: 'open tab section', hint: 'go', when: ctx => ctx.scope !== scope, run: () => goScope(scope) });
    }
    for (const kind of ALL_KINDS) {
        actions.add({ id: `show-${kind}`, title: `Show ${KIND_LABEL[kind]}`, keywords: `type ${kind}`, hint: 'type', when: ctx => ctx.kind !== kind && siteKinds(ctx.site).includes(kind), run: () => $(`#kindChips button[data-kind="${kind}"]`).click() });
    }
    actions.add({ id: 'settings', title: 'Open settings', keywords: 'preferences options keys appearance theme colour', hint: 'settings', run: () => openSettings() });
    actions.add({ id: 'filters', title: 'Open filters', keywords: 'sort orientation quality', hint: 'filters', run: () => setFiltersOpen(true) });
    actions.add({ id: 'credits', title: 'Credits for this timeline', keywords: 'attribution copy license timeline end card', hint: 'credits', run: () => openCredits() });
    actions.add({ id: 'searchSites', title: 'Not in your library? Search stock sites', keywords: 'search sites stock online more find', when: ctx => ctx.site === 'folders', run: () => goScope('online') });
    actions.add({ id: 'welcome', title: 'Show welcome again', keywords: 'tutorial intro setup tour help', hint: 'help', run: () => openWelcome(true) });
    actions.add({ id: 'help-sites', title: 'Useful sites', keywords: 'help links free music sound images', hint: 'help', run: () => $('#helpDlg').showModal() });
    actions.add({ id: 'hover', title: () => (state.settings.hoverPreviews === false ? 'Turn hover previews on' : 'Turn hover previews off'), keywords: 'hover preview', hint: 'previews', run: () => setHoverPreviews(state.settings.hoverPreviews === false) });
    actions.add({ id: 'mute', title: () => (muted ? 'Unmute previews' : 'Mute previews'), keywords: 'sound volume audio', hint: 'previews', run: () => $('#muteBtn').click() });

    const RECENT_KEY = 'sb-actions-recent';
    const recentActions = () => { try { const r = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); return Array.isArray(r) ? r : []; } catch { return []; } };
    const rememberAction = id => { try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentActions().filter(x => x !== id)].slice(0, 5))); } catch { /* not remembered */ } };

    const pal = { ctx: null, rows: [], sel: 0 };
    function renderPalette() {
        pal.rows = actions.match($('#actionQ').value, pal.ctx, recentActions());
        pal.sel = Math.min(pal.sel, Math.max(0, pal.rows.length - 1));
        const list = $('#actionList');
        if (!pal.rows.length) { list.replaceChildren(h('div', { class: 'action-none', text: 'No matching action.' })); return; }
        list.replaceChildren(...pal.rows.map((m, i) => {
            const hint = typeof m.action.hint === 'function' ? m.action.hint(pal.ctx, m.arg) : m.action.hint || '';
            return h('button', { type: 'button', id: `actionRow${i}`, class: i === pal.sel ? 'on' : '', role: 'option', 'aria-selected': String(i === pal.sel), onclick: () => runPalette(i) }, h('span', { text: m.title }), h('small', { text: hint }));
        }));
        $('#actionQ').setAttribute('aria-activedescendant', `actionRow${pal.sel}`);
        $('#actionList .on')?.scrollIntoView({ block: 'nearest' });
    }

    function openPalette() {
        closeMenus();
        if (!$('#filtersPanel').hidden) setFiltersOpen(false);
        pal.ctx = paletteCtx();
        pal.sel = 0;
        $('#actionWhere').textContent = sectionLabel(pal.ctx);
        $('#actionQ').value = '';
        renderPalette();
        $('#actionDlg').showModal();
        $('#actionQ').focus();
    }

    function runPalette(i) {
        const m = pal.rows[i];
        if (!m) return;
        const ctx = pal.ctx;
        $('#actionDlg').close();
        rememberAction(m.action.id);
        Promise.resolve().then(() => m.action.run(ctx, m.arg)).catch(e => toast(e.message, 'err'));
    }

    $('#actionQ').addEventListener('input', () => { pal.sel = 0; renderPalette(); });
    $('#actionDlg').addEventListener('keydown', e => {
        e.stopPropagation(); // typing here never reaches "/", the hover key or the player's keys
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (pal.rows.length) { pal.sel = (pal.sel + (e.key === 'ArrowDown' ? 1 : pal.rows.length - 1)) % pal.rows.length; renderPalette(); }
        } else if (e.key === 'Enter') { e.preventDefault(); runPalette(pal.sel); }
    });
    $('#actionDlg').addEventListener('click', e => { if (e.target === $('#actionDlg')) $('#actionDlg').close(); });
    document.addEventListener('keydown', e => {
        if (Shortcuts.actionFor(e, state.settings, ['palette']) !== 'palette') return;
        e.preventDefault();
        e.stopPropagation();
        if ($('#actionDlg').open) $('#actionDlg').close();
        else if (!document.querySelector('dialog[open]')) openPalette();
    }, true);

    // ---------- settings ----------
    const form = $('#settingsForm');
    // Settings → General → Keyboard shortcuts: one row per action; click the key, press a new one.
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    function paintShortcuts() {
        const fixed = (label, key, note) => `<div class="set-row"><div class="set-text"><span class="set-title">${esc(label)}</span></div><div class="set-ctl">${note || ''}<kbd class="sc-key">${esc(key)}</kbd></div></div>`;
        let group = '';
        const parts = [];
        for (const a of Shortcuts.ACTIONS) {
            if (a.group !== group) { group = a.group; parts.push(`<h4 class="set-sub">${esc(group)}</h4>`); }
            const key = Shortcuts.binding(state.settings, a.id);
            parts.push(`<div class="set-row"><div class="set-text"><span class="set-title">${esc(a.label)}</span></div><div class="set-ctl">`
                + (key !== a.def ? `<button class="btn ghost" type="button" data-sc-reset="${a.id}" title="Back to ${esc(a.def)}">Reset</button>` : '')
                + `<button class="btn sc-key" type="button" data-sc="${a.id}" title="Click, then press a key">${esc(key)}</button></div></div>`);
        }
        parts.push('<h4 class="set-sub">Fixed keys</h4>');
        for (const f of Shortcuts.FIXED) parts.push(fixed(f.label, f.chord));
        parts.push(fixed('Turn hover previews on / off', String(state.settings.hoverKey || 'p').toUpperCase(), '<span class="muted small">change it under Display</span>'));
        $('#shortcutList').innerHTML = parts.join('');
    }
    async function saveShortcuts(next) {
        try { state.settings = await api.saveSettings({ shortcuts: next }); flashSaved(); } catch (err) { toast(err.message, 'err'); }
        paintShortcuts();
    }
    $('#shortcutList').addEventListener('click', e => {
        const reset = e.target.closest('[data-sc-reset]');
        if (reset) { saveShortcuts(Shortcuts.setBinding(state.settings.shortcuts, reset.dataset.scReset, Shortcuts.ACTIONS.find(a => a.id === reset.dataset.scReset).def)); return; }
        const btn = e.target.closest('[data-sc]');
        if (btn) { btn.textContent = 'Press a key…'; btn.dataset.waiting = '1'; btn.focus(); }
    });
    $('#shortcutList').addEventListener('keydown', e => {
        const btn = e.target.closest('[data-sc]');
        if (!btn || !btn.dataset.waiting || e.key === 'Tab') return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') { paintShortcuts(); return; }
        const c = Shortcuts.chord(e);
        if (!c) return; // a modifier on its own: wait for the key
        const clash = Shortcuts.conflict(state.settings, btn.dataset.sc, c);
        if (clash) { toast(`“${c}” is already used for “${clash.label}”. Pick another key.`, 'err'); paintShortcuts(); return; }
        saveShortcuts(Shortcuts.setBinding(state.settings.shortcuts, btn.dataset.sc, c));
    });
    $('#shortcutsReset').addEventListener('click', () => saveShortcuts({}));

    $('#hoverKey').addEventListener('keydown', e => {
        if (e.key === 'Tab' || e.key === 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
        if (RESERVED_KEYS.has(e.key.toLowerCase())) { toast(`“${e.key.toUpperCase()}” is used for in / out, shuttle or search. Pick another key.`, 'err'); return; }
        e.target.value = e.key.toLowerCase();
        e.target.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const SAVE_LABEL = { video: 'Videos', sfx: 'Sound effects', music: 'Music', image: 'Images & textures' };
    const SAVE_SUB = { video: 'Videos', sfx: 'Sound Effects', music: 'Music', image: 'Images' };

    function status(el, ok, text) {
        el.textContent = text || '';
        el.classList.toggle('ok', ok === true);
        el.classList.toggle('bad', ok === false);
    }

    function joinPath(a, b) { return `${String(a).replace(/[\\/]+$/, '')}\\${b}`; }

    // Settings → Sound → Advanced: inputs named "sa.<key>" for the keys of settings.soundAdvanced.
    const SOUND_DEFAULTS = { lufs: -16, truePeak: -1.5, lra: 11, peak: -1, silenceDb: -24, silenceMin: 0 };
    function paintSoundAdvanced() {
        const adv = { ...SOUND_DEFAULTS, ...(state.settings.soundAdvanced || {}) };
        for (const el of form.querySelectorAll('[name^="sa."]')) el.value = String(adv[el.name.slice(3)]);
        const peak = form.querySelector('select[name=normalizeSounds] option[value=peak]');
        const loud = form.querySelector('select[name=normalizeSounds] option[value=loudness]');
        if (peak) peak.textContent = `Peak to ${fmtDb(adv.peak)} dB (best for short hits, clicks, whooshes)`;
        if (loud) loud.textContent = `Loudness to ${fmtDb(adv.lufs)} LUFS (best for longer sounds and ambiences)`;
    }
    const fmtDb = v => String(v).replace('-', '−');
    $('#soundReset').addEventListener('click', () => {
        for (const el of form.querySelectorAll('[name^="sa."]')) el.value = String(SOUND_DEFAULTS[el.name.slice(3)]);
        applySettings();
    });

    // Settings → Appearance: only non-default choices set a CSS variable, so the stock look is untouched.
    let paintedVars = [];
    function paintAppearance() {
        const A = window.StockAppearance;
        if (!A) return;
        const { vars, playhead } = A.appearance(state.settings);
        const root = document.documentElement;
        for (const k of paintedVars) if (!(k in vars)) root.style.removeProperty(k);
        for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
        paintedVars = Object.keys(vars);
        if (playhead === 'line') delete root.dataset.ph; else root.dataset.ph = playhead;
    }
    // Appearance pickers: preset swatches and preview cards. The hidden input/select with the same name stays the saved value.
    const CHOICE_LABEL = { current: 'Current', rail: 'Group rail', inline: 'Inline', charcoal: 'Charcoal', warm: 'Warm black', slate: 'Cool slate', line: 'Line', glow: 'Glow', capsule: 'Capsule' };
    function paintChoices() {
        const A = window.StockAppearance;
        if (!A) return;
        for (const box of form.querySelectorAll('[data-choices]')) {
            const name = box.dataset.choices, input = form.elements[name], swatch = !A.CHOICES[name];
            if (swatch && input.value) input.value = A.nearestPreset(input.value); // an old custom colour shows as its nearest preset
            const items = swatch ? (name === 'playheadColor' ? ['', ...A.PRESETS] : A.PRESETS) : A.CHOICES[name];
            box.replaceChildren(...items.map(v => {
                const label = swatch ? (v || 'Match main colour') : CHOICE_LABEL[v];
                const b = h('button', { type: 'button', class: swatch ? 'swatch' + (v ? '' : ' none') : 'preview-card', role: 'radio', title: label, 'aria-label': label, 'aria-checked': String(input.value === v) });
                if (swatch) { if (v) b.style.background = v; } else b.innerHTML = A.preview(name, v) + `<span>${label}</span>`;
                b.addEventListener('click', () => { input.value = v; paintChoices(); input.dispatchEvent(new Event('change', { bubbles: true })); });
                return b;
            }));
        }
    }
    $('#appearanceReset').addEventListener('click', async () => {
        try { state.settings = await api.saveSettings({ ...window.StockAppearance.DEFAULTS }); } catch (e) { toast(e.message, 'err'); return; }
        flashSaved();
        fillSettings();
    });

    function paintHelp() {
        document.documentElement.classList.toggle('hide-help', !!state.settings.hideHelp);
        document.documentElement.classList.toggle('dev-mode', devOn());
        window.StockHelp?.sync();
    }
    // Live zoom factor from the main process (Electron page zoom, chunk 48).
    function paintUiScaleNow() { const el = document.getElementById('uiScaleNow'); if (el) el.textContent = state.uiScale ? 'Now ' + Math.round(state.uiScale * 100) + '%' : ''; }
    api.onUiScale?.(f => { state.uiScale = f; paintUiScaleNow(); });

    function fillSettings() {
        const s = state.settings;
        paintHelp(); paintAppearance();
        paintShortcuts();
        paintKeys();
        for (const el of form.elements) {
            if (!el.name || !(el.name in s)) continue;
            if (el.name === 'devMode') { el.checked = devOn(); continue; }
            if (el.type === 'checkbox') el.checked = !!s[el.name];
            else el.value = s[el.name] ?? '';
        }
        paintChoices();
        paintSoundAdvanced();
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
        countKnown();
        paintBins();
        status($('#fsState'), s.freesoundToken ? true : null, s.freesoundToken ? 'Logged in: original files are on' : 'Not logged in (you get high-quality MP3s)');
        $('#fsLogin').textContent = s.freesoundToken ? 'Log out' : 'Log in to Freesound';
        paintTools();
        paintAi();
    }

    // ---------- Settings → AI ----------
    const AI_KEYS = { anthropic: 'https://console.anthropic.com/settings/keys', openai: 'https://platform.openai.com/api-keys', gemini: 'https://aistudio.google.com/apikey', deepseek: 'https://platform.deepseek.com/api_keys' };
    const AI_LOCAL = { ollama: ['http://localhost:11434/v1', 'https://ollama.com/download'], lmstudio: ['http://localhost:1234/v1', 'https://lmstudio.ai/'] };
    let aiInfo = { on: false };
    const AI_NAMES = { anthropic: 'Claude (Anthropic)', openai: 'OpenAI', gemini: 'Google Gemini', deepseek: 'DeepSeek', ollama: 'Ollama (on this computer)', lmstudio: 'LM Studio (on this computer)' };
    const aiCards = {};
    // One card per AI, each with its own key, model and Test; the one used for tagging is picked under Tag with.
    function buildAiCards() {
        for (const id of Object.keys(AI_NAMES)) {
            const local = !!AI_LOCAL[id];
            const key = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false' });
            const server = h('input', { autocomplete: 'off', spellcheck: 'false', placeholder: (AI_LOCAL[id] || [])[0] || '' });
            const pick = h('select', {});
            const model = h('input', { autocomplete: 'off', spellcheck: 'false', placeholder: 'Model name', hidden: true });
            // Options: the saved model, then the ranked ones from Test, then "Other…" to type one the provider does not list.
            let ranked = [];
            const fillPick = (value) => {
                ranked = StockAiPick.rank(id, (state.settings.aiModelLists || {})[id]); // the last Test's list
                const ids = ranked.map(m => m.id);
                if (value && !ids.includes(value)) ranked = [{ id: value, recommended: false }, ...ranked];
                pick.replaceChildren(
                    ...(ranked.length ? ranked.map(m => h('option', { value: m.id, text: m.recommended ? `${m.id}  (Recommended)` : m.id }))
                        : [h('option', { value: '', text: 'Test the connection to list models', disabled: true })]),
                    h('option', { value: '__other', text: 'Other…' }));
                pick.value = value;
                if (pick.selectedIndex < 0) pick.selectedIndex = 0;
            };
            fillPick('');
            const out = h('span', { class: 'status' });
            const badge = h('span', { class: 'ai-active', text: 'In use', hidden: true });
            key.addEventListener('change', () => saveAiField(id, 'aiKeys', key.value));
            server.addEventListener('change', () => saveAiField(id, 'aiServers', server.value));
            pick.addEventListener('change', () => {
                model.hidden = pick.value !== '__other';
                if (!model.hidden) model.focus(); else if (pick.value) saveAiField(id, 'aiModels', pick.value);
            });
            model.addEventListener('change', () => { if (model.value.trim()) saveAiField(id, 'aiModels', model.value); });
            const test = h('button', { class: 'btn', type: 'button', text: 'Test', onclick: async () => {
                await applying;
                status(out, null, 'Checking…');
                try {
                    const r = await api.aiTest(id);
                    state.settings.aiModelLists = { ...(state.settings.aiModelLists || {}), [id]: r.models };
                    const saved = (state.settings.aiModels || {})[id] || '';
                    fillPick(saved || (StockAiPick.rank(id, r.models)[0] || {}).id || '');
                    if (!saved && ranked[0]) await saveAiField(id, 'aiModels', ranked[0].id);
                    status(out, true, r.models.length ? `✓ Works · ${r.models.length} models` : '✓ Works, but it has no models yet');
                } catch (e) { status(out, false, `✗ ${e.message}`); }
            } });
            const link = h('a', { class: 'key-get', 'data-href': AI_KEYS[id] || (AI_LOCAL[id] || [])[1] || '', text: local ? 'Download it' : 'Get a key' });
            const card = h('div', { class: 'ai-card' },
                h('div', { class: 'ai-card-head' }, h('strong', { text: AI_NAMES[id] }), badge),
                local ? h('label', { text: 'Server address ' }, server) : h('label', {}, 'API key ', link, key),
                local ? h('p', { class: 'muted small' }, 'Needs no key. ', link) : null,
                h('label', { text: 'Model ' }, pick, model),
                h('div', { class: 'row' }, test, out));
            aiCards[id] = { key, server, model, pick, fillPick, out, badge };
            $('#aiConnList').append(card);
        }
    }
    // What the chosen "Tag with" option means (the options themselves stay short).
    const AI_ENGINE_HINT = {
        local: 'Free, private, works offline. About 300 MB to download once.',
        hybrid: 'Cheap: only pictures the local model is unsure about are sent to your AI.',
        provider: 'Pictures are sent to your AI; sounds are tagged from their names only.'
    };
    function paintEngineHint() {
        $('#aiEngineHint').textContent = AI_ENGINE_HINT[form.elements.aiEngine.value] || '';
    }
    function paintAi() {
        const s = state.settings;
        const p = s.aiProvider || '';
        if (!Object.keys(aiCards).length) buildAiCards();
        $('#aiProviderRow').hidden = s.aiEngine === 'local';
        paintEngineHint();
        for (const [id, c] of Object.entries(aiCards)) {
            if (document.activeElement !== c.key) c.key.value = (s.aiKeys || {})[id] || '';
            if (document.activeElement !== c.server) c.server.value = (s.aiServers || {})[id] || '';
            if (document.activeElement !== c.model && document.activeElement !== c.pick) {
                const saved = (s.aiModels || {})[id] || '';
                c.model.value = saved;
                if (c.pick.value !== saved || (saved && c.pick.value === '__other')) { c.fillPick(saved); c.model.hidden = true; }
            }
            c.badge.hidden = id !== p;
        }
        $('#aiAskBox').hidden = !p;
        paintAiStatus();
    }
    async function saveAiField(p, field, value) {
        const patch = { [field]: { ...(state.settings[field] || {}), [p]: value.trim() } };
        const modelChanged = field === 'aiModels' && p === state.settings.aiProvider && (state.settings.aiModels || {})[p] !== value.trim();
        try { state.settings = await api.saveSettings(patch); flashSaved(); if (modelChanged) { aiPending = true; if (state.settings.aiEngine === 'provider') aiSwapped = true; } } catch (e) { toast(e.message, 'err'); }
    }
    // ---------- Ask AI (Settings → AI): answers and proposals; a proposal only happens on its Confirm ----------
    const askLog = $('#aiAskLog');
    let asking = false;
    function askLine(cls, text) {
        const el = h('div', { class: `ask-msg ${cls}`, text });
        askLog.append(el);
        askLog.scrollTop = askLog.scrollHeight;
        return el;
    }
    function proposalCard(p) {
        const card = h('div', { class: 'ask-prop' });
        const thumbs = (p.items || []).slice(0, 12).map(i => i.thumb ? h('img', { src: i.thumb, alt: '', title: i.title, loading: 'lazy' }) : h('span', { class: 'ask-chip', text: i.title }));
        const note = h('span', { class: 'status' });
        const done = (ok, text) => { card.classList.add('done'); status(note, ok, text); card.querySelectorAll('button').forEach(b => { b.disabled = true; }); };
        const yes = h('button', { class: 'btn primary', type: 'button', text: p.type === 'open_key_page' ? 'Open' : p.type === 'set_search' ? 'Search' : 'Confirm', onclick: async () => {
            try {
                const r = await api.aiApply(p.id);
                state.collections = r.collections || state.collections;
                if (r.settings) { state.settings = r.settings; buildTabs(); syncControls(); fillSettings(); }
                done(true, `✓ ${r.note}`);
                if (p.type === 'set_search') runAskSearch(p);
                else if (r.regrouped) { leavePlaylistView(); if (state.site === 'folders') runSearch(true); }
                else if (state.site === 'collections') paintCollBar();
            } catch (e) { done(false, `✗ ${e.message}`); }
        } });
        const no = h('button', { class: 'btn ghost', type: 'button', text: 'No', onclick: () => { api.aiDismiss(p.id).catch(() => {}); done(null, 'Skipped'); } });
        card.append(h('div', { class: 'ask-sum', text: p.summary }), p.note ? h('div', { class: 'muted', style: 'font-size:12px', text: p.note }) : '', thumbs.length ? h('div', { class: 'ask-thumbs' }, ...thumbs) : '', h('div', { class: 'row' }, yes, no, note));
        return card;
    }
    function runAskSearch(p) {
        $('#settings').close();
        if (p.site === 'all') state.site = 'all';
        else if (p.site && siteUsable(p.site)) state.site = p.site;
        const kinds = siteKinds(state.site);
        state.kind = kinds.includes(p.kind) ? p.kind : (kinds.includes(state.kind) ? state.kind : kinds[0]);
        state.query = p.query || '';
        $('#q').value = state.query;
        savePrefs();
        syncControls();
        runSearch(true);
    }
    async function sendAsk() {
        const input = $('#aiAskInput');
        const text = input.value.trim();
        if (!text || asking) return;
        asking = true;
        input.value = '';
        askLine('me', text);
        const reply = askLine('ai', 'Thinking…');
        $('#aiAskSend').disabled = true;
        try {
            await applying;
            const r = await api.aiAsk(text);
            reply.textContent = r.text || (r.proposals.length ? 'Here is what I propose:' : 'Done.');
            for (const p of r.proposals) askLog.append(proposalCard(p));
        } catch (e) {
            reply.textContent = `✗ ${e.message}`;
            reply.classList.add('bad');
        } finally {
            asking = false;
            $('#aiAskSend').disabled = false;
            askLog.scrollTop = askLog.scrollHeight;
        }
    }
    $('#aiAskSend').addEventListener('click', sendAsk);
    $('#aiAskInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); sendAsk(); } });
    $('#aiAskClear').addEventListener('click', () => { askLog.replaceChildren(); api.aiAskReset().catch(() => {}); });
    $('#aiPause').addEventListener('click', () => AiTagger.setPaused(!AiTagger.isPaused()));
    $('#aiCostStart').addEventListener('click', () => AiTagger.approve());
    $('#aiCostCancel').addEventListener('click', async () => {
        await api.saveSettings({ aiTagging: false }).catch(() => {});
        state.settings.aiTagging = false;
        form.elements.aiTagging.checked = false;
        AiTagger.settingsChanged();
    });
    $('#aiStatusPause').addEventListener('click', () => AiTagger.setPaused(!AiTagger.isPaused()));
    $('#devLogOpen').addEventListener('click', () => api.openLog().catch(e => toast(e.message, 'err')));
    $('#devReportOpen').addEventListener('click', () => api.openReport().catch(e => toast(e.message, 'err')));
    $('#aiTidy').addEventListener('click', async () => {
        try {
            const plan = await api.tagTidy(false);
            if (!plan.removed && !plan.merged) return toast('Nothing to tidy: no AI tag is used only once.', 'ok');
            toast(`${plan.removed} AI tags are used only once and ${plan.merged} are spellings of another tag. Your own tags stay.`, '', {
                label: 'Tidy now', run: async () => {
                    const r = await api.tagTidy(true);
                    rareTags = false;
                    toast(`Tidied: ${r.removed} tags removed, ${r.merged} merged.`, 'ok');
                    runSearch(true);
                },
            });
        } catch (e) { toast(e.message, 'err'); }
    });
    $('#aiRetagAll').addEventListener('click', async () => {
        try {
            await api.aiRetagAll();
            for (const it of state.items) if ((it.aiTags || []).some(t => t.ai)) setTags(it.key, it.aiTags.filter(t => !t.ai));
            AiTagger.poke();
            toast('The old AI tags are gone and everything is tagged again in the background. Your own tags stay.');
        } catch (e) { toast(e.message, 'err'); }
    });

    // The status line (Settings → AI) and the small chip at the bottom while tagging runs.
    function paintAiStatus() {
        const i = aiInfo;
        const c = i.counts;
        const left = c ? c.total - c.done : 0;
        let text = '';
        if (!i.on) text = 'Tagging is off';
        else if (i.confirm) text = 'Waiting for your OK (see below)';
        else if (i.note) text = i.note;
        else if (!c) text = 'Starting…';
        else if (!left) text = `All ${c.total} files are tagged`;
        else text = `${i.paused ? 'Paused' : 'Tagging'}: ${c.done} of ${c.total} done${i.paused ? '' : ' (while you’re not using the panel)'}`;
        status($('#aiState'), i.on && c && !left && !i.note ? true : i.note && !/^Downloading/.test(i.note) ? false : null, text);
        const sp = state.settings.aiSpend || {};
        $('#aiSpendNote').textContent = sp.input || sp.output ? `${Math.round((sp.input + sp.output) / 1000).toLocaleString('en-US')} thousand used this month` : '';
        $('#aiCost').hidden = !(i.on && i.confirm);
        if (i.confirm) {
            $('#aiCostText').textContent = i.confirm.line;
            $('#aiCostStart').textContent = i.confirm.price ? `Start · ${i.confirm.price}` : 'Start';
        }
        $('#aiPause').hidden = !i.on;
        $('#aiPause').textContent = i.paused ? 'Resume' : 'Pause';
        $('#aiRetagAll').hidden = !i.on;
        $('#aiTidy').hidden = !i.on;
        const busy = i.on && (i.running || /^Downloading/.test(i.note || '')) && !i.paused;
        $('#aiStatus').hidden = !(busy || (i.on && i.paused && left));
        $('#aiStatusText').textContent = /^Downloading/.test(i.note || '') ? i.note : i.paused ? `AI tags paused: ${left} left` : `AI tagging: ${c ? `${c.done} of ${c.total}` : '…'}`;
        $('#aiStatusPause').textContent = i.paused ? 'Resume' : 'Pause';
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
            $('#ytdlpInstall').hidden = !!t.ytdlp.ok;
        } catch (e) {
            status($('#ffmpegState'), false, e.message);
        }
    }

    // Installs yt-dlp (never over an existing one), then refreshes both places that show it.
    async function installYtdlp(btn) {
        btn.disabled = true; btn.textContent = 'Installing…';
        try {
            const r = await api.installYtdlp();
            toast(r.found ? `yt-dlp is already installed (version ${r.version}).` : 'yt-dlp installed. New terminals can use it too.');
        } catch (e) { toast(e.message, 'err'); }
        btn.disabled = false; btn.textContent = 'Install yt-dlp';
        paintTools();
        welcomeTools = await api.toolStatus().catch(() => welcomeTools); paintWelcomeSites();
    }
    $('#ytdlpInstall').addEventListener('click', e => installYtdlp(e.currentTarget));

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
        ['Video & photos', ['pexels', 'pixabay', 'unsplash', 'flickr', 'nasa', 'youtube']],
        ['Sound & music', ['freesound', 'jamendo', 'archive', 'openverse']],
        ['GIFs', ['giphy', 'klipy']],
        ['Textures & art', ['polyhaven', 'ambientcg', 'met', 'cleveland', 'smithsonian', 'wikimedia']],
        ['Paid (your own account)', ['shutterstock']],
        ['Your files', ['folders']],
    ];
    // One line under each key field: what to copy from the site's page.
    const KEY_HINT = {
        pexels: 'Sign up, fill in the short form, then copy your API key.',
        pixabay: 'Log in; your key is shown on that page under “key (required)”.',
        freesound: 'Log in, apply for a key, then copy the “Client secret / Api key”.',
        unsplash: 'Create an app, then copy its “Access Key”.',
        youtube: 'Make a Google Cloud API key and switch on “YouTube Data API v3” for it.',
        jamendo: 'Create an app, then copy its “Client ID”.',
        giphy: 'Create an “API” app, then copy its key.',
        klipy: 'Create an app in the partner panel, then copy its key.',
        flickr: 'Apply for a non-commercial key, then copy the “Key”. Commercial use needs Flickr’s approval.',
        smithsonian: 'Sign up for a free api.data.gov key; it arrives by email.',
        shutterstock: 'Create an app in your Shutterstock developer account, generate a token with the licenses.create and purchases.view scopes, and paste it. Searching and previews are free; each download is licensed on your own API plan and costs money.',
        lastfm: 'Create an API account, then copy your API key (not the shared secret). Optional — without it, music moods fall back to MusicBrainz and TheAudioDB.',
    };
    // Key sites by what they offer (Settings and the welcome step share this). The recommended ones are free,
    // instant and need no approval; they lead their group and carry a tag.
    const KEY_GROUPS = [
        ['Video & photos', ['pixabay', 'youtube', 'pexels', 'unsplash', 'flickr', 'smithsonian']],
        ['Sound & music', ['freesound', 'jamendo']],
        ['GIFs', ['giphy', 'klipy']],
        ['Paid (your own account)', ['shutterstock']],
    ];
    const KEY_RECOMMENDED = new Set(['youtube', 'pixabay', 'freesound', 'giphy']);
    const recTag = name => KEY_RECOMMENDED.has(name) ? h('span', { class: 'rec', text: 'Recommended' }) : null;
    // Sites with keys, grouped; a group starts open when it holds a recommended site or one still without a key.
    function keyGroupBlocks(items, nameOf, rowOf, hasKey) {
        const by = new Map(items.map(x => [nameOf(x), x]));
        const listed = new Set(KEY_GROUPS.flatMap(([, n]) => n));
        const groups = [...KEY_GROUPS, ['More', [...by.keys()].filter(n => !listed.has(n))]];
        return groups.map(([title, names]) => {
            const rows = names.filter(n => by.has(n)).map(n => by.get(n));
            if (!rows.length) return null;
            const open = rows.some(x => KEY_RECOMMENDED.has(nameOf(x)) && !hasKey(x));
            const left = rows.filter(x => !hasKey(x)).length;
            return h('details', { class: 'kgrp', open }, h('summary', {}, h('span', { text: title }),
                h('small', { text: `${rows.length} site${rows.length > 1 ? 's' : ''}${left ? '' : ' · all set'}${rows.some(x => KEY_RECOMMENDED.has(nameOf(x)) && !hasKey(x)) ? ' · has recommended' : ''}` })),
                h('div', { class: 'kgrp-rows' }, ...rows.map(rowOf)));
        }).filter(Boolean);
    }
    const keyResults = new Map(); // site -> { ok, text } of the last check, so it survives redrawing
    const keyTested = new Map();  // site -> the value last checked

    function paintSites() {
        const notInAll = state.settings.notInAll || [];
        const listed = new Set(SITE_GROUPS.flatMap(([, names]) => names));
        const groups = [...SITE_GROUPS, ['Other', state.sources.map(x => x.name).filter(n => !listed.has(n))]];
        const rows = [];
        for (const [title, names] of groups) {
            const srcs = names.map(n => state.sources.find(x => x.name === n)).filter(Boolean);
            if (!srcs.length) continue;
            // The group heading carries the column names, so each block reads on its own.
            rows.push(h('div', { class: 'site-group' }, h('span', { text: title }), h('span', { text: 'On' }), h('span', { text: 'In All' })));
            for (const src of srcs) {
                // A site that needs a key you haven't added is shown but greyed out: it can't be
                // used until its key is in place, so its toggles are disabled.
                const needKey = src.needsKey && !(state.settings[src.keySetting] || '').trim();
                const what = SITE_WHAT[src.name] || '';
                rows.push(h('div', { class: 'site-row' + (needKey ? ' needs-key' : '') },
                    h('span', {}, src.label, ' ', h('span', { class: 'what', text: needKey ? (what ? `${what} · needs a key` : 'needs a key') : what })),
                    h('input', { type: 'checkbox', 'data-on': src.name, checked: siteOn(src.name), disabled: needKey, 'aria-label': `${src.label} on` }),
                    h('input', { type: 'checkbox', 'data-all': src.name, checked: !notInAll.includes(src.name), disabled: needKey, 'aria-label': `${src.label} in All` })));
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
                h('div', { class: 'key-head' },
                    h('span', { class: 'key-name' }, src.label, ' ', recTag(src.name), ' ', h('span', { class: 'what', text: SITE_WHAT[src.name] || '' })),
                    src.keyUrl ? h('a', { class: 'key-get', 'data-href': src.keyUrl, title: `Opens ${src.label}'s sign-up page in your browser` }, src.paid ? 'Get a token' : 'Get a free key', icon('link')) : null),
                KEY_HINT[src.name] ? h('span', { class: 'muted small key-hint', text: KEY_HINT[src.name] }) : null,
                h('label', { class: 'key-field', 'aria-label': `${src.label} key` },
                    h('input', { name: src.keySetting, type: 'password', autocomplete: 'off', spellcheck: 'false', value: s[src.keySetting] || '' })),
                out);
        };
        const hasKey = x => !!(s[x.keySetting] || '').trim();
        // Last.fm isn't a search site: its key only fills in music moods, so it sits in its own group.
        const lastfm = { name: 'lastfm', label: 'Last.fm', keySetting: 'lastfmKey', keyUrl: 'https://www.last.fm/api/account/create', paid: false };
        $('#keyRows').replaceChildren(
            h('p', { class: 'muted small', text: 'Short on time? The sites tagged Recommended are free, instant and cover most projects. A site switches on as soon as its key works.' }),
            ...keyGroupBlocks(keyed, x => x.name, row, hasKey),
            h('div', { class: 'key-group' }, h('h4', { text: 'Music moods' }), row(lastfm)));
    }

    // The key check Settings and the welcome flow share: test, remember the result, switch a newly working site on.
    async function runKeyTest(site, value, wasMissing) {
        const src = state.sources.find(x => x.name === site);
        let r;
        try { r = await api.testKey(site, value); } catch (err) { r = { ok: false, message: err.message }; }
        if (keyTested.get(site) !== value) return null;
        const res = { ok: r.ok, text: r.ok ? '✓ Works' : `✗ ${r.message}` };
        keyResults.set(site, res);
        if (r.ok && wasMissing && src && !siteOn(site)) {
            // A new key that works: the site is wanted, so switch it on.
            state.settings = await api.saveSettings({ disabledSources: (state.settings.disabledSources || []).filter(n => n !== site) });
            toast(`${SITE_LABEL[site] || site} is on now.`, 'ok');
            syncControls();
            runSearch(true);
        }
        return res;
    }

    // ---------- welcome flow: sites step ----------
    const welcomeIco = label => h('div', { class: 'ico', text: (label || '?')[0] });
    function welcomeBadge(kind, text) { return h('span', { class: 'wst' + (kind ? ' ' + kind : ''), text }); }
    function welcomeHelp(site, label) {
        const how = Welcome.keyHowTo(site);
        if (!how) return null;
        const src = state.sources.find(x => x.name === site);
        const url = (src && src.keyUrl) || how.url;
        return h('span', { class: 'whelp' },
            h('button', { class: 'q', type: 'button', 'aria-label': `How to get your ${label} key` }, '?'),
            h('span', { class: 'pop' }, h('div', {}, h('div', { class: 'pt', text: `How to get your ${label} key` }),
                h('ol', {}, ...how.steps.map(t => h('li', { text: t }))),
                h('a', { 'data-href': url }, `Open ${new URL(url).hostname.replace(/^www\./, '')} ↗`))));
    }
    function paintWelcomeChips() {
        const v = Welcome.replayView({ settings: state.settings, sources: state.sources, keyResults, tools: welcomeTools });
        const chip = (ok, text) => h('span', { class: 'chip' + (ok ? '' : ' warn'), text });
        $('#welcomeChips').replaceChildren(
            ...(state.inResolve ? [chip(!!state.resolve.project, state.resolve.project ? 'Resolve project open' : 'No Resolve project open')] : []),
            chip(!!(welcomeTools.ffmpeg && welcomeTools.ffmpeg.ok), welcomeTools.ffmpeg && welcomeTools.ffmpeg.ok ? 'ffmpeg found' : 'ffmpeg not found'),
            chip(v.ytdlp.found, v.ytdlp.found ? 'yt-dlp found' : 'yt-dlp not found'));
    }
    function paintWelcomeSites() {
        const v = Welcome.replayView({ settings: state.settings, sources: state.sources, keyResults, tools: welcomeTools });
        $('#welcomeFree').replaceChildren(...v.free.filter(s => s.name !== 'youtube').map(s => h('label', { class: 'row' }, welcomeIco(s.label),
            h('div', { class: 't' }, h('b', { text: s.label }), h('span', { text: SITE_WHAT[s.name] || '' })),
            welcomeBadge(s.on ? 'on' : '', s.on ? 'Included' : 'Off'),
            h('input', { type: 'checkbox', checked: s.on, 'aria-label': `${s.label} on`, onchange: async e => {
                const off = (state.settings.disabledSources || []).filter(n => n !== s.name);
                try { state.settings = await api.saveSettings({ disabledSources: e.target.checked ? off : [...off, s.name] }); } catch (err) { toast(err.message, 'err'); }
                setWelcomeBadge(e.target.closest('.row').querySelector('.wst'), e.target.checked ? 'on' : '', e.target.checked ? 'Included' : 'Off');
                syncControls(); runSearch(true);
            } }))));
        $('#welcomeYt').replaceChildren(welcomeIco('yt-dlp'),
            h('div', { class: 't' }, h('b', { text: 'yt-dlp' }), h('span', { text: v.ytdlp.found ? `Found${v.ytdlp.version ? ' version ' + v.ytdlp.version : ''} on this computer. YouTube is ready.` : 'Not installed yet. YouTube search and downloads need this free tool. One click installs it.' })),
            v.ytdlp.found ? welcomeBadge('ok', '✓ Installed') : h('button', { class: 'btn', type: 'button', text: 'Install yt-dlp', onclick: e => installYtdlp(e.currentTarget) }));
        const wRow = k => {
            const src = state.sources.find(x => x.name === k.name);
            const out = welcomeBadge(k.test === 'works' ? 'ok' : k.test === 'fails' ? 'bad' : '', k.test === 'works' ? 'Works' : k.test === 'fails' ? "Doesn't work" : k.hasKey ? 'Key saved' : 'No key');
            const input = h('input', { class: 'key', type: 'password', placeholder: 'Paste key', autocomplete: 'off', spellcheck: 'false', 'aria-label': `${k.label} key`, value: state.settings[src.keySetting] || '' });
            const check = () => checkWelcomeKey(src, input, out);
            input.addEventListener('change', check);
            input.addEventListener('paste', () => setTimeout(check, 0));
            return h('div', { class: 'row' }, welcomeIco(k.label), h('div', { class: 't' }, h('b', {}, k.label, ' ', recTag(k.name)), h('span', { text: SITE_WHAT[k.name] || '' })), input, welcomeHelp(k.name, k.label), out);
        };
        $('#welcomeKeys').replaceChildren(
            h('p', { class: 'recnote', text: 'Short on time? The sites tagged Recommended are free, instant and cover most projects.' }),
            ...keyGroupBlocks(v.keyed, k => k.name, wRow, k => k.hasKey));
    }
    function setWelcomeBadge(out, kind, text) { out.className = 'wst' + (kind ? ' ' + kind : ''); out.textContent = text; }
    async function checkWelcomeKey(src, input, out) {
        const value = input.value.trim();
        if (keyTested.get(src.name) === value) return;
        keyTested.set(src.name, value);
        const wasMissing = !hasKey(src.name);
        try { state.settings = await api.saveSettings({ [src.keySetting]: value }); } catch (err) { toast(err.message, 'err'); return; }
        if (!value) { keyResults.delete(src.name); setWelcomeBadge(out, '', 'No key'); syncControls(); paintSites(); paintKeyReminder(); runSearch(true); return; }
        setWelcomeBadge(out, 'busy', 'Testing');
        const res = await runKeyTest(src.name, value, wasMissing);
        if (!res) return;
        setWelcomeBadge(out, res.ok ? 'ok' : 'bad', res.ok ? 'Works' : "Doesn't work");
        syncControls(); paintSites(); paintKeyReminder(); runSearch(true);
    }
    let welcomeDemo = null, welcomeTagDemo = null;
    function paintWelcomeChoice() {
        for (const r of $('#welcomeChoices').children) r.setAttribute('aria-checked', String(r.dataset.choice === welcomeChoice));
    }
    for (const r of $('#welcomeChoices').children) {
        const pick = () => { welcomeChoice = r.dataset.choice; paintWelcomeChoice(); };
        r.addEventListener('click', pick);
        r.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    }
    // The same settings as Settings → AI, saved straight away; replay shows what is there and changes nothing until edited.
    async function welcomeSave(patch) {
        try { state.settings = await api.saveSettings(patch); aiPending = true; if ('aiEngine' in patch || 'aiProvider' in patch) aiSwapped = true; } catch (err) { toast(err.message, 'err'); }
    }
    function paintWelcomeAi() {
        const s = state.settings, p = s.aiProvider || '', local = !!AI_LOCAL[p];
        const sel = h('select', { 'aria-label': 'Which AI', onchange: async e => { const v = e.target.value; await welcomeSave({ aiProvider: v, ...(v && state.settings.aiEngine === 'local' ? { aiEngine: 'provider' } : {}) }); paintWelcomeAi(); } },
            h('option', { value: '', text: 'Choose an AI…' }), ...Object.entries(AI_NAMES).map(([id, n]) => h('option', { value: id, text: n })));
        sel.value = p;
        const rows = [h('div', { class: 'row' }, h('div', { class: 't' }, h('b', { text: 'Which AI' })), sel)];
        if (p) {
            if (!Object.keys(aiCards).length) buildAiCards();
            const out = welcomeBadge('', '');
            const key = h('input', { class: 'key', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: local ? 'No key needed' : 'Paste key', disabled: local, 'aria-label': 'API key', value: (s.aiKeys || {})[p] || '' });
            const model = h('select', { 'aria-label': 'Model' });
            const saved = (s.aiModels || {})[p] || '';
            const known = StockAiPick.rank(p, (s.aiModelLists || {})[p]);
            if (saved && !known.some(m => m.id === saved)) known.unshift({ id: saved });
            if (known.length) model.append(...known.map(m => h('option', { value: m.id, text: m.recommended ? `${m.id}  (Recommended)` : m.id })));
            else model.append(h('option', { value: saved, text: saved || 'Test to list models' }));
            model.value = saved;
            model.addEventListener('change', () => saveAiField(p, 'aiModels', model.value));
            const test = async () => {
                setWelcomeBadge(out, 'busy', 'Testing');
                if (!local) await saveAiField(p, 'aiKeys', key.value);
                try {
                    const r = await api.aiTest(p), ranked = StockAiPick.rank(p, r.models), cur = (state.settings.aiModels || {})[p] || '';
                    model.replaceChildren(...ranked.map(m => h('option', { value: m.id, text: m.recommended ? `${m.id}  (Recommended)` : m.id })));
                    model.value = cur || (ranked[0] || {}).id || '';
                    if (!cur && ranked[0]) await saveAiField(p, 'aiModels', ranked[0].id);
                    setWelcomeBadge(out, 'ok', 'Works');
                } catch (err) { setWelcomeBadge(out, 'bad', "Doesn't work"); out.title = err.message; }
            };
            key.addEventListener('change', test);
            key.addEventListener('paste', () => setTimeout(test, 0));
            rows.push(h('div', { class: 'row' }, h('div', { class: 't' }, h('b', { text: local ? 'Server' : 'Key' }), h('span', { text: local ? 'Runs on this computer. Start it first.' : 'Kept on this computer, sent only to that AI.' })),
                key, h('a', { class: 'key-get', 'data-href': AI_KEYS[p] || (AI_LOCAL[p] || [])[1] || '', text: local ? 'Download' : 'Get a key' }), local ? h('button', { class: 'btn', type: 'button', text: 'Test', onclick: test }) : null, out),
                h('div', { class: 'row' }, h('div', { class: 't' }, h('b', { text: 'Model' })), model));
        }
        const budget = h('input', { type: 'number', min: 0, step: 50, placeholder: '0 = no limit', 'aria-label': 'Monthly limit in thousands of tokens', value: s.aiBudgetK || '', onchange: e => welcomeSave({ aiBudgetK: Math.max(0, Number(e.target.value) || 0) }) });
        rows.push(h('div', { class: 'row' }, h('div', { class: 't' }, h('b', { text: 'Monthly limit' }), h('span', { text: 'In thousands of tokens. About 100 pictures use 12 thousand; real use varies.' })), budget));
        $('#welcomeAi').replaceChildren(...rows);
    }
    function paintWelcomeLastfm() {
        const out = welcomeBadge('', state.settings.lastfmKey ? 'Key saved' : 'No key');
        const input = h('input', { class: 'key', type: 'password', placeholder: 'Paste key', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Last.fm key', value: state.settings.lastfmKey || '' });
        const check = async () => {
            const value = input.value.trim();
            try { state.settings = await api.saveSettings({ lastfmKey: value }); } catch (err) { toast(err.message, 'err'); return; }
            if (!value) return setWelcomeBadge(out, '', 'No key');
            setWelcomeBadge(out, 'busy', 'Testing');
            let r; try { r = await api.testKey('lastfm', value); } catch (err) { r = { ok: false }; }
            setWelcomeBadge(out, r.ok ? 'ok' : 'bad', r.ok ? 'Works' : "Doesn't work");
        };
        input.addEventListener('change', check);
        input.addEventListener('paste', () => setTimeout(check, 0));
        $('#welcomeLastfm').replaceChildren(h('div', { class: 'row' }, welcomeIco('Last.fm'), h('div', { class: 't' }, h('b', { text: 'Last.fm' }), h('span', { text: 'Music tags and moods. Free.' })), input, welcomeHelp('lastfm', 'Last.fm'), out));
    }
    function paintWelcomeTagging() {
        for (const el of $('#welcomeStep-tagging').querySelectorAll('[name]')) {
            const v = state.settings[el.name];
            if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
        }
    }
    $('#welcomeStep-tagging').addEventListener('change', e => {
        const el = e.target;
        if (el.name) welcomeSave({ [el.name]: el.type === 'checkbox' ? el.checked : el.value });
    });
    function runWelcomeDemo(k) { (welcomeDemo ||= Welcome.createDemo($('#welcomeScene'), $('#welcomeStep-searching'))).run(k); }
    function stopWelcomeDemo() { if (welcomeDemo) welcomeDemo.stop(); if (welcomeTagDemo) welcomeTagDemo.stop(); }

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
        const src = state.sources.find(x => x.name === site);
        const wasMissing = !(state.settings[src ? src.keySetting : 'lastfmKey'] || '').trim();
        await applySettings();
        const res = await runKeyTest(site, value, wasMissing);
        if (!res) return; // changed again meanwhile
        status(out, res.ok, res.text);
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
    // A reminder above the results while sites wait for a key, until "Don't remind me again".
    // One notice at a time: errors and the YouTube bot check first, then the first-run checklist, the update,
    // the key reminder, and last the "also searching X needs a key" hint. Every notice can be closed with ×;
    // closing one shows the next.
    const noticeRank = n => n.hasAttribute('data-bot') ? 0
        : n.closest('#notices') && !n.classList.contains('soft') ? 1
        : n.closest('#updateNotice') ? 3 : n.closest('#resolveNotice') ? 4 : n.closest('#keyReminder') ? 5 : 6;
    function arbitrateNotices() {
        const all = [...document.querySelectorAll('#noticeSlot .notice')].sort((a, b) => noticeRank(a) - noticeRank(b));
        all.forEach((n, i) => {
            n.hidden = i > 0;
            if (!n.querySelector(':scope > .notice-x')) n.append(h('button', { class: 'btn icon ghost notice-x', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => n.remove() }, icon('close')));
        });
    }
    new MutationObserver(arbitrateNotices).observe($('#noticeSlot'), { childList: true, subtree: true });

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

    // Recognised yt-dlp downloads per folder; filled in after a scan, so the lists paint at once.
    let knownCounts = {};
    const FOLDER_TYPES = [['auto', 'Auto'], ['sound', 'Sound effects'], ['music', 'Music'], ['video', 'Video'], ['image', 'Images']];
    const FOLDER_TYPE_TIP = 'What this folder holds: everything in it is shown and imported as that type. Music folders show their albums; series with season folders are found in Auto and Video folders.';

    // typed: the folder's type can be picked (Your folders, not Already downloaded).
    function folderRows(list, remove, typed = false) {
        const types = state.settings.folderTypes || {};
        return list.length ? list.map(f => h('div', { class: `folder-row${typed ? ' typed' : ' plain'}` },
            h('code', { text: f }),
            typed ? h('select', { class: 'folder-type', title: FOLDER_TYPE_TIP, 'aria-label': `What ${f} holds`, onchange: e => setFolderType(f, e.target.value) },
                ...FOLDER_TYPES.map(([v, label]) => h('option', { value: v, text: label, selected: (types[f] || 'auto') === v }))) : null,
            h('span', { class: 'muted small', text: knownCounts[f] ? `${knownCounts[f]} recognised` : '' }),
            h('button', { class: 'btn icon', type: 'button', title: 'Remove', 'aria-label': `Remove ${f}`, onclick: () => remove(f) }, icon('close'))))
            : [h('span', { class: 'muted small', text: 'None yet.' })];
    }

    function paintFolders() {
        $('#folderList').replaceChildren(...folderRows(state.settings.localFolders || [], removeFolder, true));
        $('#knownList').replaceChildren(...folderRows(state.settings.youtubeFolders || [], removeKnownFolder));
        $('#excludeList').replaceChildren(...folderRows(state.settings.scanExclude || [], removeExclude));
    }

    async function saveExclude(list) {
        state.settings = await api.saveSettings({ scanExclude: list });
        paintFolders();
        runSearch(true);
    }
    async function addExclude() {
        const input = $('#excludeInput');
        const v = input.value.trim();
        if (!v) return;
        const list = state.settings.scanExclude || [];
        if (list.some(x => x.toLowerCase() === v.toLowerCase())) { toast('Already in the list.'); return; }
        try { await saveExclude([...list, v]); input.value = ''; } catch (e) { toast(e.message, 'err'); }
    }
    async function removeExclude(f) {
        try { await saveExclude((state.settings.scanExclude || []).filter(x => x !== f)); } catch (e) { toast(e.message, 'err'); }
    }

    async function countKnown() {
        knownCounts = await api.knownDownloads().catch(() => knownCounts);
        const n = knownCounts.unmatchedFreesound || 0;
        const note = $('#freesoundNote');
        if (note) { note.textContent = n ? `${n} look like Freesound files but did not match; not linked.` : ''; note.hidden = !n; }
        paintFolders();
    }

    async function addKnownFolder() {
        try {
            const before = (state.settings.youtubeFolders || []).length;
            const { folderNote, ...next } = await api.addKnownFolder();
            state.settings = next;
            paintFolders();
            const added = (state.settings.youtubeFolders || []).length - before;
            if (added > 0) { await countKnown(); runSearch(true); }
            if (folderNote) toast(folderNote);
        } catch (e) { toast(e.message, 'err'); }
    }

    async function removeKnownFolder(f) {
        try {
            state.settings = await api.saveSettings({ youtubeFolders: (state.settings.youtubeFolders || []).filter(x => x !== f) });
            paintFolders();
            runSearch(true);
        } catch (e) { toast(e.message, 'err'); }
    }

    async function addFolder() {
        try {
            const before = (state.settings.localFolders || []).length;
            const { folderNote, ...next } = await api.addLocalFolder();
            state.settings = next;
            paintFolders();
            if ($('#welcomeDlg').open) paintWelcomeFolders();
            const added = (state.settings.localFolders || []).length - before;
            if (added > 0) {
                syncControls(); runSearch(true);
                const msg = added === 1 ? 'Folder added.' : `${added} folders added.`;
                toast(folderNote ? `${msg} ${folderNote}` : msg, 'ok');
            } else if (folderNote) toast(folderNote);
        } catch (e) { toast(e.message, 'err'); }
    }

    async function setFolderType(f, type) {
        try {
            const types = { ...(state.settings.folderTypes || {}) };
            if (type === 'auto') delete types[f]; else types[f] = type;
            state.settings = await api.saveSettings({ folderTypes: types });
            if (state.site === 'folders') runSearch(true);
        } catch (e) { toast(e.message, 'err'); }
    }

    async function removeFolder(f) {
        try {
            const types = { ...(state.settings.folderTypes || {}) };
            delete types[f];
            state.settings = await api.saveSettings({ localFolders: (state.settings.localFolders || []).filter(x => x !== f), folderTypes: types });
            paintFolders();
            runSearch(true);
        } catch (e) { toast(e.message, 'err'); }
    }
    $('#folderAdd').addEventListener('click', addFolder);
    $('#knownAdd').addEventListener('click', addKnownFolder);
    $('#excludeAdd').addEventListener('click', addExclude);
    $('#excludePick').addEventListener('click', async () => {
        try {
            state.settings = await api.addExcludeFolder();
            paintFolders(); runSearch(true);
        } catch (e) { toast(e.message, 'err'); }
    });
    async function healthCheck() {
        const dlg = $('#healthDlg'), body = $('#healthBody');
        body.replaceChildren(h('p', {}, 'Checking…'));
        if (!dlg.open) dlg.showModal();
        let r;
        try { r = await api.healthScan(); } catch (e) { body.replaceChildren(h('p', {}, e.message)); return; }
        const rows = [];
        const group = (text, buttons) => rows.push(h('div', { class: 'set-row' }, h('p', {}, text), h('div', { class: 'set-actions' }, ...buttons)));
        const fix = (label, opts) => h('button', { class: 'btn', type: 'button', onclick: async () => {
            try {
                const out = await api.healthFix(opts);
                if (out.canceled) return;
                toast(`${out.done} done${out.failed ? `, ${out.failed} not found` : ''}.`, out.failed ? '' : 'ok');
                healthCheck(); runSearch(true);
            } catch (e) { toast(e.message, 'err'); }
        } }, label);
        const n = (c, one, many) => `${c} ${c === 1 ? one : many}`;
        if (r.missing.length) {
            const keys = r.missing.map(m => m.key);
            group(`${n(r.missing.length, 'file is', 'files are')} missing: ${r.missing.slice(0, 3).map(m => m.title).join(', ')}${r.missing.length > 3 ? '…' : ''}`,
                [fix('Find them in a folder…', { action: 'relink', keys }), fix('Download again', { action: 'redownload', keys }), fix('Remove from library', { action: 'remove', keys })]);
        }
        for (const o of r.offline) {
            group(`${o.root} seems to be offline: ${n(o.keys.length, 'file', 'files')}. Reconnect it, or point to where the files are now.`,
                [fix('Find them in a folder…', { action: 'relink', keys: o.keys }), fix('Remove from library', { action: 'remove', keys: o.keys })]);
        }
        if (r.poolBroken.length) {
            group(`${n(r.poolBroken.length, 'Media Pool clip points', 'Media Pool clips point')} to a file that moved: ${r.poolBroken.slice(0, 3).map(p => p.name).join(', ')}${r.poolBroken.length > 3 ? '…' : ''}`,
                [fix('Relink to a folder…', { action: 'relinkPool', paths: r.poolBroken.map(p => p.path) })]);
        }
        body.replaceChildren(...(rows.length ? rows : [h('p', {}, 'Everything looks fine: no missing files, offline drives or broken links.')]));
    }
    // Find duplicates: shows groups side by side; nothing moves until the group's own confirm.
    async function dupCheck() {
        const dlg = $('#dupDlg'), body = $('#dupBody');
        body.replaceChildren(h('p', {}, 'Looking for duplicates… this can take a while the first time.'));
        if (!dlg.open) dlg.showModal();
        let r;
        try { r = await api.dupScan(); } catch (e) { body.replaceChildren(h('p', {}, e.message)); return; }
        const size = b => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
        const picks = {};
        const rows = r.groups.map(g => {
            picks[g.id] = { keep: g.suggest.keep, remove: [...g.suggest.remove] };
            const act = h('div', { class: 'set-actions' });
            const paint = () => {
                const p = picks[g.id];
                const gone = g.copies.filter(c => p.keep && c.key !== p.keep && !c.used.length);
                const bytes = gone.reduce((n, c) => n + c.bytes, 0);
                const doIt = h('button', { class: 'btn', type: 'button', disabled: !gone.length, onclick: () => {
                    const ok = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
                        try {
                            const out = await api.dupApply({ groupId: g.id, keep: p.keep, remove: gone.map(c => c.key) });
                            toast(`Moved ${out.removed} to the Recycle Bin (${size(out.bytes)}).`, 'ok');
                            dupCheck(); runSearch(true);
                        } catch (e) { toast(e.message, 'err'); dupCheck(); }
                    } }, 'Move to Recycle Bin');
                    act.replaceChildren(h('span', { class: 'muted small' }, `Move ${gone.length} ${gone.length === 1 ? 'file' : 'files'} (${size(bytes)}) to the Recycle Bin? Their tags and links go to the copy you keep. Restore from the Recycle Bin to undo.`), ok,
                        h('button', { class: 'btn', type: 'button', onclick: paint }, 'Cancel'));
                } }, `Remove ${gone.length} ${gone.length === 1 ? 'copy' : 'copies'}`);
                act.replaceChildren(doIt);
            };
            paint();
            const copies = g.copies.map(c => h('label', { class: 'set-row' },
                c.thumb ? h('img', { src: c.thumb, alt: '', width: 80 }) : '',
                h('input', { type: 'radio', name: `keep-${g.id}`, checked: c.key === picks[g.id].keep, disabled: false, onchange: () => { picks[g.id].keep = c.key; paint(); } }),
                h('span', {}, `${c.title} · ${c.source} · ${c.quality} · ${size(c.bytes)}${c.used.length ? ` · Used in ${c.used.join(', ')}` : ''}`)));
            return h('div', { class: 'set-row' }, h('p', { class: 'muted small' }, `${g.kind === 'exact' ? 'Identical files' : 'Look the same'}. ${g.suggest.reason}`), ...copies, act);
        });
        body.replaceChildren(...(rows.length ? [h('p', { class: 'muted small' }, `${rows.length} group${rows.length === 1 ? '' : 's'} found.${r.poolChecked ? '' : ' Resolve is not connected, so Media Pool use was not checked.'}`), ...rows] : [h('p', {}, 'No duplicates found.')]));
    }
    $('#dupOpen').addEventListener('click', dupCheck);
    $('#healthOpen').addEventListener('click', healthCheck);
    $('#setupExport').addEventListener('click', async () => {
        try {
            const r = await api.exportSetup();
            if (r.saved) toast('Setup saved.', 'ok');
        } catch (e) { toast(e.message, 'err'); }
    });
    $('#setupImport').addEventListener('click', async () => {
        try {
            const r = await api.importSetup();
            if (!r.imported) return;
            state.settings = r.settings;
            paintFolders(); syncControls(); runSearch(true);
            toast('Setup imported.', 'ok');
        } catch (e) { toast(e.message, 'err'); }
    });
    $('#excludeInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addExclude(); } });
    $('#folderRescan').addEventListener('click', async () => {
        await api.rescanFolders().catch(() => {});
        countKnown();
        toast('Library folders will be scanned again on the next search.');
    });

    // Settings come in pages (tabs); the last one you looked at opens again.
    // Pages that were renamed or merged: a remembered page or an old openSettings('…') still lands in the right place.
    const SET_PAGE_ALIAS = { files: 'resolve', folders: 'library', youtube: 'downloads' };
    function showSettingsPage(name) {
        name = SET_PAGE_ALIAS[name] || name;
        const pages = [...document.querySelectorAll('#settings .set-page')];
        if (!pages.some(p => p.dataset.page === name)) name = 'sites';
        for (const p of pages) p.hidden = p.dataset.page !== name;
        for (const b of document.querySelectorAll('#setTabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
        try { localStorage.setItem('sb-settings-page', name); } catch { /* not remembered */ }
    }
    $('#setTabs').addEventListener('click', e => {
        const b = e.target.closest('button[data-tab]');
        if (!b) return;
        const s = $('#setSearch');
        if (s && s.value) { s.value = ''; searchSettings(''); }
        showSettingsPage(b.dataset.tab);
    });

    // Search: a list of matching settings (page › section); clicking one opens its page and scrolls to it.
    const OPTION_SEL = '.set-row, details, .site-table > *, .dir-table > *, .key-rows > *, .ai-card';
    const plain = el => { const t = el.querySelector('.set-title'); if (t) return t.textContent.replace(/\s+/g, ' ').trim(); const c = el.cloneNode(true); c.querySelectorAll('.help, input, select, textarea, option, script').forEach(x => x.remove()); return c.textContent.replace(/\s+/g, ' ').trim(); };
    let setHits = [];
    function searchSettings(raw) {
        const q = raw.trim().toLowerCase();
        const box = $('#setResults');
        setHits = [];
        box.replaceChildren();
        if (!q) { box.hidden = true; $('#setNone').hidden = true; return; }
        const text = el => `${el.textContent} ${[...el.querySelectorAll('[data-tip]')].map(t => t.dataset.tip).join(' ')} ${[...el.querySelectorAll('option')].map(o => o.textContent).join(' ')}`.toLowerCase();
        for (const page of document.querySelectorAll('#settings .set-page')) {
            const tab = document.querySelector(`#setTabs [data-tab="${page.dataset.page}"]`)?.textContent.trim() || page.dataset.page;
            for (const sec of page.querySelectorAll('section')) {
                const head = sec.querySelector('h3');
                const secName = head ? plain(head) : '';
                if (head && text(head).includes(q)) setHits.push({ page: page.dataset.page, el: head, label: secName, where: tab });
                const all = [...sec.querySelectorAll(OPTION_SEL)];
                for (const o of all.filter(o => !all.some(p => p !== o && p.contains(o)))) {
                    if (!text(o).includes(q)) continue;
                    const label = plain(o.matches('details') ? o.querySelector('summary') || o : o).slice(0, 70) || secName;
                    setHits.push({ page: page.dataset.page, el: o, label, where: secName ? `${tab} › ${secName}` : tab });
                }
            }
        }
        setHits = setHits.slice(0, 15);
        $('#setNone').hidden = setHits.length > 0;
        box.hidden = !setHits.length;
        setHits.forEach((hit, i) => {
            const b = h('button', { type: 'button', role: 'option', 'data-i': String(i) }, hit.label, h('small', {}, hit.where));
            box.append(b);
        });
    }
    function gotoSetting(hit) {
        $('#setSearch').value = '';
        searchSettings('');
        showSettingsPage(hit.page);
        if (hit.el.matches('details')) hit.el.open = true;
        hit.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        hit.el.classList.remove('set-found');
        void hit.el.offsetWidth;
        hit.el.classList.add('set-found');
        setTimeout(() => hit.el.classList.remove('set-found'), 2000);
        const input = hit.el.querySelector('input, select, textarea, summary');
        if (input && !hit.el.matches('details')) input.focus({ preventScroll: true });
    }
    $('#setResults').addEventListener('click', e => {
        const b = e.target.closest('button[data-i]');
        if (b) gotoSetting(setHits[Number(b.dataset.i)]);
    });
    $('#setSearch').addEventListener('input', e => searchSettings(e.target.value));
    $('#setSearch').addEventListener('keydown', e => {
        if (e.key === 'Escape' && e.target.value) { e.stopPropagation(); e.preventDefault(); e.target.value = ''; searchSettings(''); }
        else if (e.key === 'Enter' && setHits.length) { e.preventDefault(); gotoSetting(setHits[0]); }
        else if (e.key === 'ArrowDown') { const f = $('#setResults button'); if (f) { e.preventDefault(); f.focus(); } }
    });
    $('#setResults').addEventListener('keydown', e => {
        const bs = [...$('#setResults').querySelectorAll('button')], i = bs.indexOf(document.activeElement);
        if (e.key === 'ArrowDown' && i < bs.length - 1) { e.preventDefault(); bs[i + 1].focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); (i > 0 ? bs[i - 1] : $('#setSearch')).focus(); }
    });

    function refreshDiagnostics() {
        const status = $('#devRecording');
        status.textContent = 'Checking recording status…';
        api.diagnosticsStatus().then(value => {
            status.textContent = value.storageError ? 'Recording unavailable: local storage could not be written.' : 'Recording local diagnostics';
            $('#devLogPath').textContent = value.dir;
            $('#devLastWrite').textContent = value.lastWrite ? `Last successful write: ${new Date(value.lastWrite).toLocaleString()}` : 'No successful write yet.';
        }).catch(() => { status.textContent = 'Recording status unavailable.'; });
    }

    function openSettings(page) {
        refreshDiagnostics();
        $('#setSearch').value = '';
        searchSettings('');
        fillSettings();
        $('#versionText').textContent = state.version ? `Version ${state.version}${state.changedAt ? `, code from ${new Date(state.changedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''} ·` : '';
        $('#versionText').title = state.pluginDir ? `Running from ${state.pluginDir}` : '';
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
            if (el.name.startsWith('sa.')) { (patch.soundAdvanced ||= {})[el.name.slice(3)] = el.value === '' ? '' : Number(el.value); continue; }
            if (el.type === 'checkbox') patch[el.name] = el.checked;
            else if (el.type === 'range' || el.type === 'number') patch[el.name] = Number(el.value) || 0;
            else patch[el.name] = el.value.trim();
        }
        const kept = (list, attr) => {
            const shown = [...document.querySelectorAll(`#siteToggles [data-${attr}]`)].filter(i => !i.disabled);
            const names = new Set(shown.map(i => i.dataset[attr]));
            return [...(list || []).filter(n => !names.has(n)), ...shown.filter(i => !i.checked).map(i => i.dataset[attr])];
        };
        patch.disabledSources = kept(state.settings.disabledSources, 'on');
        patch.notInAll = kept(state.settings.notInAll, 'all');
        return patch;
    }

    $('#settingsBtn').addEventListener('click', () => openSettings());
    $('#helpBtn').addEventListener('click', e => { e.preventDefault(); $('#helpDlg').showModal(); });
    $('#helpBody').addEventListener('click', e => {
        const a = e.target.closest('a[data-href]');
        if (a) { e.preventDefault(); api.openExternal(a.dataset.href); }
    });
    // Every change is saved and applied right away; there's no Save button.
    // Text fields (keys, paths) count when you leave the field or press Enter.
    let applying = Promise.resolve();
    let aiPending = false, aiSwapped = false;

    function applySettings() {
        applying = applying.then(async () => {
            const patch = collectSettings();
            const before = state.settings;
            if (Object.entries(patch).every(([k, v]) => JSON.stringify(v) === JSON.stringify(before[k]))) { paintSoundAdvanced(); return; }
            try {
                state.settings = await api.saveSettings(patch);
            } catch (e) {
                toast(e.message, 'err');
                return;
            }
            flashSaved();
            paintHelp(); paintAppearance();
            const changed = k => JSON.stringify(before[k]) !== JSON.stringify(state.settings[k]);
            const keysChanged = state.sources.filter(x => x.keySetting).map(x => x.keySetting).some(changed);
            const sitesChanged = ['disabledSources', 'notInAll', 'localFolders'].some(changed);
            if (sitesChanged || keysChanged) {
                buildTabs(); syncControls(); // a new key or a switched-on site brings its tab back, and notInAll moves sites across the divider
                paintKeyReminder();
            }
            if (changed('musicLayout')) paintMusicLayout();
            if (changed('libraryView')) applyLibView(LV.normalize(before.libraryView));
            if (changed('keyReminder')) { reminderHidden = false; paintKeyReminder(); }
            if (['aiTagging', 'aiEngine', 'aiTagFolders', 'aiExtraTags', 'aiProvider', 'aiModels'].some(changed)) {
                // Tagging only starts once Settings is closed with Done. A different AI means the old tags are replaced then.
                aiPending = true;
                if (changed('aiEngine') || (state.settings.aiEngine === 'provider' && ['aiProvider', 'aiModels'].some(changed))) aiSwapped = true;
                paintAi();
            }
            const searchChanged = ['videoQuality', 'imageQuality', 'textureQuality', 'soundQuality', 'libraryDir', 'youtubePlaylists', 'youtubeMaxMinutes'].some(changed);
            if (keysChanged || sitesChanged || searchChanged) runSearch(true);
            else if (['normalizeSounds', 'saveDirs', 'soundAdvanced'].some(changed)) refreshAllFlags();
            if (changed('soundAdvanced') || patch.soundAdvanced) paintSoundAdvanced(); // shows the numbers as kept (in range)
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
        if (e.target.name === 'aiEngine') paintEngineHint();
        if (e.target.closest('.dir-btns, .keyrow, #poolBins, #binsCurrent, #binsProject, .ai-fields, .ai-ask')) return; // these save themselves
        applySettings();
    });
    form.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); e.target.blur(); }
    });
    // Closing with Esc doesn't blur the field you were typing in, so apply that too.
    $('#settings').addEventListener('close', async () => {
        await applySettings();
        if (!aiPending) return;
        const swapped = aiSwapped && state.settings.aiTagging;
        aiPending = aiSwapped = false;
        if (swapped) {
            try {
                await api.aiRetagAll();
                for (const it of state.items) if ((it.aiTags || []).some(t => t.ai)) setTags(it.key, it.aiTags.filter(t => !t.ai));
            } catch (e) { toast(e.message, 'err'); }
        }
        AiTagger.settingsChanged();
    });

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

    // ---------- collections ----------
    function currentCollection() { return state.collections.find(c => c.id === state.collection) || null; }
    function isStarred(key) { return state.collections.some(c => c.keys.includes(key)); }

    function starButton(item) {
        const on = isStarred(item.key);
        return h('button', { class: `star-btn${on ? ' on' : ''}`, 'data-act': 'star', title: on ? 'In a collection (click to change)' : 'Star into a collection', 'aria-label': 'Star' }, icon('star'));
    }

    // A name box for a new or renamed collection. Enter keeps the name, Esc cancels; leaving the box
    // keeps it too unless `blurCancels` (inside menus, where clicking elsewhere means "never mind").
    function nameField(initial, onDone, blurCancels = false) {
        const input = h('input', { class: 'coll-name', type: 'text', maxlength: '60', placeholder: 'Collection name', spellcheck: 'false', 'aria-label': 'Collection name' });
        input.value = initial;
        let done = false;
        const finish = ok => { if (!done) { done = true; onDone(ok ? input.value.trim() : ''); } };
        input.addEventListener('keydown', e => {
            e.stopPropagation(); // arrows and Esc belong to the box, not the player
            if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
        });
        input.addEventListener('blur', () => finish(!blurCancels));
        return input;
    }

    // The collections part of the star menu and the right-click menus: one tick per collection, then "New collection…".
    function collectionMenuItems(item) {
        const ticks = state.collections.map(c => {
            const has = c.keys.includes(item.key);
            return h('button', { role: 'menuitemcheckbox', 'aria-checked': String(has), onclick: () => { closeCardMenu(); collect(item, c.id, !has); } }, c.name);
        });
        const add = h('button', { role: 'menuitem', class: 'menu-new', onclick: e => {
            e.stopPropagation();
            const field = nameField('', name => { closeCardMenu(); if (name) newCollection(name, item); }, true);
            add.replaceWith(h('div', { class: 'menu-field' }, field));
            field.focus();
        } }, icon('plus'), 'New collection…');
        return [h('div', { class: 'menu-head', text: state.collections.length ? 'Star into' : 'No collections yet' }), ...ticks, add];
    }

    // From the card's star or the player's Star button: the menu opens under the button.
    function openStarMenu(e, item) {
        if (!item) return;
        const btn = e.target.closest('button');
        const r = btn ? btn.getBoundingClientRect() : null;
        showMenu(r ? { clientX: r.left, clientY: r.bottom + 4 } : e, ...collectionMenuItems(item));
        if (!state.collections.length) $('#cardMenu .menu-new').click(); // nothing to tick: straight to the name box
    }

    async function newCollection(name, item) {
        try {
            const r = await api.createCollection(name, item ? item.key : undefined);
            state.collections = r.list;
            const c = state.collections.find(x => x.id === r.id);
            if (item) { toast(`Starred into “${c.name}”.`, 'ok'); afterCollect(item.key, r.id, true); } else openCollection(r.id);
        } catch (err) { toast(err.message, 'err'); }
    }

    async function collect(item, id, on) {
        try {
            state.collections = await api.collect(id, item.key, on);
            const c = state.collections.find(x => x.id === id);
            toast(on ? `Starred into “${c.name}”.` : `Removed from “${c.name}”.`, 'ok');
            afterCollect(item.key, id, on);
        } catch (err) { toast(err.message, 'err'); }
    }

    function afterCollect(key, id, on) {
        const card = document.querySelector(`.card[data-key="${CSS.escape(key)}"]`);
        if (card) card.querySelector('.star-btn')?.replaceWith(starButton({ key }));
        if (state.items[state.playerIndex]?.key === key) paintPlayerStar(state.items[state.playerIndex]);
        if (state.site !== 'collections') return;
        paintCollBar();
        if (id !== state.collection) return;
        if (on) { if ($('#player').hidden) runSearch(true); return; }
        // Taken out of the open collection: its card goes (the player, if it shows it, closes first).
        const idx = state.items.findIndex(i => i.key === key);
        if (idx < 0) return;
        if (!$('#player').hidden && state.playerIndex === idx) closePlayer();
        if (state.playerIndex > idx) state.playerIndex -= 1;
        state.items.splice(idx, 1);
        state.keys.delete(key);
        card?.remove();
        updateResultInfo({});
        if (!state.items.length) showCollectionsEmpty();
    }

    function paintPlayerStar(item) {
        const on = isStarred(item.key);
        $('#pStar').hidden = !!item.playlist;
        $('#pStar').classList.toggle('on', on);
        $('#pStar').querySelector('span').textContent = on ? 'Starred' : 'Star';
        $('#pStar').title = on ? `In ${state.collections.filter(c => c.keys.includes(item.key)).map(c => `“${c.name}”`).join(', ')}` : 'Star into a collection';
    }

    function openCollection(id) {
        state.collection = id;
        api.saveSettings({ lastCollection: id }).catch(() => {});
        paintCollBar();
        runSearch(true);
    }

    let addAllRunning = false;

    function paintCollBar() {
        const chip = c => h('button', { role: 'tab', 'data-coll': c.id, 'aria-selected': String(c.id === state.collection), title: 'Double-click to rename' },
            h('span', { class: 'name', text: c.name }), h('span', { class: 'n', text: String(c.keys.length) }));
        $('#collList').replaceChildren(...state.collections.map(chip),
            h('button', { class: 'new', type: 'button', title: 'Make a new collection', onclick: e => startNewCollection(e.currentTarget) }, icon('plus'), state.collections.length ? 'New' : 'New collection'));
        const cur = currentCollection();
        const connected = state.resolve.connected;
        $('#collActions').replaceChildren(...(cur ? [
            h('button', {
                class: 'btn primary', type: 'button', disabled: !cur.keys.length || !connected || addAllRunning, onclick: addAllToTimeline,
                title: !connected ? 'Open this panel from Resolve to add to the timeline' : 'Places the clips shown here one after another from the playhead (sound effects go on their own track)',
            }, icon('plus'), addAllRunning ? 'Adding…' : 'Add all to timeline'),
            h('button', { class: 'btn icon ghost', type: 'button', title: 'Rename or delete this collection', 'aria-label': 'Collection options', onclick: e => openCollMenu(e, cur) }, icon('more')),
        ] : []));
    }

    function startNewCollection(btn) {
        if (!btn) return;
        const field = nameField('', name => { if (name) newCollection(name); else paintCollBar(); });
        btn.replaceWith(field);
        field.focus();
    }

    function startRename(c) {
        const chip = $(`#collList [data-coll="${CSS.escape(c.id)}"]`);
        if (!chip) return;
        const field = nameField(c.name, async name => {
            if (name && name !== c.name) {
                try { state.collections = await api.renameCollection(c.id, name); } catch (err) { toast(err.message, 'err'); }
            }
            paintCollBar();
        });
        chip.replaceWith(field);
        field.focus();
        field.select();
    }

    function openCollMenu(e, c) {
        const r = e.currentTarget.getBoundingClientRect();
        const at = { clientX: r.right - 190, clientY: r.bottom + 4 };
        const confirm = () => showMenu(at,
            h('div', { class: 'menu-head', text: `Delete “${c.name}”?` }),
            h('div', { class: 'menu-note', text: `Its ${c.keys.length} item${c.keys.length === 1 ? '' : 's'} stay in your library and on the sites.` }),
            h('button', { role: 'menuitem', class: 'danger', onclick: () => { closeCardMenu(); deleteCollection(c); } }, 'Delete collection'),
            h('button', { role: 'menuitem', onclick: closeCardMenu }, 'Cancel'));
        showMenu(at, h('div', { class: 'menu-head', text: c.name }),
            h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); startRename(c); } }, 'Rename…'),
            h('button', { role: 'menuitem', class: 'danger', onclick: confirm }, 'Delete…'));
    }

    async function deleteCollection(c) {
        try {
            state.collections = await api.deleteCollection(c.id);
            toast(`Deleted “${c.name}”.`, 'ok');
            openCollection(state.collections[0]?.id || '');
        } catch (err) { toast(err.message, 'err'); }
    }

    $('#collList').addEventListener('click', e => {
        const b = e.target.closest('button[data-coll]');
        if (b && b.dataset.coll !== state.collection) openCollection(b.dataset.coll);
    });
    $('#collList').addEventListener('dblclick', e => {
        const b = e.target.closest('button[data-coll]');
        const c = b && state.collections.find(x => x.id === b.dataset.coll);
        if (c) startRename(c);
    });

    function showCollectionsEmpty() {
        if (!state.collections.length) {
            showEmpty('No collections yet', 'Star any result (the star on a card, or right-click it) to keep it in a collection like “Project X b-roll” or “whooshes”. It shows here again without searching.',
                h('button', { class: 'btn primary', text: 'New collection', onclick: () => startNewCollection($('#collList .new')) }));
        } else if (state.query) {
            showEmpty('No matches', `Nothing in “${currentCollection()?.name || ''}” matches “${state.query}”.`);
        } else {
            showEmpty('Nothing in this collection yet', 'Star results into it from a card (the star, or right-click) or from the player.');
        }
    }

    // Every clip shown, one after another from the playhead, through the same path as "Add to timeline".
    async function addAllToTimeline() {
        const c = currentCollection();
        const items = state.items.filter(i => !i.playlist);
        if (!c || !items.length || addAllRunning) return;
        addAllRunning = true;
        paintCollBar();
        toast(`Adding ${items.length} clip${items.length === 1 ? '' : 's'} from “${c.name}”…`);
        let placed = 0;
        const failed = [];
        for (const item of items) {
            state.busy.set(item.key, null); repaint(item.key);
            try {
                const r = await api.addToTimeline(item.key, withPart(item, { sequence: true }) || { sequence: true });
                item.downloaded = r.quality; item.ready = true; item.inProject = true;
                placed += 1;
            } catch (err) {
                failed.push(`${item.title} (${err.message})`);
                if (!placed) break; // the first one failed: most likely no timeline, no point trying the rest
            } finally {
                state.busy.delete(item.key); repaint(item.key);
            }
        }
        addAllRunning = false;
        paintCollBar();
        if (placed) toast(`Added ${placed} clip${placed === 1 ? '' : 's'} one after another${failed.length ? `, ${failed.length} failed` : ''}.`, failed.length ? '' : 'ok');
        if (failed.length) showNotices([{ message: `Not added: ${failed.slice(0, 4).join('; ')}${failed.length > 4 ? `; and ${failed.length - 4} more` : ''}` }]);
    }

    // ---------- credits for this timeline ----------
    // What "Copy" gives is formatted by core/credits.js (window.StockCredits), in the style picked in the dialog.
    const Credits = window.StockCredits;
    let creditList = [];

    const creditStyle = () => (Credits.STYLES[state.settings.creditsStyle] ? state.settings.creditsStyle : 'youtube');
    const creditText = (all, timelineOnly = false) => Credits.format((timelineOnly ? creditList.filter(c => c.onTimeline) : creditList).filter(c => all || c.credit), creditStyle());

    // The preview shows what "Copy credits needed" gives, or all of them when none need credit.
    function paintCreditPreview() {
        const pre = $('#creditsPreview');
        if (!pre) return;
        const needed = creditList.some(c => c.credit);
        pre.textContent = creditText(!needed);
        $('#creditsPreviewHead').textContent = `Preview: ${needed ? 'credits needed' : 'all credits'}, as ${Credits.STYLES[creditStyle()]}`;
    }

    $('#creditsStyle').replaceChildren(...Object.entries(Credits.STYLES).map(([v, label]) => h('option', { value: v, text: label })));
    $('#creditsStyle').addEventListener('change', e => {
        state.settings.creditsStyle = e.target.value;
        api.saveSettings({ creditsStyle: e.target.value }).catch(() => {});
        paintCreditPreview();
    });

    async function openCredits() {
        const body = $('#creditsBody');
        body.replaceChildren(h('p', { class: 'muted', text: 'Reading the timeline…' }));
        $('#creditsNote').textContent = '';
        $('#creditsStyle').value = creditStyle();
        creditList = [];
        $('#creditsDlg').showModal();
        try {
            const r = await api.timelineCredits();
            $('#creditsTitle').textContent = r.timeline ? `Credits · timeline “${r.timeline}”` : 'Credits';
            creditList = r.list;
            if (!r.list.length) {
                body.replaceChildren(h('p', { text: 'Nothing downloaded from Stock Browser yet.' }));
            } else {
                const row = c => h('li', { class: c.credit ? 'needs' : '' },
                    h('div', { class: 'c-head' }, h('div', { class: 'c-title', text: c.title }),
                        h('button', {
                            class: 'btn c-copy', type: 'button', text: 'Copy', title: c.usage ? "Copy the site's credit text" : 'Copy this credit line',
                            onclick: async () => { await api.copyText(c.usage || Credits.plainLine(c)); toast(`Copied the credit for “${c.title}”.`, 'ok'); },
                        })),
                    h('div', { class: 'c-meta', text: [c.author, c.site, c.license].filter(Boolean).join(' · ') }),
                    c.usage ? h('div', { class: 'c-usage', title: "The site's own credit text, used instead of the line above when copying", text: c.usage }) : null,
                    c.link ? h('a', { class: 'c-link', text: c.link, onclick: () => api.openExternal(c.link) }) : null);
                const list = items => h('ul', { class: 'credit-list' }, ...items.map(row));
                const section = (name, g) => {
                    const total = g.needs.length + g.free.length;
                    if (!total) return [];
                    return [name ? h('h3', { class: 'credits-h', text: `${name} (${total})` }) : null,
                        g.needs.length ? h('h4', { class: 'credits-h2', text: `Needs credit (${g.needs.length})` }) : null,
                        g.needs.length ? list(g.needs) : null,
                        g.free.length ? h('details', { class: 'credits-free' }, h('summary', { text: `No credit needed (${g.free.length})` }), list(g.free)) : null];
                };
                const g = Credits.groupCredits(r.list);
                body.replaceChildren(...(g.hasTimeline
                    ? [...section('On this timeline', g.timeline), ...section('Rest of your library', g.rest)]
                    : section('', g.rest)).filter(Boolean));
                paintCreditPreview();
            }
            const n = r.list.filter(c => c.credit).length;
            const tl = r.list.filter(c => c.onTimeline), tlNeeded = tl.filter(c => c.credit).length;
            $('#creditsNote').textContent = !r.list.length ? '' : `${r.list.length} in your library, ${n} need credit · ${tl.length} on the timeline, ${tlNeeded} of them need credit`
                + (r.otherClips > 0 ? ` · ${r.otherClips} other clip${r.otherClips === 1 ? '' : 's'} not from here` : '');
            $('#creditsCopy').disabled = !n;
            $('#creditsCopyTimeline').disabled = !tlNeeded;
            $('#creditsCopyAll').disabled = !r.list.length;
        } catch (e) {
            body.replaceChildren(h('p', { class: 'bad', text: e.message }));
        }
    }
    $('#creditsBtn').addEventListener('click', openCredits);
    $('#creditsCopy').addEventListener('click', async () => { await api.copyText(creditText(false)); toast(`Copied the credits that are needed (${Credits.STYLES[creditStyle()]}).`, 'ok'); });
    $('#creditsCopyTimeline').addEventListener('click', async () => { await api.copyText(creditText(false, true)); toast(`Copied the credits needed for this timeline (${Credits.STYLES[creditStyle()]}).`, 'ok'); });
    $('#creditsCopyAll').addEventListener('click', async () => { await api.copyText(creditText(true)); toast(`Copied all credits (${Credits.STYLES[creditStyle()]}).`, 'ok'); });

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
    // Shown as a closable notice while no project is open; after the x it stays closed until the text changes.
    let resolveNoticeFor = '';
    function paintResolveNotice(txt, warn) {
        const box = $('#resolveNotice');
        if (!txt) { box.replaceChildren(); resolveNoticeFor = ''; return; }
        if (txt === resolveNoticeFor) return;
        resolveNoticeFor = txt;
        box.replaceChildren(h('div', { class: warn ? 'notice' : 'notice soft' }, h('span', { text: txt })));
    }
    function paintResolve() {
        paintBasket(); // its Add / Import need Resolve
        const r = state.resolve;
        let txt;
        if (r.project) txt = `Resolve · ${r.project}${r.timeline ? ` · ${r.timeline}` : ' · no timeline open'}`;
        else if (state.inResolve) txt = 'Resolve · no project open';
        else txt = 'Standalone · drag files into any editor (open from Resolve\'s Workspace → Workflow Integrations to add to the timeline)';
        const dot = $('#resolveDot');
        dot.classList.toggle('on', !!r.project);
        dot.classList.toggle('off', !r.project && !!state.inResolve);
        dot.classList.toggle('solo', !r.project && !state.inResolve);
        $('#settingsBtn').title = `Settings · ${txt}`;
        $('#settingsBtn').setAttribute('aria-label', `Settings. ${txt}`);
        paintResolveNotice(r.project ? '' : txt, !!state.inResolve);
        if (state.site === 'collections' && !$('#collBar input')) paintCollBar(); // not while a name is being typed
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

    // Converted files this project uses were cleaned up: one offer per project opening.
    let restoreOffered = '';
    function offerRestore() {
        const r = state.resolve;
        if (!r.projectId) { restoreOffered = ''; return; }
        if (!r.restorable || restoreOffered === r.projectId) return;
        restoreOffered = r.projectId;
        toast(`${r.project} is missing ${r.restorable} converted file${r.restorable === 1 ? '' : 's'}.`, '', {
            label: `Restore ${r.restorable} file${r.restorable === 1 ? '' : 's'}`,
            run: async () => {
                toast('Restoring converted files…');
                try {
                    const res = await api.restoreConversions();
                    toast(res.failed.length ? `Restored ${res.done}; ${res.failed.length} failed: ${res.failed[0]}` : `Restored ${res.done} file${res.done === 1 ? '' : 's'}.`, res.failed.length ? 'err' : 'ok');
                    state.resolve = { ...state.resolve, restorable: 0 };
                } catch (e) { toast(e.message, 'err'); }
            },
        });
    }

    // One check at a time: a Resolve that's busy for a while doesn't pile up calls every 4 s.
    let polling = false;
    async function pollResolve() {
        if (!state.inResolve || polling) return;
        polling = true;
        try {
            const prev = state.resolve;
            state.resolve = await api.resolveStatus();
            offerRestore();
            if (prev.project !== state.resolve.project || prev.timeline !== state.resolve.timeline) {
                // Different project: "In project" badges have to be checked again.
                if (state.items.length) {
                    const flags = await api.refreshFlags(state.items.map(i => i.key));
                    for (const f of flags) Object.assign(itemByKey(f.key) || {}, f);
                }
                paintResolve();
                if (state.playerIndex >= 0) paintPlayer();
            }
        } catch { /* keep the old status */ } finally { polling = false; }
    }

    // ---------- start ----------
    async function init() {
        try {
            const s = await api.state();
            state.settings = s.settings;
            state.devDefault = s.devDefault;
            paintHelp(); paintAppearance();
            state.sources = s.sources;
            for (const src of state.sources) if (src.paid || src.aiOnly) { src.label += src.paid ? ' (PAID)' : ' (AI only)'; SITE_LABEL[src.name] = src.label; }
            state.resolve = s.resolve;
            state.inResolve = s.inResolve;
            offerRestore();
            state.version = s.version;
            state.pluginDir = s.pluginDir;
            state.changedAt = s.changedAt;
            state.filters = { ...DEFAULT_FILTERS, ...(s.settings.filters || {}) };
            if (state.filters.hideShorts && !state.filters.hideShortForm) state.filters.hideShortForm = true;
            // The panel always opens on Videos, Online, All (the last tab is not restored).
            state.site = 'all';
            state.kind = 'video';
            state.collections = await api.collections().catch(() => []);
            const lastColl = state.collections.find(c => c.id === s.settings.lastCollection);
            state.collection = (lastColl || state.collections[0] || {}).id || '';
        } catch (e) {
            toast(e.message, 'err');
        }
        buildTabs();
        syncControls();
        paintSoundControls();
        paintResolve();
        $('#creditsBtn').hidden = false;
        runSearch(true);
        await offerWelcome();
        paintKeyReminder();
        // AI tags in the background, only while the panel isn't being used (Settings → AI).
        AiTagger.start(api, {
            settings: () => state.settings,
            isIdle: () => !$('#settings').open && !state.busy.size && state.playerIndex < 0 && !hover.card && !document.hidden,
            tagged: setTags,
            status: info => { aiInfo = info; paintAiStatus(); },
        });
        setTimeout(() => checkUpdates(false), 8000);
        setInterval(pollResolve, 4000);
        $('#q').focus();
    }

    init();
})();
