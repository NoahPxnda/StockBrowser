// Stock Browser panel (renderer). Talks to the main process only through window.stockAPI.
(() => {
    let api = window.stockAPI;
    // Register before renderer startup so initialization failures retain a safe stack.
    window.addEventListener('error', event => api.rendererError({ kind: 'error', message: event.message,
        stack: event.error && event.error.stack }));
    window.addEventListener('unhandledrejection', event => api.rendererError({ kind: 'rejection',
        stack: event.reason && event.reason.stack }));
    const $ = sel => document.querySelector(sel);

    const SITE_LABEL = {
        all: 'All sites', pexels: 'Pexels', pixabay: 'Pixabay', brave: 'Brave', freesound: 'Freesound',
        nasa: 'NASA', archive: 'Internet Archive', openverse: 'Openverse', library: 'Project', collections: 'Collections',
        polyhaven: 'Poly Haven', ambientcg: 'ambientCG', folders: 'Library',
        unsplash: 'Unsplash', youtube: 'YouTube', wikimedia: 'Wikimedia Commons', met: 'The Met',
        jamendo: 'Jamendo', giphy: 'GIPHY', klipy: 'KLIPY', link: 'Link',
        flickr: 'Flickr', smithsonian: 'Smithsonian', cleveland: 'Cleveland Museum', shutterstock: 'Shutterstock',
    };

    // Page 1 of each Scope, kept so a switch shows it at once. A replayed result stays usable: main remembers the last 5000.
    const readyPages = StockScopePages.create();
    let readyFill = false;  // the page being shown came from readyPages
    let readyGen = 0;       // bumped by every change, so an older answer is not kept
    let readyTimer = 0;
    const WIPES_ALL = new Set(['saveSettings', 'resetToDefaults', 'importSetup', 'testKey', 'freesoundLogin', 'freesoundLogout']);
    const DOWNLOADS = new Set(['download', 'downloadPlaylist', 'addToTimeline', 'swapClip', 'importToPool', 'prepareDrag']);
    api = StockScopePages.watch(api, name => {
        readyGen += 1;
        if (WIPES_ALL.has(name)) readyPages.clear();
        else { readyPages.drop('library'); readyPages.drop('folders'); }
        prepareScopes();
        if (DOWNLOADS.has(name)) recountLibrary();
    });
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
    const COUNT_LABEL = { music: 'tracks', video: 'results', audio: 'sounds' };
    const ALL_KINDS = ['video', 'image', 'illustration', 'texture', 'gif', 'audio', 'music'];
    const DEFAULT_FILTERS = {
        hideAi: true, commercialOnly: false, hideShortForm: false, orientation: '', minQuality: '', maxLength: 0,
        sort: 'popular', cc0Only: false, exclude: '', gifType: 'gifs', tag: '', project: 'current', libShow: '', fps: '',
    };
    const SD = window.StockSearchDefaults;
    const SS = window.StockSavedSearches;
    let searchSession = null;

    // fresh: a restart or a switch of media, site or scope drops every filter and tag back to the defaults.
    function beginSearchSession(fresh) {
        if (fresh) state.filters = { ...DEFAULT_FILTERS, project: state.site === 'folders' ? '' : 'current' };
        if (!SD || !state.settings.searchDefaults || ['folders', 'library', 'collections'].includes(state.site)) {
            searchSession = null;
            return;
        }
        const defaults = JSON.parse(JSON.stringify(state.settings.searchDefaults));
        state.filters = { ...state.filters, ...SD.resolve(defaults, state.kind, state.site) };
        searchSession = { defaults, explicit: {}, lastFilters: { ...state.filters } };
        paintFilters();
    }
    // The Tag filter is for what's on this computer: the Library and your folders.
    const taggable = () => ['library', 'folders'].includes(state.site);
    // Sound and Music are both sounds: waveform cards, sound filters.
    const isSound = kind => kind === 'audio' || kind === 'music';
    const isLink = text => /^https?:\/\/\S+$/i.test(String(text || '').trim());

    const state = {
        site: 'all', kind: 'video', query: '',
        filters: { ...DEFAULT_FILTERS },
        filteredPages: 0,    // pages in a row where the filters hid everything
        hiddenCount: 0,
        hiddenItems: [], hiddenShown: false, // what the filters hid, and whether it is shown anyway
        page: 1, items: [], keys: new Set(), exhausted: [], mixCarry: new Map(), slash: {}, slashBad: [], hasMore: false,
        loading: false, reqId: 0, viewportFill: false,
        settings: {}, sources: [], resolve: { connected: false }, inResolve: false, swap: { state: 'none' },
        busy: new Map(),     // key -> fraction (null = unknown)
        playerIndex: -1, playerItems: null, resultTotal: 0,
        collections: [],     // [{ id, name, keys }]
        collection: '',      // the one open on the Collections tab
        collKind: '',        // optional type filter there ('' = every type)
    };
    const currentPlayerItem = () => (state.playerItems || state.items)[state.playerIndex];

    // The basket: picked cards, kept across searches and tabs (see core/selection.js).
    const Sel = window.StockSelection;
    // Values the panel and player.js both read and change.
    const ui = { rareTags: false, markMenuBlockUntil: 0, hoverQuietUntil: 0, playerSession: null };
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
    // Card pictures load about two screens before they scroll into view, so cards rarely show empty.
    // Native loading="lazy" waits until a picture is nearly on screen inside the scrolling grid;
    // scrollMargin reaches past a scroller's edge the way rootMargin reaches past the window's.
    const picsAhead = new IntersectionObserver(entries => {
        for (const en of entries) {
            if (!en.isIntersecting) continue;
            picsAhead.unobserve(en.target);
            // On screen first: pictures ahead must not split the bandwidth with the ones you're looking at.
            const r = en.boundingClientRect;
            en.target.fetchPriority = r.top < window.innerHeight && r.bottom > 0 ? 'high' : 'low';
            if (!en.target.getAttribute('src')) en.target.src = en.target.dataset.src; // GIF autoplay may have set it already
        }
    }, { rootMargin: '200% 0px', scrollMargin: '200% 0px' });
    function aheadImg({ src, ...attrs }) {
        const img = h('img', { ...attrs, 'data-src': src });
        picsAhead.observe(img);
        return img;
    }
    // A <video> shows black until its first frame: keep it see-through (the thumbnail shows) until then.
    function showWhenFramed(v) {
        v.classList.add('warming');
        const show = () => v.classList.remove('warming');
        if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(show); else v.addEventListener('loadeddata', show, { once: true });
        return v;
    }
    // Before the first page shows: its first screen of pictures, fetched while the placeholders still show
    // (at most `ms`), so the cards appear with their pictures.
    function warmPics(items, count, ms = 1500) {
        const srcs = items.slice(0, count).map(i => (i.localThumb ? fileUrl(i.localThumb) : i.kind === 'audio' && !i.thumbIsArt ? '' : i.thumb)).filter(Boolean);
        if (!srcs.length) return Promise.resolve();
        return Promise.race([
            Promise.allSettled(srcs.map(src => { const img = new Image(); img.src = src; return img.decode(); })),
            new Promise(r => setTimeout(r, ms)),
        ]);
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
        return window.StockDuration.clock(s);
    }

    function qualityText(q) {
        return { '4k': '4K', sd: 'SD', 'hq-mp3': 'MP3', original: 'Original', large: 'Large', 'on disk': 'On disk' }[q] || (/^\d+k$/.test(q || '') ? q.toUpperCase() : q || '');
    }

    // Developer notices: on in the dev build (running from the repo), off for everyone else, unless switched in Settings → General.
    function devOn() { return state.settings.devMode ?? !!state.devDefault; }

    let toastStack = null;
    function toast(msg, kind = '', action = null, ms = 0) {
        const actions = [].concat(action || []); // one button, or several
        const el = h('div', { class: `toast ${kind}` }, h('span', { text: msg }),
            ...actions.map(a => h('button', { class: 'btn ghost sm acc', text: a.label, onclick: () => { el.remove(); a.run(); } })));
        const stack = toastStack ||= $('#toasts');
        const modal = [...document.querySelectorAll('dialog[open]')].find(d => d.matches(':modal')); // a modal dialog makes the rest of the page inert: the stack moves inside it
        const host = modal || document.body;
        if (stack.parentNode !== host) {
            host.append(stack);
            // Closed dialogs are removed: the stack must come back out, or every later toast (and the code after it) breaks.
            if (modal) modal.addEventListener('close', () => { if (stack.parentNode === modal) document.body.append(stack); }, { once: true });
        }
        if (actions.some(a => a.label === 'Undo')) dropToastUndo(stack);
        stack.append(el);
        while (actions.length && stack.children?.length > 3) stack.firstElementChild.remove();
        setTimeout(() => el.remove(), ms || (actions.length ? 12000 : kind === 'err' ? 7000 : 3800));
        return el;
    }
    function dropToastUndo(stack = toastStack) {
        for (const button of stack?.querySelectorAll?.('.toast button') || []) if (button.textContent === 'Undo') button.remove();
    }
    // Edit library's report of a change. quiet: no Undo, for changes you can see happen.
    function editDone(label, { quiet } = {}) {
        dropToastUndo();
        toast(label, 'ok', quiet ? null : { label: 'Undo', run: () => undoGroupEdit() }, 5000);
    }
    // Several group or divider edits as one undo step; null when refused (the toast says why).
    // Edit library shows an edit at once: core/editlocal.js changes the page's own copy, the draft in main checks the step in the
    // background (same queue). A step the local model cannot show, or any error, reloads the page from the draft instead.
    function editSteps(steps, options) {
        const local = options?.slow ? null : tryLocal(steps, options || {});
        if (!local) return serial(() => editStepsNow(steps, options));
        serial(() => checkStepsInDraft(steps, options || {}, local), { quick: true });
        return Promise.resolve({ created: local.created, local: true });
    }
    // An edit that has to be reloaded from the draft (combine, merge, nest, reorder, ...).
    async function editStepsNow(steps, { label, quiet, fold } = {}) {
        try {
            guardDrop();
            const { revision } = await api.groupEditChoices();
            const result = await api.editSteps(realSteps(steps), { revision, fold, label: fold ? undefined : label }); // a folded step keeps the first step's name
            await refreshManualView({ tray: stepsTouchTray(steps) });
            editDone(label, { quiet });
            return result;
        } catch (err) {
            if (err.code === 'STALE') await refreshManualView().catch(() => {});
            toast(err.message, 'err');
            return null;
        }
    }
    // Edits that only rename, hide, colour or reorder never change which files are Ungrouped.
    const stepsTouchTray = steps => steps.some(s => s.edit && !(['reorder', 'details', 'rename'].includes(s.edit.action) || s.edit.action === 'create' && !s.edit.keys?.length));

    // The page's own copy: what Edit library shows is state.items, the franchises' members and the Ungrouped list.
    let editRevision = null; // the draft's revision after the last edit this panel made; null = read it
    let histUndo = [], histRedo = []; // { before, after, label } of local edits; they match the draft's own steps while nothing slow ran
    const clearHistory = () => { histUndo = []; histRedo = []; };
    const tempIds = new Map(); // id of a group the page made up -> the id the draft gave it
    const viewNow = () => ({ items: state.items, inline: Object.fromEntries(inlineCache), tray: ungroupedItems });
    function showView(view) {
        const pickedInTray = basket.sel.keys.filter(k => ungroupedByKey.has(k));
        state.items = view.items;
        for (const [key, entry] of Object.entries(view.inline)) if (inlineCache.get(key) !== entry) inlineCache.set(key, entry);
        if (view.tray !== ungroupedItems) {
            ungroupedItems = view.tray; ungroupedByKey.clear();
            for (const item of view.tray) ungroupedByKey.set(item.key, item);
            if (ungroupedPage) ungroupedPage = { ...ungroupedPage, total: view.tray.length };
        }
        const left = new Set(pickedInTray.filter(k => !ungroupedByKey.has(k)));
        if (left.size) { const keep = basket.sel.keys.filter(k => !left.has(k)); setBasket({ keys: keep, anchor: keep[0] || null }); }
        paintBands(); paintUngrouped(); paintEditBar();
        if (state.items.length) $('#empty').hidden = true;
        else paintEditEmpty();
    }
    // The footer's change count moves with the page; the draft's own number replaces it when its check ends.
    const countLocal = by => { draftInfo = { ...draftInfo, changes: Math.max(0, draftInfo.changes + by) }; };
    // A group card the page makes up for N, until the draft's own card replaces it.
    function madeUpGroup(label, count) {
        const id = 'new-' + crypto.randomUUID().slice(0, 8), division = manualDivision();
        const unit = state.kind === 'video' ? 'video' : 'track';
        return { key: `folders:${state.kind}:${id}`, source: 'folders', id, kind: state.kind, title: label, tags: '', division, sectionId: null, author: '', authorUrl: '', pageUrl: '', thumb: '', localThumb: null, preview: '', previewLarge: '', duration: 0, width: 0, height: 0, license: 'Your file', licenseUrl: '', credit: false, nc: false, variants: [], downloaded: null, ready: false, aiTags: [], inProject: false,
            playlist: { count, unit, folder: 'series' }, group: { franchise: false, tag: '', music: 0, id, stable: true, role: 'set', division, album: label, type: 'series', color: 0, ai: false, mine: true } };
    }
    // Applies the steps to the page at once; null when it cannot (the caller takes the slow way).
    function tryLocal(steps, { label, quiet, fold }) {
        if (!editMode || listView || editBusy || slowEdits || dropBusy || !window.StockEditLocal) return null;
        const before = viewNow(), made = [];
        const ctx = { make: (text, count) => { const card = madeUpGroup(text, count); made.push(card.group.id); return card; } };
        let view = before;
        for (const step of steps) {
            const next = window.StockEditLocal.apply(view, step, ctx);
            if (!next) return null;
            view = next.view;
        }
        if (view === before) return null;
        if (fold && histUndo.length) histUndo[histUndo.length - 1].after = view;
        else { histUndo.push({ before, after: view, label }); countLocal(1); }
        histRedo = [];
        if (manualChoices) manualChoices = { ...manualChoices, canUndo: true, canRedo: false };
        showView(view);
        editDone(label, { quiet });
        return { created: made };
    }
    // Once the draft names a made-up group, its card (and every copy Undo/Redo hold) takes the real id,
    // so drags, menus and the tree, which look groups up in manualChoices, find it.
    function adoptRealIds() {
        const fix = i => {
            const real = tempIds.get(i.id);
            if (!real) return;
            const old = i.key;
            i.key = old.slice(0, -i.id.length) + real;
            if (i.group?.id === i.id) i.group.id = real;
            i.id = real;
            if (groupSel.delete(old)) groupSel.add(i.key);
        };
        const views = [viewNow(), ...[...histUndo, ...histRedo].flatMap(e => [e.before, e.after])];
        for (const v of views) { v.items.forEach(fix); for (const entry of Object.values(v.inline)) entry?.items?.forEach(fix); }
        byKeyCache = { arr: null, len: -1, map: new Map() }; // the keys changed in place
        if (editMode) paintBands();
    }
    const realId = id => tempIds.get(id) || id;
    function realSteps(steps) {
        const fix = o => ({ ...o, ...(o.keys ? { keys: o.keys.map(realId) } : {}), ...(o.targetId ? { targetId: realId(o.targetId) } : {}), ...(o.groupId ? { groupId: realId(o.groupId) } : {}) });
        return steps.map(s => (s.edit ? { edit: fix(s.edit) } : { sections: fix(s.sections) }));
    }
    // The draft's check of a step the page already shows. Any trouble reloads the page from the draft.
    async function checkStepsInDraft(steps, { label, fold }, local) {
        try {
            const revision = editRevision !== null ? editRevision : (await api.groupEditChoices()).revision;
            const result = await api.editSteps(realSteps(steps), { revision, fold, label: fold ? undefined : label });
            local.created.forEach((id, i) => { if (result.created?.[i]) tempIds.set(id, result.created[i]); });
            if (local.created.length) adoptRealIds();
            takeDraftNumbers(result);
            return result;
        } catch (err) {
            editRevision = null; clearHistory();
            toast(err.message, 'err');
            await refreshManualView().catch(() => {});
            return null;
        }
    }
    function takeDraftNumbers(result) {
        editRevision = result.revision;
        if (result.changes !== draftInfo.changes) saveFailed = false;
        draftInfo = { ...draftInfo, changes: result.changes, undo: result.undo, redo: result.redo, dirty: result.dirty, touched: result.touched };
        if (manualChoices) manualChoices = { ...manualChoices, revision: result.revision, canUndo: result.canUndo, canRedo: result.canRedo };
        paintEditBar();
        // The groups list behind the menus catches up in the background.
        api.groupEditChoices().then(c => { if (editMode && !(editRevision > c.revision)) { editRevision = c.revision; manualChoices = c; paintEditBar(); } }).catch(() => {});
        loadEditTree(); // the checked draft includes local edits and Undo/Redo, without reloading the grid
    }

    // While an Explorer drop is adding files the draft is closed, so edits would hit the saved library.
    // Undo, Redo and edits read the revision, then write it: one at a time, so fast keys never race ("Stale organization revision").
    // quick: the page already shows the result. Anything else is slow (it reloads the page), so no local edit starts until it ends.
    let editQueue = Promise.resolve(), slowEdits = 0;
    function serial(run, { quick } = {}) {
        if (!quick) { slowEdits++; editRevision = null; clearHistory(); }
        const next = editQueue.then(run);
        editQueue = next.catch(() => {}).then(() => { if (!quick) slowEdits--; });
        return next;
    }
    function guardDrop() {
        if (editMode && dropBusy) throw new Error('Wait until the files are added.');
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
    const ungroupedByKey = new Map(); // Edit library's tray: files that are not in state.items
    const panelTracks = new Map();
    let byKeyCache = { arr: null, len: -1, map: new Map() }; // rebuilt when state.items is replaced or grows/shrinks
    function itemByKey(key) {
        if (state.playerItems && currentPlayerItem()?.key === key) return currentPlayerItem();
        if (byKeyCache.arr !== state.items || byKeyCache.len !== state.items.length) byKeyCache = { arr: state.items, len: state.items.length, map: new Map(state.items.map(i => [i.key, i])) };
        return byKeyCache.map.get(key) || panelTracks.get(key) || basket.items.get(key) || (listView && listView.item.key === key ? listView.item : undefined) || ungroupedByKey.get(key);
    }

    const SITE_WHAT = {
        pixabay: 'videos, images', brave: 'web images', freesound: 'sound effects',
        nasa: 'space videos, images', archive: 'old films, audio', openverse: 'music, sounds, images',
        polyhaven: 'textures', ambientcg: 'textures', folders: 'files on this PC',
        unsplash: 'images', youtube: 'videos', wikimedia: 'photos, video, audio', met: 'public-domain art', cleveland: 'CC0 art',
        flickr: 'CC photos', smithsonian: 'CC0 museum images', shutterstock: 'paid stock images',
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
        if (site === 'disk') return ['video', 'image', 'audio']; // the files a folder scan knows (no music / texture / GIF kinds)
        if (['all', 'library', 'collections'].includes(site)) return ALL_KINDS;
        return (state.sources.find(s => s.name === site) || {}).kinds || [];
    }

    // ---------- controls ----------
    function buildTabs() {
        const tab = (site, label, tip) => h('button', { type: 'button', role: 'radio', 'aria-checked': 'false', 'data-site': site, title: tip || null, text: label });
        const sites = state.sources.filter(s => s.name !== 'folders');
        const byName = Object.fromEntries(sites.map(s => [s.name, s]));
        const { inAll, others } = StockSiteSplit.splitByAll(sites.map(s => s.name), state.settings.notInAll);
        const row = n => tab(n, TAB_LABEL[n] || byName[n].label, TAB_TIP[n]);
        // A thin line between the sites searched under All and the rest; syncControls hides it when it has no neighbours.
        const divider = inAll.length && others.length ? [h('span', { class: 'ssep', 'aria-hidden': 'true', 'data-site-divider': '' })] : [];
        $('#siteTabs').replaceChildren(tab('all', 'All'), ...inAll.map(row), ...divider, ...others.map(row));
    }

    // Scopes (where to look) are not sites: Online has the site tabs, the other three are views of your own stuff.
    const scopeOf = site => ({ disk: 'disk', folders: 'folders', library: 'library', collections: 'collections' })[site] || 'online';
    // Project is Library with the Project filter.
    const scopeButton = site => ({ disk: 'disk', folders: 'folders', library: 'folders', collections: 'collections' })[site] ?? 'online';
    let lastOnline = 'all';
    function goSite(site) {
        if (site === state.site) return;
        if (editMode && site !== 'folders') return askLeave(() => goSite(site));
        state.site = site;
        // Picking Freesound while on Video jumps to Sound, and back.
        const kinds = siteKinds(state.site);
        // Folders has its own type choice (collKind), so it leaves Library's and Online's type alone.
        if (site !== 'disk' && !kinds.includes(state.kind)) state.kind = kinds[0];
        beginSearchSession(true);
        syncControls();
        return runSearch(true);
    }
    function goScope(scope) {
        return goSite(scope === 'online' ? (siteUsable(lastOnline) || lastOnline === 'all' ? lastOnline : 'all') : scope);
    }
    // ---------- page motion (js/pagemotion.js; core/motionplan.js decides what moves) ----------
    const pageMotion = window.StockPageMotion({ $, readyFill: () => readyFill,
        holdTopBar: hold => { fitTopBar.hold = false; fitTopBar(); fitTopBar.hold = hold; } });
    pageMotion.watchNumbers();
    pageMotion.watchVolume();
    // Runs a switch of Scope, Site tab or Media type, with its motion when it has one.
    function turnPage(row, from, to, change) {
        const ids = { scope: '#scopeTabs button', site: '#siteTabs button', kind: '#kindChips button' };
        const order = [...document.querySelectorAll(ids[row])].filter(b => !b.hidden).map(b => b.dataset[row]);
        const move = StockMotionPlan.pageMove({ on: !!window.StockMotion?.on(), row, from, to, order, scope: scopeButton(state.site), editMode, playerOpen: !$('#player').hidden });
        return move ? pageMotion.run(move, change) : change();
    }
    $('#scopeTabs').addEventListener('click', e => {
        const b = e.target.closest('button[data-scope]');
        if (b) turnPage('scope', scopeButton(state.site), b.dataset.scope, () => goScope(b.dataset.scope));
    });

    const SORT_LABEL = { popular: 'Most popular', latest: 'Newest' };
    function paintSort() {
        const v = $('#sortSelect').value || 'popular';
        $('#sortLabel').textContent = SORT_LABEL[v] || v;
        for (const b of $('#sortMenu').children) b.setAttribute('aria-checked', String(b.dataset.sort === v));
    }
    $('#sortSelect').addEventListener('change', paintSort);
    $('#sortMenu').addEventListener('click', e => {
        const b = e.target.closest('[data-sort]');
        if (!b) return;
        closeMenus();
        $('#sortBtn').focus();
        $('#sortSelect').value = b.dataset.sort;
        $('#sortSelect').dispatchEvent(new Event('change', { bubbles: true }));
    });

    let syncedSite = '';
    function syncControls() {
        if (!['all', 'disk', 'library', 'collections'].includes(state.site) && !siteUsable(state.site)) state.site = 'all';
        const scope = scopeOf(state.site);
        if (scope === 'online') lastOnline = state.site;
        // The Project filter means different things on its two homes: Library starts at Any, Project at This project.
        if (syncedSite !== state.site) {
            if (state.site === 'folders') state.filters.project = '';
            else if (state.site === 'library' && !state.filters.project) state.filters.project = 'current';
            syncedSite = state.site;
        }
        const selected = scopeButton(state.site);
        const page = document.documentElement.dataset, pages = [...document.querySelectorAll('#scopeTabs button')].map(b => b.dataset.scope);
        if (state.settings.pageColors && page.pageScope && page.pageScope !== selected) pageMotion.swingLogo(pages.indexOf(selected) > pages.indexOf(page.pageScope) ? 1 : -1);
        page.pageScope = selected;
        for (const b of document.querySelectorAll('#scopeTabs button')) { const on = b.dataset.scope === selected; b.setAttribute('aria-selected', String(on)); b.classList.toggle('on', on); }
        $('#siteTabs').hidden = scope !== 'online';
        paintCrumb();
        justAdded?.sync();
        const tabs = $('#siteTabs'), hadTab = tabs.querySelector('.on');
        for (const b of tabs.querySelectorAll('button')) {
            const site = b.dataset.site, on = site === state.site, needsKey = site !== 'all' && siteOn(site) && !hasKey(site);
            b.setAttribute('aria-checked', String(on));
            b.classList.toggle('on', on);
            // Sites that are on, have their key and the chosen type get a tab; one still missing its key stays out of the list.
            b.hidden = site !== 'all' && (!siteOn(site) || needsKey || !siteKinds(site).includes(state.kind));
            b.classList.toggle('off', needsKey);
            if (needsKey) b.title = 'Needs a key'; else if (b.title === 'Needs a key') b.removeAttribute('title');
        }
        // The divider only shows when a visible site sits on both sides of it.
        const kids = [...tabs.children];
        const div = kids.find(c => c.hasAttribute('data-site-divider'));
        if (div) { const at = kids.indexOf(div); div.hidden = !kids.slice(0, at).some(c => !c.hidden) || !kids.slice(at + 1).some(c => !c.hidden); }
        // Collections hold every type: the type chips there are an optional filter (click the lit one again to see all).
        const coll = state.site === 'collections', onDisk = state.site === 'disk', anyKind = coll || onDisk;
        const kinds = siteKinds(state.site);
        if (onDisk && state.collKind && !kinds.includes(state.collKind)) state.collKind = ''; // a Collections-only type would empty every folder
        const curKind = anyKind ? state.collKind : state.kind;
        // Textures / Illustrations set to "Part of Image" have no tab of their own; their results show under Image.
        const shownKinds = StockKinds.tabKinds(state.settings, ALL_KINDS);
        if (!shownKinds.includes(state.kind)) state.kind = 'image';
        document.body.classList.toggle('music-titles-hover', state.settings.musicCoverTitles === 'hover');
        for (const b of document.querySelectorAll('#kindChips button')) {
            if (b.dataset.kind !== 'all') b.hidden = !shownKinds.includes(b.dataset.kind) || (onDisk && !kinds.includes(b.dataset.kind));
            if (b.dataset.kind === 'all') { b.hidden = !anyKind; b.setAttribute('aria-checked', String(!state.collKind)); b.title = onDisk ? 'Every file in this folder' : 'Everything you starred'; continue; }
            b.setAttribute('aria-checked', String(b.dataset.kind === curKind));
            b.classList.toggle('on', b.dataset.kind === curKind);
            b.classList.toggle('unavailable', !kinds.includes(b.dataset.kind));
            b.title = kinds.includes(b.dataset.kind) ? (anyKind ? 'Show only this type (click again for all)' : '') : `${SITE_LABEL[state.site]} has no ${KIND_LABEL[b.dataset.kind]}`;
        }
        const audio = !onDisk && isSound(curKind);
        const show = filterShow();
        for (const el of document.querySelectorAll('#resultsBar [data-for]')) el.hidden = onDisk || !show[el.dataset.for];
        $('#resultsBar .filters').hidden = onDisk;
        paintDiskChrome();
        $('#collBar').hidden = !coll;
        paintSwitchKeys();
        paintEmptyTabs();
        syncEditScope();
        if (coll) paintCollBar();
        $('#grid').classList.toggle('audio', audio && !coll);
        paintMusicLayout();
        $('#sortSelect').value = state.filters.sort || 'popular';
        paintSort();
        paintCardSize();
        // GIPHY's and KLIPY's rules: "Powered by ..." wherever their results show.
        const gifSites = ['giphy', 'klipy'].filter(n => siteUsable(n) && (state.site === n || (state.site === 'all' && !(state.settings.notInAll || []).includes(n))));
        $('#giphyMark').hidden = state.kind !== 'gif' || !gifSites.length;
        $('#giphyMark').textContent = `Powered by ${gifSites.map(n => SITE_LABEL[n]).join(' · ')}`;
        paintSoundControls();
        paintFilters();
        paintStar();
        fitTopBar();
        if (tabs.querySelector('.on') !== hadTab) showSiteTab();
        markSiteTabs();
    }
    // The site tabs scroll sideways when they do not all fit; a fade marks the side that has more.
    function markSiteTabs() {
        const el = $('#siteTabs'), left = el.scrollLeft, room = el.scrollWidth - el.clientWidth;
        el.classList.toggle('more-left', left > 1);
        el.classList.toggle('more-right', left < room - 1);
    }
    function showSiteTab() {
        const el = $('#siteTabs'), on = el.querySelector('.on');
        if (!on) return;
        const box = el.getBoundingClientRect(), tab = on.getBoundingClientRect(), fade = 32;
        if (tab.left < box.left + fade) el.scrollLeft -= box.left + fade - tab.left;
        else if (tab.right > box.right - fade) el.scrollLeft += tab.right - box.right + fade;
    }
    $('#siteTabs').addEventListener('scroll', markSiteTabs, { passive: true });
    $('#siteTabs').addEventListener('wheel', e => {
        const el = e.currentTarget;
        if (e.ctrlKey || el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
        e.preventDefault();
        el.scrollLeft += e.deltaY;
    }, { passive: false });
    let siteTabsRaf = 0;
    new ResizeObserver(() => { if (!siteTabsRaf) siteTabsRaf = requestAnimationFrame(() => { siteTabsRaf = 0; showSiteTab(); markSiteTabs(); }); }).observe($('#siteTabs'));
    // Media types get their own row when the bar cannot hold everything in one. Measures only widths the wrap does not change
    // (the wrapped type row stretches to full width, so its buttons' span is used, not its own width), so it cannot flip back and forth.
    function fitTopBar() {
        if (fitTopBar.hold) return; // the volume slider is closing or opening
        const top = $('header.top'), cs = getComputedStyle(top);
        const items = [...top.children].filter(c => { const s = getComputedStyle(c); return s.display !== 'none' && s.position !== 'absolute'; });
        const types = [...$('#kindChips').children].filter(c => c.getClientRects().length);
        const span = types.length ? types.at(-1).getBoundingClientRect().right - types[0].getBoundingClientRect().left : 0;
        const need = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + $('#scopeTabs').offsetWidth + span
            + parseFloat(getComputedStyle($('#searchForm')).minWidth) + top.querySelector('.bar-right').offsetWidth
            + (items.length - 1) * parseFloat(cs.columnGap);
        top.classList.toggle('kinds-wrap', need > top.clientWidth);
    }
    // Wrapping changes the observed header's height. Apply it in the next frame, outside observer delivery.
    let topBarRaf = 0;
    new ResizeObserver(() => {
        if (!topBarRaf) topBarRaf = requestAnimationFrame(() => { topBarRaf = 0; fitTopBar(); });
    }).observe($('header.top'));

    // Settings → Music layout: "grid" shows albums as covers-on-top cards and an opened album's tracks as cards; "list" as rows.
    const trackRows = () => state.settings.musicLayout !== 'grid';
    function paintMusicLayout() { document.body.dataset.musicLayout = trackRows() ? 'list' : 'grid'; }

    $('#siteTabs').addEventListener('click', e => {
        const b = e.target.closest('button[data-site]');
        if (!b) return;
        if (b.classList.contains('off')) return openSettings('sites');
        turnPage('site', state.site, b.dataset.site, () => goSite(b.dataset.site));
    });

    $('#kindChips').addEventListener('click', e => {
        const b = e.target.closest('button[data-kind]');
        if (b && (state.site === 'collections' || state.site === 'disk')) {
            const next = b.dataset.kind === 'all' || state.collKind === b.dataset.kind ? '' : b.dataset.kind;
            turnPage('kind', state.collKind || 'all', next || 'all', () => {
                state.collKind = next;
                syncControls();
                return runSearch(true);
            });
            return;
        }
        b?.classList.remove('has-new');
        if (!b || b.dataset.kind === state.kind) return;
        turnPage('kind', state.kind, b.dataset.kind, () => {
            state.kind = b.dataset.kind;
            if (!siteKinds(state.site).includes(state.kind)) state.site = 'all';
            beginSearchSession(true);
            syncControls();
            return runSearch(true);
        });
    });

    // An emptied search bar (typed away or its ✕) brings back what the tab shows when it opens.
    $('#q').addEventListener('input', () => {
        state.linkRequest = null;
        paintStar();
        $('#searchForm').classList.toggle('is-link', isLink($('#q').value));
        if (!$('#q').value.trim() && state.query) { state.query = ''; beginSearchSession(); runSearch(true); }
    });
    $('#qClear').addEventListener('click', () => {
        const q = $('#q');
        q.value = ''; q.focus();
        q.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Slash filters typed in the search bar apply to this search only.
    const SL = StockSlashFilters;
    const slashCtx = () => ({ site: state.site, kind: state.site === 'collections' ? state.collKind : state.kind, youtube: siteUsable('youtube'), taggable: taggable() });
    function searchQuery() {
        const p = SL.parse($('#q').value, slashCtx());
        state.slash = p.filters; state.slashBad = p.bad;
        return p.query;
    }
    const slashList = { rows: [], sel: 0 };
    function paintSlash() {
        const box = $('#slashList'), q = $('#q');
        slashList.rows = document.activeElement === q ? SL.suggest(q.value.slice(0, q.selectionStart ?? q.value.length), slashCtx()) : [];
        slashList.sel = Math.min(slashList.sel, Math.max(0, slashList.rows.length - 1));
        box.hidden = !slashList.rows.length;
        box.replaceChildren(...slashList.rows.map((r, i) => h('div', { class: 'mi' + (i === slashList.sel ? ' sel' : ''), role: 'option', 'aria-selected': String(i === slashList.sel),
            onmousedown: e => { e.preventDefault(); pickSlash(i); } }, h('span', { class: 'mono', text: r.token }), h('span', { class: 'sl-label', text: r.label }))));
        q.setAttribute('aria-expanded', String(!box.hidden));
    }
    function pickSlash(i) {
        const q = $('#q'), r = slashList.rows[i]; if (!r) return;
        const at = q.selectionStart ?? q.value.length;
        q.value = SL.complete(q.value.slice(0, at), r.token) + q.value.slice(at);
        q.dispatchEvent(new Event('input', { bubbles: true }));
        q.focus(); paintSlash();
    }
    $('#q').addEventListener('keydown', e => {
        if ($('#slashList').hidden) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); slashList.sel = (slashList.sel + (e.key === 'ArrowDown' ? 1 : slashList.rows.length - 1)) % slashList.rows.length; paintSlash(); }
        else if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); pickSlash(slashList.sel); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); slashList.rows = []; $('#slashList').hidden = true; }
    });
    $('#q').addEventListener('input', paintSlash);
    $('#q').addEventListener('click', paintSlash);
    $('#q').addEventListener('blur', () => { $('#slashList').hidden = true; });
    $('#searchForm').addEventListener('submit', e => {
        e.preventDefault();
        $('#slashList').hidden = true;
        closeSaved();
        const text = $('#q').value.trim();
        if (isLink(text) && !state.editing) return previewLink(text);
        const query = searchQuery();
        if (state.slashBad.length) {
            const t = state.slashBad[0], lt = t.toLowerCase();
            const known = SL.COMMANDS.some(c => c.token === lt || c.alias.includes(lt)) || lt.startsWith('/not:');
            return toast(known ? `${t} doesn't apply here` : `Unknown filter: ${t}`, 'err');
        }
        if (query !== state.query) { state.query = query; beginSearchSession(); }
        if (text && !editMode) storeList('recentSearches', SS.remember(recentList(), text));
        runSearch(true);
    });

    // Keep the live results, selection and slash filters underneath a single video.
    async function previewLink(url) {
        const focus = document.activeElement;
        const request = state.linkRequest = {};
        const view = state.reqId;
        const result = await api.resolveLink(url, state.kind).catch(error => ({ error }));
        if (state.linkRequest !== request || view !== state.reqId || state.playerIndex >= 0) return;
        state.linkRequest = null;
        if (result.error) return toast(result.error.message, 'err');
        const [item] = result.items;
        if (result.items.length === 1 && item.kind === 'video' && !item.playlist) {
            $('#q').value = state.searchText ?? state.query;
            $('#searchForm').classList.toggle('is-link', isLink($('#q').value));
            return openPlayer(item.key, result.items, focus);
        }
        return runSearch(true, false, result);
    }

    // ---------- saved searches ----------
    // The search box's dropdown and star. Entries and their rules: core/savedsearches.js.
    const savedList = () => state.settings.savedSearches || [];
    const recentList = () => state.settings.recentSearches || [];
    function storeList(key, list) {
        if (key === 'savedSearches' && list.length > SS.MAX_SAVED) {
            toast(`You have ${SS.MAX_SAVED} saved searches. Remove one before saving another.`, 'err');
            return;
        }
        state.settings[key] = list;
        api.saveSettings({ [key]: list }).catch(e => toast(e.message, 'err'));
    }
    const savedUi = { rows: [], pick: -1, typed: false, renaming: '', dragged: false };
    const searchNow = () => ({ q: $('#q').value.trim(), site: state.site, kind: state.site === 'disk' ? state.collKind : state.kind,
        path: state.site === 'disk' ? disk.path : '', filters: SS.onlySet(state.filters, DEFAULT_FILTERS) });
    const newEntry = s => ({ id: crypto.randomUUID(), name: SS.autoName(s), ...s });
    const clockIcon = () => {
        const s = icon('star');
        s.setAttribute('viewBox', '0 0 24 24');
        s.innerHTML = '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></g>';
        return s;
    };
    function paintStar() {
        const s = searchNow(), b = $('#qStar'), hit = savedList().find(x => SS.same(x, s));
        b.hidden = state.site === 'collections' || editMode || isLink(s.q) || (!s.q && !Object.keys(s.filters).length);
        b.replaceChildren(icon('star'));
        b.classList.toggle('on', !!hit);
        b.title = hit ? `Saved as “${hit.name}”. Click to remove it` : 'Save this search';
        b.setAttribute('aria-label', b.title);
        b.setAttribute('aria-pressed', String(!!hit));
    }
    function repaintSaved() { paintStar(); if (!$('#savedList').hidden) paintSaved(); }
    function removeSaved(s) {
        const at = savedList().findIndex(x => x.id === s.id);
        storeList('savedSearches', savedList().filter(x => x.id !== s.id));
        repaintSaved();
        toast(`Removed “${s.name}”.`, '', { label: 'Undo', run: () => {
            storeList('savedSearches', savedList().toSpliced(at, 0, s));
            repaintSaved();
        } });
    }
    function savedRow(s) {
        if (savedUi.renaming === s.id) {
            const input = h('input', { value: s.name, 'aria-label': 'Name', spellcheck: 'false' });
            const end = keep => {
                if (savedUi.renaming !== s.id) return;
                savedUi.renaming = '';
                const name = input.value.trim();
                if (keep && name) storeList('savedSearches', savedList().map(x => (x.id === s.id ? { ...x, name } : x)));
                repaintSaved();
            };
            input.addEventListener('keydown', e => {
                e.stopPropagation();
                if (e.key !== 'Enter' && e.key !== 'Escape') return;
                e.preventDefault();
                end(e.key === 'Enter');
                $('#q').focus();
            });
            input.addEventListener('blur', () => { end(true); if (document.activeElement !== $('#q')) closeSaved(); });
            setTimeout(() => { input.focus(); input.select(); });
            return h('div', { class: 'mi sv' }, icon('star'), input);
        }
        const site = { scope: scopeOf(s.site), siteLabel: SITE_LABEL[s.site] };
        const el = h('div', { class: 'mi sv', 'data-id': s.id }, icon('star'), h('span', { class: 'name', text: s.name }), h('span', { class: 'where', text: SS.whereText(s, site) }),
            h('span', { class: 'acts' }, rowAction('pencil', 'Rename', () => { savedUi.renaming = s.id; paintSaved(); }), rowAction('close', 'Delete', () => removeSaved(s))));
        el.addEventListener('click', () => { if (!savedUi.dragged) runSaved(s); });
        el.addEventListener('pointerdown', e => armRow(e, el));
        savedUi.rows.push({ el, run: () => runSaved(s) });
        return el;
    }
    function rowAction(name, title, run) {
        return h('button', { class: 'ib', type: 'button', title, 'aria-label': title, onclick: e => { e.stopPropagation(); run(); } }, icon(name));
    }
    function recentRow(q) {
        const el = h('div', { class: 'mi' }, clockIcon(), h('span', { class: 'name', text: q }), h('span', { class: 'acts' }, rowAction('star', 'Save this search', () => {
            const s = { ...searchNow(), q };
            if (!savedList().some(x => SS.same(x, s))) storeList('savedSearches', [...savedList(), newEntry(s)]);
            repaintSaved();
        })));
        const run = () => { $('#q').value = q; $('#searchForm').requestSubmit(); };
        el.addEventListener('click', run);
        savedUi.rows.push({ el, run });
        return el;
    }
    function paintSaved() {
        const list = $('#savedList');
        // A search that already ran sits in the box: opening the list shows everything until you type.
        const shown = SS.narrow(savedList(), recentList(), savedUi.typed ? $('#q').value : '');
        savedUi.rows = [];
        list.replaceChildren(...[
            ...(shown.saved.length || !savedUi.typed ? [h('div', { class: 'mh', text: 'Saved' })] : []), ...shown.saved.map(savedRow),
            ...(!savedList().length && !savedUi.typed ? [h('div', { class: 'none', text: 'No saved searches yet. Search for something, then click the star.' })] : []),
            ...(shown.recent.length ? [h('div', { class: 'mh', text: 'Recent' })] : []), ...shown.recent.map(recentRow),
        ]);
        savedUi.pick = Math.min(savedUi.pick, savedUi.rows.length - 1);
        savedUi.rows[savedUi.pick]?.el.classList.add('sel');
        list.hidden = !list.children.length;
        expandedSearch();
    }
    // Drag a saved row up or down: the rows make room as it moves; the order is kept when you let go.
    function armRow(e, el) {
        if (e.button || e.target.closest('button')) return;
        const list = $('#savedList'), y0 = e.clientY;
        savedUi.dragged = false;
        const move = ev => {
            if (!savedUi.dragged && Math.abs(ev.clientY - y0) < 5) return;
            if (!savedUi.dragged) { savedUi.dragged = true; el.classList.add('drag'); list.classList.add('dragging'); }
            const others = [...list.querySelectorAll('.mi.sv')].filter(r => r !== el);
            const next = others.find(r => { const b = r.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
            if (next) { if (el.nextElementSibling !== next) next.before(el); }
            else if (others.length && others.at(-1).nextElementSibling !== el) others.at(-1).after(el);
        };
        const up = () => {
            removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
            if (!savedUi.dragged) return;
            storeList('savedSearches', SS.reorder(savedList(), [...list.querySelectorAll('.mi.sv')].map(r => r.dataset.id)));
            list.classList.remove('dragging');
            setTimeout(() => { savedUi.dragged = false; repaintSaved(); }); // the click that ends a drag runs nothing
        };
        addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
    }
    const mayListSaved = () => state.site !== 'collections' && !editMode && !$('#q').value.includes('/');
    const expandedSearch = () => $('#q').setAttribute('aria-expanded', String(!$('#slashList').hidden || !$('#savedList').hidden));
    function openSaved() {
        if (!mayListSaved()) return;
        savedUi.pick = -1; savedUi.typed = false;
        $('#savedList').hidden = false;
        paintSaved();
    }
    function closeSaved() {
        $('#savedList').hidden = true;
        savedUi.renaming = '';
        expandedSearch();
    }
    function runSaved(s) {
        closeSaved();
        const site = scopeOf(s.site) !== 'online' || s.site === 'all' || siteUsable(s.site) ? s.site : 'all';
        const kinds = siteKinds(site), kind = s.kind && !kinds.includes(s.kind) ? kinds[0] : s.kind;
        state.site = site;
        if (site === 'disk') { state.collKind = kind; if (s.path) disk.path = s.path; } else state.kind = kind;
        $('#q').value = s.q;
        $('#searchForm').classList.remove('is-link');
        state.query = searchQuery(); // before runSearch, which would start a new session and drop the filters
        beginSearchSession(true);
        state.filters = { ...DEFAULT_FILTERS, project: site === 'folders' ? '' : 'current',
            ...Object.fromEntries(Object.entries(s.filters).filter(([k]) => Object.hasOwn(DEFAULT_FILTERS, k))) };
        // The user's own search defaults must not win over the saved values.
        if (searchSession) {
            for (const k of Object.keys(SD.DEFAULT_FILTERS)) searchSession.explicit[k] = state.filters[k];
            searchSession.lastFilters = { ...state.filters };
        }
        syncControls();
        paintFilters();
        $('#q').blur();
        runSearch(true);
    }
    $('#qStar').addEventListener('mousedown', e => e.preventDefault());
    $('#qStar').addEventListener('click', () => {
        const s = searchNow(), hit = savedList().find(x => SS.same(x, s));
        if (hit) return removeSaved(hit);
        storeList('savedSearches', [...savedList(), newEntry(s)]);
        repaintSaved();
    });
    // Opens on a click or ArrowDown, not on focus: the panel focuses the box at start.
    $('#q').addEventListener('click', () => { if ($('#savedList').hidden) openSaved(); });
    $('#q').addEventListener('input', () => {
        savedUi.typed = !!$('#q').value.trim(); savedUi.pick = -1;
        if (!mayListSaved() || document.activeElement !== $('#q')) return closeSaved();
        $('#savedList').hidden = false;
        paintSaved();
    });
    $('#q').addEventListener('keydown', e => {
        if ($('#savedList').hidden) {
            if (e.key === 'ArrowDown' && $('#slashList').hidden) { e.preventDefault(); openSaved(); }
            return;
        }
        const rows = savedUi.rows;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            rows[savedUi.pick]?.el.classList.remove('sel');
            savedUi.pick = e.key === 'ArrowDown' ? Math.min(rows.length - 1, savedUi.pick + 1) : Math.max(-1, savedUi.pick - 1);
            rows[savedUi.pick]?.el.classList.add('sel');
            rows[savedUi.pick]?.el.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter' && savedUi.pick >= 0) { e.preventDefault(); rows[savedUi.pick].run(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSaved(); }
    });
    $('#q').addEventListener('blur', () => { setTimeout(() => { if (!savedUi.renaming && document.activeElement !== $('#q')) closeSaved(); }); });
    $('#savedList').addEventListener('mousedown', e => { if (e.target.tagName !== 'INPUT') e.preventDefault(); });
    $('#toasts').addEventListener('mousedown', e => { if (!$('#savedList').hidden) e.preventDefault(); }); // Undo keeps the list open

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
        $('#volume').style.setProperty('--v', `${Math.round(Number(state.settings.hoverVolume ?? 0.5) * 100)}%`);
        $('#muteBtn').setAttribute('aria-pressed', String(muted));
        $('#muteBtn').querySelector('use').setAttribute('href', muted || !v ? '#g-mute' : '#g-volume');
        $('#muteBtn').title = muted ? 'Unmute previews' : 'Mute previews';
        const pct = Math.round(Number(state.settings.hoverVolume ?? 0.5) * 100);
        for (const r of document.querySelectorAll('.pvol input')) { r.value = String(state.settings.hoverVolume ?? 0.5); r.style.setProperty('--v', `${pct}%`); }
        for (const r of document.querySelectorAll('.pvol .pv-n')) r.textContent = String(pct);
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
        // Images and GIFs have no sound to level: the speaker stays (click mutes, right-click for options), only the slider goes.
        $('#volume').hidden = ['image', 'texture', 'illustration', 'gif'].includes(state.site === 'collections' ? (state.collKind || 'audio') : state.kind);
        const on = state.settings.levelPreviews !== false;
        const tick = (id, v) => { $(id).setAttribute('aria-checked', String(!!v)); $(id).classList.toggle('y', !!v); };
        tick('#normBtn', on); tick('#compBtn', state.settings.compressVolume); tick('#skipBtn', state.settings.skipSilence);
        $('#skipBtn').disabled = !isSound(state.site === 'collections' ? (state.collKind || 'audio') : state.kind);
        $('#pinBtn').setAttribute('aria-pressed', String(!!state.settings.alwaysOnTop));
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
    const toggleMute = () => { muted = !muted; applyVolume(); };
    $('#muteBtn').addEventListener('click', toggleMute);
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
    document.querySelectorAll('[data-windows-only]').forEach(el => { el.hidden = !/^Win/i.test(navigator.platform); });
    // Right-click the speaker or the volume slider for the sound options (no button of its own).
    $('.vol-inline').addEventListener('contextmenu', e => {
        e.preventDefault();
        const panel = $('#soundMenu'), open = panel.hidden;
        closeMenus(panel);
        setFiltersOpen(false);
        panel.hidden = !open;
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
        // Settings → Browsing and Downloads: a silent start shorter than this is kept.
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
    // Which filters apply to this view and which are on: core/filterpills.js. The Filters panel is pills built below.
    const FP = StockFilterPills;
    const projectView = () => state.site === 'folders' && !!state.filters.project;
    const filterShow = () => FP.visibleGroups({ site: state.site, kind: state.site === 'collections' ? state.collKind : state.kind, youtube: siteUsable('youtube'), taggable: taggable() });
    // How many filters are on. Library starts at Project: Any (''), which is no filter; This project / All projects / one project is.
    function activeFilterCount() {
        const show = filterShow(), keys = FP.activeKeys(state.filters, show);
        const projectOn = show.project && (state.site === 'folders' ? !!state.filters.project : keys.includes('project'));
        return keys.filter(k => k !== 'project').length + (projectOn ? 1 : 0);
    }
    function clearFilters() {
        state.filters = FP.clearAll(state.filters, FP.activeKeys(state.filters, filterShow()));
        if (state.site === 'folders') state.filters.project = ''; // Library's "off" is Any
        filtersChanged();
    }

    const FILTER_LENGTHS = [[0, 'Any'], [3, '3 s'], [10, '10 s'], [30, '30 s'], [60, '1 min'], [120, '2 min']];
    const FILTER_SHAPES = [['', 'Any'], ['landscape', 'Landscape'], ['portrait', 'Vertical'], ['square', 'Square']];
    const FILTER_QUALITIES = [['', 'Any'], ['720p', 'HD'], ['1080p', 'Full HD'], ['4k', '4K']];
    const FILTER_LIBSHOW = [['', 'Everything'], ['shows', 'All groups'], ['franchise', 'Franchises only'], ['group', 'Groups only'], ['single', 'Single videos only']];
    const filterLists = { tags: [], projects: [] };

    // The filter pills carry data-key / data-value, so a click only repaints their state, never the panel (a click that
    // lands while the panel is rebuilt would be lost).
    const pillOn = b => {
        const key = b.dataset.key, v = state.filters[key];
        if (b.hasAttribute('data-toggle')) return !!v;
        if (key === 'tag') return String(v || '').toLowerCase() === b.dataset.value.toLowerCase();
        return String(v ?? '') === b.dataset.value;
    };
    function syncFilterPills() {
        for (const b of document.querySelectorAll('#filtersPanel .pill[data-key]')) {
            const on = pillOn(b);
            b.classList.toggle('y', on);
            b.setAttribute('aria-pressed', String(on));
        }
        const rates = String(state.filters.fps || '').split(',');
        for (const b of document.querySelectorAll('#filtersPanel .pill[data-fps]')) {
            const on = rates.includes(b.dataset.fps);
            b.classList.toggle('y', on);
            b.setAttribute('aria-pressed', String(on));
        }
        const n = activeFilterCount();
        $('#filtersCount').textContent = String(n);
        $('#filtersCount').hidden = !n;
        $('#filtersOnCount').textContent = `${n} on`;
        const words = $('#filtersWords');
        if (words && document.activeElement !== words) words.value = state.filters.exclude || '';
    }
    function setFilter(key, value) {
        state.filters[key] = value;
        filtersChanged(key);
    }
    function fpill(key, value, label, { toggle = false, title, n } = {}) {
        const b = h('button', { type: 'button', class: 'pill', 'data-key': key, 'data-value': String(value), 'data-toggle': toggle, title }, label, n != null ? h('span', { class: 'n', text: String(n) }) : null);
        b.addEventListener('click', () => setFilter(key, toggle ? !state.filters[key] : key === 'tag' && pillOn(b) ? '' : key === 'maxLength' ? Number(value) : value));
        return b;
    }
    // Frame rates are tick boxes: several can be on. The filter is one string, "24,60".
    function fpsTick(rate) {
        const b = h('button', { type: 'button', class: 'pill tick', 'data-fps': rate, text: rate === '60' ? '60+' : rate });
        b.addEventListener('click', () => {
            const set = new Set(String(state.filters.fps || '').split(',').filter(Boolean));
            if (!set.delete(rate)) set.add(rate);
            setFilter('fps', [...set].sort().join(','));
        });
        return b;
    }
    const fchoices = (key, list) => h('div', { class: 'pr' }, ...list.map(([v, label]) => fpill(key, v, label)));
    const fgroup = (name, ...rows) => h('div', { class: 'fgroup', 'data-group': name }, h('div', { class: 'fl', text: name }), ...rows);

    // The Tag filter's pills: tags used more than once (and yours), most used first; the rest under "More tags…".
    function tagPills() {
        const list = filterLists.tags, cur = state.filters.tag || '';
        const q = ($('#filtersTagSearch')?.value || '').trim().toLowerCase();
        // Typing in the search box looks through every tag, rare ones too.
        const common = q ? list.filter(t => t.name.toLowerCase().includes(q))
            : list.filter(t => ui.rareTags || t.count > 1 || !t.ai || t.name.toLowerCase() === cur.toLowerCase());
        const names = common.map(t => t.name);
        if (cur && !q && !names.some(n => n.toLowerCase() === cur.toLowerCase())) names.unshift(cur);
        const pills = names.map(name => { const t = list.find(x => x.name === name); return fpill('tag', name, name, { n: t ? t.count : null }); });
        if (!q && !ui.rareTags && common.length < list.length) {
            const more = h('button', { type: 'button', class: 'pill', text: `More tags… (${list.length - common.length} used once)` });
            more.addEventListener('click', () => { ui.rareTags = true; paintTagPills(); });
            pills.push(more);
        }
        if (!list.length) pills.push(h('span', { class: 't3', text: 'No tags yet: right-click a file and pick Edit tags… to add one.' }));
        return pills;
    }
    function paintTagPills() {
        $('#filtersTagRow')?.replaceChildren(...tagPills());
        syncFilterPills();
    }

    // Builds the panel's groups for this view (see visibleGroups) in front of the footer row.
    function paintFiltersPanel() {
        const panel = $('#filtersPanel'), show = filterShow();
        for (const g of panel.querySelectorAll(':scope > .fgroup')) g.remove();
        const groups = [];
        const showRows = [h('div', { class: 'pr' },
            fpill('hideAi', true, 'Hide AI-generated', { toggle: true, title: 'Hides results tagged or titled as AI-generated. The sites don\'t mark AI content themselves, so untagged AI clips can still show up.' }),
            show.shortform ? fpill('hideShortForm', true, 'Hide short-form', { toggle: true, title: 'Hides vertical clips from every site, and YouTube Shorts' }) : null,
            fpill('commercialOnly', true, 'Commercial use only', { toggle: true, title: 'Hides results whose license forbids commercial use (CC ...-NC), e.g. for monetized videos' }),
            show.audio ? fpill('cc0Only', true, 'No credit needed', { toggle: true, title: 'Only results that need no credit' }) : null)];
        if (show.libview) showRows.push(fchoices('libShow', FILTER_LIBSHOW));
        groups.push(fgroup('Show', ...showRows));
        if (show.project) {
            const anyHome = state.site === 'folders';
            groups.push(fgroup('Project', h('div', { class: 'pr' },
                ...(anyHome ? [fpill('project', '', 'Any')] : []), fpill('project', 'current', 'This project'), fpill('project', 'all', 'All projects'),
                ...filterLists.projects.map(p => fpill('project', p.id, p.name, { n: p.count })))));
        }
        if (show.tagged) {
            const search = h('label', { class: 'mini-search', title: 'Tags are labels on library and folder files. Click a tag on a card to pick it.' },
                h('input', { id: 'filtersTagSearch', type: 'search', placeholder: 'Search tags…', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Search tags' }));
            search.querySelector('input').addEventListener('input', paintTagPills);
            groups.push(fgroup('Tag', search, h('div', { class: 'pr', id: 'filtersTagRow' }, ...tagPills())));
        }
        if (show.gif) groups.push(fgroup('Type', fchoices('gifType', [['gifs', 'GIFs'], ['stickers', 'Stickers']])));
        if (show.timed) groups.push(fgroup('Length', fchoices('maxLength', FILTER_LENGTHS)));
        if (show.fps) groups.push(fgroup('Frame rate', h('div', { class: 'pr' }, ...['24', '25', '30', '50', '60'].map(fpsTick))));
        if (show.visual) {
            groups.push(fgroup('Shape', fchoices('orientation', FILTER_SHAPES)));
            groups.push(fgroup('Minimum quality', fchoices('minQuality', FILTER_QUALITIES)));
        }
        const words = h('input', { id: 'filtersWords', type: 'text', placeholder: 'cartoon, 3d, render', spellcheck: 'false', 'aria-label': 'Hide words', value: state.filters.exclude || '' });
        words.addEventListener('change', () => setFilter('exclude', words.value.trim()));
        groups.push(fgroup('Hide results with these words', h('label', { class: 'mini-search' }, words)));
        panel.querySelector('.ffoot').before(...groups);
        syncFilterPills();
    }
    // Everything that shows filter state: the button's count, and the open panel's groups (rebuilt only when the view changes).
    let filtersPaintedFor = '';
    function paintFilters() {
        if ($('#filtersPanel').hidden) {
            const n = activeFilterCount();
            $('#filtersCount').textContent = String(n);
            $('#filtersCount').hidden = !n;
            filtersPaintedFor = '';
            return;
        }
        const view = `${state.site}|${state.kind}|${state.collKind}`;
        if (view !== filtersPaintedFor) { filtersPaintedFor = view; paintFiltersPanel(); } else syncFilterPills();
    }

    // Small popover menus (sound, more): one open at a time, closed by a click elsewhere or Escape.
    function closeMenus(except) {
        if ($('#soundMenu') !== except) $('#soundMenu').hidden = true; // opened by right-click, so it has no button in the loop below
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
            btn?.focus();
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
        const row = e.target.closest('#scopeTabs, #kindChips, #siteTabs');
        if (row) {
            const btns = [...row.querySelectorAll('button')].filter(b => !b.hidden);
            const i = StockMenuNav.step(btns.length, btns.indexOf(e.target), e.key, 'h');
            if (i >= 0) { e.preventDefault(); btns[i].focus(); }
        }
    });

    // Under the sub bar, 150 px in from the right edge (12 px on a narrow window).
    function placeFilters() {
        const p = $('#filtersPanel'), wrap = p.parentElement.getBoundingClientRect();
        const w = Math.min(400, window.innerWidth - 24);
        p.style.left = `${Math.round(window.innerWidth - Math.min(150, Math.max(12, window.innerWidth - 12 - w)) - w) - wrap.left}px`;
        p.style.top = `${Math.round($('#resultsBar').getBoundingClientRect().bottom + 6) - wrap.top}px`; // whole screen pixels keep the text sharp
    }
    window.addEventListener('resize', () => { if (!$('#filtersPanel').hidden) placeFilters(); });
    function setFiltersOpen(open) {
        $('#filtersPanel').hidden = !open;
        $('#filtersBtn').setAttribute('aria-expanded', String(open));
        filtersPaintedFor = '';
        if (!open) return;
        closeMenus();
        placeFilters();
        paintFilters();
        loadFilterLists();
    }
    // The Tag and Project pills need the library's lists; the panel shows at once and fills them in.
    async function loadFilterLists() {
        const [tags, projects] = await Promise.all([api.tagList().catch(() => []), api.projectList().catch(() => [])]);
        filterLists.tags = tags;
        filterLists.projects = projects;
        if (!$('#filtersPanel').hidden) { filtersPaintedFor = ''; paintFilters(); }
    }

    // Click on a card's tag: everything with that tag, in the Library or your folders.
    function showTag(name, item) {
        if (!taggable()) state.site = item && item.source === 'folders' ? 'folders' : 'library';
        state.filters.tag = name;
        syncControls();
        filtersChanged();
        toast(`Showing everything tagged “${name}”.`, '', { label: 'Show all', run: () => { state.filters.tag = ''; filtersChanged(); } });
    }

    // A clickable chip in the player: filter the results by it.
    function applyFilter(key, value) {
        state.filters[key] = value;
        syncControls();
        filtersChanged(key);
        toast('Filtered by that tag.', '', { label: 'Undo', run: () => { state.filters[key] = DEFAULT_FILTERS[key]; syncControls(); filtersChanged(); } });
    }

    function filtersChanged(explicitKey) {
        if (searchSession) {
            if (Object.hasOwn(SD.DEFAULT_FILTERS, explicitKey)) searchSession.explicit[explicitKey] = state.filters[explicitKey];
            for (const key of Object.keys(SD.DEFAULT_FILTERS)) {
                if (state.filters[key] !== searchSession.lastFilters[key]) searchSession.explicit[key] = state.filters[key];
            }
            searchSession.lastFilters = { ...state.filters };
        }
        paintFilters();
        runSearch(true);
    }

    $('#filtersBtn').addEventListener('click', () => setFiltersOpen($('#filtersPanel').hidden));
    $('#filtersDone').addEventListener('click', () => setFiltersOpen(false));
    $('#filtersReset').addEventListener('click', clearFilters);
    // Sort is the one filter left on a form control: a hidden select the sort menu drives.
    function onFilterChange(e) {
        const el = e.target.closest('[data-f]');
        if (!el) return;
        state.filters[el.dataset.f] = el.value;
        filtersChanged(el.dataset.f);
    }
    $('#resultsBar').addEventListener('change', onFilterChange);
    // Escape closes Filters from its button too (focus stays there after a mouse click).
    $('#filtersBtn').addEventListener('keydown', e => {
        if (e.key === 'Escape' && !$('#filtersPanel').hidden) { e.preventDefault(); setFiltersOpen(false); }
    });
    $('#filtersPanel').addEventListener('keydown', e => {
        if (e.key === 'Escape') { setFiltersOpen(false); $('#filtersBtn').focus(); }
    });
    document.addEventListener('mousedown', e => {
        if (!$('#filtersPanel').hidden && !e.target.closest('.filters')) setFiltersOpen(false);
    });

    // ---------- searching ----------

    // What a search for `query` on `page` sends: the current type and filters (also used by the action palette's random picks).
    function searchParams(query, page, source = state.site, { site = state.site, filters: picked = state.filters } = {}) {
        // Slash picks win for this search only: never saved, never written into searchSession.explicit.
        const f = { ...(searchSession && !['disk', 'folders', 'library', 'collections'].includes(site)
            ? { ...picked, ...SD.resolve(searchSession.defaults, state.kind, source, searchSession.explicit) } : picked), ...state.slash };
        const audio = isSound(state.kind);
        const filters = {
            hideAi: f.hideAi, exclude: f.exclude, commercialOnly: f.commercialOnly, hideShortForm: !!f.hideShortForm,
            libShow: site === 'folders' && state.kind === 'video' ? f.libShow || '' : '',
            fps: site === 'folders' && state.kind === 'video' ? f.fps || '' : '',
            minQuality: audio || (searchSession && state.kind === 'texture') ? '' : f.minQuality,
            maxLength: state.kind === 'video' || audio ? Number(f.maxLength) || 0 : 0,
            // Only where the Filters panel shows its button (core/filterpills.js).
            cc0Only: audio && !['library', 'folders', 'disk', 'collections'].includes(site) && !!f.cc0Only,
        };
        return {
            query, kind: state.kind, page,
            orientation: audio ? undefined : f.orientation || undefined,
            minQuality: filters.minQuality || undefined,
            sort: f.sort,
            maxDuration: audio && filters.maxLength ? filters.maxLength : undefined,
            cc0Only: filters.cc0Only,
            commercialOnly: f.commercialOnly,
            gifType: state.kind === 'gif' ? f.gifType || 'gifs' : undefined,
            tag: ['library', 'folders'].includes(site) ? f.tag || '' : undefined,
            filters,
            ...(state.editing ? { groupsOnly: true } : {}),
        };
    }

    // Same day, type and query give the same order: the day keeps a result list stable, tomorrow shuffles it.
    const mixSeed = () => { const d = new Date(); return `${window.__mixDay || `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`}|${state.kind}|${state.query}`; };

    // The calls that fill one page of a Scope. `args` is exactly what is sent; `req` numbers a foreground search.
    function callsFor(site, page, { filters = state.filters, req } = {}) {
        const params = searchParams(state.query, page, site, { site, filters });
        const extraKinds = StockKinds.withMerged(state.settings, state.kind).slice(1);
        const also = extraKinds.length ? { alsoKinds: extraKinds } : {};
        const gen = req ? { gen: req } : {};
        const call = (name, method, args) => ({ name, args, run: () => api[method](args) });
        const out = { calls: [], missingKeys: [], unsupported: null };
        if (site === 'collections') {
            if (currentCollection()) out.calls = [call('collections', 'collectionItems', { id: state.collection, query: state.query, kind: state.collKind, filters: params.filters })];
        } else if (site === 'library' || (site === 'folders' && filters.project)) {
            const merged = StockKinds.withMerged(state.settings, state.kind);
            out.calls = [call('library', 'library', { query: state.query, kind: merged.length > 1 ? merged : state.kind, filters: { ...params.filters, orientation: params.orientation }, tag: params.tag, project: filters.project || 'current', page })];
        } else if (site === 'all') {
            const inAll = n => !(state.settings.notInAll || []).includes(n);
            const supportsKind = src => [state.kind, ...extraKinds].some(k => src.kinds.includes(k) && !src.notInAllKinds?.includes(k));
            const names = state.sources.filter(src => siteOn(src.name) && inAll(src.name) && supportsKind(src) && !(page > 1 && state.exhausted.includes(src.name))).map(src => src.name);
            out.missingKeys = names.filter(n => !hasKey(n));
            out.calls = names.filter(n => !out.missingKeys.includes(n))
                .map(n => call(n, 'search', { ...searchParams(state.query, page, n, { site, filters }), ...also, site: n, forAll: true, ...gen }));
            if (!out.calls.length && !out.missingKeys.length) out.unsupported = `None of the sites offer ${KIND_LABEL[state.kind]}.`;
        } else {
            out.calls = [call(site, 'search', { ...params, ...also, site, skip: page > 1 ? state.exhausted : [], ...gen })];
        }
        return out;
    }

    // ---------- ready Scopes (core/scopepages.js) ----------
    // Which kept page a site belongs to; null: not kept (Collections, Project, the Library with a Project filter).
    const readyScope = site => (projectView() ? null : ({ folders: 'library', disk: 'folders' })[site] || (scopeOf(site) === 'online' ? 'online' : null));
    const diskCalls = () => {
        const args = { path: disk.path, kind: state.collKind, query: state.query };
        return [{ name: 'disk', args, run: () => api.disk(args) }];
    };
    // Every call's kept answer, or null.
    function takeReady(scope, calls) {
        if (!calls.length) return null;
        const hits = calls.map(c => readyPages.take(scope, c.name, readyPages.keyOf(c.name, c.args)));
        const missed = calls[hits.findIndex(h => !h)];
        if (devOn()) api.log('info', missed ? `ready miss: ${scope} (${missed.name}: ${readyPages.why(scope, missed.name, readyPages.keyOf(missed.name, missed.args)).replace(' ', '-')})` : `ready hit: ${scope}`);
        return missed ? null : hits;
    }
    function markReady() { readyFill = true; $('#grid').dataset.ready = '1'; }
    // The first cards' pictures are cached: show them in the same frame.
    function showReadyPics() {
        for (const img of [...$('#grid').querySelectorAll('img[data-src]')].slice(0, 36)) if (!img.getAttribute('src')) img.src = img.dataset.src;
    }
    const answerOf = (c, response) => ({ name: c.name, key: readyPages.keyOf(c.name, c.args), response });
    const fetchAnswers = calls => Promise.all(calls.map(async c => answerOf(c, await c.run())));
    // Keeps a Scope's page; a local one also gets the thumbnails of its first cards.
    function keepPage(scope, answers) {
        readyPages.put(scope, { calls: answers });
        if (scope === 'online') return Promise.resolve();
        return Promise.all(answers.map(a => fillLocalThumbs(a.response.items || sortedFiles(a.response.files))));
    }
    async function fillLocalThumbs(items, n = 12) {
        fetchBands(items);
        const need = items.slice(0, n).filter(i => i.source === 'folders' && !i.localThumb && !i.thumb && (i.kind !== 'audio' || i.playlist));
        await Sel.pool(need, 4, async item => {
            const p = await api.localThumb(item.key).catch(() => null);
            if (p) item.localThumb = p;
        });
        await warmPics(items, n);
    }
    const pageSig = responses => JSON.stringify(responses.map(r => [(r.items || r.files).map(i => i.key), (r.hiddenItems || []).map(i => i.key), r.counts, r.subs, r.total]));
    // Files can change outside the panel: a local page just shown from memory is read again, quietly.
    async function revalidate(scope, was, req) {
        const gen = readyGen;
        try {
            const answers = await fetchAnswers(scope === 'folders' ? diskCalls() : callsFor('folders', 1).calls);
            if (gen !== readyGen || pageSig(answers.map(a => a.response)) === was) return;
            await keepPage(scope, answers);
            const box = $('#scroller');
            if (req === state.reqId && box.scrollTop < box.clientHeight && !listView && !albumPanel.key && !editMode && !groupSel.size && state.playerIndex < 0) runSearch(true);
        } catch { /* the kept page stays */ }
    }
    // A download that ends while the Library is open adds a file there: show it and its counts.
    async function recountLibrary() {
        if (state.site !== 'folders' || state.loading || editMode || !state.libCounts) return;
        const req = state.reqId, had = JSON.stringify(state.libCounts);
        const answers = await fetchAnswers(callsFor('folders', 1).calls).catch(() => null);
        const counts = answers?.[0]?.response.counts;
        if (!counts || req !== state.reqId || JSON.stringify(counts) === had) return;
        const box = $('#scroller');
        // Reading the page again would lose your place or selection: then only the numbers change.
        if (box.scrollTop < box.clientHeight && !listView && !albumPanel.key && !groupSel.size && state.playerIndex < 0) {
            await keepPage('library', answers);
            runSearch(true);
        } else { state.libCounts = counts; paintCrumb(); }
    }
    // Gets the local Scopes you are not on ready, once the panel is idle. Online is never fetched here.
    function prepareScopes() {
        clearTimeout(readyTimer);
        readyTimer = setTimeout(() => requestIdleCallback(async () => {
            if (state.loading || editMode || document.querySelector('dialog[open]')) return;
            for (const scope of ['library', 'folders']) {
                if (scope === readyScope(state.site) || (scope === 'library' && !siteKinds('folders').includes(state.kind))) continue;
                try {
                    const calls = scope === 'folders' ? diskCalls() : callsFor('folders', 1, { filters: { ...DEFAULT_FILTERS, project: '' } }).calls;
                    if (calls.every(c => readyPages.take(scope, c.name, readyPages.keyOf(c.name, c.args)))) continue;
                    const gen = readyGen, answers = await fetchAnswers(calls);
                    if (gen === readyGen) await keepPage(scope, answers);
                } catch { /* fetched when you go there */ }
            }
        }, { timeout: 3000 }), 1500);
    }

    const libViewKey = () => JSON.stringify([state.site, state.kind, state.query, state.filters]);

    // "All" asks every site separately and shows each site's results as soon as they arrive,
    // so one slow site (Openverse can take 15 s) doesn't hold up the rest.
    async function runSearch(reset, soft = false, resolvedLink = null) {
        // A new search (also a tab or type switch) is for what the bar shows now.
        if (reset) {
            state.linkRequest = null;
            state.searchText = $('#q').value;
            const query = searchQuery();
            if (query !== state.query) { state.query = query; beginSearchSession(); }
            paintStar();
        }
        const keep = reset && soft && bandsApplied;
        readyFill = false;
        delete $('#grid').dataset.ready;
        if (reset) {
            closeAlbumPanel(); albumPrep.clear(); leavePlaylistView(); if (groupSel.size) clearGroupSel(); inlineOpen.clear(); inlineApplied = false; resetGalleries();
            // Kept franchises show their old albums until the new ones arrive.
            if (keep) for (const key of inlineCache.keys()) inlineStale.add(key);
            else {
                bandsApplied = false; bandShown = null; bandCache.clear();
                $('#grid').classList.remove('bands'); delete $('#scroller').dataset.bands;
                inlineCache.clear(); inlineStale.clear(); bandLoading.clear();
            }
        }
        if (isLink(state.query)) return runLink(state.query, resolvedLink);
        const req = ++state.reqId;
        if (reset) {
            state.filteredPages = 0;
            state.page = 1; state.pageFailed = false; state.items = []; state.resultTotal = 0; state.keys = new Set(); state.exhausted = []; state.mixCarry = new Map(); state.hasMore = false;
            if (state.site === 'collections') syncAddAll();
            state.dupeCount = 0; state.hiddenCount = 0;
            resetHidden();
            const view = libViewKey();
            if (view !== state.libView) { state.libView = view; state.libCounts = null; }
            stopHover();
            fetchAllAhead([], true);
            if (!keep) {
                releaseCardObservers();
                $('#grid').replaceChildren(...(editMode ? [h('div', { class: 'skeleton sk-band' }), h('div', { class: 'skeleton sk-band' })] : []), ...Array.from({ length: 12 }, () => h('div', { class: 'skeleton' })));
                $('#grid').classList.remove('tracklist'); if (editMode) paintEditBar();
                $('#scroller').scrollTop = 0;
            }
            $('#resultInfo').replaceChildren(''); // the old count must not name the new type
            $('#empty').hidden = true;
            clearSearchNotices();
        }
        state.loading = true;
        $('#moreBtn').hidden = true;

        if (state.site === 'disk') return paintDisk(req, state.page > 1 && !!disk.view, reset);
        const { calls, missingKeys, unsupported } = callsFor(state.site, state.page, { req });
        const agg = { errors: [], hidden: 0, hasMore: false, exhausted: [...state.exhausted, ...missingKeys], totals: {}, unsupported, missingKeys };
        const scope = reset && state.page === 1 && !editMode ? readyScope(state.site) : null;
        const gen = readyGen, answers = [];
        const hits = scope ? takeReady(scope, calls) : null;
        if (hits) markReady();
        agg.pending = new Set(state.site === 'all' ? calls.map(c => c.name) : []);
        agg.started = performance.now();
        let cleared = !reset || keep;
        // Emptying the grid, and the first masonry layout, drop the scroll position: put it back after both.
        let heldTop = null;
        const clearSkeletons = () => { if (!cleared) { heldTop = $('#scroller').scrollTop; $('#grid').replaceChildren(); cleared = true; } };
        const holdScroll = () => { if (heldTop !== null) { layoutMasonry(); $('#scroller').scrollTop = heldTop; heldTop = null; } };

        // After the soft budget the result line names the sites still working (nothing is dropped).
        // Sites' pages wait here until every site has answered (or the soft budget passes), then are shown
        // mixed (a1 b1 a2 ...) instead of one site's block after another. Cards already shown never move.
        let buffered = [];
        const flush = () => {
            if (req !== state.reqId || (!buffered.length && !(!calls.length && state.mixCarry.size))) return;
            // Sites answer in any order; the mix must not depend on it.
            const answered = buffered.sort((a, b) => calls.findIndex(c => c.name === a.name) - calls.findIndex(c => c.name === b.name)); buffered = [];
            // Items a site could not show last time (kept so no site fills a page) go in front of its new page.
            const lists = answered.map(l => ({ name: l.name, items: [...(state.mixCarry.get(l.name) || []), ...l.items] }));
            for (const [n, c] of state.mixCarry) if (!lists.some(l => l.name === n)) lists.push({ name: n, items: c });
            clearSkeletons();
            const mixed = StockSiteSplit.mixLists(lists.map(l => l.items), mixSeed());
            state.mixCarry = new Map(lists.map((l, i) => [l.name, mixed.carry[i]]).filter(([, c]) => c.length));
            const all = state.site === 'folders' ? LV.libraryOrder(browseVisible(mixed.items)) : browseVisible(mixed.items);
            // Same key from two sites (or two pages) = same clip: shown once.
            const fresh = all.filter(i => !state.keys.has(i.key));
            for (const i of fresh) state.keys.add(i.key);
            // A clip that turns up unfiltered after all leaves the dimmed ones.
            const again = new Set(state.hiddenShown ? fresh.map(i => i.key) : []);
            if (again.size) state.items = state.items.filter(i => !(i.byFilter && again.has(i.key)));
            // New results go before the ones shown despite the filters.
            const at = state.items.findIndex(i => i.byFilter);
            if (at < 0) state.items.push(...fresh); else state.items.splice(at, 0, ...fresh);
            if (!bandsOn()) {
                if (again.size) for (const c of $('#grid').querySelectorAll(':scope > .by-filter')) if (again.has(c.dataset.key)) c.remove();
                const first = at < 0 ? null : $('#grid').querySelector(':scope > .by-filter');
                if (first) first.before(...fresh.map(cardFor)); else $('#grid').append(...fresh.map(cardFor));
            }
            if (fresh.length) startupMark('firstResults');
            fetchAllAhead(fresh);
            agg.fresh = (agg.fresh || 0) + fresh.length;
            state.dupeCount += all.length - fresh.length;
            updateResultInfo(agg);
            if (fresh.length) $('#empty').hidden = true;
            paintLibView({ more: !reset });
            holdScroll();
        };
        const budget = setTimeout(() => { if (req === state.reqId) { flush(); updateResultInfo(agg); } }, StockSearchWait.SOFT_BUDGET_MS);
        const was = hits && pageSig(hits);
        await Promise.all(calls.map((c, at) => (hits ? Promise.resolve(hits[at]) : c.run()).then(async r => {
            agg.pending.delete(c.name);
            if (req !== state.reqId) return;
            if (scope && !hits) answers.push(answerOf(c, structuredClone(r))); // before the panel changes the items
            if (reset && !keep && !hits) await Promise.all([warmPics(r.items, Math.ceil(36 / calls.length) + 2), fetchBands(r.items)]);
            if (req !== state.reqId) return;
            if (r.counts && state.page === 1) state.libCounts = r.counts;
            buffered.push({ name: c.name, items: r.items });
            addHidden(r.hiddenItems);
            agg.errors.push(...(r.errors || []));
            agg.hidden += r.hidden || 0;
            agg.hasMore = agg.hasMore || !!r.hasMore;
            agg.unsupported = agg.unsupported || r.unsupported || null;
            Object.assign(agg.totals, r.totals || {});
            if (state.site === 'all') { if (!r.hasMore) agg.exhausted.push(c.name); } else agg.exhausted = r.exhausted || [];
            state.dupeCount += r.duplicates || 0;
            state.hiddenCount += r.hidden || 0;
            if (!agg.pending.size) flush(); else updateResultInfo(agg);
        }).catch(e => {
            agg.pending.delete(c.name);
            if (req !== state.reqId) return;
            agg.errors.push({ source: c.name, message: `${SITE_LABEL[c.name] || c.name}: ${e.message}` });
            if (!agg.pending.size) flush();
            updateResultInfo(agg);
        })));
        clearTimeout(budget);
        flush();

        if (req !== state.reqId) return; // a newer search started meanwhile
        state.loading = false;
        if (['folders', 'library'].includes(state.site)) refreshEditActions();
        clearSkeletons();
        holdScroll();
        state.exhausted = agg.exhausted;
        state.hasMore = agg.hasMore || state.mixCarry.size > 0;
        // A failed next page stays on offer through the button (scrolling would only repeat the error).
        const back = StockLoadMore.retryPage({ reset, calls: calls.length, errors: agg.errors.length, fresh: agg.fresh || 0, page: state.page });
        if (back !== null) { state.page = back; state.hasMore = true; state.pageFailed = true; }
        // Sites without a key are simply left out (Settings → Sites says "needs a key").
        if (reset || agg.errors.length) showNotices(agg.errors);
        updateResultInfo(agg);
        if (scope && !hits && calls.length && answers.length === calls.length && !agg.errors.length && gen === readyGen) keepPage(scope, answers);

        // The filters hid a whole page: fetch the next one by itself (a few times at most).
        if (!agg.fresh && agg.hidden && state.hasMore && state.filteredPages < StockLoadMore.filteredRetries(asksYoutube())) {
            state.filteredPages += 1;
            state.page += 1;
            runSearch(false);
            return;
        }
        state.filteredPages = 0;
        if (state.site === 'collections') $('#grid').classList.toggle('audio', state.items.length > 0 && state.items.every(i => i.kind === 'audio'));

        editLoadError = state.editing && !state.items.length && agg.errors.length ? agg.errors[0].message : null;
        if (editLoadError) { notices.set('error', null); paintUngrouped(); } // the card says it
        if (!state.items.length) {
            if (state.editing) paintEditEmpty();
            else if (agg.unsupported) {
                showEmpty(`No ${KIND_LABEL[state.kind]} on ${SITE_LABEL[state.site]}`, agg.unsupported, suggestionFor());
            } else if (state.site === 'folders' && !(state.settings.localFolders || []).length && !(state.settings.linkedPaths || []).length) {
                showEmpty('No folders added yet', 'Add folders with your own textures, packs or downloads. They become searchable here and in “All”, and files are used where they are.',
                    h('button', { class: 'btn primary', text: 'Add your folders', onclick: () => openSettings('library') }));
            } else if (state.site === 'folders' && !state.hiddenCount && !agg.errors.length) {
                showEmpty(state.query ? 'No results' : `No ${KIND_LABEL[state.kind]} in your Library yet`, state.query
                    ? `Nothing in your Library matches “${state.query}”.`
                    : `${cap(KIND_LABEL[state.kind])} you download, and those in the folders you add in Settings → Library, show up here.`);
            } else if (state.hiddenCount) {
                showEmpty('Everything was filtered out', `The filters hid ${state.hiddenCount} results.`,
                    h('button', { class: 'btn', text: 'Open filters', onclick: () => setFiltersOpen(true) }));
            } else if (state.site === 'collections') {
                showCollectionsEmpty();
            } else if (state.site === 'library') {
                showEmpty('Nothing here yet', state.query ? `No ${KIND_LABEL[state.kind]} in this view match “${state.query}”.` : (state.filters.project || 'current') === 'current' ? `${cap(KIND_LABEL[state.kind])} you add to this project show up here. The Project filter above the results can show other projects.` : `No ${KIND_LABEL[state.kind]} used in that project yet.`);
            } else if (!agg.errors.length) {
                showEmpty('No results', state.query ? `Nothing for “${state.query}”. Try a simpler word.` : '');
            } else {
                showEmpty('No results', agg.errors[0].message);
            }
        } else {
            $('#empty').hidden = true;
        }
        $('#moreBtn').hidden = !state.hasMore;
        paintLibView({ more: !reset });
        if (hits) { showReadyPics(); if (scope !== 'online') revalidate(scope, was, req); }
        state.viewportFill = !!agg.fresh;
        queueViewportFill();
        watchMore($('#moreBtn'));
        if (reset) prepareScopes();
    }

    // A pasted link: what's behind it, as one or two cards (a YouTube link with a playlist gives both).
    async function runLink(url, resolvedLink) {
        leavePlaylistView();
        inlineOpen.clear(); inlineCache.clear(); bandLoading.clear(); inlineApplied = false; resetGalleries();
        const req = ++state.reqId;
        state.page = 1; state.items = []; state.resultTotal = 0; state.keys = new Set(); state.exhausted = []; state.mixCarry = new Map(); state.hasMore = false;
        state.dupeCount = 0; state.hiddenCount = 0; state.loading = true;
        resetHidden();
        stopHover();
        releaseCardObservers();
        $('#grid').replaceChildren(h('div', { class: 'skeleton' }));
        $('#empty').hidden = true;
        clearSearchNotices();
        $('#moreBtn').hidden = true;
        $('#resultInfo').replaceChildren('Looking up the link…');
        try {
            const r = resolvedLink || await api.resolveLink(url, state.kind);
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

    // ---------- what the filters hid ----------
    // One line above the results. The hidden ones wait in state.hiddenItems, never in state.keys.
    const stillHidden = () => state.hiddenItems.filter(i => !state.keys.has(i.key));
    function resetHidden() {
        state.hiddenItems = []; state.hiddenShown = false;
        paintHiddenNote();
    }
    function addHidden(list) {
        if (!list?.length) return;
        const have = new Set(state.hiddenItems.map(i => i.key));
        const added = browseVisible(list).filter(i => !have.has(i.key) && have.add(i.key));
        for (const i of added) i.byFilter = true;
        state.hiddenItems.push(...added);
        if (state.hiddenShown) showHidden(added.filter(i => !state.keys.has(i.key)));
    }
    function showHidden(items) {
        state.items.push(...items);
        if (bandsOn() || galleriesOn()) paintLibView();
        else $('#grid').append(...items.map(cardFor));
        fetchAllAhead(items);
    }
    function toggleHidden() {
        state.hiddenShown = !state.hiddenShown;
        for (const i of state.items) if (i.byFilter && i.playlist && blockOf(i.key)) collapseInline(i.key);
        state.items = state.items.filter(i => !i.byFilter);
        if (state.hiddenShown) showHidden(stillHidden());
        else if (bandsOn() || galleriesOn()) paintLibView();
        else for (const c of $('#grid').querySelectorAll(':scope > .by-filter')) c.remove();
        // What the empty page said stays as it was, for when the hidden ones go again.
        $('#empty').hidden = !!state.items.length;
        layoutMasonry(); paintLegend(); paintHiddenNote();
    }
    function paintHiddenNote() {
        const box = $('#hiddenNote'), n = stillHidden().length;
        box.hidden = !n || editMode || !!listView;
        box.replaceChildren(h('span', { text: `${n} hidden by your filters ·` }),
            h('button', { type: 'button', text: state.hiddenShown ? 'Hide them again' : 'Show them', onclick: toggleHidden }));
    }

    function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

    function suggestionFor() {
        if (state.site === 'all') return null; // already there: the button would only reload the same empty view
        return h('button', { class: 'btn', text: `Search ${KIND_LABEL[state.kind]} on all sites`, onclick: () => switchTo('all', state.kind) });
    }

    function switchTo(site, kind) {
        if (editMode && site !== 'folders') return askLeave(() => switchTo(site, kind));
        const changed = state.site !== site || state.kind !== kind;
        state.site = site; state.kind = kind;
        if (changed) beginSearchSession(true);
        syncControls(); runSearch(true);
    }

    function showEmpty(title, text, extra) {
        const el = $('#empty');
        el.replaceChildren(h('h3', { text: title }), h('div', { text: text || '' }), extra || '');
        el.hidden = false;
    }

    // One notice at a time, bottom left (core/noticequeue.js decides which). A notice is
    // { title, text, tone: danger | warn | info | muted, action: { label, run }, closable }.
    const notices = window.StockNoticeQueue.createNoticeQueue(paintNotice);
    const TONES = { danger: 'var(--danger)', warn: 'var(--warn)', info: 'var(--info)', muted: 'var(--text-3)' };
    function paintNotice() {
        const n = notices.current(), box = $('#notices');
        if (!n) { box.replaceChildren(); return; }
        box.replaceChildren(h('div', { class: 'notice card-p', 'data-notice': n.id, style: `--tone:${TONES[n.tone] || TONES.muted}` },
            h('div', { class: 'grow' }, h('div', { class: 'notice-t', text: n.title }), n.text ? h('div', { class: 'notice-d t2', text: n.text }) : null),
            n.action ? h('button', { class: 'btn sm', type: 'button', text: n.action.label, onclick: () => { n.action.run?.(); if (n.action.dismiss !== false) notices.dismiss(n.id); } }) : null,
            n.closable ? h('button', { class: 'btn icon ghost sm', type: 'button', 'aria-label': 'Hide this notice', onclick: () => notices.dismiss(n.id) }, icon('close')) : null));
    }
    function clearSearchNotices() { notices.set('error', null); if (!hintDismissed) notices.set('key', null); }
    function showNotices(errors, missingKeys = []) {
        const e = errors[0];
        notices.set('error', e ? { title: e.message, text: errors.length > 1 ? `${errors.length - 1} more problem${errors.length > 2 ? 's' : ''} with this search.` : '', tone: 'danger',
            action: e.needsKey ? { label: 'Open settings', run: () => openSettings('sites') } : { label: 'OK' } } : null);
        const site = missingKeys[0];
        if (site && !hintDismissed) {
            notices.set('key', { title: `${site} has no key yet`, text: missingKeys.length > 1 ? `Also needed for ${missingKeys.slice(1).join(' and ')}. Paste your key to search, or turn the site off.` : 'Paste your key to search it, or turn it off.', tone: 'muted',
                action: { label: 'Add key', run: () => { hintDismissed = true; openSettings('sites'); setTimeout(() => document.querySelector(`#settings [aria-label="Add API key for ${site}"]`)?.click(), 80); } }, closable: true });
        } else if (!site) notices.set('key', null);
    }
    let hintDismissed = false;

    // YouTube's bot check: one message (kept over new searches) while the main process pauses its
    // lookups, instead of previews quietly not playing.
    let botUntil = 0;
    function paintBotNotice() {
        const until = new Date(botUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        notices.set('bot', Date.now() >= botUntil ? null : {
            title: `YouTube previews paused until ${until}`,
            text: 'YouTube requested verification. Previews wait until then. Downloads still try until YouTube refuses one.',
            tone: 'danger', closable: true,
            action: { label: 'Site cookies', run: () => {
                openSettings('downloads');
                const field = $('#setting-ytdlpCookies');
                field.scrollIntoView({ block: 'center' });
                field.focus();
            } },
        });
    }
    api.onYtdlpNotice(({ botCheckUntil, resumed }) => {
        const fresh = Date.now() >= botUntil;
        botUntil = botCheckUntil;
        paintBotNotice();
        if (fresh && !resumed) toast('YouTube requested verification. Previews are paused.', 'err');
        clearTimeout(paintBotNotice.timer);
        paintBotNotice.timer = setTimeout(paintBotNotice, Math.max(0, botUntil - Date.now()));
    });

    function updateResultInfo(result) {
        if (state.site === 'collections') syncAddAll();
        const n = state.items.filter(i => !i.inlineOf && !i.byFilter).length;
        // The sites' own totals are the count when they gave them; otherwise what has loaded so far.
        const found = Object.values(result.totals || {}).reduce((sum, t) => sum + (Number(t) || 0), 0);
        const shown = state.site !== 'collections' && found > n ? found.toLocaleString() : n;
        // The Library's own total counts files the filters hide; its footer counts leave them out (and franchises, which all come with page 1).
        const lib = state.site === 'folders' && state.libCounts;
        state.resultTotal = state.site === 'collections' ? n : lib ? lib.groups + lib.ungrouped + state.items.filter(i => LV.isFranchise(i) && !i.inlineOf && !i.byFilter).length : Math.max(found, n);
        const txt = n ? `${shown} ${state.site === 'collections' ? (n === 1 ? 'item' : 'items') : COUNT_LABEL[state.kind] || KIND_LABEL[state.kind]}` : '';
        const bits = [];
        // One count; hovering it names how many each site found. Settings → Appearance can switch it off.
        if (txt && state.site !== 'folders' && state.settings.showResultCount !== false) { // the Library has its own footer line (paintCrumb)
            const count = h('span', { class: 'count', text: txt });
            const by = result.totals && state.site === 'all' ? Object.entries(result.totals).filter(([, t]) => t) : [];
            const row = (a, b, cls) => h('div', { class: cls || '' }, h('span', { text: a }), h('span', { text: b.toLocaleString() }));
            if (by.length) {
                count.className = 'count-tip';
                count.tabIndex = 0;
                count.append(h('span', { class: 'tip', role: 'tooltip' }, ...by.map(([s, t]) => row(SITE_LABEL[s], t)), ...(by.length > 1 ? [row('Total', by.reduce((n, [, t]) => n + t, 0), 'total')] : [])));
            }
            bits.push(count);
        }
        if (state.dupeCount) bits.push(h('span', { title: 'The same clip found on two sites is shown once', text: `${state.dupeCount} duplicate${state.dupeCount === 1 ? '' : 's'} merged` }));
        if (state.hiddenCount && editMode) bits.push(h('span', { class: 'hidden-note', text: `${state.hiddenCount} hidden by filters` }));
        const wait = StockSearchWait.pendingNote({ site: state.site, pending: [...(result.pending || [])], elapsedMs: performance.now() - (result.started || 0), labels: SITE_LABEL });
        if (wait) bits.push(h('span', { class: 'pending-note', text: wait }));
        $('#resultInfo').replaceChildren(...bits.flatMap((b, i) => (i ? [' · ', b] : [b])));
        paintLegend();
        paintHiddenNote();
    }

    // The pop-up player's "of M": every result, loaded or not, plus what is shown on top of them (files of open groups, ones the filters hide).
    function playerTotal() {
        const list = state.playerItems || state.items;
        if (state.playerItems || listView) return list.length;
        return Math.max(list.length, state.resultTotal + list.filter(i => i.inlineOf || i.byFilter).length);
    }

    // The licence legend names only the dots on screen; sounds carry their licence in the line under them, and have no Credits link in the footer.
    function paintLegend() {
        const shown = state.items.filter(i => !i.playlist && !i.inlineOf && i.source !== 'folders');
        const risky = i => i.rightsUnknown || i.nc || i.credit;
        const sounds = isSound(state.site === 'collections' ? (state.collKind || 'audio') : state.kind);
        const disk = state.site === 'disk'; // your own files: no licence dots, no credits
        $('#legendFree').hidden = disk || sounds || !shown.some(i => !risky(i));
        $('#legendWarn').hidden = disk || sounds || !shown.some(risky);
        $('#creditsBtn').hidden = disk || (sounds && state.site !== 'folders');
    }

    // Whether this search asks YouTube for its next page (YouTube's tab, or "All" with YouTube in it).
    function asksYoutube() {
        if (state.site === 'youtube') return true;
        if (state.site !== 'all' || state.exhausted.includes('youtube') || !siteOn('youtube') || !hasKey('youtube')) return false;
        const src = state.sources.find(x => x.name === 'youtube');
        return !!src && src.kinds.includes(state.kind) && !(state.settings.notInAll || []).includes('youtube');
    }

    // Online fills the window, then leaves further pages to the button below the results.
    let viewportFillFrame = 0;
    function queueViewportFill() {
        if (viewportFillFrame || state.loading || !state.hasMore || !state.viewportFill || scopeOf(state.site) !== 'online') return;
        viewportFillFrame = requestAnimationFrame(() => {
            viewportFillFrame = 0;
            if (!state.viewportFill || scopeOf(state.site) !== 'online' || state.loading || !state.hasMore) return;
            layoutMasonry();
            const scroller = $('#scroller');
            const sentinelTop = $('#sentinel').getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
            if (StockLoadMore.shouldLoad({
                loading: state.loading, hasMore: state.hasMore && !state.pageFailed, site: state.site, page: state.page,
                fillViewport: true, sentinelTop, viewport: scroller.clientHeight, youtube: asksYoutube(),
            })) {
                state.page += 1;
                runSearch(false);
            }
        });
    }
    const viewportFillObserver = new ResizeObserver(queueViewportFill);
    viewportFillObserver.observe($('#scroller'));
    viewportFillObserver.observe($('#grid'));

    // "One after another": the tracks a placed clip used, so the next clip of the sequence follows it there.
    function keepTracks(keep, r) { return r.fusion ? keep : { ...keep, [r.trackType]: r.track, ...(r.audioTrack ? { audio: r.audioTrack } : {}) }; }

    // A Load more button near the screen presses itself (grid and Edit library's Ungrouped list), three
    // screens early so the next page is there before you reach the end. Views asking YouTube wait until it
    // is really on screen: its pages cost quota and yt-dlp lookups.
    const autoMoreFor = ahead => {
        const obs = new IntersectionObserver(entries => {
            for (const { target, isIntersecting } of entries) {
                if (!target.isConnected) { obs.unobserve(target); continue; }
                const grid = target.id === 'moreBtn';
                if (grid && ahead === asksYoutube()) continue; // the other observer's turn
                if (!grid && !ahead) continue;
                if (isIntersecting && StockLoadMore.shouldPress({
                    setting: state.settings.autoLoadMore, loading: grid && state.loading, hasMore: !grid || state.hasMore,
                    failed: grid && state.pageFailed, fresh: !grid || state.viewportFill,
                })) target.click();
            }
        }, ahead ? { rootMargin: '0px 0px 300% 0px', scrollMargin: '0px 0px 300% 0px' } : {});
        return obs;
    };
    const autoMore = [autoMoreFor(true), autoMoreFor(false)];
    // Observing again reports the button's place anew, even when it never visibly left the screen.
    function watchMore(button) { for (const obs of autoMore) { obs.unobserve(button); obs.observe(button); } }

    let lastScrollTop = 0;
    $('#scroller').addEventListener('scroll', () => {
        const top = $('#scroller').scrollTop;
        const byScroll = top > lastScrollTop;
        lastScrollTop = top;
        if (scopeOf(state.site) === 'online') return;
        if (StockLoadMore.shouldLoad({
            loading: state.loading, hasMore: state.hasMore && !state.pageFailed, site: state.site, page: state.page, byScroll,
            sentinelTop: $('#sentinel').getBoundingClientRect().top, viewport: window.innerHeight, youtube: asksYoutube(),
        })) {
            state.page += 1;
            runSearch(false);
        }
    }, { passive: true });
    $('#moreBtn').addEventListener('click', () => {
        if (state.loading || !state.hasMore) return;
        state.page += 1; state.pageFailed = false; runSearch(false);
    });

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
        layoutMasonry();
        if (card) sc.scrollTop += card.getBoundingClientRect().top - sc.getBoundingClientRect().top - off;
    }
    let sizeSaveTimer = 0;
    const currentStep = () => StockCardSize.stepFor(state.settings.cardSize, sizeKey());
    function setCardSize(step) {
        state.settings.cardSize = StockCardSize.withStep(state.settings.cardSize, sizeKey(), step);
        glide();
        paintCardSize(true);
        redrawWaves();
        clearTimeout(sizeSaveTimer);
        sizeSaveTimer = setTimeout(() => api.saveSettings({ cardSize: state.settings.cardSize }).catch(() => {}), 400);
    }
    // Only cards near the screen are redrawn now; the rest redraw when they scroll close (dirtyWaves).
    function redrawWaves() {
        requestAnimationFrame(() => {
            const cards = [...$('#grid').querySelectorAll('.card.kind-audio')].filter(c => waves.has(c.dataset.key));
            const rects = cards.map(c => c.getBoundingClientRect()); // all reads before any canvas write
            const canvases = cards.map(c => c.querySelector('canvas.wave'));
            const sizes = canvases.map(cv => cv && { w: cv.clientWidth || 300, h: cv.clientHeight || 60 });
            const color = canvases[0] ? getComputedStyle(canvases[0]).color : '';
            const edge = window.innerHeight + 300;
            cards.forEach((c, i) => {
                if (rects[i].bottom > -300 && rects[i].top < edge) drawWave(canvases[i], waves.get(c.dataset.key), { ...sizes[i], color });
                else dirtyWaves.observe(c);
            });
        });
    }
    const dirtyWaves = new IntersectionObserver(entries => {
        for (const en of entries) {
            if (!en.isIntersecting) continue;
            dirtyWaves.unobserve(en.target);
            const p = waves.get(en.target.dataset.key);
            if (p) drawWave(en.target.querySelector('canvas.wave'), p);
        }
    }, { rootMargin: '300px' });
    $('#cardSize').addEventListener('input', e => setCardSize(Number(e.target.value)));

    // ---------- justified rows (chunk 216): Image, Texture, Illustration and GIF keep their real shape, rows fill the width ----------
    const isMasonry = () => state.site !== 'collections' && state.site !== 'disk' && ['image', 'illustration', 'texture', 'gif'].includes(state.kind);
    const cardRatio = card => Number(card.style.getPropertyValue('--ratio')) || 1;
    const ROW_HEIGHT = [90, 120, 150, 190, 240]; // XS S M L XL
    let masonry = { cards: [], ratios: [], rows: null, key: '' };
    let galMotion = null; // { key, open, from } while paintGalleries animates a gallery (chunk 259)
    // Library › Image shows galleries as tiles that open in place (chunk 259); Edit library and the list view keep the old look.
    const galleriesOn = () => isMasonry() && state.site === 'folders' && !editMode && !listView;
    function layoutMasonry() {
        const grid = $('#grid');
        const cards = [...grid.children].filter(c => c.classList.contains('card') && !c.classList.contains('leaving'));
        const on = isMasonry() && cards.length > 0 && !grid.classList.contains('tracklist');
        grid.classList.toggle('masonry', on);
        if (!on) {
            if (masonry.rows) {
                for (const c of masonry.cards) for (const k of ['transform', 'width', 'height', 'contain-intrinsic-size']) c.style.removeProperty(k);
                grid.style.removeProperty('height');
            }
            grid.querySelector(':scope > .gal-tints')?.remove();
            grid.classList.remove('galleries');
            masonry = { cards: [], ratios: [], rows: null, key: '' };
            return;
        }
        const width = grid.clientWidth;
        if (!width) return; // hidden: the ResizeObserver lays it out once it shows
        const gal = galleriesOn();
        grid.classList.toggle('galleries', gal);
        let tintBox = grid.querySelector(':scope > .gal-tints');
        if (gal && !tintBox) { tintBox = h('div', { class: 'gal-tints', 'aria-hidden': 'true' }); grid.prepend(tintBox); masonry.key = ''; }
        if (!gal && tintBox) { tintBox.remove(); masonry.key = ''; }
        const gap = gal ? 8 : parseFloat(StockCardSize.vars(sizeKey(), currentStep())['--grid-gap']); // galleries: tight 8 px, as in the prototype
        const ratios = cards.map(cardRatio);
        const roles = gal ? cards.map(c => c.dataset.role || '').join(',') : '';
        const key = [width, gap, currentStep(), cards.length, ratios.join(','), roles].join('|');
        if (masonry.rows && masonry.key === key && cards.every((c, i) => c === masonry.cards[i])) return;
        const rows = StockJustify.rows(ratios, width, ROW_HEIGHT[currentStep()], gap, gal ? 1.5 : 1);
        let top = 0;
        const rects = [];
        for (const row of rows) {
            let left = 0;
            for (let i = row.start; i < row.end; i++) {
                const w = ratios[i] * row.height, s = cards[i].style;
                s.transform = `translate(${left}px, ${top}px)`; s.width = `${w}px`; s.height = `${row.height}px`;
                s.containIntrinsicSize = `${Math.round(w)}px ${Math.round(row.height)}px`; // content-visibility keeps off-screen tiles at their placed size
                rects.push({ x: left, y: top, w, h: row.height });
                left += w + gap;
            }
            top += row.height + gap;
        }
        grid.style.height = `${Math.max(0, top - gap)}px`;
        masonry = { cards, ratios, rows, key, gap };
        if (gal) paintTints(tintBox, rows, cards, rects);
    }
    // One soft panel behind each open gallery's heading and members, per row (so a gallery that wraps gets one per row).
    // While a gallery opens or closes (galMotion), its tint grows out of the cover and shrinks back into the closed tile.
    function paintTints(box, rows, cards, rects) {
        const list = StockGalleries.tints(rows, cards.map(c => ({ of: c.dataset.of })), rects);
        const old = new Map([...box.children].filter(el => !el.classList.contains('leaving')).map(el => [el.dataset.id, el]));
        const place = (el, r) => { el.style.transform = `translate(${r.x}px, ${r.y}px)`; el.style.width = `${r.w}px`; el.style.height = `${r.h}px`; };
        const m = galMotion, anchor = m && cards.find(c => c.dataset.key === m.key), at = anchor && placedAt(anchor);
        const pad = r => r && { x: r.x - 4, y: r.y - 4, w: r.w + 8, h: r.h + 8 };
        for (const t of list) {
            const id = `${t.of}|${t.row}`;
            let el = old.get(id);
            old.delete(id);
            if (!el) {
                el = h('div', { class: 'gal-tint new', 'data-id': id, 'data-of': t.of });
                box.append(el);
                place(el, (m?.key === t.of && pad(m.from || at)) || t);
                if (m?.open && m.key === t.of) { // last in the stagger, after every member (members may still be fetching, so count from the gallery)
                    el.style.transitionDelay = `${Math.min(((itemByKey(t.of)?.playlist?.count || 0) + 1 + t.row) * 14, 260)}ms`;
                    setTimeout(() => { el.style.transitionDelay = ''; }, GLIDE_STAGGER);
                }
                requestAnimationFrame(() => requestAnimationFrame(() => { el.classList.remove('new'); place(el, el._to); el.style.borderRadius = el._to.radius; }));
            }
            el._to = t;
            const color = itemByKey(t.of)?.group?.color;
            el.style.setProperty('--fc', color ? tagColour(color) : '');
            if (!el.classList.contains('new')) { place(el, t); el.style.borderRadius = t.radius; }
        }
        for (const el of old.values()) {
            if (!at || el.dataset.of !== m.key) { el.remove(); continue; }
            el.classList.add('leaving');
            place(el, pad(at));
            setTimeout(() => el.remove(), 440);
        }
    }
    let masonryRaf = 0;
    const queueMasonry = () => { if (!masonryRaf) masonryRaf = requestAnimationFrame(() => { masonryRaf = 0; layoutMasonry(); }); };
    // Every fill of #grid (search, Load more, link, Library, list view, restore) lands here before paint.
    new MutationObserver(() => { layoutMasonry(); syncGifAutoplay(); }).observe($('#grid'), { childList: true });
    new ResizeObserver(queueMasonry).observe($('#grid'));
    // Sizes the source didn't give: learnt from the loaded thumbnail (the item itself keeps no guessed resolution).
    $('#grid').addEventListener('load', e => {
        const img = e.target;
        if (!(img instanceof HTMLImageElement) || !img.classList.contains('thumb') || img.dataset.still || !img.naturalWidth) return;
        img.classList.add('ok');
        const card = img.closest('.card');
        if (card?.classList.contains('gal') && card.closest('#grid.galleries')) { // a gallery tile keeps a calm shape; its cover only nudges it
            card.dataset.closedRatio = StockGalleries.closedRatio(img.naturalWidth / img.naturalHeight).toFixed(4);
            if (card.dataset.role !== 'head') { card.style.setProperty('--ratio', card.dataset.closedRatio); queueMasonry(); }
            return;
        }
        const own = card && itemByKey(card.dataset.key);
        if (own?.source === 'folders' && own.kind === 'video' && !own.width) return learnShape(own, img.naturalWidth, img.naturalHeight); // a video's thumbnail has its shape
        if (!card || card.dataset.ratioKnown) return;
        card.style.setProperty('--ratio', (img.naturalWidth / img.naturalHeight).toFixed(4));
        card.dataset.ratioKnown = '1';
        queueMasonry();
    }, true);
    // Arrow keys move between tiles (only in masonry, only from a focused card, never while the player is open).
    $('#grid').addEventListener('keydown', e => {
        if (!e.key.startsWith('Arrow') || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !$('#player').hidden || editMode) return;
        let cards = masonry.cards, j;
        const i = cards.indexOf(e.target);
        if (masonry.rows && i >= 0) j = StockJustify.neighbour(masonry.rows, masonry.ratios, i, e.key, masonry.gap);
        else {
            // Other grids: the card whose centre lies nearest in the pressed direction.
            cards = [...$('#grid').querySelectorAll('.card')].filter(c => c.offsetParent !== null); // Library bands nest their cards
            const from = cards.indexOf(e.target);
            if (from < 0) return;
            const r = e.target.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
            let best = Infinity; j = from;
            cards.forEach((c, n) => {
                if (n === from) return;
                const b = c.getBoundingClientRect(), dx = b.left + b.width / 2 - cx, dy = b.top + b.height / 2 - cy;
                if (dx * dir[0] + dy * dir[1] <= 4) return;
                const along = Math.abs(dx * dir[0] + dy * dir[1]), across = Math.abs(dx * dir[1] + dy * dir[0]);
                const score = along + across * 3;
                if (score < best) { best = score; j = n; }
            });
        }
        e.preventDefault();
        if (j !== i && j !== undefined && cards[j] && cards[j] !== e.target) { cards[j].focus({ preventScroll: true }); cards[j].scrollIntoView({ block: 'nearest' }); }
    });

    // GIF autoplay (Settings → Browsing): GIFs on screen play; off by default, and never with reduced motion.
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let gifObserver = null;
    function gifPlay(card) {
        if (card.classList.contains('autoplay') || hover.card === card) return;
        const item = itemByKey(card.dataset.key);
        if (!item || item.playlist) return;
        const img = card.querySelector('img.thumb');
        const animated = item.hoverImage || (/\.gif$/i.test(item.localFile || '') ? fileUrl(item.localFile) : '');
        if (animated) {
            if (!img) return;
            img.dataset.still = img.src; img.src = animated;
        } else {
            // Same animated source the hover preview uses, without its sound, playline or player side effects.
            const src = item.localFile && item.kind !== 'image' ? fileUrl(item.localFile) : item.previewFile ? fileUrl(item.previewFile) : item.preview;
            if (!src || item.kind !== 'video') return;
            const v = showWhenFramed(h('video', { class: 'gif-auto', src, muted: true, loop: true, playsinline: true, preload: 'auto' }));
            v.muted = true;
            const media = card.querySelector('.media');
            media.insertBefore(v, media.querySelector(':scope > .badge, :scope > .flags'));
            v.play().catch(() => {});
        }
        card.classList.add('autoplay');
    }
    function gifStop(card) {
        if (!card.classList.contains('autoplay')) return;
        card.classList.remove('autoplay');
        const v = card.querySelector('video.gif-auto');
        if (v) { unloadMedia(v); v.remove(); }
        const img = card.querySelector('img.thumb');
        if (img && img.dataset.still) { img.src = img.dataset.still; delete img.dataset.still; }
    }
    function syncGifAutoplay() {
        const on = state.kind === 'gif' && state.site !== 'collections' && !!state.settings.gifAutoplay && !reduceMotion.matches;
        if (gifObserver) gifObserver.disconnect(); // re-observed below: drops cards that left the grid
        if (!on) {
            gifObserver = null;
            for (const c of $('#grid').querySelectorAll('.card.autoplay')) gifStop(c);
            return;
        }
        gifObserver ||= new IntersectionObserver(entries => { for (const en of entries) (en.isIntersecting ? gifPlay : gifStop)(en.target); }, { root: $('#scroller'), rootMargin: '0px' });
        for (const c of $('#grid').children) if (c.classList.contains('card')) gifObserver.observe(c);
    }
    reduceMotion.addEventListener('change', syncGifAutoplay);
    let wheelSt = {};
    // A non-passive wheel listener makes every scroll wait on the main thread (text lags, jitter), so it only exists while Ctrl is held.
    const ctrlWheel = e => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const r = StockCardSize.wheel(wheelSt, { deltaY: e.deltaY, deltaMode: e.deltaMode, now: performance.now() });
        wheelSt = r.st;
        if (r.step) setCardSize(currentStep() + r.step);
    };
    const wheelTarget = $('#scroller');
    const armCtrlWheel = on => wheelTarget[on ? 'addEventListener' : 'removeEventListener']('wheel', ctrlWheel, { passive: false });
    window.addEventListener('keydown', e => { if (e.key === 'Control') armCtrlWheel(true); });
    window.addEventListener('keyup', e => { if (e.key === 'Control') armCtrlWheel(false); });
    window.addEventListener('blur', () => armCtrlWheel(false));
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.target.isContentEditable) return;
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
    const isFranchiseSeries = item => !!(item.group && item.group.franchise && item.playlist && item.playlist.folder === 'series');
    const groupName = item => (item.group?.role === 'umbrella' && item.group.division === 'sfx' ? 'Collection' : isFranchiseSeries(item) ? 'Franchise' : GROUP_NAME[item.playlist && item.playlist.folder]) || 'Playlist';
    const groupWord = item => groupName(item).toLowerCase();
    // The card's title without the show name a season repeats ("Cowboy Bebop · Season 1": the bar names the show once).
    const groupFor = item => item.group || (item.inlineOf ? itemByKey(item.inlineOf) : listView?.item)?.group;
    const cardTitle = item => {
        if (item.show && item.title.startsWith(`${item.show} · `)) return item.title.slice(item.show.length + 3);
        // shortcut: strip only three-part or longer numbering; broaden when other prefixes can be distinguished from song names.
        return item.kind === 'audio' && !item.playlist && groupFor(item)?.type === 'album'
            ? item.title.replace(/^\d+(?:\.\d+){2,}\.?\s+(?=\S)/, '') : item.title;
    };
    const listUnit = item => (item.playlist && item.playlist.unit) || (item.kind === 'audio' ? (item.category === 'music' ? 'track' : 'sound') : 'video');
    const isFolderGroup = item => !!(item.playlist && item.playlist.folder);
    // What a group holds: "5 seasons · 173 videos".
    function countText(item) {
        const pl = item.playlist;
        if (!pl) return '';
        const p = pl.parts;
        if (p) {
            const music = isFranchiseSeries(item) && item.group.music ? plural(item.group.music, 'track') : '';
            return [p.seasons ? `${plural(p.seasons, 'season')} · ${plural(p.videos, 'video')}` : '', music].filter(Boolean).join(' · ') || '0 seasons';
        }
        return pl.count ? plural(pl.count, listUnit(item)) : '';
    }

    function groupPresentationFor(item) {
        if (!window.StockAppearance.groupType(item)) return null; // not a group: skip scanning every item for children
        const children = inlineCache.get(item.key)?.items || state.items.filter(child => child.inlineOf === item.key);
        const presentation = window.StockAppearance.groupPresentation(item, state.settings, children);
        return presentation?.explicit ? presentation : null;
    }
    function groupArtwork(presentation) {
        const artwork = h('span', { class: `group-artwork ${presentation.artwork}`, 'aria-hidden': 'true', style: presentation.images.length === 1 ? 'grid-template-columns:1fr' : '' });
        const folder = () => { artwork.classList.add('folder'); artwork.replaceChildren(icon('folder')); };
        if (!presentation.images.length) folder();
        else for (const src of presentation.images) artwork.append(aheadImg({
            src: /^(?:https?:|data:|blob:|file:)/i.test(src) ? src : fileUrl(src), alt: '', draggable: 'false',
            onerror: e => { e.target.remove(); if (!artwork.querySelector('img')) folder(); },
        }));
        return artwork;
    }
    // The line under a result's title: site (online only), size or format, then how free it is (green dot: free for commercial use).
    function vcardSub(item) {
        const online = !['folders', 'library'].includes(state.site) && item.source !== 'folders';
        const bits = [];
        if (online) bits.push(SITE_LABEL[item.source] || item.source);
        if (item.kind === 'video' && !item.gif && item.width && item.height && !item.sizeIsShape) {
            const side = Math.min(item.width, item.height);
            bits.push(side >= 2160 ? '4K' : `${side}p`);
        }
        if (item.kind === 'audio') {
            if (item.format) bits.push(String(item.format).toUpperCase());
            const lic = /^CC/i.test(item.license || '') ? item.license : /pixabay|free|pexels/i.test(item.license || '') ? 'free' : '';
            if (lic) bits.push(lic);
        }
        const warn = item.rightsUnknown || item.nc || item.credit;
        // Your own files: the app does not know their licence, so no dot.
        const dot = item.source === 'folders' ? [] : [h('span', { class: 'lic', style: `background: var(--${warn ? 'warn' : 'ok'})` })];
        return [...dot, bits.join(' · ')];
    }
    const hoverActions = () => h('div', { class: 'hovacts' },
        h('button', { type: 'button', class: 'hov-act', 'data-act': 'add', title: 'Add to timeline', 'aria-label': 'Add to timeline' }, icon('plus')),
        h('button', { type: 'button', class: 'hov-act', 'data-act': 'import', title: 'Media Pool only', 'aria-label': 'Media Pool only' }, icon('pool')));
    const markBand = () => h('div', { class: 'mark-band', hidden: true, title: 'Marked in / out: only this part is added' });
    const cancelButton = () => h('button', { class: 'cancel-dl', 'data-act': 'cancel', title: 'Cancel download', 'aria-label': 'Cancel download' }, icon('close'));
    // Plain cards build these the first time they need them: built up front on every card they took ~100 MB in a big folder.
    // Each goes in after the part named here, where it always sat, so it paints over and under the same things.
    const CARD_PARTS = { hovacts: ['.flags', hoverActions], 'mark-band': ['.playline', markBand], 'cancel-dl': ['.progress', cancelButton] };
    function cardPart(card, name) {
        if (!card.classList.contains('vcard')) return null; // other cards hold all their parts from the start
        const have = card.querySelector(`.${name}`);
        if (have) return have;
        const [before, build] = CARD_PARTS[name], part = build();
        card.querySelector(before).after(part);
        if (name === 'hovacts') paintAdd(card);
        return part;
    }
    function markPicked(card, on) {
        card.classList.toggle('picked', on);
        const box = on && card.classList.contains('vcard') && card.querySelector('.pick');
        if (box && !box.firstChild) box.append(icon('check'));
    }
    // An image's size and file type, shown on hover (images have no duration badge).
    // Texture sites often give no pixel size: then the largest download quality ("8K").
    const imageFacts = item => {
        if (item.kind !== 'image' || item.gif) return [];
        const k = item.texture ? Math.max(0, ...(item.variants || []).map(v => (/^\d+k$/i.test(v.quality) ? parseInt(v.quality, 10) : 0))) : 0;
        const size = item.width && item.height ? `${item.width} × ${item.height}` : k ? `${k}K` : '';
        return size ? [h('span', { class: 'badge facts-tip', text: [size, item.format && String(item.format).toUpperCase()].filter(Boolean).join(' · ') })] : [];
    };

    function cardFor(item, opts = {}) {
        // Plain results (not playlists, folder groups or track rows) are the one Graphite card: thumb, title, a line under it.
        const plain = !item.playlist && !isFolderGroup(item) && !opts.row;
        const media = h('div', { class: plain ? 'media thumb' : 'media' });
        const presentation = groupPresentationFor(item);
        const thumb = item.localThumb ? fileUrl(item.localThumb) : item.thumb;
        const customArt = presentation && (presentation.artwork !== 'cover' || !thumb);
        if (!customArt && !thumb && item.source === 'folders' && (item.kind !== 'audio' || item.playlist)) {
            // Your own images and videos (and album / series covers): made in the background when the card shows.
            media.append(h('img', { alt: '', draggable: 'false', class: 'thumb pending' }));
        }
        if (item.playlist) {
            // A playlist: its cover, how many videos, and "Open playlist".
            if (customArt) media.append(groupArtwork(presentation));
            else if (thumb) media.append(aheadImg({ src: thumb, alt: '', draggable: 'false', class: 'thumb' }));
            media.classList.add('playlist');
        } else if (item.kind === 'audio') {
            // Sounds always show a waveform the panel draws itself; a cover, if there is one, sits beside it.
            const cover = item.thumbIsArt && thumb ? thumb : '';
            if (cover) media.style.setProperty('--cover', `url("${cover}")`);
            media.classList.toggle('has-cover', !!cover);
            // Previews off for this site: no waveform will come, so a note or speaker stands in.
            const mute = previewsOff(item) && !item.localFile && !item.ready;
            if (mute) media.classList.add('no-preview');
            media.append(h('div', { class: 'audio-face' },
                cover ? aheadImg({ class: 'cover', src: cover, alt: '', draggable: 'false' }) : null,
                h('canvas', { class: 'wave' }),
                mute ? icon(item.category === 'music' || state.kind === 'music' ? 'note' : 'volume') : null));
        } else if (thumb) {
            media.append(aheadImg({ src: thumb, alt: '', draggable: 'false', class: 'thumb' }));
        }
        if (item.sticker) media.classList.add('sticker'); // see-through background shows as a checkerboard
        media.classList.add(`src-${item.source}`);
        if (item.playlist) media.append(h('span', { class: 'group-label', text: [cardTitle(item), countText(item)].filter(Boolean).join(' · ') })); // masonry only (CSS)
        // The corner names the source; on your own groups it says what the card is (Album, Series, Season, Clips...).
        // In the Library scope your own files need no "Library" label. Counts and shape go under the title, not on the picture.
        if (isFolderGroup(item)) media.append(h('span', { class: `badge src ${item.source}`, text: groupName(item) }));
        else if (!(['library', 'folders'].includes(state.site) && item.source === 'folders')) media.append(h('span', { class: `badge src ${item.source}`, text: SITE_LABEL[item.source] || item.source }));
        if (!item.playlist && item.duration) media.append(h('span', { class: 'badge dur', text: fmtDuration(item.duration, item.kind) }));
        media.append(h('div', { class: 'flags' }));
        if (plain) media.append(...imageFacts(item));
        else if (!item.playlist) media.append(starButton(item)); // plain cards never show it
        if (!item.playlist) media.append(h('button', { class: 'pick', 'data-act': 'pick', title: 'Pick (or Ctrl-click the card; Shift-click: a range). While anything is picked, a click adds or removes; Esc ends', 'aria-label': 'Pick' }, plain ? null : icon('check'))); // plain: see markPicked
        media.append(h('div', { class: 'playline' }));
        if (!plain && canMark(item)) media.append(markBand());
        media.append(h('div', { class: 'progress' }, h('span')));
        if (!plain) media.append(cancelButton());

        const res = item.width && item.height && !item.sizeIsShape ? `${Math.min(item.width, item.height)}p` : '';
        const epCode = item.epTitle ? `S${String(item.season ?? 1).padStart(2, '0')}E${String(item.episode ?? 0).padStart(2, '0')} · ${item.epTitle}` : '';
        const folderSeries = item.playlist && item.playlist.folder === 'series';
        const sub = h('div', { class: 'sub', title: item.summary || '' }, item.playlist ? [countText(item), folderSeries ? '' : item.author].filter(Boolean).join(' · ') : epCode || item.author || SITE_LABEL[item.source]);
        if (item.source === 'openverse' && item.origin) sub.append(` · ${ORIGIN_LABEL[item.origin] || item.origin}`);
        if (item.source === 'link' && item.site) sub.append(` · ${item.site}`);
        // Library and "Your folders" show both kinds together: say which one it is.
        if (item.kind === 'audio' && !item.playlist && (['library', 'collections'].includes(state.site) || item.source === 'folders') && item.category) sub.append(item.category === 'music' ? ' · music' : ' · sound effect');
        if (!item.playlist && item.organizationPath && (state.site === 'library' || state.site === 'folders') && (state.query || state.filters.tag)) sub.append(' · ', h('span', { class: 'credit', text: item.organizationPath, title: `In ${item.organizationPath}` }));
        if (item.group?.mine && !item.group.ai) sub.append(' · ', h('span', { class: 'credit', text: 'Edited by you', title: 'Right-click for Rename, Merge into…, Move or Ungroup.' }));
        if (item.kind === 'video' && res) sub.append(` · ${res}`);
        if (item.kind === 'video' && !item.playlist) sub.append(h('span', { class: 'shape-txt', text: cardShape(item.width, item.height) ? ` · ${cardShape(item.width, item.height)}` : '' }));
        if (item.rightsUnknown) sub.append(' · ', h('span', { class: 'credit', text: 'check the rights', title: item.license }));
        else if (item.nc) sub.append(' · ', h('span', { class: 'credit', text: 'no commercial use', title: item.license }));
        else if (item.credit) sub.append(' · ', h('span', { class: 'credit', text: 'credit needed', title: item.license }));

        if (plain) { sub.replaceChildren(...vcardSub(item)); sub.title = item.license || ''; }
        const actions = plain ? null : h('div', { class: 'actions' },
            isFolderGroup(item) && state.site === 'folders' && editMode ? h('button', { class: 'btn inline-toggle', type: 'button', 'data-act': 'inline-toggle', 'aria-expanded': String(inlineOpen.has(item.key)), title: 'Show what is in it here (Shift+Enter: open)', 'aria-label': (inlineOpen.has(item.key) ? 'Collapse ' : 'Expand ') + cardTitle(item) }, toggleText(inlineOpen.has(item.key))) : null,
            isFolderGroup(item) ? null : item.playlist // a folder group opens on a card click
                ? h('button', { class: 'btn add', 'data-act': 'openlist', title: isFolderGroup(item) ? `See the ${listUnit(item)}s in this ${groupWord(item)}` : 'See the videos in this playlist, pick some or download all' }, icon('stack'), h('span', { class: 'lbl', text: `Open ${groupWord(item)}` }))
                : h('button', { class: 'btn add', 'data-act': 'add', title: hasSound(item) ? 'Add at the playhead in the current timeline (Shift: video only · Alt: audio only · right-click for more)' : 'Add at the playhead in the current timeline' }, icon('plus'), h('span', { class: 'lbl', text: 'Add to timeline' })),
            isFolderGroup(item) && editMode ? null : item.playlist ? h('button', { class: 'btn icon', 'data-act': 'playlist', title: 'Download all: every video into a folder named after the playlist', 'aria-label': 'Download all' }, icon('down'))
                : item.source === 'folders' ? null : h('button', { class: 'btn icon', 'data-act': 'download', title: 'Download to library', 'aria-label': 'Download' }, icon('down')),
            isFolderGroup(item) ? null : h('button', { class: 'btn icon', 'data-act': 'open', title: 'Preview', 'aria-label': 'Preview' }, icon('expand')));

        const card = h('div', {
            class: `card${plain ? ` vcard${item.kind === 'audio' ? ' scard' : ''}${item.gif ? ' is-gif' : ''}` : ''} kind-${item.kind}${opts.row ? ' row' : ''}${item.playlist ? ' is-playlist' : ''}${isFolderGroup(item) ? ' is-folder-group' : ''}${groupSel.has(item.key) ? ' picked' : ''}${item.playlist && item.playlist.folder ? ` is-${item.playlist.folder}` : ''}${item.height > item.width * 1.05 ? ' tall' : ''}`, tabindex: '0', 'data-key': item.key, 'data-role': item.group?.role || null,
        },
        opts.row ? h('span', { class: 'trk-num', text: String(opts.row) }) : null,
        media,
        h('div', { class: 'info' }, h('div', { class: 'title', text: cardTitle(item), title: item.title }), sub, opts.row ? null : actions),
        tagRow(item),
        opts.row ? h('span', { class: 'trk-dur', text: item.duration ? fmtDuration(item.duration, item.kind) : '' }) : null,
        opts.row ? actions : null);
        // Masonry tiles take this shape; YouTube's sizeIsShape still gives the right ratio. Unknown: learnt from the thumbnail.
        if (item.width > 0 && item.height > 0) { card.style.setProperty('--ratio', (item.width / item.height).toFixed(4)); card.dataset.ratioKnown = '1'; }
        if (item.playlist && galleriesOn()) galleryDress(card, item);

        if (editEligible(item)) {
            const checkbox = h('input', { type: 'checkbox', 'data-act': 'edit-pick', 'aria-label': 'Select ' + item.title });
            checkbox.checked = groupSel.has(item.key) || basket.items.has(item.key);
            card.prepend(h('label', { class: 'edit-pick', 'data-act': 'edit-pick', hidden: !editMode }, checkbox, 'Select'));
        }
        paintFlags(card, item);
        if (basket.items.has(item.key)) { basket.items.set(item.key, item); markPicked(card, true); }
        card.addEventListener('mouseenter', () => { startHover(card, item); cardPart(card, 'hovacts'); enteredQuiet = performance.now() < ui.hoverQuietUntil ? card : null; hovered = { card, item }; if (marks.has(item.key)) paintCardMark(card, item); });
        // GPUOpen MatLib knows its download sizes only after a lookup.
        if (plain && item.texture && item.lazy && !item.width) card.addEventListener('mouseenter', async () => {
            if (await lookUpFiles(item, { quiet: true }) && !media.querySelector('.facts-tip')) media.append(...imageFacts(item));
        });
        if (marks.has(item.key)) requestAnimationFrame(() => paintCardMark(card, item));
        card.addEventListener('mouseleave', () => { if (hovered?.card === card) hovered = null; stopHover(card); });
        // Dragging is handled below (needs a clear move); Edit library has its own pointer drag.
        card.addEventListener('dragstart', e => e.preventDefault());
        card.addEventListener('pointerdown', e => armDrag(e, card, () => item));
        card.addEventListener('pointermove', e => {
            if (e.buttons || (dragged !== card && enteredQuiet !== card) || performance.now() < ui.hoverQuietUntil) return;
            dragged = enteredQuiet = null; startHover(card, item);
        });
        card.addEventListener('mousedown', e => {
            // In browsing mode, keep "Add to timeline" actions from sticking after a click.
            if (!editMode && e.button === 0 && !e.target.closest('button, input, select, a, textarea, [data-act]')) {
                e.preventDefault();
                if (document.activeElement?.tagName === 'INPUT') document.activeElement.blur(); // so Esc clears picks instead of being read as typing
            }
        });
        if (item.kind === 'audio' && !item.playlist && !media.classList.contains('no-preview')) waveObserver.observe(card);
        if (presentation) {
            card.dataset.groupSize = presentation.size; card.dataset.groupDetails = String(presentation.details);
            if (!presentation.details) sub.hidden = true;
            card.setAttribute('aria-label', item.title);
            media.querySelector('img.thumb')?.addEventListener('error', e => { e.target.remove(); media.append(groupArtwork({ ...presentation, artwork: 'folder', images: [] })); });
            if (presentation.artwork === 'folder' && window.StockAppearance.groupChoices(state.settings, presentation.type).artwork === 'cover') {
                media.prepend(h('img', { alt: '', draggable: 'false', class: 'thumb pending', onload: () => media.querySelector('.group-artwork')?.remove() }));
            }
        }
        if (media.querySelector('img.pending')) thumbObserver.observe(card);
        // Right-click: star into collections (sounds: also correct music / sound effect).
        if (!item.playlist) card.addEventListener('contextmenu', e => { e.preventDefault(); if (editMode && editEligible(item)) editMenu(e, item); else if (!e.altKey) openCardMenu(e, item); });
        else if (item.group?.id || item.source === 'folders' && isMusicAlbum(item)) card.addEventListener('contextmenu', e => { e.preventDefault(); if (editMode && editEligible(item)) editMenu(e, item); else coverMenu(e, item); });
        else if (item.ytdlp && item.source === 'youtube' || item.kind === 'audio' && item.source !== 'folders') card.addEventListener('contextmenu', e => { e.preventDefault(); playlistMenu(e, item); });
        if (item.group?.color && item.group.role === 'umbrella') { card.dataset.color = String(item.group.color); media.append(h('span', { class: 'tag-dot', 'aria-hidden': 'true' })); }
        if (item.group?.hidden && editMode) { card.dataset.hidden = 'true'; media.append(h('span', { class: 'hidden-badge', text: 'Hidden' })); }
        const addBtn = card.querySelector('.btn.add');
        if (addBtn && canConvert(item)) addBtn.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); openAddMenu(e, item, () => ({})); });
        if (item.byFilter) card.classList.add('by-filter');
        card.addEventListener('keydown', e => {
            if (e.target !== card) return; // Buttons handle their own keyboard activation.
            if (e.key === 'Enter' && editMode && !e.shiftKey) return; // edit mode: the edit keys (Enter opens, Space picks) are rebindable and handled once, on the document
            if (e.key === 'Enter' && item.playlist && bandsOn() && item.kind === 'audio' && !LV.isFranchise(item) && !e.shiftKey) { e.preventDefault(); return openAlbumPanel(item); }
            if (e.key === 'Enter' && item.playlist && galleriesOn() && !e.shiftKey) { e.preventDefault(); return toggleGallery(item.key); }
            if (e.key === 'Enter' && item.playlist && inlineActive() && !e.shiftKey) return toggleInline(item.key, card);
            if (e.key === 'Enter') { e.preventDefault(); return item.playlist ? (e.shiftKey ? openPlaylistView(item.key) : playlistCardClick(e, item, card)) : editMode ? toggleEditItem(item.key) : openCardPlayer(card, item.key); } // handled: the pop-up's own Enter (add) must not also see it
        });
        return card;
    }

    function paintFlags(card, item) {
        // Music rows and album covers have no flags, picture or progress bar: those parts are skipped.
        const flags = card.querySelector('.flags') || h('div');
        flags.replaceChildren();
        if (item.paid && !item.downloaded) flags.append(h('span', { class: 'badge paid', title: 'Paid: the preview is watermarked. Downloading asks first, then licenses it on your own account (once; the file is kept in your library).', text: 'Paid' }));
        if (item.ai) flags.append(h('span', { class: 'badge', title: 'Every sound on this site is AI generated', text: 'AI only' }));
        if (item.inProject) flags.append(h('span', { class: 'badge inproj', title: 'Already in this project\'s Media Pool, it will be reused', text: 'In project' }));
        // Your own files are on disk by definition, and everything in the Library is: a badge only when a file is missing.
        const inLib = state.site === 'library';
        if (inLib && !item.downloaded && item.source !== 'folders') flags.append(h('span', { class: 'badge missing', title: 'The file is not on this PC any more', text: 'Not on disk' }));
        const media = card.querySelector('.media');
        media?.querySelector('.ear')?.remove();
        if (item.downloaded && !inLib && state.site !== 'folders' && item.downloaded !== 'on disk') {
            if (card.classList.contains('vcard')) media.append(h('span', { class: 'ear', title: `Already downloaded (${qualityText(item.downloaded)})` }));
            else flags.append(h('span', { class: 'badge have', title: `In your library (${qualityText(item.downloaded)}), no download needed` }, icon('check'), qualityText(item.downloaded)));
        }
        paintAdd(card, item);
        const busy = state.busy.has(item.key);
        card.classList.toggle('busy', busy);
        if (busy && card.classList.contains('vcard')) cardPart(card, 'cancel-dl');
        const prog = card.querySelector('.progress');
        if (!prog) return;
        const f = state.busy.get(item.key);
        prog.classList.toggle('indeterminate', busy && f == null);
        prog.firstChild.style.width = f != null ? `${Math.round(f * 100)}%` : '';
    }

    function paintAdd(card, item) {
        const add = card.querySelector('[data-act=add]');
        if (add) {
            add.disabled = !state.resolve.connected;
            add.title = state.resolve.connected ? 'Add at the playhead in the current timeline' : 'Open this panel from Resolve (Workspace → Workflow Integrations) to add to the timeline';
        }
        paintSwap(card, item);
    }

    // ---------- swap clip ----------
    // Settings > Developer > Hidden features, off by default. state.swap is what Resolve says is selected
    // on the timeline (core/swap.js). With the switch off it is never read and no card changes.
    let swapPolling = false, swapping = 0, swapToast = null;

    async function pollSwap() {
        if (!state.settings.swapClip || !state.inResolve || document.hidden || swapPolling || swapping) return;
        swapPolling = true;
        try {
            const next = await api.timelineSelection();
            if (state.settings.swapClip && JSON.stringify(next) !== JSON.stringify(state.swap)) { state.swap = next; paintSwapAll(); }
        } catch { /* keep the last answer */ } finally { swapPolling = false; }
    }

    // After a saved setting: off clears everything at once, on reads right away.
    function paintSwapSwitch() {
        if (state.settings.swapClip) pollSwap();
        else if (state.swap.state !== 'none') { state.swap = { state: 'none' }; paintSwapAll(); }
    }

    function paintSwapAll() {
        for (const card of document.querySelectorAll('.card[data-key]')) paintSwap(card);
        const bar = $('#swapSel'), s = state.swap;
        bar.hidden = s.state !== 'one';
        bar.textContent = bar.hidden ? '' : `Selected in Resolve: ${s.name}, ${s.seconds.toFixed(1)} s`;
    }

    // Why this result cannot be swapped right now, or ''.
    function swapWhy(item) {
        const s = state.swap;
        if (s.state === 'several') return 'Select one clip to swap';
        if (s.state === 'blocked') return s.why;
        if (s.state !== 'one') return 'Select a clip on the Resolve timeline first';
        if (item.kind === 'audio' && !s.sound) return 'The timeline clip has no sound';
        if ((item.kind === 'image' || item.gif) && !s.picture) return 'Only a sound is selected';
        return '';
    }

    // The button in front of the plus, and a yellow length when the result is shorter than the spot.
    function paintSwap(card, item = itemByKey(card.dataset.key)) {
        const swap = state.swap;
        if (!item || !swap) return;
        const single = !item.playlist && !isFolderGroup(item);
        const part = swap.state === 'one' && single && item.kind !== 'image' ? markPart(item) : null;
        const length = part ? part.end - part.start : item.duration;
        const short = swap.state === 'one' && single && item.kind !== 'image' && length > 0 && length < swap.seconds - 0.05;
        const shown = card.querySelector('.badge.dur') || card.querySelector('.d');
        if (shown && (short || shown.classList.contains('short'))) {
            shown.classList.toggle('short', short);
            shown.title = short ? 'Shorter than the selected clip' : '';
        }
        const add = card.querySelector('[data-act=add]');
        let button = card.querySelector('[data-act=swap]');
        if (!add || !add.classList.contains('hov-act') || swap.state === 'none' || !single) { button?.remove(); return; }
        if (!button) {
            button = h('button', { type: 'button', class: 'hov-act', 'data-act': 'swap', 'aria-haspopup': 'menu' }, icon('swap'));
            button.addEventListener('contextmenu', e => { e.preventDefault(); e.stopPropagation(); openSwapMenu(e, itemByKey(card.dataset.key)); });
            add.before(button);
        }
        const why = swapWhy(item);
        // aria-disabled, not disabled: a disabled button gets no pointer events, so its reason would never show.
        button.setAttribute('aria-disabled', String(!!why));
        button.title = why || 'Swap with the selected timeline clip (right-click for more)';
        button.setAttribute('aria-label', button.title);
    }

    // Right-click on the swap button: only the sound, or only the picture.
    function openSwapMenu(e, item) {
        if (!item || swapWhy(item)) return;
        const s = state.swap;
        const choice = (name, label, what, why) => h('button', {
            type: 'button', role: 'menuitem', class: why ? 'mi dis' : 'mi', 'aria-disabled': String(!!why), 'aria-label': why ? `${label}: ${why}` : label, title: why || label,
            onclick: () => { if (!why) { closeCardMenu(); swapClip(item.key, what); } },
        }, icon(name));
        showMenu(e,
            choice('volume', 'Swap only the sound', 'sound', item.kind === 'image' || item.gif ? 'This clip has no sound' : !s.sound ? 'The timeline clip has no sound' : ''),
            choice('image', 'Swap only the picture', 'picture', item.kind === 'audio' ? 'This is a sound' : !s.picture ? 'Only a sound is selected' : ''));
        $('#cardMenu').classList.add('swap-menu');
    }

    function swapMessage(item, what, r, marked, silent) {
        const half = what === 'sound' ? 'the sound of ' : what === 'picture' ? 'the picture of ' : '';
        const seconds = `${r.from?.toFixed(1)}–${r.to?.toFixed(1)} s of the file.`;
        const stayed = r.soundFailed ? ' The new sound could not be placed, so the old sound stayed.' : r.keptSound ? ' The old sound stayed.' : '';
        return `Swapped ${half}“${r.name}” for “${item.title}”.`
            + (r.from == null ? '' : marked ? ` Uses ${seconds}` : ` Random part, ${seconds}`)
            + (r.empty > 0.05 ? ` ${r.empty.toFixed(1)} s of the spot is empty.` : '')
            + stayed + r.notes.map(n => ` ${n}`).join('') + (stayed ? '' : silent);
    }

    // Only the newest message may offer its buttons: "Swap back" in an older one would undo the newer swap.
    function swapReport(message, actions, kind = 'ok') {
        swapToast?.remove();
        swapToast = toast(message, kind, actions, actions.length ? 12000 : 0);
    }

    const swapBackAction = () => ({ label: 'Swap back', run: async () => {
        try {
            const { notes } = await api.swapBack();
            swapReport(['Swapped back.', ...notes].join(' '), [], notes.length ? 'err' : 'ok');
        } catch (e) { errorToast(e); }
        pollSwap();
    } });

    const removeSoundAction = () => ({ label: 'Remove old sound', run: async () => {
        try {
            await api.removeOldSound();
            swapReport('Old sound removed.', [swapBackAction()]);
        } catch (e) { errorToast(e); }
        pollSwap();
    } });

    async function swapClip(key, what = 'both') {
        const item = itemByKey(key);
        if (!item || editMode || swapWhy(item) || state.busy.has(key)) return;
        const { id, projectId, timelineId } = state.swap;
        const opts = withPart(item, { id, what, destination: { projectId, timelineId } }, true);
        if (opts === null) return;
        swapping += 1;
        state.busy.set(key, null); repaint(key);
        try {
            const r = await api.swapClip(key, opts);
            if (r.quality) { item.downloaded = r.quality; item.ready = true; }
            if (r.cancelled) swapReport('Swap cancelled.', [], '');
            else {
                item.inProject = true;
                swapReport(swapMessage(item, what, r, !!opts.part, silentNote(r)), [...(r.keptSound ? [removeSoundAction()] : []), swapBackAction()]);
            }
        } catch (e) {
            if (isCancel(e)) toast(`Cancelled “${item.title}”.`);
            else errorToast(e);
        } finally {
            swapping -= 1;
            state.busy.delete(key);
            repaint(key);
            if (item.kind === 'audio' && item.ready && !waves.has(item.key)) { waveQueue.push(item); pumpWaves(); }
            pollSwap();
        }
    }
    // ---------- end of swap clip ----------

    function repaint(key) {
        const item = itemByKey(key);
        const card = document.querySelector(`.card[data-key="${CSS.escape(key)}"]`);
        if (item && card) paintFlags(card, item);
        if (listView && listView.item.key === key) paintListBar();
        if (!$('#basketList').hidden && basket.items.has(key)) paintBasketList();
        if (currentPlayerItem()?.key === key) paintPlayer();
    }

    // CSS shows the hover buttons on :hover and :focus-within; this is the focus half (cardFor has the pointer half).
    document.addEventListener('focusin', e => { const card = e.target.closest?.('.vcard'); if (card) cardPart(card, 'hovacts'); });

    const openCardPlayer = (card, key) => openPlayer(key, panelTracks.size && card.closest('#albumPanel') ? [...panelTracks.values()] : null);
    const gridClick = e => {
        if (editMode && !dragJustHappened) {
            const row = e.target.closest('.edit-name, .edit-sec-label, .sec-label[data-owner]');
            if (row && !e.target.closest('input, button')) return selectEl(row, pickMods(e));
        }
        const card = e.target.closest('.card');
        if (!card) return;
        if (dragJustHappened) { dragJustHappened = false; return; }
        const key = card.dataset.key;
        const act = e.target.closest('[data-act]')?.dataset.act;
        const chip = e.target.closest('.chip');
        if (chip && card.classList.contains('gal')) return pickChip(key, chip.dataset.chip);
        if (act === 'gal') return toggleGallery(key);
        if (act === 'swap') return e.target.closest('[data-act]').getAttribute('aria-disabled') === 'true' ? undefined : swapClip(key);
        if (act === 'add') { if (e.detail) e.target.closest('[data-act]').blur(); const item = itemByKey(key); return doAction('add', key, item && hasSound(item) ? trackMode(e) : undefined); }
        if (act === 'import') return doAction('import', key);
        if (act === 'download') return doAction('download', key);
        if (act === 'playlist') return downloadAll(key);
        if (act === 'openlist') return openPlaylistView(key);
        if (act === 'inline-toggle') return toggleInline(key, card);
        if (act === 'edit-pick') { if (e.target.tagName !== 'INPUT') e.preventDefault(); return toggleEditItem(key, { ctrl: !e.shiftKey, shift: !!e.shiftKey }); }
        if (act === 'cancel') return cancelDownload(key);
        if (act === 'star') return openStarMenu(e, itemByKey(key));
        if (act === 'open') return editMode ? undefined : openCardPlayer(card, key);
        if (act === 'tags-edit') return openTags(itemByKey(key));
        if (act === 'tag') return showTag(e.target.closest('[data-tag]').dataset.tag, itemByKey(key));
        if (act && act !== 'pick') return;
        const item = itemByKey(key);
        // Playlists aren't picked: a click opens them (their videos can be picked).
        if (!item) return;
        // Group cards (albums, shows, packs): Ctrl / Shift-click, the tick, or any click while some are picked, selects them for Ungroup / Merge.
        if (item.playlist) return playlistCardClick(e, item, card);
        if (editMode) return selectEl(card, pickMods(e)); // Edit mode never previews
        const ctrl = e.ctrlKey || e.metaKey || act === 'pick';
        // An album track row: the waveform moves the playhead, the track number opens the full preview.
        if (!ctrl && !e.shiftKey && card.classList.contains('strk') && card.querySelector('.no')?.textContent) {
            if (e.target.closest('.no')) return openCardPlayer(card, key);
            if (onStrip(e, card)) return void seekHover(e, card, item);
        }
        // A plain click on a playing hover preview moves its playhead there (also in selection mode).
        if (!ctrl && !e.shiftKey && seekHover(e, card, item)) return;
        // Elsewhere a click opens the player; Ctrl / Shift-click (or the tick) picks, see Sel.intent.
        const mods = !basket.run && Sel.intent(basket.sel, { ctrl, shift: e.shiftKey });
        if (mods) return pick(key, mods);
        openCardPlayer(card, key);
    };
    $('#grid').addEventListener('click', gridClick);
    $('#albumPanel').addEventListener('click', gridClick);
    // ---------- picked group cards (Ungroup / Merge several at once) ----------
    // groupSel: groups or franchises; basket: files; divSel: "owner|section" dividers. One kind at a time.
    const groupSel = new Set(), divSel = new Set(); let selAnchor = null;
    const DIVIDER_SEL = '.edit-sec-label, .sec-label[data-owner]';
    const SELECTABLE = '.card[data-key], .fr-head, .edit-sec-label, .sec-label[data-owner], .edit-name, .titem';
    let editMode = false, editScope = '', manualChoices = null;
    const editEligible = item => ['folders', 'library'].includes(state.site) &&
        (item.group?.stable || (!item.playlist && (item.source === 'folders' || !!item.downloaded)));
    const manualSelection = () => [...groupSel].map(itemByKey).filter(Boolean).concat(basketItems());
    function clearEditSelection() { groupSel.clear(); divSel.clear(); selAnchor = null; setBasket(Sel.empty()); paintGroupSel(); }
    // What an element stands for: { kind: 'g' | 'f' | 'v' | 'i', id }, or null when it can't be selected.
    function selOf(el) {
        if (el.matches(DIVIDER_SEL)) return { kind: 'v', id: `${el.dataset.owner}|${el.dataset.section || ''}` }; // the built-in block has no section id
        const key = el.matches('.fr-head') ? el.parentElement.dataset.key : el.dataset.key;
        const item = itemByKey(key);
        if (!item || !editEligible(item)) return null;
        return { kind: item.group ? (item.group.role === 'umbrella' ? 'f' : 'g') : 'i', id: key };
    }
    const selKind = () => divSel.size ? 'v' : groupSel.size ? (itemByKey([...groupSel][0])?.group?.role === 'umbrella' ? 'f' : 'g') : basket.sel.keys.length ? 'i' : null;
    // Files the tray filter hides are never acted on; they are picked again when the filter is cleared.
    function pickedFiles() {
        const keys = basket.sel.keys, shown = ungroupedQuery.trim() ? new Set(trayList().map(i => i.key)) : null;
        return shown ? keys.filter(k => !ungroupedByKey.has(k) || shown.has(k)) : keys;
    }
    const selectedIds = kind => kind === 'v' ? [...divSel] : kind === 'i' ? pickedFiles() : [...groupSel];
    const isSelected = t => !!t && (t.kind === 'v' ? divSel.has(t.id) : t.kind === 'i' ? basket.items.has(t.id) : groupSel.has(t.id));
    function setSelection(kind, ids, anchor = ids[0]) {
        groupSel.clear(); divSel.clear();
        if (kind !== 'i') for (const id of ids) (kind === 'v' ? divSel : groupSel).add(id);
        selAnchor = ids.length ? { kind, id: anchor } : null;
        setBasket(kind === 'i' ? { keys: [...ids], anchor } : Sel.empty());
        paintGroupSel();
    }
    // The keys a Shift range runs over: the same kind, in screen order, in the tray, the open panel or the grid.
    function orderFor(t, el) {
        if (t.kind === 'i' && el.matches('.titem')) return trayList().map(i => i.key);
        const panel = el.closest('.edit-panel');
        const ids = [...(panel || $('#grid')).querySelectorAll(SELECTABLE)].filter(x => panel || !x.closest('.edit-panel'))
            .map(selOf).filter(x => x?.kind === t.kind).map(x => x.id);
        return [...new Set(ids)];
    }
    const pickMods = e => ({ ctrl: !!(e.ctrlKey || e.metaKey), shift: !!e.shiftKey });
    // Plain: only this one. Ctrl: toggle it. Shift: the range from the last one.
    function selectEl(el, { ctrl = false, shift = false } = {}) {
        const t = selOf(el);
        if (!t || basket.run) return;
        const current = t.kind === selKind() ? selectedIds(t.kind) : [];
        if (!ctrl && !shift || !current.length) return setSelection(t.kind, [t.id]);
        const next = Sel.click({ keys: current, anchor: selAnchor?.id }, t.id, { ctrl, shift }, orderFor(t, el));
        setSelection(t.kind, next.keys, next.anchor);
    }
    const gridSelectables = () => [...$('#grid').querySelectorAll(SELECTABLE)].filter(el => el.getClientRects().length && selOf(el));
    // One Tab stop among the grid's cards, heads, dividers and rows, one in the tray: the anchor, else the first.
    function paintRoving() {
        for (const [root, selector] of [['#grid', SELECTABLE], ['#ungroupedSide', '.titem']]) {
            const els = [...$(root)?.querySelectorAll(selector) || []];
            const anchored = el => { const t = selOf(el); return !!t && t.kind === selAnchor?.kind && t.id === selAnchor.id && isSelected(t); };
            const stop = editMode ? els.find(anchored) || els.find(el => el.getClientRects().length && selOf(el)) : null;
            for (const el of els) el.tabIndex = !editMode || el === stop ? 0 : -1;
        }
    }
    // After a change repaints the view, the anchor gets focus back once it is drawn (panels load later).
    let revealUntil = 0;
    const revealSelection = () => { revealUntil = Date.now() + 5000; paintEditBar(); };
    function focusAnchor() {
        if (!revealUntil || Date.now() > revealUntil || !selAnchor) return;
        const el = [...document.querySelectorAll(SELECTABLE)].find(x => { const t = selOf(x); return t?.kind === selAnchor.kind && t.id === selAnchor.id; });
        if (!el) return;
        revealUntil = 0;
        el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' });
    }
    function syncEditScope() {
        const scope = state.site + ':' + state.kind;
        if (editScope === scope) return;
        editScope = scope;
        if (!editMode) return;
        // Leaving Folders by a path that did not ask first still asks: the draft is never dropped silently.
        if (editMode && state.site !== 'folders') { editMode = state.editing = false; askLeave(); }
        cancelMoveDrag();
        clearEditSelection(); paintEditBar();
        loadUngrouped();
    }
    // Edit library works on a draft held by main: Done saves it once, leaving asks first.
    const EDIT_KINDS = ['video', 'music', 'audio', 'image'];
    const kindOfDivision = d => ({ sfx: 'audio', gif: 'image', texture: 'image', illustration: 'image' })[d] || d;
    const editScroll = new Map(); // media type -> scroll position, for one visit
    let draftInfo = { changes: 0, undo: '', redo: '' }, saveFailed = false, editBusy = false;
    async function readDraft() {
        const next = await api.draftState().catch(() => draftInfo);
        if (next.changes !== draftInfo.changes) saveFailed = false;
        draftInfo = next;
        return next;
    }
    // The card or franchise the user is looking at: the open album, the focused card, or the first one in view.
    function browsedKey() {
        const open = listView && viewRoot()?.item;
        if (open) return open.key;
        const keyOfEl = el => (el.classList.contains('fr-head') ? el.parentElement : el).dataset.key;
        const focused = document.activeElement?.closest?.('#grid .card[data-key], #grid .fr-head');
        if (focused) return keyOfEl(focused);
        const top = $('#scroller').getBoundingClientRect().top;
        const el = [...document.querySelectorAll('#grid .card[data-key], #grid .fr.band[data-key] > .fr-head')].find(c => c.getBoundingClientRect().bottom > top + 8);
        return el ? keyOfEl(el) : null;
    }
    // Scrolls to a card or franchise once it is drawn (bands load their albums after the first paint).
    function revealKey(key, tries = 20) {
        const q = CSS.escape(key);
        const el = document.querySelector(`#grid .card[data-key="${q}"], #grid .fr.band[data-key="${q}"] > .fr-head`);
        if (!el) { if (tries) setTimeout(() => revealKey(key, tries - 1), 150); return; }
        el.scrollIntoView({ block: 'center' });
        if (!editMode) flash([key]); // entering Edit library only scrolls there: no highlight
    }
    let flashIds = new Set(), flashTimer = 0;
    function flash(ids) {
        flashIds = new Set(ids.filter(Boolean));
        for (const el of document.querySelectorAll('#grid .flash')) el.classList.remove('flash');
        paintFlash();
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => { flashIds.clear(); for (const el of document.querySelectorAll('#grid .flash')) el.classList.remove('flash'); }, 1400);
    }
    // Called after every paint too: what changed may only be drawn once its band has loaded.
    function paintFlash() {
        paintPreview();
        if (!flashIds.size) return;
        for (const el of document.querySelectorAll('#grid .card[data-key], #grid .fr.band[data-key]')) {
            if (flashIds.has(el.dataset.key) || flashIds.has(itemByKey(el.dataset.key)?.group?.id)) el.classList.add('flash');
        }
        for (const el of document.querySelectorAll('#grid .sec[data-section]')) if (flashIds.has(el.dataset.section)) el.classList.add('flash');
    }
    function setEditMode(enabled) { return enabled ? enterEdit() : askLeave(); }
    async function enterEdit() {
        if (editMode || editBusy || state.site !== 'folders' || basket.run) return;
        editBusy = true;
        try {
            const key = browsedKey(), item = key ? itemByKey(key) : null;
            const parent = item?.inlineOf || (item?.group?.role === 'umbrella' ? key : null);
            draftInfo = await api.draftOpen();
            saveFailed = false; editScroll.clear();
            editRevision = null; clearHistory(); tempIds.clear(); // a new draft: the last visit's revision and Undo copies no longer apply
            editMode = state.editing = true; ungroupedPage = null; ungroupedItems = []; editTree = null; // both show grey bars until they load
            if (editTreeBuilt) paintTreeBody();
            if (ungroupedSideBuilt) paintUngrouped();
            const kind = EDIT_KINDS.includes(state.kind) ? state.kind : kindOfDivision(state.kind);
            if (kind !== state.kind) { state.kind = EDIT_KINDS.includes(kind) ? kind : 'video'; syncControls(); }
            editScope = state.site + ':' + state.kind;
            if (typeof drag !== 'undefined') drag = null;
            cancelMoveDrag();
            franchiseOpen.clear(); if (parent) franchiseOpen.add(parent);
            resetTreeView(); treeOpen.clear();
            if (listView) leavePlaylistView();
            clearEditSelection(); paintEditBar();
            manualChoices = await api.groupEditChoices().catch(() => null);
            beginSearchSession(true);
            await runSearch(true);
            paintEditBar();
            if (key) revealKey(key);
            await loadUngrouped();
        } catch (err) { toast(err.message, 'err'); } finally { editBusy = false; }
    }
    async function switchEditKind(kind) {
        if (!editMode || kind === state.kind) return;
        const scroller = $('#scroller');
        editScroll.set(state.kind, scroller.scrollTop);
        state.kind = kind;
        clearHistory(); // Undo copies hold the other kind's page; the draft's own Undo takes over
        resetTreeView(); ungroupedQuery = '';
        beginSearchSession(true); syncControls(); paintEditBar();
        await runSearch(true);
        // shortcut: franchise albums that load later can leave the position a little short; restore after them if it shows.
        if (editMode && state.kind === kind) scroller.scrollTop = editScroll.get(kind) || 0;
    }
    async function leaveEdit() {
        const key = [...groupSel][0] || null, parent = key && itemByKey(key)?.inlineOf;
        editMode = state.editing = false;
        draftInfo = { changes: 0, undo: '', redo: '' }; saveFailed = false;
        closeEditPanel();
        if (typeof drag !== 'undefined') drag = null;
        cancelMoveDrag();
        clearEditSelection(); paintEditBar();
        if (listView) leavePlaylistView();
        if (parent) franchiseOpen.add(parent);
        await runSearch(true);
        manualChoices = await api.groupEditChoices().catch(() => null);
        refreshEditActions();
        if (key) revealKey(key);
        $('#q').focus();
    }
    function reportSaved(saved) {
        if (saved?.changes) toast(`Saved ${plural(saved.changes, 'change')}${saved.removedGroups ? ` · removed ${plural(saved.removedGroups, 'empty group')}` : ''}${saved.removed ? ` · removed ${plural(saved.removed, 'empty divider')}` : ''}${saved.moved ? ` · moved ${plural(saved.moved, 'file')}` : ''}`, 'ok');
        for (const m of saved?.notMoved || []) toast(`Couldn't move “${m.title}”: ${m.error} It stays in its old folder.`, 'err');
    }
    // Done: save the draft once. A failed save stays in Edit library with the draft kept.
    // confirmed: the user already saw that empty groups are removed.
    async function doneEdit(confirmed = false) {
        if (editBusy) return false;
        editBusy = true;
        try {
            if (await settleRename() === false) return false; // the toast already says why
            let saved;
            const finish = $('#editFinish'), finishText = finish.textContent;
            await editQueue;
            let empty;
            try { empty = confirmed ? [] : (await api.draftState()).empty || []; } catch (err) { toast(`Couldn't save your changes: ${err.message} They're still here.`, 'err'); return false; }
            if (empty.length) { editDialogs.openEmptyDialog({ names: empty, onOk: () => doneEdit(true) }); return false; }
            if (draftInfo.changes) { finish.textContent = `Saving ${plural(draftInfo.changes, 'change')}…`; finish.disabled = true; }
            try { await editQueue; saved = await api.draftSave(); } catch (err) {
                finish.textContent = finishText; finish.disabled = false;
                saveFailed = true; paintEditBar();
                if (/removed in another panel/.test(err.message)) { // name what collided and offer a way out
                    editDialogs.openConflictDialog({ message: err.message, onDrop: async () => {
                        try { saved = await api.draftSave({ dropGone: true }); } catch (again) { toast(again.message, 'err'); return; }
                        saveFailed = false;
                        reportSaved(saved);
                        await leaveEdit();
                    } });
                    return false;
                }
                toast(`Couldn't save your changes: ${err.message} They're still here.`, 'err');
                return false;
            }
            finish.textContent = finishText; finish.disabled = false;
            reportSaved(saved);
            await leaveEdit();
            return true;
        } finally { editBusy = false; }
    }
    // Also answers a window close after a page reload, when the draft is open but the panel is not editing.
    async function askLeave(then) {
        try {
            nameToken++; namePending = false; // a name box still on its way keeps the default name
            await settleRename();
            await editQueue; // background checks of shown edits finish first
            const draft = await api.draftState();
            const discard = async () => { await api.draftDiscard(); if (editMode) await leaveEdit(); };
            if (!draft.dirty) { await discard(); then?.(); return; }
            editDialogs.openLeaveDialog({
                changes: draft.changes,
                empty: draft.empty?.length,
                onSave: async () => { if (await doneEdit(true)) then?.(); },
                onDiscard: async () => {
                    try { await discard(); toast('Discarded your changes'); then?.(); } catch (err) { toast(err.message, 'err'); }
                },
            });
        } catch (err) { toast(err.message, 'err'); }
    }
    api.onAskLeave?.(() => askLeave(() => api.windowControl('close')));
    function toggleEditItem(key, mods = { ctrl: true }) {
        if (!editMode) return;
        const q = CSS.escape(key);
        const el = document.querySelector(`#grid .card[data-key="${q}"], #grid .fr.band[data-key="${q}"] > .fr-head`);
        if (el) selectEl(el, mods);
    }
    function paintEditBar() {
        document.body.classList.toggle('editing', editMode);
        // The Select box is only for building a pick of several; one thing is picked by clicking it.
        document.body.classList.toggle('multi-pick', editMode && basket.sel.keys.length + groupSel.size + divSel.size >= 2);
        $('#editFrame').hidden = !editMode;
        document.body.classList.toggle('ungrouped-panel', editMode && ungroupedOpen());
        for (const box of document.querySelectorAll('#grid .inline-pick')) box.checked = groupSel.has(box.dataset.key);
        for (const card of document.querySelectorAll('#grid .card')) {
            const on = groupSel.has(card.dataset.key) || basket.items.has(card.dataset.key);
            markPicked(card, editMode && on);
            if (editMode && on) card.setAttribute('aria-description', 'Selected'); else card.removeAttribute('aria-description');
            const label = card.querySelector('.edit-pick');
            if (label) { label.hidden = !editMode; label.querySelector('input').checked = groupSel.has(card.dataset.key) || basket.items.has(card.dataset.key); }
            card.draggable = false;
        }
        for (const el of document.querySelectorAll('#grid .fr-head, #grid .edit-sec-label, #grid .sec-label[data-owner], #grid .edit-name')) {
            const on = editMode && isSelected(selOf(el));
            el.classList.toggle('picked', on);
            if (on) el.setAttribute('aria-description', 'Selected'); else el.removeAttribute('aria-description');
        }
        $('#grid').setAttribute('aria-live', editMode ? 'off' : 'polite');
        paintUngroupedSide();
        paintEditTree();
        document.querySelectorAll('#treeBody .tnode').forEach(markTreeNode);
        for (const tile of trayTiles.values()) {
            const on = basket.items.has(tile.dataset.key);
            tile.classList.toggle('picked', on); tile.setAttribute('aria-pressed', String(on));
        }
        paintRoving();
        if (!editMode) return;
        focusAnchor();
        paintTrayAll();
        for (const tab of document.querySelectorAll('#editKinds [data-kind]')) {
            const on = tab.dataset.kind === state.kind;
            tab.classList.toggle('on', on); tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1;
        }
        const undo = $('#editUndo'), redo = $('#editRedo');
        const history = previewBase || manualChoices; // a preview is not a step to undo
        undo.disabled = !history?.canUndo; redo.disabled = !history?.canRedo;
        undo.title = undo.disabled ? 'Nothing to undo' : `Undo: ${draftInfo.undo || 'last change'} (Ctrl+Z)`;
        redo.title = redo.disabled ? 'Nothing to redo' : `Redo: ${draftInfo.redo || 'last change'} (Ctrl+Shift+Z)`;
        const n = draftInfo.changes;
        $('#editDot').className = 'dot edit-foot' + (saveFailed || editLoadError ? ' err' : n || $('#grid .skeleton') ? ' warn' : '');
        $('#editFootL').textContent = editLoadError ? 'Library not loaded' : $('#grid .skeleton') ? 'Loading library…' : saveFailed ? "Couldn't save · your changes are still here" : n ? `${plural(n, 'change')} not saved yet · Done saves them` : 'No changes yet';
        $('#editFootR').textContent = $('#librarySize').textContent;
        paintFlash();
    }
    $('#editUndo').addEventListener('click', () => undoGroupEdit());
    $('#editRedo').addEventListener('click', () => redoGroupEdit());
    $('#editLibraryBtn').addEventListener('click', () => setEditMode(true));
    $('#editFinish').addEventListener('click', () => doneEdit());
    $('#editKinds').addEventListener('keydown', e => {
        const tabs = [...document.querySelectorAll('#editKinds [data-kind]')], at = tabs.indexOf(document.activeElement);
        const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
        if (at < 0 || to === undefined) return;
        e.preventDefault();
        const tab = tabs[(to + tabs.length) % tabs.length];
        tab.focus(); switchEditKind(tab.dataset.kind);
    });
    $('#editKinds').addEventListener('click', e => { const tab = e.target.closest('[data-kind]'); if (tab) switchEditKind(tab.dataset.kind); });
    async function refreshManualView({ tray = true } = {}) {
        editRevision = null; clearHistory(); tempIds.clear();
        const top = $('#scroller').scrollTop;
        const focusedLabel = document.activeElement?.getAttribute?.('aria-label');
        const selected = editMode ? manualSelection() : [];
        const choices = await api.groupEditChoices().catch(() => null);
        if (editOpen) {
            if (choices && !choices.groups.some(g => g.id === editOpen.item.group?.id)) closeEditPanel();
            else editOpen.stale = true;
        }
        if (listView?.item?.group?.stable && choices?.groups.some(g => g.id === listView.item.group.id)) {
            listView.saved.organizationDirty = true;
            for (const parent of listStack) parent.saved.organizationDirty = true;
            await reopenAlbum();
        } else { if (listView) leavePlaylistView(); await runSearch(true, editMode); }
        if (editMode) {
            groupSel.clear();
            const files = [];
            for (const old of selected) {
                const item = state.items.find(i => i.key === old.key);
                if (!item || !editEligible(item)) continue;
                if (item.group) groupSel.add(item.key); else files.push(item.key);
            }
            setBasket({ keys: files, anchor: files[0] || null });
        }
        if (!editMode && (document.activeElement === document.body || !document.activeElement?.isConnected)) $('#q')?.focus({ preventScroll: true });
        $('#scroller').scrollTop = top;
        manualChoices = choices; // the grid reload does not change the organization
        if (editMode) await readDraft();
        refreshEditActions(); paintEditBar();
        if (editMode) {
            replaceEditPanel(); if (tray) await loadUngrouped();
            const back =selected.filter(i => !i.group && !basket.items.has(i.key) && ungroupedByKey.has(i.key)).map(i => i.key);
            if (back.length) setBasket({ keys: [...basket.sel.keys, ...back], anchor: back[0] });
        }
        if (focusedLabel) refocusLater = { label: focusedLabel, until: Date.now() + 5000 };
        refocus();
    }
    // Focus the element that had it before a refresh. A band's dividers and albums load after the repaint,
    // so paintBands tries again, unless the user has put focus somewhere else meanwhile.
    let refocusLater = null;
    function refocus() {
        if (!refocusLater || Date.now() > refocusLater.until) { refocusLater = null; return; }
        const here = document.activeElement;
        if (here !== document.body && here?.isConnected) { refocusLater = null; return; }
        const el = document.querySelector(`[aria-label="${CSS.escape(refocusLater.label)}"]`);
        if (el) { el.focus({ preventScroll: true }); refocusLater = null; }
    }
    // ---------- Move destinations (drag and drop) ----------
    // The built-in block of a franchise (no section id) can only be renamed.
    function renameBuiltinSection(groupId, label) {
        const name = h('input', { class: 'input', 'aria-label': 'Divider name', autocomplete: 'off', maxlength: '80', placeholder: 'Divider name' });
        name.value = label;
        const submit = async () => {
            try {
                guardDrop();
                await api.editSections({ action: 'rename', groupId, sectionId: '', label: name.value, expectedRevision: (await api.groupEditChoices()).revision });
                f.dlg.close(); await refreshManualView(); editDone('Renamed the divider');
            } catch (err) { toast(err.message, 'err'); throw err; }
        };
        const f = editDialogs.frame({ title: 'Rename divider', light: true, note: 'Nothing changes on disk.', onOk: submit,
            body: h('div', { class: 'dlg-b' }, h('label', { class: 'field' }, h('span', { class: 'lab', text: 'Name' }), name)) });
        f.show(name);
    }
    let ungroupedQuery = '', ungroupedPage = null, ungroupedItems = [], ungroupedRequest = 0;
    const manualDivision = () => state.kind === 'audio' ? 'sfx' : ['music', 'sfx', 'video', 'image', 'texture', 'illustration', 'gif'].includes(state.kind) ? state.kind : null;
        if (typeof window !== 'undefined') window.addEventListener('blur', () => { editPress = null; cancelMoveDrag(); });
    // A divider drag moves the whole section inside its franchise; "order" is the franchise's dividers as drawn.
    // Divider labels: the open group's grid (.edit-sec-label) and the Library bands (.sec-label, wired in Edit library).
    const dividerOrder = owner => [...new Set([...document.querySelectorAll(DIVIDER_SEL)].filter(el => el.dataset.owner === owner).map(el => el.dataset.section))];
    const groupById = id => manualChoices?.groups.find(g => g.id === id);
    const groupItemById = id => state.items.find(i => i.group?.id === id);
    // Files shown in a set's open panel, in order.
    const membersOf = id => { const key = groupItemById(id)?.key; return key ? state.items.filter(i => i.inlineOf === key && !i.group) : []; };
    const cancelMoveDrag = () => endEditDrag();

    // ---------- Edit library drag and drop (chunk 265) ----------
    const DRAG_START = 6, SPRING_MS = 700;
    const NO_DRAG = 'input, button, textarea, a, [data-act], .tray-edge, .menu, label.search, .edit-tree, .tw';
    let editDrag = null, editPress = null;

    const treeEntries = () => editTree ? [...editTree.franchises, ...editTree.franchises.flatMap(f => f.groups), ...editTree.loose] : [];
    // Marks every drop target drawn now: element -> { type, f, v, g, i } holding group ids, divider ids and file keys.
    function tagDrops() {
        const map = new Map();
        const mark = (el, type, info = {}) => { el.dataset.drop = type; map.set(el, { type, ...info }); };
        const idOf = key => key && (itemByKey(key)?.group?.id || treeEntries().find(x => x.key === key)?.id);
        const markGroup = (el, group, inside) => mark(el, group.role === 'umbrella' ? 'fr' : inside, group.role === 'umbrella' ? { f: group.id } : { g: group.id });
        const grid = $('#grid');
        // Without bands (images, textures) the grid's own empty space is the loose area.
        if (grid.classList.contains('bands')) delete grid.dataset.drop; else mark(grid, 'loose');
        for (const el of document.querySelectorAll('#grid .fr.band[data-role="umbrella"]')) { const f = idOf(el.dataset.key); if (f) mark(el, 'fr', { f }); }
        for (const el of document.querySelectorAll('#grid .sec[data-section], #grid .edit-sec')) {
            const label = el.querySelector('[data-owner]');
            if (label) mark(el, 'sec', { f: label.dataset.owner, v: label.dataset.section });
        }
        for (const el of document.querySelectorAll('#grid .loose-albums')) mark(el, 'loose');
        for (const el of document.querySelectorAll('#grid .edit-panel[data-of], #grid .inline-group[data-of]')) {
            const group = itemByKey(el.dataset.of)?.group;
            if (group?.stable) markGroup(el, group, 'drawer');
        }
        for (const el of document.querySelectorAll('#grid .card[data-key], #grid .edit-name')) {
            const item = itemByKey(el.dataset.key);
            if (item?.group?.stable) { markGroup(el, item.group, 'group'); continue; }
            const owner = item?.inlineOf && itemByKey(item.inlineOf)?.group;
            if (owner?.stable) mark(el, 'item', { g: owner.id, i: item.key });
        }
        for (const el of [$('#ungroupedList'), $('#ungroupedRail')]) if (el) mark(el, 'tray');
        for (const el of document.querySelectorAll('#editTree [data-drop]')) {
            const { drop, f, v, g } = el.dataset;
            if (drop === 'tree-root') continue; // the tree's franchise heading takes nothing, so it neither glows nor dims
            map.set(el, { type: drop, f: idOf(f), v, g: idOf(g) });
        }
        return map;
    }
    // Places that take nothing of this kind go dim.
    function dimDrops(d) {
        const takes = type => window.StockEditDrop.ACC[d.k].includes(type) && !(d.k === 'g' && type === 'drawer') && !(d.fromTray && type === 'tray');
        for (const [el, info] of d.targets) {
            let held = false;
            for (let up = el.parentElement; up && !held; up = up.parentElement) held = d.targets.has(up) && takes(d.targets.get(up).type);
            el.classList.toggle('no-drop', !takes(info.type) && !held);
        }
    }

    // What the pointer drags: the pressed thing, or the whole selection it belongs to, in screen order.
    function dragSelection({ el, t }) {
        if (!isSelected(t)) setSelection(t.kind, [t.id]);
        const shown = el.matches('.titem') ? trayList().map(i => i.key) : gridSelectables().map(selOf).filter(x => x.kind === t.kind).map(x => x.id);
        const picked = selectedIds(t.kind);
        const keys = [...new Set([...shown.filter(id => picked.includes(id)), ...picked])];
        if (t.kind === 'v') return { k: t.kind, keys, ids: keys, fromTray: false };
        const items = keys.map(itemByKey);
        if (t.kind === 'i') return items.every(i => i && editEligible(i)) ? { k: 'i', keys, ids: keys, fromTray: items.every(i => !i.inlineOf) } : null;
        return items.every(i => i?.group?.stable) ? { k: t.kind, keys, ids: items.map(i => i.group.id), fromTray: false } : null;
    }
    function dropContext() {
        return { division: manualDivision(), groups: manualChoices.groups, sections: manualChoices.sections,
            counts: new Map(treeEntries().map(x => [x.id, x.count])), members: id => membersOf(id).map(i => i.key) };
    }
    // The stack under the pointer: up to three covers (names for sounds, franchises and dividers), a count and the caption.
    function dragGhost(d) {
        const first = itemByKey(d.keys[0]), label = d.k === 'f' || d.k === 'v';
        const text = !label && first?.kind === 'audio' && !first.playlist;
        const shape = label ? ' aud lbl' : text ? ' aud' : state.kind === 'video' ? ' wide' : '';
        const layers = d.keys.slice(0, 3).map((key, n) => {
            const layer = h('i', { style: `z-index: ${3 - n}` }), item = itemByKey(key);
            if (d.k === 'v') layer.textContent = manualChoices.sections.find(s => s.id === key.split('|')[1])?.name || 'Divider';
            else if (item && (label || text)) layer.textContent = cardTitle(item);
            else if (item) loadCover(item, src => { layer.style.backgroundImage = `url("${src}")`; });
            return layer;
        });
        return h('div', { class: 'dghost' }, h('div', { class: 'stack' + shape }, ...layers, d.keys.length > 1 ? h('span', { class: 'cnt', text: String(d.keys.length) }) : null),
            h('div', { class: 'cap idle' }));
    }
    function setCaption(d, ok, text, idle = false) {
        const cap = d.ghost.querySelector('.cap');
        cap.className = 'cap' + (idle ? ' idle' : ok ? '' : ' bad');
        cap.replaceChildren(icon(idle ? 'arrow' : ok ? 'check' : 'close'), h('span', { text }));
    }
    function placeGhost(d) {
        const box = d.ghost.getBoundingClientRect();
        let x = d.x + 14, y = Math.max(36, d.y + 14);
        if (x + box.width > window.innerWidth - 6) x = Math.max(6, d.x - box.width - 14);
        if (y + box.height > window.innerHeight - 6) y = Math.max(36, d.y - box.height - 14);
        d.ghost.style.transform = `translate(${x}px, ${y}px)`;
    }
    const clearDropGlow = () => { for (const el of document.querySelectorAll('.drop-on, .drop-before, .drop-after, .no-drop-msg')) el.classList.remove('drop-on', 'drop-before', 'drop-after', 'no-drop-msg'); };
    // Finds what is under the pointer and says, in the caption, what dropping there would do.
    function retarget() {
        const d = editDrag, Drop = window.StockEditDrop;
        let el = document.elementFromPoint(d.x, d.y), info = null, refused = false;
        for (; el; el = el.parentElement) {
            if (el.classList.contains('no-drop')) refused = true;
            else if (d.targets.has(el) && Drop.ACC[d.k].includes(d.targets.get(el).type)) { info = d.targets.get(el); break; }
        }
        let result = null, zone = 'on';
        if (info) {
            const rect = el.getBoundingClientRect(), head = el.querySelector?.(':scope > .fr-head')?.getBoundingClientRect();
            zone = Drop.zoneOf(info.type, d.k, rect, d.x, d.y, { head, audio: el.classList.contains('edit-name') || rect.width > rect.height * 3,
                loose: !!info.g && !d.ctx.groups.find(g => g.id === info.g)?.parentId });
            result = Drop.resolveDrop(d.ctx, d, { ...info, zone });
        }
        d.result = result; d.over = result ? el : null;
        const why = !result && refused ? Drop.noDropWhy(d.k, d.ctx.division, d.fromTray) : null;
        const sig = result ? [info.type, info.f, info.v, info.g, info.i, zone].join() : 'x' + why;
        if (sig === d.sig) return;
        d.sig = sig;
        clearDropGlow(); clearTimeout(d.spring);
        if (!result) return setCaption(d, false, why || Drop.idleText(d.k, d.ctx.division), !why);
        if (result.idle) setCaption(d, false, result.why, true);
        else {
            setCaption(d, result.ok, result.ok ? result.cap : result.why);
            el.classList.add(!result.ok ? 'no-drop-msg' : zone === 'on' ? 'drop-on' : 'drop-' + zone);
        }
        springOpen(d, el, info.type);
    }
    // Resting on a shut franchise opens it, so its places can take the drop.
    function springOpen(d, el, type) {
        const tree = type === 'tree-fr', key = tree ? el.dataset.f : type === 'fr' ? el.dataset.key : null, open = tree ? treeOpen : franchiseOpen;
        if (!key || d.k === 'f' || open.has(key)) return;
        d.spring = setTimeout(() => {
            if (editDrag !== d) return;
            open.add(key);
            if (tree) paintTreeBody(); else paintBands();
        }, SPRING_MS);
    }
    // Every frame: re-mark after a repaint, and scroll a box the pointer holds near its edge.
    function dragFrame(now) {
        const d = editDrag;
        if (!d) return;
        if (d.stale) { d.stale = false; d.targets = tagDrops(); dimDrops(d); markDragged(d); d.sig = null; retarget(); }
        const box = document.elementFromPoint(d.x, d.y)?.closest('#scroller, .tray-body, .tree-body') || d.box;
        const rect = box?.getBoundingClientRect(), speed = window.StockEdgeScroll.edgeSpeed;
        const inBand = !!rect && !!speed(rect, d.x, d.y, Infinity);
        if (!inBand || box !== d.box) d.since = now;
        d.box = box;
        const by = inBand ? speed(rect, d.x, d.y, now - d.since) : 0;
        if (by) { box.scrollTop += by; retarget(); }
        d.frame = requestAnimationFrame(dragFrame);
    }
    function markDragged(d) {
        for (const el of document.querySelectorAll(SELECTABLE)) {
            const t = selOf(el);
            if (t?.kind === d.k && d.keys.includes(t.id)) (t.kind === 'f' && el.closest('.fr.band')?.querySelector(':scope > .fr-head') || el).classList.add('dragging-src');
        }
    }
    function startEditDrag(press) {
        if (!manualChoices || !manualDivision()) return toast('Group choices are unavailable. Reopen Edit library to refresh.', 'err');
        closeCardMenu();
        const picked = dragSelection(press);
        if (!picked) return toast('Only your own files and groups can be moved.', 'err');
        const d = editDrag = { ...picked, ctx: dropContext(), x: press.x, y: press.y, sig: null, stale: false };
        window.getSelection?.()?.removeAllRanges();
        stopHover();
        d.ghost = dragGhost(d); document.body.append(d.ghost); document.body.classList.add('dragging');
        d.targets = tagDrops(); dimDrops(d); markDragged(d);
        d.watch = new MutationObserver(() => { d.stale = true; });
        for (const root of [$('#grid'), $('#editTree'), $('#ungroupedSide')]) d.watch.observe(root, { childList: true, subtree: true });
        window.addEventListener('keydown', dragKey, true); window.addEventListener('contextmenu', dragMenu, true);
        d.frame = requestAnimationFrame(dragFrame);
    }
    function endEditDrag() {
        const d = editDrag;
        if (!d) return;
        editDrag = null;
        clearTimeout(d.spring); cancelAnimationFrame(d.frame); d.watch.disconnect();
        window.removeEventListener('keydown', dragKey, true); window.removeEventListener('contextmenu', dragMenu, true);
        d.ghost.remove(); clearDropGlow(); document.body.classList.remove('dragging');
        for (const el of document.querySelectorAll('.no-drop, .dragging-src')) el.classList.remove('no-drop', 'dragging-src');
    }
    // The click that follows a drag's release must not open or select anything.
    function swallowClick() {
        const eat = e => { e.stopPropagation(); e.preventDefault(); };
        window.addEventListener('click', eat, true);
        setTimeout(() => window.removeEventListener('click', eat, true), 0);
    }
    const dragMenu = (e) => { e.preventDefault(); e.stopImmediatePropagation(); }; // no menu while a drag is on
    // Esc ends only the drag; every other key is swallowed.
    function dragKey(e) {
        e.preventDefault(); e.stopImmediatePropagation();
        if (e.key !== 'Escape') return;
        endEditDrag();
        window.addEventListener('pointerup', swallowClick, { capture: true, once: true });
    }
    $('#mainRow').addEventListener('pointerdown', e => {
        editPress = null;
        if (!editMode || e.button !== 0 || basket.run || e.target.closest(NO_DRAG)) return;
        const el = e.target.closest(SELECTABLE), t = el && selOf(el);
        if (t) editPress = { x: e.clientX, y: e.clientY, el, t };
    });
    // Pictures and text have drags of their own, which would end ours.
    $('#mainRow').addEventListener('dragstart', e => { if (editMode) e.preventDefault(); });
    window.addEventListener('pointermove', e => {
        if (editPress && !(e.buttons & 1)) editPress = null;
        if (editPress && Math.hypot(e.clientX - editPress.x, e.clientY - editPress.y) >= DRAG_START) {
            const press = editPress;
            editPress = null;
            startEditDrag(press);
        }
        if (!editDrag) return;
        editDrag.x = e.clientX; editDrag.y = e.clientY;
        retarget(); placeGhost(editDrag);
    });
    window.addEventListener('pointerup', e => {
        editPress = null;
        const d = editDrag;
        if (!d) return;
        d.x = e.clientX; d.y = e.clientY;
        retarget();
        const { result, over } = d, rect = over?.getBoundingClientRect();
        endEditDrag(); swallowClick();
        if (!result?.ok) return;
        // Beside a narrow target (a card or a tree row) the menu does not cover it; otherwise it opens at the pointer.
        const beside = rect && rect.width < 400;
        runDrop(result, beside ? { x: rect.right + 8, y: rect.top, x2: rect.left - 8 } : { x: e.clientX, y: e.clientY });
    });
    window.addEventListener('pointercancel', () => { editPress = null; endEditDrag(); });

    async function runDrop(result, at) {
        if (result.menu) return openDropMenu(result, at);
        if (result.act) return dropAct(result.act);
        if (await editSteps(result.steps, { label: result.label }) && result.after) await showGroup(result.after.select);
    }
    async function showGroup(id) {
        openFranchise((await readChoices())?.groups.find(g => g.id === id)?.parentId);
        await selectGroup(id);
    }
    // A drop that continues in a dialog or ends in a name to type.
    async function dropAct({ id, ids, place }) {
        const A = window.StockEditActions, division = manualDivision();
        if (id === 'combine') {
            const items = ids.map(x => groupItemById(x) || manualGroupItem(groupById(x)));
            return editDialogs.openCombineDialog(items, items[0]);
        }
        if (id === 'newFranchise') {
            return createThenName({ edit: { action: 'create', keys: ids, role: 'umbrella', label: 'New franchise' } },
                `Put ${A.groupsWord(division, ids.length, ids.every(x => groupById(x)?.parentId))} in a new franchise`);
        }
        if (id === 'newGroup') {
            const word = A.words(division).looseGroup[0];
            const home = place?.fid ? A.placeName(groupById(place.fid)?.name, place.sid && manualChoices.sections.find(s => s.id === place.sid)?.name) : '';
            const made = place?.fid ? A.words(division).group[0] : word; // the drag caption's words: New season in JoJo · 1 video
            return createThenName({ edit: { action: 'create', keys: ids, label: `New ${word}` } }, `New ${made}${home ? ' in ' + home : ''} · ${A.itemsWord(division, ids.length)}`, place);
        }
        const dividers = ids.map(x => { const [groupId, sectionId] = x.split('|'); return { groupId, sectionId }; });
        const what = ids.length === 1 ? A.quote(manualChoices.sections.find(s => s.id === dividers[0].sectionId)?.name || 'divider') + ' into a franchise' : `${ids.length} dividers into franchises`;
        const made = await editSteps(dividers.map(d => ({ sections: { action: 'toFranchise', ...d } })), { label: `Made ${what}` });
        if (made?.created?.[0]) await selectGroup(made.created[0]);
    }

    // ---------- The drop menu and its live preview ----------
    let previewWanted = null, previewShown = null, previewQueue = Promise.resolve(), previewIds = new Set(), previewKeep = null, previewBase = null, previewOpened = [];
    // What a preview puts somewhere new: new or moved groups and dividers, plus the group a merge keeps.
    function changedBy(before, after, steps) {
        const ids = new Set(steps.flatMap(s => s.edit?.action === 'merge' ? [s.edit.targetId] : s.edit?.action === 'move' ? s.edit.keys : []));
        const was = new Map([...before.groups, ...before.sections].map(x => [x.id, x]));
        for (const x of [...after.groups, ...after.sections]) {
            const old = was.get(x.id);
            if (!old || ['parentId', 'sectionId', 'groupId'].some(f => (old[f] || null) !== (x[f] || null))) ids.add(x.id);
        }
        return ids;
    }
    // Franchises opened only to show a preview shut again with it.
    function shutPreviewOpened() {
        for (const key of previewOpened) franchiseOpen.delete(key);
        previewOpened = [];
    }
    function paintPreview() {
        for (const el of document.querySelectorAll('#grid .card[data-key], #grid .fr.band[data-key]')) el.classList.toggle('pv', previewIds.has(el.dataset.key) || previewIds.has(itemByKey(el.dataset.key)?.group?.id));
        for (const el of document.querySelectorAll('#grid .sec[data-section]')) el.classList.toggle('pv', previewIds.has(el.dataset.section));
    }
    // Shows the library as a menu row would leave it (null: as it is). Calls queue up and only the latest wish is drawn.
    function showPreview(row) {
        previewWanted = row;
        previewQueue = previewQueue.then(async () => {
            const want = previewWanted;
            if (want === previewShown) return;
            document.querySelector('.pv-chip')?.remove();
            previewShown = want;
            if (want) {
                previewBase ||= manualChoices;
                await api.draftPreview(want.steps);
                const after = await api.groupEditChoices();
                previewIds = changedBy(previewBase, after, want.steps);
                shutPreviewOpened();
                // shortcut: an open panel whose group the preview merges away closes and stays closed.
                await refreshManualView();
                for (const group of after.groups.filter(g => previewIds.has(g.id))) {
                    const key = keyForGroup(group.parentId || (group.role === 'umbrella' ? group.id : null));
                    if (key && !franchiseOpen.has(key)) { franchiseOpen.add(key); previewOpened.push(key); }
                }
                if (previewOpened.length) paintBands();
                const box = $('#scroller').getBoundingClientRect();
                document.body.append(h('div', { class: 'pv-chip', style: `left: ${box.left + box.width / 2}px; top: ${box.bottom - 44}px` }, 'Preview: ', h('b', { text: want.label })));
                $('#grid .pv')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            } else {
                previewIds = new Set(); previewBase = null;
                shutPreviewOpened();
                await api.draftPreviewEnd();
                await refreshManualView();
                if (previewKeep) setSelection(previewKeep.kind, previewKeep.ids);
            }
        }).catch(async err => {
            previewShown = null; previewIds = new Set(); previewBase = null;
            shutPreviewOpened();
            await api.draftPreviewEnd();
            await refreshManualView();
            toast(err.message, 'err');
        }).catch(err => toast(err.message, 'err')); // closing the preview failed too: later previews still run
        return previewQueue;
    }
    function openDropMenu(result, at) {
        const kind = selKind();
        previewKeep = kind ? { kind, ids: [...selectedIds(kind)] } : null;
        openMenu('drop', at.x, at.y, result.cap, result.menu, {
            x2: at.x2,
            keep: true, // a preview scrolls the grid; that must not close the menu
            hover: row => showPreview(row || null),
            closed: () => showPreview(null),
            run: async row => {
                await previewQueue;
                if (row.act) return dropAct(row.act);
                if (await editSteps(row.steps, { label: row.done || row.label }) && row.after) await showGroup(row.after.select);
            },
        });
    }
    // Files dragged in from File Explorer (chunks 195, 252). Internal drags carry custom MIME types and never reach this.
    const hasFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files');
    const TAB_DIVISION = { music: 'music', audio: 'sfx', texture: 'texture', illustration: 'illustration', gif: 'gif' };
    const PART_TAB = { video: 'video', music: 'music', sfx: 'audio', image: 'image' };
    // carry: the Explorer drag now over the panel. lastDrop: the organization revision the last drop made.
    let carry = null, lastDrop = null;
    var justAdded; // the Just added column and album page (justadded.js); var: syncControls is above
    function explorerTarget(e) {
        const el = e.target instanceof Element ? e.target : null;
        if (!el || !['folders', 'library'].includes(state.site)) return null;
        const row = el.closest('.drop-row');
        if (row) return { zone: row, target: row.dropTarget };
        const tab = el.closest('#kindChips button[data-kind]');
        if (tab) {
            const kind = tab.dataset.kind, division = TAB_DIVISION[kind];
            return kind === 'all' ? null : { zone: tab, kind, target: division ? { type: 'tab', division } : { type: 'grid' } };
        }
        const keyed = el.closest('.card[data-key]'), block = el.closest('.inline-group[data-of], .edit-panel[data-of]');
        const card = [keyed && itemByKey(keyed.dataset.key), block && itemByKey(block.dataset.of)].find(i => i?.group?.stable);
        if (card && card.group.role !== 'umbrella') return { zone: keyed && itemByKey(keyed.dataset.key)?.group?.stable ? keyed : block, target: { type: 'group', id: card.group.id, label: card.title, division: card.group.division || card.category } };
        const band = el.closest('.fr.band[data-role="umbrella"]');
        const franchise = band ? itemByKey(band.dataset.key) : card;
        if (franchise) {
            const sec = band && el.closest('.sec[data-section]');
            const section = sec?.dataset.section && inlineCache.get(franchise.key)?.sections?.find(s => s.id === sec.dataset.section)?.label;
            if (section) return { zone: sec, target: { type: 'section', label: franchise.title, section, division: manualDivision() } };
            return { zone: band || keyed, band: band?.classList.contains('shut') ? franchise.key : null, target: { type: 'franchise', label: franchise.title } };
        }
        return el.closest('#scroller') ? { zone: $('#grid'), target: { type: 'grid' } } : null;
    }
    // Added files go straight into the saved library, which an unsaved Edit library draft would then overwrite.
    const DONE_FIRST = 'Press Done first to add files';
    const unsavedDraft = () => editMode && draftInfo.changes > 0;
    const dropMark = (zone, bad = false) => {
        for (const z of document.querySelectorAll('.file-drop-over, .drop-hot, .drop-bad')) z.classList.remove('file-drop-over', 'drop-hot', 'drop-bad');
        zone?.classList.add(bad ? 'drop-bad' : zone.id === 'grid' ? 'file-drop-over' : 'drop-hot');
    };
    function markDropCards() {
        for (const c of document.querySelectorAll('#grid .card[data-key]')) {
            const g = itemByKey(c.dataset.key)?.group;
            c.classList.toggle('drop-ok', !!g?.stable && g.role !== 'umbrella');
        }
    }
    // The franchises to drop on without scrolling to their band. It sits over the results, never over the top bars.
    function dropDock(session) {
        const divisions = StockDropTarget.dockDivisions(session.types, state.kind), box = $('#scroller').getBoundingClientRect();
        if (!divisions.length || !box.width) return null; // images join no franchise; the album page hides the results
        const row = (text, target, cls = '') => Object.assign(h('div', { class: 'drop-row' + cls, text }), { dropTarget: target });
        const list = h('div', { class: 'drop-list' });
        const dock = h('aside', { class: 'drop-dock', style: 'top: ' + box.top + 'px; height: ' + box.height + 'px; right: ' + (innerWidth - box.right) + 'px' },
            h('div', { class: 'drop-h', text: 'Drop on a franchise' }), row('Library', { type: 'grid' }), list,
            row('New franchise', { type: 'newFranchise' }, ' new'),
            h('div', { class: 'drop-k', text: 'Folders become seasons and albums. Loose files go to Ungrouped.' }));
        api.groupEditChoices().then(choices => {
            if (carry !== session) return;
            const names = [...new Set(choices.groups.filter(g => g.role === 'umbrella' && divisions.includes(g.division)).map(g => g.name))];
            list.replaceChildren(...names.sort((a, b) => a.localeCompare(b)).map(name => row(name, { type: 'franchise', label: name })));
        }).catch(() => {});
        return dock;
    }
    function startCarry(e) {
        const session = carry = { types: Array.from(e.dataTransfer.items || [], i => i.type), spring: null, springKey: null, watch: null, label: null, dock: null };
        if (!['folders', 'library'].includes(state.site)) return;
        document.body.classList.add('file-carrying');
        session.label = h('div', { class: 'drop-act' });
        session.label.hidden = true;
        session.dock = dropDock(session);
        document.body.append(...[session.dock, session.label].filter(Boolean));
        markDropCards();
    }
    function endCarry() {
        dropMark(null);
        if (!carry) return;
        clearTimeout(carry.spring); clearTimeout(carry.watch);
        carry.label?.remove(); carry.dock?.remove(); carry = null;
        document.body.classList.remove('file-carrying');
        for (const c of document.querySelectorAll('.drop-ok')) c.classList.remove('drop-ok');
    }
    // A closed band under the pointer opens after 0.65 s, so its sections can take the drop.
    function springBand(key) {
        if (carry.springKey === key) return;
        clearTimeout(carry.spring); carry.springKey = key;
        if (key) carry.spring = setTimeout(() => { franchiseOpen.add(key); paintBands(); markDropCards(); }, 650);
    }
    document.addEventListener('dragover', e => {
        if (!hasFiles(e)) return;
        e.preventDefault(); e.stopPropagation();
        if (!carry) startCarry(e);
        // A drag that ends outside any target sends no event here; dragover stopping is the signal.
        clearTimeout(carry.watch); carry.watch = setTimeout(endCarry, 600);
        const t = explorerTarget(e);
        const verdict = t && (unsavedDraft() ? { ok: false, text: DONE_FIRST } : StockDropTarget.judge(t.target, carry.types, { shut: !!t.band }));
        e.dataTransfer.dropEffect = verdict?.ok ? 'copy' : 'none';
        dropMark(t?.zone, verdict && !verdict.ok);
        springBand(t?.band || null);
        const label = carry.label;
        if (!label) return;
        label.hidden = !verdict;
        if (!verdict) return;
        label.textContent = verdict.text; label.classList.toggle('bad', !verdict.ok);
        label.style.left = Math.min(e.clientX + 14, innerWidth - label.offsetWidth - 8) + 'px';
        label.style.top = Math.min(e.clientY + 18, innerHeight - 34) + 'px';
    }, true);
    document.addEventListener('dragleave', e => { if (hasFiles(e) && !e.relatedTarget) endCarry(); }, true);
    document.addEventListener('drop', e => {
        if (!hasFiles(e)) return;
        e.preventDefault(); e.stopPropagation();
        const t = explorerTarget(e);
        endCarry();
        if (!t) return toast('Drop files onto the Library.', 'err');
        if (unsavedDraft()) return toast(DONE_FIRST, 'err');
        const paths = api.pathsForFiles([...e.dataTransfer.files]).filter(Boolean); // a FileList arrives empty across the preload bridge
        if (!paths.length) return toast('Could not read the dropped files.', 'err');
        // A plain Library drop names no target: the main process then lets the active audio tab decide.
        const { type, id, division, label, section } = t.target;
        const target = type === 'grid' ? null : type === 'group' ? { type, id } : { type, division, label, section };
        dropQueue.push({ paths, kind: t.kind, request: { paths, ...(target ? { target } : {}), active: t.kind || state.kind } });
        if (!dropBusy) return runDrops();
        const name = paths.length === 1 ? '“' + paths[0].split(/[\\/]/).filter(Boolean).pop() + '” is' : paths.length + ' items are';
        toast(name + ' added when the current drop finishes.');
        paintDropJob();
    }, true);
    // One drop at a time: later ones wait. A big one shows its progress and Stop in the status bar.
    const dropQueue = [];
    let dropBusy = false, dropProgress = null, dropStopping = false;
    async function runDrops() {
        dropBusy = true;
        try {
            // shortcut: Edit library's clean draft is closed while files are added, so an edit made meanwhile is refused.
            if (editMode) await api.draftDiscard();
            while (dropQueue.length) await addDrop(dropQueue.shift());
        } catch (err) { dropQueue.length = 0; toast(err.message, 'err'); } finally {
            dropBusy = false;
            if (editMode) draftInfo = await api.draftOpen(); // addDrop already repainted what was added
        }
    }
    function paintDropJob() {
        const box = $('#dropJob');
        if (!box) return;
        box.hidden = !dropProgress;
        if (!dropProgress) return;
        const { done, total } = dropProgress, waiting = dropQueue.length;
        $('#dropJobText').textContent = (dropStopping ? 'Stopping…' : 'Adding ' + done.toLocaleString('en-US') + ' of ' + total.toLocaleString('en-US') + ' files')
            + (waiting ? ' · ' + waiting + ' waiting' : '');
        $('#dropJobBar').value = done / total;
        $('#dropStop').disabled = dropStopping;
        $('#dropStop').onclick = stopDrop;
    }
    function stopDrop() {
        dropStopping = true;
        api.stopDrop();
        paintDropJob();
    }
    api.onDropProgress?.(p => {
        if (!dropBusy) return;
        dropProgress = p;
        paintDropJob();
    });
    api.onDropChoose?.(counts => editDialogs.openDropTypes(counts, parts => api.dropChosen(parts)));
    async function addDrop({ paths, kind, request }) {
        try {
            const r = await api.importDropped(request).finally(() => { dropProgress = null; dropStopping = false; paintDropJob(); });
            if (r.settings) state.settings = r.settings;
            // A stopped drop moves the earlier drop's Undo to a new revision.
            if (r.outcome.stopped && lastDrop != null) { justAdded?.close(); lastDrop = r.lastDrop; }
            if (r.outcome.cancelled) return;
            if (r.revision == null) return toast(r.text, r.outcome.refused ? 'err' : 'ok');
            justAdded?.close(); // the column follows the newest drop
            lastDrop = r.revision;
            toast(r.text, 'ok', { label: 'Undo', run: () => undoLastDrop() });
            if (kind && kind !== state.kind) $('#kindChips button[data-kind="' + kind + '"]').click();
            dotTabs(r.outcome.parts);
            manualChoices = await api.groupEditChoices().catch(() => manualChoices);
            await refreshManualView();
            if (lastDrop === r.revision) justAdded?.open(r, paths);
        } catch (err) { toast(err.message, 'err'); }
    }
    // Tabs that got files show a dot until opened; the view stays where it is.
    function dotTabs(parts) {
        for (const [part, n] of Object.entries(parts || {})) {
            if (n && PART_TAB[part] !== state.kind) $('#kindChips button[data-kind="' + PART_TAB[part] + '"]').classList.add('has-new');
        }
    }
    async function undoLastDrop() {
        const revision = lastDrop;
        if (revision == null) return;
        lastDrop = null;
        justAdded?.close();
        let undone = false;
        try {
            const r = await api.undoDrop({ revision });
            undone = true;
            if (r.settings) state.settings = r.settings;
            for (const b of document.querySelectorAll('#kindChips button.has-new')) b.classList.remove('has-new');
            toast('Undone. Nothing on disk was changed.', 'ok');
            manualChoices = await api.groupEditChoices().catch(() => manualChoices);
            await refreshManualView();
        } catch (err) {
            if (!undone) lastDrop ??= revision; // Ctrl+Z tries again
            toast(err.message, 'err');
        }
    }
    // Ctrl+Z outside Edit library undoes the last drop; Edit library's own undo already covers it.
    function dropUndoKey(e) {
        if (editMode || dropBusy || lastDrop == null || e.defaultPrevented || document.querySelector('dialog[open]')) return;
        if (e.target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return;
        if (Shortcuts.actionFor(e, state.settings, ['edit.undo']) !== 'edit.undo') return;
        e.preventDefault();
        if (!e.repeat) undoLastDrop();
    }
    document.addEventListener('keydown', dropUndoKey);
    // A change in the column or on the album page planned the drop again.
    async function dropReapplied(r, err) {
        if (err) return toast(err.message, 'err');
        if (r.settings) state.settings = r.settings;
        lastDrop = r.revision;
        dotTabs(r.outcome.parts);
        manualChoices = await api.groupEditChoices().catch(() => manualChoices);
        await refreshManualView();
    }
    const showKind = part => { const kind = PART_TAB[part]; if (kind && kind !== state.kind) $('#kindChips button[data-kind="' + kind + '"]').click(); };
    // Show: the row's tab, its franchise open, and its card scrolled into view once the results are there.
    function showDropped(row) {
        showKind(row.division);
        if (!row.groupId) return;
        const until = Date.now() + 3000;
        const look = () => {
            const franchise = row.franchise && state.items.find(i => LV.isFranchise(i) && i.title === row.franchise);
            if (franchise && !franchiseOpen.has(franchise.key)) { franchiseOpen.add(franchise.key); paintBands(); }
            const card = [...document.querySelectorAll('#grid .card[data-key]')].find(c => itemByKey(c.dataset.key)?.group?.id === row.groupId);
            if (!card) return void (Date.now() < until && setTimeout(look, 150));
            card.scrollIntoView({ block: 'center' });
            card.classList.add('just-shown');
            setTimeout(() => card.classList.remove('just-shown'), 1600);
        };
        look();
    }
    function manualGroupItem(g) {
        return { key: g.id, title: g.name, source: 'folders', category: g.division, group: { stable: true, id: g.id, division: g.division, role: g.role } };
    }

    // [one file, files, a group inside a franchise, a loose group, the tree's heading for loose groups]
    const editWords = () => { const w = window.StockEditActions.words(state.kind); return [w.item[0], w.item[1], w.group[0], w.looseGroup[0], w.looseHead]; };
    // The grid holds groups only while editing, so its empty state is about groups.
    let editLoadError = null; // set while edit mode could not load its list
    const EDIT_EMPTY_ICON = { video: 'play', music: 'note', audio: 'sound', image: 'image' };
    function paintEditEmpty() {
        if (editLoadError) {
            const el = $('#empty');
            el.replaceChildren(h('div', { class: 'err-card', role: 'alert' },
                h('h2', {}, h('span', { class: 'err-ico' }, icon('alert')), 'Couldn’t read the library'),
                h('p', { text: 'The library file could not be opened, so nothing can be edited right now. Your files are untouched.' }),
                h('p', {}, h('code', { text: String.raw`%APPDATA%\StockBrowser\organization.json` }), ' · ', h('span', { style: 'color: var(--text-3)', text: editLoadError.replace(/^[^:]{1,30}: /, '') })),
                h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: () => runSearch(true) }, icon('refresh'), ' Try again'),
                    h('button', { class: 'btn', type: 'button', text: 'Back to browsing', onclick: () => setEditMode(false) }))));
            el.hidden = false;
            $('#toasts').replaceChildren();
            paintEditBar();
            return;
        }
        const none = `No ${editWords()[4].toLowerCase()} yet`, el = $('#empty');
        el.replaceChildren(h('div', { class: 'mid-empty' }, icon(EDIT_EMPTY_ICON[state.kind] || 'folder'), h('div', { class: 'big', text: none }),
            ungroupedPage && !ungroupedPage.total ? h('div', { text: 'Ungrouped is empty too.' }) : ''));
        el.hidden = false;
        return;
    }
    // The whole list of a media type, in name order: the tray draws only the rows in view.
    let ungroupedDivision = null;
    async function loadUngrouped() {
        if (!editMode || !api.organizationUngrouped) return;
        const division = manualDivision(), request = ++ungroupedRequest;
        const stale = () => request !== ungroupedRequest || !editMode || division !== manualDivision();
        loadEditTree(); // not awaited: the tree and the tray fill on their own
        if (division !== ungroupedDivision) {
            ungroupedDivision = division; ungroupedItems = []; ungroupedPage = null; ungroupedByKey.clear();
            paintUngrouped();
        }
        if (!division) return;
        try {
            let items = [], page = null;
            do {
                const next = await api.organizationUngrouped({ division, offset: items.length, limit: 20000, ...(page ? { expectedRevision: page.revision } : {}) });
                if (stale()) return;
                items = next.restart ? next.items : items.concat(next.items);
                page = next;
            } while (page.hasMore && page.items.length);
            ungroupedItems = [...new Map(items.map(i => [i.key, i])).values()];
            ungroupedPage = page;
            ungroupedByKey.clear();
            for (const item of ungroupedItems) ungroupedByKey.set(item.key, item);
            paintUngrouped();
        } catch (err) {
            if (request === ungroupedRequest) setTimeout(() => { if (!editLoadError) toast(err.message, 'err', { label: 'Retry', run: () => loadUngrouped() }); }, 300);
        }
    }
    let trayMemo = { items: null, q: null, list: null }; // the filtered list, until the items or the query change
    const trayList = () => {
        const q = ungroupedQuery.trim().toLowerCase();
        if (trayMemo.items !== ungroupedItems || trayMemo.q !== q) trayMemo = { items: ungroupedItems, q, list: q ? ungroupedItems.filter(i => String(i.title).toLowerCase().includes(q)) : ungroupedItems };
        return trayMemo.list;
    };
    const trayAllPicked = list => list.length > 0 && list.every(i => basket.items.has(i.key));
    function paintTrayAll() {
        const button = $('#trayAll'), list = trayList();
        if (!button) return;
        button.hidden = !list.length || !ungroupedPage || !!editLoadError;
        button.textContent = trayAllPicked(list) ? 'Clear' : ungroupedQuery.trim() ? `Select ${list.length}` : 'Select all';
    }
    function toggleTrayAll() {
        const keys = trayList().map(i => i.key), mine = new Set(keys);
        const rest = basket.sel.keys.filter(k => !mine.has(k));
        setBasket(trayAllPicked(trayList()) ? { keys: rest, anchor: rest[0] || null } : { keys: [...rest, ...keys], anchor: keys[0] || null });
    }
    function paintUngrouped() {
        const total = ungroupedPage && !editLoadError ? String(ungroupedPage.total) : '';
        $('#ungroupedRailCount').textContent = total;
        if (!ungroupedSideBuilt) return;
        $('#trayCount').textContent = total && ungroupedQuery.trim() ? `${trayList().length} of ${total}` : total;
        const input = $('#trayq');
        input.value = ungroupedQuery; input.disabled = !ungroupedPage;
        input.placeholder = 'Filter ' + editWords()[1];
        $('#trayqClear').hidden = !ungroupedQuery;
        paintTrayAll();
        drawTray();
        if (editMode && !state.loading && !state.items.length) paintEditEmpty();
    }
    // Only the tiles in view (and two rows around them) exist; the spacer keeps the full height.
    const trayTiles = new Map(); // key -> tile on screen
    let traySpacer = null, trayGeometry = null, trayView = '', trayWatched = false;
    function dropTile(key, node) {
        thumbObserver.unobserve(node); waveObserver.unobserve(node); stopHover(node);
        node.remove(); trayTiles.delete(key);
    }
    function trayTile(item) {
        const audio = item.kind === 'audio', key = item.key;
        const length = item.duration ? fmtTrackTime(item.duration) : '';
        const node = h('div', { class: 'titem ' + (audio ? 'aud' : item.kind === 'video' ? 'vid' : 'img'), 'data-key': key, 'data-tray': '1', tabindex: '0', role: 'button',
            'aria-pressed': 'false', title: item.title, 'aria-label': item.title,
            onclick: e => selectEl(e.currentTarget, pickMods(e)),
            oncontextmenu: e => ungroupedMenu(e, item),
            onmouseenter: () => { startHover(node, item); hovered = { card: node, item }; },
            onmouseleave: () => { if (hovered?.card === node) hovered = null; stopHover(node); } });
        const tick = h('span', { class: 'tick' }, icon('check'));
        if (audio) node.append(tick, h('span', { class: 'st' }, h('canvas', { class: 'wave' }), h('span', { class: 'playline' }), h('span', { class: 'nm' }, h('span', { text: item.title }))), h('span', { class: 'd', text: length }));
        else node.append(h('span', { class: 'th media' }, h('img', { class: 'thumb pending', alt: '', draggable: 'false' }), h('span', { class: 'playline' })),
            length ? h('span', { class: 'dur', text: length }) : '', tick, h('span', { class: 'cap', text: item.title }));
        const on = basket.items.has(key);
        node.classList.toggle('picked', on); node.setAttribute('aria-pressed', String(on));
        return node;
    }
    function drawTray() {
        const body = $('#ungroupedList');
        if (!body) return;
        const list = trayList(), words = editWords(), q = ungroupedQuery.trim();
        if (editLoadError) { for (const [key, node] of [...trayTiles]) dropTile(key, node); traySpacer = trayGeometry = null; body.replaceChildren(); return; }
        body.setAttribute('data-count', String(list.length));
        const view = state.kind + '\n' + q;
        if (view !== trayView) { trayView = view; body.scrollTop = 0; }
        if (!trayWatched) {
            trayWatched = true;
            body.addEventListener('scroll', () => { if (!editMenuState?.extra.keep) closeCardMenu(); drawTray(); }, { passive: true });
            if (window.ResizeObserver) new window.ResizeObserver(() => drawTray()).observe(body);
        }
        if (!ungroupedPage || !list.length) {
            for (const [key, node] of [...trayTiles]) dropTile(key, node);
            traySpacer = trayGeometry = null;
            if (!ungroupedPage) {
                body.replaceChildren(h('div', { class: 'tray-loading' }, ...Array.from({ length: 8 }, () => h('div', { class: 'sk', style: `height: ${state.kind === 'audio' || state.kind === 'music' ? 30 : 84}px` }))));
                return;
            }
            // Nothing downloaded at all: neither loose files nor files in a group.
            const grouped = editTree ? [...editTree.loose, ...editTree.franchises.flatMap(x => x.groups)].reduce((n, g) => n + g.count, 0) : 1;
            const one = words[2] === 'album' ? 'an' : 'a';
            const text = q ? [`No ungrouped ${words[1]} match “${q}”`]
                : !ungroupedPage.total && !grouped ? [`No ${words[1]} downloaded yet`, 'Downloads land here first.']
                : ['Ungrouped is empty', `Every ${words[0]} is in ${one} ${words[2]}${words[2] === words[3] ? '' : ' or ' + words[3]}.`];
            body.replaceChildren(h('div', { class: 'tray-empty' }, ...text.map((t, i) => h('span', { class: i === 0 && !q ? 'big' : '', text: t }))));
            return;
        }
        if (!traySpacer || traySpacer.parentNode !== body) {
            for (const [key, node] of [...trayTiles]) dropTile(key, node);
            traySpacer = h('div', { class: 'vlist' });
            body.replaceChildren(traySpacer);
        }
        const audio = list[0].kind === 'audio', video = list[0].kind === 'video';
        const pad = 8, gap = audio ? 2 : 6, iw = Math.max(120, (body.clientWidth || 290) - pad * 2);
        const cols = audio ? (iw >= 560 ? 2 : 1) : Math.max(2, Math.floor((iw + gap) / 150));
        const tw = (iw - gap * (cols - 1)) / cols, th = audio ? 34 : video ? tw * 9 / 16 : tw, rh = th + gap;
        trayGeometry = { cols, rh, pad };
        traySpacer.style.height = `${Math.ceil(list.length / cols) * rh + pad * 2}px`;
        const first = Math.max(0, Math.floor((body.scrollTop - pad) / rh) - 2);
        const from = first * cols, to = Math.min(list.length, (first + Math.ceil((body.clientHeight || 600) / rh) + 5) * cols);
        const wanted = list.slice(from, to), keys = new Set(wanted.map(i => i.key));
        for (const [key, node] of [...trayTiles]) if (!keys.has(key)) dropTile(key, node);
        let previous = null;
        wanted.forEach((item, n) => {
            const i = from + n, sig = JSON.stringify([item.title, item.duration || 0, item.kind]);
            let node = trayTiles.get(item.key);
            if (node && node.sig !== sig) { dropTile(item.key, node); node = null; }
            const fresh = !node;
            if (fresh) { node = trayTile(item); node.sig = sig; trayTiles.set(item.key, node); }
            node.setAttribute('data-i', String(i));
            Object.assign(node.style, { left: `${pad + (i % cols) * (tw + gap)}px`, top: `${pad + Math.floor(i / cols) * rh}px`, width: `${tw}px`, height: `${th}px` });
            // Tiles that stay are not moved: moving a node would stop its preview and drop focus.
            const at = previous ? previous.nextSibling : traySpacer.firstChild;
            if (node !== at) traySpacer.insertBefore(node, at || null);
            previous = node;
            if (fresh) watchTile(node);
        });
    }
    function watchTile(node) {
        if (node.classList.contains('aud')) waveObserver.observe(node);
        else if (node.querySelector('img.pending')) thumbObserver.observe(node);
    }
    // The tray's width: dragged between 240 px and half the window, or flipped to half by the button.
    let trayWide = false, trayLastW = 290;
    function setTrayWidth(width, wide) {
        trayWide = wide;
        const side = $('#ungroupedSide');
        document.body.style.setProperty('--tray-w', wide ? '50%' : width + 'px');
        side.classList.toggle('wide', wide);
        const button = $('#trayWiden');
        button.title = wide ? 'Narrow' : 'Widen';
        button.setAttribute('aria-label', wide ? 'Narrow the tray' : 'Widen the tray');
        button.replaceChildren(icon(wide ? 'narrow' : 'widen'));
        drawTray();
    }
    function startTrayResize(e) {
        if (e.button !== 0) return;
        e.preventDefault();
        const side = $('#ungroupedSide'), row = $('#mainRow').getBoundingClientRect(), right = side.getBoundingClientRect().right, max = row.width / 2;
        let last = trayLastW;
        const move = ev => setTrayWidth(last = Math.round(Math.min(max, Math.max(240, right - ev.clientX))), false);
        const up = ev => {
            window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
            document.body.classList.remove('resizing');
            if (right - ev.clientX >= max - 6) setTrayWidth(trayLastW, true); else trayLastW = last;
        };
        document.body.classList.add('resizing');
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    }
    // Edit library's tray: an aside beside the grid; U folds it to a rail on the right edge.
    let ungroupedSideBuilt = false;
    function paintUngroupedSide() {
        const side = $('#ungroupedSide'), rail = $('#ungroupedRail'), open = editMode && ungroupedOpen();
        side.hidden = !open; rail.hidden = !editMode || open;
        rail.setAttribute('aria-expanded', String(open)); rail.setAttribute('aria-controls', 'ungroupedSide');
        document.body.classList.toggle('ungrouped-panel', open);
        if (!editMode) return;
        if (ungroupedSideBuilt) { if (open) drawTray(); return; }
        ungroupedSideBuilt = true;
        const toggle = () => runEditAction('edit.ungrouped');
        rail.onclick = toggle;
        let filterTimer = 0;
        const filter = (value, typing = false) => {
            ungroupedQuery = value;
            clearTimeout(filterTimer);
            if (typing) filterTimer = setTimeout(paintUngrouped, 120); // keystrokes share one repaint
            else paintUngrouped();
        };
        side.replaceChildren(
            h('div', { class: 'tray-edge', title: 'Drag to resize · double-click to widen', onpointerdown: startTrayResize, ondblclick: () => setTrayWidth(trayLastW, !trayWide) }),
            h('div', { class: 'tray-head' },
                h('div', { class: 'tray-title' }, h('b', { text: 'Ungrouped' }), h('span', { class: 'n', id: 'trayCount', role: 'status' }), h('span', { class: 'grow' }),
                    h('button', { type: 'button', class: 'ib widen', id: 'trayWiden', title: 'Widen', 'aria-label': 'Widen the tray', onclick: () => setTrayWidth(trayLastW, !trayWide) }, icon('widen')),
                    h('button', { type: 'button', class: 'ib tray-close', title: 'Close', 'aria-label': 'Close the Ungrouped tray', onclick: toggle }, icon('close'))),
                h('div', { class: 'tray-tools' },
                    h('label', { class: 'search' }, icon('search'),
                        h('input', { id: 'trayq', maxlength: 200, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Filter ungrouped', oninput: e => filter(e.target.value, true),
                            onkeydown: e => { if (e.key !== 'Escape') return; e.stopPropagation(); e.preventDefault(); if (ungroupedQuery) filter(''); else e.target.blur(); } }),
                        h('button', { type: 'button', class: 'ib x', id: 'trayqClear', title: 'Clear', 'aria-label': 'Clear the filter', onclick: () => { filter(''); $('#trayq').focus(); } }, icon('close'))),
                    h('button', { type: 'button', class: 'btn sm selall', id: 'trayAll', onclick: toggleTrayAll }))),
            h('div', { class: 'tray-body ungrouped-list', id: 'ungroupedList' }));
        paintUngrouped();
    }

    // ---------- Edit library's tree: every franchise and group, and "Find in library" ----------
    let editTree = null, treeDivision = null, treeRequest = 0, treeQuery = '', treeActive = '', editTreeBuilt = false;
    const treeOpen = new Set(); // franchise keys unfolded in the tree
    function resetTreeView() { treeQuery = ''; treeActive = ''; }
    async function loadEditTree() {
        if (!editMode || !api.organizationTree) return;
        const division = manualDivision(), request = ++treeRequest;
        if (division !== treeDivision) { treeDivision = division; editTree = null; paintTreeBody(); }
        if (!division) return;
        try {
            const tree = await api.organizationTree({ division });
            if (request !== treeRequest || !editMode || division !== manualDivision()) return;
            editTree = tree;
            paintTreeBody();
            drawTray(); // the empty state depends on whether any group holds files
        } catch (err) {
            if (request === treeRequest) { editTree = null; paintTreeBody(); setTimeout(() => { if (!editLoadError) toast(err.message, 'err', { label: 'Retry', run: () => loadEditTree() }); }, 300); }
        }
    }
    function paintEditTree() {
        const nav = $('#editTree');
        if (!nav) return;
        nav.hidden = !editMode;
        if (!editMode) { document.body.classList.remove('edit-tree-open'); return; }
        if (editTreeBuilt) return;
        editTreeBuilt = true;
        const find = value => { treeQuery = value; paintTreeBody(); $('#treeBody').scrollTop = 0; };
        nav.replaceChildren(
            h('div', { class: 'tree-top' }, h('label', { class: 'search' }, icon('search'),
                h('input', { id: 'treeq', maxlength: 200, autocomplete: 'off', spellcheck: 'false', placeholder: 'Find in library', 'aria-label': 'Find in library', oninput: e => find(e.target.value),
                    onkeydown: e => {
                        if (e.key === 'Escape') {
                            e.stopPropagation(); e.preventDefault();
                            if (treeQuery) { find(''); e.target.value = ''; } else { e.target.blur(); closeTreeDrawer(); }
                        } else if (e.key === 'Enter') { e.preventDefault(); const hit = treeHits()[0]; if (hit) jumpTo(hit); }
                        else if (e.key === 'ArrowDown') { e.preventDefault(); $('#treeBody').querySelector('.tnode')?.focus(); }
                    } }),
                h('button', { type: 'button', class: 'ib x', id: 'treeqClear', title: 'Clear', 'aria-label': 'Clear the search', onclick: () => { $('#treeq').value = ''; find(''); $('#treeq').focus(); } }, icon('close')))),
            h('div', { class: 'tree-body', id: 'treeBody', role: 'tree', 'aria-label': 'Library tree' }));
        paintTreeBody();
    }
    const treeHits = () => LV.treeMatches(editTree, ungroupedItems, treeQuery, editWords()[4]);
    // A tree row: clicking or Enter jumps to it. data-drop and the ids are for the drag targets.
    function treeNode(hit, cls, data, ...children) {
        const act = () => jumpTo(hit);
        const node = h('div', { class: 'tnode ' + cls, role: 'treeitem', 'aria-level': cls.includes('l1') ? '2' : '1', tabindex: '0', title: hit.name, ...data, onclick: act,
            onkeydown: e => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); act(); }
                else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    const rows = [...document.querySelectorAll('#treeBody .tnode')];
                    e.preventDefault(); e.stopPropagation();
                    rows[rows.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
                } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && data['aria-expanded']) {
                    e.preventDefault(); e.stopPropagation();
                    if (e.key === 'ArrowRight') treeOpen.add(hit.key); else treeOpen.delete(hit.key);
                    paintTreeBody();
                }
            } }, ...children);
        const id = hit.type + ':' + hit.key;
        node.setAttribute('data-hit', id);
        markTreeNode(node);
        return node;
    }
    // A tree row lights up when it was jumped to or when the thing it names is selected.
    function markTreeNode(node) {
        const id = node.getAttribute('data-hit'), key = id.slice(2);
        const picked = id.startsWith('v:') ? [...divSel].some(sel => sel.endsWith('|' + key) && String(node.getAttribute('data-f')).endsWith(sel.slice(0, sel.indexOf('|'))))
            : !id.startsWith('i:') && groupSel.has(key);
        node.classList.toggle('on', treeActive === id || picked);
        node.setAttribute('aria-selected', String(node.classList.contains('on')));
    }
    const treeName = name => h('span', { class: 'nm', text: name });
    const treeCount = n => h('span', { class: 'n', text: String(n) });
    function matchName(name) {
        const q = treeQuery.trim().toLowerCase(), at = name.toLowerCase().indexOf(q);
        return h('span', { class: 'nm' }, name.slice(0, at), h('mark', { text: name.slice(at, at + q.length) }), name.slice(at + q.length));
    }
    function treeResults() {
        const hits = treeHits(), shown = hits.slice(0, 160);
        if (!hits.length) return [h('div', { class: 'tree-none', text: `Nothing matches “${treeQuery.trim()}”` })];
        const data = r => r.type === 'f' ? { 'data-drop': 'tree-fr', 'data-f': r.key } : r.type === 'v' ? { 'data-drop': 'tree-sec', 'data-f': r.franchiseKey, 'data-v': r.sectionId }
            : r.type === 'g' ? { 'data-drop': 'tree-g', 'data-g': r.key } : {};
        const rows = shown.map(r => treeNode(r, 'res', data(r), h('span', { class: 'col' }, matchName(r.name),
            h('span', { class: 'path', text: r.type === 'i' ? `${editWords()[0]} · ${r.path}` : r.path }))));
        if (hits.length > shown.length) rows.push(h('div', { class: 'tree-none', text: `and ${hits.length - shown.length} more · type to narrow` }));
        return rows;
    }
    function treeRows() {
        const rows = [], franchises = editTree.franchises.length;
        if (franchises) {
            rows.push(h('div', { class: 'thead', 'data-drop': 'tree-root', text: 'Franchises' }));
        }
        for (const f of editTree.franchises) {
            const shut = !treeOpen.has(f.key);
            const twist = h('span', { class: 'tw' + (shut ? ' shut' : ''), title: shut ? 'Expand' : 'Collapse',
                onclick: e => { e.stopPropagation(); if (shut) treeOpen.add(f.key); else treeOpen.delete(f.key); paintTreeBody(); } }, icon('chev'));
            rows.push(treeNode({ type: 'f', key: f.key, name: f.name }, 'fr-node', { 'data-drop': 'tree-fr', 'data-f': f.key, 'aria-expanded': String(!shut) }, twist,
                h('span', { class: 'sw', style: 'background: ' + (f.color ? tagColour(f.color) : 'var(--line-2)') }), treeName(f.name), treeCount(f.groups.length)));
            if (!shut) for (const x of f.sections) rows.push(treeNode({ type: 'v', key: x.id, name: x.name, franchiseKey: f.key, sectionId: x.id }, 'l1 sec-node',
                { 'data-drop': 'tree-sec', 'data-f': f.key, 'data-v': x.id }, treeName(x.name), treeCount(x.count)));
        }
        rows.push(h('div', { class: 'thead', 'data-drop': 'tree-loose', text: editWords()[4] }));
        if (!editTree.loose.length) rows.push(h('div', { class: 'tree-none', text: 'None' }));
        for (const g of editTree.loose) {
            const mini = coverEl({ key: g.key, source: 'folders' });
            mini.classList.add('mini');
            if (state.kind === 'video') mini.classList.add('vid');
            rows.push(treeNode({ type: 'g', key: g.key, name: g.name }, 'loose-node', { 'data-drop': 'tree-g', 'data-g': g.key }, mini, treeName(g.name), treeCount(g.count)));
        }
        return rows;
    }
    function paintTreeBody() {
        const body = $('#treeBody');
        if (!body) return;
        $('#treeqClear').hidden = !treeQuery;
        $('#treeq').value = treeQuery;
        const top = body.scrollTop, focused = document.activeElement?.closest?.('#treeBody .tnode')?.getAttribute('data-hit');
        body.replaceChildren(...(!editTree ? Array.from({ length: 9 }, () => h('div', { class: 'sk sk-row' })) : treeQuery.trim() ? treeResults() : treeRows()));
        body.scrollTop = top;
        if (focused) body.querySelector(`.tnode[data-hit="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
    // Runs `find` until it returns an element: bands and panels draw after their data arrives.
    async function waitFor(find, tries = 30) {
        for (let i = 0; i < tries; i++) {
            const el = find();
            if (el) return el;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return null;
    }
    let jumpRequest = 0;
    // Shows what a tree row names. It only opens things: a band or group that is open stays open.
    async function jumpTo(hit) {
        const request = ++jumpRequest, kind = state.kind;
        const stale = () => request !== jumpRequest || !editMode || kind !== state.kind;
        treeActive = hit.type + ':' + hit.key;
        document.querySelectorAll('#treeBody .tnode').forEach(markTreeNode);
        closeTreeDrawer();
        const middle = el => el?.scrollIntoView({ block: 'center' });
        if (hit.type === 'i' && !hit.groupKey) return showTrayFile(hit.key);
        const franchise = hit.type === 'f' ? hit.key : hit.franchiseKey;
        const groupKey = hit.type === 'g' ? hit.key : hit.groupKey;
        const q = key => CSS.escape(key);
        const find = () => groupKey ? document.querySelector(`#grid .card[data-key="${q(groupKey)}"]`)
            : hit.type === 'v' ? document.querySelector(`#grid .sec[data-section="${q(hit.sectionId)}"]`)
            : document.querySelector(`#grid .fr.band[data-key="${q(franchise)}"] > .fr-head`);
        // A franchise or loose group past the first page: load pages until it is there.
        const top = franchise || groupKey;
        while (!itemByKey(top) && state.hasMore && !state.loading) {
            state.page += 1;
            await runSearch(false);
            if (stale()) return;
        }
        if (franchise && !franchiseOpen.has(franchise)) { franchiseOpen.add(franchise); paintBands(); }
        const target = await waitFor(find);
        if (stale() || !target) return;
        middle(target);
        if (!groupKey) return;
        if (hit.type === 'g' || hit.groupKey) {
            if (editOpen?.key !== groupKey) await openEditPanel(groupKey, target, { scroll: false });
            if (stale()) return;
        }
        if (hit.type !== 'i') return middle(find());
        const row = await waitFor(() => document.querySelector(`.edit-panel [data-key="${q(hit.key)}"]`));
        if (stale() || !row) return;
        middle(row);
        if (!basket.items.has(hit.key)) { setBasket({ keys: [hit.key], anchor: hit.key }); }
    }
    function showTrayFile(key) {
        if (!trayList().some(i => i.key === key)) ungroupedQuery = '';
        if (!ungroupedOpen()) {
            if (narrowWin.matches) narrowUngrouped = true;
            else saveEditSetting({ showUngroupedPanel: true });
            paintLibView();
        }
        paintEditBar(); paintUngrouped();
        const body = $('#ungroupedList'), i = trayList().findIndex(item => item.key === key);
        if (i < 0 || !trayGeometry) return;
        const { cols, rh, pad } = trayGeometry;
        body.scrollTop = pad + Math.floor(i / cols) * rh - (body.clientHeight - rh) / 2;
        drawTray();
        setBasket({ keys: [key], anchor: key });
    }
    // Under 860 px the tree is a drawer over the grid.
    const treeDrawerOpen = () => document.body.classList.contains('edit-tree-open');
    function closeTreeDrawer() { document.body.classList.remove('edit-tree-open'); $('#editTreeBtn').setAttribute('aria-expanded', 'false'); }
    function openTreeDrawer() {
        document.body.classList.add('edit-tree-open'); $('#editTreeBtn').setAttribute('aria-expanded', 'true');
        if (narrowWin.matches && narrowUngrouped) { narrowUngrouped = false; paintLibView(); paintEditBar(); }
    }

    function clearGroupSel() { groupSel.clear(); selAnchor = null; paintGroupSel(); }
    function paintGroupSel() {
        if (editMode) paintEditBar();
    }
    async function showStep() {
        if (!editMode) return refreshManualView();
        const { touched } = await api.draftState();
        const kinds = touched.divisions.map(kindOfDivision).filter(k => EDIT_KINDS.includes(k));
        if (kinds.length && !kinds.includes(state.kind)) await switchEditKind(kinds[0]);
        await refreshManualView();
        flash(touched.ids);
    }
    // Undo and Redo of the edits the page showed itself: the page goes back at once, the draft follows in the queue.
    function stepLocal(back) {
        const from = back ? histUndo : histRedo, to = back ? histRedo : histUndo;
        if (!editMode || listView || editBusy || slowEdits || dropBusy || !from.length) return false;
        const entry = from.pop();
        to.push(entry);
        if (manualChoices) manualChoices = { ...manualChoices, canUndo: !!histUndo.length || manualChoices.canUndo, canRedo: !!histRedo.length };
        clearEditSelection();
        countLocal(back ? -1 : 1);
        showView(back ? entry.before : entry.after);
        toast(entry.label ? `${back ? 'Undone' : 'Redone'}: ${entry.label}` : back ? 'Undone.' : 'Redone.', 'ok', null, 5000);
        serial(async () => {
            try {
                const revision = editRevision !== null ? editRevision : (await api.groupEditChoices()).revision;
                await (back ? api.undoOrganization(revision) : api.redoOrganization(revision));
                const [choices] = await Promise.all([api.groupEditChoices(), readDraft()]);
                editRevision = choices.revision; manualChoices = choices; paintEditBar();
                loadEditTree();
            } catch (err) { editRevision = null; clearHistory(); toast(err.message, 'err'); await refreshManualView().catch(() => {}); }
        }, { quick: true });
        return true;
    }
    function undoGroupEdit() { return stepLocal(true) ? Promise.resolve() : serial(undoNow); }
    async function undoNow() {
        try {
            guardDrop();
            const { revision, canUndo } = await api.groupEditChoices();
            if (!canUndo) return toast('Nothing to undo.', 'err');
            const label = editMode ? (await api.draftState())?.undo : '';
            await api.undoOrganization(revision);
            clearEditSelection(); await showStep();
            dropToastUndo();
            toast(label ? `Undone: ${label}` : 'Undone.', 'ok', null, 5000);
            refreshEditActions();
        } catch (err) {
            if (err.code === 'STALE') await refreshManualView().catch(() => {});
            toast(err.message, 'err');
        }
    }

    // ---------- Edit mode: details, merge, menu, colour, hide, redo (chunk 210) ----------
    let hiddenDropped = 0;
    // Hidden groups are for edit mode only; elsewhere they are left out of every result list.
    function browseVisible(items) {
        if (editMode) return items;
        const kept = items.filter(i => !i.group?.hidden);
        hiddenDropped += items.length - kept.length;
        return kept;
    }
    // One manual edit: current revision, one request, then refresh. Throws, so a dialog can show the message.
    function applyGroupEdit(edit) { return serial(() => applyNow(edit)); }
    async function applyNow(edit) {
        try {
            guardDrop();
            const { revision } = await api.groupEditChoices();
            await api.editGroups({ expectedRevision: revision, ...edit });
        } catch (err) {
            if (err.code === 'STALE') await refreshManualView().catch(() => {});
            throw err;
        }
        await refreshManualView();
        if (!editMode) return toast('Saved. Ctrl+Z undoes it.', 'ok');
        editDone(edit.action === 'rename' ? `Renamed to ${window.StockEditActions.quote(edit.label)}` : { merge: 'Combined into one', disc: 'Combined into one', details: 'Saved the details' }[edit.action] || 'Saved');
    }
    // One Save of Group details. In Edit library it is one Undo step, with the cover saved just before (from: the revision
    // before it). Outside, only the last change can be undone anyway.
    async function applyDetails(edits, from) {
        if (!editMode) { for (const edit of edits) await applyGroupEdit(edit); return; }
        await serial(async () => {
            guardDrop();
            const { revision } = await api.groupEditChoices();
            try {
                await api.editSteps(edits.map(edit => ({ edit })), { revision, fold: from !== undefined && revision !== from });
            } catch (err) {
                if (err.code === 'STALE') await refreshManualView().catch(() => {});
                throw err;
            }
            await refreshManualView();
            editDone('Saved the details');
        });
    }
    function redoGroupEdit() { return stepLocal(false) ? Promise.resolve() : serial(redoNow); }
    async function redoNow() {
        try {
            guardDrop();
            const { revision, canRedo } = await api.groupEditChoices();
            if (!canRedo) return toast('Nothing to redo.', 'err');
            const label = editMode ? (await api.draftState())?.redo : '';
            await api.redoOrganization(revision);
            clearEditSelection(); await showStep();
            dropToastUndo();
            toast(label ? `Redone: ${label}` : 'Redone.', 'ok', null, 5000);
            refreshEditActions();
        } catch (err) {
            if (err.code === 'STALE') await refreshManualView().catch(() => {});
            toast(err.message, 'err');
        }
    }
    // Groups only, in one division: colour, hide and Move to top.
    // ---------- Edit library: right-click menus, Move to…, rename and quick preview (chunk 264) ----------
    const keyOf = id => Shortcuts.binding(state.settings, id) || '';
    const itemDivision = item => {
        const d = item.group?.division || item.division || item.category || item.kind;
        return d === 'audio' ? item.category || 'sfx' : d;
    };
    const elementFor = (kind, id) => [...document.querySelectorAll(SELECTABLE)].find(x => { const t = selOf(x); return t?.kind === kind && t.id === id; });
    const elementForGroup = groupId => [...document.querySelectorAll(SELECTABLE)].find(x => { const t = selOf(x); return !!t && t.kind !== 'v' && itemByKey(t.id)?.group?.id === groupId; });
    const keyForGroup = groupId => groupItemById(groupId)?.key;
    function openFranchise(groupId) {
        const key = groupId && keyForGroup(groupId);
        if (key && !franchiseOpen.has(key)) { franchiseOpen.add(key); paintBands(); }
    }
    function showElement(el, block = 'nearest') {
        if (!el) return;
        el.focus?.({ preventScroll: true }); el.scrollIntoView?.({ block }); paintRoving();
    }
    // Selects the group once it is drawn; its card or franchise head, or null.
    async function selectGroup(groupId, block) {
        const el = await waitFor(() => elementForGroup(groupId));
        if (!el) return null;
        const t = selOf(el);
        setSelection(t.kind, [t.id]); showElement(el, block);
        return el;
    }

    // A row's icon by its id; rows without one keep an empty icon so the labels line up.
    const MENU_ICONS = { open: 'album', rename: 'pencil', details: 'info', cover: 'image', combine: 'merge', newFranchise: 'layers', move: 'arrow', top: 'top', ungroup: 'unlink', tag: 'tag', addDivider: 'divider', addAfter: 'divider', mergeFranchises: 'merge', dissolve: 'unlink', toFranchise: 'layers', removeDivider: 'close', preview: 'play', thisIs: 'tag', explorer: 'folder', newGroup: 'plus', addTo: 'arrow', divider: 'divider', useCover: 'image', toUngrouped: 'inbox', selectAll: 'selall' };
    const menuIcon = row => {
        if (row.ico) return row.ico;
        if (row.ungrouped) return 'inbox';
        if (row.groupId) return 'album';
        if (row.place) return row.place.divider ? 'divider' : row.place.franchise ? 'layers' : 'album';
        if (row.id === 'hide') return row.label.startsWith('Show') ? 'eye' : 'eyeoff';
        if (row.id === 'toggle' || row.id === 'foldAll') return row.label.startsWith('Expand') ? 'chev' : 'collapse';
        return MENU_ICONS[row.id] || '';
    };

    // The one menu of Edit library, in #cardMenu. extra: { run(row, value), rows(query) for a picker }.
    let editMenuState = null, menuSeq = 0;
    function openMenu(kind, x, y, title, rows, extra = {}) {
        const menu = $('#cardMenu'), picker = kind === 'picker';
        menuSeq++;
        const st = editMenuState = { rows: [], items: [], hl: -1, extra, picker, anchor: document.activeElement };
        menu.className = 'menu card-menu edit-menu' + (picker ? ' picker' : '') + (kind === 'drop' ? ' dropmenu' : '');
        menu.onmouseleave = extra.hover ? () => highlight(-1) : null;
        menu.tabIndex = -1;
        menu.setAttribute('role', picker ? 'dialog' : 'menu'); menu.setAttribute('aria-label', title || 'Menu');
        const list = h('div', { class: 'list' });
        const draw = next => {
            st.rows = next; st.items = [];
            const nodes = next.map(row => {
                if (row.sep) return h('div', { class: 'menu-sep', role: 'separator' });
                if (row.swatches) {
                    return h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Colour' }, ...window.StockEditActions.COLOURS.map(c =>
                        h('button', { type: 'button', role: 'radio', 'aria-checked': String(row.value === c.value), class: 'swatch' + (c.value ? '' : ' none') + (row.value === c.value ? ' on' : ''), title: `${c.name} (${c.value})`, 'aria-label': c.name,
                            style: c.value ? `background:${c.css}` : null, onclick: () => runMenuItem(row, c.value) })));
                }
                const index = st.items.length, side = row.sub || row.path;
                const button = h('button', { type: 'button', role: 'menuitem', id: `em-${menuSeq}-${index}`, class: 'menu-item' + (row.sub ? ' two' : '') + (row.danger ? ' danger' : ''), disabled: !!row.disabled,
                    onclick: () => runMenuItem(row), onmousemove: () => { if (st.hl !== index) highlight(index); } },
                    menuIcon(row) ? icon(menuIcon(row)) : h('span', { class: 'ico' }),
                    h('span', { class: 'txt' }, h('span', { text: row.label }), side ? h('span', { class: 'sub', text: side }) : null),
                    row.key ? h('span', { class: 'key', text: hintFor(row) }) : null);
                st.items.push({ row, button });
                return button;
            });
            list.replaceChildren(...(nodes.length ? nodes : [h('div', { class: 'tree-none', text: 'No match' })]));
        };
        const head = title ? h('div', { class: 'menu-head', title, text: title }) : null;
        let search = null;
        if (picker) {
            search = h('input', { placeholder: 'Find a place', 'aria-label': 'Find a place', autocomplete: 'off', spellcheck: 'false' });
            search.addEventListener('input', () => { draw(extra.rows(search.value)); highlight(st.items.findIndex(i => !i.row.disabled)); });
        }
        menu.replaceChildren(...[head, search && h('label', { class: 'search' }, icon('search'), search), list].filter(Boolean));
        draw(picker ? extra.rows('') : rows);
        if (picker) highlight(st.items.findIndex(i => !i.row.disabled));
        menu.hidden = false;
        const r = menu.getBoundingClientRect();
        // Beside the cursor, flipped to its other side where it does not fit, so the pointer never starts on an option.
        const left = x + r.width > window.innerWidth - 8 ? (extra.x2 ?? x - 2) - r.width : x + 2;
        const top = y + r.height > window.innerHeight - 8 ? y - 2 - r.height : y + 2;
        menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - r.width - 8))}px`;
        menu.style.top = `${Math.max(titleBarBottom() + 8, Math.min(top, window.innerHeight - r.height - 8))}px`;
        (search || menu).focus({ preventScroll: true });
    }
    function highlight(index) {
        const st = editMenuState;
        if (!st) return;
        st.hl = index;
        const active = st.items[index]?.button.id;
        for (const owner of [$('#cardMenu'), $('#cardMenu input')]) if (owner) { if (active) owner.setAttribute('aria-activedescendant', active); else owner.removeAttribute('aria-activedescendant'); }
        st.items.forEach((i, n) => i.button.classList.toggle('hl', n === index));
        st.items[index]?.button.scrollIntoView?.({ block: 'nearest' });
        st.extra.hover?.(st.items[index]?.row);
    }
    // The default key hint, or the user's own binding when they changed it.
    const MENU_SHORTCUTS = { open: 'edit.open', rename: 'edit.rename', details: 'edit.details', combine: 'edit.merge', newFranchise: 'edit.group', top: 'edit.top', hide: 'edit.hide', ungroup: 'edit.remove', dissolve: 'edit.remove', removeDivider: 'edit.remove', toUngrouped: 'edit.remove', addDivider: 'edit.divider', addAfter: 'edit.divider', divider: 'edit.divider', toggle: 'edit.open', preview: 'edit.select', newGroup: 'edit.newGroup' };
    function hintFor(row) {
        const id = MENU_SHORTCUTS[row.id], mine = id && keyOf(id);
        return mine && mine !== Shortcuts.ACTIONS.find(a => a.id === id)?.def ? mine : row.key;
    }
    function runMenuItem(row, value) {
        const st = editMenuState;
        if (!st || row.disabled) return;
        closeCardMenu();
        st.anchor?.focus?.({ preventScroll: true });
        st.extra.run(row, value);
    }
    function menuKey(e) {
        const st = editMenuState;
        if (!st) return;
        e.stopPropagation();
        const eat = () => e.preventDefault();
        if (e.key === 'Tab') { eat(); closeCardMenu(); st.anchor?.focus?.({ preventScroll: true }); return; }
        if (e.key === 'Escape') { eat(); closeCardMenu(); st.anchor?.focus?.({ preventScroll: true }); return; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            eat();
            const n = st.items.length, step = e.key === 'ArrowDown' ? 1 : n - 1;
            let at = st.hl < 0 && step !== 1 ? 0 : st.hl;
            for (let i = 0; i < n; i++) { at = (at + step + n) % n; if (!st.items[at].row.disabled) return highlight(at); }
            return;
        }
        if (e.key === 'Enter') {
            eat();
            const found = st.items[st.hl] || (st.picker ? st.items.find(i => !i.row.disabled) : null);
            if (found) runMenuItem(found.row);
            return;
        }
        if (st.picker || e.altKey) return;
        const swatches = st.rows.find(r => r.swatches);
        if (swatches && !e.ctrlKey && /^[0-6]$/.test(e.key)) { eat(); runMenuItem(swatches, Number(e.key)); return; }
        const name = e.key === 'Delete' || e.key === 'Backspace' ? 'del' : e.key === ' ' ? 'space' : e.key.toLowerCase();
        const pressed = (e.ctrlKey || e.metaKey ? 'ctrl+' : '') + name;
        const found = st.items.find(i => i.row.key && hintFor(i.row).toLowerCase().replace('delete', 'del') === pressed);
        eat();
        if (found) runMenuItem(found.row);
    }
    $('#cardMenu').addEventListener('keydown', menuKey);

    // What the selection is, for its menu and its actions.
    // target { kind, ids }: a right-clicked thing outside the selection; the menu acts on it and leaves the selection alone.
    function selectionInfo(choices, target) {
        const A = window.StockEditActions, kind = target?.kind || selKind();
        if (!kind) return null;
        const drawn = gridSelectables().map(selOf).filter(t => t.kind === kind).map(t => t.id);
        const rank = id => { const at = drawn.indexOf(id); return at < 0 ? drawn.length : at; };
        const ids = [...(target?.ids || selectedIds(kind))].sort((a, b) => rank(a) - rank(b)), n = ids.length;
        const meta = id => choices.groups.find(g => g.id === id);
        if (kind === 'v') {
            const dividers = ids.map(id => { const [owner, section] = id.split('|'); return { id, owner, section, name: choices.sections.find(s => s.id === section)?.name || elementFor('v', id)?.getAttribute('aria-label')?.replace(/^Divider /, '') || 'divider' }; });
            const { owner, section } = dividers[0], own = dividerOrder(owner), division = meta(owner)?.division;
            const name = n === 1 ? dividers[0].name : `${n} dividers`;
            return { kind, ids, dividers, division, name, title: name,
                ctx: { kind, division, count: n, atStart: own[0] === section, atEnd: own.at(-1) === section, franchise: meta(owner)?.name || '' } };
        }
        const items = ids.map(itemByKey).filter(Boolean);
        if (!items.length) return null;
        const item = items[0], division = itemDivision(item), metas = items.map(i => meta(i.group?.id)).filter(Boolean);
        const inFranchise = metas.length === items.length && metas.every(m => m.parentId);
        const counted = kind === 'f' ? `${n} franchises` : kind === 'i' ? A.itemsWord(division, n) : A.groupsWord(division, n, inFranchise);
        const name = n === 1 ? cardTitle(item) : counted;
        const ctx = { kind, division, count: n };
        if (kind === 'g') Object.assign(ctx, { open: editOpen?.key === item.key, inFranchise, items: items.reduce((sum, i) => sum + (i.playlist?.count || 0), 0), hidden: items.every(i => i.group.hidden) });
        if (kind === 'f') {
            const colours = new Set(metas.map(m => m.color || 0));
            Object.assign(ctx, { tag: item.group.tag, color: colours.size === 1 ? [...colours][0] : -1, shut: !franchiseOpen.has(item.key), first: cardTitle(item),
                groups: choices.groups.filter(g => g.parentId === item.group.id).length, hidden: items.every(i => i.group.hidden) });
        }
        if (kind === 'i') Object.assign(ctx, { panel: true, inGroup: items.every(i => i.inlineOf), hasDivider: !!item.divider });
        return { kind, ids, items, metas, division, inFranchise, name, title: name, ctx };
    }
    async function readChoices() {
        try { return manualChoices = await api.groupEditChoices(); }
        catch (err) { toast(err.message, 'err'); return null; }
    }
    async function showSelectionMenu(x, y, target) {
        const choices = await readChoices(), info = choices && selectionInfo(choices, target);
        if (!info) return;
        const el = target && elementFor(target.kind, target.ids[0]);
        el?.classList.add('ctx-target');
        openMenu('menu', x, y, info.title, window.StockEditActions.menuRows(info.ctx), { run: (row, value) => editAct(row.id, value, { x, y }, target), closed: () => el?.classList.remove('ctx-target') });
    }
    // Right-click never changes the selection: a picked thing opens the menu of the whole selection, anything else a menu of itself alone.
    function menuOn(e, kind, id) {
        e.preventDefault(); e.stopPropagation();
        showSelectionMenu(e.clientX, e.clientY, isSelected({ kind, id }) ? null : { kind, ids: [id] });
    }
    const editMenu = (e, item) => menuOn(e, item.group ? (item.group.role === 'umbrella' ? 'f' : 'g') : 'i', item.key);
    const trackEditMenu = (e, m) => menuOn(e, 'i', m.key);
    const ungroupedMenu = (e, item) => menuOn(e, 'i', item.key);
    // The built-in block (no id) is a divider like the others: it can be moved, and renaming it makes it a real one.
    function sectionMenu(e, f, s) { return menuOn(e, 'v', `${f.group.id}|${s.id || ''}`); }
    // Empty space in the grid while editing.
    async function emptyEditMenu(e) {
        e.preventDefault();
        const { clientX: x, clientY: y } = e;
        clearEditSelection(); paintEditBar();
        if (!await readChoices()) return;
        const all = gridSelectables().map(selOf), franchises = all.filter(t => t.kind === 'f').map(t => t.id);
        const division = state.kind === 'audio' ? 'sfx' : state.kind;
        const rows = window.StockEditActions.menuRows({ kind: 'bg', division, hasGroups: all.some(t => t.kind === 'g'), hasFranchises: !!franchises.length, anyOpen: franchises.some(k => franchiseOpen.has(k)) });
        openMenu('menu', x, y, '', rows, { run: row => {
            if (row.id === 'newFranchise') return createThenName({ edit: { action: 'create', keys: [], division, role: 'umbrella', label: 'New franchise' } }, 'New franchise');
            if (row.id === 'selectAll') return selectAll();
            const open = franchises.some(k => franchiseOpen.has(k));
            for (const key of franchises) if (open) franchiseOpen.delete(key); else franchiseOpen.add(key);
            paintBands();
        } });
    }
    // Ctrl+A: the tray when you are in it, the open group's files when you are in it, otherwise every group.
    function selectAll() {
        const anchor = selKind() === 'i' ? itemByKey(selAnchor?.id) : null;
        if (document.activeElement?.closest?.('.titem') || anchor && !anchor.inlineOf) return setSelection('i', trayList().map(i => i.key));
        if (anchor) return setSelection('i', state.items.filter(i => i.inlineOf === anchor.inlineOf && !i.group).map(i => i.key));
        const keys = [...new Set(gridSelectables().map(selOf).filter(t => t.kind === 'g').map(t => t.id))];
        if (keys.length) setSelection('g', keys);
    }
    // A new group or franchise: one step, then its name is ready to type.
    async function createThenName(step, label, place) {
        const mine = ++nameToken;
        namePending = true;
        try { await createAndName(step, label, place, mine); } finally { if (nameToken === mine) namePending = false; }
    }
    async function createAndName(step, label, place, mine) {
        const made = await editSteps([step], { label, slow: !!place?.fid }); // a drop target needs the draft's own id at once
        const id = made?.created?.[0];
        if (!id) return;
        if (place?.fid) {
            try {
                const { revision } = await api.groupEditChoices();
                await api.editSteps([{ edit: { action: 'move', keys: [id], targetId: place.fid, sectionId: place.sid } }], { revision, fold: true, label });
                await refreshManualView();
            } catch (err) { toast(err.message, 'err'); }
        }
        openFranchise(manualChoices?.groups.find(g => g.id === id)?.parentId);
        const el = await selectGroup(id);
        if (el && nameToken === mine) renameInline(el, { fold: true, auto: true });
    }
    async function createDivider(owner, after) {
        openFranchise(owner);
        const before = new Set((await readChoices())?.sections.map(s => s.id));
        if (!await editSteps([{ sections: { action: 'create', groupId: owner, label: 'New divider', ...(after ? { after } : {}) } }], { label: 'Added a divider', quiet: true })) return;
        const made = (await readChoices())?.sections.find(s => !before.has(s.id));
        if (!made) return;
        const el = await waitFor(() => elementFor('v', `${owner}|${made.id}`));
        if (!el) return;
        setSelection('v', [`${owner}|${made.id}`]); showElement(el);
        renameInline(el, { fold: true, auto: true });
    }
    // Every removal: afterwards the neighbour is selected and in view, and the scroll position stays.
    async function keepPlace(info, run) {
        const anchor = elementFor(info.kind, info.ids[0]);
        const visible = anchor ? orderFor({ kind: info.kind, id: info.ids[0] }, anchor) : [];
        const next = window.StockEditActions.afterRemoval(visible, info.ids), top = $('#scroller').scrollTop;
        if (!await run()) return;
        $('#scroller').scrollTop = top;
        const el = next && await waitFor(() => elementFor(info.kind, next));
        if (el) { setSelection(info.kind, [next]); showElement(el); }
    }
    // Move to… and Add to…: a searchable list of places.
    function openPicker(info, mode, choices, at) {
        const A = window.StockEditActions, groups = choices.groups.filter(g => g.division === info.division);
        let context, title;
        if (mode === 'groups') {
            const places = new Set(info.metas.map(m => A.placeKey({ franchise: m.parentId, divider: m.sectionId })));
            context = { mode, division: info.division, at: places.size === 1 ? [...places][0] : null,
                franchises: groups.filter(g => g.role === 'umbrella').map(g => ({ id: g.id, name: g.name, dividers: choices.sections.filter(s => s.groupId === g.id) })) };
            title = `Move ${info.ids.length === 1 ? A.quote(info.name) : info.name} to…`;
        } else {
            const holders = new Set(info.items.map(i => i.inlineOf ? itemByKey(i.inlineOf)?.group?.id : null));
            context = { mode, division: info.division, fromTray: info.items.every(i => !i.inlineOf),
                groups: groups.filter(g => g.role === 'set').map(g => ({ id: g.id, name: g.name, path: groups.find(x => x.id === g.parentId)?.name || '', holds: holders.size === 1 && holders.has(g.id) })) };
            title = `Add ${info.ids.length === 1 ? A.quote(info.name) : info.name} to…`;
        }
        openMenu('picker', at.x, at.y, title, [], { rows: query => A.pickerRows(context, query), run: row => {
            if (mode === 'groups') return moveGroupsTo(info, row);
            return addItemsTo(info, row);
        } });
    }
    async function moveGroupsTo(info, row) {
        const { franchise = null, divider = null } = row.place;
        const keys = info.metas.map(m => m.id);
        const place = divider ? window.StockEditActions.placeName(row.path, row.label) : row.label;
        const edit = { action: 'move', keys, targetId: franchise, ...(franchise ? { sectionId: divider } : {}) };
        if (!await editSteps([{ edit }], { label: `Moved ${info.ids.length === 1 ? window.StockEditActions.quote(info.name) : info.name} to ${place}` })) return;
        openFranchise(franchise);
        const found = await waitFor(() => keys.every(elementForGroup));
        if (!found) return;
        const next = keys.map(id => selOf(elementForGroup(id)).id);
        setSelection('g', next); showElement(elementForGroup(keys[0]), 'center');
    }
    async function addItemsTo(info, row) {
        const A = window.StockEditActions;
        if (row.ungrouped) return backToUngrouped(info);
        if (!await editSteps([{ edit: { action: 'move', keys: info.ids, targetId: row.groupId } }], { label: `Added ${info.ids.length === 1 ? A.quote(info.name) : info.name} to ${A.quote(row.label)}` })) return;
        openFranchise((await readChoices())?.groups.find(g => g.id === row.groupId)?.parentId);
        await selectGroup(row.groupId);
    }
    const backToUngrouped = info => keepPlace(info, () => editSteps([{ edit: { action: 'remove', keys: info.ids } }],
        { label: `${window.StockEditActions.itemsWord(info.division, info.ids.length)} back to Ungrouped` }));
    function moveToTop(info) {
        const A = window.StockEditActions;
        if (info.kind === 'g' && info.metas.some(m => !m.parentId)) return toast(`${A.words(info.division).looseHead} are ordered by name`);
        const ids = info.metas.map(m => m.id);
        const settled = info.metas.every(m => {
            const siblings = manualChoices.groups.filter(g => g.division === m.division && g.parentId === m.parentId && (m.parentId || g.role === 'umbrella') && (g.sectionId || null) === (m.sectionId || null)); // a divider is its own run
            const moving = siblings.filter(g => ids.includes(g.id)).length;
            return siblings.slice(0, moving).some(g => g.id === m.id);
        });
        if (settled) return toast('Already at the top');
        const steps = [...info.metas].reverse().map(m => ({ edit: { action: 'reorder', division: m.division, parentId: m.parentId, order: [m.id] } }));
        return editSteps(steps, { label: `Moved ${ids.length === 1 ? A.quote(info.name) : info.name} to the top` });
    }
    async function useAsCover(info) {
        const item = info.items[0], owner = itemByKey(item.inlineOf);
        if (!owner) return;
        try {
            guardDrop();
            const frame = frameEditor();
            await frame.load(item.localThumb ? fileUrl(item.localThumb) : await api.coverImage('url', item.thumb));
            await api.setCover(owner.key, 'data', frame.toDataURL());
            await refreshManualView();
            editDone(`Changed the cover of ${window.StockEditActions.quote(cardTitle(owner))}`);
        } catch (err) { toast(err.message, 'err'); }
    }
    // Every action of a menu row or key, on the current selection. at: where a follow-up menu opens.
    async function editAct(id, value, at, target) {
        const A = window.StockEditActions, choices = await readChoices(), info = choices && selectionInfo(choices, target);
        if (!info) return;
        const { kind, ids, items, name } = info, one = ids.length === 1, quoted = one ? A.quote(name) : name;
        const el = (!target && elementFor(kind, selAnchor?.id)) || elementFor(kind, ids[0]);
        if (!at) { const box = el?.getBoundingClientRect(); at = { x: box?.left ?? 8, y: box ? box.top + Math.min(box.height, 48) : 80 }; }
        const groupIds = () => info.metas.map(m => m.id);
        switch (id) {
        case 'open': return toggleInline(items[0].key, el);
        case 'toggle': return toggleBand(items[0].key);
        case 'preview': return openQuickPreview((!target && selAnchor?.id) || ids[0]);
        case 'rename': return renameInline(el);
        case 'details': case 'cover': return editDialogs.openDetailsDialog(items[0]);
        case 'tag': return openTagDialog(items[0]);
        case 'thisIs': {
            const music = items[0].category === 'music';
            return openMenu('menu', at.x, at.y, 'This is…', [{ id: 'sfx', label: 'A sound effect', disabled: !music }, { id: 'music', label: 'Music', disabled: music }], { run: row => setCategory(items[0], row.id) });
        }
        case 'explorer': return api.showInFolder(items[0].key).catch(err => toast(err.message, 'err'));
        case 'combine': return items.length > 1 ? editDialogs.openCombineDialog(items, items[0]) : undefined;
        case 'newFranchise':
            return createThenName({ edit: { action: 'create', keys: groupIds(), role: 'umbrella', label: 'New franchise' } }, `Put ${A.groupsWord(info.division, ids.length, info.inFranchise)} in a new franchise`);
        case 'newGroup': {
            const word = A.words(info.division).looseGroup[0];
            return createThenName({ edit: { action: 'create', keys: ids, label: `New ${word}` } }, `New ${word} · ${A.itemsWord(info.division, ids.length)}`);
        }
        case 'move': return openPicker(info, 'groups', choices, at);
        case 'addTo': return openPicker(info, 'items', choices, at);
        case 'top': return moveToTop(info);
        case 'hide': {
            const hidden = !info.ctx.hidden;
            return editSteps([{ edit: { action: 'details', keys: groupIds(), hidden } }], { label: `${hidden ? 'Hid' : 'Showed'} ${quoted} while browsing` });
        }
        case 'colour': {
            if (kind !== 'f') return;
            return editSteps([{ edit: { action: 'details', keys: groupIds(), color: value } }],
                { label: value ? `Coloured ${quoted} ${A.COLOURS[value].name.toLowerCase()}` : `Removed the colour of ${quoted}`, quiet: true });
        }
        case 'ungroup': case 'dissolve': {
            if (items.some(i => !i.group.stable)) { for (const i of items) await ungroupCard(i); return; }
            const label = id === 'dissolve' ? `Dissolved ${one ? quoted : name}`
                : `Ungrouped ${quoted} · ${A.itemsWord(info.division, info.ctx.items)} back to Ungrouped`;
            return keepPlace(info, () => editSteps(groupIds().map(group => ({ edit: { action: 'ungroup', keys: [group] } })), { label }));
        }
        case 'mergeFranchises': {
            const [target, ...rest] = groupIds();
            if (!await editSteps([{ edit: { action: 'merge', keys: rest, targetId: target } }], { label: `Merged ${ids.length} franchises` })) return;
            return selectGroup(target);
        }
        case 'addDivider': return createDivider(info.metas[0].id);
        case 'addAfter': return createDivider(info.dividers[0].owner, info.dividers[0].section);
        case 'left': return nudgeSelection(-1, false);
        case 'right': return nudgeSelection(1, false);
        case 'toFranchise': {
            const made = await editSteps(info.dividers.map(d => ({ sections: { action: 'toFranchise', groupId: d.owner, sectionId: d.section } })),
                { label: one ? `Made ${quoted} into a franchise` : `Made ${name} into franchises` });
            return made?.created?.[0] ? selectGroup(made.created[0]) : undefined;
        }
        case 'removeDivider':
            return keepPlace(info, () => editSteps(info.dividers.map(d => ({ sections: { action: 'remove', groupId: d.owner, sectionId: d.section, destinationId: null } })),
                { label: one ? `Removed the divider ${quoted}` : `Removed ${name}` }));
        case 'divider': {
            const item = items[0];
            if (!item.divider) return openDividerDialog(item);
            try {
                guardDrop();
                await api.setDivider(item.key, '');
                await refreshManualView();
                editDone(`Removed the divider ${A.quote(item.divider)}`, { quiet: true });
            } catch (err) { toast(err.message, 'err'); }
            return;
        }
        case 'useCover': return useAsCover(info);
        case 'toUngrouped': return backToUngrouped(info);
        }
    }

    // A name field over the name itself. Enter or leaving it saves, Esc keeps the old name.
    // renameRun: the save of a name being written; repaintOwed: a repaint that waited for the name box to close.
    let renameRun = null, repaintOwed = false;
    // Closes an open name box and waits until its name is saved; false when the name was refused.
    async function settleRename() {
        document.querySelector('input.ren')?.dispatchEvent(new Event('blur')); // not .blur(): that does nothing in a window without focus
        return renameRun ? renameRun : true;
    }
    // A name box that opens by itself (after N, G or a drop) never opens over a dialog, menu or Quick preview, or while Edit library is being left.
    const nameBoxBlocked = () => !editMode || editBusy || !!quick || !!editMenuState || !!document.querySelector('dialog[open]');
    let nameToken = 0, namePending = false; // namePending: a new name box is on its way, so typed letters are not shortcuts
    function renameInline(el, { fold = false, auto = false } = {}) {
        if (document.querySelector('input.ren') || !el?.isConnected || auto && nameBoxBlocked()) return;
        const title = el.matches('.edit-panel-title');
        const t = title ? { kind: 'g', id: editOpen?.key } : selOf(el);
        if (!t) return;
        const item = t.kind === 'v' ? null : itemByKey(t.id);
        const host = title || t.kind === 'v' ? el : el.querySelector(t.kind === 'f' ? '.fr-name' : '.title, .t, .edit-name-text, .nm > span, .st > .nm, .cap');
        if (!host) return item && editDialogs.openDetailsDialog(item);
        const old = t.kind === 'v' ? el.getAttribute('aria-label').replace(/^Divider /, '') : cardTitle(item);
        const input = h('input', { class: 'ren', 'aria-label': 'Name', autocomplete: 'off', spellcheck: 'false', maxlength: '80' }); // the store cuts names at 80
        input.value = old;
        const dragged = host.closest('[draggable="true"]');
        dragged?.setAttribute('draggable', 'false');
        const kept = [...host.childNodes];
        let done = false;
        const finish = async (save, refocus) => {
            done = true;
            const value = input.value.trim();
            host.replaceChildren(...kept);
            dragged?.setAttribute('draggable', 'true');
            if (refocus) showElement(el);
            if (!save || !value || value === old) {
                if (repaintOwed) { repaintOwed = false; paintBands(); }
                return true;
            }
            const [owner, sectionId] = t.kind === 'v' ? t.id.split('|') : [];
            const step = t.kind === 'v' ? { sections: { action: 'rename', groupId: owner, sectionId, label: value } }
                : item.group ? { edit: { action: 'rename', keys: [item.group.id], label: value } }
                    : { edit: { action: 'details', keys: [t.id], label: value } };
            const saved = await editSteps([step], { label: `Renamed to ${window.StockEditActions.quote(value)}`, fold });
            if (repaintOwed) { repaintOwed = false; if (!saved) paintBands(); } // a saved edit repaints anyway
            if (saved && refocus) {
                const next = await waitFor(() => elementFor(t.kind, t.id));
                if (next) { setSelection(t.kind, [t.id]); showElement(next); }
            }
            return !!saved;
        };
        const end = (save, refocus) => {
            if (done) return;
            const run = finish(save, refocus).finally(() => { if (renameRun === run) renameRun = null; });
            renameRun = run;
        };
        for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu', 'dragstart']) input.addEventListener(type, e => e.stopPropagation());
        input.addEventListener('keydown', e => {
            if (!e.ctrlKey && !e.metaKey) e.stopPropagation(); // Ctrl chords such as Ctrl+Shift+E reach the page
            if (e.key !== 'Enter' && e.key !== 'Escape') return;
            e.preventDefault(); end(e.key === 'Enter', true);
        });
        input.addEventListener('blur', () => end(true, false));
        host.replaceChildren(input);
        input.focus(); input.select();
    }

    // Quick preview: one file over a dimmed panel; arrows step through its list. Not the full player.
    let quick = null;
    function closeQuickPreview(refocus) {
        if (!quick) return;
        const { el, media, key } = quick;
        quick = null;
        if (media) unloadMedia(media);
        el.remove();
        if (refocus) showElement(elementFor('i', key));
    }
    function openQuickPreview(key) {
        const item = itemByKey(key);
        if (!item) return;
        closeQuickPreview();
        stopHover();
        const tray = trayList().map(i => i.key);
        const list = item.inlineOf ? state.items.filter(i => i.inlineOf === item.inlineOf && !i.group).map(i => i.key) : tray.includes(key) ? tray : [key];
        const name = cardTitle(item), type = item.kind === 'audio' ? 'aud' : item.kind === 'video' ? 'vid' : 'img';
        const box = h('div', { class: 'qp-media ' + type });
        const bar = type === 'img' ? null : h('span', { class: 'bar' }, h('i'));
        const close = h('button', { type: 'button', class: 'ib', title: 'Close (Esc)', 'aria-label': 'Close', onclick: () => closeQuickPreview(true) }, icon('close'));
        const el = h('div', { class: 'qp', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Preview: ' + name, tabindex: '-1' },
            h('div', { class: 'qp-box' }, box, h('div', { class: 'qp-cap' }, h('span', { class: 'nm', text: name, title: name }),
                item.duration ? h('span', { class: 't3', text: fmtTrackTime(item.duration) }) : null,
                list.length > 1 ? h('span', { class: 't3', text: `${list.indexOf(key) + 1} of ${list.length}` }) : null, close)));
        el.style.top = `${titleBarBottom()}px`;
        el.addEventListener('pointerdown', e => { if (e.target === el) closeQuickPreview(true); });
        el.addEventListener('keydown', e => {
            e.stopPropagation();
            if (e.key === 'Tab') { e.preventDefault(); (document.activeElement === close ? el : close).focus({ preventScroll: true }); return; }
            e.preventDefault();
            if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter' && e.target === close) return closeQuickPreview(true);
            const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
            const next = step && list[list.indexOf(key) + step];
            if (!next) return;
            setSelection('i', [next]);
            openQuickPreview(next);
        });
        const state_ = quick = { el, key, media: null };
        document.body.append(el);
        el.focus({ preventScroll: true });
        playQuick(item, box, bar, state_).catch(err => { if (quick === state_) toast(err.message, 'err'); });
    }
    async function playQuick(item, box, bar, mine) {
        if (!item.preview && item.lazy && !item.localFile && item.kind !== 'image' && !await lookUpFiles(item)) return;
        if (quick !== mine) return;
        const picture = item.hoverImage || (item.kind === 'image' || /\.gif$/i.test(item.localFile || '') ? (item.localFile ? fileUrl(item.localFile) : item.preview || item.thumb) : '');
        if (picture) return box.prepend(h('img', { src: picture, alt: cardTitle(item) }));
        let src = item.localFile ? fileUrl(item.localFile) : item.previewFile ? fileUrl(item.previewFile) : item.preview;
        if (!src && item.ytdlp) src = await (item.kind === 'audio' ? stream(item, true) : videoStream(item, true));
        if (!src || quick !== mine) return;
        let media;
        if (item.kind === 'audio') {
            const which = whichFor(item) || 'preview';
            const level = await quickly(levelFor(item, which));
            if (quick !== mine) return;
            media = trackPreview(new Audio(level ? level.url : src), () => quick === mine);
            if (level) window.PreviewLevel.attach(media, level.gainDb);
            else { startQuiet(media); playPlain(media); whenLevelled(item, which, media); }
            const canvas = h('canvas', { class: 'wave' }), peaks = waves.get(item.key) || item.peaks;
            box.prepend(canvas);
            drawWave(canvas, peaks);
            if (!peaks) backgroundWave(item, which).then(w => { if (quick === mine && w?.peaks) { setPeaks(item, w.peaks); drawWave(canvas, w.peaks); } }).catch(() => {});
        } else {
            media = trackPreview(h('video', { src, loop: true, playsinline: true, preload: 'auto' }), () => quick === mine);
            box.prepend(media);
        }
        media.loop = true;
        media.addEventListener('timeupdate', () => { bar.firstElementChild.style.width = `${Number.isFinite(media.duration) && media.duration ? media.currentTime / media.duration * 100 : 0}%`; });
        if (bar) box.append(bar);
        mine.media = media;
        media.play().catch(() => {});
    }

    // ---------- Edit mode: view, keys and the open-group panel (chunk 209) ----------
    const EDIT_IDS = Shortcuts.ACTIONS.filter(a => a.scope === 'edit').map(a => a.id);
    const saveEditSetting = patch => { Object.assign(state.settings, patch); api.saveSettings(patch).catch(() => {}); };
    // A narrow window folds the Ungrouped list by itself; opening it there lasts until the width changes and is not saved.
    const narrowWin = window.matchMedia('(max-width: 600px)');
    let narrowUngrouped = false;
    const ungroupedOpen = () => narrowWin.matches ? narrowUngrouped : !!state.settings?.showUngroupedPanel;
    narrowWin.addEventListener('change', () => { narrowUngrouped = false; if (editMode) { paintLibView(); paintEditBar(); } });
    $('#editTreeBtn').addEventListener('click', () => treeDrawerOpen() ? closeTreeDrawer() : openTreeDrawer());
    document.addEventListener('mousedown', e => {
        if (treeDrawerOpen() && !e.target.closest?.('#editTree, #editTreeBtn, #cardMenu, dialog')) closeTreeDrawer();
    });
    async function ungroupCard(item) {
        try {
            await api.ungroup(item.key);
            leavePlaylistView();
            if (editMode) await refreshManualView();
            else runSearch(true);
            toast('Ungrouped.', 'ok');
        }
        catch (err) { toast(err.message, 'err'); }
    }
    // A key acts like the matching menu row; with nothing selected it takes the focused thing.
    async function runEditAction(act) {
        switch (act) {
        case 'edit.contents': setEditContents(editContents() === 'thumbs' ? 'names' : 'thumbs'); return;
        case 'edit.ungrouped':
            if (narrowWin.matches) narrowUngrouped = !narrowUngrouped;
            else saveEditSetting({ showUngroupedPanel: !state.settings.showUngroupedPanel });
            paintLibView(); paintEditBar(); return;
        case 'edit.undo': return undoGroupEdit();
        case 'edit.redo': return redoGroupEdit();
        }
        const block = act === 'edit.rename' && document.activeElement?.closest?.(DIVIDER_SEL);
        if (block && !block.dataset.section) return renameBuiltinSection(block.dataset.owner, block.textContent.replace(/ · \d+$/, ''));
        if (!selKind()) {
            const el = document.activeElement?.closest?.(SELECTABLE), t = el && selOf(el);
            if (!t) return;
            setSelection(t.kind, [t.id]);
        }
        const choices = await readChoices(), info = choices && selectionInfo(choices);
        if (!info) return;
        const { kind, items, division } = info, one = info.ids.length === 1, item = items?.[0];
        const color = /^edit\.color(\d)$/.exec(act);
        const id = color ? kind === 'f' && 'colour' : {
            'edit.open': one && { g: 'open', f: 'toggle', i: 'preview', v: 'rename' }[kind],
            'edit.select': one && { i: 'preview', g: 'open' }[kind],
            'edit.rename': one && 'rename',
            'edit.details': one && kind !== 'v' && 'details',
            'edit.group': kind === 'g' && window.StockEditActions.words(division).fr && 'newFranchise',
            'edit.newGroup': kind === 'i' && 'newGroup',
            'edit.merge': kind === 'g' && !one && 'combine',
            'edit.remove': { g: 'ungroup', f: 'dissolve', v: 'removeDivider', i: items?.every(i => i.inlineOf) && 'toUngrouped' }[kind],
            'edit.divider': one && { f: 'addDivider', v: 'addAfter', i: item?.inlineOf && 'divider' }[kind],
            'edit.top': (kind === 'g' || kind === 'f') && 'top',
            'edit.hide': (kind === 'g' || kind === 'f') && 'hide',
        }[act];
        if (id) return editAct(id, color ? Number(color[1]) : undefined);
    }

    // Alt+arrows: move the selection among its siblings. Up and Down jump a row. One quiet step.
    async function nudgeSelection(delta, vertical) {
        const A = window.StockEditActions, kind = selKind();
        if (!kind || !selAnchor) return;
        const ids = [...selectedIds(kind)], anchor = selAnchor.id;
        const elements = gridSelectables().filter(el => selOf(el).kind === kind);
        const elementOf = id => elements.find(el => selOf(el).id === id);
        let choices;
        try { choices = await api.groupEditChoices(); } catch (err) { return toast(err.message, 'err'); }
        const byId = id => choices.groups.find(g => g.id === id), groupOf = key => byId(itemByKey(key)?.group?.id);
        // idOf maps a selected id to its id in the order being changed.
        let order, idOf = id => id, name, step;
        if (kind === 'v') {
            const [owner, section] = anchor.split('|');
            order = dividerOrder(owner); idOf = id => (id.startsWith(owner + '|') ? id.slice(owner.length + 1) : null);
            name = elementOf(anchor)?.getAttribute('aria-label')?.replace(/^Divider /, '') || section;
            step = next => ({ sections: { action: 'reorderSections', groupId: owner, order: next } });
        } else if (kind === 'i') {
            const item = itemByKey(anchor), owner = item?.inlineOf && itemByKey(item.inlineOf)?.group?.id;
            if (!owner) return; // Ungrouped files have no order of their own
            const sec = item.sectionId || null;
            order = membersOf(owner).filter(i => (i.sectionId || null) === sec).map(i => i.key);
            name = cardTitle(item);
            step = next => ({ sections: { action: 'reorderMembers', groupId: owner, sectionId: sec, order: next } });
        } else {
            const g = groupOf(anchor);
            if (!g) return;
            const parent = g.parentId || null;
            if (kind === 'g' && !parent) return toast(`${A.words(g.division).looseHead} are ordered by name`);
            order = choices.groups.filter(x => x.division === g.division && (x.parentId || null) === parent
                && (parent ? (x.sectionId || null) === (g.sectionId || null) : kind !== 'f' || x.role === 'umbrella')).map(x => x.id);
            idOf = key => groupOf(key)?.id;
            name = cardTitle(itemByKey(anchor));
            step = next => ({ edit: { action: 'reorder', division: g.division, parentId: parent, order: next } });
        }
        // Up and Down: as many places as the first row holds.
        const tops = order.map(id => elements.find(el => idOf(selOf(el).id) === id)).filter(Boolean).map(el => el.getBoundingClientRect().top);
        const perRow = vertical && (kind === 'g' || kind === 'i') ? tops.filter(top => Math.abs(top - tops[0]) < 4).length || 1 : 1;
        const next = A.nudge(order, ids.map(idOf).filter(id => id != null), delta * perRow);
        if (!next) return toast(A.edgeText(delta, vertical));
        if (!await editSteps([step(next)], { label: ids.length === 1 ? `Moved ${A.quote(name)}` : `Moved ${ids.length}`, quiet: true })) return;
        setSelection(kind, ids, anchor);
        revealSelection();
    }
    // Arrows move focus and selection to the nearest neighbour; Shift extends. The open panel keeps them inside.
    function editArrow(e) {
        const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!dir || e.ctrlKey || e.metaKey) return false;
        const [dx, dy] = dir;
        if (e.altKey) {
            if (e.shiftKey) return false;
            e.preventDefault(); nudgeSelection(dx || dy, !!dy); return true;
        }
        if (document.activeElement?.closest?.('#editTree')) return false; // the tree has its own arrows
        const here = document.activeElement?.closest?.(SELECTABLE);
        const go = (el, shift = e.shiftKey) => { selectEl(el, { shift }); el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); paintRoving(); };
        const stepTray = from => {
            e.preventDefault();
            const list = trayList(), at = list.findIndex(i => i.key === from), { cols = 1, rh = 0, pad = 0 } = trayGeometry || {};
            const to = Math.max(0, Math.min(list.length - 1, at + dx + dy * cols));
            if (at < 0 || to === at) return true;
            const body = $('#ungroupedList'), top = pad + Math.floor(to / cols) * rh;
            if (top < body.scrollTop) body.scrollTop = top; else if (top + rh > body.scrollTop + body.clientHeight) body.scrollTop = top + rh - body.clientHeight;
            drawTray(); // only the tiles in view exist
            const tile = trayTiles.get(list[to].key);
            if (tile) go(tile);
            return true;
        };
        if (here?.matches('.titem')) return stepTray(here.dataset.key);
        // The focused tile was scrolled away and dropped: carry on from the selected file.
        if (!here && document.activeElement === document.body && selAnchor?.kind === 'i' && trayList().some(i => i.key === selAnchor.id)) return stepTray(selAnchor.id);
        const all = gridSelectables();
        if (!here) {
            const top = $('#scroller').getBoundingClientRect().top;
            const first = all.find(el => el.getBoundingClientRect().bottom > top + 4);
            if (!first) return false;
            e.preventDefault(); go(first, false); return true;
        }
        e.preventDefault();
        const panel = here.closest('.edit-panel');
        if (!panel && dy === 1 && !e.shiftKey && editOpen && here.dataset.key === editOpen.key) {
            const inside = all.find(el => el.closest('.edit-panel'));
            if (inside) { go(inside); return true; }
        }
        // A divider is measured from its left edge, so Down lands on the first card of the row under it.
        const box = here.getBoundingClientRect(), edge = here.matches(DIVIDER_SEL), cx = edge ? box.left : box.left + box.width / 2, cy = box.top + box.height / 2;
        let best = null, score = Infinity;
        for (const el of all) {
            if (el === here || el.closest('.edit-panel') !== panel) continue;
            const b = el.getBoundingClientRect(), x = (edge ? b.left : b.left + b.width / 2) - cx, y = b.top + b.height / 2 - cy;
            const along = dx ? x * dx : y * dy, across = Math.abs(dx ? y : x);
            if (along > 4 && along + 3 * across < score) { score = along + 3 * across; best = el; }
        }
        if (!best && panel && dy === -1 && editOpen) best = all.find(el => !el.closest('.edit-panel') && el.dataset.key === editOpen.key);
        if (best) go(best);
        return true;
    }
    // Edit-mode click rules for a group card: a click opens its contents; Ctrl / Shift picks it.
    function playlistCardClick(e, item, card) {
        if (editMode && editEligible(item)) return selectEl(card, pickMods(e));
        if (galleriesOn() && !e.shiftKey) return toggleGallery(item.key);
        if (bandsOn() && item.kind === 'audio' && !LV.isFranchise(item)) return openAlbumPanel(item);
        if (bandsOn() && item.kind === 'video') return openPlaylistView(item.key);
        return inlineActive() ? toggleInline(item.key, card) : openPlaylistView(item.key);
    }
    // A divider label in Edit library: focusable (Delete, F2, Alt+arrows) and draggable to reorder.
    function dividerLabel(cls, text, id, owner) {
        return h('div', { class: cls, text, tabindex: '0', role: 'button', 'data-section': id, 'data-owner': owner, 'aria-label': 'Divider ' + text });
    }
    // The plus at the end of a band's divider line: the same path as the Add divider menu row. On the built-in block (no id) the new divider goes to the end.
    function dividerPlus(text, id, owner) {
        const button = h('button', { type: 'button', class: 'sec-add', title: 'Add divider after', 'aria-label': 'Add a divider after ' + text,
            onclick: e => { e.stopPropagation(); createDivider(owner, id || null); },
            onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); } });
        button.innerHTML = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>';
        return h('span', { class: 'sec-end' }, button);
    }
    const secRow = () => state.kind === 'video' ? 'sec-row vid' : 'sec-row'; // an empty one takes the card's shape
    // A franchise's section headings become labelled sections laid side by side (grid view).
    function editSections(nodes, owner) {
        const out = [];
        let sec = null;
        for (const n of nodes) {
            if (n.classList?.contains('section-head')) {
                const id = n.dataset.section || '';
                sec = h('div', { class: 'edit-sec' }, dividerLabel('edit-sec-label', n.textContent, id, owner)); out.push(sec);
            }
            else if (sec) sec.append(n);
            else out.push(n);
        }
        for (const x of out) if (x.classList?.contains('edit-sec')) { const cards = Math.max(1, x.children.length - 1); x.style.setProperty('--n', String(Math.min(4, cards))); }
        return out;
    }

    // After a resize or repaint the open panel goes back after its (new) row.
    function replaceEditPanel() {
        if (!editOpen) return;
        const card = document.querySelector(`#grid .card[data-key="${CSS.escape(editOpen.key)}"]`);
        if (!card) return;
        if (editOpen.stale) openEditPanel(editOpen.key, card, { scroll: false });
        else { card.classList.add('edit-open'); placeEditPanel(editOpen.panel, card); }
    }
    let editOpen = null; // the open group's panel: { key, item, panel, body, r }
    const editContents = () => state.settings?.editContents?.[state.kind] === 'thumbs' ? 'thumbs' : 'names';
    const editPanelFor = key => !!editOpen && editOpen.key === key && editOpen.panel.isConnected !== false;
    function setEditContents(value) {
        saveEditSetting({ editContents: { ...state.settings.editContents, [state.kind]: value } });
        renderEditPanel();
    }
    // The panel goes after the last card of the card's row, with a notch under the card.
    function placeEditPanel(panel, card) {
        const parent = card?.parentElement;
        if (!parent) return;
        const hold = card.closest('.fr.band, .fr.plain');
        if (hold && parent.classList.contains('loose')) {
            // Loose albums wrap: the panel goes after the last cover on the clicked cover's row, as on the board.
            panel.remove();
            let last = card;
            for (let el = card.nextElementSibling; el?.classList.contains('card') && el.offsetTop === card.offsetTop; el = el.nextElementSibling) last = el;
            last.after(panel);
        } else if (hold) {
            // A franchise's sections can wrap: the panel follows the row of sections the card sits in.
            panel.remove();
            let last = parent.classList.contains('edit-sec') ? parent : null;
            if (!last) hold.append(panel);
            else {
                for (let el = last.nextElementSibling; el?.classList.contains('edit-sec') && el.offsetTop === parent.offsetTop; el = el.nextElementSibling) last = el;
                last.after(panel);
            }
        }
        else {
            // In a franchise's side-by-side sections the "row" is a row of sections, so the panel spans all of them.
            const unit = parent.classList?.contains('edit-sec') ? parent : card, kind = unit === card ? 'card' : 'edit-sec';
            let last = unit;
            for (let el = unit.nextElementSibling; el && el.classList.contains(kind) && el.offsetTop === unit.offsetTop; el = el.nextElementSibling) last = el;
            last.after(panel);
        }
        const box = card.getBoundingClientRect();
        panel.style.setProperty('--nx', Math.round(box.left + box.width / 2 - panel.getBoundingClientRect().left) + 'px');
    }
    let editPlaceTimer = 0;
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => {
        cancelAnimationFrame(editPlaceTimer);
        editPlaceTimer = requestAnimationFrame(replaceEditPanel);
    }).observe($('#grid'));
    async function openEditPanel(key, card, { scroll = true } = {}) {
        const item = itemByKey(key);
        if (!item?.playlist) return;
        closeEditPanel();
        const body = h('div', { class: 'edit-panel-body' }, h('div', { class: 'inline-note', text: 'Loading…' }));
        const panel = h('section', { class: 'edit-panel', 'data-of': key, role: 'group', 'aria-label': cardTitle(item) }, body);
        editOpen = { key, item, panel, body, r: null };
        card.classList?.add('edit-open');
        placeEditPanel(panel, card);
        if (scroll) panel.scrollIntoView?.({ block: 'nearest' });
        try {
            const r = await api.openPlaylist(key, { category: item.category });
            if (editOpen?.panel !== panel) return;
            if (!state.items.some(i => i.key === key)) return closeEditPanel(); // a new search without this group
            state.items = LV.insertMembers(state.items, key, r.items);
            editOpen.r = r;
            renderEditPanel();
            if (scroll) panel.scrollIntoView?.({ block: 'nearest' });
        } catch (err) {
            if (editOpen?.panel === panel) body.replaceChildren(h('div', { class: 'inline-note err', text: `Couldn't open the ${groupWord(item)}: ${err.message}` }));
        }
    }
    function renderEditPanel() {
        if (!editOpen?.r) return;
        const { key, item, panel, body, r } = editOpen, mode = editContents();
        const members = state.items.filter(i => i.inlineOf === key);
        const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Show contents as' },
            ...[['names', 'Names'], ['thumbs', 'Cards']].map(([value, label]) =>
                h('button', { type: 'button', class: 'btn small' + (mode === value ? ' on' : ''), 'aria-pressed': String(mode === value), onclick: () => setEditContents(value) }, label)));
        const head = h('header', { class: 'edit-panel-head' }, h('strong', { class: 'edit-panel-title', text: cardTitle(item) }),
            h('span', { class: 'muted small', text: plural(item.playlist?.count > members.length ? item.playlist.count : members.length, listUnit(item)) }), seg,
            h('button', { type: 'button', class: 'btn small ghost', 'aria-label': 'Close ' + cardTitle(item), onclick: () => collapseInline(key) }, 'Close'));
        if (mode === 'names') {
            body.replaceChildren(members.length
                ? h('ol', { class: 'edit-names' }, ...members.map((m, i) => h('li', { class: 'edit-name', tabindex: '0', role: 'button', 'aria-label': cardTitle(m), 'data-key': m.key, 'data-owner': item.group?.id, oncontextmenu: e => trackEditMenu(e, m) },
                    h('span', { class: 'edit-no', text: String(i + 1) }), h('span', { class: 'edit-name-text', text: cardTitle(m) }))))
                : h('div', { class: 'inline-note', text: `This ${groupWord(item)} is empty.` }));
        } else {
            const { nodes, soundGrid } = listNodes(item, { ...r, items: members }, { tiles: true });
            const grid = h('div', { class: 'grid inline-grid edit-thumbs' }, ...(members.length ? nodes : [h('div', { class: 'inline-note', text: `This ${groupWord(item)} is empty.` })]));
            grid.classList.toggle('audio', soundGrid);
            body.replaceChildren(grid);
            fetchAllAhead(members);
        }
        panel.replaceChildren(head, body);
        paintEditBar();
    }
    function closeEditPanel() {
        if (!editOpen) return;
        const { key, panel } = editOpen;
        editOpen = null;
        panel.remove();
        state.items = LV.removeMembers(state.items, key);
        for (const c of document.querySelectorAll('#grid .card.edit-open')) c.classList.remove('edit-open');
    }
    document.addEventListener('mousedown', () => document.body.classList.remove('kbd'));

    document.addEventListener('keydown', e => {
        if (document.querySelector('dialog[open]') || quick) return; // Quick preview owns the keys while it is open
        const playerOpen = $('#player')?.hidden === false; // the full player sits over Edit library and owns the keys
        if (editMode && !playerOpen && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
            e.preventDefault(); e.stopImmediatePropagation();
            if (window.matchMedia('(max-width: 860px)').matches) openTreeDrawer();
            $('#treeq')?.focus(); $('#treeq')?.select();
            return;
        }
        if (e.key !== 'Escape') {
            const typing = e.target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName);
            if (!typing && ['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) document.body.classList.add('kbd');
            // Edit mode has its own key layer; playback keys are not consulted while it is on.
            if (editMode && !typing && !namePending && !e.defaultPrevented && $('#player')?.hidden !== false) {
                if (editArrow(e)) return;
                const chord = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey ? e.key.toLowerCase() : '';
                if (chord === 'a' || chord === 'y') { e.preventDefault(); if (chord === 'a') selectAll(); else if (!e.repeat) redoGroupEdit(); return; }
                // Backspace is a second Delete, unless the user bound it to something else.
                const act = Shortcuts.actionFor(e, state.settings, EDIT_IDS) || (e.key === 'Backspace' && !chord && !e.altKey ? 'edit.remove' : null);
                const onControl = ['BUTTON', 'A'].includes(e.target?.tagName) && !e.target.closest?.('.card');
                if (act && !(onControl && ['edit.open', 'edit.select'].includes(act))) { e.preventDefault(); if (!e.repeat) runEditAction(act); return; }
            }
            if (!e.repeat && !e.defaultPrevented && !playerOpen && (!typing || e.ctrlKey || e.metaKey || e.altKey) && state.site === 'folders' &&
                Shortcuts.actionFor(e, state.settings, ['organization.edit']) === 'organization.edit') { e.preventDefault(); setEditMode(!editMode); }
            return;
        }
        if ($('#cardMenu')?.hidden === false) return; // Esc closes an open menu first (its own listener)
        if (editMode && treeDrawerOpen()) { e.preventDefault(); closeTreeDrawer(); return; }
        if (editMode && !playerOpen) {
            const typing = e.target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName);
            const selected = groupSel.size || divSel.size || basket.sel.keys.length;
            // An open album panel or album closes through its own listener first.
            if (e.defaultPrevented || !typing && !selected && !editOpen && (albumPanel.key || listView)) return;
            e.preventDefault();
            // Esc steps out one thing at a time: typing, selection, the open panel, then Edit library itself.
            if (typing) e.target.blur();
            else if (selected) { clearEditSelection(); paintEditBar(); }
            else if (editOpen) closeEditPanel();
            else askLeave();
        } else if (groupSel.size) clearGroupSel();
    });
    // Where a horizontal position sits in the card's playing preview: seconds into the audio or video,
    // or null when that spot doesn't map to the preview (no preview yet, or an audio cover).
    // Left of an audio card's waveform: only a shown cover counts as "off the waveform" (it opens the
    // player); plain margin seeks to the start.
    // A track row's waveform strip, including the few px of row padding above and below it.
    function onStrip(e, card) {
        if (e.target.closest('.st')) return true;
        const st = card.classList.contains('strk') && !e.target.closest('.ha, .no, .d, button') && card.querySelector('.st');
        if (!st) return false;
        const r = st.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right;
    }
    function onCover(card, clientX) {
        const cover = card.querySelector('img.cover');
        return !!(cover && cover.offsetWidth && clientX < card.querySelector('canvas.wave').getBoundingClientRect().left);
    }
    function hoverTimeAt(card, item, clientX) {
        const media = item.kind === 'audio' ? hover.audio : item.kind === 'video' ? hover.video : null;
        if (!media || !Number.isFinite(media.duration) || !media.duration) return null;
        const r = (item.kind === 'audio' ? card.querySelector('canvas.wave') || card.querySelector('.media') : card.querySelector('.media')).getBoundingClientRect();
        if (!r.width || onCover(card, clientX)) return null;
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
        if (hover.card !== card || !(e.target.closest('.media') || onStrip(e, card))) return false;
        if (item.kind === 'audio' && hover.audio) {
            if (onCover(card, e.clientX)) return false; // on the cover: opens the player
        }
        return seekHoverAt(card, item, e.clientX);
    }
    // Alt over a playing preview: press it once to jump the playhead to the pointer, or hold it and
    // move the mouse to drag the playhead. This works without opening the full player.
    let lastPointerX = 0;
    let altHoverSeeking = false;
    function holdHoverAt(card, item, clientX) {
        altHoverSeeking = true;
        (hover.audio || hover.video)?.pause();
        seekHoverAt(card, item, clientX);
    }
    const hoveredCard = () => hover.card || document.querySelector('.card:hover');
    document.addEventListener('pointermove', e => {
        lastPointerX = e.clientX;
        if (!e.altKey || cardRangeDrag || !$('#player').hidden || document.querySelector('dialog[open]')) return;
        const card = hoveredCard();
        if (!card || card !== hover.card) return;
        const item = itemByKey(card.dataset.key);
        if (item) holdHoverAt(card, item, e.clientX);
    }, { passive: true });
    document.addEventListener('keydown', e => {
        if (e.key !== 'Alt' || e.repeat || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
        if (!$('#player').hidden || document.querySelector('dialog[open]')) return;
        altHoverSeeking = true;
        const card = hoveredCard();
        if (!card || card !== hover.card) return;
        const item = itemByKey(card.dataset.key);
        if (item) holdHoverAt(card, item, lastPointerX);
    });
    document.addEventListener('keyup', e => {
        if (e.key !== 'Alt' || !altHoverSeeking) return;
        altHoverSeeking = false;
        if (!$('#player').hidden || document.querySelector('dialog[open]')) return;
        (hover.audio || hover.video)?.play().catch(() => {});
    });
    function cancelAltHover() {
        if (!altHoverSeeking) return;
        altHoverSeeking = false;
        stopHover();
    }
    window.addEventListener('blur', cancelAltHover);
    document.addEventListener('pointercancel', cancelAltHover);
    document.addEventListener('visibilitychange', () => { if (document.hidden) cancelAltHover(); });
    // Double-click opens the player (also on a playing preview, and in selection mode).
    for (const root of ['#grid', '#ungroupedSide']) $(root).addEventListener('dblclick', e => {
        if (!editMode || e.target.closest('input, button, [data-act]')) return;
        const el = e.target.closest(SELECTABLE), t = el && selOf(el);
        if (!t) return;
        if (t.kind === 'g') toggleInline(t.id, el); else if (t.kind === 'i') openQuickPreview(t.id); else renameInline(el);
    });
    $('#grid').addEventListener('dblclick', e => {
        const card = e.target.closest('.card');
        if (card && !editMode && !e.target.closest('[data-act]') && !itemByKey(card.dataset.key)?.playlist) openPlayer(card.dataset.key);
    });
    // A click on empty space between the cards clears the basket (with Undo); in Edit library, the selection.
    const EMPTY_NOT = '.card, .fr-head, .edit-name, .edit-sec-label, .sec-label[data-owner], .titem, button, input, label, a';
    $('#scroller').addEventListener('click', e => {
        if (editMode) { if (!e.target.closest(EMPTY_NOT)) clearEditSelection(); return; }
        if ((e.target === $('#scroller') || e.target === $('#grid')) && basket.sel.keys.length && !basket.run) clearBasket();
    });
    $('#ungroupedSide').addEventListener('click', e => { if (editMode && !e.target.closest(EMPTY_NOT)) clearEditSelection(); });

    // Right-click drag across a playing preview sets In and Out, like the player's scrub bar.
    // A plain right-click (no drag) opens the menu; Alt + right-click (no drag) clears the marks; while dragging, the preview seeks so you
    // can see the frame each point lands on.
    let cardRangeDrag = null;
    // The context menu opens on mouse-up, after the drag already ended: block it for a moment, and while a drag is on.
    document.addEventListener('contextmenu', e => {
        if (performance.now() < ui.markMenuBlockUntil || cardRangeDrag || player.rangeDragging()) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    const rangeDown = e => {
        if (e.button !== 2) return;
        const card = e.target.closest('.card');
        if (!card || card !== hover.card || !(e.target.closest('.media') || onStrip(e, card))) return;
        const item = itemByKey(card.dataset.key);
        const from = item && hoverTimeAt(card, item, e.clientX);
        if (from == null || !canMark(item)) return;
        e.preventDefault();
        e.stopPropagation();
        cardRangeDrag = { card, item, from, moved: false, x0: e.clientX, alt: e.altKey, pointerId: e.pointerId, dur: item.kind === 'audio' ? hover.audio.duration : hover.video.duration };
        card.setPointerCapture(e.pointerId);
        card.classList.add('marking');
    };
    const rangeMove = e => {
        if (!cardRangeDrag) return;
        const { card, item } = cardRangeDrag;
        if (!cardRangeDrag.moved && Math.abs(e.clientX - cardRangeDrag.x0) < 4) return; // a still right-click stays a click
        const t = hoverTimeAt(card, item, e.clientX);
        if (t == null) return;
        cardRangeDrag.moved = true;
        seekHoverAt(card, item, e.clientX); // show the frame under the pointer as the range is drawn
        const fps = markFps(item);
        const a = Marks.snap(Math.min(t, cardRangeDrag.from), fps);
        const b = Marks.snap(Math.max(t, cardRangeDrag.from), fps);
        setMark(item, { in: a, out: b }, cardRangeDrag.dur);
    };
    function endCardRange() {
        if (!cardRangeDrag) return;
        const { card, item, moved, pointerId, alt } = cardRangeDrag;
        // A drag already set the marks; swallow the menu that follows it. Alt + click with no drag clears the marks.
        if (moved) ui.markMenuBlockUntil = performance.now() + 500;
        else if (alt) { ui.markMenuBlockUntil = performance.now() + 500; setMark(item, null); }
        cardRangeDrag = null;
        card.classList.remove('marking');
        if (card.hasPointerCapture?.(pointerId)) card.releasePointerCapture(pointerId);
    }
    $('#scroller').addEventListener('contextmenu', e => { if (editMode && !e.target.closest('.card, .fr, .edit-name, .edit-panel, .edit-sec-label')) emptyEditMenu(e); });
    for (const root of [$('#grid'), $('#albumPanel')]) {
        root.addEventListener('pointerdown', rangeDown); root.addEventListener('pointermove', rangeMove);
        root.addEventListener('pointerup', endCardRange); root.addEventListener('pointercancel', endCardRange);
        root.addEventListener('contextmenu', e => {
            if (cardRangeDrag || (e.altKey && e.target.closest('.card .media, .card .st'))) e.preventDefault();
        });
    }

    // ---------- hover previews ----------
    const hover = { card: null, timer: null, video: null, audio: null, raf: 0 };
    let hovered = null; // the card under the pointer, for the preview key
    // Scrolling slides cards under a still pointer: no preview starts until the scrolling stops and the
    // pointer moves (it used to flash a black video and jump the playline on every card passed).
    let enteredQuiet = null;
    document.addEventListener('scroll', () => { ui.hoverQuietUntil = Math.max(ui.hoverQuietUntil, performance.now() + 200); }, { capture: true, passive: true });

    // Every preview element made (hover, player), so closing can silence them all. Each one also
    // stops itself if it starts while no longer the current one (its audio, levelled copy or
    // YouTube link arrived after the player was closed or moved on).
    const previewEls = new Set();
    function trackPreview(el, isCurrent) {
        previewEls.add(el);
        el.addEventListener('play', () => {
            if (!isCurrent()) unloadMedia(el);
            else if (altHoverSeeking && (hover.audio === el || hover.video === el)) el.pause();
        });
        return el;
    }
    function unloadMedia(el) {
        previewEls.delete(el);
        plainMedia.delete(el);
        el.pause();
        if (el.hasAttribute('src')) { el.removeAttribute('src'); el.load?.(); }
    }
    // Web Audio can retain an unloaded element. Its listeners must never capture a card
    // (and thereby the entire detached grid), or update a later hover on that card.
    function hoverAudio(src) {
        const audio = trackPreview(new Audio(src), () => hover.audio === audio);
        audio.addEventListener('ended', () => {
            if (hover.audio === audio) hover.card.classList.remove('playing');
        });
        return audio;
    }

    function waitForHover(el) {
        hover.card.classList.add('buffering');
        const done = () => {
            if (hover.audio === el || hover.video === el) hover.card.classList.remove('buffering');
        };
        for (const ev of ['playing', 'error', 'abort', 'emptied']) el.addEventListener(ev, done, { once: true });
    }
    // Closing the player leaves the pointer over a card: no preview starts from that for a moment.

    // force: asked for with the preview key, so neither the off switch nor the quiet moment applies.
    function startHover(card, item, force) {
        if ((!force && (state.settings.hoverPreviews === false || performance.now() < ui.hoverQuietUntil)) || !$('#player').hidden || card.classList.contains('autoplay')) return;
        if (!force && previewsOff(item)) return;
        stopHover();
        hover.card = card;
        // Show the starting position immediately, keeping the dwell delay for media work.
        const timed = (item.kind === 'audio' || item.kind === 'video') && !item.playlist &&
            !item.hoverImage && !/\.gif$/i.test(item.localFile || '') &&
            (item.preview || item.previewFile || item.localFile || item.lazy || item.ytdlp || item.downloaded);
        const pending = timed && card.querySelector('.playline');
        if (pending) {
            const wave = item.kind === 'audio' && card.querySelector('canvas.wave');
            pending.style.display = 'block';
            pending.style.left = wave ? `${Marks.waveLeft(wave, pending)}px` : '0px';
            hover.pendingLine = pending;
        }
        // A second visit to the same card can overtake a pending lookup from the first.
        const timer = hover.timer = setTimeout(() => begin().finally(() => {
            if (hover.timer === timer) clearPendingLine();
        }), item.kind === 'audio' ? 120 : 220);
        async function begin() {
            // Fresh downloads may have a ready flag before the next search supplies localFile.
            if (!force && (state.settings.noPreview || []).includes(item.source)) {
                const localFile = item.localFile || await api.previewFile(item.key, 'local').catch(() => null);
                if (!localFile || hover.timer !== timer) return;
                item = { ...item, localFile, hoverImage: null };
            }
            if (!item.preview && item.lazy && !item.localFile && item.kind !== 'image') {
                card.classList.add('buffering');
                const found = await lookUpFiles(item);
                if (hover.timer !== timer) return;
                card.classList.remove('buffering');
                if (!found) return;
            }
            const picture = item.hoverImage || (/\.gif$/i.test(item.localFile || '') ? fileUrl(item.localFile) : '');
            if (picture) {
                // Stickers and downloaded GIFs: their animated picture, which a <video> can't play.
                const img = card.querySelector('img.thumb');
                if (img) { img.dataset.still = img.src; img.src = picture; hover.img = img; }
                return;
            }
            if (item.playlist) return;
            let src = item.localFile && item.kind !== 'image' ? fileUrl(item.localFile)
                : item.previewFile ? fileUrl(item.previewFile) : item.preview; // previewFile: fetched ahead
            // YouTube and other yt-dlp results: a direct link to their audio, or for YouTube videos a
            // small MP4 (both looked up ahead, see fetchAhead).
            if (!src && item.ytdlp && (item.kind === 'audio' || (item.kind === 'video' && item.source === 'youtube'))) {
                card.classList.add('loading', 'buffering');
                src = await (item.kind === 'audio' ? stream(item, true) : videoStream(item, true));
                if (hover.timer !== timer) return;
                card.classList.remove('loading', 'buffering');
            }
            if (!src || item.kind === 'image') return;
            if (item.kind === 'video') {
                if (!card.querySelector('.media')) return; // a row in an album: nowhere to show a picture
                const v = trackPreview(showWhenFramed(h('video', { src, muted: true, loop: true, playsinline: true, preload: 'auto' })), () => hover.video === v);
                v.muted = true;
                const media = card.querySelector('.media');
                // Direct child only: "In project" is a .badge nested in .flags, which insertBefore rejects.
                media.insertBefore(v, media.querySelector(':scope > .badge, :scope > .flags'));
                v.addEventListener('loadedmetadata', () => learnShape(item, v.videoWidth, v.videoHeight));
                hover.video = v;
                waitForHover(v);
                if (!altHoverSeeking) v.play().catch(() => {});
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
                if (hover.timer !== timer) return;
                const a = hoverAudio(level ? level.url : src);
                if (level) {
                    window.PreviewLevel.attach(a, level.gainDb);
                    if (level.peaks) setPeaks(item, level.peaks, true);
                } else {
                    startQuiet(a);
                    playPlain(a);
                    whenLevelled(item, which, a);
                }
                skipLeadingSilence(a, item);
                hover.audio = a;
                waitForHover(a);
                if (!altHoverSeeking) a.play().catch(() => {});
                card.classList.add('playing');
                const line = card.querySelector('.playline');
                const wave = card.querySelector('canvas.wave');
                const tick = () => {
                    // Across the waveform only (it starts after the cover, if the card has one); at its
                    // start while the sound is still loading.
                    const at = playFraction(a);
                    line.style.left = `${Marks.waveLeft(wave, line) + at * wave.offsetWidth}px`;
                    hover.raf = requestAnimationFrame(tick);
                };
                tick();
            }
        }
    }

    function clearPendingLine() {
        if (hover.pendingLine) hover.pendingLine.style.display = '';
        hover.pendingLine = null;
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
            if (url) answerBytes.set(p, 2 * url.length + 100);
            return url;
        });
        known.set(item.key, p);
        capSize(known);
        return p;
    }

    // Per-item caches only grow while the panel stays open: forget the oldest past this many entries
    // or this many estimated bytes (a pending/resolved promise weighs what its answer was noted at).
    const answerBytes = new WeakMap();
    const weigh = v => typeof v === 'string' ? 2 * v.length : Array.isArray(v) ? 8 * v.length : v?.then ? answerBytes.get(v) || 100 : (v?.peaks?.length || 0) * 8 + 100;
    function capSize(c, max = 2000, maxBytes = 8 * 1024 * 1024) {
        let bytes = 0;
        for (const e of c) bytes += weigh(c instanceof Set ? e : e[1]);
        while (c.size > 1 && (c.size > max || bytes > maxBytes)) {
            const k = c.keys().next().value;
            bytes -= weigh(c instanceof Set ? k : c.get(k));
            c.delete(k);
        }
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
    // Streamed audio is decoded in full for waveforms. Only fetch short clips ahead
    // (long ones get theirs once hovered or opened).
    const AHEAD_MAX_STREAM_SECONDS = 8 * 60;
    const tooLongAhead = item => item.duration > (item.ytdlp ? AHEAD_MAX_STREAM_SECONDS : AHEAD_MAX_SECONDS);
    // A card that comes into view goes to the front of the queue.
    function aheadFirst(item) {
        const i = aheadQueue.indexOf(item);
        if (i > 0) { aheadQueue.splice(i, 1); aheadQueue.unshift(item); }
    }
    // A background YouTube lookup can pause downloads too. Wait for hover or Player.
    const aheadWanted = items => items.filter(i => i.source !== 'youtube' &&
        !i.playlist && !i.gif && !i.sticker && (i.kind === 'audio' || i.kind === 'video') && !i.localFile && !i.ready && !tooLongAhead(i));
    // Links not looked up yet start when their card nears the screen (cards rebuilt by a repaint need watching again).
    function observeAhead(items) {
        const need = aheadWanted(items).filter(i => i.ytdlp && !i.preview);
        if (!need.length) return;
        const cards = new Map(); // one query, not one per link
        for (const c of document.querySelectorAll('.card[data-key]')) cards.set(c.dataset.key, c);
        for (const i of need) { const card = cards.get(i.key); if (card) nearObserver.observe(card); }
    }
    function fetchAllAhead(items, reset = false) {
        if (reset) { aheadQueue = []; nearObserver.disconnect(); api.dropPreviewQueue(); } // the old results' links aren't needed now
        observeAhead(items);
        aheadQueue.push(...aheadWanted(items).filter(i => !i.ytdlp || i.preview));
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
    }, { rootMargin: '0px 0px 25% 0px', scrollMargin: '0px 0px 100% 0px' });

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
    function previewsOff(item) {
        if (!(state.settings.noPreview || []).includes(item.source)) return false;
        // A downloaded section cannot stand in for the full result.
        return state.settings.previewDownloads === false || !(item.localFile || (item.ready && !/@\d/.test(item.downloaded)));
    }
    // Play on hover off, or this site's previews off: only opening or playing an item loads its preview.
    const aheadOff = item => state.settings.hoverPreviews === false || previewsOff(item);
    async function fetchAhead(item) {
        if (item.localFile || item.ready || aheadOff(item)) return; // on disk already, or previews off
        if (item.lazy && !(await lookUpFiles(item, { quiet: true }))) return;
        if (tooLongAhead(item)) return; // its length may only be known now
        if (item.kind === 'audio') {
            if (item.ytdlp && !item.preview && !(await stream(item))) return;
            if (state.settings.levelPreviews === false && item.peaks) return;
            const w = await backgroundWave(item, 'preview', true);
            if (w && w.peaks) setPeaks(item, w.peaks, true);
            // The measurement may be remembered from an earlier day: make sure the file is here too.
            if (await api.previewFile(item.key).catch(() => null)) { cachedAhead.add(item.key); capSize(cachedAhead); }
        } else if (!item.ytdlp && item.preview) {
            const f = await api.previewFile(item.key).catch(() => null);
            if (f) item.previewFile = f;
        }
    }

    // Levels already measured this session (key|which -> result), so the next play is levelled from the start.
    const levelsKnown = new Map();
    // playback.js frees a preview's blob URL when it evicts it: forget the level that held that URL.
    if (window.PreviewLevel) window.PreviewLevel.onEvict = id => levelsKnown.delete(id.split('|').slice(0, 2).join('|'));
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
            if (hover.audio === el || player.media() === el) glideTo(el, w && w.gainDb != null ? w.gainDb : 0);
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
            if (!w || (normalize && w.gainDb == null) || player.media() !== v || !v.isConnected) return;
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
        if (normalize) { levelsKnown.set(id, out); capSize(levelsKnown); }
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
            const p = call(item.key).catch(() => null).then(w => {
                if (forLevel && !local && w && w.gainDb != null) { measured.add(item.key); capSize(measured); }
                if (w) answerBytes.set(p, (w.peaks?.length || 0) * 8 + 100);
                else if (bgWaves.get(id) === p) bgWaves.delete(id); // no answer: ask again next time
                return w;
            });
            bgWaves.set(id, p);
            capSize(bgWaves);
        }
        return bgWaves.get(id);
    }

    // Which audio the panel can read for this item: the file on disk, the site's preview, or none
    // (YouTube before downloading).
    function whichFor(item) {
        if (item.localFile || (item.ready && !/@\d/.test(item.downloaded))) return 'local';
        return item.preview ? 'preview' : null;
    }

    // ---------- shapes ----------
    function learnShape(item, w, hgt) {
        if (!w || !hgt || (item.width === w && item.height === hgt)) return;
        item.width = w; item.height = hgt;
        const card = document.querySelector(`.card[data-key="${CSS.escape(item.key)}"]`);
        if (card) {
            card.classList.toggle('tall', hgt > w * 1.05);
            card.style.setProperty('--ratio', (w / hgt).toFixed(4));
            card.dataset.ratioKnown = '1';
            queueMasonry();
            const b = card.querySelector('.shape-txt');
            if (b) b.textContent = cardShape(w, hgt) ? ` · ${cardShape(w, hgt)}` : '';
        }
        if (currentPlayerItem() === item) paintPlayer();
    }

    // ---------- waveforms ----------
    // Drawn by the panel for every sound, from the same audio the levelling uses. Kept per
    // item so each sound is measured once; remembered between sessions in localStorage.
    const WAVES_KEY = 'sb-waves-2'; // -2: all drawn from the audio now (older ones partly from site pictures)
    try { localStorage.removeItem('sb-waves'); } catch { /* blocked: nothing to clean */ }
    const waves = (() => { try { return new Map(Object.entries(JSON.parse(localStorage.getItem(WAVES_KEY) || '{}'))); } catch { return new Map(); } })();
    let wavesSave = 0;

    // A still waveform for a dialog: drawn once it is on screen, measured in the background if still unknown.
    function stillWave(item) {
        const canvas = h('canvas', { class: 'wave' }), peaks = waves.get(item.key) || item.peaks;
        requestAnimationFrame(() => drawWave(canvas, peaks));
        if (!peaks) backgroundWave(item, whichFor(item) || 'preview').then(w => { if (w?.peaks) { setPeaks(item, w.peaks); drawWave(canvas, w.peaks); } }).catch(() => {});
        return canvas;
    }

    // onlyNew: peaks that come with the levelling (hover, player) only fill in a missing waveform;
    // they'd look a bit different from the site's picture, so a drawn waveform isn't redrawn.
    function setPeaks(item, peaks, onlyNew = false, entering = null) {
        if (!peaks || (onlyNew && waves.has(item.key))) return;
        waves.set(item.key, peaks);
        // A late measurement must not reallocate a bitmap released by waveObserver.
        const canvas = entering || document.querySelector(`.card[data-key="${CSS.escape(item.key)}"], .titem[data-key="${CSS.escape(item.key)}"]`)?.querySelector('canvas.wave');
        if (entering || canvas?.width) drawWave(canvas, peaks);
        if (currentPlayerItem() === item) drawWave($('#pStage canvas.wave'), peaks);
        clearTimeout(wavesSave);
        const write = () => {
            try {
                capSize(waves, 1500, 4 * 1024 * 1024);
                localStorage.setItem(WAVES_KEY, JSON.stringify(Object.fromEntries(waves)));
            } catch { /* storage full or blocked: waveforms are just redrawn next time */ }
        };
        // Up to 1500 waveforms are rewritten each time: wait for a lull, then do it when idle.
        wavesSave = setTimeout(() => (window.requestIdleCallback ? requestIdleCallback(write, { timeout: 5000 }) : write()), 5000);
    }

    // `read` is the size and colour the caller already read, so a batch of cards never reads layout after a canvas write.
    function drawWave(canvas, peaks, read = {}) {
        if (!canvas) return;
        const w = read.w || canvas.clientWidth || 300;
        const hgt = read.h || canvas.clientHeight || 60;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(hgt * dpr);
        const g = canvas.getContext('2d');
        g.scale(dpr, dpr);
        g.clearRect(0, 0, w, hgt);
        const color = read.color || getComputedStyle(canvas).color || '#9a9aa2';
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

    // Your own files: thumbnails made in the background, a few at a time, for cards on screen or about to be.
    // Cards scrolled out of range leave the queue, so the ones you're looking at never wait behind them.
    let thumbQueue = [];
    let thumbBusy = 0;
    const thumbObserver = new IntersectionObserver(entries => {
        const queued = new Set(thumbQueue), gone = new Set();
        for (const en of entries) {
            if (!en.isIntersecting) { gone.add(en.target); queued.delete(en.target); continue; }
            gone.delete(en.target);
            if (!queued.has(en.target)) { queued.add(en.target); thumbQueue.push(en.target); }
        }
        if (gone.size) thumbQueue = thumbQueue.filter(c => !gone.has(c));
        // Nearest the top of the screen first (each distance read once, not inside the comparison).
        const away = new Map(thumbQueue.map(c => [c, Math.abs(c.getBoundingClientRect().top)]));
        thumbQueue.sort((a, b) => away.get(a) - away.get(b));
        pumpThumbs();
    }, { rootMargin: '200% 0px', scrollMargin: '200% 0px' });
    function pumpThumbs() {
        while (thumbBusy < 4 && thumbQueue.length) {
            const card = thumbQueue.shift();
            thumbObserver.unobserve(card);
            const img = card.isConnected && card.querySelector('img.pending');
            if (!img) continue;
            thumbBusy++;
            api.localThumb(card.dataset.key).catch(() => null).then(p => {
                if (!p) {
                    // No URL means there will be no native error to end the card's shimmer.
                    img.remove();
                    img.dispatchEvent(new Event('error'));
                    return;
                }
                const it = itemByKey(card.dataset.key);
                if (it) it.localThumb = p;
                img.onload = () => {
                    img.classList.remove('pending');
                    img.closest('.media')?.querySelector('.group-artwork')?.remove();
                    const item = itemByKey(card.dataset.key);
                    // A video's thumbnail has its shape.
                    if (item && item.kind === 'video') learnShape(item, img.naturalWidth, img.naturalHeight);
                };
                img.src = fileUrl(p);
            }).catch(() => {}).finally(() => { thumbBusy--; pumpThumbs(); });
        }
    }

    // Cards on screen get their waveform, made in the background a few at a time. Cards scrolled
    // past before their turn leave the queue, so the ones you're looking at come first.
    let waveQueue = [];
    let waveBusy = 0;
    // A new search drops the old cards: stop watching them so they can be freed.
    function releaseCardObservers() {
        thumbObserver.disconnect(); waveObserver.disconnect(); dirtyWaves.disconnect(); waveQueue = []; thumbQueue = [];
        picsAhead.disconnect();
        for (const c of $('#grid').querySelectorAll('.card.autoplay')) gifStop(c); // the grid is about to be replaced: free its videos
        if (typeof trayTiles !== 'undefined') for (const tile of trayTiles.values()) watchTile(tile); // the tray's tiles stay
    }
    const waveObserver = new IntersectionObserver(entries => {
        const queued = new Set(waveQueue), gone = new Set();
        for (const en of entries) {
            const item = itemByKey(en.target.dataset.key);
            if (!item) { waveObserver.unobserve(en.target); continue; }
            const canvas = en.target.querySelector('canvas.wave');
            // Keep the peaks, but release the bitmap once the card leaves the preload area.
            if (!en.isIntersecting) {
                if (canvas && canvas.width) canvas.width = 0;
                gone.add(item); queued.delete(item); continue;
            }
            gone.delete(item);
            aheadFirst(item);
            if (waves.has(item.key)) { drawWave(canvas, waves.get(item.key)); continue; }
            if (item.peaks) { setPeaks(item, item.peaks, false, canvas); continue; }
            drawWave(canvas, null);
            if (!queued.has(item)) { queued.add(item); waveQueue.push(item); }
        }
        if (gone.size) waveQueue = waveQueue.filter(i => !gone.has(i));
        pumpWaves();
    }, { rootMargin: '100% 0px', scrollMargin: '100% 0px' });

    async function pumpWaves() {
        while (waveBusy < 6 && waveQueue.length) {
            const item = waveQueue.shift();
            if (waves.has(item.key)) continue;
            waveBusy++;
            (async () => {
                try {
                    if (item.lazy && !item.localFile) await lookUpFiles(item, { quiet: true });
                    // YouTube waveforms come from playback. Tiles can enter this queue independently of cards.
                    if (item.source === 'youtube' && !item.localFile && !item.ready) return;
                    if (item.ytdlp && !item.preview && !item.localFile && !item.ready) { if (!aheadOff(item)) await stream(item); return; }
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
            if (card && item.duration && !dur) card.querySelector('.media')?.append(h('span', { class: 'badge dur', text: fmtDuration(item.duration, item.kind) }));
            return true;
        } catch (e) {
            if (!quiet) toast(e.message, 'err');
            return false;
        }
    }

    function stopHover(card) {
        if (card && hover.card !== card) return;
        clearTimeout(hover.timer);
        clearPendingLine();
        hover.timer = null;
        cancelAnimationFrame(hover.raf);
        if (hover.video) { unloadMedia(hover.video); hover.video.remove(); }
        if (hover.audio) unloadMedia(hover.audio);
        if (hover.img && hover.img.dataset.still) hover.img.src = hover.img.dataset.still;
        if (hover.card) hover.card.classList.remove('playing', 'buffering', 'loading');
        hover.card = hover.video = hover.audio = hover.img = null;
    }

    // ---------- actions ----------
    function destinationChanged(a, b) {
        return a.projectId !== b.projectId || a.timelineId !== b.timelineId;
    }

    async function addClip(item, opts, batch) {
        const r = await api.addToTimeline(item.key, batch ? { ...opts, destination: batch.destination } : opts);
        item.downloaded = r.quality;
        item.ready = true;
        if (r.cancelled) {
            toast('Add cancelled. Downloaded files kept.');
            pollResolve();
            return null;
        }
        if (batch && r.destination) {
            if (destinationChanged(batch.destination, r.destination)) batch.keep = null;
            batch.destination = r.destination;
        }
        if (batch && r.poolOnly) batch.destination = { ...r.destination, poolOnly: true };
        if (batch && opts?.sequence && !r.poolOnly) batch.keep = keepTracks(batch.keep, r);
        item.inProject = true;
        if (r.destination && destinationChanged(state.resolve, r.destination)) pollResolve();
        return r;
    }

    async function doAction(act, key, opts) {
        const item = itemByKey(key);
        if (!item || editMode && (act === 'add' || act === 'import')) return;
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
                toast((r.reused ? `Already in your library (${qualityText(r.quality)}), nothing downloaded.` : `Downloaded ${qualityText(r.quality)}.`) + silentNote(r), 'ok');
            } else if (act === 'add') {
                // A slow Add must not dismiss a different or reopened preview.
                const session = currentPlayerItem()?.key === key ? ui.playerSession : null;
                const r = await addClip(item, opts);
                if (!r) return;
                if (session && session === ui.playerSession) closePlayer();
                const from = r.reused ? 'from your library' : 'downloaded';
                const target = r.destination ? ` in “${r.destination.project}” · “${r.timeline}”` : '';
                if (r.poolOnly) toast('Added to the Media Pool only.' + markNote(r), r.markFailed ? 'err' : 'ok');
                else if (r.fusion) toast(`Added to the Fusion node tree as ${r.fusion}${target} (${from}).`, 'ok');
                else {
                    const where = `${r.trackType === 'audio' ? 'A' : 'V'}${r.track}${r.audioTrack ? ` + A${r.audioTrack}` : ''}`;
                    toast(`Added to ${where}${target} at the playhead (${from}${r.imported ? '' : ', reused the clip already in this project'})${r.normalized ? ', normalized by Resolve' : ''}.` + silentNote(r), 'ok');
                }
            } else if (act === 'import') {
                const r = await api.importToPool(key, opts);
                if (r.cancelled) { toast('Import cancelled. Saved Marks kept.'); return; }
                item.downloaded = r.quality; item.ready = true; item.inProject = true;
                toast((r.imported ? 'Imported into the Media Pool (Stock Library bin).' : 'Already in this project\'s Media Pool.') + silentNote(r) + markNote(r), r.markFailed ? 'err' : 'ok');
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
    const silentNote = r => (r.silent ? ' This video has no sound: the site offers it without audio.' : '') + (r.convertNote ? ` ${r.convertNote}` : '') + (r.loginNote ? ` ${r.loginNote}` : '');

    // ---------- basket (picked cards) ----------
    // Picking: core/selection.js. The bar at the bottom works on everything picked, also clips
    // picked in earlier searches; downloads run a few at a time, placing goes one by one in order.
    const BASKET_PARALLEL = 3;
    const NO_PART = 'only an In point is marked: mark an Out too, or clear the marks';
    const markNote = r => (r.markFailed ? ' Resolve didn’t apply the requested In / Out Marks.' : '');
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    function setBasket(sel) {
        const before = new Set(basket.sel.keys);
        basket.sel = sel;
        const now = new Set(sel.keys);
        for (const k of [...basket.items.keys()]) if (!now.has(k)) basket.items.delete(k);
        for (const k of sel.keys) if (!basket.items.has(k)) { const it = itemByKey(k); if (it) basket.items.set(k, it); }
        let ripple = 0; // a range ripples: 15ms per card, 150ms at most (see .card --dl)
        const changed = [...new Set([...before, ...now])].filter(k => before.has(k) !== now.has(k));
        const cards = new Map();
        if (changed.length) for (const c of document.querySelectorAll('.card[data-key], .fr.file[data-key]')) cards.set(c.dataset.key, c);
        for (const k of changed) {
            const card = cards.get(k);
            if (!card) continue;
            card.style.setProperty('--dl', `${Math.min(ripple++ * 15, 150)}ms`);
            markPicked(card, now.has(k));
        }
        paintBasket();
        if (editMode) paintEditBar();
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
        bar.hidden = editMode || (!n && !basket.run);
        document.body.classList.toggle('has-basket', !bar.hidden);
        if (bar.hidden) { $('#basketList').hidden = true; return; }
        const run = basket.run;
        const connected = state.resolve.connected;
        const fetchable = items.filter(i => !ownFile(i) && !i.downloaded).length; // already on this PC: nothing to download
        const btn = (label, ico, attrs) => h('button', { type: 'button', class: 'btn', ...attrs }, ico ? icon(ico) : null, label);
        $('#basketBar').replaceChildren(
            h('button', { type: 'button', class: 'basket-count', 'aria-expanded': String(!$('#basketList').hidden), title: 'See what\'s picked', onclick: toggleBasketList },
                h('span', { class: 'n', text: `${n} picked` })),
            ...(run ? [
                h('span', { class: 'basket-progress', text: `${run.label} ${run.done} / ${run.total}…` }),
                btn(run.stop ? 'Stopping…' : 'Stop', 'close', { disabled: run.stop, onclick: stopBasket }),
            ] : [
                h('span', { class: 'vsep' }),
                btn('Add to timeline', null, { class: 'btn primary sm', disabled: !connected, title: connected ? `Place ${n} at the playhead` : 'Open this panel from Resolve to add to the timeline', onclick: e => askAddBasket(e.currentTarget.getBoundingClientRect()), oncontextmenu: addBasketMenu }),
                btn('Media Pool only', null, { class: 'btn sm', disabled: !connected, title: connected ? 'Into the Media Pool, not on the timeline' : 'Open this panel from Resolve to import', onclick: () => runBasket('import') }),
                ...(fetchable ? [btn('Download', null, { class: 'btn sm', title: fetchable < n ? 'Files already on this PC are skipped' : 'Download to your library', onclick: () => runBasket('download') })] : []),
                ...(taggable() && items.some(inLibrary) ? [
                    h('span', { class: 'vsep' }),
                    btn('Remove', null, { class: 'btn sm', title: 'Take out of the Library. The files stay on disk.', onclick: () => askLibraryRemove(false) }),
                    btn('', 'trash', { class: 'btn sm icon danger-q', title: 'Delete: move the files to the Recycle Bin', 'aria-label': 'Delete to the Recycle Bin', onclick: () => askLibraryRemove(true) }),
                ] : []),
                btn('Clear', null, { class: 'btn ghost sm', title: 'Empty the basket (Esc)', onclick: clearBasket }),
            ]));
        if (!$('#basketList').hidden) paintBasketList();
    }

    // Library pick bar: Remove forgets the picked Items (files stay); Delete moves their files to the Recycle Bin.
    const inLibrary = item => !!item.downloaded || ownFile(item);
    function askLibraryRemove(trash) {
        const keys = basketItems().filter(inLibrary).map(i => i.key), n = keys.length;
        const what = plural(n, 'item');
        const f = editDialogs.frame({
            title: trash ? `Delete ${what}?` : `Remove ${what} from the Library?`, okLabel: trash ? 'Move to Recycle Bin' : 'Remove', light: true,
            body: h('div', { class: 'dlg-b', text: trash
                ? `Moves the files of ${what} to the Recycle Bin and takes them out of the Library. Your own files are deleted from their folder too. Restore from the Recycle Bin to undo.`
                : `Takes ${what} out of the Library. The files stay on disk.` }),
            onOk: async () => {
                const r = await api.libraryRemove({ keys, trash });
                setBasket(Sel.empty());
                $('#basketList').hidden = true;
                runSearch(true);
                const retained = r.retainedFiles?.length || 0;
                const done = `${trash && !retained ? 'Moved' : 'Removed'} ${plural(r.removed, 'item')}${trash && !retained ? ' to the Recycle Bin' : ' from the Library'}.`;
                const failed = r.failed.length ? ` ${plural(r.failed.length, 'item')} could not be ${trash ? 'deleted' : 'removed'}: ${r.failed[0].error}` : '';
                const leftover = retained ? ` ${plural(retained, 'file')} could not be moved to the Recycle Bin: ${r.retainedFiles[0].error}` : '';
                toast(done + failed + leftover, failed || leftover ? 'err' : 'ok');
            },
        });
        f.show(f.dlg.querySelector('.dlg-f button[type="button"]'));
    }

    // Right-click the picks bar to star the picks into a collection (the bar itself keeps to the board's five controls).
    $('#basketBar').addEventListener('contextmenu', e => { e.preventDefault(); if (basketItems().length && !basket.run) openBasketCollectMenu(e); });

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

    // "Add N to timeline": left-click asks how to place several (one after another, or stacked on their own tracks);
    // right-click first picks which tracks, video only or audio only. rect: the button's, for where the menu opens (above it).
    function askAddBasket(rect, mode) {
        const n = basketItems().length;
        if (n === 1) return runBasket('add', 'single', mode);
        showMenu({ clientX: rect.left, clientY: rect.top - 6, above: true }, h('div', { class: 'mh', text: `Add ${n} to timeline` }),
            mi('One after another', () => runBasket('add', 'sequence', mode)), mi('Stacked, each on its own track', () => runBasket('add', 'stack', mode)));
    }
    function addBasketMenu(e) {
        e.preventDefault(); e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        if (e.currentTarget.disabled) return;
        showMenu({ clientX: rect.left, clientY: rect.top - 6, above: true }, h('div', { class: 'mh', text: `Add ${basketItems().length} to timeline` }),
            mi('Video only', () => askAddBasket(rect, 'video')), mi('Audio only', () => askAddBasket(rect, 'audio')));
    }

    function stopBasket() {
        if (!basket.run) return;
        basket.run.stop = true;
        for (const item of basketItems()) if (state.busy.has(item.key)) api.cancelDownload(item.key).catch(() => {});
        paintBasket();
    }

    // act: download | add | import; how (add): sequence | stack | single; mode (add): video | audio, for the clips that have sound.
    async function runBasket(act, how, mode) {
        if (basket.run) return;
        const items = basketItems();
        const label = { download: 'Downloading', add: 'Adding', import: 'Importing' }[act];
        const toFetch = items.filter(i => !ownFile(i));
        const run = basket.run = { label: 'Downloading', done: 0, total: act === 'download' ? toFetch.length : items.length, stop: false };
        const failed = [];
        let cancelled = 0;
        const fail = (item, err) => { if (isCancel(err)) cancelled += 1; else failed.push(`${item.title} (${err.message})`); };
        paintBasket();
        const batch = { keep: null };
        if (act !== 'download') {
            try { batch.destination = await api.resolveStatus(); }
            catch (err) { basket.run = null; paintBasket(); errorToast(err); return; }
        }

        // 1. Get the files, a few at a time (each card shows its own progress). Your own files are already here.
        const got = new Set(items.filter(ownFile).map(i => i.key));
        let fresh = 0;
        let reused = 0;
        await Sel.pool(toFetch, BASKET_PARALLEL, async item => {
            if (run.stop) return;
            // "Download only the part": step 2 fetches just that part, so no whole file first.
            if (act !== 'download' && state.settings.partOnlyDownload && item.ytdlp && withPart(item, {}, true)?.part) { got.add(item.key); return; }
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
                const base = mode && hasSound(item) ? { ...(opts || {}), mode } : opts;
                // Marks that make no part: left out and named, never placed whole instead.
                if (withPart(item, base) === null) { failed.push(`${item.title} (${NO_PART})`); run.done += 1; continue; }
                state.busy.set(item.key, null); repaint(item.key);
                try {
                    const o = withPart(item, batch.keep ? { ...base, keep: batch.keep } : base);
                    const r = act === 'add' ? await addClip(item, o, batch) : await api.importToPool(item.key, { ...o, destination: batch.destination });
                    if (!r || r.cancelled) { run.stop = true; break; }
                    if (act === 'import') {
                        batch.destination = r.destination || batch.destination;
                        item.downloaded = r.quality; item.ready = true; item.inProject = true;
                    }
                    placed += 1;
                    if (r.markFailed) failed.push(`${item.title} (imported without its In / Out marks)`);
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
        else if (act === 'import' || batch.destination?.poolOnly) msg = `Imported ${plural(placed, 'clip')} into the Media Pool`;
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
                state.collections = await api.collect(id, keys, true);
                const c = state.collections.find(x => x.id === id);
                toast(`Starred ${plural(keys.length, 'clip')} into “${c.name}”.`, 'ok');
                afterCollect(keys, id, true);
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
        showMenu({ clientX: r.left, clientY: r.top - 44 - 30 * (ticks.length + 1) }, h('div', { class: 'mh', text: `Star ${plural(keys.length, 'clip')} into` }), ...ticks, add);
    }

    // Esc empties the basket, unless it first closes something else (a menu, the player, a dialog).
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || editMode || !basket.sel.keys.length || basket.run || quick) return; // quick preview closes first; Edit library clears its own selection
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
        if (editMode) clearEditSelection();
        if (!item || !item.playlist) return Promise.resolve();
        return openListView(item, () => api.openPlaylist(key, { category: item.category }));
    }

    // Shows `item`'s list in place of the results: a playlist (load = its videos) or a random pick (see the action palette).
    async function openListView(item, load) {
        const key = item.key;
        if (!$('#player').hidden) closePlayer();
        closeAlbumPanel();
        const req = ++state.reqId;
        stopHover();
        if (listView && listView.item.key !== key) { listStack.push(listView); listView = null; }
        if (!listView) {
            listView = { saved: {
                items: state.items, keys: state.keys, hasMore: state.hasMore, page: StockLoadMore.resumePage(state), exhausted: state.exhausted, mixCarry: state.mixCarry,
                dupeCount: state.dupeCount, hiddenCount: state.hiddenCount, hiddenItems: state.hiddenItems, hiddenShown: state.hiddenShown, scroll: $('#scroller').scrollTop,
                nodes: [...$('#grid').children], info: [...$('#resultInfo').childNodes], empty: !$('#empty').hidden,
                audio: $('#grid').classList.contains('audio'),
            } };
        }
        Object.assign(listView, { item, title: item.title, count: item.playlist.count || 0, loading: true });
        state.items = []; state.keys = new Set(); state.hasMore = false; state.loading = true;
        resetHidden();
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
            const { nodes, tracks, soundGrid } = listNodes(item, r, {});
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
            if (req === state.reqId && listView) { state.loading = false; listView.loading = false; paintListBar(); paintEditBar(); }
        }
    }

    // The rows of an opened group (section headings, disc dividers, track rows). Current / Group rail use it through openListView.
    function listNodes(item, r, { tiles = false }) {
        // A franchise lists its seasons under its dividers.
        const nodes = [];
        let section = null;
        const tracks = !tiles && !item.random && item.kind === 'audio' && listUnit(item) === 'track' && state.settings.albumTracks !== 'grid' && !(editMode && r.items.some(i => i.playlist)); // edit mode: a franchise shows its albums as tiles
        const soundGrid = item.random || tiles ? !!r.items.length && r.items.every(i => i.kind === 'audio') : tracks;
        const secCount = name => r.items.filter(i => i.section === name).length;
        const inFranchise = item.playlist.folder === 'franchise';
        const sectionHead = (sec, name) => h('h3', { class: 'grid-head section-head', 'data-section': sec?.id || '' }, h('span', { text: `${name} · ${secCount(name)}` }));
        const rows = r.items.map(it => ({ it }));
        rows.forEach(({ it }) => {
            const n = r.items.indexOf(it);
            if (inFranchise) it.franchiseName = item.title;
            const label = it.section || '';
            if (label && label !== section && (inFranchise || item.playlist.folder === 'series')) nodes.push(sectionHead(r.sections?.find(s => s.id === it.sectionId), label));
            section = label;
            if (it.divider) nodes.push(h('div', { class: 'grid-divider', role: 'separator', 'aria-label': it.divider, text: it.divider }));
            const card = cardFor(it, tracks ? { row: n + 1 } : {});
            nodes.push(card);
        });
        return { nodes, tracks, soundGrid };
    }

    // ---------- Library view: groups expand inline ----------
    // Presentation only. Edit mode and random picks keep the plain list (see core/libraryview.js).
    const LV = StockLibraryView;
    const inlineOpen = new Set();   // groups expanded inline this session (cleared by a new search)
    const inlineCache = new Map();  // group key -> its openPlaylist result, until the next search
    const franchiseOpen = new Set(); // franchises the user opened; every franchise starts collapsed
    let inlineApplied = false;      // whether the root results currently carry inline expansions
    const viewRoot = () => listStack[0] || listView;
    const shownView = () => {
        const eff = LV.effective({ site: state.site, random: !!viewRoot()?.item?.random });
        return eff === 'inline' && listView ? 'current' : eff;
    };
    const inlineActive = () => shownView() === 'inline';
    const blockOf = key => $('#grid').querySelector(`.inline-group[data-of="${CSS.escape(key)}"]`);

    // ---------- Library › Image galleries (chunk 259) ----------
    // A gallery is a tile in the justified rows; clicking it opens it in place: a heading tile, its images and Divider chips, on one tint.
    // Order and chips come from core/gallerybrowse.js. Members are inserted into state.items (tagged inlineOf) so hover, picking and the player work unchanged.
    const galOpen = new Set();       // galleries open in place (cleared by a new search)
    const galleryChip = new Map();   // gallery key -> the Divider id its chip filters to (absent: All)
    const galFailed = new Set();     // galleries whose preview could not be fetched
    let galApplied = false, glideTimer = 0, galPeeking = false;
    const GAL = StockGalleries;
    const imageWord = n => `${n} image${n === 1 ? '' : 's'}`;
    function resetGalleries() { galOpen.clear(); galleryChip.clear(); galFailed.clear(); }
    // Rows glide to their new places for half a second after a toggle, a chip or a size change (never while resizing the window).
    // ms must outlast the longest move plus its stagger delay: dropping .glide mid-move makes tiles jump to the end.
    let glideUntil = 0;
    function glide(ms = 500) {
        const grid = $('#grid');
        grid.classList.add('glide');
        const until = performance.now() + ms;
        if (until <= glideUntil) return;
        glideUntil = until;
        clearTimeout(glideTimer);
        glideTimer = setTimeout(() => { glideUntil = 0; grid.classList.remove('glide'); }, ms);
    }
    const GLIDE_STAGGER = 900; // 260 ms last delay + 420 ms move + margin
    const thumbOf = i => (i.localThumb ? fileUrl(i.localThumb) : i.thumb);
    const placedAt = card => { const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(card.style.transform); return m ? { x: +m[1], y: +m[2], w: parseFloat(card.style.width), h: parseFloat(card.style.height) } : null; };
    const galCard = key => $('#grid').querySelector(`:scope > .card[data-key="${CSS.escape(key)}"]`);

    // What a gallery tile carries besides its cover: the stacked edges, name, count, a few previews, the open arrow, and the heading it turns into.
    function galleryDress(card, item) {
        card.classList.add('gal');
        card.dataset.role = 'closed';
        card.dataset.natRatio = card.style.getPropertyValue('--ratio');
        card.style.setProperty('--ratio', GAL.closedRatio(item.width > 0 && item.height > 0 ? item.width / item.height : 0).toFixed(4));
        if (item.group?.color) card.style.setProperty('--fc', tagColour(item.group.color));
        const title = cardTitle(item);
        card.append(
            h('div', { class: 'gal-peek' },
                h('div', { class: 'gal-ov' },
                    h('div', { class: 'gal-txt' },
                        h('div', { class: 'gal-nm' }, item.group?.color ? h('span', { class: 'gal-dot' }) : null, h('span', { text: title })),
                        h('div', { class: 'gal-ct', text: imageWord(item.playlist.count || 0) }),
                        h('div', { class: 'gal-minis' })),
                    h('button', { class: 'gal-open', type: 'button', 'data-act': 'gal', 'aria-expanded': 'false', title: `Open ${title} here (Shift+Enter: the full list)`, 'aria-label': `Open ${title}` }, icon('chev')))),
            h('div', { class: 'gal-headbox' }));
        const r = inlineCache.get(item.key);
        if (r) fillMinis(card, r.items);
    }
    function fillMinis(card, items) {
        const box = card.querySelector('.gal-minis');
        if (!box || box.dataset.done) return;
        const shown = items.filter(thumbOf).slice(0, 3);
        if (!shown.length) return;
        box.dataset.done = '1';
        box.replaceChildren(...shown.map(i => h('span', {}, h('img', { src: thumbOf(i), alt: '', draggable: 'false', class: 'ok' }))),
            ...(items.length > shown.length ? [h('b', { text: `+${items.length - shown.length}` })] : [])); // replaceChildren(null) writes the text "null"
    }

    // The heading tile of an open gallery: name, how much is showing, and a chip per Divider.
    function paintHead(card, item, members, sections) {
        const box = card.querySelector('.gal-headbox');
        if (!box) return [];
        const chips = GAL.chips(members, sections);
        const want = galleryChip.get(item.key) || null;
        const total = members.length || item.playlist.count || 0;
        const shown = want ? members.filter(m => m.sectionId === want).length : total;
        const meta = want ? `${shown} of ${imageWord(total)}` : chips.length ? `${imageWord(total)} · ${plural(chips.length - 1, 'divider')}` : imageWord(total);
        const sig = [item.key, meta, want, chips.map(c => `${c.id}:${c.label}`).join(',')].join('|');
        if (box.dataset.sig !== sig) {
            box.dataset.sig = sig;
            const title = cardTitle(item);
            box.replaceChildren(
                h('div', { class: 'gal-hrow' }, item.group?.color ? h('span', { class: 'gal-dot' }) : null, h('span', { class: 'gal-nm', text: title, title }), h('span', { class: 'gal-chev', 'aria-hidden': 'true' }, icon('chev'))),
                h('div', { class: 'gal-meta', text: meta }),
                ...(chips.length ? [h('div', { class: 'gal-chips', role: 'group', 'aria-label': `Filter ${title} by Divider` },
                    ...chips.map(c => h('button', { class: 'chip', type: 'button', 'data-chip': c.id || '', 'aria-pressed': String((c.id || null) === want) }, c.label)))] : []));
        }
        return chips;
    }

    function pickChip(key, id) {
        if (!id || galleryChip.get(key) === id) galleryChip.delete(key); else galleryChip.set(key, id);
        glide(GLIDE_STAGGER);
        paintGalleries({ motion: { key, open: true } }); // images the chip brings back grow out of the heading
        galCard(key)?.querySelector(`.chip[data-chip="${CSS.escape(id || '')}"]`)?.focus({ preventScroll: true });
    }

    const galPending = new Map(); // key -> in-flight load, so a click during a preview fetch reuses it
    async function galleryLoad(key) {
        const r = inlineCache.get(key);
        if (r) return r;
        if (!galPending.has(key)) galPending.set(key, api.openPlaylist(key, { category: itemByKey(key)?.category }).then(x => { inlineCache.set(key, x); return x; }).finally(() => galPending.delete(key)));
        return galPending.get(key);
    }
    async function toggleGallery(key) {
        const item = itemByKey(key);
        if (!item?.playlist) return;
        const grid = $('#grid');
        glide(GLIDE_STAGGER);
        if (galOpen.has(key)) {
            const hadFocus = grid.contains(document.activeElement) && document.activeElement !== galCard(key);
            galOpen.delete(key); galleryChip.delete(key);
            state.items = LV.removeMembers(state.items, key);
            paintGalleries({ motion: { key, open: false } });
            const head = galCard(key);
            if (hadFocus) head?.focus({ preventScroll: true });
            const sc = $('#scroller'), y = head && placedAt(head)?.y;
            if (y != null && grid.offsetTop + y < sc.scrollTop) sc.scrollTo({ top: Math.max(0, grid.offsetTop + y - 8), behavior: reduceMotion.matches ? 'auto' : 'smooth' });
            return;
        }
        const from = placedAt(galCard(key)); // the images and tint grow out of the cover where it was, not the heading it becomes
        galOpen.add(key);
        paintGalleries({ motion: { key, open: true, from } }); // the heading shows at once
        const req = state.reqId;
        try {
            const r = await galleryLoad(key);
            if (req !== state.reqId || !galOpen.has(key) || !galleriesOn()) return;
            state.items = LV.insertMembers(state.items, key, browseVisible(r.items));
            fetchAllAhead(state.items.filter(i => i.inlineOf === key));
            glide(GLIDE_STAGGER); // the fetch may have outlasted the first glide
            paintGalleries({ motion: { key, open: true, from } });
            revealGallery(key);
        } catch (e) {
            if (req !== state.reqId) return;
            galOpen.delete(key);
            paintGalleries();
            toast(`Couldn't open ${cardTitle(item)}: ${e.message}`, 'err');
        }
    }
    // Scrolls so an opened gallery is on screen (only when it would run off the bottom).
    function revealGallery(key) {
        const sc = $('#scroller'), top0 = $('#grid').offsetTop;
        const head = galCard(key), hp = head && placedAt(head);
        if (!hp) return;
        let last = hp.y + hp.h;
        for (const c of $('#grid').querySelectorAll(`:scope > .card[data-of="${CSS.escape(key)}"]`)) { const p = c._final || placedAt(c); if (p) last = Math.max(last, p.y + p.h); }
        const top = sc.scrollTop, vh = sc.clientHeight, headY = top0 + hp.y, lastY = top0 + last;
        if (lastY > top + vh - 40 && headY > top + vh * .35) sc.scrollTo({ top: Math.max(0, Math.min(headY - 8, lastY - vh + 40)) + 6, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    }

    // Brings the grid's tiles in line with the flow: galleries (open ones followed by their images), then loose images.
    function paintGalleries(opts = {}) {
        const grid = $('#grid');
        const members = new Map();
        for (const i of state.items) if (i.inlineOf) (members.get(i.inlineOf) || members.set(i.inlineOf, []).get(i.inlineOf)).push(i);
        const flow = GAL.flow(state.items, { open: galOpen, chip: galleryChip, members });
        const have = new Map();
        for (const c of grid.children) if (c.classList.contains('card')) have.set(c.dataset.key, c);
        const keep = new Set(flow.map(e => e.key));
        const animate = !reduceMotion.matches && opts.motion;
        const entering = [];
        const wasHere = new Set(have.keys());
        let prev = grid.querySelector(':scope > .gal-tints');
        const nextCard = el => { let n = el ? el.nextElementSibling : grid.firstElementChild; while (n && (n.classList.contains('leaving') || !n.classList.contains('card'))) n = n.nextElementSibling; return n; };
        for (const e of flow) {
            const item = itemByKey(e.key);
            if (!item) continue;
            let card = have.get(e.key);
            if (card?.classList.contains('leaving')) { card.classList.remove('leaving'); clearTimeout(card._gone); }
            if (!card) { card = cardFor(item); have.set(e.key, card); }
            card.dataset.role = e.role;
            if (e.of) card.dataset.of = e.of; else delete card.dataset.of;
            if (card.parentNode !== grid || nextCard(prev) !== card) { if (prev) prev.after(card); else grid.prepend(card); }
            prev = card;
            if (e.role === 'member' && !wasHere.has(e.key)) entering.push(card);
            if (card.classList.contains('gal')) {
                const open = e.role === 'head';
                card.classList.toggle('on', open);
                card.querySelector('.gal-open')?.setAttribute('aria-expanded', String(open));
                if (open) {
                    const labels = paintHead(card, item, members.get(e.key) || [], inlineCache.get(e.key)?.sections);
                    card.style.setProperty('--ratio', GAL.headRatio(labels.slice(1).map(c => c.label), ROW_HEIGHT[currentStep()], grid.clientWidth || 600).toFixed(4));
                } else {
                    card.style.setProperty('--ratio', card.dataset.closedRatio || GAL.closedRatio(0).toFixed(4));
                    const r = inlineCache.get(e.key);
                    if (r) fillMinis(card, r.items);
                }
            }
        }
        // Tiles that left the flow shrink back into their heading, then go.
        const anchorKey = opts.motion?.key;
        for (const [key, card] of have) {
            if (keep.has(key) || card.classList.contains('leaving')) continue;
            if (!animate || !galCard(anchorKey) || card.dataset.of !== anchorKey) { card.remove(); continue; }
            card.classList.add('leaving');
            if (card.contains(document.activeElement)) card.blur();
            card._gone = setTimeout(() => card.remove(), 440);
        }
        for (const img of grid.querySelectorAll('.card img.thumb:not(.ok)')) if (img.complete && img.naturalWidth) img.classList.add('ok');
        galMotion = animate ? opts.motion : null; // paintTints grows and shrinks the tint with the same anchor
        layoutMasonry();
        galMotion = null;
        const head = anchorKey && galCard(anchorKey), hp = head && placedAt(head);
        if (animate && hp) {
            for (const c of grid.querySelectorAll(':scope > .card.leaving')) { c.style.transform = head.style.transform; c.style.width = head.style.width; c.style.height = head.style.height; }
            if (opts.motion.open) {
                const src = opts.motion.from || hp;
                entering.forEach((c, i) => {
                    c._final = placedAt(c);
                    const f = { t: c.style.transform, w: c.style.width, h: c.style.height };
                    c.classList.add('entering');
                    c.style.transform = `translate(${src.x}px, ${src.y}px)`; c.style.width = `${src.w}px`; c.style.height = `${src.h}px`;
                    c._enter = [f, i + 1]; // the heading is step 0 of the stagger
                });
                requestAnimationFrame(() => requestAnimationFrame(() => {
                    for (const c of entering) {
                        const [f, i] = c._enter;
                        c.style.transitionDelay = `${Math.min(i * 14, 260)}ms`; setTimeout(() => { c.style.transitionDelay = ''; }, GLIDE_STAGGER);
                        c.style.transform = f.t; c.style.width = f.w; c.style.height = f.h;
                        c.classList.remove('entering'); c._final = null;
                    }
                }));
            }
        }
        paintCrumb(); // the footer's "open" count
        peekAhead();
    }

    // Closed galleries show a few of their images: fetched one gallery at a time, nearest the top first, and kept for opening.
    async function peekAhead() {
        if (galPeeking) return;
        galPeeking = true;
        const req = state.reqId;
        try {
            for (;;) {
                const sc = $('#scroller'), edge = sc.getBoundingClientRect().bottom + sc.clientHeight;
                const card = [...$('#grid').querySelectorAll(':scope > .card.gal[data-role="closed"]')].find(c => !inlineCache.has(c.dataset.key) && !galFailed.has(c.dataset.key) && c.getBoundingClientRect().top < edge);
                if (!card || req !== state.reqId || !galleriesOn()) return;
                const key = card.dataset.key;
                try { const r = await galleryLoad(key); if (req === state.reqId && card.isConnected) fillMinis(card, r.items); } catch { galFailed.add(key); }
            }
        } finally { galPeeking = false; }
    }
    $('#scroller').addEventListener('scroll', () => { if (galApplied) { clearTimeout(galScrollT); galScrollT = setTimeout(peekAhead, 200); } }, { passive: true });
    let galScrollT = 0;

    // Escape on an open gallery's heading or one of its images closes it.
    $('#grid').addEventListener('keydown', e => {
        if (e.key !== 'Escape' || e.defaultPrevented || !galleriesOn() || basket.sel.keys.length) return;
        const of = e.target.closest?.('.card')?.dataset.of;
        if (!of || !galOpen.has(of)) return;
        e.preventDefault(); e.stopPropagation();
        toggleGallery(of);
    });

    // Back to the plain tiles (Edit library, list view): the open galleries' images go, the gallery tiles keep only their cover.
    function leaveGalleries() {
        galApplied = false;
        for (const key of galOpen) state.items = LV.removeMembers(state.items, key);
        galOpen.clear(); galleryChip.clear();
        const grid = $('#grid');
        for (const c of grid.querySelectorAll(':scope > .card')) {
            if (c.classList.contains('leaving') || c.dataset.role === 'member') { c.remove(); continue; }
            delete c.dataset.of; delete c.dataset.role; c.classList.remove('on');
            if (c.classList.contains('gal')) {
                const img = c.querySelector('img.thumb');
                const nat = c.dataset.natRatio || (img?.naturalWidth ? (img.naturalWidth / img.naturalHeight).toFixed(4) : '');
                if (nat) { c.style.setProperty('--ratio', nat); c.dataset.ratioKnown = '1'; } else { c.style.removeProperty('--ratio'); delete c.dataset.ratioKnown; }
            }
        }
        grid.classList.remove('glide');
    }


    function paintLibView(opts = {}) {
        const shown = shownView();
        document.body.dataset.libView = shown;
        if (galleriesOn()) { if (inlineApplied) applyInline(false); galApplied = true; paintGalleries(); return; }
        if (galApplied) leaveGalleries();
        if (bandsOn()) { if (inlineApplied) applyInline(false); paintBands(opts); return; }
        if (bandsApplied) { closeAlbumPanel(); leaveBands(); }
        if (!listView && (shown === 'inline') !== inlineApplied) applyInline(shown === 'inline');
        paintCrumb();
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
        if (editMode) for (const i of state.items) if (i.group?.role === 'umbrella' && !i.inlineOf && franchiseOpen.has(i.key)) inlineOpen.add(i.key);
        for (const key of inlineOpen) {
            const card = $('#grid').querySelector(`:scope > .card[data-key="${CSS.escape(key)}"]`);
            if (card && !blockOf(key) && !editPanelFor(key)) expandInline(key, card);
        }
    }
    function paintToggle(t, open) {
        if (!t) return;
        t.setAttribute('aria-expanded', String(open));
        t.textContent = toggleText(open);
    }
    function toggleText(open) { return editMode ? (open ? '▾' : '▸') : open ? '▾ Collapse' : '▸ Expand'; }
    function toggleInline(key, card) {
        if (blockOf(key) || editPanelFor(key)) return collapseInline(key);
        let depth = 0;
        for (let el = card.parentElement; el; el = el.parentElement) if (el.classList.contains('inline-group')) depth++;
        return depth >= 2 ? openPlaylistView(key) : expandInline(key, card);
    }
    async function expandInline(key, card) {
        const item = itemByKey(key);
        if (!item || !item.playlist) return;
        if (editMode && item.group?.role !== 'umbrella') {
            // Edit mode: a set opens into the row-end panel, one at a time; franchises keep their inline box.
            for (const k of [...inlineOpen]) if (itemByKey(k)?.group?.role !== 'umbrella') inlineOpen.delete(k);
            for (const t of $('#grid').querySelectorAll('.card:not([data-role="umbrella"]) .inline-toggle')) paintToggle(t, false);
            inlineOpen.add(key); franchiseOpen.add(key);
            paintToggle(card.querySelector('.inline-toggle'), true);
            return openEditPanel(key, card);
        }
        inlineOpen.add(key); franchiseOpen.add(key);
        card.classList.add('inline-expanded');
        paintToggle(card.querySelector('.inline-toggle'), true);
        const grid = h('div', { class: 'grid inline-grid' }, ...Array.from({ length: Math.min(6, item.playlist.count || 6) }, () => h('div', { class: 'skeleton' })));
        const mini = editMode ? (item.localThumb ? fileUrl(item.localThumb) : item.thumb || true) : '';
        const headArt = editMode ? groupPresentationFor(item) : null;
        let head;
        const block = h('div', { class: 'inline-group', 'data-of': key, 'data-role': item.group?.role || null, 'data-folder': item.playlist.folder || null, role: 'group', 'aria-label': cardTitle(item) },
            head = h('div', { class: 'inline-head' },
                editMode && editEligible(item) ? h('input', { type: 'checkbox', class: 'inline-pick', 'data-key': key, 'aria-label': 'Select ' + cardTitle(item), checked: groupSel.has(key), onchange: () => toggleEditItem(key) }) : null,
                headArt ? h('span', { class: 'inline-mini group-mini', 'aria-hidden': 'true' }, groupArtwork(headArt)) : mini ? (mini === true ? h('span', { class: 'inline-mini', 'aria-hidden': 'true' }) : h('img', { class: 'inline-mini', src: mini, alt: '', draggable: 'false' })) : null,
                h('span', { class: 'inline-title', text: cardTitle(item), title: item.title }),
                item.group?.color && item.group.role === 'umbrella' ? h('span', { class: 'tag-dot inline-dot', 'data-color': String(item.group.color), role: 'img', 'aria-label': 'Colour ' + item.group.color }) : null,
                item.group?.hidden && editMode ? h('span', { class: 'hidden-badge', text: 'Hidden' }) : null,
                h('span', { class: 'inline-count', hidden: groupPresentationFor(item)?.details === false, text: countText(item) || groupName(item) }),
                editMode ? null : h('button', { class: 'btn', type: 'button', title: 'Open with its sections and editing (Shift+Enter on the card)', onclick: () => openPlaylistView(key) }, `Open ${groupWord(item)}`),
                h('button', { class: editMode ? 'inline-chev' : 'btn ghost', type: 'button', 'aria-label': 'Collapse ' + cardTitle(item), onclick: () => collapseInline(key) }, editMode ? '▾' : 'Collapse')),
            grid);
        if (editMode) head.addEventListener('click', e => { if (!e.target.closest('input, button')) collapseInline(key); });
        if (editMode && editEligible(item)) head.addEventListener('contextmenu', e => editMenu(e, item));
        card.after(block);
        const req = state.reqId;
        try {
            let r = inlineCache.get(key);
            if (!r) { r = await api.openPlaylist(key, { category: item.category }); inlineCache.set(key, r); }
            if (req !== state.reqId || !block.isConnected) return;
            state.items = LV.insertMembers(state.items, key, browseVisible(r.items));
            const members = state.items.filter(i => i.inlineOf === key);
            const { nodes, tracks, soundGrid } = listNodes(item, { ...r, items: members }, {});
            grid.replaceChildren(...(members.length ? (editMode && item.group?.role === 'umbrella' ? editSections(nodes, item.group.id) : nodes) : [h('div', { class: 'inline-note', text: `This ${groupWord(item)} is empty.` })]));
            if (editMode && item.group?.role === 'umbrella') { const cols = Math.max(1, Math.floor(($('#grid').clientWidth || 900) / 146)); block.style.gridColumn = `auto / span ${Math.min(cols, Math.max(1, members.length))}`; const c = head.querySelector('.inline-count'); c.hidden = false; c.textContent = plural(members.length, groupWord(members[0] || item)); }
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
        if (editPanelFor(key)) {
            inlineOpen.delete(key); closeEditPanel();
            paintToggle($('#grid').querySelector(`.card[data-key="${CSS.escape(key)}"] .inline-toggle`), false);
            return;
        }
        inlineOpen.delete(key);
        if (editMode) franchiseOpen.delete(key);
        $('#grid').querySelector(`.card[data-key="${CSS.escape(key)}"]`)?.classList.remove('inline-expanded');
        const block = blockOf(key);
        if (block) { for (const b of block.querySelectorAll('.inline-group')) inlineOpen.delete(b.dataset.of); block.remove(); }
        state.items = LV.removeMembers(state.items, key);
        const card = $('#grid').querySelector(`.card[data-key="${CSS.escape(key)}"]`);
        paintToggle(card?.querySelector('.inline-toggle'), false);
    }

    // ---------- Library bands and the album side panel (chunk 217) ----------
    // Music and sound-pack Library: franchises on bands (sections side by side), loose albums, ungrouped files below.
    // Every node is a normal card made by cardFor with its children swapped, so hover, picking, menus and drag keep working.
    // Online Music and Sound (chunk 240) use the same bands: albums / packs above, single tracks below.
    const onlineAudio = () => !['folders', 'library', 'collections', 'disk'].includes(state.site) && ['music', 'audio'].includes(state.kind);
    // Video's Library uses the same bands (franchise boxes, sections side by side); its members are series / seasons on 16:9 tiles.
    const bandsOn = () => !listView && (['music', 'audio'].includes(state.kind) ? inlineActive() || onlineAudio() : state.kind === 'video' && inlineActive());
    const looseLabel = () => window.StockEditActions.words(state.kind).looseHead, TRACK_LABEL = { music: 'Tracks', audio: 'Sounds' };
    const MEMBER_WORD = { music: 'album', audio: 'pack', video: 'season' };
    let bandsApplied = false;
    const bandLoading = new Set();
    const inlineStale = new Set(); // franchises whose cached albums are from before the last edit
    const bandCache = new Map();   // Edit library: franchise key -> { sig, node }, reused while nothing it draws changed
    let bandPaints = 0;
    const franchiseOf = item => (item.inlineOf ? itemByKey(item.inlineOf) : null);
    const tagColour = n => `var(--tag-${n})`;
    // A card's picture: shown at once when known, else asked for (once per key while pending).
    const coverAsks = new Map();
    function loadCover(item, show) {
        const src = item.localThumb ? fileUrl(item.localThumb) : item.thumb;
        if (src) return show(src);
        if (item.source !== 'folders') return;
        if (!coverAsks.has(item.key)) coverAsks.set(item.key, Promise.resolve(api.localThumb?.(item.key)).finally(() => coverAsks.delete(item.key)));
        coverAsks.get(item.key).then(p => { if (p) { item.localThumb = p; show(fileUrl(p)); } }).catch(() => {});
    }
    // The four small covers in a franchise band's header.
    const bandThumbs = albums => albums.slice(0, 4).map(a => { const tint = 'a' + LV.coverTint(a.key), i = h('i', { class: tint }); loadCover(a, src => { i.classList.remove(tint); i.style.backgroundImage = `url("${src}")`; }); return i; });
    function coverEl(item) {
        const el = h('div', { class: 'cover' }), tint = 'a' + LV.coverTint(item.key);
        el.classList.add(tint);
        loadCover(item, url => { el.classList.remove(tint); el.classList.add('art'); el.style.backgroundImage = `url("${url}")`; });
        return el;
    }
    const trackWord = n => plural(n, 'track');
    function albNode(item) {
        const card = cardFor(item), n = item.playlist?.count || 0;
        card.classList.add('alb'); card.classList.toggle('open', albumPanel.key === item.key);
        if (item.kind === 'video') {
            card.classList.add('vid');
            card.replaceChildren(coverEl(item), h('div', { class: 'col', style: 'min-width: 0' }, h('div', { class: 't', text: cardTitle(item), title: item.title }), h('div', { class: 's', text: countText(item) })));
            if (card.dataset.hidden) card.append(h('span', { class: 'hid-badge', title: 'Hidden while browsing' }, icon('eyeoff')));
            return card;
        }
        card.replaceChildren(coverEl(item), h('div', { class: 'col', style: 'min-width: 0' }, h('div', { class: 't', text: cardTitle(item), title: item.title }),
            h('div', { class: 's', text: n ? (item.kind === 'image' ? plural(n, 'image') : countText(item)) : '' })));
        if (card.dataset.hidden) card.append(h('span', { class: 'hid-badge', title: 'Hidden while browsing' }, icon('eyeoff')));
        return card;
    }
    const fmtTrackTime = s => window.StockDuration.clock(s);
    // A track or an ungrouped file: its name on its own faint waveform; hovering swaps the name for the preview waveform.
    function strkNode(item, no = '') {
        const card = cardFor(item);
        card.className = 'card strk kind-audio' + (basket.items.has(item.key) ? ' picked' : '') + (item.byFilter ? ' by-filter' : '');
        card.replaceChildren(h('span', { class: 'no', text: String(no), title: no ? 'Open the full preview' : undefined }),
            h('span', { class: 'st' }, h('canvas', { class: 'wave' }), h('span', { class: 'nm', text: no ? LV.trackName(cardTitle(item), no) : cardTitle(item), title: item.title }), h('div', { class: 'playline' }), h('div', { class: 'mark-band', hidden: true, title: 'Marked in / out: only this part is added' })),
            h('span', { class: 'd', text: item.duration ? fmtTrackTime(item.duration) : '' }),
            h('span', { class: 'ha' },
                h('button', { type: 'button', class: 'hov-act', 'data-act': 'add', title: 'Add to timeline', 'aria-label': 'Add to timeline' }, icon('plus')),
                h('button', { type: 'button', class: 'hov-act', 'data-act': 'import', title: 'Media Pool only', 'aria-label': 'Media Pool only' }, icon('pool'))));
        paintSwap(card, item); // the row's buttons and length are new: cardFor painted the ones just replaced
        return card;
    }
    // Track lengths the background Details pass has not read yet: read each local file's header, four at a time.
    async function fillLengths(items, live) {
        const todo = items.filter(i => !i.duration && i.localFile && i.kind === 'audio');
        const one = i => new Promise(done => {
            const a = new Audio(), end = () => { clearTimeout(t); a.removeAttribute('src'); a.load(); done(); };
            const t = setTimeout(end, 8000);
            a.preload = 'metadata';
            a.onloadedmetadata = () => {
                if (Number.isFinite(a.duration) && a.duration > 0 && live()) {
                    i.duration = a.duration;
                    const d = document.querySelector(`#albumPanel .strk[data-key="${CSS.escape(i.key)}"] .d`);
                    if (d) d.textContent = fmtTrackTime(a.duration);
                }
                end();
            };
            a.onerror = end;
            a.src = fileUrl(i.localFile);
        });
        const run = async () => { while (todo.length && live()) await one(todo.shift()); };
        await Promise.all([run(), run(), run(), run()]);
    }
    // Thousands of franchises load their albums at once; repainting after each one is quadratic, so the answers share a repaint, made at once when the last one lands.
    let bandRepaint = 0;
    const repaintBandsSoon = () => {
        clearTimeout(bandRepaint);
        if (!bandLoading.size) { if (bandsOn()) paintBands(); return; }
        bandRepaint = setTimeout(() => { if (bandsOn()) paintBands(); }, 150);
    };
    // Members of a franchise: loaded once per search, then kept in state.items right after it (like inline expansion).
    // While a paint is under way, prepareBands has already placed every franchise's members in one pass.
    let bandBucket = null;
    function prepareBands(franchises) {
        const groups = new Map();
        for (const f of franchises) { const r = startBandLoad(f); if (r) groups.set(f.key, browseVisible(r.items)); }
        state.items = LV.insertMembersMany(state.items, groups);
        bandBucket = new Map();
        for (const i of state.items) if (i.inlineOf) { const list = bandBucket.get(i.inlineOf); if (list) list.push(i); else bandBucket.set(i.inlineOf, [i]); }
    }
    // A franchise's last answer: a new visit draws it at once (header covers, counts) while the fresh one loads.
    const bandAnswers = new Map();
    function keepBand(f, res) { if (f.source === 'folders') { bandAnswers.set(f.key, res); capSize(bandAnswers); } }
    // The first franchises' albums and header covers, read before their bands are drawn (at most `ms`).
    function fetchBands(items, ms = 300) {
        const first = items.filter(i => i.source === 'folders' && LV.isFranchise(i) && !bandAnswers.has(i.key)).slice(0, 12);
        if (!first.length) return Promise.resolve();
        return Promise.race([
            Promise.allSettled(first.map(async f => { const res = await api.openPlaylist(f.key, { category: f.category }); keepBand(f, res); await warmPics(res.items, 4, ms); })),
            new Promise(r => setTimeout(r, ms)),
        ]);
    }
    function startBandLoad(f) {
        if (!editMode && !inlineCache.has(f.key) && bandAnswers.has(f.key)) { inlineCache.set(f.key, bandAnswers.get(f.key)); inlineStale.add(f.key); }
        const r = inlineCache.get(f.key);
        if ((!r || inlineStale.has(f.key)) && !bandLoading.has(f.key)) {
            bandLoading.add(f.key); inlineStale.delete(f.key);
            const req = state.reqId; // a new search started meanwhile: this answer belongs to the old one
            api.openPlaylist(f.key, { category: f.category }).then(res => {
                if (req !== state.reqId) return;
                inlineCache.set(f.key, res); keepBand(f, res);
                state.items = LV.removeMembers(state.items, f.key);
            }).catch(() => { if (req === state.reqId) inlineCache.set(f.key, { items: [], sections: [] }); })
                // A stale answer still frees the key (a soft reset keeps bandLoading) and repaints, so the new search loads the band itself.
                .finally(() => { bandLoading.delete(f.key); repaintBandsSoon(); });
        }
        return r;
    }
    function bandMembers(f) {
        const r = startBandLoad(f);
        if (!r) return { items: [], sections: [], loading: true };
        if (bandBucket) return { items: bandBucket.get(f.key) || [], sections: r.sections || [] };
        state.items = LV.insertMembers(state.items, f.key, browseVisible(r.items));
        return { items: state.items.filter(i => i.inlineOf === f.key), sections: r.sections || [] };
    }
    // The section blocks a band draws, in order. Edit library keeps an empty divider (somewhere to drop albums);
    // the unnamed group only shows with albums in it. A member under an unknown section still shows, unnamed.
    function bandSectionList(sections, albums, editing, label) {
        const known = new Set(sections.map(s => s.id)), secOf = a => (known.has(a.sectionId) ? a.sectionId : null);
        return [...sections.map(s => ({ id: s.id, label: s.label })), { id: null, label }]
            .map(s => [s, albums.filter(a => secOf(a) === s.id)]).filter(([s, list]) => list.length || editing && s.id);
    }
    // Everything a band draws. The group's revision changes with any edit, so it is left out.
    function bandSig(f, { items, sections, loading }) {
        const { revision, ...group } = f.group || {};
        return JSON.stringify([state.kind, editMode, f.key, cardTitle(f), group, !!loading, franchiseOpen.has(f.key), sections.map(s => [s.id, s.label]),
            items.map(a => [a.key, cardTitle(a), a.localThumb || a.thumb || '', a.playlist?.count || 0, a.sectionId || '', !!a.group?.hidden, albumPanel.key === a.key])]);
    }
    function editBands(franchises) {
        const data = franchises.map(f => { const m = bandMembers(f); return { f, m, sig: bandSig(f, m) }; });
        const { keep } = window.bandPatch.patchPlan(new Map([...bandCache].map(([k, v]) => [k, v.sig])), data.map(d => ({ key: d.f.key, sig: d.sig })));
        const kept = new Set(keep);
        const nodes = data.map(({ f, m, sig }) => {
            if (kept.has(f.key)) return bandCache.get(f.key).node;
            const node = bandNode(f, m);
            node.dataset.paint = String(++bandPaints);
            bandCache.set(f.key, { sig, node });
            return node;
        });
        const now = new Set(data.map(d => d.f.key));
        for (const key of [...bandCache.keys()]) if (!now.has(key)) bandCache.delete(key);
        return nodes;
    }
    // Edit library headings show how many cards they hold; drawn by CSS so the label text stays the name.
    function counted(label, n) { if (editMode) label.setAttribute('data-count', String(n)); return label; }
    function bandNode(f, drawn = bandMembers(f)) {
        const { items: members, sections, loading } = drawn, shut = !franchiseOpen.has(f.key);
        const albums = members.filter(i => i.playlist), tracks = albums.reduce((n, i) => n + (i.playlist.count || 0), 0);
        const word = MEMBER_WORD[state.kind] || 'album', total = state.kind === 'video' ? plural(tracks, 'video') : plural(tracks, 'track');
        const count = n => plural(n, word);
        const color = f.group?.color;
        const thumbs = bandThumbs(albums);
        const chev = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        for (const [k, v] of Object.entries({ width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'var(--text-3)', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) chev.setAttribute(k, v);
        // Edit library points right when shut and down when open; browsing keeps down and up.
        const down = '<path d="M4 6l4 4 4-4"/>';
        chev.setAttribute('class', 'fr-chev');
        chev.innerHTML = editMode ? (shut ? '<path d="M6 4l4 4-4 4"/>' : down) : shut ? down : '<path d="M4 10l4-4 4 4"/>';
        const head = h('div', { class: 'fr-head', role: 'button', tabindex: '0', 'aria-expanded': String(!shut), onclick: e => {
            if (!editMode || !f.group?.stable) return toggleBand(f.key);
            // A plain click only opens or shuts it; Ctrl and Shift pick the franchise.
            if (e.ctrlKey || e.metaKey || e.shiftKey) return selectEl(e.currentTarget, pickMods(e));
            clearEditSelection(); toggleBand(f.key);
        }, onkeydown: e => {
            if (editMode) return;
            if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); toggleBand(f.key); }
        } },
            h('span', { class: 'fr-thumb' }, ...thumbs), h('span', { class: 'fr-name', text: cardTitle(f), title: f.title }),
            h('span', { class: 'fr-meta', text: loading ? 'Franchise' : shut && !editMode ? `Franchise · ${count(albums.length)}${sections.length ? ' · ' + plural(sections.length, 'divider') : ''}` : `Franchise · ${count(albums.length)} · ${total}` }), h('span', { class: 'grow' }), chev);
        const band = h('section', { class: 'fr band' + (shut ? ' shut' : ''), 'data-key': f.key, ...(f.group?.role === 'umbrella' ? { 'data-role': 'umbrella' } : {}), ...(color ? { 'data-color': String(color) } : {}), style: color ? `--fc: ${tagColour(color)}` : null }, head);
        band.addEventListener('contextmenu', e => {
            if (e.target.closest('.card')) return;
            e.preventDefault();
            const lab = e.target.closest('.sec-label');
            if (editMode && lab && f.group?.stable) return sectionMenu(e, f, { id: lab.parentElement.dataset.section, label: lab.textContent });
            const now = itemByKey(f.key) || f;
            if (editMode && f.group?.stable) editMenu(e, now); else bandMenu(e, now, lab && { id: lab.parentElement.dataset.section || '', label: lab.textContent });
        });
        const blocks = shut ? [] : bandSectionList(sections, albums, editMode, looseLabel()), owner = f.group?.id;
        if (blocks.length) {
            const heading = s => {
                if (!editMode || !owner) return h('div', { class: 'sec-label', text: s.label });
                const label = dividerLabel('sec-label', s.label, s.id || '', owner);
                if (f.group.stable) label.append(dividerPlus(s.label, s.id, owner));
                return label;
            };
            band.append(h('div', { class: 'fr-secs' }, ...blocks.map(([s, list]) => h('div', { class: 'sec', 'data-section': s.id || '' },
                counted(heading(s), list.length),
                h('div', { class: secRow() }, ...list.map(a => albNode(a)))))));
        }
        return band;
    }
    function toggleBand(key) {
        if (franchiseOpen.has(key)) franchiseOpen.delete(key); else franchiseOpen.add(key);
        paintBands();
    }
    // Repainting rebuilds every card. Keep the one the user is looking at where it is, so albums joining the top
    // (Load more) never make the page jump. At the very top nothing is held: new albums should show.
    function anchorView(scroller, grid) {
        if (scroller.scrollTop < 4) return null;
        const top = scroller.getBoundingClientRect().top;
        const a = [...grid.querySelectorAll('.card[data-key]')].find(c => c.getBoundingClientRect().bottom > top);
        if (!a) return null;
        const key = a.dataset.key, at = a.getBoundingClientRect().top;
        return () => { const n = grid.querySelector(`.card[data-key="${CSS.escape(key)}"]`); if (n) scroller.scrollTop += n.getBoundingClientRect().top - at; };
    }
    let bandShown = null; // last full paint: key arrays plus the ungrouped grid node, so load more can append to it
    function paintBands(opts = {}) {
        const box = $('#grid').querySelector('input.ren');
        if (box) { // a repaint would take the name box away; a box without focus is settled instead of holding the screen for ever
            repaintOwed = true;
            if (document.activeElement !== box) settleRename();
            return;
        }
        const grid = $('#grid'), scroller = $('#scroller'), scroll = scroller.scrollTop, restore = anchorView(scroller, grid), online = onlineAudio();
        const { franchises, loose, ungrouped } = LV.bandLayout(state.items, { showUngroupedBelow: !editMode && (online || state.settings.showUngroupedBelow !== false) });
        const tail = opts.more && bandsApplied && bandShown?.body?.isConnected ? LV.bandTail(bandShown, { franchises, loose, ungrouped }) : null;
        if (tail) { // load more: only the new cards are built, the ones shown stay
            const { body } = bandShown;
            body.append(...tail.map(i => cardFor(i)));
            if (editMode) counted(body.previousElementSibling, body.children.length);
            if (online) observeAhead(tail); else fetchAllAhead(tail);
            bandShown.ungrouped.push(...tail.map(i => i.key));
            paintCrumb(); refocus();
            if (editMode) paintEditBar();
            return;
        }
        bandsApplied = true; grid.classList.add('bands'); scroller.dataset.bands = '1';
        // Every node is rebuilt: the card or franchise head that had keyboard focus gets it back below.
        const had = document.activeElement?.closest?.('#grid .card[data-key], #grid .fr-head');
        const focusSel = !had ? null : had.classList.contains('fr-head') ? `.fr.band[data-key="${CSS.escape(had.parentElement.dataset.key)}"] > .fr-head` : `.card[data-key="${CSS.escape(had.dataset.key)}"]`;
        const secBlock = (label, body, cls = '') => h('section', { class: 'fr plain ' + cls }, counted(h('div', { class: 'sec-label', text: label }), body.children.length), body);
        prepareBands(franchises);
        try {
        grid.replaceChildren(...editBands(franchises),
            ...(loose.length ? [secBlock(looseLabel(), h('div', { class: 'loose' }, ...loose.map(a => albNode(a))), 'loose-albums')] : []),
            ...(ungrouped.length ? [secBlock(online ? TRACK_LABEL[state.kind] || 'Tracks' : 'Ungrouped', h('div', { class: state.kind === 'video' ? 'grid ugrid' : 'grid audio ugrid' }, ...ungrouped.map(i => cardFor(i))), online ? 'online-tracks' : 'ungrouped-files')] : []));
        } finally { bandBucket = null; }
        bandShown = { franchises: franchises.map(i => i.key), loose: loose.map(i => i.key), ungrouped: ungrouped.map(i => i.key), body: ungrouped.length ? grid.querySelector(':scope > .ungrouped-files .ugrid, :scope > .online-tracks .ugrid') : null };
        if (hover.card && !hover.card.isConnected) stopHover(); // its card was rebuilt: the preview would play on unseen
        grid.classList.remove('audio');
        replaceEditPanel();
        // Online results were queued as they arrived (runSearch); the new cards only need watching again.
        if (online) observeAhead(ungrouped); else fetchAllAhead(ungrouped);
        scroller.scrollTop = scroll; restore?.();
        if (focusSel && !document.activeElement?.closest?.('#grid')) grid.querySelector(focusSel)?.focus({ preventScroll: true });
        paintCrumb(); refocus();
        if (editMode) paintEditBar();
        else if (state.site === 'folders' && state.kind === 'music') albumPrep.schedule();
    }
    function leaveBands() {
        if (!bandsApplied) return;
        albumPrep.clear();
        bandsApplied = false; bandShown = null; bandCache.clear(); $('#grid').classList.remove('bands'); delete $('#scroller').dataset.bands;
        state.items = state.items.filter(i => !i.inlineOf);
        $('#grid').replaceChildren(...state.items.map(cardFor));
        if (hover.card && !hover.card.isConnected) stopHover();
    }
    // Each media type counts in its own words; the group part only when there are groups.
    const CRUMB_WORDS = { music: ['track', 'album'], audio: ['sound', 'pack'], video: ['video', 'series'], image: ['image', 'gallery'], texture: ['texture', 'gallery'], gif: ['GIF', 'gallery'], illustration: ['illustration', 'gallery'] };
    // more: pages not loaded yet, so the count is only a floor ("88+ tracks").
    function crumbCounts(kind, n, groups, more = false) {
        const [unit, group] = CRUMB_WORDS[kind] || ['item'];
        return [n ? (more ? `${n}+ ${unit}s` : plural(n, unit)) : '', groups && group ? plural(groups, group).replace(/rys$/, 'ries').replace(/seriess$/, 'series') : ''].filter(Boolean).join(' · ');
    }
    // The Library footer: the breadcrumb's counts plus the ungrouped files. Only the first part shows a zero.
    function footerCounts(kind, n, groups, ungrouped, more = false) {
        const [unit] = CRUMB_WORDS[kind] || ['item'];
        return [n ? '' : plural(0, unit), crumbCounts(kind, n, groups, more), ungrouped ? `${ungrouped}${more ? '+' : ''} ungrouped` : ''].filter(Boolean).join(' · ');
    }
    function paintCrumb() {
        const inLib = state.site === 'folders';
        $('#libraryCrumb').hidden = !inLib; $('#editLibraryBtn').hidden = !inLib || editMode;
        $('#librarySize').hidden = !inLib;
        const foot = $('#libraryLine');
        foot.hidden = !inLib || !!listView || state.settings.showResultCount === false;
        const q = $('#q'); if (!q.dataset.ph) q.dataset.ph = q.placeholder;
        q.placeholder = state.site === 'disk' ? 'Search · / filters' : inLib && ['music', 'audio'].includes(state.kind) ? `Search your ${state.kind === 'music' ? 'music' : 'sounds'}, groups, moods` : q.dataset.ph;
        if (!inLib) return;
        const top = state.items.filter(i => !i.inlineOf && !i.byFilter), albums = state.items.filter(i => !i.byFilter && i.playlist && !LV.isFranchise(i));
        // Exact totals of the whole list from main; Edit library counts what is loaded (it shows hidden groups too).
        const exact = editMode ? null : state.libCounts;
        const loose = top.filter(i => !i.playlist).length, more = !exact && state.hasMore && !state.loading;
        const n = exact ? exact.n : albums.reduce((s, i) => s + (i.playlist.count || 0), 0) + loose;
        const groups = exact ? exact.groups : albums.length, ungrouped = exact ? exact.ungrouped : loose;
        const open = galleriesOn() ? galOpen.size : 0;
        foot.hidden ||= !n && state.loading;
        // What these numbers were counted for: they roll only when they change within it (js/pagemotion.js).
        const view = exact && state.libView === libViewKey() ? state.libView : '';
        foot.dataset.view = view;
        foot.replaceChildren(footerCounts(state.kind, n, groups, ungrouped, more), ...(open ? [' · ', h('span', { class: 'open-n', text: `${open} open` })] : []));
        // An open group names itself instead: its own bar carries the counts (state.items holds its parts, not the Library).
        const counts = listView ? '' : crumbCounts(state.kind, n, groups, more);
        $('#libraryCrumb').replaceChildren(h('span', { text: 'Library' }), h('span', { text: '/' }), h('b', { text: cap(KIND_LABEL[state.kind] || state.kind) }),
            ...(listView ? [h('span', { text: '/' }), h('b', { text: listView.title })] : []),
            ...(counts ? [h('span', { class: 'mono', style: 'font-size: 11px; margin-left: 4px', 'data-view': view, text: counts })] : []));
        const o = libraryOverview;
        $('#librarySize').textContent = o ? `Library · ${o.bytes ? `${(o.bytes / 2 ** 30).toFixed(1)} GB` : plural((o.organized || 0) + (o.ungrouped || 0), 'file')}` : '';
    }

    // Keep only keys here. One indexed list per idle turn, after the grid has settled.
    function albumPreparation(prepare, busy, keys) {
        const seen = new Set();
        let timer, generation = 0, queue = null, running = false;
        function schedule(delay) {
            clearTimeout(timer);
            const visit = ++generation;
            timer = setTimeout(() => requestIdleCallback(async () => {
                if (visit !== generation) return;
                if (running || busy()) return schedule(350);
                queue ??= [...new Set(keys())].filter(k => !seen.has(k)).slice(0, 160);
                while (queue.length && seen.has(queue[0])) queue.shift();
                const key = queue.shift();
                if (!key || seen.size >= 160) return;
                seen.add(key);
                running = true;
                try { await prepare(key); } catch { /* a click can still open the album */ }
                finally { running = false; }
                if (visit === generation && (!queue || queue.length)) schedule(30);
            }), delay);
        }
        return {
            schedule() { queue = null; schedule(600); },
            moved() { queue = null; },
            opened(key) { seen.add(key); },
            clear() {
                ++generation;
                clearTimeout(timer);
                queue = null;
                if (seen.size) prepare(null).catch(() => {});
                seen.clear();
            },
        };
    }
    let albumActivity = 0;
    // Something on screen is at work: background reading waits.
    const panelBusy = () => state.loading || editMode || listView || albumPanel.key || state.playerIndex >= 0 || hover.audio || hover.video
        || performance.now() - albumActivity < 400 || document.querySelector('dialog[open]');
    const albumPrep = albumPreparation(key => api.prepareAlbum(key), panelBusy,
        () => {
            const near = [], bounds = $('#scroller').getBoundingClientRect();
            for (const card of $('#grid').querySelectorAll('.card.alb')) {
                const rect = card.getBoundingClientRect();
                if (rect.height && rect.bottom > bounds.top && rect.top < bounds.bottom) near.push(card.dataset.key);
            }
            const albums = state.items.filter(i => i.source === 'folders' && i.group?.type === 'album');
            return [...near, ...albums.map(i => i.key)];
        });
    for (const event of ['scroll', 'pointerdown', 'keydown', 'pointermove']) {
        document.addEventListener(event, () => {
            if (state.site !== 'folders' || state.kind !== 'music') return;
            albumActivity = performance.now();
            if (event === 'scroll') albumPrep.moved();
        }, { capture: true, passive: true });
    }

    // Frame rates of your own videos, one file per call, never beside a preview, a download or an add to Resolve.
    let fpsNew = 0, fpsTimer;
    function scheduleFrameRates(delay) {
        clearTimeout(fpsTimer);
        fpsTimer = setTimeout(readFrameRates, delay);
    }
    async function readFrameRates() {
        if (panelBusy() || state.busy.size) return scheduleFrameRates(1000);
        const timer = fpsTimer;
        const r = await api.readFps().catch(() => ({ left: 0, read: 0 }));
        if (timer !== fpsTimer) return; // a manual rescan restarted the queue
        fpsNew += r.read;
        // With the filter on, new matches show up as they are read.
        if (fpsNew >= 50 || (fpsNew && !r.left)) {
            fpsNew = 0;
            if (state.filters.fps) recountLibrary();
        }
        scheduleFrameRates(r.left ? 50 : 10 * 60000);
    }

    // The album side panel: audio groups open beside the grid, never full screen.
    const albumPanel = { key: null, req: 0, palette: null, detached: false, sidebar: false, again: null };
    function paintOpenCover() {
        for (const c of $('#grid').querySelectorAll('.card.alb')) c.classList.toggle('open', c.dataset.key === albumPanel.key);
    }
    function closeAlbumPanel() {
        if (!albumPanel.key) return;
        stopHover();
        dropPanelItems();
        albumPanel.key = null; albumPanel.again = null; ++albumPanel.req;
        $('#albumPanel').hidden = true; $('#albumPanel').replaceChildren();
        paintOpenCover();
    }
    // The open panel's tracks leave state.items, and so does the stand-in group a "Random songs" list hangs them on.
    function dropPanelItems() {
        if (albumPanel.sidebar) {
            albumPanel.sidebar = false;
            api.cancelAlbumDetails().catch(() => {});
        }
        if (albumPanel.detached) {
            if (state.playerItems) closePlayer();
            panelTracks.clear();
            albumPanel.palette = null;
            albumPanel.detached = false;
            return;
        }
        state.items = LV.removeMembers(state.items, albumPanel.key).filter(i => !(i.random && i.key === albumPanel.key));
    }
    // "Random songs": up to 30 tracks from all of a franchise's albums. Only held while the panel is open; no album is made.
    const openTracksGroup = async g => inlineCache.get(g.key) || api.openPlaylist(g.key, { category: g.category });
    const pickTracks = (items, count) => ({ items: LV.pickRandom(browseVisible(items).filter(i => !i.playlist), count).map(({ divider, ...track }) => track) });
    async function randomTracks(f) {
        const parts = await Promise.all((await openTracksGroup(f)).items.map(async m => (m.playlist ? (await openTracksGroup(m)).items : [m])));
        return pickTracks(parts.flat(), 30);
    }
    function openRandomSongs(f) {
        // inlineOf keeps the stand-in out of the grid and its counts.
        return openAlbumPanel({ key: 'random:' + f.key, title: 'Random songs', random: { franchise: f }, inlineOf: f.key });
    }
    const isMusicAlbum = item => item.playlist && item.kind === 'audio'
        && (item.category === 'music' || item.playlist.folder === 'album') && !LV.isFranchise(item);
    function openRandomAlbumSongs(album) {
        return openAlbumPanel({ key: 'random:' + album.key, title: 'Random songs', random: { album } },
            async () => pickTracks((await openTracksGroup(album)).items, 20));
    }
    async function openAlbumPanel(item, load = null) {
        const f = item.random?.franchise, album = item.random?.album;
        const palette = item.palette;
        if (albumPanel.key === item.key && !item.random && !palette) return closeAlbumPanel();
        if (albumPanel.key) { stopHover(); dropPanelItems(); }
        if (f) state.items = [...state.items, item];
        albumPanel.palette = palette || null;
        albumPanel.detached = !!load;
        albumPanel.key = item.key; const req = ++albumPanel.req;
        const panel = $('#albumPanel'), fr = franchiseOf(item);
        paintOpenCover();
        const isRandom = !!(item.random || palette);
        const sidebar = !load && !isRandom && !editMode && state.site === 'folders' && state.kind === 'music'
            && item.source === 'folders' && item.group?.type === 'album';
        albumPanel.sidebar = sidebar;
        if (sidebar) albumPrep.opened(item.key);
        const close = h('button', { type: 'button', class: 'ib sp-close', 'aria-label': isRandom ? 'Close random songs' : 'Close album', onclick: closeAlbumPanel }, icon('close'));
        // On a random list the cover is the shuffle button: a click picks a new set in place.
        const cover = () => {
            const el = palette ? h('div', { class: 'cover shuffle-cover' }, icon('shuffle'))
                : f ? h('div', { class: 'cover' }, h('span', { class: 'fr-thumb' }, ...bandThumbs(state.items.filter(i => i.inlineOf === f.key && i.playlist))))
                    : coverEl(album || item);
            if (!isRandom) return el;
            if (!palette) el.append(h('span', { class: 'rnd-veil' }, icon('shuffle')));
            el.classList.add('rnd'); el.title = 'Shuffle again'; el.tabIndex = 0; el.setAttribute('role', 'button'); el.setAttribute('aria-label', 'Shuffle again');
            el.onclick = () => again();
            el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); again(); } };
            return el;
        };
        const head = facts => h('div', { class: 'sp-head' }, cover(), h('div', { class: 'col' },
            h('div', { class: 'sp-crumb', text: palette?.where || [album ? cardTitle(album) : fr ? cardTitle(fr) : looseLabel(), item.section].filter(Boolean).join(' · ') }), h('div', { class: 'sp-title', text: cardTitle(item), title: item.title }),
            item.author ? h('div', { class: 'sp-artist', text: item.author }) : null, h('div', { class: 'sp-facts', text: facts })), close);
        const body = h('div', { class: 'tracks' }, h('div', { class: 'sp-note', text: palette ? 'Picking…' : 'Opening…' }));
        // Avoid flashing a loading message for a list that arrives in the next frame.
        if (sidebar) {
            const note = body.firstChild;
            note.hidden = true;
            setTimeout(() => { note.hidden = false; }, 150);
        }
        panel.classList.toggle('rnd', isRandom);
        panel.hidden = false; panel.replaceChildren(head(isRandom ? '' : trackWord(item.playlist?.count || 0)), body);
        let busy = false;
        // A new random set without rebuilding the panel: the old tracks go, light rows show while the next set loads.
        async function again() {
            if (busy || req !== albumPanel.req) return;
            busy = true;
            stopHover();
            if (load) { if (state.playerItems) closePlayer(); panelTracks.clear(); } else state.items = LV.removeMembers(state.items, item.key);
            panel.firstChild.querySelector('.cover')?.classList.add('busy');
            body.scrollTop = 0;
            body.replaceChildren(...Array.from({ length: 8 }, () => h('div', { class: 'skeleton sk-trk' })));
            await fill();
            busy = false;
            panel.firstChild?.querySelector('.cover')?.classList.remove('busy');
        }
        albumPanel.again = isRandom ? again : null;
        await fill();
        async function fill() {
        try {
            const r = load ? await load() : f ? await randomTracks(f) : await api.openPlaylist(item.key, { category: item.category, sidebar });
            if (req !== albumPanel.req) return;
            const visible = browseVisible(r.items);
            if (sidebar && item.localThumb) for (const m of visible) Object.assign(m, { localThumb: item.localThumb, thumbIsArt: true });
            if (load) {
                for (const track of visible) panelTracks.set(track.key, itemByKey(track.key) || track);
            } else {
                state.items = LV.insertMembers(state.items, item.key, visible);
            }
            const members = load ? [...panelTracks.values()] : state.items.filter(i => i.inlineOf === item.key);
            const discs = load ? 0 : members.filter(i => i.divider).length; let lastDiv = 0;
            const empty = palette ? 'Nothing to pick from here.' : `This ${groupWord(item)} is empty.`;
            body.replaceChildren(...(members.length ? members.flatMap((m, n) => { if (m.divider) lastDiv = n; return [...(m.divider && discs > 1 ? [h('div', { class: 'disc', text: m.divider })] : []), strkNode(m, n + 1 - (discs > 1 ? lastDiv : 0))]; }) : [h('div', { class: 'sp-note', text: empty })]));
            panel.firstChild.replaceWith(head(palette ? r.info : [discs > 1 ? `${discs} discs` : '', trackWord(members.length)].filter(Boolean).join(' · ')));
            fetchAllAhead(members);
            fillLengths(members, () => req === albumPanel.req);
            // Clicked before the card fetched its cover: the player still wants it for these tracks.
            if (sidebar && !item.localThumb) api.localThumb(item.key).then(cover => {
                if (cover) for (const m of members) Object.assign(m, { localThumb: cover, thumbIsArt: true });
            }).catch(() => {});
            if (sidebar && r.needsTags) {
                api.openPlaylist(item.key, { sidebar: 'details' }).then(fresh => {
                    if (!fresh.cancelled) settleAlbumRows(req, body, members, fresh.items);
                }).catch(() => { /* file names remain usable */ });
            }
        } catch (e) {
            if (req !== albumPanel.req) return;
            if (palette) panel.firstChild.replaceWith(head(''));
            body.replaceChildren(h('div', { class: 'sp-note', text: palette ? `Couldn't pick random songs: ${e.message}` : `Couldn't open the ${groupWord(item)}: ${e.message}` }));
        }
        }
    }
    // Late tags must not move rows under the pointer or renumber the list the player is walking.
    function settleAlbumRows(req, body, members, fresh) {
        if (req !== albumPanel.req) return;
        if (state.playerIndex >= 0 || body.matches(':hover')) {
            setTimeout(() => settleAlbumRows(req, body, members, fresh), 250);
            return;
        }
        updateAlbumRows(body, members, fresh);
    }
    // Keep the actual rows, waveform canvases and playing track while embedded tags arrive.
    function updateAlbumRows(body, members, fresh) {
        const byKey = new Map(members.map(m => [m.key, m]));
        if (members.length !== fresh.length || fresh.some(m => !byKey.has(m.key))) return;
        const rows = new Map([...body.querySelectorAll('.strk')].map(row => [row.dataset.key, row]));
        const first = state.items.indexOf(members[0]);
        if (first < 0 || members.some((m, i) => m !== state.items[first + i] || !rows.has(m.key))) return;
        const discs = fresh.filter(m => m.divider).length;
        const ordered = [], nodes = [];
        let start = 0;
        fresh.forEach((track, i) => {
            const m = byKey.get(track.key), row = rows.get(track.key);
            Object.assign(m, { title: track.title, author: track.author, disc: track.disc, divider: track.divider });
            ordered.push(m);
            if (discs > 1 && m.divider) {
                start = i;
                nodes.push(h('div', { class: 'disc', text: m.divider }));
            }
            const no = i + 1 - start, name = row.querySelector('.nm');
            row.querySelector('.no').textContent = String(no);
            name.title = m.title;
            name.textContent = LV.trackName(cardTitle(m), no);
            nodes.push(row);
        });
        state.items.splice(first, ordered.length, ...ordered);
        for (const d of body.querySelectorAll('.disc')) d.remove();
        nodes.forEach((node, i) => { if (node !== body.children[i]) body.insertBefore(node, body.children[i] || null); });
        $('#albumPanel .sp-facts').textContent = [discs > 1 ? `${discs} discs` : '', trackWord(ordered.length)].filter(Boolean).join(' · ');
    }
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !albumPanel.key || e.defaultPrevented) return;
        if (!$('#cardMenu').hidden || !$('#player').hidden || document.querySelector('dialog[open]') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || basket.sel.keys.length) return;
        closeAlbumPanel();
    });

    // ---------- Custom Randomizer (js/randomizer.js) ----------
    const canRandomize = () => state.site === 'folders' && state.kind === 'video' && !editMode;
    let randomizer = null;
    // divider: { label, id } = the members of f under that divider ('' = under none), or { label, from, to } = the videos from one up to another.
    async function openRandomizer(f, divider = null) {
        async function groupsOf(g, section) {
            const { items, sections = [] } = await openTracksGroup(g), names = new Map(sections.map(s => [s.id, s.label]));
            let shown = browseVisible(items);
            if (g === f && divider?.from) {
                const start = shown.findIndex(i => i.key === divider.from), end = shown.findIndex(i => i.key === divider.to);
                shown = start < 0 ? [] : shown.slice(start, end < 0 ? undefined : end);
            } else if (g === f && divider) shown = shown.filter(i => (names.has(i.sectionId) ? i.sectionId : '') === divider.id);
            const nested = await Promise.all(shown.filter(i => i.playlist).map(m => groupsOf(m, section ?? names.get(m.sectionId) ?? '')));
            const own = shown.filter(i => !i.playlist && i.kind === 'video' && i.localFile);
            return [...nested.flat(), ...(own.length ? [{ name: cardTitle(g), section, color: g.group?.color ? tagColour(g.group.color) : null, items: own }] : [])];
        }
        try {
            const groups = await groupsOf(f);
            if (!groups.length) return toast('No videos here to pick from.', 'err');
            stopHover();
            player.pausePlayback();
            randomizer ||= window.StockRandomizer({ api, h, icon, toast, fileUrl, state, plural });
            randomizer.open({ name: divider ? `${cardTitle(f)} › ${divider.label}` : cardTitle(f), type: divider ? 'Divider' : f.group?.role === 'umbrella' ? 'Franchise' : 'Group', groups });
        } catch (err) { toast(err.message, 'err'); }
    }
    // Dividers inside an opened group.
    $('#grid').addEventListener('contextmenu', e => {
        const line = e.target.closest('.grid-divider, .section-head'), owner = line && (itemByKey(line.closest('.inline-group')?.dataset.of) || listView?.item);
        if (!owner || !canRandomize()) return;
        e.preventDefault();
        let next = line.nextElementSibling;
        while (next && !next.matches('.grid-divider, .section-head')) next = next.nextElementSibling;
        const divider = line.matches('.section-head') ? { label: line.textContent.replace(/ · \d+$/, ''), id: line.dataset.section } : { label: line.textContent, from: line.nextElementSibling?.dataset.key, to: next?.nextElementSibling?.dataset.key };
        showMenu(e, mi('Custom Randomizer', () => { closeCardMenu(); openRandomizer(owner, divider); }));
    });

    // A franchise band's own menu (Menus board, "In the library").
    function bandMenu(e, f, divider = null) {
        const shut = !franchiseOpen.has(f.key);
        showMenu(e,
            h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); toggleBand(f.key); } }, h('span', { text: shut ? 'Expand' : 'Collapse' })),
            h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); for (const o of state.items) if (o.group?.role === 'umbrella' && !o.inlineOf && o.key !== f.key) franchiseOpen.delete(o.key); franchiseOpen.add(f.key); paintBands(); } }, h('span', { text: 'Collapse all others' })),
            canRandomize() ? h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openRandomizer(f, divider); } }, h('span', { text: 'Custom Randomizer' })) : null,
            h('div', { class: 'msep', role: 'separator' }),
            ...(state.kind === 'music' ? [h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openRandomSongs(f); } }, h('span', { text: 'Random songs' })),
                h('div', { class: 'msep', role: 'separator' })] : []),
            h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); setEditMode(true); } }, h('span', { text: 'Edit library…' }), h('kbd', { text: Shortcuts.binding(state.settings, 'organization.edit') || '' })));
    }

    // Back to the results the playlist was opened from (restore: false = a new search replaces them).
    function leavePlaylistView(restore = false) {
        if (editMode) clearEditSelection();
        if (!listView) return;
        closeAlbumPanel();
        const { saved, item } = listView;
        listView = restore ? listStack.pop() || null : null;
        if (!restore) listStack = [];
        $('#listBar').hidden = true;
        if (!restore) return;
        ++state.reqId;
        stopHover();
        Object.assign(state, {
            items: saved.items, keys: saved.keys, hasMore: saved.hasMore, page: saved.page, exhausted: saved.exhausted, mixCarry: saved.mixCarry || new Map(),
            dupeCount: saved.dupeCount, hiddenCount: saved.hiddenCount, hiddenItems: saved.hiddenItems, hiddenShown: saved.hiddenShown, loading: false,
        });
        paintHiddenNote();
        $('#grid').replaceChildren(...saved.nodes);
        $('#grid').classList.toggle('audio', saved.audio);
        $('#grid').classList.remove('tracklist');
        $('#resultInfo').replaceChildren(...saved.info);
        $('#moreBtn').hidden = !saved.hasMore;
        $('#empty').hidden = !saved.empty;
        $('#scroller').scrollTop = saved.scroll;
        fetchAllAhead(state.items, true);
        // Videos downloaded inside the playlist may be in these results too.
        refreshAllFlags();
        paintListBar(); paintEditBar();
        if (saved.organizationDirty) {
            const refresh = listView?.item?.group?.stable ? reopenAlbum() : runSearch(true);
            refresh.then(() => { $('#scroller').scrollTop = saved.scroll; });
        }
        document.querySelector(`.card[data-key="${CSS.escape(item.key)}"]`)?.focus({ preventScroll: true });
        queueViewportFill();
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
        const presentation = groupPresentationFor(item);
        const cover = item.localThumb ? fileUrl(item.localThumb) : item.thumb;
        const sub = [item.show, countText(item) || groupName(item), folderSeriesBar(item) ? '' : item.author, pickable ? '' : 'click a season to see its episodes'].filter(Boolean).join(' · ');
        bar.replaceChildren(...[
            h('button', { class: 'btn', title: 'Back to the results (Esc)', onclick: () => leavePlaylistView(true) }, icon('back'), 'Back'),
            presentation ? h('span', { class: 'list-cover changeable', style: 'position:relative;overflow:hidden', onclick: e => { if (item.group?.id) coverMenu(e, item); } }, groupArtwork(presentation)) : cover ? h('img', { class: `list-cover${item.group && ['album', 'pack'].includes(item.group.type) ? ' square' : ''}${item.group && item.group.id ? ' changeable' : ''}`, src: cover, alt: '', draggable: 'false', title: item.group && item.group.id ? 'Click (or right-click the card) for Details' : '', onclick: e => { if (item.group && item.group.id) coverMenu(e, item); } }) : null,
            h('div', { class: 'list-head' }, h('div', { class: 'list-title', text: item.show ? cardTitle(item) : listView.title }), h('div', { class: 'list-sub', hidden: presentation?.details === false, text: sub })),
            pickable ? h('button', { class: 'btn', disabled: listView.loading || !state.items.length || !!basket.run, title: `Pick every ${what} shown here`, onclick: pickAllShown }, icon('check'), 'Pick all') : null,
            folder ? null : busy
                ? h('button', { class: 'btn', title: 'Stop downloading the playlist (finished videos stay)', onclick: () => cancelDownload(item.key) }, icon('close'), f != null ? `Stop · ${Math.round(f * 100)}%` : 'Stop')
                : h('button', { class: 'btn primary', title: 'Every video into a folder named after the playlist (ones you have are skipped)', onclick: () => downloadAll(item.key) }, icon('down'), 'Download all')].filter(Boolean));
        bar.hidden = false;
    }

    const folderSeriesBar = item => item.playlist && item.playlist.folder === 'series';

    function pickAllShown() {
        if (basket.run) return;
        if (editMode) {
            const shown = state.items.filter(editEligible);
            for (const item of shown) if (item.group) groupSel.add(item.key);
            setBasket(Sel.addAll(basket.sel, shown.filter(i => !i.group).map(i => i.key))); paintEditBar(); return;
        }
        setBasket(Sel.addAll(basket.sel, state.items.map(i => i.key)));
    }

    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !listView || e.defaultPrevented) return;
        if (!$('#cardMenu').hidden || !$('#player').hidden || document.querySelector('dialog[open]') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
        leavePlaylistView(true);
    });

    function playlistOpts(item) {
        const open = currentPlayerItem() === item && !$('#player').hidden;
        const opts = {};
        if (open && item.kind !== 'audio') opts.mode = $('#pYtMode').value;
        else if (item.ytMode && item.kind !== 'audio') opts.mode = item.ytMode;
        if (open && !$('#pSaveAsRow').hidden) opts.category = $('#pSaveAs').value;
        return opts;
    }

    const CAT_WORD = { music: 'music', sfx: 'a sound effect' };
    const CAT_FOLDER = { music: 'Music', sfx: 'Sound effects' };

    // Music or sound effect, corrected. A downloaded file moves to the right folder unless a
    // Resolve project already uses it (then it stays put, so nothing goes offline).
    async function setCategory(item, category) {
        if (!item || (item.category === 'music') === (category === 'music')) return;
        if (editMode) return serial(async () => {
            try {
                guardDrop();
                const r = await api.setCategory(item.key, category);
                item.category = category;
                await refreshManualView();
                editDone(r.label || `Marked as ${CAT_WORD[category]}`);
            } catch (err) {
                if (err.code === 'STALE') await refreshManualView().catch(() => {});
                toast(err.message, 'err');
            }
        });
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
            if (currentPlayerItem() === item) paintPlayer();
        } catch (e) { toast(e.message, 'err'); }
    }

    // A card's tags (AI ones dashed): the first two, then "+N" (opens Edit tags); a click on a tag shows everything with it.
    const CARD_TAGS = 2;
    function tagRow(item) {
        if (state.site === 'library' || state.site === 'folders' || item.source === 'folders') return null;
        const list = item.aiTags || [];
        if (!list.length || !state.settings.tagsOnCards) return null;
        const chips = list.slice(0, CARD_TAGS).map(t => h('button', {
            class: `tag${t.franchise ? ' franchise' : t.ai ? ' ai' : ''}`, type: 'button', 'data-act': 'tag', 'data-tag': t.name, text: t.name,
            title: t.franchise ? `Franchise: show everything of “${t.name}”` : `${t.ai ? 'Automatic tag' : 'Your tag'}: show everything tagged “${t.name}” (right-click the card to edit)`,
        }));
        if (list.length > CARD_TAGS) chips.push(h('button', {
            class: 'tag more', type: 'button', 'data-act': 'tags-edit', text: `+${list.length - CARD_TAGS}`,
            title: list.slice(CARD_TAGS).map(t => t.name).join(', '),
        }));
        return h('div', { class: 'tags-wrap' }, h('div', { class: 'tags' }, ...chips));
    }

    // New tags for a key (edited by hand): the card shows them right away.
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
        $('#tagsList').replaceChildren(...(list.length ? list.map(t => h('span', { class: `tag${t.franchise ? ' franchise' : t.ai ? ' ai' : ''}`, title: t.franchise ? 'Franchise tag: change it from the card\'s menu' : t.ai ? 'Added automatically' : 'Added by you' }, t.name,
            t.franchise ? null : h('button', { type: 'button', title: `Remove “${t.name}”`, 'aria-label': `Remove ${t.name}`, text: '×', onclick: () => editTags(api.tagRemove(tagsFor.key, t.name)) })))
            : [h('span', { class: 'none', text: 'No tags yet. Add your own.' })]));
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
    // ---------- Folders: your disk (chunks 218, 226): tree with chevrons and pins, clickable path, tiles or list ----------
    const FOLDER_SVG = w => `<svg width="${w}" height="${w}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${w > 20 ? 1 : 1.4}" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.5h4l1.5 1.5H14v6.5H2z"/></svg>`;
    const CHEV_SVG = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 1.5L7 5l-3.5 3.5"/></svg>';
    const PIN_SVG = on => `<svg width="13" height="13" viewBox="0 0 16 16" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M6 2h4l-.6 4 2.1 2.5v1H4.5v-1L6.6 6zM8 9.5V14"/></svg>`;
    const PANEL_SVG = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.6"/><path d="M6 3v10"/></svg>';
    const compact = n => n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n);
    const dkey = p => String(p).replace(/[\\/]+$/, '').toLowerCase();
    const SORT_LABELS = { name: 'Name', files: 'Files', mod: 'Date modified' };
    const NAT = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
    const disk = { path: '', back: [], view: null, filter: '', kb: null, ui: null };
    // What the panel remembers (settings.folderUi): folders left open (null = just the roots), pins, sort, tiles or list, width, rail.
    const diskUi = () => disk.ui || (disk.ui = { open: null, pins: [], sort: 'name', dir: 1, view: 'grid', rail: false, width: 252, pinsHidden: false, ...(state.settings.folderUi || {}) });
    let diskUiTimer;
    const saveDiskUi = () => { clearTimeout(diskUiTimer); diskUiTimer = setTimeout(() => api.saveSettings({ folderUi: diskUi() }).catch(() => {}), 400); };
    // The tree asks these for every row: one lookup table per list, built again when the list is replaced.
    const lookups = new WeakMap(), NONE = [];
    const lookup = (list, of = x => x) => lookups.get(list) || lookups.set(list, new Map(list.map(x => [dkey(of(x)), x]))).get(list);
    const isPinned = p => lookup(diskUi().pins).has(dkey(p));
    const rowOf = p => disk.view && lookup(disk.view.tree, r => r.path).get(dkey(p));
    const isOpenDir = p => lookup(diskUi().open || NONE).has(dkey(p));
    // Open folders that are gone leave the saved list. Only under a folder that still lists subfolders: an unplugged drive lists none.
    function forgetGoneFolders() {
        const u = diskUi();
        if (!u.open || disk.filter.trim()) return;
        const gone = p => {
            if (rowOf(p)) return false;
            for (let k = dkey(p), i; (i = Math.max(k.lastIndexOf('\\'), k.lastIndexOf('/'))) > 0;) {
                k = k.slice(0, i);
                const r = rowOf(k);
                if (r && !r.group && r.kids) return true;
            }
            return false;
        };
        const open = u.open.filter(p => !gone(p));
        if (open.length < u.open.length) { u.open = open; saveDiskUi(); }
    }
    function setOpen(paths, on) {
        const u = diskUi(), keys = new Set(paths.map(dkey));
        u.open = [...(u.open || []).filter(x => !keys.has(dkey(x))), ...(on ? paths : [])];
        saveDiskUi();
    }
    const below = p => (disk.view ? disk.view.tree : []).filter(r => dkey(r.path).startsWith(`${dkey(p)}\\`) || dkey(r.path).startsWith(`${dkey(p)}/`));
    function togglePin(p) {
        const u = diskUi(), on = isPinned(p);
        u.pins = on ? u.pins.filter(x => dkey(x) !== dkey(p)) : [...u.pins, p];
        saveDiskUi(); paintDiskChrome();
        if (!on) toast(`Pinned “${(rowOf(p) || { name: p }).name}” to the top`);
    }
    function openFolder(path, { push = true } = {}) {
        if (push && disk.path && path !== disk.path) disk.back.push(disk.path);
        disk.path = path;
        runSearch(true);
    }
    const fmtDay = ms => ms ? new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
    function fmtDiskSize(bytes) {
        if (!Number.isFinite(bytes)) return '–';
        for (const [unit, scale] of [['TB', 1e12], ['GB', 1e9], ['MB', 1e6], ['KB', 1e3]]) {
            if (bytes >= scale) return `${(bytes / scale).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${unit}`;
        }
        return `${bytes} B`;
    }
    // Subfolders / files in the chosen order (name, files below, date), either way.
    function sortedSubs(subs) {
        const { sort, dir } = diskUi(), by = { name: (a, b) => NAT(a.name, b.name), files: (a, b) => (a.files ?? -1) - (b.files ?? -1), mod: (a, b) => (a.mtime || 0) - (b.mtime || 0) }[sort];
        return [...subs].sort((a, b) => by(a, b) * dir || NAT(a.name, b.name));
    }
    function sortedFiles(files) {
        const { sort, dir } = diskUi();
        return sort === 'mod' ? [...files].sort((a, b) => ((a.mtime || 0) - (b.mtime || 0)) * dir) : dir < 0 ? [...files].reverse() : files; // by name (Files has no count per file)
    }
    function tileHtml(d) {
        const pin = isPinned(d.path);
        return `<div class="ft" role="button" tabindex="0" data-path="${esc(d.path)}" aria-label="Open folder ${esc(d.name)}"><span class="fi">${FOLDER_SVG(18)}</span><span class="tx"><span class="n">${esc(d.name)}</span><span class="s">${d.files == null ? 'folder' : d.files === 1 ? '1 file' : d.files ? `${compact(d.files)} files` : 'empty'}${d.folders ? ` · ${plural(d.folders, 'folder')}` : ''}</span></span><button type="button" class="pin${pin ? ' is' : ''}" data-pin aria-label="${pin ? 'Unpin' : 'Pin'} ${esc(d.name)}" title="${pin ? 'Unpin' : 'Pin to top'}">${PIN_SVG(pin)}</button></div>`;
    }
    function folderRowHtml(d) {
        const pin = isPinned(d.path);
        return `<div class="fr" data-path="${esc(d.path)}" tabindex="0"><span class="ico">${FOLDER_SVG(16)}</span><span class="trunc">${esc(d.name)}</span><span class="num">${d.folders || '–'}</span><span class="num">${d.files == null ? '–' : compact(d.files)}</span><span class="num l">${fmtDay(d.mtime)}</span><button type="button" class="pin${pin ? ' is' : ''}" data-pin aria-label="${pin ? 'Unpin' : 'Pin'} ${esc(d.name)}">${PIN_SVG(pin)}</button></div>`;
    }
    function fileRowHtml(f) {
        const thumb = f.localThumb ? fileUrl(f.localThumb) : f.thumb;
        const picture = thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy">` : f.kind !== 'audio' ? '<img class="pending" alt="">' : '';
        return `<div class="fr file${basket.items.has(f.key) ? ' picked' : ''}" data-key="${esc(f.key)}" tabindex="0"><span class="th">${picture}<button type="button" class="tick" data-tick tabindex="-1" aria-label="Pick ${esc(f.title || f.name || '')}" title="Pick (or Ctrl-click the row; Shift-click: a range)"><svg class="ico" aria-hidden="true"><use href="#i-check"/></svg></button></span><span class="trunc" title="${esc(f.title || f.name || '')}">${esc(f.title || f.name || '')}</span><span class="num l">${esc(f.kind || '')}${f.duration ? ` · ${fmtDuration(f.duration, f.kind)}` : ''}</span><span class="num">${fmtDiskSize(f.bytes)}</span><span class="num l">${fmtDay(f.mtime)}</span><span></span></div>`;
    }
    // The loaded files of the open folder: the first page(s) in the chosen order. The listing is whole; the panel shows 120 more per page.
    const diskShown = () => sortedFiles(disk.view.files).slice(0, StockLoadMore.diskPage(disk.view.files.length, state.page).to);
    // The open folder's header (clickable path, counts, Pin) and, above the cards, its subfolders (in the list view its files too).
    function paintDiskTop() {
        const v = disk.view, top = $('#diskTop'), u = diskUi();
        top.hidden = state.site !== 'disk' || !v || !v.path;
        if (top.hidden) return;
        const parts = v.crumb, pin = isPinned(v.path);
        const path = parts.map((c, i) => `${i ? '<span class="sep">›</span>' : ''}${i === parts.length - 1 ? `<h2>${esc(c.name)}</h2>` : `<button type="button" data-path="${esc(c.path)}" title="${esc(c.path)}">${esc(c.name)}</button>`}`).join('');
        const meta = v.searched ? '' : `${v.subs.length ? `${plural(v.subs.length, 'folder')} · ` : ''}${plural(v.total, 'file')}`;
        const subs = v.searched ? [] : sortedSubs(v.subs), list = u.view === 'list';
        const head = `<div class="fhead"><div class="path" aria-label="Folder path">${path}</div><span class="meta">${meta}</span><span class="grow"></span><button type="button" class="btn sm" data-pin aria-pressed="${pin}">${PIN_SVG(pin)} ${pin ? 'Pinned' : 'Pin folder'}</button></div>`;
        const label = t => `<p class="sh">${t}</p>`;
        const folders = !subs.length ? '' : label('Folders in here') + (list
            ? `<div class="flist"><div class="fr h"><span></span><span>Name</span><span class="num">Folders</span><span class="num">Files</span><span class="num l">Modified</span><span></span></div>${subs.map(folderRowHtml).join('')}</div>`
            : `<div class="fgrid">${subs.map(tileHtml).join('')}</div>`);
        const files = list && v.files.length ? label(subs.length ? 'Files directly in this folder' : 'Files') + `<div class="flist"><div class="fr h file"><span></span><span>Name</span><span class="num l">Type</span><span class="num">Size</span><span class="num l">Modified</span><span></span></div>${diskShown().map(fileRowHtml).join('')}</div>` : '';
        top.querySelectorAll('.fr.file').forEach(row => thumbObserver.unobserve(row));
        top.innerHTML = head + folders + files;
        top.querySelectorAll('.fr.file:has(img.pending)').forEach(row => thumbObserver.observe(row));
    }
    // Rows the tree shows: every folder whose parents are open; a filter shows the matches and the folders above them.
    function visibleRows() {
        const v = disk.view;
        if (!v) return [];
        const q = disk.filter.trim().toLowerCase();
        if (q) {
            const by = new Map(v.tree.map(r => [dkey(r.path), r])), hit = new Set();
            for (const r of v.tree) if (r.name.toLowerCase().includes(q)) for (let x = r; x; x = x.parent && by.get(dkey(x.parent))) hit.add(dkey(x.path));
            return v.tree.filter(r => hit.has(dkey(r.path)));
        }
        const out = []; let hide = Infinity;
        for (const r of v.tree) {
            if (r.depth > hide) continue;
            hide = isOpenDir(r.path) ? Infinity : r.depth;
            out.push(r);
        }
        return out;
    }
    function treeRowHtml(r, i) {
        const on = dkey(r.path) === dkey(disk.path), q = !!disk.filter.trim(), open = q || isOpenDir(r.path), pin = isPinned(r.path);
        return `<div class="ti${r.depth ? '' : ' root'}${r.group ? ' group' : ''}${on ? ' on' : ''}${r.empty ? ' empty' : ''}${disk.kb === i ? ' kb' : ''}" role="treeitem" aria-level="${r.depth + 1}"${r.kids ? ` aria-expanded="${open}"` : ''} aria-selected="${on}" data-path="${esc(r.path)}" style="--pad:${6 + r.depth * 22}px" title="${esc(r.path)}"><button type="button" class="chev${r.kids ? (open ? ' open' : '') : ' none'}" data-chev tabindex="-1" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(r.name)}">${CHEV_SVG}</button><span class="ico">${FOLDER_SVG(15)}</span><span class="nm">${esc(r.name)}${r.added ? '<small title="Also added on its own in Settings. Listed once, here.">· also added</small>' : ''}</span>${r.empty ? '<span class="tag">empty</span>' : `<span class="cnt">${compact(r.count)}</span>`}${r.group ? '' : `<button type="button" class="pin${pin ? ' is' : ''}" data-pin tabindex="-1" aria-label="${pin ? 'Unpin' : 'Pin'} ${esc(r.name)}" title="${pin ? 'Unpin' : 'Pin to top'}">${PIN_SVG(pin)}</button>`}</div>`;
    }
    // Only the scrolling part (the filter box keeps its focus while you type).
    function paintTreeRows() {
        const v = disk.view, box = $('#diskTree .t-scroll');
        if (!box) return;
        const u = diskUi(), rows = visibleRows(), pins = u.pins.map(rowOf).filter(Boolean);
        const pinRow = r => { const up = r.parent && rowOf(r.parent); return `<div class="ti${dkey(r.path) === dkey(disk.path) ? ' on' : ''}" data-path="${esc(r.path)}" style="--pad:6px" title="${esc(r.path)}"><span class="ico">${FOLDER_SVG(15)}</span><span class="nm">${esc(r.name)}${up ? `<small>${esc(up.name)}</small>` : ''}</span><button type="button" class="pin is" data-pin tabindex="-1" aria-label="Unpin ${esc(r.name)}" title="Unpin">${PIN_SVG(true)}</button></div>`; };
        box.innerHTML = (pins.length ? `<div class="sec"><span>Pinned</span><i class="ln"></i><button type="button" data-act="secPins">${u.pinsHidden ? 'Show' : 'Hide'}</button></div>${u.pinsHidden ? '' : pins.map(pinRow).join('')}`
            : '')
            + '<div class="sec"><span>Your folders</span><i class="ln"></i><button type="button" data-act="expandAll">Expand all</button></div>'
            + (rows.length ? rows.map(treeRowHtml).join('') : `<div class="hint">${v && v.tree.length ? `No folder named “${esc(disk.filter)}”.` : 'No folders added yet.'}</div>`);
    }
    function paintTree() {
        const v = disk.view, t = $('#diskTree'), u = diskUi();
        t.classList.toggle('rail', u.rail);
        t.style.setProperty('--sw', `${u.width}px`);
        if (u.rail) {
            const pins = u.pins.map(rowOf).filter(Boolean), roots = (v ? v.tree : []).filter(r => !r.group && (!r.depth || (r.depth === 1 && (rowOf(r.parent) || {}).group)));
            const ico = r => `<div class="ti${dkey(r.path) === dkey(disk.path) ? ' on' : ''}" data-path="${esc(r.path)}" title="${esc(r.name)}"><span class="ico">${FOLDER_SVG(16)}</span></div>`;
            t.innerHTML = `<div class="t-head"><button type="button" class="ib" data-act="rail" title="Show folder panel" aria-label="Show folder panel">${PANEL_SVG}</button></div><div class="t-scroll">${pins.map(ico).join('')}${pins.length ? '<hr>' : ''}${roots.map(ico).join('')}</div>`;
            return;
        }
        const had = t.contains(document.activeElement) ? (document.activeElement.id === 'diskFilter' ? '#diskFilter' : '.t-scroll') : '';
        t.innerHTML = `<div class="t-head"><label class="t-filter"><input id="diskFilter" placeholder="Filter folders" value="${esc(disk.filter)}" aria-label="Filter folders" autocomplete="off"></label>
            <button type="button" class="ib" data-act="collapseAll" title="Collapse / expand all" aria-label="Collapse or expand all"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4-3 4 3M4 10l4 3 4-3"/></svg></button>
            <button type="button" class="ib" data-act="rail" title="Shrink the folder panel to a rail" aria-label="Collapse panel">${PANEL_SVG}</button></div>
            <div class="t-scroll" role="tree" aria-label="Folders" tabindex="0"></div>
            <div class="t-foot"><span>${v ? plural(v.tree.filter(r => !r.depth).length, 'location') : ''}</span><span class="grow"></span><button type="button" class="btn ghost sm" data-act="add" title="Add a folder in Settings">+ Add folder</button></div>
            <div class="rz" role="separator" aria-orientation="vertical" aria-label="Resize folder panel"></div>`;
        paintTreeRows();
        if (had) t.querySelector(had)?.focus(); // Enter / P repaint the tree; arrow keys keep working
    }
    // The bar parts that follow the open folder: back, up, sort, view, tree. Called from syncControls and after a listing.
    function paintDiskChrome() {
        const on = state.site === 'disk';
        $('#diskNav').hidden = !on; $('#diskSort').hidden = !on; $('#diskView').hidden = !on; $('#diskTree').hidden = !on; $('#sizeBtn').parentElement.hidden = on; $('#scroller').toggleAttribute('data-disk', on);
        if (!on) { $('#diskTop').hidden = true; return; }
        const v = disk.view, u = diskUi();
        $('#diskBack').disabled = !disk.back.length;
        $('#diskUp').disabled = !(v && v.up);
        $('#diskSort').textContent = `Sort: ${SORT_LABELS[u.sort]} ${u.dir > 0 ? '↑' : '↓'}`;
        $('#diskView').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.mode === u.view));
        paintTree();
        paintDiskTop();
    }
    async function paintDisk(req, more = false, reset = false) {
        let v;
        if (more) { // the next page of the folder already read: no new listing
            v = disk.view; state.loading = false;
            const pg = StockLoadMore.diskPage(v.files.length, state.page), u = diskUi(), list = u.view === 'list';
            state.items = diskShown(); state.keys = new Set(state.items.map(f => f.key)); state.hasMore = pg.hasMore;
            if (list) paintDiskTop(); else $('#grid').append(...state.items.slice(pg.from).map(f => cardFor(f)));
            $('#moreBtn').hidden = !state.hasMore; watchMore($('#moreBtn'));
            return;
        }
        const calls = diskCalls(), gen = readyGen;
        const hit = reset ? takeReady('folders', calls)?.[0] : null;
        if (hit) markReady();
        try { v = hit || await calls[0].run(); }
        catch (err) { if (req === state.reqId) { state.loading = false; $('#grid').replaceChildren(); showEmpty('Could not read the folders', err.message); } return; }
        if (req !== state.reqId) return;
        state.loading = false;
        disk.view = v; disk.path = v.path; disk.kb = null;
        paintStar();
        // Kept under the folder that was opened: that is what the next visit asks for.
        if (!hit && gen === readyGen) keepPage('folders', [answerOf({ name: 'disk', args: { ...calls[0].args, path: v.path } }, structuredClone(v))]);
        forgetGoneFolders();
        const u = diskUi();
        if (!u.open) u.open = v.tree.filter(r => !r.depth).map(r => r.path);
        // Opening a folder opens the folders above it.
        for (let r = rowOf(v.path); r && r.parent; r = rowOf(r.parent)) if (!isOpenDir(r.parent)) setOpen([r.parent], true);
        state.items = diskShown(); state.keys = new Set(state.items.map(f => f.key)); state.hasMore = StockLoadMore.diskPage(v.files.length, state.page).hasMore;
        $('#moreBtn').hidden = !state.hasMore;
        // The list view shows the files as rows in #diskTop, including search results.
        $('#grid').replaceChildren(...(u.view === 'list' ? [] : state.items.map(f => cardFor(f))));
        const here = v.crumb.length ? v.crumb[v.crumb.length - 1].name : 'this folder';
        $('#resultInfo').replaceChildren(v.searched ? (v.matches > v.files.length ? `${v.files.length} of ${v.matches} matches in ${here} and below — refine search` : `${v.files.length} ${v.files.length === 1 ? 'match' : 'matches'} in ${here} and below`) : `${plural(v.subs.length, 'folder')} · ${plural(v.total, 'file')}`);
        $('#empty').hidden = true;
        if (!v.tree.length) showEmpty('No folders added yet', 'Add one in Settings › Library.');
        else if (v.searched && !v.files.length) showEmpty(`Nothing in ${here} matches “${state.query}”`, 'Clear the search to see the folder again.');
        else if (!v.files.length && v.hidden) showEmpty(`No ${state.collKind === 'audio' ? 'sounds' : KIND_LABEL[state.collKind]} directly in this folder`, `${plural(v.hidden, 'file')} of another type ${v.hidden === 1 ? 'is' : 'are'} hidden.`,
            h('button', { class: 'btn', text: 'Show all', onclick: () => $('#kindChips [data-kind="all"]').click() }));
        else if (!v.subs.length && !v.files.length) showEmpty('This folder is empty', '');
        paintDiskChrome();
        paintLegend();
        paintLibView();
        if (hit) { showReadyPics(); revalidate('folders', pageSig([hit]), req); }
        if (reset) prepareScopes();
    }
    const repaintDisk = () => { if (disk.view) paintDisk(state.reqId); };
    function diskFolderMenu(e, dir) {
        e.preventDefault();
        const roots = state.settings.localFolders || [], root = roots.find(x => dkey(x) === dkey(dir)), r = rowOf(dir), pin = isPinned(dir), open = isOpenDir(dir);
        showMenu(e, mi('Open', () => openFolder(dir)),
            mi(pin ? 'Unpin from top' : 'Pin to top', () => togglePin(dir), { k: 'P' }), h('div', { class: 'msep' }),
            r && r.kids ? mi(open ? 'Collapse' : 'Expand', () => { setOpen([dir], !open); paintTreeRows(); }, { k: open ? '←' : '→' }) : null,
            r && r.kids ? mi('Expand all below', () => { setOpen([dir, ...below(dir).filter(x => x.kids).map(x => x.path)], true); paintTreeRows(); }) : null,
            r && r.kids ? mi('Collapse all below', () => { setOpen([dir, ...below(dir).map(x => x.path)], false); paintTreeRows(); }) : null,
            h('div', { class: 'msep' }),
            mi('Search in this folder', () => { if (dkey(dir) !== dkey(disk.path)) openFolder(dir); $('#q').focus(); }),
            mi('Open in Explorer', () => api.openFolder(dir).catch(err => toast(err.message, 'err'))),
            mi('Copy path', () => api.copyText(dir).then(() => toast('Path copied'), () => toast('Could not copy'))),
            root ? h('div', { class: 'msep' }) : null,
            root ? mi('Remove from Stock Browser', async () => {
                try {
                    const types = { ...(state.settings.folderTypes || {}) };
                    delete types[root];
                    state.settings = await api.saveSettings({ localFolders: roots.filter(x => x !== root), folderTypes: types });
                    runSearch(true);
                } catch (err) { toast(err.message, 'err'); }
            }, { danger: true }) : null);
    }
    const dirOf = el => { const b = el.closest('[data-path]'); return b ? b.dataset.path : ''; };
    $('#diskTree').addEventListener('click', e => {
        const t = e.target, row = t.closest('.ti[data-path]');
        if (t.closest('[data-chev]') && row) { const p = row.dataset.path; setOpen([p], !isOpenDir(p)); disk.kb = null; paintTreeRows(); return; }
        if (t.closest('[data-pin]') && row) return togglePin(row.dataset.path);
        const act = t.closest('[data-act]');
        if (act) {
            const u = diskUi(), v = disk.view, k = act.dataset.act;
            if (k === 'rail') { u.rail = !u.rail; saveDiskUi(); paintTree(); }
            else if (k === 'collapseAll') {
                const keep = []; // the open folder's ancestors stay open so it stays visible
                for (let r = rowOf(disk.path); r && r.parent; r = rowOf(r.parent)) keep.push(r.parent);
                if (v.tree.every(r => !r.kids || keep.includes(r.path) || !isOpenDir(r.path))) setOpen(v.tree.filter(r => r.kids).map(r => r.path), true); // already collapsed: expand
                else { u.open = keep; saveDiskUi(); }
                paintTreeRows();
            }
            else if (k === 'expandAll') { setOpen(v.tree.filter(r => r.kids).map(r => r.path), true); paintTreeRows(); }
            else if (k === 'secPins') { u.pinsHidden = !u.pinsHidden; saveDiskUi(); paintTreeRows(); }
            else if (k === 'add') openSettings('library');
            return;
        }
        const g = row && rowOf(row.dataset.path);
        if (g && g.group) { setOpen([g.path], !isOpenDir(g.path)); paintTreeRows(); } else if (row) openFolder(row.dataset.path);
    });
    $('#diskTree').addEventListener('dblclick', e => {
        const row = e.target.closest('.ti[data-path]'), r = row && rowOf(row.dataset.path);
        if (r && r.kids && !e.target.closest('[data-pin], [data-chev]')) { setOpen([r.path], !isOpenDir(r.path)); paintTreeRows(); }
    });
    $('#diskTree').addEventListener('contextmenu', e => { const row = e.target.closest('.ti[data-path]:not(.group)'); if (row) diskFolderMenu(e, row.dataset.path); });
    $('#diskTree').addEventListener('input', e => { if (e.target.id === 'diskFilter') { disk.filter = e.target.value; disk.kb = null; paintTreeRows(); } });
    // Keyboard in the tree: arrows move and open/close, Enter opens, P pins, * opens everything below.
    $('#diskTree').addEventListener('keydown', e => {
        if (e.target.id === 'diskFilter') { if (e.key === 'Escape' && disk.filter) { disk.filter = ''; e.target.value = ''; paintTreeRows(); } return; }
        if (!e.target.closest('.t-scroll')) return;
        const rows = visibleRows(), i = disk.kb != null ? disk.kb : Math.max(0, rows.findIndex(r => dkey(r.path) === dkey(disk.path))), r = rows[i];
        if (!r || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'p', 'P', '*'].includes(e.key)) return;
        e.preventDefault();
        if (e.key === 'ArrowDown') disk.kb = Math.min(rows.length - 1, i + 1);
        else if (e.key === 'ArrowUp') disk.kb = Math.max(0, i - 1);
        else if (e.key === 'ArrowRight') { if (r.kids && !isOpenDir(r.path)) setOpen([r.path], true); else if (r.kids) disk.kb = i + 1; }
        else if (e.key === 'ArrowLeft') { if (r.kids && isOpenDir(r.path)) setOpen([r.path], false); else if (r.parent) disk.kb = rows.findIndex(x => dkey(x.path) === dkey(r.parent)); }
        else if (e.key === 'Enter') { if (!r.group) return openFolder(r.path); setOpen([r.path], !isOpenDir(r.path)); }
        else if (e.key === '*') setOpen([r.path, ...below(r.path).filter(x => x.kids).map(x => x.path)], true);
        else if (r.group) return;
        else return togglePin(r.path);
        paintTreeRows();
        $('#diskTree .ti.kb')?.scrollIntoView({ block: 'nearest' });
    });
    // Drag the panel's right edge (200-420 px).
    $('#diskTree').addEventListener('mousedown', e => {
        const z = e.target.closest('.rz');
        if (!z) return;
        e.preventDefault();
        const u = diskUi(), x0 = e.clientX, w0 = u.width;
        z.classList.add('drag');
        const move = ev => { u.width = Math.max(200, Math.min(420, w0 + ev.clientX - x0)); $('#diskTree').style.setProperty('--sw', `${u.width}px`); };
        const up = () => { z.classList.remove('drag'); removeEventListener('mousemove', move); removeEventListener('mouseup', up); saveDiskUi(); };
        addEventListener('mousemove', move); addEventListener('mouseup', up);
    });
    // A file row works like a card: a click opens it, Ctrl / Shift-click or the tick picks (Sel.intent).
    function fileRowAct(e, key) {
        const mods = !basket.run && Sel.intent(basket.sel, { ctrl: e.ctrlKey || e.metaKey || !!e.target.closest('[data-tick]'), shift: e.shiftKey });
        if (mods) pick(key, mods); else openPlayer(key);
    }
    // The open folder's header, tiles and list rows.
    $('#diskTop').addEventListener('click', e => {
        const t = e.target;
        if (t.closest('[data-pin]')) { const row = t.closest('[data-path]'); return togglePin(row ? row.dataset.path : disk.path); }
        const file = t.closest('.fr.file[data-key]');
        if (file) return fileRowAct(e, file.dataset.key);
        const p = dirOf(t);
        if (p) openFolder(p);
    });
    $('#diskTop').addEventListener('keydown', e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        if (e.target.closest('button')) return; // the pin and the path buttons do their own click
        e.preventDefault();
        const file = e.target.closest('.fr.file[data-key]');
        if (file) { if (e.ctrlKey || e.metaKey) pick(file.dataset.key, { ctrl: true }); else openPlayer(file.dataset.key); } else if (e.target.closest('.ft, .fr')) openFolder(dirOf(e.target));
    });
    $('#diskTop').addEventListener('contextmenu', e => {
        const file = e.target.closest('.fr.file[data-key]');
        if (file) { e.preventDefault(); return openCardMenu(e, itemByKey(file.dataset.key)); }
        const p = e.target.closest('.ft, .fr') ? dirOf(e.target) : '';
        if (p) diskFolderMenu(e, p);
    });
    $('#diskBack').addEventListener('click', () => { if (disk.back.length) openFolder(disk.back.pop(), { push: false }); });
    $('#diskUp').addEventListener('click', () => { if (disk.view && disk.view.up) openFolder(disk.view.up); });
    $('#diskView').addEventListener('click', e => {
        const b = e.target.closest('[data-mode]');
        if (!b || diskUi().view === b.dataset.mode) return;
        diskUi().view = b.dataset.mode; saveDiskUi(); repaintDisk();
    });
    $('#diskSort').addEventListener('click', e => {
        const u = diskUi(), pick = s => () => { if (u.sort === s) u.dir *= -1; else { u.sort = s; u.dir = 1; } saveDiskUi(); repaintDisk(); };
        const r = e.currentTarget.getBoundingClientRect();
        showMenu({ clientX: r.left, clientY: r.bottom + 4 },
            ...Object.entries(SORT_LABELS).map(([s, label]) => mi(label, pick(s), { checked: u.sort === s })), h('div', { class: 'msep' }),
            mi(u.dir > 0 ? 'Descending' : 'Ascending', () => { u.dir *= -1; saveDiskUi(); repaintDisk(); }));
    });
    function diskMenu(e, item) {
        const connected = state.resolve.connected, why = connected ? undefined : 'Open this panel from Resolve to add to the timeline';
        showMenu(e, mi('Add to timeline', () => doAction('add', item.key), { k: 'Enter', disabled: !connected, title: why }), mi('Media Pool only', () => doAction('import', item.key), { disabled: !connected, title: why }),
            h('div', { class: 'msep' }), mi('Find similar', () => findSimilar(item)),
            mi('Open in Explorer', () => api.showInFolder(item.key).catch(err => toast(err.message, 'err'))),
            mi('Copy path', () => api.copyText(item.path || item.key).then(() => toast('Path copied'), () => toast('Could not copy'))), h('div', { class: 'msep' }),
            mi('Add to collections', null, { sub: collectionMenuItems(item).slice(1) }));
    }

    function findSimilar(item) {
        const q = Similar.similarQuery(item);
        if (!q) { toast('Nothing to compare this with.'); return; }
        if (!$('#player').hidden) closePlayer();
        $('#q').value = q;
        if (q !== state.query) { state.query = q; beginSearchSession(); }
        runSearch(true);
    }

    function openCardMenu(e, item) {
        if (state.site === 'disk') return diskMenu(e, item);
        const music = item.category === 'music';
        const thisIs = (cat, label) => mi(label, () => setCategory(item, cat), { checked: (cat === 'music') === music });
        const connected = state.resolve.connected, why = connected ? undefined : 'Open this panel from Resolve to add to the timeline';
        const inPanel = item.kind === 'audio' && !item.playlist && e.target?.closest?.('#albumPanel');
        // Swap clip (only with its switch on): the grey reason shows as the tooltip.
        const swap = state.settings.swapClip ? mi('Swap clip', () => swapClip(item.key), { disabled: !!swapWhy(item), title: swapWhy(item) || undefined }) : null;
        const download = item.source === 'folders' ? null : mi('Download only', () => doAction('download', item.key), { disabled: !!item.downloaded, title: item.downloaded ? 'Already in your library' : undefined });
        const put = inPanel ? [mi('Add to timeline', () => doAction('add', item.key), { k: 'Enter', disabled: !connected, title: why }), swap, mi('Media Pool only', () => doAction('import', item.key), { disabled: !connected, title: why }), download,
            mi('Clear In and Out', () => setMark(item, null), { k: 'Alt+X' }), h('div', { class: 'msep' }), mi('This is…', null, { sub: [thisIs('sfx', 'A sound effect'), thisIs('music', 'Music')] }), h('div', { class: 'msep' })]
            : item.kind === 'audio' ? [swap, mi('This is…', null, { sub: [thisIs('sfx', 'A sound effect'), thisIs('music', 'Music')] }), h('div', { class: 'msep' })]
            : [mi('Add to timeline', () => doAction('add', item.key), { k: 'Enter', disabled: !connected, title: why }), swap, mi('Media Pool only', () => doAction('import', item.key), { disabled: !connected, title: why }), download, h('div', { class: 'msep' })];
        const tagItem = mi('Edit tags…', () => openTags(item));
        const similar = item.playlist ? null : mi('Find similar', () => findSimilar(item));
        const site = item.gif && item.pageUrl ? mi('Open page', () => api.openExternal(item.pageUrl))
            : item.key && item.downloaded ? mi('Open in Explorer', () => api.showInFolder(item.key).catch(err => toast(err.message, 'err'))) : null;
        showMenu(e, ...put, tagItem, similar, site, h('div', { class: 'msep' }),
            mi('Add to collections', null, { sub: collectionMenuItems(item).slice(1) }));
    }

    // Right-click on a YouTube playlist card: open it or download it all, in the way chosen here (kept on the card).
    function playlistMenu(e, item) {
        const cur = item.ytMode || state.settings.youtubeMode || 'av';
        const mode = (v, label) => mi(label, () => { item.ytMode = v; }, { checked: cur === v });
        showMenu(e, mi('Open playlist', () => openPlaylistView(item.key), { k: 'Enter' }),
            isMusicAlbum(item) ? mi('Random songs', () => openRandomAlbumSongs(item)) : null, mi('Download all', () => downloadAll(item.key, playlistOpts(item))),
            ...(item.kind === 'audio' ? [] : [h('div', { class: 'msep' }), h('div', { class: 'mh', text: 'Download as' }), mode('av', 'Video and audio'), mode('video', 'Only video'), mode('audio', 'Only audio')]));
    }

    const nextDiscLabel = it => `${it.kind === 'audio' ? 'Disc' : 'Part'} ${state.items.slice(0, Math.max(0, state.items.indexOf(it))).filter(x => x.divider).length + (state.items[0] && state.items[0].divider ? 1 : 2)}`;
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
        const initialSaveTo = state.settings.convertSaveTo === 'beside' ? 'beside' : 'library';
        const chosen = { mode: ['av', 'video', 'audio'].includes(mode0) ? mode0 : 'av', format: preset, values: {}, saveTo: initialSaveTo };
        const kindNow = () => (item.kind === 'audio' || chosen.mode === 'audio' ? 'audio' : 'video');
        const seg = (name, choices, value, onpick) => h('div', { class: 'cv-row' }, h('span', { class: 'lab', text: name }),
            h('div', { class: 'seg', role: 'radiogroup', 'aria-label': name }, ...choices.map(([v, label]) =>
                h('button', { type: 'button', role: 'radio', 'aria-checked': String(String(v) === String(value)), class: String(v) === String(value) ? 'on' : '', 'data-value': String(v), text: O.shortLabel(label), onclick: () => onpick(v) }))));
        const siteOf = SITE_LABEL[item.source] || item.source || '';
        const facts = [siteOf, item.width && item.height ? `${item.width} × ${item.height}` : '', item.fps ? `${Math.round(item.fps)} fps` : '', item.format && item.kind === 'audio' ? String(item.format).toUpperCase() : '', item.duration ? fmtDuration(item.duration, item.kind) : ''].filter(Boolean).join(' · ');
        $('#convertKind').textContent = kindNow() === 'audio' && item.kind === 'audio' ? 'Sound' : 'Video';
        const paint = () => {
            const formats = O.formatsFor(kindNow());
            if (!formats.some(f => f[0] === chosen.format)) chosen.format = formats[0][0];
            const thumb = item.localThumb ? fileUrl(item.localThumb) : item.thumb;
            const rows = [h('div', { class: 'cv-clip' }, thumb ? h('img', { class: 'thumb cv-thumb', src: thumb, alt: '', draggable: 'false' }) : null,
                h('div', { class: 'grow' }, h('div', { class: 'trunc cv-title', text: item.title }), h('div', { class: 't3 trunc cv-facts', text: facts })))];
            if (sound) rows.push(seg('Add', [['av', 'Video and audio'], ['video', 'Only video'], ['audio', 'Only audio']], chosen.mode, v => { chosen.mode = v; paint(); }));
            rows.push(seg('Format', formats.map(f => [f[0], f[1]]), chosen.format, v => { chosen.format = v; paint(); }));
            for (const k of O.fieldsFor(chosen.format)) {
                const f = O.FIELDS[k];
                rows.push(seg(f.label, f.choices, chosen.values[k] === undefined ? f.def : chosen.values[k], v => { chosen.values[k] = v; paint(); }));
            }
            const beside = chosen.saveTo === 'beside';
            const toggle = h('button', { type: 'button', class: `toggle${beside ? ' on' : ''}`, role: 'switch', 'aria-checked': String(beside), 'aria-label': 'Save next to the original file',
                onclick: () => { chosen.saveTo = beside ? 'library' : 'beside'; paint(); } });
            rows.push(h('div', { class: 'row cv-save' }, toggle, h('span', { class: 'grow', text: 'Save next to the original file' })));
            const folder = (item.path || item.file || '').split(/[\/]/).slice(-2, -1)[0];
            rows.push(h('div', { class: 'cv-out' }, icon('folder'), h('span', { class: 'trunc', text: O.outputLine({ saveTo: chosen.saveTo, title: item.title, format: chosen.format, folder }) })));
            body.replaceChildren(...rows);
        };
        paint();
        $('#convertGo').disabled = false;
        $('#convertCancel').onclick = () => dlg.close();
        $('#convertForm').onsubmit = async e => {
            e.preventDefault();
            const base = baseOpts();
            if (base === null) return;
            const settings = {};
            for (const k of O.fieldsFor(chosen.format)) settings[k] = chosen.values[k] === undefined ? O.FIELDS[k].def : chosen.values[k];
            $('#convertGo').disabled = true;
            dlg.close();
            if (chosen.saveTo !== initialSaveTo) {
                try { await api.saveSettings({ convertSaveTo: chosen.saveTo }); }
                catch (err) { toast(err.message, 'err'); return; }
                state.settings.convertSaveTo = chosen.saveTo;
            }
            doAction('add', item.key, { ...base, ...(sound ? { mode: chosen.mode } : {}), convert: chosen.format, convertOptions: settings });
        };
        stopHover();
        player.pausePlayback();
        dlg.showModal();
    }

    // Right-click on "Add to timeline". baseOpts: the player's other choices (a part), or {} on cards;
    // returns null when they don't make sense (the player says why).
    function openAddMenu(e, item, baseOpts) {
        const add = (label, extra, k) => mi(label, () => {
            const opts = baseOpts();
            if (opts !== null) doAction('add', item.key, { ...opts, ...extra });
        }, { k });
        showMenu(e, h('div', { class: 'mh', text: 'Add to timeline' }),
            ...(hasSound(item) ? [add('Video and audio', { mode: 'av' }), add('Only video', { mode: 'video' }, 'Shift'), add('Only audio', { mode: 'audio' }, 'Alt'), h('div', { class: 'msep' })] : []),
            canConvert(item) ? mi('Convert to…', () => openConvertDialog(item, baseOpts)) : null);
    }

    async function coverMenu(e, item) {
        if (!item || (!item.group && !isMusicAlbum(item))) return;
        e.stopPropagation();
        showMenu(e, isMusicAlbum(item) ? mi('Random songs', () => openRandomAlbumSongs(item)) : null,
            item.group ? mi('Details…', () => { closeCardMenu(); editDialogs.openDetailsDialog(item); }, { k: keyOf('edit.details') }) : null,
            item.group && canRandomize() ? mi('Custom Randomizer', () => { closeCardMenu(); openRandomizer(item); }) : null,
            h('div', { class: 'msep' }),
            state.site === 'folders' ? mi('Edit library…', () => setEditMode(true), { k: keyOf('organization.edit') }) : null);
    }

    async function refreshEditActions() {
        const choices = await api.groupEditChoices().catch(() => null);
        groupCanUndo = !!choices?.canUndo;
        libraryOverview = await api.organizationOverview().catch(() => null);
        paintEmptyTabs();
    }
    let libraryOverview = null, groupCanUndo = false;
    // A library tab with nothing in it. merged: kinds without a tab of their own whose files show under this one.
    const emptyTab = (divisions, kind, merged = []) => {
        const own = kind === 'audio' ? 'sfx' : kind;
        return ![own, ...merged].some(d => divisions[d]?.some(g => g.files?.length));
    };
    function paintEmptyTabs() {
        const divisions = state.site === 'folders' ? libraryOverview?.divisions : null;
        const tabs = StockKinds.tabKinds(state.settings, ALL_KINDS);
        const merged = ['texture', 'illustration'].filter(k => !tabs.includes(k));
        for (const b of document.querySelectorAll('#kindChips button')) {
            const kind = b.dataset.kind;
            b.classList.toggle('no-files', !!divisions && kind !== 'all' && emptyTab(divisions, kind, kind === 'image' ? merged : []));
        }
    }

    // Franchise tag and colour, shown as the tree heading will look. No media file is touched.
    function openTagDialog(item) {
        const start = item.group?.tag || '', startColor = item.group?.color || 0;
        let color = startColor;
        const input = h('input', { class: 'input', 'aria-label': 'Tag', maxlength: '6', placeholder: 'e.g. OST', autocomplete: 'off', spellcheck: 'false' });
        input.value = start;
        const swatch = h('span', { class: 'sw' }), tag = h('span', { class: 'fr-tag' });
        const paint = () => { swatch.style.background = color ? window.StockEditActions.COLOURS[color].css : ''; tag.textContent = input.value.trim(); tag.hidden = !input.value.trim(); tag.style.background = swatch.style.background; };
        input.addEventListener('input', paint);
        const f = editDialogs.frame({ title: 'Franchise tag',
            onOk: async () => {
                guardDrop();
                if (input.value.trim() !== start) { await api.setFranchiseTag(item.key, input.value.trim()); await refreshManualView(); if (editMode) editDone('Changed the tag'); }
                if (color !== startColor) await applyGroupEdit({ action: 'details', keys: [item.group.id], color });
            },
            body: h('div', { class: 'dlg-b' }, h('label', { class: 'field' }, h('span', { class: 'lab', text: 'Tag · up to 6 letters' }), input),
                h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Colour' }), editDialogs.swatches(color, n => { color = n; paint(); })),
                h('div', { class: 'tag-prev', 'aria-hidden': 'true' }, swatch, h('span', { class: 'nm', text: item.title }), tag)) });
        paint();
        f.show(input);
    }
    // The name of a new divider before a track; it is only a line in this panel.
    function openDividerDialog(item) {
        const input = h('input', { class: 'input', 'aria-label': 'Name', maxlength: '80', autocomplete: 'off', spellcheck: 'false' });
        input.value = nextDiscLabel(item);
        const f = editDialogs.frame({ title: `Divider before “${item.title}”`, light: true,
            onOk: async () => {
                const name = input.value.trim();
                guardDrop();
                await api.setDivider(item.key, name);
                if (editMode) { await refreshManualView(); editDone('Started a divider'); return; }
                toast(`Divider: “${name}”.`, 'ok');
                await reopenAlbum();
            },
            body: h('div', { class: 'dlg-b' }, h('label', { class: 'field' }, h('span', { class: 'lab', text: 'Name' }), input),
                h('p', { class: 'sample-note', text: 'A short label such as Disc 2, Part 2 or Act II.' })) });
        input.addEventListener('input', () => f.setOk(!!input.value.trim()));
        f.show(input);
    }

    // Graphite menu pieces. mi: one row (a label, a key hint, or a fly-out list); div.mh is a heading and div.msep a rule.
    function mi(label, run, { k, sub, checked, disabled, danger, title } = {}) {
        const cls = ['mi', checked !== undefined && 'chk', checked && 'y', danger && 'danger', disabled && 'dis'].filter(Boolean).join(' ');
        if (sub) {
            const fly = h('div', { class: 'menu fly', role: 'menu' }, ...sub.flat());
            return h('div', { class: cls, role: 'menuitem', tabindex: '0', 'aria-haspopup': 'true', 'aria-expanded': 'false' }, h('span', { text: label }), h('span', { class: 'arr', text: '›' }), fly);
        }
        const b = h('button', { type: 'button', role: checked === undefined ? 'menuitem' : 'menuitemradio', class: cls, disabled, title, 'aria-checked': checked === undefined ? null : String(!!checked) },
            h('span', { text: label }), k ? h('kbd', { text: k }) : null);
        if (run) b.addEventListener('click', () => { closeCardMenu(); run(); });
        return b;
    }
    // Menus built the old way (plain buttons) get the same look.
    function menuRow(c) {
        if (c.tagName !== 'BUTTON' || c.classList.contains('mi')) return;
        c.classList.add('mi');
        if (c.hasAttribute('aria-checked')) { c.classList.add('chk'); if (c.getAttribute('aria-checked') === 'true') c.classList.add('y'); }
    }
    const titleBarBottom = () => document.querySelector('.titlebar')?.getBoundingClientRect().bottom || 0;
    function showMenu(e, ...children) {
        const menu = $('#cardMenu');
        // Skip empty entries (a conditional item that doesn't apply) and doubled or edge separators.
        const kept = [];
        for (const c of children.flat()) {
            if (c == null || c === false) continue;
            const sep = c.classList && c.classList.contains('msep');
            if (sep && (!kept.length || kept[kept.length - 1].classList.contains('msep'))) continue;
            kept.push(c);
        }
        while (kept.length && kept[kept.length - 1].classList.contains('msep')) kept.pop();
        kept.forEach(menuRow);
        editMenuState = null;
        menu.className = 'menu card-menu';
        menu.removeAttribute('tabindex');
        menu.replaceChildren(...kept);
        menu.hidden = false;
        const r = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(8, Math.min(e.clientX, window.innerWidth - r.width - 8))}px`;
        menu.style.top = `${Math.max(titleBarBottom() + 4, Math.min(e.above ? e.clientY - r.height : e.clientY, window.innerHeight - r.height - 8))}px`;
        // A fly-out that would run off the right edge opens to the left.
        for (const fly of menu.querySelectorAll('.fly')) fly.classList.toggle('left', fly.parentElement.getBoundingClientRect().right + 212 > window.innerWidth - 8);
        menu.querySelector(':scope > .mi')?.focus();
    }
    // Arrows: up and down move, right or Enter opens a fly-out, left or Escape closes it.
    $('#cardMenu').addEventListener('keydown', e => {
        const t = e.target.closest('.mi');
        if (!t) return;
        const fly = t.closest('.fly');
        const rows = [...(fly || $('#cardMenu')).querySelectorAll(':scope > .mi')].filter(x => !x.classList.contains('dis'));
        if (t.hasAttribute('aria-haspopup') && ['ArrowRight', 'Enter', ' '].includes(e.key)) {
            e.preventDefault();
            t.classList.add('open'); t.setAttribute('aria-expanded', 'true');
            t.querySelector('.fly > .mi')?.focus();
        } else if (fly && ['ArrowLeft', 'Escape'].includes(e.key)) {
            e.preventDefault(); e.stopPropagation();
            const row = fly.parentElement;
            row.classList.remove('open'); row.setAttribute('aria-expanded', 'false');
            row.focus();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const i = rows.indexOf(t);
            rows[(i + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]?.focus();
        }
    });
    function closeCardMenu() { const st = editMenuState; $('#cardMenu').hidden = true; editMenuState = null; st?.extra.closed?.(); }
    document.addEventListener('mousedown', e => { if (!e.target.closest('#cardMenu')) closeCardMenu(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeCardMenu(); });
    $('#scroller').addEventListener('scroll', () => { if (!editMenuState?.extra.keep) closeCardMenu(); }, { passive: true });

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
    // A card whose preview a drag stopped: no mouseenter comes while the pointer stays on it.
    let dragged = null;
    // A marked drag waiting for Resolve to take the In/Out; it starts only while the button is still held.
    let held = null;
    const letGo = () => { if (held) held.released = true; held = null; };

    // Shift = video only, Alt = audio only (Ctrl stays selection). Only for clips that have both tracks.
    const trackMode = e => (e.shiftKey ? { mode: 'video' } : e.altKey ? { mode: 'audio' } : undefined);

    function armDrag(e, el, getItem) {
        if (editMode) return;
        if (e.button !== 0 || e.target.closest('button, input, select, a, iframe, audio, video[controls], .edit-pick')) return;
        drag = { x: e.clientX, y: e.clientY, el, getItem, asked: false };
    }

    document.addEventListener('pointermove', e => {
        if (held && !(e.buttons & 1)) letGo();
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
            dragged = drag.el;
            drag = null;
            const withMarks = withPart(item, {}, true);
            if (withMarks === null) return;
            // A drag always brings the original file, whole or In to Out; splitting its tracks would need a new file.
            if (hasSound(item) && trackMode(e)) { toast('Dragging brings picture and sound together. For only one of them, hold Shift (video) or Alt (audio) and click “Add to timeline”.'); return; }
            const part = withMarks.part;
            const media = part && item.kind === 'audio' ? 'audio' : 'av';
            const start = () => {
                const reply = api.startDrag(item.key, { part, media });
                if (reply?.error) toast(reply.error, 'err');
                else if (reply?.note) toast(reply.note);
            };
            if (!part) { start(); return; }
            const wait = held = { released: false };
            api.prepareDrag(item.key, part, media).then(result => {
                if (result?.cancelled) { toast('Drag cancelled. Saved Marks kept.'); return; }
                if (wait.released) toast('In and Out are set: drag it again.', 'ok');
                else start();
            }, err => toast(`Nothing was dragged: the In and Out marks couldn’t be set in Resolve. (${String(err.message).slice(0, 160)})`, 'err'));
            return;
        }
        if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) {
            // A modifier is held (selection, video only, audio only): never start a download from it.
            if (!drag.asked && (dist >= DOWNLOAD_DRAG_PX || !drag.el.contains(document.elementFromPoint(e.clientX, e.clientY)))) { drag.asked = true; toast('Download it first, then drag it in.'); }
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
    document.addEventListener('pointercancel', letGo);
    document.addEventListener('pointerup', () => {
        letGo();
        drag = null;
        // A click event follows pointerup; let it see dragJustHappened, then forget it.
        setTimeout(() => { dragJustHappened = false; }, 0);
    });


    // With hover previews off (everywhere, or for this card's site), the preview key plays the card under the pointer (rebindable in Settings → Browsing).
    const RESERVED_KEYS = { has: key => !!Shortcuts.conflict({ ...state.settings, hoverKey: '\u0000' }, 'hover', key === ' ' ? 'Space' : key.toUpperCase()) };
    function setHoverPreviews(on) {
        state.settings.hoverPreviews = on;
        if (!on) stopHover();
        api.saveSettings({ hoverPreviews: on }).catch(e => toast(e.message, 'err'));
        toast(on ? 'Hover previews on.' : 'Hover previews off.');
    }
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.target.isContentEditable || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.key.length !== 1 || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
        if (e.key.toLowerCase() !== String(state.settings.hoverKey || 'p').toLowerCase()) return;
        if (!$('#player').hidden || document.querySelector('dialog[open]')) return;
        // :hover also rules out a card that was redrawn away without a mouseleave.
        if (!hovered?.card.matches(':hover') || (state.settings.hoverPreviews !== false && !previewsOff(hovered.item))) return;
        e.preventDefault();
        if (hover.card === hovered.card) stopHover(); else startHover(hovered.card, hovered.item, true);
    });

    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || !$('#player').hidden || document.querySelector('dialog[open]')) return;
        if (Shortcuts.actionFor(e, state.settings, ['search.focus']) !== 'search.focus') return;
        e.preventDefault(); $('#q').focus();
    });

    // One key adds the open clip in the player, else every picked card, else the card under the pointer: through that Add to timeline button.
    // mods: { shiftKey } adds video only, { altKey } audio only (what Shift / Alt do on a click).
    function addFromShortcut(e, mods = {}) {
        if ($('#player').hidden && basketItems().length && basket.run) return; // the picked clips are already being added or downloaded
        const btn = !$('#player').hidden ? $('#pAdd')
            : basketItems().length ? $('#basketBar .btn.primary')
                : hovered?.card.matches(':hover') && hovered.card.querySelector('[data-act="add"]');
        if (!btn) return;
        e.preventDefault();
        if (btn.disabled || !state.resolve.connected) { toast('Open this panel from Resolve to add to the timeline.'); return; }
        const mode = trackMode(mods);
        if (btn.matches('#basketBar .btn.primary')) { if (mode) askAddBasket(btn.getBoundingClientRect(), mode); else btn.click(); }
        else btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...mods }));
        // Focus left on the card or its button would keep the hover buttons (+) showing after the pointer leaves.
        const card = btn.closest('.card');
        if (card?.contains(document.activeElement)) document.activeElement.blur();
    }
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.repeat || e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || editMode || document.querySelector('dialog[open]')) return;
        if (Shortcuts.actionFor(e, state.settings, ['card.add']) !== 'card.add') return;
        addFromShortcut(e);
    });
    // Side mouse buttons: forward adds video only, back adds audio only.
    const sideAdd = e => {
        if ((e.button !== 3 && e.button !== 4) || editMode || document.querySelector('dialog[open]')) return;
        e.preventDefault(); // no browser-style history navigation
        if (e.type === 'mousedown') addFromShortcut(e, e.button === 4 ? { shiftKey: true } : { altKey: true });
    };
    for (const t of ['mousedown', 'mouseup', 'auxclick']) document.addEventListener(t, sideAdd);

    // ---------- keys for the Scopes and Media types ----------
    // Media types count what is on screen, left to right; "All" has no number.
    const kindButtons = () => [...$(editMode ? '#editKinds' : '#kindChips').querySelectorAll('[data-kind]')].filter(b => !b.hidden && b.dataset.kind !== 'all');
    const SWITCH_IDS = Shortcuts.ACTIONS.filter(a => /^(scope|kind)\./.test(a.id)).map(a => a.id);
    function paintSwitchKeys() {
        const withKey = (text, id) => [text, `(${Shortcuts.binding(state.settings, id)})`].filter(Boolean).join(' ');
        for (const b of document.querySelectorAll('#scopeTabs button')) b.title = withKey(b.dataset.about ??= b.title, 'scope.' + b.dataset.scope);
        if (!editMode) kindButtons().forEach((b, i) => { b.title = withKey(b.title || b.textContent, 'kind.' + (i + 1)); });
    }
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.repeat || !$('#player').hidden || document.querySelector('dialog[open]')) return;
        // In the search field only with Ctrl or Alt, and not Alt + number pad, which types special characters. Other fields keep every key.
        const typing = e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
        if (typing && (e.target.id !== 'q' || !(e.ctrlKey || e.metaKey || e.altKey) || (e.altKey && /^Numpad/.test(e.code)))) return;
        const [row, which] = (Shortcuts.actionFor(e, state.settings, SWITCH_IDS) || '').split('.');
        if (!row) return;
        e.preventDefault();
        if (row === 'kind') kindButtons()[which - 1]?.click();
        else if (!editMode) $(`#scopeTabs [data-scope="${which}"]`).click(); // Edit library shows no Scopes
    });

    // ---------- footer hints ----------
    // The bottom-left text follows the pointer and the keyboard focus (texts: core/footerhints.js).
    const showHint = el => {
        const text = FooterHints.hint(el, {
            settings: state.settings, connected: state.resolve.connected, sound: !$('#skipBtn').disabled,
            item: itemByKey, playerItem: currentPlayerItem, hasSound, canConvert, canMark,
        });
        const line = $('#footHint');
        line.textContent = line.title = text;
    };
    document.addEventListener('pointerover', e => showHint(e.target));
    document.addEventListener('focusin', e => showHint(e.target));
    document.documentElement.addEventListener('pointerleave', () => showHint(null));

    // ---------- action palette ----------
    // Ctrl+K opens a search bar that runs actions for the section you are in (pure logic: core/actions.js).
    const Act = window.StockActions;
    const actions = Act.createRegistry();
    const paletteCtx = () => ({
        site: state.site, scope: scopeOf(state.site), kind: state.site === 'collections' ? state.collKind : state.kind,
        query: state.query, randomOpen: !!(albumPanel.again || listView?.item.random),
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
        const r = await api.search({ ...searchParams(word, 1, ctx.site), site: ctx.site,
            ...(ctx.site === 'all' && searchSession ? { defaultsContext: { defaults: searchSession.defaults, explicit: searchSession.explicit } } : {}) });
        const items = Act.sample((r.items || []).filter(i => !i.playlist), n);
        return { items, info: `${items.length} random ${nouns} for “${word}”`, word };
    }

    async function listRandom(ctx, count, play = false) {
        const n = Act.clampCount(count);
        if (ctx.kind === 'music') {
            const palette = { ctx, count: n, where: sectionLabel(ctx) };
            return openAlbumPanel({ key: 'random:palette', title: 'Random songs', palette }, () => randomItems(ctx, n));
        }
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
        if (albumPanel.again) return albumPanel.again();
        const pick = listView?.item.random;
        if (pick) return listRandom(pick.ctx, pick.count);
    };

    actions.add({ id: 'list-random', title: ctx => `List random ${Act.noun(ctx.kind, 2)}`, keywords: 'shuffle pick', hint: (ctx, arg) => `${Act.clampCount(arg.count)} shown`, run: (ctx, arg) => listRandom(ctx, arg.count) });
    actions.add({ id: 'random', title: ctx => `Random ${Act.noun(ctx.kind, 1)}`, keywords: 'shuffle pick play', hint: 'opens the player', when: ctx => ctx.kind !== 'music', run: ctx => listRandom(ctx, 25, true) });
    actions.add({ id: 'shuffle-again', title: 'Shuffle again', keywords: 'random new', when: ctx => ctx.randomOpen, run: () => shuffleAgain() });
    const inEditScope = ctx => ctx.scope === 'folders' || ctx.scope === 'library';
    actions.add({ id: 'edit-manual', title: () => (editMode ? 'Finish editing library' : 'Edit library'), keywords: 'organise organization select groups move', hint: 'library', when: inEditScope, run: () => setEditMode(!editMode) });
    actions.add({ id: 'edit-undo', title: 'Undo last organization change', keywords: 'organise organization undo revert', hint: 'library', when: ctx => inEditScope(ctx) && groupCanUndo, run: () => undoGroupEdit() });
    Act.addScopeActions(actions, goScope);
    for (const kind of ALL_KINDS) {
        actions.add({ id: `show-${kind}`, title: `Show ${KIND_LABEL[kind]}`, keywords: `type ${kind}`, hint: 'type', when: ctx => ctx.kind !== kind && siteKinds(ctx.site).includes(kind), run: () => $(`#kindChips button[data-kind="${kind}"]`).click() });
    }
    actions.add({ id: 'settings', title: 'Open settings', keywords: 'preferences options keys appearance theme colour', hint: 'settings', run: () => openSettings() });
    actions.add({ id: 'filters', title: 'Open filters', keywords: 'sort orientation quality', hint: 'filters', run: () => setFiltersOpen(true) });
    actions.add({ id: 'credits', title: 'Credits for this timeline', keywords: 'attribution copy license timeline end card', hint: 'credits', run: () => openCredits() });
    actions.add({ id: 'searchSites', title: 'Not in your library? Search stock sites', keywords: 'search sites stock online more find', when: ctx => ctx.site === 'folders', run: () => goScope('online') });
    actions.add({ id: 'help-sites', title: 'Websites list', keywords: 'Useful sites help links free music sound images', hint: 'help', run: () => window.openWebsitesList(api) });
    actions.add({ id: 'welcome', title: 'Show the welcome page', keywords: 'setup first run folder tools keys onboarding', hint: 'help', run: () => welcomePage.open() });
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
    // Clicking outside any open modal dialog acts like Esc: the dialog's own 'cancel' handler can veto it (unsaved Settings, setup guide).
    document.addEventListener('click', e => {
        const dlg = e.target;
        if (!(dlg instanceof HTMLDialogElement) || !dlg.open || dlg.classList.contains('edit-dlg')) return; // those decide for themselves
        const r = dlg.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return;
        if (dlg.dispatchEvent(new Event('cancel', { cancelable: true }))) dlg.close();
    });
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || document.querySelector('dialog[open]')) return;
        if (Shortcuts.actionFor(e, state.settings, ['palette']) !== 'palette') return;
        e.preventDefault();
        e.stopPropagation();
        if ($('#actionDlg').open) $('#actionDlg').close();
        else if (!document.querySelector('dialog[open]')) openPalette();
    }, true);

    // ---------- settings (plugin/js/settings.js) ----------
    const { form, esc, SAVE_SUB, status, joinPath, sourceBadges, paintAppearance, paintHelp, paintKeyReminder, addFolder, plain, openSettings, flushCredentials,
        saveSettings, SAVE_LABEL, saveDirOf, credentialRow, checkKey, toggleFreesound, freesoundStateText, keyGuide } = window.StockSettings({ scheduleFrameRates, paintSwapSwitch, api, $, SITE_LABEL, state, h, icon, devOn, toast, SITE_WHAT, siteOn, hasKey, siteUsable, siteKinds, buildTabs, syncControls, paintMusicLayout, runSearch, hover, pick, leavePlaylistView, RESERVED_KEYS, actions, paintCollBar, refreshAllFlags, paintSoundControls, syncGifAutoplay, paintEditBar, paintLibrary: () => { if (bandsOn()) paintBands(); }, watchMore: () => watchMore($('#moreBtn')) });

    // ---------- first-run welcome page (plugin/js/welcomepage.js) ----------
    const welcomePage = window.createWelcomePage({ api, $, state, h, icon, siteOn, siteUsable, saveSettings, SAVE_LABEL, saveDirOf, credentialRow, checkKey, flushCredentials,
        toggleFreesound, freesoundStateText, keyGuide,
        // Leaving the page the first time lands on a working search; a reopened page changes nothing.
        onStart: function start(offline) {
            if (editMode) return askLeave(() => start(offline));
            state.site = offline ? 'library' : 'all';
            state.kind = 'video';
            buildTabs(); syncControls(); runSearch(true);
            $('#q').focus();
        } });
    $('#welcomeReplay').addEventListener('click', () => {
        const dlg = $('#settings');
        if (!dlg.dispatchEvent(new Event('cancel', { cancelable: true }))) return; // Settings may veto: unsaved values
        dlg.close();
        welcomePage.open();
    });

    // ---------- player (plugin/js/player.js) and cover editor (plugin/js/coveredit.js) ----------
    const player = window.StockPlayer({ playerTotal, cardPart, paintSwap, api, $, ui, SITE_LABEL, state, previewsOff, cardTitle, groupFor, h, icon, fileUrl, fmtDuration, qualityText, toast, shapeText, applyFilter, showTag, itemByKey, toggleMute, applyVolume, startQuiet, playPlain, setVolumeFromUi, skipLeadingSilence, playFraction, hover, previewEls, trackPreview, unloadMedia, stream, videoStreams, videoStream, readyAhead, quickly, knownLevel, whenLevelled, levelLocalVideo, levelFor, measured, learnShape, waves, setPeaks, drawWave, fmtGain, lookUpFiles, stopHover, doAction, cancelDownload, downloadAll, openPlaylistView, playlistOpts, setCategory, findSimilar, hasSound, canConvert, openAddMenu, trackMode, SAVE_SUB, joinPath });
    const { openPlayer, closePlayer, marks, markFps, canMark, setMark, withPart, markPart, paintCardMark, playerOpts, paintPlayer } = player;
    // The player's picture / waveform drags out like its card (the scrub line keeps its own drag).
    $('#pStage').addEventListener('pointerdown', e => { if (!e.target.closest('.pline')) armDrag(e, $('#pStage'), currentPlayerItem); });
    $('#pStage').addEventListener('dragstart', e => e.preventDefault());
    // The click that ends such a drag must not play or pause the video under it.
    $('#pStage').addEventListener('click', e => { if (dragJustHappened) e.stopPropagation(); }, true);
    justAdded = window.StockJustAdded({ api, $, h, icon, state, coverEl: item => coverEl(item), findAlbum: id => state.items.find(i => i.group?.id === id),
        applied: dropReapplied, undo: undoLastDrop, show: showDropped, editAlbum: row => showKind(row.division) });
    const { frameEditor } = window.StockCoverEdit({ h });
    const editDialogs = window.StockEditDialogs({ guard: guardDrop, api, h, icon, toast, fileUrl, state, wave: item => stillWave(item), frameEditor, apply: applyGroupEdit, applyDetails, refresh: refreshManualView, done: label => editDone(label),
        placeOf: item => { const owner = !ungroupedByKey.has(item.key) && (itemByKey(item.inlineOf) || listView?.item); return owner ? cardTitle(owner) : 'Ungrouped'; } });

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
            return h('button', { role: 'menuitemcheckbox', class: 'mi chk' + (has ? ' y' : ''), 'aria-checked': String(has), onclick: () => {
                closeCardMenu();
                if (has) return confirmCollectionRemoval(item, c);
                return collect(item, c.id, true).catch(err => toast(err.message, 'err'));
            } }, c.name);
        });
        const add = h('button', { role: 'menuitem', class: 'mi menu-new', onclick: e => {
            e.stopPropagation();
            const field = nameField('', name => { closeCardMenu(); if (name) newCollection(name, item); }, true);
            add.replaceWith(h('div', { class: 'menu-field' }, field));
            field.focus();
        } }, icon('plus'), 'New collection…');
        return [h('div', { class: 'mh', text: state.collections.length ? 'Add to collections' : 'No collections yet' }), ...ticks, add];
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
            if (item) { toast(`Added to “${c.name}”.`, 'ok'); afterCollect(item.key, r.id, true); } else openCollection(r.id);
        } catch (err) { toast(err.message, 'err'); }
    }

    function confirmCollectionRemoval(item, collection) {
        const f = editDialogs.frame({
            title: 'Remove from collection?', okLabel: 'Remove', light: true,
            body: h('div', { class: 'dlg-b', text: `Remove “${item.title}” from “${collection.name}”?` }),
            onOk: () => collect(item, collection.id, false),
        });
        f.show(f.dlg.querySelector('.dlg-f button[type="button"]'));
    }

    async function collect(item, id, on) {
        state.collections = await api.collect(id, item.key, on);
        const c = state.collections.find(x => x.id === id);
        toast(on ? `Added to “${c.name}”.` : `Removed from “${c.name}”.`, 'ok');
        afterCollect(item.key, id, on);
    }

    // key: one, or a list when starring several (only one can be taken out at a time).
    function afterCollect(key, id, on) {
        for (const k of [].concat(key)) document.querySelector(`.card[data-key="${CSS.escape(k)}"]`)?.querySelector('.star-btn')?.replaceWith(starButton({ key: k }));
        const card = on ? null : document.querySelector(`.card[data-key="${CSS.escape(key)}"]`);
        if (state.site !== 'collections') return;
        paintCollBar();
        if (id !== state.collection) return;
        if (on) { if ($('#player').hidden) runSearch(true); return; }
        if (albumPanel.palette?.ctx.site === 'collections') closeAlbumPanel();
        // Taken out of the open collection: its card goes (the player, if it shows it, closes first).
        const idx = state.items.findIndex(i => i.key === key);
        if (idx < 0) return;
        if (!$('#player').hidden && currentPlayerItem()?.key === key) closePlayer();
        if (!state.playerItems && state.playerIndex > idx) state.playerIndex -= 1;
        state.items.splice(idx, 1);
        state.keys.delete(key);
        card?.remove();
        updateResultInfo({});
        if (!state.items.length) showCollectionsEmpty();
    }

    function openCollection(id) {
        state.collection = id;
        api.saveSettings({ lastCollection: id }).catch(() => {});
        paintCollBar();
        runSearch(true);
    }

    let addAllRunning = false;
    const collectionClip = item => !item.playlist && !item.byFilter; // Add all leaves out what the filters hid

    function syncAddAll() {
        const button = $('#collActions .primary');
        if (button) button.disabled = addAllRunning || !state.resolve.connected || !state.items.some(collectionClip);
    }

    function paintCollBar() {
        const chip = c => h('button', { role: 'tab', 'data-coll': c.id, 'aria-selected': String(c.id === state.collection), title: 'Double-click to rename' },
            h('span', { class: 'name', text: c.name }), h('span', { class: 'n', text: String(c.keys.length) }));
        $('#collList').replaceChildren(...state.collections.map(chip),
            h('button', { class: 'new', type: 'button', title: 'Make a new collection', onclick: e => startNewCollection(e.currentTarget) }, icon('plus'), state.collections.length ? 'New' : 'New collection'));
        const cur = currentCollection();
        const connected = state.resolve.connected;
        $('#collActions').replaceChildren(...(cur ? [
            h('button', {
                class: 'btn primary', type: 'button', onclick: addAllToTimeline,
                title: !connected ? 'Open this panel from Resolve to add to the timeline' : 'Places the clips shown here one after another from the playhead (sound effects go on their own track)',
            }, icon('plus'), addAllRunning ? 'Adding…' : 'Add all to timeline'),
            h('button', { class: 'btn icon ghost', type: 'button', title: 'Rename or delete this collection', 'aria-label': 'Collection options', onclick: e => openCollMenu(e, cur) }, icon('more')),
        ] : []));
        syncAddAll();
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
            h('div', { class: 'mh', text: `Delete “${c.name}”?` }),
            h('div', { class: 'menu-note', text: `Its ${c.keys.length} item${c.keys.length === 1 ? '' : 's'} stay in your library and on the sites.` }),
            h('button', { role: 'menuitem', class: 'danger', onclick: () => { closeCardMenu(); deleteCollection(c); } }, 'Delete collection'),
            h('button', { role: 'menuitem', onclick: closeCardMenu }, 'Cancel'));
        showMenu(at, h('div', { class: 'mh', text: c.name }),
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
            showEmpty('No collections yet', 'Right-click a result and choose Add to collections to save it here.',
                h('button', { class: 'btn primary', text: 'New collection', onclick: () => startNewCollection($('#collList .new')) }));
        } else if (currentCollection()?.keys.length) {
            showEmpty('No matches', state.query ? `Nothing in “${currentCollection().name}” matches “${state.query}”.`
                : 'No items match the current filters. Try All or clear the filters.');
        } else {
            showEmpty('Nothing in this collection yet', 'Right-click a result and choose Add to collections to put it here.');
        }
    }

    // Every clip shown, one after another from the playhead, through the same path as "Add to timeline".
    async function addAllToTimeline() {
        const c = currentCollection();
        const items = state.items.filter(collectionClip);
        if (!c || !items.length || addAllRunning) return;
        addAllRunning = true;
        paintCollBar();
        toast(`Adding ${items.length} clip${items.length === 1 ? '' : 's'} from “${c.name}”…`);
        let placed = 0;
        const failed = [];
        const batch = { keep: null };
        try { batch.destination = await api.resolveStatus(); }
        catch (err) { addAllRunning = false; paintCollBar(); errorToast(err); return; }
        for (const item of items) {
            const opts = withPart(item, { sequence: true, ...(batch.keep ? { keep: batch.keep } : {}) });
            if (opts === null) { failed.push(`${item.title} (${NO_PART})`); continue; }
            state.busy.set(item.key, null); repaint(item.key);
            try {
                if (!await addClip(item, opts, batch)) break;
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
        const skipped = items.length - placed - failed.length;
        const summary = `${placed} added, ${failed.length} failed, ${skipped} skipped.`;
        if (skipped || failed.length) toast(summary);
        else toast(`Added ${placed} clip${placed === 1 ? '' : 's'} ${batch.destination?.poolOnly ? 'to the Media Pool only' : 'one after another'}.`, 'ok');
        if (failed.length) showNotices([{ message: `${summary} Not added: ${failed.slice(0, 4).join('; ')}${failed.length > 4 ? `; and ${failed.length - 4} more` : ''}` }]);
    }

    // ---------- credits for this timeline ----------
    // What "Copy" gives is formatted by core/credits.js (window.StockCredits), in the style picked in the dialog.
    const Credits = window.StockCredits;
    let creditList = [];

    const creditStyle = () => (Credits.STYLES[state.settings.creditsStyle] ? state.settings.creditsStyle : 'youtube');

    // The credit style lives in Settings › Resolve (creditsStyle); Copy all uses it.
    let creditRequest = 0;
    async function openCredits(whole = false) {
        const request = ++creditRequest;
        const body = $('#creditsBody');
        $('#creditsTitle').textContent = whole ? 'Credits for your whole library' : 'Credits for this timeline';
        $('#creditsScope').textContent = whole ? 'This Timeline' : 'Whole Library';
        $('#creditsScope').onclick = () => openCredits(!whole);
        body.replaceChildren(h('p', { class: 't3 credits-pad', text: whole ? 'Reading the Library…' : 'Reading the timeline…' }));
        creditList = [];
        $('#creditsCopyAll').disabled = true;
        if (!$('#creditsDlg').open) $('#creditsDlg').showModal();
        try {
            const r = await api.timelineCredits(whole ? 'library' : 'timeline');
            if (request !== creditRequest) return;
            creditList = whole ? r.list : r.list.filter(c => c.onTimeline);
            const warning = r.incomplete && h('p', { class: 'bad credits-pad', text: 'Resolve could not read every clip. Credits may be incomplete.' });
            if (!creditList.length) {
                body.replaceChildren(warning || h('p', { class: 't3 credits-pad', text: whole ? 'Nothing downloaded from Stock Browser yet.' : 'No Library clips found on this timeline.' }));
                return;
            }
            const b = Credits.bucketCredits(creditList);
            const row = (c, rights) => h('div', { class: 'row credit-row' },
                c.localThumb || c.thumb ? h('img', { class: 'thumb', src: c.localThumb ? fileUrl(c.localThumb) : c.thumb, alt: '', draggable: 'false' }) : h('div', { class: 'thumb' }),
                h('div', { class: 'grow' }, h('div', { class: 'trunc credit-t', text: c.title }),
                    h('div', { class: 'trunc t3 credit-s', style: rights ? 'color:var(--warn)' : '', text: rights ? `${c.site || 'Unknown site'} · rights unclear` : [c.site, c.license, c.author ? `credit ${c.author}` : ''].filter(Boolean).join(' · ') })),
                h('button', { class: 'btn ghost sm', type: 'button', text: 'Copy', title: c.usage ? "Copy the site's credit text" : 'Copy this credit line',
                    onclick: async () => { await api.copyText(c.usage || Credits.plainLine(c)); toast(`Copied the credit for “${c.title}”.`, 'ok'); } }));
            const names = b.free.map(c => c.title), lead = names.slice(0, 2);
            body.replaceChildren(...[
                warning,
                b.needs.length ? h('div', { class: 'disc', text: 'Needs credit' }) : null, ...b.needs.map(c => row(c, false)),
                b.rights.length ? h('div', { class: 'disc', text: 'Check the rights' }) : null, ...b.rights.map(c => row(c, true)),
                b.free.length ? h('div', { class: 'disc', text: `No credit needed · ${b.free.length}` }) : null,
                b.free.length ? h('div', { class: 't3 credit-free', text: names.length <= 2 ? `${names.join(' and ')}.` : `${lead.join(', ')}, and ${names.length - 2} more.` }) : null,
            ].filter(Boolean));
            $('#creditsCopyAll').disabled = false;
        } catch (e) {
            if (request !== creditRequest) return;
            body.replaceChildren(h('p', { class: 'bad credits-pad', text: `Could not read ${whole ? 'Library' : 'Timeline'} credits. ${e.message}` }));
        }
    }
    $('#creditsBtn').addEventListener('click', () => openCredits());
    $('#creditsCopyAll').addEventListener('click', async () => {
        if (!creditList.length) return;
        await api.copyText(Credits.format(creditList, creditStyle()));
        toast(`Copied all credits (${Credits.STYLES[creditStyle()]}).`, 'ok');
    });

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
        if (!info) { notices.set('update', null); return; }
        notices.set('update', { title: 'Update ready', text: `Stock Browser ${info.version} is available (you have ${info.current}).${info.notes ? ` ${info.notes}` : ''}`, tone: 'info', closable: true,
            action: { label: 'Update', dismiss: false, run: async () => {
                try { await installUpdate(); } catch (e) { toast(e.message, 'err'); }
            } } });
    }
    async function installUpdate() {
        const r = await api.installUpdate();
        const done = { title: r.updated ? `Updated to ${r.version}` : 'You already have the latest version', text: r.updated ? 'Close this panel and open it again (Workspace → Workflow Integrations) to use it.' : '' };
        notices.set('update', { ...done, tone: 'info', action: { label: 'OK' } });
        return done;
    }
    const updateLog = window.createUpdateLog({ api, h, install: installUpdate });
    $('#updateLog').addEventListener('click', () => updateLog.openLog().catch(e => toast(e.message, 'err')));
    $('#updateCheck').addEventListener('click', () => { status($('#updateState'), null, 'Checking…'); checkUpdates(true); });

    // ---------- Resolve status ----------
    // Shown as a closable notice while no project is open; after the x it stays closed until the text changes.
    function paintResolveNotice(txt, warn) {
        if (!txt) { notices.set('resolve', null); return; }
        notices.set('resolve', { title: warn ? 'No project open in Resolve' : 'Resolve is not connected', text: warn ? 'Browsing works. Adding to the timeline needs a project open.' : 'Browsing works. Adding to the timeline needs Resolve open.',
            tone: 'warn', action: { label: 'Retry', dismiss: false, run: () => pollResolve() }, closable: true });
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
        try { await applyFlags(); } catch { /* badges stay as they are */ }
    }
    // Re-read the "In project" badges of the shown cards, then repaint them.
    async function applyFlags() {
        if (state.items.length) {
            const flags = await api.refreshFlags(state.items.map(i => i.key));
            for (const f of flags) Object.assign(itemByKey(f.key) || {}, f);
        }
        paintResolve();
        if (state.playerIndex >= 0) paintPlayer();
    }
    if (api.onPoolFresh) api.onPoolFresh(refreshAllFlags);
    // The main process saw the app past its RAM limit: forget the per-item caches. The grid is rebuilt only while
    // the panel is hidden (and not playing or editing), so the place on screen is never lost.
    if (api.onTrimMemory) api.onTrimMemory(() => {
        albumPrep.clear();
        for (const c of [streams, videoStreams, bgWaves, levelsKnown, measured, inlineCache]) c.clear();
        window.PreviewLevel.clear();
        readyPages.clear();
        if (document.hidden && state.playerIndex < 0 && !state.editing && !editMode) runSearch(true);
    });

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
        if (!state.inResolve || polling || document.hidden) return;
        polling = true;
        try {
            const prev = state.resolve;
            state.resolve = await api.resolveStatus();
            offerRestore();
            if (destinationChanged(prev, state.resolve) || prev.project !== state.resolve.project || prev.timeline !== state.resolve.timeline) {
                // Different project: "In project" badges have to be checked again.
                await applyFlags();
            }
        } catch { /* keep the old status */ } finally { polling = false; }
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pollResolve(); });

    // ---------- start ----------
    // Start-up timings (ms since the panel began loading), reported once to the dev log when the first results show.
    const startupMarks = {};
    function startupMark(name) {
        if (name in startupMarks) return;
        startupMarks[name] = Math.round(performance.now());
        if (name === 'firstResults') api.startup(startupMarks);
    }
    function startRamView() {
        let lastScroll = -Infinity;
        const grid = $('#grid');
        const sendView = () => {
            const scope = scopeOf(state.site);
            api.ramView({
                scope, provider: scope === 'online' ? state.site : undefined,
                mediaKind: ['collections', 'disk'].includes(scope) ? state.collKind : state.kind,
                page: state.page, viewId: state.reqId, resultCount: state.items.length, cardCount: grid.querySelectorAll('.card').length,
                scrolling: performance.now() - lastScroll < 2500, loading: !!state.loading, playing: state.playerIndex >= 0,
                editing: !!state.editing, hidden: document.hidden,
            });
        };
        document.addEventListener('scroll', () => {
            const now = performance.now(), started = now - lastScroll >= 2500;
            lastScroll = now;
            if (started) sendView();
        }, { capture: true, passive: true });
        sendView();
        setInterval(sendView, 2000);
    }

    async function init() {
        let editLibraryPreview = false;
        try {
            // Collections only need the saved settings afterwards, so both requests run together.
            const [s, collections] = await Promise.all([api.state(), api.collections().catch(() => [])]);
            startupMark('stateLoaded');
            state.settings = s.settings;
            state.devDefault = s.devDefault;
            state.licensesFolder = s.licensesFolder;
            state.indexFolder = s.indexFolder;
            state.indexFolderOf = s.settings.libraryDir;
            paintHelp(); paintAppearance();
            state.sources = s.sources;
            for (const src of state.sources) SITE_LABEL[src.name] = src.label;
            state.resolve = s.resolve;
            state.inResolve = s.inResolve;
            offerRestore();
            if (s.settingsDamaged) notices.set('settings', { title: 'Your settings file was damaged', text: `Default settings were loaded. The old file is kept as ${s.settingsDamaged}.`, tone: 'warn', closable: true });
            state.version = s.version;
            state.pluginDir = s.pluginDir;
            state.changedAt = s.changedAt;
            // The panel always opens on Videos, Online, All (the last tab is not restored).
            editLibraryPreview = s.editLibraryPreview === true;
            state.site = editLibraryPreview ? 'folders' : 'all';
            state.kind = editLibraryPreview ? 'music' : 'video';
            beginSearchSession(true);
            state.collections = collections;
            const lastColl = state.collections.find(c => c.id === s.settings.lastCollection);
            state.collection = (lastColl || state.collections[0] || {}).id || '';
        } catch (e) {
            toast(e.message, 'err');
        }
        buildTabs();
        syncControls();
        paintSoundControls();
        paintResolve();
        startupMark('firstPaint');
        if (state.devDefault && api.ramView) startRamView();
        if (!state.settings.welcomeDone) welcomePage.open({ first: true });
        if (editLibraryPreview) await setEditMode(true);
        else runSearch(true);
        paintKeyReminder();
        setTimeout(() => checkUpdates(false), 8000);
        setInterval(pollResolve, 4000);
        // The timeline selection, every second while the Swap clip switch is on (one read takes about 10 ms).
        document.addEventListener('visibilitychange', () => { if (!document.hidden) pollSwap(); });
        setInterval(pollSwap, 1000);
        scheduleFrameRates(10000);
        $('#q').focus();
        updateLog.showNews().catch(e => console.error('What is new:', e));
    }

    init();
})();
