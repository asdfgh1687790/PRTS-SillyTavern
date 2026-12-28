/**
 * Responsive Studio Host:
 * - On desktop (>860px): opens a spacious centered SillyTavern Popup dialog (`ak-studio-dialog`).
 * - On mobile (<=860px): mounts a docked full-screen app sheet strictly between the top header
 *   and bottom 5-tab navigation bar (z-index below #ak-left-rail & #ak-reader-bar), so the bottom
 *   nav bar is NEVER covered and stays directly tappable for 1-tap switching between tabs!
 */

import { POPUP_TYPE, Popup } from '../../../../popup.js';
import { isMobileViewport } from './constants.js';
import { closeFloorDrawer } from './floor-navigator.js';
import { closeAllDrawers, closePopovers, scheduleSyncRailActiveStates } from './shell-controls.js';

let activeStudioSession = null;

/**
 * Closes any currently open PRTS Studio (either mobile docked sheet or desktop popup).
 * @param {boolean} [runClosingHook=true]
 */
export async function closeActiveStudio(runClosingHook = true) {
    const cur = activeStudioSession;
    if (!cur) return false;
    if (runClosingHook && typeof cur.onClosing === 'function') {
        try {
            const allow = await cur.onClosing();
            if (allow === false) return false;
        } catch { /* ignore */ }
    }
    activeStudioSession = null;
    if (cur.mode === 'sheet') {
        try { cur.sheetEl?.remove?.(); } catch { /* ignore */ }
        document.body.classList.remove('ak-studio-sheet-open');
        delete document.body.dataset.akActiveStudio;
        try { cur.onClose?.(); } catch { /* ignore */ }
        scheduleSyncRailActiveStates();
        return true;
    }
    try { cur.popup?.complete?.(null); } catch { /* ignore */ }
    scheduleSyncRailActiveStates();
    return true;
}

export function getActiveStudioId() {
    return activeStudioSession?.id || null;
}

/**
 * Presents a PRTS studio root element responsively.
 * Calling again with the same `id` on mobile toggles it closed (native tab-bar ergonomics).
 * @param {{
 *   id: string,
 *   root: HTMLElement,
 *   okButton?: string,
 *   onClosing?: () => Promise<boolean>|boolean,
 *   onClose?: () => void,
 *   toggleIfSameOnMobile?: boolean,
 * }} opts
 */
export async function presentStudio({
    id,
    root,
    okButton = '关闭',
    onClosing = null,
    onClose = null,
    toggleIfSameOnMobile = true,
}) {
    const mobile = isMobileViewport();
    if (activeStudioSession) {
        const sameId = activeStudioSession.id === id;
        await closeActiveStudio(true);
        if (mobile && sameId && toggleIfSameOnMobile) {
            return { closed: true, close: () => Promise.resolve(false) };
        }
    }

    closePopovers();
    closeFloorDrawer();
    closeAllDrawers();

    if (mobile) {
        const sheet = document.createElement('section');
        sheet.id = 'ak-studio-sheet';
        sheet.className = 'ak-studio-sheet';
        sheet.dataset.studioId = id;
        sheet.setAttribute('role', 'dialog');
        sheet.setAttribute('aria-modal', 'false');
        sheet.appendChild(root);

        sheet.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
        sheet.addEventListener('mousedown', (e) => e.stopPropagation());

        document.body.appendChild(sheet);
        document.body.classList.add('ak-studio-sheet-open');
        document.body.dataset.akActiveStudio = id;

        const session = {
            id,
            mode: 'sheet',
            sheetEl: sheet,
            onClosing,
            onClose,
        };
        activeStudioSession = session;
        scheduleSyncRailActiveStates();

        return {
            closed: false,
            close: () => (activeStudioSession === session ? closeActiveStudio(true) : Promise.resolve(false)),
        };
    }

    const popup = new Popup(root, POPUP_TYPE.TEXT, '', {
        wide: true,
        wider: true,
        large: true,
        okButton,
        cancelButton: false,
        allowHorizontalScrolling: false,
        allowVerticalScrolling: false,
        onClosing: async () => {
            if (typeof onClosing === 'function') {
                return await onClosing();
            }
            return true;
        },
        onClose: () => {
            if (activeStudioSession?.popup === popup) {
                activeStudioSession = null;
                delete document.body.dataset.akActiveStudio;
            }
            try { onClose?.(); } catch { /* ignore */ }
            scheduleSyncRailActiveStates();
        },
    });
    popup.dlg?.classList?.add('ak-studio-dialog');
    const session = {
        id,
        mode: 'popup',
        popup,
        onClosing,
        onClose,
    };
    activeStudioSession = session;
    document.body.dataset.akActiveStudio = id;
    scheduleSyncRailActiveStates();

    const showPromise = popup.show();
    return {
        closed: false,
        showPromise,
        close: () => {
            if (activeStudioSession === session) {
                try { popup.complete(null); } catch { /* ignore */ }
            }
            return Promise.resolve(true);
        },
    };
}
