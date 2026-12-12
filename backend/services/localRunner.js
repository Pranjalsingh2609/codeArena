// Runs user code directly inside this container (no Docker needed).
// Used on hosts like Northflank that don't allow starting Docker containers.
// Set CODE_RUNNER=docker to use services/dockerRunner.js instead (e.g. on your own VM).
//
// Safety measures:
//  - each run gets its own temp folder, deleted afterwards
//  - wall-clock time limit per language; the whole process group is killed on timeout
//  - CPU-time, file-size and process-count limits (ulimit)
//  - runs as a separate unprivileged user when the server runs as root,
//    so user code cannot read the server's secrets (e.g. GROQ_API_KEY);
//    on a Linux server it refuses to run code at all if it can't do that
//  - empty environment (no secrets passed to user code)
//  - output capped, limited number of runs at the same time

const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT_RUNS || 2);
const RUNNER_UID = Number(process.env.RUNNER_UID || 10001);
const RUNNER_GID = Number(process.env.RUNNER_GID || 10001);

const JAVA_OPTS =
  "-Xms16m -Xmx128m -Xss512k -XX:+UseSerialGC -XX:TieredStopAtLevel=1 " +
  "-XX:ReservedCodeCacheSize=16m -XX:MaxMetaspaceSize=64m";

const LANGUAGES = {
  javascript: { file: "Main.js", cmd: "node Main.js", timeoutMs: 10000 },
  python: { file: "Main.py", cmd: "python3 Main.py", timeoutMs: 10000 },
  cpp: {
    file: "Main.cpp",
    cmd: "g++ -O1 -o main Main.cpp && ./main",
    timeoutMs: 30000,
  },
  java: {
    file: "Main.java",
    cmd:
      "javac -J-Xms16m -J-Xmx160m -J-XX:+UseSerialGC Main.java && " +
      `java ${JAVA_OPTS} Main`,
    timeoutMs: 30000,
  },
};

const SAFE_ENV = {
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  LANG: "C.UTF-8",
};

let activeRuns = 0;
let runAsCache; // undefined = not checked yet, null = run as current user

function getRunAs() {
  if (runAsCache !== undefined) return runAsCache;
  runAsCache = null;
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    const probe = spawnSync("true", { uid: RUNNER_UID, gid: RUNNER_GID });
    if (!probe.error && probe.status === 0) {
      runAsCache = { uid: RUNNER_UID, gid: RUNNER_GID };
    } else {
      console.warn("⚠️ Cannot switch to the unprivileged runner user.");
    }
  }
  return runAsCache;
}

// On a Linux server, only run code as the separate unprivileged "runner" user
// (the Docker image creates it). Otherwise a submitted program would act as the
// server's own user - on a VM that user can often use sudo and take over the server.
// On a VM use CODE_RUNNER=docker instead. ALLOW_UNSANDBOXED_RUNS=true is for local testing only.
function sandboxReady() {
  if (process.platform !== "linux") return true; // local development on Windows / macOS
  if (process.env.ALLOW_UNSANDBOXED_RUNS === "true") return true;
  return getRunAs() !== null;
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

const runCode = (code, language, input = "") =>
  new Promise((resolve) => {
    const lang = LANGUAGES[language];
    if (!lang) return resolve("❌ Unsupported language");

    if (!sandboxReady()) {
      console.error(
        "⛔ Run Code refused: can't run code as the unprivileged runner user. Set CODE_RUNNER=docker on this server."
      );
      return resolve("❌ Run Code is not available on this server right now.");
    }

    if (activeRuns >= MAX_CONCURRENT) {
      return resolve("⏳ Server is busy running other code. Please try again in a few seconds.");
    }
    activeRuns++;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `run-${crypto.randomUUID()}-`));
    let finished = false;
    const finish = (text) => {
      if (finished) return;
      finished = true;
      activeRuns--;
      cleanup(dir);
      resolve(text);
    };

    try {
      fs.writeFileSync(path.join(dir, lang.file), code, "utf8");

      const runAs = getRunAs();
      if (runAs) {
        fs.chownSync(dir, runAs.uid, runAs.gid);
        fs.chmodSync(dir, 0o700);
        fs.chownSync(path.join(dir, lang.file), runAs.uid, runAs.gid);
      }

      const cpuSeconds = Math.ceil(lang.timeoutMs / 1000);
      const script = `ulimit -t ${cpuSeconds}; ulimit -f 10240; ulimit -u 256; ${lang.cmd}`;

      const child = spawn("bash", ["-c", script], {
        cwd: dir,
        env: { ...SAFE_ENV, HOME: dir, TMPDIR: dir },
        detached: true, // own process group, so we can kill everything it starts
        stdio: ["pipe", "pipe", "pipe"],
        ...(runAs || {}),
      });

      let stdout = "";
      let stderr = "";
      let tooMuchOutput = false;
      let timedOut = false;

      const killAll = () => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      };

      const collect = (which) => (chunk) => {
        if (which === "out") stdout += chunk;
        else stderr += chunk;
        if (stdout.length + stderr.length > MAX_OUTPUT_BYTES) {
          tooMuchOutput = true;
          killAll();
        }
      };
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", collect("out"));
      child.stderr.on("data", collect("err"));

      const timer = setTimeout(() => {
        timedOut = true;
        killAll();
      }, lang.timeoutMs);

      child.on("error", (err) => {
        clearTimeout(timer);
        finish(`❌ Server error: ${err.message}`);
      });

      child.on("close", (exitCode) => {
        clearTimeout(timer);
        const out = stdout.slice(0, MAX_OUTPUT_BYTES);
        const err = stderr.slice(0, MAX_OUTPUT_BYTES);

        if (timedOut) {
          return finish(
            `${out}\n⏱ Time limit exceeded (${lang.timeoutMs / 1000}s). Check for infinite loops.`.trim()
          );
        }
        if (tooMuchOutput) {
          return finish(`${out}\n✂️ Output too long, stopped after 64 KB.`.trim());
        }
        if (exitCode !== 0) {
          return finish(`${out}${err}`.trim() || `❌ Program exited with code ${exitCode}`);
        }
        finish((out || err).trim() || "✅ Executed successfully");
      });

      child.stdin.on("error", () => {}); // program may exit before reading input
      child.stdin.end(input || "");
    } catch (error) {
      finish(`❌ Server error: ${error.message}`);
    }
  });

module.exports = runCode;
