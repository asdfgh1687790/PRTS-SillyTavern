/**
 * PRTS Character Card Grouping UI & Native EntitiesFilter Integration
 * - Registers a non-invasive filter hook on SillyTavern's `entitiesFilter` so grouping works seamlessly
 *   with pagination, search, sorting, grid/compact/native shelf views, and character counts!
 * - Mounts a clean horizontal Group Pill Strip inside `#ak-char-shelf-bar` (All / Ungrouped / Custom Groups / + Manage)
 * - Provides:
 *     1) Full Group Management Studio (responsive: centered popup on PC, docked 2-step sheet on mobile)
 *        with create/rename/recolor/reorder/delete, batch checkbox assign, and 1-click keyword auto-assign
 *     2) Quick Single-Character Group Picker popup (from character detail bar or card action)
 */

import { getContext } from '../../../../extensions.js';
import { POPUP_TYPE, Popup } from '../../../../popup.js';
import { entitiesFilter, getThumbnailUrl, printCharacters, printCharactersDebounced } from '../../../../../script.js';
import { isMobileViewport } from './constants.js';
import { getSettings, saveSettings } from './settings.js';
import { toggleNativeDrawer } from './shell-controls.js';
import { closeActiveStudio, presentStudio } from './studio-host.js';
import {
    CHAR_GROUP_COLORS,
    GROUP_ALL_ID,
    GROUP_UNGROUPED_ID,
    computeGroupStats,
    createCharGroup,
    deleteCharGroup,
    getGroupsForAvatar,
    matchesActiveCharGroup,
    moveCharGroup,
    normalizeCharGroups,
    removeAvatarFromCharGroups,
    renameAvatarInCharGroups,
    renameCharGroup,
    setCharacterGroups,
    setGroupMembers,
} from './char-groups-core.js';

const PRTS_GROUP_FILTER_KEY = 'prts_char_group';

let filterRegistered = false;
let changeListeners = new Set();

export function onCharGroupsChanged(fn) {
    if (typeof fn === 'function') changeListeners.add(fn);
    return () => changeListeners.delete(fn);
}

function notifyGroupsChanged({ resetPage = false } = {}) {
    renderShelfGroupStrip();
    syncEntitiesFilter({ resetPage });
    for (const fn of changeListeners) {
        try { fn(); } catch { /* ignore */ }
    }
}

export function getCharGroups() {
    const cfg = getSettings();
    const norm = normalizeCharGroups(cfg.charGroups);
    cfg.charGroups = norm;
    return norm;
}

export function getActiveCharGroupId() {
    const cfg = getSettings();
    const active = String(cfg.activeCharGroupId || GROUP_ALL_ID);
    if (active === GROUP_ALL_ID || active === GROUP_UNGROUPED_ID) return active;
    const groups = getCharGroups();
    if (!groups.some((g) => g.id === active)) {
        cfg.activeCharGroupId = GROUP_ALL_ID;
        return GROUP_ALL_ID;
    }
    return active;
}

export function setActiveCharGroupId(groupId) {
    const cfg = getSettings();
    const next = String(groupId || GROUP_ALL_ID);
    const changed = cfg.activeCharGroupId !== next;
    cfg.activeCharGroupId = next;
    saveSettings();
    notifyGroupsChanged({ resetPage: changed });
}

function persistGroups(nextGroups) {
    const cfg = getSettings();
    cfg.charGroups = normalizeCharGroups(nextGroups);
    let resetPage = false;
    if (
        cfg.activeCharGroupId
        && cfg.activeCharGroupId !== GROUP_ALL_ID
        && cfg.activeCharGroupId !== GROUP_UNGROUPED_ID
        && !cfg.charGroups.some((g) => g.id === cfg.activeCharGroupId)
    ) {
        cfg.activeCharGroupId = GROUP_ALL_ID;
        resetPage = true;
    }
    saveSettings();
    notifyGroupsChanged({ resetPage });
}

/**
 * Registers a clean custom filter on SillyTavern's `entitiesFilter` so selecting a PRTS group
 * filters characters before pagination (no broken page counts or half-empty pages!).
 */
function ensureEntitiesFilterRegistered() {
    if (filterRegistered || !entitiesFilter || !entitiesFilter.filterFunctions) return;
    filterRegistered = true;
    entitiesFilter.filterData[PRTS_GROUP_FILTER_KEY] = '';
    entitiesFilter.filterFunctions[PRTS_GROUP_FILTER_KEY] = (data) => {
        const activeId = entitiesFilter.filterData[PRTS_GROUP_FILTER_KEY];
        if (!activeId || activeId === GROUP_ALL_ID) return data;
        const groups = getCharGroups();
        return data.filter((entity) => {
            if (!entity || entity.type !== 'character') return false;
            return matchesActiveCharGroup(entity.item?.avatar, activeId, groups);
        });
    };
}

export function syncEntitiesFilter({ resetPage = false } = {}) {
    ensureEntitiesFilterRegistered();
    if (!entitiesFilter?.setFilterData) return;
    const cfg = getSettings();
    // Only apply PRTS group filter when PRTS theme is active; clearing restores vanilla list 100%
    const effective = cfg.themeEnabled ? getActiveCharGroupId() : GROUP_ALL_ID;
    const filterVal = effective === GROUP_ALL_ID ? '' : effective;
    const prevVal = entitiesFilter.getFilterData?.(PRTS_GROUP_FILTER_KEY) || '';
    if (prevVal !== filterVal) {
        // Suppress debounced non-reset print when we need to reset pagination back to page 1
        entitiesFilter.setFilterData(PRTS_GROUP_FILTER_KEY, filterVal, true);
        void printCharacters(true);
    } else if (filterVal) {
        if (resetPage) void printCharacters(true);
        else printCharactersDebounced?.();
    }
}

/**
 * Renders (or refreshes) the horizontal group filter pill strip inside `#ak-char-shelf-bar`.
 */
export function renderShelfGroupStrip() {
    const shelfBar = document.getElementById('ak-char-shelf-bar');
    if (!shelfBar) return;

    let strip = document.getElementById('ak-shelf-group-strip');
    if (!strip) {
        strip = document.createElement('div');
        strip.id = 'ak-shelf-group-strip';
        strip.className = 'ak-shelf-group-strip';
        shelfBar.appendChild(strip);
    }

    const ctx = getContext();
    const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
    const groups = getCharGroups();
    const activeId = getActiveCharGroupId();
    const stats = computeGroupStats(groups, chars);

    strip.innerHTML = '';
    const scroller = document.createElement('div');
    scroller.className = 'ak-shelf-group-scroll';
    const frag = document.createDocumentFragment();

    const makePill = (id, label, count, color = '') => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ak-group-pill ${id === activeId ? 'is-active' : ''}`;
        btn.dataset.charGroupId = id;
        if (color) btn.style.setProperty('--ak-grp-dot', color);
        btn.innerHTML = `${color ? '<span class="ak-group-dot"></span>' : ''}<span class="ak-group-lbl"></span><em class="ak-group-cnt"></em>`;
        btn.querySelector('.ak-group-lbl').textContent = label;
        btn.querySelector('.ak-group-cnt').textContent = String(count);
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            setActiveCharGroupId(id);
        });
        return btn;
    };

    frag.appendChild(makePill(GROUP_ALL_ID, '全部', stats.totalCount));
    if (stats.groups.length > 0) {
        frag.appendChild(makePill(GROUP_UNGROUPED_ID, '未分组', stats.ungroupedCount));
        for (const g of stats.groups) {
            frag.appendChild(makePill(g.id, g.name, g.count, g.color));
        }
    }

    scroller.appendChild(frag);
    strip.appendChild(scroller);

    const manageBtn = document.createElement('button');
    manageBtn.type = 'button';
    manageBtn.id = 'ak-shelf-manage-groups';
    manageBtn.className = 'ak-group-pill is-manage';
    manageBtn.title = '新建 / 编辑角色卡分组与批量分配角色';
    manageBtn.innerHTML = '<i class="fa-solid fa-folder-plus"></i><span>分组</span>';
    manageBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void openCharGroupManager();
    });
    strip.appendChild(manageBtn);

    // Also keep character detail button label synced if present
    updateCurrentCharGroupDetailButton();
}

/**
 * Updates the "分组" button inside character detail strip (`#ak-char-detail-strip`) to show current char's group count.
 */
export function updateCurrentCharGroupDetailButton() {
    const btn = document.querySelector('#ak-char-detail-strip [data-ak-char-group-btn]');
    if (!btn) return;
    const ctx = getContext();
    const chid = ctx?.characterId !== undefined && ctx?.characterId !== null ? Number(ctx.characterId) : -1;
    const ch = chid >= 0 ? ctx?.characters?.[chid] : null;
    const span = btn.querySelector('span');
    if (!ch?.avatar) {
        if (span) span.textContent = '分组';
        btn.classList.remove('is-active');
        return;
    }
    const belongs = getGroupsForAvatar(getCharGroups(), ch.avatar);
    btn.classList.toggle('is-active', belongs.length > 0);
    if (span) {
        span.textContent = belongs.length > 0
            ? `分组(${belongs.length})`
            : '设分组';
    }
    btn.title = belongs.length > 0
        ? `当前所属分组：${belongs.map((g) => g.name).join('、')}（点击修改）`
        : '将当前角色加入一个或多个分组';
}

/**
 * Opens a lightweight picker modal to assign/unassign a single character's groups (plus quick create group).
 */
export async function openSingleCharGroupPicker(charObj = null) {
    const ctx = getContext();
    let target = charObj;
    if (!target) {
        const chid = ctx?.characterId !== undefined && ctx?.characterId !== null ? Number(ctx.characterId) : -1;
        target = chid >= 0 ? ctx?.characters?.[chid] : null;
    }
    if (!target?.avatar) {
        window.toastr?.warning?.('请先选择一张角色卡');
        return;
    }

    const wrap = document.createElement('div');
    wrap.className = 'ak-cg-quick-picker';
    wrap.innerHTML = `
        <div class="ak-cg-qp-head">
            <strong>为「<span class="ak-cg-qp-name"></span>」设置分组</strong>
            <div class="ak-cg-qp-create">
                <input id="ak-cg-qp-new-name" class="text_pole ak-studio-input" type="text" maxlength="24" placeholder="输新分组名直接创建并勾选…">
                <button type="button" class="ak-strip-btn is-primary" id="ak-cg-qp-create-btn">+ 新建</button>
            </div>
        </div>
        <div class="ak-cg-qp-list" id="ak-cg-qp-list"></div>
    `;
    wrap.querySelector('.ak-cg-qp-name').textContent = target.name || target.avatar;

    const renderList = () => {
        const listEl = wrap.querySelector('#ak-cg-qp-list');
        if (!listEl) return;
        const groups = getCharGroups();
        const chars = Array.isArray(getContext()?.characters) ? getContext().characters : [];
        const stats = computeGroupStats(groups, chars);
        const mine = new Set(getGroupsForAvatar(groups, target.avatar).map((g) => g.id));
        listEl.innerHTML = '';
        if (stats.groups.length === 0) {
            listEl.innerHTML = '<div class="ak-studio-empty">还没有角色分组，在上方输入名称即可创建一个！</div>';
            return;
        }
        const frag = document.createDocumentFragment();
        for (const g of stats.groups) {
            const label = document.createElement('label');
            label.className = `ak-ds-cat-row ak-cg-qp-row ${mine.has(g.id) ? 'is-selected' : ''}`;
            label.innerHTML = `
                <input type="checkbox" ${mine.has(g.id) ? 'checked' : ''}>
                <span class="ak-group-dot" style="--ak-grp-dot:${g.color};"></span>
                <span class="ak-ds-cat-title" style="flex:1;"></span>
                <span class="ak-studio-tag">${g.count} 卡</span>
            `;
            label.querySelector('.ak-ds-cat-title').textContent = g.name;
            label.querySelector('input').addEventListener('change', (ev) => {
                const next = setGroupMembers(getCharGroups(), g.id, [target.avatar], ev.target.checked);
                persistGroups(next);
                renderList();
            });
            frag.appendChild(label);
        }
        listEl.appendChild(frag);
    };

    const doQuickCreate = () => {
        const inp = wrap.querySelector('#ak-cg-qp-new-name');
        const name = String(inp?.value || '').trim();
        if (!name) return;
        try {
            const { groups, created } = createCharGroup(getCharGroups(), { name });
            const withChar = setGroupMembers(groups, created.id, [target.avatar], true);
            persistGroups(withChar);
            inp.value = '';
            renderList();
            window.toastr?.success?.(`已创建分组「${created.name}」并加入此角色`);
        } catch (err) {
            window.toastr?.warning?.(err?.message || '创建分组失败');
        }
    };

    wrap.querySelector('#ak-cg-qp-create-btn')?.addEventListener('click', doQuickCreate);
    wrap.querySelector('#ak-cg-qp-new-name')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') doQuickCreate();
    });

    renderList();

    const popup = new Popup(wrap, POPUP_TYPE.TEXT, '', {
        wide: false,
        okButton: '完成',
        cancelButton: false,
    });
    await popup.show();
}

/**
 * Opens the full responsive Character Card Group Manager Studio
 * (PC: centered wide modal; Mobile: docked 2-step single-pane sheet between header & 5-slot bottom bar).
 * @param {string | null} [initialGroupId]
 */
export async function openCharGroupManager(initialGroupId = null) {
    let groups = getCharGroups();
    let selectedGroupId = initialGroupId && groups.some((g) => g.id === initialGroupId)
        ? initialGroupId
        : (groups[0]?.id || null);
    let charSearch = '';
    let memberFilter = 'all'; // all | in | out
    let mobileTab = selectedGroupId ? 'members' : 'groups';

    const root = document.createElement('div');
    root.className = 'ak-studio ak-dual-pane-studio ak-cg-studio';
    root.dataset.mobileTab = mobileTab;
    root.innerHTML = `
        <div class="ak-studio-top">
            <div class="ak-studio-brand">
                <span class="ak-strip-badge">GROUPS</span>
                <strong>角色卡分组管理</strong>
            </div>
            <div class="ak-studio-top-actions">
                <button type="button" class="ak-strip-btn is-primary" id="ak-cg-new-group">
                    <i class="fa-solid fa-folder-plus"></i><span>新建分组</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-cg-auto-keyword" title="输入关键词（如 沙盒 / 动漫名），一键把名称包含该词的角色批量归入当前分组">
                    <i class="fa-solid fa-wand-magic-sparkles"></i><span>按词批量归组</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-close-btn" id="ak-cg-close-sheet" title="返回" aria-label="返回">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        </div>
        <div class="ak-m-step-bar" role="tablist">
            <button type="button" data-cg-mtab="groups">1. 分组列表</button>
            <button type="button" data-cg-mtab="members">2. 分配角色</button>
        </div>
        <div class="ak-studio-grid-2">
            <div class="ak-studio-pane">
                <div class="ak-studio-pane-head">
                    <span id="ak-cg-group-count">自定义分组</span>
                </div>
                <div class="ak-studio-scroll" id="ak-cg-group-list"></div>
            </div>
            <div class="ak-studio-pane">
                <div class="ak-studio-pane-head">
                    <span id="ak-cg-member-title">分配角色卡</span>
                    <div class="ak-studio-inline-actions">
                        <button type="button" class="ak-strip-btn" id="ak-cg-rename-group" title="重命名当前分组">改名</button>
                        <button type="button" class="ak-strip-btn ak-btn-danger" id="ak-cg-delete-group" title="删除当前分组（不会删除任何角色卡）">删组</button>
                    </div>
                </div>
                <div class="ak-studio-pane-tools ak-cg-color-row" id="ak-cg-color-row"></div>
                <div class="ak-studio-pane-tools ak-cm-chat-toolbar">
                    <input id="ak-cg-char-search" class="text_pole ak-studio-input" type="search" placeholder="秒搜角色名进行勾选归组…" style="flex:1 1 130px;">
                    <div class="ak-ws-mode-seg" role="group">
                        <button type="button" data-cg-mfilter="all" class="is-active">全部</button>
                        <button type="button" data-cg-mfilter="in">已在本组</button>
                        <button type="button" data-cg-mfilter="out">未在本组</button>
                    </div>
                </div>
                <div class="ak-studio-batch-bar">
                    <button type="button" class="ak-strip-btn" id="ak-cg-add-visible">勾选当前筛选全部加入</button>
                    <button type="button" class="ak-strip-btn" id="ak-cg-rem-visible">当前筛选全部移出</button>
                    <button type="button" class="ak-strip-btn is-primary" id="ak-cg-apply-filter" title="关闭窗口并在角色书柜立即切到当前分组">在书柜查看此组</button>
                </div>
                <div class="ak-studio-scroll" id="ak-cg-char-list"></div>
            </div>
        </div>
    `;

    const getCharsNow = () => (Array.isArray(getContext()?.characters) ? getContext().characters : []);
    const getSelectedGroup = () => groups.find((g) => g.id === selectedGroupId) || null;

    const setMobileTab = (tab) => {
        mobileTab = tab === 'groups' ? 'groups' : 'members';
        root.dataset.mobileTab = mobileTab;
        root.querySelectorAll('[data-cg-mtab]').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.cgMtab === mobileTab);
        });
    };

    const syncActionButtons = () => {
        const grp = getSelectedGroup();
        const hasGrp = Boolean(grp);
        for (const id of ['#ak-cg-rename-group', '#ak-cg-delete-group', '#ak-cg-add-visible', '#ak-cg-rem-visible', '#ak-cg-apply-filter', '#ak-cg-auto-keyword']) {
            const el = root.querySelector(id);
            if (el) el.disabled = !hasGrp;
        }
    };

    const renderGroupList = () => {
        groups = getCharGroups();
        if (selectedGroupId && !groups.some((g) => g.id === selectedGroupId)) {
            selectedGroupId = groups[0]?.id || null;
        }
        const host = root.querySelector('#ak-cg-group-list');
        const countEl = root.querySelector('#ak-cg-group-count');
        if (!host) return;
        const stats = computeGroupStats(groups, getCharsNow());

        if (countEl) countEl.textContent = `自定义分组 (${stats.groups.length} 组 · 未分组 ${stats.ungroupedCount} 卡)`;
        host.innerHTML = '';

        if (stats.groups.length === 0) {
            host.innerHTML = '<div class="ak-studio-empty">还没有创建任何角色卡分组。\n点上方「新建分组」（如：沙盒卡 / 日常恋爱 / 同人 / 测试中），即可清晰归类几十张角色卡。</div>';
            syncActionButtons();
            return;
        }

        const frag = document.createDocumentFragment();
        stats.groups.forEach((g, idx) => {
            const row = document.createElement('div');
            row.className = `ak-studio-item ${g.id === selectedGroupId ? 'is-selected' : ''}`;
            row.innerHTML = `
                <span class="ak-group-dot is-lg" style="--ak-grp-dot:${g.color};"></span>
                <div class="ak-studio-item-main">
                    <div class="ak-studio-item-title"></div>
                    <div class="ak-studio-item-sub">${g.count} 张角色卡</div>
                </div>
                <div class="ak-studio-inline-actions">
                    <button type="button" class="ak-strip-btn" data-grp-move="-1" ${idx === 0 ? 'disabled' : ''} title="上移">↑</button>
                    <button type="button" class="ak-strip-btn" data-grp-move="1" ${idx === stats.groups.length - 1 ? 'disabled' : ''} title="下移">↓</button>
                </div>
            `;
            row.querySelector('.ak-studio-item-title').textContent = g.name;
            row.querySelector('[data-grp-move="-1"]')?.addEventListener('click', (ev) => {
                ev.stopPropagation();
                persistGroups(moveCharGroup(getCharGroups(), g.id, -1));
                renderAll();
            });
            row.querySelector('[data-grp-move="1"]')?.addEventListener('click', (ev) => {
                ev.stopPropagation();
                persistGroups(moveCharGroup(getCharGroups(), g.id, 1));
                renderAll();
            });
            row.addEventListener('click', () => {
                selectedGroupId = g.id;
                if (isMobileViewport()) setMobileTab('members');
                renderAll();
            });
            frag.appendChild(row);
        });
        host.appendChild(frag);
        syncActionButtons();
    };

    const renderColorSwatches = () => {
        const row = root.querySelector('#ak-cg-color-row');
        if (!row) return;
        const grp = getSelectedGroup();
        if (!grp) {
            row.style.display = 'none';
            return;
        }
        row.style.display = 'flex';
        row.innerHTML = '<span style="font-size:11.5px;color:var(--ak-text-soft);">标签色：</span>';
        for (const c of CHAR_GROUP_COLORS) {
            const sw = document.createElement('button');
            sw.type = 'button';
            sw.className = `ak-cg-swatch ${grp.color.toLowerCase() === c.toLowerCase() ? 'is-active' : ''}`;
            sw.style.background = c;
            sw.title = `设为 ${c}`;
            sw.addEventListener('click', () => {
                persistGroups(renameCharGroup(getCharGroups(), grp.id, { color: c }));
                renderAll();
            });
            row.appendChild(sw);
        }
    };

    const getVisibleCandidateChars = () => {
        const grp = getSelectedGroup();
        if (!grp) return [];
        const memberSet = new Set(grp.avatars);
        const q = charSearch.trim().toLowerCase();
        return getCharsNow()
            .filter((c) => c && c.avatar && c.name)
            .filter((c) => {
                const isIn = memberSet.has(c.avatar);
                if (memberFilter === 'in' && !isIn) return false;
                if (memberFilter === 'out' && isIn) return false;
                if (!q) return true;
                return String(c.name).toLowerCase().includes(q) || String(c.avatar).toLowerCase().includes(q);
            })
            .sort((a, b) => {
                const inA = memberSet.has(a.avatar) ? 1 : 0;
                const inB = memberSet.has(b.avatar) ? 1 : 0;
                if (inA !== inB) return inB - inA;
                return String(a.name).localeCompare(String(b.name), 'zh-CN');
            });
    };

    const renderMemberList = () => {
        const host = root.querySelector('#ak-cg-char-list');
        const titleEl = root.querySelector('#ak-cg-member-title');
        if (!host) return;
        const grp = getSelectedGroup();
        if (!grp) {
            if (titleEl) titleEl.textContent = '分配角色卡';
            host.innerHTML = '<div class="ak-studio-empty">请先在左侧新建或选择一个分组</div>';
            return;
        }
        const memberSet = new Set(grp.avatars);
        const chars = getVisibleCandidateChars();
        const validInCount = getCharsNow().filter((c) => c?.avatar && memberSet.has(c.avatar)).length;
        if (titleEl) titleEl.textContent = `「${grp.name}」· 已含 ${validInCount} 张卡`;

        host.innerHTML = '';
        if (chars.length === 0) {
            host.innerHTML = '<div class="ak-studio-empty">当前筛选条件下没有角色卡</div>';
            return;
        }

        const frag = document.createDocumentFragment();
        for (const ch of chars) {
            const isIn = memberSet.has(ch.avatar);
            const row = document.createElement('label');
            row.className = `ak-studio-item ak-cg-char-row ${isIn ? 'is-selected' : ''}`;
            const thumb = ch.avatar ? getThumbnailUrl('avatar', ch.avatar) : '';
            row.innerHTML = `
                <input type="checkbox" ${isIn ? 'checked' : ''}>
                <img class="ak-cm-avatar" loading="lazy" decoding="async" src="${thumb}" alt="">
                <div class="ak-studio-item-main">
                    <div class="ak-studio-item-title"></div>
                    <div class="ak-studio-item-sub"></div>
                </div>
                ${isIn ? '<span class="ak-studio-tag is-ok">本组</span>' : ''}
            `;
            row.querySelector('.ak-studio-item-title').textContent = ch.name;
            row.querySelector('.ak-studio-item-sub').textContent = ch.avatar;
            row.querySelector('input').addEventListener('change', (ev) => {
                persistGroups(setGroupMembers(getCharGroups(), grp.id, [ch.avatar], ev.target.checked));
                renderAll();
            });
            frag.appendChild(row);
        }
        host.appendChild(frag);
    };

    const renderAll = () => {
        renderGroupList();
        renderColorSwatches();
        renderMemberList();
        syncActionButtons();
    };

    // Wire events
    root.querySelector('#ak-cg-new-group')?.addEventListener('click', async () => {
        const name = await Popup.show.input('新建角色卡分组', '输入分组名称（如：沙盒卡 / 原神 / 日常 / 测试中）：', '');
        if (!name || !String(name).trim()) return;
        try {
            const { groups: next, created } = createCharGroup(getCharGroups(), { name });
            persistGroups(next);
            selectedGroupId = created.id;
            if (isMobileViewport()) setMobileTab('members');
            renderAll();
            window.toastr?.success?.(`已创建分组「${created.name}」`);
        } catch (err) {
            window.toastr?.warning?.(err?.message || '创建失败');
        }
    });

    root.querySelector('#ak-cg-rename-group')?.addEventListener('click', async () => {
        const grp = getSelectedGroup();
        if (!grp) return;
        const nextName = await Popup.show.input('重命名分组', '输入新的分组名称：', grp.name);
        if (!nextName || !String(nextName).trim() || nextName.trim() === grp.name) return;
        try {
            persistGroups(renameCharGroup(getCharGroups(), grp.id, { name: nextName }));
            renderAll();
            window.toastr?.success?.(`已重命名为「${nextName.trim()}」`);
        } catch (err) {
            window.toastr?.warning?.(err?.message || '重命名失败');
        }
    });

    root.querySelector('#ak-cg-delete-group')?.addEventListener('click', async () => {
        const grp = getSelectedGroup();
        if (!grp) return;
        const ok = await Popup.show.confirm('删除分组', `确定删除分组「${grp.name}」吗？（不会删除里面的任何角色卡或聊天记录）`);
        if (!ok) return;
        persistGroups(deleteCharGroup(getCharGroups(), grp.id));
        selectedGroupId = getCharGroups()[0]?.id || null;
        renderAll();
        window.toastr?.info?.(`已删除分组「${grp.name}」`);
    });

    root.querySelector('#ak-cg-auto-keyword')?.addEventListener('click', async () => {
        const grp = getSelectedGroup();
        if (!grp) return;
        const kw = await Popup.show.input(
            '按名称关键词批量归组',
            `输入关键词（多个用英文逗号隔开），将匹配的角色卡全部加入「${grp.name}」：`,
            '',
        );
        const terms = String(kw || '').split(/[,，]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
        if (terms.length === 0) return;
        const matched = getCharsNow()
            .filter((c) => c?.avatar && c?.name && terms.some((t) => String(c.name).toLowerCase().includes(t)))
            .map((c) => c.avatar);
        if (matched.length === 0) {
            window.toastr?.warning?.('没有角色名称包含这些关键词');
            return;
        }
        persistGroups(setGroupMembers(getCharGroups(), grp.id, matched, true));
        renderAll();
        window.toastr?.success?.(`已批量将 ${matched.length} 张角色卡归入「${grp.name}」`);
    });

    root.querySelector('#ak-cg-char-search')?.addEventListener('input', (e) => {
        charSearch = e.target.value || '';
        renderMemberList();
    });

    root.querySelectorAll('[data-cg-mfilter]').forEach((b) => {
        b.addEventListener('click', () => {
            memberFilter = b.dataset.cgMfilter || 'all';
            root.querySelectorAll('[data-cg-mfilter]').forEach((x) => x.classList.toggle('is-active', x === b));
            renderMemberList();
        });
    });

    root.querySelector('#ak-cg-add-visible')?.addEventListener('click', () => {
        const grp = getSelectedGroup();
        if (!grp) return;
        const avatars = getVisibleCandidateChars().map((c) => c.avatar);
        if (avatars.length === 0) return;
        persistGroups(setGroupMembers(getCharGroups(), grp.id, avatars, true));
        renderAll();
        window.toastr?.success?.(`已将当前列表 ${avatars.length} 张卡加入「${grp.name}」`);
    });

    root.querySelector('#ak-cg-rem-visible')?.addEventListener('click', () => {
        const grp = getSelectedGroup();
        if (!grp) return;
        const avatars = getVisibleCandidateChars().map((c) => c.avatar);
        if (avatars.length === 0) return;
        persistGroups(setGroupMembers(getCharGroups(), grp.id, avatars, false));
        renderAll();
        window.toastr?.info?.(`已从「${grp.name}」移出 ${avatars.length} 张卡`);
    });

    root.querySelector('#ak-cg-apply-filter')?.addEventListener('click', async () => {
        const grp = getSelectedGroup();
        if (grp) setActiveCharGroupId(grp.id);
        await closeActiveStudio(true);
        const shelfPanel = document.getElementById('right-nav-panel');
        if (shelfPanel && !shelfPanel.classList.contains('openDrawer')) {
            toggleNativeDrawer('rightNavHolder');
        }
    });

    root.querySelector('#ak-cg-close-sheet')?.addEventListener('click', () => void closeActiveStudio(true));
    root.querySelectorAll('[data-cg-mtab]').forEach((b) => {
        b.addEventListener('click', () => setMobileTab(b.dataset.cgMtab || 'groups'));
    });

    setMobileTab(mobileTab);
    renderAll();

    await presentStudio({
        id: 'char-groups',
        root,
        okButton: '完成',
    });
}

let eventsBound = false;

export function initCharGroupsFeature() {
    ensureEntitiesFilterRegistered();
    renderShelfGroupStrip();
    syncEntitiesFilter();

    if (!eventsBound) {
        eventsBound = true;
        const ctx = getContext();
        const ev = ctx?.eventSource;
        const types = ctx?.eventTypes;
        if (ev && types) {
            if (types.CHARACTER_RENAMED) {
                ev.on(types.CHARACTER_RENAMED, (oldAvatar, newAvatar) => {
                    if (oldAvatar && newAvatar && oldAvatar !== newAvatar) {
                        const updated = renameAvatarInCharGroups(getCharGroups(), oldAvatar, newAvatar);
                        persistGroups(updated);
                    }
                });
            }
            if (types.CHARACTER_DELETED) {
                ev.on(types.CHARACTER_DELETED, (payload) => {
                    const av = payload?.character?.avatar;
                    if (av) {
                        const updated = removeAvatarFromCharGroups(getCharGroups(), av);
                        persistGroups(updated);
                    } else {
                        renderShelfGroupStrip();
                    }
                });
            }
            for (const key of ['CHARACTER_PAGE_LOADED', 'CHARACTER_DUPLICATED', 'CHARACTER_EDITED', 'CHARACTER_EDITOR_OPENED', 'CHAT_CHANGED']) {
                if (types[key]) {
                    ev.on(types[key], () => {
                        renderShelfGroupStrip();
                    });
                }
            }
        }
    }
}
