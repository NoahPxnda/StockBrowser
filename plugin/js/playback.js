// Preview sound: evens out how loud previews play (hover and the big player), follows the
// top-bar volume, and measures each sound's waveform. Nothing is written to disk.
//
// Web Audio can only measure and boost audio the page itself holds: a remote <audio src>
// from another site plays silently once routed through Web Audio. So the main process
// fetches the preview file, we turn it into a blob: URL (same origin), measure it once
// with Loudness, and play it through gain -> limiter.
(function () {
    const MAX_CACHED = 40;
    const MAX_BYTES = 70 * 1024 * 1024;
    const WAVE_BARS = 160;
    const cache = new Map(); // key|which -> Promise<{ url, gainDb, peaks } | null>
    const sizes = new Map(); // same keys -> bytes held by that blob
    const live = new Set();  // { gain, base } of sounds playing right now
    const playing = new Set(); // blob URLs an element is playing right now: trim must not revoke these
    const evicted = new Set(); // evicted while playing: revoked once the element lets go
    let volume = 1;
    let compress = false;    // Compress volume: squeeze the loud/quiet range of previews
    let ctx = null;
    let idleTimer;

    function context() {
        if (!ctx) ctx = new AudioContext();
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        return ctx;
    }

    // Loudest sample in each of WAVE_BARS slices, 0..255.
    function peaksOf(buf) {
        const n = buf.length;
        const step = Math.max(1, Math.floor(n / WAVE_BARS));
        const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
        const out = new Uint8Array(WAVE_BARS);
        let max = 0;
        for (let b = 0; b < WAVE_BARS; b++) {
            let peak = 0;
            const end = Math.min(n, (b + 1) * step);
            // Every 4th sample is plenty for a picture.
            for (let i = b * step; i < end; i += 4) {
                for (const c of chans) { const v = c[i] < 0 ? -c[i] : c[i]; if (v > peak) peak = v; }
            }
            out[b] = Math.min(255, Math.round(peak * 255));
            if (out[b] > max) max = out[b];
        }
        // Scale so quiet sounds still get a readable picture.
        if (max > 0) for (let b = 0; b < WAVE_BARS; b++) out[b] = Math.round((out[b] / max) * 255);
        return Array.from(out);
    }

    // Oldest entries go first, by count and by total bytes (local previews can be 30 MB each).
    // onEvict(id) lets the caller forget anything that points at the revoked blob URL.
    function trim() {
        let total = 0;
        for (const n of sizes.values()) total += n;
        while (cache.size > 1 && (cache.size > MAX_CACHED || total > MAX_BYTES)) {
            const [oldId, oldP] = cache.entries().next().value;
            cache.delete(oldId);
            total -= sizes.get(oldId) || 0;
            sizes.delete(oldId);
            oldP.then(r => { if (!r) return; if (playing.has(r.url)) evicted.add(r.url); else URL.revokeObjectURL(r.url); });
            if (api.onEvict) api.onEvict(oldId);
        }
    }
    // RAM limit reached: drop every cached preview (playing ones keep their URL until they stop).
    function clear() {
        for (const [id, p] of [...cache]) {
            cache.delete(id);
            sizes.delete(id);
            p.then(r => { if (!r) return; if (playing.has(r.url)) evicted.add(r.url); else URL.revokeObjectURL(r.url); });
            if (api.onEvict) api.onEvict(id);
        }
    }

    // Remember a fetched file's size for the byte cap, then trim.
    function sized(id, bytes) {
        if (cache.has(id)) { sizes.set(id, bytes.byteLength); trim(); }
    }

    // An empty answer is not remembered: the next play asks again.
    function forgetEmpty(id, p) {
        p.then(r => { if (!r && cache.get(id) === p) { cache.delete(id); sizes.delete(id); } });
    }

    // which: 'preview' | 'previewLarge' | 'local'. Resolves to null when the file can't be had
    // (too big, fetch failed); the caller then plays the plain URL.
    function prepare(key, which) {
        const id = `${key}|${which}`;
        if (cache.has(id)) {
            const p = cache.get(id);
            cache.delete(id); cache.set(id, p); // most recently used last
            return p;
        }
        const p = (async () => {
            const bytes = await window.stockAPI.previewBytes(key, which);
            if (!bytes) return null;
            sized(id, bytes);
            const url = URL.createObjectURL(new Blob([bytes]));
            try {
                const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
                const buf = await context().decodeAudioData(copy);
                const channels = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
                const m = window.Loudness.measure(channels, buf.sampleRate);
                return { url, gainDb: window.Loudness.gainFor(m), peaks: peaksOf(buf) };
            } catch {
                return { url, gainDb: 0, peaks: null }; // couldn't decode: play as is
            }
        })().catch(() => null);
        cache.set(id, p);
        forgetEmpty(id, p);
        trim();
        return p;
    }

    // Files on disk: the loudness was already measured in the background (main process),
    // so only the bytes are fetched here; no decoding in the panel.
    function prepareGiven(key, which, gainDb) {
        const id = `${key}|${which}|given`;
        if (cache.has(id)) return cache.get(id);
        const p = window.stockAPI.previewBytes(key, which)
            .then(bytes => { if (!bytes) return null; sized(id, bytes); return { url: URL.createObjectURL(new Blob([bytes])), gainDb, peaks: null }; })
            .catch(() => null);
        cache.set(id, p);
        forgetEmpty(id, p);
        trim();
        return p;
    }

    // Routes an <audio>/<video> element through gain + limiter at the current volume.
    // gainDb: the levelling gain (0 when Normalize is off).
    function attach(el, gainDb) {
        clearTimeout(idleTimer);
        const c = context();
        const src = c.createMediaElementSource(el);
        const gain = c.createGain();
        const entry = { gain, base: Math.pow(10, gainDb / 20) };
        gain.gain.value = entry.base * volume;
        // Brick-wall-ish limiter so boosted sounds never clip.
        const lim = c.createDynamicsCompressor();
        lim.threshold.value = -2;
        lim.knee.value = 0;
        lim.ratio.value = 20;
        lim.attack.value = 0.002;
        lim.release.value = 0.15;
        let extra = null;
        if (compress) {
            // Compress volume: a gentle compressor pulls loud and quiet parts closer together
            // (only what you hear; files stay unchanged). Runs before the limiter.
            const comp = extra = c.createDynamicsCompressor();
            comp.threshold.value = -24;
            comp.knee.value = 12;
            comp.ratio.value = 3;
            comp.attack.value = 0.003;
            comp.release.value = 0.25;
            src.connect(gain).connect(comp).connect(lim).connect(c.destination);
        } else {
            src.connect(gain).connect(lim).connect(c.destination);
        }
        live.add(entry);
        const url = el.currentSrc || el.src;
        if (url) playing.add(url);
        // Free the audio graph with the element; otherwise every hover leaves its nodes processing.
        const nodes = compress ? [src, gain, extra, lim] : [src, gain, lim];
        el.addEventListener('emptied', () => {
            live.delete(entry);
            playing.delete(url);
            if (evicted.delete(url)) URL.revokeObjectURL(url);
            for (const n of nodes) n.disconnect();
            // Chromium retains disconnected media sources until their context closes.
            // Share it across consecutive hovers, then release it once playback is idle.
            if (!live.size) idleTimer = setTimeout(() => {
                if (live.size || ctx !== c) return;
                ctx = null;
                c.close().catch(() => {});
            }, 1000);
        }, { once: true });
        return entry;
    }

    // Top-bar volume (0..1). Changes sounds that are already playing too.
    function setVolume(v) {
        volume = v;
        for (const e of live) e.gain.gain.value = e.base * volume;
    }

    // Compress volume on/off. Only takes effect on the next sound that starts (Web Audio routing).
    function setCompress(v) {
        compress = v;
    }

    const api = { prepare, prepareGiven, attach, setVolume, setCompress, WAVE_BARS, clear, onEvict: null };
    window.PreviewLevel = api;
})();
