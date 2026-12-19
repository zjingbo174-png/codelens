/* Day 25 acceptance: sequential multi-image OCR, per-image failure, undoable merge/replace, stale isolation. */
'use strict';
const h = require('./test-harness-v2.js');
const { fs, path, os, sleep, assert } = h;

async function mouseDrag(cdp, a, b) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y, button: 'none', buttons: 0 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, button: 'left', buttons: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y, button: 'left', buttons: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 });
}

(async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'codelens-d25-user-'));
  let app = null;
  try {
    app = await h.launch(userData);
    const cdp = app.cdp;
    await h.waitFor(async () => await cdp.evaluate(`!!(window.__codelens && window.__codelens.state.ready)`), 15000, 'app ready');
    const A_TEXT = 'def add(a, b):\n    return a + b';
    const C_TEXT = 'def total(items):\n    return sum(items)';
    await cdp.evaluate(`(async () => {
      const make = (bg, accent, label, lines) => {
        const c=document.createElement('canvas'); c.width=400; c.height=220; const x=c.getContext('2d');
        x.fillStyle=bg; x.fillRect(0,0,400,220); x.fillStyle=accent; x.beginPath(); x.roundRect(22,20,356,180,16); x.fill();
        x.fillStyle='#e0f2fe'; x.font='600 15px Consolas, monospace'; x.textBaseline='top';
        lines.forEach((s,i)=>x.fillText(s,42,42+i*27)); x.font='11px Consolas, monospace'; x.fillStyle='#bae6fd'; x.fillText(label,42,176);
        return c.toDataURL('image/png');
      };
      const A=make('#07111f','#123a56','A · add',${JSON.stringify(A_TEXT.split('\n'))});
      const B=make('#150b18','#4a2540','B · broken',['def broken():','    raise RuntimeError()']);
      const C=make('#071a17','#12443b','C · total',${JSON.stringify(C_TEXT.split('\n'))});
      window.__d25={images:{'A.png':A,'B.png':B,'C.png':C,'D.png':A,'E.png':B,'F.png':C},requests:[],pending:[]};
      window.__codelens.setOcrTransport(async (dataUrl,meta)=>{
        const img=new Image(); await new Promise((res,rej)=>{img.onload=res;img.onerror=()=>rej(new Error('decode'));img.src=dataUrl;});
        const rec={name:meta.name,itemId:meta.itemId,crop:meta.crop?JSON.parse(JSON.stringify(meta.crop)):null,w:img.naturalWidth,h:img.naturalHeight,label:meta.regionLabel};
        window.__d25.requests.push(rec);
        return new Promise((resolve,reject)=>window.__d25.pending.push({name:rec.name,resolve,reject}));
      });
      window.__d25.respond=(name,ok,payload)=>{
        const i=window.__d25.pending.findIndex(p=>p.name===name); if(i<0) throw new Error('no pending '+name);
        const p=window.__d25.pending.splice(i,1)[0]; if(ok) p.resolve({code:payload,engine:'tesseract'}); else p.reject(new Error(payload));
      };
      window.__d25.choose=async(names)=>{
        const dt=new DataTransfer(); for(const name of names){ const blob=await (await fetch(window.__d25.images[name])).blob(); dt.items.add(new File([blob],name,{type:'image/png'})); }
        fileInput.files=dt.files; fileInput.dispatchEvent(new Event('change',{bubbles:true})); return names.length;
      };
      return true;
    })()`);

    const snap = () => cdp.evaluate(`(()=>{const o=window.__codelens.state.ocr;return {busy:o.busy,batch:o.batch.map(x=>({id:x.id,name:x.name,status:x.status,text:x.text,draft:x.draft,error:x.error,crop:x.crop})),activeId:o.activeId,merged:o.merged,undo:o.undoStack.length,text:ocrText.value,mergedVisible:!ocrMergedNotice.hidden,errorVisible:!ocrItemError.hidden,errorText:ocrItemErrorText.textContent,batchVisible:!ocrBatch.hidden,summary:ocrBatchSummary.textContent,cards:Array.from(document.querySelectorAll('.ocr-batch-item')).map(b=>({id:b.dataset.id,status:b.dataset.status,label:b.querySelector('.ocr-batch-state').textContent})),buttons:{merge:!btnOcrMerge.disabled,replace:!btnOcrReplace.disabled,undo:!btnOcrUndo.disabled},badge:ocrBadge.textContent,resultVisible:!ocrResult.hidden,loadingVisible:!ocrLoading.hidden};})()`);
    const hasPending = (name) => cdp.evaluate(`window.__d25.pending.some(p=>p.name===${JSON.stringify(name)})`);
    const respond = (name, ok, payload) => cdp.evaluate(`window.__d25.respond(${JSON.stringify(name)},${ok},${JSON.stringify(payload)})`);

    await cdp.evaluate(`window.__d25.choose(['A.png','B.png','C.png'])`);
    await h.waitFor(() => hasPending('A.png'), 4000, 'first image starts OCR');
    let s = await snap();
    assert(s.batch.length === 3 && s.batchVisible, 'all three images should appear in the batch');
    assert(s.batch[0].status === 'recognizing' && s.batch[1].status === 'queued' && s.batch[2].status === 'queued', 'images should be recognized one at a time: ' + JSON.stringify(s.batch));
    assert(s.cards[0].label === '识别中…' && s.cards[1].label === '等待识别' && s.cards[2].label === '等待识别', 'each image should show its own status');
    let reqs = await cdp.evaluate(`window.__d25.requests`);
    assert(reqs.length === 1 && reqs[0].name === 'A.png' && reqs[0].itemId === s.batch[0].id && reqs[0].w === 400 && reqs[0].h === 220 && reqs[0].crop === null, 'only the first image should be sent, identified by its own item id');
    assert(!s.buttons.merge && !s.buttons.replace && !s.buttons.undo, 'merge must wait for two successful images; undo starts empty');

    await respond('A.png', true, A_TEXT);
    await h.waitFor(() => hasPending('B.png'), 4000, 'second image starts after the first completes');
    s = await snap();
    assert(s.batch[0].status === 'done' && s.batch[0].text === A_TEXT && s.batch[1].status === 'recognizing' && s.batch[2].status === 'queued', 'second image should start only after first is done');
    await respond('B.png', false, '模拟 OCR 失败：这张图片不清楚');
    await h.waitFor(() => hasPending('C.png'), 4000, 'third image starts after second fails');
    s = await snap();
    assert(s.batch[0].status === 'done' && s.batch[1].status === 'error' && s.batch[2].status === 'recognizing', 'one failed image must not block the next');
    assert(s.batch[1].error.includes('模拟 OCR 失败') && s.cards[1].label === '识别失败', 'failed image should expose its own error');
    await respond('C.png', true, C_TEXT);
    await h.waitFor(async () => { const x=await snap(); return !x.busy && x.batch[2].status==='done'; }, 5000, 'third image finishes and queue becomes idle');
    s = await snap();
    assert(s.batch.map(x=>x.status).join(',') === 'done,error,done' && s.batch[2].text === C_TEXT && s.summary.includes('2 成功') && s.summary.includes('1 失败'), 'batch summary should report two successes and one failure');
    reqs = await cdp.evaluate(`window.__d25.requests`);
    assert(reqs.map(x=>x.name).join(',') === 'A.png,B.png,C.png' && new Set(reqs.map(x=>x.itemId)).size === 3, 'each image request should carry its own item id in order');

    // Viewing the failed image shows its real error, and a failed item does not pretend to have a result.
    const failedId = s.batch[1].id;
    await cdp.evaluate(`document.querySelector('.ocr-batch-item[data-id="${failedId}"]').click()`);
    s = await snap();
    assert(s.activeId === failedId && s.errorVisible && s.errorText.includes('模拟 OCR 失败') && !s.resultVisible && !s.loadingVisible, 'selecting a failed image should show its error without a fake result');
    const firstId = s.batch[0].id;
    await cdp.evaluate(`document.querySelector('.ocr-batch-item[data-id="${firstId}"]').click()`);
    s = await snap();
    assert(s.activeId === firstId && s.text === A_TEXT && s.resultVisible, 'switching back restores the first image result');

    // Real crop on image A, then on C after switching: raster coordinates and request identity must follow the selected image.
    await cdp.evaluate(`document.getElementById('ocrCropStage').scrollIntoView({ block: 'center' })`);
    await sleep(180);
    let g = await cdp.evaluate(`(()=>{const r=ocrCropStage.getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height};})()`);
    let a = { x: Math.round(g.left + g.width * 0.2), y: Math.round(g.top + g.height * 0.3) };
    let b = { x: Math.round(g.left + g.width * 0.68), y: Math.round(g.top + g.height * 0.68) };
    await mouseDrag(cdp, a, b);
    await h.waitFor(() => hasPending('A.png'), 4000, 'crop recognition for A');
    reqs = await cdp.evaluate(`window.__d25.requests`);
    let cropReq = reqs[reqs.length - 1];
    assert(cropReq.name === 'A.png' && cropReq.itemId === firstId && cropReq.crop && cropReq.w === cropReq.crop.width && cropReq.h === cropReq.crop.height, 'A crop should come from A original pixels and carry A item id');
    assert(cropReq.crop.width > 20 && cropReq.crop.height > 20 && cropReq.w < 400 && cropReq.h < 220, 'A crop should be smaller than the original image');
    const oldA = cropReq.crop;
    await respond('A.png', true, 'CROP_A_TEXT');
    await h.waitFor(async () => { const x=await snap(); return !x.busy && x.batch[0].text==='CROP_A_TEXT'; }, 5000, 'A crop replaces A result');
    s = await snap();
    assert(s.text === 'CROP_A_TEXT' && s.buttons.undo && s.undo === 1, 'cropped result should replace A text and leave one undo point');
    assert(s.batch[2].text === C_TEXT && s.batch[1].status === 'error', 'cropping A must not alter other images');
    await cdp.evaluate(`btnOcrUndo.click()`);
    s = await snap();
    if (process.env.CODELENS_D25_DEBUG) console.log('[debug undo crop]', JSON.stringify(s));
    assert(s.batch[0].text === A_TEXT && s.batch[0].crop === null && s.text === A_TEXT && !s.buttons.undo, 'undo restores the previous A text and whole-image crop metadata');

    // Merge: only successes, original addition order, explicit separators; then undo and replace with undo.
    await cdp.evaluate(`btnOcrMerge.click()`);
    const MERGED = `# ===== 图片 1/3 · A.png =====\n${A_TEXT}\n\n# ===== 图片 3/3 · C.png =====\n${C_TEXT}`;
    s = await snap();
    assert(s.merged && s.merged.count === 2 && s.merged.ids.length === 2 && s.merged.skipped.join('|') === 'B.png', 'merge should include only A and C and record that B was skipped');
    assert(s.text === MERGED && s.mergedVisible && s.badge.includes('合并预览') && s.buttons.undo && s.buttons.replace, 'merged preview should contain clear ordered separators and be replaceable/undoable');
    assert(s.batch[0].text === A_TEXT && s.batch[2].text === C_TEXT && s.batch[1].status === 'error', 'merge preview must not destroy original per-image results');
    await cdp.evaluate(`btnOcrUndo.click()`);
    s = await snap();
    assert(s.merged === null && !s.mergedVisible && s.text === A_TEXT && s.batch[0].text === A_TEXT, 'undoing merge returns to the previous image A view');
    await cdp.evaluate(`btnOcrMerge.click()`);
    await cdp.evaluate(`(()=>{ocrText.value += '\\n# edited before replace'; ocrText.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    s = await snap();
    assert(s.merged.text.endsWith('# edited before replace'), 'manual edits in merged preview should be retained in the preview draft');
    await cdp.evaluate(`btnOcrReplace.click()`);
    s = await snap();
    assert(s.merged === null && !s.mergedVisible && s.batch[0].text === MERGED + '\n# edited before replace' && s.text === s.batch[0].text, 'replace should commit current text to the selected image result');
    assert(s.batch[2].text === C_TEXT && s.batch[1].status === 'error' && s.badge.includes('已替换本张结果') && s.buttons.undo, 'replace should affect only selected A, leave C/B intact and be undoable');
    await cdp.evaluate(`btnOcrUndo.click()`);
    s = await snap();
    assert(s.merged && s.merged.text === MERGED + '\n# edited before replace' && s.batch[0].text === A_TEXT && s.batch[2].text === C_TEXT, 'undo replace restores both merged preview and original A stored result');
    await cdp.evaluate(`btnOcrUndo.click()`);
    s = await snap();
    assert(s.merged === null && s.batch[0].text === A_TEXT && s.batch[2].text === C_TEXT && !s.buttons.undo, 'second undo returns to the pre-merge batch state');
    // A completed item's visible manual correction must be what a later merge uses.
    await cdp.evaluate(`(()=>{ocrText.value = ${JSON.stringify(A_TEXT + '\n# corrected per-image draft')}; ocrText.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await cdp.evaluate(`btnOcrMerge.click()`);
    s = await snap();
    assert(s.merged && s.merged.text.includes('# corrected per-image draft') && s.batch[0].text === A_TEXT && s.batch[0].draft.includes('# corrected per-image draft'), 'merge should use a completed image\'s hand-corrected visible draft without rewriting its stored OCR text');
    await cdp.evaluate(`btnOcrUndo.click()`);
    await cdp.evaluate(`(()=>{ocrText.value = ${JSON.stringify(A_TEXT)}; ocrText.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    s = await snap();
    assert(s.merged === null && s.batch[0].draft === A_TEXT && !s.buttons.undo, 'undo restores pre-merge state and the draft can be edited back for the evidence screenshot');

    if (process.env.CODELENS_D25_SCREENSHOT) {
      await cdp.evaluate(`btnOcrMerge.click()`);
      await cdp.evaluate(`(()=>{const img=document.getElementById('imageView');const batch=document.getElementById('ocrBatch');img.scrollTop=Math.max(0,batch.offsetTop-16);window.getSelection().removeAllRanges();})()`);
      // Let the undo/merge toasts expire so the evidence image shows the actual controls and preview.
      await sleep(4700);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.resolve(h.root, process.env.CODELENS_D25_SCREENSHOT), Buffer.from(shot.data, 'base64'));
      console.log('[evidence] screenshot: ' + path.resolve(h.root, process.env.CODELENS_D25_SCREENSHOT));
    }

    // Close during in-flight work, reimport, then deliver the old result late: it must not touch the new batch.
    await cdp.evaluate(`window.__d25.choose(['D.png','E.png'])`);
    await h.waitFor(() => hasPending('D.png'), 4000, 'D pending before close');
    await cdp.evaluate(`btnOcrCloseBatch.click()`);
    s = await snap();
    assert(s.batch.length === 0 && !s.batchVisible && s.activeId === null && s.text === '' && !s.busy && s.undo === 0 && s.merged === null, 'closing a batch should clear all images, statuses, drafts, merge and undo state');
    await cdp.evaluate(`window.__d25.choose(['F.png'])`);
    await h.waitFor(() => hasPending('F.png'), 4000, 'F starts in a fresh batch');
    await respond('F.png', true, 'F_RESULT');
    await h.waitFor(async () => { const x=await snap(); return !x.busy && x.batch.length===1 && x.batch[0].status==='done'; }, 5000, 'F finishes');
    s = await snap();
    assert(s.batch[0].name === 'F.png' && s.batch[0].text === 'F_RESULT' && s.text === 'F_RESULT', 'reimport should show only the new image result');
    await respond('D.png', true, 'STALE_D_RESULT');
    await sleep(350);
    s = await snap();
    assert(s.batch.length === 1 && s.batch[0].name === 'F.png' && s.batch[0].text === 'F_RESULT' && s.text === 'F_RESULT' && s.busy === false, 'late result from the closed batch must not overwrite the reopened batch');
    reqs = await cdp.evaluate(`window.__d25.requests`);
    assert(reqs.map(x=>x.name).join(',') === 'A.png,B.png,C.png,A.png,D.png,F.png' && !reqs.some(x=>x.name==='E.png'), 'closed queued E must never be sent; stale D must not spawn follow-up work');
    assert(s.batch[0].crop === null && s.batch[0].id !== firstId, 'new batch should use a fresh item identity and clean crop');

    console.log('[pass] Day 25 multi-image OCR batch: real sequential queue with per-image statuses; one failure does not block others; crop pixels/id follow the selected original image; merge is ordered/separated and excludes failure; merge, crop replacement and explicit replace are undoable; close+reimport drops late old results');
  } catch (err) {
    console.error('[fail]', err && err.stack || err);
    process.exitCode = 1;
  } finally {
    await h.closeState(app);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }
})().catch((err) => { console.error('[fatal]', err && err.stack || err); process.exit(1); });
