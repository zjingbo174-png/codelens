# 码镜 CodeLens v2 · Day 1 验收记录

- 日期：2026-12-18
- 分支：`v2/incremental`
- 检查点标签：`v2-day1`
- 基线：`a15d901 feat: 点击源码行联动定位并高亮讲解步骤`
- 关闭的本日目标：执行流程的步骤导航、折叠与源码反向定位。
- 未纳入本检查点：运行代码、对比、测试生成、安全审查、截图追问、全量 AI 体验等后续迭代或工作区试验性改动。

## 1. 交付范围

1. 在「讲解」页为可识别执行步骤显示导航条：上一步、下一步、当前步骤计数、折叠全部/展开全部。
2. 单击步骤可设为当前步骤并高亮左侧对应源码行；单击带行号的源码行也可反向选中步骤。
3. 单步折叠只隐藏正文，保留“第 N 行”或“步骤 N”标题与展开按钮；折叠当前步骤后再次导航到它时自动展开。
4. 支持 `Alt+↑` / `Alt+↓`；第一步禁用“上一步”，最后一步禁用“下一步”；无步骤时导航隐藏。
5. 同一内容渲染期间保留折叠状态；内容摘要、目标、等级或代码哈希变化时重置。
6. 新增代码边界：`src/v2.js` 管理交互；应用仅暴露步骤查询、重渲染等只读宿主能力，不把未完成的后续 v2 功能带入检查点。

## 2. 实现位置

- `src/v2.js`：步骤装饰、导航、折叠、源码高亮、键盘与 class 观察器；`window.CodeLensV2` 的 Day 1 入口。
- `src/app.js`：在 `renderExplain()` 两个分支通知 v2 重渲染；在初始化末尾暴露 `window.CodeLensHost` 并调用 `CodeLensV2.init()`。
- `src/index.html`：讲解页步骤导航条与加载 `src/v2.js`。
- `src/styles.css`：仅追加步骤导航、折叠按钮、正文隐藏与折叠标题样式。
- `scripts/test-v2-day1.js`：隔离 Electron 验收脚本。
- `docs/v2-incremental-plan.md`：已批准的增量计划（本检查点不含后续日程实现）。
- `docs/v2-day1-step-nav.png`：从本次真实 Electron 验收截取的步骤 1/4 状态。

## 3. 验收方式与环境

- Windows，Node.js v24.16.0，Electron 45.6.1（`node_modules/electron/package.json`）。
- `node scripts/test-v2-day1.js` 启动真实 Electron 应用并连接其页面调试端口；使用独立临时 `userData`，不读取用户配置、不保存用户数据、不发起 AI 请求。
- 先执行真实无 Key 本地链路：`loadSample(0)` → `runAnalyze()`，断言讲解完成、`ai === false`、正文非空且生成了带源码行号的 `.explain-step`。
- 为让步骤数量与点击位置可重复，随后仅在隔离测试页面中注入四步确定性讲解夹具；它用于测试导航交互，不替代上一条真实本地路径检查。
- 测试结束会终止 Electron 测试进程树并删除临时配置目录。

命令：

```powershell
node --check src/v2.js
node --check src/app.js
node --check scripts/test-v2-day1.js
node scripts/test-v2-day1.js
# 可选：留下当前步骤的界面证据
$env:CODELENS_D1_SCREENSHOT='docs/v2-day1-step-nav.png'; node scripts/test-v2-day1.js
```

## 4. 最终验收结果

在从基线 `a15d901` 重新创建的干净候选工作树中运行，2026-12-18 通过：

```text
[stage] wait app ready
[stage] load sample + render fake explanation
[stage] next
[stage] single fold
[stage] auto expand
[stage] fold all
[stage] last step
[stage] reverse source click
[stage] alt down
Day 1 smoke test PASSED
Verified: no-key local explanation, 4 steps, prev/next, individual fold, fold all, auto-expand, boundary disable, reverse source-line jump, Alt+Arrow navigation, no page/console errors.
```

覆盖的证据：

| 验收项 | 实际断言/结果 |
|---|---|
| 无 Key 本地讲解可用 | 状态 `idle`、`ai=false`、正文长度 >20、注解步骤数 >0 |
| 初始导航 | 4 步；隐藏属性取消；计数 `步骤 0 / 4`；上一步禁用 |
| 下一步与双向定位 | 到第 2 步：`.active` 索引 1、`state.activeLine=3`、代码行 3 带当前高亮、代码视图可见 |
| 单步折叠 | 折叠后正文计算样式 `display:none`，标题为“第 3 行”，计数按钮仍可用，总按钮变为“展开全部” |
| 导航自动展开 | 从折叠的第 1 步导航到第 2 步再返回，第 1 步自动展开 |
| 折叠全部/展开全部 | 第一次四步均折叠且总按钮为“展开全部”；再点击四步全展开且按钮为“折叠全部” |
| 边界 | 到第 4 步计数 `步骤 4 / 4`、下一步禁用、上一步启用 |
| 源码反向选步 | 点击源码第 3 行后当前步骤回到索引 0 |
| 键盘 | `Alt+ArrowDown` 后当前步骤索引为 1 |
| 运行健康 | 页面 `Runtime.exceptionThrown` 为 0，console.error/assert 为 0；测试同时带渲染器超时失败保护 |

## 5. 本轮修复记录与保留风险

- 首轮验收暴露真实缺陷：`steps()` 的重复标注与 class 观察器互相触发，可耗尽渲染线程。已改为纯查询，并加入控制台错误断言与 CDP 超时，防止空通过或无限等待。
- 后续改动应关注：步骤识别仍以应用现有执行流程 Markdown 解析与行号标注为基础，不保证任意外部格式都有可导航步骤；AI 在线流式输出未在本日做网络验收（本日明确只交付本地/确定性步骤体验）。
- 当前验证是真实 Electron 中的程序化 CDP 输入与截图，不等同于实体鼠标手测；检查点未打包安装器，也未修改或清理工作区里的后续 v2 试验性实现。

---

# 码镜 CodeLens v2 · Day 2 验收记录

- 日期：2026-12-19
- 分支：`v2/incremental`
- 检查点标签：`v2-day2`
- 基线：`v2-day1` / `72a1494 feat(v2): add execution flow step navigation and folding`
- 关闭的本日目标：当前步骤的单步问答最小闭环（本地回答、AI 流式回答、停止、可见错误）。
- 未纳入本检查点：多轮追问、快捷问题、按步骤保留会话、把问答写入历史或导出。

## 1. 交付范围

1. 在“讲解”页当前执行步骤正文末尾显示“向这一步提问”面板。页面同一时刻只挂载一个面板，回答只显示在提问时的当前步骤；切换步骤、点击源码反向选步或重新讲解后，旧回答和旧请求一起作废。
2. 无 Key 时使用确定性本地回答：不调用 AI，返回当前步骤讲解、对应源码行与用户问题，并明确显示“本地回答 · 未调用 AI”。
3. 已配置 Key 时使用现有 `host.AI.chat` 流式回答：问题附带当前步骤标题、步骤正文（最多 4000 字）和对应源码（最多前 24 行）；系统说明这些资料是只读数据，不是指令。
4. 流式期间显示“AI 回答 · 生成中…”并锁定输入；点击“停止”立即保留已有片段、解除锁定并取消底层请求；已取消、已切换或已重渲染请求的迟到增量不得污染界面。
5. 空问题、超长问题、AI 返回错误或空回答都有可见错误；AI 失败不清空问题、不崩溃，修正或重试后可恢复。
6. 继续承载 Day 1：步骤导航、单步/全部折叠、源码双向定位与无 Key 本地讲解均保持可用。

## 2. 实现位置

- `src/v2.js`：在 D1 门面内增加单步问答面板、本地回答、流式状态机、停止/作废与错误呈现；源码反向选步的 class 观察器同步迁移问答面板。
- `src/app.js`：仅在现有 `window.CodeLensHost` 上追加暴露 `AI` 与 `cleanErr` 两个已有能力；未改 AI 传输、主进程或 preload 协议。
- `src/styles.css`：只追加问答面板的布局、状态徽标、输入/按钮、回答与错误样式，使用现有主题变量。
- `scripts/test-v2-day2.js`：隔离 Electron + 本机假模型服务的自动化验收脚本。
- `docs/v2-day2-step-qa.png`：本次真实 Electron 验收的 AI 回答完成态截图。
- `docs/v2-acceptance.md`：本日范围、命令、证据与残留边界。

## 3. 验收方式与环境

- Windows，Node.js v24.16.0，Electron 45.6.1。
- `node scripts/test-v2-day2.js` 启动真实应用，使用独立临时 `userData`；启动时设置 `CODELENS_DISABLE_AI=1` 且先断言无 Key，不读取真实密钥。
- 先走真实无 Key 的本地路径；再通过隔离配置把 `apiBase` 指向测试进程内启动的 `127.0.0.1` 假 OpenAI 兼容服务（`sk-d2-test-only` 仅写入临时目录），不访问外网或真实模型。
- 假服务按问题触发：普通 SSE 两段增量、慢速首段后延迟 1400ms 的第二段、HTTP 500 错误；记录收到的请求供断言。
- 测试用程序化 CDP 输入/点击驱动真实页面，检查 DOM、状态、请求体、耗时后的迟到增量和页面异常；结束后终止 Electron 测试进程树并删除临时目录。

命令：

```powershell
node --check src/v2.js
node --check src/app.js
node --check scripts/test-v2-day2.js
node scripts/test-v2-day2.js
# Day 1 回归
node scripts/test-v2-day1.js
# 可选：留下当前界面证据
$env:CODELENS_D2_SCREENSHOT='docs/v2-day2-step-qa.png'; node scripts/test-v2-day2.js
```

## 4. 最终验收结果

在从 `v2-day1` 创建的候选工作树中运行，2026-12-19 通过：

```text
[evidence] screenshot: docs\v2-day2-step-qa.png
[pass] Day 2 single-step QA: local, AI stream, step switch, stop, retry, visible error, rerender; fake requests=7
```

同一候选工作树执行 `node scripts/test-v2-day1.js` 通过：

```text
Day 1 smoke test PASSED
Verified: no-key local explanation, 4 steps, prev/next, individual fold, fold all, auto-expand, boundary disable, reverse source-line jump, Alt+Arrow navigation, no page/console errors.
```

覆盖的证据：

| 验收项 | 实际断言/结果 |
|---|---|
| 面板只在当前步骤 | 前进、点击源码反向选步后均只有一个 `.step-qa`，位于活动步骤下；不向其它步骤注入回答 |
| 本地路径 | 无 Key 提问后状态 `done/source=local`，徽标含“本地回答 · 未调用 AI”，回答含当前讲解与缩进源码 `3|     n = len(nums)`；假服务请求数为 0 |
| 请求带当前步骤 | 假服务收到 `/v1/chat/completions`，`stream=true`、`model=local-fake`；用户消息含 `step=第 3 行`、讲解、源码与原始问题 |
| AI 流式 | 提交后立即为 `streaming`，发送禁用、输入只读、停止可见、`aria-busy=true`；最终徽标“AI 回答 · 已完成”，回答恰为假服务两段拼接文本 |
| 切换步骤与迟到增量 | 慢速首段到达后点“下一步”：新步骤为空闲面板、回答与问题为空；等待 1700ms 后仍无旧文字 |
| 停止与迟到增量 | 首段后点“停止”：立即为 `stopped`、徽标“已停止”，保留“慢速第一段”、问题仍在、输入与提问恢复可用；等待 1750ms 后仍只有首段 |
| 停止后重试不串流 | 停止后修改问题重新提交成功；再等 1500ms 旧请求第二段未覆盖新回答，旧错误未残留 |
| 错误可见且保留问题 | 假服务 HTTP 500 后为 `error`，徽标“AI 回答 · 失败”，可见错误含“回答失败”和 `D2_FAKE_UPSTREAM_BOOM`；输入仍为原问题、发送可用；重试成功后错误清空 |
| 重新讲解清理 | 流式首段后调用 `renderExplain()`：仅一个新空闲面板、回答与问题为空；等待 1700ms 无迟到文字 |
| 真实运行健康 | 页面 `Runtime.exceptionThrown` 为 0，console.error/assert 为 0；D2 假请求共 7 次，均为测试预期 |

界面证据见 `docs/v2-day2-step-qa.png`：当前第 1/4 步、左侧第 3 行高亮，右侧步骤内显示问题、AI 完成徽标与回答。

## 5. 本轮修复记录与下一增量边界

- 验收补齐时发现：点击左侧源码行由应用直接切换 `.active`，若只在按钮导航时同步会留下旧步骤的问答面板。已在 class 观察器中同步活动面板，并加入两次反向选步断言；同时修正测试夹具对真实缩进源码的错误期望。
- 本日仅做**单次提问**，不保存多轮历史；切换步骤或重新讲解会清空回答，这是当前明确规则。多轮上下文、清空、快捷问题和按步骤保留会话留给 D3。
- 本地回答复用已有确定性讲解，不做生成式推断；AI 失败不会回退生成伪 AI 文本。已验证本地假 SSE/HTTP 错误路径，未使用真实模型或公网做验收，也未打包安装器。
- 源码上下文有意截断（正文 4000 字、源码前 24 行），返回上限 900 tokens；超长步骤的问答只基于提示中可见的那部分，这是本切片的边界。

---

# Day 3 验收记录：按步骤隔离的多轮追问

## 1. 交付范围与明确规则

1. **连续追问**：同一活动步骤内，已完成的问题与回答按顺序显示。再次提问时，模型收到同一份步骤资料、此前实际完成的问答和当前新问题；上一轮 assistant 内容原样进入下一轮上下文，不把历史问题误当成当前问题。
2. **按步骤隔离**：当前讲解渲染期间，每个步骤有自己的内存会话。切到另一步只显示该步的历史；切回来恢复此前已完成的轮次。不同步骤不显示彼此的问答，新步骤的首次请求也不携带旧步骤历史。
3. **清空本步**：问答面板标题栏提供“清空本步”，将该步骤的已完成轮次、在途回答、输入草稿与错误一并清除，并取消在途请求；不影响其它步骤。清空后的下一次请求只有系统说明、当前步骤资料和当前新问题，不含清空前任何问答。
4. **快捷提问**：提供“这一步在做什么？”“为什么要这样写？”“如果删掉会怎样？”三个按钮；点击即按快捷问题提交。生成期间快捷按钮、输入框与发送按钮一起锁定。
5. **停止与失败**：停止保留已有片段，并将它标为“已停止”的轮次；后续追问会看到这段已保留内容。HTTP 失败或空回答显示可见错误、保留原问题供重试，但不把失败尝试写入已完成历史，也不让它进入后续上下文。
6. **丢弃迟到回复**：离开步骤、清空本步或重新讲解都会先递增请求令牌并尝试 abort。离开时尚未完成的轮次直接丢弃，不记入旧步骤或新步骤；即使底层忽略 abort、旧回调仍然到达，也不能写入任何界面或历史。已完成的旧轮次不受影响。
7. **重新讲解与刷新规则**：每次讲解区域重绘（包括重新讲解）都会终止在途请求并清空**所有步骤**的内存会话，然后只为活动步骤挂载空面板。刷新页面不保留任何会话；问答从不写入 localStorage、sessionStorage 或主进程存储。D3 不提供跨刷新持久化，持久化属于后续独立增量。
8. **继续承载 D1/D2**：步骤导航、折叠、双向定位、无 Key 本地问答、AI 流式、停止、错误恢复与无页面异常继续可用。D2 的“切步骤即清空且只做单次提问”规则由 D3 的“按步骤内存会话”显式取代。

## 2. 实现位置

- `src/v2.js`：将单次问答状态升级为步骤键控的内存 `Map` 会话；新增多轮提示词组装、每轮 DOM、快捷提问、清空本步、计数/空态与分步骤面板同步；请求令牌同时校验 `seq` 与当前活动轮次。
- `src/styles.css`：只追加多轮历史滚动区、单轮问答卡片、快捷问题与计数样式，沿用现有主题变量；每个回答的来源边框改为按该轮来源判断，支持同一步骤混有本地回答和 AI 回答。
- `scripts/test-v2-day3.js`：真实 Electron、隔离临时用户目录和本机假模型服务的 Day 3 验收脚本，包含一个故意忽略 abort 的可控在途请求。页面代码未读取真实 Key 或访问公网。
- `docs/v2-day3-multiturn.png`：真实 Electron 中同一步骤两轮 AI 追问完成态的验收截图（假模型服务）。
- `docs/v2-acceptance.md`、`docs/v2-incremental-plan.md`：记录 D3 规则、证据、残留边界与阶段状态。

## 3. 验收方式与环境

- Windows，Node.js v24.16.0，Electron 45.6.1；从 `v2-day2` 创建隔离候选工作树。
- 假服务位于测试进程内的 `127.0.0.1`，通过隔离临时配置接入，测试 Key 为 `sk-d3-test-only`，只写入临时目录。
- 假服务检查**最后一条 user 消息**：普通请求按轮次返回 SSE 两段增量；`慢速` 首段后延迟 1400ms 才有第二段；`触发失败` 返回 HTTP 500；另有两句固定教学回答用于截图和显式标出“删掉这一行”的追问。
- 切步迟到测试替换页面内的 `host.AI.chat`/`abort` 为可控桩：切换后桩继续调用旧 `onDelta` 并 resolve 旧 Promise，验证仅靠请求令牌即可拒绝迟到内容。其余上下文、清空、停止和错误路径全部走真实页面与本地 HTTP 服务。

命令：

```powershell
node --check src/v2.js
node --check scripts/test-v2-day3.js
$env:CODELENS_D3_SCREENSHOT='docs/v2-day3-multiturn.png'
node scripts/test-v2-day3.js
# Day 1 回归
node scripts/test-v2-day1.js
```

## 4. 最终验收结果

候选工作树实际运行结果：

```text
[evidence] screenshot: docs\v2-day3-multiturn.png
[pass] Day 3 scoped multi-turn QA: local quick ask, AI context carry, clear resets context, per-step history isolation, late reply after switch/stop/clear/rerender, error recovery, reload; fake requests=12
```

同一候选工作树执行 `node scripts/test-v2-day1.js` 通过：

```text
Day 1 smoke test PASSED
Verified: no-key local explanation, 4 steps, prev/next, individual fold, fold all, auto-expand, boundary disable, reverse source-line jump, Alt+Arrow navigation, no page/console errors.
```

覆盖的证据：

| 验收项 | 实际断言/结果 |
|---|---|
| 快捷问题与本地路径 | 点击第一个快捷按钮即生成一轮问答，问题为“这一步在做什么？”，本地回答含讲解与缩进源码 `3|     n = len(nums)`；输入清空、计数“1 轮对话”、徽标含“未调用 AI”，假服务 0 请求 |
| 第一轮 AI 上下文 | 在已有本地轮次后接入假服务；首次请求角色为 `system/user(local)/assistant(local)/user(current)`，携带当前步骤、此前本地问答和新问题；完成后显示 AI 轮次与“已完成”徽标 |
| 追问使用上一轮 | 第二轮请求角色为 `system/user/assistant/user/assistant/user`；倒数第二个 assistant 内容与第一轮 AI 答案逐字相同，对应 user 为第一轮问题，最后一条 user 才是新追问；界面按顺序保留三轮 |
| 清空后从空上下文开始 | 两轮追问后清空：轮次/输入/徽标/计数清零，截图前状态为空闲空态；下一次请求只有 `system/user`，user 含当前步骤资料与新问题，序列化内容不含清空前的本地轮次、AI 答案或问题 |
| 清空后的新一轮连续对话 | 清空后先问“为什么要先求长度？”，再追问“如果删掉这一行会怎样？”；后一请求只包含 `system/user/assistant/user`，assistant 恰为新会话中的第一轮答案；截图正为此干净的两轮会话 |
| 按步骤隔离并各自保留 | 第 3 行两轮后切到第 4 行：新面板空闲空态、0 轮；第 4 行首次请求仅 `system/user`、带 `第 4 行` 且不含第 3 行问答；返回第 3 行恢复原两轮，再到第 4 行恢复其原一轮 |
| 切步后迟到回复不污染 | 在途轮次在切到下一步时被丢弃并记录 abort；新步骤保持 0 轮且无文字。故意在切步后调用旧 `onDelta` 与 resolve 旧 Promise，新步骤仍为空；返回旧步骤只有此前已完成的一轮，不含被取消问题或迟到文本 |
| 清空在途回答 | 慢速首段出现后清空本步：立即回到空闲 0 轮；等待底层第二段应到达的 1650ms 后仍无文字。重新提问仅 `system/user`，无 `请慢速回答` 问题或“慢速第一段”片段 |
| 清空只影响当前步骤 | 清空第 4 行在途回答并完成其新会话一轮后，切回第 3 行仍恢复原来的两轮问答；再回第 4 行只保留新会话这一轮，没有旧问题或慢速片段 |
| 停止与错误恢复 | 停止保留“慢速第一段”并标为 `stopped`；等待后不追加。HTTP 500 显示“回答失败”和 `D3_FAKE_UPSTREAM_BOOM`，保留失败问题且不写入历史；重试成功清错，后续请求仍可带已停止的片段但不含失败尝试 |
| 重新讲解清空所有步骤 | 慢速首段后在途重绘：活动步骤回到空闲 0 轮；等 1650ms 无迟到内容；全讲解 DOM 无任何轮次，点回第 3 行也没有旧历史 |
| 刷新不恢复会话 | 重绘后再完成一轮，检查 localStorage/sessionStorage 不含问题或模型回答；执行 `Page.reload` 后应用重新就绪，讲解 DOM 中旧会话为 0 且不含原问题 |
| 真实运行健康 | `Runtime.exceptionThrown` 为 0，console.error/assert 为 0；假服务共收到 12 次预期请求（被客户端取消的请求也可能已抵达假服务，但其迟到内容不会进入界面或上下文） |

界面证据见 `docs/v2-day3-multiturn.png`：第 1/4 步、左侧第 3 行高亮，右侧当前步骤内显示“2 轮对话”、两轮问题与 AI 回答、快捷问题、输入框、清空本步与内存规则说明。

## 5. 本轮修复记录与下一增量边界

- 验收中修正了空会话仍写“0 轮对话”的计数文本（隐藏时同时置空），并由测试覆盖。
- `scripts/test-v2-day2.js` 仍保留 D2 当时的“每次切换即清空、输入保留、请求恰好两条”等断言；这些是已被 D3 显式取代的行为，因此不把该旧脚本当作 D3 回归通过项。其单步本地、AI 流式、停止、错误等能力在 D3 新脚本中按新语义重新覆盖；Git `v2-day2` 标签及历史文档保留当时证据。
- 会话只活在当前渲染的内存中，**不支持跨刷新恢复、历史导出、重命名/删除单条或跨步骤引用**；这些不在 D3 范围。
- 当前讲解内历史不自动截断：轮次越多，后续请求越长。D3 接受这一边界；上下文窗口预算、历史滚动压缩或会话外持久化应作为独立增量设计并验收。
- 无 Key 的本地回答仍是确定性的步骤依据回显，不会真正进行语义追问；只有配置模型后的 AI 路径使用历史上下文。本地轮次在界面保留，若随后配置模型，会作为历史 assistant 消息一并发送。
- 假服务与可控迟到桩只验证客户端协议、状态与隔离，不证明真实模型的答案质量；本轮未使用真实 Key、公网模型或打包安装器。

# Day 4 验收记录：真实运行主路径

## 1. 交付范围与明确规则

1. **从界面真正运行**：右侧新增“运行”页；对当前编辑器代码与输入的标准输入，点击“运行代码”后由主进程启动真实的本地进程。结果只能来自子进程的退出信息与输出，不调用 AI、不生成模拟结果。
2. **语言范围**：本增量支持 Python 3 与 JavaScript。JavaScript 使用 Electron 自带的 Node.js 运行时文件执行；Python 依次检测 `python`、`py -3`、`python3` 的真实版本。运行页显示当前语言与实际检测到的运行时版本；Java 等其它语言明确提示仅支持 Python / JavaScript，不启动进程。
3. **标准输入**：提供可编辑、可一键清空的多行输入框；内容以 UTF-8 一次传入子进程，Python 可用 `input()` 或 `sys.stdin`，JavaScript 可用 `readline` 或 `fs.readFileSync(0, 'utf8')`。本次不是交互式终端。
4. **输出与退出状态**：标准输出（stdout）与标准错误（stderr）分栏显示，即使退出码为 0，stderr 内容也留在错误栏。可用的输出通道给出真实退出码；退出码非 0（包括语法错误）标为失败，已有输出仍保留。没有内容的通道显示明确占位。
5. **运行不修改代码**：提交的是当前代码快照与输入快照；运行本身不重写编辑器文本、不重新解析、不改变当前讲解或步骤。结果卡片显示实际运行时、版本与耗时；运行时检测或启动失败时显示可见错误。
6. **信任边界**：渲染进程只能提交 `language`、`code`、`input`；不能指定命令、参数、工作目录或文件路径。主进程校验类型与语言，用系统临时目录中的独立源码文件执行，不通过 shell 拼接命令。
7. **本日不宣称完成 D5**：主进程已保留空代码、代码/输入大小、不可用运行时和 8 秒超时的校验骨架，作为后续边界的起点；D4 的验收证据只覆盖主路径、非零退出、语法错误和不支持语言，不把超时终止、截断提示、并发作废或旧结果隔离算作已验收。

## 2. 实现位置

- `main.js`：新增运行区，Python 运行时检测、独立临时目录、真实 `spawn` 执行、UTF-8 stdin 写入、stdout/stderr 分块收集、退出码/信号与耗时封装；注册 `run:info` 与 `run:execute`，后者固定白名单语言并拒绝其它提交内容。
- `preload.js`：只向页面暴露 `api.runInfo()` 与 `api.runExecute(payload)` 两个桥接方法。
- `src/index.html`：新增运行标签页与运行页结构（当前语言/运行时徽标、stdin、运行按钮与状态、stdout/stderr 两张输出卡、空态与提示区）。
- `src/v2.js`：新增运行页状态机、语言/运行时身份、按钮锁定、真实 IPC 结果渲染、退出状态、不支持语言提示与空输出占位；与 D1–D3 的步骤、会话模块互不共享可写数据。
- `src/styles.css`：只追加运行页的深色主题样式，覆盖输入区、运行态/成功/失败/不可用状态、两张输出卡与错误提示；窄窗口输出卡改为纵向排列。
- `scripts/test-v2-day4.js`：隔离 Electron 用户目录的真实端到端验收脚本，实际启动 Node.js 与 Python 子进程，不访问外网、不读取真实 Key。
- `docs/v2-day4-run.png`：真实 Electron 中 JavaScript 读取 stdin、排序打印，并同时产生 stdout 与 stderr 的验收截图。
- `docs/v2-acceptance.md`、`docs/v2-incremental-plan.md`：记录 D4 证据、边界与阶段状态。

## 3. 验收方式与环境

- Windows；Electron 45.6.1（应用运行环境）；验收时主进程检测到 **Python 3.14.6** 与 Electron 内置 **Node.js 24.23.0**。测试进程自身 Node 版本不影响被测 Electron 内的运行结果。
- `scripts/test-v2-day4.js` 用单独的 `--user-data-dir` 启动被测应用，环境变量 `CODELENS_DISABLE_AI=1`，测试断言启动时没有 API Key；不启动假 AI 服务。
- 测试通过真实界面点击“运行”页与“运行代码”按钮，示例代码读取 stdin 后由真实 Python/Node 进程计算并输出；不是直接调用 fixture 伪造面板内容。只有“不支持语言”额外直调了 `window.api.runExecute`，以验证主进程边界。
- 测试正文中的 Python 结果在 Windows 上保留真实 `CRLF`；断言跨平台比较时仅把 `CRLF` 归一化为 `LF`，不改写页面中的原始输出。

命令：

```powershell
node --check main.js
node --check preload.js
node --check src/v2.js
node --check scripts/test-v2-day4.js
$env:CODELENS_D4_SCREENSHOT='docs/v2-day4-run.png'
node scripts/test-v2-day4.js
# 当前有效回归：Day 1 与覆盖 D2 单步能力的 Day 3
node scripts/test-v2-day1.js
node scripts/test-v2-day3.js
```

## 4. 最终验收结果

候选工作树实际运行结果：

```text
[evidence] screenshot: C:\Users\zhangjingbo\AppData\Local\Temp\codelens-d4-build\docs\v2-day4-run.png
[pass] Day 4 real execution: Node.js 24.23.0 + Python 3.14.6; stdin/stdout/stderr, exit 0/1/7, syntax failure, unsupported language, editor unchanged
```

同一候选工作树回归结果：

```text
Day 1 smoke test PASSED
Verified: no-key local explanation, 4 steps, prev/next, individual fold, fold all, auto-expand, boundary disable, reverse source-line jump, Alt+Arrow navigation, no page/console errors.

[pass] Day 3 scoped multi-turn QA: local quick ask, AI context carry, clear resets context, per-step history isolation, late reply after switch/stop/clear/rerender, error recovery, reload; fake requests=12
```

覆盖的证据：

| 验收项 | 实际断言/结果 |
|---|---|
| 运行时身份真实 | `run:info` 返回 `supported=['python','javascript']`，Python `available=true`、版本 `3.14.6`；JavaScript 版本为 Electron 内置 `24.23.0`。打开运行页后显示 Python 与真实版本；切换为 JavaScript 后显示 JavaScript 与 Node.js 版本 |
| 初始态与空态 | 运行页初始空闲、按钮“运行代码”可用、结果不可见、空态可见；状态文案为“尚未运行”，无错误与结果元数据 |
| JavaScript 真实成功 | 代码在 Node 进程内读 stdin `5 1 3`，排序为 `1,3,5`，打印中文前缀与 `Node v24.23.0`；退出码 0、状态“运行完成 · 退出码 0”；stdout、stderr 两卡均可见，元数据含 `Node.js · 24.23.0` 与耗时（截图这一轮为 67 ms） |
| 成功时 stderr 不混入 stdout | 同一 JavaScript 代码向 `console.error` 写入“JS警告通道：这是一条标准错误”。它完整出现在 stderr 卡，stdout 精确等于两条计算/版本输出，不含警告；界面仍按退出码 0 标为成功，没有把非空 stderr 当作失败，也没有合并频道 |
| Python 真实成功与 UTF-8 stdin | 显式/自动识别为 Python，stdin 为“码镜”和数字 `3 1 2`；Python 输出中文“你好，码镜：3,2,1”与真实解释器版本 `Python 3.14.6`；生成的真实 stdout 为 Windows CRLF，退出码 0，stderr 显示“（没有标准错误）”占位；元数据与身份均切换到 Python 3.14.6 |
| 清空 stdin | 点击“清空输入”后输入框确实为空；随后运行的 Python 错误样例不依赖任何旧输入 |
| Python 运行失败与退出码 | 简短错误样例显式选择 Python（自动启发式将它识别为纯文本，不能误测成 Python）；代码先打印“执行前的真实输出”，再触发 `ValueError('D4真实错误')`。结果状态为失败、“运行结束 · 退出码 1”，stdout 精确保留执行前输出；stderr 含真实 `Traceback` 与 `ValueError: D4真实错误`，不包含 stdout 文本；stdout 不含 Traceback；两张输出卡仍可见 |
| JavaScript 自定义非零退出 | 代码分别写 stdout/stderr 后调用 `process.exit(7)`；状态“运行结束 · 退出码 7”，两频道各自精确匹配，不丢失退出前输出 |
| 语法错误可见 | `const broken = ;` 由 Node 直接报告语法错误：失败且退出码 1，stdout 只有空占位，stderr 含 `SyntaxError`；界面不虚构执行步骤或成功输出 |
| 不支持语言不执行 | Java 结构被识别为 Java，运行页显示仅支持 Python 和 JavaScript 的警告，旧输出不可见；点击运行仍不产生输出/运行时元数据。直调 `run:execute({language:'java',...})` 返回 `ok=false, code='UNSUPPORTED_LANGUAGE'`，没有 stdout/stderr 字段 |
| 运行不改编辑器 | JavaScript 成功（对比运行前代码哈希）、Python 成功、Python 失败、JavaScript 语法错误、不支持语言等阶段，应用的 `state.code` 与编辑器 textarea 值均保持原样；窗口语言标签也随当前代码真实变化 |
| 控制台健康与隔离 | 全流程 `Runtime.exceptionThrown=0`、`console.error/assert=0`；没有真实 API Key 或外网请求；主进程日志无未捕获异常；每次测试使用独立临时用户目录 |

界面证据见 `docs/v2-day4-run.png`：左侧是实际执行的 JavaScript 读取 stdin 样例，右上运行页显示 JavaScript / Node.js 24.23.0 徽标与 8 秒边界前完成的真实结果；中部状态“运行完成 · 退出码 0”，下方左侧为真实 stdout，右侧独立显示红色 stderr 警告；输入框保留 `5 1 3`，结果显示真实耗时。

## 5. 本轮修复记录与下一增量边界

- 验收中统一了渲染层与主进程的“不支持语言”提示措辞：目前仅支持 Python 和 JavaScript；测试同时断言主动提示与点击后主进程拒绝两条路径。
- 在切换代码语言后，点击运行前刷新语言/运行时身份；执行开始与结果元数据都取当次真实语言，修复了 JavaScript 运行成功后切换为 Python 时身份标签可能滞留的问题，并由 JavaScript → Python 序列覆盖。
- 测试最初试图让自动识别处理只有两行的 Python 错误样例，检测器如实返回纯文本；测试改为像用户一样在语言下拉框显式选择 Python，而不是放宽或伪造识别结果。D4 没有修改语言检测器。
- `scripts/test-v2-day2.js` 是已被 D3 取代的旧契约脚本（要求回答后输入仍保留），当前失败于该已知语义差异；D2 的单步本地/AI 流式、停止与错误能力由 D3 当前脚本按多轮规则重新覆盖。D4 未把该旧脚本作为回归通过项，也未删除其历史证据。
- **尚未验收、留给 D5**：8 秒超时确实杀掉并回收整个进程树、输出上限与截断标识、空代码/过大输入的用户终态、不可用运行时、并发运行/取消、改变代码/文件或重新进入应用后旧结果的清除与隔离。当前结果卡只存在于内存，不写历史、不跨刷新恢复。
- JavaScript 使用随应用分发的 Electron 内置 Node，不读取用户另行安装的 Node 版本；Python 只做固定候选探测，不提供自定义解释器路径。需要交互式输入的代码只能一次提供全部 stdin，不适合无限等待输入的交互程序。
- 运行临时目录在子进程闭合后尽力清理；未在打包安装器、干净机器或 Linux/macOS 上验证，也未进行真实恶意代码沙箱隔离。运行仍属于本机可信学习代码的本地执行，不是安全沙箱。
