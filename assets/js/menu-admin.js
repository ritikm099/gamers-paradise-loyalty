// ─────────────────────────────────────────────────────────────
// Menu Manager (simple CMS)
//
// Self-contained: renders into any container, injects its own
// styles so it works inside index.html (which loads no external
// CSS) and standalone. Exposes window.MenuAdmin.init(root).
// ─────────────────────────────────────────────────────────────

import {
    getMenu,
    getMenuConfig,
    createMenuItem,
    updateMenuItem,
    deleteMenuItem,
    saveMenuConfig,
    resolveImage,
    TAGS,
    TAG_LABELS
} from './menu-data.js?v=3';

let root = null;
let draft = [];          // working copy of menu items
let categories = [];     // working copy of categories
const removedIds = [];   // existing Firestore ids queued for deletion
let newSeq = 0;

// ─── Styles (injected once) ───

function injectStyles() {
    if (document.getElementById('ma-styles')) return;
    const style = document.createElement('style');
    style.id = 'ma-styles';
    style.textContent = `
    .ma-hint { color: var(--muted); font-size: 12px; margin-bottom: 12px; }
    .ma-group-title { font-size: 10px; text-transform: uppercase; letter-spacing: .08em;
        color: var(--muted); margin: 16px 0 8px; display: flex; align-items: center; gap: 8px; }
    .ma-item { background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.05);
        border-radius: 12px; padding: 12px; margin-bottom: 8px; }
    .ma-item-head { display: flex; gap: 10px; align-items: flex-start; }
    .ma-thumb { width: 54px; height: 54px; border-radius: 10px; overflow: hidden; flex: 0 0 54px;
        background: #0a0a12; border: 1px solid rgba(255,255,255,0.06); }
    .ma-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .ma-grid { flex: 1; display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 6px; }
    .ma-grid .ma-full { grid-column: 1 / -1; }
    .ma-field { background: rgba(0,0,0,0.3); border: 1px solid rgba(255,255,255,0.05);
        border-radius: 8px; padding: 7px 10px; color: var(--text); font-size: 13px;
        font-family: inherit; width: 100%; }
    .ma-field:focus { outline: none; border-color: var(--accent); }
    .ma-field::placeholder { color: var(--muted); opacity: .5; }
    .ma-label { font-size: 9px; text-transform: uppercase; letter-spacing: .06em;
        color: var(--muted); margin-bottom: 3px; display: block; }
    .ma-toggles { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 8px;
        align-items: center; font-size: 12px; color: var(--muted); }
    .ma-toggles label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
    .ma-tags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; }
    .ma-chip { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .03em;
        padding: 4px 9px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.08);
        background: rgba(255,255,255,0.02); color: var(--muted); cursor: pointer;
        font-family: inherit; }
    .ma-chip[aria-pressed="true"] { color: var(--success); border-color: rgba(74,222,128,.35);
        background: rgba(74,222,128,.1); }
    .ma-del { background: none; border: none; color: #f87171; font-size: 17px; cursor: pointer;
        padding: 4px 8px; line-height: 1; flex: 0 0 auto; }
    .ma-del:hover { color: #fca5a5; }
    .ma-cat-row { display: flex; gap: 6px; align-items: center; margin-bottom: 6px; }
    .ma-cat-row .ma-field { flex: 1; }
    .ma-cat-row .ma-field.ma-sm { flex: 0 0 60px; text-align: center; }
    .ma-cat-row .ma-field.ma-xs { flex: 0 0 52px; text-align: center; }
    .ma-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
    .ma-actions .primary-btn { flex: 1; min-width: 140px; }
    .ma-actions .secondary-btn { flex: 0 1 auto; }
    .ma-status { font-size: 13px; margin-top: 10px; display: none; }
    .ma-status.show { display: block; animation: fadeUp .3s ease; }
    .ma-status.ok { color: var(--success); }
    .ma-status.err { color: #f87171; }
    .ma-empty { color: var(--muted); font-size: 12px; padding: 10px; }
    .ma-image-row { display: flex; gap: 6px; align-items: stretch; }
    .ma-image-row .ma-field { flex: 1; min-width: 0; }
    .ma-upload-btn { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 5px;
        padding: 0 12px; border-radius: 8px; border: 1px dashed rgba(255,255,255,0.14);
        background: rgba(255,255,255,0.02); color: var(--muted); font-size: 12px;
        font-weight: 600; cursor: pointer; white-space: nowrap; }
    .ma-upload-btn:hover { color: var(--text); border-color: rgba(255,255,255,0.28); }
    .ma-upload-btn.busy { opacity: .6; pointer-events: none; }
    .ma-clear-btn { flex: 0 0 auto; padding: 0 10px; border-radius: 8px; cursor: pointer;
        border: 1px solid rgba(248,113,113,.25); background: rgba(248,113,113,.06);
        color: #f87171; font-size: 12px; font-weight: 600; font-family: inherit; }
    .ma-upload-status { font-size: 11px; margin-top: 4px; color: var(--muted); min-height: 14px; }
    .ma-upload-status.ok { color: var(--success); }
    .ma-upload-status.err { color: #f87171; }
    .ma-item.is-new { border-color: rgba(139,92,246,.55); box-shadow: 0 0 0 3px rgba(139,92,246,.14);
        transition: box-shadow .4s ease, border-color .4s ease; }
    .ma-modal { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center;
        justify-content: center; padding: 16px; background: rgba(2,2,8,.72);
        -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); }
    .ma-modal__card { width: 100%; max-width: 520px; max-height: 90vh; overflow-y: auto;
        background: #0b0b14; border: 1px solid rgba(255,255,255,.08); border-radius: 16px;
        box-shadow: 0 24px 60px rgba(0,0,0,.55); }
    .ma-modal__head { display: flex; align-items: center; justify-content: space-between;
        padding: 14px 16px 4px; }
    .ma-modal__head h3 { font-size: 16px; margin: 0; color: var(--text); }
    .ma-modal__body { padding: 2px 16px 6px; }
    .ma-modal__body .ma-label { margin-top: 10px; }
    .ma-modal__two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; align-items: end; }
    .ma-modal__actions { display: flex; gap: 8px; padding: 12px 16px 16px; }
    .ma-modal__actions .primary-btn { flex: 1; }
    .ma-modal__preview { margin-top: 8px; }
    .ma-modal__preview img { width: 100%; max-height: 150px; object-fit: cover; border-radius: 10px;
        border: 1px solid rgba(255,255,255,.08); display: block; }
    @media (max-width: 480px) { .ma-modal__two { grid-template-columns: 1fr; } }
    @media (max-width: 640px) {
        .ma-grid { grid-template-columns: 1fr; }
    }
    `;
    document.head.appendChild(style);
}

// ─── Rendering ───

function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

function categoryOptions(selected) {
    return categories.map((c) =>
        `<option value="${esc(c.id)}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}</option>`
    ).join('');
}

function tagChips(selected) {
    return TAGS.map((t) =>
        `<button type="button" class="ma-chip" data-tag="${esc(t)}" aria-pressed="${selected.includes(t)}">${esc(TAG_LABELS[t] || t)}</button>`
    ).join('');
}

/**
 * Uploaded photos are stored as data URLs on the item. They are kept out of
 * the input on re-render (megabytes of base64 in the DOM per item) and shown
 * by the thumbnail instead, so a blank field never means "no image".
 */
function typedImage(item) {
    const value = String(item.imageUrl || '');
    return value.startsWith('data:') ? '' : value;
}

function itemRow(item, index) {
    const cat = categories.some((c) => c.id === item.category)
        ? item.category
        : (categories[0] && categories[0].id) || '';
    return `
    <div class="ma-item" data-index="${index}">
        <div class="ma-item-head">
            <div class="ma-thumb">
                <img src="${esc(resolveImage({ ...item, category: cat }))}" alt="">
            </div>
            <div class="ma-grid">
                <div class="ma-full">
                    <label class="ma-label">Name</label>
                    <input class="ma-field" data-field="name" value="${esc(item.name)}" placeholder="Item name">
                </div>
                <div>
                    <label class="ma-label">Price (₹)</label>
                    <input class="ma-field" data-field="price" type="number" min="0" step="1" value="${esc(item.price)}">
                </div>
                <div>
                    <label class="ma-label">Category</label>
                    <select class="ma-field" data-field="category">${categoryOptions(cat)}</select>
                </div>
                <div class="ma-full">
                    <label class="ma-label">Description</label>
                    <input class="ma-field" data-field="description" value="${esc(item.description || '')}" placeholder="Short description shown on the card">
                </div>
                <div class="ma-full">
                    <label class="ma-label">Image</label>
                    <div class="ma-image-row">
                        <input class="ma-field" data-field="imageUrl" value="${esc(typedImage(item))}"
                            placeholder="${item.imageUrl && String(item.imageUrl).startsWith('data:')
                                ? 'Photo uploaded — upload another to replace it'
                                : 'Paste a link, or upload a photo'}'>
                        <label class="ma-upload-btn" title="Upload a photo from this device">
                            <span aria-hidden="true">⬆</span> Upload
                            <input type="file" accept="image/*" data-upload="${index}" hidden>
                        </label>
                        ${item.imageUrl ? `<button type="button" class="ma-clear-btn" data-clearimg="${index}" title="Remove the image">Clear</button>` : ''}
                    </div>
                    <div class="ma-upload-status" data-ustatus="${index}"></div>
                </div>
                <div>
                    <label class="ma-label">Sort order</label>
                    <input class="ma-field" data-field="sortOrder" type="number" step="1" value="${esc(item.sortOrder != null ? item.sortOrder : 0)}">
                </div>
                <div class="ma-toggles">
                    <label><input type="checkbox" data-field="available" ${item.available !== false ? 'checked' : ''}> Available</label>
                    <label><input type="checkbox" data-field="featured" ${item.featured ? 'checked' : ''}> Featured</label>
                </div>
            </div>
            <button class="ma-del" data-del="${index}" title="Delete item" aria-label="Delete ${esc(item.name)}">✕</button>
        </div>
        <div class="ma-tags">${tagChips(item.tags || [])}</div>
    </div>`;
}

function render() {
    const groups = categories.map((cat) => {
        const rows = draft.map((item, index) => ({ item, index }))
            .filter(({ item }) => item.category === cat.id);
        if (!rows.length) return '';
        return `
        <div class="ma-group-title">${esc(cat.icon || '')} ${esc(cat.name)} <span>· ${rows.length}</span></div>
        ${rows.map(({ item, index }) => itemRow(item, index)).join('')}`;
    }).join('');

    // Items whose category no longer exists / is unset
    const orphanRows = draft.map((item, index) => ({ item, index }))
        .filter(({ item }) => !categories.some((c) => c.id === item.category));
    const orphanBlock = orphanRows.length
        ? `<div class="ma-group-title">⚠️ Uncategorised <span>· ${orphanRows.length}</span></div>
           ${orphanRows.map(({ item, index }) => itemRow(item, index)).join('')}`
        : '';

    root.innerHTML = `
        <p class="ma-hint">Add, edit, reorder or remove items. Upload a photo to keep a compressed copy with the item — no image hosting needed. Changes are saved when you press Save.</p>
        ${draft.length ? (groups + orphanBlock) : '<div class="ma-empty">No items yet. Use “+ Add Item”.</div>'}

        <div class="ma-group-title">🗂️ Categories</div>
        <div id="maCategories">
            ${categories.map((c, i) => `
                <div class="ma-cat-row" data-ci="${i}">
                    <input class="ma-field ma-xs" data-cfield="icon" value="${esc(c.icon || '')}" placeholder="🏷️" aria-label="Icon">
                    <input class="ma-field" data-cfield="name" value="${esc(c.name)}" placeholder="Category name" aria-label="Name">
                    <input class="ma-field ma-sm" data-cfield="sortOrder" type="number" value="${esc(c.sortOrder != null ? c.sortOrder : 0)}" aria-label="Order">
                    <button class="ma-del" data-cdel="${i}" title="Delete category" aria-label="Delete category">✕</button>
                </div>`).join('')}
        </div>
        <button type="button" class="secondary-btn" id="maAddCategory" style="margin-top:4px;">+ Add Category</button>

        <div class="ma-actions">
            <button class="primary-btn" id="maSave"><span>💾</span> Save Changes</button>
            <button class="secondary-btn" id="maAddItem"><span>＋</span> Add Item</button>
            <button class="secondary-btn" id="maReload"><span>↻</span> Reload</button>
        </div>
        <div class="ma-status" id="maStatus"></div>`;

    wire();
}

// ─── DOM ↔ draft sync ───

function syncFromDom() {
    root.querySelectorAll('.ma-item').forEach((row) => {
        const item = draft[Number(row.dataset.index)];
        if (!item) return;
        row.querySelectorAll('[data-field]').forEach((el) => {
            const field = el.dataset.field;
            if (el.type === 'checkbox') item[field] = el.checked;
            else if (field === 'price' || field === 'sortOrder') item[field] = Number(el.value) || 0;
            // A blank link must not wipe an uploaded photo: data URLs are
            // kept out of the input, so only a typed value replaces it.
            // Use “Clear” to drop an image.
            else if (field === 'imageUrl') {
                const typed = el.value.trim();
                if (typed) item.imageUrl = typed;
            }
            else item[field] = el.value;
        });
    });
    root.querySelectorAll('.ma-cat-row').forEach((row) => {
        const cat = categories[Number(row.dataset.ci)];
        if (!cat) return;
        row.querySelectorAll('[data-cfield]').forEach((el) => {
            const field = el.dataset.cfield;
            cat[field] = field === 'sortOrder' ? (Number(el.value) || 0) : el.value;
        });
    });
}

// ─── New item form ───
//
// Adding inline pushed a blank row into a list that can be thousands of
// pixels tall, so the entry was easy to miss and the viewport stayed where
// it was. The form keeps the create step in front of the person using it.

function nextSortOrder(category) {
    return draft
        .filter((item) => item.category === category)
        .reduce((max, item) => Math.max(max, Number(item.sortOrder) || 0), 0) + 10;
}

/** Scrolls a fully rendered row into view and puts the cursor in its name. */
function focusItemRow(index) {
    const row = root.querySelector(`.ma-item[data-index="${index}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.add('is-new');
    setTimeout(() => row.classList.remove('is-new'), 1600);
    const nameField = row.querySelector('[data-field="name"]');
    if (nameField) setTimeout(() => nameField.focus({ preventScroll: true }), 260);
}

let modal = null;
let modalEscape = null;

function closeItemModal() {
    if (!modal) return;
    modal.remove();
    modal = null;
    document.body.style.overflow = '';
    if (modalEscape) {
        document.removeEventListener('keydown', modalEscape);
        modalEscape = null;
    }
}

function openItemModal() {
    if (modal) return;

    const firstCat = (categories[0] && categories[0].id) || '';
    const item = {
        _new: true,
        id: `new-${++newSeq}`,
        name: '',
        description: '',
        price: 0,
        category: firstCat,
        imageUrl: '',
        tags: [],
        sortOrder: nextSortOrder(firstCat),
        available: true,
        featured: false
    };

    modal = document.createElement('div');
    modal.className = 'ma-modal';
    modal.innerHTML = `
        <div class="ma-modal__card" role="dialog" aria-modal="true" aria-labelledby="maModalTitle">
            <div class="ma-modal__head">
                <h3 id="maModalTitle">New item</h3>
                <button class="ma-del" type="button" data-close aria-label="Close">✕</button>
            </div>
            <div class="ma-modal__body">
                <label class="ma-label" for="maNewName">Name</label>
                <input class="ma-field" id="maNewName" maxlength="60" placeholder="Peri Peri Fries">
                <div class="ma-modal__two">
                    <div>
                        <label class="ma-label" for="maNewPrice">Price (₹)</label>
                        <input class="ma-field" id="maNewPrice" type="number" min="0" step="1" value="0">
                    </div>
                    <div>
                        <label class="ma-label" for="maNewCategory">Category</label>
                        <select class="ma-field" id="maNewCategory">${categoryOptions(firstCat)}</select>
                    </div>
                </div>
                <label class="ma-label" for="maNewDescription">Description</label>
                <input class="ma-field" id="maNewDescription" maxlength="140"
                    placeholder="Short line shown on the card">
                <label class="ma-label" for="maNewImage">Image</label>
                <div class="ma-image-row">
                    <input class="ma-field" id="maNewImage" placeholder="Paste a link, or upload a photo">
                    <label class="ma-upload-btn" title="Upload a photo from this device">
                        <span aria-hidden="true">⬆</span> Upload
                        <input type="file" accept="image/*" id="maNewUpload" hidden>
                    </label>
                </div>
                <div class="ma-upload-status" id="maNewStatus"></div>
                <div class="ma-modal__preview" id="maNewPreview" hidden><img alt=""></div>
                <div class="ma-modal__two">
                    <div>
                        <label class="ma-label" for="maNewSort">Sort order</label>
                        <input class="ma-field" id="maNewSort" type="number" step="1" value="${item.sortOrder}">
                    </div>
                    <div class="ma-toggles">
                        <label><input type="checkbox" id="maNewAvailable" checked> Available</label>
                        <label><input type="checkbox" id="maNewFeatured"> Featured</label>
                    </div>
                </div>
                <label class="ma-label">Tags</label>
                <div class="ma-tags" id="maNewTags">${tagChips([])}</div>
                <div class="ma-status" id="maModalStatus"></div>
            </div>
            <div class="ma-modal__actions">
                <button class="primary-btn" type="button" id="maNewSave">Add item</button>
                <button class="secondary-btn" type="button" data-close>Cancel</button>
            </div>
        </div>`;

    document.body.appendChild(modal);
    document.body.style.overflow = 'hidden';

    const $ = (id) => modal.querySelector(`#${id}`);
    const nameInput = $('maNewName');
    setTimeout(() => nameInput && nameInput.focus(), 60);

    modal.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', closeItemModal));
    modal.addEventListener('click', (event) => {
        if (event.target === modal) closeItemModal();
    });
    modalEscape = (event) => {
        if (event.key === 'Escape') closeItemModal();
    };
    document.addEventListener('keydown', modalEscape);

    // Tags behave like the inline rows, but scoped to the form.
    modal.querySelectorAll('#maNewTags .ma-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
            const tag = chip.dataset.tag;
            const on = chip.getAttribute('aria-pressed') === 'true';
            chip.setAttribute('aria-pressed', String(!on));
            item.tags = on ? item.tags.filter((t) => t !== tag) : [...item.tags, tag];
        });
    });

    const upload = $('maNewUpload');
    upload.addEventListener('change', async () => {
        const file = upload.files && upload.files[0];
        if (!file) return;
        const status = $('maNewStatus');
        const button = upload.closest('.ma-upload-btn');
        button.classList.add('busy');
        setUploadStatus(status, 'Compressing…', '');
        try {
            item.imageUrl = await compressImage(file);
            const preview = $('maNewPreview');
            preview.hidden = false;
            preview.querySelector('img').src = item.imageUrl;
            $('maNewImage').placeholder = 'Photo ready — it saves with the item';
            setUploadStatus(status, '✓ Photo ready', 'ok');
        } catch (e) {
            setUploadStatus(status, `✗ ${e && e.message ? e.message : e}`, 'err');
        } finally {
            button.classList.remove('busy');
            upload.value = '';
        }
    });

    $('maNewSave').addEventListener('click', () => {
        const status = $('maModalStatus');
        const name = nameInput.value.trim();
        const price = Number($('maNewPrice').value);

        if (!name) {
            status.textContent = 'Give the item a name first.';
            status.className = 'ma-status show err';
            nameInput.focus();
            return;
        }
        if (!(price >= 0)) {
            status.textContent = 'Price must be zero or more.';
            status.className = 'ma-status show err';
            return;
        }

        const typedImage = $('maNewImage').value.trim();
        item.name = name;
        item.price = Math.round(price);
        item.category = $('maNewCategory').value;
        item.description = $('maNewDescription').value.trim();
        item.imageUrl = typedImage || item.imageUrl;
        item.sortOrder = Number($('maNewSort').value) || 0;
        item.available = $('maNewAvailable').checked;
        item.featured = $('maNewFeatured').checked;

        // Added to the draft, not Firestore: “Save Changes” still commits.
        const index = draft.length;
        draft.push(item);
        closeItemModal();
        render();
        focusItemRow(index);
    });
}

// ─── Events ───

function wire() {
    // Tag toggles
    root.querySelectorAll('.ma-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
            const row = chip.closest('.ma-item');
            const item = draft[Number(row.dataset.index)];
            if (!item) return;
            item.tags = item.tags || [];
            const tag = chip.dataset.tag;
            if (item.tags.includes(tag)) item.tags = item.tags.filter((t) => t !== tag);
            else item.tags.push(tag);
            const on = item.tags.includes(tag);
            chip.setAttribute('aria-pressed', String(on));
        });
    });

    // Keep the thumbnail in sync when the category changes
    root.querySelectorAll('select[data-field="category"]').forEach((sel) => {
        sel.addEventListener('change', () => {
            const row = sel.closest('.ma-item');
            const item = draft[Number(row.dataset.index)];
            if (item) item.category = sel.value;
            setThumb(row.querySelector('.ma-thumb img'),
                (item && item.imageUrl) || `assets/images/menu/${sel.value}.svg`);
        });
    });

    // Upload a photo: re-encoded in the browser and stored on the item, so
    // no Storage bucket or extra Firestore rules are needed.
    root.querySelectorAll('[data-upload]').forEach((input) => {
        input.addEventListener('change', async () => {
            const file = input.files && input.files[0];
            if (!file) return;
            const row = input.closest('.ma-item');
            const item = row && draft[Number(row.dataset.index)];
            if (!row || !item) return;
            const button = input.closest('.ma-upload-btn');
            const status = row.querySelector('[data-ustatus]');
            const field = row.querySelector('[data-field="imageUrl"]');
            button.classList.add('busy');
            setUploadStatus(status, 'Compressing…', '');
            try {
                const dataUrl = await compressImage(file);
                item.imageUrl = dataUrl;
                if (field) {
                    field.value = '';
                    field.placeholder = 'Photo uploaded — upload another to replace it';
                }
                setThumb(row.querySelector('.ma-thumb img'), dataUrl);
                setUploadStatus(status, `✓ ${humanSize(dataUrl.length)} — saved with the item when you press Save`, 'ok');
                if (!row.querySelector('[data-clearimg]')) {
                    const clear = document.createElement('button');
                    clear.type = 'button';
                    clear.className = 'ma-clear-btn';
                    clear.dataset.clearimg = String(Number(row.dataset.index));
                    clear.textContent = 'Clear';
                    clear.title = 'Remove the image';
                    button.insertAdjacentElement('afterend', clear);
                    wireClear(clear);
                }
            } catch (e) {
                setUploadStatus(status, `✗ ${e && e.message ? e.message : e}`, 'err');
            } finally {
                button.classList.remove('busy');
                // Allow re-picking the same file after an error.
                input.value = '';
            }
        });
    });

    // Remove an image
    root.querySelectorAll('[data-clearimg]').forEach((btn) => wireClear(btn));

    // Manual link edits keep the thumbnail honest
    root.querySelectorAll('[data-field="imageUrl"]').forEach((field) => {
        field.addEventListener('change', () => {
            const row = field.closest('.ma-item');
            const item = row && draft[Number(row.dataset.index)];
            if (!item) return;
            const typed = field.value.trim();
            if (!typed) return;
            item.imageUrl = typed;
            setThumb(row.querySelector('.ma-thumb img'), typed);
            setUploadStatus(row.querySelector('[data-ustatus]'), '', '');
        });
    });

    // Delete item
    root.querySelectorAll('[data-del]').forEach((btn) => {
        btn.addEventListener('click', () => {
            syncFromDom();
            const index = Number(btn.dataset.del);
            const item = draft[index];
            if (!item) return;
            if (!confirm(`Delete “${item.name || 'this item'}”?`)) return;
            if (!item._new && item.id) removedIds.push(item.id);
            draft.splice(index, 1);
            render();
        });
    });

    // Delete category
    root.querySelectorAll('[data-cdel]').forEach((btn) => {
        btn.addEventListener('click', () => {
            syncFromDom();
            const i = Number(btn.dataset.cdel);
            const cat = categories[i];
            if (!cat) return;
            if (draft.some((it) => it.category === cat.id)) {
                alert('Move or delete the items in this category first.');
                return;
            }
            if (!confirm(`Delete category “${cat.name}”?`)) return;
            categories.splice(i, 1);
            render();
        });
    });

    // Add category
    const addCat = document.getElementById('maAddCategory');
    if (addCat) addCat.addEventListener('click', () => {
        syncFromDom();
        const id = `cat-${Date.now().toString(36)}`;
        categories.push({ id, name: 'New Category', icon: '🏷️', sortOrder: categories.length + 1 });
        render();
    });

    // Add item — opens the create form rather than dropping a blank row into
    // a long list and leaving the viewport wherever it was.
    const addItem = document.getElementById('maAddItem');
    if (addItem) addItem.addEventListener('click', () => {
        syncFromDom();
        openItemModal();
    });

    // Reload
    const reload = document.getElementById('maReload');
    if (reload) reload.addEventListener('click', () => {
        if (confirm('Discard unsaved changes and reload from the cloud?')) load();
    });

    // Save
    const save = document.getElementById('maSave');
    if (save) save.addEventListener('click', saveAll);
}

function wireClear(btn) {
    btn.addEventListener('click', () => {
        const row = btn.closest('.ma-item');
        const item = row && draft[Number(row.dataset.index)];
        if (!row || !item) return;
        item.imageUrl = '';
        const field = row.querySelector('[data-field="imageUrl"]');
        if (field) {
            field.value = '';
            field.placeholder = 'Paste a link, or upload a photo';
        }
        setThumb(row.querySelector('.ma-thumb img'), `assets/images/menu/${item.category || 'other'}.svg`);
        setUploadStatus(row.querySelector('[data-ustatus]'), 'Falls back to the category image.', '');
        btn.remove();
    });
}

function setThumb(img, src) {
    if (!img) return;
    img.onerror = () => { img.onerror = null; img.src = 'assets/images/menu/placeholder.svg'; };
    img.src = src;
}

function setUploadStatus(node, message, tone) {
    if (!node) return;
    node.textContent = message;
    node.className = `ma-upload-status${tone ? ' ' + tone : ''}`;
}

// ─── Image compression ───
//
// Firestore caps a document at 1 MiB, so uploaded photos are downscaled and
// re-encoded in the browser before they are stored on the item. Keeping them
// on the item avoids a Storage bucket, its rules and its billing.

// Card-sized on purpose: every item is downloaded by every menu visitor,
// so a photo should cost tens of KB, not hundreds.
const IMAGE_PRESETS = [
    { width: 640, quality: 0.72 },
    { width: 560, quality: 0.65 },
    { width: 480, quality: 0.55 }
];
const IMAGE_LIMIT = 300 * 1024;   // keeps a whole menu comfortably small

function readFile(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('That file could not be read.'));
        reader.readAsDataURL(file);
    });
}

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('This browser cannot read that image. Use JPEG, PNG or WebP.'));
        img.src = src;
    });
}

function drawScaled(img, maxWidth) {
    const naturalWidth = img.naturalWidth || maxWidth;
    const naturalHeight = img.naturalHeight || maxWidth;
    const scale = Math.min(1, maxWidth / naturalWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    // Fill first: a transparent PNG would otherwise encode as black or
    // as a muddy halo once flattened to JPEG.
    ctx.fillStyle = '#0a0a12';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
}

async function compressImage(file) {
    if (!/^image\//.test(file.type)) throw new Error('Pick an image file.');
    const img = await loadImage(await readFile(file));
    let out = '';
    for (const preset of IMAGE_PRESETS) {
        out = drawScaled(img, preset.width).toDataURL('image/jpeg', preset.quality);
        if (out.length <= IMAGE_LIMIT) return out;
    }
    // Saving an oversized document fails with an opaque Firestore error, so
    // say plainly what to do instead.
    throw new Error('That photo is too detailed to store — try a smaller or simpler image.');
}

function humanSize(chars) {
    const bytes = Math.round((chars * 3) / 4);
    if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// ─── Status ───

function setStatus(message, ok) {
    const el = document.getElementById('maStatus');
    if (!el) return;
    el.textContent = message;
    el.className = `ma-status show ${ok ? 'ok' : 'err'}`;
    if (ok) setTimeout(() => el.classList.remove('show'), 3500);
}

// ─── Load / save ───

async function load() {
    root.innerHTML = '<div class="ma-empty">Loading menu…</div>';
    const [config, items] = await Promise.all([getMenuConfig(), getMenu()]);
    categories = config.categories.map((c) => ({ ...c }));
    draft = items.map((i) => ({ ...i }));
    removedIds.length = 0;
    render();
}

function validate() {
    for (const item of draft) {
        if (!item.name || !item.name.trim()) return `Every item needs a name.`;
        if (!(Number(item.price) >= 0)) return `“${item.name}” has an invalid price.`;
        if (item.category && !categories.some((c) => c.id === item.category)) {
            return `“${item.name}” is in a category that no longer exists.`;
        }
    }
    return null;
}

async function saveAll() {
    syncFromDom();
    const error = validate();
    if (error) { setStatus(`✗ ${error}`, false); return; }

    const btn = document.getElementById('maSave');
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner" style="width:18px;height:18px;border-width:2px;display:inline-block;"></span> Saving…';
    try {
        // Deletions first
        for (const id of removedIds) await deleteMenuItem(id);

        // Upserts
        for (const item of draft) {
            const payload = {
                name: (item.name || '').trim(),
                description: (item.description || '').trim(),
                price: Number(item.price) || 0,
                category: item.category || '',
                imageUrl: (item.imageUrl || '').trim(),
                tags: item.tags || [],
                sortOrder: Number(item.sortOrder) || 0,
                available: item.available !== false,
                featured: item.featured === true
            };
            if (item._new || String(item.id).startsWith('new-')) await createMenuItem(payload);
            else await updateMenuItem(item.id, payload);
        }

        // Categories
        await saveMenuConfig({
            currency: '₹',
            categories: categories.map((c, i) => ({
                id: c.id,
                name: (c.name || '').trim() || c.id,
                icon: (c.icon || '').trim() || '🏷️',
                sortOrder: Number(c.sortOrder) || i + 1
            }))
        });

        await load();
        setStatus('✓ Menu saved successfully!', true);
    } catch (e) {
        setStatus(`✗ Save failed: ${e && e.message ? e.message : e}`, false);
    } finally {
        btn.disabled = false;
        btn.innerHTML = original;
    }
}

// ─── Public API ───

export async function init(target) {
    root = target;
    if (!root) return;
    injectStyles();
    await load();
}

window.MenuAdmin = { init };
