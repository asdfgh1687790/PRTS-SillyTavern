import express from 'express';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from './room-service.mjs';

function ipv4(address) {
    if (typeof address !== 'string' || !/^\d+\.\d+\.\d+\.\d+$/.test(address)) return null;
    const parts = address.split('.').map(Number);
    if (parts.some(part => part < 0 || part > 255)) return null;
    return parts.reduce((value, part) => ((value << 8) | part) >>> 0, 0);
}

function isPrivate(address) {
    const value = ipv4(address);
    return value !== null && ((value >>> 24) === 10 || (value >>> 20) === 0xac1 || (value >>> 16) === 0xc0a8);
}

function isLoopback(address) {
    const value = ipv4(address);
    return value !== null && (value >>> 24) === 127;
}

const messages = new Map([
    ['Owner directory mismatch', '用户存储目录不匹配。'],
    ['Owner rooms have not been loaded', '请先加载房间列表。'],
    ['Room not found', '房间不存在或无权访问。'],
    ['Player not found', '玩家不存在。'],
    ['Expected 1 to 12 players', '房间需要 1 至 12 名玩家。'],
    ['Round is not collecting', '当前回合不在收集阶段。'],
    ['At least one submission is required', '至少需要一名玩家提交行动。'],
    ['Round is not paused or failed', '当前回合未暂停，也未失败。'],
    ['Player activity can only change while collecting', '只能在收集阶段启用或停用玩家。'],
    ['Unknown action', '未知房间操作。'],
    ['Invalid or expired lease', '生成任务已过期或失效，请重新领取。'],
    ['Stage mismatch', '生成阶段已改变，请刷新房间。'],
    ['Unknown or duplicate action player', '预处理包含未知或重复玩家。'],
    ['Unknown output player', '发布结果包含未知玩家。'],
    ['Missing private player output', '发布结果缺少玩家的私密内容映射。'],
    ['Publication must contain public or private content', '公开内容与所有私密内容不能同时为空。'],
    ['Invalid credential', '玩家凭据无效、过期或已撤销。'],
    ['At least one submission field must be nonempty', '请至少填写一项行动内容。'],
    ['operationId already used for another submission', '提交编号已用于其他内容，请重试。'],
    ['Round is no longer current; refresh state', '回合已更新，请刷新后重新提交。'],
    ['Player is inactive', '该玩家已停用，暂时无法提交。'],
    ['Unknown whisper recipient', '悄悄话接收者不存在。'],
    ['Choose a local private IPv4 address and valid port', '请选择本机局域网 IPv4 地址及有效端口。'],
    ['Listener is in use by another owner', '其他用户正在使用监听，不能更改地址或端口。'],
    ['Remote address is outside the selected subnet', '仅允许选定局域网子网内的设备访问。'],
    ['Invalid Host', '访问地址不匹配，请使用房主提供的链接。'],
    ['Cross-origin requests are forbidden', '不允许跨站请求。'],
    ['Cross-site requests are forbidden', '不允许跨站请求。'],
    ['Too many clients', '访问设备过多，请稍后重试。'],
    ['Too many requests', '请求过于频繁，请稍后重试。'],
    ['Bearer credential required', '请提供有效的玩家凭据。'],
    ['Expected application/json', '请求必须使用 JSON 格式。'],
    ['Expected a JSON object', '请求必须为 JSON 对象。'],
    ['Request body too large', '请求内容过大，请缩短后重试。'],
    ['Authenticated owner required', '请先登录房主账号。'],
    ['Not found', '请求的资源不存在。'],
    ['Player file unavailable', '玩家页面文件不可用。'],
]);

export function sendError(error, req, res, next) {
    if (res.headersSent) return next(error);
    const status = error.status === 413 || error.type === 'entity.too.large' ? 413 : error instanceof SyntaxError && error.status === 400 ? 400 : error.status >= 400 && error.status <= 599 ? error.status : 500;
    let message = messages.get(error.message);
    if (status >= 500) message = '服务器内部错误，请联系房主查看服务端日志。';
    else if (status === 413) message = messages.get('Request body too large');
    else if (error instanceof SyntaxError && status === 400) message = 'JSON 格式无效，请检查请求内容。';
    else if (!message && error.message?.startsWith('Invalid ')) message = `参数内容无效（${error.message.slice(8)}）。`;
    else if (!message) message = /[\u4e00-\u9fff]/.test(error.message ?? '') ? error.message : '请求失败，请刷新后重试。';
    res.status(status).json({ error: message });
}

export class PlayerServer {
    constructor(service, { interfaces = os.networkInterfaces, playerDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'player') } = {}) {
        this.service = service;
        this.interfaces = interfaces;
        this.playerDirectory = playerDirectory;
        this.server = null;
        this.listener = null;
        this.owner = null;
        this.transition = Promise.resolve();
    }

    addresses() {
        const result = [{ name: 'loopback', address: '127.0.0.1', netmask: '255.0.0.0' }];
        for (const [name, entries] of Object.entries(this.interfaces())) {
            for (const entry of entries ?? []) {
                if ((entry.family === 'IPv4' || entry.family === 4) && isPrivate(entry.address) && ipv4(entry.netmask) !== null && !result.some(item => item.address === entry.address)) {
                    result.push({ name, address: entry.address, netmask: entry.netmask });
                }
            }
        }
        return result;
    }

    status() {
        return { interfaces: this.addresses(), listener: this.listener ? { ...this.listener } : null };
    }

    async start(owner, body) {
        const operation = this.transition.then(() => this.open(owner, body));
        this.transition = operation.catch(() => {});
        return operation;
    }

    async open(owner, body) {
        const address = this.addresses().find(item => item.address === body?.address);
        if (!address || !Number.isInteger(body.port) || body.port < 0 || body.port > 65535) throw new HttpError(400, 'Choose a local private IPv4 address and valid port');
        if (this.listener && this.listener.address === body.address && this.listener.port === body.port) return { listener: { ...this.listener } };
        if (this.listener && (this.owner !== owner || this.service.hasOtherOwnerRooms(owner))) throw new HttpError(403, 'Listener is in use by another owner');
        // Stop before rebinding so there can never be two live player listeners.
        await this.stop();
        const app = express();
        app.disable('x-powered-by');
        const limits = new Map();
        app.use((req, res, next) => {
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Referrer-Policy', 'no-referrer');
            res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
            const remote = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
            const remoteValue = ipv4(remote);
            const mask = ipv4(address.netmask);
            const localValue = ipv4(address.address);
            const allowedRemote = isLoopback(remote) || (!isLoopback(address.address) && isPrivate(remote) && remoteValue !== null && (remoteValue & mask) === (localValue & mask));
            if (!allowedRemote) return next(new HttpError(403, 'Remote address is outside the selected subnet'));
            const host = req.headers.host;
            const actual = this.listener;
            const allowedHosts = actual ? [`${actual.address}:${actual.port}`, ...(isLoopback(actual.address) ? [`localhost:${actual.port}`] : [])] : [];
            if (!allowedHosts.includes(host)) return next(new HttpError(403, 'Invalid Host'));
            if (req.headers.origin && req.headers.origin !== `http://${host}`) return next(new HttpError(403, 'Cross-origin requests are forbidden'));
            if (req.headers['sec-fetch-site'] === 'cross-site') return next(new HttpError(403, 'Cross-site requests are forbidden'));
            const now = Date.now();
            let bucket = limits.get(remote);
            if (!bucket || bucket.until <= now) {
                bucket = { until: now + 60000, count: 0 };
                limits.set(remote, bucket);
                if (limits.size > 4096) {
                    for (const [key, item] of limits) if (item.until <= now) limits.delete(key);
                    if (limits.size > 4096) return next(new HttpError(429, 'Too many clients'));
                }
            }
            if (++bucket.count > 240) return next(new HttpError(429, 'Too many requests'));
            next();
        });
        const token = req => {
            const authorization = req.headers.authorization;
            if (typeof authorization !== 'string' || !/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) throw new HttpError(401, 'Bearer credential required');
            return authorization.slice(7);
        };
        app.get('/api/state', (req, res, next) => {
            try {
                res.json(this.service.playerState(token(req)));
            } catch (error) {
                next(error);
            }
        });
        app.post('/api/action', (req, res, next) => {
            try {
                token(req);
                if (!req.is('application/json')) throw new HttpError(415, 'Expected application/json');
                next();
            } catch (error) {
                next(error);
            }
        }, express.json({ limit: '32kb', strict: true }), async (req, res, next) => {
            try {
                res.json(await this.service.submit(token(req), req.body));
            } catch (error) {
                next(error);
            }
        });
        const files = new Map([['/', 'index.html'], ['/player.js', 'player.js'], ['/style.css', 'style.css']]);
        app.use((req, res, next) => {
            // req.path is still encoded; do not let sendFile or Express broaden the allowlist.
            if (req.method !== 'GET' || !files.has(req.path)) return next(new HttpError(404, 'Not found'));
            res.sendFile(path.join(this.playerDirectory, files.get(req.path)), error => {
                if (error) next(new HttpError(error.status === 404 ? 404 : 500, 'Player file unavailable'));
            });
        });
        app.use(sendError);
        const server = http.createServer(app);
        server.requestTimeout = 15000;
        server.headersTimeout = 10000;
        server.keepAliveTimeout = 2000;
        await new Promise((resolve, reject) => {
            const failed = error => {
                if (error.code === 'EADDRINUSE') return reject(new HttpError(409, '端口已被占用，请选择其他端口。'));
                if (error.code === 'EADDRNOTAVAIL') return reject(new HttpError(400, '所选地址已不可用，请刷新网络接口列表。'));
                if (error.code === 'EACCES') return reject(new HttpError(403, '没有权限使用此端口，请选择其他端口。'));
                reject(error);
            };
            server.once('error', failed);
            server.listen(body.port, address.address, () => {
                server.removeListener('error', failed);
                resolve();
            });
        });
        this.server = server;
        const port = server.address().port;
        this.listener = { address: address.address, port, url: `http://${address.address}:${port}` };
        this.owner = owner;
        return { listener: { ...this.listener } };
    }

    async stop() {
        const server = this.server;
        this.server = null;
        this.listener = null;
        this.owner = null;
        if (!server) return;
        await new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
            server.closeAllConnections();
        });
    }

    async close() {
        const operation = this.transition.then(() => this.stop());
        this.transition = operation.catch(() => {});
        return operation;
    }
}
