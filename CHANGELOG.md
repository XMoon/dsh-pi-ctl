# Changelog / 更新日志

## 0.2.1

### English

- **Default managed fast startup:** interactive local `tui` launches on macOS, Linux and Windows now default to managed fast startup when the selected Profile's PiTUI exposes `supervisorFastOverlay === 1` (available from PiTUI 0.8.1) and the live read-only projection succeeds. There is no exact DSH/PiTUI/Node version or release-install restriction, and `link:`/`file:`/`workspace:` local installs are supported; unsupported platforms, non-TTY runs, missing capabilities or ineligible projections silently fall back to full launch. Global `--no-fast` before the route forces full startup; there is no `--fast`, subcommand or TOML key.
- **Supervisor projection and cache:** fast startup keeps official launcher-prefix `--patch` precedence and argument order; the Supervisor disables all non-startup rows except startup rows and rows touched by an explicit CLI `--patch`, while Host and Client still load all plugins (use `--no-fast` when the outer Supervisor needs those rows). The persistent immutable owner-only cache lives at `$XDG_CONFIG_HOME/dsh-pi-ctl/startup-overlays/v1/` (default `~/.config/dsh-pi-ctl/startup-overlays/v1/`), is independent of `--config`, and is required by OSC 7577 Program Resume; clean it manually only when no resume depends on it. Successful fast startup prints no extra stderr; preflight failures print one short secret-free diagnostic and fall through once to full launch.
- **Agent Skill:** the bundled skill now guides agents to reuse an existing repository Workspace (`workspace list --no-sessions` + `session create --workspace ID`) instead of passing `--cwd` for temporary git worktrees or one-off subdirectories, which leave orphan Workspace entries because the Host matches `--cwd` exactly and has no Workspace delete command; run `dsh-pi-ctl skills update` to refresh an installed skill.
- **Pairing and SDK provenance:** recommended pairing is PiTUI 0.8.1 + DSH `0.4.0-rc.2` on Native API 2; Native API 1 Profiles (including PiTUI 0.7.1 + DSH `0.3.0-rc.5`) remain supported. `types/native-client.d.mts` matches the released PiTUI 0.8.1 SDK declaration byte-for-byte and `types/SOURCE` records the release provenance.

### 简体中文

- **默认受管快速启动**：macOS、Linux 与 Windows 的本地交互 `tui` 启动现在默认使用受管快速启动，前提是所选 Profile 的 PiTUI 提供 `supervisorFastOverlay === 1`（PiTUI 0.8.1 起提供）且实时只读投影通过。不限定 DSH/PiTUI/Node 精确版本或发布安装来源，并支持 `link:`/`file:`/`workspace:` 本地安装；不支持平台、非 TTY、缺少能力或投影不适用时静默回退完整启动。路由前的全局 `--no-fast` 强制完整启动；不提供 `--fast`、子命令或 TOML 配置键。
- **Supervisor 投影与缓存**：快速启动保留官方 launcher 前缀 `--patch` 的优先级与参数顺序；Supervisor 关闭除启动行和显式 CLI `--patch` 触及行外的所有非启动行，Host 与 Client 仍加载全部插件（外层 Supervisor 需要这些行时使用 `--no-fast`）。持久、不可变、仅属主可读写的缓存位于 `$XDG_CONFIG_HOME/dsh-pi-ctl/startup-overlays/v1/`（默认 `~/.config/dsh-pi-ctl/startup-overlays/v1/`），不受 `--config` 影响，并被 OSC 7577 Program Resume 依赖；仅确认无依赖后手动清理。成功快速启动不输出额外 stderr；预检失败只输出一次简短且不含路径/密钥的诊断，并单次回退完整启动。
- **Agent Skill**：内置 Skill 引导优先复用已有仓库 Workspace（`workspace list --no-sessions` + `session create --workspace ID`），不要为临时 git worktree 或一次性子目录传入 `--cwd`：Host 按精确路径匹配且没有 Workspace 删除命令，会留下孤儿 Workspace 记录；已安装的 Skill 可用 `dsh-pi-ctl skills update` 刷新。
- **配对与 SDK 来源**：推荐配对为 PiTUI 0.8.1 + DSH `0.4.0-rc.2`（Native API 2）；既有 Native API 1 Profile（包括 PiTUI 0.7.1 + DSH `0.3.0-rc.5`）继续受支持。`types/native-client.d.mts` 与已发布的 PiTUI 0.8.1 SDK 声明逐字节一致，`types/SOURCE` 记录发布来源。

## 0.2.0

### English

- Adds persistent Remote Host routing in `config.toml` with nested `[hosts.<key>].url` entries, built-in `local`, stored `default_host`, global `--host <key|base-url>`, and explicit `remote login`/`remote logout` through the installed Native SDK auth owner. Remote Native commands, Remote TUI delegation and cached credentials never fall back to a Local Host; client-local commands and host administration remain local-only, and Remote capability failures preserve their SDK error codes.
- Admits Native Client API 1 (PiTUI 0.6.0–0.7.x) and API 2 (PiTUI 0.8.0+) in the selected Profile while keeping API 1 behavior unchanged. Recommended pairing for 0.2.0: PiTUI 0.8.0 + DSH `0.4.0-rc.1` on Native API 2; existing API 1 Profiles (including PiTUI 0.7.1 + DSH `0.3.0-rc.5`) remain supported.
- `file list` and `file read` follow API 2 absolute Host directory/file paths; `file read` resolves a relative path only from an explicit absolute `--base-file`, and the Host adjudicates path syntax and permissions. Both accept optional `--host-id` for a non-local execution Host on API 2; an API 1 Profile rejects `--host-id` with `CTL_SDK_CAPABILITY` (exit 4) before any RPC instead of silently ignoring it.
- `session search --content` and `--all` handle API 2 `available` and `complete`: `available: false` maps to `unavailable` / `CTL_SEARCH_UNAVAILABLE` (exit 4) instead of an empty result, `--all` retains the successful `metadata` envelope alongside the content outcome, and `available` / `complete` pass through unchanged when search is available. API 1 results without those fields stay unchanged.
- `session search --content` and `--all` accept Native API 2 `--archived <exclude|include|only>`, `--expanded`, repeatable `--seen <id>` and `--continuation` (required with `--content` or `--all`, else exit 2 before attach; under `--all` they affect only the content leg) and pass through `progressState` when supplied; API 1 refuses the new options with `CTL_SDK_CAPABILITY` (exit 4) without calling `searchSessions`, while `--all` retains the successful `metadata` envelope.
- `queue resume <id>` resumes a stopped pending inbox through official `resumeQueue` as an archive-gated owned-handle admission (no `--parent`); API 1 or a missing method returns `CTL_SDK_CAPABILITY` (exit 4), `rejected` exits 1, and `unknown` exits 3 without retry.
- `workspace env update <environment-id> <paths...>` and `workspace env check [paths...]` expose Native API 2 Host Workspace environment mutation and passive availability checks: update requires nonempty paths, validates paths under the Local/Remote Workspace Host-path rules without Client stat/resolve/dedup, and never retries; check accepts an empty list and relative candidate paths without local/Remote absolute-path rejection. `workspace list` (including `--no-sessions`) and `workspace create` preserve optional `environmentId` / `additionalPaths` when supplied, and `doctor` adds a sixth root probe `features["workspace.environment"]` requiring Native API 2 and both environment root methods.
- `schedule create` and `schedule edit` accept API 2 `target.create.workspaceId` (non-empty string) with `target.create.cwd` mutually exclusive; passing both or an empty `workspaceId` exits 2 before attach, and an API 1 Profile rejects `workspaceId` with `CTL_SDK_CAPABILITY` (exit 4) before sending the write.
- Under DSH `0.4.0-rc.1` / API 2, `job list` reflects the official `observeJobs` scope: it lists only non-attached (detached) Session-owned and unowned jobs; attached foreground jobs are omitted until detach.
- The bundled Agent Skill now uses progressive disclosure: a concise `SKILL.md` entry plus domain manuals in `references/*.md` (`skills show --files` lists them and `skills show <relative-file>` reads any listed file). `skills install`/`update`/`uninstall` manage the multi-file directory and a per-file `files` marker, and `skills update` smoothly migrates existing single-file (`digest`/`sha256`) installations without overwriting locally modified copies.
- `types/native-client.d.mts` matches the released PiTUI 0.8.0 SDK declaration byte-for-byte and `types/SOURCE` records the release provenance; README and the bundled Agent Skill document the API 1 / API 2 compatibility and new parameters.

### 简体中文

- 在 `config.toml` 中增加持久 Remote Host 路由：嵌套 `[hosts.<key>].url`、内置 `local`、持久 `default_host`、全局 `--host <key|base-url>`，以及通过已安装 Native SDK 认证 owner 的显式 `remote login` / `remote logout`。Remote Native 命令、Remote TUI 委派与凭据缓存绝不回退到 Local Host；客户端本地命令与 Host 管理保持仅限本地，Remote 能力失败保留 SDK 错误码。
- 同时准入所选 Profile 中的 Native Client API 1（PiTUI 0.6.0–0.7.x）与 API 2（PiTUI 0.8.0+），保持 API 1 行为不变。0.2.0 推荐配对：PiTUI 0.8.0 + DSH `0.4.0-rc.1`（Native API 2）；既有 API 1 Profile（包括 PiTUI 0.7.1 + DSH `0.3.0-rc.5`）继续受支持。
- `file list` 与 `file read` 遵循 API 2 的绝对 Host 目录/文件路径语义；`file read` 的相对路径仅在显式绝对 `--base-file` 下解析，路径语法与权限由 Host 裁决。两者在 API 2 上支持可选 `--host-id` 以指定非本地执行 Host；API 1 Profile 在发 RPC 前以 `CTL_SDK_CAPABILITY`（退出 4）拒绝 `--host-id`，不会静默忽略。
- `session search --content` 与 `--all` 适配 API 2 的 `available` 与 `complete`：`available: false` 映射为 `unavailable` / `CTL_SEARCH_UNAVAILABLE`（退出 4）而不是空结果；`--all` 在保留内容结果的同时保留成功的 `metadata`，内容可用时原样透传 `available` / `complete`。没有这些字段的 API 1 结果保持不变。
- `session search --content` 与 `--all` 支持 Native API 2 的 `--archived <exclude|include|only>`、`--expanded`、可重复 `--seen <id>` 与 `--continuation`（必须搭配 `--content` 或 `--all`，否则在 attach 前退出 2；`--all` 下仅作用于内容分支），并在 SDK 提供时原样透传 `progressState`；API 1 带新参数时不调用 `searchSessions` 并返回 `CTL_SDK_CAPABILITY`（退出 4），`--all` 仍保留成功的 `metadata`。
- `queue resume <id>` 通过官方 `resumeQueue` 继续已停止的 pending inbox，属于 archive-gated 的 owned-handle 准入（无 `--parent`）；API 1 或缺少方法返回 `CTL_SDK_CAPABILITY`（退出 4），`rejected` 退出 1，`unknown` 退出 3 且不重试。
- `workspace env update <environment-id> <paths...>` 与 `workspace env check [paths...]` 暴露 Native API 2 Host Workspace 环境变更与被动可用性检查：update 要求非空路径，按 Local/Remote Workspace Host 路径规则校验且不在 Client 端 stat/resolve/去重、绝不重试；check 允许空列表与相对候选路径，不做本地/远程绝对路径拦截。`workspace list`（含 `--no-sessions`）与 `workspace create` 在 Host 提供时保留可选 `environmentId` / `additionalPaths`，`doctor` 增加第 6 个根探测 `features["workspace.environment"]`（要求 Native API 2 且两个环境根方法都存在）。
- `schedule create` 与 `schedule edit` 支持 API 2 `target.create.workspaceId`（非空字符串），且与 `target.create.cwd` 互斥；同时传入两者或传入空 `workspaceId` 会在 attach 前以退出 2 拒绝；API 1 Profile 会在发出写请求前以 `CTL_SDK_CAPABILITY`（退出 4）拒绝 `workspaceId`。
- 在 DSH `0.4.0-rc.1` / API 2 下，`job list` 反映官方 `observeJobs` 口径：仅列出非 attached（detached）的 Session-owned 与 unowned jobs，attached foreground job 在 detach 前省略。
- 内置 Agent Skill 采用渐进披露拆分：精简的 `SKILL.md` 入口配合 `references/*.md` 按域参考手册（`skills show --files` 列出文件，`skills show <relative-file>` 读取任意已列出文件）。`skills install`/`update`/`uninstall` 托管多文件目录与逐文件 `files` 标记，且 `skills update` 可从既有单文件（`digest`/`sha256`）安装平滑迁移，绝不覆盖本机已修改副本。
- `types/native-client.d.mts` 与已发布的 PiTUI 0.8.0 SDK 声明逐字节一致，`types/SOURCE` 记录发布来源；README 与内置 Agent Skill 记录 API 1 / API 2 兼容及新参数。

## 0.1.3

### English

- Pairs with PiTUI 0.7.1 and DSH `0.3.0-rc.5`. `session fork`, `file list`, `interaction`, Schedule/MCP and long-wait behavior require PiTUI 0.7.1; the base Native SDK floor remains `>=0.6.0` with Native API 1, and missing methods return `CTL_SDK_CAPABILITY` (exit 4).
- In-window untested DSH installs and upgrades now require explicit confirmation: CTL warns that compatibility is not guaranteed, prints a rollback command with the data-format caveat, asks for confirmation in a terminal, and requires `--yes` in non-interactive use (otherwise exit 1 with `CTL_UNTESTED_CONFIRMATION_REQUIRED`). `--yes` unifies confirmation skipping for regular, untested-DSH and `--force` installs while keeping warnings and rollback guidance on stderr.
- `--force` allows `install` / `upgrade` outside the compatibility window (not with `--check`); it is marked DANGEROUS in `--help` and is never suggested in default errors. Same-version installs/upgrades short-circuit as no-ops, rollback commands appear only when a risky target exists, and in-window untested-DSH evaluation uses the active matrix and fails closed when `dshBefore` is missing.
- `session fork <id> [--at-seq <n>]` creates a new Session through the official `forkSession`, from the latest cut or a non-negative source cut, without opening, activating or renaming the target; it preserves detached receipt/exit semantics and returns `CTL_SDK_CAPABILITY` when the installed SDK lacks `forkSession`.
- `session deliverables <id>` reads canonical `deliverables/presented` declarations across one fixed history cut (optional `--parent`, `--before-seq`, `--through-seq`, `--max-messages`, `--page-limit`), reporting cursor, pages, `hasMore` and `complete`. It does not prove files still exist; bytes and images still use `file read` / `attachment read`.
- `session read --compact` and `session wait --compact` project canonical records; `session wait --no-output` omits the output payload (mutually exclusive with `--compact` and `--max-messages`, allows `--after-seq`) without changing the official stopping cut or exit codes; `session wait-any <ids...>` passively waits on multiple Sessions in one Client, locks the first `idle` / `input-required` winner, returns per-target dispositions, and preserves timeout, failure and interruption semantics.
- `session create ... --title <text>` applies one separate owned rename after a committed create (including `--cwd`) and reports partial `phase: "rename"` results with the original creation receipt; `subagent list <id> --running` filters after the first snapshot to running/diagnostic descendants; `workspace list [--path <host-path>] [--no-sessions]` adds exact Host-path filtering and a compact projection while preserving global archive/pin sets.
- Top-level `interaction list <session-id>`, `interaction answer <ref-json> <answers-json>` and `interaction approve <ref-json> <decision>` add cross-process live-query interaction (`observed-only`, copyable opaque `ref`, strict pre-attach validation, `--wait-ms`, only `allowed-once` / `rejected`); `session interact` and its default callbacks mode are unchanged. `acknowledged-unconfirmed` exits 0 as a write receipt without claiming a winner; `not-observed` / `revoked` exit 1; `unknown` exits 3 and is never retried.
- `file list <id> <path>` passively lists direct children of a Host workspace directory with `{ path, entries, truncated }`; `"."` means the workspace root, the path is never resolved against Client cwd, and no recursive, search, stat or watch mode is added.
- `mcp list`, `mcp probe <name>` and `mcp restart <name>` add Host MCP manager roster reads, independent probes and remount admission (admission is not `connected`; re-read the roster). They do not open Sessions, modify global MCP/OAuth configuration or print credentials, and are distinct from per-handle `session interact --mcp-servers-file`.
- `schedule limits|catalog|list|read|history` provide passive Host Schedule reads; `schedule create` and `schedule edit` validate strict timing/target JSON (7 timing and 3 target shapes, `--prompt`/`--stdin`, partial patch with explicit `--expected-updated-at` CAS); `schedule run <id>` requests one immediate delivery admission. No delete/watch or local timers are added.
- `doctor` adds `sdk-present` / `sdk-missing` / `not-verified` root feature probes for `session.fork`, `file.list`, `mcp.manager` and `schedule` (alongside the existing `session.search.content`), clarifies that probes are not Host readiness, and documents that owned-handle live-query capabilities are adjudicated by invocation (`CTL_SDK_CAPABILITY`, exit 4).
- Pending attaches stay alive through signal unwind: SIGINT/SIGTERM during a pending attach or doctor now produce 130/143, abort the attach and emit one truthful envelope; a late-resolved attach closes once and restores `DSH_HOME`; normal attaches exit promptly and existing unknown-write / cleanup precedence is preserved.
- `types/native-client.d.mts` matches the released PiTUI 0.7.1 SDK declaration byte-for-byte and `types/SOURCE` records the release provenance; README and the bundled Agent Skill document the full 0.1.3 command surface.

### 简体中文

- 与 PiTUI 0.7.1、DSH `0.3.0-rc.5` 配套。`session fork`、`file list`、`interaction`、Schedule/MCP 与长等待行为需要 PiTUI 0.7.1；Native SDK 基础门槛仍为 `>=0.6.0` 与 Native API 1，缺少对应方法时返回 `CTL_SDK_CAPABILITY`（退出 4）。
- 窗口内未测试 DSH 的安装/升级现在需要显式确认：CTL 提示兼容性不受保证，输出带数据格式变化提示的回退命令，在交互终端要求确认；非交互模式必须传入 `--yes`，否则以退出码 1 返回 `CTL_UNTESTED_CONFIRMATION_REQUIRED`。`--yes` 统一跳过普通安装/升级、未测试 DSH 与 `--force` 的确认提示，同时保留 stderr 上的风险与回退提示。
- `--force` 可绕过兼容窗口执行 `install` / `upgrade`（不能与 `--check` 同用）；它仅作为 `--help` 中标为 DANGEROUS 的选项，不在默认错误中推荐。同版本安装/升级直接作为无操作返回；仅在存在风险目标时输出回退命令；未测试 DSH 按当前矩阵判定，缺少 `dshBefore` 时 fail-closed。
- `session fork <id> [--at-seq <n>]` 通过官方 `forkSession` 从最新或指定的非负源序列 cut 创建新 Session，不打开、激活或重命名新目标；保留 detached 回执与退出码语义；已安装 SDK 缺少 `forkSession` 时返回 `CTL_SDK_CAPABILITY`。
- `session deliverables <id>` 在一个固定历史截止点内读取 canonical `deliverables/presented` 声明（支持 `--parent`、`--before-seq`、`--through-seq`、`--max-messages`、`--page-limit`），报告 cursor、页数、`hasMore` 与 `complete`；不证明文件仍存在，字节与图片仍分别使用 `file read` / `attachment read`。
- `session read --compact` 与 `session wait --compact` 投影 canonical 记录；`session wait --no-output` 省略 output（与 `--compact`、`--max-messages` 互斥，允许 `--after-seq`），不改变官方 stopping cut 与退出码；`session wait-any <ids...>` 在单一 Client 内被动等待多个 Session，锁定首个 `idle` / `input-required` 赢家，返回逐目标 disposition，并保留 timeout、失败与中断语义。
- `session create ... --title <text>` 在原 create（含 `--cwd`）以 committed 返回后，另执行一次受控 rename，并在部分失败时返回带原 create 回执的 `phase: "rename"` 结果；`subagent list <id> --running` 在首次快照后筛选 running/diagnostic 后代；`workspace list [--path <host-path>] [--no-sessions]` 增加精确 Host 路径过滤与精简投影，同时原样保留全局归档/Pin 集合。
- 顶层 `interaction list <session-id>`、`interaction answer <ref-json> <answers-json>` 与 `interaction approve <ref-json> <decision>` 提供跨进程 live-query 交互（`observed-only`、可复制不透明 `ref`、attach 前严格校验、`--wait-ms`、仅接受 `allowed-once` / `rejected`）；`session interact` 及其默认 callbacks 模式保持不变。`acknowledged-unconfirmed` 按写回执退出 0 但不声称获胜；`not-observed` / `revoked` 退出 1；`unknown` 退出 3 且绝不重试。
- `file list <id> <path>` 被动列出 Host 工作区目录的直接子项，返回 `{ path, entries, truncated }`；`"."` 表示工作区根，路径不按 Client cwd 解析；不添加递归、搜索、stat 或 watch。
- `mcp list`、`mcp probe <name>` 与 `mcp restart <name>` 增加 Host MCP manager 完整名册读取、独立探测与重新挂载准入（accepted 不代表 `connected`，需重新读取名册）。不打开 Session、不修改全局 MCP/OAuth 配置、不输出凭据，并区别于 per-handle `session interact --mcp-servers-file`。
- `schedule limits|catalog|list|read|history` 提供 Host Schedule 被动读取；`schedule create` 与 `schedule edit` 对 timing/target JSON 做严格校验（7 种 timing、3 种 target，`--prompt`/`--stdin`，partial patch 与显式 `--expected-updated-at` CAS）；`schedule run <id>` 请求一次立即投递准入。不添加 delete/watch 或本地定时器。
- `doctor` 新增 `session.fork`、`file.list`、`mcp.manager` 与 `schedule` 的 `sdk-present` / `sdk-missing` / `not-verified` 根方法探测（与既有的 `session.search.content` 并列），说明探测不代表 Host readiness；owned-handle 的 live-query 能力由实际调用判定（`CTL_SDK_CAPABILITY`，退出 4）。
- 修复挂起 attach 期间的信号生命周期：pending attach 或 doctor 收到 SIGINT/SIGTERM 时按 130/143 退出、中止 attach 并输出单个真实结果；延迟返回的 attach 只关闭一次并恢复 `DSH_HOME`；正常 attach 及时退出，既有 unknown-write / cleanup 优先级保持不变。
- `types/native-client.d.mts` 与已发布的 PiTUI 0.7.1 SDK 声明逐字节一致，`types/SOURCE` 记录发布来源；README 与内置 Agent Skill 记录了完整的 0.1.3 命令面。

## 0.1.2

### English

- Node.js engine range now matches PiTUI (`^24.22.3 || >=26.13.1`), with the pinned mise toolchain on Node 24.22.3.
- Compatibility checks evaluate prerelease DSH peers, no longer block on a separate recommended-DSH npm lookup, and accept source overrides via `--registry` / `--compat-matrix-root` or `DSH_PI_CTL_REGISTRY` / `DSH_PI_CTL_COMPAT_MATRIX_ROOT`. Independent HTTPS CDN tarballs are accepted for mirrors.
- `interact` returns the actual rejected/unknown exit code, Commander usage errors emit one result in JSON/non-TTY modes, `session read` leaves message-window bounds to the SDK, and implicit default DSH homes are not persisted into `config.toml`.
- Launcher discovery accepts standard POSIX shell shims and npm/pnpm/Aube/cmd-shim Windows wrappers by binding the referenced relative target to the installed `@deepseek-ai/dsh` package bin.
- Removed redundant Native method checks and SDK-owned MCP/image/question validation, and simplified the bundled skill installer to a single-file managed copy with lightweight hashes and symlink checks; legacy v0.1.x single-file markers remain accepted and migrate on update.

### 简体中文

- Node.js 引擎范围对齐 PiTUI（`^24.22.3 || >=26.13.1`），mise 固定工具链升级到 Node 24.22.3。
- 兼容性检查支持预发布 DSH peer，不再因独立查询推荐 DSH 的 npm 元数据而阻断，并支持用 `--registry` / `--compat-matrix-root` 或 `DSH_PI_CTL_REGISTRY` / `DSH_PI_CTL_COMPAT_MATRIX_ROOT` 覆盖源；镜像源可指向独立 HTTPS CDN 的 tarball。
- `interact` 返回实际 rejected/unknown 退出码；Commander 用法错误在 JSON/非 TTY 模式下只输出一次；`session read` 将消息窗口边界交给 SDK；不再把隐式默认 DSH Home 写入 `config.toml`。
- Launcher 发现按引用的相对目标与已安装 `@deepseek-ai/dsh` 包 bin 绑定（并校验包身份），兼容常见 POSIX shell shim 及 Windows npm/pnpm/Aube/cmd-shim wrapper。
- 移除冗余的 Native 方法检查与重复的 MCP/图片/问题细分校验，并将内置 Skill 安装器简化为带轻量哈希和 symlink 保护的单文件受管副本；兼容旧版 v0.1.x 单文件 marker 并在更新时迁移。

## 0.1.1

### English

- Optional Bash, Zsh and Fish completion for local CTL command and option names, without DSH or a running Host.
- Native commands require stable PiTUI 0.6.0 or later and API 1; the installed SDK decides DSH runtime and Host wire compatibility. Local doctor reports observed optional content-search method availability.

### 简体中文

- 支持可选的 Bash、Zsh 和 Fish 本地命令名及选项名补全，无需 DSH 或运行中的 Host。
- Native 业务命令要求稳定版 PiTUI 0.6.0 或以上及 API 1，由已安装 SDK 判定 DSH Runtime 和 Host wire 兼容性；本地 doctor 报告实际观察到的可选内容搜索方法。

## 0.1.0

### English

Initial release of the unified PiTUI CLI for interactive launch and agent
automation, using official DSH delegation and the selected Profile's Native Client.

Companion release: [dsh-pi-tui 0.6.0](https://github.com/XMoon/dsh-pi-tui/releases/tag/v0.6.0) ([project](https://github.com/XMoon/dsh-pi-tui)).
Recommended pairing: PiTUI 0.6.0 and DSH `0.2.2-rc.5`. Install separately:

```sh
npm install -g @xmoon76/dsh-pi-ctl@0.1.0
```

- TOML configuration commands, interactive Profile discovery and selection,
  automatic runtime discovery, doctor and Host status.
- Transparent official daemon, Web, ACP and plugin management delegation.
- Compatibility-aware PiTUI install, upgrade and explicit online checks.
- Human-readable terminal output, structured pipe output, grouped help and local diagnostics.
- Bundled Agent Skill discovery, offline installation, updates and removal for
  Universal and Claude Code, with on-demand resource reads and root help onboarding.
- Session listing, index-independent metadata search and optional content search,
  passive reads, queue/steer prompt submission,
  NDJSON follow, wait and request-ID acceptance reconciliation.
- Session roster filters, one-shot owned snapshots, and scoped passive pending-input sampling.
- Explicit live Question/Approval interaction via a retained Session and bidirectional NDJSON, with initial prompt receipts and local-only detach.
- Handle-scoped literal SystemPrompt and MCP contributions through local files, including scope-only interaction.
- Workspace-first cwd Session creation, rename, archive/unarchive, cancellation
  and Workspace management; ordinary writes refuse archived Sessions.
- Text-only queued inbox editing, removal and steering; Job roster, logs, follow and stop;
  Subagent observation and explicit direct continuable child info/status/read/send/cancel.
- Model, Agent preset, permission preset and Plan configuration; read-only Session policy.
- Host command execution, skill discovery, ordered file/image prompt and
  command attachments, passive Host file/image reads and Subagent model settings CAS.
- JSON results preserve admission, unknown and partial-publication semantics;
  interruption releases local observations without implicitly cancelling Host work.

Requires Node 24.9 or later within Node 24. Native commands require DSH 0.2.2-rc.5 and a PiTUI
Native Client supporting API 1 and Host protocol `dsh-pi-tui/local/3`.
Supports Linux, macOS and Windows x64.

### 简体中文

首个统一 PiTUI CLI 版本，支持官方交互启动和基于所选 Profile Native Client 的自动化。

配套发布：[dsh-pi-tui 0.6.0](https://github.com/XMoon/dsh-pi-tui/releases/tag/v0.6.0)（[项目](https://github.com/XMoon/dsh-pi-tui)）。
推荐配对 PiTUI 0.6.0 与 DSH `0.2.2-rc.5`。独立安装：

```sh
npm install -g @xmoon76/dsh-pi-ctl@0.1.0
```

- TOML 配置管理、交互式 Profile 发现及选择、Runtime 自动发现、doctor 及 Host 状态查询。
- 官方 daemon、Web、ACP 和插件管理命令透明委派。
- 兼容性感知的 PiTUI 安装、升级和显式在线检查。
- 人类可读终端输出、结构化管道输出、分组帮助与本地诊断。
- 内置 Agent Skill 的发现、离线安装、更新及卸载，支持 Universal 和 Claude Code、
  按需读取资源以及根帮助接入指引。
- Session 列表、无需索引的元数据搜索及可选内容搜索、被动读取、
  queue/steer 消息投递、NDJSON 实时观察、
  wait 及基于 requestId 的接受结果对账。
- Session 列表筛选、一次性 owned 快照和显式范围的被动待输入采样。
- 显式实时 Question/Approval 交互：双向 NDJSON、初始消息回执及仅本地 detach。
- 从本地文件持有字面 SystemPrompt 和作用域 MCP 贡献，支持仅持有贡献的交互。
- 按 cwd 创建或复用 Workspace 后创建成员 Session、重命名、归档/反归档、
  取消及 Workspace 管理；普通写入拒绝已归档 Session。
- 纯文本 queued 条目编辑、移除及 steer；Job 列表、日志、观察和停止请求；
  Subagent 观察及显式直接 continuable 子 Agent 的 info/status/read/send/cancel。
- Model、Agent Preset、Permission Preset、Plan 配置及只读 Session Policy。
- Host 命令执行、Skill 目录、有序文件/图片消息与命令附件、
  被动 Host 文件/图片读取，以及 Subagent 模型设置 CAS。
- JSON 保留接受、unknown、部分发布等真实语义；中断只释放本地观察，
  不隐式取消 Host 工作。

需要 Node 24.9 或以上的 24.x。Native 业务命令需要 DSH 0.2.2-rc.5 及支持 API 1 和 Host protocol
`dsh-pi-tui/local/3` 的 PiTUI Native Client。支持 Linux、macOS 和 Windows x64。
