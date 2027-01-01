/**
 * PRTS Lazy-Loaded One-Click Tavern Data Import & Export Studio
 * Works seamlessly on both PC and Android APK (uses native GET download for Android DownloadManager
 * and streams raw ZIP to /api/plugins/prts-data-sync/import with automatic pre-overwrite backup).
 */

import { getContext } from '../../../../extensions.js';
import { Popup } from '../../../../popup.js';
import { DATA_SYNC_API } from './constants.js';
import { closeActiveStudio, presentStudio } from './studio-host.js';

function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export async function openDataSyncStudio() {
    let summary = null;
    let selectedFile = null;
    let busy = false;
    let mobileTab = 'export';

    const root = document.createElement('div');
    root.className = 'ak-studio ak-dual-pane-studio';
    root.dataset.mobileTab = mobileTab;
    root.innerHTML = `
        <div class="ak-studio-top">
            <div class="ak-studio-brand">
                <span class="ak-strip-badge">DATA SYNC</span>
                <strong>数据导入 / 导出中心</strong>
            </div>
            <div class="ak-studio-top-actions">
                <button type="button" class="ak-strip-btn" id="ak-ds-refresh">
                    <i class="fa-solid fa-rotate"></i><span>重新统计</span>
                </button>
                <button type="button" class="ak-strip-btn ak-m-close-btn" id="ak-ds-close-sheet" title="返回聊天" aria-label="返回聊天">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        </div>
        <div class="ak-m-step-bar" role="tablist">
            <button type="button" data-ds-mtab="export" class="is-active">📤 导出备份</button>
            <button type="button" data-ds-mtab="import">📥 导入与回滚</button>
        </div>
        <div class="ak-studio-grid-2">
            <div class="ak-studio-pane">
                <div class="ak-studio-pane-head">
                    <span>📤 一键导出备份 (.zip)</span>
                    <span class="ak-studio-tag is-ok" id="ak-ds-total-tag">统计中…</span>
                </div>
                <div class="ak-studio-scroll">
                    <div class="ak-ds-tip">勾选需要打包的数据类别，导出成单个 <code>.zip</code> 压缩包；电脑与安卓手机之间可直接互导。</div>
                    <div class="ak-ds-cat-list" id="ak-ds-export-cats">
                        <div class="ak-studio-empty">正在扫描当前酒馆数据目录…</div>
                    </div>
                    <div class="ak-ds-actions">
                        <button type="button" class="ak-strip-btn is-primary" id="ak-ds-export-btn" style="height:34px;padding:0 16px;">
                            <i class="fa-solid fa-download"></i><span>一键打包导出所选数据 (.zip)</span>
                        </button>
                    </div>
                </div>
            </div>

            <div class="ak-studio-pane">
                <div class="ak-studio-pane-head">
                    <span>📥 一键导入还原 (.zip)</span>
                    <span class="ak-studio-tag is-info">导入前自动留旧快照</span>
                </div>
                <div class="ak-studio-scroll">
                    <div class="ak-ds-tip">
                        支持导入 <strong>PRTS 备份包</strong> 或 <strong>原版 SillyTavern 用户备份包</strong>。<br>
                        被覆盖的旧文件会自动备份到 <code>data/_prts-data-import-backup/</code>，绝不会误毁现有数据。
                    </div>
                    <div class="ak-ds-dropzone">
                        <input id="ak-ds-file-input" type="file" accept=".zip,application/zip" hidden>
                        <button type="button" class="ak-strip-btn is-primary" id="ak-ds-pick-file">
                            <i class="fa-solid fa-folder-open"></i><span>选择备份压缩包 (.zip)</span>
                        </button>
                        <div class="ak-ds-file-label" id="ak-ds-file-label">尚未选择文件</div>
                    </div>
                    <label class="ak-ws-check" style="margin-top:4px;">
                        <input type="checkbox" id="ak-ds-import-secrets">
                        <span>允许同时导入备份包里的 API 密钥与反代账号（默认关闭，仅自己换机时勾选）</span>
                    </label>
                    <div class="ak-ds-actions">
                        <button type="button" class="ak-strip-btn is-primary" id="ak-ds-import-btn" disabled style="height:34px;padding:0 16px;">
                            <i class="fa-solid fa-upload"></i><span>开始安全导入</span>
                        </button>
                        <button type="button" class="ak-strip-btn" id="ak-ds-reload-btn" style="display:none;height:34px;padding:0 14px;">
                            <i class="fa-solid fa-rotate-right"></i><span>立即刷新生效</span>
                        </button>
                    </div>
                    <div class="ak-ds-result" id="ak-ds-import-result"></div>
                    <div id="ak-ds-backups-wrap" style="margin-top:8px;display:none;">
                        <div class="ak-hp-group-label">最近导入前自动留存的安全快照（误导入可一键还原）</div>
                        <div class="ak-ds-cat-list" id="ak-ds-backups-list"></div>
                    </div>
                </div>
            </div>
        </div>
    `;

    const renderSummary = () => {
        const listEl = root.querySelector('#ak-ds-export-cats');
        const totalTag = root.querySelector('#ak-ds-total-tag');
        if (!listEl) return;
        if (!summary || !summary.ok) {
            listEl.innerHTML = '<div class="ak-studio-empty">数据同步插件未就绪（请重启酒馆服务端后重试）</div>';
            if (totalTag) totalTag.textContent = '未就绪';
            return;
        }
        if (totalTag) {
            totalTag.textContent = `常规 ${summary.totalFiles} 文件 · ${formatBytes(summary.totalBytes)}`;
        }
        listEl.innerHTML = '';
        const frag = document.createDocumentFragment();
        for (const cat of summary.categories || []) {
            const row = document.createElement('label');
            row.className = `ak-ds-cat-row ${cat.sensitive ? 'is-sensitive' : ''}`;
            row.innerHTML = `
                <input type="checkbox" data-ds-cat="${cat.id}" ${cat.defaultChecked ? 'checked' : ''}>
                <div class="ak-ds-cat-info">
                    <div class="ak-ds-cat-title"></div>
                    <div class="ak-ds-cat-desc"></div>
                </div>
                <span class="ak-studio-tag">${cat.files} 项 · ${formatBytes(cat.bytes)}</span>
            `;
            row.querySelector('.ak-ds-cat-title').textContent = cat.label;
            row.querySelector('.ak-ds-cat-desc').textContent = cat.desc;
            frag.appendChild(row);
        }
        listEl.appendChild(frag);

        // Render pre-import rollback snapshots if any exist
        const bkWrap = root.querySelector('#ak-ds-backups-wrap');
        const bkList = root.querySelector('#ak-ds-backups-list');
        const backups = Array.isArray(summary.backups) ? summary.backups : [];
        if (bkWrap && bkList) {
            if (backups.length === 0) {
                bkWrap.style.display = 'none';
            } else {
                bkWrap.style.display = 'block';
                bkList.innerHTML = '';
                for (const bk of backups.slice(0, 5)) {
                    const row = document.createElement('div');
                    row.className = 'ak-ds-cat-row';
                    row.innerHTML = `
                        <div class="ak-ds-cat-info">
                            <div class="ak-ds-cat-title"></div>
                            <div class="ak-ds-cat-desc"></div>
                        </div>
                        <button type="button" class="ak-strip-btn" data-rollback-id="">一键回滚</button>
                    `;
                    row.querySelector('.ak-ds-cat-title').textContent = `快照 ${bk.id.slice(0, 19).replace('T', ' ')}`;
                    row.querySelector('.ak-ds-cat-desc').textContent = `${bk.files} 个文件 · ${formatBytes(bk.bytes)}`;
                    const rbBtn = row.querySelector('[data-rollback-id]');
                    rbBtn.dataset.rollbackId = bk.id;
                    rbBtn.addEventListener('click', async () => {
                        const ok = await Popup.show.confirm('回滚导入前快照', `确定恢复快照「${bk.id}」（${bk.files} 个文件）吗？恢复后请刷新页面生效。`);
                        if (!ok) return;
                        try {
                            const headers = { 'Content-Type': 'application/json' };
                            try { Object.assign(headers, getContext().getRequestHeaders?.() || {}); } catch { /* ignore */ }
                            const res = await fetch(`${DATA_SYNC_API}/rollback`, {
                                method: 'POST',
                                headers,
                                body: JSON.stringify({ backupId: bk.id }),
                            });
                            const data = await res.json().catch(() => ({}));
                            if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
                            if (resultEl) resultEl.textContent = `✅ 已从快照恢复 ${data.restoredCount} 个旧文件，请点「立即刷新生效」。`;
                            if (reloadBtn) reloadBtn.style.display = 'inline-flex';
                            window.toastr?.success?.(`快照恢复成功（${data.restoredCount} 个文件）`);
                            void loadSummary();
                        } catch (err) {
                            window.toastr?.error?.(`回滚失败：${err?.message || err}`);
                        }
                    });
                    bkList.appendChild(row);
                }
            }
        }
    };

    const loadSummary = async () => {
        try {
            const res = await fetch(`${DATA_SYNC_API}/summary`, { cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            summary = await res.json();
        } catch {
            summary = { ok: false };
        }
        renderSummary();
    };

    root.querySelector('#ak-ds-refresh')?.addEventListener('click', () => void loadSummary());

    root.querySelector('#ak-ds-export-btn')?.addEventListener('click', async () => {
        const checked = Array.from(root.querySelectorAll('input[data-ds-cat]:checked')).map((el) => el.dataset.dsCat);
        if (checked.length === 0) {
            window.toastr?.warning?.('请至少勾选一项要导出的数据');
            return;
        }
        const url = `${DATA_SYNC_API}/export?categories=${encodeURIComponent(checked.join(','))}&t=${Date.now()}`;
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const fileName = `PRTS-DataBackup-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.zip`;

        // On Android APK WebView, stream directly into MediaStore.Downloads via PrtsAndroidBridge
        // to bypass OEM DownloadManager restrictions on 127.0.0.1 loopback URLs and keep RAM low.
        const bridge = window.PrtsAndroidBridge;
        if (bridge && typeof bridge.beginChunkedSave === 'function' && typeof bridge.appendChunkBase64 === 'function') {
            const exportBtn = root.querySelector('#ak-ds-export-btn');
            if (exportBtn) exportBtn.disabled = true;
            window.toastr?.info?.('正在打包并流式写入手机下载目录，请稍候…');
            let transferId = '';
            try {
                const res = await fetch(url, { cache: 'no-store' });
                if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
                transferId = bridge.beginChunkedSave(fileName, 'application/zip');
                if (!transferId) throw new Error('无法创建下载文件');
                const reader = res.body.getReader();
                const chunkLimit = 192 * 1024;
                let stash = new Uint8Array(0);

                const flushBytes = (bytes) => {
                    let bin = '';
                    const step = 32768;
                    for (let i = 0; i < bytes.length; i += step) {
                        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
                    }
                    if (!bridge.appendChunkBase64(transferId, btoa(bin))) {
                        throw new Error('写入下载分片失败');
                    }
                };

                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (!value || value.length === 0) continue;
                    const merged = new Uint8Array(stash.length + value.length);
                    merged.set(stash, 0);
                    merged.set(value, stash.length);
                    let offset = 0;
                    while (merged.length - offset >= chunkLimit) {
                        flushBytes(merged.subarray(offset, offset + chunkLimit));
                        offset += chunkLimit;
                    }
                    stash = merged.subarray(offset);
                }
                if (stash.length > 0) flushBytes(stash);
                bridge.finishChunkedSave(transferId, fileName);
                window.toastr?.success?.(`导出成功：已保存到手机下载目录 (${fileName})`);
            } catch (err) {
                if (transferId && typeof bridge.abortChunkedSave === 'function') {
                    try { bridge.abortChunkedSave(transferId); } catch { /* ignore */ }
                }
                window.toastr?.error?.(`导出备份失败：${err?.message || err}`);
            } finally {
                if (exportBtn) exportBtn.disabled = false;
            }
            return;
        }

        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.toastr?.success?.('已开始打包下载酒馆数据备份 (.zip)');
    });

    const fileInp = root.querySelector('#ak-ds-file-input');
    const fileLbl = root.querySelector('#ak-ds-file-label');
    const importBtn = root.querySelector('#ak-ds-import-btn');
    const reloadBtn = root.querySelector('#ak-ds-reload-btn');
    const resultEl = root.querySelector('#ak-ds-import-result');

    root.querySelector('#ak-ds-pick-file')?.addEventListener('click', () => {
        if (!busy) fileInp?.click();
    });
    fileInp?.addEventListener('change', () => {
        selectedFile = fileInp.files?.[0] || null;
        if (fileLbl) {
            fileLbl.textContent = selectedFile
                ? `${selectedFile.name}（${formatBytes(selectedFile.size)}）`
                : '尚未选择文件';
        }
        if (importBtn) importBtn.disabled = !selectedFile || busy;
    });

    importBtn?.addEventListener('click', async () => {
        if (!selectedFile || busy) return;
        const ok = await Popup.show.confirm(
            '确认导入酒馆数据',
            `即将从「${selectedFile.name}」导入数据到当前酒馆。\n同名旧文件会自动留存快照在 data/_prts-data-import-backup/，确定继续？`,
        );
        if (!ok) return;

        busy = true;
        importBtn.disabled = true;
        if (resultEl) resultEl.textContent = '正在上传并安全还原数据，大备份请稍候…';
        try {
            const includeSecrets = Boolean(root.querySelector('#ak-ds-import-secrets')?.checked);
            const headers = { 'Content-Type': 'application/zip' };
            try {
                const reqHeaders = getContext().getRequestHeaders?.({ omitContentType: true }) || {};
                Object.assign(headers, reqHeaders);
            } catch { /* ignore */ }

            const res = await fetch(`${DATA_SYNC_API}/import?includeSecrets=${includeSecrets ? '1' : '0'}`, {
                method: 'POST',
                headers,
                body: selectedFile,
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data?.ok) {
                throw new Error(data?.error || `HTTP ${res.status}`);
            }

            const catSummary = Object.entries(data.perCategory || {})
                .map(([k, v]) => `${k}: ${v}`)
                .join(' · ');
            if (resultEl) {
                resultEl.textContent = `✅ 导入完成！共还原 ${data.importedCount} 个文件（已自动备份旧文件 ${data.backedUpCount} 个${data.skippedCount ? `，跳过 ${data.skippedCount} 项` : ''}）。${catSummary ? `\n明细：${catSummary}` : ''}`;
            }
            if (reloadBtn) reloadBtn.style.display = 'inline-flex';
            window.toastr?.success?.(`数据导入成功（${data.importedCount} 个文件），点「立即刷新生效」载入全部角色与记录！`);
            void loadSummary();
        } catch (err) {
            if (resultEl) resultEl.textContent = `❌ 导入失败：${err?.message || err}`;
            window.toastr?.error?.(`导入失败：${err?.message || err}`);
        } finally {
            busy = false;
            importBtn.disabled = !selectedFile;
        }
    });

    reloadBtn?.addEventListener('click', () => location.reload());
    root.querySelector('#ak-ds-close-sheet')?.addEventListener('click', () => void closeActiveStudio(true));
    root.querySelectorAll('[data-ds-mtab]').forEach((b) => {
        b.addEventListener('click', () => {
            mobileTab = b.dataset.dsMtab === 'import' ? 'import' : 'export';
            root.dataset.mobileTab = mobileTab;
            root.querySelectorAll('[data-ds-mtab]').forEach((x) => x.classList.toggle('is-active', x.dataset.dsMtab === mobileTab));
        });
    });

    void loadSummary();

    await presentStudio({
        id: 'data-sync',
        root,
        okButton: '关闭',
    });
}
