import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { getMessageDepth } from '../../public/scripts/message-depth.js';
import { StructuredCloneMap } from '../../public/scripts/util/StructuredCloneMap.js';
import { RoomService } from '../../plugins/lan-rp/room-service.mjs';
import { runSerialOperation } from '../../plugins/prts-proxy-hub/operation-queue.mjs';

function getOriginalDepth(messages, messageId) {
    const usableMessages = messages
        .map((message, index) => ({ message, index }))
        .filter(item => !item.message.is_system);
    const indexOf = usableMessages.findIndex(item => item.index === Number(messageId));
    return messageId >= 0 && indexOf !== -1 ? usableMessages.length - indexOf - 1 : undefined;
}

test('getMessageDepth matches upstream behavior on dense, sparse, coercion, and dynamic mutation cases', () => {
    for (let length = 0; length <= 8; length++) {
        const combinations = 2 ** length;
        for (let mask = 0; mask < combinations; mask++) {
            const messages = Array.from({ length }, (_, idx) => ({ is_system: Boolean(mask & (1 << idx)) }));
            for (let messageId = -1; messageId <= length; messageId++) {
                assert.equal(getMessageDepth(messages, messageId), getOriginalDepth(messages, messageId));
            }
        }
    }

    const sparse = [];
    sparse.length = 5;
    sparse[0] = { is_system: false };
    sparse[2] = { is_system: true };
    sparse[4] = { is_system: false };
    for (let messageId = -1; messageId <= 5; messageId++) {
        assert.equal(getMessageDepth(sparse, messageId), getOriginalDepth(sparse, messageId));
    }

    const coercions = [{ is_system: false }, { is_system: false }, { is_system: true }];
    for (const messageId of [0, 1, 2, 3, -1, 0.5, '0', '1', '', null, undefined, NaN]) {
        assert.equal(getMessageDepth(coercions, messageId), getOriginalDepth(coercions, messageId));
    }

    // Dynamic in-place mutation check (must read live chat state, never stale snapshot)
    const live = [{ is_system: false }, { is_system: false }, { is_system: false }];
    assert.equal(getMessageDepth(live, 1), 1);
    live[2].is_system = true;
    assert.equal(getMessageDepth(live, 1), 0);
    live[2].is_system = false;
    assert.equal(getMessageDepth(live, 1), 1);
});

test('getMessageDepth never reads earlier prefix messages for recent floors', () => {
    const count = 10000;
    const messages = Array.from({ length: count }, () => ({ is_system: false }));
    let earlierReads = 0;
    for (let i = 0; i < count - 2; i++) {
        Object.defineProperty(messages, i, {
            configurable: true,
            get() {
                earlierReads++;
                return { is_system: false };
            },
        });
    }
    assert.equal(getMessageDepth(messages, count - 2), 1);
    assert.equal(earlierReads, 0);
});

test('StructuredCloneMap supports bounded LRU eviction while preserving deep-clone isolation', () => {
    const cache = new StructuredCloneMap({ cloneOnGet: true, cloneOnSet: false, maxSize: 2 });
    cache.set('a', { entries: { 1: { content: 'A' } } });
    cache.set('b', { entries: { 1: { content: 'B' } } });

    // Touch 'a' so 'b' becomes least-recently-used
    const gotA = cache.get('a');
    gotA.entries[1].content = 'MUTATED';
    assert.equal(cache.get('a').entries[1].content, 'A');

    cache.set('c', { entries: { 1: { content: 'C' } } });
    assert.equal(cache.size, 2);
    assert.equal(cache.has('b'), false);
    assert.equal(cache.has('a'), true);
    assert.equal(cache.has('c'), true);
    assert.equal(cache.get('missing'), undefined);
});

test('lan-rp RoomService isolates corrupted and incomplete records without modifying them', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'prts-lanrp-'));
    try {
        const ownerDir = path.join(dir, 'alice', 'lan-rp');
        const svc = new RoomService();
        await svc.loadOwner('alice', ownerDir);
        const created = await svc.create('alice', {
            title: 'Healthy Room',
            setting: 'Demo',
            chat: { characterId: 'hero.png', chatId: 'chat-1' },
            players: [{ name: 'P1', character: 'C1', secret: '' }],
        });

        const badPath = path.join(ownerDir, '11111111-1111-4111-8111-111111111111.json');
        const badContent = '{corrupted json';
        await fs.writeFile(badPath, badContent);

        const incompletePath = path.join(ownerDir, '22222222-2222-4222-8222-222222222222.json');
        const incompleteContent = JSON.stringify({ owner: 'alice', room: { id: '22222222-2222-4222-8222-222222222222' } });
        await fs.writeFile(incompletePath, incompleteContent);

        const reloaded = new RoomService();
        await reloaded.loadOwner('alice', ownerDir);
        assert.equal(reloaded.list('alice').length, 1);
        assert.equal(reloaded.get('alice', created.room.id).title, 'Healthy Room');
        assert.equal(await fs.readFile(badPath, 'utf8'), badContent);
        assert.equal(await fs.readFile(incompletePath, 'utf8'), incompleteContent);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('prts-proxy-hub runSerialOperation serializes same proxy key and recovers after failure', async () => {
    const queues = new Map();
    const order = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });

    const p1 = runSerialOperation(queues, 'robin2api', async () => {
        order.push('r1-start');
        await gate;
        order.push('r1-fail');
        throw new Error('boom');
    });
    const p2 = runSerialOperation(queues, 'robin2api', async () => {
        order.push('r2');
        return 'ok';
    });
    const p3 = runSerialOperation(queues, 'autoclaw2api', async () => {
        order.push('a1');
    });

    await p3;
    assert.deepEqual(order, ['r1-start', 'a1']);
    release();
    await assert.rejects(p1, /boom/);
    assert.equal(await p2, 'ok');
    assert.deepEqual(order, ['r1-start', 'a1', 'r1-fail', 'r2']);
    assert.equal(queues.size, 0);
});
