import { extension_settings, getContext, renderExtensionTemplateAsync } from '../../../extensions.js';
import { power_user } from '../../../power-user.js';

const EXT_KEY = 'arknightsItaUi';
const TEMPLATE_PATH = 'third-party/arknights-ita-ui';
const WE_API = '/api/plugins/wallpaper-engine-bridge';
const LOGGER_API = '/api/plugins/prts-error-logger';
const PROXY_API = '/api/plugins/prts-proxy-hub';
const SCHEMA_VERSION = 5;

// ============================================================================
// 自动错误日志上报（写入安装目录 错误日志/ 文件夹，支持一键导出）
// ============================================================================
const __akLogState = {
    seen: new Map(),
    windowStart: Date.now(),
    windowCount: 0,
};

function akReportError(payload) {
    try {
        if (typeof payload === 'string') payload = { message: payload };
        const message = String(payload.message || '').slice(0, 4000);
        if (!message) return;
        const key = `${payload.kind || 'error'}|${message.slice(0, 240)}|${payload.source || ''}|${payload.line || ''}`;
        const now = Date.now();
        const last = __akLogState.seen.get(key) || 0;
        if (now - last < 8000) return; // 同类错误 8 秒内去重
        __akLogState.seen.set(key, now);
        if (__akLogState.seen.size > 200) __akLogState.seen.clear();

        if (now - __akLogState.windowStart > 30000) {
            __akLogState.windowStart = now;
            __akLogState.windowCount = 0;
        }
        if (__akLogState.windowCount >= 40) return; // 限流，防止错误风暴拖慢界面
        __akLogState.windowCount += 1;

        const body = {
            kind: payload.kind || 'error',
            message,
            stack: payload.stack ? String(payload.stack).slice(0, 12000) : '',
            source: payload.source || '',
            line: payload.line || 0,
            col: payload.col || 0,
            page: location.href,
            ua: navigator.userAgent,
            extra: payload.extra || '',
            clientTime: new Date().toISOString(),
        };

        const headers = { 'Content-Type': 'application/json' };
        try {
            Object.assign(headers, getContext().getRequestHeaders?.() || {});
        } catch { /* ignore */ }

        fetch(`${LOGGER_API}/report`, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            keepalive: true,
        }).catch(() => { /* silently ignore logger network failures */ });
    } catch {
        // 日志上报本身绝不能抛错
    }
}

function akInstallErrorLoggers() {
    if (window.__akErrorLoggersInstalled) return;
    window.__akErrorLoggersInstalled = true;

    window.addEventListener('error', (event) => {
        try {
            const target = event.target;
            if (target && target !== window && (target.src || target.href)) {
                const rawAttr = String(target.getAttribute?.('src') || target.getAttribute?.('href') || '').trim();
                // 空 src/href（如 <img src="">）会触发出指向页面本身的伪资源错误，忽略这类噪音
                if (!rawAttr) return;
                const tag = target.tagName ? target.tagName.toLowerCase() : 'resource';
                akReportError({
                    kind: 'resource-error',
                    message: `资源加载失败: <${tag}> ${target.src || target.href}`,
                    source: target.src || target.href,
                    extra: `outerHTML: ${String(target.outerHTML || '').slice(0, 500)}`,
                });
                return;
            }
            akReportError({
                kind: 'error',
                message: event.message || event.error?.message || '未知脚本错误',
                stack: event.error?.stack || '',
                source: event.filename || '',
                line: event.lineno || 0,
                col: event.colno || 0,
            });
        } catch { /* ignore */ }
    }, true);

    window.addEventListener('unhandledrejection', (event) => {
        try {
            const reason = event.reason;
            let message;
            if (reason instanceof Error) message = reason.message;
            else if (typeof reason === 'string') message = reason;
            else {
                try { message = JSON.stringify(reason); } catch { message = String(reason); }
            }
            akReportError({
                kind: 'unhandledrejection',
                message: message || '未处理的 Promise 拒绝',
                stack: reason?.stack || '',
            });
        } catch { /* ignore */ }
    });

    // 包装 console.error，捕获酒馆本体与第三方扩展通过控制台打印的报错（带防循环）
    const origConsoleError = console.error.bind(console);
    let inConsoleHook = false;
    console.error = (...args) => {
        try {
            origConsoleError(...args);
        } finally {
            if (!inConsoleHook) {
                inConsoleHook = true;
                try {
                    const text = args.map((a) => {
                        if (typeof a === 'string') return a;
                        if (a instanceof Error) return `${a.name}: ${a.message}\n${a.stack || ''}`;
                        try { return JSON.stringify(a); } catch { return String(a); }
                    }).join(' ').slice(0, 6000);
                    if (text && !text.includes('[PRTS-LOG]')) {
                        akReportError({ kind: 'console.error', message: text });
                    }
                } catch { /* ignore */ } finally {
                    inConsoleHook = false;
                }
            }
        }
    };
}

async function akExportLogs() {
    try {
        const res = await fetch(`${LOGGER_API}/export`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
        a.href = url;
        a.download = `PRTS-SillyTavern-错误日志-${ts}.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        window.toastr?.success?.('错误日志压缩包已开始下载');
    } catch (err) {
        window.toastr?.error?.(`导出错误日志失败：${err?.message || err}`);
    }
}

async function akRefreshLogStatus() {
    const el = document.getElementById('ak-log-status');
    if (!el) return;
    try {
        const res = await fetch(`${LOGGER_API}/status`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!data.ok || !data.folderName) {
            el.textContent = '日志目录：未初始化（请重启 PRTS-SillyTavern 服务端）';
            return;
        }
        const fileCount = Array.isArray(data.files) ? data.files.length : 0;
        const fallbackNote = data.usedFallbackPinyin ? '（中文目录不可用，已回退拼音目录）' : '';
        el.textContent = `日志目录：${data.folderName}\\${fallbackNote} · 路径 ${data.folderPath} · 文件 ${fileCount} 个 · 累计记录 ${data.totalReports ?? 0}`;
    } catch {
        el.textContent = '错误日志服务未加载（请重启 PRTS-SillyTavern 服务端后刷新）';
    }
}

akInstallErrorLoggers();

const HIDE_KEYS = [
    'mes_translate', 'mes_sd', 'mes_narrate', 'mes_prompt', 'mes_hide',
    'mes_media', 'mes_embed', 'mes_bookmark', 'mes_branch', 'mes_copy',
    'opt_an', 'opt_cfg', 'opt_logprobs', 'opt_bookmark', 'opt_group',
    'opt_close', 'opt_delete', 'opt_impersonate', 'opt_continue',
    'input_wand', 'input_impersonate', 'input_continue', 'input_stscript',
    'wand_sd', 'wand_tts', 'wand_translate', 'wand_gallery', 'wand_caption',
    'wand_dice', 'wand_token', 'wand_databank', 'wand_attach',
];

const PRESETS = {
    keep: [],
    clean: [
        'mes_translate', 'mes_sd', 'mes_narrate', 'mes_media', 'mes_embed',
        'opt_cfg', 'opt_logprobs', 'opt_group',
        'input_stscript',
        'wand_sd', 'wand_tts', 'wand_translate', 'wand_gallery', 'wand_caption', 'wand_dice',
    ],
    minimal: [
        'mes_translate', 'mes_sd', 'mes_narrate', 'mes_prompt', 'mes_media',
        'mes_embed', 'mes_bookmark', 'mes_branch',
        'opt_cfg', 'opt_logprobs', 'opt_bookmark', 'opt_group', 'opt_close',
        'input_wand', 'input_impersonate', 'input_stscript',
        'wand_sd', 'wand_tts', 'wand_translate', 'wand_gallery', 'wand_caption',
        'wand_dice', 'wand_token', 'wand_databank', 'wand_attach',
    ],
};

function makeHiddenMap(keys) {
    const map = {};
    for (const k of HIDE_KEYS) map[k] = keys.includes(k);
    return map;
}

const DEFAULT_SETTINGS = {
    schemaVersion: SCHEMA_VERSION,
    themeEnabled: true,
    weAutoSync: true,
    weWallpaperId: '',
    weVideoPlay: true,
    weFilterArknights: true,
    hoverActions: true,
    hideFloaters: true,
    collapseQr: true,
    lowSpec: true,
    virtualizeChat: true,
    syncStPerf: true,
    showAvatars: true,
    readingTheme: 'ink-dark',
    readingFont: 'system-serif',
    fontSize: 17,
    lineHeight: 1.9,
    readerWidth: 840,
    cardOpacity: 82,
    bgDim: 22,
    hidden: makeHiddenMap(PRESETS.clean),
};

let weLibrary = { available: false, activeId: null, items: [] };
let proxyHubState = { ok: false, proxies: [], error: '' };
const proxyBusy = new Set();

const LOW_FREQ_NATIVE_EXTS = [
    'tts', 'stable-diffusion', 'translate', 'caption', 'expressions', 'vectors', 'gallery',
];

function toggleLowFreqNativeExts(sleep) {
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

// ============================================================================
// Built-in Reverse Proxy Hub Client (Robin2API + AutoClaw2API)
// ============================================================================
async function fetchProxyStatus() {
    try {
        const res = await fetch(`${PROXY_API}/status`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        proxyHubState = {
            ok: Boolean(data?.ok),
            proxies: Array.isArray(data?.proxies) ? data.proxies : [],
            lanAddresses: Array.isArray(data?.lanAddresses) ? data.lanAddresses : [],
            error: data?.error || '',
        };
    } catch {
        proxyHubState = {
            ok: false,
            proxies: [],
            error: '内置反代插件未加载（请确认 config.yaml 已开启 enableServerPlugins 并重启服务端）',
        };
    }
    updateProxyBadge();
    renderProxyPopover();
}

function updateProxyBadge() {
    const badge = document.getElementById('ak-proxy-badge');
    if (!badge) return;
    const runningCount = proxyHubState.proxies.filter((p) => p.running).length;
    badge.textContent = runningCount > 0 ? String(runningCount) : '';
    badge.classList.toggle('has-count', runningCount > 0);
}

async function controlProxy(id, action) {
    if (proxyBusy.has(id)) return;
    proxyBusy.add(id);
    renderProxyPopover();
    try {
        const headers = { 'Content-Type': 'application/json' };
        try { Object.assign(headers, getContext().getRequestHeaders?.() || {}); } catch { /* ignore */ }
        const res = await fetch(`${PROXY_API}/${action}/${encodeURIComponent(id)}`, {
            method: 'POST',
            headers,
            body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) {
            throw new Error(data?.error || `HTTP ${res.status}`);
        }
        window.toastr?.success?.(action === 'start' ? `${data.proxy?.name || id} 已启动` : `${data.proxy?.name || id} 已停止`);
    } catch (err) {
        window.toastr?.error?.(`${action === 'start' ? '启动' : '停止'}失败：${err?.message || err}`);
    } finally {
        proxyBusy.delete(id);
        await fetchProxyStatus();
    }
}

function bindProxyToSillyTavern(proxy) {
    try {
        // Switch SillyTavern OpenAI Chat Completion source to Custom and fill local reverse proxy /v1 endpoint
        const mainApi = document.getElementById('main_api');
        if (mainApi && mainApi.value !== 'openai') {
            mainApi.value = 'openai';
            mainApi.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const sourceSel = document.getElementById('chat_completion_source');
        if (sourceSel) {
            sourceSel.value = 'custom';
            sourceSel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const urlInput = document.getElementById('custom_api_url_text');
        if (urlInput) {
            urlInput.value = proxy.apiBaseUrl;
            urlInput.dispatchEvent(new Event('input', { bubbles: true }));
            urlInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
        closePopovers();
        const apiBlock = document.getElementById('rm_api_block');
        if (apiBlock && apiBlock.classList.contains('closedDrawer')) {
            toggleNativeDrawer('sys-settings-button');
        }
        window.toastr?.success?.(`已将自定义端点填入 ${proxy.apiBaseUrl}，填写 API Key 后即可点击连接！`);
    } catch (err) {
        window.toastr?.error?.(`自动填入端点失败：${err?.message || err}`);
    }
}

function renderProxyPopover() {
    const pop = document.getElementById('ak-proxy-popover');
    if (!pop) return;
    const body = pop.querySelector('#ak-proxy-list');
    const sub = pop.querySelector('#ak-proxy-sub');
    if (!body) return;

    if (!proxyHubState.ok) {
        if (sub) sub.textContent = 'PROXY HUB OFFLINE';
        body.innerHTML = `<div class="ak-hp-empty">${proxyHubState.error || '内置反代插件未就绪'}</div>`;
        return;
    }

    const runningCount = proxyHubState.proxies.filter((p) => p.running).length;
    if (sub) {
        const lanHint = Array.isArray(proxyHubState.lanAddresses) && proxyHubState.lanAddresses[0]
            ? ` · 局域网 ${proxyHubState.lanAddresses[0].address}`
            : '';
        sub.textContent = `BUILT-IN GATEWAYS // ${runningCount} / ${proxyHubState.proxies.length} RUNNING${lanHint}`;
    }

    body.innerHTML = '';
    for (const p of proxyHubState.proxies) {
        const busy = proxyBusy.has(p.id);
        const card = document.createElement('div');
        card.className = `ak-proxy-card ${p.running ? 'is-running' : ''}`;
        const statusText = busy
            ? '处理中...'
            : (p.running ? (p.externalRunning ? '运行中 (外部)' : '运行中') : (p.installed ? '已休眠 (0内存)' : '缺少程序'));
        card.innerHTML = `
            <div class="ak-proxy-top">
                <div>
                    <div class="ak-proxy-name"></div>
                    <div class="ak-proxy-sub"></div>
                </div>
                <span class="ak-proxy-state ${p.running ? 'is-on' : ''}">${statusText}</span>
            </div>
            <div class="ak-proxy-meta">
                <span>接口: <code>${p.apiBaseUrl}</code></span>
            </div>
            <div class="ak-proxy-hint"></div>
            <div class="ak-proxy-actions">
                <button type="button" class="ak-we-tool-btn ak-proxy-act-toggle" ${busy || !p.installed ? 'disabled' : ''}>
                    <i class="fa-solid ${p.running ? 'fa-stop' : 'fa-play'}"></i>
                    <span>${p.running ? '停止' : '启动'}</span>
                </button>
                <button type="button" class="ak-we-tool-btn ak-proxy-act-admin" ${p.running ? '' : 'disabled'}>
                    <i class="fa-solid fa-up-right-from-square"></i>
                    <span>管理台</span>
                </button>
                <button type="button" class="ak-we-tool-btn ak-proxy-act-bind">
                    <i class="fa-solid fa-plug-circle-check"></i>
                    <span>填入酒馆</span>
                </button>
            </div>
        `;
        card.querySelector('.ak-proxy-name').textContent = p.name;
        card.querySelector('.ak-proxy-sub').textContent = p.subtitle;
        card.querySelector('.ak-proxy-hint').textContent = p.defaultApiKeyHint;

        card.querySelector('.ak-proxy-act-toggle')?.addEventListener('click', () => {
            if (p.running && p.externalRunning) {
                window.toastr?.info?.(`${p.name} 是从外部独立启动的，如需关闭请在外部停止。`);
                return;
            }
            void controlProxy(p.id, p.running ? 'stop' : 'start');
        });
        card.querySelector('.ak-proxy-act-admin')?.addEventListener('click', () => {
            window.open(p.adminUrl, '_blank', 'noopener');
        });
        card.querySelector('.ak-proxy-act-bind')?.addEventListener('click', () => {
            bindProxyToSillyTavern(p);
        });
        body.appendChild(card);
    }
}

function openProxyPopover() {
    const pop = document.getElementById('ak-proxy-popover');
    const wasOpen = pop?.classList.contains('is-open');
    closePopovers();
    if (!wasOpen) {
        pop?.classList.add('is-open');
        renderProxyPopover();
        void fetchProxyStatus();
        syncRailActiveStates();
    }
}

function getSettings() {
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

function saveSettings() {
    getContext().saveSettingsDebounced();
}

// ============================================================================
// Wallpaper Engine Bridge Client
// ============================================================================
async function fetchWallpaperLibrary(syncDesktop = false) {
    try {
        const res = await fetch(`${WE_API}/library`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        weLibrary = data && typeof data === 'object' ? data : { available: false, items: [] };

        const cfg = getSettings();
        if (weLibrary.available) {
            if (syncDesktop && weLibrary.activeId) {
                cfg.weWallpaperId = weLibrary.activeId;
                saveSettings();
            } else if (!cfg.weWallpaperId || !weLibrary.items.some(i => i.id === cfg.weWallpaperId)) {
                cfg.weWallpaperId = weLibrary.activeId || weLibrary.items[0]?.id || '';
            }
        }
    } catch (err) {
        weLibrary = { available: false, error: '小红车桥接未加载（需重启酒馆服务端一次）', items: [] };
    }
    applyWallpaperMedia();
    renderWePopover();
    updateWeStatusUI();
}

function getSelectedWeItem() {
    const cfg = getSettings();
    if (!weLibrary.available || !Array.isArray(weLibrary.items) || weLibrary.items.length === 0) {
        return null;
    }
    return weLibrary.items.find(i => i.id === cfg.weWallpaperId)
        || weLibrary.items.find(i => i.id === weLibrary.activeId)
        || weLibrary.items[0];
}

function isMobileViewport() {
    return window.matchMedia('(max-width: 860px)').matches;
}

function isAndroidOrTouchDevice() {
    return /Android|Mobile|HarmonyOS/i.test(navigator.userAgent || '')
        || window.matchMedia('(pointer: coarse)').matches;
}

function applyWallpaperMedia() {
    const stage = document.getElementById('ak-full-bg');
    const imgEl = document.getElementById('ak-full-bg-img');
    const vidEl = document.getElementById('ak-full-bg-video');
    const badgeEl = document.getElementById('ak-bar-we-badge');
    if (!stage || !imgEl || !vidEl) return;

    const cfg = getSettings();
    const item = getSelectedWeItem();

    if (!item) {
        // Fallback to local built-in Dusk artwork if WE unavailable (use lighter vertical card on portrait phones)
        stage.dataset.media = 'image';
        if (vidEl.getAttribute('src')) {
            vidEl.pause();
            vidEl.removeAttribute('src');
            vidEl.load();
        }
        const fallback = isMobileViewport() ? '/arknights-ita/pixiv/dusk_card.webp' : '/arknights-ita/pixiv/dusk_bg.webp';
        if (imgEl.getAttribute('src') !== fallback) imgEl.setAttribute('src', fallback);
        if (badgeEl) badgeEl.textContent = '小红车未连（点击检查）';
        return;
    }

    // On mobile/Android low-spec viewports, prefer static HD frame over heavy 2.5K MP4 decode to save battery & RAM
    const useVideo = item.kind === 'video' && Boolean(cfg.weVideoPlay) && !(isMobileViewport() && cfg.lowSpec);
    if (useVideo) {
        stage.dataset.media = 'video';
        vidEl.muted = true;
        vidEl.loop = true;
        vidEl.playsInline = true;
        if (vidEl.getAttribute('src') !== item.mediaUrl) {
            vidEl.poster = item.previewUrl || '';
            vidEl.src = item.mediaUrl;
            vidEl.oncanplay = () => {
                if (!document.hidden && getSettings().weVideoPlay) {
                    vidEl.play().catch(() => {});
                }
            };
            vidEl.load();
        }
        if (!document.hidden) {
            vidEl.play().catch(() => {});
        }
        if (badgeEl) badgeEl.textContent = `▶ 小红车 · ${item.title}`;
    } else {
        stage.dataset.media = 'image';
        if (vidEl.getAttribute('src')) {
            vidEl.pause();
            vidEl.removeAttribute('src');
            vidEl.load();
        }
        const targetUrl = item.posterUrl || item.mediaUrl || item.previewUrl;
        if (targetUrl && imgEl.getAttribute('src') !== targetUrl) {
            imgEl.setAttribute('src', targetUrl);
        }
        if (badgeEl) badgeEl.textContent = `4K 小红车 · ${item.title}`;
    }

    // Update left rail avatar badge to match Arknights operator icon or current preview
    const railIcon = document.getElementById('ak-rail-avatar');
    if (railIcon) {
        let iconUrl = '/arknights-ita/assets/dusk_icon.webp';
        if (/空弦|archetto/i.test(item.title)) iconUrl = '/arknights-ita/assets/archetto_icon.webp';
        else if (/克洛丝|kroos/i.test(item.title)) iconUrl = '/arknights-ita/assets/kroos_icon.webp';
        else if (item.previewUrl) iconUrl = item.previewUrl;
        if (railIcon.getAttribute('src') !== iconUrl) railIcon.setAttribute('src', iconUrl);
    }
}

function updateWeStatusUI() {
    const statusEl = document.getElementById('ak-we-status');
    const weCountBadge = document.getElementById('ak-we-badge');
    if (weCountBadge) {
        weCountBadge.textContent = weLibrary.available ? String(weLibrary.items.length) : '';
        weCountBadge.classList.toggle('has-count', Boolean(weLibrary.available && weLibrary.items.length > 0));
    }
    if (!statusEl) return;
    if (!weLibrary.available) {
        statusEl.textContent = `小红车状态：${weLibrary.error || '未检测到'}`;
        return;
    }
    const cur = getSelectedWeItem();
    const akCount = weLibrary.items.filter(x => x.isArknights).length;
    statusEl.textContent = `已直连小红车 · 共 ${weLibrary.items.length} 个壁纸（明日方舟 ${akCount} 个）· 当前：${cur ? cur.title : '无'}`;
}

async function pushWallpaperToDesktop(id) {
    try {
        await fetch(`${WE_API}/apply-desktop`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(getContext().getRequestHeaders?.() || {}),
            },
            body: JSON.stringify({ id }),
        });
        setTimeout(() => fetchWallpaperLibrary(false), 900);
    } catch {
        // ignore
    }
}

function renderWePopover() {
    const pop = document.getElementById('ak-we-popover');
    if (!pop || !pop.classList.contains('is-open')) return;
    const grid = pop.querySelector('#ak-we-grid');
    const sub = pop.querySelector('#ak-we-sub');
    const akBtn = pop.querySelector('#ak-we-filter-ak');
    const vidBtn = pop.querySelector('#ak-we-toggle-vid');
    if (!grid) return;

    const cfg = getSettings();
    akBtn?.classList.toggle('is-active', Boolean(cfg.weFilterArknights));
    vidBtn?.classList.toggle('is-active', Boolean(cfg.weVideoPlay));
    if (vidBtn) vidBtn.innerHTML = cfg.weVideoPlay
        ? '<i class="fa-solid fa-film"></i><span>MP4动态: 开</span>'
        : '<i class="fa-solid fa-pause"></i><span>MP4动态: 静帧省电</span>';

    if (!weLibrary.available) {
        if (sub) sub.textContent = 'BRIDGE OFFLINE';
        grid.innerHTML = `<div class="ak-hp-empty" style="grid-column:1/-1;padding:12px;">${weLibrary.error || '未检测到本地小红车工坊目录，请重启酒馆服务端后重试。'}</div>`;
        return;
    }

    const list = cfg.weFilterArknights
        ? weLibrary.items.filter(x => x.isArknights || x.isActive)
        : weLibrary.items;

    if (sub) {
        sub.textContent = `WORKSHOP // ${list.length} / ${weLibrary.items.length} ITEMS`;
    }

    grid.innerHTML = '';
    for (const item of list) {
        const card = document.createElement('div');
        card.className = 'ak-we-card';
        if (item.id === cfg.weWallpaperId) card.classList.add('is-selected');

        const kindLabel = item.kind === 'video' ? 'MP4 动态' : '4K 场景';
        card.innerHTML = `
            <div class="ak-we-thumb-wrap">
                <img decoding="async" loading="lazy" src="${item.previewUrl || item.posterUrl}" alt="">
                <span class="ak-we-pill ${item.kind === 'video' ? 'is-video' : ''}">${kindLabel}</span>
                ${item.isActive ? '<span class="ak-we-pill-desktop">桌面正在放</span>' : ''}
            </div>
            <div class="ak-we-card-foot">
                <span class="ak-we-card-name"></span>
                <button type="button" class="ak-we-push-btn" title="同步切换桌面小红车也放这一张">
                    <i class="fa-solid fa-desktop"></i>
                </button>
            </div>
        `;
        card.querySelector('.ak-we-card-name').textContent = item.title;
        card.querySelector('.ak-we-card-name').title = item.title;

        card.addEventListener('click', (e) => {
            if (e.target instanceof Element && e.target.closest('.ak-we-push-btn')) {
                e.stopPropagation();
                pushWallpaperToDesktop(item.id);
                return;
            }
            cfg.weWallpaperId = item.id;
            applyWallpaperMedia();
            renderWePopover();
            updateWeStatusUI();
            saveSettings();
        });
        grid.appendChild(card);
    }
}

// ============================================================================
// Deep Performance Engine
// ============================================================================
let sourceSerifInjected = false;
function ensureOptionalSourceSerif(fontMode) {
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

function applyNativePerformanceTuning(cfg) {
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

    const readout = document.getElementById('ak-perf-readout');
    if (readout) {
        const fxState = window.jQuery?.fx?.off ? 'OFF' : 'ON';
        const trunc = power_user?.chat_truncation ?? '-';
        const mediaMode = document.getElementById('ak-full-bg')?.dataset.media || 'image';
        readout.textContent = `引擎已激活 · 0毛玻璃 · jQuery动画:${fxState} · 虚拟化:${cfg.virtualizeChat ? 'ON' : 'OFF'} · 背景:${mediaMode.toUpperCase()} · 上限:${trunc}楼`;
    }
}

// ============================================================================
// Tavern Helper ("助手") Sidebar Aggregator
// ============================================================================
function collectTavernHelperItems() {
    const scripts = [];
    const thScripts = extension_settings?.tavern_helper?.script?.scripts;
    if (Array.isArray(thScripts)) {
        for (const s of thScripts) {
            if (s && s.enabled) scripts.push({ id: s.id, name: s.name || '未命名脚本' });
        }
    }

    const qrActions = [];
    document.querySelectorAll('#qr--bar .qr--button, #qr--bar button').forEach((el) => {
        const label = (el.textContent || '').trim();
        if (label) qrActions.push({ label, el, title: el.getAttribute('title') || '' });
    });

    const menuActions = [];
    const seen = new Set();
    const skipIds = new Set([
        'manageAttachments', 'attachFile', 'sd_gen', 'send_picture',
        'show_gallery_wand_button', 'ttsExtensionMenuItem', 'ttsExtensionNarrateAll',
        'token_counter', 'translate_chat', 'translate_input_message',
    ]);
    document.querySelectorAll('#extensionsMenu .list-group-item').forEach((el) => {
        if (skipIds.has(el.id)) return;
        const label = (el.textContent || '').trim().replace(/\s+/g, ' ');
        if (!label || seen.has(label)) return;
        seen.add(label);
        menuActions.push({ label, el });
    });

    return { scripts, qrActions, menuActions };
}

function renderHelperPopover() {
    const pop = document.getElementById('ak-helper-popover');
    if (!pop) return;
    const { scripts, qrActions, menuActions } = collectTavernHelperItems();

    const badge = document.getElementById('ak-helper-badge');
    const totalCount = qrActions.length + menuActions.length;
    if (badge) {
        badge.textContent = String(totalCount);
        badge.classList.toggle('has-count', totalCount > 0);
    }

    const qrWrap = pop.querySelector('#ak-hp-qr-list');
    const menuWrap = pop.querySelector('#ak-hp-menu-list');
    const scriptWrap = pop.querySelector('#ak-hp-script-list');

    if (qrWrap) {
        qrWrap.innerHTML = '';
        if (qrActions.length === 0) {
            qrWrap.innerHTML = '<div class="ak-hp-empty">当前对话暂无快捷脚本按钮</div>';
        } else {
            for (const act of qrActions) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'ak-hp-btn';
                btn.title = act.title;
                btn.innerHTML = '<span></span><small>触发</small>';
                btn.querySelector('span').textContent = act.label;
                btn.addEventListener('click', () => { closePopovers(); act.el.click(); });
                qrWrap.appendChild(btn);
            }
        }
    }

    if (menuWrap) {
        menuWrap.innerHTML = '';
        if (menuActions.length === 0) {
            menuWrap.innerHTML = '<div class="ak-hp-empty">暂无扩展工具项</div>';
        } else {
            for (const act of menuActions) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'ak-hp-btn';
                btn.innerHTML = '<span></span><small>打开</small>';
                btn.querySelector('span').textContent = act.label;
                btn.addEventListener('click', () => { closePopovers(); act.el.click(); });
                menuWrap.appendChild(btn);
            }
        }
    }

    if (scriptWrap) {
        scriptWrap.innerHTML = '';
        if (scripts.length === 0) {
            scriptWrap.innerHTML = '<div class="ak-hp-empty">未检测到已启用的酒馆助手全局脚本</div>';
        } else {
            for (const s of scripts) {
                const row = document.createElement('div');
                row.className = 'ak-hp-btn';
                row.style.cursor = 'default';
                row.innerHTML = '<span></span><small>已启用</small>';
                row.querySelector('span').textContent = s.name;
                scriptWrap.appendChild(row);
            }
        }
    }
}

function openTavernHelperSettings() {
    const extBlock = document.getElementById('rm_extensions_block');
    if (extBlock && extBlock.classList.contains('closedDrawer')) {
        toggleNativeDrawer('extensions-settings-button');
    }
    setTimeout(() => {
        const th = document.getElementById('tavern_helper');
        if (!th) return;
        const content = th.querySelector('.inline-drawer-content');
        const toggle = th.querySelector('.inline-drawer-toggle');
        if (content && toggle && getComputedStyle(content).display === 'none') toggle.click();
        th.scrollIntoView({ behavior: 'auto', block: 'start' });
    }, 100);
}

// ============================================================================
// Shell Controls
// ============================================================================
function unpinDrawerIfLocked(contentEl) {
    if (!contentEl) return;
    const pinInput = contentEl.querySelector('input[type="checkbox"][id$="_panel_pin"]');
    if (pinInput && pinInput.checked) {
        // RossAscends-mods.js 监听的是 click 事件来更新 accountStorage 的 NavLockOn/WINavLockOn
        pinInput.click();
        if (pinInput.checked) {
            pinInput.checked = false;
            pinInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }
    contentEl.classList.remove('pinnedOpen');
    contentEl.closest('.drawer')?.querySelector('.drawer-icon')?.classList.remove('drawerPinnedOpen');
}

function forceCloseDrawerElement(contentEl) {
    if (!contentEl || !contentEl.classList.contains('openDrawer')) return;
    unpinDrawerIfLocked(contentEl);
    const drawerRoot = contentEl.closest('.drawer');
    const icon = drawerRoot?.querySelector(':scope > .drawer-toggle .drawer-icon');
    if (icon) {
        icon.click();
    }
    // 兜底：若原生点击因动画/锁定未能关闭，直接同步回 closedDrawer
    if (contentEl.classList.contains('openDrawer')) {
        contentEl.classList.remove('openDrawer');
        contentEl.classList.add('closedDrawer');
        icon?.classList.remove('openIcon');
        icon?.classList.add('closedIcon');
    }
}

function closeAllDrawers() {
    document.querySelectorAll('#top-settings-holder .drawer-content.openDrawer').forEach((el) => {
        forceCloseDrawerElement(el);
    });
    syncRailActiveStates();
    setTimeout(syncRailActiveStates, 160);
}

function toggleNativeDrawer(drawerId) {
    const drawerRoot = document.getElementById(drawerId);
    const contentEl = drawerRoot?.querySelector('.drawer-content');
    const icon = drawerRoot?.querySelector(':scope > .drawer-toggle .drawer-icon');
    if (!icon) return;

    if (contentEl && contentEl.classList.contains('openDrawer')) {
        forceCloseDrawerElement(contentEl);
    } else {
        // 切换抽屉时确保之前所有打开的抽屉（哪怕曾经被锁住）也能顺利收起
        document.querySelectorAll('#top-settings-holder .drawer-content.openDrawer').forEach((other) => {
            if (other !== contentEl) forceCloseDrawerElement(other);
        });
        icon.click();
    }
    syncRailActiveStates();
    setTimeout(syncRailActiveStates, 160);
}

function openExtensionPanel() {
    const extBlock = document.getElementById('rm_extensions_block');
    if (extBlock && extBlock.classList.contains('closedDrawer')) {
        toggleNativeDrawer('extensions-settings-button');
    }
    setTimeout(() => {
        const drawer = document.querySelector('#ak-ita-settings .inline-drawer');
        if (!drawer) return;
        const content = drawer.querySelector('.inline-drawer-content');
        const toggle = drawer.querySelector('.inline-drawer-toggle');
        if (content && toggle && getComputedStyle(content).display === 'none') toggle.click();
        drawer.scrollIntoView({ behavior: 'auto', block: 'start' });
        void akRefreshLogStatus();
    }, 100);
}

function syncRailActiveStates() {
    let anyOpen = false;
    document.querySelectorAll('#top-settings-holder .drawer-content.openDrawer').forEach(() => { anyOpen = true; });
    document.body.classList.toggle('ak-drawer-open', anyOpen);

    document.querySelectorAll('#ak-left-rail .ak-rail-btn[data-drawer]').forEach((btn) => {
        const content = document.getElementById(btn.dataset.drawer)?.querySelector('.drawer-content');
        btn.classList.toggle('is-active', Boolean(content && content.classList.contains('openDrawer')));
    });

    document.getElementById('ak-rail-helper')?.classList.toggle(
        'is-active',
        Boolean(document.getElementById('ak-helper-popover')?.classList.contains('is-open')),
    );
    document.getElementById('ak-rail-we')?.classList.toggle(
        'is-active',
        Boolean(document.getElementById('ak-we-popover')?.classList.contains('is-open')),
    );
    document.getElementById('ak-rail-proxy')?.classList.toggle(
        'is-active',
        Boolean(document.getElementById('ak-proxy-popover')?.classList.contains('is-open')),
    );
}

let scrollTicking = false;
function updateReaderProgress() {
    if (scrollTicking) return;
    scrollTicking = true;
    requestAnimationFrame(() => {
        scrollTicking = false;
        const chat = document.getElementById('chat');
        const bar = document.getElementById('ak-read-progress');
        if (!chat || !bar) return;
        const maxScroll = chat.scrollHeight - chat.clientHeight;
        const pct = maxScroll > 20 ? Math.min(100, Math.max(0, (chat.scrollTop / maxScroll) * 100)) : 0;
        bar.style.width = `${pct.toFixed(1)}%`;
    });
}

function updateReaderHeader() {
    const titleEl = document.getElementById('ak-bar-title');
    const metaEl = document.getElementById('ak-bar-meta');
    if (!titleEl || !metaEl) return;

    const ctx = getContext();
    const isRealChar = Boolean(ctx?.characterId !== undefined && ctx?.characterId !== null && ctx?.name2 && ctx?.name2 !== 'SillyTavern System');
    const charName = isRealChar ? ctx.name2 : (ctx?.groupId ? '群聊剧场' : 'PRTS-SillyTavern');
    const msgCount = Array.isArray(ctx?.chat) ? ctx.chat.length : 0;
    titleEl.textContent = charName;
    metaEl.textContent = isRealChar && msgCount > 0 ? `CH.${String(msgCount).padStart(2, '0')} · ${msgCount} 层` : 'STANDBY';
    document.title = isRealChar ? `${charName} - PRTS-SillyTavern` : 'PRTS-SillyTavern';
    updateReaderProgress();
}

function closePopovers() {
    document.getElementById('ak-reader-popover')?.classList.remove('is-open');
    document.getElementById('ak-more-popover')?.classList.remove('is-open');
    document.getElementById('ak-helper-popover')?.classList.remove('is-open');
    document.getElementById('ak-proxy-popover')?.classList.remove('is-open');
    const wePop = document.getElementById('ak-we-popover');
    if (wePop?.classList.contains('is-open')) {
        wePop.classList.remove('is-open');
        // Release decoded thumbnail images from DOM when picker closes to save VRAM on low-spec GPUs
        const grid = wePop.querySelector('#ak-we-grid');
        if (grid) grid.innerHTML = '';
    }
    syncRailActiveStates();
}

function openWePopover() {
    const pop = document.getElementById('ak-we-popover');
    const wasOpen = pop?.classList.contains('is-open');
    closePopovers();
    if (!wasOpen && pop) {
        pop.classList.add('is-open');
        renderWePopover();
        syncRailActiveStates();
    }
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
                    <i class="fa-solid fa-address-card"></i>
                    <span>角色</span>
                </button>
                <button type="button" class="ak-rail-btn" data-drawer="WI-SP-button" title="世界书">
                    <i class="fa-solid fa-book-atlas"></i>
                    <span>世界书</span>
                </button>
                <button type="button" class="ak-rail-btn" data-drawer="ai-config-button" title="预设与采样参数">
                    <i class="fa-solid fa-sliders"></i>
                    <span>预设</span>
                </button>
                <button type="button" class="ak-rail-btn" data-drawer="sys-settings-button" title="API 连接">
                    <i class="fa-solid fa-plug"></i>
                    <span>连接</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-proxy" title="内置反代中枢（Robin2API / AutoClaw2API 按需启停）">
                    <span class="ak-rail-badge" id="ak-proxy-badge"></span>
                    <i class="fa-solid fa-server"></i>
                    <span>反代</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-helper" title="酒馆助手拓展统一收纳台">
                    <span class="ak-rail-badge" id="ak-helper-badge">0</span>
                    <i class="fa-solid fa-wand-magic-sparkles"></i>
                    <span>助手</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-we" title="小红车（Wallpaper Engine）本地 4K / MP4 壁纸库">
                    <span class="ak-rail-badge" id="ak-we-badge"></span>
                    <i class="fa-solid fa-car-side"></i>
                    <span>小红车</span>
                </button>
            </div>
            <div class="ak-rail-divider"></div>
            <div class="ak-rail-group">
                <button type="button" class="ak-rail-btn" id="ak-rail-admire" title="一键赏壁纸：淡出面板看完整小红车画面 (Alt+G)">
                    <i class="fa-solid fa-image"></i>
                    <span>赏图</span>
                </button>
                <button type="button" class="ak-rail-btn" id="ak-rail-theme-cycle" title="一键切换护眼阅读底色（炭墨 / 青灰 / 宣纸）">
                    <i class="fa-solid fa-circle-half-stroke"></i>
                    <span>护眼</span>
                </button>
            </div>
            <div class="ak-rail-spacer"></div>
            <div class="ak-rail-group">
                <button type="button" class="ak-rail-btn" id="ak-rail-more" title="扩展程序与系统设置">
                    <i class="fa-solid fa-ellipsis"></i>
                    <span>更多</span>
                </button>
            </div>
        `;
        document.body.appendChild(rail);

        // 阻止 touchstart/mousedown 冒泡到 SillyTavern 的 $('html').on('touchstart mousedown') 自动关抽屉逻辑，
        // 彻底修复手机端点「世界书 / 角色」关抽屉时先在 touchstart 关闭又在 click 重新打开导致关不上的 Bug
        const stopNativeAutoClose = (e) => { e.stopPropagation(); };
        rail.addEventListener('touchstart', stopNativeAutoClose, { passive: true });
        rail.addEventListener('mousedown', stopNativeAutoClose);

        rail.addEventListener('click', (e) => {
            const btn = e.target instanceof Element ? e.target.closest('button, #ak-rail-home') : null;
            if (!btn) return;
            if (btn.id === 'ak-rail-home') {
                document.body.classList.remove('ak-admire-mode');
                closeAllDrawers();
                closePopovers();
                return;
            }
            if (btn.dataset.drawer) {
                document.body.classList.remove('ak-admire-mode');
                closePopovers();
                toggleNativeDrawer(btn.dataset.drawer);
                return;
            }
            if (btn.id === 'ak-rail-proxy') {
                openProxyPopover();
                return;
            }
            if (btn.id === 'ak-rail-helper') {
                const pop = document.getElementById('ak-helper-popover');
                const wasOpen = pop?.classList.contains('is-open');
                closePopovers();
                if (!wasOpen) {
                    renderHelperPopover();
                    pop?.classList.add('is-open');
                    syncRailActiveStates();
                }
                return;
            }
            if (btn.id === 'ak-rail-we') {
                openWePopover();
                return;
            }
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
                const pop = document.getElementById('ak-more-popover');
                const wasOpen = pop?.classList.contains('is-open');
                closePopovers();
                if (!wasOpen) pop?.classList.add('is-open');
            }
        });
    }

    // 3. Dedicated Wallpaper Engine Picker Popover
    if (!document.getElementById('ak-we-popover')) {
        const wePop = document.createElement('div');
        wePop.id = 'ak-we-popover';
        wePop.innerHTML = `
            <div class="ak-we-head">
                <div class="ak-we-head-row">
                    <div>
                        <div class="ak-we-title">小红车直连 · 本地 4K / MP4 壁纸库</div>
                        <div class="ak-we-sub" id="ak-we-sub">WALLPAPER ENGINE BRIDGE</div>
                    </div>
                </div>
                <div class="ak-we-toolbar">
                    <button type="button" class="ak-we-tool-btn" id="ak-we-sync-btn" title="读取桌面小红车当前正在播放的壁纸">
                        <i class="fa-solid fa-rotate"></i><span>同步桌面壁纸</span>
                    </button>
                    <button type="button" class="ak-we-tool-btn" id="ak-we-filter-ak" title="只看明日方舟壁纸 / 显示全部壁纸">
                        <i class="fa-solid fa-filter"></i><span>只看明日方舟</span>
                    </button>
                    <button type="button" class="ak-we-tool-btn" id="ak-we-toggle-vid" title="切换 MP4 动态播放或低配静帧模式">
                        <i class="fa-solid fa-film"></i><span>MP4动态: 开</span>
                    </button>
                </div>
            </div>
            <div class="ak-we-grid" id="ak-we-grid"></div>
        `;
        document.body.appendChild(wePop);

        wePop.querySelector('#ak-we-sync-btn')?.addEventListener('click', () => fetchWallpaperLibrary(true));
        wePop.querySelector('#ak-we-filter-ak')?.addEventListener('click', () => {
            const cfg = getSettings();
            cfg.weFilterArknights = !cfg.weFilterArknights;
            renderWePopover();
            saveSettings();
        });
        wePop.querySelector('#ak-we-toggle-vid')?.addEventListener('click', () => {
            const cfg = getSettings();
            cfg.weVideoPlay = !cfg.weVideoPlay;
            applyWallpaperMedia();
            renderWePopover();
            syncControls();
            applyNativePerformanceTuning(cfg);
            saveSettings();
        });
    }

    // 3b. Built-in Reverse Proxy Hub Popover (Robin2API + AutoClaw2API)
    if (!document.getElementById('ak-proxy-popover')) {
        const pPop = document.createElement('div');
        pPop.id = 'ak-proxy-popover';
        pPop.innerHTML = `
            <div class="ak-we-head">
                <div class="ak-we-head-row">
                    <div>
                        <div class="ak-we-title">内置反代中枢 · Robin / AutoClaw</div>
                        <div class="ak-we-sub" id="ak-proxy-sub">BUILT-IN GATEWAYS</div>
                    </div>
                    <button type="button" class="ak-we-push-btn" id="ak-proxy-refresh" title="刷新运行状态">
                        <i class="fa-solid fa-rotate"></i>
                    </button>
                </div>
            </div>
            <div class="ak-proxy-body" id="ak-proxy-list"></div>
            <div class="ak-proxy-foot">按需启动，平时 0 内存占用；关闭 PRTS-SillyTavern 时自动停止由本软件拉起的反代。个人数据隔离存在 data/prts-proxies/ 中。</div>
        `;
        document.body.appendChild(pPop);
        pPop.querySelector('#ak-proxy-refresh')?.addEventListener('click', () => void fetchProxyStatus());
    }

    // 4. Dedicated Tavern Helper ("助手") Popover
    if (!document.getElementById('ak-helper-popover')) {
        const hp = document.createElement('div');
        hp.id = 'ak-helper-popover';
        hp.innerHTML = `
            <div class="ak-hp-head">
                <div>
                    <div class="ak-hp-title">酒馆助手 · 拓展收纳台</div>
                    <div class="ak-hp-sub">TAVERN HELPER // UNIFIED DOCK</div>
                </div>
                <button type="button" class="ak-we-push-btn" id="ak-hp-open-main" title="打开酒馆助手主设置">
                    <i class="fa-solid fa-gear"></i>
                </button>
            </div>
            <div class="ak-hp-body">
                <div>
                    <div class="ak-hp-group-label">快捷触发栏（原底部脚本按键）</div>
                    <div class="ak-hp-list" id="ak-hp-qr-list"></div>
                </div>
                <div>
                    <div class="ak-hp-group-label">拓展工具面板（控制台 / 数据库 / 变量）</div>
                    <div class="ak-hp-list" id="ak-hp-menu-list"></div>
                </div>
                <div>
                    <div class="ak-hp-group-label">已开启全局脚本</div>
                    <div class="ak-hp-list" id="ak-hp-script-list"></div>
                </div>
            </div>
        `;
        document.body.appendChild(hp);
        hp.querySelector('#ak-hp-open-main')?.addEventListener('click', () => {
            closePopovers();
            openTavernHelperSettings();
        });
    }

    // 5. Minimal transparent top reader bar
    if (!document.getElementById('ak-reader-bar')) {
        const bar = document.createElement('header');
        bar.id = 'ak-reader-bar';
        bar.innerHTML = `
            <div class="ak-bar-left">
                <span class="ak-bar-tag">PRTS</span>
                <span class="ak-bar-title" id="ak-bar-title">PRTS-SillyTavern</span>
                <span class="ak-bar-meta" id="ak-bar-meta">STANDBY</span>
            </div>
            <div class="ak-bar-actions">
                <button type="button" class="ak-bar-pill" id="ak-btn-close-drawer" title="关闭当前页面返回聊天">
                    <i class="fa-solid fa-xmark"></i>
                    <span>返回聊天</span>
                </button>
                <span class="ak-bar-we-badge" id="ak-bar-we-badge" title="点击打开小红车壁纸库切换">小红车连接中...</span>
                <button type="button" class="ak-bar-pill" id="ak-btn-typography" title="护眼色调、字号、行距与透光度">
                    <i class="fa-solid fa-font"></i>
                    <span>阅读排版</span>
                </button>
                <button type="button" class="ak-bar-pill" id="ak-btn-open-cfg" title="小红车、性能引擎与按键精简设置">
                    <i class="fa-solid fa-gear"></i>
                    <span>定制</span>
                </button>
            </div>
            <div id="ak-read-progress"></div>
        `;
        document.body.appendChild(bar);

        const stopBarAutoClose = (e) => { e.stopPropagation(); };
        bar.addEventListener('touchstart', stopBarAutoClose, { passive: true });
        bar.addEventListener('mousedown', stopBarAutoClose);

        bar.addEventListener('click', (e) => {
            const target = e.target instanceof Element ? e.target.closest('button, #ak-bar-we-badge') : null;
            if (!target) return;
            if (target.id === 'ak-btn-close-drawer') {
                closeAllDrawers();
                closePopovers();
                return;
            }
            if (target.id === 'ak-bar-we-badge') {
                openWePopover();
                return;
            }
            if (target.id === 'ak-btn-typography') {
                const pop = document.getElementById('ak-reader-popover');
                const wasOpen = pop?.classList.contains('is-open');
                closePopovers();
                if (!wasOpen) pop?.classList.add('is-open');
                return;
            }
            if (target.id === 'ak-btn-open-cfg') {
                closePopovers();
                openExtensionPanel();
            }
        });
    }

    // 6. Quick typography popover
    if (!document.getElementById('ak-reader-popover')) {
        const pop = document.createElement('div');
        pop.id = 'ak-reader-popover';
        pop.innerHTML = `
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
            if (btn.dataset.popTheme) cfg.readingTheme = btn.dataset.popTheme;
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
    }

    // 7. "More" popover (includes quick mobile entries for API, Presets, Eye-care, Admire)
    if (!document.getElementById('ak-more-popover')) {
        const more = document.createElement('div');
        more.id = 'ak-more-popover';
        more.innerHTML = `
            <button type="button" class="ak-more-item" data-more-drawer="sys-settings-button">
                <i class="fa-solid fa-plug"></i><span>API 连接管理</span>
            </button>
            <button type="button" class="ak-more-item" data-more-drawer="ai-config-button">
                <i class="fa-solid fa-sliders"></i><span>预设与采样参数</span>
            </button>
            <button type="button" class="ak-more-item" id="ak-more-theme-cycle">
                <i class="fa-solid fa-circle-half-stroke"></i><span>切换护眼纸面（炭墨/青灰/宣纸）</span>
            </button>
            <button type="button" class="ak-more-item" id="ak-more-admire">
                <i class="fa-solid fa-image"></i><span>一键赏图（淡出阅读面板）</span>
            </button>
            <button type="button" class="ak-more-item" data-more-drawer="extensions-settings-button">
                <i class="fa-solid fa-cubes"></i><span>全部扩展程序</span>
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
                <i class="fa-solid fa-gear"></i><span>小红车与性能引擎设置</span>
            </button>
            <button type="button" class="ak-more-item" id="ak-more-export-logs">
                <i class="fa-solid fa-file-export"></i><span>导出错误日志 (.zip)</span>
            </button>
            <button type="button" class="ak-more-item" id="ak-more-toggle-orig">
                <i class="fa-solid fa-rotate-left"></i><span>临时切回原版酒馆</span>
            </button>
        `;
        document.body.appendChild(more);

        more.addEventListener('click', (e) => {
            const btn = e.target instanceof Element ? e.target.closest('button') : null;
            if (!btn) return;
            closePopovers();
            if (btn.dataset.moreDrawer) toggleNativeDrawer(btn.dataset.moreDrawer);
            else if (btn.id === 'ak-more-ext-cfg') openExtensionPanel();
            else if (btn.id === 'ak-more-export-logs') void akExportLogs();
            else if (btn.id === 'ak-more-theme-cycle') {
                const order = ['ink-dark', 'slate-soft', 'paper-warm'];
                const cfg = getSettings();
                cfg.readingTheme = order[(order.indexOf(cfg.readingTheme) + 1) % order.length];
                applyState();
                syncControls();
                saveSettings();
            } else if (btn.id === 'ak-more-admire') {
                const on = document.body.classList.toggle('ak-admire-mode');
                document.getElementById('ak-rail-admire')?.classList.toggle('is-active', on);
            } else if (btn.id === 'ak-more-toggle-orig') {
                getSettings().themeEnabled = false;
                applyState();
                syncControls();
                saveSettings();
            }
        });
    }

    if (!window.__akShellListenersV4) {
        window.__akShellListenersV4 = true;

        // 轻量级仅监听 ~10 个顶层 .drawer-content 的 class 变化（不开启 subtree，零空闲开销），
        // 无论从底栏、侧栏还是酒馆原生代码开关世界书/角色抽屉，顶部「返回聊天」与高亮状态都即时同步
        const drawerObserver = new MutationObserver(() => {
            syncRailActiveStates();
        });
        document.querySelectorAll('#top-settings-holder .drawer-content').forEach((el) => {
            drawerObserver.observe(el, { attributes: true, attributeFilter: ['class'] });
        });

        // 暴露给安卓原生返回键调用的关闭抽屉/浮窗钩子
        window.__prtsCloseOverlays = () => {
            const hadOpenPopover = Boolean(document.querySelector('#ak-we-popover.is-open, #ak-proxy-popover.is-open, #ak-helper-popover.is-open, #ak-reader-popover.is-open, #ak-more-popover.is-open'));
            const hadOpenDrawer = Boolean(document.querySelector('#top-settings-holder .drawer-content.openDrawer'));
            if (hadOpenPopover) closePopovers();
            if (hadOpenDrawer) closeAllDrawers();
            return hadOpenPopover || hadOpenDrawer;
        };

        document.addEventListener('click', (e) => {
            const el = e.target instanceof Element ? e.target : null;
            if (!el || !el.isConnected) return;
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
            closeIfOutside('ak-helper-popover', '#ak-helper-popover, #ak-rail-helper');
            closeIfOutside('ak-proxy-popover', '#ak-proxy-popover, #ak-rail-proxy');
            closeIfOutside('ak-we-popover', '#ak-we-popover, #ak-rail-we, #ak-bar-we-badge', (pop) => {
                const grid = pop.querySelector('#ak-we-grid');
                if (grid) grid.innerHTML = '';
            });
            if (stateChanged || el.closest('#ak-left-rail, .drawer-toggle, .custom-drawer-opener, #ak-drawer-scrim')) {
                setTimeout(syncRailActiveStates, 80);
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (document.body.classList.contains('ak-admire-mode')) {
                    document.body.classList.remove('ak-admire-mode');
                    document.getElementById('ak-rail-admire')?.classList.remove('is-active');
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

        // Auto-pause MP4 wallpaper whenever tab/window is minimized or hidden (zero idle GPU/CPU!)
        document.addEventListener('visibilitychange', () => {
            const vid = document.getElementById('ak-full-bg-video');
            if (!vid || !vid.getAttribute('src')) return;
            if (document.hidden) vid.pause();
            else if (getSettings().weVideoPlay && !(isMobileViewport() && getSettings().lowSpec)) {
                vid.play().catch(() => {});
            }
        });

        // Android / mobile soft-keyboard adaptation: only hide bottom nav when visualViewport actually shrinks (real soft keyboard)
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
            const shrunk = (baselineViewportH - vv.height) > 150;
            document.body.classList.toggle('ak-keyboard-open', shrunk);
        };
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', syncMobileKeyboard, { passive: true });
        }
        window.addEventListener('orientationchange', () => {
            setTimeout(() => {
                baselineViewportH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
                syncMobileKeyboard();
            }, 300);
        });
        let resizeTimer = null;
        window.addEventListener('resize', () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (!isMobileViewport()) baselineViewportH = window.innerHeight;
                syncMobileKeyboard();
                document.body.classList.toggle('ak-mobile-mode', isMobileViewport());
            }, 100);
        }, { passive: true });
        document.body.classList.toggle('ak-mobile-mode', isMobileViewport());
        document.body.classList.toggle('ak-touch-device', isAndroidOrTouchDevice());

        const chat = document.getElementById('chat');
        if (chat) {
            chat.addEventListener('scroll', () => {
                updateReaderProgress();
                trackChatBottomIntent();
            }, { passive: true });
        }
    }
}

// ============================================================================
// 阶段 3 + Bug 2 修复：新消息生成防上滚保护 & 阶段 4：隐藏模板/历史头像懒解码
// ============================================================================
let akUserNearBottom = true;
let akBottomStickTimer = null;

function trackChatBottomIntent() {
    const chat = document.getElementById('chat');
    if (!chat) return;
    const distFromBottom = chat.scrollHeight - (chat.scrollTop + chat.clientHeight);
    akUserNearBottom = distFromBottom <= 260;
}

function stabilizeChatBottomAfterRender() {
    if (!power_user?.auto_scroll_chat_to_bottom) return;
    if (!akUserNearBottom) return;
    const chat = document.getElementById('chat');
    if (!chat) return;
    const pinNow = () => {
        if (!akUserNearBottom) return;
        chat.scrollTop = chat.scrollHeight;
    };
    requestAnimationFrame(() => {
        pinNow();
        requestAnimationFrame(pinNow);
    });
    if (akBottomStickTimer) clearTimeout(akBottomStickTimer);
    akBottomStickTimer = setTimeout(pinNow, 180);
}

function optimizeImageDecoding(root = document) {
    try {
        root.querySelectorAll('#chat img, #rm_print_characters_block img, #avatar_templates img, .template_element img, #character_select_template img, .drawer-content img').forEach((img) => {
            if (!img.getAttribute('decoding')) img.decoding = 'async';
            if (!img.getAttribute('loading')) img.loading = 'lazy';
        });
    } catch {
        // ignore
    }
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

    const setText = (id, text) => {
        const node = document.getElementById(id);
        if (node) node.textContent = text;
    };
    document.querySelectorAll('#ak-reader-popover [data-pop-theme]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.popTheme === cfg.readingTheme);
    });
    document.querySelectorAll('#ak-reader-popover [data-pop-font]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.popFont === cfg.readingFont);
    });
    setText('ak-pop-fs-val', `${fs}px`);
    setText('ak-pop-lh-val', lh.toFixed(2));
    setText('ak-pop-op-val', `${ca}%`);
    setText('ak-pop-dim-val', `${bd}%`);
    setText('ak-pop-rw-val', `${rw}px`);
    document.getElementById('ak-pop-toggle-avatars')?.classList.toggle('is-active', !cfg.showAvatars);
    document.getElementById('ak-pop-toggle-floaters')?.classList.toggle('is-active', Boolean(cfg.hideFloaters));

    applyWallpaperMedia();
    applyNativePerformanceTuning(cfg);
    updateReaderHeader();
    syncRailActiveStates();
}

function syncControls() {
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

function bindSettingsEvents(root) {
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

    bindSelect('ak-reading-theme', 'readingTheme');
    bindSelect('ak-reading-font', 'readingFont');

    bindRange('ak-font-size', 'ak-font-size-val', 'fontSize', (v) => `${v}px`);
    bindRange('ak-line-height', 'ak-line-height-val', 'lineHeight', (v) => v.toFixed(2));
    bindRange('ak-reader-width', 'ak-reader-width-val', 'readerWidth', (v) => `${v}px`);
    bindRange('ak-card-opacity', 'ak-card-opacity-val', 'cardOpacity', (v) => `${v}%`);
    bindRange('ak-bg-dim', 'ak-bg-dim-val', 'bgDim', (v) => `${v}%`);

    root.querySelector('#ak-we-sync-now')?.addEventListener('click', () => fetchWallpaperLibrary(true));
    root.querySelector('#ak-we-open-picker')?.addEventListener('click', () => {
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
    root.querySelector('#ak-open-proxy-hub')?.addEventListener('click', () => {
        closeAllDrawers();
        openProxyPopover();
    });
}

jQuery(async () => {
    try {
        // Clean up any legacy sidebars from v1-v3
        document.getElementById('ak-ita-stage')?.remove();
        document.getElementById('ak-quick-dock')?.remove();
        document.getElementById('ak-right-showcase')?.remove();
        document.getElementById('ak-right-gallery')?.remove();

        ensureDesktopShell();
        applyState();
        optimizeImageDecoding(document);

        // Connect to local Wallpaper Engine bridge & Built-in Proxy Hub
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
                    optimizeImageDecoding(document.getElementById('chat') || document);
                }, 160);
            };
            const onMessageRenderStabilize = () => {
                onChatUpdate();
                stabilizeChatBottomAfterRender();
            };
            const onGenerationStart = () => {
                trackChatBottomIntent();
            };
            if (types.GENERATION_STARTED) ev.on(types.GENERATION_STARTED, onGenerationStart);
            if (types.CHAT_CHANGED) ev.on(types.CHAT_CHANGED, () => {
                akUserNearBottom = true;
                onChatUpdate();
            });
            if (types.MESSAGE_SENT) ev.on(types.MESSAGE_SENT, () => {
                akUserNearBottom = true;
                onMessageRenderStabilize();
            });
            if (types.MESSAGE_RECEIVED) ev.on(types.MESSAGE_RECEIVED, onMessageRenderStabilize);
            if (types.CHARACTER_MESSAGE_RENDERED) ev.on(types.CHARACTER_MESSAGE_RENDERED, onMessageRenderStabilize);
            if (types.GENERATION_ENDED) ev.on(types.GENERATION_ENDED, stabilizeChatBottomAfterRender);
        }

        const html = await renderExtensionTemplateAsync(TEMPLATE_PATH, 'settings');
        const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (container) {
            container.insertAdjacentHTML('beforeend', html);
            const root = document.getElementById('ak-ita-settings');
            if (root) {
                syncControls();
                bindSettingsEvents(root);
                updateWeStatusUI();
                applyNativePerformanceTuning(getSettings());
                void akRefreshLogStatus();
            }
        }
    } catch (err) {
        console.error('[PRTS-SillyTavern] Failed to initialize v4 Wallpaper Engine shell:', err);
    }
});
