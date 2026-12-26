import { tryParse } from '../util.js';
import {
    GEMINI_MEDIA_RESOLUTION,
    REASONING_EFFORT,
    applyExampleNamePrefix,
    isThoughtSignaturesEnabled,
} from './common.js';

/**
 * Convert a prompt from the ChatML objects to the format used by Google MakerSuite models.
 * @param {object[]} messages Array of messages
 * @param {string} model Model name
 * @param {boolean} useSysPrompt Use system prompt
 * @param {import('./common.js').PromptNames} names Prompt names
 * @returns {{contents: *[], system_instruction: {parts: {text: string}[]}}} Prompt for Google MakerSuite models
 */
export function convertGooglePrompt(messages, model, useSysPrompt, names) {
    const enableThoughtSignatures = isThoughtSignaturesEnabled();
    const sysPrompt = [];

    if (useSysPrompt) {
        while (messages.length > 1 && messages[0].role === 'system') {
            messages[0].content = applyExampleNamePrefix(messages[0].content, messages[0].name, names);
            sysPrompt.push(messages[0].content);
            messages.shift();
        }
    }

    const system_instruction = { parts: sysPrompt.map(text => ({ text })) };
    const toolNameMap = {};

    // https://ai.google.dev/gemini-api/docs/latest-model#prefilled-model-turn-validation
    const noPrefillModel = /gemini-3\.[67]-flash|gemini-3\.5-flash-lite/.test(model);
    const isGemini3 = /gemini-3/.test(model);
    const isGemini25 = /gemini-2\.5/.test(model);
    const isImageModel = /-image/.test(model);

    const contents = [];
    messages.forEach((message, index) => {
        if (message.role === 'system' || message.role === 'tool') {
            message.role = 'user';
        } else if (message.role === 'assistant') {
            message.role = noPrefillModel && index === messages.length - 1 ? 'user' : 'model';
        }

        if (!Array.isArray(message.content)) {
            const hasToolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
            const hasToolCallId = typeof message.tool_call_id === 'string' && message.tool_call_id.length > 0;
            const content = hasToolCalls
                ? { type: 'tool_calls', tool_calls: message.tool_calls }
                : hasToolCallId
                    ? { type: 'tool_call_id', tool_call_id: message.tool_call_id, content: String(message.content ?? '') }
                    : { type: 'text', text: String(message.content ?? '') };
            message.content = [content];
        }

        if (message.name) {
            message.content.forEach((part) => {
                if (part.type !== 'text') {
                    return;
                }
                if (message.name === 'example_user' || message.name === 'example_assistant') {
                    part.text = applyExampleNamePrefix(part.text, message.name, names);
                } else if (!part.text.startsWith(`${message.name}: `)) {
                    part.text = `${message.name}: ${part.text}`;
                }
            });

            delete message.name;
        }

        const parts = [];
        const addDataUrlPart = (/** @type {string} */ url, /** @type {string} */ defaultMimeType, /** @type {string?} */ detail = null) => {
            if (url && url.startsWith('data:')) {
                const [header, base64Data] = url.split(',');
                const mimeType = header.match(/data:([^;]+)/)?.[1] || defaultMimeType;
                const mediaResolution = GEMINI_MEDIA_RESOLUTION[detail] || null;

                const dataPart = {
                    inlineData: {
                        mimeType,
                        data: base64Data,
                    },
                };

                // https://ai.google.dev/gemini-api/docs/gemini-3#media_resolution
                if (isGemini3 && mediaResolution) {
                    dataPart.mediaResolution = { level: mediaResolution };
                }

                parts.push(dataPart);
            }
        };

        message.content.forEach((part) => {
            if (part.type === 'text') {
                parts.push({ text: part.text });
            } else if (part.type === 'tool_call_id') {
                const name = toolNameMap[part.tool_call_id] ?? 'unknown';
                parts.push({
                    functionResponse: {
                        name,
                        response: { name, content: part.content },
                    },
                });
            } else if (part.type === 'tool_calls') {
                part.tool_calls.forEach((toolCall) => {
                    parts.push({
                        functionCall: {
                            name: toolCall.function.name,
                            args: tryParse(toolCall.function.arguments) ?? toolCall.function.arguments,
                        },
                        ...(toolCall.signature ? { thoughtSignature: toolCall.signature } : {}),
                    });

                    toolNameMap[toolCall.id] = toolCall.function.name;
                });
            } else if (part.type === 'image_url') {
                addDataUrlPart(part.image_url?.url, 'image/png', part.image_url?.detail);
            } else if (part.type === 'video_url') {
                addDataUrlPart(part.video_url?.url, 'video/mp4', part.video_url?.detail);
            } else if (part.type === 'audio_url') {
                addDataUrlPart(part.audio_url?.url, 'audio/mpeg');
            }
        });

        // Inject stored thought signatures, or fall back to bypass magic for Gemini 3
        if (isGemini3 || isGemini25) {
            const skipSignatureMagic = 'skip_thought_signature_validator';
            const textSignature = message.signature;

            parts.forEach((part) => {
                if (enableThoughtSignatures && textSignature && typeof part.text === 'string') {
                    part.thoughtSignature = textSignature;
                } else if (isGemini3) {
                    if (part.functionCall && !part.thoughtSignature) {
                        part.thoughtSignature = skipSignatureMagic;
                    }
                    if (isImageModel && message.role === 'model') {
                        if (typeof part.text === 'string' || part.inlineData) {
                            part.thoughtSignature = skipSignatureMagic;
                        }
                    }
                }
            });
        }

        // Merge consecutive messages with the same role
        if (index > 0 && message.role === contents[contents.length - 1].role) {
            const prevParts = contents[contents.length - 1].parts;
            parts.forEach((part) => {
                if (part.text) {
                    const textPart = prevParts.find(p => typeof p.text === 'string');
                    if (textPart) {
                        textPart.text += '\n\n' + part.text;
                    } else {
                        prevParts.push(part);
                    }
                }
                if (part.inlineData || part.functionCall || part.functionResponse || part.thoughtSignature || part.mediaResolution) {
                    prevParts.push(part);
                }
            });
        } else {
            contents.push({
                role: message.role,
                parts,
            });
        }
    });

    return { contents, system_instruction };
}

function calcLinearGoogleBudget(maxTokens, reasoningEffort, { minBudget, minClamp, maxClamp }) {
    if (reasoningEffort === REASONING_EFFORT.auto) return -1;
    if (reasoningEffort === REASONING_EFFORT.min) {
        return minBudget;
    }
    let budgetTokens = 0;
    switch (reasoningEffort) {
        case REASONING_EFFORT.low:
            budgetTokens = Math.floor(maxTokens * 0.1);
            break;
        case REASONING_EFFORT.medium:
            budgetTokens = Math.floor(maxTokens * 0.25);
            break;
        case REASONING_EFFORT.high:
            budgetTokens = Math.floor(maxTokens * 0.5);
            break;
        case REASONING_EFFORT.max:
            budgetTokens = maxTokens;
            break;
    }
    budgetTokens = Math.min(budgetTokens, maxClamp);
    if (minClamp > 0) {
        budgetTokens = Math.max(budgetTokens, minClamp);
    }
    return budgetTokens;
}

/**
 * Calculate the Google budget tokens for a given reasoning effort.
 * @param {number} maxTokens Maximum tokens
 * @param {string} reasoningEffort Reasoning effort
 * @param {string} model Model name
 * @returns {number|string|null} Budget tokens
 */
export function calculateGoogleBudgetTokens(maxTokens, reasoningEffort, model) {
    if (/gemini-3[.\d]*-pro/.test(model)) {
        switch (reasoningEffort) {
            case REASONING_EFFORT.auto:
                return null;
            case REASONING_EFFORT.min:
            case REASONING_EFFORT.low:
            case REASONING_EFFORT.medium:
                return 'low';
            case REASONING_EFFORT.high:
            case REASONING_EFFORT.max:
                return 'high';
        }
        return null;
    }

    if (/gemini-3[.\d]*-flash/.test(model)) {
        const noMinimalThinking = /gemini-3\.7-flash/.test(model);
        switch (reasoningEffort) {
            case REASONING_EFFORT.auto:
                return null;
            case REASONING_EFFORT.min:
                return noMinimalThinking ? 'low' : 'minimal';
            case REASONING_EFFORT.low:
                return 'low';
            case REASONING_EFFORT.medium:
                return 'medium';
            case REASONING_EFFORT.high:
            case REASONING_EFFORT.max:
                return 'high';
        }
        return null;
    }

    if (/flash-lite/.test(model)) {
        return calcLinearGoogleBudget(maxTokens, reasoningEffort, { minBudget: 0, minClamp: 512, maxClamp: 24576 });
    }

    if (/flash/.test(model)) {
        return calcLinearGoogleBudget(maxTokens, reasoningEffort, { minBudget: 0, minClamp: 0, maxClamp: 24576 });
    }

    if (/pro/.test(model)) {
        return calcLinearGoogleBudget(maxTokens, reasoningEffort, { minBudget: 128, minClamp: 128, maxClamp: 32768 });
    }

    return null;
}
