/**
 * Confitext - Matrix Scramble & Settling Animation Engine
 */

import { Platform } from 'obsidian';
import { ActiveAnimation, ConfitextSettings, AnimationSpeed } from './types';
import { getScrambleGlyphs, getGlitchGlyphs } from './glyphs';

const MAX_ACTIVE_ANIMATIONS = 80;

export const DURATION_MAP: Record<AnimationSpeed, number> = {
	fast: 180,
	normal: 280,
	slow: 420
};

export class AnimationManager {
	private activeAnimations = new Map<string, ActiveAnimation>();
	private completedMatrixEnters = new Map<string, { from: number; to: number; word: string; expiresAt: number }>();
	private rafId: number | null = null;
	private rafWin: Window | null = null;
	private onFrameCallback: (() => void) | null = null;
	private lastTickTime = 0;

	constructor(
		private getSettings: () => ConfitextSettings,
		private getWin?: () => Window | null | undefined
	) {}

	private resolveWindow(): Window | null {
		const target = this.getWin?.();
		if (target) return target;
		return typeof window !== 'undefined' ? window : null;
	}

	/**
	 * Sets the callback invoked whenever an animation frame renders
	 */
	setFrameCallback(cb: () => void): void {
		this.onFrameCallback = cb;
	}

	/**
	 * Detects whether the current device/mode should run in low-power/throttled mode
	 * (battery saver mode or mobile platform)
	 */
	isLowPowerOrThrottled(): boolean {
		const settings = this.getSettings();
		if (settings.performanceMode === 'battery-saver') return true;
		if (settings.performanceMode === 'high') return false;

		if (Platform.isMobile) {
			return true;
		}
		return false;
	}

	/**
	 * Checks if reduced motion is preferred by the OS
	 */
	isReducedMotionPreferred(): boolean {
		const win = this.resolveWindow();
		if (!win || !win.matchMedia) return false;
		return win.matchMedia('(prefers-reduced-motion: reduce)').matches;
	}

	/**
	 * Registers a newly completed word for scrambling animation
	 */
	registerWordAnimation(
		from: number,
		to: number,
		word: string,
		stableGlyphs: string,
		matrixEnter = false
	): void {
		const settings = this.getSettings();

		// Do not animate if disabled in settings or reduced motion is requested
		if (!settings.enableAnimation) return;
		if (settings.respectReducedMotion && this.isReducedMotionPreferred()) return;

		let duration = DURATION_MAP[settings.animationSpeed] || 280;
		if (this.isLowPowerOrThrottled()) {
			duration = Math.min(duration, 160);
		}
		const wordKey = `${from}:${to}:${word}`;

		// Don't restart if already actively animating or if animation budget is saturated
		if (this.activeAnimations.has(wordKey) || this.activeAnimations.size >= MAX_ACTIVE_ANIMATIONS) return;

		this.activeAnimations.set(wordKey, {
			wordKey,
			from,
			to,
			word,
			stableGlyphs,
			startTime: performance.now(),
			duration,
			matrixEnter
		});

		this.startLoop();
	}

	hasActiveAnimations(): boolean {
		return this.activeAnimations.size > 0;
	}

	/**
	 * Returns current animation state for a word if active, or null
	 */
	getAnimation(
		from: number,
		to: number,
		word: string
	): { glyphs: string; stage: 'scramble' | 'settling' | 'glitch'; isGlitch: boolean } | null {
		const wordKey = `${from}:${to}:${word}`;
		const anim = this.activeAnimations.get(wordKey);
		if (!anim) return null;

		const elapsed = performance.now() - anim.startTime;
		const progress = Math.min(1.0, elapsed / anim.duration);

		const settings = this.getSettings();
		const throttled = this.isLowPowerOrThrottled();
		const frameInterval = throttled ? 60 : 30;
		const frameSeed = Math.floor(elapsed / frameInterval);
		const style = settings.animationStyle || 'matrix-glitch';

		if (style === 'glitch' || style === 'matrix-glitch') {
			const blendMatrix = style === 'matrix-glitch';
			const glyphs = getGlitchGlyphs(
				anim.word,
				anim.stableGlyphs,
				progress,
				frameSeed,
				settings.glyphStyle,
				settings.customGlyphs,
				blendMatrix
			);
		// Throttling reduces the update rate while retaining the glitch treatment.
		const isGlitch = progress < 0.85;
			const stage: 'scramble' | 'settling' | 'glitch' = blendMatrix
				? (progress < 0.45 ? 'scramble' : progress < 0.75 ? 'glitch' : 'settling')
				: (progress < 0.65 ? 'glitch' : 'settling');
			return { glyphs, stage, isGlitch };
		}

		const glyphs = getScrambleGlyphs(
			anim.word,
			anim.stableGlyphs,
			progress,
			frameSeed,
			settings.glyphStyle,
			settings.customGlyphs
		);

		// Scramble phase is first 55%, settling is 55%-100%
		const stage: 'scramble' | 'settling' = progress < 0.55 ? 'scramble' : 'settling';

		return { glyphs, stage, isGlitch: false };
	}

	isMatrixEnter(from: number, to: number, word: string): boolean {
		const wordKey = `${from}:${to}:${word}`;
		const animation = this.activeAnimations.get(wordKey);
		if (animation?.matrixEnter && performance.now() - animation.startTime >= animation.duration) {
			return true;
		}

		const completed = this.completedMatrixEnters.get(wordKey);
		if (!completed) return false;
		if (performance.now() >= completed.expiresAt) {
			this.completedMatrixEnters.delete(wordKey);
			return false;
		}
		return true;
	}

	/**
	 * Removes an animation
	 */
	removeAnimation(from: number, to: number, word: string): void {
		const wordKey = `${from}:${to}:${word}`;
		this.activeAnimations.delete(wordKey);
		this.completedMatrixEnters.delete(wordKey);
		if (this.activeAnimations.size === 0) {
			this.stopLoop();
		}
	}

	/**
	 * Maps active animation ranges through document changes so ongoing animations
	 * do not get lost or desynced when earlier edits occur
	 */
	mapPositions(changes: { mapPos: (pos: number, assoc?: number) => number }): void {
		if (this.activeAnimations.size === 0 && this.completedMatrixEnters.size === 0) return;
		const updated = new Map<string, ActiveAnimation>();

		for (const anim of this.activeAnimations.values()) {
			const newFrom = changes.mapPos(anim.from, 1);
			const newTo = changes.mapPos(anim.to, -1);
			if (newFrom < newTo) {
				anim.from = newFrom;
				anim.to = newTo;
				const newKey = `${newFrom}:${newTo}:${anim.word}`;
				anim.wordKey = newKey;
				updated.set(newKey, anim);
			}
		}

		this.activeAnimations = updated;
		const updatedEnters = new Map<string, { from: number; to: number; word: string; expiresAt: number }>();
		for (const completed of this.completedMatrixEnters.values()) {
			const newFrom = changes.mapPos(completed.from, 1);
			const newTo = changes.mapPos(completed.to, -1);
			if (newFrom < newTo) {
				updatedEnters.set(`${newFrom}:${newTo}:${completed.word}`, {
					...completed,
					from: newFrom,
					to: newTo
				});
			}
		}
		this.completedMatrixEnters = updatedEnters;
		if (this.activeAnimations.size === 0) {
			this.stopLoop();
		}
	}

	/**
	 * Clears all active animations
	 */
	clear(): void {
		this.activeAnimations.clear();
		this.completedMatrixEnters.clear();
		this.stopLoop();
	}

	/**
	 * Disposes of the animation manager and cancels running RAF
	 */
	destroy(): void {
		this.clear();
		this.onFrameCallback = null;
	}

	private startLoop(): void {
		if (this.rafId !== null) return;
		this.rafLoop();
	}

	private stopLoop(): void {
		if (this.rafId !== null) {
			const win = this.rafWin ?? this.resolveWindow();
			win?.cancelAnimationFrame(this.rafId);
			this.rafId = null;
			this.rafWin = null;
		}
	}

	private rafLoop = (): void => {
		const now = performance.now();
		const toDelete: string[] = [];

		for (const [key, anim] of this.activeAnimations.entries()) {
			if (now - anim.startTime >= anim.duration) {
				toDelete.push(key);
			}
		}

		for (const key of toDelete) {
			const animation = this.activeAnimations.get(key);
			if (animation?.matrixEnter) {
				this.completedMatrixEnters.set(key, {
					from: animation.from,
					to: animation.to,
					word: animation.word,
					expiresAt: now + 600
				});
			}
			this.activeAnimations.delete(key);
		}

		const isThrottled = this.isLowPowerOrThrottled();
		const minInterval = isThrottled ? 33 : 16; // 30 FPS vs 60 FPS

		if (now - this.lastTickTime >= minInterval) {
			this.lastTickTime = now;
			if (this.onFrameCallback) {
				this.onFrameCallback();
			}
		}

		if (this.activeAnimations.size > 0) {
			const win = this.resolveWindow();
			if (win) {
				this.rafWin = win;
				this.rafId = win.requestAnimationFrame(this.rafLoop);
			} else {
				this.rafId = null;
				this.rafWin = null;
				this.lastTickTime = 0;
			}
		} else {
			this.rafId = null;
			this.rafWin = null;
			this.lastTickTime = 0;
		}
	};
}
