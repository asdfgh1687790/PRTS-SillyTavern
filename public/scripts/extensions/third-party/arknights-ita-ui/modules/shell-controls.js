import { getContext } from '../../../../extensions.js';
import { power_user } from '../../../../power-user.js';
import { akRefreshLogStatus } from './error-logger.js';
import { formatCompactCharCount } from './studio-helpers.js';

let syncRailScheduled = false;
let scrollTicking = false;
let akUserNearBottom = true;
let akBottomStickTimer = null;

export function setUserNearBottom(val) {
    akUserNearBottom = Boolean(val);
}

export function trackChatBottomIntent() {
    const chat = document.getElementById('chat');
    if (!chat) return;
    const distFromBottom = chat.scrollHeight - (chat.scrollTop + chat.clientHeight);
    akUserNearBottom = distFromBottom <= 260;
}

export function stabilizeChatBottomAfterRender() {
    if (!power_user?.auto_scroll_chat_to_bottom) return;
    if (!akUserNearBottom) return;
    const chat = document.getElementById('chat');
    if (!chat) return;
    const pinNow = () => {
        if (!akUserNearBottom) return;
        chat.scrollTop = chat.scrollHeight;
    };
    requestAnimationFrame(() => {
        pinNow();
        requestAnimationFrame(pinNow);
    });
    if (akBottomStickTimer) clearTimeout(akBottomStickTimer);
    akBottomStickTimer = setTimeout(pinNow, 180);
}

export function optimizeImageDecoding(root = document) {
    try {
        const selector = root === document
            ? '#chat img:not([data-ak-img-opt]), #rm_print_characters_block img:not([data-ak-img-opt]), #avatar_templates img:not([data-ak-img-opt]), .template_element img:not([data-ak-img-opt]), #character_select_template img:not([data-ak-img-opt]), .drawer-content img:not([data-ak-img-opt])'
            : 'img:not([data-ak-img-opt])';
        root.querySelectorAll(selector).forEach((img) => {
            img.setAttribute('data-ak-img-opt', '1');
            if (!img.getAttribute('decoding')) img.decoding = 'async';
            if (!img.getAttribute('loading')) img.loading = 'lazy';
        });
    } catch {
        // ignore
    }
}

export function unpinDrawerIfLocked(contentEl) {
    if (!contentEl) return;
    const pinInput = contentEl.querySelector('input[type="checkbox"][id$="_panel_pin"]');
    if (pinInput && pinInput.checked) {
        pinInput.click();
        if (pinInput.checked) {
            pinInput.checked = false;
            pinInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }
    contentEl.classList.remove('pinnedOpen');
    contentEl.closest('.drawer')?.querySelector('.drawer-icon')?.classList.remove('drawerPinnedOpen');
}

export function forceCloseDrawerElement(contentEl) {
    if (!contentEl || !contentEl.classList.contains('openDrawer')) return;
    unpinDrawerIfLocked(contentEl);
    const drawerRoot = contentEl.closest('.drawer');
    const icon = drawerRoot?.querySelector(':scope > .drawer-toggle .drawer-icon');
    if (icon) {
        icon.click();
    }
    if (contentEl.classList.contains('openDrawer')) {
        contentEl.classList.remove('openDrawer');
        contentEl.classList.add('closedDrawer');
        icon?.classList.remove('openIcon');
        icon?.classList.add('closedIcon');
    }
}

export function syncRailActiveStates() {
    let anyOpen = false;
    document.querySelectorAll('#top-settings-holder .drawer-content.openDrawer').forEach(() => { anyOpen = true; });
    document.body.classList.toggle('ak-drawer-open', anyOpen);

    const activeStudio = document.body.dataset.akActiveStudio || '';

    document.querySelectorAll('#ak-left-rail .ak-rail-btn[data-drawer]').forEach((btn) => {
        const content = document.getElementById(btn.dataset.drawer)?.querySelector('.drawer-content');
        btn.classList.toggle('is-active', Boolean(content && content.classList.contains('openDrawer')));
    });

    document.getElementById('ak-rail-worldbook')?.classList.toggle('is-active', activeStudio === 'worldbook');
    document.getElementById('ak-rail-preset')?.classList.toggle('is-active', activeStudio === 'preset');

    document.getElementById('ak-rail-helper')?.classList.toggle(
        'is-active',
        Boolean(document.getElementById('ak-helper-popover')?.classList.contains('is-open')),
    );
    document.getElementById('ak-rail-we')?.classList.toggle(
        'is-active',
        Boolean(document.getElementById('ak-we-popover')?.classList.contains('is-open')),
    );
    document.getElementById('ak-rail-proxy')?.classList.toggle(
        'is-active',
        Boolean(document.getElementById('ak-proxy-popover')?.classList.contains('is-open')),
    );
}

export function scheduleSyncRailActiveStates() {
    if (syncRailScheduled) return;
    syncRailScheduled = true;
    queueMicrotask(() => {
        syncRailScheduled = false;
        syncRailActiveStates();
    });
}

export function closeAllDrawers() {
    document.querySelectorAll('#top-settings-holder .drawer-content.openDrawer').forEach((el) => {
        forceCloseDrawerElement(el);
    });
    scheduleSyncRailActiveStates();
}

export function toggleNativeDrawer(drawerId) {
    const drawerRoot = document.getElementById(drawerId);
    const contentEl = drawerRoot?.querySelector('.drawer-content');
    const icon = drawerRoot?.querySelector(':scope > .drawer-toggle .drawer-icon');
    if (!icon) return;

    if (contentEl && contentEl.classList.contains('openDrawer')) {
        forceCloseDrawerElement(contentEl);
    } else {
        document.querySelectorAll('#top-settings-holder .drawer-content.openDrawer').forEach((other) => {
            if (other !== contentEl) forceCloseDrawerElement(other);
        });
        icon.click();
    }
    scheduleSyncRailActiveStates();
}

export function openExtensionPanel() {
    const extBlock = document.getElementById('rm_extensions_block');
    if (extBlock && extBlock.classList.contains('closedDrawer')) {
        toggleNativeDrawer('extensions-settings-button');
    }
    setTimeout(() => {
        const drawer = document.querySelector('#ak-ita-settings .inline-drawer');
        if (!drawer) return;
        const content = drawer.querySelector('.inline-drawer-content');
        const toggle = drawer.querySelector('.inline-drawer-toggle');
        if (content && toggle && getComputedStyle(content).display === 'none') toggle.click();
        drawer.scrollIntoView({ behavior: 'auto', block: 'start' });
        void akRefreshLogStatus();
    }, 100);
}

export function closePopovers() {
    document.getElementById('ak-reader-popover')?.classList.remove('is-open');
    document.getElementById('ak-more-popover')?.classList.remove('is-open');
    document.getElementById('ak-helper-popover')?.classList.remove('is-open');
    document.getElementById('ak-proxy-popover')?.classList.remove('is-open');
    document.getElementById('ak-quick-switcher-popover')?.classList.remove('is-open');
    document.getElementById('ak-quick-console-popover')?.classList.remove('is-open');
    document.getElementById('ak-floor-drawer')?.classList.remove('is-open');
    const wePop = document.getElementById('ak-we-popover');
    if (wePop?.classList.contains('is-open')) {
        wePop.classList.remove('is-open');
        const grid = wePop.querySelector('#ak-we-grid');
        if (grid) grid.innerHTML = '';
    }
    scheduleSyncRailActiveStates();
}

export function updateReaderProgress() {
    if (scrollTicking) return;
    scrollTicking = true;
    requestAnimationFrame(() => {
        scrollTicking = false;
        const chat = document.getElementById('chat');
        const bar = document.getElementById('ak-read-progress');
        if (!chat) return;
        const scrollHeight = chat.scrollHeight;
        const clientHeight = chat.clientHeight;
        const scrollTop = chat.scrollTop;
        akUserNearBottom = (scrollHeight - (scrollTop + clientHeight)) <= 260;
        if (!bar) return;
        const maxScroll = scrollHeight - clientHeight;
        const pct = maxScroll > 20 ? Math.min(100, Math.max(0, (scrollTop / maxScroll) * 100)) : 0;
        bar.style.width = `${pct.toFixed(1)}%`;
    });
}

export function updateApiStatusPill() {
    const pill = document.getElementById('ak-bar-api-pill');
    if (!pill) return;
    const ctx = getContext();
    const status = String(ctx?.onlineStatus || '').trim();
    const isInvalidOrOffline = !status
        || status === 'no_connection'
        || /invalid|无效|失败|failed|error|未连接|缺少|missing/i.test(status);
    const connected = !isInvalidOrOffline;
    pill.classList.toggle('is-online', connected);
    const textEl = pill.querySelector('.ak-api-pill-text');
    if (textEl) {
        const display = connected ? status.slice(0, 26) : '未连接 · 点此直连';
        if (textEl.textContent !== display) textEl.textContent = display;
    }
    pill.title = connected
        ? `当前已连接：${status}（点击管理连接）`
        : `${status && status !== 'no_connection' ? status + ' · ' : ''}点击快速连接或配置内置反代`;
}

export function updateReaderHeader() {
    const titleEl = document.getElementById('ak-bar-title');
    const metaEl = document.getElementById('ak-bar-meta');
    if (!titleEl || !metaEl) return;

    const ctx = getContext();
    const isRealChar = Boolean(ctx?.characterId !== undefined && ctx?.characterId !== null && ctx?.name2 && ctx?.name2 !== 'SillyTavern System');
    const charName = isRealChar ? ctx.name2 : (ctx?.groupId ? '群聊剧场' : 'PRTS-SillyTavern');
    const msgCount = Array.isArray(ctx?.chat) ? ctx.chat.length : 0;
    titleEl.textContent = charName;
    const netChars = Number(metaEl.dataset.netChars || 0);
    if (isRealChar && msgCount > 0) {
        metaEl.textContent = netChars > 0
            ? `${msgCount} 层 · 净 ${formatCompactCharCount(netChars)}`
            : `CH.${String(msgCount).padStart(2, '0')} · ${msgCount} 层`;
    } else {
        metaEl.textContent = 'STANDBY';
    }
    document.title = isRealChar ? `${charName} - PRTS-SillyTavern` : 'PRTS-SillyTavern';
    updateApiStatusPill();
    updateReaderProgress();
}
