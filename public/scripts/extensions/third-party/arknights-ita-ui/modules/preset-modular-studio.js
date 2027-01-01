/**
 * PRTS Modular Preset Studio (Lazy-Loaded)
 * Replaces SillyTavern's sprawling 100+ row flat Prompt Manager list with clean
 * functional Big Modules, collapsed mutually-exclusive radio pill groups, sub-module cards,
 * core sampling strip, and focused entry reader/editor.
 * Preserves 100% of underlying `prompt_order`, hidden dividers, variables, and regex scripts.
 */

import { getContext } from '../../../../extensions.js';
import { POPUP_TYPE, Popup } from '../../../../popup.js';
import { getPresetManager } from '../../../../preset-manager.js';
import {
    getChatCompletionPreset,
    oai_settings,
    openai_setting_names,
    openai_settings,
    promptManager,
} from '../../../../openai.js';
import { toggleNativeDrawer } from './shell-controls.js';
import { isMobileViewport } from './constants.js';
import { closeActiveStudio, presentStudio } from './studio-host.js';
import {
    applyModuleMasterToggle,
    applyRadioGroupSelection,
    buildPresetModules,
    estimatePromptTokens,
    resolveActivePromptOrder,
} from './preset-modular-core.js';

export { buildPresetModules };

// In-memory map of previously enabled entry IDs per preset+module so toggling a module OFF then ON restores exact state
const moduleMemoryMap = new Map();

function getActivePromptOrderArray() {
    if (promptManager?.getPromptOrderForCharacter && promptManager.activeCharacter) {
        const ord = promptManager.getPromptOrderForCharacter(promptManager.activeCharacter);
        if (Array.isArray(ord)) return ord;
    }
    return resolveActivePromptOrder(oai_settings, 100001);
}

function getPromptByIdSafe(id) {
    if (promptManager?.getPromptById) {
        const p = promptManager.getPromptById(id);
        if (p) return p;
    }
    return Array.isArray(oai_settings?.prompts)
        ? oai_settings.prompts.find((p) => p && p.identifier === id) || null
        : null;
}

function syncPromptManagerAfterMutation(touchedIds = []) {
    try {
        const counts = promptManager?.tokenHandler?.getCounts?.();
        if (counts) {
            for (const id of touchedIds) counts[id] = null;
        }
    } catch { /* ignore */ }
    try { promptManager?.render?.(false); } catch { /* ignore */ }
    try { void promptManager?.saveServiceSettings?.(); } catch { /* ignore */ }
    try { getContext().saveSettingsDebounced?.(); } catch { /* ignore */ }
}

function getCurrentPresetName() {
    const pm = getPresetManager('openai');
    return pm?.getSelectedPresetName?.() || oai_settings?.preset_settings_openai || '';
}

function listOpenAIPresets() {
    const pm = getPresetManager('openai');
    const fromSelect = pm?.getAllPresets?.() || [];
    const fromMap = Object.keys(openai_setting_names || {});
    return Array.from(new Set([...fromSelect, ...fromMap])).filter(Boolean);
}

async function saveCurrentLivePresetToDisk(targetName) {
    const name = String(targetName || '').trim();
    if (!name) throw new Error('请先选择或输入预设名称');
    const payload = getChatCompletionPreset(oai_settings);
    const ctx = getContext();
    const res = await fetch('/api/presets/save', {
        method: 'POST',
        headers: ctx.getRequestHeaders(),
        body: JSON.stringify({
            apiId: 'openai',
            name,
            preset: payload,
        }),
    });
    if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} ${txt}`);
    }
    const data = await res.json().catch(() => ({}));
    const savedName = data?.name || name;

    const existingIdx = openai_setting_names?.[savedName];
    if (existingIdx !== undefined && openai_settings?.[existingIdx]) {
        openai_settings[existingIdx] = structuredClone(payload);
    } else if (Array.isArray(openai_settings) && openai_setting_names) {
        const newIdx = openai_settings.length;
        openai_settings.push(structuredClone(payload));
        openai_setting_names[savedName] = newIdx;
        const sel = document.getElementById('settings_preset_openai');
        if (sel && !sel.querySelector(`option[value="${newIdx}"]`)) {
            const opt = document.createElement('option');
            opt.value = String(newIdx);
            opt.textContent = savedName;
            sel.appendChild(opt);
        }
    }
    return savedName;
}

function triggerNativeControlUpdate(elId, value, isCheckbox = false) {
    const el = document.getElementById(elId);
    if (!el) return;
    if (isCheckbox) {
        el.checked = Boolean(value);
        // Dispatch both input & change: ST binds #stream_toggle to 'change' and #openai_show_thoughts to 'input'
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
        if (el.type === 'range' || el.type === 'number') {
            const num = Number(value);
            if (Number.isFinite(num)) {
                const curMax = Number(el.max);
                if (Number.isFinite(curMax) && curMax > 0 && num > curMax) {
                    el.max = String(num);
                }
                const curMin = Number(el.min);
                if (Number.isFinite(curMin) && num < curMin) {
                    el.min = String(num);
                }
            }
        }
        el.value = String(value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }
}

export async function openPresetModularStudio() {
    let model = buildPresetModules(oai_settings);
    let selectedModId = model.modules.find((m) => !m.isSystem)?.id || model.modules[0]?.id || '';
    let searchQuery = '';
    let viewTab = 'modules'; // 'modules' | 'editor'
    let editingPromptId = null;
    let unsavedPresetChanges = false;
    let mobileStep = 'list'; // mobile single-pane: 'list' | 'detail'
    let mobileSamplingOpen = false;

    const root = document.createElement('div');
    root.className = 'ak-studio ak-pm-studio';
    root.dataset.mobileStep = mobileStep;
    root.innerHTML = `
        <div class="ak-studio-top">
            <div class="ak-studio-brand">
                <span class="ak-strip-badge">MODULAR PRESET</span>
                <strong>模块化预设</strong>
                <span class="ak-studio-tag is-info ak-m-hide" id="ak-pm-stats-tag">统计中…</span>
            </div>
            <div class="ak-studio-top-actions">
                <select id="ak-pm-preset-select" class="text_pole ak-studio-select" style="min-width:140px;max-width:220px;" title="切换当前对话预设"></select>
                <button type="button" class="ak-strip-btn is-primary" id="ak-pm-save-preset" title="将当前模块化修改写入当前预设文件">
                    <i class="fa-solid fa-floppy-disk"></i><span id="ak-pm-save-lbl">保存预设</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-hide" id="ak-pm-save-as" title="另存为一个新的预设文件">
                    <i class="fa-solid fa-file-circle-plus"></i><span>另存</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-hide" id="ak-pm-import" title="导入预设 (.json)">
                    <i class="fa-solid fa-file-import"></i><span>导入</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-hide" id="ak-pm-export" title="导出当前预设 (.json)">
                    <i class="fa-solid fa-file-export"></i><span>导出</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-hide" id="ak-pm-stitcher" title="打开预设切片与缝合工坊（跨预设混搭换件）">
                    <i class="fa-solid fa-scissors"></i><span>缝合工坊</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-hide" id="ak-pm-open-native" title="临时打开 SillyTavern 原版预设抽屉">
                    <i class="fa-solid fa-sliders"></i><span>原版视图</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-only-btn" id="ak-pm-m-sampling-toggle" title="展开采样参数与更多操作">
                    <i class="fa-solid fa-sliders"></i><span>参数</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-close-btn" id="ak-pm-close-sheet" title="返回聊天" aria-label="返回聊天">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        </div>
        <div class="ak-m-step-bar" id="ak-pm-m-steps" role="tablist">
            <button type="button" data-pm-mstep="list" class="is-active">1. 功能大模块</button>
            <button type="button" data-pm-mstep="detail">2. 模块配置</button>
        </div>
        <div class="ak-pm-sampling-bar" id="ak-pm-sampling-bar">
            <label class="ak-pm-param">
                <span>上下文</span>
                <input id="ak-pm-ctx" class="text_pole ak-studio-input" type="number" min="1024" max="2000000" step="1024" style="width:92px;">
            </label>
            <label class="ak-pm-param">
                <span>最大回复</span>
                <input id="ak-pm-maxtok" class="text_pole ak-studio-input" type="number" min="64" max="200000" step="64" style="width:82px;">
            </label>
            <label class="ak-pm-param">
                <span>温度</span>
                <input id="ak-pm-temp" class="text_pole ak-studio-input" type="number" min="0" max="2" step="0.05" style="width:66px;">
            </label>
            <label class="ak-pm-param">
                <span>推理强度</span>
                <select id="ak-pm-effort" class="text_pole ak-studio-select" style="width:88px;">
                    <option value="auto">Auto</option>
                    <option value="min">Min</option>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="max">Max</option>
                </select>
            </label>
            <label class="ak-ws-check">
                <input id="ak-pm-stream" type="checkbox"><span>流式输出</span>
            </label>
            <label class="ak-ws-check">
                <input id="ak-pm-thoughts" type="checkbox"><span>显示思考</span>
            </label>
            <div class="ak-m-only-row">
                <button type="button" class="ak-strip-btn" data-pm-proxy="ak-pm-save-as">另存</button>
                <button type="button" class="ak-strip-btn" data-pm-proxy="ak-pm-import">导入</button>
                <button type="button" class="ak-strip-btn" data-pm-proxy="ak-pm-export">导出</button>
                <button type="button" class="ak-strip-btn" data-pm-proxy="ak-pm-stitcher">缝合工坊</button>
                <button type="button" class="ak-strip-btn" data-pm-proxy="ak-pm-open-native">原版视图</button>
            </div>
        </div>
        <div class="ak-pm-layout">
            <div class="ak-studio-pane ak-pm-sidebar">
                <div class="ak-studio-pane-head">
                    <span>功能大模块</span>
                    <button type="button" class="ak-strip-btn" id="ak-pm-new-entry" title="向当前预设新增一条自定义提示词">
                        <i class="fa-solid fa-plus"></i><span>新条目</span>
                    </button>
                </div>
                <div class="ak-studio-pane-tools">
                    <input id="ak-pm-search" class="text_pole ak-studio-input" type="search" placeholder="全预设秒搜模块或条目名…">
                </div>
                <div class="ak-studio-scroll" id="ak-pm-module-list"></div>
            </div>
            <div class="ak-studio-pane ak-pm-main">
                <div class="ak-studio-pane-head">
                    <div class="ak-ws-stage-title-wrap">
                        <span id="ak-pm-main-title">模块控制台</span>
                        <span class="ak-studio-tag is-ok" id="ak-pm-main-tokens">~0 tok</span>
                    </div>
                    <div class="ak-studio-inline-actions">
                        <div class="ak-ws-mode-seg" role="group">
                            <button type="button" data-pm-tab="modules" class="is-active">模块控制台</button>
                            <button type="button" data-pm-tab="editor">条目阅览/编辑</button>
                        </div>
                    </div>
                </div>
                <div class="ak-studio-scroll ak-pm-main-body" id="ak-pm-main-body"></div>
            </div>
        </div>
    `;

    const setMobileStep = (step) => {
        mobileStep = step === 'detail' ? 'detail' : 'list';
        root.dataset.mobileStep = mobileStep;
        root.querySelectorAll('[data-pm-mstep]').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.pmMstep === mobileStep);
        });
    };

    const markUnsaved = (flag = true) => {
        unsavedPresetChanges = Boolean(flag);
        const lbl = root.querySelector('#ak-pm-save-lbl');
        if (lbl) lbl.textContent = unsavedPresetChanges ? '保存预设 *' : '保存预设';
    };

    const syncPresetDropdown = () => {
        const sel = root.querySelector('#ak-pm-preset-select');
        if (!sel) return;
        const names = listOpenAIPresets();
        const cur = getCurrentPresetName();
        sel.innerHTML = '';
        for (const name of names) {
            const opt = document.createElement('option');
            opt.value = name;
            opt.textContent = name;
            if (name === cur) opt.selected = true;
            sel.appendChild(opt);
        }
    };

    const syncSamplingControls = () => {
        const setVal = (id, v) => { const el = root.querySelector(`#${id}`); if (el) el.value = String(v ?? ''); };
        const setChk = (id, v) => { const el = root.querySelector(`#${id}`); if (el) el.checked = Boolean(v); };
        setVal('ak-pm-ctx', oai_settings?.openai_max_context ?? 32768);
        setVal('ak-pm-maxtok', oai_settings?.openai_max_tokens ?? 2048);
        setVal('ak-pm-temp', oai_settings?.temp_openai ?? 1);
        setVal('ak-pm-effort', oai_settings?.reasoning_effort || 'auto');
        setChk('ak-pm-stream', oai_settings?.stream_openai ?? true);
        setChk('ak-pm-thoughts', oai_settings?.show_thoughts ?? true);
    };

    const rebuildModel = () => {
        model = buildPresetModules(oai_settings);
        if (!model.modules.some((m) => m.id === selectedModId)) {
            selectedModId = model.modules.find((m) => !m.isSystem)?.id || model.modules[0]?.id || '';
        }
        const statsTag = root.querySelector('#ak-pm-stats-tag');
        if (statsTag) {
            statsTag.textContent = `${model.stats.moduleCount} 大模块 · 已合并 ${model.stats.totalRawOrder} 条（启用 ${model.stats.enabledEntries} · ~${model.stats.enabledTokens.toLocaleString('zh-CN')} tok）`;
        }
    };

    const syncTabButtons = () => {
        root.querySelectorAll('[data-pm-tab]').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.pmTab === viewTab);
        });
    };

    const toggleModuleMaster = (mod) => {
        if (!mod || mod.isSystem || mod.toggleableCount === 0) return;
        const order = getActivePromptOrderArray();
        const memKey = `${getCurrentPresetName()}::${mod.id}`;
        const currentlyOn = mod.toggleableEnabledCount > 0;
        const remembered = moduleMemoryMap.get(memKey) || null;
        const res = applyModuleMasterToggle(order, mod, !currentlyOn, remembered);
        if (currentlyOn && res.previousEnabledIds.length > 0) {
            moduleMemoryMap.set(memKey, res.previousEnabledIds);
        }
        if (res.changed > 0) {
            syncPromptManagerAfterMutation(mod.items.map((x) => x.identifier));
            markUnsaved(true);
            refreshAll();
        }
    };

    const renderModuleSidebar = () => {
        const host = root.querySelector('#ak-pm-module-list');
        if (!host) return;
        host.innerHTML = '';

        const q = searchQuery.trim().toLowerCase();
        const frag = document.createDocumentFragment();

        for (const mod of model.modules) {
            const matchCount = q
                ? mod.items.filter((it) => it.name.toLowerCase().includes(q) || it.cleanName.toLowerCase().includes(q)).length
                : mod.totalCount;
            if (q && matchCount === 0 && !mod.title.toLowerCase().includes(q)) continue;

            const isSel = mod.id === selectedModId;
            const isActive = mod.toggleableCount > 0 ? mod.toggleableEnabledCount > 0 : mod.enabledCount > 0;
            const row = document.createElement('div');
            row.className = `ak-pm-mod-row ${isSel ? 'is-selected' : ''} ${mod.isSystem ? 'is-system' : ''}`;
            row.dataset.modId = mod.id;
            row.innerHTML = `
                <span class="ak-pm-mod-icon"><i class="${mod.icon}"></i></span>
                <div class="ak-studio-item-main">
                    <div class="ak-studio-item-title"></div>
                    <div class="ak-studio-item-sub"></div>
                </div>
                ${mod.isSystem
                    ? '<span class="ak-studio-tag">底层</span>'
                    : `<button type="button" class="ak-ws-toggle-pill ${isActive ? 'is-on' : ''}" data-mod-master="${mod.id}" title="${isActive ? '点击一键关闭整个模块' : '点击一键恢复/开启整个模块'}">${isActive ? '开' : '关'}</button>`}
            `;
            row.querySelector('.ak-studio-item-title').textContent = mod.title;
            const subParts = [`${mod.enabledCount}/${mod.totalCount} 启用`];
            if (mod.radioGroups.length > 0) subParts.push(`${mod.radioGroups.length} 单选组`);
            if (mod.enabledTokens > 0) subParts.push(`~${mod.enabledTokens}t`);
            row.querySelector('.ak-studio-item-sub').textContent = subParts.join(' · ');

            row.querySelector('[data-mod-master]')?.addEventListener('click', (ev) => {
                ev.stopPropagation();
                toggleModuleMaster(mod);
            });
            row.addEventListener('click', () => {
                selectedModId = mod.id;
                editingPromptId = mod.items[0]?.identifier || null;
                if (isMobileViewport()) setMobileStep('detail');
                renderModuleSidebar();
                renderMainStage();
            });
            frag.appendChild(row);
        }

        if (frag.childNodes.length === 0) {
            host.innerHTML = '<div class="ak-studio-empty">没有匹配的模块或条目</div>';
        } else {
            host.appendChild(frag);
        }
    };

    const openEntryEditor = (identifier) => {
        editingPromptId = identifier;
        viewTab = 'editor';
        syncTabButtons();
        renderMainStage();
    };

    const renderModulesConsole = (body, mod) => {
        const q = searchQuery.trim().toLowerCase();
        const matches = (it) => !q || it.name.toLowerCase().includes(q) || it.cleanName.toLowerCase().includes(q);
        const order = getActivePromptOrderArray();

        const wrap = document.createElement('div');
        wrap.className = 'ak-pm-console';

        // Header summary card
        const hero = document.createElement('div');
        hero.className = 'ak-pm-hero';
        const isActive = mod.toggleableCount > 0 ? mod.toggleableEnabledCount > 0 : mod.enabledCount > 0;
        hero.innerHTML = `
            <div class="ak-pm-hero-text">
                <div class="ak-pm-hero-title"><i class="${mod.icon}"></i> <span></span></div>
                <div class="ak-pm-hero-desc"></div>
            </div>
            <div class="ak-studio-inline-actions">
                ${mod.isSystem
                    ? '<span class="ak-studio-tag is-warn">系统底层槽位 · 请谨慎改动</span>'
                    : `<button type="button" class="ak-strip-btn ${isActive ? 'is-primary' : ''}" id="ak-pm-hero-master">
                           <i class="fa-solid ${isActive ? 'fa-toggle-on' : 'fa-toggle-off'}"></i>
                           <span>${isActive ? '模块已启用（点此整组关闭）' : '模块已关闭（点此整组恢复）'}</span>
                       </button>`}
            </div>
        `;
        hero.querySelector('.ak-pm-hero-title span').textContent = mod.title;
        hero.querySelector('.ak-pm-hero-desc').textContent = mod.desc;
        hero.querySelector('#ak-pm-hero-master')?.addEventListener('click', () => toggleModuleMaster(mod));
        wrap.appendChild(hero);

        // 1. Mutually exclusive Radio Groups (many entries collapsed into 1 selector card!)
        const visibleRadios = mod.radioGroups.filter((rg) => !q || rg.title.toLowerCase().includes(q) || rg.options.some(matches));
        if (visibleRadios.length > 0) {
            const sec = document.createElement('section');
            sec.className = 'ak-pm-section';
            sec.innerHTML = `<div class="ak-pm-sec-label">单选配置模块（已自动合并同类互斥项）</div>`;
            const grid = document.createElement('div');
            grid.className = 'ak-pm-card-list';

            for (const rg of visibleRadios) {
                const activeOpt = rg.options.find((o) => o.identifier === rg.activeIdentifier) || null;
                const card = document.createElement('div');
                card.className = 'ak-pm-group-card';
                card.innerHTML = `
                    <div class="ak-pm-group-head">
                        <div class="ak-pm-group-title-wrap">
                            <strong class="ak-pm-group-title"></strong>
                            <span class="ak-studio-tag is-info">单选 · ${rg.options.length} 项合一</span>
                        </div>
                        <div class="ak-studio-inline-actions">
                            ${activeOpt ? `<button type="button" class="ak-strip-btn" data-edit-id="${activeOpt.identifier}" title="查看或编辑当前选中项的提示词原文"><i class="fa-solid fa-pen"></i><span>看/改原文</span></button>` : ''}
                        </div>
                    </div>
                    <div class="ak-pm-pill-wrap"></div>
                `;
                card.querySelector('.ak-pm-group-title').textContent = rg.title;
                card.querySelector('[data-edit-id]')?.addEventListener('click', () => openEntryEditor(activeOpt.identifier));

                const pillWrap = card.querySelector('.ak-pm-pill-wrap');
                const optIds = rg.options.map((x) => x.identifier);

                // "关闭" pill
                const offBtn = document.createElement('button');
                offBtn.type = 'button';
                offBtn.className = `ak-pm-pill is-off-opt ${!activeOpt ? 'is-active' : ''}`;
                offBtn.textContent = '关闭';
                offBtn.addEventListener('click', () => {
                    applyRadioGroupSelection(order, optIds, null);
                    syncPromptManagerAfterMutation(optIds);
                    markUnsaved(true);
                    refreshAll();
                });
                pillWrap.appendChild(offBtn);

                for (const opt of rg.options) {
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = `ak-pm-pill ${opt.enabled ? 'is-active' : ''}`;
                    btn.title = `${opt.name}（~${opt.tokens} tok，右键可直达编辑）`;
                    btn.textContent = opt.optionLabel;
                    btn.addEventListener('click', () => {
                        applyRadioGroupSelection(order, optIds, opt.identifier);
                        syncPromptManagerAfterMutation(optIds);
                        markUnsaved(true);
                        refreshAll();
                    });
                    btn.addEventListener('contextmenu', (ev) => {
                        ev.preventDefault();
                        openEntryEditor(opt.identifier);
                    });
                    pillWrap.appendChild(btn);
                }

                grid.appendChild(card);
            }
            sec.appendChild(grid);
            wrap.appendChild(sec);
        }

        // 2. Multi-toggle Sub-Groups (prefix families collapsed into compact toggle cards)
        const visibleSubs = mod.subGroups.filter((sg) => !q || sg.title.toLowerCase().includes(q) || sg.items.some(matches));
        if (visibleSubs.length > 0) {
            const sec = document.createElement('section');
            sec.className = 'ak-pm-section';
            sec.innerHTML = `<div class="ak-pm-sec-label">组合开关模块（按前缀归并，支持多选与整组开关）</div>`;
            const grid = document.createElement('div');
            grid.className = 'ak-pm-card-list';

            for (const sg of visibleSubs) {
                const toggleable = sg.items.filter((x) => !x.isProtected);
                const anyOn = toggleable.some((x) => x.enabled);
                const card = document.createElement('div');
                card.className = 'ak-pm-group-card';
                card.innerHTML = `
                    <div class="ak-pm-group-head">
                        <div class="ak-pm-group-title-wrap">
                            <strong class="ak-pm-group-title"></strong>
                            <span class="ak-studio-tag">${sg.enabledCount}/${sg.items.length} 启用</span>
                        </div>
                        ${toggleable.length > 0
                            ? `<button type="button" class="ak-strip-btn" data-sub-all="1">${anyOn ? '整组全关' : '整组全开'}</button>`
                            : ''}
                    </div>
                    <div class="ak-pm-pill-wrap"></div>
                `;
                card.querySelector('.ak-pm-group-title').textContent = sg.title;
                card.querySelector('[data-sub-all]')?.addEventListener('click', () => {
                    const orderMap = new Map(order.map((o) => [o.identifier, o]));
                    const nextVal = !anyOn;
                    const touched = [];
                    for (const it of toggleable) {
                        if (nextVal && it.isFillable) continue;
                        const o = orderMap.get(it.identifier);
                        if (o && Boolean(o.enabled) !== nextVal) {
                            o.enabled = nextVal;
                            touched.push(it.identifier);
                        }
                    }
                    if (touched.length > 0) {
                        syncPromptManagerAfterMutation(touched);
                        markUnsaved(true);
                        refreshAll();
                    }
                });

                const pillWrap = card.querySelector('.ak-pm-pill-wrap');
                for (const it of sg.items) {
                    if (q && !matches(it) && !sg.title.toLowerCase().includes(q)) continue;
                    const chip = document.createElement('div');
                    chip.className = `ak-pm-toggle-chip ${it.enabled ? 'is-active' : ''} ${it.isProtected ? 'is-protected' : ''}`;
                    chip.innerHTML = `
                        <button type="button" class="ak-pm-chip-main" title="${it.name}（~${it.tokens} tok）"></button>
                        <button type="button" class="ak-pm-chip-edit" title="查看 / 编辑此条目原文"><i class="fa-solid fa-pen"></i></button>
                    `;
                    chip.querySelector('.ak-pm-chip-main').textContent = `${it.isProtected ? '🔒 ' : ''}${it.optionLabel}`;
                    chip.querySelector('.ak-pm-chip-main')?.addEventListener('click', () => {
                        const o = order.find((x) => x.identifier === it.identifier);
                        if (!o) return;
                        o.enabled = !o.enabled;
                        syncPromptManagerAfterMutation([it.identifier]);
                        markUnsaved(true);
                        refreshAll();
                    });
                    chip.querySelector('.ak-pm-chip-edit')?.addEventListener('click', () => openEntryEditor(it.identifier));
                    pillWrap.appendChild(chip);
                }

                grid.appendChild(card);
            }
            sec.appendChild(grid);
            wrap.appendChild(sec);
        }

        // 3. Standalone Toggles in this module
        const visibleSingles = mod.standaloneToggles.filter(matches);
        if (visibleSingles.length > 0) {
            const sec = document.createElement('section');
            sec.className = 'ak-pm-section';
            sec.innerHTML = `<div class="ak-pm-sec-label">${mod.isSystem ? '底层系统与上下文槽位' : '独立功能条目'}</div>`;
            const pillWrap = document.createElement('div');
            pillWrap.className = 'ak-pm-pill-wrap';

            for (const it of visibleSingles) {
                const chip = document.createElement('div');
                chip.className = `ak-pm-toggle-chip ${it.enabled ? 'is-active' : ''} ${it.isProtected ? 'is-protected' : ''}`;
                chip.innerHTML = `
                    <button type="button" class="ak-pm-chip-main" title="${it.name}（~${it.tokens} tok）"></button>
                    ${!it.isMarker ? '<button type="button" class="ak-pm-chip-edit" title="查看 / 编辑此条目原文"><i class="fa-solid fa-pen"></i></button>' : ''}
                `;
                chip.querySelector('.ak-pm-chip-main').textContent = `${it.isMarker ? '📌 ' : (it.isProtected ? '🔒 ' : '')}${it.cleanName}`;
                chip.querySelector('.ak-pm-chip-main')?.addEventListener('click', () => {
                    const o = order.find((x) => x.identifier === it.identifier);
                    if (!o) return;
                    o.enabled = !o.enabled;
                    syncPromptManagerAfterMutation([it.identifier]);
                    markUnsaved(true);
                    refreshAll();
                });
                chip.querySelector('.ak-pm-chip-edit')?.addEventListener('click', () => openEntryEditor(it.identifier));
                pillWrap.appendChild(chip);
            }
            sec.appendChild(pillWrap);
            wrap.appendChild(sec);
        }

        body.innerHTML = '';
        body.appendChild(wrap);
    };

    const renderEntryEditorStage = (body, mod) => {
        const items = mod.items || [];
        if (items.length === 0) {
            body.innerHTML = '<div class="ak-studio-empty">该模块下暂无条目</div>';
            return;
        }
        if (!items.some((x) => x.identifier === editingPromptId)) {
            editingPromptId = items[0].identifier;
        }
        const curItem = items.find((x) => x.identifier === editingPromptId) || items[0];
        const promptObj = getPromptByIdSafe(curItem.identifier);
        const orderEntry = getActivePromptOrderArray().find((o) => o.identifier === curItem.identifier);

        const wrap = document.createElement('div');
        wrap.className = 'ak-pm-editor-split';
        wrap.innerHTML = `
            <div class="ak-pm-editor-picker">
                <label class="ak-ws-field" style="flex:1;">
                    <span>选择本模块内的条目（${items.length} 条）</span>
                    <select id="ak-pme-select" class="text_pole ak-studio-select"></select>
                </label>
                <button type="button" class="ak-strip-btn" id="ak-pme-back-console">
                    <i class="fa-solid fa-grid-2 fa-table-cells-large"></i><span>返回模块开关面板</span>
                </button>
            </div>
            <div class="ak-ws-editor-form" id="ak-pme-form"></div>
        `;

        const sel = wrap.querySelector('#ak-pme-select');
        for (const it of items) {
            const opt = document.createElement('option');
            opt.value = it.identifier;
            opt.textContent = `${it.enabled ? '●' : '○'} ${it.name} (~${it.tokens}t)`;
            if (it.identifier === curItem.identifier) opt.selected = true;
            sel.appendChild(opt);
        }
        sel.addEventListener('change', () => {
            editingPromptId = sel.value;
            renderMainStage();
        });
        wrap.querySelector('#ak-pme-back-console')?.addEventListener('click', () => {
            viewTab = 'modules';
            syncTabButtons();
            renderMainStage();
        });

        const form = wrap.querySelector('#ak-pme-form');
        if (!promptObj) {
            form.innerHTML = '<div class="ak-studio-empty">未找到条目数据</div>';
        } else if (curItem.isMarker) {
            form.innerHTML = `
                <div class="ak-studio-empty">
                    <strong>${promptObj.name || curItem.identifier}</strong> 是 SillyTavern 系统占位槽位（用于自动注入世界书/角色卡/聊天历史），没有可编辑正文，仅需控制启停开关。
                </div>
            `;
        } else {
            const contentStr = String(promptObj.content ?? '');
            form.innerHTML = `
                <div class="ak-ws-editor-row">
                    <label class="ak-ws-field" style="flex:1;">
                        <span>条目名称</span>
                        <input id="ak-pme-name" class="text_pole ak-studio-input" type="text">
                    </label>
                    <label class="ak-ws-field" style="width:120px;">
                        <span>角色 (Role)</span>
                        <select id="ak-pme-role" class="text_pole ak-studio-select">
                            <option value="system">System</option>
                            <option value="user">User</option>
                            <option value="assistant">Assistant</option>
                        </select>
                    </label>
                </div>
                <div class="ak-ws-editor-row ak-ws-switches">
                    <label class="ak-ws-check"><input id="ak-pme-enabled" type="checkbox"><span>启用此条目</span></label>
                    <span class="ak-studio-tag">排序位 #${curItem.orderIndex + 1}</span>
                    <span class="ak-studio-tag" id="ak-pme-tok">${contentStr.length} 字 · ~${estimatePromptTokens(contentStr)} tok</span>
                </div>
                <label class="ak-ws-field ak-ws-content-field">
                    <span>提示词正文内容</span>
                    <textarea id="ak-pme-content" class="text_pole ak-ws-textarea" style="min-height:240px;"></textarea>
                </label>
            `;
            const nameInp = form.querySelector('#ak-pme-name');
            const roleSel = form.querySelector('#ak-pme-role');
            const enCb = form.querySelector('#ak-pme-enabled');
            const contentTa = form.querySelector('#ak-pme-content');
            const tokTag = form.querySelector('#ak-pme-tok');

            nameInp.value = promptObj.name || '';
            roleSel.value = promptObj.role || 'system';
            enCb.checked = Boolean(orderEntry?.enabled);
            contentTa.value = contentStr;

            const commitEdit = () => {
                promptObj.name = nameInp.value;
                promptObj.role = roleSel.value;
                promptObj.content = contentTa.value;
                if (orderEntry) orderEntry.enabled = enCb.checked;
                if (tokTag) tokTag.textContent = `${promptObj.content.length} 字 · ~${estimatePromptTokens(promptObj.content)} tok`;
                syncPromptManagerAfterMutation([curItem.identifier]);
                markUnsaved(true);
                rebuildModel();
                renderModuleSidebar();
            };

            nameInp.addEventListener('change', commitEdit);
            roleSel.addEventListener('change', commitEdit);
            enCb.addEventListener('change', commitEdit);
            contentTa.addEventListener('input', () => {
                promptObj.content = contentTa.value;
                if (tokTag) tokTag.textContent = `${promptObj.content.length} 字 · ~${estimatePromptTokens(promptObj.content)} tok`;
                markUnsaved(true);
            });
            contentTa.addEventListener('blur', commitEdit);
        }

        body.innerHTML = '';
        body.appendChild(wrap);
    };

    const renderMainStage = () => {
        const body = root.querySelector('#ak-pm-main-body');
        const titleEl = root.querySelector('#ak-pm-main-title');
        const tokEl = root.querySelector('#ak-pm-main-tokens');
        if (!body) return;

        const mod = model.modules.find((m) => m.id === selectedModId) || model.modules[0];
        if (!mod) {
            if (titleEl) titleEl.textContent = '模块控制台';
            body.innerHTML = '<div class="ak-studio-empty">当前预设中没有可显示的提示词条目</div>';
            return;
        }
        if (titleEl) titleEl.textContent = `${mod.title}（${mod.enabledCount}/${mod.totalCount} 启用）`;
        if (tokEl) tokEl.textContent = `~${mod.enabledTokens.toLocaleString('zh-CN')} tok`;

        if (viewTab === 'editor') {
            renderEntryEditorStage(body, mod);
        } else {
            renderModulesConsole(body, mod);
        }
    };

    const refreshAll = () => {
        rebuildModel();
        syncPresetDropdown();
        syncSamplingControls();
        syncTabButtons();
        renderModuleSidebar();
        renderMainStage();
    };

    // Wire events
    root.querySelector('#ak-pm-preset-select')?.addEventListener('change', async (e) => {
        const target = e.target.value;
        const pm = getPresetManager('openai');
        if (!pm || !target) return;
        const val = pm.findPreset(target);
        if (val !== undefined) {
            await pm.selectPreset(val);
            markUnsaved(false);
            editingPromptId = null;
            refreshAll();
            window.toastr?.success?.(`已切换预设：${target}`);
        }
    });

    root.querySelector('#ak-pm-save-preset')?.addEventListener('click', async () => {
        const cur = getCurrentPresetName();
        if (!cur) {
            window.toastr?.warning?.('当前未选中命名预设，请点击「另存」输入新名称');
            return;
        }
        try {
            await saveCurrentLivePresetToDisk(cur);
            markUnsaved(false);
            window.toastr?.success?.(`已保存到预设「${cur}」`);
        } catch (err) {
            window.toastr?.error?.(`保存预设失败：${err?.message || err}`);
        }
    });

    root.querySelector('#ak-pm-save-as')?.addEventListener('click', async () => {
        const cur = getCurrentPresetName();
        const nextName = await Popup.show.input('另存预设', '输入新的预设名称：', cur ? `${cur}_自定义` : '我的模块化预设');
        const clean = String(nextName || '').trim();
        if (!clean) return;
        try {
            const saved = await saveCurrentLivePresetToDisk(clean);
            const pm = getPresetManager('openai');
            const val = pm?.findPreset?.(saved);
            if (val !== undefined) await pm.selectPreset(val);
            markUnsaved(false);
            refreshAll();
            window.toastr?.success?.(`已另存并切换为预设「${saved}」`);
        } catch (err) {
            window.toastr?.error?.(`另存预设失败：${err?.message || err}`);
        }
    });

    root.querySelector('#ak-pm-import')?.addEventListener('click', () => {
        document.getElementById('import_oai_preset')?.click();
    });
    root.querySelector('#ak-pm-export')?.addEventListener('click', () => {
        document.getElementById('export_oai_preset')?.click();
    });
    root.querySelector('#ak-pm-stitcher')?.addEventListener('click', async () => {
        await closeActiveStudio(true);
        if (window.PresetStitcher?.open) void window.PresetStitcher.open('wizard');
    });
    root.querySelector('#ak-pm-open-native')?.addEventListener('click', async () => {
        await closeActiveStudio(true);
        setTimeout(() => toggleNativeDrawer('ai-config-button'), 60);
    });
    root.querySelector('#ak-pm-close-sheet')?.addEventListener('click', () => {
        void closeActiveStudio(true);
    });
    root.querySelector('#ak-pm-m-sampling-toggle')?.addEventListener('click', (ev) => {
        mobileSamplingOpen = !mobileSamplingOpen;
        root.classList.toggle('is-m-sampling-open', mobileSamplingOpen);
        ev.currentTarget?.classList?.toggle('is-active', mobileSamplingOpen);
    });
    root.querySelectorAll('[data-pm-mstep]').forEach((b) => {
        b.addEventListener('click', () => setMobileStep(b.dataset.pmMstep || 'list'));
    });
    root.querySelectorAll('[data-pm-proxy]').forEach((b) => {
        b.addEventListener('click', () => {
            root.querySelector(`#${b.dataset.pmProxy}`)?.click();
        });
    });

    root.querySelector('#ak-pm-new-entry')?.addEventListener('click', async () => {
        const title = await Popup.show.input('新增预设条目', '输入新提示词条目的名称（如：文风:自定义 或 叙事导演:新规则）：', '');
        const clean = String(title || '').trim();
        if (!clean) return;
        const newId = (crypto?.randomUUID?.() || `prts_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
        const newPrompt = {
            identifier: newId,
            name: clean,
            role: 'system',
            content: '',
            system_prompt: false,
            marker: false,
            injection_position: 0,
            injection_depth: 4,
            injection_order: 100,
        };
        if (!Array.isArray(oai_settings.prompts)) oai_settings.prompts = [];
        oai_settings.prompts.push(newPrompt);
        const order = getActivePromptOrderArray();
        order.push({ identifier: newId, enabled: true });
        syncPromptManagerAfterMutation([newId]);
        markUnsaved(true);
        rebuildModel();
        const targetMod = model.modules.find((m) => m.items.some((x) => x.identifier === newId));
        if (targetMod) selectedModId = targetMod.id;
        editingPromptId = newId;
        viewTab = 'editor';
        if (isMobileViewport()) setMobileStep('detail');
        syncTabButtons();
        renderModuleSidebar();
        renderMainStage();
        window.toastr?.success?.(`已新增条目「${clean}」并归入对应模块`);
    });

    root.querySelector('#ak-pm-search')?.addEventListener('input', (e) => {
        searchQuery = e.target.value || '';
        renderModuleSidebar();
        renderMainStage();
    });

    root.querySelectorAll('[data-pm-tab]').forEach((b) => {
        b.addEventListener('click', () => {
            viewTab = b.dataset.pmTab || 'modules';
            syncTabButtons();
            renderMainStage();
        });
    });

    // Core sampling bindings -> sync directly with native controls & oai_settings
    root.querySelector('#ak-pm-ctx')?.addEventListener('change', (e) => {
        const val = Math.max(1024, Number(e.target.value) || 32768);
        if (val > 4095 && !oai_settings.max_context_unlocked) {
            triggerNativeControlUpdate('oai_max_context_unlocked', true, true);
        }
        triggerNativeControlUpdate('openai_max_context', val);
        const counter = document.getElementById('openai_max_context_counter');
        if (counter) counter.value = String(val);
        oai_settings.openai_max_context = val;
        markUnsaved(true);
    });
    root.querySelector('#ak-pm-maxtok')?.addEventListener('change', (e) => {
        const val = Math.max(64, Number(e.target.value) || 2048);
        triggerNativeControlUpdate('openai_max_tokens', val);
        oai_settings.openai_max_tokens = val;
        markUnsaved(true);
    });
    root.querySelector('#ak-pm-temp')?.addEventListener('change', (e) => {
        const val = Math.min(2, Math.max(0, Number(e.target.value) || 1));
        triggerNativeControlUpdate('temp_openai', val);
        oai_settings.temp_openai = val;
        markUnsaved(true);
    });
    root.querySelector('#ak-pm-effort')?.addEventListener('change', (e) => {
        triggerNativeControlUpdate('openai_reasoning_effort', e.target.value);
        oai_settings.reasoning_effort = String(e.target.value);
        markUnsaved(true);
    });
    root.querySelector('#ak-pm-stream')?.addEventListener('change', (e) => {
        triggerNativeControlUpdate('stream_toggle', e.target.checked, true);
        oai_settings.stream_openai = Boolean(e.target.checked);
        markUnsaved(true);
    });
    root.querySelector('#ak-pm-thoughts')?.addEventListener('change', (e) => {
        triggerNativeControlUpdate('openai_show_thoughts', e.target.checked, true);
        oai_settings.show_thoughts = Boolean(e.target.checked);
        markUnsaved(true);
    });

    // Listen to native preset import/change events so importing a preset immediately refreshes the studio
    const ctx = getContext();
    const ev = ctx?.eventSource;
    const types = ctx?.eventTypes;
    const onExternalPresetChange = () => {
        if (!root.isConnected) return;
        markUnsaved(false);
        editingPromptId = null;
        refreshAll();
    };
    const boundEvents = [];
    if (ev && types) {
        for (const k of ['OAI_PRESET_CHANGED_AFTER', 'PRESET_CHANGED']) {
            if (types[k]) {
                ev.on(types[k], onExternalPresetChange);
                boundEvents.push(types[k]);
            }
        }
    }

    setMobileStep(mobileStep);
    refreshAll();

    await presentStudio({
        id: 'preset',
        root,
        okButton: '完成并关闭',
        onClose: () => {
            if (ev && typeof ev.removeListener === 'function') {
                for (const evType of boundEvents) {
                    try { ev.removeListener(evType, onExternalPresetChange); } catch { /* ignore */ }
                }
            }
        },
    });
}
