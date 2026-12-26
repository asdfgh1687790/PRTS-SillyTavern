/**
 * Preset Stitcher — Tab 1: Smart Split & Reusable Module Library (Cached + Zero-Prompt UX)
 */

import {
    CATEGORY_META,
    createLibraryModule,
    mergeAdjacentBlocks,
    splitBlockAt,
} from '../core/splitter.js';
import { createLibraryItem, createSliceItem } from '../core/stitcher.js';
import {
    downloadJsonFile,
    ensureStore,
    listOpenAIPresetNames,
    notify,
    persistStore,
    pickJsonFile,
} from '../st-adapter.js';
import { clearEl, el, formatShortTime, tagBadge } from './dom-helpers.js';

export function renderSplitTab(container, ctx) {
    clearEl(container);
    const state = ctx.state;
    const presetNames = listOpenAIPresetNames();

    if (!state.split.presetName || !presetNames.includes(state.split.presetName)) {
        state.split.presetName = ctx.getDefaultPresetName();
        state.split.splitResult = null;
        state.split.selectedBlockId = null;
    }

    const ensureSplitData = (force = false) => {
        if (!force && state.split.splitResult && state.split.splitResult.presetName === state.split.presetName) {
            return state.split.splitResult;
        }
        const res = ctx.getSplitForPreset(state.split.presetName, state.split.granularity, {
            force,
            useLive: state.split.useLive,
        });
        state.split.splitResult = res;
        if (res && !res.blocks.some(b => b.id === state.split.selectedBlockId)) {
            state.split.selectedBlockId = res.blocks[0]?.id || null;
        }
        return res;
    };

    const splitData = ensureSplitData();
    const store = ensureStore();

    // Left pane scroll container & count label (updated in-place when searching so input keeps focus)
    const leftScroll = el('div', { class: 'ps-pane-scroll' });
    const leftCountEl = el('span', {}, '');

    const renderBlockList = () => {
        clearEl(leftScroll);
        const allBlocks = splitData?.blocks || [];
        const q = String(state.split.search || '').trim().toLowerCase();
        const filteredBlocks = allBlocks.filter(blk => {
            if (state.split.categoryFilter !== 'all' && blk.category !== state.split.categoryFilter) return false;
            if (!q) return true;
            if (blk.title.toLowerCase().includes(q)) return true;
            if (blk.entries.some(e => e.name.toLowerCase().includes(q))) return true;
            if ([...blk.variables.writes, ...blk.variables.reads, ...blk.variables.resets].some(v => v.toLowerCase().includes(q))) {
                return true;
            }
            return false;
        });

        leftCountEl.textContent = `自动切块 (${filteredBlocks.length}/${allBlocks.length})`;

        if (filteredBlocks.length === 0) {
            leftScroll.appendChild(el('div', { class: 'ps-empty' }, splitData ? '无匹配的切块' : '未找到预设数据'));
            return;
        }

        const frag = document.createDocumentFragment();
        for (const blk of filteredBlocks) {
            const isSelected = blk.id === state.split.selectedBlockId;
            const zoneLabel = blk.zone === 'history'
                ? '历史锚点'
                : blk.zone === 'markers'
                    ? 'Marker区'
                    : blk.zone === 'post_history'
                        ? '历史后'
                        : blk.zone === 'in_chat'
                            ? '深度注入'
                            : '历史前';

            const card = el('div', {
                class: `ps-card ${isSelected ? 'is-selected' : ''}`,
                style: { cursor: 'pointer' },
                onClick: () => {
                    state.split.selectedBlockId = blk.id;
                    ctx.rerender();
                },
            }, [
                el('div', { class: 'ps-card-row' }, [
                    el('div', { class: 'ps-card-title' }, [
                        el('span', { class: 'ps-dot', style: { background: blk.categoryColor } }),
                        el('span', {}, `#${blk.index + 1} ${blk.title}`),
                    ]),
                    el('button', {
                        class: 'ps-btn ps-btn-sm ps-btn-primary',
                        title: '直接追加到缝合装配台',
                        onClick: (ev) => {
                            ev.stopPropagation();
                            const item = createSliceItem({
                                title: blk.title,
                                sourcePreset: state.split.presetName,
                                entries: blk.entries,
                                linkedRegex: blk.linkedRegex,
                                category: blk.category,
                                zone: blk.zone,
                                headerEntryId: blk.headerEntryId,
                            });
                            ctx.appendItemToWorkspace(item);
                            notify('success', `已将切片「${blk.title}」加入缝合画布`);
                        },
                    }, '+ 缝合'),
                ]),
                el('div', { class: 'ps-tags' }, [
                    tagBadge(blk.categoryLabel, 'info'),
                    tagBadge(zoneLabel, 'muted'),
                    tagBadge(`${blk.enabledCount}/${blk.totalCount} 启用`, blk.enabledCount > 0 ? 'ok' : 'muted'),
                    blk.estTokens > 0 ? tagBadge(`~${blk.estTokens} tok`, 'muted') : null,
                    blk.linkedRegex.length > 0 ? tagBadge(`正则 ${blk.linkedRegex.length}`, 'warn') : null,
                    blk.variables.writes.length + blk.variables.reads.length > 0
                        ? tagBadge(`变量 写${blk.variables.writes.length}/读${blk.variables.reads.length}`, 'muted')
                        : null,
                ]),
            ]);
            frag.appendChild(card);
        }
        leftScroll.appendChild(frag);
    };

    // Top toolbar
    const presetSelect = el('select', {
        class: 'ps-select',
        style: { maxWidth: '210px' },
        onChange: (e) => {
            state.split.presetName = e.target.value;
            state.split.splitResult = null;
            state.split.selectedBlockId = null;
            ctx.rerender();
        },
    }, presetNames.map(n => el('option', { value: n, selected: n === state.split.presetName }, n)));

    const granSelect = el('select', {
        class: 'ps-select',
        style: { maxWidth: '165px' },
        onChange: (e) => {
            state.split.granularity = e.target.value;
            state.split.splitResult = null;
            ctx.rerender();
        },
    }, [
        el('option', { value: 'standard', selected: state.split.granularity === 'standard' }, '标准细分（推荐）'),
        el('option', { value: 'coarse', selected: state.split.granularity === 'coarse' }, '粗粒度（按大区/Marker）'),
    ]);

    const catOptions = [
        el('option', { value: 'all', selected: state.split.categoryFilter === 'all' }, '全部分类'),
        ...Object.entries(CATEGORY_META).map(([k, meta]) =>
            el('option', { value: k, selected: state.split.categoryFilter === k }, meta.label),
        ),
    ];
    const catSelect = el('select', {
        class: 'ps-select',
        style: { maxWidth: '150px' },
        onChange: (e) => {
            state.split.categoryFilter = e.target.value;
            renderBlockList();
        },
    }, catOptions);

    const searchInput = el('input', {
        class: 'ps-input',
        type: 'text',
        placeholder: '搜块名/条目/变量…',
        value: state.split.search || '',
        style: { flex: '1 1 130px', maxWidth: '190px', minWidth: '110px' },
        onInput: (e) => {
            state.split.search = e.target.value;
            renderBlockList();
        },
    });

    const toolbar = el('div', { class: 'ps-toolbar' }, [
        el('span', {}, '源预设:'),
        presetSelect,
        granSelect,
        catSelect,
        searchInput,
        el('button', {
            class: 'ps-btn',
            title: '重新按当前粒度切分并重置手动切点',
            onClick: () => {
                ensureSplitData(true);
                ctx.rerender();
            },
        }, '🔄 重切'),
        el('button', {
            class: 'ps-btn ps-btn-primary',
            title: '以此预设的全部切片作为底板载入专业缝合台',
            disabled: !splitData,
            onClick: () => {
                if (!splitData) return;
                ctx.loadPresetAsBaseWorkspace(state.split.presetName, splitData);
                notify('success', `已将「${state.split.presetName}」载入缝合装配台`);
                ctx.switchTab('stitch');
            },
        }, '🧵 整套设为缝合底板'),
    ]);

    renderBlockList();

    const leftPane = el('div', { class: 'ps-pane' }, [
        el('div', { class: 'ps-pane-head' }, [
            leftCountEl,
            splitData ? el('span', { style: { fontWeight: 400, opacity: 0.78, fontSize: '11.5px' } },
                `共 ${splitData.normalized.stats.orderedCount} 条 · 正则 ${splitData.normalized.stats.regexCount}`) : null,
        ]),
        leftScroll,
    ]);

    // Middle pane: Selected block inspector
    const selectedBlock = splitData?.blocks?.find(b => b.id === state.split.selectedBlockId) || null;
    const midScroll = el('div', { class: 'ps-pane-scroll' });

    if (!selectedBlock) {
        midScroll.appendChild(el('div', { class: 'ps-empty' }, '点击左侧任意切块查看详情、微调切点或一键存入积木库'));
    } else {
        const blockIdx = splitData.blocks.findIndex(b => b.id === selectedBlock.id);
        const nextBlock = splitData.blocks[blockIdx + 1] || null;

        // Inline editable module name (replaces annoying window.prompt!)
        const modNameInput = el('input', {
            class: 'ps-input',
            type: 'text',
            value: selectedBlock.title,
            placeholder: '积木名称',
            style: { flex: '1 1 130px', minWidth: '100px', maxWidth: '200px', fontSize: '12px' },
        });

        midScroll.appendChild(el('div', { class: 'ps-toolbar', style: { marginBottom: '4px' } }, [
            el('button', {
                class: 'ps-btn ps-btn-primary',
                onClick: () => {
                    const item = createSliceItem({
                        title: selectedBlock.title,
                        sourcePreset: state.split.presetName,
                        entries: selectedBlock.entries,
                        linkedRegex: selectedBlock.linkedRegex,
                        category: selectedBlock.category,
                        zone: selectedBlock.zone,
                        headerEntryId: selectedBlock.headerEntryId,
                    });
                    ctx.appendItemToWorkspace(item);
                    notify('success', `已加入缝合画布：${selectedBlock.title}`);
                },
            }, '➕ 送入缝合画布'),
            modNameInput,
            el('button', {
                class: 'ps-btn',
                title: '直接将此块与关联正则打包保存到积木库，方便以后复用到任意预设',
                onClick: () => {
                    const modName = String(modNameInput.value || selectedBlock.title).trim();
                    if (!modName) return;
                    const mod = createLibraryModule({
                        name: modName,
                        sourcePreset: state.split.presetName,
                        category: selectedBlock.category,
                        entries: selectedBlock.entries,
                        regexScripts: selectedBlock.linkedRegex.map(r => r.script),
                    });
                    store.library.unshift(mod);
                    persistStore();
                    notify('success', `已存入积木库：${mod.name}（${mod.stats.entryCount} 条 + ${mod.stats.regexCount} 正则）`);
                    ctx.rerender();
                },
            }, '📦 一键存积木'),
            nextBlock ? el('button', {
                class: 'ps-btn',
                title: `与下一个块「${nextBlock.title}」合并`,
                onClick: () => {
                    splitData.blocks = mergeAdjacentBlocks(splitData.blocks, selectedBlock.id, nextBlock.id, splitData.regexScripts);
                    state.split.selectedBlockId = splitData.blocks[blockIdx]?.id || null;
                    ctx.rerender();
                },
            }, '🔗 合并下块') : null,
        ]));

        if (selectedBlock.hints.length > 0 || selectedBlock.variables.writes.length + selectedBlock.variables.reads.length + selectedBlock.variables.resets.length > 0) {
            midScroll.appendChild(el('div', { class: 'ps-diag-box' }, [
                selectedBlock.hints.length > 0 ? el('div', { class: 'ps-tags' }, [
                    el('span', { style: { fontSize: '11.5px', opacity: 0.78 } }, '特征:'),
                    ...selectedBlock.hints.map(h => tagBadge(h, 'warn')),
                ]) : null,
                selectedBlock.variables.resets.length > 0 ? el('div', { class: 'ps-tags' }, [
                    el('span', { style: { fontSize: '11.5px', opacity: 0.78 } }, '重置变量:'),
                    ...selectedBlock.variables.resets.slice(0, 12).map(v => tagBadge(v, 'muted')),
                    selectedBlock.variables.resets.length > 12 ? tagBadge(`+${selectedBlock.variables.resets.length - 12}`, 'muted') : null,
                ]) : null,
                selectedBlock.variables.writes.length > 0 ? el('div', { class: 'ps-tags' }, [
                    el('span', { style: { fontSize: '11.5px', opacity: 0.78 } }, '写入变量:'),
                    ...selectedBlock.variables.writes.map(v => tagBadge(v, 'info')),
                ]) : null,
                selectedBlock.variables.reads.length > 0 ? el('div', { class: 'ps-tags' }, [
                    el('span', { style: { fontSize: '11.5px', opacity: 0.78 } }, '消费变量:'),
                    ...selectedBlock.variables.reads.map(v => tagBadge(v, 'ok')),
                ]) : null,
            ]));
        }

        midScroll.appendChild(el('div', { class: 'ps-divider-label' }, `包含条目 (${selectedBlock.entries.length}) — 点击条目预览正文，点「✂️」从此切开`));
        const entryList = el('div', { class: 'ps-entry-list' });
        selectedBlock.entries.forEach((entry, idx) => {
            const expanded = state.split.expandedEntryId === entry.identifier;
            const row = el('div', { class: `ps-entry-row ${entry.enabled ? '' : 'is-disabled'}` }, [
                el('div', { class: 'ps-entry-main' }, [
                    tagBadge(entry.enabled ? 'ON' : 'OFF', entry.enabled ? 'ok' : 'muted'),
                    entry.marker ? tagBadge('MARKER', 'info') : tagBadge(entry.role || 'sys', 'muted'),
                    entry.injection_position === 1 ? tagBadge(`@${entry.injection_depth}`, 'warn') : null,
                    el('span', {
                        class: 'ps-entry-name',
                        title: `${entry.name} (${entry.identifier})`,
                        style: { cursor: 'pointer' },
                        onClick: () => {
                            state.split.expandedEntryId = expanded ? null : entry.identifier;
                            ctx.rerender();
                        },
                    }, entry.name),
                ]),
                el('div', { style: { display: 'flex', gap: '4px', flexShrink: 0 } }, [
                    entry.content ? el('button', {
                        class: 'ps-btn ps-btn-sm',
                        onClick: () => {
                            state.split.expandedEntryId = expanded ? null : entry.identifier;
                            ctx.rerender();
                        },
                    }, expanded ? '收起' : `${entry.content.length}字`) : null,
                    idx > 0 ? el('button', {
                        class: 'ps-btn ps-btn-sm',
                        title: '从此条目之前切分为两个块',
                        onClick: () => {
                            splitData.blocks = splitBlockAt(splitData.blocks, selectedBlock.id, idx, splitData.regexScripts);
                            state.split.selectedBlockId = splitData.blocks[blockIdx + 1]?.id || splitData.blocks[blockIdx]?.id;
                            ctx.rerender();
                        },
                    }, '✂️') : null,
                ]),
            ]);
            entryList.appendChild(row);
            if (expanded && entry.content) {
                entryList.appendChild(el('pre', { class: 'ps-diff-pre', style: { marginBottom: '4px' } }, entry.content));
            }
        });
        midScroll.appendChild(entryList);

        midScroll.appendChild(el('div', { class: 'ps-divider-label' }, `自动关联正则 (${selectedBlock.linkedRegex.length})`));
        if (selectedBlock.linkedRegex.length === 0) {
            midScroll.appendChild(el('div', { style: { opacity: 0.65, fontSize: '12px' } }, '未检测到该区块专属的配套正则脚本'));
        } else {
            for (const m of selectedBlock.linkedRegex) {
                const scopeText = m.scope === 'display' ? '仅美化' : m.scope === 'prompt' ? '仅发给AI/清理' : m.scope === 'both' ? '美化+发AI' : '其他';
                midScroll.appendChild(el('div', { class: 'ps-entry-row' }, [
                    el('div', { class: 'ps-entry-main' }, [
                        tagBadge(m.script.disabled ? '停用' : '启用', m.script.disabled ? 'muted' : 'ok'),
                        tagBadge(scopeText, 'info'),
                        el('span', { class: 'ps-entry-name', title: m.script.findRegex }, m.script.scriptName || '(未命名正则)'),
                    ]),
                    el('div', { class: 'ps-tags' }, m.reasons.slice(0, 2).map(r => tagBadge(r, 'warn'))),
                ]));
            }
        }
    }

    const midPane = el('div', { class: 'ps-pane' }, [
        el('div', { class: 'ps-pane-head' }, [
            el('span', {}, selectedBlock ? `区块详情：${selectedBlock.title}` : '区块详情'),
        ]),
        midScroll,
    ]);

    // Right pane: Reusable Module Library
    const libScroll = el('div', { class: 'ps-pane-scroll' });
    if (store.library.length === 0) {
        libScroll.appendChild(el('div', { class: 'ps-empty' }, '积木库为空。在中间面板点「📦 一键存积木」即可沉淀可复用模块（自动打包关联正则与变量信息）。'));
    } else {
        const frag = document.createDocumentFragment();
        for (const mod of store.library) {
            frag.appendChild(el('div', { class: 'ps-card' }, [
                el('div', { class: 'ps-card-row' }, [
                    el('div', { class: 'ps-card-title' }, mod.name),
                    el('div', { style: { display: 'flex', gap: '4px' } }, [
                        el('button', {
                            class: 'ps-btn ps-btn-sm ps-btn-primary',
                            onClick: () => {
                                ctx.appendItemToWorkspace(createLibraryItem(mod));
                                notify('success', `已将积木「${mod.name}」加入缝合画布`);
                            },
                        }, '+ 缝合'),
                        el('button', {
                            class: 'ps-btn ps-btn-sm ps-btn-danger',
                            title: '删除积木',
                            onClick: () => {
                                store.library = store.library.filter(x => x.id !== mod.id);
                                persistStore();
                                ctx.rerender();
                            },
                        }, '删'),
                    ]),
                ]),
                el('div', { class: 'ps-tags' }, [
                    tagBadge(mod.categoryLabel || '通用', 'info'),
                    tagBadge(`${mod.stats?.entryCount || mod.entries?.length || 0} 条`, 'muted'),
                    (mod.regexScripts?.length || 0) > 0 ? tagBadge(`正则 ${mod.regexScripts.length}`, 'warn') : null,
                    mod.sourcePreset ? tagBadge(`源自:${mod.sourcePreset}`, 'muted') : null,
                    tagBadge(formatShortTime(mod.updatedAt), 'muted'),
                ]),
            ]));
        }
        libScroll.appendChild(frag);
    }

    const libPane = el('div', { class: 'ps-pane' }, [
        el('div', { class: 'ps-pane-head' }, [
            el('span', {}, `模块积木库 (${store.library.length})`),
            el('div', { style: { display: 'flex', gap: '4px' } }, [
                el('button', {
                    class: 'ps-btn ps-btn-sm',
                    title: '导出积木库 JSON',
                    disabled: store.library.length === 0,
                    onClick: () => downloadJsonFile('preset-stitcher-library.json', { type: 'preset-stitcher-library', version: 1, library: store.library }),
                }, '导出'),
                el('button', {
                    class: 'ps-btn ps-btn-sm',
                    title: '导入积木库 JSON',
                    onClick: async () => {
                        try {
                            const picked = await pickJsonFile();
                            if (!picked) return;
                            const arr = Array.isArray(picked.data?.library) ? picked.data.library : (Array.isArray(picked.data) ? picked.data : null);
                            if (!arr) throw new Error('文件格式不正确（需要包含 library 数组）');
                            const existingIds = new Set(store.library.map(x => x.id));
                            let added = 0;
                            for (const m of arr) {
                                if (m && m.name && Array.isArray(m.entries) && !existingIds.has(m.id)) {
                                    store.library.unshift(m);
                                    added++;
                                }
                            }
                            persistStore();
                            notify('success', `成功导入 ${added} 个积木模块`);
                            ctx.rerender();
                        } catch (err) {
                            notify('error', err.message);
                        }
                    },
                }, '导入'),
            ]),
        ]),
        libScroll,
    ]);

    container.appendChild(toolbar);
    container.appendChild(el('div', { class: 'ps-grid-3' }, [leftPane, midPane, libPane]));
}
