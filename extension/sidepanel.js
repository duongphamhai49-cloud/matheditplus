'use strict';

(() => {
    const DEFAULT_WS_URL = 'ws://127.0.0.1:5055/ws';
    const STORAGE_GRADE = 'mep_selected_grade_v1';
    const STORAGE_PROMPT = 'mep_prompt_template_v4';
    const STORAGE_CHROME_PROMPT = 'mep_prompt_v4';
    const STORAGE_INCLUDE_FILENAME = 'mep_include_filename_prompt_v1';
    const STORAGE_GEMINI_COUNT = 'mep_gemini_tab_count_v2';
    const THEME_KEY = 'mep_theme_v1';

    let wsUrl = DEFAULT_WS_URL;
    let apiBase = 'http://127.0.0.1:5055';
    let currentGrade = parseInt(localStorage.getItem(STORAGE_GRADE) || '8', 10);
    if (isNaN(currentGrade) || currentGrade < 6 || currentGrade > 12) currentGrade = 8;

    let geminiTabCount = parseInt(localStorage.getItem(STORAGE_GEMINI_COUNT) || '1', 10);
    if (![1, 2, 3].includes(geminiTabCount)) geminiTabCount = 1;
    let geminiWorkMode = (() => {
        try { return localStorage.getItem('mep_gemini_work_mode_v1') !== 'false'; } catch (_) { return true; }
    })();

    let batchRunning = false;
    let userManuallyStopped = false;
    let globalAllInitialIds = [];
    let globalSuccessfulIds = new Set();
    let lastLogId = 0;
    let lastExtLogId = 0;
    let latestDirectLmsTabId = null;
    let serverOnline = false;
    let currentPreviewUrl = '';
    let currentModalUrl = '';
    let currentZoomScale = 1.0;
    let lastParsedRawOutput = '';
    let lastParsedQuestionId = '';
    let lastParsedData = null;
    let pendingManualTikzPromise = null;

    const el = (id) => document.getElementById(id);

    function sendExtMessage(msg) {
        return new Promise((resolve, reject) => {
            if (!chrome || !chrome.runtime || !chrome.runtime.sendMessage) {
                reject(new Error('Extension runtime không khả dụng'));
                return;
            }
            chrome.runtime.sendMessage(msg, (res) => {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                }
                resolve(res);
            });
        });
    }

    async function sendDiscordFromExt(content) {
        if (!content) return false;
        try {
            const res = await sendExtMessage({ type: 'send_discord', content });
            return !!(res && res.ok);
        } catch (_) {
            return false;
        }
    }

    function formatDurationVi(seconds) {
        const s = Math.max(0, Math.floor(seconds || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        const parts = [];
        if (h > 0) parts.push(`${h} gio`);
        if (m > 0) parts.push(`${m} phut`);
        parts.push(`${r} giay`);
        return parts.join(' ');
    }

    function wsToHttpBase(url) {
        return String(url || DEFAULT_WS_URL).replace(/^ws/i, 'http').replace(/\/ws$/i, '');
    }

    function applyTheme(theme, save = true) {
        const next = theme === 'dark' ? 'dark' : 'light';
        document.documentElement.setAttribute('data-theme', next);
        const btn = el('themeToggleBtn');
        if (btn) btn.textContent = next === 'dark' ? '☾' : '☀';
        if (save) {
            try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
            try { chrome.storage.local.set({ mep_theme: next }); } catch (_) {}
        }
    }

    function buildDefaultPrompt(grade) {
        return `Lớp ${grade} - Chạy quy trình 3 bước (không xuất báo cáo kiểm tra):\n` +
            `1. @math-question-editor đọc ảnh/đề và biên tập chuẩn quy định.\n` +
            `2. @knowledge-checker-${grade} kiểm định ngầm mốc SGK Toán ${grade} KNTT và chuẩn hóa văn phong SGK, tự sửa trực tiếp vào bài.\n` +
            `3. @latex-hinh-ve xuất mã TikZ Mục 5 theo đề và lời giải đã chốt.\n` +
            `Chỉ trả về duy nhất khung \`\`\`\`markdown ... \`\`\`\` cuối cùng.`;
    }

    function buildEffectivePrompt(rawPrompt) {
        const base = String(rawPrompt || '').trim();
        if (!base) return '';
        const chk = el('include_filename_prompt_checkbox');
        const fnameEl = el('history_filename_input');
        const includeFile = !!(chk && chk.checked);
        const fname = fnameEl ? fnameEl.value.trim().replace(/\.txt$/i, '').trim() : '';
        if (!includeFile || !fname || /Tên file\s*\/\s*Kho/i.test(base)) return base;
        return `${base}\nTên file / Kho ngân hàng câu hỏi (tham khảo phạm vi kiến thức): ${fname}`;
    }

    function updateGradeButtonsUI(grade) {
        el('gradeBadge').textContent = String(grade);
        document.querySelectorAll('#gradeBar .grade-btn[data-grade]').forEach((b) => {
            b.classList.toggle('active', parseInt(b.getAttribute('data-grade'), 10) === grade);
        });
    }

    function savePromptToStorage() {
        const val = el('gemini_prompt_input').value;
        try { localStorage.setItem(STORAGE_PROMPT, val); } catch (_) {}
        try { chrome.storage.local.set({ [STORAGE_CHROME_PROMPT]: val }); } catch (_) {}
    }

    function selectGrade(grade) {
        currentGrade = grade;
        try { localStorage.setItem(STORAGE_GRADE, String(grade)); } catch (_) {}
        try { chrome.storage.local.set({ mep_grade: grade }); } catch (_) {}
        updateGradeButtonsUI(grade);

        const ta = el('gemini_prompt_input');
        const cur = (ta.value || '').trim();
        let nextVal = '';
        if (!cur) {
            nextVal = buildDefaultPrompt(grade);
        } else {
            nextVal = cur;
            if (/^Lớp\s+(?:\[x\]|\d+)/im.test(nextVal)) {
                nextVal = nextVal.replace(/^Lớp\s+(?:\[x\]|\d+)/im, `Lớp ${grade}`);
            } else if (/^Câu hỏi thuộc khối lớp\s+[^\n]*/im.test(nextVal)) {
                nextVal = nextVal.replace(/^Câu hỏi thuộc khối lớp\s+[^\n]*/im, `Lớp ${grade} - Chạy quy trình 3 bước (không xuất báo cáo kiểm tra):`);
            } else {
                nextVal = `Lớp ${grade} - Chạy quy trình 3 bước (không xuất báo cáo kiểm tra):\n${nextVal}`;
            }
            nextVal = nextVal.replace(/@knowledge-checker(?:-(?:\[x\]|\d+))?\b/gi, `@knowledge-checker-${grade}`);
            nextVal = nextVal.replace(/SGK\s+Toán\s+(?:\[x\]|\d+)\b/gi, `SGK Toán ${grade}`);
        }
        ta.value = nextVal;
        savePromptToStorage();
    }

    function setGeminiCount(cnt) {
        const parsed = parseInt(cnt, 10);
        geminiTabCount = [1, 2, 3].includes(parsed) ? parsed : 1;
        try { localStorage.setItem(STORAGE_GEMINI_COUNT, String(geminiTabCount)); } catch (_) {}
        el('btn_tab_count_1').classList.toggle('active', geminiTabCount === 1);
        el('btn_tab_count_2').classList.toggle('active', geminiTabCount === 2);
        const btn3 = el('btn_tab_count_3');
        if (btn3) btn3.classList.toggle('active', geminiTabCount === 3);
    }

    function setGeminiWorkMode(enabled, save = true) {
        geminiWorkMode = enabled !== false;
        const btn = el('btn_gemini_work');
        if (btn) {
            btn.classList.toggle('active', geminiWorkMode);
            btn.textContent = geminiWorkMode ? 'Work' : 'Thường';
            btn.setAttribute('data-tip', geminiWorkMode
                ? 'Đang bật: Tự động chọn Gemini Work (Nhiệm vụ) khi mở chat mới hoặc bấm Ctrl+Shift+O'
                : 'Đang tắt: Giữ chế độ Gemini thường (Cuộc trò chuyện)');
        }
        if (save) {
            try { localStorage.setItem('mep_gemini_work_mode_v1', geminiWorkMode ? 'true' : 'false'); } catch (_) {}
            try { chrome.storage.local.set({ mep_gemini_work_mode: geminiWorkMode }); } catch (_) {}
        }
    }

    function addConsoleLog(msg, level = 'INFO', timeStr = null) {
        const box = el('log_console');
        if (!box) return;
        if (box.children.length === 1 && (box.textContent.includes('Đang kết nối Server') || box.textContent.includes('Đã xóa log'))) {
            box.textContent = '';
        }
        const ts = timeStr || new Date().toLocaleTimeString('vi-VN');
        const row = document.createElement('div');
        row.style.wordBreak = 'break-word';
        let color = 'var(--mep-on-surface-variant)';
        if (level === 'OK' || level === 'SUCCESS') color = 'var(--mep-success)';
        else if (level === 'WARN') color = 'var(--mep-warning)';
        else if (level === 'ERROR') color = 'var(--mep-error)';
        else if (level === 'STATUS') color = 'var(--mep-primary)';
        else if (level === 'ACTION') color = 'var(--mep-primary)';

        const sTime = document.createElement('span');
        sTime.style.color = 'var(--mep-outline)';
        sTime.textContent = `[${ts}] `;
        const sLvl = document.createElement('span');
        sLvl.style.color = color;
        sLvl.style.fontWeight = '800';
        sLvl.textContent = `[${level}] `;
        const sMsg = document.createElement('span');
        sMsg.textContent = msg;
        row.appendChild(sTime);
        row.appendChild(sLvl);
        row.appendChild(sMsg);

        box.appendChild(row);
        box.scrollTop = box.scrollHeight;
        while (box.children.length > 90) box.removeChild(box.firstChild);
    }

    function makeWorkerPill(cls, text, tip = '') {
        const span = document.createElement('span');
        span.className = `worker-pill ${cls}`;
        span.textContent = text;
        if (tip) span.setAttribute('data-tip', tip);
        return span;
    }

    function renderWorkersBar(snap) {
        const bar = el('workers_status_bar');
        const badge = el('wsBadge');
        if (!bar) return;
        bar.textContent = '';

        const hasExtTabs = !!(snap && snap.ext_direct_ready);
        if (badge) {
            badge.className = 'ws-badge';
            if (serverOnline) {
                badge.classList.add('ok');
                badge.textContent = '● SERVER';
                badge.setAttribute('data-tip', 'Server (:5055) đã kết nối — sẵn sàng biên dịch TikZ & lưu History');
            } else {
                badge.textContent = '● SERVER';
                badge.setAttribute('data-tip', 'Server (:5055) chưa kết nối — bật server.py để biên dịch TikZ & lưu History');
            }
        }

        if (hasExtTabs || (snap && snap.ext_connected)) {
            bar.appendChild(makeWorkerPill('ok', '● Ext', hasExtTabs ? 'Extension: Điều phối trực tiếp sẵn sàng' : 'Extension: Đã kết nối'));
        } else {
            bar.appendChild(makeWorkerPill('err', '● Ext', 'Extension: Chưa kết nối'));
        }

        const lms = (snap && snap.lms) || [];
        if (lms.length > 0) {
            const w = lms[0];
            const isBusy = w.state === 'busy';
            bar.appendChild(makeWorkerPill(isBusy ? 'busy' : 'ok', '● LMS', `LMS: ${w.status_text || (isBusy ? 'Đang xử lý' : 'Sẵn sàng')}`));
        } else {
            bar.appendChild(makeWorkerPill('err', '● LMS', 'LMS: Chưa mở tab LotusLMS'));
        }

        const gems = (snap && snap.gemini) || [];
        if (gems.length === 0) {
            bar.appendChild(makeWorkerPill('err', '● Gemini', 'Gemini: Chưa mở tab Gemini'));
        } else {
            for (const g of gems) {
                const isBusy = g.state === 'busy';
                bar.appendChild(makeWorkerPill(isBusy ? 'busy' : 'ok', `● G${g.slot}`, `Gemini #${g.slot}: ${g.status_text || (isBusy ? 'Đang xử lý' : 'Sẵn sàng')}`));
            }
        }
    }

    async function pollWorkersAndLogs() {
        const [extSettled, srvSettled] = await Promise.allSettled([
            sendExtMessage({ type: 'get_status', afterLogId: lastExtLogId }),
            Promise.all([
                fetch(`${apiBase}/workers/status`).then((r) => r.json()),
                fetch(`${apiBase}/logs?after=${lastLogId}`).then((r) => r.json())
            ])
        ]);

        const extSnap = extSettled.status === 'fulfilled' ? extSettled.value : null;
        if (extSnap && Array.isArray(extSnap.logs)) {
            for (const item of extSnap.logs) {
                if (item.id > lastExtLogId) {
                    lastExtLogId = item.id;
                    addConsoleLog(item.message || '', item.level || 'INFO', item.time);
                }
            }
        }

        let srvSnap = null;
        if (srvSettled.status === 'fulfilled') {
            serverOnline = true;
            srvSnap = srvSettled.value[0];
            const logsData = srvSettled.value[1];
            for (const item of (logsData.logs || [])) {
                if (item.id > lastLogId) {
                    lastLogId = item.id;
                    addConsoleLog(item.message || item.msg || '', item.level || 'INFO', item.time);
                }
            }
        } else {
            serverOnline = false;
        }

        const extLms = (extSnap && extSnap.lms) || [];
        const extGems = (extSnap && extSnap.gemini) || [];
        latestDirectLmsTabId = extLms.length > 0 ? extLms[0].chrome_tab_id : null;

        const mergedSnap = {
            ext_connected: !!(srvSnap && srvSnap.ext_connected) || extSnap?.wsState === 'connected',
            ext_direct_ready: extLms.length > 0 || extGems.length > 0,
            lms: extLms.length > 0 ? extLms : ((srvSnap && srvSnap.lms) || []),
            gemini: extGems.length > 0 ? extGems : ((srvSnap && srvSnap.gemini) || [])
        };
        renderWorkersBar(mergedSnap);
    }

    // Audio notifications (WebAudio API)
    let completionAudioCtx = null;
    let completionAudioTimeout = null;
    let sirenAudioCtx = null;
    let sirenOsc = null;
    let sirenTimer = null;
    let sirenCycleTimer = null;
    let sirenAudioTimeout = null;
    let isTestingSiren = false;
    let sirenTestTimeout = null;

    function updateAudioUiState() {
        const playing = !!(completionAudioCtx || sirenAudioCtx || isTestingSiren || sirenCycleTimer);
        const muteBtn = el('stopSoundBtn');
        if (muteBtn) {
            muteBtn.classList.toggle('ringing', playing);
            muteBtn.textContent = playing ? 'TẮT NGAY' : 'Tắt';
        }
    }

    function stopAllAlertAudio() {
        stopBatchCompletionSound();
        stopEmergencySiren();
        stopSirenTest();
        updateAudioUiState();
    }

    function unlockAudioContext() {
        try {
            if (!completionAudioCtx || completionAudioCtx.state === 'closed') {
                completionAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
            }
            if (completionAudioCtx.state === 'suspended') completionAudioCtx.resume();
        } catch (_) {}
    }

    function stopBatchCompletionSound() {
        if (completionAudioTimeout) { clearTimeout(completionAudioTimeout); completionAudioTimeout = null; }
        if (completionAudioCtx) { try { completionAudioCtx.close(); } catch (_) {} completionAudioCtx = null; }
        updateAudioUiState();
    }

    async function playBatchCompletionSound(durationSec = 10.0) {
        try {
            stopBatchCompletionSound();
            stopSirenTest();
            completionAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
            updateAudioUiState();
            if (completionAudioCtx.state === 'suspended') await completionAudioCtx.resume().catch(() => {});
            const startTime = completionAudioCtx.currentTime;
            const pattern = [523.25, 783.99, 880.0, 698.46];
            let t = 0; let idx = 0;
            while (t < durationSec - 0.15) {
                const osc = completionAudioCtx.createOscillator();
                const gain = completionAudioCtx.createGain();
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(pattern[idx % pattern.length], startTime + t);
                gain.gain.setValueAtTime(0, startTime + t);
                gain.gain.linearRampToValueAtTime(0.45, startTime + t + 0.03);
                gain.gain.exponentialRampToValueAtTime(0.001, startTime + t + 0.35);
                osc.connect(gain);
                gain.connect(completionAudioCtx.destination);
                osc.start(startTime + t);
                osc.stop(startTime + t + 0.38);
                t += 0.25; idx++;
            }
            updateAudioUiState();
            completionAudioTimeout = setTimeout(stopBatchCompletionSound, durationSec * 1000);
        } catch (_) {}
    }

    function stopEmergencySirenAudioOnly() {
        if (sirenTimer) { clearInterval(sirenTimer); sirenTimer = null; }
        if (sirenOsc) { try { sirenOsc.stop(); sirenOsc.disconnect(); } catch (_) {} sirenOsc = null; }
        if (sirenAudioCtx) { try { sirenAudioCtx.close(); } catch (_) {} sirenAudioCtx = null; }
        updateAudioUiState();
    }

    function startEmergencySirenAudio() {
        try {
            stopEmergencySirenAudioOnly();
            sirenAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
            if (sirenAudioCtx.state === 'suspended') sirenAudioCtx.resume().catch(() => {});
            sirenOsc = sirenAudioCtx.createOscillator();
            const gain = sirenAudioCtx.createGain();
            sirenOsc.type = 'sawtooth';
            sirenOsc.frequency.setValueAtTime(800, sirenAudioCtx.currentTime);
            gain.gain.setValueAtTime(0.3, sirenAudioCtx.currentTime);
            sirenOsc.connect(gain);
            gain.connect(sirenAudioCtx.destination);
            sirenOsc.start();
            updateAudioUiState();
            let high = true;
            sirenTimer = setInterval(() => {
                if (sirenAudioCtx && sirenOsc) {
                    sirenOsc.frequency.exponentialRampToValueAtTime(high ? 1200 : 600, sirenAudioCtx.currentTime + 0.25);
                    high = !high;
                }
            }, 300);
        } catch (_) {}
    }

    function stopEmergencySiren() {
        if (sirenCycleTimer) { clearInterval(sirenCycleTimer); sirenCycleTimer = null; }
        if (sirenAudioTimeout) { clearTimeout(sirenAudioTimeout); sirenAudioTimeout = null; }
        stopEmergencySirenAudioOnly();
    }

    function startEmergencySirenCycle() {
        stopEmergencySiren();
        let count = 0;
        const playBurst = () => {
            count++;
            startEmergencySirenAudio();
            sirenAudioTimeout = setTimeout(stopEmergencySirenAudioOnly, 10000);
            if (count >= 5 && sirenCycleTimer) { clearInterval(sirenCycleTimer); sirenCycleTimer = null; }
        };
        playBurst();
        sirenCycleTimer = setInterval(() => { if (count < 5) playBurst(); }, 70000);
        updateAudioUiState();
    }

    function stopSirenTest() {
        isTestingSiren = false;
        if (sirenTestTimeout) { clearTimeout(sirenTestTimeout); sirenTestTimeout = null; }
        stopEmergencySirenAudioOnly();
    }

    function makeParsedPill(text) {
        const sp = document.createElement('span');
        sp.className = 'parsed-pill';
        sp.textContent = text;
        return sp;
    }

    function makeParsedFieldBox(label, valueText) {
        const box = document.createElement('div');
        box.className = 'parsed-field';
        const head = document.createElement('div');
        head.className = 'parsed-field-head';
        const lbl = document.createElement('span');
        lbl.textContent = label;
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn-sm';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', () => {
            navigator.clipboard.writeText(valueText).then(() => {
                copyBtn.textContent = 'Đã copy';
                setTimeout(() => { copyBtn.textContent = 'Copy'; }, 900);
            }).catch(() => {});
        });
        head.appendChild(lbl);
        head.appendChild(copyBtn);

        const body = document.createElement('div');
        body.className = 'parsed-field-txt';
        body.textContent = valueText;

        box.appendChild(head);
        box.appendChild(body);
        return box;
    }

    function isNoImageTikz(code) {
        if (globalThis.MEPParser && typeof globalThis.MEPParser.isNoImageTikz === 'function') {
            return globalThis.MEPParser.isNoImageTikz(code);
        }
        if (!code || typeof code !== 'string') return false;
        const normalized = code.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd');
        return /khong\s+co\s+hinh/i.test(normalized);
    }

    function renderParsedPreviewCard(qid, pure, rawText) {
        if (!pure || !pure.parsedData) return;
        const pd = pure.parsedData;
        lastParsedQuestionId = qid || '';
        lastParsedData = pd;
        lastParsedRawOutput = rawText || lastParsedRawOutput;

        const card = el('parsed_preview_card');
        const typeBadge = el('parsedTypeBadge');
        const metaRow = el('parsedMetaRow');
        const fieldsList = el('parsedFieldsList');
        if (!card || !typeBadge || !metaRow || !fieldsList) return;

        typeBadge.textContent = `${pure.questionTypeStr || pd.typeCode || 'N/A'}`;
        metaRow.textContent = '';
        if (qid) metaRow.appendChild(makeParsedPill(`ID: ${qid}`));
        if (pure.answerTitleStr) metaRow.appendChild(makeParsedPill(`Đáp án: ${pure.answerTitleStr}`));
        const metaCount = Array.isArray(pd.metadata) ? pd.metadata.length : 0;
        if (metaCount > 0) metaRow.appendChild(makeParsedPill(`Mục 4: ${metaCount} trường`));
        metaRow.appendChild(makeParsedPill(isNoImageTikz(pd.tikz_latex) ? 'Không có hình' : (pd.tikz_image ? 'TikZ PNG Ready' : (pd.tikz_latex ? 'Có TikZ' : 'Không TikZ'))));

        fieldsList.textContent = '';
        if (pd.debai) fieldsList.appendChild(makeParsedFieldBox('1. Đề bài', pd.debai));
        if (Array.isArray(pd.options) && pd.options.length > 0) {
            const optTxt = pd.options.map((o, idx) => `${idx + 1}. ${o}`).join('\n');
            fieldsList.appendChild(makeParsedFieldBox('Lựa chọn / Mệnh đề', optTxt));
        }
        if (Array.isArray(pd.metadata) && pd.metadata.length > 0) {
            const metaTxt = pd.metadata.map((m) => `${m.label || m.key}: ${m.value}`).join('\n');
            fieldsList.appendChild(makeParsedFieldBox('4. Thông tin bổ sung (Mục 4)', metaTxt));
        }
        if (pd.goiy) fieldsList.appendChild(makeParsedFieldBox('Gợi ý', pd.goiy));
        if (pd.loigiai) fieldsList.appendChild(makeParsedFieldBox('Lời giải', pd.loigiai));
        if (pd.tikz_latex) fieldsList.appendChild(makeParsedFieldBox('5. TikZ LaTeX', pd.tikz_latex));

        card.style.display = 'block';
    }

    // Zoomable Image Lightbox + Open Full Tab
    function showPreviewCard(dataUrl, titleText = '📸 Ảnh câu hỏi', hasParsed = false) {
        if (!dataUrl) return;
        currentPreviewUrl = dataUrl;
        el('previewTitle').textContent = titleText;
        el('previewThumbImg').src = dataUrl;
        el('sendToParserBtn').style.display = hasParsed ? 'inline-block' : 'none';
        el('capture_preview_card').style.display = 'block';
    }

    function applyZoom(scale) {
        currentZoomScale = Math.max(0.5, Math.min(4.0, scale));
        const img = el('modalImg');
        el('zoomPctLbl').textContent = `${Math.round(currentZoomScale * 100)}%`;
        if (Math.abs(currentZoomScale - 1.0) < 0.05) {
            img.style.width = 'auto';
            img.style.maxWidth = '100%';
            img.style.cursor = 'zoom-in';
        } else {
            const natW = img.naturalWidth || 800;
            img.style.maxWidth = 'none';
            img.style.width = `${Math.round(natW * currentZoomScale)}px`;
            img.style.cursor = 'zoom-out';
        }
    }

    function openImageModal(url) {
        if (!url) return;
        currentModalUrl = url;
        const img = el('modalImg');
        img.src = url;
        applyZoom(1.0);
        el('imageModal').style.display = 'flex';
    }

    function closeImageModal() {
        el('imageModal').style.display = 'none';
    }

    async function openImageInFullTab(dataUrl) {
        if (!dataUrl) return;
        try {
            const res = await fetch(dataUrl);
            const blob = await res.blob();
            const blobUrl = URL.createObjectURL(blob);
            if (chrome && chrome.tabs && chrome.tabs.create) {
                chrome.tabs.create({ url: blobUrl });
            } else {
                window.open(blobUrl, '_blank');
            }
        } catch (_) {
            window.open(dataUrl, '_blank');
        }
    }

    async function copyPngToClipboard(dataUrl, feedbackBtn) {
        if (!dataUrl) return;
        try {
            const blob = await (await fetch(dataUrl)).blob();
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
            if (feedbackBtn) {
                const old = feedbackBtn.textContent;
                feedbackBtn.textContent = '✅ Đã Copy!';
                setTimeout(() => { feedbackBtn.textContent = old; }, 1100);
            }
        } catch (e) {
            addConsoleLog(`Không copy được ảnh: ${e.message}`, 'WARN');
        }
    }

    // Batch Orchestration (calls local server.py for History files, Backup PNGs, Discord, Gmail, TikZ PNG)
    let lmsLockPromise = Promise.resolve();
    function runWithLmsLock(taskFn) {
        const run = lmsLockPromise.then(taskFn, taskFn);
        lmsLockPromise = run.catch(() => {});
        return run;
    }

    function setControlsLocked(locked) {
        ['batchRunBtn', 'singleRunBtn', 'testLmsBtn', 'quickEditBtn', 'reedit_mode_checkbox', 'reedit_folder_input', 'auto_retry_failed_checkbox', 'include_filename_prompt_checkbox', 'parseAndFillManualBtn', 'fillParsedByIdBtn', 'refillParsedLmsBtn'].forEach((id) => {
            const node = el(id);
            if (node) node.disabled = locked;
        });
    }

    function showFailedIdsSummary() {
        const box = el('failed_ids_summary_box');
        const ta = el('failed_ids_list_textarea');
        const badge = el('failed_ids_count_badge');
        const unfinished = globalAllInitialIds.filter((id) => !globalSuccessfulIds.has(id));
        if (unfinished.length > 0) {
            ta.value = unfinished.join('\n');
            badge.textContent = `${unfinished.length} ID`;
            box.style.display = 'flex';
        } else {
            ta.value = '';
            box.style.display = 'none';
        }
    }

    function handleNetworkLoss() {
        if (!batchRunning) return;
        userManuallyStopped = true;
        batchRunning = false;
        stopBatchCompletionSound();
        sendExtMessage({ type: 'abort_all' }).catch(() => {});
        fetch(`${apiBase}/stop`, { method: 'POST' }).catch(() => {});

        const remainingIds = globalAllInitialIds.filter((id) => !globalSuccessfulIds.has(id));
        showFailedIdsSummary();
        el('network_alert_overlay').style.display = 'flex';
        startEmergencySirenCycle();

        (async () => {
            const nowStr = new Date().toLocaleString('vi-VN');
            const skipEndDiscord = await sendDiscordFromExt(
                `**🚨 == CẢNH BÁO MẤT KẾT NỐI INTERNET == 🚨**\n` +
                `\`\`\`\nTrang thai : TAM DUNG AN TOAN\nThanh cong : ${globalSuccessfulIds.size} cau\nCon lai    : ${remainingIds.length} cau\nThoi gian  : ${nowStr}\n\`\`\``
            );
            fetch(`${apiBase}/batch_end`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    success_count: globalSuccessfulIds.size,
                    total_count: globalAllInitialIds.length,
                    reason: 'network_loss',
                    unfinished_ids: remainingIds,
                    skip_discord: skipEndDiscord
                })
            }).catch(() => {});
            fetch(`${apiBase}/send_emergency_alert`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    success_count: globalSuccessfulIds.size,
                    remaining_count: remainingIds.length,
                    skip_discord: skipEndDiscord
                })
            }).catch(() => {});
        })();
    }

    function stopProcess() {
        userManuallyStopped = true;
        batchRunning = false;
        setControlsLocked(false);
        stopBatchCompletionSound();
        el('search_status').textContent = 'Đang dừng khẩn cấp...';
        el('search_status').style.color = 'var(--err)';
        sendExtMessage({ type: 'abort_all' }).catch(() => {});
        fetch(`${apiBase}/stop`, { method: 'POST' }).catch(() => {});
    }

    async function renderTikzOnServer(tikzLatex) {
        const res = await fetch(`${apiBase}/render_tikz`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ latex: tikzLatex.trim(), dpi: 220 })
        });
        const data = await res.json();
        if (data && data.status === 'success' && data.image && data.image.startsWith('data:image/png;base64,')) {
            return data;
        }
        throw new Error((data && data.message) || 'Lỗi biên dịch TikZ');
    }

    async function processOneQuestionPipeline({ id, stt, totalIds, isReEdit, backupFolder, prompt, gemWorker, lmsTabId, slotNum }) {
        const startTime = new Date();
        const startStr = startTime.toLocaleTimeString('vi-VN');
        const slotLabel = `G${slotNum}`;
        let outputText = '';
        let typeCode = 'N/A';
        let errorDetail = '';
        let success = false;

        try {
            const skipItemDiscord = await sendDiscordFromExt(
                `**[${stt}/${totalIds}] (${slotLabel}) Dang xu li cau ${stt} - ${id}** (${startStr})`
            );
            await fetch(`${apiBase}/batch_item_start`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ stt, id, total: totalIds, slot_label: slotLabel, skip_discord: skipItemDiscord })
            }).catch(() => {});

            const capData = await runWithLmsLock(async () => {
                if (lmsTabId && isReEdit) {
                    const r = await fetch(`${apiBase}/history/save_capture`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ id, stt, is_reedit: true, backup_folder: backupFolder })
                    });
                    return await r.json();
                }
                if (lmsTabId) {
                    const extCap = await sendExtMessage({ type: 'exec_job', action: 'lms_capture', chromeTabId: lmsTabId, id });
                    if (!extCap || !extCap.ok || !extCap.image) {
                        return { status: navigator.onLine ? 'error' : 'network_error', message: (extCap && extCap.error) || 'Lỗi chụp ảnh LMS' };
                    }
                    // Lưu backup ảnh lên server nếu server đang bật (không chặn luồng chính)
                    fetch(`${apiBase}/history/save_capture`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ id, stt, is_reedit: false, image: extCap.image })
                    }).catch(() => {});
                    return { status: 'success', image: extCap.image };
                }
                const r = await fetch(`${apiBase}/job/lms_capture`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id, stt, is_reedit: isReEdit, backup_folder: backupFolder })
                });
                return await r.json();
            });

            if (capData.status === 'network_error' || !navigator.onLine) {
                throw Object.assign(new Error(capData.message || 'Mất mạng'), { networkLoss: true });
            }
            if (capData.status !== 'success' || !capData.image) {
                throw new Error(capData.message || 'Lỗi chụp ảnh LMS');
            }
            showPreviewCard(capData.image, `📸 Ảnh chụp câu ${id}`, false);
            if (!batchRunning) throw new Error('Đã dừng bởi người dùng');

            let gemData;
            if (gemWorker && gemWorker.chrome_tab_id) {
                const extGem = await sendExtMessage({
                    type: 'exec_job',
                    action: 'gemini_process',
                    chromeTabId: gemWorker.chrome_tab_id,
                    id,
                    image: capData.image,
                    prompt,
                    timeoutSec: 210
                });
                gemData = (extGem && extGem.ok)
                    ? { status: 'success', output: extGem.output }
                    : { status: navigator.onLine ? 'error' : 'network_error', message: (extGem && extGem.error) || 'Lỗi xử lý Gemini' };
            } else {
                const gemRes = await fetch(`${apiBase}/job/gemini_process`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ tab_id: gemWorker && gemWorker.tab_id, id, image: capData.image, prompt, timeout_sec: 210 })
                });
                gemData = await gemRes.json();
            }

            if (gemData.status === 'network_error' || !navigator.onLine) {
                throw Object.assign(new Error(gemData.message || 'Mất mạng'), { networkLoss: true });
            }
            if (gemData.status !== 'success' || !gemData.output) {
                throw new Error(gemData.message || 'Lỗi xử lý Gemini');
            }
            if (!batchRunning) throw new Error('Đã dừng bởi người dùng');

            outputText = gemData.output;
            lastParsedRawOutput = outputText;
            const pure = globalThis.MEPParser.parseGeminiOutputPure(outputText);
            if (!pure || !pure.parsedData || !pure.parsedData.debai) {
                throw new Error('Không tách được cấu trúc ### 1..5 từ kết quả Gemini');
            }
            const payloadData = pure.parsedData;
            typeCode = payloadData.typeCode || 'N/A';
            renderParsedPreviewCard(id, pure, outputText);

            const noImgTikz = isNoImageTikz(payloadData.tikz_latex);
            if (payloadData.tikz_latex && payloadData.tikz_latex.trim() && !noImgTikz) {
                addConsoleLog(`[${slotLabel} | ${id}] ⏳ Đang tạo ảnh TikZ trước khi điền LMS...`, 'STATUS');
                const tikzRes = await renderTikzOnServer(payloadData.tikz_latex);
                payloadData.tikz_image = tikzRes.image;
                payloadData.tikz_no_image = false;
                renderParsedPreviewCard(id, pure, outputText);
                showPreviewCard(tikzRes.image, `✅ ${id} · ${pure.questionTypeStr}${pure.answerTitleStr ? ' (' + pure.answerTitleStr + ')' : ''}`, true);
                addConsoleLog(`[${slotLabel} | ${id}] ✅ Tạo xong ảnh TikZ (${tikzRes.engine || 'tikz'}, ${tikzRes.elapsed_ms || 0}ms).`, 'OK');
            } else {
                payloadData.tikz_image = '';
                if (noImgTikz) {
                    payloadData.tikz_no_image = true;
                    addConsoleLog(`[${slotLabel} | ${id}] ℹ️ Mã TikZ báo "KHÔNG CÓ HÌNH" — bỏ qua tạo & dán ảnh.`, 'INFO');
                }
                showPreviewCard(capData.image, `✅ ${id} · ${pure.questionTypeStr}${pure.answerTitleStr ? ' (' + pure.answerTitleStr + ')' : ''}`, true);
            }

            // Đồng bộ dữ liệu vừa tách sang App Tách (http://127.0.0.1:5055/)
            fetch(`${apiBase}/latest_parsed`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id, raw_output: outputText, tikz_image: payloadData.tikz_image || '' })
            }).catch(() => {});
            addConsoleLog(`[${slotLabel} | ${id}] 📋 Đã tách xong (${pure.questionTypeStr}) -> Mở Edit LMS & điền trực tiếp...`, 'ACTION');
            if (!batchRunning) throw new Error('Đã dừng bởi người dùng');

            const fillRes = await runWithLmsLock(async () => {
                if (lmsTabId) {
                    const extFill = await sendExtMessage({
                        type: 'exec_job',
                        action: 'lms_fill',
                        chromeTabId: lmsTabId,
                        id,
                        parsed_data: payloadData
                    });
                    return (extFill && extFill.ok)
                        ? { status: 'success', message: extFill.message || 'OK' }
                        : { status: navigator.onLine ? 'error' : 'network_error', message: (extFill && extFill.error) || 'Lỗi điền LMS' };
                }
                const r = await fetch(`${apiBase}/job/lms_fill`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id, parsed_data: payloadData })
                });
                return await r.json();
            });

            if (fillRes.status === 'network_error' || !navigator.onLine) {
                throw Object.assign(new Error(fillRes.message || 'Mất mạng'), { networkLoss: true });
            }
            if (fillRes.status !== 'success') {
                throw new Error(fillRes.message || 'Lỗi điền LMS');
            }
            success = true;
        } catch (err) {
            if (err && err.networkLoss) throw err;
            errorDetail = err.message || String(err);
        }

        const endTime = new Date();
        const endStr = endTime.toLocaleTimeString('vi-VN');
        const sec = Math.max(1, Math.round((endTime - startTime) / 1000));
        const durStr = sec >= 60 ? `${Math.floor(sec / 60)} phut ${sec % 60} giay` : `${sec} giay`;
        return { id, stt, success, outputText, typeCode, errorDetail, startStr, endStr, durStr };
    }

    async function runBatchCore(idsToRun) {
        const status = el('search_status');
        const progWrap = el('batch_progress_wrapper');
        const progBar = el('batch_progress_bar');
        const progText = el('batch_progress_text');
        const progCount = el('batch_progress_count');
        const textarea = el('id_list_input');

        const [extSettled, srvSettled] = await Promise.allSettled([
            sendExtMessage({ type: 'get_status', afterLogId: lastExtLogId }),
            fetch(`${apiBase}/workers/status`).then((r) => r.json())
        ]);
        const extSnap = extSettled.status === 'fulfilled' ? extSettled.value : null;
        const srvSnap = srvSettled.status === 'fulfilled' ? srvSettled.value : null;
        serverOnline = !!srvSnap;

        const extLms = (extSnap && extSnap.lms) || [];
        const extGems = (extSnap && extSnap.gemini) || [];
        const lmsList = extLms.length > 0 ? extLms : ((srvSnap && srvSnap.lms) || []);
        const gemList = extGems.length > 0 ? extGems : ((srvSnap && srvSnap.gemini) || []);
        const directLmsTabId = extLms.length > 0 ? extLms[0].chrome_tab_id : null;
        latestDirectLmsTabId = directLmsTabId;

        const snap = {
            ext_connected: !!(srvSnap && srvSnap.ext_connected) || extSnap?.wsState === 'connected',
            ext_direct_ready: extLms.length > 0 || extGems.length > 0,
            lms: lmsList,
            gemini: gemList
        };
        renderWorkersBar(snap);

        if (lmsList.length === 0) {
            status.style.color = 'var(--err)';
            status.textContent = '❌ Chưa thấy tab LotusLMS!';
            return;
        }
        if (gemList.length === 0) {
            status.style.color = 'var(--err)';
            status.textContent = '❌ Chưa thấy tab Gemini!';
            return;
        }

        const activeGeminiTabs = gemList.slice(0, geminiTabCount);
        if (activeGeminiTabs.length < geminiTabCount) {
            addConsoleLog(`ℹ️ Bạn chọn ${geminiTabCount} Tab Gemini nhưng hiện chỉ mở ${gemList.length} tab -> chạy ${activeGeminiTabs.length} luồng song song.`, 'INFO');
        } else if (activeGeminiTabs.length >= 2) {
            addConsoleLog(`⚡ Bật pipeline song song ${activeGeminiTabs.length} tab Gemini + tuần tự chụp/điền LMS.`, 'INFO');
        }
        const isReEdit = el('reedit_mode_checkbox').checked;
        const backupFolder = el('reedit_folder_input').value.trim();
        if (isReEdit && !backupFolder) {
            status.style.color = 'var(--err)';
            status.textContent = '⚠️ Nhập tên thư mục backup!';
            return;
        }
        const rawPrompt = el('gemini_prompt_input').value.trim();
        if (!rawPrompt) {
            status.style.color = 'var(--err)';
            status.textContent = '⚠️ Prompt đang trống!';
            return;
        }
        const prompt = buildEffectivePrompt(rawPrompt);
        if (prompt !== rawPrompt) {
            const attachName = el('history_filename_input').value.trim().replace(/\.txt$/i, '').trim();
            addConsoleLog(`📎 Đính kèm tên file/Kho vào Prompt: ${attachName}`, 'INFO');
        }

        unlockAudioContext();
        batchRunning = true;
        userManuallyStopped = false;
        setControlsLocked(true);
        sendExtMessage({ type: 'set_keep_awake', active: true }).catch(() => {});

        const batchStartMs = Date.now();
        const totalIds = idsToRun.length;
        globalAllInitialIds = [...idsToRun];
        globalSuccessfulIds.clear();
        el('failed_ids_summary_box').style.display = 'none';
        progWrap.style.display = 'block';
        progBar.style.width = '0%';
        progCount.textContent = `0/${totalIds}`;
        progText.textContent = `Khởi chạy ${activeGeminiTabs.length} luồng Gemini...`;

        const customFilename = el('history_filename_input').value.trim();
        const autoRetry = el('auto_retry_failed_checkbox').checked;
        let effectiveBackupFolder = backupFolder;

        try {
            const nowStr = new Date().toLocaleString('vi-VN');
            const skipStartDiscord = await sendDiscordFromExt(
                `**== BAT DAU PHIEN MATHEDITPLUS ==**\n` +
                `\`\`\`\nThoi gian : ${nowStr}\nSo luong  : ${totalIds} ID\nKhoi lop  : Lớp ${currentGrade}\nGemini tab: ${activeGeminiTabs.length}\n\`\`\``
            );
            try {
                const stRes = await fetch(`${apiBase}/batch_start`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        total_ids: totalIds,
                        custom_filename: customFilename,
                        is_reedit: isReEdit,
                        backup_folder: backupFolder,
                        grade: `Lớp ${currentGrade}`,
                        gemini_tabs: activeGeminiTabs.length,
                        skip_discord: skipStartDiscord
                    })
                });
                const stData = await stRes.json();
                if (stData.backup_folder) effectiveBackupFolder = stData.backup_folder;
            } catch (_) {}

            let successCount = 0;
            let completedCount = 0;
            const retryQueue = [];
            let pendingFailures = [];
            const queue = idsToRun.map((id, i) => ({ id, stt: i + 1, round: 1, reEdit: isReEdit, bFolder: backupFolder }));

            const runWorkerLane = async (gemWorker) => {
                while (batchRunning) {
                    let task = null;
                    if (queue.length > 0) task = queue.shift();
                    else if (autoRetry && retryQueue.length > 0) {
                        const failed = retryQueue.shift();
                        task = { id: failed.id, stt: failed.stt, round: 2, reEdit: true, bFolder: effectiveBackupFolder };
                        addConsoleLog(`[G${gemWorker.slot}] 🔄 [Lượt 2 ReEdit] Đang sửa lại câu ${task.stt} (${task.id})...`, 'WARN');
                    } else break;

                    status.style.color = 'var(--warn)';
                    status.textContent = `[G${gemWorker.slot}] Đang xử lý câu ${task.stt}/${totalIds}: ${task.id}...`;
                    progText.textContent = `G${gemWorker.slot}: Câu ${task.stt} (${task.id})`;

                    let res;
                    try {
                        res = await processOneQuestionPipeline({
                            id: task.id, stt: task.stt, totalIds, isReEdit: task.reEdit,
                            backupFolder: task.bFolder, prompt, gemWorker, lmsTabId: directLmsTabId, slotNum: gemWorker.slot
                        });
                    } catch (_) {
                        handleNetworkLoss();
                        return;
                    }

                    if (!batchRunning && userManuallyStopped) break;

                    const typeNames = { TRAC_NGHIEM: 'Trac nghiem', DUNG_SAI: 'Dung/Sai', DIEN_DAPAN: 'Dien dap an' };
                    if (res.success) {
                        successCount++;
                        completedCount++;
                        globalSuccessfulIds.add(task.id);
                        pendingFailures = pendingFailures.filter((p) => p.id !== task.id);

                        const remaining = textarea.value.split('\n').map((s) => s.trim()).filter(Boolean).filter((x) => x !== task.id);
                        textarea.value = remaining.join('\n');
                        el('id_count_badge').textContent = `${remaining.length} ID`;

                        const skipItemDiscord = await sendDiscordFromExt(
                            `**Cau ${task.stt} - ${task.id}**\n\`\`\`\nLoai cau   : ${typeNames[res.typeCode] || res.typeCode}\nTrang thai : Thanh cong\nBat dau    : ${res.startStr}\nKet thuc   : ${res.endStr}\nThoi gian  : ${res.durStr}\n\`\`\``
                        );
                        await fetch(`${apiBase}/batch_log`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                stt: task.stt, id: task.id, status: 'Thành công', content: res.outputText,
                                type_code: res.typeCode, error_detail: '', start_time: res.startStr,
                                end_time: res.endStr, duration: res.durStr, skip_discord: skipItemDiscord
                            })
                        }).catch(() => {});
                    } else if (task.round === 1 && autoRetry) {
                        retryQueue.push({ stt: task.stt, id: task.id });
                        pendingFailures.push({ stt: task.stt, id: task.id, content: res.outputText || '' });
                        addConsoleLog(`[G${gemWorker.slot}] ⚠️ Lỗi câu ${task.id}: ${res.errorDetail}. Đưa vào Lượt 2.`, 'WARN');
                    } else {
                        completedCount++;
                        pendingFailures = pendingFailures.filter((p) => p.id !== task.id);
                        const skipFailDiscord = await sendDiscordFromExt(
                            `**Cau ${task.stt} - ${task.id}**\n\`\`\`\nLoai cau   : ${typeNames[res.typeCode] || res.typeCode}\nTrang thai : THAT BAI\nLoi        : ${res.errorDetail}\nBat dau    : ${res.startStr}\nKet thuc   : ${res.endStr}\nThoi gian  : ${res.durStr}\n\`\`\``
                        );
                        await fetch(`${apiBase}/batch_log`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                stt: task.stt, id: task.id, status: 'Thất bại', content: res.outputText || '',
                                type_code: res.typeCode, error_detail: res.errorDetail, start_time: res.startStr,
                                end_time: res.endStr, duration: res.durStr, skip_discord: skipFailDiscord
                            })
                        }).catch(() => {});
                    }

                    const pct = Math.min(100, Math.round((completedCount / totalIds) * 100));
                    progBar.style.width = `${pct}%`;
                    progCount.textContent = `${successCount}/${totalIds}`;
                }
            };

            await Promise.all(activeGeminiTabs.map((w) => runWorkerLane(w)));

            const stopped = userManuallyStopped || !batchRunning;
            const unfinishedIds = globalAllInitialIds.filter((id) => !globalSuccessfulIds.has(id));
            if (!stopped && navigator.onLine) playBatchCompletionSound(10.0);

            const durTotal = formatDurationVi((Date.now() - batchStartMs) / 1000);
            const endHeader = stopped ? '⛔ DA DUNG GIUA CHUNG' : '🎉 HOAN TAT BIEN TAP';
            const failedStr = unfinishedIds.length > 0 ? unfinishedIds.join('\n') : 'Khong co cau nao chua thanh cong.';
            const skipEndDiscord = await sendDiscordFromExt(
                `**== ${endHeader} ==**\n\`\`\`\nKet qua        : ${successCount}/${totalIds}\nThanh cong     : ${successCount}\nChua thanh cong: ${unfinishedIds.length}\nThoi gian      : ${durTotal}\nHoan thanh     : ${new Date().toLocaleString('vi-VN')}\n\`\`\`\n**Danh sach cau chua thanh cong (de bien tap lai):**\n\`\`\`\n${failedStr}\n\`\`\``
            );

            await fetch(`${apiBase}/batch_end`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    success_count: successCount,
                    total_count: totalIds,
                    reason: stopped ? 'stopped' : 'completed',
                    unfinished_ids: unfinishedIds,
                    pending_failures: pendingFailures,
                    skip_discord: skipEndDiscord
                })
            }).catch(() => {});

            showFailedIdsSummary();
            status.style.color = stopped ? 'var(--err)' : 'var(--ok)';
            status.textContent = stopped ? `Đã dừng: ${successCount}/${totalIds}` : `Hoàn tất: ${successCount}/${totalIds}!`;
            progText.textContent = status.textContent;
        } finally {
            sendExtMessage({ type: 'set_keep_awake', active: false }).catch(() => {});
            batchRunning = false;
            setControlsLocked(false);
        }
    }

    function getInputIds() {
        return el('id_list_input').value.split('\n').map((s) => s.trim()).filter(Boolean);
    }

    async function testLmsSearchCapture() {
        if (batchRunning) return;
        const ids = getInputIds();
        const qid = ids[0] || '';
        const st = el('search_status');
        if (!qid) {
            st.style.color = 'var(--err)';
            st.textContent = 'Hãy nhập ít nhất 1 ID để test!';
            return;
        }
        const btn = el('testLmsBtn');
        btn.disabled = true;
        btn.textContent = '⏳ Test...';
        st.style.color = 'var(--warn)';
        st.textContent = `Đang test chụp ID ${qid}...`;
        try {
            const extSt = await sendExtMessage({ type: 'get_status' }).catch(() => null);
            const directTabId = (extSt && extSt.lms && extSt.lms[0] && extSt.lms[0].chrome_tab_id) || latestDirectLmsTabId;
            let imgUrl = '';
            if (directTabId) {
                const res = await sendExtMessage({ type: 'exec_job', action: 'lms_capture', chromeTabId: directTabId, id: qid });
                if (!res || !res.ok || !res.image) throw new Error((res && res.error) || 'Không chụp được từ Extension');
                imgUrl = res.image;
            } else {
                const res = await fetch(`${apiBase}/test_lms_capture`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: qid })
                });
                const d = await res.json();
                if (d.status !== 'success' || !d.image) throw new Error(d.message || 'Không có ảnh trả về');
                imgUrl = d.image;
            }
            st.style.color = 'var(--ok)';
            st.textContent = `✅ Chụp xong ${qid}!`;
            showPreviewCard(imgUrl, `📸 Ảnh chụp ID ${qid}`, false);
        } catch (err) {
            st.style.color = 'var(--err)';
            st.textContent = `❌ ${err.message}`;
        } finally {
            btn.disabled = false;
            btn.textContent = 'Chụp thử';
        }
    }

    async function quickEditFirstId() {
        if (batchRunning) return;
        const ids = getInputIds();
        const qid = ids[0] || '';
        const st = el('search_status');
        if (!qid) {
            st.style.color = 'var(--err)';
            st.textContent = 'Hãy nhập 1 ID để mở Edit!';
            return;
        }
        const btn = el('quickEditBtn');
        btn.disabled = true;
        st.style.color = 'var(--purple)';
        st.textContent = `Đang mở Edit ${qid}...`;
        try {
            const extSt = await sendExtMessage({ type: 'get_status' }).catch(() => null);
            const directTabId = (extSt && extSt.lms && extSt.lms[0] && extSt.lms[0].chrome_tab_id) || latestDirectLmsTabId;
            let msg = '';
            if (directTabId) {
                const res = await sendExtMessage({ type: 'exec_job', action: 'quick_edit', chromeTabId: directTabId, id: qid });
                if (!res || !res.ok) throw new Error((res && res.error) || 'Không mở được Edit');
                msg = res.message || `Đã mở Edit câu ${qid}`;
            } else {
                const res = await fetch(`${apiBase}/quick_edit`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id: qid })
                });
                const d = await res.json();
                if (d.status !== 'success') throw new Error(d.message || 'Không mở được Edit');
                msg = d.message;
            }
            st.style.color = 'var(--ok)';
            st.textContent = `✅ ${msg}`;
        } catch (err) {
            st.style.color = 'var(--err)';
            st.textContent = `❌ ${err.message}`;
        } finally {
            btn.disabled = false;
        }
    }

    // Wire events cleanly (0 inline handlers -> strict MV3 CSP)
    function bindEvents() {
        el('themeToggleBtn').addEventListener('click', () => {
            const curr = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
            applyTheme(curr === 'dark' ? 'light' : 'dark', true);
        });
        el('openParserBtn').addEventListener('click', () => {
            chrome.tabs.create({ url: `${apiBase}/` });
        });
        el('openDpBtn').addEventListener('click', () => {
            chrome.tabs.create({ url: `${apiBase}/data_processor` });
        });
        el('reconnectBtn').addEventListener('click', () => {
            chrome.runtime.sendMessage({ type: 'reconnect' }, () => pollWorkersAndLogs());
        });

        el('btn_tab_count_1').addEventListener('click', () => setGeminiCount(1));
        el('btn_tab_count_2').addEventListener('click', () => setGeminiCount(2));
        if (el('btn_tab_count_3')) el('btn_tab_count_3').addEventListener('click', () => setGeminiCount(3));
        el('btn_gemini_work').addEventListener('click', () => setGeminiWorkMode(!geminiWorkMode, true));

        document.querySelectorAll('#gradeBar .grade-btn[data-grade]').forEach((b) => {
            b.addEventListener('click', () => selectGrade(parseInt(b.getAttribute('data-grade'), 10)));
        });

        el('gemini_prompt_input').addEventListener('input', savePromptToStorage);
        el('resetPromptBtn').addEventListener('click', () => {
            el('gemini_prompt_input').value = buildDefaultPrompt(currentGrade);
            savePromptToStorage();
        });
        el('copyPromptBtn').addEventListener('click', () => {
            const txt = buildEffectivePrompt(el('gemini_prompt_input').value || buildDefaultPrompt(currentGrade));
            navigator.clipboard.writeText(txt).then(() => {
                const btn = el('copyPromptBtn');
                const old = btn.textContent;
                btn.textContent = '✅ Đã Copy!';
                setTimeout(() => { btn.textContent = old; }, 1100);
            }).catch(() => {});
        });
        el('togglePromptBtn').addEventListener('click', () => {
            const pb = el('promptBody');
            const open = pb.style.display === 'none';
            pb.style.display = open ? 'block' : 'none';
            el('togglePromptBtn').textContent = open ? '▲ Thu' : '▼ Mở';
        });

        el('id_list_input').addEventListener('input', (e) => {
            const ids = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean);
            el('id_count_badge').textContent = `${ids.length} ID`;
        });
        el('reedit_mode_checkbox').addEventListener('change', (e) => {
            el('reedit_folder_container').style.display = e.target.checked ? 'block' : 'none';
        });
        if (el('include_filename_prompt_checkbox')) {
            el('include_filename_prompt_checkbox').addEventListener('change', (e) => {
                const checked = !!e.target.checked;
                try { localStorage.setItem(STORAGE_INCLUDE_FILENAME, checked ? 'true' : 'false'); } catch (_) {}
                try { chrome.storage.local.set({ mep_include_filename_prompt: checked }); } catch (_) {}
            });
        }

        el('batchRunBtn').addEventListener('click', () => {
            if (batchRunning) return;
            const ids = getInputIds();
            if (ids.length === 0) {
                el('search_status').style.color = 'var(--err)';
                el('search_status').textContent = 'Chưa có ID nào!';
                return;
            }
            if (!navigator.onLine) { handleNetworkLoss(); return; }
            runBatchCore(ids);
        });
        el('singleRunBtn').addEventListener('click', () => {
            if (batchRunning) return;
            const ids = getInputIds();
            if (ids.length === 0) {
                el('search_status').style.color = 'var(--err)';
                el('search_status').textContent = 'Chưa có ID nào!';
                return;
            }
            if (!navigator.onLine) { handleNetworkLoss(); return; }
            runBatchCore([ids[0]]);
        });
        el('testLmsBtn').addEventListener('click', testLmsSearchCapture);
        el('quickEditBtn').addEventListener('click', quickEditFirstId);
        el('dumpDomBtn').addEventListener('click', () => {
            const btn = el('dumpDomBtn');
            const st = el('search_status');
            btn.disabled = true;
            chrome.runtime.sendMessage({ type: 'dump_lms_dom' }, (res) => {
                btn.disabled = false;
                if (!chrome.runtime.lastError && res && res.ok) {
                    const fname = res.mode === 'edit' ? 'dom_dump_lms_edit.txt' : 'dom_dump_lms.txt';
                    st.style.color = 'var(--ok)';
                    st.textContent = `✅ Lưu ${fname} (${res.lines} dòng)`;
                } else {
                    st.style.color = 'var(--err)';
                    st.textContent = `❌ ${(res && res.error) || 'Không quét được DOM'}`;
                }
            });
        });
        el('stopProcessBtn').addEventListener('click', stopProcess);

        el('soundOkTestBtn').addEventListener('click', () => {
            if (completionAudioCtx && completionAudioCtx.state !== 'closed') stopBatchCompletionSound();
            else playBatchCompletionSound(10.0);
        });
        el('soundErrTestBtn').addEventListener('click', () => {
            if (isTestingSiren || sirenAudioCtx) {
                stopSirenTest();
                stopEmergencySiren();
            } else {
                stopBatchCompletionSound();
                isTestingSiren = true;
                startEmergencySirenAudio();
                sirenTestTimeout = setTimeout(stopSirenTest, 10000);
            }
        });
        el('stopSoundBtn').addEventListener('click', () => {
            stopAllAlertAudio();
            addConsoleLog('🔕 Đã tắt chuông/còi thông báo.', 'INFO');
        });
        el('dismissNetAlertBtn').addEventListener('click', () => {
            userManuallyStopped = true;
            batchRunning = false;
            setControlsLocked(false);
            stopAllAlertAudio();
            fetch(`${apiBase}/stop`, { method: 'POST' }).catch(() => {});
            el('network_alert_overlay').style.display = 'none';
        });
        el('toggleParsedBodyBtn').addEventListener('click', () => {
            const box = el('parsedBodyDetail');
            const open = box.style.display === 'none';
            box.style.display = open ? 'block' : 'none';
            el('toggleParsedBodyBtn').textContent = open ? '▲ Thu' : '▼ Chi tiết';
        });
        el('copyAllParsedBtn').addEventListener('click', () => {
            if (!lastParsedRawOutput) return;
            navigator.clipboard.writeText(lastParsedRawOutput).then(() => {
                const b = el('copyAllParsedBtn');
                b.textContent = '✅ Đã Copy!';
                setTimeout(() => { b.textContent = 'Copy'; }, 1000);
            }).catch(() => {});
        });
        el('openFullParserTabBtn').addEventListener('click', () => {
            if (lastParsedRawOutput) navigator.clipboard.writeText(lastParsedRawOutput).catch(() => {});
            chrome.tabs.create({ url: `${apiBase}/` });
        });
        const resolveManualTargetId = () => {
            const manualId = el('manual_target_id_input') ? el('manual_target_id_input').value.trim() : '';
            if (manualId) return manualId;
            return lastParsedQuestionId || (getInputIds()[0] || '');
        };

        async function parseManualOutput(rawText, renderTikz = true) {
            const st = el('search_status');
            const cleaned = String(rawText || '').trim();
            if (!cleaned) {
                st.style.color = 'var(--err)';
                st.textContent = '⚠️ Chưa có Output Gemini để tách!';
                return null;
            }
            const pure = globalThis.MEPParser.parseGeminiOutputPure(cleaned);
            if (!pure || !pure.parsedData || !pure.parsedData.debai) {
                st.style.color = 'var(--err)';
                st.textContent = '❌ Không tách được cấu trúc ### 1..5 từ Output!';
                return null;
            }
            const targetId = resolveManualTargetId();
            lastParsedRawOutput = cleaned;
            renderParsedPreviewCard(targetId, pure, cleaned);
            st.style.color = 'var(--ok)';
            st.textContent = `✅ Đã tách (${pure.questionTypeStr}${pure.answerTitleStr ? ' · ' + pure.answerTitleStr : ''})`;

            if (isNoImageTikz(pure.parsedData.tikz_latex)) {
                pure.parsedData.tikz_image = '';
                pure.parsedData.tikz_no_image = true;
                st.style.color = 'var(--ok)';
                st.textContent = `✅ Đã tách (${pure.questionTypeStr}${pure.answerTitleStr ? ' · ' + pure.answerTitleStr : ''} · Không có hình — bỏ qua dán ảnh)`;
            } else if (renderTikz && pure.parsedData.tikz_latex && pure.parsedData.tikz_latex.trim()) {
                pure.parsedData.tikz_no_image = false;
                st.style.color = 'var(--accent)';
                st.textContent = '⏳ Đang tạo ảnh TikZ từ Output thủ công...';
                const p = (async () => {
                    try {
                        const tikzRes = await renderTikzOnServer(pure.parsedData.tikz_latex);
                        pure.parsedData.tikz_image = tikzRes.image;
                        renderParsedPreviewCard(targetId, pure, cleaned);
                        showPreviewCard(tikzRes.image, `✅ ${targetId || 'Thủ công'} · ${pure.questionTypeStr}`, true);
                        st.style.color = 'var(--ok)';
                        st.textContent = `✅ Đã tách & tạo xong ảnh TikZ (${pure.questionTypeStr})`;
                    } catch (err) {
                        st.style.color = 'var(--warn)';
                        st.textContent = `⚠️ Tách OK nhưng lỗi TikZ: ${err.message}`;
                    } finally {
                        if (pendingManualTikzPromise === p) pendingManualTikzPromise = null;
                    }
                })();
                pendingManualTikzPromise = p;
            }

            fetch(`${apiBase}/latest_parsed`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: targetId, raw_output: cleaned, tikz_image: pure.parsedData.tikz_image || '' })
            }).catch(() => {});
            return pure;
        }

        async function fillParsedPayloadToLms(btn, { useOpenFormIfPresent = true, idleLabel = 'Điền Form', targetIdOverride = '' } = {}) {
            if (pendingManualTikzPromise) {
                try { await pendingManualTikzPromise; } catch (_) {}
            }
            if (!lastParsedData) {
                el('search_status').style.color = 'var(--err)';
                el('search_status').textContent = '⚠️ Chưa có dữ liệu đã tách để điền!';
                return;
            }
            const st = el('search_status');
            const targetId = String(targetIdOverride || resolveManualTargetId() || '').trim();
            if (!useOpenFormIfPresent && !targetId) {
                st.style.color = 'var(--err)';
                st.textContent = '⚠️ Nhập ID câu hỏi (ở ô ID LMS hoặc Hàng đợi ID) để mở Edit!';
                return;
            }
            const prevLabel = btn ? btn.textContent : idleLabel;
            if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang điền...'; }
            st.style.color = 'var(--purple)';
            st.textContent = `Đang điền câu ${targetId || '(Form đang mở)'} vào LMS...`;
            try {
                const extSt = await sendExtMessage({ type: 'get_status' }).catch(() => null);
                const directTabId = (extSt && extSt.lms && extSt.lms[0] && extSt.lms[0].chrome_tab_id) || latestDirectLmsTabId;
                let msg = '';
                if (directTabId) {
                    const res = await sendExtMessage({
                        type: 'exec_job',
                        action: 'lms_fill',
                        chromeTabId: directTabId,
                        id: targetId,
                        parsed_data: lastParsedData,
                        use_open_form_if_present: useOpenFormIfPresent
                    });
                    if (!res || !res.ok) throw new Error((res && res.error) || 'Không điền được vào LMS');
                    msg = res.message || `Đã lưu xong câu ${targetId}`;
                } else {
                    const res = await fetch(`${apiBase}/job/lms_fill`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            id: targetId,
                            parsed_data: lastParsedData,
                            use_open_form_if_present: useOpenFormIfPresent
                        })
                    });
                    const d = await res.json();
                    if (d.status !== 'success') throw new Error(d.message || 'Không điền được vào LMS');
                    msg = d.message;
                }
                st.style.color = 'var(--ok)';
                st.textContent = `✅ ${msg}`;
                addConsoleLog(`[THỦ CÔNG] ✅ ${msg}`, 'OK');
            } catch (err) {
                st.style.color = 'var(--err)';
                st.textContent = `❌ ${err.message}`;
            } finally {
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = prevLabel;
                }
            }
        }

        if (el('toggleManualImportBtn')) {
            el('toggleManualImportBtn').addEventListener('click', () => {
                const box = el('manual_import_box');
                const open = box.style.display === 'none';
                box.style.display = open ? 'block' : 'none';
                el('toggleManualImportBtn').textContent = open ? '▲ Thu' : 'Mở ▾';
                if (open && el('manual_output_input')) el('manual_output_input').focus();
            });
        }
        if (el('pasteAndParseManualBtn')) {
            el('pasteAndParseManualBtn').addEventListener('click', async () => {
                try {
                    const txt = await navigator.clipboard.readText();
                    if (txt && txt.trim()) {
                        const box = el('manual_import_box');
                        if (box && box.style.display === 'none') {
                            box.style.display = 'block';
                            if (el('toggleManualImportBtn')) el('toggleManualImportBtn').textContent = '▲ Thu';
                        }
                        el('manual_output_input').value = txt;
                        await parseManualOutput(txt, true);
                    } else {
                        el('search_status').style.color = 'var(--warn)';
                        el('search_status').textContent = 'Clipboard đang trống!';
                    }
                } catch (err) {
                    el('search_status').style.color = 'var(--err)';
                    el('search_status').textContent = `Không đọc được Clipboard: ${err.message}`;
                }
            });
        }
        if (el('parseManualBtn')) {
            el('parseManualBtn').addEventListener('click', () => {
                parseManualOutput(el('manual_output_input').value, true);
            });
        }
        if (el('parseAndFillManualBtn')) {
            el('parseAndFillManualBtn').addEventListener('click', async () => {
                const btn = el('parseAndFillManualBtn');
                const pure = await parseManualOutput(el('manual_output_input').value, true);
                if (!pure) return;
                const tid = resolveManualTargetId();
                await fillParsedPayloadToLms(btn, {
                    useOpenFormIfPresent: !tid,
                    idleLabel: 'Tách & Điền',
                    targetIdOverride: tid
                });
            });
        }
        if (el('clearManualBtn')) {
            el('clearManualBtn').addEventListener('click', () => {
                el('manual_output_input').value = '';
                el('manual_target_id_input').value = '';
            });
        }
        if (el('manual_output_input')) {
            let manTimer = null;
            el('manual_output_input').addEventListener('input', () => {
                clearTimeout(manTimer);
                manTimer = setTimeout(() => {
                    const v = el('manual_output_input').value.trim();
                    if (v) parseManualOutput(v, true);
                }, 280);
            });
        }
        if (el('fillParsedByIdBtn')) {
            el('fillParsedByIdBtn').addEventListener('click', () => {
                fillParsedPayloadToLms(el('fillParsedByIdBtn'), {
                    useOpenFormIfPresent: false,
                    idleLabel: 'Điền (ID)'
                });
            });
        }
        el('refillParsedLmsBtn').addEventListener('click', () => {
            fillParsedPayloadToLms(el('refillParsedLmsBtn'), {
                useOpenFormIfPresent: true,
                idleLabel: 'Điền Form'
            });
        });
        el('copyFailedBtn').addEventListener('click', () => {
            const v = el('failed_ids_list_textarea').value.trim();
            if (v) navigator.clipboard.writeText(v).catch(() => {});
        });
        el('clearLogsBtn').addEventListener('click', () => {
            const box = el('log_console');
            box.textContent = '';
            const d = document.createElement('div');
            d.style.color = 'var(--muted)';
            d.textContent = 'Đã xóa log...';
            box.appendChild(d);
        });

        // Preview & Zoom Lightbox
        el('hidePreviewBtn').addEventListener('click', () => {
            el('capture_preview_card').style.display = 'none';
        });
        el('previewThumbImg').addEventListener('click', () => openImageModal(currentPreviewUrl));
        el('zoomPreviewBtn').addEventListener('click', () => openImageModal(currentPreviewUrl));
        el('openImgTabBtn').addEventListener('click', () => openImageInFullTab(currentPreviewUrl));
        el('copyPreviewImgBtn').addEventListener('click', () => copyPngToClipboard(currentPreviewUrl, el('copyPreviewImgBtn')));
        el('sendToParserBtn').addEventListener('click', () => {
            if (lastParsedRawOutput) navigator.clipboard.writeText(lastParsedRawOutput).catch(() => {});
            chrome.tabs.create({ url: `${apiBase}/` });
        });

        el('zoomInBtn').addEventListener('click', () => applyZoom(currentZoomScale + 0.35));
        el('zoomOutBtn').addEventListener('click', () => applyZoom(currentZoomScale - 0.35));
        el('zoomResetBtn').addEventListener('click', () => applyZoom(1.0));
        el('modalImg').addEventListener('dblclick', () => applyZoom(currentZoomScale > 1.2 ? 1.0 : 2.0));
        el('modalOpenTabBtn').addEventListener('click', () => openImageInFullTab(currentModalUrl));
        el('modalCopyImgBtn').addEventListener('click', () => copyPngToClipboard(currentModalUrl, el('modalCopyImgBtn')));
        el('closeModalBtn').addEventListener('click', closeImageModal);
        el('modalViewport').addEventListener('click', (e) => {
            if (e.target === el('modalViewport')) closeImageModal();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && el('imageModal').style.display === 'flex') closeImageModal();
        });
        window.addEventListener('offline', handleNetworkLoss);
    }

    function initDelayedTooltips() {
        const tipEl = el('mepTooltip');
        if (!tipEl) return;

        document.querySelectorAll('[title]').forEach((node) => {
            const t = node.getAttribute('title');
            if (t && !node.hasAttribute('data-tip')) node.setAttribute('data-tip', t);
            node.removeAttribute('title');
        });

        let hoverTimer = null;
        let currentTarget = null;
        const HOVER_DELAY_MS = 480;

        const hideTip = () => {
            if (hoverTimer) {
                clearTimeout(hoverTimer);
                hoverTimer = null;
            }
            currentTarget = null;
            tipEl.classList.remove('show');
        };

        const positionAndShowTip = (target) => {
            if (!target || !document.body.contains(target)) return;
            const txt = target.getAttribute('data-tip');
            if (!txt) return;
            tipEl.textContent = txt;
            tipEl.classList.remove('show');
            tipEl.style.left = '0px';
            tipEl.style.top = '0px';

            const r = target.getBoundingClientRect();
            const tw = tipEl.offsetWidth || 180;
            const th = tipEl.offsetHeight || 28;
            const pad = 8;

            let left = r.left + (r.width - tw) / 2;
            left = Math.max(pad, Math.min(window.innerWidth - tw - pad, left));

            let top = r.bottom + 7;
            if (top + th > window.innerHeight - pad && r.top - th - 7 >= pad) {
                top = r.top - th - 7;
            }
            tipEl.style.left = `${Math.round(left)}px`;
            tipEl.style.top = `${Math.round(top)}px`;
            tipEl.classList.add('show');
        };

        document.addEventListener('mouseover', (e) => {
            const target = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
            if (!target) {
                hideTip();
                return;
            }
            if (target === currentTarget) return;
            hideTip();
            currentTarget = target;
            hoverTimer = setTimeout(() => {
                hoverTimer = null;
                if (currentTarget === target) positionAndShowTip(target);
            }, HOVER_DELAY_MS);
        });

        document.addEventListener('mouseout', (e) => {
            if (!currentTarget) return;
            const rel = e.relatedTarget;
            if (!rel || !currentTarget.contains(rel)) {
                hideTip();
            }
        });

        document.addEventListener('mousedown', hideTip, true);
        document.addEventListener('keydown', hideTip, true);
        window.addEventListener('scroll', hideTip, true);
    }

    function init() {
        applyTheme((() => { try { return localStorage.getItem(THEME_KEY) || 'light'; } catch (_) { return 'light'; } })(), false);
        updateGradeButtonsUI(currentGrade);
        setGeminiCount(geminiTabCount);
        setGeminiWorkMode(geminiWorkMode, false);
        if (el('reedit_mode_checkbox')) el('reedit_mode_checkbox').checked = false;
        if (el('auto_retry_failed_checkbox')) el('auto_retry_failed_checkbox').checked = false;
        if (el('include_filename_prompt_checkbox')) {
            el('include_filename_prompt_checkbox').checked = (() => {
                try { return localStorage.getItem(STORAGE_INCLUDE_FILENAME) === 'true'; } catch (_) { return false; }
            })();
        }
        if (el('reedit_folder_container')) el('reedit_folder_container').style.display = 'none';
        initDelayedTooltips();
        const savedPrompt = (() => { try { return localStorage.getItem(STORAGE_PROMPT); } catch (_) { return ''; } })();
        el('gemini_prompt_input').value = savedPrompt && savedPrompt.trim() ? savedPrompt : buildDefaultPrompt(currentGrade);

        chrome.storage.local.get(['mep_ws_url', 'mep_theme', 'mep_grade', STORAGE_CHROME_PROMPT, 'mep_gemini_work_mode', 'mep_include_filename_prompt'], (res) => {
            if (res && res.mep_ws_url) {
                wsUrl = res.mep_ws_url;
                apiBase = wsToHttpBase(wsUrl);
            }
            if (res && res.mep_theme) applyTheme(res.mep_theme, false);
            if (res && res.mep_grade) {
                currentGrade = parseInt(res.mep_grade, 10) || 8;
                updateGradeButtonsUI(currentGrade);
            }
            if (res && typeof res.mep_include_filename_prompt === 'boolean' && el('include_filename_prompt_checkbox')) {
                el('include_filename_prompt_checkbox').checked = res.mep_include_filename_prompt;
            }
            if (res && res[STORAGE_CHROME_PROMPT] && res[STORAGE_CHROME_PROMPT].trim()) {
                el('gemini_prompt_input').value = res[STORAGE_CHROME_PROMPT];
            } else {
                el('gemini_prompt_input').value = savedPrompt && savedPrompt.trim() ? savedPrompt : buildDefaultPrompt(currentGrade);
            }
            if (res && typeof res.mep_gemini_work_mode === 'boolean') {
                setGeminiWorkMode(res.mep_gemini_work_mode, false);
            }
            pollWorkersAndLogs();
        });

        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes.mep_ws_url) {
                wsUrl = changes.mep_ws_url.newValue || DEFAULT_WS_URL;
                apiBase = wsToHttpBase(wsUrl);
                pollWorkersAndLogs();
            }
            if (area === 'local' && changes.mep_gemini_work_mode && typeof changes.mep_gemini_work_mode.newValue === 'boolean') {
                setGeminiWorkMode(changes.mep_gemini_work_mode.newValue, false);
            }
        });

        bindEvents();
        setInterval(pollWorkersAndLogs, 1500);
    }

    init();
})();
