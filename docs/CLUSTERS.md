# 接入 DSW / 集群与远端部署

## 方式 A：一套工作台连接多台机器（推荐）

浏览器 → 本机 AgentHub → SSH → DSW / 集群上的 Agent CLI。

只要 SSH 能通，就不要求所有集群都加入同一 Tailscale 网络。公司内网、VPN、Tailscale、跳板机均可作为底层连接方式。

### 1. 准备远端

远端需要可登录的 SSH 服务、bash、Python 3.10+，以及准备使用且已完成认证的 Agent CLI。进入机器检查：

```sh
python3 --version
command -v codex
command -v claude
command -v tmux
nvidia-smi
```

最后两项按需使用：tmux 用于长任务，nvidia-smi 用于 NVIDIA GPU 信息。无需给远端单独部署网页服务。

### 2. 配置本机 SSH

在运行 AgentHub 的电脑先确认正常登录：

```sh
ssh -p 2222 researcher@dsw.example.org
```

端口、账号、地址替换成平台提供的值。也可在 `~/.ssh/config`（Windows 为用户目录下 `.ssh/config`）保存：

```sshconfig
Host my-dsw
    HostName dsw.example.org
    User researcher
    Port 2222
    IdentityFile ~/.ssh/id_ed25519

Host lab-login
    HostName login.example.org
    User researcher

Host private-dsw
    HostName 192.0.2.10
    User researcher
    ProxyJump lab-login
```

首次连接核对管理员提供的指纹。自动检测需要免交互登录，可由 ssh-agent 保存已解锁的私钥。不要在网页或仓库粘贴私钥内容。

### 3. 在网页添加

点击“连接主机”：

- 显示名称：你能辨识的实例名。
- 设备类型：DSW 或集群入口；所属集群 / 项目用于分类标签。
- SSH 别名：例如 `my-dsw`；已有别名时地址、用户、端口由 SSH 配置决定。
- 默认项目目录：例如 `/data/my-project`，须真实存在且该登录账号可访问。
- 常用工作目录：每行一个 Linux 绝对路径，例如 `/data`、`/home/researcher/projects`。
- CLI 路径：若 `command -v claude` 返回 `/home/researcher/.local/bin/claude`，填写 `/home/researcher/.local/bin`。nvm 安装则填写对应 Node 版本的 `bin` 目录；每行一个。

点击“SSH 终端”完成首次登录，再点击“检测连接”和“扫描历史”。新建会话选择这台设备后，命令会在远端工作目录执行。账号必须有目录、模型凭证和 GPU 使用权限。

### 4. Slurm 与临时 DSW

连接登录节点不等于获得计算资源。请遵守集群规则，通过 SSH 终端运行现有 `salloc` / `srun` 命令进入分配的计算节点，再启动 CLI。当前工作台不会自动分配 GPU、提交 Slurm 作业或跟随动态计算节点。

DSW 停止重建后地址、端口或主机密钥可能变化。编辑主机配置并重新核对指纹；不要关闭主机密钥验证。新增 DSW 需要逐台添加其 SSH 入口。

## 方式 B：把 AgentHub 本身运行在 Linux 集群上

适用于本机无法直接访问内部节点、希望整个工作台驻留在入口机的情况。需确认入口机允许运行该服务，避免把私有 SSH 密钥复制到不信任的机器。

### 1. 安装

准备 Git、Node.js 22+（含 npm）、Python 3.10+、OpenSSH 客户端，以及编译 node-pty 时需要的 make/C++ 工具链。

```sh
git clone https://github.com/Bob-Jiao/AgentHub.git
cd AgentHub
npm ci
npm test
npm run test:integration
```

私有仓库先配置该机器自己的 GitHub 访问权限，不把访问令牌写进 clone URL。

### 2. 启动

```sh
export AGENTHUB_PYTHON="$(command -v python3)"
export AGENTHUB_CWD=/data/my-project
npm start
```

可在 `tmux new -s agenthub` 内执行启动命令；用 `Ctrl+B`、`D` 脱离。`tmux attach -t agenthub` 返回服务终端；`Ctrl+C` 停止服务及其工作台终端。tmux 只保护服务的终端连接，不保证 DSW 销毁或机器重启后任务存活。

### 3. 从自己的电脑打开

在本机终端保持以下 SSH 隧道运行：

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:4317:127.0.0.1:4317 -p 2222 researcher@dsw.example.org
```

浏览器打开 **http://127.0.0.1:4317/**。本机 AgentHub 若已占用 4317，请在远端启动前设置 `AGENTHUB_PORT=4318`，隧道两端均使用 4318，浏览器也打开 4318。端口一致是 Host/Origin 校验的要求。

该方式不开放公网网页端口；SSH 登录账号决定谁能建立隧道。网页中的“本机 Linux”指运行 AgentHub 的远端入口机；要访问其内部节点，继续添加 SSH 主机，所用密钥与 SSH 配置来自入口机。

## 常见问题

| 现象 | 检查方向 |
| --- | --- |
| SSH 超时 / 拒绝连接 | 内网或 VPN、实例是否运行、平台转发端口、跳板机、sshd |
| `Permission denied` | SSH 用户、密钥授权、ssh-agent、私钥文件权限 |
| 终端能连但自动检测失败 | BatchMode 需要免交互认证；远端 Python、bash；登录脚本是否向 stdout 打印额外内容 |
| Agent 显示未发现 | `command -v` 查路径，将 bin 目录填入高级选项 |
| 能启动但模型请求失败 | 在远端原生 CLI 中检查登录、模型配置、额度和网络 |
| 历史为空 | 当前登录用户的原生历史目录是否存在；Kimi / DSH 尚不索引外部历史 |
| 网页拒绝访问 | 使用 `127.0.0.1`，SSH 隧道本地端口与服务端口保持一致 |

提供 SSH 命令或别名、是否需要跳板机，以及默认工作目录即可配置更多设备；不要提供密码、私钥或模型令牌。
