/**
 * Preset Stitcher — SillyTavern Runtime Adapter (Built-in System Extension)
 * Safe bridge over PresetManager, openai.js, regex engine, and extension_settings.
 * Strictly avoids PresetManager.getPresetSettings('openai') / updatePreset() / renamePreset() pitfalls.
 */

import { extension_settings, getContext } from '../../extensions.js';
import { getPresetManager } from '../../preset-manager.js';
import {
    getChatCompletionPreset,
    oai_settings,
    openai_setting_names,
    openai_settings,
} from '../../openai.js';
import {
    RegexProvider,
    allowPresetScripts,
    isPresetScriptsAllowed,
} from '../regex/engine.js';
import { deepClone } from './core/schema.js';

export const EXT_SETTINGS_KEY = 'presetStitcher';
export const STORAGE_SCHEMA_VERSION = 1;

export function ensureStore() {
    if (!extension_settings[EXT_SETTINGS_KEY] || typeof extension_settings[EXT_SETTINGS_KEY] !== 'object') {
        extension_settings[EXT_SETTINGS_KEY] = {
            schemaVersion: STORAGE_SCHEMA_VERSION,
            library: [],
            recipes: [],
            lastWorkspace: null,
            preferences: {
                defaultGranularity: 'standard',
                autoBackupOnOverwrite: true,
                embedRecipeMeta: true,
                autoAllowRegex: true,
            },
        };
    }
    const store = extension_settings[EXT_SETTINGS_KEY];
    if (!Array.isArray(store.library)) store.library = [];
    if (!Array.isArray(store.recipes)) store.recipes = [];
    if (!store.preferences || typeof store.preferences !== 'object') {
        store.preferences = {
            defaultGranularity: 'standard',
            autoBackupOnOverwrite: true,
            embedRecipeMeta: true,
            autoAllowRegex: true,
        };
    }
    return store;
}

export function persistStore() {
    try {
        getContext().saveSettingsDebounced?.();
    } catch (err) {
        console.warn('[PresetStitcher] Failed to persist settings:', err);
    }
}

export function getOpenAIPresetManager() {
    return getPresetManager('openai');
}

export function getSelectedOpenAIPresetName() {
    const pm = getOpenAIPresetManager();
    return pm?.getSelectedPresetName?.() || oai_settings?.preset_settings_openai || '';
}

/**
 * List all available OpenAI Chat Completion preset names.
 */
export function listOpenAIPresetNames() {
    const pm = getOpenAIPresetManager();
    const fromSelect = pm?.getAllPresets?.() || [];
    const fromMap = Object.keys(openai_setting_names || {});
    return Array.from(new Set([...fromSelect, ...fromMap])).filter(Boolean);
}

/**
 * Switch SillyTavern's active OpenAI preset by name.
 */
export async function selectOpenAIPresetByName(name) {
    const pm = getOpenAIPresetManager();
    if (!pm) throw new Error('无法获取 PresetManager');
    const optionVal = pm.findPreset(name);
    if (optionVal === undefined) {
        throw new Error(`未找到预设「${name}」`);
    }
    await pm.selectPreset(optionVal);
    return true;
}

/**
 * Safely clone a preset JSON by name.
 */
export function getPresetClone(name, { useLiveIfActive = false } = {}) {
    if (!name) return null;
    if (useLiveIfActive && name === getSelectedOpenAIPresetName()) {
        try {
            return getChatCompletionPreset(oai_settings);
        } catch (err) {
            console.warn('[PresetStitcher] Fallback to stored preset:', err);
        }
    }
    if (openai_setting_names[name] !== undefined && openai_settings[openai_setting_names[name]]) {
        return deepClone(openai_settings[openai_setting_names[name]]);
    }
    const pm = getOpenAIPresetManager();
    const raw = pm?.findPreset?.(name) !== undefined ? pm?.getCompletionPresetByName?.(name) : null;
    return raw ? deepClone(raw) : null;
}

/**
 * Build a { [presetName]: clonedPreset } lookup map for all OpenAI presets.
 */
export function getAllPresetsMap({ useLiveForActive = false } = {}) {
    const names = listOpenAIPresetNames();
    const map = {};
    for (const name of names) {
        const clone = getPresetClone(name, { useLiveIfActive: useLiveForActive });
        if (clone) map[name] = clone;
    }
    return map;
}

/**
 * Snapshot the currently live Chat Completion settings as a valid preset JSON object.
 */
export function getLiveCurrentPreset() {
    return getChatCompletionPreset(oai_settings);
}

/**
 * Format a compact timestamp string suitable for backup preset names.
 */
export function makeBackupName(baseName) {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    return `${baseName}_备份_${stamp}`;
}

/**
 * Safely save an OpenAI preset JSON object to disk AND keep ST's in-memory cache & <select> synced.
 * Never calls PresetManager.savePreset without an explicit preset object!
 */
export async function saveOpenAIPresetSafe(name, presetObj, {
    selectAfterSave = false,
    autoBackupIfExists = false,
    autoAllowRegex = true,
} = {}) {
    const targetName = String(name || '').trim();
    if (!targetName) {
        throw new Error('预设名称不能为空');
    }
    if (!presetObj || typeof presetObj !== 'object' || !Array.isArray(presetObj.prompts)) {
        throw new Error('无效的预设对象（缺少 prompts 数组）');
    }

    const pm = getOpenAIPresetManager();
    if (!pm) {
        throw new Error('无法获取 SillyTavern OpenAI PresetManager');
    }

    // Check in-memory map directly first so checking existence of a brand-new preset never triggers PresetManager's noisy console.error
    const existingIdxBefore = openai_setting_names[targetName];
    const existing = existingIdxBefore !== undefined && openai_settings[existingIdxBefore]
        ? deepClone(openai_settings[existingIdxBefore])
        : null;
    let backupName = null;
    if (existing && autoBackupIfExists) {
        backupName = makeBackupName(targetName);
        await saveOpenAIPresetSafe(backupName, existing, {
            selectAfterSave: false,
            autoBackupIfExists: false,
            autoAllowRegex: false,
        });
    }

    const payload = deepClone(presetObj);

    const ctx = getContext();
    const response = await fetch('/api/presets/save', {
        method: 'POST',
        headers: ctx.getRequestHeaders(),
        body: JSON.stringify({
            apiId: 'openai',
            name: targetName,
            preset: payload,
        }),
    });

    if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`保存预设失败 (HTTP ${response.status}): ${errText}`);
    }

    const data = await response.json();
    const savedName = data?.name || targetName;

    const existingIdx = openai_setting_names[savedName];
    if (existingIdx !== undefined && openai_settings[existingIdx]) {
        openai_settings[existingIdx] = deepClone(payload);
    } else {
        const newIdx = openai_settings.length;
        openai_settings.push(deepClone(payload));
        openai_setting_names[savedName] = newIdx;
        const selectEl = document.getElementById('settings_preset_openai');
        if (selectEl && !selectEl.querySelector(`option[value="${newIdx}"]`)) {
            const opt = document.createElement('option');
            opt.value = String(newIdx);
            opt.textContent = savedName;
            selectEl.appendChild(opt);
        }
    }

    const hasRegex = Array.isArray(payload.extensions?.regex_scripts) && payload.extensions.regex_scripts.length > 0;
    if (autoAllowRegex && hasRegex) {
        try {
            if (!isPresetScriptsAllowed('openai', savedName)) {
                allowPresetScripts('openai', savedName);
            }
            RegexProvider?.instance?.clear?.();
        } catch (err) {
            console.warn('[PresetStitcher] Failed to allow preset regex scripts:', err);
        }
    }

    const isCurrentlySelected = getSelectedOpenAIPresetName() === savedName;
    if (selectAfterSave || isCurrentlySelected) {
        const optionVal = pm.findPreset(savedName);
        if (optionVal !== undefined) {
            await pm.selectPreset(optionVal);
        }
    }

    return { savedName, backupName };
}

/**
 * Safely delete an OpenAI preset by name and notify listeners (including Regex extension cleanup).
 */
export async function deleteOpenAIPresetSafe(name) {
    const pm = getOpenAIPresetManager();
    if (!pm) throw new Error('无法获取 PresetManager');
    const ok = await pm.deletePreset(name);
    if (ok) {
        try {
            const ctx = getContext();
            await ctx.eventSource?.emit?.(ctx.eventTypes?.PRESET_DELETED, { apiId: 'openai', name });
        } catch (err) {
            console.warn('[PresetStitcher] PRESET_DELETED emit warning:', err);
        }
    }
    return ok;
}

/**
 * Trigger browser download of a JSON file (for preset/library/recipe export).
 */
export function downloadJsonFile(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.endsWith('.json') ? filename : `${filename}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Open a local file picker and parse a JSON file.
 */
export function pickJsonFile() {
    return new Promise((resolve, reject) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.onchange = async () => {
            const file = input.files?.[0];
            if (!file) {
                resolve(null);
                return;
            }
            try {
                const text = await file.text();
                const parsed = JSON.parse(text);
                resolve({ filename: file.name, data: parsed });
            } catch (err) {
                reject(new Error(`解析 JSON 失败: ${err.message}`));
            }
        };
        input.click();
    });
}

export function notify(type, message, title = '预设缝合工坊') {
    if (globalThis.toastr && typeof globalThis.toastr[type] === 'function') {
        globalThis.toastr[type](message, title);
    } else {
        console.log(`[PresetStitcher:${type}] ${message}`);
    }
}
