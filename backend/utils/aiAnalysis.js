// AI code analysis for the "AI Analysis" panel.
// Uses Groq when GROQ_API_KEY is set (free), otherwise OpenAI when OPENAI_API_KEY is set.
// With neither key, AI analysis is simply skipped (the server still runs).
const Groq = require("groq-sdk");

const MAX_CODE_FOR_AI = 8000; // characters sent to the AI, keeps requests small
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-6-luna";
const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.1-8b-instant";
const AI_TIMEOUT_MS = 20000;

// Create the Groq client only when a key is set
let groq = null;
function getGroqClient() {
  if (!process.env.GROQ_API_KEY) return null;
  if (!groq) {
    groq = new Groq({ apiKey: process.env.GROQ_API_KEY, timeout: 15000, maxRetries: 1 });
  }
  return groq;
}

function buildPrompt(code, language) {
  return `
You are a senior software engineer and security expert.

Analyze this ${language} code.

Find:
- security issues
- bugs
- performance issues
- bad practices
- improvements

Return ONLY valid JSON array.

Format:
[
  {
    "type": "security | bug | performance | style",
    "severity": "low | medium | high",
    "message": "clear issue",
    "line": "line number if possible",
    "fix": "how to fix it"
  }
]

Code:
${code}
`;
}

async function askGroq(client, prompt) {
  const response = await client.chat.completions.create({
    model: GROQ_MODEL,
    messages: [{ role: "user", content: prompt }],
    temperature: 0.2,
    max_tokens: 500,
  });
  return response.choices[0]?.message?.content?.trim() || "";
}

// OpenAI Chat Completions over plain fetch (no extra npm package needed)
async function askOpenAI(prompt) {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      messages: [{ role: "user", content: prompt }],
      max_completion_tokens: 800,
    }),
    signal: AbortSignal.timeout(AI_TIMEOUT_MS),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`OpenAI ${res.status}: ${data.error?.message || "request failed"}`);
  }
  return data.choices?.[0]?.message?.content?.trim() || "";
}

exports.analyzeCodeWithAI = async (code, language) => {
  if (!code || code.trim().length < 5) return [];

  const groqClient = getGroqClient();
  const useOpenAI = !groqClient && Boolean(process.env.OPENAI_API_KEY);
  if (!groqClient && !useOpenAI) return []; // AI analysis disabled (no key set)

  const provider = groqClient ? "Groq" : "OpenAI";
  const prompt = buildPrompt(code.slice(0, MAX_CODE_FOR_AI), language);

  try {
    const text = groqClient ? await askGroq(groqClient, prompt) : await askOpenAI(prompt);

    const start = text.indexOf("[");
    const end = text.lastIndexOf("]");

    if (start === -1 || end === -1) {
      throw new Error(`Invalid JSON from ${provider}`);
    }

    const issues = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(issues) ? issues : [];
  } catch (error) {
    console.error(`${provider} AI analysis error:`, error.message);

    return [
      {
        type: "system",
        severity: "low",
        message: `${provider} AI analysis failed`,
        line: null,
        fix: `Check the ${provider === "Groq" ? "GROQ_API_KEY" : "OPENAI_API_KEY"} setting or the server logs`,
      },
    ];
  }
};
