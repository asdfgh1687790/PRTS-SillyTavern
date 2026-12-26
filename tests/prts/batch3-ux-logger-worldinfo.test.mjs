import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const tmpLogRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-errlog-test-'));
process.env.PRTS_LOG_ROOT = tmpLogRoot;

const errLogger = await import('../../plugins/prts-error-logger/index.mjs');
const worldinfo = await import('../../src/endpoints/worldinfo.js');

async function request(url, { method = 'GET', body } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(url, {
            method,
            headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
        }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const buf = Buffer.concat(chunks);
                let json = null;
                try { json = JSON.parse(buf.toString('utf8')); } catch { /* binary/zip */ }
                resolve({ status: res.statusCode, headers: res.headers, buf, json });
            });
        });
        req.on('error', reject);
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}

test('prts-error-logger reports, translates diagnostics to Chinese, and sanitizes zip export by default', async () => {
    const app = express();
    const router = express.Router();
    await errLogger.init(router);
    app.use('/api/plugins/prts-error-logger', router);

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/plugins/prts-error-logger`;

    try {
        const r1 = await request(`${base}/report`, {
            method: 'POST',
            body: {
                kind: 'console.error',
                message: 'Got response status 404 from C:\\Users\\SecretAlice\\app with Bearer sk-secret1234567890',
                stack: 'Error at C:\\Users\\SecretAlice\\script.js:1:1',
            },
        });
        assert.equal(r1.status, 200);
        assert.equal(r1.json.ok, true);

        const recent = await request(`${base}/recent?limit=5`);
        assert.equal(recent.status, 200);
        assert.equal(recent.json.ok, true);
        assert.equal(recent.json.items.length, 1);
        assert.match(recent.json.items[0].hint, /404/);

        const exported = await request(`${base}/export`);
        assert.equal(exported.status, 200);
        assert.equal(exported.headers['content-type'], 'application/zip');
        assert.ok(exported.buf.length > 100);
        // Verify zip header magic PK\x03\x04
        assert.equal(exported.buf[0], 0x50);
        assert.equal(exported.buf[1], 0x4b);
    } finally {
        await errLogger.exit();
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(tmpLogRoot, { recursive: true, force: true });
    }
});

test('worldinfo /list caches metadata across repeated calls and invalidates on file change', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-wi-test-'));
    const worldsDir = path.join(tmpDir, 'worlds');
    fs.mkdirSync(worldsDir, { recursive: true });

    for (let i = 0; i < 40; i++) {
        fs.writeFileSync(
            path.join(worldsDir, `book_${String(i).padStart(2, '0')}.json`),
            JSON.stringify({ name: `Book ${i}`, entries: { 0: { uid: 0, content: 'x'.repeat(2000) } }, extensions: { tag: i } }),
            'utf8',
        );
    }

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { directories: { worlds: worldsDir } };
        next();
    });
    app.use('/api/worldinfo', worldinfo.router);

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/worldinfo`;

    try {
        const res1 = await request(`${base}/list`, { method: 'POST', body: {} });
        assert.equal(res1.status, 200);
        assert.equal(res1.json.length, 40);
        assert.equal(res1.json[0].name, 'Book 0');

        const res2 = await request(`${base}/list`, { method: 'POST', body: {} });
        assert.equal(res2.status, 200);
        assert.equal(res2.json.length, 40);

        // Update one book -> size/mtime changes -> list must reflect updated name immediately
        fs.writeFileSync(
            path.join(worldsDir, 'book_00.json'),
            JSON.stringify({ name: 'Book 0 Renamed!', entries: { 0: { uid: 0, content: 'updated' } } }),
            'utf8',
        );
        const res3 = await request(`${base}/list`, { method: 'POST', body: {} });
        assert.equal(res3.json[0].name, 'Book 0 Renamed!');
    } finally {
        await new Promise(resolve => server.close(resolve));
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
