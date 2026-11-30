'use strict';

/** All 63 canonical courses ported from Corsoe. */
const COURSES_DATA = [
  {
    "id": "harvard-cs50-intro",
    "code": "Harvard CS50",
    "title": "CS50: Introduction to Computer Science",
    "description": "An intellectual enterprise in computer science and the art of programming. Teaches students how to think algorithmically and solve problems efficiently using C, Python, SQL, and web technologies.",
    "category": "cs",
    "subtopic": "Foundations of Computing",
    "instructor": "Prof. David J. Malan",
    "institution": "Harvard University",
    "platform": "Harvard University",
    "difficulty": "Introductory",
    "durationHours": 40,
    "lectureCount": 11,
    "sourceUrl": "https://cs50.harvard.edu/x/",
    "thumbnailPattern": "os-kernel",
    "prerequisites": [
      "No prior programming experience required"
    ],
    "learningOutcomes": [
      "Grasp fundamental computing abstractions: memory management, pointers, and call stacks",
      "Write clean, memory-safe programs in C and transition seamlessly to high-level Python",
      "Design relational schemas, write complex SQL queries, and manage relational integrity",
      "Build full-stack database-backed web applications with modern client-server architecture"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Computational Thinking, Scratch, and Binary Representation",
        "duration": "124m",
        "topic": "Foundations"
      },
      {
        "id": 2,
        "title": "C Syntax, Compilers, Types, and Conditional Branching",
        "duration": "135m",
        "topic": "C Basics"
      },
      {
        "id": 3,
        "title": "Arrays, Strings, Command-Line Arguments, and Cryptography",
        "duration": "138m",
        "topic": "Data Types"
      },
      {
        "id": 4,
        "title": "Algorithms: Linear Search, Binary Search, Bubble Sort, Merge Sort",
        "duration": "130m",
        "topic": "Algorithms"
      },
      {
        "id": 5,
        "title": "Memory, Pointers, Dynamic Allocation, and Valgrind",
        "duration": "142m",
        "topic": "Low-Level Memory"
      },
      {
        "id": 6,
        "title": "Data Structures: Linked Lists, Trees, Hash Tables, and Tries",
        "duration": "145m",
        "topic": "Data Structures"
      },
      {
        "id": 7,
        "title": "Python: Object-Oriented Syntax, Modules, and PyPI",
        "duration": "128m",
        "topic": "Python"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "14.2M views",
    "format": "Complete Courseware",
    "repoOrder": 1,
    "repoSource": "cs-video-courses"
  },
  {
    "id": "berkeley-cs61a-sicp",
    "code": "UC Berkeley CS61A",
    "title": "Structure and Interpretation of Computer Programs",
    "description": "Mastery of abstraction, composition, functional programming, interpreters, and programming language paradigms. Explores recursion, higher-order functions, and metacircular evaluators.",
    "category": "cs",
    "subtopic": "Programming Languages & Paradigm",
    "instructor": "Prof. John DeNero",
    "institution": "UC Berkeley",
    "platform": "UC Berkeley",
    "difficulty": "Introductory",
    "durationHours": 44,
    "lectureCount": 38,
    "sourceUrl": "https://cs61a.org/",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "High school algebra and problem solving enthusiasm"
    ],
    "learningOutcomes": [
      "Master functional programming paradigms, higher-order functions, and lexical closures",
      "Implement recursive data processing, tree recursion, and memoization optimizations",
      "Understand interpreter design by constructing a Scheme language interpreter in Python",
      "Explore object-oriented patterns, dispatch dictionaries, and declarative SQL modeling"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Welcome to CS61A: Functions and Expressions",
        "duration": "50m",
        "topic": "Primitives"
      },
      {
        "id": 2,
        "title": "Control Flow, Boolean Logic, and Environments",
        "duration": "52m",
        "topic": "Control"
      },
      {
        "id": 3,
        "title": "Higher-Order Functions and Lambda Abstractions",
        "duration": "54m",
        "topic": "Higher Order"
      },
      {
        "id": 4,
        "title": "Environment Diagrams and Lexical Scoping Rules",
        "duration": "51m",
        "topic": "Scoping"
      },
      {
        "id": 5,
        "title": "Recursive Functions, Base Cases, and Induction",
        "duration": "53m",
        "topic": "Recursion"
      },
      {
        "id": 6,
        "title": "Tree Recursion and Combinatorial Search Patterns",
        "duration": "55m",
        "topic": "Recursion"
      },
      {
        "id": 7,
        "title": "Containers, Lists, Slicing, and Sequence Comprehension",
        "duration": "49m",
        "topic": "Sequences"
      }
    ],
    "year": 2023,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "3.6M views",
    "format": "Complete Courseware",
    "repoOrder": 2,
    "repoSource": "cs-video-courses"
  },
  {
    "id": "mit-6-006-algorithms",
    "code": "MIT 6.006",
    "title": "Introduction to Algorithms",
    "description": "Mathematical foundations of algorithms and data structures. Covers computational complexity, balanced search trees, hashing, shortest paths, dynamic programming, and amortized analysis.",
    "category": "cs",
    "subtopic": "Algorithms & Data Structures",
    "instructor": "Prof. Erik Demaine & Prof. Srini Devadas",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Intermediate",
    "durationHours": 36,
    "lectureCount": 24,
    "sourceUrl": "https://ocw.mit.edu/courses/6-006-introduction-to-algorithms-fall-2011/",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Python Programming",
      "Discrete Mathematics (MIT 6.042J)",
      "Basic Proof Techniques"
    ],
    "learningOutcomes": [
      "Master asymptotic complexity and algorithmic runtime bounds (Big-O, Omega, Theta)",
      "Implement balanced binary search trees, hash tables with chaining, and open addressing",
      "Design efficient graph algorithms including BFS, DFS, Dijkstra, Bellman-Ford, and DAG shortest paths",
      "Formulate and solve dynamic programming recurrences for sequence alignment and knapsack variants"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Algorithmic Thinking & Peak Finding",
        "duration": "51m",
        "topic": "Complexity"
      },
      {
        "id": 2,
        "title": "Models of Computation & Python Cost Model",
        "duration": "50m",
        "topic": "Complexity"
      },
      {
        "id": 3,
        "title": "Insertion Sort & Merge Sort Analysis",
        "duration": "52m",
        "topic": "Sorting"
      },
      {
        "id": 4,
        "title": "Heaps and Heap Sort",
        "duration": "49m",
        "topic": "Heaps"
      },
      {
        "id": 5,
        "title": "Binary Search Trees & BST Sort",
        "duration": "53m",
        "topic": "Trees"
      },
      {
        "id": 6,
        "title": "AVL Trees & Balanced Search Invariants",
        "duration": "50m",
        "topic": "Trees"
      },
      {
        "id": 7,
        "title": "Hashing with Chaining & Hash Functions",
        "duration": "52m",
        "topic": "Hashing"
      },
      {
        "id": 8,
        "title": "Open Addressing & Cryptographic Hashing",
        "duration": "51m",
        "topic": "Hashing"
      },
      {
        "id": 9,
        "title": "Breadth-First Search & Shortest Paths",
        "duration": "48m",
        "topic": "Graphs"
      },
      {
        "id": 10,
        "title": "Depth-First Search & Topological Sorting",
        "duration": "52m",
        "topic": "Graphs"
      },
      {
        "id": 11,
        "title": "Dijkstras Algorithm & Priority Queues",
        "duration": "53m",
        "topic": "Shortest Paths"
      },
      {
        "id": 12,
        "title": "Bellman-Ford & Negative Weight Cycles",
        "duration": "50m",
        "topic": "Shortest Paths"
      },
      {
        "id": 13,
        "title": "Dynamic Programming: Fibonacci & Shortest Paths",
        "duration": "54m",
        "topic": "Dynamic Programming"
      },
      {
        "id": 14,
        "title": "Dynamic Programming: Text Justification & Knapsack",
        "duration": "52m",
        "topic": "Dynamic Programming"
      }
    ],
    "year": 2021,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "3.2M views",
    "format": "Full Lecture Series",
    "repoOrder": 3,
    "repoSource": "cs-video-courses"
  },
  {
    "id": "berkeley-cs162-os",
    "code": "UC Berkeley CS162",
    "title": "Operating Systems and Systems Programming",
    "description": "Fundamental principles of computer operating systems: virtual memory management, hardware interrupts, process scheduling, synchronization primitives, file systems, and networked I/O.",
    "category": "cs",
    "subtopic": "Operating Systems",
    "instructor": "Prof. Anthony D. Joseph",
    "institution": "UC Berkeley",
    "platform": "UC Berkeley",
    "difficulty": "Advanced",
    "durationHours": 42,
    "lectureCount": 28,
    "sourceUrl": "https://cs162.org/",
    "thumbnailPattern": "os-kernel",
    "prerequisites": [
      "Computer Architecture (CS61C)",
      "C Systems Programming"
    ],
    "learningOutcomes": [
      "Master CPU virtualization: context switches, process control blocks, and preemptive schedulers",
      "Design deadlock-free synchronization using mutexes, condition variables, and semaphores",
      "Implement multi-level page tables, translation lookaside buffers (TLB), and demand paging",
      "Understand crash-consistent journaling file systems (ext4, FFS) and socket pipelines"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Operating Systems Overview: Virtualization and Protection",
        "duration": "78m",
        "topic": "Foundations"
      },
      {
        "id": 2,
        "title": "Processes, Threads, and Hardware Dual-Mode Execution",
        "duration": "80m",
        "topic": "Virtualization"
      },
      {
        "id": 3,
        "title": "Synchronization: Race Conditions, Locks, and Dekker Algorithm",
        "duration": "82m",
        "topic": "Concurrency"
      },
      {
        "id": 4,
        "title": "Semaphores, Monitors, and Classical Concurrency Dilemmas",
        "duration": "84m",
        "topic": "Concurrency"
      },
      {
        "id": 5,
        "title": "Deadlock: Coffman Conditions, Banker Algorithm, and Prevention",
        "duration": "79m",
        "topic": "Deadlock"
      },
      {
        "id": 6,
        "title": "CPU Scheduling: Round Robin, Multi-Level Feedback Queues",
        "duration": "81m",
        "topic": "Scheduling"
      }
    ],
    "year": 2022,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "1.4M views",
    "format": "Full Lecture Series",
    "repoOrder": 4,
    "repoSource": "cs-video-courses"
  },
  {
    "id": "cmu-15445-databases",
    "code": "CMU 15-445/645",
    "title": "Database Systems",
    "description": "Design and implementation of database management systems. Covers disk-oriented storage managers, buffer pool policies, B+ Tree indexing, query execution engines, and ACID concurrency protocols.",
    "category": "cs",
    "subtopic": "Database Systems",
    "instructor": "Prof. Andy Pavlo",
    "institution": "Carnegie Mellon",
    "platform": "Carnegie Mellon",
    "difficulty": "Advanced",
    "durationHours": 38,
    "lectureCount": 22,
    "sourceUrl": "https://15445.courses.cs.cmu.edu/",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "Proficiency in C++17/C++20",
      "Computer Systems (CS:APP / CMU 15-213)"
    ],
    "learningOutcomes": [
      "Build a multithreaded disk storage manager with slotted pages and custom buffer pool managers",
      "Implement lock-free or latched B+ Trees with page splitting and coalescing invariants",
      "Develop Volcano-style pipelined query execution engines with hash joins and sorting operators",
      "Enforce serializability using Two-Phase Locking (2PL), MVCC, and write-ahead logging (ARIES)"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Course Overview & Relational Algebra Mechanics",
        "duration": "82m",
        "topic": "Relational Model"
      },
      {
        "id": 2,
        "title": "Storage Architecture: Disk-Oriented Engine Layouts",
        "duration": "80m",
        "topic": "Storage"
      },
      {
        "id": 3,
        "title": "Database Buffer Pools, LRU-K Eviction, and Clock Cache",
        "duration": "85m",
        "topic": "Buffer Pool"
      },
      {
        "id": 4,
        "title": "Hash Tables: Extendible Hashing & Linear Hashing",
        "duration": "78m",
        "topic": "Indexing"
      },
      {
        "id": 5,
        "title": "Tree Indexes: B+ Tree Insertion, Deletion, and Node Splitting",
        "duration": "86m",
        "topic": "Indexing"
      },
      {
        "id": 6,
        "title": "Multi-Threaded Index Concurrency & Latch Crabbing",
        "duration": "84m",
        "topic": "Concurrency"
      },
      {
        "id": 7,
        "title": "Sorting Algorithms & Two-Way External Merge Sort",
        "duration": "79m",
        "topic": "Query Execution"
      },
      {
        "id": 8,
        "title": "Join Algorithms: Nested Loop, Sort-Merge, and Grace Hash Join",
        "duration": "85m",
        "topic": "Query Execution"
      }
    ],
    "year": 2023,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "1.8M views",
    "format": "Full Lecture Series",
    "repoOrder": 5,
    "repoSource": "cs-video-courses"
  },
  {
    "id": "mit-6-824-distributed",
    "code": "MIT 6.824",
    "title": "Distributed Systems",
    "description": "Principles and abstractions for building fault-tolerant, scalable, and strongly consistent distributed systems. Focuses on consensus algorithms (Raft, Paxos), MapReduce, Spanner, and cache coherence.",
    "category": "cs",
    "subtopic": "Distributed Systems",
    "instructor": "Prof. Robert Morris",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Advanced",
    "durationHours": 32,
    "lectureCount": 20,
    "sourceUrl": "https://pdos.csail.mit.edu/6.824/",
    "thumbnailPattern": "distributed-nodes",
    "prerequisites": [
      "Operating Systems (MIT 6.004/6.S081)",
      "Go Programming Proficiency",
      "Computer Networking"
    ],
    "learningOutcomes": [
      "Understand the CAP theorem, linearizability vs sequential consistency, and state machine replication",
      "Implement the complete Raft consensus algorithm with leader election and log compaction in Go",
      "Analyze real-world industrial architectures: Google MapReduce, GFS, Bigtable, and Spanner",
      "Address network partitions, split-brain conditions, Byzantine faults, and two-phase commits"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction: Scalability, Fault Tolerance, and Consistency",
        "duration": "75m",
        "topic": "Architecture"
      },
      {
        "id": 2,
        "title": "RPC and Threads in Go: Concurrent Programming Models",
        "duration": "78m",
        "topic": "Concurrency"
      },
      {
        "id": 3,
        "title": "GFS: The Google File System Architecture & Master Failure",
        "duration": "76m",
        "topic": "Storage"
      },
      {
        "id": 4,
        "title": "Primary-Backup Replication & Virtual Machine Logging",
        "duration": "80m",
        "topic": "Replication"
      },
      {
        "id": 5,
        "title": "Consensus with Raft: Leader Election and Heartbeats",
        "duration": "82m",
        "topic": "Consensus"
      },
      {
        "id": 6,
        "title": "Raft Log Replication, Safety Invariants, and Client Semantics",
        "duration": "84m",
        "topic": "Consensus"
      },
      {
        "id": 7,
        "title": "Raft Log Compaction, Snapshots, and Linearizable Semantics",
        "duration": "79m",
        "topic": "Consensus"
      }
    ],
    "year": 2022,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "2.1M views",
    "format": "Full Lecture Series",
    "repoOrder": 6,
    "repoSource": "cs-video-courses"
  },
  {
    "id": "stanford-cs229-ml",
    "code": "Stanford CS229",
    "title": "Machine Learning",
    "description": "Comprehensive foundational treatment of machine learning, supervised learning (parametric/non-parametric), unsupervised learning (clustering, dimensionality reduction), and reinforcement learning.",
    "category": "ai",
    "subtopic": "Machine Learning",
    "instructor": "Prof. Andrew Ng",
    "institution": "Stanford University",
    "platform": "Stanford Online",
    "difficulty": "Advanced",
    "durationHours": 42,
    "lectureCount": 20,
    "sourceUrl": "https://cs229.stanford.edu/",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "Linear Algebra (Math 51 / MIT 18.06)",
      "Multivariable Calculus",
      "Basic Probability"
    ],
    "learningOutcomes": [
      "Derive closed-form normal equations and batch gradient descent for linear regression",
      "Understand maximum likelihood estimation, logistic regression, and generalized linear models",
      "Analyze support vector machines, Karush-Kuhn-Tucker (KKT) duality conditions, and kernel tricks",
      "Implement EM algorithms for Gaussian mixture models and understand Markov Decision Processes"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction, Linear Regression, and Gradient Descent",
        "duration": "75m",
        "topic": "Supervised Learning"
      },
      {
        "id": 2,
        "title": "Normal Equations, LMS Algorithm, and Locally Weighted Regression",
        "duration": "78m",
        "topic": "Supervised Learning"
      },
      {
        "id": 3,
        "title": "Logistic Regression and Newton-Raphson Optimization",
        "duration": "74m",
        "topic": "Classification"
      },
      {
        "id": 4,
        "title": "Exponential Family and Generalized Linear Models (GLMs)",
        "duration": "76m",
        "topic": "Classification"
      },
      {
        "id": 5,
        "title": "Generative Learning Algorithms & Gaussian Discriminant Analysis",
        "duration": "77m",
        "topic": "Generative Models"
      },
      {
        "id": 6,
        "title": "Support Vector Machines & Optimal Margin Classifiers",
        "duration": "79m",
        "topic": "SVMs"
      },
      {
        "id": 7,
        "title": "Kernel Methods, Mercer Theorem, and Soft-Margin SVMs",
        "duration": "76m",
        "topic": "SVMs"
      },
      {
        "id": 8,
        "title": "Learning Theory: Bias/Variance, Shattering, and VC Dimension",
        "duration": "80m",
        "topic": "Theory"
      },
      {
        "id": 9,
        "title": "Regularization, Feature Selection, and Model Diagnostics",
        "duration": "75m",
        "topic": "Evaluation"
      },
      {
        "id": 10,
        "title": "K-Means Clustering and Mixture of Gaussians",
        "duration": "78m",
        "topic": "Unsupervised"
      }
    ],
    "year": 2022,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "8.4M views",
    "format": "Full Lecture Series",
    "repoOrder": 7,
    "repoSource": "cs-video-courses"
  },
  {
    "id": "stanford-cs231n-vision",
    "code": "Stanford CS231n",
    "title": "Deep Learning for Computer Vision",
    "description": "Deep dive into neural network architectures for visual recognition, spatial convolutions, backpropagation dynamics, object detection, and generative vision models.",
    "category": "ai",
    "subtopic": "Computer Vision",
    "instructor": "Prof. Fei-Fei Li, Justin Johnson & Serena Yeung",
    "institution": "Stanford University",
    "platform": "Stanford Online",
    "difficulty": "Advanced",
    "durationHours": 32,
    "lectureCount": 16,
    "sourceUrl": "http://cs231n.stanford.edu/",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "Python / NumPy proficiency",
      "Calculus & Matrix derivatives",
      "CS229 or ML equivalent"
    ],
    "learningOutcomes": [
      "Build convolutional networks from raw tensor primitives and backpropagate gradients",
      "Optimize training with AdamW, batch normalization, residual connections, and learning rate schedules",
      "Understand spatial pyramid pooling, region proposal networks (Faster R-CNN), and semantic segmentation",
      "Analyze generative adversarial networks (GANs) and variational autoencoders (VAEs)"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Computer Vision Overview & Historical Context",
        "duration": "72m",
        "topic": "Foundations"
      },
      {
        "id": 2,
        "title": "Image Classification: k-Nearest Neighbors and Linear Classifiers",
        "duration": "75m",
        "topic": "Classifiers"
      },
      {
        "id": 3,
        "title": "Loss Functions and Optimization: Softmax and SGD",
        "duration": "77m",
        "topic": "Optimization"
      },
      {
        "id": 4,
        "title": "Introduction to Neural Networks & Computational Graphs",
        "duration": "74m",
        "topic": "Backprop"
      },
      {
        "id": 5,
        "title": "Convolutional Neural Networks: Filters, Strides, and Pooling",
        "duration": "79m",
        "topic": "Architectures"
      },
      {
        "id": 6,
        "title": "Hardware, PyTorch vs TensorFlow, and Batch Norm",
        "duration": "76m",
        "topic": "Training Dynamics"
      },
      {
        "id": 7,
        "title": "Spatial Architectures: AlexNet, VGG, GoogLeNet, ResNet",
        "duration": "81m",
        "topic": "Architectures"
      }
    ],
    "year": 2023,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "4.1M views",
    "format": "Full Lecture Series",
    "repoOrder": 8,
    "repoSource": "cs-video-courses"
  },
  {
    "id": "stanford-cs224n-nlp",
    "code": "Stanford CS224N",
    "title": "Natural Language Processing with Deep Learning",
    "description": "Modern NLP foundations spanning word vectors, sequence-to-sequence models with attention, Transformer architectures, pretraining paradigms (BERT, GPT), and LLM alignment.",
    "category": "ai",
    "subtopic": "Natural Language Processing",
    "instructor": "Prof. Christopher Manning",
    "institution": "Stanford University",
    "platform": "Stanford Online",
    "difficulty": "Advanced",
    "durationHours": 35,
    "lectureCount": 18,
    "sourceUrl": "https://web.stanford.edu/class/cs224n/",
    "thumbnailPattern": "nlp-transformer",
    "prerequisites": [
      "Linear Algebra",
      "Probability & Statistics",
      "Deep Learning Basics"
    ],
    "learningOutcomes": [
      "Formulate distributed word representations with Word2Vec (Skip-gram, CBOW) and GloVe",
      "Understand recurrence relations, LSTM gating mechanisms, and vanishing gradient phenomena",
      "Deconstruct the Transformer self-attention mechanism, multi-head projections, and positional encodings",
      "Explore instruction tuning, RLHF, and parameter-efficient fine-tuning (LoRA)"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction and Word Vectors: Word2Vec Derivation",
        "duration": "78m",
        "topic": "Word Embeddings"
      },
      {
        "id": 2,
        "title": "Neural Classifiers and Language Models",
        "duration": "74m",
        "topic": "Language Modeling"
      },
      {
        "id": 3,
        "title": "Backpropagation and Neural Network Training Dynamics",
        "duration": "76m",
        "topic": "Optimization"
      },
      {
        "id": 4,
        "title": "Syntactic Structure and Dependency Parsing",
        "duration": "75m",
        "topic": "Parsing"
      },
      {
        "id": 5,
        "title": "Recurrent Neural Networks and Language Modeling",
        "duration": "77m",
        "topic": "RNNs"
      },
      {
        "id": 6,
        "title": "Machine Translation, Sequence-to-Sequence, and Attention",
        "duration": "80m",
        "topic": "Attention"
      },
      {
        "id": 7,
        "title": "The Transformer Architecture and Self-Attention Mechanics",
        "duration": "82m",
        "topic": "Transformers"
      }
    ],
    "year": 2023,
    "language": "English",
    "rating": 4.94,
    "viewsEstimate": "2.9M views",
    "format": "Full Lecture Series",
    "repoOrder": 9,
    "repoSource": "cs-video-courses"
  },
  {
    "id": "stanford-cs223a-robotics",
    "code": "Stanford CS223A",
    "title": "Introduction to Robotics",
    "description": "Kinematics, dynamics, and control of robotic manipulators. Covers homogeneous transformation matrices, forward/inverse kinematics, Jacobian velocity transformations, trajectory generation, and force control.",
    "category": "robotics",
    "subtopic": "Robotics & Control",
    "instructor": "Prof. Oussama Khatib",
    "institution": "Stanford University",
    "platform": "Stanford Online",
    "difficulty": "Advanced",
    "durationHours": 30,
    "lectureCount": 16,
    "sourceUrl": "https://see.stanford.edu/Course/CS223A",
    "thumbnailPattern": "robotics-kinetics",
    "prerequisites": [
      "Linear Algebra (matrices, transformations)",
      "Vector Mechanics"
    ],
    "learningOutcomes": [
      "Model spatial positions and orientations using Denavit-Hartenberg (DH) parameter conventions",
      "Solve analytical and numerical inverse kinematics for multi-joint serial manipulators",
      "Compute manipulator Jacobians for velocity mapping, singular configurations, and manipulability ellipsoids",
      "Implement operational space control and impedance control for compliant physical interaction"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Spatial Descriptions and Rigid Body Transformations",
        "duration": "75m",
        "topic": "Kinematics"
      },
      {
        "id": 2,
        "title": "Rotational Matrices, Euler Angles, and Unit Quaternions",
        "duration": "74m",
        "topic": "Kinematics"
      },
      {
        "id": 3,
        "title": "Denavit-Hartenberg Forward Kinematic Parameter Formulation",
        "duration": "77m",
        "topic": "Kinematics"
      },
      {
        "id": 4,
        "title": "Inverse Kinematics: Analytical Geometric Solutions",
        "duration": "76m",
        "topic": "Inverse Kinematics"
      },
      {
        "id": 5,
        "title": "Jacobians: Velocities, Static Forces, and Singularity Avoidance",
        "duration": "79m",
        "topic": "Jacobians"
      },
      {
        "id": 6,
        "title": "Manipulator Dynamics: Euler-Lagrange Formulation",
        "duration": "82m",
        "topic": "Dynamics"
      }
    ],
    "year": 2022,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "1.9M views",
    "format": "Full Lecture Series",
    "repoOrder": 10,
    "repoSource": "cs-video-courses"
  },
  {
    "id": "mit-18-01-calculus",
    "code": "MIT 18.01",
    "title": "Single Variable Calculus",
    "description": "Rigorous introduction to differential and integral calculus of functions of one variable. Explores derivatives, geometric applications, the Fundamental Theorem of Calculus, and Taylor expansions.",
    "category": "calculus",
    "subtopic": "Calculus I: Single Variable",
    "instructor": "Prof. David Jerison",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Introductory",
    "durationHours": 38,
    "lectureCount": 35,
    "sourceUrl": "https://ocw.mit.edu/courses/18-01-single-variable-calculus-fall-2006/",
    "playlistId": "PL590FCC2903AD3D76",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Trigonometry",
      "High school algebra"
    ],
    "learningOutcomes": [
      "Calculate instantaneous rates of change, tangent slopes, and higher-order derivatives",
      "Apply optimization techniques, curve sketching with inflection points, and Mean Value Theorem",
      "Evaluate definite and indefinite integrals through substitution, parts, and partial fractions",
      "Determine series convergence and derive Taylor and Maclaurin polynomials with remainder terms"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Derivatives, Slope, Velocity, and Rate of Change",
        "duration": "48m",
        "topic": "Derivatives"
      },
      {
        "id": 2,
        "title": "Limits, Continuity, and Trigonometric Derivatives",
        "duration": "50m",
        "topic": "Limits"
      },
      {
        "id": 3,
        "title": "Chain Rule, Higher Derivatives, and Implicit Differentiation",
        "duration": "49m",
        "topic": "Differentiation"
      },
      {
        "id": 4,
        "title": "Exponential and Logarithmic Derivatives & Hyperbolic Functions",
        "duration": "47m",
        "topic": "Differentiation"
      },
      {
        "id": 5,
        "title": "Linear Approximations and Newton-Raphson Root Finding",
        "duration": "51m",
        "topic": "Approximations"
      },
      {
        "id": 6,
        "title": "Curve Sketching, Asymptotes, and Optimization Extrema",
        "duration": "53m",
        "topic": "Optimization"
      },
      {
        "id": 7,
        "title": "The Definite Integral and Riemann Sum Partitions",
        "duration": "49m",
        "topic": "Integration"
      }
    ],
    "year": 2021,
    "language": "English",
    "rating": 4.92,
    "viewsEstimate": "5.8M views",
    "format": "Full Lecture Series",
    "repoOrder": 11,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "mit-18-02-multivariable",
    "code": "MIT 18.02",
    "title": "Multivariable Calculus",
    "description": "Calculus of functions of several variables. Vectors and matrices, partial derivatives, directional derivatives, double and triple integrals, Green theorem, Stokes theorem, and divergence theorem.",
    "category": "calculus",
    "subtopic": "Calculus III: Multivariable",
    "instructor": "Prof. Denis Auroux",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Intermediate",
    "durationHours": 36,
    "lectureCount": 35,
    "sourceUrl": "https://ocw.mit.edu/courses/18-02-multivariable-calculus-fall-2007/",
    "playlistId": "PL4C4C8A7D06567F38",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Single Variable Calculus (MIT 18.01)"
    ],
    "learningOutcomes": [
      "Compute partial derivatives, gradient vectors, and tangent hyperplanes in multi-dimensional space",
      "Solve constrained optimization problems using Lagrange Multiplier methods",
      "Evaluate multiple integrals in Cartesian, Polar, Cylindrical, and Spherical coordinate systems",
      "Prove and apply vector calculus integral theorems: Green, Stokes, and Gauss Divergence"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Dot Product, Cross Product, and Determinants in 3-Space",
        "duration": "48m",
        "topic": "Vectors"
      },
      {
        "id": 2,
        "title": "Planes, Distance Formulas, and Linear Vector Equations",
        "duration": "46m",
        "topic": "Geometry"
      },
      {
        "id": 3,
        "title": "Parametric Equations, Velocity, and Acceleration Vectors",
        "duration": "50m",
        "topic": "Kinematics"
      },
      {
        "id": 4,
        "title": "Partial Derivatives, Chain Rule, and Total Differentials",
        "duration": "49m",
        "topic": "Derivatives"
      },
      {
        "id": 5,
        "title": "Directional Derivatives, Gradient Vectors, and Level Surfaces",
        "duration": "51m",
        "topic": "Gradients"
      },
      {
        "id": 6,
        "title": "Lagrange Multipliers for Constrained Extrema Problems",
        "duration": "52m",
        "topic": "Optimization"
      },
      {
        "id": 7,
        "title": "Vector Fields, Line Integrals, and Conservative Path Independence",
        "duration": "54m",
        "topic": "Vector Calculus"
      }
    ],
    "year": 2021,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "4.7M views",
    "format": "Full Lecture Series",
    "repoOrder": 12,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "mit-18-06-linear-algebra",
    "code": "MIT 18.06",
    "title": "Linear Algebra",
    "description": "The definitive course on linear algebra by Prof. Gilbert Strang. Explores vector spaces, matrix factorization, eigenvalues and eigenvectors, orthogonal projections, and singular value decomposition (SVD).",
    "category": "math",
    "subtopic": "Linear Algebra",
    "instructor": "Prof. Gilbert Strang",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Intermediate",
    "durationHours": 35,
    "lectureCount": 34,
    "sourceUrl": "https://ocw.mit.edu/courses/18-06-linear-algebra-spring-2010/",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "High School Algebra",
      "Familiarity with geometry"
    ],
    "learningOutcomes": [
      "Understand the Fundamental Theorem of Linear Algebra and the Four Fundamental Subspaces",
      "Master matrix decompositions: LU factorization, QR Gram-Schmidt, and Spectral Decomposition",
      "Compute orthogonal projections onto subspaces and apply least-squares linear regression",
      "Apply Singular Value Decomposition (SVD) for principal component analysis and image compression"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Geometry of Linear Equations & Row/Column Pictures",
        "duration": "39m",
        "topic": "Vectors & Equations"
      },
      {
        "id": 2,
        "title": "Elimination with Matrices and Permutations",
        "duration": "47m",
        "topic": "Elimination"
      },
      {
        "id": 3,
        "title": "Multiplication and Inverse Matrices: Gauss-Jordan Elimination",
        "duration": "46m",
        "topic": "Inverses"
      },
      {
        "id": 4,
        "title": "Factorization into A = LU and Computational Cost",
        "duration": "48m",
        "topic": "Factorization"
      },
      {
        "id": 5,
        "title": "Transposes, Permutations, and Vector Spaces R^n",
        "duration": "47m",
        "topic": "Vector Spaces"
      },
      {
        "id": 6,
        "title": "Column Space and Nullspace: Ax = 0 and Solutions",
        "duration": "45m",
        "topic": "Subspaces"
      },
      {
        "id": 7,
        "title": "Solving Ax = b: Row Reduced Form and Rank",
        "duration": "47m",
        "topic": "Rank & Invertibility"
      },
      {
        "id": 8,
        "title": "Independence, Basis, and Dimension of Vector Spaces",
        "duration": "49m",
        "topic": "Bases"
      },
      {
        "id": 9,
        "title": "The Four Fundamental Subspaces of Matrix Algebra",
        "duration": "49m",
        "topic": "Fundamental Theorem"
      },
      {
        "id": 10,
        "title": "Orthogonal Vectors and Subspaces: The Gram-Schmidt Process",
        "duration": "49m",
        "topic": "Orthogonality"
      }
    ],
    "year": 2020,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "22.0M views",
    "format": "Full Lecture Series",
    "repoOrder": 13,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "harvard-math55-abstract-algebra",
    "code": "Harvard MATH 55",
    "title": "Honors Abstract Algebra",
    "description": "Widely renowned as one of the most rigorous undergraduate math courses in the world. Covers groups, rings, modules, field theory, Galois theory, and spectral theorems.",
    "category": "math",
    "subtopic": "Abstract Algebra",
    "instructor": "Prof. Curtis McMullen (Fields Medalist)",
    "institution": "Harvard University",
    "platform": "Harvard University",
    "difficulty": "Advanced",
    "durationHours": 46,
    "lectureCount": 32,
    "sourceUrl": "https://www.math.harvard.edu/~ctm/",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "Comfort with proof-based mathematics",
      "Linear Algebra",
      "Analysis"
    ],
    "learningOutcomes": [
      "Grasp algebraic structures: Sylow theorems, solvable groups, and Jordan-Hölder series",
      "Analyze rings, unique factorization domains (UFDs), principal ideal domains (PIDs), and Euclidean domains",
      "Construct field extensions, splitting fields, and the Fundamental Theorem of Galois Theory",
      "Understand algebraic geometry basics via Hilbert Nullstellensatz"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Axiomatic Group Theory, Homomorphisms, and Isomorphism Theorems",
        "duration": "60m",
        "topic": "Groups"
      },
      {
        "id": 2,
        "title": "Cosets, Lagrange Theorem, and Normal Subgroups",
        "duration": "62m",
        "topic": "Groups"
      },
      {
        "id": 3,
        "title": "Group Actions, Conjugacy Classes, and Class Equation",
        "duration": "65m",
        "topic": "Group Actions"
      },
      {
        "id": 4,
        "title": "The Sylow Theorems and Finite Simple Groups",
        "duration": "63m",
        "topic": "Sylow Theory"
      },
      {
        "id": 5,
        "title": "Rings, Ideals, Quotient Rings, and Maximal Ideals",
        "duration": "61m",
        "topic": "Ring Theory"
      },
      {
        "id": 6,
        "title": "Polynomial Rings, Irreducibility Criteria, and UFDs",
        "duration": "64m",
        "topic": "Polynomials"
      }
    ],
    "year": 2022,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "980K views",
    "format": "Full Lecture Series",
    "repoOrder": 14,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "mit-8-01-classical-mechanics",
    "code": "MIT 8.01",
    "title": "Physics I: Classical Mechanics",
    "description": "Iconic lecture series by Walter Lewin demonstrating Newtonian mechanics, fluid dynamics, conservation of momentum and energy, gravitation, and harmonic oscillators through real physical experiments.",
    "category": "physics",
    "subtopic": "Classical Mechanics",
    "instructor": "Prof. Walter Lewin",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Introductory",
    "durationHours": 35,
    "lectureCount": 35,
    "sourceUrl": "https://ocw.mit.edu/courses/8-01-physics-i-classical-mechanics-fall-1999/",
    "thumbnailPattern": "classical-mechanics",
    "prerequisites": [
      "Calculus I (MIT 18.01 concurrent)"
    ],
    "learningOutcomes": [
      "Apply Newton three laws of motion with accurate free-body force diagrams",
      "Analyze energy conservation, potential energy wells, and non-conservative work",
      "Solve rotational dynamics problems using torque, moment of inertia, and angular momentum conservation",
      "Model simple and driven harmonic oscillations with resonance frequencies"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Units, Dimensional Analysis, and Estimating Orders of Magnitude",
        "duration": "50m",
        "topic": "Kinematics"
      },
      {
        "id": 2,
        "title": "1D Kinematics: Speed, Velocity, and Free Fall Acceleration",
        "duration": "48m",
        "topic": "Kinematics"
      },
      {
        "id": 3,
        "title": "Vectors, 2D Projectile Motion, and Circular Acceleration",
        "duration": "49m",
        "topic": "Kinematics"
      },
      {
        "id": 4,
        "title": "Newton Laws of Motion: Inertia, Force, and Action-Reaction",
        "duration": "52m",
        "topic": "Dynamics"
      },
      {
        "id": 5,
        "title": "Friction, Normal Forces, and Circular Motion Dynamics",
        "duration": "51m",
        "topic": "Friction"
      },
      {
        "id": 6,
        "title": "Work, Kinetic Energy, and the Work-Energy Equivalence Theorem",
        "duration": "53m",
        "topic": "Energy"
      },
      {
        "id": 7,
        "title": "Potential Energy, Conservative Forces, and Gravity Wells",
        "duration": "50m",
        "topic": "Energy"
      }
    ],
    "year": 2020,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "18.5M views",
    "format": "Full Lecture Series",
    "repoOrder": 15,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "mit-8-02-electricity-magnetism",
    "code": "MIT 8.02",
    "title": "Physics II: Electricity and Magnetism",
    "description": "Electric fields, Coulomb law, Gauss law, magnetic fields, Ampere law, electromagnetic induction, Faraday law, and Maxwell unified equations of electromagnetism.",
    "category": "physics",
    "subtopic": "Electromagnetism",
    "instructor": "Prof. Walter Lewin",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Intermediate",
    "durationHours": 36,
    "lectureCount": 36,
    "sourceUrl": "https://ocw.mit.edu/courses/8-02-physics-ii-electricity-and-magnetism-spring-2002/",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Physics I (MIT 8.01)",
      "Multivariable Calculus (MIT 18.02)"
    ],
    "learningOutcomes": [
      "Calculate electrostatic potentials and field lines from discrete and continuous charge configurations",
      "Apply Gauss Law using surface flux integrals to derive capacitance and screening",
      "Derive Biot-Savart Law and Ampere Law for magnetostatic force calculations",
      "Synthesize Maxwell four equations and demonstrate that light is an electromagnetic transverse wave"
    ],
    "modules": [
      {
        "id": 1,
        "title": "What Holds Our World Together? Electric Charges & Coulomb Law",
        "duration": "50m",
        "topic": "Electrostatics"
      },
      {
        "id": 2,
        "title": "Electric Field Lines, Superposition, and Electric Dipoles",
        "duration": "51m",
        "topic": "Electrostatics"
      },
      {
        "id": 3,
        "title": "Electric Flux and Gauss Law Calculation Methods",
        "duration": "49m",
        "topic": "Gauss Law"
      },
      {
        "id": 4,
        "title": "Electrostatic Potential and Conservative Electric Work",
        "duration": "52m",
        "topic": "Potentials"
      },
      {
        "id": 5,
        "title": "Equipotential Surfaces and High-Voltage Sparks",
        "duration": "50m",
        "topic": "Potentials"
      },
      {
        "id": 6,
        "title": "Capacitance, Dielectric Polarization, and Energy Storage",
        "duration": "53m",
        "topic": "Capacitors"
      },
      {
        "id": 7,
        "title": "Magnetic Fields, Lorentz Force, and Cyclotron Motion",
        "duration": "52m",
        "topic": "Magnetism"
      }
    ],
    "year": 2020,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "12.4M views",
    "format": "Full Lecture Series",
    "repoOrder": 16,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "stanford-physics-quantum-susskind",
    "code": "Stanford Quantum",
    "title": "Quantum Mechanics: The Theoretical Minimum",
    "description": "Leonard Susskind presents the fundamental mathematical machinery of quantum physics: state vectors in Hilbert space, Hermitian operators, uncertainty principles, qubits, entanglement, and quantum time evolution.",
    "category": "physics",
    "subtopic": "Quantum Physics",
    "instructor": "Prof. Leonard Susskind",
    "institution": "Stanford University",
    "platform": "Stanford Online",
    "difficulty": "Advanced",
    "durationHours": 24,
    "lectureCount": 10,
    "sourceUrl": "https://theoreticalminimum.com/courses/quantum-mechanics/2012/winter",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Linear Algebra (matrices, eigenvectors)",
      "Classical Mechanics"
    ],
    "learningOutcomes": [
      "Formulate physical states as complex rays in vector Hilbert spaces",
      "Express observables as Hermitian operators and compute measurement expectation values",
      "Derive Heisenberg Uncertainty Principle from operator commutators [A, B] = iħ",
      "Analyze Bell states, quantum entanglement, and the Einstein-Podolsky-Rosen (EPR) paradox"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Quantum State of a Spin-1/2 Qubit",
        "duration": "115m",
        "topic": "States"
      },
      {
        "id": 2,
        "title": "Linear Vector Spaces, Bra-Ket Dirac Notation, and Inner Products",
        "duration": "118m",
        "topic": "Hilbert Space"
      },
      {
        "id": 3,
        "title": "Hermitian Operators, Eigenvalues, and Physical Measurements",
        "duration": "122m",
        "topic": "Operators"
      },
      {
        "id": 4,
        "title": "Commutation Relations and the Generalized Uncertainty Principle",
        "duration": "119m",
        "topic": "Uncertainty"
      },
      {
        "id": 5,
        "title": "Time Evolution: The Schrödinger Equation and Unitary Operators",
        "duration": "124m",
        "topic": "Dynamics"
      },
      {
        "id": 6,
        "title": "Composite Systems, Tensor Products, and Entanglement",
        "duration": "128m",
        "topic": "Entanglement"
      }
    ],
    "year": 2021,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "3.9M views",
    "format": "Full Lecture Series",
    "repoOrder": 17,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "stanford-physics-relativity-susskind",
    "code": "Stanford Relativity",
    "title": "General Relativity & Cosmology",
    "description": "Einstein theory of gravitation explained from first geometric principles: curved spacetime, geodesic motion, Riemann curvature tensor, Einstein field equations, black hole horizons, and gravitational waves.",
    "category": "physics",
    "subtopic": "Astrophysics & Cosmology",
    "instructor": "Prof. Leonard Susskind",
    "institution": "Stanford University",
    "platform": "Stanford Online",
    "difficulty": "Advanced",
    "durationHours": 26,
    "lectureCount": 12,
    "sourceUrl": "https://theoreticalminimum.com/courses/general-relativity/2012/fall",
    "thumbnailPattern": "quantum-wave",
    "prerequisites": [
      "Multivariable Calculus",
      "Classical Mechanics",
      "Special Relativity"
    ],
    "learningOutcomes": [
      "Grasp the Equivalence Principle and geodesic motion in curved spacetime metrics",
      "Compute Christoffel symbols, covariant derivatives, and parallel transport along curves",
      "Derive the Riemann curvature tensor, Ricci tensor, and Ricci scalar",
      "Analyze the Schwarzschild black hole metric, event horizons, and gravitational time dilation"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Principle of Equivalence and Geometric Gravitation",
        "duration": "110m",
        "topic": "Equivalence"
      },
      {
        "id": 2,
        "title": "Curvilinear Coordinates and the Spacetime Metric Tensor",
        "duration": "114m",
        "topic": "Metrics"
      },
      {
        "id": 3,
        "title": "Covariant Differentiation and Christoffel Connection Symbols",
        "duration": "118m",
        "topic": "Geometry"
      },
      {
        "id": 4,
        "title": "Parallel Transport and the Riemann Curvature Tensor",
        "duration": "120m",
        "topic": "Curvature"
      },
      {
        "id": 5,
        "title": "The Einstein Field Equations: G_uv = 8pi G T_uv",
        "duration": "125m",
        "topic": "Field Equations"
      },
      {
        "id": 6,
        "title": "The Schwarzschild Metric and Black Hole Singularity Analysis",
        "duration": "130m",
        "topic": "Black Holes"
      }
    ],
    "year": 2022,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "2.5M views",
    "format": "Full Lecture Series",
    "repoOrder": 18,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "mit-5-111-chemical-science",
    "code": "MIT 5.111",
    "title": "Principles of Chemical Science",
    "description": "Introduction to fundamental chemical principles including quantum atomic theory, molecular orbital models, chemical bonding, thermodynamics, equilibrium constants, and biological chemistry.",
    "category": "chemistry",
    "subtopic": "General & Physical Chemistry",
    "instructor": "Prof. Catherine Drennan",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Introductory",
    "durationHours": 32,
    "lectureCount": 36,
    "sourceUrl": "https://ocw.mit.edu/courses/5-111-principles-of-chemical-science-fall-2008/",
    "thumbnailPattern": "chemistry-lattice",
    "prerequisites": [
      "High School Chemistry",
      "Calculus I"
    ],
    "learningOutcomes": [
      "Model atomic orbitals using wavefunctions and quantum numbers (n, l, ml, ms)",
      "Construct molecular orbital diagrams for diatomic molecules and predict bond orders",
      "Calculate Gibbs free energy, enthalpy, and entropy shifts for thermodynamic spontaneous reactions",
      "Apply transition-state kinetics and enzyme catalysis models to biochemical systems"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Wave-Particle Duality of Light and Matter",
        "duration": "46m",
        "topic": "Quantum Chemistry"
      },
      {
        "id": 2,
        "title": "The Bohr Model and the Hydrogen Atomic Emission Spectrum",
        "duration": "48m",
        "topic": "Atomic Structure"
      },
      {
        "id": 3,
        "title": "The Schrödinger Equation and Electronic Quantum Numbers",
        "duration": "50m",
        "topic": "Orbitals"
      },
      {
        "id": 4,
        "title": "Periodic Trends: Electronegativity, Ionization Energy, and Radius",
        "duration": "47m",
        "topic": "Periodic Table"
      },
      {
        "id": 5,
        "title": "Lewis Structures, Formal Charge, and Resonance Hybridization",
        "duration": "51m",
        "topic": "Bonding"
      },
      {
        "id": 6,
        "title": "Molecular Orbital Theory for Homonuclear and Heteronuclear Diatomics",
        "duration": "53m",
        "topic": "Molecular Orbitals"
      }
    ],
    "year": 2020,
    "language": "English",
    "rating": 4.91,
    "viewsEstimate": "2.3M views",
    "format": "Full Lecture Series",
    "repoOrder": 19,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "mit-7-012-biology",
    "code": "MIT 7.012",
    "title": "Introduction to Biology",
    "description": "Exploration of molecular biology, cellular architecture, genetic replication, recombinant DNA technology, and genomics by human genome pioneer Prof. Eric Lander and cancer biologist Prof. Robert Weinberg.",
    "category": "chemistry",
    "subtopic": "Molecular Biology & Genetics",
    "instructor": "Prof. Eric S. Lander & Prof. Robert A. Weinberg",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Introductory",
    "durationHours": 35,
    "lectureCount": 35,
    "sourceUrl": "https://ocw.mit.edu/courses/7-012-introduction-to-biology-fall-2004/",
    "thumbnailPattern": "chemistry-lattice",
    "prerequisites": [
      "High School Biology and Chemistry"
    ],
    "learningOutcomes": [
      "Understand DNA replication fidelity, RNA transcription, and ribosomal translation machinery",
      "Analyze Mendelian genetics, chromosomal linkage mapping, and pedigree charts",
      "Master recombinant DNA cloning techniques, PCR amplification, and CRISPR gene editing principles",
      "Understand cancer genetics: oncogenes, tumor suppressor genes, and apoptotic pathways"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction: The Unifying Chemistry of Living Systems",
        "duration": "49m",
        "topic": "Cell Biology"
      },
      {
        "id": 2,
        "title": "Chemical Foundations: Water, Polarity, and Non-Covalent Bonds",
        "duration": "50m",
        "topic": "Biomolecules"
      },
      {
        "id": 3,
        "title": "Lipids, Cell Membranes, and Macromolecular Structure",
        "duration": "48m",
        "topic": "Membranes"
      },
      {
        "id": 4,
        "title": "Enzymes, Transition States, and Biochemical Activation Energy",
        "duration": "51m",
        "topic": "Enzymes"
      },
      {
        "id": 5,
        "title": "DNA as the Genetic Material: Hershey-Chase and Watson-Crick",
        "duration": "53m",
        "topic": "Molecular Genetics"
      },
      {
        "id": 6,
        "title": "Replication Mechanics: DNA Polymerase, Okazaki Fragments, and Telomeres",
        "duration": "52m",
        "topic": "Replication"
      }
    ],
    "year": 2021,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "4.8M views",
    "format": "Full Lecture Series",
    "repoOrder": 20,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "mit-16-00-aerospace",
    "code": "MIT 16.00",
    "title": "Introduction to Aerospace Engineering",
    "description": "Foundations of flight, fluid aerodynamics, boundary layers, lift and drag, aircraft stability and propulsion, rocket staging, and interplanetary orbital mechanics.",
    "category": "engineering",
    "subtopic": "Aerospace Engineering",
    "instructor": "Prof. David Darmofal",
    "institution": "MIT",
    "platform": "MIT OCW",
    "difficulty": "Intermediate",
    "durationHours": 28,
    "lectureCount": 22,
    "sourceUrl": "https://ocw.mit.edu/courses/16-00-introduction-to-aerospace-engineering-spring-2004/",
    "thumbnailPattern": "robotics-kinetics",
    "prerequisites": [
      "Physics I (Mechanics)",
      "Single Variable Calculus"
    ],
    "learningOutcomes": [
      "Understand Bernoulli principle, circulation, and Kutta-Joukowski lift generation theorem",
      "Calculate boundary layer skin-friction drag and induced vortex drag on finite wings",
      "Determine static stability margins and control surface authority for fixed-wing aircraft",
      "Analyze Tsiolkovsky rocket equation and Hohmann orbital transfer trajectories"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Anatomy of Atmospheric Flight & Standard Atmosphere Tables",
        "duration": "50m",
        "topic": "Atmosphere"
      },
      {
        "id": 2,
        "title": "Fluid Statics, Continuity Equation, and Bernoulli Incompressible Flow",
        "duration": "52m",
        "topic": "Fluid Dynamics"
      },
      {
        "id": 3,
        "title": "Airfoil Geometry, Camber, Pressure Coefficients, and Stalls",
        "duration": "51m",
        "topic": "Airfoils"
      },
      {
        "id": 4,
        "title": "Finite Wings: Tip Vortices and Downwash Induced Drag",
        "duration": "53m",
        "topic": "Aerodynamics"
      },
      {
        "id": 5,
        "title": "Aircraft Thrust, Turbojets, Turbofans, and Propeller Efficiency",
        "duration": "49m",
        "topic": "Propulsion"
      },
      {
        "id": 6,
        "title": "Rocket Mechanics: Specific Impulse and Delta-V Budgets",
        "duration": "54m",
        "topic": "Space Flight"
      }
    ],
    "year": 2021,
    "language": "English",
    "rating": 4.89,
    "viewsEstimate": "1.1M views",
    "format": "Full Lecture Series",
    "repoOrder": 21,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "bazett-calculus-1-limits-derivatives-integrals",
    "code": "CALC-101",
    "title": "Calculus I: Limits, Derivatives & Integrals (Full Course)",
    "description": "Complete college-level single-variable calculus by Dr. Trefor Bazett. Rigorous yet visual exploration of intuitive and formal limits (epsilon-delta), derivative rules, chain rule, implicit differentiation, curve sketching, related rates, optimization, Riemann sums, and the Fundamental Theorem of Calculus.",
    "category": "calculus",
    "subtopic": "Calculus I: Single Variable",
    "instructor": "Dr. Trefor Bazett",
    "institution": "University of Victoria",
    "platform": "YouTube",
    "difficulty": "Introductory",
    "durationHours": 24,
    "lectureCount": 62,
    "sourceUrl": "http://www.youtube.com/playlist?list=PLHXZ9OQGMqxfT9RMcReZ4WcoVILP4k6-m",
    "playlistId": "PLHXZ9OQGMqxfT9RMcReZ4WcoVILP4k6-m",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "High school algebra",
      "Functions & trigonometry"
    ],
    "learningOutcomes": [
      "Master intuitive and formal epsilon-delta limit evaluations for algebraic and trigonometric functions",
      "Compute instantaneous rates of change using power, product, quotient, and chain rules",
      "Solve real-world optimization problems and dynamic related rates models",
      "Evaluate definite integrals with Riemann partitions and the Fundamental Theorem of Calculus"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Introduction to Limits & Visual Intuition (A Tale of Three Functions)",
        "duration": "18m",
        "topic": "Limits"
      },
      {
        "id": 2,
        "title": "Formal Epsilon-Delta Definition of a Limit & Proof Techniques",
        "duration": "22m",
        "topic": "Limits"
      },
      {
        "id": 3,
        "title": "Analytic Limit Laws, Squeeze Theorem & Trigonometric Limits",
        "duration": "20m",
        "topic": "Limits"
      },
      {
        "id": 4,
        "title": "One-Sided Limits, Continuity & Intermediate Value Theorem",
        "duration": "19m",
        "topic": "Continuity"
      },
      {
        "id": 5,
        "title": "Infinite Limits & Horizontal/Vertical Asymptotes",
        "duration": "21m",
        "topic": "Limits"
      },
      {
        "id": 6,
        "title": "The Derivative as Slope of Tangent & Instantaneous Rate of Change",
        "duration": "24m",
        "topic": "Derivatives"
      },
      {
        "id": 7,
        "title": "Power Rule, Sum Rule & Trigonometric Derivatives",
        "duration": "19m",
        "topic": "Derivative Rules"
      },
      {
        "id": 8,
        "title": "Product Rule and Quotient Rule with Proofs",
        "duration": "23m",
        "topic": "Derivative Rules"
      },
      {
        "id": 9,
        "title": "The Chain Rule for Composite Functions & Leibniz Notation",
        "duration": "25m",
        "topic": "Chain Rule"
      },
      {
        "id": 10,
        "title": "Implicit Differentiation & Tangents to Curves",
        "duration": "22m",
        "topic": "Differentiation"
      },
      {
        "id": 11,
        "title": "Related Rates: Geometric Word Problems & Time Derivatives",
        "duration": "28m",
        "topic": "Applications"
      },
      {
        "id": 12,
        "title": "Mean Value Theorem, Rolle Theorem & Monotonicity",
        "duration": "21m",
        "topic": "Analysis"
      },
      {
        "id": 13,
        "title": "Curve Sketching: First/Second Derivative Tests & Concavity",
        "duration": "26m",
        "topic": "Curve Sketching"
      },
      {
        "id": 14,
        "title": "Applied Global Extrema Optimization & Newton-Raphson Method",
        "duration": "27m",
        "topic": "Optimization"
      },
      {
        "id": 15,
        "title": "Riemann Sums, Definite Integrals & Area Under Curves",
        "duration": "25m",
        "topic": "Integration"
      },
      {
        "id": 16,
        "title": "The Fundamental Theorem of Calculus & U-Substitution",
        "duration": "26m",
        "topic": "Integration"
      }
    ],
    "year": 2022,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "2.4M views · 62 Videos",
    "format": "Full Lecture Series",
    "repoOrder": 22,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "bazett-calculus-2-integrals-series-vectors",
    "code": "CALC-102",
    "title": "Calculus II: Integration Methods, Series & Parametric Curves (Full Course)",
    "description": "Comprehensive Calculus II course covering advanced techniques of integration, geometric and physical applications, infinite sequences, series convergence tests, power series, Taylor and Maclaurin polynomials, parametric equations, and polar coordinates.",
    "category": "calculus",
    "subtopic": "Calculus II: Series & Parametric",
    "instructor": "Dr. Trefor Bazett",
    "institution": "University of Victoria",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 26,
    "lectureCount": 64,
    "sourceUrl": "http://www.youtube.com/playlist?list=PLHXZ9OQGMqxc4ySKTIW19TLrT91Ik9M4n",
    "playlistId": "PLHXZ9OQGMqxc4ySKTIW19TLrT91Ik9M4n",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Calculus I (Limits, Derivatives, FTC)"
    ],
    "learningOutcomes": [
      "Master advanced integration: parts, trigonometric substitution, and partial fraction decomposition",
      "Compute geometric arc lengths, surface areas of revolution, and improper integral convergence",
      "Determine infinite series convergence using Integral, Comparison, Alternating, and Ratio tests",
      "Construct Taylor and Maclaurin series with Lagrange error remainder bounds"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Integration by Parts & Tabular Method Shortcuts",
        "duration": "24m",
        "topic": "Integration"
      },
      {
        "id": 2,
        "title": "Trigonometric Integrals with Sine/Cosine & Secant/Tangent Powers",
        "duration": "22m",
        "topic": "Integration"
      },
      {
        "id": 3,
        "title": "Trigonometric Substitution (Sine, Tangent, Secant Triangles)",
        "duration": "26m",
        "topic": "Integration"
      },
      {
        "id": 4,
        "title": "Partial Fraction Decomposition for Rational Functions",
        "duration": "28m",
        "topic": "Integration"
      },
      {
        "id": 5,
        "title": "Improper Integrals with Infinite Limits and Vertical Asymptotes",
        "duration": "21m",
        "topic": "Integration"
      },
      {
        "id": 6,
        "title": "Arc Length of Curves and Surface Area of Revolution",
        "duration": "25m",
        "topic": "Applications"
      },
      {
        "id": 7,
        "title": "Parametric Equations, Tangent Slopes & Enclosed Area",
        "duration": "23m",
        "topic": "Parametric Curves"
      },
      {
        "id": 8,
        "title": "Polar Coordinates, Polar Curve Graphing & Area in Polar Form",
        "duration": "27m",
        "topic": "Polar Geometry"
      },
      {
        "id": 9,
        "title": "Sequences, Limits, Squeeze Theorem & Monotonic Convergence",
        "duration": "20m",
        "topic": "Sequences"
      },
      {
        "id": 10,
        "title": "Infinite Series, Partial Sums & Geometric Series Theorem",
        "duration": "24m",
        "topic": "Series"
      },
      {
        "id": 11,
        "title": "Divergence Test & The Integral Test for Series Convergence",
        "duration": "22m",
        "topic": "Convergence"
      },
      {
        "id": 12,
        "title": "Direct Comparison Test and Limit Comparison Test",
        "duration": "25m",
        "topic": "Convergence"
      },
      {
        "id": 13,
        "title": "Alternating Series Test & Absolute vs Conditional Convergence",
        "duration": "23m",
        "topic": "Convergence"
      },
      {
        "id": 14,
        "title": "The Ratio Test and Root Test for Factorial & Exponential Series",
        "duration": "26m",
        "topic": "Convergence"
      },
      {
        "id": 15,
        "title": "Power Series, Radius and Interval of Convergence",
        "duration": "27m",
        "topic": "Power Series"
      },
      {
        "id": 16,
        "title": "Taylor & Maclaurin Series Expansions with Error Remainder Bounds",
        "duration": "30m",
        "topic": "Taylor Series"
      }
    ],
    "year": 2022,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "1.8M views · 64 Videos",
    "format": "Full Lecture Series",
    "repoOrder": 23,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "bazett-calculus-3-multivariable-calculus",
    "code": "CALC-201",
    "title": "Calculus III: Multivariable Calculus (Vectors, Partials & Multiple Integrals)",
    "description": "Visual, deeply intuitive university course on multivariable functions, vectors, curves in 3-space, partial derivatives, directional derivatives, the gradient vector, tangent planes, multivariable extrema, Lagrange multipliers, and double/triple integrals in Cartesian, polar, cylindrical, and spherical coordinates.",
    "category": "calculus",
    "subtopic": "Calculus III: Multivariable",
    "instructor": "Dr. Trefor Bazett",
    "institution": "University of Victoria",
    "platform": "YouTube",
    "difficulty": "Intermediate",
    "durationHours": 28,
    "lectureCount": 65,
    "sourceUrl": "http://www.youtube.com/playlist?list=PLHXZ9OQGMqxc_CvEy7xBKRQr6I214QJcd",
    "playlistId": "PLHXZ9OQGMqxc_CvEy7xBKRQr6I214QJcd",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Calculus II (Integration & Series)"
    ],
    "learningOutcomes": [
      "Visualize functions of several variables using contour lines, level surfaces, and 3D graphs",
      "Compute multivariable limits, partial derivatives, and higher-order mixed derivatives",
      "Calculate gradient vectors, directional derivatives, and find tangent planes to surfaces",
      "Solve unconstrained and constrained optimization problems using Lagrange Multipliers",
      "Evaluate double and triple integrals in Cartesian, Polar, Cylindrical, and Spherical coordinate systems"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Big Ideas of Multivariable Calculus: Functions of Several Variables",
        "duration": "20m",
        "topic": "Foundations"
      },
      {
        "id": 2,
        "title": "Level Curves, Contour Maps & 3D Surface Visualizations",
        "duration": "22m",
        "topic": "Surfaces"
      },
      {
        "id": 3,
        "title": "3D Vectors: Dot Products, Cross Products & Planes in Space",
        "duration": "25m",
        "topic": "Vectors"
      },
      {
        "id": 4,
        "title": "Vector Functions, Space Curves & Velocity/Acceleration Vectors",
        "duration": "24m",
        "topic": "Space Curves"
      },
      {
        "id": 5,
        "title": "Arc Length, Unit Tangent, Principal Normal & Curvature",
        "duration": "26m",
        "topic": "Curvature"
      },
      {
        "id": 6,
        "title": "Multivariable Limits: Squeeze Theorem & Path Non-Existence Criteria",
        "duration": "23m",
        "topic": "Limits"
      },
      {
        "id": 7,
        "title": "Partial Derivatives & Clairaut Theorem for Equality of Mixed Partials",
        "duration": "22m",
        "topic": "Partials"
      },
      {
        "id": 8,
        "title": "Tangent Planes & Linear Approximations (Total Differentials)",
        "duration": "24m",
        "topic": "Tangent Planes"
      },
      {
        "id": 9,
        "title": "The Multivariable Chain Rule for Dependent/Independent Variables",
        "duration": "25m",
        "topic": "Chain Rule"
      },
      {
        "id": 10,
        "title": "Directional Derivatives & Maximum Rate of Increase via the Gradient Vector",
        "duration": "27m",
        "topic": "Gradients"
      },
      {
        "id": 11,
        "title": "Local Extrema, Saddle Points & The Second Derivative Hessian Test",
        "duration": "28m",
        "topic": "Extrema"
      },
      {
        "id": 12,
        "title": "Lagrange Multipliers for Constrained Extrema on Boundary Curves",
        "duration": "30m",
        "topic": "Lagrange"
      },
      {
        "id": 13,
        "title": "Double Integrals over Rectangular and General Type I/II Regions",
        "duration": "26m",
        "topic": "Multiple Integrals"
      },
      {
        "id": 14,
        "title": "Double Integrals in Polar Coordinates (Jacobian Area Element r dr dθ)",
        "duration": "25m",
        "topic": "Polar Integrals"
      },
      {
        "id": 15,
        "title": "Applications: Surface Area, Center of Mass & Moments of Inertia",
        "duration": "27m",
        "topic": "Applications"
      },
      {
        "id": 16,
        "title": "Triple Integrals in Cylindrical (r, θ, z) & Spherical (ρ, θ, φ) Coordinates",
        "duration": "32m",
        "topic": "Triple Integrals"
      }
    ],
    "year": 2022,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "1.4M views · 65 Videos",
    "format": "Full Lecture Series",
    "repoOrder": 24,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "bazett-calculus-4-vector-calculus",
    "code": "CALC-202",
    "title": "Calculus IV: Vector Calculus (Line & Surface Integrals, Green, Stokes & Divergence)",
    "description": "Full course on Vector Calculus by Dr. Trefor Bazett. Explores vector fields, curl, divergence, work and circulation integrals, conservative fields and potential functions, Green Theorem, surface parametrizations, flux integrals, Stokes Theorem, and the Gauss Divergence Theorem.",
    "category": "calculus",
    "subtopic": "Calculus IV: Vector Calculus",
    "instructor": "Dr. Trefor Bazett",
    "institution": "University of Victoria",
    "platform": "YouTube",
    "difficulty": "Advanced",
    "durationHours": 25,
    "lectureCount": 58,
    "sourceUrl": "http://www.youtube.com/playlist?list=PLHXZ9OQGMqxfW0GMqeUE1bLKaYor6kbHa",
    "playlistId": "PLHXZ9OQGMqxfW0GMqeUE1bLKaYor6kbHa",
    "thumbnailPattern": "calculus-curve",
    "prerequisites": [
      "Calculus III (Multivariable Differentiation & Multiple Integrals)"
    ],
    "learningOutcomes": [
      "Model fluid flow, gravity, and electromagnetic force fields as vector fields in 2D and 3D",
      "Compute line integrals of scalar functions and vector field work integrals along space curves",
      "Determine conservative vector fields using curl and evaluate path-independent potential functions",
      "Apply Green Theorem to connect boundary circulation and outward flux to double integrals",
      "Evaluate surface flux integrals and apply Stokes Theorem and the Gauss Divergence Theorem"
    ],
    "modules": [
      {
        "id": 1,
        "title": "What is Vector Calculus? Big Picture of Fields, Flux & Circulation",
        "duration": "21m",
        "topic": "Foundations"
      },
      {
        "id": 2,
        "title": "Vector Fields in 2D & 3D Space (Flow, Velocity, Gravitational Fields)",
        "duration": "23m",
        "topic": "Vector Fields"
      },
      {
        "id": 3,
        "title": "Line Integrals of Scalar Functions along Parametrized Curves",
        "duration": "25m",
        "topic": "Line Integrals"
      },
      {
        "id": 4,
        "title": "Line Integrals of Vector Fields (Work Done along a Path ∫ F · dr)",
        "duration": "26m",
        "topic": "Line Integrals"
      },
      {
        "id": 5,
        "title": "The Fundamental Theorem for Line Integrals & Gradient Fields",
        "duration": "24m",
        "topic": "Conservative Fields"
      },
      {
        "id": 6,
        "title": "Conservative Vector Fields, Potential Functions & Path Independence",
        "duration": "28m",
        "topic": "Conservative Fields"
      },
      {
        "id": 7,
        "title": "Curl of a Vector Field: Microscopic Rotation & Vorticity in 2D and 3D",
        "duration": "26m",
        "topic": "Curl"
      },
      {
        "id": 8,
        "title": "Divergence of a Vector Field: Sources, Sinks & Microscopic Expansion",
        "duration": "24m",
        "topic": "Divergence"
      },
      {
        "id": 9,
        "title": "Green Theorem in the Plane: Circulation Form and Flux Form",
        "duration": "30m",
        "topic": "Green Theorem"
      },
      {
        "id": 10,
        "title": "Parametric Surfaces r(u, v) & Normal Vectors to Curved Surfaces",
        "duration": "27m",
        "topic": "Surfaces"
      },
      {
        "id": 11,
        "title": "Surface Area Computation of Parametric and Implicit Surfaces",
        "duration": "25m",
        "topic": "Surface Area"
      },
      {
        "id": 12,
        "title": "Surface Integrals of Scalar Fields over 3D Curved Surfaces",
        "duration": "26m",
        "topic": "Surface Integrals"
      },
      {
        "id": 13,
        "title": "Oriented Surfaces and Flux Integrals of Vector Fields ∬ F · dS",
        "duration": "30m",
        "topic": "Flux Integrals"
      },
      {
        "id": 14,
        "title": "Stokes Theorem: Relating Surface Flux of Curl to Boundary Circulation",
        "duration": "32m",
        "topic": "Stokes Theorem"
      },
      {
        "id": 15,
        "title": "The Divergence Theorem (Gauss Theorem): Enclosed Volume Flux",
        "duration": "31m",
        "topic": "Divergence Theorem"
      },
      {
        "id": 16,
        "title": "The Unified Hierarchy of Fundamental Theorems in Physics and PDE",
        "duration": "28m",
        "topic": "Synthesis"
      }
    ],
    "year": 2022,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "1.1M views · 58 Videos",
    "format": "Full Lecture Series",
    "repoOrder": 25,
    "repoSource": "math-science-video-lectures"
  },
  {
    "id": "zero-to-ai-01-python",
    "code": "ZTAI-01",
    "title": "Zero to AI — Phase 01: Python Fundamentals & Data Structures for AI",
    "description": "Complete hands-on Python foundations tailored specifically for machine learning and artificial intelligence. Covers modern syntax, vector-ready data structures, functional paradigms, iterators, generators, OOP, and asynchronous programming in browser-executable notebooks.",
    "category": "cs",
    "subtopic": "Programming Languages & Paradigm",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Introductory",
    "durationHours": 35,
    "lectureCount": 24,
    "sourceUrl": "https://zero-to-ai.dev/01-python",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Basic computer literacy",
      "Desire to master modern AI programming from scratch"
    ],
    "learningOutcomes": [
      "Write clean, idiomatic Python code with strict type annotations and modern standard libraries",
      "Leverage list comprehensions, generators, and functional itertools for scalable data processing",
      "Master object-oriented design and modular software architecture for ML engineering pipelines",
      "Run interactive Jupyter notebooks directly in the browser via Pyodide with zero installation"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Python Syntax, Variables, Control Flow, and Memory References",
        "duration": "45m",
        "topic": "Syntax"
      },
      {
        "id": 2,
        "title": "Lists, Tuples, Dictionaries, and Hash-Map Lookup Performance",
        "duration": "50m",
        "topic": "Data Structures"
      },
      {
        "id": 3,
        "title": "Generators, Yield, and Memory-Efficient Stream Iteration",
        "duration": "55m",
        "topic": "Generators"
      },
      {
        "id": 4,
        "title": "Object-Oriented Programming, Classes, and Dunder Magic Methods",
        "duration": "60m",
        "topic": "OOP"
      },
      {
        "id": 5,
        "title": "Type Hinting, Pydantic Data Validation, and Modular Packaging",
        "duration": "50m",
        "topic": "Typing"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 1,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-02-datascience",
    "code": "ZTAI-02",
    "title": "Zero to AI — Phase 02: Data Science Essentials (NumPy, Pandas, Scikit-Learn)",
    "description": "Exhaustive numerical computing and exploratory data analysis across 278+ interactive Jupyter notebooks. Covers multidimensional array broadcasting in NumPy, high-speed dataframe manipulation with Pandas, statistical plotting, feature engineering, and classical machine learning algorithms with Scikit-learn.",
    "category": "cs",
    "subtopic": "Database Systems",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 45,
    "lectureCount": 32,
    "sourceUrl": "https://zero-to-ai.dev/02-data-science",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "Phase 01 Python or equivalent programming experience"
    ],
    "learningOutcomes": [
      "Master memory-efficient strided tensor operations and vectorized broadcasting in NumPy",
      "Clean, aggregate, pivot, and transform complex multi-indexed datasets using Pandas",
      "Perform exploratory data analysis and statistical distributions with Matplotlib and Seaborn",
      "Train supervised classification and regression pipelines with Scikit-learn"
    ],
    "modules": [
      {
        "id": 1,
        "title": "NumPy N-Dimensional Arrays, Vectorization, and Memory Strides",
        "duration": "55m",
        "topic": "NumPy"
      },
      {
        "id": 2,
        "title": "Array Broadcasting Rules, Universal Functions, and Linear Algebra",
        "duration": "50m",
        "topic": "Vector Operations"
      },
      {
        "id": 3,
        "title": "Pandas DataFrames, Series, Boolean Indexing, and Filtering",
        "duration": "60m",
        "topic": "Pandas"
      },
      {
        "id": 4,
        "title": "Missing Data Imputation, Categorical Encoding, and Feature Scaling",
        "duration": "55m",
        "topic": "Preprocessing"
      },
      {
        "id": 5,
        "title": "Scikit-learn Pipelines: Cross-Validation, Metrics, and Hyperparameter Tuning",
        "duration": "65m",
        "topic": "Scikit-Learn"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 2,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-03-maths",
    "code": "ZTAI-03",
    "title": "Zero to AI — Phase 03: Mathematics for Machine Learning & Optimization",
    "description": "Mathematical foundations of artificial intelligence across 40+ notebook deep-dives. Bridges the gap between abstract theorems and practical code: matrix decompositions, gradient vectors, Jacobians, Hessians, multivariate distributions, Bayesian priors, and convex optimization.",
    "category": "math",
    "subtopic": "Linear Algebra",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 40,
    "lectureCount": 28,
    "sourceUrl": "https://zero-to-ai.dev/03-maths",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "High school algebra and single variable calculus"
    ],
    "learningOutcomes": [
      "Compute matrix rank, eigenvalues, eigenvectors, and Singular Value Decomposition (SVD)",
      "Derive analytical gradients, Jacobians, and Hessians for multi-layer neural architectures",
      "Formulate maximum likelihood estimation (MLE) and maximum a posteriori (MAP) estimation",
      "Implement gradient descent, momentum, RMSprop, and Adam optimizers from first principles"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Vector Spaces, Subspaces, Basis, and Orthogonal Projections",
        "duration": "50m",
        "topic": "Linear Algebra"
      },
      {
        "id": 2,
        "title": "Eigendecomposition, Positive Definite Matrices, and SVD",
        "duration": "55m",
        "topic": "SVD"
      },
      {
        "id": 3,
        "title": "Multivariate Calculus: Gradients, Directional Derivatives, and Jacobians",
        "duration": "52m",
        "topic": "Calculus"
      },
      {
        "id": 4,
        "title": "Probability Distributions, Expectation, Variance, and Bayes Rule",
        "duration": "50m",
        "topic": "Probability"
      },
      {
        "id": 5,
        "title": "Convex Optimization, Lagrange Multipliers, and KKT Conditions",
        "duration": "58m",
        "topic": "Optimization"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 3,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-04-tokenization",
    "code": "ZTAI-04",
    "title": "Zero to AI — Phase 04: Tokenization & Text Encodings for LLMs",
    "description": "Deconstruct the text-to-tensor boundary of language models. Hands-on exploration of Byte-Pair Encoding (BPE), WordPiece, SentencePiece, OpenAI tiktoken, HuggingFace tokenizers, vocabulary compression ratios, out-of-vocabulary handling, and special token mechanics.",
    "category": "ai",
    "subtopic": "Natural Language Processing",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 20,
    "lectureCount": 16,
    "sourceUrl": "https://zero-to-ai.dev/04-token",
    "thumbnailPattern": "nlp-transformer",
    "prerequisites": [
      "Basic Python and string processing"
    ],
    "learningOutcomes": [
      "Train a custom Byte-Pair Encoding tokenizer on domain corpus",
      "Analyze token compression ratios and token-boundary quirks across models",
      "Implement special control tokens for conversational chat templates and function calls"
    ],
    "modules": [
      {
        "id": 1,
        "title": "From Unicode Codepoints to Bytes and Subword Vocabularies",
        "duration": "40m",
        "topic": "Encoding"
      },
      {
        "id": 2,
        "title": "Byte-Pair Encoding (BPE) Merge Rules and Frequency Statistics",
        "duration": "45m",
        "topic": "BPE"
      },
      {
        "id": 3,
        "title": "OpenAI tiktoken & HuggingFace Fast Tokenizer Rust Engine",
        "duration": "42m",
        "topic": "tiktoken"
      },
      {
        "id": 4,
        "title": "Special Tokens, BOS/EOS, ChatML Formatting, and Padding Masks",
        "duration": "48m",
        "topic": "Templates"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.94,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 4,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-05-embeddings",
    "code": "ZTAI-05",
    "title": "Zero to AI — Phase 05: Embeddings & High-Dimensional Semantic Spaces",
    "description": "Understand how neural networks map conceptual semantics into dense vector spaces. Covers Word2Vec, GloVe, contextual sentence transformers, contrastive learning (InfoNCE), cosine similarity geometry, multimodal CLIP embeddings, and embedding quality evaluation.",
    "category": "ai",
    "subtopic": "Machine Learning",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 18,
    "sourceUrl": "https://zero-to-ai.dev/05-embeddings",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "Phase 03 Linear Algebra and vector dot products"
    ],
    "learningOutcomes": [
      "Understand dense vs sparse representations and geometric cosine similarity",
      "Train Word2Vec skip-gram architectures with negative sampling",
      "Compute semantic similarity, clustering, and t-SNE / UMAP dimensional projections",
      "Evaluate embedding representations using MTEB benchmarks"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Geometry of Vector Spaces: Dot Products, Norms, and Angular Distance",
        "duration": "44m",
        "topic": "Geometry"
      },
      {
        "id": 2,
        "title": "Word2Vec, Skip-Gram, Continuous Bag-of-Words, and Negative Sampling",
        "duration": "48m",
        "topic": "Word2Vec"
      },
      {
        "id": 3,
        "title": "Sentence Transformers, Siamese Networks, and Triplet Loss",
        "duration": "50m",
        "topic": "Transformers"
      },
      {
        "id": 4,
        "title": "Dimensionality Reduction & Visualization: PCA, t-SNE, and UMAP",
        "duration": "46m",
        "topic": "Visualization"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 5,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-06-neural-networks",
    "code": "ZTAI-06",
    "title": "Zero to AI — Phase 06: Neural Networks from Scratch to Transformers",
    "description": "Build neural architectures from scratch in Python and PyTorch. Covers computational graphs, forward and backward propagation, vanishing/exploding gradients, residual connections, layer normalization, multi-head self-attention, and the complete Transformer decoder.",
    "category": "ai",
    "subtopic": "Machine Learning",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Advanced",
    "durationHours": 50,
    "lectureCount": 36,
    "sourceUrl": "https://zero-to-ai.dev/06-neural-networks",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "Phase 03 Maths",
      "Phase 02 NumPy & PyTorch basics"
    ],
    "learningOutcomes": [
      "Implement an autograd computational graph and backward engine from scratch",
      "Debug training dynamics: weight initialization, learning rate schedules, and gradient clipping",
      "Code scaled dot-product attention, causal masking, and rotary positional embeddings (RoPE)",
      "Assemble a complete decoder-only Transformer language model and generate text"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Micrograd: Building a Scalar Autograd Engine and Backpropagation",
        "duration": "58m",
        "topic": "Autograd"
      },
      {
        "id": 2,
        "title": "Multilayer Perceptrons, Activation Functions (GELU/SwiGLU), and Losses",
        "duration": "54m",
        "topic": "MLP"
      },
      {
        "id": 3,
        "title": "Optimization Dynamics: AdamW, Weight Decay, and Cosine Annealing",
        "duration": "52m",
        "topic": "Optimizers"
      },
      {
        "id": 4,
        "title": "Attention Mechanism: Query, Key, Value Projections and Scaled Dot Products",
        "duration": "62m",
        "topic": "Attention"
      },
      {
        "id": 5,
        "title": "Full Decoder-Only Transformer Architecture from Scratch in PyTorch",
        "duration": "68m",
        "topic": "Transformers"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 6,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-07-vector-databases",
    "code": "ZTAI-07",
    "title": "Zero to AI — Phase 07: Vector Databases & High-Dimensional Search",
    "description": "Architecture and implementation of enterprise vector retrieval engines. Deep-dive into Hierarchical Navigable Small World (HNSW) graphs, Inverted File Index with Product Quantization (IVF-PQ), cosine vs Euclidean indexing, and integration with Chroma, Qdrant, Weaviate, and pgvector.",
    "category": "cs",
    "subtopic": "Database Systems",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 26,
    "lectureCount": 20,
    "sourceUrl": "https://zero-to-ai.dev/07-vector-databases",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "Phase 05 Embeddings",
      "Basic database indexing concepts"
    ],
    "learningOutcomes": [
      "Compare exact k-NN vs approximate nearest neighbors (ANN) index trade-offs",
      "Understand graph-based navigation in HNSW and vector quantization compression (PQ)",
      "Deploy and query ChromaDB, Qdrant, and PostgreSQL with pgvector",
      "Filter hybrid queries combining relational attributes with semantic vector distance"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Nearest Neighbor Problem in High Dimensions and The Curse of Dimensionality",
        "duration": "46m",
        "topic": "ANN"
      },
      {
        "id": 2,
        "title": "HNSW Graph Indexing: Small World Graphs and Multi-Layer Traversal",
        "duration": "52m",
        "topic": "HNSW"
      },
      {
        "id": 3,
        "title": "Inverted File Indexes & Product Quantization (IVF-PQ)",
        "duration": "48m",
        "topic": "Quantization"
      },
      {
        "id": 4,
        "title": "Production Setup: pgvector, Qdrant Cloud, and Hybrid Filtering",
        "duration": "50m",
        "topic": "Production DB"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 7,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-08-rag",
    "code": "ZTAI-08",
    "title": "Zero to AI — Phase 08: Retrieval-Augmented Generation (RAG) Systems",
    "description": "Build production-grade RAG pipelines to ground LLMs in private data. Implements semantic and recursive chunking strategies, dense-sparse hybrid search with BM25, Hypothetical Document Embeddings (HyDE), cross-encoder neural rerankers, contextual compression, and citation grounding.",
    "category": "ai",
    "subtopic": "Natural Language Processing",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 32,
    "lectureCount": 24,
    "sourceUrl": "https://zero-to-ai.dev/08-rag",
    "thumbnailPattern": "nlp-transformer",
    "prerequisites": [
      "Phase 07 Vector Databases",
      "Phase 04 Tokenization"
    ],
    "learningOutcomes": [
      "Engineer semantic chunking pipelines preserving document hierarchical structure",
      "Implement reciprocal rank fusion (RRF) combining BM25 keyword and dense neural search",
      "Apply cross-encoder rerankers to maximize retrieval precision at Top-5",
      "Prevent hallucinations with verifiable source citations and retrieval-faithfulness scoring"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Anatomy of RAG: Ingestion, Chunking, Indexing, and Synthesis",
        "duration": "50m",
        "topic": "RAG Basics"
      },
      {
        "id": 2,
        "title": "Chunking Strategies: Fixed-Size, Recursive, Semantic, and Late Chunking",
        "duration": "52m",
        "topic": "Chunking"
      },
      {
        "id": 3,
        "title": "Hybrid Search: Combining BM25 Lexical with Dense Neural Vectors (RRF)",
        "duration": "55m",
        "topic": "Hybrid Search"
      },
      {
        "id": 4,
        "title": "Advanced Retrieval: Query Expansion, HyDE, and Cross-Encoder Rerankers",
        "duration": "54m",
        "topic": "Rerankers"
      },
      {
        "id": 5,
        "title": "RAG Triad Evaluation: Context Relevance, Groundedness, and Answer Faithfulness",
        "duration": "48m",
        "topic": "Evaluation"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 8,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-09-mlops",
    "code": "ZTAI-09",
    "title": "Zero to AI — Phase 09: MLOps & Production AI Deployment",
    "description": "Transition models from experiments to high-throughput production infrastructure. Covers Docker containerization, asynchronous FastAPI microservices, vLLM engine serving, model registry tracking with MLflow, Prometheus observability, and latency optimization.",
    "category": "cs",
    "subtopic": "Distributed Systems",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Advanced",
    "durationHours": 30,
    "lectureCount": 22,
    "sourceUrl": "https://zero-to-ai.dev/09-mlops",
    "thumbnailPattern": "distributed-nodes",
    "prerequisites": [
      "Phase 06 Neural Networks",
      "Docker and Linux fundamentals"
    ],
    "learningOutcomes": [
      "Containerize AI services with CUDA base images and slim layer caching",
      "Deploy low-latency OpenAI-compatible streaming endpoints with FastAPI and vLLM",
      "Configure Prometheus metrics, token-latency dashboards, and GPU memory monitoring",
      "Set up CI/CD workflows for automated evaluation and canary model deployments"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Docker Containers for Deep Learning: CUDA Runtimes and GPU Passthrough",
        "duration": "52m",
        "topic": "Docker"
      },
      {
        "id": 2,
        "title": "Asynchronous High-Throughput APIs with FastAPI and SSE Streaming",
        "duration": "48m",
        "topic": "FastAPI"
      },
      {
        "id": 3,
        "title": "High-Performance Inference Engines: vLLM PagedAttention Architecture",
        "duration": "56m",
        "topic": "vLLM"
      },
      {
        "id": 4,
        "title": "Observability & Monitoring: TTFT (Time-to-First-Token) and Latency SLOs",
        "duration": "50m",
        "topic": "Monitoring"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.92,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 9,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-11-prompt-engineering",
    "code": "ZTAI-11",
    "title": "Zero to AI — Phase 11: Prompt & Context Engineering",
    "description": "Master the art and science of guiding foundation models. Explores few-shot in-context learning, Chain-of-Thought (CoT), Tree of Thoughts, structured JSON schema output enforcement, prompt caching strategies, DSPy systematic prompt optimization, and system prompt security.",
    "category": "ai",
    "subtopic": "Natural Language Processing",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Introductory",
    "durationHours": 18,
    "lectureCount": 14,
    "sourceUrl": "https://zero-to-ai.dev/11-prompt-engineering",
    "thumbnailPattern": "nlp-transformer",
    "prerequisites": [
      "Curiosity and basic familiarity with interacting with LLMs"
    ],
    "learningOutcomes": [
      "Write deterministic prompts enforcing strict JSON Schema and Pydantic validation",
      "Apply Chain-of-Thought, ReAct, and Self-Consistency prompting patterns",
      "Leverage prompt caching to reduce token latency and API cost by over 80%",
      "Compile self-optimizing prompts programmatically using Stanford DSPy"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Foundations: System vs User Prompts, Context Windows, and Temperature",
        "duration": "38m",
        "topic": "Basics"
      },
      {
        "id": 2,
        "title": "Reasoning Frameworks: Chain-of-Thought (CoT), Least-to-Most, and Plan-and-Solve",
        "duration": "44m",
        "topic": "CoT"
      },
      {
        "id": 3,
        "title": "Constrained Decoding & Structured Outputs: JSON Schema and Outlines",
        "duration": "46m",
        "topic": "Structured Outputs"
      },
      {
        "id": 4,
        "title": "Programmatic Optimization: Stanford DSPy Modules and Teleprompters",
        "duration": "52m",
        "topic": "DSPy"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 11,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-12-finetuning",
    "code": "ZTAI-12",
    "title": "Zero to AI — Phase 12: LLM Fine-Tuning, LoRA & Alignment",
    "description": "Customizing large language models on proprietary data. Covers Parameter-Efficient Fine-Tuning (PEFT), Low-Rank Adaptation (LoRA), 4-bit Quantized QLoRA, dataset curation, Direct Preference Optimization (DPO), and Group Relative Policy Optimization (GRPO).",
    "category": "ai",
    "subtopic": "Machine Learning",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Advanced",
    "durationHours": 36,
    "lectureCount": 26,
    "sourceUrl": "https://zero-to-ai.dev/12-llm-finetuning",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "Phase 06 Neural Networks",
      "PyTorch and HuggingFace Transformers"
    ],
    "learningOutcomes": [
      "Formulate LoRA mathematical matrix rank factorization and gradient updates",
      "Quantize base models with NF4 (NormalFloat4) and fine-tune via QLoRA on single GPUs",
      "Curate synthetic training data and instruction-following conversation datasets",
      "Align model behavior without reward models using Direct Preference Optimization (DPO)"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Full Fine-Tuning vs Parameter-Efficient Adaptation (PEFT)",
        "duration": "50m",
        "topic": "PEFT"
      },
      {
        "id": 2,
        "title": "Low-Rank Adaptation (LoRA): Rank Selection, Alpha Scaling, and Target Modules",
        "duration": "54m",
        "topic": "LoRA"
      },
      {
        "id": 3,
        "title": "QLoRA: 4-bit NormalFloat Quantization and Paged Optimizers",
        "duration": "56m",
        "topic": "QLoRA"
      },
      {
        "id": 4,
        "title": "Preference Optimization: RLHF vs DPO (Direct Preference Optimization)",
        "duration": "58m",
        "topic": "Alignment"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 12,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-13-multimodal",
    "code": "ZTAI-13",
    "title": "Zero to AI — Phase 13: Multimodal AI (Vision, Audio & Video Systems)",
    "description": "Build AI applications combining vision, speech, and text understanding. Covers Vision Transformers (ViT), cross-attention projections, Whisper speech recognition, TTS generation, multimodal document processing, and real-time streaming audio/video reasoning.",
    "category": "ai",
    "subtopic": "Computer Vision",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Advanced",
    "durationHours": 28,
    "lectureCount": 20,
    "sourceUrl": "https://zero-to-ai.dev/13-multimodal",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "Phase 06 Neural Networks",
      "Phase 05 Embeddings"
    ],
    "learningOutcomes": [
      "Understand Vision Transformers (ViT) patch projection and spatial position embeddings",
      "Align image and text embeddings using contrastive multimodal objectives (CLIP)",
      "Deploy automatic speech recognition (ASR) pipelines with OpenAI Whisper",
      "Implement real-time multimodal agents processing visual video feeds and audio streams"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Vision Transformers (ViT): Image Patches, Linear Projections, and Attention",
        "duration": "52m",
        "topic": "ViT"
      },
      {
        "id": 2,
        "title": "Contrastive Language-Image Pretraining (CLIP) and Zero-Shot Classification",
        "duration": "50m",
        "topic": "CLIP"
      },
      {
        "id": 3,
        "title": "Speech & Audio Models: Log-Mel Spectrograms and Whisper ASR",
        "duration": "48m",
        "topic": "Audio"
      },
      {
        "id": 4,
        "title": "Vision-Language Models (VLMs): Cross-Attention Architectures and Document OCR",
        "duration": "54m",
        "topic": "VLMs"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.93,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 13,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-14-local-llms",
    "code": "ZTAI-14",
    "title": "Zero to AI — Phase 14: Local LLMs & Edge Inference (Ollama, llama.cpp, MLX)",
    "description": "Run open-weight models privately on local silicon without third-party cloud APIs. Benchmarking GGUF quantization formats, configuring Ollama, building native C++ llama.cpp bindings, Apple Silicon Apple MLX framework, and local web interfaces.",
    "category": "cs",
    "subtopic": "Operating Systems",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 22,
    "lectureCount": 16,
    "sourceUrl": "https://zero-to-ai.dev/14-local-llms",
    "thumbnailPattern": "os-kernel",
    "prerequisites": [
      "Command-line basics",
      "Phase 01 Python"
    ],
    "learningOutcomes": [
      "Quantize fp16 weights into GGUF formats (Q4_K_M, Q8_0) using llama.cpp",
      "Run and orchestrate local models with Ollama and custom Modelfiles",
      "Optimize unified memory bandwidth on Apple Silicon with the Apple MLX framework",
      "Build fully offline, private air-gapped AI applications"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Open-Weights Revolution: Llama 3, Mistral, Qwen, and DeepSeek",
        "duration": "42m",
        "topic": "Open Weights"
      },
      {
        "id": 2,
        "title": "Quantization Mechanics: Integer Scaling, Outlier Suppression, and GGUF",
        "duration": "48m",
        "topic": "Quantization"
      },
      {
        "id": 3,
        "title": "llama.cpp Deep Dive: CPU SIMD Intrinsics and Metal/CUDA Offloading",
        "duration": "50m",
        "topic": "llama.cpp"
      },
      {
        "id": 4,
        "title": "Apple Silicon Acceleration with MLX: Unified Memory and Unified Tensors",
        "duration": "46m",
        "topic": "Apple MLX"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 14,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-15-agents",
    "code": "ZTAI-15",
    "title": "Zero to AI — Phase 15: AI Agents, MCP & Autonomous Workflows",
    "description": "Develop autonomous agentic systems capable of planning, tool use, and multi-step reasoning. Comprehensive study of Model Context Protocol (MCP), OpenAI Agents SDK, LangGraph cyclic state graphs, ReAct patterns, human-in-the-loop approvals, and multi-agent consensus.",
    "category": "ai",
    "subtopic": "Machine Learning",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Advanced",
    "durationHours": 38,
    "lectureCount": 28,
    "sourceUrl": "https://zero-to-ai.dev/15-ai-agents",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "Phase 11 Prompt Engineering",
      "Phase 08 RAG"
    ],
    "learningOutcomes": [
      "Implement tool calling and structured function invocation protocols",
      "Integrate Anthropic Model Context Protocol (MCP) servers for universal client tooling",
      "Build cyclic state machines and graph-based agent memory in LangGraph",
      "Coordinate multi-agent swarms with supervisor routers and delegated sub-tasks"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Agentic Architectures: ReAct Loops, Plan-and-Execute, and Reflection",
        "duration": "54m",
        "topic": "ReAct"
      },
      {
        "id": 2,
        "title": "Tool Calling Protocols: JSON Schemas, Execution Sandboxes, and Error Recovery",
        "duration": "50m",
        "topic": "Tool Use"
      },
      {
        "id": 3,
        "title": "Model Context Protocol (MCP): Building Extensible Servers and Transports",
        "duration": "58m",
        "topic": "MCP"
      },
      {
        "id": 4,
        "title": "LangGraph & Cyclic State: Checkpointing, Persistence, and Human-in-the-Loop",
        "duration": "60m",
        "topic": "LangGraph"
      },
      {
        "id": 5,
        "title": "Multi-Agent Collaboration: Hierarchical Supervisors and Consensus Voting",
        "duration": "55m",
        "topic": "Multi-Agent"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 15,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-16-eval-safety",
    "code": "ZTAI-16",
    "title": "Zero to AI — Phase 16: Model Evaluation, Benchmarking & Safety",
    "description": "Systematic methodologies to validate AI reliability, prevent regressions, and secure against jailbreaks. Covers LLM-as-a-judge evaluation frameworks, automated unit testing with DeepEval, red-teaming adversarial prompt attacks, bias detection, and content safety filtering.",
    "category": "ai",
    "subtopic": "Machine Learning",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 18,
    "sourceUrl": "https://zero-to-ai.dev/16-model-evaluation",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "Phase 11 Prompt Engineering"
    ],
    "learningOutcomes": [
      "Design reproducible LLM-as-a-judge rubrics with pairwise and point-scale scoring",
      "Implement CI regression test suites measuring hallucination and answer relevance",
      "Execute adversarial red-teaming attacks: prompt injection, jailbreaks, and data extraction",
      "Deploy real-time guardrails and input-output content moderation"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Evaluation Crisis: Why Heuristic Matching (BLEU/ROUGE) Fails for LLMs",
        "duration": "44m",
        "topic": "Metrics"
      },
      {
        "id": 2,
        "title": "LLM-as-a-Judge: Alignment, Position Bias, and Pairwise Grading Rubrics",
        "duration": "52m",
        "topic": "LLM Judge"
      },
      {
        "id": 3,
        "title": "Automated CI/CD Testing: Synthetic Test Datasets and Regression Thresholds",
        "duration": "48m",
        "topic": "Testing"
      },
      {
        "id": 4,
        "title": "Adversarial Red-Teaming: Jailbreaking, Indirect Prompt Injections, and Defenses",
        "duration": "50m",
        "topic": "Safety"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.91,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 16,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "zero-to-ai-30-inference-opt",
    "code": "ZTAI-30",
    "title": "Zero to AI — Phase 30: High-Performance Inference & KV Cache Optimization",
    "description": "Deep dive into hardware-aware LLM serving and acceleration. Explores memory-bandwidth bottlenecks, PagedAttention algorithms in vLLM, FlashAttention-2/3 kernels, speculative decoding, continuous batching, and INT4/FP8 weight-activation quantization.",
    "category": "cs",
    "subtopic": "Distributed Systems",
    "instructor": "Pavan Mudigonda & Open Source Contributors",
    "institution": "Zero to AI",
    "platform": "Zero to AI / GitHub",
    "difficulty": "Advanced",
    "durationHours": 32,
    "lectureCount": 22,
    "sourceUrl": "https://zero-to-ai.dev/30-inference-optimization",
    "thumbnailPattern": "distributed-nodes",
    "prerequisites": [
      "Phase 06 Neural Networks",
      "Phase 09 MLOps"
    ],
    "learningOutcomes": [
      "Diagnose GPU memory bandwidth limits (arithmetic intensity vs memory bound regimes)",
      "Explain how PagedAttention eliminates internal and external KV-cache fragmentation",
      "Implement speculative decoding with small draft models for 2-3x latency speedup",
      "Deploy FP8 / AWQ quantized models with TensorRT-LLM and vLLM"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The LLM Serving Bottleneck: Memory Bandwidth vs Compute (Roofline Model)",
        "duration": "52m",
        "topic": "Roofline"
      },
      {
        "id": 2,
        "title": "FlashAttention & FlashAttention-2: Tiling, SRAM Cache, and Online Softmax",
        "duration": "56m",
        "topic": "FlashAttention"
      },
      {
        "id": 3,
        "title": "PagedAttention & Virtual Memory Paging for KV Cache in vLLM",
        "duration": "58m",
        "topic": "PagedAttention"
      },
      {
        "id": 4,
        "title": "Speculative Decoding, Medusa Heads, and Continuous Batching Scheduling",
        "duration": "54m",
        "topic": "Speculation"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "GitHub Stars: 5.4k+",
    "format": "Complete Courseware",
    "repoOrder": 30,
    "repoSource": "zero-to-ai"
  },
  {
    "id": "ciu-01-algorithmic-complexity",
    "code": "CIU-01",
    "title": "Coding Interview University — Algorithmic Complexity & Big-O Asymptotic Analysis",
    "description": "Mathematical analysis of execution time and space utilization for computational procedures. Covers upper bound Big-O, lower bound Big-Omega, tight bound Big-Theta, little-o, logarithmic reductions, recurrence relations via the Master Theorem, and memory hierarchy cache effects.",
    "category": "cs",
    "subtopic": "Algorithms & Data Structures",
    "instructor": "John Washam (Amazon SDE)",
    "institution": "Coding Interview University",
    "platform": "Coding Interview University / GitHub",
    "difficulty": "Introductory",
    "durationHours": 25,
    "lectureCount": 16,
    "sourceUrl": "https://github.com/jwasham/coding-interview-university#algorithmic-complexity--big-o--asymptotic-analysis",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Basic high school algebra",
      "Introductory programming fundamentals"
    ],
    "learningOutcomes": [
      "Derive asymptotic growth bounds for linear, logarithmic, polynomial, and exponential functions",
      "Solve recurrence trees and Master Theorem cases for recursive divide-and-conquer algorithms",
      "Analyze space complexity including call-stack frames and heap allocations",
      "Distinguish theoretical Big-O from CPU instruction pipeline and cache locality effects"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Asymptotic Notation: Big-O, Big-Omega, and Big-Theta Formal Definitions",
        "duration": "45m",
        "topic": "Big-O"
      },
      {
        "id": 2,
        "title": "Orders of Growth: Constant, Logarithmic, Linear, and Quadratic Curves",
        "duration": "40m",
        "topic": "Growth Rates"
      },
      {
        "id": 3,
        "title": "Recurrence Relations and The Master Theorem",
        "duration": "50m",
        "topic": "Recurrences"
      },
      {
        "id": 4,
        "title": "Space Complexity, Stack Frames, and Amortized Analysis",
        "duration": "48m",
        "topic": "Space"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "GitHub Stars: 320k+",
    "format": "Complete Courseware",
    "repoOrder": 1,
    "repoSource": "coding-interview-university"
  },
  {
    "id": "ciu-02-linear-data-structures",
    "code": "CIU-02",
    "title": "Coding Interview University — Linear Data Structures (Arrays, Linked Lists, Stacks & Queues)",
    "description": "Low-level memory layout, pointer mechanics, and structural implementations of fundamental linear containers. Covers dynamic vector resizing amortization, singly and doubly linked lists with sentinel nodes, LIFO stacks, FIFO queues, and ring buffers in C and Python.",
    "category": "cs",
    "subtopic": "Algorithms & Data Structures",
    "instructor": "John Washam (Amazon SDE)",
    "institution": "Coding Interview University",
    "platform": "Coding Interview University / GitHub",
    "difficulty": "Introductory",
    "durationHours": 32,
    "lectureCount": 20,
    "sourceUrl": "https://github.com/jwasham/coding-interview-university#data-structures",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "Pointers and memory allocation basics"
    ],
    "learningOutcomes": [
      "Implement dynamic resizable arrays with geometric capacity doubling and amortized O(1) append",
      "Build singly and doubly linked lists with cycle detection (Floyd tortoise and hare)",
      "Construct bounded lock-free circular ring queues and LIFO stacks",
      "Optimize pointer dereferencing for modern CPU L1/L2 cache lines"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Dynamic Arrays: Capacity Scaling, Amortized Time, and Pointer Arithmetic",
        "duration": "50m",
        "topic": "Arrays"
      },
      {
        "id": 2,
        "title": "Linked Lists: Singly, Doubly, Sentinel Nodes, and Reverse In-Place",
        "duration": "55m",
        "topic": "Linked Lists"
      },
      {
        "id": 3,
        "title": "Stack Implementations: Array-Backed vs Linked-List Backed",
        "duration": "42m",
        "topic": "Stacks"
      },
      {
        "id": 4,
        "title": "Queues and Deques: Circular Ring Buffers and Monotonic Deque",
        "duration": "48m",
        "topic": "Queues"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "GitHub Stars: 320k+",
    "format": "Complete Courseware",
    "repoOrder": 2,
    "repoSource": "coding-interview-university"
  },
  {
    "id": "ciu-03-hash-tables",
    "code": "CIU-03",
    "title": "Coding Interview University — Hash Tables, Hash Functions & Collision Resolution",
    "description": "Designing constant-time key-value retrieval structures from scratch. Covers universal hashing, cryptographic vs non-cryptographic hash functions, collision resolution via separate chaining, open addressing with linear and quadratic probing, and robin hood hashing.",
    "category": "cs",
    "subtopic": "Algorithms & Data Structures",
    "instructor": "John Washam (Amazon SDE)",
    "institution": "Coding Interview University",
    "platform": "Coding Interview University / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 28,
    "lectureCount": 18,
    "sourceUrl": "https://github.com/jwasham/coding-interview-university#hash-table",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "CIU-02 Linear Data Structures"
    ],
    "learningOutcomes": [
      "Design high-dispersion hash functions avoiding pathological clustering",
      "Implement separate chaining with dynamically rebalanced buckets",
      "Execute open addressing with linear probing, tombstone markers, and Robin Hood displacement",
      "Benchmark load factor thresholds and dynamic table re-hashing performance"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Hash Functions: Division Method, Multiplication Method, and MurmurHash",
        "duration": "48m",
        "topic": "Hash Functions"
      },
      {
        "id": 2,
        "title": "Collision Resolution: Separate Chaining and Linked Buckets",
        "duration": "52m",
        "topic": "Chaining"
      },
      {
        "id": 3,
        "title": "Open Addressing: Linear Probing, Quadratic Probing, and Double Hashing",
        "duration": "56m",
        "topic": "Open Addressing"
      },
      {
        "id": 4,
        "title": "Dynamic Resizing, Load Factors, and Tombstone Deletion Protocol",
        "duration": "50m",
        "topic": "Resizing"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "GitHub Stars: 320k+",
    "format": "Complete Courseware",
    "repoOrder": 3,
    "repoSource": "coding-interview-university"
  },
  {
    "id": "ciu-04-trees-binary-search",
    "code": "CIU-04",
    "title": "Coding Interview University — Trees, Binary Search Trees & Balanced Invariants",
    "description": "Hierarchical nonlinear data structures and logarithmic search topologies. Covers recursive tree traversals (preorder, inorder, postorder, level-order BFS), binary search tree insertions, deletions, successor queries, and balancing rotations in AVL and Red-Black trees.",
    "category": "cs",
    "subtopic": "Algorithms & Data Structures",
    "instructor": "John Washam (Amazon SDE)",
    "institution": "Coding Interview University",
    "platform": "Coding Interview University / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 36,
    "lectureCount": 24,
    "sourceUrl": "https://github.com/jwasham/coding-interview-university#trees",
    "thumbnailPattern": "discrete-math",
    "prerequisites": [
      "Recursion and pointer references"
    ],
    "learningOutcomes": [
      "Construct recursive and iterative tree traversals using explicit stacks and Morris traversal",
      "Implement BST node insertion, two-child node deletion, and in-order predecessor/successor search",
      "Understand AVL height invariants and single/double left-right balancing rotations",
      "Explore Red-Black tree color-flip invariants and 2-3-4 tree isomorphism"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Binary Tree Definitions: Depth, Height, Fullness, and Completeness",
        "duration": "46m",
        "topic": "Tree Basics"
      },
      {
        "id": 2,
        "title": "Traversals: Preorder, Inorder, Postorder, and Breadth-First Level Order",
        "duration": "52m",
        "topic": "Traversals"
      },
      {
        "id": 3,
        "title": "Binary Search Trees (BST): Lookup, Insertion, and Deletion Cases",
        "duration": "58m",
        "topic": "BST"
      },
      {
        "id": 4,
        "title": "Balanced Search Trees: AVL Rotations and Red-Black Tree Properties",
        "duration": "64m",
        "topic": "Balanced Trees"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "GitHub Stars: 320k+",
    "format": "Complete Courseware",
    "repoOrder": 4,
    "repoSource": "coding-interview-university"
  },
  {
    "id": "ciu-05-heaps-priority-queues",
    "code": "CIU-05",
    "title": "Coding Interview University — Binary Heaps, Priority Queues & Heap Sort",
    "description": "Complete binary tree representations encoded in flat contiguous arrays. In-depth study of min-heaps, max-heaps, sift-up, sift-down heapify operations in linear time O(n), priority queue scheduling abstractions, and in-place Heapsort.",
    "category": "cs",
    "subtopic": "Algorithms & Data Structures",
    "instructor": "John Washam (Amazon SDE)",
    "institution": "Coding Interview University",
    "platform": "Coding Interview University / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 24,
    "lectureCount": 16,
    "sourceUrl": "https://github.com/jwasham/coding-interview-university#heap--priority-queue--binary-heap",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "CIU-02 Linear Data Structures"
    ],
    "learningOutcomes": [
      "Map complete binary tree nodes to flat array indices (2i+1, 2i+2)",
      "Execute bottom-up O(n) heap construction using sift-down operations",
      "Implement priority queue abstractions for Dijkstra and A* pathfinding",
      "Perform in-place Heapsort with zero auxiliary space allocation"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Binary Heap Concept & Array Representation Invariants",
        "duration": "44m",
        "topic": "Heap Basics"
      },
      {
        "id": 2,
        "title": "Sift-Up and Sift-Down: Insert, Extract-Min/Max, and Decrease-Key",
        "duration": "50m",
        "topic": "Heap Operations"
      },
      {
        "id": 3,
        "title": "Linear Time Build-Heap Algorithm Proof and Complexity Analysis",
        "duration": "46m",
        "topic": "Build Heap"
      },
      {
        "id": 4,
        "title": "Heapsort: In-Place Sorting Algorithm Implementation",
        "duration": "48m",
        "topic": "Heapsort"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "GitHub Stars: 320k+",
    "format": "Complete Courseware",
    "repoOrder": 5,
    "repoSource": "coding-interview-university"
  },
  {
    "id": "ciu-06-sorting-searching-divide-conquer",
    "code": "CIU-06",
    "title": "Coding Interview University — Sorting, Searching & Divide-and-Conquer",
    "description": "Comprehensive study of comparison-based and non-comparison sorting paradigms. Implements Quicksort with median-of-three partitioning, Mergesort with linked-list optimizations, Binary Search with boundary invariants, and linear-time Radix and Counting Sort.",
    "category": "cs",
    "subtopic": "Algorithms & Data Structures",
    "instructor": "John Washam (Amazon SDE)",
    "institution": "Coding Interview University",
    "platform": "Coding Interview University / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 34,
    "lectureCount": 22,
    "sourceUrl": "https://github.com/jwasham/coding-interview-university#sorting",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "CIU-01 Algorithmic Complexity"
    ],
    "learningOutcomes": [
      "Implement stable Mergesort and analyze O(n log n) recursive recursion tree",
      "Construct Quicksort with Hoare vs Lomuto partitioning and worst-case avoidance",
      "Write bug-free Binary Search with precise left/right pointer termination invariants",
      "Sort integer datasets in linear O(n) time using Counting Sort and Radix Sort"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Binary Search: Exact Match, Lower Bound, Upper Bound, and Rotated Arrays",
        "duration": "50m",
        "topic": "Binary Search"
      },
      {
        "id": 2,
        "title": "Mergesort: Divide-and-Conquer, Stability, and External Sorting",
        "duration": "54m",
        "topic": "Mergesort"
      },
      {
        "id": 3,
        "title": "Quicksort: Partitioning Schemes, Median-of-Three, and Dual-Pivot",
        "duration": "58m",
        "topic": "Quicksort"
      },
      {
        "id": 4,
        "title": "Non-Comparison Sorting: Counting Sort, Radix Sort, and Bucket Sort",
        "duration": "48m",
        "topic": "Radix Sort"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "GitHub Stars: 320k+",
    "format": "Complete Courseware",
    "repoOrder": 6,
    "repoSource": "coding-interview-university"
  },
  {
    "id": "ciu-07-graphs-traversal-shortest-path",
    "code": "CIU-07",
    "title": "Coding Interview University — Graph Algorithms, Shortest Paths & Spanning Trees",
    "description": "Representing complex relational networks with adjacency lists and matrices. Covers Breadth-First Search (BFS), Depth-First Search (DFS), topological sorting, cycle detection, Dijkstra algorithm with priority queues, Bellman-Ford, and Minimum Spanning Trees (Prim, Kruskal).",
    "category": "cs",
    "subtopic": "Algorithms & Data Structures",
    "instructor": "John Washam (Amazon SDE)",
    "institution": "Coding Interview University",
    "platform": "Coding Interview University / GitHub",
    "difficulty": "Advanced",
    "durationHours": 42,
    "lectureCount": 26,
    "sourceUrl": "https://github.com/jwasham/coding-interview-university#graphs",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "CIU-05 Heaps & Priority Queues",
      "CIU-02 Linear Data Structures"
    ],
    "learningOutcomes": [
      "Choose optimal graph representations (adjacency list vs adjacency matrix)",
      "Traverse graphs using BFS for shortest unweighted path and DFS for connected components",
      "Sort directed acyclic graphs topologically with Kahn algorithm and DFS discovery timestamps",
      "Compute single-source shortest paths using Dijkstra and Minimum Spanning Trees via Kruskal Union-Find"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Graph Representations, Adjacency Lists, Edge Lists, and Matrices",
        "duration": "46m",
        "topic": "Graph Basics"
      },
      {
        "id": 2,
        "title": "BFS & DFS: Connected Components, Cycle Detection, and Bipartite Testing",
        "duration": "54m",
        "topic": "Traversals"
      },
      {
        "id": 3,
        "title": "Topological Sort: Kahn Algorithm and Post-Order DFS Reversal",
        "duration": "48m",
        "topic": "Topological Sort"
      },
      {
        "id": 4,
        "title": "Shortest Path Algorithms: Dijkstra with Min-Heaps and Bellman-Ford",
        "duration": "60m",
        "topic": "Shortest Path"
      },
      {
        "id": 5,
        "title": "Minimum Spanning Trees: Disjoint-Set Union-Find (DSU) and Kruskal Algorithm",
        "duration": "55m",
        "topic": "MST"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "GitHub Stars: 320k+",
    "format": "Complete Courseware",
    "repoOrder": 7,
    "repoSource": "coding-interview-university"
  },
  {
    "id": "ciu-08-dynamic-programming",
    "code": "CIU-08",
    "title": "Coding Interview University — Recursion, Dynamic Programming & Memoization",
    "description": "Overcoming combinatorial search spaces using optimal substructure and overlapping subproblems. Explores top-down memoization, bottom-up tabulation, state space transition modeling, DAG shortest path equivalence, and 0/1 Knapsack variations.",
    "category": "cs",
    "subtopic": "Algorithms & Data Structures",
    "instructor": "John Washam (Amazon SDE)",
    "institution": "Coding Interview University",
    "platform": "Coding Interview University / GitHub",
    "difficulty": "Advanced",
    "durationHours": 38,
    "lectureCount": 24,
    "sourceUrl": "https://github.com/jwasham/coding-interview-university#dynamic-programming",
    "thumbnailPattern": "algorithms-graph",
    "prerequisites": [
      "CIU-01 Algorithmic Complexity",
      "Recursion fundamentals"
    ],
    "learningOutcomes": [
      "Identify overlapping subproblems and optimal substructure properties in computational problems",
      "Convert recursive exponential solutions into polynomial time via top-down memoization",
      "Formulate bottom-up 1D and 2D DP state tables with memory rolling optimizations",
      "Solve canonical DP problems: 0/1 Knapsack, Longest Common Subsequence (LCS), and Edit Distance"
    ],
    "modules": [
      {
        "id": 1,
        "title": "From Recursion to Memoization: The Fibonacci and Grid Traveler Models",
        "duration": "48m",
        "topic": "Memoization"
      },
      {
        "id": 2,
        "title": "Bottom-Up Tabulation: State Definition, Base Cases, and Transitions",
        "duration": "52m",
        "topic": "Tabulation"
      },
      {
        "id": 3,
        "title": "Subsequence and Substring DP: Longest Increasing Subsequence & LCS",
        "duration": "58m",
        "topic": "Subsequences"
      },
      {
        "id": 4,
        "title": "Knapsack Variations: 0/1 Knapsack, Unbounded Knapsack, and Target Sum",
        "duration": "56m",
        "topic": "Knapsack"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "GitHub Stars: 320k+",
    "format": "Complete Courseware",
    "repoOrder": 8,
    "repoSource": "coding-interview-university"
  },
  {
    "id": "ciu-09-system-design-scalability",
    "code": "CIU-09",
    "title": "Coding Interview University — System Design, Scalability & Large-Scale Data Handling",
    "description": "Architecting web-scale distributed systems that handle millions of requests per second. Covers DNS routing, load balancing, horizontal vs vertical scaling, consistent hashing, caching layers (Redis/Memcached), message queues (Kafka), database sharding, and CAP theorem trade-offs.",
    "category": "cs",
    "subtopic": "Distributed Systems",
    "instructor": "John Washam (Amazon SDE)",
    "institution": "Coding Interview University",
    "platform": "Coding Interview University / GitHub",
    "difficulty": "Advanced",
    "durationHours": 45,
    "lectureCount": 28,
    "sourceUrl": "https://github.com/jwasham/coding-interview-university#system-design-scalability-data-handling",
    "thumbnailPattern": "distributed-nodes",
    "prerequisites": [
      "Basic networking and relational database concepts"
    ],
    "learningOutcomes": [
      "Design fault-tolerant tiered web architectures with load balancers and reverse proxies",
      "Implement consistent hashing rings for distributed caching and database partition routing",
      "Choose appropriate database paradigms (SQL ACID vs NoSQL eventual consistency)",
      "Design real-world scalable systems: URL shortener, distributed rate limiter, and news feed"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Scalability Fundamentals: Horizontal vs Vertical Scaling, Latency, and Throughput",
        "duration": "50m",
        "topic": "Scalability"
      },
      {
        "id": 2,
        "title": "Load Balancing & Reverse Proxies: Layer 4 vs Layer 7 Routing",
        "duration": "46m",
        "topic": "Load Balancing"
      },
      {
        "id": 3,
        "title": "Caching Strategies: Write-Through, Write-Back, LRU Eviction, and Redis",
        "duration": "54m",
        "topic": "Caching"
      },
      {
        "id": 4,
        "title": "Distributed Data: Sharding, Replication, Consensus, and The CAP Theorem",
        "duration": "58m",
        "topic": "Distributed Data"
      },
      {
        "id": 5,
        "title": "Asynchronous Messaging: Queues, Publish-Subscribe, and Kafka Event Streams",
        "duration": "52m",
        "topic": "Messaging"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "GitHub Stars: 320k+",
    "format": "Complete Courseware",
    "repoOrder": 9,
    "repoSource": "coding-interview-university"
  },
  {
    "id": "ciu-10-bit-manipulation-low-level",
    "code": "CIU-10",
    "title": "Coding Interview University — Bitwise Manipulation, Floating Point & Memory Architecture",
    "description": "Bit-level arithmetic, low-level CPU registers, and binary encoding tricks. Covers two complement integer arithmetic, bit masks, bitwise shifts, Brian Kernighan bit-counting algorithm, IEEE 754 floating-point standards, and memory endianness.",
    "category": "cs",
    "subtopic": "Operating Systems",
    "instructor": "John Washam (Amazon SDE)",
    "institution": "Coding Interview University",
    "platform": "Coding Interview University / GitHub",
    "difficulty": "Intermediate",
    "durationHours": 22,
    "lectureCount": 15,
    "sourceUrl": "https://github.com/jwasham/coding-interview-university#bitwise-operations",
    "thumbnailPattern": "os-kernel",
    "prerequisites": [
      "Binary and hexadecimal representation"
    ],
    "learningOutcomes": [
      "Master bitwise operators: AND, OR, XOR, NOT, and arithmetic/logical shifts",
      "Apply bit masks to set, clear, toggle, and isolate specific bit positions in O(1)",
      "Understand two complement signed integer wrap-around and integer overflow defenses",
      "Deconstruct IEEE 754 single and double precision floating point sign, exponent, and mantissa"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Bitwise Fundamentals: Logical AND, OR, XOR, and Bit Shifts in C/Python",
        "duration": "42m",
        "topic": "Bitwise Basics"
      },
      {
        "id": 2,
        "title": "Two Complement Arithmetic, Sign Bits, and Overflow Edge Cases",
        "duration": "46m",
        "topic": "Two Complement"
      },
      {
        "id": 3,
        "title": "Bit Twiddling Hacks: Counting Set Bits, Power of Two Detection, and XOR Swaps",
        "duration": "50m",
        "topic": "Bit Tricks"
      },
      {
        "id": 4,
        "title": "Computer Architecture: Endianness, Memory Alignment, and IEEE 754 Floats",
        "duration": "48m",
        "topic": "Low-Level"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "GitHub Stars: 320k+",
    "format": "Complete Courseware",
    "repoOrder": 10,
    "repoSource": "coding-interview-university"
  },
  {
    "id": "aifs-00-tooling-setup",
    "code": "AIFS-00",
    "title": "AI Engineering from Scratch — Phase 0: Setup, Tooling & Modern AI Dev Environment",
    "description": "Setting up high-performance developer environments for engineering modern AI systems. Hands-on configuration with Python 3.11+, Rust toolchains, UV package management, GPU driver passthrough, CUDA runtime diagnostics, and interactive testing harnesses across 13 core lessons.",
    "category": "cs",
    "subtopic": "Foundations of Computing",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Introductory",
    "durationHours": 20,
    "lectureCount": 13,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/00-setup-and-tooling/01-dev-environment",
    "thumbnailPattern": "os-kernel",
    "prerequisites": [
      "Basic command line familiarity",
      "Git and modern code editor setup"
    ],
    "learningOutcomes": [
      "Configure reproducible AI development environments using UV and isolated virtualenvs",
      "Verify CUDA driver installations, memory bandwidth limits, and tensor core availability",
      "Set up local test runners and automated grading harnesses for algorithmic lessons",
      "Install and invoke AI coding agent skills across Claude Code, Cursor, and Codex hosts"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Dev Environment Setup: Python 3.11+, UV, and Rust Toolchain",
        "duration": "45m",
        "topic": "Setup"
      },
      {
        "id": 2,
        "title": "GPU Acceleration: CUDA Runtimes, PyTorch Tensors, and Metal Acceleration",
        "duration": "50m",
        "topic": "CUDA"
      },
      {
        "id": 3,
        "title": "Testing Harnesses: Automated Graders, Starters, and Reference Solutions",
        "duration": "42m",
        "topic": "Graders"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 0,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-01-math-foundations",
    "code": "AIFS-01",
    "title": "AI Engineering from Scratch — Phase 1: Mathematical Foundations for AI via Code",
    "description": "Intuition behind every AI algorithm through runnable code across 22 lessons. Vector spaces, linear transformations, automatic differentiation with computational graphs, multivariate calculus, probability distributions, Bayes theorem, entropy, KL divergence, and SVD in Python and Julia.",
    "category": "math",
    "subtopic": "Linear Algebra",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Intermediate",
    "durationHours": 38,
    "lectureCount": 22,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/01-math-foundations/01-linear-algebra-vectors",
    "thumbnailPattern": "linear-algebra",
    "prerequisites": [
      "High school mathematics",
      "Introductory Python"
    ],
    "learningOutcomes": [
      "Implement vector dot products, matrix multiplications, and orthogonal projections from scratch",
      "Construct a scalar automatic differentiation engine with tape-based backward propagation",
      "Compute information entropy, mutual information, and Kullback-Leibler (KL) divergence",
      "Perform Singular Value Decomposition (SVD) and low-rank matrix approximation"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Linear Algebra: Vectors, Linear Maps, Dot Products, and Orthogonality",
        "duration": "50m",
        "topic": "Vectors"
      },
      {
        "id": 2,
        "title": "Calculus for ML: Analytical Derivatives, Partial Gradients, and Chain Rule",
        "duration": "54m",
        "topic": "Gradients"
      },
      {
        "id": 3,
        "title": "Automatic Differentiation: Forward vs Reverse Mode Autodiff from Scratch",
        "duration": "58m",
        "topic": "Autodiff"
      },
      {
        "id": 4,
        "title": "Optimization: Loss Landscapes, Gradient Descent Family, Momentum, and Adam",
        "duration": "56m",
        "topic": "Optimization"
      },
      {
        "id": 5,
        "title": "Information Theory: Shannon Entropy, Cross-Entropy, and KL Divergence",
        "duration": "52m",
        "topic": "Entropy"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 1,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-02-ml-fundamentals",
    "code": "AIFS-02",
    "title": "AI Engineering from Scratch — Phase 2: Machine Learning Fundamentals & Systems",
    "description": "The backbone of production AI across 21 lessons. Build linear and logistic regression, decision trees, random forests, and SVMs from scratch. Covers feature engineering pipelines, cross-validation, data drift, concept drift detection, and production feature store architectures.",
    "category": "cs",
    "subtopic": "Database Systems",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Intermediate",
    "durationHours": 36,
    "lectureCount": 21,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/02-ml-fundamentals/01-what-is-machine-learning",
    "thumbnailPattern": "data-systems",
    "prerequisites": [
      "AIFS-01 Math Foundations"
    ],
    "learningOutcomes": [
      "Derive closed-form OLS normal equations and gradient-descent regression from scratch",
      "Build CART decision trees with recursive Gini impurity splitting and post-pruning",
      "Formulate SVM maximum-margin hyperplanes and kernel trick projections",
      "Detect covariate shift, concept drift, and training-serving skew in production systems"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Supervised Learning: Linear and Logistic Regression from Pure Mathematical First Principles",
        "duration": "52m",
        "topic": "Regression"
      },
      {
        "id": 2,
        "title": "Nonlinear Models: Decision Trees, Random Forests, and Gradient Boosted Trees",
        "duration": "56m",
        "topic": "Trees"
      },
      {
        "id": 3,
        "title": "Model Evaluation: Precision, Recall, ROC-AUC, F1, and K-Fold Validation",
        "duration": "48m",
        "topic": "Evaluation"
      },
      {
        "id": 4,
        "title": "Production ML: Feature Stores, Data Drift Detection, and System Architecture",
        "duration": "54m",
        "topic": "Production ML"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.95,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 2,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-03-deep-learning-core",
    "code": "AIFS-03",
    "title": "AI Engineering from Scratch — Phase 3: Deep Learning Core & Mini-Framework from Scratch",
    "description": "Neural networks from first principles without external frameworks across 13 lessons. Build perceptrons, multilayer perceptrons, scalar backpropagation engines, custom optimizers (SGD, AdamW), activation derivatives (ReLU, GELU), and your own miniature autograd tensor framework.",
    "category": "ai",
    "subtopic": "Machine Learning",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Advanced",
    "durationHours": 34,
    "lectureCount": 13,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/03-deep-learning-core/01-the-perceptron",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "AIFS-01 Math Foundations",
      "Matrix multiplication in Python"
    ],
    "learningOutcomes": [
      "Build a computational graph with topological sorting and backward gradient flow",
      "Derive and program forward and backward passes for Linear, ReLU, Sigmoid, and GELU layers",
      "Implement AdamW optimizer with decoupled weight decay from first principles",
      "Assemble a complete mini-PyTorch clone capable of training multi-layer neural networks"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Perceptron & Multi-Layer Networks: Forward Tensor Transformations",
        "duration": "50m",
        "topic": "Perceptron"
      },
      {
        "id": 2,
        "title": "Backpropagation from Scratch: Computational Graphs and Gradient Accumulation",
        "duration": "58m",
        "topic": "Backpropagation"
      },
      {
        "id": 3,
        "title": "Modern Optimizers: SGD with Momentum, RMSprop, Adam, and AdamW",
        "duration": "54m",
        "topic": "Optimizers"
      },
      {
        "id": 4,
        "title": "Build Your Own Mini Deep Learning Framework: Autograd Engine and Tensor Classes",
        "duration": "64m",
        "topic": "Mini Framework"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 3,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-04-computer-vision",
    "code": "AIFS-04",
    "title": "AI Engineering from Scratch — Phase 4: Computer Vision, Spatial Models & Diffusion",
    "description": "From raw pixels to visual intelligence across 28 lessons. Convolutions from scratch, LeNet to ResNet, YOLO real-time object detection, U-Net semantic segmentation, latent diffusion generative models, and Vision Transformers (ViT).",
    "category": "ai",
    "subtopic": "Computer Vision",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Advanced",
    "durationHours": 46,
    "lectureCount": 28,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/04-computer-vision/01-image-fundamentals",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "AIFS-03 Deep Learning Core"
    ],
    "learningOutcomes": [
      "Code 2D convolution kernels with stride, padding, and dilation from scratch in Python",
      "Implement ResNet residual skip connections preventing gradient vanishing",
      "Build YOLO bounding box regression, anchor boxes, and Non-Maximum Suppression (NMS)",
      "Construct U-Net encoder-decoder architectures with skip connections for segmentation",
      "Understand forward diffusion noise schedules and reverse denoising U-Net sampling"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Image Fundamentals & Convolutions from Scratch: Feature Maps and Stride",
        "duration": "52m",
        "topic": "Convolutions"
      },
      {
        "id": 2,
        "title": "Deep CNNs: LeNet, AlexNet, VGG, and ResNet Residual Connections",
        "duration": "56m",
        "topic": "ResNet"
      },
      {
        "id": 3,
        "title": "Object Detection: YOLO Architecture, Loss Functions, and NMS",
        "duration": "60m",
        "topic": "YOLO"
      },
      {
        "id": 4,
        "title": "Generative Vision: Latent Diffusion Models and DDPM Denoising Steps",
        "duration": "62m",
        "topic": "Diffusion"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 4,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-07-transformers-deep-dive",
    "code": "AIFS-07",
    "title": "AI Engineering from Scratch — Phase 7: Transformers Deep Dive & Attention Kernels",
    "description": "The architecture that revolutionized modern AI across 16 lessons. Implements scaled dot-product attention, multi-head attention, rotary positional embeddings (RoPE), SwiGLU feed-forward projections, RMSNorm, and KV-cache matrix acceleration.",
    "category": "ai",
    "subtopic": "Machine Learning",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Advanced",
    "durationHours": 32,
    "lectureCount": 16,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/07-transformers-deep-dive/01-why-attention",
    "thumbnailPattern": "nlp-transformer",
    "prerequisites": [
      "AIFS-03 Deep Learning Core",
      "Matrix multiplication mechanics"
    ],
    "learningOutcomes": [
      "Derive and code scaled dot-product attention Query-Key-Value matrix multiplications",
      "Program causal masking ensuring future token information leakage is prohibited",
      "Implement Rotary Positional Embeddings (RoPE) in complex 2D vector space",
      "Construct pre-layer RMSNorm and SwiGLU gated activation feed-forward networks",
      "Implement autoregressive KV-caching eliminating redundant past token recomputations"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Self-Attention from Scratch: Q, K, V Projections and Scaled Dot-Product",
        "duration": "54m",
        "topic": "Self-Attention"
      },
      {
        "id": 2,
        "title": "Multi-Head Attention (MHA), Multi-Query (MQA), and Grouped-Query Attention (GQA)",
        "duration": "58m",
        "topic": "Attention Variants"
      },
      {
        "id": 3,
        "title": "Positional Encodings: Absolute Sinusoidal, Learned, and Rotary (RoPE)",
        "duration": "52m",
        "topic": "RoPE"
      },
      {
        "id": 4,
        "title": "KV-Caching Mechanics & Autoregressive Sequence Generation Acceleration",
        "duration": "56m",
        "topic": "KV Cache"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 7,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-10-llms-from-scratch",
    "code": "AIFS-10",
    "title": "AI Engineering from Scratch — Phase 10: LLMs from Scratch (Architecture & Training)",
    "description": "Build, train, and understand large language models across 24 lessons. Implements Byte-Pair Encoding tokenizers, causal transformer decoder loops, loss computation, weight initialization, autoregressive text generation, and temperature/top-p sampling.",
    "category": "ai",
    "subtopic": "Natural Language Processing",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Advanced",
    "durationHours": 42,
    "lectureCount": 24,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/10-llms-from-scratch/01-llm-anatomy",
    "thumbnailPattern": "nlp-transformer",
    "prerequisites": [
      "AIFS-07 Transformers Deep Dive"
    ],
    "learningOutcomes": [
      "Assemble a complete decoder-only large language model from scratch in PyTorch",
      "Train Byte-Pair Encoding (BPE) vocabularies and manage token encoding/decoding tables",
      "Compute cross-entropy next-token prediction loss over batch token sequences",
      "Implement nucleus (top-p), top-k, temperature, and repetition penalty sampling algorithms"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Anatomy of an LLM: Embeddings, Layer Stacks, and Language Model Heads",
        "duration": "52m",
        "topic": "Anatomy"
      },
      {
        "id": 2,
        "title": "Tokenization Engine: Training Custom BPE Tokenizer from Scratch",
        "duration": "56m",
        "topic": "Tokenization"
      },
      {
        "id": 3,
        "title": "Training Pipeline: Data Loading, Next-Token Cross-Entropy, and Gradient Clipping",
        "duration": "60m",
        "topic": "Training"
      },
      {
        "id": 4,
        "title": "Sampling Strategies: Temperature, Top-K, Top-P Nucleus, and Min-P Decoding",
        "duration": "50m",
        "topic": "Sampling"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 10,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-11-llm-engineering",
    "code": "AIFS-11",
    "title": "AI Engineering from Scratch — Phase 11: Production LLM Engineering & RAG Pipelines",
    "description": "Putting foundation models to work in production across 17 lessons. Implements advanced prompt engineering, structured schema validation, semantic document chunking, hybrid retrieval algorithms, reciprocal rank fusion, and retrieval evaluation labs.",
    "category": "ai",
    "subtopic": "Natural Language Processing",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Intermediate",
    "durationHours": 32,
    "lectureCount": 17,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/11-llm-engineering/01-prompt-engineering",
    "thumbnailPattern": "nlp-transformer",
    "prerequisites": [
      "Basic familiarity with LLM APIs and Python"
    ],
    "learningOutcomes": [
      "Write robust system prompts with strict JSON Schema output constraints and Pydantic validation",
      "Build chunking strategies: fixed size, sliding window, and semantic boundary detection",
      "Combine BM25 lexical keyword search with dense neural embeddings using Reciprocal Rank Fusion",
      "Build the hands-on Retrieval Evaluation Lab to detect ranking regressions and measure NDCG"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Prompt Engineering from Scratch: Context Windows, Few-Shot In-Context Learning",
        "duration": "48m",
        "topic": "Prompts"
      },
      {
        "id": 2,
        "title": "Structured Outputs & Grammar-Constrained Decoding",
        "duration": "52m",
        "topic": "Structured Outputs"
      },
      {
        "id": 3,
        "title": "RAG Pipelines: Ingestion, Chunking, Vector Storage, and Reranking",
        "duration": "58m",
        "topic": "RAG"
      },
      {
        "id": 4,
        "title": "Retrieval Evaluation Lab: Ranking Metrics (MRR, NDCG@K) and Regression Checks",
        "duration": "54m",
        "topic": "Project Lab"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.97,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 11,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-13-tools-and-mcp",
    "code": "AIFS-13",
    "title": "AI Engineering from Scratch — Phase 13: Tools, Protocols & Model Context Protocol (MCP)",
    "description": "The interfaces between AI models and real-world tools across 45 lessons. Detailed implementation of Model Context Protocol (MCP) clients and servers, JSON-RPC transports, SSE streams, tool schema design, permission barriers, and Rust security firewalls.",
    "category": "cs",
    "subtopic": "Distributed Systems",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Advanced",
    "durationHours": 48,
    "lectureCount": 45,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/13-tools-and-protocols/01-why-tools",
    "thumbnailPattern": "distributed-nodes",
    "prerequisites": [
      "Async Python or TypeScript",
      "JSON-RPC fundamentals"
    ],
    "learningOutcomes": [
      "Design idempotent tool call schemas with parameter validation and fail-safe recovery",
      "Implement Anthropic Model Context Protocol (MCP) servers and clients over stdio and SSE",
      "Build the Tool Call Firewall in Rust to validate caller roles and enforce single-use approvals",
      "Manage tool discovery, dynamic capability negotiation, and context serialization"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Tool Schema Design: JSON Schema Specifications and Parameter Type Enforcing",
        "duration": "50m",
        "topic": "Tool Schema"
      },
      {
        "id": 2,
        "title": "Model Context Protocol (MCP): Architecture, Transports, and Protocol Manifest",
        "duration": "58m",
        "topic": "MCP"
      },
      {
        "id": 3,
        "title": "Bidirectional Transports: Stdio Streams, Server-Sent Events (SSE), and WebSockets",
        "duration": "54m",
        "topic": "Transports"
      },
      {
        "id": 4,
        "title": "Tool Call Firewall Project: Role Checks, Scope Isolation, and Rust Verifiers",
        "duration": "60m",
        "topic": "Project Lab"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 13,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-14-agent-engineering",
    "code": "AIFS-14",
    "title": "AI Engineering from Scratch — Phase 14: Agent Engineering & Autonomous Runtimes",
    "description": "Build autonomous agents from first principles across 54 lessons. Implements the core agent loop, plan-and-solve decompositions, reflection heuristics, episodic memory, tool routing, and agent trace debugging in TypeScript and Python.",
    "category": "ai",
    "subtopic": "Machine Learning",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Advanced",
    "durationHours": 54,
    "lectureCount": 54,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/14-agent-engineering/01-the-agent-loop",
    "thumbnailPattern": "ai-neural",
    "prerequisites": [
      "AIFS-13 Tools & Protocols",
      "Async state handling"
    ],
    "learningOutcomes": [
      "Program the canonical Agent Loop: Observation, Thought, Action, Environment Execution",
      "Implement memory management: short-term scratchpads, long-term episodic vector memory",
      "Build the Agent Trace Debugger in TypeScript with timeline visualization and token timing analysis",
      "Prevent runaway infinite loops with depth limiters, budget safeguards, and human-in-the-loop gates"
    ],
    "modules": [
      {
        "id": 1,
        "title": "The Agent Loop: State Machines, Step Execution, and Halting Conditions",
        "duration": "56m",
        "topic": "Agent Loop"
      },
      {
        "id": 2,
        "title": "Reasoning Frameworks: ReAct, Plan-and-Solve, and Self-Reflection Cycles",
        "duration": "54m",
        "topic": "Reasoning"
      },
      {
        "id": 3,
        "title": "Agent Memory: Context Windows, Summarization, and Vector Retrieval",
        "duration": "52m",
        "topic": "Memory"
      },
      {
        "id": 4,
        "title": "Agent Trace Debugger Project: JSONL Parsing, Token Attribution, and Timelines",
        "duration": "60m",
        "topic": "Project Lab"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.99,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 14,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-16-multi-agent-swarms",
    "code": "AIFS-16",
    "title": "AI Engineering from Scratch — Phase 16: Multi-Agent Systems & Swarm Coordination",
    "description": "Collective intelligence, coordination, and emergence across 25 lessons. Build hierarchical supervisor agents, blackboard communication patterns, consensus protocols, and resilient multi-agent swarms with fault tolerance.",
    "category": "ai",
    "subtopic": "Machine Learning",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Advanced",
    "durationHours": 36,
    "lectureCount": 25,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/16-multi-agent-and-swarms/01-why-multi-agent",
    "thumbnailPattern": "distributed-nodes",
    "prerequisites": [
      "AIFS-14 Agent Engineering"
    ],
    "learningOutcomes": [
      "Design supervisor-worker multi-agent hierarchies with task decomposition and delegation",
      "Implement shared blackboard memory patterns for collaborative problem-solving",
      "Coordinate agent consensus protocols: voting, debating, and majority arbitration",
      "Diagnose multi-agent failure modes: communication deadlocks and hallucination cascade"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Multi-Agent Paradigms: Hierarchical vs Peer-to-Peer vs Swarm Topologies",
        "duration": "52m",
        "topic": "Topologies"
      },
      {
        "id": 2,
        "title": "Message Passing: Protocols, Serialization, and Shared Blackboards",
        "duration": "50m",
        "topic": "Messaging"
      },
      {
        "id": 3,
        "title": "Consensus & Debating: Resolving Disagreements Between Specialized Agents",
        "duration": "56m",
        "topic": "Consensus"
      },
      {
        "id": 4,
        "title": "Swarm Fault Tolerance: Timeout Handling, Retries, and Task Recovery",
        "duration": "54m",
        "topic": "Fault Tolerance"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.96,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 16,
    "repoSource": "ai-engineering-from-scratch"
  },
  {
    "id": "aifs-17-infrastructure-production",
    "code": "AIFS-17",
    "title": "AI Engineering from Scratch — Phase 17: Infrastructure, Serving & Production Deployment",
    "description": "Shipping AI to the real world across 29 lessons. High-throughput vLLM serving, continuous batching, speculative decoding, KV-cache paging, latency observability, token telemetry, and Dockerized edge runtime orchestration.",
    "category": "cs",
    "subtopic": "Distributed Systems",
    "instructor": "Rohit G & Open Source Contributors",
    "institution": "AI Engineering from Scratch",
    "platform": "AI Engineering from Scratch / Web",
    "difficulty": "Advanced",
    "durationHours": 40,
    "lectureCount": 29,
    "sourceUrl": "https://aiengineeringfromscratch.com/lesson?path=phases/17-infrastructure-and-production/01-deployment-patterns",
    "thumbnailPattern": "distributed-nodes",
    "prerequisites": [
      "Docker, Linux, and CUDA basics"
    ],
    "learningOutcomes": [
      "Configure production vLLM clusters with PagedAttention and tensor parallelism",
      "Implement continuous batching and dynamic request scheduling maximizing GPU utilization",
      "Deploy speculative decoding with lightweight draft models reducing latency by 2.5x",
      "Monitor real-time TTFT (Time To First Token), token throughput, and GPU VRAM saturation"
    ],
    "modules": [
      {
        "id": 1,
        "title": "Deployment Patterns: Serverless vs Dedicated GPU Clusters vs Edge Inferences",
        "duration": "50m",
        "topic": "Deployment"
      },
      {
        "id": 2,
        "title": "High-Throughput Engines: vLLM, TensorRT-LLM, and Continuous Batching",
        "duration": "58m",
        "topic": "Inference Engines"
      },
      {
        "id": 3,
        "title": "Quantization at Scale: AWQ, GPTQ, FP8 Matrix Multiplication Kernels",
        "duration": "54m",
        "topic": "Quantization"
      },
      {
        "id": 4,
        "title": "Production Observability: Prometheus Metrics, Grafana Dashboards, and TTFT SLOs",
        "duration": "52m",
        "topic": "Observability"
      }
    ],
    "year": 2024,
    "language": "English",
    "rating": 4.98,
    "viewsEstimate": "542 Lessons · 20 Phases",
    "format": "Complete Courseware",
    "repoOrder": 17,
    "repoSource": "ai-engineering-from-scratch"
  }
];

/** All 9 canonical learning paths ported from Corsoe. */
const LEARNING_PATHS_DATA = [
  {
    "id": "ai-deep-learning-mastery",
    "title": "Foundations of Modern AI & Deep Learning",
    "description": "A comprehensive, mathematically grounded progression from classical machine learning theory to modern computer vision and deep transformer sequence modeling.",
    "level": "Advanced",
    "category": "ai",
    "totalHours": 109,
    "courseIds": [
      "stanford-cs229-ml",
      "stanford-cs231n-vision",
      "stanford-cs224n-nlp"
    ],
    "highlights": [
      "Derive gradient descent, SVM margin bounds, and GLMs from first mathematical principles",
      "Construct deep convolutional vision architectures and backpropagate spatial gradients",
      "Master transformer self-attention, token embeddings, and modern language model alignment"
    ]
  },
  {
    "id": "core-computer-systems",
    "title": "High-Performance Computer Systems Architecture",
    "description": "Master the full systems stack from fundamental algorithms and C memory models to operating systems, disk-oriented database engines, and fault-tolerant distributed networks.",
    "level": "Advanced",
    "category": "cs",
    "totalHours": 148,
    "courseIds": [
      "harvard-cs50-intro",
      "mit-6-006-algorithms",
      "berkeley-cs162-os",
      "cmu-15445-databases",
      "mit-6-824-distributed"
    ],
    "highlights": [
      "Bridge hardware-software abstraction boundaries with low-level C memory control",
      "Implement multi-level page tables, CPU preemption, and concurrency synchronization",
      "Build lock-free B+ Tree indexes, buffer pool managers, and write-ahead transaction logs",
      "Deploy replicated state machines with Raft consensus and Byzantine resilience"
    ]
  },
  {
    "id": "theoretical-physics-quantum",
    "title": "Theoretical Physics & The Quantum Universe",
    "description": "Explore the universe through the analytical minds of Walter Lewin and Leonard Susskind: Newtonian mechanics, electromagnetism, Hilbert space quantum theory, and curved spacetime.",
    "level": "Advanced",
    "category": "physics",
    "totalHours": 121,
    "courseIds": [
      "mit-8-01-classical-mechanics",
      "mit-8-02-electricity-magnetism",
      "stanford-physics-quantum-susskind",
      "stanford-physics-relativity-susskind"
    ],
    "highlights": [
      "Verify physical laws through experimental conservation of momentum and energy",
      "Synthesize Maxwell four equations demonstrating light as an electromagnetic wave",
      "Formulate quantum states as vectors in Hilbert space and derive Heisenberg uncertainty",
      "Calculate geodesic paths in Riemannian curved spacetime metrics around black holes"
    ]
  },
  {
    "id": "mathematics-foundations",
    "title": "Pure & Applied Mathematics Mastery",
    "description": "Rigorous mathematical machinery essential for theoretical sciences and algorithmic engineering: calculus, linear algebra, multivariable vector analysis, and abstract algebra.",
    "level": "Intermediate",
    "category": "math",
    "totalHours": 155,
    "courseIds": [
      "mit-18-01-calculus",
      "mit-18-02-multivariable",
      "mit-18-06-linear-algebra",
      "harvard-math55-abstract-algebra"
    ],
    "highlights": [
      "Master differential analysis, Riemann partitions, and Taylor polynomial approximations",
      "Compute vector flux integrals, Stokes circulation, and Gauss divergence theorems",
      "Unify vector spaces, spectral decompositions, and Singular Value Decomposition (SVD)",
      "Traverse abstract group theory, Sylow theorems, ring ideals, and Galois field extensions"
    ]
  },
  {
    "id": "zero-to-ai-fast-track",
    "title": "Zero to AI: LLMs, RAG & Autonomous Agents (Canonical Track)",
    "description": "The premier hands-on curriculum from PavanMudigonda/zero-to-ai. Progress from foundational Python through tokenization, prompt engineering, vector search, RAG pipelines, and autonomous MCP agents.",
    "level": "Intermediate",
    "category": "ai",
    "totalHours": 153,
    "courseIds": [
      "zero-to-ai-01-python",
      "zero-to-ai-04-tokenization",
      "zero-to-ai-11-prompt-engineering",
      "zero-to-ai-05-embeddings",
      "zero-to-ai-07-vector-databases",
      "zero-to-ai-08-rag",
      "zero-to-ai-15-agents"
    ],
    "highlights": [
      "Work through 950+ browser-executable notebooks with zero local installation",
      "Construct hybrid RAG retrieval with reciprocal rank fusion and cross-encoder rerankers",
      "Implement Model Context Protocol (MCP) clients and autonomous agentic workflows",
      "Deploy local small models on consumer hardware using llama.cpp and Apple MLX"
    ]
  },
  {
    "id": "zero-to-ai-production-stack",
    "title": "Production AI Systems: Fine-Tuning & High-Throughput Serving",
    "description": "Advanced systems track: build neural transformers from scratch, train domain adapters with QLoRA, align with DPO, and serve with vLLM PagedAttention and KV-cache optimizations.",
    "level": "Advanced",
    "category": "ai",
    "totalHours": 184,
    "courseIds": [
      "zero-to-ai-06-neural-networks",
      "zero-to-ai-12-finetuning",
      "zero-to-ai-13-multimodal",
      "zero-to-ai-16-eval-safety",
      "zero-to-ai-09-mlops",
      "zero-to-ai-30-inference-opt"
    ],
    "highlights": [
      "Build a complete decoder-only Transformer from scratch in PyTorch",
      "Quantize weights with 4-bit NormalFloat and fine-tune via QLoRA on single GPUs",
      "Deploy continuous batching and PagedAttention inference endpoints with vLLM",
      "Automate LLM-as-a-judge CI regression testing and adversarial red-teaming"
    ]
  },
  {
    "id": "coding-interview-university-track",
    "title": "Coding Interview University: Software Engineering Mastery",
    "description": "John Washam canonical multi-month curriculum to prepare for technical interviews at Amazon, Google, Meta, and Microsoft. Big-O analysis, linear structures, trees, heaps, graphs, dynamic programming, and web-scale system design.",
    "level": "Advanced",
    "category": "cs",
    "totalHours": 269,
    "courseIds": [
      "ciu-01-algorithmic-complexity",
      "ciu-02-linear-data-structures",
      "ciu-03-hash-tables",
      "ciu-04-trees-binary-search",
      "ciu-05-heaps-priority-queues",
      "ciu-06-sorting-searching-divide-conquer",
      "ciu-07-graphs-traversal-shortest-path",
      "ciu-08-dynamic-programming",
      "ciu-09-system-design-scalability"
    ],
    "highlights": [
      "Master fundamental asymptotic analysis and master theorem recurrences",
      "Implement dynamic arrays, linked lists, hash tables, and self-balancing trees from scratch",
      "Solve canonical shortest paths, topological orderings, and dynamic programming state transitions",
      "Design fault-tolerant distributed web architectures capable of handling millions of requests"
    ]
  },
  {
    "id": "ai-engineering-from-scratch-track",
    "title": "AI Engineering from Scratch: Models, MCP Tools & Autonomous Runtimes",
    "description": "Rohit G 542-lesson curriculum implementing AI systems from first principles. Math foundations, deep learning frameworks, Transformers, LLM pretraining, Model Context Protocol (MCP), and agent runtimes.",
    "level": "Advanced",
    "category": "ai",
    "totalHours": 242,
    "courseIds": [
      "aifs-01-math-foundations",
      "aifs-03-deep-learning-core",
      "aifs-07-transformers-deep-dive",
      "aifs-10-llms-from-scratch",
      "aifs-11-llm-engineering",
      "aifs-13-tools-and-mcp",
      "aifs-14-agent-engineering",
      "aifs-17-infrastructure-production"
    ],
    "highlights": [
      "Build a scalar autograd engine, tensor class, and neural framework from pure Python",
      "Code scaled dot-product attention, RoPE positional encodings, and KV-cache acceleration",
      "Implement Model Context Protocol (MCP) clients/servers and security firewalls in Rust",
      "Construct the autonomous Agent Loop and debug execution traces with token attribution"
    ]
  },
  {
    "id": "calculus-sequence-track",
    "title": "Complete Calculus Sequence: Single Variable to Vector Analysis",
    "description": "The definitive 4-course visual and rigorous calculus sequence by Dr. Trefor Bazett (University of Victoria). From limits and single-variable integrals to multivariable surfaces, line integrals, Green, Stokes, and Divergence theorems — all playable in-app.",
    "level": "Intermediate",
    "category": "math",
    "totalHours": 103,
    "courseIds": [
      "bazett-calculus-1-limits-derivatives-integrals",
      "bazett-calculus-2-integrals-series-vectors",
      "bazett-calculus-3-multivariable-calculus",
      "bazett-calculus-4-vector-calculus"
    ],
    "highlights": [
      "Build rigorous geometric intuition for limits, derivatives, related rates, and Riemann integrals",
      "Master advanced integration techniques, infinite series convergence tests, and Taylor series",
      "Navigate 3D surfaces, partial derivatives, gradients, and Lagrange multipliers",
      "Harmonize vector fields, line and surface flux integrals, Green, Stokes, and Gauss Divergence"
    ]
  }
];

const BASE_CATEGORIES_TAXONOMY = [
  {
    "id": "all",
    "name": "All Subjects",
    "icon": "Compass"
  },
  {
    "id": "calculus",
    "name": "Calculus",
    "icon": "Sigma",
    "subtopics": [
      "Calculus I: Single Variable",
      "Calculus II: Series & Parametric",
      "Calculus III: Multivariable",
      "Calculus IV: Vector Calculus"
    ]
  },
  {
    "id": "ai",
    "name": "Artificial Intelligence",
    "icon": "Sparkles",
    "subtopics": [
      "Machine Learning",
      "Computer Vision",
      "Natural Language Processing"
    ]
  },
  {
    "id": "cs",
    "name": "Computer Science",
    "icon": "Terminal",
    "subtopics": [
      "Algorithms & Data Structures",
      "Database Systems",
      "Distributed Systems",
      "Foundations of Computing",
      "Operating Systems",
      "Programming Languages & Paradigm"
    ]
  },
  {
    "id": "math",
    "name": "Mathematics",
    "icon": "Divide",
    "subtopics": [
      "Calculus",
      "Calculus & Analysis",
      "Linear Algebra",
      "Abstract Algebra"
    ]
  },
  {
    "id": "physics",
    "name": "Physics & Astronomy",
    "icon": "Atom",
    "subtopics": [
      "Classical Mechanics",
      "Electromagnetism",
      "Quantum Physics",
      "Astrophysics & Cosmology"
    ]
  },
  {
    "id": "chemistry",
    "name": "Chemistry & Biology",
    "icon": "FlaskConical",
    "subtopics": [
      "General & Physical Chemistry",
      "Molecular Biology & Genetics"
    ]
  },
  {
    "id": "robotics",
    "name": "Robotics",
    "icon": "Cpu",
    "subtopics": [
      "Robotics & Control"
    ]
  },
  {
    "id": "engineering",
    "name": "Engineering",
    "icon": "Cog",
    "subtopics": [
      "Aerospace Engineering"
    ]
  }
];

/**
 * Compute category taxonomy with accurate counts for the given course list.
 * @param {Array<object>} [courses=COURSES_DATA]
 */
function buildCategoriesTaxonomy(courses = COURSES_DATA) {
  const counts = {};
  for (const course of courses) {
    counts[course.category] = (counts[course.category] || 0) + 1;
  }
  return BASE_CATEGORIES_TAXONOMY.map((cat) => ({
    ...cat,
    count: cat.id === 'all' ? courses.length : (counts[cat.id] || 0),
  }));
}

const CATEGORIES_TAXONOMY = buildCategoriesTaxonomy(COURSES_DATA);

module.exports = {
  COURSES_DATA,
  LEARNING_PATHS_DATA,
  CATEGORIES_TAXONOMY,
  buildCategoriesTaxonomy,
};
