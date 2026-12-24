// The update log: the release notes that come with the app (updates/v<version>.md, the same text as on GitHub)
// plus, while online, the ones of newer versions from the project's GitHub releases.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { newer } = require('./updater');

const FRESH = 10 * 60_000; // GitHub allows 60 unsigned requests an hour
const PICTURES = /!\[[^\n]*?\]\((https:\/\/[^\s)]+)\)/g;
const byNewest = (a, b) => (newer(a.version, b.version) ? -1 : newer(b.version, a.version) ? 1 : 0);

class ReleaseNotes {
    // opts: { current (version), feed (URL or ''), dir (the .md files), mediaDirs (folders with v<version>/<picture>), fetchFn }
    constructor(settings, opts) {
        this.settings = settings;
        Object.assign(this, { fetchFn: fetch, ...opts });
        this.repo = (/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\//.exec(this.feed || '') || [])[1] || '';
    }

    bundled() {
        let names = [];
        try { names = fs.readdirSync(this.dir); } catch { /* none shipped */ }
        return names.flatMap(name => {
            const version = (/^v(\d+(?:\.\d+){1,3})\.md$/.exec(name) || [])[1];
            if (!version || newer(version, this.current)) return [];
            try {
                const body = fs.readFileSync(path.join(this.dir, name), 'utf8');
                const date = /^\s*<!--\s*(\d{4}-\d\d-\d\d)\s*-->/.exec(body);
                return [this.entry(version, date ? date[1] : '', date ? body.slice(date[0].length).trim() : body)];
            } catch { return []; }
        }).sort(byNewest);
    }

    async online() {
        if (!this.repo) return [];
        if (!this.fetched || Date.now() - this.fetched.at > FRESH) {
            const res = await this.fetchFn(`https://api.github.com/repos/${this.repo}/releases?per_page=30`, { signal: AbortSignal.timeout(10000), headers: { Accept: 'application/vnd.github+json' } });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const list = await res.json();
            if (!Array.isArray(list)) throw new Error('Unreadable release list');
            this.fetched = { at: Date.now(), list: list.filter(r => r && !r.draft && !r.prerelease && /^v\d+(\.\d+){1,3}$/.test(r.tag_name)) };
        }
        return this.fetched.list.map(r => this.entry(r.tag_name.slice(1), String(r.published_at || '').slice(0, 10), String(r.body || '')));
    }

    // images: the pictures the panel may show, from the app's folder or else from this project on GitHub.
    entry(version, date, body) {
        const images = {};
        for (const [, url] of body.matchAll(PICTURES)) {
            const [, own] = /\/docs\/media\/(v[\d.]+\/[\w.-]+)$/.exec(url) || [];
            const file = own && this.mediaDirs.map(dir => path.join(dir, own)).find(f => fs.existsSync(f));
            if (file) images[url] = pathToFileURL(file).href;
            else if (this.repo && url.startsWith(`https://raw.githubusercontent.com/${this.repo}/`)) images[url] = url;
        }
        return { version, date, body, images, installed: !newer(version, this.current) };
    }

    // Everything for the Update log window, newest first. offline: newer versions could not be looked up.
    async list() {
        const releases = this.bundled();
        const have = new Set(releases.map(r => r.version));
        let offline = false;
        try { releases.push(...(await this.online()).filter(r => !have.has(r.version))); } catch { offline = true; }
        return { current: this.current, offline, releases: releases.sort(byNewest) };
    }

    // The versions installed since the last start, once. A fresh install (welcome page not done) has no news.
    news() {
        const last = this.settings.get('lastVersion');
        if (last === this.current) return [];
        this.settings.update({ lastVersion: this.current });
        if (!last) return this.settings.get('welcomeDone') ? this.bundled().filter(r => r.version === this.current) : [];
        return this.bundled().filter(r => newer(r.version, last));
    }
}

module.exports = { ReleaseNotes };
