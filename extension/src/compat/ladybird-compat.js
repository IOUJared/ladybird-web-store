/* Ladybird compat shim — injected first into converted add-ons.
 *
 * For every API member the Ladybird 2026.51.1 research probe found
 * unsupported (docs/research/ladybird-api-support.json), this shim
 * defines a stub *only if the member does not already exist*:
 *   - "function" members reject with
 *     Error("<api> is not supported in Ladybird yet") (or, when the
 *     caller passed a chrome-style callback as the last argument,
 *     invoke it with runtime.lastError set — via Object.defineProperty,
 *     because Ladybird's lastError is a getter-only accessor and a
 *     plain assignment silently does nothing there);
 *   - "event" members become no-op events;
 *   - "enum" members become empty objects.
 * Member kinds are generated from the research table by
 * scripts/generate-compat.mjs (do not edit the UNSUPPORTED line by
 * hand). Nested members (devtools.panels.elements.createSidebarPane)
 * get their intermediate objects created. Existing members are never
 * overwritten, every definition is wrapped in try/catch (frozen API
 * objects cannot break the host add-on), and chrome is aliased to
 * browser (or vice versa) only when one is missing.
 * This file is a classic script: no imports/exports, no dependencies.
 */
(function () {
  "use strict";
  var MARK = "__lwsCompatInstalled";
  if (globalThis[MARK]) return;
  try {
    Object.defineProperty(globalThis, MARK, { value: true, configurable: true });
  } catch (e) {
    globalThis[MARK] = true; // defineProperty failed; in-memory flag still set below
  }

  var UNSUPPORTED = {"action":{"openPopup":"function"},"bookmarks":{"create":"function","move":"function","onChanged":"event","onCreated":"event","onImportBegan":"event","onImportEnded":"event","onMoved":"event","onRemoved":"event","remove":"function","update":"function"},"browserAction":{"openPopup":"function"},"browsingData":{"remove":"function","removeCookies":"function","removeDownloads":"function","removeFormData":"function","removeHistory":"function","removeLocalStorage":"function","removePasswords":"function"},"captivePortal":{"canInvokeGuestNetwork":"function","onStateChanged":"event"},"clipboard":{"setImageData":"function"},"commands":{"update":"function"},"contextualIdentities":{"create":"function","get":"function","onCreated":"event","onRemoved":"event","onUpdated":"event","query":"function","remove":"function","update":"function"},"declarativeNetRequest":{"getDynamicRules":"function","getEnabledRulesets":"function","getSessionRules":"function","onRuleMatchedDebug":"event","updateDynamicRules":"function","updateEnabledRulesets":"function","updateSessionRules":"function"},"devtools.inspectedWindow":{"eval":"function","getResources":"function","onResourceContentCommitted":"event","reload":"function"},"devtools.network":{"getHAR":"function","onNavigated":"event"},"devtools.panels":{"create":"function","elements.createSidebarPane":"function","elements.onSelectionChanged":"event","openResource":"function"},"downloads":{"getFileIcon":"function","open":"function","pause":"function","removeFile":"function","resume":"function","show":"function","showDefaultFolder":"function"},"find":{"find":"function"},"history":{"addUrl":"function","deleteRange":"function","deleteUrl":"function","getVisits":"function"},"identity":{"getRedirectURL":"function","launchWebAuthFlow":"function"},"management":{"setEnabled":"function","uninstallSelf":"function"},"omnibox":{"onInputCancelled":"event","onInputChanged":"event","onInputEntered":"event","onInputStarted":"event","setDefaultSuggestion":"function"},"pageAction":{"openPopup":"function"},"pkcs11":{"getModuleInfo":"function","installModule":"function","isModuleAvailable":"function","uninstallModule":"function"},"proxy":{"onError":"event","onRequest":"event"},"sessions":{"getDevices":"function"},"sidePanel":{"close":"function","getLayout":"function","getOptions":"function","getPanelBehavior":"function","open":"function","setOptions":"function","setPanelBehavior":"function"},"sidebarAction":{"close":"function","getPanel":"function","getTitle":"function","isOpen":"function","open":"function","setIcon":"function","setPanel":"function","setTitle":"function","toggle":"function"},"tabGroups":{"Color":"enum","create":"function","get":"function","onCreated":"event","onMoved":"event","onRemoved":"event","onUpdated":"event","query":"function","remove":"function","update":"function"},"tabs":{"captureTab":"function","captureVisibleTab":"function","group":"function","moveInSuccession":"function","print":"function","printPreview":"function","toggleReaderMode":"function","ungroup":"function"},"theme":{"getCurrent":"function","onUpdated":"event","reset":"function","update":"function"},"topSites":{"get":"function"}};

  function makeEvent() {
    return {
      addListener: function () {},
      removeListener: function () {},
      hasListener: function () { return false; },
      hasListeners: function () { return false; },
    };
  }

  // Ladybird's runtime.lastError is a getter-only accessor backed by
  // a closure variable (descriptor {get, enumerable:true,
  // configurable:true}, no setter — ExtensionAPI.js in the installed
  // build), and extension.lastError shares that descriptor. A plain
  // assignment therefore silently does nothing in real Ladybird, so
  // callback-style callers saw lastError === undefined on failure
  // (round-3 attacker R3-F1, verified live). Shadow the property
  // with Object.defineProperty for the duration of the synchronous
  // callback — configurable:true is exactly what permits this —
  // then restore the original descriptor verbatim. Both API roots
  // (browser and chrome) are shadowed: Ladybird builds a separate
  // lastError closure per root, and a callback may read either.
  function lastErrorHolders(roots) {
    var holders = [];
    function add(obj) {
      if (obj !== null && (typeof obj === "object" || typeof obj === "function") && holders.indexOf(obj) === -1) {
        holders.push(obj);
      }
    }
    for (var i = 0; i < roots.length; i += 1) {
      var root = roots[i];
      if (!root) continue;
      add(root.runtime);
      add(root.extension);
    }
    return holders;
  }

  function shadowLastError(holders, err) {
    var records = [];
    for (var i = 0; i < holders.length; i += 1) {
      var holder = holders[i];
      var rec = { holder: holder, descriptor: null, shadowed: false, fallback: false, previous: undefined };
      try { rec.descriptor = Object.getOwnPropertyDescriptor(holder, "lastError") || null; } catch (e) { rec.descriptor = null; }
      try {
        Object.defineProperty(holder, "lastError", {
          value: err, writable: true, enumerable: true, configurable: true,
        });
        rec.shadowed = true;
      } catch (e) {
        // Not configurable/frozen: best effort via assignment (works
        // on plain-data runtimes such as test fakes).
        try { rec.previous = holder.lastError; } catch (e2) { rec.previous = undefined; }
        try {
          holder.lastError = err;
          rec.fallback = holder.lastError === err;
          rec.shadowed = rec.fallback;
        } catch (e2) { rec.shadowed = false; }
      }
      records.push(rec);
    }
    return records;
  }

  function restoreLastError(records) {
    for (var i = records.length - 1; i >= 0; i -= 1) {
      var rec = records[i];
      if (!rec.shadowed) continue;
      try {
        if (rec.descriptor) {
          Object.defineProperty(rec.holder, "lastError", rec.descriptor);
        } else if (rec.fallback) {
          try { rec.holder.lastError = rec.previous; } catch (e) { /* ignore */ }
        } else {
          try { delete rec.holder.lastError; } catch (e) { /* ignore */ }
        }
      } catch (e) {
        // Descriptor restore failed; fall back to restoring a data
        // value if the original descriptor carried one.
        try {
          if (rec.descriptor && "value" in rec.descriptor) rec.holder.lastError = rec.descriptor.value;
        } catch (e2) { /* ignore */ }
      }
    }
  }

  function makeStub(apiName, roots) {
    return function () {
      var err = new Error(apiName + " is not supported in Ladybird yet");
      var last = arguments.length > 0 ? arguments[arguments.length - 1] : undefined;
      if (typeof last === "function") {
        var records = shadowLastError(lastErrorHolders(roots), err);
        try { last(undefined); } catch (e) { /* caller's callback failed; do not mask */ }
        restoreLastError(records);
        return undefined;
      }
      return Promise.reject(err);
    };
  }

  function defineMissing(obj, key, value) {
    try {
      if (obj !== null && (typeof obj === "object" || typeof obj === "function") && !(key in obj)) {
        obj[key] = value;
        return true;
      }
    } catch (e) {
      return false;
    }
    return false;
  }

  function stubValue(kind, apiName, roots) {
    if (kind === "event") return makeEvent();
    if (kind === "enum") return Object.freeze({});
    return makeStub(apiName, roots);
  }

  function stubNamespace(target, path, members, roots) {
    var parts = path.split(".");
    var obj = target;
    for (var i = 0; i < parts.length; i += 1) {
      var part = parts[i];
      if (obj === null || (typeof obj !== "object" && typeof obj !== "function")) return;
      if (!(part in obj)) {
        try { obj[part] = {}; } catch (e) { return; }
      }
      obj = obj[part];
      if (obj === null || (typeof obj !== "object" && typeof obj !== "function")) return;
    }
    var names = Object.keys(members);
    for (var j = 0; j < names.length; j += 1) {
      var member = names[j];
      var kind = members[member];
      var memberParts = member.split(".");
      var holder = obj;
      var ok = true;
      for (var k = 0; k < memberParts.length - 1; k += 1) {
        var mid = memberParts[k];
        if (holder === null || (typeof holder !== "object" && typeof holder !== "function")) { ok = false; break; }
        if (!(mid in holder)) {
          try { holder[mid] = {}; } catch (e) { ok = false; break; }
        }
        holder = holder[mid];
      }
      if (!ok) continue;
      defineMissing(holder, memberParts[memberParts.length - 1], stubValue(kind, path + "." + member, roots));
    }
  }

  function stubTarget(target, roots) {
    if (!target || (typeof target !== "object" && typeof target !== "function")) return;
    var namespaces = Object.keys(UNSUPPORTED);
    for (var i = 0; i < namespaces.length; i += 1) {
      stubNamespace(target, namespaces[i], UNSUPPORTED[namespaces[i]], roots);
    }
  }

  var browserObj = globalThis.browser;
  var chromeObj = globalThis.chrome;
  if (browserObj && !chromeObj) {
    try { globalThis.chrome = browserObj; chromeObj = browserObj; } catch (e) { /* frozen global */ }
  } else if (chromeObj && !browserObj) {
    try { globalThis.browser = chromeObj; browserObj = chromeObj; } catch (e) { /* frozen global */ }
  }
  var roots = [];
  if (browserObj) roots.push(browserObj);
  if (chromeObj && chromeObj !== browserObj) roots.push(chromeObj);
  stubTarget(browserObj, roots);
  if (chromeObj && chromeObj !== browserObj) stubTarget(chromeObj, roots);
})();
