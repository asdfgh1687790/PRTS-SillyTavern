/**
 * Preset Stitcher — SillyTavern Built-in Extension Entry (Lazy-Loaded)
 * Keeps startup cost near zero: only mounts lightweight launch triggers on boot,
 * and dynamically imports the workbench & analysis engine on first open.
 */

import { extension_settings, getContext } from '../../extensions.js';
import { openai_setting_names } from '../../openai.js';

const DRAWER_ID = 'preset_stitcher_drawer';
const INLINE_BTN_ID = 'preset_stitcher_inline_open';
const MENU_ITEM_ID = 'preset_stitcher_menu_item';
const EXT_SETTINGS_KEY = 'presetStitcher';

let workbenchModulePromise = null;

async function loadWorkbench() {
    if (!workbenchModulePromise) {
        workbenchModulePromise = import('./ui/workbench.js');
    }
    return workbenchModulePromise;
}

async function openStitcherWorkbench(tab = 'wizard') {
    try {
        const mod = await loadWorkbench();
        await mod.openWorkbench(tab, refreshDrawerMetrics);
    } catch (err) {
        console.error('[PresetStitcher] Failed to load workbench:', err);
        window.toastr?.error?.(`打开预设缝合工坊失败：${err?.message || err}`);
    }
}

function getQuickMetrics() {
    const store = extension_settings?.[EXT_SETTINGS_KEY];
    const libCount = Array.isArray(store?.library) ? store.library.length : 0;
    const recipeCount = Array.isArray(store?.recipes) ? store.recipes.length : 0;
    const selectEl = document.getElementById('settings_preset_openai');
    const selectCount = selectEl ? selectEl.options?.length || 0 : 0;
    const mapCount = Object.keys(openai_setting_names || {}).length;
    return {
        presetCount: Math.max(selectCount, mapCount),
        libCount,
        recipeCount,
    };
}

function refreshDrawerMetrics() {
    const host = document.getElementById('ps_drawer_metrics_host');
    if (!host) return;
    const { presetCount, libCount, recipeCount } = getQuickMetrics();
    host.innerHTML = `
        <div class="ps-metric-card"><div class="ps-metric-val">${presetCount}</div><div class="ps-metric-lbl">酒馆预设</div></div>
        <div class="ps-metric-card"><div class="ps-metric-val">${libCount}</div><div class="ps-metric-lbl">积木模块</div></div>
        <div class="ps-metric-card"><div class="ps-metric-val">${recipeCount}</div><div class="ps-metric-lbl">热更配方</div></div>
    `;
}

function mountSettingsDrawer() {
    if (document.getElementById(DRAWER_ID)) return;
    const target = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!target) return;

    const drawer = document.createElement('div');
    drawer.id = DRAWER_ID;
    drawer.className = 'inline-drawer';
    drawer.innerHTML = `
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>✂️ 预设切片与缝合工坊（自带）</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <div class="ps-drawer-summary">
                <div class="ps-drawer-hint">把多个酒馆预设的破甲、文风、思维链、状态栏像搭积木一样自由拼装，自动带走配套正则并修复变量依赖。</div>
                <div id="ps_drawer_metrics_host" class="ps-drawer-metrics"></div>
                <div class="ps-drawer-actions">
                    <button type="button" class="menu_button ps-drawer-primary" data-ps-tab="wizard">⚡ 一键换件（推荐）</button>
                    <button type="button" class="menu_button" data-ps-tab="split">✂️ 拆解与积木库</button>
                    <button type="button" class="menu_button" data-ps-tab="stitch">🧵 专业缝合台</button>
                    <button type="button" class="menu_button" data-ps-tab="recipes">📜 配方热更新</button>
                    <button type="button" class="menu_button" data-ps-tab="manage">🗂️ 预设对比</button>
                </div>
            </div>
        </div>
    `;
    drawer.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('button[data-ps-tab]') : null;
        if (!btn) return;
        void openStitcherWorkbench(btn.dataset.psTab || 'wizard');
    });

    target.appendChild(drawer);
    refreshDrawerMetrics();
}

function mountPresetBarButton() {
    if (document.getElementById(INLINE_BTN_ID)) return;
    const selectEl = document.getElementById('settings_preset_openai');
    if (!selectEl || !selectEl.parentElement) return;

    const btn = document.createElement('button');
    btn.id = INLINE_BTN_ID;
    btn.type = 'button';
    btn.className = 'menu_button ps-inline-btn';
    btn.title = '打开内置预设切片与缝合工坊（一键换文风/思维链/状态栏）';
    btn.textContent = '✂️ 缝合工坊';
    btn.addEventListener('click', () => void openStitcherWorkbench('wizard'));

    selectEl.insertAdjacentElement('afterend', btn);
}

function mountWandMenuEntry() {
    if (document.getElementById(MENU_ITEM_ID)) return;
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return;

    const item = document.createElement('div');
    item.id = MENU_ITEM_ID;
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.tabIndex = 0;
    item.innerHTML = '<div class="fa-solid fa-scissors extensionsMenuExtensionButton"></div><span>预设切片与缝合工坊</span>';
    item.addEventListener('click', () => void openStitcherWorkbench('wizard'));
    menu.appendChild(item);
}

function bootstrap() {
    // Prevent duplicate mounting if user also has an older third-party copy installed
    if (window.__presetStitcherBuiltInMounted) return;
    window.__presetStitcherBuiltInMounted = true;

    mountSettingsDrawer();
    mountPresetBarButton();
    mountWandMenuEntry();

    window.PresetStitcher = {
        open: (tab = 'wizard') => openStitcherWorkbench(tab),
        refreshMetrics: refreshDrawerMetrics,
    };

    try {
        const ctx = getContext();
        ctx.eventSource?.on?.(ctx.eventTypes?.PRESET_CHANGED, refreshDrawerMetrics);
        ctx.eventSource?.on?.(ctx.eventTypes?.PRESET_DELETED, refreshDrawerMetrics);
        ctx.eventSource?.on?.(ctx.eventTypes?.APP_READY, () => {
            mountSettingsDrawer();
            mountPresetBarButton();
            mountWandMenuEntry();
            refreshDrawerMetrics();
        });
    } catch (err) {
        console.warn('[PresetStitcher] Event hook warning:', err);
    }
}

if (typeof globalThis.jQuery === 'function') {
    globalThis.jQuery(() => bootstrap());
} else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
} else {
    bootstrap();
}
