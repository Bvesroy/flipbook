/* ============================================================================
   Vintage: paper that has already been somewhere.

   These are the stocks people bring to a journal because the age is the point.
   Every recipe here is painted procedurally — a base wash, a fibre direction, a
   mottle field, a speck field and a vignette — so the whole family works with no
   network, no image files and no download step.
   ========================================================================== */

module.exports = [
  {
    id: 'vintage-aged-yellow',
    name: 'Aged Yellow',
    category: 'vintage',
    blurb: 'Newsprint stock that spent a summer in a drawer. Warm, slightly brittle.',
    tags: ['aged', 'yellow', 'newsprint', 'warm'],
    paint: {
      base: '#efe2bd',
      ink: '#3a3122',
      fiber: 0.42,
      fiberAngle: 6,
      mottle: 0.5,
      speck: 0.16,
      tooth: 0.44,
      vignette: 0.26,
      wash: ['#f6ecd0', '#e4d3a6']
    }
  },
  {
    id: 'vintage-antique-parchment',
    name: 'Antique Parchment',
    category: 'vintage',
    blurb: 'Animal-skin smooth with a butter tone and a soft, uneven surface.',
    tags: ['parchment', 'vellum', 'antique', 'smooth'],
    paint: {
      base: '#f0e2c2',
      ink: '#453422',
      fiber: 0.18,
      fiberAngle: 24,
      mottle: 0.62,
      speck: 0.07,
      tooth: 0.22,
      vignette: 0.34,
      wash: ['#f7ecd2', '#ddc9a1']
    }
  },
  {
    id: 'vintage-old-diary',
    name: 'Old Diary',
    category: 'vintage',
    blurb: 'The paper of a pocket notebook: greyed cream, faint ruling, softened corners.',
    tags: ['diary', 'notebook', 'grey', 'ruled'],
    paint: {
      base: '#e9e0cd',
      ink: '#39322a',
      fiber: 0.3,
      fiberAngle: 2,
      mottle: 0.4,
      speck: 0.1,
      tooth: 0.38,
      vignette: 0.28,
      wash: ['#f1e9d8', '#d9cdb4'],
      lines: { color: 'rgba(96, 110, 132, 0.34)', pitch: 30, weight: 1 }
    }
  },
  {
    id: 'vintage-recycled-brown',
    name: 'Recycled Brown',
    category: 'vintage',
    blurb: 'Unbleached pulp with visible inclusions. Kraft, not cardboard.',
    tags: ['recycled', 'kraft', 'brown', 'fibrous'],
    paint: {
      base: '#d9c4a1',
      ink: '#33281c',
      fiber: 0.68,
      fiberAngle: 12,
      mottle: 0.58,
      speck: 0.3,
      tooth: 0.62,
      vignette: 0.3,
      wash: ['#e3cfae', '#c8ae88']
    }
  },
  {
    id: 'vintage-manuscript',
    name: 'Vintage Manuscript',
    category: 'vintage',
    blurb: 'Wide-margin manuscript stock, faintly foxed, ready for an ink pen.',
    tags: ['manuscript', 'writing', 'foxed', 'margin'],
    paint: {
      base: '#f2e8cf',
      ink: '#3d3527',
      fiber: 0.26,
      fiberAngle: 16,
      mottle: 0.46,
      speck: 0.14,
      tooth: 0.3,
      vignette: 0.3,
      wash: ['#f8f0da', '#e3d5b2'],
      margin: { color: 'rgba(150, 84, 62, 0.35)', width: 0.09 }
    }
  },
  {
    id: 'vintage-foxed-ledger',
    name: 'Foxed Ledger',
    category: 'vintage',
    blurb: 'Account-book paper with the salt-and-pepper spots humidity leaves behind.',
    tags: ['ledger', 'foxed', 'spots', 'account'],
    paint: {
      base: '#e7dcc0',
      ink: '#3a3122',
      fiber: 0.34,
      fiberAngle: 0,
      mottle: 0.54,
      speck: 0.42,
      tooth: 0.4,
      vignette: 0.32,
      wash: ['#efe6cc', '#d6c8a6'],
      grid: { color: 'rgba(120, 120, 100, 0.22)', pitch: 34, weight: 1 }
    }
  }
];
