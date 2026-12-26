from dotenv import load_dotenv
load_dotenv(override=True)

import json
import os
import re
from typing import List, Optional

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI(title="Multilingual Budget-Aware AI Cost Router")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

GROQ_API_KEY = os.getenv("GROQ_API_KEY", "").strip()
CLASSIFIER_MODEL = "qwen/qwen3.8-27b"

ROUTER_SYSTEM_PROMPT = """You are an AI model router classifying user prompts (in English, Sinhala, or Singlish).
Decide the required reasoning complexity WITHOUT relying on exact keywords. Understand the true intent, and ALWAYS use the "Previous chat context" when the current user prompt is a short follow-up.

Tiers:
- "SIMPLE": Standalone greetings, casual chat, quick facts, translations, or short follow-ups to simple casual chat.
- "MEDIUM": Everyday explanations, summaries, emails, comparisons, study notes, step-by-step guides, moderately structured writing.
- "HIGH": ANY code generation, full/partial script writing, file editing, refactoring, debugging, error fixing, math proofs, system design, architecture, complex algorithms, deep analytical reasoning, OR short follow-up confirmations (e.g., "ow ehem dennko", "full code eka denna", "yes do that", "fix it") when the previous chat context involves coding, debugging, or complex technical work.

Return ONLY a single JSON object (no markdown, no explanation):
{"tier": "SIMPLE" | "MEDIUM" | "HIGH", "language": "english" | "sinhala" | "singlish" | "si-en-mixed", "reason": "short 4-8 word reason"}"""

MAP_MODELS_SYSTEM_PROMPT = """You are an AI model and sub-model tier mapper.
You receive:
1. "Available models" scraped from a web UI (Gemini or ChatGPT), including any sub-models discovered inside nested folders.
2. Optional "Sub-options" (such as Thinking level or Reasoning effort menus and their exact option names).

Map them into 3 tiers:
- "SIMPLE": Fastest, lightest, everyday model + lowest/fastest sub-option (if sub-options exist).
- "MEDIUM": Balanced, standard, or auto model + balanced/medium sub-option (if sub-options exist).
- "HIGH": Most capable, pro, thinking, or deep-reasoning model + highest/deepest sub-option (if sub-options exist).

Strict Rules:
1. You MUST use the EXACT model name strings from the provided models list. Never invent or alter names.
2. If sub-options are provided, pick the EXACT "sub_group" and "sub_option" names from the provided sub-options list (or null if none exist).
3. If fewer than 3 models exist, reuse the best available model across tiers and differentiate via sub_option when possible.

Return ONLY a single JSON object (no markdown, no explanation):
{
  "SIMPLE": {"model": "<exact model name>", "sub_group": "<exact group or null>", "sub_option": "<exact option or null>", "reason": "<short reason>"},
  "MEDIUM": {"model": "<exact model name>", "sub_group": "<exact group or null>", "sub_option": "<exact option or null>", "reason": "<short reason>"},
  "HIGH": {"model": "<exact model name>", "sub_group": "<exact group or null>", "sub_option": "<exact option or null>", "reason": "<short reason>"}
}"""


def _extract_json(text: str) -> dict:
    """Safely extract the first valid JSON object even if the LLM adds thinking/preamble text."""
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        pass

    match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
    if match:
        return json.loads(match.group(0))
    raise ValueError(f"No JSON object found in output: {cleaned[:120]}")


class ClassifyRequest(BaseModel):
    prompt: str
    context: Optional[str] = ""


class ModelInfo(BaseModel):
    name: str
    desc: Optional[str] = ""
    parent_menu: Optional[str] = None


class SubOptionItem(BaseModel):
    name: str
    desc: Optional[str] = ""


class SubOptionGroup(BaseModel):
    group: str
    options: List[SubOptionItem]


class MapModelsRequest(BaseModel):
    platform: str
    models: List[ModelInfo]
    sub_options: Optional[List[SubOptionGroup]] = None


def _pick_fallback_sub(sub_options: List[SubOptionGroup], tier: str):
    if not sub_options:
        return None, None
    primary = sub_options[0]
    opts = [o.name.strip() for o in primary.options if o.name and o.name.strip()]
    if not opts:
        return None, None
    if tier == "SIMPLE":
        return primary.group.strip(), opts[0]
    if tier == "MEDIUM":
        return primary.group.strip(), opts[len(opts) // 2]
    return primary.group.strip(), opts[-1]


def _fallback_mapping(
    models: List[ModelInfo],
    sub_options: List[SubOptionGroup],
    reason_suffix: str = "",
) -> dict:
    note = f" ({reason_suffix})" if reason_suffix else ""
    picks = {
        "SIMPLE": models[0],
        "MEDIUM": models[len(models) // 2],
        "HIGH": models[-1],
    }
    result = {}
    for tier, m in picks.items():
        sg, so = _pick_fallback_sub(sub_options, tier)
        result[tier] = {
            "model": m.name.strip(),
            "parent_menu": m.parent_menu,
            "sub_group": sg,
            "sub_option": so,
            "reason": f"Fallback mapping{note}",
        }
    return result


@app.post("/classify")
async def classify_intent(req: ClassifyRequest):
    prompt = req.prompt.strip()
    context = (req.context or "").strip()

    if not prompt:
        return {"tier": "IDLE", "language": "none", "reason": "Empty prompt", "source": "local"}

    if not GROQ_API_KEY:
        return {"tier": "MEDIUM", "language": "auto", "reason": "No API key (defaulting to Auto)", "source": "fallback"}

    if context:
        user_payload = (
            f"Previous chat context (most recent turn):\n{context[:600]}\n\n"
            f"Current user prompt:\n{prompt[:1500]}"
        )
    else:
        user_payload = f"Current user prompt:\n{prompt[:1500]}"

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {GROQ_API_KEY}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": CLASSIFIER_MODEL,
                    "temperature": 0.0,
                    "max_tokens": 500,
                    "messages": [
                        {"role": "system", "content": ROUTER_SYSTEM_PROMPT},
                        {"role": "user", "content": user_payload},
                    ],
                },
            )
            if resp.status_code != 200:
                print(f"[/classify GROQ {resp.status_code}]:", resp.text)
                return {
                    "tier": "MEDIUM",
                    "language": "unknown",
                    "reason": f"Groq {resp.status_code} error",
                    "source": "fallback",
                }

            data = resp.json()
            raw = data["choices"][0]["message"]["content"]
            parsed = _extract_json(raw)

            tier = str(parsed.get("tier", "MEDIUM")).upper()
            if tier not in {"SIMPLE", "MEDIUM", "HIGH"}:
                tier = "MEDIUM"

            return {
                "tier": tier,
                "language": parsed.get("language", "unknown"),
                "reason": parsed.get("reason", "AI intent classified"),
                "source": "llm",
            }
    except Exception as e:
        print("[/classify ERROR]:", repr(e))
        return {
            "tier": "MEDIUM",
            "language": "unknown",
            "reason": f"Backend fallback ({type(e).__name__})",
            "source": "fallback",
        }


@app.post("/map-models")
async def map_models(req: MapModelsRequest):
    cleaned_models = [m for m in req.models if m.name and m.name.strip()]
    cleaned_subs = [
        SubOptionGroup(
            group=g.group.strip(),
            options=[o for o in g.options if o.name and o.name.strip()],
        )
        for g in (req.sub_options or [])
        if g.group and g.group.strip() and g.options
    ]

    if not cleaned_models:
        return {"error": "No models provided", "mapping": {}, "source": "local"}

    model_lookup = {m.name.strip(): m for m in cleaned_models}
    sub_lookup = {
        g.group: {o.name.strip() for o in g.options}
        for g in cleaned_subs
    }
    fallback = _fallback_mapping(cleaned_models, cleaned_subs)

    if not GROQ_API_KEY:
        return {
            "platform": req.platform,
            "mapping": _fallback_mapping(cleaned_models, cleaned_subs, "no API key"),
            "source": "fallback",
        }

    model_lines = []
    for m in cleaned_models:
        line = f"- {m.name.strip()}"
        if m.parent_menu:
            line += f" [inside submenu: {m.parent_menu}]"
        if m.desc:
            line += f": {m.desc.strip()}"
        model_lines.append(line)

    sub_lines = []
    for g in cleaned_subs:
        opts_str = ", ".join(
            [f"{o.name.strip()} ({o.desc.strip()})" if o.desc else o.name.strip() for o in g.options]
        )
        sub_lines.append(f"- Group '{g.group}': {opts_str}")

    user_content = f"Platform: {req.platform}\n\nAvailable models:\n" + "\n".join(model_lines)
    if sub_lines:
        user_content += "\n\nSub-options (effort / thinking levels):\n" + "\n".join(sub_lines)
    else:
        user_content += "\n\nSub-options: None"

    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            resp = await client.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {GROQ_API_KEY}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": CLASSIFIER_MODEL,
                    "temperature": 0.0,
                    "max_tokens": 600,
                    "messages": [
                        {"role": "system", "content": MAP_MODELS_SYSTEM_PROMPT},
                        {"role": "user", "content": user_content},
                    ],
                },
            )
            if resp.status_code != 200:
                print(f"[/map-models GROQ {resp.status_code}]:", resp.text)
                return {
                    "platform": req.platform,
                    "mapping": _fallback_mapping(cleaned_models, cleaned_subs, f"HTTP {resp.status_code}"),
                    "source": "fallback",
                }

            raw = resp.json()["choices"][0]["message"]["content"]
            parsed = _extract_json(raw)

            validated = {}
            for tier in ("SIMPLE", "MEDIUM", "HIGH"):
                entry = parsed.get(tier, {})
                if not isinstance(entry, dict):
                    validated[tier] = fallback[tier]
                    continue

                chosen_model = (entry.get("model") or "").strip()
                if chosen_model not in model_lookup:
                    validated[tier] = fallback[tier]
                    continue

                chosen_group = (entry.get("sub_group") or "").strip() or None
                chosen_opt = (entry.get("sub_option") or "").strip() or None
                valid_group, valid_opt = None, None

                if chosen_group in sub_lookup and chosen_opt in sub_lookup[chosen_group]:
                    valid_group, valid_opt = chosen_group, chosen_opt
                elif chosen_opt:
                    for grp, opts_set in sub_lookup.items():
                        if chosen_opt in opts_set:
                            valid_group, valid_opt = grp, chosen_opt
                            break

                if cleaned_subs and not valid_opt:
                    valid_group, valid_opt = _pick_fallback_sub(cleaned_subs, tier)

                validated[tier] = {
                    "model": chosen_model,
                    "parent_menu": model_lookup[chosen_model].parent_menu,
                    "sub_group": valid_group,
                    "sub_option": valid_opt,
                    "reason": entry.get("reason", "AI mapped"),
                }

            return {
                "platform": req.platform,
                "mapping": validated,
                "source": "llm",
            }
    except Exception as e:
        print("[/map-models ERROR]:", repr(e))
        return {
            "platform": req.platform,
            "mapping": _fallback_mapping(cleaned_models, cleaned_subs, type(e).__name__),
            "source": "fallback",
        }