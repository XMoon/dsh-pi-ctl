---
name: dsh-pi-ctl
description: Inspect, message, observe and reconcile existing DeepSeek Harness PiTUI daemon Sessions through the local dsh-pi-ctl CLI.
---

# Manage an existing Session

This skill ships with the CLI. Use `dsh-pi-ctl skills update` after upgrading
CTL to sync managed copies, or read the current bundled instructions directly
with `dsh-pi-ctl skills show`. List supporting resources with `skills show --files`
and read them with `skills show <relative-file>` as needed. Local skill
management (`skills`) is independent of the Host's Session skill catalog
(`skill list ID`).

Use the user's configured Profile (or explicit `--profile`) and DSH home.
Never guess a Profile or target Session; identify it from the user's request
and the official roster. Use `--json config` and `--json config profiles`
for read-only target discovery, not interactive `config select`.
If the selected Host or SDK is unavailable, report
the reason. Do not install/upgrade plugins, change profiles, start/restart
the Host or enable its search index without separate authorization.

The bare CLI is a human TUI launcher. Agents should always specify a command.
Official `tui`, `daemon`, `web`, `acp` and `plugin` delegation uses upstream
output and exit status, not CTL JSON; put CTL global options before the route.
Use `--json upgrade --check` or `--json doctor --online` for an explicitly
requested online release check. A compatible PiTUI release is not proof of
Native readiness. Installation/upgrade changes the selected Profile and
requires separate user authorization; it never implicitly restarts the Host.

Use `--json` for one-shot commands, even in a PTY; non-TTY stdout defaults
to JSON and TTY stdout to human-readable text. Retain the actual result kind and exit
status. The following commands use the selected Profile:

```sh
dsh-pi-ctl --json doctor
dsh-pi-ctl --json host status
dsh-pi-ctl --json session list
dsh-pi-ctl --json session search 'literal query'
dsh-pi-ctl --json session info "$SID"
dsh-pi-ctl --json session status "$SID"
dsh-pi-ctl --json session snapshot "$SID"
dsh-pi-ctl --json session attention "$SID"
dsh-pi-ctl --json session read "$SID" --max-messages 50
dsh-pi-ctl --json session send "$SID" 'text'
dsh-pi-ctl --json session wait "$SID" --timeout-ms 30000
dsh-pi-ctl --json session resolve "$SID" "$REQUEST_ID"
dsh-pi-ctl session follow "$SID"
```

Default search matches Session ID/title/cwd and member Workspace name/path
without the content index. Use `--content` for indexed message content;
`--all` returns separate result envelopes at `value.metadata` and
`value.content`, with a nonzero exit if either fails. Keep successful
metadata results even if content search is unavailable.

Filter `session list` by exact `--workspace ID`, `--running`/`--idle`, or
`--archived`/`--unarchived`; idle means roster running=false only. Use
`session attention ID [ID...]`, `session attention --workspace ID`, or explicitly
`session attention --all` to sample pending input without opening Sessions.
Inspect each `value.items[].result` (pendingInput/running/active/cursor on success).
Empty pendingInput is a sampled fact, not a completed request; partial failures
exit 4 and retain the actual successful and failed samples. Categories are not
request IDs or reply authority. Snapshot explicitly retains one Session, returns
the current SDK snapshot, and releases its handle; respect unavailable projections.

## Submission and observation

- Send only when authorized. Default queue does not steer the current turn;
  use explicit `--steer` only for that intent. Use `--stdin` for multiline text.
- Save the official requestId (stderr mint witness is not an ACK).
  `accepted` proves admission, not completion. `unknown` (exit 3) can still
  have committed. For ordinary Sessions, resolve the same id; never blindly resend. A missing
  request is not evidence of rejection.
  If stdout fails, inspect stderr for the actual JSON receipt, distinct
  from the mint witness. Never resend solely because output failed.
- Wait reports Session state: idle, input-required (6), timeout (5). It
  cannot establish the completion of a particular prompt. Read actual
  history and correlate authoritative request evidence.
- Without `--parent`, passive list/info/status/read/search/wait/resolve/attention do not activate a
  Session. Follow opens a retained observation, emits NDJSON baseline/state/
  append/settle-assistant/error/end; treat baseline as a replacement cut and
  state as state, not new journal events. Stop follow with SIGINT, not Agent
  cancellation. Reattach explicitly after a stale generation.
- Other exits: 0 success/admission, 1 business failure, 2 usage/config,
  4 runtime/Host/unavailable/stale or local output failure, 130/143 local signal. Search unavailable
  is not an empty result. Do not work around the Host's approval or data
  boundaries.

### Live Question and Approval interaction

For a scoped contribution use `--system-prompt-file PATH` (literal UTF-8) and/or `--mcp-servers-file PATH` (nonempty SDK stdio/HTTP declaration array). Hold the same interaction process for the scope lifetime; callbacks and initial prompt are optional when a contribution is requested. Do not retry/fall back after acquisition failure or reacquire automatically after scope loss. Keep credentials in local files, not command text.

Start `session interact ID [text] --questions and/or --approvals` through a
bidirectional NDJSON pipe (omit text/attachments to hold without submitting).
Do not use `--stdin`; initial text, attachments and queue/steer follow send.
Only enabled callback types are claimed. Read `delivery` frames even before
`ready`. Use the exact live `deliveryId`; Question input is
`{"type":"question-answer","deliveryId":"...","answers":[{"id":"...","selected":["..."]}]}`
with optional custom feedback. Respect the official options/intent and ask the
user for authorization on plan/permission decisions. Approval input is
`{"type":"approval-response","deliveryId":"...","outcome":"allowed-once"}`
or rejected; never grant permanent approval or fabricate an answer.
`answer-supplied` is NOT a Host ACK. Ignore revoked/consumed IDs and do not
replay them; inspect actual follow events for settlement. The initial
`prompt-result` preserves admission/unknown; resolve unknown without retry.
Send `{"type":"close"}` or close stdin to detach, not to cancel Host work.
Do not assume existing pending input will be delivered to a new process.

## Session and Workspace management

`workspace list` includes membership and global archive/pin sets.
`workspace create /absolute/host/path`; `session create --workspace ID` or
`session create --cwd /absolute/host/path` (optional `--preset ID`, `--id ID`).
With cwd, the Host creates or reuses the Workspace and creates a member Session.
Keep the returned Workspace receipt even if Session creation fails; do not retry
an unknown Workspace or Session result. An omitted location has no membership guarantee.
Use `session rename ID TITLE`, `session archive ID`, `session unarchive ID`
or `session cancel ID` only for the requested mutation. Archive does not
delete or stop; cancel is admission only. A published-with-error create
(exit 3) already has a published Session id: retain it and inspect the roster,
never blindly create another. Committed results are acknowledged facts.
Ordinary Session writes require a readable official archive set and an
unarchived Session. Explicitly unarchive before writing; never auto-unarchive.
Reads and explicit stop controls are independent. This is sampled admission,
not an atomic write fence.

## Work management

Use `queue list ID` for passive queue state, then edit/remove/steer by actual
queue item id, not rpcId. Recheck state after admission.
Edit only currently queued text-only items; refuse attachment-bearing,
nonqueued, missing or unreadable items. This is not a CAS.
`job list ID` includes Session-owned and unowned jobs only.
`job follow ID JOB --from BYTE` streams authoritative frames; `job logs ID
JOB --from BYTE` stops at the opening output high-water target (whole frames).
Preserve next/lossy/gapBefore. Stop requests (`job stop ID JOB`) are not
termination. `subagent list ID` and `subagent follow ID` observe whole
descendant snapshots through the parent. Only the explicit parent-addressed subset is supported:
`session info/status/read/send/cancel CHILD --parent PARENT`. Use the actual
direct continuable child ID from `subagent list PARENT`. Each command retains
the supplied parent and discovers its address in the same Client generation;
these reads are not passive. Missing/diagnostic or stale addresses are
unavailable; never guess a parent or retry another address. One-shot, external
and indirect descendants are unsupported. Send accepts text/images only,
checks the child's own archive status, and reports admission, not completion.
Cancel is admission only. Child resolve is unsupported: retain unknown receipts
and do not resend.

## Runtime configuration

Model/preset/permission catalogs (`list`) are independent. Use their
`get ID` and `plan get ID` for actual Session projections, not creation
metadata or guessed defaults. Explicit writes: `model set ID PROVIDER MODEL
[--reasoning-effort ID]`, `preset set ID PRESET`, `permission set ID PRESET`,
`plan set ID on|off`. Model selection also attempts to save the Host default;
Plan pending is not applied. `session policy ID` reads independent live-only
approval/sandbox policy, not a writer. Never convert unknown into a rollback
or replay.

## Commands, files and settings

`command list ID`, `command run ID '/literal command'`, `skill list ID`.
Completed retains commandId and nested success/error; unknown has no invented
id, not-matched is distinct. Invoke skills through literal Session prompts.
For send/run, repeat `--attachment '{"type":"file","path":"local.bin"}'` or
`--attachment '{"type":"image","path":"local.png","mediaType":"image/png"}'`.
Local paths are not Host paths; parts preserve order. Do not bypass SDK staging
or file-bearing child refusal. `file read ID HOST_PATH --offset N --length N`
and `attachment read ID REF_JSON` return passive base64 data and official
metadata, never local files. Use complete official image reference JSON.
`subagent models get` / `subagent models set --enabled true --allowed-models
'[{"provider":"p","model":"m"}]'` uses a same-root read and two-field CAS.
Do not invent a capture from revision, retry conflicts or treat
accepted-unverified as confirmed. Settings apply to future Sessions.
