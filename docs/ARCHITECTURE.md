# Confitext: Architecture & Technical Design

## 1. Executive Summary

**Confitext** is a Matrix- and Glitch-inspired visual privacy plugin for Obsidian. It provides a visual presentation masking layer designed to deter shoulder-surfing while preserving 100% of the underlying Markdown document, selection ergonomics, undo/redo history, and native typing performance.

---

## 2. Core Architectural Principles

1. **Zero Text Mutation:**
   Under no circumstances does Confitext mutate the underlying Markdown text in the file. The original characters remain in the note document and are never substituted with random Unicode in storage.
2. **CodeMirror 6 Native Extensions:**
   Masking is achieved through CodeMirror 6 `Decoration.replace` replacement decorations containing atomic `WidgetType` DOM nodes.
3. **Decoupled View & State:**
   Editor state (`mode`, `settings`, `filePath`, `panicLocked`) is tracked per-editor via a `StateField` and updated transactionally through `StateEffect` dispatches.
4. **Deterministic Visual Stability:**
   Glyphs for words are generated through a 32-bit FNV-1a hash algorithm matching the word's character codepoint length. Identical words always yield identical glyph patterns, eliminating visual jitter and document reflow.
5. **Selection-First Revealing:**
   Any selection (mouse drag, keyboard `Shift+Arrow`, double-click) suppresses masking decorations for intersecting words (unless `panicLocked` is active), exposing the genuine underlying DOM text for readable inspection and native clipboard copying.

---

## 3. Subsystem Breakdown

### 3.1 Tokenizer (`src/tokenizer.ts`)
- **Word & Special Character Identification:** Identifies Unicode words matching `[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*` to preserve contractions (`don't`) and compound words (`state-of-the-art`). When `maskSpecialCharacters` is enabled, symbols and emojis are also tokenized and masked alongside words.
- **Markdown Preservation & Formatting Concealment:**
  - Frontmatter (`--- ... ---`), fenced code blocks (```` ``` ```` and `~~~`), inline code (`` `code` ``), web URLs (`https://...`, `obsidian://...`), Markdown link targets (`](...)`), and line syntax prefixes (`#`, `-`, `>`, `[ ]`) are identified via CodeMirror `syntaxTree(state)` within `view.visibleRanges` (with `findExcludedRanges` retained for pure/unit evaluation).
  - When `hideMarkdownFormatting` is enabled and Confitext is actively masking, Markdown formatting markers (`**`, `*`, `#`, `>`, `-`, `` ` ``, `~~`, `==`) are collapsed via `Decoration.replace({})` (except on the active cursor line unless `panicLocked` is active) and Reading View formatting is neutralized via `body.confitext-hide-formatting`, restoring immediately when revealed, paused, or disabled.
- **Composition Boundary Detection:** Evaluates whether a word is actively being composed at the cursor or via IME `view.composing`. If the caret is inside/at the end of a word without a trailing delimiter, the word remains unmasked until completed.

### 3.2 Deterministic & Custom Glyphs (`src/glyphs.ts`)
- **Palettes:**
  - `matrix`: Matrix Code (`ⵙ Ϟ ⟁ Ж ᚷ ⌁ ░ ✦ ⵣ Ξ Ψ ⍜ ⍝ ⌖ ⌘ ⌬ ⏣ ⟐ ⟡ ⟢ ⟤ ⊞ ⊡ ∷ ᚙ ᚦ ᛟ ᛝ ᚹ ᛗ ᛚ`)
  - `runes`: Cyber Runes (`᚛ ᚜ ᚠ ᚢ ᚦ ᚨ ᚱ ᚲ ᚷ ᚹ ᚺ ᚻ ᚾ ᛁ ᛃ ᛈ ᛉ ᛊ ᛏ ᛒ ᛖ ᛗ ᛚ ᛜ ᛟ ᛞ`)
  - `geometry`: Abstract Geometry (`⟁ ⟐ ⟡ ⟢ ⟤ ⌖ ⌬ ⏣ ⊞ ⊡ ∷ ◈ ◇ ◆ ◬ ◭ ◮ ☵ ☲ ☳ ☴ ☶ ☱ ☰ ☷`)
  - `blocks`: Digital Blocks (`░ ▒ ▓ █ ▀ ▄ ▌ ▐ ■ □ ▢ ▣ ▤ ▥ ▦ ▧ ▨ ▩`)
  - `braille`: Braille Script (`⠁ ⠃ ⠉ ⠙ ⠑ ⠋ ⠛ ⠓ ⠊ ⠚ ⠅ ⠇ ⠍ ⠝ ⠕ ⠏ ⠟ ⠗ ⠎ ⠞...`)
  - `morse`: Morse Code (`• − – · - / ⎻ ⎼ ⎽ ▪ ▫`)
  - `custom`: Arbitrary user-defined Unicode character sets.
- **Custom Glyph Importer & Validator:**
  - Validates character sets to ensure >= 2 unique, non-whitespace characters.
  - Automatically deduplicates and filters corrupt/lone UTF-16 surrogates and control characters, iterating Unicode codepoints cleanly (`Array.from`).
  - Includes 9 quick presets: Braille, Morse, Cyber Runes, Geometry, Matrix, Blocks, Elvish/Tengwar, Klingon (cross-platform Unicode), and Alchemical symbols (with text presentation selectors `\uFE0E`).
- **Hashing & Glitch Variants:** Fast 32-bit FNV-1a hashing ensures deterministic mapping (`MAX_CACHE_SIZE = 5000`) for `getStableGlyphs()`, `getScrambleGlyphs()`, and `getGlitchGlyphs()`.
- **Length Invariance:** Output glyph strings match the exact character codepoint length of the source token, preventing layout shifts or line-wrapping jumps.

### 3.3 Exclusion Rules Engine (`src/rules.ts`)
- **Per-Note YAML Frontmatter:**
  - Detects `confitext: false` in document YAML frontmatter.
  - Supports booleans, strings (`'false'`, `"false"`), `off`, `no`, `0`, `disabled`, `none`, and inline comments.
  - Handles UTF-8 BOM (`\uFEFF`) and YAML closing ellipsis (`...`) terminators.
  - Memoized via `FILE_NOTE_CACHE` per file path so repeated typing in the note body bypasses YAML re-parsing completely in O(1).
- **Per-Folder Path Matching:**
  - Case-insensitive, slash-normalized path matching against user-specified excluded folders.
  - Matches folder prefixes, subfolders, and segments while preventing substring false positives (`Public` does not match `Publication`).
  - Memoized via `PATH_CACHE` and integrated into per-path note resolution.

### 3.4 Idle, Blur & App-Switch Manager (`src/idle.ts`)
- **Activity Tracking:**
  - Throttled (500ms) event listeners for `mousemove`, `mousedown`, `pointerdown`, `pointermove`, `keydown`, `touchstart`, `wheel`, and nested container `scroll` (using event capture phase).
  - Resets a configurable countdown timer (1 to 60 minutes) and checks elapsed sleep time on `focus`.
- **Blur & App-Switch Auto-Masking:**
  - Tracks focus across all main and popout windows (`hasTrackedWindowFocus()`) to prevent false blur masking when switching between Obsidian windows.
  - Listens to `visibilitychange` (`hidden`) and `pagehide` (`maskOnAppSwitch`) to mask immediately before mobile app-switcher snapshots or OS sleep.
- **Zero-Leak Lifecycle:**
  - All window listeners and timeouts are explicitly removed upon popout close, disabling, or plugin unload.

### 3.5 Animation Manager (`src/animation.ts`)
- **Animation Styles (`'matrix' | 'glitch' | 'matrix-glitch'`):**
  1. *Stage A (Composition):* Word is typed normally as readable text.
  2. *Stage B (Scramble / Glitch):* Matrix mode cycles deterministic palette glyphs (`getScrambleGlyphs`); Glitch and Matrix + Glitch modes inject high-contrast block symbols (`getGlitchGlyphs`) and apply `.confitext-glitch` chromatic CSS `clip-path` tear layers (`data-glitch-text`) with zero extra DOM child nodes.
  3. *Stage C (Settling):* Glyphs lock into deterministic stable symbols from left to right.
  4. *Stage D (Stable):* Final masked state.
- **Lifecycle:** Managed by a single `view.win.requestAnimationFrame` loop that fires only when animations are active and clears safely if a view detaches.
- **Reduced Motion & Battery Saver:** Honors `prefers-reduced-motion: reduce`, user reduced-motion preferences, and mobile battery-saver throttling (disabling glitch keyframes and pseudo-elements).

### 3.6 Decorations & Widgets (`src/decorations.ts`)
- `MaskWidget` extends CodeMirror 6 `WidgetType`:
  - `toDOM()` returns `<span class="confitext-glyph" aria-label="hidden text" role="presentation">...</span>` (adding `confitext-glitch` and `data-glitch-text` during active glitch stages).
  - `eq()` compares glyphs, stage, `isGlitch`, and visual settings without embedding `from`/`to` offsets, preventing widget churn when earlier lines are edited; click handlers resolve positions via `view.posAtDOM(glyph)` and `WeakMap`.
  - `ignoreEvent()` gates touch handling on `PointerEvent.pointerType === 'touch'`, preserving mouse/trackpad selection on desktops, iPadOS, and Android tablets.
- `buildMaskDecorations`: Generates decorations strictly for expanded `view.visibleRanges`, suppressing un-masking during `panicLocked`.

### 3.7 Extension, State & Reading View (`src/state.ts`, `src/editor-extension.ts`, `src/preview.ts`)
- `confitextStateField` stores `{ mode: ConfitextMode, settings: ConfitextSettings, filePath?: string, panicLocked?: boolean }`.
- `ConfitextViewPlugin` resolves `filePath` via Obsidian's `editorInfoField` (keeping Canvas cards, embedded notes, and Live Preview tables in sync), ignores non-note UI editors, skips active IME `composing` ranges, and clamps paste animations to `view.viewport`.
- Mounted editor owner documents are tracked independently so privacy/theme classes and startup veil handling work when an editor is rendered in a separate native-interface or popout document.
- `createPreviewMaskProcessor` (`src/preview.ts`) masks Reading View text nodes using container-level delegation, memoized regex sets, and a `WeakMap` (never exposing plaintext in `data-*` attributes), while explicitly excluding modals, settings tabs, Style Settings containers, and non-note UI renders.

### 3.8 Targeted Word Masking & Sensitive Data Shield (`src/tokenizer.ts`, `src/rules.ts`)
- **Targeted Scope Tokenizer (`findTargetedTokens`):**
  - Scans text against combined targets (global word list, note-level frontmatter words, and sensitive regex patterns).
  - Enforces clean token boundaries even for symbols and special characters (`@handle`, `C++`), with configurable `caseSensitiveTargeting`.
  - Strict overlap elimination and candidate sorting by start offset guarantees strictly monotonic decoration ranges in CodeMirror 6's `RangeSetBuilder`.
- **Note-Level Frontmatter Memory (`getNoteMaskedWords`):**
  - Extracts note-specific target words from `confitext-masked-words` YAML frontmatter (supporting inline YAML arrays, bulleted lists, and comma-separated strings).
  - Memoized via `NOTE_WORDS_CACHE` LRU map keyed by document text slice.
- **Sensitive Data Shield (`SENSITIVE_PATTERNS`):**
  - High-precision regular expression presets for Emails, API keys (OpenAI, GitHub PATs, AWS, Bearer tokens), Credit Cards, Phone Numbers, and IPv4 addresses.
  - Custom user regex engine with real-time compilation and syntax error validation.

### 3.9 Granular Trigger Modes (`src/tokenizer.ts`, `src/decorations.ts`, `src/editor-extension.ts`)
- **Mask Trigger Mode (`maskTriggerMode: 'word' | 'line' | 'paragraph'`):**
  - `word`: Word delimiter entry (space, comma, punctuation) completes words immediately.
  - `line`: Words on the line containing active selection carets remain unmasked while typing; moving the cursor off the line (`getLineRangeAt`) triggers masking and animation transitions.
  - `paragraph`: Words in the paragraph block containing the cursor remain unmasked while drafting; masks only once a full blank line gap (`\n\n`) is formed or cursor navigates outside the paragraph (`getParagraphRangeAt`).
- **Monotonic Range Merging:** Precomputes active trigger ranges and pre-merges overlapping/contiguous spans before decoration construction to prevent CM6 range builder exceptions.

### 3.10 Native Obsidian Settings & Style Settings (`src/settings.ts`, `styles.css`)
- **Declarative `getSettingDefinitions()` (`@since 1.13.1+`):**
  - Uses Obsidian's native `SettingDefinitionGroup`, `SettingDefinitionList` (with search, delete, and native `{ type: 'folder' }` suggester), `SettingDefinitionPage` sub-pages (*Targeted words*, *Sensitive data & custom regex*, *Preview & Test*, *Excluded folders*), inline `validate` / `setErrorMessage()`, and `displayFormat` sliders.
  - Integrated with Obsidian's built-in Settings Search and native mobile/desktop modal layouts without custom card or tab-bar CSS.
- **Obsidian Style Settings (`/* @settings */`):**
  - Exposes theme presets (`cyber-cyan`, `amber-crt`, `stealth-mono`, `violet-neon`, `paper-ink`), themed colors, veil blur/opacity, typography scale/letter-spacing, and matrix/glitch timing variables in `styles.css`.
  - Selecting the `style-settings` color theme clears inline root overrides so Style Settings governs all visual CSS variables cleanly.

### 3.11 Platform-Specific Filtering & Cross-OS Ergonomics (`src/settings.ts`, `src/main.ts`)
- **Granular `Platform` API Checks:**
  - Distinguishes `Platform.isDesktop`, `Platform.isTablet`, `Platform.isMobile`, `Platform.isPhone`, and `Platform.isAndroidApp`.
  - Desktop and tablet users with external keyboards/trackpads retain `holdEscToPeek`, `hoverRevealDelayMs`, and `enableFontLigatures`.
  - Mobile devices expose Android-safe haptics, 30 FPS battery-saver throttling, long-press word peek (`mobileSwipeGestureReveal`), and ribbon long-press quick actions (`buildQuickActionMenu()`).

### 3.12 Mobile Predictive Virtual Keyboard Suggestion Animations (`src/editor-extension.ts`)
- **Autocomplete & IME Composition Safety:**
  - Virtual keyboards (Gboard, Samsung Keyboard, iOS QuickType) insert words via autocomplete transactions without trailing whitespace delimiters, while active CJK/IME `view.composing` ranges are guarded from premature masking.
  - Multiword and multiline insertions clamped to `view.viewport` trigger smooth scramble/glitch transitions automatically.

### 3.13 Caret Click Line Reveal & Composition Tracking (`src/tokenizer.ts`)
- **Replacement Widget Caret Positioning:**
  - Clicking on a masked word resolves its document position via `view.posAtDOM()` and moves the caret for editing without mutating note contents (suppressed while `panicLocked` is active).

### 3.14 Press-and-Hold Esc Peek & Panic Conceal (`src/main.ts`)
- **Physical Keyboard Glancing & True Panic Lock:**
  - Holding Escape temporarily reveals all text across registered main and popout windows; releasing Escape or losing OS focus restores masking immediately.
  - `panicHide()` engages `panicLocked`, blurs active editor/DOM focus to dismiss mobile soft keyboards, clears lingering touch peeks, and applies `body.confitext-panic-active` full-veil concealment even on excluded or targeted notes.

### 3.15 Properties, Print & App-Switch Protection (`src/main.ts`, `src/idle.ts`, `styles.css`)
- **Beyond the Editor Body:**
  - `maskProperties` (`body.confitext-mask-properties`) blurs native Obsidian `.metadata-container` property values until hovered or focused.
  - `protectPrintExport` (`body.confitext-protect-print`) conceals note content and properties under `@media print`.
  - `maskOnAppSwitch` listens to `visibilitychange` (`hidden`) and `pagehide` in `IdleManager` to mask immediately before mobile app-switcher snapshots or OS sleep.

---

## 4. Performance & Resource Characteristics

- **Memory:** Zero persistent heap retention of note text. All state is held in ephemeral CodeMirror transactions and bounded LRU caches.
- **CPU:** Zero background timers when idle. `requestAnimationFrame` runs only during active transitions, clamped to `view.viewport`.
- **Syntax Range Scanning:** Uses CodeMirror's incremental `syntaxTree(state)` across visible ranges and slices only 4,096 characters for frontmatter checks, eliminating per-frame full-document `doc.toString()` allocations.
- **Viewport Virtualization:** Only visible lines in the viewport are decorated during scrolling.
