# D25 验收：OCR 多图批次与可撤销合并

## 当天增量

“截图识别”现在可以从一次选图或粘贴中接收多张图片，并按添加顺序逐张识别。单张图片失败只标记该张，后续图片继续识别；合并、替换与裁剪修复都可以撤销。

- **批次清单**：每张图有顺序编号、文件名和 `等待识别 / 识别中 / 识别完成 / 识别失败` 状态。点击缩略项只切换到该原图，不丢失其他图的状态。
- **像素与图片一一对应**：裁剪框始终落在当前选中原图的原始像素坐标上。识别请求携带当前批次条目的递增令牌；切换图片后旧裁剪不会套到另一张图上，失败条目的裁剪可用“取消裁剪”恢复整图并重试。
- **逐张串行队列**：点击“添加图片”只把新图追加到队尾；正在识别的图完成或失败后才识别下一张。单张出错不阻断后续；同一张失败重试不重复添加条目。
- **合并有顺序、有边界**：只合并 `done` 的条目，按添加顺序用带文件名和序号的可见分隔行连接；失败或未完成条目不会混入，并明确提示数量。手动修改识别正文后，该条的完成结果随之更新，再合并使用修后文本。
- **可撤销的改动**：合并结果、裁剪结果替换、显式替换当前文本均先保存文本和预览快照，可点击“撤销上次操作”或 Ctrl+Z 逐步恢复。队列中的图片和各自裁剪不会被撤销掉。“撤销”只恢复文本与预览，不会擅自重跑 OCR。
- **过期隔离与内存清理**：关闭批次、重新选图或页面卸载会递增批次/裁剪令牌，稍后才到的旧识别结果被丢弃；不留下旧图片 data URL 或 OCR 队列引用，也不写回源文件。
- **旧能力保留**：单图裁剪（D24）的缩放、滚动后像素映射、边界夹取、取消整图、小选区忽略仍通过回归；整图和裁剪的结果都会进入同一个 OCR 结果文本域，需由用户手动点击才送入编辑器。

## 验收命令与结果（最终实现）

```powershell
node --check src\app.js
node --check scripts\test-v2-day25.js
$env:CODELENS_D25_SCREENSHOT = 'docs/v2-day25-ocr-batch.png'
node scripts\test-v2-day25.js
node scripts\test-v2-day24.js
```

结果：

```text
[evidence] screenshot: docs/v2-day25-ocr-batch.png
[pass] Day 25 multi-image OCR batch: real sequential queue with per-image statuses; one failure does not block others; crop pixels/id follow the selected original image; merge is ordered/separated and excludes failure; merge, crop replacement and explicit replace are undoable; close+reimport drops late old results
[pass] Day 24 OCR image crop: real zoom+scroll then mouse drag maps to exact original pixels; OCR receives only cropped raster from left/right blocks; boundary drags clamp; cancel restores whole original; tiny selection ignored; source bytes unchanged
```

截图：`docs/v2-day25-ocr-batch.png`，展示 A 完成、B 失败、C 完成的三图队列，以及带顺序分隔、明确排除 B 的可编辑合并预览。

## 关键实现位置

- `src/app.js`：OCR 批次状态、串行队列、逐项识别、撤销栈、裁剪事件与旧结果隔离。
- `src/index.html` / `src/styles.css`：“识别队列”工具栏、状态卡片、合并/撤销控件及批次布局。
- `scripts/test-v2-day25.js`：真实文件选择、真实 Tesseract OCR 队列（用不同图像区分像素来源）、失败注入、真实鼠标裁剪、真实按键撤销、关闭/重开隔离检查。

## 已知边界

- 这是本地 OCR 的批次整理能力，不引入云端识别。每批图片及可撤销记录只保存在当前界面会话内；关闭批次或重开窗口后不恢复，也不写盘。
- OCR 文字可能不完美；“识别完成”只表示本地引擎返回了文本，仍需用户在预览文本域核对后再手动写入编辑器。
- 每次只能添加 `image/*` 图片且单张不超过 12MB，超限文件不会入队。批次数量与合并预览没有额外硬编码上限，极大批次仍受本机可用内存约束。
