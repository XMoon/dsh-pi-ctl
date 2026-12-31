---
name: dsh-pi-ctl
description: Discover, inspect, message, observe and reconcile existing DeepSeek Harness PiTUI daemon Sessions and continuable children through dsh-pi-ctl, including live questions, approvals and scoped contributions.
---

# Manage an existing Session

This skill ships with the CLI. Use `dsh-pi-ctl skills update` after upgrading CTL to sync
managed copies, or read the current bundled instructions with `dsh-pi-ctl skills show`. List
bundled files with `skills show --files` and read any listed relative file with
`skills show <relative-file>` (`SKILL.md` plus `references/*.md`). Local `skills` management
is independent of the Host's Session skill catalog (`skill list ID`).

Use the configured Profile (or `--profile`) and DSH home, never a guessed Profile or Session.
Use `--json config`, `--json config profiles` and `--json config get hosts` for read-only
discovery, not `config select`; report an unavailable Host/SDK. Never install/upgrade plugins,
change profiles, start/restart the Host or enable its search index without separate
authorization. The bare CLI is a human TUI launcher; agents specify commands.

Explicit `--host <key|base-url>` beats stored `default_host` beats built-in `local`; no
environment selector and no Local fallback on Remote failure. Aliases are
`[hosts.<key>].url` (canonical HTTP(S), no credentials/query/fragment/whitespace; `hosts.local`
built-in); `config set/get` manages them. Client-local commands (`config`, `completion`,
`skills`, `install`/`upgrade`, `doctor --online`, `plugin`) ignore the default and reject
`--host`; `daemon`/`web`/`acp` refuse Remote and require `--host local`. Remote TUI and
`remote login`/`logout <key|base-url>` use the official remote CLI/SDK; never bypass CTL, pass
tokens in argv/environment/config, auto-login business routes, or print tokens/cache paths.
Official `tui`/`daemon`/`web`/`acp`/`plugin` delegation keeps upstream output/exit status, not
CTL JSON; put global options before the route. Use `--json upgrade --check` or `--json doctor
--online` only for an explicitly requested online check; compatible PiTUI is not proof of
Native readiness. Install/upgrade needs separate authorization, changes the Profile and
never restarts the Host; non-interactive untested in-window DSH `install`/`upgrade` needs
`--yes` after warning/rollback-risk approval. `install`/`upgrade`/`doctor --online` accept
`--registry <url>` and `--compat-matrix-root <url>` (or `DSH_PI_CTL_REGISTRY` /
`DSH_PI_CTL_COMPAT_MATRIX_ROOT`; CLI wins) only for user-authorized HTTP(S) sources, never
credentials or an untrusted mirror. Full rules: [references/management.md](references/management.md).
Local interactive TUI launch on macOS, Linux and Windows defaults to fast startup when the
selected Profile's installed PiTUI exposes the required internal capability (`supervisorFastOverlay === 1`, PiTUI 0.8.1+) and its live read-only
projection succeeds (including `link:`/`file:` local installs, without exact version pins);
global `--no-fast` before the route forces full startup. Details: [references/management.md](references/management.md).

Use `--json` for one-shot commands, even in a PTY; non-TTY stdout defaults to JSON and TTY
stdout to human-readable text. Retain the actual result kind and exit status. The following
commands use the selected Profile:

```sh
dsh-pi-ctl --json doctor
dsh-pi-ctl --json host status
dsh-pi-ctl --json session list
dsh-pi-ctl --json session search 'literal query'
dsh-pi-ctl --json session fork "$SID"
dsh-pi-ctl --json session info "$SID"
dsh-pi-ctl --json session status "$SID"
dsh-pi-ctl --json session snapshot "$SID"
dsh-pi-ctl --json session attention "$SID"
dsh-pi-ctl --json session read "$SID" --max-messages 50
dsh-pi-ctl --json session read "$SID" --compact --max-messages 50
dsh-pi-ctl --json session deliverables "$SID" --page-limit 10
dsh-pi-ctl --json session send "$SID" 'text'
dsh-pi-ctl --json session wait "$SID" --timeout-ms 30000
dsh-pi-ctl --json session wait "$SID" --no-output --timeout-ms 30000
dsh-pi-ctl --json session wait-any "$SID" "$OTHER_SID" --timeout-ms 30000
dsh-pi-ctl --json session resolve "$SID" "$REQUEST_ID"
dsh-pi-ctl session follow "$SID"
dsh-pi-ctl --json mcp list
```

Local `doctor --json` reports `value.nativeCapabilities.baseline`, `apiVersion` (`1` PiTUI
0.6.0–0.7.x, `2` 0.8.0+), the 6 root feature probes
`features["session.search.content"]`, `features["session.fork"]`, `features["file.list"]`,
`features["mcp.manager"]`, `features["schedule"]`, `features["workspace.environment"]`
(`sdk-present` means root method exists, not Host readiness), plus
`value.nativeCapabilities.remoteAttach` and `value.hostTarget`. `doctor` opens no Session;
owned-handle capabilities are adjudicated by invocation (`CTL_SDK_CAPABILITY`, exit 4).
Prefer reusing an existing repository Workspace via `workspace list --no-sessions` + `session create --workspace ID`
instead of passing `--cwd` for temporary worktrees (see [references/management.md](references/management.md)).
Probe definitions, Remote diagnostics and single-root `wait-any` scope:
[references/files-and-runtime.md](references/files-and-runtime.md).

Default search matches Session ID/title/cwd and member Workspace name/path without the content
index. `--content` uses indexed message content; `--all` returns separate
`value.metadata`/`value.content` envelopes, nonzero if either fails. On Native API 2,
`--content` passes through `available`, `complete` and `progressState` (omitted when absent);
`available: false` maps to `unavailable` / `CTL_SEARCH_UNAVAILABLE` (exit 4), never an empty
result; `--all` keeps successful `value.metadata` when content is unavailable, and API 1
results without those fields stay unchanged. Content search accepts API 2
`--archived <exclude|include|only>`, `--expanded`, repeatable `--seen <id>` and
`--continuation`; they require `--content` or `--all` (exit 2 before attach without either) and
under `--all` affect only the content leg. On API 1 any of them returns `unsupported` /
`CTL_SDK_CAPABILITY` (exit 4) without calling `searchSessions`, while `--all` still preserves
successful `value.metadata`; plain `--content`/`--all` stay unchanged on both APIs.

### Choose the right observation

Use official Workspace IDs from `workspace list` and Session IDs from `session list`. List
returns a roster array in `value`; filters intersect without opening Sessions;
`--running`/`--idle` and `--archived`/`--unarchived` are mutually exclusive, idle is roster
running=false (not completion), and unknown Workspace/unavailable registry errors, never empty.

```sh
dsh-pi-ctl --json session list --workspace "$WID" --running --unarchived
dsh-pi-ctl --json session attention "$SID" "$OTHER_SID"
dsh-pi-ctl --json session attention --workspace "$WID"
dsh-pi-ctl --json session attention --all
dsh-pi-ctl --json session snapshot "$SID"
```

- **Attention / Snapshot:** attention samples one scope (IDs, Workspace, or all), including
  inactive, without opening; entries expose `pendingInput` (question/approval/other), `running`,
  `active` and `cursor`; empty `pendingInput` is not completion; partial failure exits 4
  (`CTL_ATTENTION_INCOMPLETE`). Snapshot opens/retains one Session once, reports
  open/projection state, and grants no reply authority. Details:
  [references/files-and-runtime.md](references/files-and-runtime.md).
- **Deliverables:** `session deliverables ID` reads canonical `deliverables/presented` events
  across one fixed cut; details:
  [references/files-and-runtime.md](references/files-and-runtime.md).

## Submission and observation

- Send only when authorized. Default queue does not steer the current turn; use explicit
  `--steer` only for that intent. Use `--stdin` for multiline text.
- Save the official requestId (stderr mint witness is not an ACK). `accepted` proves admission,
  not completion. `unknown` (exit 3) can still have committed. For ordinary Sessions resolve
  the same id; never blindly resend; a missing request is not rejection. If stdout fails,
  inspect stderr for the actual JSON receipt, distinct from the mint witness; never resend
  solely because output failed.
- Wait reports Session state: idle, input-required (6), timeout (5). It cannot establish
  completion of a particular prompt. Read actual history and correlate authoritative request
  evidence.
- `session read/wait ID --compact` projects only `kind:"ok"` results (`value.compact:true`) into
  canonical event records; projection fields, truncation, `omittedBlocks` and attachment
  summaries are in [references/files-and-runtime.md](references/files-and-runtime.md). Default
  read/wait is unchanged.
- `session wait ID --no-output` conflicts with `--max-messages` and `--compact`, allows
  `--after-seq`, sends the official legal `maxMessages:1`, and returns
  `value:{reason,state,outputOmitted:true}` without `output`. It reduces stdout only, not a
  guaranteed output-free wire body, and leaves the stopping cut unchanged.
- `session wait-any IDS...` uses wait's validators/conflicts, deduplicates IDs in order and
  issues one independent passive `waitSession` per Session in the same Client (no opened
  Session, Host batch RPC, or Agent/Job cancellation). The first `ok` idle/input-required result
  wins with per-target dispositions; exits 0 idle winner, 6 input-required, 5 all-timeout, 4
  `CTL_WAIT_ANY_FAILED`. Without a winner, parent interrupt after launch is
  `unavailable`/`CTL_INTERRUPTED` (130/143) with actual items (before launch
  `not-dispatched`/`CTL_INTERRUPTED`, `items:[]`); locked winners still return and 130/143
  precedence holds. Details: [references/files-and-runtime.md](references/files-and-runtime.md).
- Old SDK long-wait limit: the basic >=0.6.0 contract lacks the Local long-wait fix; one
  official wait can hit the client HTTP header timeout around 300s. Do not split, reconnect or
  retry; use an actually released SDK containing that fix when needed.
- Without `--parent`, passive list/info/status/read/deliverables/search/wait/wait-any/resolve/
  attention do not activate a Session. Follow opens a retained observation, emits NDJSON
  baseline/state/append/settle-assistant/error/end; baseline is a replacement cut and state is
  state, not new journal events. Stop follow with a graceful interrupt (console Ctrl+C on
  Windows), not Agent cancellation. Reattach explicitly after a stale generation.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success or admission (`accepted` is admission only). |
| 1 | Business failure (`rejected`, `not-dispatched`, `not-observed`, `revoked`, conflict, missing update target). |
| 2 | Usage, configuration or input error before attach. |
| 3 | `unknown`, `accepted-unverified`, `published-with-error`; preserve receipts, never blindly retry/resend. |
| 4 | Runtime/Host/connection/unavailable/stale, `CTL_SDK_CAPABILITY`, local output failure, or wait-any failure. |
| 5 | Wait timeout (all targets timed out in wait-any). |
| 6 | Input required (`wait`/`wait-any` winner). |
| 130/143 | Local SIGINT/SIGTERM; a known `unknown` (3) takes precedence. |

Search unavailable is not an empty result. Do not work around Host approval or data boundaries.

## Live interaction

Never fabricate answers, approvals, IDs or option labels; `answer-supplied` is local delivery,
not a Host ACK, and `unknown` (exit 3) is never retried. Persistent bidirectional `session
interact`, top-level `interaction`, and scoped `--system-prompt-file`/`--mcp-servers-file`
contributions are specified in [references/interaction.md](references/interaction.md).

## References

Installed copies live at `references/*.md`; otherwise list with
`dsh-pi-ctl skills show --files` and read via `dsh-pi-ctl skills show references/<file>`.

| Read when the task needs | Manual |
| --- | --- |
| Live Question/Approval protocol, `interaction`, scoped contributions | [references/interaction.md](references/interaction.md) |
| Workspace/session lifecycle, `--title` rename, fork/archive/cancel, queue/job/subagent/`--parent`, MCP manager, Schedule | [references/management.md](references/management.md) |
| `--compact`, `deliverables`, file/attachment reads and staging, Runtime config, command/skill/subagent models | [references/files-and-runtime.md](references/files-and-runtime.md) |
