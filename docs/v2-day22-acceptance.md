# D22 验收记录：按代码结构折叠源码

## 当天增量

分析后的只读源码视图，在函数/类声明的行首增加折叠箭头。折叠只收起该结构的正文，声明行保留真实行号并显示“已折叠 N 行”；不是新增一份简化代码，也不会改写编辑内容。

## 验收结果

```text
node scripts\test-v2-day22.js
[pass] Day 22 source folding: real helper/main structure, body-only collapse with original line numbers and visible counts, explanation step expands hidden target and marks exact line, independent folds, source/edit untouched, line-shifting edit clears stale folds
```

实测覆盖：

- **真实结构**：Python 样例的 `helper`（1–5 行）和 `main`（6–11 行）各自有按钮。折叠 `helper` 只隐藏正文 2/3/4/5 行，声明行 1、后续的 6–13 行仍显示原始逻辑行号。
- **可逆与独立**：箭头 `aria-expanded` 从 true 变 false；两个函数的折叠互不清除。折叠只改变 DOM 行的显示状态，`state.code` 在折叠前后逐字相同。
- **讲解跳转不落空**：先折叠 `helper`，点击其正文第 2–4 行中的讲解步骤；宿主会先展开包含该行的函数，再定位并高亮精确目标行，`state.activeLine` 与目标一致。测试驱动的可见源码定位、调用图定位也统一走这个入口；安全扫描和测试覆盖的“定位到源码行”同样会先展开包含目标的结构。
- **编辑后不错位**：在函数上方插入一行并重新解析后，旧的按行锚定折叠全部清除，没有残留隐藏行，`helper` 的新范围正确变为 2–6，全部 14 个逻辑行可见。
- **只读视图边界**：折叠交互不提交文档修改，不触发 AI，也不改变分析结果。

截图：[v2-day22-code-folding.png](v2-day22-code-folding.png)。两个函数均已折叠，顶部函数快捷条和右侧讲解步骤仍可访问它们的正文。
