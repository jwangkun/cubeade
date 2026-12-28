# CubeADE

> 把本地 AI Agent（Claude Code / Codex / OpenCode / 终端）放进 **CubeSandbox MicroVM** 云沙箱里运行 —— 硬件级隔离、本地一条命令接入、Web 控制台与 macOS 桌面 App 管理整个集群。

CubeADE 是参照 [InstaADE / instabox](https://www.instabox.ai/) 的产品形态，基于腾讯开源的 [CubeSandbox](https://cubesandbox.com/zh/guide/quickstart)（RustVMM + KVM MicroVM，E2B SDK 兼容）实现的本地桥 + CLI + Web 控制台 + Tauri 桌面客户端。

## 界面预览

**沙箱总览（Machines）** — 全部微虚拟机实时状态、筛选与快捷操作：

![沙箱总览](docs/screenshots/01-sandboxes.png)

**沙箱工作台** — 左侧直连终端 + 右侧 noVNC 网页桌面（可一键人机接管）：

![沙箱工作台](docs/screenshots/02-workspace.png)

**沙箱 Intelligence** — Agent 接入提示词、目录同步、持久卷挂载：

![沙箱 Intelligence](docs/screenshots/03-intelligence.png)

**实时沙箱画布（Canvas）** — 所有沙箱在深色画布上实时可视化（支持 1000+ 节点，60fps），新沙箱按顺序一个一个弹出铺开；沙箱创建后**自动在画布上平铺打开窗口**（有桌面开 noVNC 桌面、否则开实时终端，最多同时显示最新 6 个并随新建自动轮换），画布自动平移缩放让出可视化区域：

![画布](docs/screenshots/07-canvas.png)

![画布上平铺的终端 / 桌面窗口](docs/screenshots/08-canvas-window.png)

**网络与安全设置** — 出站策略、traffic token、服务端超时、事件日志：

![设置](docs/screenshots/04-settings.png)

**「智能」页** — 全局集群管理提示词 + API Key 授权管理：

![智能](docs/screenshots/05-intelligence-global.png)

**Templates** — 模板别名管理与从镜像构建模板：

![Templates](docs/screenshots/06-templates.png)

```
本地电脑                                                云端 CubeSandbox 集群
┌──────────────────────────────────────────┐            ┌──────────────────────────────────┐
│  CubeADE.app (Tauri) ─┐                  │            │  CubeAPI  :3000                  │
│  Web 控制台 ──────────┼─► 本地守护进程 ───┼───────────►│  CubeProxy :18083 / :18443       │
│  cubeade CLI ─────────┘  127.0.0.1:47800 │  HTTP/WS   │  CubeMaster ── Cubelet ── MicroVM │
│  (xterm.js / noVNC)      ├─ API 鉴权 Key │            │  envd / PTY / 文件 / 快照 / 卷    │
│                          ├─ 策略巡检     │            └──────────────────────────────────┘
│                          └─ 同源代理 /p/ │
└──────────────────────────────────────────┘
```

## 功能总览

| 分类 | 能力 |
|---|---|
| 沙箱生命周期 | 创建（模板 / CPU / 内存 / rootfs 动态扩容 / 网络策略 / 卷挂载）、暂停、恢复、删除、**Fork 派生 1~100 份**、服务端超时 `setTimeout` |
| 交互接入 | 网页终端（xterm.js + PTY）、**`cubeade ssh <name>` 在本机终端直连**、一键打开 Terminal.app、Shell / Claude Code / Codex / OpenCode |
| 桌面与接管 | noVNC 网页桌面（同源代理 `/p/`，自动带 traffic token）、人机接管 SIGSTOP/SIGCONT、空闲自动交还、一键准备桌面环境 |
| 文件与同步 | 目录浏览 / 在线编辑 / 上传下载、`sync push/pull` 本地目录与 `/workspace` 互传、`run-code` |
| 快照 | 创建 / 列表 / 回滚 / 删除、**TTL 自动过期**、**`fs-only` 仅文件系统模式** |
| 网络与安全 | 出站互联网开关、`allowOut`/`denyOut` 白黑名单、**入站 traffic token 加锁**、API Key 鉴权（所有本地 API/代理/终端需授权） |
| 持久卷 | Volume 创建 / 列表 / 删除、创建时挂载、运行时挂载 |
| 模板 | 模板列表与详情、**设置/清除别名**、**从 OCI 镜像构建模板**（支持 maxCpu / maxMemory 热插拔上限） |
| 可观测 | CPU / 内存 / 磁盘 / 负载 / 运行时长 / Agent 进程、**CubeShim 事件日志**（tail + 游标分页）、端口暴露与访问 URL |
| Agent 集成 | 「智能」页全局集群提示词 + API Key 管理；每个沙箱 Intelligence 页单沙箱接入提示词 |
| 画布 | 全屏深色 Canvas 实时可视化所有沙箱（phyllotaxis 布局，100~1000 节点 60fps）、新沙箱按顺序逐个弹出动画、批量 Fork 创建（1~1000）、**沙箱创建后自动平铺打开窗口**（有桌面开 noVNC 桌面、否则开实时终端；默认展示最新 6 个并自动轮换；点击节点可再开任意窗口）、画布自动平移缩放让出可视化区域、平移/滚轮缩放/适应画面 |
| 界面 | **中文 / English 实时切换**、侧边栏文字标签、绝对 / 相对时间显示，统一在「设置 → 通用」里调整（保存在当前浏览器，立即生效） |

## 快速开始

### 安装

需要 **Node.js ≥ 20**（推荐 22）和 npm。

```bash
npm install
npm run build          # tsc 编译服务端 + vite 构建前端
npm link               # 可选：把 cubeade 命令装进 PATH
```

### 连接真实 CubeSandbox 集群

按[官方快速开始](https://cubesandbox.com/zh/guide/quickstart)部署 CubeSandbox（CubeAPI 默认监听 `:3000`）后配置：

```bash
cubeade config set apiUrl http://<cubeapi-host>:3000
cubeade config set apiKey <your-api-key>            # 若集群启用了鉴权
cubeade config set templateId <tpl-id 或 alias>      # cubemastercli tpl list 查看
cubeade config set proxyNodeIp <cubeproxy-node-ip>   # *.cube.app 无法解析时填
cubeade doctor
```

所有配置项也支持环境变量覆盖：`CUBE_API_URL`、`CUBE_API_KEY`、`CUBE_TEMPLATE_ID`、`CUBE_PROXY_NODE_IP`、`CUBEADE_PORT`、`CUBEADE_HOME`。

### 没有集群？用离线演示模式

```bash
cubeade config set mock true
cubeade create demo
cubeade open
```

mock 模式用本机文件夹模拟沙箱（`~/.cubeade/mock/sandboxes/<id>/root`），终端 / 文件 / 快照 / 同步 / 策略流程都能走通，但**没有真实隔离**。

### 启动控制台

```bash
cubeade serve        # 守护进程，仅监听 127.0.0.1:47800
cubeade open         # 打开 Web 控制台（也可直接开 CubeADE.app）
```

首次运行任意 `cubeade` 命令会自动拉起守护进程。桌面 App（`CubeADE.app`）启动时会托管守护进程，并在版本更新时自动替换旧进程。

## Agent 接入（核心用法）

CubeADE 内置 API Key 鉴权，本地 Agent 必须拿 Key 才能操作沙箱，避免本机服务被无权限访问：

1. 打开控制台左侧「**智能**」页 → 创建 Key → 复制 `export CUBEADE_KEY=cba_…`
2. 在同一页复制「**全局集群管理提示词**」粘贴给 Claude Code / Codex 等本地 Agent
3. Agent 就能用完整 CLI 与 HTTP API 管理集群；单沙箱提示词在沙箱详情页的 **Intelligence** 标签页

```bash
export CUBEADE_KEY=cba_...          # 也可 cubeade key "Claude Code" 直接生成
cubeade ls
cubeade ssh work                    # 本机终端进入沙箱交互 shell（像 ssh 一样，Ctrl+D 退出）
cubeade exec work -- python3 -V
```

## CLI 速查

```bash
# 集群与配置
cubeade status | doctor | templates | config show | config set <key> <value>
cubeade template info <id> | template alias <id> <alias|-> | template build --image <img> --name <alias>

# 沙箱
cubeade create <name> --template <tpl> --vcpus 4 --mem 8192 --rootfs 20Gi \
  --auto-suspend 30m --max-run 4h [--private] [--offline] [--allow-out ...] [--volume vol:/data]
cubeade ls | get <name> | pause <name> | resume <name> | rm <name> -y
cubeade ssh <name> [--agent claude|codex|opencode] [--cwd /workspace]
cubeade exec <name> -- <cmd>          # 在沙箱执行命令
cubeade agent <name> claude           # 打开控制台并进入 claude 终端
cubeade fork <name> --count 3         # 复制 3 个带当前状态的沙箱
cubeade timeout <name> -1             # 服务端空闲超时（-1 永不超时）
cubeade network <name> --private --offline --allow-out 10.0.0.1
cubeade events show <name> --tail     # CubeShim 事件日志

# 文件 / 快照 / 卷
cubeade sync push <name> ./local /workspace
cubeade sync pull <name> ./out /workspace
cubeade snapshot save <name> --name before-upgrade [--ttl 3600] [--mode fs-only]
cubeade snapshot ls | snapshot rollback <name> <snapId> | snapshot rm <snapId>
cubeade volumes ls | volumes create [name] | volumes rm <id> | volumes attach <name> <volId> <path>

# 鉴权 / 控制台
cubeade key "Agent name"
cubeade open [name]
```

## Web 控制台与桌面 App

- **左侧图标栏**：沙箱（Machines）、Snapshots、Templates、Volumes、Usage、智能（全局提示词 + API Key）、连接设置
- **沙箱详情页**：左侧终端 + 右侧 Computer / Details / Metrics / Ports / Filesystem / Intelligence / Settings
- **官方配色**：统一 CubeSandbox 控制台配色（`#2f6fed` / `#1a9d6b` / `#d98a2b` / `#d93025`，暖白底 `#fcfcfd`）
- **macOS 桌面 App**：Tauri 打包，内置 Node 运行时与 daemon，独立安装后无需 repo checkout；见下方「构建」

## 桌面环境（noVNC）

部分模板（如 sandbox-code）不带图形桌面，可在沙箱内装好 Xvfb + fluxbox + x11vnc + websockify，然后点详情页 Computer →「准备桌面环境」：

```bash
cubeade exec desk -- 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq; apt-get install -y -qq --no-install-recommends xvfb x11vnc websockify novnc fluxbox xterm fonts-dejavu-core'
cubeade exec desk -- '/usr/local/bin/start-desktop.sh'   # 脚本可自定义
```

前端会通过同源代理 `http://127.0.0.1:47800/p/<sandboxId>/<port>/vnc.html?...&path=p/<sandboxId>/<port>/websockify` 连接，自动注入 traffic token，规避浏览器跨域 / 系统代理 / 通配符 DNS 问题。

## 配置与数据

本地数据存放在 `~/.cubeade/`（可用 `CUBEADE_HOME` 覆盖）：

| 文件 | 说明 |
|---|---|
| `config.json` | 集群连接配置（0600） |
| `state.json` | 本地沙箱记录、策略、traffic token（0600） |
| `api-keys.json` | Agent 访问 Key 的 SHA-256 哈希（0600，明文仅创建时显示一次） |
| `daemon.json` | 守护进程 pid / 端口 |
| `daemon.log` | 守护进程日志 |

## 本地构建

```bash
npm ci
npm run build                                        # tsc + vite
node scripts/prepare-desktop.mjs                      # 打包运行时依赖进 src-tauri/app
npx tauri build --bundles app,dmg                     # 生成 CubeADE.app / .dmg
```

Linux 构建需安装 `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`。

## CI / CD

- **`.github/workflows/ci.yml`**：push / PR 时在 macOS + Ubuntu 上执行 `npm ci`、`npm run build`、CLI 冒烟测试、Tauri 打包检查
- **`.github/workflows/release.yml`**：推送 `v*` tag（或手动触发）时，在四个平台并行构建并发布到 GitHub Release，同时附带 CLI npm tarball：
  - macOS（Apple Silicon，`macos-latest`）：`.dmg` / `.app`
  - macOS（Intel，`macos-15-intel`）：`.dmg` / `.app`
  - Windows（`windows-latest`）：NSIS `.exe` 安装包与 `.msi`
  - Linux（`ubuntu-latest`）：`.deb` / `.AppImage`

```bash
git tag v0.2.7 && git push origin v0.2.0
```

## 安全说明

- **界面免 Key**：打开 Web 控制台 / 桌面 App 时，daemon 会给浏览器下发一个 HttpOnly 会话 Cookie（`cubeade_ui`，密钥持久化在 `~/.cubeade/ui-session.key`，0600 权限，daemon / App 重启后不失效），界面内的 API 请求、noVNC iframe 与 WebSocket 自动通过，人不需要输入 Key。
- **Agent 需要 Key**：本地 Agent / CLI / curl 等没有该 Cookie 的请求，一旦创建过 API Key，就必须携带 `X-CubeADE-Key` / `Authorization: Bearer` / `?key=`，否则 401。在「智能」页创建 Key 后 `export CUBEADE_KEY=cba_…`。
- 守护进程仅监听 `127.0.0.1`，不要把端口转发到公网。
- `trafficAccessToken` 只随创建响应返回一次，CubeADE 会保存在本机 `state.json` 并在代理中自动注入；如需轮换请重建沙箱。
- `agentEnv` 会在创建时注入沙箱，请只放愿意交给沙箱的凭证。
- mock 模式没有隔离，仅用于体验。

## 已知集群侧限制

不同 CubeSandbox 部署可能关闭或缺少以下能力，客户端会展示集群返回的明确错误：

- `GET /sandboxes/:id/exposed-ports/:port`：需部署开启 `CUBE_API_ALLOW_GET_HOST_PORT=true`
- `mcp` 网关：模板必须预装 `mcp-gateway` 程序（端口 50005）
- CPU / 内存热扩容：模板需声明 `maxCpu` / `maxMemory` 上限；rootfs 扩容为 512Mi 整数倍且只能增大
- 持久卷没有运行时卸载 API，删除卷前需先销毁挂载它的沙箱
