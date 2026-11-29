/**
 * Confitext - Idle & Window Blur Auto-Masking Manager
 */

import { ConfitextSettings } from './types';

export class IdleManager {
	private timerId: number | null = null;
	private lastActivityTime = Date.now();
	private isRunning = false;
	private trackedWindows = new Set<Window>();

	private activityListener: () => void;
	private blurListener: () => void;
	private focusListener: () => void;
	private mouseLeaveListener: () => void;

	constructor(
		private getSettings: () => ConfitextSettings,
		private onIdleTimeout: () => void,
		private onBlurAutoMask: () => void
	) {
		// Throttled activity listener (500ms)
		this.activityListener = () => {
			const now = Date.now();
			if (now - this.lastActivityTime > 500) {
				this.lastActivityTime = now;
				this.resetTimer();
			}
		};

		this.blurListener = () => {
			const settings = this.getSettings();
			if (
				(settings.idleAutoMask && settings.autoMaskOnBlur) ||
				(settings.multiMonitorBlur && settings.enabled)
			) {
				this.onBlurAutoMask();
			}
		};

		this.mouseLeaveListener = () => {
			const settings = this.getSettings();
			if (settings.multiMonitorBlur && settings.enabled) {
				this.onBlurAutoMask();
			}
		};

		this.focusListener = () => {
			this.lastActivityTime = Date.now();
			this.resetTimer();
		};
	}

	/**
	 * Registers a window (main or popout window) for activity and idle tracking
	 */
	registerWindow(win: Window): void {
		if (!win || this.trackedWindows.has(win)) return;
		this.trackedWindows.add(win);
		if (this.isRunning) {
			this.attachWindowListeners(win);
		}
	}

	/**
	 * Unregisters a closed popout window
	 */
	unregisterWindow(win: Window): void {
		if (!win || !this.trackedWindows.has(win)) return;
		this.detachWindowListeners(win);
		this.trackedWindows.delete(win);
	}

	private attachWindowListeners(win: Window): void {
		try {
			win.addEventListener('mousemove', this.activityListener, { passive: true });
			win.addEventListener('mousedown', this.activityListener, { passive: true });
			win.addEventListener('pointerdown', this.activityListener, { passive: true });
			win.addEventListener('pointermove', this.activityListener, { passive: true });
			win.addEventListener('keydown', this.activityListener, { passive: true });
			win.addEventListener('touchstart', this.activityListener, { passive: true });
			win.addEventListener('wheel', this.activityListener, { passive: true });
			win.addEventListener('scroll', this.activityListener, { passive: true, capture: true });
			win.addEventListener('blur', this.blurListener);
			win.addEventListener('focus', this.focusListener);
			if (win.document?.documentElement) {
				win.document.documentElement.addEventListener('mouseleave', this.mouseLeaveListener);
			}
		} catch {
			/* ignore errors on detached popouts */
		}
	}

	private detachWindowListeners(win: Window): void {
		try {
			win.removeEventListener('mousemove', this.activityListener);
			win.removeEventListener('mousedown', this.activityListener);
			win.removeEventListener('pointerdown', this.activityListener);
			win.removeEventListener('pointermove', this.activityListener);
			win.removeEventListener('keydown', this.activityListener);
			win.removeEventListener('touchstart', this.activityListener);
			win.removeEventListener('wheel', this.activityListener);
			win.removeEventListener('scroll', this.activityListener, { capture: true });
			win.removeEventListener('blur', this.blurListener);
			win.removeEventListener('focus', this.focusListener);
			if (win.document?.documentElement) {
				win.document.documentElement.removeEventListener('mouseleave', this.mouseLeaveListener);
			}
		} catch {
			/* ignore errors on detached popouts */
		}
	}

	/**
	 * Starts the idle timer and attaches interaction listeners
	 */
	start(): void {
		if (this.isRunning) {
			this.resetTimer();
			return;
		}

		this.isRunning = true;
		this.lastActivityTime = Date.now();

		if (this.trackedWindows.size === 0 && typeof window !== 'undefined') {
			this.trackedWindows.add(window);
		}

		for (const win of this.trackedWindows) {
			this.attachWindowListeners(win);
		}

		this.resetTimer();
	}

	/**
	 * Stops the timer and removes all window event listeners
	 */
	stop(): void {
		if (!this.isRunning) return;
		this.isRunning = false;

		if (this.timerId !== null) {
			window.clearTimeout(this.timerId);
			this.timerId = null;
		}

		for (const win of this.trackedWindows) {
			this.detachWindowListeners(win);
		}
	}

	/**
	 * Resets the idle countdown timer based on configured timeout
	 */
	resetTimer(): void {
		if (this.timerId !== null) {
			window.clearTimeout(this.timerId);
			this.timerId = null;
		}

		const settings = this.getSettings();
		if (!this.isRunning || !settings.idleAutoMask) {
			return;
		}

		const minutes = Math.max(1, Math.min(60, settings.idleTimeoutMinutes || 5));
		const ms = minutes * 60 * 1000;

		this.timerId = window.setTimeout(() => {
			this.timerId = null;
			this.onIdleTimeout();
		}, ms);
	}

	/**
	 * Returns whether the idle tracking is currently active
	 */
	isIdleRunning(): boolean {
		return this.isRunning;
	}

	/**
	 * Cleans up and destroys the idle manager
	 */
	destroy(): void {
		this.stop();
	}
}
