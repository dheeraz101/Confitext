/**
 * Confitext - Types and Interfaces
 */

export type ConfitextMode = 'masking' | 'revealed' | 'paused';

export type GlyphPaletteName =
	| 'matrix'
	| 'runes'
	| 'geometry'
	| 'blocks'
	| 'braille'
	| 'morse'
	| 'custom';

export type MaskColorTheme = 'matrix-green' | 'theme-accent' | 'monochrome' | 'custom' | 'style-settings';

export type AnimationSpeed = 'fast' | 'normal' | 'slow';

export type PerformanceMode = 'auto' | 'high' | 'battery-saver';

export type MaskingScope = 'all-words' | 'targeted-only';

export type MaskTriggerMode = 'word' | 'line' | 'paragraph';

export interface SensitivePatternConfig {
	id: string;
	name: string;
	desc: string;
	pattern: string;
	flags: string;
	enabled: boolean;
}

export interface ConfitextSettings {
	// Group A - Behavior & Scope
	enabled: boolean;
	defaultMode: ConfitextMode;
	confitextMaskInit: boolean;
	maskingScope: MaskingScope;
	maskTriggerMode: MaskTriggerMode;
	maskNewlyCompletedWords: boolean;
	revealSelectedText: boolean;
	revealEntireWordOnSelection: boolean;
	restoreMaskingAfterSelection: boolean;
	revealOnCursorInsideWord: boolean;
	enableHoverReveal: boolean;
	hoverRevealDelayMs: number;

	// Targeted Word Masking & Memory
	globalMaskedWords: string[];
	caseSensitiveTargeting: boolean;

	// Sensitive Data Shield (Pattern & PII Masking)
	enablePatternMasking: boolean;
	maskEmails: boolean;
	maskApiKeys: boolean;
	maskCreditCards: boolean;
	maskPhoneNumbers: boolean;
	maskIpAddresses: boolean;
	customPatterns: SensitivePatternConfig[];

	// Group B - Appearance & Custom Glyphs
	glyphStyle: GlyphPaletteName;
	customGlyphs: string;
	maskColorTheme: MaskColorTheme;
	customColor: string;
	subtleGlow: boolean;
	maskOpacity: number;

	// Group C - Animation & Performance
	enableAnimation: boolean;
	animationSpeed: AnimationSpeed;
	respectReducedMotion: boolean;
	performanceMode: PerformanceMode;

	// Group D - Idle & Auto-Masking
	idleAutoMask: boolean;
	idleTimeoutMinutes: number;
	autoMaskOnBlur: boolean;
	maskOnAppSwitch: boolean;

	// Group E - Controls & Privacy Shield
	showRibbonIcon: boolean;
	showStatusIndicator: boolean;
	showTabHeaderAction: boolean;
	maskReadingView: boolean;
	maskProperties: boolean;
	protectPrintExport: boolean;
	restoreStateOnStartup: boolean;
	lastSeenVersion: string;

	// Group F - Exclusions & Rules
	excludedFolders: string[];
	respectFrontmatterExclusion: boolean;
	preserveMarkdownSyntax: boolean;
	preserveCodeBlocks: boolean;
	preserveInlineCode: boolean;
	preserveUrls: boolean;

	// Group G - Desktop & PC Pro Suite
	multiMonitorBlur: boolean;
	enableFontLigatures: boolean;
	holdEscToPeek: boolean;

	// Group H - Mobile & Touch Ergonomics Suite
	mobileHapticFeedback: boolean;
	batterySaverFps: boolean;
	mobileSwipeGestureReveal: boolean;
}

export const DEFAULT_SETTINGS: ConfitextSettings = {
	enabled: true,
	defaultMode: 'masking',
	confitextMaskInit: false,
	maskingScope: 'all-words',
	maskTriggerMode: 'word',
	maskNewlyCompletedWords: true,
	revealSelectedText: true,
	revealEntireWordOnSelection: true,
	restoreMaskingAfterSelection: true,
	revealOnCursorInsideWord: true,
	enableHoverReveal: false,
	hoverRevealDelayMs: 500,

	globalMaskedWords: [],
	caseSensitiveTargeting: false,

	enablePatternMasking: true,
	maskEmails: true,
	maskApiKeys: true,
	maskCreditCards: false,
	maskPhoneNumbers: false,
	maskIpAddresses: false,
	customPatterns: [],

	glyphStyle: 'matrix',
	customGlyphs: '⠁⠃⠉⠙⠑⠋⠛⠓⠊⠚⠅⠇⠍⠝⠕⠏⠟⠗⠎⠞⠥⠧⠺⠭⠽⠵',
	maskColorTheme: 'matrix-green',
	customColor: '#65F59A',
	subtleGlow: true,
	maskOpacity: 0.95,

	enableAnimation: true,
	animationSpeed: 'normal',
	respectReducedMotion: true,
	performanceMode: 'auto',

	idleAutoMask: false,
	idleTimeoutMinutes: 5,
	autoMaskOnBlur: false,
	maskOnAppSwitch: true,

	showRibbonIcon: true,
	showStatusIndicator: true,
	showTabHeaderAction: true,
	maskReadingView: true,
	maskProperties: true,
	protectPrintExport: true,
	restoreStateOnStartup: true,
	lastSeenVersion: '',

	excludedFolders: [],
	respectFrontmatterExclusion: true,
	preserveMarkdownSyntax: true,
	preserveCodeBlocks: true,
	preserveInlineCode: true,
	preserveUrls: true,

	// Group G - Desktop & PC Pro Suite
	multiMonitorBlur: false,
	enableFontLigatures: true,
	holdEscToPeek: true,

	// Group H - Mobile & Touch Ergonomics Suite
	mobileHapticFeedback: true,
	batterySaverFps: true,
	mobileSwipeGestureReveal: true,
};

export interface WordToken {
	from: number;
	to: number;
	text: string;
	isCompleted: boolean;
}

export interface ExcludedRange {
	from: number;
	to: number;
	type: 'code-block' | 'inline-code' | 'frontmatter' | 'url' | 'markdown-syntax';
}

export interface ActiveAnimation {
	wordKey: string;
	from: number;
	to: number;
	word: string;
	stableGlyphs: string;
	startTime: number;
	duration: number;
	matrixEnter: boolean;
}
