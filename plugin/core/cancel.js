// A download the user cancelled. The panel shows it as "Cancelled", not as an error.
const CANCELLED = 'Download cancelled.';

function cancelledError() {
    return Object.assign(new Error(CANCELLED), { cancelled: true });
}

function throwIfCancelled(signal) {
    if (signal && signal.aborted) throw cancelledError();
}

module.exports = { CANCELLED, cancelledError, throwIfCancelled };
