/**
 * Leon Vasari Film Archive Effects Runtime
 * Re-integrates the tactile archival paper grain, 3D radial floor shadow,
 * dynamic pointer parallax tilt, and tactile custom cursor from Leon Vasari Film Archive.
 * Protected permanent feature - DO NOT REMOVE.
 */

(function initLeonVasariEffects() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  function setupElements() {
    // 1. Film grain overlay
    if (!document.querySelector('.paper-grain')) {
      const grain = document.createElement('div');
      grain.className = 'paper-grain';
      grain.setAttribute('aria-hidden', 'true');
      document.body.prepend(grain);
    }

    // 2. Tactile custom cursor matching Leon Vasari classes (.v-cursor, .ring, .dot, .lab)
    let cursor = document.querySelector('.v-cursor');
    if (!cursor) {
      cursor = document.createElement('div');
      cursor.className = 'v-cursor';
      cursor.setAttribute('aria-hidden', 'true');
      cursor.innerHTML = `
        <div class="ring"></div>
        <div class="dot"></div>
        <div class="lab"></div>
      `;
      document.body.appendChild(cursor);
    }

    // 3. Radial floor shadow in library grid
    function checkFloorShadow() {
      const grid = document.querySelector('.library__grid') || document.querySelector('.booksgrid') || document.querySelector('.shelf');
      if (grid && !grid.querySelector('.floor-shadow')) {
        const floor = document.createElement('div');
        floor.className = 'floor-shadow';
        floor.setAttribute('aria-hidden', 'true');
        grid.prepend(floor);
      }
    }
    checkFloorShadow();
    const observer = new MutationObserver(checkFloorShadow);
    observer.observe(document.body, { childList: true, subtree: true });

    // Pointer coordinates & cursor animation
    let mouseX = window.innerWidth / 2;
    let mouseY = window.innerHeight / 2;
    let ringX = mouseX;
    let ringY = mouseY;
    let activeMode = '';
    let isVisible = false;

    const ring = cursor.querySelector('.ring');
    const dot = cursor.querySelector('.dot');
    const lab = cursor.querySelector('.lab');

    window.addEventListener('pointermove', (e) => {
      mouseX = e.clientX;
      mouseY = e.clientY;
      if (!isVisible) {
        isVisible = true;
        cursor.classList.add('on');
      }
      cursor.style.transform = `translate3d(${mouseX}px, ${mouseY}px, 0)`;

      // Check hover targets for cursor styling
      const target = e.target;
      if (!target || !target.closest) return;
      const bookEl = target.closest('.book') || target.closest('.continuecard');
      const btnEl = target.closest('button') || target.closest('.btn') || target.closest('.box-btn') || target.closest('.tab');
      const spineEl = target.closest('.book__spine') || target.closest('.sidebar');

      if (bookEl) {
        setMode('b-open', 'OPEN');
      } else if (spineEl) {
        setMode('b-spine', '');
      } else if (btnEl) {
        setMode('b-btn', '');
      } else {
        setMode('', '');
      }
    }, { passive: true });

    window.addEventListener('pointerleave', () => {
      isVisible = false;
      cursor.classList.remove('on');
    });

    function setMode(mode, text) {
      if (activeMode === mode) return;
      activeMode = mode;
      cursor.classList.remove('b-open', 'b-spine', 'b-btn');
      if (mode) cursor.classList.add(mode);
      if (lab) lab.textContent = text;
    }

    // Smooth lerp loop for the ring
    function render() {
      ringX += (mouseX - ringX) * 0.18;
      ringY += (mouseY - ringY) * 0.18;
      ring.style.transform = `translate3d(${ringX - mouseX}px, ${ringY - mouseY}px, 0)`;
      requestAnimationFrame(render);
    }
    requestAnimationFrame(render);

    // 4. Pointer Parallax 3D Tilt on Book covers
    document.addEventListener('pointermove', (e) => {
      if (!e.target || !e.target.closest) return;
      const book = e.target.closest('.book');
      if (!book) return;
      const rect = book.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width; // 0 to 1
      const y = (e.clientY - rect.top) / rect.height; // 0 to 1

      const tiltX = (y - 0.5) * -16; // -8deg to +8deg
      const tiltY = (x - 0.5) * 20;  // -10deg to +10deg

      book.style.setProperty('--tilt-x', `${tiltX.toFixed(2)}deg`);
      book.style.setProperty('--tilt-y', `${tiltY.toFixed(2)}deg`);
      book.style.setProperty('--sheen-x', `${(x * 100).toFixed(1)}%`);
      book.style.setProperty('--sheen-y', `${(y * 100).toFixed(1)}%`);
    }, { passive: true });

    document.addEventListener('pointerout', (e) => {
      if (!e.target || !e.target.closest) return;
      const book = e.target.closest('.book');
      if (book && !book.contains(e.relatedTarget)) {
        book.style.removeProperty('--tilt-x');
        book.style.removeProperty('--tilt-y');
        book.style.removeProperty('--sheen-x');
        book.style.removeProperty('--sheen-y');
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupElements);
  } else {
    setupElements();
  }
})();
