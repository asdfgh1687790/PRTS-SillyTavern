/**
 * Preset Stitcher — Declarative Recipes, Upstream Upgrade Resolution & 3-Way Diff
 */

import {
    deepClone,
    fastHash,
    generateUuid,
    normalizeName,
    normalizePreset,
} from './schema.js';
import { autoSplitPreset } from './splitter.js';
import { matchRegexScriptsForEntries } from './analyzer.js';
import { stitchPreset } from './stitcher.js';

/**
 * Create or update a Recipe object from the current stitch workspace.
 */
export function createRecipeFromWorkspace(workspace, meta = {}) {
    const now = new Date().toISOString();
    const sources = new Set();
    if (workspace.basePreset) sources.add(workspace.basePreset);
    for (const item of workspace.items || []) {
        if (item.sourcePreset) sources.add(item.sourcePreset);
    }

    return {
        id: meta.id || `rcp_${generateUuid()}`,
        name: String(meta.name || workspace.targetName || '未命名配方').trim(),
        description: String(meta.description || '').trim(),
        targetPresetName: String(workspace.targetName || '').trim(),
        createdAt: meta.createdAt || now,
        updatedAt: now,
        lastBuiltAt: meta.lastBuiltAt || null,
        sourcePresets: Array.from(sources),
        workspace: deepClone({
            targetName: workspace.targetName,
            basePreset: workspace.basePreset,
            paramPolicy: workspace.paramPolicy,
            regexPolicy: {
                includeBaseRegex: workspace.regexPolicy?.includeBaseRegex !== false,
                mergeStrategy: workspace.regexPolicy?.mergeStrategy || 'prefer-later',
                autoAllowPresetRegex: workspace.regexPolicy?.autoAllowPresetRegex !== false,
                extraExcludedIds: [...(workspace.regexPolicy?.extraExcludedIds || [])],
            },
            items: (workspace.items || []).map(item => ({
                itemId: item.itemId,
                kind: item.kind,
                moduleId: item.moduleId || null,
                title: item.title,
                category: item.category,
                zone: item.zone,
                sourcePreset: item.sourcePreset || '',
                headerEntryId: item.headerEntryId || null,
                anchor: deepClone(item.anchor || {
                    blockTitle: item.title,
                    entryIds: (item.entries || []).map(e => e.identifier),
                    entryNames: (item.entries || []).map(e => e.name),
                    firstId: item.entries?.[0]?.identifier || null,
                    lastId: item.entries?.[item.entries.length - 1]?.identifier || null,
                }),
                entries: deepClone(item.entries || []),
                enabledOverrides: deepClone(item.enabledOverrides || {}),
                contentOverrides: deepClone(item.contentOverrides || {}),
                varNamespace: item.varNamespace || '',
                varNamespaceTargets: [...(item.varNamespaceTargets || [])],
                includeRegex: item.includeRegex !== false,
                regexScripts: deepClone(item.regexScripts || []),
                disabledRegexIds: [...(item.disabledRegexIds || [])],
            })),
        }),
    };
}

/**
 * Compact recipe metadata safe for embedding inside preset.extensions.preset_stitcher_recipe.
 */
export function createCompactRecipeMeta(recipe) {
    return {
        schemaVersion: 1,
        recipeId: recipe.id,
        recipeName: recipe.name,
        builtAt: new Date().toISOString(),
        basePreset: recipe.workspace?.basePreset || '',
        sourcePresets: recipe.sourcePresets || [],
        itemCount: recipe.workspace?.items?.length || 0,
    };
}

/**
 * Compute a simple line-level diff summary between two texts (pure JS, no deps).
 */
export function computeLineDiff(oldText, newText, maxLines = 120) {
    const a = String(oldText ?? '').split(/\r?\n/);
    const b = String(newText ?? '').split(/\r?\n/);

    // Fast path for identical
    if (oldText === newText) return [];

    // Use LCS on bounded slices; fall back to set-diff for huge prompts
    if (a.length * b.length <= 250000) {
        const m = a.length;
        const n = b.length;
        const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
        for (let i = m - 1; i >= 0; i--) {
            for (let j = n - 1; j >= 0; j--) {
                if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
                else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
            }
        }
        const ops = [];
        let i = 0;
        let j = 0;
        while (i < m && j < n) {
            if (a[i] === b[j]) {
                ops.push({ type: 'same', line: a[i] });
                i++;
                j++;
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                ops.push({ type: 'del', line: a[i++] });
            } else {
                ops.push({ type: 'add', line: b[j++] });
            }
        }
        while (i < m) ops.push({ type: 'del', line: a[i++] });
        while (j < n) ops.push({ type: 'add', line: b[j++] });

        // Keep only changed lines plus 1 line of context around them
        const keep = new Uint8Array(ops.length);
        for (let k = 0; k < ops.length; k++) {
            if (ops[k].type !== 'same') {
                keep[k] = 1;
                if (k > 0) keep[k - 1] = 1;
                if (k + 1 < ops.length) keep[k + 1] = 1;
            }
        }
        const compact = [];
        let skipping = false;
        for (let k = 0; k < ops.length; k++) {
            if (keep[k]) {
                skipping = false;
                compact.push(ops[k]);
                if (compact.length >= maxLines) break;
            } else if (!skipping) {
                skipping = true;
                compact.push({ type: 'ellipsis', line: '…' });
            }
        }
        return compact;
    }

    // Fallback for very long prompts
    const setA = new Set(a);
    const setB = new Set(b);
    const out = [];
    for (const line of a) {
        if (!setB.has(line)) out.push({ type: 'del', line });
        if (out.length >= maxLines / 2) break;
    }
    for (const line of b) {
        if (!setA.has(line)) out.push({ type: 'add', line });
        if (out.length >= maxLines) break;
    }
    return out;
}

/**
 * Resolve a single preset-slice item against a (possibly newer) upstream preset
 * using 3-tier matching:
 *  Tier 1: Exact identifier match
 *  Tier 2: Normalized name match
 *  Tier 3: Re-split block anchor match (finds newly added entries inside the same section!)
 */
function resolveSliceAgainstUpstream(item, upstreamPreset, upstreamName) {
    const norm = normalizePreset(upstreamPreset, upstreamName);
    const split = autoSplitPreset(upstreamPreset, upstreamName);
    const upById = new Map(norm.orderedEntries.map(e => [e.identifier, e]));
    const upByNormName = new Map();
    for (const e of norm.orderedEntries) {
        const nk = normalizeName(e.name);
        if (nk && !upByNormName.has(nk)) upByNormName.set(nk, e);
    }

    const oldEntries = item.entries || [];
    const oldById = new Map(oldEntries.map(e => [e.identifier, e]));
    const oldByNormName = new Map();
    for (const e of oldEntries) {
        const nk = normalizeName(e.name);
        if (nk && !oldByNormName.has(nk)) oldByNormName.set(nk, e);
    }

    // Tier 1 & 2: Match each recorded old entry in upstream
    const matchedUpstreamIds = new Set();
    const remappedEnabledOverrides = deepClone(item.enabledOverrides || {});
    const remappedContentOverrides = deepClone(item.contentOverrides || {});
    const matchedPairs = []; // { oldEntry, newEntry, matchBy }
    const removedEntries = [];

    for (const oldE of oldEntries) {
        let newE = upById.get(oldE.identifier);
        let matchBy = 'id';
        if (!newE) {
            const nk = normalizeName(oldE.name);
            const candidate = nk ? upByNormName.get(nk) : null;
            if (candidate && !matchedUpstreamIds.has(candidate.identifier)) {
                newE = candidate;
                matchBy = 'name';
                // Migrate overrides to new identifier
                if (Object.prototype.hasOwnProperty.call(remappedEnabledOverrides, oldE.identifier)) {
                    remappedEnabledOverrides[newE.identifier] = remappedEnabledOverrides[oldE.identifier];
                    delete remappedEnabledOverrides[oldE.identifier];
                }
                if (Object.prototype.hasOwnProperty.call(remappedContentOverrides, oldE.identifier)) {
                    remappedContentOverrides[newE.identifier] = remappedContentOverrides[oldE.identifier];
                    delete remappedContentOverrides[oldE.identifier];
                }
            }
        }

        if (newE) {
            matchedUpstreamIds.add(newE.identifier);
            matchedPairs.push({ oldEntry: oldE, newEntry: newE, matchBy });
        } else {
            removedEntries.push(oldE);
        }
    }

    // Tier 3: Find matching upstream block(s) to discover newly added entries inside this slice's section
    const candidateBlockScores = split.blocks.map(blk => {
        let overlap = 0;
        for (const id of blk.entryIds) {
            if (matchedUpstreamIds.has(id)) overlap++;
        }
        const titleMatch = normalizeName(blk.title) && normalizeName(blk.title) === normalizeName(item.anchor?.blockTitle || item.title);
        const headerMatch = item.headerEntryId && blk.headerEntryId === item.headerEntryId;
        const score = overlap * 10 + (headerMatch ? 25 : 0) + (titleMatch ? 15 : 0);
        return { blk, overlap, score };
    }).filter(x => x.score > 0).sort((a, b) => b.score - a.score);

    const addedEntries = [];
    let resolvedEntries = [];

    if (candidateBlockScores.length > 0 && candidateBlockScores[0].overlap >= Math.max(1, Math.floor(oldEntries.length * 0.5))) {
        // Use the upstream block's ordering so newly inserted entries land in their exact upstream spot
        const bestBlock = candidateBlockScores[0].blk;
        const blockEntrySet = new Set(bestBlock.entryIds);
        for (const ue of bestBlock.entries) {
            if (!matchedUpstreamIds.has(ue.identifier)) {
                addedEntries.push(ue);
            }
            resolvedEntries.push(deepClone({ ...ue, sourcePreset: upstreamName }));
        }
        // Append any matched entries that moved outside bestBlock
        for (const pair of matchedPairs) {
            if (!blockEntrySet.has(pair.newEntry.identifier)) {
                resolvedEntries.push(deepClone({ ...pair.newEntry, sourcePreset: upstreamName }));
            }
        }
    } else {
        // Fallback: preserve matched entries in original slice order
        resolvedEntries = matchedPairs.map(pair => deepClone({
            ...pair.newEntry,
            sourcePreset: upstreamName,
        }));
    }

    // Preserve local user toggle state when upstream did not force-remove the entry:
    // If user had explicitly enabled/disabled an entry differently from upstream default,
    // record or honor enabledOverrides.
    const modifiedEntries = [];
    const toggledUpstreamEntries = [];
    for (const { oldEntry, newEntry, matchBy } of matchedPairs) {
        const oldHash = oldEntry.contentHash || fastHash(oldEntry.content);
        const newHash = newEntry.contentHash || fastHash(newEntry.content);
        if (oldHash !== newHash || oldEntry.name !== newEntry.name || oldEntry.role !== newEntry.role) {
            modifiedEntries.push({
                oldEntry,
                newEntry,
                matchBy,
                lineDiff: computeLineDiff(oldEntry.content, newEntry.content),
            });
        }
        if (oldEntry.enabled !== newEntry.enabled) {
            toggledUpstreamEntries.push({
                identifier: newEntry.identifier,
                name: newEntry.name,
                oldEnabled: oldEntry.enabled,
                newEnabled: newEntry.enabled,
            });
            // Keep user's previous choice unless they want upstream defaults
            if (!Object.prototype.hasOwnProperty.call(remappedEnabledOverrides, newEntry.identifier)) {
                remappedEnabledOverrides[newEntry.identifier] = oldEntry.enabled;
            }
        }
    }

    // Re-match linked regex scripts from the new upstream preset
    const oldRegexMap = new Map((item.regexScripts || []).map(r => [r.id || r.scriptName, r]));
    const newRegexMatch = matchRegexScriptsForEntries(resolvedEntries, norm.regexScripts);
    const newRegexScripts = newRegexMatch.matched.map(m => m.script);
    const newRegexMap = new Map(newRegexScripts.map(r => [r.id || r.scriptName, r]));

    const regexAdded = [];
    const regexRemoved = [];
    const regexModified = [];
    for (const [k, nr] of newRegexMap.entries()) {
        const or = oldRegexMap.get(k);
        if (!or) regexAdded.push(nr);
        else if (or.findRegex !== nr.findRegex || or.replaceString !== nr.replaceString || or.disabled !== nr.disabled) {
            regexModified.push({ before: or, after: nr });
        }
    }
    for (const [k, or] of oldRegexMap.entries()) {
        if (!newRegexMap.has(k)) regexRemoved.push(or);
    }

    const updatedItem = deepClone(item);
    updatedItem.sourcePreset = upstreamName;
    updatedItem.entries = resolvedEntries;
    updatedItem.enabledOverrides = remappedEnabledOverrides;
    updatedItem.contentOverrides = remappedContentOverrides;
    updatedItem.regexScripts = newRegexScripts;
    updatedItem.anchor = {
        blockTitle: item.anchor?.blockTitle || item.title,
        entryIds: resolvedEntries.map(e => e.identifier),
        entryNames: resolvedEntries.map(e => e.name),
        firstId: resolvedEntries[0]?.identifier || null,
        lastId: resolvedEntries[resolvedEntries.length - 1]?.identifier || null,
    };

    return {
        updatedItem,
        diff: {
            itemId: item.itemId,
            title: item.title,
            oldSource: item.sourcePreset,
            newSource: upstreamName,
            added: addedEntries,
            removed: removedEntries,
            modified: modifiedEntries,
            toggledUpstream: toggledUpstreamEntries,
            regexAdded,
            regexRemoved,
            regexModified,
            hasChanges: addedEntries.length > 0
                || removedEntries.length > 0
                || modifiedEntries.length > 0
                || regexAdded.length > 0
                || regexRemoved.length > 0
                || regexModified.length > 0,
        },
    };
}

/**
 * Plan an upgrade/hot-reload of a Recipe when one or more upstream presets changed
 * or were remapped (e.g. { '咩咩_ver_6.1.2': '咩咩_ver_6.2.0' }).
 *
 * Returns a preview report (per-item diffs, upgraded workspace, compiled preset & diagnosis)
 * without mutating the original recipe until the user confirms.
 */
export function planRecipeUpgrade(recipe, presetLookup = {}, sourceRemap = {}, options = {}) {
    const nextWorkspace = deepClone(recipe.workspace);
    const remapName = (oldName) => (oldName && sourceRemap[oldName] ? sourceRemap[oldName] : oldName);

    // Remap base preset & param sources
    if (nextWorkspace.basePreset) {
        nextWorkspace.basePreset = remapName(nextWorkspace.basePreset);
    }
    if (nextWorkspace.paramPolicy) {
        for (const k of ['sampling', 'format', 'connection']) {
            if (nextWorkspace.paramPolicy[k] && !nextWorkspace.paramPolicy[k].startsWith('__')) {
                nextWorkspace.paramPolicy[k] = remapName(nextWorkspace.paramPolicy[k]);
            }
        }
    }

    const itemReports = [];
    const missingSources = new Set();
    const updatedItems = [];

    for (const item of nextWorkspace.items || []) {
        if (item.kind !== 'preset-slice' || !item.sourcePreset) {
            // Library modules or custom static items stay untouched
            updatedItems.push(deepClone(item));
            itemReports.push({
                itemId: item.itemId,
                title: item.title,
                kind: item.kind,
                status: 'kept-static',
                hasChanges: false,
                added: [],
                removed: [],
                modified: [],
                toggledUpstream: [],
                regexAdded: [],
                regexRemoved: [],
                regexModified: [],
            });
            continue;
        }

        const targetSourceName = remapName(item.sourcePreset);
        const upstreamPreset = presetLookup[targetSourceName];
        if (!upstreamPreset) {
            missingSources.add(targetSourceName);
            updatedItems.push(deepClone(item));
            itemReports.push({
                itemId: item.itemId,
                title: item.title,
                kind: item.kind,
                status: 'missing-source',
                oldSource: item.sourcePreset,
                newSource: targetSourceName,
                hasChanges: false,
                added: [],
                removed: [],
                modified: [],
                toggledUpstream: [],
                regexAdded: [],
                regexRemoved: [],
                regexModified: [],
            });
            continue;
        }

        const resolved = resolveSliceAgainstUpstream(item, upstreamPreset, targetSourceName);
        updatedItems.push(resolved.updatedItem);
        itemReports.push({
            ...resolved.diff,
            kind: item.kind,
            status: resolved.diff.hasChanges ? 'updated' : 'unchanged',
        });
    }

    nextWorkspace.items = updatedItems;

    // Build upgraded preset preview & variable diagnosis
    const nextRecipe = createRecipeFromWorkspace(nextWorkspace, {
        id: recipe.id,
        name: recipe.name,
        description: recipe.description,
        createdAt: recipe.createdAt,
        lastBuiltAt: new Date().toISOString(),
    });

    const compiled = stitchPreset(nextWorkspace, presetLookup, {
        currentPreset: options.currentPreset,
        embedRecipeMeta: options.embedRecipeMeta !== false,
        recipeMeta: createCompactRecipeMeta(nextRecipe),
    });

    const totals = itemReports.reduce((acc, r) => {
        acc.added += r.added.length;
        acc.removed += r.removed.length;
        acc.modified += r.modified.length;
        acc.regexAdded += r.regexAdded.length;
        acc.regexRemoved += r.regexRemoved.length;
        acc.regexModified += r.regexModified.length;
        if (r.hasChanges) acc.changedItems++;
        return acc;
    }, {
        added: 0,
        removed: 0,
        modified: 0,
        regexAdded: 0,
        regexRemoved: 0,
        regexModified: 0,
        changedItems: 0,
    });

    return {
        sourceRemap: deepClone(sourceRemap),
        missingSources: Array.from(missingSources),
        totals,
        itemReports,
        nextWorkspace,
        nextRecipe,
        compiledPreset: compiled.preset,
        diagnosis: compiled.diagnosis,
    };
}
