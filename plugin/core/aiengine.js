// The local AI tagger: CLIP (pictures, video frames) and CLAP (sounds, music) from transformers.js,
// both zero-shot: the file's embedding is compared with each label's. T is the transformers.js
// module (the web build in the panel's worker, the Node build in the tests), so this file loads
// no model code itself. The label embeddings are worked out once per list.
const { normalize, dot, pickTags, topP } = require('./aiscore');

// The two models: CLIP for pictures and video frames, CLAP for sounds and music (8-bit, CPU).
const MODELS = { visual: 'Xenova/clip-vit-base-patch32', audio: 'Xenova/clap-htsat-unfused' };

// How sharp the label choice is (the models' logit scales).
const SCALE = { visual: 100, audio: 30 };

function makeEngine(T, { dtype = 'q8', device = 'wasm' } = {}) {
    const opts = { dtype, device };
    const loaded = {};
    const labelCache = new Map();

    function load(which) {
        if (!loaded[which]) {
            const id = MODELS[which];
            loaded[which] = which === 'visual'
                ? Promise.all([T.AutoTokenizer.from_pretrained(id), T.AutoProcessor.from_pretrained(id),
                    T.CLIPTextModelWithProjection.from_pretrained(id, opts), T.CLIPVisionModelWithProjection.from_pretrained(id, opts)])
                : Promise.all([T.AutoTokenizer.from_pretrained(id), T.AutoProcessor.from_pretrained(id),
                    T.ClapTextModelWithProjection.from_pretrained(id, opts), T.ClapAudioModelWithProjection.from_pretrained(id, opts)]);
            loaded[which].catch(() => { delete loaded[which]; }); // try again next time
        }
        return loaded[which];
    }

    function rows(tensor) {
        const [n, d] = tensor.dims;
        const out = [];
        for (let i = 0; i < n; i++) out.push(normalize(tensor.data.subarray(i * d, (i + 1) * d)));
        return out;
    }

    async function labelVectors(which, labels) {
        const id = `${which}|${labels.map(l => l.prompt).join('|')}`;
        if (labelCache.has(id)) return labelCache.get(id);
        const [tokenizer, , textModel] = await load(which);
        const vecs = [];
        for (let i = 0; i < labels.length; i += 32) { // in pieces: less memory at once
            const inputs = tokenizer(labels.slice(i, i + 32).map(l => l.prompt), { padding: true, truncation: true });
            const { text_embeds } = await textModel(inputs);
            vecs.push(...rows(text_embeds));
        }
        if (labelCache.size > 8) labelCache.delete(labelCache.keys().next().value);
        labelCache.set(id, vecs);
        return vecs;
    }

    // job: { list: 'visual' | 'sound' | 'music', labels: [{ name, prompt }], image?: JPEG bytes, pcm?: Float32Array (48 kHz mono) }
    async function tag(job) {
        const which = job.list === 'visual' ? 'visual' : 'audio';
        const [, processor, , fileModel] = await load(which);
        const labels = await labelVectors(which, job.labels);
        let vec;
        if (which === 'visual') {
            const image = await T.RawImage.fromBlob(new Blob([job.image]));
            const { image_embeds } = await fileModel(await processor(image));
            vec = rows(image_embeds)[0];
        } else {
            const { audio_embeds } = await fileModel(await processor(job.pcm, { sampling_rate: 48000 }));
            vec = rows(audio_embeds)[0];
        }
        const sims = labels.map(l => dot(l, vec));
        const scale = SCALE[which];
        return { tags: pickTags(sims, job.labels.map(l => l.name), { scale, ...(job.pick || {}) }), p: topP(sims, scale) };
    }

    return { tag, load };
}

module.exports = { makeEngine, MODELS, SCALE };
