import { getContext } from '../../../../extensions.js';
import { getAuthHeadersJson } from './constants.js';
import { closeAllDrawers, closePopovers, toggleNativeDrawer } from './shell-controls.js';
import { launchChatManagerStudio } from './page-simplifier.js';

let qsSearchQuery = '';

function renderCharacterChips(pop) {
    const charWrap = pop.querySelector('#ak-qs-chars');
    if (!charWrap) return;

    const ctx = getContext();
    const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
    const activeChid = ctx?.characterId !== undefined && ctx?.characterId !== null ? Number(ctx.characterId) : -1;
    const q = qsSearchQuery.trim().toLowerCase();

    const ranked = chars
        .map((c, idx) => ({ c, idx, ts: Number(c?.date_last_chat || c?.date_added || 0) }))
        .filter((x) => x.c && x.c.name && (!q || String(x.c.name).toLowerCase().includes(q)))
        .sort((a, b) => b.ts - a.ts)
        .slice(0, q ? 12 : 8);

    charWrap.innerHTML = '';
    if (ranked.length === 0) {
        charWrap.innerHTML = `<div class="ak-hp-empty">${q ? '未找到匹配角色' : '暂无角色卡'}</div>`;
        return;
    }
    const frag = document.createDocumentFragment();
    for (const { c, idx } of ranked) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ak-qs-chip ${idx === activeChid ? 'is-active' : ''}`;
        btn.textContent = c.name;
        btn.title = c.name;
        btn.addEventListener('click', () => {
            closePopovers();
            void ctx.selectCharacterById?.(String(idx), { switchMenu: false });
        });
        frag.appendChild(btn);
    }
    charWrap.appendChild(frag);
}

function syncQuickPresetSelector(pop) {
    const sel = pop.querySelector('#ak-qs-preset-select');
    const nativeSel = document.getElementById('settings_preset_openai');
    if (!sel) return;
    if (!nativeSel || !nativeSel.options || nativeSel.options.length === 0) {
        sel.innerHTML = '<option value="">未检测到 OpenAI 预设</option>';
        sel.disabled = true;
        return;
    }
    sel.disabled = false;
    sel.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const opt of Array.from(nativeSel.options)) {
        const copy = document.createElement('option');
        copy.value = opt.value;
        copy.textContent = opt.textContent;
        if (opt.value === nativeSel.value) copy.selected = true;
        frag.appendChild(copy);
    }
    sel.appendChild(frag);
}

/** Lazily mounts the Quick Character, Preset & Chat Switcher popover on first open. */
export function ensureQuickSwitcherPopover() {
    let qs = document.getElementById('ak-quick-switcher-popover');
    if (qs) return qs;
    qs = document.createElement('div');
    qs.id = 'ak-quick-switcher-popover';
    qs.className = 'ak-float-popover';
    qs.innerHTML = `
        <div class="ak-hp-head">
            <div>
                <div class="ak-hp-title">快捷切换 · 角色 / 预设 / 存档</div>
                <div class="ak-hp-sub">QUICK SWITCH // 1-CLICK JUMP</div>
            </div>
            <button type="button" class="ak-we-tool-btn" id="ak-qs-open-all-chars">全部角色</button>
        </div>
        <div class="ak-hp-body">
            <div>
                <div class="ak-hp-group-label">当前对话预设（秒切 / 一键换件）</div>
                <div class="ak-qs-preset-row">
                    <select id="ak-qs-preset-select" class="text_pole ak-qc-input" title="直接切换当前 OpenAI 聊天预设"></select>
                    <button type="button" class="ak-we-tool-btn" id="ak-qs-open-stitcher" title="打开内置预设切片与缝合工坊">✂️ 缝合</button>
                </div>
            </div>
            <div>
                <div class="ak-hp-group-label">最近聊过的角色（支持名称秒搜）</div>
                <input id="ak-qs-char-search" class="text_pole ak-qc-input" type="text" placeholder="输几个字秒搜角色卡…" style="width:100%;margin-bottom:6px;">
                <div class="ak-qs-chip-grid" id="ak-qs-chars"></div>
            </div>
            <div>
                <div class="ak-hp-group-label" style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                    <span id="ak-qs-chats-title">当前角色历史存档</span>
                    <button type="button" class="ak-we-tool-btn" id="ak-qs-open-chat-mgr" style="padding:1px 7px;font-size:10.5px;" title="打开批量清理测试对话与角色卡管理台">管理 / 批量删</button>
                </div>
                <div class="ak-hp-list" id="ak-qs-chats"></div>
            </div>
        </div>
    `;
    document.body.appendChild(qs);
    qs.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    qs.addEventListener('mousedown', (e) => e.stopPropagation());
    qs.querySelector('#ak-qs-open-all-chars')?.addEventListener('click', () => {
        closePopovers();
        toggleNativeDrawer('rightNavHolder');
    });
    qs.querySelector('#ak-qs-char-search')?.addEventListener('input', (e) => {
        qsSearchQuery = e.target.value || '';
        renderCharacterChips(qs);
    });
    qs.querySelector('#ak-qs-preset-select')?.addEventListener('change', (e) => {
        const nativeSel = document.getElementById('settings_preset_openai');
        if (!nativeSel) return;
        nativeSel.value = e.target.value;
        nativeSel.dispatchEvent(new Event('change', { bubbles: true }));
        const chosenText = e.target.selectedOptions?.[0]?.textContent || '';
        if (chosenText) window.toastr?.success?.(`已切换预设：${chosenText}`);
    });
    qs.querySelector('#ak-qs-open-stitcher')?.addEventListener('click', () => {
        closePopovers();
        if (window.PresetStitcher?.open) {
            void window.PresetStitcher.open('wizard');
        } else {
            toggleNativeDrawer('ai-config-button');
        }
    });
    qs.querySelector('#ak-qs-open-chat-mgr')?.addEventListener('click', () => {
        closePopovers();
        closeAllDrawers();
        void launchChatManagerStudio(getContext()?.characterId ?? null);
    });
    return qs;
}

export async function renderQuickSwitcherPopover() {
    const pop = document.getElementById('ak-quick-switcher-popover');
    if (!pop) return;
    const chatWrap = pop.querySelector('#ak-qs-chats');
    const chatTitle = pop.querySelector('#ak-qs-chats-title');
    if (!chatWrap) return;

    syncQuickPresetSelector(pop);
    renderCharacterChips(pop);

    const ctx = getContext();
    const chars = Array.isArray(ctx?.characters) ? ctx.characters : [];
    const activeChid = ctx?.characterId !== undefined && ctx?.characterId !== null ? Number(ctx.characterId) : -1;
    const activeChar = activeChid >= 0 ? chars[activeChid] : null;
    if (!activeChar || !activeChar.avatar) {
        if (chatTitle) chatTitle.textContent = '当前角色历史存档';
        chatWrap.innerHTML = '<div class="ak-hp-empty">先选择一张角色卡，即可一键切历史存档</div>';
        return;
    }

    if (chatTitle) chatTitle.textContent = `${activeChar.name} · 历史存档`;
    chatWrap.innerHTML = '<div class="ak-hp-empty">正在读取存档…</div>';

    try {
        const res = await fetch('/api/characters/chats', {
            method: 'POST',
            headers: getAuthHeadersJson(),
            body: JSON.stringify({ avatar_url: activeChar.avatar, simple: false }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const list = await res.json();
        if (!pop.classList.contains('is-open')) return;
        const arr = Array.isArray(list) ? list : [];
        arr.sort((a, b) => new Date(b.last_mes || 0).getTime() - new Date(a.last_mes || 0).getTime());

        chatWrap.innerHTML = '';
        if (arr.length === 0) {
            chatWrap.innerHTML = '<div class="ak-hp-empty">暂无保存的历史存档</div>';
            return;
        }
        const currentChatId = String(ctx.chatId || activeChar.chat || '');
        const frag = document.createDocumentFragment();
        for (const item of arr.slice(0, 12)) {
            const fileId = String(item.file_id || String(item.file_name || '').replace(/\.jsonl$/i, ''));
            const isCur = fileId === currentChatId;
            const row = document.createElement('button');
            row.type = 'button';
            row.className = `ak-hp-btn ak-qs-chat-row ${isCur ? 'is-active' : ''}`;
            row.innerHTML = '<span class="ak-qs-chat-name"></span><small></small>';
            row.querySelector('.ak-qs-chat-name').textContent = fileId;
            row.querySelector('small').textContent = `${item.chat_items ?? 0} 层${isCur ? ' · 当前' : ''}`;
            row.title = item.mes ? String(item.mes).slice(0, 160) : fileId;
            row.addEventListener('click', () => {
                closePopovers();
                if (!isCur) void ctx.openCharacterChat?.(fileId);
            });
            frag.appendChild(row);
        }
        chatWrap.appendChild(frag);
    } catch {
        chatWrap.innerHTML = '<div class="ak-hp-empty">存档读取失败</div>';
    }
}

export function openQuickSwitcherPopover() {
    const pop = ensureQuickSwitcherPopover();
    const wasOpen = pop.classList.contains('is-open');
    closePopovers();
    if (!wasOpen) {
        qsSearchQuery = '';
        const input = pop.querySelector('#ak-qs-char-search');
        if (input) input.value = '';
        pop.classList.add('is-open');
        void renderQuickSwitcherPopover();
    }
}
