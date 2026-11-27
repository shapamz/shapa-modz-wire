import sqlite3
import string
from datetime import datetime, timedelta, timezone
from typing import Optional, Tuple

import telebot
from telebot import types

# Токен и ID администратора читаются из переменных окружения
BOT_TOKEN = os.getenv("BOT_TOKEN", "").strip()
ADMIN_ID_RAW = os.getenv("ADMIN_ID", "").strip()
DB_PATH = os.getenv("KEYS_DB_PATH", "shapa_keys.db").strip()

if not BOT_TOKEN:
    raise ValueError("Не задана переменная окружения BOT_TOKEN.")
if not ADMIN_ID_RAW.isdigit():
    raise ValueError("ADMIN_ID должен быть числовым значением.")

ADMIN_ID = int(ADMIN_ID_RAW)
bot = telebot.TeleBot(BOT_TOKEN, parse_mode="HTML")

KEY_PATTERN = re.compile(r"^SHAPA-[A-Z0-9]{4}-[A-Z0-9]{4}$")

DURATIONS = {
    "1d": ("1 день", timedelta(days=1)),
    "7d": ("7 дней", timedelta(days=7)),
    "30d": ("1 месяц", timedelta(days=30)),
}


def now_utc() -> datetime:
    """Возвращает текущее время по UTC."""
    return datetime.now(timezone.utc)


def init_db() -> None:
    """Создаёт таблицу ключей и сроков действия в базе данных."""
    with sqlite3.connect(DB_PATH) as conn:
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


def generate_unique_key() -> str:
    """Генерирует уникальный ключ формата SHAPA-XXXX-XXXX."""
    alphabet = string.ascii_uppercase + string.digits
    with sqlite3.connect(DB_PATH) as conn:
        while True:
            part1 = "".join(secrets.choice(alphabet) for _ in range(4))
            part2 = "".join(secrets.choice(alphabet) for _ in range(4))
            candidate = f"SHAPA-{part1}-{part2}"
            row = conn.execute(
                "SELECT 1 FROM keys WHERE key_code = ?", (candidate,)
            ).fetchone()
            if row is None:
                return candidate


def create_key_record(duration_key: str) -> Tuple[str, str, datetime]:
    """Сохраняет новый ключ со сроком действия в базу."""
    label, delta = DURATIONS[duration_key]
    created = now_utc()
    expires = created + delta
    key_code = generate_unique_key()

    with sqlite3.connect(DB_PATH) as conn:
        conn.execute(
            """
            INSERT INTO keys (key_code, duration_label, created_at, expires_at, is_revoked)
            VALUES (?, ?, ?, ?, 0)
            """,
            (key_code, label, created.isoformat(), expires.isoformat()),
        )
        conn.commit()

    return key_code, label, expires


def format_remaining(expires_at: datetime) -> str:
    """Форматирует оставшееся время в днях и часах."""
    diff = expires_at - now_utc()
    total_seconds = int(diff.total_seconds())
    if total_seconds <= 0:
        return "0 дней 0 часов (срок истёк)"
    days = total_seconds // 86400
    hours = (total_seconds % 86400) // 3600
    minutes = (total_seconds % 3600) // 60
    return f"{days} дн. {hours} ч. {minutes} мин."


def check_key_status(key_code: str) -> Tuple[bool, str]:
    """Проверяет существование, статус отзыва и срок ключа."""
    normalized = key_code.strip().upper()
    if not KEY_PATTERN.match(normalized):
        return False, "Неверный формат ключа. Пример: <code>SHAPA-A1B2-C3D4</code>"

    with sqlite3.connect(DB_PATH) as conn:
        row = conn.execute(
            """
            SELECT duration_label, expires_at, is_revoked
            FROM keys
            WHERE key_code = ?
            """,
            (normalized,),
        ).fetchone()

    if row is None:
        return False, f"Ключ <code>{normalized}</code> не найден в базе."

    duration_label, expires_iso, is_revoked = row
    if is_revoked:
        return False, f"Ключ <code>{normalized}</code> отозван (неактивен)."

    expires_dt = datetime.fromisoformat(expires_iso)
    if now_utc() >= expires_dt:
        return (
            False,
            f"Срок действия ключа <code>{normalized}</code> истёк ({duration_label}).",
        )

    rem_text = format_remaining(expires_dt)
    exp_str = expires_dt.strftime("%Y-%m-%d %H:%M UTC")
    return (
        True,
        f"<b>Ключ активен:</b> <code>{normalized}</code>\n"
        f"<b>Тариф:</b> {duration_label}\n"
        f"<b>Осталось:</b> {rem_text}\n"
        f"<b>Истекает:</b> {exp_str}",
    )


def revoke_key(key_code: str) -> Tuple[bool, str]:
    """Отзывает ключ, после чего он перестаёт действовать."""
    normalized = key_code.strip().upper()
    if not KEY_PATTERN.match(normalized):
        return False, "Неверный формат ключа."

    with sqlite3.connect(DB_PATH) as conn:
        cur = conn.execute(
            "UPDATE keys SET is_revoked = 1 WHERE key_code = ?",
            (normalized,),
        )
        conn.commit()
        if cur.rowcount == 0:
            return False, f"Ключ <code>{normalized}</code> не найден."

    return True, f"Ключ <code>{normalized}</code> удалён/отозван и больше не действует."


def main_menu_keyboard() -> types.ReplyKeyboardMarkup:
    """Клавиатура панели администратора."""
    kb = types.ReplyKeyboardMarkup(resize_keyboard=True)
    kb.row(types.KeyboardButton("Key"))
    kb.row(types.KeyboardButton("Проверить"), types.KeyboardButton("Удалить ключ"))
    return kb


def duration_inline_keyboard() -> types.InlineKeyboardMarkup:
    """Кнопки выбора длительности ключа."""
    kb = types.InlineKeyboardMarkup()
    kb.add(
        types.InlineKeyboardButton("1 день", callback_data="gen_key:1d"),
        types.InlineKeyboardButton("7 дней", callback_data="gen_key:7d"),
        types.InlineKeyboardButton("1 месяц", callback_data="gen_key:30d"),
    )
    return kb


def is_admin(message_or_call) -> bool:
    """Проверяет, что запрос пришёл от администратора."""
    user_id = (
        message_or_call.from_user.id
        if hasattr(message_or_call, "from_user")
        else None
    )
    return user_id == ADMIN_ID


# Ожидаемое следующее действие администратора ("check" или "revoke")
pending_action: dict[int, Optional[str]] = {ADMIN_ID: None}


@bot.message_handler(commands=["start"])
def handle_start(message: types.Message) -> None:
    if not is_admin(message):
        return
    pending_action[ADMIN_ID] = None
    bot.send_message(
        message.chat.id,
        "Панель администратора готова. Выберите действие:",
        reply_markup=main_menu_keyboard(),
    )


@bot.message_handler(func=lambda m: is_admin(m) and m.text == "Key")
def handle_key_button(message: types.Message) -> None:
    pending_action[ADMIN_ID] = None
    bot.send_message(
        message.chat.id,
        "Выберите срок действия ключа:",
        reply_markup=duration_inline_keyboard(),
    )


@bot.message_handler(func=lambda m: is_admin(m) and m.text == "Проверить")
def handle_check_button(message: types.Message) -> None:
    pending_action[ADMIN_ID] = "check"
    bot.send_message(
        message.chat.id,
        "Отправьте ключ для проверки (например: <code>SHAPA-1234-ABCD</code>):",
    )


@bot.message_handler(func=lambda m: is_admin(m) and m.text == "Удалить ключ")
def handle_revoke_button(message: types.Message) -> None:
    pending_action[ADMIN_ID] = "revoke"
    bot.send_message(
        message.chat.id,
        "Отправьте ключ для удаления (например: <code>SHAPA-1234-ABCD</code>):",
    )


@bot.callback_query_handler(func=lambda c: c.data and c.data.startswith("gen_key:"))
def handle_duration_callback(call: types.CallbackQuery) -> None:
    if not is_admin(call):
        bot.answer_callback_query(call.id)
        return

    _, dur_key = call.data.split(":", 1)
    if dur_key not in DURATIONS:
        bot.answer_callback_query(call.id, "Неверный выбор")
        return

    try:
        key_code, label, expires = create_key_record(dur_key)
        exp_str = expires.strftime("%Y-%m-%d %H:%M UTC")
        bot.answer_callback_query(call.id, "Ключ создан")
        bot.send_message(
            call.message.chat.id,
            f"<b>Новый ключ готов:</b>\n"
            f"<code>{key_code}</code>\n"
            f"<b>Срок:</b> {label}\n"
            f"<b>Истекает:</b> {exp_str}",
        )
    except Exception:
        bot.answer_callback_query(call.id, "Ошибка")
        bot.send_message(call.message.chat.id, "Ошибка при создании ключа.")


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
            "Выберите действие: <b>Key</b>, <b>Проверить</b> или <b>Удалить ключ</b>.",
            reply_markup=main_menu_keyboard(),
        )


def run_bot() -> None:
    init_db()
    bot.infinity_polling(skip_pending=True)


if __name__ == "__main__":
    run_bot()
