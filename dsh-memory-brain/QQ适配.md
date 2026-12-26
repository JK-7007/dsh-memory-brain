# 记忆测绘 0.1.9 · 双人格双端接入

项目卡、项目证据和跨会话接续仅用于标准桌面主会话。双端模式不把桌面项目卡发给 QQ，也不把聊天消息当作桌面定稿。

「失败总结」按当前绑定独立取数。换绑后旧快照在下一次代次校验时失效；新端读取不继承另一端的查询、复盘草稿或详情。只读视图不开放补记、验证或撤回。

只在需要双端的电脑使用双端包，先解压，打开**包内** `dsh-memory-brain/cordis.patch.yml`。保持原缩进和条目名，配置区域形如：

```yaml
      config:
        atlasMode: 'dual'
        atlasDesktopName: '桌面助手'
        atlasQQName: '聊天助手'
        atlasChatKey: ''
```

把空字符串换成已接入的单个私聊键 `private:数字` 或单个群聊键 `group:数字`（冒号后为 1–20 位正整数，无前导零）。不要填昵称、会话 ID、通配符或令牌。两个署名可改，署名与权限无关。只编辑本地插件包，不要改 DSH 的 profile 文件。请在安装前完成配置，配置后不要对外分享已填聊天键的包。

双端模式仍从桌面打开，点左上「记忆测绘」往返。未填键时 QQ 显示绑定提示；绑定格式正确但无可验证的聊天记录时为空。QQ 记录、检索轨迹和心境按绑定聊天隔离。管理、写笔记与修改预算只在桌面入口开放。若已换绑，请关闭失效的面板，重新进入图谱。

**R3 的情绪页为什么可能为空？** 旧桥接只保存整个人格的心境，无法判断某个样本来自哪个聊天。旧记录原样保留，不拆分、猜测或回填。当前聊天需同时有可见记录和对应会话的独立九维采样。只接通普通消息，不会自动产生这类采样。新客户端遇到未声明 `sampleScope: chat-session-v1` 的旧宿主时，也会把 QQ 情绪留空。请整包更新并刷新客户端，勿混用不同修订版。

供适配器开发者：宿主内已能独立计算每个聊天心境的适配器，可在同一受信实例调用 `lib/orbit/heart-history.js` 的内部接口 `recordChatSample(session, {drives}, at)`。传入当前宿主 QQ 主会话对象、完整九项 0–100 数值和毫秒时间；聊天键只从既有映射取得。不要传整个人格的样本。分区为聊天键与会话 ID 的组合摘要，文件名 `heart-history-chat-<摘要>.jsonl`；默认每个分区至少间隔五分钟。成功返回 `true`，无效、节流、来源不清或未确认时为 `false`。该接口不向模型或浏览器开放，包内不含外部适配器。只读图谱最多取最近七天 400 个时间点及其九维数值，前端按日求均值。旧版清理函数只处理人格级历史，不清理这些独立分区。

切换标题只改变显示内容，不负责登录 QQ、安装适配器、跨电脑同步或更换聊天绑定。需要目标机原有 QQ 适配器在当前记忆库中产生可核验的会话来源和映射；仅有聊天键不够。桌面独立包默认关闭 QQ 视图。

本版把桌面数据根与来源分开。桌面单独启动时只使用自己的 DSH 数据根，不探测 QQ 安装、QQ 数据目录、旧桌面或迁移目录。QQ 适配是一组可选的显式输入，不是桌面启动前提；不安装、不启动代理、不外联、不导入真实私人记忆。

## 启动前配置

进程加载图谱模块前设置 `DSH_HOME` 为这个实例独占的绝对目录。插件、宿主配置所在的位置（profile / 安装目录 / 桌面软件自身数据）与 `DSH_HOME` 是不同层次；打包时应让启动器决定 `DSH_HOME`，不要把本机盘符写进源文件。未设置时，库沿用平台用户目录下的 `.dsh`；设置后，路径据此解析，不读取另一份数据。

| 位置 | 未设更具体选项时 |
| --- | --- |
| 主库、日结检查点、事件索引、夜间检查点 | `<DSH_HOME>/memory-brain/` |
| 桌面心境 `heart.json`、`heart-self.json`、self/her 心境历史 | `<DSH_HOME>/memory-brain/` |
| 房间 `state.json` | `<DSH_HOME>/room/` |

`ROOT`、房间和三份心境相关路径在模块加载时确定。切换数据根请在新进程启动前设置；不能把它们当作可在线切换用户的机制。`MEMORY_BRAIN_DATA_DIR` 专门覆盖 `<DSH_HOME>/memory-brain` 这一整块数据，通常不需要；`DSH_ROOM_DIR` 独立覆盖房间，便于与一个明确选定的可选桥接共用房间。只设主数据根默认不会启用房间共享或任何桥接行为。

## 变量与打包位置

以下是可选的进程级参数，与上面两种视图配置分开。已有宿主保持原有数据根和适配器设置；新建隔离测试环境才需单独指定 `DSH_HOME=<实例独占绝对目录>`。所有环境变量在宿主加载模块前设置。

| 目的 | 生效方式 | 位置与边界 |
| --- | --- | --- |
| 桌面独立 | 仅 `DSH_HOME` | 所有运行时读写留在实例目录 |
| 可选导入：Mnemon | `MEMORY_BRAIN_IMPORT_SOURCES=mnemon` **且** `MNEMON_HOME=<根>` | 读取该根下 `documents`、`runtime/memories.json`、可选角色卡；不会回退 `~/.mnemon` |
| 可选导入：soul-md | `MEMORY_BRAIN_IMPORT_SOURCES=soul-md` **且** `MEMORY_BRAIN_SOUL_DIR=<根>`（兼容 `DSH_SOUL_ROOT`） | 读取显式根下人格/话题等；不会回退 ` <DSH_HOME>/soul-md` 的旧位置 |
| 可选导入：QQ 角色卡 | `MEMORY_BRAIN_IMPORT_SOURCES=bridge` **且** `QQ_BRIDGE_ROOT=<根>` **且** `MEMORY_BRAIN_ROLE_CHAT_KEY=<单一聊天键>` | 只读桥根 `state/current-role.json` 和 `roles/<角色>.md`，角色进入指定聊天的 `her` 归属；角色为只含文件名的安全值，可加 `.md`；`MEMORY_BRAIN_BRIDGE_ROLE` 只在缺省时选角色。聊天键只接受 `private:<数字>` 或 `group:<数字>`；缺省或非法就跳过，不写入任何库 |
| 交流轮 | `MEMORY_BRAIN_EXCHANGE_ENABLED=1`；根 `MEMORY_BRAIN_EXCHANGE_DIR=<绝对目录>`，或调用方显式传 `{root}` | 开关只允许已显式配置的交流根，不替调用方猜路径；桌面侧代码显式调用可传 `{enabled:true}` |
| 日结导出 | `MEMORY_BRAIN_MEMORY_DIR=<用户选绝对目录>` **且** `MEMORY_BRAIN_EXPORT_CHAT_KEY=<单一聊天键>` | 只有显式设置时才读该聊天可见的日记素材并整理 `时间线.md`、`长期记忆.md`；导出聊天键未配或非法就跳过，不会把桌面或其他聊天的记忆混入；这不是扫描任意旧目录 |
| 单独覆盖（可选） | `DSH_ROOM_DIR`；`MEMORY_BRAIN_HEART_DIR`；`MEMORY_BRAIN_SELF_HEART`；`HEART_STATE` | 分别为房间、心境历史目录、self 心境文件、默认心境文件；可精确指向已选共享文件 |
| 外部适配器上下文（由宿主填写） | `MEMORY_BRAIN_HEART`；`QQ_BRIDGE_ROOT` | `lib/index.js` 中旧 QQ 心境展示用 `MEMORY_BRAIN_HEART` 优先，否则仅已设 `QQ_BRIDGE_ROOT` 时用其 `state/heart.json`；QQ 桥接状态并不因存在这个变量而启用 |

`MEMORY_BRAIN_IMPORT_SOURCES` 是逗号分隔白名单，空值等于关闭，未知名称忽略；`mnemon`、`soul-md`、`bridge` 各自还需自己的显式根。只启用 `bridge` 不会顺带导入自带 Mnemon/soul 内容，`bridgeEnabled` 为兼容布尔查询保留。`{sources:[]}` 明确关闭所有源。`MEMORY_BRAIN_EXCHANGE_DIR` 也可作为 `runExchangeRound({root})` 的映射覆盖；未配置任一有效根时返回带错误文本的空报告，不创建默认目录。

## QQ 可选双向桥接

QQ 桥本身在本包之外。需要它时，由部署者显式启动一个 QQ 侧适配器，并为这一对数据定义私有根与交接策略。本包只保留现有文件/接口接缝：

1. **归属先行**：桌面侧原归属是 `self`；`her` 的内容仅来自明确开启的桥接角色卡或明确的 her 数据通道。角色卡必须由 `MEMORY_BRAIN_ROLE_CHAT_KEY` 指定唯一的聊天；没配、格式非法、角色名越界均跳过，无键时不写库。同角色用于另一个聊天时，用不同聊天键隔离成不同原子 ID，不把角色卡默认当成所有聊天可见。不要为了让角色出现而把两份不同桌面主库合并，也不要默认把两实例设为同一个 `DSH_HOME`。
2. **交流是文件协议**：`exchange/inbox/*.json` 由桥投递；`drainInbox` 读包、去重、对坏包写 `rejected`；`acknowledge` 写 `acknowledged`，水位才前进；一轮默认最多取 12 条，可用 `limit` 降低并发写入量。校验的是协议的 JSON 结构/键，不证明包来自 QQ，也不会自动改主记忆；适用时由显式适配器完成可信来源和格式校验。
3. **保留的回执语义**：`exchange-inbox.js` 的路径、读取、回执、水位及 `exchange-round.js` 的 `runExchangeRound` 保留。桌面侧不自动生成出站包；双端增量应由选定的桥适配器生成与投递，不能无脑让两端重复造同一批内容。出站文件和回执仅位于已选交流根下。
4. **心跳与历史各有归属**：共享时由 QQ 侧使用 `MEMORY_BRAIN_HEART` 或显式的 `QQ_BRIDGE_ROOT/state/heart.json`；桌面 self 的 `MEMORY_BRAIN_SELF_HEART`/`HEART_STATE` 可另行选择。明确选择同一物理文件才是共享，否则它们独立。`heart-history` 默认只写 self 与 her 各自文件，读历史不会自动启动 QQ；`recordSample` 的 5 分钟节流及 `pruneHistory` 的调用方式沿用原接口。
5. **房间只在显式共享时共享**：`touchSelf` 仅更新 `members.self`，写入前拿短锁、重读并核对旧版。QQ 侧应使用同一锁协议并只写自己的字段。外部写入者未遵循协议时，不保证跨程序一致性。情绪历史默认只校验，显式裁剪前另存并核对原件；不会按八天自动删除。

推荐的共同双端配置形态如下，只示意一个实例，`<...>` 由启动器替换为已确认路径；不要复制模板到多个未隔离的数据根：

```text
DSH_HOME=<本实例独占的数据根>
DSH_ROOM_DIR=<已确认可选的共享房间根>
MEMORY_BRAIN_IMPORT_SOURCES=bridge
QQ_BRIDGE_ROOT=<已确认的可选桥根>
MEMORY_BRAIN_ROLE_CHAT_KEY=<本角色卡唯一对应的聊天键>
MEMORY_BRAIN_MEMORY_DIR=<仅需要导出时填>
MEMORY_BRAIN_EXPORT_CHAT_KEY=<仅导出这一聊天的日记时填>
MEMORY_BRAIN_EXCHANGE_ENABLED=1
MEMORY_BRAIN_EXCHANGE_DIR=<已确认的可选交流根>
```

此例不打开 Mnemon/soul-md; 要把已有个人导入作为单独显式迁移选择时才加。不与任何“自动找 QQ”的扫描器合并。

## 兼容接口与变更范围

- `room` 保留 `touchSelf`；`heart-history` 保留 `historyPath/recordSample/readHistory/pruneHistory/sampleAt`；`heart-self` 保留 `HEART_SELF_FILE/touchSelfHeart/readSelfHeart/classifyLine`；`heart` 保留 `createHeart/loadHeart/saveHeart/applyEvent/tick/sleepRecover` 等显式文件参数仍有效。
- `seed` 保留 `syncSeeds/hashish`；选择变化的来源仅在下次非强制节流窗口触发，强制调用可用于显式同步。仅在已显式 opt-in 的候选上把既有来源归属上提到顶层 `scope`：已选择来源的本地文档、长期记忆和 soul-md 是 `self`，QQ 角色卡需要唯一聊天键才是 `her`。全局库归属校验与可见性规则保持原样。创建、刷新、回填计数只在库实际接受写入时增加。离线不存在的源或未配来源不补“默认人格”，不产生导入写入。后台某轮失败/跳过不会清空既有主库，不改 `uses` 或原话。
- `archive-desktop-prod.js`、`archive-host-probe.js`、`archive-host-ingest.js`、`archive-desktop-service` 等归档接口保留：桌面生产归档入口必须提供显式 `root`、`admit` 宿主授权，未授权默认拒绝读取归档内容；本次不把它们接到扫描器。`backfill` 仍需调用方显式给出持久化服务、归属和会话 ID。`embed` 保留纯文本索引 API；`exchange-inbox` 保留原参数。没有把 QQ 协议作为桌面启用的必需模块。
- `lib/index.js` 仅在交流开关和交流目录均配置后启动交流轮。会话来源取自宿主会话头和有效预设，入站聊天必须有独立可信的会话映射。角色卡聊天键、署名、消息正文都不能代替会话映射。需要 QQ 预设端注册同一组工具时，由部署方核实已有预设接线；本包只插入宿主插件行。

## 实测范围

`node tests/portable.mjs` 只使用随机临时测试目录，由 `tests/isolate.mjs` 指定 `DSH_HOME`，无真实库、私人考古库、外网、安装或其他代理。覆盖：默认不导入/无来源、显式 mnemon/soul-md/bridge 及白名单组合、角色卡无键/非法键跳过且不写库、合法私聊/群聊键按聊天隔离 ID 且重复同步不增加创建数、角色路径逃逸拒绝、房间与心境默认/显式路径、历史采样、交换默认关闭与人工启用后收包/回执/去重/有界领取、显式 viewer 的索引投影、无导出目录 skip 与显式导出/夜间注入回调、默认路径不含私有观察结果。以脚本实际退出和断言为准。

**待实机验证**：独立宿主的安装与配置接线、QQ 实际适配器读写、双端同文件并发与锁顺序、第二台电脑和旧数据迁移。`tests/integration.mjs` 使用模拟宿主，验证入口、工具、桌面及 QQ 采集、回执与资源释放；它与便携测试都只使用合成数据。
