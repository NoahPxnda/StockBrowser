const test = require('node:test');
const assert = require('node:assert/strict');
const { loadList, parseSite, lookupTitle, openSite } = require('../plugin/js/websites-list');

function storage(raw = null) {
    return { getItem: () => raw, setItem: (_, value) => { raw = value; } };
}

test('seed only once, preserve empty categories and saved empty lists', () => {
    const db = storage(), list = loadList(db);
    assert.equal(list.data.sites.length, 26);
    assert.equal(list.data.categories.length, 8);
    for (const site of list.data.sites) assert.equal(parseSite(site.url).href, site.url);
    for (const cat of list.data.categories.slice(1)) list.removeCategory(cat.id);
    assert.throws(() => list.removeCategory('Video'));
    for (const site of list.rows('Video')) list.removeSite(site.id);
    assert.deepEqual(loadList(db).data, {version: 1, categories: [{id:'Video', name:'Video'}], sites: []});
});

test('natural order, moves, reorder and persisted undo', () => {
    const db = storage(), list = loadList(db);
    const id = list.category('New', 'Video');
    for (const name of ['Site 10', 'Site 2']) list.put({name, category:id, url:'example.org', note:''});
    assert.deepEqual(list.rows(id).map(s => s.name), ['Site 2','Site 10']);
    const site = list.rows(id)[0];
    list.put({...site, category:'Music'});
    list.reorder(id, 'Video', false);
    assert.equal(loadList(db).data.categories[0].id, id);
    list.removeCategory(id);
    list.undo();
    assert.equal(loadList(db).rows(id).length, 1);
    list.removeSite(site.id);
    list.undo();
    assert.deepEqual(loadList(db).rows('Music').find(s => s.id === site.id), {...site, category:'Music'});
});

test('reject damaged data and roll back failed writes', () => {
    for (const raw of ['{','{}','{"version":1,"categories":[],"sites":[]}']) {
        const db = storage(raw);
        assert.throws(() => loadList(db));
        assert.equal(db.getItem(), raw);
    }
    const db = storage(), list = loadList(db);
    db.setItem = () => { throw Error('quota'); };
    assert.throws(() => list.removeCategory('Music'));
    assert.equal(list.data.categories.length, 8);
});

test('only open valid HTTPS links', async () => {
    const opened = [], api = {openExternal:url => opened.push(url)};
    for (const url of ['http://example.org','javascript:alert(1)','https://me@example.org','bad','//bad.org'])
        assert.throws(() => openSite(api,url));
    await openSite(api,'example.org');
    assert.deepEqual(opened,['https://example.org/']);
});

test('title suggestions omit credentials and ignore stale or failed responses', async () => {
    const controller = new AbortController();
    const fetch = async (_, options) => {
        assert.equal(options.credentials,'omit');
        return new Response('<title>Good | More</title>', {headers:{'content-type':'text/html'}});
    };
    assert.equal(await lookupTitle('https://example.org',controller.signal,fetch),'Good');
    const old = lookupTitle('https://example.org',controller.signal,fetch);
    controller.abort();
    assert.equal(await old, undefined);
    assert.equal(await lookupTitle('https://example.org',new AbortController().signal,async () => {throw Error();}),undefined);
});
