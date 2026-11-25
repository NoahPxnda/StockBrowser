// Shared organisation guide. Only host responses advance work or authorize a run.
(function (root) {
    const MEDIA = [['video', 'Video', '▷'], ['image', 'Images', '▧'], ['music', 'Music', '♫'], ['sfx', 'Sound', '≋'], ['texture', 'Textures', '▦'], ['gif', 'GIFs', '▤']];
    const JOBS = [['organise', 'Organise media'], ['details', 'Find details and artwork'], ['tags', 'Add searchable tags']];
    const done = s => ['completed', 'completed-with-exceptions', 'cancelled'].includes(s?.state);
    const copy = v => JSON.parse(JSON.stringify(v));
    function create({ $, h, api, settings, flushCredentials, changed = () => {}, browse, library, review, reviewer = null,
        save = async () => {}, addFolder, connections, fileUrl = x => x, dev = () => false, legacyOptions = () => ({}) }) {
        let status = { state: 'idle', stages: [] }, legacy = null, choices, info = null, roots = [], rootCounts = {};
        let screen = 'choose', pool = 'video', busy = '', error = '', notice = '', activity = '', consent = false, sequence = 0, draftChanged = false;
        let context = {}, reset = null, includeProtected = false, resetConfirmed = false, visible = false, paintedScreen = '';
        // Simple setup (Choose, Done) is the default; the old multi-step flow only opens with { advanced: true }.
        let simple = false, rebuildLayout = false, pendingOrganization = false, ticked = new Set(), poolCounts = {}, folderCount = {}, overview = null, leftovers = null, skipped = new Set(), thumbs = {};
        const name = id => MEDIA.find(m => m[0] === id)?.[1] || id;
        const selected = () => MEDIA.map(m => m[0]).filter(id => choices?.pools?.[id]);
        const active = () => !!status.runId && !done(status);
        const locked = () => active() && status.state !== 'review' || !!legacy || !!busy;
        const modelReady = () => !!settings().aiProvider && !!settings().aiModels?.[settings().aiProvider];
        const connectionLocked = () => !!busy || ['running', 'cancelling'].includes((legacy || status).state);
        const request = () => choices?.pools ? copy(choices) : { jobs: status.jobs, divisions: status.divisions, future: status.future };
        const disclosureRequest = () => legacy ? { jobs: ['organise'], divisions: legacy.divisions || MEDIA.map(m => m[0]), future: false } : request();
        const valid = () => selected().length > 0 && selected().every(id => choices.pools[id].roots.length && choices.pools[id].jobs.length);
        const needsModel = () => selected().some(id => choices.pools[id].jobs.includes('organise') || settings().aiEngine !== 'local' && choices.pools[id].jobs.includes('tags'));
        const canStart = () => status.reason !== 'store' && !active() && !locked() && !!info?.authorization && info.total !== 0 && consent && valid() && (!needsModel() || modelReady()) && !info.disclosures?.some(d => d.available === false);
        const control = (id, attrs) => ({ 'data-control': id, ...attrs });
        const button = (text, onclick, cls = '', disabled = false) => h('button', { type: 'button', class: cls, text, disabled, onclick });
        const p = (text, cls = '') => h('p', { class: cls, text });
        const check = (id, text, value, update, disabled = locked()) => h('label', { class: 'checkrow' }, h('input', control(id, { type: 'checkbox', checked: value, disabled, onchange: e => update(e.target.checked) })), h('span', { text }));
        function select(id, title, value, options, update, disabled = locked()) {
            return h('label', { class: 'field' }, h('span', { text: title }), h('select', control(id, { disabled, onchange: e => update(e.target.value) }),
                ...options.map(([v, text]) => h('option', { value: v, text, selected: v === value }))));
        }
        const details = (title, ...children) => h('details', { class: 'setup-disclosure' }, h('summary', { text: title }), ...children);
        function defaults(id) {
            const s = settings(), light = ['image', 'texture', 'gif'].includes(id), old = legacyOptions();
            return { roots: roots.map(r => r.id), jobs: [...(modelReady() ? ['organise'] : []), ...(['video', 'music'].includes(id) ? ['details'] : []), 'tags'],
                future: s.autoFileNew === true || s.aiTagging === true,
                organisation: { depth: light ? 'light' : 'balanced', notes: old.notes || '', rules: old.rules || '', useFixes: true, onlineAlbums: s.albumOnlineMatching === true },
                tagging: { detail: light ? 'few' : s.aiTagDetail || 'normal', minFiles: String(s.aiTagMinFiles || 3), extraTags: s.aiExtraTags || '', folders: s.aiTagFolders !== false } };
        }
        function init(saved) {
            if (saved?.pools) return copy(saved);
            return { mode: 'automatic', pools: Object.fromEntries(MEDIA.filter(([id]) => !saved?.divisions || saved.divisions.includes(id)).map(([id]) => {
                const value = defaults(id);
                if (saved?.jobs) value.jobs = saved.jobs.filter(job => job !== 'details' || ['music', 'video'].includes(id));
                if (saved?.future !== undefined) value.future = saved.future;
                return [id, value];
            })) };
        }
        function invalidate() { sequence++; consent = false; reset = null; resetConfirmed = false; error = ''; draftChanged = true; }
        async function update(fn) { if (locked()) return; fn(); invalidate(); paint(); await loadInfo(); }
        async function preferences(patch) {
            if (connectionLocked()) return;
            busy = 'Saving choices…'; invalidate(); paint(); let failure = '';
            try {
                const had = modelReady();
                if (!await flushCredentials()) throw Error('Save your connection before continuing.'); await save(patch);
                if (!had && modelReady() && choices?.pools && !active()) for (const id of selected()) if (!choices.pools[id].jobs.includes('organise')) choices.pools[id].jobs = JOBS.map(j => j[0]).filter(j => j === 'organise' || choices.pools[id].jobs.includes(j));
            }
            catch (e) { failure = e.message; }
            finally { busy = ''; await loadInfo(); if (failure) { error = failure; paint(); } }
        }
        function folders(id) {
            const cfg = choices.pools[id];
            return h('div', { class: 'folder-list' }, ...roots.map(r => check(`root-${id}-${r.id}`, `${r.name}${rootCounts[id]?.[r.id] !== undefined ? ' · ' + rootCounts[id][r.id] + ' files' : ''}`, cfg.roots.includes(r.id),
                on => update(() => { cfg.roots = on ? [...cfg.roots, r.id] : cfg.roots.filter(v => v !== r.id); }))),
                button('+ Add folder…', async () => {
                    if (!addFolder || locked()) return;
                    try { await addFolder(); await discoverRoots(); await loadInfo(); } catch (e) { error = e.message; paint(); }
                }, 'quiet', locked()));
        }
        function options(id) {
            const cfg = choices.pools[id], o = cfg.organisation, t = cfg.tagging;
            const job = (key, text) => check(`job-${id}-${key}`, text, cfg.jobs.includes(key), on => update(() => {
                cfg.jobs = JOBS.map(j => j[0]).filter(j => j === key ? on : cfg.jobs.includes(j));
            }), locked() || !cfg.jobs.includes(key) && !modelReady() && (key === 'organise' || key === 'tags' && settings().aiEngine !== 'local'));
            const text = (key, title, value, change) => h('label', { class: 'field' }, h('span', { text: title }), h('textarea', control(`${id}-${key}`, { maxLength: 8000, disabled: locked(), onchange: e => update(() => change(e.target.value)) }), value));
            return h('div', { class: 'pool-options' }, job('organise', id === 'music' ? 'Group tracks into albums' : 'Group related media'),
                details('Organisation', select(`${id}-depth`, 'Grouping detail', o.depth, [['light', 'Light'], ['balanced', 'Balanced'], ['detailed', 'Detailed']], v => update(() => { o.depth = v; })),
                    text('notes', 'Notes for this media', o.notes || '', v => { o.notes = v; }), text('rules', 'Default instructions', o.rules || '', v => { o.rules = v; }),
                    check(`${id}-fixes`, 'Use recent corrections', o.useFixes !== false, v => update(() => { o.useFixes = v; })),
                    id === 'music' ? check(`${id}-albums`, 'Online album matching', o.onlineAlbums !== false, v => update(() => { o.onlineAlbums = v; })) : null,
                    button('Rebuild AI-owned groups…', () => previewReset(id, false, 'rebuild'), 'quiet', locked())),
                ['music', 'video'].includes(id) ? job('details', id === 'music' ? 'Find album details and cover art' : 'Find film and TV details and artwork') : null,
                id === 'video' && !(settings().tmdbKey || '').trim() ? p('Film details need a free TMDB key in Settings.', 'list-note') : null,
                job('tags', 'Add searchable tags'),
                details('Adjust tags', select(`${id}-engine`, 'Tagging engine', settings().aiEngine || 'local', [['local', 'Local models'], ['hybrid', 'Hybrid · local and provider'], ['provider', 'AI provider']], v => preferences({ aiEngine: v })),
                    select(`${id}-detail`, 'Tag detail', t.detail || 'normal', [['few', 'Few'], ['normal', 'Normal'], ['lots', 'Lots']], v => update(() => { t.detail = v; })),
                    select(`${id}-minimum`, 'Minimum files per automatic tag', String(t.minFiles || 3), ['2', '3', '5', '10'].map(v => [v, v]), v => update(() => { t.minFiles = v; })),
                    text('extra', 'Extra tag words', t.extraTags || '', v => { t.extraTags = v; }),
                    check(`${id}-folders`, 'Include registered folder files when tagging', t.folders !== false, v => update(() => { t.folders = v; })),
                    button('Tidy automatic tags…', () => maintenance(id, 'tidy', false), 'quiet', locked()), button('Tag these files again…', () => maintenance(id, 'retag', false), 'quiet', locked())),
                check(`${id}-future`, `Use these choices for new ${name(id).toLowerCase()}`, cfg.future, v => update(() => { cfg.future = v; })));
        }
        const modelFetch = new Set();
        // The model list only exists after Settings > Test, so fetch it here when the picker would be empty.
        function fetchModels(provider) {
            if (!provider || modelFetch.has(provider) || !api.aiTest) return;
            modelFetch.add(provider);
            api.aiTest(provider).then(r => (r?.models?.length ? save({ aiModelLists: { ...(settings().aiModelLists || {}), [provider]: r.models } }) : null)).then(() => paint()).catch(() => {});
        }
        function connectionsView() {
            const s = settings(), provider = s.aiProvider || '', providers = [...new Set([provider, ...Object.keys(s.aiModels || {}), ...Object.keys(s.aiKeys || {}), ...Object.keys(s.aiServers || {})])].filter(Boolean);
            const list = (s.aiModelLists || {})[provider] || [], current = s.aiModels?.[provider] || '';
            if (!list.length) fetchModels(provider);
            const models = [...new Set([current, ...list.map(m => typeof m === 'string' ? m : m.id)].filter(Boolean))];
            return h('section', { class: 'connection' }, h('div', { class: 'connection-selectors' },
                select('provider', 'AI provider', provider, [['', 'Choose a connected AI'], ...providers.map(v => [v, v])], v => preferences({ aiProvider: v }), connectionLocked()),
                select('model', 'Model', current, [['', 'No model selected'], ...models.map(v => [v, v])], v => preferences({ aiModels: { ...settings().aiModels, [provider]: v } }), connectionLocked() || !provider)),
                button('Manage connections…', () => connections?.(), 'quiet', connectionLocked()),
                !modelReady() ? p('Choose a model to enable AI grouping.', 'list-note') : null,
                details('Sharing and usage', p((info?.disclosures || []).map(d => `${JOBS.find(j => j[0] === d.id)?.[1] || d.id}: ${d.sent || 'Sharing unavailable.'}${d.recipients?.length ? ' Recipients: ' + d.recipients.join(', ') + '.' : ''}`).join('\n')),
                    p(`Monthly limit: ${info?.budgetK ? info.budgetK + ' thousand tokens' : 'no limit configured'}. Recorded usage: ${(info?.usage?.input || 0) + (info?.usage?.output || 0)} tokens. Final cost is unknown. Requests already sent may be billed. Local models may download; catalogues use the internet.`),
                    h('label', { class: 'field' }, h('span', { text: 'Monthly limit · thousand tokens (0 = no limit)' }), h('input', control('budget', { type: 'number', min: 0, step: 50, value: s.aiBudgetK || 0, disabled: connectionLocked(), onchange: e => preferences({ aiBudgetK: Math.max(0, Number(e.target.value) || 0) }) }))),
                    info?.estimates ? p(Object.values(info.estimates).map(e => e.line || e.price || '').filter(Boolean).join('\n')) : null),
                check('consent', 'I agree to the sharing and usage above.', consent, v => { consent = v; paint(); }, !!busy || !info),
                info?.disclosures?.some(d => d.available === false) ? p('A selected model, local worker or catalogue is unavailable. Restore it or adjust the selected jobs.', 'validation') : null);
        }
        function progressValue() {
            const s = legacy || status;
            return { percent: Number.isFinite(s.percent) ? s.percent : null, processed: s.processed ?? 0, total: s.totalWork ?? s.total ?? null, filename: s.filename || '', phase: activity || s.phase || s.job || s.state };
        }
        const progressBar = (value, title) => h('progress', { max: 100, ...(value === null ? {} : { value }), 'aria-label': title });
        function stages() {
            return h('div', { class: 'run-steps' }, ...(status.stages || []).filter(s => !s.division || s.division === (status.division || pool)).map(s =>
                h('div', { class: 'run-step ' + (s.state === 'running' ? 'now' : '') }, h('span', { class: 'marker', text: done(s) ? '✓' : '·' }),
                    h('div', {}, h('h3', { text: JOBS.find(j => j[0] === s.id)?.[1] || s.id }), p(`${s.state} · ${s.processed || 0}${s.total ? ' / ' + s.total : ''} processed${s.exceptions ? ' · ' + s.exceptions + ' exceptions' : ''}`)))));
        }
        const footer = (left, right) => h('footer', { class: 'footer' }, h('div', {}, left), h('div', { class: 'actions' }, right));
        const FOLDER_TYPES = [['auto', 'Auto'], ['video', 'Video'], ['music', 'Music'], ['sound', 'Sound'], ['image', 'Images'], ['texture', 'Textures'], ['gif', 'GIFs']];
        const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
        const folderName = f => f.split(/[\\/]/).filter(Boolean).pop() || f;
        async function editFolders(patch) {
            if (busy) return;
            busy = 'Saving…'; error = ''; paint();
            try { await save(patch); await discoverRoots(); loadFolderCounts(); } catch (e) { error = e.message; } finally { busy = ''; paint(); }
        }
        function setFolderType(f, type) {
            const types = { ...(settings().folderTypes || {}) };
            if (type === 'auto') delete types[f]; else types[f] = type;
            return editFolders({ folderTypes: types });
        }
        function removeFolder(f) {
            const types = { ...(settings().folderTypes || {}) }; delete types[f];
            return editFolders({ localFolders: (settings().localFolders || []).filter(x => x !== f), folderTypes: types });
        }
        async function addFolderSimple() {
            if (!addFolder || busy) return;
            try { await addFolder(); await discoverRoots(); loadFolderCounts(); } catch (e) { error = e.message; }
            paint();
        }
        function loadFolderCounts() { api.folderCounts?.().then(c => { folderCount = c || {}; paint(); }).catch(() => {}); }
        const simpleReady = () => !busy && !active() && !pendingOrganization && [...ticked].some(id => (poolCounts[id] || 0) > 0);
        // New pools get the plain jobs; pools tuned under Advanced keep their choices. AI grouping never starts without a model.
        function simpleChoices() {
            const saved = settings().librarySetupChoices?.pools || {};
            const pools = {};
            for (const id of MEDIA.map(m => m[0]).filter(m => ticked.has(m))) {
                const value = saved[id] ? copy(saved[id]) : defaults(id);
                value.jobs = saved[id] ? value.jobs.filter(j => j !== 'organise')
                    : [...(['video', 'music'].includes(id) ? ['details'] : []), ...(settings().aiEngine === 'local' ? ['tags'] : [])];
                value.roots = roots.map(r => r.id);
                if (value.jobs.length && value.roots.length) pools[id] = value;
            }
            return { mode: 'automatic', pools };
        }
        async function loadOverview() { try { overview = await api.organizationOverview?.() ?? null; } catch { overview = null; } }
        // What Improve with AI would send (requests, tokens); nothing is sent until the button is pressed.
        async function loadLeftovers() { leftovers = null; if (!modelReady()) return; try { leftovers = await api.organizeStart({ mode: 'leftovers', estimate: true }); } catch { leftovers = null; } }
        async function improve() {
            busy = 'Improving…'; error = ''; notice = ''; paint();
            try {
                const r = await api.organizeStart({ mode: 'leftovers' });
                notice = r.applied ? `Your AI made ${plural(r.applied, 'change')}. They show Check until you look at them.` : 'Your AI found nothing it was sure about. Everything stays as it was.';
                await loadOverview(); await loadLeftovers();
            } catch (e) { error = 'Could not improve with AI: ' + e.message; }
            finally { busy = ''; paint(); }
        }
        const canRebuild = () => !busy && !active() && !pendingOrganization && !!overview && Object.values(poolCounts).some(count => count > 0);
        async function organize(rebuild = false) {
            if (rebuild ? screen !== 'simple-confirm-rebuild' || !canRebuild() : !simpleReady()) return;
            screen = 'simple-choose';
            busy = rebuild ? 'Rebuilding…' : 'Organizing…'; error = ''; notice = ''; paint();
            try {
                if (rebuild) { await api.startOver(); rebuildLayout = false; }
                await api.rescanFolders?.();
                await discoverRoots();
                if (rebuild) ticked = new Set(MEDIA.map(([id]) => id).filter(id => poolCounts[id] > 0));
                const next = simpleChoices();
                if (Object.keys(next.pools).length) {
                    choices = next;
                    const fresh = await api.librarySetupInfo(copy(next));
                    receive(await api.librarySetupStart({ ...copy(next), authorization: fresh.authorization, expectedRevision: status.revision }));
                }
                screen = 'simple-done'; skipped.clear(); await loadOverview(); await loadLeftovers();
            } catch (e) {
                error = 'Could not organize: ' + e.message; screen = 'simple-choose';
                try { pendingOrganization = !!(await api.organizeStatus()).canDiscardPending; } catch { /* keep the original error */ }
            }
            finally { busy = ''; paint(); }
        }
        async function discardPendingOrganization() {
            if (busy || !pendingOrganization) return;
            busy = 'Discarding…'; error = ''; paint();
            try {
                await api.organizeCancel({ discardPending: true });
                pendingOrganization = false;
            } catch (e) { error = e.message; }
            finally { busy = ''; paint(); }
        }
        async function undoOrganize() {
            busy = 'Undoing…'; error = ''; paint();
            try { await api.undoOrganizeRun(); notice = 'Organization put back the way it was before organizing.'; screen = 'simple-choose'; }
            catch (e) { error = e.message; }
            finally { busy = ''; paint(); }
        }
        // Done does not pause the jobs: they keep filling in covers and details while you browse.
        function openLibrary() { visible = false; return library?.({ ...context, caller: 'library', cancelled: false, returnOnly: true }); }
        function currentSetup() {
            const stopping = status.state === 'cancelling';
            const summary = { running: 'Library setup is running.', paused: 'Library setup is paused.', blocked: 'The current setup needs attention.',
                review: 'The current setup is waiting for review.', cancelling: 'Stopping the current setup…' }[status.state] || 'A setup run is open.';
            const v = progressValue();
            return h('div', { class: 'notice' }, p(summary + (status.state === 'running' && v.phase ? ` ${v.phase}${v.percent === null ? '' : ` · ${v.percent}%`}` : '')),
                p(stopping ? 'You can start again after it stops.' : 'Stopping keeps changes the run has already saved.'),
                button('Review current run', () => navigate('simple-done'), 'quiet', !!busy || stopping),
                button('Stop current run', () => action('cancel'), 'quiet', !!busy || stopping));
        }
        function simpleChoose() {
            const list = settings().localFolders || [], types = settings().folderTypes || {};
            return [h('div', { class: 'eyebrow', text: 'Library setup' }), h('h1', { text: 'Set up your library' }),
                p('Stock Browser groups albums, shows and packs from how your folders are laid out. Files never move.', 'intro'),
                active() ? currentSetup() : null,
                h('h3', { text: 'Your folders' }),
                h('div', { class: 'simple-folders' }, ...(list.length ? list.map((f, i) => h('div', { class: 'simple-folder' },
                    h('div', { class: 'simple-folder-name' }, h('strong', { text: folderName(f) }), h('small', { text: f })),
                    h('small', { class: 'simple-folder-count', text: folderCount[f] ? plural(folderCount[f].shown, 'file') : '' }),
                    select(`simple-type-${i}`, 'Holds', types[f] || 'auto', FOLDER_TYPES, v => setFolderType(f, v), !!busy || active()),
                    button('Remove', () => removeFolder(f), 'quiet', !!busy || active()))) : [p('No folders yet. Add the folders that hold your media.', 'list-note')]),
                    button('+ Add folder…', addFolderSimple, 'quiet', !!busy || active())),
                h('h3', { text: 'Media to organise' }),
                h('div', { class: 'media-grid' }, ...MEDIA.map(([id, title, icon]) => h('label', { class: 'media-choice ' + id },
                    h('input', control(`simple-media-${id}`, { type: 'checkbox', checked: ticked.has(id), disabled: !!busy || active(), onchange: e => { if (e.target.checked) ticked.add(id); else ticked.delete(id); paint(); } })),
                    h('span', { class: 'icon', 'aria-hidden': 'true', text: icon }), h('div', {}, h('strong', { text: title }), h('small', { text: plural(poolCounts[id] || 0, 'file') }))))),
                !list.length || !Object.values(poolCounts).some(n => n > 0) ? p('Add a folder with media to continue.', 'list-note') : null,
                overview ? check('simple-rebuild-layout', 'Rebuild the entire library from folders', rebuildLayout, v => { rebuildLayout = v; paint(); }, !!busy || active()) : null,
                pendingOrganization ? h('div', { class: 'rebuild-library' },
                    p('A previous organizer run has unfinished work. Discard it to continue. Any changes it already saved stay in your library.'),
                    button('Discard unfinished run', discardPendingOrganization, 'quiet', !!busy)) : null,
                footer(button('Cancel', close, 'quiet', !!busy), button(busy || 'Organize',
                    () => rebuildLayout ? navigate('simple-confirm-rebuild') : organize(), 'primary', rebuildLayout ? !canRebuild() : !simpleReady()))];
        }
        // Organize your library: the library as it will look (left) and one question at a time (right).
        const WHY = { 'folder-name': 'Its folder name suggests this grouping.', 'title-prefix': 'Its title starts like the other albums here.', named: 'You named it, but the files could fit elsewhere.',
            'show-from-names': 'The file names suggest one show.', 'merged-by-name': 'Folders with similar names were joined.', 'season-loose': 'The season is guessed from loose folders.',
            'ai-season-number': 'Your AI guessed the season number.', 'episode-markers': 'Episode markers in the names suggest this grouping.',
            'series-by-title': 'Its title matches the series, but it sits outside its folder and has no series tag.' };
        const cardKey = (division, id) => `folders:${division === 'video' ? 'video' : division === 'gif' ? 'gif' : ['image', 'texture'].includes(division) ? 'image' : 'audio'}:${id}`;
        const sets = () => MEDIA.flatMap(([id]) => (overview?.divisions?.[id] || []).filter(g => !g.unassigned).map(g => ({ ...g, division: id })));
        const queue = () => sets().filter(g => g.needsLook);
        const current = () => queue().find(g => !skipped.has(g.id));
        function loadThumbs() {
            for (const g of sets()) if (!(g.id in thumbs)) { thumbs[g.id] = null; Promise.resolve(api.localThumb?.(g.id)).then(v => { if (v) { thumbs[g.id] = v; if (visible && screen === 'simple-done') paint(); } }).catch(() => {}); }
        }
        const cover = g => h('div', { class: 'cover', ...(thumbs[g.id] ? { style: `background-image:url("${fileUrl(thumbs[g.id])}");background-size:cover` } : {}) });
        const frThumb = g => h('span', { class: 'fr-thumb' }, ...sets().filter(m => m.parentId === g.id).slice(0, 4).map(cover));
        async function answer(choice) {
            const g = current();
            if (!g || busy) return;
            busy = 'Saving…'; error = ''; paint();
            try {
                const key = cardKey(g.division, g.id), { revision } = await api.groupEditChoices();
                if (choice === 1) await api.confirmGroup(key, revision);
                else if (g.parentId) { const req = { action: 'remove', keys: [key], expectedRevision: revision }; await api.editGroups({ ...req, confirmation: (await api.previewGroupEdit(req)).confirmation }); }
                else await api.ungroup(key);
                await loadOverview();
            } catch (e) { error = 'Could not save that answer: ' + e.message; }
            finally { busy = ''; paint(); }
        }
        function answerKey(e) {
            if (!visible || screen !== 'simple-done' || !['1', '2'].includes(e.key) || e.ctrlKey || e.metaKey || e.altKey || !current()) return false;
            e.preventDefault(); answer(Number(e.key)); return true;
        }
        function questions() {
            loadThumbs();
            const all = queue(), now = current(), i = now ? all.findIndex(g => g.id === now.id) : -1, parent = now?.parentId && sets().find(g => g.id === now.parentId);
            const word = now?.division === 'music' ? 'album' : 'group';
            const v = active() ? progressValue() : null;
            const kinds = [['Franchises', sets().filter(g => g.role === 'umbrella')], ['Albums', sets().filter(g => g.role !== 'umbrella' && g.division === 'music' && !g.parentId)],
                ['Sound and video groups', sets().filter(g => g.role !== 'umbrella' && g.division !== 'music')]].filter(([, list]) => list.length);
            const asks = g => g.needsLook || (g.role === 'umbrella' && sets().some(x => x.parentId === g.id && x.needsLook)), unit = d => ({ music: 'track', video: 'clip', sfx: 'sound' }[d] || 'file');
            const tile = g => h('div', { class: 'tile' + (asks(g) ? ' ask' : '') + (g.id === now?.id || g.id === now?.parentId ? ' cur' : ''), 'data-key': g.id },
                asks(g) ? h('span', { class: 'q', text: '?' }) : null, g.role === 'umbrella' ? frThumb(g) : cover(g), h('div', { class: 't', text: g.name }),
                h('div', { class: 's', text: g.role === 'umbrella' ? plural(sets().filter(m => m.parentId === g.id).length, 'album') : plural((g.files?.length || 0) + (g.more || 0), unit(g.division)) }));
            const leftover = overview?.ungrouped || 0;
            const choice = (n, rec, title, sub) => h('button', { type: 'button', class: 'choice' + (rec ? ' rec' : ''), disabled: !!busy, onclick: () => answer(n) }, h('span', { class: 'grow' }, h('b', { text: title }), h('span', { class: 'sub', text: sub })), h('kbd', { text: String(n) }));
            const side = h('aside', { class: 'og-side' },
                now ? [h('div', { class: 'steps-row' }, h('span', { class: 'steps' }, ...all.slice(0, 12).map((g, n) => h('i', { class: n === i ? 'on' : n < i ? 'done' : '' }))), h('span', { class: 'of', text: `${i + 1} of ${all.length}` }), h('span', { class: 'grow' }),
                        button('Skip', () => { skipped.add(now.id); paint(); }, 'ghost sm')),
                    h('div', { class: 'item' }, cover(now), h('div', { class: 'grow' }, h('div', { class: 'nm', text: now.name }), h('div', { class: 'mt', text: [plural((now.files?.length || 0) + (now.more || 0), now.division === 'music' ? 'track' : 'file'), now.folder].filter(Boolean).join(' · ') }))),
                    h('div', { class: 'ask-q', text: parent ? `Is this part of ${parent.name}?` : `Is this one ${word}?` }), WHY[now.why] ? h('div', { class: 'why', text: WHY[now.why] }) : null,
                    h('div', { class: 'choices' }, parent ? [choice(1, true, `Yes, add it to ${parent.name.split(/[s']/)[0]}`, 'Stays a section of the franchise'), choice(2, false, 'No, keep it as its own album', `Shows under ${kinds.length > 1 ? 'Albums' : 'your groups'}`)]
                        : [choice(1, true, 'Yes, keep it together', `Stays one ${word}`), choice(2, false, 'No, ungroup its files', 'They show below your groups')])]
                    : h('div', { class: 'nothing', text: 'Nothing to ask. Edit library is there for anything else.' }),
                leftover || !modelReady() ? h('div', { class: 'card-p leftover' }, h('div', { class: 'grow' }, h('div', { class: 'nm', text: leftover ? `${plural(leftover, 'file')} fit${leftover === 1 ? 's' : ''} no group` : 'Loose files and unsure groups' }), h('div', { class: 'mt', text: leftover ? 'They show below your groups.' : 'Connect an AI to let it sort them.' })),
                    !modelReady() ? button('Set up AI…', () => connections?.(), 'sm', !!busy) : leftovers?.requests ? button(busy === 'Improving…' ? busy : 'Sort with AI', improve, 'sm accent', !!busy) : null) : null);
            return [h('div', { class: 'og-page' },
                h('header', { class: 'og-top' }, h('div', {}, h('b', { text: 'Organize your library' }), h('div', { class: 'mt', text: 'From your folders and tags. Nothing on disk moves or gets renamed.' })), h('span', { class: 'grow' }),
                    v ? h('span', { class: 'run' }, h('i', { class: 'dot' }), v.phase || 'Working', ' ', h('span', { class: 'mono', text: v.percent === null ? '' : v.percent + '%' })) : null,
                    button('Back to setup', () => navigate('simple-choose'), 'ghost sm', !!busy),
                    button('Undo organize', undoOrganize, 'ghost sm', !!busy), button('Done', openLibrary, 'primary sm')),
                error ? h('p', { class: 'validation', role: 'alert', text: error }) : null, notice ? p(notice, 'notice') : null,
                h('div', { class: 'og-body' }, h('main', { class: 'og-main' }, ...kinds.map(([title, list]) => h('div', { class: 'og-kind' }, h('div', { class: 'sec-label' }, title, ' ', h('span', { class: 'mono', text: String(list.length) })), h('div', { class: 'og' }, ...list.map(tile))))), side))];
        }
        // Views below share the same host-bound choices and disclosure.
        function content() {
            if (screen === 'simple-choose') return simpleChoose();
            if (screen === 'simple-confirm-rebuild') return [
                h('h1', { text: 'Are you sure?' }),
                p('This rebuilds all media types from folders and clears manual and AI edits to groups, names, placements, and covers. Files stay on disk.'),
                footer(button('Go back', () => navigate('simple-choose'), 'quiet'), button('Rebuild entire library', () => organize(true), 'danger', !canRebuild()))];
            if (screen === 'simple-done') return questions();
            const modeButton = (mode, text) => h('button', { type: 'button', text, class: choices.mode === mode ? 'selected' : '', 'aria-pressed': choices.mode === mode, disabled: locked(), onclick: () => { if (choices.mode !== mode) update(() => { choices.mode = mode; }); } });
            if (reset) return [h('h1', { text: reset.kind === 'tidy' ? 'Tidy automatic tags' : reset.kind === 'retag' ? 'Tag these files again' : reset.kind === 'cancel' ? 'Cancel organisation?' : 'Existing organisation' }), p(reset.description), ...(reset.evidence || []).map(v => p(v)),
                reset.kind === 'remove' ? check('include-protected', 'Also reset protected/manual decisions', includeProtected, v => { includeProtected = v; return previewReset(reset.pool, v); }, !!busy) : null,
                check('reset-confirm', 'I confirm this exact scope. Source files will not be deleted.', resetConfirmed, v => { resetConfirmed = v; paint(); }, !!busy),
                footer(button('Go back', () => { reset = null; resetConfirmed = false; paint(); }, 'quiet', !!busy), button('Apply confirmed change', applyReset, 'danger', !resetConfirmed || !!busy))];
            if (screen === 'review' && reviewer) return [reviewer.element];
            if (screen === 'choose') return [h('h1', { text: 'How would you like to set up?' }),
                h('div', { class: 'flow-toggle', role: 'group', 'aria-label': 'Setup mode' }, modeButton('automatic', 'Easy'), modeButton('guided', 'Advanced')),
                h('h3', { text: 'Media to organise' }),
                h('div', { class: 'media-grid' }, ...MEDIA.map(([id, title, icon]) => h('label', { class: 'media-choice ' + id },
                    h('input', control(`media-${id}`, { type: 'checkbox', checked: !!choices.pools[id], disabled: locked(), onchange: e => update(() => { if (e.target.checked) choices.pools[id] = defaults(id); else delete choices.pools[id]; }) })),
                    h('span', { class: 'icon', 'aria-hidden': 'true', text: icon }), h('div', {}, h('strong', { text: title }), h('small', { text: ['image', 'texture', 'gif'].includes(id) ? 'Light organisation' : info?.poolCounts?.[id] !== undefined ? info.poolCounts[id] + ' files' : 'Matching files checked before Start' }))))),
                details('Library folders', ...selected().map(id => details(name(id), folders(id)))),
                choices.mode === 'automatic' ? details('Organisation choices',...selected().map(id => details(name(id), options(id)))) : null,
                connectionsView(),
                p('Organising again replaces your existing organisation for the selected media. Your files and folders on this PC stay exactly where they are.', 'list-note'),
                !valid() ? p('Each selected media type needs folders and at least one job.', 'validation') : null,
                info?.total === 0 ? p('No matching files in the selected folders. Choose another folder or media type.', 'validation') : null,
                footer(button('Cancel', close, 'quiet', !!busy), button(choices.mode === 'guided' ? 'Start guided setup' : 'Go · Organise selected media', () => choices.mode === 'guided' ? navigate('folders', selected()[0]) : action('start'), 'primary', !canStart()))];
            if (screen === 'folders' || screen === 'options') return [h('div', { class: 'eyebrow', text: name(pool) + ' · ' + (screen === 'folders' ? 'Folders' : 'Organisation') }), h('h1', { text: screen === 'folders' ? 'Where are your ' + name(pool).toLowerCase() + '?' : 'Organise your ' + name(pool).toLowerCase() }),
                screen === 'folders' ? folders(pool) : options(pool), connectionsView(), footer(button('Back', () => navigate(screen === 'folders' ? 'choose' : 'folders'), 'quiet', !!busy),
                    button(screen === 'folders' ? 'Organisation choices' : 'Prepare ' + name(pool).toLowerCase(), () => screen === 'folders' ? navigate('options') : action(status.state === 'review' ? 'continue' : 'start'), 'primary', screen === 'folders' ? !choices.pools[pool]?.roots.length || !!busy : !!busy || !valid() || !(status.state === 'review' && !draftChanged) && (!info || !consent)))];
            if (screen === 'complete') return [h('div', { class: 'completion-page' }, h('span', { class: 'completion-mark', 'aria-hidden': 'true', text: status.state === 'cancelled' ? '■' : '✓' }), h('div', { class: 'eyebrow', text: status.state === 'review' ? name(status.reviewDivision) + ' prepared' : 'Selected media prepared' }), h('h1', { text: status.state === 'cancelled' ? 'Organisation cancelled' : 'Organisation complete' }),
                p(status.state === 'cancelled' ? 'Requests have settled. Saved changes remain available to review.' : 'Your media is ready. Review the organisation and make any corrections.')),
                footer(button('Finish', close, 'quiet', !!busy), [button('Review organisation', enterReview, 'primary', !!busy || status.reviewAvailable === false), status.state === 'review' ? button('Continue with ' + name(status.division), () => navigate('folders', status.division)) : button('Set up again', () => navigate('choose'))])];
            const v = progressValue(), current = legacy || status;
            const reasons = { authorization: 'Connection or sharing changed. Review and agree again.', budget: 'Monthly budget reached. Change the limit in Settings before resuming.', unavailable: 'A model, worker or catalogue is unavailable. Restore it before resuming.', store: 'Saved setup could not be read. No work was restarted.', conflict: 'Library changed. Refresh before resuming.', provider: 'Restore the selected AI connection before resuming.' };
            return [h('div', { class: 'eyebrow', text: legacy ? 'Recover previous organisation' : status.legacy ? 'Saved setup · original job order' : name(status.division || pool) + ' · Prepare' }), h('h1', { text: (busy !== 'Saving choices…' && busy) || ({ running: 'Preparing your library', paused: 'Organisation paused', blocked: 'Organisation needs attention', cancelling: 'Cancelling · waiting for requests to settle' })[current.state] || 'Preparing your library' }),
                h('div', { class: 'progress-head' }, h('span', { text: `${v.processed}${v.total !== null ? ' of ' + v.total : ''} file results processed` }), h('strong', { text: v.percent === null ? 'Preparing' : v.percent + '%' })), p(v.filename, 'current-task'), progressBar(v.percent, 'Preparation progress'), p(v.phase, 'current-task'), stages(),
                current.retryNotice || reasons[current.reason] ? p(current.retryNotice || reasons[current.reason], 'validation') : null, ['blocked', 'paused'].includes(current.state) ? connectionsView() : null,
                footer(dev() ? button('Continue browsing', () => { if (dev()) { visible = false; browse?.(); } }, 'quiet', !!busy) : p('Source files stay untouched.', 'list-note'),
                    [current.state === 'running' ? button('Pause', () => action('pause'), '', !!busy) : button(current.retryNotice ? 'Retry · possible extra cost' : 'Resume', () => action('resume'), '', !!busy || current.state === 'cancelling' || (current.retryNotice || legacy || current.reason === 'authorization') && !consent),
                        button('Cancel', () => { reset = { kind: 'cancel', description: 'Stop new requests and wait for requests already sent. Saved changes remain available to review. Sent requests may be billed.' }; resetConfirmed = false; paint(); }, 'danger', !!busy || current.state === 'cancelling')])];
        }
        function paint() {
            changed({ phase: busy ? 'starting' : status.state, status, canStart: canStart(), busy: !!busy });
            if (!choices || !visible) return;
            const v = progressValue(), processing = screen === 'run';
            const reviewed = screen === 'review' && reviewer ? reviewer.divisions() : [];
            const railKeys = id => e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reviewer.show(id); } };
            const rail = h('aside', { class: 'rail', 'aria-label': 'Selected media' }, h('div', { class: 'rail-title', text: 'Your library' }), ...MEDIA.map(([id, title], i) => reviewed.includes(id)
                ? h('div', { class: 'rail-entry reviewable ' + (id === pool ? 'current' : 'future'), role: 'button', tabindex: '0', 'aria-current': id === pool ? 'true' : null, 'aria-label': 'Review ' + title, onclick: () => reviewer.show(id), onkeydown: railKeys(id) },
                    h('span', { class: 'marker', text: '✓' }), h('div', {}, h('strong', { text: title }), h('small', { text: id === pool ? 'Review' : 'Prepared' })))
                : h('div', { class: 'rail-entry ' + (!choices.pools[id] ? 'not-selected' : id === pool ? 'current' : 'future') }, h('span', { class: 'marker', text: String(i + 1) }), h('div', {}, h('strong', { text: title }), h('small', { text: !choices.pools[id] ? 'Not selected' : id === status.division ? status.state : 'Selected' })))), p('Groups, artwork and tags live in Stock Browser. Your files stay in their original folders.', 'rail-note'));
            const top = screen === 'choose' || screen.startsWith('simple') ? null : h('nav', { class: 'stepbar', 'aria-label': 'Organisation steps' }, ...['Folders', 'Organisation', 'Prepare', 'Review'].map(title => h('div', { class: 'step', text: title }, title === 'Prepare' && processing ? progressBar(v.percent, 'Prepare summary') : null)));
            const container = $('#organizationGuideContent'), focused = root.document?.activeElement;
            const sameScreen = paintedScreen === screen;
            const focusControl = sameScreen && container.contains?.(focused) ? focused.getAttribute('data-control') : null;
            const buttonIndex = sameScreen && container.contains?.(focused) ? [...container.querySelectorAll('button')].indexOf(focused) : -1;
            const folds = sameScreen && container.querySelectorAll ? [...container.querySelectorAll('details')].map(el => el.open) : [];
            const body = h('main', { class: 'main' }, top, error ? h('p', { class: 'validation', role: 'alert', text: error }) : null, notice ? p(notice, 'notice') : null, ...content());
            const dlg = $('#organizationGuideDlg'), asking = screen === 'simple-done';
            dlg?.classList?.toggle('questions', asking);
            if (asking) container.replaceChildren(...content());
            else container.replaceChildren(screen.startsWith('simple') ? h('div', { class: 'layout simple' }, body) : h('div', { class: 'layout' }, rail, body));
            container.querySelectorAll?.('details').forEach((el, i) => { if (folds[i]) el.open = true; });
            const nextFocus = focusControl ? [...container.querySelectorAll('[data-control]')].find(el => el.getAttribute('data-control') === focusControl) : buttonIndex >= 0 ? container.querySelectorAll('button')[buttonIndex] : null;
            nextFocus?.focus({ preventScroll: true });
            paintedScreen = screen;
        }
        async function loadInfo() {
            const seq = ++sequence; consent = false;
            if (!choices || !selected().length || !valid()) { paint(); return; }
            paint();
            try { const value = await api.librarySetupInfo(disclosureRequest()); if (seq !== sequence) return; info = value; roots = value.roots || roots; rootCounts = value.rootCounts || rootCounts; error = ''; paint(); }
            catch (e) { if (seq === sequence) { error = 'Could not load setup: ' + e.message; paint(); } }
        }
        function receive(next) {
            if ((next.revision ?? 0) < (status.revision ?? 0)) return;
            const newRun = next.runId !== status.runId; status = next;
            if (next.reason === 'store') error = 'Saved setup could not be read. No work was restarted. Restore the saved setup before continuing.';
            if (newRun || next.state !== 'running') activity = '';
            if (active() || done(next) && next.runId) { legacy = null; if (!simple) { if (next.choices?.pools) choices = copy(next.choices); if (next.division) pool = next.division; screen = done(next) || next.state === 'review' ? screen === 'review' && !newRun ? 'review' : 'complete' : 'run'; } }
            if (newRun || next.reason === 'authorization') consent = false;
            if (next.reason === 'authorization') { draftChanged = true; error = 'Connection or sharing changed. Review and agree again.'; }
            paint();
        }
        function receiveOrganization(next) {
            if (active()) return;
            if (simple) pendingOrganization = !!next.canDiscardPending;
            else {
                legacy = next.pending || next.retryNotice || ['running', 'blocked'].includes(next.state) ? next : null;
                if (legacy) screen = 'run';
            }
            paint();
        }
        async function discoverRoots() {
            let value = await api.librarySetupInfo();
            roots = value.roots || []; rootCounts = value.rootCounts || {};
            if (!simple) return;
            // Only a scoped request carries per-type file counts.
            if (roots.length) value = await api.librarySetupInfo({ mode: 'automatic', pools: Object.fromEntries(MEDIA.map(([id]) => [id, defaults(id)])) });
            const before = poolCounts; poolCounts = value.poolCounts || {};
            for (const [id] of MEDIA) if ((poolCounts[id] || 0) > 0 && !(before[id] > 0)) ticked.add(id); // only newly populated types tick themselves
        }
        async function enter(value = {}) {
            context = value; visible = true; await ready; error = ''; notice = ''; reset = null;
            simple = !value.advanced && !value.pool && !value.target && !value.reset && !value.mode;
            screen = simple ? 'simple-choose' : 'choose';
            rebuildLayout = false; pendingOrganization = false; ticked = new Set(); poolCounts = {}; folderCount = {}; overview = null;
            try {
                await discoverRoots(); const current = await api.librarySetupStatus();
                choices = init(current.runId && !done(current) ? current.choices || current : choices || settings().librarySetupChoices);
                if (value.pool && !current.runId) choices.pools = { [value.pool]: choices.pools[value.pool] || defaults(value.pool) };
                if (value.target) { if (!reviewer || !MEDIA.some(m => m[0] === value.target.division)) { choices.pools = {}; throw Error('Choose one media type to review. No wider setup was started.'); } receive(current); return openReview([value.target.division], 'Library'); }
                if (value.mode && !active()) choices.mode = value.mode;
                pool = selected()[0] || 'video'; receive(current);
                if (simple && !active()) {
                    pendingOrganization = !!(await api.organizeStatus()).canDiscardPending;
                } else if (!active() && !done(current)) {
                    receiveOrganization(await api.organizeStatus());
                    // A stuck previous job must not trap setup: drop it so a new setup starts at 0.
                    if (legacy?.state === 'blocked' && legacy.reason !== 'store' && !(legacy.reasons || []).includes('store')) { await api.organizeCancel(); legacy = null; screen = simple ? 'simple-choose' : 'choose'; }
                }
                if (simple) {
                    await loadOverview(); loadFolderCounts(); paint(); return;
                }
                await loadInfo();
                if (value.reset) {
                    if (active() || !MEDIA.some(m => m[0] === value.pool)) throw Error('Pause or finish the running setup, then choose one media type to reset.');
                    choices.pools[value.pool] ||= defaults(value.pool); pool = value.pool; await previewReset(value.pool);
                }
            } catch (e) { error = 'Could not open setup: ' + e.message; }
            paint();
        }
        function navigate(next, id = pool) { pool = id; screen = next; paint(); }
        async function action(kind) {
            if (busy || kind === 'start' && !canStart() || kind === 'continue' && draftChanged && (!consent || !info)) return;
            if (kind === 'resume' && (legacy || status.reason === 'authorization' || status.retryNotice) && !consent) return;
            busy = kind === 'start' ? 'Starting…' : kind === 'resume' ? 'Resuming…' : kind === 'cancel' ? 'Cancelling…' : 'Saving…';
            if (kind === 'start') screen = 'run'; error = ''; paint();
            try {
                if (!await flushCredentials()) throw Error('Save your connection before continuing.');
                if (legacy) {
                    if (kind === 'pause') receiveOrganization(await api.organizePause());
                    // A recovered job has no live run, so cancelling leaves its status blocked and the same page back. Leave setup instead.
                    else if (kind === 'cancel') { await api.organizeCancel(); legacy = null; busy = ''; return close(); }
                    else { const next = await api.librarySetupInfo(disclosureRequest()); if (next.authorization !== info?.authorization) { await loadInfo(); throw Error('Connection or sharing changed. Review and agree again.'); } receiveOrganization(await api.organizeStart({ retry: true })); }
                    return;
                }
                const identity = { runId: status.runId, expectedRevision: status.revision };
                if (kind === 'pause') return receive(await api.librarySetupPause(identity));
                if (kind === 'cancel') return receive(await api.librarySetupCancel(identity));
                if (kind === 'continue' && !draftChanged) return receive(await api.librarySetupContinue(identity));
                const fresh = await api.librarySetupInfo(request());
                if (fresh.authorization !== info?.authorization) { await loadInfo(); throw Error('Connection or sharing changed. Review and agree again.'); }
                if (kind === 'start') { receive(await api.librarySetupStart({ ...request(), authorization: info.authorization, expectedRevision: status.revision })); if (status.reason !== 'authorization') draftChanged = false; }
                else if (kind === 'continue') { receive(await api.librarySetupContinue({ ...identity, choices: request(), authorization: info.authorization })); if (status.reason !== 'authorization') draftChanged = false; }
                else receive(await api.librarySetupResume({ ...identity, ...(status.retryNotice ? { retry: true } : {}), ...(status.reason === 'authorization' ? { authorization: info.authorization } : {}) }));
            } catch (e) { error = 'Could not update setup: ' + e.message; if (!status.runId && !legacy) screen = 'choose'; }
            finally { busy = ''; paint(); }
        }
        async function close() {
            if (busy) return false;
            if ((legacy || status).state === 'running' && !simple) { await action('pause'); if ((legacy || status).state === 'running') return false; }
            if (!await flushCredentials()) return false;
            // Leaving early discards the unsaved draft; a cancelling run settles in the background, so leaving is allowed.
            if (!active() && !legacy) choices = null;
            const state = (legacy || status).state;
            visible = false; await library?.({ ...context, cancelled: !done(status) || state === 'cancelled' || state === 'cancelling', returnOnly: true }); return true;
        }
        async function enterReview() {
            if (!(done(status) || status.state === 'review') || status.reviewAvailable === false) return;
            // Cancellation reviews only pools with settled work; guided review covers the pool that just finished.
            const settled = id => (status.stages || []).some(s => s.division === id && (s.processed > 0 || ['completed', 'completed-with-exceptions'].includes(s.state)));
            const divisions = status.state === 'review' ? [status.reviewDivision] : status.state === 'cancelled' && (status.stages || []).some(s => s.division) ? status.divisions.filter(settled) : status.divisions;
            if (reviewer) {
                if (!divisions?.length) { notice = 'No organisation was saved before cancelling, so there is nothing to review.'; paint(); return; }
                return openReview(divisions, status.state === 'review' ? `Media ${selected().indexOf(status.reviewDivision) + 1} of ${selected().length}` : status.state === 'cancelled' ? 'Organisation cancelled' : 'Setup complete');
            }
            if (!review) { notice = 'Review is unavailable. You can finish and browse your Library.'; paint(); return; }
            await review({ ...context, runId: status.runId, divisions, status, continue: () => navigate('folders', status.division) });
        }
        function openReview(divisions, eyebrow) {
            screen = 'review'; pool = divisions[0]; notice = ''; error = '';
            const guidedNext = () => status.state === 'review' && status.division && status.division !== status.reviewDivision
                ? { label: 'Continue with ' + name(status.division), run: () => navigate('folders', status.division) } : null;
            const opened = reviewer.open({ divisions, division: context.target?.division || divisions[0], target: context.target, eyebrow, finish: close, next: guidedNext,
                changed: id => { pool = id; if (screen === 'review') paint(); } });
            paint();
            return opened;
        }
        async function previewReset(id, protectedItems = false, kind = 'remove') {
            if (locked() || active()) return;
            busy = 'Checking organisation…'; paint();
            try {
                if (kind === 'rebuild') {
                    const selectedChoices = { mode: choices.mode, pools: { [id]: choices.pools[id] } };
                    const preview = await api.librarySetupRebuild({ choices: selectedChoices, apply: false });
                    reset = { kind, pool: id, token: preview.confirmation, choices: selectedChoices, description: `${name(id)} · ${preview.files} scoped files; ${preview.changed} AI placements will be cleared for rebuilding. Manual groups, placements, accepted album details and exclusions remain protected. Original files stay untouched. Start Organise media afterwards to rebuild. Undo restores this change.` };
                    resetConfirmed = false; return;
                }
                const scope = await api.librarySetupScope({ mode: choices.mode, pools: { [id]: choices.pools[id] } });
                if (!scope.keys.length) throw Error('No matching files in these folders.');
                const plan = await api.organizePreview({ mode: 'remove', scope: id, target: { assetKeys: scope.keys }, includeProtected: kind === 'remove' && protectedItems });
                if (plan.outcomes?.failed) throw Error('Could not check organisation. Refresh and try again.');
                const removal = plan.proposals?.find(p => p.id === 'remove-scope' && p.status === 'changed');
                if (!removal) throw Error('No organisation changes in this scope.');
                reset = { kind, pool: id, plan: plan.id, evidence: [removal.why || '', ...(removal.counts ? [] : removal.evidence || [])].filter(Boolean), description: `${name(id)} · ${scope.keys.length} files in selected folders. ${kind === 'rebuild' ? 'Clear AI-owned organisation; manual choices stay protected. Rerun Organise media after this change.' : 'Reset organisation in this exact scope. Protected/manual decisions are kept unless explicitly included.'} Source files stay untouched. Undo restores organisation.` };
                includeProtected = protectedItems; resetConfirmed = false;
            } catch (e) { error = e.message; reset = null; }
            finally { busy = ''; paint(); }
        }
        async function maintenance(id, kind, apply) {
            if (locked()) return;
            busy = 'Checking tags…'; paint();
            try {
                const value = await api.librarySetupMaintenance({ choices: { mode: choices.mode, pools: { [id]: choices.pools[id] } }, action: kind, apply, ...(apply ? { confirmation: reset.token } : {}) });
                if (apply) { reset = null; notice = 'Tag maintenance saved. Start the selected tagging job to analyse files again.'; }
                else { reset = { kind, pool: id, token: value.confirmation, description: `${name(id)} · ${value.files} files. ${kind === 'tidy' ? value.removed + ' rare tags and ' + value.merged + ' tag families will be tidied.' : 'Forget automatic analysis signatures in this scope.'} Manual tags and exclusions stay protected.` }; resetConfirmed = false; }
            } catch (e) { error = e.message; reset = null; }
            finally { busy = ''; paint(); }
        }
        async function applyReset() {
            if (!reset || !resetConfirmed || busy) return;
            if (reset.kind === 'cancel') { reset = null; return action('cancel'); }
            if (['tidy', 'retag'].includes(reset.kind)) return maintenance(reset.pool, reset.kind, true);
            busy = 'Saving organisation…'; paint();
            try {
                if (reset.kind === 'rebuild') await api.librarySetupRebuild({ choices: reset.choices, apply: true, confirmation: reset.token });
                else await api.organizeApply({ id: reset.plan, picks: [{ id: 'remove-scope' }] });
                reset = null; notice = 'Organisation reset. Source files stay untouched. Ctrl/Cmd+Z in Library restores the change.'; await loadInfo();
            }
            catch (e) { reset = null; error = 'Refresh the scope and preview again: ' + e.message; }
            finally { busy = ''; paint(); }
        }
        function progress(value) { if ((legacy || status).state !== 'running') return; activity = String(value?.label || '').slice(0, 512); paint(); }
        api.onLibrarySetupStatus(receive); api.onOrganizationStatus(receiveOrganization);
        const ready = api.librarySetupStatus().then(receive).catch(e => { error = 'Could not recover setup: ' + e.message; });
        return { ready, enter, key: answerKey, canStart, progress, close, reviewing: () => visible && screen === 'review' && !!reviewer, refreshInfo: () => choices ? loadInfo() : Promise.resolve(), start: () => action('start'), getStatus: () => status };
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = create;
    else root.LibrarySetupUI = create;
})(typeof window !== 'undefined' ? window : globalThis);
