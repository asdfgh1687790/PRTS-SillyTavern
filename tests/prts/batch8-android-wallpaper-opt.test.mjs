import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

test('wallpaper-engine-bridge custom-gallery: Android skips Steam scan & supports custom background upload/list/delete', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-android-wp-'));
    const prevAndroid = process.env.PRTS_ANDROID;
    const prevDataRoot = process.env.PRTS_DATA_ROOT;
    process.env.PRTS_ANDROID = '1';
    process.env.PRTS_DATA_ROOT = tmpDir;

    try {
        const scannerUrl = `${pathToFileURL(path.join(REPO_ROOT, 'plugins/wallpaper-engine-bridge/workshop-scanner.mjs')).href}?t=${Date.now()}`;
        const galleryUrl = `${pathToFileURL(path.join(REPO_ROOT, 'plugins/wallpaper-engine-bridge/custom-gallery.mjs')).href}?t=${Date.now()}`;
        const { detectWallpaperEnginePaths } = await import(scannerUrl);
        const gallery = await import(galleryUrl);

        assert.equal(gallery.isAndroidRuntime(), true);
        assert.deepEqual(detectWallpaperEnginePaths(true), { weDir: null, workshopDir: null });

        // Starts clean with no forced character collages
        assert.equal((await gallery.listCustomWallpapersAsync()).length, 0);

        // Upload a user background image -> compressed WebP + thumbnail stored under PRTS_DATA_ROOT/prts-wallpapers
        const sampleBuf = fs.readFileSync(path.join(REPO_ROOT, 'public/arknights-ita/assets/dusk_icon.webp'));
        const saved = await gallery.saveCustomWallpaper({
            dataBase64: sampleBuf.toString('base64'),
            filename: '我的竖屏背景.webp',
        });
        assert.ok(gallery.isValidCustomWallpaperId(saved.id));
        assert.equal(saved.source, 'custom');
        assert.equal(saved.title, '我的竖屏背景');

        const paths = gallery.getCustomWallpaperPaths(saved.id);
        assert.ok(fs.existsSync(paths.imagePath));
        assert.ok(fs.existsSync(paths.thumbPath));
        assert.ok(fs.existsSync(paths.metaPath));

        const listed = await gallery.listCustomWallpapersAsync();
        assert.equal(listed.length, 1);
        assert.equal(listed[0].id, saved.id);

        // Path traversal / invalid id must be rejected
        assert.equal(gallery.getCustomWallpaperPaths('../evil'), null);
        await assert.rejects(() => gallery.deleteCustomWallpaper('../evil'));

        // Delete cleanly removes all files
        const deleted = await gallery.deleteCustomWallpaper(saved.id);
        assert.equal(deleted, true);
        assert.equal(fs.existsSync(paths.imagePath), false);
        assert.equal((await gallery.listCustomWallpapersAsync()).length, 0);
    } finally {
        if (prevAndroid === undefined) delete process.env.PRTS_ANDROID; else process.env.PRTS_ANDROID = prevAndroid;
        if (prevDataRoot === undefined) delete process.env.PRTS_DATA_ROOT; else process.env.PRTS_DATA_ROOT = prevDataRoot;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('3-character color-only accent themes & Android Kotlin optimization invariants', () => {
    const css = fs.readFileSync(path.join(REPO_ROOT, 'public/scripts/extensions/third-party/arknights-ita-ui/style.css'), 'utf8');
    assert.match(css, /data-ak-accent="dusk"/);
    assert.match(css, /data-ak-accent="archetto"/);
    assert.match(css, /data-ak-accent="kroos"/);
    assert.match(css, /#ak-full-bg\[data-media="none"\]/);

    const mainKt = fs.readFileSync(path.join(REPO_ROOT, 'android/app/src/main/java/com/prts/sillytavern/MainActivity.kt'), 'utf8');
    assert.match(mainKt, /GradientDrawable/);
    assert.match(mainKt, /fun setThemeMode\(/);
    assert.match(mainKt, /override fun onDestroy\(/);
    assert.match(mainKt, /dialog\.popup\[open\]/);

    const ctrlKt = fs.readFileSync(path.join(REPO_ROOT, 'android/app/src/main/java/com/prts/sillytavern/ServerController.kt'), 'utf8');
    assert.match(ctrlKt, /NODE_COMPILE_CACHE/);
    assert.match(ctrlKt, /\/csrf-token/);

    const instKt = fs.readFileSync(path.join(REPO_ROOT, 'android/app/src/main/java/com/prts/sillytavern/BundleInstaller.kt'), 'utf8');
    assert.match(instKt, /BufferedOutputStream/);
});
