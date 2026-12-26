/**
 * Preset Stitcher — Tab 0: Lazy-User 3-Step Quick Swap Wizard ("一键换件")
 * Lets users swap writing style / CoT / status UI / jailbreak / memory blocks
 * from another preset into their base preset in 3 clicks with automatic dependency & regex repair.
 */

import { CATEGORY_META } from '../core/splitter.js';
import {
    createSliceItem,
    createWorkspaceFromBlocks,
    diagnoseWorkspace,
    stitchPreset,
} from '../core/stitcher.js';
import { createCompactRecipeMeta, createRecipeFromWorkspace } from '../core/recipe.js';
import {
    ensureStore,
    getLiveCurrentPreset,
    listOpenAIPresetNames,
    notify,
    persistStore,
    saveOpenAIPresetSafe,
} from '../st-adapter.js';
import { clearEl, el, tagBadge } from './dom-helpers.js';

const POPULAR_CATEGORIES = [
    { key: 'all', label: '全部可借用模块' },
    { key: 'style_lang', label: '文风/语言' },
    { key: 'cot', label: '思维链/CoT' },
    { key: 'status_ui', label: '状态栏/UI' },
    { key: 'jailbreak', label: '破甲/核心' },
    { key: 'narrative_pov', label: '叙事/视角' },
    { key: 'memory_log', label: '记忆/日志' },
    { key: 'post_assembly', label: '后置格式' },
];

function buildQuickWorkspace({ basePresetName, baseSplit, donorPresetName, selectedBlocks, mode, targetName, presetLookup }) {
    const ws = createWorkspaceFromBlocks({
        basePresetName,
        blocks: baseSplit.blocks || [],
        baseRegexScripts: baseSplit.regexScripts || [],
        targetName,
    });

    if (selectedBlocks.length === 0) {
        return { ws, replacedCount: 0, appendedCount: 0, autoFixCount: 0 };
    }

    let replacedCount = 0;
    let appendedCount = 0;

    // Track which categories we already replaced so multiple donor blocks of the same category stay grouped together
    const insertedAnchorByCat = new Map();

    for (const blk of selectedBlocks) {
        const sliceItem = createSliceItem({
            title: blk.title,
            sourcePreset: donorPresetName,
            entries: blk.entries,
            linkedRegex: blk.linkedRegex,
            category: blk.category,
            zone: blk.zone,
            headerEntryId: blk.headerEntryId,
        });

        if (mode === 'replace') {
            if (insertedAnchorByCat.has(blk.category)) {
                const insertAt = insertedAnchorByCat.get(blk.category) + 1;
                ws.items.splice(insertAt, 0, sliceItem);
                insertedAnchorByCat.set(blk.category, insertAt);
                appendedCount++;
                continue;
            }
            const firstMatchIdx = ws.items.findIndex(
                (it) => it.sourcePreset === basePresetName && it.category === blk.category && blk.category !== 'other',
            );
            if (firstMatchIdx >= 0) {
                // Remove old blocks of the same category from base and insert donor block in place
                ws.items = ws.items.filter(
                    (it) => !(it.sourcePreset === basePresetName && it.category === blk.category),
                );
                const clampedIdx = Math.min(firstMatchIdx, ws.items.length);
                ws.items.splice(clampedIdx, 0, sliceItem);
                insertedAnchorByCat.set(blk.category, clampedIdx);
                replacedCount++;
                continue;
            }
        }

        // Fallback / append mode: insert before chatHistory for pre_history blocks, or at end for post_history
        const historyIdx = ws.items.findIndex((it) => it.zone === 'history');
        if (blk.zone === 'pre_history' && historyIdx >= 0) {
            ws.items.splice(historyIdx, 0, sliceItem);
        } else {
            ws.items.push(sliceItem);
        }
        appendedCount++;
    }

    // Automatically apply missing variable companion fixes (resets / producers / consumers)
    const diag = diagnoseWorkspace(ws, presetLookup, { activeOnly: false });
    let autoFixCount = 0;
    for (const fix of diag.quickFixes || []) {
        const compItem = createSliceItem({
            title: `[自动补全] ${fix.sourcePreset} (${fix.entries.length}条)`,
            sourcePreset: fix.sourcePreset,
            entries: fix.entries,
            linkedRegex: [],
            category: fix.type === 'pull_reset' ? 'var_reset' : 'post_assembly',
            zone: fix.type === 'pull_reset' ? 'pre_history' : 'post_history',
        });
        if (fix.type === 'pull_reset') ws.items.unshift(compItem);
        else ws.items.push(compItem);
        autoFixCount += fix.entries.length;
    }

    return { ws, replacedCount, appendedCount, autoFixCount };
}

export function renderWizardTab(container, ctx) {
    clearEl(container);
    const state = ctx.state;
    const store = ensureStore();
    const presetNames = listOpenAIPresetNames();

    if (presetNames.length === 0) {
        container.appendChild(el('div', { class: 'ps-empty' }, '当前酒馆还没有 OpenAI 聊天补全预设，请先导入一个预设文件。'));
        return;
    }

    const wiz = state.wizard;
    if (!wiz.basePreset || !presetNames.includes(wiz.basePreset)) {
        wiz.basePreset = ctx.getDefaultPresetName();
    }
    if (!wiz.donorPreset || !presetNames.includes(wiz.donorPreset)) {
        wiz.donorPreset = presetNames.find((n) => n !== wiz.basePreset) || wiz.basePreset;
        wiz.selectedBlockIds = [];
    }
    if (!wiz.targetName || wiz.targetNameAuto) {
        wiz.targetName = wiz.donorPreset !== wiz.basePreset
            ? `${wiz.basePreset}_换件版`
            : `${wiz.basePreset}_定制版`;
        wiz.targetNameAuto = true;
    }

    const baseSplit = ctx.getSplitForPreset(wiz.basePreset, 'standard');
    const donorSplit = ctx.getSplitForPreset(wiz.donorPreset, 'standard');
    const donorBlocks = (donorSplit?.blocks || []).filter((b) => b.zone !== 'history' && b.category !== 'world_char');

    // Prune stale selected block IDs when donor changes
    const validIds = new Set(donorBlocks.map((b) => b.id));
    wiz.selectedBlockIds = (wiz.selectedBlockIds || []).filter((id) => validIds.has(id));
    const selectedSet = new Set(wiz.selectedBlockIds);
    const selectedBlocks = donorBlocks.filter((b) => selectedSet.has(b.id));

    // Top welcome / guide strip
    const banner = el('div', { class: 'ps-wizard-banner' }, [
        el('div', { class: 'ps-wizard-banner-text' }, [
            el('strong', {}, '⚡ 三步懒人换件'),
            el('span', {}, '想把「B 预设」的文风、思维链或状态栏直接套到「A 预设」里？勾完点生成就行，自动带走配套正则并补齐变量。'),
        ]),
        el('button', {
            class: 'ps-btn',
            onClick: () => ctx.switchTab('stitch'),
        }, '切换到专业三栏缝合台 →'),
    ]);

    // Step 1: Pick Base & Donor presets + swap mode
    const step1 = el('div', { class: 'ps-wizard-step' }, [
        el('div', { class: 'ps-wizard-step-head' }, [
            el('span', { class: 'ps-step-num' }, '1'),
            el('strong', {}, '选底板预设 & 要借用的来源预设'),
        ]),
        el('div', { class: 'ps-wizard-row' }, [
            el('label', { class: 'ps-field' }, [
                el('span', { class: 'ps-field-label' }, '底板预设（保留整体框架与参数）'),
                el('select', {
                    class: 'ps-select',
                    onChange: (e) => {
                        wiz.basePreset = e.target.value;
                        if (wiz.targetNameAuto) wiz.targetName = `${wiz.basePreset}_换件版`;
                        ctx.rerender();
                    },
                }, presetNames.map((n) => el('option', { value: n, selected: n === wiz.basePreset }, n))),
            ]),
            el('label', { class: 'ps-field' }, [
                el('span', { class: 'ps-field-label' }, '借用来源预设（从中挑功能模块）'),
                el('select', {
                    class: 'ps-select',
                    onChange: (e) => {
                        wiz.donorPreset = e.target.value;
                        wiz.selectedBlockIds = [];
                        ctx.rerender();
                    },
                }, presetNames.map((n) => el('option', { value: n, selected: n === wiz.donorPreset }, n))),
            ]),
            el('div', { class: 'ps-field' }, [
                el('span', { class: 'ps-field-label' }, '拼装方式'),
                el('div', { class: 'ps-seg-group' }, [
                    el('button', {
                        class: `ps-btn ps-btn-sm ${wiz.mode === 'replace' ? 'ps-btn-primary' : ''}`,
                        title: '自动替换底板中的同类模块（例如把旧文风换成新文风，不重复堆叠）',
                        onClick: () => { wiz.mode = 'replace'; ctx.rerender(); },
                    }, '智能替换同类（推荐）'),
                    el('button', {
                        class: `ps-btn ps-btn-sm ${wiz.mode === 'append' ? 'ps-btn-primary' : ''}`,
                        title: '保留底板所有内容，把选中的模块额外追加进去',
                        onClick: () => { wiz.mode = 'append'; ctx.rerender(); },
                    }, '额外追加保留原块'),
                ]),
            ]),
        ]),
    ]);

    // Step 2: Visual card picker with category pills (in-place filter, no focus loss)
    const catFilterBar = el('div', { class: 'ps-pill-bar' });
    const cardGrid = el('div', { class: 'ps-wizard-card-grid' });

    const renderDonorCards = () => {
        clearEl(catFilterBar);
        for (const cat of POPULAR_CATEGORIES) {
            const count = cat.key === 'all'
                ? donorBlocks.length
                : donorBlocks.filter((b) => b.category === cat.key).length;
            if (cat.key !== 'all' && count === 0) continue;
            catFilterBar.appendChild(el('button', {
                class: `ps-pill ${wiz.category === cat.key ? 'is-active' : ''}`,
                onClick: () => {
                    wiz.category = cat.key;
                    renderDonorCards();
                },
            }, `${cat.label} (${count})`));
        }

        clearEl(cardGrid);
        const q = String(wiz.search || '').trim().toLowerCase();
        const visible = donorBlocks.filter((b) => {
            if (wiz.category !== 'all' && b.category !== wiz.category) return false;
            if (!q) return true;
            return b.title.toLowerCase().includes(q)
                || (CATEGORY_META[b.category]?.label || '').toLowerCase().includes(q)
                || b.entries.some((e) => e.name.toLowerCase().includes(q));
        });

        if (visible.length === 0) {
            cardGrid.appendChild(el('div', { class: 'ps-empty', style: { gridColumn: '1 / -1' } }, '这个分类下没有可借用的模块，换个分类或预设看看。'));
            return;
        }

        const frag = document.createDocumentFragment();
        for (const blk of visible) {
            const checked = selectedSet.has(blk.id);
            const card = el('div', {
                class: `ps-wizard-card ${checked ? 'is-selected' : ''}`,
                onClick: () => {
                    if (selectedSet.has(blk.id)) {
                        selectedSet.delete(blk.id);
                    } else {
                        selectedSet.add(blk.id);
                    }
                    wiz.selectedBlockIds = Array.from(selectedSet);
                    ctx.rerender();
                },
            }, [
                el('div', { class: 'ps-card-row' }, [
                    el('div', { class: 'ps-card-title' }, [
                        el('input', {
                            type: 'checkbox',
                            checked,
                            style: { pointerEvents: 'none' },
                        }),
                        el('span', { class: 'ps-dot', style: { background: blk.categoryColor } }),
                        el('span', {}, blk.title),
                    ]),
                    tagBadge(blk.categoryLabel, 'info'),
                ]),
                el('div', { class: 'ps-tags' }, [
                    tagBadge(`${blk.enabledCount}/${blk.totalCount} 条启用`, blk.enabledCount > 0 ? 'ok' : 'muted'),
                    blk.estTokens > 0 ? tagBadge(`~${blk.estTokens} tok`, 'muted') : null,
                    blk.linkedRegex.length > 0 ? tagBadge(`自动带走 ${blk.linkedRegex.length} 条正则`, 'warn') : null,
                ]),
            ]);
            frag.appendChild(card);
        }
        cardGrid.appendChild(frag);
    };

    const searchBox = el('input', {
        class: 'ps-input',
        type: 'text',
        placeholder: '快速筛选模块名或条目名…',
        value: wiz.search || '',
        style: { flex: '1 1 160px', maxWidth: '240px', minWidth: '120px' },
        onInput: (e) => {
            wiz.search = e.target.value;
            renderDonorCards();
        },
    });

    renderDonorCards();

    const step2 = el('div', { class: 'ps-wizard-step ps-wizard-step-grow' }, [
        el('div', { class: 'ps-wizard-step-head' }, [
            el('span', { class: 'ps-step-num' }, '2'),
            el('strong', { style: { flex: '1 1 200px', minWidth: 0 } }, `勾选要从「${wiz.donorPreset}」搬运的功能模块（已选 ${selectedBlocks.length} 块）`),
            el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', maxWidth: '100%' } }, [
                searchBox,
                selectedBlocks.length > 0 ? el('button', {
                    class: 'ps-btn ps-btn-sm',
                    onClick: () => {
                        wiz.selectedBlockIds = [];
                        ctx.rerender();
                    },
                }, '清空已选') : null,
            ]),
        ]),
        catFilterBar,
        el('div', { class: 'ps-pane-scroll', style: { padding: '4px 2px' } }, [cardGrid]),
    ]);

    // Step 3: Name & 1-click Build + Activate
    const nameInput = el('input', {
        class: 'ps-input',
        type: 'text',
        value: wiz.targetName || '',
        placeholder: '输入生成的新预设名称',
        style: { flex: '1 1 180px', maxWidth: '260px', minWidth: '130px', fontWeight: 600 },
        onInput: (e) => {
            wiz.targetName = e.target.value;
            wiz.targetNameAuto = false;
        },
    });

    const totalLinkedRegex = selectedBlocks.reduce((acc, b) => acc + (b.linkedRegex?.length || 0), 0);
    const step3Summary = selectedBlocks.length === 0
        ? '请在上面至少勾选 1 个模块（或直接点“打开专业微调”进入完整装配台）'
        : `将基于「${wiz.basePreset}」${wiz.mode === 'replace' ? '智能替换' : '追加'} ${selectedBlocks.length} 个模块（含 ${totalLinkedRegex} 条配套正则），自动补全变量依赖并备份同名旧预设。`;

    const step3 = el('div', { class: 'ps-wizard-footer' }, [
        el('div', { class: 'ps-wizard-step-head', style: { marginBottom: '6px' } }, [
            el('span', { class: 'ps-step-num' }, '3'),
            el('strong', {}, '命名并一键生成'),
            el('span', { style: { fontSize: '12px', opacity: 0.8 } }, step3Summary),
        ]),
        el('div', { class: 'ps-toolbar', style: { marginBottom: 0 } }, [
            el('span', {}, '新预设名:'),
            nameInput,
            el('label', { class: 'ps-check-inline' }, [
                el('input', {
                    type: 'checkbox',
                    checked: wiz.selectAfterSave !== false,
                    onChange: (e) => { wiz.selectAfterSave = e.target.checked; },
                }),
                '生成后立即启用',
            ]),
            el('button', {
                class: 'ps-btn',
                disabled: !baseSplit,
                onClick: () => {
                    const presetLookup = ctx.getPresetsMap();
                    const { ws } = buildQuickWorkspace({
                        basePresetName: wiz.basePreset,
                        baseSplit,
                        donorPresetName: wiz.donorPreset,
                        selectedBlocks,
                        mode: wiz.mode,
                        targetName: String(wiz.targetName || '').trim() || `${wiz.basePreset}_换件版`,
                        presetLookup,
                    });
                    state.workspace = ws;
                    ctx.switchTab('stitch');
                },
            }, '🛠️ 送入专业台微调'),
            el('button', {
                class: 'ps-btn ps-btn-primary',
                disabled: !baseSplit || selectedBlocks.length === 0,
                onClick: async () => {
                    const targetName = String(wiz.targetName || '').trim();
                    if (!targetName) {
                        notify('warning', '请先给新预设起个名字');
                        return;
                    }
                    try {
                        const presetLookup = ctx.getPresetsMap();
                        const { ws, replacedCount, appendedCount, autoFixCount } = buildQuickWorkspace({
                            basePresetName: wiz.basePreset,
                            baseSplit,
                            donorPresetName: wiz.donorPreset,
                            selectedBlocks,
                            mode: wiz.mode,
                            targetName,
                            presetLookup,
                        });
                        const rcp = createRecipeFromWorkspace(ws, { name: targetName });
                        const { preset } = stitchPreset(ws, presetLookup, {
                            currentPreset: getLiveCurrentPreset(),
                            embedRecipeMeta: store.preferences.embedRecipeMeta !== false,
                            recipeMeta: createCompactRecipeMeta(rcp),
                        });
                        const { savedName, backupName } = await saveOpenAIPresetSafe(targetName, preset, {
                            selectAfterSave: wiz.selectAfterSave !== false,
                            autoBackupIfExists: store.preferences.autoBackupOnOverwrite !== false,
                            autoAllowRegex: true,
                        });

                        // Auto-save recipe for future 1-click upstream hot-upgrades
                        rcp.targetPresetName = savedName;
                        rcp.lastBuiltAt = new Date().toISOString();
                        const idx = store.recipes.findIndex((r) => r.targetPresetName === savedName);
                        if (idx >= 0) {
                            rcp.id = store.recipes[idx].id;
                            rcp.createdAt = store.recipes[idx].createdAt;
                            store.recipes[idx] = rcp;
                        } else {
                            store.recipes.unshift(rcp);
                        }
                        persistStore();
                        ctx.invalidatePresetCache();
                        state.workspace = ws;

                        const details = [
                            replacedCount > 0 ? `替换 ${replacedCount} 类` : '',
                            appendedCount > 0 ? `追加 ${appendedCount} 块` : '',
                            autoFixCount > 0 ? `自动补全 ${autoFixCount} 条变量依赖` : '',
                            backupName ? `旧版已备份为 ${backupName}` : '',
                        ].filter(Boolean).join(' · ');

                        notify('success', `「${savedName}」已生成${wiz.selectAfterSave !== false ? '并自动启用' : ''}！${details ? `（${details}）` : ''}`);
                        ctx.rerender();
                    } catch (err) {
                        notify('error', `生成失败：${err?.message || err}`);
                    }
                },
            }, '⚡ 一键生成并应用'),
        ]),
    ]);

    container.appendChild(el('div', { class: 'ps-wizard-shell' }, [banner, step1, step2, step3]));
}
