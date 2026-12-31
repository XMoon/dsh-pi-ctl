# dsh-pi-ctl

A unified CLI for DeepSeek Harness PiTUI, built for interactive use, installation,
daily management and agent automation. Launches and management use the official DSH entry; Native commands use the
selected Profile's installed Native Client, without a second runtime, implicit
Host startup, or private Session storage access.

[简体中文](README.md) · [Changelog](CHANGELOG.md) · [MIT](LICENSE)

## Prerequisites

- Node.js `^24.22.3` or `>=26.13.1`, Linux, macOS or Windows x64, and an installed DSH.
  Windows Native commands require a same-user local fixed-NTFS Profile.
- Launch requires a Profile with [PiTUI](https://github.com/XMoon/dsh-pi-tui)
  installed and enabled. Use `install` below for first-time setup; launch
  respects PiTUI's backend configuration.
- Native commands additionally require stable PiTUI (>=0.6.0) with Native API 1
  (PiTUI 0.6.0–0.7.x) or Native API 2 (PiTUI 0.8.0+) installed in the selected
  Profile, and an existing same-user daemon.
  The installed [Native SDK](https://github.com/XMoon/dsh-pi-tui/blob/main/docs/user/native-client.md)
  decides DSH runtime and Host wire compatibility; failures retain their actual
  error and nonzero exit. Official launch, management and installation checks
  remain available for older versions independently of Native admission.
  The 0.2.1 `session fork`, `file list`, `interaction`, Schedule/MCP capabilities
  and long-wait behavior require PiTUI 0.7.1; an old SDK missing a method returns
  `CTL_SDK_CAPABILITY` (exit 4). API-2-only capabilities and parameters
  (`queue resume`, `workspace env update` / `workspace env check`,
  `file read` / `file list` `--host-id`,
  `session search` `--archived` / `--expanded` / `--seen` / `--continuation`,
  and schedule `target.create.workspaceId`)
  are refused with `CTL_SDK_CAPABILITY` (exit 4) before RPC on an API 1 Profile.
  Remote Host selection requires Native API 2 with the additive
  `attachRemoteNativeClient`, `loginNativeRemote` and `logoutNativeRemote`
  exports, plus a Host advertising the required Remote identity schema.
  API 1 Profiles retain their Local Native capabilities; a missing Remote
  export returns `CTL_SDK_CAPABILITY` (exit 4) and never falls back to Local.

Recommended pairing for 0.2.1: PiTUI 0.8.1 + DSH `0.4.0-rc.2` on Native API 2;
API 1 Profiles on PiTUI 0.6.0–0.7.x remain supported, including PiTUI 0.7.1 +
DSH `0.3.0-rc.5`.

## Installation

```sh
npm install -g @xmoon76/dsh-pi-ctl
dsh-pi-ctl install
```

With DSH installed, `install` discovers or selects a Profile and checks
published PiTUI releases against the DSH compatibility matrix, actual
runtime and npm metadata. `upgrade --check` previews the recommendation;
`upgrade` installs the compatible version. An exact version or npm tag
such as `next` is optional. When the installed DSH is within the compatibility
window but not yet in the tested list, CTL warns that compatibility is not
guaranteed, prints a rollback command for the current version (rolling back is
not guaranteed issue-free because upgrades may change data formats), and asks
for confirmation (`--yes` skips confirmation prompts while keeping warnings).
Older DSH releases may require upgrading DSH
with its original installation manager, or explicitly selecting a historical
compatible PiTUI version. Before changing DSH runtime or Host protocol, or
first updating a Host that predates the root-owned runtime, finish active work,
back up the Profile and data, explicitly stop the old Host, update, then start
it with the supported pairing. A same-runtime, same-protocol root-owned Host
can remain running during package installation; explicitly run `daemon restart`
to adopt the installed build. See the [PiTUI daemon guide](https://github.com/XMoon/dsh-pi-tui/blob/main/docs/user/daemon.md).
CTL never upgrades DSH or automatically starts, stops or restarts the Host during installation.

```sh
dsh-pi-ctl upgrade --check
dsh-pi-ctl upgrade
dsh-pi-ctl install next
dsh-pi-ctl --profile pi-tui install -- --no-progress
dsh-pi-ctl --json doctor --online
```

Online checks are explicit. In non-interactive use, specify or configure
the Profile and explicitly select any historical version. `--json` is
supported for read-only checks, not the upstream installer output; non-interactive
installs on an in-window untested DSH require `--yes`.
`install`, `upgrade` and `doctor --online` accept `--registry <url>` and
`--compat-matrix-root <url>` to override the npm registry and compatibility
matrix base URLs, or `DSH_PI_CTL_REGISTRY` and `DSH_PI_CTL_COMPAT_MATRIX_ROOT`
(CLI options take precedence). Base URLs must be HTTP(S) without credentials,
query or fragment; the `doctor` options require `--online`. A mirror's
`dist.tarball` may use an independent HTTPS CDN (HTTP is also allowed only
when the registry itself is HTTP).
Smart install accepts `--save-exact`, `--no-progress` and
`--reporter=<mode>` after `--`; use `plugin` for arbitrary pnpm options.
TUI release compatibility does not imply Native SDK/Host compatibility.

### Shell completion (optional)

After installing CTL, load the script for your shell (after `compinit` for Zsh):

```bash
dsh-pi-ctl completion bash > ~/.dsh-pi-ctl-completion.bash
source ~/.dsh-pi-ctl-completion.bash
```

```zsh
source <(dsh-pi-ctl completion zsh)
```

```fish
dsh-pi-ctl completion fish | source
```

Completion offers local CTL command and option names without DSH, a Host, or
network access. It does not complete delegated arguments or resource IDs.
Configure your shell startup files yourself if you want persistent setup.

## Launch PiTUI

```sh
dsh-pi-ctl
dsh-pi-ctl -c
dsh-pi-ctl --session
dsh-pi-ctl tui --session my-project --preset standard
```

No-argument launch requires an interactive terminal. Put CTL global options
before `tui`; following arguments are passed unchanged to official DSH/PiTUI.
Use `tui --help` for upstream help. CTL `--json` is not for delegated commands.

In an interactive terminal on macOS, Linux or Windows, local TUI launches default to
managed fast startup whenever the selected Profile has PiTUI installed and
enabled, it exposes the required internal capability (`supervisorFastOverlay === 1`, available from PiTUI 0.8.1),
and its live read-only projection succeeds. Local development and local package
installs via `link:`, `file:` and `workspace:` are supported, with no exact DSH,
PiTUI or Node version restriction. Fast startup computes and publishes an
immutable overlay through the installed PiTUI package's read-only projection,
then delegates to official DSH launch without Native SDK attach or changes to
the user Profile, Home or patches. Other unsupported platforms, non-TTY
runs, missing capabilities, ineligible projections, and arguments outside the
safely recognized local interactive form fall back silently to full launch.
Set `DSH_PI_CTL_DEBUG=1` to print a sanitized skipped reason to stderr on
those silent fallbacks; the default stays silent.
Global `--no-fast` must precede the route and forces full startup; there is no
`--fast` flag or TOML configuration key.

Repeatable official launcher-prefix `--patch <path>` / `--patch=<path>` values
are kept unchanged and still take precedence over the managed overlay (the
managed `--patch` is inserted before user arguments); only prefix-position
`--patch` enables fast startup. `--`, help/version, config dumps,
`--from-default-profile`, `--profile`, a late `--patch`, conflicting
`--session`/`-c`, `--relogin`, Remote targets and other unknown arguments keep
full launch. Under fast startup, the Supervisor disables all non-startup rows
except rows touched by an explicit CLI `--patch`; Host and Client still load
all plugins, and explicit CLI `--patch` keeps precedence. Use
`dsh-pi-ctl --no-fast` with the original arguments if the outer Supervisor also
needs those rows. Successful fast startup prints no extra stderr notice.

The managed cache is durable at `$XDG_CONFIG_HOME/dsh-pi-ctl/startup-overlays/v1/`
(or `~/.config/dsh-pi-ctl/startup-overlays/v1/` when XDG is unset) and is
independent of `--config`; files are content-addressed, reusable across launches,
and inspected/reused by OSC 7577 Program Resume. New directories are created
with `0700` and same-directory temporary files with `0600`, then published by
atomic `rename`; mismatched or corrupted existing cache content is atomically
overwritten to self-heal. As a private user cache it tolerates dotfiles/stow
symlinks and existing `0755` directories or `0644` files; POSIX rejects only
group/world-writable cache directories (and non-directories). Do not manually
remove it while any Program Resume may depend on it; delete the cache directory
yourself only after confirming no such dependency, since CTL never cleans it
automatically. Preflight cache/helper failures print one short secret-free
diagnostic (no paths, keys, full argv or Profile names) preserving a sanitized
error code (such as `cache:eacces`, `cache:unsafe-permissions` or
`helper-import:err_module_not_found`), and fall through once to full launch.
Windows supports fast startup but does not use OSC 7577.

`daemon`, `web`, `acp` and `plugin` also delegate to the official CLI. Put CTL
global options first; the remaining arguments and exit status belong to DSH.
`plugin` forwards its arguments through DSH's pnpm entry. `acp stdio` requires
an explicit or configured Profile and never prompts or writes CTL output.

## Configuration and connection

On first interactive use, discover installed and enabled PiTUI Profiles in
the effective DSH home. A sole candidate is selected automatically; multiple
candidates require a choice. The default configuration saves the selected
Profile without persisting a resolved implicit default DSH home; temporary
home overrides are not written back. Non-interactive and `--json` invocations require an explicit
or preconfigured Profile. The default configuration is
`$XDG_CONFIG_HOME/dsh-pi-ctl/config.toml`, or
`~/.config/dsh-pi-ctl/config.toml` when XDG is unset. No project-local
configuration search occurs.
Configuration syntax errors report the line, column and a sanitized reason
without echoing TOML contents or credentials.

```toml
profile = "pi-tui-dev"
# dsh_home = "~/.dsh"
# dsh_anchor = "/absolute/path/to/@deepseek-ai/dsh/package.json"
default_host = "lab"

[hosts.lab]
url = "https://lab.example.invalid/dsh/"
```

`--profile` > `DSH_PI_CTL_PROFILE` > `profile`;
`--dsh-home` > `DSH_HOME` > `dsh_home` > official DSH default.
`--config <path>` selects a TOML file (ordinary reads require it to exist). Explicit relative paths are
relative to the invocation cwd. Without `dsh_anchor`, resolve the actual
selected `dsh` on PATH: qualified package-bin symlinks, mise shims, common
POSIX shell shims and recognized package-manager wrappers. Unknown wrappers require an explicit
installed anchor; other installations are not searched. The SDK belongs to
the selected Profile under that DSH home, not the CLI's dependencies.
On Windows, recognized npm/pnpm/Aube/cmd-shim `dsh.cmd` wrappers and mise `dsh.exe` shims
are supported; delegation runs the verified package entry with the selected Node
instead of executing a PATH `.exe` or batch wrapper. Unix delegation
replaces the current process; Windows waits for the official child and returns
its exit code. Windows console Ctrl+C is delivered by the OS; forced process
termination is not graceful interruption.
Use native absolute Host paths (e.g. `C:/work/project`) on Windows for
`workspace create` and `session create --cwd`; paths are passed unchanged.
For a Remote Host, CLI path validation uses the authenticated Host platform
after selection and before mutation: Local keeps the current-OS absolute rule;
Remote accepts POSIX absolute paths, and Workspace paths on a Windows Host
require a fully qualified drive or UNC path (root-relative `\` or `/` paths are
rejected). Schedule `cwd` keeps the Windows absolute grammar. Paths are never
resolved, normalized or probed on the Client.

Host routing uses the same TOML file through `[hosts.<key>].url` and
`default_host`. Host keys are case-sensitive ASCII
`[A-Za-z0-9][A-Za-z0-9_-]*`; `local` is always present as the built-in entry
(optional empty `[hosts.local]`, no `url`) and is the built-in default. Remote
URLs must be absolute HTTP(S) URLs without credentials, query, fragment or
whitespace; a trailing slash is canonicalized while preserving any proxy
prefix. Select one immutable target per operation:
`--host <key|base-url>` (global prefix) > stored `default_host` > `local`.
There is no environment selector or host discovery. An unknown key, malformed
URL or dangling `default_host` is a usage/config error (exit 2), never a silent
Local fallback; an invalid config or target never saves a Profile. A dangling
default remains visible offline in `config get default_host` and can be
repaired with `default_host` unset/set or restoring its Host entry.

```sh
dsh-pi-ctl config set hosts.lab.url https://lab.example.invalid/dsh/
dsh-pi-ctl config get hosts
dsh-pi-ctl config get hosts.lab.url
dsh-pi-ctl config set default_host lab
dsh-pi-ctl config unset default_host
dsh-pi-ctl --host lab host status
dsh-pi-ctl --host https://lab.example.invalid/dsh/ host status
dsh-pi-ctl --host local host status
```

Config views keep the existing scalar fields and add `hosts` (effective
inventory including `local`; source `file` when configured, else `default`) and
`default_host` (stored value or `local`). `config get` accepts `hosts`,
`hosts.<key>`, `hosts.<key>.url` and `default_host`; set accepts scalars,
`default_host` (only an existing registered key, including `local`) and
`hosts.<key>.url`; unset accepts scalars, `default_host` and `hosts.<key>`.
Invalid keys, URLs or shapes exit 2 without echoing credentials or TOML
contents. `hosts.local.url` cannot be set, `hosts.local` cannot be removed,
`hosts.<key>.url` cannot be unset directly, and the current default Host must
be reset before its mapping is removed. All scalar editors (including
interactive Profile selection and install/upgrade Profile persistence) reload
and preserve the latest Host map and unrelated scalars; editing a Host mapping
never touches credential cache or contacts a Host.

Client-local commands (`config`, `completion`, `__complete`, `skills`,
`install`/`upgrade`, `doctor --online` and early `plugin` delegation) ignore
`default_host` and reject an explicit `--host`. `daemon`, `web` and `acp`
remain local-only: an effective Remote target is refused with an actionable
`--host local`; explicit `--host local` is consumed before official
delegation. Bare TUI and `tui`/shortcut launches resolve the target before
Profile selection and forward Remote launches through the installed official
`--profile PROFILE remote CANONICAL_URL ...` path (`--session`, `--preset` and
`--relogin` are forwarded; `-c/--continue` remains refused upstream). Remote
startup, authentication or connection failures exit nonzero and never ensure,
start or retry a Local Host. Explicit `--host local` (or no remote default)
keeps the Local launch unchanged.

Remote credentials are managed only through the installed SDK's public auth
owner; CTL never reads or writes the credential cache or accepts tokens via
argv, environment or config:

```sh
dsh-pi-ctl remote login lab
dsh-pi-ctl remote login lab --relogin
dsh-pi-ctl remote login https://lab.example.invalid/dsh/
dsh-pi-ctl remote logout lab
```

Both commands take an explicit positional key or canonical HTTP(S) URL,
reject `local` and `--host`, and never consult `default_host`. `remote login`
uses hidden TTY credential input owned by the SDK, rejects `--json`, and
passes `--relogin` only when explicitly given. A persisted login returns a
`committed` receipt with the safe remote identity; an already-authenticated
cache returns `ok`. `remote logout` contacts no Host and returns `committed`
for a removed cache entry or `ok` when absent; it may use `--json`. SDK
failure codes are preserved without printing tokens or cache paths. Business
routes never log in automatically; missing or expired credentials require an
explicit `remote login`.

```sh
dsh-pi-ctl config
dsh-pi-ctl config profiles
dsh-pi-ctl config select
dsh-pi-ctl config set profile pi-tui-dev
dsh-pi-ctl config get dsh_home
dsh-pi-ctl config unset dsh_home
dsh-pi-ctl config path
```

Config commands manage only CLI settings. Changing the saved DSH home may
invalidate the saved Profile; check `config profiles` or run `config select`.
Temporary global options or environment overrides do not write back defaults.

```sh
dsh-pi-ctl daemon start
dsh-pi-ctl doctor
dsh-pi-ctl host status
dsh-pi-ctl session list
```

`doctor` reports local runtime and Profile installation facts independently
of Native/Host readiness. It does not select or save a Profile, contact the
network, start a Host, or open a Session. `doctor --json` reports `value.nativeCapabilities.baseline` as `admitted`,
`incompatible` (base SDK contract refusal), or `not-verified`; its
`features["session.search.content"]`, `features["session.fork"]`, `features["file.list"]`, `features["mcp.manager"]`, `features["schedule"]` and `features["workspace.environment"]` are 6 root feature probes, each `sdk-present`, `sdk-missing`, or
`not-verified`. `mcp.manager` is `sdk-present` only when all three root
methods `listMcpServers`, `probeMcpServer` and `restartMcpServer` are functions; `schedule` requires all eight Schedule root methods; `workspace.environment` requires `apiVersion >= 2` and both `updateWorkspaceEnvironment` and `checkWorkspaceEnvironmentResources` root methods. These probes only check SDK method presence (`sdk-present`), not Host readiness or business/index availability. Owned-handle capabilities such as live-query interaction methods and `queue resume`'s `resumeQueue` are not probed by `doctor`; the actual invocation adjudicates them and returns `CTL_SDK_CAPABILITY` (exit 4) when the SDK lacks the method. A disconnected carrier still exits 4. Use the actual operation result. For a known absolute Host path, use `session create --cwd` to create or reuse its Workspace and a member Session.
`value.nativeCapabilities.remoteAttach` independently reports `sdk-present`,
`sdk-missing` or `not-verified` for the `attachRemoteNativeClient` Remote
export; `value.hostTarget` shows the resolved `local` or Remote target.
`doctor` reports the selected target's authenticated Host identity only after a
successful attach. Remote failures preserve SDK codes (for example a missing
export is `CTL_SDK_CAPABILITY`, a Host schema mismatch is
`REMOTE_NATIVE_UNSUPPORTED`); only missing or expired credentials add an
explicit `remote login` hint, and Remote failures never suggest starting a
local daemon.
`doctor --online` explicitly checks release
compatibility; `host status` returns authenticated Host identity and carrier state.

## Session commands

| Command | Meaning |
| --- | --- |
| `session list` | Sessions in Host order; filter by `--workspace ID`, `--running` / `--idle`, `--archived` / `--unarchived` |
| `session search <query> [--content\|--all]` | Metadata search without a content index; `--content`/`--all` optionally take API 2 `--archived <exclude\|include\|only>`, `--expanded`, repeatable `--seen <id>` and `--continuation`; API 2 preserves `available`/`complete`/`progressState` and maps `available: false` to unavailable |
| `session fork <id> [--at-seq <n>]` | Official `forkSession` from the latest or an explicit non-negative source cut; does not open or activate the new target |
| `session info <id>` | Passive Session metadata |
| `session status <id>` | Passive active/running/queue/cursor/pendingInput |
| `session snapshot <id>` | Open/retain one Session, read its complete current snapshot, then release; projections may be unavailable |
| `session attention [ids...]` | Passive pending-input samples; requires explicit IDs, `--workspace ID`, or `--all` |
| `session read <id>` | Passive history page; `--before-seq`, `--through-seq`, `--max-messages`, paired `--min-messages` / `--min-turns`; `--compact` projects canonical records |
| `session deliverables <id>` | Fixed-cut canonical `deliverables/presented` declarations; `--before-seq`, `--through-seq`, `--max-messages`, `--page-limit` (default 10) |
| `session wait <id>` | Idle / input-required / timeout; `--timeout-ms`, `--after-seq`, `--max-messages`; `--compact` or `--no-output` (mutually exclusive) |
| `session wait-any <ids...>` | Independent passive waits on multiple Sessions in one selected Host/Client root; first idle / input-required wins; `--timeout-ms`, `--after-seq`, `--max-messages`, `--compact` / `--no-output` |
| `session send <id> [text]` | One text/attachment submission; queue default, mutually exclusive `--queue` / `--steer`, mutually exclusive text argument or `--stdin`, optional attachments |
| `session resolve <id> <request-id>` | Reconcile original acceptance evidence; `--max-messages`, `--page-limit` |
| `session follow <id>` | Live NDJSON until interrupted or terminal failure; not a cold passive read |
| `session interact <id> [text]` | Explicit live Question/Approval consumer; NDJSON stdin/stdout; optional initial prompt |
| `interaction list <session-id> [--wait-ms <n>]` | Observed-only live-query snapshot; copyable `ref`, not a complete enumeration |
| `interaction answer <ref-json> <answers-json> [--wait-ms <n>]` | Answer one Question by opaque `ref`; waits 5000 ms for observation by default |
| `interaction approve <ref-json> <decision> [--wait-ms <n>]` | Respond to one Approval by opaque `ref`; decision is only `allowed-once` / `rejected` |

```sh
dsh-pi-ctl --json session send "$SID" "Continue"
printf '%s\n' 'Report the current progress first' | dsh-pi-ctl --json session send "$SID" --steer --stdin
dsh-pi-ctl --json session read "$SID" --max-messages 20
dsh-pi-ctl --json session deliverables "$SID" --page-limit 10
dsh-pi-ctl --json session wait "$SID" --timeout-ms 30000
dsh-pi-ctl --json session resolve "$SID" "$REQUEST_ID"
dsh-pi-ctl session follow "$SID"
```

List filters use actual Workspace membership and the global archive set, not cwd;
`--idle` means roster running=false, not request completion. Attention returns
`value.items` with each target's `sessionId` and `result`. Successful samples
contain pendingInput (question/approval/other), running, active and cursor.
An empty pendingInput only describes that sample; failures are not empty results.
Partial failure exits 4 while retaining the successful samples. These reads are
not atomic and do not identify pending requests or answer them.

`session deliverables ID` collects only canonical `deliverables/presented`
declarations within one fixed cut (explicit `--through-seq`, otherwise the first
page's `cursor`). `items` preserves each `(seq, fileIndex)` with `turn`,
`callId`, `path` and optional `description`, alongside `cursor`, `throughSeq`,
`pagesRead`, `hasMore` and `complete`. It never parses assistant text or
arbitrary paths; `hasMore: true` / `complete: false` means older history is
unread, not a complete inventory. Declarations may be inherited from
fork/seeded history and do not prove a file still exists or that this Session
created it. Read bytes with `file read`; stored images use their separate
reference via `attachment read`.

`session read ID --compact` and `session wait ID --compact` project already-returned canonical
event records only when the result is `kind: "ok"`, and set `value.compact: true`; default
read/wait routes, arguments, JSON, exit codes and RPC counts stay unchanged. Projection skips
`transient`, keeps each original-order `{ seq, time, type }` plus any present
`surfaceOp` / `sourceEventSeqs` / `ignorable`, then the exact per-event fields: `user/message`
(`role`/`id`/`sourceKind`/`text`/lightweight `nonTextBlocks`), `assistant/message`
(`turn`/`step`/`role`/`id`/`text`/`toolCalls`/`omittedBlocks`/`usage`/`interrupted`),
`tool/call`, `tool/result` (`turn`/`step`/`role`/`id`/`toolCallId`/`isError`/`text`/
`nonTextBlocks`/`error`, with `toolCallId` only from `data.message.toolCallId`),
`deliverables/presented`, and `turn/*`, `step/*`. Text blocks join with `'\n'` and message text
is not truncated; tool `arguments` are capped at 512 UTF-16 code units and `tool/result.text`
at 4096 UTF-16 code units without splitting a surrogate pair, adding `argumentsTruncated` /
`textTruncated` only when actually truncated. `reasoning`, assistant `image` and similar blocks
aggregate into `{ type, count }` `omittedBlocks`; image/file summaries retain only `type` plus
`attachmentId`/`name`/`mediaType`/`offloaded`, never raw bytes, `stream`, `replayState`, `meta`
or a synthesized `stopReason`. Other or malformed payloads become `dataOmitted: true` (with
finite integer `turn`/`step` when present). This is a view, not the raw Journal or a total byte
limit; `cursor`/`hasMore`/`reason`/`state`/`output.truncated` keep their original values.

`session wait ID --no-output` conflicts with `--max-messages` and `--compact` (rejected before
attach) while allowing `--after-seq`. It sends the official legal `maxMessages: 1` and returns
`{ kind: "ok", value: { reason, state, outputOmitted: true } }` with `output` omitted, leaving
the stopping cut and 0/5/6 exits unchanged. It reduces stdout only and does not promise an
output-free or constant-size wire body.

`session wait-any <ids...> [--timeout-ms <n>] [--after-seq <n>] [--max-messages <n>] [--compact | --no-output]`
deduplicates IDs in input order and issues one independent passive `waitSession` per Session in
the same Client; it does not open Sessions, add a Host batch RPC, or cancel an Agent/Job.
`--timeout-ms` applies to every target (not a serial total), and `--after-seq` applies per
target. The first `ok` result with reason `idle` or `input-required` becomes the locked winner,
then only remaining local reads are aborted. A winner returns
`value = { sessionId, reason, items }`; `items` are input-ordered
`{ sessionId, disposition, result }` with disposition `completed`, `cancelled-after-winner`
or `cancelled-by-caller` only when the SDK explicitly returns `NATIVE_READ_CANCELLED` /
`NATIVE_READ_NOT_DISPATCHED` after the abort source was fixed; real failures and completed
results are retained. Exit 0 for an idle winner, 6 for input-required; with no winner and all
timeouts exit 5 (`value = { reason: "timeout", items }`); any failure exits 4
(`CTL_WAIT_ANY_FAILED`, retaining `items`). With no winner, a parent interrupt after any
`waitSession` is launched returns `unavailable` / `CTL_INTERRUPTED` (130/143) with actual
`items`; before launch
it returns `not-dispatched` / `CTL_INTERRUPTED`, `message: "Interrupted before dispatch."`,
`value.items: []`, plus `value.admissionFailure: errorResult(error)` if execution threw. Launch
means this command called `waitSession`, not a Host dispatch count. A locked winner is still
returned; the existing `interrupted` exit precedence applies 130/143. `--compact` / `--no-output`
apply the same per-target projection as single-target wait.

The Native SDK floor remains `>=0.6.0`, but an old SDK's local transport may still cut one
official wait at the client HTTP header timeout (about 300 seconds). CTL does not split waits,
reconnect/retry, or alter the official stopping cut; use PiTUI 0.7.1 or an actually released SDK
containing the Local long-wait transport fix when a longer single wait is needed, rather than
guessing from version numbers. `--no-output` only reduces stdout and does not change this limit.

Without `--parent`, passive commands do not open or activate Sessions. Snapshot/send/follow retain only
this invocation's own Session reference. Closing or Ctrl-C does not cancel
the Agent. Snapshot preserves the official current projection or unavailable reason
without waiting or inventing missing values. The CLI never answers approvals/questions automatically or retries writes.
There is no `send --wait`: Session idle does not prove a specific prompt
completed.

`session info/status/read/deliverables/send/cancel CHILD --parent PARENT` explicitly
retains the supplied parent, discovers its current direct continuable child
and addresses that child in the same Client generation. Discover actual IDs
with `subagent list PARENT`. These reads are not purely passive with
`--parent`. Missing/diagnostic addresses are unavailable; one-shot, external,
nested and stale addresses are not supported. Child send accepts text and
images only, checks the child's own archive membership and preserves the
SDK admission receipt; cancel is admission only. Child request resolution
is unsupported; never resend an unknown child prompt.

### Live interaction

Use `--system-prompt-file <path>` for a literal UTF-8 SystemPrompt append and/or `--mcp-servers-file <path>` for an SDK-shaped nonempty JSON array of stdio/HTTP MCP declarations. A scope-only invocation needs neither callbacks nor an initial prompt. Contributions belong to this handle; acquisition failure does not fall back, loss ends interaction, and detach is not Host quiescence. Configuration files are local and are not output frames.

Run `dsh-pi-ctl session interact "$SID" --questions --approvals "Continue"`
with a bidirectional pipe. Enable only the callbacks you intend to handle.
Omit text and attachments to observe and answer deliveries without submitting
a prompt. Initial text, `--attachment` and `--queue`/`--steer` use the same
submission contract as send; stdin is reserved for NDJSON, not prompt text.

A `delivery` frame carries a fresh local `deliveryId`, exact Session and
official Question or Approval fields (callId when present). It may arrive
before `ready`. Write one JSON object per line, using the observed ID:

```json
{"type":"question-answer","deliveryId":"<deliveryId>","answers":[{"id":"<questionId>","selected":["<offered label>"]}]}
{"type":"approval-response","deliveryId":"<deliveryId>","outcome":"rejected"}
{"type":"close"}
```

Question answers may include `custom`; respect the original options and
intent. Approval requires an explicit user decision: `allowed-once` or
`rejected`, never permanent permission. `answer-supplied` is local delivery,
not a Host commit. `revoked` invalidates that delivery; `answer-refused`
or `input-error` permits correcting input without dispatching it. Never
reuse a delivery ID across processes. Initial `request-id` is minted only;
`prompt-result` retains the actual admission or unknown receipt. The same
follow frames expose subsequent official events. No idle-based exit or
automatic answers; only SDK-delivered live requests are supported, not all
historical pending requests. Close, EOF, SIGINT and SIGTERM release local
ownership without cancelling Host work. A broken output stream preserves
any known write receipt on stderr; unknown remains exit 3.

### Cross-process live-query interaction

The top-level `interaction` command group uses the SDK's live-query receiver
without changing `session interact` or its default callbacks mode:

```sh
dsh-pi-ctl --json interaction list "$SID" --wait-ms 5000
dsh-pi-ctl --json interaction answer "$REF_JSON" "$ANSWERS_JSON" --wait-ms 5000
dsh-pi-ctl --json interaction approve "$REF_JSON" allowed-once --wait-ms 5000
```

`interaction list` returns only the SDK's `completeness: "observed-only"` snapshot.
Each copyable `ref` carries `scopeId`, `instanceId`, `sessionId`, `kind`, `eventId`
and optional `callId`; it never contains `clientId`, a Cookie or other private
fields. This is not complete enumeration: an empty array does not prove that no
interaction is pending. `answer` takes
`{"answers":[{"id":"<questionId>","selected":["<offered label>"],"custom":"..."}]}`
(`custom` optional); `ref` and answers are strictly validated before attach and
forwarded unchanged, without inventing `callId`. `approve` accepts only
`allowed-once` or `rejected` (never `always`). `answer`/`approve` first wait up to
`--wait-ms` (default 5000) for the SDK to observe pending interactions, then call
the authoritative SDK respond method; the `ref`'s `scopeId`/`instanceId` are the
expected attach target identity.

`acknowledged-unconfirmed` (exit 0) means the Host acknowledged `$events/result`,
**not** a winner guarantee; verify settlement with `session status`, `session read`
or `session follow`. `not-observed` and `revoked` exit 1; `unknown` exits 3 and must
never be retried. A missing SDK method returns `CTL_SDK_CAPABILITY` (exit 4).
These commands do not close full X1 passive enumeration or a strong winner receipt,
and do not support X1-C cross-process continued Question responses.

## Session and Workspace management

`session create [--workspace ID | --cwd /host/path] [--preset ID] [--id ID] [--title TEXT]`
creates a Session. With `--cwd`, the Host canonicalizes the path and creates
or reuses its Workspace, then creates a member Session. Host paths are passed
verbatim, not resolved against the CLI filesystem. Without a location, the Host
chooses its default without a membership guarantee. The cwd JSON result retains
the committed Workspace result in `workspace`; an unresolved Workspace
(`phase: "workspace"`) prevents Session creation. Session failure does not
roll back a Workspace commit. `--title` is validated as nonempty before attach;
only after the original create returns `committed` does the same Client call one
owned rename for the actual `sessionId` (which may differ from `--id`): archive
admission still applies, only that actual Session is opened, and there is no
retry or rollback. A committed rename returns `value: { sessionId, title, seq }`
(Host-normalized title/seq) and optional `workspace`; any non-committed rename
retains its original kind/code/message plus `phase: "rename"`, `sessionId`,
`creation` (the original committed create receipt) and optional `workspace`,
with that rename result's exit code (`unknown` 3 takes precedence over a signal).
A phase-2 throw also retains `phase`/`sessionId`/`creation` and optional
`workspace`, using the original `errorExit` classification. Omitting `--title`
leaves the route, RPC count and receipt shape unchanged. On stdout EPIPE, a
`phase: "rename"` result with `creation.kind === "committed"` is treated as a
write receipt on stderr.
`workspace list [--path <host-path>] [--no-sessions]` returns the official
registry, membership and global archive/pin sets. `--path` is validated before
attach as an absolute Host path (no resolve, case-fold, stat or normalization)
and matched as an exact string against the official `item.path`; no match yields
`items: []`. `--no-sessions` projects each item to
`{ workspaceId, path, title, sessionCount }` (`item.sessionIds.length`), preserving optional
`environmentId` and `additionalPaths` when supplied by the Host (both keys stay absent when
omitted). Global
`archivedSessionIds` / `pinnedSessionIds` stay verbatim and are never filtered.
`workspace create /host/path` creates or reuses a Workspace and preserves optional
`environmentId` when supplied by the Host.

`workspace env update <environment-id> <paths...>` replaces the saved environment directory
list through the official `updateWorkspaceEnvironment` (the first path is the main directory);
the environment id and paths must be nonempty, and paths are never stat'ed, resolved or
deduplicated on the Client. Local and Remote targets validate paths under the Workspace
Host-path rules before attach / after authenticated selection respectively (Windows Hosts
require fully qualified drive or UNC paths); API 1 or a missing method returns
`CTL_SDK_CAPABILITY` (exit 4) without a write RPC; `committed` exits 0, `rejected` exits 1,
and `unknown` exits 3 without retry. `workspace env check [paths...]` passively checks
unavailable candidate directory paths through the official
`checkWorkspaceEnvironmentResources`; it accepts an empty list (`resources: []` sent verbatim
to the Host) and relative candidate paths such as `.`, with no local/Remote absolute-path
rejection, returning `value.unavailable` verbatim; API 1 or a missing method returns
`CTL_SDK_CAPABILITY` (exit 4).

`session fork <id> [--at-seq <n>]` calls the official `forkSession` to create a new
Session from the source Session's latest cut or an explicit non-negative source
sequence cut; `--at-seq` must be a non-negative safe integer or the command fails
with exit 2 before attach. The Host validates the source cut, migration and
constraints; the CLI does not open or activate the new target, auto-rename it,
or retry. `committed` returns the actual new `sessionId`; `published-with-error`
exits 3 and retains `sessionId` and optional `workspaceId`; `unknown` exits 3
and must not be retried. A missing `forkSession` returns `CTL_SDK_CAPABILITY`
(exit 4); `doctor --json` reports `features["session.fork"]` as `sdk-present`,
`sdk-missing`, or `not-verified`.

`session rename ID TITLE`, `session archive ID`, `session unarchive ID`
and `session cancel ID` use the official management routes. Archive neither
deletes a Session nor stops activity; cancel's accepted result is admission
only. Create's published-with-error preserves the real published Session id
and exits 3; do not treat it as a failed creation. Committed means the actual
acknowledged mutation.
Ordinary Session writes (send, rename, queue mutations, configuration selection,
command execution) read the official archive set before opening the Session.
Archived or unavailable archive facts refuse the write; explicitly unarchive
first. Reads and explicit stop controls remain available. This is CLI admission,
not an atomic cross-Client write fence.

## Work management

`queue list ID` returns official Session state (null queue for a cold Session).
`queue edit ID ITEM TEXT`, `queue remove ID ITEM`, and `queue steer ID ITEM`
address the queue item's id (not rpcId). Accepted is admission only; reread
state for the actual result.
Edit only replaces a currently queued text-only item. Attachment-bearing,
nonqueued, missing or unreadable items are refused. The check uses an official
pre-write snapshot, not a concurrent CAS.
`queue resume ID` resumes a stopped pending inbox through the official `resumeQueue`
(admission only, not completion) as an archive-gated owned-handle write: it reads the
archive set before opening, refuses archived Sessions (`CTL_SESSION_ARCHIVED`, exit 1), returns
`CTL_SDK_CAPABILITY` (exit 4) on API 1 or a missing `resumeQueue`, and never retries
`unknown` (exit 3). It adds no `--parent` option.

`job list ID` obtains one official whole-set roster of Session-owned and
unowned Jobs. Under DSH `0.4.0-rc.2` (Native API 2), `observeJobs` lists only
non-attached (detached) Session-owned and unowned jobs; attached foreground
jobs are omitted until detach. `job follow ID JOB [--from BYTE]` emits opened/output/status
NDJSON. `job logs ID JOB [--from BYTE]` releases observation once it reaches
the opening output.total, preserving whole frames (which may include later
bytes; not an exact truncation). Both retain absolute UTF-8 offsets, next,
lossy and gapBefore; neither auto-resumes. Terminal status is the official
projection, not proof of lossless output or OS resource exit.
`job stop ID JOB` requests kill, not confirmed termination.
`subagent list ID [--running]` filters descendants only after the first snapshot
is `ok`, keeping `entry.kind === "diagnostic"` or `entry.activity === "running"`
and preserving `parentSessionId`, `parentAvailable` and non-`ok` failures. A
diagnostic row or `parentAvailable: false` does not mean not running, and
`--running` is not completion evidence. `subagent follow ID` has no such flag
and still streams whole descendant snapshots, retaining the parent Session;
follow emits NDJSON until interruption or terminal failure. Child control requires the explicit parent address described above. Closing observations does not
stop Host work.

## Host MCP manager

`mcp list` reads the complete Host MCP manager roster: configured entries, plugin-registered
entries and retained cleanup records. A `configured: false` record is retained cleanup after
entry removal, not configuration-source information. Unavailable or stale results stay as-is
and never become an empty array.

`mcp probe <name>` runs one independent Host probe without requiring a live connection or
pre-reading the roster to filter the name; the literal name is passed to the Host. It preserves
`ok: true` with `serverInfo` / `toolNames` / `truncated` / `durationMs`, or `ok: false` with
`stage` / `message` / `durationMs`, alongside independent `closeConfirmed` and optional `cleanupError`.

`mcp restart <name>` requests one Host manager remount. `accepted` is admission only, not
`connected`, and `unknown` is never retried; re-read `mcp list` to observe state. It does not
restart the Host, open Sessions, or change global config or OAuth, and is independent of the
per-handle `session interact --mcp-servers-file` scoped MCP declarations. Results never include
credentials, commands, URLs, env or headers.

```sh
dsh-pi-ctl --json mcp list
dsh-pi-ctl --json mcp probe 'local-tools'
dsh-pi-ctl --json mcp restart 'local-tools'
```

## Host Schedule management

`schedule limits`, `schedule catalog`, `schedule list [--active|--inactive] [--limit N] [--offset N]`,
`schedule read ID` and `schedule history ID [--limit N] [--before CURSOR]` are passive reads that never
open a Session. `history --limit` defaults to 20 and accepts 1-100 (otherwise exit 2 before attach);
`--active`/`--inactive` conflict. Unavailable, unsupported or stale results stay as-is (exit 4) and never
become an empty list.

`schedule create --title TEXT (--prompt TEXT | --stdin) --timing JSON [--target JSON]` and
`schedule edit ID [--title TEXT] [--prompt TEXT | --stdin] [--timing JSON] [--target JSON] [--active true|false] [--expected-updated-at ISO|null]`
use the official Schedule routes. `--timing` is strict JSON: one of the seven `NativeScheduleTiming`
shapes `{"kind":"after","after_seconds":60}`, `{"kind":"at","at":"2026-12-31T00:00:00Z"}` or
`{"kind":"at","at":{"date":"2026-12-31","time":"09:00","time_zone":"UTC"}}`, `{"kind":"every","every_seconds":120}`,
`{"kind":"daily","daily":{"time":"09:00","time_zone":"UTC"}}`,
`{"kind":"weekly","weekly":{"time":"09:00","time_zone":"UTC","weekdays":[1,3,5]}}`,
`{"kind":"cron","cron":{"expression":"0 9 * * *","time_zone":"UTC"}}` or `{"kind":"rrule","rrule":"FREQ=DAILY;BYHOUR=9"}`.
`--target` is `{"kind":"session","sessionId":"..."}`, `{"kind":"new_once","create"?:{...}}` or
`{"kind":"new","create"?:{...}}`; `create` accepts optional `workspaceId`, absolute Host `cwd`, or
`agentPreset`. `create.workspaceId` and `create.cwd` are mutually exclusive, and `workspaceId` must be
a non-empty string. Unknown fields, invalid shapes, both `workspaceId` and `cwd`, or an empty
`workspaceId` exit 2 before attach. On an API 1 Profile, `create.workspaceId` returns
`CTL_SDK_CAPABILITY` (exit 4) before sending the write. `edit` needs at least one patch field and sends only the supplied fields;
the CLI never guesses or synthesizes `expectedUpdatedAt`. CAS uses an `updatedAt` from a real prior
`read`/`list`/`catalog` (`--expected-updated-at null` sends null); conflicts stay `rejected` (exit 1)
without retry, and `unknown` exits 3 without retry.

`schedule run ID` requests one immediate delivery admission only; `accepted` (human text adds
`(acceptance only)`) is not a completed Turn and does not prove delivery. Pending/not-found refusals
exit 1; unknown exits 3. There is no `schedule delete`, `schedule watch`, bulk operation or local
scheduler. Missing SDK methods return `CTL_SDK_CAPABILITY` (exit 4); `doctor --json` reports
`features["schedule"]` as `sdk-present` only when all eight root methods exist.

```sh
dsh-pi-ctl --json schedule limits
dsh-pi-ctl --json schedule list --active --limit 20
dsh-pi-ctl --json schedule create --title 'Nightly report' --prompt 'Summarize the build.' \
  --timing '{"kind":"daily","daily":{"time":"09:00","time_zone":"UTC"}}'
dsh-pi-ctl --json schedule edit "$SCHEDULE_ID" --active false \
  --expected-updated-at '2026-12-26T00:00:00.000Z'
dsh-pi-ctl --json schedule run "$SCHEDULE_ID"
dsh-pi-ctl --json schedule history "$SCHEDULE_ID" --limit 20
```

## Runtime configuration

`model list`, `preset list` and `permission list` each read their independent
official catalog. `model get ID`, `preset get ID`, `permission get ID` and
`plan get ID` return only the corresponding actual Session projections;
absent fields do not become defaults.

`model set ID PROVIDER MODEL [--reasoning-effort ID]`, `preset set ID PRESET`,
`permission set ID PRESET`, and `plan set ID on|off` use their official
mutation routes. Model selection intrinsically attempts to save the Host's
default model; a commit does not confirm that save. A pending Plan result can
mean accepted but not applied; preserve actual active/pending fields.
`session policy ID` independently reads live-only approval/sandbox policy;
cold Sessions are unavailable, and missing services do not imply defaults.
There is no policy writer.

## Commands, skills, files and attachments

`command list ID` and `command run ID '/literal command'` use the official
Host catalog and execution route; `skill list ID` returns descriptors only.
Invoke skills via `session send ID '/skill-name ...'`. Completed preserves the
official commandId and success/error; not-matched has no fabricated id;
unknown is never retried.

Both send and command run accept repeatable `--attachment '<JSON>'`.
Paths are local to the CLI; image MIME must be explicit, and file names default
to basename. Local bytes are read before attachment to the Host, which owns
staging and authorization. Parts retain argument order; send's text precedes
attachments and may be omitted for attachment-only input. The SDK refuses
file-bearing input for a known native child.

```sh
dsh-pi-ctl --json session send "$SID" "Inspect these" \
  --attachment '{"type":"image","path":"photo.png","mediaType":"image/png"}' \
  --attachment '{"type":"file","path":"report.bin","name":"report.bin"}'
dsh-pi-ctl --json command run "$SID" '/inspect' \
  --attachment '{"type":"file","path":"report.bin"}'
dsh-pi-ctl --json file list "$SID" '/host/project'
dsh-pi-ctl --json file list "$SID" '/host/project' --host-id 'host-b'
dsh-pi-ctl --json file read "$SID" '/host/project/reports/data.bin' --offset 0 --length 4096
dsh-pi-ctl --json file read "$SID" 'reports/data.bin' --base-file '/host/project/README.md' --offset 0 --length 4096
dsh-pi-ctl --json attachment read "$SID" "$IMAGE_REF_JSON"
```

`file list ID HOST_PATH [--host-id ID]` passively lists direct children of a
Host directory and returns the official `{ path, entries, truncated }`. On
Native API 2, `HOST_PATH` is an absolute Host directory path and `--host-id`
selects a non-local execution Host (omit it for the local Host); the Host
adjudicates path syntax and permissions, and the CLI does not resolve or reject
Host paths against Client cwd. On Native API 1, existing path behavior remains
(explicit `"."` is the workspace root) and `--host-id` returns
`CTL_SDK_CAPABILITY` (exit 4) before any RPC. `truncated: true` means the listing is incomplete. Entry
`type` is `file`, `directory`, or `other`; symlink/`other` types do not imply
`file read` permission. There is no recursive, search, stat, watch, or bulk
listing.

`file read ID HOST_PATH [--host-id ID --base-file PATH --offset N --length N]`
delegates paths and ranges to the Host. On Native API 2, `HOST_PATH` is an
absolute Host file path, or a relative path resolved from an explicit absolute
`--base-file`; `--host-id` selects a non-local execution Host (refused with
`CTL_SDK_CAPABILITY`, exit 4, before RPC on Native API 1), and Host paths are not
validated against Client-OS absolute rules. `attachment read ID REF_JSON` accepts the full
official image reference, not just an id. Both are passive and emit base64
data with encoding: base64 and SDK metadata. Neither auto-pages nor overwrites
local files. Not-dispatched proves the business call was not sent, not that
any staged bytes have been immediately removed.
The global `--host` option selects the DSH endpoint (configured alias or URL),
while `file --host-id` is the official execution Host id passed literally to the
selected DSH Host; they are different owners and never substitute for each
other. Attachment paths remain Client-local files read before upload; Host
file paths are passed unchanged and authorized by the Host.

`subagent models get` reads effective/inherited/writable/revision;
`subagent models set --enabled true --allowed-models
'[{"provider":"provider-id","model":"model-id"}]'` uses one original capture
in the same Client to write both fields once. Disabled may use an empty array.
Confirmed is official confirmation; accepted-unverified (exit 3) is neither
failure nor confirmation; conflicts are not retried. This setting affects
future fresh top-level Sessions, not existing Agent policy.

## Agent and scripting contract

Agents using CTL should install its bundled skill first and sync it after
upgrading the CLI:

```sh
dsh-pi-ctl skills install --agent universal  # DSH, Codex, OpenCode, ...
dsh-pi-ctl skills install --agent claude-code
dsh-pi-ctl skills update
dsh-pi-ctl skills
dsh-pi-ctl skills show
dsh-pi-ctl skills show --files
```

`skills show --files` lists `SKILL.md` and `references/*.md`; `skills show <relative-file>`
reads any listed relative file (defaulting to `SKILL.md`) as UTF-8 text; explicit `--json`
returns `{ path, encoding: 'utf8', data }`. `show`/`--files` read only the requested file or
directory listing on demand without hashing the whole bundle, and tolerate packaged symlinks. Install and update manage this multi-file skill
directory and its `files` installation marker from the current CLI package, migrate existing
single-file installations smoothly via `skills update`, offline and without DSH. They do not
promise live reload by a running agent.
User scope defaults to `~/.agents/skills` (Universal) or `~/.claude/skills`
(Claude Code). Repeat `--agent` to select both, use `--scope project` for the
corresponding Git project directory, or specify `--dir <skills-root>` (repeat
the custom root for future management). `skills uninstall --agent universal`
removes only an unmodified CTL-managed copy. Modified or unmanaged directories
are never overwritten or removed; back them up or move them aside manually.
Plural `skills` manages the local agent skill, unlike Host `skill list ID`.

One-shot business and config commands default to readable text on a TTY and
one-line JSON when redirected or piped. `--json` explicitly selects JSON,
retaining SDK `kind/code/message/requestId/value`. Official delegation and
the installer retain upstream output.
Send reports the official minted requestId on stderr before dispatch, not
an acceptance ACK. Acceptance proves admission only. Unknown means the
outcome is not proven: preserve the original id, reconcile ordinary Sessions via resolve, and
**never automatically resend**. Read preserves cursor/records/hasMore, wait
preserves reason/state/output/truncated.

Default search matches Session ID, title, cwd, and the official member
Workspace name or path by case-insensitive substring, returning
`value.items`. `--content` uses the official message index and preserves
snippets and hasMore; on Native API 2 it also passes through `available` and
`complete` plus `progressState` (omitted when absent), and `available: false` maps to `unavailable` /
`CTL_SEARCH_UNAVAILABLE` (exit 4), never an empty result. API 1 results without
those fields stay unchanged. `--all` retains the independent result envelopes
in `value.metadata` and `value.content`; either failure returns a nonzero exit,
not an empty list, and an unavailable content result keeps the successful
`value.metadata` envelope.
`--archived <exclude|include|only>`, `--expanded`, repeatable `--seen <id>` and
`--continuation` apply only to content search and require `--content` or `--all`
(otherwise exit 2 before attach); under `--all` they affect only the content leg and leave
metadata search unchanged. On API 1 any new option returns `unsupported` /
`CTL_SDK_CAPABILITY` (exit 4) without calling `searchSessions`, while `--all` still preserves
the successful `value.metadata`; `--content`/`--all` without new options stay unchanged on
both API 1 and API 2.

Follow always emits NDJSON, one typed frame per line:

- `baseline`: complete current cut (entries, revision, hasMore, snapshot).
- `state`: actual state changes, possibly at the same revision.
- `append`, `settle-assistant`: official journal deltas, with attemptId/entry
  for settlement.
- `error`: terminal failure and result; `end`: local interruption.

Neither state nor baseline invents a new durable event. A lost generation
does not resume old handles; explicitly reconnect for a new baseline.
Follow does not exit on idle. Exit codes: 0 success/admission, 1 explicit
business failure, 2 arguments/configuration, 3 unknown/accepted-unverified/partial publication, 4 runtime/Host/
connection/incompatibility/stale or local output failure, 5 wait timeout, 6 input required,
130/143 SIGINT/SIGTERM. A known unknown takes precedence over the signal
exit; a known write result is preserved when cleanup fails (reported on
stderr). If stdout fails, the CLI makes a best-effort report of the actual
JSON write receipt on stderr, retaining the original outcome classification. Never resend solely because output failed.
Native commands never automatically approve, start, restart, or cancel
the Host. See [the agent skill](skills/dsh-pi-ctl/SKILL.md).

## Development

```sh
mise run setup
mise run check
```

Vitest verifies CLI behavior at the external SDK boundary without requiring
DSH for ordinary tests. Real installation/Host qualification needs a separate
test Profile; never send qualification prompts to a user's working Sessions.
Only Commander, semver and smol-toml are runtime dependencies. The pinned public SDK
declarations are build-time inputs, not shipped with the CLI.
