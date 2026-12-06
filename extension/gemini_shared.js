(() => {
    'use strict';

    // Shared pure-DOM helpers for Gemini tabs (Trusted-Types Safe: ZERO HTML strings)
    const SHARED_VERSION = '20261204_v7';
    if (globalThis.__MEP_GEM_SHARED__ && globalThis.__MEP_GEM_SHARED__.version === SHARED_VERSION) {
        return;
    }

    const WORK_LABEL_RE = /^(?:nhiệm\s*vụ|tasks?|work|gemini\s*work)$/i;
    const CHAT_LABEL_RE = /^(?:cuộc\s*trò\s*chuyện|chat)$/i;

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function isElVisible(el) {
        if (!el || !el.isConnected) return false;
        const st = window.getComputedStyle(el);
        if (!st || st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') {
            return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function clickThorough(el) {
        if (!el) return;
        const opts = { bubbles: true, cancelable: true, button: 0 };
        for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
            try {
                el.dispatchEvent(t.startsWith('pointer') ? new PointerEvent(t, opts) : new MouseEvent(t, opts));
            } catch (_) {}
        }
        try {
            if (typeof el.click === 'function') el.click();
            else el.dispatchEvent(new MouseEvent('click', opts));
        } catch (_) {}
    }

    function isButtonSelected(btn, host) {
        if (btn) {
            if (btn.getAttribute('aria-pressed') === 'true') return true;
            if (btn.getAttribute('aria-selected') === 'true') return true;
            if (btn.getAttribute('aria-checked') === 'true') return true;
            if (btn.classList.contains('selected') || btn.classList.contains('active')) return true;
        }
        if (host) {
            if (host.classList.contains('gem-segmented-button-selected')) return true;
            if (host.getAttribute('aria-pressed') === 'true' || host.getAttribute('aria-selected') === 'true') return true;
        }
        return false;
    }

    function getSegmentPair(root = document) {
        const doc = root || document;
        let container = null;
        for (const el of doc.querySelectorAll('.gem-segmented-button-row-channel')) {
            if (isElVisible(el)) {
                container = el;
                break;
            }
        }
        const scope = container || doc;
        let workHost = null;
        let workBtn = null;
        let chatHost = null;
        let chatBtn = null;

        for (const h of scope.querySelectorAll('gem-segmented-button')) {
            if (!isElVisible(h)) continue;
            const b = h.querySelector('button.gem-segmented-button-action, button, [role="button"]') || h;
            const dv = h.getAttribute('data-value');
            const txt = (h.textContent || '').replace(/\s+/g, ' ').trim();
            if (dv === '40' || WORK_LABEL_RE.test(txt)) {
                workHost = h;
                workBtn = b;
            } else if (dv === '0' || CHAT_LABEL_RE.test(txt)) {
                chatHost = h;
                chatBtn = b;
            }
        }

        if (!workBtn && container) {
            for (const b of container.querySelectorAll('button, [role="tab"], [role="radio"]')) {
                if (!isElVisible(b)) continue;
                const txt = (b.textContent || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
                if (!workBtn && WORK_LABEL_RE.test(txt)) workBtn = b;
                if (!chatBtn && CHAT_LABEL_RE.test(txt)) chatBtn = b;
            }
        }

        const resolvedContainer = container
            || (workHost && workHost.closest('.gem-segmented-button-row-channel, [role="group"]'))
            || null;

        return {
            container: resolvedContainer,
            workHost,
            workBtn,
            chatHost,
            chatBtn,
            isWorkSelected: () => isButtonSelected(workBtn, workHost),
            isChatSelected: () => isButtonSelected(chatBtn, chatHost)
        };
    }

    function hasConversationActivity(root = document) {
        return (root || document).querySelectorAll('model-response, pending-request').length > 0;
    }

    async function ensureWorkMode(preferWork = true, options = {}) {
        const forceChat = !!(options && options.forceChat);
        const timeoutMs = Number((options && options.timeoutMs) ?? 1100);
        if (!preferWork && !forceChat) {
            return { ok: true, mode: 'skipped' };
        }

        const wantWork = preferWork !== false;
        const deadline = Date.now() + Math.max(0, timeoutMs);
        let pair = getSegmentPair(document);

        while (Date.now() < deadline) {
            const targetBtn = wantWork ? pair.workBtn : pair.chatBtn;
            if (targetBtn) break;
            if (hasConversationActivity(document)) break;
            await sleep(55);
            pair = getSegmentPair(document);
        }

        const targetBtn = wantWork ? pair.workBtn : pair.chatBtn;
        if (!targetBtn) {
            return { ok: true, mode: 'no_toggle' };
        }

        const checkSelected = wantWork
            ? () => getSegmentPair(document).isWorkSelected()
            : () => getSegmentPair(document).isChatSelected();

        if (checkSelected()) {
            return { ok: true, mode: wantWork ? 'work_already' : 'chat_already', pair };
        }

        clickThorough(targetBtn);

        const confirmDeadline = Date.now() + 750;
        while (Date.now() < confirmDeadline) {
            await sleep(45);
            if (checkSelected()) {
                await sleep(50);
                return { ok: true, mode: wantWork ? 'work_selected' : 'chat_selected', pair: getSegmentPair(document) };
            }
        }
        return { ok: false, mode: wantWork ? 'work_click_unconfirmed' : 'chat_click_unconfirmed', pair };
    }

    globalThis.__MEP_GEM_SHARED__ = {
        version: SHARED_VERSION,
        WORK_LABEL_RE,
        CHAT_LABEL_RE,
        getSegmentPair,
        hasConversationActivity,
        ensureWorkMode
    };
})();
