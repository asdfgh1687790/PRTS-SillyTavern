import { WE_API, getAuthHeadersJson, isMobileViewport } from './constants.js';
import { applyNativePerformanceTuning, getSettings, saveSettings, syncControls } from './settings.js';
import { closeAllDrawers, closePopovers, scheduleSyncRailActiveStates } from './shell-controls.js';

let weLibrary = { available: false, activeId: null, items: [] };

export function getSelectedWeItem() {
    const cfg = getSettings();
    if (!weLibrary.available || !Array.isArray(weLibrary.items) || weLibrary.items.length === 0) {
        return null;
    }
    return weLibrary.items.find(i => i.id === cfg.weWallpaperId)
        || weLibrary.items.find(i => i.id === weLibrary.activeId)
        || weLibrary.items[0];
}

export function applyWallpaperMedia() {
    const stage = document.getElementById('ak-full-bg');
    const imgEl = document.getElementById('ak-full-bg-img');
    const vidEl = document.getElementById('ak-full-bg-video');
    const badgeEl = document.getElementById('ak-bar-we-badge');
    if (!stage || !imgEl || !vidEl) return;

    const cfg = getSettings();
    const item = getSelectedWeItem();

    if (!item) {
        stage.dataset.media = 'image';
        if (vidEl.getAttribute('src')) {
            vidEl.pause();
            vidEl.removeAttribute('src');
            vidEl.load();
        }
        const fallback = isMobileViewport() ? '/arknights-ita/pixiv/dusk_card.webp' : '/arknights-ita/pixiv/dusk_bg.webp';
        if (imgEl.getAttribute('src') !== fallback) imgEl.setAttribute('src', fallback);
        if (badgeEl) badgeEl.textContent = '小红车未连（点击检查）';
        return;
    }

    const useVideo = item.kind === 'video' && Boolean(cfg.weVideoPlay) && !(isMobileViewport() && cfg.lowSpec);
    if (useVideo) {
        stage.dataset.media = 'video';
        vidEl.muted = true;
        vidEl.loop = true;
        vidEl.playsInline = true;
        if (vidEl.getAttribute('src') !== item.mediaUrl) {
            vidEl.poster = item.previewUrl || '';
            vidEl.src = item.mediaUrl;
            vidEl.oncanplay = () => {
                if (!document.hidden && getSettings().weVideoPlay) {
                    vidEl.play().catch(() => {});
                }
            };
            vidEl.load();
        }
        if (!document.hidden) {
            vidEl.play().catch(() => {});
        }
        if (badgeEl) badgeEl.textContent = `▶ 小红车 · ${item.title}`;
    } else {
        stage.dataset.media = 'image';
        if (vidEl.getAttribute('src')) {
            vidEl.pause();
            vidEl.removeAttribute('src');
            vidEl.load();
        }
        const targetUrl = item.posterUrl || item.mediaUrl || item.previewUrl;
        if (targetUrl && imgEl.getAttribute('src') !== targetUrl) {
            imgEl.setAttribute('src', targetUrl);
        }
        if (badgeEl) badgeEl.textContent = `4K 小红车 · ${item.title}`;
    }

    const railIcon = document.getElementById('ak-rail-avatar');
    if (railIcon) {
        let iconUrl = '/arknights-ita/assets/dusk_icon.webp';
        if (/空弦|archetto/i.test(item.title)) iconUrl = '/arknights-ita/assets/archetto_icon.webp';
        else if (/克洛丝|kroos/i.test(item.title)) iconUrl = '/arknights-ita/assets/kroos_icon.webp';
        else if (item.previewUrl) iconUrl = item.previewUrl;
        if (railIcon.getAttribute('src') !== iconUrl) railIcon.setAttribute('src', iconUrl);
    }
}

export function updateWeStatusUI() {
    const statusEl = document.getElementById('ak-we-status');
    const weCountBadge = document.getElementById('ak-we-badge');
    if (weCountBadge) {
        weCountBadge.textContent = weLibrary.available ? String(weLibrary.items.length) : '';
        weCountBadge.classList.toggle('has-count', Boolean(weLibrary.available && weLibrary.items.length > 0));
    }
    if (!statusEl) return;
    if (!weLibrary.available) {
        statusEl.textContent = `小红车状态：${weLibrary.error || '未检测到'}`;
        return;
    }
    const cur = getSelectedWeItem();
    const akCount = weLibrary.items.filter(x => x.isArknights).length;
    statusEl.textContent = `已直连小红车 · 共 ${weLibrary.items.length} 个壁纸（明日方舟 ${akCount} 个）· 当前：${cur ? cur.title : '无'}`;
}

export async function pushWallpaperToDesktop(id) {
    try {
        await fetch(`${WE_API}/apply-desktop`, {
            method: 'POST',
            headers: getAuthHeadersJson(),
            body: JSON.stringify({ id }),
        });
        setTimeout(() => fetchWallpaperLibrary(false), 900);
    } catch {
        // ignore
    }
}

export async function fetchWallpaperLibrary(syncDesktop = false) {
    try {
        const url = syncDesktop ? `${WE_API}/library?refresh=1` : `${WE_API}/library`;
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        weLibrary = data && typeof data === 'object' ? data : { available: false, items: [] };

        const cfg = getSettings();
        if (weLibrary.available) {
            if (syncDesktop && weLibrary.activeId) {
                cfg.weWallpaperId = weLibrary.activeId;
                saveSettings();
            } else if (!cfg.weWallpaperId || !weLibrary.items.some(i => i.id === cfg.weWallpaperId)) {
                cfg.weWallpaperId = weLibrary.activeId || weLibrary.items[0]?.id || '';
            }
        }
    } catch {
        weLibrary = { available: false, error: '小红车桥接未加载（需重启酒馆服务端一次）', items: [] };
    }
    applyWallpaperMedia();
    renderWePopover();
    updateWeStatusUI();
}

/** Lazily mounts the Wallpaper Engine picker popover only when first opened. */
export function ensureWePopover() {
    let wePop = document.getElementById('ak-we-popover');
    if (wePop) return wePop;
    wePop = document.createElement('div');
    wePop.id = 'ak-we-popover';
    wePop.innerHTML = `
        <div class="ak-we-head">
            <div class="ak-we-head-row">
                <div>
                    <div class="ak-we-title">小红车直连 · 本地 4K / MP4 壁纸库</div>
                    <div class="ak-we-sub" id="ak-we-sub">WALLPAPER ENGINE BRIDGE</div>
                </div>
            </div>
            <div class="ak-we-toolbar">
                <button type="button" class="ak-we-tool-btn" id="ak-we-sync-btn" title="读取桌面小红车当前正在播放的壁纸">
                    <i class="fa-solid fa-rotate"></i><span>同步桌面壁纸</span>
                </button>
                <button type="button" class="ak-we-tool-btn" id="ak-we-filter-ak" title="只看明日方舟壁纸 / 显示全部壁纸">
                    <i class="fa-solid fa-filter"></i><span>只看明日方舟</span>
                </button>
                <button type="button" class="ak-we-tool-btn" id="ak-we-toggle-vid" title="切换 MP4 动态播放或低配静帧模式">
                    <i class="fa-solid fa-film"></i><span>MP4动态: 开</span>
                </button>
            </div>
        </div>
        <div class="ak-we-grid" id="ak-we-grid"></div>
    `;
    document.body.appendChild(wePop);

    wePop.querySelector('#ak-we-sync-btn')?.addEventListener('click', () => void fetchWallpaperLibrary(true));
    wePop.querySelector('#ak-we-filter-ak')?.addEventListener('click', () => {
        const cfg = getSettings();
        cfg.weFilterArknights = !cfg.weFilterArknights;
        renderWePopover();
        saveSettings();
    });
    wePop.querySelector('#ak-we-toggle-vid')?.addEventListener('click', () => {
        const cfg = getSettings();
        cfg.weVideoPlay = !cfg.weVideoPlay;
        applyWallpaperMedia();
        renderWePopover();
        syncControls();
        applyNativePerformanceTuning(cfg);
        saveSettings();
    });
    return wePop;
}

export function renderWePopover() {
    const pop = document.getElementById('ak-we-popover');
    if (!pop || !pop.classList.contains('is-open')) return;
    const grid = pop.querySelector('#ak-we-grid');
    const sub = pop.querySelector('#ak-we-sub');
    const akBtn = pop.querySelector('#ak-we-filter-ak');
    const vidBtn = pop.querySelector('#ak-we-toggle-vid');
    if (!grid) return;

    const cfg = getSettings();
    akBtn?.classList.toggle('is-active', Boolean(cfg.weFilterArknights));
    vidBtn?.classList.toggle('is-active', Boolean(cfg.weVideoPlay));
    if (vidBtn) vidBtn.innerHTML = cfg.weVideoPlay
        ? '<i class="fa-solid fa-film"></i><span>MP4动态: 开</span>'
        : '<i class="fa-solid fa-pause"></i><span>MP4动态: 静帧省电</span>';

    if (!weLibrary.available) {
        if (sub) sub.textContent = 'BRIDGE OFFLINE';
        grid.innerHTML = `<div class="ak-hp-empty" style="grid-column:1/-1;padding:12px;">${weLibrary.error || '未检测到本地小红车工坊目录，请重启酒馆服务端后重试。'}</div>`;
        return;
    }

    const list = cfg.weFilterArknights
        ? weLibrary.items.filter(x => x.isArknights || x.isActive)
        : weLibrary.items;

    if (sub) {
        sub.textContent = `WORKSHOP // ${list.length} / ${weLibrary.items.length} ITEMS`;
    }

    grid.innerHTML = '';
    const frag = document.createDocumentFragment();
    for (const item of list) {
        const card = document.createElement('div');
        card.className = 'ak-we-card';
        if (item.id === cfg.weWallpaperId) card.classList.add('is-selected');

        const kindLabel = item.kind === 'video' ? 'MP4 动态' : '4K 场景';
        card.innerHTML = `
            <div class="ak-we-thumb-wrap">
                <img decoding="async" loading="lazy" src="${item.previewUrl || item.posterUrl}" alt="">
                <span class="ak-we-pill ${item.kind === 'video' ? 'is-video' : ''}">${kindLabel}</span>
                ${item.isActive ? '<span class="ak-we-pill-desktop">桌面正在放</span>' : ''}
            </div>
            <div class="ak-we-card-foot">
                <span class="ak-we-card-name"></span>
                <button type="button" class="ak-we-push-btn" title="同步切换桌面小红车也放这一张">
                    <i class="fa-solid fa-desktop"></i>
                </button>
            </div>
        `;
        card.querySelector('.ak-we-card-name').textContent = item.title;
        card.querySelector('.ak-we-card-name').title = item.title;

        card.addEventListener('click', (e) => {
            if (e.target instanceof Element && e.target.closest('.ak-we-push-btn')) {
                e.stopPropagation();
                void pushWallpaperToDesktop(item.id);
                return;
            }
            cfg.weWallpaperId = item.id;
            applyWallpaperMedia();
            renderWePopover();
            updateWeStatusUI();
            saveSettings();
        });
        frag.appendChild(card);
    }
    grid.appendChild(frag);
}

export function openWePopover() {
    const pop = ensureWePopover();
    const wasOpen = pop.classList.contains('is-open');
    closePopovers();
    if (!wasOpen) {
        closeAllDrawers();
        pop.classList.add('is-open');
        renderWePopover();
        scheduleSyncRailActiveStates();
    }
}
