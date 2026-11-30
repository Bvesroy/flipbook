/* ============================================================================
   Flipbook Academy — Procedural SVG Artwork Thumbnails
   Ports all 13 ArtworkThumbnail patterns from Corsoe with unique gradient IDs
   and safe DOM construction.
   ========================================================================== */
(() => {
  'use strict';

  let uidCounter = 0;

  const PATTERNS = [
    'ai-neural',
    'algorithms-graph',
    'linear-algebra',
    'calculus-curve',
    'quantum-wave',
    'classical-mechanics',
    'chemistry-lattice',
    'robotics-kinetics',
    'data-systems',
    'os-kernel',
    'distributed-nodes',
    'nlp-transformer',
    'discrete-math',
  ];

  function svgString(pattern, uid) {
    const id = uid || `acad-${++uidCounter}`;
    switch (pattern) {
      case 'ai-neural':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0f1225" />
                <stop offset="55%" stop-color="#171b3a" />
                <stop offset="100%" stop-color="#1e1b4b" />
              </linearGradient>
              <radialGradient id="glow-${id}" cx="70%" cy="50%" r="55%">
                <stop offset="0%" stop-color="#6366f1" stop-opacity="0.28" />
                <stop offset="100%" stop-color="#6366f1" stop-opacity="0" />
              </radialGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <rect width="400" height="225" fill="url(#glow-${id})" />
            <g stroke="#ffffff" stroke-opacity="0.04" stroke-width="1">
              <line x1="80" y1="0" x2="80" y2="225" />
              <line x1="180" y1="0" x2="180" y2="225" />
              <line x1="280" y1="0" x2="280" y2="225" />
              <line x1="0" y1="112" x2="400" y2="112" />
            </g>
            <g stroke="#a5b4fc" stroke-width="1" stroke-opacity="0.28">
              <line x1="80" y1="54" x2="180" y2="44" />
              <line x1="80" y1="54" x2="180" y2="92" />
              <line x1="80" y1="112" x2="180" y2="44" />
              <line x1="80" y1="112" x2="180" y2="92" />
              <line x1="80" y1="112" x2="180" y2="140" />
              <line x1="80" y1="170" x2="180" y2="92" />
              <line x1="80" y1="170" x2="180" y2="140" />
              <line x1="80" y1="170" x2="180" y2="184" />
              <line x1="180" y1="44" x2="280" y2="66" />
              <line x1="180" y1="92" x2="280" y2="66" />
              <line x1="180" y1="92" x2="280" y2="116" />
              <line x1="180" y1="140" x2="280" y2="116" />
              <line x1="180" y1="140" x2="280" y2="166" />
              <line x1="180" y1="184" x2="280" y2="166" />
              <line x1="280" y1="66" x2="342" y2="112" />
              <line x1="280" y1="116" x2="342" y2="112" />
              <line x1="280" y1="166" x2="342" y2="112" />
            </g>
            <path d="M 80 112 L 180 92 L 280 116 L 342 112" stroke="#818cf8" stroke-width="1.6" stroke-opacity="0.85" />
            <circle cx="80" cy="54" r="3.5" fill="#818cf8" />
            <circle cx="80" cy="112" r="4.5" fill="#c7d2fe" />
            <circle cx="80" cy="170" r="3.5" fill="#818cf8" />
            <circle cx="180" cy="44" r="3.5" fill="#a5b4fc" />
            <circle cx="180" cy="92" r="5" fill="#e0e7ff" />
            <circle cx="180" cy="140" r="3.5" fill="#a5b4fc" />
            <circle cx="180" cy="184" r="3.5" fill="#a5b4fc" />
            <circle cx="280" cy="66" r="4" fill="#c7d2fe" />
            <circle cx="280" cy="116" r="5.5" fill="#ffffff" />
            <circle cx="280" cy="166" r="4" fill="#c7d2fe" />
            <circle cx="342" cy="112" r="9" fill="#6366f1" fill-opacity="0.22" />
            <circle cx="342" cy="112" r="4.5" fill="#c7d2fe" />
            <text x="24" y="202" fill="#a5b4fc" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.65">σ(W·x + b)</text>
          </svg>`;

      case 'algorithms-graph':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0b1120" />
                <stop offset="100%" stop-color="#16213e" />
              </linearGradient>
              <radialGradient id="glow-${id}" cx="50%" cy="35%" r="55%">
                <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.2" />
                <stop offset="100%" stop-color="#38bdf8" stop-opacity="0" />
              </radialGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <rect width="400" height="225" fill="url(#glow-${id})" />
            <path d="M 200 44 L 122 92 L 68 148 M 122 92 L 166 148 M 200 44 L 278 92 L 234 148 M 278 92 L 332 148" stroke="#7dd3fc" stroke-width="1.25" stroke-opacity="0.38" />
            <path d="M 200 44 L 122 92 L 166 148" stroke="#38bdf8" stroke-width="1.8" stroke-opacity="0.85" />
            <circle cx="200" cy="44" r="10" fill="#38bdf8" fill-opacity="0.16" />
            <circle cx="200" cy="44" r="5" fill="#e0f2fe" />
            <circle cx="122" cy="92" r="5" fill="#7dd3fc" />
            <circle cx="278" cy="92" r="4.5" fill="#bae6fd" fill-opacity="0.7" />
            <circle cx="68" cy="148" r="4" fill="#bae6fd" fill-opacity="0.55" />
            <circle cx="166" cy="148" r="5" fill="#ffffff" />
            <circle cx="234" cy="148" r="4" fill="#bae6fd" fill-opacity="0.55" />
            <circle cx="332" cy="148" r="4" fill="#bae6fd" fill-opacity="0.55" />
            <text x="24" y="202" fill="#93c5fd" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.65">T(n) = 2T(n/2) + O(n)</text>
            <text x="312" y="202" fill="#93c5fd" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.65">Θ(n log n)</text>
          </svg>`;

      case 'linear-algebra':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#11131e" />
                <stop offset="100%" stop-color="#1c1f36" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <g stroke="#64748b" stroke-width="0.8" stroke-opacity="0.25">
              <line x1="70" y1="176" x2="340" y2="176" />
              <line x1="120" y1="205" x2="120" y2="32" />
              <line x1="120" y1="176" x2="54" y2="208" />
              <line x1="170" y1="176" x2="170" y2="50" stroke-dasharray="2 4" />
              <line x1="220" y1="176" x2="220" y2="50" stroke-dasharray="2 4" />
              <line x1="270" y1="176" x2="270" y2="50" stroke-dasharray="2 4" />
            </g>
            <path d="M 120 176 L 260 72" stroke="#818cf8" stroke-width="2.2" />
            <circle cx="260" cy="72" r="4" fill="#e0e7ff" />
            <path d="M 120 176 L 292 134" stroke="#38bdf8" stroke-width="1.8" stroke-dasharray="4 3" />
            <circle cx="292" cy="134" r="3.5" fill="#7dd3fc" />
            <line x1="260" y1="72" x2="260" y2="146" stroke="#a5b4fc" stroke-width="1" stroke-dasharray="2 3" stroke-opacity="0.65" />
            <text x="270" y="68" fill="#c7d2fe" font-size="10" font-family="ui-monospace, SF Mono, Menlo, monospace">v₁ = λ₁u₁</text>
            <text x="298" y="132" fill="#7dd3fc" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace">Ax = b</text>
            <text x="24" y="202" fill="#94a3b8" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.65">A = U Σ Vᵀ</text>
          </svg>`;

      case 'calculus-curve':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0d101d" />
                <stop offset="100%" stop-color="#1b1838" />
              </linearGradient>
              <linearGradient id="area-${id}" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stop-color="#818cf8" stop-opacity="0.28" />
                <stop offset="100%" stop-color="#818cf8" stop-opacity="0.02" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <g stroke="#ffffff" stroke-width="0.6" stroke-opacity="0.06">
              <line x1="50" y1="0" x2="50" y2="225" />
              <line x1="125" y1="0" x2="125" y2="225" />
              <line x1="200" y1="0" x2="200" y2="225" />
              <line x1="275" y1="0" x2="275" y2="225" />
              <line x1="350" y1="0" x2="350" y2="225" />
              <line x1="0" y1="65" x2="400" y2="65" />
              <line x1="0" y1="125" x2="400" y2="125" />
              <line x1="0" y1="180" x2="400" y2="180" />
            </g>
            <path d="M 110 180 L 110 132 C 138 78 166 64 200 74 C 234 84 256 126 285 132 L 285 180 Z" fill="url(#area-${id})" />
            <path d="M 38 172 C 102 172 135 54 200 74 C 262 94 282 158 364 62" stroke="#a5b4fc" stroke-width="2.2" fill="none" />
            <line x1="154" y1="54" x2="246" y2="94" stroke="#fb7185" stroke-width="1.4" stroke-dasharray="3 3" />
            <circle cx="200" cy="74" r="4" fill="#ffffff" stroke="#818cf8" stroke-width="2" />
            <text x="252" y="96" fill="#fda4af" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace">dy/dx</text>
            <text x="24" y="202" fill="#c7d2fe" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.7">∫ f(x) dx</text>
          </svg>`;

      case 'quantum-wave':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#090b14" />
                <stop offset="100%" stop-color="#171936" />
              </linearGradient>
              <radialGradient id="glow-${id}" cx="50%" cy="50%" r="48%">
                <stop offset="0%" stop-color="#818cf8" stop-opacity="0.28" />
                <stop offset="100%" stop-color="#818cf8" stop-opacity="0" />
              </radialGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <rect width="400" height="225" fill="url(#glow-${id})" />
            <circle cx="200" cy="112" r="28" stroke="#c7d2fe" stroke-width="1.1" stroke-opacity="0.75" />
            <circle cx="200" cy="112" r="56" stroke="#a5b4fc" stroke-width="1" stroke-opacity="0.45" stroke-dasharray="4 4" />
            <circle cx="200" cy="112" r="88" stroke="#818cf8" stroke-width="0.9" stroke-opacity="0.28" />
            <circle cx="200" cy="112" r="122" stroke="#6366f1" stroke-width="0.8" stroke-opacity="0.18" />
            <line x1="60" y1="112" x2="340" y2="112" stroke="#818cf8" stroke-opacity="0.15" />
            <circle cx="200" cy="112" r="4.5" fill="#ffffff" />
            <text x="24" y="202" fill="#c7d2fe" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.7">|Ψ⟩ = α|0⟩ + β|1⟩</text>
            <text x="292" y="202" fill="#a5b4fc" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.65">Δx·Δp ≥ ℏ/2</text>
          </svg>`;

      case 'classical-mechanics':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0f172a" />
                <stop offset="100%" stop-color="#172554" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <line x1="200" y1="24" x2="200" y2="178" stroke="#94a3b8" stroke-width="0.9" stroke-dasharray="3 4" stroke-opacity="0.35" />
            <path d="M 200 24 L 286 138" stroke="#cbd5e1" stroke-width="1.5" stroke-opacity="0.75" />
            <circle cx="200" cy="24" r="3.5" fill="#e2e8f0" />
            <circle cx="286" cy="138" r="13" fill="#38bdf8" fill-opacity="0.22" stroke="#7dd3fc" stroke-width="1.5" />
            <circle cx="286" cy="138" r="5" fill="#e0f2fe" />
            <path d="M 114 138 Q 200 182 286 138" stroke="#38bdf8" stroke-width="1.2" stroke-dasharray="3 3" stroke-opacity="0.55" />
            <text x="24" y="202" fill="#bae6fd" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.7">F = ma = dP/dt</text>
            <text x="305" y="156" fill="#7dd3fc" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace">mg sin θ</text>
          </svg>`;

      case 'chemistry-lattice':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#071e1e" />
                <stop offset="100%" stop-color="#132035" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <g stroke="#2dd4bf" stroke-width="1.3" stroke-opacity="0.65">
              <polygon points="122,76 160,54 198,76 198,120 160,142 122,120" fill="#14b8a6" fill-opacity="0.06" />
              <polygon points="198,76 236,54 274,76 274,120 236,142 198,120" fill="#14b8a6" fill-opacity="0.06" />
            </g>
            <circle cx="160" cy="54" r="3.5" fill="#99f6e4" />
            <circle cx="198" cy="76" r="4.5" fill="#ffffff" />
            <circle cx="236" cy="54" r="3.5" fill="#99f6e4" />
            <circle cx="160" cy="142" r="3.5" fill="#99f6e4" />
            <circle cx="198" cy="120" r="4" fill="#5eead4" />
            <circle cx="236" cy="142" r="3.5" fill="#99f6e4" />
            <text x="24" y="202" fill="#5eead4" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.7">ΔG = ΔH − TΔS</text>
            <text x="312" y="202" fill="#99f6e4" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.65">sp² Lattice</text>
          </svg>`;

      case 'robotics-kinetics':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#141418" />
                <stop offset="100%" stop-color="#231f2e" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <line x1="78" y1="176" x2="162" y2="108" stroke="#f59e0b" stroke-width="2.8" stroke-linecap="round" />
            <line x1="162" y1="108" x2="262" y2="72" stroke="#fbbf24" stroke-width="2.2" stroke-linecap="round" />
            <line x1="262" y1="72" x2="314" y2="102" stroke="#fde68a" stroke-width="1.6" stroke-linecap="round" />
            <circle cx="78" cy="176" r="8" fill="#18181b" stroke="#f59e0b" stroke-width="2" />
            <circle cx="162" cy="108" r="5.5" fill="#fef3c7" />
            <circle cx="262" cy="72" r="4.5" fill="#fef3c7" />
            <circle cx="314" cy="102" r="3.5" fill="#ffffff" />
            <text x="24" y="202" fill="#fcd34d" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.75">ẋ = J(q)·q̇</text>
            <text x="292" y="202" fill="#fde68a" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.65">DH Frames</text>
          </svg>`;

      case 'nlp-transformer':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#120f24" />
                <stop offset="100%" stop-color="#261942" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <g stroke="#c084fc" stroke-opacity="0.32" stroke-width="1.1">
              <path d="M 80 154 C 80 96, 160 96, 160 154" />
              <path d="M 80 154 C 80 72, 240 72, 240 154" />
              <path d="M 160 154 C 160 88, 320 88, 320 154" />
              <path d="M 240 154 C 240 104, 320 104, 320 154" />
            </g>
            <path d="M 80 154 C 80 68, 320 68, 320 154" stroke="#e879f9" stroke-width="1.8" stroke-opacity="0.85" />
            <rect x="60" y="154" width="40" height="18" rx="4" fill="#581c87" stroke="#c084fc" stroke-width="1" />
            <rect x="140" y="154" width="40" height="18" rx="4" fill="#581c87" stroke="#c084fc" stroke-width="1" />
            <rect x="220" y="154" width="40" height="18" rx="4" fill="#581c87" stroke="#c084fc" stroke-width="1" />
            <rect x="300" y="154" width="40" height="18" rx="4" fill="#701a75" stroke="#f0abfc" stroke-width="1.2" />
            <text x="24" y="202" fill="#e9d5ff" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.72">softmax(QKᵀ/√dₖ)V</text>
          </svg>`;

      case 'discrete-math':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0d1520" />
                <stop offset="100%" stop-color="#172436" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <circle cx="170" cy="110" r="56" stroke="#60a5fa" stroke-width="1.4" stroke-opacity="0.65" fill="#3b82f6" fill-opacity="0.08" />
            <circle cx="230" cy="110" r="56" stroke="#34d399" stroke-width="1.4" stroke-opacity="0.65" fill="#10b981" fill-opacity="0.08" />
            <circle cx="170" cy="110" r="3" fill="#93c5fd" />
            <circle cx="230" cy="110" r="3" fill="#6ee7b7" />
            <text x="136" y="114" fill="#bfdbfe" font-size="11" font-family="ui-monospace, SF Mono, Menlo, monospace">A</text>
            <text x="256" y="114" fill="#a7f3d0" font-size="11" font-family="ui-monospace, SF Mono, Menlo, monospace">B</text>
            <text x="24" y="202" fill="#93c5fd" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.72">∀x ∈ S : P(x) ⇒ Q(x)</text>
          </svg>`;

      case 'data-systems':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0c1322" />
                <stop offset="100%" stop-color="#15233d" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <ellipse cx="200" cy="64" rx="76" ry="18" stroke="#38bdf8" stroke-width="1.3" fill="#0ea5e9" fill-opacity="0.12" />
            <path d="M 124 64 L 124 148 C 124 158, 276 158, 276 148 L 276 64" stroke="#38bdf8" stroke-width="1.3" fill="#0ea5e9" fill-opacity="0.06" />
            <path d="M 124 106 C 124 116, 276 116, 276 106" stroke="#38bdf8" stroke-width="1" stroke-opacity="0.55" />
            <text x="24" y="202" fill="#7dd3fc" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace" opacity="0.72">B+ Tree · ACID · MVCC</text>
          </svg>`;

      case 'os-kernel':
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0e1118" />
                <stop offset="100%" stop-color="#1b2133" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <rect x="64" y="48" width="272" height="34" rx="6" stroke="#94a3b8" stroke-width="1" fill="#1e293b" fill-opacity="0.5" />
            <rect x="64" y="96" width="272" height="34" rx="6" stroke="#818cf8" stroke-width="1.2" fill="#312e81" fill-opacity="0.35" />
            <rect x="64" y="144" width="272" height="28" rx="6" stroke="#38bdf8" stroke-width="1" fill="#0c4a6e" fill-opacity="0.35" />
            <text x="80" y="69" fill="#cbd5e1" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace">User Space · Syscalls</text>
            <text x="80" y="117" fill="#e0e7ff" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace">Kernel · Scheduler · VMM</text>
            <text x="80" y="162" fill="#bae6fd" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace">Hardware · MMU · Interrupts</text>
          </svg>`;

      case 'distributed-nodes':
      default:
        return `
          <svg viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id="bg-${id}" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stop-color="#0c101c" />
                <stop offset="100%" stop-color="#191d36" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill="url(#bg-${id})" />
            <rect x="44" y="52" width="84" height="38" rx="6" stroke="#818cf8" stroke-width="1.1" fill="#1e1b4b" fill-opacity="0.45" />
            <rect x="158" y="52" width="84" height="38" rx="6" stroke="#818cf8" stroke-width="1.1" fill="#1e1b4b" fill-opacity="0.45" />
            <rect x="272" y="52" width="84" height="38" rx="6" stroke="#818cf8" stroke-width="1.1" fill="#1e1b4b" fill-opacity="0.45" />
            <line x1="86" y1="90" x2="86" y2="138" stroke="#818cf8" stroke-width="1" stroke-dasharray="3 3" stroke-opacity="0.6" />
            <line x1="200" y1="90" x2="200" y2="138" stroke="#818cf8" stroke-width="1" stroke-dasharray="3 3" stroke-opacity="0.6" />
            <line x1="314" y1="90" x2="314" y2="138" stroke="#818cf8" stroke-width="1" stroke-dasharray="3 3" stroke-opacity="0.6" />
            <rect x="44" y="138" width="312" height="30" rx="6" stroke="#6366f1" stroke-width="1.2" fill="#312e81" fill-opacity="0.3" />
            <text x="68" y="75" fill="#e0e7ff" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace">Leader</text>
            <text x="182" y="75" fill="#c7d2fe" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace">Node 2</text>
            <text x="296" y="75" fill="#c7d2fe" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace">Node 3</text>
            <text x="152" y="157" fill="#e0e7ff" font-size="9.5" font-family="ui-monospace, SF Mono, Menlo, monospace">Replicated Log</text>
          </svg>`;
    }
  }

  function render(course = {}, { variant = 'card', showBadge = true, className = '' } = {}) {
    const wrap = document.createElement('div');
    wrap.className = `acad-artwork acad-artwork--${variant}${className ? ` ${className}` : ''}`;

    const svgWrap = document.createElement('div');
    svgWrap.className = 'acad-artwork__svg-wrap';
    svgWrap.innerHTML = svgString(course.thumbnailPattern || 'distributed-nodes');
    wrap.appendChild(svgWrap);

    const vignette = document.createElement('div');
    vignette.className = 'acad-artwork__vignette';
    wrap.appendChild(vignette);

    if (showBadge) {
      const row = document.createElement('div');
      row.className = 'acad-artwork__badge-row';

      const inst = document.createElement('span');
      inst.className = 'acad-artwork__inst';
      inst.textContent = course.institution || '';
      row.appendChild(inst);

      const code = document.createElement('span');
      code.className = 'acad-artwork__code';
      code.textContent = course.code || '';
      row.appendChild(code);

      wrap.appendChild(row);
    }

    return wrap;
  }

  window.AcademyArtwork = {
    PATTERNS,
    svgString,
    render,
  };
})();
