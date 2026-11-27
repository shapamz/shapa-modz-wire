import os
import re
import secrets
import sqlite3
import string
from datetime import datetime, timedelta, timezone
from threading import Lock, Thread
from typing import Optional, Tuple

from flask import Flask, jsonify, request
import telebot
from telebot import types

# Орта айнымалысы болмаған жағдайда төмендегі резервтік мәндер қолданылады
DEFAULT_BOT_TOKEN = "9013701793:AAFQ0OG-ZRRLMagcmOsmdbcqtECnotYIrbI"
DEFAULT_ADMIN_ID = 8105528880

BOT_TOKEN = (os.getenv("BOT_TOKEN") or DEFAULT_BOT_TOKEN).strip()
ADMIN_ID_RAW = (os.getenv("ADMIN_ID") or str(DEFAULT_ADMIN_ID)).strip()
DB_PATH = os.getenv("KEYS_DB_PATH", "/tmp/shapa_keys.db").strip()
API_HOST = os.getenv("API_HOST", "0.0.0.0").strip()
API_PORT_RAW = os.getenv("PORT", os.getenv("API_PORT", "10000")).strip()

if not BOT_TOKEN:
    raise ValueError("BOT_TOKEN бос болмауы керек.")
if not ADMIN_ID_RAW.isdigit():
    raise ValueError("ADMIN_ID сандық мән болуы керек.")

ADMIN_ID = int(ADMIN_ID_RAW)
API_PORT = int(API_PORT_RAW) if API_PORT_RAW.isdigit() else 10000

bot = telebot.TeleBot(BOT_TOKEN, parse_mode="HTML")
app = Flask(__name__)

DB_LOCK = Lock()
ACTIVE_KEYS_CACHE: dict[str, dict] = {}

KEY_PATTERN = re.compile(r"^SHAPA-[A-Z0-9]{4}-[A-Z0-9]{4}$")

DURATIONS = {
    "1d": ("1 күн", timedelta(days=1)),
    "7d": ("7 күн", timedelta(days=7)),
    "30d": ("1 ай", timedelta(days=30)),
}


def _open_db_connection() -> sqlite3.Connection:
    """SQLite байланысын таймаутпен және WAL режимімен ашады."""
    conn = sqlite3.connect(DB_PATH, timeout=15.0, check_same_thread=False)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
    except Exception:
        pass
    return conn


@app.after_request
def add_cors_headers(response):
    """GitHub Pages сайтынан API-ге сұраныс жіберуге CORS рұқсатын қосады."""
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type"
    response.headers["Access-Control-Allow-Methods"] = "POST, GET, OPTIONS"
    return response


@app.route("/", methods=["GET", "HEAD"])
def index_health():
    """Render Web Service денсаулық тексерісі үшін 200 OK қайтарады."""
    return jsonify({"status": "ok", "service": "shapa-modz-wire"}), 200


@app.route("/api/health", methods=["GET"])
def api_health():
    """Сервер мен базаның тірі екенін тексеру нүктесі."""
    with DB_LOCK:
        try:
            with _open_db_connection() as conn:
                sync_cache_from_db(conn)
        except Exception:
            pass
        total_keys = len(ACTIVE_KEYS_CACHE)
    return jsonify({"ok": True, "db_path": DB_PATH, "cached_keys": total_keys}), 200


@app.route("/api/debug-keys", methods=["GET"])
def api_debug_keys():
    """Базадағы кілттердің тізімін көрсетеді."""
    with DB_LOCK:
        try:
            with _open_db_connection() as conn:
                sync_cache_from_db(conn)
        except Exception:
            pass
        keys_list = sorted(list(ACTIVE_KEYS_CACHE.keys()))
    return jsonify({"count": len(keys_list), "keys": keys_list}), 200


@app.route("/api/verify-key", methods=["POST", "OPTIONS"])
def api_verify_key():
    """Сайттан келген кілтті тексеріп, JSON нәтиже қайтарады."""
    if request.method == "OPTIONS":
        return ("", 204)

    try:
        payload = request.get_json(silent=True) or {}
        key_code = str(payload.get("key", "")).strip().upper()
        ok, message, expires_iso = verify_key_for_client(key_code)
        return (
            jsonify(
                {
                    "valid": ok,
                    "message": message,
                    "expires_at": expires_iso,
                }
            ),
            (200 if ok else 403),
        )
    except Exception:
        return (
            jsonify(
                {
                    "valid": False,
                    "message": "Серверде кілтті тексеру кезінде қате шықты.",
                    "expires_at": None,
                }
            ),
            500,
        )


def start_api_server() -> None:
    """Кілт тексеру API серверін бөлек ағында іске қосады."""
    print(f"[API] Starting key verification server on {API_HOST}:{API_PORT} using DB {DB_PATH}")
    app.run(host=API_HOST, port=API_PORT, debug=False, use_reloader=False)


def now_utc() -> datetime:
    """Ағымдағы UTC уақытын қайтарады."""
    return datetime.now(timezone.utc)


def sync_cache_from_db(conn: sqlite3.Connection) -> None:
    """SQLite базасындағы кілттерді жедел кэшпен синхрондайды."""
    rows = conn.execute(
        "SELECT key_code, duration_label, expires_at, is_revoked FROM keys"
    ).fetchall()
    for code, dur_lbl, exp_iso, revoked in rows:
        ACTIVE_KEYS_CACHE[str(code).upper()] = {
            "duration_label": dur_lbl,
            "expires_at": exp_iso,
            "is_revoked": int(revoked),
        }


def init_db() -> None:
    """Дерекқор кестесін құрады және кэшті жүктейді."""
    db_dir = os.path.dirname(DB_PATH)
    if db_dir:
        os.makedirs(db_dir, exist_ok=True)
    with DB_LOCK:
        with _open_db_connection() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS keys (
                    key_code TEXT PRIMARY KEY,
                    duration_label TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    is_revoked INTEGER NOT NULL DEFAULT 0,
                    bound_session TEXT DEFAULT NULL
                )
                """
            )
            conn.commit()
            sync_cache_from_db(conn)


def generate_unique_key() -> str:
    """Бұрын базада кездеспеген SHAPA-XXXX-XXXX форматындағы кілт жасайды."""
    alphabet = string.ascii_uppercase + string.digits
    with DB_LOCK:
        with _open_db_connection() as conn:
            sync_cache_from_db(conn)
            while True:
                part1 = "".join(secrets.choice(alphabet) for _ in range(4))
                part2 = "".join(secrets.choice(alphabet) for _ in range(4))
                candidate = f"SHAPA-{part1}-{part2}"
                if candidate not in ACTIVE_KEYS_CACHE:
                    return candidate


def create_key_record(duration_key: str) -> Tuple[str, str, datetime]:
    """Жаңа кілтті базаға мерзімімен бірге сақтайды."""
    label, delta = DURATIONS[duration_key]
    created = now_utc()
    expires = created + delta
    key_code = generate_unique_key()

    with DB_LOCK:
        with _open_db_connection() as conn:
            conn.execute(
                """
                INSERT INTO keys (key_code, duration_label, created_at, expires_at, is_revoked)
                VALUES (?, ?, ?, ?, 0)
                """,
                (key_code, label, created.isoformat(), expires.isoformat()),
            )
            conn.commit()
            sync_cache_from_db(conn)

    return key_code, label, expires


def format_remaining(expires_at: datetime) -> str:
    """Қалған уақытты күн мен сағатқа бөліп шығарады."""
    diff = expires_at - now_utc()
    total_seconds = int(diff.total_seconds())
    if total_seconds <= 0:
        return "0 күн 0 сағат (мерзімі аяқталған)"
    days = total_seconds // 86400
    hours = (total_seconds % 86400) // 3600
    minutes = (total_seconds % 3600) // 60
    return f"{days} күн {hours} сағат {minutes} мин"


def get_key_record(normalized_key: str) -> Optional[dict]:
    """Кілтті алдымен SQLite базасынан, табылмаса процестегі кэштен алады."""
    with DB_LOCK:
        try:
            with _open_db_connection() as conn:
                row = conn.execute(
                    """
                    SELECT duration_label, expires_at, is_revoked
                    FROM keys
                    WHERE key_code = ?
                    """,
                    (normalized_key,),
                ).fetchone()
                if row is not None:
                    rec = {
                        "duration_label": row[0],
                        "expires_at": row[1],
                        "is_revoked": int(row[2]),
                    }
                    ACTIVE_KEYS_CACHE[normalized_key] = rec
                    return rec
        except Exception:
            pass
        return ACTIVE_KEYS_CACHE.get(normalized_key)


def verify_key_for_client(key_code: str) -> Tuple[bool, str, Optional[str]]:
    """Сайт/софт сұранысы үшін кілтті тексереді."""
    normalized = key_code.strip().upper()
    if not KEY_PATTERN.match(normalized):
        return False, "Кілт форматы қате. Мысалы: SHAPA-A1B2-C3D4", None

    rec = get_key_record(normalized)
    if rec is None:
        return False, "Бұл кілт базада жоқ (жарамсыз).", None

    duration_label = rec["duration_label"]
    expires_iso = rec["expires_at"]
    is_revoked = rec["is_revoked"]

    if is_revoked:
        return False, "Бұл кілт өшірілген немесе жойылған.", None

    expires_dt = datetime.fromisoformat(expires_iso)
    if now_utc() >= expires_dt:
        return False, f"Кілттің мерзімі біткен ({duration_label}).", None

    rem_text = format_remaining(expires_dt)
    return True, f"Кілт белсенді ({duration_label}). Қалғаны: {rem_text}", expires_dt.isoformat()


def check_key_status(key_code: str) -> Tuple[bool, str]:
    """Кілттің бар-жоғын, жойылмағанын және мерзімін тексереді."""
    normalized = key_code.strip().upper()
    if not KEY_PATTERN.match(normalized):
        return False, "Кілт форматы қате. Мысалы: <code>SHAPA-A1B2-C3D4</code>"

    rec = get_key_record(normalized)
    if rec is None:
        return False, f"<code>{normalized}</code> кілті базадан табылмады."

    duration_label = rec["duration_label"]
    expires_iso = rec["expires_at"]
    is_revoked = rec["is_revoked"]

    if is_revoked:
        return False, f"<code>{normalized}</code> кілті жойылған (белсенді емес)."

    expires_dt = datetime.fromisoformat(expires_iso)
    if now_utc() >= expires_dt:
        return (
            False,
            f"<code>{normalized}</code> кілтінің мерзімі аяқталған ({duration_label}).",
        )

    rem_text = format_remaining(expires_dt)
    exp_str = expires_dt.strftime("%Y-%m-%d %H:%M UTC")
    return (
        True,
        f"<b>Кілт белсенді:</b> <code>{normalized}</code>\n"
        f"<b>Тариф:</b> {duration_label}\n"
        f"<b>Қалған уақыт:</b> {rem_text}\n"
        f"<b>Біту уақыты:</b> {exp_str}",
    )


def revoke_key(key_code: str) -> Tuple[bool, str]:
    """Кілтті жояды."""
    normalized = key_code.strip().upper()
    if not KEY_PATTERN.match(normalized):
        return False, "Кілт форматы қате."

    with DB_LOCK:
        with _open_db_connection() as conn:
            cur = conn.execute(
                "UPDATE keys SET is_revoked = 1 WHERE key_code = ?",
                (normalized,),
            )
            conn.commit()
            sync_cache_from_db(conn)
            if cur.rowcount == 0 and normalized not in ACTIVE_KEYS_CACHE:
                return False, f"<code>{normalized}</code> кілті табылмады."
            if normalized in ACTIVE_KEYS_CACHE:
                ACTIVE_KEYS_CACHE[normalized]["is_revoked"] = 1

    return True, f"<code>{normalized}</code> кілті жойылды — енді ол жұмыс істемейді."


def main_menu_keyboard() -> types.ReplyKeyboardMarkup:
    """Басты басқару пернетақтасы."""
    kb = types.ReplyKeyboardMarkup(resize_keyboard=True)
    kb.row(types.KeyboardButton("Key"))
    kb.row(types.KeyboardButton("Тексеру"), types.KeyboardButton("Кілтті жою"))
    return kb


def duration_inline_keyboard() -> types.InlineKeyboardMarkup:
    """Кілт мерзімін таңдау батырмалары."""
    kb = types.InlineKeyboardMarkup()
    kb.add(
        types.InlineKeyboardButton("1 күн", callback_data="gen_key:1d"),
        types.InlineKeyboardButton("7 күн", callback_data="gen_key:7d"),
        types.InlineKeyboardButton("1 ай", callback_data="gen_key:30d"),
    )
    return kb


def is_admin(message_or_call) -> bool:
    """Тек белгіленген ADMIN_ID иесін өткізеді."""
    user_id = (
        message_or_call.from_user.id
        if hasattr(message_or_call, "from_user")
        else None
    )
    return user_id == ADMIN_ID


pending_action: dict[int, Optional[str]] = {ADMIN_ID: None}


@bot.message_handler(commands=["start"])
def handle_start(message: types.Message) -> None:
    if not is_admin(message):
        return
    pending_action[ADMIN_ID] = None
    bot.send_message(
        message.chat.id,
        "Админ панелі дайын. Төмендегі батырмаларды қолдан:",
        reply_markup=main_menu_keyboard(),
    )


@bot.message_handler(func=lambda m: is_admin(m) and m.text == "Key")
def handle_key_button(message: types.Message) -> None:
    pending_action[ADMIN_ID] = None
    bot.send_message(
        message.chat.id,
        "Кілттің мерзімін таңда:",
        reply_markup=duration_inline_keyboard(),
    )


@bot.message_handler(func=lambda m: is_admin(m) and m.text == "Тексеру")
def handle_check_button(message: types.Message) -> None:
    pending_action[ADMIN_ID] = "check"
    bot.send_message(
        message.chat.id,
        "Тексеру үшін кілтті жібер (мысалы: <code>SHAPA-1234-ABCD</code>):",
    )


@bot.message_handler(func=lambda m: is_admin(m) and m.text == "Кілтті жою")
def handle_revoke_button(message: types.Message) -> None:
    pending_action[ADMIN_ID] = "revoke"
    bot.send_message(
        message.chat.id,
        "Жою үшін кілтті жібер (мысалы: <code>SHAPA-1234-ABCD</code>):",
    )


@bot.callback_query_handler(func=lambda c: c.data and c.data.startswith("gen_key:"))
def handle_duration_callback(call: types.CallbackQuery) -> None:
    if not is_admin(call):
        bot.answer_callback_query(call.id)
        return

    _, dur_key = call.data.split(":", 1)
    if dur_key not in DURATIONS:
        bot.answer_callback_query(call.id, "Қате таңдау")
        return

    try:
        key_code, label, expires = create_key_record(dur_key)
        exp_str = expires.strftime("%Y-%m-%d %H:%M UTC")
        bot.answer_callback_query(call.id, "Кілт жасалды")
        bot.send_message(
            call.message.chat.id,
            f"<b>Жаңа кілт дайын:</b>\n"
            f"<code>{key_code}</code>\n"
            f"<b>Мерзімі:</b> {label}\n"
            f"<b>Біту уақыты:</b> {exp_str}",
        )
    except Exception:
        bot.answer_callback_query(call.id, "Қате шықты")
        bot.send_message(call.message.chat.id, "Кілтті жасау кезінде қате пайда болды.")


@bot.message_handler(func=lambda m: is_admin(m) and bool(m.text))
def handle_admin_text(message: types.Message) -> None:
    action = pending_action.get(ADMIN_ID)
    text_val = message.text.strip()

    if action == "check":
        pending_action[ADMIN_ID] = None
        _, info = check_key_status(text_val)
        bot.send_message(message.chat.id, info)
    elif action == "revoke":
        pending_action[ADMIN_ID] = None
        _, info = revoke_key(text_val)
        bot.send_message(message.chat.id, info)
    else:
        bot.send_message(
            message.chat.id,
            "Әрекетті таңда: <b>Key</b>, <b>Тексеру</b> немесе <b>Кілтті жою</b>.",
            reply_markup=main_menu_keyboard(),
        )


def run_bot() -> None:
    init_db()
    api_thread = Thread(target=start_api_server, daemon=True)
    api_thread.start()
    print("[BOT] Starting Telegram polling loop...")
    bot.infinity_polling(skip_pending=True)


if __name__ == "__main__":
    run_bot()
