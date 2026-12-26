/**
 * Preset Stitcher — Smart Auto-Splitter & Module Library Packaging
 */

import {
    SYSTEM_MARKER_IDS,
    deepClone,
    estimateTokens,
    fastHash,
    generateUuid,
    normalizePreset,
} from './schema.js';
import { extractEntryVariables, matchRegexScriptsForEntries } from './analyzer.js';

export const CATEGORY_META = {
    meta: { label: '说明与路由', color: '#64748b' },
    jailbreak: { label: '破甲与核心指令', color: '#ef4444' },
    var_reset: { label: '变量重置/初始化', color: '#f59e0b' },
    cot: { label: '思维链与推理', color: '#8b5cf6' },
    style_lang: { label: '文风与语言', color: '#ec4899' },
    narrative_pov: { label: '叙事与视角', color: '#06b6d4' },
    status_ui: { label: '状态栏与互动UI', color: '#10b981' },
    memory_log: { label: '记忆与世界日志', color: '#3b82f6' },
    world_char: { label: '角色与世界书槽位', color: '#14b8a6' },
    history: { label: '聊天历史锚点', color: '#6366f1' },
    post_assembly: { label: '后置装配与格式', color: '#f97316' },
    prefill: { label: '预填充与防截断', color: '#a855f7' },
    other: { label: '通用模块', color: '#94a3b8' },
};

const MAJOR_BAR_RE = /^[═━─=\-*~_·]{4,}|[═━─]{4,}/;
const NUMBERED_SECTION_RE = /^(?:[0-9]️⃣|🔟|\d+[\.、\)）]|[一二三四五六七八九十]+[、.．]|【[^】]+】)/;
const SUB_DIVIDER_RE = /^(?:⬇️|↓|▼|▸|—\s*.+\s*—|--+\s*.+\s*--+)/;

/**
 * Inspect whether a prompt entry acts as a visual/structural divider.
 * Returns { isDivider: boolean, level: 0|1|2, label: string }
 */
export function inspectDivider(entry) {
    const name = String(entry?.name ?? '').trim();
    const content = String(entry?.content ?? '').trim();

    if (entry?.marker || SYSTEM_MARKER_IDS.has(entry?.identifier)) {
        return { isDivider: false, level: 0, label: name };
    }

    if (content === '') {
        if (MAJOR_BAR_RE.test(name)) {
            return { isDivider: true, level: 1, kind: 'bar', label: name };
        }
        if (NUMBERED_SECTION_RE.test(name)) {
            return { isDivider: true, level: 1, kind: 'numbered', label: name };
        }
        if (SUB_DIVIDER_RE.test(name)) {
            return { isDivider: true, level: 2, kind: 'sub', label: name };
        }
        // Empty-content non-template entry (exclude "-自填" fillable slots)
        if (!/自填|placeholder|custom/i.test(name) && !entry?.system_prompt) {
            return { isDivider: true, level: 2, kind: 'empty_header', label: name };
        }
    }

    return { isDivider: false, level: 0, label: name };
}

/**
 * Detect paired XML wrapper names like "⭕️user" & "⭕️/user" or "<char>" & "</char>".
 */
function parseWrapperToken(name) {
    const trimmed = String(name ?? '').trim();
    const m1 = trimmed.match(/^([^\w\s/]{1,4})\s*(\/?)([a-zA-Z0-9_\u4e00-\u9fff]+)$/);
    if (m1) {
        return { prefix: m1[1], isClose: m1[2] === '/', tag: m1[3].toLowerCase() };
    }
    const m2 = trimmed.match(/^<(\/?)([a-zA-Z0-9_-]+)>$/);
    if (m2) {
        return { prefix: '<>', isClose: m2[1] === '/', tag: m2[2].toLowerCase() };
    }
    return null;
}

/**
 * Extract UI hints embedded in prompt names such as (二选一), (多选一), (别关), (使用必开).
 */
export function extractEntryHints(entries) {
    const hints = new Set();
    for (const e of entries) {
        const n = String(e?.name ?? '');
        if (/二选一|三选一|多选一/.test(n)) hints.add('含互斥单选组');
        if (/别关|必开|必须开启/.test(n)) hints.add('含必开/前置依赖');
        if (/世界书|lorebook/i.test(n)) hints.add('需搭配世界书');
        if (/自填/.test(n)) hints.add('含自填槽位');
    }
    return Array.from(hints);
}

/**
 * Infer a semantic category for a block from its title and member entries.
 */
export function classifyBlockCategory(entries, title = '') {
    const joinedNames = `${title} ${entries.map(e => e.name).join(' ')}`.toLowerCase();
    const markerIds = new Set(entries.filter(e => e.marker).map(e => e.identifier));

    if (markerIds.has('chatHistory')) return 'history';
    if (
        markerIds.has('charDescription')
        || markerIds.has('worldInfoBefore')
        || markerIds.has('worldInfoAfter')
        || markerIds.has('personaDescription')
        || markerIds.has('scenario')
        || markerIds.has('dialogueExamples')
    ) {
        return 'world_char';
    }

    if (/清空预设变量|重置变量|初始化变量|reset.?var/.test(joinedNames)) return 'var_reset';
    if (/破甲|jailbreak|越狱|防路由|免责|虚拟创作|主提示|main prompt/.test(joinedNames)) return 'jailbreak';
    if (/说明|readme|使用须知|公告/.test(joinedNames) && entries.length <= 3) return 'meta';
    if (/思维链|思维模式|cot|think|推理|大脑/.test(joinedNames)) return 'cot';
    if (/状态栏|选项|好感|小剧场|结婚|婚姻|status|affinity|selection|ui/.test(joinedNames)) return 'status_ui';
    if (/记忆|归档|wlog|世界运行|总结|summary|memory/.test(joinedNames)) return 'memory_log';
    if (/文风|写作|基调|语言|双语|方言|语气|禁令|字数|style|tone/.test(joinedNames)) return 'style_lang';
    if (/视角|人称|叙事|推进|平行线|定位|沉浸|pov|narrative/.test(joinedNames)) return 'narrative_pov';
    if (/插入|格式|装配|输入强调|后置|post.?history/.test(joinedNames)) return 'post_assembly';
    if (/预填充|防截断|prefill|assistant/.test(joinedNames) || entries.some(e => e.role === 'assistant')) {
        return 'prefill';
    }

    // Fallback: inspect variable usage
    let totalResets = 0;
    let totalGets = 0;
    for (const e of entries) {
        const v = extractEntryVariables(e);
        totalResets += v.resets.length;
        totalGets += v.gets.length;
    }
    if (totalResets >= 4 && totalGets === 0) return 'var_reset';
    if (totalGets >= 4) return 'post_assembly';

    return 'other';
}

function buildSmartTitle(entries, dividerTitle, index) {
    const cleanDiv = String(dividerTitle ?? '')
        .replace(/^[═━─=\-*~_·⬇️↓▼▸—\s]+|[═━─=\-*~_·—\s]+$/g, '')
        .trim();

    // If divider already has meaningful label beyond just "0️⃣" / "2️⃣" / "⬇️"
    const strippedNum = cleanDiv.replace(/^[0-9]️⃣|^🔟/, '').trim();
    if (strippedNum.length >= 2) {
        return cleanDiv;
    }

    const nonDividers = entries.filter(e => !inspectDivider(e).isDivider);
    if (nonDividers.length === 0) {
        return cleanDiv || `分隔区块 #${index + 1}`;
    }

    // Try common prefix across member names (e.g., "🧠思维链-", "💬语言-", "👾特殊状态栏-")
    const prefixes = new Map();
    for (const e of nonDividers) {
        const m = String(e.name || '').trim().match(/^([^\s\-:：—(（]{2,16})[\-:：—]/);
        if (m) {
            const p = m[1].trim();
            prefixes.set(p, (prefixes.get(p) || 0) + 1);
        }
    }
    if (prefixes.size > 0) {
        const sorted = Array.from(prefixes.entries()).sort((a, b) => b[1] - a[1]);
        const [topPrefix, count] = sorted[0];
        if (count >= 2 || nonDividers.length <= 2) {
            return cleanDiv ? `${cleanDiv} ${topPrefix}` : topPrefix;
        }
    }

    const firstName = String(nonDividers[0].name || '').trim();
    if (nonDividers.length === 1) {
        return cleanDiv ? `${cleanDiv} ${firstName}` : firstName;
    }
    const shortFirst = firstName.length > 18 ? `${firstName.slice(0, 18)}…` : firstName;
    return cleanDiv ? `${cleanDiv} ${shortFirst} 等(${nonDividers.length}条)` : `${shortFirst} 等(${nonDividers.length}条)`;
}

function finalizeBlock(rawGroup, index, allRegexScripts, seenChatHistory) {
    const entries = rawGroup.entries;
    const title = buildSmartTitle(entries, rawGroup.headerLabel, index);
    const category = classifyBlockCategory(entries, title);
    const hasInChat = entries.some(e => !e.marker && e.injection_position === 1);
    const hasMarker = entries.some(e => e.marker);

    let zone = seenChatHistory ? 'post_history' : 'pre_history';
    if (entries.some(e => e.identifier === 'chatHistory')) {
        zone = 'history';
    } else if (hasMarker) {
        zone = 'markers';
    } else if (hasInChat && entries.every(e => e.injection_position === 1)) {
        zone = 'in_chat';
    }

    const enabledEntries = entries.filter(e => e.enabled);
    const activeText = enabledEntries.map(e => e.content).join('\n');

    const varResets = new Set();
    const varWrites = new Set();
    const varReads = new Set();
    for (const e of entries) {
        const v = extractEntryVariables(e);
        v.resets.forEach(x => varResets.add(x));
        v.sets.forEach(x => varWrites.add(x));
        v.adds.forEach(x => varWrites.add(x));
        v.gets.forEach(x => varReads.add(x));
    }

    const regexMatch = matchRegexScriptsForEntries(entries, allRegexScripts);

    return {
        id: `blk_${index}_${fastHash(entries.map(e => e.identifier).join('|'))}`,
        index,
        title,
        level: rawGroup.level || 1,
        category,
        categoryLabel: CATEGORY_META[category]?.label || '通用模块',
        categoryColor: CATEGORY_META[category]?.color || '#94a3b8',
        zone,
        headerEntryId: rawGroup.headerEntryId || null,
        entryIds: entries.map(e => e.identifier),
        entries,
        enabledCount: enabledEntries.length,
        totalCount: entries.length,
        activeChars: activeText.length,
        estTokens: estimateTokens(activeText),
        hints: extractEntryHints(entries),
        variables: {
            resets: Array.from(varResets),
            writes: Array.from(varWrites),
            reads: Array.from(varReads),
        },
        linkedRegex: regexMatch.matched,
        linkedRegexIds: regexMatch.matched.map(m => m.id),
    };
}

/**
 * Automatically split a SillyTavern OpenAI preset into structured, semantic blocks.
 * Guarantees 100% coverage of orderedEntries with zero omissions.
 */
export function autoSplitPreset(rawPreset, presetName = '', options = {}) {
    const granularity = options.granularity || 'standard'; // 'coarse' | 'standard'
    const normalized = normalizePreset(rawPreset, presetName);
    const entries = normalized.orderedEntries;

    const groups = [];
    let current = null;
    let activeWrapperTag = null;

    const pushCurrent = () => {
        if (current && current.entries.length > 0) {
            groups.push(current);
        }
        current = null;
    };

    const startGroup = (entry, level, headerLabel, isHeader = false) => {
        pushCurrent();
        current = {
            level,
            headerLabel: headerLabel || '',
            headerEntryId: isHeader ? entry.identifier : null,
            entries: [entry],
        };
    };

    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        const div = inspectDivider(entry);
        const wrapper = parseWrapperToken(entry.name);

        // Keep paired wrapper blocks (e.g. ⭕️user ... personaDescription ... ⭕️/user) intact
        if (activeWrapperTag) {
            current.entries.push(entry);
            if (wrapper && wrapper.isClose && wrapper.tag === activeWrapperTag) {
                activeWrapperTag = null;
            }
            continue;
        }

        if (wrapper && !wrapper.isClose) {
            // Check if matching close exists within next 6 entries
            const hasClose = entries.slice(i + 1, i + 7).some(next => {
                const nw = parseWrapperToken(next.name);
                return nw && nw.isClose && nw.tag === wrapper.tag;
            });
            if (hasClose) {
                startGroup(entry, 2, `${wrapper.prefix}${wrapper.tag} 包裹区`, false);
                activeWrapperTag = wrapper.tag;
                continue;
            }
        }

        // Dedicated anchor for chatHistory
        if (entry.identifier === 'chatHistory') {
            startGroup(entry, 1, '聊天历史 (Chat History)', false);
            pushCurrent();
            continue;
        }

        // Group adjacent bare system markers (worldInfoBefore / scenario / etc.) together
        if (entry.marker) {
            const prevIsMarkerOnly = current && current.entries.every(e => e.marker);
            if (prevIsMarkerOnly) {
                current.entries.push(entry);
            } else {
                startGroup(entry, 1, entry.name, false);
            }
            continue;
        }

        // If previous group was markers-only and current entry is non-marker, start new group
        if (current && current.entries.every(e => e.marker)) {
            pushCurrent();
        }

        // Major divider (═══ or 0️⃣-9️⃣)
        if (div.isDivider && div.level === 1) {
            // If current group is ONLY a major bar divider (e.g. "═══") followed immediately by a header, merge the bar into the new group
            if (div.kind === 'bar') {
                startGroup(entry, 1, '', true);
            } else {
                startGroup(entry, 1, div.label, true);
            }
            continue;
        }

        // Sub-divider (⬇️ / — title — / empty header) in standard granularity
        if (div.isDivider && div.level === 2) {
            if (granularity === 'standard') {
                startGroup(entry, 2, div.label, true);
                continue;
            }
        }

        // Switch between relative (0) and in-chat absolute (1) injection
        if (current && current.entries.length > 0) {
            const last = current.entries[current.entries.length - 1];
            if (!last.marker && !inspectDivider(last).isDivider && last.injection_position !== entry.injection_position) {
                startGroup(entry, 2, entry.injection_position === 1 ? `深度注入 @${entry.injection_depth}` : '', false);
                continue;
            }
        }

        if (!current) {
            startGroup(entry, 1, '', false);
        } else {
            current.entries.push(entry);
        }
    }
    pushCurrent();

    // Post-pass: if a standalone bar-only divider block sits right before a real block, attach it or keep clearly labeled
    let seenChatHistory = false;
    const blocks = groups.map((g, idx) => {
        const blk = finalizeBlock(g, idx, normalized.regexScripts, seenChatHistory);
        if (g.entries.some(e => e.identifier === 'chatHistory')) {
            seenChatHistory = true;
        }
        return blk;
    });

    return {
        presetName,
        normalized,
        blocks,
        unattachedEntries: normalized.unattachedEntries,
        regexScripts: normalized.regexScripts,
    };
}

/**
 * Manually split a block into two blocks at entryOffset (1 .. entries.length - 1).
 */
export function splitBlockAt(blocks, blockId, entryOffset, allRegexScripts = []) {
    const idx = blocks.findIndex(b => b.id === blockId);
    if (idx === -1) return blocks;
    const target = blocks[idx];
    if (entryOffset <= 0 || entryOffset >= target.entries.length) return blocks;

    const leftEntries = target.entries.slice(0, entryOffset);
    const rightEntries = target.entries.slice(entryOffset);

    const nextBlocks = [...blocks];
    const leftBlock = finalizeBlock(
        { level: target.level, headerLabel: target.title, headerEntryId: target.headerEntryId, entries: leftEntries },
        idx,
        allRegexScripts,
        target.zone === 'post_history',
    );
    const rightBlock = finalizeBlock(
        { level: target.level, headerLabel: '', headerEntryId: null, entries: rightEntries },
        idx + 1,
        allRegexScripts,
        target.zone === 'post_history',
    );

    nextBlocks.splice(idx, 1, leftBlock, rightBlock);
    return nextBlocks.map((b, i) => ({ ...b, index: i }));
}

/**
 * Merge two adjacent blocks (at indexA and indexA + 1) into a single block.
 */
export function mergeAdjacentBlocks(blocks, blockIdA, blockIdB, allRegexScripts = []) {
    const idxA = blocks.findIndex(b => b.id === blockIdA);
    const idxB = blocks.findIndex(b => b.id === blockIdB);
    if (idxA === -1 || idxB === -1) return blocks;
    const firstIdx = Math.min(idxA, idxB);
    const secondIdx = Math.max(idxA, idxB);
    if (secondIdx !== firstIdx + 1) return blocks;

    const a = blocks[firstIdx];
    const b = blocks[secondIdx];
    const mergedEntries = [...a.entries, ...b.entries];
    const mergedBlock = finalizeBlock(
        { level: Math.min(a.level, b.level), headerLabel: a.title, headerEntryId: a.headerEntryId, entries: mergedEntries },
        firstIdx,
        allRegexScripts,
        a.zone === 'post_history',
    );

    const nextBlocks = [...blocks];
    nextBlocks.splice(firstIdx, 2, mergedBlock);
    return nextBlocks.map((blk, i) => ({ ...blk, index: i }));
}

/**
 * Package selected entries + linked regex scripts into a reusable Library Module.
 */
export function createLibraryModule({
    name,
    description = '',
    category = '',
    sourcePreset = '',
    entries = [],
    regexScripts = [],
    tags = [],
}) {
    const clonedEntries = deepClone(entries);
    const resolvedCategory = category || classifyBlockCategory(clonedEntries, name);
    const varResets = new Set();
    const varWrites = new Set();
    const varReads = new Set();

    for (const e of clonedEntries) {
        const v = extractEntryVariables(e);
        v.resets.forEach(x => varResets.add(x));
        v.sets.forEach(x => varWrites.add(x));
        v.adds.forEach(x => varWrites.add(x));
        v.gets.forEach(x => varReads.add(x));
    }

    return {
        id: `mod_${generateUuid()}`,
        name: String(name || '未命名积木').trim(),
        description: String(description || '').trim(),
        category: resolvedCategory,
        categoryLabel: CATEGORY_META[resolvedCategory]?.label || '通用模块',
        sourcePreset,
        tags: Array.isArray(tags) ? [...tags] : [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        entries: clonedEntries,
        regexScripts: deepClone(regexScripts),
        variables: {
            resets: Array.from(varResets),
            writes: Array.from(varWrites),
            reads: Array.from(varReads),
        },
        stats: {
            entryCount: clonedEntries.length,
            enabledCount: clonedEntries.filter(e => e.enabled).length,
            regexCount: regexScripts.length,
            estTokens: estimateTokens(clonedEntries.filter(e => e.enabled).map(e => e.content).join('\n')),
        },
    };
}
