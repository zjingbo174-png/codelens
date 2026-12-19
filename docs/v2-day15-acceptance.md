# Day 15 验收记录：本地代码片段最小闭环

日期：2026-12-19　分支：`v2/day13`　标签：`v2-day15`

## 当天唯一增量

在 D14 的知识库里增加“代码片段”：保存当前真实选区（或全文），从片段列表手动插入或替换到编辑器。仍是无账号、无云端、无 AI 依赖的本地能力。

## 用户能得到什么

- **保存真实选区**：左侧编辑器选中了一段代码时，片段正文就是该选区原文，包含前导缩进、空行和标点。保存不会清空选区，也不会重写编辑器。没有选区时保存当前编辑器完整原文。
- **空状态与校验**：首次进入给空态；标题为空/全空白时提示“请先给片段起个标题”；正文只有空白时提示“当前没有可保存的代码”；标题超过 120 字符、正文超过 500,000 字符由主进程拒绝，不新增记录。
- **手动插入**：有选区时追加到选区之后，不覆盖原选区，并恢复原选区文字与起止范围；无编辑选区时插入到光标处。插入不改当前语言。
- **手动替换**：有选区时只覆盖选区，其余代码与语言不变；无选区（或光标折叠）时替换全文；只在这种情况下把编辑器语言恢复为片段保存时的语言，且只改当前编辑器偏好和本地偏好，不写项目文件。
- **可撤销**：全文替换后按真实 `Ctrl+Z`，同时恢复替换前的代码与语言。不把撤销说成历史记录删除。
- **安全展示与存储**：片段标题和代码用文本节点渲染。标题/代码看起来像 `<img onerror>` / `<script>` 时只按字面显示，不创建标签、不执行脚本。数据写入 Electron userData 的 `library.json` 的 `snippets` 数组，不覆盖原 `histories`。

## 操作路径

1. 打开「知识库」页。上方是「代码片段」，下方仍是 D14 的「讲解历史」。
2. 在左侧编辑器选中代码（或用折叠光标/不选区保存全文），填写片段标题，点「保存为片段」。
3. 每个片段卡片有两个明确动作：
   - **插入到编辑器**：追加到光标/选区之后，不覆盖已有代码。
   - **替换编辑器**：有选区替换选区；无选区替换全文并恢复片段语言。按钮是手动触发，不会自动插入。
4. 顶部实时提示当前保存来源（选区字符数或完整代码字符数）。保存成功清空标题输入，编辑器文本与选区不变。

## 数据与兼容

- 存储沿用 `userData/library.json`，与讲解历史同一容器：
  - `snippets[]` 字段：`id, title, code, lang, tags, pinned, pinnedAt, createdAt, updatedAt`。
  - D15 只创建/读取片段；`tags[]` 和置顶字段已为主进程后续整理保留，本日界面未开放标签/置顶/删除。
- `main.js` 新增并验证：
  - `librarySnippetList()`：读取、校验、去重、排序，返回 `{ ok, snippets, warnings }`；读取失败有明确 `error`。
  - `librarySnippetSave({ title, code, lang })`：主进程再次校验，保留原文空白；新片段分配独立 ID 并写盘；库损坏被隔离前不盲目覆盖。
- `preload.js` 暴露最小桥：`librarySnippetList`、`librarySnippetSave`。
- 渲染层：
  - `src/app.js`：`captureSnippetSource()`、`applySnippet()`、`setEditorLanguagePreference()`；`showEditor` 增加保留 textarea 文本状态的内部路径，避免打开编辑视图时重置选区。
  - `src/v2-snippets.js`：独立知识库片段 UI，进入知识库时读取；不自动调用 AI、不自动插入。
  - `src/v2-library.js`：知识库标题/文案补上片段说明，历史逻辑不动。
  - `src/index.html`、`src/styles.css`：加载脚本及样式。
- 新增脚本：`scripts/test-v2-day15.js`。

## 实跑证据

环境：Windows，Electron 项目内运行时，`CODELENS_DISABLE_AI=1` 真实启动；每个测试用独立临时 userData，关闭进程后重启。

```
node scripts\test-v2-day15.js
```

通过的主路径：

1. 知识库首次进入显示空片段状态，不碰编辑器。
2. 保存全文与真实 textarea 原文逐字符相等；保存后编辑器内容、选区与语言不变。
3. 真实选中 `        s += n`（含 8 个前导空格，14 字符），保存后片段正文严格等于该子串；保存后 textarea 的 value 与 selectionStart/End 均不变。
4. 保存 JavaScript 片段，确认与 Python 片段并存，原有 D15 种子讲解历史未丢失。
5. 空标题、全空白正文、超长标题由 UI/API 明确拒绝，片段数不增加。
6. 关闭真实应用进程并重启，三个片段恢复标题、正文、ID、语言；不使用 AI。
7. 真正有选区时点「插入」：结果为“原代码 + 插到选区之后”，原选区起止范围恢复不变。
8. 折叠光标时插入：正文插入到光标，光标移动到插入内容之后。
9. 替换当前选区：只替换该范围，周围代码保持，语言保持。
10. 无选区替换全文：JavaScript 片段替换 Python 文档并恢复语言为 JavaScript；发送真实 `Ctrl+Z` 后同时恢复原 Python 代码与 Python 语言。
11. 用带 `<img onerror=...>` 的标题与 `<script>...` 的正文存档并刷新：卡片以字面文本显示，未创建 img/script、未执行脚本。

最终输出（本地）：

```
[pass] Day 15 local snippet library: exact selection/full save; validation; real restart persistence;
additive selection/ caret insert; partial/full replace with language restore; real Ctrl+Z undo restores
text + language; safe text rendering; history preserved
```

截图：`docs/v2-day15-snippets.png`（左侧真实选区高亮；右侧显示选区来源、标题输入、三张片段卡片和手动插入/替换按钮）。

## 回归

同一天收尾后重跑：

- `node scripts\test-v2-day14.js`：通过（历史管理/坏数据隔离/重启仍正常）。
- `node scripts\test-v2-day13.js`：通过（自动保存/载入/重启离线仍正常）。
- `node scripts\test-v2-day5.js`：通过（编辑器与本地运行边界仍正常）。

## 明确的边界

- 本日不做标签、片段搜索、置顶、删除（D16）；空标题/超长由当前校验挡住，损坏片段/整库损坏后的片段隔离在 D16 继续补强。
- “插入”定义为不覆盖原文的追加语义；“替换”才是覆盖。两个按钮文案和卡片提示明确区分。
- 不存在项目文件写入功能；替换只作用于当前打开的单文件草稿和语言偏好。没有任何跨项目自动改写。
- 校验只针对主进程返回的最终文本；不执行片段中的代码。

