/* ============================================================================
   Academic: paper that expects a pencil.

   Ruling is part of the paper here, not an overlay the reader turns on. A lab
   notebook has a margin and a header rule; engineering paper has a millimetre
   grid with a heavier centimetre line; a blue book has a name block. Those are
   painted by the renderer from the recipe, so a "graph paper" page is graph
   paper even where the PDF has no ruling of its own.
   ========================================================================== */

module.exports = [
  {
    id: 'academic-scientific-notebook',
    name: 'Scientific Notebook',
    category: 'academic',
    blurb: 'Fine rule, hard margin, punched for a binder.',
    tags: ['science', 'ruled', 'margin', 'binder'],
    paint: {
      base: '#f6f4ee',
      ink: '#26282b',
      fiber: 0.12,
      fiberAngle: 0,
      mottle: 0.14,
      speck: 0.04,
      tooth: 0.26,
      vignette: 0.1,
      wash: ['#faf8f3', '#eeeae1'],
      lines: { color: 'rgba(78, 110, 150, 0.32)', pitch: 28, weight: 1 },
      margin: { color: 'rgba(176, 84, 76, 0.4)', width: 0.11 },
      holes: { count: 3, color: 'rgba(120, 122, 126, 0.5)' }
    }
  },
  {
    id: 'academic-laboratory-notebook',
    name: 'Laboratory Notebook',
    category: 'academic',
    blurb: 'Ruled and numbered, with a heavier header rule for a dated entry.',
    tags: ['lab', 'ruled', 'numbered', 'header'],
    paint: {
      base: '#f4f2ea',
      ink: '#232527',
      fiber: 0.18,
      fiberAngle: 4,
      mottle: 0.2,
      speck: 0.06,
      tooth: 0.3,
      vignette: 0.12,
      wash: ['#f8f6f0', '#e9e5da'],
      lines: { color: 'rgba(72, 84, 104, 0.3)', pitch: 30, weight: 1 },
      header: { color: 'rgba(176, 84, 76, 0.42)', weight: 2 }
    }
  },
  {
    id: 'academic-graph',
    name: 'Graph Paper',
    category: 'academic',
    blurb: 'Five-millimetre squares, pale enough to draw over.',
    tags: ['graph', 'grid', 'squares', 'maths'],
    paint: {
      base: '#fbfbf8',
      ink: '#232326',
      fiber: 0.1,
      fiberAngle: 0,
      mottle: 0.1,
      speck: 0.03,
      tooth: 0.22,
      vignette: 0.08,
      wash: ['#fdfdfa', '#f1f1eb'],
      grid: { color: 'rgba(92, 140, 168, 0.34)', pitch: 24, weight: 1 }
    }
  },
  {
    id: 'academic-engineering-grid',
    name: 'Engineering Grid',
    category: 'academic',
    blurb: 'Millimetre fine, centimetre heavy. The paper a drawing is dimensioned on.',
    tags: ['engineering', 'grid', 'drafting', 'mm'],
    paint: {
      base: '#f7f8f4',
      ink: '#22261f',
      fiber: 0.12,
      fiberAngle: 90,
      mottle: 0.12,
      speck: 0.04,
      tooth: 0.24,
      vignette: 0.1,
      wash: ['#fbfcf8', '#eceded'],
      grid: { color: 'rgba(108, 138, 112, 0.22)', pitch: 16, weight: 1, major: { every: 5, color: 'rgba(96, 126, 132, 0.34)', weight: 1.4 } }
    }
  },
  {
    id: 'academic-mathematical',
    name: 'Mathematical Notebook',
    category: 'academic',
    blurb: 'Dot grid at proof scale, with a faint left rule for a numbering column.',
    tags: ['maths', 'dots', 'proof', 'notation'],
    paint: {
      base: '#fcfbf7',
      ink: '#242220',
      fiber: 0.1,
      fiberAngle: 0,
      mottle: 0.12,
      speck: 0.03,
      tooth: 0.24,
      vignette: 0.1,
      wash: ['#fefdf9', '#f2f1ea'],
      dots: { color: 'rgba(120, 116, 108, 0.5)', pitch: 22, size: 1.1 },
      margin: { color: 'rgba(120, 116, 108, 0.28)', width: 0.08 }
    }
  },
  {
    id: 'academic-exam-book',
    name: 'Exam Blue Book',
    category: 'academic',
    blurb: 'Cheap ruled stock with a name block, the way a blue book actually looks.',
    tags: ['exam', 'blue book', 'ruled', 'form'],
    paint: {
      base: '#f2f2ec',
      ink: '#25272a',
      fiber: 0.2,
      fiberAngle: 0,
      mottle: 0.22,
      speck: 0.08,
      tooth: 0.32,
      vignette: 0.14,
      wash: ['#f7f7f2', '#e6e6de'],
      lines: { color: 'rgba(88, 96, 112, 0.3)', pitch: 26, weight: 1 },
      header: { color: 'rgba(88, 96, 112, 0.36)', weight: 1.4, nameBlock: true }
    }
  }
];
