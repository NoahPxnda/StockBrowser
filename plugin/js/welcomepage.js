// First-run Welcome page: Library folder, download tools, site keys. Every control reuses the Settings code.
(function () {
    const TOOL_NAME = { ytdlp: 'yt-dlp', ffmpeg: 'ffmpeg' };

    // The footer states facts. tools: { ytdlp, ffmpeg } as 'looking' | 'ok' | 'missing' | 'failed' | 'installing'.
    function readyLine({ sites, tools, offline }) {
        const states = Object.values(tools), count = `Ready · ${sites} sites`;
        const line = (cls, text) => ({ cls, text, start: offline ? 'Open my Library' : 'Start searching' });
        if (offline) return line('warn', 'Offline');
        if (states.includes('looking')) return line('busy', 'Checking your computer');
        if (states.includes('installing')) return line('busy', `${count} · installing`);
        const missing = Object.keys(tools).filter(t => tools[t] !== 'ok').map(t => TOOL_NAME[t]);
        return missing.length ? line('warn', `${count} · ${missing.join(' and ')} missing`) : line('ok', count);
    }

    if (typeof module !== 'undefined' && module.exports) { module.exports = { readyLine }; return; }

    // Display order of the key rows, grouped by media type.
    const KEY_GROUPS = [
        ['Video and photos', [['pixabay', 'Video and photos'], ['pexels', 'Video and photos'], ['unsplash', 'Photos'], ['youtube', 'Video'], ['brave', 'Images from the web']]],
        ['Music', [['jamendo', 'Music']]],
        ['Sound', [['freesound', 'Sound effects']]],
        ['GIFs', [['giphy', 'GIFs and stickers']]],
    ];
    const FS_ACCESS = 'https://freesound.org/home/app_permissions/';

    window.createWelcomePage = function createWelcomePage(ctx) {
        const { api, $, state, h, icon, siteOn, siteUsable, saveSettings, SAVE_LABEL, saveDirOf, credentialRow, checkKey, flushCredentials,
            toggleFreesound, freesoundStateText, keyGuide, onStart } = ctx;
        const dlg = $('#welcomePage');
        const offline = () => navigator.onLine === false;
        let firstRun = false;

        const setStatus = (el, cls, text) => { // one persistent live node per row; only real changes are announced
            const name = `wl-status ${cls}`.trim();
            if (el.textContent === text && el.className === name) return;
            el.className = name; el.textContent = text;
        };
        const focusStatus = el => { el.setAttribute('tabindex', '-1'); el.focus(); };

        // ---------- 1. Library folder ----------
        function hint(text, bad) {
            const el = $('#wlFolderHint');
            el.hidden = !text; el.textContent = text; el.className = 'wl-sub ' + (bad ? 'bad' : 'saved');
        }
        async function chooseFolder(call, focusId) {
            hint('');
            if (!await flushCredentials()) return;
            const before = JSON.stringify([state.settings.libraryDir, state.settings.saveDirs]);
            try {
                state.settings = await call();
                if (JSON.stringify([state.settings.libraryDir, state.settings.saveDirs]) !== before) hint('Saved.');
            } catch (e) { hint(e.message, true); }
            paintFolders(focusId);
        }
        function paintFolders(focusId) {
            const s = state.settings, own = s.saveDirs || {}, root = s.libraryDir || '';
            $('#wlFolderPath').textContent = root; $('#wlFolderPath').title = root;
            $('#wlKindList').replaceChildren(...Object.keys(SAVE_LABEL).map(g => {
                const label = SAVE_LABEL[g], path = saveDirOf(g, s), custom = !!own[g];
                const short = !custom && root && path.startsWith(root) ? 'Library' + path.slice(root.length) : path;
                const reset = custom ? h('button', { type: 'button', class: 'btn sm ghost', text: 'Default', 'aria-label': `Use the default ${label} folder`, 'data-f': `r-${g}`,
                    onclick: () => chooseFolder(() => api.chooseSaveDir(g, true), `c-${g}`) }) : h('span');
                const change = h('button', { type: 'button', class: 'btn sm', text: 'Change…', 'aria-label': `Change the ${label} folder`, 'data-f': `c-${g}`,
                    onclick: () => chooseFolder(() => api.chooseSaveDir(g, false), `c-${g}`) });
                return h('div', { class: 'wl-kind' + (custom ? ' own' : '') }, h('span', { text: label }), h('code', { dir: 'ltr', text: short, title: path }), reset, change);
            }));
            if (focusId) dlg.querySelector(`[data-f="${focusId}"]`)?.focus();
            const n = Object.keys(SAVE_LABEL).filter(g => own[g]).length;
            $('#wlKindsSummary').textContent = n ? `${n} in ${n === 1 ? 'its' : 'their'} own folder` : 'All inside the Library folder';
        }
        $('#wlFolderChange').addEventListener('click', () => chooseFolder(() => api.chooseLibraryDir()));

        // ---------- 2. Download tools ----------
        const tools = {};
        for (const row of dlg.querySelectorAll('.wl-tool')) {
            const t = row.dataset.tool;
            const st = h('span', { class: 'wl-status busy', role: 'status', text: 'Looking' });
            const btn = h('button', { type: 'button', class: 'btn sm', text: 'Install', hidden: true, onclick: () => install(t, true) });
            row.querySelector('.actions').append(st, btn);
            tools[t] = { state: 'looking', text: 'Looking', st, btn };
        }
        const toolStates = () => Object.fromEntries(Object.entries(tools).map(([t, r]) => [t, r.state]));
        function paintTool(t, status, text) {
            const r = tools[t];
            r.state = status; r.text = text;
            const again = status === 'failed';
            r.btn.hidden = !(status === 'missing' || again);
            r.btn.textContent = again ? 'Try again' : 'Install';
            r.btn.setAttribute('aria-label', again ? `Try installing ${TOOL_NAME[t]} again` : `Install ${TOOL_NAME[t]}`);
            setStatus(r.st, { ok: 'ok', missing: 'idle', looking: 'busy', installing: 'busy', failed: 'err' }[status],
                status === 'missing' && offline() ? 'Not found · needs internet' : text);
            paintToolsCard();
        }
        function paintToolsCard() {
            const names = Object.keys(tools);
            const missing = names.filter(t => ['missing', 'failed'].includes(tools[t].state));
            const installing = names.filter(t => tools[t].state === 'installing');
            const card = $('#wlCardTools'), title = $('#wlHTools');
            for (const t of names) { tools[t].btn.disabled = offline(); tools[t].btn.title = offline() ? 'Needs internet' : ''; }
            if (names.some(t => tools[t].state === 'looking')) { card.dataset.state = 'busy'; title.textContent = 'Looking for the download tools…'; }
            else if (installing.length) {
                card.dataset.state = missing.length ? 'todo' : 'busy';
                title.textContent = `Installing ${installing.length === 2 ? 'the download tools' : TOOL_NAME[installing[0]]}…`;
            } else if (missing.length) { card.dataset.state = 'todo'; title.textContent = missing.length === 2 ? 'Install the download tools' : `Install ${TOOL_NAME[missing[0]]}`; }
            else { card.dataset.state = 'ok'; title.textContent = 'Download tools ready'; }
            $('#wlToolsAll').hidden = missing.length < 2;
            $('#wlToolsAll').disabled = offline();
            paintReady();
        }
        // Looks at the given tools; an install in progress keeps its own status.
        async function checkTools(names = Object.keys(tools)) {
            let found;
            try { found = await api.toolStatus(); } catch (e) {
                for (const t of names) if (tools[t].state !== 'installing') paintTool(t, 'failed', e.message);
                return;
            }
            for (const t of names) {
                if (tools[t].state === 'installing') continue;
                const { ok, message, needsDeno } = found[t];
                paintTool(t, ok && !needsDeno ? 'ok' : 'missing', ok ? message || 'Found' : 'Not found');
            }
        }
        async function install(t, fromButton) {
            const r = tools[t];
            if (r.state === 'ok' || r.state === 'installing' || offline()) return;
            const hadFocus = fromButton && document.activeElement === r.btn;
            paintTool(t, 'installing', `Installing ${TOOL_NAME[t]}…`);
            if (hadFocus) focusStatus(r.st);
            try {
                await (t === 'ytdlp' ? api.installYtdlp() : api.installFfmpeg());
                const { ok, message, needsDeno } = (await api.toolStatus())[t];
                paintTool(t, ok && !needsDeno ? 'ok' : 'failed', ok ? message || 'Installed' : message || 'Installed, but not found');
            } catch (e) { paintTool(t, 'failed', e.message); }
            if (hadFocus) (r.state === 'failed' ? r.btn : r.st).focus();
        }
        // Install both hides itself, so focus moves to the first row's live status instead of falling to <body>.
        $('#wlToolsAll').addEventListener('click', async () => {
            focusStatus(tools.ytdlp.st);
            // One after the other: two WinGet / download jobs at once get in each other's way.
            for (const t of Object.keys(tools)) await install(t);
        });
        $('#wlPathsToggle').addEventListener('click', e => {
            const open = $('#wlPaths').hidden;
            $('#wlPaths').hidden = !open;
            e.currentTarget.setAttribute('aria-expanded', String(open));
        });
        for (const [id, t] of [['#wlPathYtdlp', 'ytdlp'], ['#wlPathFfmpeg', 'ffmpeg']]) {
            const input = $(id), setting = t + 'Path';
            input.addEventListener('change', async () => {
                const value = input.value.trim().replace(/^"|"$/g, '');
                if (value === (state.settings[setting] || '') || tools[t].state === 'installing') return;
                try { state.settings = await saveSettings({ [setting]: value }); } catch (e) {
                    paintTool(t, 'failed', e.message); // main rejects a wrong program
                    return;
                }
                await checkTools([t]);
            });
        }

        // ---------- 3. Sites ----------
        const rows = []; // { src, c }
        function freesoundBox(onChange) {
            const cid = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'Paste your Client ID', 'aria-label': 'Freesound Client ID' });
            const go = h('button', { type: 'button', class: 'btn sm' });
            const st = h('span', { class: 'wl-status', role: 'status' });
            const paint = () => {
                const on = !!state.settings.freesoundToken;
                go.textContent = on ? 'Log out' : 'Log in to Freesound';
                go.disabled = offline() || !on && !cid.value.trim();
                cid.disabled = offline();
                setStatus(st, on ? 'ok' : 'idle', freesoundStateText(state.settings));
                onChange(on);
            };
            cid.addEventListener('input', () => { go.disabled = offline() || !state.settings.freesoundToken && !cid.value.trim(); });
            go.addEventListener('click', async () => {
                const out = !!state.settings.freesoundToken;
                go.disabled = true;
                if (!out) setStatus(st, 'busy', 'Freesound is open. Click Authorize there.');
                try {
                    if (!await flushCredentials()) return paint();
                    await toggleFreesound(out ? undefined : cid.value.trim());
                    paint();
                } catch (e) { paint(); setStatus(st, 'err', e.message); }
            });
            const box = h('div', { class: 'wl-fs' },
                h('div', { class: 'line' }, cid, go),
                h('div', { class: 'foot' }, st, h('a', { href: FS_ACCESS, text: 'Manage access ↗', onclick: e => { e.preventDefault(); api.openExternal(FS_ACCESS); } })));
            return { box, paint: () => { if (document.activeElement !== cid) cid.value = state.settings.freesoundClientId || ''; paint(); } };
        }
        function keyRow(src, what) {
            const { name: id, label } = src;
            const c = credentialRow(src, 'welcome');
            const named = window.Welcome.keyHowTo(id)?.credential || '';
            const cred = id === 'freesound' ? 'API key' : /client id/i.test(named) ? 'Client ID' : 'key';
            c.input.id = `wl-key-${id}`;
            c.input.placeholder = `Paste your ${cred}`;
            c.test.className = 'btn sm';
            c.test.setAttribute('aria-label', `Test the ${label} ${cred}`);
            c.retry.className = 'btn sm';
            c.input.addEventListener('input', e => { if (e.inputType === 'insertFromPaste') checkKey(c.input); });
            c.input.addEventListener('keydown', e => { if (e.key === 'Enter') checkKey(c.input); });
            const originals = h('span', { class: 'on', text: 'Originals on', hidden: true });
            const fs = id === 'freesound' ? freesoundBox(on => { originals.hidden = !on; }) : null;
            const guideSlot = h('div', { id: `wl-guide-${id}` });
            const help = h('button', { type: 'button', class: 'key-help', 'aria-expanded': 'false', 'aria-controls': guideSlot.id,
                text: `How do I get ${/^[AEIOU]/i.test(label) ? 'an' : 'a'} ${label} ${cred}?` });
            const toggle = show => {
                help.setAttribute('aria-expanded', String(show));
                const guide = show ? keyGuide(src) : null;
                // Freesound: the Client ID box replaces the guide's last button, right under the steps that mention it.
                if (guide && fs) {
                    const acts = guide.querySelectorAll('.kact');
                    if (acts.length > 1) acts[acts.length - 1].replaceWith(fs.box); else guide.append(fs.box);
                    fs.paint();
                }
                guideSlot.replaceChildren(guide || '');
            };
            help.addEventListener('click', () => toggle(help.getAttribute('aria-expanded') !== 'true'));
            guideSlot.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); toggle(false); help.focus(); } });
            const fields = h('fieldset', {}, c.input, c.test, c.retry); // disabled as one while offline
            rows.push({ src, c, fields, fs });
            fs?.paint();
            return h('div', { class: 'wl-key' },
                h('div', { class: 'wl-row' }, h('label', { class: 'name', for: c.input.id }, label, h('small', {}, what, originals)), fields, c.out),
                c.error, help, guideSlot);
        }
        function buildKeys() {
            if (rows.length) return;
            for (const [group, list] of KEY_GROUPS) {
                const found = list.map(([id, what]) => [state.sources.find(s => s.name === id), what]).filter(([src]) => src);
                if (found.length) $('#wlKeys').append(h('h3', { class: 'wl-group', text: group }), ...found.map(([src, what]) => keyRow(src, what)));
            }
        }
        function paintSites() {
            const free = state.sources.filter(s => !s.needsKey && s.name !== 'folders' && siteOn(s.name));
            $('#wlFree').replaceChildren(h('b', {}, icon('i-check'), 'Works now, no key'), ...free.map(s => h('span', { class: 'chip', text: s.label })));
            $('#wlCardSites').dataset.state = rows.some(r => r.c.out.classList.contains('connected')) ? 'ok' : 'optional';
            paintReady();
        }

        // ---------- footer ----------
        function paintReady() {
            const line = readyLine({ sites: state.sources.filter(s => s.name !== 'folders' && siteUsable(s.name)).length, tools: toolStates(), offline: offline() });
            setStatus($('#wlReady'), line.cls, line.text);
            $('#wlStart').textContent = line.start;
        }
        function paintOffline() {
            $('#wlOffline').hidden = !offline();
            $('#wlSitesNote').textContent = offline() ? 'These work once you are back online.' : 'Many sites work right away. A free key unlocks the largest libraries.';
            for (const r of rows) { r.fields.disabled = offline(); r.fs?.paint(); }
            for (const [t, r] of Object.entries(tools)) if (r.state === 'missing') paintTool(t, 'missing', 'Not found');
            paintToolsCard();
        }

        // ---------- open / close ----------
        function open({ first = false } = {}) {
            if (dlg.open) return;
            firstRun = first;
            hint('');
            buildKeys();
            for (const r of rows) credentialRow(r.src, 'welcome'); // refresh values and remembered results
            paintFolders();
            paintSites();
            paintOffline();
            $('#wlPathYtdlp').value = state.settings.ytdlpPath || '';
            $('#wlPathFfmpeg').value = state.settings.ffmpegPath || '';
            dlg.showModal();
            dlg.focus(); // or Chrome focuses the scroll area and may ring it
            dlg.querySelector('.wl-scroll').scrollTop = 0;
            for (const [t, r] of Object.entries(tools)) if (r.state !== 'installing') paintTool(t, 'looking', 'Looking');
            checkTools();
        }
        async function close() {
            if (!dlg.open || !await flushCredentials()) return;
            try { state.settings = await saveSettings({ welcomeDone: true }); } catch { /* shown again next launch */ }
            dlg.close();
            if (firstRun) { firstRun = false; onStart(offline()); }
        }
        // Only Start searching and Esc leave the page; a click beside it (the title bar) does not.
        dlg.addEventListener('cancel', e => e.preventDefault());
        dlg.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close(); } });
        $('#wlStart').addEventListener('click', close);
        document.addEventListener('sb-availability', () => { if (dlg.open) paintSites(); });
        for (const type of ['online', 'offline']) window.addEventListener(type, () => { if (dlg.open) paintOffline(); });

        return { open, close };
    };
})();
