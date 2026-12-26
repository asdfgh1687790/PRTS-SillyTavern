import path from 'node:path';
import fs from 'node:fs';

import express from 'express';
import sanitize from 'sanitize-filename';

import { PUBLIC_DIRECTORIES } from '../constants.js';
import { color, getConfigValue, isValidUrl } from '../util.js';
import { createGitClient } from '../git/client.js';

const gitBackend = getConfigValue('git.backend', 'auto');

/**
 * Extracts the extension manifest JSON from a directory.
 * @param {string} extensionPath
 * @returns {Promise<Object>}
 */
async function getManifest(extensionPath) {
    const manifestPath = path.join(extensionPath, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
        throw new Error(`Manifest file not found at ${manifestPath}`);
    }
    return JSON.parse(await fs.promises.readFile(manifestPath, 'utf8'));
}

/**
 * Returns candidate cloneable Git URLs for a pre-bundled non-git extension.
 * For JS-Slash-Runner, prefers its official GitLab mirror (fast & reachable in China) before GitHub.
 * @param {string} extensionPath
 * @returns {Promise<string[]>}
 */
export async function resolveFallbackGitUrls(extensionPath) {
    const urls = [];
    const pushUnique = (u) => { if (u && !urls.includes(u)) urls.push(u); };
    try {
        const manifest = await getManifest(extensionPath);
        const home = typeof manifest?.homePage === 'string' ? manifest.homePage.trim() : '';
        if (home && isValidUrl(home)) {
            const parsed = new URL(home);
            if (['http:', 'https:'].includes(parsed.protocol)
                && /(github\.com|gitlab\.com|gitgud\.io|codeberg\.org|gitee\.com)$/i.test(parsed.hostname)) {
                const parts = parsed.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
                if (parts.length >= 2) {
                    const cleanRepo = `${parsed.origin}/${parts[0]}/${parts[1].replace(/\.git$/i, '')}`;
                    // JS-Slash-Runner official updater uses GitLab; prefer it first to avoid GitHub timeouts in CN
                    if (/\/N0VI028\/JS-Slash-Runner$/i.test(cleanRepo)) {
                        pushUnique('https://gitlab.com/novi028/JS-Slash-Runner');
                    }
                    pushUnique(cleanRepo);
                }
            }
        }
    } catch { /* ignore */ }
    return urls;
}

export async function resolveFallbackGitUrl(extensionPath) {
    const urls = await resolveFallbackGitUrls(extensionPath);
    return urls[0] || null;
}

/**
 * Safely replaces a non-git bundled extension directory with a fresh shallow git clone
 * using a staging directory + backup rollback so a failed network clone never wipes the existing extension.
 * Accepts a single URL or an ordered list of fallback mirror URLs.
 * @param {import('../git/client.js').GitClient} gitClient
 * @param {string | string[]} repoUrls
 * @param {string} extensionPath
 * @param {{ branch?: string }} [options]
 * @returns {Promise<{ shortCommitHash: string, isUpToDate: boolean, remoteUrl: string, manifest: object }>}
 */
export async function replaceNonGitExtensionWithClone(gitClient, repoUrls, extensionPath, options = {}) {
    const candidates = Array.isArray(repoUrls) ? repoUrls : [repoUrls];
    const parentDir = path.dirname(extensionPath);
    const baseName = path.basename(extensionPath);
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const stagingPath = path.join(parentDir, `.${baseName}.updating_${stamp}`);
    const backupPath = path.join(parentDir, `.${baseName}.backup_${stamp}`);

    let lastErr = null;
    let chosenUrl = '';
    for (const candidateUrl of candidates) {
        if (!candidateUrl) continue;
        await fs.promises.rm(stagingPath, { recursive: true, force: true }).catch(() => {});
        try {
            const cloneOpts = { depth: 1 };
            if (options.branch) cloneOpts.branch = options.branch;
            await gitClient.clone(candidateUrl, stagingPath, cloneOpts);
            chosenUrl = candidateUrl;
            lastErr = null;
            break;
        } catch (err) {
            lastErr = err;
            await fs.promises.rm(stagingPath, { recursive: true, force: true }).catch(() => {});
        }
    }
    if (lastErr || !chosenUrl) {
        throw lastErr || new Error('Failed to clone extension repository');
    }

    try {
        const manifest = await getManifest(stagingPath);
        if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
            throw new Error('Cloned repository does not contain a valid manifest.json');
        }

        // Atomic swap with rollback protection
        if (fs.existsSync(extensionPath)) {
            await fs.promises.rename(extensionPath, backupPath);
        }
        try {
            await fs.promises.rename(stagingPath, extensionPath);
        } catch (swapErr) {
            if (fs.existsSync(backupPath) && !fs.existsSync(extensionPath)) {
                await fs.promises.rename(backupPath, extensionPath).catch(() => {});
            }
            throw swapErr;
        }
        await fs.promises.rm(backupPath, { recursive: true, force: true }).catch(() => {});

        const ver = await gitClient.getVersion(extensionPath).catch(() => ({
            currentCommitHash: '',
            remoteUrl: chosenUrl,
        }));
        return {
            shortCommitHash: (ver.currentCommitHash || 'latest').slice(0, 7),
            isUpToDate: false,
            remoteUrl: ver.remoteUrl || chosenUrl,
            manifest,
        };
    } catch (err) {
        await fs.promises.rm(stagingPath, { recursive: true, force: true }).catch(() => {});
        throw err;
    }
}

/**
 * Resolves the target directory for an extension operation.
 * If the caller requests one scope (local/global) and the folder only exists in the other
 * (and the user is admin), gracefully falls back to the actual location so delete/update
 * never fails with a confusing 404 or leaves a shadow copy behind.
 */
function resolveExistingExtensionPath(request, extensionNameSanitized, preferGlobal) {
    const globalPath = path.join(PUBLIC_DIRECTORIES.globalExtensions, extensionNameSanitized);
    const localPath = path.join(request.user.directories.extensions, extensionNameSanitized);
    const primary = preferGlobal ? globalPath : localPath;
    if (fs.existsSync(primary)) {
        return { extensionPath: primary, isGlobal: Boolean(preferGlobal) };
    }
    const fallback = preferGlobal ? localPath : globalPath;
    if (fs.existsSync(fallback)) {
        if (!preferGlobal && !request.user.profile.admin) {
            return { extensionPath: primary, isGlobal: Boolean(preferGlobal) };
        }
        return { extensionPath: fallback, isGlobal: !preferGlobal };
    }
    return { extensionPath: primary, isGlobal: Boolean(preferGlobal) };
}

export const router = express.Router();

/**
 * Feature flag guard: don't allow calling any of the endpoints if extensions are disabled
 * @type {import('express').RequestHandler}
 */
export const extensionsEnabledFeatureGuard = (_, response, next) => {
    const enabled = !!getConfigValue('extensions.enabled', true, 'boolean');
    if (!enabled) {
        response.sendStatus(404);
        return;
    }
    next();
};

router.use(extensionsEnabledFeatureGuard);

/**
 * HTTP POST handler function to clone a git repository from a provided URL.
 */
router.post('/install', async (request, response) => {
    try {
        const { url, global, branch } = request.body;

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to install global extensions.`);
            return response.status(403).send('Forbidden: No permission to install global extensions.');
        }

        if (!isValidUrl(url)) {
            return response.status(400).send('Bad Request: A valid URL is required in the request body.');
        }

        const parsedUrl = new URL(url);
        if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
            return response.status(400).send('Bad Request: Only HTTP and HTTPS protocols are supported for the Extension URL.');
        }

        const git = createGitClient({ backend: gitBackend });

        if (!fs.existsSync(path.join(request.user.directories.extensions))) {
            fs.mkdirSync(path.join(request.user.directories.extensions), { recursive: true });
        }

        if (!fs.existsSync(PUBLIC_DIRECTORIES.globalExtensions)) {
            fs.mkdirSync(PUBLIC_DIRECTORIES.globalExtensions, { recursive: true });
        }

        const basePath = global ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const extensionNameSanitized = sanitize(path.basename(parsedUrl.pathname, '.git'));
        if (!extensionNameSanitized) {
            return response.status(400).send('Could not determine the extension name from the URL. Please provide a valid git repository URL.');
        }

        const extensionPath = path.join(basePath, extensionNameSanitized);
        const folderName = path.basename(extensionPath);

        if (fs.existsSync(extensionPath)) {
            if (!fs.existsSync(path.join(extensionPath, 'manifest.json'))) {
                // Auto-clean broken leftover folder (no manifest)
                await fs.promises.rm(extensionPath, { recursive: true, force: true });
            } else if (!(await git.isRepoRoot(extensionPath))) {
                // Pre-bundled non-git copy (e.g. bundled JS-Slash-Runner): safely replace in-place with fresh git clone instead of failing 409
                const replaced = await replaceNonGitExtensionWithClone(git, parsedUrl.href, extensionPath, { branch });
                const { version, author, display_name } = replaced.manifest;
                console.info(`Pre-bundled non-git extension replaced with fresh clone at ${extensionPath}`);
                return response.send({ version, author, display_name, extensionPath, folderName });
            } else {
                return response.status(409).send(`Directory already exists at ${extensionPath}`);
            }
        }

        const cloneOptions = { depth: 1 };
        if (branch) {
            cloneOptions.branch = branch;
        }
        await git.clone(parsedUrl.href, extensionPath, cloneOptions);
        console.info(`Extension has been cloned to ${extensionPath} from ${parsedUrl.href} at ${branch || '(default)'} branch`);

        try {
            const manifest = await getManifest(extensionPath);
            if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
                throw new Error('Manifest is not a valid JSON object.');
            }
            const { version, author, display_name } = manifest;
            return response.send({ version, author, display_name, extensionPath, folderName });
        } catch (manifestError) {
            await fs.promises.rm(extensionPath, { recursive: true, force: true });
            throw manifestError;
        }
    } catch (error) {
        console.error('Importing extension failed', error);
        return response.status(500).send('Internal Server Error. Check the server logs for more details.');
    }
});

/**
 * HTTP POST handler to pull the latest updates from a git repository (supports both system git and pure-JS isomorphic-git,
 * plus safe in-place upgrade for pre-bundled non-git extensions whose manifest declares a Git homePage).
 */
router.post('/update', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send('Bad Request: A valid extensionName is required in the request body.');
        }

        const { extensionName, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized) {
            return response.status(400).send('Bad Request: A valid extensionName is required in the request body.');
        }

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to update global extensions.`);
            return response.status(403).send('Forbidden: No permission to update global extensions.');
        }

        const { extensionPath, isGlobal } = resolveExistingExtensionPath(request, extensionNameSanitized, Boolean(global));
        if (isGlobal && !request.user.profile.admin) {
            return response.status(403).send('Forbidden: No permission to update global extensions.');
        }

        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(`Directory does not exist at ${extensionPath}`);
        }

        const git = createGitClient({ backend: gitBackend });
        const isRepo = await git.isRepoRoot(extensionPath);
        if (!isRepo) {
            const fallbackUrls = await resolveFallbackGitUrls(extensionPath);
            if (fallbackUrls.length === 0) {
                throw new Error(`Directory is not a Git repository at ${extensionPath}`);
            }
            console.info(`[Extensions] Upgrading non-git bundled extension ${extensionNameSanitized} via ${fallbackUrls[0]} (${git.backend})`);
            const replaced = await replaceNonGitExtensionWithClone(git, fallbackUrls, extensionPath);
            return response.send({
                shortCommitHash: replaced.shortCommitHash,
                isUpToDate: replaced.isUpToDate,
                remoteUrl: replaced.remoteUrl,
                extensionPath,
            });
        }

        const result = await git.pullUpdate(extensionPath);
        console.info(result.isUpToDate
            ? `Extension is up to date at ${extensionPath}`
            : `Extension has been updated at ${extensionPath} (${result.shortCommitHash})`);

        return response.send({ ...result, extensionPath });
    } catch (error) {
        console.error('Updating extension failed', error);
        return response.status(500).send(error?.message || 'Internal Server Error. Check the server logs for more details.');
    }
});

router.post('/branches', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send('Bad Request: A valid extensionName is required in the request body.');
        }

        const { extensionName, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized) {
            return response.status(400).send('Bad Request: A valid extensionName is required in the request body.');
        }

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to list branches of global extensions.`);
            return response.status(403).send('Forbidden: No permission to list branches of global extensions.');
        }

        const { extensionPath, isGlobal } = resolveExistingExtensionPath(request, extensionNameSanitized, Boolean(global));
        if (isGlobal && !request.user.profile.admin) {
            return response.status(403).send('Forbidden: No permission to list branches of global extensions.');
        }

        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(`Directory does not exist at ${extensionPath}`);
        }

        const git = createGitClient({ backend: gitBackend });
        const result = await git.listBranches(extensionPath);
        return response.send(result);
    } catch (error) {
        console.error('Getting branches failed', error);
        return response.status(500).send('Internal Server Error. Check the server logs for more details.');
    }
});

router.post('/switch', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send('Bad Request: A valid extensionName is required in the request body.');
        }

        const { extensionName, branch, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized || !branch) {
            return response.status(400).send('Bad Request: A valid extensionName and branch are required in the request body.');
        }

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to switch branches of global extensions.`);
            return response.status(403).send('Forbidden: No permission to switch branches of global extensions.');
        }

        const { extensionPath, isGlobal } = resolveExistingExtensionPath(request, extensionNameSanitized, Boolean(global));
        if (isGlobal && !request.user.profile.admin) {
            return response.status(403).send('Forbidden: No permission to switch branches of global extensions.');
        }

        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(`Directory does not exist at ${extensionPath}`);
        }

        const git = createGitClient({ backend: gitBackend });
        await git.switchBranch(extensionPath, branch);
        console.info(`Checked out branch ${branch} at ${extensionPath}`);
        return response.sendStatus(204);
    } catch (error) {
        if (error?.statusCode === 404) {
            return response.status(404).send(error.message);
        }
        console.error('Switching branches failed', error);
        return response.status(500).send('Internal Server Error. Check the server logs for more details.');
    }
});

router.post('/move', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send('Bad Request: A valid extensionName is required in the request body.');
        }

        const { extensionName, source, destination } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized || !source || !destination) {
            return response.status(400).send('Bad Request: A valid extensionName, source, and destination are required in the request body.');
        }

        if (!request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to move extensions.`);
            return response.status(403).send('Forbidden: No permission to move extensions.');
        }

        const sourceDirectory = source === 'global' ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const destinationDirectory = destination === 'global' ? PUBLIC_DIRECTORIES.globalExtensions : request.user.directories.extensions;
        const sourcePath = path.join(sourceDirectory, extensionNameSanitized);
        const destinationPath = path.join(destinationDirectory, extensionNameSanitized);

        if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isDirectory()) {
            console.error(`Source directory does not exist at ${sourcePath}`);
            return response.status(404).send('Source directory does not exist.');
        }

        if (fs.existsSync(destinationPath)) {
            console.error(`Destination directory already exists at ${destinationPath}`);
            return response.status(409).send('Destination directory already exists.');
        }

        if (source === destination) {
            console.error('Source and destination directories are the same');
            return response.status(409).send('Source and destination directories are the same.');
        }

        fs.cpSync(sourcePath, destinationPath, { recursive: true, force: true });
        fs.rmSync(sourcePath, { recursive: true, force: true });
        console.info(`Extension has been moved from ${sourcePath} to ${destinationPath}`);

        return response.sendStatus(204);
    } catch (error) {
        console.error('Moving extension failed', error);
        return response.status(500).send('Internal Server Error. Check the server logs for more details.');
    }
});

/**
 * HTTP POST handler to get the current git commit hash, branch, and update availability.
 */
router.post('/version', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send('Bad Request: A valid extensionName is required in the request body.');
        }

        const { extensionName, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized) {
            return response.status(400).send('Bad Request: A valid extensionName is required in the request body.');
        }

        const { extensionPath } = resolveExistingExtensionPath(request, extensionNameSanitized, Boolean(global));
        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(`Directory does not exist at ${extensionPath}`);
        }

        const git = createGitClient({ backend: gitBackend });
        const isRepo = await git.isRepoRoot(extensionPath);
        if (!isRepo) {
            // If a pre-bundled extension (e.g. JS-Slash-Runner) has a Git homePage but no .git folder,
            // report remoteUrl + isUpToDate: false so update/reinstall buttons actually work instead of falsely claiming "already up to date".
            const fallbackUrl = await resolveFallbackGitUrl(extensionPath);
            return response.send({
                currentBranchName: '',
                currentCommitHash: '',
                isUpToDate: !fallbackUrl,
                remoteUrl: fallbackUrl || '',
            });
        }

        try {
            const ver = await git.getVersion(extensionPath);
            console.debug(extensionNameSanitized, ver.currentBranchName, ver.currentCommitHash);
            return response.send(ver);
        } catch (error) {
            console.warn(`Could not query git status for ${extensionNameSanitized}:`, error?.message || error);
            const fallbackUrl = await resolveFallbackGitUrl(extensionPath);
            return response.send({
                currentBranchName: '',
                currentCommitHash: '',
                isUpToDate: true,
                remoteUrl: fallbackUrl || '',
            });
        }
    } catch (error) {
        console.error('Getting extension version failed', error);
        return response.status(500).send('Internal Server Error. Check the server logs for more details.');
    }
});

/**
 * HTTP POST handler to delete an extension directory safely.
 * Uses `force: true` and handles local/global fallback cleanly so deleting an extension
 * never leaves ghost directories behind that later trigger 409 "Directory already exists".
 */
router.post('/delete', async (request, response) => {
    try {
        if (typeof request.body.extensionName !== 'string') {
            return response.status(400).send('Bad Request: A valid extensionName is required in the request body.');
        }

        const { extensionName, global } = request.body;
        const extensionNameSanitized = sanitize(extensionName);
        if (!extensionNameSanitized) {
            return response.status(400).send('Bad Request: A valid extensionName is required in the request body.');
        }

        if (global && !request.user.profile.admin) {
            console.error(`User ${request.user.profile.handle} does not have permission to delete global extensions.`);
            return response.status(403).send('Forbidden: No permission to delete global extensions.');
        }

        const { extensionPath, isGlobal } = resolveExistingExtensionPath(request, extensionNameSanitized, Boolean(global));
        if (isGlobal && !request.user.profile.admin) {
            return response.status(403).send('Forbidden: No permission to delete global extensions.');
        }

        if (!fs.existsSync(extensionPath)) {
            return response.status(404).send(`Directory does not exist at ${extensionPath}`);
        }

        await fs.promises.rm(extensionPath, { recursive: true, force: true });
        console.info(`Extension has been deleted at ${extensionPath}`);

        // In single-user mode, if a shadowed duplicate exists in the other scope (e.g. bundled global copy
        // underneath a user-local copy), remove it too so the deleted extension doesn't immediately resurrect
        // or trigger 409 "Directory already exists" when re-installing.
        const multiUser = getConfigValue('enableUserAccounts', false, 'boolean');
        if (!multiUser && request.user.profile.admin) {
            const otherBase = isGlobal ? request.user.directories.extensions : PUBLIC_DIRECTORIES.globalExtensions;
            const otherPath = path.join(otherBase, extensionNameSanitized);
            if (otherPath !== extensionPath && fs.existsSync(otherPath)) {
                await fs.promises.rm(otherPath, { recursive: true, force: true });
                console.info(`Removed shadowed duplicate extension at ${otherPath}`);
            }
        }

        return response.send(`Extension has been deleted at ${extensionPath}`);
    } catch (error) {
        console.error('Deleting extension failed', error);
        return response.status(500).send('Internal Server Error. Check the server logs for more details.');
    }
});

/**
 * Discover the extension folders
 * If the folder is called third-party, search for subfolders instead
 */
router.get('/discover', function (request, response) {
    if (!fs.existsSync(path.join(request.user.directories.extensions))) {
        fs.mkdirSync(path.join(request.user.directories.extensions), { recursive: true });
    }

    if (!fs.existsSync(PUBLIC_DIRECTORIES.globalExtensions)) {
        fs.mkdirSync(PUBLIC_DIRECTORIES.globalExtensions, { recursive: true });
    }

    const hasManifest = (parentDirectory, folder) => {
        const manifestExists = fs.existsSync(path.join(parentDirectory, folder, 'manifest.json'));
        if (!manifestExists) {
            console.warn(color.yellow(`Extension folder "${path.join(parentDirectory, folder)}" has no manifest.json and was skipped. Remove the folder to get rid of this warning.`));
        }
        return manifestExists;
    };

    const builtInExtensions = fs
        .readdirSync(PUBLIC_DIRECTORIES.extensions)
        .filter(f => fs.statSync(path.join(PUBLIC_DIRECTORIES.extensions, f)).isDirectory())
        .filter(f => f !== 'third-party')
        .filter(f => hasManifest(PUBLIC_DIRECTORIES.extensions, f))
        .map(f => ({ type: 'system', name: f }));

    const userExtensions = fs
        .readdirSync(path.join(request.user.directories.extensions))
        .filter(f => fs.statSync(path.join(request.user.directories.extensions, f)).isDirectory())
        .filter(f => hasManifest(request.user.directories.extensions, f))
        .map(f => ({ type: 'local', name: `third-party/${f}` }));

    const globalExtensions = fs
        .readdirSync(PUBLIC_DIRECTORIES.globalExtensions)
        .filter(f => fs.statSync(path.join(PUBLIC_DIRECTORIES.globalExtensions, f)).isDirectory())
        .filter(f => hasManifest(PUBLIC_DIRECTORIES.globalExtensions, f))
        .map(f => ({ type: 'global', name: `third-party/${f}` }))
        .filter(f => !userExtensions.some(e => e.name === f.name));

    const allExtensions = [...builtInExtensions, ...userExtensions, ...globalExtensions];
    console.debug('Extensions available for', request.user.profile.handle, allExtensions);

    return response.send(allExtensions);
});
