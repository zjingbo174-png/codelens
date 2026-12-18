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
