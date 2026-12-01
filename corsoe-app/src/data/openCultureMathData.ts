import type { Course } from '../types/index.ts';

export const OPEN_CULTURE_MATH_URL = 'https://www.openculture.com/math_free_courses';

export const OPEN_CULTURE_MATH_COURSES: Course[] = [
  {
    "id": "oc-math-01-a-first-course-in-linear-algebra",
    "code": "MATH-01",
    "title": "A First Course in Linear Algebra",
    "description": "Foundational UNSW lecture series covering vectors, matrices, linear transformations, determinants, eigenvalues, orthogonality, and geometric applications.",
    "category": "math",
    "subtopic": "Linear Algebra",
    "instructor": "Prof. N.J. Wildberger",
    "institution": "UNSW Sydney",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 18,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL44B6B54CBF6A72DF",
    "playlistId": "PL44B6B54CBF6A72DF",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in A First Course in Linear Algebra",
      "Master core theorems, derivations, and problem-solving methods in Linear Algebra",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "WildLinAlg1: Introduction to Linear Algebra",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "ndWqKOJ9DgQ"
      },
      {
        "id": 2,
        "title": "WildLinAlg2: Geometry with vectors",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "a3UFeskaXuY"
      },
      {
        "id": 3,
        "title": "WildLinAlg3: Center of mass and barycentric coordinates",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "u_daljE2KF4"
      },
      {
        "id": 4,
        "title": "WildLinAlg4: Area and volume",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "4if_2e8HLMw"
      },
      {
        "id": 5,
        "title": "WildLinAlg5:Change of coordinates and determinants",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "pXzoF2HlAps"
      },
      {
        "id": 6,
        "title": "WildLinAlg7: More applications of 2x2 matrices",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "0bBkttjmm1o"
      },
      {
        "id": 7,
        "title": "WildLinAlg10: Equations of lines and planes in 3D",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "WxtfEv7Pm4I"
      },
      {
        "id": 8,
        "title": "WildLinAlg12: Generalized dilations and eigenvectors",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "p2OJexoBA9E"
      },
      {
        "id": 9,
        "title": "Solving a system of linear equations | Geometric Linear Algebra 13 | NJ Wildberger",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "u-AhI4gNB_E"
      },
      {
        "id": 10,
        "title": "WildLinAlg14: More row reduction with parameters",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "IObburP2V6g"
      },
      {
        "id": 11,
        "title": "WildLinAlg15: Applications of row reduction (Gaussian elimination)",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "7EvWLHMCNfw"
      },
      {
        "id": 12,
        "title": "WildLinAlg16: Applications of row reduction II",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "LytqfhP4-n4"
      },
      {
        "id": 13,
        "title": "WildLinAlg17: Rank and Nullity of a Linear Transformation",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "Egja8be2jQc"
      },
      {
        "id": 14,
        "title": "The geometry of a system of linear equations | Geometric Linear Algebra 18 | NJ Wildberger",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "1UcGObDUluM"
      },
      {
        "id": 15,
        "title": "Linear algebra with polynomials | Geometric Linear Algebra 19 | NJ Wildberger",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "JpPNzdlXVYw"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.86,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 1,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-02-against-all-odds-inside-statistics",
    "code": "MATH-02",
    "title": "Against All Odds: Inside Statistics",
    "description": "Annenberg Learner video series hosted by Harvard geneticist Pardis Sabeti exploring real-world data collection, distributions, regression, sampling, and statistical inference.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Pardis Sabeti",
    "institution": "Harvard University",
    "platform": "Harvard University",
    "difficulty": "Introductory",
    "durationHours": 14,
    "lectureCount": 3,
    "sourceUrl": "https://www.openculture.com/2014/01/a-gentle-introduction-to-statistics-hosted-by-harvard-geneticist.html",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Against All Odds: Inside Statistics",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Against All Odds: Inside Statistics — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 2,
        "title": "Against All Odds: Inside Statistics — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 3,
        "title": "Against All Odds: Inside Statistics — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Probability & Statistics"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.87,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 2,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-03-algebraic-topology-a-beginner-s-course",
    "code": "MATH-03",
    "title": "Algebraic Topology: A Beginner’s Course",
    "description": "Intuitive introduction to algebraic topology covering surfaces, Euler characteristic, knots, fundamental groups, homotopy, homology, and simplicial complexes.",
    "category": "math",
    "subtopic": "Geometry & Topology",
    "instructor": "Prof. N.J. Wildberger",
    "institution": "UNSW Sydney",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 22,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL41FDABC6AA085E78",
    "playlistId": "PL41FDABC6AA085E78",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Proof-based undergraduate mathematics",
      "Multivariable calculus & linear algebra"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Algebraic Topology: A Beginner’s Course",
      "Master core theorems, derivations, and problem-solving methods in Geometry & Topology",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "AlgTop0: Introduction to Algebraic Topology",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "kdpbfOzkJzI"
      },
      {
        "id": 2,
        "title": "AlgTop1: One-dimensional objects",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "Xy822CJZwRg"
      },
      {
        "id": 3,
        "title": "AlgTop2: Homeomorphism and the group structure on a circle",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "-ypicun4AbM"
      },
      {
        "id": 4,
        "title": "AlgTop3: Two-dimensional surfaces: the sphere",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "tv0XlHfX9r0"
      },
      {
        "id": 5,
        "title": "AlgTop4: More on the sphere",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "GQ0torqFx8Y"
      },
      {
        "id": 6,
        "title": "AlgTop5: Two-dimensional objects- the torus and genus",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "4U9XzZjxMFI"
      },
      {
        "id": 7,
        "title": "AlgTop6: Non-orientable surfaces---the Mobius band",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "vlcdqPWg34k"
      },
      {
        "id": 8,
        "title": "AlgTop7: The Klein bottle and projective plane",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "ibg5KiG46nk"
      },
      {
        "id": 9,
        "title": "AlgTop8: Polyhedra and Euler's formula",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "IY1VyUb44yE"
      },
      {
        "id": 10,
        "title": "AlgTop9: Applications of Euler's formula and graphs",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "WxXg49jLkWc"
      },
      {
        "id": 11,
        "title": "AlgTop10: More on graphs and Euler's formula",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "AfSBSucXFDM"
      },
      {
        "id": 12,
        "title": "AlgTop11: Rational curvature, winding and turning",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "TNoyghWy1fc"
      },
      {
        "id": 13,
        "title": "AlgTop12: Duality for polygons and the Fundamental Theorem of Algebra",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "5wqkkxoXjbE"
      },
      {
        "id": 14,
        "title": "AlgTop13: More applications of winding numbers",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "psIOW6nCPRc"
      },
      {
        "id": 15,
        "title": "AlgTop14: The Ham Sandwich theorem and the continuum",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "BrBpvQPmR_M"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.88,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 3,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-04-applied-linear-algebra",
    "code": "MATH-04",
    "title": "Applied Linear Algebra",
    "description": "Open courseware from Waterloo connecting linear systems, vector spaces, inner products, diagonalization, and spectral decomposition to engineering and computational applications.",
    "category": "math",
    "subtopic": "Linear Algebra",
    "instructor": "University of Waterloo Faculty",
    "institution": "University of Waterloo",
    "platform": "Open Culture",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 3,
    "sourceUrl": "http://open.math.uwaterloo.ca/4?gid=314",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Applied Linear Algebra",
      "Master core theorems, derivations, and problem-solving methods in Linear Algebra",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Applied Linear Algebra — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Linear Algebra"
      },
      {
        "id": 2,
        "title": "Applied Linear Algebra — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Linear Algebra"
      },
      {
        "id": 3,
        "title": "Applied Linear Algebra — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Linear Algebra"
      }
    ],
    "year": 2015,
    "language": "English",
    "rating": 4.89,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 4,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-05-basic-statistics",
    "code": "MATH-05",
    "title": "Basic Statistics",
    "description": "Structured MOOC covering descriptive statistics, probability, sampling distributions, confidence intervals, hypothesis testing, correlation, and linear regression.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "University of Amsterdam Faculty",
    "institution": "University of Amsterdam",
    "platform": "Open Culture",
    "difficulty": "Introductory",
    "durationHours": 16,
    "lectureCount": 3,
    "sourceUrl": "https://coursera.pxf.io/x9ja5d",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Basic Statistics",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Basic Statistics — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 2,
        "title": "Basic Statistics — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 3,
        "title": "Basic Statistics — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Probability & Statistics"
      }
    ],
    "year": 2016,
    "language": "English",
    "rating": 4.9,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 5,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-06-introduction-to-calculus",
    "code": "MATH-06",
    "title": "Introduction to Calculus",
    "description": "University of Sydney MOOC building fluency in functions, limits, derivatives, curve sketching, optimization, and integral calculus with worked problem sets.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. David Easdown",
    "institution": "University of Sydney",
    "platform": "Open Culture",
    "difficulty": "Introductory",
    "durationHours": 20,
    "lectureCount": 3,
    "sourceUrl": "https://imp.i384100.net/domGnQ",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Introduction to Calculus",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction to Calculus — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      },
      {
        "id": 2,
        "title": "Introduction to Calculus — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      },
      {
        "id": 3,
        "title": "Introduction to Calculus — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      }
    ],
    "year": 2018,
    "language": "English",
    "rating": 4.91,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 6,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-07-calculus-1",
    "code": "MATH-07",
    "title": "Calculus 1",
    "description": "New York University single-variable calculus lectures covering limits, continuity, differentiation techniques, related rates, optimization, and Riemann integration.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. Matthew Leingang",
    "institution": "NYU",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 28,
    "lectureCount": 3,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL2D50EE0B1DC5453E",
    "playlistId": "PL2D50EE0B1DC5453E",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Calculus 1",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Calculus 1 — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      },
      {
        "id": 2,
        "title": "Calculus 1 — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      },
      {
        "id": 3,
        "title": "Calculus 1 — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.92,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 7,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-08-calculus-revisited-single-variable-calculus-",
    "code": "MATH-08",
    "title": "Calculus Revisited: Single Variable Calculus (1970)",
    "description": "Classic MIT self-study video series by Herb Gross building deep conceptual intuition for derivatives, differentials, chain rule, definite integrals, and transcendental functions.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. Herbert Gross",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 24,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL3B08AE665AB9002A",
    "playlistId": "PL3B08AE665AB9002A",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Calculus Revisited: Single Variable Calculus (1970)",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Preface | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "MFRWDuduuSw"
      },
      {
        "id": 2,
        "title": "Unit I: Lec 1 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "rXOGLlKuvzU"
      },
      {
        "id": 3,
        "title": "Unit I: Lec 2 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "dNyLGmiYQY0"
      },
      {
        "id": 4,
        "title": "Unit I: Lec 3 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "elputTS7tAA"
      },
      {
        "id": 5,
        "title": "Unit I: Lec 4 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "zKtYCGbCfSc"
      },
      {
        "id": 6,
        "title": "Unit I: Lec 5 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "9tYUmwvLyIA"
      },
      {
        "id": 7,
        "title": "Unit I: Lec 6 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "cm0io4R0tOM"
      },
      {
        "id": 8,
        "title": "Unit II: Lec 1 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "xlamQGapfbY"
      },
      {
        "id": 9,
        "title": "Unit II: Lec 2 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Fe9DPXvt2ps"
      },
      {
        "id": 10,
        "title": "Unit II: Lec 3 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "w_JWcGLiifU"
      },
      {
        "id": 11,
        "title": "Unit II: Lec 4 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "MNhkoylpyNA"
      },
      {
        "id": 12,
        "title": "Unit II: Lec 5 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "lLmt2UPPuY4"
      },
      {
        "id": 13,
        "title": "Unit II: Lec 6 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "y4EcXTVqFb4"
      },
      {
        "id": 14,
        "title": "Unit II: Lec 7 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "mKMzFKgBluM"
      },
      {
        "id": 15,
        "title": "Unit II: Lec 8 | MIT Calculus Revisited: Single Variable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "ehDAxjFK1jU"
      }
    ],
    "year": 1970,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 8,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-09-calculus-revisited-multivariable-calculus-19",
    "code": "MATH-09",
    "title": "Calculus Revisited: Multivariable Calculus (1970)",
    "description": "MIT companion course by Herb Gross covering 3D vectors, partial derivatives, gradients, multiple integrals, line integrals, and vector calculus theorems.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. Herbert Gross",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 26,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL1C22D4DED943EF7B",
    "playlistId": "PL1C22D4DED943EF7B",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Calculus Revisited: Multivariable Calculus (1970)",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Part I: Vector Arithmetic, Lec 1 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "wsOoClvZmic"
      },
      {
        "id": 2,
        "title": "Part I: Vector Arithmetic, Lec 2 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "nFf_SJRwfaY"
      },
      {
        "id": 3,
        "title": "Part I: Vector Arithmetic, Lec 3 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "JAxRgACOQtA"
      },
      {
        "id": 4,
        "title": "Part I: Vector Arithmetic, Lec 4 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "y9Sa8StSX-M"
      },
      {
        "id": 5,
        "title": "Part I: Vector Arithmetic, Lec 5 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Yw8vBDhVs8o"
      },
      {
        "id": 6,
        "title": "Part I: Vector Arithmetic, Lec 6 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Brmq13Waa_Y"
      },
      {
        "id": 7,
        "title": "Part II: Vector Calculus, Lec 1 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "NG9hkGQwT3k"
      },
      {
        "id": 8,
        "title": "Part II: Vector Calculus, Lec 2 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "f93PZ9ZyvDk"
      },
      {
        "id": 9,
        "title": "Part II: Vector Calculus, Lec 3 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "ZyhCnulIApY"
      },
      {
        "id": 10,
        "title": "Part II: Vector Calculus, Lec 4 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "0Uz-TR_vZKs"
      },
      {
        "id": 11,
        "title": "Part III: Partial Derivatives, Lec 1 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "sSuZn6KHLnU"
      },
      {
        "id": 12,
        "title": "Part III: Partial Derivatives, Lec 2 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "UGKL1wHouho"
      },
      {
        "id": 13,
        "title": "Part III: Partial Derivatives, Lec 3 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "SFB2Fxel6iM"
      },
      {
        "id": 14,
        "title": "Part III: Partial Derivatives, Lec 4 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "JSs_dqq2uWo"
      },
      {
        "id": 15,
        "title": "Part III: Partial Derivatives, Lec 5 | MIT Calculus Revisited: Multivariable Calculus",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "__NxbJzEMCU"
      }
    ],
    "year": 1970,
    "language": "English",
    "rating": 4.94,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 9,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-10-calculus-revisited-complex-variables-differe",
    "code": "MATH-10",
    "title": "Calculus Revisited: Complex Variables, Differential Equations & Linear Algebra",
    "description": "Third installment of MIT’s Calculus Revisited unifying complex numbers, analytic functions, linear algebra, vector spaces, and linear differential equations.",
    "category": "math",
    "subtopic": "Differential Equations",
    "instructor": "Prof. Herbert Gross",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 28,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLD971E94905A70448",
    "playlistId": "PLD971E94905A70448",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Calculus Revisited: Complex Variables, Differential Equations & Linear Algebra",
      "Master core theorems, derivations, and problem-solving methods in Differential Equations",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Part I: Complex Variables, Lec 1: The Complex Numbers",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "BOx8LRyr8mU"
      },
      {
        "id": 2,
        "title": "Part I: Complex Variables, Lec 2: Functions of a Complex Variable",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "rVvGqWyQB_0"
      },
      {
        "id": 3,
        "title": "Part I: Complex Variables, Lec 3: Conformal Mappings",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "s1DFa1dCss0"
      },
      {
        "id": 4,
        "title": "Part I: Complex Variables, Lec 4: Sequences and Series",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "UGiED1HPB08"
      },
      {
        "id": 5,
        "title": "Part I: Complex Variables, Lec 5: Integrating Complex Functions",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "gpZu5N1FFq0"
      },
      {
        "id": 6,
        "title": "Part II: Differential Equations, Lec 1: The Concept of a General Solution",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "GQKFkoy4VOw"
      },
      {
        "id": 7,
        "title": "Part II: Differential Equations, Lec 2: Linear Differential Equations",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "IkpQJSDK940"
      },
      {
        "id": 8,
        "title": "Part II: Differential Equations, Lec 3: Solving the Linear Equations L(y) = 0; Constant Coefficients",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "DJO6ilwbWiI"
      },
      {
        "id": 9,
        "title": "Part II: Differential Equations, Lec 4: Undetermined Coefficients",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "dzKnv4ntH2g"
      },
      {
        "id": 10,
        "title": "Part II: Differential Equations, Lec 5: Variations of Parameters",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "IYKULUq6YPQ"
      },
      {
        "id": 11,
        "title": "Part II: Differential Equations, Lec 6: Power Series Solutions",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "oY0ItxI9xTk"
      },
      {
        "id": 12,
        "title": "Part II: Differential Equations, Lec 7: Laplace Transforms",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "an5E940fqZQ"
      },
      {
        "id": 13,
        "title": "Part III: Linear Algebra, Lec 1: Vector Spaces",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "KvQkRX1nIqQ"
      },
      {
        "id": 14,
        "title": "Part III: Linear Algebra, Lec 2: Spanning Vectors",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "anICA1XFJ_M"
      },
      {
        "id": 15,
        "title": "Part III: Linear Algebra, Lec 3: Constructing Bases",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "l59IX58Wce8"
      }
    ],
    "year": 1972,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 10,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-11-calculus-part-1-uc-irvine",
    "code": "MATH-11",
    "title": "Calculus Part 1 (UC Irvine)",
    "description": "UC Irvine OpenCourseWare single-variable differential calculus lectures covering limits, continuity, derivative rules, implicit differentiation, and curve analysis.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "UC Irvine Mathematics Faculty",
    "institution": "UC Irvine",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 22,
    "lectureCount": 3,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLqOZ6FD_RQ7mTBoA3dZ5Ajp0Nn8OymkwB",
    "playlistId": "PLqOZ6FD_RQ7mTBoA3dZ5Ajp0Nn8OymkwB",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Calculus Part 1 (UC Irvine)",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Calculus Part 1 (UC Irvine) — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      },
      {
        "id": 2,
        "title": "Calculus Part 1 (UC Irvine) — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      },
      {
        "id": 3,
        "title": "Calculus Part 1 (UC Irvine) — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 11,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-12-calculus-part-2-uc-irvine",
    "code": "MATH-12",
    "title": "Calculus Part 2 (UC Irvine)",
    "description": "UC Irvine OpenCourseWare integral calculus series covering antiderivatives, integration by parts, trigonometric substitution, improper integrals, and infinite series.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "UC Irvine Mathematics Faculty",
    "institution": "UC Irvine",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 22,
    "lectureCount": 3,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLqOZ6FD_RQ7mxsWrqTwndCBFXAKC0Xho9",
    "playlistId": "PLqOZ6FD_RQ7mxsWrqTwndCBFXAKC0Xho9",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Calculus Part 2 (UC Irvine)",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Calculus Part 2 (UC Irvine) — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      },
      {
        "id": 2,
        "title": "Calculus Part 2 (UC Irvine) — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      },
      {
        "id": 3,
        "title": "Calculus Part 2 (UC Irvine) — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 12,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-13-college-algebra",
    "code": "MATH-13",
    "title": "College Algebra",
    "description": "Comprehensive college algebra lecture series covering polynomial and rational functions, exponential and logarithmic equations, systems of equations, and conic sections.",
    "category": "math",
    "subtopic": "History & Foundations of Math",
    "instructor": "Prof. Patti Blanton",
    "institution": "Missouri State University",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 24,
    "lectureCount": 11,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLdLiRaajwSXTQcn7Me-mXHBMz0u-0oAF0",
    "playlistId": "PLdLiRaajwSXTQcn7Me-mXHBMz0u-0oAF0",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in College Algebra",
      "Master core theorems, derivations, and problem-solving methods in History & Foundations of Math",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "College Algebra: Course Introduction",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "0eHHrdJCH3k"
      },
      {
        "id": 2,
        "title": "College Algebra: Lecture 1 - Basics of Graphing",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "hPeMLWAgc6c"
      },
      {
        "id": 3,
        "title": "College Algebra: Lecture 2 - Basics of Function",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "5EjCkCLpaQk"
      },
      {
        "id": 4,
        "title": "College Algebra: Lecture 3 - Linear Equations",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "wT5GH021wJo"
      },
      {
        "id": 5,
        "title": "College Algebra: Review 1 - Systems of Equations",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "hwwapzr5ocw"
      },
      {
        "id": 6,
        "title": "College Algebra: Review 2 - Factoring Polynomials",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "Aw5r7BueBpU"
      },
      {
        "id": 7,
        "title": "College Algebra: Review 3 - Complex Number System",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "PYOiwDRTJ_E"
      },
      {
        "id": 8,
        "title": "College Algebra: Lecture 4 - Piecewise-Defined Functions",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "VkeJFrky5-8"
      },
      {
        "id": 9,
        "title": "College Algebra: Lecture 5 - Transformations I",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "UAvebiFhxYw"
      },
      {
        "id": 10,
        "title": "College Algebra: Lecture 6 - Transformations II",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "yd4wNifpKz0"
      },
      {
        "id": 11,
        "title": "College Algebra: Lecture 10 - Solving Linear and Rational Equations",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "_p-8iwI_TCA"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 13,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-14-computational-science-and-engineering-i-mit-",
    "code": "MATH-14",
    "title": "Computational Science and Engineering I (MIT 18.085)",
    "description": "MIT 18.085 by Gilbert Strang connecting special matrices, boundary-value differential equations, finite elements, Fourier series, FFT, and numerical linear algebra.",
    "category": "math",
    "subtopic": "Applied & Financial Mathematics",
    "instructor": "Prof. Gilbert Strang",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 32,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLF706B428FB7BD52C",
    "playlistId": "PLF706B428FB7BD52C",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Computational Science and Engineering I (MIT 18.085)",
      "Master core theorems, derivations, and problem-solving methods in Applied & Financial Mathematics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lec 1 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "CgfkEUOFAj0"
      },
      {
        "id": 2,
        "title": "Rec 1 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "0oBJN8F616U"
      },
      {
        "id": 3,
        "title": "Lec 2 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "-agCn_nWztQ"
      },
      {
        "id": 4,
        "title": "Lec 3 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "11y8_XTbwGo"
      },
      {
        "id": 5,
        "title": "Lec 4 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "5Pw5k0z1L4Q"
      },
      {
        "id": 6,
        "title": "Rec 2 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "_hYaOtW4XY4"
      },
      {
        "id": 7,
        "title": "Lec 5 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "h5KiY9lvHc4"
      },
      {
        "id": 8,
        "title": "Lec 6 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "2Ola674-PPw"
      },
      {
        "id": 9,
        "title": "Lec 7 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "fR_pGtAWHpY"
      },
      {
        "id": 10,
        "title": "Rec 3 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "wt7UJckgvxs"
      },
      {
        "id": 11,
        "title": "Lec 8 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "pN7zitwRq58"
      },
      {
        "id": 12,
        "title": "Lec 9 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "0BAMQmT-tf0"
      },
      {
        "id": 13,
        "title": "Rec 4 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "2OmTX1AeVAg"
      },
      {
        "id": 14,
        "title": "Lec 10 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "V5EjSvx1vw0"
      },
      {
        "id": 15,
        "title": "Lec 11 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics",
        "youtubeId": "oZnCOIbesiA"
      }
    ],
    "year": 2008,
    "language": "English",
    "rating": 4.85,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 14,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-15-core-science-mathematics",
    "code": "MATH-15",
    "title": "Core Science Mathematics",
    "description": "IIT Kanpur NPTEL foundational mathematics covering real sequences, series convergence, multivariable differentiation, vector calculus, and linear ordinary differential equations.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. S.K. Ray",
    "institution": "IIT Kanpur",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 36,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL3A87B93CB9912EC1",
    "playlistId": "PL3A87B93CB9912EC1",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Core Science Mathematics",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture 1 - Real Number",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "0lzOAW8yMTc"
      },
      {
        "id": 2,
        "title": "Lecture 2 - Sequences I",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "XQF0ArAVBNs"
      },
      {
        "id": 3,
        "title": "Lecture 3 - Sequences II",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "F5gVTCm-P14"
      },
      {
        "id": 4,
        "title": "Lecture 4 - Sequences III",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "3zCt7j9BfeM"
      },
      {
        "id": 5,
        "title": "Lecture 5 - Continuous Function",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "GMyQRRmUSWY"
      },
      {
        "id": 6,
        "title": "Lecture 6 - Properties of Continuous function",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Pocxmg2YQbA"
      },
      {
        "id": 7,
        "title": "Lecture 7 - Uniform Continuity",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "iK6XuXgXnjk"
      },
      {
        "id": 8,
        "title": "Lecture 8 - Differentiable function",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "UCe8ZGZzO5Y"
      },
      {
        "id": 9,
        "title": "Lecture 9 - Mean Value Theorems",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "lxF2rqry2LM"
      },
      {
        "id": 10,
        "title": "Lecture 10 - Maxima - Minima",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "kl3SN3xndI8"
      },
      {
        "id": 11,
        "title": "Lecture 11 -Taylor's Theorem",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "-xvTzwot9MI"
      },
      {
        "id": 12,
        "title": "Lecture 12 - Curve Sketching",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "5U3eTYndDZA"
      },
      {
        "id": 13,
        "title": "Lecture 13 - Infinite Series I",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "qNZxf0j41tw"
      },
      {
        "id": 14,
        "title": "Lecture 14 - Infinite Series II",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "SF92HN_an0c"
      },
      {
        "id": 15,
        "title": "Lecture 15 - Tests of Convergence",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "4EYko9rdF7g"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.86,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 15,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-16-crash-course-statistics",
    "code": "MATH-16",
    "title": "Crash Course: Statistics",
    "description": "Fast-paced 45-episode visual guide to descriptive statistics, probability distributions, p-values, Bayesian reasoning, ANOVA, regression, and statistical literacy.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Adriene Hill & CrashCourse",
    "institution": "CrashCourse",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 10,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLH2l6uzC4UEW3iJO4T0qUeUEp_X-f1U7S",
    "playlistId": "PLH2l6uzC4UEW3iJO4T0qUeUEp_X-f1U7S",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Crash Course: Statistics",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Crash Course Statistics Preview",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "zouPoc49xbk"
      },
      {
        "id": 2,
        "title": "What Is Statistics: Crash Course Statistics #1",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "sxQaBpKfDRk"
      },
      {
        "id": 3,
        "title": "Mathematical Thinking: Crash Course Statistics #2",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "tN9Xl1AcSv8"
      },
      {
        "id": 4,
        "title": "Mean, Median, and Mode: Measures of Central Tendency: Crash Course Statistics #3",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "kn83BA7cRNM"
      },
      {
        "id": 5,
        "title": "Measures of Spread: Crash Course Statistics #4",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "R4yfNi_8Kqw"
      },
      {
        "id": 6,
        "title": "Charts Are Like Pasta - Data Visualization Part 1: Crash Course Statistics #5",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "hEWY6kkBdpo"
      },
      {
        "id": 7,
        "title": "Plots, Outliers, and Justin Timberlake: Data Visualization Part 2: Crash Course Statistics #6",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "HMkllhBI91Y"
      },
      {
        "id": 8,
        "title": "The Shape of Data: Distributions: Crash Course Statistics #7",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "bPFNxD3Yg6U"
      },
      {
        "id": 9,
        "title": "Correlation Doesn't Equal Causation: Crash Course Statistics #8",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "GtV-VYdNt_g"
      },
      {
        "id": 10,
        "title": "Controlled Experiments: Crash Course Statistics #9",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "kkBDa-ICvyY"
      },
      {
        "id": 11,
        "title": "Sampling Methods and Bias with Surveys: Crash Course Statistics #10",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "Rf-fIpB4D50"
      },
      {
        "id": 12,
        "title": "Science Journalism: Crash Course Statistics #11",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "ZwqOoD17_LU"
      },
      {
        "id": 13,
        "title": "Henrietta Lacks, the Tuskegee Experiment, and Ethical Data Collection: Crash Course Statistics #12",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "CzNANZnoiRs"
      },
      {
        "id": 14,
        "title": "Probability Part 1: Rules and Patterns: Crash Course Statistics #13",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "OyddY7DlV58"
      },
      {
        "id": 15,
        "title": "Probability Part 2: Updating Your Beliefs with Bayes: Crash Course Statistics #14",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "oZCskBpHWyk"
      }
    ],
    "year": 2018,
    "language": "English",
    "rating": 4.87,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 16,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-17-data-science-math-skills",
    "code": "MATH-17",
    "title": "Data Science Math Skills",
    "description": "Duke University MOOC teaching set theory, number lines, functions, rates of change, Bayes’ theorem, and probability foundations tailored for data science.",
    "category": "math",
    "subtopic": "Applied & Financial Mathematics",
    "instructor": "Prof. Daniel Egger & Prof. Paul Bendich",
    "institution": "Duke University",
    "platform": "Open Culture",
    "difficulty": "Introductory",
    "durationHours": 14,
    "lectureCount": 3,
    "sourceUrl": "https://coursera.pxf.io/RyD79v",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Data Science Math Skills",
      "Master core theorems, derivations, and problem-solving methods in Applied & Financial Mathematics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Data Science Math Skills — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      },
      {
        "id": 2,
        "title": "Data Science Math Skills — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      },
      {
        "id": 3,
        "title": "Data Science Math Skills — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      }
    ],
    "year": 2017,
    "language": "English",
    "rating": 4.88,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 17,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-18-differential-equations-mit-18-03",
    "code": "MATH-18",
    "title": "Differential Equations (MIT 18.03)",
    "description": "MIT’s celebrated 18.03 course by Arthur Mattuck covering first- and second-order ODEs, complex exponentials, Fourier series, Laplace transforms, linear systems, and phase portraits.",
    "category": "math",
    "subtopic": "Differential Equations",
    "instructor": "Prof. Arthur Mattuck",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 30,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLEC88901EBADDD980",
    "playlistId": "PLEC88901EBADDD980",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Differential Equations (MIT 18.03)",
      "Master core theorems, derivations, and problem-solving methods in Differential Equations",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lec 1 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "XDhJ8lVGbl8"
      },
      {
        "id": 2,
        "title": "Lec 2 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "LbKKzMag5Rc"
      },
      {
        "id": 3,
        "title": "Lec 3 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "tVzaX9u6YAE"
      },
      {
        "id": 4,
        "title": "Lec 4 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "WBJ_iXudb-s"
      },
      {
        "id": 5,
        "title": "Lec 5 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "te6Mplq3DCU"
      },
      {
        "id": 6,
        "title": "Lec 6 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "EQJBp6Ym-6A"
      },
      {
        "id": 7,
        "title": "Lec 7 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "SioXozu-Loo"
      },
      {
        "id": 8,
        "title": "Lec 8 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "MdzfsfBNJIw"
      },
      {
        "id": 9,
        "title": "Lec 9 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "vP-oRQqmeg4"
      },
      {
        "id": 10,
        "title": "Lec 10 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "YQ7HEE8-OfA"
      },
      {
        "id": 11,
        "title": "Lec 11 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "rZ3-nFV6l8w"
      },
      {
        "id": 12,
        "title": "Lec 12 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "eyNm7XGJr4s"
      },
      {
        "id": 13,
        "title": "Lec 13 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "9KbpbBMThTE"
      },
      {
        "id": 14,
        "title": "Lec 14 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "Y9_zrupnz0Q"
      },
      {
        "id": 15,
        "title": "Lec 15 | MIT 18.03 Differential Equations, Spring 2006",
        "duration": "50m",
        "topic": "Differential Equations",
        "youtubeId": "EWWw0jryj1A"
      }
    ],
    "year": 2006,
    "language": "English",
    "rating": 4.89,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 18,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-19-differential-integral-calculus",
    "code": "MATH-19",
    "title": "Differential & Integral Calculus",
    "description": "UCLA Math 31A lectures by Steve Butler providing crystal-clear explanations of limits, derivatives, optimization, integration techniques, and applications.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. Steve Butler",
    "institution": "UCLA",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 26,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL1BE3027EF549C7D1",
    "playlistId": "PL1BE3027EF549C7D1",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Differential & Integral Calculus",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Differential & Integral Calculus, Lec 1, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "YoVgNE4lKSk"
      },
      {
        "id": 2,
        "title": "Differential & Integral Calculus, Lec 2, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "gMIkI4aVp-0"
      },
      {
        "id": 3,
        "title": "Differential & Integral Calculus, Lec 3, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Gd_4A6jXsoU"
      },
      {
        "id": 4,
        "title": "Differential & Integral Calculus, Lec 4, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "VmN_0yPI70M"
      },
      {
        "id": 5,
        "title": "Differential & Integral Calculus, Lec 5, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "c1PGARCMdTw"
      },
      {
        "id": 6,
        "title": "Differential & Integral Calculus, Lec 6, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "OO2BT7v_bWI"
      },
      {
        "id": 7,
        "title": "Differential & Integral Calculus, Lec 7, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "MyU0CD8pPwg"
      },
      {
        "id": 8,
        "title": "Differential & Integral Calculus, Lec 8, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "gDLg4muB6dk"
      },
      {
        "id": 9,
        "title": "Differential & Integral Calculus, Lec 9, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "BrjuHz2lPss"
      },
      {
        "id": 10,
        "title": "Differential & Integral Calculus, Lec 10, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "TVBsSEocG9U"
      },
      {
        "id": 11,
        "title": "Differential & Integral Calculus, Lec 11, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "XnOPvKZ2opc"
      },
      {
        "id": 12,
        "title": "Differential & Integral Calculus, Lec 12, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Sy9i08nqEIQ"
      },
      {
        "id": 13,
        "title": "Differential & Integral Calculus, Lec 13, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "wxF53oYyG4o"
      },
      {
        "id": 14,
        "title": "Differential & Integral Calculus, Lec 14, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "ct83Jyd0zJk"
      },
      {
        "id": 15,
        "title": "Differential & Integral Calculus, Lec 15, Math 31A, UCLA",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Ehd2hwWUd48"
      }
    ],
    "year": 2010,
    "language": "English",
    "rating": 4.9,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 19,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-20-geometric-folding-algorithms-linkages-origam",
    "code": "MATH-20",
    "title": "Geometric Folding Algorithms: Linkages, Origami, Polyhedra (MIT 6.849)",
    "description": "MIT 6.849 graduate seminar by Erik Demaine exploring mathematical origami, linkage reconfiguration, fold-and-cut theorems, protein folding, and polyhedral unfolding.",
    "category": "math",
    "subtopic": "Geometry & Topology",
    "instructor": "Prof. Erik Demaine",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Advanced",
    "durationHours": 28,
    "lectureCount": 3,
    "sourceUrl": "https://courses.csail.mit.edu/6.849/fall10/lectures/",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Proof-based undergraduate mathematics",
      "Multivariable calculus & linear algebra"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Geometric Folding Algorithms: Linkages, Origami, Polyhedra (MIT 6.849)",
      "Master core theorems, derivations, and problem-solving methods in Geometry & Topology",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Geometric Folding Algorithms: Linkages, Origami, Polyhedra (MIT 6.849) — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Geometry & Topology"
      },
      {
        "id": 2,
        "title": "Geometric Folding Algorithms: Linkages, Origami, Polyhedra (MIT 6.849) — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Geometry & Topology"
      },
      {
        "id": 3,
        "title": "Geometric Folding Algorithms: Linkages, Origami, Polyhedra (MIT 6.849) — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Geometry & Topology"
      }
    ],
    "year": 2010,
    "language": "English",
    "rating": 4.91,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 20,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-21-history-of-mathematics",
    "code": "MATH-21",
    "title": "History of Mathematics",
    "description": "Survey of mathematical discovery across civilizations: Babylonian arithmetic, Greek geometry, Indian and Islamic algebra, Renaissance cubics, calculus, and modern foundations.",
    "category": "math",
    "subtopic": "History & Foundations of Math",
    "instructor": "Prof. N.J. Wildberger",
    "institution": "UNSW Sydney",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 20,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL34B589BE3014EAEB",
    "playlistId": "PL34B589BE3014EAEB",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in History of Mathematics",
      "Master core theorems, derivations, and problem-solving methods in History & Foundations of Math",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Pythagoras' theorem (a) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "dW8Cy6WrO94"
      },
      {
        "id": 2,
        "title": "Pythagoras' theorem (b) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "OqxYLyGLqcs"
      },
      {
        "id": 3,
        "title": "Greek geometry (a) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "ukiPO4LJqgg"
      },
      {
        "id": 4,
        "title": "Greek Geometry (b) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "moD_SIIWAGg"
      },
      {
        "id": 5,
        "title": "Greek number theory (a) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "cUpSY0KlsA0"
      },
      {
        "id": 6,
        "title": "Greek number theory (b) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "VTU2imnzgwQ"
      },
      {
        "id": 7,
        "title": "Infinity in Greek mathematics | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "mKgt1K6VU0k"
      },
      {
        "id": 8,
        "title": "Number theory and algebra in Asia (a) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "KZgvi0bcMVY"
      },
      {
        "id": 9,
        "title": "Number theory and algebra in Asia (b) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "Xw2Kmc9Re84"
      },
      {
        "id": 10,
        "title": "Polynomial equations (a) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "v8UfrpQ6NGk"
      },
      {
        "id": 11,
        "title": "Polynomial equations (b) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "2RtaRMipRz8"
      },
      {
        "id": 12,
        "title": "Analytic geometry and the continuum (a) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "kAyAADExL9Q"
      },
      {
        "id": 13,
        "title": "Analytic geometry and the continuum (b) | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "EB9HZbYoD5c"
      },
      {
        "id": 14,
        "title": "Projective geometry | Math History | NJ Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "NYK0GBQVngs"
      },
      {
        "id": 15,
        "title": "Calculus | Math History | N J Wildberger",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "HRD9X-2Bmdw"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.92,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 21,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-22-hyperbolic-geometry",
    "code": "MATH-22",
    "title": "Hyperbolic Geometry",
    "description": "UNSW exploration of non-Euclidean hyperbolic geometry via projective geometry, Poincaré disk and upper half-plane models, Lorentz transformations, and universal hyperbolic trigonometry.",
    "category": "math",
    "subtopic": "Geometry & Topology",
    "instructor": "Prof. N.J. Wildberger",
    "institution": "UNSW Sydney",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 20,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLC37ED4C488778E7E",
    "playlistId": "PLC37ED4C488778E7E",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Hyperbolic Geometry",
      "Master core theorems, derivations, and problem-solving methods in Geometry & Topology",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Universal Hyperbolic Geometry 0: Introduction",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "N23vXA-ai5M"
      },
      {
        "id": 2,
        "title": "Apollonius and polarity | Universal Hyperbolic Geometry 1 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "AjVM5Q-pvjw"
      },
      {
        "id": 3,
        "title": "Apollonius and harmonic conjugates | Universal Hyperbolic Geometry 2 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "t7oXlrcPBb4"
      },
      {
        "id": 4,
        "title": "Pappus' theorem and the cross ratio | Universal Hyperbolic Geometry 3 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "JJbh0iJ1Agc"
      },
      {
        "id": 5,
        "title": "First steps in hyperbolic geometry | Universal Hyperbolic Geometry 4 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "UXQas-B5ObQ"
      },
      {
        "id": 6,
        "title": "The circle and Cartesian coordinates | Universal Hyperbolic Geometry 5 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "YDGUnGGkaTs"
      },
      {
        "id": 7,
        "title": "Duality, quadrance and spread in Cartesian coordinates | Universal Hyperbolic Geometry 6",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "XomxP2pxYnw"
      },
      {
        "id": 8,
        "title": "The circle and projective homogeneous coordinates | Universal Hyperbolic Geometry 7a | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "gzalbNLcwGI"
      },
      {
        "id": 9,
        "title": "The circle and projective homogeneous coordinates (cont.) | Universal Hyperbolic Geometry 7b",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "KhxVy75NetE"
      },
      {
        "id": 10,
        "title": "Computations with homogeneous coordinates | Universal Hyperbolic Geometry 8 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "tk58sBLWzHk"
      },
      {
        "id": 11,
        "title": "Duality and perpendicularity | Universal Hyperbolic Geometry 9 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "N2T0bg_DJLQ"
      },
      {
        "id": 12,
        "title": "Orthocenters exist! | Universal Hyperbolic Geometry 10 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "PbA4Js3qKOQ"
      },
      {
        "id": 13,
        "title": "Theorems using perpendicularity | Universal Hyperbolic Geometry 11 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "Drs8hUPzRP0"
      },
      {
        "id": 14,
        "title": "Null points and null lines | Universal Hyperbolic Geometry 12 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "IhEXH5etvog"
      },
      {
        "id": 15,
        "title": "Apollonius and polarity revisited | Universal Hyperbolic Geometry 13 | NJ Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "C05r_8rCy24"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 22,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-23-introductory-probability-and-statistics-for-",
    "code": "MATH-23",
    "title": "Introductory Probability and Statistics for Business",
    "description": "UC Berkeley Stat 21 covering descriptive statistics, correlation, regression, probability models, sampling variability, hypothesis testing, and decision-making under uncertainty.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Philip Stark",
    "institution": "UC Berkeley",
    "platform": "UC Berkeley",
    "difficulty": "Introductory",
    "durationHours": 28,
    "lectureCount": 3,
    "sourceUrl": "https://archive.org/details/ucberkeley-webcast-PL10921DED3A8BFF53",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Introductory Probability and Statistics for Business",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introductory Probability and Statistics for Business — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 2,
        "title": "Introductory Probability and Statistics for Business — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 3,
        "title": "Introductory Probability and Statistics for Business — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Probability & Statistics"
      }
    ],
    "year": 2008,
    "language": "English",
    "rating": 4.94,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 23,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-24-introduction-to-logic",
    "code": "MATH-24",
    "title": "Introduction to Logic",
    "description": "Stanford MOOC introducing propositional logic, relational predicate logic, Fitch natural deduction proofs, resolution theorem proving, and formal reasoning.",
    "category": "math",
    "subtopic": "Discrete Math & Logic",
    "instructor": "Prof. Michael Genesereth",
    "institution": "Stanford University",
    "platform": "Stanford Online",
    "difficulty": "Introductory",
    "durationHours": 18,
    "lectureCount": 3,
    "sourceUrl": "https://coursera.pxf.io/P0vEVX",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Introduction to Logic",
      "Master core theorems, derivations, and problem-solving methods in Discrete Math & Logic",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction to Logic — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      },
      {
        "id": 2,
        "title": "Introduction to Logic — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      },
      {
        "id": 3,
        "title": "Introduction to Logic — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      }
    ],
    "year": 2015,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 24,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-25-introduction-to-mathematical-thinking",
    "code": "MATH-25",
    "title": "Introduction to Mathematical Thinking",
    "description": "Stanford’s flagship bridge-to-proofs course teaching formal mathematical language, quantifiers, proof strategies, number theory, and real analysis reasoning.",
    "category": "math",
    "subtopic": "Discrete Math & Logic",
    "instructor": "Prof. Keith Devlin",
    "institution": "Stanford University",
    "platform": "Stanford Online",
    "difficulty": "Introductory",
    "durationHours": 20,
    "lectureCount": 3,
    "sourceUrl": "https://coursera.pxf.io/rnqrD5",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Introduction to Mathematical Thinking",
      "Master core theorems, derivations, and problem-solving methods in Discrete Math & Logic",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction to Mathematical Thinking — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      },
      {
        "id": 2,
        "title": "Introduction to Mathematical Thinking — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      },
      {
        "id": 3,
        "title": "Introduction to Mathematical Thinking — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 25,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-26-intro-to-statistics",
    "code": "MATH-26",
    "title": "Intro to Statistics",
    "description": "Hands-on statistics course by Sebastian Thrun covering probability, Bayes’ rule, distributions, estimation, hypothesis testing, and data-driven inference.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Sebastian Thrun",
    "institution": "Stanford / Udacity",
    "platform": "Stanford Online",
    "difficulty": "Introductory",
    "durationHours": 16,
    "lectureCount": 3,
    "sourceUrl": "https://imp.i115008.net/jWWyYe",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Intro to Statistics",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Intro to Statistics — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 2,
        "title": "Intro to Statistics — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 3,
        "title": "Intro to Statistics — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Probability & Statistics"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 26,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-27-introduction-to-statistics-and-data-analysis",
    "code": "MATH-27",
    "title": "Introduction to Statistics and Data Analysis",
    "description": "University of Michigan Stat 250 lecture series covering exploratory data analysis, experimental design, probability, sampling distributions, confidence intervals, and hypothesis tests.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Brenda Gunderson",
    "institution": "University of Michigan",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 28,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL432AB57AF9F43D4F",
    "playlistId": "PL432AB57AF9F43D4F",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Introduction to Statistics and Data Analysis",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "STATS 250 Week 02(a): Chapter 2 Turning Data into Info",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "NEEneOjBYR0"
      },
      {
        "id": 2,
        "title": "STATS 250 Week 02(b): Chapter 3 and 4 Sampling and Gathering Data",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "8n6judePna0"
      },
      {
        "id": 3,
        "title": "STATS 250 Week 03(a): Chapter 7 Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "BsoRE2niR7Q"
      },
      {
        "id": 4,
        "title": "STATS 250 Week 03(b): Ch 8 - Discrete Random Variables",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "nJefTlxhLoQ"
      },
      {
        "id": 5,
        "title": "STATS 250 Week 04(a): Chapter 8 Continuous Random Variables",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "p4rMeh4oW34"
      },
      {
        "id": 6,
        "title": "STATS 250 Week 04(b): Chapter 8 Normal Distribution and Chapter 9 Intro to Sampling Distributions",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "tg9tatTc3X8"
      },
      {
        "id": 7,
        "title": "STATS 250 Week 5(a): Chs 9 & 10 - Conf. interval for p",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "nBkY0cF04o8"
      },
      {
        "id": 8,
        "title": "STATS 250 Week 5(b): Chs 10 & 12 - CI and HT for p",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "lwEdu4DGDGE"
      },
      {
        "id": 9,
        "title": "STATS 250 Week 06(b): Chapter 12 HT for p, errors, and power",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "35AwUYfBgjE"
      },
      {
        "id": 10,
        "title": "STATS 250 Week 07(a): Chapter 9 Sampling Distribution of Sample Mean",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "uSxqHYTr9fk"
      },
      {
        "id": 11,
        "title": "STATS 250 Week 07(b): Ch 11 - CI for a population mean",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "1E31-SOGGyU"
      },
      {
        "id": 12,
        "title": "STATS 250 Week 07(c): Exam 1 Review",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "lcYYmIojaJY"
      },
      {
        "id": 13,
        "title": "STATS 250 Week 08(a): Chapter 13 HT for a Population Mean",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "FKtwEAwhcRM"
      },
      {
        "id": 14,
        "title": "STATS 250 Week 08(b): Chapter 13 More HT for a Population Mean",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "ioEbotAS6Cs"
      },
      {
        "id": 15,
        "title": "STATS 250 Week 09(b): Chapter 9 and 11 Difference in Two Means",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "dh0ixubQhRE"
      }
    ],
    "year": 2011,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 27,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-28-linear-algebra-mit-18-06-open-culture-editio",
    "code": "MATH-28",
    "title": "Linear Algebra (MIT 18.06 — Open Culture Edition)",
    "description": "Gilbert Strang’s iconic MIT 18.06 lectures on the four fundamental subspaces, Gaussian elimination, orthogonality, projections, determinants, eigenvalues, positive definite matrices, and SVD.",
    "category": "math",
    "subtopic": "Linear Algebra",
    "instructor": "Prof. Gilbert Strang",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 32,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL221E2BBF13BECF6C",
    "playlistId": "PL221E2BBF13BECF6C",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Linear Algebra (MIT 18.06 — Open Culture Edition)",
      "Master core theorems, derivations, and problem-solving methods in Linear Algebra",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "An Interview with Gilbert Strang on Teaching Linear Algebra",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "7UJ4CFRGd-U"
      },
      {
        "id": 2,
        "title": "Course Introduction | MIT 18.06SC Linear Algebra",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "YeyrH-Oc2p4"
      },
      {
        "id": 3,
        "title": "1. The Geometry of Linear Equations",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "J7DzL2_Na80"
      },
      {
        "id": 4,
        "title": "Geometry of Linear Algebra",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "My5w4MXWBew"
      },
      {
        "id": 5,
        "title": "Rec 1 | MIT 18.085 Computational Science and Engineering I, Fall 2008",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "0oBJN8F616U"
      },
      {
        "id": 6,
        "title": "An Overview of Key Ideas",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "OZxzHcW663g"
      },
      {
        "id": 7,
        "title": "2. Elimination with Matrices.",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "QVKj3LADCnA"
      },
      {
        "id": 8,
        "title": "Elimination with Matrices",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "GLFg2UBMAxc"
      },
      {
        "id": 9,
        "title": "3. Multiplication and Inverse Matrices",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "FX4C-JpTFgY"
      },
      {
        "id": 10,
        "title": "Inverse Matrices",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "zWxhmBCdvFs"
      },
      {
        "id": 11,
        "title": "4. Factorization into A = LU",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "MsIvs_6vC38"
      },
      {
        "id": 12,
        "title": "LU Decomposition",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "-eA2D_rIcNA"
      },
      {
        "id": 13,
        "title": "5. Transposes, Permutations, Spaces R^n",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "JibVXBElKL0"
      },
      {
        "id": 14,
        "title": "Subspaces of Three Dimensional Space",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "QQpvGlF_1Qo"
      },
      {
        "id": 15,
        "title": "6. Column Space and Nullspace",
        "duration": "50m",
        "topic": "Linear Algebra",
        "youtubeId": "8o5Cmfpeo6g"
      }
    ],
    "year": 2005,
    "language": "English",
    "rating": 4.85,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 28,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-29-logic-and-proofs",
    "code": "MATH-29",
    "title": "Logic and Proofs",
    "description": "Carnegie Mellon Open Learning Initiative interactive course in symbolic logic, truth tables, natural deduction derivations, first-order quantifiers, and proof search.",
    "category": "math",
    "subtopic": "Discrete Math & Logic",
    "instructor": "Prof. Wilfried Sieg & Faculty",
    "institution": "Carnegie Mellon",
    "platform": "Carnegie Mellon",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 3,
    "sourceUrl": "https://oli.cmu.edu/courses/logic-proofs-copy/",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Logic and Proofs",
      "Master core theorems, derivations, and problem-solving methods in Discrete Math & Logic",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Logic and Proofs — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      },
      {
        "id": 2,
        "title": "Logic and Proofs — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      },
      {
        "id": 3,
        "title": "Logic and Proofs — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      }
    ],
    "year": 2015,
    "language": "English",
    "rating": 4.86,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 29,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-30-math-for-economists",
    "code": "MATH-30",
    "title": "Math for Economists",
    "description": "UC Irvine mathematical economics lectures covering multivariable optimization, constrained Lagrange multipliers, comparative statics, matrix algebra, and dynamic economic models.",
    "category": "math",
    "subtopic": "Applied & Financial Mathematics",
    "instructor": "Prof. Jason Kronewetter",
    "institution": "UC Irvine",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 20,
    "lectureCount": 3,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLqOZ6FD_RQ7n8yvjW0DAxRAmou8EOzbpD",
    "playlistId": "PLqOZ6FD_RQ7n8yvjW0DAxRAmou8EOzbpD",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Math for Economists",
      "Master core theorems, derivations, and problem-solving methods in Applied & Financial Mathematics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Math for Economists — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      },
      {
        "id": 2,
        "title": "Math for Economists — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      },
      {
        "id": 3,
        "title": "Math for Economists — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.87,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 30,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-31-math-of-finance",
    "code": "MATH-31",
    "title": "Math of Finance",
    "description": "UC Irvine quantitative finance course examining time value of money, portfolio theory, arbitrage pricing, binomial option models, stochastic calculus intuition, and Black-Scholes.",
    "category": "math",
    "subtopic": "Applied & Financial Mathematics",
    "instructor": "Prof. Donald Saari",
    "institution": "UC Irvine",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 18,
    "lectureCount": 3,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLqOZ6FD_RQ7lTg3D3k3TSj8ApXpT-b9kW",
    "playlistId": "PLqOZ6FD_RQ7lTg3D3k3TSj8ApXpT-b9kW",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Math of Finance",
      "Master core theorems, derivations, and problem-solving methods in Applied & Financial Mathematics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Math of Finance — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      },
      {
        "id": 2,
        "title": "Math of Finance — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      },
      {
        "id": 3,
        "title": "Math of Finance — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.88,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 31,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-32-mathematics-the-language-of-nature",
    "code": "MATH-32",
    "title": "Mathematics: The Language of Nature",
    "description": "UC Berkeley mathematician Edward Frenkel reveals the Langlands Program, symmetry groups, number theory, and the hidden mathematical patterns underlying quantum physics.",
    "category": "math",
    "subtopic": "History & Foundations of Math",
    "instructor": "Prof. Edward Frenkel",
    "institution": "UC Berkeley / World Science U",
    "platform": "UC Berkeley",
    "difficulty": "Introductory",
    "durationHours": 5,
    "lectureCount": 3,
    "sourceUrl": "https://worldscienceu.com/courses/mathematics-the-langauge-of-nature-edward-frenkel/",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Mathematics: The Language of Nature",
      "Master core theorems, derivations, and problem-solving methods in History & Foundations of Math",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Mathematics: The Language of Nature — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "History & Foundations of Math"
      },
      {
        "id": 2,
        "title": "Mathematics: The Language of Nature — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "History & Foundations of Math"
      },
      {
        "id": 3,
        "title": "Mathematics: The Language of Nature — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "History & Foundations of Math"
      }
    ],
    "year": 2016,
    "language": "English",
    "rating": 4.89,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 32,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-33-mathematical-logic",
    "code": "MATH-33",
    "title": "Mathematical Logic",
    "description": "IIT Madras NPTEL course covering propositional and first-order logic, semantic tableaux, axiomatic systems, soundness, Gödel’s completeness theorem, and compactness.",
    "category": "math",
    "subtopic": "Discrete Math & Logic",
    "instructor": "Prof. Arindama Singh",
    "institution": "IIT Madras",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 36,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL2EB5662A0D455A81",
    "playlistId": "PL2EB5662A0D455A81",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "Proof-based undergraduate mathematics",
      "Multivariable calculus & linear algebra"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Mathematical Logic",
      "Master core theorems, derivations, and problem-solving methods in Discrete Math & Logic",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Mod-01 Lec-01 Sets and Strings",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "ziID8gefa0g"
      },
      {
        "id": 2,
        "title": "Mod-01 Lec-02 Lecture-02-Syntax of Propositional Logic",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "2f5Z7OiZg6E"
      },
      {
        "id": 3,
        "title": "Mod-01 Lec-03 Lecture-03-Unique Parsing",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "hTpIZ9F7fBQ"
      },
      {
        "id": 4,
        "title": "Mod-01 Lec-04 Lecture-04-Semantics of PL",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "HmqdgK4xMrE"
      },
      {
        "id": 5,
        "title": "Mod-01 Lec-05 Lecture-05-Consequences and Equivalences",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "KBKX0gvpvg8"
      },
      {
        "id": 6,
        "title": "Mod-01 Lec-06 Five results about PL",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "YSleI5KNrNo"
      },
      {
        "id": 7,
        "title": "Mod-01 Lec-07 Lecture-07-Calculations and Informal Proofs",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "oWrwj03RTcg"
      },
      {
        "id": 8,
        "title": "Mod-01 Lec-08 Lecture-08-More Informal Proofs",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "0FeQDUzsvws"
      },
      {
        "id": 9,
        "title": "Mod-01 Lec-09 Lecture-09-Normal forms",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "C5CFAKKS9Ag"
      },
      {
        "id": 10,
        "title": "Mod-01 Lec-10 Lecture-10-SAT and 3SAT",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "3iolN4ntczg"
      },
      {
        "id": 11,
        "title": "Mod-01 Lec-11 Lecyture-11-Horn-SAT and Resolution",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "Iy8t2SkFbJU"
      },
      {
        "id": 12,
        "title": "Mod-01 Lec-12 Lecture-12-Resolution",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "2NiDdmOIJB4"
      },
      {
        "id": 13,
        "title": "Mod-01 Lec-13 Lecture-13-Adequacy of Resolution",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "OUwwvsFSye8"
      },
      {
        "id": 14,
        "title": "Mod-01 Lec-14 Lecture-14-Adequacy and Resolution Strategies",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "yyGtbgxhnIM"
      },
      {
        "id": 15,
        "title": "Mod-01 Lec-15 Lecture-15-Propositional Calculus (PC)",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "OBxprOjTjoM"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.9,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 33,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-34-mathematics-in-india-from-vedic-period-to-mo",
    "code": "MATH-34",
    "title": "Mathematics in India — From Vedic Period to Modern Times",
    "description": "IIT Bombay historical series tracing the Sulvasutras, Aryabhata, Brahmagupta, Bhaskara II, the Kerala school of infinite series, and modern Indian mathematical breakthroughs.",
    "category": "math",
    "subtopic": "History & Foundations of Math",
    "instructor": "Prof. M.D. Srinivas, K. Ramasubramanian & M.S. Sriram",
    "institution": "IIT Bombay",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 34,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLbMVogVj5nJThf31TNSQzuN7zqxe7HdRN",
    "playlistId": "PLbMVogVj5nJThf31TNSQzuN7zqxe7HdRN",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Mathematics in India — From Vedic Period to Modern Times",
      "Master core theorems, derivations, and problem-solving methods in History & Foundations of Math",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Mod-01 Lec-1 Indian Mathematics: An Overview",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "p2WankcGP3Q"
      },
      {
        "id": 2,
        "title": "Mod-01 Lec-2 Vedas and Sulbasutras - Part 1",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "rZCv7zgIBj4"
      },
      {
        "id": 3,
        "title": "Mod-01 Lec-3 Vedas and Sulbasutras - Part 2",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "taKINp1N0r0"
      },
      {
        "id": 4,
        "title": "Mod-01 Lec-4 Panini's Astadhyayi",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "qZsdAXF9DTE"
      },
      {
        "id": 5,
        "title": "Mod-01 Lec-5 Pingala's Chandahsastra",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "YV_tu2Ucby4"
      },
      {
        "id": 6,
        "title": "Mod-01 Lec-6 Decimal place value system",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "Ke9yxVsUPvo"
      },
      {
        "id": 7,
        "title": "Mod-01 Lec-7 Aryabhatıya of Aryabhata - Part 1",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "xNxK2lDm3hQ"
      },
      {
        "id": 8,
        "title": "Mod-01 Lec-8 Aryabhatıya of Aryabhata - Part 2",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "kg_-D4X2OTU"
      },
      {
        "id": 9,
        "title": "Mod-01 Lec-9 Aryabhatıya of Aryabhata - Part 3",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "6W3VLFNMJiI"
      },
      {
        "id": 10,
        "title": "Mod-01 Lec-10 Aryabhatıya of Aryabhata - Part 4 and Introduction to Jaina Mathematics",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "7ce8MCzz-4M"
      },
      {
        "id": 11,
        "title": "Mod-01 Lec-11 Brahmasphutasiddhanta of Brahmagupta - Part 1",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "ez60V_IdITU"
      },
      {
        "id": 12,
        "title": "Mod-01 Lec-12 Brahmasphutasiddhanta of Brahmagupta - Part 2",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "fGYT5RwhUKs"
      },
      {
        "id": 13,
        "title": "Mod-01 Lec-13 Brahmasphutasiddhanta of Brahmagupta - Part 3",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "3bNFEJNY4Ds"
      },
      {
        "id": 14,
        "title": "Mod-01 Lec-14 Brahmasphutasiddhanta of Brahmagupta - Part 4 and The BakhshalıManuscript",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "y19S2PP-OxA"
      },
      {
        "id": 15,
        "title": "Mod-01 Lec-15 Mahaviras Ganitasarasangraha",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "b7QLW8ICRqc"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.91,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 34,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-35-mathematics-for-computer-science-mit-oll-mey",
    "code": "MATH-35",
    "title": "Mathematics for Computer Science (MIT OLL — Meyer & Chlipala)",
    "description": "Interactive MIT Open Learning Library edition of 6.042J covering proofs, induction, number theory, graph theory, asymptotic notation, counting, and discrete probability.",
    "category": "math",
    "subtopic": "Discrete Math & Logic",
    "instructor": "Prof. Albert Meyer & Prof. Adam Chlipala",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Intermediate",
    "durationHours": 32,
    "lectureCount": 3,
    "sourceUrl": "https://openlearninglibrary.mit.edu/courses/course-v1:OCW+6.042J+2T2019/about",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Mathematics for Computer Science (MIT OLL — Meyer & Chlipala)",
      "Master core theorems, derivations, and problem-solving methods in Discrete Math & Logic",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Mathematics for Computer Science (MIT OLL — Meyer & Chlipala) — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      },
      {
        "id": 2,
        "title": "Mathematics for Computer Science (MIT OLL — Meyer & Chlipala) — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      },
      {
        "id": 3,
        "title": "Mathematics for Computer Science (MIT OLL — Meyer & Chlipala) — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Discrete Math & Logic"
      }
    ],
    "year": 2019,
    "language": "English",
    "rating": 4.92,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 35,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-36-mathematics-for-computer-science-mit-6-042j-",
    "code": "MATH-36",
    "title": "Mathematics for Computer Science (MIT 6.042J — Tom Leighton)",
    "description": "MIT 6.042J video lecture series by Tom Leighton covering mathematical proofs, strong induction, graph theory, modular arithmetic, RSA cryptography, recurrences, and discrete probability.",
    "category": "math",
    "subtopic": "Discrete Math & Logic",
    "instructor": "Prof. Tom Leighton",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 30,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP60UlabZBeeqOuoLuj_KNphQ",
    "playlistId": "PLUl4u3cNGP60UlabZBeeqOuoLuj_KNphQ",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Mathematics for Computer Science (MIT 6.042J — Tom Leighton)",
      "Master core theorems, derivations, and problem-solving methods in Discrete Math & Logic",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "1.1.1 Welcome to 6.042",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "wIq4CssPoO0"
      },
      {
        "id": 2,
        "title": "1.1.2 Intro to Proofs: Part 1",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "GyFVgJZ0hIs"
      },
      {
        "id": 3,
        "title": "1.1.3 Intro to Proofs: Part 2",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "wfr4XbR5VP8"
      },
      {
        "id": 4,
        "title": "1.2.1 Proof by Contradiction",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "CpW0ZJ7i0oc"
      },
      {
        "id": 5,
        "title": "1.2.3 Proof by Cases",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "vzpFQ3uNyPo"
      },
      {
        "id": 6,
        "title": "1.3.1 Well Ordering Principle 1: Video",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "fV3v6qQ3w4A"
      },
      {
        "id": 7,
        "title": "1.3.3 Well Ordering Principle 2: Video",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "I1HpgnWQI7I"
      },
      {
        "id": 8,
        "title": "1.3.5 Well Ordering Principle 3: Video",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "hNrtGiCFPGs"
      },
      {
        "id": 9,
        "title": "1.4.1 Propositional Operators: Video",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "0exBzsexUoI"
      },
      {
        "id": 10,
        "title": "1.4.3 Digital Logic: Video",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "eMWG-jTh-GE"
      },
      {
        "id": 11,
        "title": "1.4.4 Truth Tables: Video",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "_3WDzxt5p8c"
      },
      {
        "id": 12,
        "title": "1.5.1 Predicate Logic 1: Video",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "UroprmQHTLc"
      },
      {
        "id": 13,
        "title": "1.5.2 Predicate Logic 2: Video",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "T1AtlGrCoU8"
      },
      {
        "id": 14,
        "title": "1.5.4 Predicate Logic 3: Video",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "L5uBeAGJV1k"
      },
      {
        "id": 15,
        "title": "1.6.1 Sets Definitions: Video",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "KZ7jjLTQ9r4"
      }
    ],
    "year": 2010,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 36,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-37-mathematics-making-the-invisible-visible",
    "code": "MATH-37",
    "title": "Mathematics: Making the Invisible Visible",
    "description": "Stanford Continuing Studies lectures by Keith Devlin illuminating how mathematics acts as the science of patterns across numbers, symmetry, motion, and chance.",
    "category": "math",
    "subtopic": "History & Foundations of Math",
    "instructor": "Prof. Keith Devlin",
    "institution": "Stanford University",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 10,
    "lectureCount": 5,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLpGHT1n4-mAvzAtg6Qo8aTld6goSPxo4o&feature=view_all",
    "playlistId": "PLpGHT1n4-mAvzAtg6Qo8aTld6goSPxo4o",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Mathematics: Making the Invisible Visible",
      "Master core theorems, derivations, and problem-solving methods in History & Foundations of Math",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "1. General Overview and the Development of Numbers",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "pk49iM9OT_0"
      },
      {
        "id": 2,
        "title": "2. The Golden Ratio & Fibonacci Numbers: Fact versus Fiction",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "4oyyXC5IzEE"
      },
      {
        "id": 3,
        "title": "3. The Birth of Algebra",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "FME9avU3u2Y"
      },
      {
        "id": 4,
        "title": "4. Calculus: One of the Most Successful Technologies",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "8ZLC0egL6pc"
      },
      {
        "id": 5,
        "title": "5. How Did Human Beings Acquire the Ability to do Math?",
        "duration": "50m",
        "topic": "History & Foundations of Math",
        "youtubeId": "NnVubBrATIU"
      }
    ],
    "year": 2011,
    "language": "English",
    "rating": 4.94,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 37,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-38-multiple-view-geometry",
    "code": "MATH-38",
    "title": "Multiple View Geometry",
    "description": "Technical University of Munich course on 3D computer vision geometry: Lie groups SO(3)/SE(3), projective geometry, epipolar geometry, essential/fundamental matrices, and bundle adjustment.",
    "category": "math",
    "subtopic": "Geometry & Topology",
    "instructor": "Prof. Daniel Cremers",
    "institution": "TU Munich",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 24,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLTBdjV_4f-EJn6udZ34tht9EVIW7lbeo4",
    "playlistId": "PLTBdjV_4f-EJn6udZ34tht9EVIW7lbeo4",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Proof-based undergraduate mathematics",
      "Multivariable calculus & linear algebra"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Multiple View Geometry",
      "Master core theorems, derivations, and problem-solving methods in Geometry & Topology",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Multiple View Geometry - Lecture 1 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "RDkwklFGMfo"
      },
      {
        "id": 2,
        "title": "Multiple View Geometry - Lecture 2 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "6VbbYXpBIqA"
      },
      {
        "id": 3,
        "title": "Multiple View Geometry - Lecture 3 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "khLM8VV8LuM"
      },
      {
        "id": 4,
        "title": "Multiple View Geometry - Lecture 4 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "IM1lXkhaIZc"
      },
      {
        "id": 5,
        "title": "Multiple View Geometry - Lecture 5 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "H6WEt3xOyPU"
      },
      {
        "id": 6,
        "title": "Multiple View Geometry - Lecture 6 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "WCyKnuhM1CE"
      },
      {
        "id": 7,
        "title": "Multiple View Geometry - Lecture 7 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "5Ih3CwoSw_I"
      },
      {
        "id": 8,
        "title": "Multiple View Geometry - Lecture 8 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "9fvopDHdrFg"
      },
      {
        "id": 9,
        "title": "Multiple View Geometry - Lecture 9 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "lQE5HgPFQ4M"
      },
      {
        "id": 10,
        "title": "Multiple View Geometry - Lecture 10 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "kjnMPg3Eo5w"
      },
      {
        "id": 11,
        "title": "Multiple View Geometry - Lecture 11 (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "Y-5gPheGSCc"
      },
      {
        "id": 12,
        "title": "Multiple View Geometry - Lecture 12a (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "712JQ1WdjrM"
      },
      {
        "id": 13,
        "title": "Multiple View Geometry - Lecture 12b (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "UTcFkJj91JI"
      },
      {
        "id": 14,
        "title": "Multiple View Geometry - Lecture 12c (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "ZK3eFPpc4KE"
      },
      {
        "id": 15,
        "title": "Multiple View Geometry - Lecture 12d (Prof. Daniel Cremers)",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "EojzvJeZyo0"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 38,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-39-multivariable-calculus-mit-18-02-denis-aurou",
    "code": "MATH-39",
    "title": "Multivariable Calculus (MIT 18.02 — Denis Auroux)",
    "description": "MIT 18.02 lectures by Denis Auroux covering vectors, matrices, partial derivatives, gradients, double/triple integrals, line integrals, Green’s theorem, Stokes’ theorem, and Divergence theorem.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. Denis Auroux",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 32,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL4C4C8A7D06566F38",
    "playlistId": "PL4C4C8A7D06566F38",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Multivariable Calculus (MIT 18.02 — Denis Auroux)",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lec 1: Dot product | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "PxCxlsl_YwY"
      },
      {
        "id": 2,
        "title": "Lec 2: Determinants; cross product | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "9FLItlbBUPY"
      },
      {
        "id": 3,
        "title": "Lec 3: Matrices; inverse matrices | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "bHdzkFrgRcA"
      },
      {
        "id": 4,
        "title": "Lec 4: Square systems; equations of planes | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "YBajUR3EFSM"
      },
      {
        "id": 5,
        "title": "Lec 5: Parametric equations for lines and curves | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "57jzPlxf4fk"
      },
      {
        "id": 6,
        "title": "Lec 6: Velocity, acceleration; Kepler's second law | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "0D4BbCa4gHo"
      },
      {
        "id": 7,
        "title": "Lec 7: Review | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "U1EcnfTKXJ0"
      },
      {
        "id": 8,
        "title": "Lec 8: Level curves; partial derivatives; tangent plane | MIT 18.02 Multivariable Calculus, Fall 07",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "dK3NEf13nPc"
      },
      {
        "id": 9,
        "title": "Lec 9: Max-min problems; least squares | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "UYe98CcxPbs"
      },
      {
        "id": 10,
        "title": "Lec 10: Second derivative test; boundaries & infinity | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "3_goGnJm5sA"
      },
      {
        "id": 11,
        "title": "Lec 11: Differentials; chain rule | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "7eZVshlT33Q"
      },
      {
        "id": 12,
        "title": "Lec 12: Gradient; directional derivative; tangent plane | MIT 18.02 Multivariable Calculus, Fall 07",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "2XraaWefBd8"
      },
      {
        "id": 13,
        "title": "Lec 13: Lagrange multipliers | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "15HVevXRsBA"
      },
      {
        "id": 14,
        "title": "Lec 14: Non-independent variables | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "23xbkrpQuAo"
      },
      {
        "id": 15,
        "title": "Lec 15: Partial differential equations; review | MIT 18.02 Multivariable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "ChiM2-MV-qM"
      }
    ],
    "year": 2007,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 39,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-40-probability-for-math-science",
    "code": "MATH-40",
    "title": "Probability for Math Science",
    "description": "UCLA probability lecture series covering axioms of probability, conditional probability, discrete and continuous random variables, expectation, generating functions, and limit theorems.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Herbert Enderton",
    "institution": "UCLA",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL5BE09709EECF36AA",
    "playlistId": "PL5BE09709EECF36AA",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Probability for Math Science",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Probability for Life Science, Lecture 1, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "qol7ApM1Gv4"
      },
      {
        "id": 2,
        "title": "Probability for Life Science, Lecture 2, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "iyxF_3M39U0"
      },
      {
        "id": 3,
        "title": "Probability for Life Science, Lecture 3, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "yzakxCyvl0k"
      },
      {
        "id": 4,
        "title": "Probability for Life Science, Lecture 4, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "6PsfJDWx1JE"
      },
      {
        "id": 5,
        "title": "Probability for Life Science, Lecture 5, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "YTjSlblVFM0"
      },
      {
        "id": 6,
        "title": "Probability for Life Science, Lecture 6, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "fEJZeikanUs"
      },
      {
        "id": 7,
        "title": "Probability for Life Science, Lecture 7, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "0eWUVhUUGsM"
      },
      {
        "id": 8,
        "title": "Probability for Life Science, Lecture 8, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "vgH6BAq9mqI"
      },
      {
        "id": 9,
        "title": "Probability for Life Science, Lecture 9, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "mgZh9VrxXnQ"
      },
      {
        "id": 10,
        "title": "Probability for Life Science, Lecture 10, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "gSdPBlmQv_0"
      },
      {
        "id": 11,
        "title": "Probability for Life Science, Lecture 11, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "m-IyfFehhfE"
      },
      {
        "id": 12,
        "title": "Probability for Life Science, Lecture 12, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "EPV3YCmJcxA"
      },
      {
        "id": 13,
        "title": "Probability for Life Science, Lecture 13, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "CrQZLyrUtkQ"
      },
      {
        "id": 14,
        "title": "Probability for Life Science, Lecture 14, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "hXQQglzZxro"
      },
      {
        "id": 15,
        "title": "Probability for Life Science, Lecture 15, Math 3C, UCLA",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "KTBNIhqFJvQ"
      }
    ],
    "year": 2009,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 40,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-41-rational-trigonometry",
    "code": "MATH-41",
    "title": "Rational Trigonometry",
    "description": "Algebraic reformulation of trigonometry replacing distance and angle with quadrance and spread, enabling exact rational geometric computation without transcendental approximations.",
    "category": "math",
    "subtopic": "Geometry & Topology",
    "instructor": "Prof. N.J. Wildberger",
    "institution": "UNSW Sydney",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 18,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLD6BAC8FA4287A3DD",
    "playlistId": "PLD6BAC8FA4287A3DD",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Rational Trigonometry",
      "Master core theorems, derivations, and problem-solving methods in Geometry & Topology",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "An Invitation to Geometry | WildTrig: Intro to Rational Trigonometry 0 | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "GGj399xIssQ"
      },
      {
        "id": 2,
        "title": "Why Trig is Hard | WildTrig: Intro to Rational Trigonometry | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "ZYWHfvij94U"
      },
      {
        "id": 3,
        "title": "Quadrance via Pythagoras and Archimedes | WildTrig: Intro to Rational Trigonometry | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "3GU9mGyxz04"
      },
      {
        "id": 4,
        "title": "Spread, Angles and Astronomy | WildTrig: Intro to Rational Trigonometry | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "9wd0i44vK04"
      },
      {
        "id": 5,
        "title": "Five Main Laws of Rational Trigonometry | WildTrig: Intro to Rational Trigonometry | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "Oe2DZc6BXZk"
      },
      {
        "id": 6,
        "title": "Applications of Rational Trigonometry | WildTrig: Intro to Rational Trigonometry | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "BfqSln90zrA"
      },
      {
        "id": 7,
        "title": "Heron's Formula Viewed Rationally | WildTrig: Intro to Rational Trigonometry | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "hooQuHLS-kk"
      },
      {
        "id": 8,
        "title": "Solving Triangles with Rational Trigonometry | WildTrig: Intro to Rational Trigonometry",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "csprnzWN_lE"
      },
      {
        "id": 9,
        "title": "Centers of Triangles with Rational Trigonometry | WildTrig: Intro to Rational Trigonometry",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "MIyPfv5Os6Y"
      },
      {
        "id": 10,
        "title": "Laws of Proportion for a Triangle | WildTrig: Intro to Rational Trigonometry | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "L9Xz3Es16wo"
      },
      {
        "id": 11,
        "title": "Geometry of Circles with Rational Trigonometry | WildTrig: Intro to Rational Trigonometry",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "N7orImM4vsM"
      },
      {
        "id": 12,
        "title": "Applications of rational trig to surveying (I) | WildTrig | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "2Zd4931chJU"
      },
      {
        "id": 13,
        "title": "Cartesian coordinates and geometry | WildTrig: Intro to Rational Trigonometry | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "a6Pk-kbzhxA"
      },
      {
        "id": 14,
        "title": "Why spreads are better than angles | WildTrig: Intro to Rational Trigonometry | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "0gWWDUtmf-w"
      },
      {
        "id": 15,
        "title": "Rational parameters for circles | WildTrig: Intro to Rational Trigonometry | N J Wildberger",
        "duration": "50m",
        "topic": "Geometry & Topology",
        "youtubeId": "Ui8OvmzDn7o"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 41,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-42-real-analysis-iit-madras",
    "code": "MATH-42",
    "title": "Real Analysis (IIT Madras)",
    "description": "IIT Madras rigorous analysis course covering completeness of the reals, metric spaces, Cauchy sequences, continuity, uniform convergence, Riemann integration, and differentiability.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. S.H. Kulkarni",
    "institution": "IIT Madras",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 36,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLbMVogVj5nJSxFihV-ec4A3z_FOGPRCo-",
    "playlistId": "PLbMVogVj5nJSxFihV-ec4A3z_FOGPRCo-",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Proof-based undergraduate mathematics",
      "Multivariable calculus & linear algebra"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Real Analysis (IIT Madras)",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Mod-01 Lec-1 Introduction",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "md5UCR7mcIY"
      },
      {
        "id": 2,
        "title": "Mod-01 Lec-02 Functions and Relations",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "jZXHzpq-vmM"
      },
      {
        "id": 3,
        "title": "Mod-01 Lec-3 Finite and Infinite Sets",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "V_xMloDlD4o"
      },
      {
        "id": 4,
        "title": "Mod-01 Lec-4 Countable Sets",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Xx7ULr79fy0"
      },
      {
        "id": 5,
        "title": "Mod-01 Lec-5 Uncountable Sets, Cardinal Numbers",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "4sTWVBmY0Xc"
      },
      {
        "id": 6,
        "title": "Mod-02 Lec-06 Real Number System",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "icvUO26GVR8"
      },
      {
        "id": 7,
        "title": "Mod-02 Lec-7 LUB Axiom",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "ks2JbQMf7gI"
      },
      {
        "id": 8,
        "title": "Mod-02 Lec-08 Sequences of Real Numbers",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "VLv1adcoiWo"
      },
      {
        "id": 9,
        "title": "Mod-02 Lec-09 Sequences of Real Numbers - continued",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "3YqjFRGEwOc"
      },
      {
        "id": 10,
        "title": "Mod-02 Lec-10 Sequences of Real Numbers - continued...",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "oiXZsdORD_U"
      },
      {
        "id": 11,
        "title": "Mod-02 Lec-11 Infinite Series of Real Numbers",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "uWxprai6lvo"
      },
      {
        "id": 12,
        "title": "Mod-02 Lec-12 Series of nonnegative Real Numbers",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "F8pP0NLGkb4"
      },
      {
        "id": 13,
        "title": "Mod-02 Lec-13 Conditional Convergence",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "w3Z5XtqZ3r4"
      },
      {
        "id": 14,
        "title": "Mod-03 Lec-14 Metric Spaces: Definition and Examples",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Af03P1xVNSs"
      },
      {
        "id": 15,
        "title": "Mod-03 Lec-15 Metric Spaces: Examples and Elementary Concepts",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Ry07_mO-iac"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.85,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 42,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-43-real-analysis-harvey-mudd",
    "code": "MATH-43",
    "title": "Real Analysis (Harvey Mudd)",
    "description": "Beloved Harvey Mudd College Real Analysis series by Francis Su covering Dedekind cuts, cardinality, topology of metric spaces, compactness, connectedness, and sequences of functions.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. Francis Su",
    "institution": "Harvey Mudd College",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 26,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL0E754696F72137EC",
    "playlistId": "PL0E754696F72137EC",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Proof-based undergraduate mathematics",
      "Multivariable calculus & linear algebra"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Real Analysis (Harvey Mudd)",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Real Analysis, Lecture 1: Constructing the Rational Numbers",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "sqEyWLGvvdw"
      },
      {
        "id": 2,
        "title": "Real Analysis, Lecture 2: Properties of Q",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "gTgkrVATzmk"
      },
      {
        "id": 3,
        "title": "Real Analysis, Lecture 3: Construction of the Reals",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "fsMvCk9ZN7w"
      },
      {
        "id": 4,
        "title": "Real Analysis, Lecture 4: The Least Upper Bound Property",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "0EVe8Amvqig"
      },
      {
        "id": 5,
        "title": "Real Analysis, Lecture 5: Complex Numbers",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "63HpaUFEtXY"
      },
      {
        "id": 6,
        "title": "Real Analysis, Lecture 6: Principle of Induction",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "D3qVXZd-ONo"
      },
      {
        "id": 7,
        "title": "Real Analysis, Lecture 7: Countable and Uncountable Sets",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "mciBPGCvpBk"
      },
      {
        "id": 8,
        "title": "Real Analysis, Lecture 8: Cantor Diagonalization and Metric Spaces",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "c8uDJt5-ZYM"
      },
      {
        "id": 9,
        "title": "Real Analysis, Lecture 9: Limit Points",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Ebnoxgp8mLM"
      },
      {
        "id": 10,
        "title": "Real Analysis, Lecture 10: The Relationship Between Open and Closed Sets",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "6zs_PTUfKAk"
      },
      {
        "id": 11,
        "title": "Real Analysis, Lecture 11: Compact Sets",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "zeVA74yivyg"
      },
      {
        "id": 12,
        "title": "Real Analysis, Lecture 12: Relationship of Compact Sets to Closed Sets",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "kkKfRaI-cqs"
      },
      {
        "id": 13,
        "title": "Real Analysis, Lecture 13: Compactness and the Heine-Borel Theorem",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "AQHVdiXRXQA"
      },
      {
        "id": 14,
        "title": "Real Analysis, Lecture 14: Connected Sets, Cantor Sets",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "dazO9UoKmyA"
      },
      {
        "id": 15,
        "title": "Real Analysis, Lecture 15: Convergence of Sequences",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "VEx3Ys6JAJo"
      }
    ],
    "year": 2010,
    "language": "English",
    "rating": 4.86,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 43,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-44-regression-analysis",
    "code": "MATH-44",
    "title": "Regression Analysis",
    "description": "IIT Kharagpur NPTEL statistics course covering simple and multiple linear regression, ordinary least squares, residual diagnostics, multicollinearity, model selection, and generalized linear models.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Soumen Maity",
    "institution": "IIT Kharagpur",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 34,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLbMVogVj5nJSpj5sl-8tdKARg1lw2wEa-",
    "playlistId": "PLbMVogVj5nJSpj5sl-8tdKARg1lw2wEa-",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Regression Analysis",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Simple Linear Regression(Part A)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "OQV8WmUdeIo"
      },
      {
        "id": 2,
        "title": "Simple Linear Regression (Part B)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "Z_GyV_SuFTI"
      },
      {
        "id": 3,
        "title": "Simple Linear Regression (Part C)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "HcIVc7TI_z0"
      },
      {
        "id": 4,
        "title": "Simple Linear Regression (Part D)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "tkvFMXe3F9c"
      },
      {
        "id": 5,
        "title": "Simple Linear Regression (Part E)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "jCZvAnkAetw"
      },
      {
        "id": 6,
        "title": "Multiple Linear Regression (Part A)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "LhGFXO1NQLk"
      },
      {
        "id": 7,
        "title": "Multiple Linear Regression (Part B)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "4jTeyIc9bVA"
      },
      {
        "id": 8,
        "title": "Multiple Linear Regression (Part C)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "b0S51s4N7_0"
      },
      {
        "id": 9,
        "title": "Multiple Linear Regression (Part D)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "H-V7qXysciE"
      },
      {
        "id": 10,
        "title": "Selecting the BEST Regression Model (Part A)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "eaclT5JyNEI"
      },
      {
        "id": 11,
        "title": "Selecting the BEST Regression Model (Part B)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "uDSG_Q0gA1A"
      },
      {
        "id": 12,
        "title": "Selecting the BEST Regression Model (Part C)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "aITwpzQL-VA"
      },
      {
        "id": 13,
        "title": "Selecting the BEST Regression Model (Part D)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "lt3xcYdYqGI"
      },
      {
        "id": 14,
        "title": "Multicollinearity (Part A)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "03kNMY6DgmA"
      },
      {
        "id": 15,
        "title": "Multicollinearity (Part B)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "v3lse6xMUUg"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.87,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 44,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-45-sets-counting-and-probability",
    "code": "MATH-45",
    "title": "Sets, Counting, and Probability",
    "description": "Harvard Extension School Math E-156 course introducing set theory, combinatorics, conditional probability, Bayes’ rule, Markov chains, and expectation with R simulations.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Paul Bamberg",
    "institution": "Harvard University",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 24,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLelIK3uylPMFx0ChiZsKts8cs46wu9CJb",
    "playlistId": "PLelIK3uylPMFx0ChiZsKts8cs46wu9CJb",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Sets, Counting, and Probability",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lec 1 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "kNDC3oJInLE"
      },
      {
        "id": 2,
        "title": "Lec 2 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "1qBVbWZzJ2U"
      },
      {
        "id": 3,
        "title": "Lec 3 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "q8vQ7Lexqqo"
      },
      {
        "id": 4,
        "title": "Lec 4 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "LmpXhw79jZs"
      },
      {
        "id": 5,
        "title": "Lec 5 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "waysJKhX-p0"
      },
      {
        "id": 6,
        "title": "Lec 6 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "u8nGeOZtTSA"
      },
      {
        "id": 7,
        "title": "Lec 7 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "kCNTozU9jjA"
      },
      {
        "id": 8,
        "title": "Lec 8 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "UkjFWgNlEtE"
      },
      {
        "id": 9,
        "title": "Lec 9 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "zEFzgWeBe2A"
      },
      {
        "id": 10,
        "title": "Lec 10 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "UYK1SlOr7SA"
      },
      {
        "id": 11,
        "title": "Lec 11 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "wVCOGKBs-NY"
      },
      {
        "id": 12,
        "title": "Lec 12 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "4U1nH33asvo"
      },
      {
        "id": 13,
        "title": "Lec 13 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "J4YJftZEIDY"
      },
      {
        "id": 14,
        "title": "Lec 14 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "szddJVOfJAQ"
      },
      {
        "id": 15,
        "title": "Lec 15 | Sets, Counting, and Probability",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "AgzonBtocLQ"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.88,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 45,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-46-single-variable-calculus-mit-18-01-david-jer",
    "code": "MATH-46",
    "title": "Single Variable Calculus (MIT 18.01 — David Jerison)",
    "description": "MIT 18.01 lectures by David Jerison covering differentiation, implicit derivatives, optimization, integration, volumes of revolution, L’Hôpital’s rule, improper integrals, and Taylor series.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. David Jerison",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 34,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL932DFB033CDEF278",
    "playlistId": "PL932DFB033CDEF278",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Single Variable Calculus (MIT 18.01 — David Jerison)",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lec 1 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "7K1sB05pE0A"
      },
      {
        "id": 2,
        "title": "Lec 2 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "ryLdyDrBfvI"
      },
      {
        "id": 3,
        "title": "Lec 3 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "kCPVBl953eY"
      },
      {
        "id": 4,
        "title": "Lec 4 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "4sTKcvYMNxk"
      },
      {
        "id": 5,
        "title": "Lec 5 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "5q_3FDOkVRQ"
      },
      {
        "id": 6,
        "title": "Lec 6 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "9v25gg2qJYE"
      },
      {
        "id": 7,
        "title": "Lec 7: Exam 1 review | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "eHJuAByQf5A"
      },
      {
        "id": 8,
        "title": "Lec 9 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "BSAA0akmPEU"
      },
      {
        "id": 9,
        "title": "Lec 10 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "eRCN3daFCmU"
      },
      {
        "id": 10,
        "title": "Lec 11 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "twzGBqPeW0M"
      },
      {
        "id": 11,
        "title": "Lec 12 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "YN7k_bXXggY"
      },
      {
        "id": 12,
        "title": "Lec 13 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "sRIDVAcoG5A"
      },
      {
        "id": 13,
        "title": "Lec 14 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "4Q37iOyBq44"
      },
      {
        "id": 14,
        "title": "Lec 15 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "-MI0b4h3rS0"
      },
      {
        "id": 15,
        "title": "Lec 16 | MIT 18.01 Single Variable Calculus, Fall 2007",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "60VGKnYBpbg"
      }
    ],
    "year": 2006,
    "language": "English",
    "rating": 4.89,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 46,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-47-statistics-san-jose-state",
    "code": "MATH-47",
    "title": "Statistics (San Jose State)",
    "description": "Self-paced introductory statistics course covering data visualization, central tendency, variability, normal distributions, t-tests, ANOVA, and correlation.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "San Jose State University Faculty",
    "institution": "San Jose State / Udacity",
    "platform": "Open Culture",
    "difficulty": "Introductory",
    "durationHours": 18,
    "lectureCount": 3,
    "sourceUrl": "https://imp.i115008.net/x99Q0v",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Statistics (San Jose State)",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Statistics (San Jose State) — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 2,
        "title": "Statistics (San Jose State) — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 3,
        "title": "Statistics (San Jose State) — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Probability & Statistics"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.9,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 47,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-48-statistics-for-applications-mit-18-650",
    "code": "MATH-48",
    "title": "Statistics for Applications (MIT 18.650)",
    "description": "MIT 18.650 rigorous mathematical statistics: parametric estimation, maximum likelihood, Fisher information, hypothesis testing, chi-square tests, linear regression, and PCA.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Philippe Rigollet",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 28,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP60uVBMaoNERc6knT_MgPKS0",
    "playlistId": "PLUl4u3cNGP60uVBMaoNERc6knT_MgPKS0",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "Proof-based undergraduate mathematics",
      "Multivariable calculus & linear algebra"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Statistics for Applications (MIT 18.650)",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "1. Introduction to Statistics",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "VPZD_aij8H0"
      },
      {
        "id": 2,
        "title": "2. Introduction to Statistics (cont.)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "C_W1adH-NVE"
      },
      {
        "id": 3,
        "title": "3. Parametric Inference",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "TSkDZbGS94k"
      },
      {
        "id": 4,
        "title": "4. Parametric Inference (cont.) and Maximum Likelihood Estimation",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "rLlZpnT02ZU"
      },
      {
        "id": 5,
        "title": "5. Maximum Likelihood Estimation (cont.)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "0Va2dOLqUfM"
      },
      {
        "id": 6,
        "title": "6. Maximum Likelihood Estimation (cont.) and the Method of Moments",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "JTbZP0yt9qc"
      },
      {
        "id": 7,
        "title": "7. Parametric Hypothesis Testing",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "phbw9r1iUDI"
      },
      {
        "id": 8,
        "title": "8. Parametric Hypothesis Testing (cont.)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "4HRhg4eUiMo"
      },
      {
        "id": 9,
        "title": "9. Parametric Hypothesis Testing (cont.)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "QXkOaifVfW4"
      },
      {
        "id": 10,
        "title": "11. Parametric Hypothesis Testing (cont.) and Testing Goodness of Fit",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "a66tfLdr6oY"
      },
      {
        "id": 11,
        "title": "12. Testing Goodness of Fit (cont.)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "vMaKx9fmJHE"
      },
      {
        "id": 12,
        "title": "13. Regression",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "yP1S37BiEsQ"
      },
      {
        "id": 13,
        "title": "14. Regression (cont.)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "JBIz7UadY5M"
      },
      {
        "id": 14,
        "title": "15. Regression (cont.)",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "V4xOdtqic3o"
      },
      {
        "id": 15,
        "title": "17. Bayesian Statistics",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "bFZ-0FH5hfs"
      }
    ],
    "year": 2016,
    "language": "English",
    "rating": 4.91,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 48,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-49-statistics-for-the-behavioral-sciences",
    "code": "MATH-49",
    "title": "Statistics for the Behavioral Sciences",
    "description": "NYU lectures introducing statistical reasoning for psychology and social research: distributions, z-scores, t-tests, one-way and factorial ANOVA, correlation, and chi-square.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Elizabeth Bauer",
    "institution": "NYU",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 24,
    "lectureCount": 3,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL65EEC7C0F625F8DF",
    "playlistId": "PL65EEC7C0F625F8DF",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Statistics for the Behavioral Sciences",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Statistics for the Behavioral Sciences — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 2,
        "title": "Statistics for the Behavioral Sciences — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 3,
        "title": "Statistics for the Behavioral Sciences — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Probability & Statistics"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.92,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 49,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-50-statistics-for-the-social-sciences",
    "code": "MATH-50",
    "title": "Statistics for the Social Sciences",
    "description": "Duke University course applying descriptive and inferential statistics, sampling theory, regression, and quantitative research methods to social science data.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Brad Fulton",
    "institution": "Duke University",
    "platform": "Open Culture",
    "difficulty": "Introductory",
    "durationHours": 22,
    "lectureCount": 3,
    "sourceUrl": "https://itunes.apple.com/us/itunes-u/statistics-for-social-sciences/id597583061?mt=10",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Statistics for the Social Sciences",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Statistics for the Social Sciences — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 2,
        "title": "Statistics for the Social Sciences — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Probability & Statistics"
      },
      {
        "id": 3,
        "title": "Statistics for the Social Sciences — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Probability & Statistics"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 50,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-51-statistics-110-introduction-to-probability-h",
    "code": "MATH-51",
    "title": "Statistics 110: Introduction to Probability (Harvard)",
    "description": "Harvard’s legendary Stat 110 course by Joe Blitzstein covering counting, conditional probability, random variables, famous distributions, expectation, conditional expectation, and Markov chains.",
    "category": "math",
    "subtopic": "Probability & Statistics",
    "instructor": "Prof. Joseph Blitzstein",
    "institution": "Harvard University",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 34,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL2SOU6wwxB0uwwH80KTQ6ht66KWxbzTIo",
    "playlistId": "PL2SOU6wwxB0uwwH80KTQ6ht66KWxbzTIo",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Statistics 110: Introduction to Probability (Harvard)",
      "Master core theorems, derivations, and problem-solving methods in Probability & Statistics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture 1: Probability and Counting | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "KbB0FjPg0mw"
      },
      {
        "id": 2,
        "title": "Lecture 2: Story Proofs, Axioms of Probability | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "FJd_1H3rZGg"
      },
      {
        "id": 3,
        "title": "Lecture 3: Birthday Problem, Properties of Probability | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "LZ5Wergp_PA"
      },
      {
        "id": 4,
        "title": "Lecture 4: Conditional Probability | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "P7NE4WF8j-Q"
      },
      {
        "id": 5,
        "title": "Lecture 5: Conditioning Continued, Law of Total Probability | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "JzDvVgNDxo8"
      },
      {
        "id": 6,
        "title": "Lecture 6: Monty Hall, Simpson's Paradox | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "fDcjhAKuhqQ"
      },
      {
        "id": 7,
        "title": "Lecture 7: Gambler's Ruin and Random Variables | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "PNrqCdslGi4"
      },
      {
        "id": 8,
        "title": "Lecture 8: Random Variables and Their Distributions | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "k2BB0p8byGA"
      },
      {
        "id": 9,
        "title": "Lecture 9: Expectation, Indicator Random Variables, Linearity | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "LX2q356N2rU"
      },
      {
        "id": 10,
        "title": "Lecture 10: Expectation Continued | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "P1fSFvhPf7Q"
      },
      {
        "id": 11,
        "title": "Lecture 11: The Poisson distribution | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "TD1N4hxqMzY"
      },
      {
        "id": 12,
        "title": "Lecture 12: Discrete vs. Continuous, the Uniform | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "Tci---bVs60"
      },
      {
        "id": 13,
        "title": "Lecture 13: Normal distribution | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "72QjzHnYvL0"
      },
      {
        "id": 14,
        "title": "Lecture 14: Location, Scale, and LOTUS | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "9vp1Ll2NpRw"
      },
      {
        "id": 15,
        "title": "Lecture 15: Midterm Review | Statistics 110",
        "duration": "50m",
        "topic": "Probability & Statistics",
        "youtubeId": "yFRZf81sB5k"
      }
    ],
    "year": 2011,
    "language": "English",
    "rating": 4.94,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 51,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-52-the-calculus-lifesaver",
    "code": "MATH-52",
    "title": "The Calculus Lifesaver",
    "description": "Princeton University review lectures by Adrian Banner demystifying limits, continuity, derivatives, integration techniques, and series convergence with step-by-step problem strategies.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Prof. Adrian Banner",
    "institution": "Princeton University",
    "platform": "Open Culture",
    "difficulty": "Introductory",
    "durationHours": 24,
    "lectureCount": 3,
    "sourceUrl": "https://www.openculture.com/2011/11/calculus_lifesaver_a_free_online_course.html",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in The Calculus Lifesaver",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Calculus Lifesaver — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      },
      {
        "id": 2,
        "title": "The Calculus Lifesaver — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      },
      {
        "id": 3,
        "title": "The Calculus Lifesaver — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Calculus & Analysis"
      }
    ],
    "year": 2011,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 52,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-53-the-infinite-quest",
    "code": "MATH-53",
    "title": "The Infinite Quest",
    "description": "Mathematician Peter Cameron explores the nature of mathematical infinity from Zeno’s paradoxes and Hilbert’s Hotel to Cantor’s transfinite cardinals and set theory.",
    "category": "math",
    "subtopic": "History & Foundations of Math",
    "instructor": "Prof. Peter Cameron",
    "institution": "Queen Mary University of London",
    "platform": "Open Culture",
    "difficulty": "Introductory",
    "durationHours": 4,
    "lectureCount": 3,
    "sourceUrl": "https://iai.tv/iai-academy/courses/info?course=the-infinite-quest",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "High school algebra & functions"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in The Infinite Quest",
      "Master core theorems, derivations, and problem-solving methods in History & Foundations of Math",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Infinite Quest — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "History & Foundations of Math"
      },
      {
        "id": 2,
        "title": "The Infinite Quest — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "History & Foundations of Math"
      },
      {
        "id": 3,
        "title": "The Infinite Quest — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "History & Foundations of Math"
      }
    ],
    "year": 2017,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 53,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-54-theory-of-computation-mit-18-404j",
    "code": "MATH-54",
    "title": "Theory of Computation (MIT 18.404J)",
    "description": "MIT 18.404J taught by Michael Sipser covering finite automata, regular and context-free languages, Turing machines, decidability, reducibility, P vs NP, and space complexity.",
    "category": "math",
    "subtopic": "Discrete Math & Logic",
    "instructor": "Prof. Michael Sipser",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 30,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP60_JNv2MmK3wkOt9syvfQWY",
    "playlistId": "PLUl4u3cNGP60_JNv2MmK3wkOt9syvfQWY",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Proof-based undergraduate mathematics",
      "Multivariable calculus & linear algebra"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Theory of Computation (MIT 18.404J)",
      "Master core theorems, derivations, and problem-solving methods in Discrete Math & Logic",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "1. Introduction, Finite Automata, Regular Expressions",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "9syvZr-9xwk"
      },
      {
        "id": 2,
        "title": "2. Nondeterminism, Closure Properties, Conversion of Regular Expressions to FA",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "oNsscmUwjMU"
      },
      {
        "id": 3,
        "title": "3. Regular Pumping Lemma, Conversion of FA to Regular Expressions",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "KAySmSEGc9U"
      },
      {
        "id": 4,
        "title": "4. Pushdown Automata, Conversion of CFG to PDA and Reverse Conversion",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "m9eHViDPAJQ"
      },
      {
        "id": 5,
        "title": "5. CF Pumping Lemma, Turing Machines",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "IycOPFmEQk8"
      },
      {
        "id": 6,
        "title": "6. TM Variants, Church-Turing Thesis",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "TTArY7ojshU"
      },
      {
        "id": 7,
        "title": "7. Decision Problems for Automata and Grammars",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "4MgN6uxd4i4"
      },
      {
        "id": 8,
        "title": "8. Undecidability",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "3PzuSPQPEU4"
      },
      {
        "id": 9,
        "title": "9. Reducibility",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "N28g_YBXY8Y"
      },
      {
        "id": 10,
        "title": "10. Computation History Method",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "MGqoLm2aAgc"
      },
      {
        "id": 11,
        "title": "11. Recursion Theorem and Logic",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "N-_XmLanPYg"
      },
      {
        "id": 12,
        "title": "12. Time Complexity",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "asjAc90L8rE"
      },
      {
        "id": 13,
        "title": "14. P and NP, SAT, Poly-Time Reducibility",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "1VhnDdQsELo"
      },
      {
        "id": 14,
        "title": "15. NP-Completeness",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "iZPzBHGDsWI"
      },
      {
        "id": 15,
        "title": "16. Cook-Levin Theorem",
        "duration": "50m",
        "topic": "Discrete Math & Logic",
        "youtubeId": "6Az1gtDRaAU"
      }
    ],
    "year": 2020,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 54,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-55-topics-in-mathematics-with-applications-in-f",
    "code": "MATH-55",
    "title": "Topics in Mathematics with Applications in Finance (MIT 18.S096)",
    "description": "MIT 18.S096 bridging probability, linear algebra, stochastic processes, time-series analysis, volatility modeling, Black-Scholes PDEs, and quantitative risk management.",
    "category": "math",
    "subtopic": "Applied & Financial Mathematics",
    "instructor": "Prof. Peter Kempthorne, Vasily Strela & Faculty",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Advanced",
    "durationHours": 30,
    "lectureCount": 3,
    "sourceUrl": "https://ocw.mit.edu/courses/mathematics/18-s096-topics-in-mathematics-with-applications-in-finance-fall-2013/",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "Proof-based undergraduate mathematics",
      "Multivariable calculus & linear algebra"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Topics in Mathematics with Applications in Finance (MIT 18.S096)",
      "Master core theorems, derivations, and problem-solving methods in Applied & Financial Mathematics",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Topics in Mathematics with Applications in Finance (MIT 18.S096) — Module 1: Core Definitions & Foundations",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      },
      {
        "id": 2,
        "title": "Topics in Mathematics with Applications in Finance (MIT 18.S096) — Module 2: Theorems, Proofs & Problem Solving",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      },
      {
        "id": 3,
        "title": "Topics in Mathematics with Applications in Finance (MIT 18.S096) — Module 3: Applications & Synthesis",
        "duration": "50m",
        "topic": "Applied & Financial Mathematics"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 55,
    "repoSource": "open-culture-math"
  },
  {
    "id": "oc-math-56-vector-calculus",
    "code": "MATH-56",
    "title": "Vector Calculus",
    "description": "UNSW Sydney video series by Dr. Chris Tisdell covering vector-valued functions, directional derivatives, gradient, curl, divergence, line integrals, and Green’s & Stokes’ theorems.",
    "category": "math",
    "subtopic": "Calculus & Analysis",
    "instructor": "Dr. Chris Tisdell",
    "institution": "UNSW Sydney",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 18,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL283CA2107AD503A3",
    "playlistId": "PL283CA2107AD503A3",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Single-variable calculus",
      "Basic linear algebra or discrete math"
    ],
    "learningOutcomes": [
      "Build rigorous intuition and technical fluency in Vector Calculus",
      "Master core theorems, derivations, and problem-solving methods in Calculus & Analysis",
      "Apply mathematical reasoning to scientific, computational, and analytical challenges"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Applications of Double integrals. Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "22oMQY_zQ34"
      },
      {
        "id": 2,
        "title": "Path integrals - How to integrate over curves. Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "qQfWz8t40Gw"
      },
      {
        "id": 3,
        "title": "What is a vector field?? Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "peSbhgglvZo"
      },
      {
        "id": 4,
        "title": "What is the divergence? Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "9Qf1PIggBhA"
      },
      {
        "id": 5,
        "title": "What is the Curl? Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "tOyzmdnYEWA"
      },
      {
        "id": 6,
        "title": "What is a line integral? Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "FiRFwglJzq8"
      },
      {
        "id": 7,
        "title": "Applications of Line Integrals. Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "MK9AVLamII8"
      },
      {
        "id": 8,
        "title": "Fundamental theorem of line integrals. Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "yJjjYAuHlTs"
      },
      {
        "id": 9,
        "title": "What is Green's theorem? Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "iwWQIKOLo7o"
      },
      {
        "id": 10,
        "title": "Green's Theorem. Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "bEJc8P5ew80"
      },
      {
        "id": 11,
        "title": "Parametrised surfaces. Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "Jv_LbBwGLL0"
      },
      {
        "id": 12,
        "title": "What is a surface integral? (part 1) Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "aC728_wlrxo"
      },
      {
        "id": 13,
        "title": "More on surface integrals. Chris Tisdell UNSW",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "bHYaoVlG5fc"
      },
      {
        "id": 14,
        "title": "Surface integrals + vector fields. Chris Tisdell UNSW.",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "o9hQI_rB6IY"
      },
      {
        "id": 15,
        "title": "Divergence theorem of Gauss",
        "duration": "50m",
        "topic": "Calculus & Analysis",
        "youtubeId": "eSqznPrtzS4"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.85,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 56,
    "repoSource": "open-culture-math"
  }
];
