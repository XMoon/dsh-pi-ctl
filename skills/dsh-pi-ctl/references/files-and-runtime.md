# Files and runtime reference

This manual carries doctor capability probes, the `session read/wait --compact` projection,
`session deliverables`, Host file/attachment reads and local attachment staging, Runtime
configuration, and command/skill/subagent-model settings. See `SKILL.md` for global rules
and the exit-code table.

## Doctor capability probes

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

## Compact read and wait projection

`session read ID --compact` and `session wait ID --compact` project only `kind:"ok"`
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

## Observation projections

Use the official Workspace ID from `workspace list` and Session IDs from
`session list`. List returns a roster array in `value`; filters intersect
without opening Sessions. The `--running`/`--idle` and
`--archived`/`--unarchived` pairs are each mutually exclusive. Idle means roster running=false, not completion.
An unknown Workspace or unavailable registry is an error, not an empty roster.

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

## Wait and wait-any rules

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

## Deliverables

`session deliverables ID` pages canonical `deliverables/presented` history events across one
fixed cut (`--through-seq`, otherwise the first page's cursor) with `--before-seq`,
`--max-messages` and `--page-limit` (default 10). Each item preserves
`seq`, `time`, `fileIndex`, `turn`, `callId`, `path` and optional `description`. Ignore
assistant text and arbitrary paths: only these canonical events count. `hasMore: true` /
`complete: false` means older history is unread, not a complete inventory. A declaration may
be inherited from fork/seeded history and does not prove the file still exists or was
created by this Session. Read bytes with `file read`; stored images use their separate
reference via `attachment read`.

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
