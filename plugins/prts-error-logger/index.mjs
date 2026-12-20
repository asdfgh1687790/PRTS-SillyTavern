import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import archiver from 'archiver';

export const info = {
    id: 'prts-error-logger',
    name: 'PRTS Error Logger',
    description: 'Automatically records server and frontend errors into the 错误日志 folder and exports a zip for troubleshooting.',
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ST_ROOT = path.resolve(__dirname, '..', '..');
const LOG_BASE_ROOT = process.env.PRTS_LOG_ROOT ? path.resolve(process.env.PRTS_LOG_ROOT) : ST_ROOT;
const PREFERRED_DIR_NAME = '错误日志';
const FALLBACK_DIR_NAME = 'cuowu-rizhi';
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_LEN = 16000;

let cachedLogDir = null;
let onUncaught = null;
let onUnhandledRejection = null;
const stats = {
    totalReports: 0,
    lastReportAt: null,
    startedAt: new Date(),
};

function tryEnsureWritableDir(dir) {
    try {
        fs.mkdirSync(dir, { recursive: true });
        fs.accessSync(dir, fs.constants.W_OK);
        return true;
    } catch {
        return false;
    }
}

/**
 * Prefer the Chinese folder name. If the filesystem rejects it, fall back to pinyin.
 */
function resolveLogDir() {
    if (cachedLogDir && fs.existsSync(cachedLogDir)) return cachedLogDir;
    const chinese = path.join(LOG_BASE_ROOT, PREFERRED_DIR_NAME);
    if (tryEnsureWritableDir(chinese)) {
        cachedLogDir = chinese;
        return cachedLogDir;
    }
    const pinyin = path.join(LOG_BASE_ROOT, FALLBACK_DIR_NAME);
    if (tryEnsureWritableDir(pinyin)) {
        cachedLogDir = pinyin;
        return cachedLogDir;
    }
    return null;
}

function pad(n) {
    return String(n).padStart(2, '0');
}

function formatLocalTime(date = new Date()) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function trimText(value, max = MAX_TEXT_LEN) {
    if (value === undefined || value === null) return '';
    let text;
    if (typeof value === 'string') {
        text = value;
    } else {
        try {
            text = JSON.stringify(value);
        } catch {
            text = String(value);
        }
    }
    if (text.length > max) {
        text = `${text.slice(0, max)}\n...(内容过长已截断，共 ${text.length} 字符)`;
    }
    return text;
}

function rotateIfNeeded(filePath) {
    try {
        if (fs.existsSync(filePath) && fs.statSync(filePath).size > MAX_LOG_BYTES) {
            const rotated = filePath.replace(/\.log$/i, '.old.log');
            try { fs.unlinkSync(rotated); } catch { /* ignore */ }
            fs.renameSync(filePath, rotated);
        }
    } catch {
        // ignore rotation errors
    }
}

function appendLog(fileName, text) {
    const payload = text.endsWith('\n') ? text : `${text}\n`;
    const dir = resolveLogDir();
    if (!dir) return false;
    try {
        const filePath = path.join(dir, fileName);
        rotateIfNeeded(filePath);
        fs.appendFileSync(filePath, payload, 'utf8');
        stats.totalReports += 1;
        stats.lastReportAt = new Date();
        return true;
    } catch {
        // Directory may have been removed/locked; retry once with re-resolved directory
        cachedLogDir = null;
        const retryDir = resolveLogDir();
        if (!retryDir) return false;
        try {
            fs.appendFileSync(path.join(retryDir, fileName), payload, 'utf8');
            stats.totalReports += 1;
            stats.lastReportAt = new Date();
            return true;
        } catch {
            return false;
        }
    }
}

function writeServerError(tag, err) {
    try {
        const message = err && typeof err === 'object' ? (err.message || String(err)) : String(err);
        const lines = [`[${formatLocalTime()}] [${tag}] ${trimText(message, 4000)}`];
        if (err && typeof err === 'object') {
            if (err.stack) {
                lines.push('  堆栈:\n' + trimText(err.stack).split('\n').map((l) => `    ${l}`).join('\n'));
            }
            if (err.code) lines.push(`  code: ${err.code}`);
            if (err.name) lines.push(`  name: ${err.name}`);
        }
        lines.push('------------------------------------------------------------');
        appendLog('桌面端错误.log', lines.join('\n'));
    } catch {
        // Never throw from logger
    }
}

function writeFrontendReport(body) {
    const kind = String(body?.kind || 'frontend-error').slice(0, 60);
    const lines = [
        `[${formatLocalTime()}] [前端上报/${kind}] ${trimText(body?.message || '未知前端错误', 4000)}`,
    ];
    if (body?.source || body?.line) {
        lines.push(`  源码位置: ${trimText(body?.source || '', 500)}${body?.line ? `:${body.line}` : ''}${body?.col ? `:${body.col}` : ''}`);
    }
    if (body?.page) lines.push(`  页面地址: ${trimText(body.page, 500)}`);
    if (body?.stack) {
        lines.push('  堆栈:\n' + trimText(body.stack).split('\n').map((l) => `    ${l}`).join('\n'));
    }
    if (body?.extra) lines.push(`  附加信息: ${trimText(body.extra, 6000)}`);
    if (body?.ua) lines.push(`  浏览器UA: ${trimText(body.ua, 500)}`);
    if (body?.clientTime) lines.push(`  客户端时间: ${trimText(body.clientTime, 100)}`);
    lines.push('------------------------------------------------------------');
    return appendLog('前端界面错误.log', lines.join('\n'));
}

function buildStatus() {
    const dir = resolveLogDir();
    let files = [];
    if (dir && fs.existsSync(dir)) {
        try {
            files = fs.readdirSync(dir)
                .map((name) => {
                    try {
                        const stat = fs.statSync(path.join(dir, name));
                        if (!stat.isFile()) return null;
                        return { name, size: stat.size, modified: stat.mtime.toISOString() };
                    } catch {
                        return null;
                    }
                })
                .filter(Boolean);
        } catch {
            files = [];
        }
    }
    return {
        ok: true,
        folderName: dir ? path.basename(dir) : null,
        folderPath: dir,
        usedFallbackPinyin: dir ? path.basename(dir) === FALLBACK_DIR_NAME : false,
        totalReports: stats.totalReports,
        lastReportAt: stats.lastReportAt ? stats.lastReportAt.toISOString() : null,
        startedAt: stats.startedAt.toISOString(),
        nodeVersion: process.version,
        files,
    };
}

export async function init(router) {
    const dir = resolveLogDir();
    if (dir) {
        appendLog('运行记录.log', `[${formatLocalTime()}] PRTS-SillyTavern 服务端已启动 · Node ${process.version} · ${process.platform} · 日志目录=${dir}`);
    }

    onUncaught = (err) => writeServerError('未捕获异常', err);
    onUnhandledRejection = (reason) => {
        if (reason instanceof Error) writeServerError('未处理的Promise拒绝', reason);
        else writeServerError('未处理的Promise拒绝', { message: typeof reason === 'string' ? reason : trimText(reason, 4000), name: 'UnhandledRejection' });
    };
    process.on('uncaughtException', onUncaught);
    process.on('unhandledRejection', onUnhandledRejection);

    const r = express.Router();
    r.use(express.json({ limit: '160kb' }));

    // Frontend error ingestion
    r.post('/report', (req, res) => {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const ok = writeFrontendReport(body);
        res.status(ok ? 200 : 500).json({ ok, folder: cachedLogDir ? path.basename(cachedLogDir) : null });
    });

    // Status for UI diagnostics panel
    r.get('/status', (req, res) => {
        res.json(buildStatus());
    });

    // Download all logs as a single zip for troubleshooting
    r.get('/export', (req, res) => {
        const dir = resolveLogDir();
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader(
            'Content-Disposition',
            `attachment; filename="PRTS-SillyTavern-error-logs.zip"; filename*=UTF-8''${encodeURIComponent(`PRTS-SillyTavern-${path.basename(dir || PREFERRED_DIR_NAME)}.zip`)}`,
        );

        const archive = archiver('zip', { zlib: { level: 6 } });
        archive.on('warning', () => { /* ignore */ });
        archive.on('error', () => {
            try { res.end(); } catch { /* ignore */ }
        });
        archive.pipe(res);

        const folderName = dir ? path.basename(dir) : PREFERRED_DIR_NAME;
        const summary = [
            'PRTS-SillyTavern 错误日志导出',
            `导出时间: ${formatLocalTime()}`,
            `日志目录: ${dir || '(尚未创建)'}`,
            `服务端: Node ${process.version} / ${process.platform}`,
            `累计记录: ${stats.totalReports}`,
            '',
            '文件说明：',
            '  前端界面错误.log  - 浏览器端 JS 报错 / 资源加载失败 / console.error',
            '  桌面端错误.log    - 服务端未捕获异常 / 未处理的 Promise 拒绝',
            '  启动失败.log      - 启动器检测到的服务启动失败详情',
            '  运行记录.log      - 服务端每次启动的时间与环境信息',
            '',
        ].join('\r\n');
        archive.append(summary, { name: `${folderName}/导出说明.txt` });

        if (dir && fs.existsSync(dir)) {
            try {
                for (const name of fs.readdirSync(dir)) {
                    const fp = path.join(dir, name);
                    try {
                        if (fs.statSync(fp).isFile()) archive.file(fp, { name: `${folderName}/${name}` });
                    } catch { /* skip */ }
                }
            } catch { /* ignore */ }
        }
        archive.finalize();
    });

    router.use(r);
}

export async function exit() {
    if (onUncaught) process.removeListener('uncaughtException', onUncaught);
    if (onUnhandledRejection) process.removeListener('unhandledRejection', onUnhandledRejection);
    onUncaught = null;
    onUnhandledRejection = null;
}
