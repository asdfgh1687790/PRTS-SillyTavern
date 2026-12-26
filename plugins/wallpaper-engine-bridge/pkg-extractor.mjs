import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ST_ROOT = path.resolve(__dirname, '..', '..');
export const CACHE_DIR = path.join(ST_ROOT, 'public', 'arknights-ita', 'we-cache');

// Concurrency limiter for heavy Jimp WASM decodes (max 2 concurrent so opening picker never spikes RAM/CPU)
const MAX_JIMP_CONCURRENCY = 2;
let activeJimpJobs = 0;
const jimpWaitQueue = [];

export function runWithJimpLimit(fn) {
    return new Promise((resolve, reject) => {
        const execute = () => {
            activeJimpJobs++;
            Promise.resolve()
                .then(fn)
                .then(resolve, reject)
                .finally(() => {
                    activeJimpJobs--;
                    const next = jimpWaitQueue.shift();
                    if (next) next();
                });
        };
        if (activeJimpJobs < MAX_JIMP_CONCURRENCY) {
            execute();
        } else {
            jimpWaitQueue.push(execute);
        }
    });
}

let jimpPromise = null;
export async function getJimp() {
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

// ============================================================================
// PKGV0024 / TEXV0005 Crisp HD Extractor & Multi-layer Scene Compositor
// ============================================================================
export function parsePkgIndex(pkgPath) {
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

export function readPkgEntry(pkgPath, index, name) {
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

export function extractEmbeddedImageFromTex(texBuf) {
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
const inFlightPreviews = new Map();

export async function ensureHdImage(workshopDir, id) {
    await fs.promises.mkdir(CACHE_DIR, { recursive: true });
    const dir = path.join(workshopDir, id);
    const cachedWebp = path.join(CACHE_DIR, `${id}.webp`);
    try {
        const cacheStat = await fs.promises.stat(cachedWebp);
        if (cacheStat.size > 2048) {
            const filesNow = await fs.promises.readdir(dir);
            const pkgNow = filesNow.find(f => f.endsWith('.pkg'));
            const srcMtime = pkgNow ? (await fs.promises.stat(path.join(dir, pkgNow))).mtimeMs : 0;
            if (!srcMtime || cacheStat.mtimeMs >= srcMtime) {
                return cachedWebp;
            }
        }
    } catch {
        // rebuild cache if missing or stat fails
    }

    if (inFlightExtractions.has(id)) {
        return inFlightExtractions.get(id);
    }

    const job = runWithJimpLimit(async () => {
        const files = await fs.promises.readdir(dir);
        const pkgFile = files.find(f => f.endsWith('.pkg'));
        const Jimp = await getJimp();

        if (pkgFile) {
            const pkgPath = path.join(dir, pkgFile);
            try {
                const index = parsePkgIndex(pkgPath);
                const sceneBuf = readPkgEntry(pkgPath, index, 'scene.json');
                const scene = sceneBuf ? JSON.parse(sceneBuf.toString('utf8')) : null;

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
                            // ignore malformed layer metadata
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

                // Cap at 1920px wide (crisp 1080p HD while halving GPU decoded texture RAM vs 2560x1440)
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
                    await fs.promises.writeFile(cachedWebp, outBuf);
                    return cachedWebp;
                }

                // Single largest embedded PNG/JPG inside scene.pkg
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
                    await fs.promises.writeFile(cachedWebp, outBuf);
                    return cachedWebp;
                }
            } catch (err) {
                console.warn(`[wallpaper-engine-bridge] scene.pkg extract fallback for ${id}:`, err.message);
            }
        }

        const imgFile = files.find(f => /\.(png|jpg|jpeg|webp)$/i.test(f) && !/^preview\./i.test(f))
            || files.find(f => /^preview\.(jpg|jpeg|png|webp|gif)$/i.test(f));
        return imgFile ? path.join(dir, imgFile) : null;
    });

    inFlightExtractions.set(id, job);
    try {
        return await job;
    } finally {
        inFlightExtractions.delete(id);
    }
}

/**
 * Generates and caches a lightweight static 320px WebP thumbnail for picker cards
 * (converting animated preview.gif once so opening the picker stays low-RAM).
 */
export async function ensurePreviewThumb(id, srcPath) {
    await fs.promises.mkdir(CACHE_DIR, { recursive: true });
    const thumbPath = path.join(CACHE_DIR, `thumb_${id}.webp`);
    const srcStat = await fs.promises.stat(srcPath);

    try {
        const thumbStat = await fs.promises.stat(thumbPath);
        if (thumbStat.size >= 1200 && thumbStat.mtimeMs >= srcStat.mtimeMs) {
            return { filePath: thumbPath, isCachedThumb: true };
        }
    } catch {
        // generate thumb below
    }

    let job = inFlightPreviews.get(id);
    if (!job) {
        job = runWithJimpLimit(async () => {
            const Jimp = await getJimp();
            const img = await Jimp.read(srcPath);
            if (img.bitmap.width > 320) img.resize({ w: 320 });

            // Check if decoded frame is mostly empty/transparent (delta-encoded GIF first frame)
            const data = img.bitmap.data;
            let opaqueNonBlack = 0;
            const step = Math.max(4, Math.floor(data.length / 4000) * 4);
            for (let i = 0; i < data.length; i += step) {
                if (data[i + 3] > 20 && (data[i] > 10 || data[i + 1] > 10 || data[i + 2] > 10)) {
                    opaqueNonBlack++;
                }
            }
            if (opaqueNonBlack < 12) {
                const hdPath = path.join(CACHE_DIR, `${id}.webp`);
                try {
                    const hdStat = await fs.promises.stat(hdPath);
                    if (hdStat.size > 2048) {
                        const hdImg = await Jimp.read(hdPath);
                        if (hdImg.bitmap.width > 320) hdImg.resize({ w: 320 });
                        await fs.promises.writeFile(thumbPath, await hdImg.getBuffer('image/webp', { quality: 76 }));
                        return thumbPath;
                    }
                } catch {
                    // fall back to original preview
                }
                return srcPath;
            }
            const outBuf = await img.getBuffer('image/webp', { quality: 76 });
            if (outBuf.length >= 1200) {
                await fs.promises.writeFile(thumbPath, outBuf);
                return thumbPath;
            }
            return srcPath;
        }).finally(() => {
            inFlightPreviews.delete(id);
        });
        inFlightPreviews.set(id, job);
    }

    const filePath = await job;
    return { filePath, isCachedThumb: filePath === thumbPath };
}
