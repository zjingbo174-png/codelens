# v2.0.2 修复候选：更新后自动重开与 SemVer 优先级

日期：2026-12-19  
基线：`33fc68a`（v2.0.1 发布提交与完整 D1–D32 验收）  
候选版本：`2.0.2`，**仅本地打包与安装验证，没有发布到 GitHub Releases**。

## 本次审计发现的真实问题

### 1. 静默安装后应用没有自动重新打开

更新流程第二次确认后，渲染进程调用 `window.api.installUpdate()`；主进程实际执行的是：

```js
spawn(updateState.filePath, ['/S'], { detached: true, windowsHide: true })
```

`/S` 是 NSIS 静默参数，但 electron-builder 的 assisted installer 只有在静默且 `--force-run` 时才会设置自动运行标记。实际结果因此是：安装器静默覆盖成功、旧进程退出，但新 GUI 没有启动，界面先前承诺的“安装并重新启动”没有兑现。D34 真实升级记录里不得不再次手动打开应用，就是该缺陷的现场证据。

**修复：** 将更新安装参数集中到 `src/lib/semver.js` 的 `installerArgs()`，正式返回 `['/S', '--force-run']`，主进程使用该返回值。没有用应用自己的 `app.relaunch()` 假装完成升级，也没有在安装器运行期间提前启动旧版本抢占文件。

**真实验证：** `scripts/test-v2-day35-real-relaunch.js` 在隔离的本机用户目录里，用一个本地受控更新源提供真实的 `CodeLens-Setup-2.0.3.exe`（独立标记版本，仅测试）和 SHA-256。已安装的修复候选 `2.0.2` 通过生产更新路径完成：两次明确确认 → 关闭旧进程 → 经校验启动 NSIS 真实安装器 → 静默覆盖为新版本 → **自动重新打开一个新 GUI 进程**。第一轮记录旧 PID `23636` 退出、新 PID `28084` 存活；复验并截图时旧 PID `20348` 退出、新 PID `29440` 存活。D30 的真实安装测试开关和 D35 真实验证脚本只用于本地验收；常规用户更新仍按两次确认运行。

复验证据：`docs/v2-day35-relaunch-confirm.png`（v2.0.2 设置面板显示已校验的待安装更新以及二次确认）。

### 2. 预发布版与稳定版被误判为相等

旧比较逻辑先删除 `-rc.1` 这类后缀，再比较数字，因此 `compareSemver('2.0.1', '2.0.1-rc.1')` 返回 `0`，一个 RC 用户会被错误告知“已是最新”，看不到同版本基础的正式稳定版。版本校验正则还使用宽泛的 `.*`，会接收非 SemVer 字符串。

**修复：** 新增纯函数模块 `src/lib/semver.js`：严格解析 `MAJOR.MINOR.PATCH[-prerelease][+build]`；数字标识比较数值，字母数字标识按 ASCII 字典序比较，预发布低于同核心的正式版；build metadata 不参与优先级；更新版本字段只接受可解析的版本。主进程更新检查复用该模块，不再保留两套算法。`scripts/test-v2-day35-update-fix.js` 覆盖 RC 与正式版的先后、不同数字标识、字母标识、build metadata、非法版本和真实安装参数。

## 验证结果

| 验证 | 结果 |
|---|---|
| 未修改的 `33fc68a` 上顺序运行 D1–D32，共 32 个验收脚本 | **32/32 通过**（完整回归基线日志；不是修复候选上的重跑） |
| 修复候选：`node scripts/test-v2-day35-update-fix.js` | 通过：SemVer 优先级、非法版本拒绝、安装参数 `/S --force-run`、主进程接线与版本一致性 |
| 修复候选：更新后的 `node scripts/test-v2-day30.js` | 通过：显式检查、超时/格式错误/不可信主机、SHA-256 校验清理、非阻塞下载、脏代码保护、双重确认、不静默重启 |
| 修复候选：打包安装器真实静默重装 | **自动重开通过**，旧进程退出、新 GUI 进程存在；隔离安装夹具与打包候选的修复一致 |
| 修复候选打包内容 | `npm run dist:installer` 成功；产物内主进程包含修复后的安装参数；候选版本为 `2.0.2` |

打包产物（本地）：`release-installer/CodeLens-Setup-2.0.2.exe`，137,145,993 字节，SHA-256：

```text
1c6dc7c0ba6f0af72a48c115ab7e1547ffbf1382f773a90b34b4cdea547bd357
```

候选的 `test-v2-day35-real-relaunch.js` 使用真实 `%APPDATA%\CodeLens` 的隔离备份/恢复包装；测试后已核对真实配置仍在（模型 `deepseek-chat`、接口 `https://api.deepseek.com/v1`、加密密钥），临时用户数据、备份和测试进程均清理。安装在 `%TEMP%\codelens-d34-upgrade-source` 的夹具、快捷方式和注册表项是验收夹具，不应被当作正式安装。

## 边界与发布状态

- 修复候选没有商业代码签名；本地测试源只监听回环地址，SHA-256 来自测试侧独立计算的受控资产。
- 没有在 GitHub 创建 v2.0.2 tag / Release，也没有修改 Latest 指向；稳定公开下载仍是 v2.0.1。升级本机与推送修复源代码不等于发布公开安装包；正式发布仍需单独确认。
- 不宣称已经验证跨大版本、降级或“跳过所有 SmartScreen 提示”。此次修复针对已复现的自动重开失败与版本优先级错误，不对未复现的问题做泛化保证。
- D34 是历史 v2.0.0→v2.0.1 证据，保留其“需要手动重开”的原始结论；其脚本期望旧夹具版本，故不作为候选版本的回归重跑脚本。

## 本机安装与用户数据

- 已清理验收遗留的临时夹具目录 `%TEMP%\codelens-d34-upgrade-source`、其中生成的快捷方式和指向该夹具的卸载/安装位置登记。没有删除用户项目或真实数据。
- 修复安装器已用标准静默参数安装到当前用户的正式目录 `%LOCALAPPDATA%\Programs\CodeLens`；安装器退出码 0，`CodeLens.exe` 的 ProductVersion/FileVersion 均为 `2.0.2`，桌面与开始菜单的 `CodeLens` 快捷方式指向该正式目录。旧的 `码镜 CodeLens` 快捷方式仍指向原项目发布目录，未被改动。
- 真实资料目录 `%APPDATA%\CodeLens` 经过多次隔离备份/恢复；最终只保留原 `config.json` 的配置字段（DeepSeek 地址、`deepseek-chat`、原加密凭据串、`keySource=auto`、`keyCleared=false`、`firstRunDone=true`），没有测试用讲解偏好、片段、历史或日志。已关闭所有测试/应用进程。真实加密凭据在受控 Electron `safeStorage` 检查中未能在当前 Windows 用户下解密（原值可能是其他机器/凭据上下文生成），因此这里只确认原密文字符串已原样保留，不宣称当前可自动调用 DeepSeek；如需使用在线 AI，可能需要在设置里重新输入 API Key。最终交付时保持应用关闭，以避免候选启动时对不可解密凭据进行重写。
