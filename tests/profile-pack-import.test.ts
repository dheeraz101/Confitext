import { describe, expect, it } from 'vitest';
import { parseProfilePack } from '../src/settings';

function createRulePack(): Record<string, unknown> {
	return {
		format: 'confitext-rule-pack',
		version: 1,
		profile: {
			id: 'source-profile',
			name: ' Focus ',
			folderPaths: [' Projects ', ''],
			settings: {
				maskingScope: 'targeted-only',
				maskTriggerMode: 'paragraph',
				globalMaskedWords: [' client ', ''],
				caseSensitiveTargeting: false,
				enablePatternMasking: true,
				maskEmails: true,
				maskApiKeys: true,
				maskCreditCards: false,
				maskPhoneNumbers: false,
				maskIpAddresses: false,
				customPatterns: [
					{
						id: 'employee',
						name: 'Employee ID',
						desc: 'Internal identifier',
						pattern: 'EMP-\\d{6}',
						flags: 'i',
						enabled: true
					}
				]
			}
		}
	};
}

function serializeRulePack(pack: unknown): string {
	return JSON.stringify(pack);
}

describe('Privacy profile rule-pack import validation', () => {
	it('normalizes valid version-one profiles into the supported shape', () => {
		const imported = parseProfilePack(serializeRulePack(createRulePack()));

		expect(imported.id).toMatch(/^profile_\d+$/);
		expect(imported.name).toBe('Focus');
		expect(imported.folderPaths).toEqual(['Projects']);
		expect(imported.settings.globalMaskedWords).toEqual(['client']);
		expect(imported.settings.customPatterns[0]).toEqual({
			id: 'employee',
			name: 'Employee ID',
			desc: 'Internal identifier',
			pattern: 'EMP-\\d{6}',
			flags: 'i',
			enabled: true
		});
	});

	it('rejects invalid JSON, non-object payloads, and unsupported versions explicitly', () => {
		expect(() => parseProfilePack('{')).toThrow('valid JSON');
		expect(() => parseProfilePack('null')).toThrow('not a Confitext rule pack');

		const pack = createRulePack();
		pack.version = 2;
		expect(() => parseProfilePack(serializeRulePack(pack))).toThrow('version is not supported');
	});

	it('rejects malformed rule arrays, folder paths, and detector settings instead of silently dropping them', () => {
		const nonStringTarget = createRulePack();
		(nonStringTarget.profile as Record<string, unknown>).settings = {
			...(nonStringTarget.profile as { settings: Record<string, unknown> }).settings,
			globalMaskedWords: ['safe', 42]
		};
		expect(() => parseProfilePack(serializeRulePack(nonStringTarget))).toThrow('valid profile or rule settings');

		const nonStringFolder = createRulePack();
		(nonStringFolder.profile as Record<string, unknown>).folderPaths = ['Projects', 42];
		expect(() => parseProfilePack(serializeRulePack(nonStringFolder))).toThrow('valid profile or rule settings');

		const invalidBoolean = createRulePack();
		(invalidBoolean.profile as { settings: Record<string, unknown> }).settings.maskEmails = 'true';
		expect(() => parseProfilePack(serializeRulePack(invalidBoolean))).toThrow('invalid detector settings');
	});

	it('rejects invalid regular-expression syntax and flags before importing a profile', () => {
		const invalidSyntax = createRulePack();
		const syntaxSettings = (invalidSyntax.profile as { settings: Record<string, unknown> }).settings;
		syntaxSettings.customPatterns = [
			{ id: 'broken', name: 'Broken', pattern: '(', flags: '', enabled: true }
		];
		expect(() => parseProfilePack(serializeRulePack(invalidSyntax))).toThrow('invalid regular-expression syntax or flags');

		const invalidFlags = createRulePack();
		const flagSettings = (invalidFlags.profile as { settings: Record<string, unknown> }).settings;
		flagSettings.customPatterns = [
			{ id: 'broken', name: 'Broken', pattern: 'abc', flags: 'ii', enabled: true }
		];
		expect(() => parseProfilePack(serializeRulePack(invalidFlags))).toThrow('invalid regular-expression syntax or flags');
	});

	it('accepts version-one custom patterns without descriptions for backward compatibility', () => {
		const pack = createRulePack();
		const settings = (pack.profile as { settings: Record<string, unknown> }).settings;
		settings.customPatterns = [
			{ id: 'legacy', name: 'Legacy', pattern: 'legacy', flags: '', enabled: false }
		];

		expect(parseProfilePack(serializeRulePack(pack)).settings.customPatterns[0].desc).toBe('');
	});
});
