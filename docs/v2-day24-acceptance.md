# D24 验收：截图 OCR 的单图裁剪

## 当天增量

“截图识别”选择或粘贴一张图片后，先显示可缩放/滚动的原因预览，再自动识别整图。用户可在图片上按住拖拽框选一个区域，松开后只把框内原图像素光栅化后送入本地 OCR；工具栏提供放大、缩小和“取消裁剪 · 整图”。

- 裁剪框始终保存在**原图像素坐标**（`x, y, width, height`），不保存屏幕坐标；预览尺寸变化或容器滚动后再框选，由当前 `getBoundingClientRect` 反算回原图像素并限制到图像边界。
- 用离屏 Canvas 按原图坐标 `drawImage(source, x, y, w, h, 0, 0, w, h)` 生成新的 PNG data URL，只把这个裁剪图交给 OCR 通道。原图 `dataUrl`、原图尺寸和原图字节不被改写。
- 越小/越界的拖拽不会产生越界矩形；小于 2×2 原图像素的选区被忽略并提示，不会向 OCR 发送无效大图或清掉上次结果。反向拖拽按 min/max 归一化。
- 松开后立即识别选区；新请求使用递增 token，旧 OCR 晚到会被丢弃，不会覆盖新图片/新选区的状态。取消裁剪会清空选区并从原图重新识别整图。
- 识别结果标题明确显示 `Tesseract/系统 OCR · 裁剪 W × H px` 或 `整图 W × H px`，避免把裁剪结果误解成全图。

## 验收命令与结果（最终实现）

```powershell
node --check src\app.js
node --check scripts\test-v2-day24.js
$env:CODELENS_D24_SCREENSHOT = 'docs/v2-day24-ocr-crop.png'
node scripts\test-v2-day24.js
```

结果：

```text
[evidence] screenshot: docs/v2-day24-ocr-crop.png
[pass] Day 24 OCR image crop: real zoom+scroll then mouse drag maps to exact original pixels; OCR receives only cropped raster from left/right blocks; boundary drags clamp; cancel restores whole original; tiny selection ignored; source bytes unchanged
```

验收方法：在真实 Electron 窗口用 Canvas 生成 720×400 的测试截图（左蓝块是 `sum_even`，右紫块是 `greet`），用 `window.__codelens.setOcrTransport` 注入**仅测试用**的确定性 OCR 解码器：它对实际收到的 data URL 解码并记录宽高、平均色；默认产品路径仍是原有本地 `window.api.ocr`。在真实鼠标拖拽前先点两次真实放大按钮、设置视口 `scrollLeft/Top` 使预览溢出并滚动，随后：

1. 初次 OCR 实际收到原图 720×400、`meta.crop=null`，结果是左右两段全部代码。
2. 放大并滚动后框选左蓝块：由真实 DOM 几何反算期望矩形，断言 `state.ocr.crop`、传给 OCR 的裁剪坐标与 `Math.floor/ceil` 结果逐值相同；解码器实际收到的位图宽高等于裁剪宽高（小于原图），平均色偏蓝，返回的仅是左函数；原图 data URL 字节不变。
3. 再缩小预览，裁剪矩形原图像素坐标不变，只让覆盖层随缩放变化。
4. 拖向图片右下边界之外：真实鼠标坐标被限制，裁剪恰好在原图 `W,H` 截止；解码结果只含右紫块和右函数。
5. 点“取消裁剪 · 整图”：OCR 再次收到 720×400 的原图，结果恢复左右全部代码，裁剪框消失。
6. 原地/退化拖拽：不发送额外 OCR 请求，出现“选区太小”提示，上次结果仍保留。
7. 轨迹截图验证裁剪框、缩放百分比、原图像素信息及裁剪后识别结果均可见。

## 截图

![D24 OCR 单图裁剪](v2-day24-ocr-crop.png)

## 边界与取舍

- 仅做本机确定性的图片裁剪和本地 OCR；不联网，不调用 AI，不把图片上传。
- 裁剪预览用原图 data URL 直接显示；OCR 传输只经 main 的既有 `ocr:recognize`，测试注入不进入生产默认路径。
- 本日只完成单图裁剪；“多图批次、逐张状态、合并/替换撤销”留给 D25，未提前混入本次改动。
- 空选区、太小选区、取消后整图、异步晚到均有明确状态；真实 OCR 模型的语言/准确率不属本日验收，测试验证的是送入 OCR 的位图内容与文本来源对应关系。
