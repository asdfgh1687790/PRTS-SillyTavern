/**
 * Preset Stitcher — Tab 4: Preset Management, 1-Click Switch/Backup, Import/Export & Two-Preset Diff
 */

import { computeLineDiff } from '../core/recipe.js';
import { diffPresets, normalizePreset } from '../core/schema.js';
import {
    deleteOpenAIPresetSafe,
    downloadJsonFile,
    getSelectedOpenAIPresetName,
    listOpenAIPresetNames,
    makeBackupName,
    notify,
    pickJsonFile,
    saveOpenAIPresetSafe,
    selectOpenAIPresetByName,
} from '../st-adapter.js';
import { clearEl, el, renderLineDiffBox, tagBadge } from './dom-helpers.js';

export function renderManageTab(container, ctx) {
    clearEl(container);
    const state = ctx.state;
    const presetNames = listOpenAIPresetNames();
    const activeName = getSelectedOpenAIPresetName();
    const presetMap = ctx.getPresetsMap();

    if (!state.manage.diffA || !presetNames.includes(state.manage.diffA)) {
        state.manage.diffA = activeName || presetNames[0] || '';
    }
    if (!state.manage.diffB || !presetNames.includes(state.manage.diffB)) {
        state.manage.diffB = presetNames.find(n => n !== state.manage.diffA) || presetNames[0] || '';
    }

    // Left pane: All OpenAI Presets inventory with instant in-place search & 1-click ops
    const leftScroll = el('div', { class: 'ps-pane-scroll' });
    const listHost = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });

    const renderPresetList = () => {
        clearEl(listHost);
        const q = String(state.manage.search || '').trim().toLowerCase();
        const filtered = presetNames.filter(n => !q || n.toLowerCase().includes(q));
        if (filtered.length === 0) {
            listHost.appendChild(el('div', { class: 'ps-empty' }, '没有匹配的预设'));
            return;
        }
        const frag = document.createDocumentFragment();
        for (const name of filtered) {
            const raw = presetMap[name];
            const norm = raw ? normalizePreset(raw, name) : null;
            const isActive = name === activeName;

            frag.appendChild(el('div', { class: `ps-card ${isActive ? 'is-selected' : ''}` }, [
                el('div', { class: 'ps-card-row' }, [
                    el('div', { class: 'ps-card-title' }, [
                        isActive ? tagBadge('当前使用', 'ok') : null,
                        el('span', {}, name),
                    ]),
                    el('div', { style: { display: 'flex', gap: '4px', flexWrap: 'wrap' } }, [
                        !isActive ? el('button', {
                            class: 'ps-btn ps-btn-sm ps-btn-primary',
                            title: '立即切换酒馆使用此预设',
                            onClick: async () => {
                                try {
                                    await selectOpenAIPresetByName(name);
                                    notify('success', `已切换当前预设为「${name}」`);
                                    ctx.rerender();
                                } catch (err) {
                                    notify('error', err.message);
                                }
                            },
                        }, '启用') : null,
                        el('button', {
                            class: 'ps-btn ps-btn-sm',
                            onClick: () => {
                                state.split.presetName = name;
                                state.split.splitResult = null;
                                ctx.switchTab('split');
                            },
                        }, '✂️ 拆解'),
                        el('button', {
                            class: 'ps-btn ps-btn-sm',
                            title: '免弹窗一键克隆一份时间戳备份',
                            onClick: async () => {
                                try {
                                    const bakName = makeBackupName(name);
                                    await saveOpenAIPresetSafe(bakName, raw, { selectAfterSave: false, autoBackupIfExists: false });
                                    ctx.invalidatePresetCache();
                                    notify('success', `已一键备份为「${bakName}」`);
                                    ctx.rerender();
                                } catch (err) {
                                    notify('error', err.message);
                                }
                            },
                        }, '一键备份'),
                        el('button', {
                            class: 'ps-btn ps-btn-sm',
                            onClick: () => downloadJsonFile(`${name}.json`, raw),
                        }, '导出'),
                        !isActive ? el('button', {
                            class: 'ps-btn ps-btn-sm ps-btn-danger',
                            onClick: async () => {
                                if (!window.confirm(`确定从酒馆中永久删除预设「${name}」？`)) return;
                                try {
                                    await deleteOpenAIPresetSafe(name);
                                    ctx.invalidatePresetCache();
                                    notify('info', `已删除预设「${name}」`);
                                    ctx.rerender();
                                } catch (err) {
                                    notify('error', err.message);
                                }
                            },
                        }, '删') : null,
                    ]),
                ]),
                norm ? el('div', { class: 'ps-tags' }, [
                    tagBadge(`启用 ${norm.stats.enabledCount}/${norm.stats.orderedCount}`, 'info'),
                    tagBadge(`~${norm.stats.activeEstTokens} tok`, 'muted'),
                    norm.stats.regexCount > 0 ? tagBadge(`正则 ${norm.stats.enabledRegexCount}/${norm.stats.regexCount}`, 'warn') : null,
                    norm.recipeMeta ? tagBadge(`由配方构建:${norm.recipeMeta.recipeName}`, 'ok') : null,
                ]) : null,
            ]));
        }
        listHost.appendChild(frag);
    };

    leftScroll.appendChild(el('input', {
        class: 'ps-input',
        type: 'text',
        placeholder: '搜索预设名…',
        value: state.manage.search || '',
        style: { width: '100%' },
        onInput: (e) => {
            state.manage.search = e.target.value;
            renderPresetList();
        },
    }));
    renderPresetList();
    leftScroll.appendChild(listHost);

    const leftPane = el('div', { class: 'ps-pane' }, [
        el('div', { class: 'ps-pane-head' }, [
            el('span', {}, `酒馆预设总览 (${presetNames.length})`),
            el('button', {
                class: 'ps-btn ps-btn-sm ps-btn-primary',
                onClick: async () => {
                    try {
                        const picked = await pickJsonFile();
                        if (!picked) return;
                        if (!Array.isArray(picked.data?.prompts)) {
                            throw new Error('不是有效的 OpenAI 预设 JSON（缺少 prompts 数组）');
                        }
                        const defaultImportName = picked.filename.replace(/\.json$/i, '').trim() || '导入预设';
                        const { savedName, backupName } = await saveOpenAIPresetSafe(defaultImportName, picked.data, {
                            selectAfterSave: false,
                            autoBackupIfExists: true,
                            autoAllowRegex: true,
                        });
                        ctx.invalidatePresetCache();
                        notify('success', `已导入预设「${savedName}」${backupName ? `（同名旧版已自动备份为 ${backupName}）` : ''}`);
                        ctx.rerender();
                    } catch (err) {
                        notify('error', err.message);
                    }
                },
            }, '📥 一键导入 JSON'),
        ]),
        leftScroll,
    ]);

    // Right pane: Two-Preset Diff Comparator
    const rightScroll = el('div', { class: 'ps-pane-scroll' });
    const diffBar = el('div', { class: 'ps-toolbar', style: { marginBottom: '4px' } }, [
        el('span', {}, '基线 A:'),
        el('select', {
            class: 'ps-select',
            style: { flex: '1 1 130px', maxWidth: '210px', minWidth: '0' },
            onChange: (e) => { state.manage.diffA = e.target.value; ctx.rerender(); },
        }, presetNames.map(n => el('option', { value: n, selected: n === state.manage.diffA }, n))),
        el('button', {
            class: 'ps-btn ps-btn-sm',
            title: '对调 A / B',
            onClick: () => {
                [state.manage.diffA, state.manage.diffB] = [state.manage.diffB, state.manage.diffA];
                ctx.rerender();
            },
        }, '⇄'),
        el('span', {}, '对比 B:'),
        el('select', {
            class: 'ps-select',
            style: { flex: '1 1 130px', maxWidth: '210px', minWidth: '0' },
            onChange: (e) => { state.manage.diffB = e.target.value; ctx.rerender(); },
        }, presetNames.map(n => el('option', { value: n, selected: n === state.manage.diffB }, n))),
    ]);
    rightScroll.appendChild(diffBar);

    const rawA = presetMap[state.manage.diffA];
    const rawB = presetMap[state.manage.diffB];
    if (!rawA || !rawB) {
        rightScroll.appendChild(el('div', { class: 'ps-empty' }, '请选择两个有效的预设进行对比'));
    } else if (state.manage.diffA === state.manage.diffB) {
        rightScroll.appendChild(el('div', { class: 'ps-empty' }, '基线 A 与对比 B 相同，请选择两个不同预设查看差异'));
    } else {
        const diff = diffPresets(rawA, rawB, state.manage.diffA, state.manage.diffB);
        rightScroll.appendChild(el('div', { class: 'ps-diag-box' }, [
            el('div', { style: { fontWeight: 600 } }, `差异摘要：${diff.nameA} → ${diff.nameB}`),
            el('div', { class: 'ps-tags' }, [
                tagBadge(`参数差异 ${diff.paramDiffs.length}`, 'muted'),
                tagBadge(`新增条目 +${diff.prompts.added.length}`, diff.prompts.added.length ? 'ok' : 'muted'),
                tagBadge(`删除条目 -${diff.prompts.removed.length}`, diff.prompts.removed.length ? 'err' : 'muted'),
                tagBadge(`修改条目 ~${diff.prompts.modified.length}`, diff.prompts.modified.length ? 'warn' : 'muted'),
                tagBadge(`仅开关变化 ${diff.prompts.toggled.length}`, 'info'),
                tagBadge(`正则 +${diff.regex.added.length} / ~${diff.regex.modified.length} / -${diff.regex.removed.length}`, 'warn'),
            ]),
        ]));

        if (diff.paramDiffs.length > 0) {
            const samplingFormatDiffs = diff.paramDiffs.filter(d => d.group !== 'connection');
            if (samplingFormatDiffs.length > 0) {
                rightScroll.appendChild(el('div', { class: 'ps-divider-label' }, `采样与格式参数差异 (${samplingFormatDiffs.length})`));
                for (const pd of samplingFormatDiffs) {
                    rightScroll.appendChild(el('div', { class: 'ps-entry-row', style: { flexWrap: 'wrap' } }, [
                        el('strong', {}, pd.key),
                        el('span', { style: { opacity: 0.85, fontSize: '11.5px', wordBreak: 'break-all', minWidth: 0 } }, `${JSON.stringify(pd.valA)} → ${JSON.stringify(pd.valB)}`),
                    ]));
                }
            }
        }

        if (diff.prompts.added.length > 0) {
            rightScroll.appendChild(el('div', { class: 'ps-divider-label' }, `仅在 ${diff.nameB} 中存在 (+${diff.prompts.added.length})`));
            for (const e of diff.prompts.added.slice(0, 40)) {
                rightScroll.appendChild(el('div', { class: 'ps-entry-row' }, [
                    tagBadge('+', 'ok'),
                    el('span', { class: 'ps-entry-name' }, e.name),
                ]));
            }
        }

        if (diff.prompts.removed.length > 0) {
            rightScroll.appendChild(el('div', { class: 'ps-divider-label' }, `仅在 ${diff.nameA} 中存在 (-${diff.prompts.removed.length})`));
            for (const e of diff.prompts.removed.slice(0, 40)) {
                rightScroll.appendChild(el('div', { class: 'ps-entry-row' }, [
                    tagBadge('-', 'err'),
                    el('span', { class: 'ps-entry-name' }, e.name),
                ]));
            }
        }

        if (diff.prompts.modified.length > 0) {
            rightScroll.appendChild(el('div', { class: 'ps-divider-label' }, `内容或元信息改动 (${diff.prompts.modified.length})`));
            for (const m of diff.prompts.modified.slice(0, 20)) {
                const expanded = state.manage.expandedDiffId === m.after.identifier;
                rightScroll.appendChild(el('div', { class: 'ps-card' }, [
                    el('div', { class: 'ps-card-row' }, [
                        el('span', { style: { fontWeight: 600 } }, m.after.name),
                        el('button', {
                            class: 'ps-btn ps-btn-sm',
                            onClick: () => {
                                state.manage.expandedDiffId = expanded ? null : m.after.identifier;
                                ctx.rerender();
                            },
                        }, expanded ? '收起 Diff' : '查看行级 Diff'),
                    ]),
                    expanded ? renderLineDiffBox(computeLineDiff(m.before.content, m.after.content)) : null,
                ]));
            }
        }
    }

    const rightPane = el('div', { class: 'ps-pane' }, [
        el('div', { class: 'ps-pane-head' }, [el('span', {}, '双预设差异对比 (Diff)')]),
        rightScroll,
    ]);

    container.appendChild(el('div', { class: 'ps-grid-2' }, [leftPane, rightPane]));
}
