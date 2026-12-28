(() => {
    'use strict';

    const BRIDGE_VERSION = '20261228_v17';
    if (window.__MEP_LMS_VERSION__ === BRIDGE_VERSION && window.__MEP_LMS_API) return;
    window.__MEP_LMS_BRIDGE__ = true;
    window.__MEP_LMS_VERSION__ = BRIDGE_VERSION;

    const INDEX_MAPPING = {
        TRAC_NGHIEM: { debai: 0, goiy: 5, loigiai: 6 },
        DUNG_SAI: { debai: 0, goiy: 1, loigiai: 2 },
        DIEN_DAPAN: { debai: 0, goiy: 1, loigiai: 2 }
    };

    let captureRestoreState = null;

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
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

    // Visual Highlight + Floating Progress Toast (AutoFill V2 UX, safe WeakMap restore)
    const _mepHighlightState = new WeakMap();
    let _mepToastHideTimer = null;

    function resolveHighlightTarget(el) {
        if (!el || !el.isConnected) return null;
        if (el.matches('input[type="checkbox"], input[type="radio"]')) {
            return el.closest('label') || el.parentElement || el;
        }
        // Quill .ql-editor on LotusLMS is often 0x0 / hidden behind display-html-wrapper -> highlight the visible wrapper
        if (el.matches('.ql-editor')) {
            return el.closest('.wrapper-quill') || el.closest('.ql-container') || el;
        }
        return el;
    }

    function flashElementHighlight(el, mode = 'done', durationMs = 2200) {
        const target = resolveHighlightTarget(el);
        if (!target) return;
        let state = _mepHighlightState.get(target);
        if (!state) {
            state = {
                timer: null,
                backgroundColor: target.style.backgroundColor,
                outline: target.style.outline,
                outlineOffset: target.style.outlineOffset,
                boxShadow: target.style.boxShadow,
                border: target.style.border,
                borderRadius: target.style.borderRadius,
                transition: target.style.transition
            };
            _mepHighlightState.set(target, state);
        } else if (state.timer) {
            clearTimeout(state.timer);
            state.timer = null;
        }

        target.style.transition = 'all 0.16s ease';
        if (mode === 'active') {
            target.style.backgroundColor = '#fef3c7';
            target.style.outline = '2px solid #f59e0b';
            target.style.outlineOffset = '2px';
            target.style.boxShadow = '0 0 0 4px rgba(245, 158, 11, 0.24)';
            if (!state.borderRadius) target.style.borderRadius = '6px';
        } else if (mode === 'submit') {
            target.style.border = '3px solid #ef4444';
            target.style.outline = '2px solid #fca5a5';
            target.style.outlineOffset = '2px';
            target.style.boxShadow = '0 0 22px rgba(239, 68, 68, 0.85)';
        } else {
            target.style.backgroundColor = '#f0fdf4';
            target.style.outline = '2px solid #22c55e';
            target.style.outlineOffset = '2px';
            target.style.boxShadow = '0 0 0 4px rgba(34, 197, 94, 0.20)';
            if (!state.borderRadius) target.style.borderRadius = '6px';
        }

        if (durationMs > 0) {
            state.timer = setTimeout(() => {
                const cur = _mepHighlightState.get(target);
                if (!cur) return;
                try {
                    target.style.backgroundColor = cur.backgroundColor;
                    target.style.outline = cur.outline;
                    target.style.outlineOffset = cur.outlineOffset;
                    target.style.boxShadow = cur.boxShadow;
                    target.style.border = cur.border;
                    target.style.borderRadius = cur.borderRadius;
                    target.style.transition = cur.transition;
                } catch (_) {}
                _mepHighlightState.delete(target);
            }, durationMs);
        }
    }

    function clearElementHighlight(el) {
        const target = resolveHighlightTarget(el);
        if (!target) return;
        const cur = _mepHighlightState.get(target);
        if (!cur) return;
        if (cur.timer) clearTimeout(cur.timer);
        try {
            target.style.backgroundColor = cur.backgroundColor;
            target.style.outline = cur.outline;
            target.style.outlineOffset = cur.outlineOffset;
            target.style.boxShadow = cur.boxShadow;
            target.style.border = cur.border;
            target.style.borderRadius = cur.borderRadius;
            target.style.transition = cur.transition;
        } catch (_) {}
        _mepHighlightState.delete(target);
    }

    function showAutofillToast(stepText, tone = 'run') {
        try {
            if (!document.body) return;
            if (_mepToastHideTimer) {
                clearTimeout(_mepToastHideTimer);
                _mepToastHideTimer = null;
            }
            let toast = document.getElementById('mep-lms-autofill-toast');
            if (!toast) {
                toast = document.createElement('div');
                toast.id = 'mep-lms-autofill-toast';
                toast.setAttribute('data-html2canvas-ignore', 'true');
                document.body.appendChild(toast);
            }
            const palette = tone === 'ok'
                ? { bg: 'rgba(6, 78, 59, 0.94)', bd: '#22c55e', fg: '#ecfdf5' }
                : (tone === 'submit'
                    ? { bg: 'rgba(127, 29, 29, 0.94)', bd: '#ef4444', fg: '#fef2f2' }
                    : { bg: 'rgba(15, 23, 42, 0.92)', bd: '#f59e0b', fg: '#fef3c7' });
            toast.style.cssText = `position:fixed;bottom:16px;right:16px;z-index:2147483647;pointer-events:none;padding:8px 14px;border-radius:10px;font-family:system-ui,-apple-system,sans-serif;font-size:12.5px;font-weight:700;letter-spacing:0.1px;background:${palette.bg};color:${palette.fg};border:1.5px solid ${palette.bd};box-shadow:0 8px 24px rgba(0,0,0,0.28);transition:opacity 0.2s ease;opacity:1;`;
            toast.textContent = `AutoFill V2 • ${stepText}`;
        } catch (_) {}
    }

    function hideAutofillToast(delayMs = 1800) {
        try {
            if (_mepToastHideTimer) clearTimeout(_mepToastHideTimer);
            _mepToastHideTimer = setTimeout(() => {
                const toast = document.getElementById('mep-lms-autofill-toast');
                if (toast) toast.remove();
            }, delayMs);
        } catch (_) {}
    }

    function isElementVisible(el) {
        if (!el || !el.isConnected) return false;
        if (el.offsetWidth <= 0 || el.offsetHeight <= 0) return false;
        try {
            const st = window.getComputedStyle(el);
            if (!st || st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
        } catch (_) {}
        if (el.closest('.ant-tabs-tabpane-inactive, .d-none, [hidden], [aria-hidden="true"], #lms-note-card, #mep-lms-hud, #mep-lms-autofill-toast')) {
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

        try {
            if (typeof element.select === 'function') element.select();
            document.execCommand('insertText', false, value);
        } catch (_) {}

        const proto = element.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (nativeSetter) {
            try { nativeSetter.call(element, value); } catch (_) { element.value = value; }
        } else {
            element.value = value;
        }
        element.setAttribute('value', value);

        // In MAIN world, reset React _valueTracker so React recognizes change even when re-searching same text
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

        // Direct React onChange/onBlur hook fallback if accessible on fiber props
        try {
            const propsKey = Object.keys(element).find((k) => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'));
            const rProps = propsKey ? element[propsKey] : null;
            if (rProps && typeof rProps.onChange === 'function') {
                rProps.onChange({ target: element, currentTarget: element, type: 'change', bubbles: true });
            }
        } catch (_) {}

        element.dispatchEvent(new Event('blur', { bubbles: true }));
    }

    function setReactValue(element, value) {
        setSearchReactInputValue(element, value);
    }

    // Inline editor value setter WITHOUT premature blur (matches AutoFill V2 order: value -> input/change -> Enter -> blur)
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

    async function closeAnyOpenEditModal() {
        for (let attempt = 0; attempt < 4; attempt++) {
            const modals = getVisibleModalBodies();
            const topBody = modals.length > 0
                ? modals[modals.length - 1]
                : Array.from(document.querySelectorAll('.ant-modal-wrap, .ant-modal')).find((m) => {
                    return isElementVisible(m) && !!m.querySelector('.wrapper-quill, .ql-editor, .grid-editor, form');
                });
            if (!topBody) return;
            if (!topBody.querySelector('.wrapper-quill, .ql-editor, .grid-editor, form, a[title*="Chỉnh sửa" i], [title*="Chỉnh sửa câu hỏi" i]')) {
                return;
            }
            const scope = topBody.closest('.ant-modal-content, .ant-modal-wrap, .ant-modal, [role="dialog"]') || topBody;
            const closeX = scope.querySelector('button.close-button, button[aria-label="Close"], .ant-modal-close');
            const cancelBtn = Array.from(scope.querySelectorAll('button')).find((b) => {
                if (!isElementVisible(b)) return false;
                const t = (b.textContent || '').trim().toLowerCase();
                return t === 'hủy' || t === 'đóng' || t === 'cancel' || t === 'close';
            });
            const btn = (closeX && isElementVisible(closeX)) ? closeX : cancelBtn;
            if (!btn) return;
            btn.click();
            const closeDeadline = Date.now() + 220;
            while (Date.now() < closeDeadline) {
                if (!isElementVisible(topBody)) break;
                await sleep(30);
            }
        }
    }

    function findSearchInput() {
        const exactInputSelector = 'div.ant-col.ant-form-item-control-wrapper:nth-of-type(2) > div.ant-form-item-control > span.ant-form-item-children > input.ant-input';
        const exactEl = document.querySelector(exactInputSelector);
        if (exactEl && isElementVisible(exactEl)) {
            return { el: exactEl, reason: 'exactSelector' };
        }

        const allInputs = Array.from(document.querySelectorAll('div.schema-form input.ant-input, .question-bank-search input, input.ant-input, input[type="text"], input[type="search"], input:not([type])'))
            .filter((el) => isElementVisible(el) && !el.disabled && !el.classList.contains('ant-input-disabled') && !el.closest('table, .ant-modal, .question-panel') && !el.classList.contains('ant-select-search__field'));

        let best = null;
        let bestScore = -1;
        for (const el of allInputs) {
            let score = 0;
            const ph = (el.placeholder || '').toLowerCase();
            const itemWrap = el.closest('.ant-form-item, .form-group, .col-md-3, .col-md-4, .question-bank-search__config');
            const labelTxt = itemWrap ? (itemWrap.textContent || '').toLowerCase() : '';
            if (ph.includes('mã') || ph.includes('id câu hỏi') || ph.includes('nhập mã')) score += 40;
            else if (ph.includes('tìm') || ph.includes('nhập') || ph.includes('search') || ph.includes('id')) score += 25;
            if (labelTxt.includes('nhập nội dung muốn tìm kiếm') || labelTxt.includes('tìm kiếm')) score += 35;
            if (labelTxt.includes('mã câu hỏi') || labelTxt.includes('id câu hỏi') || labelTxt.includes('id')) score += 20;
            if (el.closest('.question-bank-search, .schema-form, .content-manager-container')) score += 10;
            if (el.offsetWidth >= 180) score += 8;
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

    async function searchQuestion(questionId) {
        await closeAnyOpenEditModal();
        resetTableHorizontalScroll();

        const inpFound = findSearchInput();
        const searchInput = inpFound.el;
        if (!searchInput) {
            throw new Error(`Không tìm thấy ô nhập ID trên LMS (URL: ${location.pathname} — hãy mở tab Ngân hàng câu hỏi)!`);
        }

        setSearchReactInputValue(searchInput, String(questionId));
        await sleep(90);

        const btnFound = findSearchButton(searchInput);
        const searchBtn = btnFound.el;
        const beforeState = getSearchResultSignature(questionId);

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
            throw new Error(`Tìm kiếm ID ${questionId} bị timeout hoặc không có dòng kết quả.`);
        }

        const panelDeadline = Date.now() + 2000;
        let foundPanel = null;
        while (Date.now() < panelDeadline) {
            const p = document.getElementById(`question-wrapper-id-${questionId}`) ||
                Array.from(document.querySelectorAll('div.question-panel, div[id^="question-wrapper-id-"], div.question-panel__content')).find(isElementVisible);
            if (p && p.offsetHeight > 30) {
                foundPanel = p;
                break;
            }
            await sleep(100);
        }
        resetTableHorizontalScroll(foundPanel);
        await sleep(120);
        return { ok: true, inputReason: inpFound.reason, btnReason: btnFound.reason };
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

    function findScrollContainer(el) {
        let cur = el ? el.parentElement : null;
        while (cur && cur !== document.body && cur !== document.documentElement) {
            try {
                const st = window.getComputedStyle(cur);
                const ov = st.overflowY;
                if ((ov === 'auto' || ov === 'scroll' || ov === 'overlay') && cur.scrollHeight > cur.clientHeight + 4) {
                    return cur;
                }
            } catch (_) {}
            cur = cur.parentElement;
        }
        return document.scrollingElement || document.documentElement || document.body;
    }

    function setElementScrollLeftInstant(el, value) {
        if (!el) return;
        const targetLeft = Math.max(0, Number(value) || 0);
        try {
            if (typeof el.scrollTo === 'function') {
                el.scrollTo({ left: targetLeft, behavior: 'instant' });
                return;
            }
        } catch (_) {}
        try { el.scrollLeft = targetLeft; } catch (_) {}
    }

    function setElementScrollTopInstant(el, value) {
        if (!el) return;
        const targetTop = Math.max(0, Number(value) || 0);
        try {
            if (typeof el.scrollTo === 'function') {
                el.scrollTo({ top: targetTop, behavior: 'instant' });
                return;
            }
        } catch (_) {}
        try { el.scrollTop = targetTop; } catch (_) {}
    }

    function getStickyLeftBound(target, defaultLeft) {
        let safeLeft = defaultLeft;
        try {
            const cell = typeof target.closest === 'function' ? target.closest('td, th') : null;
            const row = cell && typeof cell.closest === 'function' ? cell.closest('tr') : null;
            if (!cell || !row || !row.children) return safeLeft;
            for (const sib of Array.from(row.children)) {
                if (sib === cell) break;
                const tag = sib.tagName;
                if (tag !== 'TD' && tag !== 'TH') continue;
                try {
                    const st = window.getComputedStyle(sib);
                    if (st && st.position === 'sticky') {
                        const sr = sib.getBoundingClientRect();
                        if (sr.width > 0 && sr.right > safeLeft) {
                            safeLeft = sr.right;
                        }
                    }
                } catch (_) {}
            }
        } catch (_) {}
        return safeLeft;
    }

    function getClippingBounds(el) {
        const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
        const vh = window.innerHeight || document.documentElement.clientHeight || 720;
        let left = 0;
        let top = 0;
        let right = vw;
        let bottom = vh;
        let cur = el ? el.parentElement : null;
        while (cur && cur !== document.body && cur !== document.documentElement) {
            try {
                const st = window.getComputedStyle(cur);
                if (!st || st.display === 'inline') {
                    cur = cur.parentElement;
                    continue;
                }
                const ovX = st.overflowX;
                const ovY = st.overflowY;
                const clipsX = (ovX === 'auto' || ovX === 'scroll' || ovX === 'hidden' || ovX === 'clip' || ovX === 'overlay');
                const clipsY = (ovY === 'auto' || ovY === 'scroll' || ovY === 'hidden' || ovY === 'clip' || ovY === 'overlay');
                if (clipsX || clipsY) {
                    const sr = cur.getBoundingClientRect();
                    if (clipsX && sr.width > 0) {
                        left = Math.max(left, sr.left);
                        right = Math.min(right, sr.right);
                    }
                    if (clipsY && sr.height > 0) {
                        top = Math.max(top, sr.top);
                        bottom = Math.min(bottom, sr.bottom);
                    }
                }
            } catch (_) {}
            cur = cur.parentElement;
        }
        return { left, top, right, bottom, vw, vh };
    }

    function getHorizontalScrollAncestors(el) {
        const list = [];
        let cur = el ? el.parentElement : null;
        while (cur && cur !== document.body && cur !== document.documentElement) {
            try {
                if (cur.scrollWidth > cur.clientWidth + 2 || cur.scrollLeft > 0) {
                    list.push(cur);
                }
            } catch (_) {}
            cur = cur.parentElement;
        }
        return list;
    }

    function getVerticalScrollAncestors(el) {
        const list = [];
        let cur = el ? el.parentElement : null;
        while (cur && cur !== document.body && cur !== document.documentElement) {
            try {
                const st = window.getComputedStyle(cur);
                const ov = st && st.overflowY;
                const scrollableY = (ov === 'auto' || ov === 'scroll' || ov === 'overlay') && cur.scrollHeight > cur.clientHeight + 2;
                if (scrollableY || cur.scrollTop > 0) {
                    list.push(cur);
                }
            } catch (_) {}
            cur = cur.parentElement;
        }
        return list;
    }

    function resetHorizontalWindowAndDoc() {
        try {
            if (window.scrollX > 0) {
                try { window.scrollTo({ left: 0, top: window.scrollY, behavior: 'instant' }); }
                catch (_) { window.scrollTo(0, window.scrollY); }
            }
        } catch (_) {}
        try { if (document.documentElement && document.documentElement.scrollLeft > 0) document.documentElement.scrollLeft = 0; } catch (_) {}
        try { if (document.body && document.body.scrollLeft > 0) document.body.scrollLeft = 0; } catch (_) {}
    }

    function resetTableHorizontalScroll(anchorEl = null) {
        resetHorizontalWindowAndDoc();
        const visited = new Set();
        const candidates = [
            anchorEl,
            ...Array.from(document.querySelectorAll('.question-panel, [id^="question-wrapper-id-"], table.tw-table, .tw-table-scroll-container, .pane-scrollable'))
        ].filter(Boolean);
        for (const el of candidates) {
            if (el.classList && (el.classList.contains('pane-scrollable') || el.classList.contains('tw-table-scroll-container')) && !visited.has(el)) {
                visited.add(el);
                try {
                    if (el.scrollLeft > 0) setElementScrollLeftInstant(el, 0);
                } catch (_) {}
            }
            for (const anc of getHorizontalScrollAncestors(el)) {
                if (visited.has(anc)) continue;
                visited.add(anc);
                try {
                    if (anc.scrollLeft > 0) setElementScrollLeftInstant(anc, 0);
                } catch (_) {}
            }
        }
    }

    function distributeHorizontalScroll(ancestors, deltaX) {
        let leftover = deltaX;
        for (const anc of ancestors) {
            if (Math.abs(leftover) <= 0.5) break;
            try {
                const prev = anc.scrollLeft;
                setElementScrollLeftInstant(anc, prev + leftover);
                const moved = anc.scrollLeft - prev;
                leftover -= moved;
            } catch (_) {}
        }
        if (Math.abs(leftover) > 0.5) {
            try {
                try { window.scrollBy({ left: leftover, top: 0, behavior: 'instant' }); }
                catch (_) { window.scrollBy(leftover, 0); }
            } catch (_) {}
        }
    }

    function alignTargetHorizontal(target, offsetX = 0) {
        if (!target) return;
        const hAncestors = getHorizontalScrollAncestors(target);
        if (offsetX <= 0) {
            resetHorizontalWindowAndDoc();
            for (const anc of hAncestors) {
                try {
                    if (anc.scrollLeft > 0) setElementScrollLeftInstant(anc, 0);
                } catch (_) {}
            }
            const bounds = getClippingBounds(target);
            const r = target.getBoundingClientRect();
            if (r.left < bounds.left - 1) {
                distributeHorizontalScroll(hAncestors, r.left - bounds.left);
            } else if (r.right > bounds.right + 1) {
                const safeLeftBound = getStickyLeftBound(target, bounds.left);
                const maxSafeRightShift = Math.max(0, r.left - safeLeftBound - 2);
                const shift = Math.min(r.right - bounds.right + 4, maxSafeRightShift);
                if (shift > 1) {
                    distributeHorizontalScroll(hAncestors, shift);
                }
            }
        } else {
            const bounds = getClippingBounds(target);
            const r = target.getBoundingClientRect();
            const deltaX = (r.left + offsetX) - (bounds.left + 4);
            if (Math.abs(deltaX) > 1) {
                distributeHorizontalScroll(hAncestors, deltaX);
            }
        }
    }

    async function scrollTargetOffsetToTop(target, sc, offsetY, offsetX = 0) {
        alignTargetHorizontal(target, offsetX);

        let scTop = 0;
        const isDocScroll = !sc || sc === document.scrollingElement || sc === document.documentElement || sc === document.body;
        if (!isDocScroll) {
            try { scTop = Math.max(0, sc.getBoundingClientRect().top); } catch (_) {}
        }
        const padTop = scTop + 12;
        const rBefore = target.getBoundingClientRect();
        const delta = (rBefore.top + offsetY) - padTop;
        if (Math.abs(delta) > 1) {
            let leftover = delta;
            const vAncestors = [];
            if (!isDocScroll) vAncestors.push(sc);
            for (const anc of getVerticalScrollAncestors(target)) {
                if (!vAncestors.includes(anc)) vAncestors.push(anc);
            }
            for (const anc of vAncestors) {
                if (Math.abs(leftover) <= 0.5) break;
                try {
                    const prev = anc.scrollTop;
                    setElementScrollTopInstant(anc, prev + leftover);
                    const moved = anc.scrollTop - prev;
                    leftover -= moved;
                } catch (_) {}
            }
            if (Math.abs(leftover) > 0.5) {
                try {
                    try { window.scrollBy({ left: 0, top: leftover, behavior: 'instant' }); }
                    catch (_) { window.scrollBy(0, leftover); }
                } catch (_) {}
            }
        }
        alignTargetHorizontal(target, offsetX);
        await nextFrames(2);
        await sleep(55);
    }

    function hideOneOverlayElement(el) {
        if (!el || !captureRestoreState || captureRestoreState.hiddenSet.has(el)) return;
        captureRestoreState.hiddenSet.add(el);
        captureRestoreState.hiddenEls.push({
            el,
            vis: el.style.getPropertyValue('visibility'),
            pri: el.style.getPropertyPriority('visibility'),
            pe: el.style.getPropertyValue('pointer-events'),
            pePri: el.style.getPropertyPriority('pointer-events')
        });
        el.style.setProperty('visibility', 'hidden', 'important');
        el.style.setProperty('pointer-events', 'none', 'important');
    }

    function hideObstructingOverlays(target) {
        if (!target || !captureRestoreState) return;
        // 1. Floating user widgets + known LMS sticky/fixed header containers
        const knownSelectors = '#lms-note-card, #mep-lms-hud, #mep-lms-autofill-toast, header, nav, .ui-header-admin, .ant-layout-header, .ant-affix';
        for (const el of document.querySelectorAll(knownSelectors)) {
            if (el === target || target.contains(el) || el.contains(target)) continue;
            hideOneOverlayElement(el);
        }
        // 2. Any position:fixed or position:sticky element overlapping viewport outside target/ancestors
        for (const el of document.querySelectorAll('*')) {
            if (el === document.body || el === document.documentElement || el === target) continue;
            if (target.contains(el) || el.contains(target)) continue;
            try {
                const st = window.getComputedStyle(el);
                if (!st || st.display === 'none' || st.visibility === 'hidden') continue;
                if (st.position === 'fixed' || st.position === 'sticky') {
                    const er = el.getBoundingClientRect();
                    if (er.width > 0 && er.height > 0) {
                        hideOneOverlayElement(el);
                    }
                }
            } catch (_) {}
        }
        // 3. Pixel-level paint-order check via elementsFromPoint across visible slice of target
        if (typeof document.elementsFromPoint === 'function') {
            const tr = target.getBoundingClientRect();
            const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
            const vh = window.innerHeight || document.documentElement.clientHeight || 720;
            const cx = Math.max(4, Math.min(vw - 4, tr.left + tr.width * 0.5));
            const xs = Array.from(new Set(
                [cx, tr.left + 12, tr.left + 40, tr.left + 72]
                    .map((x) => Math.round(Math.max(4, Math.min(vw - 4, x))))
            ));
            const ys = [4, 24, 48, 72, tr.top + 6, tr.top + 32, tr.top + tr.height * 0.5]
                .map((y) => Math.round(Math.max(2, Math.min(vh - 2, y))));
            for (let pass = 0; pass < 3; pass++) {
                let hidAny = false;
                for (const y of ys) {
                    for (const x of xs) {
                        const stack = document.elementsFromPoint(x, y) || [];
                        for (const topEl of stack) {
                            if (!topEl || topEl === target || topEl === document.body || topEl === document.documentElement) break;
                            if (target.contains(topEl) || topEl.contains(target)) break;
                            if (!captureRestoreState.hiddenSet.has(topEl)) {
                                hideOneOverlayElement(topEl);
                                hidAny = true;
                            }
                        }
                    }
                }
                if (!hidAny) break;
            }
        }
    }

    function measureCaptureSlice(target, sc, source) {
        const r = target.getBoundingClientRect();
        const bounds = getClippingBounds(target);
        const vw = bounds.vw;
        const vh = bounds.vh;
        const dpr = window.devicePixelRatio || 1;

        const clipLeft = Math.max(0, bounds.left, r.left);
        const clipRight = Math.min(vw, bounds.right, r.right);
        const clipTop = Math.max(0, bounds.top, r.top);
        const clipBottom = Math.min(vh, bounds.bottom, r.bottom);

        return {
            ok: true,
            source,
            dpr,
            viewportWidth: vw,
            viewportHeight: vh,
            targetWidth: Math.max(1, Math.round(r.width)),
            targetHeight: Math.max(1, Math.round(r.height)),
            clip: {
                left: clipLeft,
                top: clipTop,
                width: Math.max(0, clipRight - clipLeft),
                height: Math.max(0, clipBottom - clipTop)
            },
            destX: Math.max(0, Math.round(clipLeft - r.left)),
            destY: Math.max(0, Math.round(clipTop - r.top)),
            coveredBottomY: Math.max(0, clipBottom - r.top),
            coveredRightX: Math.max(0, clipRight - r.left),
            debug: {
                ver: BRIDGE_VERSION,
                dx: Math.max(0, Math.round(clipLeft - r.left)),
                rL: Math.round(r.left),
                rR: Math.round(r.right),
                bL: Math.round(bounds.left),
                bR: Math.round(bounds.right),
                sL: getHorizontalScrollAncestors(target).map((a) => Math.round(a.scrollLeft)).join(',') || '0',
                wX: Math.round(window.scrollX || 0)
            }
        };
    }

    async function prepareCapture(questionId = '') {
        finishCapture();
        const picked = pickCaptureTarget(questionId);
        const target = picked.el;
        const sc = findScrollContainer(target);

        const restore = {
            winScrollX: window.scrollX,
            winScrollY: window.scrollY,
            sc: sc,
            scScrollTop: sc ? sc.scrollTop : 0,
            hiddenEls: [],
            hiddenSet: new Set()
        };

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

        captureRestoreState = { ...restore, target, source: picked.source };

        hideObstructingOverlays(target);
        await scrollTargetOffsetToTop(target, sc, 0, 0);
        hideObstructingOverlays(target);
        await nextFrames(2);
        return measureCaptureSlice(target, sc, picked.source);
    }

    async function scrollCaptureSlice(offsetY, offsetX = 0) {
        if (!captureRestoreState || !captureRestoreState.target || !captureRestoreState.target.isConnected) {
            throw new Error('Capture target bị mất khỏi DOM khi đang cuộn.');
        }
        const { target, sc, source } = captureRestoreState;
        await scrollTargetOffsetToTop(target, sc, Number(offsetY) || 0, Number(offsetX) || 0);
        hideObstructingOverlays(target);
        await nextFrames(2);
        return measureCaptureSlice(target, sc, source);
    }

    function finishCapture() {
        const st = captureRestoreState;
        captureRestoreState = null;
        if (!st) return { ok: true };
        for (const h of st.hiddenEls || []) {
            try {
                if (h.vis) h.el.style.setProperty('visibility', h.vis, h.pri || '');
                else h.el.style.removeProperty('visibility');
                if (h.pe) h.el.style.setProperty('pointer-events', h.pe, h.pePri || '');
                else h.el.style.removeProperty('pointer-events');
            } catch (_) {}
        }
        try {
            if (st.sc && st.sc !== document.scrollingElement && st.sc !== document.documentElement && st.sc !== document.body) {
                st.sc.scrollTop = st.scScrollTop;
            }
            window.scrollTo(0, st.winScrollY);
            resetTableHorizontalScroll(st.target);
        } catch (_) {}
        return { ok: true };
    }

    // ==========================================
    // EDIT / AUTOFILL V2 + TIKZ IMAGE + SAVE VERIFY
    // ==========================================
    const PENCIL2_PRIORITY_SELECTORS = [
        'a[title="Chỉnh sửa câu hỏi"]',
        'a[title*="Chỉnh sửa câu hỏi" i]',
        'span[title*="Chỉnh sửa câu hỏi" i]',
        '[title="Chỉnh sửa câu hỏi"]',
        '.text-muted-700 a[href*="questionId"]',
        '.question-header-toolbar a[title*="Chỉnh sửa" i]',
        '.question-header-toolbar span[title*="Chỉnh sửa" i]',
        '.question-header-toolbar [title*="Chỉnh sửa" i]',
        '.question-header-toolbar a[href*="questionId"]',
        '.question-header-toolbar a[title*="sửa" i]',
        '.question-header-toolbar a'
    ];

    function getVisibleModalBodies() {
        const bodies = Array.from(document.querySelectorAll('.ant-modal-body, .ant-drawer-body, [role="dialog"] .ant-modal-body, div[role="dialog"]:not(.ant-modal-wrap)'));
        const seen = new Set();
        const out = [];
        for (const el of bodies) {
            if (!el || seen.has(el)) continue;
            seen.add(el);
            const wrap = el.closest('.ant-modal-wrap');
            if (wrap && window.getComputedStyle(wrap).display === 'none') continue;
            if (!isElementVisible(el)) continue;
            out.push(el);
        }
        return out;
    }

    function getActiveEditContainer() {
        const modals = getVisibleModalBodies();
        for (let i = modals.length - 1; i >= 0; i--) {
            const m = modals[i];
            if (m.querySelector('form .wrapper-quill, form .grid-editor, form .form-button-groups button, .grid-editor')) {
                return m;
            }
        }
        const extForm = Array.from(document.querySelectorAll('form')).find((f) => {
            if (!isElementVisible(f) || f.closest('.question-bank-search')) return false;
            return !!(f.querySelector('.wrapper-quill, .ql-editor, .grid-editor, .text-input-wrapper') && findUpdateButton(f));
        });
        if (extForm) return extForm;
        if (modals.length > 0) return modals[modals.length - 1];
        return document;
    }

    function isPencil1UpdateTitle(el) {
        if (!el) return false;
        const t = (el.getAttribute('title') || el.title || '').trim().toLowerCase();
        return t === 'cập nhật câu hỏi' || t.includes('cập nhật câu hỏi');
    }

    function findPencil2InScope(scopeRoot = document, skipEl = null) {
        const root = scopeRoot || document;
        for (const sel of PENCIL2_PRIORITY_SELECTORS) {
            for (const el of root.querySelectorAll(sel)) {
                if (el === skipEl || (skipEl && skipEl.contains(el)) || !isElementVisible(el)) continue;
                const target = el.matches('a, button, span[title], span.cursor-pointer, [role="button"]')
                    ? el
                    : (el.closest('a, button, span[title], span.cursor-pointer, [role="button"]') || el);
                if (target !== skipEl && !isPencil1UpdateTitle(el) && !isPencil1UpdateTitle(target)) return target;
            }
        }
        return null;
    }

    function isEditFormOpen() {
        const modals = getVisibleModalBodies();
        const activeScope = modals.length > 0 ? modals[modals.length - 1] : document;

        // Stage 1 ("Restricted View" modal) shows Pencil 2 (<a title="Chỉnh sửa câu hỏi">):
        // do NOT treat Stage 1 as true Stage 2 Edit mode while Pencil 2 is visible inside that scope!
        if (modals.length > 0 && findPencil2InScope(activeScope, null)) {
            return false;
        }
        if (modals.length === 0 && findPencil2InScope(document, null)) {
            return false;
        }

        const directQuills = activeScope.querySelectorAll('.wrapper-quill, .ql-editor, .ql-container, .ProseMirror');
        if (Array.from(directQuills).some((el) => isElementVisible(el) || !!el.closest('.wrapper-quill'))) {
            return true;
        }

        if (modals.length > 0) {
            const m = activeScope;
            if (m.querySelector('form div.form-button-groups button, .hints, .solutions, .text-input-wrapper, .grid-editor, div.reactgrid')) {
                return true;
            }
            if (m.querySelector('form, button, input:not([type="hidden"]), textarea')) {
                return true;
            }
        }
        return false;
    }

    function hasLoadingSpinner() {
        const spins = document.querySelectorAll('.ant-spin-spinning, .ant-modal-wrap .ant-spin-spinning, .ant-drawer .ant-spin-spinning, [role="dialog"] .ant-spin-spinning, [aria-busy="true"]');
        return Array.from(spins).some(isElementVisible);
    }

    function hasEditModalOrSpinner() {
        if (hasLoadingSpinner()) return true;
        const wraps = document.querySelectorAll('.ant-modal-content, .ant-drawer-content, [role="dialog"]');
        return Array.from(wraps).some(isElementVisible);
    }

    function scrollBtnIntoSafeView(el) {
        try { el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' }); } catch (_) {}
        let rect = el.getBoundingClientRect();
        const vw = window.innerWidth || document.documentElement.clientWidth || 1920;
        if (rect.left < 20 || rect.right > vw - 20) {
            let anc = el.parentElement;
            while (anc && anc !== document.body && anc !== document.documentElement) {
                if (anc.scrollWidth > anc.clientWidth + 4) {
                    const ancRect = anc.getBoundingClientRect();
                    const curCenter = (rect.left + rect.right) / 2;
                    const targetCenter = ancRect.left + ancRect.width / 2;
                    anc.scrollLeft += (curCenter - targetCenter);
                    rect = el.getBoundingClientRect();
                    if (rect.left >= 20 && rect.right <= vw - 20) break;
                }
                anc = anc.parentElement;
            }
        }
        if (rect.top < 64) {
            try { window.scrollBy(0, rect.top - 96); } catch (_) {}
            rect = el.getBoundingClientRect();
        }
        return {
            x: Math.round(rect.left + Math.max(2, rect.width) / 2),
            y: Math.round(rect.top + Math.max(2, rect.height) / 2),
            rect
        };
    }

    function recordEditTrace(step, extra = {}) {
        if (!Array.isArray(window.__MEP_EDIT_TRACE)) window.__MEP_EDIT_TRACE = [];
        window.__MEP_EDIT_TRACE.push({
            t: new Date().toLocaleTimeString(),
            step,
            url: location.href,
            ...extra
        });
        if (window.__MEP_EDIT_TRACE.length > 35) window.__MEP_EDIT_TRACE.shift();
    }

    function tryReactFiberOnClick(el) {
        const targets = [el, el && el.querySelector('svg, i, a'), el && el.parentElement].filter(Boolean);
        for (const node of targets) {
            try {
                const propsKey = Object.keys(node).find((k) => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'));
                const props = propsKey ? node[propsKey] : null;
                if (props && typeof props.onClick === 'function') {
                    const pos = scrollBtnIntoSafeView(node);
                    props.onClick({
                        type: 'click',
                        target: node,
                        currentTarget: node,
                        clientX: pos.x,
                        clientY: pos.y,
                        button: 0,
                        buttons: 1,
                        preventDefault: () => {},
                        stopPropagation: () => {},
                        nativeEvent: new MouseEvent('click', { bubbles: true, cancelable: true, clientX: pos.x, clientY: pos.y })
                    });
                    recordEditTrace('react_props_onClick_invoked', { tag: node.tagName, key: propsKey });
                    return true;
                }
            } catch (e) {
                recordEditTrace('react_props_onClick_err', { err: String(e && e.message || e) });
            }
        }
        return false;
    }

    function findEditCandidates(questionId = '', excludeEl = null) {
        let rowScope = null;
        if (questionId) {
            const panel = document.getElementById(`question-wrapper-id-${questionId}`);
            if (panel) rowScope = panel.closest('tr.tw-table-row, tr.ant-table-row, tr');
            if (!rowScope) {
                rowScope = Array.from(document.querySelectorAll('table.tw-table tbody tr, tr.tw-table-row, tr.ant-table-row'))
                    .find((tr) => isElementVisible(tr) && (tr.textContent || '').includes(questionId)) || null;
            }
        }
        const searchRoots = rowScope ? [rowScope, document] : [document];

        let editBtn1 = null;
        let matchedSel1 = '';
        const selectors1 = [
            'table.tw-table tbody tr span[title="Cập nhật câu hỏi"]',
            'table.tw-table tbody tr span.cursor-pointer[title*="Cập nhật" i]',
            'table.tw-table tbody tr span.cursor-pointer[title*="sửa" i]',
            'table.tw-table tbody tr [title*="Cập nhật câu hỏi" i]',
            'table.tw-table tbody tr [title*="Chỉnh sửa" i]',
            '[title="Cập nhật câu hỏi"]',
            'table.tw-table tbody tr a[href*="questionId"]',
            'table.tw-table tbody tr a[title*="sửa" i]',
            'table.tw-table tbody tr a[title*="cập nhật" i]',
            'table.tw-table tbody tr svg.lucide-square-pen',
            'table.tw-table tbody tr svg.lucide-pen-box',
            'table.tw-table tbody tr svg.lucide-edit',
            'table.tw-table tbody tr svg.lucide-pen-square',
            'table.tw-table tbody tr .anticon-edit',
            'table.tw-table tbody tr i[aria-label*="edit"]',
            'table.tw-table tbody tr a',
            'table.tw-table tbody tr button',
            '.tw-table tbody tr [title*="Cập nhật" i]',
            '.tw-table tbody tr a[href*="questionId"]',
            '.tw-table tbody tr a',
            'table tbody tr a[href*="questionId"]',
            'table.tw-table tr:not(:first-child) [title*="Cập nhật" i]',
            'table.tw-table tr:not(:first-child) a[href*="questionId"]',
            'table.tw-table tr:not(:first-child) svg.lucide-square-pen',
            'table.tw-table tr:not(:first-child) a',
            'table.tw-table tr:not(:first-child) button',
            'tr.ant-table-row i[aria-label="icon: edit"]',
            'tr.ant-table-row a',
            'tr.ant-table-row button'
        ];
        for (const root of searchRoots) {
            for (const sel of selectors1) {
                for (const el of root.querySelectorAll(sel)) {
                    if (!isElementVisible(el) || el.closest('.question-panel__content')) continue;
                    editBtn1 = el.matches('a, button, span[title], span.cursor-pointer, [role="button"]')
                        ? el
                        : (el.closest('a, button, span[title], span.cursor-pointer, [role="button"]') || el);
                    matchedSel1 = sel;
                    break;
                }
                if (editBtn1) break;
            }
            if (editBtn1) break;
        }

        if (!editBtn1) {
            const firstRow = rowScope || Array.from(document.querySelectorAll('table.tw-table tbody tr, table.tw-table tr:not(:first-child), tr.ant-table-row')).find(isElementVisible);
            if (firstRow) {
                const clickables = firstRow.querySelectorAll('span.cursor-pointer, a, button, [role="button"], svg, i');
                for (const el of clickables) {
                    if (!isElementVisible(el) || el.closest('.question-panel__content')) continue;
                    const title = (el.title || el.getAttribute('title') || el.getAttribute('aria-label') || '').toLowerCase();
                    const href = (el.getAttribute('href') || '').toLowerCase();
                    const hasPen = !!el.querySelector('svg.lucide-square-pen, svg.lucide-edit, svg.lucide-pen-box, svg[data-icon="edit"], i.anticon-edit');
                    if (title.includes('sửa') || title.includes('cập nhật') || href.includes('questionid') || hasPen) {
                        editBtn1 = el.closest('a, button, span[title], span.cursor-pointer, [role="button"]') || el;
                        matchedSel1 = 'firstRowScan';
                        break;
                    }
                }
            }
        }

        const selectors2 = [
            ...PENCIL2_PRIORITY_SELECTORS,
            '.question-header-toolbar [title*="Cập nhật" i]',
            '.question-header-toolbar span.cursor-pointer',
            '.question-header-toolbar svg.lucide-square-pen',
            '.question-header-toolbar svg.lucide-pen-box',
            '.question-header-toolbar svg.lucide-edit',
            '.question-header-toolbar svg.lucide-pen-square',
            'div.rounded.px-3.py-2 a[href*="questionId"]',
            'div.rounded.px-3.py-2 a[title*="sửa" i]',
            'div.rounded.px-3.py-2 a',
            'div.rounded.px-3.py-2 span.cursor-pointer',
            'div.rounded.px-3.py-2 svg.lucide-square-pen',
            '.question-panel a[title*="Chỉnh sửa" i]',
            '.question-panel a[title*="sửa" i]',
            '.question-panel a[href*="questionId"]',
            '.ant-modal-body a[title*="Chỉnh sửa" i]',
            '.ant-modal-body a[href*="questionId"]',
            '.ant-modal-body a[title*="sửa" i]',
            '.ant-modal-body i[aria-label="icon: edit"]',
            '.ant-modal i[aria-label="icon: edit"]',
            'i[aria-label="icon: edit"]',
            'svg[data-icon="edit"]',
            'svg[data-icon="pen"]'
        ];

        const findVisiblePencil2 = (skipEl = excludeEl || editBtn1) => {
            const modals = getVisibleModalBodies();
            const topBody = modals.length > 0 ? modals[modals.length - 1] : null;
            const topWrap = topBody ? (topBody.closest('.ant-modal-content, .ant-modal-wrap, [role="dialog"]') || topBody) : null;
            const searchScopes = topWrap
                ? (modals.length >= 2 ? [topWrap] : [topWrap, document])
                : [document];
            for (const scope of searchScopes) {
                for (const sel of selectors2) {
                    for (const el of scope.querySelectorAll(sel)) {
                        if (el === skipEl || (skipEl && skipEl.contains(el)) || !isElementVisible(el)) continue;
                        if (el.closest('table.tw-table') && (!topWrap || !topWrap.contains(el))) continue;
                        if (modals.length >= 2 && topWrap && !topWrap.contains(el)) continue;
                        const target = el.matches('a, button, span[title], span.cursor-pointer, [role="button"]')
                            ? el
                            : (el.closest('a, button, span[title], span.cursor-pointer, [role="button"]') || el);
                        if (target !== skipEl && !isPencil1UpdateTitle(el) && !isPencil1UpdateTitle(target)) return target;
                    }
                }
            }
            if (modals.length >= 2) return null;
            const containers = document.querySelectorAll('.question-header-toolbar, div.rounded.px-3.py-2, .question-panel, [id^="question-wrapper"], .ant-modal-body, .ant-modal, .whitebox');
            for (const container of containers) {
                if (!isElementVisible(container)) continue;
                const cand = container.querySelector('a[href*="questionId"], [title*="Chỉnh sửa" i], [title*="sửa" i], svg.lucide-square-pen, svg.lucide-edit, i[aria-label="icon: edit"]');
                if (cand && cand !== skipEl && !(skipEl && skipEl.contains(cand)) && isElementVisible(cand)) {
                    const t = cand.closest('a, button, span[title], span.cursor-pointer, [role="button"]') || cand;
                    if (t !== skipEl && !isPencil1UpdateTitle(cand) && !isPencil1UpdateTitle(t)) return t;
                }
            }
            return null;
        };

        return { editBtn1, matchedSel1, findVisiblePencil2 };
    }

    function describeEl(el) {
        if (!el) return null;
        const rKeys = Object.keys(el).filter((k) => k.startsWith('__react'));
        const pos = el.getBoundingClientRect();
        const cx = Math.round(pos.left + Math.max(2, pos.width) / 2);
        const cy = Math.round(pos.top + Math.max(2, pos.height) / 2);
        const hitEl = document.elementFromPoint(cx, cy);
        return {
            tag: el.tagName.toLowerCase(),
            title: el.getAttribute('title') || '',
            cls: (el.className || '').toString(),
            reactKeys: rKeys,
            outer: (el.outerHTML || '').slice(0, 260),
            rect: { x: cx, y: cy, top: Math.round(pos.top), w: Math.round(pos.width), h: Math.round(pos.height) },
            hitTag: hitEl ? `${hitEl.tagName.toLowerCase()}.${(hitEl.className || '').toString().slice(0, 40)}` : 'null',
            containedHit: !!(hitEl && (el === hitEl || el.contains(hitEl) || hitEl.contains(el)))
        };
    }

    async function waitAndFinishOpenEdit(questionId = '', prevStage = 'pencil1', options = {}) {
        const allowHw = !!(options && options.allowHardwareFallback);
        const { editBtn1, findVisiblePencil2 } = findEditCandidates(questionId);
        let sawSpinnerOrModal = false;
        const waitDeadline = Date.now() + 8000;

        while (Date.now() < waitDeadline) {
            const modalsNow = getVisibleModalBodies();
            const topScope = modalsNow.length > 0 ? modalsNow[modalsNow.length - 1] : document;
            const editBtn2 = (prevStage === 'pencil1') ? findVisiblePencil2(editBtn1) : null;

            if (editBtn2) {
                const pos2 = scrollBtnIntoSafeView(editBtn2);
                recordEditTrace('pencil2_found', describeEl(editBtn2));
                const beforeModals = modalsNow.length;
                const inner2 = editBtn2.querySelector('a, button, svg, i') || editBtn2;
                simulateClick(inner2);

                const p2MaxTicks = allowHw ? 3 : 8;
                const p2StepMs = allowHw ? 70 : 100;
                for (let w = 0; w < p2MaxTicks; w++) {
                    await sleep(p2StepMs);
                    const nowModals = getVisibleModalBodies();
                    if ((nowModals.length > beforeModals || !isElementVisible(editBtn2)) && isEditFormOpen()) {
                        recordEditTrace('form_open_after_pencil2', { modals: nowModals.length });
                        return { ok: true, stage: 'pencil2' };
                    }
                    if (hasLoadingSpinner() || nowModals.length > beforeModals) {
                        for (let s = 0; s < 15; s++) {
                            await sleep(100);
                            if (isEditFormOpen()) return { ok: true, stage: 'pencil2_spin' };
                        }
                    }
                }
                if (tryReactFiberOnClick(editBtn2)) {
                    await sleep(120);
                    if (isEditFormOpen()) return { ok: true, stage: 'pencil2_react' };
                }
                if (allowHw) {
                    const pos2Hw = scrollBtnIntoSafeView(inner2);
                    return { ok: false, needTrustedClick: true, stage: 'pencil2', x: pos2Hw.x, y: pos2Hw.y, desc: editBtn2.title || editBtn2.tagName };
                }
            }

            if (isEditFormOpen()) {
                // Brief settle check in case Pencil 2 mounts right after Modal #1 header
                if (prevStage === 'pencil1' && modalsNow.length <= 1) await sleep(90);
                const topPencil2 = modalsNow.length >= 2
                    ? findPencil2InScope(modalsNow[modalsNow.length - 1], editBtn1)
                    : findVisiblePencil2(editBtn1);
                if (!topPencil2 && isEditFormOpen()) {
                    recordEditTrace('form_open_detected', { prevStage, modals: getVisibleModalBodies().length });
                    return { ok: true, stage: prevStage };
                }
            }
            if (hasEditModalOrSpinner() || (modalsNow.length > 0 && findPencil2InScope(topScope, editBtn1))) {
                sawSpinnerOrModal = true;
            }
            await sleep(80);
        }

        if (sawSpinnerOrModal) {
            const extraDeadline = Date.now() + 4000;
            while (Date.now() < extraDeadline) {
                if (isEditFormOpen()) return { ok: true, stage: prevStage + '_late' };
                await sleep(150);
            }
        }
        throw new Error(`Không mở được form soạn thảo LMS sau bước ${prevStage} (kiểm tra dom_dump_lms.txt).`);
    }

    async function doOpenEdit(questionId = '', options = {}) {
        const allowHw = !!(options && options.allowHardwareFallback);
        window.__MEP_EDIT_TRACE = [];
        window.scrollTo(0, 0);
        const scrollable = document.querySelector('.question-panel, [id^="question-wrapper"], .ant-modal-body, .ant-modal, .modal_dialog_ant, div.question, .whitebox');
        if (scrollable) {
            try { scrollable.scrollTo(0, 0); } catch (_) {}
        }
        await sleep(40);

        if (isEditFormOpen()) {
            recordEditTrace('already_open');
            return { ok: true, alreadyOpen: true };
        }

        const initialModals = getVisibleModalBodies();
        if (initialModals.length > 0) {
            const topWrap = initialModals[initialModals.length - 1].closest('.ant-modal-content, .ant-modal-wrap, [role="dialog"]') || initialModals[initialModals.length - 1];
            if (findPencil2InScope(topWrap, null)) {
                recordEditTrace('stage1_modal_already_open');
                return await waitAndFinishOpenEdit(questionId, 'pencil1', options);
            }
        }

        const { editBtn1, matchedSel1, findVisiblePencil2 } = findEditCandidates(questionId);
        const urlBefore = location.href;

        if (editBtn1) {
            const pos1 = scrollBtnIntoSafeView(editBtn1);
            await sleep(30);
            recordEditTrace('pencil1_found', { selector: matchedSel1, ...describeEl(editBtn1) });

            const innerTarget = editBtn1.querySelector('a, button, svg, i') || editBtn1;
            simulateClick(innerTarget);

            let openedOrProgressed = false;
            const modalCount0 = getVisibleModalBodies().length;
            const wMax = allowHw ? 4 : 12;
            const wStep = allowHw ? 75 : 110;
            for (let w = 0; w < wMax; w++) {
                await sleep(wStep);
                if (findVisiblePencil2(editBtn1)) {
                    openedOrProgressed = true;
                    break;
                }
                if (getVisibleModalBodies().length > modalCount0 || location.href !== urlBefore || hasEditModalOrSpinner()) {
                    openedOrProgressed = true;
                    // Give Stage-1 modal a short moment to mount Pencil 2 toolbar before checking isEditFormOpen()
                    await sleep(90);
                    if (isEditFormOpen() && !findVisiblePencil2(editBtn1)) {
                        recordEditTrace('form_open_after_pencil1_click');
                        return { ok: true, clicked: editBtn1.getAttribute('title') || editBtn1.tagName };
                    }
                    break;
                }
                if (isEditFormOpen()) {
                    await sleep(90);
                    if (!findVisiblePencil2(editBtn1)) {
                        recordEditTrace('form_open_after_pencil1_click');
                        return { ok: true, clicked: editBtn1.getAttribute('title') || editBtn1.tagName };
                    }
                    openedOrProgressed = true;
                    break;
                }
            }

            if (!openedOrProgressed) {
                if (tryReactFiberOnClick(editBtn1)) {
                    for (let w = 0; w < 5; w++) {
                        await sleep(70);
                        if (isEditFormOpen()) return { ok: true, clicked: 'react_onClick' };
                        if (location.href !== urlBefore || hasEditModalOrSpinner() || findVisiblePencil2(editBtn1)) {
                            openedOrProgressed = true;
                            break;
                        }
                    }
                }
            }

            if (!openedOrProgressed && allowHw) {
                const posHw = scrollBtnIntoSafeView(innerTarget || editBtn1);
                recordEditTrace('request_trusted_hw_click_pencil1', posHw);
                return {
                    ok: false,
                    needTrustedClick: true,
                    stage: 'pencil1',
                    x: posHw.x,
                    y: posHw.y,
                    desc: editBtn1.getAttribute('title') || editBtn1.tagName
                };
            }

            if (!openedOrProgressed) {
                clickElementThoroughly(editBtn1);
                await sleep(260);
            }
        } else {
            recordEditTrace('pencil1_not_found', { questionId });
        }

        if (isEditFormOpen() && !findVisiblePencil2(editBtn1)) {
            return { ok: true };
        }

        return await waitAndFinishOpenEdit(questionId, 'pencil1', options);
    }

    function findCardContainerByTitle(titleKeywords, scopeRoot = document) {
        const root = scopeRoot || document;
        const cards = root.querySelectorAll('.ant-card, .ant-card-bordered, .ant-row, .col-md-12');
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

    function isNoImageTikz(code) {
        if (!code || typeof code !== 'string') return false;
        const normalized = code
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[đĐ]/g, 'd');
        return /khong\s+co\s+hinh/i.test(normalized);
    }

    function getEffectiveTikzImage(payload) {
        if (!payload || !payload.tikz_image) return '';
        if (payload.tikz_no_image || isNoImageTikz(payload.tikz_latex)) return '';
        return payload.tikz_image;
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

        flashElementHighlight(editorElement, 'active', 3500);
        await sleep(30);
        editorElement.focus();

        const targetP = document.createElement('p');
        targetP.appendChild(document.createElement('br'));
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
        } catch (_) {}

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
        const hasAnyImg = editorElement.querySelectorAll('img').length > 0;
        if (hasAnyImg) flashElementHighlight(editorElement, 'done', 2200);
        await nextFrames(1);
        await sleep(20);
        return hasAnyImg;
    }

    async function insertIntoQuill(editorElement, textContent, options = {}) {
        if (!editorElement || !textContent) return false;
        flashElementHighlight(editorElement, 'active', 2600);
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
        await sleep(20);
        // Remove empty placeholder <p><br></p> Quill MutationObserver may have inserted when no <img> exists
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
            anchorP.appendChild(document.createElement('br'));
            if (imagePosition === 'start') {
                editorElement.appendChild(anchorP);
            } else {
                editorElement.insertBefore(anchorP, editorElement.firstChild);
            }
            await sleep(15);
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
            await sleep(15);
            execOk = !!document.execCommand('insertHTML', false, fullHtml);
        } catch (_) {
            execOk = false;
        }
        if (anchorP && editorElement.contains(anchorP) && anchorP.textContent.trim() === '' && anchorP.querySelectorAll('img').length === 0) {
            anchorP.remove();
        }
        await sleep(20);

        const wantsText = textContent.trim().length > 0;
        const hasInsertedText = (editorElement.textContent || '').trim().length > 0;
        if (wantsText && (!execOk || !hasInsertedText)) {
            if (!hasInsertedText) {
                // Direct DOM fallback: works reliably even when Chrome SidePanel or another OS window holds focus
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
        const okText = (editorElement.textContent || '').trim().length > 0 || !wantsText;
        if (okText) flashElementHighlight(editorElement, 'done', 3200);
        await nextFrames(1);
        await sleep(20);
        return okText;
    }

    function isEditorInteractiveVisible(ed) {
        if (!ed || !ed.isConnected) return false;
        try {
            const st = window.getComputedStyle(ed);
            if (st && (st.display === 'none' || st.visibility === 'hidden')) return false;
        } catch (_) {}
        const rect = ed.getBoundingClientRect();
        return rect.width > 5 && rect.height > 5;
    }

    function resolveWrapperClickTarget(wrapperEl, childSelectors) {
        if (!wrapperEl) return null;
        for (const sel of childSelectors) {
            const matches = wrapperEl.querySelectorAll(sel);
            for (const el of matches) {
                if (!el || !el.isConnected) continue;
                try {
                    const st = window.getComputedStyle(el);
                    if (st && (st.display === 'none' || st.visibility === 'hidden')) continue;
                } catch (_) {}
                const r = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                if (r && r.width > 2 && r.height > 2) return el;
            }
        }
        return wrapperEl;
    }

    async function activateAndFindEditor(wrapperEl) {
        if (!wrapperEl) return null;
        let editor = wrapperEl.querySelector('.ql-editor');
        if (editor && isEditorInteractiveVisible(editor)) return editor;

        const clickTarget = resolveWrapperClickTarget(wrapperEl, [
            'i[aria-label="icon: edit"]',
            '.display-html-wrapper',
            '.content-display',
            'svg',
            '.quill'
        ]);
        try { clickTarget.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
        // AutoFill V2 speed: editor already mounted (even if 0x0 hidden) -> one click + short settle, retrying wrapperEl if still collapsed
        if (editor && editor.isConnected) {
            simulateClick(clickTarget);
            for (let i = 0; i < 6; i++) {
                await sleep(25);
                if (isEditorInteractiveVisible(editor)) break;
            }
            if (!isEditorInteractiveVisible(editor) && clickTarget !== wrapperEl) {
                simulateClick(wrapperEl);
                for (let i = 0; i < 4; i++) {
                    await sleep(25);
                    if (isEditorInteractiveVisible(editor)) break;
                }
            }
            return wrapperEl.querySelector('.ql-editor') || editor;
        }
        await sleep(15);
        simulateClick(clickTarget);
        for (let i = 0; i < 36; i++) {
            editor = wrapperEl.querySelector('.ql-editor');
            if (editor && isEditorInteractiveVisible(editor)) {
                await nextFrames(1);
                return editor;
            }
            if (i === 12 && clickTarget !== wrapperEl) {
                simulateClick(wrapperEl);
            }
            await sleep(40);
        }
        if (editor) {
            try { wrapperEl.click(); } catch (_) {}
            await sleep(70);
            return editor;
        }
        return null;
    }

    async function findEditorFor(field, typeCode, scopeContainer = null) {
        const container = scopeContainer || getActiveEditContainer();
        let editor = null;
        if (field === 'debai') {
            const debaiContainer = container.querySelector('.col-md-12 .wrapper-quill')
                || Array.from(container.querySelectorAll('.wrapper-quill')).find((w) => !w.closest('.hints') && !w.closest('.solutions') && !w.closest('.col-md-9'));
            editor = await activateAndFindEditor(debaiContainer);
            if (!editor) {
                for (const w of container.querySelectorAll('.wrapper-quill')) {
                    if (!w.closest('.hints') && !w.closest('.solutions') && !w.closest('.col-md-9')) {
                        editor = await activateAndFindEditor(w);
                        if (editor) break;
                    }
                }
            }
        } else if (field === 'goiy') {
            const hintsEl = container.querySelector('.hints .wrapper-quill, .hints') || findCardContainerByTitle(['gợi ý', 'hint'], container);
            editor = await activateAndFindEditor(hintsEl);
        } else if (field === 'loigiai') {
            const solEl = container.querySelector('.solutions .wrapper-quill, .solutions') || findCardContainerByTitle(['lời giải', 'hướng dẫn', 'solution', 'explanation'], container);
            editor = await activateAndFindEditor(solEl);
        }
        if (editor) return editor;

        const allEditors = container.querySelectorAll('.ql-editor');
        let map = INDEX_MAPPING[typeCode] || INDEX_MAPPING.DUNG_SAI;
        if (typeCode === 'TRAC_NGHIEM' && allEditors.length < 5) {
            map = { debai: 0, goiy: 1, loigiai: 2 };
        }
        const idx = map[field];
        return idx !== undefined ? allEditors[idx] || null : null;
    }

    async function fillMainFields(payload, isFinalRun, container = null) {
        const scope = container || getActiveEditContainer();
        const typeCode = payload.typeCode;
        const cachedEditors = { debai: null, goiy: null, loigiai: null };
        const tikzImage = getEffectiveTikzImage(payload);

        if (payload.debai || (isFinalRun && tikzImage)) {
            showAutofillToast('Điền Đề bài...', 'run');
            const editor = await findEditorFor('debai', typeCode, scope);
            if (editor) {
                cachedEditors.debai = editor;
                if (payload.debai) {
                    await insertIntoQuill(editor, payload.debai, { imagePosition: 'end' });
                    await sleep(20);
                }
                if (isFinalRun && tikzImage) {
                    showAutofillToast('Chèn ảnh TikZ vào Đề bài...', 'run');
                    await insertTikzImageIntoQuill(editor, tikzImage, 'end');
                    if (payload.debai && (editor.textContent || '').trim().length === 0) {
                        await insertIntoQuill(editor, payload.debai, { imagePosition: 'end' });
                    }
                    await sleep(25);
                }
            }
        }
        if (payload.goiy) {
            showAutofillToast('Điền Gợi ý...', 'run');
            const editor = await findEditorFor('goiy', typeCode, scope);
            if (editor) {
                cachedEditors.goiy = editor;
                await insertIntoQuill(editor, payload.goiy);
                await sleep(20);
            }
        }
        if (payload.loigiai || (isFinalRun && tikzImage)) {
            showAutofillToast('Điền Lời giải...', 'run');
            const editor = await findEditorFor('loigiai', typeCode, scope);
            if (editor) {
                cachedEditors.loigiai = editor;
                if (payload.loigiai) {
                    await insertIntoQuill(editor, payload.loigiai, { imagePosition: 'start' });
                    await sleep(20);
                }
                if (isFinalRun && tikzImage) {
                    showAutofillToast('Chèn ảnh TikZ vào Lời giải...', 'run');
                    await insertTikzImageIntoQuill(editor, tikzImage, 'start');
                    if (payload.loigiai && (editor.textContent || '').trim().length === 0) {
                        await insertIntoQuill(editor, payload.loigiai, { imagePosition: 'start' });
                    }
                    await sleep(25);
                }
            }
        }
        return cachedEditors;
    }

    const NON_ANSWER_INPUT_VALS = new Set([
        'editing', 'completed_editing', 'approved', 'rejected', 'approve',
        'learn', 'exam', 'survey', 'video'
    ]);
    const OPTION_CARD_KW = ['đáp án', 'phương án', 'lựa chọn', 'câu trả lời', 'answer', 'choice'];
    const NON_OPTION_CARD_KW = ['gợi ý', 'lời giải', 'hướng dẫn', 'bình luận', 'thông tin', 'trạng thái', 'cấu hình', 'thiết lập', 'sử dụng', 'hint', 'solution', 'comment'];
    const OPTION_CONTENT_SEL = '.wrapper-quill, .ql-editor, .col-md-9.flex-item.p-r-15, div.text-input-wrapper, .display-html-wrapper, .content-display, textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not(.ant-select-search__field)';
    const CHOICE_INPUT_SEL = 'input.ant-checkbox-input, input.ant-radio-input, input[type="checkbox"]:not(.tw-table-checkbox), input[type="radio"]';
    const INLINE_TEXT_INPUT_SEL = 'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not(.ant-select-search__field), textarea';

    function getCardTitleLower(card) {
        if (!card) return '';
        const head = card.querySelector(':scope > .ant-card-head, :scope > .ant-card-head .ant-card-head-title')
            || card.querySelector('.ant-card-head, .ant-card-head-title');
        return (head ? head.textContent : '').trim().toLowerCase();
    }

    function isInsideNonOptionCard(el) {
        const card = el && el.closest ? el.closest('.ant-card') : null;
        if (!card) return false;
        const ht = getCardTitleLower(card);
        return !!(ht && NON_OPTION_CARD_KW.some((k) => ht.includes(k)) && !OPTION_CARD_KW.some((k) => ht.includes(k)));
    }

    function sortElementsInDomOrder(els) {
        const uniq = [];
        for (const el of els) {
            if (el && !uniq.includes(el)) uniq.push(el);
        }
        uniq.sort((a, b) => {
            if (a === b) return 0;
            const pos = a.compareDocumentPosition(b);
            return (pos & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : ((pos & Node.DOCUMENT_POSITION_PRECEDING) ? 1 : 0);
        });
        return uniq;
    }

    function isAnswerChoiceControlInput(inp) {
        if (!inp || !inp.isConnected || inp.disabled) return false;
        if (inp.closest('.ant-table-selection, table.tw-table, .grid-editor, div.reactgrid, .question-bank-search, .ant-comment-content, .hints, .solutions, .ant-radio-group-outline, .ant-checkbox-group, .ant-checkbox-disabled, .ant-radio-disabled, #lms-note-card, #mep-lms-hud, #mep-lms-autofill-toast')) {
            return false;
        }
        const v = String(inp.value || '').trim().toLowerCase();
        if (v && NON_ANSWER_INPUT_VALS.has(v)) return false;
        if (isInsideNonOptionCard(inp)) return false;
        return true;
    }

    function findSingleControlOptionRow(inp, boundary = document) {
        if (!inp || !inp.isConnected) return null;
        const ownLabel = inp.closest('label');
        let cur = inp.parentElement;
        for (let depth = 0; depth < 6 && cur && cur !== boundary && cur !== document.body && cur !== document.documentElement; depth++) {
            const ctrlCount = Array.from(cur.querySelectorAll(CHOICE_INPUT_SEL)).filter(isAnswerChoiceControlInput).length;
            if (ctrlCount > 1) break;
            if (ctrlCount === 1) {
                const contents = cur.querySelectorAll(OPTION_CONTENT_SEL);
                for (const contentEl of contents) {
                    if (ownLabel && (ownLabel === contentEl || ownLabel.contains(contentEl))) continue;
                    return { inp, row: cur, contentEl };
                }
            }
            cur = cur.parentElement;
        }
        return null;
    }

    function getInnermostCardsFirst(container, selector = 'div.ant-card') {
        const cards = Array.from(container.querySelectorAll(selector))
            .filter((c) => !c.closest('.hints, .solutions, .ant-comment-content, .question-bank-search'));
        // Innermost (leaf) cards first so outer container cards never shadow inner answer cards
        cards.sort((a, b) => (a.contains(b) ? 1 : (b.contains(a) ? -1 : 0)));
        return cards;
    }

    function findMultipleChoiceOptionWrappers(container) {
        const filterWrappers = (root, sel = 'div.text-input-wrapper.cursor-pointer.d-flex, div.text-input-wrapper', respectNonOptionCard = true) => {
            return Array.from(root.querySelectorAll(sel)).filter((w) => {
                if (w.closest('.hints, .solutions, .ant-comment-content, .question-bank-search')) return false;
                if (respectNonOptionCard && isInsideNonOptionCard(w)) return false;
                return true;
            });
        };
        const hasSingleRowControl = (w) => {
            let cur = w.parentElement;
            for (let d = 0; d < 6 && cur && cur !== container; d++) {
                const ctrls = Array.from(cur.querySelectorAll(CHOICE_INPUT_SEL)).filter(isAnswerChoiceControlInput);
                if (ctrls.length > 1) break;
                if (ctrls.length === 1) return true;
                cur = cur.parentElement;
            }
            return false;
        };

        const cards = getInnermostCardsFirst(container, 'div.ant-card.ant-card-bordered.ant-card-small, div.ant-card-small, div.ant-card');

        // 1. Explicit option-titled cards: prefer full 4-option match (or combined across split option cards, e.g. 2+2)
        const optCardAgg = [];
        for (const card of cards) {
            const ht = getCardTitleLower(card);
            if (ht && OPTION_CARD_KW.some((kw) => ht.includes(kw))) {
                const ws = filterWrappers(card, 'div.text-input-wrapper.cursor-pointer.d-flex, div.text-input-wrapper', false);
                const paired = ws.filter(hasSingleRowControl);
                if (paired.length >= 4) return paired.slice(0, 4);
                if (ws.length >= 4) return ws.slice(0, 4);
                optCardAgg.push(...ws);
            }
        }
        const optCardCombined = sortElementsInDomOrder(optCardAgg);
        if (optCardCombined.length >= 4) {
            const combinedPaired = optCardCombined.filter(hasSingleRowControl);
            return (combinedPaired.length >= 4 ? combinedPaired : optCardCombined).slice(0, 4);
        }

        // 2. Any card with 4 row-paired wrappers
        for (const card of cards) {
            const ht = getCardTitleLower(card);
            if (ht && NON_OPTION_CARD_KW.some((k) => ht.includes(k))) continue;
            const ws = filterWrappers(card);
            const paired = ws.filter(hasSingleRowControl);
            if (paired.length >= 4) return paired.slice(0, 4);
        }

        // 3. Leaf small cards with 4 wrappers
        const leafSmallCards = cards.filter((c) => c.classList.contains('ant-card-small') && !c.querySelector('.ant-card-small'));
        for (const card of leafSmallCards) {
            const ht = getCardTitleLower(card);
            if (ht && NON_OPTION_CARD_KW.some((k) => ht.includes(k))) continue;
            const ws = filterWrappers(card);
            if (ws.length >= 4) return ws.slice(0, 4);
        }

        // 4. Container-wide search (supports cardless Tailwind forms and plain .text-input-wrapper)
        const allValid = filterWrappers(container);
        const withChoice = allValid.filter(hasSingleRowControl);
        if (withChoice.length >= 4) return withChoice.slice(0, 4);

        const strictCursor = allValid.filter((w) => w.matches('div.text-input-wrapper.cursor-pointer.d-flex'));
        if (strictCursor.length >= 4) return strictCursor.slice(0, 4);

        // 5. Partial fallback only if no 4-option wrapper group exists anywhere
        if (optCardCombined.length > 0) return optCardCombined;
        if (withChoice.length > 0) return withChoice;
        return strictCursor;
    }

    function findMultipleChoiceAnswerInputs(container) {
        const formScope = (container && container !== document && container.querySelector && container.querySelector('form'))
            || container
            || document;
        const cards = getInnermostCardsFirst(formScope, 'div.ant-card.ant-card-bordered.ant-card-small, div.ant-card-small, div.ant-card');

        // 1. Explicit option-titled card (innermost first)
        for (const card of cards) {
            const ht = getCardTitleLower(card);
            if (ht && OPTION_CARD_KW.some((kw) => ht.includes(kw))) {
                const rawInps = Array.from(card.querySelectorAll(CHOICE_INPUT_SEL)).filter(isAnswerChoiceControlInput);
                const paired = rawInps.map((inp) => findSingleControlOptionRow(inp, card)).filter(Boolean);
                if (paired.length >= 4) return paired.slice(0, 4).map((p) => p.inp);
                if (rawInps.length >= 4) return rawInps.slice(-4);
            }
        }

        // 2. Strict row-paired inputs (checkbox/radio + option editor/content in same single-control row)
        const allPaired = Array.from(formScope.querySelectorAll(CHOICE_INPUT_SEL))
            .filter(isAnswerChoiceControlInput)
            .map((inp) => findSingleControlOptionRow(inp, formScope))
            .filter(Boolean);
        const visPaired = allPaired.filter((p) => isElementVisible(p.row));
        if (visPaired.length >= 4) return visPaired.slice(0, 4).map((p) => p.inp);
        if (allPaired.length >= 4) return allPaired.slice(0, 4).map((p) => p.inp);

        // 3. AutoFillTool_v2 Strategy 2: .col-md-9 option containers paired 1-to-1 with row checkbox/radio
        const byRow = [];
        formScope.querySelectorAll('.col-md-9.flex-item.p-r-15').forEach((opt) => {
            const row = opt.closest('.row, .d-flex, [class*="flex"], .mc-option-row') || opt.parentElement;
            if (!row) return;
            const rowInps = Array.from(row.querySelectorAll(CHOICE_INPUT_SEL)).filter(isAnswerChoiceControlInput);
            if (rowInps.length >= 1 && !byRow.includes(rowInps[0])) byRow.push(rowInps[0]);
        });
        if (byRow.length >= 4) return byRow.slice(0, 4);

        // 4. Leaf .ant-card-small > .ant-card-body (never outer .ant-card)
        const leafCardBodies = Array.from(formScope.querySelectorAll('.ant-card-bordered.ant-card-small > .ant-card-body, .ant-card-small > .ant-card-body'))
            .filter((b) => !b.closest('.hints, .solutions, .ant-comment-content, .question-bank-search') && !b.querySelector('.ant-card-small'));
        for (const body of leafCardBodies) {
            const card = body.closest('.ant-card');
            const ht = getCardTitleLower(card);
            if (ht && NON_OPTION_CARD_KW.some((k) => ht.includes(k))) continue;
            const inps = Array.from(body.querySelectorAll(CHOICE_INPUT_SEL)).filter(isAnswerChoiceControlInput);
            if (inps.length >= 4) return inps.slice(-4);
        }

        // 5. AutoFillTool_v2 last-resort fallback: ALWAYS slice(-4), never slice(0, 4)
        const allInputs = Array.from(formScope.querySelectorAll(CHOICE_INPUT_SEL)).filter(isAnswerChoiceControlInput);
        return allInputs.length > 4 ? allInputs.slice(-4) : allInputs;
    }

    function resolveMcPairedOptionRows(container) {
        const ansInps = findMultipleChoiceAnswerInputs(container);
        return ansInps.map((inp) => findSingleControlOptionRow(inp, container)).filter(Boolean);
    }

    function resolveMcInlineSlots(container, skipSlots = null) {
        const wrappers = findMultipleChoiceOptionWrappers(container);
        const paired = resolveMcPairedOptionRows(container);
        const slots = [];

        if (wrappers.length >= 4) {
            for (let i = 0; i < 4; i++) {
                slots.push({ wrapper: wrappers[i], directInput: null });
            }
        } else if (paired.length >= 4) {
            for (let i = 0; i < 4; i++) {
                const row = paired[i].row;
                if (row.querySelector('.wrapper-quill, .ql-editor') && !row.querySelector('div.text-input-wrapper')) {
                    slots.push({ wrapper: null, directInput: null, isQuillRow: true });
                    continue;
                }
                const w = row.querySelector('div.text-input-wrapper.cursor-pointer.d-flex, div.text-input-wrapper');
                if (w) {
                    slots.push({ wrapper: w, directInput: null });
                } else {
                    const txtEl = row.querySelector(INLINE_TEXT_INPUT_SEL);
                    slots.push(txtEl ? { wrapper: row, directInput: txtEl } : { wrapper: row, directInput: null });
                }
            }
        } else {
            wrappers.forEach((w) => slots.push({ wrapper: w, directInput: null }));
            for (const p of paired) {
                if (slots.length >= 4) break;
                const alreadyCovered = wrappers.some((w) => p.row.contains(w) || w.contains(p.row));
                if (alreadyCovered) continue;
                const w = p.row.querySelector('div.text-input-wrapper.cursor-pointer.d-flex, div.text-input-wrapper');
                if (w) slots.push({ wrapper: w, directInput: null });
                else {
                    const txtEl = p.row.querySelector(INLINE_TEXT_INPUT_SEL);
                    if (txtEl) slots.push({ wrapper: p.row, directInput: txtEl });
                }
            }
        }

        if (Array.isArray(skipSlots)) {
            return slots.map((s, idx) => (skipSlots[idx] ? { wrapper: null, directInput: null, skipped: true } : s));
        }
        return slots;
    }

    function findIsolatedSearchArea(wrapper, allSlotWrappers) {
        if (!wrapper) return document;
        const others = allSlotWrappers.filter((w) => w && w !== wrapper);
        const candidates = [
            wrapper.closest('.ant-form-item-control'),
            wrapper.closest('.ant-form-item-control-wrapper'),
            wrapper.closest('.mc-option-row'),
            wrapper.parentElement
        ];
        for (const cand of candidates) {
            if (cand && !others.some((o) => cand.contains(o))) {
                return cand;
            }
        }
        return wrapper;
    }

    function findSafeOutsideCommitTarget(container, preferredRoot = null) {
        const modalContent = container && container !== document && container.closest
            ? container.closest('.ant-modal-content')
            : null;
        const candidates = [
            preferredRoot && preferredRoot.querySelector && preferredRoot.querySelector('.rg-pane-top .rg-header-cell, .rg-pane-top'),
            container && container !== document && container.querySelector && container.querySelector('.ant-card-head-title, .ant-card-head, .ant-form-item-label > label, .ant-form-item-label'),
            modalContent && modalContent.querySelector('.ant-modal-title, .ant-modal-header')
        ];
        for (const cand of candidates) {
            if (cand && isElementVisible(cand) && !cand.closest('.rg-celleditor, button, a, input, textarea, .wrapper-quill, .ql-editor, .text-input-wrapper')) {
                return cand;
            }
        }
        return null;
    }

    function clickSafeOutsideCommitTarget(container, preferredRoot = null) {
        const safeTarget = findSafeOutsideCommitTarget(container, preferredRoot);
        if (safeTarget) {
            simulateClick(safeTarget);
        } else if (container && container !== document) {
            dispatchPointerClickAtCorner(container);
        }
    }

    async function fillMultipleChoiceOptions(options, container) {
        const optionContainers = container.querySelectorAll('.col-md-9.flex-item.p-r-15');
        const filledSlots = [false, false, false, false];
        let filledCount = 0;

        if (optionContainers.length >= 4) {
            showAutofillToast('Điền 4 phương án (Quill)...', 'run');
            for (let i = 0; i < Math.min(4, options.length); i++) {
                if (!options[i]) continue;
                const oc = optionContainers[i];
                // Skip inline text-input containers so text-input handler owns them without 1.4s editor timeout
                if (oc.querySelector('div.text-input-wrapper') && !oc.querySelector('.wrapper-quill, .ql-editor')) {
                    continue;
                }
                const qWrap = oc.querySelector('.wrapper-quill') || oc;
                flashElementHighlight(qWrap, 'active', 2400);
                const editor = await activateAndFindEditor(qWrap) || oc.querySelector('.ql-editor');
                if (editor) {
                    await insertIntoQuill(editor, options[i]);
                    flashElementHighlight(qWrap, 'done', 2200);
                    filledSlots[i] = true;
                    filledCount++;
                    await sleep(25);
                }
            }
        }

        // Strategy 2: Row-paired .wrapper-quill / .ql-editor (supports cardless Tailwind layouts without .col-md-9)
        if (filledCount < 4) {
            const paired = resolveMcPairedOptionRows(container);
            if (paired.length >= 4) {
                for (let i = 0; i < Math.min(4, options.length); i++) {
                    if (filledSlots[i] || !options[i]) continue;
                    const row = paired[i].row;
                    if (row.querySelector('div.text-input-wrapper') && !row.querySelector('.wrapper-quill, .ql-editor')) {
                        continue;
                    }
                    const qWrap = row.querySelector('.wrapper-quill');
                    const rawEd = row.querySelector('.ql-editor');
                    if (!qWrap && !rawEd) continue;
                    flashElementHighlight(qWrap || rawEd, 'active', 2400);
                    const editor = qWrap ? (await activateAndFindEditor(qWrap) || rawEd) : rawEd;
                    if (editor) {
                        await insertIntoQuill(editor, options[i]);
                        flashElementHighlight(qWrap || editor, 'done', 2200);
                        filledSlots[i] = true;
                        filledCount++;
                        await sleep(25);
                    }
                }
            }
        }

        // Strategy 3: Legacy positional .ql-editor index 1..4 fallback (only when NO text-input option controls exist)
        const allEditors = container.querySelectorAll('.ql-editor');
        const hasInlineWrappers = findMultipleChoiceOptionWrappers(container).length > 0;
        const hasInlineInputs = resolveMcPairedOptionRows(container).some((p) => !!p.row.querySelector(INLINE_TEXT_INPUT_SEL));
        if (filledCount === 0 && !hasInlineWrappers && !hasInlineInputs && allEditors.length >= 7) {
            showAutofillToast('Điền 4 phương án (Quill)...', 'run');
            for (let i = 0; i < Math.min(4, options.length); i++) {
                const baseEd = allEditors[1 + i];
                if (baseEd && options[i]) {
                    const qWrap = baseEd.closest('.wrapper-quill');
                    const ed = qWrap ? (await activateAndFindEditor(qWrap) || baseEd) : baseEd;
                    await insertIntoQuill(ed, options[i]);
                    filledSlots[i] = true;
                    filledCount++;
                    await sleep(25);
                }
            }
        }
        return { count: filledCount, slots: filledSlots };
    }

    async function fillMultipleChoiceOptionsTextInput(options, container, quillState = 0) {
        const quillCount = (quillState && typeof quillState === 'object') ? Number(quillState.count || 0) : Number(quillState || 0);
        const quillSlots = (quillState && typeof quillState === 'object' && Array.isArray(quillState.slots)) ? quillState.slots : null;
        if (quillCount >= 4) return 0;

        const slots = resolveMcInlineSlots(container, quillSlots);
        const allWrappers = slots.map((s) => s.wrapper).filter(Boolean);
        if (allWrappers.length === 0) return 0;

        const totalTarget = Math.min(4, slots.length, options.length);
        let filledCount = 0;
        for (let i = 0; i < totalTarget; i++) {
            const slot = slots[i];
            if (!options[i] || !slot || slot.skipped || slot.isQuillRow || !slot.wrapper) continue;
            showAutofillToast(`Điền phương án ${i + 1}/4...`, 'run');
            const wrapper = slot.wrapper;
            flashElementHighlight(wrapper, 'active', 2400);
            const searchArea = slot.directInput ? wrapper : findIsolatedSearchArea(wrapper, allWrappers);
            let input = slot.directInput || searchArea.querySelector(INLINE_TEXT_INPUT_SEL);

            if (!input) {
                try { wrapper.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
                const clickTarget = resolveWrapperClickTarget(wrapper, ['div.display-html-wrapper', '.content-display']);
                simulateClick(clickTarget);
                await sleep(35);
                for (let attempt = 0; attempt < 16; attempt++) {
                    input = searchArea.querySelector(INLINE_TEXT_INPUT_SEL);
                    if (!input) {
                        const focused = document.activeElement;
                        if (focused && searchArea.contains(focused) && (focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA') && focused.type !== 'checkbox' && focused.type !== 'radio' && focused.type !== 'hidden') {
                            input = focused;
                        }
                    }
                    if (input) break;
                    if (attempt === 7) {
                        try { clickTarget.click(); } catch (_) {}
                        if (clickTarget !== wrapper) simulateClick(wrapper);
                    }
                    await sleep(25);
                }
            }

            let filled = false;
            if (input) {
                setInlineEditValue(input, options[i]);
                await sleep(35);
                const enterOpts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
                input.dispatchEvent(new KeyboardEvent('keydown', enterOpts));
                input.dispatchEvent(new KeyboardEvent('keypress', enterOpts));
                input.dispatchEvent(new KeyboardEvent('keyup', enterOpts));
                for (let w = 0; w < 6 && input.isConnected && document.activeElement === input; w++) {
                    await sleep(25);
                }
                try { if (input.isConnected) input.blur(); } catch (_) {}
                await sleep(30);
                filled = true;
            } else {
                const editable = searchArea.querySelector('[contenteditable="true"]:not(.ql-editor)') || wrapper.querySelector('[contenteditable="true"]:not(.ql-editor)');
                if (editable) {
                    try { editable.focus({ preventScroll: true }); } catch (_) { try { editable.focus(); } catch (__) {} }
                    editable.textContent = '';
                    let okIns = false;
                    try { okIns = !!document.execCommand('insertText', false, options[i]); } catch (_) {}
                    if (!okIns || !(editable.textContent || '').trim()) {
                        editable.textContent = options[i];
                    }
                    try {
                        editable.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: options[i] }));
                    } catch (_) {
                        editable.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    editable.dispatchEvent(new Event('change', { bubbles: true }));
                    await sleep(35);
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
            if (filled) {
                filledCount++;
                flashElementHighlight(wrapper, 'done', 2200);
            } else {
                clearElementHighlight(wrapper);
            }

            if (!slot.directInput && searchArea.querySelector(INLINE_TEXT_INPUT_SEL)) {
                clickSafeOutsideCommitTarget(container, null);
                await sleep(30);
            }
        }
        return filledCount;
    }

    function parseCorrectOptionIndices(correctAnswer, optionsList = []) {
        if (correctAnswer === null || correctAnswer === undefined || correctAnswer === '') return [];
        const mapLetter = { a: 0, b: 1, c: 2, d: 3 };
        const pushFromToken = (tok, out) => {
            const s = String(tok || '').trim();
            if (!s) return;
            if (/^[1-4]$/.test(s)) {
                const idx = parseInt(s, 10) - 1;
                if (!out.includes(idx)) out.push(idx);
                return;
            }
            const low = s.toLowerCase();
            if (Object.prototype.hasOwnProperty.call(mapLetter, low)) {
                const idx = mapLetter[low];
                if (!out.includes(idx)) out.push(idx);
                return;
            }
            const mNum = s.match(/(?:số|lựa chọn|phương án|đáp án)\s*([1-4])/i);
            if (mNum) {
                const idx = parseInt(mNum[1], 10) - 1;
                if (!out.includes(idx)) out.push(idx);
                return;
            }
            const mLet = s.match(/(?:đáp án|phương án|lựa chọn)\s*([A-D])/i);
            if (mLet) {
                const idx = mapLetter[mLet[1].toLowerCase()];
                if (idx !== undefined && !out.includes(idx)) out.push(idx);
                return;
            }
            const num = parseInt(s, 10);
            if (!isNaN(num) && num >= 1 && num <= 4 && !out.includes(num - 1)) {
                out.push(num - 1);
            }
        };

        const out = [];
        if (Array.isArray(correctAnswer)) {
            correctAnswer.forEach((x) => pushFromToken(x, out));
            return out;
        }
        String(correctAnswer).split(/\s+và\s+|\s+and\s+|,|;/i).forEach((part) => pushFromToken(part, out));
        if (out.length === 0 && Array.isArray(optionsList) && optionsList.length > 0) {
            const normTarget = String(correctAnswer).replace(/[\$\.\s]/g, '').toLowerCase();
            if (normTarget) {
                for (let i = 0; i < Math.min(4, optionsList.length); i++) {
                    const normOpt = String(optionsList[i] || '').replace(/[\$\.\s]/g, '').toLowerCase();
                    if (normOpt && (normOpt === normTarget || normOpt.includes(normTarget) || normTarget.includes(normOpt))) {
                        out.push(i);
                        break;
                    }
                }
            }
        }
        return out;
    }

    async function setOptionInputState(inp, shouldCheck, rowTarget) {
        if (!inp || inp.checked === shouldCheck) return;
        const lbl = inp.closest('label');
        const hlTarget = rowTarget || lbl || inp;
        flashElementHighlight(hlTarget, 'active', 2400);
        try { (lbl || inp).scrollIntoView({ behavior: 'instant', block: 'nearest' }); } catch (_) {}
        if (lbl) lbl.click();
        else inp.click();
        await sleep(35);
        if (inp.checked !== shouldCheck) {
            simulateClick(lbl || inp);
            await sleep(35);
        }
    }

    async function tickMultipleChoiceAnswer(correctAnswer, container, optionsList = []) {
        if (!correctAnswer || !container) return;
        const correctIndices = parseCorrectOptionIndices(correctAnswer, optionsList);
        if (correctIndices.length === 0) return;

        showAutofillToast(`Tích đáp án ${correctIndices.map((x) => x + 1).join(', ')}...`, 'run');
        const inputs = findMultipleChoiceAnswerInputs(container);
        const rows = inputs.map((inp) => {
            const paired = findSingleControlOptionRow(inp, container);
            return (paired && paired.row) || inp.closest('.mc-option-row, .d-flex, .row, .ant-row') || inp.closest('label') || inp;
        });

        // Pass 1: Always CHECK the correct answer(s) first so single/required forms never drop to 0 selected
        for (let i = 0; i < Math.min(4, inputs.length); i++) {
            if (correctIndices.includes(i)) {
                await setOptionInputState(inputs[i], true, rows[i]);
                if (inputs[i].checked) flashElementHighlight(rows[i], 'done', 2400);
            }
        }
        // Pass 2: Uncheck any remaining wrong option(s) (for checkbox UI; radios auto-switch on Pass 1)
        for (let i = 0; i < Math.min(4, inputs.length); i++) {
            if (!correctIndices.includes(i) && inputs[i].checked) {
                await setOptionInputState(inputs[i], false, rows[i]);
                clearElementHighlight(rows[i]);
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
        let dataCells = Array.from(gridScope.querySelectorAll('div.rg-pane-center-middle div[data-cell-colidx="0"]'));
        if (dataCells.length === 0) {
            dataCells = Array.from(gridScope.querySelectorAll('div.reactgrid div[data-cell-colidx="0"]'));
        }
        const col1Radios = Array.from(gridScope.querySelectorAll('div.rg-pane-center-middle div[data-cell-colidx="1"] input, div.reactgrid div[data-cell-colidx="1"] input'));
        const radioRowIdxs = new Set(
            col1Radios
                .map((inp) => inp.closest('[data-cell-rowidx]')?.getAttribute('data-cell-rowidx'))
                .filter((v) => v !== null && v !== undefined && v !== '')
        );
        if (radioRowIdxs.size > 0) {
            const matched = dataCells.filter((c) => radioRowIdxs.has(c.getAttribute('data-cell-rowidx')));
            if (matched.length >= radioRowIdxs.size) {
                return matched;
            }
        }
        if (dataCells.length > 1) {
            const radioRows = col1Radios.length;
            const firstTxt = (dataCells[0].textContent || '').trim().toLowerCase();
            const isHeaderTxt = firstTxt === 'khẳng định' || firstTxt === 'nội dung' || firstTxt === 'mệnh đề' || firstTxt === 'phát biểu' || dataCells[0].classList.contains('rg-header-cell');
            if ((radioRows > 0 && dataCells.length > radioRows) || isHeaderTxt || (dataCells.length > 4 && (firstTxt.includes('khẳng định') || firstTxt === '' || firstTxt.includes('nội dung')))) {
                dataCells = dataCells.slice(1);
            }
        }
        return dataCells;
    }

    function dispatchPointerClickAtCorner(el) {
        if (!el || !el.getBoundingClientRect) return;
        const r = el.getBoundingClientRect();
        const x = Math.round(r.left + Math.min(8, Math.max(2, r.width * 0.1)));
        const y = Math.round(r.top + Math.min(8, Math.max(2, r.height * 0.1)));
        const init = { bubbles: true, cancelable: true, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: 1, view: window };
        try { el.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId: 1, pointerType: 'mouse' })); } catch (_) {}
        el.dispatchEvent(new MouseEvent('mousedown', { ...init, detail: 1 }));
        try { el.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 1, pointerType: 'mouse' })); } catch (_) {}
        el.dispatchEvent(new MouseEvent('mouseup', { ...init, detail: 1 }));
        el.dispatchEvent(new MouseEvent('click', { ...init, detail: 1 }));
    }

    async function commitActiveGridEditor(findCellEditor, targetContainer, container, editInput) {
        if (editInput && editInput.isConnected) {
            const enterOpts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true, view: window };
            editInput.dispatchEvent(new KeyboardEvent('keydown', enterOpts));
            editInput.dispatchEvent(new KeyboardEvent('keypress', enterOpts));
            editInput.dispatchEvent(new KeyboardEvent('keyup', enterOpts));
            for (let c = 0; c < 10 && findCellEditor(); c++) {
                await sleep(25);
            }
        }
        if (findCellEditor()) {
            clickSafeOutsideCommitTarget(container, targetContainer);
            for (let c = 0; c < 10 && findCellEditor(); c++) {
                await sleep(25);
            }
        }
        if (findCellEditor()) {
            try { if (editInput && editInput.isConnected) editInput.blur(); } catch (_) {}
            if (container && container !== document) dispatchPointerClickAtCorner(container);
            await sleep(40);
        }
    }

    async function fillTrueFalseAssertions(options, container) {
        const targetContainer = getActiveFormGridScope(container);
        const dataCells = getTrueFalseDataCells(targetContainer);
        const findCellEditor = () => targetContainer.querySelector('div.rg-celleditor.rg-text-celleditor input, div.rg-celleditor input')
            || document.querySelector('div.rg-celleditor.rg-text-celleditor input, div.rg-celleditor input');
        const targetCount = Math.min(4, dataCells.length, options.length);
        for (let i = 0; i < targetCount; i++) {
            if (!options[i]) continue;
            if (findCellEditor()) {
                await commitActiveGridEditor(findCellEditor, targetContainer, container, findCellEditor());
            }
            showAutofillToast(`Điền khẳng định ${i + 1}/${targetCount}...`, 'run');
            flashElementHighlight(dataCells[i], 'active', 2400);
            try { dataCells[i].scrollIntoView({ behavior: 'instant', block: 'center' }); } catch (_) {}
            await nextFrames(1);
            simulateDoubleClick(dataCells[i]);
            await sleep(35);
            let editInput = findCellEditor();
            for (let t = 0; t < 16 && !editInput; t++) {
                await sleep(25);
                editInput = findCellEditor();
            }
            if (!editInput) {
                simulateDoubleClick(dataCells[i]);
                await sleep(45);
                for (let t = 0; t < 12 && !editInput; t++) {
                    await sleep(25);
                    editInput = findCellEditor();
                }
            }
            if (editInput) {
                setInlineEditValue(editInput, options[i]);
                await sleep(40);
                await commitActiveGridEditor(findCellEditor, targetContainer, container, editInput);
                flashElementHighlight(dataCells[i], 'done', 2200);
                await sleep(25);
            } else {
                clearElementHighlight(dataCells[i]);
            }
        }
        clickSafeOutsideCommitTarget(container, targetContainer);
        await sleep(40);
    }

    async function tickTrueFalseAnswers(correctAnswers, container) {
        if (!Array.isArray(correctAnswers) || correctAnswers.length < 2 || correctAnswers.length > 4 || !container) return;
        showAutofillToast('Tích đáp án Đúng/Sai...', 'run');
        const gridScope = getActiveFormGridScope(container);
        let trueInputs = Array.from(gridScope.querySelectorAll('div.rg-pane-center-middle div[data-cell-colidx="1"] input'));
        let falseInputs = Array.from(gridScope.querySelectorAll('div.rg-pane-center-middle div[data-cell-colidx="2"] input'));
        if (trueInputs.length === 0 || falseInputs.length === 0) {
            trueInputs = Array.from(gridScope.querySelectorAll('div.reactgrid div[data-cell-colidx="1"] input'));
            falseInputs = Array.from(gridScope.querySelectorAll('div.reactgrid div[data-cell-colidx="2"] input'));
        }
        const ansCount = correctAnswers.length;
        if (trueInputs.length >= ansCount && falseInputs.length >= ansCount) {
            const trs = trueInputs.length > ansCount ? trueInputs.slice(0, ansCount) : trueInputs;
            const fls = falseInputs.length > ansCount ? falseInputs.slice(0, ansCount) : falseInputs;
            for (let i = 0; i < ansCount; i++) {
                const target = correctAnswers[i] ? trs[i] : fls[i];
                if (target) {
                    const cellWrap = target.closest('[data-cell-colidx]') || target.closest('label') || target;
                    if (!target.checked) {
                        const lbl = target.closest('label');
                        if (lbl) lbl.click();
                        else target.click();
                        await sleep(30);
                        if (!target.checked) {
                            simulateClick(lbl || target);
                            await sleep(25);
                        }
                    }
                    if (target.checked) flashElementHighlight(cellWrap, 'done', 2200);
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
        const relevant = Object.keys(radioGroups).filter((n) => radioGroups[n].length === 2).slice(0, ansCount);
        for (let i = 0; i < Math.min(ansCount, relevant.length); i++) {
            const pair = radioGroups[relevant[i]];
            const target = pair && pair[correctAnswers[i] ? 0 : 1];
            if (target) {
                const cellWrap = target.closest('[data-cell-colidx]') || target.closest('label') || target;
                if (!target.checked) {
                    const lbl = target.closest('label');
                    if (lbl) lbl.click();
                    else target.click();
                    await sleep(30);
                }
                if (target.checked) flashElementHighlight(cellWrap, 'done', 2200);
            }
        }
    }

    function findUpdateButton(container) {
        const exactSels = [
            'form div.form-button-groups button',
            'div.form-button-groups button',
            'div.text-center.m-t-20 button.btn-primary.btn'
        ];
        for (const sel of exactSels) {
            for (const b of container.querySelectorAll(sel)) {
                if (isElementVisible(b)) {
                    const t = (b.textContent || '').trim().toLowerCase();
                    if (!t || t.includes('cập nhật') || t.includes('lưu') || t.includes('update') || t.includes('save')) {
                        return b;
                    }
                }
            }
        }
        for (const b of container.querySelectorAll('button')) {
            if (!isElementVisible(b)) continue;
            const t = (b.textContent || '').trim().toLowerCase();
            if (t.includes('cập nhật') || t.includes('update') || t.includes('save') || t.includes('lưu')) return b;
        }
        return null;
    }

    async function verifyFieldsFilledBeforeSave(payload, scopeContainer = null, cachedEditors = null) {
        const container = scopeContainer || getActiveEditContainer();
        const typeCode = payload.typeCode;
        const tikzImage = getEffectiveTikzImage(payload);
        const checks = [
            { field: 'debai', requiredText: !!payload.debai, requiredImg: !!tikzImage },
            { field: 'goiy', requiredText: !!payload.goiy, requiredImg: false },
            { field: 'loigiai', requiredText: !!payload.loigiai, requiredImg: !!tikzImage }
        ];
        for (const c of checks) {
            if (!c.requiredText && !c.requiredImg) continue;
            const cached = cachedEditors && cachedEditors[c.field];
            let ed = (cached && cached.isConnected) ? cached : await findEditorFor(c.field, typeCode, container);
            if (!ed) throw new Error(`Không tìm thấy ô '${c.field}' để xác nhận dữ liệu trước khi lưu!`);
            let hasText = (ed.textContent || '').trim().length > 0;
            let imgs = Array.from(ed.querySelectorAll('img'));
            const imgPos = c.field === 'loigiai' ? 'start' : 'end';

            // Retry if required text is missing (even when an image is already present!)
            if (c.requiredText && !hasText && payload[c.field]) {
                await insertIntoQuill(ed, payload[c.field], { imagePosition: imgPos });
                await sleep(30);
                ed = await findEditorFor(c.field, typeCode, container) || ed;
                hasText = (ed.textContent || '').trim().length > 0;
                imgs = Array.from(ed.querySelectorAll('img'));
            }
            if (c.requiredImg) {
                if (imgs.length === 0 && tikzImage) {
                    await insertTikzImageIntoQuill(ed, tikzImage, imgPos);
                    await sleep(30);
                    if (c.requiredText && (ed.textContent || '').trim().length === 0 && payload[c.field]) {
                        await insertIntoQuill(ed, payload[c.field], { imagePosition: imgPos });
                        await sleep(25);
                    }
                    ed = await findEditorFor(c.field, typeCode, container) || ed;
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
                    await sleep(100);
                }
            }
            if (c.requiredText && !hasText) {
                throw new Error(`Ô '${c.field}' chưa có nội dung văn bản sau khi điền!`);
            }
            if (c.field === 'debai' && typeCode === 'DIEN_DAPAN' && payload.debai && payload.debai.includes('__') && !(ed.textContent || '').includes('__')) {
                await insertIntoQuill(ed, payload.debai, { imagePosition: 'end' });
                await sleep(25);
            }
        }

        const hasMcOptions = Array.isArray(payload.options) && payload.options.length === 4;
        const hasTfOptions = Array.isArray(payload.options) && payload.options.length >= 2 && payload.options.length <= 4;
        if (typeCode === 'TRAC_NGHIEM' && hasMcOptions) {
            const qOpts = container.querySelectorAll('.col-md-9.flex-item.p-r-15');
            const pairedRows = resolveMcPairedOptionRows(container);
            const inlineSlots = resolveMcInlineSlots(container, null);
            const slotIsFilled = (el) => {
                if (!el) return false;
                if ((el.textContent || '').trim()) return true;
                const inpEl = el.querySelector(INLINE_TEXT_INPUT_SEL);
                return !!(inpEl && (inpEl.value || '').trim());
            };
            let needOptRetry = false;
            if (qOpts.length >= 4) {
                for (let i = 0; i < 4; i++) {
                    if (payload.options[i] && !slotIsFilled(qOpts[i])) { needOptRetry = true; break; }
                }
            } else if (inlineSlots.filter((s) => s.wrapper || s.isQuillRow).length >= 4) {
                for (let i = 0; i < 4; i++) {
                    if (!payload.options[i]) continue;
                    const s = inlineSlots[i];
                    const targetEl = (s && s.directInput) ? s.directInput : (s && s.wrapper ? s.wrapper : (pairedRows[i] && pairedRows[i].row));
                    const filled = (s && s.directInput) ? !!(s.directInput.value || '').trim() : slotIsFilled(targetEl);
                    if (!filled) { needOptRetry = true; break; }
                }
            }
            if (needOptRetry) {
                const qf = await fillMultipleChoiceOptions(payload.options, container);
                await fillMultipleChoiceOptionsTextInput(payload.options, container, qf);
                await sleep(35);
            }
            if (payload.correct_answer) {
                const ansInps = findMultipleChoiceAnswerInputs(container);
                const idxs = parseCorrectOptionIndices(payload.correct_answer, payload.options);
                if (ansInps.length >= 4 && idxs.length > 0) {
                    const mismatch = [0, 1, 2, 3].some((i) => ansInps[i].checked !== idxs.includes(i));
                    if (mismatch) {
                        await tickMultipleChoiceAnswer(payload.correct_answer, container, payload.options);
                        await sleep(30);
                    }
                }
            }
        } else if (typeCode === 'DUNG_SAI') {
            if (hasTfOptions) {
                const gridScope = getActiveFormGridScope(container);
                const cells = getTrueFalseDataCells(gridScope);
                const tfCount = Math.min(cells.length, payload.options.length);
                if (tfCount > 0) {
                    const normTxt = (s) => String(s || '').replace(/\s+/g, ' ').trim();
                    const needCellRetry = payload.options.slice(0, tfCount).some((opt, i) => {
                        if (!opt) return false;
                        const cellTxt = normTxt(cells[i].textContent);
                        return !cellTxt || cellTxt !== normTxt(opt);
                    });
                    if (needCellRetry) {
                        await fillTrueFalseAssertions(payload.options, container);
                        await sleep(30);
                    }
                }
            }
            if (Array.isArray(payload.correct_answer) && payload.correct_answer.length >= 2 && payload.correct_answer.length <= 4) {
                await tickTrueFalseAnswers(payload.correct_answer, container);
            }
        }
    }

    async function autoFillAll(payload, isFinalRun) {
        const typeCode = payload.typeCode;
        const hasMcOptions = Array.isArray(payload.options) && payload.options.length === 4;
        const hasTfOptions = Array.isArray(payload.options) && payload.options.length >= 2 && payload.options.length <= 4;
        const container = getActiveEditContainer();

        const cachedEditors = await fillMainFields(payload, isFinalRun, container);
        if (typeCode === 'TRAC_NGHIEM' && hasMcOptions) {
            const qFilled = await fillMultipleChoiceOptions(payload.options, container);
            await fillMultipleChoiceOptionsTextInput(payload.options, container, qFilled);
            if (payload.correct_answer) await tickMultipleChoiceAnswer(payload.correct_answer, container, payload.options);
        } else if (typeCode === 'DUNG_SAI') {
            if (hasTfOptions) await fillTrueFalseAssertions(payload.options, container);
            if (payload.correct_answer) await tickTrueFalseAnswers(payload.correct_answer, container);
        }

        if (isFinalRun) {
            await verifyFieldsFilledBeforeSave(payload, container, cachedEditors);
            const updateBtn = findUpdateButton(container);
            if (!updateBtn) {
                hideAutofillToast(600);
                throw new Error('Không tìm thấy nút Cập nhật trong form LMS!');
            }
            updateBtn.scrollIntoView({ behavior: 'instant', block: 'center' });
            flashElementHighlight(updateBtn, 'submit', 2400);
            showAutofillToast('Bấm Cập nhật & lưu LMS...', 'submit');
            await sleep(70);
            const perfCount = (typeof performance !== 'undefined' && performance.getEntriesByType)
                ? performance.getEntriesByType('resource').length : 0;
            const markerTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            const saveModalCountBefore = getVisibleModalBodies().length;
            updateBtn.click();
            showAutofillToast('Đã gửi Cập nhật!', 'ok');
            hideAutofillToast(1600);
            return { updateBtn, perfCount, markerTime, saveModalCountBefore };
        }
        hideAutofillToast(1200);
        return null;
    }

    async function waitForSaveConfirmation(saveCtx) {
        const updateBtn = saveCtx && saveCtx.updateBtn ? saveCtx.updateBtn : saveCtx;
        const perfCount = (saveCtx && typeof saveCtx.perfCount === 'number') ? saveCtx.perfCount : 0;
        const markerTime = (saveCtx && typeof saveCtx.markerTime === 'number') ? saveCtx.markerTime : 0;
        const saveModalCountBefore = (saveCtx && typeof saveCtx.saveModalCountBefore === 'number') ? saveCtx.saveModalCountBefore : 0;
        const wasInModal = saveModalCountBefore > 0;
        const prevUrl = location.href;
        const isLocalUrl = (u) => /127\.0\.0\.1|localhost/i.test(String(u || ''));
        await sleep(80);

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
                        if (/\.(png|jpe?g|gif|svg|css|js|woff2?)(\?|$)/i.test(entry.name)) continue;
                        if (entry.startTime + 25 < markerTime) continue;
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
                await sleep(60);
                return true;
            }

            if (wasInModal) {
                const nowModalCount = getVisibleModalBodies().length;
                if (netSettled && (nowModalCount < saveModalCountBefore || (updateBtn && !updateBtn.isConnected) || sawOkHttp)) {
                    await sleep(60);
                    return true;
                }
            } else if (netSettled) {
                if (location.href !== prevUrl) {
                    await sleep(60);
                    return true;
                }
                if (updateBtn && !updateBtn.isConnected) {
                    await sleep(60);
                    return true;
                }
                if (sawOkHttp) {
                    await sleep(60);
                    return true;
                }
            }
            await sleep(65);
        }
        throw new Error('Timeout 18s sau khi bấm Cập nhật nhưng LMS chưa xác nhận lưu xong.');
    }

    async function quickEdit(questionId) {
        const searchInfo = await searchQuestion(questionId);
        await doOpenEdit(questionId);
        return { ok: true, message: `Đã mở Edit câu ${questionId}`, inputReason: searchInfo.inputReason, btnReason: searchInfo.btnReason };
    }

    async function fillFormAndSubmitOnly(questionId, parsedData) {
        window.__MEP_PENDING_SAVE_CTX = await autoFillAll(parsedData, true);
        return { ok: true, submitted: true, questionId: questionId || '' };
    }

    async function finishPendingSave(questionId) {
        const ctx = window.__MEP_PENDING_SAVE_CTX;
        window.__MEP_PENDING_SAVE_CTX = null;
        if (ctx) {
            await waitForSaveConfirmation(ctx);
        }
        return { ok: true, message: `Đã điền & lưu câu ${questionId || '(form đang mở)'}` };
    }

    async function fillAlreadyOpenForm(questionId, parsedData) {
        const saveCtx = await autoFillAll(parsedData, true);
        await waitForSaveConfirmation(saveCtx);
        return { ok: true, message: `Đã điền & lưu câu ${questionId || '(form đang mở)'}` };
    }

    async function fillAndSave(questionId, parsedData, options = {}) {
        let searchInfo = { inputReason: 'open_form', btnReason: 'open_form' };
        if (!(options && options.useOpenFormIfPresent && isEditFormOpen())) {
            searchInfo = await searchQuestion(questionId);
            await doOpenEdit(questionId);
        }
        const saveCtx = await autoFillAll(parsedData, true);
        await waitForSaveConfirmation(saveCtx);
        return { ok: true, message: `Đã lưu xong câu ${questionId || '(form đang mở)'}`, inputReason: searchInfo.inputReason, btnReason: searchInfo.btnReason };
    }

    function collectDomDump() {
        const skipTags = new Set(['script', 'style', 'noscript', 'link', 'meta', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'g', 'defs', 'clippath', 'use', 'symbol']);
        const isEditMode = Array.from(document.querySelectorAll('.ant-modal-body .wrapper-quill, .ant-modal-body .ql-editor, .ant-modal-body .text-input-wrapper, .wrapper-quill, .ql-editor, [role="dialog"] form')).some(isElementVisible);
        const mode = isEditMode ? 'edit' : 'list';

        function cssPath(el) {
            if (!el || el.nodeType !== 1) return '';
            const parts = [];
            let cur = el;
            for (let d = 0; d < 5 && cur && cur !== document.body; d++) {
                let s = cur.tagName.toLowerCase();
                if (cur.id) {
                    s += '#' + cur.id;
                    parts.unshift(s);
                    break;
                }
                const cls = typeof cur.className === 'string'
                    ? cur.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.')
                    : '';
                if (cls) s += '.' + cls;
                parts.unshift(s);
                cur = cur.parentElement;
            }
            return parts.join(' > ');
        }

        function dumpTree(root, depth, maxDepth, outLines) {
            if (!root || root.nodeType !== 1 || depth > maxDepth || outLines.length > 550) return;
            const tag = root.tagName.toLowerCase();
            if (skipTags.has(tag)) return;
            if (root.id === 'lms-note-card' || root.id === 'mep-lms-hud') return;

            const indent = '  '.repeat(depth);
            const idStr = root.id ? `#${root.id}` : '';
            const cls = typeof root.className === 'string' && root.className.trim()
                ? '.' + root.className.trim().split(/\s+/).join('.')
                : '';
            const attrs = [];
            for (const a of ['type', 'placeholder', 'title', 'aria-label', 'href', 'role', 'contenteditable', 'data-cell-colidx', 'data-cell-rowidx']) {
                const v = root.getAttribute(a);
                if (v) attrs.push(`${a}="${v.replace(/\s+/g, ' ').slice(0, 70)}"`);
            }
            const directTxt = Array.from(root.childNodes)
                .filter((n) => n.nodeType === 3)
                .map((n) => n.textContent.trim())
                .filter(Boolean)
                .join(' ')
                .slice(0, 60);
            const visStr = isElementVisible(root) ? '' : ' [HIDDEN]';
            outLines.push(`${indent}<${tag}${idStr}${cls}> (${root.offsetWidth}x${root.offsetHeight})${visStr}${attrs.length ? ' ' + attrs.join(' ') : ''}${directTxt ? ` text="${directTxt}"` : ''}`);
            for (const ch of root.children) {
                dumpTree(ch, depth + 1, maxDepth, outLines);
            }
        }

        const lines = [
            `=== MATHEDITPLUS DEEP LMS DOM DUMP (mode=${mode}) ===`,
            `URL: ${location.href}`,
            `Viewport: ${window.innerWidth}x${window.innerHeight} | DPR: ${window.devicePixelRatio || 1}`,
            `Time: ${new Date().toLocaleString()}`
        ];

        lines.push('\n--- TABS & ACTIVE PANES ---');
        document.querySelectorAll('.ant-tabs-tab').forEach((t, i) => {
            lines.push(`[Tab ${i}] active=${t.getAttribute('aria-selected')} text="${(t.textContent || '').trim()}"`);
        });

        lines.push('\n--- VISIBLE FORM INPUTS / SELECTS ---');
        Array.from(document.querySelectorAll('input, textarea, .ant-select')).forEach((el, idx) => {
            if (el.closest('#mep-lms-hud, #lms-note-card, #mep-lms-autofill-toast')) return;
            const vis = isElementVisible(el);
            if (!vis && el.offsetWidth === 0) return;
            const formItem = el.closest('.ant-form-item, .form-group, .ant-row');
            const lbl = formItem ? (formItem.querySelector('.ant-form-item-label, label')?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 50) : '';
            const cls = typeof el.className === 'string' ? el.className.trim() : '';
            const rKeys = Object.keys(el).filter((k) => k.startsWith('__react')).join(',');
            lines.push(`[Field ${idx}] <${el.tagName.toLowerCase()}> type=${el.type || 'select'} vis=${vis} (${el.offsetWidth}x${el.offsetHeight}) label="${lbl}" ph="${el.placeholder || ''}" val="${(el.value || '').slice(0, 40)}" react=[${rKeys}] class="${cls}" | path="${cssPath(el)}"`);
        });

        lines.push('\n--- BUTTONS & ACTION LINKS ---');
        Array.from(document.querySelectorAll('button, a')).forEach((b, idx) => {
            if (b.closest('#mep-lms-hud, #lms-note-card, #mep-lms-autofill-toast')) return;
            if (!isElementVisible(b)) return;
            const txt = (b.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
            const cls = typeof b.className === 'string' ? b.className.trim() : '';
            const href = b.getAttribute('href') || '';
            const title = b.getAttribute('title') || '';
            const aria = b.getAttribute('aria-label') || '';
            const svgCls = (b.querySelector('svg, i')?.getAttribute('class') || '').toString().trim();
            if (b.tagName === 'BUTTON' || href.includes('question') || /sửa|edit|cập nhật|tìm|lưu|chọn|hủy/i.test(`${txt} ${title} ${aria} ${svgCls}`)) {
                lines.push(`[Act ${idx}] <${b.tagName.toLowerCase()}> (${b.offsetWidth}x${b.offsetHeight}) text="${txt}" title="${title}" aria="${aria}" href="${href}" icon="${svgCls}" class="${cls}" | path="${cssPath(b)}"`);
            }
        });

        lines.push('\n--- QUILL EDITORS & REACTGRID ---');
        document.querySelectorAll('.wrapper-quill, .ql-editor, .grid-editor, div.reactgrid, div.text-input-wrapper').forEach((el, idx) => {
            const card = el.closest('.ant-card, .ant-form-item, .hints, .solutions, .col-md-12');
            const head = card ? (card.querySelector('.ant-card-head-title, .ant-form-item-label, label')?.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60) : '';
            lines.push(`[Editor ${idx}] vis=${isElementVisible(el)} (${el.offsetWidth}x${el.offsetHeight}) cardTitle="${head}" class="${(el.className || '').toString().trim()}" | path="${cssPath(el)}"`);
        });

        lines.push('\n--- SUBTREE STRUCTURE (SEARCH / TABLE / PANEL / EDIT MODAL) ---');
        const visModals = getVisibleModalBodies();
        const topModal = visModals.length > 0 ? visModals[visModals.length - 1] : null;
        const roots = [
            topModal,
            document.querySelector('.question-bank-search'),
            document.querySelector('table.tw-table'),
            document.querySelector('div[id^="question-wrapper-id-"], div.question-panel')
        ].filter(Boolean);
        if (roots.length === 0 && document.querySelector('.content-manager-container')) {
            roots.push(document.querySelector('.content-manager-container'));
        }
        for (const r of roots) {
            const treeLines = [];
            dumpTree(r, 0, 9, treeLines);
            lines.push(...treeLines, '---');
        }

        lines.push('\n--- ACTION COLUMN HTML & LAST EDIT TRACE ---');
        document.querySelectorAll('[title*="Cập nhật" i], [title*="Chỉnh sửa" i]').forEach((el, i) => {
            lines.push(`[EditAction ${i}] vis=${isElementVisible(el)} outer=${(el.outerHTML || '').replace(/\s+/g, ' ').slice(0, 380)}`);
        });
        if (Array.isArray(window.__MEP_EDIT_TRACE) && window.__MEP_EDIT_TRACE.length > 0) {
            lines.push('EditTrace: ' + JSON.stringify(window.__MEP_EDIT_TRACE, null, 2));
        }

        return { mode, dump: lines.join('\n') };
    }

    window.__MEP_LMS_API = {
        searchQuestion,
        prepareCapture,
        scrollCaptureSlice,
        finishCapture,
        isEditFormOpen,
        doOpenEdit,
        waitAndFinishOpenEdit,
        fillFormAndSubmitOnly,
        finishPendingSave,
        fillAlreadyOpenForm,
        quickEdit,
        fillAndSave,
        collectDomDump
    };

    window.__MEP_AUTOFILL_V2__ = {
        version: BRIDGE_VERSION,
        run: (payload, autoSubmit = true) => autoFillAll(payload || {}, autoSubmit !== false)
    };
    if (!window.__MEP_AUTOFILL_TRIGGER_BOUND__) {
        window.__MEP_AUTOFILL_TRIGGER_BOUND__ = true;
        window.addEventListener('mep-autofill-v2-trigger', (ev) => {
            const detail = (ev && ev.detail) || {};
            const payload = detail.payload || detail;
            if (!payload || !payload.typeCode) return;
            autoFillAll(payload, detail.autoSubmit !== false).catch(() => {});
        });
    }
})();
