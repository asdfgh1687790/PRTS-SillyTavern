import fs from 'node:fs';
import path from 'node:path';
import {
    DEDUP_WINDOW_MS,
    GITHUB_REPO_NAME,
    GITHUB_REPO_OWNER,
    buildSanitizedIssueDraft,
    isAutoReportEligible,
    validateWebhookUrl,
} from './auto-submit.mjs';
import { DATA_ROOT, getAppVersionLabel } from './log-store.mjs';

const TELEMETRY_CFG_FILE = path.join(DATA_ROOT, '_prts-telemetry-config.json');
const TELEMETRY_HISTORY_FILE = path.join(DATA_ROOT, '_prts-telemetry-history.json');

// Maintainer can set a default Cloudflare Worker relay URL here after deploying tools/cloudflare-bug-relay-worker.js
const DEFAULT_WEBHOOK_URL = process.env.PRTS_BUG_WEBHOOK_URL || '';

export function readTelemetryConfig() {
    const defaults = {
        autoSubmitEnabled: false,
        webhookUrl: DEFAULT_WEBHOOK_URL,
    };
    try {
        if (fs.existsSync(TELEMETRY_CFG_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(TELEMETRY_CFG_FILE, 'utf8'));
            return {
                autoSubmitEnabled: Boolean(parsed.autoSubmitEnabled),
                webhookUrl: typeof parsed.webhookUrl === 'string' && parsed.webhookUrl.trim()
                    ? parsed.webhookUrl.trim()
                    : DEFAULT_WEBHOOK_URL,
            };
        }
    } catch { /* fallback */ }
    return defaults;
}

export function writeTelemetryConfig(cfg) {
    fs.mkdirSync(DATA_ROOT, { recursive: true });
    fs.writeFileSync(TELEMETRY_CFG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}

export function readTelemetryHistory() {
    try {
        if (fs.existsSync(TELEMETRY_HISTORY_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(TELEMETRY_HISTORY_FILE, 'utf8'));
            if (Array.isArray(parsed)) return parsed;
        }
    } catch { /* ignore */ }
    return [];
}

function writeTelemetryHistory(items) {
    try {
        fs.mkdirSync(DATA_ROOT, { recursive: true });
        fs.writeFileSync(TELEMETRY_HISTORY_FILE, JSON.stringify(items.slice(-50), null, 2), 'utf8');
    } catch { /* ignore */ }
}

function isDuplicateFingerprint(fingerprint) {
    const history = readTelemetryHistory();
    const cutoff = Date.now() - DEDUP_WINDOW_MS;
    return history.some((h) => h.fingerprint === fingerprint && h.status === 'submitted' && Number(h.atMs || 0) >= cutoff);
}

function recordSubmissionEntry(entry) {
    const history = readTelemetryHistory();
    history.push({ ...entry, at: new Date().toISOString(), atMs: Date.now() });
    writeTelemetryHistory(history);
}

async function submitToWebhook(webhookUrl, draft) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
        const res = await fetch(webhookUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': 'PRTS-SillyTavern-Telemetry/2.3',
            },
            body: JSON.stringify({
                repo: `${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`,
                fingerprint: draft.fingerprint,
                title: draft.title,
                body: draft.body,
                kind: draft.kind,
                appVersion: draft.appVersion,
                platform: draft.platform,
                nodeVersion: draft.nodeVersion,
            }),
            signal: controller.signal,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            throw new Error(data?.error || `Webhook HTTP ${res.status}`);
        }
        return {
            channel: 'webhook',
            issueUrl: data.issueUrl || data.html_url || null,
            issueNumber: data.issueNumber || data.number || null,
            merged: Boolean(data.merged),
        };
    } finally {
        clearTimeout(timer);
    }
}

async function submitDirectWithEnvToken(token, draft) {
    const headers = {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'PRTS-SillyTavern-Telemetry/2.3',
    };
    const searchUrl = `https://api.github.com/search/issues?q=${encodeURIComponent(`repo:${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME} is:issue is:open "${draft.fingerprint}" in:title`)}`;
    try {
        const sRes = await fetch(searchUrl, { headers });
        if (sRes.ok) {
            const sData = await sRes.json();
            const existing = Array.isArray(sData?.items) ? sData.items[0] : null;
            if (existing?.number) {
                const cRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/issues/${existing.number}/comments`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ body: `同指纹报错再次复现：\n\n${draft.body}` }),
                });
                if (cRes.ok) {
                    return { channel: 'github-env-token', issueUrl: existing.html_url, issueNumber: existing.number, merged: true };
                }
            }
        }
    } catch { /* fall through to create */ }

    const createRes = await fetch(`https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/issues`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            title: draft.title,
            body: draft.body,
            labels: ['auto-bug'],
        }),
    });
    const created = await createRes.json().catch(() => ({}));
    if (!createRes.ok) {
        throw new Error(created?.message || `GitHub Issues API HTTP ${createRes.status}`);
    }
    return {
        channel: 'github-env-token',
        issueUrl: created.html_url || null,
        issueNumber: created.number || null,
        merged: false,
    };
}

/**
 * Evaluates and optionally submits an error payload through the configured channel.
 * @param {object} payload
 * @param {{ force?: boolean }} [opts]
 */
export async function handleAutoSubmit(payload, { force = false } = {}) {
    const eligibility = isAutoReportEligible(payload);
    if (!eligibility.eligible && !force) {
        return { submitted: false, skipped: eligibility.reason };
    }
    const draft = buildSanitizedIssueDraft(payload, {
        appVersion: getAppVersionLabel(),
        platform: process.platform,
        nodeVersion: process.version,
    });

    if (!force && isDuplicateFingerprint(draft.fingerprint)) {
        return { submitted: false, skipped: 'dedup-24h', fingerprint: draft.fingerprint, manualIssueUrl: draft.manualIssueUrl };
    }

    const cfg = readTelemetryConfig();
    const envToken = String(process.env.PRTS_GITHUB_ISSUE_TOKEN || '').trim();
    const allowLocalhostWebhook = process.env.PRTS_ALLOW_LOCAL_WEBHOOK === '1';

    if (!force && !cfg.autoSubmitEnabled) {
        return { submitted: false, skipped: 'disabled', fingerprint: draft.fingerprint, manualIssueUrl: draft.manualIssueUrl };
    }

    if (cfg.webhookUrl) {
        try {
            const safeUrl = validateWebhookUrl(cfg.webhookUrl, { allowLocalhost: allowLocalhostWebhook });
            const res = await submitToWebhook(safeUrl, draft);
            recordSubmissionEntry({
                fingerprint: draft.fingerprint,
                title: draft.title,
                status: 'submitted',
                channel: res.channel,
                issueUrl: res.issueUrl,
                issueNumber: res.issueNumber,
                merged: res.merged,
            });
            return { submitted: true, ...res, fingerprint: draft.fingerprint, manualIssueUrl: draft.manualIssueUrl };
        } catch (err) {
            recordSubmissionEntry({
                fingerprint: draft.fingerprint,
                title: draft.title,
                status: 'failed',
                channel: 'webhook',
                error: String(err?.message || err).slice(0, 200),
            });
            return { submitted: false, error: err?.message || '中转上报失败', fingerprint: draft.fingerprint, manualIssueUrl: draft.manualIssueUrl };
        }
    }

    if (envToken) {
        try {
            const res = await submitDirectWithEnvToken(envToken, draft);
            recordSubmissionEntry({
                fingerprint: draft.fingerprint,
                title: draft.title,
                status: 'submitted',
                channel: res.channel,
                issueUrl: res.issueUrl,
                issueNumber: res.issueNumber,
                merged: res.merged,
            });
            return { submitted: true, ...res, fingerprint: draft.fingerprint, manualIssueUrl: draft.manualIssueUrl };
        } catch (err) {
            recordSubmissionEntry({
                fingerprint: draft.fingerprint,
                title: draft.title,
                status: 'failed',
                channel: 'github-env-token',
                error: String(err?.message || err).slice(0, 200),
            });
            return { submitted: false, error: err?.message || 'GitHub 直连上报失败', fingerprint: draft.fingerprint, manualIssueUrl: draft.manualIssueUrl };
        }
    }

    return {
        submitted: false,
        needsManualConfirm: true,
        fingerprint: draft.fingerprint,
        title: draft.title,
        manualIssueUrl: draft.manualIssueUrl,
    };
}
