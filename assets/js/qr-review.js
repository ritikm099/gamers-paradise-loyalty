// ─────────────────────────────────────────────────────────────
// Google review bridge
//
// review.html?a=A121
//   1. Customer taps a star rating.
//   2. They pick what stood out (type-specific questions).
//   3. Five stars → a human-sounding review is drafted for them to
//      copy into Google. Anything lower → private note to the owner.
//
// The draft comes from a free browser-side AI writer (Puter.js, no
// API key). If that is blocked or unavailable, the same draft is
// composed on-device so the flow never dead-ends.
// ─────────────────────────────────────────────────────────────

import { getCode, highlightsFor, keywordsFor, businessTypeOf, isUsableDestination, logFeedback } from './qr-data.js';
import { initParticles } from './particles.js';

const el = (id) => document.getElementById(id);

const CAPTIONS = ['Not great', 'Could be better', 'It was okay', 'Really good', 'Loved it'];

// One extra prompt so every draft has a concrete detail in it — specifics
// are what survive Google's duplicate-review filter.
const DETAIL_PLACEHOLDER = {
    'cafe-restaurant': 'What did you order?',
    'gaming-cafe': 'What did you play?',
    salon: 'Which service did you get?',
    shop: 'What did you buy?',
    other: 'What made it good?'
};

const state = {
    code: '',
    record: null,
    rating: 0,
    highlights: new Set(),
    review: '',
    detail: '',
    logged: false,
    generating: false
};

// ─── Small utilities ───

function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

let toastTimer = null;
function toast(message, isError = false) {
    const node = el('reviewToast');
    if (!node) return;
    node.textContent = message;
    node.classList.toggle('error', !!isError);
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2600);
}

async function copyText(text) {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch (e) { /* falls through to execCommand */ }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-100px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
        ok = document.execCommand('copy');
    } catch (e) {
        ok = false;
    }
    area.remove();
    return ok;
}

function businessName() {
    const name = state.record && state.record.businessName;
    return name ? String(name) : 'this place';
}

function chosenHighlights() {
    const picked = [...state.highlights];
    if (picked.length) return picked;
    // Nothing picked: fall back to the first two questions for the type so
    // the draft still has something concrete to say.
    return highlightsFor(state.record).slice(0, 2);
}

// ─── Draft persistence ───
// Answering on a phone means leaving the page for the Google app. A reload
// must not throw away a draft the customer already edited. sessionStorage is
// deliberate (not localStorage): on a shared venue phone the previous
// customer's draft disappears as soon as the tab closes.

const DRAFT_KEY = 'gp-review-draft';

function saveDraft() {
    try {
        sessionStorage.setItem(DRAFT_KEY, JSON.stringify({
            code: state.code,
            rating: state.rating,
            detail: state.detail,
            highlights: [...state.highlights],
            review: state.review
        }));
    } catch (e) {
        /* private mode or quota — the draft simply is not remembered */
    }
}

function readDraft() {
    try {
        const raw = sessionStorage.getItem(DRAFT_KEY);
        if (!raw) return null;
        const saved = JSON.parse(raw);
        if (!saved || String(saved.code || '') !== state.code) return null;
        return saved;
    } catch (e) {
        return null;
    }
}

// ─── Views ───

function renderNotice(icon, title, message) {
    el('reviewRoot').innerHTML = `
        <div class="review-card">
            <div class="review-biz"><span class="icon" aria-hidden="true">${icon}</span>QR code</div>
            <h1>${escapeHtml(title)}</h1>
            <p class="sub">${escapeHtml(message)}</p>
        </div>`;
}

function renderRate() {
    const type = businessTypeOf(state.record && state.record.businessType);
    const options = highlightsFor(state.record);
    const name = state.record.businessName || '';
    const detailHint = DETAIL_PLACEHOLDER[type.id] || DETAIL_PLACEHOLDER.other;

    el('reviewRoot').innerHTML = `
        <div class="review-card">
            <div class="review-biz">
                <span class="icon" aria-hidden="true">${escapeHtml(type.icon)}</span>
                ${name ? escapeHtml(name) : 'Your visit'}
            </div>
            <h1>How was your visit?</h1>
            <p class="sub">Tap a star — it takes about twenty seconds.</p>

            <div class="stars" role="group" aria-label="Star rating">
                ${[1, 2, 3, 4, 5].map((n) => `
                    <button class="star-btn" type="button" data-star="${n}" aria-pressed="false"
                            aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}
            </div>
            <p class="star-caption" id="starCaption" aria-live="polite"></p>

            <div class="review-q" id="reviewQuestions" hidden>
                <div class="review-q__title">What stood out?</div>
                <div class="chips">
                    ${options.map((option) => `
                        <button class="review-chip" type="button" data-highlight="${escapeHtml(option)}"
                                aria-pressed="false">${escapeHtml(option)}</button>`).join('')}
                </div>
                <div class="review-detail-field" id="reviewDetailField" hidden>
                    <div class="review-q__title">One detail</div>
                    <input class="review-detail" id="reviewDetail" type="text" maxlength="60"
                        placeholder="${escapeHtml(detailHint)}" autocomplete="off">
                </div>
            </div>

            <div class="review-actions">
                <button class="primary-btn" type="button" id="reviewContinue" disabled>Continue</button>
            </div>
            <p class="review-note">Your answers stay private unless you choose to post them on Google.</p>
        </div>`;

    wireRate();
}

function wireRate() {
    const stars = [...el('reviewRoot').querySelectorAll('.star-btn')];
    const caption = el('starCaption');
    const questions = el('reviewQuestions');
    const cont = el('reviewContinue');

    stars.forEach((button) => {
        button.addEventListener('click', () => {
            state.rating = Number(button.dataset.star);
            stars.forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.star) <= state.rating)));
            caption.textContent = CAPTIONS[state.rating - 1] || '';
            questions.hidden = false;
            cont.disabled = false;
            cont.textContent = state.rating === 5 ? 'Continue' : 'Tell us what happened';
            // The detail prompt only feeds a public draft, so low ratings skip it.
            const detailField = el('reviewDetailField');
            if (detailField) detailField.hidden = state.rating !== 5;
            saveDraft();
        });
    });

    el('reviewRoot').querySelectorAll('.review-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
            const value = chip.dataset.highlight;
            const on = chip.getAttribute('aria-pressed') === 'true';
            chip.setAttribute('aria-pressed', String(!on));
            if (on) state.highlights.delete(value);
            else state.highlights.add(value);
            saveDraft();
        });
    });

    const detailNode = el('reviewDetail');
    if (detailNode) {
        detailNode.addEventListener('input', () => {
            state.detail = detailNode.value;
            saveDraft();
        });
    }

    cont.addEventListener('click', () => {
        if (!state.rating) return;
        saveDraft();
        if (state.rating === 5) {
            renderCompose();
        } else {
            renderThanks();
        }
    });

    // Coming back to this page should not mean answering everything again.
    if (state.rating) {
        stars.forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.star) <= state.rating)));
        caption.textContent = CAPTIONS[state.rating - 1] || '';
        questions.hidden = false;
        cont.disabled = false;
        cont.textContent = state.rating === 5 ? 'Continue' : 'Tell us what happened';
        const field = el('reviewDetailField');
        if (field) field.hidden = state.rating !== 5;
        el('reviewRoot').querySelectorAll('.review-chip').forEach((chip) => {
            chip.setAttribute('aria-pressed', String(state.highlights.has(chip.dataset.highlight)));
        });
        if (detailNode) detailNode.value = state.detail;
    }
}

function renderCompose(restore = false) {
    const hasDestination = isUsableDestination(state.record.destination);
    el('reviewRoot').innerHTML = `
        <div class="review-card">
            <h1>Almost done</h1>
            <p class="sub">We drafted a review from your answers. Edit it if you like, then paste it into Google.</p>

            <div class="review-ai-state" id="aiState">
                <span class="spinner" aria-hidden="true"></span>
                <span id="aiText">Writing your draft…</span>
            </div>

            <textarea class="review-text" id="reviewText" aria-label="Your review" maxlength="600"
                      placeholder="Your review will appear here…"></textarea>

            <div class="review-meta">
                <span class="review-counter" id="reviewCounter" aria-live="polite"></span>
            </div>

            <div class="review-actions">
                <button class="primary-btn" type="button" id="copyReview">Copy review</button>
                <button class="primary-btn" type="button" id="openGoogle" ${hasDestination ? '' : 'disabled'}>
                    Open Google review
                </button>
                <button class="secondary-btn" type="button" id="regenerate">Write another version</button>
            </div>

            ${hasDestination ? '' : `<p class="review-note">The Google review link is not saved on this card yet —
                copy your review and paste it straight into Google Maps.</p>`}

            <ol class="review-steps">
                <li>Tap <strong>Copy review</strong>.</li>
                <li>Open Google and tap the review box.</li>
                <li>Paste, then post. That is it.</li>
            </ol>
        </div>`;

    wireCompose();
    if (restore && state.review) {
        const area = el('reviewText');
        if (area) area.value = state.review;
        setAiState('Draft restored — edit it if you like.', false);
        updateCounter();
    } else {
        generateReview();
    }
}

/** Soft length target: short reviews read as filler to other shoppers. */
function updateCounter() {
    const node = el('reviewCounter');
    if (!node) return;
    const text = String(state.review || '').trim();
    if (!text) {
        node.textContent = '';
        node.classList.remove('is-short');
        return;
    }
    node.classList.toggle('is-short', text.length < 200);
    node.textContent = text.length < 200
        ? `${text.length} characters — one more specific line makes it stand out`
        : `${text.length} characters — good length`;
}

function setAiState(message, busy) {
    const wrap = el('aiState');
    const text = el('aiText');
    if (!wrap || !text) return;
    wrap.classList.toggle('busy', !!busy);
    text.textContent = message;
}

function wireCompose() {
    const area = el('reviewText');
    if (!area) return;

    area.addEventListener('input', () => {
        state.review = area.value;
        updateCounter();
        saveDraft();
    });

    el('copyReview').addEventListener('click', async () => {
        const text = area.value.trim();
        if (!text) {
            toast('The review is still empty', true);
            return;
        }
        const ok = await copyText(text);
        toast(ok ? 'Review copied — now paste it into Google' : 'Copy blocked — select the text manually', !ok);
        logOnce();
    });

    el('openGoogle').addEventListener('click', () => {
        const text = area.value.trim();
        const destination = state.record.destination;
        // Open first (a click must stay synchronous), then copy.
        if (isUsableDestination(destination)) window.open(destination, '_blank', 'noopener');
        if (text) copyText(text);
        toast('Review copied — paste it into the box');
        logOnce();
    });

    el('regenerate').addEventListener('click', () => {
        if (state.generating) return;
        generateReview();
    });
}

function renderThanks() {
    el('reviewRoot').innerHTML = `
        <div class="review-card">
            <div class="review-done">
                <span class="emoji" aria-hidden="true">🙏</span>
                <h2>Thanks for the honesty</h2>
                <p>We would rather fix this than hide it. Tell the team what went wrong — it goes straight to the owner.</p>
            </div>

            <textarea class="review-text" id="privateNote" maxlength="600" aria-label="What could we do better?"
                      placeholder="What could we do better?"></textarea>

            <div class="review-actions">
                <button class="primary-btn" type="button" id="sendPrivate">Send to the team</button>
                ${isUsableDestination(state.record.destination)
            ? '<button class="secondary-btn" type="button" id="stillGoogle">I would still like to review on Google</button>'
            : ''}
            </div>
            <p class="review-note">No public post, no writing tool — just your words to the team.</p>
        </div>`;

    el('sendPrivate').addEventListener('click', async () => {
        const note = el('privateNote').value.trim();
        const button = el('sendPrivate');
        button.disabled = true;
        button.textContent = 'Sending…';
        await logFeedback({
            code: state.code,
            rating: state.rating,
            businessType: state.record.businessType,
            highlights: [...state.highlights],
            note
        });
        renderSent();
    });

    const still = el('stillGoogle');
    if (still) {
        still.addEventListener('click', () => {
            window.open(state.record.destination, '_blank', 'noopener');
        });
    }
}

function renderSent() {
    el('reviewRoot').innerHTML = `
        <div class="review-card">
            <div class="review-done">
                <span class="emoji" aria-hidden="true">✅</span>
                <h2>Sent</h2>
                <p>Your note is with the team. Thanks for the second chance.</p>
                <a class="secondary-btn" href="../index.html">Back to Gamers Paradise</a>
            </div>
        </div>`;
}

// ─── Review drafting ───

function buildPrompt(record, highlights, detail, keywords) {
    const type = businessTypeOf(record.businessType);
    const name = record.businessName || 'this business';
    const lines = [
        `Write one Google review for "${name}", a ${type.label.toLowerCase()} in India.`,
        `The customer rated it five stars and specifically liked: ${highlights.join(', ')}.`
    ];
    if (detail) lines.push(`They asked for this detail to appear naturally: "${detail}".`);
    if (keywords.length) {
        lines.push(`If they fit the sentences, work in at most two of these search phrases: ${keywords.join('; ')}. Never list them, never put them in quotes.`);
    }
    lines.push(
        'Rules: 2-3 sentences, 35-55 words, first person, natural tone like a real customer typing on a phone.',
        'Mention the liked things naturally inside the sentences, never as a list.',
        'Include one small concrete detail that fits the business type.',
        'No emojis, no hashtags, no quotation marks, no greeting, no sign-off, no bullet points.',
        'Never use "As an AI", never sound like a business replying, never mention stars or ratings.',
        'Do not open with the same phrasing every time — vary the wording.',
        'Return only the review text.'
    );
    return lines.join(' ');
}

// Every highlight has several phrasings: two customers who picked the same
// chips must not end up with the same sentence. Google filters near-duplicate
// reviews, so variety here is what keeps the drafts useful.
const DETAILS = {
    'food quality': [
        'The food was fresh and full of flavour.',
        'Everything came out hot and properly seasoned.',
        'The kitchen clearly cares — the food was genuinely good.'
    ],
    'ambiance': [
        'The vibe is relaxed and easy to settle into.',
        'The lighting and music make it a comfortable place to sit.',
        'It still feels calm even when the place is full.'
    ],
    'service': [
        'The staff were attentive without hovering.',
        'Service was quick and nobody rushed us.',
        'The team checked on us at exactly the right moments.'
    ],
    'coffee & drinks': [
        'The drinks were properly made, not rushed.',
        'The coffee came out strong and at the right temperature.',
        'Good drinks, made with actual care.'
    ],
    'value for money': [
        'The bill felt fair for what we got.',
        'Prices are reasonable for the quality on offer.',
        'Good value — we got more than we paid for.'
    ],
    'cleanliness': [
        'The whole place was spotless.',
        'Everything from the tables to the washroom was clean.',
        'Cleanliness stood out — it is clearly maintained daily.'
    ],
    'setup & rigs': [
        'The setups ran smooth for the whole session.',
        'The rigs handled everything without a single stutter.',
        'The gear is properly maintained, not worn out.'
    ],
    'internet speed': [
        'The connection held up with zero lag.',
        'Ping stayed low through a long session.',
        'The internet was stable the entire time.'
    ],
    'friendly staff': [
        'Everyone there was genuinely friendly.',
        'The team made us feel welcome from the door.',
        'The staff remembered us from the last visit.'
    ],
    'snacks & drinks': [
        'The snacks kept us going through the session.',
        'Food came out hot, right in the middle of a match.',
        'The snacks were better than they needed to be.'
    ],
    'styling': [
        'The cut came out exactly how I asked for it.',
        'They listened to what I wanted and delivered it.',
        'Best styling I have had in a long time.'
    ],
    'hygiene': [
        'The tools were properly sanitised.',
        'Clean tools and fresh linen, every single time.',
        'Hygiene is clearly taken seriously here.'
    ],
    'wait time': [
        'The wait was much shorter than I expected.',
        'Got seen right on time, no hanging around.',
        'Quick turnaround without feeling rushed.'
    ],
    'product range': [
        'They had everything I was looking for.',
        'The range is wider than I expected for a shop this size.',
        'Found exactly what I needed in one trip.'
    ],
    'pricing': [
        'The prices were clearly marked and fair.',
        'No surprises at the counter — the pricing is honest.',
        'Cheaper than I expected for this quality.'
    ],
    'store layout': [
        'It was easy to find what I needed.',
        'The shop is laid out so you can actually browse.',
        'Neatly organised, no hunting around.'
    ],
    'billing speed': [
        'Billing was quick and painless.',
        'Paid in under a minute, no queue drama.',
        'Checkout was fast and the staff knew what they were doing.'
    ],
    'quality': [
        'The quality really shows.',
        'It has held up far better than I expected.',
        'The finish and the materials are genuinely good.'
    ]
};

const OPENERS = [
    (name) => `Stopped by ${name} a few days ago and it was a good call.`,
    (name) => `Been coming to ${name} for a while now and it keeps getting better.`,
    (name) => `Finally tried ${name} last week and I get why people recommend it.`,
    (name) => `Spent an evening at ${name} recently and left happy.`,
    (name) => `Was at ${name} with friends over the weekend.`,
    (name) => `Dropped into ${name} on a whim and stayed longer than planned.`
];

const CLOSERS = [
    'Would happily come back, and I would recommend it to anyone nearby.',
    'Will definitely be back — worth the trip.',
    'Already planning my next visit.',
    'Easy recommendation from me.',
    'Good spot to keep in rotation.',
    'No complaints, will be back.'
];

// Search phrases are woven into a sentence, never listed — a keyword dump
// reads like spam to both Google and the next customer.
const KEYWORD_LINES = [
    (kw) => `If you are looking for ${kw}, this is the place.`,
    (kw) => `Came for ${kw} and left happy.`,
    (kw) => `Hard to beat ${kw} around here.`
];

function pick(list) {
    return list[Math.floor(Math.random() * list.length)];
}

function shuffled(list) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const swap = out[i];
        out[i] = out[j];
        out[j] = swap;
    }
    return out;
}

/** "I had the butter chicken" → "butter chicken", so it slots into a sentence. */
function cleanDetail(input) {
    return String(input || '')
        .replace(/^\s*(?:i|we)\s+(?:had|ordered|tried|got|played|bought|went for|got the)\s+/i, '')
        .replace(/^\s*(?:the|a|an)\s+/i, '')
        .replace(/[.!?]+$/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);
}

/** On-device draft, used when the AI writer is blocked or offline. */
function composeLocally(record, highlights, detail) {
    const name = record.businessName || 'this place';
    const keywords = keywordsFor(record);
    const details = shuffled(highlights
        .map((h) => {
            const variants = DETAILS[String(h).toLowerCase()];
            return variants ? pick(variants) : '';
        })
        .filter(Boolean)).slice(0, 2);

    const parts = [pick(OPENERS)(name)];
    if (detail) parts.push(`Came in for ${detail} and it delivered.`);
    parts.push(...details);

    // One keyword sentence at most, and only when the phrase reads naturally.
    const usable = keywords.filter((kw) => kw.length <= 40);
    if (usable.length && Math.random() < 0.75) {
        parts.push(pick(KEYWORD_LINES)(pick(usable)));
    }

    parts.push(pick(CLOSERS));

    // A four-sentence draft reads like an essay on a phone; trim if it runs long.
    if (parts.join(' ').split(/\s+/).length > 62) {
        return [parts[0], ...parts.slice(1, 3), parts[parts.length - 1]]
            .join(' ').replace(/\s+/g, ' ').trim();
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
}

let aiPromise = null;
function loadAiWriter() {
    if (window.puter && window.puter.ai) return Promise.resolve(window.puter);
    if (!aiPromise) {
        aiPromise = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://js.puter.com/v2/';
            script.async = true;
            script.onload = () => (window.puter ? resolve(window.puter) : reject(new Error('missing')));
            script.onerror = () => reject(new Error('blocked'));
            document.head.appendChild(script);
        }).catch(() => null);
    }
    return aiPromise;
}

/** Pulls plain text out of whatever shape the writer replies with. */
function replyText(reply) {
    if (!reply) return '';
    if (typeof reply === 'string') return reply;
    if (typeof reply.text === 'string' && reply.text.trim()) return reply.text;
    if (typeof reply.content === 'string' && reply.content.trim()) return reply.content;
    const message = reply.message || {};
    const content = message.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map((part) => (typeof part === 'string' ? part : (part && part.text) || '')).join(' ');
    }
    return '';
}

/** Trims model chatter, markdown, emojis and hashtags into postable text. */
function cleanReview(raw) {
    let text = String(raw || '').trim();
    if (!text) return '';
    text = text.replace(/```[a-z]*\n?/gi, ' ');
    text = text.replace(/^\s*(sure|certainly|of course|here'?s?)[^.\n]*[.:]\s*/i, '');
    text = text.replace(/^["'“”]+|["'“”]+$/g, '');
    text = text.replace(/#[\w-]+/g, ' ');
    text = text.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '');
    text = text.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\s+/g, ' ').trim();
    const sentences = text.match(/[^.!?]+[.!?]+/g);
    if (sentences && sentences.length > 3) text = sentences.slice(0, 3).join(' ').trim();
    return text;
}

async function askAi(record, highlights, detail) {
    const writer = await loadAiWriter();
    if (!writer || !writer.ai || typeof writer.ai.chat !== 'function') {
        throw new Error('AI writer unavailable');
    }
    const reply = await Promise.race([
        writer.ai.chat(buildPrompt(record, highlights, detail, keywordsFor(record))),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), 22000))
    ]);
    const text = replyText(reply);
    if (!text) throw new Error('empty reply');
    return text;
}

async function generateReview() {
    if (!state.record || state.generating) return;
    const area = el('reviewText');
    if (!area) return;

    const highlights = chosenHighlights();
    const detail = cleanDetail(state.detail);
    state.generating = true;
    setAiState('Writing your draft…', true);

    let text = '';
    try {
        text = cleanReview(await askAi(state.record, highlights, detail));
    } catch (e) {
        console.warn('[qr] AI draft unavailable, composing on-device:', e && e.message);
    }

    if (!text) {
        text = composeLocally(state.record, highlights, detail);
        setAiState('Drafted on this device — the writing tool is unavailable right now.', false);
    } else {
        setAiState('Draft ready — edit it if you like.', false);
    }

    state.review = text;
    state.generating = false;
    area.value = text;
    updateCounter();
    saveDraft();
}

function logOnce() {
    if (state.logged) return;
    state.logged = true;
    // Best-effort: never block the customer if the write is refused.
    logFeedback({
        code: state.code,
        rating: state.rating,
        businessType: state.record.businessType,
        highlights: [...state.highlights],
        reviewText: state.review
    });
}

// ─── Boot ───

async function init() {
    initParticles();

    const params = new URLSearchParams(window.location.search);
    const code = (params.get('a') || params.get('code') || '').trim().toUpperCase();

    if (!code) {
        renderNotice('🔗', 'This link has no code', 'Scan the QR code again, or ask the team for a fresh one.');
        return;
    }
    state.code = code;

    let record = null;
    try {
        record = await getCode(code);
    } catch (e) {
        record = null;
    }

    if (!record) {
        renderNotice('🔍', `Code ${code} is not set up`, 'This card has not been linked yet. Please ask the team.');
        return;
    }
    if (record.active === false) {
        renderNotice('⏸️', 'This card is paused', 'The team has switched this code off. Please ask them for a fresh one.');
        return;
    }

    state.record = record;

    // A plain link code opened on this page still has to work.
    if (record.type !== 'review') {
        if (isUsableDestination(record.destination)) {
            window.location.replace(record.destination);
            return;
        }
        renderNotice('🧭', 'Nothing saved yet', 'This code has no destination. Please ask the team.');
        return;
    }

    // Restore answers if the customer already started in this tab.
    const saved = readDraft();
    if (saved) {
        state.rating = Number(saved.rating) || 0;
        state.detail = String(saved.detail || '');
        state.review = String(saved.review || '');
        (Array.isArray(saved.highlights) ? saved.highlights : [])
            .forEach((h) => state.highlights.add(String(h)));
    }

    if (state.rating === 5 && state.review) {
        renderCompose(true);
        return;
    }

    renderRate();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
