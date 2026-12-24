// What a dropped tree becomes: groups, franchises, dividers and one outcome sentence. Pure (no disk, no
// organization) and browser-safe, so the panel can load it as a plain script (window.StockDropPlan).
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockDropPlan = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const EXT_KIND = {
        video: /\.(mp4|mov|m4v|mkv|webm|avi|mxf)$/i,
        image: /\.(jpe?g|png|tiff?|webp|bmp|exr|psd)$/i,
        audio: /\.(wav|mp3|flac|aiff?|m4a|ogg|opus)$/i,
    };
    // Which organisation divisions a kind of file may be filed into (GIF folders hold video clips, like folders.js TYPE_KIND).
    const FITS = { video: ['video', 'gif'], image: ['image', 'texture', 'illustration'], audio: ['music', 'sfx'] };
    const COVER = /^(cover|folder|front|albumart|poster)\.(jpe?g|png|webp)$/i;
    const LOSSY = /\.(mp3|m4a|aac|ogg|opus)$/i;
    const EPISODE = /\b(e|ep|episode|session)\s?\d+|s\d+e\d+/i;
    const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'on', 'vol', 'part', 'no']);
    const OST = /^(ost|soundtracks?|music|bgm)$/;
    const OST_OR_VOL = /^(ost|soundtracks?|music|bgm|vol)$/;
    const DIVIDERS = {
        video: [['Openings & endings', /^(op|ed|openings?|endings?)$/]],
        music: [['Games', /^games?$/], ['Movies', /^(movies?|films?)$/]],
    };
    const EXTRAS = /^(op|ed|openings?|endings?|movies?|films?|ova|specials?|clips?|extras|bonus)$/; // such a folder is not a season of episodes
    const ROLE = { video: 'season', music: 'album', sfx: 'sounds' };
    const PART = { video: 'video', gif: 'video', music: 'music', sfx: 'sfx', image: 'image', texture: 'image', illustration: 'image' };
    const PART_NAME = { video: 'Video', music: 'Music', sfx: 'Sound', image: 'Image' };
    const KIND_WORD = { sfx: 'sound' };

    const kindOf = name => Object.keys(EXT_KIND).find(k => EXT_KIND[k].test(name)) || null;
    const norm = text => String(text || '').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
        .replace(/['’]s(?![\p{L}\p{N}])/gu, '').replace(/['’]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const tokens = text => norm(text).split(' ').filter(Boolean);
    const stem = name => name.replace(/\.[^.]+$/, '');
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

    // The division a file can end in under its link: a typed top decides, an auto top lets audio be either.
    function typedDivision(file) {
        const typed = file.topType === 'sound' ? 'sfx' : file.topType;
        return typed && typed !== 'auto' && FITS[file.kind].includes(typed) ? typed : null;
    }
    const fits = (file, division) => {
        const typed = typedDivision(file);
        return typed ? typed === division : file.kind === 'audio' ? FITS.audio.includes(division) : file.kind === division;
    };

    // One audio file's vote: 'music', 'sfx' or null (no evidence).
    function vote(file) {
        if (file.duration > 0) return file.duration >= 60 ? 'music' : 'sfx';
        return LOSSY.test(file.name) ? file.size > 3 * 1024 * 1024 ? 'music' : 'sfx' : null;
    }

    // Folder rows (one per folder and kind) and one 'loose' row per loose file, in tree order.
    function readDrop(tree, { tab = null } = {}) {
        const detect = tree.detect !== false;
        const rows = [], seen = new Set();
        const override = FITS.audio.includes(tab) ? tab : null;
        const take = node => { const id = String(node.path).toLowerCase(); if (seen.has(id)) return false; seen.add(id); return true; };
        const divisionFor = (file, auto) => typedDivision(file) || (file.kind === 'audio' ? override || auto : file.kind);
        const walk = (folder, trail, top) => {
            const files = folder.children.filter(n => !n.dir && take(n) && !COVER.test(n.name));
            const words = tokens(folder.name);
            for (const kind of ['video', 'audio', 'image']) {
                const own = files.filter(f => f.kind === kind);
                if (!own.length) continue;
                let audio = null;
                if (kind === 'audio') {
                    const votes = own.map(vote);
                    audio = votes.filter(v => v === 'sfx').length > votes.filter(v => v === 'music').length ? 'sfx' : 'music';
                }
                // A folder normally shares one link, so its files agree; a stray typed file makes its own row.
                for (const division of [...new Set(own.map(f => divisionFor(f, audio)))]) {
                    const members = own.filter(f => divisionFor(f, audio) === division);
                    const section = DIVIDERS[division]?.find(([, re]) => words.some(w => re.test(w)))?.[0] || null;
                    const first = members.find(f => !f.duplicate) || members[0];
                    const episodic = division === 'video' && !words.some(w => EXTRAS.test(w))
                        && (first.duration >= 600 || [folder.name, ...members.map(f => f.name)].some(n => EPISODE.test(n)));
                    const parent = trail[trail.length - 1];
                    const name = parent && words.length && words.every(w => OST.test(w)) ? `${parent} ${folder.name}` : folder.name;
                    rows.push({ id: `${folder.path}|${division}`, name, path: folder.path, trail, top, files: members.map(f => ({ ...f, division })),
                        role: detect && (ROLE[division] || division === 'image') ? ROLE[division] || 'images' : 'loose', division, section, episodic });
                }
            }
            for (const child of folder.children) if (child.dir) walk(child, [...trail, folder.name], top);
        };
        tree.forEach((node, index) => {
            if (node.dir) return walk(node, [], index);
            if (!take(node)) return;
            const guess = node.kind === 'audio' && !override && !typedDivision(node) && node.duration >= 20 && node.duration <= 90;
            const division = divisionFor(node, node.kind === 'audio' ? vote(node) || 'music' : null);
            rows.push({ id: node.path, name: stem(node.name), path: node.path, trail: [], top: index, files: [{ ...node, division }],
                role: 'loose', division, section: null, episodic: false, guessed: guess });
        });
        return rows;
    }

    // The franchise whose words the row carries; { tie: true } when two score alike.
    function match(row, franchises) {
        const have = new Set([...row.trail, row.name].flatMap(tokens));
        let best = null, bestScore = 0, tie = false;
        for (const f of franchises) {
            const words = tokens(f.label);
            const lead = words.find(w => !STOP.has(w) && !/^\d+$/.test(w));
            const found = words.filter(w => have.has(w)).length;
            if (!words.length || found !== words.length && !(lead && lead.length >= 3 && have.has(lead))) continue;
            if (found > bestScore) { best = f; bestScore = found; tie = false; }
            else if (found === bestScore && norm(f.label) !== norm(best.label)) tie = true;
        }
        return tie ? { tie: true } : { franchise: best };
    }

    // Drops the franchise's words from a name, unless only numbers and OST words would be left.
    function shortName(name, franchise) {
        const words = new Set(tokens(franchise));
        const kept = name.split(/\s+/).filter(part => { const t = tokens(part); return !t.length || !t.every(w => words.has(w)); });
        while (kept.length && !tokens(kept[0]).length) kept.shift();
        while (kept.length && !tokens(kept[kept.length - 1]).length) kept.pop();
        return kept.flatMap(tokens).some(w => !/^\d+$/.test(w) && !OST_OR_VOL.test(w)) ? kept.join(' ') : name;
    }

    // What a panel row may become, by the kind of its files; typed audio keeps its role.
    const ROLES = { video: ['season', 'loose', 'skip'], audio: ['album', 'sounds', 'loose', 'skip'], image: ['images', 'loose', 'skip'] };
    const DIVISION_OF = { season: 'video', album: 'music', sounds: 'sfx', images: 'image' };
    const rolesOf = row => ROLES[row.files[0].kind].filter(r => !DIVISION_OF[r] || row.files.every(f => fits(f, DIVISION_OF[r])));

    // target: { type: 'grid' | 'tab' | 'franchise' | 'section' | 'group' | 'newFranchise', ... }
    // overrides: the user's corrections by row id, { role, division, name, franchise, section, artist, off: [keys], titles: { key: name } }.
    function planDrop(tree, target = { type: 'grid' }, snapshot = {}, overrides = {}) {
        const { franchises = [], sets = [], sections = [] } = snapshot;
        const counts = tree.counts || {};
        const outcome = { target, groups: [], parts: { video: 0, music: 0, sfx: 0, image: 0 }, added: 0, movedIn: 0, kept: 0,
            duplicate: 0, already: counts.already || 0, misfit: [], outside: [], guessed: [], unsure: [], allDuplicates: [], noFranchise: false,
            intoTarget: 0, ungrouped: 0, looseParts: { video: 0, music: 0, sfx: 0, image: 0 }, reused: [] };
        const edit = { assets: [], umbrellas: [], sections: [], sets: [], titles: [] };
        const refuse = text => ({ rows: [], cards: [], leftOut: [], edit: { assets: [], umbrellas: [], sections: [], sets: [], titles: [] }, outcome: { ...outcome, refused: text } });
        const cards = [], leftOut = [];
        // New files the user left out get hidden; files the Library already lists stay where they were.
        const leave = files => { for (const f of files) if (!f.duplicate && !f.listed) leftOut.push(f.path); };
        const had = f => !f.listed ? null : sets.find(s => s.id === f.listed.groupId)?.label || '';
        const rows = readDrop(tree, { tab: target.type === 'tab' ? target.division : null });
        if (!rows.length && !counts.already) return refuse('No video, audio or image files in this drop. Nothing added.');
        const card = target.type === 'group' ? sets.find(s => s.id === target.id) : null;
        if (target.type === 'group') {
            if (!card) return refuse('That group has changed. Refresh and select it again.');
            if (card.personal) return refuse('Add to personal albums from Edit library.');
            outcome.targetName = card.label;
            outcome.targetKind = KIND_WORD[card.division] || card.division;
        }
        let refs = 0;
        const ref = () => `new:${++refs}`;
        const retype = file => {
            if (file.kind === 'audio' && !typedDivision(file) && file.listed?.division !== file.division) edit.assets.push({ key: file.key, division: file.division });
        };
        const counted = file => { outcome.parts[PART[file.division]]++; };
        // Files that can go into group `into` (or a new group when null); the rest are counted and left where they are.
        const movable = (files, into) => files.filter(f => {
            if (f.duplicate) { outcome.duplicate++; return false; }
            if (!f.listed) { outcome.added++; return true; }
            if (f.listed.personal) { outcome.kept++; outcome.already++; return false; }
            if (into !== undefined && (!into || f.listed.groupId !== into)) { outcome.movedIn++; return true; }
            outcome.already++;
            return false;
        });
        // A file that gets no group: only new ones change anything.
        const loose = file => {
            for (const f of movable([file], undefined)) { retype(f); counted(f); outcome.ungrouped++; outcome.looseParts[PART[f.division]]++; }
        };

        // The group card takes everything that fits, flattened; the target's type wins.
        let rest = rows;
        if (card) {
            const fitting = [];
            rest = [];
            for (const row of rows) {
                const inside = row.files.filter(f => fits(f, card.division));
                fitting.push(...inside.map(f => ({ ...f, division: card.division })));
                const outside = row.files.filter(f => !fits(f, card.division));
                if (outside.length) rest.push({ ...row, files: outside });
            }
            if (!fitting.length && rest.every(r => r.role === 'loose')) return refuse(`Nothing here fits ${card.label}.`);
            const skip = overrides['@card']?.role === 'skip';
            if (skip) leave(fitting);
            const moved = skip ? [] : movable(fitting, card.id);
            for (const f of moved) { retype(f); counted(f); }
            outcome.intoTarget = moved.length;
            if (fitting.length) cards.push({ id: '@card', name: card.label, role: skip ? 'skip' : 'into', roles: ['into', 'skip'], count: moved.length });
            if (moved.length) edit.sets.push({ ref: ref(), into: card.id, division: card.division, label: card.label, parent: card.parent || null, section: null, keys: moved.map(f => f.key) });
        }

        const toFranchise = ['franchise', 'section', 'newFranchise'].includes(target.type);
        const known = label => franchises.find(f => norm(f.label) === norm(label)) || { label, umbrellas: {}, dividers: {} };
        let fixed = null;
        if (target.type === 'franchise' || target.type === 'section') fixed = known(target.label);
        if (target.type === 'newFranchise') {
            const folders = tree.filter(n => n.dir);
            if (!rows.some(r => r.role !== 'loose')) outcome.noFranchise = true;
            else fixed = known(tree.length === 1 && folders.length === 1 ? folders[0].name : 'New franchise');
        }

        // Which franchise each season and album row belongs to.
        const story = r => r.role === 'season' || r.role === 'album';
        const owner = new Map();
        for (const row of rest.filter(story)) {
            if (toFranchise) { if (fixed) owner.set(row, { franchise: fixed }); continue; }
            const hit = match(row, franchises);
            if (hit.tie) outcome.unsure.push(row.name);
            else if (hit.franchise) owner.set(row, { franchise: hit.franchise });
        }
        if (!toFranchise) tree.forEach((node, index) => {
            const under = rest.filter(r => r.top === index && story(r) && r.files.some(f => !f.duplicate));
            if (!node.dir || under.some(r => owner.has(r) || outcome.unsure.includes(r.name))) return;
            if (under.filter(r => r.role === 'album' || r.episodic).length < 2) return;
            for (const row of under) owner.set(row, { franchise: known(node.name), proposed: true });
        });

        const umbrellas = new Map(), dividers = new Map();
        const umbrellaFor = (franchise, division) => {
            if (franchise.umbrellas?.[division]) return franchise.umbrellas[division];
            const id = `${norm(franchise.label)}|${division}`;
            if (!umbrellas.has(id)) {
                const made = { ref: ref(), division, label: franchise.label, franchise: norm(franchise.label), ...(franchise.color ? { color: franchise.color } : {}) };
                edit.umbrellas.push(made);
                umbrellas.set(id, made.ref);
            }
            return umbrellas.get(id);
        };
        const sectionFor = (parent, label) => {
            const have = sections.find(s => s.groupId === parent && norm(s.label) === norm(label));
            if (have) return have.id;
            const id = `${parent}|${norm(label)}`;
            if (!dividers.has(id)) { const made = { ref: ref(), owner: parent, label }; edit.sections.push(made); dividers.set(id, made.ref); }
            return dividers.get(id);
        };

        for (const row of rest) {
            const set = overrides[row.id] || {};
            if (row.role === 'loose') {
                // With detection off a folder row is loose too and holds many files.
                for (const own of row.files) {
                    const typed = own.kind !== 'audio' || typedDivision(own);
                    const file = !typed && FITS.audio.includes(set.division) ? { ...own, division: set.division } : own;
                    if (card) outcome.misfit.push(stem(own.name));
                    if (row.guessed && !file.duplicate) outcome.guessed.push({ id: row.id, title: row.name, division: file.division, kind: KIND_WORD[file.division] || file.division });
                    loose(file);
                }
                continue;
            }
            const roles = rolesOf(row), role = roles.includes(set.role) ? set.role : row.role;
            const division = DIVISION_OF[role] || row.division;
            const files = row.files.map(f => ({ ...f, division }));
            const off = new Set(set.off || []);
            const isStory = role === 'season' || role === 'album';
            const owned = !isStory ? null : 'franchise' in set ? set.franchise && { franchise: known(set.franchise) } : story(row) ? owner.get(row) : null;
            const franchise = owned?.franchise || null;
            const unmade = !!franchise && !franchises.some(f => norm(f.label) === norm(franchise.label));
            const name = set.name?.trim() || (franchise ? shortName(row.name, franchise.label) : row.name);
            const view = { id: row.id, folder: [...row.trail, row.path.split(/[\\/]/).pop()].join(' / '), path: row.path, base: row.files[0].kind, roles, role, division,
                name, franchise: franchise?.label || null, newFranchise: unmade, section: null, ref: null, count: 0, moved: 0,
                duplicateOnly: row.files.every(f => f.duplicate), artist: set.artist || '',
                tracks: files.map(f => ({ key: f.key || null, name: set.titles?.[f.key] || stem(f.name), duration: f.duration || null,
                    kept: !f.duplicate && !off.has(f.key) && role !== 'skip', from: had(f), duplicate: !!f.duplicate })) };
            cards.push(view);
            if (view.duplicateOnly) { outcome.duplicate += files.length; outcome.allDuplicates.push(row.name); continue; }
            if (role === 'skip') { leave(files); continue; }
            if (role === 'loose') { for (const f of files) loose(f); view.count = files.filter(f => !f.duplicate).length; continue; }
            leave(files.filter(f => off.has(f.key)));
            const taken = files.filter(f => !off.has(f.key));
            for (const f of taken) if (!f.duplicate && set.titles?.[f.key]?.trim()) edit.titles.push({ key: f.key, title: set.titles[f.key] });
            if (toFranchise && !franchise && !isStory) outcome.outside.push(row.name);
            const parent = franchise ? franchise.umbrellas?.[division] || null : null;
            // A row reuses an existing group of the same type, franchise and name (never a personal album).
            const reuse = (!franchise || parent) && sets.find(s => !s.personal && s.division === division && (s.parent || null) === parent && norm(s.label) === norm(name));
            const moved = movable(taken, reuse ? reuse.id : null);
            view.count = moved.length;
            view.moved = moved.filter(f => f.listed).length;
            if (reuse) { view.name = reuse.label; view.artist ||= reuse.artist || ''; view.ref = reuse.id; view.section = sections.find(s => s.id === reuse.section)?.label || null; }
            if (!moved.length) { if (reuse) outcome.reused.push({ name: reuse.label, division }); continue; }
            for (const f of moved) { retype(f); counted(f); }
            outcome.groups.push({ name: view.name, division, franchise: franchise?.label || null, newFranchise: !!owned?.proposed });
            const keys = moved.map(f => f.key);
            const artist = set.artist === undefined ? {} : { artist: set.artist };
            if (reuse) { edit.sets.push({ ref: ref(), into: reuse.id, division, label: reuse.label, parent, section: reuse.section || null, keys, ...artist }); continue; }
            let owning = null, section = null;
            if (franchise) {
                owning = umbrellaFor(franchise, division);
                const wanted = ('section' in set ? set.section : null) || (division === row.division ? row.section : null)
                    || (target.type === 'section' && target.division === division ? target.section : null);
                if (wanted) section = sectionFor(owning, wanted);
                view.section = wanted;
            }
            view.ref = ref();
            edit.sets.push({ ref: view.ref, division, label: name, parent: owning, section, keys, ...artist });
        }
        return { rows, cards, leftOut, edit, outcome };
    }

    // The one toast sentence.
    function outcomeText(o) {
        if (o.refused) return o.refused;
        const total = o.added + o.movedIn, skipped = o.duplicate + o.already;
        if (!total) {
            if (o.reused.length === 1 && o.reused[0].division === 'music') return `“${o.reused[0].name}” is already an album in the Library. Nothing changed.`;
            return skipped === 1 ? 'That file is already in the Library. Nothing added.' : `All ${skipped} files are already in the Library. Nothing added.`;
        }
        const parts = Object.keys(PART_NAME).filter(k => o.parts[k]).map(k => `${PART_NAME[k]} ${o.parts[k]}`).join(' · ');
        const k = o.groups.length, names = o.groups.map(g => g.name).join(', ');
        const out = [];
        const where = () => {
            const by = new Map();
            for (const g of o.groups) if (g.franchise) {
                const label = g.franchise + (g.newFranchise ? ' (new franchise)' : '');
                by.set(label, (by.get(label) || 0) + 1);
            }
            return [...by].map(([label, n]) => n === k ? ` in ${label}` : `, ${n} in ${label}`).join('');
        };
        if (o.target.type === 'group') {
            if (o.intoTarget) {
                out.push(`Added ${plural(o.intoTarget, 'file')} to ${o.targetName}.`);
                if (k) out.push(`The rest did not fit it and became ${plural(k, 'group')}: ${names}.`);
            } else if (k) out.push(`Nothing fit ${o.targetName}, so it became ${plural(k, 'group')}: ${names}.`);
            if (o.ungrouped) out.push(`${plural(o.ungrouped, 'file')} went to Ungrouped: they are not ${o.targetKind}.`);
        } else if (k === 1 && o.groups[0].division === 'music' && !o.ungrouped) {
            out.push(`Made the album “${o.groups[0].name}”${where()}: ${plural(total, 'track')}.`);
        } else if (k) out.push(`Added ${parts} as ${plural(k, 'group')}${where()}.`);
        else out.push(`Added ${plural(total, 'file')}: ${parts}.`);
        const toFranchise = ['franchise', 'section', 'newFranchise'].includes(o.target.type);
        if (o.movedIn) out.push(`${o.movedIn} you already had moved in.`);
        if (toFranchise && !o.noFranchise && o.ungrouped) out.push(`${plural(o.ungrouped, 'file')} went to Ungrouped (a franchise holds seasons and albums).`);
        if (toFranchise && o.outside.length) out.push(`Sound collections and image sets stay outside franchises: ${o.outside.join(', ')}.`);
        if (o.noFranchise) out.push('No folder to make a franchise from, so none was made.');
        if (skipped) out.push(`${skipped} already in the Library, skipped.`);
        if (o.guessed.length) out.push(`Guessed “${o.guessed[0].title}” as ${o.guessed[0].kind}${o.guessed.length > 1 ? ` + ${o.guessed.length - 1} more` : ''}.`);
        return out.join(' ');
    }

    return { EXT_KIND, FITS, COVER, STOP, PART, kindOf, norm, tokens, readDrop, planDrop, outcomeText };
});
