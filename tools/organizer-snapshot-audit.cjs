// Offline replay of a real organizer database. Live files are only read or statted.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { createOrganizeRun } = require('../plugin/core/organizerun');
const { migrateLegacy } = require('../plugin/core/organizationmigration');
const { shownOf } = require('../plugin/core/tags');

const repo = path.resolve(__dirname, '..');
const divisions = ['video', 'music', 'sfx', 'image', 'texture', 'gif'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function guardWrites(root) {
    const originals = new Map(), descriptors = new Set();
    const check = file => {
        if (typeof file === 'number') { assert.ok(descriptors.has(file), 'Write to an unowned descriptor'); return; }
        const relative = path.relative(root, path.resolve(String(file)));
        assert.ok(relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), 'Write outside isolated snapshot');
    };
    const wrap = (name, fn) => { const original = fs[name]; originals.set(name, original); fs[name] = (...args) => fn(original, args); };
    for (const name of ['writeFileSync', 'appendFileSync', 'unlinkSync', 'mkdirSync', 'rmSync', 'rmdirSync', 'truncateSync']) {
        wrap(name, (original, args) => { check(args[0]); return original(...args); });
    }
    wrap('renameSync', (original, args) => { check(args[0]); check(args[1]); return original(...args); });
    wrap('openSync', (original, args) => {
        const writing = typeof args[1] === 'number' ? !!(args[1] & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC)) : /[wa+]/.test(args[1]);
        if (writing) check(args[0]);
        const fd = original(...args); if (writing) descriptors.add(fd); return fd;
    });
    wrap('closeSync', (original, args) => { descriptors.delete(args[0]); return original(...args); });
    return () => { for (const [name, original] of originals) fs[name] = original; };
}

async function mediaFacts(assets) {
    const result = new Map(); let next = 0;
    await Promise.all(Array.from({ length: 16 }, async () => {
        while (next < assets.length) {
            const asset = assets[next++]; if (!asset.path) continue;
            try {
                const stat = await fs.promises.stat(asset.path);
                result.set(asset.path, { size: stat.size, mtimeMs: stat.mtimeMs, file: stat.isFile() });
            } catch (error) { result.set(asset.path, { error: error.code }); }
        }
    }));
    return result;
}

async function replay(raw, inventory, facts, scratch) {
    const initial = JSON.parse(raw), timings = {}, checks = [];
    const measure = async (label, fn) => {
        const start = performance.now(); const value = await fn();
        timings[label] = Math.round(performance.now() - start); return value;
    };
    function open(name) {
        const dir = path.join(scratch, name); fs.mkdirSync(dir);
        const file = path.join(dir, 'organization.json'); fs.writeFileSync(file, raw);
        const org = new LibraryOrganization({ file });
        org.doc = org.current(); org.inventory = new Map(inventory); org.inventoryComplete = true;
        org.tags = { shown: key => (inventory.get(key)?.tags || []).map(name => ({ name })) };
        return org;
    }
    const manual = open('manual');
    await measure('manualPagination', async () => {
        for (const division of divisions) {
            const expected = initial.state.assets.filter(a => (a.division || a.kind) === division && !initial.state.placements.find(p => p.assetKey === a.key)?.groupId.value).map(a => a.key).sort();
            const found = [];
            for (let offset = 0; ; offset += 200) {
                const page = manual.ungrouped({ division, offset, limit: 200, expectedRevision: manual.current().revision });
                found.push(...page.items.map(item => item.key)); if (!page.hasMore) break;
            }
            assert.deepEqual(found.sort(), expected, `Ungrouped pagination: ${division}`);
        }
        checks.push('All categorized ungrouped items paginate exactly once in their own division');
    });
    await measure('manualEditUndoReload', async () => {
        for (const division of divisions) {
            const keys = initial.state.assets.filter(a => (a.division || a.kind) === division).slice(0, 3).map(a => a.key);
            if (keys.length < 2) continue;
            const before = structuredClone(manual.current().state);
            const result = manual.edit({ action: 'create', keys, label: 'Isolated audit group', expectedRevision: manual.current().revision });
            const group = result.state.groups.find(g => !before.groups.some(old => old.id === g.id));
            assert.ok(group && group.division === division);
            assert.ok(result.state.placements.filter(p => keys.includes(p.assetKey)).every(p => p.groupId.value === group.id));
            const prior = new Map(before.placements.map(p => [p.assetKey, p]));
            for (const placement of result.state.placements) if (!keys.includes(placement.assetKey)) assert.deepEqual(placement, prior.get(placement.assetKey));
            const bytes = fs.readFileSync(manual.store.file);
            assert.throws(() => manual.edit({ action: 'rename', keys: [group.id], label: 'Stale', expectedRevision: result.revision - 1 }), /Stale/);
            assert.deepEqual(fs.readFileSync(manual.store.file), bytes);
            const restored = new LibraryOrganization({ file: manual.store.file });
            restored.undo(result.revision);
            assert.deepEqual(restored.current().state, before);
            manual.doc = manual.current();
        }
        checks.push('Manual create, unchanged unrelated placements, stale rejection, reload and exact Undo');
    });
    const missing = initial.state.assets.filter(a => !facts.get(a.path)?.file).length;
    const requests = { count: 0, peakBatch: 0, peakConcurrency: 0, active: 0 };
    const org = open('automatic'), values = { aiProvider: 'offline-snapshot', autoFileNew: false };
    const settings = { get: key => values[key], update: patch => Object.assign(values, patch) };
    let suggestGroups = false;
    const stat = file => {
            const fact = facts.get(file);
            if (!fact || fact.error) throw Object.assign(new Error('Unavailable snapshot file'), { code: fact?.error || 'ENOENT' });
            return { ...fact, isFile: () => fact.file };
    };
    const ai = { connection: () => ({}), AiClient: class {
            async ask(text, image, tokens, options) {
                assert.equal(image, null, 'No media uploads');
                if (text.startsWith('You are reviewing groups')) {
                    requests.count++;
                    return '{"relations":[]}';
                }
                assert.ok(text.startsWith('Suggest organization changes'), 'Unexpected provider operation');
                const listed = JSON.parse(text.slice(text.indexOf('{"files":')));
                assert.ok(listed.files.length <= 80);
                requests.count++; requests.peakBatch = Math.max(requests.peakBatch, listed.files.length);
                requests.active++; requests.peakConcurrency = Math.max(requests.peakConcurrency, requests.active);
                await new Promise(setImmediate); requests.active--;
                options?.onResponse?.({ finish: 'complete' });
                if (suggestGroups) {
                    for (const first of listed.files) {
                        const division = first.division || first.kind, label = path.basename(first.folder);
                        if (!divisions.includes(division) || !label || label.length > 120
                            || ['music', 'sfx'].includes(division) && first.kind !== 'audio') continue;
                        const members = listed.files.filter(f => f.folder === first.folder && f.kind === first.kind && f.groupId === null && !['manual', 'legacy'].includes(f.groupOrigin) && !f.excluded.length).slice(0, 2);
                        if (members.length < 2) continue;
                        return JSON.stringify({ proposals: [{ name: label, why: 'Offline fixture: same source folder', evidence: members.map(f => f.id),
                            create: [{ token: 'new0', kind: 'group', division, role: 'set', label }],
                            changes: members.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: null, after: 'new0' })) }] });
                    }
                }
                return '{"proposals":[]}';
            }
    } };
    const run = createOrganizeRun({ settings, organization: org, stat, ai });
    const before = structuredClone(org.current().state);
    const automatic = await measure('automaticFullLibrary', async () => { run.start(); return run.whenIdle(); });
    assert.deepEqual(org.current().state, before, 'Empty AI replies must preserve all current decisions');
    assert.equal(automatic.pending, missing, JSON.stringify(automatic));
    assert.equal(automatic.processed, initial.state.assets.length - missing);
    const calls = requests.count;
    await measure('automaticSettledRestart', async () => {
        run.enqueue(initial.state.assets.map(a => a.key)); await run.whenIdle();
        const restored = createOrganizeRun({ settings, organization: org, ai: {} });
        await restored.wake(); await restored.whenIdle();
        assert.equal(requests.count, calls, 'Settled discovery must not repeat provider work');
        assert.deepEqual(org.current().state, before);
    });
    checks.push('Full automatic batching, bounded prompts, uncertain outcomes, duplicate discovery and restart preserve decisions');
    suggestGroups = true;
    const committingOrg = open('automatic-commit');
    const committing = createOrganizeRun({ settings, organization: committingOrg, stat, ai });
    const committed = await measure('automaticWithValidSuggestions', async () => { committing.start(); return committing.whenIdle(); });
    assert.ok(committed.changed > 0, JSON.stringify(committed));
    assert.equal(committed.pending, missing, JSON.stringify(committed));
    assert.deepEqual(committingOrg.current().state.assets, initial.state.assets, 'Grouping must not alter asset identities or paths');
    const unchanged = new Map(initial.state.placements.map(p => [p.assetKey, p]));
    for (const p of committingOrg.current().state.placements) if (['manual', 'legacy'].includes(unchanged.get(p.assetKey).groupId.origin)) assert.deepEqual(p, unchanged.get(p.assetKey));
    await measure('automaticCommitUndo', async () => {
        committingOrg.undo(committingOrg.current().revision);
        assert.deepEqual(committingOrg.current().state, before);
    });
    checks.push('Valid offline folder suggestions commit at full scale, retain identities/protected choices and Undo exactly');
    return { timingsMs: timings, checks, requests: { ...requests, active: undefined }, automatic, committed, missing };
}

async function main() {
    const selfTest = process.argv.includes('--self-test');
    const scratch = fs.mkdtempSync(path.join(repo, '.test-tmp-organizer-snapshot-'));
    const restore = guardWrites(scratch);
    let report;
    try {
        assert.throws(() => fs.writeFileSync(path.join(repo, 'snapshot-write-guard-probe'), 'must never be written'), /outside isolated snapshot/);
        const sources = new Map();
        let raw, settings, tags = { items: {} };
        if (selfTest) {
            const assets = Array.from({ length: 24 }, (_, i) => ({ key: `fixture:${i}`, source: 'fixture', kind: i % 2 ? 'audio' : 'video', division: i % 2 ? 'music' : 'video', path: path.join(scratch, `${i}.fixture`) }));
            const migrated = migrateLegacy({ inventory: assets, groups: [], groupOverrides: {}, coverOverrides: {} });
            raw = JSON.stringify({ schemaVersion: 1, revision: 0, ...migrated, undo: null });
            settings = {};
            for (const asset of assets) fs.writeFileSync(asset.path, 'fixture');
        } else {
            const source = path.join(process.env.APPDATA, 'StockBrowser');
            const capture = file => { const bytes = fs.readFileSync(file); sources.set(file, hash(bytes)); return bytes; };
            settings = JSON.parse(capture(path.join(source, 'settings.json')));
            raw = capture(path.join(source, 'organization.json')).toString();
            for (const name of fs.readdirSync(source).filter(name => name.endsWith('.json') && !['settings.json', 'organization.json'].includes(name))) capture(path.join(source, name));
            for (const name of ['tags.json', 'library.json']) {
                // chunk 213: kept in the app's data folder (the library folder holds an older copy at most)
                const file = path.join(source, 'libraries', require('crypto').createHash('sha1').update(path.resolve(settings.libraryDir).toLowerCase()).digest('hex').slice(0, 12), name);
                if (fs.existsSync(file)) { const bytes = capture(file); if (name === 'tags.json') tags = JSON.parse(bytes); }
            }
        }
        const doc = JSON.parse(raw), facts = await mediaFacts(doc.state.assets);
        const inventory = new Map(doc.state.assets.map(asset => [asset.key, { ...asset, localFile: asset.path, title: path.basename(asset.path || asset.key) }]));
        // Reuse saved tags without invoking a service that could repair or rewrite live files.
        for (const [key, item] of Object.entries(tags.items || {})) if (inventory.has(key)) inventory.get(key).tags = shownOf(item).map(tag => tag.name);
        const counts = {};
        for (const asset of doc.state.assets) { const division = asset.division || (asset.kind === 'audio' ? 'uncategorizedAudio' : asset.kind); counts[division] = (counts[division] || 0) + 1; }
        report = { date: new Date().toISOString(), selfTest, items: doc.state.assets.length, divisions: counts, groups: doc.state.groups.length,
            dataWarnings: { uncategorizedAudio: doc.state.assets.filter(a => a.kind === 'audio' && !a.division).length,
                nonAudioInAudioDivision: doc.state.assets.filter(a => ['music', 'sfx'].includes(a.division) && a.kind !== 'audio').length,
                multipleRecordsForSamePath: doc.state.assets.length - facts.size },
            ...await replay(raw, inventory, facts, scratch) };
        const after = await mediaFacts(doc.state.assets);
        assert.deepEqual(after, facts, 'Live media size/mtime/availability changed during audit');
        const changed = [...sources].filter(([file, expected]) => hash(fs.readFileSync(file)) !== expected);
        assert.equal(changed.length, 0, 'Live database changed during audit; an external writer may be active');
        report.preservation = { guardedWrites: true, databaseFilesUnchanged: sources.size, mediaEntriesUnchanged: facts.size, mediaContentsRead: false };
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); restore(); }
    if (!selfTest) fs.writeFileSync(path.join(repo, 'reports', 'organizer-real-library-audit-2026-11-15.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
