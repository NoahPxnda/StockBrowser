// The Update log window (Settings > General) and "What's new", shown once after an update.
// Release text is GitHub Markdown; only the parts our notes use are read, and it is never inserted as HTML.
(() => {
    // **bold**, `code` and [links](https://...) of one line.
    function inline(text) {
        const out = [];
        let at = 0;
        for (const m of text.matchAll(/\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g)) {
            if (m.index > at) out.push({ text: text.slice(at, m.index) });
            out.push(m[1] ? { b: m[1] } : m[2] ? { code: m[2] } : { link: m[3], url: m[4] });
            at = m.index + m[0].length;
        }
        if (at < text.length) out.push({ text: text.slice(at) });
        return out;
    }
    const plain = line => line.map(p => p.text ?? p.b ?? p.code ?? p.link).join('');

    // The text from its first "## " heading, without the "What's new" heading (the window says so) and the install part.
    function blocks(body) {
        const out = [];
        let skip = true, open = null;
        for (const raw of String(body).replace(/\r/g, '').split('\n')) {
            const line = raw.trim();
            const head = /^(#{2,4})\s+(.+)$/.exec(line);
            if (head && head[1] === '##') {
                skip = /^install\b/i.test(head[2]);
                open = null;
                if (!skip && !/^what.s new/i.test(head[2])) out.push({ type: 'h3', line: inline(head[2]) });
                continue;
            }
            if (skip) continue;
            const img = /^!\[(.*)\]\((\S+)\)$/.exec(line), item = /^[-*]\s+(.+)$/.exec(line);
            if (!line) open = null;
            else if (head) { open = null; out.push({ type: 'h4', line: inline(head[2]) }); }
            else if (img) { open = null; out.push({ type: 'img', src: img[2], alt: img[1] }); }
            else if (item) {
                if (open?.type !== 'ul') out.push(open = { type: 'ul', items: [] });
                open.items.push(inline(item[1]));
            } else if (open?.type === 'p') open.line.push({ text: ' ' }, ...inline(line));
            else if (open?.type === 'ul') open.items.at(-1).push({ text: ' ' }, ...inline(line));
            else out.push(open = { type: 'p', line: inline(line) });
        }
        return out;
    }

    // One line for a closed entry: its feature headings, else its first point.
    function summary(body) {
        const list = blocks(body);
        const heads = list.filter(b => b.type === 'h4').map(b => plain(b.line)).filter(t => !/^also new$/i.test(t));
        const first = list.find(b => b.type === 'ul' || b.type === 'p');
        return heads.join(' · ') || (first ? plain(first.line || first.items[0]) : '');
    }

    if (typeof module !== 'undefined' && module.exports) { module.exports = { blocks, summary }; return; }

    // install: runs the update and resolves to { title, text }.
    window.createUpdateLog = function createUpdateLog({ api, h, install }) {
        const day = date => (date ? new Date(`${date}T12:00:00`).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' }) : '');
        const words = line => line.map(p => (p.b ? h('b', { text: p.b }) : p.code ? h('code', { text: p.code })
            : p.link ? h('a', { href: p.url, text: p.link, onclick: e => { e.preventDefault(); api.openExternal(p.url); } }) : p.text));
        const notesEl = r => h('div', { class: 'un' }, ...blocks(r.body).map(b => {
            if (b.type === 'img') return r.images[b.src] ? h('img', { src: r.images[b.src], alt: b.alt, draggable: 'false', onerror: e => e.target.remove() }) : null;
            if (b.type === 'ul') return h('ul', {}, ...b.items.map(i => h('li', {}, ...words(i))));
            return h(b.type, {}, ...words(b.line));
        }));

        function open(title, sub, body, foot) {
            const close = () => dlg.close();
            const dlg = h('dialog', { class: 'dlg wn', 'aria-labelledby': 'wnTitle', onclose: () => dlg.remove() },
                h('div', { class: 'dlg-h' }, h('div', { class: 'grow' }, h('h2', { id: 'wnTitle', text: title }), h('div', { class: 'wn-sub', text: sub })),
                    h('button', { type: 'button', class: 'btn icon ghost', 'aria-label': 'Close', title: 'Close (Esc)', onclick: close, text: '×' })),
                h('div', { class: 'wn-b', tabindex: '0' }, ...body), h('div', { class: 'dlg-f' }, ...foot(close)));
            document.body.append(dlg);
            dlg.showModal();
            return dlg;
        }

        const entry = (r, tag, isOpen) => h('details', { class: r.installed ? 'ul' : 'ul new', open: isOpen },
            h('summary', {}, h('span', { class: 'v', text: r.version }), tag ? h('span', { class: 'now', text: tag }) : null,
                h('span', { class: 's', text: summary(r.body) }), h('span', { class: 'd', text: day(r.date) })), notesEl(r));

        function updateRow(fresh) {
            const label = h('span', { class: 'grow', role: 'status', text: fresh.length === 1 ? '1 new version' : `${fresh.length} new versions` });
            const button = h('button', { type: 'button', class: 'btn primary sm', text: `Update to ${fresh[0].version}`, onclick: async () => {
                button.disabled = true;
                label.textContent = 'Updating…';
                try {
                    const done = await install();
                    label.textContent = [done.title, done.text].filter(Boolean).join('. ');
                    button.remove();
                } catch (e) { label.textContent = e.message; button.disabled = false; }
            } });
            return h('div', { class: 'ul-h' }, label, button);
        }

        let opening = false;
        async function openLog() {
            if (opening || document.querySelector('dialog.wn[open]')) return;
            opening = true;
            try {
                const { current, offline, releases } = await api.updateNotes();
                const fresh = releases.filter(r => !r.installed), have = releases.filter(r => r.installed);
                open('Update log', fresh.length || offline ? `You have ${current}` : `You have the latest version, ${current}`, [
                    offline ? h('p', { class: 'wn-off', text: 'Newer versions could not be loaded. Check your internet connection.' }) : null,
                    ...(fresh.length ? [updateRow(fresh), ...fresh.map((r, i) => entry(r, 'Not installed', !i)), h('div', { class: 'ul-h', text: 'Installed' })] : []),
                    ...have.map((r, i) => entry(r, r.version === current ? 'Current' : '', !i && !fresh.length)),
                ].filter(Boolean), close => [h('button', { type: 'button', class: 'btn', autofocus: true, text: 'Close', onclick: close })]);
            } finally { opening = false; }
        }

        async function showNews() {
            const list = await api.updateNews();
            if (!list.length || document.querySelector('dialog[open]')) return;
            open(`What’s new in Stock Browser ${list[0].version}`, day(list[0].date),
                list.flatMap((r, i) => [i ? h('div', { class: 'wn-older' }, r.version, h('small', { text: day(r.date) })) : null, notesEl(r)].filter(Boolean)),
                close => [h('button', { type: 'button', class: 'btn ghost', text: 'All updates', onclick: () => { close(); openLog(); } }), h('span', { class: 'grow' }),
                    h('button', { type: 'button', class: 'btn primary', autofocus: true, text: 'Got it', onclick: close })]);
        }

        return { openLog, showNews };
    };
})();
