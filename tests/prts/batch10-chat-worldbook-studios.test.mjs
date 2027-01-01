import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { zipSync } from 'fflate';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

test('studio-helpers: normalizeChatList & selectChatIdsForCleanup safely protect active chat', async () => {
    const { normalizeChatList, selectChatIdsForCleanup } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'public/scripts/extensions/third-party/arknights-ita-ui/modules/studio-helpers.js')).href
    );

    const raw = {
        0: { file_name: 'chat_old_test.jsonl', chat_items: 2, last_mes: '2026-12-20 10:00', mes: 'hi test' },
        1: { file_name: 'chat_active_short.jsonl', chat_items: 1, last_mes: '2026-12-26 12:00', mes: 'active' },
        2: { file_name: 'chat_long_story.jsonl', chat_items: 48, last_mes: '2026-12-25 18:00', mes: 'long rp' },
        3: { file_name: 'chat_mid.jsonl', chat_items: 12, last_mes: '2026-12-24 18:00', mes: 'mid rp' },
        4: { file_name: 'chat_ancient.jsonl', chat_items: 20, last_mes: '2026-12-10 08:00', mes: 'ancient' },
    };

    const list = normalizeChatList(raw);
    assert.equal(list.length, 5);
    assert.equal(list[0].fileId, 'chat_old_test');

    // test-short (<= 3 messages) selects chat_old_test ONLY and protects chat_active_short
    const shortIds = selectChatIdsForCleanup(list, { mode: 'test-short', maxTestMessages: 3, activeChatId: 'chat_active_short' });
    assert.deepEqual(shortIds, ['chat_old_test']);

    // keep-latest (keep latest 3 + active) selects the oldest 2
    const oldIds = selectChatIdsForCleanup(list, { mode: 'keep-latest', keepLatest: 3, activeChatId: 'chat_active_short' });
    assert.deepEqual(oldIds, ['chat_old_test', 'chat_ancient']);

    // all-except-active leaves active untouched
    const exceptActive = selectChatIdsForCleanup(list, { mode: 'all-except-active', activeChatId: 'chat_active_short' });
    assert.equal(exceptActive.length, 4);
    assert.equal(exceptActive.includes('chat_active_short'), false);
});

test('studio-helpers: worldbook entry filtering, sorting & token estimation', async () => {
    const { estimateEntryTokens, filterAndSortWorldEntries } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'public/scripts/extensions/third-party/arknights-ita-ui/modules/studio-helpers.js')).href
    );

    assert.equal(estimateEntryTokens(''), 0);
    assert.ok(estimateEntryTokens('罗德岛制药公司是一家位于泰拉世界的感染者医疗组织。') > 10);

    const entries = {
        0: { uid: 0, comment: '核心设定', key: ['罗德岛'], content: '基础世界观', constant: true, disable: false, order: 10 },
        1: { uid: 1, comment: '龙门近卫局', key: ['龙门', '陈'], content: '炎国特别行政区', constant: false, disable: false, order: 50 },
        2: { uid: 2, comment: '废弃草稿', key: ['草稿'], content: '暂时停用', constant: false, disable: true, order: 5 },
    };

    assert.equal(filterAndSortWorldEntries(entries, { filter: 'enabled' }).length, 2);
    assert.equal(filterAndSortWorldEntries(entries, { filter: 'disabled' }).length, 1);
    assert.equal(filterAndSortWorldEntries(entries, { filter: 'constant' }).map((e) => e.uid).join(','), '0');
    assert.equal(filterAndSortWorldEntries(entries, { query: '陈' }).map((e) => e.uid).join(','), '1');
    assert.equal(filterAndSortWorldEntries(entries, { sort: 'order' }).map((e) => e.uid).join(','), '2,0,1');
});

test('studio-helpers: net body word count strips CoT, status bars, scripts, HTML & code blocks accurately', async () => {
    const { extractNetBodyText, countNetBodyStats, buildFloorOutline, formatCompactCharCount } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'public/scripts/extensions/third-party/arknights-ita-ui/modules/studio-helpers.js')).href
    );

    const messyReply = [
        '<thinking>先推演一下角色动机和好感度变化，不计入正文字数</thinking>',
        '<style>.card{color:red}</style>',
        '“画桥上的雨刚停。”她抬眼看了你一眼。',
        '<status><div class="bar">好感: 80 / 地点: 画室</div></status>',
        '<UpdateVariable>setvar("mood", "calm")</UpdateVariable>',
        '```json\n{"hp": 100}\n```',
        '<!-- comment -->',
    ].join('\n');

    const net = extractNetBodyText(messyReply);
    assert.equal(net, '“画桥上的雨刚停。”她抬眼看了你一眼。');
    const stats = countNetBodyStats(messyReply);
    assert.equal(stats.netChars, 19);
    assert.equal(formatCompactCharCount(12500), '1.3万字');

    const outline = buildFloorOutline([
        { name: '夕', is_user: false, is_system: false, mes: messyReply },
        { name: '博士', is_user: true, is_system: false, mes: '今天天气不错' },
        { name: 'System', is_user: false, is_system: true, mes: '系统提示不计入正文' },
    ]);
    assert.equal(outline.items.length, 3);
    assert.equal(outline.aiNetChars, 19);
    assert.equal(outline.totalNetChars, 25); // 19 + 6 (system excluded)
});

test('studio-helpers: floor stepping, copyable net body prose & character bound world resolution', async () => {
    const {
        computeSteppedFloorIndex,
        extractCopyableNetBody,
        getCharacterBoundWorldName,
    } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'public/scripts/extensions/third-party/arknights-ita-ui/modules/studio-helpers.js')).href
    );

    // Step clamping
    assert.equal(computeSteppedFloorIndex(0, 0, 1), -1);
    assert.equal(computeSteppedFloorIndex(0, 5, -1), 0);
    assert.equal(computeSteppedFloorIndex(2, 5, -1), 1);
    assert.equal(computeSteppedFloorIndex(2, 5, 1), 3);
    assert.equal(computeSteppedFloorIndex(4, 5, 1), 4);
    assert.equal(computeSteppedFloorIndex(-1, 5, -1), 3); // falls back to last floor (4) - 1 = 3

    // Copyable net prose preserves paragraph breaks while stripping thinking, status bars & fenced code
    const raw = [
        '<think>内部思考：先确认情绪</think>',
        '<p>第一段正文：夜雨敲窗。</p>',
        '<p>第二段正文：她合上了画卷。</p>',
        '<status>好感: 99</status>',
        '```yaml\nmood: calm\n```',
    ].join('\n');
    assert.equal(extractCopyableNetBody(raw), '第一段正文：夜雨敲窗。\n\n第二段正文：她合上了画卷。');
    assert.equal(
        extractCopyableNetBody('<thinking>省略</thinking>\n第一行\n第二行\n<statusbar>HP:100</statusbar>'),
        '第一行\n第二行',
    );

    // Bound worldbook resolution (primary > embedded > empty)
    assert.equal(getCharacterBoundWorldName({ data: { extensions: { world: '泰拉编年史' }, character_book: { name: '内置书' } } }), '泰拉编年史');
    assert.equal(getCharacterBoundWorldName({ data: { extensions: { world: '' }, character_book: { name: '内置书' } } }), '内置书');
    assert.equal(getCharacterBoundWorldName(null), '');
});

test('studio-helpers: partitionWorldbooks splits character & standalone scopes cleanly without global list', async () => {
    const { partitionWorldbooks } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'public/scripts/extensions/third-party/arknights-ita-ui/modules/studio-helpers.js')).href
    );

    const res = partitionWorldbooks({
        allBooks: ['主角色书', '附加DLC书', '当前对话书', '独立书A', '独立书B'],
        primaryBook: '主角色书',
        auxBooks: ['附加DLC书', '主角色书', '不存在的旧书'],
        chatBook: '当前对话书',
    });

    assert.equal(res.totalCharacterCount, 3);
    assert.equal(res.totalStandaloneCount, 2);
    assert.deepEqual(
        res.characterBooks.map((b) => [b.name, b.roles]),
        [
            ['主角色书', ['primary']],
            ['附加DLC书', ['aux']],
            ['当前对话书', ['chat']],
        ],
    );
    assert.deepEqual(res.standaloneBooks.map((b) => b.name), ['独立书A', '独立书B']);

    // Search filters both partitions while preserving accurate totals
    const filtered = partitionWorldbooks({
        allBooks: ['主角色书', '独立书A', '独立书B'],
        primaryBook: '主角色书',
        query: '独立书B',
    });
    assert.equal(filtered.characterBooks.length, 0);
    assert.deepEqual(filtered.standaloneBooks.map((b) => b.name), ['独立书B']);
});

test('studio-helpers: custom shortcut normalization, deduplication & safe reordering', async () => {
    const {
        DEFAULT_CUSTOM_SHORTCUTS,
        makeShortcutKey,
        moveShortcutItem,
        normalizeCustomShortcuts,
    } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'public/scripts/extensions/third-party/arknights-ita-ui/modules/studio-helpers.js')).href
    );

    // Null/undefined falls back to default curated shortcuts
    const defaults = normalizeCustomShortcuts(null);
    assert.equal(defaults.length, DEFAULT_CUSTOM_SHORTCUTS.length);
    assert.equal(defaults[0].targetId, 'option_regenerate');

    // Deduplicates by source+targetId or source+matchText, drops invalid items
    const cleaned = normalizeCustomShortcuts([
        { source: 'options', targetId: 'option_continue', label: '继续' },
        { source: 'options', targetId: 'option_continue', label: '重复应被去重' },
        { source: 'wand', matchText: '  数据库助手 ', label: '数据库' },
        { source: 'wand', matchText: '数据库助手', label: '重复魔棒' },
        { source: 'wand', label: '' },
    ]);
    assert.equal(cleaned.length, 2);
    assert.equal(makeShortcutKey(cleaned[0]), 'options:id:option_continue');
    assert.equal(makeShortcutKey(cleaned[1]), 'wand:txt:数据库助手');

    // Reordering clamps at boundaries without mutating original array
    const swapped = moveShortcutItem(cleaned, 1, -1);
    assert.equal(swapped[0].source, 'wand');
    assert.equal(cleaned[0].source, 'options');
    assert.deepEqual(moveShortcutItem(cleaned, 0, -1).map((x) => x.label), ['继续', '数据库']);
});

test('preset-modular-core: groups flat presets into big modules, collapses radio groups & protects core slots', async () => {
    const {
        applyModuleMasterToggle,
        applyRadioGroupSelection,
        buildPresetModules,
    } = await import(
        pathToFileURL(path.join(REPO_ROOT, 'public/scripts/extensions/third-party/arknights-ita-ui/modules/preset-modular-core.js')).href
    );

    const samplePreset = {
        prompts: [
            { identifier: 'div1', name: '══════════════', role: 'system', content: '' },
            { identifier: 'div2', name: '1️⃣思维链', role: 'system', content: '' },
            { identifier: 'reset1', name: '🗑️清空预设变量(别关)', role: 'system', content: '{{setvar::a::}}' },
            { identifier: 'chatHistory', name: 'Chat History', marker: true },
            { identifier: 'style1', name: '📕文风:日轻动漫(多选一)', role: 'system', content: '日轻文风' },
            { identifier: 'style2', name: '📕文风:水浒传(多选一)', role: 'system', content: '古典白话' },
            { identifier: 'style3', name: '📕文风:自填(多选一)', role: 'system', content: '' },
            { identifier: 'tone1', name: '🖊️写作基调:零度写作', role: 'system', content: '克制客观' },
            { identifier: 'tone2', name: '🖊️写作基调:行文禁令', role: 'system', content: '禁套话' },
            { identifier: 'cot1', name: '🧠思维链-时空锚定', role: 'system', content: '锚定时间' },
            { identifier: 'cot2', name: '🧠思维链-抢话(二选一)', role: 'system', content: '允许' },
            { identifier: 'cot3', name: '🧠思维链-防抢话(二选一)', role: 'system', content: '禁止' },
            { identifier: 'cot4', name: '🧠思维链-自填', role: 'system', content: '' },
        ],
        prompt_order: [
            {
                character_id: 100001,
                order: [
                    { identifier: 'div1', enabled: true },
                    { identifier: 'div2', enabled: true },
                    { identifier: 'reset1', enabled: true },
                    { identifier: 'chatHistory', enabled: true },
                    { identifier: 'style1', enabled: true },
                    { identifier: 'style2', enabled: false },
                    { identifier: 'style3', enabled: false },
                    { identifier: 'tone1', enabled: true },
                    { identifier: 'tone2', enabled: true },
                    { identifier: 'cot1', enabled: true },
                    { identifier: 'cot2', enabled: true },
                    { identifier: 'cot3', enabled: false },
                    { identifier: 'cot4', enabled: false },
                ],
            },
        ],
    };

    const res = buildPresetModules(samplePreset);
    assert.equal(res.stats.hiddenDividers, 2);
    assert.equal(res.stats.totalEntries, 11);

    const styleMod = res.modules.find((m) => m.id === 'style_language');
    assert.ok(styleMod);
    assert.equal(styleMod.radioGroups.length, 1);
    assert.equal(styleMod.radioGroups[0].options.length, 3);
    assert.equal(styleMod.radioGroups[0].activeIdentifier, 'style1');
    assert.equal(styleMod.subGroups.length, 1);
    assert.equal(styleMod.subGroups[0].title, '写作基调');

    // Exclusive radio inside mixed prefix keeps `-自填` in regular sub-group
    const cotMod = res.modules.find((m) => m.id === 'cot_reasoning');
    assert.ok(cotMod);
    assert.equal(cotMod.radioGroups.length, 1);
    assert.deepEqual(cotMod.radioGroups[0].options.map((x) => x.identifier), ['cot2', 'cot3']);

    // Radio selection switches mutually exclusively
    const order = samplePreset.prompt_order[0].order;
    const radioChanged = applyRadioGroupSelection(order, ['style1', 'style2', 'style3'], 'style2');
    assert.equal(radioChanged, 2);
    assert.equal(order.find((o) => o.identifier === 'style1')?.enabled, false);
    assert.equal(order.find((o) => o.identifier === 'style2')?.enabled, true);

    // Master toggle OFF remembers previous enabled IDs and restores exact state when turned back ON
    const rebuilt = buildPresetModules(samplePreset);
    const rebuiltStyle = rebuilt.modules.find((m) => m.id === 'style_language');
    const offRes = applyModuleMasterToggle(order, rebuiltStyle, false);
    assert.deepEqual(offRes.previousEnabledIds.sort(), ['style2', 'tone1', 'tone2']);
    assert.equal(order.find((o) => o.identifier === 'style2')?.enabled, false);
    assert.equal(order.find((o) => o.identifier === 'tone1')?.enabled, false);

    const onRes = applyModuleMasterToggle(order, rebuiltStyle, true, offRes.previousEnabledIds);
    assert.equal(onRes.changed, 3);
    assert.equal(order.find((o) => o.identifier === 'style2')?.enabled, true);
    assert.equal(order.find((o) => o.identifier === 'style1')?.enabled, false);
    assert.equal(order.find((o) => o.identifier === 'tone2')?.enabled, true);

    // Protected system entries stay enabled even if system module toggle is attempted
    const sysMod = rebuilt.modules.find((m) => m.id === 'system_core');
    assert.ok(sysMod && sysMod.toggleableCount === 0);
    const sysOff = applyModuleMasterToggle(order, sysMod, false);
    assert.equal(sysOff.changed, 0);
    assert.equal(order.find((o) => o.identifier === 'reset1')?.enabled, true);
});

test('char-groups-core: create/rename/move/delete groups, multi-group membership, stats & filtering', async () => {
    const core = await import(
        pathToFileURL(path.join(REPO_ROOT, 'public/scripts/extensions/third-party/arknights-ita-ui/modules/char-groups-core.js')).href
    );

    const chars = [
        { name: '夕', avatar: 'dusk.png' },
        { name: '空弦', avatar: 'archetto.png' },
        { name: '沙盒A', avatar: 'sandbox_a.png' },
        { name: '路人', avatar: 'other.png' },
    ];

    let { groups, created: g1 } = core.createCharGroup([], { name: '明日方舟' });
    ({ groups } = core.createCharGroup(groups, { name: '沙盒卡', color: '#f59e0b' }));
    const g2 = groups[1];
    assert.equal(groups.length, 2);

    // Duplicate group name rejected case-insensitively
    assert.throws(() => core.createCharGroup(groups, { name: '明日方舟' }));

    // Assign members & support a card belonging to multiple groups + stale avatar tolerance
    groups = core.setGroupMembers(groups, g1.id, ['dusk.png', 'archetto.png', 'deleted_old.png'], true);
    groups = core.setGroupMembers(groups, g2.id, ['sandbox_a.png', 'dusk.png'], true);

    const stats = core.computeGroupStats(groups, chars);
    assert.equal(stats.totalCount, 4);
    assert.equal(stats.ungroupedCount, 1); // other.png
    assert.equal(stats.groups[0].count, 2); // ignores deleted_old.png
    assert.equal(stats.groups[1].count, 2);

    assert.equal(core.matchesActiveCharGroup('dusk.png', g1.id, groups), true);
    assert.equal(core.matchesActiveCharGroup('dusk.png', g2.id, groups), true);
    assert.equal(core.matchesActiveCharGroup('dusk.png', core.GROUP_UNGROUPED_ID, groups), false);
    assert.equal(core.matchesActiveCharGroup('other.png', core.GROUP_UNGROUPED_ID, groups), true);
    assert.equal(core.matchesActiveCharGroup('other.png', core.GROUP_ALL_ID, groups), true);

    // Reorder, rename, setCharacterGroups & delete
    groups = core.moveCharGroup(groups, g2.id, -1);
    assert.equal(groups[0].id, g2.id);
    groups = core.renameCharGroup(groups, g2.id, { name: 'RPG沙盒' });
    assert.equal(groups[0].name, 'RPG沙盒');
    groups = core.setCharacterGroups(groups, 'dusk.png', [g1.id]);
    assert.deepEqual(core.getGroupsForAvatar(groups, 'dusk.png').map((g) => g.id), [g1.id]);

    // Character rename migrates avatar reference across all groups; deletion purges cleanly
    groups = core.renameAvatarInCharGroups(groups, 'dusk.png', 'dusk_renamed.png');
    assert.deepEqual(core.getGroupsForAvatar(groups, 'dusk.png'), []);
    assert.deepEqual(core.getGroupsForAvatar(groups, 'dusk_renamed.png').map((g) => g.id), [g1.id]);
    groups = core.removeAvatarFromCharGroups(groups, 'dusk_renamed.png');
    assert.deepEqual(core.getGroupsForAvatar(groups, 'dusk_renamed.png'), []);

    groups = core.deleteCharGroup(groups, g1.id);
    assert.equal(groups.length, 1);
    // Deleted active group falls back cleanly to showing characters
    assert.equal(core.matchesActiveCharGroup('other.png', g1.id, groups), true);
});

test('prts-data-sync: export zip, path traversal guard, secret protection, backup listing & rollback', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prts-datasync-'));
    const prevDataRoot = process.env.PRTS_DATA_ROOT;
    process.env.PRTS_DATA_ROOT = tmpDir;

    try {
        const userDir = path.join(tmpDir, 'default-user');
        fs.mkdirSync(path.join(userDir, 'characters'), { recursive: true });
        fs.mkdirSync(path.join(userDir, 'worlds'), { recursive: true });
        fs.mkdirSync(path.join(tmpDir, 'prts-wallpapers'), { recursive: true });
        fs.writeFileSync(path.join(userDir, 'characters', 'hero.png'), 'OLD_CHAR_DATA');
        fs.writeFileSync(path.join(userDir, 'worlds', 'terra.json'), JSON.stringify({ entries: {} }));
        fs.writeFileSync(path.join(userDir, 'secrets.json'), JSON.stringify({ api_key: 'TOP_SECRET' }));
        fs.writeFileSync(path.join(tmpDir, 'prts-wallpapers', 'custom_1.webp'), 'WEBP_DATA');

        const syncUrl = `${pathToFileURL(path.join(REPO_ROOT, 'plugins/prts-data-sync/sync-core.mjs')).href}?t=${Date.now()}`;
        const sync = await import(syncUrl);

        // Path classifier blocks traversal & unknown paths, supports both PRTS & native ST zip formats
        assert.equal(sync.classifyBackupEntryPath('../evil.txt'), null);
        assert.equal(sync.classifyBackupEntryPath('user/../../etc/passwd'), null);
        assert.equal(sync.classifyBackupEntryPath('user/characters/a.png')?.categoryId, 'characters');
        assert.equal(sync.classifyBackupEntryPath('worlds/book.json')?.categoryId, 'worlds');
        assert.equal(sync.classifyBackupEntryPath('prts-root/prts-wallpapers/custom_1.webp')?.categoryId, 'wallpapers');

        const summary = await sync.summarizeUserData('default-user');
        assert.ok(summary.categories.find((c) => c.id === 'characters')?.files === 1);
        assert.ok(summary.categories.find((c) => c.id === 'wallpapers')?.files === 1);

        // Stream export zip (default excludes secrets)
        const exportedPath = path.join(tmpDir, 'export.zip');
        await new Promise((resolve, reject) => {
            const ws = fs.createWriteStream(exportedPath);
            ws.on('close', resolve);
            ws.on('error', reject);
            sync.streamDataExportZip({ handle: 'default-user', targetStream: ws }).catch(reject);
        });
        assert.ok(fs.statSync(exportedPath).size > 100);

        // Build an import zip containing updated char + root wallpaper overwrite + traversal attack + secrets.json
        const importZipBuf = Buffer.from(zipSync({
            'user/characters/hero.png': new TextEncoder().encode('NEW_CHAR_DATA_V2'),
            'prts-root/prts-wallpapers/custom_1.webp': new TextEncoder().encode('NEW_WEBP_V2'),
            'user/secrets.json': new TextEncoder().encode('{"api_key":"SHOULD_BE_SKIPPED"}'),
            '../escape.txt': new TextEncoder().encode('BAD'),
            'worlds/imported_native.json': new TextEncoder().encode('{"entries":{}}'),
        }));

        const res = await sync.applyDataImportZip({
            zipBuffer: importZipBuf,
            handle: 'default-user',
            includeSecrets: false,
        });
        assert.equal(res.ok, true);
        assert.equal(res.importedCount, 3);
        assert.equal(res.backedUpCount, 2);
        assert.ok(res.backupId);
        assert.equal(fs.readFileSync(path.join(userDir, 'characters', 'hero.png'), 'utf8'), 'NEW_CHAR_DATA_V2');
        assert.equal(fs.readFileSync(path.join(tmpDir, 'prts-wallpapers', 'custom_1.webp'), 'utf8'), 'NEW_WEBP_V2');
        assert.equal(fs.existsSync(path.join(userDir, 'worlds', 'imported_native.json')), true);
        // Secrets must remain untouched when includeSecrets is false
        assert.match(fs.readFileSync(path.join(userDir, 'secrets.json'), 'utf8'), /TOP_SECRET/);
        // Safety backup must preserve OLD_CHAR_DATA & WEBP_DATA
        assert.ok(res.backupDir && fs.existsSync(path.join(res.backupDir, 'user', 'characters', 'hero.png')));
        assert.equal(fs.readFileSync(path.join(res.backupDir, 'user', 'characters', 'hero.png'), 'utf8'), 'OLD_CHAR_DATA');

        // listImportBackups returns the snapshot with accurate counts
        const backups = await sync.listImportBackups();
        assert.equal(backups.length, 1);
        assert.equal(backups[0].id, res.backupId);
        assert.equal(backups[0].files, 2);

        // Invalid backupId traversal must be rejected
        await assert.rejects(() => sync.rollbackImportBackup({ backupId: '../escape', handle: 'default-user' }));
        await assert.rejects(() => sync.rollbackImportBackup({ backupId: 'nonexistent-snap-0001', handle: 'default-user' }));

        // Rollback restores both user & root overwritten files cleanly
        const rb = await sync.rollbackImportBackup({ backupId: res.backupId, handle: 'default-user' });
        assert.equal(rb.ok, true);
        assert.equal(rb.restoredCount, 2);
        assert.equal(fs.readFileSync(path.join(userDir, 'characters', 'hero.png'), 'utf8'), 'OLD_CHAR_DATA');
        assert.equal(fs.readFileSync(path.join(tmpDir, 'prts-wallpapers', 'custom_1.webp'), 'utf8'), 'WEBP_DATA');
    } finally {
        if (prevDataRoot === undefined) delete process.env.PRTS_DATA_ROOT; else process.env.PRTS_DATA_ROOT = prevDataRoot;
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

