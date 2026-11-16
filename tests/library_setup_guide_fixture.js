const create = require('../plugin/js/librarysetup');
function fixture(options = {}) {
    const nodes = new Map(), calls = []; let listener, organizationListener, fail = false, developer = !!options.dev;
    let status = options.status || { state: 'idle', revision: 0, stages: [] }, organization = options.organization || { state: 'idle', pending: 0 };
    const settings = { aiProvider: 'fixture-ai', aiModels: { 'fixture-ai': 'fixture-model' }, aiEngine: 'local', aiTagDetail: 'normal', aiTagMinFiles: '3', autoFileNew: false, ...options.settings };
    class Element {
        constructor(tag, attrs = {}, children = []) { this.tag = tag; this.attrs = attrs; Object.assign(this, attrs); this.children = children.flat().filter(x => x != null); this.listeners = {}; this.textContent = attrs.text || ''; }
        replaceChildren(...children) { this.children = children; }
        addEventListener(k, fn) { this.listeners[k] = fn; }
        setAttribute(k, v) { this.attrs[k] = String(v); }
        removeAttribute(k) { delete this.attrs[k]; }
        focus() { calls.push(['focus']); }
        emit(k, value) { if (value !== undefined) { if (this.type === 'checkbox') this.checked = value; else this.value = value; } return (this.listeners[k] || this['on' + k])?.({ target: this }); }
    }
    const $ = id => { if (!nodes.has(id)) nodes.set(id, new Element('div')); return nodes.get(id); };
    const all = root => [root, ...root.children.filter(c => c instanceof Element).flatMap(all)];
    const h = (tag, attrs, ...children) => new Element(tag, attrs, children);
    function info(opts = settings.librarySetupChoices || { jobs: ['organise', 'details', 'tags'], divisions: ['video', 'image', 'music', 'sfx', 'texture', 'gif'] }) {
        const jobs = opts.pools ? [...new Set(Object.values(opts.pools).flatMap(p => p.jobs))] : opts.jobs;
        return { ...opts, roots: [{ id: 'library', name: 'Downloads' }, { id: 'root-fixture', name: 'Fixture media' }], rootCounts: { video: { library: 2, 'root-fixture': 3 } },
            poolCounts: { video: 5, image: 4, music: 3, sfx: 2, texture: 1, gif: 1 }, provider: settings.aiProvider, engine: settings.aiEngine,
            model: settings.aiModels[settings.aiProvider], budgetK: 20, authorization: JSON.stringify([opts, settings.aiProvider, settings.aiModels, settings.aiEngine]),
            disclosures: jobs.map(id => ({ id, available: true, sent: id + ' sharing', recipients: ['fixture-catalog'] })) };
    }
    const api = {
        organizeStatus: async () => organization,
        organizeStart: async opts => { calls.push(['organize-start', opts]); return organization = { ...organization, state: 'running', retryNotice: undefined, reasons: [] }; },
        organizePause: async () => { calls.push(['organize-pause']); return organization = { ...organization, state: 'paused' }; },
        organizeCancel: async () => { calls.push(['organize-cancel']); return organization = { state: 'cancelled', pending: 0 }; },
        onOrganizationStatus: fn => { organizationListener = fn; },
        librarySetupStatus: async () => { calls.push(['status']); return status; },
        librarySetupInfo: async opts => { calls.push(['info', opts]); return info(opts); },
        librarySetupStart: async opts => { calls.push(['start', opts]); const { authorization, expectedRevision, ...selected } = opts; settings.librarySetupChoices = selected; return status = { runId: 'run-1', revision: 1, state: 'running', choices: selected, mode: opts.mode,
            jobs: ['organise', 'details', 'tags'], divisions: Object.keys(opts.pools), division: Object.keys(opts.pools)[0], percent: 0, totalWork: 20, processed: 0, stages: [] }; },
        librarySetupPause: async opts => { calls.push(['pause', opts]); return status = { ...status, revision: status.revision + 1, state: 'paused' }; },
        librarySetupResume: async opts => { calls.push(['resume', opts]); return status = { ...status, state: 'running' }; },
        librarySetupContinue: async opts => { calls.push(['continue', opts]); return status = { ...status, state: 'running', choices: opts.choices }; },
        librarySetupCancel: async opts => { calls.push(['cancel', opts]); return status = { ...status, state: 'cancelling' }; },
        librarySetupScope: async opts => { calls.push(['scope', opts]); return { keys: ['folders:fixture-1', 'folders:fixture-2'] }; },
        organizePreview: async opts => { calls.push(['preview', opts]); return { id: 'preview-1', proposals: [{ id: 'remove-scope', status: 'changed', evidence: ['2 files affected', '1 protected manual placement kept'] }] }; },
        organizeApply: async opts => { calls.push(['apply', opts]); return true; },
        librarySetupMaintenance: async opts => { calls.push(['maintenance', opts]); return { files: 2, removed: 1, merged: 0, confirmation: 'tag-preview' }; },
        onLibrarySetupStatus: fn => { calls.push(['subscribe']); listener = fn; }, ...options.api,
    };
    const controller = create({ $, h, api, settings: () => settings, flushCredentials: async () => !fail,
        changed: value => { if (options.changed) options.changed(value); }, dev: () => developer,
        save: async patch => { calls.push(['save', patch]); Object.assign(settings, patch); },
        browse: () => calls.push(['browse']), open: () => calls.push(['open']), library: value => calls.push(['library', value]),
        legacyOptions: () => ({ notes: 'My retained notes', rules: 'My retained rules' }),
        ...(options.noReview ? {} : { review: value => calls.push(['review', value]) }), ...(options.reviewer ? { reviewer: options.reviewer(h) } : {}) });
    const descendants = () => all($('#organizationGuideContent'));
    const find = id => descendants().find(n => n.attrs['data-control'] === id);
    const click = text => { const b = descendants().find(n => n.tag === 'button' && n.textContent === text); if (!b) throw Error('Missing button: ' + text); return b.disabled ? undefined : b.emit('click'); };
    return { $, h, api, calls, controller, settings, descendants, find, click, text: () => descendants().map(n => n.textContent).join(' '),
        fail: v => { fail = v; }, dev: v => { developer = v; },
        event: async s => { status = s; listener(s); await Promise.resolve(); },
        organizationEvent: async s => { organization = s; organizationListener(s); await Promise.resolve(); }, consent: () => find('consent').emit('change', true) };
}
module.exports = { fixture };
