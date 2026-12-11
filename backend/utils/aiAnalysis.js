const Groq = require("groq-sdk");

// Create the Groq client only when a key is set, so the server still starts without one
let groq = null;
function getGroqClient() {
  if (!process.env.GROQ_API_KEY) return null;
  if (!groq) {
    groq = new Groq({ apiKey: process.env.GROQ_API_KEY, timeout: 15000, maxRetries: 1 });
  }
  return groq;
}

const MAX_CODE_FOR_AI = 8000; // characters sent to the AI, keeps requests small

exports.analyzeCodeWithAI = async (code, language) => {
  if (!code || code.trim().length < 5) return [];

  const groq = getGroqClient();
  if (!groq) return []; // AI analysis disabled (no GROQ_API_KEY)

  code = code.slice(0, MAX_CODE_FOR_AI);

  const prompt = `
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

  try {
    const response = await groq.chat.completions.create({
      model: "llama-3.1-8b-instant",
      messages: [
        {
          role: "user",
          content: prompt,
        },
      ],
      temperature: 0.2,
      max_tokens: 500,
    });

    const text = response.choices[0]?.message?.content?.trim() || "";

    const start = text.indexOf("[");
    const end = text.lastIndexOf("]");

    if (start === -1 || end === -1) {
      throw new Error("Invalid JSON from Groq");
    }

    const issues = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(issues) ? issues : [];
  } catch (error) {
    console.error("Groq AI analysis error:", error.message);

    return [
      {
        type: "system",
        severity: "low",
        message: "Groq AI analysis failed",
        line: null,
        fix: "Check GROQ_API_KEY or Groq logs",
      },
    ];
  }
};
