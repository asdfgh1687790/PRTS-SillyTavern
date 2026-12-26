import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import writeFileAtomic from 'write-file-atomic';

export class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function check(condition, message, status = 400) {
    if (!condition) throw new HttpError(status, message);
}

function text(value, name, limit = 4000, required = false) {
    check(typeof value === 'string' && value.length <= limit && (!required || value.trim().length > 0), `Invalid ${name}`);
    return value;
}

function object(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function digest(token) {
    return createHash('sha256').update(token).digest('hex');
}

function newRound(number) {
    return { id: randomUUID(), number, status: 'collecting', stage: 'preprocess', inputs: [], prepared: null, draft: '', error: '', lease: null };
}

function maybeStart(room) {
    const active = room.players.filter(player => player.active);
    if (room.current.status === 'collecting' && active.length && active.every(player => room.current.inputs.some(input => input.playerId === player.id))) {
        room.current.status = 'running';
    }
}

/** All disk mutations are serialized per owner and committed before becoming visible. */
export class RoomService {
    constructor({ now = Date.now, leaseMs = 90000 } = {}) {
        this.now = now;
        this.leaseMs = leaseMs;
        this.owners = new Map();
    }

    async loadOwner(owner, directory) {
        text(owner, 'owner', 256, true);
        const resolved = path.resolve(directory);
        let entry = this.owners.get(owner);
        if (entry) {
            check(entry.directory === resolved, 'Owner directory mismatch', 403);
            await entry.ready;
            return;
        }
        entry = { directory: resolved, records: new Map(), tail: Promise.resolve() };
        this.owners.set(owner, entry);
        entry.ready = (async () => {
            await fs.mkdir(resolved, { recursive: true, mode: 0o700 });
            for (const filename of await fs.readdir(resolved)) {
                if (!/^[0-9a-f-]{36}\.json$/.test(filename)) continue;
                const filePath = path.join(resolved, filename);
                const content = await fs.readFile(filePath, 'utf8');
                let record;
                try {
                    record = JSON.parse(content);
                    check(
                        object(record)
                        && record.owner === owner
                        && object(record.room)
                        && typeof record.room.id === 'string'
                        && `${record.room.id}.json` === filename
                        && object(record.room.current)
                        && Array.isArray(record.room.players)
                        && Array.isArray(record.room.history)
                        && object(record.room.chat)
                        && object(record.credentials)
                        && object(record.queue)
                        && object(record.operations)
                        && Number.isInteger(record.room.version),
                        'Invalid persisted room',
                        500,
                    );
                } catch (error) {
                    // Keep invalid files untouched so they can be inspected or restored manually.
                    console.warn(`[lan-rp] Skipping invalid room record ${filename}: ${error.message}`);
                    continue;
                }
                // Workers belong to a running host session. Never restore their authority after restart.
                if (record.room.current.lease) {
                    record.room.current.lease = null;
                    record.room.version++;
                    await writeFileAtomic(filePath, JSON.stringify(record), { mode: 0o600 });
                }
                entry.records.set(record.room.id, record);
            }
            entry.loaded = true;
        })();
        try {
            await entry.ready;
        } catch (error) {
            this.owners.delete(owner);
            throw error;
        }
    }

    owner(owner) {
        const entry = this.owners.get(owner);
        check(entry, 'Owner rooms have not been loaded', 404);
        return entry;
    }

    list(owner) {
        return [...this.owner(owner).records.values()].map(({ room }) => structuredClone({ id: room.id, title: room.title, chat: room.chat, current: room.current, version: room.version }));
    }

    get(owner, id) {
        const record = this.owner(owner).records.get(id);
        check(record, 'Room not found', 404);
        return structuredClone(record.room);
    }

    hasOtherOwnerRooms(owner) {
        return [...this.owners.entries()].some(([handle, entry]) => handle !== owner && (!entry.loaded || entry.records.size > 0));
    }

    async transaction(owner, id, update) {
        const entry = this.owner(owner);
        const operation = entry.tail.then(async () => {
            const previous = id ? entry.records.get(id) : null;
            check(!id || previous, 'Room not found', 404);
            const record = previous ? structuredClone(previous) : null;
            const value = await update(record);
            const next = value.record || record;
            if (!value.unchanged) {
                next.room.version++;
                await writeFileAtomic(path.join(entry.directory, `${next.room.id}.json`), JSON.stringify(next), { mode: 0o600 });
                entry.records.set(next.room.id, next);
            }
            const response = { ...value, room: structuredClone(next.room) };
            delete response.record;
            delete response.unchanged;
            return response;
        });
        entry.tail = operation.catch(() => {});
        return operation;
    }

    async create(owner, body) {
        check(object(body), 'Invalid room');
        text(body.title, 'title', 200, true);
        text(body.setting ?? '', 'setting', 16000);
        check(object(body.chat), 'Invalid chat');
        text(body.chat.characterId, 'characterId', 256, true);
        text(body.chat.chatId, 'chatId', 512, true);
        check(Array.isArray(body.players) && body.players.length >= 1 && body.players.length <= 12, 'Expected 1 to 12 players');
        const credentials = {};
        const invites = [];
        const players = body.players.map(player => {
            check(object(player), 'Invalid player');
            const id = randomUUID();
            const token = randomBytes(32).toString('base64url');
            credentials[id] = digest(token);
            invites.push({ playerId: id, name: text(player.name, 'name', 100, true), token });
            return { id, name: player.name, character: text(player.character ?? '', 'character', 8000), secret: text(player.secret ?? '', 'secret', 8000), active: true };
        });
        const room = { id: randomUUID(), title: body.title, setting: body.setting ?? '', chat: { characterId: body.chat.characterId, chatId: body.chat.chatId }, players, version: 0, worldSummary: '', knowledge: Object.fromEntries(players.map(player => [player.id, ''])), current: newRound(1), history: [] };
        return this.transaction(owner, null, () => ({ record: { owner, room, credentials, queue: {}, operations: {} }, invites }));
    }

    async action(owner, id, body) {
        check(object(body), 'Invalid action');
        return this.transaction(owner, id, record => {
            const room = record.room;
            const round = room.current;
            if (body.action === 'rotateToken') {
                check(room.players.some(player => player.id === body.playerId), 'Player not found', 404);
                const token = randomBytes(32).toString('base64url');
                record.credentials[body.playerId] = digest(token);
                return { token };
            }
            if (body.action === 'setActive') {
                check(round.status === 'collecting', 'Player activity can only change while collecting', 409);
                const player = room.players.find(player => player.id === body.playerId);
                check(player, 'Player not found', 404);
                check(typeof body.active === 'boolean', 'Invalid active');
                player.active = body.active;
                maybeStart(room);
                return {};
            }
            if (body.action === 'start') {
                check(round.status === 'collecting', 'Round is not collecting', 409);
                check(round.inputs.length > 0, 'At least one submission is required', 409);
                round.status = 'running';
            } else if (body.action === 'pause' || body.action === 'cancel') {
                round.status = 'paused';
                round.lease = null;
            } else if (body.action === 'resume' || body.action === 'retry') {
                check(['paused', 'failed'].includes(round.status), 'Round is not paused or failed', 409);
                round.status = round.inputs.length ? 'running' : 'collecting';
                round.error = '';
                round.lease = null;
            } else {
                throw new HttpError(400, 'Unknown action');
            }
            return {};
        });
    }

    async claim(owner, id, body) {
        text(body?.workerId, 'workerId', 128, true);
        return this.transaction(owner, id, record => {
            const round = record.room.current;
            if (round.status !== 'running') return { task: null, unchanged: true };
            if (round.lease && round.lease.expiresAt > this.now()) {
                if (round.lease.workerId !== body.workerId) return { task: null, unchanged: true };
                return { task: { roomId: id, roundId: round.id, stage: round.stage, leaseId: round.lease.id }, unchanged: true };
            } else {
                round.lease = { id: randomUUID(), workerId: body.workerId, expiresAt: this.now() + this.leaseMs };
            }
            return { task: { roomId: id, roundId: round.id, stage: round.stage, leaseId: round.lease.id } };
        });
    }

    validateLease(record, body) {
        const round = record.room.current;
        check(body && round.status === 'running' && body.roundId === round.id && round.lease && body.workerId === round.lease.workerId && body.leaseId === round.lease.id && round.lease.expiresAt > this.now(), 'Invalid or expired lease', 409);
        return round;
    }

    async heartbeat(owner, id, body) {
        return this.transaction(owner, id, record => {
            const round = this.validateLease(record, body);
            round.lease.expiresAt = this.now() + this.leaseMs;
            return {};
        });
    }

    async fail(owner, id, body) {
        return this.transaction(owner, id, record => {
            const round = this.validateLease(record, body);
            round.error = text(body.error, 'error', 4000, true);
            round.status = 'failed';
            round.lease = null;
            return {};
        });
    }

    async result(owner, id, body) {
        return this.transaction(owner, id, record => {
            const room = record.room;
            const round = this.validateLease(record, body);
            check(body.stage === round.stage, 'Stage mismatch', 409);
            const result = body.result;
            const ids = new Set(room.players.map(player => player.id));
            if (round.stage === 'preprocess') {
                check(object(result), 'Invalid preprocess result');
                const summary = text(result.summary, 'summary', 32000);
                check(result.actions === undefined || Array.isArray(result.actions), 'Invalid actions');
                const seen = new Set();
                const actions = (result.actions ?? []).map(action => {
                    check(object(action) && ids.has(action.playerId) && !seen.has(action.playerId), 'Unknown or duplicate action player');
                    seen.add(action.playerId);
                    const input = round.inputs.find(input => input.playerId === action.playerId);
                    return { playerId: action.playerId, intent: text(action.intent ?? input?.action ?? '', 'intent', 8000), spoken: text(action.spoken ?? input?.dialogue ?? '', 'spoken', 8000), privateIntent: text(action.privateIntent ?? input?.thought ?? '', 'privateIntent', 8000) };
                });
                for (const input of round.inputs) {
                    if (!seen.has(input.playerId)) actions.push({ playerId: input.playerId, intent: input.action, spoken: input.dialogue, privateIntent: input.thought });
                }
                check(result.conflicts === undefined || (Array.isArray(result.conflicts) && result.conflicts.length <= 100), 'Invalid conflicts');
                round.prepared = { summary, actions, conflicts: (result.conflicts ?? []).map(value => text(value, 'conflict', 4000)) };
                round.stage = 'main';
            } else if (round.stage === 'main') {
                round.draft = text(result, 'main result', 200000, true);
                round.stage = 'postprocess';
            } else {
                check(object(result) && object(result.private) && object(result.knowledge), 'Invalid postprocess result');
                const output = { public: text(result.public, 'public', 100000), private: {}, worldSummary: text(result.worldSummary, 'worldSummary', 64000), knowledge: {} };
                for (const key of [...Object.keys(result.private), ...Object.keys(result.knowledge)]) check(ids.has(key), 'Unknown output player');
                for (const player of room.players) {
                    check(Object.hasOwn(result.private, player.id), 'Missing private player output');
                    output.private[player.id] = text(result.private[player.id], 'private output', 32000);
                    output.knowledge[player.id] = Object.hasOwn(result.knowledge, player.id) ? text(result.knowledge[player.id], 'knowledge', 32000) : room.knowledge[player.id];
                }
                check(output.public.trim() || Object.values(output.private).some(value => value.trim()), 'Publication must contain public or private content');
                room.history.push({ id: round.id, number: round.number, draft: round.draft, output, inputs: round.inputs, prepared: round.prepared });
                room.worldSummary = output.worldSummary;
                room.knowledge = output.knowledge;
                room.current = newRound(round.number + 1);
                room.current.inputs = Object.entries(record.queue).map(([playerId, input]) => ({ playerId, ...input }));
                record.queue = {};
                maybeStart(room);
            }
            round.lease = null;
            round.error = '';
            return {};
        });
    }

    authenticate(token) {
        check(typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token), 'Invalid credential', 401);
        const hash = digest(token);
        for (const [owner, entry] of this.owners) {
            for (const [id, record] of entry.records) {
                const playerId = Object.keys(record.credentials).find(playerId => record.credentials[playerId] === hash);
                if (playerId) return { owner, id, playerId, record };
            }
        }
        throw new HttpError(401, 'Invalid credential');
    }

    state(record, playerId) {
        const room = record.room;
        const player = room.players.find(player => player.id === playerId);
        const { id, number, status, stage } = room.current;
        const queued = Object.hasOwn(record.queue, playerId);
        const input = record.queue[playerId] ?? room.current.inputs.find(input => input.playerId === playerId);
        const submission = input ? Object.fromEntries(['dialogue', 'action', 'thought', 'whisperTo', 'whisper'].map(key => [key, input[key]])) : null;
        return structuredClone({ room: { id: room.id, title: room.title, setting: room.setting, version: room.version, current: { id, number, status, stage }, players: room.players.map(player => ({ id: player.id, name: player.name, active: player.active, submitted: room.current.inputs.some(input => input.playerId === player.id) })) }, self: { id: player.id, name: player.name, character: player.character, secret: player.secret, knowledge: room.knowledge[playerId] }, submission, queued, history: room.history.map(round => ({ roundId: round.id, number: round.number, public: round.output.public, private: round.output.private[playerId] })) });
    }

    playerState(token) {
        const { record, playerId } = this.authenticate(token);
        return this.state(record, playerId);
    }

    async submit(token, body) {
        const auth = this.authenticate(token);
        check(object(body), 'Invalid submission');
        text(body.operationId, 'operationId', 128, true);
        const input = Object.fromEntries(['dialogue', 'action', 'thought', 'whisperTo', 'whisper'].map(key => [key, text(body[key] ?? '', key, key === 'whisperTo' ? 128 : 4000)]));
        check(['dialogue', 'action', 'thought', 'whisper'].some(key => input[key].trim()), 'At least one submission field must be nonempty');
        const transaction = await this.transaction(auth.owner, auth.id, record => {
            // Rotation and submission share the owner lock; recheck credentials after acquiring it.
            check(record.credentials[auth.playerId] === digest(token), 'Invalid credential', 401);
            const room = record.room;
            const operations = record.operations[auth.playerId] ??= [];
            const fingerprint = digest(JSON.stringify({ roundId: body.roundId, ...input }));
            const previous = operations.find(operation => operation.id === body.operationId);
            if (previous) {
                check(previous.fingerprint === fingerprint, 'operationId already used for another submission', 409);
                return { unchanged: true };
            }
            check(body.roundId === room.current.id, 'Round is no longer current; refresh state', 409);
            check(room.players.find(player => player.id === auth.playerId)?.active, 'Player is inactive', 403);
            check(!input.whisperTo || room.players.some(player => player.id === input.whisperTo), 'Unknown whisper recipient');
            if (room.current.status === 'collecting') {
                room.current.inputs = room.current.inputs.filter(input => input.playerId !== auth.playerId);
                room.current.inputs.push({ playerId: auth.playerId, ...input });
                maybeStart(room);
            } else {
                record.queue[auth.playerId] = input;
            }
            operations.push({ id: body.operationId, fingerprint });
            return {};
        });
        // Project the committed snapshot, including if another operation follows immediately.
        const record = { ...auth.record, room: transaction.room };
        const latest = this.owner(auth.owner).records.get(auth.id);
        return this.state(latest ?? record, auth.playerId);
    }
}
