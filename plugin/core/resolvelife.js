// Start/stop with Resolve (chunk 189): Resolve reopens panels that were open when it closed; this lets the user opt out,
// and lets the panel follow Resolve out.
const { execFile } = require('node:child_process');

const RESTORE_WINDOW_MS = 30000;

const isRestoreLaunch = ({ resolveStartMs, selfStartMs }) => selfStartMs - resolveStartMs <= RESTORE_WINDOW_MS;

// One process row: { name, parentPid, startMs } or null.
function listProcess(pid) {
    const ps = `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid) | 0}"; if($p){"$($p.Name)|$($p.ParentProcessId)|$([DateTimeOffset]::new($p.CreationDate).ToUnixTimeMilliseconds())"}`;
    return new Promise(resolve => execFile('powershell', ['-NoProfile', '-Command', ps], { timeout: 5000, windowsHide: true }, (err, out) => {
        const [name, parent, start] = String(out || '').trim().split('|');
        resolve(err || !name ? null : { name, parentPid: Number(parent), startMs: Number(start) });
    }));
}

// Walks up the parents (at most 4 levels) to the Resolve process; null when not found or on any failure.
async function findResolve(pid, list = listProcess) {
    try {
        for (let i = 0; i < 4 && pid > 0; i++) {
            const p = await list(pid);
            if (!p) return null;
            if (/resolve/i.test(p.name)) return { pid, startMs: p.startMs };
            pid = p.parentPid;
        }
    } catch { /* unknown: do nothing */ }
    return null;
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Resolves true when the panel quit instead of opening. Windows only; never touches a standalone launch.
async function applyResolveLifecycle({ platform = process.platform, inResolve, get, quit, log = () => {}, list, isAlive = alive,
    selfPid = process.pid, selfStartMs = Date.now() - process.uptime() * 1000, every = setInterval }) {
    if (platform !== 'win32' || !inResolve) return false;
    const resolve = await findResolve(selfPid, list);
    if (!resolve) return false;
    if (get('openWithResolve') === false && isRestoreLaunch({ resolveStartMs: resolve.startMs, selfStartMs })) {
        log('resolve.restoreSkipped');
        quit();
        return true;
    }
    if (get('quitWithResolve')) {
        const timer = every(() => { if (!isAlive(resolve.pid)) { clearInterval(timer); log('resolve.exited'); quit(); } }, 4000);
        timer.unref?.();
    }
    return false;
}

// The check starts PowerShell (about 2 s): the window waits for it only when it could have to stay closed.
const holdsWindow = get => get('openWithResolve') === false;

module.exports = { isRestoreLaunch, findResolve, alive, applyResolveLifecycle, holdsWindow };
