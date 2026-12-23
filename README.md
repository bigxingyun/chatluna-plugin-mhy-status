# ChatLuna v2 米哈游官服状态订阅

本地预览版，适用于 Node.js 24 及以上、ChatLuna v2 / Cordis 4。插件通过原生配置表单和中文指令管理同一份订阅，按游戏和官服轮询状态，向私聊、群聊或频道推送。

**原神可以匿名查询《云·原神》国服全局维护信息，天空岛实际可进入时间仍待核实。** 目录内示例启用原神试运行，未指定任何接收人。空白配置下六款游戏默认关闭。需要正式开停服推送时，请接入已核实的实际进入或维护观测记录。

## 直接加载插件目录

0.3.0 使用 ESM 目录入口。离线版目录包含运行依赖，复制后保留整个目录。使用文末的 portable 命令即可构建可直接加载的离线目录。

**本地调试或 Windows 离线实例**。将目录内 `chatluna.local.example.yml` 的条目添加到实例的插件列表，保留其他条目。移动目录时同步更新 name 的 file URL。用这种方式不需要改宿主的 package.json 或 node_modules。

**有 ChatLuna 启动器 CLI 的开发实例**。也可在实例目录中用以下命令链接源码，再在控制台按包名添加插件。若使用全新源码目录，先在该目录执行 `npm ci`。两种加载方式只选一种。

```powershell
chatluna link "D:\plugins\chatluna-plugin-mhy-status" --dir .
```

以下是按包名加载的试运行示例。使用可写的 ChatLuna 配置服务，启用 koishi 指令、chat、permissions 和 chatluna_config 服务。每个目标需有可用的发送账号。

```yaml
- id: mhy-status
  name: chatluna-plugin-mhy-status
  config:
    normal: 300
    maintenance: 30
    GI:
      stage: trial
      source: cloud-cn
      servers: [天空岛]
      targets: []
```

## 星铁国服网关查询（试运行）

本插件内置 `gateway-cn`，使用国服客户端 `query_gateway` 的 Base64/Protobuf 响应，匿名查询，不依赖 Python，也不需要游戏账号。4.8.0 实测正常响应包含端口字段 5、主机字段 15；维护字段 1=2、字段 11 时间戳沿用现有观察，仍待真实维护期再次验证。网关返回有效连接信息不保证普通玩家已能登录，因此单独展示网关信号、不写入实际登录记录，仅允许运行于 trial 阶段。网络/HTTP/协议异常状态未知，不推送变化。

```yaml
HSR:
  stage: trial
  source: gateway-cn
  servers: [国服]
  gateway:
    version: '4.8.0'
    seed: '7bdcf87684'
  targets: []
```

配置后可通过 `服务器状态 星铁 国服` 查询，设定 test 目标才能接收试运行通知。复用正常/维护轮询间隔、去重和失败重试；维护消息可显示预计开放时间。命令行：`npm run hsr`，版本变化时 `npm run hsr -- 4.8.0 7bdcf87684`，同步更新插件配置。网关样本在 SQLite 中以 `HSR_GATEWAY` 记录，可使用 `node scripts/replay.js <status.sqlite> HSR_GATEWAY 国服` 回放。版本升级需校验 seed 和协议字段，不要公开账号标识。

## 原神匿名维护查询

在插件目录执行 `node scripts/genshin.js --cloud` 即可查询一次，无须登录、配置机器人或填写用户信息。按示例加载后发送「服务器状态 原神」可查缓存，过期时自动刷新。添加订阅后才开始持续轮询。只有被管理员勾选 test 的接收目标会收到首次结果和变化通知。

查询使用米哈游《云·原神》国服全局维护接口，参考 [hoyo-update-notifier 的维护查询](https://github.com/seriaati/hoyo-update-notifier/blob/main/hun/utils.py) 和 [国服配置](https://github.com/seriaati/hoyo-update-notifier/blob/main/hun/constants.py)。仅发送应用版本、客户端类型和游戏标识三个业务请求头。接口未提供天空岛准入结论，字段格式和版本兼容性可能变化。

| 返回结果 | 插件处理 |
| --- | --- |
| retcode 为 0，data.application_maintenance 为 null | 未报告全局维护，默认 300 秒后复查 |
| retcode 为 0，字段是非空对象 | 检测到全局维护信息，默认 30 秒后复查。该分支待真实维护验证 |
| 请求失败、业务报错、缺字段或其他格式 | 状态未知，不推送变化 |

cloud-cn 仅支持原神、天空岛订阅和试运行。天空岛用于匹配订阅。通知固定说明云端信息的范围，不套用开停服模板。云端样本在 SQLite 中使用 GI_CLOUD 单独保存。回放时用 `node scripts/replay.js "实例数据库路径/status.sqlite" GI_CLOUD 天空岛`。对照维护窗口内独立记录的客户端实际结果，核实两者时间差。切换到 local 或 HTTPS 后，首次确认仅推送当前状态。

### 对照本机客户端记录

用以下命令只读检查本机原神日志与同一时段的插件数据库。最后一个参数可省略，省略时只列出场景响应时间。工具按北京时间解析本机日志，在最近区服标记为 cn_gf01 时查找带时间的 EnterSceneDoneRsp，显示该时间点之前最近一次云端采样和间隔。间隔过长时不能认为两者同时发生。

```powershell
node scripts/client-check.js "$env:USERPROFILE\AppData\LocalLow\miHoYo\原神\output_log.txt" "D:\ChatLuna实例\data\mhy-status\app%3Amhy-status\status.sqlite"
```

工具不联网，不输出日志原文，不写数据库。场景切换也能触发响应，响应本身不证明登录成功。需结合亲自进入世界的时间核实。若未检出记录，也不能推断停服。

## 指令

| 指令 | 结果 |
| --- | --- |
| 订阅 原神 | 本人订阅全部国内官服，包含今后新增区服 |
| 订阅 原神 天空岛 | 订阅指定官服，或解除对它的排除 |
| 退订 原神 天空岛 | 单独退订。已有全服订阅时只排除该服 |
| 退订 原神 | 删除该游戏的个人订阅 |
| 我的订阅 | 查看个人订阅，在群内发起时尝试私聊回复 |
| 群订阅 原神、群退订 原神、群订阅列表 | 管理当前群或频道，订阅和退订可附区服 |
| 服务器状态 | 查询全部六款游戏 |
| 服务器状态 原神 天空岛 | 查询一个官服，省略区服时查询该游戏全部官服 |
| 原神维护 | 按需查米游社原神国服版本维护预告，显示北京时间、计划进度与原文链接 |

在插件目录执行 `node scripts/genshin.js` 也能查公告。聊天查询缓存 5 分钟，仅访问米游社原神官方公告列表和对应详情，无需登录。维护计划独立于真实状态记录，不生成停服或开服推送。公告标题或日期格式无法识别时不推断开放时间。

按当前实例指令前缀规则发送。群聊管理检查当前群主、管理员或机器人管理员（权限等级 5）。角色无法核实时拒绝群操作。在群内发起个人订阅，会先尝试私聊确认，失败则提示私聊重试。建议先在独立测试会话验证主动发送。

| 游戏 | 配置键 | 初始区服名称 |
| --- | --- | --- |
| 原神 | GI | 天空岛 |
| 崩坏：星穹铁道 | HSR | 国服 |
| 绝区零 | ZZZ | 国服 |
| 崩坏3 | HI3 | 国服 |
| 崩坏学园2 | HG2 | 国服 |
| 未定事件簿 | TOT | 国服 |

“国服”是待核实的配置占位名称。接入时要按各游戏实际独立的国内官方区服编辑 servers。变更名称时一并修订对应订阅。不要把渠道服、国际服或整个游戏的状态填作单个官服的判断依据。

## 原生配置表单

- 游戏阶段分别为 disabled（暂不可用）、trial（试运行）、live（正式运行）。管理员手动切换。试运行时仅勾选 test 的订阅目标收到通知，主动查询显示测试标记。普通用户的提前订阅在正式开放后生效。
- 在 targets 里填写平台 platform、绑定机器人 selfId、私聊 user 或群频道 channel 类型 kind、目标 id。如平台需要，另填 guildId。账号和 ID 使用字符串。机器人离线时不借用别的账号。
- include 为空代表全部国内官服，可设置 exclude。指定 include 时不要同时设置 exclude。重复的同一平台、同一接收目标、同一游戏只能保留一条。更换机器人直接编辑该条记录。
- 模板按游戏专属、全局、默认的顺序取值。initial 表示首次监控，online 表示开服，offline 表示停服。支持 {game}、{servers}、{status}、{time}、{duration}。时间为 UTC+8 检测时间。时长按观测时间差估算，推荐将 {duration} 放在独立一行。首次监控即停服时不推测停服起点。
- 订阅保存在实例配置。指令修改通过 ChatLuna 配置服务写回，带版本检查。插件比较编辑起点、当前配置和表单草稿，合并无冲突改动。相同目标的冲突会拒绝保存，刷新后重试。不要手动修改 revision。超过 32 个保留版本的草稿需要刷新。
- 数据目录为实例根目录下的 `data/mhy-status/<编码后的插件实例ID>/`。SQLite 存储状态、送达记录、最近 32 个配置快照和约 90 天的有效观测。请限制配置和数据目录的访问，不在源地址中填写密钥。备份时同时保留实例配置与数据目录。

## 观测源与验收

实际进入验证时，将 source 从 cloud-cn 改为 local，或由管理员指定可信的 HTTPS 地址。轮询通过 GET 获取一份 UTF-8 JSON，不跟随重定向，限 256 KiB，超时 8 秒。local 读取实例根目录下的 `data/mhy-status/GI.json`，其他游戏将 GI 替换为对应配置键。多个插件实例共用观测文件，订阅和送达进度独立。

下例只演示格式，时间已过期，不能用作当前状态。

```json
{
  "game": "GI",
  "region": "CN",
  "servers": [
    { "name": "天空岛", "at": "2026-01-10T10:32:00+08:00", "result": "entered" }
  ]
}
```

- entered 表示实际进入游戏成功，maintenance 表示客户端明确提示该服停服维护，unknown 表示不确定。断网、登录失败、排队或公告只能视作不确定。记录必须含真实观测时间和时区。插件校验格式和时效，无法独立核实上游填报内容。
- 正常开放每 300 秒、停服每 30 秒检测一次。观测必须在对应有效期内。仅对有订阅的区服持续轮询。手动查询优先读缓存，缺失或过期时执行一次检测。检测失败时保留上次确认状态，不推断停服。失败后对相应区服约 30 秒后重试，短期内合并查询。
- 对同一接收目标、同一轮、同一游戏、相同变化合并通知。空消息回执视为未确认。重新连接只对比最近确认状态和上次送达状态。消息平台如果已经接收却未返回 ID，重试仍可能造成重复。
- 独立测试实例中可以用以下命令录入**本人刚刚核实**的实际进入结果。若客户端明确显示维护，才将 entered 换为 maintenance。该工具仅落盘一次，不会自动采集。持续监测需要持续更新的可信观测源。

```powershell
node scripts/record.js GI 天空岛 entered "D:\ChatLuna实例"
```

1. 在测试实例添加一条 test 目标，配置原神试运行。记录一次真实进入情况并查询。确认首次通知只发送给测试目标。查询会复用有效缓存，录入新记录不强制清除缓存。
2. 维护期间记录真实停服与恢复观测。及时采集，保留独立的游戏客户端核对结果和实际收件时间。使用以下命令回放已入库样本，检查时间顺序及重复事件。回放只输出到本地终端，不发消息。
3. 对照客户端和收件记录，确认停服、开服各一次，无误报、无漏发，再由管理员切换正式运行。没有可信记录时保持试运行或关闭。逐款重复验证。

```powershell
node scripts/replay.js "D:\ChatLuna实例\data\mhy-status\app%3Amhy-status\status.sqlite" GI 天空岛
```

## 本地开发

源码使用 ESM，无构建步骤。测试只访问隔离的临时配置和模拟接收端，不向真实用户发送。

```powershell
npm ci
npm test
npm run test:v2
node scripts/replay.js tests/simulated.json
npm run portable -- "D:\插件输出目录\chatluna-plugin-mhy-status"
```

集成测试默认读取相邻的 `v2-mirror-cordis4` 及其已安装依赖，可用环境变量 CHATLUNA_V2_DIR 指定其他源码路径。它使用真实 Cordis Loader、YAML 和 ChatLuna ConfigurationService，代替真实账号和指令入口的是测试对象。模拟回放仅验证状态机，不能当作真实开服验收。
