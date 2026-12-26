import os
from dotenv import load_dotenv

load_dotenv()

DAILY_BUDGET_USD = float(os.getenv("DAILY_BUDGET_USD", "0.50"))

# Active Groq Production Models (from console.groq.com/docs/models)
TIER_MODELS = {
    "SIMPLE": "groq/openai/gpt-oss-20b",
    "MEDIUM": "groq/openai/gpt-oss-120b",
    "HIGH": "groq/openai/gpt-oss-120b",
}

# Exact pricing per 1M tokens (input, output) in USD
MODEL_PRICING_PER_1M = {
    "groq/openai/gpt-oss-20b": (0.17, 0.36),
    "groq/openai/gpt-oss-120b": (0.33, 0.71),
    # Frontier baseline comparison (හැම prompt එකක්ම Pro/High model එකකට ගියා නම් යන ගාණ)
    "baseline/frontier-pro": (1.25, 10.00),
}

BASELINE_HIGH_MODEL = "baseline/frontier-pro"