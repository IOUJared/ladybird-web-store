import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runLadybird } from "../scripts/lib/ladybird-headless.mjs";

// Skip cleanly when the ladybird binary is not on PATH.
const which = spawnSync("which", ["ladybird"], { encoding: "utf8" });
const hasLadybird = which.status === 0 && which.stdout.trim().length > 0;

const fixtureDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "probe-extension",
);

// `--headless=text` exits at page load-finish (quickly for a data: URL),
// which races the background page's first console.log. The busy-loop
// holds load-finish open for ~2.5s so the background log line lands in
// stderr before the text dump. See docs/research/ladybird-runtime-probe.md.
const busyDataUrl =
  "data:text/html,<title>probe</title>" +
  "<script>const t0=Date.now();while(Date.now()-t0<2500){}</script>" +
  "R3_FIXTURE_PAGE_TEXT";

test(
  "runLadybird loads a fixture extension and surfaces its console log",
  { skip: !hasLadybird && "ladybird binary not on PATH" },
  async () => {
    const result = await runLadybird({
      extensionDir: fixtureDir,
      url: busyDataUrl,
      timeoutMs: 30000,
    });
    assert.equal(result.timedOut, false);
    assert.equal(result.code, 0);
    assert.ok(
      result.stdout.includes("R3_FIXTURE_PAGE_TEXT"),
      "page text should be dumped to stdout",
    );
    assert.ok(
      result.logs.some(
        (entry) =>
          entry.level === "log" &&
          entry.message === "R3 fixture background log",
      ),
      `expected fixture bg log in parsed logs, got: ${JSON.stringify(result.logs)}`,
    );
    assert.ok(
      !result.stderr.includes("Fontconfig warning"),
      "Fontconfig noise should be filtered from stderr",
    );
  },
);
