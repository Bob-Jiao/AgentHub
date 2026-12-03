# Tailscale 直连与手机使用

## 连接集群：选择设备即可填入地址

1. 运行 AgentHub 的电脑和 Linux DSW / 集群加入同一 Tailscale 网络，或通过节点共享获得访问权。
2. AgentHub → 连接主机 → Tailscale 设备，从在线设备列表选择机器。
3. 填写 Linux 登录用户名和工作目录，点击“保存并检测”。已接入设备会打开原有配置。
4. 首次 SSH 登录仍需核对主机指纹，并配置登录授权。Tailscale 网络连通不等于自动获得 Linux 登录权限。

设备发现使用运行 AgentHub 的电脑上的 `tailscale status --json`，只展示可见的 Linux 节点，不展示共享接收者的占位节点。离线设备会标记状态。自定义 Tailscale 可执行路径可设置 `AGENTHUB_TAILSCALE`。

普通 OpenSSH 可直接通过 Tailscale IP 使用现有密钥。若希望免 SSH 密钥，可由管理员另行配置 Tailscale SSH 和相应 SSH 策略；AgentHub 不会自动改集群的登录权限。

## 手机使用

手机无需安装 Node、Python 或 Agent CLI。AgentHub 服务仍运行在电脑/服务器上。

1. 手机上安装 Tailscale，登录服务端授权的同一用户身份，开启连接。
2. 在 Safari / Chrome 打开配置好的 Tailscale HTTPS 链接。
3. 浏览器菜单选择“添加到主屏幕”，之后通过主屏幕图标进入。网页已提供 manifest、图标与手机导航；没有离线模式，需要网络和服务在线。

首次需要允许手机建立 VPN 连接。若找不到域名，检查手机是否启用 Tailscale DNS / MagicDNS。被标记为 tagged 的设备不提供用户身份头，因此不适用于下面的用户白名单模式。

## 配置自己的 HTTPS 入口

默认只有 `127.0.0.1:4317` 本机入口。远程入口是独立回环端口（默认 `4320`），必须经过 Tailscale Serve，应用逐请求检查用户白名单。

### 1. 配置授权身份

将 [示例](../examples/remote-access.example.json) 复制为 `state/remote-access.json`，改成自己的 Tailscale 域名和登录名：

```json
{
  "origin": "https://your-device.your-tailnet.ts.net:8443",
  "port": 4320,
  "users": ["you@example.com"]
}
```

`users` 必须是 Tailscale 的 LoginName（例如 GitHub 身份可能为 `username@github`），不是显示姓名。可以通过 `tailscale status --json` 中的 User / Self.UserID 对应查看。不要把配置内的真实身份和网络地址提交到仓库。

重启 AgentHub 加载配置。若有运行中的工作台终端，应先妥善结束工作再重启。

### 2. 启用 Serve

```sh
tailscale serve --bg --https=8443 http://127.0.0.1:4320
tailscale serve status
```

按 Tailscale 提示启用 HTTPS；操作系统可能要求管理员权限。已有 443 服务可以保留，8443 独立使用。确保 tailnet ACL/grants 允许你的手机访问这台设备的 TCP 8443。

**代理目标必须是 4320 这一独立身份校验入口，不能指向无远端身份校验的 4317 本机入口。** 保持后端仅监听回环地址，不配置公网 Funnel，也不由其他代理伪造用户头。

手机登录为白名单用户即可直接打开链接，无需额外的一次性登录码。白名单中的用户可以操作该 AgentHub 管理的全部主机，当前没有逐主机用户授权。

### 3. 停用

```sh
tailscale serve --https=8443 off
```

删除本地 `state/remote-access.json` 并在任务结束后重启 AgentHub，可同时关闭远端后端监听。

## 访问边界

Serve 会设置经过验证的 `Tailscale-User-Login`，并清理客户端伪造的同名头。应用在独立回环后端检查精确域名、允许的用户、Origin 和 Cookie；WebSocket 使用相同检查。默认本机入口继续信任可访问此回环端口的本机用户，不防御主机上已运行的恶意程序。

参考：[Tailscale Serve 官方文档与身份头](https://tailscale.com/docs/features/tailscale-serve#identity-headers)。

源代码仓库公开不代表服务或会话公开。主机配置、私钥、日志和历史记录都留在运行机器上，不随源码发布。服务所在机器需要开机、联网并保持 Tailscale 和 AgentHub 运行；当前项目没有自动配置开机自启或关闭系统休眠。

## 按设备隔离共享集群

当实验机或 DSW 与个人电脑使用同一个 Tailscale 登录账号时，单独按账号授权不能隔离它们。可在本地 `state/remote-access.json` 增加 `clientIPs` 数组，填写获准访问个人 AgentHub 的设备 Tailscale IPv4 / IPv6 地址。

启用后同时检查账号和设备地址；未列入的实验机、DSW、手机都会被拒绝。手机首次加入时，需在服务端核实设备后加入其地址并重启。不要把共享给他人控制的集群加入白名单。应用只信任 Tailscale Serve 追加的最后一个 X-Forwarded-For 地址，后端继续仅监听回环地址。

这是服务入口权限隔离，不是同一操作系统内的进程沙箱；若要求服务端进程相互不信任，应部署到独立用户、虚拟机或主机。
