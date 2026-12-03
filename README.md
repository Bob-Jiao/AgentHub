# AgentHub

在一个本地网页中管理本机、DSW 和 SSH 集群上的原生 AI Agent。

AgentHub 独立运行，不依赖 SCOPE 服务。它提供主机管理、原生终端、历史会话浏览与恢复入口；模型登录、模型选择和工具审批交给各 CLI。

## 能力

| Agent | 交互终端 | 外部历史发现 | 指定 Session ID 恢复 |
| --- | --- | --- | --- |
| Codex | 支持 | 支持 | 支持 |
| Claude Code | 支持 | 支持 | 支持 |
| Kimi | 支持 | 暂无 | 支持，需对应 CLI 版本 |
| DSH | 支持 | 暂无 | 在原生 CLI 中选择 |
| AGY | 支持 | 支持 | 支持，需对应 CLI 版本 |

- 本机进程与 SSH Linux 主机；支持 SSH 别名、私钥路径、ProxyJump。
- DSW / 集群 / 服务器分类、项目分组标签、常用工作目录、远端 CLI PATH。
- 远端 NVIDIA GPU 型号、显存和利用率快照，点击“检测连接”更新。
- 浏览器内 xterm.js 终端；Windows 使用 ConPTY。
- 状态保存在运行机器的 `state/`，不上传到 GitHub。

已在 Windows + 远端 Linux DSW 验证主机检测、Codex/Claude 历史扫描和 GPU 状态。其他 CLI 的入口已实现，但不代表已在你的设备安装、登录或完成端到端验证。

## 安装与启动

需要 Node.js 22+（含 npm）、Python 3.10+。远端连接需要 OpenSSH 客户端。Agent CLI 必须单独安装并在实际运行主机上登录。

```sh
git clone https://github.com/Bob-Jiao/AgentHub.git
cd AgentHub
npm ci
npm start
```

打开 **http://127.0.0.1:4317/**（请使用 `127.0.0.1`，不要替换成 `localhost`）。本仓库公开，可直接克隆。

Windows 也可在安装依赖后双击 `start.cmd` 在后台启动，`stop.cmd` 停止。仓库不包含 Node 运行时；脚本优先使用本机 Node，若存在 `runtime/node.exe` 则使用它。

Linux 若 `node-pty` 需要源码编译，先安装发行版的 Python、make 和 C++ 编译器（Debian/Ubuntu 通常为 `python3 build-essential`），再运行 `npm ci`。无需在远端 DSW 安装 AgentHub 的 npm 依赖，除非也要把网页服务部署在那里。

## Tailscale 与手机

支持直接发现 Tailscale Linux 设备并自动填写地址；手机通过 Tailscale HTTPS 访问，在浏览器中添加到主屏幕即可使用。配置步骤见 [Tailscale 直连与手机使用](docs/TAILSCALE.md)。服务端仍运行在电脑或 Linux 主机上。

## 接入其他 DSW / 集群

推荐保留一套 AgentHub，通过 SSH 连接多台机器。详细步骤见 [集群接入与部署](docs/CLUSTERS.md)。

1. 在运行 AgentHub 的电脑确认现有 SSH 命令可以登录目标机器。
2. 网页点击“连接主机”，优先选择 Tailscale 设备并填写用户名；也可切换“手动 SSH”。
3. 选择 DSW / 集群类型，填写默认目录及常用目录，例如 `/data`。
4. 若 CLI 由 nvm 等安装，在高级选项填写其 `bin` 目录。
5. 首次连接打开“SSH 终端”，核对指纹并登录；再点击“检测连接”和“扫描历史”。自动扫描使用 `BatchMode=yes`，需要密钥/ssh-agent 等免交互认证。
6. 新建会话时选择设备、Agent 和目标机器上的工作目录。

## 配置

通过环境变量传入；应用不自动读取 `.env` 文件。

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `AGENTHUB_PORT` | `4317` | HTTP 与 WebSocket 端口 |
| `AGENTHUB_STATE_DIR` | 仓库下 `state/` | 主机配置、工作台会话元信息与缓存 |
| `AGENTHUB_CWD` | 仓库目录 | 新建本机会话的默认目录 |
| `AGENTHUB_PYTHON` | 自动发现 | Python 可执行文件绝对路径 |

Python 自动发现会优先使用 PATH 中的 Python 3；Windows 也检查当前用户的 Python 安装目录。找不到时可显式指定。

主机配置文件结构见 [hosts.example.json](examples/hosts.example.json)。示例只使用占位地址和路径，推荐通过界面添加，勿用示例覆盖已有配置。

## 访问与会话边界

- 服务固定绑定 `127.0.0.1`；首页向本地访问者发放随机 HttpOnly Cookie，并校验 Host、Origin 和 WebSocket 来源。它不是多用户身份认证服务：能访问该回环端口的本机用户可控制其配置的主机。
- 远程访问支持 Tailscale Serve 独立身份校验入口（见上文），或自己的 SSH 隧道。不要将默认 4317 本机端口直接反向代理公开。
- 关闭浏览器不会结束当前终端；关闭服务或电脑会中断本机终端，远端任务能否继续取决于远端程序。长任务建议使用 tmux 或集群调度器；当前未实现自动 tmux 托管或 Slurm 调度。
- 原生历史可重新扫描再恢复；终端滚屏只保存在内存。避免两个客户端同时写入同一个原生会话。
- Kimi/DSH 外部历史索引、逐主机的多用户权限隔离和 GPU 持续监控尚未实现。

## 开发与验证

```sh
npm test
npm run test:integration
```

集成测试启动独立测试实例并创建临时 shell，仅打印标记后结束；不运行模型任务，不使用你的主机配置。可选的 [GitHub Actions 模板](docs/github-actions.example.yml) 可在 Windows 和 Linux 上执行相同检查；将其复制到 `.github/workflows/test.yml` 后启用，提交账号需有 workflow 权限。

前端资源已随仓库提供，无 CDN 依赖。升级 xterm 依赖后执行 `npm run vendor`，同步浏览器文件与许可证。

原生历史读取模块来自 MIT 许可的 [SCOPE](https://github.com/securityCFS/SCOPE)，归属与改动见 [THIRD-PARTY.txt](THIRD-PARTY.txt)。项目采用 [MIT License](LICENSE)。
