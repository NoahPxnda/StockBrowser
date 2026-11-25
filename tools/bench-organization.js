// Before/after numbers for chunks 234-236: organisation preview, manual edits and the jobs journal.
// Works on a COPY of a real organization.json (never the live file):
//   node tools/bench-organization.js <copy-dir> [preview|store|jobs] [proposals=100]
// <copy-dir> must hold organization.json; jobs also reads organization-jobs*.json from %APPDATA%\StockBrowser if present.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const core = path.join(__dirname, '..', 'plugin', 'core');
const { OrganizationStore } = require(path.join(core, 'organizationstore'));
const P = require(path.join(core, 'organizationproposals'));
const { clone } = require(path.join(core, 'organization'));
const { OrganizationJobs } = require(path.join(core, 'organizationjobs'));

const [dir, mode = 'all', n = '100'] = process.argv.slice(2);
if (!dir || !fs.existsSync(path.join(dir, 'organization.json'))) { console.error('usage: node tools/bench-organization.js <copy-dir> [preview|store|jobs] [proposals]'); process.exit(1); }
if (path.resolve(dir).toLowerCase() === path.join(process.env.APPDATA || '', 'StockBrowser').toLowerCase()) { console.error('Refusing the live data folder: copy it first.'); process.exit(1); }
const time = (label, fn) => { const s = process.hrtime.bigint(); const r = fn(); console.log(`${label}: ${Number(process.hrtime.bigint() - s) / 1e6 | 0} ms`); return r; };
const file = path.join(dir, 'organization.json');

if (mode === 'all' || mode === 'store') {
    const backup = fs.readFileSync(file);
    try {
        const store = new OrganizationStore(file);
        let doc = time('store load', () => store.load());
        console.log(`file ${fs.statSync(file).size} bytes, assets ${doc.state.assets.length}, groups ${doc.state.groups.length}`);
        for (let i = 0; i < 3; i++) {
            const next = clone(doc.state);
            next.groups[1].label = { ...next.groups[1].label, value: `bench ${i}`, origin: 'manual' };
            doc = time(`manual commit ${i + 1}`, () => store.commit(doc.revision, next, 'manual'));
        }
        time('undo', () => store.undo(doc.revision));
        console.log(`file after: ${fs.statSync(file).size} bytes`);
    } finally { fs.writeFileSync(file, backup); }
}

if (mode === 'all' || mode === 'preview') {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const inventory = new Map(doc.state.assets.map(a => [a.key, { ...a, path: a.path || a.key }]));
    const input = P.proposalInput(doc, inventory, 'all');
    const st = input.state, sets = st.groups.filter(g => g.role === 'set');
    const division = new Map(st.assets.map(a => [a.key, a.division]));
    const proposals = st.placements.filter(p => p.groupId.value && p.groupId.origin !== 'manual').slice(0, Number(n)).map((p, i) => {
        const to = sets.find(g => g.id !== p.groupId.value && (!division.get(p.assetKey) || g.division === division.get(p.assetKey))) || sets[0];
        return { id: `p${i}`, name: 'bench', create: [], changes: [{ kind: 'placement', id: p.assetKey, field: 'groupId', before: p.groupId.value, after: to.id }], evidence: [p.assetKey], affected: [p.assetKey], why: '', status: 'changed' };
    });
    const out = time(`preview (candidate) with ${proposals.length} proposals`, () => P.candidate(input, proposals, proposals.map(p => ({ id: p.id })), { includeProtected: true }));
    console.log(`units changed ${out.outcomes.changed}, digest ${crypto.createHash('sha256').update(JSON.stringify([out.state, out.units])).digest('hex').slice(0, 16)}`);
}

if (mode === 'all' || mode === 'jobs') {
    const src = ['organization-jobs.v1-blocked.bak', 'organization-jobs.json'].map(f => path.join(process.env.APPDATA || '', 'StockBrowser', f)).find(f => fs.existsSync(f));
    const base = src ? JSON.parse(fs.readFileSync(src, 'utf8')) : { version: 1, runId: 'bench', state: 'idle', phase: 'idle', reason: null, baseline: [], work: [], requests: [], candidate: null, undoRevision: null, undoKeys: [] };
    const jfile = path.join(dir, 'organization-jobs.json');
    fs.writeFileSync(jfile, JSON.stringify({ ...base, state: 'running', reason: null, requests: [] }));
    const jobs = new OrganizationJobs(jfile);
    const answer = 'x'.repeat(6000);
    let total = 0, saves = 0, written = 0, logSize = 0;
    const save = r => { const s = process.hrtime.bigint(); (jobs.saveRequest ? jobs.saveRequest(r) : jobs.save()); total += Number(process.hrtime.bigint() - s) / 1e6; saves++; written += jobs.saveRequest ? fs.statSync(jobs.logFile).size - logSize : fs.statSync(jfile).size; logSize = jobs.saveRequest ? fs.statSync(jobs.logFile).size : 0; };
    for (let i = 0; i < 300; i++) {
        const r = { id: crypto.createHash('sha256').update(`r${i}`).digest('hex'), state: 'sent', settled: false };
        jobs.doc.requests.push(r); save(r);
        Object.assign(r, { state: 'answered', answer, usage: { input: 1, output: 1 }, facts: { finish: 'complete' } }); save(r);
        r.settled = true; save(r);
    }
    console.log(`jobs: ${saves} saves for 300 requests, ${total | 0} ms total, ~${written / 1048576 | 0} MB of journal rewritten (bytes written per save, summed)`);
}
