/**
 * Preset Stitcher — Core Schema & Normalization
 * Pure ESM (zero browser/ST runtime dependencies, testable directly in Node).
 */

export const SYSTEM_MARKER_IDS = new Set([
    'dialogueExamples',
    'chatHistory',
    'worldInfoAfter',
    'worldInfoBefore',
    'charDescription',
    'charPersonality',
    'scenario',
    'personaDescription',
]);

export const DEFAULT_SYSTEM_PROMPTS = [
    {
        name: 'Main Prompt',
        system_prompt: true,
        role: 'system',
        content: "Write {{char}}'s next reply in a fictional chat between {{charIfNotGroup}} and {{user}}.",
        identifier: 'main',
    },
    {
        name: 'Auxiliary Prompt',
        system_prompt: true,
        role: 'system',
        content: '',
        identifier: 'nsfw',
    },
    {
        identifier: 'dialogueExamples',
        name: 'Chat Examples',
        system_prompt: true,
        marker: true,
    },
    {
        name: 'Post-History Instructions',
        system_prompt: true,
        role: 'system',
        content: '',
        identifier: 'jailbreak',
    },
    {
        identifier: 'chatHistory',
        name: 'Chat History',
        system_prompt: true,
        marker: true,
    },
    {
        identifier: 'worldInfoAfter',
        name: 'World Info (after)',
        system_prompt: true,
        marker: true,
    },
    {
        identifier: 'worldInfoBefore',
        name: 'World Info (before)',
        system_prompt: true,
        marker: true,
    },
    {
        identifier: 'enhanceDefinitions',
        role: 'system',
        name: 'Enhance Definitions',
        content: "If you have more knowledge of {{char}}, add to the character's lore and personality to enhance them but keep the Character Sheet's definitions absolute.",
        system_prompt: true,
        marker: false,
    },
    {
        identifier: 'charDescription',
        name: 'Char Description',
        system_prompt: true,
        marker: true,
    },
    {
        identifier: 'charPersonality',
        name: 'Char Personality',
        system_prompt: true,
        marker: true,
    },
    {
        identifier: 'scenario',
        name: 'Scenario',
        system_prompt: true,
        marker: true,
    },
    {
        identifier: 'personaDescription',
        name: 'Persona Description',
        system_prompt: true,
        marker: true,
    },
];

export const SYSTEM_PROMPT_IDS = new Set(DEFAULT_SYSTEM_PROMPTS.map(p => p.identifier));

export const SAMPLING_KEYS = new Set([
    'temperature',
    'frequency_penalty',
    'presence_penalty',
    'top_p',
    'top_k',
    'top_a',
    'min_p',
    'repetition_penalty',
    'openai_max_context',
    'openai_max_tokens',
    'max_context_unlocked',
    'seed',
    'n',
    'bias_preset_selected',
    'show_thoughts',
    'reasoning_effort',
    'verbosity',
    'tool_reasoning_mode',
]);

export const FORMAT_KEYS = new Set([
    'names_behavior',
    'send_if_empty',
    'impersonation_prompt',
    'new_chat_prompt',
    'new_group_chat_prompt',
    'new_example_chat_prompt',
    'continue_nudge_prompt',
    'group_nudge_prompt',
    'wi_format',
    'scenario_format',
    'personality_format',
    'assistant_prefill',
    'assistant_impersonation',
    'use_sysprompt',
    'squash_system_messages',
    'continue_prefill',
    'continue_postfix',
    'wrap_in_quotes',
]);

export const STRUCTURAL_KEYS = new Set(['prompts', 'prompt_order', 'extensions']);

export function deepClone(value) {
    if (typeof structuredClone === 'function') {
        return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
}

export function generateUuid() {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
        return globalThis.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
        const r = (Math.random() * 16) | 0;
        const v = ch === 'x' ? r : (r & 0x3) | 0x8;
        return v.toString(16);
    });
}

export function fastHash(str) {
    const text = String(str ?? '');
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
}

export function estimateTokens(text) {
    if (!text) return 0;
    const s = String(text);
    let cjk = 0;
    let other = 0;
    for (let i = 0; i < s.length; i++) {
        const code = s.charCodeAt(i);
        if (code >= 0x4e00 && code <= 0x9fff) cjk++;
        else other++;
    }
    return Math.ceil(cjk * 1.15 + other / 3.8);
}

/**
 * Normalize a prompt or regex name for fuzzy matching across preset versions.
 */
export function normalizeName(name) {
    return String(name ?? '')
        .trim()
        .replace(/[\s\u3000]+/g, ' ')
        .replace(/[（(][^）)]*(?:ver|v\d|版本|多选一|二选一|三选一|必开|别关)[^）)]*[）)]/gi, '')
        .replace(/[_\-—–·:：]+/g, ' ')
        .trim()
        .toLowerCase();
}

/**
 * Extract the active prompt_order block from a preset.
 * SillyTavern Chat Completion uses character_id 100001; fallback to 100000 or first entry.
 */
export function getActivePromptOrder(preset) {
    const list = Array.isArray(preset?.prompt_order) ? preset.prompt_order : [];
    const entry100001 = list.find(item => Number(item?.character_id) === 100001 && Array.isArray(item?.order));
    if (entry100001) {
        return { characterId: 100001, order: deepClone(entry100001.order) };
    }
    const entry100000 = list.find(item => Number(item?.character_id) === 100000 && Array.isArray(item?.order));
    if (entry100000) {
        return { characterId: 100000, order: deepClone(entry100000.order) };
    }
    const firstValid = list.find(item => Array.isArray(item?.order));
    if (firstValid) {
        return { characterId: Number(firstValid.character_id) || 100001, order: deepClone(firstValid.order) };
    }
    const prompts = Array.isArray(preset?.prompts) ? preset.prompts : [];
    return {
        characterId: 100001,
        order: prompts.map(p => ({ identifier: p.identifier, enabled: p.enabled !== false })),
    };
}

/**
 * Normalize a raw prompt object + its prompt_order enabled flag.
 */
export function normalizePromptEntry(rawPrompt, enabled, orderIndex = -1, sourcePreset = '') {
    const id = String(rawPrompt?.identifier ?? generateUuid());
    const isMarker = Boolean(rawPrompt?.marker) || SYSTEM_MARKER_IDS.has(id);
    const isSystem = Boolean(rawPrompt?.system_prompt) || SYSTEM_PROMPT_IDS.has(id);
    const content = isMarker ? '' : String(rawPrompt?.content ?? '');
    return {
        identifier: id,
        name: String(rawPrompt?.name ?? id),
        role: rawPrompt?.role || (isMarker ? undefined : 'system'),
        content,
        enabled: Boolean(enabled),
        marker: isMarker,
        system_prompt: isSystem,
        injection_position: Number(rawPrompt?.injection_position ?? 0),
        injection_depth: Number(rawPrompt?.injection_depth ?? 4),
        injection_order: rawPrompt?.injection_order !== undefined ? Number(rawPrompt.injection_order) : 100,
        injection_trigger: Array.isArray(rawPrompt?.injection_trigger) ? [...rawPrompt.injection_trigger] : [],
        forbid_overrides: Boolean(rawPrompt?.forbid_overrides),
        orderIndex,
        sourcePreset,
        contentHash: fastHash(content),
        raw: deepClone(rawPrompt),
    };
}

/**
 * Convert a NormalizedEntry back into a SillyTavern prompt object.
 */
export function serializePromptEntry(entry) {
    const base = entry.raw && typeof entry.raw === 'object' ? deepClone(entry.raw) : {};
    base.identifier = entry.identifier;
    base.name = entry.name;
    base.system_prompt = Boolean(entry.system_prompt);
    base.marker = Boolean(entry.marker);

    if (entry.marker) {
        delete base.content;
        if (entry.role) base.role = entry.role;
        else delete base.role;
    } else {
        base.role = entry.role || 'system';
        base.content = String(entry.content ?? '');
        base.injection_position = Number(entry.injection_position ?? 0);
        base.injection_depth = Number(entry.injection_depth ?? 4);
        if (entry.injection_order !== undefined && entry.injection_order !== null) {
            base.injection_order = Number(entry.injection_order);
        }
        if (Array.isArray(entry.injection_trigger) && entry.injection_trigger.length > 0) {
            base.injection_trigger = [...entry.injection_trigger];
        } else if (base.injection_trigger !== undefined) {
            base.injection_trigger = [];
        }
        base.forbid_overrides = Boolean(entry.forbid_overrides);
        base.enabled = Boolean(entry.enabled);
    }
    return base;
}

/**
 * Normalize an entire SillyTavern OpenAI preset for analysis, splitting, and stitching.
 */
export function normalizePreset(rawPreset, presetName = '') {
    const preset = rawPreset && typeof rawPreset === 'object' ? rawPreset : {};
    const prompts = Array.isArray(preset.prompts) ? preset.prompts : [];
    const promptMap = new Map();
    for (const p of prompts) {
        if (p && p.identifier != null) {
            promptMap.set(String(p.identifier), p);
        }
    }

    const { characterId, order } = getActivePromptOrder(preset);
    const seen = new Set();
    const orderedEntries = [];

    for (let i = 0; i < order.length; i++) {
        const item = order[i];
        if (!item || item.identifier == null) continue;
        const id = String(item.identifier);
        if (seen.has(id)) continue;
        const rawPrompt = promptMap.get(id);
        if (!rawPrompt) continue; // skip orphan prompt_order entry
        seen.add(id);
        orderedEntries.push(normalizePromptEntry(rawPrompt, item.enabled !== false, orderedEntries.length, presetName));
    }

    const unattachedEntries = [];
    for (const p of prompts) {
        if (!p || p.identifier == null) continue;
        const id = String(p.identifier);
        if (!seen.has(id)) {
            seen.add(id);
            unattachedEntries.push(normalizePromptEntry(p, p.enabled === true, -1, presetName));
        }
    }

    const regexScripts = Array.isArray(preset.extensions?.regex_scripts)
        ? deepClone(preset.extensions.regex_scripts)
        : [];

    const enabledCount = orderedEntries.filter(e => e.enabled).length;
    const totalChars = orderedEntries.reduce((sum, e) => sum + (e.enabled ? e.content.length : 0), 0);

    return {
        name: presetName,
        characterId,
        orderedEntries,
        unattachedEntries,
        regexScripts,
        recipeMeta: preset.extensions?.preset_stitcher_recipe || null,
        stats: {
            totalPrompts: prompts.length,
            orderedCount: orderedEntries.length,
            unattachedCount: unattachedEntries.length,
            enabledCount,
            disabledCount: orderedEntries.length - enabledCount,
            regexCount: regexScripts.length,
            enabledRegexCount: regexScripts.filter(r => !r.disabled && r.findRegex).length,
            activeChars: totalChars,
            activeEstTokens: estimateTokens(
                orderedEntries.filter(e => e.enabled).map(e => e.content).join('\n'),
            ),
        },
    };
}

/**
 * Classify a top-level preset key into sampling / format / connection / structural.
 */
export function classifyTopLevelKey(key) {
    if (STRUCTURAL_KEYS.has(key)) return 'structural';
    if (SAMPLING_KEYS.has(key)) return 'sampling';
    if (FORMAT_KEYS.has(key)) return 'format';
    return 'connection';
}

/**
 * Build a complete, SillyTavern-compliant OpenAI preset object from assembled components.
 */
export function buildPresetFromParts({
    basePreset = {},
    samplingSource = null,
    formatSource = null,
    connectionSource = null,
    orderedEntries = [],
    unattachedEntries = [],
    regexScripts = null,
    recipeMeta = null,
}) {
    const result = deepClone(basePreset || {});

    const applyGroup = (source, groupName) => {
        if (!source || typeof source !== 'object') return;
        for (const [key, val] of Object.entries(source)) {
            if (classifyTopLevelKey(key) === groupName) {
                result[key] = deepClone(val);
            }
        }
    };

    if (samplingSource) applyGroup(samplingSource, 'sampling');
    if (formatSource) applyGroup(formatSource, 'format');
    if (connectionSource) applyGroup(connectionSource, 'connection');

    // Assemble prompts and prompt_order[100001] ensuring zero duplicate IDs and all 12 system prompts present
    const promptById = new Map();
    const order100001 = [];

    for (const entry of orderedEntries) {
        if (!entry || !entry.identifier) continue;
        const id = String(entry.identifier);
        if (promptById.has(id)) continue;
        promptById.set(id, serializePromptEntry(entry));
        order100001.push({ identifier: id, enabled: Boolean(entry.enabled) });
    }

    for (const entry of unattachedEntries) {
        if (!entry || !entry.identifier) continue;
        const id = String(entry.identifier);
        if (promptById.has(id)) continue;
        promptById.set(id, serializePromptEntry(entry));
    }

    // Ensure all 12 mandatory ST default system prompts exist in prompts[]
    for (const defPrompt of DEFAULT_SYSTEM_PROMPTS) {
        if (!promptById.has(defPrompt.identifier)) {
            promptById.set(defPrompt.identifier, deepClone(defPrompt));
        }
    }

    result.prompts = Array.from(promptById.values());

    // Preserve any non-100001 prompt_order blocks only if needed, always write authoritative 100001
    result.prompt_order = [
        {
            character_id: 100001,
            order: order100001,
        },
    ];

    // Extensions handling
    const extensions = result.extensions && typeof result.extensions === 'object'
        ? deepClone(result.extensions)
        : {};

    if (Array.isArray(regexScripts)) {
        if (regexScripts.length > 0) {
            extensions.regex_scripts = deepClone(regexScripts);
        } else {
            delete extensions.regex_scripts;
        }
    }

    if (recipeMeta) {
        extensions.preset_stitcher_recipe = deepClone(recipeMeta);
    } else if (recipeMeta === false) {
        delete extensions.preset_stitcher_recipe;
    }

    if (Object.keys(extensions).length > 0) {
        result.extensions = extensions;
    } else {
        delete result.extensions;
    }

    return result;
}

/**
 * Compare two presets and produce a structured diff (params, prompts, regex_scripts).
 */
export function diffPresets(presetA, presetB, nameA = 'A', nameB = 'B') {
    const normA = normalizePreset(presetA, nameA);
    const normB = normalizePreset(presetB, nameB);

    // 1. Top-level parameter diff
    const paramDiffs = [];
    const allKeys = new Set([
        ...Object.keys(presetA || {}),
        ...Object.keys(presetB || {}),
    ]);
    for (const key of allKeys) {
        if (STRUCTURAL_KEYS.has(key)) continue;
        const valA = presetA?.[key];
        const valB = presetB?.[key];
        if (JSON.stringify(valA) !== JSON.stringify(valB)) {
            paramDiffs.push({
                key,
                group: classifyTopLevelKey(key),
                valA,
                valB,
            });
        }
    }

    // 2. Prompt diff (match by identifier first, then by normalized name)
    const mapA = new Map(normA.orderedEntries.map(e => [e.identifier, e]));
    const mapB = new Map(normB.orderedEntries.map(e => [e.identifier, e]));
    const nameMapA = new Map();
    for (const e of normA.orderedEntries) {
        const nk = normalizeName(e.name);
        if (nk && !nameMapA.has(nk)) nameMapA.set(nk, e);
    }

    const matchedAIds = new Set();
    const added = [];
    const removed = [];
    const modified = [];
    const toggled = [];
    const unchanged = [];

    for (const eb of normB.orderedEntries) {
        let ea = mapA.get(eb.identifier);
        let matchBy = 'id';
        if (!ea) {
            const nk = normalizeName(eb.name);
            const candidate = nk ? nameMapA.get(nk) : null;
            if (candidate && !mapB.has(candidate.identifier) && !matchedAIds.has(candidate.identifier)) {
                ea = candidate;
                matchBy = 'name';
            }
        }
        if (!ea) {
            added.push(eb);
            continue;
        }
        matchedAIds.add(ea.identifier);
        const contentChanged = ea.content !== eb.content;
        const enabledChanged = ea.enabled !== eb.enabled;
        const metaChanged = ea.name !== eb.name || ea.role !== eb.role
            || ea.injection_position !== eb.injection_position
            || ea.injection_depth !== eb.injection_depth;

        if (contentChanged || metaChanged) {
            modified.push({ before: ea, after: eb, matchBy, contentChanged, enabledChanged, metaChanged });
        } else if (enabledChanged) {
            toggled.push({ before: ea, after: eb, matchBy });
        } else {
            unchanged.push({ before: ea, after: eb, matchBy });
        }
    }

    for (const ea of normA.orderedEntries) {
        if (!matchedAIds.has(ea.identifier)) {
            removed.push(ea);
        }
    }

    // 3. Regex diff
    const regexA = new Map(normA.regexScripts.map(r => [r.id || r.scriptName, r]));
    const regexB = new Map(normB.regexScripts.map(r => [r.id || r.scriptName, r]));
    const regexAdded = [];
    const regexRemoved = [];
    const regexModified = [];

    for (const [k, rb] of regexB.entries()) {
        const ra = regexA.get(k);
        if (!ra) {
            regexAdded.push(rb);
        } else if (
            ra.findRegex !== rb.findRegex
            || ra.replaceString !== rb.replaceString
            || ra.disabled !== rb.disabled
            || ra.scriptName !== rb.scriptName
            || JSON.stringify(ra.placement) !== JSON.stringify(rb.placement)
        ) {
            regexModified.push({ before: ra, after: rb });
        }
    }
    for (const [k, ra] of regexA.entries()) {
        if (!regexB.has(k)) regexRemoved.push(ra);
    }

    return {
        nameA,
        nameB,
        statsA: normA.stats,
        statsB: normB.stats,
        paramDiffs,
        prompts: { added, removed, modified, toggled, unchanged },
        regex: { added: regexAdded, removed: regexRemoved, modified: regexModified },
    };
}
