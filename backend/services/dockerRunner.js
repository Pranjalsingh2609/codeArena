// Runs user code inside a throwaway Docker container (used when CODE_RUNNER=docker,
// e.g. on your own VM set up with deploy/setup-server.sh).
//
// Safety measures:
//  - no network, memory / CPU / process-count limits, no swap
//  - runs as this server's user id inside the container, with no extra privileges
//  - each run gets its own folder and container name; both are removed afterwards
//  - on timeout or too much output the container itself is force-removed,
//    so infinite loops can't keep running in the background
//  - output capped, limited number of runs at the same time

const { spawn, execFile } = require("child_process");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DOCKER_BIN = process.env.DOCKER_BIN || "/usr/bin/docker";
const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_CONCURRENT = Number(process.env.MAX_CONCURRENT_RUNS || 2);
const TEMP_ROOT = path.join(__dirname, "..", "temp");
const KILL_GRACE_MS = 5000; // extra time for Docker to stop the container after a timeout

const LANGUAGES = {
  javascript: {
    image: "node:18",
    file: "Main.js",
    cmd: "node Main.js",
    memory: "128m",
    timeoutMs: 10000,
  },
  python: {
    image: "python:3.10",
    file: "Main.py",
    cmd: "python Main.py",
    memory: "128m",
    timeoutMs: 10000,
  },
  cpp: {
    image: "gcc:latest",
    file: "Main.cpp",
    cmd: "g++ Main.cpp -o main && ./main",
    memory: "256m",
    timeoutMs: 30000, // includes compile time
  },
  java: {
    image: "openjdk:17-jdk-slim",
    file: "Main.java",
    cmd: "javac Main.java && java -Xmx128m Main",
    memory: "256m",
    timeoutMs: 30000, // includes compile time
  },
};

let activeRuns = 0;

function removeContainer(name) {
  execFile(DOCKER_BIN, ["rm", "-f", name], () => {});
}

const runCode = (code, language, input = "") =>
  new Promise((resolve) => {
    const lang = LANGUAGES[language];
    if (!lang) return resolve("❌ Unsupported language");

    if (activeRuns >= MAX_CONCURRENT) {
      return resolve("⏳ Server is busy running other code. Please try again in a few seconds.");
    }
    activeRuns++;

    const id = crypto.randomUUID();
    const name = `codearena-run-${id}`;
    const dir = path.join(TEMP_ROOT, id);

    let finished = false;
    let timer = null;
    let graceTimer = null;

    const finish = (text) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(graceTimer);
      activeRuns--;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
      resolve(text);
    };

    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, lang.file), code, "utf8");

      const args = [
        "run", "--rm", "-i",
        "--name", name,
        "--network", "none",
        "--memory", lang.memory,
        "--memory-swap", lang.memory,
        "--cpus", "0.5",
        "--pids-limit", "64",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "-e", "HOME=/tmp",
        "-v", `${dir}:/app`,
        "-w", "/app",
      ];
      if (typeof process.getuid === "function") {
        // Same user id as this server, so the program can write to its own folder
        args.push("--user", `${process.getuid()}:${process.getgid()}`);
      }
      args.push(lang.image, "sh", "-c", lang.cmd);

      const child = spawn(DOCKER_BIN, args, { stdio: ["pipe", "pipe", "pipe"] });

      let stdout = "";
      let stderr = "";
      let tooMuchOutput = false;
      let timedOut = false;

      const stopRun = () => {
        removeContainer(name);
        // If Docker doesn't stop it in time, give up on this run anyway
        graceTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {}
          finish(
            timedOut
              ? `⏱ Time limit exceeded (${lang.timeoutMs / 1000}s). Check for infinite loops.`
              : "✂️ Output too long, stopped after 64 KB."
          );
        }, KILL_GRACE_MS);
      };

      const collect = (which) => (chunk) => {
        if (tooMuchOutput || timedOut) return;
        if (which === "out") stdout += chunk;
        else stderr += chunk;
        if (stdout.length + stderr.length > MAX_OUTPUT_BYTES) {
          tooMuchOutput = true;
          stopRun();
        }
      };
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", collect("out"));
      child.stderr.on("data", collect("err"));

      timer = setTimeout(() => {
        if (tooMuchOutput) return;
        timedOut = true;
        stopRun();
      }, lang.timeoutMs);

      child.on("error", (err) => {
        removeContainer(name);
        finish(`❌ Server error: ${err.message}`);
      });

      child.on("close", (exitCode) => {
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
        if (exitCode === 137) {
          return finish(`${out}${err}\n💥 Memory limit exceeded (${lang.memory}).`.trim());
        }
        if (exitCode !== 0) {
          return finish(`${out}${err}`.trim() || `❌ Program exited with code ${exitCode}`);
        }
        finish((out || err).trim() || "✅ Executed successfully");
      });

      child.stdin.on("error", () => {}); // program may exit before reading input
      child.stdin.end(input || "");
    } catch (error) {
      removeContainer(name);
      finish(`❌ Server error: ${error.message}`);
    }
  });

module.exports = runCode;
