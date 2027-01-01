import { getContext } from '../../../../extensions.js';

export const EXT_KEY = 'arknightsItaUi';
export const TEMPLATE_PATH = 'third-party/arknights-ita-ui';
export const WE_API = '/api/plugins/wallpaper-engine-bridge';
export const LOGGER_API = '/api/plugins/prts-error-logger';
export const PROXY_API = '/api/plugins/prts-proxy-hub';
export const UPDATER_API = '/api/plugins/prts-hot-updater';
export const DATA_SYNC_API = '/api/plugins/prts-data-sync';
export const SCHEMA_VERSION = 5;

export const HIDE_KEYS = [
    'mes_translate', 'mes_sd', 'mes_narrate', 'mes_prompt', 'mes_hide',
    'mes_media', 'mes_embed', 'mes_bookmark', 'mes_branch', 'mes_copy',
    'opt_an', 'opt_cfg', 'opt_logprobs', 'opt_bookmark', 'opt_group',
    'opt_close', 'opt_delete', 'opt_impersonate', 'opt_continue',
    'input_wand', 'input_impersonate', 'input_continue', 'input_stscript',
    'wand_sd', 'wand_tts', 'wand_translate', 'wand_gallery', 'wand_caption',
    'wand_dice', 'wand_token', 'wand_databank', 'wand_attach',
];

export const PRESETS = {
    keep: [],
    clean: [
        'mes_translate', 'mes_sd', 'mes_narrate', 'mes_media', 'mes_embed',
        'opt_cfg', 'opt_logprobs', 'opt_group',
        'input_stscript',
        'wand_sd', 'wand_tts', 'wand_translate', 'wand_gallery', 'wand_caption', 'wand_dice',
    ],
    minimal: [
        'mes_translate', 'mes_sd', 'mes_narrate', 'mes_prompt', 'mes_media',
        'mes_embed', 'mes_bookmark', 'mes_branch',
        'opt_cfg', 'opt_logprobs', 'opt_bookmark', 'opt_group', 'opt_close',
        'input_wand', 'input_impersonate', 'input_stscript',
        'wand_sd', 'wand_tts', 'wand_translate', 'wand_gallery', 'wand_caption',
        'wand_dice', 'wand_token', 'wand_databank', 'wand_attach',
    ],
};

export function makeHiddenMap(keys) {
    const map = {};
    for (const k of HIDE_KEYS) map[k] = keys.includes(k);
    return map;
}

export const DEFAULT_SETTINGS = {
    schemaVersion: SCHEMA_VERSION,
    themeEnabled: true,
    weAutoSync: true,
    weWallpaperId: '',
    weVideoPlay: true,
    weFilterArknights: true,
    bgFocus: 'auto',
    accentTheme: 'dusk',
    hoverActions: true,
    hideFloaters: true,
    collapseQr: true,
    lowSpec: true,
    virtualizeChat: true,
    syncStPerf: true,
    showAvatars: true,
    simplifyPages: true,
    charShelfView: 'grid',
    showShortcutBar: true,
    customShortcuts: null,
    charGroups: [],
    activeCharGroupId: 'all',
    readingTheme: 'ink-dark',
    readingFont: 'system-serif',
    fontSize: 17,
    lineHeight: 1.9,
    readerWidth: 840,
    cardOpacity: 82,
    bgDim: 22,
    hidden: makeHiddenMap(PRESETS.clean),
};

export const LOW_FREQ_NATIVE_EXTS = [
    'tts', 'stable-diffusion', 'translate', 'caption', 'expressions', 'vectors', 'gallery',
];

export function isMobileViewport() {
    return window.matchMedia('(max-width: 860px)').matches;
}

export function isAndroidOrTouchDevice() {
    return /Android|Mobile|HarmonyOS/i.test(navigator.userAgent || '')
        || window.matchMedia('(pointer: coarse)').matches;
}

export function getAuthHeadersJson() {
    const headers = { 'Content-Type': 'application/json' };
    try { Object.assign(headers, getContext().getRequestHeaders?.() || {}); } catch { /* ignore */ }
    return headers;
}

/**
 * Copies plain text to clipboard with execCommand fallback for non-HTTPS LAN URLs & Android WebView.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyTextWithFallback(text) {
    const value = String(text ?? '');
    if (!value) return false;
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(value);
            return true;
        }
    } catch { /* fallback below */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.top = '0';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return Boolean(ok);
    } catch {
        return false;
    }
}
