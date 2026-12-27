import { describe, expect, it, vi } from 'vitest';
import { resolveStoredSettings } from '../src/settings-recovery';
import { QUICK_PRIVACY_PRESETS } from '../src/privacy-presets';
import { getAnimationDiagnostics, recordAnimationCost } from '../src/performance-diagnostics';

describe('settings recovery', () => {
	const reader = (exists: boolean, contents = '{}') => ({
		exists: vi.fn(async () => exists), read: vi.fn(async () => contents)
	});
	it('accepts a new installation and preserves existing settings', async () => {
		expect(await resolveStoredSettings(null, reader(false), 'data.json', false)).toBeNull();
		expect(await resolveStoredSettings(null, reader(true, '{"profiles":[1]}'), 'data.json', false)).toEqual({ profiles: [1] });
		expect(await resolveStoredSettings({ enabled: false }, reader(false), 'data.json', true)).toEqual({ enabled: false });
	});
	it('blocks ambiguous or invalid reads', async () => {
		await expect(resolveStoredSettings(null, reader(false), 'data.json', true)).rejects.toThrow();
		await expect(resolveStoredSettings(null, reader(true, 'invalid'), 'data.json', false)).rejects.toThrow();
		await expect(resolveStoredSettings(null, reader(true, 'null'), 'data.json', false)).rejects.toThrow();
		await expect(resolveStoredSettings(undefined, reader(false), 'data.json', false)).rejects.toThrow();
		await expect(resolveStoredSettings([], reader(false), 'data.json', false)).rejects.toThrow();
		const failing = { ...reader(true), read: async () => { throw new Error('read failed'); } };
		await expect(resolveStoredSettings(null, failing, 'data.json', false)).rejects.toThrow();
	});
});

describe('quick privacy presets', () => {
	it('keeps shared screen strict and public workspace explicit', () => {
		expect(QUICK_PRIVACY_PRESETS.shared.settings).toMatchObject({
			maskingScope: 'all-words', revealSelectedText: false, revealOnCursorInsideWord: false,
			enableHoverReveal: false, maskProperties: true, protectPrintExport: true
		});
		expect(QUICK_PRIVACY_PRESETS.public.mode).toBe('revealed');
		expect(QUICK_PRIVACY_PRESETS.personal.settings).not.toHaveProperty('profiles');
	});
});

describe('animation diagnostics', () => {
	it('bounds samples and ignores invalid timings', () => {
		for (let i = 0; i < 130; i++) recordAnimationCost(2);
		recordAnimationCost(NaN);
		recordAnimationCost(-1);
		expect(getAnimationDiagnostics()).toEqual({ count: 120, average: 2, maximum: 2 });
	});
});
