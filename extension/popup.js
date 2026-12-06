'use strict';

const wsBadge = document.getElementById('wsBadge');
const lmsInfo = document.getElementById('lmsInfo');
const gemInfo = document.getElementById('gemInfo');
const wsUrlLbl = document.getElementById('wsUrlLbl');
const testIdInput = document.getElementById('testIdInput');
const testCapBtn = document.getElementById('testCapBtn');
const dumpDomBtn = document.getElementById('dumpDomBtn');
const openDashBtn = document.getElementById('openDashBtn');
const openSidePanelBtn = document.getElementById('openSidePanelBtn');
const reconnectBtn = document.getElementById('reconnectBtn');
const msgEl = document.getElementById('msg');
const previewWrap = document.getElementById('previewWrap');
const previewImg = document.getElementById('preview');
const zoomBtn = document.getElementById('zoomBtn');
const openTabImgBtn = document.getElementById('openTabImgBtn');
const zoomModal = document.getElementById('zoomModal');
const zoomImg = document.getElementById('zoomImg');

let currentWsUrl = 'ws://127.0.0.1:5055/ws';
let currentPreviewUrl = '';
let zoomScale = 1.0;

function setMsg(text, color = '#64748b') {
    msgEl.textContent = text;
    msgEl.style.color = color;
}

function renderStatus(res) {
    if (!res) return;
    currentWsUrl = res.wsUrl || currentWsUrl;
    wsUrlLbl.textContent = currentWsUrl;

    wsBadge.className = 'badge';
    if (res.wsState === 'connected') {
        wsBadge.classList.add('ok');
        wsBadge.textContent = '● Online :5055';
    } else if (res.wsState === 'connecting') {
        wsBadge.classList.add('wait');
        wsBadge.textContent = '● Đang nối...';
    } else {
        wsBadge.textContent = '● Chưa thấy Server';
    }

    const lms = (res.tabs && res.tabs.lms) || [];
    const gem = (res.tabs && res.tabs.gemini) || [];
    lmsInfo.textContent = lms.length > 0 ? `${lms.length} tab (#${lms[0].chrome_tab_id})` : 'Chưa mở tab LMS';
    lmsInfo.style.color = lms.length > 0 ? '#065f46' : '#dc2626';
    gemInfo.textContent = gem.length > 0 ? `${gem.length} tab (#${gem[0].chrome_tab_id})` : 'Chưa mở Gemini';
    gemInfo.style.color = gem.length > 0 ? '#065f46' : '#dc2626';
}

function refreshStatus() {
    chrome.runtime.sendMessage({ type: 'get_status' }, (res) => {
        if (!chrome.runtime.lastError && res) renderStatus(res);
    });
}

function setZoom(s) {
    zoomScale = Math.max(0.5, Math.min(4.0, s));
    if (Math.abs(zoomScale - 1.0) < 0.05) {
        zoomImg.style.maxWidth = '100%';
        zoomImg.style.width = 'auto';
    } else {
        zoomImg.style.maxWidth = 'none';
        zoomImg.style.width = `${Math.round((zoomImg.naturalWidth || 700) * zoomScale)}px`;
    }
}

function openZoomModal() {
    if (!currentPreviewUrl) return;
    zoomImg.src = currentPreviewUrl;
    setZoom(1.0);
    zoomModal.style.display = 'flex';
}

async function openImageTab() {
    if (!currentPreviewUrl) return;
    try {
        const blob = await (await fetch(currentPreviewUrl)).blob();
        chrome.tabs.create({ url: URL.createObjectURL(blob) });
    } catch (_) {}
}

openSidePanelBtn.addEventListener('click', () => {
    chrome.windows.getCurrent((w) => {
        if (chrome.sidePanel && chrome.sidePanel.open && w && w.id) {
            chrome.sidePanel.open({ windowId: w.id }).catch(() => {
                chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') });
            });
        } else {
            chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') });
        }
    });
});

reconnectBtn.addEventListener('click', () => {
    setMsg('Đang kết nối lại WebSocket...', '#d97706');
    chrome.runtime.sendMessage({ type: 'reconnect' }, () => {
        setTimeout(refreshStatus, 450);
        setMsg('Đã gửi yêu cầu kết nối lại.', '#065f46');
    });
});

openDashBtn.addEventListener('click', () => {
    const dashUrl = currentWsUrl.replace(/^ws/i, 'http').replace(/\/ws$/i, '/');
    chrome.tabs.create({ url: dashUrl });
});

dumpDomBtn.addEventListener('click', () => {
    dumpDomBtn.disabled = true;
    setMsg('Đang quét DOM tab LotusLMS...', '#2563eb');
    chrome.runtime.sendMessage({ type: 'dump_lms_dom' }, (res) => {
        dumpDomBtn.disabled = false;
        if (chrome.runtime.lastError) {
            setMsg('Lỗi: ' + chrome.runtime.lastError.message, '#dc2626');
            return;
        }
        if (res && res.ok) {
            const fname = res.mode === 'edit' ? 'dom_dump_lms_edit.txt' : 'dom_dump_lms.txt';
            setMsg(`✅ Đã lưu ${fname} (${res.lines} dòng)`, '#065f46');
        } else {
            setMsg('❌ ' + ((res && res.error) || 'Không quét được DOM'), '#dc2626');
        }
    });
});

testCapBtn.addEventListener('click', () => {
    const id = (testIdInput.value || '').trim();
    if (!id) {
        setMsg('Vui lòng nhập ID câu hỏi trước!', '#dc2626');
        return;
    }
    testCapBtn.disabled = true;
    previewWrap.style.display = 'none';
    setMsg(`⏳ Đang tìm và chụp ID ${id}...`, '#7c3aed');
    chrome.runtime.sendMessage({ type: 'test_lms_capture', id }, (res) => {
        testCapBtn.disabled = false;
        if (chrome.runtime.lastError) {
            setMsg('Lỗi: ' + chrome.runtime.lastError.message, '#dc2626');
            return;
        }
        if (res && res.ok && res.image) {
            currentPreviewUrl = res.image;
            previewImg.src = res.image;
            previewWrap.style.display = 'block';
            setMsg(`✅ Chụp OK [${res.source}] (${res.width}x${res.height})`, '#065f46');
        } else {
            setMsg('❌ ' + ((res && res.error) || 'Không chụp được câu hỏi'), '#dc2626');
        }
    });
});

previewImg.addEventListener('click', openZoomModal);
zoomBtn.addEventListener('click', openZoomModal);
openTabImgBtn.addEventListener('click', openImageTab);
document.getElementById('zInBtn').addEventListener('click', () => setZoom(zoomScale + 0.35));
document.getElementById('zOutBtn').addEventListener('click', () => setZoom(zoomScale - 0.35));
document.getElementById('zResetBtn').addEventListener('click', () => setZoom(1.0));
document.getElementById('zTabBtn').addEventListener('click', openImageTab);
document.getElementById('zCloseBtn').addEventListener('click', () => { zoomModal.style.display = 'none'; });

refreshStatus();
setInterval(refreshStatus, 2000);
