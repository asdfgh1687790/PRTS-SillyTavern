import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

test('Android MainActivity applies WindowInsetsCompat padding for Android 15 edge-to-edge (prevents status bar overlap in vanilla ST)', () => {
    const mainKt = fs.readFileSync(
        path.join(REPO_ROOT, 'android/app/src/main/java/com/prts/sillytavern/MainActivity.kt'),
        'utf8',
    );
    assert.match(mainKt, /ViewCompat\.setOnApplyWindowInsetsListener/);
    assert.match(mainKt, /WindowInsetsCompat\.Type\.systemBars\(\)/);
    assert.match(mainKt, /WindowInsetsCompat\.Type\.displayCutout\(\)/);
    assert.match(mainKt, /WindowInsetsCompat\.Type\.ime\(\)/);
    assert.match(mainKt, /view\.setPadding\(bars\.left, bars\.top, bars\.right, bottomInset\)/);
});

test('server-main.js bypasses express.static for /scripts/extensions/third-party/ so user-local extensions override bundled copies', () => {
    const serverMain = fs.readFileSync(path.join(REPO_ROOT, 'src/server-main.js'), 'utf8');
    assert.match(serverMain, /req\.path\.startsWith\('\/scripts\/extensions\/third-party\/'\)/);

    const usersJs = fs.readFileSync(path.join(REPO_ROOT, 'src/users.js'), 'utf8');
    assert.match(usersJs, /res\.setHeader\('Cache-Control', 'no-cache'\)/);

    const extClient = fs.readFileSync(path.join(REPO_ROOT, 'public/scripts/extensions.js'), 'utf8');
    assert.match(extClient, /if \(!response\.ok\)\s*\{[\s\S]*Extension deletion failed/);
});

test('extensions.js resolves GitLab mirror first for JS-Slash-Runner and safely replaces non-git bundled extension with rollback', async () => {
    process.env.SILLYTAVERN_GIT_BACKEND = 'auto';
    const { resolveFallbackGitUrls, replaceNonGitExtensionWithClone } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'src/endpoints/extensions.js')).href
    );
    const { createGitClient, GIT_BACKENDS } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'src/git/client.js')).href
    );

    // Pure-JS isomorphic-git client must expose full extension lifecycle methods (no system git needed)
    const builtinGit = createGitClient({ backend: GIT_BACKENDS.BUILTIN });
    assert.equal(builtinGit.backend, 'builtin');
    for (const method of ['clone', 'isRepoRoot', 'getVersion', 'pullUpdate', 'listBranches', 'switchBranch']) {
        assert.equal(typeof builtinGit[method], 'function', `IsomorphicGitClient missing ${method}`);
    }

    // Bundled JS-Slash-Runner fallback URL prefers fast GitLab mirror first, then GitHub
    const jsrDir = path.join(REPO_ROOT, 'public/scripts/extensions/third-party/JS-Slash-Runner');
    if (fs.existsSync(jsrDir)) {
        const urls = await resolveFallbackGitUrls(jsrDir);
        assert.equal(urls[0], 'https://gitlab.com/novi028/JS-Slash-Runner');
        assert.ok(urls.includes('https://github.com/N0VI028/JS-Slash-Runner'));
    }

    // Atomic replacement + rollback test using mock gitClient on temp directory
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-ext-upgrade-'));
    try {
        const extDir = path.join(tmpDir, 'JS-Slash-Runner');
        fs.mkdirSync(extDir, { recursive: true });
        fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify({ display_name: '酒馆助手', version: '4.13.0' }));

        // 1. Failing clone must leave original extension intact and clean staging dir
        const failingGit = {
            clone: async () => { throw new Error('network error'); },
            getVersion: async () => ({ currentCommitHash: '', remoteUrl: '' }),
        };
        await assert.rejects(() => replaceNonGitExtensionWithClone(failingGit, ['https://example.com/a'], extDir));
        assert.equal(JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8')).version, '4.13.0');

        // 2. Fallback mirror succeeds after primary fails -> atomically replaces with new version
        const attempted = [];
        const fallbackSuccessGit = {
            clone: async (url, targetDir) => {
                attempted.push(url);
                if (url.includes('first-fail')) throw new Error('timeout');
                fs.mkdirSync(path.join(targetDir, '.git'), { recursive: true });
                fs.writeFileSync(path.join(targetDir, 'manifest.json'), JSON.stringify({ display_name: '酒馆助手', version: '4.15.0' }));
            },
            getVersion: async () => ({ currentCommitHash: 'abcdef1234567', remoteUrl: 'https://gitlab.com/novi028/JS-Slash-Runner' }),
        };
        const res = await replaceNonGitExtensionWithClone(
            fallbackSuccessGit,
            ['https://first-fail.example/repo', 'https://gitlab.com/novi028/JS-Slash-Runner'],
            extDir,
        );
        assert.deepEqual(attempted, ['https://first-fail.example/repo', 'https://gitlab.com/novi028/JS-Slash-Runner']);
        assert.equal(res.isUpToDate, false);
        assert.equal(res.shortCommitHash, 'abcdef1');
        assert.equal(JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8')).version, '4.15.0');
        assert.equal(fs.existsSync(path.join(extDir, '.git')), true);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
