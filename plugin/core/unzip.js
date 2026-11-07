// Just enough ZIP reading to pull one file out of an archive (ambientCG textures).
// Handles stored and deflated entries; no ZIP64 or encryption (not used by those files).
const fs = require('fs');
const zlib = require('zlib');

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const MAX_ZIP_BYTES = 256 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 512 * 1024 * 1024;
const MAX_ENTRIES = 2000;

function load(zipPath) {
    if (fs.statSync(zipPath).size > MAX_ZIP_BYTES) throw new Error('ZIP compressed size limit exceeded.');
    const buf = fs.readFileSync(zipPath);
    if (buf.length > MAX_ZIP_BYTES) throw new Error('ZIP compressed size limit exceeded.');
    return buf;
}

function entries(buf) {
    // The end-of-central-directory record sits in the last 64 KiB + 22 bytes.
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
        if (buf.readUInt32LE(i) === EOCD) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Not a ZIP file.');
    const count = buf.readUInt16LE(eocd + 10);
    if (count > MAX_ENTRIES) throw new Error('ZIP entry limit exceeded.');
    let p = buf.readUInt32LE(eocd + 16);
    const out = [];
    let expandedTotal = 0;
    for (let n = 0; n < count; n++) {
        if (buf.readUInt32LE(p) !== CENTRAL) throw new Error('Broken ZIP file.');
        const method = buf.readUInt16LE(p + 10);
        const size = buf.readUInt32LE(p + 20);
        const expanded = buf.readUInt32LE(p + 24);
        expandedTotal += expanded;
        if (expandedTotal > MAX_EXPANDED_BYTES) throw new Error('ZIP expanded size limit exceeded.');
        const nameLen = buf.readUInt16LE(p + 28);
        const extraLen = buf.readUInt16LE(p + 30);
        const commentLen = buf.readUInt16LE(p + 32);
        const offset = buf.readUInt32LE(p + 42);
        out.push({ name: buf.toString('utf8', p + 46, p + 46 + nameLen), method, size, expanded, offset });
        p += 46 + nameLen + extraLen + commentLen;
    }
    return out;
}

function read(buf, e, remaining) {
    if (e.expanded > remaining) throw new Error('ZIP expanded size limit exceeded.');
    if (buf.readUInt32LE(e.offset) !== LOCAL) throw new Error('Broken ZIP file.');
    const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
    const data = buf.subarray(start, start + e.size);
    if (data.length !== e.size) throw new Error('Broken ZIP file.');
    let output;
    if (e.method === 0) output = data;
    else if (e.method === 8) {
        try { output = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, remaining) }); }
        catch (error) {
            if (error.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('ZIP expanded size limit exceeded.');
            throw error;
        }
    } else throw new Error(`Unsupported ZIP compression (${e.method}).`);
    if (output.length > remaining) throw new Error('ZIP expanded size limit exceeded.');
    if (output.length !== e.expanded) throw new Error('Broken ZIP file.');
    return output;
}

// Writes the first entry whose name matches `pattern` (a RegExp source string) to `dest`.
function extractMatching(zipPath, pattern, dest) {
    const buf = load(zipPath);
    const re = new RegExp(pattern, 'i');
    const e = entries(buf).find(x => re.test(x.name));
    if (!e) throw new Error('The download did not contain the colour map.');
    fs.writeFileSync(dest, read(buf, e, MAX_EXPANDED_BYTES));
    return e.name;
}

// Writes every file of the archive under `dir` (updates). Names that would land outside `dir` are refused.
function extractAll(zipPath, dir) {
    const path = require('path');
    const buf = load(zipPath);
    const root = path.resolve(dir);
    const written = [];
    let expandedTotal = 0;
    for (const e of entries(buf)) {
        if (e.name.endsWith('/')) continue;
        const dest = path.resolve(root, e.name);
        if (!dest.startsWith(root + path.sep)) throw new Error(`Refusing a file outside the update folder: ${e.name}`);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const content = read(buf, e, MAX_EXPANDED_BYTES - expandedTotal);
        expandedTotal += content.length;
        fs.writeFileSync(dest, content);
        written.push(dest);
    }
    return written;
}

module.exports = { entries, extractMatching, extractAll, MAX_ZIP_BYTES };
