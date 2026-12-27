import { ConfitextMode, ConfitextSettings } from './types';

export type QuickPrivacyPreset = 'presentation' | 'personal' | 'shared' | 'public';

export const QUICK_PRIVACY_PRESETS: Record<QuickPrivacyPreset, { name: string; description: string; mode: ConfitextMode;
	settings: Partial<ConfitextSettings> }> = {
	presentation: {
		name: 'Presentation', description: 'Mask all words while allowing deliberate selection reveals.', mode: 'masking',
		settings: { maskingScope: 'all-words', revealSelectedText: true, revealOnCursorInsideWord: false, enableHoverReveal: false, maskProperties: true }
	},
	personal: {
		name: 'Personal', description: 'Mask targeted words and sensitive patterns using your existing rules.', mode: 'masking',
		settings: { maskingScope: 'targeted-only', revealSelectedText: true, revealOnCursorInsideWord: true, enableHoverReveal: false }
	},
	shared: {
		name: 'Shared screen', description: 'Mask all words and disable selection, cursor and hover reveals.', mode: 'masking',
		settings: { maskingScope: 'all-words', revealSelectedText: false, revealOnCursorInsideWord: false, enableHoverReveal: false, maskProperties: true, protectPrintExport: true }
	},
	public: {
		name: 'Public workspace', description: 'Reveal all text until masking is enabled again.', mode: 'revealed',
		settings: {}
	}
};
