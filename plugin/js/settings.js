// The Settings dialog (all its pages, search, the key checks) and the welcome flow's Sites / Organize / AI steps that share its painters.
// app.js creates it once with the panel's helpers; `ui` holds the few values both files change (see its declaration in app.js).
window.StockSettings = function createSettings(ctx) {
    const { api, $, ui, SITE_LABEL, state, h, icon, devOn, toast, SITE_WHAT, siteOn, hasKey, siteUsable, siteKinds, savePrefs, buildTabs, syncControls, paintMusicLayout, ctl, runSearch, hover, pick, LV, applyLibView, leavePlaylistView, setTags, paintWelcomeFolders, RESERVED_KEYS, actions, paintCollBar, refreshAllFlags, clearOrganizationChanges } = ctx;

    // ---------- settings ----------
    const form = $('#settingsForm');
    const fieldBaseline = new WeakMap();
    let writing = Promise.resolve();
    // All Settings writes share a queue, including credentials and scoped actions.
    function saveSettings(patch) {
        const next = writing.then(() => api.saveSettings(typeof patch === 'function' ? patch() : patch));
        writing = next.catch(() => {});
        return next;
    }
    const fieldValue = el => el.type === 'checkbox' ? (el.name === 'hideHelp' ? !el.checked : !!el.checked)
        : el.type === 'range' || el.type === 'number' || el.name.startsWith('sa.') ? (el.value === '' ? '' : Number(el.value)) : el.value.trim();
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
        try { state.settings = await saveSettings({ shortcuts: next }); flashSaved(); } catch (err) { toast(err.message, 'err'); }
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
        for (const tag of form.querySelectorAll('.appearance-tag')) tag.hidden = !form.elements.tagsOnCards.checked;
        for (const box of form.querySelectorAll('[data-choices]')) {
            const name = box.dataset.choices, input = form.elements[name], swatch = !A.CHOICES[name];
            const focused = box.contains(document.activeElement);
            const custom = swatch && A.derive(input.value) && !A.PRESETS.includes(input.value) ? [input.value] : [];
            const items = swatch ? (name === 'playheadColor' ? ['', ...custom, ...A.PRESETS] : [...custom, ...A.PRESETS]) : A.CHOICES[name];
            box.replaceChildren(...items.map(v => {
                const label = swatch ? (v || 'Match main colour') : CHOICE_LABEL[v];
                const b = h('button', { type: 'button', class: swatch ? 'swatch' + (v ? '' : ' none') : 'preview-card', role: 'radio', title: label, 'aria-label': label, 'aria-checked': String(input.value === v) });
                if (swatch) {
                    if (v) b.style.background = v;
                    if (name === 'playheadColor') { b.classList.add('playhead-sample'); b.style.setProperty('--sample-color', v || 'var(--accent)'); b.innerHTML = A.preview('playheadStyle', 'line'); }
                } else b.innerHTML = A.preview(name, v) + `<span>${label}</span>`;
                b.addEventListener('click', () => { input.value = v; paintChoices(); input.dispatchEvent(new Event('change', { bubbles: true })); });
                return b;
            }));
            if (focused) box.querySelector('[aria-checked=true]')?.focus({ preventScroll: true });
        }
    }
    $('#appearanceReset').addEventListener('click', async () => {
        try { state.settings = await saveSettings({ ...window.StockAppearance.DEFAULTS }); } catch (e) { toast(e.message, 'err'); return; }
        flashSaved();
        for (const key of window.StockAppearance.KEYS) {
            const el = form.elements[key];
            el.value = state.settings[key];
            fieldBaseline.set(el, fieldValue(el));
        }
        paintAppearance(); paintChoices();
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
            if (el.type === 'checkbox') el.checked = el.name === 'hideHelp' ? !s.hideHelp : !!s[el.name];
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
        for (const el of form.elements) if (el.name && el.tagName !== 'BUTTON') fieldBaseline.set(el, fieldValue(el));
    }

    // ---------- Settings → AI ----------
    const AI_KEYS = { anthropic: 'https://console.anthropic.com/settings/keys', openai: 'https://platform.openai.com/api-keys', gemini: 'https://aistudio.google.com/apikey', deepseek: 'https://platform.deepseek.com/api_keys' };
    const AI_LOCAL = { ollama: ['http://localhost:11434/v1', 'https://ollama.com/download'], lmstudio: ['http://localhost:1234/v1', 'https://lmstudio.ai/'] };
    const AI_NAMES = { anthropic: 'Claude (Anthropic)', openai: 'OpenAI', gemini: 'Google Gemini', deepseek: 'DeepSeek', ollama: 'Ollama (on this computer)', lmstudio: 'LM Studio (on this computer)' };
    const aiCards = {};
    const aiBaseline = new WeakMap();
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
        $('#aiProviderRow').hidden = false;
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
            for (const field of ['key', 'server', 'model']) if (document.activeElement !== c[field]) aiBaseline.set(c[field], c[field].value);
        }
        $('#aiAskBox').hidden = !p;
        paintAiStatus();
    }
    async function saveAiField(p, field, value) {
        const patch = () => ({ [field]: { ...(state.settings[field] || {}), [p]: value.trim() } });
        const modelChanged = field === 'aiModels' && p === state.settings.aiProvider && (state.settings.aiModels || {})[p] !== value.trim();
        try {
            state.settings = await saveSettings(patch);
            aiBaseline.set(aiCards[p][{ aiKeys: 'key', aiServers: 'server', aiModels: 'model' }[field]], value);
            flashSaved();
            if (modelChanged) { ui.aiPending = true; if (state.settings.aiEngine === 'provider') ui.aiSwapped = true; }
            return true;
        } catch (e) { toast(e.message, 'err'); return false; }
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
                else if (r.regrouped) { clearOrganizationChanges(); leavePlaylistView(); if (state.site === 'folders') runSearch(true); }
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
        await saveSettings({ aiTagging: false }).catch(() => {});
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
                    ui.rareTags = false;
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
        const i = ui.aiInfo;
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
        try { state.settings = await saveSettings(patch); flashSaved(); } catch (e) { toast(e.message, 'err'); }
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
        ui.welcomeTools = await api.toolStatus().catch(() => ui.welcomeTools); paintWelcomeSites();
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
            if (await applySettings()) paintTools();
        });
    }
    // ---------- sites and keys ----------
    // Sites by what they offer. Sites that need a key you haven't added aren't listed: they wait under
    // "Add a key to use these sites" and move here once their key works.
    const SITE_GROUPS = [
        ['Video & photos', ['pexels', 'pixabay', 'unsplash', 'flickr', 'nasa', 'youtube', 'coverr', 'europeana', 'loc']],
        ['Sound & music', ['freesound', 'jamendo', 'archive', 'openverse', 'ccmixter', 'sfxmint', 'magnific']],
        ['GIFs', ['giphy', 'klipy']],
        ['Textures & art', ['polyhaven', 'ambientcg', 'texel3d', 'matlib', 'met', 'cleveland', 'smithsonian', 'wikimedia']],
        ['Paid (your own account)', ['shutterstock']],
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
        const groups = [...SITE_GROUPS, ['Other', state.sources.map(x => x.name).filter(n => n !== 'folders' && !listed.has(n))]];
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
                    h('span', {}, src.label, needKey ? h('button', { type: 'button', class: 'link site-add-key', text: 'Add API key', onclick: () => {
                        showSettingsPage('sites');
                        const input = form.elements[src.keySetting];
                        for (let node = input; node; node = node.parentElement) if (node.matches('details')) node.open = true;
                        input?.scrollIntoView({ block: 'center' }); input?.focus();
                    } }) : null, ' ', h('span', { class: 'what', text: what })),
                    h('input', { type: 'checkbox', 'data-on': src.name, checked: siteOn(src.name), disabled: needKey, 'aria-label': `${src.label} on` }),
                    h('input', { type: 'checkbox', 'data-all': src.name, checked: !notInAll.includes(src.name), disabled: needKey, 'aria-label': `${src.label} in All` })));
            }
        }
        $('#siteToggles').replaceChildren(...rows);
        const folders = state.sources.find(s => s.name === 'folders');
        $('#folderSiteToggle').replaceChildren(...(folders ? [h('label', { class: 'set-row' }, h('span', { text: 'Include Your folders in All searches' }), h('input', { type: 'checkbox', 'data-all': 'folders', checked: !notInAll.includes('folders') })),
            h('label', { class: 'set-row' }, h('span', { text: 'Enable Your folders' }), h('input', { type: 'checkbox', 'data-on': 'folders', checked: siteOn('folders') }))] : []));
    }

    function paintKeys() {
        const s = state.settings;
        const keyed = state.sources.filter(x => x.needsKey);
        const freesoundExtras = $('#freesoundExtras'), shutterstockExtras = $('#shutterstockExtras');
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
                out, src.name === 'freesound' ? freesoundExtras : src.name === 'shutterstock' ? shutterstockExtras : null);
        };
        const hasKey = x => !!(s[x.keySetting] || '').trim();
        // Last.fm isn't a search site: its key only fills in music moods, so it sits in its own group.
        const lastfm = { name: 'lastfm', label: 'Last.fm', keySetting: 'lastfmKey', keyUrl: 'https://www.last.fm/api/account/create', paid: false };
        $('#keyRows').replaceChildren(
            h('p', { class: 'muted small', text: 'Short on time? The sites tagged Recommended are free, instant and cover most projects. A site switches on as soon as its key works.' }),
            ...keyGroupBlocks(keyed, x => x.name, row, hasKey),
            h('div', { class: 'key-group' }, h('h4', { text: 'Music moods' }), row(lastfm)));
        for (const el of $('#keyRows').querySelectorAll('input[name]')) fieldBaseline.set(el, fieldValue(el));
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
            state.settings = await saveSettings({ disabledSources: (state.settings.disabledSources || []).filter(n => n !== site) });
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
        const v = Welcome.replayView({ settings: state.settings, sources: state.sources, keyResults, tools: ui.welcomeTools });
        const chip = (ok, text) => h('span', { class: 'chip' + (ok ? '' : ' warn'), text });
        $('#welcomeChips').replaceChildren(
            ...(state.inResolve ? [chip(!!state.resolve.project, state.resolve.project ? 'Resolve project open' : 'No Resolve project open')] : []),
            chip(!!(ui.welcomeTools.ffmpeg && ui.welcomeTools.ffmpeg.ok), ui.welcomeTools.ffmpeg && ui.welcomeTools.ffmpeg.ok ? 'ffmpeg found' : 'ffmpeg not found'),
            chip(v.ytdlp.found, v.ytdlp.found ? 'yt-dlp found' : 'yt-dlp not found'));
    }
    function paintWelcomeSites() {
        const v = Welcome.replayView({ settings: state.settings, sources: state.sources, keyResults, tools: ui.welcomeTools });
        $('#welcomeFree').replaceChildren(...v.free.filter(s => s.name !== 'youtube').map(s => h('label', { class: 'row' }, welcomeIco(s.label),
            h('div', { class: 't' }, h('b', { text: s.label }), h('span', { text: SITE_WHAT[s.name] || '' })),
            welcomeBadge(s.on ? 'on' : '', s.on ? 'Included' : 'Off'),
            h('input', { type: 'checkbox', checked: s.on, 'aria-label': `${s.label} on`, onchange: async e => {
                const off = (state.settings.disabledSources || []).filter(n => n !== s.name);
                try { state.settings = await saveSettings({ disabledSources: e.target.checked ? off : [...off, s.name] }); } catch (err) { toast(err.message, 'err'); }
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
        try { state.settings = await saveSettings({ [src.keySetting]: value }); } catch (err) { toast(err.message, 'err'); return; }
        if (!value) { keyResults.delete(src.name); setWelcomeBadge(out, '', 'No key'); syncControls(); paintSites(); paintKeyReminder(); runSearch(true); return; }
        setWelcomeBadge(out, 'busy', 'Testing');
        const res = await runKeyTest(src.name, value, wasMissing);
        if (!res) return;
        setWelcomeBadge(out, res.ok ? 'ok' : 'bad', res.ok ? 'Works' : "Doesn't work");
        syncControls(); paintSites(); paintKeyReminder(); runSearch(true);
    }
    let welcomeDemo = null;
    // The same settings as Settings → AI, saved straight away; replay shows what is there and changes nothing until edited.
    async function welcomeSave(patch) {
        try { state.settings = await saveSettings(patch); ui.aiPending = true; if ('aiEngine' in patch || 'aiProvider' in patch) ui.aiSwapped = true; ctx.paintWelcomeFirst?.(); } catch (err) { toast(err.message, 'err'); }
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
                key, h('a', { class: 'key-get', href: AI_KEYS[p] || (AI_LOCAL[p] || [])[1] || '', 'data-href': AI_KEYS[p] || (AI_LOCAL[p] || [])[1] || '', text: local ? 'Download' : 'Get a key' }), local ? h('button', { class: 'btn', type: 'button', text: 'Test', onclick: test }) : null, out),
                h('div', { class: 'row' }, h('div', { class: 't' }, h('b', { text: 'Model' })), model));
        }
        const budget = h('input', { type: 'number', min: 0, step: 50, placeholder: '0 = no limit', 'aria-label': 'Monthly limit in thousands of tokens', value: s.aiBudgetK || '', onchange: e => welcomeSave({ aiBudgetK: Math.max(0, Number(e.target.value) || 0) }) });
        rows.push(h('div', { class: 'row' }, h('div', { class: 't' }, h('b', { text: 'Monthly limit' }), h('span', { text: 'In thousands of tokens. About 100 pictures use 12 thousand; real use varies.' })), budget));
        $('#welcomeAi').replaceChildren(...rows);
    }
    function runWelcomeDemo(k) { (welcomeDemo ||= Welcome.createDemo($('#welcomeScene'), $('#welcomeStep-searching'))).run(k); }
    function stopWelcomeDemo() { if (welcomeDemo) welcomeDemo.stop(); }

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
        if (!await applySettings()) return;
        const res = await runKeyTest(site, value, wasMissing);
        if (!res) return; // changed again meanwhile
        status(out, res.ok, res.text);
        paintSites();
        // Move the row to "Your keys" (or back) once you're done with it.
        // Keep other credential drafts and the active input mounted.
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
                state.settings = await saveSettings({ keyReminder: false }).catch(() => state.settings);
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
        state.settings = await saveSettings({ scanExclude: list });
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
            state.settings = await saveSettings({ youtubeFolders: (state.settings.youtubeFolders || []).filter(x => x !== f) });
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
            state.settings = await saveSettings({ folderTypes: types });
            if (state.site === 'folders') runSearch(true);
        } catch (e) { toast(e.message, 'err'); }
    }

    async function removeFolder(f) {
        try {
            const types = { ...(state.settings.folderTypes || {}) };
            delete types[f];
            state.settings = await saveSettings({ localFolders: (state.settings.localFolders || []).filter(x => x !== f), folderTypes: types });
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
            fillSettings(); syncControls(); runSearch(true);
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
    const SET_PAGE_ALIAS = { ai: 'sites', files: 'resolve', folders: 'library', youtube: 'downloads' };
    function showSettingsPage(name) {
        name = SET_PAGE_ALIAS[name] || name;
        const pages = [...document.querySelectorAll('#settings .set-page')];
        if (!pages.some(p => p.dataset.page === name)) name = 'general';
        window.StockHelp?.hide?.();
        for (const p of pages) p.hidden = p.dataset.page !== name;
        for (const b of document.querySelectorAll('#setTabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
        $('#setPage').value = name;
        $('#settingsCurrentPage').textContent = document.querySelector(`#setTabs [data-tab="${name}"]`)?.textContent || 'General';
        try { localStorage.setItem('sb-settings-page', name); } catch { /* not remembered */ }
    }
    $('#setTabs').addEventListener('click', e => {
        const b = e.target.closest('button[data-tab]');
        if (!b) return;
        const s = $('#setSearch');
        if (s && s.value) { s.value = ''; searchSettings(''); }
        showSettingsPage(b.dataset.tab);
    });
    $('#setPage').addEventListener('change', e => showSettingsPage(e.target.value));
    form.addEventListener('click', e => {
        const link = e.target.closest('[data-settings-page]');
        if (link) { e.preventDefault(); showSettingsPage(link.dataset.settingsPage); }
    });
    $('#settingsSearchFilters').addEventListener('click', async () => {
        if (!await applySettings()) return;
        $('#settings').close();
        if ($('#filtersPanel').hidden) $('#filtersBtn').click();
        $('#filtersBtn').focus();
    });

    // Search: a list of matching settings (page › section); clicking one opens its page and scrolls to it.
    const OPTION_SEL = '.set-row, summary, .site-row, .dir-row, .keyrow, .ai-card, .folder-row';
    const plain = el => { const t = el.querySelector('.set-title'); if (t) return t.textContent.replace(/\s+/g, ' ').trim(); const c = el.cloneNode(true); c.querySelectorAll('.help, input, select, textarea, option, script').forEach(x => x.remove()); return c.textContent.replace(/\s+/g, ' ').trim(); };
    let setHits = [];
    function searchSettings(raw) {
        const q = raw.trim().toLowerCase();
        const box = $('#setResults');
        setHits = [];
        box.replaceChildren();
        $('#setTabs').hidden = !!q;
        if (!q) { box.hidden = true; $('#setNone').hidden = true; return; }
        // Index labels only. Input values, endpoints, paths and discovered models stay private.
        const text = el => { const copy = el.cloneNode(true); copy.querySelectorAll('input, select, textarea, code, .status, .help, .ask-log').forEach(n => n.remove()); return copy.textContent.toLowerCase(); };
        for (const page of document.querySelectorAll('#settings .set-page')) {
            const tab = document.querySelector(`#setTabs [data-tab="${page.dataset.page}"]`)?.textContent.trim() || page.dataset.page;
            for (const sec of page.querySelectorAll('section')) {
                const head = sec.querySelector(':scope > h3');
                const secName = head ? plain(head) : '';
                if (head && text(head).includes(q)) setHits.push({ page: page.dataset.page, el: head, label: secName, where: tab });
                const all = [...sec.querySelectorAll(OPTION_SEL)].filter(o => o.closest('section') === sec);
                for (const o of all.filter(o => !o.matches('details') || !o.querySelector('.set-row, .ai-card, .keyrow'))) {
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
        for (let node = hit.el; node; node = node.parentElement) if (node.matches('details')) node.open = true;
        hit.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        hit.el.classList.remove('set-found');
        void hit.el.offsetWidth;
        hit.el.classList.add('set-found');
        setTimeout(() => hit.el.classList.remove('set-found'), 2000);
        const input = hit.el.matches('summary, input, select, button') ? hit.el : hit.el.querySelector('input:not([type=hidden]), select:not([hidden]), textarea, button');
        const target = input || hit.el;
        if (!input) target.tabIndex = -1;
        target.focus({ preventScroll: true });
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
    $('#settings').addEventListener('cancel', e => {
        if (!$('#setSearch').value) return;
        e.preventDefault();
        $('#setSearch').value = '';
        searchSettings('');
        $('#setSearch').focus();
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
        let last = 'general';
        try { last = localStorage.getItem('sb-settings-page') || 'general'; } catch { /* first time */ }
        showSettingsPage(typeof page === 'string' ? page : last);
        $('#settings').showModal();
    }

    function collectSettings() {
        const patch = {};
        for (const el of form.elements) {
            if (!el.name) continue;
            if (el.tagName === 'BUTTON') continue;
            const value = fieldValue(el);
            if (fieldBaseline.has(el) && fieldBaseline.get(el) === value) continue;
            if (el.name.startsWith('sa.')) { (patch.soundAdvanced ||= { ...state.settings.soundAdvanced })[el.name.slice(3)] = value; continue; }
            patch[el.name] = value;
        }
        const kept = (list, attr) => {
            const shown = [...document.querySelectorAll(`#siteToggles [data-${attr}], #folderSiteToggle [data-${attr}]`)].filter(i => !i.disabled);
            const names = new Set(shown.map(i => i.dataset[attr]));
            return [...(list || []).filter(n => !names.has(n)), ...shown.filter(i => !i.checked).map(i => i.dataset[attr])];
        };
        patch.disabledSources = kept(state.settings.disabledSources, 'on');
        patch.notInAll = kept(state.settings.notInAll, 'all');
        for (const key of ['disabledSources', 'notInAll']) if (patch[key].length === (state.settings[key] || []).length && patch[key].every(n => state.settings[key].includes(n))) delete patch[key];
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

    function applySettings() {
        applying = applying.then(async () => {
            const patch = collectSettings();
            const before = state.settings;
            if (Object.entries(patch).every(([k, v]) => JSON.stringify(v) === JSON.stringify(before[k]))) return true;
            const submitted = new Map([...form.elements].filter(el => el.name).map(el => [el, fieldValue(el)]));
            try {
                state.settings = await saveSettings(patch);
            } catch (e) {
                toast(e.message, 'err');
                $('#settingsSaved').hidden = false;
                $('#settingsSaved').textContent = 'Save failed — retry with Done';
                $('#settingsSaved').classList.add('bad');
                return false;
            }
            for (const [el, value] of submitted) if (el.name in patch || (el.name.startsWith('sa.') && patch.soundAdvanced)) fieldBaseline.set(el, value);
            flashSaved();
            paintHelp(); paintAppearance();
            const changed = k => JSON.stringify(before[k]) !== JSON.stringify(state.settings[k]);
            const keysChanged = state.sources.filter(x => x.keySetting).map(x => x.keySetting).some(changed);
            const sitesChanged = ['disabledSources', 'notInAll', 'localFolders'].some(changed);
            if (sitesChanged || keysChanged) {
                buildTabs(); syncControls(); // a new key or a switched-on site brings its tab back, and notInAll moves sites across the divider
                paintKeyReminder();
            }
            if (changed('tagsOnCards')) runSearch(true);
            if (changed('musicLayout')) paintMusicLayout();
            if (['levelPreviews', 'compressVolume', 'skipSilence'].some(changed)) ctx.paintSoundControls?.();
            if (changed('libraryView')) applyLibView(LV.normalize(before.libraryView));
            if (changed('keyReminder')) { reminderHidden = false; paintKeyReminder(); }
            if (['aiTagging', 'aiEngine', 'aiTagFolders', 'aiExtraTags', 'aiProvider', 'aiModels'].some(changed)) {
                // Tagging only starts once Settings is closed with Done. A different AI means the old tags are replaced then.
                ui.aiPending = true;
                if (changed('aiEngine') || (state.settings.aiEngine === 'provider' && ['aiProvider', 'aiModels'].some(changed))) ui.aiSwapped = true;
                paintAi();
            }
            const searchChanged = ['videoQuality', 'imageQuality', 'textureQuality', 'soundQuality', 'libraryDir', 'youtubePlaylists', 'youtubeMaxMinutes'].some(changed);
            if (keysChanged || sitesChanged || searchChanged) runSearch(true);
            else if (['normalizeSounds', 'saveDirs', 'soundAdvanced'].some(changed)) refreshAllFlags();
            if (changed('soundAdvanced') || patch.soundAdvanced) paintSoundAdvanced(); // shows the numbers as kept (in range)
            paintChoices();
            return true;
        });
        return applying;
    }

    let savedTimer = 0;
    function flashSaved() {
        const el = $('#settingsSaved');
        el.textContent = '✓ Saved';
        el.classList.remove('bad');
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
        window.StockHelp?.hide?.();
        for (const [provider, c] of Object.entries(aiCards)) for (const [field, key] of [['key', 'aiKeys'], ['server', 'aiServers'], ['model', 'aiModels']]) {
            if (aiBaseline.get(c[field]) !== c[field].value && !await saveAiField(provider, key, c[field].value)) { $('#settings').showModal(); return; }
        }
        if (!await applySettings()) { $('#settings').showModal(); return; }
        if (!ui.aiPending) return;
        const swapped = ui.aiSwapped && state.settings.aiTagging;
        ui.aiPending = ui.aiSwapped = false;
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
            state.settings = await saveSettings(collectSettings());
            state.settings = state.settings.freesoundToken ? await api.freesoundLogout() : await api.freesoundLogin();
            fillSettings();
        } catch (e) { toast(e.message, 'err'); }
    });


    return { form, esc, SAVE_SUB, status, joinPath, paintAppearance, paintHelp, paintAiStatus, paintWelcomeChips, paintWelcomeSites, paintWelcomeAi, runWelcomeDemo, stopWelcomeDemo, paintKeyReminder, addFolder, plain, openSettings };
};
