import re
from litellm import completion
from app.config import (
    TIER_MODELS,
    MODEL_PRICING_PER_1M,
    BASELINE_HIGH_MODEL,
    DAILY_BUDGET_USD,
)

SINHALA_UNICODE_RE = re.compile(r"[\u0D80-\u0DFF]")
SINGLISH_KEYWORDS = (
    "mokakda", "kohomada", "kiyanna", "theruma", "hadanne",
    "mata", "oyata", "eka", "nadda", "puluvanda", "puluwanda",
    "karanna", "wena", "ganna", "danna", "hoda", "hari"
)

SIMPLE_KEYWORDS = (
    "hi", "hello", "hey", "thanks", "thank you", "translate",
    "meaning of", "theruma", "parivarthanaya", "short", "kettien"
)

HIGH_KEYWORDS = (
    "debug", "architecture", "refactor", "optimize", "prove",
    "derive", "algorithm", "security", "system design", "traceback",
    "error", "exception", "sql", "docker", "kubernetes"
)


def detect_language(prompt: str) -> str:
    """Detect English, Sinhala (Unicode), Singlish, or Mixed."""
    if SINHALA_UNICODE_RE.search(prompt):
        has_latin = bool(re.search(r"[a-zA-Z]", prompt))
        return "si-en-mixed" if has_latin else "si"

    text = prompt.lower()
    words = set(re.findall(r"[a-z]+", text))
    singlish_hits = sum(1 for k in SINGLISH_KEYWORDS if k in words)
    if singlish_hits >= 2:
        return "singlish"
    return "en"


def estimate_cost_usd(model: str, input_tokens: int, output_tokens: int) -> float:
    in_price, out_price = MODEL_PRICING_PER_1M.get(model, (0.30, 2.50))
    return (input_tokens / 1_000_000) * in_price + (output_tokens / 1_000_000) * out_price


def estimate_baseline_cost_usd(input_tokens: int, output_tokens: int) -> float:
    return estimate_cost_usd(BASELINE_HIGH_MODEL, input_tokens, output_tokens)


def classify_tier(prompt: str, today_spend: float = 0.0, force_tier: str | None = None) -> tuple[str, str]:
    """Return (tier, reason). Applies budget guard automatically."""
    if force_tier and force_tier.upper() in TIER_MODELS:
        tier = force_tier.upper()
        return tier, "manual_override"

    text = prompt.lower().strip()
    has_code = "```" in prompt or bool(
        re.search(r"\b(def |class |import |from |select .* from|function |const )\b", text)
    )
    has_high_kw = any(k in text for k in HIGH_KEYWORDS)
    has_simple_kw = any(k in text for k in SIMPLE_KEYWORDS)

    # Layer 1: Zero-cost rule filter
    if not has_code and not has_high_kw:
        if len(prompt) < 90 or has_simple_kw:
            return "SIMPLE", "rule_simple"

    if has_code and has_high_kw:
        selected = "HIGH"
        reason = "rule_high_code"
    else:
        # Layer 2: Lightweight classifier for borderline prompts
        try:
            res = completion(
                model=TIER_MODELS["SIMPLE"],
                messages=[
                    {
                        "role": "user",
                        "content": (
                            "Classify the prompt complexity into ONE word only: SIMPLE, MEDIUM, or HIGH.\n"
                            "SIMPLE = greetings, translations, short facts, simple rewrites (any language).\n"
                            "MEDIUM = summaries, normal explanations, study notes, short Q&A.\n"
                            "HIGH = complex coding, debugging, math proofs, system design.\n\n"
                            f"Prompt: {prompt[:600]}\nLabel:"
                        ),
                    }
                ],
                max_tokens=5,
                temperature=0,
            )
            label = (res.choices[0].message.content or "").strip().upper()
            selected = label if label in TIER_MODELS else "MEDIUM"
            reason = "classifier"
        except Exception:
            selected = "MEDIUM"
            reason = "classifier_fallback"

    # Layer 3: Hard Budget Guard
    if today_spend >= DAILY_BUDGET_USD and selected == "HIGH":
        return "MEDIUM", "budget_guard_downgrade"

    return selected, reason