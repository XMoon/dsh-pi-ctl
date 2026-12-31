# Management reference

This manual carries Profile/Host/Remote selection and upgrade rules, workspace and session
lifecycle, work/queue/job/subagent operations, Host MCP manager and Host Schedule
management. See `SKILL.md` for global rules and the exit-code table.

## Profile, Host, Remote and upgrade rules

Use the user's configured Profile (or explicit `--profile`) and DSH home.
Never guess a Profile or target Session; identify it from the user's request
and the official roster. Use `--json config`, `--json config profiles` and
`--json config get hosts` for read-only target discovery, not interactive
`config select`. If the selected Host or SDK is unavailable, report the reason.
Do not install/upgrade plugins, change profiles, start/restart the Host or
enable its search index without separate authorization.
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

## Fast local TUI launch

Local interactive TUI delegation on macOS, Linux or Windows defaults to managed fast startup only
when stdin/stdout/stderr are all TTYs; the local (not Remote) `tui` route uses only
recognized interactive arguments; the selected Profile declares and enables PiTUI, whose
package resolves from the Profile and exposes `supervisorFastOverlay === 1` (PiTUI 0.8.1+); the helper
module exports schema version 1 and a supported projection; and the live read-only
projection returns an eligible overlay.
There is no exact DSH/PiTUI/Node version or release-install restriction (`link:`, `file:`
and `workspace:` local installs are accepted). Otherwise launch falls back to full official
startup (silent for ineligible cases unless `DSH_PI_CTL_DEBUG=1`). Fast startup performs a read-only projection through the installed
PiTUI `./supervisor-overlay` module; it never attaches the Native SDK or edits
Profile/Home/patch files.

Global `--no-fast` before the route forces full startup; there is no `--fast`,
subcommand or TOML key. Repeatable official launcher-prefix `--patch <path>` /
`--patch=<path>` values stay byte-for-byte in order after the inserted managed
`--patch`, so user patches retain precedence over the managed overlay. A late
`--patch` after app arguments, `--`, help/version, config dumps, `--profile`,
`--from-default-profile`, `--relogin`, conflicting `--session`/`-c`, Remote
targets and unknown arguments stay full. Successful fast startup prints no
upfront stderr notice. Under fast startup, the Supervisor disables all
non-startup rows except rows touched by an explicit CLI `--patch`; Host and
Client still load all plugins, and explicit CLI `--patch` keeps precedence. Use
`dsh-pi-ctl --no-fast` with the original arguments if the outer Supervisor also
needs those rows.

The durable immutable cache lives at
`$XDG_CONFIG_HOME/dsh-pi-ctl/startup-overlays/v1/` (or
`~/.config/dsh-pi-ctl/startup-overlays/v1/`), independent of `--config`.
Cache files are content-addressed and reusable across launches; new directories
use `0700`, same-directory temporary files use `0600`, and atomic `rename`
publishes or self-heals mismatched/corrupt content. Dotfiles/stow symlinks and
existing `0755` directories or `0644` files are tolerated; POSIX rejects only
group/world-writable cache directories (and non-directories). OSC 7577 Program
Resume depends on and verifies them. Never manually delete them while any
Program Resume may rely on it; clean up only manually after confirming no
dependency. Unexpected cache/IO, helper-import or output-validation failures
print one short secret-free diagnostic preserving a sanitized error code (such
as `cache:eacces`, `cache:unsafe-permissions` or
`helper-import:err_module_not_found`) and fall through once to full launch.
`DSH_PI_CTL_DEBUG=1` additionally prints sanitized skipped reasons for silent
ineligible fallbacks (default remains silent).

## Host MCP manager

These are root Host manager operations, separate from the per-handle
`session interact --mcp-servers-file` scoped MCP declaration in references/interaction.md.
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

## Host Schedule management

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
Before creating a Session, inspect existing Workspaces with
`workspace list --path <repo-root> --no-sessions` (or `workspace list --no-sessions`) and prefer
`session create --workspace ID` to reuse an existing project/repository Workspace. Avoid passing
`--cwd` with an ephemeral git worktree or one-off subdirectory path: the Host matches `--cwd` by
exact path string and creates a persistent Workspace for each unseen path (and there is no
Workspace delete command), so temporary worktree paths leave orphan entries in the Host Workspace
roster. For worktree-based tasks, create the Session in the existing repository Workspace
(`--workspace ID` or the canonical repository root `--cwd`) and switch into or create the git
worktree inside the Session (e.g., via native worktree tools). Use a new `--cwd` (or
`workspace create`) only for a distinct long-lived repository or project root.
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
`0.4.0-rc.2` / Native API 2, `observeJobs` omits attached foreground jobs and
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
