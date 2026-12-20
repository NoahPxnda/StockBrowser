(() => {
    'use strict';
    const key = 'websites-list-v1';
    const natural = new Intl.Collator(undefined, {numeric:true, sensitivity:'base'});
    const defaults = [
        ['Dareful','https://dareful.com/','Video','4K landscapes and aerial footage · credit required'],
        ['Poly Pizza','https://poly.pizza/','3D Models','Low-poly props and characters · check model credits'],
        ['TextureCan Models','https://www.texturecan.com/models/','3D Models','CC0 props and objects'],
        ['BigSoundBank','https://bigsoundbank.com/','Sound','CC0 field recordings, ambience and Foley'],
        ['Mixkit Sound Effects','https://mixkit.co/free-sound-effects/','Sound','UI sounds, transitions and ambience'],
        ['Mixkit Music','https://mixkit.co/free-stock-music/','Music','Background tracks for online videos and podcasts'],
        ['Overlayshelf','https://overlayshelf.com/video-overlays/','Overlays','Film grain, dust and light leaks · no credit required'],
        ['EditClips','https://editclips.online/tools/light-leaks','Overlays','Looping 1080p light leaks · no credit required'],
        ['Mixkit Overlays','https://mixkit.co/free-stock-video/overlay/','Overlays','Commercial use only on clips marked Free License'],
        ['Videezy','https://www.videezy.com/','Video','Standard clips · credit required, skip Pro'],
        ['MotionElements','https://www.motionelements.com/free/stock-footage','Video','Motion graphics and footage · free account, 5 per week'],
        ['CuteStockFootage','https://www.cutestockfootage.com/','Video','Footage and effects · credit required for free clips'],
        ['Gratisography','https://gratisography.com/','Image','Surreal photos and quirky visual jokes'],
        ['Kaboompics','https://kaboompics.com/','Image','Coordinated lifestyle shoots and interiors'],
        ['TextureCan','https://www.texturecan.com/','Texture','Surface maps for realistic materials'],
        ['ShareTextures','https://www.sharetextures.com/textures','Texture','Architectural materials and natural surfaces'],
        ['cgbookcase','https://www.cgbookcase.com/textures/','Texture','Tileable textures for 3D scenes'],
        ['ManyPixels','https://www.manypixels.co/gallery','Illustrations','Recolorable scenes for explainers'],
        ['Incompetech','https://incompetech.com/music/royalty-free/music.html','Music','Kevin MacLeod tracks · credit required'],
        ['StockSnap','stocksnap.io','Image','Stock photography and backgrounds'],
        ['Texturelabs','texturelabs.org','Texture','Paper grain, scratches and distressed surfaces'],
        ['Pixabay Music','pixabay.com/music/','Music','Background tracks for voiceovers'],
        ['Pixabay Sound Effects','pixabay.com/sound-effects/','Sound','Transitions, impacts and ambience'],
        ['Mixkit','mixkit.co/free-stock-video/','Video','B-roll and effects · choose Free License for commercial use'],
        ['unDraw','undraw.co/illustrations','Illustrations','Recolorable illustrations for explainers'],
        ['ZapSplat','www.zapsplat.com/','Sound','Foley and UI sounds · free account and credit required'],
    ];
    function parseSite(value) {
        const raw = value.trim();
        if (/^[\\/]|\\|^(?!https:\/\/)[a-z][\w+.-]*:/i.test(raw)) throw Error('Enter an HTTPS website.');
        const url = new URL(/^https:\/\//i.test(raw) ? raw : 'https://' + raw);
        if (!/^[^.]+(?:\.[^.]+)+$/.test(url.hostname) || url.username || url.password) throw Error('Invalid website.');
        return url;
    }

    function openSite(api, value) {
        return api.openExternal(parseSite(value).href);
    }

    function seed() {
        const names = ['Video','Image','Texture','Illustrations','Sound','Music','3D Models','Overlays'];
        return {
            version: 1, categories: names.map(name => ({id:name, name})),
            sites: defaults.map(([name,url,category,note], i) => ({id:String(i), name, url:parseSite(url).href, category, note}))
        };
    }

    function validate(data) {
        const valid = value => typeof value === 'string' && value.trim();
        const unique = rows => Array.isArray(rows) && new Set(rows.map(r => r.id)).size === rows.length &&
            rows.every(r => valid(r.id) && valid(r.name));
        if (data.version !== 1 || !unique(data.categories) || !data.categories.length || !unique(data.sites) ||
            data.sites.some(s => !data.categories.some(c => c.id === s.category) ||
                typeof s.note !== 'string' || parseSite(s.url).href !== s.url)) throw Error('Invalid websites list.');
    }

    function loadList(storage) {
        const raw = storage.getItem(key);
        let data = raw === null ? seed() : JSON.parse(raw);
        validate(data);
        let removed;
        function saveList(next) {
            validate(next);
            storage.setItem(key, JSON.stringify(next));
            data = next;
        }
        const without = id => data.categories.filter(c => c.id !== id);
        return {
            get data() { return data; },
            rows(id) {
                return data.sites.filter(s => s.category === id).sort((a,b) =>
                    natural.compare(a.name,b.name) || natural.compare(a.url,b.url));
            },
            put(site) {
                const record = {...site, id:site.id || crypto.randomUUID(), url:parseSite(site.url).href};
                saveList({...data, sites:[...data.sites.filter(s => s.id !== record.id), record]});
            },
            category(name, after, id = crypto.randomUUID()) {
                const categories = without(id);
                const index = data.categories.findIndex(c => c.id === id);
                categories.splice(index < 0 ? categories.findIndex(c => c.id === after)+1 : index, 0, {name,id});
                saveList({...data,categories});
                return id;
            },
            reorder(id, target, after) {
                if (id === target) return;
                const categories = without(id);
                categories.splice(categories.findIndex(c => c.id === target)+Number(after), 0, data.categories.find(c => c.id === id));
                saveList({...data,categories});
            },
            removeSite(id) {
                const site = data.sites.find(s => s.id === id);
                saveList({...data,sites:data.sites.filter(s => s.id !== id)});
                removed = {sites:[site]};
            },
            removeCategory(id) {
                const index = data.categories.findIndex(c => c.id === id);
                const restore = {index, category:data.categories[index], sites:this.rows(id)};
                saveList({...data,categories:without(id),sites:data.sites.filter(s => s.category !== id)});
                removed = restore;
            },
            undo() {
                const categories = data.categories.slice();
                if (removed.category) categories.splice(removed.index,0,removed.category);
                saveList({...data,categories,sites:data.sites.concat(removed.sites)});
                const id = removed.category?.id || removed.sites[0].category;
                removed = null;
                return id;
            }
        };
    }

    async function lookupTitle(url, signal, request = fetch) {
        try {
            const response = await request(url, {signal, credentials:'omit', referrerPolicy:'no-referrer', redirect:'error'});
            if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return;
            const reader = response.body.getReader(), decoder = new TextDecoder();
            let html = '';
            try {
                while (!signal.aborted && html.length < 65536 && !/<\/title>/i.test(html)) {
                    const {value,done} = await reader.read();
                    if (done) break;
                    html += decoder.decode(value.subarray(0,65536-html.length), {stream:true});
                }
            } finally { await reader.cancel(); }
            const title = html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1].split(/\s+[|–—-]\s+/)[0].trim();
            if (!signal.aborted && title && title.length <= 60) return title;
        } catch { /* Offline, timeout or renderer policy. Keep the hostname suggestion. */ }
    }

    if (typeof document === 'undefined') {
        module.exports = {loadList, parseSite, lookupTitle, openSite};
        return;
    }

    const el = id => document.getElementById('web-' + id);
    const dialog = el('sites'), filters = el('filters'), rows = el('rows'), search = el('search');
    const editor = el('editor'), address = el('address'), label = el('labelText'), category = el('category');
    const catDialog = el('newCategory'), catName = el('categoryName');
    const note = el('note'), reminder = note.textContent;
    const prev = el('prevTabs'), next = el('nextTabs'), media = el('media');
    let api, list, group, drag, frame, target, request, timer, editing, manual;

    window.openWebsitesList = bridge => {
        api = bridge;
        try { list = loadList(localStorage); }
        catch { throw Error('Cannot read the websites list. Saved data was left untouched.'); }
        group = list.data.categories[0].id;
        search.value = '';
        note.textContent = reminder;
        el('undo').hidden = true;
        dialog.showModal();
        renderList();
    };

    for (const panel of [dialog, editor, catDialog]) {
        for (const button of panel.querySelectorAll('[data-close]')) button.onclick = () => panel.close();
        for (const type of ['keydown','keyup','contextmenu','dragstart','dragover','drop'])
            panel.addEventListener(type, e => e.stopPropagation());
    }


    function change(save, deleted) {
        try { group = save() || group; }
        catch {
            const panel = [editor,catDialog].find(p => p.open);
            if (panel) {
                const input = panel.querySelector('input');
                input.setCustomValidity('Could not save. Check available storage.');
                input.reportValidity();
                input.setCustomValidity('');
            } else note.textContent = 'Could not save. No changes made.';
            return;
        }
        if (deleted) {
            note.textContent = deleted + ' deleted';
            el('undo').hidden = false;
        }
        search.value = '';
        editor.close();
        catDialog.close();
        renderList();
    }
    el('undo').onclick = () => change(() => {
        const id = list.undo();
        el('undo').hidden = true;
        note.textContent = reminder;
        return id;
    });

    function syncEdges() {
        prev.disabled = filters.scrollLeft < 1;
        next.disabled = filters.scrollLeft + filters.clientWidth >= filters.scrollWidth - 1;
    }
    function page(direction) {
        const start = filters.scrollLeft, began = performance.now();
        const goal = (frame ? target : start) + direction * Math.max(60,filters.clientWidth - 90);
        target = Math.max(0, Math.min(filters.scrollWidth - filters.clientWidth, goal));
        cancelAnimationFrame(frame);
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
        function tick(now) {
            const t = reduced ? 1 : Math.max(0,Math.min(1,(now-began)/160));
            filters.scrollLeft = start + (target-start)*(1-(1-t)**3);
            syncEdges();
            frame = t < 1 ? requestAnimationFrame(tick) : 0;
        }
        tick(began);
    }
    prev.onclick = () => page(-1);
    next.onclick = () => page(1);
    media.onpointermove = e => {
        const box = media.getBoundingClientRect();
        media.classList.toggle('nearLeft', e.clientX-box.left < 64);
        media.classList.toggle('nearRight', box.right-e.clientX < 64);
    };
    media.onpointerleave = () => media.classList.remove('nearLeft','nearRight');
    filters.onscroll = syncEdges;
    new ResizeObserver(syncEdges).observe(filters);

    function menuAt(e, menu, actions) {
        e.preventDefault();
        for (const [id,action] of Object.entries(actions)) el(id).onclick = () => {
            menu.hidePopover();
            action();
        };
        menu.showPopover();
        menu.style.left = Math.max(0,Math.min(e.clientX,innerWidth-menu.offsetWidth))+'px';
        menu.style.top = Math.max(0,Math.min(e.clientY,innerHeight-menu.offsetHeight))+'px';
    }

    function formTitle(panel, title, edit) {
        panel.setAttribute('aria-label',title);
        panel.querySelector('h2').textContent = title;
        panel.querySelector('.primary').textContent = edit ? 'Save changes' : title;
    }
    function askCategory(cat, rename) {
        formTitle(catDialog, rename ? 'Rename category' : 'Add category', rename);
        catName.value = rename ? cat.name : '';
        catName.setCustomValidity('');
        catName.oninput = () => catName.setCustomValidity('');
        el('categoryForm').onsubmit = e => {
            e.preventDefault();
            const name = catName.value.trim(), id = rename ? cat.id : undefined;
            if (!name || list.data.categories.some(c => c.id !== id && c.name.toLowerCase() === name.toLowerCase())) {
                catName.setCustomValidity(name ? 'That category already exists.' : 'Enter a category name.');
                catName.reportValidity();
                return;
            }
            change(() => list.category(name, cat.id, id));
        };
        catDialog.showModal();
    }
    function clearTargets() {
        for (const tab of filters.children) tab.classList.remove('target','before','after');
    }
    function draggable(node, payload) {
        node.draggable = true;
        node.ondragstart = e => {
            drag = payload;
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain',payload.name);
            node.classList.add('dragging');
        };
        node.ondragend = () => {
            drag = null;
            node.classList.remove('dragging');
            clearTargets();
        };
    }
    function move(site, id) {
        change(() => {
            list.put({...site,category:id});
            return id;
        });
    }
    function makeTab(cat, index) {
        const b = document.createElement('button'), id = cat.id;
        b.textContent = cat.name;
        b.classList.toggle('active',id === group);
        b.setAttribute('aria-pressed',String(id === group));
        b.classList.toggle('empty', !list.data.sites.some(s => s.category === id));
        b.onclick = () => {
            group = id;
            renderList();
            filters.children[index].focus();
        };
        b.oncontextmenu = e => {
            el('deleteTab').disabled = list.data.categories.length === 1;
            menuAt(e,el('tabMenu'),{
                addHere: () => edit(null,id),
                addCategory: () => askCategory(cat,false),
                renameTab: () => askCategory(cat,true),
                deleteTab: () => {
                    const count = list.rows(id).length;
                    if (count && !confirm('Delete '+cat.name+' and its '+count+' website(s) from this list?')) return;
                    change(() => {
                        list.removeCategory(id);
                        if (id === group) return (list.data.categories[index] || list.data.categories.at(-1)).id;
                    }, cat.name);
                }
            });
        };
        draggable(b,cat);
        const after = e => e.clientX > b.getBoundingClientRect().left + b.offsetWidth/2;
        b.ondragover = e => {
            if (!drag) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            clearTargets();
            b.classList.add(drag.url ? 'target' : after(e) ? 'after' : 'before');
        };
        b.ondragleave = clearTargets;
        b.ondrop = e => {
            if (!drag) return;
            e.preventDefault();
            const item = drag;
            drag = null;
            clearTargets();
            if (item.url) move(item,id);
            else change(() => list.reorder(item.id,id,after(e)));
        };
        return b;
    }

    function makeRow(site) {
        const row = document.createElement('article');
        row.innerHTML = '<a role="link" tabindex="0"><span><strong></strong><small></small></span><i>↗</i></a>';
        const link = row.firstChild;
        link.title = [site.note,site.url].filter(Boolean).join(' — ');
        row.querySelector('strong').textContent = site.name;
        row.querySelector('small').textContent = site.note || new URL(site.url).hostname;
        link.onclick = () => openSite(api,site.url).catch(() => { note.textContent = 'Could not open website.'; });
        link.onkeydown = e => { if (e.key === 'Enter') link.click(); };
        draggable(link,site);
        row.oncontextmenu = e => {
            const select = el('moveSite');
            select.replaceChildren(new Option('Move to…',''),...list.data.categories
                .filter(c => c.id !== site.category).map(c => new Option(c.name,c.id)));
            select.options[0].disabled = true;
            select.onchange = () => {
                el('menu').hidePopover();
                move(site,select.value);
            };
            async function copy(value) {
                try { await api.copyText(value); note.textContent = 'Copied to clipboard'; }
                catch { note.textContent = 'Copy failed.'; }
            }
            menuAt(e,el('menu'),{
                openSite: () => link.click(), editSite: () => edit(site,site.category),
                copyName: () => copy(site.name), copyLink: () => copy(site.url),
                removeSite: () => change(() => list.removeSite(site.id),site.name)
            });
        };
        return row;
    }
    function renderRows() {
        const all = list.rows(group), query = search.value.trim().toLowerCase();
        const name = list.data.categories.find(c => c.id === group).name;
        const visible = all.filter(s => [s.name,s.url,name,s.note].join(' ').toLowerCase().includes(query));
        rows.replaceChildren(...visible.map(makeRow));
        rows.scrollTop = 0;
        el('count').textContent = visible.length+' / '+all.length;
        if (!visible.length) rows.textContent = query ? 'No sites found.' : 'Add a site or drag one onto this tab from another category.';
    }
    function renderList() {
        cancelAnimationFrame(frame);
        frame = 0;
        const offset = filters.scrollLeft;
        filters.replaceChildren(...list.data.categories.map(makeTab));
        filters.scrollLeft = offset;
        filters.querySelector('.active').scrollIntoView({block:'nearest',inline:'nearest'});
        syncEdges();
        renderRows();
    }
    search.oninput = renderRows;

    function edit(site, id) {
        editing = site;
        manual = !!site;
        formTitle(editor, site ? 'Edit website' : 'Add site', site);
        category.replaceChildren(...list.data.categories.map(c => new Option(c.name,c.id)));
        category.value = id;
        address.value = site ? site.url : search.value.trim();
        address.setCustomValidity('');
        label.value = site?.name || '';
        el('desc').value = site?.note || '';
        editor.showModal();
        if (!site) address.oninput();
    }
    el('add').onclick = () => edit(null,group);
    function stopLookup() {
        clearTimeout(timer);
        request?.abort();
    }
    editor.onclose = stopLookup;
    label.oninput = () => { manual = true; stopLookup(); };
    address.oninput = () => {
        address.setCustomValidity('');
        stopLookup();
        if (manual) return;
        label.value = '';
        let url;
        try { url = parseSite(address.value); } catch { return; }
        const known = list.data.sites.find(s => s.url === url.href);
        const host = url.hostname.replace(/^www\./,'');
        label.value = known?.name || host.split('.')[0].replace(/[-_]/g,' ').replace(/\b\w/g,c => c.toUpperCase()).slice(0,60);
        if (known || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) || host.endsWith('.local')) return;
        // The shipping panel restricts connect-src to self. Avoid a blocked request on each edit.
        const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content;
        if (policy?.split(';').some(rule => rule.trim() === "connect-src 'self'")) return;
        timer = setTimeout(async () => {
            request = new AbortController();
            const signal = AbortSignal.any([request.signal,AbortSignal.timeout(3500)]);
            const title = await lookupTitle(url,signal);
            if (title && editor.open && !manual && !signal.aborted) label.value = title;
        },450);
    };
    el('entry').onsubmit = e => {
        e.preventDefault();
        let url;
        try { url = parseSite(address.value); }
        catch {
            address.setCustomValidity('Enter an HTTPS website like example.com');
            address.reportValidity();
            return;
        }
        change(() => {
            list.put({id:editing?.id, name:label.value.trim() || url.hostname, url:url.href,
                category:category.value, note:el('desc').value.trim()});
            return category.value;
        });
    };
})();
