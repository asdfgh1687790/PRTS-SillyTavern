/**
 * Preset Stitcher — Tab 2: Professional Stitching Workbench
 * Upgraded with cached donor splits, inline multi-line entry editor, collapsible advanced params,
 * and 1-click "Fix All Variable Dependencies".
 */

import {
    createLibraryItem,
    createSliceItem,
    diagnoseWorkspace,
    stitchPreset,
} from '../core/stitcher.js';
import { createCompactRecipeMeta, createRecipeFromWorkspace } from '../core/recipe.js';
import { estimateTokens } from '../core/schema.js';
import {
    ensureStore,
    getLiveCurrentPreset,
    listOpenAIPresetNames,
    notify,
    persistStore,
    saveOpenAIPresetSafe,
} from '../st-adapter.js';
import { clearEl, el, tagBadge } from './dom-helpers.js';

export function renderStitchTab(container, ctx) {
    clearEl(container);
    const state = ctx.state;
    const store = ensureStore();
    const presetNames = listOpenAIPresetNames();
    const presetLookup = ctx.getPresetsMap();

    // Ensure workspace exists
    if (!state.workspace) {
        const defaultName = ctx.getDefaultPresetName();
        const split = defaultName ? ctx.getSplitForPreset(defaultName, 'standard') : null;
        if (split) {
            ctx.loadPresetAsBaseWorkspace(defaultName, split);
        } else {
            state.workspace = {
                targetName: '新缝合预设',
                basePreset: defaultName || '',
                paramPolicy: { sampling: defaultName || '', format: defaultName || '', connection: '__keep_base__' },
                regexPolicy: { includeBaseRegex: true, mergeStrategy: 'prefer-later', autoAllowPresetRegex: true, extraExcludedIds: [], baseRegexScripts: [] },
                items: [],
            };
        }
    }

    const ws = state.workspace;
    const diagnosis = diagnoseWorkspace(ws, presetLookup, { activeOnly: state.stitch.diagActiveOnly });

    const targetInput = el('input', {
        class: 'ps-input',
        type: 'text',
        value: ws.targetName || '',
        placeholder: '输入输出预设名',
        style: { flex: '1 1 150px', maxWidth: '220px', minWidth: '120px', fontWeight: 600 },
        onInput: (e) => {
            ws.targetName = e.target.value;
        },
    });

    const makeSourceSelect = (currentVal, includeSpecial, onChange) => {
        const opts = [];
        if (includeSpecial) {
            opts.push(el('option', { value: '__keep_base__', selected: currentVal === '__keep_base__' }, '跟随底板'));
            opts.push(el('option', { value: '__current__', selected: currentVal === '__current__' }, '跟随当前酒馆连接'));
        }
        for (const n of presetNames) {
            opts.push(el('option', { value: n, selected: currentVal === n }, n));
        }
        return el('select', { class: 'ps-select', style: { maxWidth: '165px', minWidth: '0' }, onChange }, opts);
    };

    const toolbar = el('div', { class: 'ps-toolbar' }, [
        el('span', {}, '输出预设名:'),
        targetInput,
        el('span', {}, '底板:'),
        makeSourceSelect(ws.basePreset, false, (e) => {
            ws.basePreset = e.target.value;
            ctx.rerender();
        }),
        el('button', {
            class: `ps-btn ${state.stitch.showAdvancedParams ? 'ps-btn-primary' : ''}`,
            onClick: () => {
                state.stitch.showAdvancedParams = !state.stitch.showAdvancedParams;
                ctx.rerender();
            },
        }, state.stitch.showAdvancedParams ? '收起高级参数 ▴' : '高级参数/正则选项 ▾'),
        el('button', {
            class: 'ps-btn',
            title: '直接按当前输出预设名保存为可热更新配方',
            onClick: () => {
                const recipeName = String(ws.targetName || '我的缝合配方').trim();
                const existing = store.recipes.find(r => r.name === recipeName);
                const rcp = createRecipeFromWorkspace(
                    ws,
                    existing ? { id: existing.id, name: recipeName, createdAt: existing.createdAt } : { name: recipeName },
                );
                if (existing) {
                    store.recipes[store.recipes.indexOf(existing)] = rcp;
                } else {
                    store.recipes.unshift(rcp);
                }
                persistStore();
                notify('success', `配方已保存为「${rcp.name}」（下次上游更新可一键热更）`);
                ctx.rerender();
            },
        }, '📜 存为配方'),
        el('button', {
            class: 'ps-btn ps-btn-primary',
            onClick: async () => {
                const name = String(ws.targetName || '').trim();
                if (!name) {
                    notify('warning', '请先填写输出预设名称');
                    return;
                }
                try {
                    const rcp = createRecipeFromWorkspace(ws, { name });
                    const { preset } = stitchPreset(ws, presetLookup, {
                        currentPreset: getLiveCurrentPreset(),
                        embedRecipeMeta: store.preferences.embedRecipeMeta !== false,
                        recipeMeta: createCompactRecipeMeta(rcp),
                    });

                    const { savedName, backupName } = await saveOpenAIPresetSafe(name, preset, {
                        selectAfterSave: state.stitch.selectAfterSave,
                        autoBackupIfExists: store.preferences.autoBackupOnOverwrite !== false,
                        autoAllowRegex: ws.regexPolicy.autoAllowPresetRegex !== false,
                    });

                    if (state.stitch.alsoSaveRecipe) {
                        rcp.targetPresetName = savedName;
                        rcp.lastBuiltAt = new Date().toISOString();
                        const idx = store.recipes.findIndex(r => r.targetPresetName === savedName);
                        if (idx >= 0) {
                            rcp.id = store.recipes[idx].id;
                            rcp.createdAt = store.recipes[idx].createdAt;
                            store.recipes[idx] = rcp;
                        } else {
                            store.recipes.unshift(rcp);
                        }
                        persistStore();
                    }

                    ctx.invalidatePresetCache();
                    const extra = backupName ? `（已自动备份旧版为 ${backupName}）` : '';
                    notify('success', `缝合预设「${savedName}」已写入酒馆！共 ${preset.prompts.length} 条 prompt、${preset.extensions?.regex_scripts?.length || 0} 条正则 ${extra}`);
                    ctx.rerender();
                } catch (err) {
                    notify('error', `保存失败: ${err.message}`);
                }
            },
        }, '💾 生成并写入酒馆'),
    ]);

    const advancedBar = state.stitch.showAdvancedParams
        ? el('div', { class: 'ps-toolbar ps-advanced-drawer' }, [
            el('span', {}, '采样参数来源:'),
            makeSourceSelect(ws.paramPolicy.sampling, false, (e) => { ws.paramPolicy.sampling = e.target.value; ctx.rerender(); }),
            el('span', {}, '格式参数来源:'),
            makeSourceSelect(ws.paramPolicy.format, false, (e) => { ws.paramPolicy.format = e.target.value; ctx.rerender(); }),
            el('span', {}, '连接配置:'),
            makeSourceSelect(ws.paramPolicy.connection, true, (e) => { ws.paramPolicy.connection = e.target.value; ctx.rerender(); }),
            el('label', { class: 'ps-check-inline' }, [
                el('input', {
                    type: 'checkbox',
                    checked: state.stitch.selectAfterSave,
                    onChange: (e) => { state.stitch.selectAfterSave = e.target.checked; },
                }),
                '写入后立即启用',
            ]),
            el('label', { class: 'ps-check-inline' }, [
                el('input', {
                    type: 'checkbox',
                    checked: state.stitch.alsoSaveRecipe,
                    onChange: (e) => { state.stitch.alsoSaveRecipe = e.target.checked; },
                }),
                '同步保存热更配方',
            ]),
            el('label', { class: 'ps-check-inline' }, [
                el('input', {
                    type: 'checkbox',
                    checked: ws.regexPolicy.includeBaseRegex,
                    onChange: (e) => { ws.regexPolicy.includeBaseRegex = e.target.checked; ctx.rerender(); },
                }),
                '继承底板正则',
            ]),
            el('label', { class: 'ps-check-inline' }, [
                el('input', {
                    type: 'checkbox',
                    checked: ws.regexPolicy.autoAllowPresetRegex,
                    onChange: (e) => { ws.regexPolicy.autoAllowPresetRegex = e.target.checked; },
                }),
                '自动加入正则白名单',
            ]),
        ])
        : null;

    // LEFT PANE: Quick Source Picker (cached splits + in-place search without losing focus)
    const pickerSource = (state.stitch.pickerSource && presetNames.includes(state.stitch.pickerSource))
        ? state.stitch.pickerSource
        : (presetNames[0] || '');
    const leftScroll = el('div', { class: 'ps-pane-scroll' });
    const leftListHost = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });

    const leftModeBar = el('div', { class: 'ps-subtabs' }, [
        el('button', {
            class: `ps-btn ps-btn-sm ${state.stitch.pickerTab === 'preset' ? 'ps-btn-primary' : ''}`,
            onClick: () => { state.stitch.pickerTab = 'preset'; ctx.rerender(); },
        }, '从预设抽块'),
        el('button', {
            class: `ps-btn ps-btn-sm ${state.stitch.pickerTab === 'library' ? 'ps-btn-primary' : ''}`,
            onClick: () => { state.stitch.pickerTab = 'library'; ctx.rerender(); },
        }, `积木库 (${store.library.length})`),
    ]);

    const renderPickerList = () => {
        clearEl(leftListHost);
        const q = String(state.stitch.pickerSearch || '').trim().toLowerCase();
        const frag = document.createDocumentFragment();

        if (state.stitch.pickerTab === 'preset') {
            const srcSplit = pickerSource ? ctx.getSplitForPreset(pickerSource, 'standard') : null;
            const blocks = (srcSplit?.blocks || []).filter((blk) =>
                !q || blk.title.toLowerCase().includes(q) || blk.categoryLabel.toLowerCase().includes(q),
            );
            if (blocks.length === 0) {
                leftListHost.appendChild(el('div', { class: 'ps-empty' }, '无可抽取的切块'));
                return;
            }
            for (const blk of blocks) {
                frag.appendChild(el('div', { class: 'ps-card' }, [
                    el('div', { class: 'ps-card-row' }, [
                        el('div', { class: 'ps-card-title', style: { fontSize: '12px' } }, [
                            el('span', { class: 'ps-dot', style: { background: blk.categoryColor } }),
                            el('span', {}, blk.title),
                        ]),
                        el('button', {
                            class: 'ps-btn ps-btn-sm',
                            onClick: () => {
                                ws.items.push(createSliceItem({
                                    title: blk.title,
                                    sourcePreset: pickerSource,
                                    entries: blk.entries,
                                    linkedRegex: blk.linkedRegex,
                                    category: blk.category,
                                    zone: blk.zone,
                                    headerEntryId: blk.headerEntryId,
                                }));
                                ctx.rerender();
                            },
                        }, '+ 插入'),
                    ]),
                    el('div', { class: 'ps-tags' }, [
                        tagBadge(`${blk.enabledCount}/${blk.totalCount}`, 'muted'),
                        blk.linkedRegex.length > 0 ? tagBadge(`正则${blk.linkedRegex.length}`, 'warn') : null,
                    ]),
                ]));
            }
        } else {
            const mods = store.library.filter((m) => !q || String(m.name || '').toLowerCase().includes(q));
            if (mods.length === 0) {
                leftListHost.appendChild(el('div', { class: 'ps-empty' }, '积木库暂无匹配模块，可先在「拆解与积木库」页保存'));
                return;
            }
            for (const mod of mods) {
                frag.appendChild(el('div', { class: 'ps-card' }, [
                    el('div', { class: 'ps-card-row' }, [
                        el('div', { class: 'ps-card-title', style: { fontSize: '12px' } }, mod.name),
                        el('button', {
                            class: 'ps-btn ps-btn-sm ps-btn-primary',
                            onClick: () => {
                                ws.items.push(createLibraryItem(mod));
                                ctx.rerender();
                            },
                        }, '+ 插入'),
                    ]),
                    el('div', { class: 'ps-tags' }, [
                        tagBadge(mod.categoryLabel || '通用', 'info'),
                        tagBadge(`${mod.entries?.length || 0} 条`, 'muted'),
                        (mod.regexScripts?.length || 0) > 0 ? tagBadge(`正则${mod.regexScripts.length}`, 'warn') : null,
                    ]),
                ]));
            }
        }
        leftListHost.appendChild(frag);
    };

    if (state.stitch.pickerTab === 'preset') {
        leftScroll.appendChild(el('select', {
            class: 'ps-select',
            style: { width: '100%' },
            onChange: (e) => {
                state.stitch.pickerSource = e.target.value;
                renderPickerList();
            },
        }, presetNames.map(n => el('option', { value: n, selected: n === pickerSource }, n))));
    }

    leftScroll.appendChild(el('input', {
        class: 'ps-input',
        type: 'text',
        placeholder: '筛选素材块…',
        value: state.stitch.pickerSearch || '',
        style: { width: '100%' },
        onInput: (e) => {
            state.stitch.pickerSearch = e.target.value;
            renderPickerList();
        },
    }));
    renderPickerList();
    leftScroll.appendChild(leftListHost);

    const leftPane = el('div', { class: 'ps-pane' }, [
        el('div', { class: 'ps-pane-head' }, [el('span', {}, '素材源'), leftModeBar]),
        leftScroll,
    ]);

    // CENTER PANE: Assembly Canvas with inline multi-line content editor
    const centerScroll = el('div', { class: 'ps-pane-scroll' });
    if (ws.items.length === 0) {
        centerScroll.appendChild(el('div', { class: 'ps-empty' }, '装配画布为空。可从左侧插入切块/积木，或去「⚡ 一键换件」三步生成。'));
    } else {
        const frag = document.createDocumentFragment();
        ws.items.forEach((item, idx) => {
            const expanded = state.stitch.expandedItemId === item.itemId;
            const enabledInItem = (item.entries || []).filter(e => {
                if (Object.prototype.hasOwnProperty.call(item.enabledOverrides || {}, e.identifier)) {
                    return Boolean(item.enabledOverrides[e.identifier]);
                }
                return e.enabled;
            }).length;

            const cardChildren = [
                el('div', { class: 'ps-card-row' }, [
                    el('div', {
                        class: 'ps-card-title',
                        style: { cursor: 'pointer' },
                        onClick: () => {
                            state.stitch.expandedItemId = expanded ? null : item.itemId;
                            state.stitch.editingEntryKey = null;
                            ctx.rerender();
                        },
                    }, [
                        el('span', { style: { opacity: 0.6, fontSize: '11px' } }, `#${idx + 1}`),
                        el('span', {}, expanded ? '▾' : '▸'),
                        el('span', {}, item.title),
                    ]),
                    el('div', { style: { display: 'flex', gap: '3px', flexShrink: 0 } }, [
                        el('button', {
                            class: 'ps-btn ps-btn-sm',
                            disabled: idx === 0,
                            title: '上移',
                            onClick: () => {
                                [ws.items[idx - 1], ws.items[idx]] = [ws.items[idx], ws.items[idx - 1]];
                                ctx.rerender();
                            },
                        }, '↑'),
                        el('button', {
                            class: 'ps-btn ps-btn-sm',
                            disabled: idx === ws.items.length - 1,
                            title: '下移',
                            onClick: () => {
                                [ws.items[idx + 1], ws.items[idx]] = [ws.items[idx], ws.items[idx + 1]];
                                ctx.rerender();
                            },
                        }, '↓'),
                        el('button', {
                            class: 'ps-btn ps-btn-sm ps-btn-danger',
                            title: '移除此块',
                            onClick: () => {
                                ws.items.splice(idx, 1);
                                ctx.rerender();
                            },
                        }, '✕'),
                    ]),
                ]),
                el('div', { class: 'ps-tags' }, [
                    tagBadge(item.kind === 'library-module' ? '积木' : `源:${item.sourcePreset || '未知'}`, item.kind === 'library-module' ? 'info' : 'muted'),
                    tagBadge(`${enabledInItem}/${item.entries?.length || 0} 启用`, enabledInItem > 0 ? 'ok' : 'muted'),
                    item.varNamespace ? tagBadge(`命名空间:${item.varNamespace}_*`, 'warn') : null,
                    (item.regexScripts?.length || 0) > 0
                        ? tagBadge(item.includeRegex ? `联动正则 ${item.regexScripts.length}` : '已关闭联动正则', item.includeRegex ? 'warn' : 'muted')
                        : null,
                ]),
            ];

            if (expanded) {
                const nsInput = el('input', {
                    class: 'ps-input',
                    type: 'text',
                    placeholder: '可选变量前缀（防同名变量冲突）',
                    value: item.varNamespace || '',
                    style: { width: '185px', fontSize: '11.5px' },
                    onChange: (e) => {
                        item.varNamespace = e.target.value.trim();
                        ctx.rerender();
                    },
                });
                cardChildren.push(el('div', { class: 'ps-toolbar', style: { margin: '4px 0', fontSize: '11.5px' } }, [
                    el('span', {}, '变量隔离前缀:'),
                    nsInput,
                    el('label', { class: 'ps-check-inline' }, [
                        el('input', {
                            type: 'checkbox',
                            checked: item.includeRegex !== false,
                            onChange: (e) => {
                                item.includeRegex = e.target.checked;
                                ctx.rerender();
                            },
                        }),
                        `带入本块正则(${item.regexScripts?.length || 0})`,
                    ]),
                ]));

                const listEl = el('div', { class: 'ps-entry-list' });
                for (const entry of item.entries || []) {
                    const effectiveEnabled = Object.prototype.hasOwnProperty.call(item.enabledOverrides || {}, entry.identifier)
                        ? Boolean(item.enabledOverrides[entry.identifier])
                        : Boolean(entry.enabled);
                    const hasContentOverride = Object.prototype.hasOwnProperty.call(item.contentOverrides || {}, entry.identifier);
                    const editKey = `${item.itemId}::${entry.identifier}`;
                    const isEditing = state.stitch.editingEntryKey === editKey;

                    listEl.appendChild(el('div', { class: `ps-entry-row ${effectiveEnabled ? '' : 'is-disabled'}` }, [
                        el('label', { class: 'ps-entry-main', style: { cursor: 'pointer' } }, [
                            el('input', {
                                type: 'checkbox',
                                checked: effectiveEnabled,
                                onChange: (e) => {
                                    item.enabledOverrides = item.enabledOverrides || {};
                                    item.enabledOverrides[entry.identifier] = e.target.checked;
                                    ctx.rerender();
                                },
                            }),
                            entry.marker ? tagBadge('MARKER', 'info') : null,
                            el('span', { class: 'ps-entry-name', title: entry.name }, entry.name),
                            hasContentOverride ? tagBadge('已改写', 'warn') : null,
                        ]),
                        !entry.marker ? el('button', {
                            class: `ps-btn ps-btn-sm ${isEditing ? 'ps-btn-primary' : ''}`,
                            onClick: () => {
                                state.stitch.editingEntryKey = isEditing ? null : editKey;
                                ctx.rerender();
                            },
                        }, isEditing ? '收起' : '改正文') : null,
                    ]));

                    if (isEditing) {
                        const cur = hasContentOverride ? item.contentOverrides[entry.identifier] : (entry.content || '');
                        const ta = el('textarea', { class: 'ps-textarea', value: cur });
                        listEl.appendChild(el('div', { class: 'ps-inline-editor' }, [
                            ta,
                            el('div', { class: 'ps-toolbar', style: { marginBottom: 0, justifyContent: 'flex-end' } }, [
                                hasContentOverride ? el('button', {
                                    class: 'ps-btn ps-btn-sm',
                                    onClick: () => {
                                        delete item.contentOverrides[entry.identifier];
                                        state.stitch.editingEntryKey = null;
                                        ctx.rerender();
                                    },
                                }, '恢复原文') : null,
                                el('button', {
                                    class: 'ps-btn ps-btn-sm',
                                    onClick: () => {
                                        state.stitch.editingEntryKey = null;
                                        ctx.rerender();
                                    },
                                }, '取消'),
                                el('button', {
                                    class: 'ps-btn ps-btn-sm ps-btn-primary',
                                    onClick: () => {
                                        item.contentOverrides = item.contentOverrides || {};
                                        item.contentOverrides[entry.identifier] = ta.value;
                                        state.stitch.editingEntryKey = null;
                                        notify('success', `已更新「${entry.name}」正文`);
                                        ctx.rerender();
                                    },
                                }, '保存正文'),
                            ]),
                        ]));
                    }
                }
                cardChildren.push(listEl);
            }

            frag.appendChild(el('div', { class: `ps-card ${expanded ? 'is-selected' : ''}` }, cardChildren));
        });
        centerScroll.appendChild(frag);
    }

    const totalEnabledEntries = diagnosis.entries.filter(e => e.enabled).length;
    const totalActiveTokens = estimateTokens(diagnosis.entries.filter(e => e.enabled).map(e => e.content).join('\n'));

    const centerPane = el('div', { class: 'ps-pane' }, [
        el('div', { class: 'ps-pane-head' }, [
            el('span', {}, `缝合装配画布 (${ws.items.length} 块 · ${totalEnabledEntries}/${diagnosis.entries.length} 条 · ~${totalActiveTokens} tok)`),
            el('button', {
                class: 'ps-btn ps-btn-sm ps-btn-danger',
                disabled: ws.items.length === 0,
                onClick: () => {
                    ws.items = [];
                    ctx.rerender();
                },
            }, '清空画布'),
        ]),
        centerScroll,
    ]);

    // RIGHT PANE: Health Diagnostics (Variables + Regex linkage + Final Preview)
    const rightScroll = el('div', { class: 'ps-pane-scroll' });
    const varIssueBadge = diagnosis.pipeline.summary.missingResetCount
        + diagnosis.pipeline.summary.missingConsumerCount
        + diagnosis.pipeline.summary.conflictCount;
    const rightTabBar = el('div', { class: 'ps-subtabs' }, [
        el('button', {
            class: `ps-btn ps-btn-sm ${state.stitch.rightTab === 'vars' ? 'ps-btn-primary' : ''}`,
            onClick: () => { state.stitch.rightTab = 'vars'; ctx.rerender(); },
        }, `变量诊断 (${varIssueBadge})`),
        el('button', {
            class: `ps-btn ps-btn-sm ${state.stitch.rightTab === 'regex' ? 'ps-btn-primary' : ''}`,
            onClick: () => { state.stitch.rightTab = 'regex'; ctx.rerender(); },
        }, `正则联动 (${diagnosis.regex.scripts.length})`),
        el('button', {
            class: `ps-btn ps-btn-sm ${state.stitch.rightTab === 'order' ? 'ps-btn-primary' : ''}`,
            onClick: () => { state.stitch.rightTab = 'order'; ctx.rerender(); },
        }, '顺序预览'),
    ]);

    if (state.stitch.rightTab === 'vars') {
        const d = diagnosis.pipeline.diagnostics;
        rightScroll.appendChild(el('label', { class: 'ps-check-inline', style: { fontSize: '12px' } }, [
            el('input', {
                type: 'checkbox',
                checked: state.stitch.diagActiveOnly,
                onChange: (e) => {
                    state.stitch.diagActiveOnly = e.target.checked;
                    ctx.rerender();
                },
            }),
            '仅诊断当前已启用的条目',
        ]));

        const issueCount = d.missingReset.length + d.missingConsumer.length + d.missingProducer.length + d.orderInversion.length + d.crossPresetConflict.length;
        rightScroll.appendChild(el('div', { class: `ps-diag-box ${issueCount === 0 ? 'is-ok' : 'is-warn'}` }, [
            el('div', { class: 'ps-card-row' }, [
                el('div', { style: { fontWeight: 600 } }, issueCount === 0
                    ? `✅ 变量管线健康（共 ${diagnosis.pipeline.summary.totalVars} 个变量）`
                    : `⚠️ 检测到 ${issueCount} 项变量依赖提醒`),
                diagnosis.quickFixes.length > 0 ? el('button', {
                    class: 'ps-btn ps-btn-sm ps-btn-primary',
                    onClick: () => {
                        let totalPulled = 0;
                        for (const fix of diagnosis.quickFixes) {
                            const item = createSliceItem({
                                title: `[补全] ${fix.sourcePreset} (${fix.entries.length}条)`,
                                sourcePreset: fix.sourcePreset,
                                entries: fix.entries,
                                linkedRegex: [],
                                category: fix.type === 'pull_reset' ? 'var_reset' : 'post_assembly',
                                zone: fix.type === 'pull_reset' ? 'pre_history' : 'post_history',
                            });
                            if (fix.type === 'pull_reset') ws.items.unshift(item);
                            else ws.items.push(item);
                            totalPulled += fix.entries.length;
                        }
                        notify('success', `已一键补全 ${diagnosis.quickFixes.length} 组依赖（共 ${totalPulled} 条）`);
                        ctx.rerender();
                    },
                }, `🔧 一键全修 (${diagnosis.quickFixes.length})`) : null,
            ]),
            diagnosis.uuidRemaps.length > 0 ? el('div', { style: { fontSize: '11.5px', opacity: 0.85 } }, `• 将自动重映射 ${diagnosis.uuidRemaps.length} 个重复自定义 UUID`) : null,
            diagnosis.skippedSystemDupes.length > 0 ? el('div', { style: { fontSize: '11.5px', opacity: 0.85 } }, `• 已自动合并 ${diagnosis.skippedSystemDupes.length} 个重复系统 Marker`) : null,
        ]));

        for (const fix of diagnosis.quickFixes) {
            const labelMap = {
                pull_reset: '补全上游清空条目',
                pull_consumer: '补全下游装配(getvar)条目',
                pull_producer: '补全上游写入条目',
            };
            rightScroll.appendChild(el('div', { class: 'ps-diag-box is-warn' }, [
                el('div', { class: 'ps-card-row' }, [
                    el('strong', { style: { fontSize: '12px' } }, `🔧 ${labelMap[fix.type] || fix.type}`),
                    el('button', {
                        class: 'ps-btn ps-btn-sm ps-btn-primary',
                        onClick: () => {
                            const item = createSliceItem({
                                title: `[补全] ${fix.sourcePreset} (${fix.entries.length}条)`,
                                sourcePreset: fix.sourcePreset,
                                entries: fix.entries,
                                linkedRegex: [],
                                category: fix.type === 'pull_reset' ? 'var_reset' : 'post_assembly',
                                zone: fix.type === 'pull_reset' ? 'pre_history' : 'post_history',
                            });
                            if (fix.type === 'pull_reset') ws.items.unshift(item);
                            else ws.items.push(item);
                            notify('success', `已从「${fix.sourcePreset}」补全 ${fix.entries.length} 条配套条目`);
                            ctx.rerender();
                        },
                    }, `拉取 (${fix.entries.length}条)`),
                ]),
                el('div', { style: { fontSize: '11.5px', opacity: 0.82 } }, `来源: ${fix.sourcePreset} → ${fix.entries.map(e => e.name).join('、')}`),
            ]));
        }

        const renderDiagList = (title, items, variant, formatter) => {
            if (!items || items.length === 0) return;
            rightScroll.appendChild(el('div', { class: `ps-diag-box is-${variant}` }, [
                el('div', { style: { fontWeight: 600, fontSize: '12px' } }, `${title} (${items.length})`),
                ...items.slice(0, 15).map(item => el('div', { style: { fontSize: '11.5px' } }, formatter(item))),
            ]));
        };

        renderDiagList('跨预设同名变量冲突', d.crossPresetConflict, 'err', x =>
            `• ${x.varName} — 同时被 [${x.sources.join(', ')}] 写入（展开中间对应块可设隔离前缀）`);
        renderDiagList('顺序倒置（先读后写）', d.orderInversion, 'err', x =>
            `• ${x.varName} — 读取于「${x.lastRead?.name}」，写入于「${x.firstWrite?.name}」`);
        renderDiagList('addvar 缺少前置清空', d.missingReset, 'warn', x =>
            `• ${x.varName} — 首次累积于「${x.firstAdd?.name}」`);
        renderDiagList('写入后未被 getvar 消费', d.missingConsumer, 'warn', x =>
            `• ${x.varName} — 写入于 ${x.writers.slice(0, 2).map(w => w.name).join('、')}`);
        renderDiagList('缺失上游写入', d.missingProducer, 'warn', x =>
            `• ${x.varName} — 消费于 ${x.readers.slice(0, 2).map(r => r.name).join('、')}`);
        renderDiagList('外部 / 世界书变量依赖（正常）', d.externalVars, 'ok', x =>
            `• ${x.varName} — 读取于 ${x.readers.slice(0, 2).map(r => r.name).join('、')}`);
    } else if (state.stitch.rightTab === 'regex') {
        rightScroll.appendChild(el('div', { class: 'ps-toolbar', style: { marginBottom: '4px' } }, [
            el('span', { style: { fontSize: '12px' } }, '合并策略:'),
            el('select', {
                class: 'ps-select',
                onChange: (e) => {
                    ws.regexPolicy.mergeStrategy = e.target.value;
                    ctx.rerender();
                },
            }, [
                el('option', { value: 'prefer-later', selected: ws.regexPolicy.mergeStrategy === 'prefer-later' }, '后块覆盖先块（默认）'),
                el('option', { value: 'prefer-earlier', selected: ws.regexPolicy.mergeStrategy === 'prefer-earlier' }, '保留先出现的规则'),
                el('option', { value: 'keep-all', selected: ws.regexPolicy.mergeStrategy === 'keep-all' }, '全部保留不去重'),
            ]),
        ]));

        if (diagnosis.regex.scripts.length === 0) {
            rightScroll.appendChild(el('div', { class: 'ps-empty' }, '当前缝合产物不含内置正则脚本'));
        } else {
            for (const script of diagnosis.regex.scripts) {
                const key = script.id || script.scriptName;
                const prov = diagnosis.regex.provenance.get(key) || '';
                const scope = script.markdownOnly && script.promptOnly
                    ? '双端'
                    : script.markdownOnly
                        ? '美化'
                        : script.promptOnly
                            ? '发AI'
                            : '其他';
                rightScroll.appendChild(el('div', { class: `ps-entry-row ${script.disabled ? 'is-disabled' : ''}` }, [
                    el('div', { class: 'ps-entry-main' }, [
                        tagBadge(scope, 'info'),
                        el('span', { class: 'ps-entry-name', title: `${script.scriptName}\n${script.findRegex}` }, script.scriptName || '(分隔/未命名)'),
                    ]),
                    el('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 } }, [
                        prov ? tagBadge(prov, 'muted') : null,
                        el('button', {
                            class: 'ps-btn ps-btn-sm ps-btn-danger',
                            title: '从本次缝合结果中排除此正则',
                            onClick: () => {
                                ws.regexPolicy.extraExcludedIds = ws.regexPolicy.extraExcludedIds || [];
                                if (!ws.regexPolicy.extraExcludedIds.includes(key)) {
                                    ws.regexPolicy.extraExcludedIds.push(key);
                                }
                                ctx.rerender();
                            },
                        }, '排除'),
                    ]),
                ]));
            }
        }
        if ((ws.regexPolicy.extraExcludedIds?.length || 0) > 0) {
            rightScroll.appendChild(el('button', {
                class: 'ps-btn ps-btn-sm',
                onClick: () => {
                    ws.regexPolicy.extraExcludedIds = [];
                    ctx.rerender();
                },
            }, `恢复已排除的 ${ws.regexPolicy.extraExcludedIds.length} 条正则`));
        }
    } else {
        const activeOnly = diagnosis.entries.filter(e => e.enabled);
        rightScroll.appendChild(el('div', { style: { fontSize: '12px', opacity: 0.8 } }, `实际发送序列（共 ${activeOnly.length} 条启用 / ${diagnosis.entries.length} 总计）:`));
        const frag = document.createDocumentFragment();
        activeOnly.forEach((e, idx) => {
            frag.appendChild(el('div', { class: 'ps-entry-row' }, [
                el('div', { class: 'ps-entry-main' }, [
                    el('span', { style: { opacity: 0.55, width: '24px' } }, `${idx + 1}.`),
                    e.marker ? tagBadge('MARKER', 'info') : tagBadge(e.role || 'sys', 'muted'),
                    e.injection_position === 1 ? tagBadge(`@${e.injection_depth}`, 'warn') : null,
                    el('span', { class: 'ps-entry-name' }, e.name),
                ]),
                e.content ? tagBadge(`${e.content.length}字`, 'muted') : null,
            ]));
        });
        rightScroll.appendChild(frag);
    }

    const rightPane = el('div', { class: 'ps-pane' }, [
        el('div', { class: 'ps-pane-head' }, [rightTabBar]),
        rightScroll,
    ]);

    container.appendChild(toolbar);
    if (advancedBar) container.appendChild(advancedBar);
    container.appendChild(el('div', { class: 'ps-grid-3' }, [leftPane, centerPane, rightPane]));
}
