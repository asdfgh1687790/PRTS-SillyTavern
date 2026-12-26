import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import {
    sanitizeTelemetryText,
    validateWebhookUrl,
} from './auto-submit.mjs';
import {
    PREFERRED_DIR_NAME,
    appendLog,
    buildLogStatus,
    formatLocalTime,
    getCachedLogDirName,
    readRecentFrontendEntries,
    resolveLogDir,
    stats,
    trimText,
    writeFrontendReport,
    writeServerError,
} from './log-store.mjs';
import {
    handleAutoSubmit,
    readTelemetryConfig,
    readTelemetryHistory,
    writeTelemetryConfig,
} from './telemetry-client.mjs';

export const info = {
    id: 'prts-error-logger',
    name: 'PRTS Error Logger',
    description: 'Automatically records server and frontend errors into the 错误日志 folder, exports sanitized zips, and supports optional deduplicated auto-reporting to GitHub Issues.',
};

let onUncaught = null;
let onUnhandledRejection = null;

export async function init(router) {
    const dir = resolveLogDir();
    if (dir) {
        appendLog('运行记录.log', `[${formatLocalTime()}] PRTS-SillyTavern 服务端已启动 · Node ${process.version} · ${process.platform} · 日志目录=${dir}`);
    }

    onUncaught = (err) => {
        writeServerError('未捕获异常', err);
        void handleAutoSubmit({ kind: 'server-uncaught', message: err?.message || String(err), stack: err?.stack || '' }).catch(() => {});
    };
    onUnhandledRejection = (reason) => {
        if (reason instanceof Error) {
            writeServerError('未处理的Promise拒绝', reason);
            void handleAutoSubmit({ kind: 'server-unhandledrejection', message: reason.message, stack: reason.stack || '' }).catch(() => {});
        } else {
            const msg = typeof reason === 'string' ? reason : trimText(reason, 4000);
            writeServerError('未处理的Promise拒绝', { message: msg, name: 'UnhandledRejection' });
            void handleAutoSubmit({ kind: 'server-unhandledrejection', message: msg, stack: '' }).catch(() => {});
        }
    };
    process.on('uncaughtException', onUncaught);
    process.on('unhandledRejection', onUnhandledRejection);

    const r = express.Router();
    r.use(express.json({ limit: '160kb' }));

    // Frontend error ingestion (+ background auto-submit when enabled & eligible)
    r.post('/report', (req, res) => {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const ok = writeFrontendReport(body);
        void handleAutoSubmit(body).catch(() => {});
        res.status(ok ? 200 : 500).json({ ok, folder: getCachedLogDirName() });
    });

    // Auto-submit telemetry config & history
    r.get('/telemetry/config', (_req, res) => {
        const cfg = readTelemetryConfig();
        const hasEnvToken = Boolean(String(process.env.PRTS_GITHUB_ISSUE_TOKEN || '').trim());
        res.json({
            ok: true,
            autoSubmitEnabled: cfg.autoSubmitEnabled,
            webhookUrl: cfg.webhookUrl,
            hasEnvToken,
            mode: cfg.webhookUrl ? 'webhook' : (hasEnvToken ? 'github-env-token' : 'manual-issue-link'),
            history: readTelemetryHistory().slice(-15).reverse(),
        });
    });

    r.post('/telemetry/config', (req, res) => {
        try {
            const prev = readTelemetryConfig();
            const allowLocalhost = process.env.PRTS_ALLOW_LOCAL_WEBHOOK === '1';
            const autoSubmitEnabled = req.body?.autoSubmitEnabled !== undefined
                ? Boolean(req.body.autoSubmitEnabled)
                : prev.autoSubmitEnabled;
            const webhookUrl = req.body?.webhookUrl !== undefined
                ? validateWebhookUrl(req.body.webhookUrl, { allowLocalhost })
                : prev.webhookUrl;
            const next = { autoSubmitEnabled, webhookUrl };
            writeTelemetryConfig(next);
            const hasEnvToken = Boolean(String(process.env.PRTS_GITHUB_ISSUE_TOKEN || '').trim());
            res.json({
                ok: true,
                ...next,
                hasEnvToken,
                mode: next.webhookUrl ? 'webhook' : (hasEnvToken ? 'github-env-token' : 'manual-issue-link'),
            });
        } catch (err) {
            res.status(400).json({ ok: false, error: err?.message || '配置无效' });
        }
    });

    // Manually trigger submission of a specific sanitized error (or get prefilled GitHub Issue link)
    r.post('/telemetry/submit', async (req, res) => {
        try {
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const result = await handleAutoSubmit(body, { force: true });
            res.json({ ok: true, ...result });
        } catch (err) {
            res.status(500).json({ ok: false, error: err?.message || '提交失败' });
        }
    });

    // Status for UI diagnostics panel
    r.get('/status', (_req, res) => {
        res.json(buildLogStatus());
    });

    // Recent human-readable diagnostics summary for the PRTS quick console
    r.get('/recent', (req, res) => {
        const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 6));
        res.json({
            ok: true,
            totalReports: stats.totalReports,
            items: readRecentFrontendEntries(limit),
        });
    });

    // Download all logs as a single zip for troubleshooting (sanitized by default; pass ?raw=1 for unsanitized)
    r.get('/export', (req, res) => {
        const dir = resolveLogDir();
        const sanitizeEnabled = req.query.raw !== '1' && req.query.raw !== 'true';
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
            `隐私脱敏: ${sanitizeEnabled ? '已开启（已隐藏系统用户名与疑似密钥）' : '原始日志（未脱敏，分享前请自行复核）'}`,
            `日志目录: ${sanitizeEnabled ? sanitizeTelemetryText(dir || '(尚未创建)') : (dir || '(尚未创建)')}`,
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
                        if (!fs.statSync(fp).isFile()) continue;
                        if (sanitizeEnabled && /\.(log|txt|json)$/i.test(name)) {
                            const rawText = fs.readFileSync(fp, 'utf8');
                            archive.append(sanitizeTelemetryText(rawText), { name: `${folderName}/${name}` });
                        } else {
                            archive.file(fp, { name: `${folderName}/${name}` });
                        }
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
