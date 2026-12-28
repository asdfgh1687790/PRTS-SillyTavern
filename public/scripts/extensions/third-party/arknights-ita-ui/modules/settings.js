import { extension_settings, getContext } from '../../../../extensions.js';
import { power_user } from '../../../../power-user.js';
import { setAnimationDuration } from '../../../../../script.js';
import {
    DEFAULT_SETTINGS,
    EXT_KEY,
    LOW_FREQ_NATIVE_EXTS,
    PRESETS,
    SCHEMA_VERSION,
    makeHiddenMap,
} from './constants.js';
import { akExportLogs, akRefreshLogStatus } from './error-logger.js';

let sourceSerifInjected = false;

export function getSettings() {
    if (!extension_settings[EXT_KEY] || typeof extension_settings[EXT_KEY] !== 'object') {
        extension_settings[EXT_KEY] = structuredClone(DEFAULT_SETTINGS);
    }
    const cfg = extension_settings[EXT_KEY];
    if ((cfg.schemaVersion || 1) < SCHEMA_VERSION) {
        cfg.schemaVersion = SCHEMA_VERSION;
        cfg.weAutoSync = true;
        cfg.weVideoPlay = true;
        cfg.weFilterArknights = true;
        cfg.cardOpacity = 82;
        cfg.bgDim = 22;
        cfg.readerWidth = 840;
        if (!cfg.readingFont || cfg.readingFont === 'serif') cfg.readingFont = 'system-serif';
        if (cfg.readingFont === 'sans') cfg.readingFont = 'system-sans';
        const anyHidden = cfg.hidden && Object.values(cfg.hidden).some(Boolean);
        if (!anyHidden) cfg.hidden = makeHiddenMap(PRESETS.clean);
    }
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
        if (cfg[k] === undefined) {
            cfg[k] = typeof v === 'object' ? structuredClone(v) : v;
        }
    }
    if (!cfg.hidden || typeof cfg.hidden !== 'object') {
        cfg.hidden = makeHiddenMap(PRESETS.clean);
    }
    return cfg;
}

export function saveSettings() {
    getContext().saveSettingsDebounced();
}

export function toggleLowFreqNativeExts(sleep) {
    if (!Array.isArray(extension_settings.disabledExtensions)) {
        extension_settings.disabledExtensions = [];
    }
    const set = new Set(extension_settings.disabledExtensions);
    if (sleep) {
        for (const ext of LOW_FREQ_NATIVE_EXTS) set.add(ext);
    } else {
        for (const ext of LOW_FREQ_NATIVE_EXTS) set.delete(ext);
    }
    extension_settings.disabledExtensions = Array.from(set);
    saveSettings();
    window.toastr?.info?.(
        sleep
            ? '已标记休眠 7 个低频原生扩展（TTS/生图/翻译/表情/图库/向量等），刷新页面后生效并大幅降低内存与启动耗时。'
            : '已恢复原生扩展，刷新页面后生效。',
    );
}

export function ensureOptionalSourceSerif(fontMode) {
    if (fontMode !== 'source-serif' || sourceSerifInjected) return;
    sourceSerifInjected = true;
    const style = document.createElement('style');
    style.id = 'ak-optional-source-serif';
    style.textContent = `
        @font-face {
            font-family: "PRTS Source Serif";
            src: url("/zwilling/fonts/SourceHanSerifCN-Regular.otf") format("opentype");
            font-weight: 400 700;
            font-style: normal;
            font-display: swap;
        }
    `;
    document.head.appendChild(style);
}

export function applyNativePerformanceTuning(cfg) {
    if (window.jQuery) {
        window.jQuery.fx.off = Boolean(cfg.lowSpec);
    }

    if (cfg.syncStPerf && power_user) {
        let changed = false;
        if (!power_user.fast_ui_mode) { power_user.fast_ui_mode = true; changed = true; }
        if (!power_user.noShadows) { power_user.noShadows = true; changed = true; }
        if (!power_user.reduced_motion) { power_user.reduced_motion = true; changed = true; }
        if (power_user.blur_strength !== 0) { power_user.blur_strength = 0; changed = true; }
        if (power_user.shadow_width !== 0) { power_user.shadow_width = 0; changed = true; }
        if ((power_user.chat_truncation || 100) > 35) { power_user.chat_truncation = 35; changed = true; }

        document.body.classList.toggle('no-blur', true);
        document.body.classList.toggle('noShadows', true);
        document.body.classList.toggle('reduced-motion', true);

        const setElChecked = (id, val) => { const el = document.getElementById(id); if (el) el.checked = val; };
        setElChecked('fast_ui_mode', true);
        setElChecked('noShadowsmode', true);
        setElChecked('reduced_motion', true);

        if (changed) {
            getContext().saveSettingsDebounced();
        }
    }

    try {
        setAnimationDuration((cfg.lowSpec || power_user?.reduced_motion) ? 0 : null);
    } catch {
        // ignore if called before script.js init
    }

    const readout = document.getElementById('ak-perf-readout');
    if (readout) {
        const fxState = window.jQuery?.fx?.off ? 'OFF' : 'ON';
        const trunc = power_user?.chat_truncation ?? '-';
        const mediaMode = document.getElementById('ak-full-bg')?.dataset.media || 'image';
        readout.textContent = `引擎已激活 · 0毛玻璃 · jQuery动画:${fxState} · 虚拟化:${cfg.virtualizeChat ? 'ON' : 'OFF'} · 背景:${mediaMode.toUpperCase()} · 上限:${trunc}楼`;
    }
}

export function syncControls() {
    const root = document.getElementById('ak-ita-settings');
    if (!root) return;
    const cfg = getSettings();

    const setChecked = (id, val) => { const el = root.querySelector(`#${id}`); if (el) el.checked = Boolean(val); };
    const setVal = (id, val) => { const el = root.querySelector(`#${id}`); if (el) el.value = String(val); };
    const setTxt = (id, text) => { const el = root.querySelector(`#${id}`); if (el) el.textContent = text; };

    setChecked('ak-we-auto-sync', cfg.weAutoSync);
    setChecked('ak-we-video-play', cfg.weVideoPlay);
    setChecked('ak-theme-enabled', cfg.themeEnabled);
    setChecked('ak-hover-actions', cfg.hoverActions);
    setChecked('ak-hide-floaters', cfg.hideFloaters);
    setChecked('ak-collapse-qr', cfg.collapseQr);
    setChecked('ak-low-spec', cfg.lowSpec);
    setChecked('ak-virtualize-chat', cfg.virtualizeChat);
    setChecked('ak-sync-st-perf', cfg.syncStPerf);
    setChecked('ak-show-avatars', cfg.showAvatars);
    setChecked('ak-simplify-pages', cfg.simplifyPages !== false);

    setVal('ak-char-shelf-view', cfg.charShelfView || 'grid');
    setVal('ak-accent-theme', cfg.accentTheme || 'dusk');
    setVal('ak-reading-theme', cfg.readingTheme);
    setVal('ak-reading-font', cfg.readingFont);
    setVal('ak-font-size', cfg.fontSize);
    setTxt('ak-font-size-val', `${cfg.fontSize}px`);
    setVal('ak-line-height', cfg.lineHeight);
    setTxt('ak-line-height-val', Number(cfg.lineHeight).toFixed(2));
    setVal('ak-reader-width', cfg.readerWidth);
    setTxt('ak-reader-width-val', `${cfg.readerWidth}px`);
    setVal('ak-card-opacity', cfg.cardOpacity);
    setTxt('ak-card-opacity-val', `${cfg.cardOpacity}%`);
    setVal('ak-bg-dim', cfg.bgDim);
    setTxt('ak-bg-dim-val', `${cfg.bgDim}%`);

    root.querySelectorAll('input[data-hide-key]').forEach((input) => {
        input.checked = Boolean(cfg.hidden[input.dataset.hideKey]);
    });
}

export function bindSettingsEvents(root, hooks) {
    const { applyState, renderWePopover, fetchWallpaperLibrary, closeAllDrawers, openWePopover, openProxyPopover } = hooks;

    const bindCheck = (id, prop) => {
        const el = root.querySelector(`#${id}`);
        if (!el) return;
        el.addEventListener('change', () => {
            getSettings()[prop] = el.checked;
            applyState();
            renderWePopover();
            saveSettings();
        });
    };
    const bindSelect = (id, prop) => {
        const el = root.querySelector(`#${id}`);
        if (!el) return;
        el.addEventListener('change', () => {
            getSettings()[prop] = el.value;
            applyState();
            saveSettings();
        });
    };
    const bindRange = (id, valId, prop, fmt) => {
        const el = root.querySelector(`#${id}`);
        const out = root.querySelector(`#${valId}`);
        if (!el) return;
        el.addEventListener('input', () => {
            const v = Number(el.value);
            getSettings()[prop] = v;
            if (out) out.textContent = fmt(v);
            applyState();
        });
        el.addEventListener('change', saveSettings);
    };

    bindCheck('ak-we-auto-sync', 'weAutoSync');
    bindCheck('ak-we-video-play', 'weVideoPlay');
    bindCheck('ak-theme-enabled', 'themeEnabled');
    bindCheck('ak-hover-actions', 'hoverActions');
    bindCheck('ak-hide-floaters', 'hideFloaters');
    bindCheck('ak-collapse-qr', 'collapseQr');
    bindCheck('ak-low-spec', 'lowSpec');
    bindCheck('ak-virtualize-chat', 'virtualizeChat');
    bindCheck('ak-sync-st-perf', 'syncStPerf');
    bindCheck('ak-show-avatars', 'showAvatars');
    bindCheck('ak-simplify-pages', 'simplifyPages');

    bindSelect('ak-char-shelf-view', 'charShelfView');
    bindSelect('ak-accent-theme', 'accentTheme');
    bindSelect('ak-reading-theme', 'readingTheme');
    bindSelect('ak-reading-font', 'readingFont');

    bindRange('ak-font-size', 'ak-font-size-val', 'fontSize', (v) => `${v}px`);
    bindRange('ak-line-height', 'ak-line-height-val', 'lineHeight', (v) => v.toFixed(2));
    bindRange('ak-reader-width', 'ak-reader-width-val', 'readerWidth', (v) => `${v}px`);
    bindRange('ak-card-opacity', 'ak-card-opacity-val', 'cardOpacity', (v) => `${v}%`);
    bindRange('ak-bg-dim', 'ak-bg-dim-val', 'bgDim', (v) => `${v}%`);

    root.querySelector('#ak-we-sync-now')?.addEventListener('click', () => fetchWallpaperLibrary(true));
    root.querySelector('#ak-we-open-picker')?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeAllDrawers();
        openWePopover();
    });

    root.querySelectorAll('input[data-hide-key]').forEach((input) => {
        input.addEventListener('change', () => {
            getSettings().hidden[input.dataset.hideKey] = input.checked;
            applyState();
            saveSettings();
        });
    });

    const applyPreset = (name) => {
        const cfg = getSettings();
        cfg.hidden = makeHiddenMap(PRESETS[name] || []);
        applyState();
        syncControls();
        saveSettings();
    };
    root.querySelector('#ak-preset-clean')?.addEventListener('click', () => applyPreset('clean'));
    root.querySelector('#ak-preset-minimal')?.addEventListener('click', () => applyPreset('minimal'));
    root.querySelector('#ak-preset-keep')?.addEventListener('click', () => applyPreset('keep'));
    root.querySelector('#ak-log-export')?.addEventListener('click', () => void akExportLogs());
    root.querySelector('#ak-log-refresh')?.addEventListener('click', () => void akRefreshLogStatus());
    root.querySelector('#ak-sleep-native-exts')?.addEventListener('click', () => toggleLowFreqNativeExts(true));
    root.querySelector('#ak-wake-native-exts')?.addEventListener('click', () => toggleLowFreqNativeExts(false));
    root.querySelector('#ak-open-proxy-hub')?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeAllDrawers();
        openProxyPopover();
    });
    root.querySelector('#ak-open-stitcher-set')?.addEventListener('click', () => {
        closeAllDrawers();
        if (window.PresetStitcher?.open) void window.PresetStitcher.open('wizard');
    });
    root.querySelector('#ak-lazy-eco')?.addEventListener('click', () => {
        const cfg = getSettings();
        Object.assign(cfg, { lowSpec: true, virtualizeChat: true, syncStPerf: true, weVideoPlay: false });
        toggleLowFreqNativeExts(true);
        applyState();
        syncControls();
        saveSettings();
        window.toastr?.success?.('已切换为【极省内存模式】（刷新页面后低频原生扩展将休眠）');
    });
    root.querySelector('#ak-lazy-balanced')?.addEventListener('click', () => {
        const cfg = getSettings();
        Object.assign(cfg, {
            lowSpec: true, virtualizeChat: true, syncStPerf: true, weVideoPlay: true,
            readingTheme: 'ink-dark', readingFont: 'system-serif', fontSize: 17, lineHeight: 1.9, cardOpacity: 82, bgDim: 22, readerWidth: 840,
        });
        applyState();
        syncControls();
        saveSettings();
        window.toastr?.success?.('已恢复【日常丝滑模式】推荐方案');
    });
    root.querySelector('#ak-lazy-daylight')?.addEventListener('click', () => {
        const cfg = getSettings();
        Object.assign(cfg, {
            readingTheme: 'paper-warm', readingFont: 'system-serif', fontSize: 17, lineHeight: 1.9, cardOpacity: 92, bgDim: 12, readerWidth: 820,
        });
        applyState();
        syncControls();
        saveSettings();
        window.toastr?.success?.('已切换为【宣纸日间护眼】方案');
    });
}
