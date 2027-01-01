import { getContext } from '../../../../extensions.js';
import { getSettings, saveSettings, syncControls } from './settings.js';
import { closeAllDrawers, toggleNativeDrawer } from './shell-controls.js';
import { initCharGroupsFeature, openSingleCharGroupPicker } from './char-groups.js';

let chatCharMgrPromise = null;
let worldStudioPromise = null;
let dataSyncPromise = null;
let presetStudioPromise = null;

export async function launchChatManagerStudio(charIdx = null) {
    if (!chatCharMgrPromise) chatCharMgrPromise = import('./chat-char-manager.js');
    const mod = await chatCharMgrPromise;
    return mod.openChatManagerStudio(charIdx);
}

export async function launchWorldbookStudio(bookName = null) {
    if (!worldStudioPromise) worldStudioPromise = import('./worldbook-studio.js');
    const mod = await worldStudioPromise;
    return mod.openWorldbookStudio(bookName);
}

export async function launchDataSyncStudio() {
    if (!dataSyncPromise) dataSyncPromise = import('./data-sync-studio.js');
    const mod = await dataSyncPromise;
    return mod.openDataSyncStudio();
}

export async function launchPresetModularStudio() {
    if (!presetStudioPromise) presetStudioPromise = import('./preset-modular-studio.js');
    const mod = await presetStudioPromise;
    return mod.openPresetModularStudio();
}

async function runQuickImportCharacters() {
    if (!chatCharMgrPromise) chatCharMgrPromise = import('./chat-char-manager.js');
    const mod = await chatCharMgrPromise;
    return mod.quickImportCharacters();
}

async function runQuickReplaceCurrentChar() {
    const ctx = getContext();
    const chid = ctx?.characterId !== undefined && ctx?.characterId !== null ? Number(ctx.characterId) : -1;
    const ch = chid >= 0 ? ctx?.characters?.[chid] : null;
    if (!ch?.avatar) {
        window.toastr?.warning?.('请先打开一张角色卡');
        return;
    }
    if (!chatCharMgrPromise) chatCharMgrPromise = import('./chat-char-manager.js');
    const mod = await chatCharMgrPromise;
    return mod.quickReplaceCharacter(ch.avatar);
}

async function runQuickDeleteCurrentChar() {
    const ctx = getContext();
    const chid = ctx?.characterId !== undefined && ctx?.characterId !== null ? Number(ctx.characterId) : -1;
    const ch = chid >= 0 ? ctx?.characters?.[chid] : null;
    if (!ch?.avatar) {
        window.toastr?.warning?.('请先打开一张角色卡');
        return;
    }
    if (!chatCharMgrPromise) chatCharMgrPromise = import('./chat-char-manager.js');
    const mod = await chatCharMgrPromise;
    return mod.quickDeleteCharacter(ch.avatar, ch.name, { deleteChats: true });
}

/**
 * Pure helper to classify direct children inside #openai_settings so core controls
 * stay visible in simplified mode while rare/expert blocks collapse cleanly.
 */
export function isCoreOpenAISettingsBlock(el) {
    if (!el || typeof el.querySelector !== 'function') return false;
    return Boolean(
        el.querySelector(
            '#oai_max_context_unlocked, #stream_toggle, #openai_max_context, #openai_max_tokens, #temp_openai, #openai_show_thoughts, #openai_reasoning_effort, #completion_prompt_manager, #settings_preset_openai',
        ),
    );
}

/**
 * Apply simplified page classes & character shelf view mode to <body>.
 */
export function applyPageSimplifierClasses(cfg) {
    const body = document.body;
    if (!body) return;
    const simplified = cfg.simplifyPages !== false;
    const shelfView = ['grid', 'compact', 'native'].includes(cfg.charShelfView) ? cfg.charShelfView : 'grid';
    body.classList.toggle('ak-simplify-pages', simplified);
    body.dataset.akCharView = shelfView;

    // Sync view/mode toggle pills if mounted
    document.querySelectorAll('[data-ak-shelf-view]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.akShelfView === shelfView);
    });
    document.querySelectorAll('[data-ak-simplify-toggle]').forEach((btn) => {
        btn.classList.toggle('is-active', !simplified);
        const span = btn.querySelector('span');
        if (span) span.textContent = simplified ? '展开完整原版项' : '回到简洁模式';
    });
}

function setSortOption(field, order) {
    const sortSel = document.getElementById('character_sort_order');
    if (!sortSel) return false;
    const opt = Array.from(sortSel.options || []).find(
        (o) => o.dataset.field === field && (!order || o.dataset.order === order),
    );
    if (!opt) return false;
    sortSel.value = opt.value;
    sortSel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
}

function triggerSearchInput(inputId, value) {
    const inp = document.getElementById(inputId);
    if (!inp) return;
    inp.value = value;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
}

function createQuickStrip({ id, title, badge, buttons = [] }) {
    const bar = document.createElement('div');
    bar.id = id;
    bar.className = 'ak-page-strip';

    const left = document.createElement('div');
    left.className = 'ak-page-strip-head';
    left.innerHTML = `<span class="ak-strip-badge"></span><strong class="ak-strip-title"></strong>`;
    left.querySelector('.ak-strip-badge').textContent = badge;
    left.querySelector('.ak-strip-title').textContent = title;

    const actions = document.createElement('div');
    actions.className = 'ak-page-strip-actions';
    for (const def of buttons) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `ak-strip-btn ${def.primary ? 'is-primary' : ''} ${def.active ? 'is-active' : ''}`.trim();
        if (def.title) btn.title = def.title;
        if (def.dataset) {
            for (const [k, v] of Object.entries(def.dataset)) btn.dataset[k] = v;
        }
        btn.innerHTML = `${def.icon ? `<i class="${def.icon}"></i>` : ''}<span></span>`;
        btn.querySelector('span').textContent = def.label;
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            def.onClick?.(btn);
        });
        actions.appendChild(btn);
    }

    bar.appendChild(left);
    bar.appendChild(actions);
    return bar;
}

function makeSimplifyToggleDef(applyState) {
    return {
        label: getSettings().simplifyPages !== false ? '展开完整原版项' : '回到简洁模式',
        icon: 'fa-solid fa-sliders',
        title: '在精简懒人模式与 SillyTavern 完整原版全部选项之间无损切换',
        dataset: { akSimplifyToggle: '1' },
        onClick: () => {
            const cfg = getSettings();
            cfg.simplifyPages = !(cfg.simplifyPages !== false);
            applyState();
            syncControls();
            saveSettings();
        },
    };
}

/**
 * 1. Character Cabinet ("角色卡书柜"):
 *    Adds a clean top control strip (Grid / Compact / Native view, Recent / Favorites / All quick filter,
 *    1-click Import & New Character) without altering SillyTavern's native character list DOM or events.
 */
function enhanceCharacterShelf(applyState) {
    const fixedTop = document.getElementById('charListFixedTop');
    if (!fixedTop || document.getElementById('ak-char-shelf-bar')) return;

    const bar = document.createElement('div');
    bar.id = 'ak-char-shelf-bar';
    bar.className = 'ak-shelf-bar';
    bar.innerHTML = `
        <div class="ak-shelf-row">
            <div class="ak-shelf-brand">
                <span class="ak-strip-badge">SHELF</span>
                <strong>角色卡书柜</strong>
            </div>
            <div class="ak-shelf-seg" title="切换角色书柜排版视图">
                <button type="button" data-ak-shelf-view="grid" title="精简大图双列/三列书柜"><i class="fa-solid fa-grip"></i><span>书柜</span></button>
                <button type="button" data-ak-shelf-view="compact" title="极简紧凑单行列表（角色多时最快）"><i class="fa-solid fa-bars"></i><span>紧凑</span></button>
                <button type="button" data-ak-shelf-view="native" title="保留酒馆原生详情卡片"><i class="fa-solid fa-list"></i><span>原版</span></button>
            </div>
        </div>
        <div class="ak-shelf-row ak-shelf-tools">
            <div class="ak-shelf-quick-filters">
                <button type="button" class="ak-strip-btn" data-ak-char-sort="recent" title="按最近聊天排序">最近聊过</button>
                <button type="button" class="ak-strip-btn" data-ak-char-sort="fav" title="收藏角色优先置顶">收藏置顶</button>
                <button type="button" class="ak-strip-btn" data-ak-char-sort="newest" title="按最新导入排序">最新导入</button>
                <button type="button" class="ak-strip-btn" data-ak-char-sort="az" title="按名称 A-Z 排序">名称</button>
            </div>
            <div class="ak-shelf-actions">
                <button type="button" class="ak-strip-btn is-primary" id="ak-shelf-import" title="支持多选一键导入 PNG / JSON / CharX 角色卡">
                    <i class="fa-solid fa-file-import"></i><span>导入卡</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-shelf-chat-mgr" title="打开角色卡与对话测试管理台（一键批量清测试对话 / 覆盖更新角色卡 / 删除角色）">
                    <i class="fa-solid fa-comments"></i><span>对话/卡管理</span>
                </button>
                <button type="button" class="ak-strip-btn" id="ak-shelf-create" title="新建一张空白角色卡">
                    <i class="fa-solid fa-user-plus"></i><span>新建</span>
                </button>
                <button type="button" class="ak-strip-btn" data-ak-simplify-toggle="1" title="切换精简书柜或显示全部原版标签与工具">
                    <i class="fa-solid fa-sliders"></i><span>展开完整原版项</span>
                </button>
            </div>
        </div>
    `;

    fixedTop.prepend(bar);

    bar.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('button') : null;
        if (!btn) return;
        e.stopPropagation();

        if (btn.dataset.akShelfView) {
            const cfg = getSettings();
            cfg.charShelfView = btn.dataset.akShelfView;
            applyState();
            syncControls();
            saveSettings();
            return;
        }
        if (btn.dataset.akCharSort) {
            bar.querySelectorAll('[data-ak-char-sort]').forEach((b) => b.classList.toggle('is-active', b === btn));
            const mode = btn.dataset.akCharSort;
            if (mode === 'recent') setSortOption('date_last_chat', 'desc');
            else if (mode === 'fav') setSortOption('fav', 'desc');
            else if (mode === 'newest') setSortOption('create_date', 'desc');
            else if (mode === 'az') setSortOption('name', 'asc');
            return;
        }
        if (btn.id === 'ak-shelf-import') {
            void runQuickImportCharacters();
            return;
        }
        if (btn.id === 'ak-shelf-chat-mgr') {
            closeAllDrawers();
            void launchChatManagerStudio();
            return;
        }
        if (btn.id === 'ak-shelf-create') {
            document.getElementById('rm_button_create')?.click();
            return;
        }
        if (btn.dataset.akSimplifyToggle) {
            const cfg = getSettings();
            cfg.simplifyPages = !(cfg.simplifyPages !== false);
            applyState();
            syncControls();
            saveSettings();
        }
    });

    // Make sure search bar is always visible in simplified shelf mode
    const searchForm = document.getElementById('form_character_search_form');
    if (searchForm) searchForm.classList.add('ak-shelf-search-always');

    // Also add a clean top strip inside character detail/edit view (#rm_ch_create_block)
    // so users can return to the character shelf in 1 click without hunting for the tiny icon
    const editBlock = document.getElementById('rm_ch_create_block');
    if (editBlock && !document.getElementById('ak-char-detail-strip')) {
        const detailStrip = createQuickStrip({
            id: 'ak-char-detail-strip',
            badge: 'CHAR',
            title: '角色详情与资料',
            buttons: [
                {
                    label: '返回角色书柜',
                    icon: 'fa-solid fa-arrow-left',
                    primary: true,
                    onClick: () => document.getElementById('rm_button_characters')?.click(),
                },
                {
                    label: '管理此卡对话',
                    icon: 'fa-solid fa-comments',
                    title: '批量清理测试对话、新开测试档、改名与导出',
                    onClick: () => {
                        closeAllDrawers();
                        const chid = getContext()?.characterId;
                        void launchChatManagerStudio(chid ?? null);
                    },
                },
                {
                    label: '覆盖更新此卡',
                    icon: 'fa-solid fa-arrows-rotate',
                    title: '选择新版角色卡文件原地覆盖更新，完整保留全部聊天存档',
                    onClick: () => void runQuickReplaceCurrentChar(),
                },
                {
                    label: '删除此卡',
                    icon: 'fa-solid fa-trash-can',
                    title: '一键删除当前角色卡',
                    onClick: () => void runQuickDeleteCurrentChar(),
                },
                {
                    label: '设分组',
                    icon: 'fa-solid fa-folder-tree',
                    title: '为当前角色卡设置或切换自定义分组',
                    dataset: { akCharGroupBtn: '1' },
                    onClick: () => void openSingleCharGroupPicker(),
                },
                {
                    label: '角色世界书',
                    icon: 'fa-solid fa-globe',
                    onClick: () => {
                        closeAllDrawers();
                        const ctx = getContext();
                        const chid = ctx?.characterId !== undefined && ctx?.characterId !== null ? Number(ctx.characterId) : -1;
                        const ch = chid >= 0 ? ctx?.characters?.[chid] : null;
                        const bound = ch?.data?.extensions?.world || ch?.data?.character_book?.name || null;
                        void launchWorldbookStudio(bound);
                    },
                },
                makeSimplifyToggleDef(applyState),
            ],
        });
        editBlock.prepend(detailStrip);
    }
}

/**
 * 2. Presets & Sampling Drawer (#left-nav-panel):
 *    Tags non-core expert blocks inside #openai_settings so simplified mode shows only
 *    Preset Picker + Prompt Manager + Context/MaxTokens/Temp/Reasoning, with 1-click full expand
 *    and direct launch into Preset Stitcher.
 */
function enhancePresetsDrawer(applyState) {
    const panel = document.getElementById('left-nav-panel');
    if (!panel || document.getElementById('ak-presets-strip')) return;

    // Tag non-core expert blocks inside #range_block_openai (21 sampling/cost controls)
    // and inside #openai_settings (which wraps 14 option blocks in its first inner <div>)
    const tagExpertChildren = (container) => {
        if (!container) return;
        Array.from(container.children).forEach((child) => {
            if (!isCoreOpenAISettingsBlock(child)) {
                child.classList.add('ak-expert-block');
            }
        });
    };

    tagExpertChildren(document.getElementById('range_block_openai'));
    const oaiSettings = document.getElementById('openai_settings');
    if (oaiSettings) {
        Array.from(oaiSettings.children).forEach((child) => {
            // The first child is an unclassed wrapper <div> containing 14 distinct setting blocks
            if (!child.id && !child.className && child.children.length > 3) {
                tagExpertChildren(child);
            } else if (!isCoreOpenAISettingsBlock(child)) {
                child.classList.add('ak-expert-block');
            }
        });
    }

    const strip = createQuickStrip({
        id: 'ak-presets-strip',
        badge: 'PRESET',
        title: '预设与核心参数',
        buttons: [
            {
                label: '模块化预设工作台',
                icon: 'fa-solid fa-cubes',
                primary: true,
                title: '把上百条繁杂预设条目合并成清晰的功能大模块与单选胶囊组',
                onClick: () => {
                    closeAllDrawers();
                    void launchPresetModularStudio();
                },
            },
            {
                label: '打开缝合工坊',
                icon: 'fa-solid fa-scissors',
                title: '打开内置预设切片与缝合工坊（一键换文风/思维链/状态栏）',
                onClick: () => {
                    closeAllDrawers();
                    if (window.PresetStitcher?.open) void window.PresetStitcher.open('wizard');
                },
            },
            {
                label: '直达提示词列表',
                icon: 'fa-solid fa-list-check',
                onClick: () => {
                    document.getElementById('completion_prompt_manager')?.scrollIntoView({ behavior: 'auto', block: 'start' });
                },
            },
            makeSimplifyToggleDef(applyState),
        ],
    });

    const scrollInner = panel.querySelector('.scrollableInner');
    if (scrollInner) scrollInner.prepend(strip);
    else panel.prepend(strip);
}

/**
 * 3. API Connections Drawer (#rm_api_block):
 *    Adds a top lazy strip with 1-click Built-in Proxy Hub jump + 1-click Connect + Simplify toggle.
 */
function enhanceApiDrawer(applyState, hooks) {
    const panel = document.getElementById('rm_api_block');
    if (!panel || document.getElementById('ak-api-strip')) return;

    // Keep only the most common Chat Completion sources at top visually; no options deleted
    const panelStrip = createQuickStrip({
        id: 'ak-api-strip',
        badge: 'API',
        title: '模型直连与反代',
        buttons: [
            {
                label: '内置反代一键启填',
                icon: 'fa-solid fa-server',
                primary: true,
                title: '打开内置 Robin / AutoClaw 反代面板，自动启动并填入接口地址',
                onClick: () => {
                    closeAllDrawers();
                    hooks?.openProxyPopover?.();
                },
            },
            {
                label: '切到自定义反代',
                icon: 'fa-solid fa-plug',
                title: '一键切到 Chat Completion + Custom (OpenAI兼容)',
                onClick: () => {
                    const mainApi = document.getElementById('main_api');
                    if (mainApi && mainApi.value !== 'openai') {
                        mainApi.value = 'openai';
                        mainApi.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                    const srcSel = document.getElementById('chat_completion_source');
                    if (srcSel && srcSel.value !== 'custom') {
                        srcSel.value = 'custom';
                        srcSel.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                    document.getElementById('custom_api_url_text')?.focus();
                },
            },
            {
                label: '立即连接',
                icon: 'fa-solid fa-bolt',
                onClick: () => {
                    document.getElementById('api_button_openai')?.click();
                },
            },
            makeSimplifyToggleDef(applyState),
        ],
    });
    panel.prepend(panelStrip);
}

/**
 * 4. World Info / Lorebooks Drawer (#WorldInfo):
 *    Adds a clean top action strip (Import / Create / Expand or Collapse entries / Simplify toggle).
 */
function enhanceWorldInfoDrawer(applyState) {
    const panel = document.getElementById('WorldInfo');
    if (!panel || document.getElementById('ak-wi-strip')) return;

    const strip = createQuickStrip({
        id: 'ak-wi-strip',
        badge: 'LORE',
        title: '世界书书架',
        buttons: [
            {
                label: '打开独立世界书工坊',
                icon: 'fa-solid fa-book-open',
                primary: true,
                title: '三栏极净独立界面：高效搜书、批量开关蓝/绿灯、大框编辑条目',
                onClick: () => {
                    closeAllDrawers();
                    const curSel = document.getElementById('world_editor_select');
                    const curName = curSel?.selectedOptions?.[0]?.textContent || null;
                    const validName = curName && !curName.startsWith('---') ? curName : null;
                    void launchWorldbookStudio(validName);
                },
            },
            {
                label: '导入世界书',
                icon: 'fa-solid fa-file-import',
                onClick: () => document.getElementById('world_import_button')?.click(),
            },
            {
                label: '新建世界书',
                icon: 'fa-solid fa-plus',
                onClick: () => document.getElementById('world_create_button')?.click(),
            },
            {
                label: '收起全部条目',
                icon: 'fa-solid fa-compress',
                onClick: () => document.getElementById('CloseAllWIEntries')?.click(),
            },
            makeSimplifyToggleDef(applyState),
        ],
    });
    panel.prepend(strip);
}

/**
 * 5. Persona Management Drawer (#PersonaManagement):
 *    Adds a compact top strip (New Persona / Backup / Simplify toggle).
 */
function enhancePersonaDrawer(applyState) {
    const panel = document.getElementById('PersonaManagement');
    if (!panel || document.getElementById('ak-persona-strip')) return;

    const strip = createQuickStrip({
        id: 'ak-persona-strip',
        badge: 'USER',
        title: '我的人设卡',
        buttons: [
            {
                label: '新建人设',
                icon: 'fa-solid fa-user-plus',
                primary: true,
                onClick: () => document.getElementById('create_dummy_persona')?.click(),
            },
            {
                label: '备份全部',
                icon: 'fa-solid fa-file-export',
                onClick: () => document.getElementById('personas_backup')?.click(),
            },
            makeSimplifyToggleDef(applyState),
        ],
    });
    panel.prepend(strip);
}

/**
 * 6. Extensions Drawer (#rm_extensions_block):
 *    Adds a live instant filter bar so users don't have to hunt through 20+ extension accordions,
 *    plus 1-click jump to PRTS Settings & Preset Stitcher.
 */
function enhanceExtensionsDrawer(applyState) {
    const panel = document.getElementById('rm_extensions_block');
    if (!panel || document.getElementById('ak-ext-strip')) return;

    const strip = createQuickStrip({
        id: 'ak-ext-strip',
        badge: 'EXT',
        title: '扩展与内置工具',
        buttons: [
            {
                label: '预设缝合工坊',
                icon: 'fa-solid fa-scissors',
                primary: true,
                onClick: () => {
                    closeAllDrawers();
                    if (window.PresetStitcher?.open) void window.PresetStitcher.open('wizard');
                },
            },
            {
                label: '安装扩展',
                icon: 'fa-solid fa-cloud-arrow-down',
                onClick: () => document.getElementById('third_party_extension_button')?.click(),
            },
            makeSimplifyToggleDef(applyState),
        ],
    });

    const filterRow = document.createElement('div');
    filterRow.className = 'ak-ext-filter-row';
    filterRow.innerHTML = `<input id="ak-ext-quick-search" type="search" class="text_pole" placeholder="输入关键词秒搜扩展面板（如 正则 / 预设 / PRTS / 酒馆助手 / 局域网）…">`;
    filterRow.querySelector('#ak-ext-quick-search')?.addEventListener('input', (e) => {
        const q = String(e.target.value || '').trim().toLowerCase();
        const hosts = [
            document.getElementById('extensions_settings'),
            document.getElementById('extensions_settings2'),
        ].filter(Boolean);
        for (const host of hosts) {
            Array.from(host.children).forEach((node) => {
                if (!(node instanceof HTMLElement)) return;
                if (!q) {
                    node.style.display = '';
                    return;
                }
                const headerText = (node.querySelector('.inline-drawer-header, b, h3, h4')?.textContent || node.textContent || '').toLowerCase();
                node.style.display = headerText.includes(q) ? '' : 'none';
            });
        }
    });

    panel.prepend(filterRow);
    panel.prepend(strip);
}

/**
 * 7. User Settings & Advanced Formatting Drawers:
 *    Adds clean top strips + 1-click switch to PRTS Reading/Theme controls.
 */
function enhanceOtherDrawers(applyState) {
    const userPanel = document.getElementById('user-settings-block');
    if (userPanel && !document.getElementById('ak-userset-strip')) {
        const strip = createQuickStrip({
            id: 'ak-userset-strip',
            badge: 'UI',
            title: '界面与偏好设置',
            buttons: [
                {
                    label: '搜设置项',
                    icon: 'fa-solid fa-magnifying-glass',
                    primary: true,
                    onClick: () => {
                        const searchEl = document.getElementById('settingsSearch');
                        searchEl?.focus();
                        searchEl?.scrollIntoView({ behavior: 'auto', block: 'center' });
                    },
                },
                makeSimplifyToggleDef(applyState),
            ],
        });
        userPanel.prepend(strip);
    }

    const afPanel = document.getElementById('AdvancedFormatting');
    if (afPanel && !document.getElementById('ak-af-strip')) {
        const strip = createQuickStrip({
            id: 'ak-af-strip',
            badge: 'FMT',
            title: '高级文本格式化',
            buttons: [
                {
                    label: '回到预设与缝合',
                    icon: 'fa-solid fa-sliders',
                    primary: true,
                    onClick: () => toggleNativeDrawer('ai-config-button'),
                },
                makeSimplifyToggleDef(applyState),
            ],
        });
        afPanel.prepend(strip);
    }
}

/**
 * Initialize all PRTS page simplifiers once after DOM ready.
 */
export function initPageSimplifiers(applyState, hooks = {}) {
    enhanceCharacterShelf(applyState);
    initCharGroupsFeature();
    enhancePresetsDrawer(applyState);
    enhanceApiDrawer(applyState, hooks);
    enhanceWorldInfoDrawer(applyState);
    enhancePersonaDrawer(applyState);
    enhanceExtensionsDrawer(applyState);
    enhanceOtherDrawers(applyState);
    applyPageSimplifierClasses(getSettings());
}
