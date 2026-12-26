import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

test('wallpaper-engine-bridge workshop-scanner: buildWorkshopItem, sortWorkshopItems, scanWorkshopAsync & active config', async () => {
    const {
        buildWorkshopItem,
        sortWorkshopItems,
        scanWorkshopAsync,
        getActiveWallpaperIdAsync,
    } = await import(pathToFileURL(path.join(REPO_ROOT, 'plugins/wallpaper-engine-bridge/workshop-scanner.mjs')).href);

    const videoItem = buildWorkshopItem({
        id: '1001',
        proj: { title: '明日方舟 夕 动态壁纸', file: 'bg.mp4', preview: 'preview.jpg' },
        files: ['project.json', 'bg.mp4', 'preview.jpg'],
        activeId: '1002',
    });
    assert.equal(videoItem.kind, 'video');
    assert.equal(videoItem.isArknights, true);
    assert.equal(videoItem.isActive, false);
    assert.equal(videoItem.mediaUrl, '/api/plugins/wallpaper-engine-bridge/video/1001');

    const sceneItem = buildWorkshopItem({
        id: '1002',
        proj: { title: 'Generic Scene', tags: ['Landscape'] },
        files: ['project.json', 'scene.pkg', 'preview.gif'],
        activeId: '1002',
    });
    assert.equal(sceneItem.kind, 'scene');
    assert.equal(sceneItem.isArknights, false);
    assert.equal(sceneItem.isActive, true);
    assert.equal(sceneItem.hasPkg, true);

    const emptyItem = buildWorkshopItem({
        id: '1003',
        proj: { title: 'Empty' },
        files: ['project.json'],
        activeId: null,
    });
    assert.equal(emptyItem, null);

    const sorted = sortWorkshopItems([videoItem, sceneItem]);
    assert.equal(sorted[0].id, '1002'); // active comes first
    assert.equal(sorted[1].id, '1001');

    // End-to-end async scan on temp workshop directory
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-we-scan-'));
    try {
        const wsDir = path.join(tmpDir, '431960');
        fs.mkdirSync(path.join(wsDir, '2001'), { recursive: true });
        fs.mkdirSync(path.join(wsDir, '2002'), { recursive: true });
        fs.mkdirSync(path.join(wsDir, 'not-numeric'), { recursive: true });
        fs.writeFileSync(path.join(wsDir, '2001', 'project.json'), JSON.stringify({ title: 'Arknights Dusk', file: 'dusk.mp4' }));
        fs.writeFileSync(path.join(wsDir, '2001', 'dusk.mp4'), 'fake-mp4');
        fs.writeFileSync(path.join(wsDir, '2002', 'project.json'), JSON.stringify({ title: 'Other Scene' }));
        fs.writeFileSync(path.join(wsDir, '2002', 'scene.pkg'), 'fake-pkg');

        const weDir = path.join(tmpDir, 'we');
        fs.mkdirSync(weDir, { recursive: true });
        fs.writeFileSync(path.join(weDir, 'config.json'), JSON.stringify({
            user1: {
                general: {
                    wallpaperconfig: {
                        selectedwallpapers: {
                            Monitor0: { file: 'C:\\Steam\\workshop\\content\\431960\\2002\\project.json' },
                        },
                    },
                },
            },
        }));

        const activeId = await getActiveWallpaperIdAsync(weDir);
        assert.equal(activeId, '2002');

        const items = await scanWorkshopAsync(wsDir, activeId, true);
        assert.equal(items.length, 2);
        assert.equal(items[0].id, '2002');
        assert.equal(items[0].isActive, true);
        assert.equal(items[1].id, '2001');
        assert.equal(items[1].isArknights, true);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('wallpaper-engine-bridge pkg-extractor: binary PKGV index, TEX image extraction & Jimp concurrency limit', async () => {
    const {
        parsePkgIndex,
        readPkgEntry,
        extractEmbeddedImageFromTex,
        runWithJimpLimit,
    } = await import(pathToFileURL(path.join(REPO_ROOT, 'plugins/wallpaper-engine-bridge/pkg-extractor.mjs')).href);

    // Build a synthetic PKGV0024 binary container in temp dir
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-pkg-'));
    try {
        const writeStr = (s) => {
            const b = Buffer.from(s, 'utf8');
            const len = Buffer.alloc(4);
            len.writeInt32LE(b.length, 0);
            return Buffer.concat([len, b]);
        };
        const scenePayload = Buffer.from(JSON.stringify({ objects: [] }), 'utf8');
        const pngFake = Buffer.concat([
            Buffer.alloc(16, 0x00), // TEX header
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            Buffer.from('PNGDATA1234567890'),
            Buffer.from('IEND'),
            Buffer.from([0xae, 0x42, 0x60, 0x82]),
            Buffer.from('TRAILING'),
        ]);

        const countBuf = Buffer.alloc(4);
        countBuf.writeInt32LE(2, 0);
        const meta1 = Buffer.alloc(8);
        meta1.writeInt32LE(0, 0);
        meta1.writeInt32LE(scenePayload.length, 4);
        const meta2 = Buffer.alloc(8);
        meta2.writeInt32LE(scenePayload.length, 0);
        meta2.writeInt32LE(pngFake.length, 4);

        const pkgBuf = Buffer.concat([
            writeStr('PKGV0024'),
            countBuf,
            writeStr('scene.json'), meta1,
            writeStr('materials/bg.tex'), meta2,
            scenePayload,
            pngFake,
        ]);
        const pkgPath = path.join(tmpDir, 'scene.pkg');
        fs.writeFileSync(pkgPath, pkgBuf);

        const idx = parsePkgIndex(pkgPath);
        assert.equal(idx.magic, 'PKGV0024');
        assert.equal(idx.entries.size, 2);

        const sceneRead = readPkgEntry(pkgPath, idx, 'scene.json');
        assert.equal(sceneRead.toString('utf8'), '{"objects":[]}');

        const texRead = readPkgEntry(pkgPath, idx, 'materials/bg.tex');
        const extracted = extractEmbeddedImageFromTex(texRead);
        assert.ok(extracted);
        assert.equal(extracted.ext, 'png');
        assert.ok(extracted.buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));
        assert.ok(extracted.buf.toString('latin1').includes('IEND'));
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Verify Jimp concurrency cap stays <= 2
    let active = 0;
    let maxActive = 0;
    await Promise.all(Array.from({ length: 6 }, () => runWithJimpLimit(async () => {
        active++;
        if (active > maxActive) maxActive = active;
        await new Promise((r) => setTimeout(r, 15));
        active--;
    })));
    assert.ok(maxActive <= 2 && maxActive >= 1, `expected max concurrency <= 2, got ${maxActive}`);
});

test('prts-error-logger log-store & telemetry-client: Chinese diagnosis, log persistence & safe defaults', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-logstore-'));
    const prevLogRoot = process.env.PRTS_LOG_ROOT;
    const prevDataRoot = process.env.PRTS_DATA_ROOT;
    process.env.PRTS_LOG_ROOT = tmpDir;
    process.env.PRTS_DATA_ROOT = path.join(tmpDir, 'data');

    try {
        // Bust ESM module cache with query string so PRTS_LOG_ROOT/DATA_ROOT are read fresh
        const storeUrl = `${pathToFileURL(path.join(REPO_ROOT, 'plugins/prts-error-logger/log-store.mjs')).href}?t=${Date.now()}`;
        const clientUrl = `${pathToFileURL(path.join(REPO_ROOT, 'plugins/prts-error-logger/telemetry-client.mjs')).href}?t=${Date.now()}`;
        const store = await import(storeUrl);
        const client = await import(clientUrl);

        assert.match(store.diagnoseMessageZh('Got response status 404'), /404/);
        assert.match(store.diagnoseMessageZh('Got response status 429'), /限流/);
        assert.match(store.diagnoseMessageZh("Cannot read properties of undefined (reading 'trim')"), /世界书/);
        assert.match(store.trimText('a'.repeat(50), 10), /已截断/);

        const wrote = store.writeFrontendReport({
            kind: 'error',
            message: 'TypeError: boom in panel',
            source: 'index.js',
            line: 42,
        });
        assert.equal(wrote, true);

        const recent = store.readRecentFrontendEntries(5);
        assert.equal(recent.length, 1);
        assert.match(recent[0].message, /boom in panel/);
        assert.ok(recent[0].draft.manualIssueUrl.startsWith('https://github.com/'));

        const status = store.buildLogStatus();
        assert.equal(status.ok, true);
        assert.ok(status.files.some((f) => f.name === '前端界面错误.log'));

        // Default telemetry is disabled (opt-in)
        const autoRes = await client.handleAutoSubmit({ kind: 'error', message: 'TypeError: boom' });
        assert.equal(autoRes.submitted, false);
        assert.equal(autoRes.skipped, 'disabled');

        // Force submit without webhook/token returns prefilled manual GitHub Issue link
        const manualRes = await client.handleAutoSubmit({ kind: 'error', message: 'TypeError: boom' }, { force: true });
        assert.equal(manualRes.submitted, false);
        assert.equal(manualRes.needsManualConfirm, true);
        assert.ok(manualRes.manualIssueUrl.includes('github.com'));
    } finally {
        if (prevLogRoot === undefined) delete process.env.PRTS_LOG_ROOT; else process.env.PRTS_LOG_ROOT = prevLogRoot;
        if (prevDataRoot === undefined) delete process.env.PRTS_DATA_ROOT; else process.env.PRTS_DATA_ROOT = prevDataRoot;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('arknights-ita-ui modular ES graph & hot-updater whitelist integrity', async () => {
    const akDir = path.join(REPO_ROOT, 'public/scripts/extensions/third-party/arknights-ita-ui');
    const modDir = path.join(akDir, 'modules');
    const akFiles = [
        path.join(akDir, 'index.js'),
        ...fs.readdirSync(modDir).filter((f) => f.endsWith('.js')).map((f) => path.join(modDir, f)),
    ];
    assert.ok(akFiles.length >= 11, 'expected index.js + 10 submodules including page-simplifier');

    for (const file of akFiles) {
        const src = fs.readFileSync(file, 'utf8');
        for (const m of src.matchAll(/import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g)) {
            const names = m[1]
                .split(',')
                .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
                .filter(Boolean);
            const target = path.resolve(path.dirname(file), m[2]);
            assert.ok(fs.existsSync(target), `Missing import target ${m[2]} in ${path.relative(REPO_ROOT, file)}`);
            const targetSrc = fs.readFileSync(target, 'utf8');
            for (const name of names) {
                const exportRe = new RegExp(
                    `export\\s+(?:async\\s+)?(?:function|const|let|var|class)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`,
                );
                assert.ok(
                    exportRe.test(targetSrc),
                    `Missing export "${name}" in ${path.relative(REPO_ROOT, target)} (imported by ${path.relative(REPO_ROOT, file)})`,
                );
            }
        }
    }

    // All newly split PRTS modules must be allowed by portable Zip hot-updater whitelist
    const { isAllowedHotUpdatePath } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'plugins/prts-hot-updater/updater-core.mjs')).href
    );
    const expectedAllowed = [
        'src/prompt-converters.js',
        'src/prompt-converters/common.js',
        'src/prompt-converters/merge.js',
        'src/prompt-converters/claude.js',
        'src/prompt-converters/google.js',
        'src/prompt-converters/openrouter.js',
        'src/prompt-converters/providers.js',
        'plugins/wallpaper-engine-bridge/index.mjs',
        'plugins/wallpaper-engine-bridge/pkg-extractor.mjs',
        'plugins/wallpaper-engine-bridge/workshop-scanner.mjs',
        'plugins/wallpaper-engine-bridge/custom-gallery.mjs',
        'plugins/prts-error-logger/index.mjs',
        'plugins/prts-error-logger/log-store.mjs',
        'plugins/prts-error-logger/telemetry-client.mjs',
        'public/scripts/extensions/third-party/arknights-ita-ui/index.js',
        'public/scripts/extensions/third-party/arknights-ita-ui/modules/constants.js',
        'public/scripts/extensions/third-party/arknights-ita-ui/modules/quick-console.js',
    ];
    for (const rel of expectedAllowed) {
        assert.equal(isAllowedHotUpdatePath(rel), true, `Hot-updater must allow ${rel}`);
    }
});
