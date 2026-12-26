/**
 * Preset Stitcher — Fullscreen Modal Workbench Controller (with caching & scroll preservation)
 */

import { POPUP_TYPE, Popup } from '../../../popup.js';
import { autoSplitPreset } from '../core/splitter.js';
import { createWorkspaceFromBlocks } from '../core/stitcher.js';
import {
    getAllPresetsMap,
    getPresetClone,
    getSelectedOpenAIPresetName,
    listOpenAIPresetNames,
} from '../st-adapter.js';
import { captureScrollPositions, clearEl, el, restoreScrollPositions } from './dom-helpers.js';
import { renderWizardTab } from './tab-wizard.js';
import { renderSplitTab } from './tab-split.js';
import { renderStitchTab } from './tab-stitch.js';
import { renderRecipesTab } from './tab-recipes.js';
import { renderManageTab } from './tab-manage.js';

const TABS = [
    { id: 'wizard', label: '⚡ 一键换件' },
    { id: 'split', label: '✂️ 拆解与积木库' },
    { id: 'stitch', label: '🧵 专业缝合台' },
    { id: 'recipes', label: '📜 配方热更新' },
    { id: 'manage', label: '🗂️ 预设管理与对比' },
];

// Keep session state across modal re-opens so user does not lose their stitch canvas
const sessionState = {
    activeTab: 'wizard',
    workspace: null,
    wizard: {
        basePreset: '',
        donorPreset: '',
        mode: 'replace',
        category: 'all',
        search: '',
        selectedBlockIds: [],
        targetName: '',
        targetNameAuto: true,
        selectAfterSave: true,
    },
    split: {
        presetName: '',
        granularity: 'standard',
        categoryFilter: 'all',
        search: '',
        useLive: false,
        splitResult: null,
        selectedBlockId: null,
        expandedEntryId: null,
    },
    stitch: {
        pickerTab: 'preset',
        pickerSource: '',
        pickerSearch: '',
        rightTab: 'vars',
        expandedItemId: null,
        editingEntryKey: null,
        showAdvancedParams: false,
        diagActiveOnly: false,
        selectAfterSave: true,
        alsoSaveRecipe: true,
    },
    recipes: {
        selectedId: null,
        remap: {},
        lastPlan: null,
    },
    manage: {
        search: '',
        diffA: '',
        diffB: '',
        expandedDiffId: null,
    },
};

let activePopup = null;

export async function openWorkbench(initialTab = null, onCloseCallback = null) {
    if (initialTab && TABS.some(t => t.id === initialTab)) {
        sessionState.activeTab = initialTab;
    }

    if (activePopup) {
        try {
            activePopup.complete(null);
        } catch { /* ignore */ }
        activePopup = null;
    }

    // Per-modal cache so switching tabs or clicking cards doesn't re-clone & re-split every preset repeatedly
    let cachedPresetsMap = null;
    const splitCache = new Map();

    const root = el('div', { class: 'ps-workbench' });
    const tabsHost = el('div', { class: 'ps-tabs' });
    const bodyHost = el('div', { class: 'ps-body' });

    const ctx = {
        state: sessionState,
        invalidatePresetCache() {
            cachedPresetsMap = null;
            splitCache.clear();
        },
        getPresetsMap() {
            if (!cachedPresetsMap) {
                cachedPresetsMap = getAllPresetsMap({ useLiveForActive: false });
            }
            return cachedPresetsMap;
        },
        getSplitForPreset(presetName, granularity = 'standard', { force = false, useLive = false } = {}) {
            if (!presetName) return null;
            const key = `${presetName}::${granularity}::${useLive ? 'live' : 'stored'}`;
            if (!force && splitCache.has(key)) {
                return splitCache.get(key);
            }
            const raw = useLive
                ? getPresetClone(presetName, { useLiveIfActive: true })
                : (ctx.getPresetsMap()[presetName] || getPresetClone(presetName));
            if (!raw) return null;
            const res = autoSplitPreset(raw, presetName, { granularity });
            splitCache.set(key, res);
            return res;
        },
        getDefaultPresetName() {
            const sel = getSelectedOpenAIPresetName();
            const all = listOpenAIPresetNames();
            if (sel && all.includes(sel)) return sel;
            return all[0] || '';
        },
        loadPresetAsBaseWorkspace(presetName, splitResult) {
            sessionState.workspace = createWorkspaceFromBlocks({
                basePresetName: presetName,
                blocks: splitResult.blocks || [],
                baseRegexScripts: splitResult.regexScripts || [],
                targetName: `${presetName}_缝合版`,
            });
        },
        appendItemToWorkspace(item) {
            if (!sessionState.workspace) {
                const def = ctx.getDefaultPresetName();
                sessionState.workspace = {
                    targetName: `${def || '自定义'}_缝合版`,
                    basePreset: def,
                    paramPolicy: { sampling: def, format: def, connection: '__keep_base__' },
                    regexPolicy: {
                        includeBaseRegex: true,
                        mergeStrategy: 'prefer-later',
                        autoAllowPresetRegex: true,
                        extraExcludedIds: [],
                        baseRegexScripts: [],
                    },
                    items: [],
                };
            }
            sessionState.workspace.items.push(item);
        },
        switchTab(tabId) {
            sessionState.activeTab = tabId;
            render(false);
        },
        rerender() {
            render(true);
        },
    };

    function render(preserveScroll = true) {
        const scrollSnapshot = preserveScroll ? captureScrollPositions(bodyHost) : null;

        clearEl(tabsHost);
        for (const t of TABS) {
            tabsHost.appendChild(el('button', {
                class: `ps-tab-btn ${sessionState.activeTab === t.id ? 'is-active' : ''}`,
                onClick: () => {
                    sessionState.activeTab = t.id;
                    render(false);
                },
            }, t.label));
        }

        if (sessionState.activeTab === 'wizard') {
            renderWizardTab(bodyHost, ctx);
        } else if (sessionState.activeTab === 'split') {
            renderSplitTab(bodyHost, ctx);
        } else if (sessionState.activeTab === 'stitch') {
            renderStitchTab(bodyHost, ctx);
        } else if (sessionState.activeTab === 'recipes') {
            renderRecipesTab(bodyHost, ctx);
        } else if (sessionState.activeTab === 'manage') {
            renderManageTab(bodyHost, ctx);
        }

        if (preserveScroll && scrollSnapshot) {
            restoreScrollPositions(bodyHost, scrollSnapshot);
        }
    }

    const topbar = el('div', { class: 'ps-topbar' }, [
        el('div', { class: 'ps-brand' }, [
            el('span', {}, '✂️ 预设切片与缝合工坊'),
            el('span', { class: 'ps-brand-badge' }, 'PRTS 内置'),
        ]),
        tabsHost,
    ]);

    root.appendChild(topbar);
    root.appendChild(bodyHost);
    render(false);

    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true,
        wider: true,
        large: true,
        okButton: '关闭工坊',
        cancelButton: false,
        allowHorizontalScrolling: false,
        allowVerticalScrolling: false,
        onClose: () => {
            if (activePopup === popup) activePopup = null;
            if (typeof onCloseCallback === 'function') onCloseCallback();
        },
    });

    // Dedicated dialog class so popup-body & popup-content become exact flex containers (zero bottom clipping)
    popup.dlg?.classList?.add('ps-popup-dialog');

    activePopup = popup;
    await popup.show();
}
