// Pure logic for the Ungrouped list preview: the scrub speed ladder, pin-or-scrub on release, and the
// narrow-width fold-back. Used by the panel (app.js) and by the tests (plain Node).
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.PreviewScrub = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const SPEEDS = [-16, -6, -2, 1, 2, 6, 16];
    const ONE = 3;
    const STEP_PX = 45;
    const FOLD_WIDTH = 900;
    const PIN_MS = 280;

    // state { idx, acc } -> next state after a drag of dx px. Leaving 1x needs 35% more drag; landing on
    // 1x clears the carry; the ends discard drag that cannot move further.
    function stepRate(state, dx) {
        let { idx, acc } = state;
        acc += dx;
        for (;;) {
            const need = idx === ONE ? STEP_PX * 1.35 : STEP_PX;
            if (acc >= need && idx < SPEEDS.length - 1) idx++;
            else if (acc <= -need && idx > 0) idx--;
            else break;
            acc = idx === ONE ? 0 : acc - Math.sign(acc) * need;
        }
        if ((idx === SPEEDS.length - 1 && acc > 0) || (idx === 0 && acc < 0)) acc = 0;
        return { idx, acc };
    }

    const classifyRelease = ({ heldMs, rateIdx }) => (heldMs < PIN_MS && rateIdx === ONE ? 'pin' : 'scrub-end');
    const foldedBack = width => width <= FOLD_WIDTH;

    return { SPEEDS, ONE, STEP_PX, FOLD_WIDTH, stepRate, classifyRelease, foldedBack };
});
