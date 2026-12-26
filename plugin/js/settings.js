// The Settings dialog (all its pages, search, the key checks).
// app.js creates it once with the panel's helpers; it reads and changes the shared `state`.
window.StockSettings = function createSettings(ctx) {
    const { api, $, SITE_LABEL, state, h, icon, devOn, toast, SITE_WHAT, siteOn, hasKey, siteUsable, siteKinds, buildTabs, syncControls, paintMusicLayout, runSearch, hover, pick, leavePlaylistView, RESERVED_KEYS, actions, paintCollBar, refreshAllFlags, paintSwapSwitch } = ctx;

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
            parts.push(`<section class="set-card"><div class="head"><div><h3>${esc(group)}</h3></div></div><div class="keys">`);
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
        if (fixed.length) parts.push('<section class="set-card"><div class="head"><div><h3>Fixed keys</h3><p>These cannot be changed.</p></div></div><div class="keys">', ...fixed.map(item =>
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
        try { state.settings = await saveSettings({ shortcuts: next }); flashSaved(); syncControls(); } catch (err) { toast(err.message, 'err'); }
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
        const chord = e.key === ' ' ? 'Space' : e.key.toUpperCase();
        const clash = Shortcuts.conflict({ ...state.settings, hoverKey: '\u0000' }, 'hover', chord);
        if (clash) { toast(`“${chord}” is used for “${clash.label}”. Pick another key.`, 'err'); return; }
        e.target.value = e.key.toLowerCase();
        e.target.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const SAVE_LABEL = { video: 'Video', music: 'Music', sfx: 'Sound', image: 'Images', texture: 'Textures', illustration: 'Illustrations', gif: 'GIFs' };
    const SAVE_SUB = { video: 'Videos', sfx: 'Sound Effects', music: 'Music', image: 'Images', texture: 'Images/Textures', illustration: 'Images/Illustrations', gif: 'Videos/GIFs' };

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
        root.classList.toggle('page-colors', !!state.settings.pageColors);
        paintSwapSwitch?.();
        root.classList.toggle('no-motion', state.settings.animations === false);
        const light = state.settings.theme === 'light';
        if (light) root.dataset.theme = 'light'; else delete root.dataset.theme;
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
        if (state.settings.theme === 'light') for (const name of ['--panel', '--panel-2', '--nav', '--chrome']) settingsRoot.style.removeProperty(name);
        else {
            for (const [name, value] of Object.entries({ '--panel': palette?.panel || '#212124', '--panel-2': palette?.panel2 || '#424249' })) settingsRoot.style.setProperty(name, value);
            const chrome = state.settings.panelTone === 'warm' ? ['#201d1b', '#292522'] : state.settings.panelTone === 'slate' ? ['#191e25', '#242b34'] : ['#1c1c1f', '#242427'];
            settingsRoot.style.setProperty('--nav', chrome[0]); settingsRoot.style.setProperty('--chrome', chrome[1]);
        }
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
        const before = state.settings;
        try { state.settings = await saveSettings({ ...window.StockAppearance.DEFAULTS }); } catch (e) { toast(e.message, 'err'); return; }
        flashSaved();
        for (const key of window.StockAppearance.KEYS) {
            const el = form.elements[key];
            if (!el) continue;
            if (el.type === 'checkbox') el.checked = !!state.settings[key];
            else el.value = state.settings[key];
            fieldBaseline.set(el, fieldValue(el));
        }
        applyEffects(before); paintGroupEditor();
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
        const sites = state.sources.filter(s => s.name !== 'folders' && siteUsable(s.name) && (searchKind === 'common' || s.kinds.includes(searchKind)));
        if (searchSource !== 'all' && !sites.some(s => s.name === searchSource)) searchSource = 'all';
        const target = { kind: searchKind, source: searchSource }, common = searchKind === 'common' && searchSource === 'all';
        const defaults = state.settings.searchDefaults || D.seed(state.settings.filters);
        const own = D.scope(defaults, target), effective = D.resolve(defaults, searchKind, searchSource);
        const title = `${searchSource === 'all' ? '' : (SITE_LABEL[searchSource] || searchSource) + ' · '}${SEARCH_LABELS[searchKind]} defaults`;
        const cap = searchSource === 'all' ? null : D.capabilities(searchSource, searchKind);
        if (cap && searchKind === 'common') {
            const supported = state.sources.find(s => s.name === searchSource)?.kinds || [];
            for (const key of ['sort', 'maxLength', 'minQuality', 'commercialOnly', 'cc0Only']) cap[key] = supported.map(kind => D.capabilities(searchSource, kind)[key]).find(Boolean) || false;
        }
        const fields = { sort: ['Sort results by', [['popular', 'Popular'], ['latest', 'Latest']]] };
        if (['common', 'video', 'image', 'gif'].includes(searchKind)) fields.minQuality = ['Minimum resolution', [['', 'Any resolution'], ['720p', '720p'], ['1080p', '1080p'], ['4k', '4K']]];
        if (['common', 'video', 'image', 'texture', 'gif'].includes(searchKind)) fields.orientation = ['Shape', [['', 'Any shape'], ['landscape', 'Landscape'], ['portrait', 'Vertical'], ['square', 'Square']]];
        if (['common', 'video', 'audio', 'music'].includes(searchKind)) fields.maxLength = ['Maximum length', [[0, 'No limit'], [3, '3 seconds'], [10, '10 seconds'], [30, '30 seconds'], [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes']]];
        fields.commercialOnly = ['Usage rights', [[false, 'Any usage rights'], [true, 'Commercial use only']]];
        fields.hideAi = ['AI-generated results', [[false, 'Show all'], [true, 'Hide AI']]];
        if (['common', 'video'].includes(searchKind) || (['audio', 'music'].includes(searchKind) && ['all', 'youtube'].includes(searchSource))) {
            fields.hideShortForm = ['Vertical clips and YouTube Shorts', [[false, 'Show all'], [true, 'Hide short-form']]];
        }
        if ((common || ['audio', 'music'].includes(searchKind)) && (!cap || cap.cc0Only)) fields.cc0Only = ['No-credit license filter', [[false, 'Off'], [true, 'On (supported sites only)']]];
        if (['common', 'gif'].includes(searchKind)) fields.gifType = ['GIF search type', [['gifs', 'GIFs'], ['stickers', 'Stickers']]];
        fields.exclude = ['Hide results with these words'];
        const values = (key, value) => fields[key]?.[1]?.find(([v]) => v === value)?.[1] ?? String(value);
        async function save(patch, reset = false) {
            try {
                state.settings = await saveSettings(() => ({ searchDefaults: reset ? D.reset(state.settings.searchDefaults || D.seed(state.settings.filters), target) : D.edit(state.settings.searchDefaults, state.settings.filters, target, patch) }));
                flashSaved(); refreshExceptions(); return true;
            } catch (e) { toast(e.message, 'err'); return false; }
        }
        const SHORT = { 'Any usage rights': 'Any', 'Commercial use only': 'Commercial only', 'Show all': 'Show', 'Hide AI': 'Hide', '3 seconds': '3 s', '10 seconds': '10 s', '30 seconds': '30 s', '1 minute': '1 min', '2 minutes': '2 min', '5 minutes': '5 min', '10 minutes': '10 min', 'Any resolution': 'Any', 'Any shape': 'Any', 'On (supported sites only)': 'On' };
        const parentName = searchKind !== 'common' && searchSource !== 'all' ? SEARCH_LABELS[searchKind] : 'Common';
        const scopeName = searchSource === 'all' ? SEARCH_LABELS[searchKind] : `${SITE_LABEL[searchSource] || searchSource} ${searchKind === 'common' ? 'all media' : SEARCH_LABELS[searchKind].toLowerCase()}`;
        const rows = Object.entries(fields).map(([key, [label, options]]) => {
            const saved = () => state.settings.searchDefaults || D.seed(state.settings.filters);
            const isInherited = () => !common && !Object.hasOwn(D.scope(saved(), target), key);
            const inherited = isInherited();
            // Segmented buttons and the hidden select share the same save handler.
            const attrs = { id: `search-default-${key}`, 'aria-label': label };
            const pick = options ? h('select', { ...attrs, class: 'sr-native' },
                ...(!common ? [h('option', { value: '__inherit', text: 'Use default', selected: inherited })] : []),
                ...options.map(([value, text]) => h('option', { value: JSON.stringify(value), text, selected: !inherited && effective[key] === value })))
                : h('input', { ...attrs, type: 'text', class: 'sr-words', placeholder: 'cartoon, 3d, render', maxlength: 2000, spellcheck: 'false' });
            if (options && !options.some(([value]) => value === effective[key])) pick.append(h('option', { value: JSON.stringify(effective[key]), text: String(effective[key]), selected: !inherited }));
            const note = h('small', { class: 'default-hint sr-desc', text: '' });
            const unsupported = cap && cap[key] === false;
            pick.disabled = !!unsupported;
            const useLink = h('button', { type: 'button', class: 'sr-use', text: `Use ${parentName} default`, onclick: () => commit(undefined) });
            const segButtons = (options || []).map(([value, text]) => Object.assign(h('button', { type: 'button', text: SHORT[text] || text, disabled: !!unsupported, onclick: () => { if (!unsupported) return commit(value); } }), { optionValue: value }));
            const row = h('div', { class: 'sr', 'data-setting': label },
                h('div', { class: 'grow' }, h('div', { class: 'sr-name' }, h('span', { text: label }), useLink), note), pick,
                options ? h('div', { class: 'seg', role: 'group', 'aria-label': `${label} choice` }, ...segButtons) : null);
            const paint = () => {
                const saved_ = saved(), inh = isInherited(), eff = D.resolve(saved_, target.kind, target.source)[key];
                pick.value = options ? (inh ? '__inherit' : JSON.stringify(eff)) : eff;
                for (const b of segButtons) {
                    b.classList.toggle('on', b.optionValue === eff);
                    b.setAttribute('aria-pressed', String(b.optionValue === eff));
                }
                row.classList.toggle('own', !common && !inh);
                row.classList.toggle('cant', !!unsupported);
                useLink.hidden = common || inh || !!unsupported;
                note.textContent = unsupported ? (cap.notes[key] || `${SITE_LABEL[searchSource] || searchSource} cannot filter this.`)
                    : common ? '' : inh ? (options ? `Same as ${parentName}: ${values(key, eff)}` : `Same as ${parentName}.`) : `Set for ${scopeName}.`;
                pick.title = unsupported ? note.textContent : '';
            };
            async function commit(value) {
                await save({ [key]: value });
                refreshSiteDots();
                paint();
            }
            pick.addEventListener('change', () => commit(options ? (pick.value === '__inherit' ? undefined : JSON.parse(pick.value)) : pick.value.trim()));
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
        paintSoundAdvanced();
        paintSites();
        // Each Library folder has its own index folder.
        if (state.indexFolderOf !== s.libraryDir) {
            state.indexFolder = '';
            state.indexFolderOf = s.libraryDir;
            api.state().then(r => { $('#indexPath').textContent = state.indexFolder = r.indexFolder; }).catch(() => {});
        }
        // Where files go
        const dirs = s.saveDirs || {};
        const folder = (label, path, ...buttons) => h('div', { class: 'folder' },
            h('span', {}, label, h('span', { class: 'folder-path mono', text: path })),
            h('div', { class: 'folder-controls' }, ...buttons));
        const indexRow = folder('Library index', state.indexFolder || '', h('button', { type: 'button', text: 'Open', 'aria-label': 'Open the Library index folder', onclick: () => api.openLibraryFolder('index').catch(e => toast(e.message, 'err')) }));
        indexRow.querySelector('.folder-path').id = 'indexPath';
        $('#saveDirs').replaceChildren(...Object.keys(SAVE_LABEL).map(g => folder(SAVE_LABEL[g], saveDirOf(g, s),
            dirs[g] ? h('button', { type: 'button', text: 'Default', onclick: () => chooseSaveDir(g, true) }) : null,
            h('button', { type: 'button', text: 'Change…', 'aria-label': `Choose ${SAVE_LABEL[g]} folder`, onclick: () => chooseSaveDir(g, false) }))),
            indexRow,
            folder('License records', state.licensesFolder || '', h('button', { type: 'button', text: 'Open', 'aria-label': 'Open the License records folder', onclick: () => api.openLibraryFolder('licenses').catch(e => toast(e.message, 'err')) })));
        paintFolders();
        countKnown();
        paintBins();
        status($('#fsState'), s.freesoundToken ? true : null, freesoundStateText(s));
        $('#fsLogin').textContent = s.freesoundToken ? 'Log out' : 'Log in to Freesound';
        paintTools();
        for (const el of form.elements) if (el.name && el.tagName !== 'BUTTON') fieldBaseline.set(el, fieldValue(el));
    }

    $('#devLogOpen').addEventListener('click', () => api.openLog().catch(e => toast(e.message, 'err')));
    if (api.resetToDefaults) {
        const open = $('#devResetOpen'), dialog = $('#devResetDlg'), resetForm = dialog.querySelector('form');
        const keys = $('#devResetKeepKeys'), library = $('#devResetKeepLibrary'), error = $('#devResetError');
        const websites = $('#devResetKeepWebsites');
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
            const options = { keepKeys: keys.checked, keepLibrary: library.checked, keepWebsites: websites.checked };
            go.disabled = cancel.disabled = keys.disabled = library.disabled = websites.disabled = true;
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
                go.disabled = cancel.disabled = keys.disabled = library.disabled = websites.disabled = false;
                go.focus();
            }
        });
    }
    $('#devReportOpen').addEventListener('click', () => api.openReport().catch(e => toast(e.message, 'err')));
    // ---------- Media Pool bins ----------
    const BIN_LABEL = { video: 'Videos', sfx: 'Sound effects', music: 'Music', image: 'Images & textures', gif: 'GIFs' };
    const BIN_DEFAULT = { video: 'Stock Library/Videos', sfx: 'Stock Library/Sounds', music: 'Stock Library/Music', image: 'Stock Library/Images', gif: 'Stock Library/GIFs' };

    // The bins being edited: this project's own (when "Use these bins for this project only" is on), else everyone's.
    function binConfig() {
        const s = state.settings;
        const own = state.resolve.projectId && (s.projectBins || {})[state.resolve.projectId];
        return own ? { own: true, bins: own.bins || {}, current: !!own.current } : { own: false, bins: s.poolBins || {}, current: !!s.poolBinsCurrent };
    }

    // Resolve's 16 clip colors, by the names its scripting API takes.
    const CLIP_COLORS = { Orange: '#eb6e01', Apricot: '#ffa833', Yellow: '#d4ad1f', Lime: '#9fc615', Olive: '#5e9921', Green: '#448f65', Teal: '#019899', Navy: '#155f8b',
        Blue: '#4376a1', Purple: '#9973a0', Violet: '#d0568d', Pink: '#e98cb5', Tan: '#b9af97', Beige: '#c4a07c', Brown: '#996601', Chocolate: '#8c5a3f' };
    const colorChip = name => h('i', { class: 'clip-color' + (CLIP_COLORS[name] ? '' : ' none'), style: CLIP_COLORS[name] ? `background:${CLIP_COLORS[name]}` : null, 'aria-hidden': 'true' });
    const colorMenu = $('#clipColorMenu');

    function paintColorButton(button) {
        const g = button.dataset.clipColor, name = (state.settings.clipColors || {})[g];
        const label = `Clip color for ${BIN_LABEL[g]}: ${CLIP_COLORS[name] ? name : 'No color'}`;
        button.setAttribute('aria-label', label);
        button.title = label;
        button.replaceChildren(colorChip(name));
    }
    const colorButton = g => {
        const button = h('button', { type: 'button', class: 'clip-color-btn', 'data-clip-color': g, 'aria-haspopup': 'menu', 'aria-expanded': 'false', popovertarget: 'clipColorMenu' });
        paintColorButton(button);
        return button;
    };
    async function pickClipColor(button, name) {
        colorMenu.hidePopover();
        try {
            state.settings = await saveSettings(() => ({ clipColors: { ...state.settings.clipColors, [button.dataset.clipColor]: name } }));
            flashSaved();
        } catch (e) { toast(e.message, 'err'); }
        paintColorButton(button);
    }
    let colorOpener = null;
    $('#poolBins').addEventListener('click', e => { colorOpener = e.target.closest('[data-clip-color]') || colorOpener; }, true);
    colorMenu.addEventListener('beforetoggle', e => {
        colorOpener?.setAttribute('aria-expanded', String(e.newState === 'open'));
        if (e.newState !== 'open' || !colorOpener) return;
        colorMenu.style.visibility = 'hidden'; // until it has its place
        const button = colorOpener, now = CLIP_COLORS[(state.settings.clipColors || {})[button.dataset.clipColor]] ? state.settings.clipColors[button.dataset.clipColor] : '';
        colorMenu.setAttribute('aria-label', `Clip color for ${BIN_LABEL[button.dataset.clipColor]}`);
        colorMenu.replaceChildren(...['', ...Object.keys(CLIP_COLORS)].map(name => h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(name === now),
            onclick: () => pickClipColor(button, name) }, colorChip(name), h('span', { text: name || 'No color' }))));
    });
    colorMenu.addEventListener('toggle', e => {
        if (e.newState !== 'open' || !colorOpener) return;
        const at = colorOpener.getBoundingClientRect(), height = colorMenu.offsetHeight;
        const below = at.bottom + 6 + height <= innerHeight - 8;
        colorMenu.style.left = `${Math.max(8, at.right - colorMenu.offsetWidth)}px`;
        colorMenu.style.top = `${Math.max(8, below ? at.bottom + 6 : at.top - height - 6)}px`;
        colorMenu.style.visibility = '';
        colorMenu.querySelector('[aria-checked=true]')?.focus();
    });
    $('#settings .content')?.addEventListener('scroll', () => { if (colorMenu.matches(':popover-open')) colorMenu.hidePopover(); }, true);
    // "No color" is a row of its own; the colors below it stand in two columns.
    colorMenu.addEventListener('keydown', e => {
        const items = [...colorMenu.children], i = items.indexOf(document.activeElement);
        const to = { ArrowLeft: i - 1, ArrowRight: i + 1, ArrowUp: i - 2, ArrowDown: i ? i + 2 : 1, Home: 0, End: items.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        items[Math.min(items.length - 1, Math.max(0, to))].focus();
    });

    function paintBins() {
        const cfg = binConfig();
        const pid = state.resolve.projectId;
        $('#binsProject').disabled = !pid;
        $('#binsProject').checked = cfg.own;
        $('#binsProjectText').textContent = pid ? `Other projects keep their own bins. Open project: ${state.resolve.project}` : 'Open the panel from Resolve with a project open to use this.';
        $('#binsCurrent').checked = cfg.current;
        $('#poolBins').replaceChildren(...Object.keys(BIN_LABEL).map(g => h('div', { class: 'row bin-row' },
            h('label', { for: `pool-bin-${g}`, text: BIN_LABEL[g] }),
            h('input', { id: `pool-bin-${g}`, type: 'text', 'data-bin': g, value: cfg.bins[g] || '', placeholder: BIN_DEFAULT[g], spellcheck: 'false', disabled: cfg.current, 'aria-label': `Media Pool bin for ${BIN_LABEL[g]}` }), colorButton(g))));
    }

    async function saveBins({ own = binConfig().own } = {}) {
        const bins = Object.fromEntries([...document.querySelectorAll('#poolBins [data-bin]')].map(i => [i.dataset.bin, i.value.trim().replace(/\\/g, '/')]));
        const current = $('#binsCurrent').checked;
        const pid = state.resolve.projectId, wasOwn = binConfig().own;
        const projectBins = { ...(state.settings.projectBins || {}) };
        let patch;
        if (own && pid) {
            projectBins[pid] = { bins, current };
            patch = { projectBins };
        } else {
            if (pid) delete projectBins[pid];
            // Switching "this project only" off drops the project's own bins; everyone's stay as they were.
            patch = wasOwn ? { projectBins } : { poolBins: bins, poolBinsCurrent: current, projectBins };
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

    const downloadTools = [
        { name: 'ffmpeg', key: 'ffmpeg', install: () => api.installFfmpeg() },
        { name: 'yt-dlp', key: 'ytdlp', install: () => api.installYtdlp() },
    ];

    let hasCookiesFile = false;

    // ffmpeg / yt-dlp found? In plain words, green or red.
    async function paintTools() {
        try {
            const t = await api.toolStatus();
            for (const { name, key } of downloadTools) {
                const btn = $('#' + key + 'Install');
                if (btn.disabled || (key === 'ytdlp' && $('#ytdlpUpdate').disabled)) continue;
                const { ok, message, needsDeno } = t[key];
                status($('#' + key + 'State'), ok && !needsDeno, ok ? (message || name + ' found') : name + ' not found');
                btn.hidden = ok && !needsDeno;
                btn.textContent = ok && needsDeno ? 'Install Deno' : `Install ${name}`;
                if (key === 'ytdlp') $('#ytdlpUpdate').hidden = !ok;
            }
            const firefox = form.elements.ytdlpCookies.querySelector('[value="firefox"]');
            if (firefox) Object.assign(firefox, { disabled: t.firefox === false, title: t.firefox === false ? 'Firefox not found' : '' });
            $('#cookiesRemove').hidden = !t.cookiesFile;
            hasCookiesFile = !!t.cookiesFile;
            status($('#cookiesState'), hasCookiesFile ? true : null, hasCookiesFile ? 'cookies.txt imported' : '');
            const ready = t.ffmpeg.ok && t.ytdlp.ok && !t.ytdlp.needsDeno;
            status($('#toolsReady'), ready ? true : null, ready ? 'Both ready' : '');
        } catch (e) {
            status($('#toolsReady'), false, e.message);
        }
    }

    for (const { name, key, install } of downloadTools) {
        const btn = $('#' + key + 'Install');
        btn.addEventListener('click', async () => {
            if (btn.disabled) return;
            btn.disabled = true;
            const statusEl = $('#' + key + 'State');
            status(statusEl, null, `Installing ${btn.textContent.replace('Install ', '') || name}…`);
            try {
                await install();
            } catch (e) {
                status(statusEl, false, e.message);
                return;
            } finally {
                btn.disabled = false;
            }
            await paintTools();
        });
    }

    // Import and Remove change a setting in the main process, so unsaved fields are saved first.
    async function changeCookies(btn, call) {
        if (btn.disabled) return;
        btn.disabled = true;
        try {
            if (!await applySettings()) return;
            state.settings = await call();
            fillSettings();
        } catch (e) { status($('#cookiesState'), false, e.message); }
        finally { btn.disabled = false; }
    }
    $('#cookiesImport').addEventListener('click', e => changeCookies(e.currentTarget, () => api.importCookies()));
    $('#cookiesRemove').addEventListener('click', e => changeCookies(e.currentTarget, () => api.removeCookies()));
    // "Imported file" with nothing imported asks for the file; the choice is saved by the import itself.
    form.elements.ytdlpCookies.addEventListener('change', ({ currentTarget: el }) => {
        if (el.value !== 'file' || hasCookiesFile) return;
        el.value = state.settings.ytdlpCookies || '';
        $('#cookiesImport').click();
    });

    $('#ytdlpUpdate').addEventListener('click', async ({ currentTarget: btn }) => {
        if (btn.disabled) return;
        btn.disabled = true;
        status($('#ytdlpState'), null, 'Updating yt-dlp…');
        try {
            const r = await api.updateYtdlp();
            status($('#ytdlpState'), r.ok, r.message);
        } catch (e) { status($('#ytdlpState'), false, e.message); }
        finally { btn.disabled = false; }
    });
    // Saved on their own: main rejects a wrong program, and that must not block every other save (or closing).
    const TOOL_PATHS = ['ffmpegPath', 'ytdlpPath'];
    for (const name of TOOL_PATHS) {
        const el = form.elements[name];
        el.addEventListener('change', async () => {
            const value = el.value.trim();
            if (value === (state.settings[name] || '')) return;
            try { state.settings = await saveSettings({ [name]: value }); flashSaved(); paintChanged(); } catch (e) { toast(e.message, 'err'); el.value = state.settings[name] || ''; }
            fieldBaseline.set(el, fieldValue(el));
            paintTools();
        });
    }
    // ---------- sites and keys ----------
    // Stable media categories include every site, including sites awaiting a key.
    const SITE_GROUPS = [
        ['Video and images', ['pixabay', 'nasa', 'youtube', 'unsplash', 'brave', 'flickr', 'coverr', 'europeana', 'loc', 'met', 'cleveland', 'smithsonian', 'wikimedia', 'shutterstock']],
        ['Sound and music', ['freesound', 'jamendo', 'archive', 'openverse', 'ccmixter', 'sfxmint', 'magnific']],
        ['Textures and GIFs', ['polyhaven', 'ambientcg', 'texel3d', 'matlib', 'giphy', 'klipy']],
    ];
    // Key sites by what they offer (Settings and the welcome step share this). Recommended sites
    // lead their group and carry a tag; each credential guide explains access and pricing.
    const KEY_PLAN = { brave: 'metered', shutterstock: 'paid', freesound: 'noncommercial', giphy: 'free beta', klipy: 'testing', flickr: 'paid', magnific: 'varies', jamendo: 'varies' };
    const KEY_RECOMMENDED = new Set(['youtube', 'pixabay', 'freesound', 'giphy', 'brave']);
    const recTag = name => KEY_RECOMMENDED.has(name) ? h('span', { class: 'pill recommended rec', text: 'Recommended' }) : null;
    const sourceBadges = src => [recTag(src.name), src.aiOnly ? h('span', { class: 'pill rec ai', text: 'AI only' }) : null, src.paid ? h('span', { class: 'pill rec paid', text: 'Paid' }) : null].filter(Boolean);
    // Where one media type saves; the welcome page shows the same paths.
    function saveDirOf(g, s) {
        const dirs = s.saveDirs || {};
        return dirs[g] || (['texture', 'illustration'].includes(g) && dirs.image ? joinPath(dirs.image, SAVE_LABEL[g]) : joinPath(s.libraryDir, SAVE_SUB[g]));
    }
    const freesoundStateText = s => s.freesoundToken ? 'Logged in: original files are on' : 'Not logged in (you get high-quality MP3s)';
    async function toggleFreesound(clientId) {
        if (clientId !== undefined) state.settings = await saveSettings(() => ({ freesoundClientId: clientId }));
        state.settings = state.settings.freesoundToken ? await api.freesoundLogout() : await api.freesoundLogin();
        return state.settings;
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
    // The sites a search can use, with their keys: results reload only when this changes.
    const availability = () => JSON.stringify(state.sources.filter(s => siteUsable(s.name)).map(s => [s.name, state.settings[s.keySetting] || '']));
    function refreshAvailability(reload) {
        if (!['all', 'folders', 'library', 'collections'].includes(state.site) && !siteUsable(state.site)) { state.site = 'all'; reload = true; }
        buildTabs(); syncControls(); paintSites(); paintKeyReminder(); paintChanged();
        if (reload) runSearch(true);
        document.dispatchEvent(new Event('sb-availability'));
    }
    function flushCredentials() {
        clearTimeout(credentialTimer);
        credentialWriting = credentialWriting.then(async () => {
            while ([...credentialFields.values()].some(entry => entry.dirty)) {
                const pending = [...credentialFields.values()].filter(entry => entry.dirty).map(entry => ({ entry, value: entry.input.value.trim(), revision: entry.revision }));
                const before = availability();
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
                for (const { entry, value, revision } of pending) {
                    if (entry.revision === revision) { entry.dirty = false; entry.error = ''; entry.draft = undefined; }
                    fieldBaseline.set(entry.input, value);
                    entry.invalidate();
                }
                if (pending.some(({ entry }) => !entry.map)) refreshAvailability(availability() !== before);
                flashSaved();
            }
            return true;
        }).catch(err => { toast(err.message, 'err'); return false; }); // shown, and the next save still runs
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
        c.out.textContent = credentialState(result, value, c.checking, entry.error) || (c.test && !value ? (c.src.needsKey !== false && siteOn(c.src.name) ? 'Needs a key' : 'No key') : '');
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
                        const key = credentialRows.get('settings:' + src.name);
                        if (key) { key.row.open = true; key.input.scrollIntoView({ block: 'center' }); key.input.focus(); }
                    } });
                    const needed = h('span', { class: 'key-needed' }, add);
                    const identity = h('div', { class: 'provider-identity' }, h('strong', { text: src.label }), needed, h('span', { class: 'provider-description', text: SITE_WHAT[src.name] || '' }));
                    const on = h('input', { type: 'checkbox', 'data-on': src.name, 'aria-label': `Enable ${src.label}` });
                    const all = h('input', { type: 'checkbox', 'data-all': src.name, 'aria-label': `Include ${src.label} in All` });
                    on.addEventListener('change', () => { c.onDirty = true; disableRevision.set(src.name, (disableRevision.get(src.name) || 0) + 1); all.disabled = !on.checked; });
                    all.addEventListener('change', () => { c.allDirty = true; });
                    const pv = h('input', { type: 'checkbox', 'data-pv': src.name, 'aria-label': `Previews for ${src.label}` });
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

    // Shared with the welcome page (welcome.js) so both tutorials always match.
    const keyGuide = src => Welcome.keyGuide(h, src, url => api.openExternal(url));

    // One key's controls, shared by Settings → Sites and the welcome page: same save, test, status and remembered result.
    function credentialRow(src, scope = 'settings') {
        const s = state.settings;
        let c = credentialRows.get(scope + ':' + src.name);
        if (!c) {
            const input = h('input', { name: src.keySetting, type: 'password', placeholder: 'Paste your key', autocomplete: 'off', spellcheck: 'false', 'aria-label': `${src.label} key` });
            const out = h('span', { class: 'connection', 'data-test-result': src.name, role: 'status', 'aria-live': 'polite' });
            const error = h('p', { class: 'error-line', role: 'status' });
            const test = h('button', { type: 'button', text: 'Test', onclick: () => checkKey(input) });
            const retry = h('button', { type: 'button', text: 'Retry save', hidden: true, onclick: () => flushCredentials() });
            c = { src, input, out, error, test, retry, checking: false, enableEligible: !(s[src.keySetting] || '').trim(), enableRevision: disableRevision.get(src.name) || 0 };
            c.entry = bindCredential((scope === 'settings' ? 'site' : scope) + ':' + src.name, input, src.keySetting, '', () => { c.checking = false; keyResults.delete(src.name); keyTested.delete(src.name); sourceConnection(c); });
            credentialRows.set(scope + ':' + src.name, c);
        }
        if (!c.entry.dirty && document.activeElement !== c.input) c.input.value = s[src.keySetting] || '';
        sourceConnection(c);
        // A saved key nobody has checked yet gets checked once, so a working key reads Connected without a click.
        const saved = (s[src.keySetting] || '').trim();
        if (src.needsKey !== false && saved && !c.entry.dirty && !c.checking && !c.out.textContent && c.autoChecked !== saved) {
            c.autoChecked = saved;
            queueMicrotask(() => checkKey(c.input));
        }
        return c;
    }

    function paintKeys() {
        const s = state.settings;
        // The board's sites first, in its order; other keyed sites follow in one list.
        const KEY_ORDER = ['pixabay', 'youtube', 'freesound', 'unsplash', 'brave'];
        const needing = state.sources.filter(x => x.needsKey), keyed = KEY_ORDER.map(n => needing.find(x => x.name === n)).filter(Boolean);
        const more = needing.filter(x => !KEY_ORDER.includes(x.name)).sort((a, b) => Number(KEY_RECOMMENDED.has(b.name)) - Number(KEY_RECOMMENDED.has(a.name)));
        const freesoundExtras = $('#freesoundExtras'), shutterstockExtras = $('#shutterstockExtras');
        shutterstockExtras.hidden = !needing.some(x => x.name === 'shutterstock');
        const row = src => {
            const c = credentialRow(src);
            c.row ||= h('details', { class: 'credential', 'data-site': src.name, 'data-setting': `${src.label} API key` },
                h('summary', {}, h('span', { class: 'credential-heading' }, h('span', { text: src.label }), h('span', { class: 'credential-use', text: SITE_WHAT[src.name] || Welcome.keyHowTo(src.name)?.purpose || '' }), ...sourceBadges(src)), h('span', { class: 'plan', text: KEY_PLAN[src.name] || 'free' }), c.out),
                h('div', { class: 'key-row' }, c.input, c.test, c.retry), c.error, keyGuide(src),
                src.name === 'freesound' ? freesoundExtras : src.name === 'shutterstock' ? shutterstockExtras : null);
            return c.row;
        };
        const rows = [...keyed.map(row), ...more.map(row)], host = $('#keyRows');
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
        sourceConnection(c); refreshAvailability(false); // a check changes no key; a site it switches on reloads itself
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
            h('span', { text: `${list} need${missing.length === 1 ? 's' : ''} an API key to show up here.` }),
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
    const FOLDER_TYPES = [['auto', 'Auto'], ['sound', 'Sound effects'], ['music', 'Music'], ['video', 'Video'], ['image', 'Images'], ['texture', 'Textures'], ['illustration', 'Illustrations'], ['gif', 'GIFs']];
    const FOLDER_TYPE_TIP = 'What this folder holds: everything in it is shown and imported as that type. Music folders show their albums; series with season folders are found in Auto and Video folders.';

    // typed: the folder's type can be picked (Your folders, not Already downloaded).
    function countText(f, type) {
        const { shown, skipped } = folderCounts[f];
        const label = FOLDER_TYPES.find(([v]) => v === type)?.[1] || type;
        return `${shown.toLocaleString()} files${skipped ? ` · ${skipped.toLocaleString()} skipped (not ${label})` : ''}`;
    }

    function folderRows(list, remove, typed = false, status = null) {
        const types = state.settings.folderTypes || {};
        return list.length ? list.map(f => h('div', { class: 'folder' },
            h('span', {}, f.split(/[\\/]/).filter(Boolean).pop() || f, h('span', { class: 'folder-path', text: f })),
            h('div', { class: 'folder-controls' },
            typed && folderCounts[f] ? h('span', { class: 'folder-count muted', title: 'Files found in this folder' }, countText(f, types[f] || 'auto')) : null,
            status?.(f),
            typed ? h('select', { class: 'folder-type', title: FOLDER_TYPE_TIP, 'aria-label': `What ${f} holds`, onchange: e => setFolderType(f, e.target.value) },
                ...FOLDER_TYPES.map(([v, label]) => h('option', { value: v, text: label, selected: (types[f] || 'auto') === v }))) : null,
            /^(?:[a-z]:[\\/]|[\\/]{2}|\/)/i.test(f) ? h('button', { type: 'button', title: 'Open folder', 'aria-label': `Open ${f}`, onclick: () => api.openLibraryFolder(f).catch(e => toast(e.message, 'err')) }, icon('folder')) : null,
            h('button', { type: 'button', title: 'Remove', 'aria-label': `Remove ${f}`, onclick: () => remove(f) }, icon('close')))))
            : [h('span', { class: 'muted small', text: 'No folders yet.' })];
    }

    function paintFolders() {
        api.folderCounts?.().then(c => { if (JSON.stringify(c) !== JSON.stringify(folderCounts)) { folderCounts = c; paintFolders(); } }).catch(() => {});
        $('#folderList').replaceChildren(...folderRows(state.settings.localFolders || [], removeFolder, true));
        paintLinked();
        $('#knownList').replaceChildren(...folderRows(state.settings.youtubeFolders || [], removeKnownFolder));
        const excluded = state.settings.scanExclude || [];
        $('#excludeList').replaceChildren(...excluded.map(f => h('span', { class: 'xchip' }, h('span', { text: f }),
            h('button', { type: 'button', title: 'Remove', 'aria-label': `Remove ${f}`, onclick: () => removeExclude(f) }, icon('close')))));
        $('#excludeSummary').textContent = `Excluded folders (${excluded.length})`;
        const counted = (state.settings.localFolders || []).filter(f => folderCounts[f]);
        $('#folderCount').textContent = counted.length ? `${counted.reduce((n, f) => n + folderCounts[f].shown, 0).toLocaleString()} files in ${counted.length} folder${counted.length === 1 ? '' : 's'}.` : '';
    }

    const underPath = (p, root) => { const a = p.toLowerCase(), b = root.toLowerCase().replace(/[\\/]+$/, ''); return a === b || a.startsWith(b + '\\') || a.startsWith(b + '/'); };

    // A link inside another link is part of it: one row, and removing that row removes both.
    function paintLinked() {
        const links = state.settings.linkedPaths || [];
        const top = links.filter(f => !links.some(o => o !== f && underPath(f, o)));
        $('#linkedBlock').hidden = !top.length;
        $('#linkedList').replaceChildren(...(top.length ? folderRows(top, removeLink, false, f => {
            if (folderCounts[f]?.missing) return h('span', { class: 'badge missing', text: 'Missing' });
            const counted = links.filter(l => underPath(l, f) && folderCounts[l]);
            if (!counted.length) return null;
            const n = counted.reduce((sum, l) => sum + folderCounts[l].shown, 0);
            return h('span', { class: 'folder-count muted', text: `${n.toLocaleString()} file${n === 1 ? '' : 's'}` });
        }) : []));
    }

    async function removeLink(f) {
        try {
            const links = state.settings.linkedPaths || [], types = { ...(state.settings.folderTypes || {}) };
            for (const l of links) if (underPath(l, f)) delete types[l];
            state.settings = await saveSettings({ linkedPaths: links.filter(l => !underPath(l, f)), folderTypes: types });
            paintFolders();
            runSearch(true);
        } catch (e) { toast(e.message, 'err'); }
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
        const review = (preview, offlineRoot) => h('button', { class: 'btn', type: 'button', onclick: () => {
            const keys = preview.map(e => e.key);
            const confirm = fix(offlineRoot ? 'Confirm forget' : 'Confirm removal', { action: 'remove', keys, preview, offlineRoot });
            const cancel = h('button', { type: 'button', onclick: () => body.replaceChildren(...rows) }, 'Cancel');
            body.replaceChildren(
                h('p', {}, (offlineRoot ? 'Forget offline entries from ' + offlineRoot : 'Remove missing entries from the Library') + '?'),
                h('p', {}, 'Only the listed Library entries will be removed. Files stay on disk.'),
                h('ul', { style: 'max-height:40vh;overflow:auto;overflow-wrap:anywhere' },
                    ...preview.map(e => h('li', {}, e.title + ' — ' + e.file))),
                h('div', { class: 'set-actions' }, cancel, confirm));
            cancel.focus();
        } }, offlineRoot ? 'Forget offline entries' : 'Remove from library');
        const n = (c, one, many) => `${c} ${c === 1 ? one : many}`;
        if (r.missing.length) {
            const keys = r.missing.map(m => m.key);
            group(`${n(r.missing.length, 'file is', 'files are')} missing: ${r.missing.slice(0, 3).map(m => m.title).join(', ')}${r.missing.length > 3 ? '…' : ''}`,
                [fix('Find them in a folder…', { action: 'relink', keys }), fix('Download again', { action: 'redownload', keys }), review(r.missing)]);
        }
        for (const o of r.offline) {
            group(`${o.root} seems to be offline: ${n(o.keys.length, 'file', 'files')}. Reconnect it, or point to where the files are now.`,
                [fix('Find them in a folder…', { action: 'relink', keys: o.keys }), review(o.entries, o.root)]);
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
                const doIt = h('button', { class: 'btn', type: 'button', disabled: !r.poolChecked || !gone.length, onclick: () => {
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
        const usage = r.poolChecked
            ? 'Only the current project’s Media Pool was checked. Other projects may use these files.'
            : 'Could not verify Media Pool use in the current project. Recycling is disabled. Connect to Resolve and scan again.';
        const count = rows.length ? `${rows.length} group${rows.length === 1 ? '' : 's'} found.` : 'No duplicates found.';
        body.replaceChildren(h('p', { class: 'muted small' }, count + ' ' + usage), ...rows);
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
            ctx.scheduleFrameRates(1000);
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
        if (name === 'search') paintSearchDefaults();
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
    const plain = el => { if (el.dataset.setting) return el.dataset.setting; const t = el.querySelector('label, .label')?.cloneNode(true); if (t) { t.querySelectorAll('.folder-path').forEach(x => x.remove()); return t.textContent.replace(/\s+/g, ' ').trim(); } const c = el.cloneNode(true); c.querySelectorAll('.help, input, select, textarea, option, script, button, .folder-path').forEach(x => x.remove()); return c.textContent.replace(/\s+/g, ' ').trim(); };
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
            if (tab.toLowerCase().includes(q)) setHits.push({ page: page.dataset.page, el: page.querySelector('section') || page, label: tab, where: 'Page' });
            for (const sec of page.querySelectorAll('section')) {
                const head = sec.querySelector(':scope > h2, :scope > h3, :scope > .head h3');
                const secName = head ? plain(head) : '';
                if (head && text(head).includes(q)) setHits.push({ page: page.dataset.page, el: head, label: secName, where: tab });
                const all = [...sec.querySelectorAll(OPTION_SEL)].filter(o => o.closest('section') === sec && !o.closest('.row[hidden]'));
                for (const o of all.filter(o => (!o.matches('details') || !o.querySelector('.row')) && !(o.matches('summary') && all.includes(o.parentElement)))) {
                    if (!text(o).includes(q)) continue;
                    const label = plain(o.matches('details') && !o.dataset.setting ? o.querySelector('summary') || o : o).slice(0, 70) || secName;
                    setHits.push({ page: page.dataset.page, el: o, label, where: secName ? `${tab} › ${secName}` : tab });
                }
            }
        }
        setHits = setHits.slice(0, 15);
        $('#setNone').hidden = setHits.length > 0;
        box.hidden = !setHits.length;
        setHits.forEach((hit, i) => {
            const b = h('button', { type: 'button', class: 'result', role: 'option', 'data-i': String(i) }, hit.label, h('small', {}, hit.where));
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
    const NEVER_CHANGED = new Set(['libraryDir', 'localFolders', 'scanExclude', 'saveDirs', 'shortcuts', 'devMode']);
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
        const someOff = (state.settings.noPreview || []).length > 0; // sites with previews off still use the key
        $('#hoverKey').disabled = on && !someOff;
        $('#hoverKeyHint').textContent = !on ? 'Press it over a card to preview that card.'
            : someOff ? 'Previews cards from sites whose previews are off.' : 'Not needed while Play on hover is on.';
        $('#hoverKey').closest('.row')?.classList.toggle('off', on && !someOff);
        const s = state.settings, hint = (id, text) => { $(id).textContent = text; };
        $('#silenceSettings').hidden = !s.skipSilence;
        hint('#uiScaleHint', (s.uiScale || 'auto') === 'auto' ? 'Auto matches your screen.' : 'Sets the size of text and buttons.');
        hint('#soundQualityHint', s.soundQuality === 'original' ? 'Needs a Freesound login (Sites and keys).' : '');
        const noAudio = s.youtubeMode !== 'audio', format = form.querySelector('.seg[data-seg=youtubeAudioFormat]');
        for (const b of format.querySelectorAll('button')) b.disabled = noAudio;
        format.closest('.row')?.classList.toggle('off', noAudio);
        hint('#audioFormatHint', noAudio ? 'Only used with Audio only.' : '');
        for (const [key, what] of [['normalizeMusic', 'each song'], ['normalizeSounds', 'each sound effect'], ['normalizeVideo', 'the sound of each video']]) {
            hint(`#${key}Hint`, { peak: 'Best for short hits.', loudness: 'Best for longer sounds.' }[s[key]] || `Resolve evens out ${what} you add to the timeline. Your file stays as is.`);
        }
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
        const before = state.settings;
        try { state.settings = await saveSettings(patch); } catch (e) { toast(e.message, 'err'); return; }
        await afterReset();
        applyEffects(before, patch);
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
    const PREVIEWED = ['textureTab', 'illustrationTab', 'gifTab', 'musicCoverTitles', 'gifAutoplay', 'showUngroupedBelow'];
    function repaintFor(name) {
        if (['textureTab', 'illustrationTab', 'gifTab'].includes(name)) { buildTabs(); syncControls(); }
        else if (name === 'musicCoverTitles') paintMusicTitles();
        else if (name === 'gifAutoplay') ctx.syncGifAutoplay?.();
        else if (name === 'showUngroupedBelow') ctx.paintLibrary?.();
    }
    function previewSetting(name, value) {
        if (!PREVIEWED.includes(name)) return;
        endPreview();
        if (JSON.stringify(state.settings[name]) === JSON.stringify(value)) return;
        const was = state.settings[name];
        state.settings = { ...state.settings, [name]: value };
        saved = { name, was, preview: state.settings };
        repaintFor(name);
    }
    function endPreview() {
        if (!saved) return;
        const { name, was, preview } = saved;
        saved = null;
        if (state.settings === preview) state.settings = { ...preview, [name]: was }; // else a save answered meanwhile: keep it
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
            if (el.tagName === 'BUTTON' || TOOL_PATHS.includes(el.name)) continue;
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
            applyEffects(before, patch);
            return true;
        }).catch(err => { toast(err.message, 'err'); return false; });
        return applying;
    }

    // What a saved change repaints or re-runs; shared by every save path, including the resets.
    function applyEffects(before, patch = {}) {
        paintHelp(); paintAppearance();
        const changed = k => JSON.stringify(before[k]) !== JSON.stringify(state.settings[k]);
        const keysChanged = state.sources.filter(x => x.keySetting).map(x => x.keySetting).some(changed);
        const sitesChanged = ['disabledSources', 'notInAll', 'localFolders', 'linkedPaths'].some(changed);
        if (sitesChanged || keysChanged) {
            buildTabs(); syncControls(); // a new key or a switched-on site brings its tab back, and notInAll moves sites across the divider
            paintSites();
            paintKeyReminder();
        }
        if (['tagsOnCards', 'showResultCount', 'groupAppearance'].some(changed)) runSearch(true);
        if (changed('showUngroupedPanel')) ctx.paintManualOrganization?.();
        if (changed('musicLayout')) paintMusicLayout();
        if (changed('gifAutoplay')) ctx.syncGifAutoplay?.();
        if (['levelPreviews', 'compressVolume', 'skipSilence'].some(changed)) ctx.paintSoundControls?.();
        if (changed('keyReminder')) { reminderHidden = false; paintKeyReminder(); }
        const searchChanged = ['videoQuality', 'imageQuality', 'textureQuality', 'soundQuality', 'libraryDir', 'youtubePlaylists', 'youtubeMaxMinutes', 'shortAudioSoundSeconds'].some(changed);
        if (keysChanged || sitesChanged || searchChanged) runSearch(true);
        else if (['normalizeSounds', 'saveDirs', 'soundAdvanced'].some(changed)) refreshAllFlags();
        if (changed('soundAdvanced') || patch.soundAdvanced) paintSoundAdvanced(); // shows the numbers as kept (in range)
        paintChoices();
        paintSegs(); paintDependents(); paintChanged();
        if (['textureTab', 'illustrationTab', 'gifTab'].some(changed)) { buildTabs(); syncControls(); runSearch(true); }
        if (changed('musicCoverTitles')) paintMusicTitles();
        if (changed('showUngroupedBelow')) ctx.paintLibrary?.();
        if (changed('autoLoadMore')) ctx.watchMore?.();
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
        if (e.target.dataset.credential || e.target.closest('.dir-btns, #poolBins, #binsCurrent, #binsProject')) return; // these save themselves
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
            await toggleFreesound();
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

    return { form, esc, SAVE_SUB, status, joinPath, sourceBadges, paintAppearance, paintHelp, paintKeyReminder, addFolder, plain, openSettings, flushCredentials,
        saveSettings, SAVE_LABEL, saveDirOf, credentialRow, checkKey, toggleFreesound, freesoundStateText, keyGuide };
};
