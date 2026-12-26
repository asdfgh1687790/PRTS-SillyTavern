import { PROXY_API, getAuthHeadersJson } from './constants.js';
import {
    closeAllDrawers,
    closePopovers,
    scheduleSyncRailActiveStates,
    toggleNativeDrawer,
} from './shell-controls.js';

let proxyHubState = { ok: false, proxies: [], lanAddresses: [], error: '' };
const proxyBusy = new Set();

export function getProxyHubState() {
    return proxyHubState;
}

export function updateProxyBadge() {
    const badge = document.getElementById('ak-proxy-badge');
    if (!badge) return;
    const runningCount = proxyHubState.proxies.filter((p) => p.running).length;
    badge.textContent = runningCount > 0 ? String(runningCount) : '';
    badge.classList.toggle('has-count', runningCount > 0);
}

export async function fetchProxyStatus() {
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
            lanAddresses: [],
            error: '内置反代插件未加载（请确认 config.yaml 已开启 enableServerPlugins 并重启服务端）',
        };
    }
    updateProxyBadge();
    if (document.getElementById('ak-proxy-popover')?.classList.contains('is-open')) {
        renderProxyPopover();
    }
}

export async function controlProxy(id, action) {
    if (proxyBusy.has(id)) return;
    proxyBusy.add(id);
    renderProxyPopover();
    try {
        const res = await fetch(`${PROXY_API}/${action}/${encodeURIComponent(id)}`, {
            method: 'POST',
            headers: getAuthHeadersJson(),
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

export function bindProxyToSillyTavern(proxy, { autoConnectIfKeySet = false } = {}) {
    try {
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
        const keyInput = document.getElementById('api_key_custom');
        const hasKey = Boolean(keyInput && String(keyInput.value || '').trim().length > 0);
        if (autoConnectIfKeySet && hasKey) {
            setTimeout(() => document.getElementById('api_button_openai')?.click(), 80);
            window.toastr?.success?.(`${proxy.name} 已就绪并填入 ${proxy.apiBaseUrl}，正在自动连接…`);
        } else {
            setTimeout(() => keyInput?.focus?.(), 60);
            window.toastr?.success?.(`已填入 ${proxy.apiBaseUrl}，粘贴 API Key 后点击连接即可！`);
        }
    } catch (err) {
        window.toastr?.error?.(`自动填入端点失败：${err?.message || err}`);
    }
}

export async function startAndBindProxy(proxy) {
    if (!proxy.running) {
        if (!proxy.installed) {
            window.toastr?.error?.(`${proxy.name} 程序未安装，无法自动启动`);
            return;
        }
        await controlProxy(proxy.id, 'start');
        const refreshed = proxyHubState.proxies.find((x) => x.id === proxy.id);
        if (!refreshed?.running) return;
        bindProxyToSillyTavern(refreshed, { autoConnectIfKeySet: true });
        return;
    }
    bindProxyToSillyTavern(proxy, { autoConnectIfKeySet: true });
}

/** Lazily mounts the Proxy Hub popover only on first open to keep initial DOM minimal. */
export function ensureProxyPopover() {
    let pPop = document.getElementById('ak-proxy-popover');
    if (pPop) return pPop;
    pPop = document.createElement('div');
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
    return pPop;
}

export function renderProxyPopover() {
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
                <button type="button" class="ak-we-tool-btn ak-proxy-act-copy" style="padding:1px 6px;font-size:10px;" title="复制反代接口地址">复制</button>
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
                <button type="button" class="ak-we-tool-btn ak-proxy-act-bind" ${busy ? 'disabled' : ''}>
                    <i class="fa-solid fa-bolt"></i>
                    <span>${p.running ? '填入并连接' : '一键启填'}</span>
                </button>
            </div>
        `;
        card.querySelector('.ak-proxy-name').textContent = p.name;
        card.querySelector('.ak-proxy-sub').textContent = p.subtitle;
        card.querySelector('.ak-proxy-hint').textContent = p.defaultApiKeyHint;

        card.querySelector('.ak-proxy-act-copy')?.addEventListener('click', () => {
            navigator.clipboard?.writeText(p.apiBaseUrl).then(() => {
                window.toastr?.success?.(`已复制接口地址：${p.apiBaseUrl}`);
            }).catch(() => {
                window.toastr?.info?.(`请手动复制：${p.apiBaseUrl}`);
            });
        });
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
            void startAndBindProxy(p);
        });
        body.appendChild(card);
    }
}

export function openProxyPopover() {
    const pop = ensureProxyPopover();
    const wasOpen = pop.classList.contains('is-open');
    closePopovers();
    if (!wasOpen) {
        closeAllDrawers();
        pop.classList.add('is-open');
        renderProxyPopover();
        void fetchProxyStatus();
        scheduleSyncRailActiveStates();
    }
}
