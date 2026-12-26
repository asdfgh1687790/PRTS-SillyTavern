import { WE_API, getAuthHeadersJson, isMobileViewport } from './constants.js';
import { applyNativePerformanceTuning, getSettings, saveSettings, syncControls } from './settings.js';
import { closeAllDrawers, closePopovers, scheduleSyncRailActiveStates } from './shell-controls.js';

export const SOLID_BG_ID = '__none__';

let weLibrary = {
    available: true,
    hasWorkshop: false,
    isAndroid: false,
    activeId: null,
    items: [],
};
let uploadBusy = false;

function isPortraitViewport() {
    return window.innerHeight > window.innerWidth;
}

function getEffectiveItems() {
    return Array.isArray(weLibrary.items) ? weLibrary.items : [];
}

export function getSelectedWeItem() {
    const cfg = getSettings();
    if (cfg.weWallpaperId === SOLID_BG_ID) return null;
    const items = getEffectiveItems();
    if (items.length === 0) return null;
    if (cfg.weWallpaperId) {
        const hit = items.find((i) => i.id === cfg.weWallpaperId);
        if (hit) return hit;
    }
    if (weLibrary.activeId) {
        const activeHit = items.find((i) => i.id === weLibrary.activeId);
        if (activeHit) return activeHit;
    }
    return items[0] || null;
}

function resolveBgObjectPosition(cfg) {
    const focus = cfg.bgFocus || 'auto';
    if (focus === 'top') return '50% 18%';
    if (focus === 'center') return '50% 50%';
    if (focus === 'bottom') return '50% 82%';
    return isPortraitViewport() ? '50% 22%' : '50% 50%';
}

function syncRailWallpaperLabel() {
    const railBtn = document.getElementById('ak-rail-we');
    if (!railBtn) return;
    const useCustomLabel = weLibrary.isAndroid || !weLibrary.hasWorkshop;
    const span = railBtn.querySelector('span:not(.ak-rail-badge)');
    const icon = railBtn.querySelector('i');
    if (span) span.textContent = useCustomLabel ? '背景' : '小红车';
    if (icon) {
        icon.className = useCustomLabel ? 'fa-solid fa-image' : 'fa-solid fa-car-side';
    }
    railBtn.title = useCustomLabel
        ? '自定义背景图（相册上传 / 纯色护眼 / 焦点定位）'
        : '自定义背景 & 小红车（Wallpaper Engine）本地 4K / MP4 壁纸库';
}

export function applyWallpaperMedia() {
    const stage = document.getElementById('ak-full-bg');
    const imgEl = document.getElementById('ak-full-bg-img');
    const vidEl = document.getElementById('ak-full-bg-video');
    const badgeEl = document.getElementById('ak-bar-we-badge');
    if (!stage || !imgEl || !vidEl) return;

    const cfg = getSettings();
    const item = getSelectedWeItem();
    const objPos = resolveBgObjectPosition(cfg);
    imgEl.style.objectPosition = objPos;
    vidEl.style.objectPosition = objPos;

    if (!item) {
        // Pure solid/minimal gradient backdrop (no forced character collage)
        stage.dataset.media = 'none';
        if (vidEl.getAttribute('src')) {
            vidEl.pause();
            vidEl.removeAttribute('src');
            vidEl.load();
        }
        if (imgEl.getAttribute('src')) {
            imgEl.removeAttribute('src');
        }
        if (badgeEl) {
            badgeEl.textContent = cfg.weWallpaperId === SOLID_BG_ID ? '纯色护眼背景' : '自定义背景（点此选图）';
        }
        syncRailWallpaperLabel();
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
        const targetUrl = isPortraitViewport()
            ? (item.portraitUrl || item.posterUrl || item.mediaUrl || item.previewUrl)
            : (item.landscapeUrl || item.posterUrl || item.mediaUrl || item.previewUrl);
        if (targetUrl && imgEl.getAttribute('src') !== targetUrl) {
            imgEl.setAttribute('src', targetUrl);
        }
        if (badgeEl) {
            const prefix = item.source === 'custom' ? '自定义背景' : '4K 小红车';
            badgeEl.textContent = `${prefix} · ${item.title}`;
        }
    }

    syncRailWallpaperLabel();
}

export function updateWeStatusUI() {
    const statusEl = document.getElementById('ak-we-status');
    const weCountBadge = document.getElementById('ak-we-badge');
    const items = getEffectiveItems();
    if (weCountBadge) {
        weCountBadge.textContent = items.length > 0 ? String(items.length) : '';
        weCountBadge.classList.toggle('has-count', items.length > 0);
    }
    syncRailWallpaperLabel();
    if (!statusEl) return;
    const cur = getSelectedWeItem();
    const customCount = items.filter((x) => x.source === 'custom').length;
    if (!weLibrary.hasWorkshop) {
        statusEl.textContent = cur
            ? `自定义背景已就绪 · 相册背景 ${customCount} 张 · 当前：${cur.title}`
            : `当前为极简纯色背景（可随时从相册/本地上传自定义图片）`;
        return;
    }
    statusEl.textContent = `已直连小红车 (${items.length - customCount}) + 自定义背景 (${customCount}) · 当前：${cur ? cur.title : '纯色背景'}`;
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

async function uploadWallpaperFromFile(file) {
    if (!file || uploadBusy) return;
    if (file.size > 15 * 1024 * 1024) {
        window.toastr?.warning?.('图片太大（超过 15 MB），请换一张图片');
        return;
    }
    uploadBusy = true;
    renderWePopover();
    try {
        const dataUrl = await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result || ''));
            fr.onerror = () => reject(new Error('读取图片失败'));
            fr.readAsDataURL(file);
        });
        const res = await fetch(`${WE_API}/custom/upload`, {
            method: 'POST',
            headers: getAuthHeadersJson(),
            body: JSON.stringify({ dataUrl, filename: file.name || '自定义背景.jpg' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok || !data?.item) {
            throw new Error(data?.error || `HTTP ${res.status}`);
        }
        const cfg = getSettings();
        cfg.weWallpaperId = data.item.id;
        saveSettings();
        await fetchWallpaperLibrary(false);
        window.toastr?.success?.(`已设为当前背景并压缩缓存：${data.item.title}`);
    } catch (err) {
        window.toastr?.error?.(`上传自定义背景失败：${err?.message || err}`);
    } finally {
        uploadBusy = false;
        renderWePopover();
    }
}

async function deleteCustomWallpaperItem(item) {
    if (!item || item.source !== 'custom') return;
    try {
        const res = await fetch(`${WE_API}/custom/${encodeURIComponent(item.id)}`, {
            method: 'DELETE',
            headers: getAuthHeadersJson(),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        const cfg = getSettings();
        if (cfg.weWallpaperId === item.id) {
            cfg.weWallpaperId = SOLID_BG_ID;
            saveSettings();
        }
        await fetchWallpaperLibrary(false);
        window.toastr?.info?.(`已删除自定义背景：${item.title}`);
    } catch (err) {
        window.toastr?.error?.(`删除失败：${err?.message || err}`);
    }
}

export async function fetchWallpaperLibrary(syncDesktop = false) {
    try {
        const url = syncDesktop ? `${WE_API}/library?refresh=1` : `${WE_API}/library`;
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        weLibrary = data && typeof data === 'object'
            ? {
                available: true,
                hasWorkshop: Boolean(data.hasWorkshop),
                isAndroid: Boolean(data.isAndroid),
                activeId: data.activeId || null,
                items: Array.isArray(data.items) ? data.items : [],
                error: data.error || '',
            }
            : { available: true, hasWorkshop: false, isAndroid: false, activeId: null, items: [] };

        const cfg = getSettings();
        if (cfg.weWallpaperId !== SOLID_BG_ID) {
            if (weLibrary.hasWorkshop && syncDesktop && weLibrary.activeId) {
                cfg.weWallpaperId = weLibrary.activeId;
                saveSettings();
            } else if (cfg.weWallpaperId && !weLibrary.items.some((i) => i.id === cfg.weWallpaperId)) {
                cfg.weWallpaperId = weLibrary.activeId || weLibrary.items[0]?.id || SOLID_BG_ID;
            }
        }
    } catch {
        weLibrary = {
            available: true,
            hasWorkshop: false,
            isAndroid: Boolean(window.PrtsAndroidBridge),
            activeId: null,
            items: [],
            error: '',
        };
    }
    applyWallpaperMedia();
    renderWePopover();
    updateWeStatusUI();
}

/** Lazily mounts the Custom Background & Wallpaper Engine picker popover on first open. */
export function ensureWePopover() {
    let wePop = document.getElementById('ak-we-popover');
    if (wePop) return wePop;
    wePop = document.createElement('div');
    wePop.id = 'ak-we-popover';
    wePop.innerHTML = `
        <div class="ak-we-head">
            <div class="ak-we-head-row">
                <div>
                    <div class="ak-we-title" id="ak-we-title">自定义背景图</div>
                    <div class="ak-we-sub" id="ak-we-sub">CUSTOM BACKGROUND // LOCAL &amp; GALLERY</div>
                </div>
            </div>
            <div class="ak-we-toolbar">
                <button type="button" class="ak-we-tool-btn is-active" id="ak-we-upload-btn" title="从相册或本地选一张图片作为背景（自动压缩缓存，升级不丢）">
                    <i class="fa-solid fa-upload"></i><span>上传自定义背景</span>
                </button>
                <input id="ak-we-upload-input" type="file" accept="image/*" hidden>
                <button type="button" class="ak-we-tool-btn" id="ak-we-solid-btn" title="不使用背景图片，切换为极致省内存的纯色护眼底色">
                    <i class="fa-solid fa-ban"></i><span>纯色无图</span>
                </button>
                <button type="button" class="ak-we-tool-btn" id="ak-we-sync-btn" title="读取桌面小红车当前正在播放的壁纸">
                    <i class="fa-solid fa-rotate"></i><span>同步桌面</span>
                </button>
                <button type="button" class="ak-we-tool-btn" id="ak-we-filter-ak" title="只看明日方舟壁纸 / 显示全部壁纸">
                    <i class="fa-solid fa-filter"></i><span>明日方舟</span>
                </button>
                <button type="button" class="ak-we-tool-btn" id="ak-we-toggle-vid" title="切换 MP4 动态播放或低配静帧模式">
                    <i class="fa-solid fa-film"></i><span>MP4: 开</span>
                </button>
            </div>
            <div class="ak-we-focus-row">
                <span>构图焦点</span>
                <div class="ak-pop-seg">
                    <button type="button" data-we-focus="auto">智能</button>
                    <button type="button" data-we-focus="top">偏上(露脸)</button>
                    <button type="button" data-we-focus="center">居中</button>
                    <button type="button" data-we-focus="bottom">偏下</button>
                </div>
            </div>
        </div>
        <div class="ak-we-grid" id="ak-we-grid"></div>
    `;
    document.body.appendChild(wePop);

    const fileInput = wePop.querySelector('#ak-we-upload-input');
    wePop.querySelector('#ak-we-upload-btn')?.addEventListener('click', () => {
        if (uploadBusy) return;
        fileInput?.click();
    });
    fileInput?.addEventListener('change', (e) => {
        const f = e.target?.files?.[0];
        if (f) void uploadWallpaperFromFile(f);
        e.target.value = '';
    });
    wePop.querySelector('#ak-we-solid-btn')?.addEventListener('click', () => {
        const cfg = getSettings();
        cfg.weWallpaperId = SOLID_BG_ID;
        applyWallpaperMedia();
        renderWePopover();
        updateWeStatusUI();
        saveSettings();
        window.toastr?.info?.('已切换为极简纯色护眼背景');
    });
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
    wePop.querySelectorAll('[data-we-focus]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const cfg = getSettings();
            cfg.bgFocus = btn.dataset.weFocus || 'auto';
            applyWallpaperMedia();
            renderWePopover();
            saveSettings();
        });
    });
    return wePop;
}

export function renderWePopover() {
    const pop = document.getElementById('ak-we-popover');
    if (!pop || !pop.classList.contains('is-open')) return;
    const grid = pop.querySelector('#ak-we-grid');
    const titleEl = pop.querySelector('#ak-we-title');
    const sub = pop.querySelector('#ak-we-sub');
    const solidBtn = pop.querySelector('#ak-we-solid-btn');
    const syncBtn = pop.querySelector('#ak-we-sync-btn');
    const akBtn = pop.querySelector('#ak-we-filter-ak');
    const vidBtn = pop.querySelector('#ak-we-toggle-vid');
    const upBtn = pop.querySelector('#ak-we-upload-btn');
    if (!grid) return;

    const cfg = getSettings();
    const hasWorkshop = Boolean(weLibrary.hasWorkshop);
    const isSolid = !getSelectedWeItem();

    if (titleEl) {
        titleEl.textContent = hasWorkshop
            ? '自定义背景 & 小红车壁纸库'
            : '自定义背景图（支持相册直传 / 纯色护眼）';
    }
    if (solidBtn) solidBtn.classList.toggle('is-active', isSolid);
    if (syncBtn) syncBtn.style.display = hasWorkshop ? 'inline-flex' : 'none';
    if (akBtn) akBtn.style.display = hasWorkshop ? 'inline-flex' : 'none';
    if (vidBtn) vidBtn.style.display = hasWorkshop ? 'inline-flex' : 'none';
    if (upBtn) {
        upBtn.disabled = uploadBusy;
        upBtn.innerHTML = uploadBusy
            ? '<i class="fa-solid fa-spinner"></i><span>压缩保存中…</span>'
            : '<i class="fa-solid fa-upload"></i><span>上传自定义背景</span>';
    }

    akBtn?.classList.toggle('is-active', Boolean(cfg.weFilterArknights));
    vidBtn?.classList.toggle('is-active', Boolean(cfg.weVideoPlay));
    if (vidBtn) {
        vidBtn.innerHTML = cfg.weVideoPlay
            ? '<i class="fa-solid fa-film"></i><span>MP4: 开</span>'
            : '<i class="fa-solid fa-pause"></i><span>MP4: 静帧</span>';
    }
    const activeFocus = cfg.bgFocus || 'auto';
    pop.querySelectorAll('[data-we-focus]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.weFocus === activeFocus);
    });

    const allItems = getEffectiveItems();
    const list = (hasWorkshop && cfg.weFilterArknights)
        ? allItems.filter((x) => x.isArknights || x.isActive || x.source === 'custom')
        : allItems;

    if (sub) {
        sub.textContent = hasWorkshop
            ? `CUSTOM + WORKSHOP // ${list.length} / ${allItems.length} ITEMS`
            : `MY BACKGROUNDS // 已存 ${list.length} 张自定义背景`;
    }

    grid.innerHTML = '';
    if (list.length === 0) {
        grid.innerHTML = `
            <div class="ak-hp-empty" style="grid-column:1/-1;padding:18px 10px;text-align:center;line-height:1.7;">
                还没有上传背景图，当前为<strong>极简纯色护眼背景</strong>。<br>
                点击上方「<strong>上传自定义背景</strong>」从相册或本地选任意图片即可设为背景（自动压缩为高清轻量化 WebP，存在 <code>data/prts-wallpapers/</code>，更新不丢）。<br>
                界面主色调（夕 / 空弦 / 克洛丝）可在顶栏「<strong>阅读排版</strong>」中独立切换。
            </div>
        `;
        return;
    }

    const frag = document.createDocumentFragment();
    for (const item of list) {
        const card = document.createElement('div');
        card.className = 'ak-we-card';
        if (item.id === cfg.weWallpaperId) card.classList.add('is-selected');

        const kindLabel = item.source === 'custom'
            ? '我的背景'
            : (item.kind === 'video' ? 'MP4 动态' : '4K 场景');

        const actionBtnHtml = item.source === 'custom'
            ? '<button type="button" class="ak-we-push-btn ak-we-del-btn" title="删除这张自定义背景"><i class="fa-solid fa-trash"></i></button>'
            : (item.source === 'workshop'
                ? '<button type="button" class="ak-we-push-btn" title="同步切换桌面小红车也放这一张"><i class="fa-solid fa-desktop"></i></button>'
                : '');

        card.innerHTML = `
            <div class="ak-we-thumb-wrap">
                <img decoding="async" loading="lazy" src="${item.previewUrl || item.posterUrl}" alt="">
                <span class="ak-we-pill ${item.kind === 'video' ? 'is-video' : ''}">${kindLabel}</span>
                ${item.isActive ? '<span class="ak-we-pill-desktop">桌面正在放</span>' : ''}
            </div>
            <div class="ak-we-card-foot">
                <span class="ak-we-card-name"></span>
                ${actionBtnHtml}
            </div>
        `;
        card.querySelector('.ak-we-card-name').textContent = item.title;
        card.querySelector('.ak-we-card-name').title = item.title;

        card.addEventListener('click', (e) => {
            if (e.target instanceof Element && e.target.closest('.ak-we-del-btn')) {
                e.stopPropagation();
                void deleteCustomWallpaperItem(item);
                return;
            }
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
