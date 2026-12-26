import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ST_ROOT, getJimp, runWithJimpLimit } from './pkg-extractor.mjs';

const DATA_ROOT = process.env.PRTS_DATA_ROOT
    ? path.resolve(process.env.PRTS_DATA_ROOT)
    : path.join(ST_ROOT, 'data');

export const CUSTOM_WALLPAPERS_DIR = path.join(DATA_ROOT, 'prts-wallpapers');
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const MAX_WALLPAPER_DIM = 1440;
const THUMB_WIDTH = 360;

export function isAndroidRuntime() {
    return process.env.PRTS_ANDROID === '1';
}

export function isValidCustomWallpaperId(id) {
    return typeof id === 'string' && /^custom_[a-zA-Z0-9_-]{4,64}$/.test(id);
}

export function getCustomWallpaperPaths(id) {
    if (!isValidCustomWallpaperId(id)) return null;
    return {
        imagePath: path.join(CUSTOM_WALLPAPERS_DIR, `${id}.webp`),
        thumbPath: path.join(CUSTOM_WALLPAPERS_DIR, `${id}_thumb.webp`),
        metaPath: path.join(CUSTOM_WALLPAPERS_DIR, `${id}.json`),
    };
}

export async function listCustomWallpapersAsync() {
    let entries;
    try {
        entries = await fs.promises.readdir(CUSTOM_WALLPAPERS_DIR, { withFileTypes: true });
    } catch {
        return [];
    }

    const items = [];
    for (const ent of entries) {
        if (!ent.isFile() || !ent.name.endsWith('.webp') || ent.name.endsWith('_thumb.webp')) continue;
        const id = ent.name.slice(0, -'.webp'.length);
        if (!isValidCustomWallpaperId(id)) continue;

        let title = '自定义背景';
        let createdAt = 0;
        let width = 0;
        let height = 0;
        try {
            const meta = JSON.parse(await fs.promises.readFile(path.join(CUSTOM_WALLPAPERS_DIR, `${id}.json`), 'utf8'));
            if (meta?.title) title = String(meta.title).trim().slice(0, 60);
            if (meta?.createdAt) createdAt = Number(meta.createdAt) || 0;
            if (meta?.width) width = Number(meta.width) || 0;
            if (meta?.height) height = Number(meta.height) || 0;
        } catch {
            try {
                const st = await fs.promises.stat(path.join(CUSTOM_WALLPAPERS_DIR, ent.name));
                createdAt = st.mtimeMs;
            } catch { /* ignore */ }
        }

        const mediaUrl = `/api/plugins/wallpaper-engine-bridge/custom/${id}`;
        const previewUrl = `/api/plugins/wallpaper-engine-bridge/custom-thumb/${id}`;
        items.push({
            id,
            title,
            kind: 'image',
            source: 'custom',
            isArknights: true,
            isActive: false,
            videoFile: null,
            hasPkg: false,
            previewUrl,
            mediaUrl,
            posterUrl: mediaUrl,
            portraitUrl: mediaUrl,
            landscapeUrl: mediaUrl,
            width,
            height,
            createdAt,
        });
    }

    items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return items;
}

/**
 * Accepts a user-uploaded image (base64 or data URL from phone gallery / PC),
 * resizes longest edge to <= 1440px and saves crisp WebP + 360px thumbnail under data/prts-wallpapers/.
 */
export async function saveCustomWallpaper({ dataBase64, dataUrl, filename = '', title = '' }) {
    const rawStr = typeof dataBase64 === 'string' && dataBase64.trim()
        ? dataBase64.trim()
        : (typeof dataUrl === 'string' ? dataUrl.replace(/^data:[^;]+;base64,/, '').trim() : '');
    if (!rawStr) {
        throw new Error('未收到图片数据');
    }

    const buf = Buffer.from(rawStr, 'base64');
    if (buf.length < 32) {
        throw new Error('图片数据无效或已损坏');
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
        throw new Error('图片过大（最大支持 15 MB）');
    }

    const baseName = String(title || filename || '')
        .replace(/\.[^.]+$/, '')
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, 48);
    const finalTitle = baseName || `自定义背景 ${new Date().toLocaleDateString('zh-CN')}`;
    const id = `custom_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const paths = getCustomWallpaperPaths(id);

    await fs.promises.mkdir(CUSTOM_WALLPAPERS_DIR, { recursive: true });

    const { width, height } = await runWithJimpLimit(async () => {
        const Jimp = await getJimp();
        const img = await Jimp.fromBuffer(buf);
        const origW = img.bitmap.width;
        const origH = img.bitmap.height;
        if (origW <= 0 || origH <= 0) {
            throw new Error('无法解析图片尺寸');
        }

        if (origW > MAX_WALLPAPER_DIM || origH > MAX_WALLPAPER_DIM) {
            if (origW >= origH) img.resize({ w: MAX_WALLPAPER_DIM });
            else img.resize({ h: MAX_WALLPAPER_DIM });
        }

        const outW = img.bitmap.width;
        const outH = img.bitmap.height;
        const mainWebp = await img.getBuffer('image/webp', { quality: 86 });
        await fs.promises.writeFile(paths.imagePath, mainWebp);

        const thumbImg = img.clone();
        if (thumbImg.bitmap.width > THUMB_WIDTH) {
            thumbImg.resize({ w: THUMB_WIDTH });
        }
        const thumbWebp = await thumbImg.getBuffer('image/webp', { quality: 76 });
        await fs.promises.writeFile(paths.thumbPath, thumbWebp);

        return { width: outW, height: outH };
    });

    const createdAt = Date.now();
    await fs.promises.writeFile(
        paths.metaPath,
        JSON.stringify({ id, title: finalTitle, width, height, createdAt }, null, 2),
        'utf8',
    );

    const mediaUrl = `/api/plugins/wallpaper-engine-bridge/custom/${id}`;
    const previewUrl = `/api/plugins/wallpaper-engine-bridge/custom-thumb/${id}`;
    return {
        id,
        title: finalTitle,
        kind: 'image',
        source: 'custom',
        isArknights: true,
        isActive: false,
        videoFile: null,
        hasPkg: false,
        previewUrl,
        mediaUrl,
        posterUrl: mediaUrl,
        portraitUrl: mediaUrl,
        landscapeUrl: mediaUrl,
        width,
        height,
        createdAt,
    };
}

export async function deleteCustomWallpaper(id) {
    const paths = getCustomWallpaperPaths(id);
    if (!paths) throw new Error('无效的壁纸 ID');
    let removed = false;
    for (const p of [paths.imagePath, paths.thumbPath, paths.metaPath]) {
        try {
            await fs.promises.unlink(p);
            removed = true;
        } catch (err) {
            if (err?.code !== 'ENOENT') throw err;
        }
    }
    return removed;
}
