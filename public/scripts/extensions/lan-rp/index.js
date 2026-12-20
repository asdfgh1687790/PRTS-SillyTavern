import { isGenerating } from '../../../script.js';
import { extension_settings, getContext, renderExtensionTemplateAsync } from '../../extensions.js';
import { mainPrompt, parseObject, postprocessPrompt, preprocessPrompt } from './prompts.js';

const BASE = '/api/plugins/lan-rp';
const STAGES = { preprocess: '整理行动', main: '推进剧情', postprocess: '整理个人视角' };
const STATUSES = { collecting: '等待行动', running: '处理中', paused: '已暂停', failed: '阶段失败' };
const workerId = crypto.randomUUID();
let root;
let selectedRoom = null;
let listener = null;
let busy = false;
let syncing = false;
let cancelled = false;
let ownMain = false;
let roomList = [];
let lastVersion = -1;
let activeTask = null;
let apiAvailable = false;
const invites = new Map();
const savedDisabled = new Map();

const el = id => root.querySelector(`#lan-rp-${id}`);

function notice(message, error = false) {
    el('notice').textContent = message;
    el('notice').dataset.error = String(error);
}

async function request(path, body) {
    const response = await fetch(`${BASE}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: getContext().getRequestHeaders(),
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(data.error || (response.status === 404
            ? '多人 RP 服务未加载。请确认 enableServerPlugins: true 并重启酒馆。'
            : `房间请求失败（${response.status}）`));
    }
    return data;
}

function binding() {
    const context = getContext();
    const character = context.characters?.[context.characterId];
    return { characterId: String(character?.avatar ?? context.characterId ?? ''), chatId: String(context.getCurrentChatId() ?? '') };
}

function matchesChat(room) {
    const context = getContext();
    const current = binding();
    return !context.groupId && current.characterId !== '' && current.chatId !== ''
        && current.characterId === String(room.chat.characterId) && current.chatId === String(room.chat.chatId);
}

function rememberRoom(id) {
    extension_settings.lanRp = { ...extension_settings.lanRp, roomId: id };
    getContext().saveSettingsDebounced();
}

function setLocked(locked) {
    if (locked) {
        for (const id of ['send_textarea', 'send_but']) {
            const node = document.getElementById(id);
            if (!node) continue;
            if (!savedDisabled.has(node)) savedDisabled.set(node, node.disabled);
            node.disabled = true;
        }
        getContext().deactivateSendButtons();
    } else {
        for (const [node, disabled] of savedDisabled) node.disabled = disabled;
        savedDisabled.clear();
        if (!isGenerating()) getContext().activateSendButtons();
    }
}

function addPlayerDraft(name = '') {
    const list = el('player-drafts');
    if (list.children.length >= 12) return;
    const row = document.createElement('div');
    row.className = 'lan-rp-player';
    for (const [field, title, placeholder] of [
        ['name', '玩家名称', '例如：A'],
        ['character', '角色资料', '身份、外貌、能力与共同可知背景'],
        ['secret', '个人初始秘密', '只给此玩家与房主看的资料'],
    ]) {
        const label = document.createElement('label');
        label.textContent = title;
        const input = document.createElement(field === 'name' ? 'input' : 'textarea');
        input.dataset.field = field;
        input.className = 'text_pole';
        input.placeholder = placeholder;
        input.maxLength = field === 'name' ? 80 : 6000;
        if (field === 'name') input.value = name;
        else input.rows = 2;
        label.append(input);
        row.append(label);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'menu_button';
    remove.textContent = '移除此玩家';
    remove.addEventListener('click', () => row.remove());
    row.append(remove);
    list.append(row);
}

function renderInvites() {
    const list = el('invite-list');
    list.replaceChildren();
    for (const invite of invites.values()) {
        const row = document.createElement('div');
        row.className = 'lan-rp-invite';
        const label = document.createElement('label');
        label.textContent = `${invite.name} 的入房链接`;
        const input = document.createElement('input');
        input.className = 'text_pole';
        input.readOnly = true;
        input.value = listener?.url ? `${listener.url.replace(/\/$/, '')}/#token=${encodeURIComponent(invite.token)}` : invite.token;
        input.addEventListener('focus', () => input.select());
        label.append(input);
        row.append(label);
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'menu_button';
        copy.textContent = '复制';
        copy.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(input.value);
                notice(`已复制 ${invite.name} 的入房链接，请单独发送。`);
            } catch {
                input.focus();
                input.select();
                notice('请手动复制已选中的入房链接。');
            }
        });
        row.append(copy);
        list.append(row);
    }
    el('invites').hidden = invites.size === 0;
}

function renderListener() {
    el('listener').textContent = listener?.url
        ? `玩家入口：${listener.url}（只在本机测试时可选 127.0.0.1）`
        : '玩家入口尚未开启；请选择局域网地址，端口默认 8001。';
    renderInvites();
}

function renderRoom(room) {
    selectedRoom = room;
    el('room').hidden = !room;
    if (!room) return;
    const current = room.current;
    el('room-status').textContent = `第 ${current.number} 轮 · ${STATUSES[current.status] || current.status}${current.status === 'running' ? ` · ${STAGES[current.stage]}` : ''}${current.error ? ` · ${current.error}` : ''}`;
    el('chat-hint').textContent = matchesChat(room)
        ? '当前聊天与房间绑定一致。房主页面将自动处理回合。'
        : '当前聊天与房间绑定不同，自动生成已跳过。请切回创建房间时的专用主持聊天。';
    el('start').disabled = current.status !== 'collecting' || !current.inputs.length;
    el('retry').disabled = current.status !== 'failed';
    el('resume').disabled = current.status !== 'paused';
    el('pause').disabled = current.status === 'paused';
    const members = el('members');
    members.replaceChildren();
    for (const player of room.players) {
        const row = document.createElement('div');
        row.className = 'lan-rp-member';
        const name = document.createElement('span');
        const submitted = current.inputs.some(input => input.playerId === player.id);
        name.textContent = `${player.name} · ${player.active ? submitted ? '已提交' : '待提交' : '暂停参与'} `;
        row.append(name);
        const rotate = document.createElement('button');
        rotate.type = 'button';
        rotate.className = 'menu_button';
        rotate.textContent = '重新生成凭据';
        rotate.addEventListener('click', () => safely(async () => {
            const data = await roomAction('rotateToken', { playerId: player.id });
            invites.set(player.id, { playerId: player.id, name: player.name, token: data.token });
            renderInvites();
            notice(`已撤销 ${player.name} 的旧凭据。请发送新链接。`);
        }));
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'menu_button';
        toggle.textContent = player.active ? '暂停参与' : '恢复参与';
        toggle.disabled = current.status !== 'collecting';
        toggle.addEventListener('click', () => safely(() => roomAction('setActive', { playerId: player.id, active: !player.active })));
        row.append(rotate, toggle);
        members.append(row);
    }
    el('host-log').textContent = [
        `世界摘要：\n${room.worldSummary || '尚无'}\n`,
        `本轮行动：\n${JSON.stringify(current.inputs, null, 2)}\n`,
        `行动整理：\n${current.prepared ? JSON.stringify(current.prepared, null, 2) : '尚无'}\n`,
        `本轮内部母稿：\n${current.draft || '尚无'}\n`,
        ...room.history.slice(-3).map(entry => `第 ${entry.number} 轮内部剧情：\n${entry.draft}`),
    ].join('\n');
    lastVersion = room.version;
}

async function refresh() {
    const status = await request('/status');
    apiAvailable = true;
    listener = status.listener;
    const addresses = el('address');
    const previous = addresses.value;
    addresses.replaceChildren();
    for (const item of status.interfaces) {
        const option = document.createElement('option');
        option.value = item.address;
        option.textContent = `${item.name} · ${item.address}`;
        addresses.append(option);
    }
    if (![...addresses.options].some(option => option.value === '127.0.0.1')) {
        const option = new Option('本机测试 · 127.0.0.1', '127.0.0.1');
        addresses.append(option);
    }
    if (previous && [...addresses.options].some(option => option.value === previous)) addresses.value = previous;
    if (listener) {
        addresses.value = listener.address;
        el('port').value = listener.port;
    }
    renderListener();
    const data = await request('/rooms');
    roomList = data.rooms;
    const selection = el('rooms');
    const oldId = selectedRoom?.id || extension_settings.lanRp?.roomId;
    selection.replaceChildren(new Option('选择一个房间', ''));
    for (const room of roomList) selection.append(new Option(room.title, room.id));
    if (roomList.some(room => room.id === oldId)) selection.value = oldId;
    if (selection.value) {
        const result = await request(`/rooms/${encodeURIComponent(selection.value)}`);
        renderRoom(result.room);
    } else {
        renderRoom(null);
    }
}

async function roomAction(action, extras = {}) {
    if (!selectedRoom) throw new Error('请先选择房间。');
    const data = await request(`/rooms/${selectedRoom.id}/action`, { action, ...extras });
    renderRoom(data.room);
    return data;
}

async function safely(callback) {
    try {
        await callback();
    } catch (error) {
        notice(error.message, true);
    }
}

function verifyTask(room, task) {
    if (cancelled || !matchesChat(room) || selectedRoom?.id !== room.id || activeTask?.leaseId !== task.leaseId) {
        throw new Error('房间、聊天或任务已变化，本阶段未提交。');
    }
}

async function processTask(room) {
    if (busy || syncing || isGenerating() || !matchesChat(room) || !el('auto').checked) return;
    busy = true;
    cancelled = false;
    let heartbeat;
    let task;
    try {
        const claimed = await request(`/rooms/${room.id}/claim`, { workerId });
        task = claimed.task;
        if (!task) return;
        room = claimed.room;
        activeTask = task;
        renderRoom(room);
        setLocked(true);
        notice(`第 ${room.current.number} 轮：${STAGES[task.stage]}…`);
        let heartbeatBusy = false;
        heartbeat = setInterval(async () => {
            if (heartbeatBusy || cancelled) return;
            heartbeatBusy = true;
            try {
                verifyTask(room, task);
                await request(`/rooms/${room.id}/heartbeat`, { workerId, leaseId: task.leaseId, roundId: task.roundId });
            } catch (error) {
                cancelled = true;
                getContext().stopGeneration();
                notice(`任务续约失败，已停止生成：${error.message}`, true);
            } finally {
                heartbeatBusy = false;
            }
        }, 20000);
        verifyTask(room, task);
        let result;
        const context = getContext();
        if (task.stage === 'preprocess') {
            result = parseObject(await context.generateRaw({ ...preprocessPrompt(room), trimNames: false }));
        } else if (task.stage === 'main') {
            ownMain = true;
            try {
                result = await context.generateQuietPrompt({ quietPrompt: mainPrompt(room), quietToLoud: false, skipWIAN: false });
            } finally {
                ownMain = false;
            }
        } else if (task.stage === 'postprocess') {
            result = parseObject(await context.generateRaw({ ...postprocessPrompt(room), trimNames: false }));
        } else {
            throw new Error('未知生成阶段。');
        }
        verifyTask(room, task);
        clearInterval(heartbeat);
        heartbeat = undefined;
        const finished = await request(`/rooms/${room.id}/result`, {
            workerId, leaseId: task.leaseId, roundId: task.roundId, stage: task.stage, result,
        });
        renderRoom(finished.room);
        notice(task.stage === 'postprocess' ? '本轮已保存并分别发送给玩家。' : `${STAGES[task.stage]}已保存，准备下一阶段。`);
    } catch (error) {
        if (task && !cancelled) {
            try {
                const failed = await request(`/rooms/${room.id}/fail`, {
                    workerId, leaseId: task.leaseId, roundId: task.roundId, error: error.message,
                });
                if (selectedRoom?.id === room.id) renderRoom(failed.room);
            } catch {
                // A paused, expired or already committed task cannot overwrite the room.
            }
        }
        notice(error.message, true);
    } finally {
        clearInterval(heartbeat);
        activeTask = null;
        ownMain = false;
        busy = false;
        setLocked(false);
    }
}

async function syncHistory(room) {
    if (syncing || busy || isGenerating() || !matchesChat(room)) return;
    const context = getContext();
    const pending = room.history.filter(entry => !context.chat.some(message => message.extra?.lan_rp?.roomId === room.id && message.extra.lan_rp.roundId === entry.id));
    if (!pending.length) return;
    syncing = true;
    setLocked(true);
    try {
        for (const entry of pending) {
            if (!matchesChat(room) || selectedRoom?.id !== room.id) throw new Error('聊天已切换，停止同步房主记录。');
            await context.saveReply({ type: 'normal', getMessage: entry.draft });
            if (!matchesChat(room) || selectedRoom?.id !== room.id) throw new Error('聊天已切换，停止同步。房间记录可在切回后补齐。');
            const message = context.chat.at(-1);
            message.extra ||= {};
            message.extra.lan_rp = { roomId: room.id, roundId: entry.id, number: entry.number };
            if (!matchesChat(room)) throw new Error('聊天已切换，房间记录已保存，请切回后补齐。');
            await context.saveChat();
        }
    } finally {
        syncing = false;
        setLocked(false);
    }
}

async function stopLocal(message) {
    if (!busy || !activeTask) return;
    cancelled = true;
    const task = activeTask;
    getContext().stopGeneration();
    try {
        const data = await request(`/rooms/${task.roomId}/action`, { action: 'pause' });
        if (selectedRoom?.id === task.roomId) renderRoom(data.room);
    } catch {
        // The lease will expire if the server is unreachable.
    }
    notice(message, true);
}

async function poll() {
    try {
        if (apiAvailable && selectedRoom && !busy && !syncing) {
            const id = selectedRoom.id;
            const data = await request(`/rooms/${id}`);
            if (selectedRoom?.id !== id) return;
            if (data.room.version !== lastVersion) renderRoom(data.room);
            if (matchesChat(data.room)) {
                await syncHistory(data.room);
                if (data.room.current.status === 'running') await processTask(data.room);
            }
        }
    } catch (error) {
        notice(`房间连接异常：${error.message}。连接恢复后将继续。`, true);
    } finally {
        setTimeout(poll, 1500);
    }
}

export async function init() {
    if (document.getElementById('lan-rp-settings')) return;
    const html = await renderExtensionTemplateAsync('lan-rp', 'settings');
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    container.insertAdjacentHTML('beforeend', html);
    root = document.getElementById('lan-rp-settings');
    addPlayerDraft('A');
    addPlayerDraft('B');
    el('add-player').addEventListener('click', () => addPlayerDraft());
    el('refresh').addEventListener('click', () => safely(async () => { await refresh(); notice('房间状态已刷新。'); }));
    el('listen').addEventListener('click', () => safely(async () => {
        const data = await request('/listener', { address: el('address').value, port: Number(el('port').value) });
        listener = data.listener;
        renderListener();
        notice('玩家入口已开启。把每位玩家的专属链接分别发送。');
    }));
    el('create').addEventListener('click', () => safely(async () => {
        const chat = binding();
        if (getContext().groupId || !chat.characterId || !chat.chatId) throw new Error('请先打开一个单角色的专用主持聊天。');
        if (roomList.some(room => String(room.chat.characterId) === chat.characterId && String(room.chat.chatId) === chat.chatId)) {
            throw new Error('当前聊天已绑定一个房间。请选择已有房间或为新房间创建新的主持聊天。');
        }
        const players = [...el('player-drafts').children].map(row => Object.fromEntries(
            [...row.querySelectorAll('[data-field]')].map(input => [input.dataset.field, input.value.trim()]),
        ));
        if (!players.length || players.some(player => !player.name)) throw new Error('至少添加一位玩家，并填写每人的名称。');
        const data = await request('/rooms', { title: el('title').value.trim(), setting: el('setting').value.trim(), chat, players });
        selectedRoom = data.room;
        rememberRoom(data.room.id);
        invites.clear();
        for (const invite of data.invites) invites.set(invite.playerId, invite);
        await refresh();
        renderInvites();
        notice('房间已创建。请先开启玩家入口，再单独发送各人的入房链接。');
    }));
    el('rooms').addEventListener('change', () => safely(async () => {
        await stopLocal('切换房间，原任务已暂停。');
        invites.clear();
        renderInvites();
        const id = el('rooms').value;
        rememberRoom(id);
        renderRoom(id ? (await request(`/rooms/${id}`)).room : null);
    }));
    for (const action of ['start', 'retry', 'resume']) {
        el(action).addEventListener('click', () => safely(() => roomAction(action)));
    }
    el('pause').addEventListener('click', () => safely(async () => {
        if (busy) await stopLocal('已停止当前生成并暂停回合。');
        else await roomAction('pause');
    }));
    el('sync').addEventListener('click', () => safely(async () => {
        if (!selectedRoom || !matchesChat(selectedRoom)) throw new Error('请切回房间绑定的主持聊天。');
        await syncHistory(selectedRoom);
        notice('房主记录已同步，已存在的回合不会重复追加。');
    }));
    el('clear-invites').addEventListener('click', () => {
        invites.clear();
        renderInvites();
    });
    el('auto').addEventListener('change', () => {
        if (!el('auto').checked) void stopLocal('自动处理已关闭，当前任务已暂停。');
    });
    const context = getContext();
    context.eventSource.on(context.eventTypes.CHAT_CHANGED, () => {
        if (busy) void stopLocal('主持聊天已切换，任务已暂停。');
        else if (selectedRoom) renderRoom(selectedRoom);
    });
    context.eventSource.on(context.eventTypes.GENERATION_STOPPED, () => {
        if (busy && !cancelled) void stopLocal('生成被停止，任务已暂停。');
    });
    context.eventSource.on(context.eventTypes.GENERATION_STARTED, () => {
        if (busy && !ownMain && !cancelled) void stopLocal('检测到其他生成任务，多人回合已暂停。');
    });
    document.addEventListener('click', event => {
        if ((busy || syncing) && event.target instanceof Element && event.target.closest('#send_but, .swipe_left, .swipe_right')) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, true);
    document.addEventListener('keydown', event => {
        if ((busy || syncing) && event.target?.id === 'send_textarea' && event.key === 'Enter') {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, true);
    window.addEventListener('beforeunload', () => {
        if (busy) cancelled = true;
    });
    await safely(async () => { await refresh(); notice('多人 RP 已就绪。'); });
    setTimeout(poll, 1500);
}
