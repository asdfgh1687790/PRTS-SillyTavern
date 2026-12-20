const byId = id => document.getElementById(id);
const ui = Object.fromEntries([
    'page-title', 'logout', 'login-panel', 'login-form', 'token', 'login-button',
    'network-status', 'retry', 'room-panel', 'round-status', 'setting', 'players',
    'self-name', 'character', 'secret', 'knowledge', 'history', 'action-form',
    'action-fields', 'submit-action', 'participation-status', 'submission-status',
    'action-feedback', 'dialogue', 'action', 'thought', 'whisper-to', 'whisper',
].map(id => [id, byId(id)]));
const storageKey = 'lan-rp.player.token';
const statusNames = { collecting: '收集行动中', running: '主持处理中', failed: '本轮处理失败', paused: '房间已暂停' };
const stageNames = { preprocess: '前置处理', main: '主要剧情', postprocess: '后置处理' };
let token = '';
let state = null;
let renderedVersion;
let restored = false;
let session = 0;
let timer;
let pollTask = null;
let sending = false;
let controller = null;
let pendingOperation = null;
let storageAvailable = true;

class ApiError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

function network(message, error = false) {
    ui['network-status'].textContent = message;
    ui['network-status'].classList.toggle('error', error);
    ui.retry.hidden = !error || !token;
}

function newOperationId() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    // getRandomValues also works on a LAN HTTP origin without a secure context.
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function request(path, body) {
    const currentController = new AbortController();
    controller = currentController;
    const timeout = setTimeout(() => currentController.abort(), 15000);
    try {
        const headers = { Authorization: `Bearer ${token}` };
        if (body) headers['Content-Type'] = 'application/json';
        const response = await fetch(path, {
            method: body ? 'POST' : 'GET', headers,
            body: body ? JSON.stringify(body) : undefined,
            cache: 'no-store', credentials: 'omit', redirect: 'error',
            signal: currentController.signal,
        });
        if (response.status === 401) throw new ApiError('凭据已过期或无效，请重新输入房主提供的凭据。', 401);
        let data;
        try { data = await response.json(); } catch {
            throw new ApiError('服务器返回了无法读取的响应。', response.status);
        }
        if (!response.ok) throw new ApiError(typeof data?.error === 'string' ? data.error : '请求失败，请重试。', response.status);
        if (!data?.room?.current || !data.self || !Array.isArray(data.room.players) || !Array.isArray(data.history)) {
            throw new ApiError('房间状态格式不完整，请重试连接。', response.status);
        }
        return data;
    } finally {
        clearTimeout(timeout);
        if (controller === currentController) controller = null;
    }
}

function active() {
    return state?.room.players.find(player => player.id === state.self.id)?.active === true;
}

function controls() {
    ui['action-fields'].disabled = sending || !active();
    ui['submit-action'].textContent = sending ? '正在提交…' :
        state?.room.current.status === 'collecting' ? '提交本轮行动' : '预提交下一轮行动';
    ui.retry.disabled = sending || !!pollTask;
}

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}

function renderHistory(history) {
    const fragment = document.createDocumentFragment();
    if (!history.length) fragment.append(element('p', '等待第一轮剧情', 'muted'));
    for (const round of history) {
        const article = element('article', undefined, 'round');
        article.append(element('h3', `第 ${round.number} 轮`));
        for (const [key, label, className, empty] of [
            ['public', '公开剧情', 'story-block', '本轮暂无公开剧情。'],
            ['private', '个人剧情 · 仅自己可见', 'story-block personal', '本轮暂无个人剧情。'],
        ]) {
            const section = element('section', undefined, className);
            section.setAttribute('aria-label', label);
            section.append(element('span', label, `badge ${key === 'public' ? 'public-badge' : 'private-badge'}`));
            section.append(element('div', round[key] || empty, 'prose'));
            article.append(section);
        }
        fragment.append(article);
    }
    ui.history.replaceChildren(fragment);
}

function acceptState(next) {
    state = next;
    if (restored && renderedVersion === next.room.version) return;
    const { room, self, submission, queued } = next;
    ui['page-title'].textContent = room.title || '局域网 RP 房间';
    ui['room-panel'].hidden = false;
    ui['round-status'].textContent = `第 ${room.current.number} 轮 · ${statusNames[room.current.status] || '等待房主'} · ${stageNames[room.current.stage] || '等待处理'}`;
    ui.setting.textContent = room.setting || '房主尚未填写初始设定。';
    ui['self-name'].textContent = self.name;
    for (const field of ['character', 'secret', 'knowledge']) ui[field].textContent = self[field] || '暂无';
    const members = document.createDocumentFragment();
    for (const player of room.players) {
        const label = !player.active ? '暂停参与' : player.submitted ? '已提交' : '未提交';
        members.append(element('li', `${player.name}${player.id === self.id ? '（我）' : ''} · ${label}`));
    }
    ui.players.replaceChildren(members);
    const selection = ui['whisper-to'].value;
    const recipients = document.createDocumentFragment();
    const empty = element('option', '不发送密语');
    empty.value = '';
    recipients.append(empty);
    for (const player of room.players.filter(player => player.id !== self.id)) {
        const option = element('option', player.name);
        option.value = player.id;
        recipients.append(option);
    }
    ui['whisper-to'].replaceChildren(recipients);
    ui['whisper-to'].value = Array.from(ui['whisper-to'].options).some(option => option.value === selection) ? selection : '';
    // Restore only once: polling and POST responses must never replace a draft.
    if (!restored && submission) {
        for (const field of ['dialogue', 'action', 'thought', 'whisper']) ui[field].value = submission[field] || '';
        ui['whisper-to'].value = submission.whisperTo || '';
    }
    ui['participation-status'].textContent = active() ? '' : '你已暂停参与，暂时无法提交行动；请联系房主恢复参与。';
    const submitted = room.players.find(player => player.id === self.id)?.submitted;
    ui['submission-status'].textContent = queued ? '已预提交下一轮行动；修改后可以再次提交。' :
        submitted || submission ? '本轮已有提交；修改后可以再次提交。' : '尚未提交行动。';
    renderHistory(next.history);
    renderedVersion = room.version;
    restored = true;
    controls();
}

function schedulePoll() {
    clearTimeout(timer);
    if (token && !sending) timer = setTimeout(poll, document.hidden ? 10000 : 1800);
}

function poll() {
    if (!token || sending) return Promise.resolve();
    if (pollTask) return pollTask;
    clearTimeout(timer);
    const epoch = session;
    const task = (async () => {
        try {
            const next = await request('/api/state');
            if (epoch !== session) return;
            acceptState(next);
            network(storageAvailable ? '已连接 · 房间状态自动同步' : '已连接 · 会话存储不可用，刷新后需重新输入凭据。');
        } catch (error) {
            if (epoch !== session) return;
            if (error.status === 401) return leave(error.message);
            network(error instanceof ApiError ? error.message : '连接中断或请求超时，正在自动重试；已显示的剧情会保留。', true);
        } finally {
            if (epoch === session) {
                pollTask = null;
                controls();
                schedulePoll();
            }
        }
    })();
    pollTask = task;
    controls();
    return task;
}

function leave(message = '已退出房间，个人凭据已清除。') {
    session += 1;
    clearTimeout(timer);
    controller?.abort();
    controller = null;
    token = '';
    try { sessionStorage.removeItem(storageKey); } catch { /* No persistent credential was available. */ }
    state = null;
    restored = false;
    renderedVersion = undefined;
    pollTask = null;
    sending = false;
    pendingOperation = null;
    ui['action-form'].reset();
    ui['login-form'].reset();
    ui['action-feedback'].textContent = '';
    ui['room-panel'].hidden = true;
    ui['login-panel'].hidden = false;
    ui.logout.hidden = true;
    ui['page-title'].textContent = '进入房间';
    // Remove private content from the DOM as well as hiding the room.
    for (const field of ['self-name', 'character', 'secret', 'knowledge', 'setting', 'players', 'history', 'participation-status', 'submission-status', 'round-status']) {
        ui[field].replaceChildren();
    }
    ui['whisper-to'].replaceChildren(new Option('不发送密语', ''));
    controls();
    network(message, message.includes('过期'));
    ui.token.focus();
}

function enter(value) {
    token = value.trim();
    if (!token) return;
    session += 1;
    try { sessionStorage.setItem(storageKey, token); } catch { storageAvailable = false; }
    ui.token.value = '';
    ui['login-panel'].hidden = true;
    ui.logout.hidden = false;
    network('正在连接房间…');
    void poll();
}

ui['login-form'].addEventListener('submit', event => {
    event.preventDefault();
    enter(ui.token.value);
});
ui.logout.addEventListener('click', () => leave());
ui.retry.addEventListener('click', () => { void poll(); });
document.addEventListener('visibilitychange', () => {
    if (!token || sending) return;
    clearTimeout(timer);
    if (document.hidden) schedulePoll();
    else void poll();
});

function draft() {
    return {
        dialogue: ui.dialogue.value, action: ui.action.value, thought: ui.thought.value,
        whisperTo: ui['whisper-to'].value || '', whisper: ui.whisper.value,
    };
}

ui['action-form'].addEventListener('input', () => {
    pendingOperation = null;
    ui['action-feedback'].textContent = '修改尚未提交。';
    ui['action-feedback'].classList.remove('error');
});
ui['action-form'].addEventListener('change', () => { pendingOperation = null; });
ui['action-form'].addEventListener('submit', async event => {
    event.preventDefault();
    if (sending || !token || !active()) return;
    const epoch = session;
    const content = draft();
    sending = true;
    clearTimeout(timer);
    controls();
    ui['action-feedback'].classList.remove('error');
    ui['action-feedback'].textContent = '正在提交行动…';
    try {
        // Finish any GET first; all player requests have at most one fetch in flight.
        if (pollTask) await pollTask;
        if (epoch !== session) return;
        if (!active()) {
            ui['action-feedback'].textContent = '你已暂停参与，无法提交行动。';
            return;
        }
        if (!pendingOperation || pendingOperation.signature !== JSON.stringify(content)) {
            pendingOperation = {
                signature: JSON.stringify(content),
                body: { roundId: state.room.current.id, operationId: newOperationId(), ...content },
            };
        }
        const next = await request('/api/action', pendingOperation.body);
        if (epoch !== session) return;
        pendingOperation = null;
        acceptState(next);
        network('已连接 · 房间状态自动同步');
        ui['action-feedback'].textContent = next.queued ? '已成功预提交下一轮行动。修改后可再次提交。' : '本轮行动提交成功。修改后可再次提交。';
    } catch (error) {
        if (epoch !== session) return;
        if (error.status === 401) return leave(error.message);
        const message = error instanceof ApiError ? error.message : '网络中断或请求超时。';
        ui['action-feedback'].textContent = `${message} 提交结果尚未确认；保持内容不变再次提交，将复用同一个请求编号。`;
        ui['action-feedback'].classList.add('error');
        network('提交未确认，可重试连接并再次提交。已有剧情会保留。', true);
    } finally {
        if (epoch === session) {
            sending = false;
            controls();
            schedulePoll();
        }
    }
});

// Read invite credentials only from the fragment and immediately remove it.
const fragment = new URLSearchParams(location.hash.slice(1));
const inviteToken = fragment.get('token');
if (location.hash) history.replaceState(null, '', `${location.pathname}${location.search}`);
let savedToken = '';
try { savedToken = sessionStorage.getItem(storageKey) || ''; } catch { storageAvailable = false; }
if (inviteToken || savedToken) enter(inviteToken || savedToken);
