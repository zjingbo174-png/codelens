/* Day 24 acceptance: drag a pixel-exact crop on a zoomed/scrolled screenshot before local OCR. */
'use strict';
const h = require('./test-harness-v2.js');
const { fs, path, os, sleep, assert, closeState } = h;

async function mouseDrag(cdp, a, b) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, button: 'left', buttons: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y, button: 'left', buttons: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 });
}

function expectedCrop(rect, a, b, W, H) {
  const pt = (p) => ({ x: Math.max(0, Math.min(W, (p.x - rect.left) / rect.width * W)), y: Math.max(0, Math.min(H, (p.y - rect.top) / rect.height * H)) });
  const p1 = pt(a), p2 = pt(b);
  const x = Math.max(0, Math.min(W, Math.floor(Math.min(p1.x, p2.x))));
  const y = Math.max(0, Math.min(H, Math.floor(Math.min(p1.y, p2.y))));
  const r = Math.max(0, Math.min(W, Math.ceil(Math.max(p1.x, p2.x))));
  const d = Math.max(0, Math.min(H, Math.ceil(Math.max(p1.y, p2.y))));
  return { x, y, width: r - x, height: d - y };
}

function geometry(cdp) {
  return cdp.evaluate(`(() => { const r=ocrCropStage.getBoundingClientRect(), v=ocrCropViewport.getBoundingClientRect(); return {left:r.left,top:r.top,width:r.width,height:r.height,right:r.right,bottom:r.bottom,vleft:v.left,vtop:v.top,vright:v.right,vbottom:v.bottom,scrollLeft:ocrCropViewport.scrollLeft,scrollTop:ocrCropViewport.scrollTop,zoom:window.__codelens.state.ocr.zoom}; })()`);
}

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d24-user-'));
  let app = null;
  try {
    app = await h.launch(userData);
    const cdp = app.cdp;
    await h.waitFor(async () => await cdp.evaluate(`!!(window.__codelens && window.__codelens.state.ready)`), 15000, 'app ready');

    const W = 720, H = 400;
    const LEFT = 'def sum_even(nums):\n    out = []\n    for n in nums:\n        if n % 2 == 0:\n            out.append(n)\n    return out';
    const RIGHT = 'function greet(name) {\n  const msg = "Hello, " + name;\n  return msg;\n}';
    await cdp.evaluate(`(async () => {
      const W=${W}, H=${H};
      const c=document.createElement('canvas'); c.width=W; c.height=H; const x=c.getContext('2d');
      x.fillStyle='#07111f'; x.fillRect(0,0,W,H);
      const round=(px,py,w,h,r)=>{x.beginPath();x.roundRect(px,py,w,h,r);x.fill();};
      x.fillStyle='#123a56'; round(18,20,334,360,18);
      x.fillStyle='#4a2540'; round(368,20,334,360,18);
      x.font='600 16px Consolas, monospace'; x.textBaseline='top';
      x.fillStyle='#a5f3fc'; const left=${JSON.stringify(LEFT)}.split('\\n'); left.forEach((s,i)=>x.fillText(s,34,42+i*29));
      x.fillStyle='#fbcfe8'; const right=${JSON.stringify(RIGHT)}.split('\\n'); right.forEach((s,i)=>x.fillText(s,386,42+i*29));
      x.font='12px Consolas, monospace'; x.fillStyle='#7dd3fc'; x.fillText('LEFT CROP TARGET',34,342);
      x.fillStyle='#f9a8d4'; x.fillText('RIGHT CROP TARGET',386,342);
      window.__d24 = {image:c.toDataURL('image/png'), requests:[]};
      window.__d24.decode=async(dataUrl)=>{ const img=new Image(); await new Promise((res,rej)=>{img.onload=res;img.onerror=()=>rej(new Error('decode'));img.src=dataUrl;}); const c=document.createElement('canvas'); c.width=img.naturalWidth;c.height=img.naturalHeight; const g=c.getContext('2d'); g.drawImage(img,0,0); const d=g.getImageData(0,0,c.width,c.height).data; let r=0,b=0,n=0; for(let i=0;i<d.length;i+=4*31){r+=d[i];b+=d[i+2];n++;} return {w:c.width,h:c.height,r:r/n,b:b/n}; };
      window.__codelens.setOcrTransport(async (dataUrl, meta) => {
        const info=await window.__d24.decode(dataUrl);
        const rec={w:info.w,h:info.h,r:info.r,b:info.b, meta:meta?JSON.parse(JSON.stringify(meta)):null}; window.__d24.requests.push(rec);
        if(info.w===W && info.h===H) return {code:${JSON.stringify(LEFT + '\n\n' + RIGHT)},engine:'tesseract'};
        return {code:info.b>info.r?${JSON.stringify(LEFT)}:${JSON.stringify(RIGHT)},engine:'tesseract'};
      });
      return true;
    })()`);

    // Load one source image; first OCR is explicitly the whole original.
    const fullText = await cdp.evaluate(`window.__codelens.testImage(window.__d24.image)`);
    await h.waitFor(async () => await cdp.evaluate(`window.__d24.requests.length === 1 && !window.__codelens.state.ocr.busy`), 5000, 'whole-image OCR');
    assert(fullText === LEFT + '\n\n' + RIGHT, 'initial full-image OCR should return the whole code');
    let recs = await cdp.evaluate(`window.__d24.requests`);
    assert(recs[0].w === W && recs[0].h === H && recs[0].meta.crop === null && recs[0].meta.regionLabel === '整图 720 × 400 px', 'first OCR should send the untouched whole image');
    let s = await cdp.evaluate(`({crop:window.__codelens.state.ocr.crop, iw:window.__codelens.state.ocr.image.width, ih:window.__codelens.state.ocr.image.height, same:window.__codelens.state.ocr.image.dataUrl===window.__d24.image, src:ocrCropImage.src===window.__d24.image, badge:ocrBadge.textContent, panel:!ocrCropPanel.hidden, drop:dropZone.hidden, result:!ocrResult.hidden})`);
    assert(s.crop === null && s.iw === W && s.ih === H && s.same && s.src && s.panel && s.drop && s.result && s.badge.includes('整图 720 × 400 px'), 'preview should show original unchanged with no crop and a full-image result');

    // Zoom in twice, then scroll; the mouse mapping must still be based on actual rendered stage geometry.
    // The starting fit depends on pane width; click the real zoom button until the stage is clearly larger than fit.
    for (let i = 0; i < 6; i++) {
      const beforeZoom = await geometry(cdp);
      if (beforeZoom.width > W * 1.5 && beforeZoom.height > H * 1.5) break;
      await cdp.evaluate(`btnOcrZoomIn.click()`);
    }
    let zoomAfter = await cdp.evaluate(`window.__codelens.state.ocr.zoom`);
    assert(zoomAfter > 1.4, 'zoom in should enlarge the preview beyond 100%: ' + zoomAfter);
    await cdp.evaluate(`ocrCropViewport.scrollLeft = 150; ocrCropViewport.scrollTop = 105;`);
    await sleep(80);
    let g = await geometry(cdp);
    assert(Math.abs(g.scrollLeft - 150) < 2 && Math.abs(g.scrollTop - 105) < 2 && g.width > W * 1.5, 'zoomed preview should really be scrolled: ' + JSON.stringify(g));
    // Choose a region inside the left block that is visible in the scrolled viewport.
    const pA = { x: Math.round(g.left + g.width * (120 / W)), y: Math.round(g.top + g.height * (85 / H)) };
    const pB = { x: Math.round(g.left + g.width * (270 / W)), y: Math.round(g.top + g.height * (230 / H)) };
    assert(pA.x >= g.vleft + 1 && pB.x <= g.vright - 1 && pA.y >= g.vtop + 1 && pB.y <= g.vbottom - 1, 'chosen drag points should be visible after scroll');
    g = await geometry(cdp);
    const exp1 = expectedCrop(g, pA, pB, W, H);
    await mouseDrag(cdp, pA, pB);
    await h.waitFor(async () => await cdp.evaluate(`window.__d24.requests.length === 2 && !window.__codelens.state.ocr.busy`), 5000, 'cropped OCR after drag');
    recs = await cdp.evaluate(`window.__d24.requests`);
    const crop1 = recs[1].meta.crop;
    assert(JSON.stringify(crop1) === JSON.stringify(exp1), 'stored image-pixel crop should match inverse mapping of zoomed+scrolled stage: ' + JSON.stringify({ crop1, exp1 }));
    assert(recs[1].w === crop1.width && recs[1].h === crop1.height && recs[1].w < W && recs[1].h < H, 'OCR must receive only the cropped raster, not the full image');
    assert(recs[1].r < recs[1].b && recs[1].b - recs[1].r > 10, 'crop pixels should come from the blue left block: ' + JSON.stringify(recs[1]));
    s = await cdp.evaluate(`({crop:window.__codelens.state.ocr.crop,text:ocrText.value,badge:ocrBadge.textContent,box:!ocrCropBox.hidden,same:window.__codelens.state.ocr.image.dataUrl===window.__d24.image})`);
    assert(JSON.stringify(s.crop) === JSON.stringify(exp1) && s.text === LEFT && s.box && s.same, 'UI should show cropped result and leave original bytes untouched');
    assert(s.badge.includes(`裁剪 ${exp1.width} × ${exp1.height} px`), 'badge should make clear which pixel crop produced the text: ' + s.badge);

    // The crop stays anchored in image pixels when preview zoom changes again.
    await cdp.evaluate(`btnOcrZoomOut.click()`);
    let z = await cdp.evaluate(`({zoom:window.__codelens.state.ocr.zoom,crop:window.__codelens.state.ocr.crop,left:parseFloat(ocrCropBox.style.left),width:parseFloat(ocrCropBox.style.width)})`);
    assert(JSON.stringify(z.crop) === JSON.stringify(exp1) && Math.abs(z.width - exp1.width * z.zoom) < 0.001 && Math.abs(z.left - exp1.x * z.zoom) < 0.001, 'crop must persist in image pixels and only its overlay scales');

    // Restore fit-ish zoom for boundary and cancel tests.
    await cdp.evaluate(`btnOcrZoomOut.click(); btnOcrZoomOut.click(); ocrCropViewport.scrollLeft=0; ocrCropViewport.scrollTop=0;`);
    await sleep(70);
    g = await geometry(cdp);
    assert(g.width <= g.vright - g.vleft + 1 && g.height <= g.vbottom - g.vtop + 1, 'fit-ish zoom should make the whole stage visible for boundary drag');
    // Drag toward far beyond the right/bottom edges: coordinates must clamp to exactly W,H.
    const bA = { x: Math.round(g.left + g.width * (0.78)), y: Math.round(g.top + g.height * (0.72)) };
    const bB = { x: g.right + 70, y: g.bottom + 60 };
    g = await geometry(cdp);
    const expB = expectedCrop(g, bA, bB, W, H);
    await mouseDrag(cdp, bA, bB);
    await h.waitFor(async () => await cdp.evaluate(`window.__d24.requests.length === 3 && !window.__codelens.state.ocr.busy`), 5000, 'boundary-cropped OCR');
    recs = await cdp.evaluate(`window.__d24.requests`);
    const cropB = recs[2].meta.crop;
    assert(JSON.stringify(cropB) === JSON.stringify(expB) && cropB.x + cropB.width === W && cropB.y + cropB.height === H, 'out-of-bounds drag must clamp to the original right/bottom image edges');
    assert(recs[2].w === cropB.width && recs[2].w < W && recs[2].r > recs[2].b, 'boundary crop should contain only right-block pixels');
    assert(await cdp.evaluate(`ocrText.value`) === RIGHT, 'right-block crop should yield right code only');

    // Cancel crop returns to the whole original bytes, not a previously cropped raster.
    await cdp.evaluate(`btnOcrCropClear.click()`);
    await h.waitFor(async () => await cdp.evaluate(`window.__d24.requests.length === 4 && !window.__codelens.state.ocr.busy`), 5000, 'cancel crop full OCR');
    recs = await cdp.evaluate(`window.__d24.requests`);
    s = await cdp.evaluate(`({crop:window.__codelens.state.ocr.crop,text:ocrText.value,box:ocrCropBox.hidden,badge:ocrBadge.textContent})`);
    assert(recs[3].w === W && recs[3].h === H && recs[3].meta.crop === null && s.crop === null && s.box && s.text === LEFT + '\n\n' + RIGHT && s.badge.includes('整图 720 × 400 px'), 'cancel crop must restore full-image rendering and OCR');

    // Degenerate/tiny drag: ignore safely, keep old result, never issue an out-of-bounds request.
    g = await geometry(cdp);
    const tiny = { x: Math.round(g.left + g.width * 0.25), y: Math.round(g.top + g.height * 0.25) };
    await mouseDrag(cdp, tiny, tiny);
    await sleep(150);
    s = await cdp.evaluate(`({n:window.__d24.requests.length,crop:window.__codelens.state.ocr.crop,busy:window.__codelens.state.ocr.busy,toast:Array.from(document.querySelectorAll('.toast')).map(t=>t.textContent).join('|'),text:ocrText.value,result:!ocrResult.hidden})`);
    assert(s.n === 4 && s.crop === null && !s.busy && s.toast.includes('选区太小') && s.text === LEFT + '\n\n' + RIGHT && s.result, 'zero/tiny selection should be ignored with a warning, not sent to OCR or erase the result');

    assert(app.consoleErrors.length === 0 && app.errors.length === 0, 'no renderer errors');
    if (process.env.CODELENS_D24_SCREENSHOT) {
      // Make a clean selected-left-block screenshot with the deterministic crop result visible.
      g = await geometry(cdp);
      const a = { x: Math.round(g.left + g.width * (24 / W)), y: Math.round(g.top + g.height * (26 / H)) };
      const b = { x: Math.round(g.left + g.width * (346 / W)), y: Math.round(g.top + g.height * (374 / H)) };
      await mouseDrag(cdp, a, b);
      await h.waitFor(async () => await cdp.evaluate(`window.__d24.requests.length === 5 && !window.__codelens.state.ocr.busy && !ocrResult.hidden`), 5000, 'screenshot crop');
      await sleep(2700);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.resolve(h.root, process.env.CODELENS_D24_SCREENSHOT), Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + path.resolve(h.root, process.env.CODELENS_D24_SCREENSHOT));
    }
    console.log('[pass] Day 24 OCR image crop: real zoom+scroll then mouse drag maps to exact original pixels; OCR receives only cropped raster from left/right blocks; boundary drags clamp; cancel restores whole original; tiny selection ignored; source bytes unchanged');
  } catch (err) {
    console.error('[FAIL]', err.stack || err.message);
    process.exitCode = 1;
  } finally {
    await closeState(app);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
})();
