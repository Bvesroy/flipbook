import type { Course } from '../types/index.ts';

export const OPEN_CULTURE_ENGINEERING_URL = 'https://www.openculture.com/engineering_free_courses';

export const OPEN_CULTURE_ENGINEERING_COURSES: Course[] = [
  {
    "id": "oc-eng-01-advanced-visualization",
    "code": "ENG-01",
    "title": "Advanced Visualization",
    "description": "Scientific and engineering visualization techniques covering scalar, vector, and tensor field rendering, isosurface extraction, volume rendering, topological data analysis, and multi-resolution geometric modeling.",
    "category": "engineering",
    "subtopic": "Engineering Systems & Visualization",
    "instructor": "Prof. Bernd Hamann",
    "institution": "UC Davis",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 18,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLslgisHe5tBNnySlj9TlL-n-4jNEK-xgi",
    "playlistId": "PLslgisHe5tBNnySlj9TlL-n-4jNEK-xgi",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Computer Graphics",
      "Linear Algebra",
      "Multivariable Calculus"
    ],
    "learningOutcomes": [
      "Construct scalar and vector field visualization pipelines for scientific datasets",
      "Implement marching cubes isosurface extraction and direct volume rendering",
      "Analyze hierarchical multi-resolution meshes and topological feature descriptors"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Review of Essential Scalar Field Visualization Methods",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "QhQ8gEKCzNs"
      },
      {
        "id": 2,
        "title": "Ray Casting Based on Higher-degree Polynomial Data Approximation",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "LbAcP-VJtSM"
      },
      {
        "id": 3,
        "title": "Ray Casting Based on Piecewise Trilinear and Tricubic Approximation",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "zjcaBIcICmk"
      },
      {
        "id": 4,
        "title": "Review of Essential Vector/Flow Field Visualization Methods",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "aWGqOh3-e8o"
      },
      {
        "id": 5,
        "title": "Topological Flow Field Analysis/Visualization and Linear Vector Field Theory",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "s1hLgtgvquw"
      },
      {
        "id": 6,
        "title": "Introduction to Scattered Data Approximation",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "PEY6ugH39gI"
      },
      {
        "id": 7,
        "title": "Shepard's and Hardy's Multiquadric (and Reciprocal Multiquadric) Methods for the Trivariate Case",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "--XpvW-pph4"
      },
      {
        "id": 8,
        "title": "Motivation for Triangulation-based Scattered Data Approximation",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "gRstyjr95yk"
      },
      {
        "id": 9,
        "title": "Curved Elements - Part 1",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "Yi2prgEGGnI"
      },
      {
        "id": 10,
        "title": "Curved Elements - Part 2",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "W6WgDbbOPj8"
      },
      {
        "id": 11,
        "title": "Data Approximation over Triangle Meshes",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "Xch_XD-7wJk"
      },
      {
        "id": 12,
        "title": "Cubic Clough-Tocher Split Scheme for Volumetric/Trivariate Case",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "oyRQpTEBgBg"
      },
      {
        "id": 13,
        "title": "Data Structure Requirements for Voronoi Diagrams",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "OYId5bEn7Lo"
      },
      {
        "id": 14,
        "title": "Doo-Sabin Subdivision Scheme",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "KpemU9wlv2I"
      },
      {
        "id": 15,
        "title": "Sibson Interpolation for 3D/Volumetric Domains",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "MUEa4JAECok"
      }
    ],
    "year": 2015,
    "language": "English",
    "rating": 4.84,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 1,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-02-atomistic-modeling-materials",
    "code": "ENG-02",
    "title": "Atomistic Computer Modeling of Materials",
    "description": "MIT 3.320 graduate course on computational materials science: density functional theory (DFT), molecular dynamics, Monte Carlo statistical mechanics, and first-principles prediction of crystal structures and thermodynamic properties.",
    "category": "engineering",
    "subtopic": "Materials & Chemical Engineering",
    "instructor": "Prof. Gerbrand Ceder & Prof. Nicola Marzari",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 26,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL13CB8C2EDA4453ED",
    "playlistId": "PL13CB8C2EDA4453ED",
    "thumbnailPattern": "chemistry-lattice",
    "prerequisites": [
      "Quantum Mechanics",
      "Thermodynamics",
      "Solid-State Materials"
    ],
    "learningOutcomes": [
      "Apply density functional theory and electronic structure methods to crystalline solids",
      "Run molecular dynamics and Monte Carlo simulations for phase transitions",
      "Predict mechanical, electronic, and battery material properties from atomistic models"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lec 1 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "tynCH4dosA8"
      },
      {
        "id": 2,
        "title": "Lec 2 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "kHdqdTe7G44"
      },
      {
        "id": 3,
        "title": "Lec 3 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "HcQ7bdBGbEs"
      },
      {
        "id": 4,
        "title": "Lec 5 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "3HXG1kxmYVs"
      },
      {
        "id": 5,
        "title": "Lec 6 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "U5SKba2lCuw"
      },
      {
        "id": 6,
        "title": "Lec 7 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "-B96m5X2xCM"
      },
      {
        "id": 7,
        "title": "Lec 8 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "egK3Cih11J4"
      },
      {
        "id": 8,
        "title": "Lec 9 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "WAc7fQ1qzAc"
      },
      {
        "id": 9,
        "title": "Lec 11 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "zyId5iqW6Ig"
      },
      {
        "id": 10,
        "title": "Lec 13 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "gQ1YPzcHZqo"
      },
      {
        "id": 11,
        "title": "Lec 14 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "_CTZDDFaE5A"
      },
      {
        "id": 12,
        "title": "Lec 15 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "LInWiab7q6Q"
      },
      {
        "id": 13,
        "title": "Lec 17 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "3FumIu7Qito"
      },
      {
        "id": 14,
        "title": "Lec 18 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "ZsqPyPe7B5w"
      },
      {
        "id": 15,
        "title": "Lec 19 | MIT 3.320 Atomistic Computer Modeling of Materials",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "TqHS4tpujnw"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.85,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 2,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-03-basic-electronics",
    "code": "ENG-03",
    "title": "Basic Electronics",
    "description": "Foundational IIT Madras lecture series on semiconductor physics, p-n junction diodes, bipolar junction transistors (BJTs), MOSFETs, operational amplifiers, analog biasing, and digital logic circuits.",
    "category": "engineering",
    "subtopic": "Electrical & Electronics",
    "instructor": "Prof. T.S. Natarajan",
    "institution": "IIT Madras",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 36,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL7987F30C41A9ADCB",
    "playlistId": "PL7987F30C41A9ADCB",
    "thumbnailPattern": "os-kernel",
    "prerequisites": [
      "Basic Physics (Electricity & Magnetism)",
      "Circuit Analysis"
    ],
    "learningOutcomes": [
      "Analyze diode rectifiers, clippers, clampers, and Zener voltage regulation circuits",
      "Design and bias BJT and MOSFET small-signal amplifier stages",
      "Build active filters, integrators, and oscillators using operational amplifiers"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture - 1 Introduction to Basic Electronics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "w8Dq8blTmSA"
      },
      {
        "id": 2,
        "title": "Lecture - 2 Electronic Devices 1",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "qqQ8wO-lNmI"
      },
      {
        "id": 3,
        "title": "Lecture - 3 Electronics Devices",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "Wf19II0ts84"
      },
      {
        "id": 4,
        "title": "Lecture - 4 Some Useful Laws in Basic Electronics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "vfVVF58FtCc"
      },
      {
        "id": 5,
        "title": "Lecture - 5 Some Useful Theorems in Basic Electronics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "niRTw1nn45o"
      },
      {
        "id": 6,
        "title": "Lecture - 6 Semi Conductor Diodes",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "wo2S_G4ugz8"
      },
      {
        "id": 7,
        "title": "Lecture - 7 Application of Diodes",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "qhXZuVFhVzo"
      },
      {
        "id": 8,
        "title": "Lecture - 8 Wave Shaping using Diodes",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "YchvppCoSvc"
      },
      {
        "id": 9,
        "title": "Lecture - 9 Zener Diode Characteristics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "zjrSAuhTFPE"
      },
      {
        "id": 10,
        "title": "Lecture - 10 Transistors",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "hOT72IdQBbw"
      },
      {
        "id": 11,
        "title": "Lecture - 11 Transistor Biasing",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "PSdHf6yozyc"
      },
      {
        "id": 12,
        "title": "Lecture - 12 Transistor Biasing",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "9FJJre-HG_0"
      },
      {
        "id": 13,
        "title": "Lecture - 13 Basic Characteristic of an Amplifer",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "1b8VPJY_tPg"
      },
      {
        "id": 14,
        "title": "Lecture - 14 Hybrid Equivalent Circuit, H-Parameters",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "4rcopzJWayQ"
      },
      {
        "id": 15,
        "title": "Lecture - 15 Circuit Analysis using H-Parameters",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "aSVwZZng7YM"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.86,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 3,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-04-cellular-solids",
    "code": "ENG-04",
    "title": "Cellular Solids: Structure, Properties and Applications",
    "description": "MIT 3.054 exploring the mechanics, thermal behavior, and bio-inspired design of honeycombs, polymeric and metallic foams, wood, cork, trabecular bone, and lightweight sandwich structures.",
    "category": "engineering",
    "subtopic": "Materials & Chemical Engineering",
    "instructor": "Prof. Lorna Gibson",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 22,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP611bupB7ohUYEScjWb60mWW",
    "playlistId": "PLUl4u3cNGP611bupB7ohUYEScjWb60mWW",
    "thumbnailPattern": "chemistry-lattice",
    "prerequisites": [
      "Mechanics of Materials",
      "Materials Science Basics"
    ],
    "learningOutcomes": [
      "Model elastic modulus, plastic collapse, and fracture toughness of honeycombs and foams",
      "Design energy-absorbing structures and lightweight sandwich panels",
      "Relate natural cellular architectures (wood, bone, plant stems) to engineering materials"
    ],
    "modules": [
      {
        "id": 1,
        "title": "1. Introduction and Overview (MIT 3.054 Cellular Solids: Structure, Properties, Applications, S15)",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "hOZ6-geaRUo"
      },
      {
        "id": 2,
        "title": "2. Processing of Cellular Solids",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "bDnia4HJRqk"
      },
      {
        "id": 3,
        "title": "3. Structure of Cellular Solids",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "q-9YlXesHtI"
      },
      {
        "id": 4,
        "title": "4. Honeycombs: In-plane Behavior",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "q-uLJN8upWE"
      },
      {
        "id": 5,
        "title": "5. Honeycombs: Out-of-plane Behavior",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "Btl0HCfSPuU"
      },
      {
        "id": 6,
        "title": "6. Natural Honeycombs: Wood",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "jJvVmdkiD3Y"
      },
      {
        "id": 7,
        "title": "7. Natural Honeycombs: Cork; Foams: Linear Elasticity",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "5NUS6bcUXmY"
      },
      {
        "id": 8,
        "title": "8. Foams: Non-linear Elasticity",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "WiFahA1iAv4"
      },
      {
        "id": 9,
        "title": "9. Foams: Thermal Properties",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "_tdj84EV7BI"
      },
      {
        "id": 10,
        "title": "10. Exam Review",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "cQpCPzetm3E"
      },
      {
        "id": 11,
        "title": "11. Trabecular Bone and Osteoporosis",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "v73uMp1fPjM"
      },
      {
        "id": 12,
        "title": "12. Trabecular Bone, Osteoporosis, and Evolution",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "yDr8Df35C64"
      },
      {
        "id": 13,
        "title": "13. Tissue Engineering Scaffolds: Processing and Properties",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "Txidu-5VYfU"
      },
      {
        "id": 14,
        "title": "14. Tissue Engineering: Osteochondral Scaffold; How To Write a Paper",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "UgKnOuaY1G8"
      },
      {
        "id": 15,
        "title": "15. Cell-scaffold Interactions; Energy Absorption",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "vVfI1wTp0Jg"
      }
    ],
    "year": 2015,
    "language": "English",
    "rating": 4.87,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 4,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-05-communications-systems",
    "code": "ENG-05",
    "title": "Communications Systems",
    "description": "Principles of analog and digital communication systems: Fourier signal analysis, AM/FM modulation, superheterodyne receivers, pulse-code modulation, matched filtering, and noise performance analysis.",
    "category": "engineering",
    "subtopic": "Signal Processing & Communications",
    "instructor": "Prof. Duncan MacFarlane",
    "institution": "UT Dallas",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLWrAMJHTrtPL7o8E45OMANVdUgXcWQOyP",
    "playlistId": "PLWrAMJHTrtPL7o8E45OMANVdUgXcWQOyP",
    "thumbnailPattern": "distributed-nodes",
    "prerequisites": [
      "Signals and Systems",
      "Probability & Random Processes"
    ],
    "learningOutcomes": [
      "Analyze amplitude, frequency, and phase modulation spectra and bandwidth efficiency",
      "Design digital baseband and passband receivers using matched filters",
      "Evaluate signal-to-noise ratio and bit error rates over additive Gaussian noise channels"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture 1 -Review of Signals and Systems",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "Lff0T--7ppY"
      },
      {
        "id": 2,
        "title": "Lecture2 -Review of Signals and Systems",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "Pqbs1gdYzrI"
      },
      {
        "id": 3,
        "title": "Lecture3 -Review of Signals and Systems",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "iKLx47Va8SY"
      },
      {
        "id": 4,
        "title": "Lecture4 -Review of Signals and Systems",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "eLXfjcDgn9Y"
      },
      {
        "id": 5,
        "title": "Lecture5 -Convolutions-Fourier Series",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "yOgj4RprlsQ"
      },
      {
        "id": 6,
        "title": "Lecture6 -Fourier Series",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "JCYeiuuQ7gI"
      },
      {
        "id": 7,
        "title": "Lecture7 -Fourier Series",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "4kD4IBhmkZI"
      },
      {
        "id": 8,
        "title": "Lecture8 -Fourier Transforms",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "0JFZzpw6Hos"
      },
      {
        "id": 9,
        "title": "Lecture9 -Filters and Mixers( section 4.1)",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "q9N1ir5s_5I"
      },
      {
        "id": 10,
        "title": "Lecture10 -AM-QAM",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "DQz9Kbdxu40"
      },
      {
        "id": 11,
        "title": "Lecture11- AM w Impairments, QAM w Impairments",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "0xahUXODcyQ"
      },
      {
        "id": 12,
        "title": "Lecture12- SSB-AM",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "2bPgJveLMkA"
      },
      {
        "id": 13,
        "title": "Lecture13 -Causality, Hilbert, Kramers-Kronig , and VSB",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "-6S5tgvPBdk"
      },
      {
        "id": 14,
        "title": "Lecture14 -FM and PM",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "r5D-NtwD0LE"
      },
      {
        "id": 15,
        "title": "Lecture15 -BW of FM signal",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "d04hqKHvcIc"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.88,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 5,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-06-control-systems-engineering",
    "code": "ENG-06",
    "title": "Control Systems Engineering",
    "description": "Classical feedback control engineering: Laplace transfer functions, block diagram reduction, time-domain transient response, Routh-Hurwitz stability, root locus design, Bode frequency plots, and PID tuning.",
    "category": "engineering",
    "subtopic": "Control & Optimization",
    "instructor": "Dr. Benjamin Drew",
    "institution": "UWE Bristol",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 16,
    "lectureCount": 14,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL5105727DD6E8DE98",
    "playlistId": "PL5105727DD6E8DE98",
    "thumbnailPattern": "robotics-kinetics",
    "prerequisites": [
      "Differential Equations",
      "Laplace Transforms"
    ],
    "learningOutcomes": [
      "Derive transfer function models for mechanical and electromechanical systems",
      "Evaluate closed-loop stability using Routh-Hurwitz, root locus, and Bode margins",
      "Synthesize PID and lead-lag compensators to meet transient and steady-state specs"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Control Systems Engineering - Lecture 1 - Introduction",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "g53tqrBjIgc"
      },
      {
        "id": 2,
        "title": "Control Systems Engineering - Lecture 2 - Modelling Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "zGr_LS6OToE"
      },
      {
        "id": 3,
        "title": "Control Systems Engineering - Lecture 3 - Time Response",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "FS7nP9l61g4"
      },
      {
        "id": 4,
        "title": "Control Systems Engineering - Lecture 4 - Second Order Time Response",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "03xrMzvcS8I"
      },
      {
        "id": 5,
        "title": "Control Systems Engineering - Lecture 5 - Block Diagrams",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "X4hPVxZlrPU"
      },
      {
        "id": 6,
        "title": "Control Systems Engineering - Lecture 6a - Frequency Response",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "PVV0f6KfjNg"
      },
      {
        "id": 7,
        "title": "Control Systems Engineering - Lecture 6b - Frequency Response",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "VfmV0vkc-ks"
      },
      {
        "id": 8,
        "title": "Control Systems Engineering - Lecture 7 - Frequency Response and Stability",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "-YLavh8mIVk"
      },
      {
        "id": 9,
        "title": "Control Systems Engineering - Lecture 8 - Modifying Behaviour",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "p_FD0jXAyBA"
      },
      {
        "id": 10,
        "title": "Control Systems Engineering - Lecture 9 - The s-plane",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "omc4cG9zARk"
      },
      {
        "id": 11,
        "title": "Control Systems Engineering - Lecture 10 - Root Locus",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "jejRXTNSFd0"
      },
      {
        "id": 12,
        "title": "Control Systems Engineering - Lecture 11 - Controllers",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "qHMJKliaYwk"
      },
      {
        "id": 13,
        "title": "Control Systems Engineering - Lecture 12 - Simulation Software",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "2IGtM6ch3XE"
      },
      {
        "id": 14,
        "title": "Control Systems Engineering - Lecture 13 - Discrete Time and Non-linearity",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "QFDJ3LyqVbQ"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.89,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 6,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-07-convex-optimization-1",
    "code": "ENG-07",
    "title": "Convex Optimization I (Stanford EE364A)",
    "description": "Landmark Stanford course on recognizing, formulating, and solving convex optimization problems: convex sets and functions, LP/QP/SOCP/SDP formulations, Lagrange duality, KKT optimality conditions, and interior-point methods.",
    "category": "engineering",
    "subtopic": "Control & Optimization",
    "instructor": "Prof. Stephen Boyd",
    "institution": "Stanford University",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 26,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL3940DD956CDF0622",
    "playlistId": "PL3940DD956CDF0622",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "Linear Algebra",
      "Multivariable Calculus",
      "Basic Probability"
    ],
    "learningOutcomes": [
      "Identify convex sets, convex functions, and canonical optimization problem classes",
      "Formulate engineering design, estimation, and control problems as convex programs",
      "Derive dual problems, KKT conditions, and Newton/interior-point solver algorithms"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture 1 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "McLq1hEq3UY"
      },
      {
        "id": 2,
        "title": "Lecture 2 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "P3W_wFZ2kUo"
      },
      {
        "id": 3,
        "title": "Lecture 3 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "kcOodzDGV4c"
      },
      {
        "id": 4,
        "title": "Lecture 4 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "lEN2xvTTr0E"
      },
      {
        "id": 5,
        "title": "Lecture 5 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "Ry5i8DGZrJs"
      },
      {
        "id": 6,
        "title": "Lecture 6 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "-T9cloGG_80"
      },
      {
        "id": 7,
        "title": "Lecture 7 | Convex Optimization I",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "VxQ8VHm1Ci4"
      },
      {
        "id": 8,
        "title": "Lecture 8 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "FJVmflArCXc"
      },
      {
        "id": 9,
        "title": "Lecture 9 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "3Q9mMluX3Gw"
      },
      {
        "id": 10,
        "title": "Lecture 10 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "gH13lxieYFU"
      },
      {
        "id": 11,
        "title": "Lecture 11 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "GxK04B9SVg4"
      },
      {
        "id": 12,
        "title": "Lecture 12 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "mNzu42FrlHo"
      },
      {
        "id": 13,
        "title": "Lecture 13 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "FkPLteYMK40"
      },
      {
        "id": 14,
        "title": "Lecture 14 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "ZmvQ7GQ_gPg"
      },
      {
        "id": 15,
        "title": "Lecture 15 | Convex Optimization I (Stanford)",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "sTCtkkqrY8A"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.9,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 7,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-08-convex-optimization-2",
    "code": "ENG-08",
    "title": "Convex Optimization II (Stanford EE364B)",
    "description": "Continuation of Stanford EE364A covering subgradient calculus, localization and cutting-plane methods, proximal algorithms, primal/dual decomposition, ADMM, stochastic programming, and large-scale distributed optimization.",
    "category": "engineering",
    "subtopic": "Control & Optimization",
    "instructor": "Prof. Stephen Boyd",
    "institution": "Stanford University",
    "platform": "Stanford Online",
    "difficulty": "Advanced",
    "durationHours": 24,
    "lectureCount": 9,
    "sourceUrl": "https://web.stanford.edu/class/ee364b/",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "Convex Optimization I (EE364A)",
      "Numerical Linear Algebra"
    ],
    "learningOutcomes": [
      "Implement subgradient, ellipsoid, and bundle methods for non-differentiable problems",
      "Decompose massive engineering optimization problems via dual decomposition and ADMM",
      "Apply sequential convex programming and robust optimization under uncertainty"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Subgradients & Subgradient Calculus",
        "duration": "75m",
        "topic": "Non-Smooth Optimization"
      },
      {
        "id": 2,
        "title": "Subgradient Methods & Step Size Rules",
        "duration": "75m",
        "topic": "First-Order Methods"
      },
      {
        "id": 3,
        "title": "Projected, Primal-Dual & Stochastic Subgradient Methods",
        "duration": "75m",
        "topic": "Stochastic Methods"
      },
      {
        "id": 4,
        "title": "Localization & Cutting-Plane Methods (Ellipsoid & Analytic Center)",
        "duration": "75m",
        "topic": "Cutting Planes"
      },
      {
        "id": 5,
        "title": "Primal and Dual Decomposition for Coupled Systems",
        "duration": "75m",
        "topic": "Decomposition"
      },
      {
        "id": 6,
        "title": "Alternating Direction Method of Multipliers (ADMM)",
        "duration": "75m",
        "topic": "Distributed Optimization"
      },
      {
        "id": 7,
        "title": "Proximal Algorithms & Operator Splitting",
        "duration": "75m",
        "topic": "Proximal Methods"
      },
      {
        "id": 8,
        "title": "L1-Norm Methods for Convex-Cardinality & Sparse Recovery",
        "duration": "75m",
        "topic": "Sparsity"
      },
      {
        "id": 9,
        "title": "Sequential Convex Programming & Model Predictive Control",
        "duration": "75m",
        "topic": "Control Applications"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.91,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 8,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-09-digital-signal-processing-unsw",
    "code": "ENG-09",
    "title": "Digital Signal Processing",
    "description": "Comprehensive DSP lecture series (ELEC3104) covering discrete-time signals, sampling and aliasing, z-transforms, DFT/FFT computation, FIR and IIR digital filter design, and speech/audio processing applications.",
    "category": "engineering",
    "subtopic": "Signal Processing & Communications",
    "instructor": "Prof. Eliathamby Ambikairajah",
    "institution": "UNSW Sydney",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 20,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL09D3A5433313EADB",
    "playlistId": "PL09D3A5433313EADB",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Signals and Systems",
      "Complex Variables"
    ],
    "learningOutcomes": [
      "Analyze discrete-time LTI systems using convolution, difference equations, and z-transforms",
      "Design linear-phase FIR filters and Butterworth/Chebyshev IIR digital filters",
      "Implement radix-2 Fast Fourier Transforms and spectral estimation pipelines"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Digital Signal Processing 1: Signals and Systems - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "JLoFDi75N0A"
      },
      {
        "id": 2,
        "title": "Digital Signal Processing 2: Discrete-Time System - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "kCbC43poW-4"
      },
      {
        "id": 3,
        "title": "Digital Signal Processing 3: Introduction to Z-Transorm - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "AizOrnRFxFU"
      },
      {
        "id": 4,
        "title": "Digital Signal Processing 4: Fourier Representation of Signal - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "KhzmlWRd8yY"
      },
      {
        "id": 5,
        "title": "Digital Signal Processing 5A: Digital Signal Processing - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "6e4xHiTn_G0"
      },
      {
        "id": 6,
        "title": "Digital Signal Processing 5B: Digital Signal Processing - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "C1Ex9QB44ro"
      },
      {
        "id": 7,
        "title": "Digital Signal Processing 5C: Digital Signal Processing - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "k0WM4_EzYFI"
      },
      {
        "id": 8,
        "title": "Digital Signal Processing 6: Discrete-Time Fourier Transform- Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "QVL2gx01hUk"
      },
      {
        "id": 9,
        "title": "Digital Signal Processing 7: Analogue Filter Design - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "iBAxmCt94rU"
      },
      {
        "id": 10,
        "title": "Digital Signal Processing 8A: Digital Filter Design - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "-Hc2Yqpowqk"
      },
      {
        "id": 11,
        "title": "Digital Signal Processing 8B: Digital Filter Design - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "vyNyx00DZBc"
      },
      {
        "id": 12,
        "title": "Digital Signal Processing 9: Multirate Digital Signal Processi - Prof Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "hJ-bQODjpYg"
      },
      {
        "id": 13,
        "title": "Digital Signal Processing: Mini Project Cochlear Signal Processing Part A - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "Pf2HQ5f0nPE"
      },
      {
        "id": 14,
        "title": "Digital Signal Processing: Mini Project Cochlear Signal Processing Part B - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "8BEbdk-hAmM"
      },
      {
        "id": 15,
        "title": "Digital Signal Processing: Mini Project Cochlear Signal Processing Part C - Prof E. Ambikairajah",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "p1z4ubxqqc0"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.92,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 9,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-10-direct-solar-thermal-energy",
    "code": "ENG-10",
    "title": "Direct Solar/Thermal to Electrical Energy Conversion Technologies",
    "description": "MIT 2.997 audio/video lecture series on solid-state energy conversion: solar photovoltaics, thermoelectric generators, thermophotovoltaics, thermionic emission, and nanoscale heat-to-electricity transport.",
    "category": "engineering",
    "subtopic": "Energy & Environmental",
    "instructor": "Prof. Gang Chen",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 14,
    "lectureCount": 9,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP62sv7_wYRKqvf1HsL4p54Kj",
    "playlistId": "PLUl4u3cNGP62sv7_wYRKqvf1HsL4p54Kj",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Thermodynamics",
      "Heat Transfer",
      "Solid-State Physics"
    ],
    "learningOutcomes": [
      "Evaluate thermodynamic efficiency limits for solar and thermal energy converters",
      "Analyze Seebeck, Peltier, and ZT figure-of-merit optimization in thermoelectrics",
      "Compare photovoltaic, thermophotovoltaic, and thermionic conversion architectures"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture 1: Introduction for Direct Solar/Thermal to Electrical Energy Conversion Technologies",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "MjMIzW-ffQA"
      },
      {
        "id": 2,
        "title": "Lecture 2: Thermoelectric effect and thermoelectric devices",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "_AWFPw0Hu-Y"
      },
      {
        "id": 3,
        "title": "Lecture 3: Energy states in matter",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "8hdBSfisyxg"
      },
      {
        "id": 4,
        "title": "Lecture 4: Kinetic formulation of thermoelectricity",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "StjamG4leUE"
      },
      {
        "id": 5,
        "title": "Lecture 5: Current research on thermoelectric materials",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "tBhR9hZLf0c"
      },
      {
        "id": 6,
        "title": "Lecture 6: Thermionic power conversion",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "lnGNDB5EJPg"
      },
      {
        "id": 7,
        "title": "Lecture 7: Photovoltaic cells",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "imywn6EaJxg"
      },
      {
        "id": 8,
        "title": "Lecture 8: Radiative heat transfer",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "qK_sOYUyUtQ"
      },
      {
        "id": 9,
        "title": "Lecture 9: Solar concentration and solar thermal technology",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "kpzzA_koPuk"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 10,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-11-dynamics-of-machines",
    "code": "ENG-11",
    "title": "Dynamics of Machines",
    "description": "Rigorous IIT mechanical engineering series on rigid-body kinematics and kinetics, planar mechanisms, flywheel dynamics, static and dynamic rotor balancing, gyroscopic forces, cams, and mechanical vibrations.",
    "category": "engineering",
    "subtopic": "Mechanical & Fluid Dynamics",
    "instructor": "Prof. Amitabha Ghosh",
    "institution": "IIT Kanpur",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 36,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL46AAEDA6ABAFCA78",
    "playlistId": "PL46AAEDA6ABAFCA78",
    "thumbnailPattern": "robotics-kinetics",
    "prerequisites": [
      "Engineering Mechanics",
      "Kinematics of Machinery"
    ],
    "learningOutcomes": [
      "Perform force and torque analysis on four-bar linkages and slider-crank engines",
      "Design flywheels and perform multi-plane balancing of rotating and reciprocating shafts",
      "Analyze gyroscopic couples, mechanical governors, and vibrating machine elements"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Module 1 - Lecture 1 - Rigid Body Motion",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "p075LPq3Eas"
      },
      {
        "id": 2,
        "title": "Module 1 - Lecture 2 - Rigid Body Motion",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "KicllB3Upyc"
      },
      {
        "id": 3,
        "title": "Module 1 - Lecture 3 - Dynamic Force Analysis of Mechanisms",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "fEdz91oWrts"
      },
      {
        "id": 4,
        "title": "Module 2 - Lecture 1 -Space Motion of Rigid Bodies",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "tdkFc88Fw-M"
      },
      {
        "id": 5,
        "title": "Module 2 - Lecture 2 - Inertia Tensor & Angular Momentum",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "a9n2Ztp1Oic"
      },
      {
        "id": 6,
        "title": "Module 2 - Lecture 3 - Euler's Equation of Motion",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "dlOCuYqTEpI"
      },
      {
        "id": 7,
        "title": "Module 2 - Lecture 4 - Gyroscopic Action in Machines",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "FydJu1A1oeM"
      },
      {
        "id": 8,
        "title": "Module 3 - Lecture 1 - Unbalance in Machines...",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "aRulDXMuNDc"
      },
      {
        "id": 9,
        "title": "Module 3 - Lecture 2 - Rotary Balancing...",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "HKVvJWArgg8"
      },
      {
        "id": 10,
        "title": "Module 3 - Lecture 3 - Balancing Machines...",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "CI9xMNvTLFI"
      },
      {
        "id": 11,
        "title": "Module 3 - Lecture 4 - Field Balancing of Rotars",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "jUE8cJDyJvU"
      },
      {
        "id": 12,
        "title": "Module 4 Lecture 1 Balancing of Single Slider Machines",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "YoZgk1xlIW4"
      },
      {
        "id": 13,
        "title": "Module 4 Lecture 2 Single- Cylinder Engine Balancing",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "O1xeoRTIAkU"
      },
      {
        "id": 14,
        "title": "Module 4 - Lecture 3 - In-Line Engine Balancing",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "GPDZ4izcS2M"
      },
      {
        "id": 15,
        "title": "Module 5 - Lecture 1 - V & Radial Engine Balancing",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "x-WlcmsNkrE"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.94,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 11,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-12-electrical-dsp-iit",
    "code": "ENG-12",
    "title": "Electrical — Digital Signal Processing",
    "description": "Classic IIT Delhi NPTEL series by Prof. S.C. Dutta Roy offering deep mathematical mastery of discrete-time Fourier analysis, filter structures, bilinear transformations, finite word-length effects, and multirate DSP.",
    "category": "engineering",
    "subtopic": "Signal Processing & Communications",
    "instructor": "Prof. S.C. Dutta Roy",
    "institution": "IIT Delhi",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 40,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL9567DFCA3A66F299",
    "playlistId": "PL9567DFCA3A66F299",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Signals and Systems",
      "Linear Algebra"
    ],
    "learningOutcomes": [
      "Derive recursive and non-recursive digital filter realization topologies",
      "Design optimal equiripple FIR and analog-prototyped IIR digital filters",
      "Quantify quantization noise, limit cycles, and multirate decimation/interpolation"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture 1 - Digital Signal Processing Introduction",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "6dFnpz_AEyA"
      },
      {
        "id": 2,
        "title": "Lecture 2 - Digital Signal Processing Introduction Contd",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "p8cina5Ke_c"
      },
      {
        "id": 3,
        "title": "Lecture 3 - Digital Systems",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "JpHXMcDxNiA"
      },
      {
        "id": 4,
        "title": "Lec 4 - Characterization Description,Testing of Digital Syst",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "ZMJZc8NIdB4"
      },
      {
        "id": 5,
        "title": "Lecture - 5 LTI Systems Step & Impulse Responses,Convolution",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "IanYg7ujpo0"
      },
      {
        "id": 6,
        "title": "Lecture - 6 Inverse Systems,Stability,FIR & IIR",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "S6ZgQBwL-AU"
      },
      {
        "id": 7,
        "title": "Lecture - 7 FIR & IIR; Recursive & Non Recursive",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "GpqMAzGEXXk"
      },
      {
        "id": 8,
        "title": "Lecture - 8 Discrete Time Fourier Transform",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "Q8wuqYsdnSs"
      },
      {
        "id": 9,
        "title": "Lecture - 9 Discrete Fourier Transform (DFT)",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "GDFTb-BwA0o"
      },
      {
        "id": 10,
        "title": "Lecture - 10 DFT (Contd.)",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "yAO2c7KKgAY"
      },
      {
        "id": 11,
        "title": "Lecture - 11 DFT (Contd.) Introduction to Z Transform",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "qPpNYGAQf20"
      },
      {
        "id": 12,
        "title": "Lecture - 12 Z Transform",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "gkC7cXa8ewk"
      },
      {
        "id": 13,
        "title": "Lecture-13 Z Transform (Contd...)",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "BAfdk3mwByM"
      },
      {
        "id": 14,
        "title": "Lecture - 14 Discrete Time Systems in the Frequency Domain",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "VLVjf9dUQjc"
      },
      {
        "id": 15,
        "title": "Lecture - 15 Simple Digital Filters",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "RJrEaTJuX_A"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 12,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-13-electromagnetic-fields",
    "code": "ENG-13",
    "title": "Electro Magnetic Fields",
    "description": "Complete IIT Madras electromagnetics course: vector calculus, electrostatics, magnetostatics, Faraday induction, Maxwell equations, transmission lines, waveguides, and antenna radiation fundamentals.",
    "category": "engineering",
    "subtopic": "Electrical & Electronics",
    "instructor": "Prof. Harishankar Ramachandran",
    "institution": "IIT Madras",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 38,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL1CE5B4FFFA997E5D",
    "playlistId": "PL1CE5B4FFFA997E5D",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Vector Calculus",
      "Introductory Electromagnetism"
    ],
    "learningOutcomes": [
      "Solve boundary-value electrostatic and magnetostatic field problems in dielectric media",
      "Analyze plane electromagnetic wave propagation, reflection, polarization, and skin depth",
      "Design impedance-matched transmission lines, Smith chart networks, and waveguides"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture-1-Introduction to Vector",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "pGdr9WLto4A"
      },
      {
        "id": 2,
        "title": "Lecture-2-Introduction to vector(contd..........)",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "NNny9gMh_jo"
      },
      {
        "id": 3,
        "title": "Lecture-3-Coulomb's Law",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "0A45kt2U3U8"
      },
      {
        "id": 4,
        "title": "Lecture-4-Electric Field",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "6FZusYyg0Po"
      },
      {
        "id": 5,
        "title": "Lecture-5-Electro Static Potential",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "MjtmrTH1TsY"
      },
      {
        "id": 6,
        "title": "Lecture-6-The Gradient",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "nb-iuxOCcB8"
      },
      {
        "id": 7,
        "title": "Lecture-7-Gauss's Law",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "whv_d-fBCg0"
      },
      {
        "id": 8,
        "title": "Lecture-8-Poisson's Equation",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "OiLhX_OBhm8"
      },
      {
        "id": 9,
        "title": "Lecture-9-Energy in the Field",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "sQBi0DZYOqY"
      },
      {
        "id": 10,
        "title": "Lecture-10-Example Problems in Eletro Statics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "4SCINIKccbA"
      },
      {
        "id": 11,
        "title": "Lecture-11-Fields in Materials",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "5z4jfhYFK08"
      },
      {
        "id": 12,
        "title": "Lecture-12-Fields in Material Bodies",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "CXPMba3qUag"
      },
      {
        "id": 13,
        "title": "Lecture-13-Displacement Vector",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "Zhm3NJIixPg"
      },
      {
        "id": 14,
        "title": "Lecture-14-Capacitors",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "bow4rworT-k"
      },
      {
        "id": 15,
        "title": "Lecture-15-Method Of Image",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "7YbLDlbv17w"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 13,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-14-signals-and-systems-iit",
    "code": "ENG-14",
    "title": "Electronics & Communication Engineering — Signals and Systems",
    "description": "Foundational IIT Kanpur course on continuous-time and discrete-time signals, linear time-invariant (LTI) systems, impulse response and convolution, Fourier series/transforms, Laplace and z-transforms, and sampling theory.",
    "category": "engineering",
    "subtopic": "Signal Processing & Communications",
    "instructor": "Prof. K.S. Venkatesh",
    "institution": "IIT Kanpur",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 38,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLbMVogVj5nJQQZbah2uRZIRZ_9kfoqZyx",
    "playlistId": "PLbMVogVj5nJQQZbah2uRZIRZ_9kfoqZyx",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Calculus",
      "Differential Equations",
      "Complex Numbers"
    ],
    "learningOutcomes": [
      "Classify signal energy, power, periodicity, and LTI system stability/causality",
      "Compute continuous and discrete convolution integrals and frequency spectra",
      "Apply Laplace, Fourier, and z-transforms to analyze feedback and communication systems"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture-01 Signals",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "7Z3LE5uM-6Y"
      },
      {
        "id": 2,
        "title": "Lecture-02 Domain & Range of signal",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "SOp0C1XPYBQ"
      },
      {
        "id": 3,
        "title": "Lecture-03 System Introduction",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "fxGZ7GRQMsk"
      },
      {
        "id": 4,
        "title": "Lecture-04 Signal Properties",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "Q36rYEHZJ28"
      },
      {
        "id": 5,
        "title": "Lecture-05 Frequently used continuous signals",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "E_ArTfCoqKY"
      },
      {
        "id": 6,
        "title": "Lecture-06 Frequently used discrete time signals",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "e89utdozZH8"
      },
      {
        "id": 7,
        "title": "Lecture-07 Transformations on time & Range",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "v31zghgf2fY"
      },
      {
        "id": 8,
        "title": "Lecture-08 System Properties",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "Q8G0fKSmUJg"
      },
      {
        "id": 9,
        "title": "Lecture-09 System Properties",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "witehL_3hLE"
      },
      {
        "id": 10,
        "title": "Lecture-10 Communiction Diagram As a Test For Linearity & Time Invariance",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "y5DQodF8Yuc"
      },
      {
        "id": 11,
        "title": "Lecture-11 LTI system",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "C52hV-e0rgo"
      },
      {
        "id": 12,
        "title": "Lecture-12 Representation of Discrete Time Convolution",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "yZ1MDsr5G5Y"
      },
      {
        "id": 13,
        "title": "Lecture-13 Representation Of Continuous Time Convolution",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "hIwdeI4TesQ"
      },
      {
        "id": 14,
        "title": "Lecture-14 Properties of Convolution",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "UWPkJlGrdZs"
      },
      {
        "id": 15,
        "title": "Lecture-15 Differential Equations",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "uuFNtROHXIQ"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 14,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-15-electronic-feedback-systems",
    "code": "ENG-15",
    "title": "Electronic Feedback Systems",
    "description": "Classic MIT RES.6-010 series on precision analog feedback design: operational amplifier dynamics, loop-transmission stability, Nyquist and Bode compensation, nonlinear describing functions, and high-speed amplifier topologies.",
    "category": "engineering",
    "subtopic": "Electrical & Electronics",
    "instructor": "Prof. James K. Roberge",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 20,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP62in17jH_DiJMkCGNM6Xni-",
    "playlistId": "PLUl4u3cNGP62in17jH_DiJMkCGNM6Xni-",
    "thumbnailPattern": "os-kernel",
    "prerequisites": [
      "Analog Electronics",
      "Linear Systems & Laplace Transforms"
    ],
    "learningOutcomes": [
      "Analyze closed-loop sensitivity, bandwidth extension, and stability margins in op-amp circuits",
      "Compensate multi-pole electronic feedback amplifiers using lead, lag, and minor loops",
      "Diagnose slewing, saturation, and limit-cycle oscillations in nonlinear feedback loops"
    ],
    "modules": [
      {
        "id": 1,
        "title": "1. Introduction and Basic Concepts",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "ToEFkUxFURg"
      },
      {
        "id": 2,
        "title": "2. Effects of Feedback on Noise and Nonlinearities",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "6HWeg0Q8VP4"
      },
      {
        "id": 3,
        "title": "3. Introduction to Systems with Dynamics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "Cx7eVOkFvKA"
      },
      {
        "id": 4,
        "title": "4. Stability",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "wKMUrhlkExw"
      },
      {
        "id": 5,
        "title": "5. Root Locus",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "BGug_49cGYw"
      },
      {
        "id": 6,
        "title": "6. More Root Locus",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "NRlBCoVIJBM"
      },
      {
        "id": 7,
        "title": "7. Stability via Frequency Response",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "KyO8jcUR254"
      },
      {
        "id": 8,
        "title": "8. Compensation",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "akWLXjbYHK4"
      },
      {
        "id": 9,
        "title": "9. More Compensation",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "CWlJLpAE4BI"
      },
      {
        "id": 10,
        "title": "10. Compensation Example",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "MtogKYrQ3sA"
      },
      {
        "id": 11,
        "title": "11. Feedback Compensation",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "Hgi3PSZI6Jw"
      },
      {
        "id": 12,
        "title": "12. Feedback Compensation of an Operational Amplifier",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "1b4-R6NjZOA"
      },
      {
        "id": 13,
        "title": "13. Operational Amplifier Compensation (continued)",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "fn2UGyk5DP4"
      },
      {
        "id": 14,
        "title": "14. Linearized Analysis of Nonlinear Systems",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "SIgbYpXE4Xs"
      },
      {
        "id": 15,
        "title": "15. Describing Functions",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "w6vrSsNPE00"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.84,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 15,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-16-high-speed-devices-circuits",
    "code": "ENG-16",
    "title": "Electronics — High Speed Devices & Circuits",
    "description": "Advanced semiconductor device physics from IIT Madras: GaAs and III-V heterostructures, MESFETs, HEMTs, HBTs, sub-micron MOSFET scaling, transit-time limits, and microwave high-frequency integrated circuits.",
    "category": "engineering",
    "subtopic": "Electrical & Electronics",
    "instructor": "Prof. K.N. Bhat",
    "institution": "IIT Madras",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 35,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL804EBBC9541F0D5A",
    "playlistId": "PL804EBBC9541F0D5A",
    "thumbnailPattern": "os-kernel",
    "prerequisites": [
      "Solid-State Electronic Devices",
      "Basic Analog Circuits"
    ],
    "learningOutcomes": [
      "Compare carrier mobility and band-structure engineering in Si, GaAs, and SiGe devices",
      "Model high-frequency equivalent circuits, fT, and fmax for MESFET, HEMT, and HBT transistors",
      "Analyze parasitic capacitances and interconnect bottlenecks in GHz integrated circuits"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture 1 - Introduction to Basic Concepts",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "NVVIbq9RZec"
      },
      {
        "id": 2,
        "title": "Lecture 2-Requirements of High Speed Devices, Circuits & Mat",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "wb2WY0CSciw"
      },
      {
        "id": 3,
        "title": "Lecture-3-Classifications & Properties of Compound Semicond",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "ZdAg5tYaBL8"
      },
      {
        "id": 4,
        "title": "Lecture4-Temary Compound Semiconductor and their Application",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "0Nq0zO36VaE"
      },
      {
        "id": 5,
        "title": "Lecture5-Temary Compound Semiconductor and their Appl - 2",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "o3mpbZ_FRd0"
      },
      {
        "id": 6,
        "title": "Lecture 6 - Crystal Structures in GaAs",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "FT4wrAaofio"
      },
      {
        "id": 7,
        "title": "Lecture 7 - Dopants and impurities in GaAs and InP",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "_9x9qlqSCKg"
      },
      {
        "id": 8,
        "title": "Lecture 8- Brief Overview of GaAs Technology for High Speed",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "T23rtMmFOik"
      },
      {
        "id": 9,
        "title": "Lecture 9 - Epitaxial Techniques for GaAs High Speed Devices",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "sE0seO5MWdM"
      },
      {
        "id": 10,
        "title": "Lecture 10 - MBE and LPE for GaAs Epitaxy",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "IdhtI6Wv0x8"
      },
      {
        "id": 11,
        "title": "Lecture 11 - GaAs and InP Devices for Microelectronics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "JBpZ2YOOpfA"
      },
      {
        "id": 12,
        "title": "Lecture 12 - Metal Semiconductor contacts for MESFET",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "qZC73Hv2evc"
      },
      {
        "id": 13,
        "title": "Lecture13- Metal Semiconductor contacts for MESFET (Contd.)",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "ETXeNOeL6S0"
      },
      {
        "id": 14,
        "title": "Lecture14- Metal Semiconductor contacts for MESFET (Contd.)",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "Ixz_DMPWbfI"
      },
      {
        "id": 15,
        "title": "Lecture 15 - Ohmic Contacts on Semiconductors",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "zUYwWiPErAk"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.85,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 16,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-17-engineering-dynamics",
    "code": "ENG-17",
    "title": "Engineering Dynamics",
    "description": "MIT 2.003SC undergraduate mechanical engineering dynamics: particle and rigid-body kinematics in rotating frames, Newton-Euler equations, work-energy, impulse-momentum, Lagrange equations, and mechanical vibration.",
    "category": "engineering",
    "subtopic": "Mechanical & Fluid Dynamics",
    "instructor": "Prof. Kim Vandiver & Prof. David Gossard",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP62esZEwffjMAsEMW_YArxYC",
    "playlistId": "PLUl4u3cNGP62esZEwffjMAsEMW_YArxYC",
    "thumbnailPattern": "classical-mechanics",
    "prerequisites": [
      "Classical Mechanics (MIT 8.01)",
      "Differential Equations"
    ],
    "learningOutcomes": [
      "Formulate equations of motion in inertial and rotating reference frames",
      "Apply Newton-Euler and Lagrangian mechanics to multi-body engineering systems",
      "Solve free and forced damped vibration problems for mechanical structures"
    ],
    "modules": [
      {
        "id": 1,
        "title": "1. History of Dynamics; Motion in Moving Reference Frames",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "GUvoVvXwoOQ"
      },
      {
        "id": 2,
        "title": "2. Newton's Laws & Describing the Kinematics of Particles",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "ZNVvYg1FOPk"
      },
      {
        "id": 3,
        "title": "3. Motion of Center of Mass; Acceleration in Rotating Ref. Frames",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "d00XI_UTKQo"
      },
      {
        "id": 4,
        "title": "4. Movement of a Particle in Circular Motion w/ Polar Coordinates",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "iMz0LiqjFmE"
      },
      {
        "id": 5,
        "title": "R2. Velocity and Acceleration in Translating and Rotating Frames",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "7kcWV6zlcRU"
      },
      {
        "id": 6,
        "title": "5. Impulse, Torque, & Angular Momentum for a System of Particles",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "NHedXxUO-Bg"
      },
      {
        "id": 7,
        "title": "6. Torque & the Time Rate of Change of Angular Momentum",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "jROTMB142T0"
      },
      {
        "id": 8,
        "title": "R3. Motion in Moving Reference Frames",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "QYP-oC1kP_s"
      },
      {
        "id": 9,
        "title": "7. Degrees of Freedom, Free Body Diagrams, & Fictitious Forces",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "63sIgMvBuEQ"
      },
      {
        "id": 10,
        "title": "8. Fictitious Forces & Rotating Mass",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "zNCBDrnT05E"
      },
      {
        "id": 11,
        "title": "R4. Free Body Diagrams",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "cecD1w3-SD0"
      },
      {
        "id": 12,
        "title": "9. Rotating Imbalance",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "QHTJK0v404U"
      },
      {
        "id": 13,
        "title": "10. Equations of Motion, Torque, Angular Momentum of Rigid Bodies",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "Fo-Y6kEMURk"
      },
      {
        "id": 14,
        "title": "R5. Equations of Motion",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "PZ1zxBO1kO8"
      },
      {
        "id": 15,
        "title": "11. Mass Moment of Inertia of Rigid Bodies",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "YZ9y4zcfCPs"
      }
    ],
    "year": 2011,
    "language": "English",
    "rating": 4.86,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 17,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-18-engineering-ethics",
    "code": "ENG-18",
    "title": "Engineering Ethics",
    "description": "MIT ESD.932 seminar examining moral reasoning, professional responsibility, safety and risk trade-offs, whistleblowing, catastrophic engineering failure case studies, and ethical leadership in technology.",
    "category": "engineering",
    "subtopic": "Engineering Systems & Visualization",
    "instructor": "Prof. Taft Broome",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 16,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP61YF5HCMnGUwJ8D-PNNs3OR",
    "playlistId": "PLUl4u3cNGP61YF5HCMnGUwJ8D-PNNs3OR",
    "thumbnailPattern": "distributed-nodes",
    "prerequisites": [
      "No prior philosophy background required"
    ],
    "learningOutcomes": [
      "Evaluate complex engineering dilemmas using ethical frameworks and professional codes",
      "Analyze root causes of historic infrastructure and aerospace safety failures",
      "Navigate organizational pressure, risk communication, and public safety obligations"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Course Introduction | MIT ESD.932 Engineering Ethics, Spring 2006",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "5QHc0RK0FxA"
      },
      {
        "id": 2,
        "title": "3: Introduction to Ethics II; Initial Discussion of B. F. Goodrich Case",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "Qyqcvh7wDH0"
      },
      {
        "id": 3,
        "title": "4: Introduction to Philosophy of Engineering I",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "2AuvCEep4Jc"
      },
      {
        "id": 4,
        "title": "5: Introduction to Philosophy of Engineering II",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "iB6SuG7wh5U"
      },
      {
        "id": 5,
        "title": "6: Introduction to Engineering Ethics: Codes of Ethics, Whistle Blowing, Case Study Methodology",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "rid0pVnuDjM"
      },
      {
        "id": 6,
        "title": "7: Case Studies: Finish Challenger Case; Ford Pinto Case",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "6_SjvA75hqU"
      },
      {
        "id": 7,
        "title": "8: Case Studies: Chernobyl, Three Mile Island",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "-dAgY_AMqGk"
      },
      {
        "id": 8,
        "title": "9: Case Studies (cont.): News Articles",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "RhX6iLDpjEQ"
      },
      {
        "id": 9,
        "title": "10: Case Studies: Chernobyl, Three Mile Island (cont.)",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "NBGQy52ubL4"
      },
      {
        "id": 10,
        "title": "11: Case Studies: B. F. Goodrich A7D Air Force Brakes",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "duLYiTXjofU"
      },
      {
        "id": 11,
        "title": "12: First Principles of Engineering Ethics",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "nYNTRl_Hx1c"
      },
      {
        "id": 12,
        "title": "13: Solving Ethical Problems: Discussion of Heroes, Journeys, and Virtue in Mythology",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "4N68XQDT38c"
      },
      {
        "id": 13,
        "title": "14: Individual, Professional, and Institutional Values",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "MsJ31I9umCM"
      },
      {
        "id": 14,
        "title": "15: Leadership in Engineering and Industry",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "YFR7UjIy1k8"
      },
      {
        "id": 15,
        "title": "16: Competency with Good Character",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "2PP1QHvBECo"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.87,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 18,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-19-environmental-air-pollution",
    "code": "ENG-19",
    "title": "Environmental Air Pollution",
    "description": "IIT Kanpur environmental engineering course covering atmospheric pollutants, meteorology and Gaussian plume dispersion modeling, particulate control devices, gaseous scrubbing, and air quality standards.",
    "category": "engineering",
    "subtopic": "Energy & Environmental",
    "instructor": "Prof. Mukesh Sharma",
    "institution": "IIT Kanpur",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 34,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLF5457B8AE71516CE",
    "playlistId": "PLF5457B8AE71516CE",
    "thumbnailPattern": "chemistry-lattice",
    "prerequisites": [
      "General Chemistry",
      "Fluid Mechanics Basics"
    ],
    "learningOutcomes": [
      "Model atmospheric pollutant dispersion under varying thermal stability conditions",
      "Design cyclone separators, electrostatic precipitators, baghouses, and scrubbers",
      "Assess ambient air quality metrics, photochemical smog chemistry, and emissions policy"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Environmental Air Pollution - Introduction to Atmosphere",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "4AuwG2G_ERU"
      },
      {
        "id": 2,
        "title": "Lecture 2 Air Pollution Systems",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "5hKjurPjzwI"
      },
      {
        "id": 3,
        "title": "Lecture_3 Air Quality Standards",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "iy0Sum0i8wo"
      },
      {
        "id": 4,
        "title": "Lecture_4 Types and Forms of Air Pollutants",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "AVBjNCtqe4M"
      },
      {
        "id": 5,
        "title": "Lecture 5 Measurement Units and Particulate classification",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "F5mlfT3Sc7U"
      },
      {
        "id": 6,
        "title": "Lecture_6 Interpretation and Particle Size Distributions",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "jeKziF2t5t4"
      },
      {
        "id": 7,
        "title": "Lecture_7 Atmospheric Formation of Air Pollutants-1",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "0ePne7BUg20"
      },
      {
        "id": 8,
        "title": "Lecture_8 Atmospheric Formation of Air Pollutants-2",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "YD79u2meFKQ"
      },
      {
        "id": 9,
        "title": "Lecture_9 Atmospheric Formation of Air Pollutants-3",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "5FGxCd0356s"
      },
      {
        "id": 10,
        "title": "Lecture_10 Kinetics of Air Pollution and Combustion Processe",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "XTzyZUBVf2M"
      },
      {
        "id": 11,
        "title": "Lecture_11 Internal Combustion Engine and Air Pollution-1",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "aI8GcsTiL30"
      },
      {
        "id": 12,
        "title": "Lecture_12 Internal Combustion Engine and Air Pollution-2",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "qxlrU-z3odk"
      },
      {
        "id": 13,
        "title": "Lecture_13 Air Pollution and Health-1",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "yo4Ibtf6AqU"
      },
      {
        "id": 14,
        "title": "Lecture_14 Air Pollution and Health-2",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "mH10vnpEuuM"
      },
      {
        "id": 15,
        "title": "Lecture 15 Emission Inventory",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "gj_a_bxC19s"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.88,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 19,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-20-fields-and-waves",
    "code": "ENG-20",
    "title": "Fields and Waves",
    "description": "Applied electromagnetic fields and wave engineering: time-harmonic Maxwell equations, transmission line transients and impedance matching, plane wave reflection/refraction, dielectric waveguides, and optical fibers.",
    "category": "engineering",
    "subtopic": "Electrical & Electronics",
    "instructor": "Prof. Duncan MacFarlane",
    "institution": "UT Dallas",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLWrAMJHTrtPKAqW_QesWJ6VSn1u28d0zq",
    "playlistId": "PLWrAMJHTrtPKAqW_QesWJ6VSn1u28d0zq",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Multivariable Calculus",
      "Electricity & Magnetism"
    ],
    "learningOutcomes": [
      "Solve transmission line reflections in time domain (bounce diagrams) and frequency domain",
      "Compute Fresnel reflection/transmission coefficients across layered dielectric media",
      "Analyze rectangular metallic waveguides, cavity resonators, and radiating dipoles"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture24- Huygen, Fox&Li",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "Vo9xalhRWQM"
      },
      {
        "id": 2,
        "title": "Lecture23- Antennas 7: Diffraction and Diffraction Grating",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "3MLJLGQQV1g"
      },
      {
        "id": 3,
        "title": "Lecture22- Antennas 6",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "rXmAKzDmNTc"
      },
      {
        "id": 4,
        "title": "Lecture21- Antennas 5",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "RpEV4F_JrA4"
      },
      {
        "id": 5,
        "title": "Lecture20- Antennas 4",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "jMeuaEQiMh4"
      },
      {
        "id": 6,
        "title": "Lecture19- Antennas 3",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "JGXYgSZqqSo"
      },
      {
        "id": 7,
        "title": "Lecture18- Antennas 2",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "0DoBZLBvVUU"
      },
      {
        "id": 8,
        "title": "Lecture17- Antennas 1",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "k0AwdCTNsL4"
      },
      {
        "id": 9,
        "title": "Lecture16- Transmission Lines 3",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "IouyD1lp2OQ"
      },
      {
        "id": 10,
        "title": "Lecture15- Transmission Lines 2",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "LCVhEHQpowY"
      },
      {
        "id": 11,
        "title": "Lecture14- Transmission Lines 1",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "nYEFBdPWars"
      },
      {
        "id": 12,
        "title": "Lecture13- Plane Waves at Discontinuities; Case III: Non-Normal Incidence",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "Bj2RxPz1Law"
      },
      {
        "id": 13,
        "title": "Lecture12- Plane Waves at Discontinuities; Case II: Normal Incidence and Lossless Dielectric",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "IPWMCmeWOcs"
      },
      {
        "id": 14,
        "title": "lecture11- Plane Waves at Discontinuities; Case I: Normal Incidence and Perfect Conductor",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "mH5DbsrQ0Ac"
      },
      {
        "id": 15,
        "title": "Lecture10- Plane Wave Propagation in Lossy Materials",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "naHaGZGJqKs"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.89,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 20,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-21-fluid-mechanics-iit",
    "code": "ENG-21",
    "title": "Fluid Mechanics",
    "description": "Comprehensive IIT Bombay civil & mechanical fluid mechanics series: fluid statics, kinematics, Euler and Bernoulli equations, Navier-Stokes derivation, laminar/turbulent pipe flow, boundary layers, and open-channel hydraulics.",
    "category": "engineering",
    "subtopic": "Mechanical & Fluid Dynamics",
    "instructor": "Prof. T.I. Eldho",
    "institution": "IIT Bombay",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 38,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL3F50D04B70A5B935",
    "playlistId": "PL3F50D04B70A5B935",
    "thumbnailPattern": "classical-mechanics",
    "prerequisites": [
      "Engineering Mechanics",
      "Multivariable Calculus"
    ],
    "learningOutcomes": [
      "Apply conservation of mass, momentum, and energy to control volumes and pipe networks",
      "Analyze laminar Couette/Poiseuille flows and turbulent Moody friction losses",
      "Compute boundary-layer drag, dimensional similarity (Buckingham Pi), and hydraulic jumps"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lec-1 Fluid Mechanics",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "F_7OhKUYV5c"
      },
      {
        "id": 2,
        "title": "Lec-2 Fundamental Concepts of Fluid Flow & Fluid Statics",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "buKTOE9dOII"
      },
      {
        "id": 3,
        "title": "Lec-3 Fluid Statics",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "DpsRNq5mlVQ"
      },
      {
        "id": 4,
        "title": "Lec-4 Fluid Statics",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "wDOXYfHnCJQ"
      },
      {
        "id": 5,
        "title": "Lec-5 Fluid Statics",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "OHmbizp6e9s"
      },
      {
        "id": 6,
        "title": "Lec-6 Kinematics of Fluid Flow",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "ZCaNOpKK5W4"
      },
      {
        "id": 7,
        "title": "Lec-7 Kinematics of Fluid Flow",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "6fPCf6dOqx0"
      },
      {
        "id": 8,
        "title": "Lec-8 Kinematics of Fluid Flow",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "NNwNxTYrgeg"
      },
      {
        "id": 9,
        "title": "Lec-9 Kinematics of Fluid Flow",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "4RUTey_tyV0"
      },
      {
        "id": 10,
        "title": "Lec-10 Kinematics of Fluid Flow",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "z2MkPsumoZA"
      },
      {
        "id": 11,
        "title": "Lec-11 Kinematics and Dynamics of Fluid Flow",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "c5lXIESO0zY"
      },
      {
        "id": 12,
        "title": "Lec-12 Dynamics of Fluid Flow",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "rUMJogp9MAQ"
      },
      {
        "id": 13,
        "title": "Lec-13 Dynamics of Fluid Flow",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "KGijYoZnRv4"
      },
      {
        "id": 14,
        "title": "Lec-14 Dynamics of Fluid Flow",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "dYjX_ehVRnE"
      },
      {
        "id": 15,
        "title": "Lec-15 Dynamics of Fluid Flow",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "7OWHcamBI3Q"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.9,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 21,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-22-chemistry-to-living-materials",
    "code": "ENG-22",
    "title": "From Chemistry to Living Materials: Matter & Sound",
    "description": "Interdisciplinary exploration by MIT Prof. Markus Buehler connecting molecular chemistry, spider silk and biological protein structures, hierarchical materiomics, and the translation of molecular vibrations into sound and music.",
    "category": "engineering",
    "subtopic": "Materials & Chemical Engineering",
    "instructor": "Prof. Markus Buehler",
    "institution": "MIT / World Science U",
    "platform": "Open Culture",
    "difficulty": "Introductory",
    "durationHours": 8,
    "lectureCount": 5,
    "sourceUrl": "https://worldscienceu.com/courses/nexus-of-matter-and-sound/",
    "thumbnailPattern": "chemistry-lattice",
    "prerequisites": [
      "High school chemistry and physics"
    ],
    "learningOutcomes": [
      "Understand how hierarchical atomic-to-macro structures create resilient biological materials",
      "Explore protein folding, spider silk mechanics, and bio-inspired synthetic design",
      "Relate vibrational modes of molecules and materials to acoustic patterns and sonification"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Nexus of Matter, Chemistry & Hierarchical Structure",
        "duration": "35m",
        "topic": "Materiomics"
      },
      {
        "id": 2,
        "title": "Molecular Building Blocks: From Amino Acids to Spider Silk",
        "duration": "42m",
        "topic": "Biomaterials"
      },
      {
        "id": 3,
        "title": "Fracture, Toughness & Self-Assembly in Living Systems",
        "duration": "40m",
        "topic": "Biomechanics"
      },
      {
        "id": 4,
        "title": "Vibrational Spectra & Sonification of Protein Structures",
        "duration": "38m",
        "topic": "Matter & Sound"
      },
      {
        "id": 5,
        "title": "AI-Assisted Bio-Inspired Material Design",
        "duration": "45m",
        "topic": "Future Materials"
      }
    ],
    "year": 2019,
    "language": "English",
    "rating": 4.91,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 22,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-23-fundamentals-of-photovoltaics",
    "code": "ENG-23",
    "title": "Fundamentals of Photovoltaics",
    "description": "MIT 2.627 covering solar irradiance, semiconductor p-n junction solar cell physics, Shockley-Queisser efficiency limits, crystalline silicon and thin-film manufacturing, module reliability, and grid-scale PV economics.",
    "category": "engineering",
    "subtopic": "Energy & Environmental",
    "instructor": "Prof. Tonio Buonassisi",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP63zDO4gelZKdchvCO1B_Hg9",
    "playlistId": "PLUl4u3cNGP63zDO4gelZKdchvCO1B_Hg9",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Physics (Electromagnetism)",
      "Basic Semiconductor Concepts"
    ],
    "learningOutcomes": [
      "Derive I-V characteristics, fill factor, and Shockley-Queisser efficiency bounds of solar cells",
      "Diagnose optical, recombination, and resistive losses in silicon and tandem PV cells",
      "Evaluate PV manufacturing scaling, levelized cost of electricity, and energy payback"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Tutorial: Texturing",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "69H3kTwques"
      },
      {
        "id": 2,
        "title": "Tutorial: Doping",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "k12GMjtN8aA"
      },
      {
        "id": 3,
        "title": "Tutorial: Photoconductivity",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "20GlFVyxqHY"
      },
      {
        "id": 4,
        "title": "Tutorial: Solar Cell Operation",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "qIJx2PRGKqw"
      },
      {
        "id": 5,
        "title": "1. Introduction (2.627 Fundamentals of Photovoltaics)",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "LOVZE9WalRE"
      },
      {
        "id": 6,
        "title": "2. The Solar Resource",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "BcVzc6IGwS0"
      },
      {
        "id": 7,
        "title": "3. Light Absorption and Optical Losses",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "w6Gfm4D_pmw"
      },
      {
        "id": 8,
        "title": "4. Charge Excitation",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "iJ_lDszxGDw"
      },
      {
        "id": 9,
        "title": "5. Charge Separation, Part I: Diode",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "uLbqhIp3ahc"
      },
      {
        "id": 10,
        "title": "6. Charge Separation, Part II: Diode Under Illumination",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "AWU3lTs9KJA"
      },
      {
        "id": 11,
        "title": "8. Toward a 1D Device Model, Part II: Material Fundamentals",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "vN5Yn-niTXE"
      },
      {
        "id": 12,
        "title": "7. Toward a 1D Device Model, Part I: Device Fundamentals",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "dFF2DuEv-2c"
      },
      {
        "id": 13,
        "title": "9. Charge Extraction",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "W1Wh00CQ-Vc"
      },
      {
        "id": 14,
        "title": "10. Wafer Silicon-Based Solar Cells, Part I",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "9LGLbcjXxqI"
      },
      {
        "id": 15,
        "title": "11. Wafer Silicon-Based Solar Cells, Part II",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "3NQlT1SYpuQ"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.92,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 23,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-24-greening-the-economy",
    "code": "ENG-24",
    "title": "Greening the Economy: Lessons from Scandinavia",
    "description": "Massive Open Online Course from Lund University examining sustainable industrial systems, circular economy business models, clean urban infrastructure, and Nordic policy frameworks for green transitions.",
    "category": "engineering",
    "subtopic": "Energy & Environmental",
    "instructor": "Lund University Faculty",
    "institution": "Lund University",
    "platform": "Open Culture",
    "difficulty": "Introductory",
    "durationHours": 14,
    "lectureCount": 5,
    "sourceUrl": "https://coursera.pxf.io/QOx7g9",
    "thumbnailPattern": "distributed-nodes",
    "prerequisites": [
      "No prerequisites required"
    ],
    "learningOutcomes": [
      "Analyze sustainable business strategies and circular lifecycle product design",
      "Evaluate Scandinavian urban sustainability, district energy, and mobility systems",
      "Assess policy instruments including carbon pricing, green procurement, and eco-innovation"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Foundations of the Green Economy & Planetary Boundaries",
        "duration": "45m",
        "topic": "Sustainability"
      },
      {
        "id": 2,
        "title": "Individual Choices & Sustainable Consumption",
        "duration": "50m",
        "topic": "Behavior & Impact"
      },
      {
        "id": 3,
        "title": "Circular Business Models & Industrial Symbiosis",
        "duration": "55m",
        "topic": "Circular Economy"
      },
      {
        "id": 4,
        "title": "Sustainable Cities: Malmo, Copenhagen & Stockholm Case Studies",
        "duration": "55m",
        "topic": "Urban Systems"
      },
      {
        "id": 5,
        "title": "National Policies, Carbon Pricing & Global Scaling",
        "duration": "50m",
        "topic": "Energy Policy"
      }
    ],
    "year": 2018,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 24,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-25-green-supply-chain-management",
    "code": "ENG-25",
    "title": "Green Supply Chain Management",
    "description": "MIT ESD.S43 lecture series analyzing carbon-footprint accounting across global logistics networks, sustainable procurement, freight mode optimization, reverse logistics, and closed-loop supply chains.",
    "category": "engineering",
    "subtopic": "Energy & Environmental",
    "instructor": "MIT Engineering Systems Faculty",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 10,
    "lectureCount": 6,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP632pcFMkw9J-JWmasU6rFcn",
    "playlistId": "PLUl4u3cNGP632pcFMkw9J-JWmasU6rFcn",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "Operations or Supply Chain Fundamentals"
    ],
    "learningOutcomes": [
      "Quantify Scope 1, 2, and 3 greenhouse gas emissions across multi-tier supply chains",
      "Optimize transportation modes, inventory policies, and facility networks for low carbon",
      "Design closed-loop remanufacturing and reverse-logistics operations"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture 3: Reverse Logistics and Closing the Loop",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "e_Hpp8cgeRs"
      },
      {
        "id": 2,
        "title": "Lecture 4: Carbon Footprinting",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "OgpNXj2cEzA"
      },
      {
        "id": 3,
        "title": "Lecture 5: Life Cycle Analysis",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "gpuvUU0Nl4k"
      },
      {
        "id": 4,
        "title": "Lecture 7: Multi-stakeholder Engagements",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "UBfckR8Ne5c"
      },
      {
        "id": 5,
        "title": "Lecture 9: International Regulations and Supply Chains: The Case of Mercury",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "HMM2PKQ-VDQ"
      },
      {
        "id": 6,
        "title": "Lecture 10: Green Supply Chain Strategy",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "A0owfH3UERI"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.94,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 25,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-26-groundwater-hydrology",
    "code": "ENG-26",
    "title": "Groundwater Hydrology",
    "description": "MIT 1.72 civil & environmental engineering course on subsurface fluid flow: Darcy law, hydraulic head, confined and unconfined aquifer mechanics, well hydraulics, contaminant transport, and remediation engineering.",
    "category": "engineering",
    "subtopic": "Energy & Environmental",
    "instructor": "Prof. Charles Harvey",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP60NMe2cbXOutB9VoqO1h8qX",
    "playlistId": "PLUl4u3cNGP60NMe2cbXOutB9VoqO1h8qX",
    "thumbnailPattern": "classical-mechanics",
    "prerequisites": [
      "Differential Equations",
      "Fluid Mechanics Basics"
    ],
    "learningOutcomes": [
      "Apply Darcy law and groundwater flow equations to heterogeneous geologic aquifers",
      "Analyze pumping well drawdown, Theis curves, and aquifer recharge/storage",
      "Model advection-dispersion solute transport and subsurface contamination plumes"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Cape Cod Trip: Water Sampling and Pumping",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "TWfH6UFeNSg"
      },
      {
        "id": 2,
        "title": "Cape Cod Trip: Diffusion Sampling",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "mJMS4mvNAag"
      },
      {
        "id": 3,
        "title": "Cape Cod Trip: Large-scale Aquifer Sampling",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "HxfSOdFOqkk"
      },
      {
        "id": 4,
        "title": "Cape Cod Trip: Ashumit Pond Introduction",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "BVHwDed_X_w"
      },
      {
        "id": 5,
        "title": "Cape Cod Trip: Groundwater Discharge - Iron and Manganese Presence",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "A_hcPtESedQ"
      },
      {
        "id": 6,
        "title": "Cape Cod Trip: Sampling and Monitoring Devices",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "NvTZT0U01jc"
      },
      {
        "id": 7,
        "title": "Cape Cod Trip: Seepage Meter 1",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "mf5YOU_jr8U"
      },
      {
        "id": 8,
        "title": "Cape Cod Trip: Sampling and Monitoring Devices",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "XIm-f183Ijg"
      },
      {
        "id": 9,
        "title": "Cape Cod Trip: Seepage Meter 2",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "G8B_Wzmeo_8"
      },
      {
        "id": 10,
        "title": "Cape Cod Trip: Cranberry Bog",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "GjoL2LwdAVU"
      },
      {
        "id": 11,
        "title": "Bangladesh Study: Manual Well Drilling",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "hG34fyeC-Gk"
      },
      {
        "id": 12,
        "title": "Solute Transport: Adsorption, Graphing Over Time",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "wfNfnT8RYVg"
      },
      {
        "id": 13,
        "title": "Solute Transport: Active Mass Transfer",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "UzulSaiF4Fs"
      },
      {
        "id": 14,
        "title": "Solute Transport: Advection with Dispersion",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "00btLB6u6DY"
      },
      {
        "id": 15,
        "title": "Solute Transport: Diffusive Mass Transfer",
        "duration": "50m",
        "topic": "Energy & Environmental",
        "youtubeId": "MzU6DPa_6J4"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 26,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-27-image-processing",
    "code": "ENG-27",
    "title": "Image Processing",
    "description": "UC Davis course on digital image formation and analysis: 2D sampling, spatial filtering, histogram equalization, 2D Fourier frequency processing, morphological operators, edge detection, segmentation, and biomedical imaging.",
    "category": "engineering",
    "subtopic": "Signal Processing & Communications",
    "instructor": "Prof. Owen Carmichael",
    "institution": "UC Davis",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 20,
    "lectureCount": 7,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLA64AFAE28B8DD0FD",
    "playlistId": "PLA64AFAE28B8DD0FD",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Linear Algebra",
      "Signals & Systems",
      "Programming Basics"
    ],
    "learningOutcomes": [
      "Implement spatial convolution, sharpening, median denoising, and edge detectors",
      "Perform 2D Fourier frequency filtering, deconvolution, and image restoration",
      "Apply thresholding, watershed segmentation, and morphological feature extraction"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Digital Image Representation, Sampling & Quantization",
        "duration": "50m",
        "topic": "Image Fundamentals"
      },
      {
        "id": 2,
        "title": "Intensity Transformations & Histogram Equalization",
        "duration": "50m",
        "topic": "Point Operations"
      },
      {
        "id": 3,
        "title": "Spatial Filtering, Gaussian Smoothing & Gradient Edge Detection",
        "duration": "52m",
        "topic": "Spatial Filtering"
      },
      {
        "id": 4,
        "title": "2D Discrete Fourier Transform & Frequency-Domain Filtering",
        "duration": "55m",
        "topic": "Frequency Domain"
      },
      {
        "id": 5,
        "title": "Image Restoration, Noise Models & Wiener Deconvolution",
        "duration": "50m",
        "topic": "Restoration"
      },
      {
        "id": 6,
        "title": "Morphological Image Processing & Connected Components",
        "duration": "48m",
        "topic": "Morphology"
      },
      {
        "id": 7,
        "title": "Image Segmentation, Registration & Medical Imaging Applications",
        "duration": "54m",
        "topic": "Segmentation"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 27,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-28-information-and-entropy",
    "code": "ENG-28",
    "title": "Information and Entropy",
    "description": "MIT 6.050J / 2.110J bridging computer science, electrical engineering, and physics: bits and binary codes, lossless compression, error-correcting codes, Shannon entropy, thermodynamic entropy, and quantum information.",
    "category": "engineering",
    "subtopic": "Signal Processing & Communications",
    "instructor": "Prof. Paul Penfield & Prof. Seth Lloyd",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Introductory",
    "durationHours": 22,
    "lectureCount": 7,
    "sourceUrl": "https://ocw.mit.edu/courses/electrical-engineering-and-computer-science/6-050j-information-and-entropy-spring-2008/",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "Single-Variable Calculus",
      "Basic Probability"
    ],
    "learningOutcomes": [
      "Quantify information content using Shannon entropy, Huffman codes, and LZW compression",
      "Construct error-detecting and error-correcting codes over noisy communication channels",
      "Connect information-theoretic entropy to statistical mechanics, Maxwell demon, and qubits"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Bits, Symbols & Binary Representation of Information",
        "duration": "50m",
        "topic": "Bits & Codes"
      },
      {
        "id": 2,
        "title": "Source Coding, Prefix Codes & Huffman Compression",
        "duration": "52m",
        "topic": "Compression"
      },
      {
        "id": 3,
        "title": "Noisy Channels, Parity & Hamming Error-Correcting Codes",
        "duration": "55m",
        "topic": "Error Correction"
      },
      {
        "id": 4,
        "title": "Probability, Bayes Theorem & Principle of Maximum Entropy",
        "duration": "52m",
        "topic": "Probability"
      },
      {
        "id": 5,
        "title": "Shannon Entropy, Mutual Information & Channel Capacity",
        "duration": "55m",
        "topic": "Information Theory"
      },
      {
        "id": 6,
        "title": "Physical Entropy, Reversible Computing & Landauer Principle",
        "duration": "54m",
        "topic": "Thermodynamics"
      },
      {
        "id": 7,
        "title": "Quantum Information, Qubits & Quantum Entanglement",
        "duration": "55m",
        "topic": "Quantum Info"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 28,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-29-information-theory-and-coding",
    "code": "ENG-29",
    "title": "Information Theory and Coding",
    "description": "IIT Bombay graduate engineering course on Shannon information theory and algebraic coding: entropy rates, asymptotic equipartition, channel coding theorem, linear block codes, cyclic/BCH codes, and convolutional Viterbi decoding.",
    "category": "engineering",
    "subtopic": "Signal Processing & Communications",
    "instructor": "Prof. S.N. Merchant",
    "institution": "IIT Bombay",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 36,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLbMVogVj5nJRI_hU-0yxRyHTsCg4iXCEd",
    "playlistId": "PLbMVogVj5nJRI_hU-0yxRyHTsCg4iXCEd",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "Probability & Random Processes",
      "Linear Algebra"
    ],
    "learningOutcomes": [
      "Prove source coding and noisy-channel coding theorems for discrete memoryless channels",
      "Design linear block codes, syndrome decoders, cyclic codes, and Reed-Solomon codes",
      "Implement trellis-based Viterbi decoding for convolutional error-correcting codes"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Mod-01 Lec-01 Introduction to Information Theory and Coding",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "f8RvFlr5wRk"
      },
      {
        "id": 2,
        "title": "L2-Definition of Information Measure and Entropy",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "TT5Wm9jDR2A"
      },
      {
        "id": 3,
        "title": "Mod-01 Lec-03 Extension of An Information Source and Markov Source",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "B3dVuP0Kzg0"
      },
      {
        "id": 4,
        "title": "Mod-01 Lec-04 Adjoint of An Information Source, Joint and Conditional Information Measures",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "noIO1zOQzGo"
      },
      {
        "id": 5,
        "title": "Mod-01 Lec-05 Properties of Joint and Conditional Information Measures and a Markov Source",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "jfcrzcaiuak"
      },
      {
        "id": 6,
        "title": "Mod-01 Lec-06 Asymptotic Properties of Entropy and Problem Solving in Entropy",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "ov6xl3WUQos"
      },
      {
        "id": 7,
        "title": "Mod-01 Lec-07 Block Code and Its Properties",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "5d9O530dUKQ"
      },
      {
        "id": 8,
        "title": "Mod-01 Lec-08 Instantaneous Code and Its Properties",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "_OLp5NcQw8U"
      },
      {
        "id": 9,
        "title": "Mod-01 Lec-09 Kraft-Mcmillan Equality and Compact Codes",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "IA6ohIJ0T7w"
      },
      {
        "id": 10,
        "title": "Mod-01 Lec-10 Shannon`s First Theorem",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "iyBxj-4zHj8"
      },
      {
        "id": 11,
        "title": "Mod-01 Lec-11 Coding Strategies and Introduction to Huffman Coding",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "SynsceG_9UA"
      },
      {
        "id": 12,
        "title": "Mod-01 Lec-12 Huffman Coding and Proof of Its Optimality",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "-eJF0gs8OY0"
      },
      {
        "id": 13,
        "title": "Mod-01 Lec-13 Competitive Optimality of The Shannon Code",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "ayhIxVruSpE"
      },
      {
        "id": 14,
        "title": "Mod-01 Lec-14 Non-Binary Huffman Code and Other Codes",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "iqrtRgAzZfA"
      },
      {
        "id": 15,
        "title": "Mod-01 Lec-15 Adaptive Huffman Coding part-1",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "8ypFH5Y_fYA"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.84,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 29,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-30-intro-chemical-engineering",
    "code": "ENG-30",
    "title": "Introduction to Chemical Engineering",
    "description": "Stanford ChemEng 20 introducing chemical process engineering through real-world systems: material and energy balances, reaction kinetics, heat and mass transfer, separations, biotechnology, and biomedical device design.",
    "category": "engineering",
    "subtopic": "Materials & Chemical Engineering",
    "instructor": "Prof. Channing Robertson",
    "institution": "Stanford University",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 18,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLD2D34BCA5468DD9A",
    "playlistId": "PLD2D34BCA5468DD9A",
    "thumbnailPattern": "chemistry-lattice",
    "prerequisites": [
      "General Chemistry",
      "Single-Variable Calculus"
    ],
    "learningOutcomes": [
      "Formulate steady-state and transient mass and energy balances for chemical processes",
      "Analyze reactor sizing, catalysis, and diffusive mass transport phenomena",
      "Apply chemical engineering principles to pharmaceuticals, energy, and artificial organs"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction to Chemical Engineering | Lecture 1",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "WgWNQVdhE9A"
      },
      {
        "id": 2,
        "title": "Introduction to Chemical Engineering | Lecture 2",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "nDCCLomrhb4"
      },
      {
        "id": 3,
        "title": "Introduction to Chemical Engineering | Lecture 3",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "DZ0WD4t8puE"
      },
      {
        "id": 4,
        "title": "Introduction to Chemical Engineering | Lecture 4",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "SJg2clKFRZ8"
      },
      {
        "id": 5,
        "title": "Introduction to Chemical Engineering | Lecture 5",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "38kB2jTOyug"
      },
      {
        "id": 6,
        "title": "Introduction to Chemical Engineering | Lecture 6",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "-PU5moAO-_M"
      },
      {
        "id": 7,
        "title": "Introduction to Chemical Engineering | Lecture 7",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "4mWewYiQv1w"
      },
      {
        "id": 8,
        "title": "Introduction to Chemical Engineering | Lecture 8",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "wSyGs-tiz6Y"
      },
      {
        "id": 9,
        "title": "Introduction to Chemical Engineering | Lecture 9 (Stanford)",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "pNR4i8bHYpo"
      },
      {
        "id": 10,
        "title": "Introduction to Chemical Engineering | Lecture 10",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "WUEaZ44GLV4"
      },
      {
        "id": 11,
        "title": "Introduction to Chemical Engineering | Lecture 11",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "0AZBOW9KqNU"
      },
      {
        "id": 12,
        "title": "Introduction to Chemical Engineering | Lecture 12",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "OpmMQv6clwQ"
      },
      {
        "id": 13,
        "title": "Introduction to Chemical Engineering | Lecture 13",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "ZMc4BDtHOzI"
      },
      {
        "id": 14,
        "title": "Introduction to Chemical Engineering | Lecture 14",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "TAm7gMR_C-4"
      },
      {
        "id": 15,
        "title": "Introduction to Chemical Engineering | Lecture 15",
        "duration": "50m",
        "topic": "Materials & Chemical Engineering",
        "youtubeId": "jgWsZb60z74"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.85,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 30,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-31-intro-fluid-mechanics-uci",
    "code": "ENG-31",
    "title": "Introduction to Fluid Mechanics",
    "description": "UC Irvine MAE 130A complete mechanical & aerospace fluid mechanics course: hydrostatics, manometry, Reynolds transport theorem, integral momentum analysis, differential Navier-Stokes equations, and internal/external flows.",
    "category": "engineering",
    "subtopic": "Mechanical & Fluid Dynamics",
    "instructor": "Prof. Roger Rangel",
    "institution": "UC Irvine",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 28,
    "lectureCount": 7,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLqOZ6FD_RQ7m8oL297GkRRszNN1Q-l6wb",
    "playlistId": "PLqOZ6FD_RQ7m8oL297GkRRszNN1Q-l6wb",
    "thumbnailPattern": "classical-mechanics",
    "prerequisites": [
      "Multivariable Calculus",
      "Engineering Statics & Dynamics"
    ],
    "learningOutcomes": [
      "Calculate hydrostatic forces on submerged planar and curved engineering surfaces",
      "Apply Reynolds transport theorem to jet propulsion, turbomachinery, and pipe bends",
      "Derive potential flow solutions, boundary layers, and aerodynamic lift/drag forces"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Fluid Properties, Continuum Hypothesis & Viscosity",
        "duration": "50m",
        "topic": "Fluid Properties"
      },
      {
        "id": 2,
        "title": "Fluid Statics, Pressure Distribution & Hydrostatic Forces",
        "duration": "52m",
        "topic": "Hydrostatics"
      },
      {
        "id": 3,
        "title": "Fluid Kinematics, Streamlines & Material Derivative",
        "duration": "50m",
        "topic": "Kinematics"
      },
      {
        "id": 4,
        "title": "Reynolds Transport Theorem: Conservation of Mass & Momentum",
        "duration": "54m",
        "topic": "Control Volumes"
      },
      {
        "id": 5,
        "title": "Bernoulli Equation & Energy Conservation in Pipe Flows",
        "duration": "52m",
        "topic": "Energy Equation"
      },
      {
        "id": 6,
        "title": "Differential Analysis & Navier-Stokes Equations",
        "duration": "55m",
        "topic": "Navier-Stokes"
      },
      {
        "id": 7,
        "title": "Dimensional Analysis, Similitude & Boundary-Layer Flows",
        "duration": "52m",
        "topic": "Boundary Layers"
      }
    ],
    "year": 2014,
    "language": "English",
    "rating": 4.86,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 31,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-32-lean-six-sigma",
    "code": "ENG-32",
    "title": "Introduction to Lean Six Sigma Methods",
    "description": "MIT 16.660J practical engineering systems workshop covering Toyota Production System lean principles, value-stream mapping, pull/kanban scheduling, statistical process control, and Six Sigma DMAIC variation reduction.",
    "category": "engineering",
    "subtopic": "Engineering Systems & Visualization",
    "instructor": "MIT AeroAstro & Lean Advancement Faculty",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 14,
    "lectureCount": 14,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL8C6BE63DA137DD01",
    "playlistId": "PL8C6BE63DA137DD01",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "Basic Statistics"
    ],
    "learningOutcomes": [
      "Map end-to-end value streams to identify bottlenecks, waste, and cycle-time losses",
      "Apply Six Sigma DMAIC methodology and capability metrics (Cp, Cpk) to reduce defects",
      "Design pull-based production and engineering workflows with continuous improvement"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Ses 1-2 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "PQspf3q12mo"
      },
      {
        "id": 2,
        "title": "Ses 1-3 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "dYYULn2A9FA"
      },
      {
        "id": 3,
        "title": "Ses 1-4 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "GGVls5jofiM"
      },
      {
        "id": 4,
        "title": "Ses 1-6 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "4ql4kfIBMX8"
      },
      {
        "id": 5,
        "title": "Ses 1-7 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "pfZ6CTEPc9s"
      },
      {
        "id": 6,
        "title": "Ses 2-1 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "Swo3Lvw7ivg"
      },
      {
        "id": 7,
        "title": "Ses 2-2 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "8RlA0D6cjDc"
      },
      {
        "id": 8,
        "title": "Ses 2-4 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "S_VLW77bN5E"
      },
      {
        "id": 9,
        "title": "Ses 3-2 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "2cFtUc7VdDs"
      },
      {
        "id": 10,
        "title": "Ses 3-3-1 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "vYURcLuJEZs"
      },
      {
        "id": 11,
        "title": "Ses 3-3-2 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "lPUjMOR0z4Q"
      },
      {
        "id": 12,
        "title": "Ses 3-4 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "sjgFbLjMgZw"
      },
      {
        "id": 13,
        "title": "Ses 3-5 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "nHcpzcATn1c"
      },
      {
        "id": 14,
        "title": "Ses 3-6 | MIT 16.660 Introduction to Lean Six Sigma Methods, January (IAP) 2008",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "BGJ6vytOGJY"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.87,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 32,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-33-linear-dynamical-systems",
    "code": "ENG-33",
    "title": "Introduction to Linear Dynamical Systems (Stanford EE263)",
    "description": "Stanford EE263 applied linear algebra and dynamical systems: least-squares estimation, QR/SVD decompositions, state-space differential/difference equations, matrix exponentials, controllability, observability, and LQR control.",
    "category": "engineering",
    "subtopic": "Control & Optimization",
    "instructor": "Prof. Stephen Boyd",
    "institution": "Stanford University",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 24,
    "lectureCount": 15,
    "sourceUrl": "https://see.stanford.edu/Course/EE263",
    "playlistId": "PL06960BA52D0DB32B",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "Linear Algebra",
      "Differential Equations"
    ],
    "learningOutcomes": [
      "Solve overdetermined and regularized least-squares problems for engineering estimation",
      "Analyze multi-input multi-output (MIMO) linear state-space stability and modal dynamics",
      "Compute controllability/observability Gramians, SVD reductions, and Kalman/LQR gains"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture 1 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "bf1264iFr-w"
      },
      {
        "id": 2,
        "title": "Lecture 2 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "pMGygUPW_fE"
      },
      {
        "id": 3,
        "title": "Lecture 3 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "zWHzaXfC4HQ"
      },
      {
        "id": 4,
        "title": "Lecture 4 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "cBSf2pGYAcA"
      },
      {
        "id": 5,
        "title": "Lecture 5 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "HvumsVkVbdk"
      },
      {
        "id": 6,
        "title": "Lecture 6 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "ZKhZclqfR5E"
      },
      {
        "id": 7,
        "title": "Lecture 7 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "8P1mTtA1jH4"
      },
      {
        "id": 8,
        "title": "Lecture 8 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "l1X4tOoIHYo"
      },
      {
        "id": 9,
        "title": "Lecture 9 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "2G45HmPwbtU"
      },
      {
        "id": 10,
        "title": "Lecture 10 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "c-cwTbMlxC0"
      },
      {
        "id": 11,
        "title": "Lecture 11 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "5ePa2UOkEV0"
      },
      {
        "id": 12,
        "title": "Lecture 12 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "PBUWAf1uvSA"
      },
      {
        "id": 13,
        "title": "Lecture 13 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "uRUt2_P8Ygk"
      },
      {
        "id": 14,
        "title": "Lecture 14 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "AD4sKhluRRE"
      },
      {
        "id": 15,
        "title": "Lecture 15 | Introduction to Linear Dynamical Systems",
        "duration": "50m",
        "topic": "Control & Optimization",
        "youtubeId": "OEkR05PiAt0"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.88,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 33,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-34-modeling-and-simulation",
    "code": "ENG-34",
    "title": "Introduction to Modeling and Simulation",
    "description": "MIT 3.021J multiscale engineering computation covering continuum finite element modeling, ordinary/partial differential equation solvers, atomistic molecular dynamics, and quantum DFT simulation across engineering scales.",
    "category": "engineering",
    "subtopic": "Materials & Chemical Engineering",
    "instructor": "Prof. Markus Buehler & Prof. Jeffrey Grossman",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 6,
    "sourceUrl": "https://ocw.mit.edu/courses/materials-science-and-engineering/3-021j-introduction-to-modeling-and-simulation-spring-2012/",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Calculus",
      "Linear Algebra",
      "Basic MATLAB or Python"
    ],
    "learningOutcomes": [
      "Bridge quantum, atomistic, mesoscale, and continuum engineering simulation paradigms",
      "Formulate and numerically solve structural, thermal, and diffusion PDEs",
      "Validate computational models against physical conservation laws and experimental data"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Multiscale Modeling Paradigm: From Electrons to Structures",
        "duration": "50m",
        "topic": "Multiscale Overview"
      },
      {
        "id": 2,
        "title": "Continuum Mechanics & Finite Element Discretization",
        "duration": "55m",
        "topic": "Continuum FEM"
      },
      {
        "id": 3,
        "title": "Numerical Integration of ODEs & Molecular Dynamics",
        "duration": "52m",
        "topic": "Molecular Dynamics"
      },
      {
        "id": 4,
        "title": "Interatomic Potentials, Lennard-Jones & Statistical Ensembles",
        "duration": "54m",
        "topic": "Atomistic Modeling"
      },
      {
        "id": 5,
        "title": "Quantum Mechanics & Density Functional Theory (DFT) Basics",
        "duration": "56m",
        "topic": "Quantum Simulation"
      },
      {
        "id": 6,
        "title": "Verification, Validation & Uncertainty Quantification",
        "duration": "48m",
        "topic": "Validation"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.89,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 34,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-35-microcontroller-design",
    "code": "ENG-35",
    "title": "Microcontroller Design (Cornell ECE 4760)",
    "description": "Renowned Cornell ECE 4760 embedded systems course covering AVR/microcontroller architecture, C real-time programming, hardware timers, interrupts, PWM motor control, ADC/DAC interfacing, DSP, and real-time kernels.",
    "category": "engineering",
    "subtopic": "Electrical & Electronics",
    "instructor": "Prof. Bruce Land",
    "institution": "Cornell University",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 26,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLD7F7ED1F3505D8D5",
    "playlistId": "PLD7F7ED1F3505D8D5",
    "thumbnailPattern": "os-kernel",
    "prerequisites": [
      "Digital Logic",
      "C Programming",
      "Introductory Circuits"
    ],
    "learningOutcomes": [
      "Architect real-time embedded firmware using hardware timers, ISRs, and state machines",
      "Interface microcontrollers with sensors, actuators, SPI/I2C peripherals, and displays",
      "Implement digital filtering, PID control loops, and audio synthesis on constrained MCUs"
    ],
    "modules": [
      {
        "id": 1,
        "title": "#1 -- Course Introduction",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "dT0xxaG1DhM"
      },
      {
        "id": 2,
        "title": "#2 - MCU and lab 1",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "UI4SH3JjtXE"
      },
      {
        "id": 3,
        "title": "#3 -- Timer example code",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "YMftHXuLXhA"
      },
      {
        "id": 4,
        "title": "#4 - Timer and LCD examples",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "cfZAkkPlfbg"
      },
      {
        "id": 5,
        "title": "#5 -- LCD code and button debounce",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "ldaGmKPQIXU"
      },
      {
        "id": 6,
        "title": "#6 -- More Timer Examples",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "sl5dKmqcApk"
      },
      {
        "id": 7,
        "title": "#7 -- DMM lab 2",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "uEAQCBJhhHI"
      },
      {
        "id": 8,
        "title": "#9 -- Lab 2 circuitry",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "Y9syRSF8vP8"
      },
      {
        "id": 9,
        "title": "#8 -- Lab 2 and ADC intro",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "jivwgNz52YM"
      },
      {
        "id": 10,
        "title": "#11 -- Questions and Keypad scanning",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "JZ1Exmyq3-Q"
      },
      {
        "id": 11,
        "title": "#10 -- Lab 2, i/o ports, reading the ADC",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "vLNZh9lcYyM"
      },
      {
        "id": 12,
        "title": "#12 -- ADC and DDS",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "26Hg2B9yRgQ"
      },
      {
        "id": 13,
        "title": "#13 -- Lab 3 FM audio synthesis",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "xz2TMN2e4aM"
      },
      {
        "id": 14,
        "title": "#14 -- Audio synthesis",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "efbeLAxMjwE"
      },
      {
        "id": 15,
        "title": "#15 -- Noise Generator, DDS, PWM",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "pGiD96zY7-M"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.9,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 35,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-36-verilog-altera-fpga-soc",
    "code": "ENG-36",
    "title": "Microcontroller and System-on-Chip Construction Using Verilog and Altera FPGA",
    "description": "Cornell ECE 5760 advanced digital systems design: synthesizing custom soft-core processors, pipelined DSP accelerators, real-time VGA video engines, and multi-core System-on-Chip architectures in Verilog on Altera FPGAs.",
    "category": "engineering",
    "subtopic": "Electrical & Electronics",
    "instructor": "Prof. Bruce Land",
    "institution": "Cornell University",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 26,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL2BA78454E71FF0E5",
    "playlistId": "PL2BA78454E71FF0E5",
    "thumbnailPattern": "os-kernel",
    "prerequisites": [
      "Digital Logic Design",
      "Computer Architecture",
      "C Programming"
    ],
    "learningOutcomes": [
      "Write synthesizable Verilog HDL for parallel hardware pipelines and FSM controllers",
      "Build custom Nios/RISC System-on-Chip designs with Avalon bus and SRAM/SDRAM controllers",
      "Accelerate real-time video processing, physics simulations, and audio synthesis on FPGAs"
    ],
    "modules": [
      {
        "id": 1,
        "title": "#1 -- Introduction to FPGA and Verilog",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "yvqkg44_DQA"
      },
      {
        "id": 2,
        "title": "#2 -- RAM on DE2 and Cyclone",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "AZhYlWJ_Ark"
      },
      {
        "id": 3,
        "title": "#3 -- VGA control on DE2",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "F9J9qwTSZcY"
      },
      {
        "id": 4,
        "title": "#4 -- Diffusion limited agregation in Verilog",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "Dsxj3r0Pvwc"
      },
      {
        "id": 5,
        "title": "#5 -- lab 2 audio filtering",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "xhwDuIAel2I"
      },
      {
        "id": 6,
        "title": "#6 -- Stack machine and compiler",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "OQPEsHTc2xU"
      },
      {
        "id": 7,
        "title": "#7 -- DE2 Audio ADC/DAC",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "ECP9ZOeCV48"
      },
      {
        "id": 8,
        "title": "#8 -- Digital filtering on FPGA",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "YqcV9SdmVOU"
      },
      {
        "id": 9,
        "title": "#9 -- Digital filtering and lab 3 intro",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "x-0IrJ30poQ"
      },
      {
        "id": 10,
        "title": "#10 -- lab3 2D wave equation",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "URzVHDuxUXQ"
      },
      {
        "id": 11,
        "title": "#11 -- 2D wave equation on FPGA",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "U_CBkcKtPF0"
      },
      {
        "id": 12,
        "title": "#12 -- 2D wave eqn and Verilog gen block",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "XfVq8MkhMdA"
      },
      {
        "id": 13,
        "title": "#13 -- Verilog generate & Mandelbrot set",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "AYpbyZFo5xs"
      },
      {
        "id": 14,
        "title": "#14 -- Wave eqn and NIOS2",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "t0dPXsorWoQ"
      },
      {
        "id": 15,
        "title": "#15 -- SOPC builder & NiosII",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "mTySq8vZPXY"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.91,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 36,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-37-nano-to-macro-transport",
    "code": "ENG-37",
    "title": "Nano-to-Macro Transport Processes",
    "description": "MIT 2.57 unifying heat, mass, electron, and phonon transport from quantum nanoscale regimes to classical macroscale laws: Boltzmann transport equation, Landauer formalism, radiative transfer, and nanostructured thermoelectrics.",
    "category": "engineering",
    "subtopic": "Mechanical & Fluid Dynamics",
    "instructor": "Prof. Gang Chen",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 26,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLUl4u3cNGP63jpW5Wg3MpmJIei_PCS_03",
    "playlistId": "PLUl4u3cNGP63jpW5Wg3MpmJIei_PCS_03",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Thermodynamics",
      "Heat Transfer",
      "Introductory Quantum Physics"
    ],
    "learningOutcomes": [
      "Derive Fourier, Ohm, and Fick macroscopic transport laws from Boltzmann carrier kinetics",
      "Analyze ballistic vs diffusive phonon, electron, and photon transport in nanostructures",
      "Model interface thermal resistance and near-field nanoscale radiative heat transfer"
    ],
    "modules": [
      {
        "id": 1,
        "title": "1. Intro to Nanotechnology, Nanoscale Transport Phenomena",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "jisTDmIk3Nw"
      },
      {
        "id": 2,
        "title": "2. Characteristic Time and Length, Simple Kinetic Theory",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "XfWkgDLc4xA"
      },
      {
        "id": 3,
        "title": "3. Schrödinger Equation and Material Waves",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "Hqm4Xc4212E"
      },
      {
        "id": 4,
        "title": "4. Solutions to Schrödinger Equation, Energy Quantization",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "bESVLOTvijk"
      },
      {
        "id": 5,
        "title": "5. Electronic Levels in One-Dimensional Lattice Chain",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "NLDNfnRGWxI"
      },
      {
        "id": 6,
        "title": "6. Crystal Bonding & Electronic Energy Levels in Crystals",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "rfgaLeHq5f0"
      },
      {
        "id": 7,
        "title": "7. Phonon Energy Levels in Crystal and Crystal Structures",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "lcVaTjSpn7Y"
      },
      {
        "id": 8,
        "title": "8. Density of States and Statistical Distributions",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "Ii6UtH6h2jY"
      },
      {
        "id": 9,
        "title": "9. Specific Heat and Planck's Law",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "D8icilnxcy4"
      },
      {
        "id": 10,
        "title": "10. Fundamental of Statistical Thermodynamics",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "7Ken5EC4OrU"
      },
      {
        "id": 11,
        "title": "11. Energy Transfer by Waves: Plane Waves",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "LKNuAQWzWDE"
      },
      {
        "id": 12,
        "title": "12. EM Waves: Reflection at a Single Interface",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "_DHlhTrlDxc"
      },
      {
        "id": 13,
        "title": "13. EM Wave Propagation Through Thin Films & Multilayers",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "_i0yWRrEesM"
      },
      {
        "id": 14,
        "title": "14. Wave Phenomena and Landauer Formalism",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "fat0ZKEDzSY"
      },
      {
        "id": 15,
        "title": "15. Particle Description, Liouville & Boltzmann Equations",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "YHW7TwF00Rs"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.92,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 37,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-38-nonlinear-finite-element-analysis",
    "code": "ENG-38",
    "title": "Nonlinear Finite Element Analysis",
    "description": "MIT masterclass by finite element pioneer Prof. Klaus-Jürgen Bathe covering continuum mechanics foundations, Total and Updated Lagrangian formulations, large deformations, elastoplasticity, contact mechanics, and nonlinear solvers.",
    "category": "engineering",
    "subtopic": "Mechanical & Fluid Dynamics",
    "instructor": "Prof. Klaus-Jürgen Bathe",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 16,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL75C727EA9F6A0E8B",
    "playlistId": "PL75C727EA9F6A0E8B",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Linear Finite Element Analysis",
      "Solid Mechanics",
      "Tensor Algebra"
    ],
    "learningOutcomes": [
      "Formulate Total Lagrangian and Updated Lagrangian nonlinear structural element matrices",
      "Model geometric nonlinearity, hyperelasticity, elastoplasticity, and contact constraints",
      "Solve nonlinear equilibrium and dynamic step-by-step integration with Newton-Raphson"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lec 1 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "TJh7KPABk6I"
      },
      {
        "id": 2,
        "title": "Lec 2 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "uVavsfJOsKc"
      },
      {
        "id": 3,
        "title": "Lec 3 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "iOilZsS_cnM"
      },
      {
        "id": 4,
        "title": "Lec 4 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "4-ehnTIyV0A"
      },
      {
        "id": 5,
        "title": "Lec 5 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "_d27jyqzoKQ"
      },
      {
        "id": 6,
        "title": "Lec 6 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "L27JVpZoz_Y"
      },
      {
        "id": 7,
        "title": "Lec 7 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "lsS2NysCVM4"
      },
      {
        "id": 8,
        "title": "Lec 8 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "ut04RoDL-gk"
      },
      {
        "id": 9,
        "title": "Lec 9 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "ChYAqW_MnW0"
      },
      {
        "id": 10,
        "title": "Lec 10 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "BekDicq9MdM"
      },
      {
        "id": 11,
        "title": "Lec 11 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "N6rt_YxXuoA"
      },
      {
        "id": 12,
        "title": "Lec 12 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "4M-ijbL1gsk"
      },
      {
        "id": 13,
        "title": "Lec 13 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "GyeJwReGKWg"
      },
      {
        "id": 14,
        "title": "Lec 14 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "D_lVfCfGVao"
      },
      {
        "id": 15,
        "title": "Lec 15 | MIT Finite Element Procedures for Solids and Structures, Nonlinear Analysis",
        "duration": "50m",
        "topic": "Mechanical & Fluid Dynamics",
        "youtubeId": "BH06RODmHsc"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 38,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-39-nuclear-engineering",
    "code": "ENG-39",
    "title": "Nuclear Engineering: Nuclear Reactions and Radiation",
    "description": "UC Berkeley NE 101 audio lecture series on nuclear physics for engineers: binding energy, radioactive decay chains, alpha/beta/gamma transitions, neutron cross-sections, fission/fusion energetics, and radiation detection.",
    "category": "engineering",
    "subtopic": "Energy & Environmental",
    "instructor": "Prof. Eric Norman",
    "institution": "UC Berkeley",
    "platform": "UC Berkeley",
    "difficulty": "Intermediate",
    "durationHours": 32,
    "lectureCount": 6,
    "sourceUrl": "https://archive.org/details/Nuclear_Engineering_101_001_Fall_2009_UC_Berkeley_Nuclear_Reactions_and_Radiation",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Modern Physics",
      "Differential Equations"
    ],
    "learningOutcomes": [
      "Calculate nuclear Q-values, binding energies, and radioactive decay kinetics",
      "Analyze neutron-nucleus interactions, cross-sections, and fission chain reactions",
      "Evaluate radiation interactions with matter, shielding, and dosimetry fundamentals"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Nuclear Properties, Mass Defect & Semi-Empirical Binding Energy",
        "duration": "50m",
        "topic": "Nuclear Structure"
      },
      {
        "id": 2,
        "title": "Radioactive Decay Laws, Bateman Equations & Secular Equilibrium",
        "duration": "50m",
        "topic": "Radioactivity"
      },
      {
        "id": 3,
        "title": "Alpha Decay Tunneling, Beta Decay & Gamma Transitions",
        "duration": "52m",
        "topic": "Decay Modes"
      },
      {
        "id": 4,
        "title": "Nuclear Reactions, Kinematics & Reaction Cross-Sections",
        "duration": "50m",
        "topic": "Nuclear Reactions"
      },
      {
        "id": 5,
        "title": "Neutron Physics, Nuclear Fission & Fusion Energetics",
        "duration": "52m",
        "topic": "Fission & Fusion"
      },
      {
        "id": 6,
        "title": "Interaction of Radiation with Matter & Detector Instrumentation",
        "duration": "50m",
        "topic": "Radiation Detection"
      }
    ],
    "year": 2009,
    "language": "English",
    "rating": 4.94,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 39,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-40-art-of-engineering",
    "code": "ENG-40",
    "title": "The Art of Engineering",
    "description": "Princeton CEE 102 classic exploring structural art and the history of modern engineering: iron and steel bridges, suspension cables, concrete thin shells, skyscrapers, and the triad of efficiency, economy, and elegance.",
    "category": "engineering",
    "subtopic": "Engineering Systems & Visualization",
    "instructor": "Prof. David Billington",
    "institution": "Princeton University",
    "platform": "Open Culture",
    "difficulty": "Introductory",
    "durationHours": 20,
    "lectureCount": 6,
    "sourceUrl": "https://itunes.apple.com/us/itunes-u/art-engineering-david-billington/id830845452?mt=10",
    "thumbnailPattern": "classical-mechanics",
    "prerequisites": [
      "No prior engineering courses required"
    ],
    "learningOutcomes": [
      "Evaluate iconic bridges, vaults, and towers through structural efficiency, economy, and elegance",
      "Perform intuitive equilibrium and load-path analysis of trusses, arches, and suspension bridges",
      "Trace the evolution of structural materials from cast iron to prestressed concrete"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Engineering as Structural Art: Efficiency, Economy & Elegance",
        "duration": "50m",
        "topic": "Structural Art"
      },
      {
        "id": 2,
        "title": "Iron Bridges & Thomas Telford: The Industrial Revolution",
        "duration": "50m",
        "topic": "Iron Structures"
      },
      {
        "id": 3,
        "title": "John Roebling & the Brooklyn Suspension Bridge",
        "duration": "52m",
        "topic": "Suspension Bridges"
      },
      {
        "id": 4,
        "title": "Gustave Eiffel, Steel Towers & Wind Load Engineering",
        "duration": "50m",
        "topic": "Steel Towers"
      },
      {
        "id": 5,
        "title": "Robert Maillart & Reinforced Concrete Arch Innovation",
        "duration": "52m",
        "topic": "Concrete Arches"
      },
      {
        "id": 6,
        "title": "Thin Shell Vaults, Skyscrapers & Modern High-Rise Systems",
        "duration": "52m",
        "topic": "Modern Structures"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "Open Culture · Courseware",
    "format": "Complete Courseware",
    "repoOrder": 40,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-41-fourier-transform-applications",
    "code": "ENG-41",
    "title": "The Fourier Transform and its Applications (Stanford EE261)",
    "description": "Beloved Stanford EE261 course on Fourier analysis for engineers and scientists: Fourier series, continuous and discrete Fourier transforms, distributions and Dirac deltas, convolution, sampling theorem, FFT, and medical tomography.",
    "category": "engineering",
    "subtopic": "Signal Processing & Communications",
    "instructor": "Prof. Brad Osgood",
    "institution": "Stanford University",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 30,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLB24BC7956EE040CD",
    "playlistId": "PLB24BC7956EE040CD",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Multivariable Calculus",
      "Linear Algebra",
      "Complex Numbers"
    ],
    "learningOutcomes": [
      "Master Fourier series, continuous Fourier transforms, and generalized tempered distributions",
      "Apply convolution, filtering, modulation, and the Nyquist-Shannon sampling theorem",
      "Connect discrete Fourier transforms (DFT/FFT) to linear systems and CT imaging"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Lecture 1 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "gZNm7L96pfY"
      },
      {
        "id": 2,
        "title": "Lecture 2 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "1rqJl7Rs6ps"
      },
      {
        "id": 3,
        "title": "Lecture 3 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "BjBb5IlrNsQ"
      },
      {
        "id": 4,
        "title": "Lecture 4 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "n5lBM7nn2eA"
      },
      {
        "id": 5,
        "title": "Lecture 5 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "X5qRpgfQld4"
      },
      {
        "id": 6,
        "title": "Lecture 6 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "4lcvROAtN_Q"
      },
      {
        "id": 7,
        "title": "Lecture 7 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "mdFETbe1n5Q"
      },
      {
        "id": 8,
        "title": "Lecture 8 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "wUT1huREHJM"
      },
      {
        "id": 9,
        "title": "Lecture 9 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "NrOR2qMVWOs"
      },
      {
        "id": 10,
        "title": "Lecture 10 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "LA4Uv6PMRTM"
      },
      {
        "id": 11,
        "title": "Lecture 11 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "FOxtFjYz6Tc"
      },
      {
        "id": 12,
        "title": "Lecture 12 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "MQ_qTG7dcJQ"
      },
      {
        "id": 13,
        "title": "Lecture 13 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "s99rd_tIozY"
      },
      {
        "id": 14,
        "title": "Lecture 14 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "47yUeygfj3g"
      },
      {
        "id": 15,
        "title": "Lecture 15 | The Fourier Transforms and its Applications",
        "duration": "50m",
        "topic": "Signal Processing & Communications",
        "youtubeId": "YueFuLSR_-Q"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 41,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-42-technology-entrepreneurship",
    "code": "ENG-42",
    "title": "Technology Entrepreneurship",
    "description": "Stanford technology venture engineering course covering opportunity recognition, customer discovery, minimum viable products, technical business models, intellectual property, team building, and venture financing.",
    "category": "engineering",
    "subtopic": "Engineering Systems & Visualization",
    "instructor": "Prof. Chuck Eesley",
    "institution": "Stanford University",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 16,
    "lectureCount": 15,
    "sourceUrl": "https://www.youtube.com/playlist?list=PLF6C0319C607DEDC1",
    "playlistId": "PLF6C0319C607DEDC1",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "No prerequisites required"
    ],
    "learningOutcomes": [
      "Validate technical product-market fit through structured customer discovery and prototyping",
      "Design scalable go-to-market strategies, unit economics, and IP moats for deep-tech ventures",
      "Evaluate venture capital financing, team dynamics, and entrepreneurial execution risks"
    ],
    "modules": [
      {
        "id": 1,
        "title": "1. Technology and Entrepreneurship Overview",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "MvPTVgGUsyc"
      },
      {
        "id": 2,
        "title": "2. Silicon Valley",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "dcNLIeBiUK0"
      },
      {
        "id": 3,
        "title": "3. Nine Key Frameworks for Entrepreneurship",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "Rf3xSqgpFHE"
      },
      {
        "id": 4,
        "title": "4. Business Model Testing, OAP Projects",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "iJtNvwpKyo4"
      },
      {
        "id": 5,
        "title": "5. The Founding Team",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "c52Y2ObjFms"
      },
      {
        "id": 6,
        "title": "7. Brainstorming",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "0B69rnynnCA"
      },
      {
        "id": 7,
        "title": "8. Technology Life Cycles and Diffusion",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "NKdbpWN3obw"
      },
      {
        "id": 8,
        "title": "9. Case Discussion and Business Models",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "h9EgMrDRZDg"
      },
      {
        "id": 9,
        "title": "10. Customer Development and Lean Startups",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "sBhtb6Hb_O4"
      },
      {
        "id": 10,
        "title": "11. Customer Development and the Business Model Canvas",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "VGqusTa0wCw"
      },
      {
        "id": 11,
        "title": "12. Why is Customer Development So Tough?",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "R_cwS4_x1k0"
      },
      {
        "id": 12,
        "title": "13. FlightCaster",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "2YcXaGfp8vk"
      },
      {
        "id": 13,
        "title": "14. Startup Genome",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "SNOzBZY41jU"
      },
      {
        "id": 14,
        "title": "15. Entrepreneurial Marketing",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "3TltbMyJ2xY"
      },
      {
        "id": 15,
        "title": "16. Entrepreneurial Sales and Marketing",
        "duration": "50m",
        "topic": "Engineering Systems & Visualization",
        "youtubeId": "x6-MJe-jnlA"
      }
    ],
    "year": 2013,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 42,
    "repoSource": "open-culture-engineering"
  },
  {
    "id": "oc-eng-43-lasers-and-fiberoptics",
    "code": "ENG-43",
    "title": "Understanding Lasers and Fiberoptics",
    "description": "MIT RES.6-005 intuitive, demonstration-rich course on optical physics and photonics: stimulated emission, optical resonators, Gaussian laser beams, single-mode and multimode optical fibers, dispersion, and optical communications.",
    "category": "engineering",
    "subtopic": "Electrical & Electronics",
    "instructor": "Prof. Shaoul Ezekiel",
    "institution": "MIT",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 12,
    "lectureCount": 5,
    "sourceUrl": "https://www.youtube.com/playlist?list=PL1II9o3t8Cy1lFVkqituJtgc018OGUnKo",
    "playlistId": "PL1II9o3t8Cy1lFVkqituJtgc018OGUnKo",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Introductory Physics (Optics & Waves)"
    ],
    "learningOutcomes": [
      "Explain population inversion, stimulated emission, and optical cavity modes in lasers",
      "Analyze total internal reflection, numerical aperture, and modal dispersion in optical fibers",
      "Apply laser interferometry, semiconductor diodes, and fiber links to modern engineering"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Laser Fundamentals I | MIT Understanding Lasers and Fiberoptics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "saVE7pMhaxk"
      },
      {
        "id": 2,
        "title": "Laser Fundamentals II | MIT Understanding Lasers and Fiberoptics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "urbZ8CTceu0"
      },
      {
        "id": 3,
        "title": "Laser Fundamentals III | MIT Understanding Lasers and Fiberoptics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "_qixt0NLc9I"
      },
      {
        "id": 4,
        "title": "Laser Fundamentals III (cont.) | MIT Understanding Lasers and Fiberoptics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "slNPMzQ4Nhw"
      },
      {
        "id": 5,
        "title": "Fiberoptics Fundamentals | MIT Understanding Lasers and Fiberoptics",
        "duration": "50m",
        "topic": "Electrical & Electronics",
        "youtubeId": "0DCrIAxEv_Y"
      }
    ],
    "year": 2012,
    "language": "English",
    "rating": 4.84,
    "viewsEstimate": "Open Culture · YouTube",
    "format": "Full Lecture Series",
    "repoOrder": 43,
    "repoSource": "open-culture-engineering"
  }
];
