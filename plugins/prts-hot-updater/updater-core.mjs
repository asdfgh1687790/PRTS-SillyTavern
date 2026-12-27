import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';

const execFileAsync = promisify(execFile);

export const REPO_OWNER = 'asdfgh1687790';
export const REPO_NAME = 'PRTS-SillyTavern';
export const HOT_RESTART_EXIT_CODE = 42;
export const MAX_BACKUPS = 2;
export const DEFAULT_GITHUB_MIRRORS = Object.freeze([
    'https://gh-proxy.com/',
    'https://ghproxy.net/',
    'https://ghfast.top/',
]);

const ALLOWED_ROOT_FILES = new Set([
    'server.js',
    'webpack.config.js',
    'prts-desktop-launcher.cjs',
    'PRTS-SillyTavern.vbs',
    '启动PRTS-SillyTavern.bat',
    '手机局域网连接PRTS.bat',
    'start-android-termux.sh',
    'PRTS-SillyTavern-使用说明.md',
    'README.md',
]);

const ALLOWED_DIR_PREFIXES = [
    'public/',
    'src/',
    'plugins/',
    'default/',
];

const PROTECTED_PREFIXES = [
    'data/',
    'runtime/',
    'node_modules/',
    '错误日志/',
    'cuowu-rizhi/',
    '.git/',
    '.github/',
    '.prts-app-profile/',
    'public/arknights-ita/we-cache/',
    'dist/',
    'backups/',
];

/**
 * Only PRTS-bundled third-party extensions may be updated in portable zip mode;
 * user-installed extensions (JS-Slash-Runner, ST-Prompt-Template, etc.) are strictly preserved.
 */
const ALLOWED_THIRD_PARTY_PREFIXES = [
    'public/scripts/extensions/third-party/arknights-ita-ui/',
];

/**
 * Normalizes a zip entry path (stripping the GitHub top-level wrapper folder) and rejects traversal.
 * @param {string} rawEntryPath Entry path inside zip archive
 * @returns {string|null} Normalized POSIX relative path, or null if unsafe/empty
 */
export function normalizeZipEntryPath(rawEntryPath) {
    if (typeof rawEntryPath !== 'string' || !rawEntryPath) return null;
    const slashNorm = rawEntryPath.replace(/\\/g, '/');
    const firstSlash = slashNorm.indexOf('/');
    if (firstSlash < 0 || firstSlash === slashNorm.length - 1) return null;
    const stripped = slashNorm.slice(firstSlash + 1);
    if (!stripped || stripped.endsWith('/')) return null;
    if (stripped.startsWith('/') || /^[A-Za-z]:/.test(stripped)) return null;
    const parts = stripped.split('/');
    for (const part of parts) {
        if (!part || part === '.' || part === '..') return null;
    }
    return parts.join('/');
}

/**
 * Checks whether a relative path is permitted to be overwritten by portable hot-update.
 * Strictly protects user data, config.yaml, runtime binaries, node_modules, and third-party user extensions.
 * @param {string} relPath Normalized POSIX relative path
 * @returns {boolean}
 */
export function isAllowedHotUpdatePath(relPath) {
    if (typeof relPath !== 'string' || !relPath) return false;
    if (relPath === 'config.yaml' || relPath === 'package.json' || relPath === 'package-lock.json') return false;
    if (relPath.startsWith('android/')) return false;

    for (const prefix of PROTECTED_PREFIXES) {
        if (relPath.startsWith(prefix)) return false;
    }

    if (relPath.startsWith('public/scripts/extensions/third-party/')) {
        return ALLOWED_THIRD_PARTY_PREFIXES.some((p) => relPath.startsWith(p));
    }

    if (ALLOWED_ROOT_FILES.has(relPath)) return true;
    return ALLOWED_DIR_PREFIXES.some((p) => relPath.startsWith(p));
}

/**
 * Validates an optional GitHub mirror prefix URL to prevent SSRF or malformed URLs.
 * @param {string} mirrorPrefix
 * @returns {string} Sanitized prefix ending with '/' or ''
 */
export function sanitizeMirrorPrefix(mirrorPrefix) {
    const trimmed = String(mirrorPrefix || '').trim();
    if (!trimmed) return '';
    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error('镜像地址格式无效，请输入 https:// 开头的加速前缀');
    }
    if (parsed.protocol !== 'https:') {
        throw new Error('为保证安全，镜像地址仅支持 https:// 协议');
    }
    const host = parsed.hostname.toLowerCase();
    if (
        host === 'localhost'
        || host === '127.0.0.1'
        || host === '::1'
        || host.startsWith('10.')
        || host.startsWith('192.168.')
        || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
        throw new Error('镜像地址不允许指向本机或内网地址');
    }
    return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

export function buildMirrorUrl(rawUrl, mirrorPrefix = '') {
    const clean = mirrorPrefix ? sanitizeMirrorPrefix(mirrorPrefix) : '';
    return clean ? `${clean}${rawUrl}` : rawUrl;
}

/**
 * Builds ordered fallback candidate URLs for downloading GitHub files/archives.
 * Puts user mirror first when set; otherwise tries direct first on desktop and falls back to built-in mirrors
 * (or prefers mirrors first when `preferMirrorsFirst` is true, e.g. when direct GitHub API failed).
 */
export function buildCandidateUrls(rawUrl, { userMirror = '', preferMirrorsFirst = false, mirrors = DEFAULT_GITHUB_MIRRORS } = {}) {
    const list = [];
    const seen = new Set();
    const push = (url, label) => {
        if (!url || seen.has(url)) return;
        seen.add(url);
        list.push({ url, label });
    };

    const cleanUser = userMirror ? sanitizeMirrorPrefix(userMirror) : '';
    if (cleanUser) {
        push(`${cleanUser}${rawUrl}`, '自定义镜像');
    }

    if (!preferMirrorsFirst) {
        push(rawUrl, 'GitHub 直连');
    }

    for (const m of mirrors || []) {
        try {
            const cleanM = sanitizeMirrorPrefix(m);
            if (!cleanM) continue;
            const host = new URL(cleanM).hostname;
            push(`${cleanM}${rawUrl}`, `镜像(${host})`);
        } catch { /* skip invalid */ }
    }

    if (preferMirrorsFirst) {
        push(rawUrl, 'GitHub 直连');
    }

    return list;
}

/**
 * Compares two semver strings like `v2.4.0` vs `2.3.2`. Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
export function compareSemverTags(a, b) {
    const parse = (s) => {
        const m = String(s || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/i);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
    };
    const pa = parse(a);
    const pb = parse(b);
    if (!pa && !pb) return 0;
    if (!pa) return -1;
    if (!pb) return 1;
    for (let i = 0; i < 3; i++) {
        if (pa[i] !== pb[i]) return pa[i] - pb[i];
    }
    return 0;
}

/**
 * Extracts the latest `vX.Y.Z` tag from a jsDelivr `/v1/packages/gh/<owner>/<repo>` JSON response.
 */
export function parseLatestTagFromJsDelivr(payload) {
    const versions = Array.isArray(payload?.versions) ? payload.versions : [];
    const tags = versions
        .map((v) => (typeof v === 'string' ? v : v?.version))
        .filter((v) => typeof v === 'string' && /^v?\d+\.\d+\.\d+$/.test(v.trim()))
        .map((v) => (v.trim().startsWith('v') ? v.trim() : `v${v.trim()}`));
    if (tags.length === 0) return '';
    tags.sort((a, b) => compareSemverTags(b, a));
    return tags[0];
}

/**
 * Extracts latest commit info `{ sha, title, updated }` from a GitHub Atom feed (`commits/main.atom` or `releases.atom`).
 */
export function parseLatestAtomEntry(xmlText) {
    const text = String(xmlText || '');
    const entryMatch = text.match(/<entry>([\s\S]*?)<\/entry>/i);
    if (!entryMatch) return null;
    const block = entryMatch[1];
    const idMatch = block.match(/<id>([^<]+)<\/id>/i);
    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const updatedMatch = block.match(/<updated>([^<]+)<\/updated>/i);
    const linkMatch = block.match(/<link[^>]+href="([^"]+)"/i);

    const rawId = idMatch?.[1] || '';
    const commitMatch = rawId.match(/Commit\/([0-9a-f]{7,40})/i);
    const tagMatch = linkMatch?.[1]?.match(/\/releases\/tag\/([^/?#"]+)/i)
        || rawId.match(/Repository\/\d+\/(v\d+\.\d+\.\d+)/i);

    return {
        sha: commitMatch ? commitMatch[1].slice(0, 7) : null,
        tag: tagMatch ? decodeURIComponent(tagMatch[1]) : null,
        title: titleMatch ? titleMatch[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim() : '',
        updated: updatedMatch ? updatedMatch[1].trim() : null,
    };
}

/**
 * Verifies a downloaded buffer has a valid ZIP local file header (`PK\x03\x04` or `PK\x05\x06`).
 */
export function isValidZipBuffer(buf) {
    if (!buf || buf.length < 22) return false;
    return buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05) && (buf[3] === 0x04 || buf[3] === 0x06);
}

/**
 * Compares two package.json dependency objects to determine if npm dependencies changed.
 * @param {object|null} currentPkg
 * @param {object|null} incomingPkg
 * @returns {boolean}
 */
export function dependenciesChanged(currentPkg, incomingPkg) {
    if (!currentPkg || !incomingPkg) return false;
    const a = currentPkg.dependencies || {};
    const b = incomingPkg.dependencies || {};
    const keysA = Object.keys(a).sort();
    const keysB = Object.keys(b).sort();
    if (keysA.length !== keysB.length) return true;
    for (let i = 0; i < keysA.length; i++) {
        if (keysA[i] !== keysB[i] || a[keysA[i]] !== b[keysB[i]]) return true;
    }
    return false;
}

/**
 * Classifies a list of changed repository paths into update strategy.
 * @param {string[]} changedFiles
 * @param {object} [options]
 * @param {boolean} [options.depsChanged=false]
 * @returns {{ kind: 'frontend-only'|'needs-restart'|'full-package', needsRestart: boolean, requiresFullPackage: boolean, hasAndroidNativeChanges: boolean }}
 */
export function classifyChangedFiles(changedFiles, { depsChanged = false } = {}) {
    const files = Array.isArray(changedFiles) ? changedFiles : [];
    const hasAndroidNativeChanges = files.some((f) => f.startsWith('android/'));
    if (depsChanged) {
        return {
            kind: 'full-package',
            needsRestart: true,
            requiresFullPackage: true,
            hasAndroidNativeChanges,
        };
    }
    const touchesBackend = files.some((f) => (
        f.startsWith('src/')
        || f.startsWith('plugins/')
        || f.startsWith('default/')
        || f === 'server.js'
        || f === 'webpack.config.js'
        || f === 'prts-desktop-launcher.cjs'
    ));
    if (touchesBackend || files.length === 0) {
        return {
            kind: 'needs-restart',
            needsRestart: true,
            requiresFullPackage: false,
            hasAndroidNativeChanges,
        };
    }
    return {
        kind: 'frontend-only',
        needsRestart: false,
        requiresFullPackage: false,
        hasAndroidNativeChanges,
    };
}

/**
 * Detects whether stRoot is a live git working tree with git CLI available.
 * @param {string} stRoot
 * @returns {Promise<{ isGit: boolean, branch: string|null, commit: string|null, tag: string|null, dirty: boolean }>}
 */
export async function detectGitState(stRoot) {
    if (!fs.existsSync(path.join(stRoot, '.git'))) {
        return { isGit: false, branch: null, commit: null, tag: null, dirty: false };
    }
    try {
        const opts = { cwd: stRoot, timeout: 5000, windowsHide: true };
        const [revRes, branchRes, statusRes] = await Promise.all([
            execFileAsync('git', ['rev-parse', '--short', 'HEAD'], opts),
            execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], opts),
            execFileAsync('git', ['status', '--porcelain'], opts),
        ]);
        let tag = null;
        try {
            const tagRes = await execFileAsync('git', ['describe', '--tags', '--exact-match', 'HEAD'], opts);
            tag = tagRes.stdout.trim() || null;
        } catch {
            try {
                const descRes = await execFileAsync('git', ['describe', '--tags', '--abbrev=0'], opts);
                tag = descRes.stdout.trim() || null;
            } catch { /* no tags */ }
        }
        return {
            isGit: true,
            branch: branchRes.stdout.trim() || null,
            commit: revRes.stdout.trim() || null,
            tag,
            dirty: statusRes.stdout.trim().length > 0,
        };
    } catch {
        return { isGit: false, branch: null, commit: null, tag: null, dirty: false };
    }
}

export function readInstalledVersionMeta(stRoot, dataRoot) {
    const versionFile = path.join(dataRoot, '_prts-version.json');
    if (fs.existsSync(versionFile)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(versionFile, 'utf8'));
            if (parsed && typeof parsed === 'object') return parsed;
        } catch { /* ignore */ }
    }
    // Fallback: parse PRTS-SillyTavern-使用说明.md title version
    let fallbackTag = 'v2.2.2';
    try {
        const docPath = path.join(stRoot, 'PRTS-SillyTavern-使用说明.md');
        if (fs.existsSync(docPath)) {
            const head = fs.readFileSync(docPath, 'utf8').slice(0, 400);
            const m = head.match(/v(\d+\.\d+\.\d+)/i);
            if (m) fallbackTag = `v${m[1]}`;
        }
    } catch { /* ignore */ }
    return { tag: fallbackTag, commit: null, updatedAt: null };
}

export function writeInstalledVersionMeta(dataRoot, meta) {
    fs.mkdirSync(dataRoot, { recursive: true });
    fs.writeFileSync(path.join(dataRoot, '_prts-version.json'), JSON.stringify(meta, null, 2), 'utf8');
}

function pruneOldBackups(backupRoot, maxKeep = MAX_BACKUPS) {
    if (!fs.existsSync(backupRoot)) return;
    const dirs = fs.readdirSync(backupRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name.startsWith('snap_'))
        .map((d) => d.name)
        .sort();
    while (dirs.length > maxKeep) {
        const oldest = dirs.shift();
        try {
            fs.rmSync(path.join(backupRoot, oldest), { recursive: true, force: true });
        } catch { /* ignore */ }
    }
}

export function listBackups(dataRoot) {
    const backupRoot = path.join(dataRoot, '_prts-update-backup');
    if (!fs.existsSync(backupRoot)) return [];
    const list = [];
    for (const d of fs.readdirSync(backupRoot, { withFileTypes: true })) {
        if (!d.isDirectory() || !d.name.startsWith('snap_')) continue;
        const manifestPath = path.join(backupRoot, d.name, 'manifest.json');
        try {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            list.push({
                id: d.name,
                mode: manifest.mode || 'zip',
                createdAt: manifest.createdAt,
                previousVersion: manifest.previousVersion || 'unknown',
                targetVersion: manifest.targetVersion || 'unknown',
                fileCount: (manifest.overwritten?.length || 0) + (manifest.created?.length || 0),
            });
        } catch { /* ignore broken backup */ }
    }
    return list.sort((a, b) => String(b.id).localeCompare(String(a.id)));
}

/**
 * Applies a GitHub source zip buffer to stRoot using strict whitelist + snapshot backup.
 * Guarantees user data, config.yaml, runtime/, node_modules/, and third-party user extensions are untouched.
 * @param {object} params
 * @param {string} params.stRoot
 * @param {string} params.dataRoot
 * @param {Uint8Array|Buffer} params.zipBuffer
 * @param {string} params.targetVersion
 * @param {string} params.previousVersion
 * @returns {{ ok: boolean, backupId: string, changedFiles: string[], changeInfo: object }}
 */
export function applyZipUpdate({ stRoot, dataRoot, zipBuffer, targetVersion, previousVersion }) {
    const entries = unzipSync(zipBuffer instanceof Uint8Array ? zipBuffer : new Uint8Array(zipBuffer));

    // Check package.json dependencies diff first before mutating a single file!
    let incomingPkg = null;
    const candidateFiles = [];
    for (const [rawPath, content] of Object.entries(entries)) {
        const rel = normalizeZipEntryPath(rawPath);
        if (!rel) continue;
        if (rel === 'package.json') {
            try {
                incomingPkg = JSON.parse(Buffer.from(content).toString('utf8'));
            } catch { /* ignore */ }
            continue;
        }
        if (isAllowedHotUpdatePath(rel)) {
            candidateFiles.push({ rel, content });
        }
    }

    if (candidateFiles.length === 0) {
        throw new Error('更新包内未找到可安全热更新的程序文件');
    }

    let currentPkg = null;
    const currentPkgPath = path.join(stRoot, 'package.json');
    if (fs.existsSync(currentPkgPath)) {
        try { currentPkg = JSON.parse(fs.readFileSync(currentPkgPath, 'utf8')); } catch { /* ignore */ }
    }
    if (dependenciesChanged(currentPkg, incomingPkg)) {
        const err = new Error('新版本包含底层依赖（package.json）变更，为防启动崩溃已阻止热更新，请下载完整安装包升级');
        err.code = 'REQUIRES_FULL_PACKAGE';
        throw err;
    }

    // Filter down to files whose byte content actually changed so backup & disk I/O stay minimal
    const changed = [];
    for (const item of candidateFiles) {
        const dest = path.join(stRoot, item.rel);
        const incomingBuf = Buffer.from(item.content);
        let existed = false;
        let identical = false;
        if (fs.existsSync(dest)) {
            existed = true;
            try {
                const existingBuf = fs.readFileSync(dest);
                if (existingBuf.length === incomingBuf.length && existingBuf.equals(incomingBuf)) {
                    identical = true;
                }
            } catch { /* overwrite */ }
        }
        if (!identical) {
            changed.push({ rel: item.rel, dest, buf: incomingBuf, existed });
        }
    }

    const backupRoot = path.join(dataRoot, '_prts-update-backup');
    fs.mkdirSync(backupRoot, { recursive: true });
    const backupId = `snap_${Date.now()}`;
    const backupDir = path.join(backupRoot, backupId);
    const filesBackupDir = path.join(backupDir, 'files');
    fs.mkdirSync(filesBackupDir, { recursive: true });

    const overwritten = [];
    const created = [];

    try {
        for (const item of changed) {
            if (item.existed) {
                const bkTarget = path.join(filesBackupDir, item.rel);
                fs.mkdirSync(path.dirname(bkTarget), { recursive: true });
                fs.copyFileSync(item.dest, bkTarget);
                overwritten.push(item.rel);
            } else {
                created.push(item.rel);
            }
            fs.mkdirSync(path.dirname(item.dest), { recursive: true });
            fs.writeFileSync(item.dest, item.buf);
        }

        const manifest = {
            mode: 'zip',
            createdAt: new Date().toISOString(),
            previousVersion,
            targetVersion,
            overwritten,
            created,
        };
        fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
        pruneOldBackups(backupRoot, MAX_BACKUPS);
    } catch (err) {
        // Best-effort auto-rollback if partial write failed midway
        try {
            for (const rel of overwritten) {
                const bk = path.join(filesBackupDir, rel);
                if (fs.existsSync(bk)) fs.copyFileSync(bk, path.join(stRoot, rel));
            }
            for (const rel of created) {
                const target = path.join(stRoot, rel);
                if (fs.existsSync(target)) fs.unlinkSync(target);
            }
        } catch { /* ignore secondary error */ }
        throw err;
    }

    const changedFiles = changed.map((c) => c.rel);
    const changeInfo = classifyChangedFiles(changedFiles, { depsChanged: false });
    return { ok: true, backupId, changedFiles, changeInfo };
}

/**
 * Restores a zip or git backup snapshot.
 * @param {object} params
 * @param {string} params.stRoot
 * @param {string} params.dataRoot
 * @param {string} [params.backupId] Defaults to most recent snapshot
 * @returns {Promise<{ ok: boolean, mode: string, restoredVersion: string, restoredCount: number, needsRestart: boolean }>}
 */
export async function rollbackUpdate({ stRoot, dataRoot, backupId = null }) {
    const backups = listBackups(dataRoot);
    if (backups.length === 0) {
        throw new Error('暂无可回滚的历史更新快照');
    }
    const target = backupId ? backups.find((b) => b.id === backupId) : backups[0];
    if (!target) {
        throw new Error(`未找到指定快照: ${backupId}`);
    }

    const backupDir = path.join(dataRoot, '_prts-update-backup', target.id);
    const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));

    if (manifest.mode === 'git') {
        if (!manifest.previousCommit) throw new Error('Git 快照缺少目标提交号');
        const gitState = await detectGitState(stRoot);
        if (!gitState.isGit) throw new Error('当前目录不是 Git 仓库，无法执行 Git 回滚');
        if (gitState.dirty) throw new Error('检测到本地有未提交修改，为防数据丢失已取消 Git 回滚');
        await execFileAsync('git', ['reset', '--hard', manifest.previousCommit], { cwd: stRoot, timeout: 15000, windowsHide: true });
        writeInstalledVersionMeta(dataRoot, {
            tag: manifest.previousVersion,
            commit: manifest.previousCommit,
            updatedAt: new Date().toISOString(),
        });
        return {
            ok: true,
            mode: 'git',
            restoredVersion: manifest.previousVersion || manifest.previousCommit,
            restoredCount: 1,
            needsRestart: true,
        };
    }

    const filesBackupDir = path.join(backupDir, 'files');
    let count = 0;
    for (const rel of manifest.overwritten || []) {
        if (!isAllowedHotUpdatePath(rel)) continue;
        const src = path.join(filesBackupDir, rel);
        const dest = path.join(stRoot, rel);
        if (fs.existsSync(src)) {
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(src, dest);
            count++;
        }
    }
    for (const rel of manifest.created || []) {
        if (!isAllowedHotUpdatePath(rel)) continue;
        const dest = path.join(stRoot, rel);
        if (fs.existsSync(dest)) {
            fs.unlinkSync(dest);
            count++;
        }
    }

    writeInstalledVersionMeta(dataRoot, {
        tag: manifest.previousVersion,
        commit: null,
        updatedAt: new Date().toISOString(),
    });
    const allTouched = [...(manifest.overwritten || []), ...(manifest.created || [])];
    const changeInfo = classifyChangedFiles(allTouched);
    return {
        ok: true,
        mode: 'zip',
        restoredVersion: manifest.previousVersion || '上一版本',
        restoredCount: count,
        needsRestart: changeInfo.needsRestart,
    };
}
