import { getContext, renderExtensionTemplateAsync } from '../../../extensions.js';
import {
    HIDE_KEYS,
    TEMPLATE_PATH,
    isAndroidOrTouchDevice,
    isMobileViewport,
} from './modules/constants.js';
import { akExportLogs, akInstallErrorLoggers, akRefreshLogStatus } from './modules/error-logger.js';
import {
    applyNativePerformanceTuning,
    bindSettingsEvents,
    ensureOptionalSourceSerif,
    getSettings,
    saveSettings,
    syncControls,
} from './modules/settings.js';
import {
    closeAllDrawers,
    closePopovers,
    openExtensionPanel,
    optimizeImageDecoding,
    scheduleSyncRailActiveStates,
    setUserNearBottom,
    stabilizeChatBottomAfterRender,
    syncRailActiveStates,
    toggleNativeDrawer,
    trackChatBottomIntent,
    updateApiStatusPill,
    updateReaderHeader,
    updateReaderProgress,
} from './modules/shell-controls.js';
import { fetchProxyStatus, openProxyPopover } from './modules/proxy-hub.js';
import {
    applyWallpaperMedia,
    fetchWallpaperLibrary,
    openWePopover,
    renderWePopover,
    updateWeStatusUI,
} from './modules/wallpaper.js';
import { openHelperPopover, renderHelperPopover } from './modules/helper-dock.js';
import { openQuickSwitcherPopover } from './modules/quick-switcher.js';
import { openQuickConsolePopover } from './modules/quick-console.js';
import {
    applyPageSimplifierClasses,
    initPageSimplifiers,
    launchChatManagerStudio,
    launchDataSyncStudio,
    launchPresetModularStudio,
    launchWorldbookStudio,
} from './modules/page-simplifier.js';
import { closeFloorDrawer, initFloorNavigator, scheduleFloorNavRefresh } from './modules/floor-navigator.js';
import { initCustomShortcutBar, openShortcutCustomizer, renderCustomShortcutBar } from './modules/shortcut-bar.js';
import { closeActiveStudio } from './modules/studio-host.js';
import { openCharGroupManager, renderShelfGroupStrip, syncEntitiesFilter } from './modules/char-groups.js';

// Install global error & console.error telemetry hooks as early as possible
akInstallErrorLoggers();

function syncReaderPopoverState(cfg) {
    const pop = document.getElementById('ak-reader-popover');
    if (!pop) return;
    const fs = Math.min(22, Math.max(14, Number(cfg.fontSize) || 17));
    const lh = Math.min(2.2, Math.max(1.55, Number(cfg.lineHeight) || 1.9));
    const rw = Math.min(1060, Math.max(640, Number(cfg.readerWidth) || 840));
    const ca = Math.min(96, Math.max(55, Number(cfg.cardOpacity) || 82));
    const bd = Math.min(65, Math.max(0, Number(cfg.bgDim) || 22));

    const setText = (id, text) => {
        const node = document.getElementById(id);
        if (node) node.textContent = text;
    };
    pop.querySelectorAll('[data-pop-accent]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.popAccent === (cfg.accentTheme || 'dusk'));
    });
    pop.querySelectorAll('[data-pop-theme]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.popTheme === cfg.readingTheme);
    });
    pop.querySelectorAll('[data-pop-font]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.popFont === cfg.readingFont);
    });
    setText('ak-pop-fs-val', `${fs}px`);
    setText('ak-pop-lh-val', lh.toFixed(2));
    setText('ak-pop-op-val', `${ca}%`);
    setText('ak-pop-dim-val', `${bd}%`);
    setText('ak-pop-rw-val', `${rw}px`);
    document.getElementById('ak-pop-toggle-avatars')?.classList.toggle('is-active', !cfg.showAvatars);
    document.getElementById('ak-pop-toggle-floaters')?.classList.toggle('is-active', Boolean(cfg.hideFloaters));
}

function applyState() {
    const cfg = getSettings();
    const body = document.body;

    ensureOptionalSourceSerif(cfg.readingFont);

    body.classList.toggle('ak-theme-on', Boolean(cfg.themeEnabled));
    body.classList.toggle('ak-hover-actions', Boolean(cfg.hoverActions));
    body.classList.toggle('ak-hide-floaters', Boolean(cfg.hideFloaters));
    body.classList.toggle('ak-collapse-qr', Boolean(cfg.collapseQr));
    body.classList.toggle('ak-low-spec', Boolean(cfg.lowSpec));
    body.classList.toggle('ak-virtualize-chat', Boolean(cfg.virtualizeChat));
    body.classList.toggle('ak-hide-avatars', !cfg.showAvatars);

    body.dataset.akReading = cfg.readingTheme || 'ink-dark';
    body.dataset.akFont = cfg.readingFont || 'system-serif';
    const accentKey = ['dusk', 'archetto', 'kroos'].includes(cfg.accentTheme) ? cfg.accentTheme : 'dusk';
    body.dataset.akAccent = accentKey;

    const railIcon = document.getElementById('ak-rail-avatar');
    if (railIcon) {
        const iconMap = {
            dusk: '/arknights-ita/assets/dusk_icon.webp',
            archetto: '/arknights-ita/assets/archetto_icon.webp',
            kroos: '/arknights-ita/assets/kroos_icon.webp',
        };
        const targetIcon = iconMap[accentKey] || iconMap.dusk;
        if (railIcon.getAttribute('src') !== targetIcon) railIcon.setAttribute('src', targetIcon);
    }

    const fs = Math.min(22, Math.max(14, Number(cfg.fontSize) || 17));
    const lh = Math.min(2.2, Math.max(1.55, Number(cfg.lineHeight) || 1.9));
    const rw = Math.min(1060, Math.max(640, Number(cfg.readerWidth) || 840));
    const ca = Math.min(96, Math.max(55, Number(cfg.cardOpacity) || 82));
    const bd = Math.min(65, Math.max(0, Number(cfg.bgDim) || 22));

    body.style.setProperty('--ak-font-size', `${fs}px`);
    body.style.setProperty('--ak-line-height', String(lh));
    body.style.setProperty('--ak-reader-width', `${rw}px`);
    body.style.setProperty('--ak-card-alpha', String((ca / 100).toFixed(2)));
    body.style.setProperty('--ak-bg-dim', String((bd / 100).toFixed(2)));

    for (const key of HIDE_KEYS) {
        body.classList.toggle(`ak-hide-${key}`, Boolean(cfg.hidden[key]));
    }

    syncReaderPopoverState(cfg);
    applyPageSimplifierClasses(cfg);
    renderCustomShortcutBar();
    renderShelfGroupStrip();
    syncEntitiesFilter();
    applyWallpaperMedia();
    applyNativePerformanceTuning(cfg);
    updateReaderHeader();
    syncRailActiveStates();
    try {
        window.PrtsAndroidBridge?.setThemeMode?.(cfg.readingTheme === 'paper-warm');
    } catch { /* non-Android host */ }
}

/** Lazily mounts typography popover on first open. */
function ensureReaderPopover() {
    let pop = document.getElementById('ak-reader-popover');
    if (pop) return pop;
    pop = document.createElement('div');
    pop.id = 'ak-reader-popover';
    pop.innerHTML = `
        <div class="ak-pop-row">
            <span>角色主色</span>
            <div class="ak-pop-seg">
                <button type="button" data-pop-accent="dusk">夕·墨青</button>
                <button type="button" data-pop-accent="archetto">空弦·绯金</button>
                <button type="button" data-pop-accent="kroos">克洛丝·晴蓝</button>
            </div>
        </div>
        <div class="ak-pop-row">
            <span>一键场景</span>
            <div class="ak-pop-seg">
                <button type="button" data-pop-scene="night">深夜沉浸</button>
                <button type="button" data-pop-scene="book">护眼书页</button>
                <button type="button" data-pop-scene="day">宣纸日间</button>
            </div>
        </div>
        <div class="ak-pop-row">
            <span>护眼色调</span>
            <div class="ak-pop-seg">
                <button type="button" data-pop-theme="ink-dark">炭墨</button>
                <button type="button" data-pop-theme="slate-soft">青灰</button>
                <button type="button" data-pop-theme="paper-warm">宣纸</button>
            </div>
        </div>
        <div class="ak-pop-row">
            <span>阅读字体</span>
            <div class="ak-pop-seg">
                <button type="button" data-pop-font="system-serif">系统宋体</button>
                <button type="button" data-pop-font="system-sans">无衬线</button>
                <button type="button" data-pop-font="source-serif">思源宋体</button>
            </div>
        </div>
        <div class="ak-pop-row">
            <span>字号大小</span>
            <div class="ak-pop-step">
                <button type="button" data-step="fontSize" data-delta="-1">A-</button>
                <span id="ak-pop-fs-val">17px</span>
                <button type="button" data-step="fontSize" data-delta="1">A+</button>
            </div>
        </div>
        <div class="ak-pop-row">
            <span>行距呼吸</span>
            <div class="ak-pop-step">
                <button type="button" data-step="lineHeight" data-delta="-0.1">-</button>
                <span id="ak-pop-lh-val">1.90</span>
                <button type="button" data-step="lineHeight" data-delta="0.1">+</button>
            </div>
        </div>
        <div class="ak-pop-row">
            <span>书页透度</span>
            <div class="ak-pop-step">
                <button type="button" data-step="cardOpacity" data-delta="-6">更透</button>
                <span id="ak-pop-op-val">82%</span>
                <button type="button" data-step="cardOpacity" data-delta="6">更实</button>
            </div>
        </div>
        <div class="ak-pop-row">
            <span>背景压暗</span>
            <div class="ak-pop-step">
                <button type="button" data-step="bgDim" data-delta="-6">更亮</button>
                <span id="ak-pop-dim-val">22%</span>
                <button type="button" data-step="bgDim" data-delta="6">更暗</button>
            </div>
        </div>
        <div class="ak-pop-row">
            <span>书页宽度</span>
            <div class="ak-pop-step">
                <button type="button" data-step="readerWidth" data-delta="-40">窄</button>
                <span id="ak-pop-rw-val">840px</span>
                <button type="button" data-step="readerWidth" data-delta="40">宽</button>
            </div>
        </div>
        <div class="ak-pop-row">
            <span>极净阅读</span>
            <div class="ak-pop-seg">
                <button type="button" id="ak-pop-toggle-avatars">隐头像</button>
                <button type="button" id="ak-pop-toggle-floaters">隐悬浮</button>
            </div>
        </div>
    `;
    document.body.appendChild(pop);
    pop.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('button') : null;
        if (!btn) return;
        const cfg = getSettings();
        if (btn.dataset.popAccent) {
            cfg.accentTheme = btn.dataset.popAccent;
            window.toastr?.success?.(`已切换界面主色调：${btn.textContent}`);
        } else if (btn.dataset.popScene) {
            if (btn.dataset.popScene === 'night') {
                Object.assign(cfg, { readingTheme: 'ink-dark', readingFont: 'system-serif', fontSize: 17, lineHeight: 1.9, cardOpacity: 80, bgDim: 28, readerWidth: 840 });
            } else if (btn.dataset.popScene === 'book') {
                Object.assign(cfg, { readingTheme: 'slate-soft', readingFont: 'system-serif', fontSize: 18, lineHeight: 1.95, cardOpacity: 88, bgDim: 22, readerWidth: 800 });
            } else if (btn.dataset.popScene === 'day') {
                Object.assign(cfg, { readingTheme: 'paper-warm', readingFont: 'system-serif', fontSize: 17, lineHeight: 1.9, cardOpacity: 92, bgDim: 12, readerWidth: 820 });
            }
            window.toastr?.success?.(`已套用「${btn.textContent}」阅读排版方案`);
        } else if (btn.dataset.popTheme) cfg.readingTheme = btn.dataset.popTheme;
        else if (btn.dataset.popFont) cfg.readingFont = btn.dataset.popFont;
        else if (btn.dataset.step) {
            const delta = Number(btn.dataset.delta);
            if (btn.dataset.step === 'fontSize') cfg.fontSize = Math.min(22, Math.max(14, (Number(cfg.fontSize) || 17) + delta));
            else if (btn.dataset.step === 'lineHeight') cfg.lineHeight = Number(Math.min(2.2, Math.max(1.55, (Number(cfg.lineHeight) || 1.9) + delta)).toFixed(2));
            else if (btn.dataset.step === 'readerWidth') cfg.readerWidth = Math.min(1060, Math.max(640, (Number(cfg.readerWidth) || 840) + delta));
            else if (btn.dataset.step === 'cardOpacity') cfg.cardOpacity = Math.min(96, Math.max(55, (Number(cfg.cardOpacity) || 82) + delta));
            else if (btn.dataset.step === 'bgDim') cfg.bgDim = Math.min(65, Math.max(0, (Number(cfg.bgDim) || 22) + delta));
        } else if (btn.id === 'ak-pop-toggle-avatars') cfg.showAvatars = !cfg.showAvatars;
        else if (btn.id === 'ak-pop-toggle-floaters') cfg.hideFloaters = !cfg.hideFloaters;
        applyState();
        syncControls();
        saveSettings();
    });
    syncReaderPopoverState(getSettings());
    return pop;
}

/** Lazily mounts "More" popover on first open. */
function ensureMorePopover() {
    let more = document.getElementById('ak-more-popover');
    if (more) return more;
    more = document.createElement('div');
    more.id = 'ak-more-popover';
    more.innerHTML = `
        <div class="ak-more-group-lbl">常用工坊与界面</div>
        <button type="button" class="ak-more-item" id="ak-more-we-bg">
            <i class="fa-solid fa-image"></i><span>自定义背景与小红车壁纸</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-helper-dock">
            <i class="fa-solid fa-wand-magic-sparkles"></i><span>酒馆助手拓展收纳台</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-chat-mgr">
            <i class="fa-solid fa-comments"></i><span>角色卡与对话测试管理台</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-char-groups">
            <i class="fa-solid fa-folder-tree"></i><span>角色卡分组管理（批量归类）</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-wi-studio">
            <i class="fa-solid fa-book-open"></i><span>世界书阅览与管理工坊</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-preset-modular">
            <i class="fa-solid fa-cubes"></i><span>模块化预设工作台（大模块整合）</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-shortcuts">
            <i class="fa-solid fa-bolt"></i><span>自定义输入栏快捷栏（三条杠/魔棒）</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-stitcher">
            <i class="fa-solid fa-scissors"></i><span>预设切片与缝合工坊（一键换件）</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-data-sync">
            <i class="fa-solid fa-box-archive"></i><span>酒馆数据一键导入 / 导出 (.zip)</span>
        </button>
        <div class="ak-more-group-lbl">阅读与快捷</div>
        <button type="button" class="ak-more-item" id="ak-more-theme-cycle">
            <i class="fa-solid fa-circle-half-stroke"></i><span>切换护眼纸面（炭墨/青灰/宣纸）</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-admire">
            <i class="fa-solid fa-eye"></i><span>一键赏图（淡出阅读面板）</span>
        </button>
        <div class="ak-more-group-lbl">原版酒馆与系统</div>
        <button type="button" class="ak-more-item" data-more-drawer="sys-settings-button">
            <i class="fa-solid fa-plug"></i><span>API 连接管理</span>
        </button>
        <button type="button" class="ak-more-item" data-more-drawer="ai-config-button">
            <i class="fa-solid fa-sliders"></i><span>原版预设与采样参数</span>
        </button>
        <button type="button" class="ak-more-item" data-more-drawer="extensions-settings-button">
            <i class="fa-solid fa-puzzle-piece"></i><span>全部扩展程序</span>
        </button>
        <button type="button" class="ak-more-item" data-more-drawer="persona-management-button">
            <i class="fa-solid fa-face-smile"></i><span>人设管理</span>
        </button>
        <button type="button" class="ak-more-item" data-more-drawer="user-settings-button">
            <i class="fa-solid fa-user-cog"></i><span>用户与界面设置</span>
        </button>
        <button type="button" class="ak-more-item" data-more-drawer="advanced-formatting-button">
            <i class="fa-solid fa-font"></i><span>AI 回复格式化</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-ext-cfg">
            <i class="fa-solid fa-gear"></i><span>PRTS 性能与外观引擎设置</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-export-logs">
            <i class="fa-solid fa-file-export"></i><span>导出脱敏错误日志 (.zip)</span>
        </button>
        <button type="button" class="ak-more-item" id="ak-more-toggle-orig">
            <i class="fa-solid fa-rotate-left"></i><span>临时切回原版酒馆</span>
        </button>
    `;
    document.body.appendChild(more);
    more.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    more.addEventListener('mousedown', (e) => e.stopPropagation());
    more.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('button') : null;
        if (!btn) return;
        // Stop propagation so opening a target popover (e.g. wallpaper / helper) is NOT immediately closed by document outside-click listener!
        e.stopPropagation();
        closePopovers();
        if (btn.id === 'ak-more-we-bg') {
            void closeActiveStudio(true);
            closeAllDrawers();
            openWePopover();
        } else if (btn.id === 'ak-more-helper-dock') {
            void closeActiveStudio(true);
            closeAllDrawers();
            openHelperPopover();
        } else if (btn.id === 'ak-more-chat-mgr') {
            closeAllDrawers();
            void launchChatManagerStudio();
        } else if (btn.id === 'ak-more-char-groups') {
            closeAllDrawers();
            void openCharGroupManager();
        } else if (btn.id === 'ak-more-wi-studio') {
            closeAllDrawers();
            void launchWorldbookStudio();
        } else if (btn.id === 'ak-more-preset-modular') {
            closeAllDrawers();
            void launchPresetModularStudio();
        } else if (btn.id === 'ak-more-shortcuts') {
            closeAllDrawers();
            void openShortcutCustomizer();
        } else if (btn.id === 'ak-more-stitcher') {
            void closeActiveStudio(true);
            closeAllDrawers();
            if (window.PresetStitcher?.open) void window.PresetStitcher.open('wizard');
            else toggleNativeDrawer('ai-config-button');
        } else if (btn.id === 'ak-more-data-sync') {
            closeAllDrawers();
            void launchDataSyncStudio();
        } else if (btn.dataset.moreDrawer) {
            void closeActiveStudio(true);
            toggleNativeDrawer(btn.dataset.moreDrawer);
        } else if (btn.id === 'ak-more-ext-cfg') {
            void closeActiveStudio(true);
            openExtensionPanel();
        } else if (btn.id === 'ak-more-export-logs') void akExportLogs();
        else if (btn.id === 'ak-more-theme-cycle') {
            const order = ['ink-dark', 'slate-soft', 'paper-warm'];
            const cfg = getSettings();
            cfg.readingTheme = order[(order.indexOf(cfg.readingTheme) + 1) % order.length];
            applyState();
            syncControls();
            saveSettings();
        } else if (btn.id === 'ak-more-admire') {
            void closeActiveStudio(true);
            closeAllDrawers();
            const on = document.body.classList.toggle('ak-admire-mode');
            document.getElementById('ak-rail-admire')?.classList.toggle('is-active', on);
            if (on) window.toastr?.info?.('已进入赏图模式，轻点屏幕或右下角「退出赏图」即可返回');
        } else if (btn.id === 'ak-more-toggle-orig') {
            void closeActiveStudio(true);
            closeAllDrawers();
            document.body.classList.remove('ak-admire-mode');
            getSettings().themeEnabled = false;
            applyState();
            syncControls();
            saveSettings();
            window.toastr?.info?.('已临时切回原版 SillyTavern，点右上角「切回 PRTS 界面」随时一键恢复');
        }
    });
    return more;
}

function ensureDesktopShell() {
    // 0. Full-screen Wallpaper Engine stage (image + auto-pausing HD MP4 video)
    if (!document.getElementById('ak-full-bg')) {
        const bg = document.createElement('div');
        bg.id = 'ak-full-bg';
        bg.dataset.media = 'image';
        bg.setAttribute('aria-hidden', 'true');
        bg.innerHTML = `
            <img id="ak-full-bg-img" alt="">
            <video id="ak-full-bg-video" autoplay loop muted playsinline preload="metadata"></video>
            <div id="ak-full-bg-veil"></div>
        `;
        document.body.prepend(bg);
    }

    // 1. Scrim backdrop
    if (!document.getElementById('ak-drawer-scrim')) {
        const scrim = document.createElement('div');
        scrim.id = 'ak-drawer-scrim';
        scrim.title = '点击空白返回阅读';
        scrim.addEventListener('click', () => { closeAllDrawers(); closePopovers(); });
        document.body.appendChild(scrim);
    }

    // 1.5. Floating 1-click return pill shown ONLY when user temporarily switched to vanilla SillyTavern
    if (!document.getElementById('ak-return-prts-pill')) {
        const retBtn = document.createElement('button');
        retBtn.type = 'button';
        retBtn.id = 'ak-return-prts-pill';
        retBtn.title = '一键切回 PRTS-SillyTavern 界面';
        retBtn.innerHTML = '<i class="fa-solid fa-rotate-right"></i><span>切回 PRTS 界面</span>';
        retBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            getSettings().themeEnabled = true;
            applyState();
            syncControls();
            saveSettings();
            window.toastr?.success?.('已切回 PRTS-SillyTavern 界面');
        });
        document.body.appendChild(retBtn);
    }

    // 1.6. Floating 1-tap exit pill for Admire Wallpaper Mode (crucial on mobile without Alt+G / Esc)
    if (!document.getElementById('ak-admire-exit-btn')) {
        const exitAdmire = document.createElement('button');
        exitAdmire.type = 'button';
        exitAdmire.id = 'ak-admire-exit-btn';
        exitAdmire.title = '退出赏图模式回到聊天 (Esc / Alt+G)';
        exitAdmire.innerHTML = '<i class="fa-solid fa-eye-slash"></i><span>退出赏图</span>';
        exitAdmire.addEventListener('click', (e) => {
            e.stopPropagation();
            document.body.classList.remove('ak-admire-mode');
            document.getElementById('ak-rail-admire')?.classList.remove('is-active');
        });
        document.body.appendChild(exitAdmire);
    }

    // 2. Left 62px vertical rail
    if (!document.getElementById('ak-left-rail')) {
        const rail = document.createElement('nav');
        rail.id = 'ak-left-rail';
        rail.setAttribute('aria-label', 'PRTS-SillyTavern 导航');
        rail.innerHTML = `
            <div class="ak-rail-brand" id="ak-rail-home" title="回到阅读主视野（关闭抽屉）">
                <img id="ak-rail-avatar" src="/arknights-ita/assets/dusk_icon.webp" alt="PRTS-SillyTavern">
                <span>PRTS-ST</span>
            </div>
            <div class="ak-rail-group">
                <button type="button" class="ak-rail-btn" data-drawer="rightNavHolder" title="角色卡与会话列表">
                    <i class="fa-solid fa-address-card"></i><span>角色</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-worldbook" title="世界书阅览工坊（角色世界书 / 单独世界书）">
                    <i class="fa-solid fa-book-atlas"></i><span>世界书</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-preset" title="模块化预设工作台（多条目合一、单选胶囊与核心参数）">
                    <i class="fa-solid fa-sliders"></i><span>预设</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-stitcher" title="预设切片与缝合工坊（一键换文风 / 思维链 / 状态栏）">
                    <i class="fa-solid fa-scissors"></i><span>缝合</span>
                </button>
                <button type="button" class="ak-rail-btn" data-drawer="sys-settings-button" title="API 连接">
                    <i class="fa-solid fa-plug"></i><span>连接</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-proxy" title="内置反代中枢（Robin2API / AutoClaw2API 按需启停）">
                    <span class="ak-rail-badge" id="ak-proxy-badge"></span>
                    <i class="fa-solid fa-server"></i><span>反代</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-helper" title="酒馆助手拓展统一收纳台">
                    <span class="ak-rail-badge" id="ak-helper-badge">0</span>
                    <i class="fa-solid fa-wand-magic-sparkles"></i><span>助手</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-we" title="小红车（Wallpaper Engine）本地 4K / MP4 壁纸库">
                    <span class="ak-rail-badge" id="ak-we-badge"></span>
                    <i class="fa-solid fa-car-side"></i><span>小红车</span>
                </button>
            </div>
            <div class="ak-rail-divider"></div>
            <div class="ak-rail-group">
                <button type="button" class="ak-rail-btn" id="ak-rail-admire" title="一键赏壁纸：淡出面板看完整小红车画面 (Alt+G)">
                    <i class="fa-solid fa-image"></i><span>赏图</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-theme-cycle" title="一键切换护眼阅读底色（炭墨 / 青灰 / 宣纸）">
                    <i class="fa-solid fa-circle-half-stroke"></i><span>护眼</span>
                </button>
            </div>
            <div class="ak-rail-spacer"></div>
            <div class="ak-rail-group">
                <button type="button" class="ak-rail-btn" id="ak-rail-more" title="扩展程序与系统设置">
                    <i class="fa-solid fa-ellipsis"></i><span>更多</span>
                </button>
            </div>
        `;
        document.body.appendChild(rail);

        const stopNativeAutoClose = (e) => { e.stopPropagation(); };
        rail.addEventListener('touchstart', stopNativeAutoClose, { passive: true });
        rail.addEventListener('mousedown', stopNativeAutoClose);

        rail.addEventListener('click', (e) => {
            const btn = e.target instanceof Element ? e.target.closest('button, #ak-rail-home') : null;
            if (!btn) return;
            if (btn.id === 'ak-rail-home') {
                document.body.classList.remove('ak-admire-mode');
                void closeActiveStudio(true);
                closeAllDrawers();
                closePopovers();
                return;
            }
            if (btn.id === 'ak-rail-worldbook') {
                document.body.classList.remove('ak-admire-mode');
                closePopovers();
                closeAllDrawers();
                void launchWorldbookStudio();
                return;
            }
            if (btn.id === 'ak-rail-preset') {
                document.body.classList.remove('ak-admire-mode');
                closePopovers();
                closeAllDrawers();
                void launchPresetModularStudio();
                return;
            }
            if (btn.dataset.drawer) {
                document.body.classList.remove('ak-admire-mode');
                void closeActiveStudio(true);
                closePopovers();
                toggleNativeDrawer(btn.dataset.drawer);
                return;
            }
            if (btn.id === 'ak-rail-stitcher') {
                document.body.classList.remove('ak-admire-mode');
                void closeActiveStudio(true);
                closePopovers();
                closeAllDrawers();
                if (window.PresetStitcher?.open) void window.PresetStitcher.open('wizard');
                else toggleNativeDrawer('ai-config-button');
                return;
            }
            if (btn.id === 'ak-rail-proxy') { void closeActiveStudio(true); openProxyPopover(); return; }
            if (btn.id === 'ak-rail-helper') { void closeActiveStudio(true); openHelperPopover(); return; }
            if (btn.id === 'ak-rail-we') { void closeActiveStudio(true); openWePopover(); return; }
            if (btn.id === 'ak-rail-admire') {
                const on = document.body.classList.toggle('ak-admire-mode');
                btn.classList.toggle('is-active', on);
                return;
            }
            if (btn.id === 'ak-rail-theme-cycle') {
                const order = ['ink-dark', 'slate-soft', 'paper-warm'];
                const cfg = getSettings();
                cfg.readingTheme = order[(order.indexOf(cfg.readingTheme) + 1) % order.length];
                applyState();
                syncControls();
                saveSettings();
                return;
            }
            if (btn.id === 'ak-rail-more') {
                const pop = ensureMorePopover();
                const wasOpen = pop.classList.contains('is-open');
                closePopovers();
                if (!wasOpen) pop.classList.add('is-open');
            }
        });
    }

    // 3. Minimal transparent top reader bar (popovers are lazily created on first click!)
    if (!document.getElementById('ak-reader-bar')) {
        const bar = document.createElement('header');
        bar.id = 'ak-reader-bar';
        bar.innerHTML = `
            <div class="ak-bar-left" id="ak-bar-switcher-trigger" title="点击一键切换最近角色或当前角色历史存档">
                <span class="ak-bar-tag">PRTS</span>
                <span class="ak-bar-title" id="ak-bar-title">PRTS-SillyTavern</span>
                <span class="ak-bar-meta" id="ak-bar-meta">STANDBY</span>
                <i class="fa-solid fa-chevron-down ak-bar-caret"></i>
            </div>
            <div class="ak-bar-actions">
                <button type="button" class="ak-bar-pill" id="ak-btn-close-drawer" title="关闭当前页面返回聊天">
                    <i class="fa-solid fa-xmark"></i><span>返回聊天</span>
                </button>
                <button type="button" class="ak-bar-pill ak-api-pill" id="ak-bar-api-pill" title="查看模型连接状态或一键连接">
                    <span class="ak-api-dot"></span>
                    <span class="ak-api-pill-text">未连接 · 点此直连</span>
                </button>
                <span class="ak-bar-we-badge" id="ak-bar-we-badge" title="点击打开小红车壁纸库切换">小红车连接中...</span>
                <button type="button" class="ak-bar-pill" id="ak-btn-typography" title="护眼色调、字号、行距与透光度">
                    <i class="fa-solid fa-font"></i><span>阅读排版</span>
                </button>
                <button type="button" class="ak-bar-pill" id="ak-btn-open-cfg" title="一键性能档位、热更新、局域网地址与故障体检">
                    <i class="fa-solid fa-sliders"></i><span>控制台</span>
                </button>
            </div>
            <div id="ak-read-progress"></div>
        `;
        document.body.appendChild(bar);

        const stopBarAutoClose = (e) => { e.stopPropagation(); };
        bar.addEventListener('touchstart', stopBarAutoClose, { passive: true });
        bar.addEventListener('mousedown', stopBarAutoClose);

        bar.addEventListener('click', (e) => {
            const target = e.target instanceof Element ? e.target.closest('button, #ak-bar-we-badge, #ak-bar-switcher-trigger') : null;
            if (!target) return;
            if (target.id === 'ak-bar-switcher-trigger') { void closeActiveStudio(true); openQuickSwitcherPopover(); return; }
            if (target.id === 'ak-btn-close-drawer') { void closeActiveStudio(true); closeAllDrawers(); closePopovers(); return; }
            if (target.id === 'ak-bar-api-pill') { void closeActiveStudio(true); closePopovers(); toggleNativeDrawer('sys-settings-button'); return; }
            if (target.id === 'ak-bar-we-badge') { void closeActiveStudio(true); openWePopover(); return; }
            if (target.id === 'ak-btn-typography') {
                const pop = ensureReaderPopover();
                const wasOpen = pop.classList.contains('is-open');
                closePopovers();
                if (!wasOpen) {
                    syncReaderPopoverState(getSettings());
                    pop.classList.add('is-open');
                }
                return;
            }
            if (target.id === 'ak-btn-open-cfg') {
                openQuickConsolePopover(applyState);
            }
        });
    }

    if (!window.__akShellListenersV4) {
        window.__akShellListenersV4 = true;

        const drawerObserver = new MutationObserver(() => {
            scheduleSyncRailActiveStates();
        });
        document.querySelectorAll('#top-settings-holder .drawer-content').forEach((el) => {
            drawerObserver.observe(el, { attributes: true, attributeFilter: ['class'] });
        });

        window.__prtsCloseOverlays = () => {
            const openDialog = document.querySelector('dialog.popup.ps-popup-dialog[open], dialog.popup[open]');
            if (openDialog) {
                openDialog.querySelector('.popup-button-cancel, .popup-button-ok, .popup-button-close')?.click();
                return true;
            }
            if (document.getElementById('ak-studio-sheet')) {
                void closeActiveStudio(true);
                return true;
            }
            const hadFloorDrawer = Boolean(document.getElementById('ak-floor-drawer')?.classList.contains('is-open'));
            if (hadFloorDrawer) closeFloorDrawer();
            const hadOpenPopover = Boolean(document.querySelector('#ak-we-popover.is-open, #ak-proxy-popover.is-open, #ak-helper-popover.is-open, #ak-reader-popover.is-open, #ak-more-popover.is-open, #ak-quick-switcher-popover.is-open, #ak-quick-console-popover.is-open'));
            const hadOpenDrawer = Boolean(document.querySelector('#top-settings-holder .drawer-content.openDrawer'));
            if (hadOpenPopover) closePopovers();
            if (hadOpenDrawer) closeAllDrawers();
            return hadFloorDrawer || hadOpenPopover || hadOpenDrawer;
        };
        window.__prtsOnResume = () => {
            const vid = document.getElementById('ak-full-bg-video');
            if (vid && vid.getAttribute('src') && !document.hidden && getSettings().weVideoPlay && !(isMobileViewport() && getSettings().lowSpec)) {
                vid.play().catch(() => {});
            }
            updateApiStatusPill();
        };
        window.__prtsOnMemoryTrim = () => {
            const wePop = document.getElementById('ak-we-popover');
            if (wePop && !wePop.classList.contains('is-open')) {
                const grid = wePop.querySelector('#ak-we-grid');
                if (grid) grid.innerHTML = '';
            }
            if (document.hidden) {
                document.getElementById('ak-full-bg-video')?.pause?.();
            }
        };

        document.addEventListener('click', (e) => {
            const el = e.target instanceof Element ? e.target : null;
            if (!el || !el.isConnected) return;
            // In admire mode, tapping empty background/canvas exits cleanly on mobile & desktop
            if (document.body.classList.contains('ak-admire-mode') && !el.closest('#ak-left-rail, #ak-reader-bar, #ak-more-popover, #ak-admire-exit-btn')) {
                document.body.classList.remove('ak-admire-mode');
                document.getElementById('ak-rail-admire')?.classList.remove('is-active');
                return;
            }
            let stateChanged = false;
            const closeIfOutside = (popId, keepSel, onClose) => {
                const pop = document.getElementById(popId);
                if (pop && pop.classList.contains('is-open') && !el.closest(keepSel)) {
                    pop.classList.remove('is-open');
                    if (onClose) onClose(pop);
                    stateChanged = true;
                }
            };
            closeIfOutside('ak-reader-popover', '#ak-reader-popover, #ak-btn-typography');
            closeIfOutside('ak-more-popover', '#ak-more-popover, #ak-rail-more');
            closeIfOutside('ak-helper-popover', '#ak-helper-popover, #ak-rail-helper, #ak-more-helper-dock');
            closeIfOutside('ak-proxy-popover', '#ak-proxy-popover, #ak-rail-proxy, #ak-open-proxy-hub');
            closeIfOutside('ak-quick-switcher-popover', '#ak-quick-switcher-popover, #ak-bar-switcher-trigger');
            closeIfOutside('ak-quick-console-popover', '#ak-quick-console-popover, #ak-btn-open-cfg');
            closeIfOutside('ak-we-popover', '#ak-we-popover, #ak-rail-we, #ak-bar-we-badge, #ak-more-we-bg, #ak-we-open-picker', (pop) => {
                const grid = pop.querySelector('#ak-we-grid');
                if (grid) grid.innerHTML = '';
            });
            if (stateChanged || el.closest('#ak-left-rail, .drawer-toggle, .custom-drawer-opener, #ak-drawer-scrim')) {
                scheduleSyncRailActiveStates();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (document.body.classList.contains('ak-admire-mode')) {
                    document.body.classList.remove('ak-admire-mode');
                    document.getElementById('ak-rail-admire')?.classList.remove('is-active');
                    return;
                }
                if (document.getElementById('ak-studio-sheet')) {
                    void closeActiveStudio(true);
                    return;
                }
                closePopovers();
                if (document.body.classList.contains('ak-drawer-open')) closeAllDrawers();
                return;
            }
            if (e.altKey && (e.key === 'g' || e.key === 'G')) {
                e.preventDefault();
                const on = document.body.classList.toggle('ak-admire-mode');
                document.getElementById('ak-rail-admire')?.classList.toggle('is-active', on);
            }
        });

        document.addEventListener('visibilitychange', () => {
            const vid = document.getElementById('ak-full-bg-video');
            if (!vid || !vid.getAttribute('src')) return;
            if (document.hidden) vid.pause();
            else if (getSettings().weVideoPlay && !(isMobileViewport() && getSettings().lowSpec)) {
                vid.play().catch(() => {});
            }
        });

        let baselineViewportH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
        const syncMobileKeyboard = () => {
            if (!isMobileViewport()) {
                document.body.classList.remove('ak-keyboard-open');
                return;
            }
            const vv = window.visualViewport;
            if (!vv) {
                document.body.classList.remove('ak-keyboard-open');
                return;
            }
            if (vv.height > baselineViewportH) baselineViewportH = vv.height;
            document.body.classList.toggle('ak-keyboard-open', (baselineViewportH - vv.height) > 150);
        };
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', syncMobileKeyboard, { passive: true });
        }
        window.addEventListener('orientationchange', () => {
            setTimeout(() => {
                baselineViewportH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
                syncMobileKeyboard();
                applyWallpaperMedia();
            }, 300);
        });
        let resizeTimer = null;
        window.addEventListener('resize', () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (!isMobileViewport()) baselineViewportH = window.innerHeight;
                syncMobileKeyboard();
                document.body.classList.toggle('ak-mobile-mode', isMobileViewport());
                applyWallpaperMedia();
            }, 100);
        }, { passive: true });
        document.body.classList.toggle('ak-mobile-mode', isMobileViewport());
        document.body.classList.toggle('ak-touch-device', isAndroidOrTouchDevice());

        const chat = document.getElementById('chat');
        if (chat) {
            chat.addEventListener('scroll', updateReaderProgress, { passive: true });
        }
    }
}

jQuery(async () => {
    try {
        document.getElementById('ak-ita-stage')?.remove();
        document.getElementById('ak-quick-dock')?.remove();
        document.getElementById('ak-right-showcase')?.remove();
        document.getElementById('ak-right-gallery')?.remove();

        ensureDesktopShell();
        initPageSimplifiers(applyState, { openProxyPopover });
        initFloorNavigator();
        initCustomShortcutBar();
        applyState();
        optimizeImageDecoding(document);

        const cfg = getSettings();
        void fetchWallpaperLibrary(Boolean(cfg.weAutoSync));
        void fetchProxyStatus();

        setTimeout(() => {
            renderHelperPopover();
            optimizeImageDecoding(document);
        }, 1200);
        setTimeout(renderHelperPopover, 3500);

        const ctx = getContext();
        const ev = ctx?.eventSource;
        const types = ctx?.eventTypes;
        if (ev && types) {
            let chatUpdateTimer = null;
            const onChatUpdate = () => {
                if (chatUpdateTimer) clearTimeout(chatUpdateTimer);
                chatUpdateTimer = setTimeout(() => {
                    updateReaderHeader();
                    renderHelperPopover();
                    scheduleFloorNavRefresh(40);
                    optimizeImageDecoding(document.getElementById('chat') || document);
                }, 160);
            };
            const onMessageRenderStabilize = () => {
                onChatUpdate();
                stabilizeChatBottomAfterRender();
            };
            if (types.GENERATION_STARTED) ev.on(types.GENERATION_STARTED, trackChatBottomIntent);
            if (types.CHAT_CHANGED) ev.on(types.CHAT_CHANGED, () => {
                setUserNearBottom(true);
                onChatUpdate();
            });
            if (types.MESSAGE_SENT) ev.on(types.MESSAGE_SENT, () => {
                setUserNearBottom(true);
                onMessageRenderStabilize();
            });
            if (types.MESSAGE_RECEIVED) ev.on(types.MESSAGE_RECEIVED, onMessageRenderStabilize);
            if (types.CHARACTER_MESSAGE_RENDERED) ev.on(types.CHARACTER_MESSAGE_RENDERED, onMessageRenderStabilize);
            if (types.GENERATION_ENDED) ev.on(types.GENERATION_ENDED, stabilizeChatBottomAfterRender);
            if (types.ONLINE_STATUS_CHANGED) ev.on(types.ONLINE_STATUS_CHANGED, updateApiStatusPill);
            if (types.APP_READY) ev.on(types.APP_READY, updateApiStatusPill);
        }

        const html = await renderExtensionTemplateAsync(TEMPLATE_PATH, 'settings');
        const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (container) {
            container.insertAdjacentHTML('beforeend', html);
            const root = document.getElementById('ak-ita-settings');
            if (root) {
                syncControls();
                bindSettingsEvents(root, {
                    applyState,
                    renderWePopover,
                    fetchWallpaperLibrary,
                    closeAllDrawers,
                    openWePopover,
                    openProxyPopover,
                });
                updateWeStatusUI();
                applyNativePerformanceTuning(getSettings());
                void akRefreshLogStatus();
            }
        }
    } catch (err) {
        console.error('[PRTS-SillyTavern] Failed to initialize v4 Wallpaper Engine shell:', err);
    }
});
