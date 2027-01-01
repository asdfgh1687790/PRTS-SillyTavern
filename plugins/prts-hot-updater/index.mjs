import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
    REPO_OWNER,
    REPO_NAME,
    HOT_RESTART_EXIT_CODE,
    MAX_BACKUPS,
    applyZipUpdate,
    buildCandidateUrls,
    buildMirrorUrl,
    classifyChangedFiles,
    compareSemverTags,
    dependenciesChanged,
    detectGitState,
    isValidZipBuffer,
    listBackups,
    parseLatestAtomEntry,
    parseLatestTagFromJsDelivr,
    readInstalledVersionMeta,
    rollbackUpdate,
    sanitizeMirrorPrefix,
    writeInstalledVersionMeta,
} from './updater-core.mjs';

const execFileAsync = promisify(execFile);

export const info = {
    id: 'prts-hot-updater',
    name: 'PRTS Dual-Engine Hot Updater',
    description: 'Supports Git fast-forward and portable whitelist Zip hot-updates with automatic snapshot rollback and seamless restart.',
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ST_ROOT = path.resolve(__dirname, '..', '..');
const DATA_ROOT = process.env.PRTS_DATA_ROOT ? path.resolve(process.env.PRTS_DATA_ROOT) : path.join(ST_ROOT, 'data');
const CONFIG_FILE = path.join(DATA_ROOT, '_prts-updater-config.json');

let activeUpdateLock = null;
let lastCheckCache = null;

function readConfig() {
    const defaults = {
        channel: 'stable', // 'stable' (latest Release Tag) | 'main' (latest main commit)
        mirror: '',
        autoCheck: true,
    };
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
            return {
                channel: parsed.channel === 'main' ? 'main' : 'stable',
                mirror: typeof parsed.mirror === 'string' ? parsed.mirror : '',
                autoCheck: parsed.autoCheck !== false,
            };
        }
    } catch { /* fallback */ }
    return defaults;
}

function writeConfig(cfg) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}

async function fetchWithTimeout(url, { timeoutMs = 10000, headers = {}, redirect = 'follow' } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, {
            headers: {
                'User-Agent': 'PRTS-SillyTavern-Updater/2.4',
                ...headers,
            },
            redirect,
            signal: controller.signal,
        });
    } finally {
        clearTimeout(timer);
    }
}

async function fetchJsonWithTimeout(url, timeoutMs = 9000) {
    const res = await fetchWithTimeout(url, {
        timeoutMs,
        headers: { 'Accept': 'application/vnd.github+json, application/json' },
    });
    if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
}

async function fetchTextWithTimeout(url, timeoutMs = 9000) {
    const res = await fetchWithTimeout(url, { timeoutMs });
    if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
    }
    return await res.text();
}

async function fetchArchiveWithFallback(rawGitHubArchiveUrl, { userMirror = '', preferMirrorsFirst = false } = {}) {
    const candidates = buildCandidateUrls(rawGitHubArchiveUrl, { userMirror, preferMirrorsFirst });
    const errors = [];
    for (const c of candidates) {
        try {
            const res = await fetchWithTimeout(c.url, { timeoutMs: 65000, redirect: 'follow' });
            if (!res.ok) {
                errors.push(`${c.label}: HTTP ${res.status}`);
                continue;
            }
            const bytes = new Uint8Array(await res.arrayBuffer());
            if (!isValidZipBuffer(bytes)) {
                errors.push(`${c.label}: 返回的不是有效 ZIP 压缩包`);
                continue;
            }
            return { bytes, sourceLabel: c.label, usedUrl: c.url };
        } catch (err) {
            const msg = err?.name === 'AbortError' ? '连接超时' : (err?.cause?.code || err?.message || '网络错误');
            errors.push(`${c.label}: ${msg}`);
        }
    }
    throw new Error(`所有下载通道均失败（${errors.slice(0, 3).join('；')}）。请检查手机网络或填写自定义镜像前缀。`);
}

async function resolveStableRemote(cleanMirror) {
    const attemptErrors = [];

    // 1. Direct GitHub Releases API (skipped first only if user explicitly configured a mirror and direct fails)
    try {
        const rel = await fetchJsonWithTimeout(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`, 7500);
        const tag = String(rel.tag_name || '').trim();
        if (tag) {
            let latestCommit = null;
            try {
                const refObj = await fetchJsonWithTimeout(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/git/ref/tags/${encodeURIComponent(tag)}`, 4500);
                latestCommit = String(refObj?.object?.sha || '').slice(0, 7) || null;
            } catch { /* optional */ }
            return {
                latestVersion: tag,
                targetRef: tag,
                latestCommit,
                releaseNotes: String(rel.body || '').slice(0, 1200),
                publishedAt: rel.published_at || null,
                sourceLabel: 'GitHub 直连',
                directApiReachable: true,
            };
        }
    } catch (err) {
        attemptErrors.push(`GitHub直连(${err?.name === 'AbortError' ? '超时' : (err?.cause?.code || err?.message)})`);
    }

    // 2. Fallback A: jsDelivr GitHub package metadata CDN (works directly on Mainland China mobile networks)
    try {
        const jsd = await fetchJsonWithTimeout(`https://data.jsdelivr.com/v1/packages/gh/${REPO_OWNER}/${REPO_NAME}`, 8000);
        const tag = parseLatestTagFromJsDelivr(jsd);
        if (tag) {
            return {
                latestVersion: tag,
                targetRef: tag,
                latestCommit: null,
                releaseNotes: `通过 jsDelivr 加速通道检测到最新稳定版 ${tag}`,
                publishedAt: null,
                sourceLabel: 'jsDelivr 国内加速',
                directApiReachable: false,
            };
        }
    } catch (err) {
        attemptErrors.push(`jsDelivr(${err?.name === 'AbortError' ? '超时' : (err?.cause?.code || err?.message)})`);
    }

    // 3. Fallback B: GitHub Releases Atom feed via user mirror & built-in mirror pool
    const atomRawUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases.atom`;
    const atomCandidates = buildCandidateUrls(atomRawUrl, { userMirror: cleanMirror, preferMirrorsFirst: true });
    for (const c of atomCandidates) {
        try {
            const xml = await fetchTextWithTimeout(c.url, 8000);
            const entry = parseLatestAtomEntry(xml);
            if (entry?.tag) {
                return {
                    latestVersion: entry.tag,
                    targetRef: entry.tag,
                    latestCommit: null,
                    releaseNotes: entry.title || `通过 ${c.label} 检测到最新稳定版 ${entry.tag}`,
                    publishedAt: entry.updated || null,
                    sourceLabel: c.label,
                    directApiReachable: false,
                };
            }
        } catch (err) {
            attemptErrors.push(`${c.label}(${err?.name === 'AbortError' ? '超时' : (err?.cause?.code || err?.message)})`);
        }
    }

    throw new Error(`无法连接更新服务器（已自动尝试直连、jsDelivr 与内置镜像均失败：${attemptErrors.slice(0, 3).join(' / ')}）。请检查手机联网状态或在高级选项填写可用 GitHub 镜像。`);
}

async function resolveMainRemote(cleanMirror) {
    const attemptErrors = [];

    // 1. Direct GitHub Commits API
    try {
        const commitData = await fetchJsonWithTimeout(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/commits/main`, 7500);
        const sha = String(commitData.sha || '').slice(0, 7);
        if (sha) {
            return {
                latestVersion: `main@${sha}`,
                targetRef: 'main',
                latestCommit: sha,
                releaseNotes: String(commitData?.commit?.message || '').slice(0, 800),
                publishedAt: commitData?.commit?.committer?.date || null,
                sourceLabel: 'GitHub 直连',
                directApiReachable: true,
            };
        }
    } catch (err) {
        attemptErrors.push(`GitHub直连(${err?.name === 'AbortError' ? '超时' : (err?.cause?.code || err?.message)})`);
    }

    // 2. Fallback: GitHub commits/main.atom via mirror pool
    const atomRawUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/commits/main.atom`;
    const candidates = buildCandidateUrls(atomRawUrl, { userMirror: cleanMirror, preferMirrorsFirst: true });
    for (const c of candidates) {
        try {
            const xml = await fetchTextWithTimeout(c.url, 8000);
            const entry = parseLatestAtomEntry(xml);
            if (entry?.sha) {
                return {
                    latestVersion: `main@${entry.sha}`,
                    targetRef: 'main',
                    latestCommit: entry.sha,
                    releaseNotes: entry.title || `开发版最新提交 ${entry.sha}`,
                    publishedAt: entry.updated || null,
                    sourceLabel: c.label,
                    directApiReachable: false,
                };
            }
        } catch (err) {
            attemptErrors.push(`${c.label}(${err?.name === 'AbortError' ? '超时' : (err?.cause?.code || err?.message)})`);
        }
    }

    throw new Error(`无法获取开发版最新提交（${attemptErrors.slice(0, 3).join(' / ')}），请检查网络或切换稳定版频道。`);
}

async function checkRemoteUpdate(channel, mirrorPrefix) {
    const cleanMirror = sanitizeMirrorPrefix(mirrorPrefix);
    const gitState = await detectGitState(ST_ROOT);
    const localMeta = readInstalledVersionMeta(ST_ROOT, DATA_ROOT);
    const currentVersion = gitState.tag || localMeta.tag || 'v2.4.0';
    const currentCommit = gitState.commit || localMeta.commit || null;

    const remote = channel === 'stable'
        ? await resolveStableRemote(cleanMirror)
        : await resolveMainRemote(cleanMirror);

    const { latestVersion, latestCommit, targetRef, releaseNotes, publishedAt, sourceLabel, directApiReachable } = remote;
    const rawArchiveUrl = channel === 'stable'
        ? `https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/tags/${encodeURIComponent(latestVersion)}.zip`
        : `https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/main.zip`;
    const downloadUrl = buildMirrorUrl(rawArchiveUrl, cleanMirror);

    // Compare changed files only when direct GitHub API succeeded (avoid burning 8s timeout on blocked mobile networks)
    let changedFiles = [];
    const compareBase = currentCommit || (currentVersion.startsWith('v') ? currentVersion : null);
    if (directApiReachable && compareBase && targetRef && compareBase !== targetRef && compareBase !== latestCommit) {
        try {
            const cmp = await fetchJsonWithTimeout(
                `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/compare/${encodeURIComponent(compareBase)}...${encodeURIComponent(targetRef)}`,
                6000,
            );
            if (Array.isArray(cmp?.files)) {
                changedFiles = cmp.files.map((f) => f.filename).filter(Boolean);
            }
        } catch { /* compare optional */ }
    }

    const hasUpdate = channel === 'stable'
        ? Boolean(latestVersion && compareSemverTags(latestVersion, currentVersion) > 0)
        : Boolean(latestCommit && latestCommit !== currentCommit);

    const changeInfo = classifyChangedFiles(changedFiles, { depsChanged: false });
    const result = {
        ok: true,
        channel,
        mode: gitState.isGit ? 'git' : 'portable',
        gitDirty: gitState.dirty,
        currentVersion,
        currentCommit,
        latestVersion,
        latestCommit,
        targetRef,
        hasUpdate,
        releaseNotes,
        publishedAt,
        rawArchiveUrl,
        downloadUrl,
        sourceLabel,
        directApiReachable,
        changedFileCount: changedFiles.length,
        changeKind: changeInfo.kind,
        needsRestart: changeInfo.needsRestart,
        hasAndroidNativeChanges: changeInfo.hasAndroidNativeChanges,
        checkedAt: new Date().toISOString(),
    };
    lastCheckCache = result;
    return result;
}

async function applyGitFastForward(stRoot, dataRoot, channel, targetRef, currentState) {
    if (currentState.dirty) {
        throw new Error('检测到本地仓库存在未提交的修改，为防止覆盖你的代码已中止热更新（请先 commit 或 stash）');
    }
    const opts = { cwd: stRoot, timeout: 30000, windowsHide: true };
    const prevCommitFull = (await execFileAsync('git', ['rev-parse', 'HEAD'], opts)).stdout.trim();
    const prevVersion = currentState.tag || currentState.commit || prevCommitFull.slice(0, 7);

    await execFileAsync('git', ['fetch', '--tags', 'origin'], opts);

    // Check changed files before fast-forwarding
    const targetSpec = channel === 'stable' ? `refs/tags/${targetRef}` : 'origin/main';
    let changedFiles = [];
    try {
        const diffRes = await execFileAsync('git', ['diff', '--name-only', `HEAD..${targetSpec}`], opts);
        changedFiles = diffRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    } catch { /* ignore */ }

    // Check if package.json dependencies changed
    if (changedFiles.includes('package.json')) {
        try {
            const curPkg = JSON.parse(fs.readFileSync(path.join(stRoot, 'package.json'), 'utf8'));
            const nextPkgRaw = (await execFileAsync('git', ['show', `${targetSpec}:package.json`], opts)).stdout;
            const nextPkg = JSON.parse(nextPkgRaw);
            if (dependenciesChanged(curPkg, nextPkg)) {
                const err = new Error('新版本包含底层依赖（package.json）变更，请先执行 npm install 或下载完整安装包');
                err.code = 'REQUIRES_FULL_PACKAGE';
                throw err;
            }
        } catch (err) {
            if (err?.code === 'REQUIRES_FULL_PACKAGE') throw err;
        }
    }

    // Record rollback point
    const backupRoot = path.join(dataRoot, '_prts-update-backup');
    fs.mkdirSync(backupRoot, { recursive: true });
    const backupId = `snap_${Date.now()}`;
    const backupDir = path.join(backupRoot, backupId);
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify({
        mode: 'git',
        createdAt: new Date().toISOString(),
        previousVersion: prevVersion,
        previousCommit: prevCommitFull,
        targetVersion: targetRef,
    }, null, 2), 'utf8');

    if (channel === 'stable') {
        await execFileAsync('git', ['merge', '--ff-only', targetSpec], opts);
    } else {
        await execFileAsync('git', ['pull', '--ff-only', 'origin', 'main'], opts);
    }

    const newCommit = (await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], opts)).stdout.trim();
    writeInstalledVersionMeta(dataRoot, {
        tag: channel === 'stable' ? targetRef : `main@${newCommit}`,
        commit: newCommit,
        updatedAt: new Date().toISOString(),
    });

    // Keep backup count bounded
    const dirs = fs.readdirSync(backupRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name.startsWith('snap_'))
        .map((d) => d.name)
        .sort();
    while (dirs.length > MAX_BACKUPS) {
        try { fs.rmSync(path.join(backupRoot, dirs.shift()), { recursive: true, force: true }); } catch { /* ignore */ }
    }

    const changeInfo = classifyChangedFiles(changedFiles, { depsChanged: false });
    return {
        ok: true,
        mode: 'git',
        appliedVersion: channel === 'stable' ? targetRef : `main@${newCommit}`,
        changedCount: changedFiles.length,
        changeKind: changeInfo.kind,
        needsRestart: changeInfo.needsRestart,
        hasAndroidNativeChanges: changeInfo.hasAndroidNativeChanges,
        backupId,
    };
}

function runExclusive(task) {
    if (activeUpdateLock) {
        return Promise.reject(new Error('已有更新或回滚任务正在进行，请稍候'));
    }
    activeUpdateLock = Promise.resolve().then(task).finally(() => {
        activeUpdateLock = null;
    });
    return activeUpdateLock;
}

export async function init(router) {
    const r = express.Router();
    r.use(express.json({ limit: '64kb' }));

    r.get('/status', async (_req, res) => {
        try {
            const cfg = readConfig();
            const gitState = await detectGitState(ST_ROOT);
            const meta = readInstalledVersionMeta(ST_ROOT, DATA_ROOT);
            res.json({
                ok: true,
                repo: `${REPO_OWNER}/${REPO_NAME}`,
                mode: gitState.isGit ? 'git' : 'portable',
                gitDirty: gitState.dirty,
                branch: gitState.branch,
                currentVersion: gitState.tag || meta.tag || 'v2.2.2',
                currentCommit: gitState.commit || meta.commit || null,
                updatedAt: meta.updatedAt || null,
                config: cfg,
                restartSupported: process.env.PRTS_HOT_RESTART_SUPPORTED === '1',
                backups: listBackups(DATA_ROOT),
                busy: Boolean(activeUpdateLock),
                lastCheck: lastCheckCache,
            });
        } catch (err) {
            res.status(500).json({ ok: false, error: err?.message || '读取更新状态失败' });
        }
    });

    r.post('/config', (req, res) => {
        try {
            const prev = readConfig();
            const channel = req.body?.channel === 'main' ? 'main' : (req.body?.channel === 'stable' ? 'stable' : prev.channel);
            const mirror = req.body?.mirror !== undefined ? sanitizeMirrorPrefix(req.body.mirror) : prev.mirror;
            const autoCheck = req.body?.autoCheck !== undefined ? Boolean(req.body.autoCheck) : prev.autoCheck;
            const next = { channel, mirror, autoCheck };
            writeConfig(next);
            res.json({ ok: true, config: next });
        } catch (err) {
            res.status(400).json({ ok: false, error: err?.message || '配置无效' });
        }
    });

    r.get('/check', async (req, res) => {
        try {
            const cfg = readConfig();
            const channel = req.query.channel === 'main' ? 'main' : (req.query.channel === 'stable' ? 'stable' : cfg.channel);
            const mirror = req.query.mirror !== undefined ? String(req.query.mirror) : cfg.mirror;
            const infoRes = await checkRemoteUpdate(channel, mirror);
            res.json(infoRes);
        } catch (err) {
            res.status(500).json({ ok: false, error: err?.message || '检查更新失败，请检查网络或配置镜像前缀' });
        }
    });

    r.post('/apply', async (req, res) => {
        try {
            const cfg = readConfig();
            const channel = req.body?.channel === 'main' ? 'main' : (req.body?.channel === 'stable' ? 'stable' : cfg.channel);
            const mirror = req.body?.mirror !== undefined ? sanitizeMirrorPrefix(req.body.mirror) : cfg.mirror;

            const result = await runExclusive(async () => {
                const check = await checkRemoteUpdate(channel, mirror);
                if (!check.hasUpdate && !req.body?.force) {
                    return {
                        ok: true,
                        upToDate: true,
                        appliedVersion: check.currentVersion,
                        needsRestart: false,
                        changeKind: 'none',
                    };
                }
                const gitState = await detectGitState(ST_ROOT);
                if (gitState.isGit) {
                    return await applyGitFastForward(ST_ROOT, DATA_ROOT, channel, check.targetRef, gitState);
                }

                // Portable PC zip / Android APK engine: download GitHub archive via automatic mirror fallback & apply strict whitelist with snapshot
                const downloaded = await fetchArchiveWithFallback(check.rawArchiveUrl, {
                    userMirror: mirror,
                    preferMirrorsFirst: !check.directApiReachable || process.env.PRTS_ANDROID === '1',
                });
                const applied = applyZipUpdate({
                    stRoot: ST_ROOT,
                    dataRoot: DATA_ROOT,
                    zipBuffer: downloaded.bytes,
                    targetVersion: check.latestVersion,
                    previousVersion: check.currentVersion,
                });
                writeInstalledVersionMeta(DATA_ROOT, {
                    tag: check.latestVersion,
                    commit: check.latestCommit,
                    updatedAt: new Date().toISOString(),
                });
                return {
                    ok: true,
                    mode: 'portable',
                    appliedVersion: check.latestVersion,
                    downloadSource: downloaded.sourceLabel,
                    changedCount: applied.changedFiles.length,
                    changeKind: applied.changeInfo.kind,
                    needsRestart: applied.changeInfo.needsRestart,
                    hasAndroidNativeChanges: check.hasAndroidNativeChanges,
                    backupId: applied.backupId,
                };
            });

            res.json(result);
        } catch (err) {
            const status = err?.code === 'REQUIRES_FULL_PACKAGE' ? 409 : 500;
            res.status(status).json({
                ok: false,
                code: err?.code || 'UPDATE_FAILED',
                error: err?.message || '热更新失败',
            });
        }
    });

    r.post('/rollback', async (req, res) => {
        try {
            const result = await runExclusive(() => rollbackUpdate({
                stRoot: ST_ROOT,
                dataRoot: DATA_ROOT,
                backupId: req.body?.backupId ? String(req.body.backupId) : null,
            }));
            res.json(result);
        } catch (err) {
            res.status(500).json({ ok: false, error: err?.message || '回滚失败' });
        }
    });

    r.post('/restart', (_req, res) => {
        const supported = process.env.PRTS_HOT_RESTART_SUPPORTED === '1';
        res.json({
            ok: true,
            restartSupported: supported,
            message: supported
                ? '正在平滑重启本地引擎，窗口不会关闭，请等待几秒自动刷新…'
                : '当前不是由 PRTS 启动器/安卓壳拉起，请手动重启服务端后刷新页面。',
        });
        if (supported) {
            setTimeout(() => {
                process.exit(HOT_RESTART_EXIT_CODE);
            }, 350);
        }
    });

    router.use(r);
}

export async function exit() {
    // nothing to clean up
}
