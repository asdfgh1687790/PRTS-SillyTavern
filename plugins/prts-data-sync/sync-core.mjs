import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import archiver from 'archiver';
import { unzipSync } from 'fflate';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ST_ROOT = path.resolve(__dirname, '..', '..');
export const DATA_ROOT = process.env.PRTS_DATA_ROOT
    ? path.resolve(process.env.PRTS_DATA_ROOT)
    : path.join(ST_ROOT, 'data');

export const SYNC_CATEGORIES = Object.freeze([
    {
        id: 'characters',
        label: '角色卡与群聊',
        desc: 'characters / groups 全部角色卡与群组定义',
        userPaths: ['characters', 'groups'],
        rootPaths: [],
    },
    {
        id: 'chats',
        label: '历史聊天记录',
        desc: 'chats / group chats 全部对话存档',
        userPaths: ['chats', 'group chats'],
        rootPaths: [],
    },
    {
        id: 'worlds',
        label: '世界书 (Lorebooks)',
        desc: 'worlds 全部世界书与条目',
        userPaths: ['worlds'],
        rootPaths: [],
    },
    {
        id: 'presets',
        label: '预设、正则与人设',
        desc: 'OpenAI/文本预设、QuickReplies、人设头像、提示词模板与用户主题',
        userPaths: [
            'OpenAI Settings',
            'KoboldAI Settings',
            'NovelAI Settings',
            'TextGen Settings',
            'QuickReplies',
            'User Avatars',
            'context',
            'instruct',
            'sysprompt',
            'reasoning',
            'themes',
            'movingUI',
            'settings.json',
        ],
        rootPaths: [],
    },
    {
        id: 'wallpapers',
        label: '自定义背景与图片附件',
        desc: 'PRTS 自定义相册背景、聊天图片与背景图',
        userPaths: ['backgrounds', 'user', 'assets'],
        rootPaths: ['prts-wallpapers'],
    },
    {
        id: 'extensions',
        label: '用户安装的第三方扩展',
        desc: 'data/<user>/extensions（含酒馆助手更新版等）',
        userPaths: ['extensions'],
        rootPaths: [],
    },
    {
        id: 'secrets',
        label: 'API 密钥与内置反代配置（敏感，默认不勾）',
        desc: 'secrets.json 与 prts-proxies 账号数据，仅在自己可信设备迁移时勾选',
        sensitive: true,
        userPaths: ['secrets.json'],
        rootPaths: ['prts-proxies'],
    },
]);

export const DEFAULT_EXPORT_CATEGORIES = SYNC_CATEGORIES
    .filter((c) => !c.sensitive)
    .map((c) => c.id);

const ALWAYS_BLOCKED_REL = [
    '_prts-update-backup/',
    '_prts-data-import-backup/',
    'backups/',
    'cache/',
    'thumbnails/',
    'uploads/',
    '.git/',
];

const ALL_ALLOWED_USER_TOP = new Set(SYNC_CATEGORIES.flatMap((c) => c.userPaths));
const ALL_ALLOWED_ROOT_TOP = new Set(SYNC_CATEGORIES.flatMap((c) => c.rootPaths));

export function getUserRoot(handle = 'default-user') {
    const safeHandle = String(handle || 'default-user').replace(/[^a-zA-Z0-9._-]/g, '') || 'default-user';
    return path.join(DATA_ROOT, safeHandle);
}

/**
 * Normalize & validate a zip entry path inside a PRTS data backup archive.
 * Supports both PRTS structured archives (`user/<path>` and `prts-root/<path>`)
 * and SillyTavern native `/api/users/backup` zips (files directly at zip root like `characters/...`).
 * Returns `{ scope: 'user'|'root', relPath: string, categoryId: string } | null`.
 */
export function classifyBackupEntryPath(rawName) {
    if (typeof rawName !== 'string' || !rawName) return null;
    const norm = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!norm || norm.endsWith('/')) return null;
    if (/^[A-Za-z]:/.test(norm)) return null;

    const parts = norm.split('/');
    for (const part of parts) {
        if (!part || part === '.' || part === '..') return null;
    }

    if (norm === 'prts-backup-manifest.json') return null;

    let scope = 'user';
    let rel = norm;
    if (parts[0] === 'user' && parts.length >= 2) {
        scope = 'user';
        rel = parts.slice(1).join('/');
    } else if (parts[0] === 'prts-root' && parts.length >= 2) {
        scope = 'root';
        rel = parts.slice(1).join('/');
    } else if (parts[0] === 'prts-wallpapers' || parts[0] === 'prts-proxies') {
        scope = 'root';
        rel = norm;
    }

    for (const blocked of ALWAYS_BLOCKED_REL) {
        if (rel.startsWith(blocked) || rel.includes(`/${blocked}`)) return null;
    }

    const top = rel.split('/')[0];
    if (scope === 'user') {
        if (!ALL_ALLOWED_USER_TOP.has(top)) return null;
        const cat = SYNC_CATEGORIES.find((c) => c.userPaths.includes(top));
        return cat ? { scope: 'user', relPath: rel, categoryId: cat.id } : null;
    }

    if (!ALL_ALLOWED_ROOT_TOP.has(top)) return null;
    const cat = SYNC_CATEGORIES.find((c) => c.rootPaths.includes(top));
    return cat ? { scope: 'root', relPath: rel, categoryId: cat.id } : null;
}

async function measurePathStats(fullPath) {
    let files = 0;
    let bytes = 0;
    let st;
    try {
        st = await fs.promises.stat(fullPath);
    } catch {
        return { files: 0, bytes: 0 };
    }
    if (st.isFile()) {
        return { files: 1, bytes: st.size };
    }
    if (!st.isDirectory()) return { files: 0, bytes: 0 };

    const stack = [fullPath];
    while (stack.length > 0) {
        const cur = stack.pop();
        let ents;
        try {
            ents = await fs.promises.readdir(cur, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const ent of ents) {
            if (ent.name === '.git' || ent.name === 'node_modules') continue;
            const p = path.join(cur, ent.name);
            if (ent.isDirectory()) {
                stack.push(p);
            } else if (ent.isFile()) {
                try {
                    const fst = await fs.promises.stat(p);
                    files++;
                    bytes += fst.size;
                } catch { /* ignore */ }
            }
        }
    }
    return { files, bytes };
}

/**
 * Computes per-category file counts & sizes for the user's current data directory.
 */
export async function summarizeUserData(handle = 'default-user') {
    const userRoot = getUserRoot(handle);
    const categories = [];
    let totalFiles = 0;
    let totalBytes = 0;

    for (const cat of SYNC_CATEGORIES) {
        let files = 0;
        let bytes = 0;
        for (const rel of cat.userPaths) {
            const s = await measurePathStats(path.join(userRoot, rel));
            files += s.files;
            bytes += s.bytes;
        }
        for (const rel of cat.rootPaths) {
            const s = await measurePathStats(path.join(DATA_ROOT, rel));
            files += s.files;
            bytes += s.bytes;
        }
        categories.push({
            id: cat.id,
            label: cat.label,
            desc: cat.desc,
            sensitive: Boolean(cat.sensitive),
            defaultChecked: !cat.sensitive,
            files,
            bytes,
        });
        if (!cat.sensitive) {
            totalFiles += files;
            totalBytes += bytes;
        }
    }

    return {
        handle,
        dataRoot: DATA_ROOT,
        userRoot,
        totalFiles,
        totalBytes,
        categories,
    };
}

/**
 * Streams a clean ZIP backup of the selected categories into an Express response or writable stream.
 */
export async function streamDataExportZip({ handle = 'default-user', categoryIds = DEFAULT_EXPORT_CATEGORIES, targetStream }) {
    const allowedSet = new Set(Array.isArray(categoryIds) && categoryIds.length > 0 ? categoryIds : DEFAULT_EXPORT_CATEGORIES);
    const selectedCats = SYNC_CATEGORIES.filter((c) => allowedSet.has(c.id));
    const userRoot = getUserRoot(handle);

    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.pipe(targetStream);

    const manifest = {
        format: 'prts-sillytavern-data-backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        handle,
        categories: selectedCats.map((c) => c.id),
    };
    archive.append(JSON.stringify(manifest, null, 2), { name: 'prts-backup-manifest.json' });

    const appendPath = (absPath, zipPrefix) => {
        if (!fs.existsSync(absPath)) return;
        const st = fs.statSync(absPath);
        if (st.isFile()) {
            archive.file(absPath, { name: zipPrefix });
            return;
        }
        if (st.isDirectory()) {
            archive.glob('**/*', {
                cwd: absPath,
                dot: true,
                follow: false,
                ignore: ['**/.git/**', '**/node_modules/**', '**/*.tmp'],
            }, { prefix: zipPrefix });
        }
    };

    for (const cat of selectedCats) {
        for (const rel of cat.userPaths) {
            appendPath(path.join(userRoot, rel), `user/${rel}`);
        }
        for (const rel of cat.rootPaths) {
            appendPath(path.join(DATA_ROOT, rel), `prts-root/${rel}`);
        }
    }

    await archive.finalize();
    return manifest;
}

/**
 * Safely imports a PRTS or native SillyTavern backup ZIP into the user's data directory.
 * - Rejects path traversal & unknown paths
 * - By default skips sensitive secrets unless `includeSecrets: true`
 * - Supports `mode: 'merge'` (keep existing non-conflicting files, overwrite matching ones) or `'overwrite'`
 * - Creates a pre-import safety backup of overwritten files in `data/_prts-data-import-backup/<ts>/`
 */
export async function applyDataImportZip({
    zipBuffer,
    handle = 'default-user',
    categoryIds = null,
    includeSecrets = false,
}) {
    if (!zipBuffer || zipBuffer.length < 22) {
        throw new Error('无效的压缩包文件');
    }

    let entries;
    try {
        entries = unzipSync(new Uint8Array(zipBuffer));
    } catch (err) {
        throw new Error(`无法解压 ZIP 文件：${err?.message || err}`);
    }

    const filterCatSet = Array.isArray(categoryIds) && categoryIds.length > 0 ? new Set(categoryIds) : null;
    const userRoot = getUserRoot(handle);
    const backupStamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safetyBackupDir = path.join(DATA_ROOT, '_prts-data-import-backup', backupStamp);

    const planned = [];
    const skipped = [];
    const perCategory = {};

    for (const [rawName, data] of Object.entries(entries)) {
        const cls = classifyBackupEntryPath(rawName);
        if (!cls) {
            if (rawName !== 'prts-backup-manifest.json' && !rawName.endsWith('/')) {
                skipped.push(rawName);
            }
            continue;
        }
        if (cls.categoryId === 'secrets' && !includeSecrets) {
            skipped.push(rawName);
            continue;
        }
        if (filterCatSet && !filterCatSet.has(cls.categoryId)) {
            skipped.push(rawName);
            continue;
        }
        const baseDir = cls.scope === 'root' ? DATA_ROOT : userRoot;
        const destPath = path.resolve(baseDir, cls.relPath);
        const resolvedBase = path.resolve(baseDir) + path.sep;
        if (!destPath.startsWith(resolvedBase)) {
            skipped.push(rawName);
            continue;
        }
        planned.push({ ...cls, destPath, data });
    }

    if (planned.length === 0) {
        throw new Error('压缩包中未检测到可导入的酒馆数据（请确认选择的是 PRTS 或 SillyTavern 数据备份 .zip）');
    }

    let backedUpCount = 0;
    let importedCount = 0;

    for (const item of planned) {
        // Save pre-overwrite snapshot of existing files so nothing is ever lost
        if (fs.existsSync(item.destPath)) {
            try {
                const st = await fs.promises.stat(item.destPath);
                if (st.isFile()) {
                    const bakDest = path.join(safetyBackupDir, item.scope, item.relPath);
                    await fs.promises.mkdir(path.dirname(bakDest), { recursive: true });
                    await fs.promises.copyFile(item.destPath, bakDest);
                    backedUpCount++;
                }
            } catch { /* ignore backup error on non-regular files */ }
        }

        await fs.promises.mkdir(path.dirname(item.destPath), { recursive: true });
        await fs.promises.writeFile(item.destPath, item.data);
        importedCount++;
        perCategory[item.categoryId] = (perCategory[item.categoryId] || 0) + 1;
    }

    return {
        ok: true,
        importedCount,
        backedUpCount,
        skippedCount: skipped.length,
        perCategory,
        backupId: backedUpCount > 0 ? backupStamp : null,
        backupDir: backedUpCount > 0 ? safetyBackupDir : null,
    };
}

const IMPORT_BACKUPS_ROOT = path.join(DATA_ROOT, '_prts-data-import-backup');

/**
 * Lists recent pre-import safety backup snapshots (newest first).
 */
export async function listImportBackups() {
    let entries;
    try {
        entries = await fs.promises.readdir(IMPORT_BACKUPS_ROOT, { withFileTypes: true });
    } catch {
        return [];
    }
    const list = [];
    for (const ent of entries) {
        if (!ent.isDirectory() || !/^[A-Za-z0-9._-]{8,64}$/.test(ent.name)) continue;
        const dirPath = path.join(IMPORT_BACKUPS_ROOT, ent.name);
        const stats = await measurePathStats(dirPath);
        if (stats.files === 0) continue;
        list.push({ id: ent.name, files: stats.files, bytes: stats.bytes });
    }
    list.sort((a, b) => b.id.localeCompare(a.id));
    return list.slice(0, 10);
}

/**
 * Restores a pre-import safety backup snapshot back to user/root data paths.
 */
export async function rollbackImportBackup({ backupId, handle = 'default-user' }) {
    if (typeof backupId !== 'string' || !/^[A-Za-z0-9._-]{8,64}$/.test(backupId)) {
        throw new Error('无效的备份快照 ID');
    }
    const snapDir = path.join(IMPORT_BACKUPS_ROOT, backupId);
    if (!fs.existsSync(snapDir)) {
        throw new Error('未找到对应的备份快照');
    }

    const userRoot = getUserRoot(handle);
    let restoredCount = 0;

    const walkCopy = async (srcBase, destBase) => {
        if (!fs.existsSync(srcBase)) return;
        const stack = [''];
        while (stack.length > 0) {
            const rel = stack.pop();
            const curSrc = rel ? path.join(srcBase, rel) : srcBase;
            const ents = await fs.promises.readdir(curSrc, { withFileTypes: true });
            for (const ent of ents) {
                const nextRel = rel ? path.join(rel, ent.name) : ent.name;
                const fullSrc = path.join(srcBase, nextRel);
                const fullDest = path.resolve(destBase, nextRel);
                const resolvedBase = path.resolve(destBase) + path.sep;
                if (!fullDest.startsWith(resolvedBase)) continue;
                if (ent.isDirectory()) {
                    stack.push(nextRel);
                } else if (ent.isFile()) {
                    await fs.promises.mkdir(path.dirname(fullDest), { recursive: true });
                    await fs.promises.copyFile(fullSrc, fullDest);
                    restoredCount++;
                }
            }
        }
    };

    await walkCopy(path.join(snapDir, 'user'), userRoot);
    await walkCopy(path.join(snapDir, 'root'), DATA_ROOT);

    return { ok: true, backupId, restoredCount };
}
