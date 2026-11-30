// Which franchise bands to rebuild after an edit: unchanged ones keep their node.
(function (exports) {
    // prev: Map key -> signature of the built bands. next: [{ key, sig }] in display order.
    function patchPlan(prev, next) {
        const build = [], keep = [], keys = new Set();
        for (const { key, sig } of next) {
            keys.add(key);
            (prev.get(key) === sig ? keep : build).push(key);
        }
        return { build, keep, drop: [...prev.keys()].filter(k => !keys.has(k)) };
    }
    exports.patchPlan = patchPlan;
})(typeof module === 'object' ? module.exports : (window.bandPatch = {}));
