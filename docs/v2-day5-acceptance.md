# Day 5 验收记录：运行边界与旧结果隔离

## 1. 交付范围与明确规则

1. **先给出可理解的终态，再谈输出**：空代码、Python / Node 运行时不支持或不可用、代码过大、标准输入过大、同时运行任务过多，都在启动进程前拒绝并给出独立文案；这些情况不显示 stdout / stderr、不显示耗时或退出码，也不把旧成功结果留在界面上。点击“运行代码”或直接调用主进程接口都不会绕过这些限制。
2. **固定且公开的输入边界**：单次运行的代码最多 **200,000 字符**，标准输入最多 **100,000 字符**，超过上限时分别显示“代码超过上限”“标准输入超过上限”，并回显实际字符数与上限；被拒绝的任务不创建进程。超大粘贴不再交给语法高亮器，长文本直接以纯文本显示在编辑器中，避免边界校验前出现输入卡顿。
3. **输出有上限，截断必须明说**：stdout、stderr 各自最多保留前 **64 KiB（65,536 字节）**原始输出；超出部分继续读取并丢弃，不能因为管道背压卡住子进程。被截断的通道带独立“已截断”徽标，状态栏对成功退出（退出码 0）显示“运行完成 · 输出已截断 · 退出码 0”，对非零退出保留真实退出码并标为失败；提示中说明哪些通道被截断、程序仍运行到结束。恰好 65,536 字节不算截断，65,537 字节才算；按 UTF-8 字符边界截取，不留下半个汉字或替换字符 `�`。输出只保留内存中的文本预览，不写入历史。
4. **8 秒不是建议，而是硬期限**：从启动计时，到 **8,000 ms** 仍未结束的运行进入 `TIMEOUT`。主进程终止实际子进程及其子进程树；Windows 上使用 `taskkill /PID <pid> /T /F`，若主进程仍未闭合，再等待最多 2 秒后收尾。界面显示“运行超时 · 已终止”，提示“已终止本地进程及子进程”，并保留终止前已收到的 stdout / stderr；不会继续把结果当作成功。测试实际启动 Node 父进程及孙进程并核验两者都已退出。
5. **用户可停止，停止后能继续用**：运行时按钮锁为“运行中…”，显示“停止运行”；点击后立即显示“正在停止…”，结果到达后显示“已停止运行”，保留取消前输出，按钮恢复可再次运行。停止与超时是不同终态；即使子进程在取消之后才退出，界面也按真实终态显示，不把已取消任务伪装成成功。取消不存在的任务明确返回 `NOT_RUNNING`，不影响后续运行。
6. **结果属于产生它的那份文档**：运行绑定到“代码＋语言＋标准输入的当前值”。改变其中任意一项（键盘编辑、示例、清空、OCR、解析规范化或选择语言）都会隐藏并清除上次结果；若此时有运行在途，界面立即改为“当前文档已更改 · 旧运行已取消”，请求主进程取消并忽略它晚到的结果。随后新文档的新结果不得包含旧输出；旧请求不能覆盖新状态或重新启用错误的按钮。仅仅切回运行页不会无端清掉同一份文档的成功/失败结果；重新点击“重新解析”但规范化后的代码没有变化时也保留结果；如果规范化确实改写了代码，旧结果必须清除。
7. **并发与重复请求的边界**：主进程最多同时接受 **3 个**活跃运行。界面一次只发起一个运行（运行中按钮禁用），桥接层仍可按 `requestId` 管理多个运行；相同活跃 `requestId` 重复提交返回 `RUN_IN_PROGRESS`，第 4 个返回 `TOO_MANY_RUNS`，取消其中一个不会取消其它；全部取消或完成后计数归零，可以继续运行。`requestId` 必须为 8–64 位字母、数字、下划线或连字符，否则 `INVALID_REQUEST`。
8. **缺少 Python 不冒充成功，也不拖垮 JavaScript**：把 PATH 缩到找不到 Python 时，Python 显示“未检测到本地 Python 3”，提示安装 Python 3 且“本次没有执行代码”，点击运行仅得到 `RUNTIME_UNAVAILABLE`；JavaScript 的 Node 仍可运行真实代码。首次检测并缓存结果，应用启动后再安装 Python 时可能需要重启应用重新检测。
9. **仍不是安全沙箱**：本轮补齐超时、取消、资源上限与结果隔离，没有引入容器、权限降级或恶意代码隔离；不承诺防住无限内存分配、磁盘写入或网络请求，不把这些称为安全执行。运行仍只面向本机可信学习代码。

## 2. 实现位置

- `main.js`：运行输入校验与固定上限、每任务计时器/取消标志/活跃计数、stdout/stderr 字节上限与 UTF-8 安全截断、Windows 进程树终止和 2 秒收尾、超时与取消优先级、活跃请求清理；`run:info` 公开限制，`run:execute` 与 `run:cancel` 保持白名单参数边界。
- `preload.js`：仅新增 `api.runCancel(requestId)`，不暴露任意进程操作。
- `src/v2.js`：运行身份签名、文档变更监听、在途结果作废与迟到结果丢弃、空/不支持/运行时不可用/超时/取消/输出截断状态和反馈、各通道截断徽标、停止按钮与重新运行恢复。
- `src/index.html`：运行页增加停止按钮、可见的边界说明、输出截断徽标占位、重新运行时的安全提示文案。
- `src/app.js`：在进入编辑器的文档变更后广播 `codelens:document-changed`；超大文本（> 60,000 字符）跳过语法高亮，直接安全转义显示，保证边界校验本身可用；既有讲解和调试渲染未改语义。
- `src/styles.css`：只追加停止按钮、超时/告警/截断徽标和大文本相关样式。
- `scripts/test-v2-day5.js`：三个隔离 Electron 实例（正常 PATH、去掉 Python 的 PATH、以及三个 Python 探测候选都存在但响应很慢的 PATH）的端到端脚本。真实启动 JavaScript 父/孙进程验证超时清理与取消，驱动真实界面状态，并直接调用桥接层覆盖并发、重复请求、字节边界与缺运行时的主进程拒绝。复核后增加的边界与终态断言见第 6 节。
- `docs/v2-day5-boundaries.png`：真实 Electron 中运行超时后的界面截图，显示已终止、真实 PID 输出和独立 stderr 卡。
- `docs/v2-day5-acceptance.md`、`docs/v2-incremental-plan.md`：本记录与阶段状态。

## 3. 验收方式与环境

- Windows；Electron 45.6.1；应用主进程检测到 Electron 内置 **Node.js 24.23.0**，正常 PATH 下检测到 **Python 3.14.6**。超时测试在被测应用内使用该 Electron 可执行文件（`ELECTRON_RUN_AS_NODE`）启动孙进程。
- 每个实例使用独立临时 `--user-data-dir`，带 `CODELENS_DISABLE_AI=1` 启动；不调用 AI、不需要真实 Key、不访问外网。
- D5 脚本用真实 UI 点击运行、停止、切换语言，也直接调用 `window.api.runExecute` / `runCancel` 验证不可见的主进程边界；后者不伪造 UI 输出，只检查返回的错误码与成功后的本地输出。超时/取消测试核验的是真实操作系统进程，不是定时器或假服务。
- 输出测试通过真实 Node 子进程写 stdout/stderr；边界值分别用 65,536 / 65,537 字节、120,000 / 90,000 字节与 30,000 个汉字验证。复核又加入 4 字节 UTF-8 字符（😀）截断边界、恰好 200,000 / 100,000 字符的输入上限，以及非零退出与截断同时发生。输出文本按页面展示值断言。

命令：

```powershell
node --check main.js
node --check preload.js
node --check src/app.js
node --check src/v2.js
node --check scripts/test-v2-day5.js
$env:CODELENS_D5_SCREENSHOT='docs/v2-day5-boundaries.png'
node scripts/test-v2-day5.js
node scripts/test-v2-day1.js
node scripts/test-v2-day3.js
node scripts/test-v2-day4.js
```

## 4. 最终验收结果

候选工作树（D5 最终提交前）实际运行结果：

```text
[pass] Day 5 run boundaries: Node.js 24.23.0; empty/oversize/truncated/timeout(kill tree 18488,7312)/cancel/stale-result/3-concurrency/missing-Python preflight; timeout=8335ms cancel=659ms
```

同一候选工作树回归结果：

```text
Day 1 smoke test PASSED
Verified: no-key local explanation, 4 steps, prev/next, individual fold, fold all, auto-expand, boundary disable, reverse source-line jump, Alt+Arrow navigation, no page/console errors.
[pass] Day 3 scoped multi-turn QA: local quick ask, AI context carry, clear resets context, per-step history isolation, late reply after switch/stop/clear/rerender, error recovery, reload; fake requests=12
[pass] Day 4 real execution: Node.js 24.23.0 + Python 3.14.6; stdin/stdout/stderr, exit 0/1/7, syntax failure, unsupported language, editor unchanged
```

覆盖的证据：

| 验收项 | 实际断言/结果 |
|---|---|
| 边界契约 | `runInfo().limits` 精确为 `timeoutMs=8000`, `maxOutputBytes=65536`, `maxCodeChars=200000`, `maxInputChars=100000`, `maxActive=3` |
| 空代码 | 仅空白/制表符时状态“没有可运行的代码”，警告说明无代码，结果与元数据隐藏；点击运行仍是空态；主进程返回 `EMPTY_CODE` 且没有 stdout 字段 |
| 代码过大 | 200,001 字符由界面运行按钮触发后显示“代码超过上限”，警告含“代码共有 200001 个字符”“超过 200000 字符上限”“本次没有执行”；无结果、无耗时、无停止按钮，大文本输入本身可响应 |
| 标准输入过大 | 100,001 字符显示“标准输入超过上限”，警告含实际数量/上限/未执行；主进程返回 `INPUT_TOO_LARGE`；清空输入后回到空闲并恢复可运行 |
| 截断状态与边界 | 一次程序同时向 stdout 写 120,000 字节、stderr 写 90,000 字节：两通道各只保留 65,536，均显示截断徽标且占位不误显示；状态“运行完成 · 输出已截断 · 退出码 0”，警告同时点名两通道、64 KiB、终止前保留；单独实测恰好 65,536 字节 `truncated=false`，65,537 字节 `true` |
| UTF-8 安全截断 | 30,000 个汉字实写 90,000 字节，保留约 21.8 KiB 的完整汉字文本，`truncated=true`，不含 U+FFFD；未在半码点处切坏 |
| 真正超时并杀进程树 | 运行代码 spawn 真实孙进程并每 1 秒循环；约 8.3 秒后状态“运行超时 · 已终止”，文案含超过 8 秒、已终止本地进程及子进程、保留终止前输出；stdout 保留两个实际 PID，随后确认父、孙进程都已退出 |
| 用户取消与恢复 | 约 0.66 秒内点击停止后显示“正在停止…”并到“已停止运行”，保留取消前真实 PID，确认进程已退出；停止按钮隐藏、运行按钮恢复；随后正常 JavaScript 成功输出。取消不掉旧任务计数 |
| 旧结果不外泄 | 首个成功输出 `D5_FIRST_OUTPUT` 后修改 stdin 即清除并显示信息提示；再改代码后成功输出 `D5_SECOND_OUTPUT`，不含旧输出；切换语言同样清除。运行中改代码立即标“当前文档已更改 · 旧运行已取消”，旧结果隐藏、停止按钮隐藏、旧请求输出不回来；随后新代码真实输出 `D5_FRESH_OUTPUT` |
| 重解析不误伤也不留脏结果 | 同一代码重新解析成功仍保留 `D5_STABLE` 结果；带尾随空白被规范化改写的情况清掉旧结果；规范化后与后来可运行代码一致时，并发测试后的正常 UI 运行仍可成功 |
| 并发与重复 ID | 三个活跃运行使用不同 ID 都成功被响应；同 ID 再提交 `RUN_IN_PROGRESS`；第 4 个返回 `TOO_MANY_RUNS` 并提示最多 3 个；非法 ID `INVALID_REQUEST`；并发取消三者均得到 `CANCELLED`，释放后可运行输出 `D5_FREE`；不存在的 ID 返回 `NOT_RUNNING`；页面随后恢复真实 UI 运行 |
| 缺少 Python | 去掉 PATH 中 Python 后 `python.available=false`、`javascript.available=true`；Python 代码预检显示“运行时不可用 / 未检测到本地 Python 3”，警告含“本次没有执行代码”，结果/元数据隐藏；点击与直调分别保持不可用和 `RUNTIME_UNAVAILABLE`，均无输出字段；切到 JavaScript 仍成功输出 `D5_NODE_STILL_WORKS` |
| 健康与隔离 | 两个 Electron 实例全程页面异常=0、控制台错误=0；测试不使用真实 Key 或网络；结束后清理各自临时用户目录与被启动进程 |

界面证据见 `docs/v2-day5-boundaries.png`：左上是实际运行并派生真实子进程的 JavaScript 代码，右侧运行页显示 JavaScript / Node.js 24.23.0、8 秒超时后的“运行超时 · 已终止”、终止前捕获的真实标准输出 `D5_TIMEOUT_PIDS=...`，标准错误通道独立占位，输入框与安全提示同时可见。该截图由脚本在超时与进程存活断言通过后、取消下一阶段前捕获；截图轮实际显示约 8.24 s。

## 5. 本轮修复记录与下一增量边界

- 验收期间发现两个跨回归的问题并修复：一是“未运行”可用性状态也写入了结果签名，导致首次载入示例时误提示“上次运行结果已清除”；现在只在确有可见旧结果被文档变化清掉时显示该提示，稳定重解析不会误伤。二是 200,001 字符边界测试在点击运行前被旧高亮器卡住；现在超过 60,000 字符直接纯文本展示，边界检查可达。修复后 D4 与 D5 都实际重跑通过。
- D4 回归仍保持初始空闲时结果/提示/元数据全部隐藏；载入示例后、尚无旧结果可清除时也不应出现“上次结果已清除”。D5 只在确有可见旧结果被文档变化清掉时显示该提示，并在此时显示空态作为下一步引导、只隐藏结果/元数据。回退并重跑未改动的 D4 脚本与 D5 脚本均通过。
- 高亮阈值 60,000 与运行上限 200,000 是两件事：前者只影响编辑器的语法着色性能，后者是主进程是否接受运行；没有通过降低运行上限来回避输入卡顿。小于阈值的既有高亮与步骤定位保持原行为。
- 运行时探测结果在首次打开运行页/启动检测后缓存，安装缺失的 Python 后当前会话不热更新，需要重启应用；测试覆盖的是缺失时的清晰终态与 JavaScript 独立可用，不是安装向导。
- 输出超限后进程继续运行到结束，因此仍然可能占用 8 秒或写出磁盘/网络；64 KiB 只是显示/回传预览上限，不是进程产生的系统级配额。大型输出、超时和取消都是内存结果，不落盘、不进入讲解上下文、刷新后清空。
- 时间限制是总 8 秒硬超时，不是“8 秒无输出”空闲超时，也不是可配置项；取消与超时只在本轮 Windows 进程树终止机制上实测，Linux/macOS 需后续实现与验证。保留的输出是终止前异步收到的内容，不保证恰好截到最后一字节。
- **尚未开展、留给 D6**：Python 真实执行轨迹（行/变量/输出事件）与现有调试面板接通、区分真实轨迹与模拟；D5 只保证真实运行、边界、取消、超时与结果隔离，不生成任何执行步骤或变量轨迹。全部运行仍以本机可信学习代码为前提，不是恶意代码沙箱。

## 6. 独立复核后的修订（2026-12-19）

复核不只重跑原有验收，还从“用户看到的终态是否说真话、边界是否真的可达”重新检查实现并增加反例。完整评价、证据与未改项见 `docs/v2-day5-audit.md`；本节记录代码与验收清单的变化。

1. **修复：非零退出且输出截断不能再显示成普通警告。** 原来进入截断分支后，无论退出码为何都显示黄色的“运行结束”；现在退出码非零时仍为红色“运行失败 · 输出已截断 · 退出码 N”，只保留此前已收到的输出，提示同时说明执行失败与截断。退出码 0 的截断仍是黄色警告。
2. **修复：在运行时探测期间停止，不能再画出两张空输出卡。** 此时主进程根本没有启动进程；界面现在只显示“已停止运行”和“本地进程尚未启动，没有可显示的输出”，隐藏输出、元数据与空占位。已经开始执行后的取消仍保留真实部分输出，行为不变。
3. **增补验收：** 恰好 200,000 / 100,000 字符应接受；200,001 字符的代码即使带磁盘写入副作用，也必须在启动前拒绝且文件不出现；65,536 / 65,537 与 4 字节 UTF-8 截断边界；非零退出 7 与截断同时发生时保持失败；真实延迟探测时取消不产生假输出。D5 脚本现在启动三个隔离 Electron 实例，最后一个用临时副本伪造三个失联的 Python 入口，只用于命中“尚未 spawn 的取消”，不替换真实运行主路径。
4. **最终实跑：**

```text
[pass] Day 5 run boundaries: Node.js 24.23.0; inclusive limits/nonzero+truncated/UTF-8 boundary/prestart-cancel/empty/oversize/truncated/timeout(kill tree 25180,27600)/cancel/stale-result/3-concurrency/missing-Python preflight; timeout=8297ms cancel=683ms
[pass] Day 3 scoped multi-turn QA: local quick ask, AI context carry, clear resets context, per-step history isolation, late reply after switch/stop/clear/rerender, error recovery, reload; fake requests=12
[pass] Day 4 real execution: Node.js 24.23.0 + Python 3.14.6; stdin/stdout/stderr, exit 0/1/7, syntax failure, unsupported language, editor unchanged
```

Day 1 冒烟与上述 D3、D4、修订后的 D5 均通过。D2 的 `scripts/test-v2-day2.js` 是单轮交互的旧脚本：它仍要求提交后保留输入并只保留一条回答，而 D3 起已交付“提交后清空输入、按步骤保留多轮、切回步骤恢复历史”。该差异属于过期测试语义，不是界面回归；D3 测试已替代这一覆盖，D2 旧脚本未纳入当前回归命令，也未为通过而回改多轮产品行为。其余边界不变：不把 D5 当作安全沙箱，不把缓存运行时检测当作热更新，真实执行轨迹仍留给 D6。
