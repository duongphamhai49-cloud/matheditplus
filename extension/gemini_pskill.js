(() => {
    'use strict';

    // Content script on https://gemini.google.com/* (100% Trusted-Types Safe: zero HTML string sinks)
    const PSKILL_VERSION = '20261204_v7';
    if (window.__MEP_GEMINI_PSKILL_LOADED__ && window.__MEP_PSKILL_VERSION__ === PSKILL_VERSION) return;
    if (typeof window.__MEP_PSKILL_CLEANUP__ === 'function') {
        try { window.__MEP_PSKILL_CLEANUP__(); } catch (_) {}
    }
    window.__MEP_GEMINI_PSKILL_LOADED__ = true;
    window.__MEP_PSKILL_VERSION__ = PSKILL_VERSION;

    const MANUAL_PASTE_KEY = 'mep_gemini_manual_pskill_v1';
    const WORK_MODE_KEY = 'mep_gemini_work_mode_v1';
    const SKILL_TOKEN_REGEX = /(?:^|(?<=[\s(\[{"'“‘]))@([\p{L}\p{N}](?:[\p{L}\p{N}_-]|(?:\.(?=[\p{L}\p{N}])))*)/gu;

    const TIMING = {
        menuOpenTimeoutMs: 420,
        partialSettleWaitMs: 65,
        itemFindTimeoutMs: 550,
        menuCloseTimeoutMs: 140,
        enterCloseTimeoutMs: 220,
        postChipWaitMs: 20,
        pollIntervalMs: 12
    };

    const STATE = {
        manualEnabled: (() => {
            try { return localStorage.getItem(MANUAL_PASTE_KEY) !== 'false'; } catch (_) { return true; }
        })(),
        workEnabled: (() => {
            try { return localStorage.getItem(WORK_MODE_KEY) !== 'false'; } catch (_) { return true; }
        })(),
        collapsed: true,
        statusText: 'P_Skill @'
    };

    const EDITOR_SELECTORS = [
        'rich-textarea div.ql-editor[contenteditable="true"][role="textbox"]',
        'rich-textarea div.ql-editor[contenteditable="true"]',
        'rich-textarea [contenteditable="true"]',
        'div.ql-editor.textarea[contenteditable="true"]',
        'div.ql-editor[contenteditable="true"][role="textbox"]'
    ];

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function isElementVisible(el) {
        if (!el || !el.isConnected) return false;
        const style = window.getComputedStyle(el);
        if (!style || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false;
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function findGeminiEditor(event) {
        if (event && event.target) {
            let cur = event.target.nodeType === 3 ? event.target.parentElement : event.target;
            while (cur && cur.nodeType === 1) {
                for (const sel of EDITOR_SELECTORS) {
                    try {
                        if (cur.matches(sel) && isElementVisible(cur)) return cur;
                    } catch (_) {}
                }
                cur = cur.parentElement;
            }
        }
        for (const sel of EDITOR_SELECTORS) {
            const els = document.querySelectorAll(sel);
            for (let i = els.length - 1; i >= 0; i--) {
                if (isElementVisible(els[i])) return els[i];
            }
        }
        return null;
    }

    function getRichTextareaHost(editor) {
        if (editor) {
            const host = editor.closest('rich-textarea');
            if (host) return host;
        }
        return document.querySelector('rich-textarea[aria-expanded="true"]') || document.querySelector('rich-textarea');
    }

    function getVisibleOverlayPanes() {
        return Array.from(document.querySelectorAll('.cdk-overlay-container .cdk-overlay-pane')).filter(isElementVisible);
    }

    function getActiveMentionPanel(editor, preExistingPanes) {
        const host = getRichTextareaHost(editor);
        if (host) {
            const owns = (host.getAttribute('aria-owns') || '').trim();
            if (owns) {
                for (const id of owns.split(/\s+/)) {
                    const owned = document.getElementById(id);
                    if (isElementVisible(owned)) return owned;
                }
            }
        }
        const byId = document.getElementById('at-mentions-v2-panel');
        if (isElementVisible(byId)) return byId;

        for (const el of document.querySelectorAll('.at-mentions-menu-redesign-panel, .at-mentions-v2-panel')) {
            if (isElementVisible(el)) return el;
        }
        for (const pane of getVisibleOverlayPanes()) {
            const isNew = !preExistingPanes || !preExistingPanes.has(pane);
            const hostExpanded = host && host.getAttribute('aria-expanded') === 'true';
            if ((isNew || hostExpanded) && pane.querySelector('.at-mentions-v2-panel, .at-mentions-v2-ineligible-disclaimer, [role="menuitem"], [role="option"]')) {
                return pane;
            }
        }
        return null;
    }

    function focusEditor(editor) {
        if (!editor) return;
        if (document.activeElement !== editor) editor.focus({ preventScroll: true });
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) {
            const range = document.createRange();
            range.selectNodeContents(editor);
            range.collapse(false);
            if (sel) {
                sel.removeAllRanges();
                sel.addRange(range);
            }
        }
    }

    function getCharBeforeCaret(editor) {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) return '';
        const node = sel.anchorNode;
        const offset = sel.anchorOffset;
        if (node.nodeType === 3) {
            if (offset > 0) return node.textContent.charAt(offset - 1);
            const prev = node.previousSibling;
            return prev && prev.textContent ? prev.textContent.charAt(prev.textContent.length - 1) : '';
        }
        if (node.nodeType === 1 && offset > 0) {
            const prevChild = node.childNodes[offset - 1];
            return prevChild && prevChild.textContent ? prevChild.textContent.charAt(prevChild.textContent.length - 1) : '';
        }
        return '';
    }

    function insertTextFallback(editor, text) {
        focusEditor(editor);
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return false;
        try {
            editor.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
        } catch (_) {}
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const textNode = document.createTextNode(text);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        try {
            editor.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, inputType: 'insertText', data: text }));
        } catch (_) {
            editor.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return true;
    }

    function insertTextAtCaret(editor, text) {
        if (!text) return true;
        focusEditor(editor);
        const beforeText = editor.textContent || '';
        let ok = false;
        try { ok = document.execCommand('insertText', false, text); } catch (_) { ok = false; }
        const afterText = editor.textContent || '';
        if (ok && (afterText !== beforeText || /^\s+$/.test(text))) return true;
        return insertTextFallback(editor, text);
    }

    function dispatchKey(target, type, opts) {
        try {
            target.dispatchEvent(new KeyboardEvent(type, Object.assign({ bubbles: true, cancelable: true }, opts)));
        } catch (_) {}
    }

    function clickElement(el) {
        if (!el) return;
        const evOpts = { bubbles: true, cancelable: true, button: 0 };
        for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
            try {
                el.dispatchEvent(t.startsWith('pointer') ? new PointerEvent(t, evOpts) : new MouseEvent(t, evOpts));
            } catch (_) {}
        }
        try {
            if (typeof el.click === 'function') el.click();
            else el.dispatchEvent(new MouseEvent('click', evOpts));
        } catch (_) {}
    }

    function waitForCondition(checkFn, timeoutMs, observeTarget) {
        return new Promise((resolve) => {
            const immediate = checkFn();
            if (immediate) {
                resolve(immediate);
                return;
            }
            let finished = false;
            let observer = null;
            let intervalId = null;
            let timerId = null;
            const done = (val) => {
                if (finished) return;
                finished = true;
                if (observer) observer.disconnect();
                if (intervalId) clearInterval(intervalId);
                if (timerId) clearTimeout(timerId);
                resolve(val);
            };
            const evaluate = () => {
                try {
                    const res = checkFn();
                    if (res) done(res);
                } catch (_) {}
            };
            try {
                observer = new MutationObserver(evaluate);
                observer.observe(observeTarget || document.body, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['aria-expanded', 'aria-owns', 'aria-activedescendant', 'class', 'style']
                });
            } catch (_) {}
            intervalId = setInterval(evaluate, TIMING.pollIntervalMs);
            timerId = setTimeout(() => done(null), timeoutMs);
        });
    }

    function parsePromptSegments(rawText) {
        const text = String(rawText || '').replace(/\r\n?/g, '\n');
        const segments = [];
        let lastIndex = 0;
        let skillCount = 0;
        SKILL_TOKEN_REGEX.lastIndex = 0;
        let match;
        while ((match = SKILL_TOKEN_REGEX.exec(text)) !== null) {
            const fullMatch = match[0];
            const skillName = match[1];
            const matchIndex = match.index;
            if (matchIndex > lastIndex) {
                segments.push({ type: 'text', value: text.slice(lastIndex, matchIndex) });
            }
            segments.push({ type: 'skill', name: skillName, raw: fullMatch });
            skillCount++;
            lastIndex = matchIndex + fullMatch.length;
        }
        if (lastIndex < text.length) {
            segments.push({ type: 'text', value: text.slice(lastIndex) });
        }
        return { segments, skillCount };
    }

    function normalizeText(str) {
        return String(str || '').replace(/\s+/g, ' ').trim().toLowerCase();
    }

    function stripAtPrefix(str) {
        return str.startsWith('@') ? str.slice(1) : str;
    }

    function normalizeRelaxed(str) {
        return stripAtPrefix(normalizeText(str)).replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function isExcludedOption(el) {
        for (const sel of ['.at-mentions-v2-ineligible-disclaimer', '[data-item-key^="action:"]', '[aria-disabled="true"]', '[disabled]']) {
            try {
                if (el.matches(sel) || el.closest(sel)) return true;
            } catch (_) {}
        }
        return false;
    }

    function collectCandidateElements(panel) {
        const fastButtons = Array.from(panel.querySelectorAll('button.at-mentions-v2-item, button[role="menuitem"]'))
            .filter((el) => isElementVisible(el) && !isExcludedOption(el));
        if (fastButtons.length > 0) return fastButtons;
        return Array.from(panel.querySelectorAll('[role="option"], [role="menuitem"], [role="listitem"], button, mat-option, li'))
            .filter((el) => isElementVisible(el) && !isExcludedOption(el));
    }

    function getCandidateLabels(el) {
        const labels = [];
        const itemKey = el.getAttribute('data-item-key');
        if (itemKey && itemKey.includes('::')) {
            const k = itemKey.slice(itemKey.lastIndexOf('::') + 2).trim();
            if (k) labels.push({ text: k, primary: true });
        }
        for (const n of el.querySelectorAll('.at-mentions-v2-item-title')) {
            const t = (n.textContent || '').trim();
            if (t) labels.push({ text: t, primary: true });
        }
        const aria = el.getAttribute('aria-label');
        if (aria && aria.trim()) {
            const trimmed = aria.trim();
            const commaIdx = trimmed.indexOf(',');
            if (commaIdx > 0) labels.push({ text: trimmed.slice(0, commaIdx).trim(), primary: true });
            labels.push({ text: trimmed, primary: false });
        }
        const rawText = (el.innerText || el.textContent || '').trim();
        if (rawText) {
            const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            if (lines[0]) labels.push({ text: lines[0], primary: true });
            labels.push({ text: rawText, primary: false });
        }
        return labels;
    }

    function scoreOptionElement(el, skillName) {
        const targetNoAt = stripAtPrefix(normalizeText(skillName));
        const targetRelaxed = normalizeRelaxed(skillName);
        if (!targetNoAt) return -1;
        const labels = getCandidateLabels(el);
        let best = -1;
        for (const lbl of labels) {
            const candRaw = normalizeText(lbl.text);
            const candNoAt = stripAtPrefix(candRaw);
            const candRelaxed = normalizeRelaxed(candRaw);
            if (!candNoAt) continue;
            let score = 0;
            if (candNoAt === targetNoAt) score = lbl.primary ? 100 : 88;
            else if (candRelaxed === targetRelaxed) score = lbl.primary ? 95 : 84;
            else if (candNoAt.startsWith(targetNoAt + '-') || candNoAt.startsWith(targetNoAt + '_') || candNoAt.startsWith(targetNoAt + ' ')) score = lbl.primary ? 78 : 65;
            else if (candNoAt.startsWith(targetNoAt)) score = lbl.primary ? 64 : 52;
            else if (candRaw.includes('@' + targetNoAt)) score = 50;
            else if (targetNoAt.length >= 2 && lbl.primary && candNoAt.includes(targetNoAt)) score = 38;
            if (score > best) best = score;
        }
        if (best < 36) return -1;
        const interactiveBonus = el.matches('button, [role="menuitem"], [role="option"]') ? 6 : 0;
        return best + interactiveBonus;
    }

    function evaluateMentionPanel(editor, preExistingPanes, skillName) {
        const panel = getActiveMentionPanel(editor, preExistingPanes);
        if (!panel) return { status: 'closed' };
        const options = collectCandidateElements(panel);
        if (options.length === 0) {
            const disclaimer = panel.querySelector('.at-mentions-v2-ineligible-disclaimer');
            if (disclaimer && isElementVisible(disclaimer)) return { status: 'ineligible', panel };
            return { status: 'loading', panel };
        }
        let topItem = null;
        let topScore = -1;
        for (const el of options) {
            const sc = scoreOptionElement(el, skillName);
            if (sc > topScore) {
                topScore = sc;
                topItem = el;
            }
        }
        if (topItem && topScore >= 36) return { status: 'matched', panel, el: topItem, score: topScore };
        return { status: 'no_match_yet', panel };
    }

    async function tagPromptWithSkills(editor, segments) {
        let justTaggedSkill = false;
        let taggedCount = 0;
        for (const seg of segments) {
            if (seg.type === 'text') {
                let val = seg.value;
                if (justTaggedSkill && val.length > 0) {
                    const ch = getCharBeforeCaret(editor);
                    if (val.startsWith(' ') && /[\s\u00A0]/.test(ch)) val = val.slice(1);
                    else if (!/^[\s\u00A0.,;:!?)\]}]/.test(val) && ch && !/[\s\u00A0]/.test(ch)) val = ' ' + val;
                }
                if (val) insertTextAtCaret(editor, val);
                justTaggedSkill = false;
                continue;
            }

            const prePanes = new Set(getVisibleOverlayPanes());
            focusEditor(editor);
            dispatchKey(editor, 'keydown', { key: '@', code: 'Digit2', shiftKey: true, keyCode: 50, which: 50 });
            insertTextAtCaret(editor, '@');
            dispatchKey(editor, 'keyup', { key: '@', code: 'Digit2', shiftKey: true, keyCode: 50, which: 50 });

            const openedPanel = await waitForCondition(() => getActiveMentionPanel(editor, prePanes), TIMING.menuOpenTimeoutMs, document.body);
            if (!openedPanel) {
                insertTextAtCaret(editor, seg.name);
                justTaggedSkill = false;
                continue;
            }

            const initialCheck = evaluateMentionPanel(editor, prePanes, seg.name);
            if (initialCheck.status === 'ineligible') {
                insertTextAtCaret(editor, seg.name);
                justTaggedSkill = false;
                continue;
            }

            let result = null;
            if (initialCheck.status === 'matched' && initialCheck.score >= 94) {
                result = initialCheck;
            } else {
                insertTextAtCaret(editor, seg.name);
                dispatchKey(editor, 'keyup', { key: seg.name.slice(-1) || 'a' });
                result = await waitForCondition(() => {
                    const ev = evaluateMentionPanel(editor, prePanes, seg.name);
                    if (ev.status === 'closed' || ev.status === 'ineligible' || ev.status === 'matched') return ev;
                    return null;
                }, TIMING.itemFindTimeoutMs, document.body);

                if (result && result.status === 'matched' && result.score < 88) {
                    await sleep(TIMING.partialSettleWaitMs);
                    const refined = evaluateMentionPanel(editor, prePanes, seg.name);
                    if (refined.status === 'matched' || refined.status === 'closed' || refined.status === 'ineligible') {
                        result = refined;
                    }
                }
            }

            if (!result || result.status !== 'matched') {
                if (getActiveMentionPanel(editor, prePanes)) {
                    dispatchKey(editor, 'keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27 });
                    dispatchKey(editor, 'keyup', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27 });
                }
                justTaggedSkill = false;
                continue;
            }

            clickElement(result.el);
            let closed = await waitForCondition(() => !getActiveMentionPanel(editor, prePanes), TIMING.menuCloseTimeoutMs, document.body);
            if (!closed) {
                focusEditor(editor);
                const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
                dispatchKey(editor, 'keydown', opts);
                dispatchKey(editor, 'keypress', opts);
                dispatchKey(editor, 'keyup', opts);
                closed = await waitForCondition(() => !getActiveMentionPanel(editor, prePanes), TIMING.enterCloseTimeoutMs, document.body);
            }
            if (closed) {
                taggedCount++;
                justTaggedSkill = true;
                await sleep(TIMING.postChipWaitMs);
            } else {
                justTaggedSkill = false;
            }
        }
        return taggedCount;
    }

    const onPasteCapture = (event) => {
        if (!event.isTrusted || !STATE.manualEnabled) return;
        const editor = findGeminiEditor(event);
        if (!editor) return;
        const clipboard = event.clipboardData || window.clipboardData;
        if (!clipboard) return;
        const plainText = clipboard.getData('text/plain');
        if (!plainText || !plainText.includes('@')) return;
        const parsed = parsePromptSegments(plainText);
        if (parsed.skillCount === 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        (async () => {
            try { await tagPromptWithSkills(editor, parsed.segments); } catch (_) {}
        })();
    };
    document.addEventListener('paste', onPasteCapture, true);

    const uiRefs = {};

    function applyStyle(el, styles) {
        Object.assign(el.style, styles);
        return el;
    }

    function updateBadge(msg) {
        STATE.statusText = msg;
        if (!uiRefs.toggleBadge) return;
        const workTag = STATE.workEnabled ? ' • ⚡Work' : '';
        uiRefs.toggleBadge.textContent = `🧩 P_Skill • ${STATE.manualEnabled ? 'Bật' : 'Tắt'}${workTag}`;
        applyStyle(uiRefs.toggleBadge, {
            backgroundColor: STATE.manualEnabled ? '#54b3f8' : '#e9f1fc',
            color: STATE.manualEnabled ? '#001d31' : '#3f4850'
        });
        if (uiRefs.workToggleBtn) {
            uiRefs.workToggleBtn.textContent = STATE.workEnabled ? '⚡ Work: Bật' : '💬 Work: Tắt';
            applyStyle(uiRefs.workToggleBtn, {
                backgroundColor: STATE.workEnabled ? '#ffefd3' : '#f3f7fc',
                color: STATE.workEnabled ? '#3f2e00' : '#141c24',
                borderColor: STATE.workEnabled ? '#f7be1d' : '#bfc7d2'
            });
        }
        if (uiRefs.expandBtn) uiRefs.expandBtn.textContent = STATE.collapsed ? '▲' : '▼';
        if (uiRefs.body) uiRefs.body.style.display = STATE.collapsed ? 'none' : 'flex';
        if (uiRefs.domStatus) uiRefs.domStatus.textContent = STATE.statusText;
    }

    let handledWorkRows = new WeakSet();
    let manualChatOverrideUntil = 0;
    let resetBurstUntil = 0;
    let lastKnownHref = location.href;
    let workBurstTimers = [];
    let mutCheckScheduled = false;

    function clearWorkBurstTimers() {
        for (const t of workBurstTimers) clearTimeout(t);
        workBurstTimers = [];
    }

    function getSharedGemHelpers() {
        return globalThis.__MEP_GEM_SHARED__ || null;
    }

    async function syncWorkModeNow(options = {}) {
        const forceReset = !!(options && options.forceReset);
        const forceChatOnToggle = !!(options && options.forceChatOnToggle);
        const shared = getSharedGemHelpers();
        if (!shared || shared.hasConversationActivity(document)) return;

        const pair = shared.getSegmentPair(document);
        if (!pair || !pair.workBtn) return;

        if (!STATE.workEnabled) {
            if (forceChatOnToggle && pair.chatBtn && !pair.isChatSelected()) {
                await shared.ensureWorkMode(false, { forceChat: true, timeoutMs: 300 });
            }
            return;
        }

        if (!forceReset && Date.now() < manualChatOverrideUntil) return;
        const inBurst = Date.now() < resetBurstUntil;
        if (!forceReset && !inBurst && pair.container && handledWorkRows.has(pair.container)) {
            return;
        }

        if (!pair.isWorkSelected()) {
            const res = await shared.ensureWorkMode(true, { timeoutMs: 260 });
            if (res && res.ok) {
                updateBadge('⚡ Đã chọn Work');
            }
        }

        if (!inBurst && Date.now() >= resetBurstUntil) {
            const latest = shared.getSegmentPair(document);
            if (latest && latest.container && latest.isWorkSelected()) {
                handledWorkRows.add(latest.container);
            }
        }
    }

    function scheduleWorkBurst(reason = '') {
        if (!STATE.workEnabled) return;
        clearWorkBurstTimers();
        handledWorkRows = new WeakSet();
        manualChatOverrideUntil = 0;
        resetBurstUntil = Date.now() + 2600;
        const delays = [90, 240, 500, 900, 1450, 2100];
        for (const d of delays) {
            workBurstTimers.push(setTimeout(() => {
                syncWorkModeNow({ forceReset: true });
            }, d));
        }
        workBurstTimers.push(setTimeout(() => {
            resetBurstUntil = 0;
            syncWorkModeNow({ forceReset: false });
        }, 2650));
    }

    function setWorkEnabledState(enabled, options = {}) {
        const save = options.save !== false;
        const applyNow = options.applyNow !== false;
        STATE.workEnabled = enabled !== false;
        try { localStorage.setItem(WORK_MODE_KEY, STATE.workEnabled ? 'true' : 'false'); } catch (_) {}
        if (save) {
            try {
                if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                    chrome.storage.local.set({ mep_gemini_work_mode: STATE.workEnabled });
                }
            } catch (_) {}
        }
        updateBadge(STATE.workEnabled ? '⚡ Auto Work: Bật' : '💬 Auto Work: Tắt');
        if (applyNow) {
            if (STATE.workEnabled) scheduleWorkBurst('toggle_on');
            else {
                clearWorkBurstTimers();
                resetBurstUntil = 0;
                syncWorkModeNow({ forceReset: true, forceChatOnToggle: true });
            }
        }
    }

    const onKeydownCapture = (event) => {
        if (!STATE.workEnabled) return;
        const k = event.key ? event.key.toLowerCase() : '';
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.code === 'KeyO' || k === 'o')) {
            scheduleWorkBurst('ctrl_shift_o');
        }
    };
    window.addEventListener('keydown', onKeydownCapture, true);

    const onClickCapture = (event) => {
        const t = event.target && event.target.nodeType === 1 ? event.target : (event.target && event.target.parentElement);
        if (!t) return;
        const newChatHit = t.closest(
            'a[aria-label*="Cuộc trò chuyện mới" i], a[aria-label*="New chat" i], a[data-test-id="side-nav-sparkle-button"], button[aria-label*="Cuộc trò chuyện mới" i], button[aria-label*="New chat" i]'
        );
        if (newChatHit) {
            if (STATE.workEnabled) scheduleWorkBurst('new_chat_click');
            return;
        }
        if (event.isTrusted) {
            const shared = getSharedGemHelpers();
            const pair = shared ? shared.getSegmentPair(document) : null;
            if (pair && pair.chatBtn && (pair.chatBtn.contains(t) || (pair.chatHost && pair.chatHost.contains(t)))) {
                manualChatOverrideUntil = Date.now() + 8000;
                resetBurstUntil = 0;
                clearWorkBurstTimers();
                if (pair.container) handledWorkRows.add(pair.container);
                updateBadge('💬 Chat thường (tay)');
            } else if (pair && pair.workBtn && (pair.workBtn.contains(t) || (pair.workHost && pair.workHost.contains(t)))) {
                manualChatOverrideUntil = 0;
            }
        }
    };
    document.addEventListener('click', onClickCapture, true);

    const onPopstate = () => {
        if (STATE.workEnabled) scheduleWorkBurst('popstate');
    };
    window.addEventListener('popstate', onPopstate);

    try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.get(['mep_gemini_work_mode'], (res) => {
                if (res && typeof res.mep_gemini_work_mode === 'boolean') {
                    setWorkEnabledState(res.mep_gemini_work_mode, { save: false, applyNow: true });
                } else if (STATE.workEnabled) {
                    scheduleWorkBurst('init_storage');
                }
            });
            chrome.storage.onChanged.addListener((changes, area) => {
                if (area === 'local' && changes.mep_gemini_work_mode && typeof changes.mep_gemini_work_mode.newValue === 'boolean') {
                    setWorkEnabledState(changes.mep_gemini_work_mode.newValue, { save: false, applyNow: true });
                }
            });
        }
    } catch (_) {}

    function describeEl(el) {
        if (!el || el.nodeType !== 1) return '';
        const tag = el.tagName.toLowerCase();
        const id = el.id ? '#' + el.id : '';
        const cls = typeof el.className === 'string' && el.className.trim()
            ? '.' + el.className.trim().split(/\s+/).slice(0, 6).join('.')
            : '';
        return `<${tag}${id}${cls}>`;
    }

    async function scanAndCopyDom() {
        const lines = ['=== MATHEDITPLUS GEMINI EXTENSION DOM ===', `URL: ${location.href}`];
        const ed = findGeminiEditor(null);
        lines.push(`Editor: ${ed ? describeEl(ed) : 'NONE'}`);
        const resps = document.querySelectorAll('model-response');
        lines.push(`ModelResponses: ${resps.length}`);
        const report = lines.join('\n');
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(report);
            }
        } catch (_) {}
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
                chrome.runtime.sendMessage({ type: 'log', role: 'GEMINI', level: 'INFO', message: 'Quét DOM Gemini thủ công thành công' });
            }
        } catch (_) {}
        updateBadge('Đã quét DOM');
    }

    function buildUI() {
        if (document.getElementById('mep-gemini-widget')) return;
        const mount = document.body || document.documentElement;
        if (!mount) return;

        const root = document.createElement('div');
        root.id = 'mep-gemini-widget';
        applyStyle(root, {
            position: 'fixed',
            right: '16px',
            bottom: '16px',
            zIndex: '2147483647',
            fontFamily: 'system-ui, -apple-system, sans-serif',
            fontSize: '12px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            gap: '6px'
        });

        const body = document.createElement('div');
        applyStyle(body, {
            display: 'none',
            flexDirection: 'column',
            gap: '6px',
            minWidth: '138px',
            padding: '8px',
            borderRadius: '10px',
            backgroundColor: '#ffffff',
            color: '#141c24',
            border: '1px solid #bfc7d2',
            boxShadow: '0 8px 24px rgba(20, 28, 36, 0.08)'
        });

        const scanBtn = document.createElement('button');
        scanBtn.type = 'button';
        scanBtn.textContent = '🔍 Quét DOM';
        applyStyle(scanBtn, {
            padding: '6px 10px',
            borderRadius: '8px',
            border: '1px solid #bfc7d2',
            backgroundColor: '#f3f7fc',
            color: '#141c24',
            cursor: 'pointer',
            fontSize: '11px',
            fontWeight: '600'
        });
        scanBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            scanAndCopyDom();
        });

        const workToggleBtn = document.createElement('button');
        workToggleBtn.type = 'button';
        workToggleBtn.textContent = STATE.workEnabled ? '⚡ Work: Bật' : '💬 Work: Tắt';
        applyStyle(workToggleBtn, {
            padding: '6px 10px',
            borderRadius: '8px',
            border: '1px solid #bfc7d2',
            backgroundColor: STATE.workEnabled ? '#ffefd3' : '#f3f7fc',
            color: STATE.workEnabled ? '#3f2e00' : '#141c24',
            cursor: 'pointer',
            fontSize: '11px',
            fontWeight: '600'
        });
        workToggleBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            setWorkEnabledState(!STATE.workEnabled, { save: true, applyNow: true });
        });

        const domStatus = document.createElement('div');
        applyStyle(domStatus, { fontSize: '10px', color: '#3f4850', textAlign: 'center' });
        domStatus.textContent = STATE.statusText;

        body.appendChild(workToggleBtn);
        body.appendChild(scanBtn);
        body.appendChild(domStatus);

        const pillBar = document.createElement('div');
        applyStyle(pillBar, {
            display: 'flex',
            alignItems: 'center',
            borderRadius: '9999px',
            border: '1px solid #bfc7d2',
            overflow: 'hidden',
            boxShadow: '0 8px 24px rgba(20, 28, 36, 0.08)'
        });

        const toggleBadge = document.createElement('button');
        toggleBadge.type = 'button';
        applyStyle(toggleBadge, {
            border: 'none',
            padding: '5px 10px',
            cursor: 'pointer',
            fontSize: '11px',
            fontWeight: '600',
            lineHeight: '1.2'
        });
        toggleBadge.title = 'Bấm để bật/tắt P_Skill dán tay';
        toggleBadge.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            STATE.manualEnabled = !STATE.manualEnabled;
            try { localStorage.setItem(MANUAL_PASTE_KEY, STATE.manualEnabled ? 'true' : 'false'); } catch (_) {}
            updateBadge(STATE.manualEnabled ? 'Bật P_Skill' : 'Tắt P_Skill');
        });

        const expandBtn = document.createElement('button');
        expandBtn.type = 'button';
        applyStyle(expandBtn, {
            border: 'none',
            borderLeft: '1px solid #bfc7d2',
            backgroundColor: '#e7f2ff',
            color: '#003351',
            padding: '5px 8px',
            cursor: 'pointer',
            fontSize: '10px',
            lineHeight: '1.2'
        });
        expandBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            STATE.collapsed = !STATE.collapsed;
            updateBadge(STATE.statusText);
        });

        pillBar.appendChild(toggleBadge);
        pillBar.appendChild(expandBtn);
        root.appendChild(body);
        root.appendChild(pillBar);
        mount.appendChild(root);

        uiRefs.root = root;
        uiRefs.body = body;
        uiRefs.workToggleBtn = workToggleBtn;
        uiRefs.toggleBadge = toggleBadge;
        uiRefs.expandBtn = expandBtn;
        uiRefs.domStatus = domStatus;

        updateBadge(STATE.workEnabled ? '⚡ Auto Work: Bật' : (STATE.manualEnabled ? 'Bật P_Skill' : 'Tắt P_Skill'));
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            buildUI();
            syncWorkModeNow({ forceReset: false });
        }, { once: true });
    } else {
        buildUI();
        syncWorkModeNow({ forceReset: false });
    }

    const workObserver = new MutationObserver(() => {
        if (!STATE.workEnabled || mutCheckScheduled) return;
        mutCheckScheduled = true;
        setTimeout(() => {
            mutCheckScheduled = false;
            if (location.href !== lastKnownHref) {
                lastKnownHref = location.href;
                scheduleWorkBurst('url_change');
                return;
            }
            syncWorkModeNow({ forceReset: false });
        }, 120);
    });
    if (document.body || document.documentElement) {
        try {
            workObserver.observe(document.body || document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['aria-pressed', 'class']
            });
        } catch (_) {}
    }

    const uiKeepaliveTimer = setInterval(() => {
        if (!document.getElementById('mep-gemini-widget') && document.body) buildUI();
        if (location.href !== lastKnownHref) {
            lastKnownHref = location.href;
            if (STATE.workEnabled) scheduleWorkBurst('url_poll');
        } else if (STATE.workEnabled) {
            syncWorkModeNow({ forceReset: false });
        }
    }, 1500);

    window.__MEP_PSKILL_CLEANUP__ = () => {
        try { document.removeEventListener('paste', onPasteCapture, true); } catch (_) {}
        try { window.removeEventListener('keydown', onKeydownCapture, true); } catch (_) {}
        try { document.removeEventListener('click', onClickCapture, true); } catch (_) {}
        try { window.removeEventListener('popstate', onPopstate); } catch (_) {}
        try { workObserver.disconnect(); } catch (_) {}
        clearInterval(uiKeepaliveTimer);
        clearWorkBurstTimers();
        const old = document.getElementById('mep-gemini-widget');
        if (old) old.remove();
        window.__MEP_GEMINI_PSKILL_LOADED__ = false;
    };
})();
