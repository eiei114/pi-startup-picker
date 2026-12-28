# Pi SDK 1.10.0 compatibility

`pi-startup-picker` is verified with these exact development/test pins:

- `@earendil-works/pi-agent-core`: `1.10.0`
- `@earendil-works/pi-ai`: `1.10.0`
- `@earendil-works/pi-coding-agent`: `1.10.0`
- `@earendil-works/pi-tui`: `1.10.0`

The published Pi peer dependency ranges remain `*`; the exact versions are not
runtime dependencies. The smoke harness reads the expected versions from
`package.json` (`devDependencies`) and refuses to run when an installed SDK
version does not equal that pin, so this list, the manifest pins and the
committed `docs/verification/pi-sdk-smoke.json` evidence move together.

## API compatibility

### Pi 1.7.0–1.10.0: no extension API migration needed

The [Pi 1.7.0](https://github.com/earendil-works/pi/releases/tag/v1.7.0),
[Pi 1.8.0](https://github.com/earendil-works/pi/releases/tag/v1.8.0),
[Pi 1.9.0](https://github.com/earendil-works/pi/releases/tag/v1.9.0) and
[Pi 1.10.0](https://github.com/earendil-works/pi/releases/tag/v1.10.0) release
notes list breaking changes outside the APIs this extension uses. Pi 1.7.0
removes install telemetry and the `PI_TELEMETRY` environment variable /
`enableInstallTelemetry` setting; Pi 1.8.0 changes `getShellConfig()`
(`commandTransport: "env"` on Git Bash), `SessionManager.open()` default
session directories and renames OpenRouter's chat-completions image API to
`openrouter-chat-images`; Pi 1.9.0 has no breaking changes; and Pi 1.10.0
changes the `codemode` tool's `reachesTools` and adds
`pi.registerPendingNamespace()` / `pi.getPendingNamespaces()`.

This extension registers no tools, imports no TypeBox schemas, uses no codemode,
MCP, image generation, install settings or shell spawning, and never calls
`SessionManager.open()`. Its extension surface is limited to `session_start`,
`ctx.sessionManager.getSessionId()`, `ctx.modelRegistry`, `ctx.ui`,
`registerCommand`, `getAgentDir()`, `DynamicBorder`, `fuzzyFilter` and the TUI
components (`Container`, `Input`, `Spacer`, `Text`, `getKeybindings`), none of
which changed in 1.7.0–1.10.0. The actual-host smoke run at 1.10.0 recorded in
`docs/verification/pi-sdk-smoke.json` passes all cases (`extension_load`,
`happy_path`, `error_path`, `reload_cleanup`, the three `/new` cases and
`host_shell` on `platform: darwin`), so the no-migration conclusion is observed
rather than assumed.

### Pi 1.6.0: cached component render output

The [Pi 1.6.0 release notes](https://github.com/earendil-works/pi/releases/tag/v1.6.0)
list one breaking change for extension components: `render()` now returns
`readonly string[]`, and `Container` returns the same cached array while its
children are unchanged. Extensions that modify render output in place —
including calling `super.render()` in a `Container` subclass and writing into
an embedded component's output — must copy it first.

This package renders only through `Container`'s inherited implementation and
never mutates render output (`extensions/index.ts` and `lib/*.ts` contain no
`render(` override, no `super.render()` call and no in-place write of a rendered
line array). `SearchableModelPickerComponent` extends `Container` and builds its
lines by replacing children through `addChild()`/`clear()` in
`lib/searchable-model-picker.ts`, so `renderChildLines()` recomputes the tree
whenever the child components change, and `ui.custom()` consumes the array
read-only. The 1.6.0 cache therefore cannot hand this extension a stale frame,
and no code change is needed for that breaking change.

Pi 1.6.0 also adds the GPT-6.2 models and changes some provider defaults; those
are host/provider configuration, not extension APIs, and the extension never
hard-codes provider ids or model names. The 1.6.0 smoke run recorded at the time
exercised the reworked component path at 1.6.0 (`extension_load`, `happy_path`,
`error_path`, `reload_cleanup` and the `/new` cases all passed on
`platform: win32`), so the no-migration conclusion was observed rather than
assumed.

### Pi 1.5.0: TypeBox removal for tool schemas

The [Pi 1.5.0 release notes](https://github.com/earendil-works/pi/releases/tag/v1.5.0)
are breaking for packages that register tools: `@earendil-works/pi-ai` no longer
re-exports TypeBox, `Tool.parameters` is any JSON Schema object, and tool
arguments are validated with `@earendil-works/pi-schema` instead of TypeBox's
own validator. TypeBox features outside JSON Schema (`Type.Refine()`,
`Type.BigInt()`, codecs, `Format.Set()` formats) no longer apply to tool
arguments.

This extension registers one command and no tools, and it imports nothing from
TypeBox: `@earendil-works/pi-ai` is used only as a `Model` type, `typebox` stays
a peer range for host compatibility, and no `Type.*` schema is constructed here.
Nothing in this package is passed through tool-argument validation, so the
1.5.0 schema change needs no code migration. The APIs this package does use —
`session_start`, `modelRegistry`, `setModel`, `ui.select`, `ui.custom`, `notify`,
`registerCommand`, `DynamicBorder`, `getAgentDir`, and the TUI components
(`fuzzyFilter` and friends) — are unchanged in 1.5.0.

### Earlier releases

The [Pi 1.2.0 release notes](https://github.com/earendil-works/pi/releases/tag/v1.2.0)
change `before_agent_start` for extension-triggered runs: its event is now a
`messageType` union, and the session is busy while a run starts. This extension
uses `session_start`, not `before_agent_start`, and does not call the affected
session methods, so it needs no migration for those changes. The
[Pi 1.3.0](https://github.com/earendil-works/pi/releases/tag/v1.3.0) and
[Pi 1.4.0](https://github.com/earendil-works/pi/releases/tag/v1.4.0) release
notes list no breaking changes or removals for the APIs used here either.

The searchable picker uses `ctx.ui.custom()` only in TUI mode. RPC and other
non-TUI modes use supported `select()` dialogs. In RPC mode, the startup dialog
is deferred until the initial `session_start` handler settles so the host can
bind RPC input and receive dialog responses. These package-specific paths are
verified in an actual Pi 1.10.0 process; no API substitutions were made
speculatively. The verified template baseline and reusable migration notes are
in [pi-extension-template PR #131](https://github.com/eiei114/pi-extension-template/blob/4b0554151161eae665aa2cdc845a2d7df40e4781/docs/pi-sdk-compatibility.md).

## Verification

`npm run ci` runs typecheck, regression tests, the actual-host smoke harness
(`npm run smoke:pi`), and `npm pack --dry-run`. The harness checks the four exact
SDK pins, starts the installed Pi CLI with an isolated temporary agent
directory, and exercises extension registration (`startup-picker:about` and
`startup-picker:settings`), startup model selection and the handled
`/startup-picker:about` command, malformed RPC input, a second Pi process
selecting the persisted recent model, `/new` with the `showOnNewSession` setting
missing, explicitly off and on, clean process shutdown, and the native
host-shell boundary (PowerShell on Windows, `/bin/sh` on POSIX).

The `/new` cases cancel the ordinary startup picker first, then drive
`new_session` and assert on the extension UI dialogs Pi actually emits: none with
the setting missing or off, and a provider plus model dialog pair when the setting
is on. Every case ends with a real `get_state` read and process exit.

The smoke uses a deterministic offline-only model definition and sends no
inference requests. Pi's CLI, extension loader, RPC handling, lifecycle, and
feature paths are real, not mocked. The committed observations are in
`docs/verification/pi-sdk-smoke.json`; refresh them with
`node scripts/pi-sdk-smoke.mjs --update-curated-report`. CI separately executes
the same smoke harness on every pull request. Contract tests require semantic
responses, verify that missing responses fail assertions, and fail when the four
pins listed above differ from the manifest `devDependencies` or from the
committed report's `sdk_versions`.
