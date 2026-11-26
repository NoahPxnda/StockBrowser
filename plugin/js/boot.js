// Outside Electron (opening index.html in a normal browser for UI work) there is
// no preload bridge, so load a fake one with made-up results.
if (!window.stockAPI) {
    document.write('<script src="js/mock-api.js"><\/script>');
}
