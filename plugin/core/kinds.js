// Which kind tabs show, and which extra kinds an Image search also covers.
// Textures and Illustrations can be their own tab ('own') or part of Image ('image').
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockKinds = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const SETTING = { texture: 'textureTab', illustration: 'illustrationTab' };
    const merged = (settings, kind) => settings?.[SETTING[kind]] === 'image';
    const tabKinds = (settings, all) => all.filter(k => !merged(settings, k));
    const withMerged = (settings, kind) => kind === 'image'
        ? ['image', ...Object.keys(SETTING).filter(k => merged(settings, k))] : [kind];
    return { tabKinds, withMerged };
});
