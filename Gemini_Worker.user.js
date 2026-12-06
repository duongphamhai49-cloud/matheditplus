// ==UserScript==
// @name         MathEditPlus — Gemini Worker (Auto Multi-Tab DOM)
// @namespace    http://tampermonkey.net/
// @version      2.0.0
// @description  Worker chạy ngầm trên Gemini: Đính kèm ảnh DOM, dán prompt tự tag 4 skill, theo dõi Stop/Copy DOM, copy sạch không đụng Clipboard hệ thống.
// @author       MathEditPlus
// @match        https://gemini.google.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    if (window.__MEP_GEMINI_WORKER_LOADED__) return;
    window.__MEP_GEMINI_WORKER_LOADED__ = true;

    const SERVER = 'http://127.0.0.1:5055';
    const TAB_ID_KEY = 'mep_gemini_tab_id_v1';
    const MANUAL_PASTE_KEY = 'mep_gemini_manual_pskill_v1';

    function getTabId() {
        let id = '';
        try {
            id = sessionStorage.getItem(TAB_ID_KEY) || '';
            if (!id) {
                id = (crypto && crypto.randomUUID)
                    ? 'gem_' + crypto.randomUUID()
                    : 'gem_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
                sessionStorage.setItem(TAB_ID_KEY, id);
            }
        } catch (_) {
            id = 'gem_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
        }
        return id;
    }

    const TAB_ID = getTabId();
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
        slot: '?',
        connected: false,
        isBusy: false,
        abortRequested: false,
        manualEnabled: (() => {
            try { return localStorage.getItem(MANUAL_PASTE_KEY) !== 'false'; } catch (_) { return true; }
        })(),
        collapsed: true,
        statusText: 'Kết nối...'
    };

    function sleep(ms) {
        return new Promise((r) => setTimeout(r, ms));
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

    function postJSON(url, data, timeoutMs = 20000) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'POST',
                url,
                headers: { 'Content-Type': 'application/json' },
                data: JSON.stringify(data || {}),
                timeout: timeoutMs,
                onload: (res) => {
                    try {
                        resolve(JSON.parse(res.responseText || '{}'));
                    } catch (_) {
                        resolve({});
                    }
                },
                onerror: reject,
                ontimeout: reject
            });
        });
    }

    async function sendHeartbeat(statusText, currentId = '') {
        updateBadge(statusText);
        try {
            const res = await postJSON(`${SERVER}/worker/heartbeat`, {
                tab_id: TAB_ID,
                state: 'busy',
                status_text: statusText,
                current_id: currentId
            }, 4000);
            if (res && res.stop_flag) STATE.abortRequested = true;
        } catch (_) {}
    }

    function checkAbort() {
        if (STATE.abortRequested) {
            throw new Error('Đã dừng theo lệnh người dùng!');
        }
    }

    // ==========================================
    // HOOK CLIPBOARD NỀN (KHÔNG ĐỤNG CLIPBOARD HỆ THỐNG)
    // ==========================================
    const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    let captureCopyActive = false;
    let capturedCopyText = '';

    function installClipboardInterceptor() {
        if (pageWin.__MEP_CLIPBOARD_HOOKED__) return;
        pageWin.__MEP_CLIPBOARD_HOOKED__ = true;

        try {
            const ClipProto = pageWin.Clipboard && pageWin.Clipboard.prototype;
            if (ClipProto) {
                const origWriteText = ClipProto.writeText;
                if (typeof origWriteText === 'function') {
                    ClipProto.writeText = function (text) {
                        if (captureCopyActive) {
                            capturedCopyText = String(text || '');
                            return Promise.resolve();
                        }
                        return origWriteText.call(this, text);
                    };
                }
                const origWrite = ClipProto.write;
                if (typeof origWrite === 'function') {
                    ClipProto.write = async function (items) {
                        if (captureCopyActive && Array.isArray(items)) {
                            for (const item of items) {
                                try {
                                    if (item && Array.isArray(item.types) && item.types.includes('text/plain')) {
                                        const blob = await item.getType('text/plain');
                                        capturedCopyText = await blob.text();
                                        return;
                                    }
                                } catch (_) {}
                            }
                            return;
                        }
                        return origWrite.call(this, items);
                    };
                }
            }
        } catch (_) {}

        try {
            const doc = pageWin.document || document;
            doc.addEventListener('copy', (ev) => {
                if (!captureCopyActive || !ev.clipboardData) return;
                const txt = ev.clipboardData.getData('text/plain');
                if (txt) {
                    capturedCopyText = txt;
                    ev.preventDefault();
                }
            }, true);
        } catch (_) {}
    }
    installClipboardInterceptor();

    // ==========================================
    // TÌM EDITOR, MENTION PANEL & CLICK HELPERS
    // ==========================================
    const EDITOR_SELECTORS = [
        'rich-textarea div.ql-editor[contenteditable="true"][role="textbox"]',
        'rich-textarea div.ql-editor[contenteditable="true"]',
        'rich-textarea [contenteditable="true"]',
        'div.ql-editor.textarea[contenteditable="true"]',
        'div.ql-editor[contenteditable="true"][role="textbox"]'
    ];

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

    function clearEditorContent(editor) {
        if (!editor) return;
        focusEditor(editor);
        try {
            document.execCommand('selectAll', false, null);
            document.execCommand('delete', false, null);
        } catch (_) {}
        if ((editor.textContent || '').trim() !== '') {
            editor.textContent = '';
            try {
                editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward', data: '' }));
            } catch (_) {
                editor.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }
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

    // ==========================================
    // PARSE & AUTO-TAG SKILL MENTIONS
    // ==========================================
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

        const all = Array.from(panel.querySelectorAll('[role="option"], [role="menuitem"], [role="listitem"], button, mat-option, li'))
            .filter((el) => isElementVisible(el) && !isExcludedOption(el));
        return all;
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
            checkAbort();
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

    function countMatchedChipsInEditor(editor, expectedSkills) {
        let chips = Array.from(editor.querySelectorAll('span.inline-chip'));
        if (chips.length === 0) {
            chips = Array.from(editor.querySelectorAll('[data-at-mention-chip="true"]'));
        }
        const foundCounts = new Map();
        for (const c of chips) {
            const pill = c.querySelector('[data-doc-chip-title], [data-at-mention-chip="true"]') || c;
            const raw = (c.getAttribute('data-chip-raw-text') || pill.getAttribute('data-doc-chip-title') || pill.textContent || '').trim().toLowerCase();
            const norm = stripAtPrefix(raw);
            if (norm) foundCounts.set(norm, (foundCounts.get(norm) || 0) + 1);
        }
        const expectedCounts = new Map();
        for (const sk of expectedSkills) {
            const k = sk.toLowerCase();
            expectedCounts.set(k, (expectedCounts.get(k) || 0) + 1);
        }
        let hits = 0;
        for (const [sk, need] of expectedCounts.entries()) {
            hits += Math.min(need, foundCounts.get(sk) || 0);
        }
        return hits;
    }

    // ==========================================
    // GEMINI WORKER CORE ACTIONS (CHẠY NGẦM 100%)
    // ==========================================
    function dataUrlToFile(dataUrl, filename = 'question.png') {
        const parts = dataUrl.split(',');
        const mimeMatch = parts[0].match(/:(.*?);/);
        const mime = mimeMatch ? mimeMatch[1] : 'image/png';
        const bin = atob(parts[1]);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return new File([arr], filename, { type: mime });
    }

    function hasAttachmentPreview() {
        return !!document.querySelector('uploader-file-preview, gem-media-attachment, .text-input-field.with-file-preview, [aria-label="Xoá tệp đính kèm"]');
    }

    function findSendButton() {
        const container = document.querySelector('div[data-test-id="send-button-container"]');
        if (container) {
            const btn = container.querySelector('button[aria-label*="Gửi"], button[aria-label*="Send"], button:has(mat-icon[fonticon="arrow_upward"]), button');
            if (btn && isElementVisible(btn)) {
                const icon = btn.querySelector('mat-icon');
                const iconName = icon ? (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '') : '';
                if (iconName !== 'stop') return btn;
            }
        }
        return null;
    }

    function isGeminiGenerating() {
        if (document.querySelector('pending-request, thinking-dots-animation, .gpi-static-text-loader')) {
            for (const el of document.querySelectorAll('pending-request, thinking-dots-animation, .gpi-static-text-loader')) {
                if (isElementVisible(el)) return true;
            }
        }
        const sendContainer = document.querySelector('div[data-test-id="send-button-container"]');
        if (sendContainer) {
            if (sendContainer.querySelector('gem-icon-button.stop, button[aria-label*="Ngừng"], button[aria-label*="Stop"], mat-icon[fonticon="stop"], mat-icon[data-mat-icon-name="stop"]')) {
                return true;
            }
        }
        const stopBtn = document.querySelector('button[aria-label*="Ngừng tạo câu trả lời"], button[aria-label*="Stop generating"]');
        return !!(stopBtn && isElementVisible(stopBtn));
    }

    function findCopyButtonForResponse(respEl) {
        if (!respEl) return null;
        const selectors = [
            'copy-button button[aria-label*="Sao chép"]',
            'copy-button button[aria-label*="Copy"]',
            'copy-button button',
            'button[aria-label="Sao chép"]',
            'button:has(mat-icon[fonticon="copy"]):not([aria-label*="mã"]):not([aria-label*="code" i])'
        ];
        for (const sel of selectors) {
            try {
                for (const b of respEl.querySelectorAll(sel)) {
                    if (isElementVisible(b)) return b;
                }
            } catch (_) {}
        }
        return null;
    }

    async function ensureCleanNewChat() {
        const editor = findGeminiEditor(null);
        const hasResponses = document.querySelectorAll('model-response, pending-request').length > 0;
        const hasChips = hasAttachmentPreview();
        const hasText = editor && (editor.textContent || '').trim().length > 0;

        if (!hasResponses && !hasChips && !hasText && editor) {
            return editor;
        }

        let newChatLink = Array.from(document.querySelectorAll('a[aria-label="Cuộc trò chuyện mới"], a[data-test-id="side-nav-sparkle-button"]'))
            .find(isElementVisible);

        if (!newChatLink) {
            const menuBtn = document.querySelector('button[aria-label="Trình đơn chính"], [data-test-id="side-nav-menu-button"] button');
            if (menuBtn && isElementVisible(menuBtn)) {
                clickElement(menuBtn);
                await sleep(250);
            }
            newChatLink = Array.from(document.querySelectorAll('a[aria-label="Cuộc trò chuyện mới"], a[data-test-id="side-nav-sparkle-button"]'))
                .find(isElementVisible);
        }

        if (newChatLink) {
            clickElement(newChatLink);
        } else {
            history.pushState({}, '', '/app?hl=vi');
            window.dispatchEvent(new PopStateEvent('popstate'));
        }

        const freshEditor = await waitForCondition(() => {
            const ed = findGeminiEditor(null);
            const stillHasResp = document.querySelectorAll('model-response, pending-request').length > 0;
            if (ed && !stillHasResp && !hasAttachmentPreview()) return ed;
            return null;
        }, 7000, document.body);

        const targetEd = freshEditor || findGeminiEditor(null);
        if (!targetEd) throw new Error('Không mở được khung chat mới trên Gemini!');
        if ((targetEd.textContent || '').trim() !== '') clearEditorContent(targetEd);
        return targetEd;
    }

    async function attachImageToGemini(editor, dataUrl) {
        const file = dataUrlToFile(dataUrl, 'question.png');

        // Thử 1: Dispatch ClipboardEvent paste file thẳng vào .ql-editor
        try {
            focusEditor(editor);
            const dt = new DataTransfer();
            dt.items.add(file);
            editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
            const pastedOk = await waitForCondition(() => hasAttachmentPreview(), 900, document.body);
            if (pastedOk) {
                await waitForCondition(() => findSendButton() && !findSendButton().disabled, 4000, document.body);
                return;
            }
        } catch (_) {}

        // Thử 2: Click nút '+' mở input[type="file"]
        let fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
        if (fileInputs.length === 0) {
            const plusBtn = Array.from(document.querySelectorAll('simplified-input-menu button, button[aria-label*="tải lên"], button[aria-label*="Upload"]'))
                .find(isElementVisible);
            if (plusBtn) {
                clickElement(plusBtn);
                await waitForCondition(() => document.querySelectorAll('input[type="file"]').length > 0, 2000, document.body);
                fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
            }
        }
        if (fileInputs.length === 0) {
            throw new Error('Không tìm thấy <input type="file"> để đính kèm ảnh lên Gemini!');
        }

        const dt2 = new DataTransfer();
        dt2.items.add(file);
        const inp = fileInputs[0];
        inp.files = dt2.files;
        inp.dispatchEvent(new Event('change', { bubbles: true }));
        inp.dispatchEvent(new Event('input', { bubbles: true }));

        // Đóng menu '+' nếu còn mở
        dispatchKey(document.body, 'keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27 });

        const previewReady = await waitForCondition(() => hasAttachmentPreview(), 8000, document.body);
        if (!previewReady) {
            throw new Error('Không thấy khung preview ảnh sau khi nạp tệp vào Gemini!');
        }
        await waitForCondition(() => {
            const btn = findSendButton();
            return btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true';
        }, 5000, document.body);
    }

    async function fillPromptAndVerifySkills(editor, promptText) {
        const parsed = parsePromptSegments(promptText);
        const expectedSkills = parsed.segments.filter((s) => s.type === 'skill').map((s) => s.name);
        clearEditorContent(editor);

        // Thử dán nhanh trước xem Gemini bản hiện tại có tự biến @skill thành chip không
        if (expectedSkills.length > 0) {
            let pastedNatively = false;
            try {
                focusEditor(editor);
                const dt = new DataTransfer();
                dt.setData('text/plain', promptText);
                const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
                editor.dispatchEvent(ev);
                await sleep(160);
                if ((editor.textContent || '').trim().length > 0) pastedNatively = true;
            } catch (_) {}

            if (pastedNatively && countMatchedChipsInEditor(editor, expectedSkills) >= expectedSkills.length) {
                return;
            }
            // Nếu dán thẳng chưa tạo đủ chip -> xóa và tag tuần tự chuẩn #at-mentions-v2-panel
            clearEditorContent(editor);
            await sleep(40);
            await tagPromptWithSkills(editor, parsed.segments);
        } else {
            insertTextAtCaret(editor, promptText);
        }
    }

    function extractMarkdownFromDom(respEl) {
        if (!respEl) return '';
        const mdRoot = respEl.querySelector('.markdown-main-panel, .markdown, message-content') || respEl;
        const lines = [];

        function walkInline(node) {
            if (!node) return '';
            if (node.nodeType === 3) return node.textContent;
            if (node.nodeType !== 1) return '';
            const tag = node.tagName.toLowerCase();
            if (node.classList && (node.classList.contains('katex-mathml') || node.classList.contains('visually-hidden'))) {
                const ann = node.querySelector('annotation[encoding="application/x-tex"]');
                if (ann) return '$' + ann.textContent.trim() + '$';
                return '';
            }
            if (node.classList && node.classList.contains('katex')) {
                const ann = node.querySelector('annotation[encoding="application/x-tex"]');
                if (ann) return '$' + ann.textContent.trim() + '$';
            }
            if (tag === 'br') return '\n';
            let inner = '';
            for (const ch of node.childNodes) inner += walkInline(ch);
            if (tag === 'strong' || tag === 'b') return '**' + inner + '**';
            if (tag === 'em' || tag === 'i') return '_' + inner + '_';
            if (tag === 'code' && !node.closest('pre')) return '`' + inner + '`';
            return inner;
        }

        function walkBlock(node) {
            if (!node || node.nodeType !== 1) return;
            const tag = node.tagName.toLowerCase();
            if (/^h[1-6]$/.test(tag)) {
                const level = parseInt(tag[1], 10);
                lines.push('#'.repeat(level) + ' ' + walkInline(node).trim());
                return;
            }
            if (tag === 'pre') {
                const codeEl = node.querySelector('code') || node;
                const cls = (codeEl.className || '').toLowerCase();
                let lang = 'latex';
                const m = /language-([a-z0-9_-]+)/i.exec(cls);
                if (m) lang = m[1];
                const codeTxt = (codeEl.textContent || '').replace(/\r\n?/g, '\n').trim();
                lines.push('```' + lang + '\n' + codeTxt + '\n```');
                return;
            }
            if (tag === 'ul' || tag === 'ol') {
                let idx = 1;
                for (const li of node.children) {
                    if (li.tagName && li.tagName.toLowerCase() === 'li') {
                        const prefix = tag === 'ol' ? `${idx}. ` : '- ';
                        lines.push(prefix + walkInline(li).trim());
                        idx++;
                    }
                }
                return;
            }
            if (tag === 'p') {
                const txt = walkInline(node).trim();
                if (txt) lines.push(txt);
                return;
            }
            for (const ch of node.children) walkBlock(ch);
        }

        walkBlock(mdRoot);
        return lines.join('\n\n').trim() || (mdRoot.innerText || mdRoot.textContent || '').trim();
    }

    async function captureResponseMarkdown(respEl) {
        const copyBtn = findCopyButtonForResponse(respEl);
        if (copyBtn) {
            capturedCopyText = '';
            captureCopyActive = true;
            try {
                copyBtn.click();
                for (let i = 0; i < 16; i++) {
                    if (capturedCopyText.trim()) break;
                    await sleep(40);
                }
            } finally {
                captureCopyActive = false;
            }
            if (capturedCopyText.trim()) {
                return capturedCopyText.trim();
            }
        }
        return extractMarkdownFromDom(respEl);
    }

    async function processQuestion(payload) {
        const qid = payload.question_id || '';
        const image = payload.image || '';
        const prompt = payload.prompt || '';
        const timeoutMs = Number(payload.timeout_ms || 210000);

        STATE.abortRequested = false;
        await sendHeartbeat(`Tạo chat mới (${qid})`, qid);
        const editor = await ensureCleanNewChat();
        checkAbort();

        if (image) {
            await sendHeartbeat(`Nạp ảnh (${qid})`, qid);
            await attachImageToGemini(editor, image);
            checkAbort();
        }

        await sendHeartbeat(`Tag 4 skill (${qid})`, qid);
        await fillPromptAndVerifySkills(editor, prompt);
        checkAbort();

        await sendHeartbeat(`Gửi lệnh (${qid})`, qid);
        const prevResponses = document.querySelectorAll('model-response').length;
        let sendBtn = findSendButton();
        if (!sendBtn) throw new Error('Không thấy nút Gửi tin nhắn trên Gemini!');
        clickElement(sendBtn);

        // Chờ xác nhận Gemini thực sự bắt đầu sinh
        let started = false;
        const startWaitBegin = Date.now();
        while (Date.now() - startWaitBegin < 12000) {
            checkAbort();
            if (isGeminiGenerating() || document.querySelectorAll('model-response').length > prevResponses) {
                started = true;
                break;
            }
            if (Date.now() - startWaitBegin > 2000) {
                const retryBtn = findSendButton();
                if (retryBtn && !retryBtn.disabled && (editor.textContent || '').trim().length > 0) {
                    clickElement(retryBtn);
                }
            }
            await sleep(200);
        }
        if (!started) {
            throw new Error('Gemini chưa chuyển sang trạng thái đang trả lời sau khi bấm Gửi!');
        }

        // Chờ hoàn thành bằng DOM (Stop biến mất + Copy xuất hiện + nội dung ổn định)
        await sendHeartbeat(`Đang sinh lời giải (${qid})`, qid);
        const genStart = Date.now();
        let lastLen = -1;
        let stableTicks = 0;
        let lastHb = 0;
        let completedResp = null;

        while (Date.now() - genStart < timeoutMs) {
            checkAbort();
            if (Date.now() - lastHb > 3000) {
                lastHb = Date.now();
                const secs = Math.round((Date.now() - genStart) / 1000);
                await sendHeartbeat(`Gemini đang xử lý ${qid} (${secs}s)...`, qid);
            }

            const responses = document.querySelectorAll('model-response');
            const latestResp = responses.length > prevResponses ? responses[responses.length - 1] : null;
            if (latestResp) {
                const infoText = (latestResp.querySelector('response-info-line')?.textContent || '').toLowerCase();
                if (infoText.includes('bạn đã dừng') || infoText.includes('stopped')) {
                    throw new Error('Phản hồi Gemini đã bị dừng giữa chừng.');
                }
            }

            if (!isGeminiGenerating() && latestResp) {
                const copyBtn = findCopyButtonForResponse(latestResp);
                const mdEl = latestResp.querySelector('.markdown-main-panel, .markdown, message-content');
                const txt = (mdEl ? mdEl.textContent : latestResp.textContent || '').trim();
                const curLen = txt.length;
                if (copyBtn && curLen > 0) {
                    if (curLen === lastLen) stableTicks++;
                    else {
                        stableTicks = 0;
                        lastLen = curLen;
                    }
                    if (stableTicks >= 1) {
                        completedResp = latestResp;
                        break;
                    }
                }
            }
            await sleep(280);
        }

        if (!completedResp) {
            throw new Error(`Timeout ${Math.round(timeoutMs / 1000)}s khi chờ Gemini trả lời xong câu ${qid}!`);
        }

        await sendHeartbeat(`Đọc kết quả (${qid})`, qid);
        const output = await captureResponseMarkdown(completedResp);
        if (!output || !output.trim()) {
            throw new Error('Không lấy được nội dung trả lời từ Gemini!');
        }

        // Dọn về chat mới để tab sẵn sàng cho câu tiếp theo
        try {
            await ensureCleanNewChat();
        } catch (_) {}

        return output;
    }

    // ==========================================
    // LONG-POLL WORKER LOOP
    // ==========================================
    async function workerLoop() {
        while (true) {
            if (STATE.isBusy) {
                await sleep(250);
                continue;
            }
            try {
                const res = await postJSON(`${SERVER}/worker/poll`, {
                    role: 'gemini',
                    tab_id: TAB_ID,
                    state: 'idle',
                    status_text: 'Sẵn sàng',
                    url: location.href,
                    timeout: 12
                }, 16000);

                if (res && res.slot) STATE.slot = res.slot;
                STATE.connected = !(res && res.error);

                if (res && res.command) {
                    const cmd = res.command;
                    if (cmd.action === 'abort') {
                        STATE.abortRequested = true;
                        continue;
                    }
                    if (cmd.action === 'process_question') {
                        STATE.isBusy = true;
                        updateBadge(`Đang xử lý ${(cmd.payload || {}).question_id || ''}`);
                        try {
                            const out = await processQuestion(cmd.payload || {});
                            await postJSON(`${SERVER}/worker/done`, {
                                tab_id: TAB_ID,
                                session: cmd.session,
                                ok: true,
                                data: { output: out }
                            });
                            updateBadge(`Xong ${(cmd.payload || {}).question_id || ''}`);
                        } catch (err) {
                            try {
                                await postJSON(`${SERVER}/worker/done`, {
                                    tab_id: TAB_ID,
                                    session: cmd.session,
                                    ok: false,
                                    error: err.message
                                });
                            } catch (_) {}
                            updateBadge(`Lỗi: ${err.message.slice(0, 26)}`);
                        } finally {
                            STATE.isBusy = false;
                        }
                    }
                } else {
                    updateBadge('Rảnh');
                }
            } catch (_) {
                STATE.connected = false;
                updateBadge('Mất server');
                await sleep(1500);
            }
        }
    }

    // Hỗ trợ dán thủ công @skill khi người dùng thao tác tay trên tab Gemini
    document.addEventListener('paste', (event) => {
        if (!STATE.manualEnabled || STATE.isBusy) return;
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
    }, true);

    // ==========================================
    // QUÉT DOM & GIAO DIỆN GỌN (100% Trusted-Types Safe)
    // ==========================================
    const uiRefs = {};

    function applyStyle(el, styles) {
        Object.assign(el.style, styles);
        return el;
    }

    function updateBadge(msg) {
        STATE.statusText = msg;
        if (!uiRefs.toggleBadge) return;
        const prefix = STATE.connected ? `G${STATE.slot}` : 'G?';
        uiRefs.toggleBadge.textContent = (STATE.isBusy ? '⏳ ' : '') + `${prefix} • ${msg}`;
        applyStyle(uiRefs.toggleBadge, {
            backgroundColor: !STATE.connected ? '#7f1d1d' : (STATE.isBusy ? '#d97706' : (STATE.manualEnabled ? '#0b57d0' : '#444746')),
            color: '#ffffff'
        });
        if (uiRefs.expandBtn) uiRefs.expandBtn.textContent = STATE.collapsed ? '▲' : '▼';
        if (uiRefs.body) uiRefs.body.style.display = STATE.collapsed ? 'none' : 'flex';
        if (uiRefs.domStatus) uiRefs.domStatus.textContent = STATE.statusText;
    }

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
        const lines = ['=== MATHEDITPLUS GEMINI WORKER DOM ===', `Tab ID: ${TAB_ID} (Slot ${STATE.slot})`, `URL: ${location.href}`];
        const ed = findGeminiEditor(null);
        lines.push(`Editor: ${ed ? describeEl(ed) : 'NONE'}`);
        const resps = document.querySelectorAll('model-response');
        lines.push(`ModelResponses: ${resps.length} | Generating: ${isGeminiGenerating()}`);
        if (resps.length > 0) {
            const last = resps[resps.length - 1];
            const copyB = findCopyButtonForResponse(last);
            lines.push(`Latest CopyBtn: ${copyB ? describeEl(copyB) : 'NONE'}`);
        }
        const report = lines.join('\n');
        try { GM_setClipboard(report, 'text'); } catch (_) {}
        try { await postJSON(`${SERVER}/gemini/dom-dump`, { dump: report }); } catch (_) {}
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
            minWidth: '132px',
            padding: '8px',
            borderRadius: '10px',
            backgroundColor: '#ffffff',
            color: '#1f1f1f',
            border: '1px solid #dadce0',
            boxShadow: '0 4px 14px rgba(0,0,0,0.16)'
        });

        const scanBtn = document.createElement('button');
        scanBtn.type = 'button';
        scanBtn.textContent = '🔍 Quét DOM';
        applyStyle(scanBtn, {
            padding: '5px 10px',
            borderRadius: '8px',
            border: '1px solid #dadce0',
            backgroundColor: '#ffffff',
            color: '#1f1f1f',
            cursor: 'pointer',
            fontSize: '11px',
            fontWeight: '600'
        });
        scanBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            scanAndCopyDom();
        });

        const domStatus = document.createElement('div');
        applyStyle(domStatus, { fontSize: '10px', color: '#5f6368', textAlign: 'center' });
        domStatus.textContent = STATE.statusText;

        body.appendChild(scanBtn);
        body.appendChild(domStatus);

        const pillBar = document.createElement('div');
        applyStyle(pillBar, {
            display: 'flex',
            alignItems: 'center',
            borderRadius: '999px',
            overflow: 'hidden',
            boxShadow: '0 2px 10px rgba(0,0,0,0.2)'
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
            updateBadge(STATE.manualEnabled ? 'Rảnh' : 'Tắt dán tay');
        });

        const expandBtn = document.createElement('button');
        expandBtn.type = 'button';
        applyStyle(expandBtn, {
            border: 'none',
            borderLeft: '1px solid rgba(255,255,255,0.25)',
            padding: '5px 7px',
            backgroundColor: '#303134',
            color: '#ffffff',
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

        uiRefs.root = root;
        uiRefs.body = body;
        uiRefs.domStatus = domStatus;
        uiRefs.toggleBadge = toggleBadge;
        uiRefs.expandBtn = expandBtn;

        mount.appendChild(root);
        updateBadge(STATE.statusText);
    }

    buildUI();
    setInterval(() => {
        if (!document.getElementById('mep-gemini-widget')) buildUI();
    }, 3000);
    workerLoop();
})();
