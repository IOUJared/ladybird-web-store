/**
 * @fileoverview Run Ladybird headlessly with an unpacked extension and
 * collect its page text plus JavaScript console output.
 *
 * Empirically (Ladybird 2026.51.1), `--headless=text` prints the page text
 * to stdout and exits as soon as the page finishes loading, while
 * `(js log|info|warn|error)` console lines from pages, backgrounds, and
 * extension pages go to stderr prefixed like
 * `12345.678 ladybird-render(1234): (js log) "..."`. Console output from
 * content scripts does not appear at all; have content scripts report
 * through the background (runtime.sendMessage) or the DOM instead.
 * Because text mode exits at load-finish, background work races page
 * load on fast pages (data:/localhost): give the page time to load
 * (e.g. a busy-loop or a slow subresource) or assert on DOM output.
 */

import { spawn } from "node:child_process";

const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;
const FONTConfig_PATTERN = /Fontconfig warning:/;
const JS_LINE_PATTERN = /\(js (info|log|warn|error|debug)\)\s+(.*)$/;

/**
 * Strip ANSI escapes and drop Fontconfig noise lines.
 * @param {string} text
 * @returns {string}
 */
function cleanOutput(text) {
  return text
    .replaceAll(ANSI_PATTERN, "")
    .split("\n")
    .filter((line) => !FONTConfig_PATTERN.test(line))
    .join("\n");
}

/**
 * Unquote a Ladybird console message, which arrives as a JSON string
 * possibly followed by extra formatted arguments.
 * @param {string} rest text after the `(js <level>)` marker
 * @returns {string}
 */
function unquoteMessage(rest) {
  const trimmed = rest.trim();
  if (!trimmed.startsWith('"')) {
    return trimmed;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/^"((?:\\.|[^"\\])*)"/);
    if (match) {
      try {
        return JSON.parse(`"${match[1]}"`);
      } catch {
        return match[1];
      }
    }
    return trimmed;
  }
}

/**
 * Parse `(js info|log|warn|error|debug)` console lines out of output.
 * @param {string} text
 * @returns {{level: string, message: string}[]}
 */
function parseLogs(text) {
  const logs = [];
  for (const line of text.split("\n")) {
    const match = line.match(JS_LINE_PATTERN);
    if (match) {
      logs.push({ level: match[1], message: unquoteMessage(match[2]) });
    }
  }
  return logs;
}

/**
 * Run Ladybird headless (`--headless=text --temporary-profile`) with an
 * extension loaded, resolving when the process exits or the timeout
 * kills the whole process group (Ladybird spawns helper processes such
 * as ladybird-render/ladybird-net; killing only the hub leaks them).
 *
 * @param {object} options
 * @param {string} [options.binary] Ladybird executable (default "ladybird" on PATH; pass the patched build path for patched-mode e2e).
 * @param {string} [options.extensionDir] unpacked extension directory
 *   (or packed .xpi path) passed to --load-extension; omit for none.
 * @param {string} options.url URL to open.
 * @param {number} [options.timeoutMs] kill the process group after this.
 * @param {string[]} [options.extraArgs] extra CLI args before the URL.
 * @param {"text"|"screenshot"} [options.mode] headless mode: "text"
 *   dumps page text at load-finish; "screenshot" keeps the browser
 *   alive for `screenshotDelay` seconds (use this when async extension
 *   work must finish before assertions; see BUILD-SPEC corrections).
 * @param {number} [options.screenshotDelay] seconds to wait before shot.
 * @param {string} [options.screenshotPath] PNG path for screenshot mode.
 * @returns {Promise<{stdout: string, stderr: string,
 *   logs: {level: string, message: string}[], code: number|null,
 *   timedOut: boolean}>}
 */
export async function runLadybird({
  binary = "ladybird",
  extensionDir,
  url,
  timeoutMs = 60000,
  extraArgs = [],
  mode = "text",
  screenshotDelay = 15,
  screenshotPath,
}) {
  const args =
    mode === "screenshot"
      ? [
          "--headless=screenshot",
          `--screenshot-delay`,
          String(screenshotDelay),
          ...(screenshotPath ? ["--screenshot-path", screenshotPath] : []),
          "--temporary-profile",
        ]
      : ["--headless=text", "--temporary-profile"];
  if (extensionDir) {
    args.push("--load-extension", extensionDir);
  }
  args.push(...extraArgs, url);

  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError = null;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      spawnError = error;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (spawnError && !stdout && !stderr) {
        reject(spawnError);
        return;
      }
      const cleanStdout = cleanOutput(stdout);
      const cleanStderr = cleanOutput(stderr);
      resolve({
        stdout: cleanStdout,
        stderr: cleanStderr,
        logs: parseLogs(`${cleanStderr}\n${cleanStdout}`),
        code,
        timedOut,
      });
    });
  });
}
