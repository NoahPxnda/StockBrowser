// The player (stage, transport, scrub bar, J K L), the in / out marks and the player's save-as panel.
// app.js creates it once with the panel's helpers; `ui` holds the values both files change.
window.StockPlayer = function createPlayer(ctx) {
    const { playerTotal, cardPart, paintSwap, api, $, ui, SITE_LABEL, state, previewsOff, cardTitle, groupFor, h, icon, fileUrl, fmtDuration, qualityText, toast, shapeText, applyFilter, showTag, itemByKey, toggleMute, applyVolume, startQuiet, playPlain, setVolumeFromUi, skipLeadingSilence, playFraction, hover, previewEls, trackPreview, unloadMedia, stream, videoStreams, videoStream, readyAhead, quickly, knownLevel, whenLevelled, levelLocalVideo, levelFor, measured, learnShape, waves, setPeaks, drawWave, fmtGain, lookUpFiles, stopHover, doAction, cancelDownload, downloadAll, openPlaylistView, playlistOpts, setCategory, findSimilar, hasSound, canConvert, openAddMenu, trackMode, SAVE_SUB, joinPath } = ctx;

    // ---------- player ----------
    let playerMedia = null;
    let playerRaf = 0;
    let autoplayPreview = true;
    const items = () => state.playerItems || state.items;
    function playerResult(key) {
        const match = `[data-key="${CSS.escape(key)}"]`;
        if (state.site === 'disk' && !state.playerItems) {
            const row = document.querySelector(`#diskTop .fr.file${match}`);
            if (row?.getClientRects().length) return row;
        }
        const card = document.querySelector(`${state.playerItems ? '#albumPanel ' : ''}.card${match}`);
        return card?.getClientRects().length ? card : null;
    }

    // Keep Tab and programmatic focus out of the covered panel. Menus and dialogs remain usable.
    function showPlayer(open) {
        $('#player').hidden = !open;
        for (const selector of ['header.top', '#resultsBar', '#noticeSlot', '#collBar', '#listBar', '#mainRow', '#statusBar', '#basket']) {
            $(selector).inert = open;
        }
    }

    function openPlayer(key, queue = null, linkFocus = null) {
        if (state.editing) return; // no playing or marking in Edit library
        const idx = (queue || state.items).findIndex(i => i.key === key);
        if (idx < 0) return;
        stopHover();
        state.playerItems = queue;
        state.playerIndex = idx;
        ui.playerSession = { linkFocus };
        autoplayPreview = true;
        showPlayer(true);
        // A failed lookup (timeout, pause, dropped) isn't permanent: opening again tries the custom player again.
        items()[idx].noVideoStream = false;
        items()[idx].srcRetried = false;
        buildStage();
        paintPlayer();
        // Focus the player itself, not the X: Space would press the focused button and close the clip.
        $('#player .pop').focus({ preventScroll: true });
        refreshLazyStage();
    }

    async function refreshLazyStage() {
        const item = current();
        if (!item || !item.lazy || item.localFile || (item.kind !== 'image' && state.settings.noPreview?.includes(item.source))) return;
        if (await lookUpFiles(item) && current() === item) { buildStage(); paintPlayer(); }
    }

    function closePlayer() {
        cancelAnimationFrame(playerRaf);
        playerMedia = null;
        stopHover();
        for (const el of [...previewEls]) unloadMedia(el);
        ui.hoverQuietUntil = performance.now() + 400;
        $('#pStage').replaceChildren();
        $('#pTransport').replaceChildren();
        showPlayer(false);
        const key = current()?.key;
        const result = ui.playerSession?.linkFocus || (key ? playerResult(key) : null);
        state.playerIndex = -1;
        ui.playerSession = null;
        state.playerItems = null;
        if (result) {
            // Return focus for keyboard users, without painting a ring after a pointer close.
            result.focus({ preventScroll: true });
            if (!result.matches(':focus-visible')) {
                result.classList.add('quiet-focus');
                result.addEventListener('blur', () => result.classList.remove('quiet-focus'), { once: true });
            }
        }
    }

    function stepPlayer(d) {
        const n = state.playerIndex + d;
        if (n < 0 || n >= items().length) return;
        state.playerIndex = n;
        ui.playerSession = {};
        autoplayPreview = true;
        // Keep the current row or card on screen for focus on close.
        playerResult(items()[n].key)?.scrollIntoView({ block: 'nearest' });
        buildStage();
        paintPlayer();
        refreshLazyStage();
    }

    function buildStage() {
        cancelAnimationFrame(playerRaf);
        $('#pTransport').replaceChildren();
        if (playerMedia) unloadMedia(playerMedia);
        const item = current();
        const stage = $('#pStage');
        const session = ui.playerSession;
        const file = item.localFile || session?.resolvedFile;
        const local = file ? fileUrl(file) : '';
        // YouTube videos play in the panel's own player from their small MP4 (like hovering), so in / out
        // can be marked; YouTube's player only when that link can't be had.
        const ytVideo = item.kind === 'video' && item.source === 'youtube' && !item.playlist;
        // A fresh download gets its path on the next search. Until then resolve it locally
        // before considering an embed or a stream, even if the file has since disappeared.
        const localOnly = item.kind !== 'image' && !local && state.settings.noPreview?.includes(item.source);
        if (localOnly && !previewsOff(item) && session.resolvedFile === undefined) {
            playerMedia = null;
            stage.replaceChildren(item.thumb ? h('img', { src: item.thumb, alt: item.title }) : '');
            api.previewFile(item.key, 'local').catch(() => null).then(path => {
                if (session !== ui.playerSession || current() !== item) return;
                session.resolvedFile = path || null;
                buildStage();
            });
            return;
        }
        const direct = !!session?.linkFocus;
        const embedded = item.kind !== 'image' && item.embed && !local && !item.playerSrc
            && (ytVideo ? item.noVideoStream : item.kind !== 'audio' || item.playlist || item.noStream);
        shuttleRate = 0;
        const gifFile = /\.gif$/i.test(local) ? local : '';
        // Audio: a waveform stage instead of the 16:9 picture; the pop-up keeps one height for every sound.
        $('#player .pop').classList.toggle('audio', !(item.stillPreview && !local) && !gifFile && item.kind === 'audio' && !embedded);
        if (gifFile || (item.stillPreview && !local)) {
            // Stickers: the animated picture on a checkerboard, so the see-through parts show.
            playerMedia = null;
            stage.className = gifFile && !item.sticker ? 'stage' : 'stage sticker';
            stage.replaceChildren(h('img', { src: gifFile || item.stillPreview, alt: item.title }));
            paintYtRow(item);
            return;
        }
        stage.className = 'stage' + (item.kind === 'audio' && !embedded ? ' audio' : '');
        // This site's previews are off: only its picture. In / out still work, from the length the site gives.
        if (item.kind !== 'image' && !local && (localOnly || previewsOff(item))) {
            playerMedia = null;
            stage.replaceChildren(item.thumb ? h('img', { src: item.thumb, alt: item.title }) : '',
                ...(canMark(item) && item.duration ? buildTransport(item, null, false) : []));
            paintYtRow(item);
            paintPlayerMarks(item);
            return;
        }
        if (embedded) {
            // YouTube before downloading (videos and sounds): their own player.
            playerMedia = null;
            const url = new URL(item.embed);
            url.searchParams.set('enablejsapi', '1');
            if (!autoplayPreview) url.searchParams.set('autoplay', '0');
            const frame = h('iframe', {
                src: url.href, class: 'yt-frame', title: item.title, allow: 'autoplay; encrypted-media; picture-in-picture', allowfullscreen: true,
                referrerpolicy: 'strict-origin-when-cross-origin',
            });
            frame.addEventListener('load', () => { if (!autoplayPreview) pauseEmbeddedPreview(frame); }, { once: true });
            stage.replaceChildren(frame, ytVideo ? h('div', { class: 'level-note muted small', text: 'Playing on YouTube: the panel’s own player could not get this video just now. Reopen it to try again.' }) : '');
        } else if (!local && !item.playerSrc && !item.noVideoStream &&
            ((ytVideo && item.embed) || (direct && item.ytdlp && !item.preview && !item.previewLarge))) {
            playerMedia = null;
            stage.replaceChildren(item.thumb ? h('img', { src: item.thumb, alt: item.title }) : '', h('div', { class: 'level-note muted small', text: 'Loading the preview…' }));
            (async () => {
                // One retry: the first ask can lose to a busy queue or a dropped lookup.
                const url = await quickly(videoStream(item, true), 12000) || (session === ui.playerSession && await quickly(videoStream(item, true), 12000));
                if (session !== ui.playerSession || current() !== item) return;
                if (url) item.playerSrc = url; else item.noVideoStream = true;
                if (current() === item && !$('#player').hidden) { buildStage(); }
            })();
        } else if (item.kind === 'video' && !local && !item.playerSrc && (item.noVideoStream || (!item.previewLarge && !item.preview))) {
            // A pasted link (yt-dlp): no preview before downloading, just its picture.
            playerMedia = null;
            stage.replaceChildren(item.thumb ? h('img', { src: item.thumb, alt: item.title }) : '', h('div', { class: 'level-note muted small', text: 'Download it (or press Add to timeline) to watch it here, or open it on the site.' }));
        } else if (item.kind === 'video') {
            const v = trackPreview(h('video', { src: local || item.playerSrc || item.previewLarge || item.preview, poster: item.thumb || '', autoplay: autoplayPreview, loop: true, playsinline: true }), () => playerMedia === v);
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
                v.addEventListener('loadedmetadata', () => { v.currentTime = t; if (playing && autoplayPreview) v.play().catch(() => {}); }, { once: true });
                v.src = fileUrl(file);
            }, { once: true });
            if ((ytVideo || direct) && item.playerSrc && !local) {
                // An expired or refused link: look it up once more, else fall back to YouTube's player.
                v.addEventListener('error', () => {
                    if (playerMedia !== v) return;
                    if (item.srcRetried) item.noVideoStream = true;
                    item.srcRetried = true;
                    item.playerSrc = null;
                    videoStreams.delete(item.key);
                    buildStage();
                }, { once: true });
            } else if (direct && !local) {
                v.addEventListener('error', () => {
                    if (playerMedia !== v) return;
                    item.noVideoStream = true;
                    buildStage();
                }, { once: true });
            }
            v.addEventListener('click', togglePlay);
            stage.replaceChildren(playerMedia, ...buildTransport(item, v, false));
        } else if (item.kind === 'image') {
            playerMedia = null;
            if (!local) stage.classList.add(`src-${item.source}`); // a site's render may need its own shape
            stage.replaceChildren(h('img', { src: local || item.previewLarge || item.preview || item.thumb, alt: item.title }),
                item.previewNote ? h('div', { class: 'level-note muted small', text: item.previewNote }) : '');
        } else {
            const note = h('div', { class: 'level-note muted small' });
            const me = trackPreview(h('audio', { autoplay: autoplayPreview }), () => playerMedia === me);
            playerMedia = me;
            const which = item.localFile || (item.ready && !/@\d/.test(item.downloaded)) ? 'local' : item.previewLarge ? 'previewLarge' : 'preview';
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
                if (me.src) {
                    skipLeadingSilence(me, item);
                    if (autoplayPreview) me.play().catch(() => {});
                }
            })();
            stage.replaceChildren(...buildTransport(item, me, true), note);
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

    // Inline icons of the transport row (the board's own shapes; play and pause swap in one button).
    const svgIcon = (size, inner, attrs = '') => {
        const t = document.createElement('template');
        t.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 16 16" aria-hidden="true" ${attrs}>${inner}</svg>`;
        return t.content.firstChild;
    };
    const ICON_BACK = () => svgIcon(15, '<path d="M12 2.5L2 8l10 5.5z" fill="currentColor"/>');
    const ICON_FWD = () => svgIcon(15, '<path d="M4 2.5l10 5.5-10 5.5z" fill="currentColor"/>');
    const ICON_PLAY = () => svgIcon(13, '<path d="M4 2.5l10 5.5-10 5.5z" fill="currentColor"/>');
    const ICON_PAUSE = () => svgIcon(13, '<rect x="3" y="2.5" width="3.5" height="11" rx="1"/><rect x="9.5" y="2.5" width="3.5" height="11" rx="1"/>', 'fill="currentColor"');

    // The playback line on the stage (sound: over the waveform) and the transport row under it. Returns what goes on the stage.
    function buildTransport(item, media, isWave) {
        const canvas = isWave ? h('canvas', { class: 'wave' }) : null;
        const line = h('div', { class: 'pline' },
            h('i', { class: 'fill' }),
            h('div', { class: 'rg mark-range', hidden: true }),
            h('div', { class: 'handle h-in unset', title: 'In (I) · drag to move it · double right-click to remove' }),
            h('div', { class: 'handle h-out unset', title: 'Out (O) · drag to move it · double right-click to remove' }),
            h('div', { class: 'ph playline' }));
        const mark = (which, label) => h('button', {
            class: 'mk', type: 'button', 'data-mark': which, title: `Go to the ${label.toLowerCase()} point · double right-click to remove`,
            onclick: () => { const m = marks.get(item.key); if (m && m[which] != null) seekTo(m[which]); },
        }, h('span', { class: 't3', text: label }), ' ', h('span', { class: 'acc', text: '–' }));
        const row = [
            h('button', { class: 'ib tj', type: 'button', title: 'Play backward (J)', 'aria-label': 'Play backward, J', onclick: () => setShuttle(Marks.shuttle(playRate(), 'j')) }, ICON_BACK()),
            h('button', { class: 'ib tplay', type: 'button', onclick: togglePlay }),
            h('button', { class: 'ib tl', type: 'button', title: 'Play forward (L)', 'aria-label': 'Play forward, L', onclick: () => setShuttle(Marks.shuttle(playRate(), 'l')) }, ICON_FWD()),
            h('span', { class: 'tc mono' }, h('span', { class: 'now' }), h('span', { class: 't3 dur' })),
            h('span', { class: 'speed mono' }),
            h('span', { class: 'pvol', role: 'group', 'aria-label': 'Volume' },
                h('button', { class: 'ib', type: 'button', 'aria-label': 'Mute, M', title: 'Mute (M)', onclick: toggleMute }, icon('volume')),
                h('input', { id: 'pVolume', class: 'rng', type: 'range', min: 0, max: 1, step: 0.01, value: String(state.settings.hoverVolume ?? 0.5), 'aria-label': 'Volume', oninput: e => setVolumeFromUi(Number(e.target.value)) }),
                h('span', { class: 'mono t3 pv-n' })),
            h('span', { class: 'grow' }),
            h('span', { class: 'marks mono', title: 'Mark In / Out with I and O, or right-drag on the picture' }, mark('in', 'In'), mark('out', 'Out')),
            h('button', { class: 'btn ghost sm', type: 'button', 'data-clear': '', title: 'Clear in and out (Alt+X)', onclick: () => setMark(item, null) }, 'Clear'),
        ];
        // No media (previews off): just the length and the marks.
        $('#pTransport').replaceChildren(...(media ? row : [h('span', { class: 'tc mono t3', text: Marks.timecode(item.duration) }), ...row.slice(-3)]));
        applyVolume();

        // Two right-clicks within 400 ms on a handle or readout value remove that one point.
        const clearOnDoubleRightClick = (target, which) => {
            let last = 0;
            target.addEventListener('contextmenu', e => {
                e.preventDefault();
                const now = performance.now();
                if (now - last < 400) { last = 0; setMark(item, Marks.clearOne(marks.get(item.key), which), mediaDur()); } else last = now;
            });
        };
        clearOnDoubleRightClick(line.querySelector('.h-in'), 'in');
        clearOnDoubleRightClick(line.querySelector('.h-out'), 'out');
        $('#pTransport').querySelectorAll('.mk').forEach(c => clearOnDoubleRightClick(c, c.dataset.mark));

        // Drag on the line: scrub. On a handle: move that mark. Shift-drag: mark the dragged range.
        const bar = line;
        const at = e => { const r = bar.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * mediaDur(); };
        let drag = null;
        bar.addEventListener('pointerdown', e => {
            if (e.button !== 0 || !mediaDur()) return;
            e.preventDefault();
            const handle = e.target.closest('.handle');
            if (handle) drag = { mode: handle.classList.contains('h-in') ? 'in' : 'out' };
            else if (e.shiftKey || !media) drag = { mode: 'range', from: at(e) };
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

        if (!media) { line.querySelector('.ph').remove(); return [line]; }
        media.addEventListener('loadedmetadata', () => paintMarks(item));
        for (const ev of ['play', 'pause', 'ratechange']) media.addEventListener(ev, paintSpeed);
        paintSpeed();
        if (isWave) requestAnimationFrame(() => drawWave(canvas, waves.get(item.key) || null));
        else watchFps(item, media);
        lastTick = 0;
        playerRaf = requestAnimationFrame(tick);
        requestAnimationFrame(() => paintMarks(item));
        return isWave ? [canvas, line] : [line];
    }

    // The playhead and the clock every frame; backward shuttle steps the media back meanwhile.
    let tickNodes = null, tickSig = ''; // the nodes the frame writes, and what was drawn last (a paused player draws nothing new)
    function tick(now) {
        const m = playerMedia;
        if (!tickNodes || !tickNodes.line.isConnected) {
            const line = $('#pStage .pline'), row = $('#pTransport');
            tickNodes = line && row ? { line, fill: line.querySelector('.fill'), ph: line.querySelector('.ph'), now: row.querySelector('.tc .now'), dur: row.querySelector('.tc .dur') } : null;
            tickSig = '';
        }
        if (m && tickNodes) {
            if (shuttleRate < 0 && lastTick) {
                const t = Math.max(0, m.currentTime + shuttleRate * (now - lastTick) / 1000);
                m.currentTime = t;
                if (t <= 0) setShuttle(0);
            }
            const dur = mediaDur(), item = current(), mk = (item && marks.get(item.key)) || {};
            const sig = `${m.currentTime}|${dur}|${mk.in}|${mk.out}|${item && waves.get(item.key)?.length}|${window.innerWidth}`;
            if (sig !== tickSig) { // paused, not shuttling and nothing dragged: the last frame still stands
                tickSig = sig;
                const pct = `${playFraction(m, dur) * 100}%`;
                tickNodes.fill.style.width = pct;
                tickNodes.ph.style.left = pct;
                tickNodes.now.textContent = Marks.timecode(m.currentTime);
                tickNodes.dur.textContent = ` / ${Marks.timecode(dur)}`;
                paintStageWave(dur ? playFraction(m, dur) : 0, dur);
            }
        }
        lastTick = now;
        playerRaf = requestAnimationFrame(tick);
    }

    // The sound's waveform on the stage: one filled, mirrored shape. Played part accent, inside In / Out
    // mid grey, outside dark grey. The shape is cached; only the three colour passes run every frame.
    let waveShape = null;
    function paintStageWave(played, dur) {
        const canvas = $('#pStage canvas.wave');
        const item = current();
        if (!canvas || !item) return;
        const w = canvas.clientWidth, hgt = canvas.clientHeight, dpr = window.devicePixelRatio || 1;
        if (!w || !hgt) return;
        const peaks = waves.get(item.key) || null;
        if (!waveShape || waveShape.peaks !== peaks || waveShape.w !== w || waveShape.h !== hgt || canvas.width !== Math.round(w * dpr)) {
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(hgt * dpr);
            const p = new Path2D(), mid = hgt / 2, amp = hgt / 2 - 10;
            // Peaks are 0..255, a few hundred of them: sampled per pixel so the edge stays smooth.
            const at = x => (peaks ? Math.max(0.01, peaks[Math.min(peaks.length - 1, Math.floor(x / w * peaks.length))] / 255) : 0.01) * amp;
            p.moveTo(0, mid);
            for (let x = 0; x <= w; x++) p.lineTo(x, mid - Math.max(0.5, at(x)));
            for (let x = w; x >= 0; x--) p.lineTo(x, mid + Math.max(0.5, at(x)));
            p.closePath();
            waveShape = { peaks, w, h: hgt, path: p };
        }
        const g = canvas.getContext('2d');
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, hgt);
        const m = marks.get(item.key) || {};
        const set = Marks.isSet(m) && dur > 0;
        const a = set ? Math.max(0, (m.in ?? 0) / dur) : 0, b = set ? Math.min(1, (m.out ?? dur) / dur) : 1;
        const pass = (color, from, to) => {
            if (to <= from) return;
            g.save(); g.beginPath(); g.rect(from * w, 0, (to - from) * w, hgt); g.clip();
            g.fillStyle = color; g.fill(waveShape.path); g.restore();
        };
        const accent = getComputedStyle(canvas).getPropertyValue('--accent').trim() || '#e8743f';
        pass(set ? '#2a2a31' : '#4a4a54', 0, 1);
        if (set) {
            // The chosen range: a tinted accent band behind a lighter accent wave, so it reads at a glance.
            g.save(); g.fillStyle = `color-mix(in srgb, ${accent} 16%, transparent)`;
            g.fillRect(a * w, 0, (b - a) * w, hgt); g.restore();
            pass(`color-mix(in srgb, ${accent} 55%, #4a4a54)`, a, b);
        }
        pass(accent, 0, played);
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
        if (rate > 0) {
            autoplayPreview = true;
            m.playbackRate = rate;
            m.play().catch(() => {});
        } else {
            m.pause();
            m.playbackRate = 1;
        }
        paintSpeed();
    }

    function pauseEmbeddedPreview(frame) {
        frame.contentWindow?.postMessage(JSON.stringify({ event: 'command', func: 'pauseVideo', args: [] }), 'https://www.youtube-nocookie.com');
    }

    function pausePlayback() {
        autoplayPreview = false;
        if (playerMedia) {
            playerMedia.autoplay = false;
            setShuttle(0);
        }
        const frame = $('#pStage .yt-frame');
        if (frame) pauseEmbeddedPreview(frame);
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
        const row = $('#pTransport');
        const play = row.querySelector('.tplay');
        if (!play) return;
        const rate = playRate();
        play.replaceChildren(rate > 0 ? ICON_PAUSE() : ICON_PLAY());
        play.setAttribute('aria-label', rate > 0 ? 'Pause, K or Space' : 'Play, Space');
        play.title = rate > 0 ? 'Pause (Space)' : 'Play (Space)';
        row.querySelector('.speed').textContent = rate && rate !== 1 ? `${rate < 0 ? '◀' : '▶'} ${Math.abs(rate)}×` : '';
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

    // ---------- in / out marks ----------
    function setMark(item, mark, dur) {
        if (state.editing) return;
        if (Marks.isSet(mark)) marks.set(item.key, { in: mark.in, out: mark.out, dur: dur || marks.get(item.key)?.dur || item.duration || 0 });
        else marks.delete(item.key);
        paintMarks(item);
        // Restore only unchanged drag Marks from this session.
        if (!markPart(item)) api.prepareDrag(item.key, null).catch(e => toast(`Check the Media Pool Marks. ${e.message}`, 'err'));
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
        if (card) { paintCardMark(card, item); paintSwap(card, item); }
        if (current() === item) paintPlayerMarks(item);
    }

    function paintPlayerMarks(item) {
        const line = $('#pStage .pline'), row = $('#pTransport');
        if (!line || !row.firstChild) return;
        const dur = mediaDur();
        const m = marks.get(item.key) || {};
        const pct = t => `${dur ? Math.min(1, Math.max(0, t / dur)) * 100 : 0}%`;
        const inT = m.in ?? 0;
        const outT = m.out ?? dur;
        const set = Marks.isSet(m) && dur > 0;
        const hin = line.querySelector('.h-in');
        const hout = line.querySelector('.h-out');
        hin.style.left = pct(inT); hin.classList.toggle('unset', m.in == null);
        hout.style.left = pct(outT); hout.classList.toggle('unset', m.out == null);
        const range = line.querySelector('.mark-range');
        range.hidden = !set;
        if (set) { range.style.left = pct(inT); range.style.width = `calc(${pct(outT)} - ${pct(inT)})`; }
        row.querySelector('[data-mark=in] .acc').textContent = m.in != null ? Marks.timecode(m.in) : '–';
        row.querySelector('[data-mark=out] .acc').textContent = m.out != null ? Marks.timecode(m.out) : '–';
        row.querySelector('[data-clear]').disabled = !Marks.isSet(m);
    }

    // The marked part on a card: across its waveform (beside the cover, if any) or along the video's bottom.
    function paintCardMark(card, item) {
        const band = card.querySelector('.mark-band') || (Marks.isSet(marks.get(item.key)) && cardPart(card, 'mark-band'));
        if (!band) return;
        // The X that removes the part: it slides in only while the pointer is near the band (see markNear).
        if (!band.firstChild) {
            const x = document.createElement('button');
            x.type = 'button'; x.className = 'mark-x'; x.title = 'Remove in / out'; x.setAttribute('aria-label', 'Remove in / out');
            x.innerHTML = '<svg class="ico"><use href="#i-close"/></svg>';
            for (const ev of ['pointerdown', 'mousedown', 'dblclick']) x.addEventListener(ev, e => e.stopPropagation());
            x.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); band.classList.remove('near'); setMark(item, null); });
            band.append(x);
        }
        const m = marks.get(item.key);
        const dur = (m && m.dur) || item.duration || 0;
        if (!Marks.isSet(m) || !dur) { band.hidden = true; return; }
        const a = Math.max(0, (m.in ?? 0) / dur);
        const b = Math.min(1, (m.out ?? dur) / dur);
        const wave = item.kind === 'audio' && card.querySelector('canvas.wave');
        if (wave && wave.offsetWidth) {
            band.style.left = `${Marks.waveLeft(wave, band) + a * wave.offsetWidth}px`;
            band.style.width = `${(b - a) * wave.offsetWidth}px`;
        } else {
            band.style.left = `${a * 100}%`;
            band.style.width = `${(b - a) * 100}%`;
        }
        band.classList.toggle('on-wave', !!wave);
        band.hidden = false;
    }

    // The band's X shows while the pointer is within NEAR px of the band, and goes again when it moves away.
    const NEAR = 36;
    let nearBand = null;
    document.addEventListener('pointermove', e => {
        const card = e.target.closest ? e.target.closest('.card') : null;
        const band = card && !card.classList.contains('marking') ? card.querySelector('.mark-band:not([hidden])') : null;
        let near = false;
        if (band) {
            const r = band.getBoundingClientRect();
            near = e.clientX >= r.left - NEAR && e.clientX <= r.right + NEAR && e.clientY >= r.top - NEAR && e.clientY <= r.bottom + NEAR;
        }
        const next = near ? band : null;
        if (next === nearBand) return;
        nearBand?.classList.remove('near');
        next?.classList.add('near');
        nearBand = next;
    }, { passive: true });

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
            if (!$('#player').hidden) toast(previewsOff(item) ? 'Previews are off for this site: right-drag on the picture to mark In and Out.' : 'In / out need the preview playing here: download it first, or open it once the preview loads.');
            return;
        }
        markAt(item, act === 'mark.in' ? 'in' : 'out', media.currentTime, dur);
    });

    // yt-dlp downloads (YouTube, pasted links): per-clip download choice, reset when a clip is opened.
    // The stage is rebuilt when its preview arrives or fails, so the choice lives in the session.
    function paintYtRow(item) {
        const yt = !!item.ytdlp;
        $('#pYt').hidden = !yt;
        if (yt) {
            const audioOnly = item.kind === 'audio' || (item.source === 'link' && !item.hasVideo && !item.playlist);
            $('#pYtMode').value = audioOnly ? 'audio' : ui.playerSession?.mode || state.settings.youtubeMode || 'av';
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
    $('#pYtMode').addEventListener('change', () => {
        const item = current();
        if (!item) return;
        ui.playerSession.mode = $('#pYtMode').value;
        paintSaveAs(item);
    });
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
        if (!item || current() !== item || $('#player').hidden) return undefined;
        const opts = {};
        if (item.ytdlp) opts.mode = $('#pYtMode').value;
        return opts;
    }

    // e: the click, for Shift (only video) and Alt (only audio) on clips that have sound.
    function playerAction(act, e) {
        const item = current();
        const opts = playerOpts(item);
        if (opts === null) return;
        const mode = e && act === 'add' && hasSound(item) ? trackMode(e) : undefined;
        doAction(act, item.key, mode ? { ...(opts || {}), ...mode } : opts);
    }

    // Size on disk for the file facts: the downloaded copy's, else the first variant that says.
    const fmtFileSize = b => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
    function fileFact(item) {
        const vs = item.variants || [];
        const v = vs.find(x => x.quality === item.downloaded && x.bytes) || vs.find(x => x.bytes);
        return [item.codec || (item.format ? String(item.format).toUpperCase() : ''), v ? fmtFileSize(v.bytes) : ''].filter(Boolean).join(' · ');
    }

    function paintPlayer() {
        const item = current();
        if (!item) return;
        $('#pTitle').textContent = cardTitle(item);
        const by = $('#pByline');
        by.replaceChildren('· ');
        by.append(item.authorUrl ? h('a', { text: item.author || 'unknown', onclick: () => api.openExternal(item.authorUrl) }) : (item.author || 'unknown'));
        by.append(` on ${SITE_LABEL[item.source]}`);
        $('#pCount').textContent = `${state.playerIndex + 1} of ${playerTotal().toLocaleString()}`;

        const size = item.width && item.height && !item.sizeIsShape ? `${item.width} × ${item.height}` : '';
        const file = fileFact(item);
        const rate = item.kind === 'video' && item.fps ? `${Number(Number(item.fps).toFixed(3))} fps` : '';
        const picture = [size, rate].filter(Boolean).join(' · ');
        // License: the dot and words say what the card's dot says; the title is the license itself.
        // Folders supplies placeholder terms for files without license metadata.
        const unknownLocalTerms = item.source === 'folders' && (!item.license || item.license === 'Your file');
        const lic = item.nc ? ['var(--danger)', 'Not for commercial use'] : item.rightsUnknown || unknownLocalTerms ? ['var(--warn)', 'Check the rights yourself'] : ['var(--ok)', 'Commercial OK'];
        const credit = item.credit ? 'Required' : unknownLocalTerms || typeof item.credit !== 'boolean' ? 'Unknown' : 'Not required';
        const inLibrary = !!item.downloaded;
        const status = [inLibrary ? h('span', { class: 'chip ok', text: 'In library' }) : null, item.inProject && state.resolve.connected && !item.playlist ? h('span', { class: 'chip', text: 'In this project' }) : null].filter(Boolean);
        const rows = [
            item.kind === 'audio' && item.duration ? ['Length', h('span', { class: 'mono', text: fmtDuration(item.duration, 'audio') })] : null,
            picture ? ['Size', h('span', { class: 'mono', text: picture })] : null,
            file ? ['File', h('span', { class: 'mono', text: file })] : null,
            ['License', h('span', { title: item.license || '' }, h('span', { class: 'lic', style: `background: ${lic[0]}` }), lic[1])],
            ['Credit', h('span', { text: credit })],
            item.playlist ? null : ['Status', status.length ? h('span', { class: 'row pstatus' }, ...status) : h('span', { text: 'Not downloaded' })],
            item.show ? ['Show', h('span', { text: `${item.show} · season ${item.season}${item.episode != null ? `, episode ${item.episode}` : ''}${item.epTitle ? ` · ${item.epTitle}` : ''}` })] : null,
            item.summary ? ['About', h('span', {}, h('span', { class: 'about' }, item.summary), ' ', item.attribution ? h('a', { text: `from ${item.attribution.label}`, onclick: () => api.openExternal(item.infoUrl || item.attribution.url) }) : 'from TVmaze')] : null,
            item.playlist ? ['Saved to', h('span', {}, `${playlistFolder(item)}\\${item.title}`, h('span', { class: 't3' }, ' · tracks you already have are skipped'))] : null,
        ].filter(Boolean);
        $('#pFacts').replaceChildren(...rows.flatMap(([k, v]) => [h('span', { class: 't3', text: k }), v]));
        const about = $('#pFacts .about');
        if (about && item.summary.length > 280) {
            about.classList.add('clamp');
            about.after(h('button', { class: 'link', text: ' More', onclick: e => { e.currentTarget.remove(); about.classList.remove('clamp'); } }));
        }

        // Tags: the clickable ones (everything with that tag), and a note for AI-generated results.
        $('#pTags').replaceChildren(
            ...(item.aiTags || []).map(t => h('button', { class: `chip${t.franchise ? ' franchise' : t.ai ? ' ai' : ''}`, type: 'button', title: `Show everything tagged “${t.name}”`, text: t.name, onclick: () => { closePlayer(); showTag(t.name, item); } })),
            ...(item.ai || item.aiGenerated ? [h('span', { class: 'chip warn', title: item.ai ? 'Everything on this site is AI-generated' : 'Tagged or titled as AI-generated', text: 'AI-generated' })] : []));
        $('#pTags').hidden = !$('#pTags').children.length;

        const pl = !!item.playlist;
        for (const id of ['#pAdd', '#pImport', '#pDownload', '#pFolder', '#pSimilar']) $(id).hidden = pl;
        $('#pDownloadAll').hidden = !pl;
        $('#pOpenList').hidden = !pl;
        $('#pDownloadAll').disabled = state.busy.has(item.key);
        $('#pAdd').disabled = !state.resolve.connected;
        $('#pAdd').title = !state.resolve.connected ? 'Open this panel from Resolve to add to the timeline' : hasSound(item) || canConvert(item) ? 'Shift: only video · Alt: only audio · right-click for more options' : '';
        $('#pImport').disabled = !state.resolve.connected;
        $('#pDownload').hidden = pl || item.source === 'folders';
        // Show in folder only makes sense for a file that is actually on this PC.
        $('#pFolder').hidden = pl || !(item.localFile || item.source === 'folders' || item.downloaded);
        $('#pPage').disabled = !item.pageUrl;
        $('#pPage').textContent = `Open on ${item.source === 'youtube' || /youtube\.com/.test(item.pageUrl || '') ? 'YouTube' : item.pageUrl && SITE_LABEL[item.source] || 'site'} ↗`;
        $('#pPrev').disabled = state.playerIndex <= 0;
        $('#pNext').disabled = state.playerIndex >= items().length - 1;
        const busy = state.busy.has(item.key);
        $('#pProgress').hidden = !busy;
        $('#pCancel').hidden = !busy;
        const f = state.busy.get(item.key);
        $('#pProgress').firstChild.style.width = f != null ? `${Math.round(f * 100)}%` : '35%';
    }

    // Where a playlist's folder goes, for the player's facts (the main process decides for real).
    function playlistFolder(item) {
        const s = state.settings;
        const group = $('#pYtMode').value === 'audio' || item.kind === 'audio' ? (item.category === 'music' ? 'music' : 'sfx') : 'video';
        return (s.saveDirs || {})[group] || joinPath(s.libraryDir || '', SAVE_SUB[group]);
    }

    const current = () => items()[state.playerIndex];
    $('#pClose').addEventListener('click', closePlayer);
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
        playerRangeDrag = { item, from: playerTimeAt(e), x: e.clientX, moved: false, pointerId: e.pointerId };
        $('#pStage').setPointerCapture(e.pointerId);
        $('#pStage').classList.add('marking');
    });
    $('#pStage').addEventListener('pointermove', e => {
        if (!playerRangeDrag) return;
        const { item, from, x } = playerRangeDrag;
        // A right-click, or a shaky one, is not a drag.
        if (!playerRangeDrag.moved && Math.abs(e.clientX - x) < 5) return;
        playerRangeDrag.moved = true;
        const t = playerTimeAt(e);
        const fps = markFps(item);
        setMark(item, { in: Marks.snap(Math.min(t, from), fps), out: Marks.snap(Math.max(t, from), fps) }, mediaDur());
    });
    function endPlayerRange() {
        if (!playerRangeDrag) return;
        const { item, pointerId, moved } = playerRangeDrag;
        ui.markMenuBlockUntil = performance.now() + 500;
        if ($('#pStage').hasPointerCapture?.(pointerId)) $('#pStage').releasePointerCapture(pointerId);
        playerRangeDrag = null;
        $('#pStage').classList.remove('marking');
        const m = marks.get(item.key);
        if (moved && m?.in != null) seekTo(m.in);
    }
    $('#pStage').addEventListener('pointerup', endPlayerRange);
    $('#pStage').addEventListener('pointercancel', endPlayerRange);
    $('#pStage').addEventListener('contextmenu', e => e.preventDefault());
    $('#pAdd').addEventListener('click', e => playerAction('add', e));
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

    const PLAYER_ACTS = ['player.play', 'player.back', 'player.pause', 'player.fwd', 'player.start', 'player.end', 'player.previous', 'player.next', 'player.frameBack', 'player.frameForward', 'player.mute', 'search.focus'];
    const PLAYER_SHUTTLE = { 'player.back': 'j', 'player.pause': 'k', 'player.fwd': 'l' };
    document.addEventListener('keydown', e => {
        if (e.defaultPrevented || $('#player').hidden || document.querySelector('dialog[open]') || e.target.isContentEditable) return;
        if (e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && e.target.type !== 'range')) return;
        if (e.key === 'Escape') { e.preventDefault(); closePlayer(); return; }
        if (['INPUT', 'SELECT'].includes(e.target.tagName)) return;
        // Enter adds to the timeline (a focused button or list keeps its own Enter).
        if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.metaKey && !['BUTTON', 'A'].includes(e.target.tagName)) { e.preventDefault(); if (!$('#pAdd').hidden && !$('#pAdd').disabled) playerAction('add', e); return; }
        const act = Shortcuts.actionFor(e, state.settings, PLAYER_ACTS);
        if (!act) return;
        if (act === 'search.focus') { e.preventDefault(); return; }
        else if (act === 'player.mute') { e.preventDefault(); toggleMute(); }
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

    return { openPlayer, closePlayer, pausePlayback, marks, markFps, canMark, setMark, withPart, markPart, paintCardMark, playerOpts, paintPlayer, media: () => playerMedia, rangeDragging: () => !!playerRangeDrag };
};
