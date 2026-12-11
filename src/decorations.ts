/**
 * Confitext - CodeMirror 6 Replacement Widgets and Decoration Builder
 */

import { Platform } from 'obsidian';
import { WidgetType, Decoration, DecorationSet } from '@codemirror/view';
import { RangeSetBuilder, EditorSelection, EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { ConfitextMode, ConfitextSettings } from './types';
import { getStableGlyphs } from './glyphs';
import {
	tokenizeWords,
	findTargetedTokens,
	isWordSelected,
	isWordBeingComposed,
	findExcludedRanges,
	findMarkdownFormattingRanges,
	getLineRangeAt,
	getParagraphRangeAt
} from './tokenizer';
import { AnimationManager } from './animation';
import { isNoteMaskingDisabled, getNoteMaskedWords } from './rules';

const WIDGET_WORD_MAP = new WeakMap<HTMLElement, string>();

const FORMATTING_NODE_NAMES = new Set([
	'HeaderMark',
	'QuoteMark',
	'ListMark',
	'EmphasisMark',
	'StrikethroughMark',
	'HighlightMark',
	'CodeMark',
	'LinkMark',
	'TaskMarker',
	'HorizontalRule',
	'TableDelimiter',
	'Formatting'
]);

function isFormattingNodeName(name: string): boolean {
	if (FORMATTING_NODE_NAMES.has(name)) return true;
	return name.startsWith('formatting');
}

/**
 * Returns the original plaintext word associated with a live editor MaskWidget DOM element
 */
export function getWidgetWord(el: HTMLElement): string | undefined {
	return WIDGET_WORD_MAP.get(el);
}

export class MaskWidget extends WidgetType {
	private static lastPointerWasTouch = false;

	constructor(
		readonly word: string,
		readonly glyphs: string,
		readonly stage: 'scramble' | 'settling' | 'stable' | 'glitch',
		readonly settings: ConfitextSettings,
		readonly matrixEnter = false,
		readonly isGlitch = false
	) {
		super();
	}

	toDOM(): HTMLElement {
		const className =
			'confitext-glyph' +
			(this.stage !== 'stable' ? ` confitext-${this.stage}` : '') +
			(this.matrixEnter ? ' matrix-enter' : '') +
			(this.isGlitch ? ' confitext-glitch' : '');
		const attr: Record<string, string> = {
			'aria-label': 'hidden text',
			role: 'presentation',
			'data-confitext': 'mask',
			'data-word-len': String(this.word.length)
		};
		if (this.isGlitch) {
			attr['data-glitch-text'] = this.glyphs;
		}
		const span = createSpan({
			cls: className,
			attr
		});
		WIDGET_WORD_MAP.set(span, this.word);

		if (this.matrixEnter) {
			Array.from(this.glyphs).forEach((glyph, index) => {
				const character = createSpan({ cls: 'confitext-glyph-character', text: glyph });
				character.style.setProperty('--matrix-character-index', String(index));
				span.appendChild(character);
			});
		} else {
			span.textContent = this.glyphs;
		}

		if (this.settings.enableHoverReveal) {
			let hoverTimer: number | null = null;
			const getWin = (): Window => span.ownerDocument.defaultView || window;
			span.addEventListener('pointerenter', () => {
				hoverTimer = getWin().setTimeout(() => {
					if (span.isConnected) {
						span.textContent = this.word;
						span.addClass('confitext-hover-revealed');
					}
				}, this.settings.hoverRevealDelayMs || 500);
			});
			span.addEventListener('pointerleave', () => {
				if (hoverTimer !== null) {
					getWin().clearTimeout(hoverTimer);
					hoverTimer = null;
				}
				if (span.isConnected && span.hasClass('confitext-hover-revealed')) {
					span.removeClass('confitext-hover-revealed');
					if (this.matrixEnter) {
						span.textContent = '';
						Array.from(this.glyphs).forEach((glyph, index) => {
							const character = createSpan({ cls: 'confitext-glyph-character', text: glyph });
							character.style.setProperty('--matrix-character-index', String(index));
							span.appendChild(character);
						});
					} else {
						span.textContent = this.glyphs;
					}
				}
			});
		}

		return span;
	}

	eq(other: MaskWidget): boolean {
		return (
			this.glyphs === other.glyphs &&
			this.stage === other.stage &&
			this.word === other.word &&
			this.matrixEnter === other.matrixEnter &&
			this.isGlitch === other.isGlitch &&
			this.settings.animationStyle === other.settings.animationStyle &&
			this.settings.glyphStyle === other.settings.glyphStyle &&
			this.settings.customGlyphs === other.settings.customGlyphs &&
			this.settings.maskColorTheme === other.settings.maskColorTheme &&
			this.settings.customColor === other.settings.customColor &&
			this.settings.enableHoverReveal === other.settings.enableHoverReveal &&
			this.settings.hoverRevealDelayMs === other.settings.hoverRevealDelayMs
		);
	}

	ignoreEvent(event: Event): boolean {
		// On touch devices, ignore touch pointer events on mask widgets to prevent
		// accidental cursor placement inside masked words. Allow mouse/pen events
		// (including iPadOS/Android external trackpad & mouse) and desktop selection.
		if (event.type === 'pointerdown') {
			const pointerType = (event as PointerEvent).pointerType;
			const isTouch = pointerType === 'touch' || !pointerType;
			MaskWidget.lastPointerWasTouch = isTouch;
			return Platform.isMobile && isTouch;
		}
		if (event.type === 'mousedown') {
			return Platform.isMobile && (MaskWidget.lastPointerWasTouch || Platform.isPhone);
		}
		return false;
	}
}

interface PendingDecorationItem {
	from: number;
	to: number;
	kind: 'hide-formatting' | 'mask-word';
	decoration: Decoration;
}

/**
 * Builds the decoration set for masked words (and optional hidden formatting) across visible document ranges
 */
export function buildMaskDecorations(
	docText: string,
	selection: EditorSelection,
	visibleRanges: readonly { from: number; to: number }[],
	mode: ConfitextMode,
	settings: ConfitextSettings,
	animationManager: AnimationManager | null,
	filePath?: string,
	viewComposing = false,
	panicLocked = false,
	editorState?: EditorState
): DecorationSet {
	// If plugin is disabled, paused, or in reveal-all mode, return no decorations
	if (!settings.enabled || mode !== 'masking') {
		return Decoration.none;
	}

	// Check if this note is excluded by folder path or YAML frontmatter (confitext: false)
	if (isNoteMaskingDisabled(docText, filePath, settings)) {
		return Decoration.none;
	}

	// Merge contiguous or overlapping visible ranges (e.g. from folds)
	const mergedRanges: { from: number; to: number }[] = [];
	for (const range of visibleRanges) {
		const rFrom = Math.max(0, range.from);
		const rTo = Math.min(docText.length, range.to);
		if (rFrom >= rTo) continue;

		const last = mergedRanges[mergedRanges.length - 1];
		if (last && rFrom <= last.to) {
			last.to = Math.max(last.to, rTo);
		} else {
			mergedRanges.push({ from: rFrom, to: rTo });
		}
	}

	// Safe mobile & initial layout fallback: if visibleRanges has not yet been measured by CodeMirror
	if (mergedRanges.length === 0 && docText.length > 0) {
		mergedRanges.push({ from: 0, to: Math.min(docText.length, 6000) });
	}

	// Precompute/retrieve syntax exclusions once per document update pass
	const syntaxExcludedRanges = findExcludedRanges(docText, settings);

	// Retrieve note-specific frontmatter words
	const noteWords = getNoteMaskedWords(docText);

	// Precompute active unmasked ranges for line/paragraph trigger modes (ignored when panicLocked)
	const activeTriggerRanges: { from: number; to: number }[] = [];
	if (!panicLocked) {
		if (settings.maskTriggerMode === 'line') {
			for (const range of selection.ranges) {
				activeTriggerRanges.push(getLineRangeAt(docText, range.head));
				if (!range.empty) {
					activeTriggerRanges.push(getLineRangeAt(docText, range.anchor));
				}
			}
		} else if (settings.maskTriggerMode === 'paragraph') {
			for (const range of selection.ranges) {
				const paraRange = getParagraphRangeAt(docText, range.head);
				if (paraRange) activeTriggerRanges.push(paraRange);
				if (!range.empty) {
					const anchorPara = getParagraphRangeAt(docText, range.anchor);
					if (anchorPara) activeTriggerRanges.push(anchorPara);
				}
			}
		}
	}

	// Active lines where Markdown formatting remains visible while editing (unless panicLocked)
	const activeFormattingLines: { from: number; to: number }[] = [];
	if (settings.hideMarkdownFormatting && !panicLocked) {
		for (const range of selection.ranges) {
			activeFormattingLines.push(getLineRangeAt(docText, range.head));
			if (!range.empty) {
				activeFormattingLines.push(getLineRangeAt(docText, range.anchor));
			}
		}
	}

	const pending: PendingDecorationItem[] = [];

	for (const range of mergedRanges) {
		const tokens =
			settings.maskingScope === 'targeted-only'
				? findTargetedTokens(docText, range.from, range.to, settings, noteWords, syntaxExcludedRanges)
				: tokenizeWords(docText, range.from, range.to, settings, syntaxExcludedRanges);

		for (const token of tokens) {
			if (token.from >= token.to) continue;

			// 1. Selection Check (suppressed when panicLocked)
			if (!panicLocked && settings.revealSelectedText) {
				const isSelected = isWordSelected(
					token,
					selection.ranges,
					settings.revealEntireWordOnSelection
				);
				if (isSelected) {
					continue;
				}
			}

			// 2. Trigger Mode & Composition Check (suppressed when panicLocked)
			if (!panicLocked) {
				if (settings.maskTriggerMode === 'line' || settings.maskTriggerMode === 'paragraph') {
					const isActive = activeTriggerRanges.some(
						ar => (token.from < ar.to && token.to > ar.from) || (token.from >= ar.from && token.to <= ar.to)
					);
					if (isActive) {
						continue;
					}
				} else {
					const isComposing = selection.ranges.some(r =>
						r.empty && isWordBeingComposed(token, r.head, docText, settings.revealOnCursorInsideWord || viewComposing)
					);
					if (isComposing) {
						continue;
					}
				}
			}

			// 3. Determine if word is in active scramble/glitch/settling animation
			let glyphs: string;
			let stage: 'scramble' | 'settling' | 'stable' | 'glitch' = 'stable';
			let isGlitch = false;

			const anim = animationManager?.getAnimation(token.from, token.to, token.text);
			if (anim) {
				glyphs = anim.glyphs;
				stage = anim.stage;
				isGlitch = anim.isGlitch;
			} else {
				glyphs = getStableGlyphs(token.text, settings.glyphStyle, settings.customGlyphs);
			}

			// 4. Queue atomic replacement decoration
			const matrixEnter =
				Platform.isPhone &&
				!!animationManager?.isMatrixEnter(token.from, token.to, token.text);
			const widget = new MaskWidget(
				token.text,
				glyphs,
				stage,
				settings,
				matrixEnter,
				isGlitch
			);
			pending.push({
				from: token.from,
				to: token.to,
				kind: 'mask-word',
				decoration: Decoration.replace({
					widget,
					inclusive: false
				})
			});
		}

		// Collect Markdown formatting tokens to hide while masking is active
		if (settings.hideMarkdownFormatting) {
			const formattingRanges: { from: number; to: number }[] = [];
			let foundViaSyntaxTree = false;

			if (editorState) {
				const tree = syntaxTree(editorState);
				tree.iterate({
					from: range.from,
					to: range.to,
					enter(node) {
						if (isFormattingNodeName(node.name) && node.from < node.to) {
							foundViaSyntaxTree = true;
							formattingRanges.push({
								from: Math.max(range.from, node.from),
								to: Math.min(range.to, node.to)
							});
						}
					}
				});
			}

			if (!foundViaSyntaxTree) {
				for (const fr of findMarkdownFormattingRanges(docText, range.from, range.to)) {
					formattingRanges.push(fr);
				}
			}

			const hideDeco = Decoration.replace({});
			for (const fr of formattingRanges) {
				if (fr.from >= fr.to) continue;

				// Never hide frontmatter or fenced code block syntax
				const inFrontmatterOrCode = syntaxExcludedRanges.some(
					er => (er.type === 'frontmatter' || er.type === 'code-block') && fr.from < er.to && fr.to > er.from
				);
				if (inFrontmatterOrCode) continue;

				// Keep formatting visible on active cursor lines unless panicLocked
				if (!panicLocked) {
					const onActiveLine = activeFormattingLines.some(
						al => fr.from <= al.to && fr.to >= al.from
					);
					if (onActiveLine) continue;
				}

				pending.push({
					from: fr.from,
					to: fr.to,
					kind: 'hide-formatting',
					decoration: hideDeco
				});
			}
		}
	}

	pending.sort(
		(a, b) =>
			a.from - b.from ||
			(a.kind === b.kind ? a.to - b.to : a.kind === 'hide-formatting' ? -1 : 1)
	);

	const builder = new RangeSetBuilder<Decoration>();
	let lastTo = -1;
	for (const item of pending) {
		if (item.from < lastTo || item.from >= item.to) {
			continue;
		}
		builder.add(item.from, item.to, item.decoration);
		lastTo = item.to;
	}

	return builder.finish();
}
