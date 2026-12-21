// AMO content script. Reads the AMO DOM, renders the "Add to Ladybird"
// button + compatibility badge + install panel, and asks the background
// (via validated messages) to do all network/install work. This script
// never fetches, never uses innerHTML: every remote string reaches the
// page through textContent.
//
// SPA survival (research/amo.md): AMO is a pushState React app inside
// #react-view, so a MutationObserver plus a URL poll re-render on route
// changes. Rendering is idempotent per mount point + slug.

import {
  findCardLinks,
  findDetailMount,
  reconcileDetailRoot,
  removeStaleCardButton,
} from "../lib/amo-dom.js";
import { analyzeProgress, packageSizeLabel, parseAmoUrl, shouldAutoAnalyze, slugFromCardHref } from "../lib/amo-url.js";
import { classifyInstallResponse, offersConvertedInstall } from "../lib/messages.js";


if (!globalThis.__lwsContentInjected) {
  globalThis.__lwsContentInjected = true;

  const lwsDoc = document;
  let lwsGeneration = 0;
  let lwsScheduled = false;
  let lwsLastHref = location.href;

  function lwsEl(tag, className, text) {
    const el = lwsDoc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function lwsSend(message) {
    const api = globalThis.browser?.runtime;
    if (!api || typeof api.sendMessage !== "function") {
      return Promise.reject(new Error("extension messaging unavailable"));
    }
    // The background may not have registered its listener yet on a cold
    // start (observed in the runtime probe); retry a bounded few times.
    let attempts = 0;
    const attempt = () => {
      attempts += 1;
      return Promise.resolve(api.sendMessage(message)).catch((error) => {
        if (attempts < 6 && /Could not establish connection/.test(String(error?.message ?? error))) {
          return new Promise((resolve) => setTimeout(resolve, 250)).then(attempt);
        }
        throw error;
      });
    };
    return attempt();
  }

  // Runs analyzeAddon over the background's "lws-analyze" port, which
  // reports download progress before the result. If the port closes
  // without a result (for example on a cold start), falls back to a
  // plain message without progress.
  function lwsAnalyze(message, onProgress) {
    const api = globalThis.browser?.runtime;
    if (!api || typeof api.connect !== "function") return lwsSend(message);
    return new Promise((resolve, reject) => {
      let settled = false;
      const fallback = () => {
        if (settled) return;
        settled = true;
        lwsSend(message).then(resolve, reject);
      };
      let port;
      try {
        port = api.connect({ name: "lws-analyze" });
      } catch {
        fallback();
        return;
      }
      port.onMessage.addListener((m) => {
        if (m?.kind === "progress") {
          try { onProgress(m); } catch { /* display only */ }
        } else if (m?.kind === "result" && !settled) {
          settled = true;
          resolve(m.response);
        }
      });
      port.onDisconnect.addListener(fallback);
      try {
        port.postMessage(message);
      } catch {
        fallback();
      }
    });
  }

  // A progress bar with a label; percent null shows a moving bar.
  function lwsProgressBar() {
    const wrap = lwsEl("div", "lws-progress");
    const label = lwsEl("div", "lws-progress-label", "Checking compatibility…");
    const track = lwsEl("div", "lws-progress-track");
    const fill = lwsEl("div", "lws-progress-fill");
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.append(fill);
    wrap.append(label, track);
    const set = (progress) => {
      const { percent, label: text } = analyzeProgress(progress);
      label.textContent = text;
      if (percent === null) {
        track.classList.add("lws-progress-indeterminate");
        track.removeAttribute("aria-valuenow");
        fill.style.width = "";
      } else {
        track.classList.remove("lws-progress-indeterminate");
        track.setAttribute("aria-valuenow", String(percent));
        fill.style.width = `${percent}%`;
      }
    };
    set(null);
    return { element: wrap, set };
  }

  function lwsHideNags() {
    for (const el of lwsDoc.querySelectorAll(".GetFirefoxBanner")) {
      el.classList.add("lws-hidden");
    }
    for (const el of lwsDoc.querySelectorAll(".QRCard")) {
      el.classList.add("lws-hidden");
    }
  }

  function lwsShowPanel(panel, filename, method, warnings) {
    panel.textContent = "";
    panel.hidden = false;
    const title = lwsEl(
      "strong",
      "lws-panel-title",
      method === "patched-install" || method === "patched-install-converted"
        ? "Installed via Ladybird:"
        : "Finish installing in about:extensions:",
    );
    panel.append(title);
    const steps = lwsEl("ol", "lws-steps");
    const viaPrompt = method === "patched-install" || method === "patched-install-converted";
    const stepTexts =
      viaPrompt
        ? ["Ladybird's install prompt was confirmed and the add-on is installed. You can manage it in about:extensions."]
        : [
            "Open a new tab and type this address:",
            "Click “Install from file”, then pick the downloaded file.",
          ];
    for (const [i, text] of stepTexts.entries()) {
      const li = lwsEl("li", null, text);
      if (i === 0 && !viaPrompt) {
        const code = lwsEl("code", "lws-code", "about:extensions");
        const copyInput = lwsEl("input", "lws-copy-input");
        copyInput.value = "about:extensions";
        copyInput.readOnly = true;
        copyInput.setAttribute("aria-label", "about:extensions address");
        const copyBtn = lwsEl("button", "lws-copy-btn", "Copy");
        copyBtn.type = "button";
        copyBtn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText("about:extensions");
            copyBtn.textContent = "Copied";
          } catch {
            copyInput.select();
            copyBtn.textContent = "Selected";
          }
        });
        li.append(" ", code, " ", copyInput, " ", copyBtn);
      }
      steps.append(li);
    }
    panel.append(steps);
    if (filename) {
      const fileLine = lwsEl(
        "div",
        "lws-filename",
        method === "patched-install"
          ? "Ladybird will install the signed package directly."
          : method === "patched-install-converted"
            ? `A copy of the converted package stays in your Downloads folder: ${filename}`
            : `Downloaded: ${filename} (in your Downloads folder)`,
      );
      panel.append(fileLine);
    }
    if (Array.isArray(warnings) && warnings.length > 0) {
      panel.append(lwsEl("div", "lws-panel-title", "Conversion notes:"));
      const list = lwsEl("ul", "lws-gaps");
      for (const w of warnings) list.append(lwsEl("li", null, w));
      panel.append(list);
    }
  }

  async function lwsRunInstall({ slug, locale, converted, button, badge, panel }) {
    button.disabled = true;
    button.textContent = "Downloading…";
    const response = await lwsSend({
      type: "installAddon",
      identifier: slug,
      locale,
      converted: converted === true,
    }).catch((error) => ({ ok: false, error: { message: String(error?.message ?? error) } }));
    // Attacker F3/F5: never present an interrupted download as saved,
    // and always surface converter warnings.
    const outcome = classifyInstallResponse(response);
    if (outcome.kind === "error" || outcome.kind === "interrupted") {
      button.disabled = false;
      button.textContent = "Try again";
      badge.textContent = outcome.message;
      badge.className = "lws-badge lws-badge-error";
      badge.hidden = false;
      panel.hidden = true;
      panel.textContent = "";
      return;
    }
    button.textContent = outcome.kind === "patched" ? "Installed" : "Saved — finish in about:extensions";
    lwsShowPanel(panel, outcome.filename, response.method, outcome.warnings);
  }

  async function lwsRenderDetail(parsed) {
    const { mount, cta } = findDetailMount(lwsDoc);
    lwsHideNags();
    if (!mount) return;
    // Round-1 attacker F3: React reuses the mount node across SPA
    // navigations. Always tear down stale roots (other slugs and
    // duplicates) before rendering; never accumulate live buttons.
    const existing = reconcileDetailRoot(mount, parsed.slug);
    if (existing) return;
    // Only a genuinely new render invalidates in-flight work. (Incrementing
    // on every observer tick would strand the button at "Checking…":
    // AMO mutates constantly during hydration.)
    const generation = ++lwsGeneration;

    if (cta) cta.classList.add("lws-hidden");

    const root = lwsEl("div", "lws-root");
    root.dataset.lwsSlug = parsed.slug;
    const button = lwsEl("button", "lws-button", "Checking…");
    button.type = "button";
    const badge = lwsEl("div", "lws-badge");
    badge.hidden = true;
    const panel = lwsEl("div", "lws-panel");
    panel.hidden = true;
    root.append(button, badge, panel);
    mount.insertBefore(root, mount.firstChild);

    let stateResponse;
    try {
      stateResponse = await lwsSend({
        type: "getAddonState",
        identifier: parsed.slug,
        locale: parsed.locale,
      });
    } catch {
      if (generation !== lwsGeneration) return;
      button.textContent = "Add to Ladybird";
      button.disabled = false;
      badge.textContent = "Could not reach the extension background. Click to try again.";
      badge.className = "lws-badge lws-badge-error";
      badge.hidden = false;
      button.onclick = () => { root.remove(); lwsRenderDetail(parsed); };
      lwsReportE2e(parsed.slug, "error", button.textContent);
      return;
    }
    if (generation !== lwsGeneration) return;
    if (!stateResponse?.ok) {
      button.textContent = "Add to Ladybird";
      button.disabled = false;
      badge.textContent = stateResponse?.error?.message ?? "Could not check this add-on.";
      badge.className = "lws-badge lws-badge-error";
      badge.hidden = false;
      lwsReportE2e(parsed.slug, "error", button.textContent);
      return;
    }
    const info = stateResponse.addon;
    if (!info.installable) {
      button.disabled = true;
      button.textContent = info.reason ?? "Not supported in Ladybird";
      badge.textContent = info.reason ?? "";
      badge.className = "lws-badge lws-badge-error";
      badge.hidden = false;
      lwsReportE2e(parsed.slug, "unsupported", button.textContent);
      return;
    }
    if (info.state === "installed") {
      button.disabled = true;
      button.textContent = "Installed";
      lwsReportE2e(parsed.slug, "installed", button.textContent);
    } else if (info.state === "update-available") {
      button.textContent = `Update to v${info.version}`;
      button.disabled = false;
      lwsReportE2e(parsed.slug, "update-available", button.textContent);
    } else {
      button.textContent = "Add to Ladybird";
      button.disabled = false;
      lwsReportE2e(parsed.slug, "installable", button.textContent);
    }
    button.onclick = () => {
      lwsRunInstall({ slug: parsed.slug, locale: parsed.locale, converted: false, button, badge, panel }).catch(() => {
        button.disabled = false;
        button.textContent = "Try again";
      });
    };
    // E2e flavor only (no-op stub in release): click-through install.
    lwsMaybeE2eClick(button, parsed.slug);

    // Compatibility analysis fills in the badge asynchronously.
    // Lead round-3 decision: auto-analyze on view only when AMO's
    // file.size <= 15 MB (decimal; see AUTO_ANALYZE_MAX_BYTES in
    // lib/amo-url.js, the single definition); larger packages get an
    // explicit button so viewing a page never silently downloads
    // a big XPI.
    const lwsFillBadge = async () => {
      const progress = lwsProgressBar();
      badge.textContent = "";
      badge.className = "lws-badge";
      badge.hidden = false;
      badge.append(progress.element);
      let analysis;
      try {
        analysis = await lwsAnalyze(
          { type: "analyzeAddon", identifier: parsed.slug, locale: parsed.locale },
          (m) => { if (generation === lwsGeneration) progress.set(m); },
        );
      } catch (error) {
        if (generation === lwsGeneration) progress.element.remove();
        throw error;
      }
      if (generation !== lwsGeneration) return;
      progress.element.remove();
      if (!analysis?.ok) {
        badge.textContent = analysis?.error?.message ?? "Could not check compatibility.";
        badge.className = "lws-badge lws-badge-error";
        throw new Error("analysis failed");
      }
      const report = analysis.report;
      const scanIncomplete =
        report.scanComplete === false || (report.gaps ?? []).some((g) => g.kind === "scan-incomplete");
      if (report.verdict === "works" && !scanIncomplete) {
        badge.textContent = "Compatible with Ladybird";
        badge.className = "lws-badge lws-badge-ok";
        badge.hidden = false;
      } else if (report.verdict === "partial" || scanIncomplete) {
        // Judge item 3: never offer conversion the background would
        // refuse. Ignored-key-only reports are "works" at the
        // analyzer level; double-check here with the same rule.
        // Round 5 (R4-F1): a scan-incomplete gap alone makes the
        // verdict partial ("not fully analyzed") and is listed
        // below, but — like ignored-key — it does not by itself
        // authorize the unsigned conversion (mirrors
        // reportNeedsConversion in lib/analyzer.js, not bundled
        // here, so the rule is replicated with this comment).
        const gaps = report.gaps ?? [];
        const hasConvertible = gaps.some(
          (g) => g.kind !== "ignored-key" && g.kind !== "scan-incomplete",
        );
        if (!hasConvertible && !scanIncomplete) {
          badge.textContent = "Compatible with Ladybird";
          badge.className = "lws-badge lws-badge-ok";
          badge.hidden = false;
          return;
        }
        badge.textContent = "";
        badge.className = "lws-badge";
        badge.hidden = false;
        const head = lwsEl(
          "div",
          null,
          !hasConvertible
            ? "Partial — not fully analyzed:"
            : scanIncomplete
              ? "Some features may not work in Ladybird (scan incomplete):"
              : "Some features may not work in Ladybird:",
        );
        badge.append(head);
        const list = lwsEl("ul", "lws-gaps");
        for (const gap of gaps.slice(0, 6)) {
          list.append(lwsEl("li", null, gap.detail));
        }
        badge.append(list);
        // The converted (unsigned) install is offered only when Ladybird
        // says unsigned installs are allowed (patched Ladybird's
        // management.getInstallPolicy); otherwise it could only fail.
        if (offersConvertedInstall(analysis, { force: lwsE2eForcesConvertOffer() })) {
          const warn = lwsEl(
            "div",
            "lws-convert-warn",
            "The converted package is unsigned: it loses Mozilla's signature, and Ladybird asks you to trust it.",
          );
          const convertBtn = lwsEl("button", "lws-convert-btn", "Install converted (unsigned)");
          convertBtn.type = "button";
          convertBtn.onclick = () => {
            convertBtn.disabled = true;
            lwsRunInstall({ slug: parsed.slug, locale: parsed.locale, converted: true, button, badge, panel })
              .catch(() => {
                button.disabled = false;
                button.textContent = "Try again";
              })
              .finally(() => {
                convertBtn.disabled = false;
              });
          };
          badge.append(warn, convertBtn);
          lwsMaybeE2eConvertClick(convertBtn, parsed.slug);
        }
      } else if (report.verdict === "unsupported") {
        const detail = report.gaps?.find((g) => g.kind === "fatal")?.detail;
        button.disabled = true;
        button.textContent = "Not supported in Ladybird";
        badge.textContent = detail ?? "This add-on cannot run in Ladybird.";
        badge.className = "lws-badge lws-badge-error";
        badge.hidden = false;
        lwsReportE2e(parsed.slug, "unsupported", button.textContent);
      }
    };
    if (shouldAutoAnalyze(info.fileSize)) {
      lwsFillBadge().catch(() => { /* badge is best-effort */ });
    } else {
      // Decimal MB via the shared lib helper: the same unit the
      // AUTO_ANALYZE_MAX_BYTES threshold is defined in.
      const sizeLabel = packageSizeLabel(info.fileSize) ?? "an unknown size";
      const checkBtn = lwsEl("button", "lws-check-btn", "Check compatibility");
      checkBtn.type = "button";
      const note = lwsEl("div", "lws-check-note", `Downloads ${sizeLabel} from AMO to scan the add-on.`);
      checkBtn.onclick = () => {
        lwsFillBadge().catch(() => {
          if (generation !== lwsGeneration) return;
          const retry = lwsEl("button", "lws-check-btn", "Try again");
          retry.type = "button";
          retry.onclick = () => { retry.remove(); lwsFillBadge().catch(() => {}); };
          badge.append(" ", retry);
        });
      };
      badge.textContent = "";
      badge.className = "lws-badge";
      badge.hidden = false;
      badge.append(checkBtn, note);
    }
  }

  function lwsRenderCards() {
    lwsHideNags();
    for (const link of findCardLinks(lwsDoc)) {
      const slug = slugFromCardHref(link.getAttribute("href") ?? "");
      if (!slug) continue;
      const contents = link.closest(".SearchResult-contents") ?? link.parentElement;
      if (!contents) continue;
      // Attacker F3 (cards): a reused card node keeps the previous
      // slug's closure unless the button is re-tagged/replaced.
      if (removeStaleCardButton(contents, slug) === "current") continue;
      const wrap = lwsEl("div", "lws-card-wrap");
      const btn = lwsEl("button", "lws-card-btn", "Add to Ladybird");
      btn.dataset.lwsSlug = slug;
      btn.type = "button";
      const status = lwsEl("span", "lws-card-status");
      status.hidden = true;
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        status.hidden = false;
        status.textContent = "Checking…";
        const parsed = parseAmoUrl(location.href);
        try {
          const response = await lwsSend({
            type: "installAddon",
            identifier: slug,
            locale: parsed?.locale ?? undefined,
            converted: false,
          });
          if (!response?.ok) {
            status.textContent = response?.error?.message ?? "Open the add-on page to install.";
            btn.disabled = false;
            btn.textContent = "Try again";
            return;
          }
          const outcome = classifyInstallResponse(response);
          if (outcome.kind === "interrupted") {
            status.textContent = outcome.message;
            btn.disabled = false;
            btn.textContent = "Try again";
            return;
          }
          status.textContent =
            outcome.kind === "patched"
              ? "Installed via Ladybird."
              : `Saved ${outcome.filename ?? ""} — open the add-on page for about:extensions steps.`;
          btn.textContent = "Saved";
        } catch {
          status.textContent = "Open the add-on page to install.";
          btn.disabled = false;
        }
      });
      wrap.append(btn, status);
      contents.append(wrap);
    }
  }

  function lwsRender() {
    try {
      const parsed = parseAmoUrl(location.href);
      if (!parsed) return;
      if (parsed.kind === "detail") {
        lwsRenderDetail(parsed);
        lwsRenderCards();
      } else {
        lwsRenderCards();
      }
    } catch (error) {
      console.error("lws render failed", error);
    }
  }

  function lwsSchedule() {
    if (lwsScheduled) return;
    lwsScheduled = true;
    const run = () => {
      lwsScheduled = false;
      lwsRender();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 50);
  }

  // LWS-E2E-BEGIN
  const LWS_E2E_ENABLED = __LWS_E2E_ENABLED__;
  function lwsReportE2e(slug, state, buttonText) {
    if (!LWS_E2E_ENABLED) return;
    try {
      globalThis.browser?.runtime?.sendMessage({ type: "lwsE2eReport", slug, state, buttonText }).catch(() => {});
    } catch { /* e2e only */ }
  }
  const lwsE2eClicked = new Set();
  const lwsE2eConvertMode = new URLSearchParams(location.search).get("lws_e2e") === "convert";
  function lwsMaybeE2eConvertClick(button, slug) {
    // E2e converted click-through: armed only by ?lws_e2e=convert on
    // the e2e flavor; clicks the convert button once.
    if (!LWS_E2E_ENABLED || !lwsE2eConvertMode || lwsE2eClicked.has(`convert:${slug}`)) return;
    lwsE2eClicked.add(`convert:${slug}`);
    setTimeout(() => { try { button.click(); } catch { /* e2e only */ } }, 300);
  }
  // The e2e converted leg runs on stock Ladybird, which cannot report
  // its unsigned policy, so only that leg shows the button regardless.
  function lwsE2eForcesConvertOffer() {
    return LWS_E2E_ENABLED && lwsE2eConvertMode;
  }
  function lwsMaybeE2eClick(button, slug) {
    // E2e click-through (round-2 must-fix #5): once per slug, click
    // the real button so the stock verified-download path runs in
    // headless Ladybird and lands in ~/Downloads.
    if (!LWS_E2E_ENABLED || lwsE2eConvertMode || lwsE2eClicked.has(slug)) return;
    lwsE2eClicked.add(slug);
    setTimeout(() => {
      try {
        if (!button.disabled) button.click();
      } catch { /* e2e only */ }
    }, 800);
  }
  // LWS-E2E-END

  const lwsTarget = lwsDoc.getElementById("react-view") ?? lwsDoc.body;
  if (lwsTarget && typeof MutationObserver === "function") {
    new MutationObserver(lwsSchedule).observe(lwsTarget, { childList: true, subtree: true });
  }
  addEventListener("popstate", lwsSchedule);
  setInterval(() => {
    if (location.href !== lwsLastHref) {
      lwsLastHref = location.href;
      lwsSchedule();
    }
  }, 400);

  lwsRender();
}
