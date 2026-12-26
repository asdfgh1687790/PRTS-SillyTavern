/**
 * PRTS-SillyTavern 免费无服务器报错中转 Worker（Cloudflare Workers）
 *
 * 作用：安全接收客户端脱敏后的报错报告，使用保存在 Cloudflare Secrets 中的 GitHub Token，
 * 自动在 asdfgh1687790/PRTS-SillyTavern 仓库按「错误指纹」合并评论或创建新 Issue。
 * 客户端永远不接触你的 GitHub Token，杜绝泄露与吊销风险。
 *
 * 3 分钟部署步骤：
 * 1. 登录 https://dash.cloudflare.com -> Workers & Pages -> 创建 Worker -> 粘贴本文件代码并部署。
 * 2. 在 GitHub 生成一个 Fine-grained PAT：仅勾选仓库 PRTS-SillyTavern 的 Issues: Read and write 权限。
 * 3. 在 Cloudflare Worker -> Settings -> Variables and Secrets 中添加机密环境变量：
 *      GITHUB_TOKEN = 你的 GitHub Token
 *    （可选）GITHUB_REPO = asdfgh1687790/PRTS-SillyTavern
 * 4. 把部署得到的 https://xxx.workers.dev 地址填进 PRTS 控制台「自动上报中转地址」，
 *    或写入 plugins/prts-error-logger/index.mjs 的 DEFAULT_WEBHOOK_URL 发布新版，即可全网全自动收集报错。
 */

const DEFAULT_REPO = 'asdfgh1687790/PRTS-SillyTavern';

// 简单内存限流（同指纹单实例 5 分钟内不重复打 GitHub API）
const recentFingerprints = new Map();

function jsonResp(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
        },
    });
}

function sanitizeServerSide(text) {
    return String(text || '')
        .replace(/([A-Za-z]:\\Users\\)[^\\\s/"'`]+/gi, '$1<USER>')
        .replace(/(\/Users\/|\/home\/)[^/\s"'`]+/g, '$1<USER>')
        .replace(/(Bearer\s+|sk-|vk-|vKey-|ghp_|github_pat_|AIza)[A-Za-z0-9._-]{8,}/gi, '$1<REDACTED>');
}

export default {
    async fetch(request, env) {
        if (request.method === 'OPTIONS') return jsonResp({ ok: true });
        if (request.method !== 'POST') return jsonResp({ ok: false, error: 'Method Not Allowed' }, 405);

        const token = env.GITHUB_TOKEN;
        const repo = env.GITHUB_REPO || DEFAULT_REPO;
        if (!token) {
            return jsonResp({ ok: false, error: 'Worker missing GITHUB_TOKEN secret' }, 500);
        }

        let payload;
        try {
            payload = await request.json();
        } catch {
            return jsonResp({ ok: false, error: 'Invalid JSON' }, 400);
        }

        const fingerprint = String(payload?.fingerprint || '').replace(/[^a-f0-9]/gi, '').slice(0, 16);
        const title = sanitizeServerSide(payload?.title || '').slice(0, 140);
        const body = sanitizeServerSide(payload?.body || '').slice(0, 6000);
        if (!fingerprint || !title || !body) {
            return jsonResp({ ok: false, error: 'Missing required fields (fingerprint/title/body)' }, 400);
        }

        const now = Date.now();
        const prev = recentFingerprints.get(fingerprint);
        if (prev && now - prev.at < 5 * 60 * 1000) {
            return jsonResp({ ok: true, merged: true, throttled: true, issueUrl: prev.issueUrl, issueNumber: prev.issueNumber });
        }

        const ghHeaders = {
            'Accept': 'application/vnd.github+json',
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json',
            'User-Agent': 'PRTS-Bug-Relay-Worker/1.0',
        };

        // 1. 按指纹查找已有未关闭 Issue，合并为评论防刷屏
        const q = encodeURIComponent(`repo:${repo} is:issue is:open "${fingerprint}" in:title`);
        const searchRes = await fetch(`https://api.github.com/search/issues?q=${q}`, { headers: ghHeaders });
        if (searchRes.ok) {
            const searchData = await searchRes.json();
            const existing = Array.isArray(searchData?.items) ? searchData.items[0] : null;
            if (existing?.number) {
                const cRes = await fetch(`https://api.github.com/repos/${repo}/issues/${existing.number}/comments`, {
                    method: 'POST',
                    headers: ghHeaders,
                    body: JSON.stringify({ body: `用户端再次触发同指纹报错：\n\n${body}` }),
                });
                if (cRes.ok) {
                    recentFingerprints.set(fingerprint, { at: now, issueUrl: existing.html_url, issueNumber: existing.number });
                    return jsonResp({ ok: true, merged: true, issueUrl: existing.html_url, issueNumber: existing.number });
                }
            }
        }

        // 2. 创建新 Issue
        const createRes = await fetch(`https://api.github.com/repos/${repo}/issues`, {
            method: 'POST',
            headers: ghHeaders,
            body: JSON.stringify({ title, body, labels: ['auto-bug'] }),
        });
        const created = await createRes.json().catch(() => ({}));
        if (!createRes.ok) {
            return jsonResp({ ok: false, error: created?.message || `GitHub HTTP ${createRes.status}` }, 502);
        }

        recentFingerprints.set(fingerprint, { at: now, issueUrl: created.html_url, issueNumber: created.number });
        return jsonResp({ ok: true, merged: false, issueUrl: created.html_url, issueNumber: created.number });
    },
};
