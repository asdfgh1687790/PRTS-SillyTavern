import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const info = {
    id: 'wallpaper-engine-bridge',
    name: 'Wallpaper Engine Bridge',
    description: 'Links local Wallpaper Engine workshop library (MP4 videos & crisp 2K/4K scene.pkg extracts) to SillyTavern.',
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ST_ROOT = path.resolve(__dirname, '..', '..');
const CACHE_DIR = path.join(ST_ROOT, 'public', 'arknights-ita', 'we-cache');

let jimpPromise = null;
async function getJimp() {
    if (!jimpPromise) {
        // Patch file:// fetch only once if needed by @jsquash wasm codecs on Node 24
        if (!globalThis.__weBridgeFileFetchPatched) {
            globalThis.__weBridgeFileFetchPatched = true;
            const origFetch = globalThis.fetch;
            globalThis.fetch = async (input, init) => {
                const urlStr = typeof input === 'string' ? input : input?.url || String(input);
                if (urlStr.startsWith('file://')) {
                    const fp = fileURLToPath(urlStr);
                    return new Response(fs.readFileSync(fp), {
                        status: 200,
                        headers: { 'content-type': 'application/wasm' },
                    });
                }
                return origFetch(input, init);
            };
        }
        jimpPromise = import(pathToFileURL(path.join(ST_ROOT, 'src', 'jimp.js')).href).then(m => m.Jimp);
    }
    return jimpPromise;
}

let cachedRegistrySteamPath = undefined;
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

function detectWallpaperEnginePaths() {
    const steamRoots = new Set();
    const regSteam = getSteamPathFromRegistry();
    if (regSteam) steamRoots.add(regSteam);

    // Common Windows Steam install & library locations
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

    // Parse Steam libraryfolders.vdf to find extra drives if needed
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

    return { weDir, workshopDir };
}

function getActiveWallpaperId(weDir) {
    if (!weDir) return null;
    const cfgPath = path.join(weDir, 'config.json');
    if (!fs.existsSync(cfgPath)) return null;
    try {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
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
        // ignore
    }
    return null;
}

function scanWorkshop(workshopDir, activeId) {
    if (!workshopDir || !fs.existsSync(workshopDir)) return [];
    const items = [];
    for (const id of fs.readdirSync(workshopDir)) {
        if (!/^\d+$/.test(id)) continue;
        const dir = path.join(workshopDir, id);
        let stat;
        try { stat = fs.statSync(dir); } catch { continue; }
        if (!stat.isDirectory()) continue;

        const pjPath = path.join(dir, 'project.json');
        if (!fs.existsSync(pjPath)) continue;

        let proj;
        try { proj = JSON.parse(fs.readFileSync(pjPath, 'utf8')); } catch { continue; }
        const files = fs.readdirSync(dir);
        const videoFile = (proj.file && /\.(mp4|webm)$/i.test(proj.file) && fs.existsSync(path.join(dir, proj.file)))
            ? proj.file
            : files.find(f => /\.(mp4|webm)$/i.test(f));
        const pkgFile = files.find(f => f.endsWith('.pkg'));
        const previewFile = (proj.preview && fs.existsSync(path.join(dir, proj.preview)))
            ? proj.preview
            : files.find(f => /^preview\.(jpg|jpeg|png|gif|webp)$/i.test(f));
        const staticImgFile = files.find(f => /\.(png|jpg|jpeg|webp)$/i.test(f) && !/^preview\./i.test(f));

        let kind = 'other';
        if (videoFile) kind = 'video';
        else if (pkgFile) kind = 'scene';
        else if (staticImgFile || previewFile) kind = 'image';
        else continue;

        const title = String(proj.title || `壁纸 ${id}`).trim();
        const isArknights = /明日方舟|arknights|空弦|克洛丝|夕|archetto|kroos|dusk|阿米娅|拉特兰|巫异盛宴|何忆卫/i.test(
            title + ' ' + JSON.stringify(proj.tags || []),
        );

        items.push({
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
        });
    }

    // Sort: active wallpaper first, then Arknights wallpapers, then videos/scenes by title
    items.sort((a, b) => {
        if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
        if (a.isArknights !== b.isArknights) return a.isArknights ? -1 : 1;
        if ((a.kind === 'video') !== (b.kind === 'video')) return a.kind === 'video' ? -1 : 1;
        return a.title.localeCompare(b.title, 'zh-CN');
    });
    return items;
}

// ============================================================================
// PKGV0024 / TEXV0005 Crisp HD Extractor & Multi-layer Scene Compositor
// ============================================================================
function parsePkgIndex(pkgPath) {
    const fd = fs.openSync(pkgPath, 'r');
    try {
        const size = fs.fstatSync(fd).size;
        const headLen = Math.min(size, 524288);
        const head = Buffer.alloc(headLen);
        fs.readSync(fd, head, 0, headLen, 0);
        let off = 0;
        const readStr = () => {
            const len = head.readInt32LE(off);
            off += 4;
            if (len < 0 || len > 1024 || off + len > headLen) throw new Error('Invalid PKG string');
            const s = head.toString('utf8', off, off + len);
            off += len;
            return s;
        };
        const magic = readStr();
        if (!magic.startsWith('PKGV')) throw new Error(`Unsupported PKG magic: ${magic}`);
        const count = head.readInt32LE(off);
        off += 4;
        const entries = new Map();
        for (let i = 0; i < count; i++) {
            const name = readStr();
            const offset = head.readInt32LE(off);
            const entrySize = head.readInt32LE(off + 4);
            off += 8;
            entries.set(name, { name, offset, size: entrySize });
        }
        return { magic, dataStart: off, entries };
    } finally {
        fs.closeSync(fd);
    }
}

function readPkgEntry(pkgPath, index, name) {
    const e = index.entries.get(name);
    if (!e) return null;
    const fd = fs.openSync(pkgPath, 'r');
    try {
        const buf = Buffer.alloc(e.size);
        fs.readSync(fd, buf, 0, e.size, index.dataStart + e.offset);
        return buf;
    } finally {
        fs.closeSync(fd);
    }
}

function extractEmbeddedImageFromTex(texBuf) {
    if (!texBuf || texBuf.length < 32) return null;
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const pngIdx = texBuf.indexOf(pngSig);
    if (pngIdx >= 0 && pngIdx < 1024) {
        const iendIdx = texBuf.indexOf(Buffer.from('IEND'), pngIdx);
        const end = iendIdx > pngIdx ? Math.min(texBuf.length, iendIdx + 8) : texBuf.length;
        return { ext: 'png', buf: texBuf.subarray(pngIdx, end) };
    }
    const jpgSig = Buffer.from([0xff, 0xd8, 0xff]);
    const jpgIdx = texBuf.indexOf(jpgSig);
    if (jpgIdx >= 0 && jpgIdx < 1024) {
        const eoiIdx = texBuf.lastIndexOf(Buffer.from([0xff, 0xd9]));
        const end = eoiIdx > jpgIdx ? eoiIdx + 2 : texBuf.length;
        return { ext: 'jpg', buf: texBuf.subarray(jpgIdx, end) };
    }
    return null;
}

const inFlightExtractions = new Map();

async function ensureHdImage(workshopDir, id) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const cachedWebp = path.join(CACHE_DIR, `${id}.webp`);
    if (fs.existsSync(cachedWebp) && fs.statSync(cachedWebp).size > 2048) {
        return cachedWebp;
    }
    if (inFlightExtractions.has(id)) {
        return inFlightExtractions.get(id);
    }

    const job = (async () => {
        const dir = path.join(workshopDir, id);
        const files = fs.readdirSync(dir);
        const pkgFile = files.find(f => f.endsWith('.pkg'));
        const Jimp = await getJimp();

        if (pkgFile) {
            const pkgPath = path.join(dir, pkgFile);
            try {
                const index = parsePkgIndex(pkgPath);
                const sceneBuf = readPkgEntry(pkgPath, index, 'scene.json');
                const scene = sceneBuf ? JSON.parse(sceneBuf.toString('utf8')) : null;

                // Gather embedded PNG/JPEG textures (ignore masks/effects/particles)
                const imgLayers = [];
                if (scene?.objects) {
                    const objsById = new Map(scene.objects.map(o => [o.id, o]));
                    const isObjVisible = (o) => {
                        let cur = o;
                        while (cur) {
                            if (cur.visible === false || cur.visible?.value === false) return false;
                            cur = cur.parent ? objsById.get(cur.parent) : null;
                        }
                        return true;
                    };
                    const getWorldTransform = (o) => {
                        const chain = [];
                        let cur = o;
                        while (cur) { chain.unshift(cur); cur = cur.parent ? objsById.get(cur.parent) : null; }
                        let wx = 0, wy = 0, sx = 1, sy = 1;
                        for (const node of chain) {
                            const [ox, oy] = (node.origin || '0 0 0').split(' ').map(Number);
                            const [nsx, nsy] = (node.scale || '1 1 1').split(' ').map(Number);
                            wx += (Number.isFinite(ox) ? ox : 0) * sx;
                            wy += (Number.isFinite(oy) ? oy : 0) * sy;
                            sx *= Number.isFinite(nsx) ? nsx : 1;
                            sy *= Number.isFinite(nsy) ? nsy : 1;
                        }
                        return { wx, wy, sx, sy };
                    };

                    for (const o of scene.objects) {
                        if (!o.image || !isObjVisible(o)) continue;
                        if (/Audio|水痕|Cloud|Rain|Snow|Particle|Effect|Spark|Fog|Mist|Clock|Text|Visualizer|Ripple|Glow|Flare|Dust|Petal|Leaf|Leaves/i.test(o.name || '')) continue;
                        let texPath = null;
                        try {
                            const modelBuf = readPkgEntry(pkgPath, index, o.image);
                            if (modelBuf) {
                                const model = JSON.parse(modelBuf.toString('utf8'));
                                const matBuf = readPkgEntry(pkgPath, index, model.material);
                                if (matBuf) {
                                    const mat = JSON.parse(matBuf.toString('utf8'));
                                    const t = mat.passes?.[0]?.textures?.[0];
                                    if (t && !/^(masks|effects|particle|workshop)\//i.test(t)) {
                                        texPath = `materials/${t}.tex`;
                                    }
                                }
                            }
                        } catch {
                            // ignore
                        }
                        if (!texPath || !index.entries.has(texPath)) {
                            if (o.name === '背景' && index.entries.has('materials/背景.tex')) texPath = 'materials/背景.tex';
                            else if (o.name?.includes('桥') && index.entries.has('materials/前景.tex')) texPath = 'materials/前景.tex';
                            else continue;
                        }
                        const texBuf = readPkgEntry(pkgPath, index, texPath);
                        const extracted = extractEmbeddedImageFromTex(texBuf);
                        if (!extracted) continue;
                        imgLayers.push({ obj: o, texPath, extracted, transform: getWorldTransform(o) });
                    }
                }

                // Multi-layer composite (e.g., 4K Dusk Bridge) or single main layer
                // Cap at 1920px wide (crisp 1080p HD while cutting GPU decoded texture RAM in half vs 2560x1440)
                if (imgLayers.length >= 2 && scene?.general?.orthogonalprojection) {
                    const orthoW = scene.general.orthogonalprojection.width || 1920;
                    const orthoH = scene.general.orthogonalprojection.height || 1080;
                    const targetW = Math.min(1920, orthoW);
                    const targetH = Math.round(targetW * (orthoH / orthoW));
                    const scaleRatio = targetW / orthoW;
                    const canvas = new Jimp({ width: targetW, height: targetH, color: 0x0d0f13ff });
                    for (const layer of imgLayers) {
                        try {
                            const img = await Jimp.fromBuffer(layer.extracted.buf);
                            const [sizeW, sizeH] = (layer.obj.size || `${img.bitmap.width} ${img.bitmap.height}`).split(' ').map(Number);
                            const drawW = Math.max(1, Math.round(sizeW * Math.abs(layer.transform.sx) * scaleRatio));
                            const drawH = Math.max(1, Math.round(sizeH * Math.abs(layer.transform.sy) * scaleRatio));
                            if (drawW > targetW * 3 || drawH > targetH * 3) continue;
                            img.resize({ w: drawW, h: drawH });
                            const cx = layer.transform.wx * scaleRatio;
                            const cy = (orthoH - layer.transform.wy) * scaleRatio;
                            canvas.composite(img, Math.round(cx - drawW / 2), Math.round(cy - drawH / 2));
                        } catch {
                            // skip bad layer
                        }
                    }
                    const outBuf = await canvas.getBuffer('image/webp', { quality: 88 });
                    fs.writeFileSync(cachedWebp, outBuf);
                    return cachedWebp;
                }

                // Single largest embedded PNG/JPG inside scene.pkg (covers 4K Kroos, 4K Dusk, ASK 7th Anniv, etc.)
                let best = null;
                for (const e of index.entries.values()) {
                    if (!e.name.endsWith('.tex') || e.size < 100 * 1024) continue;
                    if (/\/(masks|effects|particle|workshop)\//i.test(e.name)) continue;
                    if (best && e.size <= best.size) continue;
                    const texBuf = readPkgEntry(pkgPath, index, e.name);
                    const extracted = extractEmbeddedImageFromTex(texBuf);
                    if (extracted) {
                        best = { size: e.size, extracted };
                    }
                }
                if (best) {
                    const img = await Jimp.fromBuffer(best.extracted.buf);
                    if (img.bitmap.width > 1920) {
                        img.resize({ w: 1920 });
                    }
                    const outBuf = await img.getBuffer('image/webp', { quality: 88 });
                    fs.writeFileSync(cachedWebp, outBuf);
                    return cachedWebp;
                }
            } catch (err) {
                console.warn(`[wallpaper-engine-bridge] scene.pkg extract fallback for ${id}:`, err.message);
            }
        }

        // Fallback to non-preview image or preview.jpg/png/gif in the folder
        const imgFile = files.find(f => /\.(png|jpg|jpeg|webp)$/i.test(f) && !/^preview\./i.test(f))
            || files.find(f => /^preview\.(jpg|jpeg|png|webp|gif)$/i.test(f));
        if (imgFile) {
            return path.join(dir, imgFile);
        }
        return null;
    })();

    inFlightExtractions.set(id, job);
    try {
        return await job;
    } finally {
        inFlightExtractions.delete(id);
    }
}

export async function init(router) {
    const r = express.Router();
    r.use(express.json({ limit: '64kb' }));

    // List all local Wallpaper Engine wallpapers + current active desktop wallpaper
    r.get('/library', (req, res) => {
        const { weDir, workshopDir } = detectWallpaperEnginePaths();
        if (!workshopDir) {
            return res.json({ available: false, error: '未检测到本地 Wallpaper Engine 工坊目录' });
        }
        const activeId = getActiveWallpaperId(weDir);
        const items = scanWorkshop(workshopDir, activeId);
        res.json({
            available: true,
            weDir,
            workshopDir,
            activeId,
            count: items.length,
            items,
        });
    });

    // Return lightweight static WebP thumbnail preview for the picker grid (converts heavy animated GIFs once to tiny static WebP!)
    r.get('/preview/:id', async (req, res) => {
        const id = String(req.params.id || '');
        if (!/^\d+$/.test(id)) return res.status(400).end();
        const { workshopDir } = detectWallpaperEnginePaths();
        if (!workshopDir) return res.status(404).end();
        const dir = path.join(workshopDir, id);
        if (!fs.existsSync(dir)) return res.status(404).end();
        const preview = fs.readdirSync(dir).find(f => /^preview\.(jpg|jpeg|png|gif|webp)$/i.test(f));
        if (!preview) return res.status(404).end();

        const srcPath = path.join(dir, preview);
        try {
            fs.mkdirSync(CACHE_DIR, { recursive: true });
            const thumbPath = path.join(CACHE_DIR, `thumb_${id}.webp`);
            // Guard against corrupted/blank tiny WebPs (< 1.2KB) produced from transparent-first-frame GIFs
            if (!fs.existsSync(thumbPath) || fs.statSync(thumbPath).size < 1200) {
                const Jimp = await getJimp();
                const img = await Jimp.read(srcPath);
                if (img.bitmap.width > 320) img.resize({ w: 320 });
                // Check if decoded frame is mostly empty/transparent (e.g. delta-encoded GIF first frame)
                const data = img.bitmap.data;
                let opaqueNonBlack = 0;
                const step = Math.max(4, Math.floor(data.length / 4000) * 4);
                for (let i = 0; i < data.length; i += step) {
                    if (data[i + 3] > 20 && (data[i] > 10 || data[i + 1] > 10 || data[i + 2] > 10)) {
                        opaqueNonBlack++;
                    }
                }
                if (opaqueNonBlack < 12) {
                    // Fallback to HD extracted image if available, else original preview
                    const hdPath = path.join(CACHE_DIR, `${id}.webp`);
                    if (fs.existsSync(hdPath) && fs.statSync(hdPath).size > 2048) {
                        const hdImg = await Jimp.read(hdPath);
                        if (hdImg.bitmap.width > 320) hdImg.resize({ w: 320 });
                        fs.writeFileSync(thumbPath, await hdImg.getBuffer('image/webp', { quality: 76 }));
                    } else {
                        res.setHeader('Cache-Control', 'public, max-age=86400');
                        return res.sendFile(srcPath);
                    }
                } else {
                    const outBuf = await img.getBuffer('image/webp', { quality: 76 });
                    if (outBuf.length >= 1200) {
                        fs.writeFileSync(thumbPath, outBuf);
                    } else {
                        res.setHeader('Cache-Control', 'public, max-age=86400');
                        return res.sendFile(srcPath);
                    }
                }
            }
            res.setHeader('Cache-Control', 'public, max-age=604800');
            return res.sendFile(thumbPath);
        } catch {
            res.setHeader('Cache-Control', 'public, max-age=86400');
            return res.sendFile(srcPath);
        }
    });

    // Return crisp 2K/4K HD extracted/composited WebP image for any workshop item
    r.get('/hd/:id', async (req, res) => {
        const id = String(req.params.id || '');
        if (!/^\d+$/.test(id)) return res.status(400).end();
        const { workshopDir } = detectWallpaperEnginePaths();
        if (!workshopDir) return res.status(404).end();
        const dir = path.join(workshopDir, id);
        if (!fs.existsSync(dir)) return res.status(404).end();
        try {
            const filePath = await ensureHdImage(workshopDir, id);
            if (!filePath || !fs.existsSync(filePath)) return res.status(404).end();
            res.setHeader('Cache-Control', 'public, max-age=604800');
            res.sendFile(filePath);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // Stream native MP4/WebM video wallpaper with HTTP Range support
    r.get('/video/:id', (req, res) => {
        const id = String(req.params.id || '');
        if (!/^\d+$/.test(id)) return res.status(400).end();
        const { workshopDir } = detectWallpaperEnginePaths();
        if (!workshopDir) return res.status(404).end();
        const dir = path.join(workshopDir, id);
        if (!fs.existsSync(dir)) return res.status(404).end();
        const videoFile = fs.readdirSync(dir).find(f => /\.(mp4|webm)$/i.test(f));
        if (!videoFile) return res.status(404).end();
        const fullPath = path.join(dir, videoFile);
        const stat = fs.statSync(fullPath);
        const fileSize = stat.size;
        const mime = videoFile.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4';
        const range = req.headers.range;

        if (range) {
            const parts = range.replace(/bytes=/, '').split('-');
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : Math.min(start + 2 * 1024 * 1024, fileSize - 1);
            if (Number.isNaN(start) || start >= fileSize) {
                return res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
            }
            const chunkSize = (end - start) + 1;
            res.writeHead(206, {
                'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': chunkSize,
                'Content-Type': mime,
                'Cache-Control': 'public, max-age=86400',
            });
            fs.createReadStream(fullPath, { start, end }).pipe(res);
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

    // Optional: Ask Wallpaper Engine desktop app to switch to the same wallpaper (two-way sync!)
    r.post('/apply-desktop', (req, res) => {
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
