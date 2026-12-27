import { StateEffect } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { confitextStateField, setModeEffect, setPanicEffect, setSettingsEffect } from './state';
import { WritingEffect } from './types';
import { WritingIntensity, PerformanceMode } from './types';
import { buildMaskDecorations, MaskWidget } from './decorations';
import { recordAnimationCost } from './performance-diagnostics';

const refreshWritingEffects = StateEffect.define<void>();
const EFFECT_MS = 420;
const LIVE_EFFECT_MS = 1200;
const MAX_MARKS = 48;

export function writingPlan(
	effect: WritingEffect, intensity: WritingIntensity, performance: PerformanceMode, rapid: boolean, lowDevice: boolean
): { effect: WritingEffect; limit: number } {
	const reduced = performance === 'battery-saver' || (performance === 'auto' && lowDevice);
	if (effect.startsWith('live-') && (performance === 'battery-saver' || rapid)) {
		return { effect: effect === 'live-fire' ? 'fire' : 'water', limit: 8 };
	}
	return { effect, limit: reduced || intensity === 'subtle' ? 4 : intensity === 'cinematic' ? 24 : 12 };
}

interface WritingMark {
	from: number;
	to: number;
	expires: number;
	className: string;
}

function writingMark(from: number, to: number, now: number, effect: WritingEffect, intensity: WritingIntensity): WritingMark | null {
	if (effect === 'none') return null;
	return {
		from, to,
		expires: now + (effect.startsWith('live-') ? LIVE_EFFECT_MS : EFFECT_MS),
		className: 'confitext-intensity-' + intensity + ' ' + (effect.startsWith('live-')
			? 'confitext-writing-' + effect.slice(5) + ' confitext-writing-' + effect
			: 'confitext-writing-' + effect)
	};
}

// Segmenter keeps combining marks and emoji sequences together where supported.
export function writingGraphemes(text: string): { text: string; index: number }[] {
	const intl = Intl as unknown as {
		Segmenter?: new (locale?: string, options?: { granularity: string }) => {
			segment(value: string): Iterable<{ segment: string; index: number }>;
		};
	};
	if (intl.Segmenter) {
		const segments = new intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text);
		return Array.from(segments, part => ({ text: part.segment, index: part.index }));
	}
	const result: { text: string; index: number }[] = [];
	let index = 0;
	for (const char of text) {
		const previous = result[result.length - 1];
		const code = char.codePointAt(0) ?? 0;
		const modifier = code >= 0x1f3fb && code <= 0x1f3ff;
		const flagPair = code >= 0x1f1e6 && code <= 0x1f1ff &&
			!!previous && /^[\u{1f1e6}-\u{1f1ff}]$/u.test(previous.text);
		if (previous && (modifier || flagPair || /^[\p{M}\uFE0E\uFE0F\u200D]$/u.test(char) || previous.text.endsWith('\u200D'))) {
			previous.text += char;
		} else {
			result.push({ text: char, index });
		}
		index += char.length;
	}
	return result;
}

export const writingEffects = ViewPlugin.fromClass(class {
	decorations: DecorationSet = Decoration.none;
	private marks: WritingMark[] = [];
	private timer: number | null = null;
	private composition: { from: number; to: number } | null = null;
	private typingTimes: number[] = [];
	private slowUpdates = 0;

	constructor(private view: EditorView) {}

	update(update: ViewUpdate): void {
		const clock = this.view.dom.ownerDocument.defaultView?.performance;
		const started = clock?.now() ?? 0;
		const state = update.state.field(confitextStateField, false);
		const reset = update.transactions.some(tr => tr.effects.some(effect =>
			effect.is(setModeEffect) || effect.is(setPanicEffect) || effect.is(setSettingsEffect)
		));
		if (!state?.settings.enabled || state.panicLocked || reset) {
			this.marks = [];
			this.composition = null;
			this.typingTimes = [];
		} else {
			const now = Date.now();
			this.typingTimes = this.typingTimes.filter(time => now - time < 800);
			if (update.docChanged && update.transactions.some(tr => tr.isUserEvent('input.type'))) {
				this.typingTimes.push(now);
			}
			const navigator = this.view.dom.ownerDocument.defaultView?.navigator;
			const lowDevice = this.slowUpdates >= 3 || (!!navigator && (navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4 ||
				!!this.view.dom.ownerDocument.defaultView?.matchMedia?.('(pointer: coarse)').matches));
			const intensity = state.settings.writingIntensity;
			const plan = writingPlan(state.settings.writingEffect, intensity, state.settings.performanceMode, this.typingTimes.length >= 8, lowDevice);
			this.marks = this.marks.filter(mark => mark.expires > now).flatMap(mark => {
				if (update.docChanged && update.changes.touchesRange(mark.from, mark.to)) return [];
				const from = update.changes.mapPos(mark.from, 1);
				const to = update.changes.mapPos(mark.to, -1);
				return from < to ? [{ ...mark, from, to }] : [];
			});
			const win = this.view.dom.ownerDocument.defaultView;
			const reduced = state.settings.respectReducedMotion && win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
			if (reduced) {
				this.marks = [];
				this.composition = null;
			}
			if (this.composition && update.docChanged) {
				this.composition = {
					from: update.changes.mapPos(this.composition.from, -1),
					to: update.changes.mapPos(this.composition.to, 1)
				};
			}
			if (!reduced && update.docChanged && update.view.composing) {
				update.changes.iterChanges((_a, _b, from, to) => {
					this.composition = this.composition
						? { from: Math.min(this.composition.from, from), to: Math.max(this.composition.to, to) }
						: { from, to };
				});
			}
			let compositionFinished = false;
			if (!reduced && this.composition && !update.view.composing) {
				compositionFinished = true;
				const { from, to } = this.composition;
				const text = update.state.doc.sliceString(from, to);
				if (state.settings.writingEffect !== 'none' && text.length <= 128) {
					for (const part of writingGraphemes(text)) {
						if (!part.text.trim()) continue;
						const mark = writingMark(from + part.index, from + part.index + part.text.length, now, plan.effect, intensity);
						if (mark) this.marks.push(mark);
					}
				}
				this.composition = null;
			}
			if (!reduced && update.docChanged && !update.view.composing) {
				for (const tr of update.transactions) {
					if (!tr.isUserEvent('input.type') || tr.isUserEvent('input.paste')) continue;
					tr.changes.iterChanges((_a, _b, from, _to, inserted) => {
						const text = inserted.toString();
						if (text.length > 128) return;
						if (state.settings.writingEffect !== 'none') {
							for (const part of writingGraphemes(text)) {
								if (!part.text.trim()) continue;
								const mark = writingMark(from + part.index, from + part.index + part.text.length, now, plan.effect, intensity);
								if (mark) this.marks.push(mark);
							}
						}
						if (state.settings.completionShimmer && /\s$/u.test(text)) {
							const before = tr.newDoc.sliceString(Math.max(0, from - 128), from);
							const word = before.match(/[\p{L}\p{N}]+$/u)?.[0];
							if (word) this.marks.push({ from: from - word.length, to: from, expires: now + EFFECT_MS, className: 'confitext-completion-shimmer' });
						}
					});
				}
			}
			// Reuse the masking rules to suppress effects over concealed ranges.
			if (state.mode === 'masking' && this.marks.length && (update.docChanged || update.selectionSet || compositionFinished)) {
				const lines = this.marks.map(mark => {
					const first = update.state.doc.lineAt(mark.from);
					const last = update.state.doc.lineAt(mark.to);
					return { from: first.from, to: last.to };
				}).sort((a, b) => a.from - b.from);
				const masks = buildMaskDecorations(update.state.doc.toString(), update.state.selection, lines,
					state.mode, state.settings, null, state.filePath, update.view.composing, false, update.state);
				this.marks = this.marks.filter(mark => {
					const cursor = masks.iter(mark.from);
					while (cursor.value && cursor.from < mark.to) {
						if (cursor.value.spec.widget instanceof MaskWidget && cursor.to > mark.from) return false;
						cursor.next();
					}
					return true;
				});
			}
			this.marks = this.marks.slice(-(state.settings.writingEffect === 'none' ? MAX_MARKS : plan.limit));
		}
		this.decorations = Decoration.set(this.marks.map(mark =>
			Decoration.mark({ class: mark.className }).range(mark.from, mark.to)
		), true);
		this.schedule();
		if (clock && update.docChanged) {
			const elapsed = clock.now() - started;
			if (state?.settings.writingEffect !== 'none' || state?.settings.completionShimmer) recordAnimationCost(elapsed);
			this.slowUpdates = Math.max(0, Math.min(4, this.slowUpdates + (elapsed > 12 ? 1 : -1)));
		}
	}

	private schedule(): void {
		const win = this.view.dom.ownerDocument.defaultView;
		if (!win) return;
		if (this.timer !== null) win.clearTimeout(this.timer);
		this.timer = null;
		if (!this.marks.length) return;
		const next = Math.min(...this.marks.map(mark => mark.expires));
		this.timer = win.setTimeout(() => {
			this.timer = null;
			if (this.view.dom.isConnected) this.view.dispatch({ effects: refreshWritingEffects.of() });
		}, Math.max(1, next - Date.now()));
	}

	destroy(): void {
		if (this.timer !== null) this.view.dom.ownerDocument.defaultView?.clearTimeout(this.timer);
	}
}, {
	decorations: plugin => plugin.decorations,
	eventHandlers: {
		compositionend(_event, view) {
			view.dom.ownerDocument.defaultView?.setTimeout(() => {
				if (view.dom.isConnected) view.dispatch({ effects: refreshWritingEffects.of() });
			}, 0);
			return false;
		}
	}
});
