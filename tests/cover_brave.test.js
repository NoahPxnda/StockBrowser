const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeFetch } = require('./helpers');
const { braveCovers } = require('../plugin/core/ipc/cover');

const settingsOf = values => ({ get: k => values[k] });
const url = q => `https://api.search.brave.com/res/v1/images/search?${new URLSearchParams({ q, count: '200', safesearch: 'strict' })}`;
const row = (n, thumb) => ({ title: `Cover ${n}`, url: `https://page.example/${n}`, properties: { url: `https://elsewhere.example/${n}.jpg` }, thumbnail: { src: thumb } });

test('Brave covers: only when Brave is on and has a key; pictures come through the Brave image proxy', async () => {
    const fetchFn = fakeFetch({ [url('Golden Wind OST cover')]: { results: [row(1, 'https://imgs.search.brave.com/a.jpg'), row(2, 'https://tracker.example/b.jpg')] } });
    assert.equal(await braveCovers('Golden Wind OST', settingsOf({ braveKey: '' }), fetchFn), null);
    assert.equal(await braveCovers('Golden Wind OST', settingsOf({ braveKey: 'k', disabledSources: ['brave'] }), fetchFn), null);
    assert.equal(fetchFn.calls.length, 0, 'no paid request without an active Brave key');
    const got = await braveCovers('Golden Wind OST', settingsOf({ braveKey: 'k', disabledSources: [] }), fetchFn);
    assert.deepEqual(got, [{ label: 'Cover 1 · Brave', thumb: 'https://imgs.search.brave.com/a.jpg', url: 'https://imgs.search.brave.com/a.jpg' }]);
    assert.equal(fetchFn.calls[0].opts.headers['X-Subscription-Token'], 'k');
});
