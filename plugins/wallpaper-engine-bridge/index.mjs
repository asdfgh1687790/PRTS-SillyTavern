import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import {
    detectWallpaperEnginePaths,
    getActiveWallpaperIdAsync,
    scanWorkshopAsync,
} from './workshop-scanner.mjs';
import {
    ensureHdImage,
    ensurePreviewThumb,
} from './pkg-extractor.mjs';
import {
    deleteCustomWallpaper,
    getCustomWallpaperPaths,
    isAndroidRuntime,
    listCustomWallpapersAsync,
    saveCustomWallpaper,
} from './custom-gallery.mjs';

export const info = {
    id: 'wallpaper-engine-bridge',
    name: 'Wallpaper Engine & Mobile Gallery Bridge',
    description: 'Links local Wallpaper Engine workshop library (PC) + built-in Arknights HD gallery and custom photo uploads (Android & PC).',
};

async function findWorkshopDirForId(id) {
    if (!/^\d+$/.test(id)) return { errorStatus: 400 };
    const { workshopDir } = detectWallpaperEnginePaths();
    if (!workshopDir) return { errorStatus: 404 };
    const dir = path.join(workshopDir, id);
    try {
        const files = await fs.promises.readdir(dir);
        return { workshopDir, dir, files };
    } catch {
        return { errorStatus: 404 };
    }
}

export async function init(router) {
    const r = express.Router();
    const jsonSmall = express.json({ limit: '64kb' });
    const jsonUpload = express.json({ limit: '22mb' });

    // List all available wallpapers: custom uploads + Steam workshop (PC) + built-in Arknights gallery
    r.get('/library', async (req, res) => {
        try {
            const isAndroid = isAndroidRuntime();
            const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
            const { weDir, workshopDir } = isAndroid
                ? { weDir: null, workshopDir: null }
                : detectWallpaperEnginePaths(forceRefresh);

            const [customItems, workshopResult] = await Promise.all([
                listCustomWallpapersAsync(),
                workshopDir
                    ? (async () => {
                        const activeId = await getActiveWallpaperIdAsync(weDir);
                        const items = (await scanWorkshopAsync(workshopDir, activeId, forceRefresh))
                            .map((it) => ({ ...it, source: 'workshop' }));
                        return { activeId, items };
                    })()
                    : Promise.resolve({ activeId: null, items: [] }),
            ]);

            const items = [...customItems, ...workshopResult.items];

            res.json({
                available: true,
                hasWorkshop: Boolean(workshopDir && workshopResult.items.length > 0),
                isAndroid,
                weDir,
                workshopDir,
                activeId: workshopResult.activeId,
                count: items.length,
                customCount: customItems.length,
                workshopCount: workshopResult.items.length,
                items,
            });
        } catch (err) {
            res.status(500).json({ available: false, error: err?.message || '壁纸库加载失败' });
        }
    });

    // Upload a custom wallpaper from phone photo gallery or desktop file picker
    r.post('/custom/upload', jsonUpload, async (req, res) => {
        try {
            const item = await saveCustomWallpaper({
                dataBase64: req.body?.dataBase64,
                dataUrl: req.body?.dataUrl,
                filename: req.body?.filename,
                title: req.body?.title,
            });
            res.json({ ok: true, item });
        } catch (err) {
            res.status(400).json({ ok: false, error: err?.message || '上传壁纸失败' });
        }
    });

    // Delete a user-uploaded custom wallpaper
    r.delete('/custom/:id', async (req, res) => {
        try {
            const removed = await deleteCustomWallpaper(String(req.params.id || ''));
            res.json({ ok: true, removed });
        } catch (err) {
            res.status(400).json({ ok: false, error: err?.message || '删除壁纸失败' });
        }
    });

    // Serve user-uploaded custom wallpaper full HD WebP
    r.get('/custom/:id', async (req, res) => {
        const paths = getCustomWallpaperPaths(String(req.params.id || ''));
        if (!paths) return res.status(400).end();
        try {
            await fs.promises.access(paths.imagePath);
            res.setHeader('Cache-Control', 'public, max-age=604800');
            return res.sendFile(paths.imagePath);
        } catch {
            return res.status(404).end();
        }
    });

    // Serve lightweight 360px thumbnail for user-uploaded custom wallpaper
    r.get('/custom-thumb/:id', async (req, res) => {
        const paths = getCustomWallpaperPaths(String(req.params.id || ''));
        if (!paths) return res.status(400).end();
        try {
            await fs.promises.access(paths.thumbPath);
            res.setHeader('Cache-Control', 'public, max-age=604800');
            return res.sendFile(paths.thumbPath);
        } catch {
            try {
                await fs.promises.access(paths.imagePath);
                res.setHeader('Cache-Control', 'public, max-age=604800');
                return res.sendFile(paths.imagePath);
            } catch {
                return res.status(404).end();
            }
        }
    });

    // Return lightweight static WebP thumbnail preview for PC workshop picker grid
    r.get('/preview/:id', async (req, res) => {
        const id = String(req.params.id || '');
        const found = await findWorkshopDirForId(id);
        if (found.errorStatus) return res.status(found.errorStatus).end();

        const preview = found.files.find(f => /^preview\.(jpg|jpeg|png|gif|webp)$/i.test(f));
        if (!preview) return res.status(404).end();

        const srcPath = path.join(found.dir, preview);
        try {
            const { filePath, isCachedThumb } = await ensurePreviewThumb(id, srcPath);
            res.setHeader('Cache-Control', isCachedThumb ? 'public, max-age=604800' : 'public, max-age=86400');
            return res.sendFile(filePath);
        } catch {
            res.setHeader('Cache-Control', 'public, max-age=86400');
            return res.sendFile(srcPath);
        }
    });

    // Return crisp 1080p HD extracted/composited WebP image for any PC workshop item
    r.get('/hd/:id', async (req, res) => {
        const id = String(req.params.id || '');
        const found = await findWorkshopDirForId(id);
        if (found.errorStatus) return res.status(found.errorStatus).end();

        try {
            const filePath = await ensureHdImage(found.workshopDir, id);
            if (!filePath) return res.status(404).end();
            await fs.promises.access(filePath);
            res.setHeader('Cache-Control', 'public, max-age=604800');
            res.sendFile(filePath);
        } catch (err) {
            if (err?.code === 'ENOENT') return res.status(404).end();
            res.status(500).json({ error: err.message });
        }
    });

    // Stream native MP4/WebM video wallpaper with HTTP Range support
    r.get('/video/:id', async (req, res) => {
        const id = String(req.params.id || '');
        const found = await findWorkshopDirForId(id);
        if (found.errorStatus) return res.status(found.errorStatus).end();

        const videoFile = found.files.find(f => /\.(mp4|webm)$/i.test(f));
        if (!videoFile) return res.status(404).end();

        const fullPath = path.join(found.dir, videoFile);
        let stat;
        try {
            stat = await fs.promises.stat(fullPath);
        } catch {
            return res.status(404).end();
        }

        const fileSize = stat.size;
        const mime = videoFile.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4';
        const range = req.headers.range;

        if (range) {
            const parts = range.replace(/bytes=/, '').split('-');
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : Math.min(start + 2 * 1024 * 1024, fileSize - 1);
            if (Number.isNaN(start) || start < 0 || start >= fileSize || end < start) {
                return res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
            }
            const clampedEnd = Math.min(end, fileSize - 1);
            const chunkSize = (clampedEnd - start) + 1;
            res.writeHead(206, {
                'Content-Range': `bytes ${start}-${clampedEnd}/${fileSize}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': chunkSize,
                'Content-Type': mime,
                'Cache-Control': 'public, max-age=86400',
            });
            fs.createReadStream(fullPath, { start, end: clampedEnd }).pipe(res);
        } else {
            res.writeHead(200, {
                'Content-Length': fileSize,
                'Content-Type': mime,
                'Accept-Ranges': 'bytes',
                'Cache-Control': 'public, max-age=86400',
            });
            fs.createReadStream(fullPath).pipe(res);
        }
    });

    // Optional: Ask Wallpaper Engine desktop app to switch to the same wallpaper (two-way sync, Windows only)
    r.post('/apply-desktop', jsonSmall, (req, res) => {
        const id = String(req.body?.id || '');
        if (!/^\d+$/.test(id)) return res.status(400).json({ error: 'Invalid id' });
        const { weDir, workshopDir } = detectWallpaperEnginePaths();
        if (!weDir || !workshopDir) return res.status(404).json({ error: 'Wallpaper Engine not found' });
        const exe = fs.existsSync(path.join(weDir, 'wallpaper64.exe'))
            ? path.join(weDir, 'wallpaper64.exe')
            : path.join(weDir, 'wallpaper32.exe');
        const projPath = path.join(workshopDir, id, 'project.json');
        if (!fs.existsSync(exe) || !fs.existsSync(projPath)) {
            return res.status(404).json({ error: 'Wallpaper project not found' });
        }
        execFile(exe, ['-control', 'openWallpaper', '-file', projPath], { windowsHide: true }, (err) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ ok: true, id });
        });
    });

    router.use(r);
}

export async function exit() {
    // nothing to close
}
