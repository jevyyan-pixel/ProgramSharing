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

若要复现产物中心版本，用 `git switch --detach v0.3.0` 后执行 `npm ci --ignore-scripts`。在 Mac mini 指定实际项目目录，服务会从该机磁盘和会话记录重新建立关联，旧 Mac 的产物索引无需复制。继续开发先切回 main 或创建开发分支。换机前提交并推送代码，换机后先检查 git status 与远端版本。不要复制账号令牌、连接码或在线数据库。

## 手机访问的预留方案

当前服务只监听 127.0.0.1。手机访问这个地址会连接手机自身。需要在 Mac 上另行设置可信私网 HTTPS 反向代理。以下为 [Tailscale Serve 官方命令](https://tailscale.com/docs/reference/tailscale-cli/serve) 的候选配置，尚未在真机验收。

1. Mac 和手机登录同一私网，限制只有你的设备能访问。确保 Mac 保持联网且不休眠。
2. 在独立终端运行 tailscale serve 4317，记下它提供的私网 HTTPS 地址。不要开启公开 Funnel。
3. 将下例中的地址替换为实际地址，不带末尾斜杠。反向代理需要保留原始 Host、Origin 与 Authorization。预览还需保留 Set-Cookie、Cookie、Range、Content-Range 和 206 响应，不要缓存私有内容。

```sh
HUB_ORIGIN=https://mac-name.example.ts.net npm run ag:start -- "$HOME/Projects/app-a"
```

4. 在手机浏览器打开该 HTTPS 地址，输入新生成的连接码。若出现来源不匹配，请检查代理请求头与 HUB_ORIGIN，不要关闭来源验证。
5. 用专门的测试会话完成双向验收。在同一项目放置报告与短视频，验证手机能从消息打开文档、拖动视频进度、下载文件并回到来源会话，再授权实际项目。停止前台代理和服务均可用 Control+C。

## 后续常驻部署

先完成端到端真机验证和设备撤销，再配置登录后启动、睡眠策略和重启恢复。当前版本每次进程启动都会生成新连接码，输出到前台终端。不要把包含连接码的日志上传到 GitHub 或长期保存。未配置系统常驻项。
