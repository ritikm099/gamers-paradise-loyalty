// ─────────────────────────────────────────────────────────────
// QR code data layer (repository)
//
// Owns every Firestore call for the QR studio, the scan
// redirector and the Google-review bridge. The UI never imports
// Firebase directly, so the backend can be swapped by editing
// only this file.
//
// Collections
//   qr_codes/{CODE}     one doc per printed code (id = A121)
//   qr_feedback/{auto}  private ratings left by customers
//   qr_configs/main     studio settings (public base URL)
// ─────────────────────────────────────────────────────────────

// Firebase is loaded lazily (dynamic import) rather than at module top-level.
// If the Firebase CDN is blocked or offline, the static import would reject and
// take the WHOLE module graph down with it — leaving a blank page. Loading it
// inside the read functions means a failure is caught and we fall back to the
// bundled sample codes instead.
let _fs = null;
async function firestore() {
    if (!_fs) {
        const [init, fs] = await Promise.all([
            import('./firebase-init.js'),
            import('https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js')
        ]);
        _fs = {
            db: init.getDb(),
            collection: fs.collection,
            doc: fs.doc,
            getDoc: fs.getDoc,
            getDocs: fs.getDocs,
            addDoc: fs.addDoc,
            setDoc: fs.setDoc,
            deleteDoc: fs.deleteDoc
        };
    }
    return _fs;
}

const CODES_COLLECTION = 'qr_codes';
const FEEDBACK_COLLECTION = 'qr_feedback';
const SETTINGS_DOC = ['qr_configs', 'main'];

// ─── Fixed vocabularies ───
// Kept as ids (not free text) so the review page can pick the right
// feedback questions and the studio can filter reliably.

export const QR_TYPES = [
    { id: 'link', label: 'Any link', hint: 'Website, Instagram, Google Maps, menu…' },
    { id: 'review', label: 'Google review bridge', hint: 'Rating + feedback first, then Google' }
];

export const BUSINESS_TYPES = [
    {
        id: 'cafe-restaurant',
        label: 'Café / Restaurant',
        icon: '☕',
        questions: ['Food quality', 'Ambiance', 'Service', 'Coffee & drinks', 'Value for money', 'Cleanliness']
    },
    {
        id: 'gaming-cafe',
        label: 'Gaming café',
        icon: '🎮',
        questions: ['Setup & rigs', 'Internet speed', 'Ambiance', 'Friendly staff', 'Snacks & drinks', 'Value for money']
    },
    {
        id: 'salon',
        label: 'Salon / Spa',
        icon: '💅',
        questions: ['Styling', 'Ambiance', 'Friendly staff', 'Hygiene', 'Wait time', 'Value for money']
    },
    {
        id: 'shop',
        label: 'Shop / Store',
        icon: '🛍️',
        questions: ['Product range', 'Friendly staff', 'Pricing', 'Store layout', 'Billing speed', 'Quality']
    },
    {
        id: 'other',
        label: 'Something else',
        icon: '✨',
        questions: ['Service', 'Ambiance', 'Friendly staff', 'Value for money']
    }
];

// Rendered when Firestore is unreachable, so both the studio and the
// bridge still demonstrate the full flow offline.
export const DEFAULT_CODES = [
    {
        code: 'A121',
        label: 'Sample — counter review card',
        type: 'review',
        destination: '',
        businessType: 'cafe-restaurant',
        businessName: 'Gamers Paradise',
        highlights: ['Food quality', 'Ambiance'],
        questions: [
            {
                label: 'What did you enjoy?',
                options: ['240Hz gaming setups', 'butter chicken', 'the ambience', 'friendly staff']
            },
            { label: 'How was the service?', options: ['quick service', 'staff who explained the menu'] }
        ],
        keywords: ['240Hz gaming setups', 'butter chicken', 'gaming café in Bhubaneswar'],
        active: true,
        createdAt: null,
        updatedAt: null
    },
    {
        code: 'A122',
        label: 'Sample — Instagram profile',
        type: 'link',
        destination: 'https://instagram.com/gamersparadise',
        businessType: 'other',
        businessName: 'Gamers Paradise',
        highlights: [],
        active: true,
        createdAt: null,
        updatedAt: null
    }
];

/** Search phrases the owner wants in the draft — never more than six. */
export function keywordsFor(record) {
    const list = record && record.keywords;
    return Array.isArray(list)
        ? list.map((k) => String(k || '').trim()).filter(Boolean).slice(0, 6)
        : [];
}

export function businessTypeOf(id) {
    return BUSINESS_TYPES.find((t) => t.id === id) || BUSINESS_TYPES[BUSINESS_TYPES.length - 1];
}

/** Highlight chips offered on the bridge — owner picks, type defaults fill in. */
export function highlightsFor(record) {
    const custom = Array.isArray(record && record.highlights) ? record.highlights.filter(Boolean) : [];
    return custom.length ? custom : businessTypeOf(record && record.businessType).questions;
}

/**
 * Owner-defined questions, each with tappable options:
 *   [{ label: 'What did you enjoy?', options: ['the butter chicken', 'cosy lighting'] }]
 *
 * An option is a phrase the draft can use in a sentence, so it is stored
 * without a leading article. A question with no options is a single chip.
 */
export function questionsFor(record) {
    const list = record && record.questions;
    if (!Array.isArray(list) || !list.length) return [];
    return list
        .map((q) => ({
            label: String((q && q.label) || '').trim(),
            options: Array.isArray(q && q.options)
                ? q.options.map((o) => String(o || '').trim()).filter(Boolean).slice(0, 8)
                : []
        }))
        .filter((q) => q.label || q.options.length);
}

/** "the butter chicken" → "butter chicken" so "The …" reads naturally. */
export function barePhrase(value) {
    return String(value || '').replace(/^\s*(?:the|a|an)\s+/i, '').trim();
}

function normalizeQuestion(question) {
    const label = String((question && question.label) || '').trim().slice(0, 60);
    const options = Array.isArray(question && question.options)
        ? question.options
            .map((o) => barePhrase(String(o || '').slice(0, 60)))
            .filter(Boolean)
            .slice(0, 8)
        : [];
    if (!label && !options.length) return null;
    return { label: label || options[0], options };
}

/**
 * Accepts "@handle", "instagram.com/x", "https://…", "mailto:…".
 * Returns "" for empty input; anything unrecognised is handed back as typed
 * so the caller can warn instead of silently mangling it.
 */
export function normalizeDestination(input) {
    const raw = String(input == null ? '' : input).trim();
    if (!raw) return '';
    if (raw.startsWith('@')) return `https://instagram.com/${raw.slice(1)}`;
    if (/^(mailto:|tel:)/i.test(raw)) return raw;
    if (/^https?:\/\//i.test(raw)) return raw;
    if (/^\/\//.test(raw)) return `https:${raw}`;
    // Bare host such as "instagram.com/x" or "g.page/r/abc/review".
    if (/^[\w-]+(\.[\w-]+)+(\/|$|\?)/.test(raw)) return `https://${raw}`;
    return raw;
}

/** True for destinations a browser can actually follow. */
export function isUsableDestination(url) {
    return /^(https?:\/\/|mailto:|tel:)/i.test(String(url || '').trim());
}

/** Short host label for cards, or the raw value if it is not a URL. */
export function hostOf(url) {
    const raw = String(url || '').trim();
    if (!raw) return '';
    try {
        return new URL(raw).hostname.replace(/^www\./, '');
    } catch (e) {
        return raw;
    }
}

/** Public link a printed QR code encodes. */
export function qrLink(base, code) {
    return `${String(base || '').replace(/\/+$/, '')}/go.html?a=${encodeURIComponent(code)}`;
}

/** Direct preview link for the review bridge. */
export function reviewLink(base, code) {
    return `${String(base || '').replace(/\/+$/, '')}/review.html?a=${encodeURIComponent(code)}`;
}

/** Short human code (A121) that avoids the ids already in use. */
export function newCodeId(existing = []) {
    const taken = new Set(existing.map((c) => String(c.code || '').toUpperCase()));
    const letters = 'ABCDEFGH';
    for (let i = 0; i < 400; i++) {
        const code = letters[Math.floor(Math.random() * letters.length)] + String(100 + Math.floor(Math.random() * 900));
        if (!taken.has(code)) return code;
    }
    return 'A' + String(Date.now()).slice(-4);
}

/** Coerces a free-form object into the canonical QR record shape. */
export function normalizeCode(data, partial = false) {
    const has = (k) => Object.prototype.hasOwnProperty.call(data || {}, k);
    const out = {};

    if (has('code')) out.code = String(data.code || '').trim().toUpperCase();
    if (has('label')) out.label = String(data.label || '').trim();
    if (has('type')) out.type = QR_TYPES.some((t) => t.id === data.type) ? data.type : 'link';
    if (has('destination')) out.destination = normalizeDestination(data.destination);
    if (has('businessType')) {
        out.businessType = BUSINESS_TYPES.some((t) => t.id === data.businessType) ? data.businessType : 'other';
    }
    if (has('businessName')) out.businessName = String(data.businessName || '').trim();
    if (has('highlights')) {
        out.highlights = Array.isArray(data.highlights)
            ? data.highlights.map((h) => String(h || '').trim()).filter(Boolean).slice(0, 8)
            : [];
    }
    if (has('keywords')) {
        out.keywords = Array.isArray(data.keywords)
            ? data.keywords.map((k) => String(k || '').trim().slice(0, 60)).filter(Boolean).slice(0, 6)
            : [];
    }
    if (has('questions')) {
        out.questions = Array.isArray(data.questions)
            ? data.questions.map(normalizeQuestion).filter(Boolean).slice(0, 6)
            : [];
    }
    if (has('active')) out.active = data.active !== false;

    const now = new Date().toISOString();
    if (!partial) out.createdAt = now;
    out.updatedAt = now;
    return out;
}

const clone = (o) => JSON.parse(JSON.stringify(o));

// ─── Reads ───

export async function getCodes() {
    try {
        const { db, collection, getDocs } = await firestore();
        const snap = await getDocs(collection(db, CODES_COLLECTION));
        const codes = snap.docs.map((d) => ({ code: d.id, ...d.data() }));
        // An empty collection is a real state (fresh project) — the studio
        // shows its empty state. Samples only stand in for a failed read.
        return { codes: codes.sort(byCode), offline: false };
    } catch (e) {
        console.warn('[qr] code read failed, using sample codes:', e && e.message);
        return { codes: clone(DEFAULT_CODES), offline: true };
    }
}

function byCode(a, b) {
    return String(a.code || '').localeCompare(String(b.code || ''));
}

/** One code by id — used by the scan redirector and the review bridge. */
export async function getCode(code) {
    const id = String(code || '').trim().toUpperCase();
    if (!id) return null;
    try {
        const { db, doc, getDoc } = await firestore();
        const snap = await getDoc(doc(db, CODES_COLLECTION, id));
        if (snap.exists()) return { code: snap.id, ...snap.data() };
        // A code that was never created (or was deleted) must stay dead.
        return null;
    } catch (e) {
        console.warn('[qr] code read failed, checking samples:', e && e.message);
        return clone(DEFAULT_CODES).find((c) => c.code === id) || null;
    }
}

export async function getSettings() {
    try {
        const { db, doc, getDoc } = await firestore();
        const snap = await getDoc(doc(db, ...SETTINGS_DOC));
        if (snap.exists()) return { baseUrl: String(snap.data().baseUrl || '') };
        return { baseUrl: '' };
    } catch (e) {
        console.warn('[qr] settings read failed:', e && e.message);
        return { baseUrl: '' };
    }
}

// ─── Writes ───

export async function saveCode(code, data, { create = false } = {}) {
    const id = String(code || '').trim().toUpperCase();
    if (!id) throw new Error('A code is required');
    const { db, doc, setDoc } = await firestore();
    // setDoc with the code as the doc id keeps the printed code and the
    // database in sync: editing a destination never mints a new id.
    // merge keeps createdAt from being wiped on every edit.
    await setDoc(doc(db, CODES_COLLECTION, id), normalizeCode({ ...data, code: id }, !create), { merge: true });
    return id;
}

export async function deleteCode(code) {
    const { db, doc, deleteDoc } = await firestore();
    await deleteDoc(doc(db, CODES_COLLECTION, String(code || '').toUpperCase()));
}

export async function saveSettings(patch) {
    const { db, doc, setDoc } = await firestore();
    await setDoc(doc(db, ...SETTINGS_DOC), {
        baseUrl: String((patch && patch.baseUrl) || '').trim().replace(/\/+$/, ''),
        updatedAt: new Date().toISOString()
    }, { merge: true });
}

/** Private feedback from a low rating. Best-effort: never blocks the customer. */
export async function logFeedback(entry) {
    try {
        const { db, collection, addDoc } = await firestore();
        await addDoc(collection(db, FEEDBACK_COLLECTION), {
            code: String((entry && entry.code) || '').toUpperCase(),
            rating: Number(entry && entry.rating) || 0,
            businessType: String((entry && entry.businessType) || ''),
            highlights: Array.isArray(entry && entry.highlights) ? entry.highlights.slice(0, 8) : [],
            note: String((entry && entry.note) || '').slice(0, 1000),
            reviewText: String((entry && entry.reviewText) || '').slice(0, 2000),
            createdAt: new Date().toISOString()
        });
        return true;
    } catch (e) {
        console.warn('[qr] feedback not saved:', e && e.message);
        return false;
    }
}
