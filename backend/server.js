const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
require("dotenv").config();

const socketHandler = require("./socket/socketHandler");

// CODE_RUNNER=docker -> run code in Docker containers (needs Docker on the server, e.g. a VM)
// anything else      -> run code directly in this container (Northflank, Render, etc.)
const runCode =
  process.env.CODE_RUNNER === "docker"
    ? require("./services/dockerRunner")
    : require("./services/localRunner");

const app = express();
const server = http.createServer(app);

/* -------------------- MIDDLEWARE -------------------- */

// CORS_ORIGIN: comma-separated list of allowed frontend URLs,
// e.g. "https://codermeet.netlify.app,http://localhost:3000". Defaults to "*".
const allowedOrigins = (process.env.CORS_ORIGIN || "*")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
const corsOrigin = allowedOrigins.includes("*") ? "*" : allowedOrigins;

app.set("trust proxy", 1); // behind the hosting provider's proxy: use the real client IP

app.use(
  cors({
    origin: corsOrigin,
    methods: ["GET", "POST"],
  })
);

app.use(express.json({ limit: "256kb" }));

/* -------------------- ROUTES -------------------- */

// Health check
app.get("/", (req, res) => {
  res.send("🚀 CodeArena Backend is running!");
});

/* -------------------- RUN CODE API -------------------- */

const SUPPORTED_LANGUAGES = ["javascript", "python", "cpp", "java"];

// Simple per-IP rate limit so nobody can flood the server with runs
const RUN_LIMIT_PER_MIN = Number(process.env.RUN_LIMIT_PER_MIN || 20);
const runHits = new Map();

function runRateLimit(req, res, next) {
  const now = Date.now();
  const recent = (runHits.get(req.ip) || []).filter((t) => now - t < 60000);
  if (recent.length >= RUN_LIMIT_PER_MIN) {
    return res.status(429).json({
      output: "⏳ Too many runs. Please wait a minute and try again.",
    });
  }
  recent.push(now);
  runHits.set(req.ip, recent);
  next();
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, times] of runHits) {
    if (!times.some((t) => now - t < 60000)) runHits.delete(ip);
  }
}, 60000).unref();

app.post("/api/run", runRateLimit, async (req, res) => {
  const { code, language, input } = req.body || {};

  if (typeof code !== "string" || !code.trim() || typeof language !== "string") {
    return res.status(400).json({
      output: "⚠️ Code and language are required",
    });
  }

  if (!SUPPORTED_LANGUAGES.includes(language)) {
    return res.status(400).json({ output: "❌ Unsupported language" });
  }

  try {
    const output = await runCode(code, language, typeof input === "string" ? input : "");
    res.json({ output });
  } catch (error) {
    res.status(500).json({
      output: `❌ Server error: ${error.message}`,
    });
  }
});

/* -------------------- SOCKET.IO -------------------- */

const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ["GET", "POST"],
  },
});

io.on("connection", (socket) => {
  console.log(`🟢 Socket connected: ${socket.id}`);

  socketHandler(io, socket);

  socket.on("disconnect", () => {
    console.log(`🔴 Socket disconnected: ${socket.id}`);
  });
});

/* -------------------- SERVER START -------------------- */

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`▶️ Run Code mode: ${process.env.CODE_RUNNER === "docker" ? "docker" : "local"}`);
});
