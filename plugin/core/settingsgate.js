// Settings that Library setup and organization discovery read. Saving anything else (the last tab, volume...)
// needs neither a setup re-check nor a folder-group refresh; the 60 s refresh timer covers the rest.
const AFFECTS = /^(ai|organi|library|local|youtube|scan|folder|group|tmdb|tvInfo|onlineCovers|normalize|soundAdvanced)/;

function affectsOrganization(patch) {
    return Object.keys(patch || {}).some(k => AFFECTS.test(k));
}

module.exports = { affectsOrganization };
