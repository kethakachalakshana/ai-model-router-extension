import hashlib
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

DB_PATH = Path("router_data.db")


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with get_conn() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at TEXT NOT NULL,
                prompt_hash TEXT NOT NULL,
                prompt_preview TEXT NOT NULL,
                language TEXT NOT NULL,
                tier TEXT NOT NULL,
                model_used TEXT NOT NULL,
                cache_hit INTEGER NOT NULL DEFAULT 0,
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                actual_cost_usd REAL NOT NULL DEFAULT 0.0,
                baseline_cost_usd REAL NOT NULL DEFAULT 0.0,
                saved_usd REAL NOT NULL DEFAULT 0.0,
                response_text TEXT NOT NULL
            )
            """
        )
        conn.commit()


def hash_prompt(prompt: str) -> str:
    return hashlib.sha256(prompt.strip().lower().encode("utf-8")).hexdigest()


def get_cached_response(prompt_hash: str) -> sqlite3.Row | None:
    with get_conn() as conn:
        return conn.execute(
            "SELECT * FROM logs WHERE prompt_hash = ? ORDER BY id DESC LIMIT 1",
            (prompt_hash,),
        ).fetchone()


def get_today_spend() -> float:
    today_prefix = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    with get_conn() as conn:
        row = conn.execute(
            "SELECT COALESCE(SUM(actual_cost_usd), 0.0) AS total FROM logs WHERE created_at LIKE ?",
            (f"{today_prefix}%",),
        ).fetchone()
        return float(row["total"]) if row else 0.0


def log_request(
    prompt: str,
    language: str,
    tier: str,
    model_used: str,
    cache_hit: bool,
    input_tokens: int,
    output_tokens: int,
    actual_cost_usd: float,
    baseline_cost_usd: float,
    response_text: str,
) -> None:
    saved_usd = max(0.0, baseline_cost_usd - actual_cost_usd)
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO logs (
                created_at, prompt_hash, prompt_preview, language, tier,
                model_used, cache_hit, input_tokens, output_tokens,
                actual_cost_usd, baseline_cost_usd, saved_usd, response_text
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                datetime.now(timezone.utc).isoformat(),
                hash_prompt(prompt),
                prompt[:120],
                language,
                tier,
                model_used,
                int(cache_hit),
                input_tokens,
                output_tokens,
                actual_cost_usd,
                baseline_cost_usd,
                saved_usd,
                response_text,
            ),
        )
        conn.commit()