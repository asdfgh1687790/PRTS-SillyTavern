/**
 * Pure, DOM-free Preset Modularization Engine.
 * Projects SillyTavern's flat 100+ entry `prompts` + `prompt_order` structure into
 * clean, high-level functional Big Modules with:
 * - Automatic detection & collapse of mutually exclusive radio groups ((二选一)/(三选一)/(多选一))
 * - Visual divider suppression (while preserving 100% of underlying order & variables untouched)
 * - Protection of critical/required entries ((别关)/(必开)/variable reset/system markers)
 * - Module-level master toggle & radio group selection helpers
 */

export const PRESET_MODULE_DEFS = Object.freeze([
    {
        id: 'core_jailbreak',
        title: '核心指令与破甲',
        shortTitle: '核心破甲',
        icon: 'fa-solid fa-shield-halved',
        desc: '主系统指令、破甲/虚拟创作规则、防路由与核心召唤设定',
        isSystem: false,
    },
    {
        id: 'cot_reasoning',
        title: '思维链与推理模式',
        shortTitle: '思维推理',
        icon: 'fa-solid fa-brain',
        desc: '思维链步骤、故事/大纲/总结思维模式、防抢话与战斗/NPC推理',
        isSystem: false,
    },
    {
        id: 'style_language',
        title: '文风、语言与基调',
        shortTitle: '文风语言',
        icon: 'fa-solid fa-feather-pointed',
        desc: '文风流派、双语/方言输出规则、写作基调与行文禁令',
        isSystem: false,
    },
    {
        id: 'narrative_pov',
        title: '叙事导演、视角与沉浸',
        shortTitle: '叙事视角',
        icon: 'fa-solid fa-clapperboard',
        desc: '叙事导演、主客观视角、人称控制、故事推进节奏与生活沉浸细节',
        isSystem: false,
    },
    {
        id: 'status_ui',
        title: '状态栏、视觉引擎与互动',
        shortTitle: '状态互动',
        icon: 'fa-solid fa-sliders',
        desc: 'NPC/玩家状态栏、视觉生成引擎、好感度、互动选项、小剧场与DLC模块',
        isSystem: false,
    },
    {
        id: 'memory_world',
        title: '世界日志与剧情记忆',
        shortTitle: '记忆日志',
        icon: 'fa-solid fa-globe',
        desc: 'wlog 世界运行日志、伏笔/约定记录、剧情记忆归档与外部兼容',
        isSystem: false,
    },
    {
        id: 'assembly_prefill',
        title: '格式装配、防截断与预填充',
        shortTitle: '格式预填',
        icon: 'fa-solid fa-wand-magic-sparkles',
        desc: '消息强调、后置格式装配、防空回、防截断与预填充控制',
        isSystem: false,
    },
    {
        id: 'custom_other',
        title: '其他自定义条目',
        shortTitle: '其他条目',
        icon: 'fa-solid fa-puzzle-piece',
        desc: '未归入上述分类的自定义提示词条目',
        isSystem: false,
    },
    {
        id: 'system_core',
        title: '底层变量与上下文槽位',
        shortTitle: '底层槽位',
        icon: 'fa-solid fa-lock',
        desc: '清空变量、世界书/角色卡/人设/聊天历史注入槽位（建议保持默认）',
        isSystem: true,
    },
]);

const SYSTEM_MARKER_IDS = new Set([
    'worldInfoBefore',
    'worldInfoAfter',
    'personaDescription',
    'charDescription',
    'charPersonality',
    'scenario',
    'dialogueExamples',
    'chatHistory',
]);

const MAJOR_BAR_RE = /^[═━─=\-*~_·]{4,}/;
const NUMBERED_DIVIDER_RE = /^(?:[0-9]️⃣|🔟|⬇️|↓|▼|▸|—\s*.+\s*—|--+\s*.+\s*--+)/;
const EXCLUSIVE_HINT_RE = /[（(]\s*(?:二选一|三选一|四选一|多选一|单选)\s*[）)]/;
const REQUIRED_HINT_RE = /别关|必开|必须开启|勿关|请勿关闭|清空预设变量|重置变量|get世界书/i;
const WRAPPER_TAG_RE = /^(?:⭕️?|🏷️?)\s*\/?(?:user|char|system|persona|world|history)$/i;

/**
 * Strips leading emojis / decorative symbols for cleaner human reading & grouping.
 */
export function stripLeadingEmoji(name) {
    return String(name || '')
        .replace(/^[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D\s]+/gu, '')
        .trim();
}

/**
 * Determines whether an entry is purely a visual divider/section header with empty content.
 */
export function isVisualDividerEntry(prompt) {
    if (!prompt || typeof prompt !== 'object') return false;
    if (prompt.marker || SYSTEM_MARKER_IDS.has(prompt.identifier)) return false;
    const content = String(prompt.content ?? '').trim();
    if (content !== '') return false;
    const name = String(prompt.name ?? '').trim();
    if (!name) return true;
    // Keep fillable "-自填" slots visible
    if (/自填|placeholder|custom/i.test(name)) return false;
    if (prompt.system_prompt) return false;
    if (MAJOR_BAR_RE.test(name) || NUMBERED_DIVIDER_RE.test(name)) return true;
    return true;
}

/**
 * Checks whether an entry should be treated as a protected system/core slot.
 */
export function isProtectedEntry(prompt) {
    if (!prompt || typeof prompt !== 'object') return false;
    if (prompt.marker || SYSTEM_MARKER_IDS.has(prompt.identifier)) return true;
    const name = String(prompt.name ?? '').trim();
    if (REQUIRED_HINT_RE.test(name)) return true;
    if (WRAPPER_TAG_RE.test(name)) return true;
    return false;
}

/**
 * Parses an entry name into `{ groupKey, groupTitle, optionLabel, isExclusive }` when it belongs
 * to a prefix family (e.g. `📕文风:泛ACG日轻动漫(多选一)` -> group `文风`, option `泛ACG日轻动漫`).
 */
export function parseEntryNameParts(rawName) {
    const full = String(rawName || '').trim();
    const isExclusive = EXCLUSIVE_HINT_RE.test(full);
    const withoutHint = full.replace(EXCLUSIVE_HINT_RE, '').trim();
    const noEmoji = stripLeadingEmoji(withoutHint);

    // Match `Prefix:Option` or `Prefix：Option` or `Prefix-Option`
    const m = noEmoji.match(/^([^:：\-—]{1,18})\s*[:：\-—]\s*(.+)$/);
    if (m) {
        const prefix = m[1].trim();
        let rest = m[2].trim();
        // Handle 2-level sub-families like `视角-平行线-平行线事件` -> group `视角-平行线`, option `平行线事件`
        const subM = rest.match(/^([^:：\-—]{1,14})\s*[:：\-—]\s*(.+)$/);
        if (subM && /^(?:平行线|额外|阵营数据|非预填充|预填充)$/.test(subM[1].trim())) {
            return {
                groupTitle: `${prefix}·${subM[1].trim()}`,
                optionLabel: subM[2].trim(),
                isExclusive,
                cleanName: noEmoji,
            };
        }
        // Keep `视角-平行线` in the same `视角·平行线` family as `视角-平行线-平行线事件`
        if (prefix === '视角' && rest === '平行线') {
            return {
                groupTitle: '视角·平行线',
                optionLabel: '平行线(默认)',
                isExclusive,
                cleanName: noEmoji,
            };
        }
        return {
            groupTitle: prefix,
            optionLabel: rest,
            isExclusive,
            cleanName: noEmoji,
        };
    }

    return {
        groupTitle: '',
        optionLabel: noEmoji || full,
        isExclusive,
        cleanName: noEmoji || full,
    };
}

/**
 * Classifies a single non-divider prompt entry into one of the Big Module IDs.
 */
export function classifyEntryModuleId(prompt) {
    if (!prompt || typeof prompt !== 'object') return 'custom_other';
    const id = String(prompt.identifier || '');
    const name = String(prompt.name || '').trim();
    const low = name.toLowerCase();

    if (prompt.marker || SYSTEM_MARKER_IDS.has(id)) return 'system_core';
    if (WRAPPER_TAG_RE.test(name)) return 'system_core';
    if (/清空预设变量|重置变量|初始化变量|get世界书/i.test(name)) return 'system_core';

    if (id === 'main' || id === 'nsfw' || id === 'jailbreak' || id === 'enhanceDefinitions') {
        return 'core_jailbreak';
    }
    if (/破甲|jailbreak|越狱|防路由|免责|虚拟创作|主提示|说明|召唤术|main prompt|auxiliary/i.test(low)) {
        return 'core_jailbreak';
    }
    if (/思维链|思维模式|cot|think|推理|大脑/i.test(low)) {
        // Distinguish assistant prefill chain-of-thought triggers at the tail of prompt
        if (/预填充|非预填充|卡原生思维链|prefill/i.test(low) || prompt.role === 'assistant') {
            return 'assembly_prefill';
        }
        return 'cot_reasoning';
    }
    if (/消息强调|防空回|防截断|故事结束|插入-|格式|输入强调|预填充|post.?history|prefill/i.test(low) || prompt.role === 'assistant') {
        return 'assembly_prefill';
    }
    if (/文风|写作基调|语言|双语|方言|语气|行文禁令|字数要求|style|tone/i.test(low)) {
        return 'style_language';
    }
    if (/叙事导演|视角|人称控制|转述|推进故事|平行线|沉浸|pov|narrative/i.test(low)) {
        return 'narrative_pov';
    }
    if (/状态栏|视觉生成引擎|互动选项|好感度|小剧场|结婚|婚姻|心理模型|性别-|status|affinity|selection|dlc/i.test(low)) {
        return 'status_ui';
    }
    if (/wlog|阵营数据|剧情记忆|记忆归档|世界主线|伏笔|同人搜索|mvu|memory|summary/i.test(low)) {
        return 'memory_world';
    }
    return 'custom_other';
}

/**
 * Resolves the active prompt_order array from a preset / oai_settings object.
 * Prefers dummy character_id 100001 (SillyTavern global prompt order strategy).
 */
export function resolveActivePromptOrder(presetOrSettings, preferredCharId = 100001) {
    const orders = Array.isArray(presetOrSettings?.prompt_order) ? presetOrSettings.prompt_order : [];
    const matched = orders.find((o) => Number(o?.character_id) === Number(preferredCharId))
        || orders.find((o) => Number(o?.character_id) === 100001)
        || orders[orders.length - 1];
    return Array.isArray(matched?.order) ? matched.order : [];
}

/**
 * Estimates tokens roughly for a prompt string.
 */
export function estimatePromptTokens(text) {
    const s = String(text || '');
    if (!s) return 0;
    const cjk = (s.match(/[\u4e00-\u9fff\u3040-\u30ff]/g) || []).length;
    return Math.ceil(cjk * 0.72 + (s.length - cjk) * 0.28);
}

/**
 * Builds the modular view model from a SillyTavern preset or live `oai_settings` object.
 * Does NOT mutate the input.
 *
 * Returns:
 * - `modules`: Array of non-empty Big Modules, each with:
 *     - `id`, `title`, `shortTitle`, `icon`, `desc`, `isSystem`
 *     - `items`: flat list of member entries (with `identifier`, `name`, `cleanName`, `enabled`, `protected`, `tokens`, `role`, `orderIndex`)
 *     - `radioGroups`: mutually exclusive option groups collapsed into single selectors
 *     - `subGroups`: remaining multi-toggle entries organized by shared prefix (or standalone toggles)
 *     - `enabledCount`, `totalCount`, `toggleableCount`, `toggleableEnabledCount`, `enabledTokens`
 * - `stats`: `{ totalRawOrder, hiddenDividers, totalEntries, enabledEntries, enabledTokens, moduleCount, radioGroupCount }`
 */
export function buildPresetModules(presetOrSettings, { preferredCharId = 100001 } = {}) {
    const prompts = Array.isArray(presetOrSettings?.prompts) ? presetOrSettings.prompts : [];
    const order = resolveActivePromptOrder(presetOrSettings, preferredCharId);
    const byId = new Map();
    for (const p of prompts) {
        if (p && p.identifier) byId.set(p.identifier, p);
    }

    const buckets = new Map();
    for (const def of PRESET_MODULE_DEFS) {
        buckets.set(def.id, []);
    }

    let hiddenDividers = 0;
    const seenIds = new Set();

    order.forEach((orderItem, orderIndex) => {
        if (!orderItem?.identifier || seenIds.has(orderItem.identifier)) return;
        const prompt = byId.get(orderItem.identifier);
        if (!prompt) return;
        seenIds.add(orderItem.identifier);

        if (isVisualDividerEntry(prompt)) {
            hiddenDividers++;
            return;
        }

        const moduleId = classifyEntryModuleId(prompt);
        const parts = parseEntryNameParts(prompt.name || prompt.identifier);
        const content = String(prompt.content ?? '');
        const tokens = estimatePromptTokens(content);
        const isMarker = Boolean(prompt.marker || SYSTEM_MARKER_IDS.has(prompt.identifier));
        const isProtected = isProtectedEntry(prompt);

        const entry = {
            identifier: prompt.identifier,
            name: String(prompt.name || prompt.identifier),
            cleanName: parts.cleanName || String(prompt.name || prompt.identifier),
            groupTitle: parts.groupTitle,
            optionLabel: parts.optionLabel,
            isExclusive: parts.isExclusive,
            enabled: Boolean(orderItem.enabled),
            role: String(prompt.role || 'system'),
            isMarker,
            isProtected,
            isFillable: /自填/.test(String(prompt.name || '')),
            tokens,
            charLen: content.length,
            orderIndex,
            moduleId,
        };
        buckets.get(moduleId)?.push(entry);
    });

    const modules = [];
    let totalEntries = 0;
    let enabledEntries = 0;
    let totalEnabledTokens = 0;
    let totalRadioGroups = 0;

    for (const def of PRESET_MODULE_DEFS) {
        const items = buckets.get(def.id) || [];
        if (items.length === 0) continue;

        // 1. Extract mutually exclusive Radio Groups:
        //    Group entries sharing the same `groupTitle` where at least 2 entries are marked exclusive
        //    OR where a group of exclusive entries has a companion `-自填` entry with the same groupTitle.
        const exclusiveByGroup = new Map();
        for (const it of items) {
            if (!it.groupTitle) continue;
            if (it.isExclusive) {
                if (!exclusiveByGroup.has(it.groupTitle)) exclusiveByGroup.set(it.groupTitle, []);
                exclusiveByGroup.get(it.groupTitle).push(it);
            }
        }
        // Attach matching non-hinted `-自填` or sibling exclusively-paired entries (e.g. `💬语言-自填`, `👾特殊状态栏-自填`)
        const radioMemberIds = new Set();
        const radioGroups = [];
        for (const [gTitle, members] of exclusiveByGroup.entries()) {
            const nonExclusiveRegular = items.filter((it) => it.groupTitle === gTitle && !it.isExclusive && !it.isFillable);
            // If this prefix also contains regular multi-toggle items (e.g. `思维链-时空锚定`),
            // keep only the explicit exclusive pair in the radio group and leave `-自填` with the regular sub-group.
            const finalMembers = nonExclusiveRegular.length > 0
                ? members
                : items.filter((it) => it.groupTitle === gTitle && (it.isExclusive || it.isFillable));
            if (finalMembers.length < 2) continue;

            for (const m of finalMembers) radioMemberIds.add(m.identifier);
            const activeItem = finalMembers.find((m) => m.enabled) || null;
            const displayTitle = nonExclusiveRegular.length > 0
                ? `${gTitle} · ${finalMembers.map((m) => m.optionLabel).slice(0, 2).join(' / ')}`
                : gTitle;

            radioGroups.push({
                key: `${def.id}::radio::${gTitle}`,
                title: displayTitle,
                groupTitle: gTitle,
                options: finalMembers,
                activeIdentifier: activeItem?.identifier || null,
            });
        }

        // 2. Organize remaining items into compact prefix sub-groups (2+ items) or standalone toggles
        const remaining = items.filter((it) => !radioMemberIds.has(it.identifier));
        const subGroupMap = new Map();
        for (const it of remaining) {
            const gKey = it.groupTitle || '__single__';
            if (!subGroupMap.has(gKey)) subGroupMap.set(gKey, []);
            subGroupMap.get(gKey).push(it);
        }

        const subGroups = [];
        const standaloneToggles = [];
        for (const [gKey, list] of subGroupMap.entries()) {
            if (gKey !== '__single__' && list.length >= 2) {
                subGroups.push({
                    key: `${def.id}::sub::${gKey}`,
                    title: gKey,
                    items: list,
                    enabledCount: list.filter((x) => x.enabled).length,
                });
            } else {
                standaloneToggles.push(...list);
            }
        }

        const enabledCount = items.filter((x) => x.enabled).length;
        const toggleable = items.filter((x) => !x.isProtected);
        const toggleableEnabled = toggleable.filter((x) => x.enabled);
        const enabledTokens = items.reduce((sum, x) => sum + (x.enabled ? x.tokens : 0), 0);

        totalEntries += items.length;
        enabledEntries += enabledCount;
        totalEnabledTokens += enabledTokens;
        totalRadioGroups += radioGroups.length;

        modules.push({
            ...def,
            items,
            radioGroups,
            subGroups,
            standaloneToggles,
            enabledCount,
            totalCount: items.length,
            toggleableCount: toggleable.length,
            toggleableEnabledCount: toggleableEnabled.length,
            enabledTokens,
        });
    }

    return {
        modules,
        stats: {
            totalRawOrder: order.length,
            hiddenDividers,
            totalEntries,
            enabledEntries,
            enabledTokens: totalEnabledTokens,
            moduleCount: modules.length,
            radioGroupCount: totalRadioGroups,
        },
    };
}

/**
 * Applies a mutually exclusive radio selection directly onto a `prompt_order` array.
 * Pass `selectedId = null` to turn off all options in that radio group.
 * Returns the number of entries whose `enabled` state changed.
 */
export function applyRadioGroupSelection(orderArray, optionIds, selectedId) {
    if (!Array.isArray(orderArray) || !Array.isArray(optionIds)) return 0;
    const optSet = new Set(optionIds);
    let changed = 0;
    for (const item of orderArray) {
        if (!item || !optSet.has(item.identifier)) continue;
        const shouldEnable = Boolean(selectedId && item.identifier === selectedId);
        if (Boolean(item.enabled) !== shouldEnable) {
            item.enabled = shouldEnable;
            changed++;
        }
    }
    return changed;
}

/**
 * Master toggle for an entire Big Module.
 * - When disabling (`enable = false`): turns off all non-protected entries in the module
 *   and returns the list of identifiers that were previously enabled (so re-enabling can restore exact state!).
 * - When enabling (`enable = true`): restores `rememberedIds` if provided, otherwise turns on
 *   non-fillable multi-toggle entries and picks the first non-fillable option of each radio group.
 */
export function applyModuleMasterToggle(orderArray, moduleObj, enable, rememberedIds = null) {
    if (!Array.isArray(orderArray) || !moduleObj) return { changed: 0, previousEnabledIds: [] };
    const orderMap = new Map(orderArray.map((o) => [o.identifier, o]));
    const toggleable = (moduleObj.items || []).filter((it) => !it.isProtected);
    const previousEnabledIds = toggleable.filter((it) => orderMap.get(it.identifier)?.enabled).map((it) => it.identifier);
    let changed = 0;

    if (!enable) {
        for (const it of toggleable) {
            const o = orderMap.get(it.identifier);
            if (o && o.enabled) {
                o.enabled = false;
                changed++;
            }
        }
        return { changed, previousEnabledIds };
    }

    // Re-enabling: prefer remembered exact ids if any valid ones exist
    const validRemembered = Array.isArray(rememberedIds)
        ? rememberedIds.filter((id) => toggleable.some((it) => it.identifier === id))
        : [];
    if (validRemembered.length > 0) {
        const remSet = new Set(validRemembered);
        for (const it of toggleable) {
            const o = orderMap.get(it.identifier);
            if (!o) continue;
            const next = remSet.has(it.identifier);
            if (Boolean(o.enabled) !== next) {
                o.enabled = next;
                changed++;
            }
        }
        return { changed, previousEnabledIds };
    }

    // Smart default enable: pick 1st non-fillable option per radio group + enable non-fillable non-radio entries
    const radioIds = new Set();
    for (const rg of moduleObj.radioGroups || []) {
        const ids = rg.options.map((x) => x.identifier);
        ids.forEach((id) => radioIds.add(id));
        const pick = rg.options.find((x) => !x.isFillable) || rg.options[0];
        changed += applyRadioGroupSelection(orderArray, ids, pick?.identifier || null);
    }
    for (const it of toggleable) {
        if (radioIds.has(it.identifier) || it.isFillable) continue;
        const o = orderMap.get(it.identifier);
        if (o && !o.enabled) {
            o.enabled = true;
            changed++;
        }
    }
    return { changed, previousEnabledIds };
}
