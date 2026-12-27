import base64
from collections import deque
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
import ctypes
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
import re
import shutil
import smtplib
import socket
import struct
import subprocess
import tempfile
import threading
import time
import unicodedata
import uuid
from urllib.parse import parse_qs, urlparse

import fitz
from PIL import Image, ImageChops
import requests
from requests.adapters import HTTPAdapter

PORT = 5055
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
HISTORY_DIR = os.path.join(BASE_DIR, "history")
LEGACY_HISTORY_DIR = os.path.abspath(os.path.join(BASE_DIR, "..", "Auto_Edit_Tool", "history"))
GRADE_NUMBERS = (6, 7, 8, 9, 10, 11, 12)


def ensure_grade_history_dirs(base_dir=HISTORY_DIR):
    os.makedirs(base_dir, exist_ok=True)
    for g in GRADE_NUMBERS:
        os.makedirs(os.path.join(base_dir, f"Lớp {g}", "Done"), exist_ok=True)


def normalize_grade_folder(grade_value):
    if grade_value is None:
        return None
    m = re.search(r"\b(6|7|8|9|10|11|12)\b", str(grade_value))
    if not m:
        return None
    return f"Lớp {int(m.group(1))}"


ensure_grade_history_dirs(HISTORY_DIR)

def _load_local_config():
    cfg_path = os.path.join(BASE_DIR, "config.local.json")
    if os.path.exists(cfg_path):
        try:
            with open(cfg_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return {}


_LOCAL_CFG = _load_local_config()
DISCORD_WEBHOOK_URL = os.environ.get("MEP_DISCORD_WEBHOOK_URL") or str(
    _LOCAL_CFG.get("discord_webhook_url", "")
).strip()
GMAIL_USER = os.environ.get("MEP_GMAIL_USER") or str(
    _LOCAL_CFG.get("gmail_user", "")
).strip()
GMAIL_APP_PASSWORD = os.environ.get("MEP_GMAIL_APP_PASSWORD") or str(
    _LOCAL_CFG.get("gmail_app_password", "")
).strip()

STOP_FLAG = False


def prevent_sleep():
    """Ngăn Windows tự động chuyển sang Sleep khi batch đang chạy."""
    try:
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001)
    except Exception:
        pass


def allow_sleep():
    """Cho phép Windows ngủ lại bình thường sau khi chạy xong."""
    try:
        ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
    except Exception:
        pass


def is_internet_connected():
    try:
        socket.create_connection(("8.8.8.8", 53), timeout=2)
        return True
    except OSError:
        return False


# ==========================================
# REALTIME LOG BUFFER
# ==========================================
_log_buffer = []
_log_id_counter = 0
_log_lock = threading.Lock()
MAX_LOGS = 500


def log(msg, level="INFO"):
    global _log_id_counter
    ts = time.strftime("%H:%M:%S")
    print(f"[{ts}] [{level}] {msg}")
    with _log_lock:
        _log_id_counter += 1
        _log_buffer.append(
            {"id": _log_id_counter, "time": ts, "level": level, "message": str(msg)}
        )
        if len(_log_buffer) > MAX_LOGS:
            _log_buffer.pop(0)


# ==========================================
# DISCORD & GMAIL NOTIFICATIONS
# ==========================================
def send_discord(content):
    if not DISCORD_WEBHOOK_URL:
        return
    if len(content) > 1950:
        content = content[:1900] + "\n...[BI CAT BOT]..."
    try:
        requests.post(DISCORD_WEBHOOK_URL, json={"content": content}, timeout=5)
    except Exception:
        pass


def send_gmail_notification(subject, body):
    if not GMAIL_USER or not GMAIL_APP_PASSWORD:
        log("Chưa cấu hình Gmail! Bỏ qua gửi email.", "WARN")
        return False
    try:
        msg = MIMEMultipart()
        msg["From"] = GMAIL_USER
        msg["To"] = GMAIL_USER
        msg["Subject"] = subject
        msg.attach(MIMEText(body, "plain", "utf-8"))

        server = smtplib.SMTP("smtp.gmail.com", 587, timeout=15)
        server.starttls()
        server.login(GMAIL_USER, GMAIL_APP_PASSWORD)
        server.send_message(msg)
        server.quit()
        log(f"Đã gửi email thông báo tới {GMAIL_USER}", "OK")
        return True
    except Exception as e:
        log(f"Lỗi gửi email: {e}", "ERROR")
        return False


# ==========================================
# HISTORY & IMAGE BACKUP MANAGEMENT
# ==========================================
_history_lock = threading.Lock()
current_history_file = None
current_backup_dir = None
current_batch_start_time = 0.0
current_failed_items = []
id_stt_map = {}
history_finalized = False


def format_duration(seconds):
    hours = int(seconds // 3600)
    minutes = int((seconds % 3600) // 60)
    secs = int(seconds % 60)
    parts = []
    if hours > 0:
        parts.append(f"{hours} giờ")
    if minutes > 0 or hours > 0:
        parts.append(f"{minutes} phút")
    parts.append(f"{secs} giây")
    return " ".join(parts)


def create_history_file(total_ids, custom_filename=None, is_reedit=False, grade=None):
    global current_history_file, current_backup_dir, current_batch_start_time
    global current_failed_items, id_stt_map, history_finalized
    with _history_lock:
        current_batch_start_time = time.time()
        current_failed_items = []
        id_stt_map = {}
        history_finalized = False

        if custom_filename and custom_filename.strip():
            filename = os.path.basename(custom_filename.strip())
            if not filename.endswith(".txt"):
                filename += ".txt"
        else:
            filename = f"{time.strftime('%d-%m-%Y_%Hh%Mm%Ss')}.txt"

        grade_folder = normalize_grade_folder(grade)
        if grade_folder:
            target_dir = os.path.join(HISTORY_DIR, grade_folder)
            os.makedirs(os.path.join(target_dir, "Done"), exist_ok=True)
        else:
            target_dir = HISTORY_DIR
            os.makedirs(target_dir, exist_ok=True)

        filepath = os.path.join(target_dir, filename)
        current_history_file = filepath

        if not is_reedit:
            base_name = os.path.splitext(filename)[0]
            current_backup_dir = os.path.join(target_dir, f"{base_name}_backups")
            os.makedirs(current_backup_dir, exist_ok=True)
            log(f"Đã khởi tạo thư mục backup ảnh: {current_backup_dir}", "INFO")
        else:
            current_backup_dir = None
            log("Chế độ ReEdit: dùng ảnh từ thư mục backup chỉ định.", "INFO")

        with open(filepath, "w", encoding="utf-8") as f:
            f.write("=" * 30 + "\n")
            f.write(f"PHIẾU MATHEDITPLUS - {time.strftime('%d/%m/%Y %H:%M:%S')}\n")
            if grade_folder:
                f.write(f"Khối lớp: {grade_folder}\n")
            f.write(f"Phiếu gồm {total_ids} ID\n")
            f.write("=" * 30 + "\n\n")

        log(f"Đã tạo file history: {filepath}", "INFO")
        return filepath


def _resolve_backup_folder(backup_folder):
    if not backup_folder or not backup_folder.strip():
        return None
    name = backup_folder.strip()
    names = [name] if name.endswith("_backups") else [name, f"{name}_backups"]
    search_roots = [HISTORY_DIR]
    for g in GRADE_NUMBERS:
        search_roots.append(os.path.join(HISTORY_DIR, f"Lớp {g}"))
        search_roots.append(os.path.join(HISTORY_DIR, f"Lớp {g}", "Done"))
    search_roots.append(os.path.join(HISTORY_DIR, "Done"))
    search_roots.append(os.path.join(HISTORY_DIR, "Chua_phan_loai"))
    if os.path.isdir(LEGACY_HISTORY_DIR):
        search_roots.append(LEGACY_HISTORY_DIR)
        for g in GRADE_NUMBERS:
            search_roots.append(os.path.join(LEGACY_HISTORY_DIR, f"Lớp {g}"))
            search_roots.append(os.path.join(LEGACY_HISTORY_DIR, f"Lớp {g}", "Done"))
        search_roots.append(os.path.join(LEGACY_HISTORY_DIR, "Done"))
    for root in search_roots:
        for nm in names:
            path = os.path.join(root, nm)
            if os.path.isdir(path):
                return path
    return None


def _score_history_match(filepath, file_size=None, preview=""):
    score = 0
    try:
        if preview:
            with open(filepath, "r", encoding="utf-8", errors="ignore") as f:
                head = f.read(max(400, len(preview) + 50)).replace("\r", "")
            norm_prev = preview.replace("\r", "")
            if head.startswith(norm_prev[:200]):
                score += 100
            elif norm_prev[:120] and norm_prev[:120] in head:
                score += 60
        if file_size is not None:
            actual_size = os.path.getsize(filepath)
            if actual_size == int(file_size):
                score += 40
            elif abs(actual_size - int(file_size)) <= 512:
                score += 15
    except Exception:
        pass
    return score


def move_history_file_to_done(filename, file_size=None, preview="", grade_hint=None):
    with _history_lock:
        ensure_grade_history_dirs(HISTORY_DIR)
        clean_name = os.path.basename(str(filename or "").strip())
        if not clean_name:
            return {"status": "error", "message": "Thiếu tên file history."}
        if not clean_name.lower().endswith(".txt"):
            clean_name += ".txt"

        hint_folder = normalize_grade_folder(grade_hint)
        active_dirs = []
        if hint_folder:
            active_dirs.append(os.path.join(HISTORY_DIR, hint_folder))
        for g in GRADE_NUMBERS:
            d = os.path.join(HISTORY_DIR, f"Lớp {g}")
            if d not in active_dirs:
                active_dirs.append(d)
        active_dirs.append(HISTORY_DIR)
        active_dirs.append(os.path.join(HISTORY_DIR, "Chua_phan_loai"))

        matches = []
        for d in active_dirs:
            cand = os.path.join(d, clean_name)
            if os.path.isfile(cand):
                matches.append(cand)

        if not matches:
            # Kiểm tra xem file đã nằm sẵn trong thư mục Done chưa
            done_dirs = [os.path.join(HISTORY_DIR, f"Lớp {g}", "Done") for g in GRADE_NUMBERS]
            done_dirs.append(os.path.join(HISTORY_DIR, "Done"))
            for dd in done_dirs:
                cand = os.path.join(dd, clean_name)
                if os.path.isfile(cand):
                    rel_dir = os.path.relpath(dd, HISTORY_DIR).replace("\\", "/")
                    return {
                        "status": "already_done",
                        "message": f"File '{clean_name}' đã nằm sẵn trong {rel_dir}.",
                        "dest_dir": rel_dir,
                        "new_filename": clean_name,
                    }
            return {
                "status": "error",
                "message": f"Không tìm thấy '{clean_name}' trong các thư mục history/Lớp 6..12 của MathEditPlus.",
            }

        if len(matches) == 1:
            src_file = matches[0]
        else:
            matches.sort(key=lambda p: _score_history_match(p, file_size, preview), reverse=True)
            src_file = matches[0]

        src_dir = os.path.dirname(src_file)
        if os.path.abspath(src_dir) == os.path.abspath(HISTORY_DIR) and hint_folder:
            done_dir = os.path.join(HISTORY_DIR, hint_folder, "Done")
        else:
            done_dir = os.path.join(src_dir, "Done")
        os.makedirs(done_dir, exist_ok=True)

        stem, ext = os.path.splitext(clean_name)
        src_backup = os.path.join(src_dir, f"{stem}_backups")
        has_backup = os.path.isdir(src_backup)

        candidate_stem = stem
        suffix = 1
        while os.path.exists(os.path.join(done_dir, f"{candidate_stem}{ext}")) or (
            has_backup and os.path.exists(os.path.join(done_dir, f"{candidate_stem}_backups"))
        ):
            candidate_stem = f"{stem}{suffix}"
            suffix += 1

        new_filename = f"{candidate_stem}{ext}"
        dst_file = os.path.join(done_dir, new_filename)
        shutil.move(src_file, dst_file)

        moved_backup = False
        backup_dest_rel = ""
        if has_backup:
            dst_backup = os.path.join(done_dir, f"{candidate_stem}_backups")
            shutil.move(src_backup, dst_backup)
            moved_backup = True
            backup_dest_rel = os.path.relpath(dst_backup, HISTORY_DIR).replace("\\", "/")

        rel_src = os.path.relpath(src_file, HISTORY_DIR).replace("\\", "/")
        rel_dst = os.path.relpath(dst_file, HISTORY_DIR).replace("\\", "/")
        rel_done_dir = os.path.relpath(done_dir, HISTORY_DIR).replace("\\", "/")
        log(f"📦 Đã chuyển history sang Done: {rel_src} -> {rel_dst}" + (" (+ backup)" if moved_backup else ""), "OK")
        return {
            "status": "success",
            "source": rel_src,
            "dest": rel_dst,
            "dest_dir": rel_done_dir,
            "new_filename": new_filename,
            "renamed": candidate_stem != stem,
            "moved_backup": moved_backup,
            "backup_dest": backup_dest_rel,
        }


def _resolve_history_path_token(token):
    if not token or not isinstance(token, str):
        return None
    if ":" not in token:
        return None
    prefix, rel = token.split(":", 1)
    prefix = prefix.strip().lower()
    rel = rel.strip().replace("\\", "/").lstrip("/")
    if not rel:
        return None
    if prefix == "mep":
        base_dir = HISTORY_DIR
    elif prefix == "legacy":
        base_dir = LEGACY_HISTORY_DIR
    else:
        return None
    if not os.path.isdir(base_dir):
        return None
    real_base = os.path.realpath(base_dir)
    real_target = os.path.realpath(os.path.join(real_base, *rel.split("/")))
    if not real_target.startswith(real_base + os.sep):
        return None
    if os.path.isfile(real_target):
        return real_target
    return None


def _make_history_path_token(filepath):
    real_target = os.path.realpath(filepath)
    real_mep = os.path.realpath(HISTORY_DIR)
    if real_target.startswith(real_mep + os.sep):
        rel = os.path.relpath(real_target, real_mep).replace("\\", "/")
        return f"mep:{rel}", rel
    if os.path.isdir(LEGACY_HISTORY_DIR):
        real_leg = os.path.realpath(LEGACY_HISTORY_DIR)
        if real_target.startswith(real_leg + os.sep):
            rel = os.path.relpath(real_target, real_leg).replace("\\", "/")
            return f"legacy:{rel}", f"Auto_Edit_Tool/history/{rel}"
    return "", os.path.basename(filepath)


def save_history_file_content(
    filename,
    content,
    original_size=None,
    original_preview="",
    grade_hint=None,
    resolved_path=None,
):
    with _history_lock:
        if not isinstance(content, str):
            return {"status": "error", "message": "Nội dung lưu không hợp lệ."}
        ensure_grade_history_dirs(HISTORY_DIR)
        clean_name = os.path.basename(str(filename or "").strip())
        if not clean_name:
            return {"status": "error", "message": "Thiếu tên file history."}
        if not clean_name.lower().endswith(".txt"):
            clean_name += ".txt"

        target_path = _resolve_history_path_token(resolved_path)

        if not target_path:
            hint_folder = normalize_grade_folder(grade_hint)
            search_dirs = []
            if hint_folder:
                search_dirs.append(os.path.join(HISTORY_DIR, hint_folder))
                search_dirs.append(os.path.join(HISTORY_DIR, hint_folder, "Done"))
            for g in GRADE_NUMBERS:
                search_dirs.append(os.path.join(HISTORY_DIR, f"Lớp {g}"))
                search_dirs.append(os.path.join(HISTORY_DIR, f"Lớp {g}", "Done"))
            search_dirs.append(HISTORY_DIR)
            search_dirs.append(os.path.join(HISTORY_DIR, "Done"))
            search_dirs.append(os.path.join(HISTORY_DIR, "Chua_phan_loai"))
            if os.path.isdir(LEGACY_HISTORY_DIR):
                if hint_folder:
                    search_dirs.append(os.path.join(LEGACY_HISTORY_DIR, hint_folder))
                    search_dirs.append(os.path.join(LEGACY_HISTORY_DIR, hint_folder, "Done"))
                for g in GRADE_NUMBERS:
                    search_dirs.append(os.path.join(LEGACY_HISTORY_DIR, f"Lớp {g}"))
                    search_dirs.append(os.path.join(LEGACY_HISTORY_DIR, f"Lớp {g}", "Done"))
                search_dirs.append(LEGACY_HISTORY_DIR)
                search_dirs.append(os.path.join(LEGACY_HISTORY_DIR, "Done"))

            matches = []
            seen = set()
            for d in search_dirs:
                cand = os.path.join(d, clean_name)
                norm = os.path.normcase(os.path.abspath(cand))
                if norm in seen:
                    continue
                seen.add(norm)
                if os.path.isfile(cand):
                    matches.append(cand)

            if not matches:
                return {
                    "status": "not_found",
                    "message": f"Không tìm thấy '{clean_name}' trong các thư mục history.",
                }
            if len(matches) == 1:
                target_path = matches[0]
            else:
                matches.sort(
                    key=lambda p: _score_history_match(p, original_size, original_preview),
                    reverse=True,
                )
                target_path = matches[0]

        tmp_path = None
        try:
            target_dir = os.path.dirname(target_path)
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                newline="\n",
                dir=target_dir,
                delete=False,
                suffix=".tmp",
            ) as tmp_f:
                tmp_path = tmp_f.name
                tmp_f.write(content)
                tmp_f.flush()
            os.replace(tmp_path, target_path)
            tmp_path = None
        except Exception as e:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except Exception:
                    pass
            return {"status": "error", "message": f"Lỗi ghi file '{clean_name}': {e}"}

        token, display_path = _make_history_path_token(target_path)
        new_size = os.path.getsize(target_path)
        log(f"💾 Đã lưu chỉnh sửa history: {display_path} ({new_size} bytes)", "OK")
        return {
            "status": "success",
            "path": display_path,
            "resolved_path": token,
            "new_size": new_size,
        }


def find_backup_image_data_url(backup_folder, question_id):
    folder_path = _resolve_backup_folder(backup_folder)
    if not folder_path or not question_id:
        return None
    try:
        matched = None
        for fname in os.listdir(folder_path):
            if fname.lower().endswith(".png") and str(question_id) in fname:
                matched = os.path.join(folder_path, fname)
                break
        if not matched:
            return None
        with open(matched, "rb") as f:
            raw = f.read()
        b64 = base64.b64encode(raw).decode("ascii")
        log(f"📸 [ReEdit] Nạp ảnh backup {os.path.basename(matched)} từ đĩa", "OK")
        return f"data:image/png;base64,{b64}"
    except Exception as e:
        log(f"Lỗi đọc ảnh backup cho ID {question_id}: {e}", "WARN")
        return None


def save_backup_image(stt, question_id, img_data_url):
    if not question_id or not img_data_url:
        return
    try:
        if (stt is None or str(stt).strip() == "") and question_id in id_stt_map:
            stt = id_stt_map[question_id]
        target_dir = current_backup_dir
        if not target_dir:
            target_dir = os.path.join(HISTORY_DIR, "default_backups")
            os.makedirs(target_dir, exist_ok=True)
        stt_prefix = f"{stt}_" if stt is not None and str(stt).strip() != "" else ""
        filepath = os.path.join(target_dir, f"{stt_prefix}{question_id}.png")
        clean_b64 = img_data_url.split(",", 1)[1] if "," in img_data_url else img_data_url
        raw_bytes = base64.b64decode(clean_b64)
        img = Image.open(io.BytesIO(raw_bytes))
        img.save(filepath, "PNG")
        log(f"📸 Đã lưu ảnh backup: {os.path.basename(filepath)}", "OK")
    except Exception as e:
        log(f"Không thể lưu ảnh backup cho ID {question_id}: {e}", "WARN")


def append_history_entry(stt, question_id, status, content):
    global current_failed_items
    with _history_lock:
        if not current_history_file:
            return
        is_success = "thành công" in str(status).lower()
        clean_status = "Thành công" if is_success else "Thất bại"

        if is_success:
            current_failed_items = [item for item in current_failed_items if item.get("id") != question_id]
        else:
            if not any(item.get("id") == question_id for item in current_failed_items):
                current_failed_items.append({"stt": stt, "id": question_id, "status": status})

        with open(current_history_file, "a", encoding="utf-8") as f:
            f.write(f"- STT: {stt}\n")
            f.write(f"- ID: {question_id}\n")
            f.write(f"- Trạng thái: {clean_status}\n")
            f.write(f"- Nội dung: {content}\n\n")
            f.write("-" * 50 + "\n\n")

        log(f"Đã ghi history: STT {stt} - {question_id} - {clean_status}", "INFO")


def finalize_history(success_count, total_count, unfinished_ids=None):
    global history_finalized
    with _history_lock:
        if not current_history_file or history_finalized:
            return
        history_finalized = True

        total_secs = time.time() - current_batch_start_time if current_batch_start_time > 0 else 0
        duration_str = format_duration(total_secs)

        final_unfinished = []
        if unfinished_ids and isinstance(unfinished_ids, list):
            final_unfinished = [str(x).strip() for x in unfinished_ids if str(x).strip()]
        elif current_failed_items:
            final_unfinished = [item["id"] for item in current_failed_items]

        with open(current_history_file, "a", encoding="utf-8") as f:
            f.write("\n" + "=" * 30 + "\n")
            f.write(f"KẾT QUẢ: {success_count}/{total_count}\n")
            f.write(f"Tổng thời gian: {duration_str}\n")
            f.write(f"Hoàn thành lúc: {time.strftime('%d/%m/%Y %H:%M:%S')}\n")
            f.write("=" * 30 + "\n")
            f.write("DANH SÁCH CÁC CÂU CHƯA THÀNH CÔNG (ĐỂ BIÊN TẬP LẠI):\n")
            if not final_unfinished:
                f.write("Không có câu nào chưa thành công.\n")
            else:
                for uid in final_unfinished:
                    f.write(f"{uid}\n")
            f.write("=" * 30 + "\n")

        log(f"Đã hoàn tất file history: {success_count}/{total_count}", "OK")


# ==========================================
# TIKZ / LATEX COMPILER -> PNG DATA URL
# ==========================================
_tikz_cache = {}
_tikz_cache_lock = threading.Lock()
_tikz_inflight = {}
_tikz_inflight_lock = threading.Lock()
MAX_TIKZ_CACHE = 400

_TIKZ_HTTP = requests.Session()
_tikz_adapter = HTTPAdapter(pool_connections=8, pool_maxsize=8)
_TIKZ_HTTP.mount("https://", _tikz_adapter)
_TIKZ_HTTP.mount("http://", _tikz_adapter)


def _find_local_tex_binary(cmd_name):
    found = shutil.which(cmd_name)
    if found:
        return found
    win_candidates = [
        os.path.expandvars(r"%LOCALAPPDATA%\Programs\MiKTeX\miktex\bin\x64"),
        r"C:\Program Files\MiKTeX\miktex\bin\x64",
        r"C:\texlive\2025\bin\windows",
        r"C:\texlive\2024\bin\windows",
        r"C:\texlive\2023\bin\windows",
    ]
    for folder in win_candidates:
        exe = os.path.join(folder, f"{cmd_name}.exe")
        if os.path.isfile(exe):
            return exe
    return None


_LOCAL_TEX_BIN = {
    "pdflatex": _find_local_tex_binary("pdflatex"),
    "xelatex": _find_local_tex_binary("xelatex"),
}


def _strip_latex_fences(raw_code):
    if not raw_code:
        return ""
    text = raw_code.replace("\r\n", "\n").replace("\r", "\n").strip()
    m = re.match(r"^```(?:latex|tex|tikz)?\s*\n([\s\S]*?)\n?```\s*$", text, re.IGNORECASE)
    if m:
        text = m.group(1).strip()
    return text


def prepare_tikz_document(raw_code):
    code = _strip_latex_fences(raw_code)
    if not code:
        raise ValueError("Mã LaTeX/TikZ trống.")

    if re.search(r"\\documentclass\b", code):
        is_xe = bool(
            re.search(
                r"\\usepackage(?:\[[^\]]*\])?\{fontspec\}|\\(?:setmainfont|setsansfont|setmonofont|usepackage(?:\[[^\]]*\])?\{xeCJK\})\b",
                code,
            )
        )
        compiler = "xelatex" if is_xe else "pdflatex"
        is_standalone = bool(re.search(r"\\documentclass(?:\[[^\]]*\])?\{standalone\}", code))
        if not is_standalone and "\\pagestyle" not in code and "\\begin{document}" in code:
            code = code.replace("\\begin{document}", "\\pagestyle{empty}\n\\begin{document}", 1)
        if re.search(r"\\usepackage(?:\[[^\]]*\])?\{babel\}", code) and "tikz" in code and "usetikzlibrary{babel}" not in code:
            if "\\begin{document}" in code:
                code = code.replace("\\begin{document}", "\\usetikzlibrary{babel}\n\\begin{document}", 1)
        return code, compiler

    user_preamble_lines = []
    body = code
    doc_match = re.search(r"([\s\S]*?)\\begin\{document\}([\s\S]*?)\\end\{document\}", code)
    if doc_match:
        preamble_part = doc_match.group(1)
        body = doc_match.group(2).strip()
        user_preamble_lines = [ln.strip() for ln in preamble_part.split("\n") if ln.strip()]
    else:
        lines = code.split("\n")
        body_start = 0
        preamble_cmd_re = re.compile(
            r"^\s*(?:\\usepackage|\\usetikzlibrary|\\pgfplotsset|\\tikzset|\\definecolor|\\tkzSetUp|\\pgfdeclarelayer|\\pgfsetlayers|%|$)"
        )
        for idx, ln in enumerate(lines):
            if preamble_cmd_re.match(ln):
                if ln.strip() and not ln.strip().startswith("%"):
                    user_preamble_lines.append(ln.strip())
                body_start = idx + 1
            else:
                break
        if user_preamble_lines and body_start < len(lines):
            body = "\n".join(lines[body_start:]).strip()

    need_pgfplots = bool(re.search(r"\\begin\{(?:axis|semilogxaxis|semilogyaxis|loglogaxis)\}|\\addplot\b|\\pgfplotsset\b", code))
    need_tkz_tab = bool(re.search(r"\\tkzTab", code))
    need_tkz_euclide = bool(re.search(r"\\tkz(?!Tab)[A-Z]", code))

    auto_pkgs = ["tikz"]
    if need_pgfplots:
        auto_pkgs.append("pgfplots")
    if need_tkz_tab:
        auto_pkgs.append("tkz-tab")
    if need_tkz_euclide:
        auto_pkgs.append("tkz-euclide")

    base_pkgs = {
        "inputenc",
        "fontenc",
        "tikz",
        "amsmath",
        "amssymb",
        "amsfonts",
        "xcolor",
    } | set(auto_pkgs)

    filtered_preamble = []
    has_babel = False
    for ln in user_preamble_lines:
        pkg_m = re.match(r"^\\usepackage(?:\[[^\]]*\])?\{([^}]+)\}", ln)
        if pkg_m:
            pkgs = [p.strip() for p in pkg_m.group(1).split(",") if p.strip()]
            remaining = [p for p in pkgs if p not in base_pkgs]
            if "babel" in pkgs:
                has_babel = True
            if not remaining:
                continue
            if len(remaining) != len(pkgs):
                opt_m = re.match(r"^\\usepackage(\[[^\]]*\])?", ln)
                opt = opt_m.group(1) if opt_m and opt_m.group(1) else ""
                ln = f"\\usepackage{opt}{{{','.join(remaining)}}}"
        filtered_preamble.append(ln)

    libs = ["arrows", "arrows.meta", "calc", "angles", "quotes"]
    if re.search(r"name path|intersections", code):
        libs.append("intersections")
    if re.search(r"\bpattern\b", code):
        libs.extend(["patterns", "patterns.meta"])
    if re.search(r"\b(?:above|below|left|right)\s+of=|positioning\b", code):
        libs.append("positioning")
    if re.search(r"\bdecoration|decorate\b", code):
        libs.extend(["decorations.markings", "decorations.pathreplacing"])
    if re.search(r"\b(?:ellipse|diamond|regular polygon|trapezium|cylinder|star|shape=)\b", code):
        libs.extend(["shapes", "shapes.geometric"])
    if re.search(r"\b(?:3d|canvas is|xyz)\b", code):
        libs.append("3d")
    if has_babel:
        libs.append("babel")

    body_no_comments = re.sub(r"(?<!\\)%.*", "", body)
    outside_tikz = re.sub(r"\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}", "", body_no_comments).strip()
    has_tikzpicture = bool(re.search(r"\\begin\{tikzpicture\}", body))
    doc_opts = "tikz,border=6pt" if (has_tikzpicture and not outside_tikz) else "border=6pt"

    pgfplots_line = "\\pgfplotsset{compat=1.18}\n" if need_pgfplots else ""
    extra_preamble = ("\n".join(filtered_preamble) + "\n") if filtered_preamble else ""
    full_tex = (
        f"\\documentclass[{doc_opts}]{{standalone}}\n"
        "\\usepackage[utf8]{inputenc}\n"
        "\\usepackage[T5]{fontenc}\n"
        "\\usepackage{amsmath,amssymb,amsfonts}\n"
        f"\\usepackage{{{','.join(auto_pkgs)}}}\n"
        f"{pgfplots_line}"
        f"\\usetikzlibrary{{{','.join(dict.fromkeys(libs))}}}\n"
        f"{extra_preamble}"
        "\\begin{document}\n"
        f"{body}\n"
        "\\end{document}\n"
    )
    return full_tex, "pdflatex"


def pdf_bytes_to_png_data_url(pdf_bytes, dpi=220, padding=10):
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        cropped_pages = []
        for page in doc:
            pix = page.get_pixmap(dpi=dpi, alpha=False)
            im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            bg = Image.new("RGB", im.size, (255, 255, 255))
            diff = ImageChops.difference(im, bg)
            bbox = diff.getbbox()
            if bbox:
                cropped_pages.append(im.crop(bbox))

        if not cropped_pages:
            return None

        if len(cropped_pages) == 1:
            fg = cropped_pages[0]
            canvas = Image.new("RGB", (fg.width + padding * 2, fg.height + padding * 2), (255, 255, 255))
            canvas.paste(fg, (padding, padding))
        else:
            gap = 14
            max_w = max(p.width for p in cropped_pages)
            total_h = sum(p.height for p in cropped_pages) + gap * (len(cropped_pages) - 1)
            canvas = Image.new("RGB", (max_w + padding * 2, total_h + padding * 2), (255, 255, 255))
            y = padding
            for p in cropped_pages:
                canvas.paste(p, (padding + (max_w - p.width) // 2, y))
                y += p.height + gap

        buf = io.BytesIO()
        canvas.save(buf, format="PNG", optimize=True)
        b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return f"data:image/png;base64,{b64}", canvas.width, canvas.height
    finally:
        doc.close()


def _extract_latex_error(log_text):
    if not log_text:
        return "Lỗi biên dịch LaTeX không xác định."
    lines = log_text.splitlines()
    err_lines = []
    for i, ln in enumerate(lines):
        if ln.startswith("! "):
            err_lines.append(ln)
            for j in range(i + 1, min(i + 4, len(lines))):
                if lines[j].strip():
                    err_lines.append(lines[j])
            if len(err_lines) >= 6:
                break
    if err_lines:
        return "\n".join(err_lines)
    return "\n".join(lines[-10:]).strip() or "Biên dịch LaTeX thất bại."


def _compile_local_pdf(full_tex, compiler):
    bin_path = _LOCAL_TEX_BIN.get(compiler)
    if not bin_path:
        return None, None, None
    tmp_dir = tempfile.mkdtemp(prefix="mep_tex_")
    try:
        tex_file = os.path.join(tmp_dir, "doc.tex")
        with open(tex_file, "w", encoding="utf-8") as f:
            f.write(full_tex)
        proc = subprocess.run(
            [bin_path, "-interaction=nonstopmode", "-halt-on-error", "-output-directory", tmp_dir, tex_file],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        pdf_file = os.path.join(tmp_dir, "doc.pdf")
        if proc.returncode == 0 and os.path.isfile(pdf_file):
            with open(pdf_file, "rb") as pf:
                return pf.read(), f"local-{compiler}", None
        return None, f"local-{compiler}", _extract_latex_error((proc.stdout or "") + "\n" + (proc.stderr or ""))
    except Exception as e:
        return None, f"local-{compiler}", f"local-{compiler}: {e}"
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def _fetch_pdf_ytotech(full_tex, compiler):
    try:
        r = _TIKZ_HTTP.post(
            "https://latex.ytotech.com/builds/sync",
            json={"compiler": compiler, "resources": [{"main": True, "content": full_tex}]},
            timeout=18,
        )
        if r.status_code in (200, 201) and r.content.startswith(b"%PDF"):
            return r.content, "ytotech", None
        return None, "ytotech", f"ytotech HTTP {r.status_code}: {r.text[:250]}"
    except Exception as e:
        return None, "ytotech", f"ytotech: {e}"


def _fetch_pdf_texlive(full_tex, compiler):
    try:
        r2 = _TIKZ_HTTP.post(
            "https://texlive.net/cgi-bin/latexcgi",
            files={
                "filecontents[]": ("document.tex", full_tex),
                "filename[]": (None, "document.tex"),
                "engine": (None, compiler),
                "return": (None, "pdf"),
            },
            timeout=20,
        )
        ct = (r2.headers.get("content-type") or "").lower()
        if r2.status_code == 200 and ("pdf" in ct or r2.content.startswith(b"%PDF")):
            return r2.content, "texlive.net", None
        return None, "texlive.net", _extract_latex_error(r2.text)
    except Exception as e:
        return None, "texlive.net", f"texlive.net: {e}"


def _race_remote_tikz_pdf(full_tex, compiler):
    pool = ThreadPoolExecutor(max_workers=2)
    futs = [
        pool.submit(_fetch_pdf_ytotech, full_tex, compiler),
        pool.submit(_fetch_pdf_texlive, full_tex, compiler),
    ]
    pending = set(futs)
    errors = []
    try:
        while pending:
            done, pending = wait(pending, return_when=FIRST_COMPLETED)
            for fut in done:
                pdf_bytes, eng, err = fut.result()
                if pdf_bytes:
                    pool.shutdown(wait=False, cancel_futures=True)
                    return pdf_bytes, eng, None
                if err:
                    errors.append(f"[{eng}] {err}")
        return None, None, " | ".join(errors) or "Không thể biên dịch mã LaTeX/TikZ."
    finally:
        pool.shutdown(wait=False, cancel_futures=True)


def is_no_image_tikz(code):
    if not code or not isinstance(code, str):
        return False
    normalized = (
        "".join(
            ch
            for ch in unicodedata.normalize("NFD", code)
            if unicodedata.category(ch) != "Mn"
        )
        .replace("đ", "d")
        .replace("Đ", "D")
    )
    return bool(re.search(r"khong\s+co\s+hinh", normalized, re.IGNORECASE))


def compile_tikz_to_png_base64(raw_code, dpi=220):
    clean_code = _strip_latex_fences(raw_code)
    if not clean_code:
        return {"status": "error", "message": "Mã LaTeX/TikZ trống."}

    cache_key = hashlib.sha256(f"{dpi}:{clean_code}".encode("utf-8")).hexdigest()
    with _tikz_cache_lock:
        if cache_key in _tikz_cache:
            cached = dict(_tikz_cache[cache_key])
            cached["cached"] = True
            return cached

    is_leader = False
    with _tikz_inflight_lock:
        holder = _tikz_inflight.get(cache_key)
        if holder is None:
            holder = {"event": threading.Event(), "result": None}
            _tikz_inflight[cache_key] = holder
            is_leader = True

    if not is_leader:
        holder["event"].wait(timeout=30)
        if holder["result"]:
            return dict(holder["result"])

    t0 = time.time()
    try:
        full_tex, compiler = prepare_tikz_document(clean_code)
        pdf_bytes, engine, err = _compile_local_pdf(full_tex, compiler)
        if not pdf_bytes:
            pdf_bytes, engine, err = _race_remote_tikz_pdf(full_tex, compiler)
        if not pdf_bytes:
            out = {"status": "error", "message": err or "Không thể biên dịch mã LaTeX/TikZ."}
            if is_leader:
                holder["result"] = out
            return out

        rendered = pdf_bytes_to_png_data_url(pdf_bytes, dpi=dpi)
        if not rendered:
            out = {"status": "error", "message": "PDF trả về bị trắng."}
            if is_leader:
                holder["result"] = out
            return out

        data_url, w, h = rendered
        elapsed_ms = int((time.time() - t0) * 1000)
        res = {
            "status": "success",
            "image": data_url,
            "width": w,
            "height": h,
            "engine": engine,
            "elapsed_ms": elapsed_ms,
        }
        with _tikz_cache_lock:
            if len(_tikz_cache) >= MAX_TIKZ_CACHE:
                _tikz_cache.pop(next(iter(_tikz_cache)))
            _tikz_cache[cache_key] = dict(res)
        if is_leader:
            holder["result"] = dict(res)
        return res
    except Exception as e:
        out = {"status": "error", "message": str(e)}
        if is_leader:
            holder["result"] = out
        return out
    finally:
        if is_leader:
            with _tikz_inflight_lock:
                holder["event"].set()
                _tikz_inflight.pop(cache_key, None)


# ==========================================
# WORKER HUB (DOM WORKERS: LMS + MULTI-TAB GEMINI)
# ==========================================
class WorkerHub:
    """Quản lý kết nối long-poll và Chrome Extension WebSocket theo từng tab_id."""

    STALE_SECONDS = 25.0

    def __init__(self):
        self._lock = threading.Lock()
        self._workers = {}
        self._jobs = {}
        self._lms_exec_lock = threading.Lock()
        self._ext_conn = None

    def set_ext_connection(self, conn_id, send_fn):
        with self._lock:
            self._ext_conn = {"id": conn_id, "send": send_fn, "last_seen": time.time()}
        log("Chrome Extension đã kết nối WebSocket (:5055/ws)", "OK")

    def clear_ext_connection(self, conn_id):
        with self._lock:
            if self._ext_conn and self._ext_conn.get("id") == conn_id:
                self._ext_conn = None
                dead_ext = [tid for tid, w in self._workers.items() if w.get("is_ext")]
                for tid in dead_ext:
                    self._workers.pop(tid, None)
                log("Chrome Extension đã ngắt kết nối WebSocket", "WARN")

    def touch_ext_connection(self, conn_id):
        with self._lock:
            if self._ext_conn and self._ext_conn.get("id") == conn_id:
                now = time.time()
                self._ext_conn["last_seen"] = now
                for w in self._workers.values():
                    if w.get("is_ext"):
                        w["last_seen"] = now

    def sync_ext_tabs(self, conn_id, lms_tabs, gemini_tabs):
        now = time.time()
        with self._lock:
            if not self._ext_conn or self._ext_conn.get("id") != conn_id:
                return
            self._ext_conn["last_seen"] = now
            desired = {}
            for idx, t in enumerate(lms_tabs or [], 1):
                cid = int(t.get("chrome_tab_id"))
                tid = f"ext_lms_{cid}"
                desired[tid] = ("lms", idx, cid, t.get("url", ""), t.get("title", ""))
            for idx, t in enumerate(gemini_tabs or [], 1):
                cid = int(t.get("chrome_tab_id"))
                tid = f"ext_gem_{cid}"
                desired[tid] = ("gemini", idx, cid, t.get("url", ""), t.get("title", ""))

            for tid in [k for k, w in self._workers.items() if w.get("is_ext") and k not in desired]:
                self._workers.pop(tid, None)

            for tid, (role, slot_idx, cid, url, title) in desired.items():
                w = self._workers.get(tid)
                if not w:
                    cond = threading.Condition(self._lock)
                    w = {
                        "tab_id": tid,
                        "role": role,
                        "slot": slot_idx,
                        "chrome_tab_id": cid,
                        "is_ext": True,
                        "state": "idle",
                        "status_text": "Extension sẵn sàng",
                        "current_id": "",
                        "url": url,
                        "title": title,
                        "last_seen": now,
                        "poll_gen": 0,
                        "queue": deque(),
                        "cond": cond,
                    }
                    self._workers[tid] = w
                    log(f"Extension phát hiện {role.upper()} #{slot_idx} (tab {cid})", "OK")
                else:
                    w["slot"] = slot_idx
                    w["url"] = url
                    w["title"] = title
                    w["last_seen"] = now

    def _prune_stale_locked(self):
        now = time.time()
        dead = [
            tid
            for tid, w in self._workers.items()
            if (now - w["last_seen"] > self.STALE_SECONDS) and len(w["queue"]) == 0
        ]
        for tid in dead:
            self._workers.pop(tid, None)

    def _next_slot_locked(self, role):
        used = {w["slot"] for w in self._workers.values() if w["role"] == role}
        n = 1
        while n in used:
            n += 1
        return n

    def poll(self, role, tab_id, state="idle", status_text="", current_id="", url="", timeout=12.0):
        timeout = max(0.5, min(float(timeout), 18.0))
        with self._lock:
            self._prune_stale_locked()
            w = self._workers.get(tab_id)
            if not w:
                cond = threading.Condition(self._lock)
                w = {
                    "tab_id": tab_id,
                    "role": role,
                    "slot": 1 if role == "lms" else self._next_slot_locked(role),
                    "state": state or "idle",
                    "status_text": status_text or "Sẵn sàng",
                    "current_id": current_id or "",
                    "url": url or "",
                    "last_seen": time.time(),
                    "poll_gen": 1,
                    "queue": deque(),
                    "cond": cond,
                }
                self._workers[tab_id] = w
                log(f"Worker kết nối: {role.upper()} Slot #{w['slot']} ({tab_id[:8]})", "OK")
            else:
                w["role"] = role
                if state:
                    w["state"] = state
                if status_text:
                    w["status_text"] = status_text
                w["current_id"] = current_id or ""
                if url:
                    w["url"] = url
                w["last_seen"] = time.time()
                w["poll_gen"] = w.get("poll_gen", 0) + 1
                w["cond"].notify_all()

            my_gen = w["poll_gen"]
            deadline = time.time() + timeout
            while len(w["queue"]) == 0 and w["poll_gen"] == my_gen:
                remaining = deadline - time.time()
                if remaining <= 0:
                    break
                w["cond"].wait(timeout=remaining)

            w["last_seen"] = time.time()
            if w["poll_gen"] != my_gen:
                return None, w["slot"]
            cmd = w["queue"].popleft() if len(w["queue"]) > 0 else None
            return cmd, w["slot"]

    def requeue_front(self, tab_id, cmd):
        if not cmd:
            return
        with self._lock:
            w = self._workers.get(tab_id)
            if w:
                w["queue"].appendleft(cmd)
                w["cond"].notify_all()

    def heartbeat(self, tab_id, state=None, status_text=None, current_id=None):
        with self._lock:
            w = self._workers.get(tab_id)
            if not w:
                return False
            w["last_seen"] = time.time()
            if state is not None:
                w["state"] = state
            if status_text is not None:
                w["status_text"] = status_text
            if current_id is not None:
                w["current_id"] = current_id
            return True

    def complete_job(self, tab_id, session_id, ok=True, data=None, error=None):
        with self._lock:
            w = self._workers.get(tab_id)
            if w:
                w["last_seen"] = time.time()
                w["state"] = "idle"
                w["current_id"] = ""
                w["status_text"] = "Sẵn sàng" if ok else f"Lỗi gần nhất: {error or 'unknown'}"

            job = self._jobs.get(session_id)
            if job:
                job["result"] = {"ok": bool(ok), "data": data or {}, "error": error or ""}
                job["event"].set()
                return True
            return False

    def abort_all(self):
        ext_send = None
        with self._lock:
            for w in self._workers.values():
                if w["role"] == "gemini" and w["state"] == "busy":
                    if w.get("is_ext") and self._ext_conn:
                        ext_send = self._ext_conn.get("send")
                    else:
                        w["queue"].append({"session": "abort", "action": "abort", "payload": {}})
                        w["cond"].notify_all()
            for job in self._jobs.values():
                job["result"] = {"ok": False, "data": {}, "error": "Đã bị dừng khẩn cấp bởi người dùng!"}
                job["event"].set()
        if ext_send:
            try:
                ext_send({"type": "abort"})
            except Exception:
                pass

    def get_status_snapshot(self):
        with self._lock:
            self._prune_stale_locked()
            now = time.time()
            lms_list = []
            gemini_list = []
            for w in sorted(self._workers.values(), key=lambda x: (0 if x.get("is_ext") else 1, x["slot"], -x["last_seen"])):
                item = {
                    "tab_id": w["tab_id"],
                    "role": w["role"],
                    "slot": w["slot"],
                    "state": w["state"],
                    "status_text": w["status_text"],
                    "current_id": w["current_id"],
                    "age_sec": round(now - w["last_seen"], 1),
                    "url": w["url"],
                    "is_ext": bool(w.get("is_ext", False)),
                }
                if w["role"] == "lms":
                    lms_list.append(item)
                elif w["role"] == "gemini":
                    gemini_list.append(item)
            ext_alive = bool(self._ext_conn and (now - self._ext_conn.get("last_seen", 0) < 35.0))
            return {"lms": lms_list, "gemini": gemini_list, "ext_connected": ext_alive, "stop_flag": STOP_FLAG}

    def run_command(self, role, action, payload=None, target_tab_id=None, timeout=180.0, use_lms_mutex=False):
        lock_ctx = self._lms_exec_lock if (role == "lms" and use_lms_mutex) else None
        if lock_ctx:
            with lock_ctx:
                return self._run_command_inner(role, action, payload, target_tab_id, timeout)
        return self._run_command_inner(role, action, payload, target_tab_id, timeout)

    def _run_command_inner(self, role, action, payload, target_tab_id, timeout):
        session_id = uuid.uuid4().hex
        evt = threading.Event()
        ext_dispatch = None

        with self._lock:
            self._prune_stale_locked()
            target = None
            if target_tab_id:
                cand = self._workers.get(target_tab_id)
                if cand and cand["role"] == role:
                    target = cand
            else:
                candidates = [w for w in self._workers.values() if w["role"] == role]
                idle_cands = [w for w in candidates if w["state"] == "idle"]
                pool = idle_cands if idle_cands else candidates
                if pool:
                    pool.sort(key=lambda x: (0 if x.get("is_ext") else 1, x["slot"], -x["last_seen"]))
                    target = pool[0]

            if not target:
                raise RuntimeError(f"Chưa thấy tab {role.upper()} nào đang kết nối tới server (cổng {PORT})!")

            chosen_tab_id = target["tab_id"]
            self._jobs[session_id] = {"event": evt, "result": None, "tab_id": chosen_tab_id}
            target["state"] = "busy"
            target["status_text"] = f"Đang chạy: {action}"
            if target.get("is_ext"):
                if not self._ext_conn:
                    self._jobs.pop(session_id, None)
                    target["state"] = "idle"
                    raise RuntimeError("Chrome Extension vừa mất kết nối WebSocket với server!")
                ext_dispatch = (
                    self._ext_conn["send"],
                    {
                        "type": "command",
                        "session": session_id,
                        "tab_id": chosen_tab_id,
                        "chrome_tab_id": target.get("chrome_tab_id"),
                        "role": role,
                        "action": action,
                        "payload": payload or {},
                    },
                )
            else:
                target["queue"].append({"session": session_id, "action": action, "payload": payload or {}})
                target["cond"].notify_all()

        if ext_dispatch:
            send_fn, msg_obj = ext_dispatch
            try:
                send_fn(msg_obj)
            except Exception as ex:
                with self._lock:
                    self._jobs.pop(session_id, None)
                    w = self._workers.get(chosen_tab_id)
                    if w:
                        w["state"] = "idle"
                raise RuntimeError(f"Lỗi gửi lệnh tới Chrome Extension: {ex}")

        deadline = time.time() + float(timeout)
        try:
            while not evt.is_set():
                if STOP_FLAG:
                    raise RuntimeError("Đã bị dừng bởi người dùng!")
                if time.time() >= deadline:
                    raise TimeoutError(f"Timeout {int(timeout)}s khi chờ {role.upper()} xử lý '{action}'")
                evt.wait(0.25)

            with self._lock:
                res = self._jobs.get(session_id, {}).get("result")

            if not res or not res.get("ok"):
                err = (res or {}).get("error") or f"Worker {role.upper()} trả về lỗi không xác định"
                raise RuntimeError(err)
            return res.get("data", {})
        finally:
            with self._lock:
                self._jobs.pop(session_id, None)
                w = self._workers.get(chosen_tab_id)
                if w and w["state"] == "busy" and len(w["queue"]) == 0:
                    w["state"] = "idle"
                    w["current_id"] = ""


HUB = WorkerHub()


def _ws_recv_exact(sock, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            return None
        buf.extend(chunk)
    return bytes(buf)


def _ws_read_frame(sock):
    hdr = _ws_recv_exact(sock, 2)
    if not hdr:
        return None
    b1, b2 = hdr[0], hdr[1]
    fin = (b1 & 0x80) != 0
    opcode = b1 & 0x0F
    masked = (b2 & 0x80) != 0
    length = b2 & 0x7F
    if length == 126:
        ext = _ws_recv_exact(sock, 2)
        if not ext:
            return None
        length = struct.unpack("!H", ext)[0]
    elif length == 127:
        ext = _ws_recv_exact(sock, 8)
        if not ext:
            return None
        length = struct.unpack("!Q", ext)[0]
    mask_key = _ws_recv_exact(sock, 4) if masked else None
    if masked and not mask_key:
        return None
    payload = _ws_recv_exact(sock, length) if length > 0 else b""
    if payload is None:
        return None
    if masked and length > 0:
        payload = bytes(payload[i] ^ mask_key[i & 3] for i in range(length))
    return fin, opcode, payload


def _ws_send_frame(sock, send_lock, opcode, data_bytes):
    n = len(data_bytes)
    header = bytearray([0x80 | (opcode & 0x0F)])
    if n < 126:
        header.append(n)
    elif n <= 0xFFFF:
        header.append(126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", n))
    frame = bytes(header) + data_bytes
    with send_lock:
        sock.sendall(frame)


_latest_parsed_lock = threading.Lock()
_latest_parsed = {"seq": 0, "id": "", "raw_output": "", "tikz_image": "", "time": ""}


class MathEditPlusHandler(BaseHTTPRequestHandler):
    def _send_cors_headers(self, content_type="application/json; charset=utf-8"):
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Requested-With")
        self.send_header("Cache-Control", "no-store")
        if content_type:
            self.send_header("Content-Type", content_type)
        self.end_headers()

    def _read_json(self):
        length = int(self.headers.get("Content-Length", 0) or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _write_json(self, obj):
        self._send_cors_headers("application/json; charset=utf-8")
        self.wfile.write(json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def do_OPTIONS(self):
        self._send_cors_headers(None)

    def _handle_websocket(self):
        key = (self.headers.get("Sec-WebSocket-Key") or "").strip()
        if not key:
            self.send_response(400)
            self.end_headers()
            return
        accept = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
        ).decode("ascii")
        resp = (
            "HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
        ).encode("ascii")
        self.wfile.write(resp)
        self.wfile.flush()
        self.close_connection = True

        sock = self.connection
        sock.settimeout(15.0)
        send_lock = threading.Lock()
        conn_id = uuid.uuid4().hex

        def send_json(obj):
            _ws_send_frame(sock, send_lock, 0x1, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

        HUB.set_ext_connection(conn_id, send_json)
        frag_buf = bytearray()
        frag_opcode = 0x1
        last_rx = time.time()
        try:
            while True:
                try:
                    frame = _ws_read_frame(sock)
                except socket.timeout:
                    if time.time() - last_rx > 35.0:
                        _ws_send_frame(sock, send_lock, 0x9, b"hb")
                    if time.time() - last_rx > 55.0:
                        break
                    continue
                if frame is None:
                    break
                last_rx = time.time()
                fin, opcode, payload = frame
                if opcode == 0x8:
                    try:
                        _ws_send_frame(sock, send_lock, 0x8, b"")
                    except Exception:
                        pass
                    break
                if opcode == 0x9:
                    _ws_send_frame(sock, send_lock, 0xA, payload)
                    continue
                if opcode == 0xA:
                    HUB.touch_ext_connection(conn_id)
                    continue
                if opcode in (0x1, 0x2):
                    frag_opcode = opcode
                    frag_buf.clear()
                    frag_buf.extend(payload)
                elif opcode == 0x0:
                    frag_buf.extend(payload)
                else:
                    continue

                if not fin:
                    continue
                if frag_opcode != 0x1:
                    frag_buf.clear()
                    continue

                raw_txt = bytes(frag_buf).decode("utf-8", errors="replace")
                frag_buf.clear()
                try:
                    msg = json.loads(raw_txt)
                except Exception:
                    continue

                mtype = msg.get("type")
                if mtype == "ping":
                    HUB.touch_ext_connection(conn_id)
                    send_json({
                        "type": "pong",
                        "stop_flag": STOP_FLAG,
                        "discord_webhook_url": DISCORD_WEBHOOK_URL,
                    })
                elif mtype == "tabs_sync":
                    HUB.sync_ext_tabs(conn_id, msg.get("lms", []), msg.get("gemini", []))
                elif mtype == "heartbeat":
                    HUB.heartbeat(
                        msg.get("tab_id", ""),
                        state=msg.get("state"),
                        status_text=msg.get("status_text"),
                        current_id=msg.get("current_id"),
                    )
                elif mtype == "log":
                    role = str(msg.get("role") or "EXT").upper()
                    text = str(msg.get("message") or "").strip()
                    lvl = str(msg.get("level") or "INFO").upper()
                    if text:
                        log(f"[{role}] {text}", lvl)
                elif mtype == "done":
                    HUB.complete_job(
                        tab_id=msg.get("tab_id", ""),
                        session_id=msg.get("session", ""),
                        ok=msg.get("ok", False),
                        data=msg.get("data", {}),
                        error=msg.get("error", ""),
                    )
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            HUB.clear_ext_connection(conn_id)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/ws" and "websocket" in (self.headers.get("Upgrade") or "").lower():
            self._handle_websocket()
            return

        if path in ("/", "/dashboard.html", "/index.html"):
            dash_path = os.path.join(BASE_DIR, "dashboard.html")
            if not os.path.exists(dash_path):
                self.send_response(404)
                self.end_headers()
                return
            with open(dash_path, "rb") as f:
                data = f.read()
            self._send_cors_headers("text/html; charset=utf-8")
            self.wfile.write(data)
            return

        if path in ("/data_processor", "/data_processor.html"):
            dp_path = os.path.join(BASE_DIR, "data_processor.html")
            if not os.path.exists(dp_path):
                self.send_response(404)
                self.end_headers()
                return
            with open(dp_path, "rb") as f:
                data = f.read()
            self._send_cors_headers("text/html; charset=utf-8")
            self.wfile.write(data)
            return

        if path == "/workers/status":
            self._write_json(HUB.get_status_snapshot())
            return

        if path == "/latest_parsed":
            with _latest_parsed_lock:
                self._write_json(dict(_latest_parsed))
            return

        if path.startswith("/logs"):
            params = parse_qs(parsed.query)
            try:
                after_id = int(params.get("after", [0])[0])
            except Exception:
                after_id = 0
            with _log_lock:
                new_logs = [entry for entry in _log_buffer if entry["id"] > after_id]
            self._write_json({"logs": new_logs})
            return

        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        global STOP_FLAG
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/stop":
            STOP_FLAG = True
            HUB.abort_all()
            log("Đã nhận lệnh DỪNG KHẨN CẤP!", "WARN")
            self._write_json({"status": "success", "message": "Đã dừng tất cả tiến trình."})
            return

        if path == "/worker/poll":
            cmd = None
            tab_id = ""
            try:
                data = self._read_json()
                role = (data.get("role") or "unknown").lower()
                tab_id = data.get("tab_id") or ""
                if not tab_id or role not in ("lms", "gemini"):
                    self._write_json({"error": "Thiếu role/tab_id"})
                    return
                cmd, slot = HUB.poll(
                    role=role,
                    tab_id=tab_id,
                    state=data.get("state", "idle"),
                    status_text=data.get("status_text", ""),
                    current_id=data.get("current_id", ""),
                    url=data.get("url", ""),
                    timeout=data.get("timeout", 6.0),
                )
                self._write_json({"command": cmd, "slot": slot, "stop_flag": STOP_FLAG})
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                if cmd and tab_id:
                    HUB.requeue_front(tab_id, cmd)
                return
            except Exception as e:
                try:
                    self._write_json({"error": str(e)})
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
            return

        if path == "/worker/log":
            try:
                data = self._read_json()
                role = str(data.get("role") or "WORKER").upper()
                msg = str(data.get("message") or "").strip()
                lvl = str(data.get("level") or "INFO").upper()
                if msg:
                    log(f"[{role}] {msg}", lvl)
                self._write_json({"status": "success"})
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/worker/heartbeat":
            try:
                data = self._read_json()
                HUB.heartbeat(
                    data.get("tab_id", ""),
                    state=data.get("state"),
                    status_text=data.get("status_text"),
                    current_id=data.get("current_id"),
                )
                self._write_json({"status": "success", "stop_flag": STOP_FLAG})
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/worker/done":
            try:
                data = self._read_json()
                ok_found = HUB.complete_job(
                    tab_id=data.get("tab_id", ""),
                    session_id=data.get("session", ""),
                    ok=data.get("ok", False),
                    data=data.get("data", {}),
                    error=data.get("error", ""),
                )
                self._write_json({"status": "success", "matched": ok_found})
            except Exception as e:
                log(f"Lỗi /worker/done: {e}", "ERROR")
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/job/lms_capture":
            STOP_FLAG = False
            try:
                data = self._read_json()
                question_id = str(data.get("id", "")).strip()
                stt = data.get("stt", None)
                is_reedit = bool(data.get("is_reedit", False))
                backup_folder = data.get("backup_folder", "")
                if question_id and stt:
                    id_stt_map[question_id] = stt
                if not question_id:
                    self._write_json({"status": "error", "message": "Thiếu ID câu hỏi"})
                    return

                if is_reedit:
                    b64_img = find_backup_image_data_url(backup_folder, question_id)
                    if b64_img:
                        self._write_json({"status": "success", "image": b64_img, "source": "backup"})
                        return
                    log(
                        f"⚠️ Không thấy ảnh backup cho ID {question_id} trong '{backup_folder}', tự chụp lại trực tiếp trên LMS.",
                        "WARN",
                    )

                log(f"LMS: Tìm và chụp DOM câu hỏi ID {question_id}...", "STATUS")
                res = HUB.run_command(
                    role="lms",
                    action="search_and_capture",
                    payload={"id": question_id},
                    timeout=45.0,
                    use_lms_mutex=True,
                )
                img_b64 = res.get("image", "")
                if not img_b64:
                    raise RuntimeError("LMS Worker không trả về dữ liệu ảnh!")
                save_backup_image(stt, question_id, img_b64)
                self._write_json({"status": "success", "image": img_b64, "source": "lms"})
            except Exception as e:
                err_status = "network_error" if not is_internet_connected() else "error"
                log(f"Lỗi /job/lms_capture: {e}", "ERROR")
                self._write_json({"status": err_status, "message": str(e)})
            return

        if path == "/job/gemini_process":
            try:
                data = self._read_json()
                question_id = str(data.get("id", "")).strip()
                tab_id = data.get("tab_id") or None
                image_data_url = data.get("image", "")
                prompt = data.get("prompt", "")
                timeout_sec = float(data.get("timeout_sec", 210.0))

                if not image_data_url or not prompt:
                    self._write_json({"status": "error", "message": "Thiếu ảnh hoặc prompt gửi Gemini"})
                    return

                log(f"Gemini: Đẩy câu {question_id} tới tab {str(tab_id)[:8] if tab_id else 'auto'}...", "STATUS")
                res = HUB.run_command(
                    role="gemini",
                    action="process_question",
                    payload={
                        "question_id": question_id,
                        "image": image_data_url,
                        "prompt": prompt,
                        "timeout_ms": int(timeout_sec * 1000),
                    },
                    target_tab_id=tab_id,
                    timeout=timeout_sec + 15.0,
                )
                output = res.get("output", "")
                if not output or not output.strip():
                    raise RuntimeError("Gemini trả về nội dung rỗng!")
                log(f"Gemini đã xử lý xong câu {question_id} ({len(output)} ký tự).", "OK")
                self._write_json({"status": "success", "output": output})
            except Exception as e:
                err_status = "network_error" if not is_internet_connected() else "error"
                log(f"Lỗi /job/gemini_process ({data.get('id', '?') if 'data' in locals() else '?'}): {e}", "ERROR")
                self._write_json({"status": err_status, "message": str(e)})
            return

        if path == "/job/lms_fill":
            try:
                data = self._read_json()
                question_id = str(data.get("id", "")).strip()
                parsed_data = data.get("parsed_data", {})
                use_open = bool(data.get("use_open_form_if_present", False))
                if (not question_id and not use_open) or not parsed_data:
                    self._write_json({"status": "error", "message": "Thiếu ID hoặc parsed_data để điền LMS"})
                    return

                if isinstance(parsed_data, dict) and (
                    parsed_data.get("tikz_no_image")
                    or is_no_image_tikz(parsed_data.get("tikz_latex"))
                ):
                    parsed_data = dict(parsed_data)
                    parsed_data["tikz_image"] = ""
                    parsed_data["tikz_no_image"] = True
                    log(
                        f"ℹ️ Câu {question_id or '(form đang mở)'} có TikZ 'KHÔNG CÓ HÌNH' — bỏ qua dán ảnh.",
                        "INFO",
                    )

                log(f"LMS: Mở Edit, điền & lưu câu {question_id or '(form đang mở)'} ({parsed_data.get('typeCode', 'N/A')})...", "ACTION")
                res = HUB.run_command(
                    role="lms",
                    action="fill_and_save",
                    payload={"id": question_id, "parsed_data": parsed_data, "use_open_form_if_present": use_open},
                    timeout=60.0,
                    use_lms_mutex=True,
                )
                log(f"✅ LMS đã điền & cập nhật xong câu {question_id}!", "OK")
                self._write_json({"status": "success", "message": res.get("message", "OK")})
            except Exception as e:
                err_status = "network_error" if not is_internet_connected() else "error"
                log(f"Lỗi /job/lms_fill ({question_id if 'question_id' in locals() else '?'}): {e}", "ERROR")
                self._write_json({"status": err_status, "message": str(e)})
            return

        if path == "/render_tikz":
            try:
                data = self._read_json()
                latex_code = data.get("latex", "")
                dpi = max(100, min(int(data.get("dpi", 220)), 400))
                self._write_json(compile_tikz_to_png_base64(latex_code, dpi=dpi))
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/quick_edit":
            try:
                data = self._read_json()
                question_id = str(data.get("id", "")).strip()
                if not question_id:
                    self._write_json({"status": "error", "message": "Thiếu ID câu hỏi"})
                    return
                log(f"LMS Quick Edit câu {question_id}...", "ACTION")
                res = HUB.run_command(
                    role="lms",
                    action="quick_edit",
                    payload={"id": question_id},
                    timeout=45.0,
                    use_lms_mutex=True,
                )
                self._write_json({"status": "success", "message": res.get("message", "Đã mở Edit")})
            except Exception as e:
                log(f"Lỗi /quick_edit: {e}", "ERROR")
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/test_lms_capture":
            STOP_FLAG = False
            try:
                data = self._read_json()
                question_id = str(data.get("id", "")).strip()
                if not question_id:
                    self._write_json({"status": "error", "message": "Thiếu ID câu hỏi"})
                    return
                log(f"[TEST LMS] Tìm kiếm & Chụp DOM ID {question_id}...", "STATUS")
                res = HUB.run_command(
                    role="lms",
                    action="search_and_capture",
                    payload={"id": question_id},
                    timeout=45.0,
                    use_lms_mutex=True,
                )
                img_b64 = res.get("image", "")
                if not img_b64:
                    raise RuntimeError("LMS Worker không trả về ảnh!")
                log(f"[TEST LMS] ✅ Chụp thành công câu {question_id} ({len(img_b64)} ký tự base64)", "OK")
                self._write_json({"status": "success", "image": img_b64, "message": f"Đã tìm và chụp ID {question_id}"})
            except Exception as e:
                log(f"[TEST LMS] Lỗi: {e}", "ERROR")
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/history/save_capture":
            try:
                data = self._read_json()
                question_id = str(data.get("id", "")).strip()
                stt = int(data.get("stt", 0) or 0)
                is_reedit = bool(data.get("is_reedit", False))
                backup_folder = str(data.get("backup_folder", "") or "").strip()
                image_b64 = data.get("image", "")
                if not question_id:
                    self._write_json({"status": "error", "message": "Thiếu ID câu hỏi"})
                    return
                if stt > 0:
                    id_stt_map[question_id] = stt
                if is_reedit:
                    if not backup_folder:
                        self._write_json({"status": "error", "message": "Thiếu tên thư mục backup cho chế độ ReEdit"})
                        return
                    reused = find_backup_image_data_url(backup_folder, question_id)
                    if not reused:
                        self._write_json({"status": "error", "message": f"Không tìm thấy ảnh ReEdit cho ID {question_id} trong {backup_folder}"})
                        return
                    log(f"📸 [ReEdit] Đã nạp ảnh backup câu {question_id} từ {backup_folder}.", "OK")
                    self._write_json({"status": "success", "image": reused, "reused": True})
                    return
                if image_b64:
                    save_backup_image(stt or id_stt_map.get(question_id, 0), question_id, image_b64)
                self._write_json({"status": "success", "image": image_b64})
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/history/move_done":
            try:
                data = self._read_json()
                res = move_history_file_to_done(
                    filename=data.get("filename", ""),
                    file_size=data.get("size"),
                    preview=data.get("preview", ""),
                    grade_hint=data.get("grade_hint", ""),
                )
                self._write_json(res)
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/history/save_content":
            try:
                data = self._read_json()
                res = save_history_file_content(
                    filename=data.get("filename", ""),
                    content=data.get("content"),
                    original_size=data.get("original_size"),
                    original_preview=data.get("original_preview", ""),
                    grade_hint=data.get("grade_hint", ""),
                    resolved_path=data.get("resolved_path", ""),
                )
                self._write_json(res)
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/batch_start":
            STOP_FLAG = False
            try:
                data = self._read_json()
                total_ids = int(data.get("total_ids", 0))
                custom_filename = data.get("custom_filename")
                is_reedit = bool(data.get("is_reedit", False))
                grade = data.get("grade", "")
                gemini_tabs = data.get("gemini_tabs", 1)
                skip_discord = bool(data.get("skip_discord", False))

                filepath = create_history_file(total_ids, custom_filename, is_reedit=is_reedit, grade=grade)
                if not skip_discord:
                    discord_msg = (
                        "**== BAT DAU PHIEN MATHEDITPLUS ==**\n"
                        "```\n"
                        f"Thoi gian : {time.strftime('%d/%m/%Y %H:%M:%S')}\n"
                        f"So luong  : {total_ids} ID\n"
                        f"Khoi lop  : {grade or 'Tu chon'}\n"
                        f"Gemini tab: {gemini_tabs}\n"
                        "```"
                    )
                    send_discord(discord_msg)
                backup_folder_name = os.path.basename(current_backup_dir) if current_backup_dir else data.get("backup_folder", "")
                self._write_json(
                    {
                        "status": "success",
                        "history_file": filepath,
                        "backup_folder": backup_folder_name,
                    }
                )
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/batch_item_start":
            try:
                data = self._read_json()
                stt = data.get("stt", 0)
                question_id = data.get("id", "")
                total = data.get("total", 0)
                slot_label = data.get("slot_label", "")
                skip_discord = bool(data.get("skip_discord", False))
                if question_id and stt:
                    id_stt_map[question_id] = stt
                if not skip_discord:
                    prefix = f" ({slot_label})" if slot_label else ""
                    send_discord(f"**[{stt}/{total}]{prefix} Dang xu li cau {stt} - {question_id}** ({time.strftime('%H:%M:%S')})")
                self._write_json({"status": "success"})
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/batch_log":
            try:
                data = self._read_json()
                stt = data.get("stt", 0)
                question_id = data.get("id", "")
                status = data.get("status", "Không rõ")
                content = data.get("content", "")
                type_code = data.get("type_code", "N/A")
                error_detail = data.get("error_detail", "")
                item_start_time = data.get("start_time", "")
                item_end_time = data.get("end_time", "")
                item_duration = data.get("duration", "")
                skip_discord = bool(data.get("skip_discord", False))

                append_history_entry(stt, question_id, status, content)

                if not skip_discord:
                    type_names = {
                        "TRAC_NGHIEM": "Trac nghiem",
                        "DUNG_SAI": "Dung/Sai",
                        "DIEN_DAPAN": "Dien dap an",
                    }
                    type_display = type_names.get(type_code, type_code)
                    status_line = f"Trang thai : {'Thanh cong' if 'thành công' in status.lower() else 'THAT BAI'}"
                    if error_detail:
                        status_line += f"\nLoi        : {error_detail}"

                    discord_msg = (
                        f"**Cau {stt} - {question_id}**\n"
                        "```\n"
                        f"Loai cau   : {type_display}\n"
                        f"{status_line}\n"
                        f"Bat dau    : {item_start_time}\n"
                        f"Ket thuc   : {item_end_time}\n"
                        f"Thoi gian  : {item_duration}\n"
                        "```"
                    )
                    send_discord(discord_msg)
                self._write_json({"status": "success"})
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/batch_end":
            try:
                data = self._read_json()
                success_count = int(data.get("success_count", 0))
                total_count = int(data.get("total_count", 0))
                reason = data.get("reason", "completed")
                pending_failures = data.get("pending_failures", [])
                unfinished_ids = data.get("unfinished_ids", [])
                skip_discord = bool(data.get("skip_discord", False))

                for pf in pending_failures or []:
                    append_history_entry(pf.get("stt", 0), pf.get("id", ""), "Thất bại", pf.get("content", ""))

                final_unfinished = []
                if unfinished_ids and isinstance(unfinished_ids, list):
                    final_unfinished = [str(x).strip() for x in unfinished_ids if str(x).strip()]
                elif current_failed_items:
                    final_unfinished = [item["id"] for item in current_failed_items]

                finalize_history(success_count, total_count, unfinished_ids=final_unfinished)

                total_secs = time.time() - current_batch_start_time if current_batch_start_time > 0 else 0
                duration_str = format_duration(total_secs)

                if reason == "network_loss":
                    status_text = "🚨 MAT KET NOI INTERNET"
                    subject = f"[MathEditPlus] 🚨 MẤT MẠNG - {success_count}/{total_count} ID - {time.strftime('%d/%m/%Y %H:%M')}"
                    body_head = "Quy trình đã bị HỦY do MẤT MẠNG INTERNET!\n\n"
                elif reason == "stopped":
                    status_text = "⛔ DA DUNG GIUA CHUNG"
                    subject = f"[MathEditPlus] ⛔ ĐÃ DỪNG - {success_count}/{total_count} ID - {time.strftime('%d/%m/%Y %H:%M')}"
                    body_head = "Quy trình đã bị DỪNG giữa chừng!\n\n"
                else:
                    status_text = "🎉 HOAN TAT BIEN TAP"
                    subject = f"[MathEditPlus] 🎉 HOÀN THÀNH - {success_count}/{total_count} ID - {time.strftime('%d/%m/%Y %H:%M')}"
                    body_head = "Quy trình biên tập tự động MathEditPlus đã HOÀN THÀNH!\n\n"

                failed_list_str = "\n".join(final_unfinished) if final_unfinished else "Khong co cau nao chua thanh cong."
                if not skip_discord:
                    discord_msg = (
                        f"**== {status_text} ==**\n"
                        "```\n"
                        f"Ket qua        : {success_count}/{total_count}\n"
                        f"Thanh cong     : {success_count}\n"
                        f"Chua thanh cong: {len(final_unfinished)}\n"
                        f"Thoi gian      : {duration_str}\n"
                        f"Hoan thanh     : {time.strftime('%d/%m/%Y %H:%M:%S')}\n"
                        "```\n"
                        "**Danh sach cau chua thanh cong (de bien tap lai):**\n"
                        f"```\n{failed_list_str}\n```"
                    )
                    send_discord(discord_msg)

                body = (
                    body_head
                    + f"📊 Kết quả: {success_count}/{total_count}\n"
                    + f"✅ Thành công: {success_count}\n"
                    + f"⚠️ Chưa thành công: {len(final_unfinished)}\n"
                    + f"⏱️ Tổng thời gian: {duration_str}\n"
                    + f"⏰ Thời điểm: {time.strftime('%d/%m/%Y %H:%M:%S')}\n"
                    + f"\n📁 File history: {current_history_file}\n"
                )
                if final_unfinished:
                    body += "\n⚠️ DANH SÁCH CÁC CÂU CHƯA THÀNH CÔNG:\n" + "\n".join(f"  - {uid}" for uid in final_unfinished)

                email_sent = send_gmail_notification(subject, body)
                self._write_json(
                    {
                        "status": "success",
                        "message": f"Hoàn tất {success_count}/{total_count}",
                        "email_sent": email_sent,
                        "failed_ids": final_unfinished,
                    }
                )
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/send_emergency_alert":
            try:
                data = self._read_json()
                success_count = data.get("success_count", 0)
                remaining_count = data.get("remaining_count", 0)
                skip_discord = bool(data.get("skip_discord", False))
                log("🚨 XỬ LÝ CẢNH BÁO MẤT KẾT NỐI INTERNET...", "WARN")

                if not skip_discord:
                    discord_msg = (
                        "**🚨 == CẢNH BÁO MẤT KẾT NỐI INTERNET == 🚨**\n"
                        "```\n"
                        "Trang thai : TAM DUNG AN TOAN\n"
                        f"Thanh cong : {success_count} cau\n"
                        f"Con lai    : {remaining_count} cau\n"
                        f"Thoi gian  : {time.strftime('%d/%m/%Y %H:%M:%S')}\n"
                        "```"
                    )
                    send_discord(discord_msg)
                send_gmail_notification(
                    f"[MathEditPlus] 🚨 CẢNH BÁO MẤT MẠNG - {success_count} xong, {remaining_count} còn lại",
                    f"Phát hiện mất kết nối Internet lúc {time.strftime('%d/%m/%Y %H:%M:%S')}.\n"
                    f"Đã xong: {success_count}\nCòn lại: {remaining_count}",
                )
                self._write_json({"status": "success"})
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path == "/latest_parsed":
            try:
                data = self._read_json()
                raw_out = str(data.get("raw_output", "") or "")
                if raw_out.strip():
                    with _latest_parsed_lock:
                        _latest_parsed["seq"] += 1
                        _latest_parsed["id"] = str(data.get("id", "") or "")
                        _latest_parsed["raw_output"] = raw_out
                        _latest_parsed["tikz_image"] = str(data.get("tikz_image", "") or "")
                        _latest_parsed["time"] = time.strftime("%H:%M:%S")
                with _latest_parsed_lock:
                    self._write_json({"status": "success", "seq": _latest_parsed["seq"]})
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        if path in ("/lms/dom-dump", "/gemini/dom-dump"):
            try:
                data = self._read_json()
                if "gemini" in path:
                    fname = "dom_dump_gemini.txt"
                elif data.get("mode") == "edit":
                    fname = "dom_dump_lms_edit.txt"
                else:
                    fname = "dom_dump_lms.txt"
                out_path = os.path.join(BASE_DIR, fname)
                with open(out_path, "w", encoding="utf-8") as f:
                    f.write(data.get("dump", ""))
                log(f"Đã lưu DOM dump -> {out_path}", "OK")
                self._write_json({"status": "success", "path": out_path})
            except Exception as e:
                self._write_json({"status": "error", "message": str(e)})
            return

        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):
        pass


if __name__ == "__main__":
    prevent_sleep()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), MathEditPlusHandler)
    server.daemon_threads = True
    log(f"MathEditPlus Server chạy tại http://127.0.0.1:{PORT}/", "OK")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        allow_sleep()
        server.server_close()
