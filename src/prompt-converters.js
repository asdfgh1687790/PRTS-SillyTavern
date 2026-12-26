/**
 * Facade module re-exporting all prompt conversion, caching, budget, and media helpers.
 * Decomposed by provider/responsibility under ./prompt-converters/ for maintainability
 * while preserving 100% backwards-compatible import paths and behavior.
 */
export {
    PROMPT_PROCESSING_TYPE,
    getPromptNames,
    addAssistantPrefix,
} from './prompt-converters/common.js';

export {
    postProcessPrompt,
    mergeMessages,
    convertTextCompletionPrompt,
} from './prompt-converters/merge.js';

export {
    convertClaudePrompt,
    convertClaudeMessages,
    cachingAtDepthForClaude,
    calculateClaudeBudgetTokens,
} from './prompt-converters/claude.js';

export {
    convertGooglePrompt,
    calculateGoogleBudgetTokens,
} from './prompt-converters/google.js';

export {
    cachingAtDepthForOpenRouterClaude,
    cachingSystemPromptForOpenRouter,
    embedOpenRouterMedia,
    addOpenRouterSignatures,
} from './prompt-converters/openrouter.js';

export {
    convertCohereMessages,
    convertAI21Messages,
    convertMistralMessages,
    convertXAIMessages,
    addReasoningContentToToolCalls,
} from './prompt-converters/providers.js';
