import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { zipSync, strToU8 } from 'fflate';

import {
    applyZipUpdate,
    buildCandidateUrls,
    classifyChangedFiles,
    compareSemverTags,
    dependenciesChanged,
    isAllowedHotUpdatePath,
    isValidZipBuffer,
    listBackups,
    normalizeZipEntryPath,
    parseLatestAtomEntry,
    parseLatestTagFromJsDelivr,
    rollbackUpdate,
    sanitizeMirrorPrefix,
} from '../../plugins/prts-hot-updater/updater-core.mjs';

import {
    buildSanitizedIssueDraft,
    computeErrorFingerprint,
    isAutoReportEligible,
    sanitizeTelemetryText,
    validateWebhookUrl,
} from '../../plugins/prts-error-logger/auto-submit.mjs';

test('hot-updater whitelist protects user data, config, runtime, node_modules, and user third-party extensions', () => {
    assert.equal(isAllowedHotUpdatePath('public/script.js'), true);
    assert.equal(isAllowedHotUpdatePath('src/endpoints/chats.js'), true);
    assert.equal(isAllowedHotUpdatePath('plugins/prts-hot-updater/index.mjs'), true);
    assert.equal(isAllowedHotUpdatePath('public/scripts/extensions/third-party/arknights-ita-ui/index.js'), true);

    // Strictly forbidden paths
    assert.equal(isAllowedHotUpdatePath('data/default-user/settings.json'), false);
    assert.equal(isAllowedHotUpdatePath('config.yaml'), false);
    assert.equal(isAllowedHotUpdatePath('package.json'), false);
    assert.equal(isAllowedHotUpdatePath('runtime/node/node.exe'), false);
    assert.equal(isAllowedHotUpdatePath('node_modules/express/index.js'), false);
    assert.equal(isAllowedHotUpdatePath('android/app/build.gradle.kts'), false);
    assert.equal(isAllowedHotUpdatePath('public/scripts/extensions/third-party/JS-Slash-Runner/index.js'), false);
    assert.equal(isAllowedHotUpdatePath('public/scripts/extensions/third-party/ST-Prompt-Template/dist/index.js'), false);

    // Traversal protection
    assert.equal(normalizeZipEntryPath('PRTS-v2.3.0/../../etc/passwd'), null);
    assert.equal(normalizeZipEntryPath('PRTS-v2.3.0/public/script.js'), 'public/script.js');

    // Mirror URL validation
    assert.equal(sanitizeMirrorPrefix(''), '');
    assert.equal(sanitizeMirrorPrefix('https://ghproxy.example.com'), 'https://ghproxy.example.com/');
    assert.throws(() => sanitizeMirrorPrefix('http://insecure.example.com'));
    assert.throws(() => sanitizeMirrorPrefix('https://127.0.0.1:8000'));

    // Multi-channel fallback helpers for Android / China mobile networks
    const mobileCands = buildCandidateUrls('https://github.com/a/b/archive/refs/tags/v2.4.0.zip', {
        userMirror: 'https://custom.example.org',
        preferMirrorsFirst: true,
    });
    assert.equal(mobileCands[0].label, '自定义镜像');
    assert.equal(mobileCands[mobileCands.length - 1].label, 'GitHub 直连');
    assert.ok(mobileCands.length >= 3);

    assert.equal(compareSemverTags('v2.4.1', 'v2.4.0') > 0, true);
    assert.equal(compareSemverTags('v2.10.0', 'v2.9.9') > 0, true);
    assert.equal(compareSemverTags('v2.4.2', 'v2.4.3') > 0, false);
    assert.equal(parseLatestTagFromJsDelivr({ versions: [{ version: '2.3.2' }, { version: '2.4.0' }, { version: '2.3.1' }] }), 'v2.4.0');

    const atomRel = parseLatestAtomEntry('<feed><entry><id>tag:github.com,2008:Repository/1/v2.4.0</id><link href="https://github.com/a/b/releases/tag/v2.4.0"/><title>PRTS v2.4.0</title><updated>2026-12-28T00:00:00Z</updated></entry></feed>');
    assert.equal(atomRel?.tag, 'v2.4.0');
    const atomCommit = parseLatestAtomEntry('<feed><entry><id>tag:github.com,2008:Grit::Commit/5f177c7abcdef</id><title>feat: test</title></entry></feed>');
    assert.equal(atomCommit?.sha, '5f177c7');

    assert.equal(isValidZipBuffer(new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Array(20).fill(0)])), true);
    assert.equal(isValidZipBuffer(new TextEncoder().encode('<html>403 Forbidden</html>')), false);
});

test('applyZipUpdate updates whitelisted files, protects user data, blocks dependency changes, and rolls back cleanly', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-hotupd-'));
    const stRoot = path.join(tmp, 'app');
    const dataRoot = path.join(stRoot, 'data');
    try {
        fs.mkdirSync(path.join(stRoot, 'public/scripts/extensions/third-party/arknights-ita-ui'), { recursive: true });
        fs.mkdirSync(path.join(stRoot, 'public/scripts/extensions/third-party/ST-Prompt-Template'), { recursive: true });
        fs.mkdirSync(path.join(dataRoot, 'default-user'), { recursive: true });

        fs.writeFileSync(path.join(stRoot, 'package.json'), JSON.stringify({ dependencies: { express: '^4.21.0' } }));
        fs.writeFileSync(path.join(stRoot, 'config.yaml'), 'port: 8888\n');
        fs.writeFileSync(path.join(dataRoot, 'default-user/settings.json'), '{"user":"kept"}');
        fs.writeFileSync(path.join(stRoot, 'public/scripts/extensions/third-party/ST-Prompt-Template/index.js'), 'USER_EXT_ORIGINAL');
        fs.writeFileSync(path.join(stRoot, 'public/scripts/extensions/third-party/arknights-ita-ui/index.js'), 'OLD_UI_V1');

        // 1. Dependency change must abort before modifying any file
        const depZip = zipSync({
            'PRTS-v2.4.0/package.json': strToU8(JSON.stringify({ dependencies: { express: '^5.0.0' } })),
            'PRTS-v2.4.0/public/scripts/extensions/third-party/arknights-ita-ui/index.js': strToU8('SHOULD_NOT_WRITE'),
        });
        assert.throws(
            () => applyZipUpdate({ stRoot, dataRoot, zipBuffer: depZip, targetVersion: 'v2.4.0', previousVersion: 'v2.3.0' }),
            (err) => err.code === 'REQUIRES_FULL_PACKAGE',
        );
        assert.equal(fs.readFileSync(path.join(stRoot, 'public/scripts/extensions/third-party/arknights-ita-ui/index.js'), 'utf8'), 'OLD_UI_V1');

        // 2. Frontend-only zip update succeeds, ignores protected files, and creates a rollback snapshot
        const okZip = zipSync({
            'PRTS-v2.3.1/package.json': strToU8(JSON.stringify({ dependencies: { express: '^4.21.0' } })),
            'PRTS-v2.3.1/config.yaml': strToU8('port: 9999\n'),
            'PRTS-v2.3.1/data/default-user/settings.json': strToU8('{"user":"HACKED"}'),
            'PRTS-v2.3.1/public/scripts/extensions/third-party/ST-Prompt-Template/index.js': strToU8('OVERWRITTEN'),
            'PRTS-v2.3.1/public/scripts/extensions/third-party/arknights-ita-ui/index.js': strToU8('NEW_UI_V2'),
            'PRTS-v2.3.1/public/new-feature.js': strToU8('export const x = 1;'),
        });

        const res = applyZipUpdate({ stRoot, dataRoot, zipBuffer: okZip, targetVersion: 'v2.3.1', previousVersion: 'v2.3.0' });
        assert.equal(res.ok, true);
        assert.equal(res.changeInfo.kind, 'frontend-only');
        assert.equal(res.changeInfo.needsRestart, false);
        assert.equal(fs.readFileSync(path.join(stRoot, 'public/scripts/extensions/third-party/arknights-ita-ui/index.js'), 'utf8'), 'NEW_UI_V2');
        assert.equal(fs.readFileSync(path.join(stRoot, 'public/new-feature.js'), 'utf8'), 'export const x = 1;');
        // Protected user data & third-party extensions are untouched
        assert.equal(fs.readFileSync(path.join(stRoot, 'config.yaml'), 'utf8'), 'port: 8888\n');
        assert.equal(fs.readFileSync(path.join(dataRoot, 'default-user/settings.json'), 'utf8'), '{"user":"kept"}');
        assert.equal(fs.readFileSync(path.join(stRoot, 'public/scripts/extensions/third-party/ST-Prompt-Template/index.js'), 'utf8'), 'USER_EXT_ORIGINAL');

        const backups = listBackups(dataRoot);
        assert.equal(backups.length, 1);

        // 3. Rollback restores old file and deletes newly created file
        const rb = await rollbackUpdate({ stRoot, dataRoot });
        assert.equal(rb.ok, true);
        assert.equal(rb.restoredVersion, 'v2.3.0');
        assert.equal(fs.readFileSync(path.join(stRoot, 'public/scripts/extensions/third-party/arknights-ita-ui/index.js'), 'utf8'), 'OLD_UI_V1');
        assert.equal(fs.existsSync(path.join(stRoot, 'public/new-feature.js')), false);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

test('auto-submit filters upstream noise, deeply sanitizes secrets/paths, and deduplicates by fingerprint', () => {
    // Upstream API errors & external images must NOT trigger auto-bug issues
    assert.equal(isAutoReportEligible({ kind: 'unhandledrejection', message: 'Got response status 429' }).eligible, false);
    assert.equal(isAutoReportEligible({ kind: 'unhandledrejection', message: 'Got response status 500' }).eligible, false);
    assert.equal(isAutoReportEligible({ kind: 'resource-error', message: '资源加载失败: <img> https://kappa.lol/abc' }).eligible, false);
    assert.equal(isAutoReportEligible({ kind: 'console.error', message: '{}' }).eligible, false);

    // Real local script exception MUST be eligible
    assert.equal(isAutoReportEligible({
        kind: 'error',
        message: "TypeError: Cannot read properties of undefined (reading 'trim')",
        source: 'http://127.0.0.1:8000/scripts/world-info.js',
        stack: "TypeError: Cannot read properties of undefined\n    at getSortedEntries (http://127.0.0.1:8000/scripts/world-info.js:4605:12)",
    }).eligible, true);

    // Deep sanitization check
    const raw = 'Error at C:\\Users\\SecretDoctor\\PRTS with Bearer sk-abc1234567890 and https://my-private-proxy.example.org/v1?key=secret999';
    const clean = sanitizeTelemetryText(raw);
    assert.equal(clean.includes('SecretDoctor'), false);
    assert.equal(clean.includes('sk-abc1234567890'), false);
    assert.equal(clean.includes('my-private-proxy.example.org'), false);
    assert.equal(clean.includes('secret999'), false);

    // Stable fingerprint across line-number shifts
    const fp1 = computeErrorFingerprint({ kind: 'error', message: 'Boom at 12:34', stack: 'Error\n at fn (http://127.0.0.1:8000/a.js:10:2)' });
    const fp2 = computeErrorFingerprint({ kind: 'error', message: 'Boom at 99:88', stack: 'Error\n at fn (http://127.0.0.1:8000/a.js:55:9)' });
    assert.equal(fp1, fp2);

    const draft = buildSanitizedIssueDraft({ kind: 'error', message: raw, stack: '' }, { appVersion: 'v2.3.0' });
    assert.ok(draft.manualIssueUrl.startsWith('https://github.com/asdfgh1687790/PRTS-SillyTavern/issues/new?'));
    assert.equal(draft.body.includes('SecretDoctor'), false);

    // Webhook URL security validation
    assert.throws(() => validateWebhookUrl('http://evil.com/hook'));
    assert.throws(() => validateWebhookUrl('https://192.168.1.5/hook'));
    assert.equal(validateWebhookUrl('https://bug-relay.example.workers.dev'), 'https://bug-relay.example.workers.dev');

    // classifyChangedFiles sanity
    assert.equal(classifyChangedFiles(['public/script.js']).kind, 'frontend-only');
    assert.equal(classifyChangedFiles(['src/endpoints/chats.js']).kind, 'needs-restart');
    assert.equal(classifyChangedFiles(['public/script.js'], { depsChanged: true }).kind, 'full-package');
    assert.equal(dependenciesChanged({ dependencies: { a: '1' } }, { dependencies: { a: '1' } }), false);
    assert.equal(dependenciesChanged({ dependencies: { a: '1' } }, { dependencies: { a: '2' } }), true);
});

test('prts-error-logger auto-submits real local error to webhook once and deduplicates repeat within 24h', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-telemetry-e2e-'));
    const prevData = process.env.PRTS_DATA_ROOT;
    const prevLog = process.env.PRTS_LOG_ROOT;
    const prevAllowLocal = process.env.PRTS_ALLOW_LOCAL_WEBHOOK;

    process.env.PRTS_DATA_ROOT = path.join(tmpRoot, 'data');
    process.env.PRTS_LOG_ROOT = tmpRoot;
    process.env.PRTS_ALLOW_LOCAL_WEBHOOK = '1';

    // Mock Cloudflare Worker webhook server on localhost
    const received = [];
    const webhookServer = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            received.push(payload);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, issueNumber: 77, issueUrl: 'https://github.com/asdfgh1687790/PRTS-SillyTavern/issues/77', merged: false }));
        });
    });
    await new Promise((resolve) => webhookServer.listen(0, '127.0.0.1', resolve));
    const webhookUrl = `http://127.0.0.1:${webhookServer.address().port}/relay`;

    // Dynamically import with unique query string so env vars take effect cleanly
    const loggerMod = await import(`../../plugins/prts-error-logger/index.mjs?t=${Date.now()}`);
    const app = express();
    const router = express.Router();
    await loggerMod.init(router);
    app.use('/api/plugins/prts-error-logger', router);
    const appServer = http.createServer(app);
    await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${appServer.address().port}/api/plugins/prts-error-logger`;

    try {
        // Enable auto-submit pointing to local mock webhook
        const cfgRes = await fetch(`${base}/telemetry/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ autoSubmitEnabled: true, webhookUrl }),
        });
        assert.equal(cfgRes.status, 200);

        // Send an upstream 500 -> should be ignored (not sent to webhook)
        await fetch(`${base}/report`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'unhandledrejection', message: 'Got response status 500' }),
        });
        await new Promise((r) => setTimeout(r, 120));
        assert.equal(received.length, 0);

        // Send a real local error containing a username & key -> must be auto-submitted sanitized
        const realBug = {
            kind: 'error',
            message: 'ReferenceError: foo is not defined at C:\\Users\\DoctorSecret\\app.js with sk-testsecret999999',
            source: 'http://127.0.0.1:8000/script.js',
            stack: 'ReferenceError: foo is not defined\n    at init (http://127.0.0.1:8000/script.js:123:4)',
        };
        await fetch(`${base}/report`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(realBug),
        });
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(received.length, 1);
        assert.equal(received[0].body.includes('DoctorSecret'), false);
        assert.equal(received[0].body.includes('sk-testsecret999999'), false);

        // Send the exact same bug again -> must be deduplicated (24h window)
        await fetch(`${base}/report`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(realBug),
        });
        await new Promise((r) => setTimeout(r, 150));
        assert.equal(received.length, 1);
    } finally {
        await loggerMod.exit();
        await new Promise((r) => appServer.close(r));
        await new Promise((r) => webhookServer.close(r));
        if (prevData === undefined) delete process.env.PRTS_DATA_ROOT; else process.env.PRTS_DATA_ROOT = prevData;
        if (prevLog === undefined) delete process.env.PRTS_LOG_ROOT; else process.env.PRTS_LOG_ROOT = prevLog;
        if (prevAllowLocal === undefined) delete process.env.PRTS_ALLOW_LOCAL_WEBHOOK; else process.env.PRTS_ALLOW_LOCAL_WEBHOOK = prevAllowLocal;
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});
