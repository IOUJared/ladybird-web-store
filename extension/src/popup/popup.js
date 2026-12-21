// Popup: list installed extensions, check AMO for updates and install
// them. The list comes from Ladybird at once (listInstalled is local);
// AMO is only asked by checkUpdates, automatically when the background's
// cached check is stale. Every layout box has a fixed size, so results
// replace text in place instead of resizing the popup.
// All remote strings go through textContent.

function popupEl(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

const AVATAR_COLORS = ["#0061e0", "#7542e5", "#008787", "#c7410a", "#b31882", "#3a7d0a", "#a3601a", "#5b5b66"];

// Per-add-on result of the last update, kept across re-renders.
const popupNotes = new Map(); // id -> { text, tone: "ok"|"error"|"info" }
let popupUpdateIds = [];
let popupUpdateButtons = [];
let popupBusy = false;
let popupBanner = null; // overrides the summary until the next check

function popupSetBusy(busy) {
  popupBusy = busy;
  const check = document.getElementById("check-updates");
  const all = document.getElementById("update-all");
  if (check) check.disabled = busy;
  if (all) all.disabled = busy;
  for (const btn of popupUpdateButtons) btn.disabled = busy;
}

function popupSummary(text) {
  const summary = document.getElementById("summary");
  if (summary) {
    summary.textContent = text;
    summary.title = text;
  }
}

function popupMessage(text) {
  const list = document.getElementById("list");
  list.textContent = "";
  list.append(popupEl("li", "lws-empty", text));
}

function popupCheckedText(checkedAt) {
  if (typeof checkedAt !== "number") return "Not checked yet";
  const minutes = Math.floor((Date.now() - checkedAt) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `at ${new Date(checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

// The letter is always drawn; the icon <img> sits on top of it. Try the
// add-on's own icon, then AMO's, and on a second failure drop the <img>
// so the letter shows. The box has a fixed size, so nothing moves.
function popupAvatar(entry) {
  const name = entry.name;
  const letter = (name.trim().match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  const avatar = popupEl("span", "lws-avatar", letter);
  avatar.style.background = AVATAR_COLORS[hash % AVATAR_COLORS.length];
  const sources = [entry.iconUrl, entry.amoIconUrl].filter(
    (url) => typeof url === "string" &&
      (url.startsWith("moz-extension://") || url.startsWith("https://addons.mozilla.org/") || url.startsWith("https://addons.cdn.mozilla.net/")),
  );
  if (sources.length > 0) {
    const img = popupEl("img", "lws-icon");
    img.alt = "";
    img.decoding = "async";
    img.addEventListener("error", () => {
      sources.shift();
      if (sources.length > 0) img.src = sources[0];
      else img.remove();
    });
    img.addEventListener("load", () => {
      avatar.style.background = "transparent";
      avatar.className = "lws-avatar lws-has-icon";
    });
    img.src = sources[0];
    avatar.append(img);
  }
  return avatar;
}

function popupNoteFor(result) {
  if (result.status === "updated") return { text: `Updated to v${result.version}`, tone: "ok" };
  if (result.status === "saved") return { text: `Saved ${result.filename}`, tone: "info" };
  if (result.status === "up-to-date") return { text: "Already up to date", tone: "ok" };
  if (typeof result.message === "string" && result.message) return { text: result.message, tone: "error" };
  return { text: "Update failed. Please try again.", tone: "error" };
}

function popupRow(entry) {
  const hasUpdate = entry.updateAvailable === true && typeof entry.latestVersion === "string";
  const item = popupEl("li", entry.enabled === false ? "lws-item lws-disabled" : "lws-item");
  const text = popupEl("div", "lws-item-text");
  const amoUrl = typeof entry.amoUrl === "string" && entry.amoUrl.startsWith("https://addons.mozilla.org/") ? entry.amoUrl : null;
  const name = popupEl(amoUrl ? "a" : "span", "lws-item-name", entry.name);
  name.title = entry.name;
  if (amoUrl) {
    name.href = amoUrl;
    name.target = "_blank";
    name.rel = "noreferrer noopener";
  }
  const note = popupNotes.get(entry.id);
  let metaText = `v${entry.version}`;
  let metaClass = "lws-item-meta";
  if (note) {
    metaText = note.text;
    metaClass += ` lws-note-${note.tone}`;
  } else if (hasUpdate) {
    metaText = `v${entry.version} → ${entry.latestVersion}`;
    metaClass += " lws-has-update";
  }
  if (!note && entry.enabled === false) metaText += " · disabled";
  const meta = popupEl("span", metaClass, metaText);
  meta.title = metaText;
  text.append(name, meta);
  item.append(popupAvatar(entry), text);
  if (hasUpdate) {
    const btn = popupEl("button", "lws-btn lws-btn-primary lws-update-btn", "Update");
    btn.type = "button";
    btn.disabled = popupBusy;
    btn.addEventListener("click", () => popupUpdate([entry.id]));
    popupUpdateButtons.push(btn);
    item.append(btn);
  }
  return item;
}

function popupRender(response) {
  const list = document.getElementById("list");
  const all = document.getElementById("update-all");
  if (!response?.ok || !Array.isArray(response.installed)) {
    popupMessage(response?.error?.message ?? "Could not list installed extensions.");
    return;
  }
  popupUpdateButtons = [];
  popupUpdateIds = response.installed
    .filter((entry) => entry.updateAvailable === true && typeof entry.latestVersion === "string")
    .map((entry) => entry.id);
  const count = popupUpdateIds.length;
  if (all) {
    all.hidden = count === 0;
    all.textContent = "Update all";
  }
  if (popupBanner) {
    popupSummary(popupBanner);
  } else if (typeof response.checkedAt !== "number") {
    popupSummary("Not checked yet");
  } else {
    const when = popupCheckedText(response.checkedAt);
    popupSummary(
      count === 0
        ? `All up to date · ${when}`
        : `${count} update${count === 1 ? "" : "s"} available`,
    );
  }
  if (response.installed.length === 0) {
    popupMessage("No other extensions are installed.");
    return;
  }
  list.textContent = "";
  for (const entry of response.installed) list.append(popupRow(entry));
}

async function popupSend(message) {
  try {
    return await globalThis.browser.runtime.sendMessage(message);
  } catch {
    return { ok: false, error: { message: "Could not reach the Ladybird Web Store background script." } };
  }
}

async function popupCheck() {
  if (popupBusy) return;
  const check = document.getElementById("check-updates");
  popupSetBusy(true);
  popupBanner = null;
  if (check) check.textContent = "Checking…";
  popupSummary("Checking addons.mozilla.org…");
  try {
    popupRender(await popupSend({ type: "checkUpdates" }));
  } finally {
    if (check) check.textContent = "Check for updates";
    popupSetBusy(false);
  }
}

async function popupUpdate(ids) {
  if (popupBusy || ids.length === 0) return;
  popupSetBusy(true);
  popupBanner = null;
  popupSummary(ids.length === 1 ? "Updating…" : `Updating ${ids.length} add-ons…`);
  const response = await popupSend({ type: "updateAddons", ids });
  if (!response?.ok || !Array.isArray(response.results)) {
    popupSetBusy(false);
    popupSummary(response?.error?.message ?? "The update could not start. Please try again.");
    return;
  }
  for (const result of response.results) {
    if (result && typeof result.id === "string") popupNotes.set(result.id, popupNoteFor(result));
  }
  const saved = response.results.filter((r) => r?.status === "saved").length;
  if (saved > 0) {
    popupBanner = `Saved ${saved === 1 ? "1 file" : `${saved} files`} to Downloads. Finish in about:extensions → Install from file…`;
  }
  try {
    popupRender(await popupSend({ type: "listInstalled" }));
  } finally {
    popupSetBusy(false);
  }
}

async function popupInit() {
  const response = await popupSend({ type: "listInstalled" });
  popupRender(response);
  if (response?.ok && response.stale === true) await popupCheck();
}

// Patched Ladybird lets an extension with the management permission open
// about:extensions; stock Ladybird refuses, so copy the address instead.
document.getElementById("manage-extensions")?.addEventListener("click", async (event) => {
  const btn = event.currentTarget;
  try {
    await globalThis.browser.tabs.create({ url: "about:extensions" });
    globalThis.close?.();
    return;
  } catch { /* stock Ladybird: fall back to the clipboard */ }
  try {
    await navigator.clipboard.writeText("about:extensions");
    btn.textContent = "Copied — paste in a new tab";
  } catch {
    btn.textContent = "Type about:extensions in a new tab";
  }
});
document.getElementById("check-updates")?.addEventListener("click", () => popupCheck());
document.getElementById("update-all")?.addEventListener("click", () => popupUpdate(popupUpdateIds.slice()));

popupInit();

// LWS-E2E-BEGIN
const LWS_E2E_ENABLED = __LWS_E2E_ENABLED__;
if (LWS_E2E_ENABLED) {
  // E2e flavor only: report the rendered installed-list state to the
  // background (which logs it as an LWS-E2E popup line). The e2e
  // harness opens this page in a tab via runtime.getURL(...).
  setTimeout(() => {
    try {
      const list = document.getElementById("list");
      const empty = list?.querySelector?.(".lws-empty")?.textContent ?? "";
      const status = empty || (document.getElementById("summary")?.textContent ?? "");
      const count = list?.querySelectorAll?.(".lws-item")?.length ?? 0;
      globalThis.browser?.runtime?.sendMessage({ type: "lwsE2ePopupReport", status, count }).catch(() => {});
    } catch { /* e2e only */ }
  }, 3000);
}
// LWS-E2E-END
