const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const ST_DIR = __dirname;
const PORT = 8000;
const APP_URL = `http://127.0.0.1:${PORT}/`;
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

function checkServerReady() {
    return new Promise((resolve) => {
        const req = http.get(APP_URL, { timeout: 1200 }, (res) => {
            res.resume();
            resolve(res.statusCode >= 200 && res.statusCode < 500);
        });
        req.on('error', () => resolve(false));
        req.on('timeout', () => { req.destroy(); resolve(false); });
    });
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

async function waitForServer(timeoutMs = 35000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (await checkServerReady()) return true;
        await new Promise((r) => setTimeout(r, 350));
    }
    return false;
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

    if (await checkServerReady()) {
        log('Detected existing SillyTavern backend on port 8000; reusing it.');
    } else {
        const heapMb = resolveHeapLimitMb();
        log(`Starting SillyTavern backend silently (heap=${heapMb}MB)...`);
        const logFd = fs.openSync(SERVER_LOG, 'w');
        serverProc = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, path.join(ST_DIR, 'server.js'), '--browserLaunchEnabled=false'], {
            cwd: ST_DIR,
            stdio: ['ignore', logFd, logFd],
            windowsHide: true,
        });
        startedHere = true;
        const ok = await waitForServer(35000);
        if (!ok) {
            log('ERROR: SillyTavern backend did not respond within 35s.');
            appendStartupErrorLog('后端服务在 35 秒内未响应（可能端口 8000 被占用或服务端启动崩溃）', readServerLogTail());
            killProcessTree(serverProc.pid);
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
