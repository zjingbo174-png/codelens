# D23 验收：多行选择编辑（复制 / 缩进 / 反缩进）

## 当天增量

编辑器新增选区操作条，显示当前选区覆盖的逻辑行数与字符数，并提供“复制选区”“缩进”“反缩进”。输入框继续使用真实原生多行 `textarea`：鼠标拖动、键盘 `Shift+↓/↑`、`Home/End` 等都是浏览器自身的连续选择；选区操作只处理选中的整行，不把独立行号栏写进内容。

- 复制走 Electron 剪贴板 IPC，复制的是编辑器中选中的原始文本，保留前导空格、相对缩进和换行，不带行号。失败时有明确提示。
- 缩进：按钮、`Ctrl+]`。选中多行时每行增加 4 个空格；无选区时只在光标处插入 4 个空格。反缩进：按钮、`Shift+Tab`、`Ctrl+[`，每个选中行至多移除一个缩进单位（最多 4 个空格或一个 Tab），不改变未选中行。
- 操作沿用浏览器原生撤销栈，`Ctrl+Z` 可撤销；普通只读代码区仍只用于阅读，选区工具只在“编辑源码”视图中出现。普通单击讲解步骤/行仍定位对应逻辑行。

## 验收命令与结果（最终实现）

```powershell
node --check main.js
node --check preload.js
node --check src\app.js
$env:CODELENS_D23_SCREENSHOT = 'docs/v2-day23-selection-edit.png'
node scripts\test-v2-day23.js
```

结果：

```text
[evidence] screenshot: docs/v2-day23-selection-edit.png
[pass] Day 23 multi-line selection: real Shift+Down and mouse drag select the identical range; clipboard equals raw selected source with newlines and no gutter; indent/outdent via buttons, Shift+Tab and Ctrl+] touch only selected lines and preserve selection; ordinary source click still locates explanation
```

本日测试覆盖：

1. 在真实 `textarea` 从第 3 行行首按两次 `Shift+↓`，原生选区恰好覆盖第 3、4 行及换行；再用 CDP 真实鼠标从同一行首拖到下一行行首，两种方式得到同一 `selectionStart/End` 与文本。工具条显示“已选 2 行 · 34 个字符（不含行号）”。
2. 点击“复制选区”后通过 Windows 剪贴板读取实际内容，与原源码 `CODE.slice(...)` 逐字节相同：两行、相对缩进与末尾换行都在，没有 `3 `/行号栏；未选中时复制按钮禁用。
3. 点击“缩进”仅第 3、4 行各加 4 空格；其他行（含函数外 `print(...)` 与注释占位）逐字符不变，选区仍覆盖同样两行。
4. 真实 `Shift+Tab` 反缩进恢复原代码；按钮反缩进只移除选中行的 4 个前导空格；`Ctrl+]` 对当前缩进后的选区重新缩进恢复原代码。
5. 重新解析后在只读视图用真实鼠标单击第 4 行，仍激活第 4 行并定位到相应讲解。
6. `D21` 编辑器查找/换行/字号重启回归与 `D22` 源码折叠/讲解跳转回归在本次改动后均重新通过。测试没有 AI 调用，不联网；仅进行本地确定性的文本编辑与系统剪贴板验证。

## 截图

![D23 多行选择编辑](v2-day23-selection-edit.png)

左侧选区高亮覆盖 `for` 与其循环体两行，工具条显示选区统计与操作；右侧保留该代码的讲解步骤，复制成功的提示注明已复制 2 行 34 个字符且不含行号。

## 边界与取舍

- 选区以逻辑行块计算；若选区在下一行第 0 列结束，不会把下一行误算成选中行。混合缩进的无关行保持原状。
- 缩进/反缩进通过原生编辑命令替换选中的整行块，再恢复/平移选区端点；不使用整段 `value =` 重写，因此可撤销，也不会改动块外内容。
- 复制是用户显式点击/快捷键触发的一次性本地动作，不自动读取或上传剪贴板；复制失败有错误提示。
- 本次不扩成代码格式化、自动缩进语言服务或完整多光标编辑器；跨平台快捷键使用 Ctrl 为主，Windows 桌面为验收环境。
