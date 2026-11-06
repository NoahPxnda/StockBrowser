// One floating tooltip for every "?" (.help[data-tip]) in Settings: placed beside the icon, kept inside the window.
(() => {
    const tip = document.createElement('div');
    tip.className = 'help-tip';
    tip.hidden = true;
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    const show = el => {
        // A modal <dialog> sits in the top layer above everything in <body>, so the tip lives inside it while it is open.
        const host = el.closest('dialog[open]') || document.body;
        if (tip.parentNode !== host) host.appendChild(tip);
        tip.textContent = el.dataset.tip.replace(/([.!?]) (?=[A-Z“])/g, '$1\n');
        tip.hidden = false;
        const r = el.getBoundingClientRect();
        const w = tip.offsetWidth, h = tip.offsetHeight;
        const left = Math.max(8, Math.min(r.left - 8, window.innerWidth - w - 8));
        const top = r.bottom + 6 + h > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6;
        tip.style.left = `${left}px`;
        tip.style.top = `${top}px`;
    };
    document.querySelectorAll('.help[data-tip]').forEach(el => el.setAttribute('aria-label', 'Help: ' + el.dataset.tip));
    const hide = () => { tip.hidden = true; };
    const target = e => (e.target.closest ? e.target.closest('.help[data-tip]') : null);
    document.addEventListener('mouseover', e => { const t = target(e); if (t) show(t); });
    document.addEventListener('mouseout', e => { if (target(e)) hide(); });
    document.addEventListener('focusin', e => { const t = target(e); if (t) show(t); });
    document.addEventListener('focusout', e => { if (target(e)) hide(); });
    document.addEventListener('click', e => { if (target(e)) e.preventDefault(); });
})();
