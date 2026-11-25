// What the AI connection costs: a monthly token ledger (kept in settings), the monthly budget check, and the
// "about N tokens, ~$X" line shown before a big run. Prices are rough list prices per million tokens for the
// cheap models the panel recommends; an unknown model shows tokens only. Pure: no network.

const IMAGE_BATCH = 10;       // pictures per request
const SOUND_BATCH = 20;       // sounds per request
const PICTURE_TOKENS = 110;   // a 256 px picture, about
const SOUND_TOKENS = 45;      // one numbered line about a sound
const ANSWER_TOKENS = 14;     // the answer per file
const CALL_OVERHEAD = 120;    // instructions without the word list

// [pattern, input $/M tokens, output $/M tokens]
const PRICES = [
    [/haiku/i, 1, 5],
    [/gpt-[\d.]+-nano/i, 0.1, 0.4],
    [/gpt-[\d.]+-mini|gpt-4o-mini/i, 0.4, 1.6],
    [/flash-lite/i, 0.1, 0.4],
    [/flash/i, 0.3, 2.5],
    [/deepseek/i, 0.3, 1.1],
];

const monthOf = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

class Spend {
    constructor(settings) { this.settings = settings; }

    // { month, input, output, calls } for this month (a new month starts at zero).
    ledger(now = new Date()) {
        const l = this.settings.get('aiSpend') || {};
        const month = monthOf(now);
        return l.month === month ? { month, input: l.input || 0, output: l.output || 0, calls: l.calls || 0 } : { month, input: 0, output: 0, calls: 0 };
    }

    record({ input = 0, output = 0 }, now = new Date()) {
        const l = this.ledger(now);
        this.settings.update({ aiSpend: { month: l.month, input: l.input + input, output: l.output + output, calls: l.calls + 1 } });
    }

    // Budget in thousands of tokens per month; 0 / empty = none.
    budget() { return Math.max(0, Number(this.settings.get('aiBudgetK')) || 0) * 1000; }

    used(now) { const l = this.ledger(now); return l.input + l.output; }

    over(now) { const b = this.budget(); return b > 0 && this.used(now) >= b; }
}

// The sentence shown when the monthly budget is used up; `what` is the work that stops ("Tagging", "Organize").
const budgetNote = (spend, what = 'Tagging') =>
    `The monthly AI budget (${Math.round(spend.budget() / 1000).toLocaleString('en-US')},000 tokens) is used up. ${what} goes on next month, or raise it under Settings → AI and tagging.`;

function priceOf(model) {
    const hit = PRICES.find(([re]) => re.test(String(model || '')));
    return hit ? { input: hit[1], output: hit[2] } : null;
}

// counts: { pictures, sounds } still to tag -> { calls, input, output, tokens, usd (number | null), model }
function estimate({ pictures = 0, sounds = 0 }, { model = '', vocabWords = 150, max = 3 } = {}) {
    const vocab = Math.ceil(vocabWords * 2.2);  // tokens of the word list, sent once per call
    const picCalls = Math.ceil(pictures / IMAGE_BATCH);
    const sndCalls = Math.ceil(sounds / SOUND_BATCH);
    const input = (picCalls + sndCalls) * (CALL_OVERHEAD + vocab) + pictures * PICTURE_TOKENS + sounds * SOUND_TOKENS;
    const output = (pictures + sounds) * (ANSWER_TOKENS + max);
    const p = priceOf(model);
    const usd = p ? (input * p.input + output * p.output) / 1e6 : null;
    return { calls: picCalls + sndCalls, input, output, tokens: input + output, usd, model };
}

const num = n => Math.round(n).toLocaleString('en-US');

// null -> '', 0.004 -> '<$0.01', 0.041 -> '~$0.04'
const usdLabel = usd => usd == null ? '' : usd < 0.01 ? '<$0.01' : `~$${usd.toFixed(2)}`;

// "1,200 pictures, about 150,000 tokens, ~$0.21 on claude-haiku-5-5"
function costLine({ pictures = 0, sounds = 0 }, est) {
    const what = [pictures && `${num(pictures)} pictures`, sounds && `${num(sounds)} sounds`].filter(Boolean).join(' and ') || 'Nothing';
    const usd = est.usd == null ? '' : `, ${usdLabel(est.usd)}`;
    return `${what}, about ${num(Math.round(est.tokens / 1000) * 1000)} tokens${usd}${est.model ? ` on ${est.model}` : ''}`;
}

module.exports = { Spend, budgetNote, estimate, costLine, usdLabel, priceOf, monthOf, IMAGE_BATCH, SOUND_BATCH };
