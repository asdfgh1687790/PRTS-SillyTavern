/**
 * PRTS Lazy-Loaded Character & Chat Management Studio
 * - 1-click Character Import (multi-file), Safe In-Place Replace/Update (preserves chats & world links), and Delete
 * - Fast Chat Archive Manager built for character card testing:
 *   search, sort, 1-click select test chats (<= 3 messages), keep latest N, batch delete, new chat, inline rename, export
 */

import { getContext } from '../../../../extensions.js';
import { POPUP_TYPE, Popup } from '../../../../popup.js';
import {
    deleteCharacter,
    deleteCharacterChatByName,
    doNewChat,
    getCharacters,
    getThumbnailUrl,
    importCharacterChat,
    openCharacterChat,
    processDroppedFiles,
    renameGroupOrCharacterChat,
    selectCharacterById,
} from '../../../../../script.js';
import { getAuthHeadersJson, isMobileViewport } from './constants.js';
import { closeActiveStudio, presentStudio } from './studio-host.js';
import { getCharacterBoundWorldName, normalizeChatList, selectChatIdsForCleanup } from './studio-helpers.js';
import {
    GROUP_ALL_ID,
    GROUP_UNGROUPED_ID,
    computeGroupStats,
    getGroupsForAvatar,
    matchesActiveCharGroup,
} from './char-groups-core.js';
import {
    getActiveCharGroupId,
    getCharGroups,
    openCharGroupManager,
    openSingleCharGroupPicker,
} from './char-groups.js';

export { normalizeChatList, selectChatIdsForCleanup };

const SUPPORTED_CHAR_EXT = new Set(['png', 'json', 'yaml', 'yml', 'charx', 'byaf']);
const SUPPORTED_CHAT_EXT = new Set(['jsonl', 'json']);

function getFileExt(name) {
    const m = String(name || '').match(/\.([^.]+)$/);
    return m ? m[1].toLowerCase() : '';
}

function pickLocalFiles({ accept, multiple = false }) {
    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = accept;
        input.multiple = multiple;
        input.onchange = () => resolve(Array.from(input.files || []));
        input.click();
    });
}

/**
 * 1-click multi-file Character Card import (PNG / JSON / YAML / CharX / BYAF).
 */
export async function quickImportCharacters() {
    const files = await pickLocalFiles({ accept: '.png,.json,.yaml,.yml,.charx,.byaf', multiple: true });
    if (files.length === 0) return false;
    const valid = files.filter((f) => SUPPORTED_CHAR_EXT.has(getFileExt(f.name)));
    if (valid.length === 0) {
        window.toastr?.warning?.('请选择 PNG / JSON / YAML / CharX / BYAF 格式的角色卡文件');
        return false;
    }
    try {
        await processDroppedFiles(valid);
        await getCharacters();
        return true;
    } catch (err) {
        window.toastr?.error?.(`导入角色卡失败：${err?.message || err}`);
        return false;
    }
}

/**
 * 1-click safe in-place Character Card update (overwrites card definition & avatar while preserving all chats & links).
 */
export async function quickReplaceCharacter(avatarFileName) {
    if (!avatarFileName) {
        window.toastr?.warning?.('请先选择一张角色卡');
        return false;
    }
    const files = await pickLocalFiles({ accept: '.png,.json,.yaml,.yml,.charx,.byaf', multiple: false });
    const file = files[0];
    if (!file) return false;

    const ext = getFileExt(file.name);
    if (!SUPPORTED_CHAR_EXT.has(ext)) {
        window.toastr?.warning?.('不支持的角色卡格式');
        return false;
    }

    const ctx = getContext();
    const preservedBase = String(avatarFileName).replace(/\.png$/i, '');
    const formData = new FormData();
    formData.append('avatar', file);
    formData.append('file_type', ext);
    formData.append('user_name', ctx?.name1 || 'User');
    formData.append('preserved_name', preservedBase);

    const headers = {};
    try { Object.assign(headers, ctx?.getRequestHeaders?.({ omitContentType: true }) || {}); } catch { /* ignore */ }

    try {
        const res = await fetch('/api/characters/import', {
            method: 'POST',
            headers,
            body: formData,
            cache: 'no-cache',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
        const data = await res.json();
        if (data?.error) throw new Error(String(data.error));

        // Bust thumbnail cache so updated portrait shows immediately
        await fetch(getThumbnailUrl('avatar', avatarFileName, true), { cache: 'reload' }).catch(() => {});
        await getCharacters();

        const updatedChars = getContext()?.characters || [];
        const newIdx = updatedChars.findIndex((c) => c?.avatar === avatarFileName);
        if (newIdx >= 0 && Number(getContext()?.characterId) === newIdx) {
            await selectCharacterById(String(newIdx), { switchMenu: false });
        }

        window.toastr?.success?.(`角色卡「${preservedBase}」已覆盖更新（全部历史对话已保留）`);
        return true;
    } catch (err) {
        window.toastr?.error?.(`更新角色卡失败：${err?.message || err}`);
        return false;
    }
}

/**
 * 1-click import one or more `.jsonl` / `.json` chat archives into a specific character.
 */
export async function quickImportChatsForCharacter(charObj) {
    if (!charObj?.avatar) {
        window.toastr?.warning?.('请先选择一张角色卡');
        return [];
    }
    const files = await pickLocalFiles({ accept: '.jsonl,.json', multiple: true });
    if (files.length === 0) return [];

    const ctx = getContext();
    const imported = [];
    let skipped = 0;

    for (const file of files) {
        const ext = getFileExt(file.name);
        if (!SUPPORTED_CHAT_EXT.has(ext)) {
            skipped++;
            continue;
        }
        const formData = new FormData();
        formData.set('avatar', file);
        formData.set('file_type', ext);
        formData.set('avatar_url', charObj.avatar);
        formData.set('character_name', charObj.name || charObj.avatar.replace(/\.png$/i, ''));
        formData.set('user_name', ctx?.name1 || 'User');

        try {
            const names = await importCharacterChat(formData, { refresh: false });
            if (Array.isArray(names) && names.length > 0) {
                imported.push(...names);
            }
        } catch (err) {
            window.toastr?.error?.(`导入对话「${file.name}」失败：${err?.message || err}`);
        }
    }

    if (skipped > 0) {
        window.toastr?.warning?.(`已跳过 ${skipped} 个非 .jsonl/.json 文件`);
    }
    if (imported.length > 0) {
        window.toastr?.success?.(`已为「${charObj.name}」导入 ${imported.length} 段对话存档`);
    } else if (skipped === 0) {
        window.toastr?.warning?.('未能导入对话存档（请确认是有效的 SillyTavern .jsonl 或受支持的 .json 对话文件）');
    }
    return imported;
}

/**
 * 1-click Character Card deletion with explicit confirmation (optionally keep or delete chats).
 */
export async function quickDeleteCharacter(avatarFileName, charName = '', { deleteChats = true } = {}) {
    if (!avatarFileName) return false;
    const label = charName || avatarFileName.replace(/\.png$/i, '');
    const msg = deleteChats
        ? `确定永久删除角色卡「${label}」及其全部对话存档吗？此操作无法撤销。`
        : `确定删除角色卡「${label}」（保留聊天记录文件）吗？`;
    const ok = await Popup.show.confirm('删除角色卡', msg);
    if (!ok) return false;
    try {
        await deleteCharacter(avatarFileName, { deleteChats });
        await getCharacters();
        return true;
    } catch (err) {
        window.toastr?.error?.(`删除角色卡失败：${err?.message || err}`);
        return false;
    }
}

/**
 * Opens the full-featured PRTS Character & Chat Archive Manager modal.
 * @param {string | number | null} [preferredCharIdx]
 */
export async function openChatManagerStudio(preferredCharIdx = null) {
    const ctx = getContext();
    const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
    const activeChid = ctx?.characterId !== undefined && ctx?.characterId !== null ? Number(ctx.characterId) : -1;

    let selectedChid = preferredCharIdx !== null && preferredCharIdx !== undefined && chars[Number(preferredCharIdx)]
        ? Number(preferredCharIdx)
        : (activeChid >= 0 && chars[activeChid] ? activeChid : (chars.length > 0 ? 0 : -1));

    let charSearch = '';
    let groupFilter = getActiveCharGroupId();
    let chatSearch = '';
    let chatSort = 'recent'; // recent | oldest | longest | shortest
    let chats = [];
    let loadingChats = false;
    let selectedChatIds = new Set();
    let renamingChatId = null;
    let mobileTab = selectedChid >= 0 ? 'chats' : 'chars';

    const root = document.createElement('div');
    root.className = 'ak-studio ak-dual-pane-studio';
    root.dataset.mobileTab = mobileTab;
    root.innerHTML = `
        <div class="ak-studio-top">
            <div class="ak-studio-brand">
                <span class="ak-strip-badge">STUDIO</span>
                <strong>角色卡与对话管理</strong>
            </div>
            <div class="ak-studio-top-actions">
                <button type="button" class="ak-strip-btn is-primary" id="ak-cm-import-char">
                    <i class="fa-solid fa-file-import"></i><span>导入角色卡</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-cm-char-group" title="设置当前选中角色卡所属分组">
                    <i class="fa-solid fa-folder-tree"></i><span>设分组</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-cm-open-world" title="一键直达当前角色绑定的世界书（在独立世界书工坊打开）">
                    <i class="fa-solid fa-book-open"></i><span id="ak-cm-open-world-lbl">角色世界书</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-cm-replace-char" title="用新版文件覆盖当前选中角色卡，保留全部聊天存档">
                    <i class="fa-solid fa-arrows-rotate"></i><span>覆盖更新</span>
                </button>
                <button type="button" class="ak-strip-btn ak-btn-danger" id="ak-cm-delete-char" title="删除当前选中角色卡">
                    <i class="fa-solid fa-trash-can"></i><span>删卡</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-close-btn" id="ak-cm-close-sheet" title="返回聊天" aria-label="返回聊天">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        </div>
        <div class="ak-m-step-bar" role="tablist">
            <button type="button" data-cm-mtab="chars">1. 选角色</button>
            <button type="button" data-cm-mtab="chats">2. 对话存档</button>
        </div>
        <div class="ak-studio-grid-2">
            <div class="ak-studio-pane">
                <div class="ak-studio-pane-head">
                    <span id="ak-cm-char-count">角色卡列表</span>
                    <button type="button" class="ak-strip-btn" id="ak-cm-manage-groups" title="打开角色卡分组管理台">
                        <i class="fa-solid fa-folder-plus"></i><span>分组管理</span>
                    </button>
                </div>
                <div class="ak-studio-pane-tools ak-cm-chat-toolbar">
                    <input id="ak-cm-char-search" class="text_pole ak-studio-input" type="search" placeholder="秒搜角色名…" style="flex:1 1 110px;">
                    <select id="ak-cm-group-filter" class="text_pole ak-studio-select" title="按角色卡分组筛选"></select>
                </div>
                <div class="ak-studio-scroll" id="ak-cm-char-list"></div>
            </div>
            <div class="ak-studio-pane">
                <div class="ak-studio-pane-head">
                    <span id="ak-cm-chat-title">历史对话存档</span>
                    <div class="ak-studio-inline-actions">
                        <button type="button" class="ak-strip-btn is-primary" id="ak-cm-new-chat" title="切换到此角色并立刻开启一段全新空白测试对话">
                            <i class="fa-solid fa-plus"></i><span>新开测试对话</span>
                        </button>
                        <button type="button" class="ak-strip-btn" id="ak-cm-import-chat" title="一键导入 .jsonl 或 .json 对话存档到当前角色">
                            <i class="fa-solid fa-file-arrow-up"></i><span>导入对话</span>
                        </button>
                        <button type="button" class="ak-strip-btn" id="ak-cm-refresh-chats" title="刷新对话列表">
                            <i class="fa-solid fa-rotate"></i><span>刷新</span>
                        </button>
                    </div>
                </div>
                <div class="ak-studio-pane-tools ak-cm-chat-toolbar">
                    <input id="ak-cm-chat-search" class="text_pole ak-studio-input" type="search" placeholder="搜存档名或最后一条消息…" style="flex:1 1 150px;">
                    <select id="ak-cm-chat-sort" class="text_pole ak-studio-select" title="存档排序">
                        <option value="recent">最新对话在前</option>
                        <option value="oldest">最早对话在前</option>
                        <option value="longest">楼层最多在前</option>
                        <option value="shortest">楼层最少(测试短档)</option>
                    </select>
                </div>
                <div class="ak-studio-batch-bar">
                    <button type="button" class="ak-strip-btn" id="ak-cm-sel-short" title="一键勾选所有 ≤3 层的测试短对话（自动跳过当前正在聊的存档）">选短测试(≤3层)</button>
                    <button type="button" class="ak-strip-btn" id="ak-cm-sel-keep3" title="保留最新 3 条与当前存档，一键勾选其余旧对话">只留最新3条</button>
                    <button type="button" class="ak-strip-btn" id="ak-cm-sel-toggle-all">全选 / 反选</button>
                    <button type="button" class="ak-strip-btn ak-btn-danger" id="ak-cm-batch-del" disabled>
                        <i class="fa-solid fa-trash"></i><span id="ak-cm-batch-del-lbl">批量删除 (0)</span>
                    </button>
                </div>
                <div class="ak-studio-scroll" id="ak-cm-chat-list"></div>
            </div>
        </div>
    `;

    const getCharsNow = () => (Array.isArray(getContext()?.characters) ? getContext().characters : []);
    const getSelectedChar = () => {
        const list = getCharsNow();
        return selectedChid >= 0 && list[selectedChid] ? list[selectedChid] : null;
    };
    const getCurrentActiveChatIdForChar = (ch) => {
        const live = getContext();
        if (!ch) return '';
        if (Number(live?.characterId) === selectedChid && live?.chatId) {
            return String(live.chatId);
        }
        return String(ch.chat || '');
    };

    const syncTopCharButtons = () => {
        const ch = getSelectedChar();
        const repBtn = root.querySelector('#ak-cm-replace-char');
        const delBtn = root.querySelector('#ak-cm-delete-char');
        const grpBtn = root.querySelector('#ak-cm-char-group');
        const newChatBtn = root.querySelector('#ak-cm-new-chat');
        const importChatBtn = root.querySelector('#ak-cm-import-chat');
        const worldBtn = root.querySelector('#ak-cm-open-world');
        const worldLbl = root.querySelector('#ak-cm-open-world-lbl');
        if (repBtn) repBtn.disabled = !ch;
        if (delBtn) delBtn.disabled = !ch;
        if (grpBtn) grpBtn.disabled = !ch;
        if (newChatBtn) newChatBtn.disabled = !ch;
        if (importChatBtn) importChatBtn.disabled = !ch;
        if (worldBtn) {
            worldBtn.disabled = !ch;
            const boundWorld = getCharacterBoundWorldName(ch);
            worldBtn.classList.toggle('is-active', Boolean(boundWorld));
            worldBtn.title = boundWorld
                ? `一键打开「${ch.name}」绑定的世界书：${boundWorld}`
                : `「${ch?.name || '此角色'}」暂未绑定专属世界书，点击打开世界书工坊选择绑定`;
            if (worldLbl) {
                worldLbl.textContent = boundWorld ? `世界书: ${boundWorld.slice(0, 10)}${boundWorld.length > 10 ? '…' : ''}` : '去绑世界书';
            }
        }
    };

    const syncBatchButton = () => {
        const btn = root.querySelector('#ak-cm-batch-del');
        const lbl = root.querySelector('#ak-cm-batch-del-lbl');
        const n = selectedChatIds.size;
        if (btn) btn.disabled = n === 0;
        if (lbl) lbl.textContent = `批量删除 (${n})`;
    };

    const renderGroupFilterSelect = () => {
        const sel = root.querySelector('#ak-cm-group-filter');
        if (!sel) return;
        const stats = computeGroupStats(getCharGroups(), getCharsNow());
        if (
            groupFilter !== GROUP_ALL_ID
            && groupFilter !== GROUP_UNGROUPED_ID
            && !stats.groups.some((g) => g.id === groupFilter)
        ) {
            groupFilter = GROUP_ALL_ID;
        }
        sel.innerHTML = '';
        const addOpt = (val, text) => {
            const o = document.createElement('option');
            o.value = val;
            o.textContent = text;
            if (val === groupFilter) o.selected = true;
            sel.appendChild(o);
        };
        addOpt(GROUP_ALL_ID, `全部分组 (${stats.totalCount})`);
        if (stats.groups.length > 0) {
            addOpt(GROUP_UNGROUPED_ID, `未分组 (${stats.ungroupedCount})`);
            for (const g of stats.groups) {
                addOpt(g.id, `${g.name} (${g.count})`);
            }
        }
    };

    const renderCharList = () => {
        renderGroupFilterSelect();
        const host = root.querySelector('#ak-cm-char-list');
        const countEl = root.querySelector('#ak-cm-char-count');
        if (!host) return;
        const list = getCharsNow();
        const groups = getCharGroups();
        const q = charSearch.trim().toLowerCase();
        const ranked = list
            .map((c, idx) => ({ c, idx, ts: Number(c?.date_last_chat || c?.date_added || 0) }))
            .filter((x) => x.c && x.c.name && (!q || String(x.c.name).toLowerCase().includes(q)))
            .filter((x) => matchesActiveCharGroup(x.c?.avatar, groupFilter, groups))
            .sort((a, b) => b.ts - a.ts);

        if (countEl) countEl.textContent = `角色卡 (${ranked.length}/${list.length})`;
        host.innerHTML = '';
        if (ranked.length === 0) {
            host.innerHTML = '<div class="ak-studio-empty">当前分组或搜索条件下没有角色卡</div>';
            syncTopCharButtons();
            return;
        }

        const frag = document.createDocumentFragment();
        const liveChid = Number(getContext()?.characterId ?? -1);
        for (const { c, idx } of ranked) {
            const row = document.createElement('div');
            row.className = `ak-studio-item ${idx === selectedChid ? 'is-selected' : ''}`;
            const thumb = c.avatar ? getThumbnailUrl('avatar', c.avatar) : '';
            const myGroups = getGroupsForAvatar(groups, c.avatar);
            row.innerHTML = `
                <img class="ak-cm-avatar" loading="lazy" decoding="async" src="${thumb}" alt="">
                <div class="ak-studio-item-main">
                    <div class="ak-studio-item-title"></div>
                    <div class="ak-studio-item-sub"></div>
                </div>
                <div class="ak-studio-inline-actions ak-cm-row-tags"></div>
            `;
            row.querySelector('.ak-studio-item-title').textContent = c.name;
            row.querySelector('.ak-studio-item-sub').textContent = c.avatar || '';
            const tagsBox = row.querySelector('.ak-cm-row-tags');
            for (const g of myGroups.slice(0, 2)) {
                const tag = document.createElement('span');
                tag.className = 'ak-studio-tag';
                tag.style.borderColor = g.color;
                tag.style.color = g.color;
                tag.textContent = g.name;
                tagsBox.appendChild(tag);
            }
            if (idx === liveChid) {
                const curTag = document.createElement('span');
                curTag.className = 'ak-studio-tag is-ok';
                curTag.textContent = '当前';
                tagsBox.appendChild(curTag);
            }
            row.addEventListener('click', () => {
                const changed = selectedChid !== idx;
                if (isMobileViewport()) setMobileTab('chats');
                if (!changed) return;
                selectedChid = idx;
                selectedChatIds.clear();
                renamingChatId = null;
                renderCharList();
                void loadChatsForSelectedChar();
            });
            frag.appendChild(row);
        }
        host.appendChild(frag);
        syncTopCharButtons();
    };

    const getFilteredSortedChats = () => {
        const q = chatSearch.trim().toLowerCase();
        const filtered = chats.filter((c) => !q || c.fileId.toLowerCase().includes(q) || c.preview.toLowerCase().includes(q));
        return filtered.sort((a, b) => {
            if (chatSort === 'oldest') return (a.lastMs - b.lastMs) || a.fileId.localeCompare(b.fileId);
            if (chatSort === 'longest') return (b.msgCount - a.msgCount) || (b.lastMs - a.lastMs);
            if (chatSort === 'shortest') return (a.msgCount - b.msgCount) || (b.lastMs - a.lastMs);
            return (b.lastMs - a.lastMs) || b.fileId.localeCompare(a.fileId);
        });
    };

    const renderChatList = () => {
        const host = root.querySelector('#ak-cm-chat-list');
        const titleEl = root.querySelector('#ak-cm-chat-title');
        if (!host) return;
        const ch = getSelectedChar();
        if (!ch) {
            if (titleEl) titleEl.textContent = '历史对话存档';
            host.innerHTML = '<div class="ak-studio-empty">请先在左侧选择一张角色卡，或点击上方「一键导入角色卡」</div>';
            syncBatchButton();
            return;
        }

        const shortCount = chats.filter((c) => c.msgCount <= 3).length;
        if (titleEl) titleEl.textContent = `${ch.name} · 共 ${chats.length} 段对话（≤3层短测试 ${shortCount} 段）`;

        if (loadingChats) {
            host.innerHTML = '<div class="ak-studio-empty">正在读取对话存档…</div>';
            syncBatchButton();
            return;
        }

        const list = getFilteredSortedChats();
        host.innerHTML = '';
        if (list.length === 0) {
            host.innerHTML = `<div class="ak-studio-empty">${chats.length === 0 ? '该角色还没有保存的对话存档，点右上角「新开测试对话」即可开始。' : '没有匹配的对话存档'}</div>`;
            syncBatchButton();
            return;
        }

        const activeChatId = getCurrentActiveChatIdForChar(ch);
        const frag = document.createDocumentFragment();

        for (const item of list) {
            const isCur = item.fileId === activeChatId;
            const isChecked = selectedChatIds.has(item.fileId);
            const isRenaming = renamingChatId === item.fileId;

            const card = document.createElement('div');
            card.className = `ak-cm-chat-card ${isCur ? 'is-current' : ''} ${isChecked ? 'is-checked' : ''}`;

            const top = document.createElement('div');
            top.className = 'ak-cm-chat-head';

            const leftWrap = document.createElement('label');
            leftWrap.className = 'ak-cm-chat-check';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = isChecked;
            cb.addEventListener('change', () => {
                if (cb.checked) selectedChatIds.add(item.fileId);
                else selectedChatIds.delete(item.fileId);
                card.classList.toggle('is-checked', cb.checked);
                syncBatchButton();
            });
            leftWrap.appendChild(cb);

            const nameSpan = document.createElement('span');
            nameSpan.className = 'ak-cm-chat-name';
            nameSpan.textContent = item.fileId;
            nameSpan.title = item.fileId;
            leftWrap.appendChild(nameSpan);

            const tagsWrap = document.createElement('div');
            tagsWrap.className = 'ak-cm-chat-tags';
            tagsWrap.innerHTML = `
                <span class="ak-studio-tag ${item.msgCount <= 3 ? 'is-warn' : 'is-info'}">${item.msgCount} 层</span>
                ${item.fileSize ? `<span class="ak-studio-tag">${item.fileSize}</span>` : ''}
                ${isCur ? '<span class="ak-studio-tag is-ok">当前</span>' : ''}
            `;

            const ops = document.createElement('div');
            ops.className = 'ak-studio-inline-actions';
            ops.innerHTML = `
                <button type="button" class="ak-strip-btn is-primary" data-act="open">进入</button>
                <button type="button" class="ak-strip-btn" data-act="rename" title="重命名存档">改名</button>
                <button type="button" class="ak-strip-btn" data-act="export" title="导出 JSONL 备份">导出</button>
                <button type="button" class="ak-strip-btn ak-btn-danger" data-act="delete" title="删除此段对话">删</button>
            `;

            ops.addEventListener('click', async (ev) => {
                const b = ev.target instanceof Element ? ev.target.closest('button[data-act]') : null;
                if (!b) return;
                ev.stopPropagation();
                const act = b.dataset.act;
                if (act === 'open') {
                    try {
                        if (Number(getContext()?.characterId) !== selectedChid) {
                            await selectCharacterById(String(selectedChid), { switchMenu: false });
                        }
                        await openCharacterChat(item.fileId);
                        await closeActiveStudio(true);
                    } catch (err) {
                        window.toastr?.error?.(`切换对话失败：${err?.message || err}`);
                    }
                } else if (act === 'rename') {
                    renamingChatId = isRenaming ? null : item.fileId;
                    renderChatList();
                } else if (act === 'export') {
                    try {
                        const res = await fetch('/api/chats/export', {
                            method: 'POST',
                            headers: getAuthHeadersJson(),
                            body: JSON.stringify({
                                is_group: false,
                                avatar_url: ch.avatar,
                                file: item.fileId,
                                format: 'jsonl',
                            }),
                        });
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        const data = await res.json();
                        const text = typeof data?.result === 'string' ? data.result : JSON.stringify(data);
                        const blob = new Blob([text], { type: 'application/x-ndjson;charset=utf-8' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `${item.fileId}.jsonl`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                    } catch (err) {
                        window.toastr?.error?.(`导出失败：${err?.message || err}`);
                    }
                } else if (act === 'delete') {
                    const ok = await Popup.show.confirm('删除对话存档', `确定删除对话「${item.fileId}」（共 ${item.msgCount} 层）吗？`);
                    if (!ok) return;
                    try {
                        await deleteCharacterChatByName(selectedChid, item.fileId);
                        selectedChatIds.delete(item.fileId);
                        await loadChatsForSelectedChar();
                        window.toastr?.success?.(`已删除对话「${item.fileId}」`);
                    } catch (err) {
                        window.toastr?.error?.(`删除对话失败：${err?.message || err}`);
                    }
                }
            });

            top.appendChild(leftWrap);
            top.appendChild(tagsWrap);
            top.appendChild(ops);
            card.appendChild(top);

            if (isRenaming) {
                const renRow = document.createElement('div');
                renRow.className = 'ak-cm-rename-row';
                renRow.innerHTML = `
                    <input type="text" class="text_pole ak-studio-input" value="">
                    <button type="button" class="ak-strip-btn is-primary" data-ren="save">保存新名称</button>
                    <button type="button" class="ak-strip-btn" data-ren="cancel">取消</button>
                `;
                const inp = renRow.querySelector('input');
                inp.value = item.fileId;
                renRow.querySelector('[data-ren="cancel"]')?.addEventListener('click', () => {
                    renamingChatId = null;
                    renderChatList();
                });
                renRow.querySelector('[data-ren="save"]')?.addEventListener('click', async () => {
                    const nextName = String(inp.value || '').trim().replace(/\.jsonl$/i, '');
                    if (!nextName || nextName === item.fileId) {
                        renamingChatId = null;
                        renderChatList();
                        return;
                    }
                    try {
                        await renameGroupOrCharacterChat({
                            characterId: selectedChid,
                            groupId: null,
                            oldFileName: item.fileId,
                            newFileName: nextName,
                            loader: false,
                        });
                        renamingChatId = null;
                        await loadChatsForSelectedChar();
                        window.toastr?.success?.(`已重命名为「${nextName}」`);
                    } catch (err) {
                        window.toastr?.error?.(`重命名失败：${err?.message || err}`);
                    }
                });
                card.appendChild(renRow);
            }

            if (item.preview || item.lastMes) {
                const preview = document.createElement('div');
                preview.className = 'ak-cm-chat-preview';
                preview.textContent = item.preview ? `${item.lastMes ? `[${item.lastMes}] ` : ''}${item.preview}` : item.lastMes;
                card.appendChild(preview);
            }

            frag.appendChild(card);
        }

        host.appendChild(frag);
        syncBatchButton();
    };

    const loadChatsForSelectedChar = async () => {
        const ch = getSelectedChar();
        if (!ch || !ch.avatar) {
            chats = [];
            renderChatList();
            return;
        }
        loadingChats = true;
        renderChatList();
        try {
            const res = await fetch('/api/characters/chats', {
                method: 'POST',
                headers: getAuthHeadersJson(),
                body: JSON.stringify({ avatar_url: ch.avatar, simple: false }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            chats = normalizeChatList(data);
            const validSet = new Set(chats.map((c) => c.fileId));
            selectedChatIds = new Set([...selectedChatIds].filter((id) => validSet.has(id)));
        } catch (err) {
            chats = [];
            window.toastr?.error?.(`读取对话列表失败：${err?.message || err}`);
        } finally {
            loadingChats = false;
            renderChatList();
        }
    };

    // Wire events
    root.querySelector('#ak-cm-char-search')?.addEventListener('input', (e) => {
        charSearch = e.target.value || '';
        renderCharList();
    });
    root.querySelector('#ak-cm-group-filter')?.addEventListener('change', (e) => {
        groupFilter = e.target.value || GROUP_ALL_ID;
        renderCharList();
    });
    root.querySelector('#ak-cm-char-group')?.addEventListener('click', async () => {
        const ch = getSelectedChar();
        if (!ch) return;
        await openSingleCharGroupPicker(ch);
        renderCharList();
    });
    root.querySelector('#ak-cm-manage-groups')?.addEventListener('click', async () => {
        await closeActiveStudio(true);
        void openCharGroupManager();
    });
    root.querySelector('#ak-cm-chat-search')?.addEventListener('input', (e) => {
        chatSearch = e.target.value || '';
        renderChatList();
    });
    root.querySelector('#ak-cm-chat-sort')?.addEventListener('change', (e) => {
        chatSort = e.target.value || 'recent';
        renderChatList();
    });
    root.querySelector('#ak-cm-refresh-chats')?.addEventListener('click', () => void loadChatsForSelectedChar());

    root.querySelector('#ak-cm-import-char')?.addEventListener('click', async () => {
        const ok = await quickImportCharacters();
        if (ok) {
            const list = getCharsNow();
            if (selectedChid < 0 && list.length > 0) selectedChid = 0;
            renderCharList();
            void loadChatsForSelectedChar();
        }
    });

    root.querySelector('#ak-cm-open-world')?.addEventListener('click', async () => {
        const ch = getSelectedChar();
        if (!ch) return;
        const boundWorld = getCharacterBoundWorldName(ch);
        try {
            if (Number(getContext()?.characterId) !== selectedChid) {
                await selectCharacterById(String(selectedChid), { switchMenu: false });
            }
            await closeActiveStudio(true);
            const wsMod = await import('./worldbook-studio.js');
            if (!boundWorld) {
                window.toastr?.info?.(`「${ch.name}」暂未绑定专属世界书，已在工坊打开，可一键绑定任意世界书`);
            }
            void wsMod.openWorldbookStudio(boundWorld || null);
        } catch (err) {
            window.toastr?.error?.(`打开角色世界书失败：${err?.message || err}`);
        }
    });

    root.querySelector('#ak-cm-import-chat')?.addEventListener('click', async () => {
        const ch = getSelectedChar();
        if (!ch) return;
        const imported = await quickImportChatsForCharacter(ch);
        if (imported.length > 0) {
            await loadChatsForSelectedChar();
        }
    });

    root.querySelector('#ak-cm-replace-char')?.addEventListener('click', async () => {
        const ch = getSelectedChar();
        if (!ch) return;
        const ok = await quickReplaceCharacter(ch.avatar);
        if (ok) {
            renderCharList();
            void loadChatsForSelectedChar();
        }
    });

    root.querySelector('#ak-cm-delete-char')?.addEventListener('click', async () => {
        const ch = getSelectedChar();
        if (!ch) return;
        const ok = await quickDeleteCharacter(ch.avatar, ch.name, { deleteChats: true });
        if (ok) {
            const list = getCharsNow();
            selectedChid = list.length > 0 ? 0 : -1;
            selectedChatIds.clear();
            renderCharList();
            void loadChatsForSelectedChar();
        }
    });

    root.querySelector('#ak-cm-new-chat')?.addEventListener('click', async () => {
        const ch = getSelectedChar();
        if (!ch) return;
        try {
            if (Number(getContext()?.characterId) !== selectedChid) {
                await selectCharacterById(String(selectedChid), { switchMenu: false });
            }
            await doNewChat({ deleteCurrentChat: false });
            await closeActiveStudio(true);
            window.toastr?.success?.(`已为「${ch.name}」开启全新测试对话`);
        } catch (err) {
            window.toastr?.error?.(`新开对话失败：${err?.message || err}`);
        }
    });

    root.querySelector('#ak-cm-sel-short')?.addEventListener('click', () => {
        const ch = getSelectedChar();
        const ids = selectChatIdsForCleanup(chats, {
            mode: 'test-short',
            maxTestMessages: 3,
            activeChatId: getCurrentActiveChatIdForChar(ch),
        });
        selectedChatIds = new Set(ids);
        renderChatList();
        window.toastr?.info?.(ids.length > 0 ? `已勾选 ${ids.length} 段短测试对话（≤3层）` : '没有可勾选的 ≤3 层非当前短对话');
    });

    root.querySelector('#ak-cm-sel-keep3')?.addEventListener('click', () => {
        const ch = getSelectedChar();
        const ids = selectChatIdsForCleanup(chats, {
            mode: 'keep-latest',
            keepLatest: 3,
            activeChatId: getCurrentActiveChatIdForChar(ch),
        });
        selectedChatIds = new Set(ids);
        renderChatList();
        window.toastr?.info?.(ids.length > 0 ? `已勾选 ${ids.length} 段较早的旧对话（保留最新 3 条与当前存档）` : '当前对话不超过 3 条，无需清理');
    });

    root.querySelector('#ak-cm-sel-toggle-all')?.addEventListener('click', () => {
        const visible = getFilteredSortedChats();
        const ch = getSelectedChar();
        const activeId = getCurrentActiveChatIdForChar(ch);
        const candidates = visible.filter((c) => c.fileId !== activeId).map((c) => c.fileId);
        const allPicked = candidates.length > 0 && candidates.every((id) => selectedChatIds.has(id));
        if (allPicked) {
            for (const id of candidates) selectedChatIds.delete(id);
        } else {
            for (const id of candidates) selectedChatIds.add(id);
        }
        renderChatList();
    });

    root.querySelector('#ak-cm-batch-del')?.addEventListener('click', async () => {
        const ids = Array.from(selectedChatIds);
        if (ids.length === 0) return;
        const ok = await Popup.show.confirm(
            '批量清理对话存档',
            `确定永久删除已勾选的 ${ids.length} 段对话存档吗？此操作无法撤销。`,
        );
        if (!ok) return;

        let deleted = 0;
        let failed = 0;
        for (const id of ids) {
            try {
                await deleteCharacterChatByName(selectedChid, id);
                selectedChatIds.delete(id);
                deleted++;
            } catch {
                failed++;
            }
        }
        await loadChatsForSelectedChar();
        window.toastr?.success?.(`批量清理完成：已删除 ${deleted} 段对话${failed > 0 ? `（${failed} 段失败）` : ''}`);
    });

    const setMobileTab = (tab) => {
        mobileTab = tab === 'chars' ? 'chars' : 'chats';
        root.dataset.mobileTab = mobileTab;
        root.querySelectorAll('[data-cm-mtab]').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.cmMtab === mobileTab);
        });
    };

    root.querySelectorAll('[data-cm-mtab]').forEach((b) => {
        b.addEventListener('click', () => setMobileTab(b.dataset.cmMtab || 'chats'));
    });
    root.querySelector('#ak-cm-close-sheet')?.addEventListener('click', () => {
        void closeActiveStudio(true);
    });

    setMobileTab(mobileTab);
    renderCharList();
    void loadChatsForSelectedChar();

    await presentStudio({
        id: 'chat-manager',
        root,
        okButton: '关闭管理台',
    });
}
