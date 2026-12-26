/**
 * Preset Stitcher — UI Shared DOM Helpers & Smart Matchers
 */

export function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class' || k === 'className') {
            node.className = String(v);
        } else if (k === 'style' && typeof v === 'object') {
            Object.assign(node.style, v);
        } else if (k === 'dataset' && typeof v === 'object') {
            for (const [dk, dv] of Object.entries(v)) {
                node.dataset[dk] = String(dv);
            }
        } else if (k.startsWith('on') && typeof v === 'function') {
            node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (k in node && (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected' || k === 'title')) {
            node[k] = v;
        } else {
            node.setAttribute(k, v === true ? '' : String(v));
        }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
        if (child === null || child === undefined || child === false) continue;
        if (typeof child === 'string' || typeof child === 'number') {
            node.appendChild(document.createTextNode(String(child)));
        } else if (child instanceof Node) {
            node.appendChild(child);
        }
    }
    return node;
}

export function clearEl(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
}

export function tagBadge(text, variant = '') {
    return el('span', { class: `ps-tag ${variant ? `ps-tag-${variant}` : ''}`.trim() }, text);
}

export function renderLineDiffBox(diffLines) {
    if (!Array.isArray(diffLines) || diffLines.length === 0) {
        return el('div', { class: 'ps-empty' }, '文本内容无变化');
    }
    return el('div', { class: 'ps-diff-pre' }, diffLines.map(d => {
        const prefix = d.type === 'add' ? '+ ' : d.type === 'del' ? '- ' : d.type === 'ellipsis' ? '' : '  ';
        return el('div', { class: `ps-diff-line is-${d.type}` }, `${prefix}${d.line}`);
    }));
}

export function formatShortTime(iso) {
    if (!iso) return '—';
    try {
        const d = new Date(iso);
        const pad = n => String(n).padStart(2, '0');
        return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch {
        return String(iso);
    }
}

/**
 * Strip version suffixes to compare preset families (e.g. "咩咩_ver_6.1.2" -> "咩咩").
 */
export function normalizePresetFamily(name) {
    return String(name || '')
        .replace(/[_.\-\s]*(?:ver|v)?\d+(?:[._-]\d+)*(?:[_.\-\s]*(?:beta|alpha|rc|fix|final|缝合版|备份\d*))?$/i, '')
        .replace(/[_.\-\s]+$/g, '')
        .trim()
        .toLowerCase();
}

/**
 * Find the likely newer version of a source preset in the current preset list.
 * Returns null if no clear newer sibling exists.
 */
export function suggestNewerPresetCandidate(sourceName, allPresetNames) {
    const family = normalizePresetFamily(sourceName);
    if (!family || family.length < 2) return null;
    const candidates = allPresetNames
        .filter((n) => n !== sourceName && !/_备份_\d{8}/.test(n) && normalizePresetFamily(n) === family)
        .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
    if (candidates.length === 0) return null;
    const latest = candidates[candidates.length - 1];
    return latest.localeCompare(sourceName, 'zh-CN', { numeric: true }) > 0 ? latest : null;
}

/**
 * Capture scrollTop positions of all scrollable panes inside a container before re-rendering.
 */
export function captureScrollPositions(container) {
    const list = [];
    container.querySelectorAll('.ps-pane-scroll').forEach((node) => {
        list.push(node.scrollTop);
    });
    return list;
}

/**
 * Restore scrollTop positions after a DOM rebuild.
 */
export function restoreScrollPositions(container, positions) {
    if (!Array.isArray(positions) || positions.length === 0) return;
    const nodes = container.querySelectorAll('.ps-pane-scroll');
    nodes.forEach((node, idx) => {
        if (typeof positions[idx] === 'number') {
            node.scrollTop = positions[idx];
        }
    });
}
