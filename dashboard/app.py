import sqlite3
from pathlib import Path
import requests
import pandas as pd
import streamlit as st

st.set_page_config(
    page_title="Multilingual AI Cost Router",
    page_icon="⚡",
    layout="wide",
)

API_BASE = "http://127.0.0.1:8000"
DB_PATH = Path(__file__).resolve().parent.parent / "router_data.db"


def fetch_stats() -> dict:
    try:
        r = requests.get(f"{API_BASE}/stats", timeout=3)
        if r.status_code == 200:
            return r.json()
    except Exception:
        pass
    return {
        "total_requests": 0,
        "cache_hits": 0,
        "total_actual_usd": 0.0,
        "total_baseline_usd": 0.0,
        "total_saved_usd": 0.0,
        "percent_saved": 0.0,
        "today_spend_usd": 0.0,
        "daily_budget_usd": 0.50,
    }


def fetch_logs(limit: int = 50) -> pd.DataFrame:
    if not DB_PATH.exists():
        return pd.DataFrame()
    with sqlite3.connect(DB_PATH) as conn:
        df = pd.read_sql_query(
            f"""
            SELECT id, created_at, language, tier, model_used, cache_hit,
                   input_tokens, output_tokens, actual_cost_usd, baseline_cost_usd,
                   saved_usd, prompt_preview
            FROM logs
            ORDER BY id DESC
            LIMIT {int(limit)}
            """,
            conn,
        )
    return df


st.title("⚡ Multilingual Budget-Aware AI Cost Router")
st.caption("FastAPI + LiteLLM + SQLite Gateway | Routes English, Sinhala & Singlish prompts by complexity & budget")

stats = fetch_stats()

# Top KPI Row
c1, c2, c3, c4 = st.columns(4)
c1.metric("Total Requests", stats["total_requests"])
c2.metric("Actual Spend (USD)", f"${stats['total_actual_usd']:.6f}")
c3.metric("Baseline Frontier Cost", f"${stats['total_baseline_usd']:.6f}")
c4.metric(
    "Total Saved",
    f"${stats['total_saved_usd']:.6f}",
    f"{stats['percent_saved']:.1f}% saved",
)

st.divider()

# Live Prompt Tester
st.subheader("🧪 Live Router Tester")
col_in, col_opt = st.columns([3, 1])

with col_opt:
    mode_choice = st.selectbox("Routing Mode", ["auto", "simple", "medium", "high"], index=0)
    sample_prompt = st.selectbox(
        "Quick Sample Prompts",
        [
            "Custom prompt...",
            "good morning ekata sinhala theruma mokakda",
            "සිංහලෙන් කෙටියෙන් කියන්න API gateway එකක් කියන්නේ මොකක්ද?",
            "Debug this Python function and explain time complexity: def fib(n): return n if n<=1 else fib(n-1)+fib(n-2)",
        ],
    )

default_text = "" if sample_prompt == "Custom prompt..." else sample_prompt
prompt_input = st.text_area("Enter prompt (English, Sinhala, or Singlish)", value=default_text, height=90)

if st.button("Send Through Router", type="primary"):
    if not prompt_input.strip():
        st.warning("කරුණාකර prompt එකක් ඇතුළත් කරන්න.")
    else:
        with st.spinner("Routing and calling model..."):
            try:
                resp = requests.post(
                    f"{API_BASE}/v1/chat/completions",
                    json={
                        "model": mode_choice,
                        "messages": [{"role": "user", "content": prompt_input.strip()}],
                        "temperature": 0.7,
                    },
                    timeout=30,
                )
                if resp.status_code == 200:
                    data = resp.json()
                    meta = data.get("router_meta", {})
                    answer = data["choices"][0]["message"]["content"]

                    m1, m2, m3, m4 = st.columns(4)
                    m1.info(f"**Tier:** `{meta.get('tier')}`")
                    m2.info(f"**Language:** `{meta.get('language')}`")
                    m3.info(f"**Model:** `{data.get('model')}`")
                    m4.success(f"**Saved:** `${meta.get('saved_usd', 0):.6f}`")

                    st.markdown("**Model Response:**")
                    st.write(answer)
                    st.rerun()
                else:
                    st.error(f"API Error ({resp.status_code}): {resp.text}")
            except Exception as e:
                st.error(f"Could not connect to FastAPI server ({API_BASE}): {e}")

st.divider()

# Analytics Charts & Logs
df_logs = fetch_logs(100)
if not df_logs.empty:
    ch1, ch2 = st.columns(2)
    with ch1:
        st.subheader("📊 Requests by Routing Tier")
        st.bar_chart(df_logs["tier"].value_counts())
    with ch2:
        st.subheader("🌐 Requests by Detected Language")
        st.bar_chart(df_logs["language"].value_counts())

    st.subheader("📜 Recent Request Logs")
    st.dataframe(df_logs, use_container_width=True, hide_index=True)
else:
    st.info("තවම logs නැහැ. උඩ Live Router Tester එකෙන් prompt එකක් යවලා බලන්න.")