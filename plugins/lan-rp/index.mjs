import express from 'express';
import path from 'node:path';
import { HttpError, RoomService } from './room-service.mjs';
import { PlayerServer, sendError } from './player-server.mjs';

export const info = {
    id: 'lan-rp',
    name: 'LAN Multiplayer RP',
    description: 'Owner-controlled LAN roleplay rooms with isolated player credentials and staged host generation.',
};

/** Authentication and the user root are supplied by SillyTavern, never by request JSON. */
export function createHostRouter({ service = new RoomService(), playerServer = new PlayerServer(service) } = {}) {
    const router = express.Router();
    router.use((req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        if (typeof req.user?.profile?.handle !== 'string' || !req.user.profile.handle || typeof req.user?.directories?.root !== 'string' || !req.user.directories.root) {
            return next(new HttpError(401, 'Authenticated owner required'));
        }
        next();
    });
    router.use(express.json({ limit: '512kb', strict: true }));
    router.use((req, res, next) => {
        if (req.method === 'POST' && (!req.is('application/json') || !req.body || typeof req.body !== 'object' || Array.isArray(req.body))) return next(new HttpError(400, 'Expected a JSON object'));
        if (req.method === 'POST' && Buffer.byteLength(JSON.stringify(req.body)) > 512 * 1024) return next(new HttpError(413, 'Request body too large'));
        next();
    });
    const route = handler => async (req, res, next) => {
        try {
            res.json(await handler(req));
        } catch (error) {
            next(error);
        }
    };
    const load = async req => {
        const owner = req.user.profile.handle;
        await service.loadOwner(owner, path.join(req.user.directories.root, 'lan-rp'));
        return owner;
    };
    router.get('/status', route(() => playerServer.status()));
    router.post('/listener', route(async req => playerServer.start(req.user.profile.handle, req.body)));
    router.get('/rooms', route(async req => ({ rooms: service.list(await load(req)) })));
    router.post('/rooms', route(async req => service.create(await load(req), req.body)));
    router.get('/rooms/:id', route(async req => ({ room: service.get(await load(req), req.params.id) })));
    for (const method of ['action', 'claim', 'heartbeat', 'result', 'fail']) {
        router.post(`/rooms/:id/${method}`, route(async req => service[method](await load(req), req.params.id, req.body)));
    }
    router.use((req, res, next) => next(new HttpError(404, 'Not found')));
    router.use(sendError);
    return router;
}

let playerServer;

export async function init(router) {
    const service = new RoomService();
    playerServer = new PlayerServer(service);
    router.use(createHostRouter({ service, playerServer }));
}

export async function exit() {
    await playerServer?.close();
    playerServer = undefined;
}
