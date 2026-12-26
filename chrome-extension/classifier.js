// Offline English / Sinhala / Singlish Language & Complexity Classifier
window.AIRouterClassifier = (() => {
  const SINHALA_REGEX = /[\u0D80-\u0DFF]/;
  const LATIN_REGEX = /[a-zA-Z]/;

  const SINGLISH_WORDS = [
    "mokakda", "kohomada", "kiyanna", "kiyala", "ekata", "ekak", "hadanna",
    "karanna", "theruma", "oyata", "mata", "wada", "hari", "naa", "neda",
    "wage", "karaganna", "puluwanda", "oni", "ooni", "meka", "eeka", "dan",
    "machan", "aiye", "nangi", "balanna", "denna", "ganna", "yanna"
  ];

  const HIGH_KEYWORDS = [
    "debug", "refactor", "architecture", "system design", "optimize", "algorithm",
    "time complexity", "space complexity", "proof", "prove", "derive", "sql query",
    "microservice", "kubernetes", "docker", "security audit", "vulnerability",
    "compare in detail", "research paper", "full code", "step by step", "def ",
    "function ", "class ", "async ", "traceback", "exception", "error:",
    "විශ්ලේෂණය", "සංසන්දනය", "ගණනය", "ක්‍රමලේඛ"
  ];

  const MEDIUM_KEYWORDS = [
    "explain", "summarize", "summary", "write an email", "cover letter",
    "linkedin", "readme", "blog", "essay", "plan", "roadmap", "table",
    "difference between", "pros and cons", "interview", "cv", "resume",
    "විස්තර", "සාරාංශ", "පැහැදිලි", "ලියන්න"
  ];

  function detectLanguage(text) {
    const hasSinhala = SINHALA_REGEX.test(text);
    const hasLatin = LATIN_REGEX.test(text);

    if (hasSinhala && hasLatin) return "si-en-mixed";
    if (hasSinhala) return "sinhala";

    const lower = text.toLowerCase();
    const words = lower.split(/\s+/);
    const singlishHits = words.filter((w) =>
      SINGLISH_WORDS.includes(w.replace(/[^a-z]/g, ""))
    ).length;

    if (singlishHits >= 1) return "singlish";
    return "english";
  }

  function classifyPrompt(text) {
    const clean = (text || "").trim();
    if (!clean) {
      return {
        language: "none",
        tier: "IDLE",
        recommended: "Waiting...",
        reason: "Type a prompt"
      };
    }

    const language = detectLanguage(clean);
    const lower = clean.toLowerCase();
    const wordCount = clean.split(/\s+/).length;
    const hasCodeBlock = clean.includes("```") || /[{};()=>]/.test(clean) && wordCount > 12;

    if (
      hasCodeBlock ||
      wordCount >= 80 ||
      HIGH_KEYWORDS.some((kw) => lower.includes(kw))
    ) {
      return {
        language,
        tier: "HIGH",
        recommended: "Pro / Thinking",
        reason: hasCodeBlock ? "Code / technical syntax" : "Complex reasoning task"
      };
    }

    if (
      wordCount >= 25 ||
      MEDIUM_KEYWORDS.some((kw) => lower.includes(kw))
    ) {
      return {
        language,
        tier: "MEDIUM",
        recommended: "Balanced / Fast+",
        reason: "Structured writing / explanation"
      };
    }

    return {
      language,
      tier: "SIMPLE",
      recommended: "Fast / Flash",
      reason: "Short / quick query (save Pro quota)"
    };
  }

  return { classifyPrompt };
})();