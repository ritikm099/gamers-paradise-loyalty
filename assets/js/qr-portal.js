// ─────────────────────────────────────────────────────────────
// QR studio (portal)
// State → render() → DOM. No framework, matching menu.js.
//
// The printed sticker never changes: every code resolves through
// go.html, so editing a destination here instantly re-points a
// code that is already on a table.
// ─────────────────────────────────────────────────────────────

import {
    getCodes, getSettings, saveCode, deleteCode, saveSettings,
    newCodeId, normalizeDestination, isUsableDestination, hostOf,
    qrLink, reviewLink, BUSINESS_TYPES, QR_TYPES
} from './qr-data.js';
import { initParticles } from './particles.js';

const el = (id) => document.getElementById(id);

const state = {
    codes: [],
    query: '',
    type: 'all',
    base: defaultBase(),
    offline: false
};

// ─── Helpers ───

function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

/** Base URL implied by where this page is served from (/qrcode). */
function defaultBase() {
    const folder = window.location.pathname.replace(/\/[^/]*$/, '');
    return window.location.origin + (folder && folder !== '/' ? folder.replace(/\/+$/, '') : '');
}

let toastTimer = null;
function toast(message, isError = false) {
    const node = el('qrToast');
    if (!node) return;
    node.textContent = message;
    node.classList.toggle('error', !!isError);
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 2800);
}

async function copyText(text) {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch (e) { /* falls through to the execCommand path */ }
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

// ─── QR rendering (vendored library, hosted-image fallback) ───

// The library is committed in assets/vendor: the old CDN URL
// (qrcode@1.5.4/build/qrcode.min.js) does not exist, so loading it always
// failed and every sticker fell back to a hosted image with no code under it.
let qrPromise = null;
function loadQrLib() {
    if (window.qrcode) return Promise.resolve(window.qrcode);
    if (!qrPromise) {
        qrPromise = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = new URL('../vendor/qrcode.min.js', import.meta.url).href;
            script.async = true;
            script.onload = () => (window.qrcode ? resolve(window.qrcode) : reject(new Error('missing')));
            script.onerror = () => reject(new Error('blocked'));
            document.head.appendChild(script);
        }).catch(() => null);
    }
    return qrPromise;
}

/** Paints the QR modules onto a canvas at (roughly) the requested size. */
function qrCanvasFor(lib, text, size, margin = 2) {
    const qr = lib(0, 'M');
    qr.addData(text);
    qr.make();

    const count = qr.getModuleCount();
    const cell = Math.max(1, Math.round(size / (count + margin * 2)));
    const side = cell * (count + margin * 2);
    const offset = cell * margin;

    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, side, side);
    ctx.fillStyle = '#000000';
    for (let row = 0; row < count; row++) {
        for (let col = 0; col < count; col++) {
            if (qr.isDark(row, col)) {
                ctx.fillRect(offset + col * cell, offset + row * cell, cell, cell);
            }
        }
    }
    return canvas;
}

function hostedQr(text, size) {
    return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=1&ecc=M&data=${encodeURIComponent(text)}`;
}

async function drawQr(node, text, size) {
    if (!node) return;
    const lib = await loadQrLib();
    node.textContent = '';
    if (lib) {
        try {
            const canvas = qrCanvasFor(lib, text, size, 1);
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', 'QR code');
            node.appendChild(canvas);
            return;
        } catch (e) { /* fall back to the hosted image below */ }
    }
    const img = document.createElement('img');
    img.alt = 'QR code';
    img.loading = 'lazy';
    img.src = hostedQr(text, size);
    node.appendChild(img);
}

/**
 * Stickers get printed in batches and a pile of identical QR squares cannot be
 * told apart, so the code (D158) is burned into the PNG under the QR. It sits
 * outside the quiet zone, which keeps the symbol scannable.
 *
 * The QR is drawn onto a canvas with the library and then copied canvas-to-canvas,
 * so there is no <img> load in between that could silently never finish and drop
 * the caption.
 */
function composeCodeCaption(qrCanvas, code) {
    const size = qrCanvas.width || 1024;
    const pad = Math.round(size * 0.05);
    const captionSize = Math.round(size * 0.15);
    const captionGap = Math.round(size * 0.04);

    const canvas = document.createElement('canvas');
    canvas.width = size + pad * 2;
    canvas.height = pad + size + captionGap + captionSize + pad;

    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(qrCanvas, pad, pad, size, size);

    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${captionSize}px system-ui, -apple-system, "Segoe UI", Arial, sans-serif`;
    ctx.fillText(
        String(code || '').toUpperCase(),
        canvas.width / 2,
        pad + size + captionGap + captionSize / 2
    );
    return canvas;
}

async function downloadPng(record, button) {
    const text = qrLink(state.base, record.code);
    const lib = await loadQrLib();
    if (!lib) {
        window.open(hostedQr(text, 1024), '_blank', 'noopener');
        toast('QR library blocked — save the image that opened', true);
        return;
    }
    if (button) button.disabled = true;
    try {
        const qrCanvas = qrCanvasFor(lib, text, 1024, 2);
        // The caption is a nicety: a QR without it still scans, so never fail
        // the download over it.
        let dataUrl = qrCanvas.toDataURL('image/png');
        try {
            dataUrl = composeCodeCaption(qrCanvas, record.code).toDataURL('image/png');
        } catch (e) { /* keep the plain QR */ }
        const link = document.createElement('a');
        link.href = dataUrl;
        link.download = `qr-${record.code}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        toast(`qr-${record.code}.png downloaded`);
    } catch (e) {
        toast('Could not build the PNG', true);
    } finally {
        if (button) button.disabled = false;
    }
}

// ─── Filtering ───

function visibleCodes() {
    const q = state.query.trim().toLowerCase();
    return state.codes
        .filter((c) => state.type === 'all' || c.type === state.type)
        .filter((c) => {
            if (!q) return true;
            const hay = `${c.code || ''} ${c.label || ''} ${c.destination || ''} ${c.businessName || ''}`;
            return hay.toLowerCase().includes(q);
        })
        .sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
}

// ─── Rendering ───

function renderFilters() {
    const counts = {
        all: state.codes.length,
        link: state.codes.filter((c) => c.type === 'link').length,
        review: state.codes.filter((c) => c.type === 'review').length
    };
    const filters = [
        { id: 'all', label: 'All codes' },
        { id: 'link', label: 'Links' },
        { id: 'review', label: 'Review bridge' }
    ];
    el('qrFilters').innerHTML = filters.map((f) => `
        <button class="qr-filter" type="button" data-type="${f.id}"
                aria-pressed="${state.type === f.id}">${escapeHtml(f.label)} · ${counts[f.id]}</button>
    `).join('');
}

function cardHtml(record) {
    const review = record.type === 'review';
    const active = record.active !== false;
    const link = qrLink(state.base, record.code);
    const destination = record.destination
        ? hostOf(record.destination)
        : (review ? 'Google review link not set' : 'No destination set');
    return `
    <article class="qr-card" data-code="${escapeHtml(record.code)}">
        <div class="qr-card__thumb" data-qr="${escapeHtml(link)}"></div>
        <div class="qr-card__body">
            <div class="qr-card__head">
                <span class="qr-code-id">${escapeHtml(record.code)}</span>
                <span class="qr-pill ${review ? 'review' : 'link'}">${review ? 'Review' : 'Link'}</span>
                ${active ? '' : '<span class="qr-pill off">Paused</span>'}
            </div>
            <span class="qr-card__label">${escapeHtml(record.label || record.code)}</span>
            <span class="qr-card__dest">
                <span class="dot${active ? '' : ' off'}"></span>${escapeHtml(destination)}
            </span>
            <div class="qr-card__actions">
                <button class="qr-act primary" type="button" data-act="edit">Edit</button>
                <button class="qr-act" type="button" data-act="png">PNG</button>
                <button class="qr-act" type="button" data-act="copy">Copy link</button>
                <button class="qr-act" type="button" data-act="test">Test</button>
            </div>
        </div>
    </article>`;
}

function renderEmpty() {
    const node = el('qrEmpty');
    const total = visibleCodes().length;
    if (state.codes.length === 0) {
        node.hidden = false;
        node.innerHTML = `
            <span class="emoji" aria-hidden="true">🎟️</span>
            <strong>No codes yet</strong>
            <p>Create your first code, print it, and stick it on a table or the counter. You can re-point it any
                time without reprinting.</p>
            <div class="qr-form-actions" style="justify-content:center">
                <button class="primary-btn" type="button" data-act="new" style="max-width:220px">Create A121</button>
            </div>`;
        return;
    }
    if (total === 0) {
        node.hidden = false;
        node.innerHTML = `
            <span class="emoji" aria-hidden="true">🔍</span>
            <strong>Nothing matches</strong>
            <p>Try a different code, label or destination.</p>`;
        return;
    }
    node.hidden = true;
}

function renderGrid() {
    const grid = el('qrGrid');
    const list = visibleCodes();
    grid.innerHTML = list.map(cardHtml).join('');
    grid.querySelectorAll('[data-qr]').forEach((node) => drawQr(node, node.dataset.qr, 240));
    renderEmpty();
}

function render() {
    renderFilters();
    renderGrid();
}

// ─── Editor ───

function blankDraft() {
    return {
        isNew: true,
        code: newCodeId(state.codes),
        label: '',
        type: 'link',
        destination: '',
        businessType: 'cafe-restaurant',
        businessName: '',
        questions: [{ label: '', options: '' }],
        keywords: '',
        active: true
    };
}

function draftFrom(record) {
    return {
        isNew: false,
        code: record.code,
        label: record.label || '',
        type: record.type === 'review' ? 'review' : 'link',
        destination: record.destination || '',
        businessType: record.businessType || 'cafe-restaurant',
        businessName: record.businessName || '',
        questions: questionsFromRecord(record),
        keywords: Array.isArray(record.keywords) ? record.keywords.join(', ') : '',
        active: record.active !== false
    };
}

/**
 * Questions with options are the current shape; codes saved earlier only had
 * a flat list of highlights, so those become label-only questions.
 */
function questionsFromRecord(record) {
    const saved = Array.isArray(record.questions) ? record.questions : [];
    const rows = saved.map((q) => ({
        label: String((q && q.label) || ''),
        options: Array.isArray(q && q.options) ? q.options.join('; ') : ''
    }));
    if (rows.length) return rows;

    const highlights = Array.isArray(record.highlights) ? record.highlights : [];
    const fromHighlights = highlights.map((h) => ({ label: String(h), options: '' }));
    return fromHighlights.length ? fromHighlights : [{ label: '', options: '' }];
}

function questionRows(rows) {
    return rows.map((row) => `
        <div class="qr-question">
            <input class="qr-q-label" data-qfield="label" value="${escapeHtml(row.label)}"
                placeholder="What did you enjoy?" maxlength="60" aria-label="Question">
            <input class="qr-q-options" data-qfield="options" value="${escapeHtml(row.options)}"
                placeholder="Valorant; CSGO; GTA6; WWE" aria-label="Options, separated by semicolons">
            <button class="qr-q-del" type="button" data-qdel aria-label="Remove question">✕</button>
        </div>`).join('');
}

function editorHtml(draft) {
    const options = BUSINESS_TYPES.map((t) => `
        <option value="${t.id}"${t.id === draft.businessType ? ' selected' : ''}>${escapeHtml(t.label)}</option>
    `).join('');

    return `
    <h3>${draft.isNew ? 'New QR code' : `Edit ${escapeHtml(draft.code)}`}</h3>
    <div class="qr-preview">
        <div class="qr-preview__canvas" data-qr-preview></div>
        <div class="qr-preview__meta">
            <strong>${escapeHtml(draft.code)}</strong>
            <code data-qr-link>${escapeHtml(qrLink(state.base, draft.code))}</code>
        </div>
    </div>
    <form id="qrForm" novalidate>
        <div class="qr-row">
            <div class="qr-field">
                <label for="fCode">Code</label>
                <input id="fCode" name="code" value="${escapeHtml(draft.code)}" maxlength="12"
                    autocapitalize="characters" autocomplete="off" required ${draft.isNew ? '' : 'readonly'}>
                <span class="hint">${draft.isNew
            ? 'Printed on the sticker. 3–12 letters or numbers.'
            : 'Fixed once printed — create a new code instead.'}</span>
            </div>
            <div class="qr-field">
                <label for="fLabel">Label</label>
                <input id="fLabel" name="label" value="${escapeHtml(draft.label)}" maxlength="60"
                    placeholder="Table 4, counter, bill tray" autocomplete="off">
                <span class="hint">Only you see this.</span>
            </div>
        </div>

        <div class="qr-field">
            <label>What opens after the scan?</label>
            <div class="qr-types" role="group" aria-label="QR code type">
                ${QR_TYPES.map((t) => `
                    <button class="qr-type" type="button" data-type="${t.id}"
                            aria-pressed="${t.id === draft.type}">
                        <strong>${escapeHtml(t.label)}</strong>
                        <span>${escapeHtml(t.hint)}</span>
                    </button>`).join('')}
            </div>
        </div>

        <div class="qr-field" data-when="all">
            <label for="fDest" data-dest-label>Destination URL</label>
            <input id="fDest" name="destination" value="${escapeHtml(draft.destination)}"
                placeholder="https://instagram.com/gamersparadise" inputmode="url" autocomplete="off">
            <span class="hint" data-dest-hint></span>
        </div>

        <div data-when="review">
            <div class="qr-row">
                <div class="qr-field">
                    <label for="fBiz">Business name</label>
                    <input id="fBiz" name="businessName" value="${escapeHtml(draft.businessName)}" maxlength="60"
                        placeholder="Gamers Paradise" autocomplete="off">
                </div>
                <div class="qr-field">
                    <label for="fBizType">Business type</label>
                    <select id="fBizType" name="businessType">${options}</select>
                </div>
            </div>
            <div class="qr-field">
                <label>Feedback questions</label>
                <div class="qr-questions" id="fQuestions">${questionRows(draft.questions)}</div>
                <button class="ghost-btn" type="button" id="fAddQuestion">+ Add question</button>
                <span class="hint">Separate the options with <strong>;</strong> — those phrases are woven into
                    the draft, and the customer also gets an “Other” box to type their own.
                    Example: “Which games did you play?” with “Valorant; CSGO; GTA6; WWE”.
                    Leave options blank for a single yes/no chip.</span>
            </div>
            <div class="qr-field">
                <label for="fKeywords">Google keywords</label>
                <input id="fKeywords" name="keywords" value="${escapeHtml(draft.keywords)}"
                    placeholder="240Hz gaming setups, butter chicken, gaming cafe in Bhubaneswar"
                    autocomplete="off">
                <span class="hint">Phrases people actually type into Google Maps. They are woven into the draft
                    review — never pasted as a list. Two or three is plenty.</span>
            </div>
        </div>

        <label class="qr-switch">
            <input type="checkbox" name="active" ${draft.active ? 'checked' : ''}>
            <span class="track" aria-hidden="true"></span>
            <span>Active — customers can scan it</span>
        </label>

        <div class="alert alert-error" id="qrFormError" role="alert"></div>

        <div class="qr-form-actions">
            <button class="primary-btn" type="submit">${draft.isNew ? 'Create code' : 'Save changes'}</button>
            <button class="secondary-btn" type="button" id="qrPreviewReview">Preview</button>
            ${draft.isNew ? '' : '<button class="ghost-btn" type="button" id="qrDelete">Delete</button>'}
        </div>
    </form>`;
}

function fail(message) {
    const node = el('qrFormError');
    if (!node) return;
    node.textContent = message;
    node.classList.add('show');
}

function openEditor(record) {
    const draft = record ? draftFrom(record) : blankDraft();
    el('qrEditorBody').innerHTML = editorHtml(draft);
    el('qrEditor').classList.add('show');
    wireEditor(draft);
    drawQr(el('qrEditorBody').querySelector('[data-qr-preview]'), qrLink(state.base, draft.code), 220);
    const label = el('fLabel');
    if (label) setTimeout(() => label.focus(), 60);
}

function closeEditor() {
    el('qrEditor').classList.remove('show');
    el('qrEditorBody').innerHTML = '';
}

function wireEditor(draft) {
    let currentType = draft.type;

    const typeButtons = [...el('qrEditorBody').querySelectorAll('.qr-type')];
    const destLabel = el('qrEditorBody').querySelector('[data-dest-label]');
    const destHint = el('qrEditorBody').querySelector('[data-dest-hint]');
    const previewBtn = el('qrPreviewReview');

    function applyType(type) {
        currentType = type;
        typeButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.type === type)));
        el('qrEditorBody').querySelectorAll('[data-when]').forEach((node) => {
            const want = node.dataset.when;
            node.style.display = want === 'all' || want === type ? '' : 'none';
        });
        if (type === 'review') {
            destLabel.textContent = 'Google review link';
            destHint.textContent = 'The link that opens Google’s review box (g.page/…/review). The draft review is copied before it opens.';
        } else {
            destLabel.textContent = 'Destination URL';
            destHint.textContent = 'Any website, Instagram profile, WhatsApp chat or Google Maps link. "@handle" also works.';
        }
        if (previewBtn) previewBtn.style.display = type === 'review' ? '' : 'none';
    }

    typeButtons.forEach((button) => {
        button.addEventListener('click', () => applyType(button.dataset.type));
    });
    applyType(currentType);

    const codeInput = el('fCode');
    const linkNode = el('qrEditorBody').querySelector('[data-qr-link]');
    const previewNode = el('qrEditorBody').querySelector('[data-qr-preview]');
    let previewTimer = null;
    codeInput.addEventListener('input', () => {
        const code = codeInput.value.trim().toUpperCase() || '$';
        if (linkNode) linkNode.textContent = qrLink(state.base, code);
        clearTimeout(previewTimer);
        previewTimer = setTimeout(() => drawQr(previewNode, qrLink(state.base, code), 220), 260);
    });

    if (previewBtn) {
        previewBtn.addEventListener('click', () => {
            const code = codeInput.value.trim().toUpperCase();
            if (!code) return;
            window.open(reviewLink(state.base, code), '_blank', 'noopener');
        });
    }

    // Question rows: add, remove, and keep at least one row in the editor.
    const questionsBox = el('fQuestions');
    const addQuestion = el('fAddQuestion');
    if (addQuestion && questionsBox) {
        addQuestion.addEventListener('click', () => {
            questionsBox.insertAdjacentHTML('beforeend', questionRows([{ label: '', options: '' }]));
            const rows = questionsBox.querySelectorAll('.qr-question');
            const added = rows[rows.length - 1];
            if (added) added.querySelector('.qr-q-label').focus();
        });
    }
    if (questionsBox) {
        questionsBox.addEventListener('click', (event) => {
            const btn = event.target.closest('[data-qdel]');
            if (!btn) return;
            const row = btn.closest('.qr-question');
            const rows = questionsBox.querySelectorAll('.qr-question');
            if (rows.length <= 1) {
                row.querySelectorAll('input').forEach((input) => { input.value = ''; });
                return;
            }
            row.remove();
        });
    }

    const deleteBtn = el('qrDelete');
    if (deleteBtn) {
        deleteBtn.addEventListener('click', async () => {
            const code = draft.code;
            if (!window.confirm(`Delete ${code}? The printed sticker will stop working.`)) return;
            deleteBtn.disabled = true;
            try {
                await deleteCode(code);
                closeEditor();
                toast(`Code ${code} deleted`);
                await load();
            } catch (e) {
                deleteBtn.disabled = false;
                fail('Could not delete — check the Firestore rules and your connection.');
            }
        });
    }

    el('qrForm').addEventListener('submit', async (event) => {
        event.preventDefault();
        const errorNode = el('qrFormError');
        errorNode.classList.remove('show');

        const code = codeInput.value.trim().toUpperCase();
        const label = el('fLabel').value.trim();
        const destination = normalizeDestination(el('fDest').value);
        const businessName = el('fBiz') ? el('fBiz').value.trim() : '';
        const businessType = el('fBizType') ? el('fBizType').value : 'other';
        const questionsBox = el('fQuestions');
        const questions = [...(questionsBox ? questionsBox.querySelectorAll('.qr-question') : [])]
            .map((row) => ({
                label: (row.querySelector('[data-qfield="label"]').value || '').trim(),
                options: (row.querySelector('[data-qfield="options"]').value || '')
                    // Semicolons are the documented separator; commas and line
                    // breaks are accepted too because that is how people type.
                    .split(/[;,\n]/).map((s) => s.trim()).filter(Boolean).slice(0, 8)
            }))
            .filter((q) => q.label || q.options.length)
            .slice(0, 6);
        // Kept in sync so older pages and the type defaults still understand
        // the record.
        const highlights = questions.map((q) => q.label).filter(Boolean).slice(0, 8);
        const keywords = el('fKeywords')
            ? el('fKeywords').value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 6)
            : [];
        const active = el('qrForm').querySelector('[name="active"]').checked;

        if (!/^[A-Z0-9]{3,12}$/.test(code)) {
            fail('Use 3–12 letters or numbers, e.g. A121.');
            return;
        }
        if (draft.isNew && state.codes.some((c) => String(c.code).toUpperCase() === code)) {
            fail(`Code ${code} is already used. Pick another one.`);
            return;
        }
        if (currentType === 'link' && !isUsableDestination(destination)) {
            fail('Add a destination: https://…, mailto:… or an @handle.');
            return;
        }
        if (currentType === 'review') {
            if (!businessName) {
                fail('Add the business name so the review draft sounds right.');
                return;
            }
            if (destination && !isUsableDestination(destination)) {
                fail('That Google review link does not look like a URL.');
                return;
            }
        }

        const submit = el('qrForm').querySelector('[type="submit"]');
        submit.disabled = true;
        submit.textContent = draft.isNew ? 'Creating…' : 'Saving…';

        try {
            await saveCode(code, {
                label: label || code,
                type: currentType,
                destination,
                businessType,
                businessName,
                highlights,
                questions,
                keywords,
                active
            }, { create: draft.isNew });
            closeEditor();
            toast(draft.isNew ? `Code ${code} created` : `Code ${code} updated`);
            await load();
        } catch (e) {
            console.error('[qr] save failed', e);
            submit.disabled = false;
            submit.textContent = draft.isNew ? 'Create code' : 'Save changes';
            fail('Could not save — check the Firestore rules and your connection.');
        }
    });
}

// ─── Load ───

async function load() {
    const [{ codes, offline }, settings] = await Promise.all([getCodes(), getSettings()]);
    state.codes = codes;
    state.offline = offline;
    state.base = String(settings.baseUrl || '').replace(/\/+$/, '') || defaultBase();

    el('qrBaseInput').value = state.base;
    el('qrBaseHint').textContent = `Printed link preview: ${qrLink(state.base, 'A121')}`;

    const offlineNode = el('qrOffline');
    offlineNode.classList.toggle('show', offline);
    if (offline) {
        offlineNode.textContent = 'Firestore is unreachable — showing sample codes. Save, edit and delete will fail until the connection is back.';
    }

    render();
}

// ─── Events ───

function wireGlobal() {
    let searchTimer = null;
    el('qrSearch').addEventListener('input', (event) => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            state.query = event.target.value;
            render();
        }, 120);
    });

    el('qrFilters').addEventListener('click', (event) => {
        const button = event.target.closest('.qr-filter');
        if (!button) return;
        state.type = button.dataset.type;
        render();
    });

    el('qrNewBtn').addEventListener('click', () => openEditor(null));

    el('qrGrid').addEventListener('click', async (event) => {
        const button = event.target.closest('[data-act]');
        if (!button) return;
        const card = button.closest('[data-code]');
        if (!card) return;
        const record = state.codes.find((c) => c.code === card.dataset.code);
        if (!record) return;

        const action = button.dataset.act;
        if (action === 'edit') {
            openEditor(record);
        } else if (action === 'png') {
            await downloadPng(record, button);
        } else if (action === 'copy') {
            const ok = await copyText(qrLink(state.base, record.code));
            toast(ok ? 'Link copied' : 'Copy blocked — select the link manually', !ok);
        } else if (action === 'test') {
            window.open(qrLink(state.base, record.code), '_blank', 'noopener');
        }
    });

    el('qrEmpty').addEventListener('click', (event) => {
        if (event.target.closest('[data-act="new"]')) openEditor(null);
    });

    el('qrCloseEditor').addEventListener('click', closeEditor);
    el('qrEditor').addEventListener('click', (event) => {
        if (event.target === el('qrEditor')) closeEditor();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && el('qrEditor').classList.contains('show')) closeEditor();
    });

    el('qrPrintBtn').addEventListener('click', () => window.print());

    el('qrSettingsForm').addEventListener('submit', async (event) => {
        event.preventDefault();
        const status = el('qrSettingsStatus');
        status.classList.remove('show');
        const typed = normalizeDestination(el('qrBaseInput').value);
        if (!/^https?:\/\/[^/]+/i.test(typed)) {
            toast('Base URL must start with https://', true);
            el('qrBaseInput').focus();
            return;
        }
        try {
            await saveSettings({ baseUrl: typed.replace(/\/+$/, '') });
            state.base = typed.replace(/\/+$/, '');
            el('qrBaseHint').textContent = `Printed link preview: ${qrLink(state.base, 'A121')}`;
            status.textContent = 'Base URL saved. Codes already printed on the old base keep working while that domain is active.';
            status.classList.add('show');
            toast('Base URL saved');
            render();
        } catch (e) {
            console.error('[qr] settings save failed', e);
            toast('Could not save the base URL', true);
        }
    });

    el('qrBaseReset').addEventListener('click', () => {
        const base = defaultBase();
        el('qrBaseInput').value = base;
        el('qrBaseHint').textContent = `Printed link preview: ${qrLink(base, 'A121')}`;
    });
}

// ─── Boot ───

async function init() {
    initParticles();
    wireGlobal();
    try {
        await load();
    } catch (e) {
        console.error('[qr] studio failed to load', e);
        el('qrEmpty').hidden = false;
        el('qrEmpty').innerHTML = `
            <span class="emoji" aria-hidden="true">⚠️</span>
            <strong>Could not load the studio</strong>
            <p>Check your connection, then reload. If this is the first run, deploy the Firestore rules in
                <code>firebase/firestore.rules</code>.</p>`;
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
