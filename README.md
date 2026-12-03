# dsh-phone-turbo

dsh-go 手机屏幕操作的 Host 侧加速层。不改 App、不改工具名、不加运行时依赖。

## 做了什么

| 能力 | 行为 | 失败方向 |
| --- | --- | --- |
| 过期元素改指 | 旧屏幕号 `s31#8` 发往 App 前，按「同 App、同标签、同角色」改指最新屏幕里的元素 | 有歧义/跨 App 不改 |
| 屏幕文本压缩 | 去掉固定缩进、截图时间、样板行和默认 `文本` 角色；保留全部编号与标签 | 压缩后编号数量不一致就整段放弃 |
| 截图去重 | 连续两张截图附件 id 相同，第二张换成一行说明 | 只在 id 完全一致时生效 |
| 重复读屏复用 | 3 秒内、期间没有动作的重复 `screen` 复用上文结果，并去掉重复图片 | 超时/有动作就重新读 |
| 报错可执行化 | `[object Object]` 还原底层 message；DSH Go 前台/过期/资源占用补一句下一步 | 原文保留，只追加 |
| 批量计划 | `phone_plan` 在**一次调用**里跑 open/tap/scroll until/wait/type/key/screen | 失败即停，返回最后屏幕 |

## 安装与热重载

```bash
dsh plugin --profile web add link:/root/开发/dsh-phone-turbo
```

已装进 `web` profile。引擎不重启时，在 设置 → 插件 里把 `dsh-phone-turbo` 关一次再开，Host 会热重载并推送新工具 schema。

## 工具

- `phone_turbo_stats`：计数器 + **两端契约状态**（`contract.ok` / `missing`）。
- `phone_plan`：1–8 步批量执行。

> App 的屏幕租约（screen lease）按「对话」持有。`phone_plan` 适合作为**一轮里的第一个手机动作**；如果本轮已经直接调过 screen/open/tap，App 会把计划当成另一个对话并等 30 秒。计划之后要继续操作，请继续用 `phone_plan`（不要再混用裸 screen/tap）；裸调用会收到明确的租约报错，插件会补一句下一步，不会静默失败。

## 两端契约：不让更新静默失效

`bench/contract.mjs` 直接连 App 的 MCP bridge，取 `tools/list`，对每个工具的 **name + description + inputSchema** 做 64 位指纹，和 `contract/phone-tools.json` 比对：

```bash
node bench/contract.mjs           # 有漂移就 exit 1（新增/删除/改描述/改参数都算）
node bench/contract.mjs --update  # 人工确认后接受新契约
```

- App 升级改了工具名或参数：契约测试立刻失败，不会出现「插件还在跑但改指/压缩全部失效」。
- 插件运行时：`phone_turbo_stats.contract` 会列出缺失的工具；缺失只关闭依赖它的能力，压缩/去重仍按文本和附件工作。
- 插件降级/回滚：`DSH_PHONE_TURBO=0` 时不注册任何 hook 和工具；`test/disable.test.js` 用子进程验证。
- 所有 hook 都有 try/catch，失败只写 warn，原结果原样放行。

## 测试与测评

```bash
cd /root/开发/dsh-phone-turbo
npm run check   # 33 项测试 + 两端契约 + 打分（低于 85 exit 1）
```

脱敏等价回放（15 次工具调用、13 次屏幕观察；元素数量、缩进、角色、动作前缀与真实手机屏幕一致）：

| 指标 | 结果 |
| --- | --- |
| 屏幕文本 | 7,617 → 5,095 字符（-33.1%） |
| 元素保真 | 13 次观察全部通过「编号数量不变」硬门禁 |
| 截图 | 4 张，1 张连续重复可去重 |
| 过期报错 | 1 次（同一屏幕内元素变化，Host 侧无法凭空知道新编号） |

实机证据（OPPO OPD2515 / Android 17 / App 1.2.0）：

- 计算器、时钟、桌面真实读屏并压缩：`compacted:9`，`charsSaved:442`。
- `s61#15「秒表」` 自动改指到 `s62#19` 后点击成功：`healed:1`。
- `phone_plan` 一次执行 `open 时钟 + screen`，返回 `s66`。
- 过期报错现场补上「当前最新屏幕是 s58」。
- 当前打分 **89.3 / 100**（详见 `bench/score.mjs` 与 `bench/live.json`）。
- 回滚演练：关/开 bundle 后 `phone_turbo_stats` 恢复且 `contract.ok:true`；演练中抓到并修复了 stats 工具热重载后 `exec is not defined` 的回归。

公开仓库里的回放数据由 `bench/make-fixtures.mjs` 生成，全部是示例占位文本；真实课程内容、题目和选项不会入库。

## 架构

```
lib/text.js      解析/压缩/按标签解析元素（纯函数）
lib/state.js     每个 agent 的有界观察历史 + 计数器
lib/contract.js  两端工具契约与运行时缺失检查
lib/plan.js      批量步骤执行与 raw → step 映射
lib/index.js     Cordis hooks / 工具注册 / 状态编排
bench/           回放、契约、打分
test/            33 项单元与集成测试
```

- 无第三方依赖；只用 Node 内置模块。
- 状态有界：每个 agent 最多 24 个屏幕快照，不持有请求/结果对象。
- 不碰 `llm/stream`、不改历史消息、不改工具表静态部分。
- 图片只按附件 id 去重，不做感知哈希，不重编码。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DSH_PHONE_TURBO` | 开 | `0` 整体关闭（干净回滚） |
| `DSH_PHONE_TURBO_IMAGES` | 开 | `0` 关闭截图去重 |
| `DSH_PHONE_TURBO_TTL_MS` | `3000` | 重复读屏复用窗口 |
| `DSH_PHONE_TURBO_LOG` | 关 | `1` 打印每次改指 |

## 边界

- 只改 Host 侧的工具调用与结果，不替换 App 的无障碍读取、截图或点击。
- 同一屏幕号内元素变化（App 返回「元素变了」）无法在调用前预知；插件会把最新屏幕号附在报错里。
- 不跨 App 改指；标签有歧义时不改。
- 批量计划受 App 屏幕租约约束，优先放在一轮的第一个手机动作。
