import crypto from 'node:crypto';

export const GITHUB_REPO_OWNER = 'asdfgh1687790';
export const GITHUB_REPO_NAME = 'PRTS-SillyTavern';
export const DEDUP_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Deeply redacts personal paths, tokens, custom API hosts, and URL query params.
 * Never allows raw secrets or usernames to leave the machine.
 * @param {string} text
 * @returns {string}
 */
export function sanitizeTelemetryText(text) {
    return String(text || '')
        // Local OS home directories (Windows & POSIX)
        .replace(/([A-Za-z]:\\Users\\)[^\\\s/"'`]+/gi, '$1<USER>')
        .replace(/(\/Users\/|\/home\/)[^/\s"'`]+/g, '$1<USER>')
        // API keys, bearer tokens, GitHub PATs
        .replace(/(Bearer\s+|sk-|vk-|vKey-|ghp_|github_pat_|AIza)[A-Za-z0-9._-]{8,}/gi, '$1<REDACTED>')
        // Strip query strings from any URL to avoid leaking tokens in query parameters
        .replace(/(https?:\/\/[^\s"'<>?#]+)\?[^\s"'<>#]+/gi, '$1?<REDACTED>')
        // Mask non-localhost external custom API domains/IPs (keep github.com & 127.0.0.1/localhost)
        .replace(/https?:\/\/(?!127\.0\.0\.1|localhost|github\.com|api\.github\.com)([A-Za-z0-9.-]+(?::\d+)?)/gi, 'https://<EXTERNAL_HOST>');
}

/**
 * Determines whether an error report represents a real local PRTS/SillyTavern bug
 * rather than upstream LLM rate limits, external image hosts, or user-canceled connects.
 * @param {{ kind?: string, message?: string, source?: string, stack?: string }} payload
 * @returns {{ eligible: boolean, reason?: string }}
 */
export function isAutoReportEligible(payload) {
    const kind = String(payload?.kind || '').trim().toLowerCase();
    const message = String(payload?.message || '').trim();
    const source = String(payload?.source || '').trim();
    const stack = String(payload?.stack || '').trim();
    const combined = `${message}\n${source}\n${stack}`;

    if (!message || message === '{}' || message === '[object Object]') {
        return { eligible: false, reason: 'empty-noise' };
    }
    if (kind === 'resource-error') {
        return { eligible: false, reason: 'external-resource' };
    }
    if (/Got response status (400|401|402|403|404|408|429|500|502|503|504)\b/i.test(message)) {
        return { eligible: false, reason: 'upstream-api-http' };
    }
    if (/获取最新版本号失败:\s*429|Canceled because connecting was manually canceled|AbortError|The user aborted a request/i.test(combined)) {
        return { eligible: false, reason: 'benign-network-or-cancel' };
    }
    if (/^TypeError:\s*Failed to fetch$/i.test(message) && !stack.includes('arknights-ita-ui') && !stack.includes('prts-')) {
        return { eligible: false, reason: 'generic-network-fetch' };
    }
    if (/https?:\/\/(?!127\.0\.0\.1|localhost)/.test(source) && !source.includes('prts')) {
        return { eligible: false, reason: 'external-script-origin' };
    }
    return { eligible: true };
}

/**
 * Computes a stable 12-hex-char fingerprint for 24h deduplication and Issue grouping.
 * @param {{ kind?: string, message?: string, stack?: string, source?: string }} payload
 * @returns {string}
 */
export function computeErrorFingerprint(payload) {
    const kind = String(payload?.kind || 'error').trim().toLowerCase();
    const normalizedMsg = sanitizeTelemetryText(payload?.message || '')
        .split(/\r?\n/)[0]
        .replace(/:\d+:\d+/g, ':<line>:<col>')
        .replace(/\b\d+:\d+\b/g, '<line>:<col>')
        .replace(/\b[0-9a-f]{8,}\b/gi, '<hex>')
        .replace(/\b\d{4,}\b/g, '<num>')
        .trim()
        .slice(0, 200);
    const firstStackLine = sanitizeTelemetryText(payload?.stack || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.startsWith('at '))
        ?.replace(/https?:\/\/[^/]+/g, '')
        ?.replace(/:\d+:\d+/g, '')
        ?.slice(0, 160) || '';
    return crypto
        .createHash('sha256')
        .update(`${kind}|${normalizedMsg}|${firstStackLine}`)
        .digest('hex')
        .slice(0, 12);
}

/**
 * Builds a fully sanitized, compact GitHub Issue payload + prefilled manual New Issue URL.
 * @param {object} payload Raw error report
 * @param {object} envMeta Runtime environment metadata
 */
export function buildSanitizedIssueDraft(payload, envMeta = {}) {
    const fingerprint = computeErrorFingerprint(payload);
    const kind = String(payload?.kind || 'error').slice(0, 48);
    const cleanMessage = sanitizeTelemetryText(payload?.message || '未知错误').slice(0, 1500);
    const shortMsg = cleanMessage.split(/\r?\n/)[0].slice(0, 90);
    const cleanStack = sanitizeTelemetryText(payload?.stack || '').slice(0, 3000);
    const cleanSource = sanitizeTelemetryText(payload?.source || '').slice(0, 260);
    const appVersion = String(envMeta.appVersion || 'unknown');
    const platform = String(envMeta.platform || process.platform);
    const nodeVersion = String(envMeta.nodeVersion || process.version);

    const title = `[Auto-Bug][${fingerprint}] ${shortMsg}`;
    const bodyLines = [
        '### 自动脱敏错误报告（PRTS-SillyTavern）',
        '',
        `- **错误指纹**: \`${fingerprint}\``,
        `- **版本**: \`${appVersion}\``,
        `- **平台 / Node**: \`${platform}\` / \`${nodeVersion}\``,
        `- **报错类型**: \`${kind}\``,
        cleanSource ? `- **来源位置**: \`${cleanSource}${payload?.line ? `:${payload.line}` : ''}\`` : null,
        `- **上报时间**: ${new Date().toISOString()}`,
        '',
        '### 错误信息',
        '```text',
        cleanMessage,
        '```',
    ].filter((l) => l !== null);

    if (cleanStack) {
        bodyLines.push('', '### 脱敏堆栈', '```text', cleanStack, '```');
    }
    bodyLines.push('', '> 本报告已自动隐藏本机用户名、API Key 与外部域名，不包含任何聊天记录或角色卡数据。');

    const body = bodyLines.join('\n');
    const manualIssueUrl = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/issues/new?`
        + `title=${encodeURIComponent(title)}`
        + `&labels=${encodeURIComponent('auto-bug')}`
        + `&body=${encodeURIComponent(body.slice(0, 4000))}`;

    return {
        fingerprint,
        kind,
        title,
        body,
        message: cleanMessage,
        stack: cleanStack,
        appVersion,
        platform,
        nodeVersion,
        manualIssueUrl,
    };
}

/**
 * Validates optional user/maintainer webhook relay URL.
 * Allows https:// public endpoints (e.g., Cloudflare Worker) and blocks unsafe schemes.
 * @param {string} rawUrl
 * @param {{ allowLocalhost?: boolean }} [opts]
 * @returns {string}
 */
export function validateWebhookUrl(rawUrl, { allowLocalhost = false } = {}) {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) return '';
    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error('中转上报地址格式无效');
    }
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    if (allowLocalhost && isLocal && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
        return trimmed;
    }
    if (parsed.protocol !== 'https:') {
        throw new Error('中转上报地址必须使用 https:// 协议');
    }
    if (
        isLocal
        || host.startsWith('10.')
        || host.startsWith('192.168.')
        || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
        throw new Error('中转上报地址不允许指向内网 IP');
    }
    return trimmed;
}
