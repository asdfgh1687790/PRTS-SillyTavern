/**
 * PRTS Customizable Shortcut Bar (above the chat input box)
 * - Lets users pull any action out of the native Options menu (三条杠 #options)
 *   and Extensions/Wand menu (魔棒 #extensionsMenu, including 3rd-party plugins)
 *   plus PRTS studios onto a 1-click horizontal bar right above the widened input box.
 * - Supports add/remove, custom short labels, reordering, and clean hide/show toggle.
 */

import { closeAllDrawers, closePopovers } from './shell-controls.js';
import { getSettings, saveSettings } from './settings.js';
import { closeActiveStudio, presentStudio } from './studio-host.js';
import {
    DEFAULT_CUSTOM_SHORTCUTS,
    makeShortcutKey,
    moveShortcutItem,
    normalizeCustomShortcuts,
} from './studio-helpers.js';

const PRTS_BUILTIN_SHORTCUTS = Object.freeze([
    { source: 'prts', targetId: 'prts_worldbook', label: '世界书', icon: 'fa-solid fa-book-open', desc: '打开阅读版角色/单独世界书工坊' },
    { source: 'prts', targetId: 'prts_preset_modular', label: '模块化预设', icon: 'fa-solid fa-cubes', desc: '打开模块化预设工作台' },
    { source: 'prts', targetId: 'prts_char_groups', label: '角色分组', icon: 'fa-solid fa-folder-tree', desc: '打开角色卡分组管理台' },
    { source: 'prts', targetId: 'prts_chat_mgr', label: '对话管理', icon: 'fa-solid fa-comments', desc: '打开角色卡与对话测试管理台' },
    { source: 'prts', targetId: 'prts_floor_nav', label: '楼层目录', icon: 'fa-solid fa-list-ol', desc: '展开或收起对话楼层爬楼目录' },
    { source: 'prts', targetId: 'prts_data_sync', label: '数据备份', icon: 'fa-solid fa-box-archive', desc: '一键导入导出酒馆数据 (.zip)' },
]);

const OPTIONS_SHORT_LABELS = {
    option_toggle_AN: '作者注释',
    option_toggle_CFG: 'CFG',
    option_toggle_logprobs: '词元概率',
    option_back_to_main: '回主对话',
    option_new_bookmark: '存检查点',
    option_convert_to_group: '转群聊',
    option_start_new_chat: '新对话',
    option_close_chat: '关对话',
    option_select_chat: '历史存档',
    option_delete_mes: '删消息',
    option_regenerate: '重生成',
    option_impersonate: '替我发言',
    option_continue: '继续',
};

function cleanLabel(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
}

function extractIconClass(el) {
    if (!el) return '';
    const icon = el.querySelector('i');
    if (!icon) return '';
    const cls = String(icon.className || '')
        .split(/\s+/)
        .filter((c) => c && c !== 'fa-lg' && c !== 'fa-fw' && !c.startsWith('interactable'))
        .join(' ');
    return cls;
}

/**
 * Discovers all available native items from:
 * - Options menu (三条杠 `#options .options-content`)
 * - Wand / Extensions menu (魔棒 `#extensionsMenu`)
 * - PRTS built-in quick actions
 */
export function discoverMenuActions() {
    const results = [];
    const seenKeys = new Set();

    // 1. Options menu (三条杠)
    const optionMap = new Map();
    document.querySelectorAll('#options .options-content a').forEach((el) => {
        const id = el.id || '';
        if (id === 'option_settings') return;
        const hiddenByClass = el.classList.contains('displayNone') || el.style.display === 'none';
        const rawText = cleanLabel(el.querySelector('span')?.textContent || el.textContent);
        if (!rawText && !id) return;
        // Prefer non-displayNone when duplicate ids exist (e.g. option_close_chat appears twice in index.html)
        const mapKey = id || `txt:${rawText.toLowerCase()}`;
        const prev = optionMap.get(mapKey);
        if (!prev || (prev.hiddenByClass && !hiddenByClass)) {
            optionMap.set(mapKey, {
                source: 'options',
                targetId: id,
                matchText: rawText,
                fullLabel: rawText || id,
                label: OPTIONS_SHORT_LABELS[id] || rawText.slice(0, 12),
                icon: extractIconClass(el) || 'fa-solid fa-bars',
                hiddenByClass,
                el,
            });
        }
    });
    for (const item of optionMap.values()) {
        const key = makeShortcutKey(item);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        results.push(item);
    }

    // 2. Wand / Extensions menu (魔棒)
    const wandHost = document.getElementById('extensionsMenu');
    if (wandHost) {
        const candidates = new Set();
        wandHost.querySelectorAll('.list-group-item').forEach((el) => candidates.add(el));
        Array.from(wandHost.children).forEach((child) => {
            if (!(child instanceof HTMLElement)) return;
            if (child.tagName === 'HR') return;
            if (child.querySelector('.list-group-item')) return;
            if (child.classList.contains('extensions_block') && child.children.length > 1) return;
            candidates.add(child);
        });

        for (const el of candidates) {
            if (!(el instanceof HTMLElement)) continue;
            if (el.classList.contains('displayNone') || el.style.display === 'none') continue;
            const rawText = cleanLabel(el.textContent);
            const id = el.id || el.parentElement?.id || '';
            if (!rawText) continue;
            const item = {
                source: 'wand',
                targetId: el.id || '',
                matchText: rawText,
                fullLabel: rawText,
                label: rawText.slice(0, 12),
                icon: extractIconClass(el) || 'fa-solid fa-wand-magic-sparkles',
                fallbackParentId: id,
                el,
            };
            const key = makeShortcutKey(item);
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);
            results.push(item);
        }
    }

    // 3. PRTS built-in shortcuts
    for (const b of PRTS_BUILTIN_SHORTCUTS) {
        const key = makeShortcutKey(b);
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        results.push({ ...b, fullLabel: `${b.label}（${b.desc}）`, matchText: b.label });
    }

    return results;
}

function resolveNativeElementForShortcut(item) {
    if (item.source === 'options') {
        if (item.targetId) {
            const matches = Array.from(document.querySelectorAll(`#options .options-content #${CSS.escape(item.targetId)}`));
            const preferred = matches.find((m) => !m.classList.contains('displayNone') && m.style.display !== 'none') || matches[0];
            if (preferred) return preferred;
        }
        if (item.matchText) {
            const target = item.matchText.toLowerCase();
            const links = Array.from(document.querySelectorAll('#options .options-content a'));
            return links.find((a) => cleanLabel(a.textContent).toLowerCase() === target) || null;
        }
        return null;
    }

    if (item.source === 'wand') {
        const host = document.getElementById('extensionsMenu');
        if (!host) return null;
        if (item.targetId) {
            const byId = host.querySelector(`#${CSS.escape(item.targetId)}`);
            if (byId) return byId;
        }
        if (item.matchText) {
            const target = item.matchText.toLowerCase();
            const items = Array.from(host.querySelectorAll('.list-group-item, :scope > div, :scope > a, :scope > button'));
            return items.find((n) => cleanLabel(n.textContent).toLowerCase() === target) || null;
        }
    }
    return null;
}

async function triggerShortcut(item) {
    closePopovers();
    if (item.source === 'prts') {
        closeAllDrawers();
        if (item.targetId === 'prts_worldbook') {
            const mod = await import('./page-simplifier.js');
            void mod.launchWorldbookStudio();
        } else if (item.targetId === 'prts_preset_modular') {
            const mod = await import('./page-simplifier.js');
            void mod.launchPresetModularStudio();
        } else if (item.targetId === 'prts_char_groups') {
            const mod = await import('./char-groups.js');
            void mod.openCharGroupManager();
        } else if (item.targetId === 'prts_chat_mgr') {
            const mod = await import('./page-simplifier.js');
            void mod.launchChatManagerStudio();
        } else if (item.targetId === 'prts_floor_nav') {
            const mod = await import('./floor-navigator.js');
            mod.toggleFloorDrawer();
        } else if (item.targetId === 'prts_data_sync') {
            const mod = await import('./page-simplifier.js');
            void mod.launchDataSyncStudio();
        }
        return;
    }

    const el = resolveNativeElementForShortcut(item);
    if (!el) {
        window.toastr?.warning?.(`当前未找到「${item.label}」对应的菜单项（可能该扩展尚未加载或未开启）`);
        return;
    }
    el.click();
}

function getActiveShortcutList() {
    const cfg = getSettings();
    return normalizeCustomShortcuts(cfg.customShortcuts);
}

function saveShortcutList(list) {
    const cfg = getSettings();
    cfg.customShortcuts = normalizeCustomShortcuts(list);
    saveSettings();
    renderCustomShortcutBar();
}

/**
 * Renders (or updates) the horizontal custom shortcut bar directly above `#send_form`.
 */
export function renderCustomShortcutBar() {
    const formSheld = document.getElementById('form_sheld');
    const sendForm = document.getElementById('send_form');
    if (!formSheld || !sendForm) return;

    const cfg = getSettings();
    let bar = document.getElementById('ak-shortcut-bar');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'ak-shortcut-bar';
        bar.setAttribute('aria-label', '自定义快捷栏');
        formSheld.insertBefore(bar, sendForm);
        bar.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
        bar.addEventListener('mousedown', (e) => e.stopPropagation());
    }

    const visible = cfg.showShortcutBar !== false;
    bar.classList.toggle('is-hidden', !visible);
    if (!visible) return;

    const items = getActiveShortcutList();
    bar.innerHTML = '';

    const scroller = document.createElement('div');
    scroller.className = 'ak-shortcut-scroll';

    const frag = document.createDocumentFragment();
    for (const item of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ak-shortcut-chip is-src-${item.source}`;
        btn.dataset.shortcutKey = makeShortcutKey(item);
        const srcName = item.source === 'wand' ? '魔棒菜单' : (item.source === 'prts' ? 'PRTS 快捷' : '三条杠菜单');
        btn.title = `${item.label}（来源：${srcName}）`;
        btn.innerHTML = `${item.icon ? `<i class="${item.icon}"></i>` : ''}<span></span>`;
        btn.querySelector('span').textContent = item.label;
        btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            void triggerShortcut(item);
        });
        frag.appendChild(btn);
    }

    if (items.length === 0) {
        const hint = document.createElement('span');
        hint.className = 'ak-shortcut-empty';
        hint.textContent = '快捷栏为空，点右侧「自定义」把三条杠或魔棒里的常用功能放出来';
        frag.appendChild(hint);
    }

    scroller.appendChild(frag);
    bar.appendChild(scroller);

    const cfgBtn = document.createElement('button');
    cfgBtn.type = 'button';
    cfgBtn.id = 'ak-shortcut-config-btn';
    cfgBtn.className = 'ak-shortcut-chip is-config';
    cfgBtn.title = '自定义快捷栏：自由勾选三条杠 / 魔棒扩展里的任意功能放出来';
    cfgBtn.innerHTML = '<i class="fa-solid fa-sliders"></i><span>自定义</span>';
    cfgBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void openShortcutCustomizer();
    });
    bar.appendChild(cfgBtn);
}

/**
 * Opens the Custom Shortcut Bar configuration modal.
 */
export async function openShortcutCustomizer() {
    let draft = getActiveShortcutList();
    let filterSource = 'all'; // all | options | wand | prts
    let searchQuery = '';
    let mobileTab = 'avail';

    const root = document.createElement('div');
    root.className = 'ak-studio ak-sc-studio ak-dual-pane-studio';
    root.dataset.mobileTab = mobileTab;
    root.innerHTML = `
        <div class="ak-studio-top">
            <div class="ak-studio-brand">
                <span class="ak-strip-badge">SHORTCUTS</span>
                <strong>自定义快捷栏</strong>
            </div>
            <div class="ak-studio-top-actions">
                <label class="ak-ws-check" style="margin-right:4px;">
                    <input type="checkbox" id="ak-sc-show-bar">
                    <span>显示快捷栏</span>
                </label>
                <button type="button" class="ak-strip-btn" id="ak-sc-reset-default" title="恢复为默认推荐快捷按钮">
                    <i class="fa-solid fa-rotate-left"></i><span>恢复默认</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-close-btn" id="ak-sc-close-sheet" title="返回聊天" aria-label="返回聊天">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        </div>
        <div class="ak-m-step-bar" role="tablist">
            <button type="button" data-sc-mtab="pinned">已固定按钮</button>
            <button type="button" data-sc-mtab="avail" class="is-active">+ 选三条杠/魔棒</button>
        </div>
        <div class="ak-studio-grid-2">
            <div class="ak-studio-pane">
                <div class="ak-studio-pane-head">
                    <span id="ak-sc-pinned-title">当前快捷栏按钮</span>
                </div>
                <div class="ak-studio-scroll" id="ak-sc-pinned-list"></div>
            </div>
            <div class="ak-studio-pane">
                <div class="ak-studio-pane-head">
                    <span id="ak-sc-avail-title">可添加功能（三条杠 + 魔棒扩展）</span>
                    <button type="button" class="ak-strip-btn" id="ak-sc-rescan" title="重新扫描第三方扩展刚注册的魔棒菜单项">
                        <i class="fa-solid fa-rotate"></i><span>重扫菜单</span>
                    </button>
                </div>
                <div class="ak-studio-pane-tools ak-cm-chat-toolbar">
                    <input id="ak-sc-search" class="text_pole ak-studio-input" type="search" placeholder="搜索三条杠或魔棒里的功能…" style="flex:1 1 130px;">
                    <div class="ak-ws-mode-seg" role="group">
                        <button type="button" data-sc-src="all" class="is-active">全部</button>
                        <button type="button" data-sc-src="options">三条杠</button>
                        <button type="button" data-sc-src="wand">魔棒扩展</button>
                        <button type="button" data-sc-src="prts">PRTS</button>
                    </div>
                </div>
                <div class="ak-studio-scroll" id="ak-sc-avail-list"></div>
            </div>
        </div>
    `;

    const showBarCb = root.querySelector('#ak-sc-show-bar');
    if (showBarCb) {
        showBarCb.checked = getSettings().showShortcutBar !== false;
        showBarCb.addEventListener('change', () => {
            getSettings().showShortcutBar = showBarCb.checked;
            saveSettings();
            renderCustomShortcutBar();
        });
    }

    let discovered = discoverMenuActions();

    const commitDraft = () => {
        saveShortcutList(draft);
        renderPinned();
        renderAvailable();
    };

    const renderPinned = () => {
        const host = root.querySelector('#ak-sc-pinned-list');
        const titleEl = root.querySelector('#ak-sc-pinned-title');
        if (!host) return;
        if (titleEl) titleEl.textContent = `当前快捷栏按钮 (${draft.length})`;
        host.innerHTML = '';

        if (draft.length === 0) {
            host.innerHTML = '<div class="ak-studio-empty">还没有固定任何按钮，在右侧勾选三条杠或魔棒里的常用功能即可立即放到输入栏上方。</div>';
            return;
        }

        const frag = document.createDocumentFragment();
        draft.forEach((item, idx) => {
            const row = document.createElement('div');
            row.className = 'ak-sc-pinned-row';
            const srcBadge = item.source === 'wand' ? '魔棒' : (item.source === 'prts' ? 'PRTS' : '三条杠');
            row.innerHTML = `
                <span class="ak-sc-icon">${item.icon ? `<i class="${item.icon}"></i>` : '<i class="fa-solid fa-bolt"></i>'}</span>
                <input type="text" class="text_pole ak-studio-input ak-sc-label-inp" maxlength="20" title="可自定义显示在快捷栏里的短名称">
                <span class="ak-studio-tag">${srcBadge}</span>
                <div class="ak-studio-inline-actions">
                    <button type="button" class="ak-strip-btn" data-sc-move="-1" ${idx === 0 ? 'disabled' : ''} title="前移">↑</button>
                    <button type="button" class="ak-strip-btn" data-sc-move="1" ${idx === draft.length - 1 ? 'disabled' : ''} title="后移">↓</button>
                    <button type="button" class="ak-strip-btn ak-btn-danger" data-sc-remove="1" title="移出快捷栏">删</button>
                </div>
            `;
            const inp = row.querySelector('.ak-sc-label-inp');
            inp.value = item.label;
            inp.addEventListener('change', () => {
                const next = cleanLabel(inp.value);
                if (next) {
                    draft[idx] = { ...draft[idx], label: next.slice(0, 20) };
                    saveShortcutList(draft);
                } else {
                    inp.value = draft[idx].label;
                }
            });
            row.querySelector('[data-sc-move="-1"]')?.addEventListener('click', () => {
                draft = moveShortcutItem(draft, idx, -1);
                commitDraft();
            });
            row.querySelector('[data-sc-move="1"]')?.addEventListener('click', () => {
                draft = moveShortcutItem(draft, idx, 1);
                commitDraft();
            });
            row.querySelector('[data-sc-remove]')?.addEventListener('click', () => {
                draft = draft.filter((_, i) => i !== idx);
                commitDraft();
            });
            frag.appendChild(row);
        });
        host.appendChild(frag);
    };

    const renderAvailable = () => {
        const host = root.querySelector('#ak-sc-avail-list');
        const titleEl = root.querySelector('#ak-sc-avail-title');
        if (!host) return;

        const pinnedKeys = new Set(draft.map((x) => makeShortcutKey(x)));
        const q = searchQuery.trim().toLowerCase();
        const filtered = discovered.filter((it) => {
            if (filterSource !== 'all' && it.source !== filterSource) return false;
            if (!q) return true;
            return it.fullLabel.toLowerCase().includes(q)
                || it.label.toLowerCase().includes(q)
                || String(it.targetId || '').toLowerCase().includes(q);
        });

        if (titleEl) titleEl.textContent = `可添加功能 (${filtered.length}/${discovered.length})`;
        host.innerHTML = '';
        if (filtered.length === 0) {
            host.innerHTML = '<div class="ak-studio-empty">当前筛选下没有可用菜单项</div>';
            return;
        }

        const frag = document.createDocumentFragment();
        for (const item of filtered) {
            const key = makeShortcutKey(item);
            const isPinned = pinnedKeys.has(key);
            const srcBadge = item.source === 'wand' ? '魔棒' : (item.source === 'prts' ? 'PRTS' : '三条杠');
            const srcCls = item.source === 'wand' ? 'is-info' : (item.source === 'prts' ? 'is-ok' : '');

            const row = document.createElement('div');
            row.className = `ak-studio-item ${isPinned ? 'is-selected' : ''}`;
            row.innerHTML = `
                <span class="ak-sc-icon">${item.icon ? `<i class="${item.icon}"></i>` : '<i class="fa-solid fa-bolt"></i>'}</span>
                <div class="ak-studio-item-main">
                    <div class="ak-studio-item-title"></div>
                    <div class="ak-studio-item-sub"></div>
                </div>
                <span class="ak-studio-tag ${srcCls}">${srcBadge}</span>
                <button type="button" class="ak-strip-btn ${isPinned ? '' : 'is-primary'}" data-sc-toggle="1">
                    ${isPinned ? '已放入' : '+ 放入'}
                </button>
            `;
            row.querySelector('.ak-studio-item-title').textContent = item.fullLabel;
            row.querySelector('.ak-studio-item-sub').textContent = item.targetId ? `#${item.targetId}` : '按名称匹配';

            const toggleIt = () => {
                if (pinnedKeys.has(key)) {
                    draft = draft.filter((x) => makeShortcutKey(x) !== key);
                } else {
                    draft = [...draft, {
                        source: item.source,
                        targetId: item.targetId || '',
                        matchText: item.matchText || item.fullLabel,
                        label: item.label || item.fullLabel.slice(0, 12),
                        icon: item.icon || '',
                    }];
                }
                commitDraft();
            };

            row.querySelector('[data-sc-toggle]')?.addEventListener('click', (ev) => {
                ev.stopPropagation();
                toggleIt();
            });
            row.addEventListener('click', toggleIt);
            frag.appendChild(row);
        }
        host.appendChild(frag);
    };

    root.querySelector('#ak-sc-search')?.addEventListener('input', (e) => {
        searchQuery = e.target.value || '';
        renderAvailable();
    });
    root.querySelectorAll('[data-sc-src]').forEach((b) => {
        b.addEventListener('click', () => {
            filterSource = b.dataset.scSrc || 'all';
            root.querySelectorAll('[data-sc-src]').forEach((x) => x.classList.toggle('is-active', x === b));
            renderAvailable();
        });
    });
    root.querySelector('#ak-sc-rescan')?.addEventListener('click', () => {
        discovered = discoverMenuActions();
        renderAvailable();
        window.toastr?.info?.(`已重新扫描：共发现 ${discovered.length} 项菜单功能`);
    });
    root.querySelector('#ak-sc-reset-default')?.addEventListener('click', () => {
        draft = DEFAULT_CUSTOM_SHORTCUTS.map((x) => ({ ...x }));
        getSettings().showShortcutBar = true;
        if (showBarCb) showBarCb.checked = true;
        commitDraft();
        window.toastr?.success?.('已恢复默认推荐快捷栏');
    });

    root.querySelector('#ak-sc-close-sheet')?.addEventListener('click', () => void closeActiveStudio(true));
    root.querySelectorAll('[data-sc-mtab]').forEach((b) => {
        b.addEventListener('click', () => {
            mobileTab = b.dataset.scMtab === 'pinned' ? 'pinned' : 'avail';
            root.dataset.mobileTab = mobileTab;
            root.querySelectorAll('[data-sc-mtab]').forEach((x) => x.classList.toggle('is-active', x.dataset.scMtab === mobileTab));
        });
    });

    renderPinned();
    renderAvailable();

    await presentStudio({
        id: 'shortcuts',
        root,
        okButton: '完成',
    });
}

let wandObserverMounted = false;

export function initCustomShortcutBar() {
    renderCustomShortcutBar();
    // Watch late-mounting wand menu items so newly loaded extensions are immediately discoverable
    const wandHost = document.getElementById('extensionsMenu');
    if (wandHost && !wandObserverMounted) {
        wandObserverMounted = true;
        let timer = null;
        const mo = new MutationObserver(() => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => renderCustomShortcutBar(), 300);
        });
        mo.observe(wandHost, { childList: true });
    }
}
