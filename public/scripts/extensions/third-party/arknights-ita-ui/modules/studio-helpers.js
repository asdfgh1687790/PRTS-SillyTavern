/**
 * Pure helper utilities shared by PRTS Character/Chat Studio & Standalone Worldbook Studio.
 * Kept DOM-free so they can be directly covered by Node unit tests.
 */

export function normalizeChatList(rawList) {
    const arr = Array.isArray(rawList)
        ? rawList
        : (rawList && typeof rawList === 'object' ? Object.values(rawList) : []);
    return arr
        .filter((item) => item && (item.file_name || item.file_id))
        .map((item) => {
            const fileName = String(item.file_name || `${item.file_id}.jsonl`);
            const fileId = String(item.file_id || fileName.replace(/\.jsonl$/i, ''));
            const msgCount = Number(item.chat_items ?? item.mes_count ?? 0) || 0;
            const lastMs = item.last_mes ? new Date(item.last_mes).getTime() || 0 : 0;
            return {
                fileId,
                fileName,
                msgCount,
                fileSize: String(item.file_size || ''),
                lastMes: String(item.last_mes || ''),
                lastMs,
                preview: String(item.mes || '').replace(/\s+/g, ' ').trim().slice(0, 140),
            };
        });
}

export function selectChatIdsForCleanup(chats, { mode, maxTestMessages = 3, keepLatest = 3, activeChatId = '' }) {
    const sorted = [...chats].sort((a, b) => (b.lastMs - a.lastMs) || b.fileId.localeCompare(a.fileId));
    if (mode === 'test-short') {
        return sorted
            .filter((c) => c.msgCount <= maxTestMessages && c.fileId !== activeChatId)
            .map((c) => c.fileId);
    }
    if (mode === 'keep-latest') {
        const kept = new Set(sorted.slice(0, keepLatest).map((c) => c.fileId));
        if (activeChatId) kept.add(activeChatId);
        return sorted.filter((c) => !kept.has(c.fileId)).map((c) => c.fileId);
    }
    if (mode === 'all-except-active') {
        return sorted.filter((c) => c.fileId !== activeChatId).map((c) => c.fileId);
    }
    return [];
}

export function estimateEntryTokens(text) {
    const s = String(text || '');
    if (!s) return 0;
    const cjk = (s.match(/[\u4e00-\u9fff\u3040-\u30ff]/g) || []).length;
    const other = s.length - cjk;
    return Math.ceil(cjk * 0.72 + other * 0.28);
}

export function filterAndSortWorldEntries(entriesObj, { query = '', filter = 'all', sort = 'order' } = {}) {
    const entries = Object.values(entriesObj || {}).filter((e) => e && typeof e === 'object');
    const q = String(query || '').trim().toLowerCase();

    const filtered = entries.filter((e) => {
        if (filter === 'enabled' && e.disable) return false;
        if (filter === 'disabled' && !e.disable) return false;
        if (filter === 'constant' && !e.constant) return false;
        if (filter === 'selective' && (e.constant || e.vectorized)) return false;
        if (!q) return true;
        const title = String(e.comment || '').toLowerCase();
        const keys = Array.isArray(e.key) ? e.key.join(' ').toLowerCase() : String(e.key || '').toLowerCase();
        const sec = Array.isArray(e.keysecondary) ? e.keysecondary.join(' ').toLowerCase() : '';
        const content = String(e.content || '').toLowerCase();
        return title.includes(q) || keys.includes(q) || sec.includes(q) || content.includes(q);
    });

    return filtered.sort((a, b) => {
        if (sort === 'title') return String(a.comment || '').localeCompare(String(b.comment || ''), 'zh-CN');
        if (sort === 'uid') return Number(a.uid || 0) - Number(b.uid || 0);
        if (sort === 'length') return String(b.content || '').length - String(a.content || '').length;
        const oa = Number(a.order ?? 100);
        const ob = Number(b.order ?? 100);
        if (oa !== ob) return oa - ob;
        return Number(a.uid ?? 0) - Number(b.uid ?? 0);
    });
}

// Tags that hold reasoning, status bars, variable updates, scripts, or styling rather than story body prose
const NON_BODY_PAIRED_TAG_RE = /<(think|thinking|thought|reasoning|cot|details|summary|status|statusbar|status_bar|state|updatevariable|update_variable|variables|variable|memory|ooc|system|style|script|table|svg)\b[^>]*>[\s\S]*?<\/\1>/gi;
const FENCED_CODE_BLOCK_RE = /```[\s\S]*?```/g;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const GENERIC_HTML_TAG_RE = /<\/?[a-zA-Z][^>]*>/g;
const MARKDOWN_NOISE_RE = /(^|\n)\s{0,3}(?:#{1,6}\s+|>\s?|[-*_]{3,}\s*$)|[*_~`]+/gm;

/**
 * Strips CoT thinking blocks, MVU variable blocks, HTML status cards, style/script tags,
 * fenced code blocks, and Markdown markup to isolate pure readable story body prose.
 * @param {string} rawText
 * @returns {string}
 */
export function extractNetBodyText(rawText) {
    if (typeof rawText !== 'string' || !rawText) return '';
    let text = rawText;
    // Strip paired non-body tags iteratively (handles nested tags like <details><status>...</status></details>)
    for (let pass = 0; pass < 3; pass++) {
        const next = text
            .replace(HTML_COMMENT_RE, ' ')
            .replace(NON_BODY_PAIRED_TAG_RE, ' ');
        if (next === text) break;
        text = next;
    }
    text = text
        .replace(FENCED_CODE_BLOCK_RE, ' ')
        .replace(GENERIC_HTML_TAG_RE, ' ')
        .replace(MARKDOWN_NOISE_RE, '$1')
        .replace(/&nbsp;|&#160;/gi, ' ')
        .replace(/&(?:lt|gt|amp|quot|#39);/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return text;
}

/**
 * Counts net readable characters in story prose (excluding whitespace, CoT, status bars, HTML/code).
 * @param {string} rawText
 * @returns {{ netChars: number, cjkChars: number, latinWords: number, preview: string }}
 */
export function countNetBodyStats(rawText) {
    const clean = extractNetBodyText(rawText);
    if (!clean) return { netChars: 0, cjkChars: 0, latinWords: 0, preview: '' };
    const noSpace = clean.replace(/\s+/g, '');
    const cjkChars = (noSpace.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
    const latinWords = (clean.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length;
    return {
        netChars: noSpace.length,
        cjkChars,
        latinWords,
        preview: clean.slice(0, 72),
    };
}

export function formatCompactCharCount(n) {
    const num = Number(n) || 0;
    if (num >= 10000) return `${(num / 10000).toFixed(1)}万字`;
    return `${num.toLocaleString('zh-CN')}字`;
}

/**
 * Computes the next floor index for step navigation (+1 / -1) clamped to valid bounds.
 * @param {number} currentIndex
 * @param {number} totalFloors
 * @param {number} delta
 * @returns {number} -1 if chat is empty
 */
export function computeSteppedFloorIndex(currentIndex, totalFloors, delta) {
    const total = Number(totalFloors) || 0;
    if (total <= 0) return -1;
    const step = Number(delta) || 0;
    const base = Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < total
        ? currentIndex
        : (total - 1);
    return Math.min(total - 1, Math.max(0, base + step));
}

/**
 * Resolves the primary/extra worldbook bound to a character card object.
 * @param {object | null | undefined} character
 * @returns {string}
 */
export function getCharacterBoundWorldName(character) {
    const primary = character?.data?.extensions?.world;
    if (typeof primary === 'string' && primary.trim()) return primary.trim();
    const embedded = character?.data?.character_book?.name;
    if (typeof embedded === 'string' && embedded.trim()) return embedded.trim();
    return '';
}

/**
 * Splits all worldbook names into two clear user-facing groups:
 * 1. `characterBooks`: primary bound book, auxiliary character books (charLore extraBooks), and current chat lorebook.
 * 2. `standaloneBooks`: all remaining standalone books (also includes full reference metadata).
 * @param {{ allBooks?: string[], primaryBook?: string, auxBooks?: string[], chatBook?: string, query?: string }} opts
 */
export function partitionWorldbooks({
    allBooks = [],
    primaryBook = '',
    auxBooks = [],
    chatBook = '',
    query = '',
} = {}) {
    const uniqueAll = Array.from(new Set((Array.isArray(allBooks) ? allBooks : []).filter((b) => typeof b === 'string' && b.trim())));
    const bookSet = new Set(uniqueAll);
    const q = String(query || '').trim().toLowerCase();
    const matchesQuery = (name) => !q || name.toLowerCase().includes(q);

    const primary = primaryBook && bookSet.has(primaryBook) ? primaryBook : '';
    const auxSet = new Set((Array.isArray(auxBooks) ? auxBooks : []).filter((b) => b && b !== primary && bookSet.has(b)));
    const chat = chatBook && bookSet.has(chatBook) ? chatBook : '';

    const characterBooks = [];
    const charSeen = new Set();

    const pushCharBook = (name, roles) => {
        if (!name || charSeen.has(name) || !matchesQuery(name)) return;
        charSeen.add(name);
        characterBooks.push({ name, roles });
    };

    if (primary) {
        const roles = ['primary'];
        if (chat === primary) roles.push('chat');
        pushCharBook(primary, roles);
    }
    for (const b of auxSet) {
        const roles = ['aux'];
        if (chat === b) roles.push('chat');
        pushCharBook(b, roles);
    }
    if (chat && !charSeen.has(chat)) {
        pushCharBook(chat, ['chat']);
    }

    const standaloneBooks = uniqueAll
        .filter((name) => !charSeen.has(name) && matchesQuery(name))
        .sort((a, b) => a.localeCompare(b, 'zh-CN'))
        .map((name) => ({ name, roles: [] }));

    return {
        characterBooks,
        standaloneBooks,
        totalCharacterCount: (primary ? 1 : 0) + auxSet.size + (chat && chat !== primary && !auxSet.has(chat) ? 1 : 0),
        totalStandaloneCount: uniqueAll.length - ((primary ? 1 : 0) + auxSet.size + (chat && chat !== primary && !auxSet.has(chat) ? 1 : 0)),
    };
}

export const DEFAULT_CUSTOM_SHORTCUTS = Object.freeze([
    { source: 'options', targetId: 'option_regenerate', label: '重生成', icon: 'fa-solid fa-repeat' },
    { source: 'options', targetId: 'option_continue', label: '继续', icon: 'fa-solid fa-arrow-right' },
    { source: 'options', targetId: 'option_toggle_AN', label: '作者注释', icon: 'fa-solid fa-note-sticky' },
    { source: 'options', targetId: 'option_start_new_chat', label: '新对话', icon: 'fa-solid fa-comments' },
    { source: 'options', targetId: 'option_select_chat', label: '历史存档', icon: 'fa-solid fa-address-book' },
]);

/**
 * Generates a stable unique key for a custom shortcut item from options (#options), wand (#extensionsMenu), or prts built-in actions.
 * @param {{ source?: string, targetId?: string, matchText?: string }} item
 * @returns {string}
 */
export function makeShortcutKey(item) {
    const src = String(item?.source || 'options').trim();
    const id = String(item?.targetId || '').trim();
    if (id) return `${src}:id:${id}`;
    const txt = String(item?.matchText || item?.label || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return `${src}:txt:${txt}`;
}

/**
 * Sanitizes, deduplicates, and normalizes user-saved custom shortcut definitions.
 * @param {any} rawList
 */
export function normalizeCustomShortcuts(rawList) {
    if (!Array.isArray(rawList)) {
        return DEFAULT_CUSTOM_SHORTCUTS.map((x) => ({ ...x }));
    }
    const out = [];
    const seen = new Set();
    for (const raw of rawList) {
        if (!raw || typeof raw !== 'object') continue;
        const source = ['options', 'wand', 'prts'].includes(raw.source) ? raw.source : 'options';
        const targetId = typeof raw.targetId === 'string' ? raw.targetId.trim() : '';
        const matchText = typeof raw.matchText === 'string' ? raw.matchText.replace(/\s+/g, ' ').trim() : '';
        const label = String(raw.label || matchText || targetId || '').replace(/\s+/g, ' ').trim().slice(0, 24);
        if (!label || (!targetId && !matchText)) continue;
        const key = makeShortcutKey({ source, targetId, matchText });
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
            source,
            targetId,
            matchText,
            label,
            icon: typeof raw.icon === 'string' ? raw.icon.trim() : '',
        });
    }
    return out;
}

/**
 * Reorders an item in a shortcut list safely by delta (-1 up / +1 down).
 */
export function moveShortcutItem(list, index, delta) {
    if (!Array.isArray(list) || index < 0 || index >= list.length) return Array.isArray(list) ? [...list] : [];
    const nextIdx = index + Number(delta || 0);
    if (nextIdx < 0 || nextIdx >= list.length || nextIdx === index) return [...list];
    const copy = [...list];
    const [picked] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, picked);
    return copy;
}

/**
 * Formats clean net prose for copying (preserving paragraph line breaks while stripping CoT / status bars / code blocks).
 * @param {string} rawText
 * @returns {string}
 */
export function extractCopyableNetBody(rawText) {
    if (typeof rawText !== 'string' || !rawText) return '';
    let text = rawText.replace(/\r\n?/g, '\n');
    for (let pass = 0; pass < 3; pass++) {
        const next = text
            .replace(HTML_COMMENT_RE, '')
            .replace(NON_BODY_PAIRED_TAG_RE, '');
        if (next === text) break;
        text = next;
    }
    text = text
        .replace(FENCED_CODE_BLOCK_RE, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|blockquote|h[1-6])>/gi, '\n')
        .replace(GENERIC_HTML_TAG_RE, '')
        .replace(MARKDOWN_NOISE_RE, '$1')
        .replace(/&nbsp;|&#160;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .split('\n')
        .map((line) => line.replace(/[ \t]+/g, ' ').trim())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return text;
}

/**
 * Builds a lightweight outline of all floors in a SillyTavern chat array
 * (including earlier floors not currently mounted in the DOM).
 */
export function buildFloorOutline(chatArray) {
    if (!Array.isArray(chatArray) || chatArray.length === 0) {
        return { items: [], totalNetChars: 0, aiNetChars: 0 };
    }
    const items = [];
    let totalNetChars = 0;
    let aiNetChars = 0;

    for (let i = 0; i < chatArray.length; i++) {
        const mes = chatArray[i];
        if (!mes || typeof mes !== 'object') continue;
        const raw = typeof mes.mes === 'string' ? mes.mes : '';
        const stats = countNetBodyStats(raw);
        const isUser = Boolean(mes.is_user);
        const isSystem = Boolean(mes.is_system);
        if (!isSystem) {
            totalNetChars += stats.netChars;
            if (!isUser) aiNetChars += stats.netChars;
        }
        items.push({
            index: i,
            floor: i + 1,
            isUser,
            isSystem,
            name: String(mes.name || (isUser ? '我' : '角色')),
            netChars: stats.netChars,
            preview: stats.preview || (isSystem ? '(系统消息)' : '(无正文内容)'),
        });
    }
    return { items, totalNetChars, aiNetChars };
}

