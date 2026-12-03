/**
 * Confitext - CodeMirror 6 Replacement Widgets and Decoration Builder
 */

import { Platform } from 'obsidian';
import { WidgetType, Decoration, DecorationSet } from '@codemirror/view';
import { RangeSetBuilder, EditorSelection } from '@codemirror/state';
import { ConfitextMode, ConfitextSettings } from './types';
import { getStableGlyphs } from './glyphs';
import {
	tokenizeWords,
	findTargetedTokens,
	isWordSelected,
	isWordBeingComposed,
	findExcludedRanges,
	getLineRangeAt,
	getParagraphRangeAt
} from './tokenizer';
import { AnimationManager } from './animation';
import { isNoteMaskingDisabled, getNoteMaskedWords } from './rules';

const WIDGET_WORD_MAP = new WeakMap<HTMLElement, string>();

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
		readonly stage: 'scramble' | 'settling' | 'stable',
		readonly settings: ConfitextSettings,
		readonly matrixEnter = false
	) {
		super();
	}

	toDOM(): HTMLElement {
		const className =
			'confitext-glyph' +
			(this.stage !== 'stable' ? ` confitext-${this.stage}` : '') +
			(this.matrixEnter ? ' matrix-enter' : '');
		const span = createSpan({
			cls: className,
			attr: {
				'aria-label': 'hidden text',
				role: 'presentation',
				'data-confitext': 'mask',
				'data-word-len': String(this.word.length)
			}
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

/**
 * Builds the decoration set for masked words across visible document ranges
 */
export function buildMaskDecorations(
	docText: string,
	selection: EditorSelection,
	visibleRanges: readonly { from: number; to: number }[],
	mode: ConfitextMode,
	settings: ConfitextSettings,
	animationManager: AnimationManager | null,
	filePath?: string,
	viewComposing = false
): DecorationSet {
	// If plugin is disabled, paused, or in reveal-all mode, return no decorations
	if (!settings.enabled || mode !== 'masking') {
		return Decoration.none;
	}

	// Check if this note is excluded by folder path or YAML frontmatter (confitext: false)
	if (isNoteMaskingDisabled(docText, filePath, settings)) {
		return Decoration.none;
	}

	const builder = new RangeSetBuilder<Decoration>();
	let lastTo = -1;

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
	// (e.g. during app startup on mobile), immediately mask the initial viewport to prevent cleartext exposure flash
	// while preventing JS thread freeze on long documents.
	if (mergedRanges.length === 0 && docText.length > 0) {
		mergedRanges.push({ from: 0, to: Math.min(docText.length, 6000) });
	}

	// Precompute/retrieve syntax exclusions once per document update pass
	const syntaxExcludedRanges = findExcludedRanges(docText, settings);

	// Retrieve note-specific frontmatter words
	const noteWords = getNoteMaskedWords(docText);

	// Precompute active unmasked ranges for line/paragraph trigger modes
	const activeTriggerRanges: { from: number; to: number }[] = [];
	if (settings.maskTriggerMode === 'line') {
		for (const range of selection.ranges) {
			const lineRange = getLineRangeAt(docText, range.head);
			activeTriggerRanges.push(lineRange);
			if (!range.empty) {
				const anchorLine = getLineRangeAt(docText, range.anchor);
				activeTriggerRanges.push(anchorLine);
			}
		}
	} else if (settings.maskTriggerMode === 'paragraph') {
		for (const range of selection.ranges) {
			const paraRange = getParagraphRangeAt(docText, range.head);
			if (paraRange) {
				activeTriggerRanges.push(paraRange);
			}
			if (!range.empty) {
				const anchorPara = getParagraphRangeAt(docText, range.anchor);
				if (anchorPara) {
					activeTriggerRanges.push(anchorPara);
				}
			}
		}
	}

	for (const range of mergedRanges) {
		const tokens =
			settings.maskingScope === 'targeted-only'
				? findTargetedTokens(docText, range.from, range.to, settings, noteWords, syntaxExcludedRanges)
				: tokenizeWords(docText, range.from, range.to, settings, syntaxExcludedRanges);

		for (const token of tokens) {
			// Ensure strictly monotonic order and avoid duplicate decorations across ranges
			if (token.from < lastTo || token.from >= token.to) {
				continue;
			}

			// 1. Selection Check: If word is selected, reveal it
			if (settings.revealSelectedText) {
				const isSelected = isWordSelected(
					token,
					selection.ranges,
					settings.revealEntireWordOnSelection
				);
				if (isSelected) {
					continue; // Do not mask; renders as readable plain text
				}
			}

			// 2. Trigger Mode & Composition Check
			if (settings.maskTriggerMode === 'line' || settings.maskTriggerMode === 'paragraph') {
				// In line/paragraph mode, if token intersects any active cursor line/paragraph, keep unmasked
				const isActive = activeTriggerRanges.some(
					ar => (token.from < ar.to && token.to > ar.from) || (token.from >= ar.from && token.to <= ar.to)
				);
				if (isActive) {
					continue; // Do not mask; line or paragraph is active
				}
			} else {
				// Default 'word' mode: check if word is actively being composed/edited at ANY active caret
				const isComposing = selection.ranges.some(r =>
					r.empty && isWordBeingComposed(token, r.head, docText, settings.revealOnCursorInsideWord || viewComposing)
				);
				if (isComposing) {
					continue; // Do not mask; actively being typed
				}
			}

			// 3. Determine if word is in active scramble/settling animation
			let glyphs: string;
			let stage: 'scramble' | 'settling' | 'stable' = 'stable';

			const anim = animationManager?.getAnimation(token.from, token.to, token.text);
			if (anim) {
				glyphs = anim.glyphs;
				stage = anim.stage;
			} else {
				glyphs = getStableGlyphs(token.text, settings.glyphStyle, settings.customGlyphs);
			}

			// 4. Create atomic replacement decoration
			const matrixEnter =
				Platform.isPhone &&
				!!animationManager?.isMatrixEnter(token.from, token.to, token.text);
			const widget = new MaskWidget(
				token.text,
				glyphs,
				stage,
				settings,
				matrixEnter
			);
			builder.add(
				token.from,
				token.to,
				Decoration.replace({
					widget,
					inclusive: false
				})
			);
			lastTo = token.to;
		}
	}

	return builder.finish();
}
