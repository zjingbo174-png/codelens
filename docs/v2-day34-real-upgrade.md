# D34 真实在线升级与数据保留验收

> 本记录对应公开稳定版 `v2.0.1`（Windows x64，未签名安装器）。受控假源测试不能替代真实发布源验证；这里只记录实际发生的在线升级。

## 起点与产物

- 旧版：从 GitHub 公开预发布 `v2.0.0-rc.1` 下载并静默安装的 `CodeLens-Setup-2.0.0.exe`，安装后 `CodeLens.exe` 的 ProductVersion 为 `2.0.0`。为使确认后的安装调用以静默方式执行，RC 在发布候选冻结后补过安装调用参数，因此重新上传了同版本候选资产；本次实际下载的安装器 SHA-256 为 `0a458f9ac87b70438bbc1d3488cfa3b5a33df1ab4405d274e0275a5c6b463cc3`。
- 新版：`v2.0.1` 正式版资产 `CodeLens-Setup-2.0.1.exe`，SHA-256 `db4adec5469a485054856c3ddd8a28aeb2a3419accc2b1b35e8a3efe946fe1c1`。
- 同一构建产出的便携 ZIP：`CodeLens-v2.0.1-win32-x64.zip`，SHA-256 `32287388137d02f6e9e01c353971ac7f77c320df9931a219b6980415cd1cc6e7`。
- 证据脚本：`scripts/test-v2-day34-real-upgrade.js`；使用公开真实的 `api.github.com/repos/zjingbo174-png/codelens/releases/latest`、真实安装器下载和真实的 NSIS 安装，不用假更新源或假安装。

## 隔离方式与个人配置

自动化只操作临时安装夹具 `%TEMP%\codelens-d34-upgrade-source`。Electron 在 Windows 上通过系统已知文件夹而不是 `APPDATA` 环境变量解析用户数据路径，所以首次隔离尝试把 D34 种子写入了这台电脑真实的 `%APPDATA%\CodeLens`。发现后立即停止夹具，移除了本次生成的 `library.json`、`editor-prefs.json` 等测试文件，并用原配置中保存的加密默认服务条目重建了原 v1.x 配置字段（加密 API Key 未丢失、未解密、未上传）。此后真实在线测试通过提前原子移走真实 `%APPDATA%\CodeLens`、让 NSIS 启动的新版本在同机新建测试配置、测试结束再恢复真实目录来完成，绝不把测试种子留在真实用户配置中。

## 实际在线执行结果

证据脚本：`scripts/test-v2-day34-real-upgrade.js`；通过 `gh auth token` 提供只发送到官方更新接口的授权头，以绕开共享出口未登录 GitHub API 的限流。该令牌不进入安装包、日志或测试配置。完整运行结果：

1. 旧安装报告 `version=2.0.0`。通过设置界面和本机测试夹具预置偏好与知识库数据，写入的是隔离目录。
2. 点击「检查更新」后，应用经本机代理访问官方 `releases/latest`，发现 `v2.0.1`。从同一发布中只选中了安装器 `CodeLens-Setup-2.0.1.exe`（137,144,369 字节，SHA-256 `db4adec...fe1c1`），没有把 ZIP 或校验文件当安装包。
3. 真实下载完成且 SHA-256 验签成功，界面进入可确认状态；截图见 `docs/v2-day34-upgrade-ready.png`。
4. 第一次点击只展开二次确认；确认前磁盘版本仍为 `2.0.0`。点击最终确认后旧进程退出（Windows 退出码 `4294967295`），真实 NSIS 静默安装完成，安装目录中的 `CodeLens.exe` 的 ProductVersion/FileVersion 变为 `2.0.1`。

## 自动重开：如实记录的边界

本次最终运行检测到安装后约 30 秒内没有出现带原调试端口的新主进程（日志中的 `automatic relaunch=false`）。静默 `/S` 安装没有在本机重开 GUI，因此脚本按用户正常会做的动作手工启动**同一个已升级的安装文件**，继续检查。升级本身成功；**「确认后由安装器自动重开」未得到真实验证，是本版的已知限制**。应用下次发布若要提供自动重开，应另行实现和验证，不能把本次记录表述为自动重开已通过。

## 升级后数据保留

从手工重新打开的 `v2.0.1` 应用读取隔离配置并断言全部通过：

- 编辑器偏好：`fontSize=17.5`、`wrap=true`。
- 讲解偏好：自定义要求 `D34 更新保留测试`，`examples=true`、`keypoints=true`、`plain=true`、`brief=false`。
- 参考费用单价：输入 `3`、输出 `9`（元/百万 token）。
- 模型预设：`D34 升级保留预设`，模型 `keep-model-d34`，接口 `http://127.0.0.1:9/v1`。
- 代码片段：标题 `D34 升级保留片段`，正文与标签完整保留。
- 讲解历史：标题 `def keep_history():`、完整代码、两行中文讲解正文保留；持久化 API 会生成自己的记录 ID，因此断言按标题、源码和完整讲解核对。

升级后界面见 `docs/v2-day34-upgraded.png`。测试完成已停止夹具、删除测试配置并移回真实用户目录；恢复后的真实配置仍指向 `https://api.deepseek.com/v1`、模型 `deepseek-chat`，原 `v1:` 加密密钥未改动。

## 验证结论

真实官方源发现新版本、官方 EXE 选择、真实下载/验签、二次确认、NSIS 静默覆盖安装到 `2.0.1`，以及同机数据保留，均有实际执行证据。自动重开 GUI 不成立，需用户手动打开应用；不把这一项计为已通过。
