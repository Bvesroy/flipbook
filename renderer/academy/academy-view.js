/* ============================================================================
   Flipbook Academy — Full-bleed Corsoe / Athenaeum Iframe Host (window.AcademyView)
   Mounts the local Corsoe server directly in a full-bleed iframe with zero
   Flipbook CSS bleed.
   ========================================================================== */
(() => {
  'use strict';

  let hostEl = null;
  let iframeEl = null;
  let prevStyle = null;
  let mountSeq = 0;

  async function mount(container, _opts = {}) {
    if (!container) return;

    unmount();

    const seq = ++mountSeq;
    hostEl = container;
    prevStyle = {
      height: container.style.height,
      flex: container.style.flex,
    };
    container.style.height = '100%';
    container.style.flex = '1';

    let url = '';
    try {
      if (window.flipbook && typeof window.flipbook.getCorsoeUrl === 'function') {
        url = await window.flipbook.getCorsoeUrl();
      }
    } catch (err) {
      if (window.FB && typeof window.FB.toast === 'function') {
        window.FB.toast((err && err.message) || 'Failed to load Corsoe URL');
      }
      return;
    }

    if (seq !== mountSeq || hostEl !== container || !url) return;

    container.innerHTML = '';

    const iframe = document.createElement('iframe');
    iframe.src = url;
    iframe.style.cssText = 'width:100%;height:100%;border:0;display:block;';
    iframe.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
    container.appendChild(iframe);
    iframeEl = iframe;
  }

  function unmount() {
    mountSeq += 1;

    if (iframeEl) {
      iframeEl.src = 'about:blank';
      if (iframeEl.parentNode) {
        iframeEl.parentNode.removeChild(iframeEl);
      }
      iframeEl = null;
    }

    if (hostEl) {
      hostEl.innerHTML = '';
      if (prevStyle) {
        hostEl.style.height = prevStyle.height;
        hostEl.style.flex = prevStyle.flex;
        prevStyle = null;
      }
      hostEl = null;
    }
  }

  async function openCourse(_courseId, _lessonId) {
    // Handled inside the embedded Corsoe / Athenaeum app.
  }

  async function refresh() {
    // Handled inside the embedded Corsoe / Athenaeum app.
  }

  window.AcademyView = {
    mount,
    unmount,
    openCourse,
    refresh,
  };
})();
