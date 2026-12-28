import { extension_settings } from '../../../../extensions.js';
import { LOGGER_API, LOW_FREQ_NATIVE_EXTS, UPDATER_API, copyTextWithFallback, getAuthHeadersJson } from './constants.js';
import { akExportLogs } from './error-logger.js';
import { getProxyHubState } from './proxy-hub.js';
import { getSettings, saveSettings, syncControls, toggleLowFreqNativeExts } from './settings.js';
import { closeAllDrawers, closePopovers, openExtensionPanel, toggleNativeDrawer } from './shell-controls.js';
import { launchChatManagerStudio, launchDataSyncStudio, launchWorldbookStudio } from './page-simplifier.js';

const updaterState = {
    status: null,
    check: null,
    busy: false,
};

async function pollServerAndReload() {
    window.toastr?.info?.('正在平滑重启本地引擎，就绪后自动刷新页面…', '', { timeOut: 12000 });
    const deadline = Date.now() + 25000;
    await new Promise((r) => setTimeout(r, 1200));
    while (Date.now() < deadline) {
        try {
            const res = await fetch('/csrf-token', { cache: 'no-store' });
            if (res.ok) {
                location.reload();
                return;
            }
        } catch { /* wait */ }
        await new Promise((r) => setTimeout(r, 400));
    }
    window.toastr?.warning?.('等待引擎重启超时，请手动刷新或重新打开 PRTS-SillyTavern');
}

function renderUpdaterCard() {
    const statusEl = document.getElementById('ak-qc-upd-status');
    const applyBtn = document.getElementById('ak-qc-upd-apply');
    const rollbackBtn = document.getElementById('ak-qc-upd-rollback');
    const chanSel = document.getElementById('ak-qc-upd-channel');
    const mirrorInp = document.getElementById('ak-qc-upd-mirror');
    if (!statusEl) return;

    const st = updaterState.status;
    const ck = updaterState.check;
    if (!st || !st.ok) {
        statusEl.textContent = '热更新插件未加载（重启服务端后可用）';
        if (applyBtn) applyBtn.disabled = true;
        if (rollbackBtn) rollbackBtn.style.display = 'none';
        return;
    }

    if (chanSel && st.config?.channel) chanSel.value = st.config.channel;
    if (mirrorInp && document.activeElement !== mirrorInp && typeof st.config?.mirror === 'string') {
        mirrorInp.value = st.config.mirror;
    }

    const modeLabel = st.mode === 'git' ? 'Git 快进引擎' : '便携包白名单热更';
    const verLabel = st.currentCommit ? `${st.currentVersion} (${st.currentCommit})` : st.currentVersion;
    if (ck && ck.ok) {
        const srcTag = ck.sourceLabel ? ` · ${ck.sourceLabel}` : '';
        if (ck.hasUpdate) {
            const kindHint = ck.changeKind === 'frontend-only'
                ? '仅前端改动，更新后刷新秒生效'
                : '含后端改动，更新后需一键重启';
            statusEl.textContent = `发现新版 ${ck.latestVersion}（当前 ${verLabel}）· ${kindHint}${srcTag}`;
            if (applyBtn) {
                applyBtn.disabled = updaterState.busy;
                applyBtn.textContent = updaterState.busy ? '更新中…' : `立即热更 ${ck.latestVersion}`;
            }
        } else {
            statusEl.textContent = `已是最新 ${verLabel} · ${modeLabel}${srcTag}`;
            if (applyBtn) {
                applyBtn.disabled = true;
                applyBtn.textContent = '已是最新';
            }
        }
    } else {
        statusEl.textContent = `当前 ${verLabel} · ${modeLabel}${st.gitDirty ? '（本地有未提交改动）' : ''}`;
        if (applyBtn) {
            applyBtn.disabled = updaterState.busy;
            applyBtn.textContent = updaterState.busy ? '处理中…' : '立即热更';
        }
    }

    if (rollbackBtn) {
        const hasBk = Array.isArray(st.backups) && st.backups.length > 0;
        rollbackBtn.style.display = hasBk ? 'inline-flex' : 'none';
        rollbackBtn.disabled = updaterState.busy;
        if (hasBk) {
            rollbackBtn.title = `回滚至 ${st.backups[0].previousVersion}（${st.backups[0].fileCount} 个文件快照）`;
        }
    }
}

export async function refreshUpdaterStatus(doCheck = false) {
    try {
        const res = await fetch(`${UPDATER_API}/status`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        updaterState.status = await res.json();
        if (updaterState.status?.lastCheck) {
            updaterState.check = updaterState.status.lastCheck;
        }
    } catch {
        updaterState.status = { ok: false };
    }
    renderUpdaterCard();
    if (doCheck && updaterState.status?.ok) {
        await checkHotUpdateNow();
    }
}

async function checkHotUpdateNow() {
    const statusEl = document.getElementById('ak-qc-upd-status');
    if (statusEl) statusEl.textContent = '正在连接 GitHub 检查最新版本…';
    try {
        const channel = document.getElementById('ak-qc-upd-channel')?.value || updaterState.status?.config?.channel || 'stable';
        const mirror = document.getElementById('ak-qc-upd-mirror')?.value ?? updaterState.status?.config?.mirror ?? '';
        const q = new URLSearchParams({ channel, mirror });
        const res = await fetch(`${UPDATER_API}/check?${q.toString()}`, { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        updaterState.check = data;
        renderUpdaterCard();
        if (data.hasUpdate) {
            window.toastr?.info?.(`检测到新版本 ${data.latestVersion}，可在控制台一键热更新`);
        } else {
            window.toastr?.success?.(`当前已是最新版本 (${data.currentVersion})`);
        }
    } catch (err) {
        if (statusEl) statusEl.textContent = `检查失败：${err?.message || err}`;
        window.toastr?.error?.(`检查更新失败：${err?.message || err}`);
    }
}

async function applyHotUpdateNow() {
    if (updaterState.busy) return;
    updaterState.busy = true;
    renderUpdaterCard();
    const statusEl = document.getElementById('ak-qc-upd-status');
    if (statusEl) statusEl.textContent = '正在下载并备份快照，请勿关闭窗口…';
    try {
        const channel = document.getElementById('ak-qc-upd-channel')?.value || 'stable';
        const mirror = document.getElementById('ak-qc-upd-mirror')?.value || '';
        const res = await fetch(`${UPDATER_API}/apply`, {
            method: 'POST',
            headers: getAuthHeadersJson(),
            body: JSON.stringify({ channel, mirror }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        if (data.upToDate) {
            window.toastr?.success?.('当前已是最新版本，无需更新');
            return;
        }
        if (!data.needsRestart) {
            window.toastr?.success?.(`热更新成功 (${data.appliedVersion}，变更 ${data.changedCount} 个前端文件)，即将自动刷新！`);
            setTimeout(() => location.reload(), 900);
            return;
        }
        const restartRes = await fetch(`${UPDATER_API}/restart`, {
            method: 'POST',
            headers: getAuthHeadersJson(),
            body: '{}',
        });
        const restartData = await restartRes.json().catch(() => ({}));
        if (restartData?.restartSupported) {
            await pollServerAndReload();
        } else {
            window.toastr?.success?.(`热更新完成 (${data.appliedVersion})！请重启酒馆服务端并刷新页面生效。`, '', { timeOut: 12000 });
        }
    } catch (err) {
        window.toastr?.error?.(`热更新失败：${err?.message || err}`, '', { timeOut: 10000 });
    } finally {
        updaterState.busy = false;
        await refreshUpdaterStatus(false);
    }
}

async function rollbackHotUpdateNow() {
    if (updaterState.busy) return;
    updaterState.busy = true;
    renderUpdaterCard();
    try {
        const res = await fetch(`${UPDATER_API}/rollback`, {
            method: 'POST',
            headers: getAuthHeadersJson(),
            body: '{}',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        if (!data.needsRestart) {
            window.toastr?.success?.(`已回滚至 ${data.restoredVersion}，即将刷新页面`);
            setTimeout(() => location.reload(), 800);
            return;
        }
        const restartRes = await fetch(`${UPDATER_API}/restart`, {
            method: 'POST',
            headers: getAuthHeadersJson(),
            body: '{}',
        });
        const restartData = await restartRes.json().catch(() => ({}));
        if (restartData?.restartSupported) {
            await pollServerAndReload();
        } else {
            window.toastr?.success?.(`已回滚至 ${data.restoredVersion}，请手动重启服务端后刷新`);
        }
    } catch (err) {
        window.toastr?.error?.(`回滚失败：${err?.message || err}`);
    } finally {
        updaterState.busy = false;
        await refreshUpdaterStatus(false);
    }
}

export async function refreshTelemetryConfigUI() {
    const chk = document.getElementById('ak-qc-auto-submit');
    const urlInp = document.getElementById('ak-qc-webhook-url');
    const hintEl = document.getElementById('ak-qc-telemetry-hint');
    if (!chk && !hintEl) return;
    try {
        const res = await fetch(`${LOGGER_API}/telemetry/config`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (chk) chk.checked = Boolean(data.autoSubmitEnabled);
        if (urlInp && document.activeElement !== urlInp) urlInp.value = data.webhookUrl || '';
        if (hintEl) {
            const modeText = data.mode === 'webhook'
                ? '全自动静默中转通道已就绪（24h 指纹去重 + 强制脱敏）'
                : data.mode === 'github-env-token'
                    ? '本机开发者直连通道已就绪（PRTS_GITHUB_ISSUE_TOKEN）'
                    : '未配置中转地址：可点下方「一键提 Issue」预填脱敏报告';
            const submittedCount = Array.isArray(data.history) ? data.history.filter(h => h.status === 'submitted').length : 0;
            hintEl.textContent = `${modeText} · 已提交 ${submittedCount} 条`;
        }
    } catch {
        if (hintEl) hintEl.textContent = '自动上报配置未就绪';
    }
}

async function saveTelemetryConfigUI() {
    const chk = document.getElementById('ak-qc-auto-submit');
    const urlInp = document.getElementById('ak-qc-webhook-url');
    try {
        const res = await fetch(`${LOGGER_API}/telemetry/config`, {
            method: 'POST',
            headers: getAuthHeadersJson(),
            body: JSON.stringify({
                autoSubmitEnabled: Boolean(chk?.checked),
                webhookUrl: String(urlInp?.value || '').trim(),
            }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        await refreshTelemetryConfigUI();
        window.toastr?.success?.(data.autoSubmitEnabled ? '已开启本地真 Bug 自动脱敏上报' : '已关闭自动报错上报');
    } catch (err) {
        window.toastr?.error?.(`保存上报设置失败：${err?.message || err}`);
    }
}

export async function refreshQuickDiagnostics() {
    const listEl = document.getElementById('ak-qc-diag-list');
    if (!listEl) return;
    listEl.innerHTML = '<div class="ak-hp-empty">正在检查最近日志…</div>';
    try {
        const res = await fetch(`${LOGGER_API}/recent?limit=4`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const items = Array.isArray(data?.items) ? data.items : [];
        if (items.length === 0) {
            listEl.innerHTML = '<div class="ak-hp-empty ak-diag-ok">当前无异常报错记录，运行健康</div>';
            return;
        }
        listEl.innerHTML = '';
        for (const it of items) {
            const row = document.createElement('div');
            row.className = 'ak-qc-diag-item';
            row.innerHTML = `
                <div class="ak-qc-diag-top">
                    <div class="ak-qc-diag-hint"></div>
                    <div style="display:flex;gap:4px;flex-shrink:0;">
                        <button type="button" class="ak-qc-issue-btn ak-qc-copy-btn" title="复制脱敏报错文本（无 GitHub 账号可直接发到群里反馈）">复制</button>
                        <button type="button" class="ak-qc-issue-btn ak-qc-submit-btn">一键上报</button>
                    </div>
                </div>
                <div class="ak-qc-diag-raw"></div>
            `;
            row.querySelector('.ak-qc-diag-hint').textContent = it.hint || '运行异常';
            row.querySelector('.ak-qc-diag-raw').textContent = `[${it.time}] ${it.message}`;
            row.querySelector('.ak-qc-copy-btn')?.addEventListener('click', async () => {
                const txt = it.draft?.body || `[${it.time}] ${it.message}`;
                const ok = await copyTextWithFallback(txt);
                if (ok) {
                    window.toastr?.success?.('已复制脱敏报错文本，可直接粘贴发给开发者（无需 GitHub 账号）');
                } else {
                    window.toastr?.info?.('复制失败，请点下方「导出脱敏日志包」');
                }
            });
            row.querySelector('.ak-qc-submit-btn')?.addEventListener('click', async () => {
                try {
                    const submitRes = await fetch(`${LOGGER_API}/telemetry/submit`, {
                        method: 'POST',
                        headers: getAuthHeadersJson(),
                        body: JSON.stringify({
                            kind: it.kind,
                            message: it.message,
                            stack: it.draft?.stack || '',
                        }),
                    });
                    const submitData = await submitRes.json().catch(() => ({}));
                    if (submitData?.submitted && submitData.issueUrl) {
                        window.toastr?.success?.(`已自动提交至 GitHub Issue #${submitData.issueNumber || ''}`);
                        window.open(submitData.issueUrl, '_blank', 'noopener');
                        void refreshTelemetryConfigUI();
                        return;
                    }
                    const targetUrl = submitData?.manualIssueUrl || it.draft?.manualIssueUrl;
                    if (targetUrl) {
                        window.open(targetUrl, '_blank', 'noopener');
                        window.toastr?.info?.('已打开预填脱敏报告的 GitHub Issue 页面，确认后点击提交即可');
                    }
                } catch (err) {
                    window.toastr?.error?.(`提交报错失败：${err?.message || err}`);
                }
            });
            listEl.appendChild(row);
        }
    } catch {
        listEl.innerHTML = '<div class="ak-hp-empty">日志服务未就绪</div>';
    }
}

export function renderQuickConsoleState() {
    const pop = document.getElementById('ak-quick-console-popover');
    if (!pop) return;
    const cfg = getSettings();
    const disabled = new Set(extension_settings?.disabledExtensions || []);
    const allLowFreqSlept = LOW_FREQ_NATIVE_EXTS.every((x) => disabled.has(x));
    const mode = (cfg.lowSpec && !cfg.weVideoPlay && allLowFreqSlept)
        ? 'eco'
        : (!cfg.lowSpec ? 'full' : 'balanced');
    pop.querySelectorAll('[data-qc-profile]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.qcProfile === mode);
    });

    const lanEl = pop.querySelector('#ak-qc-lan-url');
    if (lanEl) {
        const proxyState = getProxyHubState();
        const ip = Array.isArray(proxyState.lanAddresses) && proxyState.lanAddresses[0]?.address;
        const port = location.port || '8000';
        const lanUrl = ip ? `http://${ip}:${port}` : '';
        lanEl.textContent = lanUrl || '未检测到局域网 IP（或仅本机模式）';
        lanEl.dataset.url = lanUrl;
    }
}

function applyPerformanceProfile(profile, applyState) {
    const cfg = getSettings();
    let needReload = false;
    if (profile === 'eco') {
        cfg.lowSpec = true;
        cfg.virtualizeChat = true;
        cfg.syncStPerf = true;
        cfg.weVideoPlay = false;
        toggleLowFreqNativeExts(true);
        needReload = true;
    } else if (profile === 'balanced') {
        cfg.lowSpec = true;
        cfg.virtualizeChat = true;
        cfg.syncStPerf = true;
        cfg.weVideoPlay = true;
    } else if (profile === 'full') {
        cfg.lowSpec = false;
        cfg.virtualizeChat = true;
        cfg.syncStPerf = false;
        cfg.weVideoPlay = true;
        toggleLowFreqNativeExts(false);
        needReload = true;
    }
    applyState();
    syncControls();
    saveSettings();
    const reloadBtn = document.getElementById('ak-qc-reload-btn');
    if (reloadBtn) reloadBtn.style.display = needReload ? 'inline-flex' : 'none';
    renderQuickConsoleState();
    window.toastr?.success?.(
        profile === 'eco'
            ? '已切换至【极省内存】档位（已停动态视频并标记休眠低频扩展）'
            : profile === 'full'
                ? '已切换至【完整特效】档位'
                : '已切换至【日常丝滑】推荐档位',
    );
}

/** Lazily mounts the PRTS Quick Console popover on first click. */
export function ensureQuickConsolePopover(applyState) {
    let qc = document.getElementById('ak-quick-console-popover');
    if (qc) return qc;
    qc = document.createElement('div');
    qc.id = 'ak-quick-console-popover';
    qc.className = 'ak-float-popover ak-qc-popover';
    qc.innerHTML = `
        <div class="ak-hp-head">
            <div>
                <div class="ak-hp-title">PRTS 快捷控制台</div>
                <div class="ak-hp-sub">LAZY HUB // 1-CLICK PERF · STITCH · UPDATE</div>
            </div>
            <button type="button" class="ak-we-tool-btn" id="ak-qc-open-advanced">完整设置</button>
        </div>
        <div class="ak-hp-body">
            <div>
                <div class="ak-hp-group-label">懒人高频直达</div>
                <div class="ak-qc-quick-grid">
                    <button type="button" class="ak-we-tool-btn ak-qc-quick-btn" id="ak-qc-open-chat-mgr">
                        <i class="fa-solid fa-comments"></i><span>角色与对话管理</span>
                    </button>
                    <button type="button" class="ak-we-tool-btn ak-qc-quick-btn" id="ak-qc-open-wi-studio">
                        <i class="fa-solid fa-book-open"></i><span>独立世界书工坊</span>
                    </button>
                    <button type="button" class="ak-we-tool-btn ak-qc-quick-btn" id="ak-qc-open-stitcher">
                        <i class="fa-solid fa-scissors"></i><span>预设缝合工坊</span>
                    </button>
                    <button type="button" class="ak-we-tool-btn ak-qc-quick-btn" id="ak-qc-open-data-sync">
                        <i class="fa-solid fa-box-archive"></i><span>数据导入导出</span>
                    </button>
                </div>
            </div>
            <div>
                <div class="ak-hp-group-label">一键性能与省内存档位</div>
                <div class="ak-pop-seg">
                    <button type="button" data-qc-profile="eco">极省内存</button>
                    <button type="button" data-qc-profile="balanced">日常丝滑</button>
                    <button type="button" data-qc-profile="full">完整特效</button>
                </div>
                <button type="button" class="ak-we-tool-btn ak-qc-reload-btn" id="ak-qc-reload-btn" style="display:none;margin-top:6px;width:100%;">
                    <i class="fa-solid fa-rotate-right"></i><span>立即刷新让扩展休眠生效</span>
                </button>
            </div>
            <div>
                <div class="ak-hp-group-label">手机局域网直连（仅限自家可信 Wi-Fi）</div>
                <div class="ak-qc-lan-row">
                    <code id="ak-qc-lan-url">检测中…</code>
                    <button type="button" class="ak-we-tool-btn" id="ak-qc-copy-lan">复制</button>
                </div>
            </div>
            <div>
                <div class="ak-hp-group-label">一键热更新（保留全部角色/聊天/配置）</div>
                <div class="ak-qc-upd-status" id="ak-qc-upd-status">正在读取版本信息…</div>
                <div class="ak-qc-diag-actions">
                    <button type="button" class="ak-we-tool-btn" id="ak-qc-upd-check">检查更新</button>
                    <button type="button" class="ak-we-tool-btn" id="ak-qc-upd-apply">立即热更</button>
                    <button type="button" class="ak-we-tool-btn" id="ak-qc-upd-rollback" style="display:none;">回滚</button>
                </div>
                <details class="ak-qc-fold">
                    <summary>高级更新选项（切换开发版 / 国内镜像）</summary>
                    <div class="ak-qc-upd-row" style="margin-top:6px;">
                        <select id="ak-qc-upd-channel" class="text_pole ak-qc-select" title="更新频道">
                            <option value="stable">稳定版 (Release)</option>
                            <option value="main">开发版 (main)</option>
                        </select>
                        <input id="ak-qc-upd-mirror" class="text_pole ak-qc-input" type="text" placeholder="可选 GitHub 镜像前缀 https://...">
                    </div>
                </details>
            </div>
            <div>
                <div class="ak-hp-group-label">一键故障体检 &amp; 报错自动脱敏反馈</div>
                <label class="ak-qc-check">
                    <input type="checkbox" id="ak-qc-auto-submit">
                    <span>遇见本地真 Bug 自动脱敏上报（绝不传聊天/密钥）</span>
                </label>
                <div class="ak-qc-upd-status" id="ak-qc-telemetry-hint">正在检查上报通道…</div>
                <div class="ak-hp-list" id="ak-qc-diag-list"></div>
                <div class="ak-qc-diag-actions">
                    <button type="button" class="ak-we-tool-btn" id="ak-qc-refresh-diag">重新体检</button>
                    <button type="button" class="ak-we-tool-btn" id="ak-qc-export-safe">导出脱敏日志包</button>
                </div>
                <details class="ak-qc-fold">
                    <summary>高级上报通道（自定义中转 Worker）</summary>
                    <div class="ak-qc-upd-row" style="margin-top:6px;">
                        <input id="ak-qc-webhook-url" class="text_pole ak-qc-input" type="text" placeholder="可选中转 Worker 地址 https://xxx.workers.dev">
                        <button type="button" class="ak-we-tool-btn" id="ak-qc-save-telemetry">保存</button>
                    </div>
                </details>
            </div>
        </div>
    `;
    document.body.appendChild(qc);
    qc.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    qc.addEventListener('mousedown', (e) => e.stopPropagation());
    qc.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('button') : null;
        if (!btn) return;
        if (btn.id === 'ak-qc-open-chat-mgr') {
            closePopovers();
            closeAllDrawers();
            void launchChatManagerStudio();
            return;
        }
        if (btn.id === 'ak-qc-open-wi-studio') {
            closePopovers();
            closeAllDrawers();
            void launchWorldbookStudio();
            return;
        }
        if (btn.id === 'ak-qc-open-data-sync') {
            closePopovers();
            closeAllDrawers();
            void launchDataSyncStudio();
            return;
        }
        if (btn.id === 'ak-qc-open-stitcher') {
            closePopovers();
            closeAllDrawers();
            if (window.PresetStitcher?.open) void window.PresetStitcher.open('wizard');
            else toggleNativeDrawer('ai-config-button');
            return;
        }
        if (btn.id === 'ak-qc-open-api') {
            closePopovers();
            toggleNativeDrawer('sys-settings-button');
            return;
        }
        if (btn.id === 'ak-qc-open-wi') {
            closePopovers();
            toggleNativeDrawer('WI-SP-button');
            return;
        }
        if (btn.id === 'ak-qc-open-lan') {
            closePopovers();
            const extBlock = document.getElementById('rm_extensions_block');
            if (extBlock && extBlock.classList.contains('closedDrawer')) {
                toggleNativeDrawer('extensions-settings-button');
            }
            setTimeout(() => {
                const lanEl = document.getElementById('lan-rp-root') || document.querySelector('[id*="lan-rp"], [id*="lan_rp"]');
                lanEl?.scrollIntoView?.({ behavior: 'auto', block: 'start' });
            }, 120);
            return;
        }
        if (btn.dataset.qcProfile) {
            applyPerformanceProfile(btn.dataset.qcProfile, applyState);
            return;
        }
        if (btn.id === 'ak-qc-reload-btn') {
            location.reload();
            return;
        }
        if (btn.id === 'ak-qc-open-advanced') {
            closePopovers();
            openExtensionPanel();
            return;
        }
        if (btn.id === 'ak-qc-copy-lan') {
            const url = document.getElementById('ak-qc-lan-url')?.dataset?.url;
            if (!url) {
                window.toastr?.info?.('当前未检测到局域网地址（请使用局域网启动脚本或在 config.yaml 开启 listen）');
                return;
            }
            void copyTextWithFallback(url).then((ok) => {
                if (ok) {
                    window.toastr?.success?.(`已复制 ${url}（请在自家可信 Wi-Fi 下用手机浏览器打开）`);
                } else {
                    window.toastr?.info?.(`请手动复制：${url}`);
                }
            });
            return;
        }
        if (btn.id === 'ak-qc-refresh-diag') {
            void refreshQuickDiagnostics();
            return;
        }
        if (btn.id === 'ak-qc-export-safe') {
            void akExportLogs({ raw: false });
            return;
        }
        if (btn.id === 'ak-qc-upd-check') {
            void (async () => {
                const channel = document.getElementById('ak-qc-upd-channel')?.value || 'stable';
                const mirror = document.getElementById('ak-qc-upd-mirror')?.value || '';
                await fetch(`${UPDATER_API}/config`, {
                    method: 'POST',
                    headers: getAuthHeadersJson(),
                    body: JSON.stringify({ channel, mirror }),
                }).catch(() => {});
                await checkHotUpdateNow();
            })();
            return;
        }
        if (btn.id === 'ak-qc-upd-apply') {
            void applyHotUpdateNow();
            return;
        }
        if (btn.id === 'ak-qc-upd-rollback') {
            void rollbackHotUpdateNow();
            return;
        }
        if (btn.id === 'ak-qc-save-telemetry') {
            void saveTelemetryConfigUI();
        }
    });
    qc.querySelector('#ak-qc-auto-submit')?.addEventListener('change', () => {
        void saveTelemetryConfigUI();
    });
    qc.querySelector('#ak-qc-upd-channel')?.addEventListener('change', () => {
        const channel = document.getElementById('ak-qc-upd-channel')?.value || 'stable';
        const mirror = document.getElementById('ak-qc-upd-mirror')?.value || '';
        void fetch(`${UPDATER_API}/config`, {
            method: 'POST',
            headers: getAuthHeadersJson(),
            body: JSON.stringify({ channel, mirror }),
        }).then(() => refreshUpdaterStatus(false)).catch(() => {});
    });
    return qc;
}

export function openQuickConsolePopover(applyState) {
    const pop = ensureQuickConsolePopover(applyState);
    const wasOpen = pop.classList.contains('is-open');
    closePopovers();
    if (!wasOpen) {
        pop.classList.add('is-open');
        renderQuickConsoleState();
        void refreshQuickDiagnostics();
        void refreshUpdaterStatus(false);
        void refreshTelemetryConfigUI();
    }
}
