# Implementation Plan: Calculus Video Courses & In-App Web Video Player

## Summary of Changes
1. **Added 4 Dr. Trefor Bazett Calculus Courses under Mathematics & Calculus (`src/data/coursesData.ts`)**:
   - **Calculus I**: `http://www.youtube.com/playlist?list=PLHXZ9OQGMqxfT9RMcReZ4WcoVILP4k6-m` (Limits, Derivatives & Integrals - 62 lectures)
   - **Calculus II**: `http://www.youtube.com/playlist?list=PLHXZ9OQGMqxc4ySKTIW19TLrT91Ik9M4n` (Integration Methods, Series & Parametric Curves - 64 lectures)
   - **Calculus III**: `http://www.youtube.com/playlist?list=PLHXZ9OQGMqxc_CvEy7xBKRQr6I214QJcd` (Multivariable Calculus: Vectors, Partials & Multiple Integrals - 65 lectures)
   - **Calculus IV**: `http://www.youtube.com/playlist?list=PLHXZ9OQGMqxfW0GMqeUE1bLKaYor6kbHa` (Vector Calculus: Line/Surface Integrals, Green's, Stokes' & Divergence - 58 lectures)

2. **Web Video Course Player (`src/components/CourseVideoPlayerModal.tsx`)**:
   - Directly playable in-app course experience matching Coursera / Udemy / YouTube Course style.
   - 16:9 responsive YouTube player with playlist index navigation (`index=N`).
   - Interactive playlist sidebar with lecture search, active video audio indicator, and lesson progress counter.
   - Mark lesson as completed (persisted in `localStorage` across sessions).
   - Keyboard shortcuts: `ArrowLeft` / `P` (previous), `ArrowRight` / `N` (next), `M` (toggle completed), `Esc` (exit).
   - Integrated lecture notes scratchpad and essential calculus formula cheat sheet.
   - Theater / widescreen toggle mode.

3. **In-Drawer & On-Card Video Integration (`CourseDrawer.tsx`, `CourseCard.tsx`)**:
   - Added "Watch in Web Player" and "Preview Here" inline streaming toggle in `CourseDrawer.tsx`.
   - Each module item in the Syllabus tab now includes an interactive "Play" action button to launch directly into that lecture.
   - Added "Watch" button with play icon on all course cards (both grid and list views) for instant 1-click playback.

4. **Taxonomy, Search & Learning Track (`coursesData.ts`, `learningPathsData.ts`, `App.tsx`)**:
   - Added `'Calculus'` subtopic filter under Mathematics.
   - Enhanced search filter to match lecture modules, prerequisites, and calculus keywords.
   - Created a curated 103-hour "Complete Calculus Sequence" learning track.
