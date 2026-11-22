/* ============================================================================
   Creative: paper with tooth.

   These are the stocks where the surface is the subject: a watercolour block
   with cold-press dimple, a handmade sheet with a deckle edge and visible pulp,
   linen with a weave you can feel through the stylus. The recipes push fibre,
   mottle and tooth far harder than the other families and rely on the edge and
   thickness controls to sell the sheet.
   ========================================================================== */

module.exports = [
  {
    id: 'creative-watercolor',
    name: 'Watercolour Paper',
    category: 'creative',
    blurb: 'Cold-press dimple: even, pillowy, and thirsty.',
    tags: ['watercolour', 'cold press', 'dimple', 'paint'],
    paint: {
      base: '#fbfaf4',
      ink: '#22262b',
      fiber: 0.3,
      fiberAngle: 0,
      mottle: 0.34,
      speck: 0.06,
      tooth: 0.72,
      vignette: 0.14,
      wash: ['#ffffff', '#f0efe6'],
      dimple: { color: 'rgba(150, 152, 148, 0.22)', pitch: 9, radius: 4 }
    }
  },
  {
    id: 'creative-handmade',
    name: 'Handmade Paper',
    category: 'creative',
    blurb: 'Pulp left in the sheet: uneven tone, soft fibres, a deckle edge.',
    tags: ['handmade', 'pulp', 'deckle', 'uneven'],
    paint: {
      base: '#f3ecd8',
      ink: '#2b2720',
      fiber: 0.74,
      fiberAngle: 36,
      mottle: 0.72,
      speck: 0.2,
      tooth: 0.58,
      vignette: 0.24,
      wash: ['#f9f3e2', '#e6dcc2'],
      fibres: { count: 26, color: 'rgba(120, 106, 82, 0.22)' }
    }
  },
  {
    id: 'creative-linen',
    name: 'Linen Paper',
    category: 'creative',
    blurb: 'A visible weave, tight and regular, like a good book endpaper.',
    tags: ['linen', 'weave', 'textile', 'book'],
    paint: {
      base: '#f2eee2',
      ink: '#282520',
      fiber: 0.5,
      fiberAngle: 45,
      mottle: 0.24,
      speck: 0.08,
      tooth: 0.46,
      vignette: 0.16,
      wash: ['#f8f4ea', '#e6e1d2'],
      weave: { color: 'rgba(126, 120, 104, 0.2)', pitch: 6 }
    }
  },
  {
    id: 'creative-rough-sketch',
    name: 'Rough Sketchbook',
    category: 'creative',
    blurb: 'Toothy cartridge paper that grabs graphite instead of smearing it.',
    tags: ['sketch', 'tooth', 'graphite', 'cartridge'],
    paint: {
      base: '#f6f3e8',
      ink: '#26241f',
      fiber: 0.46,
      fiberAngle: 20,
      mottle: 0.4,
      speck: 0.14,
      tooth: 0.8,
      vignette: 0.18,
      wash: ['#fbf9f0', '#eae5d6']
    }
  },
  {
    id: 'creative-scrapbook',
    name: 'Scrapbook Textures',
    category: 'creative',
    blurb: 'Old album leaf: glue ghosts, tape stains, a pressed-flower outline.',
    tags: ['scrapbook', 'album', 'stains', 'collage'],
    paint: {
      base: '#efe6cf',
      ink: '#2e2a22',
      fiber: 0.4,
      fiberAngle: 14,
      mottle: 0.68,
      speck: 0.24,
      tooth: 0.44,
      vignette: 0.3,
      wash: ['#f6eed9', '#e0d3b4'],
      stains: { count: 4, color: 'rgba(158, 132, 96, 0.16)' }
    }
  },
  {
    id: 'creative-cotton-rag',
    name: 'Cotton Rag',
    category: 'creative',
    blurb: 'Heavy, soft, almost no grain — the paper a print is proofed on.',
    tags: ['cotton', 'rag', 'heavy', 'print'],
    paint: {
      base: '#fbf9f2',
      ink: '#232420',
      fiber: 0.22,
      fiberAngle: 60,
      mottle: 0.2,
      speck: 0.05,
      tooth: 0.34,
      vignette: 0.12,
      wash: ['#ffffff', '#f1eee3'],
      deckle: { color: 'rgba(196, 186, 162, 0.4)', depth: 0.02 }
    }
  }
];
