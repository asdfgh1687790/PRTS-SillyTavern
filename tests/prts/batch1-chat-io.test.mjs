import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.SILLYTAVERN_BACKUPS_CHAT_ENABLED = 'false';
process.env.SILLYTAVERN_BACKUPS_CHAT_MAXTOTALBACKUPS = '-1';
process.env.SILLYTAVERN_BACKUPS_CHAT_THROTTLEINTERVAL = '0';
process.env.SILLYTAVERN_BACKUPS_CHAT_CHECKINTEGRITY = 'false';

const chats = await import('../../src/endpoints/chats.js');

function makeChatJsonl(count = 2) {
    const rows = [
        JSON.stringify({ user_name: 'User', character_name: 'Char', chat_metadata: { note: 'meta', integrity: 'slug-1' } }),
    ];
    for (let i = 1; i <= count; i++) {
        rows.push(JSON.stringify({
            name: i % 2 ? 'Char' : 'User',
            is_user: i % 2 === 0,
            mes: `Message #${i}`,
            send_date: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`,
        }));
    }
    return rows.join('\n');
}

test('readChatJsonArray matches getChatData for normal, CRLF, BOM, empty, and corrupted-line chats', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-chat-fast-'));
    try {
        const normalPath = path.join(tmpDir, 'normal.jsonl');
        fs.writeFileSync(normalPath, makeChatJsonl(50), 'utf8');
        const parsedFast = JSON.parse(await chats.readChatJsonArray(normalPath));
        assert.deepEqual(parsedFast, chats.getChatData(normalPath));

        const crlfBomPath = path.join(tmpDir, 'crlf-bom.jsonl');
        fs.writeFileSync(crlfBomPath, '\uFEFF' + makeChatJsonl(5).replaceAll('\n', '\r\n') + '\r\n\r\n', 'utf8');
        const parsedCrlf = JSON.parse(await chats.readChatJsonArray(crlfBomPath));
        assert.equal(parsedCrlf.length, 6);
        assert.equal(parsedCrlf[0].chat_metadata.note, 'meta');
        assert.equal(parsedCrlf[5].mes, 'Message #5');

        const corruptPath = path.join(tmpDir, 'corrupt.jsonl');
        fs.writeFileSync(corruptPath, makeChatJsonl(3) + '\n{"truncated": true\nnull\nfalse\n' + JSON.stringify({ name: 'User', mes: 'After bad' }), 'utf8');
        assert.deepEqual(JSON.parse(await chats.readChatJsonArray(corruptPath)), chats.getChatData(corruptPath));

        const missingPath = path.join(tmpDir, 'missing.jsonl');
        assert.deepEqual(JSON.parse(await chats.readChatJsonArray(missingPath)), []);
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('getChatInfo fast buffer scan + cache handles metadata, corruption, deletion, and invalidation on edit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-chat-info-'));
    try {
        const chatPath = path.join(tmpDir, 'sample.jsonl');
        fs.writeFileSync(chatPath, makeChatJsonl(20), 'utf8');

        const info1 = await chats.getChatInfo(chatPath, { avatar: 'A.png' }, true);
        assert.equal(info1.chat_items, 20);
        assert.equal(info1.mes, 'Message #20');
        assert.equal(info1.chat_metadata.note, 'meta');
        assert.equal(info1.avatar, 'A.png');
        assert.equal(info1.match, true);

        // Cached hit with different additionalData must not leak previous additionalData
        const info2 = await chats.getChatInfo(chatPath, { group: 'G1' }, true);
        assert.equal(info2.group, 'G1');
        assert.equal(info2.avatar, undefined);
        assert.equal(info2.chat_items, 20);

        // Appending a new message changes size -> cache must invalidate immediately
        fs.appendFileSync(chatPath, '\n' + JSON.stringify({ name: 'Char', is_user: false, mes: 'Latest 21', send_date: '2026-01-02T00:00:00.000Z' }), 'utf8');
        const info3 = await chats.getChatInfo(chatPath, {}, false);
        assert.equal(info3.chat_items, 21);
        assert.equal(info3.mes, 'Latest 21');

        // Truncated last line degraded preview matches upstream behavior
        const brokenPath = path.join(tmpDir, 'broken.jsonl');
        fs.writeFileSync(brokenPath, makeChatJsonl(2) + '\n{"name": "User", "mes": "cut', 'utf8');
        const brokenInfo = await chats.getChatInfo(brokenPath);
        assert.equal(brokenInfo.chat_items, 2);
        assert.equal(brokenInfo.mes, '[The message is empty]');
        assert.equal(brokenInfo.match, true);

        // Missing file
        const gone = await chats.getChatInfo(path.join(tmpDir, 'gone.jsonl'));
        assert.deepEqual(gone, { match: false });
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('trySaveChat writes asynchronously and invalidates getChatInfo cache', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-chat-save-'));
    try {
        const chatPath = path.join(tmpDir, 'saved.jsonl');
        const initial = [
            { user_name: 'U', character_name: 'C', chat_metadata: {} },
            { name: 'C', is_user: false, mes: 'One' },
        ];
        await chats.trySaveChat(initial, chatPath, true, 'user', 'C', tmpDir);
        const info1 = await chats.getChatInfo(chatPath);
        assert.equal(info1.chat_items, 1);
        assert.equal(info1.mes, 'One');

        const updated = [...initial, { name: 'U', is_user: true, mes: 'Two' }];
        await chats.trySaveChat(updated, chatPath, true, 'user', 'C', tmpDir);
        const info2 = await chats.getChatInfo(chatPath);
        assert.equal(info2.chat_items, 2);
        assert.equal(info2.mes, 'Two');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
