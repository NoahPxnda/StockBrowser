// One floating tooltip for every "?" (.help[data-tip]) in Settings: placed beside the icon, kept inside the window.
(() => {
    const tip = document.createElement('div');
    tip.className = 'help-tip';
    tip.id = 'stockHelpTip';
    tip.hidden = true;
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    let owner = null, leaveTimer = null, focusFrame = null;
    const eligible = el => el?.isConnected && !el.closest('[hidden], dialog:not([open])') && el.getClientRects().length
        && getComputedStyle(el).visibility !== 'hidden'
        && (el.classList.contains('dev-note') ? document.documentElement.classList.contains('dev-mode')
            : !document.documentElement.classList.contains('hide-help'));
    const hide = () => {
        clearTimeout(leaveTimer);
        cancelAnimationFrame(focusFrame);
        focusFrame = null;
        if (owner) {
            const ids = (owner.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== tip.id);
            if (ids.length) owner.setAttribute('aria-describedby', ids.join(' '));
            else owner.removeAttribute('aria-describedby');
        }
        owner = null;
        tip.hidden = true;
        tip.textContent = '';
        tip.className = 'help-tip';
    };
    const show = el => {
        if (!eligible(el)) return;
        hide();
        owner = el;
        // A modal <dialog> sits in the top layer above everything in <body>, so the tip lives inside it while it is open.
        const host = el.closest('dialog[open]') || document.body;
        if (tip.parentNode !== host) host.appendChild(tip);
        const developer = el.classList.contains('dev-note');
        tip.className = 'help-tip' + (developer ? ' dev-note' : '');
        tip.textContent = (developer ? 'Developer note: ' : '') + el.dataset.tip.replace(/([.!?]) (?=[A-Z“])/g, '$1\n');
        tip.hidden = false;
        el.setAttribute('aria-describedby', [...new Set((el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean).concat(tip.id))].join(' '));
        const r = el.getBoundingClientRect();
        const w = tip.offsetWidth, h = tip.offsetHeight;
        const left = Math.max(8, Math.min(r.left - 8, window.innerWidth - w - 8));
        const top = r.bottom + 6 + h > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6;
        tip.style.left = `${left}px`;
        tip.style.top = `${top}px`;
    };
    const target = e => (e.target.closest ? e.target.closest('.help[data-tip]') : null);
    document.addEventListener('mouseover', e => {
        if (tip.contains(e.target)) { clearTimeout(leaveTimer); return; }
        const t = target(e);
        if (t && !t.contains(e.relatedTarget)) show(t);
    });
    document.addEventListener('mouseout', e => {
        if (!target(e) && !tip.contains(e.target)) return;
        if (owner?.contains(e.relatedTarget) || tip.contains(e.relatedTarget)) return;
        clearTimeout(leaveTimer);
        leaveTimer = setTimeout(hide, 150);
    });
    document.addEventListener('focusin', e => {
        const t = target(e);
        if (!t) return;
        hide();
        // Native focus can scroll a settings page before the next frame.
        focusFrame = requestAnimationFrame(() => { focusFrame = null; if (document.activeElement === t) show(t); });
    });
    document.addEventListener('focusout', e => { if (target(e)) hide(); });
    document.addEventListener('click', e => { const t = target(e); if (t) { e.preventDefault(); show(t); } });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && (owner || focusFrame !== null)) { hide(); e.preventDefault(); e.stopPropagation(); return; }
        const t = target(e);
        if (t && t.tagName !== 'BUTTON' && ['Enter', ' '].includes(e.key)) { e.preventDefault(); show(t); }
    }, true);
    document.addEventListener('close', hide, true);
    document.addEventListener('scroll', () => { if (owner) hide(); }, true);
    window.addEventListener('resize', hide);
    document.addEventListener('visibilitychange', () => { if (document.hidden) hide(); });
    window.StockHelp = { hide, sync: () => { if (owner && !eligible(owner)) hide(); } };
})();
