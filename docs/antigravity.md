# Antigravity 原生会话 · v0.2.0

已实测 macOS、Node.js 24.18.0 和 Antigravity App 2.43.1。工作台读取本地项目聊天记录，向当前空闲的原生会话发送文字，并自动显示回复。无需导入 CLI，也无需多开桌面窗口。

## 本机安装

先登录 Antigravity，在 This computer 下用本机项目文件夹创建普通对话。等待首轮完成。在仓库根目录打开终端，安装依赖与连接组件。示例只授权当前仓库。

```sh
npm ci --ignore-scripts
npm run ag:install -- .
```

在 Antigravity 的 Automations 页面启用 ProgramSharing。首次安装后如果未显示，重新打开 Automations 页面。随后执行以下任一启动命令。

| 命令 | 可见范围 |
| --- | --- |
| npm run ag:start | Codex 和 Antigravity，以项目目录分组 |
| npm run ag:only | 仅 Antigravity，适用于未安装 Codex 的 Mac |
| npm start | 仅 Codex |

打开终端打印的地址（默认 [工作台](http://127.0.0.1:4317)），输入启动终端中的本次连接码。在会话列表确认项目、工具名及 ID 后六位。发送后先显示等待同步，再由原生索引更新内容。若 Sidecar 断开，网页会继续提供可用的本机历史，发送需要 Sidecar 在线。

## 多项目和权限

把下列路径替换为实际项目。修改发送范围前先在 Automations 暂停 ProgramSharing，安装后再启用。启动服务时也要明确选择目录。

```sh
npm run ag:install -- "$HOME/Projects/app-a" "$HOME/Projects/app-b"
npm run ag:start -- "$HOME/Projects/app-a" "$HOME/Projects/app-b"
```

- 工作台的目录列表决定能读取的范围。Sidecar 安装时的目录列表再限制发送。多目录会话的每个目录都要匹配，子目录与工作树单独授权。
- 仅显示本机未归档、能匹配工作目录的顶层项目会话。排除无项目、子任务、已终止及无法确认归属的记录。云端和 SSH 会话未验证，不提供远程主机接入。
- 工作台只在索引显示空闲且组件可用时开放输入。执行中追加、停止任务、授权审批以及发送附件暂未接入。原生 Agent 保留自己的权限，请只连接个人可信机器。
- 如希望撤销发送，在 Automations 暂停 ProgramSharing。停止网页服务后，私有组件仍由 Antigravity 管理。要完全卸载，暂停后移走下述组件目录。不要删除 Antigravity 的会话或配置数据库。
- 更新仓库或更换 Node 安装路径后，需要暂停组件、重新安装并再次启用。组件使用安装时 Node 的绝对路径，避免依赖图形应用的 PATH。

## 数据和连接

[官方 Sidecar 文档](https://antigravity.google/docs/sidecars/) 描述了自动化进程的生命周期和 agentapi。安装脚本将两份模块、目录白名单和启动描述放到 `~/.gemini/config/sidecars/programsharing/`。Sidecar 不启动 TCP 端口。网关经当前系统用户的 Unix 套接字联系组件，目录权限 0700，套接字权限 0600。同一 macOS 用户下的其他本地进程也可以访问它。

1. 读取端使用 Node SQLite 只读打开 `~/.gemini/antigravity/conversation_summaries.db`，对会话摘要和搜索索引做一致性读取。按角色的 UTF-8 字节偏移和步骤编号重组消息，每页最多 40 条。只显示索引可见文本，时间使用会话更新时间。索引可能延迟或省略内容。它属于应用内部格式，升级后如不兼容会关闭相应能力。
2. 网页使用独立的 Antigravity 路由。服务器检查来源、连接码、目标目录、请求 ID 和消息长度。Sidecar 再核对会话 ID、所属项目、全部工作目录、空闲状态与步数。通过 agentapi get-conversation-metadata 核对后，使用参数数组调用 agentapi send-message --as-user。不会拼接 shell 命令或新建会话。
3. 原生返回的接收 ID 和内容都要匹配。接收成功只表示原生端接受消息。页面约每 2.3 秒从索引刷新，显示实际回复。若提示结果不明，请先核对桌面记录，避免手动重复提交。
4. Sidecar 在自己运行数据目录的 receipts.sqlite 中保留请求键、会话与正文的组合摘要、状态和时间，启动时清理七天前的记录。相同请求键的重试不会再次调用发送。不同键或重新输入不保证去重。Antigravity 自身可能在本机保留 agentapi 事件记录，消息也会短暂作为本机进程参数传递。

## 故障处理

| 现象 | 检查项 |
| --- | --- |
| 没有会话 | 核对 This computer、实际工作树、项目目录和归档状态。等待索引更新 |
| 显示只读 | 检查 Automations 开关、组件安装路径、当前任务状态及两处授权目录 |
| 索引不可用 | 确认已在本机发起会话，检查版本与索引格式。避免手工编辑数据库 |
| 状态已变化 | 网页与桌面有并发更新。读完最新消息再决定是否继续 |
| 已接收却无回复 | 在原窗口查看网络、额度及授权请求。不要重复发送 |
