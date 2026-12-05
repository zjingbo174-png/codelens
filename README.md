# 码镜 CodeLens

> 面向 AI 时代的多语言代码讲解与调试演示桌面应用。  
> 把 AI 生成的代码放进来，它会拆函数、讲参数、讲变量、讲底层库函数，还能像调试器一样用具体例子逐行走一遍。

![概览](docs/screenshots/01-overview.png)

## 为什么做它

AI 写代码越来越快，但「把代码讲明白」仍然很难：函数套函数、变量满天飞、一串库函数调用不知道在干什么。  
码镜 CodeLens 把代码拆成可点击的结构单元，并针对你的水平给出不同深度的讲解；遇到复杂算法，还可以一键进入调试演示，看着左侧源码逐行高亮，右侧变量一步步变化。

## 功能

### 1. 源码导入与语言识别

- 直接粘贴代码，或拖入 / 选择 **代码截图**。
- 光标在源码输入框里时也可以直接 `Ctrl+V` 粘贴截图；从截图工具、浏览器、微信 / QQ、文件管理器复制的图片都可以。
- 自动识别 20+ 种语言：Python、JavaScript、TypeScript、Java、C、C++、C#、Go、Rust、PHP、Ruby、Swift、Kotlin、SQL、HTML、CSS、Shell、JSON、YAML、Lua、Dart、R、Scala、MATLAB、PowerShell。
- 识别不准时可以在顶部语言胶囊里手动指定。
- 截图识别完全在本机完成：内置 Tesseract OCR（英文 + 简体中文语言包），Windows OCR 作为兜底，图片不会上传到任何服务器。

![截图识别](docs/screenshots/05-image.png)

识别结果会进入可编辑的文本框，确认后再放入源码区：

![识别结果](docs/screenshots/06-ocr.png)

### 2. 分级讲解

同一个函数，可以按四种受众重新讲：

| 等级 | 假设 | 讲解方式 |
| --- | --- | --- |
| 🌱 新手 | 完全没写过代码 | 生活类比、少术语、逐行解释 |
| 📘 初学者 | 知道变量和循环 | 讲清每步目的、参数与变量 |
| 🧭 能看懂 | 能读代码，想听懂算法 | 算法思想、复杂度、边界条件 |
| 🚀 大佬 | 资深开发者 | 设计取舍、隐藏 bug、性能与可维护性 |

切换等级后，讲解会按新等级重新生成。讲解页现在只保留两块内容：**整体功能** 和 **执行流程**。执行流程按真实行号逐步展开，参数、变量、调用的库函数都嵌在对应步骤里讲，不再单独罗列，也不再输出复杂度和一句话总结。

### 3. 函数 / 模块详情

点击代码结构里的任意函数、方法或类，会展示：

- **主要功能**：它到底在解决什么问题；
- **参数**：每个参数接收什么、在函数里用来做什么；
- **内部变量**：每个变量保存什么、为什么需要它；
- **调用的底层函数**：语言内置函数 / 标准库 / 第三方库的功能、参数、返回值；
- **执行流程**：按真实行号拆解的关键步骤。

![讲解](docs/screenshots/02-explain.png)

### 4. 调试模式：把代码走一遍

- AI 会设计一个具体输入（也可以自己填例子），然后像调试器一样生成 30+ 个执行步骤。
- 左侧源码同步高亮当前行，并自动滚动跟随。
- 右侧展示当前步骤说明、变量快照、控制台输出、执行时间线。
- 支持播放 / 暂停、上一步 / 下一步、倍速，以及空格 / 左右方向键快捷键。

![调试](docs/screenshots/03-debug.png)

### 5. 离线也能用

没有配置 API Key 时，应用会自动进入 **本地结构分析模式**：

- 本地静态分析出函数、类、参数、变量与调用关系；
- 常见内置库函数有内置词典解释；
- 生成结构化的「参数 / 变量 / 底层函数」讲解；
- 提供逐行结构演示（明确标注为本地演示，不执行真实代码）。

配置 Key 后即可获得 AI 分级讲解、语义补全和带真实数值的调试轨迹。

### 6. 可编辑的源码区

解析后点击「编辑源码」可以继续修改；编辑器保留行号与实时语法高亮，`Tab` 插入 4 个空格，`Ctrl + Enter` 重新解析。

![编辑器](docs/screenshots/07-editor.png)

## 快速开始

### 直接下载（Windows x64 便携版）

从 [Releases · v1.0.0](https://github.com/zjingbo174-png/codelens/releases/tag/v1.0.0) 下载 `CodeLens-v1.0.0-win32-x64.zip`，解压后运行 `CodeLens.exe`。  
本地打包时产物在 `release/CodeLens-win32-x64/`（该目录不提交到仓库）。

也可以双击桌面上的 **「码镜 CodeLens」** 快捷方式。

### 配置模型

打开右上角 ⚙ 设置，填写任意 OpenAI 兼容接口：

- 接口地址：`https://api.deepseek.com/v1`（默认）
- 模型名：`deepseek-chat`
- API Key：以 `sk-` 开头

也支持 `DEEPSEEK_API_KEY` 环境变量自动读取。  
密钥使用系统级加密（Electron `safeStorage`）保存在本机配置目录，不会上传到除模型服务商之外的任何地方。

### 从源码开发

```bash
npm install
npm start
```

### 打包 Windows 应用

```bash
npm run pack
```

产物在 `release/CodeLens-win32-x64/`。

## 使用流程

1. 粘贴代码，或切到「截图识别」上传截图；
2. 确认顶部识别的语言；
3. 点击 **解析并讲解**（或 `Ctrl + Enter`）；
4. 在「概览」点击函数查看参数、变量、底层函数；
5. 在「讲解」切换受众等级，或点 **调试模式**；
6. 在「调试」按空格播放，看源码高亮与变量变化；
7. 可导出讲解为 Markdown。

## 技术实现

- **Electron 45** + 原生 HTML/CSS/JS（无前端构建步骤）
- **静态分析**：按语言做轻量函数 / 类 / 参数 / 变量 / 调用提取，递归匹配花括号与缩进块
- **AI**：主进程统一调用 OpenAI 兼容接口，密钥不出主进程；讲解走 SSE 流式输出
- **调试轨迹**：提示词约束模型输出严格 JSON（真实行号 + 每步变量 + 输出），前端做行号校验与播放器渲染
- **OCR**：Tesseract.js（`eng+chi_sim`，本地语言包）+ 基于词框的行聚类与缩进还原；Windows OCR 兜底
- **代码高亮**：highlight.js；Markdown：marked + DOMPurify
- **安全**：`contextIsolation`、`sandbox`、CSP、无 `nodeIntegration`

```text
main.js               主进程：窗口、配置加密、AI 请求、OCR、文件导出
preload.js            受控 IPC 桥
src/index.html        界面结构
src/styles.css        深色 / 浅色主题与全部样式
src/app.js            交互、状态、播放器
src/lib/languages.js  语言定义与本地识别
src/lib/analyze.js    静态分析
src/lib/builtins.js   内置库函数词典
src/lib/ai.js         提示词、JSON 修复、离线降级
src/lib/markdown.js   Markdown 渲染
ocr-lang/             本地 OCR 语言包（eng + chi_sim）
scripts/ocr.ps1       Windows OCR 兜底
```

## 已知限制

- 截图 OCR 对极小字号、深色主题低对比度、复杂字体仍可能出错；识别结果可编辑，也可用「AI 修复识别错误」。
- 调试演示是基于 AI 的「模拟执行」，不会真的运行你的代码（避免安全风险）；变量值以模型给出为准。
- 本地静态分析是启发式的，极端写法可能漏识别；配置 Key 后 AI 会补全。
- 目前只提供 Windows x64 便携版，未做代码签名，首次运行可能出现 SmartScreen 提示。

## Roadmap

- [ ] 真实沙箱执行（Python / JavaScript）与真实断点
- [ ] 代码差异对比与「AI 改了什么」讲解
- [ ] 多文件项目导入
- [ ] 讲解语音朗读
- [ ] 函数调用关系图

## License

MIT © 2026 zjingbo174-png
