# ProgramSharing · 进度共享

在手机宽度的网页上统一查看 Mac 上的 Codex 与 Antigravity 项目，向原生会话发送文字并接收回复，查看项目产物并回到来源会话提修改。当前为 **v0.4.0**，默认只监听本机。

[手机私网配对](docs/mobile.md) · [项目产物与预览](docs/artifacts.md) · [Antigravity 安装与授权](docs/antigravity.md) · [产品路线图](docs/plan.md) · [真实回环验收记录](docs/verification.md) · [Mac mini 迁移与私网](docs/mac-mini.md) · [变更记录](CHANGELOG.md)

## 手机连接

Mac 和手机登录同一 Tailscale 用户后，在仓库目录执行 `npm ci --ignore-scripts`、`npm run remote:check` 和 `npm run remote -- .`。保持服务运行，在第二个终端进入仓库执行 `npm run devices -- pair`。用手机打开二维码中的私网 HTTPS 地址，输入一次性配对码。只看进度可用 `npm run devices -- pair --read-only`。

[完整配对、撤销与自有代理说明](docs/mobile.md) · [Mac mini 登录后常驻](docs/mac-mini.md)。当前版本已通过本机 HTTPS 回环，实体手机跨网和登录后自动拉起仍待实机验收。

## 在 Mac 上启动

准备 Node.js 24。双击启动支持 Codex 与 Antigravity 同屏，需要登录支持原生队列和分页历史的 Codex。只使用 Antigravity 时运行 npm run ag:only。

首次使用 Antigravity 发送功能，在仓库目录执行 `npm run ag:install -- .`，并在 Antigravity → Automations 中启用 ProgramSharing。已在这台机器安装且路径未变化时可直接启动。详见 [连接指南](docs/antigravity.md)。

1. 双击仓库中的「启动进度共享.command」。首次使用会通过锁文件安装运行依赖。
2. 打开终端打印的实际地址（默认 [本机工作台](http://127.0.0.1:4317)），输入终端显示的随机连接码。每次启动都会更换连接码。
3. 选择会话，发送文字。Codex 显示待执行队列，Antigravity 在空闲时直接接收。两者均从原会话刷新回复。停止服务用 Control+C。
4. 点「项目产物」按项目和文件类型查找，或从会话里的「产物」打开关联文件。支持 Markdown、DOCX、静态 HTML、图片、音视频、PDF 和源码预览。点「提修改」可带着文件路径返回原会话，确认后再发送。

从旧版升级后请重新启动服务，使用新终端显示的地址和连接码。双击启动时若默认端口被旧版占用，脚本会在 4318–4330 中选择空闲端口并保留旧进程。命令行启动需要显式传入 `--port` 更改端口。

默认只授权此仓库目录。若要同时管理多个 Codex 和 Antigravity 项目，在仓库根目录执行以下命令，替换为 Mac 上的真实项目目录。

```sh
npm ci --ignore-scripts
npm run doctor
npm run ag:start -- "$HOME/Projects/app-a" "$HOME/Projects/app-b"
```

按照 Codex 记录的工作目录精确匹配。子目录里的会话需要单独授权。**文件会递归扫描所选目录及其子目录**，包括符合条件的未跟踪文件。请只授权能整体共享的具体项目，详见 [文件授权范围](docs/artifacts.md#授权与隐私)。Antigravity 发送还需要相同的 Sidecar 授权。可使用 CODEX_BIN 指定当前 CLI 路径，默认优先使用 ChatGPT.app 内置版本，再查找 PATH 中的 codex。

| 可选参数 | 用途 |
| --- | --- |
| --port 4318 | 更换本地端口 |
| --allow-resume | 加入实验性的只读恢复按钮。只在单条本次提交仍排队、前一轮已完成时可用。桌面写入锁优先 |
| --antigravity | 同时加载 Antigravity 本机项目会话，发送需已启用的 Sidecar |
| --antigravity-only | 仅加载 Antigravity，不启动 Codex |
| --antigravity-projects | 展示本地 Antigravity 全部项目配置名称，另按授权目录读取可识别的会话摘要。没有发送入口 |

## 使用边界

- 已打开并正常完成上一轮的 Codex 会话可自动执行队列。运行中追加的消息等待当前轮结束。中断、审批、未加载等状态下，消息可能持续等待。请核对队列，勿重复发送。
- 会话收发仅支持文本。打开会话约每 2.3 秒刷新一次，项目列表约 10 秒刷新一次。显示索引可读文本及 Codex 工具操作次数，不显示内部推理、命令原文或原始工具输出。断网后恢复轮询。本机服务重启需要新连接码，私网模式可恢复仍有效的配对。
- “本轮完成”表示最近一轮已结束。跨进程无法确定实时状态时标为“状态待核实”。原生审批仍在 Mac 处理。只读恢复使用 Codex 的只读文件沙箱，不能用于无人值守修改项目。
- 远程入口仅用于可信私网。常驻服务在 macOS 用户登录后运行。当前未提供离线聊天、系统推送或登录前启动。
- 持有连接码并能访问服务的人可以读取、下载已收录文件，并向授权目录中的会话发消息。**原生 Agent 继续使用其自身权限**，项目目录筛选并非对其工具权限的限制。仅在个人可信设备上使用，禁止分享连接码或将该服务暴露至公网。

## 开发

```sh
npm ci --ignore-scripts
npm run check
npm run doctor
```

check 包含格式、语法和离线回归测试。运行 `npm run test:https` 可单独复测 HTTPS、配对和设备权限，测试使用本机 OpenSSL 临时证书，无需联网或安装系统证书。doctor 连接实际 Codex，检查读取能力，不发送消息。入口在 src/server.js，原生适配层在 src/rpc.js、src/workspace.js、src/antigravity.js 和 src/ag-*，HTTP 边界在 src/http.js，文件索引与预览在 src/artifacts.js、src/asset-http.js、src/preview.js 和 src/word-worker.js，手机界面在 public/。

只提交代码、文档、依赖锁和合成样本。不要提交真实会话、终端连接码、环境配置、个人数据库或用户文件。临时材料放入被忽略的 .local/。
