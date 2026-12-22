// Page motion (chunk 296): the Scope slide, the Site tab / Media type nudge, rolling numbers and the
// volume slider. The old page is a copy in a fixed box; the live page moves in with transforms.
// StockMotion (js/motion.js) loads after app.js, so it is only looked up when something runs.
window.StockPageMotion = ({ $, plan = window.StockMotionPlan, readyFill, holdTopBar }) => {
    const D = document;
    const on = () => !!window.StockMotion?.on();
    const anim = (...args) => window.StockMotion.anim(...args);

    // ---------- slide ----------
    let running = null; // { boxes, anims, timer }
    let busy = false;
    const SCROLLERS = 'main, aside, nav, .tree, [class*="side"]';

    // A detached copy of what the part shows now. It keeps its ids (the styles use them), so it only
    // goes into the page after the app has repainted the real one.
    function snapshot(sel) {
        const el = $(sel), r = el.getBoundingClientRect();
        if (el.hidden || !r.height) return null;
        const clone = el.cloneNode(true);
        const view = $('#scroller').getBoundingClientRect();
        // Both lists are taken before any card is emptied, so they pair up with the live ones.
        const cards = clone.querySelectorAll('.card'), waves = clone.querySelectorAll('canvas.wave');
        el.querySelectorAll('.card').forEach((c, i) => {
            const b = c.getBoundingClientRect();
            if (b.bottom >= view.top && b.top <= view.bottom) return;
            cards[i].replaceChildren(); // off screen: an empty box of the same size, so nothing moves up
            Object.assign(cards[i].style, { width: b.width + 'px', height: b.height + 'px' });
        });
        el.querySelectorAll('canvas.wave').forEach((c, i) => { if (c.width && c.height) waves[i].getContext('2d').drawImage(c, 0, 0); });
        clone.querySelectorAll('video, audio, iframe').forEach(n => n.remove());
        const inner = clone.querySelectorAll(SCROLLERS);
        const scrolls = [...el.querySelectorAll(SCROLLERS)].map((e, i) => [inner[i], e.scrollTop, e.scrollLeft]);
        scrolls.push([clone, el.scrollTop, el.scrollLeft]);
        const box = D.createElement('div');
        box.className = 'page-ghost';
        box.setAttribute('aria-hidden', 'true');
        box.inert = true;
        Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
        box.append(clone);
        return { box, clone, scrolls };
    }

    function finish() {
        const r = running;
        if (!r) return;
        running = null;
        clearTimeout(r.timer);
        for (const a of r.anims) a.finish();
        for (const b of r.boxes) b.remove();
        D.documentElement.classList.remove('page-sliding');
        busy = false;
        numbers.forEach(n => n.remember());
    }

    // move: from plan.pageMove; change: repaints the page (and returns its search).
    async function run(move, change) {
        finish();
        const shots = move.parts.map(sel => ({ sel, shot: snapshot(sel) }));
        busy = true;
        const done = change();
        if (readyFill()) await done; // a kept page: only microtasks, nothing is painted in between
        const r = running = { boxes: [], anims: [], timer: 0 };
        D.documentElement.classList.add('page-sliding');
        const push = move.mode === 'push';
        for (const { sel, shot } of shots) {
            // The wider of old and new, so the two never overlap on the way.
            const el = $(sel), dist = push ? Math.max(el.getBoundingClientRect().width, shot ? parseFloat(shot.box.style.width) : 0) : 28;
            const from = `translateX(${move.dir * dist}px)`, to = `translateX(${-move.dir * dist}px)`;
            if (shot) {
                D.body.append(shot.box);
                r.boxes.push(shot.box);
                for (const [node, top, left] of shot.scrolls) if (node) { node.scrollTop = top; node.scrollLeft = left; }
                r.anims.push(push ? anim(shot.clone, [{ transform: 'none' }, { transform: to }], 160, { fill: 'forwards' })
                    : anim(shot.clone, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: to }], 120, { fill: 'forwards' }));
            }
            // A push stays inside the part's own place (the Media type row sits next to the search box): the clip counters the move.
            const x = move.dir * dist;
            r.anims.push(push ? anim(el, [{ transform: from, clipPath: `inset(0 ${x}px 0 ${-x}px)` }, { transform: 'translateX(0px)', clipPath: 'inset(0 0px 0 0px)' }], 160)
                : anim(el, [{ opacity: 0, transform: from }, { opacity: 1, transform: 'none' }], 200, { delay: 60 }));
        }
        Promise.allSettled(r.anims.map(a => a.finished)).then(() => { if (running === r) finish(); });
        r.timer = setTimeout(finish, 600); // a window that is not painting never finishes its animations
    }

    // Page colors: the title bar logo swings toward the new page while its symbol changes (css/app.css).
    function swingLogo(dir) {
        anim($('.logo > g'), [{ transform: 'rotate(0deg)' }, { transform: `rotate(${26 * dir}deg)`, offset: .35 }, { transform: `rotate(${-7 * dir}deg)`, offset: .75 }, { transform: 'rotate(0deg)' }], 380, { easing: 'ease-out' });
    }

    // ---------- numbers: the old one leaves upwards, the new one rises ----------
    const numbers = [];
    const NUMBERS = [['#resultInfo', '.count, .count-tip'], ['#filtersCount'], ['#libraryLine'], ['#libraryCrumb', '.mono'], ['#librarySize']];
    function watchNumbers(list = NUMBERS) {
        for (const [rootSel, part] of list) {
            const root = $(rootSel);
            const target = () => (part ? root.querySelector(part) : root);
            let last = null;
            const read = () => {
                const t = target();
                if (!t) return null;
                const s = getComputedStyle(t);
                // The count's own words, not the tooltip inside it.
                return { text: [...t.childNodes].filter(n => !n.classList?.contains('tip')).map(n => n.textContent).join(''), view: t.dataset.view, node: t.cloneNode(true),
                    rect: t.getBoundingClientRect(), font: s.font, color: s.color, at: performance.now() };
            };
            const remember = () => { last = read(); };
            remember();
            numbers.push({ remember });
            new MutationObserver(() => {
                const prev = last, now = read();
                if (now && prev && now.text === prev.text && now.view === prev.view) return;
                last = now;
                if (!on() || !prev || !now || !prev.rect.width || !now.rect.width) return;
                if (!plan.shouldRoll({ before: prev.text, after: now.text, viewBefore: prev.view, viewAfter: now.view, sliding: busy, sinceMs: now.at - prev.at })) return;
                const g = prev.node;
                g.removeAttribute('id');
                g.querySelector('.tip')?.remove();
                g.classList.add('page-ghost-num');
                Object.assign(g.style, { left: prev.rect.left + 'px', top: prev.rect.top + 'px', width: prev.rect.width + 'px', height: prev.rect.height + 'px', font: prev.font, color: prev.color });
                D.body.append(g);
                anim(g, [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-6px)' }], 140, { fill: 'forwards' }).onfinish = () => g.remove();
                setTimeout(() => g.remove(), 600);
                // An inline span cannot be moved by a transform.
                const t = target();
                if (getComputedStyle(t).display === 'inline') t.style.display = 'inline-block';
                anim(t, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], 180, { delay: 40 });
            }).observe(root, { childList: true, subtree: true, characterData: true });
        }
    }

    // ---------- volume slider: its space closes when a Media type has no sound ----------
    // The one place that animates width, as the user asked for ("its space closes").
    function watchVolume() {
        const vol = $('.vol-inline'), range = $('#volume');
        let width = vol.getBoundingClientRect().width, hidden = range.hidden;
        let moving = null;
        const settle = () => {
            moving = null;
            range.style.display = '';
            vol.style.overflow = '';
            holdTopBar(false);
        };
        new MutationObserver(() => {
            if (range.hidden === hidden) return;
            hidden = range.hidden;
            moving?.finish();
            if (moving) settle();
            const to = vol.getBoundingClientRect().width;
            const from = width;
            width = to;
            if (!on() || !from || Math.abs(to - from) <= 1) return;
            holdTopBar(true); // the layout already has the final width: the Media type row is placed once, now
            if (hidden) range.style.display = 'block'; // stays on screen while it fades
            vol.style.overflow = 'hidden';
            anim(range, hidden ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: 1 }], hidden ? 120 : 180, { delay: hidden ? 0 : 60, fill: 'both' });
            const a = moving = anim(vol, [{ width: from + 'px' }, { width: to + 'px' }], 200);
            a.finished.then(() => { if (moving !== a) return; range.getAnimations().forEach(x => x.cancel()); settle(); }, () => {});
        }).observe(range, { attributes: true, attributeFilter: ['hidden'] });
    }

    return { run, finish, swingLogo, sliding: () => busy, watchNumbers, watchVolume };
};
