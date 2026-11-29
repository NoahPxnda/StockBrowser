// The window buttons. A modal dialog makes the rest of the page unclickable, so they move into the
// topmost one; showing the popover again lifts them above it.
(() => {
    const api = window.stockAPI, bar = document.getElementById('winctl');
    if (!api.windowControls) return;
    const modals = [];
    let watched = null;
    const inside = new MutationObserver(() => place()); // a dialog that redraws itself drops the buttons
    function place() {
        const open = modals.filter(d => d.isConnected && d.matches(':modal'));
        modals.splice(0, modals.length, ...open);
        const host = open[open.length - 1] || document.body;
        if (bar.parentNode !== host) host.append(bar);
        if (!bar.matches(':popover-open')) bar.showPopover();
        if (watched !== host) { inside.disconnect(); watched = host; inside.observe(host, { childList: true }); }
    }
    new MutationObserver(records => {
        for (const { target } of records) {
            const i = modals.indexOf(target);
            if (i >= 0) modals.splice(i, 1);
            if (target.matches('dialog:modal')) modals.push(target);
        }
        place();
    }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open'] });
    new MutationObserver(place).observe(document.body, { childList: true }); // a dialog removed while open
    bar.addEventListener('click', e => {
        e.stopPropagation(); // not a click on the dialog or the page under it
        const b = e.target.closest('[data-win]');
        if (b) api.windowControl(b.dataset.win);
    });
    api.onMaximized?.(on => {
        bar.classList.toggle('maximized', on);
        const b = bar.querySelector('[data-win=maximize]');
        b.title = on ? 'Restore' : 'Maximize';
        b.setAttribute('aria-label', b.title);
    });
    for (const d of document.querySelectorAll('dialog:modal')) modals.push(d);
    place();
})();
