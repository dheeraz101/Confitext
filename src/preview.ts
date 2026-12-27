/**
 * Confitext - Reading View Markdown Post-Processor
 * Extends visual masking to Obsidian's Reading View (Preview Mode)
 */

import { MarkdownPostProcessorContext, Platform } from 'obsidian';
import type ConfitextPlugin from './main';
import { getStableGlyphs } from './glyphs';
import { isPathExcluded } from './rules';
import { escapeRegex, SENSITIVE_PATTERNS } from './tokenizer';
import { ConfitextSettings } from './types';

const WORD_SPLIT_REGEX = /(\s+|[.,!?;:"“”()[\]{}…—–]+)/u;
const WORD_AND_SPECIAL_SPLIT_REGEX = /(\s+|[.,!?;:"“”()[\]{}…—–]+|[\p{S}\p{Extended_Pictographic}_@#$%&*+=~|\\/<>^]+)/u;
const SPECIAL_CHARS_ONLY_REGEX = /^[\p{S}\p{Extended_Pictographic}_@#$%&*+=~|\\/<>^]+$/u;

const UI_SCOPE_SELECTOR =
	'.modal-container, .vertical-tab-content, .setting-item, .setting-item-description, .style-settings-container, .popover, .suggestion-container, .menu, .notice';
const NOTE_CONTAINER_SELECTOR =
	'.markdown-preview-view, .markdown-reading-view, .canvas-node-content, .markdown-embed-content';
const EXCLUDED_SELECTOR =
	`pre, code, a, button, input, textarea, script, style, .confitext-glyph, .confitext-preview-revealed, .math, .frontmatter, .metadata-container, ${UI_SCOPE_SELECTOR}`;

// Store plaintext off-DOM so DOM inspection does not leak original words via attributes
const PREVIEW_WORD_MAP = new WeakMap<HTMLElement, string>();
const PREVIEW_GLYPH_MAP = new WeakMap<HTMLElement, string>();
const DELEGATED_CONTAINERS = new WeakSet<HTMLElement>();
const CONTAINER_PLUGIN_MAP = new WeakMap<HTMLElement, ConfitextPlugin>();

// Memoized compiled regex arrays per settings + noteWords signature to avoid per-paragraph recompilation
interface CompiledPreviewRegex {
	regex: RegExp;
	startsWord: boolean | null;
}

const PREVIEW_REGEX_CACHE = new Map<string, CompiledPreviewRegex[]>();
const MAX_PREVIEW_REGEX_CACHE = 64;

/**
 * Returns the original plaintext word associated with a Reading View masked span
 */
export function getPreviewWord(el: HTMLElement): string | undefined {
	return PREVIEW_WORD_MAP.get(el);
}

/**
 * Clears memoized preview regexes (e.g. when settings change)
 */
export function clearPreviewRegexCache(): void {
	PREVIEW_REGEX_CACHE.clear();
}

function getCompiledPreviewRegexes(settings: ConfitextSettings, noteWords: readonly string[]): CompiledPreviewRegex[] {
	const isTargetedOnly = settings.maskingScope === 'targeted-only';
	const customKey = (settings.customPatterns || [])
		.filter(cp => cp.enabled && cp.pattern)
		.map(cp => `${cp.pattern}:${cp.flags}`)
		.join('|');
	const cacheKey = [
		isTargetedOnly ? '1' : '0',
		settings.caseSensitiveTargeting ? '1' : '0',
		isTargetedOnly ? (settings.globalMaskedWords || []).join('\u0001') : '',
		isTargetedOnly ? noteWords.join('\u0001') : '',
		settings.enablePatternMasking ? '1' : '0',
		settings.maskEmails ? '1' : '0',
		settings.maskApiKeys ? '1' : '0',
		settings.maskCreditCards ? '1' : '0',
		settings.maskPhoneNumbers ? '1' : '0',
		settings.maskIpAddresses ? '1' : '0',
		customKey
	].join('\u0002');

	const cached = PREVIEW_REGEX_CACHE.get(cacheKey);
	if (cached) return cached;

	const matchRegexes: CompiledPreviewRegex[] = [];

	if (isTargetedOnly) {
		const rawTargetSet = new Set<string>();
		for (const w of settings.globalMaskedWords || []) {
			const t = w.trim();
			if (t) rawTargetSet.add(t);
		}
		for (const w of noteWords) {
			const t = w.trim();
			if (t) rawTargetSet.add(t);
		}

		for (const target of rawTargetSet) {
			const escaped = escapeRegex(target);
			const flags = settings.caseSensitiveTargeting ? 'gu' : 'giu';
			const startsWord = /^[\p{L}\p{N}]/u.test(target);
			const endsWord = /[\p{L}\p{N}]$/u.test(target);
			const suffix = endsWord ? '(?![\\p{L}\\p{N}])' : '(?![\\p{L}\\p{N}_])';
			try {
				matchRegexes.push({ regex: new RegExp(`${escaped}${suffix}`, flags), startsWord });
			} catch {
				matchRegexes.push({
					regex: new RegExp(`\\b${escaped}\\b`, settings.caseSensitiveTargeting ? 'g' : 'gi'),
					startsWord: null
				});
			}
		}
	}

	if (settings.enablePatternMasking) {
		if (settings.maskEmails) matchRegexes.push({ regex: new RegExp(SENSITIVE_PATTERNS.email.source, 'g'), startsWord: null });
		if (settings.maskApiKeys) matchRegexes.push({ regex: new RegExp(SENSITIVE_PATTERNS.apiKey.source, 'g'), startsWord: null });
		if (settings.maskCreditCards) matchRegexes.push({ regex: new RegExp(SENSITIVE_PATTERNS.creditCard.source, 'g'), startsWord: null });
		if (settings.maskPhoneNumbers) matchRegexes.push({ regex: new RegExp(SENSITIVE_PATTERNS.phone.source, 'g'), startsWord: null });
		if (settings.maskIpAddresses) matchRegexes.push({ regex: new RegExp(SENSITIVE_PATTERNS.ipv4.source, 'g'), startsWord: null });
		if (settings.customPatterns) {
			for (const cp of settings.customPatterns) {
				if (cp.enabled && cp.pattern) {
					try {
						const flags = cp.flags.includes('g') ? cp.flags : cp.flags + 'g';
						matchRegexes.push({ regex: new RegExp(cp.pattern, flags), startsWord: null });
					} catch {
						/* ignore invalid custom regex */
					}
				}
			}
		}
	}

	if (PREVIEW_REGEX_CACHE.size >= MAX_PREVIEW_REGEX_CACHE) {
		const firstKey = PREVIEW_REGEX_CACHE.keys().next().value as string | undefined;
		if (firstKey !== undefined) PREVIEW_REGEX_CACHE.delete(firstKey);
	}
	PREVIEW_REGEX_CACHE.set(cacheKey, matchRegexes);
	return matchRegexes;
}

/**
 * Creates the Markdown Post-Processor callback for Obsidian's Reading View
 */
export function createPreviewMaskProcessor(plugin: ConfitextPlugin) {
	return (element: HTMLElement, context: MarkdownPostProcessorContext): void => {
		if (!plugin.settings.enabled || !plugin.settings.maskReadingView) {
			return;
		}

		if (plugin.currentMode !== 'masking') {
			return;
		}

		// Never mask Obsidian UI / Settings / Style Settings / Modal markdown renders
		if (element.closest(UI_SCOPE_SELECTOR)) {
			return;
		}

		const sourcePath = (context.sourcePath || '').trim();
		const inNoteContainer = Boolean(element.closest(NOTE_CONTAINER_SELECTOR));
		if (!sourcePath && !inNoteContainer) {
			return;
		}

		// Check folder exclusion
		if (sourcePath && isPathExcluded(sourcePath, plugin.settings.excludedFolders)) {
			return;
		}

		// Check frontmatter exclusion
		let noteWords: string[] = [];
		if (context.frontmatter) {
			const fm = context.frontmatter as Record<string, unknown>;
			if (plugin.settings.respectFrontmatterExclusion && fm['confitext'] === false) {
				return;
			}
			const rawWords = fm['confitext-masked-words'] ?? fm['confitext_masked_words'] ?? fm['masked-words'];
			if (Array.isArray(rawWords)) {
				noteWords = rawWords.map(x => String(x).trim()).filter(Boolean);
			} else if (typeof rawWords === 'string') {
				noteWords = rawWords.split(',').map(s => s.trim()).filter(Boolean);
			}
		}

		// Mask text nodes in this container
		maskElementNodes(element, plugin, noteWords);
	};
}

interface TextMatchRange {
	from: number;
	to: number;
	text: string;
}

function findPatternMatchesInText(text: string, regexes: readonly CompiledPreviewRegex[]): TextMatchRange[] {
	if (!text || regexes.length === 0) return [];
	const candidates: TextMatchRange[] = [];

	for (const entry of regexes) {
		const pat = entry.regex;
		pat.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = pat.exec(text)) !== null) {
			if (match[0].length === 0) {
				pat.lastIndex++;
				if (pat.lastIndex > text.length) break;
				continue;
			}
			if (entry.startsWord !== null && match.index > 0) {
				const prevChar = text[match.index - 1];
				if (entry.startsWord ? /[\p{L}\p{N}]/u.test(prevChar) : /[\p{L}\p{N}_]/u.test(prevChar)) {
					if (!pat.global) break;
					continue;
				}
			}
			candidates.push({
				from: match.index,
				to: match.index + match[0].length,
				text: match[0]
			});
			if (!pat.global) break;
		}
	}

	if (candidates.length === 0) return [];
	candidates.sort((a, b) => a.from - b.from || (b.to - b.from) - (a.to - a.from));

	const nonOverlapping: TextMatchRange[] = [];
	let lastTo = -1;
	for (const cand of candidates) {
		if (cand.from >= lastTo) {
			nonOverlapping.push(cand);
			lastTo = cand.to;
		}
	}
	return nonOverlapping;
}

function createMaskedSpan(word: string, plugin: ConfitextPlugin): HTMLSpanElement {
	const glyphs = getStableGlyphs(
		word,
		plugin.settings.glyphStyle,
		plugin.settings.customGlyphs
	);
	const span = createSpan({
		cls: 'confitext-glyph confitext-preview-glyph',
		attr: {
			'aria-label': 'hidden text',
			role: 'presentation',
			'data-confitext': 'preview-mask'
		},
		text: glyphs
	});
	PREVIEW_WORD_MAP.set(span, word);
	PREVIEW_GLYPH_MAP.set(span, glyphs);
	return span;
}

function revealPreviewSpan(span: HTMLElement): void {
	const word = PREVIEW_WORD_MAP.get(span);
	if (word === undefined) return;
	span.classList.add('confitext-preview-revealed');
	span.textContent = word;
}

function maskPreviewSpan(span: HTMLElement): void {
	const glyphs = PREVIEW_GLYPH_MAP.get(span);
	if (glyphs === undefined) return;
	span.classList.remove('confitext-preview-revealed');
	span.textContent = glyphs;
}

function attachDelegatedPreviewListeners(container: HTMLElement): void {
	if (DELEGATED_CONTAINERS.has(container)) return;
	DELEGATED_CONTAINERS.add(container);

	const findGlyph = (target: EventTarget | null): HTMLElement | null => {
		if (!target || typeof (target as Element).closest !== 'function') return null;
		return (target as Element).closest<HTMLElement>('.confitext-preview-glyph');
	};

	let suppressNextClickUntil = 0;

	container.addEventListener('click', (e: MouseEvent) => {
		if (Date.now() < suppressNextClickUntil) {
			e.stopPropagation();
			return;
		}
		const span = findGlyph(e.target);
		if (!span || !container.contains(span)) return;
		e.stopPropagation();
		if (span.classList.contains('confitext-preview-revealed')) {
			maskPreviewSpan(span);
		} else {
			revealPreviewSpan(span);
		}
	});

	let activeHoverSpan: HTMLElement | null = null;
	let hoverTimer: number | null = null;

	const clearHover = (): void => {
		const win = container.ownerDocument.defaultView || window;
		if (hoverTimer !== null) {
			win.clearTimeout(hoverTimer);
			hoverTimer = null;
		}
		if (activeHoverSpan && container.contains(activeHoverSpan) && activeHoverSpan.classList.contains('confitext-preview-revealed')) {
			maskPreviewSpan(activeHoverSpan);
		}
		activeHoverSpan = null;
	};

	container.addEventListener('pointerover', (e: PointerEvent) => {
		const plugin = CONTAINER_PLUGIN_MAP.get(container);
		if (!plugin?.settings.enableHoverReveal) return;
		if (e.pointerType === 'touch') return;
		const span = findGlyph(e.target);
		if (!span || span === activeHoverSpan) return;
		clearHover();
		activeHoverSpan = span;
		const win = container.ownerDocument.defaultView || window;
		hoverTimer = win.setTimeout(() => {
			if (activeHoverSpan === span && container.contains(span)) {
				revealPreviewSpan(span);
			}
		}, plugin.settings.hoverRevealDelayMs || 500);
	});

	container.addEventListener('pointerout', (e: PointerEvent) => {
		if (!activeHoverSpan) return;
		const related = e.relatedTarget as Node | null;
		if (related && activeHoverSpan.contains(related)) return;
		clearHover();
	});

	// Mobile long-press gesture reveal (mobileSwipeGestureReveal)
	let longPressTimer: number | null = null;
	let longPressSpan: HTMLElement | null = null;
	let startX = 0;
	let startY = 0;

	const cancelLongPress = (): void => {
		if (longPressTimer !== null) {
			const win = container.ownerDocument.defaultView || window;
			win.clearTimeout(longPressTimer);
			longPressTimer = null;
		}
		longPressSpan = null;
	};

	container.addEventListener('pointerdown', (e: PointerEvent) => {
		const plugin = CONTAINER_PLUGIN_MAP.get(container);
		if (!plugin?.settings.mobileSwipeGestureReveal) return;
		if (e.pointerType !== 'touch' && !Platform.isMobile) return;
		const span = findGlyph(e.target);
		if (!span || !container.contains(span)) return;
		cancelLongPress();
		longPressSpan = span;
		startX = e.clientX;
		startY = e.clientY;
		const win = container.ownerDocument.defaultView || window;
		longPressTimer = win.setTimeout(() => {
			longPressTimer = null;
			if (longPressSpan && container.contains(longPressSpan)) {
				revealPreviewSpan(longPressSpan);
				plugin.triggerHaptic?.(15);
				suppressNextClickUntil = Date.now() + 600;
			}
			longPressSpan = null;
		}, 450);
	}, { passive: true });

	container.addEventListener('pointermove', (e: PointerEvent) => {
		if (!longPressTimer) return;
		if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) {
			cancelLongPress();
		}
	}, { passive: true });

	container.addEventListener('pointerup', cancelLongPress, { passive: true });
	container.addEventListener('pointercancel', cancelLongPress, { passive: true });
}

/**
 * Recursively inspects and masks text nodes in an element
 */
export function maskElementNodes(element: HTMLElement, plugin: ConfitextPlugin, noteWords: string[] = []): void {
	if (element.closest(UI_SCOPE_SELECTOR)) {
		return;
	}

	const isTargetedOnly = plugin.settings.maskingScope === 'targeted-only';
	const doc = element.ownerDocument || document;
	const matchRegexes = getCompiledPreviewRegexes(plugin.settings, noteWords);

	if (isTargetedOnly && matchRegexes.length === 0) {
		return;
	}

	CONTAINER_PLUGIN_MAP.set(element, plugin);
	attachDelegatedPreviewListeners(element);

	const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
		acceptNode(node: Node) {
			const parent = node.parentElement;
			if (!parent) return NodeFilter.FILTER_REJECT;

			if (parent.closest(EXCLUDED_SELECTOR)) {
				return NodeFilter.FILTER_REJECT;
			}

			if (!node.textContent || !node.textContent.trim()) {
				return NodeFilter.FILTER_REJECT;
			}

			return NodeFilter.FILTER_ACCEPT;
		}
	});

	const textNodes: Text[] = [];
	let currentNode = walker.nextNode();
	while (currentNode) {
		textNodes.push(currentNode as Text);
		currentNode = walker.nextNode();
	}

	const maskSpecial = !!plugin.settings.maskSpecialCharacters;
	const splitRegex = maskSpecial ? WORD_SPLIT_REGEX : WORD_AND_SPECIAL_SPLIT_REGEX;

	const appendGap = (fragment: DocumentFragment, gapText: string): boolean => {
		if (!gapText) return false;
		if (isTargetedOnly) {
			fragment.appendChild(doc.createTextNode(gapText));
			return false;
		}

		const parts = gapText.split(splitRegex);
		let maskedAny = false;
		for (const part of parts) {
			if (!part) continue;
			if (WORD_SPLIT_REGEX.test(part) || (!maskSpecial && SPECIAL_CHARS_ONLY_REGEX.test(part))) {
				fragment.appendChild(doc.createTextNode(part));
			} else {
				maskedAny = true;
				fragment.appendChild(createMaskedSpan(part, plugin));
			}
		}
		return maskedAny;
	};

	for (const textNode of textNodes) {
		const text = textNode.textContent;
		if (!text || !text.trim()) continue;

		const fragment = createFragment();
		let hasMaskedWord = false;
		const patternMatches = findPatternMatchesInText(text, matchRegexes);

		let cursor = 0;
		for (const match of patternMatches) {
			if (match.from > cursor) {
				if (appendGap(fragment, text.slice(cursor, match.from))) {
					hasMaskedWord = true;
				}
			}
			hasMaskedWord = true;
			fragment.appendChild(createMaskedSpan(match.text, plugin));
			cursor = match.to;
		}

		if (cursor < text.length) {
			if (appendGap(fragment, text.slice(cursor))) {
				hasMaskedWord = true;
			}
		}

		if (hasMaskedWord && textNode.parentNode) {
			textNode.parentNode.replaceChild(fragment, textNode);
		}
	}
}
