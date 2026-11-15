// The existing idle renderer drives tagging; setup owns its scope and checkpoints.
function createTaggingAdapter(tagger) {
    let settle = null, context = null, checking = false, queuedReason = null, dirty = false, blockedReason = null;
    async function update(reason) {
        if (!settle) return;
        blockedReason ||= reason;
        reason = blockedReason;
        if (checking) { dirty = true; queuedReason ||= reason; return; }
        checking = true;
        try {
            const p = await tagger.progress();
            const counts = { total: p.total, processed: p.done, exceptions: p.exceptions || 0 };
            context.progressTo(counts);
            if ((reason || !context.authorized() || context.signal.aborted || p.done === p.total) && !tagger.stepping && !tagger.saving && !tagger.setupRequest) {
                const resolve = settle; settle = null;
                resolve({ ...counts, state: reason ? 'blocked' : context.signal.aborted ? 'paused'
                    : !context.authorized() ? 'blocked' : counts.exceptions ? 'completed-with-exceptions' : 'completed',
                reason: reason || (context.signal.aborted ? 'paused' : 'authorization') });
            }
        } catch {
            if (settle) { const resolve = settle; settle = null; resolve({ state: 'blocked', reason: 'store', total: 0, processed: 0, exceptions: 0 }); }
        } finally {
            checking = false;
            if (dirty) { const next = queuedReason; dirty = false; queuedReason = null; update(next); }
        }
    }
    function run(ctx) {
        context = ctx; blockedReason = null;
        tagger.beginSetup(ctx, update);
        return new Promise(resolve => {
            settle = value => { tagger.endSetup(); resolve(value); };
            ctx.signal.addEventListener('abort', () => update(), { once: true });
            update();
        });
    }
    return { busy: () => !!tagger.advanced, cancelAdvanced: () => tagger.cancelAdvanced(), claim: id => tagger.claimSetup(id), release: id => tagger.releaseSetup(id), run,
        recover: async ctx => {
            if (ctx.checkpoint === 'tags:request' && !ctx.retry) {
                tagger.beginSetup(ctx, () => {});
                const p = await tagger.progress(); tagger.endSetup();
                if (p.done !== p.total) return { state: 'blocked', reason: 'request-unknown', total: p.total, processed: p.done, exceptions: p.exceptions || 0 };
            }
            return run(ctx);
        },
        info: selected => tagger.setupInfo(selected),
        prepare: async selected => {
            const plan = await tagger.plan(new Set(selected.inventory.map(i => i.key)), selected.divisions, selected.options?.tagging);
            return tagger.engine() === 'local' ? { ...plan, tokens: 0, usd: 0, price: '', line: 'Local inference; model downloads and online music catalogs may use bandwidth.' } : plan;
        },
        outcomes: () => ({ waiting: tagger.setupWaiting || 'idle' }) };
}

module.exports = { createTaggingAdapter };
