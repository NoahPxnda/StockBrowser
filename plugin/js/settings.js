// The Settings dialog (all its pages, search, the key checks).
// app.js creates it once with the panel's helpers; `ui` holds the few values both files change (see its declaration in app.js).
window.StockSettings = function createSettings(ctx) {
    const { api, $, ui, SITE_LABEL, state, h, icon, devOn, toast, SITE_WHAT, siteOn, hasKey, siteUsable, siteKinds, savePrefs, buildTabs, syncControls, paintMusicLayout, runSearch, hover, pick, leavePlaylistView, setTags, RESERVED_KEYS, actions, paintCollBar, refreshAllFlags, clearOrganizationChanges } = ctx;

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
    // Settings → General → Keyboard shortcuts: capture one chord, committing only after every key releases.
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    let shortcutCapture = null;
    function paintShortcuts(focusId) {
        const query = String($('#shortcutSearch').value || '').trim().toLowerCase();
        const parts = [];
        for (const group of ['Search and navigation', 'Playback', 'Marks and trimming', 'Interface']) {
            const rows = Shortcuts.ACTIONS.filter(a => a.group === group).filter(a =>
                `${a.label} ${a.group} ${Shortcuts.binding(state.settings, a.id)} ${Shortcuts.binding(state.settings, a.id) === a.def ? (a.aliases || []).join(' ') : ''}`.toLowerCase().includes(query));
            if (!rows.length) continue;
            parts.push(`<section class="card"><div class="head"><div><h3>${esc(group)}</h3></div></div><div class="keys">`);
            for (const action of rows) {
                const key = Shortcuts.binding(state.settings, action.id);
                const aliases = key === action.def && action.aliases?.length ? `<small>Also ${esc(action.aliases.join(' / '))}</small>` : '';
                parts.push(`<div class="row shortcut-row"><div class="label"><span>${esc(action.label)}</span>${aliases}</div><div class="controls">`
                    + (key !== action.def ? `<button class="text-button" type="button" data-sc-reset="${action.id}" title="Back to ${esc(action.def)}">Reset</button>` : '')
                    + `<button class="key-button" type="button" data-sc="${action.id}" aria-label="${esc(action.label)} shortcut" title="Click, then hold and release a key combination">${esc(key)}</button></div></div>`);
            }
            parts.push('</div></section>');
        }
        const fixed = [...Shortcuts.FIXED, { chord: String(state.settings.hoverKey || 'p').toUpperCase(), label: 'Preview the card under the pointer, hover previews off (change in Browsing)' }]
            .filter(item => `${item.label} ${item.chord}`.toLowerCase().includes(query));
        if (fixed.length) parts.push('<section class="card"><div class="head"><div><h3>Fixed keys</h3><p>These cannot be changed.</p></div></div><div class="keys">', ...fixed.map(item =>
            `<div class="row shortcut-row"><div class="label">${esc(item.label)}</div><kbd class="key-button">${esc(item.chord)}</kbd></div>`), '</div></section>');
        $('#shortcutList').innerHTML = parts.join('') || '<p class="muted">No shortcut matches. Clear the search to see all.</p>';
        if (focusId) $('#shortcutList').querySelector(`[data-sc="${focusId}"]`)?.focus();
    }
    function cancelShortcutCapture(restore = true) {
        if (!shortcutCapture) return;
        const { id, button } = shortcutCapture; shortcutCapture = null;
        if (restore) paintShortcuts(id);
        else { button.textContent = Shortcuts.binding(state.settings, id); delete button.dataset.waiting; }
    }
    async function saveShortcuts(next, focusId) {
        try { state.settings = await saveSettings({ shortcuts: next }); flashSaved(); } catch (err) { toast(err.message, 'err'); }
        paintShortcuts(focusId);
    }
    $('#shortcutList').addEventListener('click', e => {
        const reset = e.target.closest('[data-sc-reset]');
        if (reset) { cancelShortcutCapture(false); saveShortcuts(Shortcuts.setBinding(state.settings.shortcuts, reset.dataset.scReset, Shortcuts.ACTIONS.find(a => a.id === reset.dataset.scReset).def), reset.dataset.scReset); return; }
        const button = e.target.closest('[data-sc]');
        if (!button) return;
        cancelShortcutCapture(false);
        shortcutCapture = { id: button.dataset.sc, button, held: new Set(), actionKey: null, chord: null };
        button.textContent = 'Hold keys, then release…'; button.dataset.waiting = '1'; button.focus();
    });
    const captureKey = e => ['Control', 'Meta', 'Alt', 'Shift', 'AltGraph'].includes(e.key) ? e.key : (e.code || e.key.toLowerCase());
    document.addEventListener('keydown', e => {
        if (!shortcutCapture) return;
        if (e.key === 'Tab') { cancelShortcutCapture(false); return; }
        e.preventDefault(); e.stopImmediatePropagation();
        if (e.key === 'Escape') { cancelShortcutCapture(); return; }
        if (e.repeat) return;
        const capture = shortcutCapture, key = captureKey(e), chord = Shortcuts.chord(e);
        capture.held.add(key);
        for (const [pressed, name] of [[e.ctrlKey, 'Control'], [e.metaKey, 'Meta'], [e.altKey, 'Alt'], [e.shiftKey, 'Shift']]) if (pressed) capture.held.add(name);
        if (chord) {
            if (capture.actionKey && capture.actionKey !== key) { toast('Use one key with Ctrl, Alt or Shift.', 'err'); cancelShortcutCapture(); return; }
            capture.actionKey = key;
        }
        if (capture.actionKey) {
            const action = capture.actionKey.startsWith('Key') ? capture.actionKey.slice(3) : capture.actionKey.startsWith('Digit') ? capture.actionKey.slice(5) : null;
            // Keep the action key while modifiers are pressed after it, too.
            capture.chord = chord || Shortcuts.chord({ ...e, key: action || capture.key, code: capture.code });
            if (chord) { capture.key = e.key; capture.code = e.code; }
            if (capture.chord) capture.button.textContent = `${capture.chord} · release keys`;
        }
    }, true);
    document.addEventListener('keyup', e => {
        if (!shortcutCapture) return;
        e.preventDefault(); e.stopImmediatePropagation();
        const capture = shortcutCapture;
        capture.held.delete(captureKey(e));
        if (capture.held.size) return;
        shortcutCapture = null;
        if (!capture.chord) { paintShortcuts(capture.id); return; }
        const clash = Shortcuts.conflict(state.settings, capture.id, capture.chord);
        if (clash) { toast(`“${capture.chord}” is already used for “${clash.label}”. Pick another key.`, 'err'); paintShortcuts(capture.id); return; }
        saveShortcuts(Shortcuts.setBinding(state.settings.shortcuts, capture.id, capture.chord), capture.id);
    }, true);
    $('#shortcutList').addEventListener('focusout', () => cancelShortcutCapture(false));
    window.addEventListener?.('blur', () => cancelShortcutCapture(false));
    $('#settings').addEventListener('close', () => cancelShortcutCapture(false));
    $('#settings').addEventListener('cancel', () => cancelShortcutCapture(false));
    $('#settings').addEventListener('click', e => { if (shortcutCapture && !e.target.closest('[data-sc]')) cancelShortcutCapture(false); });
    $('#shortcutSearch').addEventListener('input', () => { cancelShortcutCapture(false); paintShortcuts(); });
    $('#shortcutsReset').addEventListener('click', () => { cancelShortcutCapture(false); saveShortcuts({}); });

    $('#hoverKey').addEventListener('keydown', e => {
        if (e.key === 'Tab' || e.key === 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
        const clash = Shortcuts.conflict({ ...state.settings, hoverKey: '\u0000' }, 'hover', e.key.toUpperCase());
        if (clash) { toast(`“${e.key.toUpperCase()}” is used for “${clash.label}”. Pick another key.`, 'err'); return; }
        e.target.value = e.key.toLowerCase();
        e.target.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const SAVE_LABEL = { video: 'Video', music: 'Music', sfx: 'Sound', image: 'Images', texture: 'Textures', gif: 'GIFs' };
    const SAVE_SUB = { video: 'Videos', sfx: 'Sound Effects', music: 'Music', image: 'Images', texture: 'Images/Textures', gif: 'Videos/GIFs' };

    function status(el, ok, text) {
        el.textContent = text || '';
        el.classList.toggle('ok', ok === true);
        el.classList.toggle('bad', ok === false);
    }

    function joinPath(a, b) { return `${String(a).replace(/[\\/]+$/, '')}\\${b}`; }

    // Settings → Browsing and Downloads: inputs named "sa.<key>" for the keys of settings.soundAdvanced.
    const SOUND_DEFAULTS = { lufs: -16, truePeak: -1.5, lra: 11, peak: -1, silenceDb: -24, silenceMin: 0 };
    function paintSoundAdvanced() {
        const adv = { ...SOUND_DEFAULTS, ...(state.settings.soundAdvanced || {}) };
        for (const el of form.querySelectorAll('[name^="sa."]')) el.value = String(adv[el.name.slice(3)]);
    }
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
        root.classList.toggle('focus-glow', !!state.settings.focusGlow);
        if (playhead === 'line') delete root.dataset.ph; else root.dataset.ph = playhead;
    }
    // Appearance pickers: preset swatches and preview cards. The hidden input/select with the same name stays the saved value.
    const CHOICE_LABEL = { charcoal: 'Charcoal', warm: 'Warm black', slate: 'Cool slate', line: 'Line', glow: 'Glow', capsule: 'Capsule' };
    function paintChoices() {
        const A = window.StockAppearance;
        if (!A) return;
        const settingsRoot = $('#settings');
        settingsRoot.style.setProperty('--accent', A.derive(state.settings.accent)?.accent || A.PRESETS[0]);
        const palette = A.tone(state.settings.panelTone);
        for (const [name, value] of Object.entries({ '--panel': palette?.panel || '#212124', '--panel-2': palette?.panel2 || '#424249' })) settingsRoot.style.setProperty(name, value);
        const chrome = state.settings.panelTone === 'warm' ? ['#201d1b', '#292522'] : state.settings.panelTone === 'slate' ? ['#191e25', '#242b34'] : ['#1c1c1f', '#242427'];
        settingsRoot.style.setProperty('--nav', chrome[0]); settingsRoot.style.setProperty('--chrome', chrome[1]);
        for (const card of form.querySelectorAll('.tag-example .media-card, .sample-cards span, .corners-preview > div:nth-child(2) .media-card')) card.style.borderRadius = `${form.elements.cardRound.value || 10}px`;
        for (const box of form.querySelectorAll('[data-choices]')) {
            const name = box.dataset.choices, input = form.elements[name], swatch = !A.CHOICES[name];
            const focused = box.contains(document.activeElement);
            const custom = swatch && A.derive(input.value) && !A.PRESETS.includes(input.value) ? [input.value] : [];
            const savedColor = A.derive(input.value) ? input.value : '';
            const items = swatch ? (name === 'playheadColor' ? [...new Set(['', ...(savedColor && ![A.PRESETS[5], A.PRESETS[3]].includes(savedColor) ? [savedColor] : []), A.PRESETS[5], A.PRESETS[3]])] : [...custom, ...A.PRESETS]) : A.CHOICES[name];
            box.replaceChildren(...items.map(v => {
                const label = swatch ? (v || 'Match main colour') : CHOICE_LABEL[v];
                const selected = name === 'accent' && !input.value ? A.PRESETS[0] : input.value;
                const b = h('button', { type: 'button', class: swatch && name !== 'playheadColor' ? 'swatch' + (v ? '' : ' none') : 'tile', role: 'radio', title: label, 'aria-label': label, 'aria-checked': String(selected === v) });
                if (swatch) {
                    if (v) b.style.background = v;
                    if (name === 'playheadColor') { b.style.background = ''; b.innerHTML = `<div class="track" style="--ph:${v || 'var(--accent)'}"><i></i></div><span>${v === A.PRESETS[5] ? 'Blue' : v === A.PRESETS[3] ? 'Green' : v || 'Match main'}</span>`; }
                } else b.innerHTML = name === 'playheadStyle' ? `<div class="track ${v}"><i></i></div><span>${label}</span>` : A.preview(name, v) + `<span>${label}</span>`;
                b.addEventListener('click', () => { input.value = v; paintChoices(); input.dispatchEvent(new Event('change', { bubbles: true })); });
                return b;
            }));
            if (focused) box.querySelector('[aria-checked=true]')?.focus({ preventScroll: true });
        }
        const preview = $('#playheadPreview');
        if (preview) { preview.className = `track ${form.elements.playheadStyle.value}`; preview.style.setProperty('--ph', form.elements.playheadColor.value || 'var(--accent)'); }
        settingsRoot.style.setProperty('--preview-width', `${form.elements.playheadWidth.value || 2}px`);
        for (const output of form.querySelectorAll('output[for]')) output.textContent = `${document.getElementById(output.htmlFor)?.value || ''} px`;
    }
    $('#appearanceReset').addEventListener('click', async () => {
        try { state.settings = await saveSettings({ ...window.StockAppearance.DEFAULTS }); } catch (e) { toast(e.message, 'err'); return; }
        flashSaved();
        for (const key of window.StockAppearance.KEYS) {
            const el = form.elements[key];
            if (!el) continue;
            if (el.type === 'checkbox') el.checked = !!state.settings[key];
            else el.value = state.settings[key];
            fieldBaseline.set(el, fieldValue(el));
        }
        paintAppearance(); paintChoices(); paintGroupEditor();
    });

    let groupKind = 'regular';
    function paintGroupEditor() {
        const A = window.StockAppearance, box = $('#groupAppearanceEditor');
        if (!A?.groupChoices || !box) return;
        const labels = { regular: 'Groups', franchise: 'Franchises', album: 'Albums' };
        const singular = { regular: 'Group', franchise: 'Franchise', album: 'Album' }[groupKind];
        const names = { regular: ['Rain & storms', 'City textures'], franchise: ['Orbital archive', 'Wild coast'], album: ['Night drive', 'Coastal light'] }[groupKind];
        const choice = A.groupChoices(state.settings, groupKind);
        const preview = h('div', { class: `group-preview ${choice.size}`, 'aria-label': `${labels[groupKind]} preview` });
        const paint = value => {
            preview.className = `group-preview ${value.size}`;
            preview.replaceChildren(...names.map((name, i) => h('div', { class: 'media-card', style: `border-radius:${Number(state.settings.cardRound) || 10}px` },
                h('div', { class: `group-art art-${i} ${value.artwork}` }, ...(value.artwork === 'folder' ? [icon('folder')] : value.artwork === 'collage' ? [h('i'), h('i'), h('i'), h('i')] : [h('span', { text: groupKind === 'album' ? 'Mira Vale' : groupKind === 'franchise' ? 'Orbital' : 'Collection' })])),
                h('div', { class: 'media-title' }, name,
                    value.details ? h('small', { text: groupKind === 'album' ? 'Mira Vale · 12 tracks' : groupKind === 'franchise' ? '3 collections · 24 clips' : '18 items' }) : null))));
        };
        const field = (name, label, options) => {
            const input = name === 'details' ? h('input', { type: 'checkbox', class: 'switch', checked: choice[name] })
                : h('select', {}, ...options.map(([value, text]) => h('option', { value, text, selected: value === choice[name] })));
            input.setAttribute('aria-label', `${labels[groupKind]} ${{ artwork: 'Artwork', size: 'Card size', details: 'Show details' }[name]}`);
            input.addEventListener('change', async () => {
                const type = groupKind, value = name === 'details' ? input.checked : input.value;
                try {
                    state.settings = await saveSettings({ groupAppearance: { [type]: { [name]: value } } });
                    flashSaved();
                    if (groupKind === type) paint(A.groupChoices(state.settings, type));
                    runSearch(true);
                } catch (e) {
                    toast(e.message, 'err');
                    const saved = A.groupChoices(state.settings, type)[name];
                    if (name === 'details') input.checked = saved; else input.value = saved;
                }
            });
            return h('div', { class: 'row', 'data-setting': `${labels[groupKind]} ${label}` }, h('span', { text: label }), input);
        };
        const albumRows = [$('#albumLayoutRow'), $('#albumTracksRow')];
        box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Group appearance');
        box.replaceChildren(h('h3', { text: 'Group appearance' }), h('div', { class: 'media-defaults group-kinds', role: 'group', 'aria-label': 'Group type' },
            ...Object.entries(labels).map(([type, text]) => h('button', { type: 'button', text, 'aria-pressed': String(type === groupKind), onclick: () => { groupKind = type; paintGroupEditor(); } }))),
            field('artwork', `${singular} artwork`, [['cover', 'Cover'], ['collage', 'Collage'], ['folder', 'Folder']]),
            field('size', `${singular} card size`, [['comfortable', 'Comfortable'], ['compact', 'Compact']]), field('details', `${singular} details`), ...albumRows, preview,
            h('p', { class: 'scope-note', text: 'Chosen cover first; missing artwork falls back to a folder. Collages use available child thumbnails.' }));
        paint(choice);
        for (const row of albumRows) row.hidden = groupKind !== 'album';
    }

    let searchKind = 'common', searchSource = 'all';
    const SEARCH_LABELS = { common: 'Common', video: 'Video', image: 'Images', music: 'Music', audio: 'Sound', texture: 'Textures', gif: 'GIFs' };
    function paintSearchDefaults() {
        const D = window.StockSearchDefaults, host = $('#searchDefaultsEditor');
        if (!D || !host) return;
        const target = { kind: searchKind, source: searchSource }, common = searchKind === 'common' && searchSource === 'all';
        const defaults = state.settings.searchDefaults || D.seed(state.settings.filters);
        const own = D.scope(defaults, target), effective = D.resolve(defaults, searchKind, searchSource);
        const sites = state.sources.filter(s => s.name !== 'folders' && (searchKind === 'common' || s.kinds.includes(searchKind)));
        const title = `${searchSource === 'all' ? '' : (SITE_LABEL[searchSource] || searchSource) + ' · '}${SEARCH_LABELS[searchKind]} defaults`;
        const cap = searchSource === 'all' ? null : D.capabilities(searchSource, searchKind);
        if (cap && searchKind === 'common') {
            const supported = state.sources.find(s => s.name === searchSource)?.kinds || [];
            for (const key of ['sort', 'maxLength', 'minQuality', 'commercialOnly', 'cc0Only']) cap[key] = supported.map(kind => D.capabilities(searchSource, kind)[key]).find(Boolean) || false;
        }
        // Rows in the SearchSet board's order: sort, resolution, length, usage rights, AI.
        const fields = { sort: ['Sort results by', [['popular', 'Popular'], ['latest', 'Latest']]] };
        if (['common', 'video', 'image', 'gif'].includes(searchKind)) fields.minQuality = ['Minimum resolution', [['', 'Any resolution'], ['720p', '720p'], ['1080p', '1080p'], ['4k', '4K']]];
        if (['common', 'video', 'audio', 'music'].includes(searchKind)) fields.maxLength = ['Maximum length', [[0, 'No limit'], [30, '30 seconds'], [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes']]];
        fields.commercialOnly = ['Usage rights', [[false, 'Any usage rights'], [true, 'Commercial use only']]];
        fields.hideAi = ['AI-generated results', [[false, 'Show all'], [true, 'Hide AI']]];
        if (['audio', 'music'].includes(searchKind) && (!cap || cap.cc0Only)) fields.cc0Only = ['No-credit license filter', [[false, 'Off'], [true, 'On (supported sites only)']]];
        const values = (key, value) => fields[key]?.[1].find(([v]) => v === value)?.[1] ?? String(value);
        async function save(patch, reset = false) {
            try {
                state.settings = await saveSettings(() => ({ searchDefaults: reset ? D.reset(state.settings.searchDefaults || D.seed(state.settings.filters), target) : D.edit(state.settings.searchDefaults, state.settings.filters, target, patch) }));
                flashSaved(); refreshExceptions(); return true;
            } catch (e) { toast(e.message, 'err'); return false; }
        }
        const SHORT = { 'Any usage rights': 'Any', 'Commercial use only': 'Commercial only', 'Show all': 'Show', 'Hide AI': 'Hide', '30 seconds': '30 s', '1 minute': '1 min', '2 minutes': '2 min', '5 minutes': '5 min', '10 minutes': '10 min', 'Any resolution': 'Any', 'On (supported sites only)': 'On' };
        const parentName = searchKind !== 'common' && searchSource !== 'all' ? SEARCH_LABELS[searchKind] : 'Common';
        const scopeName = searchSource === 'all' ? SEARCH_LABELS[searchKind] : `${SITE_LABEL[searchSource] || searchSource} ${searchKind === 'common' ? 'all media' : SEARCH_LABELS[searchKind].toLowerCase()}`;
        const rows = Object.entries(fields).map(([key, [label, options]]) => {
            const saved = () => state.settings.searchDefaults || D.seed(state.settings.filters);
            const isInherited = () => !common && !Object.hasOwn(D.scope(saved(), target), key);
            const inherited = isInherited();
            // The native select stays as the value holder (hidden); the segmented buttons set it and share its handler.
            const pick = h('select', { id: `search-default-${key}`, class: 'sr-native', 'aria-label': label },
                ...(!common ? [h('option', { value: '__inherit', text: 'Use default', selected: inherited })] : []),
                ...options.map(([value, text]) => h('option', { value: JSON.stringify(value), text, selected: !inherited && effective[key] === value })));
            if (!options.some(([value]) => value === effective[key])) pick.append(h('option', { value: JSON.stringify(effective[key]), text: String(effective[key]), selected: !inherited }));
            const note = h('small', { class: 'default-hint sr-desc', text: '' });
            const unsupported = cap && cap[key] === false;
            pick.disabled = !!unsupported;
            const useLink = h('button', { type: 'button', class: 'sr-use', text: `Use ${parentName} default`, onclick: () => { pick.value = '__inherit'; commit(); } });
            const segButtons = options.map(([value, text]) => Object.assign(h('button', { type: 'button', text: SHORT[text] || text, onclick: () => { if (unsupported) return; pick.value = JSON.stringify(value); commit(); } }), { optionValue: value }));
            const row = h('div', { class: 'sr', 'data-setting': label },
                h('div', { class: 'grow' }, h('div', { class: 'sr-name' }, h('span', { text: label }), useLink), note), pick,
                h('div', { class: 'seg', role: 'radiogroup', 'aria-label': `${label} choice` }, ...segButtons));
            const paint = () => {
                const saved_ = saved(), inh = isInherited(), eff = D.resolve(saved_, searchKind, searchSource)[key];
                pick.value = inh ? '__inherit' : JSON.stringify(eff);
                for (const b of segButtons) b.classList.toggle('on', b.optionValue === eff);
                row.classList.toggle('own', !common && !inh);
                row.classList.toggle('cant', !!unsupported);
                useLink.hidden = common || inh || !!unsupported;
                note.textContent = unsupported ? (cap.notes[key] || `${SITE_LABEL[searchSource] || searchSource} cannot filter this.`)
                    : common ? '' : inh ? `Same as ${parentName}: ${values(key, eff)}` : `Set for ${scopeName}.`;
                if (inh && !unsupported) note.textContent += '';
                pick.title = unsupported ? note.textContent : '';
            };
            async function commit() {
                const value = pick.value === '__inherit' ? undefined : JSON.parse(pick.value);
                await save({ [key]: value });
                refreshSiteDots();
                paint();
            }
            pick.addEventListener('change', commit);
            paint();
            return row;
        });
        const exceptionList = h('div', { class: 'site-exceptions' });
        function refreshExceptions() {
            const saved = state.settings.searchDefaults || D.seed(state.settings.filters);
            const exceptions = sites.filter(s => Object.keys(D.scope(saved, { kind: searchKind, source: s.name })).length);
            exceptionList.replaceChildren(...(exceptions.length ? exceptions.map(s => h('button', { type: 'button', class: 'site-exception', onclick: () => { searchSource = s.name; paintSearchDefaults(); } },
                h('span', {}, h('strong', { text: s.label }), ...Object.entries(D.scope(saved, { kind: searchKind, source: s.name })).map(([key, value]) => h('small', { text: `${fields[key]?.[0] || key}: ${values(key, value)}` }))),
                h('span', { text: 'Edit' }))) : [h('p', { class: 'empty-exceptions', text: 'No site exceptions for this selection.' })]));
        }
        refreshExceptions();
        const sitePick = h('select', { id: 'search-site', class: 'sr-native', 'aria-label': 'Add a site exception' }, h('option', { value: 'all', text: 'Choose a site…' }), ...sites.map(s => h('option', { value: s.name, text: s.label })));
        sitePick.addEventListener('change', () => { if (sitePick.value !== 'all') { searchSource = sitePick.value; paintSearchDefaults(); } });
        // Site row: "All sites" and the tab's sites as the top bar's kind buttons; a dot marks a site with its own choices.
        const hasOwn = name => Object.keys(D.scope(state.settings.searchDefaults || D.seed(state.settings.filters), { kind: searchKind, source: name })).length > 0;
        const siteButtons = [{ name: 'all', label: 'All sites' }, ...sites].map(s => {
            const dot = h('span', { class: 'dot', text: '•' });
            const b = h('button', { type: 'button', class: s.name === searchSource ? 'on' : '', 'data-site': s.name, onclick: () => { searchSource = s.name; paintSearchDefaults(); } }, s.label, dot);
            return { name: s.name, dot, b };
        });
        function refreshSiteDots() { for (const x of siteButtons) x.dot.hidden = x.name === 'all' || !hasOwn(x.name); refreshExceptions(); }
        refreshSiteDots();
        const kindButtons = Object.entries(SEARCH_LABELS).map(([kind, label]) => h('button', { type: 'button', text: label, class: searchKind === kind ? 'on' : '', 'aria-pressed': String(searchKind === kind), onclick: () => { searchKind = kind; searchSource = 'all'; paintSearchDefaults(); } }));
        host.replaceChildren(
            h('div', { class: 'sd-pick' }, h('span', { class: 'lab', text: 'Tab' }), h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Tab' }, ...kindButtons)),
            h('div', { class: 'sd-pick' }, h('span', { class: 'lab', text: 'Site' }), h('div', { class: 'kinds', role: 'group', 'aria-label': 'Site' }, ...siteButtons.map(x => x.b)), sitePick),
            h('section', { class: 'search-editor' }, h('div', { class: 'sec-label', text: searchSource === 'all' ? `${SEARCH_LABELS[searchKind]} defaults` : `${SEARCH_LABELS[searchKind]} on ${SITE_LABEL[searchSource] || searchSource}` }), ...rows,
                h('div', { class: 'search-editor-footer' }, h('span', { class: 'muted', text: 'Changes apply to new searches.' }), h('button', { type: 'button', text: common ? 'Restore common defaults' : searchSource === 'all' ? 'Use common defaults' : 'Remove site exception', onclick: async () => { if (await save(null, true)) paintSearchDefaults(); } }))),
            h('div', { class: 'sr-native' }, exceptionList),
            h('p', { class: 'muted', text: 'Sites support different filters. Metadata checks can miss unmarked results. Usage-rights filters do not guarantee a licence. Texture package quality is set in Downloads.' }));
    }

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
            if (el.dataset.credential) continue;
            if (el.name === 'devMode') { el.checked = devOn(); continue; }
            if (el.type === 'checkbox') el.checked = el.name === 'hideHelp' ? !s.hideHelp : !!s[el.name];
            else el.value = s[el.name] ?? '';
        }
        paintChoices();
        paintSegs();
        paintLibraryStorage();
        paintDependents();
        paintChanged();
        paintGroupEditor();
        paintSearchDefaults();
        paintSoundAdvanced();
        paintSites();
        // Where files go
        const dirs = s.saveDirs || {};
        const folder = (label, path, ...buttons) => h('div', { class: 'folder' },
            h('span', {}, label, h('span', { class: 'folder-path mono', text: path })),
            h('div', { class: 'folder-controls' }, ...buttons));
        $('#saveDirs').replaceChildren(...Object.keys(SAVE_LABEL).map(g => folder(SAVE_LABEL[g], dirs[g] || (g === 'texture' && dirs.image ? joinPath(dirs.image, 'Textures') : joinPath(s.libraryDir, SAVE_SUB[g])),
            dirs[g] ? h('button', { type: 'button', text: 'Default', onclick: () => chooseSaveDir(g, true) }) : null,
            h('button', { type: 'button', text: 'Change…', 'aria-label': `Choose ${SAVE_LABEL[g]} folder`, onclick: () => chooseSaveDir(g, false) }))),
            folder('Library index', state.indexFolder || '', h('button', { type: 'button', text: 'Open', 'aria-label': 'Open the Library index folder', onclick: () => api.openLibraryFolder('index').catch(e => toast(e.message, 'err')) })));
        paintFolders();
        countKnown();
        paintBins();
        status($('#fsState'), s.freesoundToken ? true : null, s.freesoundToken ? 'Logged in: original files are on' : 'Not logged in (you get high-quality MP3s)');
        $('#fsLogin').textContent = s.freesoundToken ? 'Log out' : 'Log in to Freesound';
        paintTools();
        paintAi();
        for (const el of form.elements) if (el.name && el.tagName !== 'BUTTON') fieldBaseline.set(el, fieldValue(el));
    }

    // ---------- Settings → AI and tagging ----------
    const AI_KEYS = { anthropic: 'https://platform.claude.com/settings/keys', openai: 'https://platform.openai.com/api-keys', gemini: 'https://aistudio.google.com/apikey', deepseek: 'https://platform.deepseek.com/api_keys' };
    const AI_LOCAL = { ollama: ['http://localhost:11434/v1', 'https://ollama.com/download'], lmstudio: ['http://localhost:1234/v1', 'https://lmstudio.ai/'] };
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
            let c;
            pick.addEventListener('change', () => {
                model.hidden = pick.value !== '__other';
                if (!model.hidden) { c.entries.model.revision++; model.focus(); } else if (pick.value) saveAiField(id, 'aiModels', pick.value);
            });
            const test = h('button', { class: 'btn', type: 'button', text: 'Test', onclick: async () => {
                if (!await flushCredentials()) return;
                if (c.checking) return;
                const revisions = Object.values(c.entries).map(entry => entry.revision).join(':');
                const current = () => revisions === Object.values(c.entries).map(entry => entry.revision).join(':') && !Object.values(c.entries).some(entry => entry.dirty);
                const endpoint = `${c.entries.key.revision}:${c.entries.server.revision}`;
                c.checking = true; c.result = null; paintAiConnection(id);
                try {
                    const r = await api.aiTest(id);
                    if (!current()) return;
                    state.settings.aiModelLists = { ...(state.settings.aiModelLists || {}), [id]: r.models };
                    const saved = (state.settings.aiModels || {})[id] || '';
                    fillPick(saved || (StockAiPick.rank(id, r.models)[0] || {}).id || '');
                    if (!saved && ranked[0]) {
                        const modelRevision = c.entries.model.revision + 1;
                        if (!await saveAiField(id, 'aiModels', ranked[0].id) || `${c.entries.key.revision}:${c.entries.server.revision}` !== endpoint || c.entries.model.revision !== modelRevision) return;
                    } else if (!current()) return;
                    c.result = { ok: true };
                } catch (error) { if (current()) c.result = { ok: false, status: error.status }; }
                if (current() || c.result?.ok) { c.checking = false; paintAiConnection(id); }
            } });
            const error = h('p', { class: 'error-line', role: 'status' });
            const retry = h('button', { type: 'button', text: 'Retry save', hidden: true, onclick: () => flushCredentials() });
            out.className = 'connection'; out.setAttribute('role', 'status'); out.setAttribute('aria-live', 'polite');
            key.setAttribute('aria-label', `${AI_NAMES[id]} API key`); server.setAttribute('aria-label', `${AI_NAMES[id]} server address`);
            pick.setAttribute('aria-label', `${AI_NAMES[id]} model`); model.setAttribute('aria-label', `${AI_NAMES[id]} custom model`);
            c = { key, server, model, pick, fillPick, out, badge, error, retry, test, result: null, checking: false, entries: {} };
            aiCards[id] = c;
            const invalidate = () => { c.checking = false; c.result = null; paintAiConnection(id); };
            for (const [field, setting] of [['key', 'aiKeys'], ['server', 'aiServers'], ['model', 'aiModels']]) c.entries[field] = bindCredential(`ai:${id}:${setting}`, c[field], id, setting, invalidate);
            const card = h('details', { class: 'credential', 'data-ai': id, 'data-setting': AI_NAMES[id] },
                h('summary', {}, h('span', { class: 'credential-heading' }, h('span', { text: AI_NAMES[id] }), badge), out),
                Welcome.credentialGuide(h, id),
                h('div', { class: 'key-row' }, local ? server : key, test, retry),
                h('div', { class: 'row' }, h('label', { text: 'Model' }), pick, model), error);
            paintAiConnection(id);
            $('#aiConnList').append(card);
        }
    }
    function paintAiConnection(id) {
        const c = aiCards[id];
        const error = Object.values(c.entries).find(entry => entry.error)?.error || '';
        const value = AI_LOCAL[id] ? c.server.value.trim() || AI_LOCAL[id][0] : c.key.value.trim();
        c.out.textContent = credentialState(c.result, value, c.checking, error);
        c.out.className = 'connection' + (c.result?.ok ? ' connected' : error || c.result ? ' error' : ' muted');
        c.error.textContent = error || (c.result && !c.result.ok ? 'Connection could not be verified. Check this connection and try again.' : '');
        c.retry.hidden = !error;
        c.test.disabled = !value || c.checking;
    }
    // The three choices describe themselves; this line only says what is still missing.
    function paintEngineHint() {
        const provider = $('#aiProvider').value;
        $('#aiEngineHint').textContent = form.elements.aiEngine.value !== 'local' && !provider ? 'Choose one, or switch back to Built-in AI.' : '';
        $('#aiCloudNote').hidden = !provider || !!AI_LOCAL[provider];
    }
    function paintAi() {
        const s = state.settings;
        const p = s.aiProvider || '';
        if (!Object.keys(aiCards).length) buildAiCards();
        $('#aiProviderRow').hidden = false;
        paintEngineHint();
        for (const [id, c] of Object.entries(aiCards)) {
            if (!c.entries.key.dirty && document.activeElement !== c.key) c.key.value = (s.aiKeys || {})[id] || '';
            if (!c.entries.server.dirty && document.activeElement !== c.server) c.server.value = (s.aiServers || {})[id] || '';
            if (!c.entries.model.dirty && document.activeElement !== c.model && document.activeElement !== c.pick) {
                const saved = (s.aiModels || {})[id] || '';
                c.model.value = saved;
                if (c.pick.value !== saved || (saved && c.pick.value === '__other')) { c.fillPick(saved); c.model.hidden = true; }
            }
            c.badge.hidden = id !== p;
            paintAiConnection(id);
        }
        paintAiStatus();
    }
    async function saveAiField(p, field, value) {
        const modelChanged = field === 'aiModels' && p === state.settings.aiProvider && (state.settings.aiModels || {})[p] !== value.trim();
        const entry = credentialFields.get(`ai:${p}:${field}`);
        if (!entry) return false;
        entry.input.value = value; entry.edit();
        const saved = await flushCredentials();
        if (saved && modelChanged) { ui.aiPending = true; if (state.settings.aiEngine === 'provider') ui.aiSwapped = true; }
        return saved;
    }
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
    if (api.resetToDefaults) {
        const open = $('#devResetOpen'), dialog = $('#devResetDlg'), resetForm = dialog.querySelector('form');
        const keys = $('#devResetKeepKeys'), library = $('#devResetKeepLibrary'), error = $('#devResetError');
        const cancel = $('#devResetCancel'), go = $('#devResetGo');
        open.hidden = false;
        open.addEventListener('click', () => {
            resetForm.reset();
            error.hidden = true;
            dialog.showModal();
        });
        cancel.addEventListener('click', () => dialog.close());
        dialog.addEventListener('cancel', event => { if (go.disabled) event.preventDefault(); });
        resetForm.addEventListener('submit', async event => {
            event.preventDefault();
            if (go.disabled) return;
            const options = { keepKeys: keys.checked, keepLibrary: library.checked };
            go.disabled = cancel.disabled = keys.disabled = library.disabled = true;
            go.textContent = 'Resetting…';
            error.hidden = true;
            try {
                if (options.keepKeys && !await flushCredentials()) throw new Error('Could not save the latest API key changes. Retry before resetting.');
                await writing;
                await api.resetToDefaults(options);
            } catch (e) {
                error.textContent = e.message;
                error.hidden = false;
                go.textContent = 'Reset and restart';
                go.disabled = cancel.disabled = keys.disabled = library.disabled = false;
                go.focus();
            }
        });
    }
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

    // The status line (Settings → AI and tagging) and the small chip at the bottom while tagging runs.
    function paintAiStatus() {
        const i = ui.aiInfo;
        const c = i.counts;
        const left = c ? c.total - c.done : 0;
        let text = '';
        if (!i.on) text = 'Tagging is off';
        else if (i.confirm) text = 'Waiting for your OK (see above)';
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
        $('#aiStatus').hidden = !(busy || (i.on && i.paused && left) || i.setupText);
        $('#aiStatusText').textContent = i.setupText ? i.setupText : /^Downloading/.test(i.note || '') ? i.note : i.paused ? `AI tags paused: ${left} left` : `AI tagging: ${c ? `${c.done} of ${c.total}` : '…'}`;
        $('#aiStatusPause').textContent = i.paused ? 'Resume' : 'Pause';
    }

    // ---------- Media Pool bins ----------
    const BIN_LABEL = { video: 'Videos', sfx: 'Sound effects', music: 'Music', image: 'Images & textures', gif: 'GIFs' };
    const BIN_DEFAULT = { video: 'Stock Library/Videos', sfx: 'Stock Library/Sounds', music: 'Stock Library/Music', image: 'Stock Library/Images', gif: 'Stock Library/GIFs' };

    // The bins being edited: this project's own (when "Use these bins for this project only" is on), else everyone's.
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
        $('#binsProjectText').textContent = pid ? `Other projects keep their own bins. Open project: ${state.resolve.project}` : 'Open the panel from Resolve with a project open to use this.';
        $('#binsCurrent').checked = cfg.current;
        $('#poolBins').replaceChildren(...Object.keys(BIN_LABEL).map(g => h('div', { class: 'row bin-row' },
            h('label', { for: `pool-bin-${g}`, text: BIN_LABEL[g] }),
            h('input', { id: `pool-bin-${g}`, type: 'text', 'data-bin': g, value: cfg.bins[g] || '', placeholder: BIN_DEFAULT[g], spellcheck: 'false', disabled: cfg.current, 'aria-label': `Media Pool bin for ${BIN_LABEL[g]}` }))));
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
        if (!await applySettings()) return;
        try { state.settings = await api.chooseSaveDir(group, reset); fillSettings(); } catch (e) { toast(e.message, 'err'); }
    }

    async function chooseLibrary() {
        if (!await applySettings()) return;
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
            status($('#toolsReady'), t.ffmpeg.ok && t.ytdlp.ok ? true : null, t.ffmpeg.ok && t.ytdlp.ok ? 'Both ready' : '');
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
    // Stable media categories include every site, including sites awaiting a key.
    const SITE_GROUPS = [
        ['Video and images', ['pexels', 'pixabay', 'nasa', 'youtube', 'unsplash', 'brave', 'flickr', 'coverr', 'europeana', 'loc', 'met', 'cleveland', 'smithsonian', 'wikimedia', 'shutterstock']],
        ['Sound and music', ['freesound', 'jamendo', 'archive', 'openverse', 'ccmixter', 'sfxmint', 'magnific']],
        ['Textures and GIFs', ['polyhaven', 'ambientcg', 'texel3d', 'matlib', 'giphy', 'klipy']],
    ];
    // Key sites by what they offer (Settings and the welcome step share this). Recommended sites
    // lead their group and carry a tag; each credential guide explains access and pricing.
    const KEY_GROUPS = [
        ['Video & photos', ['pixabay', 'youtube', 'pexels', 'unsplash', 'flickr', 'smithsonian', 'brave']],
        ['Sound & music', ['freesound', 'jamendo']],
        ['GIFs', ['giphy', 'klipy']],
        ['Paid (your own account)', ['shutterstock']],
    ];
    const KEY_PLAN = { brave: 'metered', shutterstock: 'paid', lastfm: 'music moods', tmdb: 'film posters' };
    const KEY_RECOMMENDED = new Set(['youtube', 'pixabay', 'freesound', 'giphy', 'brave']);
    const recTag = name => KEY_RECOMMENDED.has(name) ? h('span', { class: 'pill recommended rec', text: 'Recommended' }) : null;
    const sourceBadges = src => [recTag(src.name), src.aiOnly ? h('span', { class: 'pill rec ai', text: 'AI only' }) : null, src.paid ? h('span', { class: 'pill rec paid', text: 'Paid' }) : null].filter(Boolean);
    // Sites with keys, grouped; a group starts open when it holds a recommended site or one still without a key.
    function keyGroupBlocks(items, nameOf, rowOf, hasKey) {
        const by = new Map(items.map(x => [nameOf(x), x]));
        const listed = new Set(KEY_GROUPS.flatMap(([, n]) => n));
        const groups = [...KEY_GROUPS, ['More', [...by.keys()].filter(n => !listed.has(n))]];
        return groups.map(([title, names]) => {
            const rows = names.filter(n => by.has(n)).map(n => by.get(n));
            if (!rows.length) return null;
            const open = rows.some(x => KEY_RECOMMENDED.has(nameOf(x)) && !hasKey(x));
            return h('details', { class: 'kgrp', open }, h('summary', {}, h('span', { text: title })),
                h('div', { class: 'kgrp-rows' }, ...rows.map(rowOf)));
        }).filter(Boolean);
    }
    const keyResults = new Map(); // site -> { ok, text } of the last check, so it survives redrawing
    const keyTested = new Map();  // site -> the value last checked
    // The last check also survives restarts, tied to a fingerprint of the key it tested (never the key itself).
    const KEY_RESULTS_STORE = 'sb-key-results';
    const keyPrint = v => { let x = 2166136261; for (const ch of v) x = Math.imul(x ^ ch.codePointAt(0), 16777619) >>> 0; return x.toString(36); };
    function storedKeyResults() { try { return JSON.parse(localStorage.getItem(KEY_RESULTS_STORE)) || {}; } catch { return {}; } }
    function rememberKeyResult(site, value, res) {
        const all = storedKeyResults();
        all[site] = { fp: keyPrint(value), ok: !!res.ok, status: res.status, text: res.text };
        try { localStorage.setItem(KEY_RESULTS_STORE, JSON.stringify(all)); } catch { /* not remembered */ }
    }
    function recallKeyResult(site, value) {
        if (!value || keyTested.has(site)) return;
        const r = storedKeyResults()[site];
        if (r && r.fp === keyPrint(value)) { keyTested.set(site, value); keyResults.set(site, { ok: r.ok, status: r.status, text: r.text }); }
    }
    const credentialRows = new Map(), providerRows = new Map(), credentialFields = new Map(), disableRevision = new Map();
    let credentialTimer = 0, credentialWriting = Promise.resolve();
    const credentialValue = entry => entry.map ? (state.settings[entry.map] || {})[entry.setting] || '' : state.settings[entry.setting] || '';
    function bindCredential(id, input, setting, map, invalidate) {
        const entry = { input, setting, map, revision: 0, dirty: false, error: '', invalidate };
        input.dataset.credential = id;
        input.value = credentialValue(entry);
        credentialFields.set(id, entry);
        const edit = () => {
            if (entry.draft === input.value && entry.dirty) return;
            entry.draft = input.value; entry.dirty = true; entry.revision++; entry.error = '';
            invalidate();
            clearTimeout(credentialTimer);
            credentialTimer = setTimeout(() => flushCredentials(), 250);
        };
        input.addEventListener('input', edit);
        entry.edit = edit;
        input.addEventListener('change', () => { if (input.value.trim() !== credentialValue(entry) || entry.dirty) edit(); return flushCredentials(); });
        return entry;
    }
    function refreshAvailability() {
        if (!['all', 'folders', 'library', 'collections'].includes(state.site) && !siteUsable(state.site)) state.site = 'all';
        buildTabs(); syncControls(); paintSites(); paintKeyReminder(); runSearch(true);
    }
    function flushCredentials() {
        clearTimeout(credentialTimer);
        credentialWriting = credentialWriting.then(async () => {
            while ([...credentialFields.values()].some(entry => entry.dirty)) {
                const pending = [...credentialFields.values()].filter(entry => entry.dirty).map(entry => ({ entry, value: entry.input.value.trim(), previous: credentialValue(entry), revision: entry.revision }));
                try {
                    state.settings = await saveSettings(() => {
                        const patch = {};
                        for (const { entry, value } of pending) {
                            if (entry.map) (patch[entry.map] ||= { ...(state.settings[entry.map] || {}) })[entry.setting] = value;
                            else patch[entry.setting] = value;
                        }
                        return patch;
                    });
                } catch {
                    for (const { entry } of pending) { entry.error = 'Save failed. Retry to save this draft.'; entry.invalidate(); }
                    $('#settingsSaved').hidden = false; $('#settingsSaved').textContent = 'Credential save failed — retry before leaving';
                    $('#settingsSaved').classList.add('bad');
                    return false;
                }
                for (const { entry, value, previous, revision } of pending) {
                    if (entry.revision === revision) { entry.dirty = false; entry.error = ''; entry.draft = undefined; }
                    fieldBaseline.set(entry.input, value);
                    entry.invalidate();
                    if (entry.map === 'aiModels' && entry.setting === state.settings.aiProvider && previous !== value) {
                        ui.aiPending = true;
                        if (state.settings.aiEngine === 'provider') ui.aiSwapped = true;
                    }
                }
                if (pending.some(({ entry }) => !entry.map)) refreshAvailability();
                flashSaved();
            }
            return true;
        });
        return credentialWriting;
    }
    function credentialState(result, value, checking, error) {
        if (error) return 'Save failed';
        if (checking) return 'Checking';
        if (!value || !result) return ''; // blank until a check says connected or failed
        if (result.ok) return 'Connected';
        if ([401, 403].includes(result.status)) return 'Key rejected';
        if (result.status >= 500 && result.status < 600 || result.status === 429) return 'Service unavailable';
        return 'Connection failed';
    }
    function sourceConnection(c) {
        const value = c.input.value.trim(), entry = c.entry;
        if (!entry.dirty) recallKeyResult(c.src.name, value);
        const result = keyTested.get(c.src.name) === value && !entry.dirty ? keyResults.get(c.src.name) : null;
        c.out.textContent = credentialState(result, value, c.checking, entry.error) || (c.test && !value ? (c.src.needsKey !== false && siteOn(c.src.name) && c.src.name !== 'lastfm' && c.src.name !== 'tmdb' ? 'Needs a key' : 'No key') : '');
        c.out.className = 'connection' + (result?.ok ? ' connected' : result && !result.ok || entry.error ? ' error' : c.out.textContent === 'Needs a key' ? ' need' : ' muted');
        c.error.textContent = entry.error || (result && !result.ok ? 'Connection could not be verified. Check this credential and try again.' : '');
        c.retry.hidden = !entry.error;
        if (c.test) c.test.disabled = !value || !!c.checking;
    }

    function paintSites() {
        const notInAll = state.settings.notInAll || [];
        const noPreview = state.settings.noPreview || [];
        const listed = new Set(SITE_GROUPS.flatMap(([, names]) => names));
        const groups = [...SITE_GROUPS, ['Other', state.sources.map(x => x.name).filter(n => n !== 'folders' && !listed.has(n))]];
        const rows = [];
        for (const [title, names] of groups) {
            const srcs = names.map(n => state.sources.find(x => x.name === n)).filter(Boolean);
            if (!srcs.length) continue;
            if (!providerRows.has('head')) providerRows.set('head', h('div', { class: 'st-row st-head' }, h('span', { text: 'Site' }), h('span', { text: 'On' }), h('span', { text: 'In All' }), h('span', { text: 'Previews' })));
            if (!rows.length) rows.push(providerRows.get('head'));
            if (!providerRows.has('heading:' + title)) providerRows.set('heading:' + title, h('div', { class: 'st-group', text: title }));
            rows.push(providerRows.get('heading:' + title));
            for (const src of srcs) {
                const needKey = src.needsKey && !(state.settings[src.keySetting] || '').trim();
                let c = providerRows.get(src.name);
                if (!c) {
                    const add = h('button', { type: 'button', text: 'Add key', 'aria-label': `Add API key for ${src.label}`, onclick: async () => {
                        if (!await flushCredentials()) return;
                        showSettingsPage('sites'); paintKeys();
                        const key = credentialRows.get(src.name);
                        if (key) { key.row.open = true; key.input.scrollIntoView({ block: 'center' }); key.input.focus(); }
                    } });
                    const needed = h('span', { class: 'key-needed' }, add);
                    const identity = h('div', { class: 'provider-identity' }, h('strong', { text: src.label }), needed, h('span', { class: 'provider-description', text: SITE_WHAT[src.name] || '' }));
                    const on = h('input', { type: 'checkbox', 'data-on': src.name, 'aria-label': `Enable ${src.label}` });
                    const all = h('input', { type: 'checkbox', 'data-all': src.name, 'aria-label': `Include ${src.label} in All` });
                    on.addEventListener('change', () => { c.onDirty = true; disableRevision.set(src.name, (disableRevision.get(src.name) || 0) + 1); all.disabled = !on.checked; });
                    all.addEventListener('change', () => { c.allDirty = true; });
                    const pv = h('input', { type: 'checkbox', 'data-pv': src.name, 'aria-label': `Hover previews for ${src.label}` });
                    pv.addEventListener('change', () => { c.pvDirty = true; });
                    c = { add, needed, on, all, pv, identity, row: h('div', { class: 'provider', 'data-site': src.name, 'data-setting': src.label }, identity, h('label', { class: 'provider-option' }, on), h('label', { class: 'provider-option dependent-option' }, all), h('label', { class: 'provider-option dependent-option' }, pv)) };
                    providerRows.set(src.name, c);
                }
                if (needKey) c.identity.append(c.needed); else c.needed.parentNode?.removeChild(c.needed); // not in the DOM when no key is needed
                c.row.className = 'provider' + (needKey ? ' unavailable' : !siteOn(src.name) ? ' site-off' : '');
                if (c.on.checked === siteOn(src.name)) c.onDirty = false;
                if (c.all.checked === !notInAll.includes(src.name)) c.allDirty = false;
                if (!c.onDirty) c.on.checked = siteOn(src.name);
                c.on.disabled = needKey;
                if (!c.allDirty) c.all.checked = !notInAll.includes(src.name);
                c.all.disabled = needKey || !c.on.checked;
                if (c.pv.checked === !noPreview.includes(src.name)) c.pvDirty = false;
                if (!c.pvDirty) c.pv.checked = !noPreview.includes(src.name);
                c.pv.disabled = needKey || !c.on.checked;
                rows.push(c.row);
            }
        }
        const host = $('#siteToggles');
        if (host.children.length !== rows.length || rows.some((row, i) => host.children[i] !== row)) host.replaceChildren(...rows);
        const folders = state.sources.find(src => src.name === 'folders');
        if (folders && !providerRows.has('library-folders')) {
            providerRows.set('library-folders', true);
            const option = (label, attr, checked) => h('div', { class: 'row', 'data-setting': label },
                h('label', { class: 'lbl', for: `folders-${attr}`, text: label }),
                h('input', { id: `folders-${attr}`, class: 'switch', type: 'checkbox', [`data-${attr}`]: 'folders', checked }));
            const rows = [option('Enable “Your folders” as a site', 'on', siteOn('folders')), option('Include “Your folders” in All searches', 'all', !notInAll.includes('folders'))];
            const [on, all] = rows.map(r => r.querySelector('input'));
            all.disabled = !on.checked;
            on.addEventListener('change', () => { all.disabled = !on.checked; });
            $('#folderSiteToggle').replaceChildren(...rows);
        }
    }

    // Numbered how-to from core/keysteps.js; **bold** marks a button or page name. Sites without steps keep the shared guide.
    function keyGuide(src) {
        const k = globalThis.KeySteps?.KEY_STEPS?.[src.name];
        if (!k) return Welcome.credentialGuide(h, src.name, src);
        const bold = text => text.split('**').map((part, i) => i % 2 ? h('b', { text: part }) : part);
        const host = k.url.replace(/^https?:\/\//, '').replace(/\/$/, '');
        return h('div', { class: 'tutorial' },
            h('div', { class: 'ktitle', text: `How to get a ${src.label} key · about ${k.minutes} minutes` }),
            h('ol', { class: 'howto' }, ...k.steps.map(t => h('li', {}, h('span', {}, ...bold(t))))),
            h('div', { class: 'kact' }, h('button', { type: 'button', text: `Open ${host} ↗`, onclick: () => api.openExternal(k.url) }),
                h('span', { class: 'knote', text: k.note })));
    }

    function paintKeys() {
        const s = state.settings;
        // The board's sites first, in its order; other keyed sites follow the "Also uses a key" rows.
        const KEY_ORDER = ['pixabay', 'pexels', 'youtube', 'freesound', 'unsplash', 'brave'];
        const needing = state.sources.filter(x => x.needsKey), keyed = KEY_ORDER.map(n => needing.find(x => x.name === n)).filter(Boolean);
        const more = needing.filter(x => !KEY_ORDER.includes(x.name)).sort((a, b) => Number(KEY_RECOMMENDED.has(b.name)) - Number(KEY_RECOMMENDED.has(a.name)));
        const freesoundExtras = $('#freesoundExtras'), shutterstockExtras = $('#shutterstockExtras');
        shutterstockExtras.hidden = !needing.some(x => x.name === 'shutterstock');
        const row = src => {
            let c = credentialRows.get(src.name);
            if (!c) {
                const input = h('input', { name: src.keySetting, type: 'password', placeholder: 'Paste your key', autocomplete: 'off', spellcheck: 'false', 'aria-label': `${src.label} key` });
                const out = h('span', { class: 'connection', 'data-test-result': src.name, role: 'status', 'aria-live': 'polite' });
                const error = h('p', { class: 'error-line', role: 'status' });
                const test = h('button', { type: 'button', text: 'Test', onclick: () => checkKey(input) });
                const retry = h('button', { type: 'button', text: 'Retry save', hidden: true, onclick: () => flushCredentials() });
                c = { src, input, out, error, test, retry, checking: false, enableEligible: !(s[src.keySetting] || '').trim(), enableRevision: disableRevision.get(src.name) || 0 };
                c.entry = bindCredential('site:' + src.name, input, src.keySetting, '', () => { c.checking = false; keyResults.delete(src.name); keyTested.delete(src.name); sourceConnection(c); });
                c.row = h('details', { class: 'credential', 'data-site': src.name, 'data-setting': `${src.label} API key` },
                    h('summary', {}, h('span', { class: 'credential-heading' }, h('span', { text: src.label }), h('span', { class: 'credential-use', text: SITE_WHAT[src.name] || Welcome.keyHowTo(src.name)?.purpose || '' }), ...sourceBadges(src)), h('span', { class: 'plan', text: KEY_PLAN[src.name] || 'free' }), out),
                    h('div', { class: 'key-row' }, input, test, retry), error, keyGuide(src),
                    src.name === 'freesound' ? freesoundExtras : src.name === 'shutterstock' ? shutterstockExtras : null);
                credentialRows.set(src.name, c);
            }
            if (!c.entry.dirty && document.activeElement !== c.input) c.input.value = s[src.keySetting] || '';
            sourceConnection(c);
            // A saved key nobody has checked yet gets checked once, so a working key reads Connected without a click.
            const saved = (s[src.keySetting] || '').trim();
            if (src.needsKey !== false && saved && !c.entry.dirty && !c.checking && !c.out.textContent && c.autoChecked !== saved) {
                c.autoChecked = saved;
                queueMicrotask(() => checkKey(c.input));
            }
            return c.row;
        };
        // TMDB needs your own free key: film details and posters only, no search source.
        // Last.fm isn't a search site: its key only fills in music moods, so it sits in its own group.
        const lastfm = { name: 'lastfm', label: 'Last.fm', keySetting: 'lastfmKey', keyUrl: 'https://www.last.fm/api/account/create', paid: false };
        const tmdb = { name: 'tmdb', label: 'TMDB', keySetting: 'tmdbKey', keyUrl: 'https://www.themoviedb.org/settings/api', paid: false };
        if (!paintKeys.also) paintKeys.also = h('div', { class: 'st-group', text: 'Also uses a key' });
        const rows = [...keyed.map(row), paintKeys.also, row(lastfm), row(tmdb), ...more.map(row)], host = $('#keyRows');
        if (host.children.length !== rows.length || rows.some((item, i) => host.children[i] !== item)) host.replaceChildren(...rows);
    }

    // The key check Settings and the welcome flow share: test, remember the result, switch a newly working site on.
    async function runKeyTest(site, value, wasMissing, current = () => keyTested.get(site) === value) {
        const src = state.sources.find(x => x.name === site);
        const intent = disableRevision.get(site) || 0;
        let r;
        try { r = await api.testKey(site, value); } catch { r = { ok: false }; }
        if (!current()) return null;
        const res = { ok: r.ok, status: r.status, text: r.ok ? 'Connected' : credentialState(r, value, false, '') };
        keyResults.set(site, res);
        rememberKeyResult(site, value, res);
        if (r.ok && wasMissing && src && !siteOn(site) && intent === (disableRevision.get(site) || 0)) {
            // A new key that works: the site is wanted, so switch it on.
            try {
                state.settings = await saveSettings(() => ({ disabledSources: intent === (disableRevision.get(site) || 0) && current() ? (state.settings.disabledSources || []).filter(n => n !== site) : [...(state.settings.disabledSources || [])] }));
            } catch {
                toast('Credential verified, but the site could not be enabled. Retry its On control.', 'err');
                return res;
            }
            if (siteOn(site)) toast(`${SITE_LABEL[site] || site} is on now.`, 'ok');
            syncControls();
            runSearch(true);
        }
        return res;
    }


    // Remote checks require an explicit Test; typing only saves the credential.
    async function checkKey(input) {
        const c = [...credentialRows.values()].find(row => row.input === input);
        if (!c || !await flushCredentials()) return;
        if (c.checking) return;
        const site = c.src.name;
        const value = input.value.trim();
        if (!value) return;
        const revision = c.entry.revision;
        keyTested.set(site, value);
        c.checking = true; sourceConnection(c);
        const current = () => c.entry.revision === revision && !c.entry.dirty && input.value.trim() === value && state.settings[c.src.keySetting] === value;
        const eligible = c.enableEligible && c.enableRevision === (disableRevision.get(site) || 0);
        const res = await runKeyTest(site, value, eligible, current);
        if (!current()) return;
        c.checking = false;
        if (res?.ok) c.enableEligible = false;
        sourceConnection(c); refreshAvailability();
    }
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
            if (!n.dataset.notice && !n.querySelector(':scope > .notice-x')) n.append(h('button', { class: 'btn icon ghost notice-x', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => n.remove() }, icon('close')));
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
                toast('No more key reminders. You can turn them back on in Settings → Sites and keys.');
            } })));
    }

    // Recognised yt-dlp downloads per folder; filled in after a scan, so the lists paint at once.
    let knownCounts = {};
    let folderCounts = {}; // per library folder: { shown, skipped }
    const FOLDER_TYPES = [['auto', 'Auto'], ['sound', 'Sound effects'], ['music', 'Music'], ['video', 'Video'], ['image', 'Images'], ['texture', 'Textures'], ['gif', 'GIFs']];
    const FOLDER_TYPE_TIP = 'What this folder holds: everything in it is shown and imported as that type. Music folders show their albums; series with season folders are found in Auto and Video folders.';

    // typed: the folder's type can be picked (Your folders, not Already downloaded).
    function countText(f, type) {
        const { shown, skipped } = folderCounts[f];
        const label = FOLDER_TYPES.find(([v]) => v === type)?.[1] || type;
        return `${shown.toLocaleString()} files${skipped ? ` · ${skipped.toLocaleString()} skipped (not ${label})` : ''}`;
    }

    function folderRows(list, remove, typed = false) {
        const types = state.settings.folderTypes || {};
        return list.length ? list.map(f => h('div', { class: 'folder' },
            h('span', {}, f.split(/[\\/]/).filter(Boolean).pop() || f, h('span', { class: 'folder-path', text: f })),
            h('div', { class: 'folder-controls' },
            typed && folderCounts[f] ? h('span', { class: 'folder-count muted', title: 'Files found in this folder' }, countText(f, types[f] || 'auto')) : null,
            typed ? h('select', { class: 'folder-type', title: FOLDER_TYPE_TIP, 'aria-label': `What ${f} holds`, onchange: e => setFolderType(f, e.target.value) },
                ...FOLDER_TYPES.map(([v, label]) => h('option', { value: v, text: label, selected: (types[f] || 'auto') === v }))) : null,
            /^(?:[a-z]:[\\/]|[\\/]{2}|\/)/i.test(f) ? h('button', { type: 'button', title: 'Open folder', 'aria-label': `Open ${f}`, onclick: () => api.openLibraryFolder(f).catch(e => toast(e.message, 'err')) }, icon('folder')) : null,
            h('button', { type: 'button', title: 'Remove', 'aria-label': `Remove ${f}`, onclick: () => remove(f) }, icon('close')))))
            : [h('span', { class: 'muted small', text: 'No folders yet.' })];
    }

    function paintFolders() {
        api.folderCounts?.().then(c => { if (JSON.stringify(c) !== JSON.stringify(folderCounts)) { folderCounts = c; paintFolders(); } }).catch(() => {});
        $('#folderList').replaceChildren(...folderRows(state.settings.localFolders || [], removeFolder, true));
        $('#knownList').replaceChildren(...folderRows(state.settings.youtubeFolders || [], removeKnownFolder));
        const excluded = state.settings.scanExclude || [];
        $('#excludeList').replaceChildren(...excluded.map(f => h('span', { class: 'xchip' }, h('span', { text: f }),
            h('button', { type: 'button', title: 'Remove', 'aria-label': `Remove ${f}`, onclick: () => removeExclude(f) }, icon('close')))));
        $('#excludeSummary').textContent = `Excluded folders (${excluded.length})`;
        const counted = (state.settings.localFolders || []).filter(f => folderCounts[f]);
        $('#folderCount').textContent = counted.length ? `${counted.reduce((n, f) => n + folderCounts[f].shown, 0).toLocaleString()} files in ${counted.length} folder${counted.length === 1 ? '' : 's'}.` : '';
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
            paintFolders();
            if (state.site === 'library' || state.site === 'folders') runSearch(true);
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
        if (!await applySettings()) return;
        try {
            const r = await api.exportSetup();
            if (r.saved) toast('Setup saved.', 'ok');
        } catch (e) { toast(e.message, 'err'); }
    });
    $('#setupImport').addEventListener('click', async () => {
        if (!await applySettings()) return;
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
        const btn = $('#folderRescan');
        btn.disabled = true;
        try {
            const c = await api.rescanFolders();
            if (c && typeof c === 'object') { folderCounts = c; paintFolders(); }
            const n = Object.values(folderCounts).reduce((a, x) => a + x.shown + x.skipped, 0);
            toast(`Found ${n.toLocaleString()} files in ${Object.keys(folderCounts).length} folders.`, 'ok');
        } catch (e) { toast(e.message, 'err'); } finally { btn.disabled = false; }
        countKnown();
    });

    // Settings come in pages (tabs); the last one you looked at opens again.
    // Pages that were renamed or merged: a remembered page or an old openSettings('…') still lands in the right place.
    const SET_PAGE_ALIAS = { files: 'places', resolve: 'places', folders: 'library', youtube: 'downloads', sound: 'browsing' };
    function showSettingsPage(name) {
        cancelShortcutCapture(false);
        name = SET_PAGE_ALIAS[name] || name;
        if (name === 'appearance' && !state.settings.showAppearancePage) name = 'general';
        const pages = [...document.querySelectorAll('#settings [data-page]')];
        if (!pages.some(p => p.dataset.page === name)) name = 'general';
        window.StockHelp?.hide?.();
        for (const p of pages) p.hidden = p.dataset.page !== name;
        const active = pages.find(p => p.dataset.page === name);
        if (active) active.scrollTop = 0;
        for (const b of document.querySelectorAll('#setTabs button')) { b.setAttribute('aria-selected', String(b.dataset.tab === name)); b.setAttribute('aria-current', b.dataset.tab === name ? 'page' : 'false'); }
        $('#setPage').value = name;
        $('#settingsCurrentPage').textContent = tabLabel(name) || 'General';
        $('#settings').classList.add('wide');
        paintChanged();
    }
    // A nav link's own words (its count badge is a child element).
    const tabLabel = name => document.querySelector(`#setTabs [data-tab="${name}"]`)?.firstChild?.textContent.trim() || '';
    $('#setTabs').addEventListener('click', async e => {
        const b = e.target.closest('button[data-tab]');
        if (!b) return;
        if (!await flushCredentials()) return;
        const s = $('#setSearch');
        if (s && s.value) { s.value = ''; searchSettings(''); }
        showSettingsPage(b.dataset.tab);
    });
    $('#setPage').addEventListener('change', async e => { if (await flushCredentials()) showSettingsPage(e.target.value); });
    function placeSettingsSearch() {
        if (!window.matchMedia) return;
        const narrow = window.matchMedia('(max-width:700px)').matches;
        const host = $(narrow ? '#settingsMobileSearchHost' : '#settingsSearchHost');
        if (narrow) host.parentElement.insertBefore(host, host.parentElement.querySelector('.mobile-page'));
        host.append($('#settingsSearch'));
    }
    window.addEventListener?.('resize', placeSettingsSearch);
    $('#settingsClear').addEventListener('click', () => { $('#setSearch').value = ''; searchSettings(''); $('#setSearch').focus(); });
    form.addEventListener('click', async e => {
        const link = e.target.closest('[data-settings-page]');
        if (link) { e.preventDefault(); if (await flushCredentials()) showSettingsPage(link.dataset.settingsPage); }
    });

    // Search: a list of matching settings (page › section); clicking one opens its page and scrolls to it.
    const OPTION_SEL = '.row, summary, .provider, .credential, .folder, .choice';
    const plain = el => { if (el.matches('.choice-row')) return el.dataset.setting; const t = el.querySelector('label, .label')?.cloneNode(true); if (t) { t.querySelectorAll('.folder-path').forEach(x => x.remove()); return t.textContent.replace(/\s+/g, ' ').trim(); } const c = el.cloneNode(true); c.querySelectorAll('.help, input, select, textarea, option, script, .folder-path').forEach(x => x.remove()); return c.textContent.replace(/\s+/g, ' ').trim(); };
    let setHits = [];
    function searchSettings(raw) {
        const q = raw.trim().toLowerCase();
        const box = $('#setResults');
        setHits = [];
        box.replaceChildren();
        $('#setTabs').hidden = !!q;
        $('#settingsClear').hidden = !q;
        if (!q) { box.hidden = true; $('#setNone').hidden = true; return; }
        // Index labels only. Input values, endpoints, paths and discovered models stay private.
        const text = el => { const copy = el.cloneNode(true); copy.querySelectorAll('input, select, textarea, code, .status, .help, .ask-log, .folder-path').forEach(n => n.remove()); return copy.textContent.toLowerCase(); };
        for (const page of document.querySelectorAll('#settings [data-page]')) {
            if (document.querySelector(`#setTabs [data-tab="${page.dataset.page}"]`)?.hidden) continue;
            const tab = tabLabel(page.dataset.page) || page.dataset.page;
            for (const sec of page.querySelectorAll('section')) {
                const head = sec.querySelector(':scope > h2, :scope > h3, :scope > .head h3');
                const secName = head ? plain(head) : '';
                if (head && text(head).includes(q)) setHits.push({ page: page.dataset.page, el: head, label: secName, where: tab });
                const all = [...sec.querySelectorAll(OPTION_SEL)].filter(o => o.closest('section') === sec && !o.closest('.row[hidden]'));
                for (const o of all.filter(o => !o.matches('details') || !o.querySelector('.row'))) {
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
        // A setting inside a hidden disclosure (silence settings) lands on the switch that reveals it.
        const el = hit.el.closest('details[hidden]')?.previousElementSibling || hit.el;
        for (let node = el; node; node = node.parentElement) if (node.matches('details')) node.open = true;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.remove('set-found');
        void el.offsetWidth;
        el.classList.add('set-found');
        setTimeout(() => el.classList.remove('set-found'), 2000);
        const input = el.matches('summary, input, select, button') ? el : el.querySelector('input:not([type=hidden]), select:not([hidden]), textarea, button');
        const target = input || el;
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

    let opened = null; // values when Settings was opened: change markers and Reset changes count from here
    function openSettings(page) {
        if (!$('#settings').open) opened = JSON.parse(JSON.stringify(state.settings));
        refreshDiagnostics();
        $('#setSearch').value = '';
        searchSettings('');
        fillSettings();
        $('#versionText').textContent = state.version ? `Version ${state.version}${state.changedAt ? `, code from ${new Date(state.changedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : ''}` : '';
        $('#versionText').title = state.pluginDir ? `Running from ${state.pluginDir}` : '';
        showSettingsPage(typeof page === 'string' ? page : 'general');
        placeSettingsSearch();
        $('#settings').showModal();
    }


    // ---------- changed values, Reset changes, hover to try ----------
    // Credentials, folders and shortcuts never count as "changed" and Reset changes never touches them.
    const NEVER_CHANGED = new Set(['libraryDir', 'localFolders', 'scanExclude', 'saveDirs', 'shortcuts', 'devMode', 'aiProvider']);
    const pageRows = page => [...document.querySelectorAll(`#settings main[data-page="${page}"] .row`)].map(row => ({ row, input: row.querySelector('[name]') }))
        .filter(({ input }) => input && !input.dataset.credential && !NEVER_CHANGED.has(input.name) && (input.name === 'hoverKey' || !/Key$/.test(input.name)));
    const settingNow = name => name.startsWith('sa.') ? state.settings.soundAdvanced?.[name.slice(3)] : state.settings[name];
    const settingOpened = name => name.startsWith('sa.') ? opened?.soundAdvanced?.[name.slice(3)] : opened?.[name];
    const isChanged = name => !!opened && JSON.stringify(settingNow(name)) !== JSON.stringify(settingOpened(name));
    function paintChanged() {
        const appearance = document.querySelector('#setTabs [data-tab="appearance"]');
        if (appearance) appearance.hidden = !state.settings.showAppearancePage;
        let here = 0;
        const current = document.querySelector('#settings main[data-page]:not([hidden])')?.dataset.page;
        for (const tab of document.querySelectorAll('#setTabs button[data-tab]')) {
            const page = tab.dataset.tab;
            let n = 0;
            for (const { row, input } of pageRows(page)) { const c = isChanged(input.name); row.classList.toggle('changed', c); if (c) n++; }
            // Sites and keys counts switched-on sites still waiting for a key instead of changed values.
            if (page === 'sites') n = state.sources.filter(x => x.needsKey && siteOn(x.name) && !hasKey(x.name)).length;
            let badge = tab.querySelector('.cnt');
            if (n) { if (!badge) tab.append(badge = h('span', { class: 'cnt mono acc' })); badge.textContent = String(n); } else badge?.remove();
            if (page === current) here = n;
        }
        const label = $('#setChanged');
        label.hidden = !here;
        label.replaceChildren(h('span', { class: 'acc mono', text: String(here) }), current === 'sites' ? ' need a key' : ' changed');
        const reset = $('#setResetPage');
        reset.hidden = !here || current === 'sites';
        reset.textContent = `Reset changes (${here})`;
    }
    const currentPage = () => document.querySelector('#settings main[data-page]:not([hidden])')?.dataset.page;
    function paintDependents() {
        const on = state.settings.hoverPreviews !== false;
        $('#hoverKey').disabled = on;
        $('#hoverKeyHint').textContent = on ? 'Not needed while Play on hover is on.' : 'Press it over a card to preview that card.';
        $('#hoverKey').closest('.row')?.classList.toggle('off', on);
        const s = state.settings, hint = (id, text) => { $(id).textContent = text; };
        $('#silenceSettings').hidden = !s.skipSilence;
        hint('#uiScaleHint', (s.uiScale || 'auto') === 'auto' ? 'Auto matches your screen.' : 'Sets the size of text and buttons.');
        hint('#soundQualityHint', s.soundQuality === 'original' ? 'Needs a Freesound login (Sites and keys).' : '');
        const noAudio = s.youtubeMode !== 'audio', format = form.querySelector('.seg[data-seg=youtubeAudioFormat]');
        for (const b of format.querySelectorAll('button')) b.disabled = noAudio;
        format.closest('.row')?.classList.toggle('off', noAudio);
        hint('#audioFormatHint', noAudio ? 'Only used with Audio only.' : '');
        hint('#normalizeHint', { peak: 'Best for short hits.', loudness: 'Best for longer sounds.' }[s.normalizeSounds] || 'Makes an even-volume copy. Needs ffmpeg.');
        const beside = s.convertSaveTo === 'beside';
        hint('#convertSaveHint', beside ? 'Copies next to an original are never cleaned up.' : 'In the Library’s Converted folder.');
        form.elements.cleanConverted.disabled = beside;
        form.elements.cleanConverted.closest('.row')?.classList.toggle('off', beside);
    }
    async function afterReset() {
        fillSettings(); buildTabs(); syncControls(); ctx.syncGifAutoplay?.(); paintMusicTitles(); ctx.paintLibrary?.();
    }
    $('#setResetPage').addEventListener('click', () => {
        $('#resetChangesTitle').textContent = `Reset changes on ${tabLabel(currentPage()) || 'this page'}?`;
        $('#resetChangesDlg').showModal();
    });
    $('#resetChangesGo').addEventListener('click', async () => {
        $('#resetChangesDlg').close();
        await applying;
        const patch = {};
        for (const { input } of pageRows(currentPage())) {
            if (!isChanged(input.name)) continue;
            if (input.name.startsWith('sa.')) (patch.soundAdvanced ||= { ...state.settings.soundAdvanced })[input.name.slice(3)] = settingOpened(input.name);
            else patch[input.name] = settingOpened(input.name);
        }
        if (!Object.keys(patch).length) return;
        try { state.settings = await saveSettings(patch); } catch (e) { toast(e.message, 'err'); return; }
        await afterReset();
        toast('Changes reset');
    });
    function paintMusicTitles() { document.body.classList.toggle('music-titles-hover', state.settings.musicCoverTitles === 'hover'); }
    function paintSegs() {
        for (const seg of document.querySelectorAll('#settings .seg[data-seg]')) {
            const v = state.settings[seg.dataset.seg];
            for (const b of seg.querySelectorAll('button')) b.classList.toggle('on', b.dataset.value === v);
        }
    }
    form.addEventListener('click', e => {
        const b = e.target.closest('.seg[data-seg] button');
        if (!b) return;
        const input = b.parentElement.querySelector('input[type=hidden]');
        endPreview();
        input.value = b.dataset.value;
        for (const x of b.parentElement.querySelectorAll('button')) x.classList.toggle('on', x === b);
        input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    // Hover or focus a choice in Browsing to try it in the panel; click keeps it.
    let saved = null;
    const PREVIEWED = ['textureTab', 'illustrationTab', 'musicCoverTitles', 'gifAutoplay', 'showUngroupedBelow'];
    function repaintFor(name) {
        if (name === 'textureTab' || name === 'illustrationTab') { buildTabs(); syncControls(); }
        else if (name === 'musicCoverTitles') paintMusicTitles();
        else if (name === 'gifAutoplay') ctx.syncGifAutoplay?.();
        else if (name === 'showUngroupedBelow') ctx.paintLibrary?.();
    }
    function previewSetting(name, value) {
        if (!PREVIEWED.includes(name)) return;
        endPreview();
        if (JSON.stringify(state.settings[name]) === JSON.stringify(value)) return;
        saved = { name, settings: state.settings };
        state.settings = { ...state.settings, [name]: value };
        repaintFor(name);
    }
    function endPreview() {
        if (!saved) return;
        const { name, settings } = saved;
        saved = null;
        state.settings = settings;
        repaintFor(name);
    }
    const tryTarget = e => {
        const b = e.target.closest?.('.seg[data-seg] button');
        if (b) return [b.parentElement.dataset.seg, b.dataset.value];
        const sw = e.target.closest?.('input.switch');
        return sw && PREVIEWED.includes(sw.name) ? [sw.name, !sw.checked] : null;
    };
    for (const [ev, enter] of [['pointerover', true], ['focusin', true], ['pointerout', false], ['focusout', false]]) {
        form.addEventListener(ev, e => {
            const t = tryTarget(e);
            if (!t) return;
            if (enter) previewSetting(...t); else endPreview();
        });
    }

    function paintLibraryStorage() {
        const s = state.settings;
        $('#libraryStorage').replaceChildren(h('div', { class: 'folder' },
            h('span', {}, 'Library folder', h('span', { class: 'folder-path mono', text: s.libraryDir })),
            h('div', { class: 'folder-controls' }, h('button', { type: 'button', text: 'Open', 'aria-label': 'Open the Library folder', onclick: () => api.openLibraryFolder().catch(e => toast(e.message, 'err')) }),
                h('button', { type: 'button', text: 'Change…', 'aria-label': 'Change the Library folder', onclick: chooseLibrary }))));
    }

    function collectSettings() {
        const patch = {};
        for (const el of form.elements) {
            if (!el.name) continue;
            if (el.dataset.credential) continue;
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
        patch.noPreview = kept(state.settings.noPreview, 'pv');
        for (const key of ['disabledSources', 'notInAll', 'noPreview']) if (patch[key].length === (state.settings[key] || []).length && patch[key].every(n => (state.settings[key] || []).includes(n))) delete patch[key];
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
            if (!await flushCredentials()) return false;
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
                paintSites();
                paintKeyReminder();
            }
            if (changed('tagsOnCards') || changed('showResultCount')) runSearch(true);
            if (changed('showUngroupedPanel')) ctx.paintManualOrganization?.();
            if (changed('musicLayout')) paintMusicLayout();
            if (changed('gifAutoplay')) ctx.syncGifAutoplay?.();
            if (['levelPreviews', 'compressVolume', 'skipSilence'].some(changed)) ctx.paintSoundControls?.();
            if (changed('keyReminder')) { reminderHidden = false; paintKeyReminder(); }
            if (['aiTagging', 'aiEngine', 'aiTagFolders', 'aiExtraTags', 'aiProvider', 'aiModels'].some(changed)) {
                // Tagging only starts once Settings is closed with Done. A different AI means the old tags are replaced then.
                ui.aiPending = true;
                if (changed('aiEngine') || (state.settings.aiEngine === 'provider' && ['aiProvider', 'aiModels'].some(changed))) ui.aiSwapped = true;
                paintAi();
            }
            const searchChanged = ['videoQuality', 'imageQuality', 'textureQuality', 'soundQuality', 'libraryDir', 'youtubePlaylists', 'youtubeMaxMinutes', 'shortAudioSoundSeconds'].some(changed);
            if (keysChanged || sitesChanged || searchChanged) runSearch(true);
            else if (['normalizeSounds', 'saveDirs', 'soundAdvanced'].some(changed)) refreshAllFlags();
            if (changed('soundAdvanced') || patch.soundAdvanced) paintSoundAdvanced(); // shows the numbers as kept (in range)
            paintChoices();
            paintSegs(); paintDependents(); paintChanged();
            if (['textureTab', 'illustrationTab'].some(changed)) { buildTabs(); syncControls(); runSearch(true); }
            if (changed('musicCoverTitles')) paintMusicTitles();
            if (changed('showUngroupedBelow')) ctx.paintLibrary?.();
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
        endPreview(); // a click on a switch keeps what was being tried; saving compares against the real settings
        if (e.target.name === 'aiEngine' || e.target.name === 'aiProvider') paintEngineHint();
        if (e.target.dataset.credential || e.target.closest('.dir-btns, #poolBins, #binsCurrent, #binsProject, .ai-fields, .ai-ask')) return; // these save themselves
        applySettings();
    });
    form.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); e.target.blur(); }
    });
    // Closing with Esc doesn't blur the field you were typing in, so apply that too.
    $('#settings').addEventListener('close', async () => {
        window.StockHelp?.hide?.();
        if (!await flushCredentials()) { $('#settings').showModal(); return; }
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
            if (!await flushCredentials()) return;
            state.settings = await saveSettings(collectSettings());
            state.settings = state.settings.freesoundToken ? await api.freesoundLogout() : await api.freesoundLogin();
            fillSettings();
        } catch (e) { toast(e.message, 'err'); }
    });


    // General → Uninstall…: only for installed copies; main asks for confirmation and says what stays.
    const uninstallBtn = $('#uninstallBtn');
    const row = uninstallBtn?.closest?.('.row');
    if (row) row.hidden = true;
    if (uninstallBtn && api.canUninstall) {
        api.canUninstall().then(ok => { uninstallBtn.hidden = row.hidden = !ok; }).catch(() => {});
        uninstallBtn.addEventListener('click', () => api.uninstall().catch(e => toast(e.message, 'err')));
    }

    return { form, esc, SAVE_SUB, status, joinPath, sourceBadges, paintAppearance, paintHelp, paintAiStatus, paintKeyReminder, addFolder, plain, openSettings, flushCredentials };
};
