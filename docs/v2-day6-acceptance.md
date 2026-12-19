# Day 6 验收记录：Python 真实执行轨迹

## 1. 本次增量与规则

1. **调试页的 Python 轨迹来自真实运行，不再请 AI 编造。** 点击“生成调试演示”、顶部“调试演示/调试模式”或失败后的“重新运行”时，只要当前识别语言是 `python`，就启动本机 Python 执行整份代码。步骤、局部变量、函数调用/返回和输出都由这次执行的 `sys.settrace` 钩子或真实进程输出产生，不调用 AI，也不会在失败时回退为本地演示步骤。成功后面板显示绿色“真实运行 · Python”，标题为“Python 真实运行轨迹”。
2. **行、变量和调用指向实际位置。** 每一步的“第 N 行”来自栈帧真实执行位置；变量是**执行该行之前**的局部变量快照，过滤 `__dunder__` 名称并对长值安全截断。`def` 执行本身也如实记录。函数调用事件定位到函数的 `def` 行，参数是本次调用实际收到的值；有非 `None` 返回值时才显示“从函数 … 返回”及真实返回值。
3. **不把异常离开说成返回 `None`。** Python 的 `return` 钩子在“正常返回 None”和“异常展开离开函数”时都给出 `arg=None`。因此这种情况只显示“函数 … 结束，没有非 None 返回值可报告（可能是正常返回 None，也可能因异常离开）”，不宣称返回了 `None`。被 `try/except` 捕获的异常仍是成功运行；未捕获异常走真实错误终态。
4. **输出确实来自运行，stdout 与 stderr 分开。** 步骤面板按回放位置显示到当前步骤为止的真实输出；同一步既有 stdout 又有 stderr 时分别标“标准输出 / 标准错误”。当前调试面板最多保留每通道 65,536 字符的预览，事件最多 500 个；达到事件上限时程序继续真实执行到结束，面板在末步明确提示“轨迹事件超过保留上限，只展示了前一部分真实事件；程序仍真实执行完毕”，不冒充完整轨迹。Windows 上 Python 子进程原始文本为 CRLF，步骤文本保留运行时的 `\n` 逻辑换行；验收只规范化换行后比较，不改写真实内容。
5. **支持标准输入。** 调试页空态/顶部提示输入会作为 `stdin` 交给 Python；`input("value> ")` 的提示和读到的值确实回显在真实输出里。空输入对应无数据的 stdin；输入不是代码的一部分。
6. **失败只说真实错误，不生成假步骤。** Python `SyntaxError` 显示原生错误说明；未捕获的 `ZeroDivisionError` 等显示异常类型、消息与只含用户程序的真实 traceback。失败响应 `ok:false` 且 `steps:[]`，UI 切到独立错误卡，不展示旧步骤、旧输出或“真实运行”徽标；点击“重新运行”在代码修复后可恢复真实轨迹。被追踪程序主动 `sys.exit(非零)` 同样失败；`sys.exit(0)` 若没有任何可展示语句仍明确提示无事件，不造步骤。
7. **一条轨迹属于一份当前文档。** 重新解析会清空旧轨迹；改代码后旧请求晚到会被丢弃，不能覆盖新文档空态或新轨迹。加载中重复点击生成不会重复启动；生成期间重新解析/改文档后旧请求的迟到结果不污染新文档。本轮没有添加“停止轨迹”按钮；Python 轨迹有独立 8 秒硬期限，超时会终止该 Python 进程，返回真实错误且不生成步骤。

## 2. 实现位置

- `scripts/py-trace.py`（新增）：独立 Python 3 轨迹采集器。以 `main.py` 文件名编译用户源码并真实执行；`sys.settrace` 仅采集用户源码帧，记录行事件、有名称的用户函数调用/返回及局部变量快照；用 Tee 保留真实 stdout/stderr 并归属到发生输出的步骤；将观测结果写入临时 JSON，用户打印不会破坏协议。支持 500 步上限、每通道 65,536 字符预览、真实错误与用户 traceback、`SystemExit`。它用于本机可信学习代码，不是沙箱。
- `main.js`：新增 `pythonTraceScriptPath()`、`runPythonTrace(payload)` 与 IPC `trace:python`。仅接受 `python`，校验代码非空且不超过 200,000 字符、输入为文本且不超过 100,000 字符、Python 运行时存在、采集器存在；在隔离临时目录写入源码与轨迹文件，真实启动 Python，继承 D5 的输出上限/8 秒硬超时/进程树终止基础函数。只有进程退出码 0、轨迹文件可读、`trace.ok===true`、步骤非空且结构有效时才返回成功；其他情况均为真实失败、无步骤，不合成轨迹。任务目录在完成/失败时清理。
- `preload.js`：白名单桥接 `window.api.runPythonTrace(payload)` → `trace:python`，不暴露通用进程或文件能力。
- `src/app.js`：`generateTrace` 的 Python 分支改为调用 `generatePythonTrace`；为运行中状态防重入；真实步骤、变量、输出、结束信息与徽标驱动既有调试面板；失败显示真实错误卡与重试；使用请求序号、文档哈希和轨迹对象身份丢弃迟到结果。非 Python 语言仍保持原有 AI/本地演示路线，未在本轮接 JS 真实轨迹。
- `src/index.html`、`src/styles.css`：更新调试加载/输入/说明文案，新增错误卡、真实运行徽标和真实步骤卡片样式；未改动讲解、运行页的既有语义。
- `scripts/test-v2-day6.js`（新增）：隔离 Electron + 真实 Python 的端到端验收，设置 `CODELENS_DISABLE_AI=1`，不需要 Key 或网络。
- `docs/v2-day6-real-trace.png`：真实运行循环代码时回放到第 7 行第二轮变量快照的界面截图。
- `docs/v2-incremental-plan.md`：更新阶段二执行状态；D7–D8 仍未开展。

## 3. 验收方式与环境

- Windows；Electron 45.6.1；Python 3.14.6；应用内 Node.js 24.23.0。
- 测试使用独立临时 `--user-data-dir`、禁用 AI、通过 Chrome DevTools Protocol 驱动真实页面与按钮，结束后清理用户目录和 Electron 进程。
- 主场景代码包含 `def add_one(x)`、`for i in range(3)`，循环体中调用 `add_one(i)` 并打印累计结果，最后打印 `final 6`。另用真实 `input()`、stderr 输出、语法错误、运行异常、可恢复错误、长睡眠和 1000 次循环验证边界。

命令：

```powershell
node --check main.js
node --check preload.js
node --check src/app.js
node --check scripts/test-v2-day6.js
python -c "import ast,pathlib; ast.parse(pathlib.Path('scripts/py-trace.py').read_text(encoding='utf-8')); print('py-trace syntax ok')"
$env:CODELENS_D6_SCREENSHOT='docs/v2-day6-real-trace.png'
node scripts/test-v2-day6.js
node scripts/test-v2-day1.js
node scripts/test-v2-day3.js
node scripts/test-v2-day4.js
node scripts/test-v2-day5.js
```

## 4. 最终验收结果

候选工作树（D6 提交前）的最终实跑：

```text
[evidence] screenshot: ...\codelens-d6-build\docs\v2-day6-real-trace.png
[pass] Day 6 real Python trace: 25 traced events, 3 calls + 3 returns, 3 loop rounds and final vars verified, stdin/stdout/stderr, syntax + runtime failures without steps, retry, reparse/stale isolation, 500-step cap disclosed, bridge validation, Python trace timeout, truthful caught-exception unwind; fake AI disabled
```

同一最终代码的回归结果（D1、D3、D4、D5 全部退出码 0）：

```text
Day 1 smoke test PASSED
Verified: no-key local explanation, 4 steps, prev/next, individual fold, fold all, auto-expand, boundary disable, reverse source-line jump, Alt+Arrow navigation, no page/console errors.
[pass] Day 3 scoped multi-turn QA: local quick ask, AI context carry, clear resets context, per-step history isolation, late reply after switch/stop/clear/rerender, error recovery, reload; fake requests=12
[pass] Day 4 real execution: Node.js 24.23.0 + Python 3.14.6; stdin/stdout/stderr, exit 0/1/7, syntax failure, unsupported language, editor unchanged
[pass] Day 5 run boundaries: Node.js 24.23.0; inclusive limits/nonzero+truncated/UTF-8 boundary/prestart-cancel/empty/oversize/truncated/timeout(kill tree 15304,17928)/cancel/stale-result/3-concurrency/missing-Python preflight; timeout=8326ms cancel=684ms
```

覆盖的证据：

| 验收项 | 实际断言/结果 |
|---|---|
| 真实来源 | 全程 `CODELENS_DISABLE_AI=1`，页面无 Key；Python 代码仍得到真实轨迹。标题、绿色徽标、`data-source="python-real"`、结果“真实运行结束”一致；结果区不出现旧演示的“预期结果”。 |
| 真实循环行与变量 | 主场景 25 个事件。第 7 行 `total = total + add_one(i)` 真实执行 3 次，执行前 `i` 依次为 `0,1,2`，`total` 依次为 `0,1,3`；末步 `total=6, i=2`。回放第 11 个事件时 UI 显示第 7 行、左侧对应行高亮，变量区为实际快照，输出只含第 0 轮。 |
| 真实调用与返回 | `add_one` 调用事件恰好 3 次，每次定位 `def` 所在的第 1 行，参数 `x` 的真实快照为 `0,1,2`；三次非 `None` 返回均定位第 3 行 `return y`，真实返回值为 1、2、3。调用步的 UI 行号、标题、参数与源码高亮均一致。 |
| 输出驱动与回放 | 真实进程输出为 `round 0 total 1`、`round 1 total 3`、`round 2 total 6`、`final 6`；UI 按回放到当前步累积，调用时刻尚未出现后续轮输出，末步展示全部真实 stdout。播放按钮实际推进事件；空态、进度、时间线和结束信息来自同一次返回。 |
| stdin / stdout / stderr | `input("value> ")` 真读到 `D6-INPUT`；真实提示与读值出现在 stdout；独立 `print(..., file=sys.stderr)` 数据在 stderr 通道；UI 同时显示“标准输出：… / 标准错误：…”且不混为成功 stdout。 |
| 语法失败 | `def broken(:` 的主进程响应 `ok:false, steps:[]`；UI 只显示 `SyntaxError: invalid syntax` 真实错误卡，内容/旧输出隐藏，不显示真实运行徽标；点击重试在修复源码后得到 `retry works` 的真实成功轨迹，错误卡消失。 |
| 运行失败 | `100 // 0` 响应无步骤；错误文本含 `ZeroDivisionError`、`division by zero` 与仅用户帧的 `main.py` traceback；UI 不生成执行步骤，不显示旧成功状态。 |
| 异常展开措辞 | 真实 `try/except` 捕获 `ValueError("caught by learner")` 后成功打印 `handled ...`；该次异常离开函数的步骤不再冒称“返回值：None”，而用中性结束说明。 |
| 边界与超时 | 非 python、空白代码、200,001 字符、100,001 字符输入在桥接层即返回各自错误码且无步骤/输出字段；真实 `time.sleep(12)` 的轨迹请求 8 秒后被终止，`TIMEOUT`、无步骤，并保留此前真实 stdout `TRACE_TIMEOUT_START`。 |
| 上限披露 | `for i in range(1000)` 真实运行完，只保留 500 个事件并标 `traceTruncated:true`；UI 末步提示只展示前一部分、程序仍真实执行完毕。 |
| 旧结果隔离 | 重新解析新文档后旧数据与真实徽标消失，新轨迹输出只含新代码；1.3 秒慢轨迹在途时重解析为新代码，等待其结束后页面仍为空态，未接收旧输出，再运行得到新真实轨迹。 |
| 健康与隔离 | 最终 D6 测试全程页面异常 0、控制台错误 0；回归 D1/D3/D4/D5 全通过；无真实 Key、无外网请求，未改动用户主工作区内容。 |

截图证据见 `docs/v2-day6-real-trace.png`：左侧为 `add_one` 与三轮 `range(3)` 循环，右侧是真实 Python 调试面板；当前在第 7 行第二轮，`i=1, total=1`，输出为 `round 0 total 1`，显示绿色“真实运行 · Python”与 25 个真实事件的时间线。

## 5. 开发中发现并修正的问题与下一增量边界

- 验收首轮发现 Windows Python 的原始 stdout 使用 CRLF，而 Tee 在文本层记录的步骤输出是 LF；核对后确认两者都来自同一次运行，只统一测试比较的换行，不伪造或重写运行内容。
- 验收暴露两个真实性问题并在提交前修正：错误卡曾保留隐藏的真实徽标属性（现已清除，错误态不再带真实标记）；`return` 钩子的 `arg=None` 在异常展开时会被误写成“返回 None”（现已改为中性措辞并增补捕获异常实跑）。另外为生成中重复触发加防重入。
- **本轮只接 Python 真实轨迹。** 当前识别为 JavaScript 等其他语言时仍走原有 AI/本地演示路径；D7 再接 JS 真实轨迹与来源切换，不会把本轮成果宣称为已完成 D7。D6 的 Python 轨迹服务是独立 IPC，UI 防重入，但未把它纳入运行页“最多三个并发”的共享调度；8 秒硬期限与成功/失败返回均有实测。D8 本地测试运行尚未开展。
- 调试器是可信学习代码的教学工具，源码在本机 Python 中真实执行，仍具有该程序的真实副作用；本轮没有引入沙箱、权限隔离、内存/磁盘限制或取消轨迹按钮。500 步/65,536 字符只限制**采集与展示**，不限制程序自身运行；轨迹文件只在临时目录存放，任务结束后清理，不持久化、不进入 AI/讲解上下文。重新解析或刷新会清空轨迹。
