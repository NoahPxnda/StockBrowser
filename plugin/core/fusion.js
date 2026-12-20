// WorkflowIntegration can return new wrappers on every read. Composition names
// repeat across clips, so pin the Timeline item as well as the active comp.
async function fusionTarget(resolve, tl) {
    const page = await resolve.GetCurrentPage();
    if (!page) throw new Error('Cannot verify the Resolve page for Fusion placement.');
    if (page !== 'fusion') return { key: null };
    const fusion = await resolve.Fusion?.();
    const comp = await fusion?.GetCurrentComp?.();
    const item = await tl?.GetCurrentVideoItem?.();
    const id = await item?.GetUniqueId?.();
    const name = (await comp?.GetAttrs?.())?.COMPS_Name;
    if (!id || !name) throw new Error('Cannot verify the active Fusion composition. Open it and try again.');
    return { key: JSON.stringify([id, name]), comp };
}

async function imageOutput(tool) {
    const output = await tool.FindMainOutput?.(1);
    if ((await output?.GetAttrs?.())?.OUTS_DataType !== 'Image') {
        throw new Error('Fusion needs a node with a main image output. Select one or clear the selection.');
    }
    return output;
}

async function checkFusionComp(comp) {
    const required = ['GetToolList', 'Lock', 'Unlock', 'StartUndo', 'EndUndo', 'SetActiveTool', 'AddTool'];
    if (required.some(method => typeof comp[method] !== 'function') || await comp.IsLocked?.()) {
        throw new Error('The active Fusion composition is busy or unavailable.');
    }
    return (await selection(comp)).name;
}

async function selection(comp) {
    const selected = await comp.GetToolList(true);
    if (!selected || typeof selected !== 'object') throw new Error('Cannot read the Fusion selection.');
    const tools = Object.values(selected);
    if (tools.length > 1) throw new Error('Select one Fusion image node or clear the selection.');
    const tool = tools[0];
    if (!tools.length) return { tool: null, name: null };
    const name = (await tool?.GetAttrs?.())?.TOOLS_Name;
    if (!name) throw new Error('Cannot identify the selected Fusion node.');
    const output = await imageOutput(tool);
    const inputs = await output.GetConnectedInputs();
    if (!inputs || typeof inputs !== 'object') throw new Error('Cannot read downstream Fusion connections.');
    const consumers = Object.values(inputs);
    if (consumers.some(input => !input?.ConnectTo || !input.GetConnectedOutput)) {
        throw new Error('Cannot reconnect the selected Fusion node.');
    }
    return { tool, name, output, consumers };
}

async function connect(input, output) {
    const refused = await input.ConnectTo(output) === false;
    const actual = await input.GetConnectedOutput();
    if (!refused && actual === output) return;
    if (!refused && actual) {
        const owner = async port => (await (await port.GetTool()).GetAttrs()).TOOLS_Name;
        const name = await owner(output);
        const id = (await output.GetAttrs()).OUTS_ID;
        if (name && id && name === await owner(actual) && id === (await actual.GetAttrs()).OUTS_ID) return;
    }
    throw new Error('Fusion refused a node connection.');
}

async function addFusionNode(comp, item, expectedName, check) {
    const mediaId = await item.GetMediaId?.();
    if (!mediaId) throw new Error('Cannot identify the Media Pool clip for Fusion.');
    const created = [], changed = [];
    async function add(type) {
        await check();
        if (await comp.SetActiveTool(null) === false) throw new Error('Cannot clear the Fusion selection.');
        // Disable automatic connection and merging, including between our own nodes.
        const tool = await comp.AddTool(type, false, -32768, -32768, false, false);
        if (!tool) throw new Error('Fusion refused to add ' + type + '.');
        created.push(tool);
        return tool;
    }

    await check();
    if (await comp.IsLocked?.() || await comp.Lock() === false) throw new Error('The Fusion composition is busy.');
    let before, started = false, keep = false;
    try {
        // The Pool lookup may have taken seconds. Snapshot consumers under the lock.
        before = await selection(comp);
        if (before.name !== expectedName) throw new Error('The Fusion selection changed. Try Add again.');
        if (await comp.StartUndo('Add stock clip') === false) throw new Error('Fusion could not start an undo group.');
        started = true;
        const media = await add('MediaIn');
        for (const [key, value] of [['MediaSource', 'MediaPool'], ['MediaID', mediaId]]) {
            await check();
            if (await media.SetInput(key, value) === false || await media.GetInput(key) !== value) {
                throw new Error('Fusion could not bind MediaIn to the Media Pool clip.');
            }
        }
        const name = (await media.GetAttrs()).TOOLS_Name;
        if (!name) throw new Error('Fusion did not return a MediaIn name.');
        if (before.tool) {
            const foreground = await imageOutput(media);
            const merge = await add('Merge');
            const output = await imageOutput(merge);
            for (const [index, id, source] of [[1, 'Background', before.output], [2, 'Foreground', foreground]]) {
                const input = await merge.FindMainInput(index);
                if ((await input?.GetAttrs())?.INPS_ID !== id) throw new Error('Cannot verify the Fusion Merge inputs.');
                await check();
                await connect(input, source);
            }
            for (const input of before.consumers) {
                await check();
                changed.push(input); // a rejected call can still have changed the connection
                await connect(input, output);
            }
        }
        await check();
        keep = true;
        return name;
    } catch (error) {
        // EndUndo(false) discards history. Restore only our own edits first.
        if (started) {
            for (const input of changed.reverse()) {
                try { await connect(input, before.output); } catch { keep = true; }
            }
            for (const tool of created.reverse()) {
                try { if (await tool.Delete() === false) keep = true; } catch { keep = true; }
            }
            try { await comp.SetActiveTool(before.tool); } catch { /* selection only */ }
            if (keep) throw new Error('Fusion could not restore every change. Check the composition and undo Add stock clip.');
        }
        throw error;
    } finally {
        try {
            if (started && await comp.EndUndo(keep) === false) throw new Error('Check the Fusion composition. Undo could not be closed.');
        } finally {
            if (await comp.Unlock() === false) throw new Error('Check the Fusion composition. It could not be unlocked.');
        }
    }
}

module.exports = { fusionTarget, checkFusionComp, addFusionNode };
