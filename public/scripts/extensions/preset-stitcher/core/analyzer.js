/**
 * Preset Stitcher — Variable Dependency & Regex Linkage Analyzer
 * Supports native SillyTavern macros ({{setvar}}, {{addvar}}, {{getvar}}, global/inc/dec)
 * and EJS / JS-Slash-Runner variable syntax (<% getvar(...) / setvar(...) %>).
 */

import { deepClone, normalizeName } from './schema.js';

const WRITE_MACROS = new Set(['setvar', 'addvar', 'incvar', 'decvar']);
const GLOBAL_WRITE_MACROS = new Set(['setglobalvar', 'addglobalvar', 'incglobalvar', 'decglobalvar']);
const READ_MACROS = new Set(['getvar']);
const GLOBAL_READ_MACROS = new Set(['getglobalvar']);

// Common HTML/ST tags to ignore when inferring custom XML tags for regex matching
const IGNORED_TAGS = new Set([
    'div', 'span', 'p', 'br', 'hr', 'b', 'i', 'u', 's', 'em', 'strong', 'small', 'big',
    'a', 'img', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'code', 'blockquote', 'details', 'summary',
    'style', 'script', 'link', 'meta', 'head', 'body', 'html', 'iframe', 'svg', 'path',
    'button', 'input', 'textarea', 'select', 'option', 'label', 'form', 'section', 'article',
    'header', 'footer', 'nav', 'main', 'aside', 'figure', 'figcaption', 'audio', 'video',
    'user', 'char', 'system', 'assistant', 'example', 'rule', 'rules', 'note', 'notes',
    'output', 'input', 'format', 'prompt', 'context', 'content', 'text', 'title', 'name',
    'player_character', 'story_scene_format',
]);

/**
 * Parse balanced {{ ... }} macros recursively so nested macros inside setvar/addvar
 * values (e.g. {{setvar::x::...{{getvar::y}}...}}) are both captured accurately.
 */
export function scanBalancedMacros(text) {
    const str = String(text ?? '');
    const results = [];
    const stack = [];

    for (let i = 0; i < str.length - 1; i++) {
        if (str[i] === '{' && str[i + 1] === '{') {
            stack.push(i);
            i++;
        } else if (str[i] === '}' && str[i + 1] === '}' && stack.length > 0) {
            const start = stack.pop();
            const end = i + 2;
            const inner = str.slice(start + 2, i);
            results.push({ start, end, inner });
            i++;
        }
    }
    return results;
}

function parseMacroInner(inner) {
    const sepIdx = inner.indexOf('::');
    if (sepIdx === -1) return null;
    const cmd = inner.slice(0, sepIdx).trim().toLowerCase();
    const rest = inner.slice(sepIdx + 2);
    const secondSep = rest.indexOf('::');
    const varName = (secondSep === -1 ? rest : rest.slice(0, secondSep)).trim();
    const value = secondSep === -1 ? undefined : rest.slice(secondSep + 2);
    if (!varName || varName.includes('{{')) return null;
    return { cmd, varName, value };
}

/**
 * Extract all variable reads/writes/resets from a single normalized entry.
 */
export function extractEntryVariables(entry) {
    const content = String(entry?.content ?? '');
    const resets = new Set();
    const sets = new Set();
    const adds = new Set();
    const gets = new Set();
    const globalWrites = new Set();
    const globalReads = new Set();
    const hits = [];

    if (!content) {
        return {
            resets: [],
            sets: [],
            adds: [],
            gets: [],
            globalWrites: [],
            globalReads: [],
            hits,
        };
    }

    // 1. Native ST macros
    const macros = scanBalancedMacros(content);
    for (const m of macros) {
        const parsed = parseMacroInner(m.inner);
        if (!parsed) continue;
        const { cmd, varName, value } = parsed;
        if (cmd === 'setvar') {
            const trimmedVal = String(value ?? '').trim();
            if (trimmedVal === '') {
                resets.add(varName);
                hits.push({ kind: 'reset', syntax: 'macro', varName, start: m.start, end: m.end });
            } else {
                sets.add(varName);
                hits.push({ kind: 'set', syntax: 'macro', varName, start: m.start, end: m.end });
            }
        } else if (cmd === 'addvar' || cmd === 'incvar' || cmd === 'decvar') {
            adds.add(varName);
            hits.push({ kind: 'add', syntax: 'macro', varName, start: m.start, end: m.end });
        } else if (READ_MACROS.has(cmd)) {
            gets.add(varName);
            hits.push({ kind: 'get', syntax: 'macro', varName, start: m.start, end: m.end });
        } else if (GLOBAL_WRITE_MACROS.has(cmd)) {
            globalWrites.add(varName);
            hits.push({ kind: 'globalWrite', syntax: 'macro', varName, start: m.start, end: m.end });
        } else if (GLOBAL_READ_MACROS.has(cmd)) {
            globalReads.add(varName);
            hits.push({ kind: 'globalRead', syntax: 'macro', varName, start: m.start, end: m.end });
        }
    }

    // 2. EJS / JS-Slash-Runner blocks (<% ... %>)
    const ejsRe = /<%[\s\S]*?%>/g;
    let ejsMatch;
    while ((ejsMatch = ejsRe.exec(content)) !== null) {
        const block = ejsMatch[0];
        const getRe = /\bgetvar\s*\(\s*['"`]([^'"`]+)['"`]/g;
        let gm;
        while ((gm = getRe.exec(block)) !== null) {
            gets.add(gm[1]);
            hits.push({ kind: 'get', syntax: 'ejs', varName: gm[1] });
        }
        const setRe = /\bsetvar\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*([^)]*)\)/g;
        let sm;
        while ((sm = setRe.exec(block)) !== null) {
            const valArg = sm[2].trim();
            if (valArg === "''" || valArg === '""' || valArg === '``') {
                resets.add(sm[1]);
                hits.push({ kind: 'reset', syntax: 'ejs', varName: sm[1] });
            } else {
                sets.add(sm[1]);
                hits.push({ kind: 'set', syntax: 'ejs', varName: sm[1] });
            }
        }
    }

    return {
        resets: Array.from(resets),
        sets: Array.from(sets),
        adds: Array.from(adds),
        gets: Array.from(gets),
        globalWrites: Array.from(globalWrites),
        globalReads: Array.from(globalReads),
        hits,
    };
}

/**
 * Analyze the full 3-stage variable pipeline across an ordered list of entries.
 *
 * @param {Array} entries Normalized entries in execution order
 * @param {Object} [options]
 * @param {boolean} [options.activeOnly=false] Only inspect enabled entries for pipeline warnings
 * @param {Map<string, Set<string>>} [options.sourceProducersByPreset] Optional map presetName -> Set of vars written anywhere in that source preset (to distinguish external World Info vars from missing internal writers)
 */
export function analyzeVariablePipeline(entries, options = {}) {
    const activeOnly = Boolean(options.activeOnly);
    const sourceProducersByPreset = options.sourceProducersByPreset || null;

    const varMap = new Map();
    const perEntry = new Map();

    const ensureVar = (name) => {
        if (!varMap.has(name)) {
            varMap.set(name, {
                name,
                resets: [],
                sets: [],
                adds: [],
                gets: [],
                writerSources: new Set(),
                readerSources: new Set(),
            });
        }
        return varMap.get(name);
    };

    entries.forEach((entry, idx) => {
        const info = extractEntryVariables(entry);
        perEntry.set(entry.identifier, info);
        if (activeOnly && !entry.enabled) return;

        const ref = {
            index: idx,
            identifier: entry.identifier,
            name: entry.name,
            enabled: entry.enabled,
            sourcePreset: entry.sourcePreset || '',
        };

        for (const v of info.resets) {
            const rec = ensureVar(v);
            rec.resets.push(ref);
        }
        for (const v of info.sets) {
            const rec = ensureVar(v);
            rec.sets.push(ref);
            if (ref.sourcePreset) rec.writerSources.add(ref.sourcePreset);
        }
        for (const v of info.adds) {
            const rec = ensureVar(v);
            rec.adds.push(ref);
            if (ref.sourcePreset) rec.writerSources.add(ref.sourcePreset);
        }
        for (const v of info.gets) {
            const rec = ensureVar(v);
            rec.gets.push(ref);
            if (ref.sourcePreset) rec.readerSources.add(ref.sourcePreset);
        }
    });

    const diagnostics = {
        missingReset: [],
        missingConsumer: [],
        missingProducer: [],
        externalVars: [],
        orderInversion: [],
        crossPresetConflict: [],
    };

    for (const rec of varMap.values()) {
        const allWrites = [...rec.sets, ...rec.adds];
        const firstAdd = rec.adds[0];
        const firstReset = rec.resets[0];
        const firstWriteIdx = allWrites.length > 0 ? Math.min(...allWrites.map(x => x.index)) : -1;
        const lastWriteIdx = allWrites.length > 0 ? Math.max(...allWrites.map(x => x.index)) : -1;
        const firstReadIdx = rec.gets.length > 0 ? Math.min(...rec.gets.map(x => x.index)) : -1;
        const lastReadIdx = rec.gets.length > 0 ? Math.max(...rec.gets.map(x => x.index)) : -1;

        // 1. addvar used without an upstream reset (empty setvar before first add)
        if (firstAdd && (!firstReset || firstReset.index > firstAdd.index)) {
            diagnostics.missingReset.push({
                varName: rec.name,
                firstAdd,
                sources: Array.from(rec.writerSources),
            });
        }

        // 2. Variable written (set/add) but never consumed via getvar
        if (allWrites.length > 0 && rec.gets.length === 0) {
            diagnostics.missingConsumer.push({
                varName: rec.name,
                writers: allWrites,
                sources: Array.from(rec.writerSources),
            });
        }

        // 3. Variable read via getvar with no writer or reset
        if (rec.gets.length > 0 && allWrites.length === 0 && rec.resets.length === 0) {
            let producedInSource = false;
            if (sourceProducersByPreset) {
                for (const src of rec.readerSources) {
                    if (sourceProducersByPreset.get(src)?.has(rec.name)) {
                        producedInSource = true;
                        break;
                    }
                }
            }
            if (producedInSource) {
                diagnostics.missingProducer.push({
                    varName: rec.name,
                    readers: rec.gets,
                    sources: Array.from(rec.readerSources),
                });
            } else {
                diagnostics.externalVars.push({
                    varName: rec.name,
                    readers: rec.gets,
                    sources: Array.from(rec.readerSources),
                });
            }
        }

        // 4. Order inversion: read occurs before the first/last non-reset write
        if (firstReadIdx !== -1 && lastWriteIdx !== -1 && lastReadIdx < firstWriteIdx) {
            diagnostics.orderInversion.push({
                varName: rec.name,
                firstWrite: allWrites.find(x => x.index === firstWriteIdx),
                lastRead: rec.gets.find(x => x.index === lastReadIdx),
            });
        }

        // 5. Cross-preset conflict: 2+ distinct source presets write the same variable
        if (rec.writerSources.size > 1) {
            diagnostics.crossPresetConflict.push({
                varName: rec.name,
                sources: Array.from(rec.writerSources),
                writers: allWrites,
            });
        }
    }

    return {
        variables: varMap,
        perEntry,
        diagnostics,
        summary: {
            totalVars: varMap.size,
            missingResetCount: diagnostics.missingReset.length,
            missingConsumerCount: diagnostics.missingConsumer.length,
            missingProducerCount: diagnostics.missingProducer.length,
            externalVarCount: diagnostics.externalVars.length,
            orderInversionCount: diagnostics.orderInversion.length,
            conflictCount: diagnostics.crossPresetConflict.length,
        },
    };
}

/**
 * Collect the set of all variable names written (set/add/reset) in a preset.
 */
export function collectPresetProducedVars(entries) {
    const produced = new Set();
    for (const e of entries) {
        const info = extractEntryVariables(e);
        for (const v of info.resets) produced.add(v);
        for (const v of info.sets) produced.add(v);
        for (const v of info.adds) produced.add(v);
    }
    return produced;
}

/**
 * Find companion entries in a source preset that reset, produce, or consume target variables.
 */
export function findCompanionEntries(sourceEntries, varNames, role = 'reset') {
    const targetSet = new Set(varNames);
    if (targetSet.size === 0) return [];
    const matched = [];
    for (const entry of sourceEntries) {
        const info = extractEntryVariables(entry);
        let hits = [];
        if (role === 'reset') {
            hits = info.resets.filter(v => targetSet.has(v));
        } else if (role === 'consumer') {
            hits = info.gets.filter(v => targetSet.has(v));
        } else if (role === 'producer') {
            hits = [...info.sets, ...info.adds].filter(v => targetSet.has(v));
        }
        if (hits.length > 0) {
            matched.push({ entry, matchedVars: Array.from(new Set(hits)) });
        }
    }
    return matched;
}

/**
 * Safely rewrite variable names in a prompt's content with a namespace prefix.
 * Handles both ST macros ({{setvar/addvar/getvar/incvar/decvar::name...}}) and EJS calls.
 */
export function rewriteVariableNamespace(content, varNames, prefix) {
    if (!content || !prefix || !varNames || varNames.length === 0) return content;
    const targetSet = new Set(varNames);
    const cleanPrefix = String(prefix).replace(/[^a-zA-Z0-9_\u4e00-\u9fff]/g, '_');
    if (!cleanPrefix) return content;

    let result = String(content);

    // Rewrite ST macros
    const allCmds = [...WRITE_MACROS, ...READ_MACROS, ...GLOBAL_WRITE_MACROS, ...GLOBAL_READ_MACROS];
    const cmdPattern = allCmds.join('|');
    const macroRe = new RegExp(`(\\{\\{\\s*(?:${cmdPattern})\\s*::\\s*)([^:}]+?)(\\s*(?:::|\\}\\}))`, 'gi');
    result = result.replace(macroRe, (full, head, name, tail) => {
        const trimmed = name.trim();
        if (!targetSet.has(trimmed)) return full;
        if (trimmed.startsWith(`${cleanPrefix}_`)) return full;
        return `${head}${cleanPrefix}_${trimmed}${tail}`;
    });

    // Rewrite EJS getvar/setvar
    result = result.replace(/(<%[\s\S]*?%>)/g, block => {
        return block.replace(/(\b(?:get|set)var\s*\(\s*)(['"`])([^'"`]+)\2/g, (full, head, quote, name) => {
            if (!targetSet.has(name)) return full;
            if (name.startsWith(`${cleanPrefix}_`)) return full;
            return `${head}${quote}${cleanPrefix}_${name}${quote}`;
        });
    });

    return result;
}

/**
 * Extract domain signals (XML tags, bracket markers, special delimiters, prefixes)
 * from a list of prompt entries to match associated regex_scripts.
 */
export function extractEntrySignals(entries) {
    const xmlTags = new Set();
    const bracketTags = new Set();
    const specialTokens = new Set();
    const titlePrefixes = new Set();
    const titleKeywords = new Set();

    for (const entry of entries) {
        const content = String(entry?.content ?? '');
        const name = String(entry?.name ?? '').trim();

        // XML-like custom tags: <story_driver>, </special_status>, <wlog time="...">
        const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9_-]{1,40})(?:\s+[^<>]{0,80})?>/g;
        let tm;
        while ((tm = tagRe.exec(content)) !== null) {
            const tag = tm[1].toLowerCase();
            if (!IGNORED_TAGS.has(tag)) {
                xmlTags.add(tag);
            }
        }

        // Bracket markers like [NPC], [/NPC]
        const brRe = /\[\/?([A-Z][A-Z0-9_]{1,20})\]/g;
        let bm;
        while ((bm = brRe.exec(content)) !== null) {
            bracketTags.add(bm[1]);
        }

        // Special visual/format tokens
        if (content.includes('☆‹') || content.includes('☆<')) specialTokens.add('☆‹');
        if (/[↗↘⤴⤵〰]/.test(content)) specialTokens.add('tone_arrows');

        // Title prefixes: e.g. "💍结婚系统-..." -> "💍结婚系统", "👾特殊状态栏-..." -> "特殊状态栏"
        if (name) {
            const prefixMatch = name.match(/^([^\s\-:：—(（]{2,20})[\-:：—]/);
            if (prefixMatch) {
                const rawPrefix = prefixMatch[1].trim();
                const stripped = rawPrefix.replace(/^[^\u4e00-\u9fffA-Za-z0-9]+/, '').trim();
                if (rawPrefix.length >= 2) titlePrefixes.add(rawPrefix);
                if (stripped.length >= 2) titleKeywords.add(stripped);
            }
            const cleanTitle = normalizeName(name).replace(/^[^\u4e00-\u9fffA-Za-z0-9]+/, '').trim();
            if (cleanTitle.length >= 3 && cleanTitle.length <= 24) {
                titleKeywords.add(cleanTitle);
            }
        }
    }

    return {
        xmlTags: Array.from(xmlTags),
        bracketTags: Array.from(bracketTags),
        specialTokens: Array.from(specialTokens),
        titlePrefixes: Array.from(titlePrefixes),
        titleKeywords: Array.from(titleKeywords),
    };
}

/**
 * Determine whether a regex script is a visual divider (empty findRegex).
 */
export function isRegexDivider(script) {
    return !String(script?.findRegex ?? '').trim();
}

/**
 * Match a list of preset regex_scripts against a subset of prompt entries.
 */
export function matchRegexScriptsForEntries(entries, regexScripts) {
    if (!Array.isArray(regexScripts) || regexScripts.length === 0) {
        return { matched: [], unmatched: [], signals: extractEntrySignals(entries) };
    }

    const signals = extractEntrySignals(entries);
    const matched = [];
    const unmatched = [];

    for (const script of regexScripts) {
        if (!script || isRegexDivider(script)) continue;
        const find = String(script.findRegex ?? '');
        const findLower = find.toLowerCase();
        const sName = String(script.scriptName ?? '');
        const sNameLower = sName.toLowerCase();
        const reasons = [];
        let score = 0;

        // 1. XML tag match in findRegex (strongest signal)
        for (const tag of signals.xmlTags) {
            const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const tagPattern = new RegExp(`(?:<|\\\\<|&lt;)\\/?${escaped}\\b`, 'i');
            if (tagPattern.test(find) || findLower.includes(tag)) {
                reasons.push(`标签 <${tag}>`);
                score += 10;
            }
        }

        // 2. Bracket marker match (e.g. [NPC])
        for (const br of signals.bracketTags) {
            if (find.includes(br)) {
                reasons.push(`标记 [${br}]`);
                score += 8;
            }
        }

        // 3. Special syntax token match
        if (signals.specialTokens.includes('☆‹') && (find.includes('☆') || find.includes('‹'))) {
            reasons.push('双语语法 ☆‹...›');
            score += 9;
        }
        if (signals.specialTokens.includes('tone_arrows') && /[↗↘⤴⤵〰]/.test(find)) {
            reasons.push('语调箭头符号');
            score += 9;
        }

        // 4. Shared emoji/title prefix match (e.g. "💍结婚系统:" or "特殊状态栏")
        for (const prefix of signals.titlePrefixes) {
            if (sName.includes(prefix)) {
                reasons.push(`前缀 ${prefix}`);
                score += 8;
            }
        }
        for (const kw of signals.titleKeywords) {
            if (kw.length >= 3 && sNameLower.includes(kw.toLowerCase())) {
                // Avoid overly generic Chinese stopwords
                if (!['思维链', '前置', '通用', '默认', '自填', '说明', '禁用', '格式'].includes(kw)) {
                    reasons.push(`名称匹配 ${kw}`);
                    score += 5;
                }
            }
        }

        const scope = script.markdownOnly && script.promptOnly
            ? 'both'
            : script.markdownOnly
                ? 'display'
                : script.promptOnly
                    ? 'prompt'
                    : 'other';

        if (score >= 5) {
            matched.push({
                script: deepClone(script),
                id: script.id || script.scriptName,
                score,
                scope,
                reasons: Array.from(new Set(reasons)),
            });
        } else {
            unmatched.push({
                script: deepClone(script),
                id: script.id || script.scriptName,
                scope,
            });
        }
    }

    matched.sort((a, b) => b.score - a.score);
    return { matched, unmatched, signals };
}

/**
 * Deduplicate and merge regex scripts from multiple sources.
 */
export function mergeRegexScripts(scriptLists, strategy = 'prefer-later') {
    const merged = [];
    const byId = new Map();
    const bySignature = new Map();

    for (const list of scriptLists) {
        if (!Array.isArray(list)) continue;
        for (const raw of list) {
            if (!raw) continue;
            const script = deepClone(raw);
            const idKey = script.id ? String(script.id) : null;
            const sigKey = isRegexDivider(script)
                ? `divider::${script.scriptName || ''}::${merged.length}`
                : `${String(script.findRegex || '').trim()}::${JSON.stringify(script.placement || [])}::${Boolean(script.markdownOnly)}::${Boolean(script.promptOnly)}`;

            const existingIdx = (idKey && byId.has(idKey))
                ? byId.get(idKey)
                : (bySignature.has(sigKey) ? bySignature.get(sigKey) : -1);

            if (existingIdx !== -1) {
                if (strategy === 'prefer-later') {
                    merged[existingIdx] = script;
                } else if (strategy === 'keep-all') {
                    const idx = merged.length;
                    merged.push(script);
                    if (idKey) byId.set(idKey, idx);
                }
                // prefer-earlier: keep existing
            } else {
                const idx = merged.length;
                merged.push(script);
                if (idKey) byId.set(idKey, idx);
                if (!isRegexDivider(script)) bySignature.set(sigKey, idx);
            }
        }
    }

    return merged;
}
