import React, { useId } from 'react';
import { Course } from '../types/index.ts';

interface ArtworkThumbnailProps {
  course: Course;
  className?: string;
  showBadge?: boolean;
}

export const ArtworkThumbnail: React.FC<ArtworkThumbnailProps> = ({
  course,
  className = 'h-48 w-full',
  showBadge = true,
}) => {
  const { thumbnailPattern, institution, code } = course;
  const uid = useId().replace(/:/g, '');

  const renderPattern = () => {
    switch (thumbnailPattern) {
      case 'ai-neural':
        return (
          <svg className="w-full h-full" viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={`bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#0f1225" />
                <stop offset="55%" stopColor="#171b3a" />
                <stop offset="100%" stopColor="#1e1b4b" />
              </linearGradient>
              <radialGradient id={`glow-${uid}`} cx="70%" cy="50%" r="55%">
                <stop offset="0%" stopColor="#6366f1" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
              </radialGradient>
            </defs>
            <rect width="400" height="225" fill={`url(#bg-${uid})`} />
            <rect width="400" height="225" fill={`url(#glow-${uid})`} />
            {/* Subtle architectural grid */}
            <g stroke="#ffffff" strokeOpacity="0.04" strokeWidth="1">
              <line x1="80" y1="0" x2="80" y2="225" />
              <line x1="180" y1="0" x2="180" y2="225" />
              <line x1="280" y1="0" x2="280" y2="225" />
              <line x1="0" y1="112" x2="400" y2="112" />
            </g>
            {/* Neural network synapses */}
            <g stroke="#a5b4fc" strokeWidth="1" strokeOpacity="0.28">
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
            {/* Highlighted forward-pass path */}
            <path d="M 80 112 L 180 92 L 280 116 L 342 112" stroke="#818cf8" strokeWidth="1.6" strokeOpacity="0.85" />
            {/* Nodes */}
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
            <circle cx="342" cy="112" r="9" fill="#6366f1" fillOpacity="0.22" />
            <circle cx="342" cy="112" r="4.5" fill="#c7d2fe" />
            <text x="24" y="202" fill="#a5b4fc" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.65">
              σ(W·x + b)
            </text>
          </svg>
        );

      case 'algorithms-graph':
        return (
          <svg className="w-full h-full" viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={`bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#0b1120" />
                <stop offset="100%" stopColor="#16213e" />
              </linearGradient>
              <radialGradient id={`glow-${uid}`} cx="50%" cy="35%" r="55%">
                <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.2" />
                <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
              </radialGradient>
            </defs>
            <rect width="400" height="225" fill={`url(#bg-${uid})`} />
            <rect width="400" height="225" fill={`url(#glow-${uid})`} />
            <path
              d="M 200 44 L 122 92 L 68 148 M 122 92 L 166 148 M 200 44 L 278 92 L 234 148 M 278 92 L 332 148"
              stroke="#7dd3fc"
              strokeWidth="1.25"
              strokeOpacity="0.38"
            />
            <path d="M 200 44 L 122 92 L 166 148" stroke="#38bdf8" strokeWidth="1.8" strokeOpacity="0.85" />
            <circle cx="200" cy="44" r="10" fill="#38bdf8" fillOpacity="0.16" />
            <circle cx="200" cy="44" r="5" fill="#e0f2fe" />
            <circle cx="122" cy="92" r="5" fill="#7dd3fc" />
            <circle cx="278" cy="92" r="4.5" fill="#bae6fd" fillOpacity="0.7" />
            <circle cx="68" cy="148" r="4" fill="#bae6fd" fillOpacity="0.55" />
            <circle cx="166" cy="148" r="5" fill="#ffffff" />
            <circle cx="234" cy="148" r="4" fill="#bae6fd" fillOpacity="0.55" />
            <circle cx="332" cy="148" r="4" fill="#bae6fd" fillOpacity="0.55" />
            <text x="24" y="202" fill="#93c5fd" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.65">
              T(n) = 2T(n/2) + O(n)
            </text>
            <text x="312" y="202" fill="#93c5fd" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.65">
              Θ(n log n)
            </text>
          </svg>
        );

      case 'linear-algebra':
        return (
          <svg className="w-full h-full" viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={`bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#11131e" />
                <stop offset="100%" stopColor="#1c1f36" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill={`url(#bg-${uid})`} />
            {/* Perspective coordinate plane */}
            <g stroke="#64748b" strokeWidth="0.8" strokeOpacity="0.25">
              <line x1="70" y1="176" x2="340" y2="176" />
              <line x1="120" y1="205" x2="120" y2="32" />
              <line x1="120" y1="176" x2="54" y2="208" />
              <line x1="170" y1="176" x2="170" y2="50" strokeDasharray="2 4" />
              <line x1="220" y1="176" x2="220" y2="50" strokeDasharray="2 4" />
              <line x1="270" y1="176" x2="270" y2="50" strokeDasharray="2 4" />
            </g>
            {/* Eigenvector transformation */}
            <path d="M 120 176 L 260 72" stroke="#818cf8" strokeWidth="2.2" />
            <circle cx="260" cy="72" r="4" fill="#e0e7ff" />
            <path d="M 120 176 L 292 134" stroke="#38bdf8" strokeWidth="1.8" strokeDasharray="4 3" />
            <circle cx="292" cy="134" r="3.5" fill="#7dd3fc" />
            <line x1="260" y1="72" x2="260" y2="146" stroke="#a5b4fc" strokeWidth="1" strokeDasharray="2 3" strokeOpacity="0.65" />
            <text x="270" y="68" fill="#c7d2fe" fontSize="10" fontFamily="JetBrains Mono">v₁ = λ₁u₁</text>
            <text x="298" y="132" fill="#7dd3fc" fontSize="9.5" fontFamily="JetBrains Mono">Ax = b</text>
            <text x="24" y="202" fill="#94a3b8" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.65">A = U Σ Vᵀ</text>
          </svg>
        );

      case 'calculus-curve':
        return (
          <svg className="w-full h-full" viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={`bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#0d101d" />
                <stop offset="100%" stopColor="#1b1838" />
              </linearGradient>
              <linearGradient id={`area-${uid}`} x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#818cf8" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#818cf8" stopOpacity="0.02" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill={`url(#bg-${uid})`} />
            <g stroke="#ffffff" strokeWidth="0.6" strokeOpacity="0.06">
              <line x1="50" y1="0" x2="50" y2="225" />
              <line x1="125" y1="0" x2="125" y2="225" />
              <line x1="200" y1="0" x2="200" y2="225" />
              <line x1="275" y1="0" x2="275" y2="225" />
              <line x1="350" y1="0" x2="350" y2="225" />
              <line x1="0" y1="65" x2="400" y2="65" />
              <line x1="0" y1="125" x2="400" y2="125" />
              <line x1="0" y1="180" x2="400" y2="180" />
            </g>
            {/* Shaded Riemann area under curve */}
            <path
              d="M 110 180 L 110 132 C 138 78 166 64 200 74 C 234 84 256 126 285 132 L 285 180 Z"
              fill={`url(#area-${uid})`}
            />
            {/* Main smooth function curve */}
            <path
              d="M 38 172 C 102 172 135 54 200 74 C 262 94 282 158 364 62"
              stroke="#a5b4fc"
              strokeWidth="2.2"
              fill="none"
            />
            {/* Tangent line at inflection point */}
            <line x1="154" y1="54" x2="246" y2="94" stroke="#fb7185" strokeWidth="1.4" strokeDasharray="3 3" />
            <circle cx="200" cy="74" r="4" fill="#ffffff" stroke="#818cf8" strokeWidth="2" />
            <text x="252" y="96" fill="#fda4af" fontSize="9.5" fontFamily="JetBrains Mono">dy/dx</text>
            <text x="24" y="202" fill="#c7d2fe" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.7">∫ f(x) dx</text>
          </svg>
        );

      case 'cyber-security':
        return (
          <svg className="w-full h-full" viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={`bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#071210" />
                <stop offset="55%" stopColor="#0d1b1e" />
                <stop offset="100%" stopColor="#111827" />
              </linearGradient>
              <radialGradient id={`glow-${uid}`} cx="50%" cy="48%" r="50%">
                <stop offset="0%" stopColor="#10b981" stopOpacity="0.24" />
                <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
              </radialGradient>
            </defs>
            <rect width="400" height="225" fill={`url(#bg-${uid})`} />
            <rect width="400" height="225" fill={`url(#glow-${uid})`} />
            {/* Architectural network grid */}
            <g stroke="#34d399" strokeOpacity="0.07" strokeWidth="0.8">
              <line x1="60" y1="0" x2="60" y2="225" />
              <line x1="130" y1="0" x2="130" y2="225" />
              <line x1="200" y1="0" x2="200" y2="225" />
              <line x1="270" y1="0" x2="270" y2="225" />
              <line x1="340" y1="0" x2="340" y2="225" />
              <line x1="0" y1="56" x2="400" y2="56" />
              <line x1="0" y1="112" x2="400" y2="112" />
              <line x1="0" y1="168" x2="400" y2="168" />
            </g>
            {/* Radar rings */}
            <circle cx="200" cy="108" r="76" stroke="#10b981" strokeWidth="0.9" strokeOpacity="0.22" strokeDasharray="3 5" />
            <circle cx="200" cy="108" r="52" stroke="#34d399" strokeWidth="1" strokeOpacity="0.32" />
            {/* Central shield geometry */}
            <path
              d="M 200 62 L 234 76 L 234 110 C 234 134 218 150 200 158 C 182 150 166 134 166 110 L 166 76 Z"
              fill="#10b981"
              fillOpacity="0.1"
              stroke="#34d399"
              strokeWidth="1.5"
            />
            <path
              d="M 189 109 L 197 117 L 213 99"
              stroke="#a7f3d0"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* Side telemetry packet traces */}
            <path d="M 32 112 L 96 112 L 108 92 L 122 128 L 136 112 L 154 112" stroke="#6ee7b7" strokeWidth="1.3" strokeOpacity="0.65" />
            <path d="M 246 112 L 266 112 L 278 96 L 292 124 L 306 112 L 368 112" stroke="#818cf8" strokeWidth="1.3" strokeOpacity="0.65" />
            <circle cx="96" cy="112" r="3" fill="#34d399" />
            <circle cx="306" cy="112" r="3" fill="#818cf8" />
            <text x="24" y="202" fill="#6ee7b7" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.75">
              nmap -sV · tcp/443
            </text>
            <text x="294" y="202" fill="#a7f3d0" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.65">
              SHA-256 · LAB
            </text>
          </svg>
        );

      case 'quantum-wave':
        return (
          <svg className="w-full h-full" viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={`bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#090b14" />
                <stop offset="100%" stopColor="#171936" />
              </linearGradient>
              <radialGradient id={`glow-${uid}`} cx="50%" cy="50%" r="48%">
                <stop offset="0%" stopColor="#818cf8" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#818cf8" stopOpacity="0" />
              </radialGradient>
            </defs>
            <rect width="400" height="225" fill={`url(#bg-${uid})`} />
            <rect width="400" height="225" fill={`url(#glow-${uid})`} />
            <circle cx="200" cy="112" r="28" stroke="#c7d2fe" strokeWidth="1.1" strokeOpacity="0.75" />
            <circle cx="200" cy="112" r="56" stroke="#a5b4fc" strokeWidth="1" strokeOpacity="0.45" strokeDasharray="4 4" />
            <circle cx="200" cy="112" r="88" stroke="#818cf8" strokeWidth="0.9" strokeOpacity="0.28" />
            <circle cx="200" cy="112" r="122" stroke="#6366f1" strokeWidth="0.8" strokeOpacity="0.18" />
            <line x1="60" y1="112" x2="340" y2="112" stroke="#818cf8" strokeOpacity="0.15" />
            <circle cx="200" cy="112" r="4.5" fill="#ffffff" />
            <text x="24" y="202" fill="#c7d2fe" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.7">|Ψ⟩ = α|0⟩ + β|1⟩</text>
            <text x="292" y="202" fill="#a5b4fc" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.65">Δx·Δp ≥ ℏ/2</text>
          </svg>
        );

      case 'classical-mechanics':
        return (
          <svg className="w-full h-full" viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={`bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#0f172a" />
                <stop offset="100%" stopColor="#172554" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill={`url(#bg-${uid})`} />
            <line x1="200" y1="24" x2="200" y2="178" stroke="#94a3b8" strokeWidth="0.9" strokeDasharray="3 4" strokeOpacity="0.35" />
            <path d="M 200 24 L 286 138" stroke="#cbd5e1" strokeWidth="1.5" strokeOpacity="0.75" />
            <circle cx="200" cy="24" r="3.5" fill="#e2e8f0" />
            <circle cx="286" cy="138" r="13" fill="#38bdf8" fillOpacity="0.22" stroke="#7dd3fc" strokeWidth="1.5" />
            <circle cx="286" cy="138" r="5" fill="#e0f2fe" />
            <path d="M 114 138 Q 200 182 286 138" stroke="#38bdf8" strokeWidth="1.2" strokeDasharray="3 3" strokeOpacity="0.55" />
            <text x="24" y="202" fill="#bae6fd" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.7">F = ma = dP/dt</text>
            <text x="305" y="156" fill="#7dd3fc" fontSize="9.5" fontFamily="JetBrains Mono">mg sin θ</text>
          </svg>
        );

      case 'chemistry-lattice':
        return (
          <svg className="w-full h-full" viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={`bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#071e1e" />
                <stop offset="100%" stopColor="#132035" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill={`url(#bg-${uid})`} />
            <g stroke="#2dd4bf" strokeWidth="1.3" strokeOpacity="0.65">
              <polygon points="122,76 160,54 198,76 198,120 160,142 122,120" fill="#14b8a6" fillOpacity="0.06" />
              <polygon points="198,76 236,54 274,76 274,120 236,142 198,120" fill="#14b8a6" fillOpacity="0.06" />
            </g>
            <circle cx="160" cy="54" r="3.5" fill="#99f6e4" />
            <circle cx="198" cy="76" r="4.5" fill="#ffffff" />
            <circle cx="236" cy="54" r="3.5" fill="#99f6e4" />
            <circle cx="160" cy="142" r="3.5" fill="#99f6e4" />
            <circle cx="198" cy="120" r="4" fill="#5eead4" />
            <circle cx="236" cy="142" r="3.5" fill="#99f6e4" />
            <text x="24" y="202" fill="#5eead4" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.7">ΔG = ΔH − TΔS</text>
            <text x="312" y="202" fill="#99f6e4" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.65">sp² Lattice</text>
          </svg>
        );

      case 'robotics-kinetics':
        return (
          <svg className="w-full h-full" viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={`bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#141418" />
                <stop offset="100%" stopColor="#231f2e" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill={`url(#bg-${uid})`} />
            <line x1="78" y1="176" x2="162" y2="108" stroke="#f59e0b" strokeWidth="2.8" strokeLinecap="round" />
            <line x1="162" y1="108" x2="262" y2="72" stroke="#fbbf24" strokeWidth="2.2" strokeLinecap="round" />
            <line x1="262" y1="72" x2="314" y2="102" stroke="#fde68a" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="78" cy="176" r="8" fill="#18181b" stroke="#f59e0b" strokeWidth="2" />
            <circle cx="162" cy="108" r="5.5" fill="#fef3c7" />
            <circle cx="262" cy="72" r="4.5" fill="#fef3c7" />
            <circle cx="314" cy="102" r="3.5" fill="#ffffff" />
            <text x="24" y="202" fill="#fcd34d" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.75">ẋ = J(q)·q̇</text>
            <text x="292" y="202" fill="#fde68a" fontSize="9.5" fontFamily="JetBrains Mono" opacity="0.65">DH Frames</text>
          </svg>
        );

      case 'data-systems':
      case 'os-kernel':
      case 'distributed-nodes':
      default:
        return (
          <svg className="w-full h-full" viewBox="0 0 400 225" fill="none" preserveAspectRatio="xMidYMid slice">
            <defs>
              <linearGradient id={`bg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#0c101c" />
                <stop offset="100%" stopColor="#191d36" />
              </linearGradient>
            </defs>
            <rect width="400" height="225" fill={`url(#bg-${uid})`} />
            <rect x="44" y="52" width="84" height="38" rx="6" stroke="#818cf8" strokeWidth="1.1" fill="#1e1b4b" fillOpacity="0.45" />
            <rect x="158" y="52" width="84" height="38" rx="6" stroke="#818cf8" strokeWidth="1.1" fill="#1e1b4b" fillOpacity="0.45" />
            <rect x="272" y="52" width="84" height="38" rx="6" stroke="#818cf8" strokeWidth="1.1" fill="#1e1b4b" fillOpacity="0.45" />
            <line x1="86" y1="90" x2="86" y2="138" stroke="#818cf8" strokeWidth="1" strokeDasharray="3 3" strokeOpacity="0.6" />
            <line x1="200" y1="90" x2="200" y2="138" stroke="#818cf8" strokeWidth="1" strokeDasharray="3 3" strokeOpacity="0.6" />
            <line x1="314" y1="90" x2="314" y2="138" stroke="#818cf8" strokeWidth="1" strokeDasharray="3 3" strokeOpacity="0.6" />
            <rect x="44" y="138" width="312" height="30" rx="6" stroke="#6366f1" strokeWidth="1.2" fill="#312e81" fillOpacity="0.3" />
            <text x="68" y="75" fill="#e0e7ff" fontSize="9.5" fontFamily="JetBrains Mono">Leader</text>
            <text x="182" y="75" fill="#c7d2fe" fontSize="9.5" fontFamily="JetBrains Mono">Node 2</text>
            <text x="296" y="75" fill="#c7d2fe" fontSize="9.5" fontFamily="JetBrains Mono">Node 3</text>
            <text x="152" y="157" fill="#e0e7ff" fontSize="9.5" fontFamily="JetBrains Mono">Replicated Log</text>
          </svg>
        );
    }
  };

  return (
    <div className={`relative overflow-hidden bg-zinc-950 select-none ${className}`}>
      <div className="w-full h-full transition-transform duration-500 ease-out group-hover:scale-[1.03]">
        {renderPattern()}
      </div>

      {/* Subtle architectural vignette */}
      <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/65 via-transparent to-zinc-950/35 pointer-events-none" />

      {/* Minimal editorial corner typography (unboxed, high-contrast over scrim) */}
      {showBadge && (
        <div className="absolute top-3 inset-x-3.5 flex items-center justify-between gap-2 pointer-events-none">
          <span className="text-[11px] font-medium tracking-wide text-white/85 truncate drop-shadow-xs">
            {institution}
          </span>
          <span className="text-[11px] font-mono font-semibold tracking-tight text-indigo-200 shrink-0 bg-zinc-950/50 backdrop-blur-xs px-1.5 py-0.5 rounded">
            {code}
          </span>
        </div>
      )}
    </div>
  );
};
