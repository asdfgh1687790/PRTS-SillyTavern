import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSanitizedIssueDraft } from './auto-submit.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ST_ROOT = path.resolve(__dirname, '..', '..');
export const DATA_ROOT = process.env.PRTS_DATA_ROOT ? path.resolve(process.env.PRTS_DATA_ROOT) : path.join(ST_ROOT, 'data');
export const LOG_BASE_ROOT = process.env.PRTS_LOG_ROOT ? path.resolve(process.env.PRTS_LOG_ROOT) : ST_ROOT;
export const PREFERRED_DIR_NAME = '错误日志';
export const FALLBACK_DIR_NAME = 'cuowu-rizhi';
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_LEN = 16000;

let cachedLogDir = null;
export const stats = {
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
export function resolveLogDir() {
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

export function getCachedLogDirName() {
    return cachedLogDir ? path.basename(cachedLogDir) : null;
}

function pad(n) {
    return String(n).padStart(2, '0');
}

export function formatLocalTime(date = new Date()) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function trimText(value, max = MAX_TEXT_LEN) {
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

export function appendLog(fileName, text) {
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

export function writeServerError(tag, err) {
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

export function writeFrontendReport(body) {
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

export function buildLogStatus() {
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

export function getAppVersionLabel() {
    try {
        const verFile = path.join(DATA_ROOT, '_prts-version.json');
        if (fs.existsSync(verFile)) {
            const meta = JSON.parse(fs.readFileSync(verFile, 'utf8'));
            if (meta?.tag) return String(meta.tag);
        }
    } catch { /* ignore */ }
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(ST_ROOT, 'package.json'), 'utf8'));
        return `PRTS / ST-${pkg.version || 'unknown'}`;
    } catch {
        return 'PRTS-SillyTavern';
    }
}

export function diagnoseMessageZh(message) {
    const m = String(message || '');
    if (/Got response status 404/i.test(m)) return 'API 地址或模型名称不正确（404），请检查接口地址末尾是否带 /v1 以及模型名是否选对';
    if (/Got response status 429|429/i.test(m)) return '上游接口触发限流或额度用尽（429），请稍后重试或切换账号/渠道';
    if (/Got response status 500|Internal Server Error/i.test(m)) return '上游模型服务或反代内部异常（500），可检查反代状态或稍后重试';
    if (/Got response status 401|403/i.test(m)) return 'API Key 无效或无权限（401/403），请核对密钥';
    if (/Failed to fetch/i.test(m)) return '网络连接失败（Failed to fetch），请检查反代是否已启动或外网代理是否连通';
    if (/Cannot read properties of undefined \(reading 'trim'\)/i.test(m)) return '世界书存在空字段导致扩展解析异常（已在 v2.3.0 内核加兜底）';
    if (/资源加载失败/i.test(m)) return '外部图床或链接图片加载失败（不影响酒馆本地运行）';
    return '本地脚本或扩展运行报错，可展开日志或导出脱敏诊断包排查';
}

export function readRecentFrontendEntries(limit = 6) {
    const dir = resolveLogDir();
    if (!dir) return [];
    const fp = path.join(dir, '前端界面错误.log');
    if (!fs.existsSync(fp)) return [];
    try {
        const stat = fs.statSync(fp);
        const maxRead = Math.min(stat.size, 65536);
        const fd = fs.openSync(fp, 'r');
        const buf = Buffer.alloc(maxRead);
        try {
            fs.readSync(fd, buf, 0, maxRead, Math.max(0, stat.size - maxRead));
        } finally {
            fs.closeSync(fd);
        }
        const blocks = buf.toString('utf8').split('------------------------------------------------------------');
        const parsed = [];
        for (let i = blocks.length - 1; i >= 0 && parsed.length < limit; i--) {
            const block = blocks[i].trim();
            if (!block) continue;
            const firstLine = block.split(/\r?\n/)[0] || '';
            const m = firstLine.match(/^\[([^\]]+)\]\s+\[([^\]]+)\]\s+(.*)$/);
            if (!m) continue;
            const [, time, kind, msg] = m;
            if (!msg || msg.trim() === '{}') continue;
            parsed.push({
                time,
                kind,
                message: msg.slice(0, 180),
                hint: diagnoseMessageZh(msg),
                draft: buildSanitizedIssueDraft(
                    { kind, message: msg, stack: block.slice(firstLine.length).trim() },
                    { appVersion: getAppVersionLabel(), platform: process.platform, nodeVersion: process.version },
                ),
            });
        }
        return parsed;
    } catch {
        return [];
    }
}
