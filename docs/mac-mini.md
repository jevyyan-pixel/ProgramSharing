# 在 Mac mini 上接续开发

## 迁移

在 Mac mini 登录 GitHub，准备 Git、Node.js 24 和已登录的 Codex 桌面应用。迁移目标是复现代码和环境。Git 不会搬迁其他仓库、Agent 的本机历史或正在执行的进程。先分别迁移实际项目，再检查新机器的 Codex 是否能打开所需原会话。若原会话只存在于旧 Mac，仍需让旧 Mac 运行服务才能访问它。

```sh
git clone https://github.com/jevyyan-pixel/ProgramSharing.git
cd ProgramSharing
git switch main
git pull --ff-only
npm ci --ignore-scripts
npm run check
npm run doctor
npm run ag:start
```

若在新 Mac 上使用 Antigravity，请在新机登录桌面应用，选择 This computer，确认能打开目标项目会话。在仓库根目录运行 `npm run ag:install -- .`，然后从 Automations 启用 ProgramSharing。要纳入其他项目，请参照 [多项目配置](antigravity.md) 同时指定组件与服务的授权目录。新机应重新生成本地配置，不要直接复制旧机的 Sidecar 或 SQLite 文件。

若要复现私网配对版本，用 `git switch --detach v0.4.0` 后执行 `npm ci --ignore-scripts`。在 Mac mini 指定实际项目目录，服务会从该机磁盘和会话记录重新建立关联，旧 Mac 的产物索引无需复制。继续开发先切回 main 或创建开发分支。换机前提交并推送代码，换机后先检查 git status 与远端版本。不要复制账号令牌、连接码或在线数据库。

## 手机接入与迁移

1. 建议将仓库和项目放在稳定目录，例如用户目录下的 Projects。避免依赖桌面、下载目录或临时挂载卷的文件访问权限。确认 Mac mini 在用户登录后可访问所有授权目录。
2. 先在新机器运行 `npm run test:https`。它只使用回环地址和临时证书。再按 [手机配对指南](mobile.md) 验证前台服务、私网 HTTPS 和设备撤销。切换机器后需要重新配对。
3. 需要保留旧机时，两台机器使用各自的私网域名。停用旧机前可在旧机执行 `npm run devices -- revoke all`，再停止其网关。不要把旧机的连接码、配对数据或本机组件目录提交到仓库。

## 当前用户登录后常驻

使用 [macOS LaunchAgent](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)。仅在目标 Mac mini 上选择安装。先用 Control+C 停止占用同一端口的前台网关和 Serve，保留 Tailscale 应用登录。以下命令假设目标项目为当前仓库，其他项目请分别列出路径。

```sh
npm run service -- plan .
npm run service -- install .
npm run service -- status
npm run remote:check
npm run devices -- pair
```

- `plan` 在内存生成配置并调用 plutil 检查，打印路径供核对，不安装或加载。默认通过 Tailscale Serve 转发到 4320，同时启用两种原生适配器。使用自有代理时，在 plan 和 install 两条命令中分别加 `--origin https://private.example.test --port 4320`。自有代理的自动启动需要独立配置。
- `install` 写入当前用户的 `~/Library/LaunchAgents/app.programsharing.gateway.plist`，通过 launchctl 加载。配置使用绝对路径、用户权限和 30 秒重启节流。标准输出与错误输出丢弃，不向日志写入配对码。安装成功仅表示已提交启动请求，请等待私网连接，再执行连通性检查。
- `npm run service -- restart` 请求重启。修改 Node 路径、仓库位置、工具路径或目录授权时，先用 `npm run service -- uninstall` 停止并移除登录项，再重新 plan 和 install。旧设备授权记录保留，若需清除，请在停止前撤销。卸载不会删除项目文件或原生应用记录。
- 登录项使用独立环境，不读取终端的 shell 配置。若 Codex 需要自定义代理或路径，先确认图形登录环境可正常工作。请勿把代理密码、连接码或配对码写入 plist。启动失败时先检查 `status`、端口、磁盘权限和桌面应用，再卸载登录项，用前台命令定位具体问题。
- 用户注销、电脑睡眠或网络中断会影响服务。此版本不修改电源策略、不自动登录 macOS、不在系统登录前启动。仍需登录原生应用并启用所需组件，审批继续在 Mac 处理。常驻网关不能保证未加载的 Agent 会话自动执行。
