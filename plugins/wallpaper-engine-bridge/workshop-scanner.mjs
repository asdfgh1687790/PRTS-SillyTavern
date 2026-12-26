import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const PATH_CACHE_TTL_MS = 60_000;
const WORKSHOP_CACHE_TTL_MS = 15_000;

let cachedRegistrySteamPath = undefined;
let cachedWePaths = { expiresAt: 0, value: null };
let workshopScanCache = { dir: '', activeId: null, expiresAt: 0, items: null };
let workshopScanInFlight = null;

function getSteamPathFromRegistry() {
    if (cachedRegistrySteamPath !== undefined) return cachedRegistrySteamPath;
    cachedRegistrySteamPath = null;
    if (process.platform !== 'win32') return null;
    try {
        const out = execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 3000,
        });
        const match = out.match(/SteamPath\s+REG_SZ\s+(.+)/i);
        if (match && match[1]) {
            const p = match[1].trim();
            if (p && fs.existsSync(p)) cachedRegistrySteamPath = path.resolve(p);
        }
    } catch {
        // ignore if Steam is not installed
    }
    return cachedRegistrySteamPath;
}

/**
 * Locate Wallpaper Engine install & Steam workshop 431960 directories.
 * Results are cached for 60s to avoid repeated sync disk & VDF reads on burst thumbnail requests.
 */
export function detectWallpaperEnginePaths(forceRefresh = false) {
    // Skip Windows Steam/registry scans entirely on Android or non-Windows hosts
    if (process.platform !== 'win32' || process.env.PRTS_ANDROID === '1') {
        return { weDir: null, workshopDir: null };
    }

    const now = Date.now();
    if (!forceRefresh && cachedWePaths.value && now < cachedWePaths.expiresAt) {
        return cachedWePaths.value;
    }

    const steamRoots = new Set();
    const regSteam = getSteamPathFromRegistry();
    if (regSteam) steamRoots.add(regSteam);

    const candidates = [
        'C:/Program Files (x86)/Steam',
        'C:/Program Files/Steam',
        'D:/Steam',
        'D:/SteamLibrary',
        'E:/Steam',
        'E:/SteamLibrary',
    ];
    for (const c of candidates) {
        if (fs.existsSync(c)) steamRoots.add(path.resolve(c));
    }

    let weDir = null;
    let workshopDir = null;

    for (const root of steamRoots) {
        const weCandidate = path.join(root, 'steamapps', 'common', 'wallpaper_engine');
        if (!weDir && fs.existsSync(weCandidate)) weDir = weCandidate;
        const wsCandidate = path.join(root, 'steamapps', 'workshop', 'content', '431960');
        if (!workshopDir && fs.existsSync(wsCandidate)) workshopDir = wsCandidate;
    }

    // Parse Steam libraryfolders.vdf to discover extra drives
    for (const root of [...steamRoots]) {
        const vdf = path.join(root, 'steamapps', 'libraryfolders.vdf');
        if (!fs.existsSync(vdf)) continue;
        try {
            const text = fs.readFileSync(vdf, 'utf8');
            for (const m of text.matchAll(/"path"\s+"([^"]+)"/g)) {
                const lib = m[1].replace(/\\\\/g, '\\');
                if (!weDir && fs.existsSync(path.join(lib, 'steamapps', 'common', 'wallpaper_engine'))) {
                    weDir = path.join(lib, 'steamapps', 'common', 'wallpaper_engine');
                }
                if (!workshopDir && fs.existsSync(path.join(lib, 'steamapps', 'workshop', 'content', '431960'))) {
                    workshopDir = path.join(lib, 'steamapps', 'workshop', 'content', '431960');
                }
            }
        } catch {
            // ignore
        }
    }

    const result = { weDir, workshopDir };
    cachedWePaths = { expiresAt: now + PATH_CACHE_TTL_MS, value: result };
    return result;
}

/**
 * Parse Wallpaper Engine config.json to find the currently selected monitor wallpaper id.
 */
export async function getActiveWallpaperIdAsync(weDir) {
    if (!weDir) return null;
    const cfgPath = path.join(weDir, 'config.json');
    try {
        const raw = await fs.promises.readFile(cfgPath, 'utf8');
        const cfg = JSON.parse(raw);
        for (const [k, v] of Object.entries(cfg)) {
            if (k.startsWith('?')) continue;
            const mon = v?.general?.wallpaperconfig?.selectedwallpapers;
            if (!mon || typeof mon !== 'object') continue;
            const first = mon.Monitor0 || Object.values(mon)[0];
            const file = first?.file;
            if (typeof file === 'string') {
                const match = file.replace(/\\/g, '/').match(/\/431960\/(\d+)\//);
                if (match) return match[1];
            }
        }
    } catch {
        // ignore missing or unreadable config
    }
    return null;
}

/**
 * Classify and sort a single workshop directory's metadata. Pure helper for easy unit testing.
 */
export function buildWorkshopItem({ id, proj, files, activeId }) {
    const fileSet = new Set(files);
    const videoFile = (proj.file && /\.(mp4|webm)$/i.test(proj.file) && fileSet.has(proj.file))
        ? proj.file
        : files.find(f => /\.(mp4|webm)$/i.test(f));
    const pkgFile = files.find(f => f.endsWith('.pkg'));
    const previewFile = (proj.preview && fileSet.has(proj.preview))
        ? proj.preview
        : files.find(f => /^preview\.(jpg|jpeg|png|gif|webp)$/i.test(f));
    const staticImgFile = files.find(f => /\.(png|jpg|jpeg|webp)$/i.test(f) && !/^preview\./i.test(f));

    let kind = 'other';
    if (videoFile) kind = 'video';
    else if (pkgFile) kind = 'scene';
    else if (staticImgFile || previewFile) kind = 'image';
    else return null;

    const title = String(proj.title || `壁纸 ${id}`).trim();
    const isArknights = /明日方舟|arknights|空弦|克洛丝|夕|archetto|kroos|dusk|阿米娅|拉特兰|巫异盛宴|何忆卫/i.test(
        title + ' ' + JSON.stringify(proj.tags || []),
    );

    return {
        id,
        title,
        kind,
        isArknights,
        isActive: id === activeId,
        videoFile: videoFile || null,
        hasPkg: Boolean(pkgFile),
        previewUrl: previewFile ? `/api/plugins/wallpaper-engine-bridge/preview/${id}?v=2` : null,
        mediaUrl: kind === 'video'
            ? `/api/plugins/wallpaper-engine-bridge/video/${id}`
            : `/api/plugins/wallpaper-engine-bridge/hd/${id}?v=1080`,
        posterUrl: `/api/plugins/wallpaper-engine-bridge/hd/${id}?v=1080`,
    };
}

export function sortWorkshopItems(items) {
    return items.sort((a, b) => {
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
        if (a.isArknights !== b.isArknights) return a.isArknights ? -1 : 1;
        if ((a.kind === 'video') !== (b.kind === 'video')) return a.kind === 'video' ? -1 : 1;
        return a.title.localeCompare(b.title, 'zh-CN');
    });
}

/**
 * Asynchronously scan the Steam Workshop 431960 folder with bounded concurrency and 15s TTL caching.
 */
export async function scanWorkshopAsync(workshopDir, activeId, forceRefresh = false) {
    if (!workshopDir) return [];
    const now = Date.now();
    if (
        !forceRefresh
        && workshopScanCache.items
        && workshopScanCache.dir === workshopDir
        && workshopScanCache.activeId === activeId
        && now < workshopScanCache.expiresAt
    ) {
        return workshopScanCache.items;
    }
    if (workshopScanInFlight) {
        return workshopScanInFlight;
    }

    workshopScanInFlight = (async () => {
        let entries;
        try {
            entries = await fs.promises.readdir(workshopDir, { withFileTypes: true });
        } catch {
            return [];
        }

        const dirIds = entries.filter(e => e.isDirectory() && /^\d+$/.test(e.name)).map(e => e.name);
        const items = [];
        let cursor = 0;
        const concurrency = 8;

        const worker = async () => {
            while (cursor < dirIds.length) {
                const id = dirIds[cursor++];
                const dir = path.join(workshopDir, id);
                const pjPath = path.join(dir, 'project.json');
                let proj;
                try {
                    proj = JSON.parse(await fs.promises.readFile(pjPath, 'utf8'));
                } catch {
                    continue;
                }
                let files;
                try {
                    files = await fs.promises.readdir(dir);
                } catch {
                    continue;
                }
                const item = buildWorkshopItem({ id, proj, files, activeId });
                if (item) items.push(item);
            }
        };

        await Promise.all(Array.from({ length: Math.min(concurrency, dirIds.length) }, () => worker()));
        sortWorkshopItems(items);

        workshopScanCache = {
            dir: workshopDir,
            activeId,
            expiresAt: Date.now() + WORKSHOP_CACHE_TTL_MS,
            items,
        };
        return items;
    })();

    try {
        return await workshopScanInFlight;
    } finally {
        workshopScanInFlight = null;
    }
}
