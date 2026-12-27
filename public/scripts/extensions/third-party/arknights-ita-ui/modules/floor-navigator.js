/**
 * PRTS Agent-Style Floor Navigator ("爬楼锚点轨 + 目录抽屉") & Net Body Word Count Badges
 * - Sleek right-side quick floor rail (Top / Floor Index & Outline / Bottom + sampled jump ticks)
 * - Clickable turn/floor outline with search & role filter (All / Character / User)
 * - Auto-loads earlier truncated messages via showMoreMessages() when jumping to unmounted floors
 * - Displays clean net story word count on each message & cumulative net words in header
 */

import { getContext } from '../../../../extensions.js';
import { showMoreMessages } from '../../../../../script.js';
import {
    buildFloorOutline,
    computeSteppedFloorIndex,
    countNetBodyStats,
    extractCopyableNetBody,
    formatCompactCharCount,
} from './studio-helpers.js';

let navState = {
    outline: { items: [], totalNetChars: 0, aiNetChars: 0 },
    currentIndex: -1,
    drawerOpen: false,
    filter: 'all', // all | ai | user
    search: '',
};

let refreshTimer = null;
let scrollRaf = false;
let activeHighlightTimer = null;

function getChatEl() {
    return document.getElementById('chat');
}

function getCurrentVisibleFloorIndex() {
    const chatEl = getChatEl();
    if (!chatEl) return -1;
    const nodes = chatEl.querySelectorAll(':scope > .mes[mesid]');
    if (nodes.length === 0) return -1;
    const chatRect = chatEl.getBoundingClientRect();
    const anchorY = chatRect.top + Math.min(120, chatRect.height * 0.25);
    let bestIdx = Number(nodes[nodes.length - 1].getAttribute('mesid'));
    for (const node of nodes) {
        const rect = node.getBoundingClientRect();
        if (rect.bottom >= anchorY) {
            bestIdx = Number(node.getAttribute('mesid'));
            break;
        }
    }
    return Number.isFinite(bestIdx) ? bestIdx : -1;
}

/**
 * Injects/updates net story word count badges on currently rendered .mes DOM nodes (O(visible DOM), zero overhead).
 */
export function updateRenderedMessageWordCounts() {
    const chatEl = getChatEl();
    const ctx = getContext();
    const chatArr = Array.isArray(ctx?.chat) ? ctx.chat : [];
    if (!chatEl || chatArr.length === 0) return;

    const nodes = chatEl.querySelectorAll(':scope > .mes[mesid]');
    for (const node of nodes) {
        const idx = Number(node.getAttribute('mesid'));
        if (!Number.isInteger(idx) || idx < 0 || idx >= chatArr.length) continue;
        const mes = chatArr[idx];
        if (!mes || mes.is_system) continue;

        const raw = typeof mes.mes === 'string' ? mes.mes : '';
        const sig = `${raw.length}:${raw.slice(0, 16)}:${raw.slice(-16)}`;
        const nameBlock = node.querySelector('.name_text')?.parentElement || node.querySelector('.ch_name');
        if (!nameBlock) continue;

        let badge = node.querySelector('.ak-net-word-badge');
        if (badge && badge.dataset.sig === sig) continue;

        const { netChars } = countNetBodyStats(raw);
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'ak-net-word-badge';
            nameBlock.appendChild(badge);
        }
        badge.dataset.sig = sig;
        badge.textContent = `#${idx + 1} · 净 ${netChars.toLocaleString('zh-CN')} 字`;
        badge.title = `第 ${idx + 1} 楼 · 正文净字数 ${netChars} 字（已自动剔除思考过程、状态栏与代码块）`;
    }
}

/**
 * Copies plain text to clipboard with execCommand fallback for non-HTTPS LAN / Android WebView.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyTextSafe(text) {
    if (!text) return false;
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch { /* fallback below */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return Boolean(ok);
    } catch {
        return false;
    }
}

/**
 * Copies clean net body prose (without thinking / status bars / code blocks) of a given floor index.
 * @param {number} mesId
 */
export async function copyFloorNetBody(mesId) {
    const idx = Number(mesId);
    const ctx = getContext();
    const chatArr = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const mes = Number.isInteger(idx) && idx >= 0 && idx < chatArr.length ? chatArr[idx] : null;
    if (!mes) {
        window.toastr?.warning?.('未找到对应楼层消息');
        return false;
    }
    const clean = extractCopyableNetBody(typeof mes.mes === 'string' ? mes.mes : '');
    if (!clean) {
        window.toastr?.warning?.(`第 #${idx + 1} 楼剔除思考与状态栏后无正文内容可复制`);
        return false;
    }
    const ok = await copyTextSafe(clean);
    if (ok) {
        window.toastr?.success?.(`已复制第 #${idx + 1} 楼净正文（${clean.replace(/\s+/g, '').length} 字）`);
    } else {
        window.toastr?.error?.('复制失败，请检查浏览器剪贴板权限');
    }
    return ok;
}

/**
 * Steps one floor up (-1) or down (+1) relative to the currently visible floor.
 * @param {number} delta
 */
export async function stepFloor(delta) {
    const total = navState.outline.items.length;
    if (total === 0) return false;
    const liveIdx = navState.currentIndex >= 0 ? navState.currentIndex : getCurrentVisibleFloorIndex();
    const target = computeSteppedFloorIndex(liveIdx, total, delta);
    if (target < 0) return false;
    return jumpToFloor(target);
}

/**
 * Scrolls directly to target floor index `mesId`. If truncated off DOM, loads earlier messages first.
 */
export async function jumpToFloor(mesId) {
    const targetIdx = Number(mesId);
    const chatEl = getChatEl();
    if (!chatEl || !Number.isInteger(targetIdx) || targetIdx < 0) return false;

    let targetNode = chatEl.querySelector(`:scope > .mes[mesid="${targetIdx}"]`);
    if (!targetNode) {
        const firstMounted = chatEl.querySelector(':scope > .mes[mesid]');
        const firstId = firstMounted ? Number(firstMounted.getAttribute('mesid')) : Number.MAX_SAFE_INTEGER;
        if (targetIdx < firstId) {
            const needCount = (firstId - targetIdx) + 5;
            try {
                await showMoreMessages(needCount);
            } catch (err) {
                console.warn('[PRTS FloorNav] showMoreMessages failed:', err);
            }
            targetNode = chatEl.querySelector(`:scope > .mes[mesid="${targetIdx}"]`);
        }
    }

    if (!targetNode) return false;

    targetNode.scrollIntoView({ behavior: 'auto', block: 'start' });
    // Clear previous highlight and briefly pulse target floor
    chatEl.querySelectorAll('.ak-floor-jump-highlight').forEach((n) => n.classList.remove('ak-floor-jump-highlight'));
    targetNode.classList.add('ak-floor-jump-highlight');
    if (activeHighlightTimer) clearTimeout(activeHighlightTimer);
    activeHighlightTimer = setTimeout(() => {
        targetNode.classList.remove('ak-floor-jump-highlight');
    }, 1400);

    navState.currentIndex = targetIdx;
    syncRailHighlight();
    return true;
}

function syncRailHighlight() {
    const dock = document.getElementById('ak-floor-dock');
    if (!dock) return;
    const total = navState.outline.items.length;
    const curFloor = navState.currentIndex >= 0 ? navState.currentIndex + 1 : total;

    const pill = dock.querySelector('#ak-floor-cur-pill');
    if (pill) {
        pill.textContent = total > 0 ? `${curFloor}/${total}` : '0';
        pill.title = `当前第 ${curFloor} / ${total} 楼 · 对话正文净字数 ${navState.outline.totalNetChars.toLocaleString('zh-CN')} 字（点击展开楼层目录）`;
    }

    const prevBtn = dock.querySelector('#ak-floor-prev-btn');
    const nextBtn = dock.querySelector('#ak-floor-next-btn');
    if (prevBtn) prevBtn.disabled = total <= 1 || curFloor <= 1;
    if (nextBtn) nextBtn.disabled = total <= 1 || curFloor >= total;

    dock.querySelectorAll('.ak-floor-tick').forEach((tick) => {
        const idx = Number(tick.dataset.floorIdx);
        tick.classList.toggle('is-active', idx === navState.currentIndex);
    });

    const drawer = document.getElementById('ak-floor-drawer');
    if (drawer?.classList.contains('is-open')) {
        drawer.querySelectorAll('.ak-floor-row').forEach((row) => {
            const idx = Number(row.dataset.floorIdx);
            row.classList.toggle('is-active', idx === navState.currentIndex);
        });
    }
}

function renderTicks() {
    const ticksHost = document.getElementById('ak-floor-ticks');
    if (!ticksHost) return;
    const items = navState.outline.items;
    ticksHost.innerHTML = '';
    if (items.length <= 1) return;

    // Sample up to 20 ticks evenly across the conversation (keeps DOM tiny even on 5,000-floor chats)
    const maxTicks = 20;
    const step = items.length <= maxTicks ? 1 : (items.length - 1) / (maxTicks - 1);
    const chosen = [];
    const seen = new Set();
    for (let i = 0; i < Math.min(items.length, maxTicks); i++) {
        const idx = Math.round(i * step);
        if (!seen.has(idx) && items[idx]) {
            seen.add(idx);
            chosen.push(items[idx]);
        }
    }

    const frag = document.createDocumentFragment();
    for (const item of chosen) {
        const tick = document.createElement('button');
        tick.type = 'button';
        tick.className = `ak-floor-tick ${item.isUser ? 'is-user' : 'is-ai'} ${item.index === navState.currentIndex ? 'is-active' : ''}`;
        tick.dataset.floorIdx = String(item.index);
        tick.title = `#${item.floor} ${item.name} (${item.netChars}字): ${item.preview}`;
        frag.appendChild(tick);
    }
    ticksHost.appendChild(frag);
}

function renderFloorDrawerList() {
    const drawer = document.getElementById('ak-floor-drawer');
    if (!drawer || !drawer.classList.contains('is-open')) return;

    const listHost = drawer.querySelector('#ak-floor-list');
    const summaryEl = drawer.querySelector('#ak-floor-summary');
    if (!listHost) return;

    const { items, totalNetChars, aiNetChars } = navState.outline;
    if (summaryEl) {
        summaryEl.textContent = `共 ${items.length} 楼 · 净字数 ${formatCompactCharCount(totalNetChars)}（角色正文 ${formatCompactCharCount(aiNetChars)}）`;
    }

    drawer.querySelectorAll('[data-floor-filter]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.floorFilter === navState.filter);
    });

    const q = navState.search.trim().toLowerCase();
    const filtered = items.filter((it) => {
        if (navState.filter === 'ai' && (it.isUser || it.isSystem)) return false;
        if (navState.filter === 'user' && !it.isUser) return false;
        if (!q) return true;
        return String(it.floor) === q
            || `#${it.floor}` === q
            || it.name.toLowerCase().includes(q)
            || it.preview.toLowerCase().includes(q);
    });

    listHost.innerHTML = '';
    if (filtered.length === 0) {
        listHost.innerHTML = '<div class="ak-hp-empty">没有匹配的对话楼层</div>';
        return;
    }

    const frag = document.createDocumentFragment();
    // Cap rendered outline rows to latest 400 when unfiltered to keep mobile drawer instantaneous
    const slice = (!q && filtered.length > 400) ? filtered.slice(-400) : filtered;
    for (const it of slice) {
        const row = document.createElement('div');
        row.className = `ak-floor-row ${it.isUser ? 'is-user' : 'is-ai'} ${it.index === navState.currentIndex ? 'is-active' : ''}`;
        row.dataset.floorIdx = String(it.index);
        row.setAttribute('role', 'button');
        row.tabIndex = 0;
        row.innerHTML = `
            <div class="ak-floor-row-top">
                <span class="ak-floor-num">#${it.floor}</span>
                <span class="ak-floor-speaker"></span>
                <span class="ak-floor-chars">${it.netChars.toLocaleString('zh-CN')}字</span>
                <button type="button" class="ak-floor-copy-btn" data-copy-floor="${it.index}" title="复制第 #${it.floor} 楼净正文（自动剔除思考过程与状态栏）" aria-label="复制第 ${it.floor} 楼净正文">
                    <i class="fa-regular fa-copy"></i>
                </button>
            </div>
            <div class="ak-floor-preview"></div>
        `;
        row.querySelector('.ak-floor-speaker').textContent = it.isUser ? `我 · ${it.name}` : it.name;
        row.querySelector('.ak-floor-preview').textContent = it.preview;
        frag.appendChild(row);
    }
    listHost.appendChild(frag);
}

function ensureFloorDrawer() {
    let drawer = document.getElementById('ak-floor-drawer');
    if (drawer) return drawer;

    drawer = document.createElement('div');
    drawer.id = 'ak-floor-drawer';
    drawer.className = 'ak-floor-drawer';
    drawer.innerHTML = `
        <div class="ak-hp-head">
            <div>
                <div class="ak-hp-title">对话楼层爬楼目录</div>
                <div class="ak-hp-sub" id="ak-floor-summary">FLOOR OUTLINE // NET WORDS</div>
            </div>
            <button type="button" class="ak-we-tool-btn" id="ak-floor-drawer-close" title="收起目录">
                <i class="fa-solid fa-xmark"></i>
            </button>
        </div>
        <div class="ak-floor-drawer-tools">
            <input id="ak-floor-search" class="text_pole ak-qc-input" type="search" placeholder="搜楼层号(#12)或正文片段…" style="width:100%;">
            <div class="ak-pop-seg" style="margin-top:6px;">
                <button type="button" data-floor-filter="all" class="is-active">全部</button>
                <button type="button" data-floor-filter="ai">角色回复</button>
                <button type="button" data-floor-filter="user">我的发言</button>
            </div>
            <div class="ak-floor-quick-jump">
                <input id="ak-floor-jump-num" class="text_pole ak-qc-input" type="number" min="1" placeholder="直达楼层号" style="width:82px;">
                <button type="button" class="ak-we-tool-btn" id="ak-floor-jump-go">直达</button>
                <button type="button" class="ak-we-tool-btn" id="ak-floor-jump-first">1楼</button>
                <button type="button" class="ak-we-tool-btn" id="ak-floor-jump-last">最新楼</button>
                <button type="button" class="ak-we-tool-btn" id="ak-floor-copy-current" title="一键复制当前所在楼层的净正文（自动去除思考与状态栏）">
                    <i class="fa-regular fa-copy"></i> <span>复制本楼</span>
                </button>
            </div>
        </div>
        <div class="ak-floor-list" id="ak-floor-list"></div>
    `;
    document.body.appendChild(drawer);

    drawer.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    drawer.addEventListener('mousedown', (e) => e.stopPropagation());

    drawer.querySelector('#ak-floor-drawer-close')?.addEventListener('click', () => {
        drawer.classList.remove('is-open');
        navState.drawerOpen = false;
    });
    drawer.querySelector('#ak-floor-search')?.addEventListener('input', (e) => {
        navState.search = e.target.value || '';
        renderFloorDrawerList();
    });
    drawer.querySelectorAll('[data-floor-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
            navState.filter = btn.dataset.floorFilter || 'all';
            renderFloorDrawerList();
        });
    });

    const doNumJump = () => {
        const num = Number(drawer.querySelector('#ak-floor-jump-num')?.value);
        if (!Number.isInteger(num) || num < 1 || num > navState.outline.items.length) {
            window.toastr?.warning?.(`请输入 1 到 ${navState.outline.items.length} 之间的楼层号`);
            return;
        }
        void jumpToFloor(num - 1);
    };
    drawer.querySelector('#ak-floor-jump-go')?.addEventListener('click', doNumJump);
    drawer.querySelector('#ak-floor-jump-num')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') doNumJump();
    });
    drawer.querySelector('#ak-floor-jump-first')?.addEventListener('click', () => {
        if (navState.outline.items.length > 0) void jumpToFloor(0);
    });
    drawer.querySelector('#ak-floor-jump-last')?.addEventListener('click', () => {
        const last = navState.outline.items.length - 1;
        if (last >= 0) void jumpToFloor(last);
    });
    drawer.querySelector('#ak-floor-copy-current')?.addEventListener('click', () => {
        const idx = navState.currentIndex >= 0
            ? navState.currentIndex
            : Math.max(0, navState.outline.items.length - 1);
        void copyFloorNetBody(idx);
    });

    const listEl = drawer.querySelector('#ak-floor-list');
    listEl?.addEventListener('click', (e) => {
        const copyBtn = e.target instanceof Element ? e.target.closest('.ak-floor-copy-btn[data-copy-floor]') : null;
        if (copyBtn) {
            e.stopPropagation();
            void copyFloorNetBody(Number(copyBtn.dataset.copyFloor));
            return;
        }
        const row = e.target instanceof Element ? e.target.closest('.ak-floor-row[data-floor-idx]') : null;
        if (!row) return;
        const idx = Number(row.dataset.floorIdx);
        void jumpToFloor(idx);
    });
    listEl?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const target = e.target instanceof Element ? e.target : null;
        if (!target || target.closest('.ak-floor-copy-btn')) return;
        const row = target.closest('.ak-floor-row[data-floor-idx]');
        if (!row) return;
        e.preventDefault();
        void jumpToFloor(Number(row.dataset.floorIdx));
    });

    return drawer;
}

export function closeFloorDrawer() {
    const drawer = document.getElementById('ak-floor-drawer');
    if (drawer) drawer.classList.remove('is-open');
    navState.drawerOpen = false;
}

export function toggleFloorDrawer() {
    const drawer = ensureFloorDrawer();
    const next = !drawer.classList.contains('is-open');
    drawer.classList.toggle('is-open', next);
    navState.drawerOpen = next;
    if (next) {
        renderFloorDrawerList();
        const activeRow = drawer.querySelector('.ak-floor-row.is-active');
        activeRow?.scrollIntoView({ behavior: 'auto', block: 'center' });
    }
}

export function getTotalNetWordSummary() {
    return {
        totalNetChars: navState.outline.totalNetChars,
        aiNetChars: navState.outline.aiNetChars,
        floorCount: navState.outline.items.length,
    };
}

export function refreshFloorNavigator() {
    const dock = document.getElementById('ak-floor-dock');
    const ctx = getContext();
    const chatArr = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const hasChat = chatArr.length > 0;

    navState.outline = buildFloorOutline(chatArr);
    navState.currentIndex = hasChat ? getCurrentVisibleFloorIndex() : -1;

    if (dock) {
        dock.classList.toggle('is-visible', hasChat);
    }
    updateRenderedMessageWordCounts();
    renderTicks();
    syncRailHighlight();
    if (navState.drawerOpen) renderFloorDrawerList();

    // Sync cumulative net word count into top reader bar meta
    const metaEl = document.getElementById('ak-bar-meta');
    if (metaEl) {
        if (hasChat) {
            const count = chatArr.length;
            metaEl.dataset.netChars = String(navState.outline.totalNetChars);
            const wordStr = formatCompactCharCount(navState.outline.totalNetChars);
            metaEl.textContent = `${count} 层 · 净 ${wordStr}`;
        } else {
            metaEl.dataset.netChars = '0';
        }
    }
}

export function scheduleFloorNavRefresh(delayMs = 180) {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        refreshTimer = null;
        refreshFloorNavigator();
    }, delayMs);
}

/**
 * Mounts the sleek Agent-style floating floor rail on the right edge of the reading canvas.
 */
export function initFloorNavigator() {
    if (document.getElementById('ak-floor-dock')) return;

    const dock = document.createElement('aside');
    dock.id = 'ak-floor-dock';
    dock.setAttribute('aria-label', '对话楼层快速爬楼');
    dock.innerHTML = `
        <button type="button" class="ak-floor-dock-btn" id="ak-floor-top-btn" title="回到顶部 / 第 1 楼">
            <i class="fa-solid fa-angles-up"></i>
        </button>
        <button type="button" class="ak-floor-dock-btn" id="ak-floor-prev-btn" title="上一楼 (Alt + [)" aria-label="上一楼">
            <i class="fa-solid fa-chevron-up"></i>
        </button>
        <button type="button" class="ak-floor-cur-pill" id="ak-floor-cur-pill" title="展开对话楼层目录与正文净字数统计">0</button>
        <div class="ak-floor-ticks" id="ak-floor-ticks"></div>
        <button type="button" class="ak-floor-dock-btn" id="ak-floor-next-btn" title="下一楼 (Alt + ])" aria-label="下一楼">
            <i class="fa-solid fa-chevron-down"></i>
        </button>
        <button type="button" class="ak-floor-dock-btn" id="ak-floor-bottom-btn" title="直达最新底部楼层">
            <i class="fa-solid fa-angles-down"></i>
        </button>
    `;
    document.body.appendChild(dock);

    dock.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    dock.addEventListener('mousedown', (e) => e.stopPropagation());

    dock.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('button') : null;
        if (!btn) return;
        if (btn.id === 'ak-floor-top-btn') {
            if (navState.outline.items.length > 0) void jumpToFloor(0);
            return;
        }
        if (btn.id === 'ak-floor-prev-btn') {
            void stepFloor(-1);
            return;
        }
        if (btn.id === 'ak-floor-next-btn') {
            void stepFloor(1);
            return;
        }
        if (btn.id === 'ak-floor-bottom-btn') {
            const last = navState.outline.items.length - 1;
            if (last >= 0) void jumpToFloor(last);
            else {
                const chat = getChatEl();
                if (chat) chat.scrollTop = chat.scrollHeight;
            }
            return;
        }
        if (btn.id === 'ak-floor-cur-pill') {
            toggleFloorDrawer();
            return;
        }
        if (btn.classList.contains('ak-floor-tick')) {
            const idx = Number(btn.dataset.floorIdx);
            void jumpToFloor(idx);
        }
    });

    // Keyboard shortcuts: Alt+[ (previous floor) / Alt+] (next floor)
    document.addEventListener('keydown', (e) => {
        if (!e.altKey || e.ctrlKey || e.metaKey) return;
        const isPrev = e.key === '[' || e.code === 'BracketLeft';
        const isNext = e.key === ']' || e.code === 'BracketRight';
        if (!isPrev && !isNext) return;
        if (!document.body.classList.contains('ak-theme-on') || navState.outline.items.length === 0) return;
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
        e.preventDefault();
        void stepFloor(isPrev ? -1 : 1);
    });

    // Track scroll smoothly via rAF
    const chatEl = getChatEl();
    if (chatEl) {
        chatEl.addEventListener('scroll', () => {
            if (scrollRaf) return;
            scrollRaf = true;
            requestAnimationFrame(() => {
                scrollRaf = false;
                if (navState.outline.items.length === 0) return;
                const nextIdx = getCurrentVisibleFloorIndex();
                if (nextIdx !== navState.currentIndex) {
                    navState.currentIndex = nextIdx;
                    syncRailHighlight();
                }
            });
        }, { passive: true });
    }

    // Close drawer on outside click
    document.addEventListener('click', (e) => {
        const el = e.target instanceof Element ? e.target : null;
        if (!el || !el.isConnected) return;
        const drawer = document.getElementById('ak-floor-drawer');
        if (drawer?.classList.contains('is-open') && !el.closest('#ak-floor-drawer, #ak-floor-dock')) {
            closeFloorDrawer();
        }
    });

    // Listen to chat mutations cleanly
    const ctx = getContext();
    const ev = ctx?.eventSource;
    const types = ctx?.eventTypes;
    if (ev && types) {
        for (const key of [
            'CHAT_CHANGED',
            'MESSAGE_SENT',
            'MESSAGE_RECEIVED',
            'MESSAGE_EDITED',
            'MESSAGE_SWIPED',
            'MESSAGE_DELETED',
            'CHARACTER_MESSAGE_RENDERED',
            'USER_MESSAGE_RENDERED',
            'MORE_MESSAGES_LOADED',
            'GENERATION_ENDED',
        ]) {
            if (types[key]) {
                ev.on(types[key], () => scheduleFloorNavRefresh(160));
            }
        }
    }

    scheduleFloorNavRefresh(500);
}
