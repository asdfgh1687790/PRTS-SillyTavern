/**
 * Preset Stitcher — Tab 3: Recipes & Upstream Hot-Upgrade (Auto-detects Newer Upstream Presets)
 */

import { planRecipeUpgrade } from '../core/recipe.js';
import { deepClone } from '../core/schema.js';
import {
    downloadJsonFile,
    ensureStore,
    getLiveCurrentPreset,
    listOpenAIPresetNames,
    notify,
    persistStore,
    pickJsonFile,
    saveOpenAIPresetSafe,
} from '../st-adapter.js';
import {
    clearEl,
    el,
    formatShortTime,
    renderLineDiffBox,
    suggestNewerPresetCandidate,
    tagBadge,
} from './dom-helpers.js';

export function renderRecipesTab(container, ctx) {
    clearEl(container);
    const state = ctx.state;
    const store = ensureStore();
    const presetNames = listOpenAIPresetNames();
    const presetLookup = ctx.getPresetsMap();

    if (!state.recipes.selectedId || !store.recipes.some(r => r.id === state.recipes.selectedId)) {
        state.recipes.selectedId = store.recipes[0]?.id || null;
        state.recipes.remap = {};
        state.recipes.lastPlan = null;
    }

    const selected = store.recipes.find(r => r.id === state.recipes.selectedId) || null;

    // Left pane: Recipe list
    const leftScroll = el('div', { class: 'ps-pane-scroll' });
    if (store.recipes.length === 0) {
        leftScroll.appendChild(el('div', { class: 'ps-empty' }, '暂无已保存配方。在「⚡ 一键换件」或「🧵 专业缝合台」生成预设后会自动记住配方，以后上游预设出新版时可直接一键热更新。'));
    } else {
        const frag = document.createDocumentFragment();
        for (const rcp of store.recipes) {
            const isSel = rcp.id === state.recipes.selectedId;
            const sources = Array.from(new Set([...(rcp.sourcePresets || []), rcp.workspace?.basePreset].filter(Boolean)));
            const hasNewerUpstream = sources.some((s) => Boolean(suggestNewerPresetCandidate(s, presetNames)));

            frag.appendChild(el('div', {
                class: `ps-card ${isSel ? 'is-selected' : ''}`,
                style: { cursor: 'pointer' },
                onClick: () => {
                    state.recipes.selectedId = rcp.id;
                    state.recipes.remap = {};
                    state.recipes.lastPlan = null;
                    ctx.rerender();
                },
            }, [
                el('div', { class: 'ps-card-row' }, [
                    el('div', { class: 'ps-card-title' }, [
                        el('span', {}, rcp.name),
                        hasNewerUpstream ? tagBadge('发现疑似新版', 'warn') : null,
                    ]),
                    el('button', {
                        class: 'ps-btn ps-btn-sm ps-btn-danger',
                        onClick: (ev) => {
                            ev.stopPropagation();
                            if (!window.confirm(`确定删除配方「${rcp.name}」吗？（不会删除已生成的预设文件）`)) return;
                            store.recipes = store.recipes.filter(x => x.id !== rcp.id);
                            persistStore();
                            if (state.recipes.selectedId === rcp.id) {
                                state.recipes.selectedId = store.recipes[0]?.id || null;
                                state.recipes.lastPlan = null;
                            }
                            ctx.rerender();
                        },
                    }, '删'),
                ]),
                el('div', { class: 'ps-tags' }, [
                    tagBadge(`目标:${rcp.targetPresetName || '未指定'}`, 'info'),
                    tagBadge(`${rcp.workspace?.items?.length || 0} 块`, 'muted'),
                    tagBadge(`源:${sources.length}个`, 'muted'),
                    tagBadge(`更新:${formatShortTime(rcp.updatedAt)}`, 'muted'),
                ]),
            ]));
        }
        leftScroll.appendChild(frag);
    }

    const leftPane = el('div', { class: 'ps-pane' }, [
        el('div', { class: 'ps-pane-head' }, [
            el('span', {}, `配方库 (${store.recipes.length})`),
            el('div', { style: { display: 'flex', gap: '4px' } }, [
                el('button', {
                    class: 'ps-btn ps-btn-sm',
                    disabled: store.recipes.length === 0,
                    onClick: () => downloadJsonFile('preset-stitcher-recipes.json', { type: 'preset-stitcher-recipes', version: 1, recipes: store.recipes }),
                }, '导出'),
                el('button', {
                    class: 'ps-btn ps-btn-sm',
                    onClick: async () => {
                        try {
                            const picked = await pickJsonFile();
                            if (!picked) return;
                            const arr = Array.isArray(picked.data?.recipes) ? picked.data.recipes : (picked.data?.workspace ? [picked.data] : null);
                            if (!arr) throw new Error('无效的配方文件');
                            const existingIds = new Set(store.recipes.map(r => r.id));
                            let added = 0;
                            for (const r of arr) {
                                if (r && r.workspace && !existingIds.has(r.id)) {
                                    store.recipes.unshift(r);
                                    added++;
                                }
                            }
                            persistStore();
                            notify('success', `成功导入 ${added} 个配方`);
                            ctx.rerender();
                        } catch (err) {
                            notify('error', err.message);
                        }
                    },
                }, '导入'),
            ]),
        ]),
        leftScroll,
    ]);

    // Right pane: Selected Recipe upgrade mapper & 3-Way Diff reviewer
    const rightScroll = el('div', { class: 'ps-pane-scroll' });
    if (!selected) {
        rightScroll.appendChild(el('div', { class: 'ps-empty' }, '请在左侧选择一个配方'));
    } else {
        const sources = Array.from(new Set([
            ...(selected.sourcePresets || []),
            selected.workspace?.basePreset,
        ].filter(Boolean)));

        const autoSuggestions = {};
        for (const src of sources) {
            const cand = suggestNewerPresetCandidate(src, presetNames);
            if (cand) autoSuggestions[src] = cand;
        }
        const suggestionCount = Object.keys(autoSuggestions).length;

        const runPlanScan = () => {
            state.recipes.lastPlan = planRecipeUpgrade(selected, presetLookup, state.recipes.remap || {}, {
                currentPreset: getLiveCurrentPreset(),
                embedRecipeMeta: store.preferences.embedRecipeMeta !== false,
            });
            ctx.rerender();
        };

        rightScroll.appendChild(el('div', { class: 'ps-toolbar', style: { marginBottom: '4px' } }, [
            el('button', {
                class: 'ps-btn',
                onClick: () => {
                    state.workspace = deepClone(selected.workspace);
                    notify('info', `已将配方「${selected.name}」载入专业缝合台`);
                    ctx.switchTab('stitch');
                },
            }, '✏️ 去缝合台编辑'),
            suggestionCount > 0 ? el('button', {
                class: 'ps-btn ps-btn-primary',
                onClick: () => {
                    state.recipes.remap = { ...(state.recipes.remap || {}), ...autoSuggestions };
                    runPlanScan();
                    notify('info', `已自动匹配 ${suggestionCount} 个疑似新版上游预设并生成差异报告`);
                },
            }, `⚡ 一键匹配新版 (${suggestionCount}) 并扫描`) : null,
            el('button', {
                class: `ps-btn ${suggestionCount === 0 ? 'ps-btn-primary' : ''}`,
                onClick: runPlanScan,
            }, '🔍 扫描上游更新 & Diff'),
        ]));

        const mapRows = [];
        for (const src of sources) {
            const currentTarget = state.recipes.remap?.[src] || src;
            const existsInSt = presetNames.includes(currentTarget);
            const suggested = autoSuggestions[src];
            mapRows.push(el('span', { class: 'ps-kv-label' }, `${src} →`));
            mapRows.push(el('div', { class: 'ps-kv-val' }, [
                el('select', {
                    class: 'ps-select',
                    style: { flex: '1 1 150px', maxWidth: '100%', minWidth: '0' },
                    onChange: (e) => {
                        state.recipes.remap = state.recipes.remap || {};
                        state.recipes.remap[src] = e.target.value;
                        state.recipes.lastPlan = null;
                        ctx.rerender();
                    },
                }, [
                    !presetNames.includes(src) ? el('option', { value: src, selected: currentTarget === src }, `${src} (当前酒馆不存在)`) : null,
                    ...presetNames.map(n => el('option', { value: n, selected: n === currentTarget }, n)),
                ]),
                existsInSt ? tagBadge('可用', 'ok') : tagBadge('缺失源预设', 'err'),
                suggested && currentTarget !== suggested ? el('button', {
                    class: 'ps-btn ps-btn-sm',
                    onClick: () => {
                        state.recipes.remap = state.recipes.remap || {};
                        state.recipes.remap[src] = suggested;
                        state.recipes.lastPlan = null;
                        ctx.rerender();
                    },
                }, `切到 ${suggested}`) : null,
            ]));
        }

        rightScroll.appendChild(el('div', { class: 'ps-diag-box' }, [
            el('div', { style: { fontWeight: 600, fontSize: '12px' } }, '上游来源预设映射（上游出新版时，右侧切换为新版预设即可保留你的拼装并热更新）'),
            el('div', { class: 'ps-kv-grid' }, mapRows),
        ]));

        const plan = state.recipes.lastPlan;
        if (plan) {
            const hasAnyDiff = plan.totals.added + plan.totals.removed + plan.totals.modified
                + plan.totals.regexAdded + plan.totals.regexRemoved + plan.totals.regexModified > 0;

            const rebuildNameInput = el('input', {
                class: 'ps-input',
                type: 'text',
                value: selected.targetPresetName || selected.name,
                placeholder: '重建目标预设名',
                style: { width: '190px', fontWeight: 600 },
            });

            rightScroll.appendChild(el('div', { class: `ps-diag-box ${plan.missingSources.length > 0 ? 'is-err' : hasAnyDiff ? 'is-warn' : 'is-ok'}` }, [
                el('div', { class: 'ps-card-row', style: { flexWrap: 'wrap' } }, [
                    el('strong', {}, hasAnyDiff
                        ? `检测到 ${plan.totals.changedItems} 个切片有上游变更`
                        : '上游内容与配方当前版本一致（仍可一键重建预设）'),
                    el('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } }, [
                        rebuildNameInput,
                        el('button', {
                            class: 'ps-btn ps-btn-primary',
                            disabled: plan.missingSources.length > 0,
                            onClick: async () => {
                                const targetName = String(rebuildNameInput.value || '').trim();
                                if (!targetName) {
                                    notify('warning', '请填写重建的目标预设名');
                                    return;
                                }
                                try {
                                    const { savedName, backupName } = await saveOpenAIPresetSafe(targetName, plan.compiledPreset, {
                                        selectAfterSave: true,
                                        autoBackupIfExists: store.preferences.autoBackupOnOverwrite !== false,
                                        autoAllowRegex: plan.nextWorkspace.regexPolicy?.autoAllowPresetRegex !== false,
                                    });
                                    const idx = store.recipes.findIndex(r => r.id === selected.id);
                                    if (idx >= 0) {
                                        plan.nextRecipe.targetPresetName = savedName;
                                        store.recipes[idx] = plan.nextRecipe;
                                        persistStore();
                                    }
                                    ctx.invalidatePresetCache();
                                    state.recipes.remap = {};
                                    state.recipes.lastPlan = null;
                                    const bakMsg = backupName ? `（旧版已备份为 ${backupName}）` : '';
                                    notify('success', `热更新重建完成：「${savedName}」${bakMsg}`);
                                    ctx.rerender();
                                } catch (err) {
                                    notify('error', `热更新重建失败: ${err.message}`);
                                }
                            },
                        }, '🚀 一键热更重建（自动备份旧版）'),
                    ]),
                ]),
                el('div', { class: 'ps-tags' }, [
                    tagBadge(`新增条目 +${plan.totals.added}`, plan.totals.added > 0 ? 'ok' : 'muted'),
                    tagBadge(`修改条目 ~${plan.totals.modified}`, plan.totals.modified > 0 ? 'warn' : 'muted'),
                    tagBadge(`删除条目 -${plan.totals.removed}`, plan.totals.removed > 0 ? 'err' : 'muted'),
                    tagBadge(`正则 +${plan.totals.regexAdded} / ~${plan.totals.regexModified} / -${plan.totals.regexRemoved}`, 'info'),
                ]),
                plan.missingSources.length > 0
                    ? el('div', { style: { color: '#fca5a5', fontSize: '12px' } }, `缺失源预设: ${plan.missingSources.join(', ')}`)
                    : null,
            ]));

            const changedReports = plan.itemReports.filter(r => r.hasChanges || r.status === 'missing-source');
            if (changedReports.length === 0) {
                rightScroll.appendChild(el('div', { class: 'ps-empty' }, '所有切片均无内容差异'));
            } else {
                for (const rep of changedReports) {
                    const details = [];
                    for (const a of rep.added) {
                        details.push(el('div', { class: 'ps-entry-row' }, [tagBadge('新增', 'ok'), el('span', { class: 'ps-entry-name' }, a.name)]));
                    }
                    for (const rm of rep.removed) {
                        details.push(el('div', { class: 'ps-entry-row' }, [tagBadge('已移除', 'err'), el('span', { class: 'ps-entry-name' }, rm.name)]));
                    }
                    for (const mod of rep.modified) {
                        details.push(el('div', { class: 'ps-card', style: { padding: '5px 7px' } }, [
                            el('div', { class: 'ps-card-row' }, [
                                el('span', { style: { fontWeight: 600, fontSize: '12px' } }, `✏️ ${mod.newEntry.name}`),
                                tagBadge(`匹配:${mod.matchBy}`, 'muted'),
                            ]),
                            renderLineDiffBox(mod.lineDiff),
                        ]));
                    }
                    for (const ra of rep.regexAdded) {
                        details.push(el('div', { class: 'ps-entry-row' }, [tagBadge('新增正则', 'ok'), el('span', {}, ra.scriptName)]));
                    }
                    for (const rm of rep.regexModified) {
                        details.push(el('div', { class: 'ps-entry-row' }, [tagBadge('正则变更', 'warn'), el('span', {}, rm.after.scriptName)]));
                    }
                    for (const rd of rep.regexRemoved) {
                        details.push(el('div', { class: 'ps-entry-row' }, [tagBadge('移除正则', 'err'), el('span', {}, rd.scriptName)]));
                    }

                    rightScroll.appendChild(el('div', { class: 'ps-card' }, [
                        el('div', { class: 'ps-card-row' }, [
                            el('div', { class: 'ps-card-title' }, `${rep.title} (${rep.oldSource} → ${rep.newSource})`),
                            tagBadge(rep.status, rep.status === 'missing-source' ? 'err' : 'warn'),
                        ]),
                        ...details,
                    ]));
                }
            }
        }
    }

    const rightPane = el('div', { class: 'ps-pane' }, [
        el('div', { class: 'ps-pane-head' }, [
            el('span', {}, selected ? `热更新与 Diff：${selected.name}` : '热更新与 Diff'),
        ]),
        rightScroll,
    ]);

    container.appendChild(el('div', { class: 'ps-grid-2' }, [leftPane, rightPane]));
}
