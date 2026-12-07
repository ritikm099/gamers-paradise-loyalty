// ─────────────────────────────────────────────────────────────
// Google review bridge
//
// review.html?a=A121
//   1. Customer taps a star rating.
//   2. They pick what stood out (type-specific questions).
//   3. Five stars → a human-sounding review is drafted for them to
//      copy into Google. Anything lower → private note to the owner.
//
// The draft is composed on the device itself: no AI account, no sign-in,
// no network round-trip. Question options the owner configures are woven
// into the sentences, so the draft still reads specific.
// ─────────────────────────────────────────────────────────────

import {
    getCode, highlightsFor, questionsFor, keywordsFor, barePhrase,
    businessTypeOf, isUsableDestination, logFeedback
} from './qr-data.js';
import { initParticles } from './particles.js';

const el = (id) => document.getElementById(id);

const CAPTIONS = ['Not great', 'Could be better', 'It was okay', 'Really good', 'Loved it'];

// One extra prompt so every draft has a concrete detail in it — specifics
// are what survive Google's duplicate-review filter.
const state = {
    code: '',
    record: null,
    rating: 0,
    highlights: new Set(),
    // Typed "Other" answers; a preset list never covers every game or dish.
    others: [],
    review: '',
    tone: '',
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

// Synchronous copy, used first because it works while this tab still has
// focus. Chrome rejects the async clipboard API with "document is not
// focused" once a new tab takes focus, and a hidden textarea cannot be
// selected in a background tab either — so the write has to happen before
// window.open steals focus, not after.
function copyTextSync(text) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.setAttribute('aria-hidden', 'true');
    area.style.position = 'fixed';
    area.style.top = '-100px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    let ok = false;
    try {
        ok = document.execCommand('copy');
    } catch (e) {
        ok = false;
    }
    area.remove();
    return ok;
}

async function copyText(text) {
    if (copyTextSync(text)) return true;
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch (e) { /* nothing left to try */ }
    return false;
}

function businessName() {
    const name = state.record && state.record.businessName;
    return name ? String(name) : 'this place';
}

function chosenHighlights() {
    const picked = [...state.highlights, ...state.others].filter(Boolean);
    if (picked.length) return picked;
    // Nothing picked: fall back to the first option of the first two
    // questions so the draft still has something concrete to say.
    const groups = questionsFor(state.record);
    if (groups.length) {
        return groups.slice(0, 2).map((g) => g.options[0] || g.label).filter(Boolean);
    }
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
            others: state.others,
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

function chipMarkup(value) {
    return `<button class="review-chip" type="button" data-highlight="${escapeHtml(value)}"
                aria-pressed="false">${escapeHtml(value)}</button>`;
}

/**
 * Questions render as their own chip groups. Codes created before questions
 * existed (and type defaults) fall back to one “What stood out?” row.
 */
function questionsMarkup() {
    const groups = questionsFor(state.record);
    const withOptions = groups.filter((g) => g.options.length);
    const labelOnly = groups.filter((g) => !g.options.length).map((g) => g.label);

    if (!withOptions.length) {
        const chips = labelOnly.length ? labelOnly : highlightsFor(state.record);
        return `<div class="review-q__title">What stood out?</div>
                <div class="chips">${chips.map(chipMarkup).join('')}</div>`;
    }

    const blocks = withOptions.map((group) => `
        <div class="review-q__group">
            <div class="review-q__title">${escapeHtml(group.label || 'What stood out?')}</div>
            <div class="chips">
                ${group.options.map(chipMarkup).join('')}
                <button class="review-chip review-chip--other" type="button" data-other aria-pressed="false">
                    Other
                </button>
            </div>
            <div class="review-q__other" hidden>
                <input type="text" maxlength="40" autocomplete="off"
                    placeholder="Something else — type it here" aria-label="Other answer">
            </div>
        </div>`).join('');

    const extra = labelOnly.length
        ? `<div class="review-q__group">
               <div class="review-q__title">Also good</div>
               <div class="chips">${labelOnly.map(chipMarkup).join('')}</div>
           </div>`
        : '';

    return blocks + extra;
}

function renderRate() {
    const type = businessTypeOf(state.record && state.record.businessType);
    const name = state.record.businessName || '';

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
                ${questionsMarkup()}
                <div class="review-detail-field" id="reviewDetailField" hidden>
                    <div class="review-q__title">Any feedback for us?</div>
                    <input class="review-detail" id="reviewDetail" type="text" maxlength="60"
                        aria-label="Any feedback for us" autocomplete="off">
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

    el('reviewRoot').querySelectorAll('.review-chip[data-highlight]').forEach((chip) => {
        chip.addEventListener('click', () => {
            const value = chip.dataset.highlight;
            const on = chip.getAttribute('aria-pressed') === 'true';
            chip.setAttribute('aria-pressed', String(!on));
            if (on) state.highlights.delete(value);
            else state.highlights.add(value);
            saveDraft();
        });
    });

    // "Other": reveals a free-text box under the question's chips. The typed
    // phrases join the picked options when the draft is composed.
    const otherInputs = [...el('reviewRoot').querySelectorAll('.review-q__other input')];

    // Kept aligned to the inputs (empty strings included) so an answer typed
    // on the second question is not restored into the first one's box.
    function syncOthers() {
        state.others = otherInputs.map((input) => input.value.trim());
        saveDraft();
    }

    el('reviewRoot').querySelectorAll('[data-other]').forEach((chip) => {
        chip.addEventListener('click', () => {
            const group = chip.closest('.review-q__group');
            const wrap = group && group.querySelector('.review-q__other');
            if (!wrap) return;
            const open = chip.getAttribute('aria-pressed') !== 'true';
            chip.setAttribute('aria-pressed', String(open));
            wrap.hidden = !open;
            if (open) {
                const input = wrap.querySelector('input');
                if (input) input.focus();
            } else {
                const input = wrap.querySelector('input');
                if (input) input.value = '';
                syncOthers();
            }
        });
    });

    otherInputs.forEach((input) => input.addEventListener('input', syncOthers));

    const detailNode = el('reviewDetail');
    if (detailNode) {
        detailNode.addEventListener('input', () => {
            state.detail = detailNode.value;
            saveDraft();
        });
    }

    cont.addEventListener('click', () => {
        if (!state.rating) return;
        // Capture the "Other" boxes before this view is replaced by the draft.
        state.others = otherInputs.map((input) => input.value.trim());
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
        el('reviewRoot').querySelectorAll('.review-chip[data-highlight]').forEach((chip) => {
            chip.setAttribute('aria-pressed', String(state.highlights.has(chip.dataset.highlight)));
        });
        if (detailNode) detailNode.value = state.detail;
        // Bring back typed "Other" answers with their boxes open.
        state.others.forEach((value, index) => {
            const input = otherInputs[index];
            if (!input || !value) return;
            input.value = value;
            const wrap = input.closest('.review-q__other');
            if (!wrap) return;
            wrap.hidden = false;
            const chip = wrap.closest('.review-q__group').querySelector('[data-other]');
            if (chip) chip.setAttribute('aria-pressed', 'true');
        });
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
                <span id="aiText">Drafting…</span>
            </div>

            <textarea class="review-text" id="reviewText" aria-label="Your review" maxlength="600"
                      placeholder="Your review will appear here…"></textarea>

            <div class="review-meta">
                <span class="review-counter" id="reviewCounter" aria-live="polite"></span>
            </div>

            <div class="review-actions">
                <button class="primary-btn" type="button" id="copyReview">Copy review</button>
                <button class="primary-btn" type="button" id="openGoogle" ${hasDestination ? '' : 'disabled'}>
                    Copy &amp; open Google review
                </button>
                <button class="secondary-btn" type="button" id="regenerate">Write another version</button>
            </div>

            ${hasDestination ? '' : `<p class="review-note">The Google review link is not saved on this card yet —
                copy your review and paste it straight into Google Maps.</p>`}

            <ol class="review-steps">
                <li>Tap <strong>Copy &amp; open Google review</strong>.</li>
                <li>On Google, tap the review box and choose <strong>Paste</strong>
                    (or long-press → Paste).</li>
                <li>Post. That is it.</li>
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

        if (!text) {
            toast('Write a line first — there is nothing to copy', true);
            return;
        }

        // Copy first, open second. Copying after window.open looks tidier but
        // silently fails: the new tab has focus, so the browser refuses the
        // clipboard write and Google's box pastes nothing. Both calls still
        // run inside the click, so the popup is not blocked either.
        const ok = copyTextSync(text);
        const opened = isUsableDestination(destination);
        if (opened) window.open(destination, '_blank', 'noopener');

        if (!ok) {
            copyText(text).then((late) => {
                if (!late) toast('Could not copy automatically — select the text and copy', true);
            });
        } else if (!opened) {
            // Nothing stole focus, so this toast is actually visible.
            toast('✓ Review copied — paste it into Google Maps');
        }

        // Copying is what we came for, so say so on the button too: people
        // come back to this tab after posting and want to know it happened.
        const button = el('openGoogle');
        if (button && button.dataset.done !== '1') {
            button.dataset.done = '1';
            button.textContent = 'Opened Google — review copied';
            setTimeout(() => {
                if (button) button.textContent = 'Copy & open Google review';
                if (button) delete button.dataset.done;
            }, 6000);
        }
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
            <p class="review-note">No public post — just your words to the team.</p>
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
    (name) => `Dropped into ${name} on a whim and stayed longer than planned.`,
    (name) => `Quick visit to ${name} turned into a couple of hours.`,
    (name) => `Took a friend along to ${name} and we both enjoyed it.`,
    (name) => `Have been to ${name} a handful of times now and it is consistent.`,
    (name) => `${name} has become my usual spot for this.`,
    (name) => `Walked into ${name} not expecting much and was pleasantly surprised.`,
    (name) => `Third visit to ${name} this month, so that says something.`
];

const CLOSERS = [
    'Would happily come back, and I would recommend it to anyone nearby.',
    'Will definitely be back — worth the trip.',
    'Already planning my next visit.',
    'Easy recommendation from me.',
    'Good spot to keep in rotation.',
    'No complaints, will be back.',
    'Solid choice if you are in the area.',
    'Happy to have found this one.',
    'Worth the drive, honestly.',
    'Will be bringing more people next time.',
    'Left with no complaints at all.',
    'Can see myself coming back often.'
];

// Search phrases are woven into a sentence, never listed — a keyword dump
// reads like spam to both Google and the next customer.
const KEYWORD_LINES = [
    (kw) => `If you are after ${kw}, this is the place.`,
    (kw) => `Came for ${kw} and left happy.`,
    (kw) => `This is my go-to for ${kw} now.`,
    (kw) => `Worth it just for ${kw}.`,
    (kw) => `Came in for ${kw} and stayed for everything else.`,
    (kw) => `Hard to beat ${kw} around here.`
];

// The one detail the customer typed in, phrased four ways.
const DETAIL_LINES = [
    (detail) => `Came in for ${detail} and it delivered.`,
    (detail) => `Ordered ${detail} and it was exactly right.`,
    (detail) => `The ${detail} is the reason I will be back.`,
    (detail) => `Went specifically for ${detail} — no regrets.`
];

// Options the owner configures are noun phrases, so they slot into these.
const OPTION_LINES = [
    (option) => `The ${option} really stood out.`,
    (option) => `What stood out most was the ${option}.`,
    (option) => `We especially liked the ${option}.`,
    (option) => `The ${option} alone is worth coming back for.`,
    (option) => `Honestly, the ${option} made the visit.`
];

// Two extra voices. Plain English reads like a normal customer; the other two
// keep the drafts from all reading the same after the tenth sticker is scanned,
// without ever changing what the customer actually said.
const GENZ_OPENERS = [
    (name) => `Okay so ${name} is actually goated.`,
    (name) => `ngl ${name} was a whole vibe.`,
    (name) => `Went to ${name} with the squad and it did not disappoint.`,
    (name) => `Pulled up to ${name} last weekend and honestly, no regrets.`,
    (name) => `${name} understood the assignment.`,
    (name) => `Lowkey ${name} is one of the better spots around here.`,
    (name) => `Not me coming back to ${name} for the third time this month.`,
    (name) => `${name}? Yeah, that was a W.`
];

const GENZ_CLOSERS = [
    '10/10 would go again.',
    'Yeah I am definitely coming back.',
    'Adding this to the rotation fr.',
    'Go, you will get it.',
    'No notes, honestly.',
    'That is all. Five stars.',
    'Will be back with more people next time.',
    'Worth it fr.'
];

const GENZ_KEYWORD_LINES = [
    (kw) => `If you are looking for ${kw}, this is it.`,
    (kw) => `Came for ${kw}, stayed for the vibes.`,
    (kw) => `${kw} here is actually elite.`,
    (kw) => `${kw} did not miss.`
];

const GENZ_DETAIL_LINES = [
    (detail) => `Got ${detail} and it slapped.`,
    (detail) => `Tried ${detail} and yeah, that was the move.`,
    (detail) => `${detail} was genuinely the highlight.`,
    (detail) => `Went specifically for ${detail} and it was worth it.`
];

const GENZ_OPTION_LINES = [
    (option) => `The ${option}?? elite.`,
    (option) => `The ${option} was the best part honestly.`,
    (option) => `The ${option} carried the whole visit.`,
    (option) => `We were there mostly for the ${option} and it delivered.`
];

const HINGLISH_OPENERS = [
    (name) => `Kal hi ${name} gaya tha and honestly mast laga.`,
    (name) => `${name} ka vibe accha hai, main regularly aata hoon.`,
    (name) => `Doston ke saath ${name} gaye the aur sab ko pasand aaya.`,
    (name) => `${name} pehli baar try kiya aur ab samajh aa gaya log kyun recommend karte hain.`,
    (name) => `${name} mein time kaise nikal gaya pata hi nahi chala.`,
    (name) => `${name} ab mera default spot ban gaya hai.`
];

const HINGLISH_CLOSERS = [
    'Dobara pakka aaunga.',
    'Sabko recommend karunga, no doubt.',
    'Paisa vasool tha.',
    'Achhi jagah hai, zaroor try karo.',
    'Next time aur logon ko leke aaunga.',
    'Koi complaint nahi, full paisa vasool.',
    'Ghar ke paas hota to roz aata.'
];

const HINGLISH_KEYWORD_LINES = [
    (kw) => `${kw} ke liye best jagah hai ye.`,
    (kw) => `${kw} ke liye hi aaya tha, pasand aa gaya.`,
    (kw) => `${kw} chahiye to yahi aao.`
];

const HINGLISH_DETAIL_LINES = [
    (detail) => `${detail} order kiya tha aur bilkul sahi tha.`,
    (detail) => `${detail} ke liye hi gaya tha, worth tha.`,
    (detail) => `${detail} hi dobara aane ki wajah hai.`
];

const HINGLISH_OPTION_LINES = [
    (option) => `${option} sabse best tha.`,
    (option) => `${option} ke liye hi log aate hain lagta hai.`,
    (option) => `${option} honestly visit ka highlight tha.`
];

const BANKS = {
    plain: {
        openers: OPENERS,
        closers: CLOSERS,
        keyword: KEYWORD_LINES,
        detail: DETAIL_LINES,
        option: OPTION_LINES
    },
    genz: {
        openers: GENZ_OPENERS,
        closers: GENZ_CLOSERS,
        keyword: GENZ_KEYWORD_LINES,
        detail: GENZ_DETAIL_LINES,
        option: GENZ_OPTION_LINES
    },
    hinglish: {
        openers: HINGLISH_OPENERS,
        closers: HINGLISH_CLOSERS,
        keyword: HINGLISH_KEYWORD_LINES,
        detail: HINGLISH_DETAIL_LINES,
        option: HINGLISH_OPTION_LINES
    }
};

const TONE_LABELS = { plain: 'plain', genz: 'casual', hinglish: 'Hinglish' };
let lastTone = '';

/** Random voice, never the same one twice in a row. */
function pickTone() {
    const tones = Object.keys(BANKS).filter((tone) => tone !== lastTone);
    const tone = pick(tones.length ? tones : Object.keys(BANKS));
    lastTone = tone;
    return tone;
}

function pick(list) {
    return list[Math.floor(Math.random() * list.length)];
}

/** Picks anything but the previous index, so two drafts never open alike. */
function pickFresh(list, previous) {
    if (list.length < 2) return 0;
    let index = Math.floor(Math.random() * list.length);
    if (previous >= 0 && index === previous) index = (index + 1) % list.length;
    return index;
}

let lastOpener = -1;
let lastCloser = -1;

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

/** Builds the draft on the device — no account, no network, no sign-in. */
function composeLocally(record, highlights, detail, tone) {
    const bank = BANKS[tone] || BANKS.plain;
    const name = record.businessName || 'this place';
    const keywords = keywordsFor(record);

    // A selected option is already a phrase ("butter chicken"); a known chip
    // label ("Food quality") still resolves through the DETAILS sentences.
    const phrases = [];
    const details = [];
    highlights.forEach((item) => {
        const variants = DETAILS[String(item || '').toLowerCase()];
        if (variants) details.push(pick(variants));
        else {
            const phrase = barePhrase(item);
            if (phrase) phrases.push(phrase);
        }
    });

    // Different template per option: two "really stood out" sentences in a
    // row is exactly what makes a draft read machine-made.
    const optionTemplates = shuffled(bank.option);
    const optionSentences = shuffled([...new Set(phrases)])
        .slice(0, 2)
        .map((phrase, index) => optionTemplates[index % optionTemplates.length](phrase));
    const detailSentences = shuffled(details).slice(0, 2);

    const openerIndex = pickFresh(bank.openers, lastOpener);
    lastOpener = openerIndex;
    const closerIndex = pickFresh(bank.closers, lastCloser);
    lastCloser = closerIndex;

    const parts = [bank.openers[openerIndex](name)];
    if (detail) parts.push(pick(bank.detail)(detail));
    parts.push(...optionSentences);
    // One generic sentence at most when the customer already gave options.
    parts.push(...detailSentences.slice(0, optionSentences.length ? 1 : 2));

    // One keyword sentence at most, and only when the phrase reads naturally.
    const usable = keywords.filter((kw) => kw.length <= 40);
    if (usable.length && Math.random() < 0.75) {
        parts.push(pick(bank.keyword)(pick(usable)));
    }

    parts.push(bank.closers[closerIndex]);

    // A four-sentence draft reads like an essay on a phone; trim if it runs long.
    if (parts.join(' ').split(/\s+/).length > 62) {
        return [parts[0], ...parts.slice(1, 3), parts[parts.length - 1]]
            .join(' ').replace(/\s+/g, ' ').trim();
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function generateReview() {
    if (!state.record) return;
    const area = el('reviewText');
    if (!area) return;

    // A fresh voice each time: plain, casual/Gen-Z, or Hinglish. "Write
    // another version" therefore changes more than the wording.
    const tone = pickTone();
    const text = composeLocally(state.record, chosenHighlights(), cleanDetail(state.detail), tone);

    state.review = text;
    state.tone = tone;
    state.generating = false;
    area.value = text;
    updateCounter();
    saveDraft();
    setAiState(`Drafted on this device — ${TONE_LABELS[tone]} voice. Edit it if you like.`, false);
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
        state.others = (Array.isArray(saved.others) ? saved.others : []).map((value) => String(value));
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
