/**
 * Preset Stitcher — Stitching & Assembly Engine
 * Resolves blocks/modules from multiple presets, handles UUID collisions,
 * variable namespace isolation, companion auto-pull, regex merging, and preset serialization.
 */

import {
    SYSTEM_PROMPT_IDS,
    buildPresetFromParts,
    deepClone,
    generateUuid,
    normalizePreset,
} from './schema.js';
import {
    analyzeVariablePipeline,
    collectPresetProducedVars,
    findCompanionEntries,
    matchRegexScriptsForEntries,
    mergeRegexScripts,
    rewriteVariableNamespace,
} from './analyzer.js';

/**
 * Create a Stitch Item from a preset block (live reference + snapshot fallback).
 */
export function createSliceItem({
    title,
    sourcePreset,
    entries,
    linkedRegex = [],
    category = 'other',
    zone = 'pre_history',
    headerEntryId = null,
}) {
    const clonedEntries = deepClone(entries).map(e => ({
        ...e,
        sourcePreset: e.sourcePreset || sourcePreset,
    }));
    return {
        itemId: `item_${generateUuid()}`,
        kind: 'preset-slice',
        title: String(title || '切片模块'),
        category,
        zone,
        sourcePreset,
        headerEntryId,
        anchor: {
            blockTitle: String(title || ''),
            entryIds: clonedEntries.map(e => e.identifier),
            entryNames: clonedEntries.map(e => e.name),
            firstId: clonedEntries[0]?.identifier || null,
            lastId: clonedEntries[clonedEntries.length - 1]?.identifier || null,
        },
        entries: clonedEntries,
        enabledOverrides: {}, // { [originalEntryId]: boolean }
        contentOverrides: {}, // { [originalEntryId]: string }
        varNamespace: '', // optional prefix to isolate variable collisions
        varNamespaceTargets: [], // empty = all vars written/read by this item
        includeRegex: true,
        regexScripts: deepClone(linkedRegex.map(r => (r.script ? r.script : r))),
        disabledRegexIds: [],
    };
}

/**
 * Create a Stitch Item from a saved Library Module.
 */
export function createLibraryItem(libModule) {
    const clonedEntries = deepClone(libModule.entries || []).map(e => ({
        ...e,
        sourcePreset: e.sourcePreset || libModule.sourcePreset || `积木:${libModule.name}`,
    }));
    return {
        itemId: `item_${generateUuid()}`,
        kind: 'library-module',
        moduleId: libModule.id,
        title: libModule.name,
        category: libModule.category || 'other',
        zone: 'pre_history',
        sourcePreset: libModule.sourcePreset || '',
        entries: clonedEntries,
        enabledOverrides: {},
        contentOverrides: {},
        varNamespace: '',
        varNamespaceTargets: [],
        includeRegex: true,
        regexScripts: deepClone(libModule.regexScripts || []),
        disabledRegexIds: [],
    };
}

/**
 * Initialize a full stitch workspace pre-populated from a base preset's blocks.
 */
export function createWorkspaceFromBlocks({
    basePresetName,
    blocks = [],
    baseRegexScripts = [],
    targetName = '',
}) {
    const items = blocks.map(blk => createSliceItem({
        title: blk.title,
        sourcePreset: basePresetName,
        entries: blk.entries,
        linkedRegex: blk.linkedRegex || [],
        category: blk.category,
        zone: blk.zone,
        headerEntryId: blk.headerEntryId,
    }));

    return {
        targetName: targetName || `${basePresetName}_缝合版`,
        basePreset: basePresetName,
        paramPolicy: {
            sampling: basePresetName,
            format: basePresetName,
            connection: '__keep_base__', // '__keep_base__' | '__current__' | presetName
        },
        regexPolicy: {
            includeBaseRegex: true,
            mergeStrategy: 'prefer-later', // 'prefer-later' | 'prefer-earlier' | 'keep-all'
            autoAllowPresetRegex: true,
            extraExcludedIds: [],
            baseRegexScripts: deepClone(baseRegexScripts),
        },
        items,
    };
}

/**
 * Flatten workspace items into resolved ordered entries, handling:
 * - per-entry enabled & content overrides
 * - variable namespace rewriting (if configured on an item)
 * - system identifier deduplication (system prompts/markers kept once; user UUID collisions remapped)
 */
export function resolveWorkspaceEntries(items) {
    const resolvedEntries = [];
    const seenIds = new Set();
    const uuidRemaps = [];
    const skippedSystemDupes = [];

    for (const item of items || []) {
        const nsPrefix = String(item.varNamespace || '').trim();
        let nsVars = Array.isArray(item.varNamespaceTargets) && item.varNamespaceTargets.length > 0
            ? item.varNamespaceTargets
            : null;

        // If namespace prefix is set without explicit var list, apply to all vars in this item
        if (nsPrefix && !nsVars) {
            const tempPipe = analyzeVariablePipeline(item.entries || []);
            nsVars = Array.from(tempPipe.variables.keys());
        }

        for (const rawEntry of item.entries || []) {
            const entry = deepClone(rawEntry);
            const origId = String(entry.identifier);

            if (Object.prototype.hasOwnProperty.call(item.enabledOverrides || {}, origId)) {
                entry.enabled = Boolean(item.enabledOverrides[origId]);
            }
            if (Object.prototype.hasOwnProperty.call(item.contentOverrides || {}, origId)) {
                entry.content = String(item.contentOverrides[origId]);
            }

            if (nsPrefix && nsVars && nsVars.length > 0 && !entry.marker) {
                entry.content = rewriteVariableNamespace(entry.content, nsVars, nsPrefix);
            }

            if (seenIds.has(origId)) {
                if (SYSTEM_PROMPT_IDS.has(origId)) {
                    // System markers/prompts (chatHistory, charDescription, main, etc.) must remain unique
                    skippedSystemDupes.push({
                        identifier: origId,
                        name: entry.name,
                        fromItem: item.title,
                    });
                    continue;
                }
                const newId = generateUuid();
                uuidRemaps.push({
                    oldId: origId,
                    newId,
                    name: entry.name,
                    fromItem: item.title,
                });
                entry.identifier = newId;
            }

            seenIds.add(entry.identifier);
            entry._itemId = item.itemId;
            entry._origId = origId;
            resolvedEntries.push(entry);
        }
    }

    return {
        entries: resolvedEntries,
        uuidRemaps,
        skippedSystemDupes,
    };
}

/**
 * Collect and merge regex scripts across base preset + all workspace items.
 */
export function resolveWorkspaceRegex(workspace, presetLookup = {}) {
    const policy = workspace.regexPolicy || {};
    const excludedSet = new Set(policy.extraExcludedIds || []);
    const lists = [];
    const provenance = new Map();

    // 1. Base preset regexes (if enabled)
    if (policy.includeBaseRegex) {
        const basePreset = presetLookup[workspace.basePreset];
        const baseScripts = Array.isArray(basePreset?.extensions?.regex_scripts)
            ? basePreset.extensions.regex_scripts
            : (policy.baseRegexScripts || []);
        const filtered = baseScripts.filter(s => s && !excludedSet.has(s.id || s.scriptName));
        for (const s of filtered) {
            provenance.set(s.id || s.scriptName, `底板:${workspace.basePreset}`);
        }
        lists.push(filtered);
    }

    // 2. Per-item linked regexes
    for (const item of workspace.items || []) {
        if (!item.includeRegex) continue;
        const itemDisabled = new Set(item.disabledRegexIds || []);
        let scripts = Array.isArray(item.regexScripts) ? item.regexScripts : [];

        // If preset-slice has no cached regexScripts, try matching dynamically from source preset
        if (scripts.length === 0 && item.sourcePreset && presetLookup[item.sourcePreset]) {
            const srcRegex = presetLookup[item.sourcePreset]?.extensions?.regex_scripts || [];
            if (srcRegex.length > 0) {
                const matched = matchRegexScriptsForEntries(item.entries || [], srcRegex);
                scripts = matched.matched.map(m => m.script);
            }
        }

        const filtered = scripts.filter(s => {
            const key = s?.id || s?.scriptName;
            return s && !itemDisabled.has(key) && !excludedSet.has(key);
        });
        for (const s of filtered) {
            provenance.set(s.id || s.scriptName, `模块:${item.title}`);
        }
        lists.push(filtered);
    }

    const merged = mergeRegexScripts(lists, policy.mergeStrategy || 'prefer-later');
    return {
        scripts: merged,
        provenance,
    };
}

/**
 * Diagnose variable health and regex linkage for the current stitch workspace.
 */
export function diagnoseWorkspace(workspace, presetLookup = {}, options = {}) {
    const { entries, uuidRemaps, skippedSystemDupes } = resolveWorkspaceEntries(workspace.items);

    const sourceProducersByPreset = new Map();
    for (const [pName, rawPreset] of Object.entries(presetLookup || {})) {
        if (!rawPreset) continue;
        const norm = normalizePreset(rawPreset, pName);
        sourceProducersByPreset.set(pName, collectPresetProducedVars(norm.orderedEntries));
    }

    const pipeline = analyzeVariablePipeline(entries, {
        activeOnly: Boolean(options.activeOnly),
        sourceProducersByPreset,
    });

    const regexResult = resolveWorkspaceRegex(workspace, presetLookup);

    // Suggest quick-fix companion entries for missing resets / consumers / producers
    const quickFixes = [];
    const existingIds = new Set(entries.map(e => e._origId || e.identifier));

    const collectFix = (type, list, role) => {
        const bySource = new Map();
        for (const issue of list) {
            for (const src of issue.sources || []) {
                if (!presetLookup[src]) continue;
                if (!bySource.has(src)) bySource.set(src, new Set());
                bySource.get(src).add(issue.varName);
            }
        }
        for (const [src, varSet] of bySource.entries()) {
            const norm = normalizePreset(presetLookup[src], src);
            const companions = findCompanionEntries(norm.orderedEntries, Array.from(varSet), role)
                .filter(c => !existingIds.has(c.entry.identifier));
            if (companions.length > 0) {
                quickFixes.push({
                    type,
                    role,
                    sourcePreset: src,
                    vars: Array.from(varSet),
                    entries: companions.map(c => c.entry),
                    matchedMap: companions.map(c => ({
                        identifier: c.entry.identifier,
                        name: c.entry.name,
                        matchedVars: c.matchedVars,
                    })),
                });
            }
        }
    };

    collectFix('pull_reset', pipeline.diagnostics.missingReset, 'reset');
    collectFix('pull_consumer', pipeline.diagnostics.missingConsumer, 'consumer');
    collectFix('pull_producer', pipeline.diagnostics.missingProducer, 'producer');

    return {
        entries,
        uuidRemaps,
        skippedSystemDupes,
        pipeline,
        regex: regexResult,
        quickFixes,
    };
}

/**
 * Compile the workspace into a final SillyTavern-ready OpenAI preset object.
 */
export function stitchPreset(workspace, presetLookup = {}, options = {}) {
    const basePreset = presetLookup[workspace.basePreset] || options.fallbackBasePreset || {};
    const policy = workspace.paramPolicy || {};

    const resolveSource = (val) => {
        if (!val || val === '__keep_base__') return basePreset;
        if (val === '__current__' && options.currentPreset) return options.currentPreset;
        return presetLookup[val] || basePreset;
    };

    const diagnosis = diagnoseWorkspace(workspace, presetLookup, { activeOnly: false });

    // Strip internal helper keys (_itemId, _origId) before serialization
    const cleanEntries = diagnosis.entries.map(e => {
        const clone = deepClone(e);
        delete clone._itemId;
        delete clone._origId;
        return clone;
    });

    const preset = buildPresetFromParts({
        basePreset,
        samplingSource: resolveSource(policy.sampling),
        formatSource: resolveSource(policy.format),
        connectionSource: resolveSource(policy.connection),
        orderedEntries: cleanEntries,
        unattachedEntries: [],
        regexScripts: diagnosis.regex.scripts,
        recipeMeta: options.embedRecipeMeta ? options.recipeMeta : null,
    });

    return {
        preset,
        diagnosis,
    };
}
