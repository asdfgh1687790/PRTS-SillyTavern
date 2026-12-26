import express from 'express';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runSerialOperation } from './operation-queue.mjs';

export const info = {
    id: 'prts-proxy-hub',
    name: 'PRTS Built-in Proxy Hub',
    description: 'Manages bundled Robin2API (Gemini) and AutoClaw2API (GLM/AutoClaw) reverse proxies on demand with isolated user data directories.',
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ST_ROOT = path.resolve(__dirname, '..', '..');
const PROXIES_BIN_ROOT = path.join(ST_ROOT, 'runtime', 'proxies');
const DATA_ROOT_DIR = process.env.PRTS_DATA_ROOT
    ? path.resolve(process.env.PRTS_DATA_ROOT)
    : path.join(ST_ROOT, 'data');
const PROXIES_DATA_ROOT = path.join(DATA_ROOT_DIR, 'prts-proxies');

const PROXY_DEFS = {
    robin2api: {
        id: 'robin2api',
        name: 'Robin2API',
        subtitle: 'Google Gemini 多账号反代网关',
        host: '127.0.0.1',
        port: 8787,
        exeRelWin: path.join('robin2api', 'robin2api.exe'),
        exeRelUnix: path.join('robin2api', 'robin2api'),
        androidSoName: 'librobin2api.so',
        adminUrl: 'http://127.0.0.1:8787',
        apiBaseUrl: 'http://127.0.0.1:8787/v1',
        defaultApiKeyHint: '启动后打开管理台登录账号并创建 vk- 密钥',
    },
    autoclaw2api: {
        id: 'autoclaw2api',
        name: 'AutoClaw2API',
        subtitle: 'AutoClaw / GLM 双区反代网关',
        host: '127.0.0.1',
        port: 8081,
        exeRelWin: path.join('autoclaw2api', 'autoclaw2api.exe'),
        exeRelUnix: path.join('autoclaw2api', 'autoclaw2api'),
        androidSoName: 'libautoclaw2api.so',
        adminUrl: 'http://127.0.0.1:8081',
        apiBaseUrl: 'http://127.0.0.1:8081/v1',
        defaultApiKeyHint: '启动后打开控制台设置面板密码、导入账号并配置 API Key',
    },
};

function resolveProxyBinary(def) {
    if (process.platform === 'win32') {
        const p = path.join(PROXIES_BIN_ROOT, def.exeRelWin);
        return fs.existsSync(p) ? p : null;
    }
    // Inside standalone Android APK, executables live in Android's nativeLibraryDir as lib*.so
    if (process.env.PRTS_NATIVE_DIR && def.androidSoName) {
        const nativeSo = path.join(process.env.PRTS_NATIVE_DIR, def.androidSoName);
        if (fs.existsSync(nativeSo)) return nativeSo;
    }
    // On Android/Termux or Linux, support optional arm64/linux binary placed in runtime/proxies/<id>/<id>
    for (const rel of [
        def.exeRelUnix,
        `${def.exeRelUnix}-android-arm64`,
        `${def.exeRelUnix}-linux-${process.arch}`,
    ]) {
        const p = path.join(PROXIES_BIN_ROOT, rel);
        if (fs.existsSync(p)) return p;
    }
    return null;
}

function getLanIpv4List() {
    const out = [];
    try {
        const nets = os.networkInterfaces();
        for (const [iface, addrs] of Object.entries(nets || {})) {
            for (const a of addrs || []) {
                if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) {
                    out.push({ iface, address: a.address });
                }
            }
        }
    } catch {
        // ignore
    }
    return out;
}

const managedProcs = new Map(); // id -> { child, pid, startedAt, logBuffer: string[] }
const proxyOperations = new Map();

function resolveErrorLogDir() {
    const baseRoot = process.env.PRTS_LOG_ROOT ? path.resolve(process.env.PRTS_LOG_ROOT) : ST_ROOT;
    for (const name of ['错误日志', 'cuowu-rizhi']) {
        try {
            const dir = path.join(baseRoot, name);
            fs.mkdirSync(dir, { recursive: true });
            fs.accessSync(dir, fs.constants.W_OK);
            return dir;
        } catch {
            // fallback
        }
    }
    return null;
}

function appendProxyErrorLog(proxyId, title, detail = '') {
    try {
        const dir = resolveErrorLogDir();
        if (!dir) return;
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        const lines = [`[${ts}] [反代/${proxyId}] ${title}`];
        if (detail) lines.push(String(detail).slice(-8000));
        lines.push('------------------------------------------------------------', '');
        fs.appendFileSync(path.join(dir, '反代错误.log'), lines.join('\n'), 'utf8');
    } catch {
        // ignore logging failures
    }
}

function checkPortOpen(host, port, timeoutMs = 450) {
    return new Promise((resolve) => {
        const sock = new net.Socket();
        let settled = false;
        const done = (val) => {
            if (settled) return;
            settled = true;
            try { sock.destroy(); } catch { /* ignore */ }
            resolve(val);
        };
        sock.setTimeout(timeoutMs);
        sock.once('connect', () => done(true));
        sock.once('timeout', () => done(false));
        sock.once('error', () => done(false));
        sock.connect(port, host);
    });
}

async function waitForPort(host, port, timeoutMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (await checkPortOpen(host, port, 300)) return true;
        await new Promise((r) => setTimeout(r, 250));
    }
    return false;
}

function killProcessTree(pid) {
    if (!pid) return;
    try {
        if (process.platform === 'win32') {
            execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        } else {
            process.kill(pid, 'SIGTERM');
        }
    } catch {
        // already exited
    }
}

async function waitForChildExit(child, timeoutMs) {
    if (child.exitCode !== null || child.spawnError) return true;

    let timer;
    let onExit;
    let onError;
    let onClose;
    const exited = new Promise(resolve => {
        onExit = () => resolve(true);
        onError = () => resolve(true);
        onClose = () => resolve(true);
        child.once('exit', onExit);
        child.once('error', onError);
        child.once('close', onClose);
    });
    const timedOut = new Promise(resolve => {
        timer = setTimeout(() => resolve(false), timeoutMs);
        timer.unref?.();
    });

    const result = await Promise.race([exited, timedOut]);
    clearTimeout(timer);
    child.removeListener('exit', onExit);
    child.removeListener('error', onError);
    child.removeListener('close', onClose);
    return result || child.exitCode !== null || Boolean(child.spawnError);
}

function ensureAutoclawConfig(dataDir) {
    fs.mkdirSync(dataDir, { recursive: true });
    const authDir = path.join(dataDir, 'auths');
    const innerDataDir = path.join(dataDir, 'data');
    fs.mkdirSync(authDir, { recursive: true });
    fs.mkdirSync(innerDataDir, { recursive: true });

    const cfgPath = path.join(dataDir, 'config.json');
    if (!fs.existsSync(cfgPath)) {
        const defaultCfg = {
            listen: '127.0.0.1:8081',
            panel_auth: { password_hash: '' },
            api_keys: [],
            auth_dir: './auths',
            data_dir: './data',
            log_level: 'info',
            upstream: { cn_base_url: '', global_base_url: '' },
            retry: {
                max_retries: 3,
                base_backoff_ms: 500,
                max_backoff_ms: 8000,
                short_cooldown_sec: 60,
                long_cooldown_sec: 1800,
            },
            checkin: { enabled: true, time: '08:30' },
            routing: { prefix_mode: 'both', disabled_models: [], aliases: {} },
        };
        fs.writeFileSync(cfgPath, JSON.stringify(defaultCfg, null, 2), 'utf8');
    }
    return cfgPath;
}

async function getProxyStatus(id) {
    const def = PROXY_DEFS[id];
    if (!def) return null;
    const exePath = resolveProxyBinary(def);
    const installed = Boolean(exePath);
    const dataDir = path.join(PROXIES_DATA_ROOT, id);
    const portUp = await checkPortOpen(def.host, def.port);
    const managed = managedProcs.get(id);
    const managedAlive = Boolean(managed && managed.child && managed.child.exitCode === null && !managed.child.spawnError && !managed.child.killed);

    return {
        id: def.id,
        name: def.name,
        subtitle: def.subtitle,
        host: def.host,
        port: def.port,
        adminUrl: def.adminUrl,
        apiBaseUrl: def.apiBaseUrl,
        defaultApiKeyHint: def.defaultApiKeyHint,
        platform: process.platform,
        installed,
        running: portUp,
        managedByTavern: managedAlive,
        externalRunning: portUp && !managedAlive,
        pid: managedAlive ? managed.pid : null,
        dataDir,
        recentLogs: managed ? managed.logBuffer.slice(-20) : [],
    };
}

async function startProxy(id) {
    return runSerialOperation(proxyOperations, id, () => startProxyLocked(id));
}

async function startProxyLocked(id) {
    const def = PROXY_DEFS[id];
    if (!def) throw new Error(`未知反代服务: ${id}`);

    const exePath = resolveProxyBinary(def);
    if (!exePath) {
        const hint = process.platform === 'win32'
            ? `未找到内置反代程序: runtime/proxies/${def.exeRelWin}`
            : `当前平台 (${process.platform}/${process.arch}) 需将对应编译版 ${def.id} 放入 runtime/proxies/${def.id}/，或在电脑端运行后手机局域网直连`;
        throw new Error(hint);
    }

    const existing = managedProcs.get(id);
    if (existing?.child && existing.child.exitCode === null && !existing.child.spawnError) {
        if (await checkPortOpen(def.host, def.port)) return getProxyStatus(id);
        throw new Error(`${def.name} 已启动但端口 ${def.port} 尚未就绪，请稍后重试。`);
    }

    // Preserve support for proxies started outside this plugin.
    if (await checkPortOpen(def.host, def.port)) {
        return getProxyStatus(id);
    }

    // Drop stale handles left by exited managed processes.
    if (existing) managedProcs.delete(id);

    const dataDir = path.join(PROXIES_DATA_ROOT, id);
    fs.mkdirSync(dataDir, { recursive: true });

    let args = [];
    let cwd = dataDir;
    if (id === 'robin2api') {
        const innerData = path.join(dataDir, 'data');
        fs.mkdirSync(innerData, { recursive: true });
        args = ['serve', '--host', def.host, '--port', String(def.port), '--data-dir', innerData];
    } else if (id === 'autoclaw2api') {
        const cfgPath = ensureAutoclawConfig(dataDir);
        args = ['-config', cfgPath, '-listen', `${def.host}:${def.port}`];
    }

    const entry = {
        child: null,
        pid: null,
        startedAt: Date.now(),
        logBuffer: [],
        stopping: false,
    };

    const pushLine = (chunk, isErr = false) => {
        const lines = String(chunk).replace(/\r\n/g, '\n').split('\n').filter(Boolean);
        for (const l of lines) {
            entry.logBuffer.push(isErr ? `[ERR] ${l}` : l);
            if (entry.logBuffer.length > 80) entry.logBuffer.shift();
        }
    };

    const child = spawn(exePath, args, {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
    });
    entry.child = child;
    entry.pid = child.pid;
    managedProcs.set(id, entry);

    child.stdout?.on('data', (d) => pushLine(d, false));
    child.stderr?.on('data', (d) => pushLine(d, true));

    child.on('error', (err) => {
        child.spawnError = err;
        pushLine(`spawn error: ${err.message}`, true);
        appendProxyErrorLog(id, `进程拉起失败: ${err.message}`, err.stack || '');
    });

    child.on('exit', (code, signal) => {
        if (!entry.stopping && code !== 0 && code !== null) {
            appendProxyErrorLog(
                id,
                `反代进程异常退出 (code=${code}, signal=${signal || 'none'})`,
                entry.logBuffer.slice(-25).join('\n'),
            );
        }
        if (managedProcs.get(id) === entry) {
            // Keep entry so UI can inspect recentLogs, mark child exited
            entry.pid = null;
        }
    });

    const ready = await waitForPort(def.host, def.port, 8000);
    if (!ready || child.exitCode !== null || child.spawnError) {
        const detail = entry.logBuffer.slice(-25).join('\n');
        appendProxyErrorLog(id, `启动失败：端口 ${def.port} 未就绪或进程已退出`, detail);
        if (child.exitCode === null) {
            entry.stopping = true;
            killProcessTree(child.pid);
            await waitForChildExit(child, 3500);
        }
        if ((child.exitCode !== null || child.spawnError) && managedProcs.get(id) === entry) managedProcs.delete(id);
        throw new Error(`${def.name} 启动失败（端口 ${def.port} 未就绪或进程已退出）。详情已写入 错误日志/反代错误.log`);
    }

    return getProxyStatus(id);
}

async function stopProxy(id) {
    return runSerialOperation(proxyOperations, id, () => stopProxyLocked(id));
}

async function stopProxyLocked(id) {
    const def = PROXY_DEFS[id];
    if (!def) throw new Error(`未知反代服务: ${id}`);

    const managed = managedProcs.get(id);
    if (managed && managed.child && managed.child.exitCode === null) {
        managed.stopping = true;
        killProcessTree(managed.pid);
        const start = Date.now();
        while (Date.now() - start < 3500) {
            if (!(await checkPortOpen(def.host, def.port, 250))) break;
            await new Promise((r) => setTimeout(r, 200));
        }
        const exited = await waitForChildExit(managed.child, 3500);
        if (exited && managedProcs.get(id) === managed) managedProcs.delete(id);
    }
    return getProxyStatus(id);
}

export async function init(router) {
    const r = express.Router();
    r.use(express.json({ limit: '64kb' }));

    r.get('/status', async (req, res) => {
        try {
            const list = await Promise.all(Object.keys(PROXY_DEFS).map((id) => getProxyStatus(id)));
            res.json({
                ok: true,
                platform: process.platform,
                arch: process.arch,
                lanAddresses: getLanIpv4List(),
                proxies: list,
            });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    r.post('/start/:id', async (req, res) => {
        try {
            const status = await startProxy(req.params.id);
            res.json({ ok: true, proxy: status });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    r.post('/stop/:id', async (req, res) => {
        try {
            const status = await stopProxy(req.params.id);
            res.json({ ok: true, proxy: status });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    router.use(r);
}

export async function exit() {
    for (const [id, entry] of managedProcs.entries()) {
        try {
            entry.stopping = true;
            if (entry.child && entry.child.exitCode === null) {
                killProcessTree(entry.pid);
            }
        } catch {
            // ignore
        }
        managedProcs.delete(id);
    }
}
