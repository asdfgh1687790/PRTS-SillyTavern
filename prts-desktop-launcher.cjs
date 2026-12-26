const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

function resolveConfiguredPort() {
    try {
        const cfgPath = path.join(ST_DIR, 'config.yaml');
        if (fs.existsSync(cfgPath)) {
            const text = fs.readFileSync(cfgPath, 'utf8');
            const m = text.match(/^port:\s*(\d+)/m);
            if (m) {
                const parsed = Number(m[1]);
                if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
            }
        }
    } catch {
        // fallback to default
    }
    return 8000;
}

const ST_DIR = __dirname;
const PORT = resolveConfiguredPort();
const APP_URL = `http://127.0.0.1:${PORT}/`;
const PROBE_URL = `http://127.0.0.1:${PORT}/csrf-token`;
const PROFILE_DIR = path.join(ST_DIR, '.prts-app-profile');
const SERVER_LOG = path.join(ST_DIR, '.prts-app-server.log');
const LAUNCHER_LOG = path.join(ST_DIR, '.prts-app-launcher.log');

// 根据本机物理内存自动选择 V8 堆上限档位（支持环境变量 PRTS_NODE_HEAP_MB 覆盖：512 / 768 / 1024）
function resolveHeapLimitMb() {
    const envVal = Number(process.env.PRTS_NODE_HEAP_MB);
    if (Number.isFinite(envVal) && envVal >= 256 && envVal <= 4096) {
        return Math.round(envVal);
    }
    const totalGb = os.totalmem() / (1024 ** 3);
    if (totalGb <= 8.5) return 512;
    if (totalGb <= 16.5) return 768;
    return 1024;
}

function log(msg) {
    try {
        fs.appendFileSync(LAUNCHER_LOG, `[${new Date().toISOString()}] ${msg}\n`);
    } catch {
        // ignore
    }
}

function probeSillyTavernReady() {
    return new Promise((resolve) => {
        const req = http.get(PROBE_URL, { timeout: 1000 }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { if (body.length < 512) body += chunk; });
            res.on('end', () => {
                // SillyTavern returns JSON containing {"token":...} (or 401/403 when auth/whitelist is enabled)
                const isJsonToken = res.statusCode === 200 && body.includes('"token"');
                const isProtectedSt = (res.statusCode === 401 || res.statusCode === 403)
                    && /SillyTavern|Basic realm/i.test(String(res.headers['www-authenticate'] || '') + body);
                if (isJsonToken || isProtectedSt) {
                    resolve({ ready: true, occupiedByOther: false });
                } else {
                    resolve({ ready: false, occupiedByOther: true, statusCode: res.statusCode });
                }
            });
        });
        req.on('error', () => resolve({ ready: false, occupiedByOther: false }));
        req.on('timeout', () => { req.destroy(); resolve({ ready: false, occupiedByOther: false }); });
    });
}

function showWindowsErrorBox(title, message) {
    if (process.platform !== 'win32') return;
    try {
        const esc = (s) => String(s || '').replace(/'/g, "''");
        execFileSync(
            'powershell.exe',
            [
                '-NoProfile',
                '-Command',
                `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('${esc(message)}', '${esc(title)}', 'OK', 'Error') | Out-Null`,
            ],
            { stdio: 'ignore', windowsHide: true, timeout: 15000 },
        );
    } catch {
        // ignore UI dialog failure
    }
}

function findBrowserExecutable() {
    const candidates = [
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ];
    for (const p of candidates) {
        if (p && fs.existsSync(p)) return p;
    }
    return null;
}

async function waitForServer(serverProc, timeoutMs = 35000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (serverProc && serverProc.exitCode !== null) {
            return { ok: false, exitedEarly: true, exitCode: serverProc.exitCode };
        }
        const probe = await probeSillyTavernReady();
        if (probe.ready) return { ok: true };
        await new Promise((r) => setTimeout(r, 120));
    }
    return { ok: false, exitedEarly: false };
}

function killProcessTree(pid) {
    if (!pid) return;
    try {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {
        // already exited
    }
}

function hasDedicatedAppProcessRunning() {
    // Low-CPU check: Edge/Chrome keeps an exclusive lock on profile lockfile while the app window is alive.
    // Only fall back to process inspection when lockfile check is inconclusive.
    const lockFile = path.join(PROFILE_DIR, 'lockfile');
    if (fs.existsSync(lockFile)) {
        try {
            fs.unlinkSync(lockFile);
            // Successfully deleted stale lockfile -> no live browser holds it
            return false;
        } catch (err) {
            if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) {
                return true;
            }
        }
    }
    try {
        const out = execFileSync(
            'powershell.exe',
            [
                '-NoProfile',
                '-Command',
                `(Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*prts-app-profile*' }).Count`,
            ],
            { encoding: 'utf8', windowsHide: true, timeout: 5000 },
        ).trim();
        return Number(out) > 0;
    } catch {
        return false;
    }
}

function resolveErrorLogDir() {
    const candidates = ['错误日志', 'cuowu-rizhi'];
    for (const name of candidates) {
        try {
            const dir = path.join(ST_DIR, name);
            fs.mkdirSync(dir, { recursive: true });
            fs.accessSync(dir, fs.constants.W_OK);
            return dir;
        } catch {
            // try next candidate
        }
    }
    return null;
}

function appendStartupErrorLog(reason, detail = '') {
    try {
        const dir = resolveErrorLogDir();
        if (!dir) return;
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
        const lines = [`[${ts}] ${reason}`];
        if (detail) lines.push(String(detail).slice(-12000));
        lines.push('------------------------------------------------------------', '');
        fs.appendFileSync(path.join(dir, '启动失败.log'), lines.join('\n'), 'utf8');
    } catch {
        // Logging must never crash the launcher
    }
}

function readServerLogTail(maxChars = 12000) {
    try {
        if (!fs.existsSync(SERVER_LOG)) return '';
        const text = fs.readFileSync(SERVER_LOG, 'utf8');
        return text.length > maxChars ? text.slice(-maxChars) : text;
    } catch {
        return '';
    }
}

async function main() {
    fs.writeFileSync(LAUNCHER_LOG, '');
    log(`Launcher started. node=${process.execPath}, cwd=${ST_DIR}`);

    let serverProc = null;
    let startedHere = false;
    let shuttingDown = false;
    const HOT_RESTART_EXIT_CODE = 42;

    const spawnBackend = () => {
        const heapMb = resolveHeapLimitMb();
        log(`Starting SillyTavern backend silently (port=${PORT}, heap=${heapMb}MB)...`);
        const logFd = fs.openSync(SERVER_LOG, 'w');
        const proc = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, path.join(ST_DIR, 'server.js'), '--browserLaunchEnabled=false'], {
            cwd: ST_DIR,
            env: {
                ...process.env,
                PRTS_HOT_RESTART_SUPPORTED: '1',
            },
            stdio: ['ignore', logFd, logFd],
            windowsHide: true,
        });
        proc.on('exit', (code) => {
            if (shuttingDown || serverProc !== proc) return;
            if (code === HOT_RESTART_EXIT_CODE) {
                log('Hot-update restart requested (exit code 42); relaunching backend...');
                setTimeout(() => {
                    if (!shuttingDown) {
                        serverProc = spawnBackend();
                    }
                }, 400);
            }
        });
        return proc;
    };

    const initialProbe = await probeSillyTavernReady();
    if (initialProbe.ready) {
        log(`Detected existing SillyTavern backend on port ${PORT}; reusing it.`);
    } else if (initialProbe.occupiedByOther) {
        const msg = `本地端口 ${PORT} 已被其他非酒馆程序占用（HTTP ${initialProbe.statusCode}）。\n\n请关闭占用端口 ${PORT} 的程序，或在 config.yaml 中修改 port 后重新启动。`;
        log(`ERROR: Port ${PORT} occupied by non-SillyTavern service (status=${initialProbe.statusCode}).`);
        appendStartupErrorLog(`端口 ${PORT} 被其他程序占用`, msg);
        showWindowsErrorBox('PRTS-SillyTavern 启动受阻', msg);
        process.exit(1);
    } else {
        serverProc = spawnBackend();
        startedHere = true;
        const waitRes = await waitForServer(serverProc, 35000);
        if (!waitRes.ok) {
            const tail = readServerLogTail(1500);
            const reason = waitRes.exitedEarly
                ? `酒馆后端启动失败并提前退出（退出码 ${waitRes.exitCode}）。`
                : `酒馆后端在 35 秒内未响应（端口 ${PORT}）。`;
            log(`ERROR: ${reason}`);
            appendStartupErrorLog(reason, readServerLogTail());
            shuttingDown = true;
            killProcessTree(serverProc.pid);
            showWindowsErrorBox(
                'PRTS-SillyTavern 启动失败',
                `${reason}\n\n详细日志已写入「错误日志\\启动失败.log」。\n\n最近输出：\n${tail.slice(-500)}`,
            );
            process.exit(1);
        }
        log(`SillyTavern backend ready (pid=${serverProc.pid}).`);
    }

    const browserExe = findBrowserExecutable();
    if (!browserExe) {
        log('No Edge/Chrome found; opening default OS browser.');
        spawn('cmd', ['/c', 'start', '', APP_URL], { windowsHide: true, detached: true });
        return;
    }

    fs.mkdirSync(PROFILE_DIR, { recursive: true });
    const appArgs = [
        `--app=${APP_URL}`,
        `--user-data-dir=${PROFILE_DIR}`,
        '--window-size=1440,900',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-mode',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-translate',
        '--disable-component-update',
        '--disable-domain-reliability',
        '--disable-features=msEdgeSidebarV2,Translate,MediaRouter,OptimizationHints',
        '--class=PRTS-SillyTavern',
    ];

    log(`Launching standalone window: ${browserExe}`);
    const launchAt = Date.now();
    const appProc = spawn(browserExe, appArgs, {
        cwd: ST_DIR,
        stdio: 'ignore',
        windowsHide: false,
    });

    const cleanup = () => {
        shuttingDown = true;
        if (startedHere && serverProc) {
            log(`Stopping SillyTavern backend (pid=${serverProc.pid}).`);
            killProcessTree(serverProc.pid);
            serverProc = null;
        }
    };

    appProc.on('exit', async (code) => {
        log(`Main window process exited with code=${code} after ${Date.now() - launchAt}ms.`);
        if (!startedHere) {
            process.exit(0);
            return;
        }
        // If Edge handed off to an existing profile broker and exited quickly, monitor profile processes before stopping backend
        if (Date.now() - launchAt < 5000) {
            await new Promise((r) => setTimeout(r, 1500));
            while (hasDedicatedAppProcessRunning()) {
                await new Promise((r) => setTimeout(r, 2500));
            }
        }
        cleanup();
        process.exit(0);
    });

    process.on('SIGINT', () => { cleanup(); process.exit(0); });
    process.on('SIGTERM', () => { cleanup(); process.exit(0); });
}

main().catch((err) => {
    log(`FATAL: ${err?.stack || err}`);
    appendStartupErrorLog(`启动器异常：${err?.message || err}`, String(err?.stack || err));
    process.exit(1);
});
