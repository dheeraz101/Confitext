// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { EditorState, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { writingEffects, writingGraphemes, writingPlan } from '../src/writing-effects';
import { confitextStateField, setModeEffect, setPanicEffect, setSettingsEffect } from '../src/state';
import { DEFAULT_SETTINGS } from '../src/types';
import { AnimationManager } from '../src/animation';
import { Platform } from 'obsidian';

describe('Writing effects', () => {
	it('adapts live effects to typing speed and battery settings', () => {
		expect(writingPlan('live-fire', 'cinematic', 'high', false, false)).toEqual({ effect: 'live-fire', limit: 24 });
		expect(writingPlan('live-water', 'balanced', 'auto', false, true)).toEqual({ effect: 'live-water', limit: 4 });
		expect(writingPlan('live-fire', 'balanced', 'high', true, false).effect).toBe('fire');
		expect(writingPlan('live-water', 'balanced', 'battery-saver', false, false).effect).toBe('water');
	});

	it('does not decorate text concealed by masking rules', () => {
		const parent = document.createElement('div');
		document.body.appendChild(parent);
		const view = new EditorView({ parent, state: EditorState.create({ extensions: [confitextStateField, writingEffects] }) });
		try {
			view.dispatch({ effects: setSettingsEffect.of({ ...DEFAULT_SETTINGS, writingEffect: 'live-fire', revealOnCursorInsideWord: false }) });
			view.dispatch({ changes: { from: 0, insert: 'Secret ' }, selection: { anchor: 7 }, annotations: Transaction.userEvent.of('input.type') });
			expect(view.dom.querySelector('.confitext-writing-live-fire')).toBeNull();
		} finally {
			view.destroy();
			parent.remove();
		}
	});

	it('uses bounded live effect marks and clears them on panic', () => {
		const parent = document.createElement('div');
		document.body.appendChild(parent);
		const view = new EditorView({ parent, state: EditorState.create({ extensions: [confitextStateField, writingEffects] }) });
		try {
			view.dispatch({ effects: [setSettingsEffect.of({ ...DEFAULT_SETTINGS, writingEffect: 'live-water' }), setModeEffect.of('revealed')] });
			view.dispatch({ changes: { from: 0, insert: 'A flowing sentence with many characters' }, annotations: Transaction.userEvent.of('input.type') });
			expect(view.dom.querySelector('.confitext-writing-live-water')).not.toBeNull();
			expect(view.dom.querySelectorAll('.confitext-writing-live-water').length).toBeLessThanOrEqual(16);
			view.dispatch({ effects: setPanicEffect.of(true) });
			expect(view.dom.querySelector('.confitext-writing-live-water')).toBeNull();
		} finally {
			view.destroy();
			parent.remove();
		}
	});

	it('keeps combined characters and emoji sequences together', () => {
		expect(writingGraphemes('e\u0301👩‍💻').map(part => part.text)).toEqual(['e\u0301', '👩‍💻']);
	});

	it('highlights typed text without changing the document and clears on panic', () => {
		const parent = document.body.createDiv ? document.body.createDiv() : document.createElement('div');
		document.body.appendChild(parent);
		const view = new EditorView({ parent, state: EditorState.create({ extensions: [confitextStateField, writingEffects] }) });
		try {
			view.dispatch({ effects: [setSettingsEffect.of({ ...DEFAULT_SETTINGS, writingEffect: 'fire' }), setModeEffect.of('revealed')] });
			view.dispatch({ changes: { from: 0, insert: 'Hello' }, annotations: Transaction.userEvent.of('input.type') });
			expect(view.state.doc.toString()).toBe('Hello');
			expect(view.dom.querySelector('.confitext-writing-fire')).not.toBeNull();
			view.dispatch({ effects: setPanicEffect.of(true) });
			expect(view.dom.querySelector('.confitext-writing-fire')).toBeNull();
		} finally {
			view.destroy();
			parent.remove();
		}
	});

	it('retains glitch styling in automatic mobile performance mode', () => {
		const previous = Platform.isMobile;
		Platform.isMobile = true;
		const manager = new AnimationManager(() => ({ ...DEFAULT_SETTINGS, performanceMode: 'auto', animationStyle: 'glitch' }));
		try {
			manager.registerWordAnimation(0, 5, 'Hello', '░░░░░');
			expect(manager.getAnimation(0, 5, 'Hello')?.isGlitch).toBe(true);
		} finally {
			manager.destroy();
			Platform.isMobile = previous;
		}
	});
});
