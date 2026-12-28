---
name: dsh-pi-ctl
description: Discover, inspect, message, observe and reconcile existing DeepSeek Harness PiTUI daemon Sessions and continuable children through dsh-pi-ctl, including live questions, approvals and scoped contributions.
---

# Manage an existing Session

This skill ships with the CLI. Use `dsh-pi-ctl skills update` after upgrading
CTL to sync managed copies, or read the current bundled instructions directly
with `dsh-pi-ctl skills show`. List bundled files with `skills show --files`
and read listed relative files with `skills show <relative-file>` (currently
only `SKILL.md`). Local skill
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

Host selection is independent of Profile selection. Explicit
`--host <key|base-url>` (global prefix) wins over the stored `default_host`,
which wins over built-in `local`; there is no environment selector and no
fallback to Local on any Remote failure. Configure aliases in
`[hosts.<key>].url` with `config set hosts.<key>.url <http(s)-url>` and select
a registered key with `config set default_host <key|local>`; `config get hosts`,
`hosts.<key>`, `hosts.<key>.url` and `default_host` inspect the effective
values. `hosts.local` is built-in and cannot be removed or given a URL; remote
URLs must be canonical HTTP(S) without credentials, query, fragment or
whitespace. Dangling defaults are visible offline but fail Host-bearing
commands until repaired. Client-local commands (`config`, `completion`,
`skills`, `install`/`upgrade`, `doctor --online`, `plugin`) ignore the default
and reject explicit `--host`; `daemon`/`web`/`acp` refuse Remote and require
`--host local`.

Remote TUI launches reuse the installed official remote CLI through CTL's
selected Profile (`--session`, `--preset`, `--relogin` forwarded;
`-c/--continue` refused upstream). Never bypass CTL with a private launch
envelope. Credential management is explicit and positional:
`remote login <key|base-url> [--relogin]` and
`remote logout <key|base-url>`. `remote login` owns hidden TTY input from the
SDK, rejects `--json`, and never accepts tokens in argv/environment/config;
`remote logout` may use `--json` and contacts no Host. Both reject `local` and
`--host`, and business routes never log in automatically. Preserve SDK error
codes and never print tokens or cache paths.

`completion <bash|zsh|fish>` emits raw source only for human shell setup, without `--json` or a Host.
Official `tui`, `daemon`, `web`, `acp` and `plugin` delegation uses upstream
output and exit status, not CTL JSON; put CTL global options before the route.
Use `--json upgrade --check` or `--json doctor --online` for an explicitly
requested online release check. A compatible PiTUI release is not proof of
Native readiness. Installation/upgrade changes the selected Profile and
requires separate user authorization; it never implicitly restarts the Host.
When the installed DSH is within the compatibility window but not yet in the
tested list, non-interactive `install`/`upgrade` requires `--yes` after the
user explicitly approves the untested-version warning and rollback risk.
`install`, `upgrade` and `doctor --online` accept `--registry <url>` and
`--compat-matrix-root <url>` (or `DSH_PI_CTL_REGISTRY` /
`DSH_PI_CTL_COMPAT_MATRIX_ROOT`; CLI wins) only to deliberately select
HTTP(S) package/matrix sources authorized by the user; never include
credentials or silently substitute an untrusted mirror.

Use `--json` for one-shot commands, even in a PTY; non-TTY stdout defaults
to JSON and TTY stdout to human-readable text. Retain the actual result kind and exit
status. The following commands use the selected Profile:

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

Local `doctor --json` reports observed `value.nativeCapabilities.baseline`
and `apiVersion` (`1` or `2`; Native API 1 for PiTUI 0.6.0–0.7.x, Native API 2 for
PiTUI 0.8.0+), plus the 6 root feature probes `features["session.search.content"]` / `features["session.fork"]` /
`features["file.list"]` / `features["mcp.manager"]` / `features["schedule"]` / `features["workspace.environment"]`.
`sdk-present` only means the root method exists (for `mcp.manager`, all three root MCP methods; for `schedule`, all eight Schedule root methods; for `workspace.environment`, `apiVersion >= 2` and both `updateWorkspaceEnvironment` and `checkWorkspaceEnvironmentResources` root methods); it is not Host readiness or proof that the index or a Host operation is available. `doctor` does not open a Session and does not probe owned-handle capabilities such as live-query interaction methods or `queue resume`'s `resumeQueue`; the actual invocation adjudicates those and returns `CTL_SDK_CAPABILITY` (exit 4) when the SDK lacks the method. Respect the actual operation result; `sdk-missing` or `not-verified` is not authorization to install, upgrade, or substitute a different operation. For a known absolute Host path, use `session create --cwd` to create or reuse its Workspace and create a member Session.
`value.nativeCapabilities.remoteAttach` separately reports `sdk-present`,
`sdk-missing` or `not-verified` for `attachRemoteNativeClient`, and
`value.hostTarget` reports the resolved target. `doctor` reports the selected
Host identity only after successful attach; a missing Remote export is
`CTL_SDK_CAPABILITY` while a Host schema mismatch preserves
`REMOTE_NATIVE_UNSUPPORTED`. Only missing or expired credentials add a
`remote login` hint; Remote failures never advise a local daemon start.
`session wait-any` waits on one selected Host/Client root, never a cross-Host
fan-out.

Default search matches Session ID/title/cwd and member Workspace name/path
without the content index. Use `--content` for indexed message content;
`--all` returns separate result envelopes at `value.metadata` and
`value.content`, with a nonzero exit if either fails. On Native API 2,
`--content` passes through `available`, `complete` and `progressState`
(omitted when absent), and `available: false`
maps to `unavailable` / `CTL_SEARCH_UNAVAILABLE` (exit 4), never an empty
result; `--all` keeps a successful `value.metadata` envelope when content is
unavailable, and API 1 results without those fields stay unchanged.
Content search accepts API 2 `--archived <exclude|include|only>`, `--expanded`,
repeatable `--seen <id>` and `--continuation`; they require `--content` or `--all`
(exit 2 before attach without either), and under `--all` apply only to the content
leg. On API 1 any of them returns `unsupported` / `CTL_SDK_CAPABILITY` (exit 4)
without calling `searchSessions`, while `--all` still preserves successful
`value.metadata`; plain `--content`/`--all` stay unchanged on both APIs.

### Choose the right observation

Use the official Workspace ID from `workspace list` and Session IDs from
`session list`. List returns a roster array in `value`; filters intersect
without opening Sessions. The `--running`/`--idle` and
`--archived`/`--unarchived` pairs are each mutually exclusive. Idle means roster running=false, not completion.
An unknown Workspace or unavailable registry is an error, not an empty roster.

```sh
dsh-pi-ctl --json session list --workspace "$WID" --running --unarchived
dsh-pi-ctl --json session attention "$SID" "$OTHER_SID"
dsh-pi-ctl --json session attention --workspace "$WID"
dsh-pi-ctl --json session attention --all
dsh-pi-ctl --json session snapshot "$SID"
```

- **Attention:** choose exactly one scope (one or more IDs, a Workspace, or
  explicitly all). Samples all selected Sessions, including inactive ones,
  without opening them. Inspect each `value.items[]` entry's `sessionId` and
  `result`. On success, `result.value` contains `pendingInput` (question,
  approval, other), `running`, `active` and `cursor`. An empty pendingInput
  means no input was observed at that sample, not that a request completed.
  Partial failure normally exits 4 with `CTL_ATTENTION_INCOMPLETE`; keep successful
  samples and report failed targets separately. Do not treat the batch as an
  atomic snapshot, filter out idle Sessions, or turn categories into reply IDs.
- **Snapshot:** explicitly opens/retains one Session, samples once and releases
  it. Use `value.openState`, `openError`, `pendingSubmissions`,
  `historyWasPartial` and `lastAgentError`; when `value.projections.state` is
  current, read available `tokenUsage`, `contextPressure`, `userQuestions`,
  `inbox` and `plan`. Unavailable projections include a reason; missing
  optional fields are not zero/default values. Even an empty userQuestions
  projection does not enumerate all pending input (e.g. keyless Questions).
  Use attention for passive triage, follow for continuous observation, and
  interact only for actual live deliveries. Snapshot does not grant reply authority.
- **Deliverables:** `session deliverables ID` pages canonical
  `deliverables/presented` history events across one fixed cut
  (`--through-seq`, otherwise the first page's cursor) with `--before-seq`,
  `--max-messages` and `--page-limit` (default 10). Each item preserves
  `seq`, `time`, `fileIndex`, `turn`, `callId`, `path` and optional
  `description`. Ignore assistant text and arbitrary paths: only these
  canonical events count. `hasMore: true` / `complete: false` means older
  history is unread, not a complete inventory. A declaration may be inherited
  from fork/seeded history and does not prove the file still exists or was
  created by this Session. Read bytes with `file read`; stored images use
  their separate reference via `attachment read`.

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
- `session read ID --compact` and `session wait ID --compact` project only `kind:"ok"`
  results (`value.compact:true`) into canonical event records: skip `transient`, keep
  `seq`/`time`/`type` plus existing `surfaceOp`/`sourceEventSeqs`/`ignorable`, then typed fields
  for `user/message`, `assistant/message`, `tool/call`, `tool/result`,
  `deliverables/presented`, `turn/*` and `step/*`. Text joins with newline and is not cut;
  tool `arguments` are capped at 512 UTF-16 code units and `tool/result.text` at 4096
  (surrogate-safe; truncation flags only when truncated). Reasoning and assistant image
  blocks aggregate into `{type,count}` `omittedBlocks`; attachment summaries retain only
  `type` plus `attachmentId`/`name`/`mediaType`/`offloaded` (never bytes, `stream`,
  `replayState`, tool `meta`, or a synthesized `stopReason`). Unknown or malformed payloads
  use `dataOmitted:true`; `toolCallId` comes only from `data.message.toolCallId`. Preserve
  `cursor`/`hasMore`/`reason`/`state`/`output.truncated`; default read/wait is unchanged.
- `session wait ID --no-output` conflicts with `--max-messages` and `--compact`, allows
  `--after-seq`, sends the official legal `maxMessages:1`, and returns
  `value:{reason,state,outputOmitted:true}` without `output`. It reduces stdout only, not a
  guaranteed output-free wire body, and leaves the stopping cut unchanged.
- `session wait-any IDS... [--timeout-ms N] [--after-seq N] [--max-messages N]
  [--compact | --no-output]` uses the same validators/conflicts as wait. Deduplicate IDs in
  input order and issue one independent passive `waitSession` per Session in the same
  Client: no opened Session, Host batch RPC, or Agent/Job cancellation. The first `ok`
  idle/input-required result wins; outcome is
  `value:{sessionId,reason,items:[{sessionId,disposition,result}]}`. Dispositions are
  `completed`, or `cancelled-after-winner` / `cancelled-by-caller` only for explicit
  `NATIVE_READ_CANCELLED` / `NATIVE_READ_NOT_DISPATCHED` after the abort source is fixed.
  Exit 0 for idle winner, 6 for input-required, 5 for all-timeout, 4 for
  `CTL_WAIT_ANY_FAILED` (items retained). With no winner, a parent interrupt after launch is
  `unavailable`/`CTL_INTERRUPTED` (130/143) with actual items; before launch it is
  `not-dispatched`/`CTL_INTERRUPTED`, message `"Interrupted before dispatch."`, `items:[]`
  and optional `admissionFailure`. Launch means `waitSession` was called, not Host dispatch.
  A locked winner is still returned; existing `interrupted` exit precedence gives 130/143.
- Old SDK long-wait limit: the basic >=0.6.0 contract does not include the Local long-wait
  transport fix; one official wait can hit the client HTTP header timeout around 300s. Do
  not split, reconnect or retry; use an actually released SDK containing that fix when needed.
- Without `--parent`, passive list/info/status/read/deliverables/search/wait/wait-any/resolve/attention do not activate a
  Session. Follow opens a retained observation, emits NDJSON baseline/state/
  append/settle-assistant/error/end; treat baseline as a replacement cut and
  state as state, not new journal events. Stop follow with a graceful interrupt (console Ctrl+C on Windows), not Agent
  cancellation. Reattach explicitly after a stale generation.
- Other exits: 0 success/admission, 1 business failure, 2 usage/config,
  4 runtime/Host/unavailable/stale or local output failure, 130/143 local signal. Search unavailable
  is not an empty result. Do not work around the Host's approval or data
  boundaries.

### Live Question and Approval interaction

Start a retained process for one explicitly chosen Session:

```sh
dsh-pi-ctl session interact "$SID" --questions --approvals
# Alternative: submit one authorized initial prompt and keep the process open.
dsh-pi-ctl session interact "$SID" --questions 'Continue the requested task'
```

Enable only the callback types you intend to handle, or request a scoped
contribution (below). Omit text/attachments to hold without submitting.
Initial text, repeatable `--attachment` and mutually exclusive
`--queue`/`--steer` follow send; modes require an initial prompt.
There is no `--stdin` prompt option or subsequent prompt input frame.

1. Use a subprocess/agent tool with persistent writable stdin and readable
   stdout/stderr. Keep it alive, drain both outputs, and parse stdout one
   JSON object per line. Do not use an input-only pipe, heredoc or a one-shot
   execution that immediately closes stdin. If no bidirectional process
   control is available, report the limitation; do not simulate answers with send.
2. Handle `delivery` frames immediately, even before `ready`. Ready identifies
   the acquired Session/Host/generation, not prompt acceptance or projection
   readiness. Match the exact `sessionId` and local `deliveryId` in this process.
   The official `callId` may be absent; a timed delivery does not itself prove
   whether the Question is continued.
3. Obtain the required user decision, then write one valid JSON object plus a
   newline to that same process's stdin. For example, a Question delivery and
   the corresponding authorized response (illustrative IDs; never copy them):

   ```json
   {"type":"delivery","kind":"question","sessionId":"session-example","deliveryId":"delivery-example","questions":[{"id":"q1","question":"Proceed?","options":[{"label":"Proceed"},{"label":"Cancel"}],"multiSelect":false}]}
   ```

   Write only the response to stdin, using the actual live IDs and option labels:

   ```json
   {"type":"question-answer","deliveryId":"delivery-example","answers":[{"id":"q1","selected":["Proceed"]}]}
   ```

   Each answer uses the original question ID once and exact offered labels
   (not indexes); honor multiSelect and optional string `custom` feedback.
   For approval-intent Questions explicitly select the offered approve/reject
   label, never `always` or custom bypass. For plan-review use an explicitly
   authorized offered choice or nonblank revision feedback, not approval plus
   feedback. An independent Approval uses the actual Approval delivery ID:

   ```json
   {"type":"approval-response","deliveryId":"approval-example","outcome":"rejected"}
   ```

   Only `allowed-once` or `rejected` are accepted; neither grant permanent
   permission nor fabricate a decision. Use the exact toolName/reason and
   question/intent when asking the user.
4. `answer-supplied` is local delivery, NOT a Host ACK. Observe actual follow
   events/history for settlement. `revoked` invalidates that ID;
   `answer-refused` with CTL_INVALID_ANSWER permits correcting a still-live
   offer, CTL_DELIVERY_UNAVAILABLE means do not reuse the ID. `input-error`
   means malformed/unsupported input, not a Host rejection. A fresh delivery
   requires its own ID even if callId is unchanged. Never replay across processes.
5. Keep the initial `request-id` (mint only) and full `prompt-result.result`
   separately from the final `end`/`error`. Accepted keeps the process open;
   any non-accepted prompt result terminates it. If stdout fails and an
   initial prompt result is obtained, read that full original JSON from stderr
   (including explicit failures and requestId when supplied). Unknown is exit 3
   even on interruption/output failure. Without a signal, rejected/not-dispatched
   exits 1, stale/unavailable exits 4, and accepted plus stream failure exits 4
   without changing the acceptance fact.
   Resolve an unknown ordinary prompt by its original ID, never resubmit it.
6. When no longer needed, write `{"type":"close"}` plus newline or close stdin,
   then collect the terminal result and exit status. Close/EOF normally exit 0;
   A graceful SIGINT/SIGTERM detaches locally, not cancels Host work; on Windows use console Ctrl+C or close/EOF, not forced process termination. The process does not
   exit merely because the Session is idle. Never infer that all pending
   Questions/Approvals will be delivered; another Client may own them.

### Cross-process live-query interaction (`interaction`)

Use the top-level `interaction` commands for a copyable opaque `ref` without
holding a live-interaction process open. They use SDK live-query mode and do
not change `session interact` or its default callbacks mode:

```sh
dsh-pi-ctl --json interaction list "$SID" --wait-ms 5000
dsh-pi-ctl --json interaction answer "$REF_JSON" '{"answers":[{"id":"q1","selected":["Proceed"]}]}' --wait-ms 5000
dsh-pi-ctl --json interaction approve "$REF_JSON" allowed-once --wait-ms 5000
```

- `interaction list` returns only the SDK's `completeness: "observed-only"`
  snapshot. Each copyable `ref` carries `scopeId`, `instanceId`, `sessionId`,
  `kind`, `eventId` and optional `callId`; it never contains `clientId`, Cookie
  or other private fields. It is not a complete enumeration, and an empty
  `interactions` array does not prove there is no pending interaction.
- `answer` requires exactly `{"answers":[{"id":"<questionId>","selected":["<offered label>"],"custom":"..."}]}`
  (`custom` optional). `ref` and answers are strictly validated before attach
  and forwarded unchanged; never invent `callId`. `approve` accepts only
  `allowed-once` or `rejected`, never `always`. The reference's
  `scopeId`/`instanceId` are enforced as the attach target identity.
- `answer`/`approve` first wait up to `--wait-ms` (default 5000) for the SDK to
  observe pending interactions, then call the authoritative SDK respond method.
  A reference not found in the snapshot is still decided by the SDK, not
  fabricated locally.
- `acknowledged-unconfirmed` (exit 0) means the Host acknowledged
  `$events/result`, NOT a winner guarantee. Verify settlement with
  `session status`, `session read` or `session follow`. `not-observed` and
  `revoked` exit 1; `unknown` exits 3 and must never be retried. Missing
  live-query SDK methods return `CTL_SDK_CAPABILITY` (exit 4).
- These commands do not close full X1 passive enumeration or a strong winner
  receipt, nor X1-C cross-process continued Question responses.

### Scoped SystemPrompt and MCP contributions

Use `--system-prompt-file PATH` (nonempty literal UTF-8, including whitespace
and BOM) and/or `--mcp-servers-file PATH` (nonempty JSON array). Both files
are local; the MCP command/URL and execution context belong to the Host.
For example, the following is the exact shape of a local MCP JSON file with
one stdio and one HTTP server. Replace the illustrative command/URL with
authorized real values; include only servers needed for this task.

```json
[
  {"name":"local-tools","command":"/absolute/host/path/to/mcp-server","args":[],"env":[]},
  {"name":"remote-tools","type":"http","url":"https://mcp.example.invalid/mcp","headers":[]}
]
```

For stdio omit `type`; `args` is an array of strings. Both `env` and
`headers` are arrays of objects with string `name` and `value` fields
(not maps); use [] when none are needed. Keep credentials in protected local
files, not command arguments or diagnostic logs. Do not dump those files.

```sh
# Scope-only: keep stdin open and hold without sending a prompt.
dsh-pi-ctl session interact "$SID" --system-prompt-file ./instructions.txt
# Combined scope, optional callback and one authorized initial prompt.
dsh-pi-ctl session interact "$SID" --questions \
  --system-prompt-file ./instructions.txt --mcp-servers-file ./servers.json \
  'Use the requested tools for this task'
```

Use the same bidirectional process lifecycle. Contributions are acquired on
the exact Session handle before ready/initial submission and last only while
the handle remains current. Do not close just because the initial prompt was
accepted. No persistent Profile/MCP changes are made. On acquisition failure
do not fall back to an unscoped submission; preserve an unknown result
(exit 3). On `NATIVE_CONTRIBUTION_LOST` (stale, exit 4) do not automatically
reacquire. Detach releases local ownership, not proof of remote quiescence.

### Host MCP manager

These are root Host manager operations, separate from the per-handle
`session interact --mcp-servers-file` scoped MCP declaration above.
`mcp list` reads the Host MCP manager roster, including plugin-registered entries and
retained cleanup records; `configured: false` is a retained cleanup record, not a config-source verdict.
An unavailable roster is not an empty list. `mcp probe NAME` runs one independent Host
probe (not dependent on the live connection) and passes the literal NAME directly; do not
pre-filter with `mcp list`. Keep the probe outcome (`ok` and its fields) separate from
`closeConfirmed` / optional `cleanupError`. `mcp restart NAME` requests one Host manager
remount: admission only, not `connected`; re-read `mcp list` to observe state and never
retry `unknown` (exit 3). It does not restart the Host or open or modify a Session; it
does not edit global config or OAuth, and emits no credentials, commands, URLs, env or
headers. A missing root method returns `CTL_SDK_CAPABILITY` (exit 4).

### Host Schedule management

Schedule commands are root Host operations, not Session-owned. Passive reads
(`schedule limits`, `catalog`, `list`, `read ID`, `history ID [--limit N --before CURSOR]`)
never open a Session; `history --limit` defaults to 20 and accepts 1-100. Unavailable,
unsupported or stale results stay failures, never empty lists. `schedule create` and
`edit` take strict JSON `--timing`: exactly one of `after` (`after_seconds`), `at`
(`at` string or `{date,time,time_zone}`), `every` (`every_seconds`), `daily`
(`{time,time_zone}`), `weekly` (`{time,time_zone,weekdays}`), `cron`
(`{expression,time_zone}`) or `rrule` (`rrule`); `--target` is `session` (`sessionId`),
`new_once` or `new` (optional `create` with non-empty `workspaceId` or absolute
Host `cwd`, plus `agentPreset`). `workspaceId` and `cwd` are mutually exclusive;
both together or an empty `workspaceId` exit 2 before attach. On an API 1 Profile,
`target.create.workspaceId` returns `CTL_SDK_CAPABILITY` (exit 4) before sending
the write.
`--prompt` and `--stdin` are mutually exclusive. `edit` needs at least one patch field
and only sends supplied fields. `--expected-updated-at` must come from a real prior
read's `updatedAt` (or literal `null`); never guess or synthesize it, never retry a CAS
conflict, and never retry `unknown` (exit 3). `schedule run ID` is delivery admission
only (`accepted` is not a completed Turn or proof of delivery). There is no
`schedule delete`, `schedule watch`, bulk operation or local scheduler; missing SDK
methods return `CTL_SDK_CAPABILITY` (exit 4). `doctor` exposes `features["schedule"]`.

## Session and Workspace management

`workspace list [--path <host-path>] [--no-sessions]` includes membership and global archive/pin sets.
`--path` is validated before attach as a Host absolute path and compared by exact string to
`item.path` (no resolve, case-fold, stat, or normalization; no match gives `items: []`).
`--no-sessions` projects each item to `{workspaceId, path, title, sessionCount}`, preserving
optional `environmentId` and `additionalPaths` when supplied by the Host and omitting both
keys when absent, while keeping `archivedSessionIds` and `pinnedSessionIds` verbatim.
`workspace create /absolute/host/path` preserves optional `environmentId` when supplied;
`workspace env update <environment-id> <paths...>` replaces a saved environment directory
list via official `updateWorkspaceEnvironment` (first path is main directory; id and paths
must be nonempty; Local validates before attach and Remote validates after authenticated
Host selection under the Workspace Host-path rules; paths are forwarded verbatim without
Client stat/resolve/dedup; API 1 or a missing method returns `CTL_SDK_CAPABILITY` exit 4;
`committed` 0, `rejected` 1, `unknown` 3 without retry).
`workspace env check [paths...]` passively checks unavailable candidates via official
`checkWorkspaceEnvironmentResources`, accepts an empty list (`resources: []` sent to the
Host) and relative candidate paths such as `.` with no local/Remote absolute-path
rejection, and returns `value.unavailable` verbatim; API 1 or a missing method returns
`CTL_SDK_CAPABILITY` (exit 4).
`session create --workspace ID` or
`session create --cwd /absolute/host/path` (optional `--preset ID`, `--id ID`, `--title TEXT`).
On Windows x64 use native absolute Host paths (e.g. `C:/work/project`).
With cwd, the Host creates or reuses the Workspace and creates a member Session.
Keep the returned Workspace receipt even if Session creation fails; do not retry
an unknown Workspace or Session result. An omitted location has no membership guarantee.
`--title` is validated nonempty before attach. Only when create returns `committed` does the same
Client rename the actual `sessionId` (may differ from `--id`) through the existing owned-write
path: archive admission still applies, only that Session is opened, with no retry or rollback.
A committed rename returns `value:{sessionId,title,seq}` (Host-normalized) and optional
`workspace`; any non-committed rename retains its original result plus `phase:"rename"`,
`sessionId`, `creation` (the committed create receipt) and optional `workspace`, using that
result's exit code (unknown remains exit 3 over a signal). A phase-2 throw also retains
`phase`/`sessionId`/`creation` and uses the original errorExit classification. Without `--title`,
the create route, RPC count, and receipt shape are unchanged. On stdout EPIPE a `phase:"rename"`
receipt with `creation.kind === "committed"` is preserved on stderr.
`session fork <id> [--at-seq <n>]` calls the official `forkSession` from the
source Session's latest cut or an explicit non-negative source sequence cut
(exit 2 before attach on invalid input). It does not open or activate the new
target, auto-rename it, or retry. `committed` returns the actual new `sessionId`;
`published-with-error` exits 3 and retains `sessionId` and optional
`workspaceId`; `unknown` exits 3 and must never be retried. A missing
`forkSession` returns `CTL_SDK_CAPABILITY` (exit 4); `doctor` exposes
`features["session.fork"]`.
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
`queue resume ID` resumes a stopped pending inbox via official `resumeQueue`
(admission only, not completion) as an archive-gated owned-handle write: archived
Sessions are refused (`CTL_SESSION_ARCHIVED`, exit 1), API 1 or a missing
`resumeQueue` returns `CTL_SDK_CAPABILITY` (exit 4), and `unknown` exits 3 without
retry; it has no `--parent`.
`job list ID` includes Session-owned and unowned jobs only. Under DSH
`0.4.0-rc.1` / Native API 2, `observeJobs` omits attached foreground jobs and
lists only non-attached (detached) Session-owned and unowned jobs; attached
jobs appear only after detach.
`job follow ID JOB --from BYTE` streams authoritative frames; `job logs ID
JOB --from BYTE` stops at the opening output high-water target (whole frames).
Preserve next/lossy/gapBefore. Stop requests (`job stop ID JOB`) are not
termination.

### Inspect and address a child Agent

`subagent list PARENT [--running]` reads one descendant snapshot; `subagent follow PARENT`
streams whole descendant snapshots. Both retain the parent, not passive reads.
`--running` (list only) filters after the first `ok` snapshot to entries with
`kind:"diagnostic"` or `activity:"running"`, preserving `parentSessionId`,
`parentAvailable` and non-`ok` failures; diagnostic rows or `parentAvailable:false`
do not mean not running and this flag is not completion evidence. Follow has no
such option and stays whole.
For child operations, require a successful list with `value.parentSessionId`
equal to the supplied parent and `value.parentAvailable` true. Select a
`value.descendants[]` row with `kind:"child"`, `mode:"continuable"`, matching
`parentId` and `depth:1`; use its exact `id`, not a label, path or guessed ID.

```sh
dsh-pi-ctl --json subagent list "$PARENT"
# After choosing the actual direct child, independent examples:
dsh-pi-ctl --json session info "$CHILD" --parent "$PARENT"
dsh-pi-ctl --json session status "$CHILD" --parent "$PARENT"
dsh-pi-ctl --json session read "$CHILD" --parent "$PARENT" --max-messages 50
dsh-pi-ctl --json session deliverables "$CHILD" --parent "$PARENT" --page-limit 10
# Only when the user authorizes the corresponding write:
dsh-pi-ctl --json session send "$CHILD" --parent "$PARENT" 'Continue'
dsh-pi-ctl --json session cancel "$CHILD" --parent "$PARENT"
```

Each command retains the supplied parent and rediscovers the direct child in
the same Client generation. Only info/status/read/deliverables/send/cancel accept
`--parent`; do not use snapshot/wait/wait-any/resolve/follow/interact or other
commands as child-addressed operations. Missing/diagnostic, stale or
unavailable addresses are not proof of nonexistence. One-shot, external and
indirect children relative to the supplied parent are unsupported.
Do not guess another parent, fall back to an ordinary Session route, or
automatically wake/retry a refused cold child. Inactive continuable children
are not necessarily unsupported: let the official operation decide.

Child send supports text (including `--stdin`) and image attachments, not
file attachments; queue/steer semantics are unchanged. It checks the child's
own archive status, not the parent's. Cancel is admission only; it does not
prove the child stopped or its queue was cleared. Recheck actual child
status/history. There is no child request resolution command: retain the
original unknown receipt, inspect the actual child and never blindly resend.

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
or file-bearing child refusal. `file read ID HOST_PATH --offset N --length N`,
`file list ID HOST_PATH` and `attachment read ID REF_JSON` are passive reads,
never local files. `file list` returns `{ path, entries, truncated }` for direct
Host directory children. On Native API 2, `file list` takes an absolute Host
directory path and `file read` takes an absolute Host file path (a relative
path is valid only with an explicit absolute `--base-file`); both accept
optional `--host-id` to select a non-local execution Host, omit it for the
local Host. The Host adjudicates path syntax and permissions; do not locally
rewrite or reject Host paths with Client-OS rules, and never resolve them
against Client cwd. On Native API 1, existing paths (including explicit `"."`
for the workspace root) keep working, but `--host-id` returns
`CTL_SDK_CAPABILITY` (exit 4) before any RPC; never silently drop it. Keep
`truncated`; entry `type` is
`file`, `directory`, or `other`. Symlink/`other` types do not imply `file read`
permission. There is no recursive, search, stat, watch, or bulk listing.
Global `--host` selects the DSH endpoint, while `--host-id` is the official
execution Host id on the selected DSH Host; never substitute one for the other.
Local attachment paths are Client files uploaded by the SDK, not Host paths.
`file read` and `attachment read` return base64 data and official metadata.
Use complete official image reference JSON.
`subagent models get` / `subagent models set --enabled true --allowed-models
'[{"provider":"p","model":"m"}]'` uses a same-root read and two-field CAS.
Do not invent a capture from revision, retry conflicts or treat
accepted-unverified as confirmed. Settings apply to future Sessions.
