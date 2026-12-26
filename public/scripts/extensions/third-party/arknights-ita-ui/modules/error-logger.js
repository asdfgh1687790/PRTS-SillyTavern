import { LOGGER_API, getAuthHeadersJson } from './constants.js';

const __akLogState = {
    seen: new Map(),
    windowStart: Date.now(),
    windowCount: 0,
};

export function akReportError(payload) {
    try {
        if (typeof payload === 'string') payload = { message: payload };
        const message = String(payload.message || '').slice(0, 4000);
        if (!message) return;
        const key = `${payload.kind || 'error'}|${message.slice(0, 240)}|${payload.source || ''}|${payload.line || ''}`;
        const now = Date.now();
        const last = __akLogState.seen.get(key) || 0;
        if (now - last < 8000) return; // 同类错误 8 秒内去重
        __akLogState.seen.set(key, now);
        if (__akLogState.seen.size > 200) __akLogState.seen.clear();

        if (now - __akLogState.windowStart > 30000) {
            __akLogState.windowStart = now;
            __akLogState.windowCount = 0;
        }
        if (__akLogState.windowCount >= 40) return; // 限流，防止错误风暴拖慢界面
        __akLogState.windowCount += 1;

        const body = {
            kind: payload.kind || 'error',
            message,
            stack: payload.stack ? String(payload.stack).slice(0, 12000) : '',
            source: payload.source || '',
            line: payload.line || 0,
            col: payload.col || 0,
            page: location.href,
            ua: navigator.userAgent,
            extra: payload.extra || '',
            clientTime: new Date().toISOString(),
        };

        fetch(`${LOGGER_API}/report`, {
            method: 'POST',
            headers: getAuthHeadersJson(),
            body: JSON.stringify(body),
            keepalive: true,
        }).catch(() => { /* silently ignore logger network failures */ });
    } catch {
        // 日志上报本身绝不能抛错
    }
}

export function akFormatUnknownError(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'string') return val;
    if (val instanceof Error || (typeof val === 'object' && typeof val.message === 'string')) {
        const name = val.name && val.name !== 'Error' ? `${val.name}: ` : '';
        const msg = val.message || '';
        const stack = typeof val.stack === 'string' && val.stack ? `\n${val.stack}` : '';
        return `${name}${msg}${stack}`.trim();
    }
    if (typeof val === 'object') {
        if (typeof val.reason === 'string') return val.reason;
        if (val.reason instanceof Error) return akFormatUnknownError(val.reason);
        try {
            const json = JSON.stringify(val);
            if (json && json !== '{}') return json;
        } catch { /* fall through */ }
        const parts = [];
        for (const key of ['name', 'type', 'code', 'status', 'statusText', 'message', 'reason']) {
            if (val[key] !== undefined && val[key] !== '') parts.push(`${key}=${String(val[key])}`);
        }
        if (parts.length > 0) return parts.join(', ');
        const tag = Object.prototype.toString.call(val);
        return tag && tag !== '[object Object]' ? tag : '';
    }
    return String(val);
}

export function akIsBenignNoise(message) {
    if (!message) return true;
    const trimmed = message.trim();
    if (!trimmed || trimmed === '{}' || trimmed === '[object Object]') return true;
    if (trimmed.includes('Canceled because connecting was manually canceled')) return true;
    if (trimmed === 'Chat Completion source changed') return true;
    return false;
}

export function akInstallErrorLoggers() {
    if (window.__akErrorLoggersInstalled) return;
    window.__akErrorLoggersInstalled = true;

    window.addEventListener('error', (event) => {
        try {
            const target = event.target;
            if (target && target !== window && (target.src || target.href)) {
                const rawAttr = String(target.getAttribute?.('src') || target.getAttribute?.('href') || '').trim();
                if (!rawAttr) return;
                const tag = target.tagName ? target.tagName.toLowerCase() : 'resource';
                akReportError({
                    kind: 'resource-error',
                    message: `资源加载失败: <${tag}> ${target.src || target.href}`,
                    source: target.src || target.href,
                    extra: `outerHTML: ${String(target.outerHTML || '').slice(0, 500)}`,
                });
                return;
            }
            akReportError({
                kind: 'error',
                message: event.message || event.error?.message || '未知脚本错误',
                stack: event.error?.stack || '',
                source: event.filename || '',
                line: event.lineno || 0,
                col: event.colno || 0,
            });
        } catch { /* ignore */ }
    }, true);

    window.addEventListener('unhandledrejection', (event) => {
        try {
            const reason = event.reason;
            const message = akFormatUnknownError(reason);
            if (akIsBenignNoise(message)) return;
            akReportError({
                kind: 'unhandledrejection',
                message: message.split('\n')[0] || '未处理的 Promise 拒绝',
                stack: reason?.stack || (message.includes('\n') ? message : ''),
            });
        } catch { /* ignore */ }
    });

    const origConsoleError = console.error.bind(console);
    let inConsoleHook = false;
    console.error = (...args) => {
        try {
            origConsoleError(...args);
        } finally {
            if (!inConsoleHook) {
                inConsoleHook = true;
                try {
                    const text = args.map((a) => akFormatUnknownError(a)).filter(Boolean).join(' ').slice(0, 6000);
                    if (text && !text.includes('[PRTS-LOG]') && !akIsBenignNoise(text)) {
                        akReportError({ kind: 'console.error', message: text });
                    }
                } catch { /* ignore */ } finally {
                    inConsoleHook = false;
                }
            }
        }
    };
}

export async function akExportLogs({ raw = false } = {}) {
    try {
        const suffix = raw ? '?raw=1' : '';
        const res = await fetch(`${LOGGER_API}/export${suffix}`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
        a.href = url;
        a.download = `PRTS-SillyTavern-${raw ? '原始日志' : '脱敏日志'}-${ts}.zip`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        window.toastr?.success?.(raw ? '原始错误日志已开始下载（分享前请检查隐私）' : '已脱敏诊断日志包开始下载（已自动隐藏用户名与密钥）');
    } catch (err) {
        window.toastr?.error?.(`导出错误日志失败：${err?.message || err}`);
    }
}

export async function akRefreshLogStatus() {
    const el = document.getElementById('ak-log-status');
    if (!el) return;
    try {
        const res = await fetch(`${LOGGER_API}/status`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!data.ok || !data.folderName) {
            el.textContent = '日志目录：未初始化（请重启 PRTS-SillyTavern 服务端）';
            return;
        }
        const fileCount = Array.isArray(data.files) ? data.files.length : 0;
        const fallbackNote = data.usedFallbackPinyin ? '（中文目录不可用，已回退拼音目录）' : '';
        el.textContent = `日志目录：${data.folderName}\\${fallbackNote} · 路径 ${data.folderPath} · 文件 ${fileCount} 个 · 累计记录 ${data.totalReports ?? 0}`;
    } catch {
        el.textContent = '错误日志服务未加载（请重启 PRTS-SillyTavern 服务端后刷新）';
    }
}
