/**
 * Pure, DOM-free Character Card Grouping Engine.
 * Stores custom groups keyed by character `avatar` filename (preserved across in-place card replacements).
 * Stored inside PRTS `extension_settings.arknightsItaUi.charGroups` so it auto-syncs with settings.json & PRTS Data Sync.
 */

export const GROUP_ALL_ID = 'all';
export const GROUP_UNGROUPED_ID = 'ungrouped';

export const CHAR_GROUP_COLORS = Object.freeze([
    '#42d6a4', // 墨青
    '#60a5fa', // 晴蓝
    '#f59e0b', // 绯金
    '#f472b6', // 樱粉
    '#a78bfa', // 暮紫
    '#34d399', // 翡绿
    '#fb7185', // 珊瑚
    '#94a3b8', // 青灰
]);

export function sanitizeGroupName(name) {
    return String(name || '').replace(/\s+/g, ' ').trim().slice(0, 24);
}

export function sanitizeGroupColor(color, fallbackIdx = 0) {
    const s = String(color || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
    return CHAR_GROUP_COLORS[Math.abs(Number(fallbackIdx) || 0) % CHAR_GROUP_COLORS.length];
}

/**
 * Normalizes and deduplicates raw persisted group list.
 * @param {any} rawGroups
 * @returns {Array<{ id: string, name: string, color: string, avatars: string[] }>}
 */
export function normalizeCharGroups(rawGroups) {
    if (!Array.isArray(rawGroups)) return [];
    const out = [];
    const seenIds = new Set();
    for (let i = 0; i < rawGroups.length; i++) {
        const g = rawGroups[i];
        if (!g || typeof g !== 'object') continue;
        const name = sanitizeGroupName(g.name);
        if (!name) continue;
        let id = typeof g.id === 'string' && g.id.trim() ? g.id.trim() : `grp_${i + 1}`;
        if (id === GROUP_ALL_ID || id === GROUP_UNGROUPED_ID || seenIds.has(id)) {
            id = `grp_${i + 1}_${Math.random().toString(36).slice(2, 6)}`;
        }
        seenIds.add(id);
        const avatars = Array.from(
            new Set(
                (Array.isArray(g.avatars) ? g.avatars : [])
                    .filter((a) => typeof a === 'string' && a.trim())
                    .map((a) => a.trim()),
            ),
        );
        out.push({
            id,
            name,
            color: sanitizeGroupColor(g.color, out.length),
            avatars,
        });
    }
    return out;
}

export function createCharGroup(groups, { name, color = '' } = {}) {
    const cleanName = sanitizeGroupName(name);
    if (!cleanName) throw new Error('分组名称不能为空');
    const list = normalizeCharGroups(groups);
    if (list.some((g) => g.name.toLowerCase() === cleanName.toLowerCase())) {
        throw new Error(`已存在同名分组「${cleanName}」`);
    }
    const id = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const nextGroup = {
        id,
        name: cleanName,
        color: sanitizeGroupColor(color, list.length),
        avatars: [],
    };
    return { groups: [...list, nextGroup], created: nextGroup };
}

export function renameCharGroup(groups, groupId, { name, color } = {}) {
    const list = normalizeCharGroups(groups);
    const target = list.find((g) => g.id === groupId);
    if (!target) throw new Error('未找到对应分组');
    if (name !== undefined) {
        const cleanName = sanitizeGroupName(name);
        if (!cleanName) throw new Error('分组名称不能为空');
        if (list.some((g) => g.id !== groupId && g.name.toLowerCase() === cleanName.toLowerCase())) {
            throw new Error(`已存在同名分组「${cleanName}」`);
        }
        target.name = cleanName;
    }
    if (color !== undefined) {
        target.color = sanitizeGroupColor(color);
    }
    return list;
}

export function deleteCharGroup(groups, groupId) {
    return normalizeCharGroups(groups).filter((g) => g.id !== groupId);
}

export function moveCharGroup(groups, groupId, delta) {
    const list = normalizeCharGroups(groups);
    const idx = list.findIndex((g) => g.id === groupId);
    const nextIdx = idx + Number(delta || 0);
    if (idx < 0 || nextIdx < 0 || nextIdx >= list.length || nextIdx === idx) return list;
    const [picked] = list.splice(idx, 1);
    list.splice(nextIdx, 0, picked);
    return list;
}

/**
 * Adds or removes one or more character avatars in a target group.
 * @param {Array} groups
 * @param {string} groupId
 * @param {string[]} avatars
 * @param {boolean} member - true to add, false to remove
 */
export function setGroupMembers(groups, groupId, avatars, member = true) {
    const list = normalizeCharGroups(groups);
    const target = list.find((g) => g.id === groupId);
    if (!target) return list;
    const set = new Set(target.avatars);
    for (const av of Array.isArray(avatars) ? avatars : []) {
        const clean = typeof av === 'string' ? av.trim() : '';
        if (!clean) continue;
        if (member) set.add(clean);
        else set.delete(clean);
    }
    target.avatars = Array.from(set);
    return list;
}

/**
 * Sets the exact list of group IDs a single character belongs to.
 */
export function setCharacterGroups(groups, avatar, groupIds) {
    const cleanAv = typeof avatar === 'string' ? avatar.trim() : '';
    if (!cleanAv) return normalizeCharGroups(groups);
    const wantSet = new Set(Array.isArray(groupIds) ? groupIds : []);
    return normalizeCharGroups(groups).map((g) => {
        const set = new Set(g.avatars);
        if (wantSet.has(g.id)) set.add(cleanAv);
        else set.delete(cleanAv);
        return { ...g, avatars: Array.from(set) };
    });
}

/**
 * Migrates avatar references across all groups when a character is renamed on disk.
 */
export function renameAvatarInCharGroups(groups, oldAvatar, newAvatar) {
    const oldClean = typeof oldAvatar === 'string' ? oldAvatar.trim() : '';
    const newClean = typeof newAvatar === 'string' ? newAvatar.trim() : '';
    if (!oldClean || !newClean || oldClean === newClean) return normalizeCharGroups(groups);
    return normalizeCharGroups(groups).map((g) => {
        if (!g.avatars.includes(oldClean)) return g;
        const nextAvatars = Array.from(new Set(g.avatars.map((a) => (a === oldClean ? newClean : a))));
        return { ...g, avatars: nextAvatars };
    });
}

/**
 * Removes a deleted character's avatar from all groups to keep settings clean.
 */
export function removeAvatarFromCharGroups(groups, avatar) {
    const clean = typeof avatar === 'string' ? avatar.trim() : '';
    if (!clean) return normalizeCharGroups(groups);
    return normalizeCharGroups(groups).map((g) => (
        g.avatars.includes(clean)
            ? { ...g, avatars: g.avatars.filter((a) => a !== clean) }
            : g
    ));
}

/**
 * Returns all groups containing a given avatar.
 */
export function getGroupsForAvatar(groups, avatar) {
    const cleanAv = typeof avatar === 'string' ? avatar.trim() : '';
    if (!cleanAv) return [];
    return normalizeCharGroups(groups).filter((g) => g.avatars.includes(cleanAv));
}

/**
 * Computes live counts for All / Ungrouped / each custom group against the currently loaded characters list.
 * Ignores stale avatar names that no longer exist in `characters`.
 */
export function computeGroupStats(groups, characters) {
    const list = normalizeCharGroups(groups);
    const validAvatars = new Set(
        (Array.isArray(characters) ? characters : [])
            .map((c) => (typeof c?.avatar === 'string' ? c.avatar.trim() : ''))
            .filter(Boolean),
    );
    const assigned = new Set();
    const perGroup = list.map((g) => {
        const alive = g.avatars.filter((a) => validAvatars.has(a));
        alive.forEach((a) => assigned.add(a));
        return {
            ...g,
            count: alive.length,
        };
    });
    const totalCount = validAvatars.size;
    const ungroupedCount = Math.max(0, totalCount - assigned.size);
    return {
        totalCount,
        ungroupedCount,
        assignedSet: assigned,
        groups: perGroup,
    };
}

/**
 * Checks whether a character avatar passes the active group filter (`all` | `ungrouped` | groupId).
 */
export function matchesActiveCharGroup(avatar, activeGroupId, groups, characters = null) {
    const gid = String(activeGroupId || GROUP_ALL_ID);
    if (!gid || gid === GROUP_ALL_ID) return true;
    const cleanAv = typeof avatar === 'string' ? avatar.trim() : '';
    if (!cleanAv) return false;
    const list = normalizeCharGroups(groups);
    if (gid === GROUP_UNGROUPED_ID) {
        return !list.some((g) => g.avatars.includes(cleanAv));
    }
    const target = list.find((g) => g.id === gid);
    if (!target) return true; // fallback cleanly if active group was deleted
    return target.avatars.includes(cleanAv);
}
