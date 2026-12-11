/**
 * Confitext - CodeMirror 6 Editor Extension & ViewPlugin
 */

import { Platform, editorInfoField } from 'obsidian';
import {
	EditorView,
	ViewPlugin,
	ViewUpdate,
	PluginValue,
	Decoration,
	DecorationSet
} from '@codemirror/view';
import { Extension, EditorSelection, EditorState } from '@codemirror/state';
import {
	confitextStateField,
	animationTickEffect,
	setModeEffect,
	setSettingsEffect,
	setFilePathEffect,
	setPanicEffect,
	initialEditorState,
	ConfitextEditorState
} from './state';
import { buildMaskDecorations, getWidgetWord } from './decorations';
import { AnimationManager } from './animation';
import { getStableGlyphs } from './glyphs';
import { getNoteMaskedWords, isNoteMaskingDisabled } from './rules';
import { tokenizeWords, findTargetedTokens, getLineRangeAt, getParagraphRangeAt } from './tokenizer';

const MOUNTED_EDITOR_VIEWS = new Set<EditorView>();
const SUPPRESS_CLICK_UNTIL = new WeakMap<EditorView, number>();
const MAX_PASTE_ANIMATIONS = 60;

/**
 * Returns all currently mounted CodeMirror 6 EditorView instances
 * (includes MarkdownView, Canvas note cards, embedded note editors, table cells, and popouts)
 */
export function getMountedEditorViews(): readonly EditorView[] {
	return Array.from(MOUNTED_EDITOR_VIEWS);
}

function isNonNoteEditor(view: EditorView): boolean {
	if (view.dom.closest('.modal-container, .vertical-tab-content, .setting-item, .style-settings-container, .prompt')) {
		return true;
	}
	try {
		if (editorInfoField) {
			const info = view.state.field(editorInfoField, false);
			if (
				info &&
				!info.file &&
				!view.dom.closest('.canvas-node-content, .markdown-embed-content, .cm-table-widget, .markdown-source-view')
			) {
				return true;
			}
		}
	} catch {
		/* ignore when editorInfoField is absent in standalone CM6 tests */
	}
	return false;
}

function resolveEditorFilePath(state: EditorState, fallback?: string): string {
	try {
		if (editorInfoField) {
			const info = state.field(editorInfoField, false);
			if (info?.file?.path) {
				return info.file.path;
			}
		}
	} catch {
		/* ignore when editorInfoField is absent in standalone CM6 tests */
	}
	return fallback || '';
}

function getEditorWindow(view: EditorView): Window | null {
	const domWithWin = view.dom as HTMLElement & { win?: Window };
	return domWithWin.win ?? view.dom.ownerDocument.defaultView ?? (typeof window !== 'undefined' ? window : null);
}

function liftPrivacyVeil(doc: Document | undefined | null): void {
	if (doc?.body?.classList.contains('confitext-veil')) {
		doc.body.classList.remove('confitext-veil');
	}
	if (typeof document !== 'undefined' && document !== doc && document.body?.classList.contains('confitext-veil')) {
		document.body.classList.remove('confitext-veil');
	}
}

export class ConfitextViewPlugin implements PluginValue {
	decorations: DecorationSet;
	private animationManager: AnimationManager;
	private prevSelection: EditorSelection;

	constructor(readonly view: EditorView) {
		MOUNTED_EDITOR_VIEWS.add(view);

		const getState = (): ConfitextEditorState => {
			return view.state.field(confitextStateField, false) || initialEditorState;
		};

		this.prevSelection = view.state.selection;
		this.animationManager = new AnimationManager(
			() => getState().settings,
			() => getEditorWindow(this.view)
		);

		// Frame callback for scrambling/glitch animation ticks
		this.animationManager.setFrameCallback(() => {
			if (!this.view || !this.view.dom || !this.view.dom.isConnected) {
				this.animationManager.clear();
				return;
			}
			try {
				this.view.dispatch({ effects: animationTickEffect.of() });
			} catch {
				// Suppress dispatch if editor is currently in a transaction
			}
		});

		// Build initial decorations (skip non-note UI editors)
		const state = getState();
		if (isNonNoteEditor(view)) {
			this.decorations = Decoration.none;
		} else {
			const filePath = resolveEditorFilePath(view.state, state.filePath);
			this.decorations = buildMaskDecorations(
				view.state.doc.toString(),
				view.state.selection,
				view.visibleRanges,
				state.mode,
				state.settings,
				this.animationManager,
				filePath,
				view.composing,
				!!state.panicLocked,
				view.state
			);
		}

		// Lift instant startup privacy veil once initial decorations mount
		const ownerDoc = view.dom.ownerDocument;
		const ownerWin = getEditorWindow(view);
		if (ownerDoc?.body?.classList.contains('confitext-veil') || (typeof document !== 'undefined' && document.body?.classList.contains('confitext-veil'))) {
			if (ownerWin && typeof ownerWin.requestAnimationFrame === 'function') {
				ownerWin.requestAnimationFrame(() => liftPrivacyVeil(ownerDoc));
			} else {
				liftPrivacyVeil(ownerDoc);
			}
		}
	}

	update(update: ViewUpdate): void {
		if (isNonNoteEditor(update.view)) {
			if (this.decorations.size > 0) {
				this.decorations = Decoration.none;
			}
			return;
		}

		const state: ConfitextEditorState =
			update.state.field(confitextStateField, false) || initialEditorState;
		const filePath = resolveEditorFilePath(update.state, state.filePath);

		// Fast-path: if plugin is disabled or in revealed/paused mode, clear decorations and return
		if (!state.settings.enabled || state.mode !== 'masking') {
			if (this.decorations.size > 0) {
				this.decorations = Decoration.none;
			}
			liftPrivacyVeil(update.view.dom.ownerDocument);
			return;
		}

		let cachedDocText: string | null = null;
		const getDocText = (): string => {
			if (cachedDocText === null) {
				cachedDocText = update.state.doc.toString();
			}
			return cachedDocText;
		};

		let shouldRebuild = false;

		// 1. Check for document changes and word completion delimiter typing
		if (update.docChanged) {
			shouldRebuild = true;
			this.animationManager.mapPositions(update.changes);

			if (
				state.mode === 'masking' &&
				state.settings.maskNewlyCompletedWords &&
				state.settings.enableAnimation
			) {
				const fullDoc = getDocText();
				const triggerMode = state.settings.maskTriggerMode || 'word';
				const targetSet = new Set<string>();
				if (state.settings.maskingScope === 'targeted-only') {
					const noteWords = getNoteMaskedWords(fullDoc);
					for (const word of [
						...(state.settings.globalMaskedWords || []),
						...(noteWords || [])
					]) {
						const trimmed = word.trim();
						if (trimmed) {
							targetSet.add(
								state.settings.caseSensitiveTargeting ? trimmed : trimmed.toLowerCase()
							);
						}
					}
				}

				const isPhone = Platform.isPhone;
				const isTargeted = state.settings.maskingScope === 'targeted-only';
				const isWordTargeted = (word: string): boolean => {
					if (!isTargeted) return true;
					const key = state.settings.caseSensitiveTargeting ? word : word.toLowerCase();
					return targetSet.has(key);
				};

				const viewport = update.view.viewport;
				let registeredCount = 0;

				update.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
					const insertedStr = inserted.toString();
					// Clamp bulk-inserted animation ranges to the visible viewport and cap count for speed
					const animFrom = Math.max(fromB, viewport.from);
					const animTo = Math.min(toB, viewport.to);
					const insertedTokens =
						insertedStr.length > 1 && animTo > animFrom
							? tokenizeWords(fullDoc, animFrom, animTo, state.settings).filter(
									token => token.from < animTo && token.to > animFrom
							  )
							: [];

					for (const token of insertedTokens) {
						if (registeredCount >= MAX_PASTE_ANIMATIONS) break;
						if (!isWordTargeted(token.text)) continue;
						const stable = getStableGlyphs(
							token.text,
							state.settings.glyphStyle,
							state.settings.customGlyphs
						);
						this.animationManager.registerWordAnimation(
							token.from,
							token.to,
							token.text,
							stable,
							isPhone
						);
						registeredCount++;
					}

					if (triggerMode === 'word') {
						// A single typed delimiter completes the word immediately before it (skip during IME composition).
						if (
							!update.view.composing &&
							insertedTokens.length === 0 &&
							/[\s\u00A0\u2000-\u200B\u202F.,!?;:"“”‘’„‟…—–\u3000-\u303F\uFF00-\uFF0F()[\]{}>/\\]/u.test(insertedStr) &&
							fromB > 0
						) {
							const textBefore = fullDoc.slice(0, fromB);
							const wordMatch = textBefore.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*$/u);
							if (wordMatch && wordMatch.index !== undefined) {
								const word = wordMatch[0];
								const wordFrom = wordMatch.index;
								const wordTo = fromB;
								if (!isWordTargeted(word)) return;
								this.animationManager.registerWordAnimation(
									wordFrom,
									wordTo,
									word,
									getStableGlyphs(word, state.settings.glyphStyle, state.settings.customGlyphs),
									isPhone
								);
							}
						}
					} else if (triggerMode === 'line') {
						// Line mode: Trigger masking/animation when user completes a line via newline (Enter)
						if (!update.view.composing && /[\r\n]/u.test(insertedStr) && fromB > 0) {
							const prevLine = getLineRangeAt(fullDoc, fromB - 1);
							if (prevLine.from < prevLine.to) {
								const lineTokens = tokenizeWords(fullDoc, prevLine.from, prevLine.to, state.settings);
								for (const token of lineTokens) {
									if (registeredCount >= MAX_PASTE_ANIMATIONS) break;
									if (!isWordTargeted(token.text)) continue;
									const stable = getStableGlyphs(
										token.text,
										state.settings.glyphStyle,
										state.settings.customGlyphs
									);
									this.animationManager.registerWordAnimation(token.from, token.to, token.text, stable);
									registeredCount++;
								}
							}
						}
					} else if (triggerMode === 'paragraph') {
						// Paragraph mode: Trigger masking/animation when user creates a blank line gap
						if (!update.view.composing && /[\r\n]/u.test(insertedStr) && fromB > 0) {
							const textBefore = fullDoc.slice(0, fromB);
							if (/\n[ \t]*$/u.test(textBefore)) {
								const nonBlankIdx = textBefore.search(/\S[^\S\r\n]*\r?\n[ \t]*$/u);
								if (nonBlankIdx !== -1) {
									const paraRange = getParagraphRangeAt(fullDoc, nonBlankIdx);
									if (paraRange) {
										const paraTokens = tokenizeWords(fullDoc, paraRange.from, paraRange.to, state.settings);
										for (const token of paraTokens) {
											if (registeredCount >= MAX_PASTE_ANIMATIONS) break;
											if (!isWordTargeted(token.text)) continue;
											const stable = getStableGlyphs(
												token.text,
												state.settings.glyphStyle,
												state.settings.customGlyphs
											);
											this.animationManager.registerWordAnimation(token.from, token.to, token.text, stable);
											registeredCount++;
										}
									}
								}
							}
						}
					}
				});
			}
		}

		// 2. Selection changes (reveals selected words / restores masking on clear)
		if (update.selectionSet) {
			shouldRebuild = true;

			if (
				!state.panicLocked &&
				state.mode === 'masking' &&
				state.settings.restoreMaskingAfterSelection &&
				state.settings.enableAnimation &&
				this.prevSelection &&
				!this.prevSelection.main.empty &&
				update.state.selection.main.empty
			) {
				const fullDoc = getDocText();
				const noteWords = getNoteMaskedWords(fullDoc);
				let restoreCount = 0;
				for (const selRange of this.prevSelection.ranges) {
					if (selRange.from < selRange.to) {
						const revealedTokens =
							state.settings.maskingScope === 'targeted-only'
								? findTargetedTokens(
										fullDoc,
										selRange.from,
										selRange.to,
										state.settings,
										noteWords
								  )
								: tokenizeWords(fullDoc, selRange.from, selRange.to, state.settings);

						for (const token of revealedTokens) {
							if (restoreCount >= MAX_PASTE_ANIMATIONS) break;
							const stable = getStableGlyphs(
								token.text,
								state.settings.glyphStyle,
								state.settings.customGlyphs
							);
							this.animationManager.registerWordAnimation(
								token.from,
								token.to,
								token.text,
								stable
							);
							restoreCount++;
						}
					}
				}
			}

			this.prevSelection = update.state.selection;
		} else if (update.docChanged) {
			this.prevSelection = update.state.selection;
		}

		// 3. Viewport scrolling, geometry measurement & layout height changes
		if (update.viewportChanged || update.geometryChanged || update.heightChanged) {
			shouldRebuild = true;
		}

		// 4. Zero-decoration recovery fallback (ensures cold boot layout measure builds decorations immediately)
		if (this.decorations.size === 0 && update.state.doc.length > 0) {
			shouldRebuild = true;
		}

		// 5. Confitext State Effects
		for (const trEffect of update.transactions.flatMap(t => t.effects)) {
			if (
				trEffect.is(setModeEffect) ||
				trEffect.is(setSettingsEffect) ||
				trEffect.is(setFilePathEffect) ||
				trEffect.is(setPanicEffect)
			) {
				shouldRebuild = true;
				break;
			}
			if (trEffect.is(animationTickEffect) && this.animationManager.hasActiveAnimations()) {
				shouldRebuild = true;
				break;
			}
		}

		if (shouldRebuild) {
			this.decorations = buildMaskDecorations(
				getDocText(),
				update.state.selection,
				update.view.visibleRanges,
				state.mode,
				state.settings,
				this.animationManager,
				filePath,
				update.view.composing,
				!!state.panicLocked,
				update.state
			);
			liftPrivacyVeil(update.view.dom.ownerDocument);
		}
	}

	destroy(): void {
		MOUNTED_EDITOR_VIEWS.delete(this.view);
		this.animationManager.destroy();
	}
}

/**
 * Creates the combined CodeMirror 6 extension for Confitext
 */
export function createConfitextExtension(): Extension {
	let touchLongPressTimer: number | null = null;
	let touchPeekRevertTimer: number | null = null;
	let touchTargetGlyph: HTMLElement | null = null;
	let touchStartX = 0;
	let touchStartY = 0;
	let twoFingerStartTime = 0;

	const clearLongPress = (win: Window): void => {
		if (touchLongPressTimer !== null) {
			win.clearTimeout(touchLongPressTimer);
			touchLongPressTimer = null;
		}
		touchTargetGlyph = null;
	};

	const peekGlyphInPlace = (glyph: HTMLElement, view: EditorView): void => {
		const word = getWidgetWord(glyph);
		if (!word || !glyph.isConnected) return;
		const win = getEditorWindow(view);
		if (!win) return;
		if (touchPeekRevertTimer !== null) {
			win.clearTimeout(touchPeekRevertTimer);
			touchPeekRevertTimer = null;
		}
		const originalText = glyph.textContent;
		glyph.textContent = word;
		glyph.classList.add('confitext-hover-revealed');
		SUPPRESS_CLICK_UNTIL.set(view, Date.now() + 600);
		touchPeekRevertTimer = win.setTimeout(() => {
			touchPeekRevertTimer = null;
			if (glyph.isConnected && glyph.classList.contains('confitext-hover-revealed')) {
				glyph.classList.remove('confitext-hover-revealed');
				if (originalText !== null) {
					glyph.textContent = originalText;
				}
			}
		}, 2500);
	};

	return [
		confitextStateField,
		EditorView.domEventHandlers({
			click(event, view) {
				const suppressUntil = SUPPRESS_CLICK_UNTIL.get(view) || 0;
				if (Date.now() < suppressUntil) {
					return true;
				}

				const state = view.state.field(confitextStateField, false);
				if (!state?.settings.enabled || state.mode !== 'masking' || state.panicLocked) return false;

				const target = event.target as Element | null;
				const glyph = target && typeof target.closest === 'function'
					? target.closest<HTMLElement>('.confitext-glyph')
					: null;
				if (!glyph?.isConnected) return false;

				const word = getWidgetWord(glyph);
				const pos = view.posAtDOM(glyph);
				if (typeof pos !== 'number' || pos < 0 || pos > view.state.doc.length) return false;

				let anchor = pos;
				if (word) {
					if (pos + word.length <= view.state.doc.length && view.state.doc.sliceString(pos, pos + word.length) === word) {
						anchor = pos + word.length;
					} else if (pos - word.length >= 0 && view.state.doc.sliceString(pos - word.length, pos) === word) {
						anchor = pos;
					} else {
						const line = view.state.doc.lineAt(pos);
						const idx = line.text.indexOf(word, Math.max(0, pos - line.from - word.length));
						if (idx !== -1) {
							anchor = line.from + idx + word.length;
						}
					}
				}

				view.dispatch({
					selection: { anchor },
					scrollIntoView: false
				});
				return true;
			},
			touchstart(event, view) {
				const state = view.state.field(confitextStateField, false);
				if (!state?.settings.enabled || state.mode !== 'masking' || state.panicLocked || !state.settings.mobileSwipeGestureReveal) {
					return false;
				}
				const win = getEditorWindow(view);
				if (!win) return false;
				const target = event.target as Element | null;
				const glyph = target && typeof target.closest === 'function'
					? target.closest<HTMLElement>('.confitext-glyph')
					: null;

				if (event.touches.length === 2 && glyph?.isConnected) {
					clearLongPress(win);
					twoFingerStartTime = Date.now();
					touchTargetGlyph = glyph;
					return false;
				}

				if (event.touches.length === 1 && glyph?.isConnected) {
					clearLongPress(win);
					touchTargetGlyph = glyph;
					touchStartX = event.touches[0].clientX;
					touchStartY = event.touches[0].clientY;
					touchLongPressTimer = win.setTimeout(() => {
						touchLongPressTimer = null;
						if (touchTargetGlyph && touchTargetGlyph.isConnected) {
							peekGlyphInPlace(touchTargetGlyph, view);
						}
						touchTargetGlyph = null;
					}, 450);
				} else {
					clearLongPress(win);
				}
				return false;
			},
			touchmove(event, view) {
				if (!touchLongPressTimer || event.touches.length !== 1) return false;
				const dx = Math.abs(event.touches[0].clientX - touchStartX);
				const dy = Math.abs(event.touches[0].clientY - touchStartY);
				if (dx > 10 || dy > 10) {
					const win = getEditorWindow(view);
					if (win) clearLongPress(win);
				}
				return false;
			},
			touchend(_event, view) {
				const win = getEditorWindow(view);
				if (twoFingerStartTime > 0 && Date.now() - twoFingerStartTime <= 350 && touchTargetGlyph?.isConnected) {
					twoFingerStartTime = 0;
					const glyph = touchTargetGlyph;
					touchTargetGlyph = null;
					peekGlyphInPlace(glyph, view);
					return false;
				}
				twoFingerStartTime = 0;
				if (win) clearLongPress(win);
				return false;
			},
			touchcancel(_event, view) {
				twoFingerStartTime = 0;
				const win = getEditorWindow(view);
				if (win) clearLongPress(win);
				return false;
			}
		}),
		EditorView.editorAttributes.compute([confitextStateField], state => {
			const cState = state.field(confitextStateField, false) || initialEditorState;
			const filePath = resolveEditorFilePath(state, cState.filePath);
			const frontmatterPrefix = state.doc.sliceString(0, Math.min(state.doc.length, 4096));
			const isExcluded = isNoteMaskingDisabled(frontmatterPrefix, filePath, cState.settings);
			const attrs: Record<string, string> = isExcluded ? { class: 'confitext-note-excluded' } : {};
			return attrs;
		}),
		ViewPlugin.fromClass(ConfitextViewPlugin, {
			decorations: v => v.decorations
		})
	];
}
