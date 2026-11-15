// One shared view of the host-owned setup. Reopening and status events never authorize work.
(function (root) {
    function create({ $, h, api, settings, flushCredentials, changed, browse, open, library, review, undo }) {
        const jobs = [['organise', 'Organise media', 'Create groups across your media. Manual decisions stay protected.'],
            ['details', 'Find media details and artwork', 'Music albums and covers; TV shows, seasons, episodes and artwork.'],
            ['tags', 'Add searchable tags', 'Find media by subject, mood, material and use.']];
        const divisions = [['video', 'Video'], ['music', 'Music'], ['sfx', 'Sound'], ['image', 'Images'], ['texture', 'Textures'], ['gif', 'GIFs']];
        const complete = s => ['completed', 'completed-with-exceptions'].includes(s?.state);
        let status = { state: 'idle', stages: [] }, choices, info = null, consent = false, busy = false, sequence = 0, dismissed = '', undoRevision = null, scheduled = false;
        const locked = () => !!status.runId && !complete(status);
        const label = id => jobs.find(j => j[0] === id)?.[1] || id;
        const text = (id, value) => { if ($(id).textContent !== value) $(id).textContent = value; };
        const fail = message => { text('#welcomeFirstErr', message); $('#welcomeFirstErr').hidden = !message; };
        const pick = value => ({ jobs: [...value.jobs], divisions: [...value.divisions], future: value.future === true });
        const canStart = () => !busy && !locked() && !!info?.authorization && consent && choices?.jobs.length > 0 && choices?.divisions.length > 0 && !info.disclosures?.some(d => d.available === false);
        const phaseTitle = () => complete(status) ? 'Your library is ready' : ({ running: 'Preparing your library', paused: 'Setup paused', blocked: 'Setup needs attention' })[status.state] || 'Set up your library';
        function paint() {
            const active = locked(), done = complete(status);
            text('#welcomeOrganizationTitle', phaseTitle());
            $('#welcomeSetup').hidden = active && status.reason !== 'authorization' && status.reason !== 'provider';
            $('#welcomeMedia').hidden = active;
            $('#setupChoices').hidden = active;
            $('#welcomeRun').hidden = !active;
            $('#welcomePause').hidden = status.state !== 'running';
            $('#welcomePause').disabled = busy;
            $('#welcomeResume').hidden = !active || status.state === 'running';
            $('#welcomeResume').disabled = busy || status.reason === 'authorization' && !consent;
            text('#welcomeResume', status.reason === 'request-unknown' ? 'Retry · possible additional provider cost' : 'Resume setup');
            $('#welcomeBrowse').hidden = !status.runId;
            $('#setupOpenLibrary').hidden = !done;
            $('#welcomeUndo').hidden = !done;
            $('#welcomeExceptions').hidden = !status.stages?.some(s => s.exceptions || s.outcomes?.review);
            text('#welcomeFirstText', status.runId ? `${status.total ?? 'Unknown'} files in this saved run${status.queued ? ` · ${status.queued} queued for later` : ''}. Source files stay untouched.` : 'Choose folders and jobs. Source files stay untouched.');
            text('#welcomeRunLabel', label(status.job) || 'Waiting for the next job');
            text('#setupApplicability', choices?.jobs.includes('details') && !choices.divisions.some(d => ['music', 'video'].includes(d)) ? 'Details and artwork: no applicable media in this scope. The selected job will finish without lookups.' : '');
            const waiting = status.stages?.find(s => s.id === status.job)?.outcomes?.waiting;
            const reasons = { authorization: 'Connection or sharing changed. Review the disclosure and approve again.', budget: 'Monthly budget reached. Change the limit in Settings or resume next month.', provider: 'Connect your AI, then resume.', unavailable: 'A worker, model or catalog is unavailable. Restore the connection or model, then resume.', store: 'Saved setup could not be read. No work was restarted.', conflict: 'Library changed. Resume to refresh evidence.', 'invalid-response': 'The response could not be used. Check the connection, then resume.' };
            fail(status.retryNotice || reasons[status.reason] || (waiting && waiting !== 'idle' ? `Waiting: ${waiting}` : ''));
            $('#setupStages').replaceChildren(...(status.stages || []).map((s, i) => {
                const counts = s.total ? `${s.processed} / ${s.total} processed` : complete(s) ? 'No applicable files' : 'Preparing · count not yet known';
                const outcomes = Object.entries(s.outcomes || {}).filter(([, n]) => typeof n === 'number').map(([k, n]) => `${n} ${k}`).join(' · ');
                return h('li', { class: 'setup-stage' }, h('span', { class: 'setup-sequence', text: String(i + 1) }),
                    h('div', {}, h('strong', { text: label(s.id) }), h('p', { text: `${s.state} · ${counts}${s.exceptions ? ` · ${s.exceptions} exceptions` : ''}` }), outcomes ? h('p', { text: outcomes }) : null),
                    s.total ? h('progress', { value: s.processed, max: s.total, 'aria-label': label(s.id) }) : complete(s) ? null : h('progress', { 'aria-label': label(s.id) }));
            }));
            // Dock patches only scalar fields; no inventory reads or Library repaint.
            $('#setupDock').hidden = !status.runId || dismissed === status.runId;
            $('#setupDock').dataset ||= {};
            $('#setupDock').dataset.runId = status.runId || '';
            text('#setupDockTitle', phaseTitle());
            const stage = status.stages?.find(s => s.id === status.job);
            text('#setupDockDetail', done ? 'Saved results · review or correct them in Library.' : `${label(status.job) || 'Waiting'}${stage?.total ? ` · ${stage.processed} / ${stage.total}` : ' · count not yet known'}${waiting && waiting !== 'idle' ? ` · ${waiting}` : ''}`);
            $('#setupDockPause').hidden = !active;
            $('#setupDockPause').disabled = busy || status.state === 'blocked';
            text('#setupDockPause', status.state === 'paused' ? 'Resume' : 'Pause');
            $('#setupDockDismiss').hidden = !done;
            text('#setupDockOpen', done ? 'View summary' : 'View progress');
            $('#setupConsent').checked = consent;
            changed({ phase: info ? status.state : 'loading', status, canStart: canStart(), busy });
        }
        function receive(next) {
            if ((next.revision ?? 0) < (status.revision ?? 0)) return;
            const newRun = next.runId !== status.runId;
            status = next;
            if (complete(status) && undoRevision !== status.revision && api.groupEditChoices) {
                undoRevision = status.revision;
                const revision = status.revision;
                api.groupEditChoices().then(current => { if (status.revision === revision) $('#welcomeUndo').disabled = !current?.canUndo; }).catch(() => { $('#welcomeUndo').disabled = true; });
            }
            if (locked()) choices = pick(status);
            if (newRun) consent = false;
            if (!scheduled) { scheduled = true; queueMicrotask(() => { scheduled = false; paint(); }); }
        }
        async function loadInfo() {
            const seq = ++sequence; info = null; consent = false; paint();
            if (!choices.jobs.length || !choices.divisions.length) { fail('Select at least one job and media type.'); return; }
            try {
                const next = await api.librarySetupInfo(pick(choices));
                if (seq !== sequence) return;
                info = next;
                text('#welcomeConnection', `AI: ${next.provider || 'not connected'}${next.model ? ` · ${next.model}` : ''} · Tagging engine: ${next.engine || 'unknown'}`);
                text('#welcomeDisclosure', (next.disclosures || []).map(d => `${label(d.id)}: ${d.sent || 'Sharing information unavailable.'}${d.recipients?.length ? ` Recipients: ${d.recipients.join(', ')}.` : ''}`).join('\n'));
                text('#welcomeSpend', `Monthly AI limit: ${next.budgetK ? next.budgetK + ' thousand tokens' : 'no limit configured'}. ${next.usage?.month ? `Recorded usage (${next.usage.month}): ${(next.usage.input || 0) + (next.usage.output || 0)} tokens in ${next.usage.calls || 0} requests.` : 'No provider usage recorded.'} Total cost and file count are unknown until inventory and job planning. Requests already sent may be billed. Local models may download; catalogs use the network.`);
                paint();
            } catch (err) { if (seq === sequence) fail('Could not load setup: ' + err.message); }
        }
        async function enter() {
            await ready;
            const current = await api.librarySetupStatus(); receive(current);
            choices = pick(status.runId ? status : settings().librarySetupChoices || { jobs: jobs.map(j => j[0]), divisions: divisions.map(d => d[0]), future: true });
            function toggle(key, id, checked) { choices[key] = checked ? [...choices[key], id] : choices[key].filter(v => v !== id); choices.jobs = jobs.map(j => j[0]).filter(id => choices.jobs.includes(id)); return loadInfo(); }
            $('#welcomeMediaChoices').replaceChildren(...divisions.map(([id, title]) => h('label', { class: 'chip' }, h('input', { type: 'checkbox', checked: choices.divisions.includes(id), disabled: locked(), onchange: e => toggle('divisions', id, e.target.checked) }), title)));
            $('#setupJobs').replaceChildren(...jobs.map(([id, title, description], i) => h('label', { class: 'setup-job' },
                h('input', { type: 'checkbox', checked: choices.jobs.includes(id), disabled: locked(), onchange: e => toggle('jobs', id, e.target.checked) }),
                h('div', {}, h('strong', { text: `${i + 1}. ${title}` }), h('p', { text: description + (id === 'details' && !choices.divisions.some(d => ['music', 'video'].includes(d)) ? ' Not applicable to this scope.' : '') })))));
            $('#setupFuture').checked = choices.future; $('#setupFuture').disabled = locked();
            await loadInfo();
        }
        async function action(kind) {
            if (busy) return;
            if (kind === 'start' && !canStart()) return;
            busy = true; paint();
            let error = '';
            try {
                if (!await flushCredentials()) { error = 'Save your AI connection before continuing.'; return; }
                if (kind === 'pause') return receive(await api.librarySetupPause({ expectedRevision: status.revision }));
                if (!info && kind === 'resume') await loadInfo();
                if (kind === 'resume' && status.reason === 'authorization' && !consent) { error = 'Review sharing and approve before resuming.'; open(); return; }
                const next = await api.librarySetupInfo(pick(choices));
                if (next.authorization !== info?.authorization) { await loadInfo(); error = 'Connection or sharing changed. Review and approve again.'; return; }
                if (kind === 'start') receive(await api.librarySetupStart({ ...pick(choices), authorization: info.authorization, expectedRevision: status.revision }));
                else receive(await api.librarySetupResume({ expectedRevision: status.revision, ...(status.reason === 'request-unknown' ? { retry: true } : {}), ...(status.reason === 'authorization' && consent ? { authorization: info.authorization } : {}) }));
            } catch (err) { error = 'Could not update setup: ' + err.message; }
            finally { busy = false; paint(); if (error) fail(error); }
        }
        $('#setupConsent').addEventListener('change', () => { consent = $('#setupConsent').checked; paint(); });
        $('#setupFuture').addEventListener('change', () => { choices.future = $('#setupFuture').checked; return loadInfo(); });
        $('#welcomePause').addEventListener('click', () => action('pause'));
        $('#welcomeResume').addEventListener('click', () => action('resume'));
        $('#welcomeBrowse').addEventListener('click', browse);
        $('#setupOpenLibrary').addEventListener('click', library);
        $('#welcomeUndo').addEventListener('click', async () => { await undo?.(); await enter(); });
        $('#welcomeExceptions').addEventListener('click', review);
        $('#setupDockOpen').addEventListener('click', open);
        $('#setupDockPause').addEventListener('click', () => status.state === 'paused' ? action('resume') : action('pause'));
        $('#setupDockDismiss').addEventListener('click', () => { dismissed = status.runId; paint(); });
        api.onLibrarySetupStatus(receive);
        const ready = api.librarySetupStatus().then(receive).catch(err => fail('Could not recover setup: ' + err.message));
        return { ready, enter, canStart, refreshInfo: () => choices ? loadInfo() : Promise.resolve(), start: () => action('start'), getStatus: () => status };
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = create;
    else root.LibrarySetupUI = create;
})(typeof window !== 'undefined' ? window : globalThis);
