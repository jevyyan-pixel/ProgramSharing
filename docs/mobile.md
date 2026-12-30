# 手机私网访问 · v0.4.0

在 Mac 上运行服务。手机浏览器通过私网 HTTPS 连接，获得限定目录的会话和文件访问权限。工作台不提供桌面控制、任意命令或公网分享。首次试用请用专门的测试项目。**授权目录内的文件可被递归读取，即使设备只有只读权限。** 先检查 [文件范围](artifacts.md#授权与隐私)。

## 方式一 · Tailscale

1. 在 Mac 和手机上安装 [Tailscale](https://tailscale.com/download)，登录同一位个人用户，确保设备在同一私网。Mac 需要可用的命令行工具、MagicDNS 和 HTTPS。若使用自定义可执行文件，可设置 TAILSCALE_BIN 为绝对路径。
2. 在 Mac 仓库根目录运行以下命令。首次使用先安装 Node.js 24、登录 Codex，并按 [连接指南](antigravity.md) 启用 Antigravity 发送组件。示例只授权本仓库。实际项目请将点号替换为具体目录，多个路径用空格分隔。

```sh
npm ci --ignore-scripts
npm run doctor
npm run remote:check
npm run remote -- .
```

3. 保持上一个终端运行。按 Tailscale 自身提示完成必要的首次授权。在**另一个终端**进入同一仓库执行以下命令。检查成功后生成二维码和配对码。

```sh
npm run remote:check
npm run devices -- pair
```

4. 手机打开 Tailscale，扫描终端二维码或在浏览器输入显示的 HTTPS 地址。核对机器名，再输入十位配对码。二维码只有地址。为浏览器起一个便于识别的名字。可在自己的手机上选择保持登录 30 天，默认使用会话 Cookie，最长 12 小时。
5. 看到“私网 · 可收发”后，打开测试会话和产物。可通过系统浏览器的“添加到主屏幕”入口使用独立窗口。浏览器和主屏幕应用可能使用不同的存储空间，必要时重新生成配对码。不提供离线聊天或后台推送。
6. 前台运行时使用 Control+C 停止。迁移和登录后常驻见 [Mac mini 指南](mac-mini.md)。

自动模式调用 [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve)，在前台将 HTTPS 443 转给 Mac 回环端口 4320，网关仅监听 127.0.0.1。服务读取本机用户并核对 [Serve 转发的登录身份](https://tailscale.com/docs/features/tailscale-serve)，未识别或其他用户的请求会被拒绝。预检发现已有 443 路由或启用的 Funnel 时停止，不重置现有配置。请使用独立主机名，避免同一域名的其他端口托管不受信任的应用。不要启用 Funnel、路由器端口映射或公开隧道。

`remote:check` 在服务启动前只检查 Tailscale 身份和配置，启动后尝试从 Mac 访问 HTTPS 配对入口。它无法证明手机端网络可达。Mac 休眠、断网、退出登录或原生 Agent 未运行时，一部分或全部功能会不可用。

## 方式二 · 已有私网 HTTPS 代理

适用于已经单独配置身份控制、私有网络、可信证书和独立域名的用户。自行配置的代理负责限制来源，工作台仍要求配对。下面是示例域名，请替换成自己的地址。

```sh
HUB_ORIGIN=https://private.example.test npm run ag:start -- --port 4320 "$HOME/Projects/app-a"
```

- 上游使用同一 Mac 的 `http://127.0.0.1:4320`。HUB_ORIGIN 必须是准确的 HTTPS 源，包括非默认端口，不带路径、末尾斜杠、查询参数或登录凭据。不要与自动 Tailscale 模式混用。
- 代理应保留原始 Host、Origin、Cookie、Set-Cookie、Range、Content-Range 和 206 响应，不缓存会话与文件，不记录请求正文、Cookie 或连接码。禁止跳过 TLS 验证。
- 使用上面的第二个终端命令进行配对。原有自定义代理若仍使用 4317，服务可沿用该端口，设备命令添加 `--port 4317`，检查使用 `npm run remote:check -- 4317`。v0.3 的连接码不再用于私网。
- 仅在 Mac 本机运行的普通模式依旧使用启动时的随机连接码。手机不能访问 Mac 的 127.0.0.1。

## 管理设备

在 Mac 的仓库目录执行。所有命令只通过当前用户的本地套接字管理运行中的服务，手机端不能生成新码或管理其他设备。

| 命令 | 作用 |
| --- | --- |
| `npm run devices -- pair` | 生成能收发会话的配对码，原生 Agent 保留自身权限 |
| `npm run devices -- pair --read-only` | 仅看会话、预览或下载文件，服务端拒绝发送、启动、撤回操作 |
| `npm run devices -- list` | 查看设备 ID、名称、权限、配对时间和到期时间 |
| `npm run devices -- revoke 设备ID` | 填入列表中的 ID，撤销该浏览器并关闭仍在传输的响应 |
| `npm run devices -- revoke all` | 撤销全部设备和当前配对码 |

- 同时只有一个待用配对码，5 分钟内可用，连续尝试 5 次后失效。每次成功只授权一个浏览器。最多保留 32 个有效授权，浏览器清除 Cookie 后可在 Mac 撤销旧记录。
- 手机点“解除配对”可撤销自身。撤销会拒绝新的读取和发送，包括持有旧文件凭证的请求。无法收回已下载的文件、已显示的内容或已提交给 Agent 的任务。手机丢失时应同时在私网管理端移除该设备。
- 授权采用 [Secure、HttpOnly、SameSite=Strict 的主机 Cookie](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie)。它绑定浏览器配置，无法证明手机的硬件身份。不要复制浏览器数据或分享配对码。设备名称由用户填写，仅作识别。
- 每个端口的授权记录保存在当前用户的 `~/Library/Application Support/ProgramSharing/`，目录权限 0700，记录权限 0600。只保存凭证摘要、设备信息与授权范围摘要。配对码在内存中，重启即失效。相同配置重启后，未到期且浏览器仍持有凭证的设备可重连。地址、项目列表、工具模式等发生变化时需重新配对。不要复制设备记录到新机器。
- 只在可信 Mac 账号上运行。该账号的其他进程同样可连接管理套接字。服务管理与原生 Agent 的权限都属于本机用户。

## 真机验收清单

1. 在手机关闭 Wi-Fi，保持私网在线，用蜂窝网络打开 HTTPS 页面。未配对时不能查看任何会话。不要忽略浏览器的证书错误。
2. 先用只读码检查项目列表、会话、Word 和 Markdown 图片、HTML 静态页面、PDF 翻页与视频拖动，确认无发送入口。
3. 解除只读配对，换收发码。在 Codex 与 Antigravity 的专用测试会话各发送一条无文件操作的短消息。核对原桌面窗口只出现一次、手机收到同一会话的回复，再从桌面补发一条观察手机刷新。
4. 切后台再返回，检查重连与会话进度。服务重启后重新打开文件。撤销一个设备后，该设备下一次请求应被拒绝，其他设备不受影响。
5. 在 Mac mini 安装常驻项后，另测登录、网络恢复、重启与睡眠唤醒。记录实际结果后再授权工作项目。
