import { extension_settings } from '../../../../extensions.js';
import { closePopovers, scheduleSyncRailActiveStates, toggleNativeDrawer } from './shell-controls.js';

export function collectTavernHelperItems() {
    const scripts = [];
    const thScripts = extension_settings?.tavern_helper?.script?.scripts;
    if (Array.isArray(thScripts)) {
        for (const s of thScripts) {
            if (s && s.enabled) scripts.push({ id: s.id, name: s.name || '未命名脚本' });
        }
    }

    const qrActions = [];
    document.querySelectorAll('#qr--bar .qr--button, #qr--bar button').forEach((el) => {
        const label = (el.textContent || '').trim();
        if (label) qrActions.push({ label, el, title: el.getAttribute('title') || '' });
    });

    const menuActions = [];
    const seen = new Set();
    const skipIds = new Set([
        'manageAttachments', 'attachFile', 'sd_gen', 'send_picture',
        'show_gallery_wand_button', 'ttsExtensionMenuItem', 'ttsExtensionNarrateAll',
        'token_counter', 'translate_chat', 'translate_input_message',
    ]);
    document.querySelectorAll('#extensionsMenu .list-group-item').forEach((el) => {
        if (skipIds.has(el.id)) return;
        const label = (el.textContent || '').trim().replace(/\s+/g, ' ');
        if (!label || seen.has(label)) return;
        seen.add(label);
        menuActions.push({ label, el });
    });

    return { scripts, qrActions, menuActions };
}

export function openTavernHelperSettings() {
    const extBlock = document.getElementById('rm_extensions_block');
    if (extBlock && extBlock.classList.contains('closedDrawer')) {
        toggleNativeDrawer('extensions-settings-button');
    }
    setTimeout(() => {
        const th = document.getElementById('tavern_helper');
        if (!th) return;
        const content = th.querySelector('.inline-drawer-content');
        const toggle = th.querySelector('.inline-drawer-toggle');
        if (content && toggle && getComputedStyle(content).display === 'none') toggle.click();
        th.scrollIntoView({ behavior: 'auto', block: 'start' });
    }, 100);
}

/** Lazily mounts the Tavern Helper popover only on first open. */
export function ensureHelperPopover() {
    let hp = document.getElementById('ak-helper-popover');
    if (hp) return hp;
    hp = document.createElement('div');
    hp.id = 'ak-helper-popover';
    hp.innerHTML = `
        <div class="ak-hp-head">
            <div>
                <div class="ak-hp-title">酒馆助手 · 拓展收纳台</div>
                <div class="ak-hp-sub">TAVERN HELPER // UNIFIED DOCK</div>
            </div>
            <button type="button" class="ak-we-push-btn" id="ak-hp-open-main" title="打开酒馆助手主设置">
                <i class="fa-solid fa-gear"></i>
            </button>
        </div>
        <div class="ak-hp-body">
            <div>
                <div class="ak-hp-group-label">快捷触发栏（原底部脚本按键）</div>
                <div class="ak-hp-list" id="ak-hp-qr-list"></div>
            </div>
            <div>
                <div class="ak-hp-group-label">拓展工具面板（控制台 / 数据库 / 变量）</div>
                <div class="ak-hp-list" id="ak-hp-menu-list"></div>
            </div>
            <div>
                <div class="ak-hp-group-label">已开启全局脚本</div>
                <div class="ak-hp-list" id="ak-hp-script-list"></div>
            </div>
        </div>
    `;
    document.body.appendChild(hp);
    hp.querySelector('#ak-hp-open-main')?.addEventListener('click', () => {
        closePopovers();
        openTavernHelperSettings();
    });
    return hp;
}

export function renderHelperPopover(forceRebuild = false) {
    const { scripts, qrActions, menuActions } = collectTavernHelperItems();

    const badge = document.getElementById('ak-helper-badge');
    const totalCount = qrActions.length + menuActions.length;
    if (badge) {
        const nextText = String(totalCount);
        if (badge.textContent !== nextText) badge.textContent = nextText;
        badge.classList.toggle('has-count', totalCount > 0);
    }

    const pop = document.getElementById('ak-helper-popover');
    if (!pop) return;
    if (!pop.classList.contains('is-open') && !forceRebuild) return;

    const qrWrap = pop.querySelector('#ak-hp-qr-list');
    const menuWrap = pop.querySelector('#ak-hp-menu-list');
    const scriptWrap = pop.querySelector('#ak-hp-script-list');

    if (qrWrap) {
        qrWrap.innerHTML = '';
        if (qrActions.length === 0) {
            qrWrap.innerHTML = '<div class="ak-hp-empty">当前对话暂无快捷脚本按钮</div>';
        } else {
            for (const act of qrActions) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'ak-hp-btn';
                btn.title = act.title;
                btn.innerHTML = '<span></span><small>触发</small>';
                btn.querySelector('span').textContent = act.label;
                btn.addEventListener('click', () => { closePopovers(); act.el.click(); });
                qrWrap.appendChild(btn);
            }
        }
    }

    if (menuWrap) {
        menuWrap.innerHTML = '';
        if (menuActions.length === 0) {
            menuWrap.innerHTML = '<div class="ak-hp-empty">暂无扩展工具项</div>';
        } else {
            for (const act of menuActions) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'ak-hp-btn';
                btn.innerHTML = '<span></span><small>打开</small>';
                btn.querySelector('span').textContent = act.label;
                btn.addEventListener('click', () => { closePopovers(); act.el.click(); });
                menuWrap.appendChild(btn);
            }
        }
    }

    if (scriptWrap) {
        scriptWrap.innerHTML = '';
        if (scripts.length === 0) {
            scriptWrap.innerHTML = '<div class="ak-hp-empty">未检测到已启用的酒馆助手全局脚本</div>';
        } else {
            for (const s of scripts) {
                const row = document.createElement('div');
                row.className = 'ak-hp-btn';
                row.style.cursor = 'default';
                row.innerHTML = '<span></span><small>已启用</small>';
                row.querySelector('span').textContent = s.name;
                scriptWrap.appendChild(row);
            }
        }
    }
}

export function openHelperPopover() {
    const pop = ensureHelperPopover();
    const wasOpen = pop.classList.contains('is-open');
    closePopovers();
    if (!wasOpen) {
        pop.classList.add('is-open');
        renderHelperPopover(true);
        scheduleSyncRailActiveStates();
    }
}
