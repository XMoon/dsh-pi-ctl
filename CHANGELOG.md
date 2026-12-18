# Changelog / 更新日志

## Unreleased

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
