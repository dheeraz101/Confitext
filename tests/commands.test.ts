// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FuzzySuggestModal, Notice } from 'obsidian';
import type { ConfitextProfile } from '../src/types';
import type ConfitextPlugin from '../src/main';
import { registerCommands } from '../src/commands';

type RegisteredCommand = {
	id: string;
	callback?: () => void;
};

const testNotices = Notice as typeof Notice & { messages: string[] };
const testSuggestModal = FuzzySuggestModal as typeof FuzzySuggestModal & {
	lastOpened: FuzzySuggestModal<unknown> | null;
};

function createProfile(): ConfitextProfile {
	return {
		id: 'profile_focus',
		name: 'Focus',
		folderPaths: [],
		settings: {
			maskingScope: 'targeted-only',
			maskTriggerMode: 'word',
			globalMaskedWords: ['client'],
			caseSensitiveTargeting: false,
			enablePatternMasking: true,
			maskEmails: true,
			maskApiKeys: true,
			maskCreditCards: false,
			maskPhoneNumbers: false,
			maskIpAddresses: false,
			customPatterns: []
		}
	};
}

describe('Privacy profile commands', () => {
	beforeEach(() => {
		testNotices.messages.length = 0;
		testSuggestModal.lastOpened = null;
	});

	it('opens a searchable chooser and activates the selected profile', async () => {
		const profile = createProfile();
		const commands: RegisteredCommand[] = [];
		const activateProfile = vi.fn().mockResolvedValue(true);
		const plugin = {
			app: {},
			settings: { profiles: [profile], activeProfileId: '' },
			addCommand: (command: RegisteredCommand) => commands.push(command),
			activateProfile
		} as unknown as ConfitextPlugin;

		registerCommands(plugin);
		commands.find(command => command.id === 'choose-privacy-profile')?.callback?.();

		const modal = testSuggestModal.lastOpened as FuzzySuggestModal<ConfitextProfile> | null;
		expect(modal).not.toBeNull();
		expect(modal?.getItems()).toEqual([profile]);
		expect(modal?.getItemText(profile)).toBe('Focus');

		modal?.onChooseItem(profile, new MouseEvent('click'));
		await vi.waitFor(() => expect(activateProfile).toHaveBeenCalledWith(profile.id));
		expect(testNotices.messages).toContain('Confitext: Profile set to Focus');
	});

	it('explains how to create a profile when the chooser has no items', () => {
		const commands: RegisteredCommand[] = [];
		const plugin = {
			app: {},
			settings: { profiles: [], activeProfileId: '' },
			addCommand: (command: RegisteredCommand) => commands.push(command)
		} as unknown as ConfitextPlugin;

		registerCommands(plugin);
		commands.find(command => command.id === 'choose-privacy-profile')?.callback?.();

		expect(testSuggestModal.lastOpened).toBeNull();
		expect(testNotices.messages).toContain('Confitext: Save a privacy profile in Settings before choosing one.');
	});
});
