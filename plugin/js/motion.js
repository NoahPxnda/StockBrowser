// Panel motion (chunk 294): opacity and transform only. Settings → General → Animations (html.no-motion)
// and the system's reduced-motion wish turn it all off. Loads after app.js, so the grid is already laid out
// when the observers here run.
(() => {
    const D = document;
    const EASE = 'cubic-bezier(.2,.7,.2,1)';
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => !reduced.matches && !D.documentElement.classList.contains('no-motion');
    // Off: same call, zero length, so callers' onfinish still runs.
    const anim = (el, keyframes, ms, opts = {}) => el.animate(keyframes, { easing: EASE, fill: 'backwards', ...opts, duration: on() ? ms : 0, delay: on() ? opts.delay || 0 : 0 });
    window.StockMotion = { on, anim };

    const grid = D.getElementById('grid');
    if (!grid) return;
    // Masonry cards are placed with an inline transform: motion is added in front of it.
    const tf = (el, t = '') => (t + ' ' + (el.style.transform || '')).trim() || 'none';

    // ---------- Cards arrive: each waits for its picture, then rises in grid order; slower than 500 ms it shows with a shimmer ----------
    const thumbOf = c => c.querySelector('.media img.thumb');
    // A failed request is finished too. No further load/error event will arrive.
    const ready = img => !img || (img.getAttribute('src') && img.complete);
    function whenReady(card, cb) {
        const img = thumbOf(card);
        if (ready(img)) return cb();
        const done = () => { img.removeEventListener('load', done); img.removeEventListener('error', done); cb(); };
        img.addEventListener('load', done); img.addEventListener('error', done);
    }
    function shimmer(card) {
        const media = card.querySelector('.media');
        if (!media || ready(thumbOf(card))) return;
        const s = D.createElement('span'); s.className = 'm-shimmer';
        media.append(s);
        whenReady(card, () => {
            anim(s, [{ opacity: 1 }, { opacity: 0 }], 160, { fill: 'forwards' }).onfinish = () => s.remove();
            const img = thumbOf(card);
            if (img?.naturalWidth) anim(img, [{ opacity: 0, transform: 'scale(1.03)' }, { opacity: 1, transform: 'scale(1)' }], 220);
        });
    }
    let slot = 0;
    const waiting = new Map(); // key → its still hidden card
    const at = gap => { const now = performance.now(), t = Math.max(now, slot); slot = t + gap; return t - now; };
    function together(cards) {
        const loaded = new Set();
        let p = 0, capped = false;
        const reveal = (c, late) => {
            if (waiting.get(c.dataset.key) !== c) return;
            setTimeout(() => {
                if (waiting.get(c.dataset.key) !== c) return;
                waiting.delete(c.dataset.key);
                c.classList.remove('m-hide');
                if (!c.isConnected) return;
                anim(c, [{ opacity: 0, transform: tf(c, 'translateY(6px)') }, { opacity: 1, transform: tf(c) }], 160);
                if (late) shimmer(c);
            }, at(24));
        };
        const pump = () => { while (p < cards.length && (capped || loaded.has(cards[p]))) { reveal(cards[p], !loaded.has(cards[p])); p++; } };
        cards.forEach(c => whenReady(c, () => { loaded.add(c); pump(); }));
        setTimeout(() => { capped = true; pump(); }, 500);
    }
    // A new card stays hidden until it scrolls into view, so Load more and cards further down arrive like the first screen.
    const io = new IntersectionObserver(entries => {
        const seen = entries.filter(e => e.isIntersecting).map(e => e.target);
        seen.forEach(c => io.unobserve(c));
        if (seen.length) together(seen);
    });

    function finishArrivals() {
        for (const card of waiting.values()) {
            io.unobserve(card);
            card.classList.remove('m-hide');
        }
        waiting.clear();
        slot = 0;
    }
    // A fling can pass hundreds of cards faster than the stagger can reveal them.
    const scroller = D.getElementById('scroller');
    let lastTop = 0, fastUntil = 0;
    scroller.addEventListener('scroll', () => {
        const top = scroller.scrollTop, now = performance.now();
        if (Math.abs(top - lastTop) > scroller.clientHeight / 4 || slot > now + 500) {
            finishArrivals();
            fastUntil = now + 200;
        }
        lastTop = top;
    }, { passive: true });

    // ---------- A card leaves: its ghost fades, neighbours glide into the gap ----------
    const cardsNow = () => [...grid.querySelectorAll('.card[data-key]')];
    let prevKeys = new Set(), rects = new Map(), rectsAt = 0;
    // Positions from before a removal: read on the input that causes it, and again after every grid change.
    function cacheRects() {
        rects = new Map();
        if (!on()) return;
        for (const c of cardsNow()) {
            const r = c.getBoundingClientRect();
            if (r.bottom > -80 && r.top < innerHeight + 80 && r.width) rects.set(c.dataset.key, r);
        }
        rectsAt = performance.now();
    }
    for (const type of ['pointerdown', 'keydown', 'contextmenu']) addEventListener(type, cacheRects, true);
    function leave(removed, kept) {
        if (!on() || performance.now() - rectsAt > 20000) return;
        for (const node of removed) {
            const r = rects.get(node.dataset.key);
            if (!r) continue;
            const box = D.createElement('div'); box.className = grid.className + ' m-box';
            const g = node.cloneNode(true);
            g.removeAttribute('data-key'); // never found as the card itself
            g.classList.add('m-ghost');
            Object.assign(g.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', transform: 'none' });
            box.append(g); D.body.append(box);
            anim(g, [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.96)' }], 120, { fill: 'forwards' }).onfinish = () => box.remove();
        }
        if (removed.length > 20) return; // many at once: fade only
        for (const c of kept) {
            const a = rects.get(c.dataset.key);
            if (!a) continue;
            const b = c.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
            // A card that wraps to another row would cross the grid diagonally: it fades in at its new place instead.
            if (Math.abs(dy) > 1 && Math.abs(dx) > b.width) anim(c, [{ opacity: 0, transform: tf(c, 'scale(.96)') }, { opacity: 1, transform: tf(c) }], 200, { delay: 60 });
            else if (Math.abs(dx) > 1 || Math.abs(dy) > 1) anim(c, [{ transform: tf(c, `translate(${dx}px, ${dy}px)`) }, { transform: tf(c) }], 200, { delay: 60 });
        }
    }

    // ---------- Download finished / added to the Timeline: bar fades, badge pops, one green ring ----------
    const marks = c => [...c.querySelectorAll('.flags .badge.have, .flags .badge.inproj, .ear')];
    const markName = el => (el.classList.contains('inproj') ? 'inproj' : 'have');
    const known = new WeakMap(); // card → the marks it already showed
    const remember = c => known.set(c, new Set(marks(c).map(markName)));
    function popMarks(card) {
        const before = known.get(card);
        remember(card);
        if (!before || !on()) return;
        const fresh = marks(card).filter(m => !before.has(markName(m)));
        // A video card's folded corner is placed with its own transform: it fades only.
        fresh.forEach((m, i) => anim(m, m.classList.contains('ear') ? [{ opacity: 0 }, { opacity: 1 }]
            : [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'scale(1.08)', offset: .6 }, { opacity: 1, transform: 'scale(1)' }], 240, { delay: 80 * i }));
        if (!fresh.length) return;
        const ring = D.createElement('span'); ring.className = 'm-ring';
        card.append(ring);
        anim(ring, [{ opacity: 0 }, { opacity: 1, offset: .25 }, { opacity: 0 }], 600, { easing: 'ease-out' }).onfinish = () => ring.remove();
    }
    function finishBar(card) {
        const bar = card.querySelector('.progress');
        if (!bar || !on()) return;
        card.classList.add('m-done');
        anim(bar, [{ opacity: 1 }, { opacity: 1, offset: .5 }, { opacity: 0 }], 300).onfinish = () => card.classList.remove('m-done');
    }

    const cardsIn = n => (n.nodeType !== 1 ? [] : n.matches('.card[data-key]') ? [n] : [...n.querySelectorAll('.card[data-key]')]);
    function gridChanged(removedNodes) {
        const cards = cardsNow(), keys = new Set(cards.map(c => c.dataset.key));
        const added = cards.filter(c => !prevKeys.has(c.dataset.key));
        const removed = removedNodes.filter(c => !keys.has(c.dataset.key));
        // Another set of results (new search, other page) is not "cards leaving".
        const fresh = !prevKeys.size || !!grid.querySelector('.skeleton') || (!cards.length && removed.length > 1)
            || cards.length - added.length < Math.min(prevKeys.size, cards.length) * .3;
        prevKeys = keys;
        added.forEach(remember);
        if (grid.classList.contains('galleries') && !fresh) return; // the Gallery keeps its own motion
        if (fresh) finishArrivals();
        // A view that redraws its cards before they have arrived (the Library does) hides the new nodes too.
        if (on() && !grid.dataset.ready && performance.now() >= fastUntil) for (const c of cards) { // a kept page has already arrived
            const k = c.dataset.key;
            const previous = waiting.get(k);
            if (!added.includes(c) && (!previous || previous === c)) continue;
            if (previous) {
                io.unobserve(previous);
                previous.classList.remove('m-hide');
            }
            waiting.set(k, c); c.classList.add('m-hide'); io.observe(c);
        }
        if (!fresh && removed.length) leave(removed, cards.filter(c => !added.includes(c)));
        requestAnimationFrame(cacheRects);
    }
    new MutationObserver(records => {
        const gone = [], touched = new Set();
        let changed = false;
        for (const r of records) {
            if (r.type === 'attributes') {
                if (r.target.classList.contains('card') && /\bbusy\b/.test(r.oldValue || '') && !r.target.classList.contains('busy')) finishBar(r.target);
                continue;
            }
            const removed = [...r.removedNodes].flatMap(cardsIn);
            gone.push(...removed);
            if (removed.length || [...r.addedNodes].some(n => cardsIn(n).length)) changed = true;
            else { const card = r.target.closest('.card'); if (card) touched.add(card); }
        }
        if (changed) gridChanged(gone);
        touched.forEach(popMarks);
    }).observe(grid, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });

    // ---------- Toasts: in from the left, all the way out to the left; the others move once it has gone ----------
    const stack = D.getElementById('toasts'), slotEl = D.getElementById('noticeSlot');
    // Toasts stack above the notice in the bottom left.
    function placeToasts() {
        const r = slotEl.getBoundingClientRect();
        stack.style.bottom = r.height && stack.parentNode === D.body ? `${innerHeight - r.top + 8}px` : '';
    }
    new ResizeObserver(() => { placeToasts(); cacheToasts(); }).observe(slotEl);
    let toastRects = new Map();
    const cacheToasts = () => { toastRects = new Map([...stack.children].map(t => [t, t.getBoundingClientRect()])); };
    new MutationObserver(records => {
        placeToasts();
        for (const r of records) {
            for (const n of r.addedNodes) anim(n, [{ opacity: 0, transform: 'translateX(-18px)' }, { opacity: 1, transform: 'none' }], 180);
            for (const n of r.removedNodes) {
                const was = toastRects.get(n);
                if (!was || !on()) continue;
                const g = n.cloneNode(true); // outside the stack: the app counts the stack's children
                g.classList.add('m-ghost');
                Object.assign(g.style, { left: was.left + 'px', top: was.top + 'px', width: was.width + 'px' });
                stack.parentNode.append(g);
                anim(g, [{ opacity: 1, transform: 'translateX(0)' }, { opacity: 0, transform: `translateX(${-(was.right + 8)}px)` }], 180, { fill: 'forwards', easing: 'cubic-bezier(.4,0,.6,1)' }).onfinish = () => g.remove();
            }
        }
        for (const t of stack.children) {
            const was = toastRects.get(t);
            const dy = was ? was.top - t.getBoundingClientRect().top : 0;
            if (Math.abs(dy) > 1) anim(t, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], 180, { delay: 150 });
        }
        cacheToasts();
    }).observe(stack, { childList: true });

    // ---------- A new notice slides in (a repaint with the same words does not) ----------
    let shown = '';
    new MutationObserver(() => {
        const n = slotEl.querySelector('.notice:not([hidden])'), text = n?.textContent || '';
        if (n && text !== shown) anim(n, [{ opacity: 0, transform: 'translateX(-16px)' }, { opacity: 1, transform: 'none' }], 200);
        shown = text;
    }).observe(slotEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
})();
