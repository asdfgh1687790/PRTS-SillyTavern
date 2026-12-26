import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const PS_ROOT = path.join(REPO_ROOT, 'public/scripts/extensions/preset-stitcher');

function makeSyntheticPreset(name, { styleText = '细腻抒情文风', cotText = '先思考后回答', regexName = '文风美化', extraVar = 'wenfeng' } = {}) {
    return {
        temperature: 1.0,
        top_p: 0.95,
        openai_max_tokens: 4096,
        prompts: [
            { identifier: 'main', name: 'Main Prompt', system_prompt: true, role: 'system', content: 'Base system' },
            { identifier: 'charDescription', name: 'Char Description', marker: true, system_prompt: true },
            { identifier: 'chatHistory', name: 'Chat History', marker: true, system_prompt: true },
            { identifier: 'div_reset', name: '═══ 变量初始化 ═══', role: 'system', content: '' },
            { identifier: 'var_init', name: '清空变量', role: 'system', content: `{{setvar::${extraVar}::}}` },
            { identifier: 'div_style', name: '═══ 文风模块 ═══', role: 'system', content: '' },
            { identifier: 'style_body', name: '文风描写规则', role: 'system', content: `{{addvar::${extraVar}::${styleText}}}<style_tag>` },
            { identifier: 'div_cot', name: '═══ 思维链 ═══', role: 'system', content: '' },
            { identifier: 'cot_body', name: '思维链CoT', role: 'system', content: cotText },
            { identifier: 'div_post', name: '═══ 后置装配 ═══', role: 'system', content: '' },
            { identifier: 'post_out', name: '汇总变量输出', role: 'system', content: `最终文风：{{getvar::${extraVar}}}` },
        ],
        prompt_order: [
            {
                character_id: 100001,
                order: [
                    { identifier: 'main', enabled: true },
                    { identifier: 'div_reset', enabled: true },
                    { identifier: 'var_init', enabled: true },
                    { identifier: 'div_style', enabled: true },
                    { identifier: 'style_body', enabled: true },
                    { identifier: 'div_cot', enabled: true },
                    { identifier: 'cot_body', enabled: true },
                    { identifier: 'charDescription', enabled: true },
                    { identifier: 'chatHistory', enabled: true },
                    { identifier: 'div_post', enabled: true },
                    { identifier: 'post_out', enabled: true },
                ],
            },
        ],
        extensions: {
            regex_scripts: [
                {
                    id: `rx_${name}`,
                    scriptName: regexName,
                    findRegex: '/<style_tag>/g',
                    replaceString: '',
                    markdownOnly: true,
                    promptOnly: false,
                    disabled: false,
                },
            ],
        },
    };
}

test('preset-stitcher built-in layout, manifest, ES imports & hot-updater whitelist', async () => {
    const manifestPath = path.join(PS_ROOT, 'manifest.json');
    assert.ok(fs.existsSync(manifestPath), 'built-in preset-stitcher manifest.json must exist');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.js, 'index.js');
    assert.equal(manifest.css, 'style.css');

    // Verify every JS relative import resolves to a real file
    const walkJs = (dir, out = []) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, ent.name);
            if (ent.isDirectory()) walkJs(p, out);
            else if (ent.name.endsWith('.js')) out.push(p);
        }
        return out;
    };
    const jsFiles = walkJs(PS_ROOT);
    assert.ok(jsFiles.length >= 13, `expected at least 13 built-in JS files, got ${jsFiles.length}`);

    for (const file of jsFiles) {
        const src = fs.readFileSync(file, 'utf8');
        for (const m of src.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)) {
            const spec = m[1];
            if (!spec.startsWith('.')) continue;
            const target = path.resolve(path.dirname(file), spec);
            assert.ok(fs.existsSync(target), `Missing import "${spec}" in ${path.relative(REPO_ROOT, file)}`);
        }
    }

    // Confirm portable hot-updater allows built-in preset-stitcher files
    const { isAllowedHotUpdatePath } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'plugins/prts-hot-updater/updater-core.mjs')).href
    );
    assert.equal(isAllowedHotUpdatePath('public/scripts/extensions/preset-stitcher/index.js'), true);
    assert.equal(isAllowedHotUpdatePath('public/scripts/extensions/preset-stitcher/ui/tab-wizard.js'), true);
    assert.equal(isAllowedHotUpdatePath('public/scripts/extensions/preset-stitcher/core/stitcher.js'), true);
});

test('preset-stitcher core split -> stitch -> recipe hot-upgrade & newer version auto-detection', async () => {
    const schema = await import(pathToFileURL(path.join(PS_ROOT, 'core/schema.js')).href);
    const splitter = await import(pathToFileURL(path.join(PS_ROOT, 'core/splitter.js')).href);
    const stitcher = await import(pathToFileURL(path.join(PS_ROOT, 'core/stitcher.js')).href);
    const recipe = await import(pathToFileURL(path.join(PS_ROOT, 'core/recipe.js')).href);
    const domHelpers = await import(pathToFileURL(path.join(PS_ROOT, 'ui/dom-helpers.js')).href);

    const basePreset = makeSyntheticPreset('底板_v1.0', { styleText: '原版硬核文风', regexName: '底板样式' });
    const donorV1 = makeSyntheticPreset('咩咩_ver_6.1.2', { styleText: '温柔日常文风', regexName: '咩咩文风美化' });
    const donorV2 = makeSyntheticPreset('咩咩_ver_6.2.0', { styleText: '升级版日常文风V2', regexName: '咩咩文风美化' });

    const norm = schema.normalizePreset(basePreset, '底板_v1.0');
    assert.equal(norm.orderedEntries.length, 11);

    const splitBase = splitter.autoSplitPreset(basePreset, '底板_v1.0');
    const splitDonor = splitter.autoSplitPreset(donorV1, '咩咩_ver_6.1.2');
    assert.equal(splitBase.blocks.flatMap(b => b.entries).length, 11);
    const donorStyleBlk = splitDonor.blocks.find(b => b.category === 'style_lang');
    assert.ok(donorStyleBlk, 'donor style block should be classified as style_lang');
    assert.ok(donorStyleBlk.linkedRegex.length >= 1, 'donor style block should auto-link companion regex');

    // Stitch donor style block into base workspace
    const ws = stitcher.createWorkspaceFromBlocks({
        basePresetName: '底板_v1.0',
        blocks: splitBase.blocks,
        baseRegexScripts: splitBase.regexScripts,
        targetName: '我的融合预设',
    });
    const styleIdx = ws.items.findIndex(i => i.category === 'style_lang');
    assert.ok(styleIdx >= 0);
    ws.items.splice(styleIdx, 1, stitcher.createSliceItem({
        title: donorStyleBlk.title,
        sourcePreset: '咩咩_ver_6.1.2',
        entries: donorStyleBlk.entries,
        linkedRegex: donorStyleBlk.linkedRegex,
        category: donorStyleBlk.category,
        zone: donorStyleBlk.zone,
    }));

    const lookupV1 = { '底板_v1.0': basePreset, '咩咩_ver_6.1.2': donorV1 };
    const diag = stitcher.diagnoseWorkspace(ws, lookupV1);
    assert.equal(diag.pipeline.diagnostics.missingReset.length, 0);

    const rcp = recipe.createRecipeFromWorkspace(ws, { name: '我的融合配方' });
    const { preset: stitched } = stitcher.stitchPreset(ws, lookupV1, {
        embedRecipeMeta: true,
        recipeMeta: recipe.createCompactRecipeMeta(rcp),
    });
    assert.ok(stitched.prompts.some(p => (p.content || '').includes('温柔日常文风')));
    assert.ok(stitched.extensions.regex_scripts.some(r => r.scriptName === '咩咩文风美化'));

    // Auto-detect newer sibling preset and hot-upgrade recipe
    const suggested = domHelpers.suggestNewerPresetCandidate('咩咩_ver_6.1.2', ['底板_v1.0', '咩咩_ver_6.1.2', '咩咩_ver_6.2.0', '咩咩_ver_6.1.2_备份_20261225_100000']);
    assert.equal(suggested, '咩咩_ver_6.2.0');

    const lookupV2 = { '底板_v1.0': basePreset, '咩咩_ver_6.1.2': donorV1, '咩咩_ver_6.2.0': donorV2 };
    const plan = recipe.planRecipeUpgrade(rcp, lookupV2, { '咩咩_ver_6.1.2': '咩咩_ver_6.2.0' });
    assert.ok(plan.totals.modified >= 1, 'upgrade diff should detect modified style entry');
    assert.ok(plan.compiledPreset.prompts.some(p => (p.content || '').includes('升级版日常文风V2')));
});
