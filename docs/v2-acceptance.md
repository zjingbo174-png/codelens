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
