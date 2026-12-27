import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {
    DEFAULT_EXPORT_CATEGORIES,
    applyDataImportZip,
    listImportBackups,
    rollbackImportBackup,
    streamDataExportZip,
    summarizeUserData,
} from './sync-core.mjs';

export const info = {
    id: 'prts-data-sync',
    name: 'PRTS Data Sync (One-Click Import/Export)',
    description: 'One-click full or selective SillyTavern + PRTS user data export/import with automatic pre-import backup snapshots.',
};

function getRequestHandle(req) {
    return req?.user?.profile?.handle || 'default-user';
}

export async function init(router) {
    const r = express.Router();

    // Summarize sizes & counts per data category + available pre-import rollback snapshots
    r.get('/summary', async (req, res) => {
        try {
            const [summary, backups] = await Promise.all([
                summarizeUserData(getRequestHandle(req)),
                listImportBackups(),
            ]);
            res.json({ ok: true, ...summary, backups });
        } catch (err) {
            res.status(500).json({ ok: false, error: err?.message || '统计数据失败' });
        }
    });

    // Roll back a pre-import safety backup snapshot
    r.post('/rollback', express.json({ limit: '32kb' }), async (req, res) => {
        try {
            const backupId = String(req.body?.backupId || '').trim();
            const result = await rollbackImportBackup({ backupId, handle: getRequestHandle(req) });
            res.json(result);
        } catch (err) {
            res.status(400).json({ ok: false, error: err?.message || '回滚备份失败' });
        }
    });

    // Stream ZIP backup of selected categories (GET so Android DownloadManager / browser download works natively!)
    r.get('/export', async (req, res) => {
        try {
            const handle = getRequestHandle(req);
            const rawCats = String(req.query.categories || '').trim();
            const categoryIds = rawCats
                ? rawCats.split(',').map((s) => s.trim()).filter(Boolean)
                : DEFAULT_EXPORT_CATEGORIES;

            const d = new Date();
            const pad = (n) => String(n).padStart(2, '0');
            const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
            const fileName = `PRTS-DataBackup-${stamp}.zip`;

            res.setHeader('Content-Type', 'application/zip');
            res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
            res.setHeader('Cache-Control', 'no-store');

            await streamDataExportZip({ handle, categoryIds, targetStream: res });
        } catch (err) {
            if (!res.headersSent) {
                res.status(500).json({ ok: false, error: err?.message || '导出备份失败' });
            } else {
                try { res.end(); } catch { /* ignore */ }
            }
        }
    });

    // Import ZIP backup (accepts raw application/octet-stream or multipart uploaded file via ST global multer)
    r.post('/import', express.raw({ type: ['application/zip', 'application/octet-stream'], limit: '500mb' }), async (req, res) => {
        try {
            const handle = getRequestHandle(req);
            let zipBuffer = null;
            let tempFileToClean = null;

            if (req.file && req.file.path) {
                tempFileToClean = req.file.path;
                zipBuffer = await fs.promises.readFile(req.file.path);
            } else if (Buffer.isBuffer(req.body) && req.body.length > 0) {
                zipBuffer = req.body;
            }

            if (!zipBuffer || zipBuffer.length === 0) {
                return res.status(400).json({ ok: false, error: '未收到备份压缩包内容' });
            }

            const rawCats = String(req.query.categories || req.body?.categories || '').trim();
            const categoryIds = rawCats
                ? rawCats.split(',').map((s) => s.trim()).filter(Boolean)
                : null;
            const includeSecrets = req.query.includeSecrets === '1' || req.query.includeSecrets === 'true';

            try {
                const result = await applyDataImportZip({
                    zipBuffer,
                    handle,
                    categoryIds,
                    includeSecrets,
                });
                res.json(result);
            } finally {
                if (tempFileToClean) {
                    await fs.promises.unlink(tempFileToClean).catch(() => {});
                }
            }
        } catch (err) {
            res.status(400).json({ ok: false, error: err?.message || '导入数据失败' });
        }
    });

    router.use(r);
}

export async function exit() {
    // nothing to close
}
