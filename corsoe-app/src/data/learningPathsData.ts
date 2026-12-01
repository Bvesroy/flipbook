import { LearningPath } from '../types/index.ts';

export const LEARNING_PATHS_DATA: LearningPath[] = [
  {
    id: 'ai-deep-learning-mastery',
    title: 'Foundations of Modern AI & Deep Learning',
    description: 'A comprehensive, mathematically grounded progression from classical machine learning theory to modern computer vision and deep transformer sequence modeling.',
    level: 'Advanced',
    category: 'ai',
    totalHours: 109,
    courseIds: ['stanford-cs229-ml', 'stanford-cs231n-vision', 'stanford-cs224n-nlp'],
    highlights: [
      'Derive gradient descent, SVM margin bounds, and GLMs from first mathematical principles',
      'Construct deep convolutional vision architectures and backpropagate spatial gradients',
      'Master transformer self-attention, token embeddings, and modern language model alignment'
    ]
  },
  {
    id: 'core-computer-systems',
    title: 'High-Performance Computer Systems Architecture',
    description: 'Master the full systems stack from fundamental algorithms and C memory models to operating systems, disk-oriented database engines, and fault-tolerant distributed networks.',
    level: 'Advanced',
    category: 'cs',
    totalHours: 148,
    courseIds: ['harvard-cs50-intro', 'mit-6-006-algorithms', 'berkeley-cs162-os', 'cmu-15445-databases', 'mit-6-824-distributed'],
    highlights: [
      'Bridge hardware-software abstraction boundaries with low-level C memory control',
      'Implement multi-level page tables, CPU preemption, and concurrency synchronization',
      'Build lock-free B+ Tree indexes, buffer pool managers, and write-ahead transaction logs',
      'Deploy replicated state machines with Raft consensus and Byzantine resilience'
    ]
  },
  {
    id: 'theoretical-physics-quantum',
    title: 'Theoretical Physics & The Quantum Universe',
    description: 'Explore the universe through the analytical minds of Walter Lewin and Leonard Susskind: Newtonian mechanics, electromagnetism, Hilbert space quantum theory, and curved spacetime.',
    level: 'Advanced',
    category: 'physics',
    totalHours: 121,
    courseIds: ['mit-8-01-classical-mechanics', 'mit-8-02-electricity-magnetism', 'stanford-physics-quantum-susskind', 'stanford-physics-relativity-susskind'],
    highlights: [
      'Verify physical laws through experimental conservation of momentum and energy',
      'Synthesize Maxwell four equations demonstrating light as an electromagnetic wave',
      'Formulate quantum states as vectors in Hilbert space and derive Heisenberg uncertainty',
      'Calculate geodesic paths in Riemannian curved spacetime metrics around black holes'
    ]
  },
  {
    id: 'mathematics-foundations',
    title: 'Pure & Applied Mathematics Mastery',
    description: 'Rigorous mathematical machinery essential for theoretical sciences and algorithmic engineering: calculus, linear algebra, multivariable vector analysis, and abstract algebra.',
    level: 'Intermediate',
    category: 'math',
    totalHours: 155,
    courseIds: ['mit-18-01-calculus', 'mit-18-02-multivariable', 'mit-18-06-linear-algebra', 'harvard-math55-abstract-algebra'],
    highlights: [
      'Master differential analysis, Riemann partitions, and Taylor polynomial approximations',
      'Compute vector flux integrals, Stokes circulation, and Gauss divergence theorems',
      'Unify vector spaces, spectral decompositions, and Singular Value Decomposition (SVD)',
      'Traverse abstract group theory, Sylow theorems, ring ideals, and Galois field extensions'
    ]
  },
  {
    id: 'zero-to-ai-fast-track',
    title: 'Zero to AI: LLMs, RAG & Autonomous Agents (Canonical Track)',
    description: 'The premier hands-on curriculum from PavanMudigonda/zero-to-ai. Progress from foundational Python through tokenization, prompt engineering, vector search, RAG pipelines, and autonomous MCP agents.',
    level: 'Intermediate',
    category: 'ai',
    totalHours: 153,
    courseIds: [
      'zero-to-ai-01-python',
      'zero-to-ai-04-tokenization',
      'zero-to-ai-11-prompt-engineering',
      'zero-to-ai-05-embeddings',
      'zero-to-ai-07-vector-databases',
      'zero-to-ai-08-rag',
      'zero-to-ai-15-agents'
    ],
    highlights: [
      'Work through 950+ browser-executable notebooks with zero local installation',
      'Construct hybrid RAG retrieval with reciprocal rank fusion and cross-encoder rerankers',
      'Implement Model Context Protocol (MCP) clients and autonomous agentic workflows',
      'Deploy local small models on consumer hardware using llama.cpp and Apple MLX'
    ]
  },
  {
    id: 'zero-to-ai-production-stack',
    title: 'Production AI Systems: Fine-Tuning & High-Throughput Serving',
    description: 'Advanced systems track: build neural transformers from scratch, train domain adapters with QLoRA, align with DPO, and serve with vLLM PagedAttention and KV-cache optimizations.',
    level: 'Advanced',
    category: 'ai',
    totalHours: 184,
    courseIds: [
      'zero-to-ai-06-neural-networks',
      'zero-to-ai-12-finetuning',
      'zero-to-ai-13-multimodal',
      'zero-to-ai-16-eval-safety',
      'zero-to-ai-09-mlops',
      'zero-to-ai-30-inference-opt'
    ],
    highlights: [
      'Build a complete decoder-only Transformer from scratch in PyTorch',
      'Quantize weights with 4-bit NormalFloat and fine-tune via QLoRA on single GPUs',
      'Deploy continuous batching and PagedAttention inference endpoints with vLLM',
      'Automate LLM-as-a-judge CI regression testing and adversarial red-teaming'
    ]
  },
  {
    id: 'coding-interview-university-track',
    title: 'Coding Interview University: Software Engineering Mastery',
    description: 'John Washam canonical multi-month curriculum to prepare for technical interviews at Amazon, Google, Meta, and Microsoft. Big-O analysis, linear structures, trees, heaps, graphs, dynamic programming, and web-scale system design.',
    level: 'Advanced',
    category: 'cs',
    totalHours: 269,
    courseIds: [
      'ciu-01-algorithmic-complexity',
      'ciu-02-linear-data-structures',
      'ciu-03-hash-tables',
      'ciu-04-trees-binary-search',
      'ciu-05-heaps-priority-queues',
      'ciu-06-sorting-searching-divide-conquer',
      'ciu-07-graphs-traversal-shortest-path',
      'ciu-08-dynamic-programming',
      'ciu-09-system-design-scalability'
    ],
    highlights: [
      'Master fundamental asymptotic analysis and master theorem recurrences',
      'Implement dynamic arrays, linked lists, hash tables, and self-balancing trees from scratch',
      'Solve canonical shortest paths, topological orderings, and dynamic programming state transitions',
      'Design fault-tolerant distributed web architectures capable of handling millions of requests'
    ]
  },
  {
    id: 'ai-engineering-from-scratch-track',
    title: 'AI Engineering from Scratch: Models, MCP Tools & Autonomous Runtimes',
    description: 'Rohit G 542-lesson curriculum implementing AI systems from first principles. Math foundations, deep learning frameworks, Transformers, LLM pretraining, Model Context Protocol (MCP), and agent runtimes.',
    level: 'Advanced',
    category: 'ai',
    totalHours: 242,
    courseIds: [
      'aifs-01-math-foundations',
      'aifs-03-deep-learning-core',
      'aifs-07-transformers-deep-dive',
      'aifs-10-llms-from-scratch',
      'aifs-11-llm-engineering',
      'aifs-13-tools-and-mcp',
      'aifs-14-agent-engineering',
      'aifs-17-infrastructure-production'
    ],
    highlights: [
      'Build a scalar autograd engine, tensor class, and neural framework from pure Python',
      'Code scaled dot-product attention, RoPE positional encodings, and KV-cache acceleration',
      'Implement Model Context Protocol (MCP) clients/servers and security firewalls in Rust',
      'Construct the autonomous Agent Loop and debug execution traces with token attribution'
    ]
  },
  {
    id: 'calculus-sequence-track',
    title: 'Complete Calculus Sequence: Single Variable to Vector Analysis',
    description: 'The definitive 4-course visual and rigorous calculus sequence by Dr. Trefor Bazett (University of Victoria). From limits and single-variable integrals to multivariable surfaces, line integrals, Green, Stokes, and Divergence theorems — all playable in-app.',
    level: 'Intermediate',
    category: 'math',
    totalHours: 103,
    courseIds: [
      'bazett-calculus-1-limits-derivatives-integrals',
      'bazett-calculus-2-integrals-series-vectors',
      'bazett-calculus-3-multivariable-calculus',
      'bazett-calculus-4-vector-calculus'
    ],
    highlights: [
      'Build rigorous geometric intuition for limits, derivatives, related rates, and Riemann integrals',
      'Master advanced integration techniques, infinite series convergence tests, and Taylor series',
      'Navigate 3D surfaces, partial derivatives, gradients, and Lagrange multipliers',
      'Harmonize vector fields, line and surface flux integrals, Green, Stokes, and Gauss Divergence'
    ]
  },
  {
    id: 'ethical-hacking-zero-to-hero-track',
    title: 'Complete Ethical Hacking Masterclass: Go from Zero to Hero',
    description: 'End-to-end 17-module cybersecurity and penetration testing curriculum featuring 341 in-app streaming video lectures from Google Drive: Kali Linux labs, anonymity, OSINT, WiFi/network pentesting, buffer overflows, OWASP/SQLi, forensics, Python scripting, and Metasploit.',
    level: 'Intermediate',
    category: 'cybersecurity',
    totalHours: 76,
    courseIds: [
      'eh-01-lab-setup-kali-linux',
      'eh-02-anonymity-privacy-proxies',
      'eh-03-osint-reconnaissance',
      'eh-04-wireless-wired-network-hacking',
      'eh-05-network-vulnerability-scanning',
      'eh-06-dos-ddos-resilience',
      'eh-07-sniffing-mitm-session-hijacking',
      'eh-08-buffer-overflows-memory-exploitation',
      'eh-09-cryptography-password-security',
      'eh-10-web-application-security-owasp',
      'eh-11-malware-system-cloud-security',
      'eh-12-social-engineering-human-factors',
      'eh-13-website-pentesting-sqli-xss',
      'eh-14-mobile-security-keylogger-internals',
      'eh-15-nmap-wireshark-digital-forensics',
      'eh-16-bug-bounty-dark-net-blockchain',
      'eh-17-python-security-metasploit-mastery'
    ],
    highlights: [
      'Stream all 341 HD video lectures directly inside the Athenaeum web player',
      'Build complete Kali Linux, Metasploitable, Windows, macOS, and mobile security labs',
      'Master Nmap, Wireshark, Nessus, OWASP ZAP, Burp/SQLi, Python sockets, and Metasploit',
      'Cover defensive forensics, responsible bug bounty disclosure, and cloud/endpoint hardening'
    ]
  },
  {
    id: 'ethical-hacking-scratch-track',
    title: 'Learn Ethical Hacking From Scratch (zSecurity Complete Track)',
    description: 'Zaid Sabih (zSecurity) hands-on 6-part ethical hacking curriculum featuring 136 in-app streaming video lectures across 24 chapters: Kali lab setup, WiFi/WPA cracking, MITM & post-connection attacks, server/client exploitation, social engineering, and full website pentesting (SQLi, XSS, LFI/RFI, CSRF).',
    level: 'Introductory',
    category: 'cybersecurity',
    totalHours: 16,
    courseIds: [
      'ehs-01-lab-setup-linux-basics',
      'ehs-02-network-hacking-wireless-cracking',
      'ehs-03-post-connection-mitm-security',
      'ehs-04-gaining-access-server-client-side',
      'ehs-05-social-engineering-post-exploitation',
      'ehs-06-website-hacking-sqli-xss-pentesting'
    ],
    highlights: [
      'Stream all 136 HD lectures from Google Drive directly inside the Athenaeum web player',
      'Build a safe virtual hacking lab with Kali Linux, Metasploitable, and Windows target machines',
      'Practice pre-connection & post-connection network attacks, ARP spoofing, and Wireshark analysis',
      'Master social engineering payloads, post-exploitation pivoting, and OWASP web vulnerabilities'
    ]
  },
  {
    id: 'open-culture-engineering-track',
    title: 'Core University Engineering Curriculum (MIT, Stanford, Cornell & IIT)',
    description: 'Curated multi-disciplinary engineering progression from Open Culture covering electronics, signals & Fourier transforms, linear dynamical systems, convex optimization, fluid & rigid-body dynamics, and FPGA/microcontroller hardware design.',
    level: 'Intermediate',
    category: 'engineering',
    totalHours: 234,
    courseIds: [
      'oc-eng-03-basic-electronics',
      'oc-eng-14-signals-and-systems-iit',
      'oc-eng-41-fourier-transform-applications',
      'oc-eng-33-linear-dynamical-systems',
      'oc-eng-07-convex-optimization-1',
      'oc-eng-17-engineering-dynamics',
      'oc-eng-21-fluid-mechanics-iit',
      'oc-eng-35-microcontroller-design',
      'oc-eng-36-verilog-altera-fpga-soc'
    ],
    highlights: [
      'Watch MIT, Stanford, Cornell, and IIT engineering video lectures directly in-app',
      'Master signals, Fourier analysis, convex optimization, and feedback control systems',
      'Bridge mechanical dynamics and fluid mechanics with embedded microcontroller & FPGA design',
      'Explore all 43 Open Culture engineering courses under the Engineering discipline'
    ]
  },
  {
    id: 'open-culture-physics-track',
    title: 'Complete Physics Journey: Mechanics & Quantum to QFT & Cosmology',
    description: 'Flagship physics progression drawn from Open Culture featuring Ramamurti Shankar (Yale), Allan Adams & Barton Zweibach (MIT), Mehran Kardar (MIT), Scott Hughes (MIT), Alan Guth (MIT), Hong Liu (MIT), and Edward Witten (Princeton).',
    level: 'Advanced',
    category: 'physics',
    totalHours: 274,
    courseIds: [
      'oc-phy-17-fundamentals-of-physics-i-yale-phys-200',
      'oc-phy-18-fundamentals-of-physics-ii-yale-phys-201',
      'oc-phy-50-quantum-physics-i-mit-8-04-allan-adams',
      'oc-phy-52-quantum-physics-ii-mit-8-05',
      'oc-phy-67-statistical-mechanics-i-statistical-mechanic',
      'oc-phy-19-general-relativity-mit-8-962',
      'oc-phy-76-the-early-universe-mit-8-286',
      'oc-phy-60-relativistic-quantum-field-theory-i-mit-8-32',
      'oc-phy-83-topics-in-high-energy-physics-princeton-phy-'
    ],
    highlights: [
      'Stream full Yale, MIT, Stanford, and Princeton physics lecture series directly in-app',
      'Build rock-solid mastery across classical mechanics, E&M, quantum mechanics, and statistical physics',
      'Advance into General Relativity, inflationary cosmology, and Relativistic Quantum Field Theory',
      'Browse all 85 Open Culture physics courses across 9 specialized subtopics'
    ]
  },
  {
    id: 'open-culture-math-track',
    title: 'Complete University Mathematics: Calculus, Linear Algebra, Analysis & Probability',
    description: 'Flagship mathematics sequence drawn from Open Culture featuring David Jerison & Denis Auroux (MIT), Gilbert Strang (MIT), Arthur Mattuck (MIT), Tom Leighton (MIT), Joseph Blitzstein (Harvard), Francis Su (Harvey Mudd), and Michael Sipser (MIT).',
    level: 'Intermediate',
    category: 'math',
    totalHours: 248,
    courseIds: [
      'oc-math-46-single-variable-calculus-mit-18-01-david-jer',
      'oc-math-39-multivariable-calculus-mit-18-02-denis-aurou',
      'oc-math-28-linear-algebra-mit-18-06-open-culture-editio',
      'oc-math-18-differential-equations-mit-18-03',
      'oc-math-36-mathematics-for-computer-science-mit-6-042j-',
      'oc-math-51-statistics-110-introduction-to-probability-h',
      'oc-math-43-real-analysis-harvey-mudd',
      'oc-math-54-theory-of-computation-mit-18-404j'
    ],
    highlights: [
      'Watch MIT, Harvard, Harvey Mudd, and UNSW mathematics lecture playlists directly in-app',
      'Master single & multivariable calculus, linear algebra, and ordinary differential equations',
      'Advance into proof-based Real Analysis, Stat 110 Probability, and Theory of Computation',
      'Browse all 56 Open Culture mathematics courses across 9 specialized subtopics'
    ]
  },
  {
    id: 'open-culture-astronomy-track',
    title: 'Astronomy & Cosmic Frontiers: Planets, Black Holes & Astrobiology',
    description: 'Explore planetary science, exoplanets, black holes, cosmology, and the search for life across the universe with Carl Sagan (Royal Institution), Charles Bailyn (Yale), Edmund Bertschinger (MIT), James Bullock (UC Irvine), and Lynn Rothschild (Stanford).',
    level: 'Introductory',
    category: 'physics',
    totalHours: 106,
    courseIds: [
      'oc-astro-16-the-planets-royal-institution-christmas-lect',
      'oc-astro-04-frontiers-and-controversies-in-astrophysics-',
      'oc-astro-01-astrobiology-and-space-exploration',
      'oc-astro-05-hunting-for-life-in-the-universe',
      'oc-astro-02-exploring-black-holes-general-relativity-ast',
      'oc-astro-07-introduction-to-cosmology-uc-irvine'
    ],
    highlights: [
      'Watch Yale, MIT, Stanford, and UC Irvine astronomy lectures directly inside the app',
      'Explore solar system formation, exoplanet habitability, and astrobiology biosignatures',
      'Investigate relativistic black holes, dark energy, and modern observational cosmology',
      'Discover all 16 Open Culture astronomy courses under Physics & Astronomy'
    ]
  },
  {
    id: 'open-culture-cs-track',
    title: 'Open Culture Computer Science Core: Algorithms, Systems, Security & AI',
    description: 'Flagship university CS sequence from Open Culture covering Python programming, data structures & algorithms, computer architecture, networks, systems security, parallel computing, and machine learning.',
    level: 'Intermediate',
    category: 'cs',
    totalHours: 230,
    courseIds: [
      'oc-cs-081-introduction-to-computer-science-and-program',
      'oc-cs-047-data-structures-and-algorithms',
      'oc-cs-078-introduction-to-algorithms',
      'oc-cs-003-advanced-data-structures',
      'oc-cs-030-computer-architecture',
      'oc-cs-035-computer-networks',
      'oc-cs-038-computer-systems-security',
      'oc-cs-138-parallel-computing',
      'oc-cs-014-artificial-intelligence-machine-learning-cs2'
    ],
    highlights: [
      'Stream MIT, Stanford, UNSW, and IIT computer science lecture series directly in-app',
      'Master algorithms, advanced data structures, architecture, networks, and systems security',
      'Scale into parallel computing and Stanford CS229 machine learning',
      'Browse all 187 Open Culture CS courses across 9 technical subtopics'
    ]
  },
  {
    id: 'open-culture-biology-track',
    title: 'Modern Biology, Genetics, Neuroscience & Biomedical Science',
    description: 'Comprehensive life sciences progression from Open Culture featuring Eric Lander (MIT), Kevin Ahern (Oregon State), Stephen Stearns (Yale), Marian Diamond (UC Berkeley), Robert Sapolsky (Stanford), Nancy Kanwisher (MIT), W. Mark Saltzman (Yale), and MIT Systems Biology.',
    level: 'Intermediate',
    category: 'chemistry',
    totalHours: 248,
    courseIds: [
      'oc-bio-19-fundamentals-of-biology-mit-7-01sc',
      'oc-bio-32-introduction-to-biochemistry-oregon-state-bb',
      'oc-bio-14-evolution-ecology-and-behavior-yale-eeb-122',
      'oc-bio-22-general-human-anatomy-uc-berkeley-ib-131',
      'oc-bio-31-human-behavioral-biology-stanford-bio-150',
      'oc-bio-45-the-human-brain-mit-9-13',
      'oc-bio-18-frontiers-in-biomedical-engineering-yale-ben',
      'oc-bio-16-foundations-of-computational-and-systems-bio'
    ],
    highlights: [
      'Stream MIT, Stanford, Yale, UC Berkeley, and Oregon State biology lectures directly in-app',
      'Build foundations across molecular biology, biochemistry, evolution, and human anatomy',
      'Explore Robert Sapolsky behavioral biology, Nancy Kanwisher neuroscience, and systems genomics',
      'Browse all 51 Open Culture biology courses under Chemistry & Biology'
    ]
  }
];
