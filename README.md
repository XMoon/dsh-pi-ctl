# dsh-pi-ctl

DeepSeek Harness PiTUI 的统一命令行入口，提供交互式启动、安装升级、日常管理和 Agent 自动化。
启动和管理委派官方 DSH；业务命令直接使用所选 Profile 已安装的 Native Client，
不安装第二套 DSH/SDK，不隐式启动 Host，不读取私有会话存储。

[English](README.en.md) · [更新日志](CHANGELOG.md) · [MIT](LICENSE)

## 前置条件

- Node.js `^24.22.3` 或 `>=26.13.1`，Linux、macOS 或 Windows x64，已安装 DSH。Windows Native 命令限同用户、本地固定 NTFS Profile。
- 启动需要已安装并启用 [PiTUI](https://github.com/XMoon/dsh-pi-tui) 的 Profile，
  TUI 遵循 PiTUI 的 backend 配置。首次安装可使用下方 `install` 命令。
- Native 业务命令另需所选 Profile 实际安装的稳定版 PiTUI（>=0.6.0）及其 Native API 1
  （PiTUI 0.6.0–0.7.x）或 Native API 2（PiTUI 0.8.0+），以及同用户运行的 Daemon。
  由该 [Native SDK](https://github.com/XMoon/dsh-pi-tui/blob/main/docs/user/native-client.md)
  判定 DSH Runtime 与 Host wire 兼容性；不兼容时保留实际错误及非零退出。
  旧版仍可使用官方启动、管理及安装检查入口，不受 Native 准入限制。
  0.2.1 的 `session fork`、`file list`、`interaction`、Schedule/MCP 等能力以及长等待行为需要 PiTUI 0.7.1；
  旧 SDK 缺少对应方法时返回 `CTL_SDK_CAPABILITY`（退出 4）。仅 API 2 支持的能力与参数
  （`queue resume`，`workspace env update` / `workspace env check`，
  `file read` / `file list` 的 `--host-id`，
  `session search` 的 `--archived` / `--expanded` / `--seen` / `--continuation`，
  以及 schedule 的 `target.create.workspaceId`）
  在 API 1 Profile 上发 RPC 前返回 `CTL_SDK_CAPABILITY`（退出 4），不会静默忽略。
  Remote Host 选择要求 Native API 2 及增量的
  `attachRemoteNativeClient`、`loginNativeRemote`、`logoutNativeRemote` 导出，
  且 Host 支持所需的 Remote 身份 schema。API 1 Profile 保留本地 Native 能力；
  缺少 Remote 导出时返回 `CTL_SDK_CAPABILITY`（退出 4），绝不回退到本地。

0.2.1 推荐配对：PiTUI 0.8.1 + DSH `0.4.0-rc.2`（Native API 2）；
PiTUI 0.6.0–0.7.x 的 API 1 Profile 继续受支持（包括 PiTUI 0.7.1 + DSH `0.3.0-rc.5`）。

## 安装

```sh
npm install -g @xmoon76/dsh-pi-ctl
dsh-pi-ctl install
```

已安装 DSH 时，`install` 发现或选择 Profile，根据正式发布兼容矩阵、实际
Runtime 和 npm 元数据选择 PiTUI 版本；`upgrade --check` 查看推荐版本，
`upgrade` 执行兼容升级。可显式指定精确版本或 npm Tag（如 `next`）。
当当前 DSH 位于兼容窗口内但尚未列入已测试版本列表时，会提示该版本未经测试且不保证兼容，
并在交互终端要求二次确认（可使用 `--yes` 跳过确认提示，风险提示与回退当前版本的命令仍会输出；
回退不保证无副作用，升级可能改变数据格式）。
旧 DSH 优先建议通过原安装管理器升级，也可明确选择历史兼容版。
跨 DSH Runtime 或 Host 协议升级，或首次更新早于 root-owned runtime 的旧 Host 时，
先结束运行中的工作、备份 Profile 和数据、显式停止旧 Host，再更新并以受支持的配对启动。
同 Runtime、同协议的 root-owned Host 可在安装新包时继续运行；采用新 build 需要显式执行
`daemon restart`。参见 [PiTUI Daemon 指南](https://github.com/XMoon/dsh-pi-tui/blob/main/docs/user/daemon.md)。
CTL 不升级 DSH，安装时不自动启动、停止或重启 Host。

```sh
dsh-pi-ctl upgrade --check
dsh-pi-ctl upgrade
dsh-pi-ctl install next
dsh-pi-ctl --profile pi-tui install -- --no-progress
dsh-pi-ctl --json doctor --online
```

只有显式在线命令联网。非交互模式须明确或预先配置 Profile，历史版本须显式
选择；窗口内未测试 DSH 在非交互模式下须显式传入 `--yes` 确认。
`--json` 支持只读检查，不包装官方安装器输出。
`install`、`upgrade` 与 `doctor --online` 支持 `--registry <url>` 和
`--compat-matrix-root <url>` 覆盖 npm registry 与兼容矩阵基地址，也可用环境变量
`DSH_PI_CTL_REGISTRY` 与 `DSH_PI_CTL_COMPAT_MATRIX_ROOT`（CLI 参数优先）。
基地址仅支持 HTTP(S)，不得含凭据、查询或片段；`doctor` 的这两个选项须与
`--online` 联用。镜像源发布包的 `dist.tarball` 可指向独立 HTTPS CDN（HTTP
registry 下也允许 HTTP tarball）。
智能安装在 `--` 后接受 `--save-exact`、`--no-progress` 和
`--reporter=<mode>`，其他 pnpm 参数使用 `plugin` 原样委派。
TUI 发布兼容性不等于 Native SDK/Host 兼容性。

### Shell 补全（可选）

安装 CTL 后，可按 Shell 加载以下脚本（Zsh 在 `compinit` 后执行）：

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

补全仅提供 CTL 本地命令名和选项名，不需要 DSH、Host 或网络；不补全委派后的参数或资源 ID。
如需持久生效，请自行配置 Shell 启动文件。

## 启动 PiTUI

```sh
dsh-pi-ctl
dsh-pi-ctl -c
dsh-pi-ctl --session
dsh-pi-ctl tui --session my-project --preset standard
```

无参数时仅在交互终端启动。将 CTL 全局选项放在 `tui` 前，后续参数原样交给官方
DSH/PiTUI。使用 `tui --help` 查看上游帮助；CTL `--json` 不适用于委派命令。

在 macOS、Linux 或 Windows 的交互终端中，本地 TUI 启动默认使用受管快速启动：只要所选 Profile
已安装并启用 PiTUI、具备所需内部能力（`supervisorFastOverlay === 1`，PiTUI 0.8.1 起提供）且实时只读投影通过即可；
支持 `link:`、`file:`、`workspace:` 本地开发与本地包安装，不限定 DSH、PiTUI 或 Node 的精确版本。
快启动通过所选 Profile 已安装 PiTUI 的只读投影计算并发布不可变 overlay，再委派官方 DSH 启动；
不附加 Native SDK、不修改用户 Profile/Home/patch。其他不支持平台、非 TTY、缺少所需能力、
投影不适用或参数不属于可安全识别的本地交互形态时，静默回退完整启动；设置
`DSH_PI_CTL_DEBUG=1` 可在这些回退时向 stderr 打印脱敏的跳过原因（默认静默）。
全局 `--no-fast` 必须放在路由前，强制完整启动；不提供 `--fast` 或 TOML 配置键。

官方 launcher 前缀中可重复的 `--patch <path>` / `--patch=<path>` 原样保留并继续优先于
受管 overlay（受管 `--patch` 插在用户参数之前）；只有前缀位置的 `--patch` 才允许快速启动。
`--`、帮助/版本、配置转储、`--from-default-profile`、`--profile`、迟到的 `--patch`、
冲突的 `--session`/`-c`、`--relogin`、Remote 和其他未知参数均保持完整启动。快速启动时，
Supervisor 侧会关闭除启动行与显式 CLI `--patch` 触及行外的所有非启动行；Host 与 Client
仍完整加载全部插件，显式 CLI `--patch` 保持优先。如果外层 Supervisor 也需要加载这些非启动行，
请保留原参数使用 `dsh-pi-ctl --no-fast`。成功的快速启动不输出额外 stderr 提示。

受管缓存持久保存在 `$XDG_CONFIG_HOME/dsh-pi-ctl/startup-overlays/v1/`（未设置时
`~/.config/dsh-pi-ctl/startup-overlays/v1/`），不受 `--config` 影响；文件内容寻址、可跨启动复用，
且 OSC 7577 Program Resume 依赖并校验它。新目录以 `0700`、临时文件以 `0600` 创建，并在同目录写入
临时文件后以原子 `rename` 发布；现有内容不匹配或损坏的缓存会被原子覆盖自愈。作为用户私有缓存，
兼容 dotfiles/stow 符号链接以及既有的 `0755` 目录与 `0644` 文件，POSIX 下仅拒绝组/其他用户可写的
缓存目录（及非目录）。不要在有 Program Resume 依赖时手动清理；仅在确认无依赖后自行删除该缓存目录，
CLI 不自动清理。预检缓存/辅助模块失败只输出简短、不含路径/密钥/完整参数或 Profile 名的诊断，
并保留脱敏错误码（如 `cache:eacces`、`cache:unsafe-permissions`、`helper-import:err_module_not_found`），
单次回退完整启动。Windows 支持快速启动，但不使用 OSC 7577。

## 配置和连接

`daemon`、`web`、`acp`、`plugin` 也使用官方 CLI 委派。CTL 全局选项放在前面，
后续参数及退出状态归 DSH。`plugin` 通过 DSH 的 pnpm 入口转发参数；
`acp stdio` 必须明确或预先配置 Profile，不提示、不输出 CTL 自身内容。

首次在交互终端使用时，CLI 从有效 DSH_HOME 发现已安装并启用的 PiTUI Profile；
一个候选自动选择，多个由用户选择。默认配置保存所选 Profile，不会把解析出的隐式默认
DSH Home 写入配置（临时 Home 覆盖也不自动写回）。
非交互或 `--json` 模式必须明确提供或预先配置 Profile。默认读取
`$XDG_CONFIG_HOME/dsh-pi-ctl/config.toml`，未设置 XDG 路径则读取
`~/.config/dsh-pi-ctl/config.toml`；不会搜索当前项目中的配置文件。

```toml
profile = "pi-tui-dev"
# dsh_home = "~/.dsh"
# dsh_anchor = "/absolute/path/to/@deepseek-ai/dsh/package.json"
default_host = "lab"

[hosts.lab]
url = "https://lab.example.invalid/dsh/"
```

`--profile` > `DSH_PI_CTL_PROFILE` > `profile`；
`--dsh-home` > `DSH_HOME` > `dsh_home` > DSH 默认 Home。
`--config <path>` 指定其他 TOML 文件（普通读取时文件必须存在）。
配置语法错误会报告所在行列与脱敏原因，不回显 TOML 内容或凭据。
显式相对路径以调用时的 cwd 解析。未配置 `dsh_anchor` 时从 PATH 上实际选中的
`dsh` launcher 发现 Runtime；支持合格的包入口 symlink、mise shim、常见 POSIX
shell shim 和已识别的包管理器 wrapper。不识别的 wrapper 请显式配置 anchor，不会尝试其他安装。
Native SDK 从该 Home 的所选 Profile 加载，而非 CLI 的依赖目录。
Windows 支持已识别的 npm/pnpm/Aube/cmd-shim `dsh.cmd` 及 mise `dsh.exe` shim；委派通过所选
Node 执行已校验的包入口，不直接执行 PATH 上的 `.exe` 或 batch wrapper。
Unix 委派替换当前进程，Windows 等待官方子进程退出，原样返回其退出码。
Windows 控制台 Ctrl+C 由系统传递；强制终止进程不等同于受控中断。
Windows 的 `workspace create` 和 `session create --cwd` 使用原生绝对 Host 路径（如 `C:/work/project`），不改写路径。
对 Remote Host，CLI 路径校验在选中 Host 并认证后、首次业务调用前按 Host 平台执行：
Local 保留当前系统绝对路径规则；Remote 接受 POSIX 绝对路径，Windows Host 的
Workspace 路径要求带盘符或 UNC 的完全限定路径（拒绝 `\` 或 `/` 根相对路径）；
Schedule 的 `cwd` 保持 Windows 绝对路径语法。路径保持原字节，不在 Client 解析、规范化或探测。

Host 路由使用同一份 TOML 的 `[hosts.<key>].url` 与 `default_host`。Host key 为
大小写敏感的 ASCII `[A-Za-z0-9][A-Za-z0-9_-]*`；`local` 始终存在并作为内置默认项
（可选空 `[hosts.local]` 表，不含 `url`）。Remote URL 必须是绝对 HTTP(S) URL，
不得含凭据、查询、片段或空白；尾部斜杠规范化并保留代理前缀。每次操作只解析一个
不可变目标：`--host <key|base-url>`（全局前缀）> 持久 `default_host` > `local`。
没有环境变量选择器或 Host 发现。未知 key、非法 URL 或悬空 `default_host` 以退出 2
报错，绝不静默回退 Local；非法配置或目标不会保存 Profile。悬空默认项可离线通过
`config get default_host` 查看，并通过 unset/set `default_host` 或恢复对应 Host 项修复。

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

配置视图保留原有标量字段，并增加 `hosts`（含内置 `local` 的有效清单；有配置时为
`file` 来源，否则 `default`）与 `default_host`（存储值或 `local`）。`config get`
接受 `hosts`、`hosts.<key>`、`hosts.<key>.url` 与 `default_host`；`set` 接受标量、
`default_host`（只能是已注册 key，含 `local`）与 `hosts.<key>.url`；`unset` 接受标量、
`default_host` 与 `hosts.<key>`。非法 key、URL 或结构以退出 2 拒绝，且不回显凭据或
TOML 内容。不能设置 `hosts.local.url`，不能删除 `hosts.local`，不能直接 unset
`hosts.<key>.url`，删除当前默认 Host 前须先重置 default。所有标量写入点（含交互式
Profile 选择与 install/upgrade 的 Profile 持久化）在提交时重新读取并保留最新 Host
映射与无关联标量；编辑 Host 映射不读写凭据缓存，也不连接 Host。

客户端本地命令（`config`、`completion`、`__complete`、`skills`、`install`/`upgrade`、
`doctor --online` 与早期 `plugin` 委派）忽略 `default_host` 并拒绝显式 `--host`。
`daemon`、`web`、`acp` 仅限本地：有效目标为 Remote 时以可操作的 `--host local` 拒绝；
显式 `--host local` 在委派前被消费。裸 TUI 与 `tui`/快捷方式在 Profile 选择前解析目标，
Remote 通过已安装官方 `--profile PROFILE remote CANONICAL_URL ...` 入口启动
（转发 `--session`、`--preset`、`--relogin`；`-c/--continue` 仍由上游拒绝）。
Remote 启动、认证或连接失败以非零退出，绝不 ensure/start/重试 Local Host。
显式 `--host local` 或无远程默认时保持既有 Local 启动。

Remote 凭据仅通过已安装 SDK 的公开认证 owner 管理；CTL 不读写凭据缓存，
也不从 argv、环境变量或配置接收 token：

```sh
dsh-pi-ctl remote login lab
dsh-pi-ctl remote login lab --relogin
dsh-pi-ctl remote login https://lab.example.invalid/dsh/
dsh-pi-ctl remote logout lab
```

两个命令只接受显式位置参数 key 或规范化 HTTP(S) URL，拒绝 `local` 与 `--host`，
从不读取 `default_host`。`remote login` 使用 SDK 掌管的隐藏 TTY 凭据输入，拒绝
`--json`，且仅在显式传入时向 SDK 传递 `--relogin`；实际持久化时返回带安全 Remote
身份的 `committed` 回执，已经认证的缓存返回 `ok`。`remote logout` 不连接 Host，
缓存删除返回 `committed`，不存在返回 `ok`，可使用 `--json`。SDK 失败码原样保留，
不输出 token 或缓存路径。业务路由不会自动登录；凭据缺失或过期时须显式 `remote login`。

```sh
dsh-pi-ctl config
dsh-pi-ctl config profiles
dsh-pi-ctl config select
dsh-pi-ctl config set profile pi-tui-dev
dsh-pi-ctl config get dsh_home
dsh-pi-ctl config unset dsh_home
dsh-pi-ctl config path
```

Config 命令仅修改 CLI 自身配置；更改持久 DSH Home 后原 Profile 可能失效，
请通过 `config profiles` 核对或执行 `config select`。临时全局参数或环境变量不写回默认值。

```sh
dsh-pi-ctl daemon start
dsh-pi-ctl doctor
dsh-pi-ctl host status
dsh-pi-ctl session list
```

`doctor` 分别诊断本地 Runtime、Profile 安装和 Native/Host 状态，即使未运行 Host
也保留已确认的安装事实。它不自动选择或保存 Profile、不联网、不启动 Host，也不打开 Session。
`doctor --json` 的 `value.nativeCapabilities.baseline` 为 `admitted`、`incompatible`（基础 SDK 合同拒绝）或
`not-verified`；`features["session.search.content"]`、`features["session.fork"]`、`features["file.list"]`、`features["mcp.manager"]`、`features["schedule"]`
与 `features["workspace.environment"]` 这 6 组 root feature probe 均为 `sdk-present`、`sdk-missing` 或 `not-verified`；`mcp.manager` 仅在 `listMcpServers`、`probeMcpServer`
与 `restartMcpServer` 三个根方法都是函数时为 `sdk-present`，`schedule` 仅在 8 个 Schedule 根方法都是函数时为 `sdk-present`，`workspace.environment` 仅在 `apiVersion >= 2` 且
`updateWorkspaceEnvironment` 与 `checkWorkspaceEnvironmentResources` 两个根方法都是函数时为 `sdk-present`。
这些 probe 只检查所选 SDK 的根方法存在（`sdk-present`），不是 Host readiness，也不表示内容索引已启用或 Host 业务可用；
owned-handle 能力（如 live-query 的 interaction 方法、`queue resume` 的 `resumeQueue`）不在 `doctor` 中探测，只能由实际调用在缺少方法时按
`CTL_SDK_CAPABILITY`（退出 4）判定。非 connected 仍退出 4，以实际业务结果为准。
已知绝对 Host 路径时，可直接用 `session create --cwd` 创建或复用 Workspace 并创建成员 Session。
`value.nativeCapabilities.remoteAttach` 独立报告 `attachRemoteNativeClient` 导出的
`sdk-present`、`sdk-missing` 或 `not-verified`；`value.hostTarget` 显示解析后的
`local` 或 Remote 目标。`doctor` 仅在成功 attach 后报告所选目标已认证的 Host 身份。
Remote 失败保留 SDK 错误码（例如缺少导出为 `CTL_SDK_CAPABILITY`，Host schema 不匹配为
`REMOTE_NATIVE_UNSUPPORTED`）；仅凭据缺失或过期时追加显式 `remote login` 提示，
Remote 失败不建议启动本地 daemon。
`doctor --online` 显式查询发布兼容性；`host status` 返回已认证 Host 的身份及连接状态。

## Session 命令

| 命令 | 语义 |
| --- | --- |
| `session list` | Host 顺序的会话列表，可按 `--workspace ID`、`--running` / `--idle`、`--archived` / `--unarchived` 筛选 |
| `session search <query> [--content\|--all]` | 默认搜索会话元数据，无需内容索引；`--content`/`--all` 可选 API 2 参数 `--archived <exclude\|include\|only>`、`--expanded`、可重复 `--seen <id>`、`--continuation`；API 2 透传 `available`/`complete`/`progressState`，`available: false` 视为不可用 |
| `session fork <id> [--at-seq <n>]` | 通过官方 `forkSession`，从最新或指定非负源序列 cut 创建新 Session；不打开或激活新目标 |
| `session info <id>` | 被动读取会话元数据 |
| `session status <id>` | 被动读取 active/running/queue/cursor/pendingInput |
| `session snapshot <id>` | 显式打开/持有一次 Session，读取完整当前快照并释放；projection 可能不可用 |
| `session attention [ids...]` | 被动采样待输入分类；须提供明确 ID 列表、`--workspace ID` 或 `--all` |
| `session read <id>` | 被动读取原始历史分页；`--before-seq`、`--through-seq`、`--max-messages`、成对的 `--min-messages` / `--min-turns`；`--compact` 投影 canonical records |
| `session deliverables <id>` | 固定 cut 读取 canonical `deliverables/presented` 声明；`--before-seq`、`--through-seq`、`--max-messages`、`--page-limit`（默认 10） |
| `session wait <id>` | 等待 idle / input-required / timeout；`--timeout-ms`、`--after-seq`、`--max-messages`；`--compact` 或 `--no-output`（互斥） |
| `session wait-any <ids...>` | 同一所选 Host/Client root 内独立被动等待多个 Session；首个 idle / input-required 获胜；`--timeout-ms`、`--after-seq`、`--max-messages`、`--compact` / `--no-output` |
| `session send <id> [text]` | 一次投递（文本/附件）；默认 queue，`--queue` / `--steer` 互斥，文本参数或 `--stdin` 互斥，支持附件 |
| `session resolve <id> <request-id>` | 对账原请求的接受证据；`--max-messages`、`--page-limit` |
| `session follow <id>` | 实时 NDJSON 观察，直到中断或真实终态错误；不是冷会话被动读取 |
| `session interact <id> [text]` | 显式实时 Question/Approval 消费者；NDJSON 输入输出，可选初始消息 |
| `interaction list <session-id> [--wait-ms <n>]` | live-query 的 observed-only 待交互快照；可复制 `ref`，不是完整枚举 |
| `interaction answer <ref-json> <answers-json> [--wait-ms <n>]` | 按不透明 `ref` 回答一个 Question；默认先等待 5000ms 观察 |
| `interaction approve <ref-json> <decision> [--wait-ms <n>]` | 按不透明 `ref` 处理一个 Approval；decision 仅 `allowed-once` / `rejected` |

```sh
dsh-pi-ctl --json session send "$SID" "继续处理"
printf '%s\n' '请先汇报当前进度' | dsh-pi-ctl --json session send "$SID" --steer --stdin
dsh-pi-ctl --json session read "$SID" --max-messages 20
dsh-pi-ctl --json session deliverables "$SID" --page-limit 10
dsh-pi-ctl --json session wait "$SID" --timeout-ms 30000
dsh-pi-ctl --json session resolve "$SID" "$REQUEST_ID"
dsh-pi-ctl session follow "$SID"
```

`list` 使用真实 Workspace 成员关系和全局归档集，不按 cwd 猜测；`--idle` 只表示
列表中的 running=false，不证明请求完成。`attention` 的 `value.items` 保留每个目标的
`sessionId` 和 `result`，成功项含 pendingInput（question/approval/other）、running、active、cursor。
空 pendingInput 只表示该次采样未发现待输入，失败项不是空结果；部分失败退出 4，仍保留已读结果。
这些读取不是原子事务，也不提供待处理请求 ID 或回答能力。

`session deliverables ID` 只汇总一个固定截止点（显式 `--through-seq`，否则第一页
`cursor`）内的 canonical `deliverables/presented` 事件声明。`items` 保留每个
`(seq, fileIndex)` 的 `turn`、`callId`、`path` 及可选 `description`，并报告
`cursor`、`throughSeq`、`pagesRead`、`hasMore`、`complete`。它不解析 assistant
文本或任意路径；`hasMore: true` / `complete: false` 表示还有更早历史未读取，
不是完整清单。声明可能继承自 fork/seeded 的更早历史，不证明文件仍存在或由本
Session 新建。读取字节仍用 `file read`，图片引用仍用 `attachment read`。

`session read ID --compact` 与 `session wait ID --compact` 仅在结果 `kind: "ok"` 时投影已返回的
canonical 事件记录，并设置 `value.compact: true`；默认 read/wait 的路由、参数、JSON、退出码和
RPC 次数不变。投影跳过 `transient`，按原顺序保留每条 `{ seq, time, type }` 及已存在的
`surfaceOp` / `sourceEventSeqs` / `ignorable`，再按事件类型保留精确字段：
`user/message` 的 `role`/`id`/`sourceKind`/`text`/轻量 `nonTextBlocks`；
`assistant/message` 的 `turn`/`step`/`role`/`id`/`text`/`toolCalls`/`omittedBlocks`/`usage`/`interrupted`；
`tool/call`；`tool/result` 的 `turn`/`step`/`role`/`id`/`toolCallId`/`isError`/`text`/
`nonTextBlocks`/`error`（`toolCallId` 只认 `data.message.toolCallId`）；`deliverables/presented`；
`turn/*`、`step/*`。文本块按 `'\n'` 连接且不截断 message text；工具 `arguments` 最多 512
UTF-16 code units，`tool/result.text` 最多 4096 UTF-16 code units（不拆 surrogate pair），仅
实际截断时附 `argumentsTruncated` / `textTruncated`。`reasoning` 与 assistant `image` 等块
按类型汇总为 `{ type, count }` 的 `omittedBlocks`；图片/文件摘要只保留 `type` 与
`attachmentId`/`name`/`mediaType`/`offloaded`，不带原始 bytes、`stream`、`replayState`、
`meta`，也不合成 `stopReason`。其余或结构不合法的事件为 `dataOmitted: true`（可带有限整数
`turn`/`step`）。投影不是原始 Journal，也不是总字节上限；`cursor`/`hasMore`/`reason`/`state`/
`output.truncated` 保持原值。

`session wait ID --no-output` 与 `--max-messages`、`--compact` 互斥（在 attach 前拒绝），允许
`--after-seq`。它向官方 wait 传合法的 `maxMessages: 1`，返回
`{ kind: "ok", value: { reason, state, outputOmitted: true } }` 并省略 `output`，不改变
stopping cut 或 0/5/6 退出码；它只减少 stdout，不保证 wire 没有 output 或恒定大小。

`session wait-any <ids...> [--timeout-ms <n>] [--after-seq <n>] [--max-messages <n>] [--compact | --no-output]`
在同一 Client 中对按输入顺序去重后的每个 Session 各调用一次独立被动 `waitSession`；不打开
Session、无 Host 批量 RPC、不取消 Agent/Job。`--timeout-ms` 是每个目标相同的 Host 等待上界
（不是串行总时长），`--after-seq` 分别作用于每个目标。首个 `ok` 且 `reason` 为 `idle` 或
`input-required` 的结果锁定为赢家，随后只中止其余本地读取。赢家返回
`value = { sessionId, reason, items }`，`items` 按输入顺序为 `{ sessionId, disposition, result }`；
`disposition` 为 `completed`、`cancelled-after-winner` 或 `cancelled-by-caller`，仅当 SDK 明确返回
`NATIVE_READ_CANCELLED` / `NATIVE_READ_NOT_DISPATCHED` 且取消来源已确定时才标为取消，真实失败与
已完成结果原样保留。赢家 idle 退出 0、input-required 退出 6；无赢家且全部 timeout 退出 5
（`value = { reason: "timeout", items }`）；存在失败退出 4（`CTL_WAIT_ANY_FAILED`，仍带
`items`）。无 winner 时，任一 `waitSession` 已 launch 后父信号中断返回 `unavailable` /
`CTL_INTERRUPTED`（130/143）并保留实际 `items`；launch 之前中断返回 `not-dispatched` /
`CTL_INTERRUPTED`、`message: "Interrupted before dispatch."`、`value.items: []`，若执行阶段抛错
还带 `value.admissionFailure: errorResult(error)`。launch 只表示本命令调用了 `waitSession`，不
声称 Host dispatch 次数。已锁定的 winner 仍返回 winner 结果，顶层退出码按既有 `interrupted`
优先规则取 130/143。`--compact` / `--no-output` 的逐目标语义与单目标 wait 相同。

Native SDK 基础门槛仍为 `>=0.6.0`，但旧 SDK 的本地 transport 可能把单次官方 wait 截断在约
300 秒的客户端 HTTP header 超时处。CLI 不拆分 wait、不重连重试，也不改变官方 stopping cut；
需要更长的单次等待时，请使用 PiTUI 0.7.1 或包含 Local long-wait transport 修复的实际发布 SDK，
而不是凭版本号猜测；`--no-output` 只优化 stdout，不改变该限制。

未指定 `--parent` 时，被动命令不会打开或激活会话。snapshot/send/follow 只持有本次调用自己的 Session 引用；
snapshot 保留官方当前 projection 或 unavailable 原因，不等待或猜测缺失值。
释放引用和 Ctrl-C 不会取消 Agent。CLI 不自动回答审批或问题，不自动重发写入，
也没有 `send --wait`：Session idle 不等于某个请求执行完成。

`session info/status/read/deliverables/send/cancel CHILD --parent PARENT` 显式持有指定父 Session，
发现其当前直接 continuable 子 Agent 并在同一 Client generation 中寻址。
先用 `subagent list PARENT` 获取真实 ID。带 `--parent` 的读取不再是纯被动读取。
缺失或诊断地址返回不可用；不支持 one-shot、external、间接后代及失效地址。
子 Agent send 仅支持文本和图片，检查子 Agent 自己的归档状态，保留真实 SDK 投递回执；
cancel 只证明取消请求已接受。不支持子 Agent 的请求对账，unknown 不得自动重发。

### 实时交互

可通过 `--system-prompt-file <path>` 添加字面 UTF-8 SystemPrompt，通过 `--mcp-servers-file <path>` 添加 SDK 规范的 stdio/HTTP MCP server JSON 数组。两者可独立或组合使用，也可仅持有贡献而不启用回调、不发送初始消息。贡献只属于此次 handle；取得失败不降级，失效时结束交互，退出不等于 Host 已停止工作。文件仅从本地读取，配置不作为输出帧。

使用双向管道启动 `dsh-pi-ctl session interact "$SID" --questions --approvals "继续处理"`。
仅启用需要处理的回调。不传文本或附件时仅持有会话并回答实际投递的请求。
初始消息沿用 send 的 `--attachment`、`--queue`/`--steer` 合同；stdin 专用于 NDJSON。

`delivery` 帧包含本次本地 `deliveryId`、确切 Session 和官方 Question/Approval 字段
（存在时保留 callId），可能早于 `ready`。每行发送一个 JSON 对象，用实际收到的 ID：

```json
{"type":"question-answer","deliveryId":"<deliveryId>","answers":[{"id":"<questionId>","selected":["<实际选项>"]}]}
{"type":"approval-response","deliveryId":"<deliveryId>","outcome":"rejected"}
{"type":"close"}
```

Question 可包含 `custom`，须遵循真实选项及 intent。审批仅允许明确授权的
`allowed-once` 或 `rejected`，不支持永久授权。 `answer-supplied` 只表示
本地已提供答复，不是 Host 提交确认；`revoked` 表示该 delivery 失效。
`answer-refused` / `input-error` 不派发答复，可纠正输入。deliveryId 不跨进程复用。
初始 `request-id` 仅表示已生成 ID，`prompt-result` 保留实际接受或 unknown 回执；
后续官方事件使用原 follow 帧。不会在 idle 时退出，不自动回答，不保证接管所有历史
待处理问题。close、EOF、SIGINT/SIGTERM 释放本地引用，不取消 Host 工作。
输出管道失败时已知写入回执保留于 stderr，unknown 优先退出码 3。

### 跨进程 live-query interaction

顶层 `interaction` 命令组使用 SDK 的 live-query 接收器，不改变 `session interact` 的默认
callbacks 模式：

```sh
dsh-pi-ctl --json interaction list "$SID" --wait-ms 5000
dsh-pi-ctl --json interaction answer "$REF_JSON" "$ANSWERS_JSON" --wait-ms 5000
dsh-pi-ctl --json interaction approve "$REF_JSON" allowed-once --wait-ms 5000
```

`interaction list` 只返回 SDK 的 `completeness: "observed-only"` 快照；`interactions` 中的
可复制 `ref` 携带 `scopeId`、`instanceId`、`sessionId`、`kind`、`eventId` 及可选 `callId`，
绝不包含 `clientId`、Cookie 或其他私有字段。它不是完整枚举，空数组也不代表没有待处理交互。
`answer` 接受 `{"answers":[{"id":"<questionId>","selected":["<实际选项>"],"custom":"..."}]}`
（`custom` 可选）；`ref` 与 answers 在 attach 前严格校验并按原样传递，不发明 `callId`。
`approve` 只接受 `allowed-once` 或 `rejected`（绝不接受 `always`）。`answer`/`approve` 先用
`--wait-ms`（默认 5000）等待 SDK 观察 pending interactions，再调用 SDK 的权威 respond 方法；
`ref` 的 `scopeId`/`instanceId` 作为 attach 的预期目标身份。

`acknowledged-unconfirmed`（退出 0）表示 Host 已确认 `$events/result`，**不是**本 client
获胜的保证；请用 `session status`、`session read` 或 `session follow` 核对实际结算。
`not-observed` 与 `revoked` 退出 1，`unknown` 退出 3 且绝不重试；SDK 缺少对应方法时返回
`CTL_SDK_CAPABILITY`（退出 4）。本命令不提供完整的 X1 被动枚举或强赢家回执，也不支持
X1-C 跨进程 continued Question 答复。

## Session 与 Workspace 管理

`session create [--workspace ID | --cwd /host/path] [--preset ID] [--id ID] [--title TEXT]`
创建会话；`--cwd` 由 Host 规范化路径并创建或复用 Workspace，再创建其成员 Session。
Host 路径原样传递，不解析为本机路径。不指定位置则使用 Host 默认，不保证 Workspace 归属。
`--cwd` 的 JSON 结果保留官方 Workspace 提交结果（`workspace` 字段）及 Session 结果；
Workspace 未确定时不创建 Session（`phase: "workspace"`），Session 创建失败时不回滚 Workspace。
`--title` 在 attach 前以 `nonempty` 校验；仅在原 create 以 `committed` 返回后，才在同一 Client
中用实际 `sessionId`（可能不同于 `--id`）经既有 owned 写入路径执行一次 `rename`：仍先做
archive 准入、只打开该实际 Session，不重试、不回滚。rename `committed` 返回
`value: { sessionId, title, seq }`（Host 归一后的 title/seq）及可选 `workspace`；
rename 任意非 `committed` 结果保留其原 kind/code/message，并附加 `phase: "rename"`、
`sessionId`、`creation`（原 create `committed` 回执）及可选 `workspace`，退出码沿用该 rename
结果（`unknown` 3 优先于信号）；第二阶段抛异常同样保留 `phase`/`sessionId`/`creation` 与
可选 `workspace`，退出码沿用原 `errorExit` 分类。未传 `--title` 时路由、RPC 次数与回执形状完全不变。
stdout EPIPE 时，`phase: "rename"` 且 `creation.kind === "committed"` 的结果按写回执写入 stderr。
`workspace list [--path <host-path>] [--no-sessions]` 返回官方 Workspace roster、成员关系及全局
archive/pin 集合；`--path` 在 attach 前按 Host 绝对路径校验（不 resolve、不 case-fold、不 stat、
不规范化），只对官方 `item.path` 做精确字符串匹配，未命中返回 `items: []`；`--no-sessions`
仅把每项投影为 `{ workspaceId, path, title, sessionCount }`（`sessionCount = item.sessionIds.length`），
并在 Host 提供时保留可选的 `environmentId` 与 `additionalPaths`（未提供时两键均省略）。
全局 `archivedSessionIds` / `pinnedSessionIds` 始终原样保留，不随过滤改变。`workspace create /host/path`
创建或复用 Workspace，并在 Host 提供时保留可选的 `environmentId`。

`workspace env update <environment-id> <paths...>` 通过官方 `updateWorkspaceEnvironment` 完整替换
已保存的环境目录列表（首个路径为主目录）；`<environment-id>` 与路径均为必填且非空，路径不在 Client
端 stat、resolve 或去重。Local 与 Remote 分别在 attach 前 / 认证 Host 后按 Workspace Host 路径规则校验
（Windows Host 要求盘符或 UNC 完全限定路径）；API 1 或缺少方法返回 `CTL_SDK_CAPABILITY`（退出 4）
且不发写 RPC；`committed` 退出 0，`rejected` 退出 1，`unknown` 退出 3 且绝不重试。
`workspace env check [paths...]` 通过官方 `checkWorkspaceEnvironmentResources` 被动检查当前不可用的候选
目录路径；允许空列表（`resources: []` 原样下发 Host）与相对候选路径（如 `.`），不做本地/远程绝对路径拦截；
结果 `value.unavailable` 原样返回，API 1 或缺少方法返回 `CTL_SDK_CAPABILITY`（退出 4）。

`session fork <id> [--at-seq <n>]` 通过官方 `forkSession` 从源 Session 的最新 cut
或指定的非负源序列 cut 创建新 Session；`--at-seq` 必须是非负安全整数，否则在 attach
前以退出码 2 拒绝。Host 负责校验源 cut、迁移与约束；CLI 不打开或激活新目标、不自动
重命名、不重试。`committed` 返回真实新 `sessionId`；`published-with-error` 退出 3 并
保留 `sessionId` 与可选 `workspaceId`；`unknown` 退出 3，不得重试。SDK 缺少
`forkSession` 时返回 `CTL_SDK_CAPABILITY`（退出 4）；`doctor --json` 的
`features["session.fork"]` 报告 `sdk-present` / `sdk-missing` / `not-verified`。

`session rename ID TITLE`、`session archive ID`、`session unarchive ID`、
`session cancel ID` 分别使用官方管理入口。archive 不删除会话、不停止活动；
cancel 的 accepted 只表示请求获准。create 的 published-with-error 保留实际
已发布会话 ID，退出 3，不能把它当作未创建。committed 返回实际提交事实。
普通 Session 写入（投递、重命名、Queue 修改、配置选择、命令执行）在打开会话前
读取官方归档集合；已归档或归档事实不可用时拒绝写入。先显式反归档再写入，
不自动反归档或重试。读取和显式停止控制不受此限制。这是 CLI 准入检查，
并非跨 Client 原子写入保护。

## Work 管理

`queue list ID` 返回官方 Session 状态（冷会话 queue 为 null）；
`queue edit ID ITEM TEXT`、`queue remove ID ITEM`、`queue steer ID ITEM`
以 queue item 的 id（非 rpcId）操作，accepted 仅表示准入，需重读状态。
edit 仅允许当前 queued 的纯文本条目；附件、其他 placement、缺失或不可读条目
不会被替换。此检查基于写入前的官方快照，不是并发 CAS。
`queue resume ID` 通过官方 `resumeQueue` 继续已停止的 pending inbox（仅准入，非完成），是
archive-gated 的 owned-handle 写：打开前读取归档集，已归档会话拒绝（`CTL_SESSION_ARCHIVED`，退出 1），
API 1 或缺少 `resumeQueue` 返回 `CTL_SDK_CAPABILITY`（退出 4），`unknown` 退出 3 且绝不重试；
不添加 `--parent`。

`job list ID` 返回该 Session 自有及 unowned Job 的一次 whole-set roster。
在 DSH `0.4.0-rc.2`（Native API 2）下，`observeJobs` 仅列出非 attached（detached）的
Session-owned 与 unowned jobs；attached foreground job 在 detach 前省略。
`job follow ID JOB [--from BYTE]` 输出 NDJSON 的 opened/output/status；
`job logs ID JOB [--from BYTE]` 在达到打开时的 output.total 后释放观察
（保留完整原始帧，可能包含稍后的字节，不保证精确截断）。两者保留 absolute
UTF-8 offset、next、lossy/gapBefore；不会自动续订。status 是官方终态投影，
不证明无丢失或 OS 资源已退出。`job stop ID JOB` 只请求 kill，不保证已停止。
`subagent list ID` 及 `subagent follow ID` 持有父 Session 观察，返回
完整 descendants snapshot；后者持续 NDJSON，直到中断或终态错误。
`subagent list ID --running` 仅在首次 snapshot `ok` 后过滤 descendants，只保留
`entry.kind === "diagnostic"` 或 `entry.activity === "running"` 的条目，保留
`parentSessionId` / `parentAvailable` 和非 `ok` 失败；`diagnostic` 与 `parentAvailable: false`
不等于非运行，`--running` 也不是后台完成证据。`subagent follow` 没有该选项且保持全量。
子 Agent 控制限于上述显式父地址入口。停止观察不影响 Host 工作。

## Host MCP 管理

`mcp list` 读取 Host MCP manager 的完整名册：已配置条目、plugin 注册条目与残留 cleanup 记录；
`configured: false` 表示有效条目已移除但仍保留清理记录（`configured` 不是配置来源）。
不可用或失效结果保持原样，绝不变成空数组。

`mcp probe <name>` 独立执行一次 Host probe，不依赖该 server 的实时连接，也不预先读取名册来筛选名称；
名称原样交给 Host 判定。结果保留 `ok: true` 的 `serverInfo` / `toolNames` / `truncated` / `durationMs`
或 `ok: false` 的 `stage` / `message` / `durationMs`，并独立保留 `closeConfirmed` 与可选 `cleanupError`。

`mcp restart <name>` 请求 Host manager 重新挂载一次。`accepted` 只表示 Host manager 接受了请求
（不表示 `connected`，也不会自动重试 `unknown`）；请重新执行 `mcp list` 观察实际状态。
该命令只请求此 MCP server 的 remount，不重启 Host。`mcp` 命令不打开 Session、不修改全局配置或 OAuth，
并独立于 `session interact --mcp-servers-file` 的 per-handle 作用域 MCP 声明。结果不包含凭据、命令、URL、env 或 headers。

```sh
dsh-pi-ctl --json mcp list
dsh-pi-ctl --json mcp probe 'local-tools'
dsh-pi-ctl --json mcp restart 'local-tools'
```

## Host Schedule 管理

`schedule limits`、`schedule catalog`、`schedule list [--active|--inactive] [--limit N] [--offset N]`、
`schedule read ID` 与 `schedule history ID [--limit N] [--before CURSOR]` 是被动读取，不打开 Session；
`history --limit` 默认 20、范围 1-100（越界在 attach 前退出 2），`--active`/`--inactive` 互斥。
不可用、不支持或失效结果保持原样（退出 4），不会变成空列表。

`schedule create --title TEXT (--prompt TEXT | --stdin) --timing JSON [--target JSON]` 与
`schedule edit ID [--title TEXT] [--prompt TEXT | --stdin] [--timing JSON] [--target JSON] [--active true|false] [--expected-updated-at ISO|null]`
使用官方 Schedule 入口。`--timing` 是严格 JSON，必须是以下 7 种 `NativeScheduleTiming` 之一：
`{"kind":"after","after_seconds":60}`、`{"kind":"at","at":"2026-12-31T00:00:00Z"}` 或
`{"kind":"at","at":{"date":"2026-12-31","time":"09:00","time_zone":"UTC"}}`、`{"kind":"every","every_seconds":120}`、
`{"kind":"daily","daily":{"time":"09:00","time_zone":"UTC"}}`、
`{"kind":"weekly","weekly":{"time":"09:00","time_zone":"UTC","weekdays":[1,3,5]}}`、
`{"kind":"cron","cron":{"expression":"0 9 * * *","time_zone":"UTC"}}` 或 `{"kind":"rrule","rrule":"FREQ=DAILY;BYHOUR=9"}`。
`--target` 是 `{"kind":"session","sessionId":"..."}`、`{"kind":"new_once","create"?:{...}}` 或
`{"kind":"new","create"?:{...}}`；`create` 可选 `workspaceId`、绝对 Host 路径 `cwd` 或 `agentPreset`。
`create.workspaceId` 与 `create.cwd` 互斥，`workspaceId` 必须是非空字符串。未知字段、无效 shape、
同时提供 `workspaceId` 与 `cwd`、或空 `workspaceId` 均在 attach 前退出 2。API 1 Profile 上
`create.workspaceId` 在发出写请求前返回 `CTL_SDK_CAPABILITY`（退出 4）。
`edit` 至少需要一个 patch 字段，且只发送实际提供的字段；CLI 不猜测或补写 `expectedUpdatedAt`。
CAS 使用上一次真实 `read`/`list`/`catalog` 的 `updatedAt`（`null` 传 `--expected-updated-at null`）；
冲突保持 `rejected`（退出 1）且不自动重试，`unknown` 退出 3 也不重试。

`schedule run ID` 只请求一次立即投递准入；`accepted`（人类输出标注 `(acceptance only)`）不等于 Turn 完成，
也不保证投递已送达。`pending`/`not-found` 等拒绝退出 1，unknown 退出 3。没有 `schedule delete`、
`schedule watch`、批量操作或本地定时器。SDK 缺方法时为 `CTL_SDK_CAPABILITY`（退出 4）；
`doctor --json` 的 `features["schedule"]` 仅在 8 个根方法都存在时为 `sdk-present`。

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

## Runtime 配置

`model list`、`preset list`、`permission list` 各自读取独立官方 catalog。
`model get ID`、`preset get ID`、`permission get ID`、`plan get ID`
仅返回对应的真实 Session 配置 projection；缺失值不填默认值。

`model set ID PROVIDER MODEL [--reasoning-effort ID]`、`preset set ID PRESET`、
`permission set ID PRESET`、`plan set ID on|off` 使用各自官方写入入口。
model 选择有 Host 固有的 best-effort 默认模型保存副作用，提交不保证该保存成功。
Plan 的 pending 可能表示已接受但尚未应用；保留实际 active/pending。
`session policy ID` 独立读取 live-only approval/sandbox policy，
冷会话不可用；未安装的 policy service 不推测默认值。无 policy 写入入口。

## 命令、技能、文件与附件

`command list ID` / `command run ID '/literal command'` 使用官方 Host
命令目录和执行入口；`skill list ID` 只返回技能描述，调用技能通过
`session send ID '/skill-name ...'`。command 的 completed 保留官方
commandId 与 success/error，not-matched 不伪造 ID，unknown 不重发。

send 和 command run 均支持重复 `--attachment '<JSON>'`。路径是 CLI 本地
文件路径，图片必须显式声明 MIME；普通文件默认使用 basename。先读取
本地字节，再连接 Host，由 SDK 负责正式 staging/权限；附件按给定顺序，
send 的文本在附件之前，也可只发送附件。文件型子 Agent 输入由 SDK 拒绝。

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

`file list ID HOST_PATH [--host-id ID]` 被动读取 Host 目录的直接子项，返回官方
`{ path, entries, truncated }`。Native API 2 下 `HOST_PATH` 是绝对 Host 目录路径，
`--host-id` 用于选择非本地执行 Host（本地 Host 省略）；路径语法与权限由 Host 裁决，
CLI 不按 Client cwd 解析，也不在本地以本机路径规则拒绝。Native API 1 保留既有路径行为
（显式 `"."` 表示工作区根），传 `--host-id` 会在发 RPC 前返回 `CTL_SDK_CAPABILITY`（退出 4）。
`truncated: true` 表示
列表不完整。entry 的 `type` 为 `file`、`directory` 或 `other`；符号链接等
`other` 类型不意味着 `file read` 权限。没有递归、搜索、stat、watch 或批量入口。

`file read ID HOST_PATH [--host-id ID --base-file PATH --offset N --length N]` 的路径、范围
由 Host 解析。Native API 2 下 `HOST_PATH` 是绝对 Host 文件路径，相对路径仅在显式绝对
`--base-file` 下从其目录解析；`--host-id` 选择非本地执行 Host（Native API 1 会在发 RPC 前
以 `CTL_SDK_CAPABILITY` 退出 4 拒绝），CLI 不用本机 OS 的绝对路径规则校验 Host 路径。
`attachment read ID REF_JSON` 接受完整官方图片引用（不只是 ID）。
两者被动读取，data 为 base64，encoding 为 base64，保留 SDK 元数据，
不自动翻页或覆盖本地文件。not-dispatched 只证明业务未发出，不保证
已 staging 的文件即时删除。
全局 `--host` 选择 DSH 端点（配置别名或 URL），而 `file --host-id` 是传给所选 DSH
Host 的官方执行 Host id，两者 owner 不同，不能互相替代。附件路径仍是上传前的
Client 本地文件；Host 文件路径原样透传，由 Host 授权。

`subagent models get` 读取 effective/inherited/writable/revision；
`subagent models set --enabled true --allowed-models
'[{"provider":"provider-id","model":"model-id"}]'` 在同一 Client 内读原 capture
并一次写两字段。disabled 可使用空数组；confirmed 为官方确认，
accepted-unverified（退出 3）不等于失败或已确认，conflict 不重试。
该设置影响未来新建顶层 Session，不重写已有 Agent policy。

## Agent 与脚本合同

使用 CTL 的 Agent 应先安装当前版本内置的操作 Skill，CLI 升级后执行同步：

```sh
dsh-pi-ctl skills install --agent universal  # DSH、Codex、OpenCode 等
dsh-pi-ctl skills install --agent claude-code
dsh-pi-ctl skills update
dsh-pi-ctl skills
dsh-pi-ctl skills show
dsh-pi-ctl skills show --files
```

`skills show --files` 列出 `SKILL.md` 与 `references/*.md`；`skills show <relative-file>`
可读取任意已列出的相对文件（省略参数默认 `SKILL.md`），统一按 UTF-8 文本输出；显式
`--json` 返回 `{ path, encoding: 'utf8', data }`。`show`/`--files` 按需读取目标文件或目录列表，
不预先哈希全部内容，并允许随包发布的合法符号链接。安装和更新管理该多文件 Skill 目录及
`files` 安装标记，支持从既有单文件安装通过 `skills update` 平滑迁移，使用当前 CLI
自带的内容，不联网、不依赖 DSH，也不保证运行中的 Agent 自动加载。
默认用户级根目录为 `~/.agents/skills`（Universal）或 `~/.claude/skills`（Claude Code）；
可重复 `--agent` 同时选择两种，使用 `--scope project` 安装到当前 Git 项目对应目录，
或用 `--dir <skills-root>` 指定自定义根（后续管理须再次指定）。
`skills uninstall --agent universal` 仅移除未修改的 CTL 管理副本；
同名未管理或已修改的目录不会被覆盖或删除，请先手动备份或移走。
复数 `skills` 是本机 Agent Skill 管理，与 Host 中的 `skill list ID` 不同。

一次性业务及配置命令默认在 TTY 输出人类可读文本，重定向或管道输出单行 JSON。
`--json` 显式选择 JSON，保留 SDK 的 `kind/code/message/requestId/value`；
官方委派及实际安装器仍使用上游原始输出。send 在 stderr 提前报告官方 mint 的 requestId，
这不是接受 ACK。接受结果仅证明官方 admission，unknown 表示尚不能证明结果；
保留原 ID，普通 Session 通过 resolve 对账，**不要自动重发**。read 保留实际 cursor/records/
hasMore，wait 保留实际 reason/state/output/truncated。

默认 search 在官方会话列表和 Workspace 成员关系中，按 ID、标题、cwd、
Workspace 名称或路径进行不区分大小写的子串匹配，返回 `value.items`。
`--content` 使用官方消息内容索引，保留命中片段及 hasMore；Native API 2 还原样透传
`available`、`complete` 与 `progressState`（缺失时省略），`available: false` 映射为 `unavailable` /
`CTL_SEARCH_UNAVAILABLE`（退出 4），绝不当作空结果；无这些字段的 API 1 结果保持不变。
`--all` 在 `value.metadata` 和 `value.content` 中分别保留两种完整结果，任一失败均返回
非零退出码，内容不可用时仍保留成功的 `value.metadata` 结果，不将 unavailable 当作空列表。
`--archived <exclude|include|only>`、`--expanded`、可重复 `--seen <id>` 与 `--continuation` 仅用于内容搜索，
必须搭配 `--content` 或 `--all`（否则在 attach 前退出 2）；`--all` 时它们只作用于内容分支，元数据搜索不变。
API 1 上带任一新参数返回 `unsupported` / `CTL_SDK_CAPABILITY`（退出 4）且不调用 `searchSessions`，
在 `--all` 下仍保留成功的 `value.metadata`；不带新参数的 `--content`/`--all` 在 API 1 与 API 2 上行为不变。

follow 始终输出 NDJSON，每行一个类型化帧：

- `baseline`：完整当前 window cut（entries、revision、hasMore、snapshot）。
- `state`：同一 revision 也可能发生的真实状态变更。
- `append`、`settle-assistant`：官方 journal delta（后者保留 attemptId/entry）。
- `error`：真实终态错误及 result；`end`：本地中断结束。

不把 state 或 baseline 当新 durable event；断开/旧 generation 不续写，显式重新
连接获得新的 baseline。follow 不在 idle 时自动退出。退出码：0 成功/接受，1
明确业务失败，2 参数或配置错误，3 unknown/accepted-unverified/部分发布，4 Runtime/Host/连接/不兼容/失效或本地输出失败，
5 wait timeout，6 input-required，130/143 SIGINT/SIGTERM。已知 unknown 优先于信号
退出码；已知写入结果不会因本地 cleanup 错误丢失，cleanup 失败另报 stderr。
若 stdout 失败，CLI 尽可能在 stderr 输出已取得的 JSON write receipt，
保留原结果分类（不因断管变成业务失败）；无 receipt 时也不要仅凭输出错误重发。
Native 业务命令不会自动批准、启动、重启或取消 Host。Agent skill 见
[skills/dsh-pi-ctl/SKILL.md](skills/dsh-pi-ctl/SKILL.md)。

## 开发

```sh
mise run setup
mise run check
```

测试使用 Vitest；普通测试验证 CLI 到外部 SDK 合同边界，不需要真正的 DSH。
真实安装/Host 资格需使用单独的测试 Profile，不能对用户工作会话投递测试消息。
运行时依赖仅 Commander、semver 与 smol-toml；公开 SDK 类型是锁定的开发期生成声明，
不随 CLI 制品发布。
