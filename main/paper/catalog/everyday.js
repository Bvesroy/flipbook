/* ============================================================================
   Everyday: the stock most pages actually want.

   This family is deliberately quiet. The point of ruled, dotted or blank paper is
   that it disappears behind the reading; the recipes therefore carry almost no
   mottle and put their identity in the ruling instead.
   ========================================================================== */

module.exports = [
  {
    id: 'everyday-white-ruled',
    name: 'White Ruled',
    category: 'everyday',
    blurb: 'Clean white stock with a light rule. The default notebook page.',
    tags: ['white', 'ruled', 'notebook', 'clean'],
    paint: {
      base: '#fdfdfb',
      ink: '#1f2023',
      fiber: 0.08,
      fiberAngle: 0,
      mottle: 0.08,
      speck: 0.02,
      tooth: 0.18,
      vignette: 0.06,
      wash: ['#ffffff', '#f5f5f1'],
      lines: { color: 'rgba(96, 116, 140, 0.28)', pitch: 28, weight: 1 }
    }
  },
  {
    id: 'everyday-cream-ruled',
    name: 'Cream Ruled',
    category: 'everyday',
    blurb: 'Warm cream, so a long page is easier on the eye than white.',
    tags: ['cream', 'ruled', 'warm', 'reading'],
    paint: {
      base: '#f8f2e4',
      ink: '#2a2620',
      fiber: 0.14,
      fiberAngle: 0,
      mottle: 0.14,
      speck: 0.04,
      tooth: 0.22,
      vignette: 0.1,
      wash: ['#fbf6ea', '#efe7d6'],
      lines: { color: 'rgba(104, 112, 128, 0.26)', pitch: 28, weight: 1 }
    }
  },
  {
    id: 'everyday-dotted',
    name: 'Dotted Paper',
    category: 'everyday',
    blurb: 'A dot grid that guides a heading without ruling the page.',
    tags: ['dots', 'bullet', 'grid', 'quiet'],
    paint: {
      base: '#fcfcf9',
      ink: '#212226',
      fiber: 0.08,
      fiberAngle: 0,
      mottle: 0.1,
      speck: 0.03,
      tooth: 0.18,
      vignette: 0.06,
      wash: ['#ffffff', '#f4f4f0'],
      dots: { color: 'rgba(110, 112, 118, 0.42)', pitch: 24, size: 1.1 }
    }
  },
  {
    id: 'everyday-blank',
    name: 'Blank Paper',
    category: 'everyday',
    blurb: 'No ruling at all. For drawings, pasted pages and long letters.',
    tags: ['blank', 'plain', 'drawing', 'letter'],
    paint: {
      base: '#fdfdfa',
      ink: '#1e1f21',
      fiber: 0.06,
      fiberAngle: 0,
      mottle: 0.06,
      speck: 0.02,
      tooth: 0.14,
      vignette: 0.05,
      wash: ['#ffffff', '#f6f6f2']
    }
  },
  {
    id: 'everyday-college-ruled',
    name: 'College-Ruled',
    category: 'everyday',
    blurb: 'Narrow rule, thin margin — more words on the page.',
    tags: ['college', 'ruled', 'narrow', 'margin'],
    paint: {
      base: '#fcfcf8',
      ink: '#202124',
      fiber: 0.1,
      fiberAngle: 0,
      mottle: 0.1,
      speck: 0.03,
      tooth: 0.2,
      vignette: 0.08,
      wash: ['#fefefb', '#f3f3ee'],
      lines: { color: 'rgba(94, 118, 148, 0.3)', pitch: 23, weight: 1 },
      margin: { color: 'rgba(176, 96, 88, 0.34)', width: 0.1 }
    }
  },
  {
    id: 'everyday-legal-pad',
    name: 'Legal Pad',
    category: 'everyday',
    blurb: 'Canary yellow with a green rule and a double red margin.',
    tags: ['legal', 'yellow', 'ruled', 'pad'],
    paint: {
      base: '#f4ecba',
      ink: '#33321f',
      fiber: 0.18,
      fiberAngle: 0,
      mottle: 0.18,
      speck: 0.05,
      tooth: 0.24,
      vignette: 0.12,
      wash: ['#f8f1c6', '#e9df9f'],
      lines: { color: 'rgba(84, 122, 96, 0.34)', pitch: 26, weight: 1 },
      margin: { color: 'rgba(178, 82, 70, 0.42)', width: 0.12, double: true }
    }
  }
];
