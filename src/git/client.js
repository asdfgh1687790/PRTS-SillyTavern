import fs from 'node:fs';
import path from 'node:path';

import { sync as commandExistsSync } from 'command-exists';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/node';
import simpleGit, { CheckRepoActions } from 'simple-git';

/** @type {{ AUTO: 'auto', SYSTEM: 'system', BUILTIN: 'builtin' }} */
export const GIT_BACKENDS = {
    AUTO: 'auto',
    SYSTEM: 'system',
    BUILTIN: 'builtin',
};

const SIMPLE_GIT_OPTIONS = Object.freeze({ timeout: { block: 5 * 60 * 1000 } });

/**
 * @param {string | undefined | null} preferredBackend
 * @returns {'system' | 'builtin'}
 */
export function resolveGitBackend(preferredBackend) {
    const normalized = typeof preferredBackend === 'string' ? preferredBackend.trim().toLowerCase() : GIT_BACKENDS.AUTO;
    const backend = normalized === GIT_BACKENDS.SYSTEM
        ? GIT_BACKENDS.SYSTEM
        : normalized === GIT_BACKENDS.BUILTIN
            ? GIT_BACKENDS.BUILTIN
            : GIT_BACKENDS.AUTO;
    const systemGitAvailable = commandExistsSync('git');

    if (backend === GIT_BACKENDS.SYSTEM && !systemGitAvailable) {
        throw new Error('System git backend is configured, but no git binary was found in PATH.');
    }

    if (backend === GIT_BACKENDS.SYSTEM || (backend === GIT_BACKENDS.AUTO && systemGitAvailable)) {
        return GIT_BACKENDS.SYSTEM;
    }

    return GIT_BACKENDS.BUILTIN;
}

/**
 * @typedef {object} GitCloneOptions
 * @property {number} [depth]
 * @property {string} [branch]
 */

const SUPPORTED_CLONE_OPTIONS = new Set(['depth', 'branch']);

/**
 * @param {GitCloneOptions} [options]
 * @returns {{ depth?: number, branch?: string }}
 */
function normalizeCloneOptions(options = {}) {
    for (const key of Object.keys(options)) {
        if (!SUPPORTED_CLONE_OPTIONS.has(key)) {
            throw new Error(`Unsupported clone option: ${key}`);
        }
    }
    return { depth: options.depth, branch: options.branch };
}

/**
 * @typedef {object} GitClient
 * @property {'system' | 'builtin'} backend
 * @property {(url: string, localPath: string, options?: GitCloneOptions) => Promise<void>} clone
 * @property {(repoPath: string) => Promise<boolean>} isRepoRoot
 * @property {(repoPath: string) => Promise<{ currentBranchName: string, currentCommitHash: string, isUpToDate: boolean, remoteUrl: string }>} getVersion
 * @property {(repoPath: string) => Promise<{ shortCommitHash: string, isUpToDate: boolean, remoteUrl: string }>} pullUpdate
 * @property {(repoPath: string) => Promise<Array<{ current: boolean, commit: string, name: string, label: string }>>} listBranches
 * @property {(repoPath: string, branch: string) => Promise<void>} switchBranch
 */

/**
 * @param {{ backend?: string }} [options]
 * @returns {GitClient}
 */
export function createGitClient(options = {}) {
    const backend = resolveGitBackend(options.backend);
    if (backend === GIT_BACKENDS.SYSTEM) {
        return new SimpleGitClient();
    }

    return new IsomorphicGitClient();
}

/**
 * @implements {GitClient}
 */
class SimpleGitClient {
    constructor() {
        this.backend = GIT_BACKENDS.SYSTEM;
        this.git = simpleGit();
    }

    async clone(url, localPath, options = {}) {
        const { depth, branch } = normalizeCloneOptions(options);
        /** @type {Record<string, any>} */
        const cloneOptions = {};

        if (depth !== undefined) {
            cloneOptions['--depth'] = depth;
        }

        if (branch) {
            cloneOptions['--branch'] = branch;
        }

        await this.git.clone(url, localPath, cloneOptions);
    }

    async isRepoRoot(repoPath) {
        if (!fs.existsSync(path.join(repoPath, '.git'))) return false;
        const g = simpleGit({ baseDir: repoPath, ...SIMPLE_GIT_OPTIONS });
        return g.checkIsRepo(CheckRepoActions.IS_REPO_ROOT);
    }

    async getVersion(repoPath) {
        const g = simpleGit({ baseDir: repoPath, ...SIMPLE_GIT_OPTIONS });
        const currentCommitHash = await g.revparse(['HEAD']);
        const currentBranch = await g.branch();
        const currentBranchName = currentBranch.current;
        await g.fetch('origin');
        const log = await g.log({
            from: currentCommitHash,
            to: `origin/${currentBranchName}`,
        });
        const remotes = await g.getRemotes(true);
        const remoteUrl = remotes[0]?.refs?.fetch || '';
        return {
            currentBranchName,
            currentCommitHash,
            isUpToDate: remotes.length === 0 ? true : log.total === 0,
            remoteUrl,
        };
    }

    async pullUpdate(repoPath) {
        const g = simpleGit({ baseDir: repoPath, ...SIMPLE_GIT_OPTIONS });
        const info = await this.getVersion(repoPath);
        if (!info.isUpToDate) {
            await g.pull('origin', info.currentBranchName);
        }
        await g.fetch('origin');
        const fullCommitHash = await g.revparse(['HEAD']);
        return {
            shortCommitHash: fullCommitHash.slice(0, 7),
            isUpToDate: info.isUpToDate,
            remoteUrl: info.remoteUrl,
        };
    }

    async listBranches(repoPath) {
        const g = simpleGit({ baseDir: repoPath, ...SIMPLE_GIT_OPTIONS });
        const isShallow = await g.revparse(['--is-shallow-repository']) === 'true';
        if (isShallow) {
            await g.fetch('origin', ['--unshallow']);
        }
        await g.remote(['set-branches', 'origin', '*']);
        await g.fetch('origin');
        const localBranches = await g.branchLocal();
        const remoteBranches = await g.branch(['-r', '--list', 'origin/*']);
        return [
            ...Object.values(localBranches.branches),
            ...Object.values(remoteBranches.branches),
        ].map(b => ({ current: b.current, commit: b.commit, name: b.name, label: b.label }));
    }

    async switchBranch(repoPath, branch) {
        const g = simpleGit({ baseDir: repoPath, ...SIMPLE_GIT_OPTIONS });
        const branches = await g.branchLocal();
        if (String(branch).startsWith('origin/')) {
            const localBranch = branch.replace('origin/', '');
            if (branches.all.includes(localBranch)) {
                await g.checkout(localBranch);
                return;
            }
            await g.checkoutBranch(localBranch, branch);
            return;
        }
        if (!branches.all.includes(branch)) {
            const err = new Error(`Branch ${branch} does not exist locally`);
            err.statusCode = 404;
            throw err;
        }
        const currentBranch = await g.branch();
        if (currentBranch.current === branch) return;
        await g.checkout(branch);
    }
}

/**
 * Pure JavaScript Git backend via isomorphic-git (used on Android APK and Windows machines without system git).
 * @implements {GitClient}
 */
class IsomorphicGitClient {
    constructor() {
        this.backend = GIT_BACKENDS.BUILTIN;
    }

    async clone(url, localPath, options = {}) {
        const { depth, branch } = normalizeCloneOptions(options);

        await git.clone({
            fs,
            http,
            dir: localPath,
            url,
            depth,
            ref: branch,
            singleBranch: depth !== undefined || Boolean(branch),
        });
    }

    async isRepoRoot(repoPath) {
        return fs.existsSync(path.join(repoPath, '.git'));
    }

    async #resolveRemoteUrl(repoPath) {
        try {
            const url = await git.getConfig({ fs, dir: repoPath, path: 'remote.origin.url' });
            if (url) return url;
        } catch { /* ignore */ }
        try {
            const remotes = await git.listRemotes({ fs, dir: repoPath });
            return remotes.find(r => r.remote === 'origin')?.url || remotes[0]?.url || '';
        } catch {
            return '';
        }
    }

    async getVersion(repoPath) {
        const currentCommitHash = await git.resolveRef({ fs, dir: repoPath, ref: 'HEAD' });
        const currentBranchName = (await git.currentBranch({ fs, dir: repoPath, fullname: false })) || 'main';
        const remoteUrl = await this.#resolveRemoteUrl(repoPath);

        if (!remoteUrl) {
            return { currentBranchName, currentCommitHash, isUpToDate: true, remoteUrl: '' };
        }

        await git.fetch({
            fs,
            http,
            dir: repoPath,
            remote: 'origin',
            ref: currentBranchName,
            singleBranch: true,
            depth: 1,
        });

        let remoteCommitHash = currentCommitHash;
        try {
            remoteCommitHash = await git.resolveRef({ fs, dir: repoPath, ref: `refs/remotes/origin/${currentBranchName}` });
        } catch {
            try {
                remoteCommitHash = await git.resolveRef({ fs, dir: repoPath, ref: 'FETCH_HEAD' });
            } catch { /* ignore */ }
        }

        return {
            currentBranchName,
            currentCommitHash,
            isUpToDate: currentCommitHash === remoteCommitHash,
            remoteUrl,
        };
    }

    async pullUpdate(repoPath) {
        const before = await this.getVersion(repoPath);
        if (!before.remoteUrl) {
            throw new Error(`No git remote configured at ${repoPath}`);
        }
        if (!before.isUpToDate) {
            try {
                await git.fastForward({
                    fs,
                    http,
                    dir: repoPath,
                    remote: 'origin',
                    ref: before.currentBranchName,
                    singleBranch: true,
                });
            } catch {
                // Force checkout remote tip if local shallow clone diverged
                const remoteOid = await git.resolveRef({
                    fs,
                    dir: repoPath,
                    ref: `refs/remotes/origin/${before.currentBranchName}`,
                });
                await git.writeRef({
                    fs,
                    dir: repoPath,
                    ref: `refs/heads/${before.currentBranchName}`,
                    value: remoteOid,
                    force: true,
                });
                await git.checkout({
                    fs,
                    dir: repoPath,
                    ref: before.currentBranchName,
                    force: true,
                });
            }
        }
        const afterHash = await git.resolveRef({ fs, dir: repoPath, ref: 'HEAD' });
        return {
            shortCommitHash: afterHash.slice(0, 7),
            isUpToDate: before.currentCommitHash === afterHash,
            remoteUrl: before.remoteUrl,
        };
    }

    async listBranches(repoPath) {
        const remoteUrl = await this.#resolveRemoteUrl(repoPath);
        if (remoteUrl) {
            await git.fetch({ fs, http, dir: repoPath, remote: 'origin', singleBranch: false, depth: 1 });
        }
        const current = (await git.currentBranch({ fs, dir: repoPath, fullname: false })) || '';
        const local = await git.listBranches({ fs, dir: repoPath });
        const remote = await git.listBranches({ fs, dir: repoPath, remote: 'origin' }).catch(() => []);
        const results = [];
        for (const name of local) {
            const commit = await git.resolveRef({ fs, dir: repoPath, ref: `refs/heads/${name}` }).catch(() => '');
            results.push({ current: name === current, commit, name, label: name });
        }
        for (const name of remote) {
            if (name === 'HEAD') continue;
            const commit = await git.resolveRef({ fs, dir: repoPath, ref: `refs/remotes/origin/${name}` }).catch(() => '');
            results.push({ current: false, commit, name: `origin/${name}`, label: `origin/${name}` });
        }
        return results;
    }

    async switchBranch(repoPath, branch) {
        const isRemote = String(branch).startsWith('origin/');
        const targetBranch = isRemote ? String(branch).slice('origin/'.length) : String(branch);
        await git.fetch({ fs, http, dir: repoPath, remote: 'origin', ref: targetBranch, singleBranch: true, depth: 1 });
        await git.checkout({ fs, dir: repoPath, ref: targetBranch, remote: 'origin', force: true });
    }
}
