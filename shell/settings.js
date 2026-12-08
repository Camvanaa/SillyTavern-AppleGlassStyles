// Apple Glass 2 shell — settings window (DESIGN §5.5, §9.2 #1/#2).
//
// Loaded on demand (util.openSettings → import()) the first time the window opens; nothing
// here runs at cold start.
//
// Frame: #ag2-set-dim (z 3001) + #ag2-settings (z 3002), children of <body>. Left: nav
// (search, iOS-style tiles, 关于). Right: page head (title + one-line lead) and, for the
// shell's own pages (外观 / 关于), a scrolling body.
// ST pages: the eight ST drawers stay inside their .drawer (rule 1: .drawer-content never
// moves). CSS under body.ag2-set-open turns the open drawer into a fixed box over the
// content area; #top-settings-holder (z 3005) stacks it above the frame.
// State follows ST: the current page is whichever of the eight drawers has .openDrawer.
// Switching uses doNavbarIconClick (util.toggleDrawer) — ST closes the previous unpinned
// drawer itself; pinned leftovers are closed here. Closing the window closes the drawer.
//
// Phones (≤1000px, §5.9): the same frame is a bottom sheet (.ag2-set-phone) with two levels —
// root[data-level=list]: iOS-style list (title 设置 · 完成, search, persona row, groups);
// root[data-level=page]: one page pushed over it, head “‹ 设置” + title; an ST drawer fills
// the sheet below the head (same CSS variables as the window). Drag the grabber / head down
// to dismiss.

import { ctx, h, guard, closeSelect2s, toggleDrawer, SET_PANELS, pageOfPanel, isPhone, thumb, personaAvatar, nativeSelectOpen, tavernHelperModalOpen, paintRanges, paintOneRange, current, flag, MOTION, reducedMotion, rubberband, projectMomentum, tryCapture, tryRelease, releaseDuration } from './util.js?v=20261204TT23';
// linked to the running shell? (util.current)
export { SHELL } from './util.js?v=20261204TT23';
import { icon } from './icons.js?v=20261204TT23';
import { local, appearance, setAppearance, systemSolid, ACCENTS, READ_SIZE, READ_WIDTH } from './store.js?v=20261204TT23';
import { isMenuOpen } from './menu.js?v=20261204TT23';
import { renderUpdates } from './updates.js?v=20261204TT23';
import { isTauri, renderTauriSettings } from './tauri-settings.js?v=20261204TT23';

const PAGES = [
    { id: 'api', name: '连接', icon: 'plug', tile: 'green', group: 0, lead: '选择 API 来源，填写地址、密钥和模型。' },
    { id: 'ai', name: '生成参数', icon: 'sliders-horizontal', tile: 'blue', group: 0, lead: '温度、上下文长度和采样参数，作用于每一次回复。' },
    { id: 'fmt', name: '提示词与格式', icon: 'text-quote', tile: 'indigo', group: 0, lead: '系统提示词、上下文与指令模板。' },
    { id: 'wi', name: '世界书', icon: 'book-marked', tile: 'orange', group: 1, lead: '按关键词把设定注入对话。可以绑定到角色、对话或全局。' },
    { id: 'persona', name: '人设', icon: 'contact', tile: 'pink', group: 1, lead: '你在对话里的身份：名字、头像和描述。' },
    { id: 'bg', name: '背景', icon: 'image', tile: 'teal', group: 1, lead: '聊天背景图片。可以上传，也可以为单个对话单独设置。' },
    { id: 'look', name: '外观', icon: 'palette', tile: 'purple', group: 2, lead: '浅色与深色、聊天样式、强调色和阅读排版。改动即时生效，无需保存。' },
    { id: 'user', name: '通用', icon: 'settings', tile: 'gray', group: 2, lead: '主题、界面行为、聊天选项与快捷操作。' },
    { id: 'ext', name: '扩展', icon: 'puzzle', tile: 'red', group: 2, lead: '已安装的扩展和它们的设置。' },
    { id: 'about', name: '关于', icon: 'info', tile: 'gray', group: 3, lead: 'SillyTavern 与 Apple Glass 2 的版本信息。' },
];
if (isTauri()) PAGES.splice(PAGES.length - 1, 0, { id: 'tauri', name: 'TauriTavern', icon: 'settings', tile: 'gray', group: 2, lead: '客户端设置与设备同步。' });
const PAGE = Object.fromEntries(PAGES.map(p => [p.id, { ...p, panel: SET_PANELS[p.id] || null }]));
const PANEL_IDS = Object.values(SET_PANELS);
const STYLES = ['阅读', '气泡', '文档', '回声', '低语', '涟漪', '轻声'];
const META_TEXT = {
    always: ['常显', '模型、Token 数、耗时总是显示'],
    hover: ['悬停时显示', '模型、Token 数、耗时只在悬停时显示（最后一条常显）'],
    hide: ['隐藏', '不显示模型、Token 数和耗时'],
};

let root = null;
let dim = null;
let isOpenNow = false;
let cur = null;
let switching = 0;
let queue = Promise.resolve();
let intent = 0;
let pending = 0;
// Includes ST's non-cancellable delay, and its stale-open compensation. Never reset queue.
export const isNavigating = () => pending > 0;
function enqueue(task) {
    pending++;
    queue = queue.then(task).catch(e => console.error('[AG2] settings navigation failed', e)).finally(() => pending--);
    return queue;
}
function navigation(task) {
    cancelPageMotion();
    const ticket = ++intent, frame = root;
    const valid = () => ticket === intent && frame === root && isOpenNow;
    return enqueue(() => valid() && task(valid));
}
async function switchPanel(id, opened, valid) {
    await toggleDrawer(id, opened);
    // ST may finish opening after close/unmount. Drain it under the same lock before
    // the next intent runs; the drawer observer must not adopt this obsolete completion.
    if (opened && !valid()) await toggleDrawer(id, false);
    return valid();
}
let closeTimer = 0;
let settleTimer = 0;
let opener = null;
let version = '';
let phoneMode = false; // the sheet form, fixed for one open (a width change closes it)
let lastFocus = null;
let activeDragCleanup = null;
let dragging = false;
let phoneEntry = false;
const pageAnimations = new Set();

/** Where a cancelled motion left each surface (translate, or the dim's opacity): the next
 *  phoneMotion starts there instead of snapping back to its fixed `from` (interruptible). */
const interrupted = new Map();
const readXY = node => {
    const t = getComputedStyle(node).translate;
    if (!t || t === 'none') return [0, 0];
    const [x = '0', y = '0'] = t.split(' ');
    return [parseFloat(x) || 0, parseFloat(y) || 0];
};

function cancelPageMotion() {
    for (const animation of pageAnimations) {
        const node = animation.effect?.target;
        if (node && (animation.playState === 'running' || animation.playState === 'paused')) {
            interrupted.set(node, node === dim ? { o: parseFloat(getComputedStyle(node).opacity) } : { xy: readXY(node) });
        }
        animation.cancel();
    }
    pageAnimations.clear();
}

/** Desktop window close: fade + settle (160ms, shorter than the 280ms entry). */
let exitAnims = [];
function dropExit({ reverse = false } = {}) {
    for (const a of exitAnims) {
        if (reverse && a.playState === 'running') { a.reverse(); a.finished.then(() => a.cancel(), () => {}); }
        else a.cancel();
    }
    exitAnims = [];
}

function markSettled() {
    clearTimeout(settleTimer);
    settleTimer = 0;
    if (root) root.dataset.ag2Settled = '';
    if (dim) dim.dataset.ag2Settled = '';
    for (const id of openPanels()) document.getElementById(id)?.setAttribute('data-ag2-settled', '');
}

function clearSettled() {
    clearTimeout(settleTimer);
    settleTimer = 0;
    if (root) delete root.dataset.ag2Settled;
    if (dim) delete dim.dataset.ag2Settled;
    for (const id of Object.values(SET_PANELS)) document.getElementById(id)?.removeAttribute('data-ag2-settled');
}

function pageSurfaces() {
    return [root?.querySelector('.ag2-set-page'), ...openPanels().map(id => document.getElementById(id))].filter(Boolean);
}

/** The next frame's timestamp, bounded in wall-clock time for a WebView that stops
 *  producing frames (occluded / throttled window). */
const nextFrame = () => new Promise(resolve => {
    const timer = setTimeout(() => resolve(performance.now()), 100);
    requestAnimationFrame(time => { clearTimeout(timer); resolve(time); });
});
/** Wait until rendering has caught up — one frame within 50ms of the previous — for at
 *  most 600ms. */
async function caughtUp(valid) {
    const end = performance.now() + 600;
    let last = await nextFrame();
    while (valid() && performance.now() < end) {
        const now = await nextFrame();
        if (now - last < 50) return;
        last = now;
    }
}

/** The sheet clips its own pages (外观, 关于) at its edge. A native drawer is a fixed sibling
 *  the sheet cannot clip, so a centred sheet (641–1000px) would show it sliding across the
 *  backdrop. Its container never moves: clip that at the sheet's right edge, the one a
 *  slide crosses — for the whole time the sheet is up, as one clip change repaints every
 *  drawer (~150ms) and would land in the middle of a page switch. */
function clipDrawers(on) {
    const holder = document.getElementById('top-settings-holder');
    if (!holder) return;
    if (!on || !root) return holder.style.removeProperty('clip-path');
    const edge = Math.round(root.getBoundingClientRect().right - holder.getBoundingClientRect().left);
    holder.style.setProperty('clip-path', `polygon(-100000px -100000px, ${edge}px -100000px, ${edge}px 100000px, -100000px 100000px)`);
}

/** The native drawers are siblings of the frame, not its children. Animate both
 * surfaces on one clock; never clone a live form or move a host content node. */
async function phoneMotion(kind, nodes, valid = () => true) {
    const caught = new Map(interrupted);
    interrupted.clear();
    if (!phoneMode || !valid()) return;
    document.body.dataset.ag2SetMotion = kind;
    if (document.hidden) return;
    if (reducedMotion()) {
        // [B1] Gentler reduced motion: drop slide translation, keep <=160ms opacity crossfade.
        // For exit (`down` / `pop`), fade from live computed opacity and keep fill:forwards in
        // `exitAnims` until the caller hides the sheet/drawer so nothing flashes back to 1.
        const out = kind === 'down' || kind === 'pop';
        const duration = out ? MOTION.exit : MOTION.dur;
        const readOp = el => {
            if (!out) return 0;
            const v = parseFloat(getComputedStyle(el).opacity);
            return Number.isFinite(v) ? v : 1;
        };
        const toOp = out ? 0 : 1;
        const animations = nodes.map(node => node.animate(
            [{ opacity: readOp(node) }, { opacity: toOp }],
            { duration, easing: 'ease', fill: out ? 'forwards' : 'both' },
        ));
        if (dim && !dim.hidden && (kind === 'down' || kind === 'up')) {
            animations.push(dim.animate(
                [{ opacity: readOp(dim) }, { opacity: toOp }],
                { duration, easing: 'ease', fill: out ? 'forwards' : 'both' },
            ));
        }
        for (const a of animations) pageAnimations.add(a);
        const detach = () => { for (const a of animations) pageAnimations.delete(a); };
        const release = () => { for (const a of animations) { a.cancel(); pageAnimations.delete(a); } };
        let timer = 0;
        await Promise.race([
            Promise.all(animations.map(a => a.finished.catch(() => {}))),
            new Promise(resolve => { timer = setTimeout(resolve, duration + 160); }),
        ]);
        clearTimeout(timer);
        if (out && valid()) {
            detach();
            exitAnims.push(...animations);
        } else {
            release();
        }
        return;
    }
    const width = root?.getBoundingClientRect().width || innerWidth;
    const from = kind === 'up' ? `0 ${innerHeight}px` : kind === 'push' ? `${width}px 0` : kind === 'list' ? `${-width * .12}px 0` : '0 0';
    const to = kind === 'pop' ? `${width}px 0` : kind === 'down' ? `0 ${innerHeight}px` : '0 0';
    const xy = v => v.split(' ').map(n => parseFloat(n) || 0);
    const [fx, fy] = xy(from), [tx, ty] = xy(to);
    // Taking over an interrupted motion: start where it left the surface, for the share of
    // the duration the remaining distance needs (one clock for every surface).
    const lead = nodes.map(n => caught.get(n)?.xy).find(Boolean);
    const share = lead ? Math.min(1, Math.hypot(tx - lead[0], ty - lead[1]) / (Math.hypot(tx - fx, ty - fy) || 1)) : 1;
    const full = kind === 'list' ? MOTION.dur : MOTION.panel;
    const duration = lead ? Math.max(120, Math.round(full * share)) : full;
    const animations = nodes.map(node => {
        const c = caught.get(node)?.xy;
        return node.animate([{ translate: c ? `${c[0]}px ${c[1]}px` : from }, { translate: to }], {
            duration, easing: MOTION.sheet, fill: 'both',
        });
    });
    // The dim follows the sheet: out with it on close (it used to vanish at the end), back in
    // from where a cancelled close left it.
    const dimFrom = caught.get(dim)?.o;
    if (dim && !dim.hidden && (kind === 'down' || (kind === 'up' && dimFrom != null))) {
        const o0 = dimFrom ?? (parseFloat(getComputedStyle(dim).opacity) || 1);
        animations.push(dim.animate([{ opacity: o0 }, { opacity: kind === 'down' ? 0 : 1 }], { duration, easing: MOTION.sheet, fill: 'both' }));
    }
    for (const animation of animations) { animation.pause(); pageAnimations.add(animation); }
    const release = () => { for (const animation of animations) { animation.cancel(); pageAnimations.delete(animation); } };
    // Hold the first frame until rendering has caught up. A heavy native page (通用, 世界书)
    // otherwise spends the start of the slide being laid out and painted, and the first
    // frame shown is already halfway.
    if (kind !== 'down') {
        await caughtUp(() => valid() && !animations.some(animation => animation.playState === 'idle'));
        if (!valid() || animations.some(animation => animation.playState === 'idle')) return release();
    }
    const start = document.timeline.currentTime;
    for (const animation of animations) animation.startTime = start;
    // A WebView whose animation clock stalls must not leave the page half-pushed over the
    // list: settle on wall-clock time too.
    let timer = 0;
    await Promise.race([
        Promise.all(animations.map(animation => animation.finished.catch(() => {}))),
        new Promise(resolve => { timer = setTimeout(resolve, duration + 200); }),
    ]);
    clearTimeout(timer);
    release();
}
const stEvents = [];
let selectObserver = null;
const selectButtons = new Set();

function stopSelects() {
    selectObserver?.disconnect();
    selectObserver = null;
}

function clearSelects() {
    stopSelects();
    for (const button of selectButtons) button.remove();
    selectButtons.clear();
}

function watchSelects(container) {
    // Keep native selectedcontent buttons while this window is alive. Recreating
    // them on each page switch invalidates the drawer just as its slide starts.
    // Only the active page is observed; close/unmount removes all owned buttons.
    stopSelects();
    if (!container || !CSS.supports('appearance', 'base-select') || !('HTMLSelectedContentElement' in window)) return;
    const selector = 'select:not([multiple]):not([size]):not(.select2-hidden-accessible)';
    const enhance = candidates => {
        for (const button of selectButtons) {
            if (!button.isConnected || !button.parentElement.matches(selector)) {
                button.remove();
                selectButtons.delete(button);
            }
        }
        // Read every appearance before writing any button: a style read after each insertion
        // restyles the whole document once per select (seconds on 通用 / a full 世界书).
        const selects = [...candidates].filter(select => {
            if (!container.contains(select) || !select.matches(selector)) return false;
            const button = select.querySelector(':scope > button');
            // Updating an option's text/value does not change a select's appearance.
            // Reuse the known native control without forcing style/layout again.
            return button ? selectButtons.has(button) : getComputedStyle(select).appearance === 'base-select';
        });
        for (const select of selects) {
            let button = select.querySelector(':scope > button');
            if (button && !selectButtons.has(button)) continue; // respect another owner's custom select
            if (!button) {
                button = h('button', 'ag2-select-button');
                button.type = 'button';
                button.tabIndex = -1; // native select remains the single focus stop
                button.append(document.createElement('selectedcontent'));
                selectButtons.add(button);
                select.prepend(button);
            }
            // UA handles value changes. Also mirror labels updated in-place by ST.
            const chosen = button.firstElementChild, option = select.selectedOptions[0];
            const html = option?.innerHTML || '';
            if (chosen.innerHTML !== html) chosen.innerHTML = html;
        }
    };
    enhance(container.querySelectorAll(selector));
    selectObserver = new MutationObserver(records => {
        const candidates = new Set();
        let removed = false;
        for (const r of records) {
            const target = r.target.nodeType === Node.ELEMENT_NODE ? r.target : r.target.parentElement;
            if (target?.closest('selectedcontent')) continue; // the UA's own value mirror
            const own = [...r.addedNodes, ...r.removedNodes];
            if (own.length && own.every(n => n.classList?.contains('ag2-select-button'))) continue;
            const select = target?.closest('select');
            if (select) {
                candidates.add(select);
                continue;
            }
            // Native prompt-manager updates can replace one dropdown repeatedly.
            // Only inspect that subtree, not every hidden backend dropdown as well.
            for (const node of r.addedNodes) if (node.nodeType === Node.ELEMENT_NODE) {
                if (node.matches('select')) candidates.add(node);
                for (const child of node.querySelectorAll('select')) candidates.add(child);
            }
            if (r.removedNodes.length) removed = true;
        }
        if (candidates.size || removed) enhance(candidates);
    });
    selectObserver.observe(container, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['multiple', 'size', 'class'] });
}

export const isOpen = () => isOpenNow;
export const currentPage = () => cur;

const openPanels = () => PANEL_IDS.filter(id => document.getElementById(id)?.classList.contains('openDrawer'));

// ------------------------------------------------------------------ frame

function build() {
    dim = guard(h('div'));
    dim.id = 'ag2-set-dim';
    dim.hidden = true;
    dim.addEventListener('pointerdown', e => { if (e.button === 0 || e.pointerType !== 'mouse') close(); });

    root = guard(h('section'));
    root.id = 'ag2-settings';
    root.hidden = true;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'ag2-set-title');
    root.tabIndex = -1; // fallback for an empty/loading logical focus domain
    let groups = '';
    for (let g = 0; g <= 3; g++) {
        groups += `<div class="ag2-set-grp${g === 3 ? ' ag2-set-grp-end' : ''}">` + PAGES.filter(p => p.group === g).map(p => `
            <button type="button" class="ag2-set-item" data-page="${p.id}">
                <span class="ag2-tile ag2-tile-${p.tile}">${icon(p.icon, 15)}</span>
                <span class="ag2-set-item-name">${p.name}</span><span class="ag2-set-item-v"></span>
            </button>`).join('') + '</div>';
    }
    root.innerHTML = `
        <div class="ag2-set-grab" aria-hidden="true"></div>
        <nav class="ag2-set-nav" aria-label="设置分类">
            <div class="ag2-set-phead"><span class="ag2-set-ptitle">设置</span><button type="button" class="ag2-set-done">完成</button></div>
            <label class="ag2-set-search">${icon('search', 15)}<input type="search" placeholder="搜索设置" aria-label="搜索设置" aria-controls="ag2-set-results" autocomplete="off" spellcheck="false"></label>
            <div class="ag2-set-results" id="ag2-set-results" role="list" aria-label="搜索结果" hidden></div>
            <div class="ag2-set-me" role="button" tabindex="0" data-page="persona" aria-label="人设">
                <img class="ag2-av" alt="" draggable="false"><span class="ag2-set-me-t"><span class="ag2-set-me-name"></span><span class="ag2-set-me-sub">当前人设</span></span>${icon('chevron-right', 16, 'ag2-set-chev')}
            </div>
            ${groups}
        </nav>
        <div class="ag2-set-page">
            <header class="ag2-set-head">
                <button type="button" class="ag2-set-back" aria-label="返回设置">${icon('chevron-left', 22)}<span>设置</span></button>
                <div class="ag2-set-titles"><h1 id="ag2-set-title"></h1><p class="ag2-set-lead"></p></div>
                <button type="button" class="ag2-set-close" aria-label="关闭设置" title="关闭（Esc）">${icon('x', 17)}</button>
                <nav class="ag2-anchors" aria-label="页内跳转" hidden></nav>
            </header>
            <div class="ag2-set-body" tabindex="-1"></div>
        </div>`;
    root.querySelector('.ag2-set-nav').addEventListener('click', e => {
        const b = e.target.closest('[data-page]');
        if (b) go(b.dataset.page);
    });
    root.querySelector('.ag2-set-nav').addEventListener('keydown', onNavKey);
    // the persona row is a two-line cell (div[role=button], like the sidebar rows)
    root.querySelector('.ag2-set-me').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go('persona'); } });
    root.querySelector('.ag2-set-close').addEventListener('click', () => close());
    root.querySelector('.ag2-set-done').addEventListener('click', () => close());
    root.querySelector('.ag2-set-back').addEventListener('click', () => list({ focus: true }));
    for (const sel of ['.ag2-set-grab', '.ag2-set-phead', '.ag2-set-head']) dragDismiss(root.querySelector(sel));
    // Cross-page search (P2b): search.js + its index load on the first keystroke.
    const q = root.querySelector('.ag2-set-search input');
    q.addEventListener('input', e => onSearch(e.target.value));
    q.addEventListener('keydown', onSearchKey);
    const results = root.querySelector('.ag2-set-results');
    results.addEventListener('click', e => { const b = e.target.closest('.ag2-res'); if (b) pickResult(Number(b.dataset.i)); });
    results.addEventListener('keydown', onResultsKey);
    root.querySelector('.ag2-anchors').addEventListener('click', onAnchorClick);
    const body = root.querySelector('.ag2-set-body');
    body.addEventListener('click', e => { if (cur === 'look') onLookClick(e); });
    body.addEventListener('input', e => { if (cur === 'look') onLookInput(e); });
    body.addEventListener('change', e => { if (cur === 'look') onLookInput(e); });
    document.body.append(dim, root);

    // nav status follows ST (connection source, extension count)
    const { eventSource, eventTypes: E } = ctx();
    for (const t of [E.ONLINE_STATUS_CHANGED, E.CHATCOMPLETION_SOURCE_CHANGED, E.MAIN_API_CHANGED, E.SETTINGS_UPDATED]) {
        if (!t) continue;
        const fn = () => {
            searchMod?.reset(); // the API source decides which ST controls exist
            if (!isOpenNow) return;
            updateNavStatus();
            // the source changes which headings exist on 连接 / 生成参数
            if (ANCHORS[cur]) setTimeout(() => { if (isOpenNow && ANCHORS[cur]) renderAnchors(cur); }, 60);
        };
        eventSource.on(t, fn);
        stEvents.push([t, fn]);
    }
}

// ------------------------------------------------------------------ cross-page search (§5.5)

let searchMod = null;
let searchSeq = 0;
let results = [];

const loadSearch = async () => {
    if (!searchMod) {
        const mod = current(await import('./search.js?v=20261204TT23'));
        if (!mod) return null;
        mod.init(PAGES.map(({ id, name, lead }) => ({ id, name, lead })));
        searchMod = mod;
    }
    return searchMod;
};

const escHtml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function markMatch(text, q) {
    const i = text.toLowerCase().indexOf(q.toLowerCase());
    if (!q || i < 0 || text.toLowerCase().length !== text.length) return escHtml(text); // offsets would not line up
    return escHtml(text.slice(0, i)) + '<mark>' + escHtml(text.slice(i, i + q.length)) + '</mark>' + escHtml(text.slice(i + q.length));
}

async function onSearch(raw) {
    const q = String(raw || '').trim();
    const seq = ++searchSeq;
    const box = root.querySelector('.ag2-set-results');
    if (!q) {
        results = [];
        box.replaceChildren();
        box.hidden = true;
        root.classList.remove('ag2-searching');
        return;
    }
    const mod = await loadSearch();
    if (!mod || seq !== searchSeq || !root) return; // stale files, or a newer keystroke won
    results = mod.query(q);
    root.classList.add('ag2-searching');
    box.hidden = false;
    if (!results.length) {
        box.innerHTML = '<div class="ag2-res-empty">没有找到相关设置</div>';
        return;
    }
    box.innerHTML = results.map((r, i) => {
        const p = PAGE[r.page];
        const grp = r.group && r.group !== p.name ? r.group : ''; // “背景 › 背景 › …” reads as a stutter
        const path = r.kind === 'page' ? '设置页' : [p.name, grp].filter(Boolean).join(' › ');
        const full = r.kind === 'page' ? p.name : [p.name, grp, r.label].filter(Boolean).join(' › ');
        return `<button type="button" class="ag2-res${i === 0 ? ' ag2-sel' : ''}" role="listitem" data-i="${i}" title="${escHtml(full)}" aria-label="${escHtml(full)}">
            <span class="ag2-tile ag2-tile-${p.tile}">${icon(p.icon, 13)}</span>
            <span class="ag2-res-txt"><span class="ag2-res-item">${markMatch(r.label, q)}</span><span class="ag2-res-path">${escHtml(path)}</span></span>
        </button>`;
    }).join('');
}

function clearSearch() {
    const q = root?.querySelector('.ag2-set-search input');
    if (q?.value) q.value = '';
    onSearch('');
}

function onSearchKey(e) {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') {
        const first = root.querySelector('.ag2-res');
        if (first) { e.preventDefault(); first.focus(); }
    } else if (e.key === 'Enter') {
        if (results.length) { e.preventDefault(); pickResult(0); }
    }
}

function onResultsKey(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...root.querySelectorAll('.ag2-res')];
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.key === 'ArrowUp' && i === 0) { root.querySelector('.ag2-set-search input').focus(); return; }
    items[Math.min(items.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus();
}

/** Go to the result's page, open its group, scroll it into view, flash it. */
async function pickResult(i) {
    const r = results[i];
    if (!r || !searchMod) return null;
    for (const b of root.querySelectorAll('.ag2-res')) b.classList.toggle('ag2-sel', Number(b.dataset.i) === i);
    return searchMod.reveal(r, page => go(page), root.querySelector('.ag2-set-body'));
}

/** Test / P4 hook: run a query and reveal the first hit (P4's palette shares the index). */
export async function searchAndReveal(q, i = 0) {
    const input = root?.querySelector('.ag2-set-search input');
    if (!input) return null;
    input.value = q;
    await onSearch(q);
    return { results: results.map(r => ({ page: r.page, group: r.group || '', label: r.label, kind: r.kind })), hit: await pickResult(i) };
}

export async function searchIndex(q) {
    const mod = await loadSearch();
    if (!mod) return [];
    return mod.query(q).map(r => ({ page: r.page, group: r.group || '', label: r.label, kind: r.kind }));
}

// ---- P4 command palette: same index, same reveal (DESIGN §5.7 “与设置窗口共用同一份索引”)
/** Page meta for result rows (name, tile colour, icon). */
export const pageMeta = id => PAGE[id] ? { id, name: PAGE[id].name, icon: PAGE[id].icon, tile: PAGE[id].tile } : null;
/** Raw results (with element refs) for the palette; `fresh` drops the index first. */
export async function searchItems(q, max = 12, { fresh = false } = {}) {
    const mod = await loadSearch();
    if (!mod) return [];
    if (fresh) mod.reset();
    return mod.query(q, max);
}
/** Opens the window on the result's page, then scrolls to / flashes the item. */
export async function revealItem(r) {
    const mod = await loadSearch();
    if (!mod) return null;
    await open(r.page);
    if (!isOpenNow) return null;
    return mod.reveal(r, page => go(page), root.querySelector('.ag2-set-body'));
}

// ------------------------------------------------------------------ sliders: accent fill
// ST's range inputs get --ag2-pct (CSS draws the accent part of the track up to it).
function onPanelInput(e) {
    const t = e.target;
    if (!(t instanceof HTMLInputElement) || !PAGE[cur]?.panel) return;
    const panel = document.getElementById(PAGE[cur].panel);
    if (!panel?.contains(t)) return;
    if (t.type === 'range') paintOneRange(t);
    else if (t.type === 'number') setTimeout(() => paintRanges(panel), 0); // ST syncs the slider from its box
}

// ------------------------------------------------------------------ anchor capsules (long pages)
const visibleEl = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
const shortLabel = s => String(s || '').replace(/\s*[（(][^）)]*[）)]\s*/g, ' ').replace(/\s+/g, ' ').trim(); // long ones: CSS ellipsis + title
const firstVisible = (root, sel) => [...root.querySelectorAll(sel)].find(visibleEl) || null;
const ANCHORS = {
    api: {
        scroll: '#rm_api_block',
        items: root => [...root.querySelectorAll('h3, h4')].filter(visibleEl).map(e => [shortLabel(e.firstChild?.textContent?.trim() ? e.firstChild.textContent : e.textContent), e]),
    },
    ai: {
        scroll: '#left-nav-panel > .scrollableInner',
        items: root => [
            ['预设', firstVisible(root, '#respective-presets-block')],
            ['长度', firstVisible(root, '#respective-ranges-and-temps .range-block, #respective-ranges-and-temps')],
            ['采样', firstVisible(root, '.range-block:has(input[type="range"][id^="temp"])')],
            ['提示词', firstVisible(root, '#range_block_openai > .inline-drawer, #range_block_openai .inline-drawer')],
            ['高级', firstVisible(root, '#advanced-ai-config-block .inline-drawer, #advanced-ai-config-block .range-block, #advanced-ai-config-block')],
        ],
    },
    fmt: {
        scroll: '#AdvancedFormatting',
        items: root => [...root.querySelectorAll('h4.standoutHeader')].filter(visibleEl).map(e => [shortLabel(e.textContent), e]),
    },
};
let anchorList = [];
let anchorScroller = null;
let spyRaf = 0;
// a clicked capsule stays current until the user scrolls by hand: the smooth scroll passes
// other sections on the way, and near the end of a page the target may never reach the top
let anchorPin = null;
const unpin = () => { anchorPin = null; };
const PIN_OFF = ['wheel', 'touchstart', 'pointerdown', 'keydown'];

function renderAnchors(page) {
    const bar = root.querySelector('.ag2-anchors');
    const focusedLabel = bar.contains(document.activeElement) ? document.activeElement.textContent : null;
    // a re-render on the same page (ST settings events fire often) keeps the clicked
    // capsule pinned when its label still exists
    const keep = document.body.dataset.ag2Anchors === page && anchorPin != null ? anchorList[anchorPin]?.label : null;
    detachSpy();
    anchorList = [];
    // The phone sheet hides this desktop-only bar. Measuring every native section
    // and tracking scroll positions there forced layout without producing any UI.
    // Crossing the layout breakpoint closes the window; desktop rebuilds on open.
    const def = !phoneMode && ANCHORS[page];
    const panel = def && document.getElementById(PAGE[page].panel);
    if (def && panel) {
        const seen = new Set();
        for (const [label, el] of def.items(panel)) {
            if (!el || !label || seen.has(el)) continue;
            seen.add(el);
            anchorList.push({ label, el });
        }
    }
    if (anchorList.length < 2) {
        bar.hidden = true;
        bar.replaceChildren();
        delete document.body.dataset.ag2Anchors;
        anchorList = [];
        return;
    }
    // SETTINGS_UPDATED can arrive while keyboard focus is on a capsule. Keep unchanged
    // buttons instead of detaching the focused node on every status refresh.
    const buttons = [...bar.querySelectorAll('.ag2-anchor')];
    if (buttons.length !== anchorList.length || buttons.some((b, i) => b.textContent !== anchorList[i].label)) {
        bar.innerHTML = anchorList.map((a, i) => `<button type="button" class="ag2-anchor" data-i="${i}" title="${escHtml(a.label)}">${escHtml(a.label)}</button>`).join('');
        if (focusedLabel != null && !stLayerUp() && !isMenuOpen()) {
            ([...bar.children].find(b => b.textContent === focusedLabel) || bar.firstElementChild)?.focus({ preventScroll: true });
        }
    }
    bar.hidden = false;
    document.body.dataset.ag2Anchors = page;
    anchorScroller = document.querySelector(def.scroll);
    anchorScroller?.addEventListener('scroll', onSpyScroll, { passive: true });
    for (const t of PIN_OFF) anchorScroller?.addEventListener(t, unpin, { passive: true });
    const k = keep == null ? -1 : anchorList.findIndex(a => a.label === keep);
    anchorPin = k >= 0 ? k : null;
    spy();
}

/**
 * Before a page shows: reserve the anchor bar's height for pages that have one (or drop it),
 * empty until renderAnchors fills it once the drawer is open. Otherwise the page's content
 * appears first and then moves down 68px under the cursor.
 */
function presetAnchors(page) {
    const bar = root.querySelector('.ag2-anchors');
    detachSpy();
    anchorList = [];
    bar.hidden = true;
    bar.replaceChildren();
    if (!phoneMode && ANCHORS[page]) document.body.dataset.ag2Anchors = page;
    else delete document.body.dataset.ag2Anchors;
}

function detachSpy() {
    anchorScroller?.removeEventListener('scroll', onSpyScroll);
    for (const t of PIN_OFF) anchorScroller?.removeEventListener(t, unpin);
    anchorScroller = null;
    anchorPin = null;
    cancelAnimationFrame(spyRaf);
}

function onSpyScroll() {
    cancelAnimationFrame(spyRaf);
    spyRaf = requestAnimationFrame(() => spy()); // not (spy): rAF passes a timestamp as `forced`
}

/** Current anchor = the last one whose top has reached the scroller's top edge (ties keep
 *  the current one: 提示词与格式 has three columns starting at the same height). */
function spy(forced = null) {
    const sc = anchorScroller;
    const bar = root?.querySelector('.ag2-anchors');
    if (!sc || !bar || !anchorList.length) return;
    let cur = forced ?? anchorPin;
    if (cur == null) {
        const top = sc.getBoundingClientRect().top;
        const prev = Number(bar.querySelector('[aria-current="true"]')?.dataset.i ?? -1);
        let best = 0, bestY = -Infinity;
        anchorList.forEach((a, i) => {
            const y = a.el.getBoundingClientRect().top - top;
            if (y <= 24 && (y > bestY + 1 || (Math.abs(y - bestY) <= 1 && i === prev))) { best = i; bestY = y; }
        });
        if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2 && prev >= 0) {
            // at the very bottom the clicked anchor may never reach the top: keep it
            const py = anchorList[prev]?.el.getBoundingClientRect().top - top;
            if (py >= 0 && py < sc.clientHeight) best = prev;
        }
        cur = best;
    }
    for (const b of bar.querySelectorAll('.ag2-anchor')) b.setAttribute('aria-current', String(Number(b.dataset.i) === cur));
}

function onAnchorClick(e) {
    const b = e.target.closest('.ag2-anchor');
    const a = b && anchorList[Number(b.dataset.i)];
    if (!a || !anchorScroller) return;
    const sc = anchorScroller;
    const reduced = document.body.classList.contains('reduced-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const top = sc.scrollTop + (a.el.getBoundingClientRect().top - sc.getBoundingClientRect().top) - 8;
    anchorPin = Number(b.dataset.i);
    sc.scrollTo({ top: Math.max(0, top), behavior: reduced ? 'auto' : 'smooth' });
    spy();
}

function onNavKey(e) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...root.querySelectorAll('.ag2-set-item:not([hidden])')];
    if (!items.length) return;
    e.preventDefault();
    const i = items.indexOf(document.activeElement);
    const next = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
    next.focus();
    go(next.dataset.page);
}

function updateNavStatus() {
    const set = (page, text) => { const v = root.querySelector(`[data-page="${page}"] .ag2-set-item-v`); if (v) { v.textContent = text || ''; v.title = text || ''; } };
    let api = '';
    try {
        const main = $('#main_api').val();
        api = main === 'openai' ? $('#chat_completion_source option:selected').text() : $('#main_api option:selected').text();
    } catch { /* */ }
    // short status: “自定义（兼容 OpenAI）” → “自定义”
    set('api', String(api || '').replace(/\s*[（(].*$/, '').trim());
    const ext = document.querySelectorAll('#extensions_settings > .extension_container, #extensions_settings2 > .extension_container, #extensions_settings > .inline-drawer, #extensions_settings2 > .inline-drawer').length
        || document.querySelectorAll('#extensions_settings > *, #extensions_settings2 > *').length;
    const ev = root.querySelector('[data-page="ext"] .ag2-set-item-v');
    if (ev) { ev.textContent = ext ? String(ext) : ''; ev.classList.toggle('ag2-set-badge', !!ext); }
    set('about', version);
    if (!version) fetchVersion();
    if (phoneMode) { // persona row (phone list, design 05)
        const me = root.querySelector('.ag2-set-me');
        const meImg = me.querySelector('img');
        meImg.dataset.ag2AvKeep = '1';
        meImg.dataset.ag2AvName = ctx().name1 || '人设';
        meImg.src = thumb('persona', personaAvatar());
        me.querySelector('.ag2-set-me-name').textContent = ctx().name1 || '人设';
    }
}

async function fetchVersion() {
    try {
        const r = await fetch('/version');
        const j = await r.json();
        version = String(j.pkgVersion || '').trim();
        if (version && root) {
            root.querySelector('[data-page="about"] .ag2-set-item-v').textContent = version;
            if (cur === 'about') renderAbout();
        }
    } catch { /* offline */ }
}

// ------------------------------------------------------------------ open / switch / close

/**
 * page: one of PAGES ids; null → the ST drawer that is already open (adopted), else the
 * last page, else 外观.
 */
export function open(page = null) {
    if (!root) build();
    const phone = isOpenNow ? phoneMode : isPhone();
    if (!PAGE[page]) {
        const adopt = pending ? [] : openPanels(); // an old close/open is not a fresh external drawer intent
        // phones open on the list level unless a drawer is being adopted
        page = adopt.length ? pageOfPanel(adopt[adopt.length - 1]) : (phone ? null : local.get('setPage', 'look'));
        if (!PAGE[page] && !phone) page = 'look';
    }
    if (!isOpenNow) {
        // Re-opened while closing: the desktop fade turns around; a sheet sliding down is
        // caught where it is and slides back up from there (not hidden and replayed).
        dropExit({ reverse: true });
        cancelPageMotion();
        const resumed = phone && interrupted.has(root);
        isOpenNow = true;
        phoneMode = phone;
        phoneEntry = phone;
        if (phone && !resumed) document.body.dataset.ag2SetMotion = 'opening';
        root.classList.toggle('ag2-set-phone', phone);
        root.dataset.level = 'list';
        opener = document.activeElement instanceof HTMLElement && !root.contains(document.activeElement) ? document.activeElement : null;
        clearSettled();
        flag.set('ag2-set-open');
        dim.hidden = false;
        root.hidden = false;
        settleTimer = setTimeout(markSettled, phone ? 420 : 340);
        clipDrawers(phone);
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', onResize);
        document.addEventListener('focusin', onFocus, true);
        document.addEventListener('input', onPanelInput, true);
        document.addEventListener('change', onPanelInput, true);
        updateNavStatus();
    }
    if (!PAGE[page]) return list({ focus: true });
    return go(page, { focus: true });
}

/** Phone sheet: back to the list level (closes the page's ST drawer). Serialised like go(). */
export function list(opt = {}) {
    return navigation(valid => listNow(opt, valid));
}

async function listNow({ focus = false } = {}, valid) {
    if (!isOpenNow) return;
    stopSelects();
    closeSelect2s();
    const was = cur;
    clearTimeout(closeTimer);
    switching++;
    try {
        if (phoneMode && was && !phoneEntry) {
            await phoneMotion('pop', pageSurfaces(), valid);
            if (!valid()) return;
        }
        root.dataset.level = 'list';
        searchMod?.clearHit();
        detachSpy();
        delete document.body.dataset.ag2Anchors;
        for (const id of openPanels()) if (!await switchPanel(id, false, valid)) return;
        if (!valid()) return;
        renderBody(null);
        cur = null;
        delete document.body.dataset.ag2Set;
        root.classList.remove('ag2-set-st');
        for (const b of root.querySelectorAll('.ag2-set-item')) { b.classList.remove('ag2-on'); b.removeAttribute('aria-current'); }
        if (phoneMode) {
            const entering = phoneEntry;
            phoneEntry = false;
            if (entering) await phoneMotion('up', [root], valid);
            if (valid()) {
                document.body.dataset.ag2SetMotion = 'active';
                markSettled();
            }
        }
    } finally {
        switching--;
        if (valid()) { dropExit(); interrupted.clear(); }
    }
    if (!valid()) return;
    if (focus) (root.querySelector(`.ag2-set-nav [data-page="${was}"]`) || root.querySelector('.ag2-set-done'))?.focus({ preventScroll: true });
    ensureFocus();
}

/** Phone sheet: drag the grabber / a head down to dismiss (both sheet and drawer follow). */
const translated = new Set();
let dragSheetH = 0;
function sheetOffset(dy = null) {
    // `translate` is independent of the entry keyframe's transform. Write only the
    // two surfaces, not an inherited top variable that reflows every ST control.
    const nodes = dy == null ? [...translated] : [root, ...openPanels().map(id => document.getElementById(id))].filter(Boolean);
    for (const node of nodes) {
        if (dy == null) node.style.removeProperty('translate');
        else { translated.add(node); node.style.setProperty('translate', `0 ${dy}px`); }
    }
    if (dy == null) { translated.clear(); dragSheetH = 0; dim?.style.removeProperty('opacity'); }
    else {
        // the dim lightens with the distance the sheet has travelled (height cached at pointerdown)
        dim?.style.setProperty('opacity', String(dimAt(dy)));
    }
}
const dimAt = dy => Math.max(0, Math.min(1, 1 - dy / (dragSheetH || root?.getBoundingClientRect().height || innerHeight || 1)));
function dragDismiss(handle) {
    handle?.addEventListener('pointerdown', e => {
        if (!isOpenNow || !phoneMode || !e.isPrimary || e.button > 0 || dragging
            || e.target.closest('button, input, a, select, textarea')) return;
        const startDy = parseFloat(getComputedStyle(root).translate.split(' ')[1]) || 0;
        cancelPageMotion();
        interrupted.clear(); // the finger owns the position now
        activeDragCleanup?.(); // a new pointer takes over the current presentation position
        dragSheetH = root.getBoundingClientRect().height || innerHeight;
        dragging = true;
        const pointerId = e.pointerId;
        tryCapture(handle, pointerId);
        const y0 = e.clientY - startDy;
        const t0 = performance.now();
        let dy = startDy;
        const samples = [[t0, e.clientY]];
        sheetOffset(dy);
        flag.set('ag2-sheet-drag');
        const move = ev => {
            if (ev.pointerId !== pointerId) return;
            // upward past the rest position: Apple rubber-band curve (asymptotic resistance)
            const raw = ev.clientY - y0;
            dy = raw >= 0 ? raw : rubberband(raw, Math.min(dragSheetH || 240, 240), 0.45);
            sheetOffset(dy);
            const now = performance.now();
            samples.push([now, ev.clientY]);
            while (samples.length > 2 && now - samples[0][0] > 100) samples.shift();
        };
        const cleanup = (keepPosition = false) => {
            tryRelease(handle, pointerId);
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', cancel);
            window.removeEventListener('blur', cleanup);
            if (keepPosition !== true) {
                flag.set('ag2-sheet-drag', false);
                sheetOffset();
            }
            activeDragCleanup = null;
            dragging = false;
        };
        const cancel = ev => { if (ev.pointerId === pointerId) cleanup(); };
        const up = ev => {
            if (ev.pointerId !== pointerId) return;
            // Velocity of the release itself: last ~100ms + Apple deceleration projection.
            const now = performance.now();
            const s0 = samples.find(s => now - s[0] <= 100) || [now, ev.clientY];
            const v = (ev.clientY - s0[1]) / Math.max(16, now - s0[0]); // px/ms
            const sheetH = dragSheetH || innerHeight;
            const projected = dy + projectMomentum(v);
            const dismiss = dy > 16 && (
                v > 0.11
                || (projected > sheetH * 0.42 && v >= -0.15)
                || (dy > Math.min(120, sheetH * 0.28) && v >= -0.2)
            );
            cleanup(true);
            settleDrag(dy, dismiss, v);
        };
        activeDragCleanup = cleanup;
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
        window.addEventListener('blur', cleanup);
    });
}

function settleDrag(from, dismiss, v = 0) {
    if (reducedMotion()) {
        flag.set('ag2-sheet-drag', false);
        if (dismiss) close({ motion: true, keepDragOffset: true });
        else sheetOffset();
        return;
    }
    const to = dismiss ? Math.max(from, innerHeight) : 0;
    const dur = releaseDuration(Math.abs(to - from), v, MOTION.dur);
    const easing = dismiss ? MOTION.sheet : ((from < -6 || Math.abs(v) > 0.45) ? MOTION.snap : MOTION.ease);
    let cancelled = false;
    sheetOffset(from);
    const start = performance.now();
    const animations = [...translated].map(node => node.animate(
        [{ translate: `0 ${from}px` }, { translate: `0 ${to}px` }],
        { duration: dur, easing, fill: 'forwards' },
    ));
    if (dim) animations.push(dim.animate([{ opacity: dimAt(from) }, { opacity: dismiss ? 0 : 1 }], { duration: dur, easing: MOTION.ease, fill: 'forwards' }));
    // One release timestamp for both surfaces, rather than each animation waiting for
    // its first render opportunity before starting the clock.
    for (const animation of animations) animation.startTime = start;
    const cleanup = () => {
        cancelled = true;
        for (const animation of animations) animation.cancel();
        window.removeEventListener('blur', cleanup);
        flag.set('ag2-sheet-drag', false);
        sheetOffset();
        activeDragCleanup = null;
    };
    activeDragCleanup = cleanup;
    window.addEventListener('blur', cleanup);
    Promise.race([
        Promise.all(animations.map(animation => animation.finished)),
        new Promise(resolve => setTimeout(resolve, dur + 200)), // stalled animation clock (see phoneMotion)
    ]).then(() => {
        if (cancelled) return;
        cleanup();
        if (dismiss) close({ motion: false });
    }).catch(() => { /* explicit close, blur, unmount or pointer takeover cancelled it */ });
}

/** Serialised: ST's drawer switch waits animation_duration, so clicks queue up instead of racing. */
export function go(page, opt = {}) {
    return navigation(valid => goNow(page, opt, valid));
}

async function goNow(page, { focus = false } = {}, valid) {
    if (!isOpenNow || !PAGE[page]) return;
    stopSelects();
    const p = PAGE[page];
    const previous = cur;
    clearTimeout(closeTimer);
    switching++;
    try {
        if (phoneMode && !phoneEntry && previous !== page) document.body.dataset.ag2SetMotion = 'switching';
        if (phoneMode) root.dataset.level = 'page'; // pushed over the list (§5.9)
        closeSelect2s();
        if (document.body.dataset.ag2Anchors !== page) presetAnchors(page);
        setCurrent(page);
        searchMod?.clearHit();
        if (p.panel) {
            // doNavbarIconClick closes every other unpinned drawer and opens this one.
            if (!await switchPanel(p.panel, true, valid)) return;
            for (const id of openPanels()) if (id !== p.panel && !await switchPanel(id, false, valid)) return;
            renderBody(null);
            paintRanges(document.getElementById(p.panel));
        } else {
            for (const id of openPanels()) if (!await switchPanel(id, false, valid)) return;
            if (!valid()) return;
            renderBody(page);
        }
        if (cur === page) renderAnchors(page);
        if (valid()) {
            const pEl = p.panel ? document.getElementById(p.panel) : null;
            if (pEl && root?.hasAttribute('data-ag2-settled')) pEl.setAttribute('data-ag2-settled', '');
            watchSelects(pEl || root.querySelector('.ag2-set-body'));
        }
        if (phoneMode && valid()) {
            const entering = phoneEntry;
            phoneEntry = false;
            if (entering) await phoneMotion('up', [root, ...openPanels().map(id => document.getElementById(id))], valid);
            else if (previous !== page) await phoneMotion('push', pageSurfaces(), valid);
            if (valid()) {
                document.body.dataset.ag2SetMotion = 'active';
                markSettled();
            }
        }
    } finally {
        switching--;
        if (valid()) interrupted.clear();
    }
    if (!valid()) return;
    if (focus) root.querySelector(phoneMode ? '.ag2-set-back' : `.ag2-set-item[data-page="${page}"]`)?.focus({ preventScroll: true });
    ensureFocus();
}

function setCurrent(page) {
    const p = PAGE[page];
    cur = page;
    local.set('setPage', page);
    document.body.dataset.ag2Set = page;
    root.classList.toggle('ag2-set-st', !!p.panel);
    root.querySelector('#ag2-set-title').textContent = p.name;
    root.querySelector('.ag2-set-lead').textContent = p.lead;
    for (const b of root.querySelectorAll('.ag2-set-item')) {
        const on = b.dataset.page === page;
        b.classList.toggle('ag2-on', on);
        if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    }
}

/**
 * Called by index.js's drawer observer while the window is open. `.openDrawer` is the source
 * of truth: a drawer ST opened by itself becomes the current page; if ST closed the current
 * drawer and nothing replaced it, the window closes too.
 */
export function sync(id, opened) {
    if (!isOpenNow || switching || pending) return;
    if (opened) {
        const page = pageOfPanel(id);
        if (page && page !== cur) go(page);
        return;
    }
    if (!PAGE[cur]?.panel || id !== PAGE[cur].panel) return;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
        if (isOpenNow && !switching && PAGE[cur]?.panel && !openPanels().length) {
            if (phoneMode) list(); else close(); // phones: back to the sheet's list
        }
    }, 450);
}

export async function close({ motion = true, keepDragOffset = false } = {}) {
    cancelPageMotion();
    stopSelects();
    closeSelect2s();
    if (!keepDragOffset) activeDragCleanup?.();
    if (!isOpenNow) return;
    const ticket = ++intent, previousOpener = opener;
    opener = null;
    isOpenNow = false;
    clearTimeout(closeTimer);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('focusin', onFocus, true);
    lastFocus = null;
    document.removeEventListener('input', onPanelInput, true);
    document.removeEventListener('change', onPanelInput, true);
    searchMod?.clearHit();
    detachSpy();
    delete document.body.dataset.ag2Anchors;
    if (phoneMode && motion && !phoneEntry) {
        await phoneMotion('down', [root, ...openPanels().map(id => document.getElementById(id))], () => ticket === intent && !isOpenNow && !!root);
        if (ticket !== intent || isOpenNow || !root) return;
    } else if (!phoneMode && motion && !document.hidden && !root.hidden) {
        // Desktop close: 160ms fade+scale normally; 140ms opacity-only fade under reduced motion.
        const rm = reducedMotion();
        const o = { duration: rm ? MOTION.exit : 160, easing: rm ? 'ease' : MOTION.ease, fill: 'forwards' };
        dropExit();
        const mine = exitAnims = [
            root.animate(rm ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.985 }], o),
            ...openPanels().map(id => document.getElementById(id)).filter(Boolean).map(n => n.animate([{ opacity: 1 }, { opacity: 0 }], o)),
            ...(dim ? [dim.animate([{ opacity: 1 }, { opacity: 0 }], o)] : []),
        ];
        let done = true;
        await Promise.race([Promise.all(mine.map(a => a.finished)), new Promise(r => setTimeout(r, 400))]).catch(() => { done = false; });
        if (!done || exitAnims !== mine || ticket !== intent || isOpenNow || !root) return;
    }
    phoneEntry = false;
    // Drawers close first (synchronous class flip inside doNavbarIconClick) while the window
    // CSS still positions them, so nothing flashes at ST's default drawer spot.
    // Keep all host toggles serial, including close while a host open is awaiting delay.
    const drained = enqueue(async () => {
        for (const id of openPanels()) await toggleDrawer(id, false);
    });
    flag.set('ag2-set-open', false); flag.set('ag2-sheet-drag', false);
    delete document.body.dataset.ag2Set;
    dim.hidden = true;
    root.hidden = true;
    root.dataset.level = 'list';
    delete document.body.dataset.ag2SetMotion;
    clearSearch();
    await drained;
    if (ticket === intent && !isOpenNow) {
        clearSelects(); // hidden now: cleanup cannot interrupt the exit animation
        clipDrawers(false);
        dropExit(); // drawers closed, window hidden: the faded state can go
        sheetOffset();
        clearSettled();
        interrupted.clear();
    }
    if (ticket === intent && !isOpenNow && previousOpener?.isConnected) previousOpener.focus({ preventScroll: true });
}

/** Shell teardown: nodes and listeners go; ST drawers stay as they are (the theme may have
 *  been switched from inside 通用, where the user keeps working in the classic drawer). */
export function unmount() {
    cancelPageMotion();
    interrupted.clear();
    dropExit();
    phoneEntry = false;
    delete document.body.dataset.ag2SetMotion;
    clearSelects();
    closeSelect2s();
    intent++;
    searchSeq++;
    activeDragCleanup?.();
    sheetOffset();
    clearSettled();
    isOpenNow = false;
    clearTimeout(closeTimer);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('focusin', onFocus, true);
    lastFocus = opener = null;
    document.removeEventListener('input', onPanelInput, true);
    document.removeEventListener('change', onPanelInput, true);
    searchMod?.clearHit();
    detachSpy();
    delete document.body.dataset.ag2Anchors;
    try { const { eventSource } = ctx(); for (const [t, fn] of stEvents) eventSource.removeListener(t, fn); } catch { /* */ }
    stEvents.length = 0;
    flag.set('ag2-set-open', false); flag.set('ag2-sheet-drag', false);
    delete document.body.dataset.ag2Set;
    clipDrawers(false);
    dim?.remove();
    root?.remove();
    dim = root = null;
    cur = null;
}

function onResize() {
    // Crossing 1000/1001 swaps window ⇄ sheet: close rather than morph (§4).
    if (isOpenNow && isPhone() !== phoneMode) close();
}

// ------------------------------------------------------------------ Esc layers

const visible = sel => { try { return $(sel).is(':visible'); } catch { return false; } };
/** ST layers that own Esc while they are up (they sit above the window). */
function stLayerUp() {
    return !!document.querySelector('dialog[open]')
        || !!document.querySelector('.select2-container--open') || tavernHelperModalOpen()
        || visible('#shadow_popup') || visible('#dialogue_popup') || visible('#character_popup')
        || visible('#completion_prompt_manager_popup')
        || visible('#select_chat_popup') || visible('#curEditTextarea') || visible('#dialogue_del_mes_cancel')
        || visible('.autoComplete, .ui-autocomplete, [role="menu"], [popover]:popover-open');
}

// The ST drawer is a sibling of our section, not a descendant. Keep a logical domain
// rather than inert-ing body children (which would disable the very page being edited).
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';
function focusScopes() {
    const panel = PAGE[cur]?.panel && document.getElementById(PAGE[cur].panel);
    return [root, panel?.classList.contains('openDrawer') ? panel : null].filter(Boolean);
}
function inFocusDomain(el) {
    return el instanceof HTMLElement && !el.matches(':disabled') && visibleEl(el) && !el.closest('[inert], [hidden]')
        && focusScopes().some(scope => scope.contains(el));
}
function focusItems() {
    return focusScopes().flatMap(scope => [...scope.querySelectorAll(FOCUSABLE)])
        .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && inFocusDomain(el))
        // Preserve native radio-group tab stops and positive tabindex ordering.
        .filter(el => !el.matches('input[type="radio"][name]') || !el.name
            || !focusScopes().some(scope => [...scope.querySelectorAll('input[type="radio"]')]
                .some(r => r.name === el.name && r.form === el.form && r.checked && r !== el && inFocusDomain(r))))
        .sort((a, b) => (a.tabIndex || Infinity) - (b.tabIndex || Infinity));
}
function firstFocusItem() {
    for (const scope of focusScopes()) {
        for (const el of scope.querySelectorAll(FOCUSABLE)) {
            if (el.tabIndex >= 0 && !el.matches(':disabled') && inFocusDomain(el)) return el;
        }
    }
    return root;
}
function ensureFocus() {
    if (!isOpenNow || switching || stLayerUp() || isMenuOpen()) return;
    if (inFocusDomain(document.activeElement)) return;
    const next = inFocusDomain(lastFocus) ? lastFocus : firstFocusItem();
    next?.focus({ preventScroll: true });
}
function onFocus(e) {
    if (!isOpenNow || stLayerUp() || isMenuOpen()) return;
    if (inFocusDomain(e.target)) lastFocus = e.target;
    else ensureFocus();
}

function onKey(e) {
    if (!isOpenNow || e.isComposing) return;
    if (nativeSelectOpen()) return;
    if (stLayerUp() || isMenuOpen()) return; // their own Esc runs first (one layer per press)
    if (e.key === 'Tab') {
        const items = focusItems();
        const i = items.indexOf(document.activeElement);
        const index = i < 0 ? (e.shiftKey ? items.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + items.length) % items.length;
        const next = items[index] || root;
        e.preventDefault();
        next?.focus();
        return;
    }
    if (e.key !== 'Escape') return;
    const a = document.activeElement;
    const q = root.querySelector('.ag2-set-search input');
    e.preventDefault();
    e.stopImmediatePropagation(); // ST's own Esc would close the drawer behind our back
    if (q.value && (a === q || root.querySelector('.ag2-set-results').contains(a))) { clearSearch(); q.focus(); return; }
    // A field being edited inside the page: the first Esc leaves the field.
    if (a instanceof HTMLElement && a !== q && a.matches('input, textarea, select, [contenteditable="true"]')
        && (root.contains(a) || PANEL_IDS.some(id => document.getElementById(id)?.contains(a)))) {
        a.blur();
        return;
    }
    if (phoneMode && root.dataset.level === 'page') { list({ focus: true }); return; }
    close({ motion: false }); // a keyboard action lands at once (§7), as ⌘. and ⌘\ do
}

// ------------------------------------------------------------------ shell pages

function renderBody(page) {
    const body = root.querySelector('.ag2-set-body');
    body.replaceChildren();
    // A native page covers the empty shell body. Its scroll reset can wait until
    // an actual shell page is rendered, avoiding a layout flush during drawer entry.
    if (page) body.scrollTop = 0;
    if (page === 'look') renderLook(body);
    else if (page === 'about') renderAbout(body);
    else if (page === 'tauri') renderTauriSettings(body);
}

const sw = (k, label, sub) => `
    <div class="ag2-set-row">
        <div class="ag2-set-lab"><span id="ag2-lab-${k}">${label}</span><small>${sub}</small></div>
        <button type="button" class="ag2-switch" role="switch" data-k="${k}" aria-labelledby="ag2-lab-${k}"></button>
    </div>`;

function styleThumb(i) {
    const ln = (s = '') => `<i class="ag2-ln${s}"></i>`;
    switch (i) {
        case 0: return `<i class="ag2-th-ava"></i>${ln()}${ln()}${ln(' ag2-s')}<i class="ag2-th-ub"></i>`;
        case 1: return `<i class="ag2-th-bb">${ln()}${ln(' ag2-s')}</i><i class="ag2-th-ub"></i>`;
        case 2: return `${ln()}${ln()}${ln()}${ln(' ag2-s')}`;
        case 3: return `<i class="ag2-th-row"><i class="ag2-th-side"></i><i class="ag2-th-col">${ln()}${ln()}${ln(' ag2-s')}</i></i>`;
        case 4: return `<i class="ag2-th-bb ag2-th-dot">${ln()}${ln(' ag2-s')}</i>`;
        case 5: return `<i class="ag2-th-row"><i class="ag2-th-side ag2-th-short"></i><i class="ag2-th-col">${ln()}${ln(' ag2-s')}</i></i>`;
        default: return `<i class="ag2-th-bb ag2-th-edge">${ln()}${ln(' ag2-s')}</i>`;
    }
}

// 外观 thumbnails paint their own scheme (fixed colours), whatever the current one is.
const SCHEME_TEXT = [['light', '浅色'], ['dark', '深色'], ['auto', '自动']];
const schemeWin = k => `<i class="ag2-sch-win ag2-sch-${k}"><i class="ag2-sch-side"></i><i class="ag2-sch-main"><i></i><i></i><i class="ag2-sch-acc"></i></i></i>`;
const schemeThumb = k => k === 'auto' ? schemeWin('light') + schemeWin('dark ag2-sch-half') : schemeWin(k);

const GLASS_SUB = '关闭后改用不透明材质，低端设备更流畅';

function renderLook(body) {
    body.innerHTML = `
        <div class="ag2-set-gtitle">配色</div>
        <div class="ag2-set-group">
            <div class="ag2-set-row">
                <div class="ag2-set-lab">外观<small>自动：跟随系统的浅色 / 深色设置</small></div>
                <div class="ag2-schemes" role="radiogroup" aria-label="外观">
                    ${SCHEME_TEXT.map(([k, n]) => `<button type="button" class="ag2-sch" role="radio" data-scheme="${k}"><span class="ag2-sch-th" aria-hidden="true">${schemeThumb(k)}</span><span>${n}</span></button>`).join('')}
                </div>
            </div>
        </div>
        <div class="ag2-set-gtitle">聊天样式</div>
        <div class="ag2-set-group">
            <div class="ag2-styles" role="radiogroup" aria-label="聊天样式">
                ${STYLES.map((n, i) => `<button type="button" class="ag2-sty" role="radio" data-style="${i}"><span class="ag2-sty-th">${styleThumb(i)}</span><span>${n}</span></button>`).join('')}
            </div>
        </div>
        <div class="ag2-set-gtitle">强调色</div>
        <div class="ag2-set-group">
            <div class="ag2-set-row">
                <div class="ag2-set-lab">强调色<small>按钮、链接、选中态</small></div>
                <div class="ag2-swatches" role="radiogroup" aria-label="强调色">
                    ${ACCENTS.map(a => `<button type="button" class="ag2-sw" role="radio" data-accent="${a.id}" style="--sw:${a.color}" aria-label="${a.name}" title="${a.name}"></button>`).join('')}
                </div>
            </div>
            <div class="ag2-set-row">
                <span class="ag2-wallthumb" aria-hidden="true"></span>
                <div class="ag2-set-lab">聊天背景<small class="ag2-bg-name"></small></div>
                <button type="button" class="ag2-set-btn" data-act="bg">更换…</button>
            </div>
        </div>
        <div class="ag2-set-gtitle">阅读</div>
        <div class="ag2-set-group">
            <div class="ag2-set-row">
                <label class="ag2-set-lab" for="ag2-read-size">正文字号<small>只影响聊天正文，不改 ST 的全局字体缩放</small></label>
                <input id="ag2-read-size" class="ag2-range" type="range" data-k="readSize" min="${READ_SIZE.min}" max="${READ_SIZE.max}" step="${READ_SIZE.step}">
                <output class="ag2-num" for="ag2-read-size"></output>
            </div>
            <div class="ag2-set-row">
                <label class="ag2-set-lab" for="ag2-read-width">行宽<small>聊天正文和输入框的最大宽度</small></label>
                <input id="ag2-read-width" class="ag2-range" type="range" data-k="readWidth" min="${READ_WIDTH.min}" max="${READ_WIDTH.max}" step="${READ_WIDTH.step}">
                <output class="ag2-num" for="ag2-read-width"></output>
            </div>
            <div class="ag2-set-row">
                <label class="ag2-set-lab" for="ag2-meta">消息信息<small class="ag2-meta-sub"></small></label>
                <span class="ag2-select-wrap"><select id="ag2-meta" class="ag2-select" data-k="meta">
                    ${Object.entries(META_TEXT).map(([v, [n]]) => `<option value="${v}">${n}</option>`).join('')}
                </select>${icon('chevron-down', 13)}</span>
            </div>
            ${sw('reduced', '减少动态效果', '跟随系统设置；开启后去掉位移与缩放，仅保留柔和淡入淡出')}
            ${sw('glass', '毛玻璃', GLASS_SUB)}
        </div>`;
    syncLook(body);
}

/** Re-reads every control from its source (ST's controls / shell settings). */
function syncLook(body = root?.querySelector('.ag2-set-body')) {
    if (!body || cur !== 'look') return;
    // Read background image styles before mutating DOM attributes to avoid a forced style flush.
    const custom = document.getElementById('bg_custom');
    const src = [custom, document.getElementById('bg1')].map(el => el ? getComputedStyle(el).backgroundImage : 'none').find(v => v && v !== 'none') || 'none';
    const a = appearance();
    const style = Number($('#chat_display').val() ?? 0);
    for (const b of body.querySelectorAll('.ag2-sty')) b.setAttribute('aria-checked', String(Number(b.dataset.style) === style));
    for (const b of body.querySelectorAll('.ag2-sw')) b.setAttribute('aria-checked', String(b.dataset.accent === a.accent));
    for (const b of body.querySelectorAll('.ag2-sch')) b.setAttribute('aria-checked', String(b.dataset.scheme === a.scheme));
    const size = body.querySelector('[data-k="readSize"]');
    const width = body.querySelector('[data-k="readWidth"]');
    size.value = a.readSize;
    width.value = a.readWidth;
    paintRange(size, `${a.readSize} px`);
    paintRange(width, `${a.readWidth} px`);
    const meta = body.querySelector('[data-k="meta"]');
    meta.value = a.meta;
    body.querySelector('.ag2-meta-sub').textContent = META_TEXT[a.meta][1];
    const rm = document.getElementById('reduced_motion');
    const osReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setSwitch(body.querySelector('[data-k="reduced"]'), !!rm?.checked || osReduced, !rm || osReduced);
    const fast = document.getElementById('fast_ui_mode');
    const osSolid = systemSolid(); // 降低透明度 / 增强对比度 in the system settings
    const glass = body.querySelector('[data-k="glass"]');
    setSwitch(glass, !fast?.checked && !osSolid, !fast || osSolid);
    glass.closest('.ag2-set-row').querySelector('small').textContent = osSolid
        ? '系统已开启“降低透明度”或“增强对比度”，已改用不透明材质' : GLASS_SUB;
    // current background (ST paints it on #bg1; a per-chat one on #bg_custom)
    const thumb = body.querySelector('.ag2-wallthumb');
    thumb.style.backgroundImage = src;
    const file = (src.match(/url\(["']?([^"')]+)["']?\)/) || [])[1] || '';
    let name = '';
    try { name = decodeURIComponent(file.split('/').pop() || ''); } catch { name = file.split('/').pop() || ''; }
    body.querySelector('.ag2-bg-name').textContent = name ? name.replace(/\.[a-z0-9]+$/i, '') : '未设置';
}

function paintRange(input, text) {
    const pct = (input.value - input.min) / (input.max - input.min) * 100;
    input.style.setProperty('--ag2-pct', pct + '%');
    const out = input.parentElement.querySelector('output');
    if (out) out.textContent = text;
}

function setSwitch(b, on, disabled) {
    if (!b) return;
    b.setAttribute('aria-checked', String(!!on));
    b.disabled = !!disabled;
}

function popSelection(el) {
    if (!el || reducedMotion() || document.hidden) return;
    el.animate([{ scale: 0.94 }, { scale: 1.03, offset: 0.55 }, { scale: 1 }], { duration: 160, easing: MOTION.ease });
}

function onLookClick(e) {
    const t = e.target;
    const sty = t.closest('.ag2-sty');
    if (sty) {
        // ST stores the value + saves on change; ../index.js applies the style class.
        $('#chat_display').val(sty.dataset.style).trigger('change');
        syncLook();
        popSelection(sty.querySelector('.ag2-sty-th'));
        return;
    }
    const swatch = t.closest('.ag2-sw');
    if (swatch) { setAppearance('accent', swatch.dataset.accent); syncLook(); popSelection(swatch); return; }
    const scheme = t.closest('.ag2-sch');
    if (scheme) { setAppearance('scheme', scheme.dataset.scheme); syncLook(); popSelection(scheme.querySelector('.ag2-sch-th')); return; }
    if (t.closest('[data-act="bg"]')) { go('bg'); return; }
    const sw = t.closest('.ag2-switch');
    if (sw && !sw.disabled) {
        const on = sw.getAttribute('aria-checked') !== 'true';
        if (sw.dataset.k === 'reduced') {
            markSettled(); // prevent live class flip from replaying Settings entrance animations
            $('#reduced_motion').prop('checked', on).trigger('input'); // ST listens on input
        } else if (sw.dataset.k === 'glass') {
            $('#fast_ui_mode').prop('checked', !on).trigger('change'); // 毛玻璃 = !fast_ui_mode
        }
        syncLook();
    }
}

function onLookInput(e) {
    const t = e.target;
    const k = t.dataset?.k;
    if (k === 'readSize' || k === 'readWidth') {
        paintRange(t, `${t.value} px`);
        if (e.type === 'input' || e.type === 'change') setAppearance(k, Number(t.value));
    } else if (k === 'meta' && e.type === 'change') {
        setAppearance('meta', t.value);
        syncLook();
    }
}

function renderAbout(body = root?.querySelector('.ag2-set-body')) {
    if (!body || cur !== 'about') return;
    const shellBuild = document.getElementById('ag2-shell')?.dataset.build || '';
    const theme = (() => { try { return ctx().powerUserSettings?.theme || ''; } catch { return ''; } })();
    const row = (k, v) => `<div class="ag2-set-row"><div class="ag2-set-lab">${k}</div><span class="ag2-set-val"></span></div>`;
    body.innerHTML = `
        <div class="ag2-set-gtitle">版本</div>
        <div class="ag2-set-group">${row('SillyTavern')}${row('Apple Glass 2 外壳')}${row('当前主题')}</div>
        <p class="ag2-set-note">图标来自 Lucide（ISC 许可）。原生界面可通过网址加 <code>?classic</code> 打开。</p>`;
    const vals = body.querySelectorAll('.ag2-set-val');
    vals[0].textContent = version || '…';
    vals[1].textContent = shellBuild;
    vals[2].textContent = theme;
    vals[2].title = theme;
    renderUpdates(body);
    if (!version) fetchVersion();
}
