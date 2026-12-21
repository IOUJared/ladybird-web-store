# Lead's GUI verification (2026-12-20)

Done by the lead session on an agent workspace, with `--temporary-profile` and Qt accessibility on
(`QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1`) so the native dialogs could be pressed through AT-SPI.

## Patched Ladybird (local patches, built in `.build/ladybird/Build/release`)

Command: `ladybird --temporary-profile --load-extension <e2e build of the extension> https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/`
(the e2e flavour clicks "Add to Ladybird" by itself).

- `run3.log`: Ladybird showed its native **Add "uBlock Origin"? — Mozilla signed this extension** prompt.
  The prompt was dismissed; the store reported
  `{"kind":"patched-rejected","code":"install-cancelled","message":"Installation cancelled in Ladybird's prompt"}`
  and nothing was installed.
- `run5.log`: the prompt's **Add** button was pressed. The store logged `patched-install … hashMatch:true`, uBlock
  Origin's own background started, and the profile's `InstalledExtensions.json` listed
  `uBlock0@raymondhill.net` 1.78.0 with `verifiedId` set. The installed package's sha256 was
  `47351e2b…6c2d`, identical to AMO's `current_version.file.hash`. `ExtensionInstallDownloads/` was empty afterwards.

## Stock Ladybird 2026.51.1 (`/usr/bin/ladybird`)

The same signed XPI that the stock path saves (fetched from AMO's file URL, sha256 `47351e2b…6c2d`) was installed
through `about:extensions` → **Install from file…** → the file dialog → the native "Add uBlock Origin?" prompt →
**Add**. The profile then listed `uBlock0@raymondhill.net` 1.78.0. This is the manual last step that the store's
stock path asks the user to do.

## Converted (unsigned) package on stock Ladybird 2026.51.1

The round-3 winner's `convertXpi` turned the real uBlock Origin 1.78.0 XPI into an unsigned package
(`META-INF/` signatures removed, `lws-ladybird-compat.js` shim added; `unzip -t` clean). With a profile whose
`config/Settings.json` sets `"extensions.allow_unsigned": true` (the "Allow unsigned extensions" switch in
about:settings → Advanced), **Install from file…** showed "Ladybird can't verify who made this unsigned extension"
with an **I trust this extension** box. After ticking it and pressing **Add**, the profile listed
`uBlock0@raymondhill.net` 1.78.0 `enabled: true, verifiedId: null`, and uBlock's own background started loading its
filter-list assets from its `moz-extension://` origin.
