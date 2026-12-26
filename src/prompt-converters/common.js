import { getConfigValue } from '../util.js';

export const REASONING_EFFORT = {
    auto: 'auto',
    low: 'low',
    medium: 'medium',
    high: 'high',
    min: 'min',
    max: 'max',
};

export const PROMPT_PROCESSING_TYPE = {
    NONE: '',
    /** @deprecated Use MERGE instead. */
    CLAUDE: 'claude',
    MERGE: 'merge',
    MERGE_TOOLS: 'merge_tools',
    SEMI: 'semi',
    SEMI_TOOLS: 'semi_tools',
    STRICT: 'strict',
    STRICT_TOOLS: 'strict_tools',
    SINGLE: 'single',
};

// 'auto' is intentionally unmapped
export const GEMINI_MEDIA_RESOLUTION = {
    low: 'media_resolution_low',
    high: 'media_resolution_high',
};

/**
 * Reads the configured prompt placeholder lazily so tests mocking getConfigValue work reliably.
 * @returns {string}
 */
export function getPromptPlaceholder() {
    return getConfigValue('promptPlaceholder', 'Let\'s get started.');
}

/**
 * Checks whether Gemini thought signatures are enabled in config.
 * @returns {boolean}
 */
export function isThoughtSignaturesEnabled() {
    return !!getConfigValue('gemini.thoughtSignatures', true, 'boolean');
}

/**
 * @typedef {object} PromptNames
 * @property {string} charName Character name
 * @property {string} userName User name
 * @property {string[]} groupNames Group member names
 * @property {function(string): boolean} startsWithGroupName Check if a message starts with a group name
 */

/**
 * Extracts the character name, user name, and group member names from the request.
 * @param {import('express').Request} request Express request object
 * @returns {PromptNames} Prompt names
 */
export function getPromptNames(request) {
    return {
        charName: String(request.body.char_name || ''),
        userName: String(request.body.user_name || ''),
        groupNames: Array.isArray(request.body.group_names) ? request.body.group_names.map(String) : [],
        startsWithGroupName: function (message) {
            return this.groupNames.some(name => message.startsWith(`${name}: `));
        },
    };
}

/**
 * Adds an assistant prefix to the last message.
 * @param {any[]} prompt Prompt messages array
 * @param {any[]} tools Array of tool definitions
 * @param {string} property The property to set the prefix on
 * @returns {any[]} Transformed messages array
 */
export function addAssistantPrefix(prompt, tools, property) {
    if (!prompt.length) {
        return prompt;
    }
    const hasAnyTools = (Array.isArray(tools) && tools.length > 0) || prompt.some(x => x.role === 'tool');
    if (!hasAnyTools && prompt[prompt.length - 1].role === 'assistant') {
        prompt[prompt.length - 1][property] = true;
    }
    return prompt;
}

/**
 * Prepends example_user / example_assistant character or user prefixes if not already present.
 * Shared across Claude, Cohere, Google, AI21, Mistral, xAI, and mergeMessages to avoid duplicated rules.
 * @param {string} text Message text
 * @param {string|undefined} messageName Message name attribute
 * @param {PromptNames} names Prompt names
 * @returns {string}
 */
export function applyExampleNamePrefix(text, messageName, names) {
    if (names.userName && messageName === 'example_user') {
        if (!text.startsWith(`${names.userName}: `)) {
            return `${names.userName}: ${text}`;
        }
    }
    if (names.charName && messageName === 'example_assistant') {
        if (!text.startsWith(`${names.charName}: `) && !names.startsWithGroupName(text)) {
            return `${names.charName}: ${text}`;
        }
    }
    return text;
}
