// Resolve only connects to a panel it opened itself: one that relaunches itself comes back without Resolve.
// So inside Resolve a restart closes the panel and says how to open it again.
const openedByResolve = argv => argv.some(a => a.startsWith('--plugin-id='));

const HOW = 'DaVinci Resolve has to open Stock Browser itself. After it closes, choose Workspace > Workflow Integrations > Stock Browser.';

// ask(options) shows a message box and gives the button's index. False: the user kept the panel open.
// reset: settings were already reset, so there is no way back and only one button.
async function restart({ inResolve, reset = false, ask, relaunch, exit }) {
    if (inResolve) {
        const buttons = reset ? ['Close'] : ['Close', 'Cancel'];
        const answer = await ask({ type: 'info', title: 'Restart Stock Browser', message: reset ? 'Reset done. Stock Browser will close now.' : 'Close Stock Browser?', detail: HOW, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true });
        if (!reset && answer !== 0) return false;
    } else relaunch();
    exit();
    return true;
}

module.exports = { openedByResolve, restart };
