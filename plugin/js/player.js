// The player (stage, transport, scrub bar, J K L), the in / out marks and the player's save-as panel.
// app.js creates it once with the panel's helpers; `ui` holds the values both files change.
window.StockPlayer = function createPlayer(ctx) {
    const { api, $, ui, SITE_LABEL, state, cardTitle, groupFor, h, icon, fileUrl, fmtDuration, qualityText, toast, shapeText, applyFilter, showTag, itemByKey, toggleMute, applyVolume, startQuiet, playPlain, setVolumeFromUi, skipLeadingSilence, playFraction, hover, previewEls, trackPreview, unloadMedia, stream, videoStreams, videoStream, readyAhead, quickly, knownLevel, whenLevelled, levelLocalVideo, levelFor, measured, learnShape, waves, setPeaks, drawWave, fmtGain, lookUpFiles, stopHover, doAction, cancelDownload, downloadAll, openPlaylistView, playlistOpts, setCategory, findSimilar, hasSound, canConvert, openAddMenu, armDrag, SAVE_SUB, joinPath, openStarMenu, paintPlayerStar } = ctx;

    // ---------- player ----------
    let playerMedia = null;
    let playerRaf = 0;

    function openPlayer(key) {
        const idx = state.items.findIndex(i => i.key === key);
        if (idx < 0) return;
        stopHover();
        state.playerIndex = idx;
        $('#player').hidden = false;
        // A failed lookup (timeout, pause, dropped) isn't permanent: opening again tries the custom player again.
        state.items[idx].noVideoStream = false;
        state.items[idx].srcRetried = false;
        buildStage();
        paintPlayer();
        // Focus the player itself, not the X: Space would press the focused button and close the clip.
        $('#player .player-card').focus({ preventScroll: true });
        refreshLazyStage();
    }

    async function refreshLazyStage() {
        const item = state.items[state.playerIndex];
        if (!item || !item.lazy || item.localFile) return;
        if (await lookUpFiles(item) && state.items[state.playerIndex] === item) { buildStage(); paintPlayer(); }
    }

    function closePlayer() {
        cancelAnimationFrame(playerRaf);
        playerMedia = null;
        stopHover();
        for (const el of [...previewEls]) unloadMedia(el);
        ui.hoverQuietUntil = performance.now() + 400;
        $('#pStage').replaceChildren();
        $('#player').hidden = true;
        const key = state.items[state.playerIndex]?.key;
        state.playerIndex = -1;
        const card = key ? document.querySelector(`.card[data-key="${CSS.escape(key)}"]`) : null;
        if (card) {
            // Return focus for keyboard users, without painting a ring after a pointer close.
            card.classList.add('quiet-focus');
            card.addEventListener('blur', () => card.classList.remove('quiet-focus'), { once: true });
            card.focus({ preventScroll: true });
        }
    }

    function stepPlayer(d) {
        const n = state.playerIndex + d;
        if (n < 0 || n >= state.items.length) return;
        state.playerIndex = n;
        // Keep the card behind the player on screen so closing lands focus on a visible card.
        document.querySelector(`.card[data-key="${CSS.escape(state.items[n].key)}"]`)?.scrollIntoView({ block: 'nearest' });
        buildStage();
        paintPlayer();
        refreshLazyStage();
    }

    function buildStage() {
        cancelAnimationFrame(playerRaf);
        if (playerMedia) unloadMedia(playerMedia);
        const item = state.items[state.playerIndex];
        const stage = $('#pStage');
        const local = item.localFile ? fileUrl(item.localFile) : '';
        // YouTube videos play in the panel's own player from their small MP4 (like hovering), so in / out
        // can be marked; YouTube's player only when that link can't be had.
        const ytVideo = item.kind === 'video' && item.source === 'youtube' && !item.playlist;
        const embedded = item.kind !== 'image' && item.embed && !local && !item.playerSrc
            && (ytVideo ? item.noVideoStream : item.kind !== 'audio' || item.playlist || item.noStream);
        shuttleRate = 0;
        if (item.stillPreview && !local) {
            // Stickers: the animated picture on a checkerboard, so the see-through parts show.
            playerMedia = null;
            stage.className = 'stage sticker';
            stage.replaceChildren(h('img', { src: item.stillPreview, alt: item.title }));
            paintYtRow(item);
            return;
        }
        stage.className = 'stage' + (item.kind === 'audio' && !embedded ? ' audio' : '');
        if (embedded) {
            // YouTube before downloading (videos and sounds): their own player.
            playerMedia = null;
            stage.replaceChildren(h('iframe', {
                src: item.embed, class: 'yt-frame', title: item.title, allow: 'autoplay; encrypted-media; picture-in-picture', allowfullscreen: true,
                referrerpolicy: 'strict-origin-when-cross-origin',
            }), ytVideo ? h('div', { class: 'level-note muted small', text: 'Playing on YouTube: the panel’s own player could not get this video just now. Reopen it to try again.' }) : '');
        } else if (ytVideo && item.embed && !local && !item.playerSrc) {
            playerMedia = null;
            stage.replaceChildren(item.thumb ? h('img', { src: item.thumb, alt: item.title }) : '', h('div', { class: 'level-note muted small', text: 'Loading the preview…' }));
            (async () => {
                // One retry: the first ask can lose to a busy queue or a dropped lookup.
                const url = await quickly(videoStream(item, true), 12000) || await quickly(videoStream(item, true), 12000);
                if (url) item.playerSrc = url; else item.noVideoStream = true;
                if (state.items[state.playerIndex] === item && !$('#player').hidden) { buildStage(); }
            })();
        } else if (item.kind === 'video' && !local && !item.playerSrc && !item.previewLarge && !item.preview) {
            // A pasted link (yt-dlp): no preview before downloading, just its picture.
            playerMedia = null;
            stage.replaceChildren(item.thumb ? h('img', { src: item.thumb, alt: item.title }) : '', h('div', { class: 'level-note muted small', text: 'Download it (or press Add to timeline) to watch it here, or open it on the site.' }));
        } else if (item.kind === 'video') {
            const v = trackPreview(h('video', { src: local || item.playerSrc || item.previewLarge || item.preview, poster: item.thumb || '', autoplay: true, loop: true, playsinline: true }), () => playerMedia === v);
            playerMedia = v;
            playPlain(playerMedia);
            levelLocalVideo(item, v, !!local);
            playerMedia.addEventListener('loadedmetadata', () => learnShape(item, v.videoWidth, v.videoHeight));
            // Some sites' previews can't be seeked over https (seekable stays empty, e.g. Pixabay): play the cached file instead.
            if (!local && !item.playerSrc) v.addEventListener('loadedmetadata', async () => {
                if (v.seekable.length && v.seekable.end(0) > 0) return;
                const file = await api.previewFile(item.key, item.previewLarge ? 'previewLarge' : 'preview').catch(() => null);
                if (!file || playerMedia !== v) return;
                const t = v.currentTime, playing = !v.paused;
                v.addEventListener('loadedmetadata', () => { v.currentTime = t; if (playing) v.play().catch(() => {}); }, { once: true });
                v.src = fileUrl(file);
            }, { once: true });
            if (ytVideo && item.playerSrc && !local) {
                // An expired or refused link: look it up once more, else fall back to YouTube's player.
                v.addEventListener('error', () => {
                    if (playerMedia !== v) return;
                    if (item.srcRetried) item.noVideoStream = true;
                    item.srcRetried = true;
                    item.playerSrc = null;
                    videoStreams.delete(item.key);
                    buildStage();
                }, { once: true });
            }
            v.addEventListener('click', togglePlay);
            stage.replaceChildren(playerMedia, buildTransport(item, v, false)); applyVolume();
        } else if (item.kind === 'image') {
            playerMedia = null;
            stage.replaceChildren(h('img', { src: local || item.previewLarge || item.preview || item.thumb, alt: item.title }),
                item.previewNote ? h('div', { class: 'level-note muted small', text: item.previewNote }) : '');
        } else {
            const note = h('div', { class: 'level-note muted small' });
            const me = trackPreview(h('audio', { autoplay: true }), () => playerMedia === me);
            playerMedia = me;
            const which = item.localFile || item.ready ? 'local' : item.previewLarge ? 'previewLarge' : 'preview';
            (async () => {
                // Plays at once: files on disk levelled (quick), sites' previews plainly until measured.
                let level = (which === 'local' || readyAhead(item) || state.settings.compressVolume) ? await quickly(levelFor(item, which)) : knownLevel(item, which);
                let plain = local || item.previewLarge || item.preview;
                if (!level && !plain && item.ytdlp) {
                    note.textContent = 'Getting the audio…';
                    plain = await stream(item, true);
                    if (!plain && item.embed) { item.noStream = true; if (playerMedia === me) buildStage(); return; }
                    note.textContent = '';
                }
                if (playerMedia !== me) return; // moved on to another result meanwhile
                if (level) {
                    me.src = level.url;
                    window.PreviewLevel.attach(me, level.gainDb);
                    note.textContent = state.settings.levelPreviews === false ? 'Compress volume' : `Normalize: ${fmtGain(level.gainDb)}`;
                    if (level.peaks) setPeaks(item, level.peaks, true);
                } else if (plain) {
                    me.src = plain;
                    startQuiet(me);
                    playPlain(me);
                    whenLevelled(item, which, me);
                } else {
                    note.textContent = item.ytdlp ? 'Download it (or press Add to timeline) to hear it here, or open it on the site.' : 'No preview available.';
                }
                if (me.src) { skipLeadingSilence(me, item); me.play().catch(() => {}); }
            })();
            stage.replaceChildren(buildTransport(item, me, true), note); applyVolume();
        }
        paintYtRow(item);
        paintPlayerMarks(item);
    }

    // ---------- the player's transport: scrub bar, in / out, J K L ----------
    // In / out per clip (seconds, see js/marks.js), kept until the panel closes. dur: the clip's length
    // when it was marked, for cards whose site doesn't say how long they are.
    const marks = new Map();
    // J K L speed: > 0 forward (the media's own playbackRate), < 0 backward (stepped by the panel,
    // media can't play backward), 0 stopped / plain play.
    let shuttleRate = 0;
    let lastTick = 0;

    const markFps = item => (item.kind === 'video' ? item.fps || item.guessedFps || 0 : 0);
    const mediaDur = () => (playerMedia && Number.isFinite(playerMedia.duration) && playerMedia.duration) || current()?.duration || 0;
    const canMark = item => (item.kind === 'audio' || item.kind === 'video') && !item.playlist && !item.sticker && !item.gif && !item.texture;

    function buildTransport(item, media, isWave) {
        const canvas = h('canvas', { class: isWave ? 'wave' : 'thumbs' });
        const bar = h('div', { class: `scrub${isWave ? ' wave-box' : ''}` }, canvas,
            h('div', { class: 'mark-range', hidden: true }),
            h('div', { class: 'handle h-in unset', title: 'In (I) · drag to move it · double right-click to remove' }),
            h('div', { class: 'handle h-out unset', title: 'Out (O) · drag to move it · double right-click to remove' }),
            h('div', { class: 'playline' }));
        const chip = (which, label) => h('button', {
            class: 'mark-chip', type: 'button', 'data-mark': which, title: `Go to the ${label} point · double right-click to remove`,
            onclick: () => { const m = marks.get(item.key); if (m && m[which] != null) seekTo(m[which]); },
        });
        const el = h('div', { class: 'transport' }, bar,
            h('div', { class: 'tbar' },
                h('button', { class: 'btn icon tplay', type: 'button', 'aria-label': 'Play or pause (Space)', onclick: togglePlay }, icon('pause')),
                h('span', { class: 'tc' }),
                h('span', { class: 'speed' }),
                h('span', { class: 'pvol' },
                    h('button', { class: 'btn icon ghost', type: 'button', 'aria-label': 'Mute', title: 'Mute', onclick: toggleMute }, icon('volume')),
                    h('input', { id: 'pVolume', type: 'range', min: 0, max: 1, step: 0.01, value: String(state.settings.hoverVolume ?? 0.5), 'aria-label': 'Volume', oninput: e => setVolumeFromUi(Number(e.target.value)) })),
                h('span', { class: 'marks', title: 'Mark In / Out with I and O, or right-drag on the picture' }, chip('in', 'in'), chip('out', 'out'), h('span', { class: 'mark-len muted' }),
                    h('button', { class: 'btn ghost small', type: 'button', 'data-clear': '', title: 'Clear in and out (Alt+X)', onclick: () => setMark(item, null) }, 'Clear'))));

        // Two right-clicks within 400 ms on a handle or chip remove that one point.
        const clearOnDoubleRightClick = (target, which) => {
            let last = 0;
            target.addEventListener('contextmenu', e => {
                e.preventDefault();
                const now = performance.now();
                if (now - last < 400) { last = 0; setMark(item, Marks.clearOne(marks.get(item.key), which), mediaDur()); } else last = now;
            });
        };
        clearOnDoubleRightClick(bar.querySelector('.h-in'), 'in');
        clearOnDoubleRightClick(bar.querySelector('.h-out'), 'out');
        el.querySelectorAll('.mark-chip').forEach(c => clearOnDoubleRightClick(c, c.dataset.mark));

        // Drag on the bar: scrub. On a handle: move that mark. Shift-drag: mark the dragged range.
        const at = e => { const r = bar.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * mediaDur(); };
        let drag = null;
        bar.addEventListener('pointerdown', e => {
            if (e.button !== 0 || !mediaDur()) return;
            e.preventDefault();
            const handle = e.target.closest('.handle');
            if (handle) drag = { mode: handle.classList.contains('h-in') ? 'in' : 'out' };
            else if (e.shiftKey) drag = { mode: 'range', from: at(e) };
            else { drag = { mode: 'scrub', wasPlaying: !media.paused && shuttleRate >= 0 }; setShuttle(0); seekTo(at(e)); }
            bar.setPointerCapture(e.pointerId);
            bar.classList.add('dragging');
        });
        bar.addEventListener('pointermove', e => {
            if (!drag) return;
            const t = at(e);
            if (drag.mode === 'scrub') seekTo(t);
            else if (drag.mode === 'range') {
                if (Math.abs(t - drag.from) / mediaDur() * bar.clientWidth < 5) return;
                const fps = markFps(item);
                setMark(item, { in: Marks.snap(Math.min(t, drag.from), fps), out: Marks.snap(Math.max(t, drag.from), fps) }, mediaDur());
            } else moveMark(item, drag.mode, t);
        });
        const end = () => {
            if (!drag) return;
            if (drag.mode === 'scrub' && drag.wasPlaying) setShuttle(1);
            // A freshly marked range plays from its start.
            if (drag.mode === 'range' && marks.has(item.key)) { seekTo(marks.get(item.key).in); setShuttle(1); }
            drag = null;
            bar.classList.remove('dragging');
        };
        bar.addEventListener('pointerup', end);
        bar.addEventListener('pointercancel', end);

        media.addEventListener('loadedmetadata', () => paintMarks(item));
        for (const ev of ['play', 'pause', 'ratechange']) media.addEventListener(ev, paintSpeed);
        if (isWave) requestAnimationFrame(() => drawWave(canvas, waves.get(item.key) || null));
        else {
            media.addEventListener('loadedmetadata', () => drawThumbs(canvas, media), { once: true });
            watchFps(item, media);
        }
        lastTick = 0;
        playerRaf = requestAnimationFrame(tick);
        requestAnimationFrame(() => paintMarks(item));
        return el;
    }

    // The playhead and the clock every frame; backward shuttle steps the media back meanwhile.
    function tick(now) {
        const m = playerMedia;
        const el = $('#pStage .transport');
        if (m && el) {
            if (shuttleRate < 0 && lastTick) {
                const t = Math.max(0, m.currentTime + shuttleRate * (now - lastTick) / 1000);
                m.currentTime = t;
                if (t <= 0) setShuttle(0);
            }
            const dur = mediaDur();
            const fps = markFps(current() || {});
            el.querySelector('.playline').style.left = `${playFraction(m, dur) * 100}%`;
            el.querySelector('.tc').textContent = `${Marks.timecode(m.currentTime, fps)} / ${Marks.timecode(dur, fps)}`;
        }
        lastTick = now;
        playerRaf = requestAnimationFrame(tick);
    }

    function seekTo(t) {
        if (!playerMedia) return;
        const dur = mediaDur();
        playerMedia.currentTime = Math.max(0, dur ? Math.min(t, dur) : t);
    }

    function setShuttle(rate) {
        const m = playerMedia;
        if (!m) return;
        shuttleRate = rate < 0 ? rate : 0;
        if (rate > 0) { m.playbackRate = rate; m.play().catch(() => {}); } else { m.pause(); m.playbackRate = 1; }
        paintSpeed();
    }

    // The speed now, counting plain play (Space, autoplay) as 1×.
    const playRate = () => (shuttleRate < 0 ? shuttleRate : !playerMedia || playerMedia.paused ? 0 : playerMedia.playbackRate);

    function togglePlay() { if (playerMedia) setShuttle(playRate() > 0 ? 0 : 1); }

    function stepFrame(d) {
        if (!playerMedia) return;
        const item = current();
        const fps = markFps(item);
        setShuttle(0);
        seekTo(Marks.snap(playerMedia.currentTime + d / (fps || 30), fps));
    }

    function paintSpeed() {
        const el = $('#pStage .transport');
        if (!el) return;
        const rate = playRate();
        el.querySelector('.tplay use').setAttribute('href', rate > 0 ? '#i-pause' : '#i-play');
        el.querySelector('.speed').textContent = rate && rate !== 1 ? `${rate < 0 ? '◀' : '▶'} ${Math.abs(rate)}×` : '';
    }

    // Frame rate of a video from the frames it shows (sites rarely say), for frame steps and timecode.
    function watchFps(item, v) {
        if (item.fps || item.guessedFps || !v.requestVideoFrameCallback) return;
        const steps = [];
        let last = null;
        const onFrame = (_, meta) => {
            if (playerMedia !== v) return;
            if (last != null && v.playbackRate === 1) steps.push(meta.mediaTime - last);
            last = meta.mediaTime;
            if (steps.length < 20) { v.requestVideoFrameCallback(onFrame); return; }
            const fps = Marks.guessFps(steps);
            if (fps) { item.guessedFps = fps; paintMarks(item); }
        };
        v.requestVideoFrameCallback(onFrame);
    }

    // A row of frames along a video's bar, taken from a second, silent copy of the preview.
    async function drawThumbs(canvas, media) {
        const src = media.currentSrc || media.src;
        const w = canvas.clientWidth;
        const hgt = canvas.clientHeight;
        if (!src || !w || !hgt || !media.videoWidth) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(hgt * dpr);
        const g = canvas.getContext('2d');
        g.scale(dpr, dpr);
        const tw = hgt * (media.videoWidth / media.videoHeight);
        const n = Math.min(24, Math.ceil(w / tw));
        const v = h('video', { src, muted: true, preload: 'auto', playsinline: true });
        v.muted = true;
        try {
            await new Promise((res, rej) => { v.addEventListener('loadeddata', res, { once: true }); v.addEventListener('error', rej, { once: true }); });
            for (let i = 0; i < n; i++) {
                if (playerMedia !== media) break; // moved on
                v.currentTime = Math.min(v.duration - 0.05, ((i + 0.5) * tw / w) * v.duration);
                await new Promise(res => v.addEventListener('seeked', res, { once: true }));
                g.drawImage(v, i * tw, 0, tw, hgt);
            }
        } catch { /* no frames: the bar stays plain */ } finally {
            v.removeAttribute('src');
            v.load();
        }
    }

    // ---------- in / out marks ----------
    let prepTimer = null;
    function setMark(item, mark, dur) {
        if (Marks.isSet(mark)) marks.set(item.key, { in: mark.in, out: mark.out, dur: dur || marks.get(item.key)?.dur || item.duration || 0 });
        else marks.delete(item.key);
        paintMarks(item);
        // Make the trimmed copy for dragging while the user keeps working (an OS drag needs the file at drag start).
        clearTimeout(prepTimer);
        const part = item.ready && !item.playlist ? markPart(item) : null;
        if (part) prepTimer = setTimeout(() => api.prepareDrag(item.key, part, item.kind === 'audio' ? 'audio' : 'av').catch(() => {}), 300);
    }

    // I / O: the mark at time t (the player's or the hovering preview's playhead).
    function markAt(item, which, t, dur) {
        const fn = which === 'in' ? Marks.setIn : Marks.setOut;
        setMark(item, fn(marks.get(item.key), t, { dur, fps: markFps(item) }), dur);
    }

    // Dragging a handle: stops one frame short of the other mark instead of dropping it.
    function moveMark(item, which, t) {
        const m = marks.get(item.key) || {};
        const gap = 1 / (markFps(item) || 30);
        if (which === 'in' && m.out != null) t = Math.min(t, m.out - gap);
        if (which === 'out' && m.in != null) t = Math.max(t, m.in + gap);
        markAt(item, which, t, mediaDur());
    }

    // The part for "Add to timeline" / "Media Pool only": undefined (whole clip), { start, end }, or
    // null when the marks can't make one.
    function markPart(item) {
        const m = marks.get(item.key);
        return Marks.toPart(m, (m && m.dur) || item.duration || 0);
    }

    // opts with the clip's marked part added; null (said why, when loud) when its marks make none.
    function withPart(item, opts, loud = false) {
        const part = markPart(item);
        if (part === null) {
            if (loud) toast('Only an in point is marked and the clip’s length isn’t known yet: mark an out too (O), or clear the marks (Alt+X).', 'err');
            return null;
        }
        return part ? { ...(opts || {}), part } : opts;
    }

    function paintMarks(item) {
        if (!item) return;
        const card = document.querySelector(`.card[data-key="${CSS.escape(item.key)}"]`);
        if (card) paintCardMark(card, item);
        if (current() === item) paintPlayerMarks(item);
    }

    function paintPlayerMarks(item) {
        const el = $('#pStage .transport');
        if (!el) return;
        const dur = mediaDur();
        const m = marks.get(item.key) || {};
        const fps = markFps(item);
        const pct = t => `${dur ? Math.min(1, Math.max(0, t / dur)) * 100 : 0}%`;
        const inT = m.in ?? 0;
        const outT = m.out ?? dur;
        const set = Marks.isSet(m) && dur > 0;
        const hin = el.querySelector('.h-in');
        const hout = el.querySelector('.h-out');
        hin.style.left = pct(inT); hin.classList.toggle('unset', m.in == null);
        hout.style.left = pct(outT); hout.classList.toggle('unset', m.out == null);
        const range = el.querySelector('.mark-range');
        range.hidden = !set;
        if (set) { range.style.left = pct(inT); range.style.width = `calc(${pct(outT)} - ${pct(inT)})`; }
        el.querySelector('[data-mark=in]').textContent = `In ${m.in != null ? Marks.timecode(m.in, fps) : '–'}`;
        el.querySelector('[data-mark=out]').textContent = `Out ${m.out != null ? Marks.timecode(m.out, fps) : '–'}`;
        el.querySelector('.mark-len').textContent = set ? `${Marks.timecode(outT - inT, fps)} long` : '';
        el.querySelector('[data-clear]').disabled = !Marks.isSet(m);
    }

    // The marked part on a card: across its waveform (beside the cover, if any) or along the video's bottom.
    function paintCardMark(card, item) {
        const band = card.querySelector('.mark-band');
        if (!band) return;
        const m = marks.get(item.key);
        const dur = (m && m.dur) || item.duration || 0;
        if (!Marks.isSet(m) || !dur) { band.hidden = true; return; }
        const a = Math.max(0, (m.in ?? 0) / dur);
        const b = Math.min(1, (m.out ?? dur) / dur);
        const wave = item.kind === 'audio' && card.querySelector('canvas.wave');
        if (wave && wave.offsetWidth) {
            band.style.left = `${wave.offsetLeft + a * wave.offsetWidth}px`;
            band.style.width = `${(b - a) * wave.offsetWidth}px`;
        } else {
            band.style.left = `${a * 100}%`;
            band.style.width = `${(b - a) * 100}%`;
        }
        band.classList.toggle('on-wave', !!wave);
        band.hidden = false;
    }

    // Mark bindings work in the player or at the hovered preview's playhead.
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || e.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || document.querySelector('dialog[open]')) return;
        const act = Shortcuts.actionFor(e, state.settings, ['mark.in', 'mark.out', 'mark.clear']);
        if (!act) return;
        const clear = act === 'mark.clear';
        let item; let media;
        if (!$('#player').hidden) { item = current(); media = playerMedia; }
        else {
            // Right after the player closes no preview runs yet: Alt+X still clears the card under the pointer.
            const card = hover.card || document.querySelector('.card:hover');
            if (card) { item = itemByKey(card.dataset.key); media = hover.card === card ? hover.audio || hover.video : null; }
        }
        if (!item || !canMark(item)) return;
        e.preventDefault();
        if (clear) { setMark(item, null); return; }
        const dur = media && Number.isFinite(media.duration) ? media.duration : 0;
        if (!media || !dur) {
            if (!$('#player').hidden) toast('In / out need the preview playing here: download it first, or open it once the preview loads.');
            return;
        }
        markAt(item, act === 'mark.in' ? 'in' : 'out', media.currentTime, dur);
    });

    // yt-dlp downloads (YouTube, pasted links): per-clip download choice, reset for each clip.
    function paintYtRow(item) {
        const yt = !!item.ytdlp;
        $('#pYt').hidden = !yt;
        if (yt) {
            const audioOnly = item.kind === 'audio' || (item.source === 'link' && !item.hasVideo && !item.playlist);
            $('#pYtMode').value = audioOnly ? 'audio' : state.settings.youtubeMode || 'av';
            $('#pYtMode').disabled = audioOnly;
        }
        paintSaveAs(item);
    }

    // "Save as: sound effect / music": for sounds, and audio-only downloads of videos and playlists.
    function paintSaveAs(item) {
        const audio = item.kind === 'audio' || (item.ytdlp && $('#pYtMode').value === 'audio');
        $('#pSaveAsRow').hidden = !audio || item.texture;
        $('#pSaveAs').value = item.category === 'music' ? 'music' : 'sfx';
    }
    $('#pYtMode').addEventListener('change', () => { const item = current(); if (item) paintSaveAs(item); });
    $('#pSaveAs').addEventListener('change', () => {
        const item = current();
        if (!item) return;
        // A playlist isn't a library entry: its choice is used when "Download all" runs.
        if (item.playlist) { item.category = $('#pSaveAs').value; paintPlayer(); return; }
        setCategory(item, $('#pSaveAs').value);
    });

    // The choices in the open player for this item: the yt-dlp version (the part comes from its in / out
    // marks, see doAction). Nothing when the player isn't showing it (Settings decide).
    function playerOpts(item) {
        if (!item || state.items[state.playerIndex] !== item || $('#player').hidden) return undefined;
        const opts = {};
        if (item.ytdlp) opts.mode = $('#pYtMode').value;
        return opts;
    }

    function playerAction(act) {
        const item = current();
        const opts = playerOpts(item);
        if (opts === null) return;
        doAction(act, item.key, opts);
    }

    function paintPlayer() {
        const item = state.items[state.playerIndex];
        if (!item) return;
        $('#pTitle').replaceChildren(
            item.kind === 'audio' && item.thumbIsArt && item.thumb ? h('img', { class: 'p-cover', src: item.thumb, alt: '' }) : '',
            h('span', { text: cardTitle(item) }));
        const by = $('#pByline');
        by.replaceChildren('by ');
        by.append(item.authorUrl ? h('a', { text: item.author || 'unknown', onclick: () => api.openExternal(item.authorUrl) }) : (item.author || 'unknown'));
        by.append(` on ${SITE_LABEL[item.source]}`);

        const typeLong = item.playlist ? `Playlist${item.playlist.count ? ` · ${item.playlist.count} videos` : ''}` : item.texture ? 'Texture' : item.gif ? (item.sticker ? 'Sticker (see-through background)' : 'GIF (downloads as MP4)') : { video: 'Video', image: 'Image', audio: item.category === 'music' ? 'Music' : 'Sound effect' }[item.kind];
        const typeShort = item.playlist ? 'Playlist' : item.texture ? 'Texture' : item.gif ? (item.sticker ? 'Sticker' : 'GIF') : typeLong;
        const shape = item.kind === 'video' ? (shapeText(item.width, item.height) || 'shown once the video loads') : '';
        const size = item.width && item.height && !item.sizeIsShape ? `${item.width} × ${item.height}` : '';
        const group = groupFor(item);
        const chips = [
            group?.ai ? ['Grouped by AI', 'Organization assigned by AI'] : group?.mine ? ['Edited by you', 'Organization edited by you'] : null,
            [typeShort, typeLong],
            item.ai || item.aiGenerated ? ['AI', item.ai ? 'Everything on this site is AI-generated' : 'Tagged or titled as AI-generated', 'ai'] : null,
            item.duration ? [StockDuration.roughDuration(item.duration), `Length ${fmtDuration(item.duration, item.kind)}`, '', item.duration < 30 ? ['maxLength', 30] : item.duration < 90 ? ['maxLength', 120] : null] : null,
            shape ? [shape, 'Shape', '', item.width && item.height ? ['orientation', item.width > item.height * 1.05 ? 'landscape' : item.height > item.width * 1.05 ? 'portrait' : 'square'] : null] : null,
            size ? [size, 'Size in pixels'] : null,
            ['720p', '1080p', '4k'].includes(item.downloaded) ? [qualityText(item.downloaded), 'Quality of your downloaded copy', '', ['minQuality', item.downloaded]] : null,
            item.license ? [item.license, 'License'] : null,
            [item.credit ? 'Credit needed' : 'No credit needed', item.credit ? 'Credit the author' : 'No credit needed', item.credit ? 'warn' : 'ok', item.credit ? null : ['cc0Only', true]],
        ].filter(Boolean);
        $('#pChips').replaceChildren(...chips.map(([text, title, tone, f]) => f
            ? h('button', { class: `chip act${tone ? ` ${tone}` : ''}`, type: 'button', title: `${title}: click to show more like this`, text, onclick: () => { closePlayer(); applyFilter(f[0], f[1]); } })
            : h('span', { class: `chip${tone ? ` ${tone}` : ''}`, title, text })));

        $('#pChips').append(...(item.aiTags || []).map(t => h('button', { class: `chip act${t.franchise ? ' franchise' : t.ai ? ' ai' : ''}`, type: 'button', title: `Show everything tagged “${t.name}”`, text: t.name, onclick: () => { closePlayer(); showTag(t.name, item); } })));

        const dot = h('span', { class: `status-dot ${item.downloaded ? 'on' : 'off'}` });
        const rows = [
            item.show ? ['Show', `${item.show} · season ${item.season}${item.episode != null ? `, episode ${item.episode}` : ''}${item.epTitle ? ` · ${item.epTitle}` : ''}`] : null,
            item.summary ? ['About', h('span', { class: 'about' }, item.summary), item.attribution ? h('a', { text: `from ${item.attribution.label}`, onclick: () => api.openExternal(item.infoUrl || item.attribution.url) }) : 'from TVmaze'] : null,
            item.playlist ? ['Saved to', `${playlistFolder(item)}\${item.title}`, 'tracks you already have are skipped']
                : ['Library', h('span', {}, dot, item.downloaded === 'your file' ? 'Found in your folder, will be used' : item.downloaded ? `Downloaded (${qualityText(item.downloaded)}), will be reused` : 'Not downloaded yet')],
            state.resolve.connected && !item.playlist ? ['This project', item.inProject ? 'Already in the Media Pool' : 'Not in the Media Pool yet'] : null,
        ].filter(Boolean);
        $('#pFacts').replaceChildren(...rows.flatMap(([k, v, note]) => [
            h('dt', { text: k }),
            h('dd', {}, v, note ? h('span', { class: 'muted' }, ' · ', note) : null),
        ]));
        const about = $('#pFacts .about');
        if (about && item.summary.length > 280) {
            about.classList.add('clamp');
            about.after(h('button', { class: 'link', text: ' More', onclick: e => { e.currentTarget.remove(); about.classList.remove('clamp'); } }));
        }

        const pl = !!item.playlist;
        for (const id of ['#pAdd', '#pImport', '#pDownload', '#pFolder', '#pDrag', '#pSimilar']) $(id).hidden = pl;
        $('#pDownloadAll').hidden = !pl;
        $('#pOpenList').hidden = !pl;
        $('#pDownloadAll').disabled = state.busy.has(item.key);
        $('#pAdd').disabled = !state.resolve.connected;
        $('#pAdd').title = !state.resolve.connected ? 'Open this panel from Resolve to add to the timeline' : canConvert(item) || hasSound(item) ? 'Right-click for more options: convert, only video or only audio' : '';
        $('#pImport').disabled = !state.resolve.connected;
        $('#pDownload').disabled = !!item.downloaded && item.source !== 'youtube';
        $('#pDownload').hidden = pl || item.source === 'folders';
        $('#pDownload').lastChild.textContent = item.downloaded ? 'In library' : 'Download';
        // Show file only makes sense for a file that is actually on this PC.
        $('#pFolder').hidden = !(item.localFile || item.source === 'folders' || item.downloaded);
        $('#pPage').disabled = !item.pageUrl;
        $('#pPrev').disabled = state.playerIndex <= 0;
        $('#pNext').disabled = state.playerIndex >= state.items.length - 1;
        const busy = state.busy.has(item.key);
        $('#pProgress').hidden = !busy;
        $('#pCancel').hidden = !busy;
        const f = state.busy.get(item.key);
        $('#pProgress').firstChild.style.width = f != null ? `${Math.round(f * 100)}%` : '35%';
        $('#pDrag').querySelector('span').textContent = item.ready ? 'Drag into Resolve' : item.downloaded ? 'Drag into Resolve (prepares the file first)' : 'Drag into Resolve (downloads first)';
        $('#pPage').lastChild.textContent = item.source === 'youtube' || /youtube\.com/.test(item.pageUrl || '') ? 'Open on YouTube' : 'Open on site';
        paintPlayerStar(item);
    }

    // Where a playlist's folder goes, for the player's facts (the main process decides for real).
    function playlistFolder(item) {
        const s = state.settings;
        const group = $('#pYtMode').value === 'audio' || item.kind === 'audio' ? (item.category === 'music' ? 'music' : 'sfx') : 'video';
        return (s.saveDirs || {})[group] || joinPath(s.libraryDir || '', SAVE_SUB[group]);
    }

    const current = () => state.items[state.playerIndex];
    $('#pClose').addEventListener('click', closePlayer);
    $('#pKeysBtn').addEventListener('click', () => { $('#pKeys').hidden = !$('#pKeys').hidden; });
    $('#pMore').addEventListener('click', e => { if (e.target.closest('.more-pop button, .more-pop select') && !e.target.closest('select')) $('#pMore').open = false; });
    document.addEventListener('click', e => { const m = $('#pMore'); if (m.open && !m.contains(e.target)) m.open = false; });
    $('#pCancel').addEventListener('click', () => { const it = current(); if (it) cancelDownload(it.key); });
    $('#player').addEventListener('click', e => { if (e.target.id === 'player') closePlayer(); });
    $('#pPrev').addEventListener('click', () => stepPlayer(-1));
    $('#pNext').addEventListener('click', () => stepPlayer(1));

    // Right-click drag across the player's picture sets In and Out. On a hover preview the same
    // gesture needs Alt held (see the grid's pointer handlers).
    let playerRangeDrag = null;
    const playerTimeAt = e => {
        const r = $('#pStage').getBoundingClientRect();
        if (!r.width) return 0;
        return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * mediaDur();
    };
    $('#pStage').addEventListener('pointerdown', e => {
        if (e.button !== 2) return;
        const item = current();
        if (!item || !canMark(item) || !mediaDur()) return;
        e.preventDefault();
        playerRangeDrag = { item, from: playerTimeAt(e), pointerId: e.pointerId };
        $('#pStage').setPointerCapture(e.pointerId);
        $('#pStage').classList.add('marking');
    });
    $('#pStage').addEventListener('pointermove', e => {
        if (!playerRangeDrag) return;
        const { item, from } = playerRangeDrag;
        const t = playerTimeAt(e);
        const fps = markFps(item);
        setMark(item, { in: Marks.snap(Math.min(t, from), fps), out: Marks.snap(Math.max(t, from), fps) }, mediaDur());
    });
    function endPlayerRange() {
        if (!playerRangeDrag) return;
        const { item, pointerId } = playerRangeDrag;
        ui.markMenuBlockUntil = performance.now() + 500;
        if ($('#pStage').hasPointerCapture?.(pointerId)) $('#pStage').releasePointerCapture(pointerId);
        playerRangeDrag = null;
        $('#pStage').classList.remove('marking');
        const m = marks.get(item.key);
        if (m) seekTo(m.in);
    }
    $('#pStage').addEventListener('pointerup', endPlayerRange);
    $('#pStage').addEventListener('pointercancel', endPlayerRange);
    $('#pStage').addEventListener('contextmenu', e => e.preventDefault());
    $('#pAdd').addEventListener('click', () => playerAction('add'));
    $('#pAdd').addEventListener('contextmenu', e => {
        const item = current();
        if (!item || !canConvert(item) || $('#pAdd').disabled) return;
        e.preventDefault();
        openAddMenu(e, item, () => { const o = playerOpts(item); return o === null ? null : o || {}; });
    });
    $('#pSimilar').addEventListener('click', () => { const item = current(); if (item) findSimilar(item); });
    $('#pImport').addEventListener('click', () => playerAction('import'));
    $('#pDownload').addEventListener('click', () => playerAction('download'));
    $('#pOpenList').addEventListener('click', () => { const item = current(); if (item) openPlaylistView(item.key); });
    $('#pDownloadAll').addEventListener('click', () => { const item = current(); if (item) downloadAll(item.key, playlistOpts(item)); });
    $('#pFolder').addEventListener('click', () => api.showInFolder(current().key).catch(e => toast(e.message, 'err')));
    $('#pPage').addEventListener('click', () => api.openExternal(current().pageUrl));
    $('#pStar').addEventListener('click', e => { const item = current(); if (item) openStarMenu(e, item); });
    $('#pDrag').addEventListener('pointerdown', e => armDrag(e, $('#pDrag'), current));

    const PLAYER_ACTS = ['player.play', 'player.back', 'player.pause', 'player.fwd', 'player.start', 'player.end', 'player.previous', 'player.next', 'player.frameBack', 'player.frameForward', 'search.focus'];
    const PLAYER_SHUTTLE = { 'player.back': 'j', 'player.pause': 'k', 'player.fwd': 'l' };
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || $('#player').hidden || document.querySelector('dialog[open]') || e.target.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
        if (e.key === 'Escape') { closePlayer(); return; }
        const act = Shortcuts.actionFor(e, state.settings, PLAYER_ACTS);
        if (!act) return;
        if (act === 'search.focus') { e.preventDefault(); $('#q').focus(); }
        else if (act === 'player.previous' || act === 'player.next') { e.preventDefault(); stepPlayer(act === 'player.next' ? 1 : -1); }
        else if (act === 'player.frameBack' || act === 'player.frameForward') {
            e.preventDefault();
            const direction = act === 'player.frameForward' ? 1 : -1;
            if (playerMedia) stepFrame(direction); else stepPlayer(direction);
        } else if (!playerMedia) return;
        else if (act === 'player.back' || act === 'player.pause' || act === 'player.fwd') { e.preventDefault(); setShuttle(Marks.shuttle(playRate(), PLAYER_SHUTTLE[act])); }
        else if (act === 'player.start') { e.preventDefault(); seekTo(0); }
        else if (act === 'player.end') { e.preventDefault(); seekTo(mediaDur()); }
        else if (act === 'player.play' && (e.target.tagName !== 'BUTTON' || e.target.id === 'pClose')) { e.preventDefault(); togglePlay(); }
    });

    return { openPlayer, closePlayer, marks, markFps, canMark, setMark, withPart, paintCardMark, playerOpts, paintPlayer, media: () => playerMedia, rangeDragging: () => !!playerRangeDrag };
};
