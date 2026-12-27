/**
 * PRTS Reader-First Standalone Worldbook Studio (Lazy-Loaded)
 * - Replaces legacy Global World Info clutter with two clear scopes:
 *     1) Character Worldbooks (Primary bound + Auxiliary extraBooks + Current Chat lorebook)
 *     2) Standalone Worldbooks (Independent library; bind to char, mount to chat, import/export)
 * - Reader-first experience: clean wiki/codex prose view for comfortable reading & full-book reading mode,
 *   with 1-click switch into focused editor mode.
 * - Preserves 100% of native SillyTavern World Info fields, extensions, EJS/MVU templates & cache consistency.
 */

import { getContext, writeExtensionField } from '../../../../extensions.js';
import { POPUP_RESULT, POPUP_TYPE, Popup } from '../../../../popup.js';
import { getCharaFilename } from '../../../../utils.js';
import { chat_metadata, saveMetadata } from '../../../../../script.js';
import {
    METADATA_KEY,
    charSetAuxWorlds,
    createNewWorldInfo,
    createWorldInfoEntry,
    deleteWorldInfo,
    deleteWorldInfoEntry,
    duplicateWorldInfoEntry,
    importWorldInfo,
    loadWorldInfo,
    moveWorldInfoEntry,
    onWorldInfoChange,
    reloadEditor,
    saveWorldInfo,
    selected_world_info,
    setWorldInfoButtonClass,
    splitKeywordsAndRegexes,
    updateWorldInfoList,
    world_info,
    world_info_logic,
    world_info_position,
    world_names,
} from '../../../../world-info.js';
import { toggleNativeDrawer } from './shell-controls.js';
import { isMobileViewport } from './constants.js';
import { closeActiveStudio, presentStudio } from './studio-host.js';
import {
    estimateEntryTokens,
    filterAndSortWorldEntries,
    getCharacterBoundWorldName,
    partitionWorldbooks,
} from './studio-helpers.js';

export { estimateEntryTokens, filterAndSortWorldEntries, partitionWorldbooks };

const POSITION_OPTIONS = [
    { value: world_info_position.before, label: '角色定义之前 (Before Char)' },
    { value: world_info_position.after, label: '角色定义之后 (After Char)' },
    { value: world_info_position.ANTop, label: '作者注释前 (AN Top)' },
    { value: world_info_position.ANBottom, label: '作者注释后 (AN Bottom)' },
    { value: world_info_position.atDepth, label: '@D 指定深度注入 (At Depth)' },
    { value: world_info_position.EMTop, label: '示例对话前 (EM Top)' },
    { value: world_info_position.EMBottom, label: '示例对话后 (EM Bottom)' },
    { value: world_info_position.outlet, label: 'Outlet 输出槽' },
];

const LOGIC_OPTIONS = [
    { value: world_info_logic.AND_ANY, label: '与任一 (AND ANY)' },
    { value: world_info_logic.NOT_ALL, label: '非全部 (NOT ALL)' },
    { value: world_info_logic.NOT_ANY, label: '非任一 (NOT ANY)' },
    { value: world_info_logic.AND_ALL, label: '与全部 (AND ALL)' },
];

function getPositionLabel(pos) {
    const found = POSITION_OPTIONS.find((o) => o.value === Number(pos ?? 0));
    return found ? found.label : `位置 ${pos ?? 0}`;
}

function downloadJson(filename, obj) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.endsWith('.json') ? filename : `${filename}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function pickWorldFiles() {
    return new Promise((resolve) => {
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = '.json,.lorebook,.png';
        inp.multiple = true;
        inp.onchange = () => resolve(Array.from(inp.files || []));
        inp.click();
    });
}

function clearLegacyGlobalSelections() {
    const nativeSelect = document.getElementById('world_info');
    if (nativeSelect && 'options' in nativeSelect) {
        Array.from(nativeSelect.options).forEach((o) => { o.selected = false; });
        onWorldInfoChange('__manual__');
        return true;
    }
    if (Array.isArray(selected_world_info)) {
        selected_world_info.length = 0;
        return true;
    }
    return false;
}

/**
 * Opens the reader-first PRTS Worldbook Studio split into Character Worldbooks & Standalone Worldbooks.
 * @param {string | null} [initialBookName]
 */
export async function openWorldbookStudio(initialBookName = null) {
    await updateWorldInfoList().catch(() => {});

    const getBooks = () => (Array.isArray(world_names) ? [...world_names] : []);

    const getActiveCharacterInfo = () => {
        const ctx = getContext();
        const chid = ctx?.characterId !== undefined && ctx?.characterId !== null ? Number(ctx.characterId) : -1;
        const charObj = chid >= 0 && Array.isArray(ctx?.characters) ? ctx.characters[chid] : null;
        const fileName = charObj ? getCharaFilename(chid) : '';
        const primaryBook = getCharacterBoundWorldName(charObj);
        const charLoreRec = fileName && Array.isArray(world_info?.charLore)
            ? world_info.charLore.find((e) => e.name === fileName)
            : null;
        const auxBooks = Array.isArray(charLoreRec?.extraBooks) ? [...charLoreRec.extraBooks] : [];
        const chatBook = typeof chat_metadata?.[METADATA_KEY] === 'string' ? chat_metadata[METADATA_KEY] : '';
        const hasChat = Boolean(ctx?.chatId || (Array.isArray(ctx?.chat) && ctx.chat.length > 0));
        return { chid, charObj, fileName, primaryBook, auxBooks, chatBook, hasChat };
    };

    const initialInfo = getActiveCharacterInfo();
    const initialPartition = partitionWorldbooks({
        allBooks: getBooks(),
        primaryBook: initialInfo.primaryBook,
        auxBooks: initialInfo.auxBooks,
        chatBook: initialInfo.chatBook,
    });

    let activeScope = 'character'; // 'character' | 'standalone'
    if (initialBookName && getBooks().includes(initialBookName)) {
        const isCharBook = initialPartition.characterBooks.some((b) => b.name === initialBookName);
        activeScope = isCharBook ? 'character' : 'standalone';
    } else if (initialPartition.characterBooks.length === 0) {
        activeScope = 'standalone';
    }

    let selectedBook = initialBookName && getBooks().includes(initialBookName)
        ? initialBookName
        : (initialPartition.characterBooks[0]?.name || initialPartition.standaloneBooks[0]?.name || '');

    let currentData = null;
    let loadingBook = false;
    let bookSearch = '';
    let entrySearch = '';
    let entryFilter = 'all'; // all | enabled | disabled | constant | selective
    let entrySort = 'order';
    let selectedUid = null;
    let checkedUids = new Set();
    let dirty = false;
    let viewMode = 'read'; // 'read' | 'book' | 'edit'
    let mobileStep = selectedBook ? 'entries' : 'books'; // mobile single-pane drilldown: 'books' | 'entries' | 'read'
    let mobileEntryToolsOpen = false;

    const root = document.createElement('div');
    root.className = 'ak-studio ak-ws-v2';
    root.dataset.mobileStep = mobileStep;
    root.innerHTML = `
        <div class="ak-studio-top">
            <div class="ak-studio-brand">
                <span class="ak-strip-badge">LOREBOOK</span>
                <strong>世界书阅览与管理工坊</strong>
            </div>
            <div class="ak-studio-top-actions ak-desktop-actions">
                <button type="button" class="ak-strip-btn is-primary" id="ak-ws-import-book" title="一键导入 .json / .lorebook / 带嵌入世界书的 .png">
                    <i class="fa-solid fa-file-import"></i><span>导入世界书</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-ws-new-book">
                    <i class="fa-solid fa-plus"></i><span>新建世界书</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-ws-export-book" title="导出当前选中的单本世界书为 .json 文件">
                    <i class="fa-solid fa-file-export"></i><span>导出当前书</span>
                </button>
                <button type="button" class="ak-strip-btn ak-btn-danger" id="ak-ws-del-book">
                    <i class="fa-solid fa-trash-can"></i><span>删除当前书</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-ws-open-native" title="临时打开 SillyTavern 原版世界书设置抽屉">
                    <i class="fa-solid fa-sliders"></i><span>原版设置</span>
                </button>
            </div>
            <button type="button" class="ak-strip-btn ak-m-close-btn" id="ak-ws-close-sheet" title="返回聊天" aria-label="返回聊天">
                <i class="fa-solid fa-xmark"></i>
            </button>
        </div>
        <div class="ak-m-step-bar" id="ak-ws-m-steps" role="tablist">
            <button type="button" data-ws-mstep="books">1. 选书</button>
            <button type="button" data-ws-mstep="entries">2. 条目</button>
            <button type="button" data-ws-mstep="read">3. 阅读</button>
        </div>
        <div class="ak-ws-legacy-banner" id="ak-ws-legacy-banner" style="display:none;">
            <span id="ak-ws-legacy-text"></span>
            <button type="button" class="ak-strip-btn" id="ak-ws-clear-legacy">一键清空旧全局勾选</button>
        </div>
        <div class="ak-ws-layout">
            <div class="ak-studio-pane ak-ws-books-pane">
                <div class="ak-ws-scope-tabs" role="tablist">
                    <button type="button" class="ak-ws-scope-tab" data-ws-scope="character">
                        <i class="fa-solid fa-user-tag"></i>
                        <span>角色世界书</span>
                        <em id="ak-ws-cnt-char">0</em>
                    </button>
                    <button type="button" class="ak-ws-scope-tab" data-ws-scope="standalone">
                        <i class="fa-solid fa-books fa-book"></i>
                        <span>单独世界书</span>
                        <em id="ak-ws-cnt-standalone">0</em>
                    </button>
                </div>
                <div class="ak-ws-char-banner" id="ak-ws-char-banner"></div>
                <div class="ak-studio-pane-tools">
                    <input id="ak-ws-book-search" class="text_pole ak-studio-input" type="search" placeholder="秒搜世界书名…">
                </div>
                <div class="ak-studio-scroll" id="ak-ws-book-list"></div>
            </div>

            <div class="ak-studio-pane ak-ws-entries-pane">
                <div class="ak-studio-pane-head">
                    <span id="ak-ws-entry-count">条目目录</span>
                    <div class="ak-studio-inline-actions">
                        <button type="button" class="ak-strip-btn ak-m-only-btn" id="ak-ws-toggle-entry-tools" title="展开筛选与批量工具">
                            <i class="fa-solid fa-filter"></i><span>筛选</span>
                        </button>
                        <button type="button" class="ak-strip-btn is-primary" id="ak-ws-new-entry">
                            <i class="fa-solid fa-plus"></i><span>新建条目</span>
                        </button>
                    </div>
                </div>
                <div class="ak-studio-pane-tools ak-ws-entry-tools">
                    <input id="ak-ws-entry-search" class="text_pole ak-studio-input" type="search" placeholder="搜标题 / 关键词 / 正文…" style="flex:1 1 120px;">
                    <select id="ak-ws-entry-filter" class="text_pole ak-studio-select ak-m-collapsible-tool">
                        <option value="all">全部条目</option>
                        <option value="enabled">仅已启用</option>
                        <option value="disabled">仅已禁用</option>
                        <option value="constant">🔵 蓝灯常驻</option>
                        <option value="selective">🟢 关键词触发</option>
                    </select>
                    <select id="ak-ws-entry-sort" class="text_pole ak-studio-select ak-m-collapsible-tool">
                        <option value="order">按插入顺序</option>
                        <option value="title">按标题</option>
                        <option value="length">按字数</option>
                        <option value="uid">按 UID</option>
                    </select>
                </div>
                <div class="ak-studio-batch-bar ak-m-collapsible-tool" id="ak-ws-batch-bar">
                    <button type="button" class="ak-strip-btn" id="ak-ws-sel-all">全选</button>
                    <button type="button" class="ak-strip-btn" data-ws-batch="enable" disabled>启用</button>
                    <button type="button" class="ak-strip-btn" data-ws-batch="disable" disabled>禁用</button>
                    <button type="button" class="ak-strip-btn" data-ws-batch="constant" disabled>蓝灯</button>
                    <button type="button" class="ak-strip-btn" data-ws-batch="selective" disabled>绿灯</button>
                    <button type="button" class="ak-strip-btn" data-ws-batch="copy-to" disabled title="复制到另一本世界书">复制他书</button>
                    <button type="button" class="ak-strip-btn" data-ws-batch="move-to" disabled title="移动到另一本世界书">移动他书</button>
                    <button type="button" class="ak-strip-btn ak-btn-danger" data-ws-batch="delete" disabled>删</button>
                </div>
                <div class="ak-studio-scroll" id="ak-ws-entry-list"></div>
            </div>

            <div class="ak-studio-pane ak-ws-stage-pane">
                <div class="ak-studio-pane-head ak-ws-stage-head">
                    <div class="ak-ws-stage-title-wrap">
                        <span id="ak-ws-editor-head">条目阅览</span>
                        <span class="ak-studio-tag" id="ak-ws-save-badge">已同步</span>
                    </div>
                    <div class="ak-studio-inline-actions">
                        <div class="ak-ws-mode-seg" role="group" aria-label="切换阅读与编辑视图">
                            <button type="button" data-ws-mode="read" title="舒适排版单条阅览">阅览条目</button>
                            <button type="button" data-ws-mode="book" title="像读电子书一样连续通读全书条目">通读全书</button>
                            <button type="button" data-ws-mode="edit" title="进入表单编辑当前条目">编辑模式</button>
                        </div>
                        <button type="button" class="ak-strip-btn is-primary" id="ak-ws-save-now" style="display:none;">
                            <i class="fa-solid fa-floppy-disk"></i><span>保存</span>
                        </button>
                    </div>
                </div>
                <div class="ak-ws-bind-strip" id="ak-ws-bind-strip">
                    <div class="ak-ws-bind-info" id="ak-ws-bind-info">未选择世界书</div>
                    <div class="ak-studio-inline-actions">
                        <button type="button" class="ak-strip-btn" id="ak-ws-bind-primary" title="将当前世界书设为/取消当前角色的主专属世界书">
                            <i class="fa-solid fa-star"></i><span id="ak-ws-bind-primary-lbl">设为角色主书</span>
                        </button>
                        <button type="button" class="ak-strip-btn" id="ak-ws-bind-aux" title="将当前世界书附加/移出当前角色的附加世界书列表">
                            <i class="fa-solid fa-paperclip"></i><span id="ak-ws-bind-aux-lbl">附加到角色</span>
                        </button>
                        <button type="button" class="ak-strip-btn" id="ak-ws-bind-chat" title="将当前世界书临时挂载/取消挂载到本段对话">
                            <i class="fa-solid fa-comment-dots"></i><span id="ak-ws-bind-chat-lbl">挂载到本对话</span>
                        </button>
                    </div>
                </div>
                <div class="ak-studio-scroll ak-ws-stage-body" id="ak-ws-editor-body"></div>
            </div>
        </div>
    `;

    const setMobileStep = (step) => {
        mobileStep = ['books', 'entries', 'read'].includes(step) ? step : 'books';
        root.dataset.mobileStep = mobileStep;
        root.querySelectorAll('[data-ws-mstep]').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.wsMstep === mobileStep);
        });
    };

    const setDirty = (val) => {
        dirty = Boolean(val);
        const badge = root.querySelector('#ak-ws-save-badge');
        if (badge) {
            badge.textContent = dirty ? '有未保存改动' : '已同步';
            badge.className = `ak-studio-tag ${dirty ? 'is-warn' : 'is-ok'}`;
        }
    };

    const persistCurrentBook = async (immediate = true) => {
        if (!selectedBook || !currentData) return;
        await saveWorldInfo(selectedBook, currentData, immediate);
        reloadEditor(selectedBook, false);
        setDirty(false);
    };

    const renderLegacyGlobalBanner = () => {
        const banner = root.querySelector('#ak-ws-legacy-banner');
        const textEl = root.querySelector('#ak-ws-legacy-text');
        if (!banner || !textEl) return;
        const legacyList = Array.isArray(selected_world_info) ? selected_world_info.filter(Boolean) : [];
        if (legacyList.length === 0) {
            banner.style.display = 'none';
            return;
        }
        banner.style.display = 'flex';
        textEl.textContent = `检测到旧版残留的全局世界书勾选（${legacyList.length} 本：${legacyList.slice(0, 3).join('、')}${legacyList.length > 3 ? '…' : ''}），已取消界面入口以避免误注入全局。`;
    };

    const syncBatchButtons = () => {
        const hasChecked = checkedUids.size > 0;
        root.querySelectorAll('[data-ws-batch]').forEach((b) => {
            b.disabled = !hasChecked;
        });
    };

    const syncModeButtons = () => {
        root.querySelectorAll('[data-ws-mode]').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.wsMode === viewMode);
        });
        const saveBtn = root.querySelector('#ak-ws-save-now');
        if (saveBtn) {
            saveBtn.style.display = viewMode === 'edit' ? 'inline-flex' : 'none';
            saveBtn.disabled = !(selectedBook && currentData);
        }
    };

    const syncTopAndBindButtons = () => {
        const hasBook = Boolean(selectedBook && currentData);
        const expBtn = root.querySelector('#ak-ws-export-book');
        const delBtn = root.querySelector('#ak-ws-del-book');
        const newEntBtn = root.querySelector('#ak-ws-new-entry');
        if (expBtn) expBtn.disabled = !hasBook;
        if (delBtn) delBtn.disabled = !selectedBook;
        if (newEntBtn) newEntBtn.disabled = !hasBook;
        syncModeButtons();

        const info = getActiveCharacterInfo();
        const bindInfoEl = root.querySelector('#ak-ws-bind-info');
        const primaryBtn = root.querySelector('#ak-ws-bind-primary');
        const primaryLbl = root.querySelector('#ak-ws-bind-primary-lbl');
        const auxBtn = root.querySelector('#ak-ws-bind-aux');
        const auxLbl = root.querySelector('#ak-ws-bind-aux-lbl');
        const chatBtn = root.querySelector('#ak-ws-bind-chat');
        const chatLbl = root.querySelector('#ak-ws-bind-chat-lbl');

        const isPrimary = Boolean(info.charObj && selectedBook && info.primaryBook === selectedBook);
        const isAux = Boolean(info.charObj && selectedBook && info.auxBooks.includes(selectedBook));
        const isChat = Boolean(selectedBook && info.chatBook === selectedBook);

        if (bindInfoEl) {
            if (!selectedBook) {
                bindInfoEl.textContent = '请在左侧选择一本世界书';
            } else {
                const badges = [];
                if (isPrimary) badges.push(`「${info.charObj.name}」主书`);
                if (isAux) badges.push(`「${info.charObj.name}」附加书`);
                if (isChat) badges.push('当前对话已挂载');
                bindInfoEl.textContent = badges.length > 0
                    ? `${selectedBook} · ${badges.join(' / ')}`
                    : `${selectedBook} · 单独世界书`;
            }
        }

        if (primaryBtn) {
            primaryBtn.disabled = !info.charObj || !selectedBook;
            primaryBtn.classList.toggle('is-active', isPrimary);
            if (primaryLbl) {
                primaryLbl.textContent = isPrimary ? '已是角色主书' : '设为角色主书';
            }
        }
        if (auxBtn) {
            auxBtn.disabled = !info.charObj || !selectedBook || isPrimary;
            auxBtn.classList.toggle('is-active', isAux);
            if (auxLbl) {
                auxLbl.textContent = isAux ? '移出附加书' : '附加到角色';
            }
        }
        if (chatBtn) {
            chatBtn.disabled = !info.hasChat || !selectedBook;
            chatBtn.classList.toggle('is-active', isChat);
            if (chatLbl) {
                chatLbl.textContent = isChat ? '取消对话挂载' : '挂载本对话';
            }
        }
    };

    const togglePrimaryBind = async (bookName) => {
        const { chid, charObj, primaryBook, fileName, auxBooks } = getActiveCharacterInfo();
        if (!charObj || chid < 0) {
            window.toastr?.warning?.('请先打开一张角色卡后再绑定角色世界书');
            return;
        }
        const nextVal = primaryBook === bookName ? '' : bookName;
        try {
            await writeExtensionField(chid, 'world', nextVal);
            // If promoted to primary, remove duplicate entry from auxBooks
            if (nextVal && fileName && auxBooks.includes(nextVal)) {
                charSetAuxWorlds(fileName, auxBooks.filter((b) => b !== nextVal));
            }
            const charWorldInp = document.getElementById('character_world');
            if (charWorldInp && 'value' in charWorldInp) charWorldInp.value = nextVal;
            try { setWorldInfoButtonClass(chid, Boolean(nextVal)); } catch { /* ignore */ }
            renderBookList();
            syncTopAndBindButtons();
            window.toastr?.success?.(
                nextVal
                    ? `已将「${bookName}」设为「${charObj.name}」的角色主世界书`
                    : `已取消「${charObj.name}」对「${bookName}」的主书绑定`,
            );
        } catch (err) {
            window.toastr?.error?.(`更新角色主世界书失败：${err?.message || err}`);
        }
    };

    const toggleAuxBind = (bookName) => {
        const { charObj, fileName, auxBooks } = getActiveCharacterInfo();
        if (!charObj || !fileName) {
            window.toastr?.warning?.('请先打开一张角色卡');
            return;
        }
        const exists = auxBooks.includes(bookName);
        const next = exists ? auxBooks.filter((b) => b !== bookName) : [...auxBooks, bookName];
        charSetAuxWorlds(fileName, next);
        renderBookList();
        syncTopAndBindButtons();
        window.toastr?.success?.(
            exists
                ? `已将「${bookName}」移出「${charObj.name}」附加世界书`
                : `已将「${bookName}」附加到「${charObj.name}」的角色世界书`,
        );
    };

    const toggleChatBind = async (bookName) => {
        const { hasChat, chatBook } = getActiveCharacterInfo();
        if (!hasChat) {
            window.toastr?.warning?.('当前还没有打开对话，无法挂载对话临时世界书');
            return;
        }
        const next = chatBook === bookName ? '' : bookName;
        if (next) {
            chat_metadata[METADATA_KEY] = next;
        } else {
            delete chat_metadata[METADATA_KEY];
        }
        document.querySelectorAll('.chat_lorebook_button').forEach((el) => el.classList.toggle('world_set', Boolean(next)));
        await saveMetadata().catch(() => {});
        renderBookList();
        syncTopAndBindButtons();
        window.toastr?.success?.(next ? `已将「${bookName}」挂载到当前对话` : `已取消当前对话对「${bookName}」的挂载`);
    };

    const transferEntriesToAnotherBook = async (uids, { deleteOriginal = false } = {}) => {
        if (!selectedBook || !currentData || !Array.isArray(uids) || uids.length === 0) return;
        const otherBooks = getBooks().filter((b) => b !== selectedBook);
        if (otherBooks.length === 0) {
            window.toastr?.warning?.('目前只有这一本世界书，请先新建一本世界书后再复制或移动条目');
            return;
        }
        if (dirty) {
            await persistCurrentBook(true).catch(() => {});
        }

        const verb = deleteOriginal ? '移动' : '复制';
        const picker = document.createElement('div');
        picker.className = 'ak-ws-transfer-picker';
        picker.innerHTML = `
            <h3 style="margin:0 0 10px;font-size:15px;">${verb}条目到另一本世界书</h3>
            <div style="margin-bottom:8px;font-size:13px;">
                将选中的 <strong>${uids.length}</strong> 条条目从「<strong class="ak-ws-transfer-src"></strong>」${verb}到：
            </div>
            <select id="ak-ws-transfer-target" class="text_pole ak-studio-select" style="width:100%;height:34px;"></select>
        `;
        picker.querySelector('.ak-ws-transfer-src').textContent = selectedBook;
        const sel = picker.querySelector('#ak-ws-transfer-target');
        for (const b of otherBooks) {
            const opt = document.createElement('option');
            opt.value = b;
            opt.textContent = b;
            sel.appendChild(opt);
        }

        const confirmPopup = new Popup(picker, POPUP_TYPE.CONFIRM, '', {
            okButton: `确认${verb}`,
            cancelButton: '取消',
        });
        const res = await confirmPopup.show();
        if (res !== POPUP_RESULT.AFFIRMATIVE) return;
        const targetBook = sel.value;
        if (!targetBook || targetBook === selectedBook) return;

        let success = 0;
        for (const uid of uids) {
            const moved = await moveWorldInfoEntry(selectedBook, targetBook, uid, { deleteOriginal });
            if (moved) {
                success++;
                if (deleteOriginal) checkedUids.delete(uid);
            }
        }
        if (success > 0) {
            const reloaded = await loadWorldInfo(selectedBook);
            currentData = reloaded && typeof reloaded === 'object' ? reloaded : { entries: {} };
            if (!currentData.entries || typeof currentData.entries !== 'object') currentData.entries = {};
            if (deleteOriginal && !currentData.entries[selectedUid]) {
                const rem = filterAndSortWorldEntries(currentData.entries, { query: entrySearch, filter: entryFilter, sort: entrySort });
                selectedUid = rem[0]?.uid ?? null;
            }
            setDirty(false);
            renderEntryList();
            renderStage();
            if (uids.length > 1) {
                window.toastr?.success?.(`已${verb} ${success}/${uids.length} 条条目到「${targetBook}」`);
            }
        }
    };

    const renderBookList = () => {
        const host = root.querySelector('#ak-ws-book-list');
        const charBanner = root.querySelector('#ak-ws-char-banner');
        const cntCharEl = root.querySelector('#ak-ws-cnt-char');
        const cntStandaloneEl = root.querySelector('#ak-ws-cnt-standalone');
        if (!host) return;

        const info = getActiveCharacterInfo();
        const part = partitionWorldbooks({
            allBooks: getBooks(),
            primaryBook: info.primaryBook,
            auxBooks: info.auxBooks,
            chatBook: info.chatBook,
            query: bookSearch,
        });

        if (cntCharEl) cntCharEl.textContent = String(part.totalCharacterCount);
        if (cntStandaloneEl) cntStandaloneEl.textContent = String(part.totalStandaloneCount);

        root.querySelectorAll('[data-ws-scope]').forEach((tabBtn) => {
            tabBtn.classList.toggle('is-active', tabBtn.dataset.wsScope === activeScope);
        });

        if (charBanner) {
            if (activeScope === 'character') {
                charBanner.style.display = 'flex';
                charBanner.innerHTML = info.charObj
                    ? `<span>当前角色：<strong></strong></span><button type="button" class="ak-strip-btn" id="ak-ws-goto-standalone">从单独书库添加</button>`
                    : `<span>尚未进入角色对话，当前仅显示对话挂载书</span><button type="button" class="ak-strip-btn" id="ak-ws-goto-standalone">看单独世界书</button>`;
                if (info.charObj) charBanner.querySelector('strong').textContent = info.charObj.name;
                charBanner.querySelector('#ak-ws-goto-standalone')?.addEventListener('click', () => {
                    activeScope = 'standalone';
                    renderBookList();
                });
            } else {
                charBanner.style.display = 'none';
            }
        }

        const list = activeScope === 'character' ? part.characterBooks : part.standaloneBooks;
        host.innerHTML = '';

        if (list.length === 0) {
            if (activeScope === 'character') {
                host.innerHTML = `<div class="ak-studio-empty">${bookSearch ? '没有匹配的角色世界书' : (info.charObj ? `「${info.charObj.name}」暂未绑定专属世界书。\n切换到「单独世界书」挑选一本并点「设为角色主书」或「附加到角色」即可。` : '尚未选择角色卡，请切到「单独世界书」浏览书库。')}</div>`;
            } else {
                host.innerHTML = `<div class="ak-studio-empty">${bookSearch ? '没有匹配的单独世界书' : '暂无单独世界书，点上方「导入」或「新建」'}</div>`;
            }
            syncTopAndBindButtons();
            return;
        }

        const roleLabelMap = {
            primary: { text: '主书', cls: 'is-ok' },
            aux: { text: '附加', cls: 'is-info' },
            chat: { text: '本对话', cls: 'is-warn' },
        };

        const frag = document.createDocumentFragment();
        for (const item of list) {
            const name = item.name;
            const row = document.createElement('div');
            row.className = `ak-studio-item ${name === selectedBook ? 'is-selected' : ''}`;
            const tagsHtml = (item.roles || [])
                .map((r) => roleLabelMap[r] ? `<span class="ak-studio-tag ${roleLabelMap[r].cls}">${roleLabelMap[r].text}</span>` : '')
                .join('');
            row.innerHTML = `
                <div class="ak-studio-item-main">
                    <div class="ak-studio-item-title"></div>
                    ${tagsHtml ? `<div class="ak-ws-book-tags">${tagsHtml}</div>` : ''}
                </div>
                <div class="ak-studio-inline-actions">
                    <button type="button" class="ak-strip-btn" data-export-book="1" title="一键导出此世界书 (.json)">
                        <i class="fa-solid fa-download"></i>
                    </button>
                </div>
            `;
            row.querySelector('.ak-studio-item-title').textContent = name;
            row.querySelector('[data-export-book]')?.addEventListener('click', async (ev) => {
                ev.stopPropagation();
                try {
                    const data = name === selectedBook && currentData ? currentData : await loadWorldInfo(name);
                    if (!data) throw new Error('世界书数据为空');
                    downloadJson(`${name}.json`, data);
                    window.toastr?.success?.(`已导出世界书「${name}.json」`);
                } catch (err) {
                    window.toastr?.error?.(`导出世界书失败：${err?.message || err}`);
                }
            });
            row.addEventListener('click', () => {
                const changed = selectedBook !== name;
                if (isMobileViewport()) setMobileStep('entries');
                if (changed) void selectBook(name);
            });
            frag.appendChild(row);
        }
        host.appendChild(frag);
        syncTopAndBindButtons();
    };

    const renderEntryList = () => {
        const host = root.querySelector('#ak-ws-entry-list');
        const countEl = root.querySelector('#ak-ws-entry-count');
        if (!host) return;

        if (!selectedBook) {
            if (countEl) countEl.textContent = '条目目录';
            host.innerHTML = '<div class="ak-studio-empty">请在左侧选择一本世界书</div>';
            syncBatchButtons();
            return;
        }
        if (loadingBook) {
            host.innerHTML = '<div class="ak-studio-empty">正在加载世界书条目…</div>';
            syncBatchButtons();
            return;
        }

        const allEntries = Object.values(currentData?.entries || {});
        const enabledCount = allEntries.filter((e) => !e.disable).length;
        const visible = filterAndSortWorldEntries(currentData?.entries, {
            query: entrySearch,
            filter: entryFilter,
            sort: entrySort,
        });

        if (countEl) countEl.textContent = `条目 (${visible.length}/${allEntries.length} · 启用 ${enabledCount})`;
        host.innerHTML = '';
        if (visible.length === 0) {
            host.innerHTML = `<div class="ak-studio-empty">${allEntries.length === 0 ? '这本世界书还没有条目，点右上角「新建条目」开始写吧。' : '当前筛选条件下无匹配条目'}</div>`;
            syncBatchButtons();
            return;
        }

        const frag = document.createDocumentFragment();
        for (const entry of visible) {
            const uid = entry.uid;
            const isSel = String(uid) === String(selectedUid);
            const isChecked = checkedUids.has(uid);
            const lamp = entry.constant ? '🔵' : (entry.vectorized ? '🔗' : '🟢');
            const keysText = Array.isArray(entry.key) ? entry.key.filter(Boolean).join(', ') : '';
            const tokens = estimateEntryTokens(entry.content);

            const card = document.createElement('div');
            card.className = `ak-ws-entry-card ${isSel ? 'is-selected' : ''} ${entry.disable ? 'is-disabled' : ''}`;
            card.innerHTML = `
                <div class="ak-ws-entry-top">
                    <input type="checkbox" class="ak-ws-entry-cb" ${isChecked ? 'checked' : ''} title="勾选以批量操作">
                    <button type="button" class="ak-ws-toggle-pill ${entry.disable ? '' : 'is-on'}" title="${entry.disable ? '当前禁用，点击启用' : '当前启用，点击禁用'}">
                        ${entry.disable ? '关' : '开'}
                    </button>
                    <span class="ak-ws-lamp" title="${entry.constant ? '蓝灯常驻' : '绿灯关键词触发'}">${lamp}</span>
                    <span class="ak-ws-entry-title"></span>
                    <span class="ak-studio-tag">#${entry.order ?? 100}</span>
                    <span class="ak-studio-tag">~${tokens}t</span>
                </div>
                <div class="ak-ws-entry-keys"></div>
            `;
            card.querySelector('.ak-ws-entry-title').textContent = entry.comment?.trim() || `(未命名条目 #${uid})`;
            card.querySelector('.ak-ws-entry-keys').textContent = keysText
                ? `关键词: ${keysText}`
                : (entry.constant ? '蓝灯常驻（始终注入）' : '未设触发关键词');

            card.querySelector('.ak-ws-entry-cb')?.addEventListener('click', (ev) => {
                ev.stopPropagation();
                if (ev.target.checked) checkedUids.add(uid);
                else checkedUids.delete(uid);
                syncBatchButtons();
            });
            card.querySelector('.ak-ws-toggle-pill')?.addEventListener('click', async (ev) => {
                ev.stopPropagation();
                entry.disable = !entry.disable;
                setDirty(true);
                await persistCurrentBook(true);
                renderEntryList();
                renderStage();
            });
            card.addEventListener('click', () => {
                selectedUid = uid;
                if (isMobileViewport()) setMobileStep('read');
                if (viewMode === 'book') {
                    const anchor = root.querySelector(`.ak-ws-book-article[data-entry-uid="${uid}"]`);
                    if (anchor) {
                        anchor.scrollIntoView({ behavior: 'auto', block: 'start' });
                        renderEntryList();
                        return;
                    }
                }
                renderEntryList();
                renderStage();
            });
            frag.appendChild(card);
        }

        host.appendChild(frag);
        syncBatchButtons();
    };

    const renderReadSingleView = (body, head, entry) => {
        if (!entry) {
            if (head) head.textContent = '条目阅览';
            body.innerHTML = '<div class="ak-studio-empty">点击中间任意条目即可在这里流畅阅读设定正文，或切换「通读全书」连贯阅读整本世界书</div>';
            return;
        }
        const title = entry.comment?.trim() || `(未命名条目 #${entry.uid})`;
        const keys = Array.isArray(entry.key) ? entry.key.filter(Boolean) : [];
        const secKeys = Array.isArray(entry.keysecondary) ? entry.keysecondary.filter(Boolean) : [];
        const contentStr = String(entry.content || '');
        const tokens = estimateEntryTokens(contentStr);
        const lampLabel = entry.constant ? '🔵 蓝灯常驻' : (entry.vectorized ? '🔗 向量触发' : '🟢 关键词触发');
        const posLabel = Number(entry.position) === world_info_position.atDepth
            ? `@D 深度 ${entry.depth ?? 4}`
            : getPositionLabel(entry.position);

        if (head) head.textContent = `阅览 · #${entry.uid}`;

        const article = document.createElement('article');
        article.className = 'ak-ws-reader-sheet';
        article.innerHTML = `
            <header class="ak-ws-reader-header">
                <div class="ak-ws-reader-title-row">
                    <h2 class="ak-ws-reader-title"></h2>
                    <div class="ak-studio-inline-actions">
                        <button type="button" class="ak-strip-btn" id="ak-wsr-toggle-enable">${entry.disable ? '启用此条目' : '已启用'}</button>
                        <button type="button" class="ak-strip-btn is-primary" id="ak-wsr-enter-edit">
                            <i class="fa-solid fa-pen-to-square"></i><span>编辑此条目</span>
                        </button>
                    </div>
                </div>
                <div class="ak-ws-reader-meta">
                    <span class="ak-studio-tag ${entry.disable ? 'is-warn' : 'is-ok'}">${entry.disable ? '已禁用' : '启用中'}</span>
                    <span class="ak-studio-tag is-info">${lampLabel}</span>
                    <span class="ak-studio-tag">顺序 #${entry.order ?? 100}</span>
                    <span class="ak-studio-tag">${posLabel}</span>
                    <span class="ak-studio-tag">${contentStr.length} 字 · ~${tokens} tok</span>
                    ${(entry.probability ?? 100) < 100 ? `<span class="ak-studio-tag">概率 ${entry.probability}%</span>` : ''}
                </div>
                <div class="ak-ws-reader-keys" id="ak-wsr-keys"></div>
            </header>
            <div class="ak-ws-reader-prose" id="ak-wsr-prose"></div>
            <footer class="ak-ws-editor-foot">
                <button type="button" class="ak-strip-btn" id="ak-wsr-dup">
                    <i class="fa-solid fa-clone"></i><span>复制为新条目</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-wsr-copy-book">
                    <i class="fa-solid fa-copy"></i><span>复制到他书</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-wsr-move-book">
                    <i class="fa-solid fa-arrow-right-from-bracket"></i><span>移动到他书</span>
                </button>
                <button type="button" class="ak-strip-btn ak-btn-danger" id="ak-wsr-del">
                    <i class="fa-solid fa-trash"></i><span>删除此条目</span>
                </button>
            </footer>
        `;
        article.querySelector('.ak-ws-reader-title').textContent = title;

        const keysWrap = article.querySelector('#ak-wsr-keys');
        if (keys.length === 0 && secKeys.length === 0) {
            keysWrap.innerHTML = `<span class="ak-ws-key-empty">${entry.constant ? '常驻设定：无需触发词，每次对话自动生效' : '暂未设置触发关键词'}</span>`;
        } else {
            for (const k of keys) {
                const chip = document.createElement('span');
                chip.className = 'ak-ws-key-chip';
                chip.textContent = k;
                keysWrap.appendChild(chip);
            }
            for (const sk of secKeys) {
                const chip = document.createElement('span');
                chip.className = 'ak-ws-key-chip is-secondary';
                chip.textContent = `+ ${sk}`;
                keysWrap.appendChild(chip);
            }
        }

        const proseEl = article.querySelector('#ak-wsr-prose');
        proseEl.textContent = contentStr || '（此条目暂无正文内容，点击右上角「编辑此条目」开始编写）';

        body.innerHTML = '';
        body.appendChild(article);

        article.querySelector('#ak-wsr-enter-edit')?.addEventListener('click', () => {
            viewMode = 'edit';
            syncModeButtons();
            renderStage();
        });
        article.querySelector('#ak-wsr-toggle-enable')?.addEventListener('click', async () => {
            entry.disable = !entry.disable;
            setDirty(true);
            await persistCurrentBook(true);
            renderEntryList();
            renderStage();
        });
        article.querySelector('#ak-wsr-dup')?.addEventListener('click', async () => {
            const copy = duplicateWorldInfoEntry(currentData, entry.uid);
            if (copy) {
                selectedUid = copy.uid;
                await persistCurrentBook(true);
                renderEntryList();
                renderStage();
                window.toastr?.success?.('已复制为新条目');
            }
        });
        article.querySelector('#ak-wsr-copy-book')?.addEventListener('click', () => {
            void transferEntriesToAnotherBook([entry.uid], { deleteOriginal: false });
        });
        article.querySelector('#ak-wsr-move-book')?.addEventListener('click', () => {
            void transferEntriesToAnotherBook([entry.uid], { deleteOriginal: true });
        });
        article.querySelector('#ak-wsr-del')?.addEventListener('click', async () => {
            const ok = await Popup.show.confirm('删除条目', `确定删除条目「${title}」吗？`);
            if (!ok) return;
            await deleteWorldInfoEntry(currentData, entry.uid, { silent: true });
            checkedUids.delete(entry.uid);
            const remaining = filterAndSortWorldEntries(currentData.entries, { query: entrySearch, filter: entryFilter, sort: entrySort });
            selectedUid = remaining[0]?.uid ?? null;
            await persistCurrentBook(true);
            renderEntryList();
            renderStage();
            window.toastr?.info?.('已删除条目');
        });
    };

    const renderFullBookReadView = (body, head) => {
        if (!selectedBook || !currentData) {
            if (head) head.textContent = '通读全书';
            body.innerHTML = '<div class="ak-studio-empty">请在左侧选择一本世界书</div>';
            return;
        }
        const visible = filterAndSortWorldEntries(currentData.entries, {
            query: entrySearch,
            filter: entryFilter,
            sort: entrySort,
        });
        const totalTokens = visible.reduce((sum, e) => sum + estimateEntryTokens(e.content), 0);
        if (head) head.textContent = `通读 · ${visible.length} 条（约 ${totalTokens.toLocaleString('zh-CN')} tok）`;

        body.innerHTML = '';
        if (visible.length === 0) {
            body.innerHTML = '<div class="ak-studio-empty">当前筛选条件下无可阅读条目</div>';
            return;
        }

        const wrap = document.createElement('div');
        wrap.className = 'ak-ws-book-stream';
        const frag = document.createDocumentFragment();
        // Cap huge books at 200 rendered cards initially to keep memory & scroll smooth
        const renderLimit = 200;
        const slice = visible.slice(0, renderLimit);
        for (const entry of slice) {
            const card = document.createElement('article');
            card.className = `ak-ws-book-article ${entry.disable ? 'is-disabled' : ''}`;
            card.dataset.entryUid = String(entry.uid);
            const keysText = Array.isArray(entry.key) ? entry.key.filter(Boolean).join(' · ') : '';
            const lamp = entry.constant ? '🔵 蓝灯' : (entry.vectorized ? '🔗 向量' : '🟢 关键词');
            card.innerHTML = `
                <div class="ak-ws-book-article-head">
                    <div class="ak-ws-book-article-title-wrap">
                        <span class="ak-studio-tag">#${entry.order ?? 100}</span>
                        <span class="ak-studio-tag is-info">${lamp}</span>
                        <h3 class="ak-ws-book-article-title"></h3>
                    </div>
                    <button type="button" class="ak-strip-btn" data-edit-uid="${entry.uid}">
                        <i class="fa-solid fa-pen"></i><span>编辑</span>
                    </button>
                </div>
                ${keysText ? `<div class="ak-ws-book-article-keys"></div>` : ''}
                <div class="ak-ws-reader-prose ak-ws-book-prose"></div>
            `;
            card.querySelector('.ak-ws-book-article-title').textContent = entry.comment?.trim() || `(未命名条目 #${entry.uid})`;
            if (keysText) card.querySelector('.ak-ws-book-article-keys').textContent = `触发词：${keysText}`;
            card.querySelector('.ak-ws-book-prose').textContent = String(entry.content || '（空条目）');
            card.querySelector('[data-edit-uid]')?.addEventListener('click', () => {
                selectedUid = entry.uid;
                viewMode = 'edit';
                syncModeButtons();
                renderEntryList();
                renderStage();
            });
            frag.appendChild(card);
        }
        wrap.appendChild(frag);
        if (visible.length > renderLimit) {
            const notice = document.createElement('div');
            notice.className = 'ak-studio-empty';
            notice.textContent = `为保持流畅仅连续展开前 ${renderLimit} 条，可通过中间搜索或筛选定位其余 ${visible.length - renderLimit} 条条目。`;
            wrap.appendChild(notice);
        }
        body.appendChild(wrap);
    };

    const renderEditView = (body, head, entry) => {
        if (!entry) {
            if (head) head.textContent = '条目编辑';
            body.innerHTML = '<div class="ak-studio-empty">点击中间任意条目即可进入编辑模式</div>';
            return;
        }

        if (head) head.textContent = `编辑条目 #${entry.uid}`;
        const keyStr = Array.isArray(entry.key) ? entry.key.join(', ') : String(entry.key || '');
        const secKeyStr = Array.isArray(entry.keysecondary) ? entry.keysecondary.join(', ') : String(entry.keysecondary || '');
        const contentStr = String(entry.content || '');
        const isAtDepth = Number(entry.position) === world_info_position.atDepth;

        body.innerHTML = `
            <div class="ak-ws-editor-form">
                <div class="ak-ws-editor-row">
                    <label class="ak-ws-field" style="flex:1;">
                        <span>条目名称 / 备注</span>
                        <input id="ak-wse-comment" class="text_pole ak-studio-input" type="text" placeholder="例如：角色背景 / 地点设定">
                    </label>
                    <label class="ak-ws-field" style="width:92px;">
                        <span>插入顺序</span>
                        <input id="ak-wse-order" class="text_pole ak-studio-input" type="number" step="1">
                    </label>
                </div>

                <div class="ak-ws-editor-row ak-ws-switches">
                    <label class="ak-ws-check"><input id="ak-wse-enabled" type="checkbox"><span>启用此条目</span></label>
                    <label class="ak-ws-check"><input id="ak-wse-constant" type="checkbox"><span>🔵 常驻蓝灯（无视关键词始终注入）</span></label>
                    <label class="ak-ws-check"><input id="ak-wse-selective" type="checkbox"><span>启用次要关键词逻辑</span></label>
                </div>

                <div class="ak-ws-editor-row">
                    <label class="ak-ws-field" style="flex:1;">
                        <span>主触发关键词（英文逗号分隔，支持 /正则/i）</span>
                        <input id="ak-wse-keys" class="text_pole ak-studio-input" type="text" placeholder="关键词1, 关键词2, /正则/i">
                    </label>
                </div>

                <div class="ak-ws-editor-row">
                    <label class="ak-ws-field" style="flex:1;">
                        <span>插入位置</span>
                        <select id="ak-wse-pos" class="text_pole ak-studio-select"></select>
                    </label>
                    <label class="ak-ws-field" id="ak-wse-depth-wrap" style="width:96px;${isAtDepth ? '' : 'display:none;'}">
                        <span>注入深度 @D</span>
                        <input id="ak-wse-depth" class="text_pole ak-studio-input" type="number" min="0" max="999" step="1">
                    </label>
                    <label class="ak-ws-field" style="width:96px;">
                        <span>触发概率 %</span>
                        <input id="ak-wse-prob" class="text_pole ak-studio-input" type="number" min="0" max="100" step="1">
                    </label>
                </div>

                <details class="ak-qc-fold">
                    <summary>高级触发选项（次要关键词 / 过滤逻辑 / 防递归）</summary>
                    <div class="ak-ws-editor-row" style="margin-top:6px;">
                        <label class="ak-ws-field" style="flex:1;">
                            <span>次要关键词（逗号分隔）</span>
                            <input id="ak-wse-seckeys" class="text_pole ak-studio-input" type="text">
                        </label>
                        <label class="ak-ws-field" style="width:150px;">
                            <span>次要逻辑</span>
                            <select id="ak-wse-logic" class="text_pole ak-studio-select"></select>
                        </label>
                    </div>
                    <div class="ak-ws-editor-row ak-ws-switches" style="margin-top:6px;">
                        <label class="ak-ws-check"><input id="ak-wse-exrec" type="checkbox"><span>不可被递归触发</span></label>
                        <label class="ak-ws-check"><input id="ak-wse-prevrec" type="checkbox"><span>防止触发后续递归</span></label>
                        <label class="ak-ws-check"><input id="ak-wse-ignbud" type="checkbox"><span>无视 Token 预算上限</span></label>
                    </div>
                </details>

                <label class="ak-ws-field ak-ws-content-field">
                    <div class="ak-ws-content-head">
                        <span>条目正文内容（完整支持 EJS / MVU / 宏变量）</span>
                        <span class="ak-studio-tag" id="ak-wse-len-tag">${contentStr.length} 字 · ~${estimateEntryTokens(contentStr)} tok</span>
                    </div>
                    <textarea id="ak-wse-content" class="text_pole ak-ws-textarea" placeholder="在这里输入世界书设定正文…"></textarea>
                </label>

                <div class="ak-ws-editor-foot">
                    <button type="button" class="ak-strip-btn" id="ak-wse-done-read">
                        <i class="fa-solid fa-book-open"></i><span>返回阅览视图</span>
                    </button>
                    <button type="button" class="ak-strip-btn" id="ak-wse-dup">
                        <i class="fa-solid fa-clone"></i><span>复制为新条目</span>
                    </button>
                    <button type="button" class="ak-strip-btn" id="ak-wse-copy-book" title="将此条目复制到另一本世界书（原书保留）">
                        <i class="fa-solid fa-copy"></i><span>复制到他书</span>
                    </button>
                    <button type="button" class="ak-strip-btn" id="ak-wse-move-book" title="将此条目移动到另一本世界书（从本书移除）">
                        <i class="fa-solid fa-arrow-right-from-bracket"></i><span>移动到他书</span>
                    </button>
                    <button type="button" class="ak-strip-btn ak-btn-danger" id="ak-wse-del">
                        <i class="fa-solid fa-trash"></i><span>删除此条目</span>
                    </button>
                </div>
            </div>
        `;

        const commentInp = body.querySelector('#ak-wse-comment');
        const orderInp = body.querySelector('#ak-wse-order');
        const enabledCb = body.querySelector('#ak-wse-enabled');
        const constantCb = body.querySelector('#ak-wse-constant');
        const selectiveCb = body.querySelector('#ak-wse-selective');
        const keysInp = body.querySelector('#ak-wse-keys');
        const secKeysInp = body.querySelector('#ak-wse-seckeys');
        const posSel = body.querySelector('#ak-wse-pos');
        const depthWrap = body.querySelector('#ak-wse-depth-wrap');
        const depthInp = body.querySelector('#ak-wse-depth');
        const probInp = body.querySelector('#ak-wse-prob');
        const logicSel = body.querySelector('#ak-wse-logic');
        const exRecCb = body.querySelector('#ak-wse-exrec');
        const prevRecCb = body.querySelector('#ak-wse-prevrec');
        const ignBudCb = body.querySelector('#ak-wse-ignbud');
        const contentTa = body.querySelector('#ak-wse-content');
        const lenTag = body.querySelector('#ak-wse-len-tag');

        for (const opt of POSITION_OPTIONS) {
            const o = document.createElement('option');
            o.value = String(opt.value);
            o.textContent = opt.label;
            if (Number(entry.position ?? 0) === opt.value) o.selected = true;
            posSel.appendChild(o);
        }
        for (const opt of LOGIC_OPTIONS) {
            const o = document.createElement('option');
            o.value = String(opt.value);
            o.textContent = opt.label;
            if (Number(entry.selectiveLogic ?? 0) === opt.value) o.selected = true;
            logicSel.appendChild(o);
        }

        commentInp.value = entry.comment || '';
        orderInp.value = String(entry.order ?? 100);
        enabledCb.checked = !entry.disable;
        constantCb.checked = Boolean(entry.constant);
        selectiveCb.checked = entry.selective !== false;
        keysInp.value = keyStr;
        secKeysInp.value = secKeyStr;
        depthInp.value = String(entry.depth ?? 4);
        probInp.value = String(entry.probability ?? 100);
        exRecCb.checked = Boolean(entry.excludeRecursion);
        prevRecCb.checked = Boolean(entry.preventRecursion);
        ignBudCb.checked = Boolean(entry.ignoreBudget);
        contentTa.value = contentStr;

        const onFieldChange = (debounced = true) => {
            entry.comment = commentInp.value;
            entry.order = Number.isFinite(Number(orderInp.value)) ? Number(orderInp.value) : 100;
            entry.disable = !enabledCb.checked;
            entry.constant = constantCb.checked;
            entry.selective = selectiveCb.checked;
            entry.key = splitKeywordsAndRegexes(keysInp.value);
            entry.keysecondary = splitKeywordsAndRegexes(secKeysInp.value);
            entry.position = Number(posSel.value) || 0;
            entry.depth = Math.max(0, Number(depthInp.value) || 0);
            const probVal = Math.min(100, Math.max(0, Number(probInp.value) || 0));
            entry.probability = probVal;
            entry.useProbability = probVal < 100;
            entry.selectiveLogic = Number(logicSel.value) || 0;
            entry.excludeRecursion = exRecCb.checked;
            entry.preventRecursion = prevRecCb.checked;
            entry.ignoreBudget = ignBudCb.checked;
            entry.content = contentTa.value;

            if (depthWrap) depthWrap.style.display = entry.position === world_info_position.atDepth ? '' : 'none';
            if (lenTag) lenTag.textContent = `${entry.content.length} 字 · ~${estimateEntryTokens(entry.content)} tok`;

            setDirty(true);
            saveWorldInfo(selectedBook, currentData, !debounced);
            if (!debounced) {
                reloadEditor(selectedBook, false);
                setDirty(false);
            }
            renderEntryList();
        };

        for (const el of [commentInp, orderInp, keysInp, secKeysInp, depthInp, probInp, contentTa]) {
            el.addEventListener('input', () => onFieldChange(true));
            el.addEventListener('blur', () => { if (dirty) void persistCurrentBook(true); });
        }
        for (const el of [enabledCb, constantCb, selectiveCb, posSel, logicSel, exRecCb, prevRecCb, ignBudCb]) {
            el.addEventListener('change', () => onFieldChange(false));
        }

        body.querySelector('#ak-wse-done-read')?.addEventListener('click', async () => {
            if (dirty) await persistCurrentBook(true).catch(() => {});
            viewMode = 'read';
            syncModeButtons();
            renderStage();
        });

        body.querySelector('#ak-wse-dup')?.addEventListener('click', async () => {
            const copy = duplicateWorldInfoEntry(currentData, entry.uid);
            if (copy) {
                selectedUid = copy.uid;
                await persistCurrentBook(true);
                renderEntryList();
                renderStage();
                window.toastr?.success?.('已复制为新条目');
            }
        });

        body.querySelector('#ak-wse-copy-book')?.addEventListener('click', () => {
            void transferEntriesToAnotherBook([entry.uid], { deleteOriginal: false });
        });

        body.querySelector('#ak-wse-move-book')?.addEventListener('click', () => {
            void transferEntriesToAnotherBook([entry.uid], { deleteOriginal: true });
        });

        body.querySelector('#ak-wse-del')?.addEventListener('click', async () => {
            const ok = await Popup.show.confirm('删除条目', `确定删除条目「${entry.comment || `#${entry.uid}`}」吗？`);
            if (!ok) return;
            await deleteWorldInfoEntry(currentData, entry.uid, { silent: true });
            checkedUids.delete(entry.uid);
            const remaining = filterAndSortWorldEntries(currentData.entries, { query: entrySearch, filter: entryFilter, sort: entrySort });
            selectedUid = remaining[0]?.uid ?? null;
            await persistCurrentBook(true);
            renderEntryList();
            renderStage();
            window.toastr?.info?.('已删除条目');
        });
    };

    const renderStage = () => {
        const body = root.querySelector('#ak-ws-editor-body');
        const head = root.querySelector('#ak-ws-editor-head');
        if (!body) return;
        syncModeButtons();

        if (loadingBook) {
            body.innerHTML = '<div class="ak-studio-empty">正在加载世界书内容…</div>';
            return;
        }
        if (viewMode === 'book') {
            renderFullBookReadView(body, head);
            return;
        }
        const entry = currentData?.entries && selectedUid !== null ? currentData.entries[selectedUid] : null;
        if (viewMode === 'edit') {
            renderEditView(body, head, entry);
        } else {
            renderReadSingleView(body, head, entry);
        }
    };

    const selectBook = async (name) => {
        if (dirty && selectedBook && currentData) {
            await persistCurrentBook(true).catch(() => {});
        }
        selectedBook = name;
        checkedUids.clear();
        selectedUid = null;
        loadingBook = true;
        renderBookList();
        renderEntryList();
        renderStage();

        try {
            const loaded = await loadWorldInfo(name);
            currentData = loaded && typeof loaded === 'object' ? loaded : { entries: {} };
            if (!currentData.entries || typeof currentData.entries !== 'object') currentData.entries = {};
            const list = filterAndSortWorldEntries(currentData.entries, { query: entrySearch, filter: entryFilter, sort: entrySort });
            selectedUid = list[0]?.uid ?? null;
            setDirty(false);
        } catch (err) {
            currentData = null;
            window.toastr?.error?.(`加载世界书失败：${err?.message || err}`);
        } finally {
            loadingBook = false;
            syncTopAndBindButtons();
            renderEntryList();
            renderStage();
        }
    };

    // Wire events
    root.querySelectorAll('[data-ws-scope]').forEach((tabBtn) => {
        tabBtn.addEventListener('click', () => {
            const nextScope = tabBtn.dataset.wsScope || 'standalone';
            if (activeScope === nextScope) return;
            activeScope = nextScope;
            renderBookList();
        });
    });

    root.querySelectorAll('[data-ws-mode]').forEach((modeBtn) => {
        modeBtn.addEventListener('click', async () => {
            const nextMode = modeBtn.dataset.wsMode || 'read';
            if (viewMode === nextMode) return;
            if (dirty && viewMode === 'edit') {
                await persistCurrentBook(true).catch(() => {});
            }
            viewMode = nextMode;
            syncModeButtons();
            renderStage();
        });
    });

    root.querySelectorAll('[data-ws-mstep]').forEach((b) => {
        b.addEventListener('click', () => setMobileStep(b.dataset.wsMstep || 'books'));
    });

    root.querySelector('#ak-ws-close-sheet')?.addEventListener('click', () => {
        void closeActiveStudio(true);
    });

    root.querySelector('#ak-ws-toggle-entry-tools')?.addEventListener('click', (ev) => {
        mobileEntryToolsOpen = !mobileEntryToolsOpen;
        root.classList.toggle('is-m-tools-open', mobileEntryToolsOpen);
        ev.currentTarget?.classList?.toggle('is-active', mobileEntryToolsOpen);
    });

    root.querySelector('#ak-ws-clear-legacy')?.addEventListener('click', () => {
        clearLegacyGlobalSelections();
        renderLegacyGlobalBanner();
        window.toastr?.success?.('已清空旧版全局世界书勾选，之后仅由角色世界书与当前对话挂载生效');
    });

    root.querySelector('#ak-ws-open-native')?.addEventListener('click', async () => {
        await closeActiveStudio(true);
        setTimeout(() => toggleNativeDrawer('WI-SP-button'), 60);
    });

    root.querySelector('#ak-ws-book-search')?.addEventListener('input', (e) => {
        bookSearch = e.target.value || '';
        renderBookList();
    });
    root.querySelector('#ak-ws-entry-search')?.addEventListener('input', (e) => {
        entrySearch = e.target.value || '';
        renderEntryList();
        if (viewMode === 'book') renderStage();
    });
    root.querySelector('#ak-ws-entry-filter')?.addEventListener('change', (e) => {
        entryFilter = e.target.value || 'all';
        renderEntryList();
        if (viewMode === 'book') renderStage();
    });
    root.querySelector('#ak-ws-entry-sort')?.addEventListener('change', (e) => {
        entrySort = e.target.value || 'order';
        renderEntryList();
        if (viewMode === 'book') renderStage();
    });

    root.querySelector('#ak-ws-save-now')?.addEventListener('click', async () => {
        await persistCurrentBook(true);
        window.toastr?.success?.(`世界书「${selectedBook}」已保存`);
    });

    root.querySelector('#ak-ws-new-entry')?.addEventListener('click', async () => {
        if (!selectedBook || !currentData) return;
        const created = createWorldInfoEntry(selectedBook, currentData);
        if (!created) return;
        created.comment = '新建设定条目';
        selectedUid = created.uid;
        viewMode = 'edit';
        if (isMobileViewport()) setMobileStep('read');
        await persistCurrentBook(true);
        renderEntryList();
        renderStage();
        root.querySelector('#ak-wse-comment')?.focus();
    });

    root.querySelector('#ak-ws-import-book')?.addEventListener('click', async () => {
        const files = await pickWorldFiles();
        if (files.length === 0) return;
        for (const f of files) {
            await importWorldInfo(f);
        }
        await updateWorldInfoList();
        const latestName = files[files.length - 1]?.name?.replace(/\.[^.]+$/, '');
        const books = getBooks();
        const hit = books.find((b) => b === latestName) || books[books.length - 1] || '';
        activeScope = 'standalone';
        if (hit) await selectBook(hit);
        else renderBookList();
    });

    root.querySelector('#ak-ws-new-book')?.addEventListener('click', async () => {
        const name = await Popup.show.input('新建世界书', '输入新世界书名称：', '');
        const clean = String(name || '').trim();
        if (!clean) return;
        const ok = await createNewWorldInfo(clean, { interactive: false });
        if (ok) {
            await updateWorldInfoList();
            activeScope = 'standalone';
            await selectBook(clean);
            window.toastr?.success?.(`已创建世界书「${clean}」`);
        }
    });

    root.querySelector('#ak-ws-bind-primary')?.addEventListener('click', () => {
        if (selectedBook) void togglePrimaryBind(selectedBook);
    });
    root.querySelector('#ak-ws-bind-aux')?.addEventListener('click', () => {
        if (selectedBook) toggleAuxBind(selectedBook);
    });
    root.querySelector('#ak-ws-bind-chat')?.addEventListener('click', () => {
        if (selectedBook) void toggleChatBind(selectedBook);
    });

    root.querySelector('#ak-ws-export-book')?.addEventListener('click', () => {
        if (!selectedBook || !currentData) return;
        downloadJson(`${selectedBook}.json`, currentData);
        window.toastr?.success?.(`已导出世界书「${selectedBook}.json」`);
    });

    root.querySelector('#ak-ws-del-book')?.addEventListener('click', async () => {
        if (!selectedBook) return;
        const ok = await Popup.show.confirm('删除世界书', `确定永久删除世界书「${selectedBook}」吗？此操作无法撤销。`);
        if (!ok) return;
        const removedName = selectedBook;
        const done = await deleteWorldInfo(removedName);
        if (done) {
            await updateWorldInfoList();
            const books = getBooks();
            selectedBook = books[0] || '';
            currentData = null;
            selectedUid = null;
            checkedUids.clear();
            if (selectedBook) await selectBook(selectedBook);
            else {
                renderBookList();
                renderEntryList();
                renderStage();
            }
            window.toastr?.info?.(`已删除世界书「${removedName}」`);
        }
    });

    root.querySelector('#ak-ws-sel-all')?.addEventListener('click', () => {
        const visible = filterAndSortWorldEntries(currentData?.entries, { query: entrySearch, filter: entryFilter, sort: entrySort });
        const allPicked = visible.length > 0 && visible.every((e) => checkedUids.has(e.uid));
        if (allPicked) visible.forEach((e) => checkedUids.delete(e.uid));
        else visible.forEach((e) => checkedUids.add(e.uid));
        renderEntryList();
    });

    root.querySelector('#ak-ws-batch-bar')?.addEventListener('click', async (ev) => {
        const btn = ev.target instanceof Element ? ev.target.closest('button[data-ws-batch]') : null;
        if (!btn || !currentData || checkedUids.size === 0) return;
        const act = btn.dataset.wsBatch;
        const uids = Array.from(checkedUids);

        if (act === 'copy-to') {
            await transferEntriesToAnotherBook(uids, { deleteOriginal: false });
            return;
        }
        if (act === 'move-to') {
            await transferEntriesToAnotherBook(uids, { deleteOriginal: true });
            return;
        }

        if (act === 'delete') {
            const ok = await Popup.show.confirm('批量删除条目', `确定删除已勾选的 ${uids.length} 条世界书条目吗？`);
            if (!ok) return;
            for (const uid of uids) {
                await deleteWorldInfoEntry(currentData, uid, { silent: true });
                checkedUids.delete(uid);
            }
            if (!currentData.entries[selectedUid]) {
                const rem = filterAndSortWorldEntries(currentData.entries, { query: entrySearch, filter: entryFilter, sort: entrySort });
                selectedUid = rem[0]?.uid ?? null;
            }
        } else {
            for (const uid of uids) {
                const e = currentData.entries[uid];
                if (!e) continue;
                if (act === 'enable') e.disable = false;
                else if (act === 'disable') e.disable = true;
                else if (act === 'constant') e.constant = true;
                else if (act === 'selective') { e.constant = false; e.vectorized = false; }
            }
        }
        await persistCurrentBook(true);
        renderEntryList();
        renderStage();
        window.toastr?.success?.(`已批量处理 ${uids.length} 条条目`);
    });

    setMobileStep(mobileStep);
    renderLegacyGlobalBanner();
    renderBookList();
    if (selectedBook) {
        void selectBook(selectedBook);
    } else {
        renderEntryList();
        renderStage();
    }

    await presentStudio({
        id: 'worldbook',
        root,
        okButton: '保存并关闭',
        onClosing: async () => {
            if (dirty && selectedBook && currentData) {
                await persistCurrentBook(true).catch(() => {});
            }
            return true;
        },
    });
}
