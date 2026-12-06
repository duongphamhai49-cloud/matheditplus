// ==UserScript==
// @name         MathEditPlus — LMS Worker (Full Auto DOM)
// @namespace    http://tampermonkey.net/
// @version      2.1.0
// @description  Worker chạy ngầm trên LotusLMS: Tìm ID, chụp đề DOM, mở Edit, tự điền + chèn ảnh TikZ + bấm Cập nhật & xác nhận lưu xong.
// @author       MathEditPlus
// @match        https://*.lotuslms.com/*
// @match        https://daymai.vn/*
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @connect      localhost
// @require      https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    if (window.__MEP_LMS_WORKER_LOADED__) return;
    window.__MEP_LMS_WORKER_LOADED__ = true;

    const SERVER = 'http://127.0.0.1:5055';
    const TAB_ID_KEY = 'mep_lms_tab_id_v1';

    function getTabId() {
        let id = '';
        try {
            id = sessionStorage.getItem(TAB_ID_KEY) || '';
            if (!id) {
                id = (crypto && crypto.randomUUID)
                    ? 'lms_' + crypto.randomUUID()
                    : 'lms_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
                sessionStorage.setItem(TAB_ID_KEY, id);
            }
        } catch (_) {
            id = 'lms_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
        }
        return id;
    }

    const TAB_ID = getTabId();
    const INDEX_MAPPING = {
        TRAC_NGHIEM: { debai: 0, goiy: 5, loigiai: 6 },
        DUNG_SAI: { debai: 0, goiy: 1, loigiai: 2 },
        DIEN_DAPAN: { debai: 0, goiy: 1, loigiai: 2 }
    };

    let isBusy = false;
    let badge = null;

    function sleep(ms) {
        return new Promise((r) => setTimeout(r, ms));
    }

    function nextFrames(count = 2) {
        return new Promise((resolve) => {
            const step = (n) => {
                if (n <= 0) {
                    resolve();
                    return;
                }
                if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => step(n - 1));
                } else {
                    setTimeout(() => step(n - 1), 16);
                }
            };
            step(count);
        });
    }

    function log(msg) {
        console.log(`[MEP LMS] ${msg}`);
    }

    function warn(msg) {
        console.warn(`[MEP LMS] ⚠️ ${msg}`);
    }

    function setBadge(text, color) {
        if (badge) {
            badge.textContent = text;
            badge.style.color = color || '#3b82f6';
            badge.style.borderColor = color || '#3b82f6';
        }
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
        try {
            await postJSON(`${SERVER}/worker/heartbeat`, {
                tab_id: TAB_ID,
                state: 'busy',
                status_text: statusText,
                current_id: currentId
            }, 4000);
        } catch (_) {}
    }

    function sendRemoteLog(message, level = 'INFO') {
        try {
            postJSON(`${SERVER}/worker/log`, { role: 'LMS', message, level }, 4000).catch(() => {});
        } catch (_) {}
    }

    // ==========================================
    // DOM CLICK & REACT INPUT HELPERS
    // ==========================================
    function simulateClick(element) {
        if (!element) return;
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const baseInit = {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            screenX: x,
            screenY: y,
            button: 0,
            buttons: 1
        };
        try {
            element.dispatchEvent(new PointerEvent('pointerdown', { ...baseInit, pointerId: 1, pointerType: 'mouse' }));
        } catch (_) {}
        element.dispatchEvent(new MouseEvent('mousedown', { ...baseInit, detail: 1 }));
        try {
            element.dispatchEvent(new PointerEvent('pointerup', { ...baseInit, pointerId: 1, pointerType: 'mouse' }));
        } catch (_) {}
        element.dispatchEvent(new MouseEvent('mouseup', { ...baseInit, detail: 1 }));
        element.dispatchEvent(new MouseEvent('click', { ...baseInit, detail: 1 }));
    }

    function simulateDoubleClick(element) {
        if (!element) return;
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const baseInit = {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
            screenX: x,
            screenY: y,
            button: 0,
            buttons: 1
        };
        for (const detail of [1, 2]) {
            try {
                element.dispatchEvent(new PointerEvent('pointerdown', { ...baseInit, pointerId: 1, pointerType: 'mouse' }));
            } catch (_) {}
            element.dispatchEvent(new MouseEvent('mousedown', { ...baseInit, detail }));
            try {
                element.dispatchEvent(new PointerEvent('pointerup', { ...baseInit, pointerId: 1, pointerType: 'mouse' }));
            } catch (_) {}
            element.dispatchEvent(new MouseEvent('mouseup', { ...baseInit, detail }));
            element.dispatchEvent(new MouseEvent(detail === 1 ? 'click' : 'dblclick', { ...baseInit, detail }));
        }
    }

    function clickElementThoroughly(el) {
        if (!el) return;
        const linkEl = el.matches('a') ? el : (el.querySelector('a') || el.closest('a'));
        const svgEl = el.querySelector('svg') || (el.matches('svg') ? el : null);
        const mouseEvents = ['mouseenter', 'mouseover', 'mousedown', 'pointerdown', 'mouseup', 'pointerup', 'click'];
        for (const evt of mouseEvents) {
            try {
                el.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, buttons: 1 }));
            } catch (_) {}
        }
        if (linkEl && linkEl !== el) {
            for (const evt of mouseEvents) {
                try {
                    linkEl.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, buttons: 1 }));
                } catch (_) {}
            }
        }
        if (svgEl && svgEl !== el) {
            for (const evt of mouseEvents) {
                try {
                    svgEl.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, buttons: 1 }));
                } catch (_) {}
            }
        }
        try { if (linkEl) linkEl.click(); } catch (_) {}
        try { el.click(); } catch (_) {}
    }

    function setReactValue(element, value) {
        if (!element) return;
        const lastValue = element.value;
        const proto = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (nativeSetter) nativeSetter.call(element, value);
        else element.value = value;
        element.setAttribute('value', value);
        const tracker = element._valueTracker;
        if (tracker) tracker.setValue(lastValue);
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function setInlineEditValue(element, value) {
        if (!element) return;
        const lastValue = element.value || '';
        try { element.focus({ preventScroll: true }); } catch (_) { try { element.focus(); } catch (__) {} }
        try { if (typeof element.select === 'function') element.select(); } catch (_) {}

        const proto = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (nativeSetter) {
            try { nativeSetter.call(element, value); } catch (_) { element.value = value; }
        } else {
            element.value = value;
        }
        try {
            const tracker = element._valueTracker;
            if (tracker) tracker.setValue(lastValue === value ? lastValue + '\u200B' : lastValue);
        } catch (_) {}
        try {
            element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
        } catch (_) {
            element.dispatchEvent(new Event('input', { bubbles: true }));
        }
        element.dispatchEvent(new Event('change', { bubbles: true }));
        try {
            const propsKey = Object.keys(element).find((k) => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'));
            const rProps = propsKey ? element[propsKey] : null;
            if (rProps && typeof rProps.onChange === 'function') {
                rProps.onChange({ target: element, currentTarget: element, type: 'change', bubbles: true });
            }
        } catch (_) {}
    }

    function isElementVisible(el) {
        if (!el || !el.isConnected) return false;
        if (el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
        try {
            const st = window.getComputedStyle(el);
            if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
        } catch (_) {}
        if (el.closest('.ant-tabs-tabpane-inactive, .d-none, [hidden], [aria-hidden="true"], #lms-note-card, #mep-lms-hud')) {
            return false;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const tabPane = el.closest('.ant-tabs-tabpane');
        if (tabPane) {
            if (tabPane.classList.contains('ant-tabs-tabpane-inactive') || tabPane.getAttribute('aria-hidden') === 'true') {
                return false;
            }
            if (!tabPane.classList.contains('ant-tabs-tabpane-active') && tabPane.closest('.ant-tabs-content-animated')) {
                const vw = window.innerWidth || document.documentElement.clientWidth || 1920;
                const paneRect = tabPane.getBoundingClientRect();
                if (paneRect.right <= -20 || paneRect.left >= vw + 100) return false;
            }
        }
        return true;
    }

    function setSearchReactInputValue(element, value) {
        if (!element) return;
        const lastValue = element.value || '';
        try {
            const wrap = element.closest('.ant-input-affix-wrapper');
            const clearBtn = wrap ? wrap.querySelector('.ant-input-clear-icon') : null;
            if (lastValue && clearBtn && isElementVisible(clearBtn)) {
                clearBtn.click();
            }
        } catch (_) {}

        try { element.focus(); } catch (_) {}
        try { element.click(); } catch (_) {}

        // 1. Native Blink text replacement works seamlessly across Isolated/Page worlds
        try {
            if (typeof element.select === 'function') element.select();
            document.execCommand('insertText', false, value);
        } catch (_) {}

        // 2. React 15/16/17/18 + Ant Design controlled fallback & double-dispatch (matching LMS_FindOpen)
        if (element.value !== value) {
            const proto = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
            const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (nativeSetter) {
                try { nativeSetter.call(element, value); } catch (_) { element.value = value; }
            } else {
                element.value = value;
            }
        }
        element.value = value;
        element.setAttribute('value', value);
        try {
            const tracker = element._valueTracker;
            if (tracker) tracker.setValue(lastValue);
        } catch (_) {}

        try {
            element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
        } catch (_) {
            element.dispatchEvent(new Event('input', { bubbles: true }));
        }
        element.dispatchEvent(new Event('change', { bubbles: true }));
        element.dispatchEvent(new Event('blur', { bubbles: true }));
    }

    function setReactValue(element, value) {
        setSearchReactInputValue(element, value);
    }

    async function closeAnyOpenEditModal() {
        const visibleModal = Array.from(document.querySelectorAll('.ant-modal-wrap, .ant-modal')).find((m) => {
            return isElementVisible(m) && !!m.querySelector('.wrapper-quill, .ql-editor');
        });
        if (!visibleModal) return;
        const cancelBtn = Array.from(visibleModal.querySelectorAll('button')).find((b) => {
            if (!isElementVisible(b)) return false;
            const t = (b.textContent || '').trim().toLowerCase();
            return t === 'hủy' || t === 'đóng' || t === 'cancel' || t === 'close';
        });
        if (cancelBtn) {
            cancelBtn.click();
            await sleep(250);
        }
        const closeX = visibleModal.querySelector('.ant-modal-close');
        if (closeX && isElementVisible(closeX)) {
            closeX.click();
            await sleep(250);
        }
    }

    function findSearchInput() {
        const exactInputSelector = 'div.ant-col.ant-form-item-control-wrapper:nth-of-type(2) > div.ant-form-item-control > span.ant-form-item-children > input.ant-input';
        const exactEl = document.querySelector(exactInputSelector);
        if (exactEl && isElementVisible(exactEl)) {
            return { el: exactEl, reason: 'exactSelector' };
        }

        const allInputs = Array.from(document.querySelectorAll('input.ant-input, .question-bank-search input, input[type="text"], input[type="search"], input:not([type])'))
            .filter((el) => isElementVisible(el) && !el.closest('table, .ant-modal'));

        let best = null;
        let bestScore = -1;
        for (const el of allInputs) {
            let score = 0;
            const ph = (el.placeholder || '').toLowerCase();
            const itemWrap = el.closest('.ant-form-item, .form-group, .col-md-3, .col-md-4, .question-bank-search__config');
            const labelTxt = itemWrap ? (itemWrap.textContent || '').toLowerCase() : '';
            if (ph.includes('mã') || ph.includes('id câu hỏi') || ph.includes('nhập mã')) score += 40;
            else if (ph.includes('tìm') || ph.includes('nhập') || ph.includes('search') || ph.includes('id')) score += 25;
            if (labelTxt.includes('mã câu hỏi') || labelTxt.includes('id câu hỏi') || labelTxt.includes('id')) score += 20;
            if (el.closest('.question-bank-search, .content-manager-container')) score += 10;
            if (score > bestScore) {
                bestScore = score;
                best = el;
            }
        }
        if (best) return { el: best, reason: `scored(${bestScore}, ph="${best.placeholder || ''}")` };
        if (exactEl) return { el: exactEl, reason: 'exactSelectorUnchecked' };
        return { el: null, reason: 'none' };
    }

    function findSearchButton(searchInput) {
        const exactBtn = document.querySelector('div.form-button-groups:nth-of-type(2) > div.ui-form-control.m-t-15 > div > button.btn-primary.btn');
        if (exactBtn && isElementVisible(exactBtn)) return { el: exactBtn, reason: 'exactBtn' };

        const bankSubmitBtn = document.querySelector('.question-bank-search__submit button.btn-primary, .question-bank-search__submit button.ant-btn-primary, .question-bank-search__submit button');
        if (bankSubmitBtn && isElementVisible(bankSubmitBtn)) return { el: bankSubmitBtn, reason: 'question-bank-search__submit' };

        const scope = searchInput ? (searchInput.closest('.ant-tabs-tabpane, form, .ant-form, .content-manager-container, main') || document) : document;
        const scopedBtns = Array.from(scope.querySelectorAll('button')).filter(isElementVisible);
        const byText = scopedBtns.find((btn) => {
            const txt = (btn.textContent || '').trim().toLowerCase();
            return txt.includes('tìm kiếm') || txt.includes('tìm') || txt.includes('search');
        });
        if (byText) return { el: byText, reason: `scopedBtn("${byText.textContent.trim()}")` };

        const globalBtns = Array.from(document.querySelectorAll('button')).filter(isElementVisible);
        const gBtn = globalBtns.find((btn) => {
            const txt = (btn.textContent || '').trim().toLowerCase();
            return txt.includes('tìm kiếm') || txt.includes('search');
        }) || exactBtn;
        return { el: gBtn || null, reason: gBtn ? 'globalBtn' : 'enterKeyFallback' };
    }

    function getSearchResultSignature(questionId) {
        const rows = Array.from(document.querySelectorAll('tr.ant-table-row, table.tw-table tbody tr, table.tw-table tr:not(:first-child)')).filter(isElementVisible);
        const panels = Array.from(document.querySelectorAll('div.question-panel, div[id^="question-wrapper-id-"]')).filter(isElementVisible);
        const links = Array.from(document.querySelectorAll('a[href*="questionId"]')).filter(isElementVisible);
        const hasIdMatch = !!(questionId && (
            document.getElementById(`question-wrapper-id-${questionId}`) ||
            document.getElementById(`question-header-${questionId}`) ||
            links.some((a) => (a.getAttribute('href') || '').includes(questionId)) ||
            panels.some((p) => (p.id || '').includes(questionId) || (p.textContent || '').includes(questionId)) ||
            rows.some((r) => (r.textContent || '').includes(questionId))
        ));
        const sig = rows.map((r) => (r.textContent || '').slice(0, 60)).join('|') + '##' + panels.map((p) => p.id || (p.textContent || '').slice(0, 40)).join('|');
        const hasAnyRow = rows.length > 0 || panels.length > 0 || links.length > 0;
        const emptyVisible = Array.from(document.querySelectorAll('.ant-empty, .ant-table-placeholder')).some(isElementVisible);
        return { sig, hasAnyRow, hasIdMatch, emptyVisible, rowCount: rows.length, panelCount: panels.length };
    }

    // ==========================================
    // SEARCH & CAPTURE (100% DOM)
    // ==========================================
    async function doSearch(questionId) {
        setBadge(`🔍 Tìm: ${questionId}`, '#3b82f6');
        await closeAnyOpenEditModal();

        const inpFound = findSearchInput();
        const searchInput = inpFound.el;
        if (!searchInput) {
            sendRemoteLog(`Không tìm thấy ô nhập ID (URL: ${location.pathname})`, 'ERROR');
            throw new Error('Không tìm thấy ô nhập ID trên LMS (hãy mở đúng tab Ngân hàng câu hỏi)!');
        }
        sendRemoteLog(`Tìm thấy ô nhập [${inpFound.reason}], nạp ID ${questionId}...`, 'STATUS');

        setSearchReactInputValue(searchInput, questionId);
        await sleep(90);

        const btnFound = findSearchButton(searchInput);
        const searchBtn = btnFound.el;
        const beforeState = getSearchResultSignature(questionId);
        sendRemoteLog(`Kích hoạt tìm kiếm via [${btnFound.reason}]...`, 'STATUS');

        if (searchBtn) {
            searchBtn.click();
        } else {
            for (const evType of ['keydown', 'keypress', 'keyup']) {
                searchInput.dispatchEvent(new KeyboardEvent(evType, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
            }
        }

        let sawBusy = false;
        const busyDeadline = Date.now() + 1200;
        while (Date.now() < busyDeadline) {
            const busy = (searchBtn && (searchBtn.disabled || searchBtn.classList.contains('ant-btn-loading') || searchBtn.classList.contains('is-loading'))) ||
                !!Array.from(document.querySelectorAll('.ant-table-spin-holder, .ant-spin-spinning, .ant-table-loading')).some(isElementVisible);
            if (busy) {
                sawBusy = true;
                break;
            }
            const probe = getSearchResultSignature(questionId);
            if (probe.hasIdMatch || (probe.sig && probe.sig !== beforeState.sig)) break;
            await sleep(80);
        }

        let searchFinished = false;
        const waitStart = Date.now();
        const waitDeadline = waitStart + 20000;
        while (Date.now() < waitDeadline) {
            const curBtn = findSearchButton(searchInput).el || searchBtn;
            const disabled = curBtn ? (curBtn.disabled || curBtn.getAttribute('disabled') !== null || curBtn.classList.contains('ant-btn-loading') || curBtn.classList.contains('disabled') || curBtn.classList.contains('is-loading')) : false;
            const spinning = Array.from(document.querySelectorAll('.ant-table-spin-holder, .ant-spin-spinning, .ant-spin, .ant-table-loading')).some(isElementVisible);
            if (!disabled && !spinning) {
                const curState = getSearchResultSignature(questionId);
                if (curState.emptyVisible && !curState.hasAnyRow && (sawBusy || (Date.now() - waitStart) > 900)) {
                    throw new Error(`LMS không có dữ liệu cho ID ${questionId}.`);
                }
                const updatedEnough = curState.hasIdMatch || sawBusy || (curState.sig !== beforeState.sig) || (Date.now() - waitStart >= 700);
                if (curState.hasAnyRow && updatedEnough) {
                    searchFinished = true;
                    break;
                }
            }
            await sleep(100);
        }
        if (!searchFinished) {
            sendRemoteLog(`Timeout chờ kết quả tìm ID ${questionId}`, 'ERROR');
            throw new Error(`Tìm kiếm ID ${questionId} bị timeout hoặc không có dòng kết quả.`);
        }

        // Chờ ngắn cho div.question-panel mount xong bên trong bảng kết quả
        const panelDeadline = Date.now() + 2000;
        while (Date.now() < panelDeadline) {
            const p = document.getElementById(`question-wrapper-id-${questionId}`) ||
                Array.from(document.querySelectorAll('div.question-panel, div[id^="question-wrapper-id-"], div.question-panel__content')).find(isElementVisible);
            if (p && p.offsetHeight > 30) break;
            await sleep(100);
        }
        await sleep(150);
    }

    function pickCaptureTarget(questionId = '') {
        if (questionId) {
            const exactWrapper = document.getElementById(`question-wrapper-id-${questionId}`);
            if (exactWrapper && isElementVisible(exactWrapper)) {
                return { el: exactWrapper, source: `#question-wrapper-id-${questionId}` };
            }
        }
        const selectors = [
            'div.question-panel',
            'div[id^="question-wrapper-id-"]',
            'div.question-panel__content'
        ];
        for (const sel of selectors) {
            const el = Array.from(document.querySelectorAll(sel)).find(isElementVisible);
            if (el) return { el, source: sel };
        }
        const detailAreas = Array.from(document.querySelectorAll('.ant-modal-body, .ant-modal, .modal_dialog_ant, div.question.mb-3, div.question.p-4, div.question, .whitebox'));
        const detail = detailAreas.find((el) => isElementVisible(el) && el.querySelector('div.rounded.px-3.py-2, .flex.flex-wrap.items-center, .ql-editor, img, .katex, .MathJax'));
        if (detail) return { el: detail, source: 'detail-area' };
        const row = Array.from(document.querySelectorAll('tr.ant-table-row, .tw-table tbody tr, .tw-table tr:not(:first-child)')).find(isElementVisible);
        if (row) return { el: row, source: 'table-row' };
        const ql = Array.from(document.querySelectorAll('.ql-editor, .wrapper-quill')).find(isElementVisible);
        if (ql) return { el: ql, source: '.ql-editor' };
        const mainEl = Array.from(document.querySelectorAll('main, .main-content, #content, [role="main"]')).find(isElementVisible);
        if (mainEl) return { el: mainEl, source: 'main' };
        return { el: document.body, source: 'document.body' };
    }

    async function doCapture(questionId = '') {
        setBadge('📷 Chụp đề...', '#8b5cf6');
        const picked = pickCaptureTarget(questionId);
        const target = picked.el;
        target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        await sleep(220);

        // Chờ ảnh bên trong câu hỏi load xong (kể cả khi tab đang nằm nền)
        try {
            const imgs = Array.from(target.querySelectorAll('img')).filter((im) => !im.complete);
            imgs.forEach((im) => { try { im.loading = 'eager'; } catch (_) {} });
            if (imgs.length > 0) {
                await Promise.race([
                    Promise.all(imgs.map((im) => new Promise((res) => {
                        im.addEventListener('load', res, { once: true });
                        im.addEventListener('error', res, { once: true });
                    }))),
                    sleep(2500)
                ]);
            }
        } catch (_) {}

        try {
            target.querySelectorAll('*').forEach((el) => {
                try {
                    const st = window.getComputedStyle(el);
                    const fs = parseFloat(st.fontSize);
                    const hidden = st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0' ||
                        fs === 0 || st.fontSize === '0px' ||
                        el.classList.contains('sr-only') || el.classList.contains('visually-hidden') ||
                        el.classList.contains('katex-mathml') || el.classList.contains('MathJax_Preview') ||
                        el.classList.contains('MathJax_MathML');
                    const clipHide = st.position === 'absolute' && (st.width === '1px' || st.width === '0px') && (st.height === '1px' || st.height === '0px') && st.overflow === 'hidden';
                    const clipRect = st.clip && (st.clip.includes('1px') || st.clip.includes('0px'));
                    if (hidden || clipHide || clipRect) {
                        el.setAttribute('data-html2canvas-ignore', 'true');
                    }
                } catch (_) {}
            });
        } catch (_) {}

        const modifiedElements = [];
        try {
            let cur = target;
            while (cur && cur !== document.body) {
                const st = window.getComputedStyle(cur);
                if (['hidden', 'auto', 'scroll'].includes(st.overflowX) || ['hidden', 'auto', 'scroll'].includes(st.overflow)) {
                    modifiedElements.push({ el: cur, ov: cur.style.overflow, ovx: cur.style.overflowX, w: cur.style.width });
                    cur.style.setProperty('overflow', 'visible', 'important');
                    cur.style.setProperty('overflow-x', 'visible', 'important');
                    cur.style.setProperty('width', 'auto', 'important');
                }
                cur = cur.parentElement;
            }
            target.querySelectorAll('*').forEach((el) => {
                const st = window.getComputedStyle(el);
                if (el.scrollWidth > el.clientWidth || st.overflowX === 'auto' || st.overflowX === 'scroll') {
                    modifiedElements.push({ el, ov: el.style.overflow, ovx: el.style.overflowX, w: el.style.width });
                    el.style.setProperty('overflow', 'visible', 'important');
                    el.style.setProperty('overflow-x', 'visible', 'important');
                    el.style.setProperty('width', 'auto', 'important');
                }
            });
        } catch (_) {}

        try {
            const h2cFn = (typeof html2canvas === 'function') ? html2canvas : window.html2canvas;
            if (typeof h2cFn !== 'function') {
                throw new Error('Thư viện html2canvas chưa được nạp trên trang LMS!');
            }
            const runCanvas = async (allowTaint) => {
                const capturePromise = h2cFn(target, {
                    useCORS: true,
                    allowTaint,
                    scale: 1.0,
                    imageTimeout: 15000,
                    logging: false,
                    backgroundColor: '#ffffff'
                });
                const timeoutPromise = new Promise((_, rej) => setTimeout(() => rej(new Error('html2canvas timeout 18s (tab Chrome có thể đang bị Minimize xuống Taskbar)')), 18000));
                const c = await Promise.race([capturePromise, timeoutPromise]);
                if (!c || c.width === 0 || c.height === 0) {
                    throw new Error(`Canvas chụp bị rỗng (target=${picked.source})`);
                }
                return c.toDataURL('image/png');
            };

            let base64 = '';
            try {
                base64 = await runCanvas(true);
            } catch (taintErr) {
                if (/tainted|securityerror|cross-origin/i.test(String(taintErr && taintErr.message || taintErr))) {
                    sendRemoteLog(`Ảnh tainted (${picked.source}), thử lại chế độ allowTaint=false...`, 'WARN');
                    base64 = await runCanvas(false);
                } else {
                    throw taintErr;
                }
            }
            if (!base64 || base64 === 'data:,' || base64.length < 100) {
                throw new Error('Dữ liệu PNG chụp từ html2canvas rỗng');
            }
            sendRemoteLog(`Chụp [${picked.source}] (${target.offsetWidth}x${target.offsetHeight}) -> ${base64.length} chars`, 'OK');
            return base64;
        } finally {
            for (const item of modifiedElements) {
                try {
                    if (item.ov) item.el.style.setProperty('overflow', item.ov); else item.el.style.removeProperty('overflow');
                    if (item.ovx) item.el.style.setProperty('overflow-x', item.ovx); else item.el.style.removeProperty('overflow-x');
                    if (item.w) item.el.style.setProperty('width', item.w); else item.el.style.removeProperty('width');
                } catch (_) {}
            }
        }
    }

    async function doOpenEdit() {
        setBadge('✏️ Mở Edit...', '#f59e0b');
        window.scrollTo(0, 0);
        const scrollable = document.querySelector('.question-panel, [id^="question-wrapper"], .ant-modal-body, .ant-modal, div.question, .whitebox');
        if (scrollable) {
            try { scrollable.scrollTo(0, 0); } catch (_) {}
        }
        await sleep(150);

        let editBtn1 = null;
        const selectors1 = [
            'table.tw-table tbody tr a[href*="questionId"]',
            'table.tw-table tbody tr a[title*="sửa" i]',
            'table.tw-table tbody tr a[title*="cập nhật" i]',
            'table.tw-table tbody tr svg.lucide-square-pen',
            'table.tw-table tbody tr svg.lucide-pen-box',
            'table.tw-table tbody tr svg.lucide-edit',
            'table.tw-table tbody tr a',
            'table.tw-table tbody tr button',
            '.tw-table tbody tr a[href*="questionId"]',
            '.tw-table tbody tr a',
            'table tbody tr a[href*="questionId"]',
            'table.tw-table tr:not(:first-child) a[href*="questionId"]',
            'table.tw-table tr:not(:first-child) svg.lucide-square-pen',
            'table.tw-table tr:not(:first-child) a',
            'tr.ant-table-row i[aria-label="icon: edit"]',
            'tr.ant-table-row a',
            'tr.ant-table-row button'
        ];
        for (const sel of selectors1) {
            const el = document.querySelector(sel);
            if (el && isElementVisible(el)) {
                editBtn1 = el.closest('a, button, [role="button"]') || el;
                break;
            }
        }
        if (editBtn1) {
            try { editBtn1.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' }); } catch (_) {}
            await sleep(40);
            clickElementThoroughly(editBtn1);
            await sleep(250);
        }

        if (document.querySelector('.wrapper-quill, .ql-editor, .ql-container')) {
            return;
        }

        const selectors2 = [
            '.question-header-toolbar a[title*="Chỉnh sửa"]',
            '.question-header-toolbar a[title*="Cập nhật"]',
            '.question-header-toolbar a[title*="sửa" i]',
            '.question-header-toolbar a[href*="questionId"]',
            '.question-header-toolbar a',
            '.question-header-toolbar svg.lucide-square-pen',
            'div.rounded.px-3.py-2 a[href*="questionId"]',
            'div.rounded.px-3.py-2 a[title*="sửa" i]',
            'div.rounded.px-3.py-2 a',
            '.question-panel a[title*="sửa" i]',
            '.question-panel a[href*="questionId"]',
            'a[title*="Chỉnh sửa câu hỏi"]',
            'a[title*="Cập nhật câu hỏi"]',
            '.ant-modal-body i[aria-label="icon: edit"]',
            'i[aria-label="icon: edit"]',
            'svg[data-icon="edit"]'
        ];
        let editBtn2 = null;
        const p2Deadline = Date.now() + 7000;
        while (Date.now() < p2Deadline) {
            if (document.querySelector('.wrapper-quill, .ql-editor, .ql-container')) return;
            for (const sel of selectors2) {
                for (const el of document.querySelectorAll(sel)) {
                    if (el === editBtn1 || (editBtn1 && editBtn1.contains(el)) || !isElementVisible(el)) continue;
                    const target = el.matches('a, button, [role="button"]') ? el : (el.closest('a, button, [role="button"]') || el);
                    if (target !== editBtn1) {
                        editBtn2 = target;
                        break;
                    }
                }
                if (editBtn2) break;
            }
            if (editBtn2) break;
            await sleep(200);
        }

        if (editBtn2) {
            clickElementThoroughly(editBtn2);
            await sleep(250);
        }

        const formDeadline = Date.now() + 7000;
        while (Date.now() < formDeadline) {
            if (document.querySelector('.wrapper-quill, .ql-editor, .ql-container')) {
                return;
            }
            await sleep(100);
        }
        throw new Error('Không mở được form soạn thảo LMS sau khi click Edit.');
    }

    // ==========================================
    // AUTOFILL V2 + TIKZ IMAGE + SAVE VERIFY
    // ==========================================
    function findCardContainerByTitle(titleKeywords) {
        const cards = document.querySelectorAll('.ant-card, .ant-card-bordered, .ant-row, .col-md-12');
        for (const card of cards) {
            const head = card.querySelector('.ant-card-head, .ant-card-head-title, .ant-form-item-label, label');
            if (head) {
                const text = head.textContent.trim().toLowerCase();
                if (titleKeywords.some((kw) => text.includes(kw))) return card;
            }
        }
        return null;
    }

    function processFormatting(text) {
        if (!text) return '';
        let safeStr = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const mapLetterToNum = { A: '1', a: '1', B: '2', b: '2', C: '3', c: '3', D: '4', d: '4' };
        safeStr = safeStr.replace(/\b(?:Khẳng|khẳng)\s+định\s+([A-Da-d])(?![a-zA-Z\u00C0-\u024F\u1EA0-\u1EFF])/gi, (_, letter) => `Khẳng định ${mapLetterToNum[letter] || letter}`);
        safeStr = safeStr.replace(/[\*_]*(Xét tính đúng sai của các khẳng định sau:?)[\*_]*/gi, '$1');
        safeStr = safeStr.replace(/[\*_]*(Điền số.*?thích hợp vào chỗ trống[^:\n]*:?)[\*_]*/gi, '$1');
        safeStr = safeStr.replace(/[\*_]*(Khẳng định\s+[1-4]\s+(?:đúng|sai)[\.:]?)[\*_]*/gi, '$1');
        safeStr = safeStr.replace(/(Điền số.*?thích hợp vào chỗ trống[^:\n]*:?)/gi, '<i>$1</i>');
        safeStr = safeStr.replace(/(Xét tính đúng sai của các khẳng định sau:?)/gi, '<i>$1</i>');
        safeStr = safeStr.replace(/(Khẳng định\s+[1-4]\s+(?:đúng|sai)[\.:]?)/gi, '<b>$1</b>');
        safeStr = safeStr.replace(/\*\*(những)\*\*?/gi, '<b>$1</b>');
        safeStr = safeStr.replace(/<i>\s*<i>/gi, '<i>').replace(/<\/i>\s*<\/i>/gi, '</i>');
        safeStr = safeStr.replace(/<b>\s*<b>/gi, '<b>').replace(/<\/b>\s*<\/b>/gi, '</b>');
        safeStr = safeStr.replace(/<i>(Xét tính đúng sai của các khẳng định sau):?<\/i>:?/gi, '<i>$1:</i>');
        safeStr = safeStr.replace(/<i>(Điền số.*?thích hợp vào chỗ trống[^:\n]*?):?<\/i>:?/gi, '<i>$1:</i>');
        return safeStr;
    }

    function dataUrlToPngFile(dataUrl) {
        const parts = dataUrl.split(',');
        const mimeMatch = parts[0].match(/:(.*?);/);
        const mime = mimeMatch ? mimeMatch[1] : 'image/png';
        const bin = atob(parts[1]);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return new File([arr], 'tikz-diagram.png', { type: mime });
    }

    async function insertTikzImageIntoQuill(editorElement, dataUrl, position = 'end') {
        if (!editorElement || !dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
            return false;
        }
        editorElement.querySelectorAll('img[alt="aet-tikz-diagram"]').forEach((img) => {
            const parentP = img.closest('p, div');
            if (parentP && parentP.parentElement === editorElement) {
                const otherImgs = Array.from(parentP.querySelectorAll('img')).filter((x) => x !== img);
                if (otherImgs.length === 0 && parentP.textContent.trim() === '') parentP.remove();
                else img.remove();
            } else {
                img.remove();
            }
        });

        await sleep(40);
        editorElement.focus();

        const targetP = document.createElement('p');
        targetP.innerHTML = '<br>';
        if (position === 'start' && editorElement.firstChild) {
            editorElement.insertBefore(targetP, editorElement.firstChild);
        } else {
            editorElement.appendChild(targetP);
        }
        await sleep(50);

        const sel = window.getSelection();
        const range = document.createRange();
        range.setStart(targetP, 0);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        await sleep(25);

        const beforeImgCount = editorElement.querySelectorAll('img').length;
        let insertedByPaste = false;
        try {
            const file = dataUrlToPngFile(dataUrl);
            const dt = new DataTransfer();
            dt.items.add(file);
            editorElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
            for (let attempt = 0; attempt < 5; attempt++) {
                await sleep(120);
                if (editorElement.querySelectorAll('img').length > beforeImgCount) {
                    insertedByPaste = true;
                    break;
                }
            }
            if (insertedByPaste) {
                for (let waitUp = 0; waitUp < 45; waitUp++) {
                    const hasBlob = Array.from(editorElement.querySelectorAll('img')).some((im) => (im.getAttribute('src') || '').startsWith('blob:'));
                    if (!hasBlob) break;
                    await sleep(200);
                }
            }
        } catch (err) {
            warn('Paste TikZ fallback insertHTML: ' + err.message);
        }

        if (!insertedByPaste && editorElement.querySelectorAll('img').length <= beforeImgCount) {
            if (!editorElement.contains(targetP)) {
                if (position === 'start' && editorElement.firstChild) editorElement.insertBefore(targetP, editorElement.firstChild);
                else editorElement.appendChild(targetP);
            }
            const sel2 = window.getSelection();
            const range2 = document.createRange();
            range2.selectNodeContents(targetP);
            range2.collapse(true);
            sel2.removeAllRanges();
            sel2.addRange(range2);
            document.execCommand('insertHTML', false, `<img src="${dataUrl}" alt="aet-tikz-diagram">`);
            await sleep(70);
            if (editorElement.querySelectorAll('img').length <= beforeImgCount) {
                targetP.innerHTML = `<img src="${dataUrl}" alt="aet-tikz-diagram">`;
                editorElement.dispatchEvent(new Event('input', { bubbles: true }));
                await sleep(70);
            }
        }

        const allImgs = Array.from(editorElement.querySelectorAll('img'));
        if (allImgs.length > beforeImgCount) {
            const newImg = position === 'start' ? allImgs[0] : allImgs[allImgs.length - 1];
            const hostP = newImg.closest('p, div');
            if (hostP && hostP !== editorElement && hostP.textContent.trim().length > 0) {
                const isolatedP = document.createElement('p');
                isolatedP.appendChild(newImg);
                if (position === 'start') editorElement.insertBefore(isolatedP, hostP);
                else if (hostP.nextSibling) editorElement.insertBefore(isolatedP, hostP.nextSibling);
                else editorElement.appendChild(isolatedP);
                editorElement.dispatchEvent(new Event('input', { bubbles: true }));
            }
        }
        if (editorElement.contains(targetP) && targetP.querySelectorAll('img').length === 0 && targetP.textContent.trim() === '') {
            targetP.remove();
        }
        await nextFrames(1);
        await sleep(30);
        return editorElement.querySelectorAll('img').length > 0;
    }

    async function insertIntoQuill(editorElement, textContent, options = {}) {
        if (!editorElement || !textContent) return false;
        const imagePosition = options && options.imagePosition === 'start' ? 'start' : 'end';
        const lines = textContent.replace(/\r/g, '').split('\n');
        let fullHtml = '';
        for (const line of lines) {
            if (line.trim() === '') {
                fullHtml += '<p><br></p>';
            } else {
                const formatted = processFormatting(line).replace(/ {2}/g, '&nbsp;&nbsp;');
                fullHtml += `<p>${formatted}</p>`;
            }
        }
        const clearNonImageContent = () => {
            Array.from(editorElement.children).forEach((child) => {
                if (child.querySelectorAll('img').length === 0) {
                    child.remove();
                } else {
                    Array.from(child.childNodes).forEach((node) => {
                        if (node.nodeType === Node.TEXT_NODE) node.textContent = '';
                    });
                }
            });
            Array.from(editorElement.childNodes).forEach((node) => {
                if (node.nodeType === Node.TEXT_NODE) node.textContent = '';
            });
        };

        try { editorElement.focus({ preventScroll: true }); } catch (_) { try { editorElement.focus(); } catch (__) {} }
        clearNonImageContent();
        await sleep(30);
        if (editorElement.querySelectorAll('img').length === 0) {
            Array.from(editorElement.children).forEach((ch) => {
                if (ch.querySelectorAll('img').length === 0 && (ch.textContent || '').trim() === '') {
                    ch.remove();
                }
            });
        }
        try { editorElement.focus({ preventScroll: true }); } catch (_) { try { editorElement.focus(); } catch (__) {} }

        let anchorP = null;
        if (editorElement.children.length > 0) {
            anchorP = document.createElement('p');
            anchorP.innerHTML = '<br>';
            if (imagePosition === 'start') {
                editorElement.appendChild(anchorP);
            } else {
                editorElement.insertBefore(anchorP, editorElement.firstChild);
            }
            await sleep(20);
        }
        let execOk = false;
        try {
            const selection = window.getSelection();
            const range = document.createRange();
            if (anchorP) range.setStart(anchorP, 0);
            else range.setStart(editorElement, 0);
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
            await sleep(20);
            execOk = !!document.execCommand('insertHTML', false, fullHtml);
        } catch (_) {
            execOk = false;
        }
        if (anchorP && editorElement.contains(anchorP) && anchorP.textContent.trim() === '' && anchorP.querySelectorAll('img').length === 0) {
            anchorP.remove();
        }
        await sleep(25);

        const wantsText = textContent.trim().length > 0;
        const hasInsertedText = (editorElement.textContent || '').trim().length > 0;
        if (wantsText && (!execOk || !hasInsertedText)) {
            if (!hasInsertedText) {
                clearNonImageContent();
                const parserDiv = document.createElement('div');
                parserDiv.innerHTML = fullHtml;
                const newBlocks = Array.from(parserDiv.children);
                if (newBlocks.length === 0) {
                    const p = document.createElement('p');
                    p.textContent = textContent;
                    newBlocks.push(p);
                }
                const firstImgChild = Array.from(editorElement.children).find((ch) => ch.querySelectorAll('img').length > 0);
                if (firstImgChild && imagePosition === 'end') {
                    for (const blk of newBlocks) editorElement.insertBefore(blk, firstImgChild);
                } else {
                    for (const blk of newBlocks) editorElement.appendChild(blk);
                }
            }
            editorElement.classList.remove('ql-blank');
            try {
                editorElement.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, inputType: 'insertFromPaste' }));
            } catch (_) {
                editorElement.dispatchEvent(new Event('input', { bubbles: true }));
            }
            editorElement.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (hasInsertedText) {
            editorElement.classList.remove('ql-blank');
        }
        await nextFrames(1);
        await sleep(30);
        return (editorElement.textContent || '').trim().length > 0 || !wantsText;
    }

    async function activateAndFindEditor(wrapperEl) {
        if (!wrapperEl) return null;
        let editor = wrapperEl.querySelector('.ql-editor');
        if (editor) return editor;
        const clickTarget = wrapperEl.querySelector('i[aria-label="icon: edit"], svg, .quill') || wrapperEl;
        simulateClick(clickTarget);
        try { clickTarget.click(); } catch (_) {}
        for (let i = 0; i < 20; i++) {
            editor = wrapperEl.querySelector('.ql-editor');
            if (editor) return editor;
            await sleep(90);
        }
        return null;
    }

    async function findEditorFor(field, typeCode) {
        let editor = null;
        if (field === 'debai') {
            const debaiContainer = document.querySelector('.col-md-12 .wrapper-quill') || document.querySelector('.wrapper-quill');
            editor = await activateAndFindEditor(debaiContainer);
            if (!editor) {
                for (const w of document.querySelectorAll('.wrapper-quill')) {
                    if (!w.closest('.hints') && !w.closest('.solutions') && !w.closest('.col-md-9')) {
                        editor = await activateAndFindEditor(w);
                        if (editor) break;
                    }
                }
            }
        } else if (field === 'goiy') {
            const hintsEl = document.querySelector('.hints') || findCardContainerByTitle(['gợi ý', 'hint']);
            editor = await activateAndFindEditor(hintsEl);
        } else if (field === 'loigiai') {
            const solEl = document.querySelector('.solutions') || findCardContainerByTitle(['lời giải', 'hướng dẫn', 'solution', 'explanation']);
            editor = await activateAndFindEditor(solEl);
        }
        if (editor) return editor;

        const allEditors = document.querySelectorAll('.ql-editor');
        let map = INDEX_MAPPING[typeCode] || INDEX_MAPPING.DUNG_SAI;
        if (typeCode === 'TRAC_NGHIEM' && allEditors.length < 5) {
            map = { debai: 0, goiy: 1, loigiai: 2 };
        }
        const idx = map[field];
        return idx !== undefined ? allEditors[idx] || null : null;
    }

    async function fillMainFields(payload, isFinalRun) {
        const typeCode = payload.typeCode;
        if (payload.debai || (isFinalRun && payload.tikz_image)) {
            const editor = await findEditorFor('debai', typeCode);
            if (editor) {
                if (payload.debai) {
                    await insertIntoQuill(editor, payload.debai, { imagePosition: 'end' });
                    await sleep(60);
                }
                if (isFinalRun && payload.tikz_image) {
                    await insertTikzImageIntoQuill(editor, payload.tikz_image, 'end');
                    if (payload.debai && (editor.textContent || '').trim().length === 0) {
                        await insertIntoQuill(editor, payload.debai, { imagePosition: 'end' });
                    }
                    await sleep(80);
                }
            }
        }
        if (payload.goiy) {
            const editor = await findEditorFor('goiy', typeCode);
            if (editor) {
                await insertIntoQuill(editor, payload.goiy);
                await sleep(60);
            }
        }
        if (payload.loigiai || (isFinalRun && payload.tikz_image)) {
            const editor = await findEditorFor('loigiai', typeCode);
            if (editor) {
                if (payload.loigiai) {
                    await insertIntoQuill(editor, payload.loigiai, { imagePosition: 'start' });
                    await sleep(60);
                }
                if (isFinalRun && payload.tikz_image) {
                    await insertTikzImageIntoQuill(editor, payload.tikz_image, 'start');
                    if (payload.loigiai && (editor.textContent || '').trim().length === 0) {
                        await insertIntoQuill(editor, payload.loigiai, { imagePosition: 'start' });
                    }
                    await sleep(80);
                }
            }
        }
    }

    const NON_ANSWER_INPUT_VALS = new Set([
        'editing', 'completed_editing', 'approved', 'rejected', 'approve',
        'learn', 'exam', 'survey', 'video'
    ]);

    function isAnswerChoiceControlInput(inp) {
        if (!inp) return false;
        if (inp.closest('.ant-table-selection, table.tw-table, .question-bank-search, .ant-comment-content, .hints, .solutions, .ant-radio-group-outline')) {
            return false;
        }
        const v = String(inp.value || '').trim().toLowerCase();
        if (v && NON_ANSWER_INPUT_VALS.has(v)) return false;
        return true;
    }

    function findMultipleChoiceOptionWrappers(container) {
        const cards = Array.from(container.querySelectorAll('div.ant-card.ant-card-bordered.ant-card-small, div.ant-card-small, div.ant-card'))
            .filter((c) => !c.closest('.hints, .solutions, .ant-comment-content, .question-bank-search'));
        const optionKw = ['đáp án', 'phương án', 'lựa chọn', 'câu trả lời', 'answer', 'choice'];

        for (const card of cards) {
            const ws = Array.from(card.querySelectorAll('div.text-input-wrapper.cursor-pointer.d-flex, div.text-input-wrapper'))
                .filter((w) => !w.closest('.hints, .solutions, .ant-comment-content, .question-bank-search'));
            if (ws.length >= 4) return ws.slice(0, 4);
        }
        for (const card of cards) {
            const headTxt = (card.querySelector('.ant-card-head, .ant-card-head-title')?.textContent || '').trim().toLowerCase();
            if (headTxt && optionKw.some((kw) => headTxt.includes(kw))) {
                const ws = Array.from(card.querySelectorAll('div.text-input-wrapper.cursor-pointer.d-flex, div.text-input-wrapper'));
                if (ws.length >= 2) return ws;
            }
        }
        const fallback = Array.from(container.querySelectorAll('div.text-input-wrapper.cursor-pointer.d-flex'))
            .filter((w) => !w.closest('.hints, .solutions, .ant-comment-content, .question-bank-search'));
        if (fallback.length > 4) {
            const withChoice = fallback.filter((w) => {
                const row = w.closest('.row, .d-flex, .ant-row, .ant-form-item, .mc-option-row') || w.parentElement;
                return !!(row && row.querySelector('input.ant-checkbox-input, input.ant-radio-input'));
            });
            if (withChoice.length >= 4) return withChoice.slice(0, 4);
        }
        return fallback;
    }

    function findMultipleChoiceAnswerInputs(container) {
        const cardBodies = Array.from(container.querySelectorAll('.ant-card-bordered.ant-card-small > .ant-card-body, .ant-card-small > .ant-card-body, .ant-card > .ant-card-body'))
            .filter((b) => !b.closest('.hints, .solutions, .ant-comment-content, .question-bank-search'));
        for (const body of cardBodies) {
            const inps = Array.from(body.querySelectorAll('input.ant-checkbox-input, input.ant-radio-input')).filter(isAnswerChoiceControlInput);
            if (inps.length >= 4) return inps.slice(0, 4);
        }
        const byRow = [];
        container.querySelectorAll('.col-md-9.flex-item.p-r-15').forEach((opt) => {
            const row = opt.closest('.row, .d-flex, [class*="flex"], .mc-option-row') || opt.parentElement;
            const inp = row && row.querySelector('input.ant-checkbox-input, input.ant-radio-input');
            if (inp && isAnswerChoiceControlInput(inp)) byRow.push(inp);
        });
        if (byRow.length >= 4) return byRow.slice(0, 4);

        const wrappers = findMultipleChoiceOptionWrappers(container);
        if (wrappers.length >= 4) {
            const byWrap = [];
            wrappers.forEach((w) => {
                let cur = w.parentElement;
                for (let d = 0; d < 4 && cur && cur !== container; d++) {
                    const inp = cur.querySelector('input.ant-checkbox-input, input.ant-radio-input');
                    if (inp && isAnswerChoiceControlInput(inp) && !byWrap.includes(inp)) {
                        byWrap.push(inp);
                        break;
                    }
                    cur = cur.parentElement;
                }
            });
            if (byWrap.length >= 4) return byWrap.slice(0, 4);
        }

        const allInputs = Array.from(container.querySelectorAll('input.ant-checkbox-input, input.ant-radio-input')).filter(isAnswerChoiceControlInput);
        return allInputs.length >= 4 ? allInputs.slice(0, 4) : allInputs;
    }

    async function fillMultipleChoiceOptions(options, container) {
        const optionContainers = container.querySelectorAll('.col-md-9.flex-item.p-r-15');
        let filledCount = 0;
        if (optionContainers.length >= 4) {
            for (let i = 0; i < Math.min(4, options.length); i++) {
                if (!options[i]) continue;
                const qWrap = optionContainers[i].querySelector('.wrapper-quill') || optionContainers[i];
                const editor = await activateAndFindEditor(qWrap) || optionContainers[i].querySelector('.ql-editor');
                if (editor) {
                    await insertIntoQuill(editor, options[i]);
                    filledCount++;
                    await sleep(60);
                }
            }
        }
        const allEditors = container.querySelectorAll('.ql-editor');
        if (filledCount === 0 && allEditors.length >= 7) {
            for (let i = 0; i < Math.min(4, options.length); i++) {
                if (allEditors[1 + i] && options[i]) {
                    await insertIntoQuill(allEditors[1 + i], options[i]);
                    filledCount++;
                    await sleep(60);
                }
            }
        }
        return filledCount;
    }

    async function fillMultipleChoiceOptionsTextInput(options, container, quillFilledCount = 0) {
        if (quillFilledCount >= 4) return 0;
        const wrappers = findMultipleChoiceOptionWrappers(container);
        if (wrappers.length < 1) return 0;

        let filledCount = 0;
        for (let i = 0; i < Math.min(4, wrappers.length, options.length); i++) {
            if (!options[i]) continue;
            const wrapper = wrappers[i];
            const searchArea = wrapper.closest('.ant-form-item-control') || wrapper.closest('.ant-form-item-control-wrapper') || wrapper.parentElement || wrapper;
            const inputSel = 'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea';
            let input = searchArea.querySelector(inputSel);
            if (!input) {
                const clickTarget = wrapper.querySelector('div.display-html-wrapper, .content-display') || wrapper;
                try { clickTarget.scrollIntoView({ behavior: 'instant', block: 'nearest' }); } catch (_) {}
                simulateClick(clickTarget);
                try { clickTarget.click(); } catch (_) {}
                await sleep(100);
                for (let attempt = 0; attempt < 10; attempt++) {
                    input = searchArea.querySelector(inputSel);
                    if (!input) {
                        const focused = document.activeElement;
                        if (focused && searchArea.contains(focused) && (focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA') && focused.type !== 'checkbox' && focused.type !== 'radio' && focused.type !== 'hidden') {
                            input = focused;
                        }
                    }
                    if (input) break;
                    await sleep(55);
                }
            }
            let filled = false;
            if (input) {
                setInlineEditValue(input, options[i]);
                await sleep(80);
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                await sleep(80);
                try { input.blur(); } catch (_) {}
                await sleep(90);
                filled = true;
            } else {
                const editable = searchArea.querySelector('[contenteditable="true"]:not(.ql-editor)') || wrapper.querySelector('[contenteditable="true"]:not(.ql-editor)');
                if (editable) {
                    try { editable.focus({ preventScroll: true }); } catch (_) { try { editable.focus(); } catch (__) {} }
                    editable.textContent = '';
                    let okIns = false;
                    try { okIns = !!document.execCommand('insertText', false, options[i]); } catch (_) {}
                    if (!okIns || !(editable.textContent || '').trim()) editable.textContent = options[i];
                    try {
                        editable.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: options[i] }));
                    } catch (_) {
                        editable.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    editable.dispatchEvent(new Event('change', { bubbles: true }));
                    await sleep(90);
                    try { editable.blur(); } catch (_) {}
                    filled = true;
                } else {
                    const ql = searchArea.querySelector('.ql-editor') || wrapper.querySelector('.ql-editor');
                    if (ql) {
                        await insertIntoQuill(ql, options[i]);
                        filled = true;
                    }
                }
            }
            if (filled) filledCount++;
            const outsideEl = container.querySelector('.ant-card-head, .ant-modal-header, .wrapper-quill') || document.body;
            try { outsideEl.click(); } catch (_) {}
            await sleep(90);
        }
        return filledCount;
    }

    function parseCorrectOptionIndices(correctAnswer) {
        if (!correctAnswer) return [];
        if (Array.isArray(correctAnswer)) {
            return correctAnswer.map((x) => parseInt(x, 10) - 1).filter((idx) => !isNaN(idx) && idx >= 0 && idx <= 3);
        }
        const idx = parseInt(correctAnswer, 10) - 1;
        return (!isNaN(idx) && idx >= 0 && idx <= 3) ? [idx] : [];
    }

    async function tickMultipleChoiceAnswer(correctAnswer, container) {
        if (!correctAnswer || !container) return;
        const correctIndices = parseCorrectOptionIndices(correctAnswer);
        if (correctIndices.length === 0) return;

        const inputs = findMultipleChoiceAnswerInputs(container);
        for (let i = 0; i < Math.min(4, inputs.length); i++) {
            const shouldCheck = correctIndices.includes(i);
            if (inputs[i].checked !== shouldCheck) {
                const lbl = inputs[i].closest('label');
                if (lbl) lbl.click();
                else inputs[i].click();
                await sleep(60);
                if (inputs[i].checked !== shouldCheck) {
                    simulateClick(lbl || inputs[i]);
                    await sleep(45);
                }
            }
        }
    }

    function getActiveFormGridScope(container) {
        if (!container || container === document) {
            const grids = document.querySelectorAll('.grid-editor');
            return grids.length > 0 ? grids[grids.length - 1] : document;
        }
        const formGrid = container.querySelector('form .grid-editor');
        if (formGrid) return formGrid;
        const grids = container.querySelectorAll('.grid-editor');
        return grids.length > 0 ? grids[grids.length - 1] : container;
    }

    function getTrueFalseDataCells(gridScope) {
        let dataCells = Array.from(gridScope.querySelectorAll('div.rg-pane-center-middle div[data-cell-colidx="0"], div.reactgrid div[data-cell-colidx="0"]'));
        if (dataCells.length > 4) {
            const firstTxt = (dataCells[0].textContent || '').trim().toLowerCase();
            if (firstTxt.includes('khẳng định') || firstTxt === '' || firstTxt.includes('nội dung')) {
                dataCells = dataCells.slice(1);
            }
        }
        return dataCells;
    }

    async function fillTrueFalseAssertions(options, container) {
        const targetContainer = getActiveFormGridScope(container);
        const dataCells = getTrueFalseDataCells(targetContainer);
        const findCellEditor = () => targetContainer.querySelector('div.rg-celleditor.rg-text-celleditor input, div.rg-celleditor input')
            || document.querySelector('div.rg-celleditor.rg-text-celleditor input, div.rg-celleditor input');
        for (let i = 0; i < Math.min(4, dataCells.length, options.length); i++) {
            if (!options[i]) continue;
            try { dataCells[i].scrollIntoView({ behavior: 'instant', block: 'nearest' }); } catch (_) {}
            simulateDoubleClick(dataCells[i]);
            await sleep(80);
            let editInput = findCellEditor();
            for (let t = 0; t < 10 && !editInput; t++) {
                await sleep(40);
                editInput = findCellEditor();
            }
            if (editInput) {
                setInlineEditValue(editInput, options[i]);
                await sleep(80);
                editInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                editInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                for (let c = 0; c < 10 && findCellEditor(); c++) {
                    await sleep(35);
                }
                await sleep(50);
            } else {
                try { document.body.click(); } catch (_) {}
                await sleep(70);
            }
        }
        const outsideEl = (container && container !== document ? container.querySelector('.ant-card-head, .wrapper-quill') : null) || document.body;
        try { outsideEl.click(); } catch (_) {}
        await sleep(60);
    }

    async function tickTrueFalseAnswers(correctAnswers, container) {
        if (!Array.isArray(correctAnswers) || correctAnswers.length !== 4 || !container) return;
        const gridScope = getActiveFormGridScope(container);
        const trueInputs = Array.from(gridScope.querySelectorAll('div.rg-pane-center-middle div[data-cell-colidx="1"] input, div.reactgrid div[data-cell-colidx="1"] input'));
        const falseInputs = Array.from(gridScope.querySelectorAll('div.rg-pane-center-middle div[data-cell-colidx="2"] input, div.reactgrid div[data-cell-colidx="2"] input'));
        if (trueInputs.length >= 4 && falseInputs.length >= 4) {
            const trs = trueInputs.slice(-4);
            const fls = falseInputs.slice(-4);
            for (let i = 0; i < 4; i++) {
                const target = correctAnswers[i] ? trs[i] : fls[i];
                if (target && !target.checked) {
                    const lbl = target.closest('label');
                    if (lbl) lbl.click();
                    else target.click();
                    await sleep(60);
                    if (!target.checked) {
                        simulateClick(lbl || target);
                        await sleep(45);
                    }
                }
            }
            return;
        }
        const radioGroups = {};
        gridScope.querySelectorAll('div.rg-pane-center-middle input[type="radio"], div.reactgrid input[type="radio"]').forEach((r) => {
            if (r.name) {
                if (!radioGroups[r.name]) radioGroups[r.name] = [];
                radioGroups[r.name].push(r);
            }
        });
        const relevant = Object.keys(radioGroups).filter((n) => radioGroups[n].length === 2).slice(-4);
        for (let i = 0; i < Math.min(4, relevant.length); i++) {
            const pair = radioGroups[relevant[i]];
            const target = pair && pair[correctAnswers[i] ? 0 : 1];
            if (target && !target.checked) {
                const lbl = target.closest('label');
                if (lbl) lbl.click();
                else target.click();
                await sleep(60);
            }
        }
    }

    function findUpdateButton(container) {
        let btn = container.querySelector('div.text-center.m-t-20 button.btn-primary.btn');
        if (btn && isElementVisible(btn)) return btn;
        for (const b of container.querySelectorAll('button')) {
            if (!isElementVisible(b)) continue;
            const t = (b.textContent || '').trim().toLowerCase();
            if (t.includes('cập nhật') || t.includes('update') || t.includes('save') || t.includes('lưu')) return b;
        }
        return null;
    }

    async function verifyFieldsFilledBeforeSave(payload) {
        const typeCode = payload.typeCode;
        const checks = [
            { field: 'debai', requiredText: !!payload.debai, requiredImg: !!payload.tikz_image },
            { field: 'goiy', requiredText: !!payload.goiy, requiredImg: false },
            { field: 'loigiai', requiredText: !!payload.loigiai, requiredImg: !!payload.tikz_image }
        ];
        for (const c of checks) {
            if (!c.requiredText && !c.requiredImg) continue;
            let ed = await findEditorFor(c.field, typeCode);
            if (!ed) throw new Error(`Không tìm thấy ô '${c.field}' để xác nhận dữ liệu trước khi lưu!`);
            let hasText = (ed.textContent || '').trim().length > 0;
            let imgs = Array.from(ed.querySelectorAll('img'));
            const imgPos = c.field === 'loigiai' ? 'start' : 'end';

            if (c.requiredText && !hasText && payload[c.field]) {
                await insertIntoQuill(ed, payload[c.field], { imagePosition: imgPos });
                await sleep(60);
                ed = await findEditorFor(c.field, typeCode) || ed;
                hasText = (ed.textContent || '').trim().length > 0;
                imgs = Array.from(ed.querySelectorAll('img'));
            }
            if (c.requiredImg) {
                if (imgs.length === 0 && payload.tikz_image) {
                    await insertTikzImageIntoQuill(ed, payload.tikz_image, imgPos);
                    await sleep(60);
                    if (c.requiredText && (ed.textContent || '').trim().length === 0 && payload[c.field]) {
                        await insertIntoQuill(ed, payload[c.field], { imagePosition: imgPos });
                        await sleep(45);
                    }
                    ed = await findEditorFor(c.field, typeCode) || ed;
                    hasText = (ed.textContent || '').trim().length > 0;
                    imgs = Array.from(ed.querySelectorAll('img'));
                }
                if (imgs.length === 0) {
                    throw new Error(`Chưa chèn được ảnh TikZ vào ô '${c.field}'!`);
                }
                const blobDeadline = Date.now() + 5000;
                while (Date.now() < blobDeadline) {
                    const stillBlob = Array.from(ed.querySelectorAll('img')).some((im) => (im.getAttribute('src') || '').startsWith('blob:'));
                    if (!stillBlob) break;
                    await sleep(200);
                }
            }
            if (c.requiredText && !hasText) {
                throw new Error(`Ô '${c.field}' chưa có nội dung văn bản sau khi điền!`);
            }
            if (c.field === 'debai' && typeCode === 'DIEN_DAPAN' && payload.debai && payload.debai.includes('__') && !(ed.textContent || '').includes('__')) {
                await insertIntoQuill(ed, payload.debai, { imagePosition: 'end' });
                await sleep(45);
            }
        }

        const allModals = document.querySelectorAll('.ant-modal-body');
        const container = allModals.length > 0 ? allModals[allModals.length - 1] : document;
        const hasOptions = Array.isArray(payload.options) && payload.options.length === 4;
        if (typeCode === 'TRAC_NGHIEM' && hasOptions) {
            const qOpts = container.querySelectorAll('.col-md-9.flex-item.p-r-15');
            const wOpts = findMultipleChoiceOptionWrappers(container);
            let needOptRetry = false;
            if (qOpts.length >= 4) {
                for (let i = 0; i < 4; i++) {
                    if (payload.options[i] && !(qOpts[i].textContent || '').trim()) { needOptRetry = true; break; }
                }
            } else if (wOpts.length >= 4) {
                for (let i = 0; i < 4; i++) {
                    const rawDomTxt = (wOpts[i].textContent || '').trim();
                    const inpVal = (wOpts[i].querySelector('input, textarea')?.value || '').trim();
                    if (payload.options[i] && !rawDomTxt && !inpVal) { needOptRetry = true; break; }
                }
            }
            if (needOptRetry) {
                const qf = await fillMultipleChoiceOptions(payload.options, container);
                await fillMultipleChoiceOptionsTextInput(payload.options, container, qf);
                await sleep(60);
            }
            if (payload.correct_answer) {
                const ansInps = findMultipleChoiceAnswerInputs(container);
                const idxs = parseCorrectOptionIndices(payload.correct_answer);
                if (ansInps.length >= 4 && idxs.length > 0) {
                    const mismatch = [0, 1, 2, 3].some((i) => ansInps[i].checked !== idxs.includes(i));
                    if (mismatch) {
                        await tickMultipleChoiceAnswer(payload.correct_answer, container);
                        await sleep(50);
                    }
                }
            }
        } else if (typeCode === 'DUNG_SAI' && hasOptions) {
            const gridScope = getActiveFormGridScope(container);
            const cells = getTrueFalseDataCells(gridScope);
            if (cells.length >= 4) {
                const emptyCell = [0, 1, 2, 3].some((i) => payload.options[i] && !(cells[i].textContent || '').trim());
                if (emptyCell) {
                    await fillTrueFalseAssertions(payload.options, container);
                    await sleep(60);
                }
            }
            if (Array.isArray(payload.correct_answer) && payload.correct_answer.length === 4) {
                await tickTrueFalseAnswers(payload.correct_answer, container);
            }
        }
    }

    async function autoFillAll(payload, isFinalRun) {
        const typeCode = payload.typeCode;
        const hasOptions = Array.isArray(payload.options) && payload.options.length === 4;
        let container = document;
        const allModals = document.querySelectorAll('.ant-modal-body');
        if (allModals.length > 0) container = allModals[allModals.length - 1];

        await fillMainFields(payload, isFinalRun);
        if (typeCode === 'TRAC_NGHIEM' && hasOptions) {
            const qFilled = await fillMultipleChoiceOptions(payload.options, container);
            await fillMultipleChoiceOptionsTextInput(payload.options, container, qFilled);
            if (payload.correct_answer) await tickMultipleChoiceAnswer(payload.correct_answer, container);
        } else if (typeCode === 'DUNG_SAI' && hasOptions) {
            await fillTrueFalseAssertions(payload.options, container);
            if (payload.correct_answer) await tickTrueFalseAnswers(payload.correct_answer, container);
        }

        if (isFinalRun) {
            await verifyFieldsFilledBeforeSave(payload);
            const updateBtn = findUpdateButton(container);
            if (!updateBtn) throw new Error('Không tìm thấy nút Cập nhật trong form LMS!');
            updateBtn.scrollIntoView({ behavior: 'instant', block: 'center' });
            await sleep(250);
            const perfCount = (typeof performance !== 'undefined' && performance.getEntriesByType)
                ? performance.getEntriesByType('resource').length : 0;
            const markerTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            updateBtn.click();
            return { updateBtn, perfCount, markerTime };
        }
        return null;
    }

    async function waitForSaveConfirmation(saveCtx) {
        const updateBtn = saveCtx && saveCtx.updateBtn ? saveCtx.updateBtn : saveCtx;
        const perfCount = (saveCtx && typeof saveCtx.perfCount === 'number') ? saveCtx.perfCount : 0;
        const markerTime = (saveCtx && typeof saveCtx.markerTime === 'number') ? saveCtx.markerTime : 0;
        const wasInModal = !!document.querySelector('.ant-modal-body .wrapper-quill, .ant-modal-body .ql-editor');
        const prevUrl = location.href;
        const isLocalUrl = (u) => /127\.0\.0\.1:5055|localhost:5055/i.test(String(u || ''));
        await sleep(300);

        const saveDeadline = Date.now() + 18000;
        while (Date.now() < saveDeadline) {
            const errToast = document.querySelector('.ant-message-error .ant-message-custom-content, .ant-notification-notice-error');
            if (errToast && isElementVisible(errToast)) {
                throw new Error('LMS báo lỗi khi lưu: ' + (errToast.textContent || '').trim());
            }

            let sawOkHttp = false;
            try {
                if (typeof performance !== 'undefined' && performance.getEntriesByType) {
                    const recent = performance.getEntriesByType('resource').slice(perfCount);
                    for (const entry of recent) {
                        if (!entry || isLocalUrl(entry.name)) continue;
                        if (entry.initiatorType !== 'fetch' && entry.initiatorType !== 'xmlhttprequest') continue;
                        if (entry.startTime + 50 < markerTime) continue;
                        if (typeof entry.responseStatus === 'number' && entry.responseStatus > 0) {
                            if (entry.responseStatus >= 400) {
                                throw new Error(`LMS trả về HTTP ${entry.responseStatus} khi lưu!`);
                            }
                            if (entry.responseStatus >= 200 && entry.responseStatus < 400) {
                                sawOkHttp = true;
                            }
                        }
                    }
                }
            } catch (e) {
                if (e && String(e.message || '').includes('LMS trả về HTTP')) throw e;
            }

            const btnBusy = !!(updateBtn && updateBtn.isConnected && (updateBtn.disabled || updateBtn.classList.contains('ant-btn-loading')));
            const netSettled = !btnBusy;

            const okToast = document.querySelector('.ant-message-success, .ant-notification-notice-success');
            if (netSettled && okToast && isElementVisible(okToast)) {
                await sleep(250);
                return true;
            }

            if (wasInModal) {
                const modalStillHasEditor = !!document.querySelector('.ant-modal-body .wrapper-quill, .ant-modal-body .ql-editor');
                if (netSettled && !modalStillHasEditor) {
                    await sleep(200);
                    return true;
                }
            } else if (netSettled) {
                if (location.href !== prevUrl) {
                    await sleep(200);
                    return true;
                }
                if (updateBtn && !updateBtn.isConnected) {
                    await sleep(200);
                    return true;
                }
                if (sawOkHttp) {
                    await sleep(200);
                    return true;
                }
            }
            await sleep(200);
        }
        throw new Error('Timeout 18s sau khi bấm Cập nhật nhưng LMS chưa xác nhận lưu xong.');
    }

    async function handleCommand(cmd) {
        const action = cmd.action;
        const session = cmd.session;
        const payload = cmd.payload || {};
        isBusy = true;

        try {
            if (action === 'search_and_capture') {
                const qid = payload.id;
                await sendHeartbeat(`Đang tìm câu ${qid}`, qid);
                await doSearch(qid);
                await sendHeartbeat(`Đang chụp DOM câu ${qid}`, qid);
                const img = await doCapture(qid);
                await postJSON(`${SERVER}/worker/done`, {
                    tab_id: TAB_ID,
                    session,
                    ok: true,
                    data: { image: img }
                });
                setBadge(`✅ Đã chụp ${qid}`, '#10b981');
            } else if (action === 'quick_edit') {
                const qid = payload.id;
                await sendHeartbeat(`Mở nhanh Edit câu ${qid}`, qid);
                await doSearch(qid);
                await doOpenEdit();
                await postJSON(`${SERVER}/worker/done`, {
                    tab_id: TAB_ID,
                    session,
                    ok: true,
                    data: { message: `Đã mở Edit câu ${qid}` }
                });
                setBadge(`✏️ Sẵn Edit ${qid}`, '#3b82f6');
            } else if (action === 'fill_and_save') {
                const qid = payload.id;
                const parsedData = payload.parsed_data || {};
                await sendHeartbeat(`Mở Edit câu ${qid}`, qid);
                await doSearch(qid);
                await doOpenEdit();
                await sendHeartbeat(`Đang điền câu ${qid}`, qid);
                await autoFillAll(parsedData, false);
                await sleep(300);
                const saveCtx = await autoFillAll(parsedData, true);
                await sendHeartbeat(`Chờ lưu câu ${qid}`, qid);
                await waitForSaveConfirmation(saveCtx);
                await postJSON(`${SERVER}/worker/done`, {
                    tab_id: TAB_ID,
                    session,
                    ok: true,
                    data: { message: `Đã lưu xong câu ${qid}` }
                });
                setBadge(`✅ Đã lưu ${qid}`, '#10b981');
            } else {
                await postJSON(`${SERVER}/worker/done`, {
                    tab_id: TAB_ID,
                    session,
                    ok: false,
                    error: `Lệnh LMS không hợp lệ: ${action}`
                });
            }
        } catch (err) {
            warn(`Command '${action}' error: ${err.message}`);
            sendRemoteLog(`Lỗi '${action}': ${err.message}`, 'ERROR');
            setBadge(`❌ ${err.message.slice(0, 32)}`, '#ef4444');
            try {
                await postJSON(`${SERVER}/worker/done`, {
                    tab_id: TAB_ID,
                    session,
                    ok: false,
                    error: err.message
                });
            } catch (_) {}
        } finally {
            isBusy = false;
            setTimeout(() => {
                if (!isBusy) setBadge('🟢 LMS [MEP Ready]', '#10b981');
            }, 2500);
        }
    }

    // ==========================================
    // LONG-POLL WORKER LOOP
    // ==========================================
    async function workerLoop() {
        while (true) {
            if (isBusy) {
                await sleep(250);
                continue;
            }
            try {
                const res = await postJSON(`${SERVER}/worker/poll`, {
                    role: 'lms',
                    tab_id: TAB_ID,
                    state: 'idle',
                    status_text: 'Sẵn sàng',
                    url: location.href,
                    timeout: 5
                }, 9000);
                if (res && res.command) {
                    await handleCommand(res.command);
                } else {
                    if (!isBusy) setBadge('🟢 LMS [MEP Ready]', '#10b981');
                }
            } catch (_) {
                setBadge('🔴 LMS Mất kết nối :5055', '#ef4444');
                await sleep(1500);
            }
        }
    }

    function collectDomDump() {
        const skipTags = new Set(['script', 'style', 'svg', 'noscript', 'link', 'meta', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'g', 'defs', 'clippath', 'use', 'symbol']);
        let dump = `=== MATHEDITPLUS LMS DOM DUMP ===\nURL: ${location.href}\nTime: ${new Date().toLocaleString()}\n\n--- INPUTS VISIBLE/HIDDEN ---\n`;
        Array.from(document.querySelectorAll('input')).forEach((el, idx) => {
            if (el.closest('#mep-lms-hud, #lms-note-card')) return;
            const cls = (typeof el.className === 'string' ? el.className : '').slice(0, 80);
            dump += `[Input ${idx}] type=${el.type || 'text'} vis=${isElementVisible(el)} (${el.offsetWidth}x${el.offsetHeight}) ph="${el.placeholder || ''}" val="${(el.value || '').slice(0, 30)}" class="${cls}"\n`;
        });
        dump += '\n--- SEARCH/PRIMARY BUTTONS ---\n';
        Array.from(document.querySelectorAll('button')).forEach((b, idx) => {
            if (b.closest('#mep-lms-hud, #lms-note-card')) return;
            const txt = (b.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 50);
            const cls = (typeof b.className === 'string' ? b.className : '').slice(0, 80);
            if (/tìm|search|primary|cập nhật|update|sửa/i.test(txt + ' ' + cls)) {
                dump += `[Btn ${idx}] vis=${isElementVisible(b)} (${b.offsetWidth}x${b.offsetHeight}) text="${txt}" class="${cls}"\n`;
            }
        });
        dump += '\n--- TABLES & QUESTION PANELS ---\n';
        Array.from(document.querySelectorAll('table')).forEach((t, i) => {
            dump += `[Table ${i}] vis=${isElementVisible(t)} (${t.offsetWidth}x${t.offsetHeight}) rows=${t.querySelectorAll('tr').length} class="${t.className}"\n`;
        });
        Array.from(document.querySelectorAll('div.question-panel, div[id^="question-wrapper-id-"], .ant-modal')).forEach((el, i) => {
            if (skipTags.has((el.tagName || '').toLowerCase())) return;
            dump += `[Panel ${i}] #${el.id || ''} vis=${isElementVisible(el)} (${el.offsetWidth}x${el.offsetHeight}) class="${(el.className || '').toString().slice(0, 90)}"\n`;
        });
        return dump;
    }

    function buildUI() {
        if (document.getElementById('mep-lms-badge')) return;
        const hud = document.createElement('div');
        hud.id = 'mep-lms-hud';
        hud.setAttribute('data-html2canvas-ignore', 'true');
        hud.style.cssText = 'position:fixed;top:8px;right:120px;z-index:9999999;display:flex;align-items:center;gap:6px;';

        const domBtn = document.createElement('button');
        domBtn.id = 'mep-btn-dom-dump';
        domBtn.type = 'button';
        domBtn.textContent = '📋 DOM';
        domBtn.title = 'Quét DOM hiện tại của LMS gửi về MathEditPlus/dom_dump.txt';
        domBtn.style.cssText = 'background:#f59e0b;color:#fff;border:1px solid #fbbf24;padding:5px 10px;border-radius:16px;font-size:11.5px;font-family:sans-serif;font-weight:700;cursor:pointer;';
        domBtn.onclick = async (e) => {
            e.preventDefault();
            e.stopPropagation();
            domBtn.disabled = true;
            domBtn.textContent = '⏳...';
            try {
                await postJSON(`${SERVER}/lms/dom-dump`, { dump: collectDomDump() }, 8000);
                domBtn.textContent = '✅ DOM OK';
                setTimeout(() => { domBtn.textContent = '📋 DOM'; }, 2500);
            } catch (_) {
                domBtn.textContent = '❌ Lỗi';
                setTimeout(() => { domBtn.textContent = '📋 DOM'; }, 2500);
            } finally {
                domBtn.disabled = false;
            }
        };

        const capBtn = document.createElement('button');
        capBtn.id = 'mep-btn-test-cap';
        capBtn.type = 'button';
        capBtn.textContent = '📷 Chụp';
        capBtn.title = 'Thử chụp ảnh câu hỏi đang hiển thị trên LMS';
        capBtn.style.cssText = 'background:#8b5cf6;color:#fff;border:1px solid #a78bfa;padding:5px 10px;border-radius:16px;font-size:11.5px;font-family:sans-serif;font-weight:700;cursor:pointer;';
        capBtn.onclick = async (e) => {
            e.preventDefault();
            e.stopPropagation();
            capBtn.disabled = true;
            capBtn.textContent = '⏳...';
            try {
                const img = await doCapture('');
                capBtn.textContent = `✅ ${(img.length / 1024).toFixed(0)}KB`;
                setTimeout(() => { capBtn.textContent = '📷 Chụp'; }, 2500);
            } catch (err) {
                sendRemoteLog(`Test Chụp lỗi: ${err.message}`, 'ERROR');
                capBtn.textContent = '❌ Lỗi';
                setTimeout(() => { capBtn.textContent = '📷 Chụp'; }, 2500);
            } finally {
                capBtn.disabled = false;
            }
        };

        badge = document.createElement('div');
        badge.id = 'mep-lms-badge';
        badge.setAttribute('data-html2canvas-ignore', 'true');
        badge.style.cssText = 'background:rgba(15,23,42,0.9);color:#10b981;padding:6px 12px;border-radius:20px;font-size:12px;font-family:monospace;border:1px solid #10b981;backdrop-filter:blur(8px);';
        badge.textContent = '🟡 LMS [MEP Đang nối...]';

        hud.appendChild(domBtn);
        hud.appendChild(capBtn);
        hud.appendChild(badge);
        document.body.appendChild(hud);
    }

    function init() {
        buildUI();
        setInterval(() => {
            if (!document.getElementById('mep-lms-badge')) buildUI();
        }, 3000);
        workerLoop();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
