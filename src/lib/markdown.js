/* 码镜 CodeLens · Markdown 渲染与代码块增强 */
(function () {
  'use strict';

  if (window.marked && window.marked.setOptions) {
    window.marked.setOptions({
      gfm: true,
      breaks: false,
      headerIds: false,
      mangle: false,
    });
  }

  function escapeAttr(s) {
    return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  }

  function render(markdown) {
    const raw = String(markdown || '');
    let html = '';
    try {
      html = window.marked ? window.marked.parse(raw) : `<pre>${raw.replace(/</g, '&lt;')}</pre>`;
    } catch (err) {
      html = `<p class="md-error">Markdown 渲染失败：${String(err.message || err)}</p>`;
    }
    if (window.DOMPurify) {
      html = window.DOMPurify.sanitize(html, {
        ADD_ATTR: ['class', 'data-lang', 'data-href'],
        FORBID_TAGS: ['style', 'iframe', 'input', 'form'],
        FORBID_ATTR: ['onerror', 'onload', 'onclick'],
      });
    }
    return html;
  }

  function enhance(container) {
    if (!container) return;
    container.querySelectorAll('pre').forEach((pre) => {
      if (pre.querySelector('.code-copy')) return;
      const code = pre.querySelector('code');
      if (code && window.hljs) {
        try {
          if (!code.dataset.highlighted) window.hljs.highlightElement(code);
        } catch {
          /* ignore */
        }
      }
      const btn = document.createElement('button');
      btn.className = 'code-copy';
      btn.textContent = '复制';
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const text = code ? code.textContent : pre.textContent;
        try {
          let copied = false;
          if (window.api && typeof window.api.copyText === 'function') {
            const result = await window.api.copyText(text || '');
            copied = !!(result && result.ok);
          }
          if (!copied && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text || '');
            copied = true;
          }
          if (!copied) throw new Error('clipboard unavailable');
          btn.textContent = '已复制';
          setTimeout(() => { btn.textContent = '复制'; }, 1400);
        } catch {
          btn.textContent = '复制失败';
        }
      });
      pre.appendChild(btn);
    });

    container.querySelectorAll('a[href]').forEach((a) => {
      const href = a.getAttribute('href');
      if (href && /^https?:\/\//i.test(href)) {
        a.setAttribute('data-href', href);
        a.removeAttribute('target');
        a.addEventListener('click', (e) => {
          e.preventDefault();
          if (window.api) window.api.openExternal(href);
        });
      } else if (href && href.startsWith('#')) {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          const id = href.slice(1);
          const target = container.querySelector(`[id="${id.replace(/"/g, '\\"')}"]`);
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    });
  }

  function renderInto(el, markdown) {
    if (!el) return;
    el.innerHTML = render(markdown);
    enhance(el);
  }

  window.CodeLensMarkdown = { render, renderInto, enhance, escapeAttr };
})();
