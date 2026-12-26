import test from 'node:test';
import assert from 'node:assert/strict';

process.env.SILLYTAVERN_PROMPTPLACEHOLDER = 'Let\'s get started.';
process.env.SILLYTAVERN_GEMINI_THOUGHTSIGNATURES = 'true';
process.env.SILLYTAVERN_MISTRAL_ENABLEPREFIX = 'false';

const mod = await import('../../src/prompt-converters.js');

function makeNames(charName = 'Seraphina', userName = 'Doctor', groupNames = []) {
    return {
        charName,
        userName,
        groupNames,
        startsWithGroupName(message) {
            return this.groupNames.some(name => message.startsWith(`${name}: `));
        },
    };
}

test('prompt-converters facade exposes every expected symbol', () => {
    const expected = [
        'PROMPT_PROCESSING_TYPE',
        'getPromptNames',
        'addAssistantPrefix',
        'postProcessPrompt',
        'convertClaudePrompt',
        'convertClaudeMessages',
        'convertCohereMessages',
        'convertGooglePrompt',
        'convertAI21Messages',
        'convertMistralMessages',
        'convertXAIMessages',
        'mergeMessages',
        'convertTextCompletionPrompt',
        'cachingAtDepthForClaude',
        'cachingAtDepthForOpenRouterClaude',
        'cachingSystemPromptForOpenRouter',
        'calculateClaudeBudgetTokens',
        'calculateGoogleBudgetTokens',
        'embedOpenRouterMedia',
        'addReasoningContentToToolCalls',
        'addOpenRouterSignatures',
    ];
    for (const key of expected) {
        assert.ok(key in mod, `Missing export: ${key}`);
    }
});

test('getPromptNames & addAssistantPrefix preserve exact contracts', () => {
    const names = mod.getPromptNames({ body: { char_name: 'Amiya', user_name: 'Doc', group_names: ['Amiya', 'Kaltsit'] } });
    assert.equal(names.charName, 'Amiya');
    assert.equal(names.userName, 'Doc');
    assert.equal(names.startsWithGroupName('Kaltsit: hello'), true);
    assert.equal(names.startsWithGroupName('Other: hello'), false);

    const prompt = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hey' }];
    mod.addAssistantPrefix(prompt, [], 'prefix');
    assert.equal(prompt[1].prefix, true);

    const withTools = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hey' }];
    mod.addAssistantPrefix(withTools, [{ type: 'function' }], 'prefix');
    assert.equal(withTools[1].prefix, undefined);
});

test('mergeMessages & postProcessPrompt handle strict/single/media/example prefixes identically', () => {
    const names = makeNames('Amiya', 'Doctor');
    const input = [
        { role: 'system', content: 'sys1' },
        { role: 'system', name: 'example_user', content: 'hi' },
        { role: 'system', name: 'example_assistant', content: 'hello' },
        { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }] },
        { role: 'user', content: 'more' },
        { role: 'system', content: 'mid-sys' },
        { role: 'assistant', content: 'reply' },
    ];
    const strict = mod.postProcessPrompt(structuredClone(input), mod.PROMPT_PROCESSING_TYPE.STRICT, names);
    assert.equal(strict[0].role, 'system');
    assert.match(strict[0].content, /Doctor: hi/);
    assert.match(strict[0].content, /Amiya: hello/);
    assert.equal(strict[1].role, 'user');
    assert.ok(Array.isArray(strict[1].content));
    assert.equal(strict[1].content[1].type, 'image_url');
    assert.match(strict[1].content[2].text, /mid-sys/);
    assert.equal(strict[2].role, 'assistant');

    const single = mod.postProcessPrompt(
        [{ role: 'user', content: 'u1' }, { role: 'assistant', content: 'a1' }],
        mod.PROMPT_PROCESSING_TYPE.SINGLE,
        names,
    );
    assert.equal(single.length, 1);
    assert.equal(single[0].role, 'user');
    assert.equal(single[0].content, 'Doctor: u1\n\nAmiya: a1');
});

test('Claude conversion, caching at depth, and adaptive/traditional budgets work accurately', () => {
    const names = makeNames('Amiya', 'Doctor');
    const msgs = [
        { role: 'system', content: 'System rules' },
        { role: 'system', name: 'example_user', content: 'u_ex' },
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: [{ type: 'text', text: 'pic' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,BBBB' } }] },
    ];
    const { messages, systemPrompt } = mod.convertClaudeMessages(msgs, 'Prefill   ', true, true, names);
    assert.equal(systemPrompt.length, 2);
    assert.equal(systemPrompt[1].text, 'Doctor: u_ex');
    // Assistant image moved into a following user turn, then prefill appended with trimmed end
    assert.equal(messages.some(m => m.role === 'user' && m.content.some(c => c.type === 'image' && c.source.data === 'BBBB')), true);
    assert.equal(messages.at(-1).role, 'assistant');
    assert.equal(messages.at(-1).content[0].text, 'Prefill');

    mod.cachingAtDepthForClaude(messages, 0, '5m');
    const lastUser = messages.findLast(m => m.role === 'user');
    assert.deepEqual(lastUser.content.at(-1).cache_control, { type: 'ephemeral', ttl: '5m' });

    assert.equal(mod.calculateClaudeBudgetTokens(4000, 'high', true, true), 'high');
    assert.equal(mod.calculateClaudeBudgetTokens(4000, 'min', true, true), 'low');
    assert.equal(mod.calculateClaudeBudgetTokens(4000, 'medium', true, false), 1024);
    assert.equal(mod.calculateClaudeBudgetTokens(60000, 'max', false, false), 21333);
});

test('Google conversion, thought signatures, media resolution, and budget calculation work accurately', () => {
    const names = makeNames('Amiya', 'Doctor');
    const msgs = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: [{ type: 'text', text: 'watch' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,CCC', detail: 'high' } }] },
        { role: 'assistant', content: '', tool_calls: [{ id: 't1', function: { name: 'roll', arguments: '{"sides":6}' } }] },
        { role: 'tool', tool_call_id: 't1', content: '5' },
        { role: 'assistant', content: 'prefill' },
    ];
    const out = mod.convertGooglePrompt(msgs, 'gemini-3.6-flash', true, names);
    assert.deepEqual(out.system_instruction, { parts: [{ text: 'sys' }] });
    assert.equal(out.contents[0].parts[1].mediaResolution.level, 'media_resolution_high');
    // Gemini 3 functionCall gets bypass signature automatically
    assert.equal(out.contents[1].parts[0].thoughtSignature, 'skip_thought_signature_validator');
    // noPrefillModel turns trailing assistant into user and merges with preceding tool(user) turn
    assert.equal(out.contents.at(-1).role, 'user');

    assert.equal(mod.calculateGoogleBudgetTokens(10000, 'min', 'gemini-3.7-flash'), 'low');
    assert.equal(mod.calculateGoogleBudgetTokens(10000, 'min', 'gemini-3.0-flash'), 'minimal');
    assert.equal(mod.calculateGoogleBudgetTokens(10000, 'medium', 'gemini-3-pro'), 'low');
    assert.equal(mod.calculateGoogleBudgetTokens(10000, 'high', 'gemini-2.5-flash'), 5000);
    assert.equal(mod.calculateGoogleBudgetTokens(1000, 'low', 'gemini-2.5-flash-lite'), 512);
    assert.equal(mod.calculateGoogleBudgetTokens(100000, 'max', 'gemini-2.5-pro'), 32768);
});

test('OpenRouter caching, media embedding, and reasoning signatures preserve exact formats', () => {
    const msgs = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: [{ type: 'text', text: 'hear' }, { type: 'audio_url', audio_url: { url: 'data:audio/wav;base64,DDD' } }] },
        { role: 'assistant', content: 'ok', signature: 'sig-1', tool_calls: [{ id: 'c1', signature: 'sig-tc', function: { name: 'f', arguments: '{}' } }] },
    ];
    mod.cachingSystemPromptForOpenRouter(msgs, '1h');
    assert.deepEqual(msgs[0].content[0].cache_control, { type: 'ephemeral', ttl: '1h' });

    mod.cachingAtDepthForOpenRouterClaude(msgs, 0, '5m');
    assert.deepEqual(msgs[1].content.at(-1).cache_control, { type: 'ephemeral', ttl: '5m' });

    mod.embedOpenRouterMedia(msgs);
    assert.equal(msgs[1].content[1].type, 'input_audio');
    assert.deepEqual(msgs[1].content[1].input_audio, { format: 'wav', data: 'DDD' });

    mod.addOpenRouterSignatures(msgs, 'google/gemini-2.5-pro');
    assert.equal(msgs[2].signature, undefined);
    assert.equal(msgs[2].reasoning_details.length, 2);
    assert.equal(msgs[2].reasoning_details[0].format, 'google-gemini-v1');
    assert.equal(msgs[2].reasoning_details[1].id, 'c1');
});

test('Cohere, AI21, Mistral, xAI, DeepSeek tool reasoning, and TextCompletion converters work accurately', () => {
    const names = makeNames('Amiya', 'Doctor');

    const cohere = mod.convertCohereMessages([{ role: 'user', name: 'Doctor', content: 'hi' }], names);
    assert.equal(cohere.chatHistory[0].content, 'Doctor: hi');
    assert.equal(cohere.chatHistory[0].name, undefined);

    const ai21 = mod.convertAI21Messages([
        { role: 'system', content: 's1' },
        { role: 'system', content: 's2' },
        { role: 'user', content: 'u1' },
        { role: 'user', content: 'u2' },
    ], names);
    assert.equal(ai21.length, 2);
    assert.equal(ai21[0].content, 's1\n\ns2');
    assert.equal(ai21[1].content, 'u1\n\nu2');

    const mistral = mod.convertMistralMessages([
        { role: 'user', content: 'u1' },
        { role: 'assistant', content: 'a1', tool_calls: [{ id: 'long_call_id_12345', function: { name: 'fn', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'long_call_id_12345', content: 'res' },
        { role: 'user', content: 'u2' },
        { role: 'assistant', content: 'a2' },
        { role: 'system', content: 's_after_a' },
    ], names);
    assert.equal(mistral[1].tool_calls[0].id.length, 9);
    assert.equal(mistral[2].tool_call_id, mistral[1].tool_calls[0].id);
    assert.equal(mistral[0].content, 'u1\n\nu2');
    assert.equal(mistral.at(-1).role, 'user');

    const xai = mod.convertXAIMessages([
        { role: 'assistant', name: 'Amiya', content: 'hello' },
        { role: 'system', name: 'example_user', content: 'q' },
    ], names);
    assert.equal(xai[0].content, 'Amiya: hello');
    assert.equal(xai[1].content, 'Doctor: q');

    const ds = [{ role: 'assistant', tool_calls: [{ id: '1' }] }];
    mod.addReasoningContentToToolCalls(ds);
    assert.equal(ds[0].reasoning_content, '');

    const tc = mod.convertTextCompletionPrompt([{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }]);
    assert.equal(tc, 'System: S\nuser: U\nassistant:');
});
