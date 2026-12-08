// Apple Glass 2 shell — ST bridge + small helpers shared by the shell modules.
// Every action goes through ST's own entry points (§9.2): exported functions from
// script.js / group-chats.js, getContext(), or a .trigger('click') on ST's buttons.

import {
    doNavbarIconClick, selectCharacterById, openCharacterChat, getCurrentChatId,
    renameGroupOrCharacterChat, deleteCharacterChatByName, newAssistantChat,
    is_send_press, isChatSaving, getThumbnailUrl, user_avatar, online_status,
} from '../../../../../script.js';
import { openGroupById, openGroupChat, deleteGroupChatByName, is_group_generating } from '../../../../group-chats.js';
import { local } from './store.js?v=20261204TT23';

export { doNavbarIconClick, getCurrentChatId, newAssistantChat };

export const ctx = () => SillyTavern.getContext();

/**
 * Shell state on <body> (set-open, insp-open, side-collapsed, kb, welcome, …) as data
 * attributes: `flag.set('ag2-set-open')` ⇢ body[data-ag2-set-open]. Never as classes —
 * SillyTavern's keyboard.js rescans the subtree of any element whose `class` attribute is
 * written, so each class change on <body> (even a no-op) walked the whole document
 * right when a transition started.
 */
export const flag = {
    set(name, on = true) { document.body.toggleAttribute('data-' + name, !!on); },
    has: name => document.body.hasAttribute('data-' + name),
};

export function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
}

export function toast(kind, msg) {
    try { window.toastr?.[kind]?.(msg, '', { timeOut: 2600 }); } catch { /* toastr missing */ }
}

/** Select2 closes on a body mousedown, which guarded shell UI never lets through:
 *  close open dropdowns through Select2's own API (value and events stay native). */
export function closeSelect2s(target = null) {
    const jq = window.jQuery;
    if (!jq) return;
    for (const select of document.querySelectorAll('select.select2-hidden-accessible')) {
        const s2 = jq(select).data('select2');
        if (!s2?.isOpen?.()) continue;
        if (target && s2.$container?.[0]?.contains(target)) continue;
        jq(select).select2('close');
    }
}

/** Shell rule 4: pointer-downs in shell UI never reach ST's “clicked outside” logic. */
export function guard(el) {
    el.addEventListener('mousedown', e => { closeSelect2s(e.target); e.stopPropagation(); });
    el.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
    return el;
}

// ---------------------------------------------------------------- time / text
const pad = n => String(n).padStart(2, '0');
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function toDate(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return new Date(v);
    const d = new Date(v);
    if (!isNaN(d)) return d;
    // ST humanized dates: "2026-11-08@13h30m00s" / "November 8, 2026 1:30pm"
    const m = String(v).match(/(\d{4})-(\d{1,2})-(\d{1,2})\s*@(\d{1,2})h\s*(\d{1,2})m/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    const t = Date.parse(String(v).replace(/(\d)(am|pm)/i, '$1 $2'));
    return isNaN(t) ? null : new Date(t);
}

const dayStart = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** 今天 → 时刻 · 昨天 · 7 天内 → 周几 · 今年 → 月/日 · 更早 → 年/月/日 (§5.1) */
export function fmtTime(v, now = new Date()) {
    const d = toDate(v);
    if (!d) return '';
    const days = Math.round((dayStart(now) - dayStart(d)) / 864e5);
    if (days <= 0) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (days === 1) return '昨天';
    if (days < 7) return WEEK[d.getDay()];
    if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function ageDays(v, now = new Date()) {
    const d = toDate(v);
    return d ? Math.round((dayStart(now) - dayStart(d)) / 864e5) : Infinity;
}

/** Plain one-line summary: drop HTML comments, tags, code fences, markdown marks. */
export function summary(text, max = 120) {
    let s = String(text ?? '');
    s = s.replace(/<!--[\s\S]*?(-->|$)/g, ' ')
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/```[\s\S]*?(```|$)/g, ' ')
        .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
        .replace(/[*_~`#>|]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return clip(s, max);
}

const graphemes = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('zh', { granularity: 'grapheme' }) : null;
/** Cut to `max` characters + “…” without splitting an emoji, flag or accented letter. */
export function clip(text, max) {
    const s = String(text ?? '');
    if (s.length <= max) return s;
    const parts = graphemes ? Array.from(graphemes.segment(s), g => g.segment) : Array.from(s);
    return parts.length > max ? parts.slice(0, max).join('') + '…' : s;
}

const PREFIX_RE = /^(dr|mr|mrs|ms|prof)\.?$/i;
const SUFFIX_RE = /^(jr|sr|ii|iii|iv|v|phd|md|dds|esq)\.?$/i;
const CJK_OR_EMOJI_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/u;
function firstCluster(s) {
    if (!s) return '';
    if (graphemes) { for (const g of graphemes.segment(s)) return g.segment; }
    return Array.from(s)[0] || '';
}
/** Grapheme-safe avatar initials fallback (break-ui): strips titles/suffixes (Dr/Jr/III/PhD…),
 *  never splits ZWJ/surrogate emoji, handles CJK / Latin / empty names cleanly. */
export function initials(name) {
    const s = String(name ?? '').trim();
    if (!s) return '?';
    const first = firstCluster(s);
    if (CJK_OR_EMOJI_RE.test(first)) return first;
    const words = s.split(/\s+/).filter(Boolean);
    while (words.length > 1 && PREFIX_RE.test(words[0])) words.shift();
    while (words.length > 1 && SUFFIX_RE.test(words[words.length - 1])) words.pop();
    const a = firstCluster(words[0]);
    if (words.length === 1) return a.toUpperCase();
    const b = firstCluster(words[words.length - 1]);
    if (CJK_OR_EMOJI_RE.test(b)) return a.toUpperCase();
    return (a + b).toUpperCase();
}
const AV_TINTS = ['blue', 'indigo', 'purple', 'pink', 'orange', 'green', 'teal', 'graphite'];
export function avatarTint(name) {
    const s = String(name ?? '');
    let hv = 0;
    for (let i = 0; i < s.length; i++) hv = ((hv << 5) - hv + s.charCodeAt(i)) | 0;
    return AV_TINTS[Math.abs(hv) % AV_TINTS.length];
}
/** Capture-phase broken-avatar handler: swaps failed shell avatar <img>s to an initials badge
 *  at identical dimensions (zero CLS) and restores reused persona <img>s if a later src loads. */
export function installAvatarFallback() {
    const onErr = e => {
        const img = e.target;
        if (!(img instanceof HTMLImageElement) || !img.hasAttribute('data-ag2-av-name')) return;
        const name = img.getAttribute('data-ag2-av-name') || '';
        const text = initials(name);
        const tint = avatarTint(name);
        if (img.hasAttribute('data-ag2-av-keep')) {
            img.dataset.ag2AvBroken = '1';
            let fb = img.nextElementSibling;
            if (!fb?.classList.contains('ag2-av-fallback')) {
                fb = document.createElement('span');
                fb.className = (img.className ? img.className + ' ' : '') + 'ag2-av-fallback';
                fb.setAttribute('aria-hidden', 'true');
                img.after(fb);
            }
            fb.dataset.ag2Tint = tint;
            fb.textContent = text;
            return;
        }
        const fb = document.createElement('span');
        fb.className = (img.className ? img.className + ' ' : '') + 'ag2-av-fallback';
        fb.dataset.ag2Tint = tint;
        fb.setAttribute('aria-hidden', 'true');
        fb.textContent = text;
        img.replaceWith(fb);
    };
    const onLoad = e => {
        const img = e.target;
        if (!(img instanceof HTMLImageElement) || !img.dataset.ag2AvBroken) return;
        delete img.dataset.ag2AvBroken;
        const next = img.nextElementSibling;
        if (next?.classList.contains('ag2-av-fallback')) next.remove();
    };
    document.addEventListener('error', onErr, true);
    document.addEventListener('load', onLoad, true);
    return () => {
        document.removeEventListener('error', onErr, true);
        document.removeEventListener('load', onLoad, true);
    };
}

const numFmt = typeof Intl !== 'undefined' ? new Intl.NumberFormat('zh-CN') : null;
/** 1284 → “1,284”; anything that is not a finite number is returned as text. */
export const fmtNum = n => (Number.isFinite(Number(n)) && String(n).trim() !== '' && numFmt ? numFmt.format(Number(n)) : String(n ?? ''));

export const stem = f => String(f ?? '').replace(/\.jsonl$/i, '');

// ---------------------------------------------------------------- ST state
export function busy() {
    return !!(is_send_press || isChatSaving || is_group_generating);
}

export function thumb(type, file) {
    try { return getThumbnailUrl(type, file); } catch { return ''; }
}

export const personaAvatar = () => user_avatar;
export const onlineStatus = () => online_status;

export function charIndex(avatar) {
    return ctx().characters.findIndex(c => c.avatar === avatar);
}

/** Opens a drawer by its id through ST's own handler (never .drawer-icon click: that writes NavOpened). */
export async function toggleDrawer(contentId, want) {
    const content = document.getElementById(contentId);
    const toggle = content?.closest('.drawer')?.querySelector(':scope > .drawer-toggle');
    if (!toggle) return false;
    const open = content.classList.contains('openDrawer');
    if (want === undefined || want !== open) await doNavbarIconClick.call(toggle);
    return true;
}

// ---------------------------------------------------------------- settings window (§5.5)
/** Settings page → the ST drawer it shows (nodes never move; CSS places them, §9.2 #1). */
export const SET_PANELS = {
    api: 'rm_api_block', ai: 'left-nav-panel', fmt: 'AdvancedFormatting',
    wi: 'WorldInfo', persona: 'PersonaManagement', bg: 'Backgrounds',
    user: 'user-settings-block', ext: 'rm_extensions_block',
};
export const pageOfPanel = id => Object.keys(SET_PANELS).find(k => SET_PANELS[k] === id) || null;
/** The desktop layout (and so the settings window) applies at ≥1001px. */
const desktopMq = window.matchMedia('(min-width: 1001px)');
export const isDesktop = () => desktopMq.matches;
/** Phone layout (§5.9, §4): width only (≤1000px, ST's mobile-styles breakpoint), never the UA. */
export const PHONE_MQ = '(max-width: 1000px)';
const phoneMq = window.matchMedia(PHONE_MQ);
export const isPhone = () => phoneMq.matches;

// ---------------------------------------------------------------- lazy modules
/** This copy of the shell. Each lazily imported module re-exports it from its own import. */
export const SHELL = {};
let staleNoticeAt = 0;
/**
 * A lazy module is imported on first use. If 更新 has replaced the files since this page
 * loaded, that import is the next build, and its own imports (…?v=next) are fresh copies of
 * the shell, not this one: it would draw its UI with every handler cut off. It is never
 * used; the page asks for the reload that 更新 already mentions.
 */
export function current(mod) {
    if (mod?.SHELL === SHELL) return mod;
    if (Date.now() - staleNoticeAt > 5000) {
        staleNoticeAt = Date.now();
        try { window.toastr?.info?.('已安装新版本，请重载页面后再打开。', 'Apple Glass 2', { timeOut: 6000 }); } catch { /* toastr missing */ }
    }
    return null;
}

let phoneMod = null;
let phoneLoading = null;
/** phone.js once loaded — it is only imported at phone widths (never on desktop). */
export const phoneModule = () => phoneMod;
export async function loadPhone() {
    if (!phoneMod) {
        phoneLoading ||= import('./phone.js?v=20261204TT23').then(current);
        try { phoneMod = await phoneLoading; } finally { phoneLoading = null; }
    }
    return phoneMod;
}

let setMod = null;
let setLoading = null;
/** The settings module once it has been loaded (it is never loaded at boot). */
export const settingsModule = () => setMod;
/** Imports settings.js (once) without opening the window — the palette searches its index. */
export async function loadSettings() {
    if (!setMod) {
        setLoading ||= import('./settings.js?v=20261204TT23').then(current);
        try { setMod = await setLoading; } finally { setLoading = null; }
    }
    return setMod;
}

/**
 * Opens the settings window on `page` (null → the open ST panel / last page). The window
 * module is imported on first use only, so it costs nothing at cold start. On phones the
 * same module draws the bottom sheet (§5.9): page null → the sheet's list level.
 */
export async function openSettings(page = null, opt = {}) {
    if (!await loadSettings()) return false;
    if (!document.body.classList.contains('ag2')) return false; // shell torn down meanwhile
    closeOtherFloating(null);
    return setMod.open(page, opt);
}

/** Shell-level API set by index.js (sidebar collapse); used by keys.js and the palette. */
let shellApi = null;
export const setShellApi = a => { shellApi = a; };
export const getShellApi = () => shellApi;

// ---------------------------------------------------------------- inspector (§5.6, §9.2 #3)
// The inspector IS ST's #right-nav-panel (never moved). Open/close goes through ST's own
// drawer handler; while open on desktop it carries `pinnedOpen` so ST's “clicked outside”
// logic leaves it alone. ST's own lock (#rm_button_panel_pin / NavLockOn) is never written:
// the class is put back to the checkbox state when the inspector closes or the shell goes.
export const INSP_ID = 'right-nav-panel';
let inspMod = null;
let inspLoading = null;
/** The inspector module once loaded (loaded on first open, never at boot unless it was left open). */
export const inspectorModule = () => inspMod;
export async function loadInspector() {
    if (!inspMod) {
        inspLoading ||= import('./inspector.js?v=20261204TT23').then(current);
        try { inspMod = await inspLoading; } finally { inspLoading = null; }
    }
    if (inspMod && document.body.classList.contains('ag2')) inspMod.mount();
    return inspMod;
}
export const isInspectorOpen = () => !!document.getElementById(INSP_ID)?.classList.contains('openDrawer');

// ---------------------------------------------------------------- motion (§7)
const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');
export const reducedMotion = () => document.body.classList.contains('reduced-motion') || reducedMq.matches;
let motionCache = null;
export function invalidateMotion() { motionCache = null; }
reducedMq.addEventListener?.('change', invalidateMotion);
function readMotion() {
    const rm = reducedMotion();
    if (motionCache && motionCache.rm === rm) return motionCache;
    const cs = getComputedStyle(document.body);
    const ms = (name, fb) => {
        const v = parseFloat(cs.getPropertyValue(name));
        return Number.isFinite(v) && v > 0 ? v : fb;
    };
    motionCache = {
        rm,
        panel: ms('--ag2-dur-panel', 280),
        dur: ms('--ag2-dur', 200),
        exit: ms('--ag2-dur-exit', 150),
        press: ms('--ag2-dur-press', 90),
        hover: ms('--ag2-dur-hover', 120),
    };
    return motionCache;
}
/** The CSS motion tokens for WAAPI: cached per reduced-motion state (no per-call getComputedStyle). */
export const MOTION = {
    get panel() { return readMotion().panel; },
    get dur() { return readMotion().dur; },
    get exit() { return readMotion().exit; },
    get press() { return readMotion().press; },
    get hover() { return readMotion().hover; },
    ease: 'cubic-bezier(0.23, 1, 0.32, 1)',
    move: 'cubic-bezier(0.77, 0, 0.175, 1)',
    sheet: 'cubic-bezier(0.32, 0.72, 0, 1)',
    snap: 'cubic-bezier(0.22, 1.08, 0.36, 1)',
};

/** Apple hyperbolic rubber-band curve for overscrolling past a sheet's resting edge.
 *  At dim=240, c=0.45, -100px raw drag maps to -37.9px (smooth asymptotic resistance). */
export function rubberband(overshoot, dim = 240, c = 0.45) {
    if (!overshoot || dim <= 0) return 0;
    const abs = Math.abs(overshoot);
    return Math.sign(overshoot) * (abs * dim * c) / (dim + c * abs);
}

/** Apple UIScrollView deceleration projection: velocity in px/ms → extra travel in px. */
export function projectMomentum(vPxPerMs, d = 0.998) {
    return (vPxPerMs * d) / (1 - d);
}

/** Safe pointer capture helpers (synthetic test PointerEvents throw NotFoundError). */
export function tryCapture(el, pointerId) {
    try { el?.setPointerCapture?.(pointerId); } catch { /* synthetic event */ }
}
export function tryRelease(el, pointerId) {
    try { if (el?.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId); } catch { /* */ }
}

/** Velocity-scaled release duration (140–260ms) so brisk flicks settle crisply. */
export function releaseDuration(dist, vPxPerMs, base = MOTION.dur) {
    const speed = Math.abs(vPxPerMs);
    if (speed > 0.35 && dist > 0) {
        return Math.max(140, Math.min(260, Math.round(dist / Math.max(speed * 1.15, 0.8))));
    }
    return Math.max(140, Math.min(260, base));
}
/** Resolves after two frames (or 100ms in a window that stops drawing). */
export const twoFrames = () => new Promise(resolve => {
    const t = setTimeout(resolve, 100);
    requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); resolve(); }));
});

/**
 * Keyboard actions land at once (⌘\ ⌘. Esc): body[data-ag2-instant] turns off the panels'
 * transitions/animations (CSS §2) and slideSheld() while `fn` runs, until two frames later.
 */
let instantDepth = 0;
const INSTANT = ['ag2-sidebar', 'ag2-title', 'ag2-tools', 'ag2-welcome', INSP_ID];
export async function instantly(fn) {
    instantDepth++;
    flag.set('ag2-instant');
    try {
        return await fn();
    } finally {
        await twoFrames();
        if (--instantDepth === 0) {
            flag.set('ag2-instant', false);
            // `animation: none` lifted starts the entrance of anything shown meanwhile (the
            // inspector's slide-in): getAnimations() flushes style, finish() lands it.
            for (const id of INSTANT) {
                for (const a of document.getElementById(id)?.getAnimations() || []) {
                    if (typeof CSSAnimation !== 'undefined' && a instanceof CSSAnimation) try { a.finish(); } catch { /* infinite */ }
                }
            }
        }
    }
}
const moveless = () => flag.has('ag2-instant') || reducedMotion() || document.hidden;

/**
 * The stage follows the sidebar / inspector by FLIP: the new boxes apply at once (one layout:
 * messages re-wrap once at most, not on every frame of a left/width transition) and
 * `translate` carries each from where it was on screen, on the panel clock. The chat and the
 * welcome page keep their centre, the title capsule its left edge, the tool capsule its right.
 * Interruptible: a second change starts from where the moving box is; a change that leaves
 * a box where it was lets its slide run on.
 */
const STAGE = [['sheld', 'c'], ['ag2-welcome', 'c'], ['ag2-title', 'l'], ['ag2-tools', 'r']];
const stageAnims = new Map();
export function slideSheld(change) {
    const nodes = STAGE.map(([id, edge]) => [document.getElementById(id), edge]).filter(([n]) => n);
    if (!nodes.length || !isDesktop() || moveless()) {
        stageAnims.forEach(a => a.cancel());
        stageAnims.clear();
        change();
        return;
    }
    const box = n => `${n.offsetLeft} ${n.offsetWidth}`; // layout box, without the translate
    const before = nodes.map(([n]) => [box(n), n.getBoundingClientRect()]);
    change();
    // Phase 1 (read): find nodes whose layout box actually changed.
    const moved = [];
    nodes.forEach(([n, edge], i) => {
        const [box0, a] = before[i];
        if (box(n) !== box0) moved.push([n, edge, a]);
    });
    if (!moved.length) return;
    // Phase 2 (write): cancel prior FLIP animations together before reading final rects.
    for (const [n] of moved) {
        stageAnims.get(n)?.cancel();
        stageAnims.delete(n);
    }
    // Phase 3 (read): batch all target rects in one layout pass, then animate.
    const at = (r, edge) => (edge === 'l' ? r.left : edge === 'r' ? r.right : r.left + r.width / 2);
    const plan = moved.map(([n, edge, a]) => [n, edge, a, n.getBoundingClientRect()]);
    const duration = MOTION.panel;
    for (const [n, edge, a, b] of plan) {
        if (!a.width || !b.width) continue; // shown or hidden by the change: nothing to carry
        const dx = Math.round(at(a, edge) - at(b, edge));
        if (Math.abs(dx) < 1) continue;
        const anim = n.animate([{ translate: `${dx}px 0` }, { translate: '0 0' }], { duration, easing: MOTION.sheet });
        stageAnims.set(n, anim);
        anim.finished.then(() => { if (stageAnims.get(n) === anim) stageAnims.delete(n); }, () => {});
    }
}

/** Sidebar collapse / expand: FLIP for #sheld, and a lighter blur while the glass moves. */
let slidingTimer = 0;
export function setSidebarCollapsed(v) {
    const was = flag.has('ag2-side-collapsed');
    if (was !== !!v && isDesktop() && !moveless()) {
        flag.set('ag2-side-sliding');
        clearTimeout(slidingTimer);
        slidingTimer = setTimeout(() => flag.set('ag2-side-sliding', false), MOTION.panel + 40);
    }
    slideSheld(() => flag.set('ag2-side-collapsed', !!v));
}

/** Puts `pinnedOpen` back to what ST's own lock checkbox says. */
export function restoreInspectorPin() {
    const p = document.getElementById(INSP_ID);
    if (!p) return;
    const locked = !!document.getElementById('rm_button_panel_pin')?.checked;
    p.classList.toggle('pinnedOpen', locked);
}

/**
 * Opens / closes / toggles (want undefined) the inspector. persist → `ag2.inspector`, desktop
 * only: on phones the inspector is a transient full-screen sheet (§5.9).
 */
export async function setInspector(want, { persist = true } = {}) {
    const p = document.getElementById(INSP_ID);
    if (!p || !await loadInspector()) return false;
    if (!document.body.classList.contains('ag2')) return false; // shell torn down meanwhile
    // a toggle during a close (sliding out, or ST still closing it) means “open again”
    if (want === undefined) want = closing || closeFlight ? true : !p.classList.contains('openDrawer');
    if (persist && isDesktop()) local.set('inspector', want ? 'open' : 'closed');
    if (want) {
        if (closing) {
            // Re-opened while closing: capture live presentation state, cancel close & clear any
            // drag inline offsets, then animate back to rest under `opening` ownership so rapid
            // consecutive toggles never leave stuck inline translate/opacity or competing WAAPI.
            const phone = !isDesktop();
            const rm = reducedMotion();
            const dimEl = document.getElementById('ag2-insp-dim');
            const liveTr = getComputedStyle(p).translate;
            const liveOp = parseFloat(getComputedStyle(p).opacity);
            const liveDimOp = dimEl && !dimEl.hidden ? parseFloat(getComputedStyle(dimEl).opacity) : null;
            const { anim: oldAnim, dimAnim: oldDim } = closing;
            closing = closeFlight = null; // that close is over (it returns without closing ST's drawer)
            oldAnim?.cancel();
            oldDim?.cancel();
            p.style.removeProperty('translate');
            dimEl?.style.removeProperty('opacity');
            slideSheld(() => flag.set('ag2-insp-closing', false));
            if (!flag.has('ag2-instant') && !document.hidden) {
                if (opening) { opening.anim?.cancel(); opening.dimAnim?.cancel(); opening = null; }
                const dur = MOTION.dur;
                let anim, dimAnim = null;
                if (rm) {
                    const op0 = Number.isFinite(liveOp) ? liveOp : 0;
                    anim = p.animate([{ opacity: op0 }, { opacity: 1 }], { duration: dur, easing: 'ease' });
                    if (phone && dimEl && !dimEl.hidden) {
                        const d0 = Number.isFinite(liveDimOp) ? liveDimOp : 0;
                        dimAnim = dimEl.animate([{ opacity: d0 }, { opacity: 1 }], { duration: dur, easing: 'ease' });
                    }
                } else {
                    const from = liveTr && liveTr !== 'none' ? liveTr : (phone ? '0 100%' : 'calc(100% + 24px) 0');
                    anim = p.animate([{ translate: from }, { translate: '0 0' }], { duration: dur, easing: MOTION.sheet });
                    if (phone && dimEl && !dimEl.hidden) {
                        const d0 = Number.isFinite(liveDimOp) ? liveDimOp : 0;
                        dimAnim = dimEl.animate([{ opacity: d0 }, { opacity: 1 }], { duration: dur, easing: MOTION.sheet });
                    }
                }
                const me = opening = { anim, dimAnim };
                const clear = () => { if (opening === me) opening = null; };
                anim.finished.then(clear, clear);
            }
        } else if (closeFlight) {
            await closeFlight; // slid out already: let ST finish closing, then a normal open
        }
        p.classList.add('pinnedOpen');
        await toggleDrawer(INSP_ID, true);
        return true;
    }
    if (closing || closeFlight) return true; // already on its way out
    return runInspectorClose(p);
}

async function runInspectorClose(p, { fromDy = null, velocity = 0 } = {}) {
    if (closing || closeFlight) return true;
    const flight = (async () => {
        let lastExit = null;
        let lastDimExit = null;
        const dimEl = document.getElementById('ag2-insp-dim');
        if (p.classList.contains('openDrawer') && flag.has('ag2-insp-open') && !flag.has('ag2-instant') && !document.hidden) {
            // Exit (DESIGN §7, choreograph): under reduced motion, fade out gently (opacity only,
            // <=160ms, zero translation); otherwise slide out while the chat takes its room (FLIP).
            if (opening) { opening.anim?.cancel(); opening.dimAnim?.cancel(); opening = null; }
            const phone = !isDesktop();
            let anim, dimAnim = null, dur;
            if (reducedMotion()) {
                dur = MOTION.exit;
                const rawOp = parseFloat(getComputedStyle(p).opacity);
                const fromOp = Number.isFinite(rawOp) ? rawOp : 1;
                anim = p.animate([{ opacity: fromOp }, { opacity: 0 }], { duration: dur, easing: 'ease', fill: 'forwards' });
                if (phone && dimEl && !dimEl.hidden) {
                    const rawDOp = parseFloat(getComputedStyle(dimEl).opacity);
                    const dOp = Number.isFinite(rawDOp) ? rawDOp : 1;
                    dimAnim = dimEl.animate([{ opacity: dOp }, { opacity: 0 }], { duration: dur, easing: 'ease', fill: 'forwards' });
                }
            } else {
                const liveTr = fromDy != null ? `0 ${fromDy}px` : getComputedStyle(p).translate;
                const from = liveTr && liveTr !== 'none' ? liveTr : '0 0';
                const h = p.offsetHeight || window.innerHeight;
                dur = MOTION.dur;
                let fromDimOp = 1;
                if (phone) {
                    const y = fromDy != null ? fromDy : (parseFloat(from.split(' ')[1]) || 0);
                    const rem = Math.max(0, h - Math.max(0, y));
                    dur = fromDy != null
                        ? releaseDuration(rem, velocity, MOTION.dur)
                        : (y > 0 && h > 0 ? Math.max(90, Math.round(MOTION.dur * Math.max(0.25, 1 - y / h))) : MOTION.dur);
                    fromDimOp = dimEl ? (parseFloat(getComputedStyle(dimEl).opacity) || 0) : 0;
                }
                anim = p.animate([{ translate: from }, { translate: phone ? '0 100%' : 'calc(100% + 24px) 0' }],
                    { duration: dur, easing: MOTION.sheet, fill: 'forwards' });
                dimAnim = phone && dimEl && !dimEl.hidden
                    ? dimEl.animate([{ opacity: fromDimOp }, { opacity: 0 }], { duration: dur, easing: MOTION.sheet, fill: 'forwards' })
                    : null;
                // WAAPI now owns presentation; drop any inline drag offsets immediately so an early
                // interrupt or cancel can never leave the sheet stuck mid-screen.
                p.style.removeProperty('translate');
                dimEl?.style.removeProperty('opacity');
            }
            const me = closing = { anim, dimAnim };
            slideSheld(() => flag.set('ag2-insp-closing'));
            let done = true;
            await Promise.race([anim.finished, new Promise(r => setTimeout(r, dur + 200))]).catch(() => { done = false; });
            if (closing !== me || !done) return false; // re-opened (reversed) or torn down
            closing = null;
            lastExit = anim; // fill: forwards keeps it off screen until ST hides it
            lastDimExit = dimAnim;
        }
        try {
            await toggleDrawer(INSP_ID, false);
        } finally {
            // ST's class flip has run the drawer observer (a microtask): the panel is
            // display:none now, so dropping the off-screen translate cannot flash it back
            lastExit?.cancel();
            lastDimExit?.cancel();
            p.style.removeProperty('translate');
            if (dimEl) { dimEl.style.removeProperty('opacity'); dimEl.hidden = true; }
            slideSheld(() => flag.set('ag2-insp-closing', false)); // no-op unless ST kept it open
        }
        restoreInspectorPin();
        return true;
    })();
    closeFlight = flight;
    try {
        await flight;
    } finally {
        if (closeFlight === flight) closeFlight = null;
    }
    return true;
}

let opening = null;     // { anim, dimAnim } while the inspector enters
let closing = null;     // { anim, dimAnim } while the inspector slides out (reversible)
let closeFlight = null; // the whole close, slide + ST closing the drawer

/** Interruptible WAAPI entrance: translate normally, calm opacity fade under reduced motion. */
export function animateInspectorOpen(p) {
    if (!p || flag.has('ag2-instant') || document.hidden || flag.has('ag2-insp-boot')) return;
    if (opening) { opening.anim?.cancel(); opening.dimAnim?.cancel(); opening = null; }
    const phone = !isDesktop();
    const rm = reducedMotion();
    const dur = rm ? MOTION.dur : MOTION.panel;
    const easing = rm ? 'ease' : MOTION.sheet;
    const anim = rm
        ? p.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, easing })
        : p.animate([{ translate: phone ? '0 100%' : '16px 0' }, { translate: '0 0' }], { duration: dur, easing });
    const dimEl = phone ? document.getElementById('ag2-insp-dim') : null;
    const dimAnim = dimEl && !dimEl.hidden
        ? dimEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: dur, easing })
        : null;
    const me = opening = { anim, dimAnim };
    const clear = () => { if (opening === me) opening = null; };
    anim.finished.then(clear, clear);
}

/** Hands the inspector sheet to a live pointer drag, returning its current visual Y offset. */
export function grabInspectorForDrag(p) {
    if (!p) return 0;
    const dy = parseFloat(getComputedStyle(p).translate.split(' ')[1]) || 0;
    if (opening) { opening.anim?.cancel(); opening.dimAnim?.cancel(); opening = null; }
    if (closing) { closing.anim?.cancel(); closing.dimAnim?.cancel(); closing = closeFlight = null; flag.set('ag2-insp-closing', false); }
    return dy;
}

/** Completes a phone inspector pull-to-dismiss gesture with velocity handoff. */
export function dismissInspectorFromDrag(p, fromDy, velocity) {
    if (!p) return Promise.resolve(false);
    return runInspectorClose(p, { fromDy, velocity });
}

/** Shell teardown: drop any running open/exit slide. */
export function resetInspectorMotion() {
    if (opening) { opening.anim?.cancel(); opening.dimAnim?.cancel(); }
    if (closing) { closing.anim?.cancel(); closing.dimAnim?.cancel(); }
    opening = closing = closeFlight = null;
    document.getElementById(INSP_ID)?.style.removeProperty('translate');
    document.getElementById('ag2-insp-dim')?.style.removeProperty('opacity');
    flag.set('ag2-insp-closing', false);
    flag.set('ag2-sheet-drag', false);
}

// ---------------------------------------------------------------- command palette (§5.7)
/** macOS / iOS: ⌘ is the shortcut modifier; elsewhere Ctrl (and the hint reads “Ctrl K”). */
export const isMac = () => /Mac|iPhone|iPad|iPod/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '');
export const modKeyLabel = () => (isMac() ? '⌘' : 'Ctrl ');
/** “⌘.” / “Ctrl+.” for titles and hints. */
export const modCombo = k => (isMac() ? '⌘' : 'Ctrl+') + k;
let palMod = null;
let palLoading = null;
export const paletteModule = () => palMod;
/** Opens the ⌘K palette; palette.js is imported on first use only (not at cold start). */
export async function openPalette(opt = {}) {
    if (!palMod) {
        palLoading ||= import('./palette.js?v=20261204TT23').then(current);
        try { palMod = await palLoading; } finally { palLoading = null; }
    }
    if (!palMod || !document.body.classList.contains('ag2')) return false; // stale, or shell torn down meanwhile
    return palMod.open(opt);
}

/** Older native-select engines may not parse :open; retain their normal Esc path. */
export function nativeSelectOpen() {
    try { return !!document.querySelector('select:open'); } catch { return false; }
}

/** Tavern Helper's Vue modals teleport outside the extension drawer, without a native dialog. */
export function tavernHelperModalOpen() {
    return [...document.querySelectorAll('.TH-popup')].some(el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
}

/** ST layers that own Esc while they are up (popups, message editor, select2 …). */
export function stLayerUp() {
    const vis = sel => { try { return $(sel).is(':visible'); } catch { return false; } };
    return [...document.querySelectorAll('dialog[open]')].some(d => d.id !== 'ag2-palette')
        || !!document.querySelector('.select2-container--open') || tavernHelperModalOpen()
        || vis('#shadow_popup') || vis('#dialogue_popup') || vis('#character_popup')
        || vis('#completion_prompt_manager_popup') || vis('#select_chat_popup')
        || vis('#curEditTextarea') || vis('#dialogue_del_mes_cancel');
}

// ---------------------------------------------------------------- floating panels (§5.6, S1)
export const FLOAT_PANELS = {
    an: 'floatingPrompt',
    cfg: 'cfgConfig',
    logprobs: 'logprobsViewer',
};
const FLOAT_BY_TOGGLE = {
    '#option_toggle_AN': 'floatingPrompt',
    '#option_toggle_CFG': 'cfgConfig',
    '#option_toggle_logprobs': 'logprobsViewer',
};
const FLOAT_CLOSES = {
    floatingPrompt: '#ANClose',
    cfgConfig: '#CFGClose',
    logprobsViewer: '#logprobsViewerClose',
};

export function isFloatingOpen(idOrKey) {
    const el = idOrKey instanceof HTMLElement ? idOrKey : document.getElementById(FLOAT_PANELS[idOrKey] || idOrKey);
    if (!el || !el.getClientRects().length) return false;
    const css = getComputedStyle(el);
    // Opacity starts at zero during entry; it must already own the exclusive slot.
    return css.display !== 'none' && css.visibility !== 'hidden';
}

export function paintOneRange(r) {
    if (!r) return;
    const min = Number(r.min || 0), max = Number(r.max || 100);
    const pct = max > min ? (Number(r.value) - min) / (max - min) * 100 : 0;
    r.style.setProperty('--ag2-pct', Math.max(0, Math.min(100, pct)).toFixed(2) + '%');
}

export function paintRanges(scope) {
    if (!scope) return;
    for (const r of scope.querySelectorAll('input[type="range"]')) paintOneRange(r);
}

export function closeOtherFloating(keep) {
    const current = typeof keep === 'string' ? document.getElementById(keep) : keep;
    for (const el of document.querySelectorAll('#movingDivs > .drawer-content')) {
        if (el === current || !isFloatingOpen(el)) continue;
        // The three built-ins have no close-side state beyond their presentation.
        // Their delayed hide callbacks would otherwise close a rapidly reopened panel.
        // Plugin inspectors retain their own cleanup handlers before leaving the slot.
        if (!FLOAT_CLOSES[el.id]) {
            const btn = el.querySelector('.floating_panel_close, .dragClose, [id$="Close"]');
            btn?.click();
        }
        $(el).stop(true, true).removeClass('resizing').css('opacity', '').hide();
    }
}

export function clickSt(selector) {
    const el = document.querySelector(selector);
    if (!el) return false;
    const floatId = FLOAT_BY_TOGGLE[selector];
    if (floatId && !isFloatingOpen(floatId)) closeOtherFloating(floatId);
    $(el).trigger('click');
    if (floatId && isFloatingOpen(floatId)) paintRanges(document.getElementById(floatId));
    return true;
}

/**
 * Opens a recent-chat entry — DESIGN §9.2 #5:
 *   character → selectCharacterById → (verify characterId) → openCharacterChat
 *   group     → openGroupById → openGroupChat
 * While generating/saving, ST's selectCharacterById silently returns; tell the user instead.
 */
export async function openEntry(e) {
    if (busy()) { toast('info', '正在生成，稍后再切换'); return false; }
    const file = stem(e.file_name);
    if (e.group) {
        if (String(ctx().groupId) !== String(e.group)) await openGroupById(e.group);
        if (String(ctx().groupId) !== String(e.group)) { toast('info', '正在生成，稍后再切换'); return false; }
        if (file && getCurrentChatId() !== file) await openGroupChat(e.group, file);
        return true;
    }
    const id = charIndex(e.avatar);
    if (id < 0) { toast('warning', '找不到这个角色'); return false; }
    if (String(ctx().characterId) !== String(id) || ctx().groupId) await selectCharacterById(id);
    if (String(ctx().characterId) !== String(id)) { toast('info', '正在生成，稍后再切换'); return false; }
    if (file && getCurrentChatId() !== file) await openCharacterChat(file);
    return true;
}

export async function openCharacter(id) {
    if (busy()) { toast('info', '正在生成，稍后再切换'); return; }
    await selectCharacterById(id);
}

export async function openGroup(id) {
    if (busy()) { toast('info', '正在生成，稍后再切换'); return; }
    await openGroupById(id);
}

export async function renameEntry(e, newName) {
    const characterId = e.group ? undefined : charIndex(e.avatar);
    await renameGroupOrCharacterChat({ characterId, groupId: e.group, oldFileName: stem(e.file_name), newFileName: newName });
}

export async function deleteEntry(e) {
    if (e.group) await deleteGroupChatByName(e.group, stem(e.file_name));
    else await deleteCharacterChatByName(charIndex(e.avatar), stem(e.file_name));
}
