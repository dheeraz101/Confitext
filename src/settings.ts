/**
 * Confitext - Native Obsidian Plugin Settings Tab
 * Declarative getSettingDefinitions() for Obsidian 1.13.1+.
 */

import {
	App,
	ButtonComponent,
	ExtraButtonComponent,
	IconName,
	Modal,
	Notice,
	Platform,
	PluginSettingTab,
	Setting,
	SettingDefinitionItem,
	SettingGroupItem,
	SettingPage,
	TFile
} from 'obsidian';
import type ConfitextPlugin from './main';
import { ConfitextProfile, SensitivePatternConfig, WritingEffect, WritingIntensity } from './types';
import {
	GLYPH_PRESETS,
	clearGlyphCache,
	getGlitchGlyphs,
	getScrambleGlyphs,
	getStableGlyphs,
	validateCustomGlyphs
} from './glyphs';
import { DURATION_MAP } from './animation';
import { QUICK_PRIVACY_PRESETS, QuickPrivacyPreset } from './privacy-presets';
import { getAnimationDiagnostics } from './performance-diagnostics';
import { findTargetedTokens, SENSITIVE_PATTERNS, tokenizeWords } from './tokenizer';

const PATTERN_KEY_PREFIX = 'customPatternEnabled:';
const FOLDER_KEY_PREFIX = 'excludedFolder:';
const CUSTOM_PRESET_KEY = 'customGlyphPreset';

interface AppWithInternals {
	setting?: {
		open: () => void;
		openTabById: (id: string) => void;
		close?: () => void;
	};
	plugins?: {
		plugins?: Record<string, unknown>;
		enabledPlugins?: Set<string>;
	};
}

const SCOPE_OPTIONS: Record<string, string> = {
	'all-words': 'All words (full screen veil)',
	'targeted-only': 'Targeted words only (selective redaction)'
};

const MODE_OPTIONS: Record<string, string> = {
	masking: 'Masking ON',
	revealed: 'Revealed (readable)',
	paused: 'Paused'
};

const TRIGGER_OPTIONS: Record<string, string> = {
	word: 'Per word (as Space or punctuation is typed)',
	line: 'Per line (when moving cursor to another line)',
	paragraph: 'Per paragraph (after a blank line)'
};

const GLYPH_STYLE_OPTIONS: Record<string, string> = {
	matrix: 'Matrix Code (ⵙ Ϟ ⟁ Ж ᚷ ⌁)',
	runes: 'Cyber Runes (᚛ ᚜ ᚠ ᚢ ᚦ ᚨ)',
	geometry: 'Abstract Geometry (⟁ ⟐ ⟡ ⟢ ⟤ ⌖)',
	blocks: 'Digital Blocks (░ ▒ ▓ █ ▀ ▄)',
	braille: 'Braille Script (⠁ ⠃ ⠉ ⠙ ⠑ ⠋)',
	morse: 'Morse Code (• − – · ⎻ ⎼)',
	custom: 'Custom glyph set'
};

const COLOR_THEME_OPTIONS: Record<string, string> = {
	'matrix-green': 'Matrix luminous green',
	'theme-accent': 'Obsidian theme accent',
	monochrome: 'Monochrome (subtle)',
	custom: 'Custom color',
	'style-settings': 'Style Settings (managed externally)'
};

const ANIMATION_SPEED_OPTIONS: Record<string, string> = {
	fast: 'Fast (180 ms)',
	normal: 'Standard (280 ms)',
	slow: 'Cinematic (420 ms)'
};

const ANIMATION_STYLE_OPTIONS: Record<string, string> = {
	matrix: 'Matrix scramble',
	glitch: 'Cyber glitch',
	'matrix-glitch': 'Matrix + Glitch (combined)'
};

const PERFORMANCE_MODE_OPTIONS: Record<string, string> = {
	auto: 'Auto (detect mobile / low-end)',
	high: 'High fidelity (60 FPS, full glow)',
	'battery-saver': 'Battery saver (30 FPS, lightweight)'
};

function buildPresetOptions(): Record<string, string> {
	const options: Record<string, string> = { '': 'Select a preset to load...' };
	for (const [id, preset] of Object.entries(GLYPH_PRESETS)) {
		options[id] = `${preset.name} — ${preset.description}`;
	}
	return options;
}

function readNoteMaskedWords(app: App, file: TFile | null): string[] {
	if (!file) return [];
	const fm = app.metadataCache.getFileCache(file)?.frontmatter;
	const rawWords: unknown = fm?.['confitext-masked-words'] ?? fm?.['confitext_masked_words'] ?? fm?.['masked-words'];
	if (Array.isArray(rawWords)) {
		return rawWords.map(item => String(item).trim()).filter(Boolean);
	}
	if (typeof rawWords === 'string') {
		return rawWords.split(',').map(s => s.trim()).filter(Boolean);
	}
	return [];
}

function validateCustomGlyphString(value: string): string | undefined {
	const res = validateCustomGlyphs(value);
	return res.valid ? undefined : (res.error || 'Enter at least 2 unique non-whitespace characters.');
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(item => typeof item === 'string');
}

export function parseProfilePack(json: string): ConfitextProfile {
	let parsed: unknown;
	try {
		parsed = JSON.parse(json) as unknown;
	} catch {
		throw new Error('Rule pack must contain valid JSON.');
	}

	if (!isRecord(parsed) || parsed.format !== 'confitext-rule-pack') {
		throw new Error('This is not a Confitext rule pack.');
	}
	if (parsed.version !== 1) {
		throw new Error('This Confitext rule pack version is not supported.');
	}
	if (!isRecord(parsed.profile)) {
		throw new Error('Rule pack is missing its profile settings.');
	}

	const raw = parsed.profile;
	if (!isRecord(raw.settings)) {
		throw new Error('Rule pack is missing its profile settings.');
	}
	const settings = raw.settings;
	const maskingScope = settings.maskingScope;
	const maskTriggerMode = settings.maskTriggerMode;
	const folderPaths = raw.folderPaths === undefined ? [] : raw.folderPaths;
	if (
		typeof raw.name !== 'string' ||
		(maskingScope !== 'all-words' && maskingScope !== 'targeted-only') ||
		(maskTriggerMode !== 'word' && maskTriggerMode !== 'line' && maskTriggerMode !== 'paragraph') ||
		!isStringArray(settings.globalMaskedWords) ||
		!Array.isArray(settings.customPatterns) ||
		!isStringArray(folderPaths)
	) {
		throw new Error('Rule pack is missing valid profile or rule settings.');
	}

	const booleanValue = (key: string): boolean => {
		const value = settings[key];
		if (typeof value !== 'boolean') {
			throw new Error('Rule pack contains invalid detector settings.');
		}
		return value;
	};

	const customPatterns: SensitivePatternConfig[] = settings.customPatterns.map((item, index) => {
		if (
			!isRecord(item) ||
			typeof item.id !== 'string' ||
			typeof item.name !== 'string' ||
			typeof item.pattern !== 'string' ||
			typeof item.flags !== 'string' ||
			typeof item.enabled !== 'boolean' ||
			(item.desc !== undefined && typeof item.desc !== 'string') ||
			!item.id.trim() ||
			!item.name.trim() ||
			!item.pattern.trim()
		) {
			throw new Error(`Rule pack contains an invalid custom pattern at position ${index + 1}.`);
		}
		try {
			new RegExp(item.pattern, item.flags);
		} catch {
			throw new Error(`Custom pattern "${item.name}" has invalid regular-expression syntax or flags.`);
		}
		return {
			id: item.id.trim(),
			name: item.name.trim(),
			desc: typeof item.desc === 'string' ? item.desc : '',
			pattern: item.pattern,
			flags: item.flags,
			enabled: item.enabled
		};
	});

	const name = raw.name.trim();
	if (!name) {
		throw new Error('Rule pack profile name is empty.');
	}

	return {
		id: `profile_${Date.now()}`,
		name,
		folderPaths: folderPaths.map(path => path.trim()).filter(Boolean),
		settings: {
			maskingScope,
			maskTriggerMode,
			globalMaskedWords: settings.globalMaskedWords.map(word => word.trim()).filter(Boolean),
			caseSensitiveTargeting: booleanValue('caseSensitiveTargeting'),
			enablePatternMasking: booleanValue('enablePatternMasking'),
			maskEmails: booleanValue('maskEmails'),
			maskApiKeys: booleanValue('maskApiKeys'),
			maskCreditCards: booleanValue('maskCreditCards'),
			maskPhoneNumbers: booleanValue('maskPhoneNumbers'),
			maskIpAddresses: booleanValue('maskIpAddresses'),
			customPatterns
		}
	};
}

/**
 * Native Obsidian modal to add a global or note-specific masked word.
 */
class AddWordModal extends Modal {
	private word = '';

	constructor(
		app: App,
		private titleText: string,
		private placeholderText: string,
		private onSubmit: (word: string) => Promise<void>
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle(this.titleText);

		const submit = async (inputSetting: Setting) => {
			const clean = this.word.trim();
			if (!clean) {
				inputSetting.setErrorMessage('Enter a word or phrase to mask.');
				return;
			}
			await this.onSubmit(clean);
			this.close();
		};

		const inputSetting = new Setting(contentEl)
			.setName('Word or phrase')
			.setDesc('Added terms are masked wherever they appear.');

		inputSetting.addText(text => {
			text.setPlaceholder(this.placeholderText).onChange(val => {
				this.word = val;
				inputSetting.setErrorMessage(null);
			});
			text.inputEl.addEventListener('keydown', (evt: KeyboardEvent) => {
				if (evt.key === 'Enter') {
					evt.preventDefault();
					void submit(inputSetting);
				}
			});
			this.contentEl.win.setTimeout(() => text.inputEl.focus(), 10);
		});

		new Setting(contentEl)
			.addButton(btn =>
				btn
					.setButtonText('Add')
					.setCta()
					.onClick(() => {
						void submit(inputSetting);
					})
			)
			.addButton(btn => btn.setButtonText('Cancel').onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * Native Obsidian modal to add a custom regular expression pattern.
 */
class AddRegexModal extends Modal {
	private patternName = '';
	private patternSource = '';

	constructor(
		app: App,
		private onSubmit: (name: string, pattern: string) => Promise<void>
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle('Add custom regular expression');

		const nameSetting = new Setting(contentEl)
			.setName('Pattern name')
			.setDesc('Short label shown in settings (e.g. Employee ID).')
			.addText(text => {
				text.setPlaceholder('Employee ID').onChange(val => {
					this.patternName = val;
					nameSetting.setErrorMessage(null);
				});
				this.contentEl.win.setTimeout(() => text.inputEl.focus(), 10);
			});

		const regexSetting = new Setting(contentEl)
			.setName('Regular expression')
			.setDesc('JavaScript regex body without surrounding slashes (e.g. EMP-\\d{6}).');

		const submit = async () => {
			const cleanName = this.patternName.trim();
			const cleanPattern = this.patternSource.trim();
			let valid = true;

			if (!cleanName) {
				valid = false;
				nameSetting.setErrorMessage('Pattern name is required.');
			}

			if (!cleanPattern) {
				valid = false;
				regexSetting.setErrorMessage('Regular expression is required.');
			} else {
				try {
					new RegExp(cleanPattern);
				} catch {
					valid = false;
					regexSetting.setErrorMessage('Invalid regular expression syntax.');
				}
			}

			if (!valid) return;
			await this.onSubmit(cleanName, cleanPattern);
			this.close();
		};

		regexSetting.addText(text => {
			text.setPlaceholder('EMP-\\d{6}').onChange(val => {
				this.patternSource = val;
				regexSetting.setErrorMessage(null);
			});
			text.inputEl.addEventListener('keydown', (evt: KeyboardEvent) => {
				if (evt.key === 'Enter') {
					evt.preventDefault();
					void submit();
				}
			});
		});

		new Setting(contentEl)
			.addButton(btn =>
				btn
					.setButtonText('Add pattern')
					.setCta()
					.onClick(() => {
						void submit();
					})
			)
			.addButton(btn => btn.setButtonText('Cancel').onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * Native confirmation modal for destructive clear actions.
 */
class ConfirmActionModal extends Modal {
	constructor(
		app: App,
		private titleText: string,
		private messageText: string,
		private confirmLabel: string,
		private onConfirm: () => Promise<void>
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle(this.titleText);
		contentEl.createEl('p', { text: this.messageText, cls: 'setting-item-description' });

		new Setting(contentEl)
			.addButton(btn =>
				btn
					.setButtonText(this.confirmLabel)
					.setDestructive()
					.onClick(() => {
						void (async () => {
							await this.onConfirm();
							this.close();
						})();
					})
			)
			.addButton(btn => btn.setButtonText('Cancel').onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class QuickPrivacyModal extends Modal {
	constructor(private plugin: ConfitextPlugin) { super(plugin.app); }

	onOpen(): void {
		this.setTitle('Quick privacy presets');
		this.contentEl.empty();
		for (const preset of Object.keys(QUICK_PRIVACY_PRESETS) as QuickPrivacyPreset[]) {
			const choice = QUICK_PRIVACY_PRESETS[preset];
			new Setting(this.contentEl).setName(choice.name).setDesc(choice.description).addButton(button => button
				.setButtonText('Apply').onClick(() => {
					this.close();
					new ConfirmActionModal(this.app, `Apply ${choice.name}?`,
						`${choice.description} This updates your current masking settings. Saved profiles remain available.`,
						'Apply preset', () => this.plugin.applyQuickPrivacyPreset(preset)).open();
				}));
		}
	}

	onClose(): void { this.contentEl.empty(); }
}

class PrivacyDiagnosticsModal extends Modal {
	constructor(private plugin: ConfitextPlugin) { super(plugin.app); }

	onOpen(): void {
		this.setTitle('Privacy and performance diagnostics');
		this.contentEl.empty();
		const { settings } = this.plugin;
		const timing = getAnimationDiagnostics();
		const rows: Array<[string, string]> = [
			['Protection', this.plugin.panicActive ? 'Panic conceal active' : !settings.enabled ? 'Disabled' : this.plugin.currentMode],
			['Masking scope', settings.maskingScope],
			['Profile', settings.profiles.find(profile => profile.id === settings.activeProfileId)?.name || 'Custom setup'],
			['Animation quality', `${settings.performanceMode} · ${settings.writingIntensity}`],
			['Settings storage', this.plugin.settingsReadOnly ? 'Read failed · saving blocked' : 'Available'],
			['Writing effect processing', timing.count ? `${timing.average.toFixed(2)} ms average, ${timing.maximum.toFixed(2)} ms maximum (${timing.count} samples)` : 'No samples yet']
		];
		for (const [name, description] of rows) new Setting(this.contentEl).setName(name).setDesc(description);
		new Setting(this.contentEl).addButton(button => button.setButtonText('Refresh').onClick(() => this.onOpen()));
	}

	onClose(): void { this.contentEl.empty(); }
}

class WritingPreviewModal extends Modal {
	private effect: WritingEffect;
	private sample: HTMLElement | null = null;

	constructor(app: App, effect: WritingEffect, private intensity: WritingIntensity) {
		super(app);
		this.effect = effect === 'none' ? 'live-fire' : effect;
	}

	onOpen(): void {
		this.contentEl.empty();
		this.setTitle('Writing effects preview');
		new Setting(this.contentEl).setName('Effect').addDropdown(dropdown => dropdown
			.addOptions({ fire: 'Fire', water: 'Water', 'live-fire': 'Live fire', 'live-water': 'Live water' })
			.setValue(this.effect).onChange(value => {
				if (value === 'fire' || value === 'water' || value === 'live-fire' || value === 'live-water') {
					this.effect = value;
					this.play();
				}
			}));
		this.sample = this.contentEl.createDiv({ cls: 'cm-editor confitext-writing-preview', attr: { 'aria-label': 'Sample writing effect' } });
		new Setting(this.contentEl).setName('Sample text').setDesc('Preview uses a fixed sample and never reads your notes.')
			.addButton(button => button.setButtonText('Replay').setCta().onClick(() => this.play()));
		this.play();
	}

	private play(): void {
		if (!this.sample) return;
		this.sample.empty();
		const kind = this.effect.includes('water') ? 'water' : 'fire';
		for (const character of Array.from('Words come to life')) {
			const cls = 'confitext-writing-' + kind + ' confitext-intensity-' + this.intensity +
				(this.effect.startsWith('live-') ? ' confitext-writing-' + this.effect : '');
			this.sample.createSpan({ cls, text: character === ' ' ? '\u00a0' : character });
		}
	}

	onClose(): void {
		this.sample = null;
		this.contentEl.empty();
	}
}

class ProfileNameModal extends Modal {
	private profileName = '';

	constructor(app: App, private onSubmit: (name: string) => Promise<void>) {
		super(app);
	}

	onOpen(): void {
		this.contentEl.empty();
		this.setTitle('Save privacy profile');
		const inputSetting = new Setting(this.contentEl)
			.setName('Profile name')
			.setDesc('Profiles save masking scope, targeting, and sensitive-data rules.');
		inputSetting.addText(text => {
			text.setPlaceholder('Presenting').onChange(value => {
				this.profileName = value;
				inputSetting.setErrorMessage(null);
			});
			this.contentEl.win.setTimeout(() => text.inputEl.focus(), 10);
		});
		new Setting(this.contentEl)
			.addButton(button => button.setButtonText('Save').setCta().onClick(() => {
				const clean = this.profileName.trim();
				if (!clean) {
					inputSetting.setErrorMessage('Enter a profile name.');
					return;
				}
				void this.onSubmit(clean).then(() => this.close());
			}))
			.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class ProfilePackModal extends Modal {
	private jsonText = '';

	constructor(
		app: App,
		private mode: 'import' | 'export',
		private profile?: ConfitextProfile,
		private onImport?: (profile: ConfitextProfile) => Promise<void>
	) {
		super(app);
	}

	onOpen(): void {
		this.contentEl.empty();
		this.setTitle(this.mode === 'export' ? 'Export rule pack' : 'Import rule pack');
		this.jsonText = this.mode === 'export' && this.profile
			? JSON.stringify({ format: 'confitext-rule-pack', version: 1, profile: this.profile }, null, 2)
			: '';
		const input = new Setting(this.contentEl)
			.setName('Rule pack JSON')
			.setDesc(this.mode === 'export' ? 'Select the JSON, then use your device’s copy command to back up the profile.' : 'Paste a ConfiText rule pack JSON object.');
		input.addTextArea(text => {
			text.setValue(this.jsonText).onChange(value => { this.jsonText = value; });
			text.inputEl.rows = 14;
			text.inputEl.addClass('confitext-rule-pack-json');
			if (this.mode === 'export') text.inputEl.select();
		});
		const actions = new Setting(this.contentEl);
		if (this.mode === 'export') {
			actions.addButton(button => button.setButtonText('Select JSON').setCta().onClick(() => {
				const field = input.controlEl.querySelector('textarea');
				field?.focus();
				field?.select();
			}));
		} else {
			actions.addButton(button => button.setButtonText('Import').setCta().onClick(() => {
				try {
					const profile = parseProfilePack(this.jsonText);
					if (!this.onImport) throw new Error('No profile import handler is available.');
					void this.onImport(profile).then(() => this.close()).catch((error: unknown) => {
						new Notice('Confitext: Failed to import rule pack.');
						console.error('Confitext: Failed to import rule pack', error);
					});
				} catch (error) {
					new Notice(error instanceof Error ? error.message : 'Invalid rule pack JSON.');
				}
			}));
		}
		actions.addButton(button => button.setButtonText('Close').onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

class ConfitextProfilesPage extends SettingPage {
	constructor(private plugin: ConfitextPlugin) {
		super();
		this.title = 'Privacy profiles';
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		new Setting(containerEl).setName('Privacy profiles').setHeading();
		containerEl.createEl('p', {
			text: 'Save and switch between targeted words, sensitive-data detectors, and masking behavior. Appearance settings remain global.',
			cls: 'setting-item-description'
		});
		new Setting(containerEl)
			.setName('Current profile')
			.setDesc(this.plugin.settings.profiles.find(item => item.id === this.plugin.settings.activeProfileId)?.name || 'Custom setup')
			.addButton(button => button.setButtonText('Save current setup as…').setCta().onClick(() => {
				new ProfileNameModal(this.plugin.app, async name => {
					await this.plugin.saveProfile(name);
					this.display();
				}).open();
			}));
		new Setting(containerEl)
			.setName('Rule packs')
			.setDesc('Import or export a profile as portable JSON.')
			.addButton(button => button.setButtonText('Import JSON').onClick(() => {
				new ProfilePackModal(this.plugin.app, 'import', undefined, async profile => {
					this.plugin.settings.profiles.push(profile);
					await this.plugin.saveSettings();
					this.display();
				}).open();
			}));

		if (this.plugin.settings.profiles.length === 0) {
			containerEl.createEl('p', { text: 'No saved profiles yet. Save your current setup to create the first one.', cls: 'setting-item-description' });
			return;
		}

		new Setting(containerEl).setName('Saved profiles').setHeading();
		for (const profile of this.plugin.settings.profiles) {
			const active = profile.id === this.plugin.settings.activeProfileId;
			new Setting(containerEl)
				.setName(profile.name)
				.setDesc(`${profile.settings.maskingScope === 'all-words' ? 'All words' : 'Targeted words'} · ${profile.settings.globalMaskedWords.length} saved terms · ${profile.settings.customPatterns.filter(item => item.enabled).length} custom patterns${active ? ' · Active' : ''}`)
				.addButton(button => button
					.setButtonText(active ? 'Active' : 'Activate')
					.setDisabled(active)
					.onClick(() => {
						void this.plugin.activateProfile(profile.id).then(() => this.display());
					}))
				.addButton(button => button.setButtonText('Export').onClick(() => {
					new ProfilePackModal(this.plugin.app, 'export', profile).open();
				}))
				.addExtraButton(button => button
					.setIcon('trash')
					.setTooltip(`Delete ${profile.name}`)
					.onClick(() => {
						void (async () => {
							this.plugin.settings.profiles = this.plugin.settings.profiles.filter(item => item.id !== profile.id);
							if (active) this.plugin.settings.activeProfileId = '';
							await this.plugin.saveSettings();
							this.display();
						})();
					}));
			new Setting(containerEl)
				.setName(`Auto-apply ${profile.name} in folders`)
				.setDesc('Comma-separated vault folder paths. The most specific matching folder wins.')
				.addText(text => text
					.setPlaceholder('Work/Clients, Presentations')
					.setValue(profile.folderPaths.join(', '))
					.onChange(value => {
						profile.folderPaths = value.split(',').map(folder => folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter(Boolean);
						void this.plugin.saveSettings();
					}));
		}
		containerEl.createEl('p', {
			text: 'For note-level selection, add confitext-profile: profile-name (or profile ID) to YAML frontmatter. It takes priority over folder matching.',
			cls: 'setting-item-description'
		});
	}
}

class ConfitextRuleStudioPage extends SettingPage {
	constructor(
		private plugin: ConfitextPlugin,
		private addWord: () => void,
		private addNoteWord: (file: TFile) => void,
		private addRegex: () => void
	) {
		super();
		this.title = 'Rule Studio';
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		new Setting(containerEl).setName('Rule Studio').setHeading();
		containerEl.createEl('p', {
			text: 'Review and edit the rules currently available to ConfiText. Note-level words remain in each note’s confitext-masked-words frontmatter.',
			cls: 'setting-item-description'
		});
		new Setting(containerEl)
			.setName('Masking scope')
			.setDesc('Choose whether the rule set masks all eligible words or only targets and detectors.')
			.addDropdown(dropdown => dropdown
				.addOptions(SCOPE_OPTIONS)
				.setValue(this.plugin.settings.maskingScope)
				.onChange(value => {
					this.plugin.settings.maskingScope = value as 'all-words' | 'targeted-only';
					void this.plugin.saveSettings().then(() => this.plugin.dispatchSettingsToEditors());
				}));

		new Setting(containerEl).setName('Targeted words').setHeading();
		new Setting(containerEl)
			.setName('Add global target')
			.setDesc(`${this.plugin.settings.globalMaskedWords.length} terms apply across the vault.`)
			.addButton(button => button.setButtonText('Add word or phrase').setCta().onClick(() => this.addWord()));
		for (const word of this.plugin.settings.globalMaskedWords) {
			new Setting(containerEl)
				.setName(word)
				.setDesc('Global targeted word or phrase')
				.addExtraButton(button => button.setIcon('trash').setTooltip(`Remove ${word}`).onClick(() => {
					void this.plugin.removeMaskedWordGlobally(word).then(() => this.display());
				}));
		}
		const activeFile = this.plugin.app.workspace.getActiveFile();
		new Setting(containerEl).setName('Active-note frontmatter').setHeading();
		if (activeFile) {
			const noteWords = readNoteMaskedWords(this.plugin.app, activeFile);
			const isExcluded = this.plugin.app.metadataCache.getFileCache(activeFile)?.frontmatter?.['confitext'] === false;
			new Setting(containerEl)
				.setName(activeFile.basename)
				.setDesc(`Note targets: ${noteWords.length} · Masking ${isExcluded ? 'disabled' : 'enabled'} by frontmatter`)
				.addButton(button => button.setButtonText('Add note target').onClick(() => this.addNoteWord(activeFile)))
				.addButton(button => button.setButtonText(isExcluded ? 'Enable masking' : 'Disable masking').onClick(() => {
					void this.plugin.toggleFileExclusion(activeFile).then(() => this.display());
				}));
			for (const word of noteWords) {
				new Setting(containerEl)
					.setName(word)
					.setDesc('Target stored in this note’s confitext-masked-words frontmatter')
					.addExtraButton(button => button.setIcon('trash').setTooltip(`Remove ${word}`).onClick(() => {
						void this.plugin.removeMaskedWordFromNote(activeFile, word).then(() => this.display());
					}));
			}
		} else {
			containerEl.createEl('p', { text: 'Open a Markdown note to inspect its frontmatter rules.', cls: 'setting-item-description' });
		}

		new Setting(containerEl).setName('Folder exclusions').setHeading();
		new Setting(containerEl)
			.setName('Excluded vault folders')
			.setDesc('Comma-separated folder paths where visual masking is disabled.')
			.addText(text => text.setValue(this.plugin.settings.excludedFolders.join(', ')).onChange(value => {
				this.plugin.settings.excludedFolders = value.split(',').map(folder => folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')).filter(Boolean);
				void this.plugin.saveSettings().then(() => this.plugin.dispatchSettingsToEditors());
			}));

		new Setting(containerEl).setName('Built-in sensitive-data detectors').setHeading();
		new Setting(containerEl)
			.setName('Enable sensitive-data rules')
			.setDesc('Master switch for built-in detectors and custom regular expressions.')
			.addToggle(toggle => toggle.setValue(this.plugin.settings.enablePatternMasking).onChange(value => {
				this.plugin.settings.enablePatternMasking = value;
				void this.plugin.saveSettings().then(() => this.plugin.dispatchSettingsToEditors());
			}));
		new Setting(containerEl)
			.setName('Case-sensitive targeted terms')
			.addToggle(toggle => toggle.setValue(this.plugin.settings.caseSensitiveTargeting).onChange(value => {
				this.plugin.settings.caseSensitiveTargeting = value;
				void this.plugin.saveSettings().then(() => this.plugin.dispatchSettingsToEditors());
			}));
		const builtIns: Array<[keyof ConfitextPlugin['settings'], string]> = [
			['maskEmails', 'Email addresses'],
			['maskApiKeys', 'API keys and access tokens'],
			['maskCreditCards', 'Payment card numbers'],
			['maskPhoneNumbers', 'Phone numbers'],
			['maskIpAddresses', 'IPv4 addresses']
		];
		for (const [key, label] of builtIns) {
			new Setting(containerEl).setName(label).addToggle(toggle => toggle
				.setValue(Boolean(this.plugin.settings[key]))
				.onChange(value => {
					(this.plugin.settings as unknown as Record<string, unknown>)[key] = value;
					void this.plugin.saveSettings().then(() => this.plugin.dispatchSettingsToEditors());
				}));
		}

		new Setting(containerEl).setName('Custom regular expressions').setHeading();
		new Setting(containerEl)
			.setName('Add custom pattern')
			.setDesc(`${this.plugin.settings.customPatterns.length} custom patterns`)
			.addButton(button => button.setButtonText('Add regex').onClick(() => this.addRegex()));
		for (const pattern of this.plugin.settings.customPatterns) {
			new Setting(containerEl)
				.setName(pattern.name)
				.setDesc(`/${pattern.pattern}/${pattern.flags}`)
				.addToggle(toggle => toggle.setValue(pattern.enabled).onChange(value => {
					pattern.enabled = value;
					void this.plugin.saveSettings().then(() => this.plugin.dispatchSettingsToEditors());
				}))
				.addExtraButton(button => button.setIcon('trash').setTooltip(`Delete ${pattern.name}`).onClick(() => {
					this.plugin.settings.customPatterns = this.plugin.settings.customPatterns.filter(item => item.id !== pattern.id);
					void this.plugin.saveSettings().then(() => {
						this.plugin.dispatchSettingsToEditors();
						this.display();
					});
				}));
		}
	}
}

/**
 * Native Obsidian sub-page for testing glyph palettes and scramble animations.
 */
class ConfitextPreviewPage extends SettingPage {
	private sampleText = 'Your thoughts. Your screen. Your code.';
	private revealed = false;
	private animRaf: number | null = null;
	private outputEl: HTMLElement | null = null;
	private matchesEl: HTMLElement | null = null;
	private revealToggleBtn: ExtraButtonComponent | null = null;

	constructor(private plugin: ConfitextPlugin) {
		super();
		this.title = 'Preview & Test';
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName('Sample text')
			.setDesc('Test the active masking rules locally. Results explain which configured rule matches each span.')
			.addText(text =>
				text
					.setPlaceholder('Type text to preview...')
					.setValue(this.sampleText)
					.onChange(val => {
						this.sampleText = val || ' ';
						this.renderOutput();
					})
			)
			.addExtraButton(eb =>
				eb
					.setIcon('zap')
					.setTooltip('Trigger scramble test')
					.onClick(() => this.triggerScramble())
			)
			.addExtraButton(eb => {
				this.revealToggleBtn = eb;
				this.syncRevealButton();
				eb.onClick(() => {
					this.revealed = !this.revealed;
					this.syncRevealButton();
					this.renderOutput();
				});
			});

		const outputSetting = new Setting(containerEl).setName('Masked output');
		outputSetting.descEl.empty();
		this.outputEl = outputSetting.descEl.createDiv({ cls: 'confitext-preview-output' });
		const matchesSetting = new Setting(containerEl).setName('Rule matches');
		matchesSetting.descEl.empty();
		this.matchesEl = matchesSetting.descEl.createDiv({ cls: 'confitext-control-lab-matches' });
		this.renderOutput();
	}

	hide(): void {
		if (this.animRaf !== null) {
			this.containerEl.win.cancelAnimationFrame(this.animRaf);
			this.animRaf = null;
		}
		this.outputEl = null;
		this.matchesEl = null;
		this.revealToggleBtn = null;
	}

	private syncRevealButton(): void {
		if (!this.revealToggleBtn) return;
		this.revealToggleBtn.setIcon(this.revealed ? 'lock' : 'eye');
		this.revealToggleBtn.setTooltip(this.revealed ? 'Mask preview' : 'Reveal preview');
	}

	private renderOutput(
		stage: 'stable' | 'scramble' | 'settling' | 'glitch' = 'stable',
		progress = 1.0,
		frameSeed = 0
	): void {
		if (!this.outputEl) return;
		this.outputEl.empty();
		this.renderMatches();

		if (this.revealed) {
			this.outputEl.createSpan({ text: this.sampleText });
			return;
		}

		const animationStyle = this.plugin.settings.animationStyle || 'matrix-glitch';
		const note = this.plugin.app.workspace.getActiveFile();
		const noteWords = readNoteMaskedWords(this.plugin.app, note instanceof TFile ? note : null);
		const matches = this.plugin.settings.maskingScope === 'all-words'
			? tokenizeWords(this.sampleText, 0, this.sampleText.length, this.plugin.settings)
			: findTargetedTokens(this.sampleText, 0, this.sampleText.length, this.plugin.settings, noteWords);
		let cursor = 0;
		for (const match of matches) {
			if (match.from > cursor) this.outputEl.createSpan({ text: this.sampleText.slice(cursor, match.from) });
			const part = this.sampleText.slice(match.from, match.to);
			const stable = getStableGlyphs(
				part,
				this.plugin.settings.glyphStyle,
				this.plugin.settings.customGlyphs
			);
			let glyphs = stable;
			let isGlitch = false;
			if (stage !== 'stable') {
				if (animationStyle === 'glitch') {
					glyphs = getGlitchGlyphs(
						part,
						stable,
						progress,
						frameSeed,
						this.plugin.settings.glyphStyle,
						this.plugin.settings.customGlyphs,
						false
					);
					isGlitch = progress < 0.85;
				} else if (animationStyle === 'matrix-glitch') {
					glyphs = getGlitchGlyphs(
						part,
						stable,
						progress,
						frameSeed,
						this.plugin.settings.glyphStyle,
						this.plugin.settings.customGlyphs,
						true
					);
					isGlitch = progress < 0.72;
				} else {
					glyphs = getScrambleGlyphs(
						part,
						stable,
						progress,
						frameSeed,
						this.plugin.settings.glyphStyle,
						this.plugin.settings.customGlyphs
					);
				}
			}
			const stageCls = stage !== 'stable' ? ` confitext-${stage}` : '';
			const glitchCls = isGlitch ? ' confitext-glitch' : '';
			this.outputEl.createSpan({
				cls: `confitext-glyph${stageCls}${glitchCls}`,
				text: glyphs,
				attr: isGlitch ? { 'data-glitch-text': glyphs } : undefined
			});
			cursor = match.to;
		}
		if (cursor < this.sampleText.length) this.outputEl.createSpan({ text: this.sampleText.slice(cursor) });
	}

	private renderMatches(): void {
		if (!this.matchesEl) return;
		this.matchesEl.empty();
		const settings = this.plugin.settings;
		const note = this.plugin.app.workspace.getActiveFile();
		const noteWords = readNoteMaskedWords(this.plugin.app, note instanceof TFile ? note : null);
		const matches = settings.maskingScope === 'all-words'
			? tokenizeWords(this.sampleText, 0, this.sampleText.length, settings)
			: findTargetedTokens(this.sampleText, 0, this.sampleText.length, settings, noteWords);

		if (matches.length === 0) {
			this.matchesEl.createEl('p', { text: 'No active rules matched this sample.', cls: 'setting-item-description' });
			return;
		}

		for (const match of matches) {
			const reasons: string[] = [];
			if (settings.maskingScope === 'all-words') {
				reasons.push('Full veil');
			} else {
				if ([...settings.globalMaskedWords, ...noteWords].some(word => word.toLocaleLowerCase() === match.text.toLocaleLowerCase())) {
					reasons.push(noteWords.some(word => word.toLocaleLowerCase() === match.text.toLocaleLowerCase()) ? 'Note or global target' : 'Global target');
				}
				const builtins: Array<[string, RegExp, boolean]> = [
					['Email detector', SENSITIVE_PATTERNS.email, settings.enablePatternMasking && settings.maskEmails],
					['API key detector', SENSITIVE_PATTERNS.apiKey, settings.enablePatternMasking && settings.maskApiKeys],
					['Payment card detector', SENSITIVE_PATTERNS.creditCard, settings.enablePatternMasking && settings.maskCreditCards],
					['Phone detector', SENSITIVE_PATTERNS.phone, settings.enablePatternMasking && settings.maskPhoneNumbers],
					['IPv4 detector', SENSITIVE_PATTERNS.ipv4, settings.enablePatternMasking && settings.maskIpAddresses]
				];
				for (const [label, regex, enabled] of builtins) {
					if (enabled && regex.test(match.text)) reasons.push(label);
					regex.lastIndex = 0;
				}
				for (const pattern of settings.customPatterns) {
					if (!settings.enablePatternMasking || !pattern.enabled) continue;
					try {
						const regex = new RegExp(pattern.pattern, pattern.flags.replace('g', ''));
						if (regex.test(match.text)) reasons.push(`Custom: ${pattern.name}`);
					} catch {
						/* invalid patterns are already reported in their settings page */
					}
				}
				if (reasons.length === 0) reasons.push('Targeted term');
			}
			const row = this.matchesEl.createDiv({ cls: 'confitext-control-lab-match' });
			row.createSpan({ text: match.text, cls: 'confitext-control-lab-token' });
			row.createSpan({ text: [...new Set(reasons)].join(' · '), cls: 'setting-item-description' });
		}
	}

	private triggerScramble(): void {
		const win = this.containerEl.win;
		if (this.animRaf !== null) {
			win.cancelAnimationFrame(this.animRaf);
			this.animRaf = null;
		}

		this.revealed = false;
		this.syncRevealButton();

		const animationStyle = this.plugin.settings.animationStyle || 'matrix-glitch';
		const duration = DURATION_MAP[this.plugin.settings.animationSpeed] || 280;
		const startTime = win.performance.now();

		const step = () => {
			const elapsed = win.performance.now() - startTime;
			const progress = Math.min(1.0, elapsed / duration);
			const frameSeed = Math.floor(elapsed / 30);
			const stage =
				progress >= 1.0
					? 'stable'
					: animationStyle === 'glitch'
						? 'glitch'
						: progress < 0.55
							? 'scramble'
							: 'settling';

			this.renderOutput(stage, progress, frameSeed);

			if (progress < 1.0) {
				this.animRaf = win.requestAnimationFrame(step);
			} else {
				this.animRaf = null;
				this.renderOutput('stable', 1.0, 0);
			}
		};

		this.animRaf = win.requestAnimationFrame(step);
	}
}

/**
 * Confitext Settings Tab using 100% native Obsidian settings primitives.
 */
export class ConfitextSettingTab extends PluginSettingTab {
	plugin: ConfitextPlugin;
	icon: IconName = 'shield';
	private definitionsCache: {
		revision: number; mode: string; path: string; metadata: unknown; noteWordsKey: string; items: SettingDefinitionItem[];
	} | null = null;

	constructor(app: App, plugin: ConfitextPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	private renderNumberControl(setting: Setting, key: 'hoverRevealDelayMs' | 'idleTimeoutMinutes', min: number, max: number, step: number): void {
		interface NumberStepper {
			setLimits(min: number, max: number, step: number): this;
			setValue(value: number): this;
			onChange(callback: (value: number) => void): this;
		}
		const native = setting as unknown as { addStepper?: (callback: (stepper: NumberStepper) => void) => unknown };
		const change = (value: number): void => { void this.setControlValue(key, value); };
		if (typeof native.addStepper === 'function') {
			native.addStepper(stepper => stepper.setLimits(min, max, step).setValue(this.plugin.settings[key]).onChange(change));
		} else {
			setting.addSlider(slider => slider.setLimits(min, max, step).setValue(this.plugin.settings[key]).onChange(change));
		}
	}

	/**
	 * Reads setting values for declarative SettingDefinitionControl bindings.
	 */
	getControlValue(key: string): unknown {
		if (key === CUSTOM_PRESET_KEY) {
			return '';
		}
		if (key.startsWith(PATTERN_KEY_PREFIX)) {
			const id = key.slice(PATTERN_KEY_PREFIX.length);
			return this.plugin.settings.customPatterns.find(p => p.id === id)?.enabled ?? false;
		}
		if (key.startsWith(FOLDER_KEY_PREFIX)) {
			const index = Number(key.slice(FOLDER_KEY_PREFIX.length));
			return this.plugin.settings.excludedFolders[index] ?? '';
		}
		return (this.plugin.settings as unknown as Record<string, unknown>)[key];
	}

	/**
	 * Mutates, persists, and applies side effects for declarative and fallback controls.
	 */
	async setControlValue(key: string, value: unknown): Promise<void> {
		if (key === CUSTOM_PRESET_KEY) {
			const presetId = String(value);
			const preset = GLYPH_PRESETS[presetId];
			if (preset) {
				this.plugin.settings.customGlyphs = preset.glyphs;
				clearGlyphCache();
				await this.plugin.saveSettings();
				this.plugin.dispatchSettingsToEditors();
				this.refreshUi();
			}
			return;
		}

		if (key.startsWith(PATTERN_KEY_PREFIX)) {
			const id = key.slice(PATTERN_KEY_PREFIX.length);
			const target = this.plugin.settings.customPatterns.find(p => p.id === id);
			if (target) {
				target.enabled = Boolean(value);
				await this.plugin.saveSettings();
				this.plugin.dispatchSettingsToEditors();
				this.refreshUi();
			}
			return;
		}

		if (key.startsWith(FOLDER_KEY_PREFIX)) {
			const index = Number(key.slice(FOLDER_KEY_PREFIX.length));
			if (Number.isInteger(index) && index >= 0 && index < this.plugin.settings.excludedFolders.length) {
				this.plugin.settings.excludedFolders[index] = String(value ?? '').trim();
				await this.plugin.saveSettings();
				this.plugin.dispatchSettingsToEditors();
				this.refreshDomState();
			}
			return;
		}

		(this.plugin.settings as unknown as Record<string, unknown>)[key] = value;
		await this.applySideEffects(key, value);
	}

	/**
	 * Declarative setting tree for Obsidian 1.13.0+ (indexed by Settings Search).
	 */
	getSettingDefinitions(): SettingDefinitionItem[] {
		const activeFile = this.app.workspace.getActiveFile();
		const activeNoteFile = activeFile instanceof TFile ? activeFile : null;
		const path = activeNoteFile?.path ?? '';
		const metadata = activeNoteFile ? this.app.metadataCache.getFileCache(activeNoteFile) : null;
		const activeNoteWords = readNoteMaskedWords(this.app, activeNoteFile);
		const noteWordsKey = JSON.stringify(activeNoteWords);
		const cache = this.definitionsCache;
		if (cache && cache.revision === this.plugin.settingsRevision && cache.mode === this.plugin.currentMode &&
			cache.path === path && cache.metadata === metadata && cache.noteWordsKey === noteWordsKey) return cache.items;
		const presetOptions = buildPresetOptions();

		const definitions: SettingDefinitionItem[] = [
			{
				type: 'group',
				heading: 'Status & Quick Actions',
				items: [
					{
						name: this.getStatusLabel(),
						desc: this.getStatusDesc(),
						aliases: ['status', 'reveal', 'mask', 'panic', 'toggle'],
						render: (setting: Setting) => {
							setting.setName(this.getStatusLabel()).setDesc(this.getStatusDesc());
							this.attachStatusButtons(setting, () => this.refreshUi());
						}
					}
				]
			},
			{
				type: 'group',
				heading: 'Core Protection & Behavior',
				items: [
					{
						name: 'Enable Confitext',
						desc: 'Master switch for real-time visual privacy masking.',
						aliases: ['master', 'enable', 'disable', 'privacy'],
						control: { type: 'toggle', key: 'enabled' }
					},
					{
						name: 'Default mode',
						desc: 'Mode engaged when opening Obsidian when startup restoration is off.',
						aliases: ['startup', 'mode', 'revealed', 'paused'],
						control: { type: 'dropdown', key: 'defaultMode', options: MODE_OPTIONS }
					},
					{
						name: 'Restore last mode on startup',
						desc: 'Resume your previous Masking, Revealed, or Paused state across restarts.',
						aliases: ['startup', 'restore', 'session'],
						control: { type: 'toggle', key: 'restoreStateOnStartup' }
					},
					{
						name: 'Masking scope',
						desc: 'Mask all completed words or only targeted keywords and sensitive patterns.',
						aliases: ['scope', 'all words', 'targeted'],
						control: { type: 'dropdown', key: 'maskingScope', options: SCOPE_OPTIONS }
					},
					{
						type: 'page',
						name: 'Rule Studio',
						desc: 'Manage targeted words, sensitive detectors, and custom patterns together.',
						displayValue: () => `${this.plugin.settings.globalMaskedWords.length} terms · ${this.getEnabledPatternCount()} detectors`,
						page: () => new ConfitextRuleStudioPage(
							this.plugin,
							() => this.openAddWordModal('global'),
							file => this.openAddWordModal('note', file),
							() => this.openAddRegexModal()
						)
					},
					{
						type: 'page',
						name: 'Privacy profiles',
						desc: 'Save and switch between targeted words and sensitive-data rules.',
						displayValue: () => this.plugin.settings.profiles.find(item => item.id === this.plugin.settings.activeProfileId)?.name || 'Custom setup',
						page: () => new ConfitextProfilesPage(this.plugin)
					},
					{
						name: 'Quick privacy presets',
						desc: 'Switch between presentation, personal, shared screen and public workspace settings.',
						render: (setting: Setting) => { setting.addButton(button => button.setButtonText('Choose preset')
							.onClick(() => new QuickPrivacyModal(this.plugin).open())); }
					},
					{
						name: 'Privacy diagnostics',
						desc: 'Inspect protection, masking scope and measured writing effect processing time.',
						render: (setting: Setting) => { setting.addButton(button => button.setButtonText('Inspect')
							.onClick(() => new PrivacyDiagnosticsModal(this.plugin).open())); }
					},
					{
						name: 'Mask trigger rhythm',
						desc: 'Choose whether masking triggers per word, per line, or per paragraph.',
						aliases: ['rhythm', 'word', 'line', 'paragraph', 'trigger'],
						control: { type: 'dropdown', key: 'maskTriggerMode', options: TRIGGER_OPTIONS }
					},
					{
						name: 'Mask newly completed words',
						desc: 'Automatically mask words as soon as a delimiter or Space is typed.',
						control: { type: 'toggle', key: 'maskNewlyCompletedWords' }
					},
					{
						name: 'Reveal selected text',
						desc: 'Temporarily reveal masked words when highlighted.',
						control: { type: 'toggle', key: 'revealSelectedText' }
					},
					{
						name: 'Reveal entire word on selection',
						desc: 'Reveal the whole word when a selection intersects part of it.',
						control: { type: 'toggle', key: 'revealEntireWordOnSelection' }
					},
					{
						name: 'Re-mask after clearing selection',
						desc: 'Play a re-masking transition when a text selection is deselected.',
						aliases: ['selection', 'restore'],
						control: { type: 'toggle', key: 'restoreMaskingAfterSelection' }
					},
					{
						name: 'Reveal word under cursor',
						desc: 'Reveal a masked word while the editing caret is inside it.',
						control: { type: 'toggle', key: 'revealOnCursorInsideWord' }
					},
					{
						name: 'Quick peek on hover',
						desc: 'Temporarily reveal masked words when resting the pointer over them.',
						visible: () => Platform.isDesktop || Platform.isTablet,
						control: { type: 'toggle', key: 'enableHoverReveal' }
					},
					{
						name: 'Hover reveal delay',
						desc: 'Delay in milliseconds before hovered text is revealed.',
						visible: () =>
							(Platform.isDesktop || Platform.isTablet) && this.plugin.settings.enableHoverReveal,
						render: (setting: Setting) => this.renderNumberControl(setting, 'hoverRevealDelayMs', 200, 2000, 100)
					},
					{
						type: 'page',
						name: 'Targeted words',
						desc: 'Manage globally remembered words and active-note frontmatter words.',
						displayValue: () => `${this.plugin.settings.globalMaskedWords.length} global`,
						items: this.buildTargetedWordsPageItems(activeNoteFile, activeNoteWords)
					},
					{
						type: 'page',
						name: 'Sensitive data & custom regex',
						desc: 'Built-in PII/secret detectors and custom regular expressions.',
						displayValue: () =>
							this.plugin.settings.enablePatternMasking
								? `${this.getEnabledPatternCount()} active`
								: 'Off',
						items: this.buildSensitivePatternsPageItems()
					}
				]
			},
			{
				type: 'group',
				heading: 'Appearance, Glyphs & Motion',
				items: [
					{
						name: 'Writing effect',
						desc: 'Animate visible text. Live effects add particles. Installed Hellbone and Blue Soak fonts are used when available.',
						control: { type: 'dropdown', key: 'writingEffect', options: { none: 'None', fire: 'Fire', water: 'Water', 'live-fire': 'Live fire', 'live-water': 'Live water' } }
					},
					{
						name: 'Effect intensity',
						desc: 'Adjust the number and strength of live particles. Rapid typing and battery saving reduce motion automatically.',
						control: { type: 'dropdown', key: 'writingIntensity', options: { subtle: 'Subtle', balanced: 'Balanced', cinematic: 'Cinematic' } }
					},
					{
						name: 'Preview writing effects',
						desc: 'Try effects on a fixed sample without reading your notes.',
						render: (setting: Setting) => {
							setting.addButton(button => button.setButtonText('Open preview').onClick(() => {
								new WritingPreviewModal(this.app, this.plugin.settings.writingEffect, this.plugin.settings.writingIntensity).open();
							}));
						}
					},
					{
						name: 'Completion shimmer',
						desc: 'Highlight a completed word briefly.',
						control: { type: 'toggle', key: 'completionShimmer' }
					},
					{
						name: 'Glyph palette',
						desc: 'Character set used to mask words.',
						aliases: ['matrix', 'runes', 'geometry', 'blocks', 'braille', 'morse', 'custom'],
						control: { type: 'dropdown', key: 'glyphStyle', options: GLYPH_STYLE_OPTIONS }
					},
					{
						name: 'Load custom glyph preset',
						desc: 'Populate the custom glyph box with a starter symbol set.',
						visible: () => this.plugin.settings.glyphStyle === 'custom',
						control: { type: 'dropdown', key: CUSTOM_PRESET_KEY, options: presetOptions }
					},
					{
						name: 'Custom Unicode glyphs',
						desc: 'Supply at least 2 unique non-whitespace Unicode symbols.',
						visible: () => this.plugin.settings.glyphStyle === 'custom',
						control: {
							type: 'textarea',
							key: 'customGlyphs',
							placeholder: 'Paste Unicode symbols...',
							rows: 3,
							validate: validateCustomGlyphString
						}
					},
					{
						name: 'Color theme',
						desc: 'Color palette applied to masked glyphs.',
						aliases: ['color', 'theme', 'style settings', 'accent'],
						control: { type: 'dropdown', key: 'maskColorTheme', options: COLOR_THEME_OPTIONS }
					},
					{
						name: 'Style Settings plugin',
						desc: 'Install the optional Style Settings plugin to customize colors, glow, typography and effect timing.',
						aliases: ['style settings', 'css', 'preset'],
						render: (setting: Setting) => {
							if (!this.isStyleSettingsInstalled()) return;
							setting.setDesc('Customize colors, glow, typography and effect timing in Style Settings.');
							setting.addButton(btn =>
								btn.setButtonText('Open Style Settings').onClick(() => {
									this.openPluginSettingsTab('obsidian-style-settings');
								})
							);
						}
					},
					{
						name: 'Custom accent color',
						desc: 'Hex color used when Color theme is set to Custom.',
						visible: () => this.plugin.settings.maskColorTheme === 'custom',
						control: { type: 'color', key: 'customColor' }
					},
					{
						name: 'Subtle phosphor glow',
						desc: 'Render a soft luminescence around masked characters.',
						visible: () => this.plugin.settings.maskColorTheme !== 'style-settings',
						control: { type: 'toggle', key: 'subtleGlow' }
					},
					{
						name: 'Mask opacity',
						desc: 'Visual opacity of masked glyphs.',
						visible: () => this.plugin.settings.maskColorTheme !== 'style-settings',
						control: {
							type: 'slider',
							key: 'maskOpacity',
							min: 0.4,
							max: 1.0,
							step: 0.05,
							displayFormat: value => `${Math.round(value * 100)}%`
						}
					},
					{
						name: 'Enable scramble animation',
						desc: 'Play a brief glyph-scrambling or glitch animation when a word is masked.',
						control: { type: 'toggle', key: 'enableAnimation' }
					},
					{
						name: 'Animation style',
						desc: 'Choose Matrix scramble, Cyber glitch, or combined Matrix + Glitch effects.',
						aliases: ['glitch', 'matrix', 'effect'],
						visible: () => this.plugin.settings.enableAnimation,
						control: { type: 'dropdown', key: 'animationStyle', options: ANIMATION_STYLE_OPTIONS }
					},
					{
						name: 'Animation speed',
						desc: 'Scramble transition duration.',
						visible: () => this.plugin.settings.enableAnimation,
						control: { type: 'dropdown', key: 'animationSpeed', options: ANIMATION_SPEED_OPTIONS }
					},
					{
						name: 'Respect reduced motion',
						desc: 'Suppress scramble animations when OS reduced motion is active.',
						control: { type: 'toggle', key: 'respectReducedMotion' }
					},
					{
						name: 'Performance & battery mode',
						desc: 'Control animation frame rate and filter intensity.',
						control: { type: 'dropdown', key: 'performanceMode', options: PERFORMANCE_MODE_OPTIONS }
					},
					{
						type: 'page',
						name: 'Preview & Test',
						desc: 'Test glyph rendering and scramble animations with sample text.',
						displayValue: () => this.plugin.settings.glyphStyle,
						page: () => new ConfitextPreviewPage(this.plugin)
					}
				]
			},
			{
				type: 'group',
				heading: 'Automation & Privacy Shield',
				items: [
					{
						name: 'Idle auto-masking timer',
						desc: 'Automatically switch to Masking mode after a period of inactivity.',
						aliases: ['idle', 'timeout', 'inactivity'],
						control: { type: 'toggle', key: 'idleAutoMask' }
					},
					{
						name: 'Idle timeout',
						desc: 'Minutes of inactivity before engaging Masking mode.',
						visible: () => this.plugin.settings.idleAutoMask,
						render: (setting: Setting) => this.renderNumberControl(setting, 'idleTimeoutMinutes', 1, 60, 1)
					},
					{
						name: 'Auto-mask on window blur',
						desc: 'Engage Masking mode when Obsidian loses window focus.',
						visible: () => this.plugin.settings.idleAutoMask,
						control: { type: 'toggle', key: 'autoMaskOnBlur' }
					},
					{
						name: 'Auto-mask on app switch',
						desc: 'Immediately engage Masking mode when switching apps or hiding Obsidian.',
						aliases: ['app switch', 'visibility', 'background', 'snapshot'],
						control: { type: 'toggle', key: 'maskOnAppSwitch' }
					},
					{
						name: 'Mask note Properties',
						desc: 'Conceal native Obsidian frontmatter Properties while masking is active.',
						aliases: ['properties', 'metadata', 'frontmatter'],
						control: { type: 'toggle', key: 'maskProperties' }
					},
					{
						name: 'Protect print & PDF export',
						desc: 'Conceal active note content during print and PDF export while masking is active.',
						aliases: ['print', 'pdf', 'export'],
						control: { type: 'toggle', key: 'protectPrintExport' }
					}
				]
			},
			{
				type: 'group',
				heading: 'Platform & Workspace Rules',
				items: [
					{
						name: 'Hold Esc to peek cleartext',
						desc: 'Hold Escape to temporarily reveal masked text; release to re-mask.',
						aliases: ['escape', 'esc', 'peek'],
						visible: () => Platform.isDesktop || Platform.isTablet,
						control: { type: 'toggle', key: 'holdEscToPeek' }
					},
					{
						name: 'Multi-monitor edge blur',
						desc: 'Engage masking when the pointer leaves the Obsidian window.',
						visible: () => Platform.isDesktop,
						control: { type: 'toggle', key: 'multiMonitorBlur' }
					},
					{
						name: 'Monospace font ligatures',
						desc: 'Enable OpenType ligatures and kerning features on masked glyphs.',
						visible: () => Platform.isDesktop || Platform.isTablet,
						control: { type: 'toggle', key: 'enableFontLigatures' }
					},
					{
						name: 'Hotkeys',
						desc: 'Configure keyboard shortcuts for toggling masking, panic conceal, and peek commands.',
						aliases: ['shortcut', 'keyboard', 'keybinding'],
						visible: () => Platform.isDesktop || Platform.isTablet,
						render: (setting: Setting) => {
							setting.addButton(btn =>
								btn.setButtonText('Configure hotkeys').onClick(() => {
									this.openPluginSettingsTab('hotkeys');
								})
							);
						}
					},
					{
						name: 'Haptic touch feedback',
						desc: 'Trigger subtle vibration feedback on supported Android devices when switching modes.',
						visible: () => Platform.isMobile,
						control: { type: 'toggle', key: 'mobileHapticFeedback' }
					},
					{
						name: 'Battery-saver 30 FPS cap',
						desc: 'Throttle scramble animations to 30 FPS on mobile to reduce battery drain.',
						visible: () => Platform.isMobile,
						control: { type: 'toggle', key: 'batterySaverFps' }
					},
					{
						name: 'Long-press word to peek',
						desc: 'Long-press a masked word on touchscreens to reveal it temporarily.',
						visible: () => Platform.isMobile,
						control: { type: 'toggle', key: 'mobileSwipeGestureReveal' }
					},
					{
						name: 'Show ribbon icon',
						desc: 'Show a quick-toggle icon in the Obsidian ribbon.',
						control: { type: 'toggle', key: 'showRibbonIcon' }
					},
					{
						name: 'Show status bar indicator',
						desc: 'Display the current Confitext mode in the bottom status bar.',
						visible: () => Platform.isDesktop,
						control: { type: 'toggle', key: 'showStatusIndicator' }
					},
					{
						name: 'Show tab header shield button',
						desc: 'Add a quick-toggle button to note tab title bars.',
						visible: () => !Platform.isPhone,
						control: { type: 'toggle', key: 'showTabHeaderAction' }
					},
					{
						name: 'Mask in Reading View',
						desc: 'Apply masking in Reading View (tap or click a masked word to reveal).',
						control: { type: 'toggle', key: 'maskReadingView' }
					},
					{
						name: 'Respect YAML frontmatter exclusion',
						desc: 'Disable masking for notes containing "confitext: false" in frontmatter.',
						control: { type: 'toggle', key: 'respectFrontmatterExclusion' }
					},
					{
						name: 'Mask special characters',
						desc: 'Also mask symbols, punctuation operators, and emojis alongside words.',
						aliases: ['symbols', 'punctuation', 'emoji', 'special'],
						control: { type: 'toggle', key: 'maskSpecialCharacters' }
					},
					{
						name: 'Hide Markdown formatting',
						desc: 'Hide Markdown syntax markers and formatting styles while Confitext is masking; restores when revealed, paused, or disabled.',
						aliases: ['formatting', 'markdown', 'bold', 'headings', 'hide'],
						control: { type: 'toggle', key: 'hideMarkdownFormatting' }
					},
					{
						name: 'Preserve Markdown syntax',
						desc: 'Keep headings (#), list markers (-), blockquotes (>), and checkboxes readable.',
						control: { type: 'toggle', key: 'preserveMarkdownSyntax' }
					},
					{
						name: 'Preserve code blocks',
						desc: 'Do not mask fenced code blocks (```).',
						control: { type: 'toggle', key: 'preserveCodeBlocks' }
					},
					{
						name: 'Preserve inline code',
						desc: 'Do not mask inline code spans (`...`).',
						control: { type: 'toggle', key: 'preserveInlineCode' }
					},
					{
						name: 'Preserve URLs & links',
						desc: 'Keep web URLs and Markdown link targets readable.',
						control: { type: 'toggle', key: 'preserveUrls' }
					},
					{
						type: 'page',
						name: 'Excluded folders',
						desc: 'Vault folders where visual masking is always disabled.',
						displayValue: () => {
							const count = this.plugin.settings.excludedFolders.filter(Boolean).length;
							return count === 0 ? 'None' : `${count} folder${count === 1 ? '' : 's'}`;
						},
						items: [
							{
								type: 'list',
								heading: 'Excluded folders',
								emptyState: 'No folders excluded.',
								addItem: {
									name: 'Add excluded folder',
									action: () => {
										this.plugin.settings.excludedFolders.push('');
										this.update();
									}
								},
								onDelete: (index: number) => {
									this.plugin.settings.excludedFolders.splice(index, 1);
									void this.saveAndDispatchExcludedFolders();
									this.update();
								},
								items: this.plugin.settings.excludedFolders.map((_, index) => ({
									name: `Folder ${index + 1}`,
									control: {
										type: 'folder',
										key: `${FOLDER_KEY_PREFIX}${index}`,
										placeholder: 'Select a folder...'
									}
								}))
							}
						]
					}
				]
			},
			{
				type: 'group',
				heading: 'About & Legal',
				items: [
					{
						name: 'Version & privacy',
						desc: `Version ${this.plugin.manifest.version} — 100% local execution with zero telemetry. Confitext is a visual shoulder-surfing deterrent, not cryptographic encryption for stored notes.`,
						aliases: ['version', 'privacy', 'offline', 'security', 'telemetry']
					},
					{
						name: 'Release notes',
						desc: 'View highlights from the latest Confitext release.',
						aliases: ['whats new', 'changelog'],
						render: (setting: Setting) => {
							setting.addButton(btn =>
								btn.setButtonText("What's New").onClick(() => {
									const internals = this.app as unknown as AppWithInternals;
									internals.setting?.close?.();
									void this.plugin.openWhatsNewView();
								})
							);
						}
					},
					{
						name: 'Documentation',
						desc: 'Read technical guides and configuration references.',
						render: (setting: Setting) => {
							setting.addButton(btn =>
								btn.setButtonText('Docs').onClick(() => {
									this.openExternalUrl('https://dheeraz101.github.io/Confitext/docs.html');
								})
							);
						}
					},
					{
						name: 'Policies',
						desc: 'Review privacy policy and terms of use.',
						render: (setting: Setting) => {
							setting
								.addButton(btn =>
									btn.setButtonText('Privacy').onClick(() => {
										this.openExternalUrl('https://dheeraz101.github.io/Confitext/privacy.html');
									})
								)
								.addButton(btn =>
									btn.setButtonText('Terms').onClick(() => {
										this.openExternalUrl('https://dheeraz101.github.io/Confitext/terms.html');
									})
								);
						}
					},
					{
						name: 'Project',
						desc: 'Visit the website or browse the source code on GitHub.',
						render: (setting: Setting) => {
							setting
								.addButton(btn =>
									btn.setButtonText('Website').onClick(() => {
										this.openExternalUrl('https://dheeraz101.github.io/Confitext/');
									})
								)
								.addButton(btn =>
									btn.setButtonText('GitHub').onClick(() => {
										this.openExternalUrl('https://github.com/dheeraz101/Confitext');
									})
								);
						}
					}
				]
			}
		];
		const groupItems = (index: number): SettingGroupItem[] => {
			const group = definitions[index];
			return 'type' in group && group.type === 'group' ? group.items ?? [] : [];
		};
		const privacyNames = new Set(['Enable Confitext', 'Default mode', 'Masking scope', 'Rule Studio', 'Privacy profiles', 'Quick privacy presets', 'Privacy diagnostics']);
		const writingNames = new Set(['Writing effect', 'Effect intensity', 'Preview writing effects', 'Completion shimmer', 'Glyph palette', 'Color theme', 'Enable scramble animation']);
		const privacy = groupItems(1);
		const appearance = groupItems(2);
		const items: SettingDefinitionItem[] = [
			definitions[0],
			{
				type: 'page', name: 'Privacy', desc: 'Masking, rules and profiles.',
				items: [
					{ type: 'group', items: privacy.filter(item => privacyNames.has(item.name)) },
					{ type: 'page', name: 'Reveal and masking behavior', items: [
						{ type: 'group', items: privacy.filter(item => !privacyNames.has(item.name)) }
					] }
				]
			},
			{
				type: 'page', name: 'Writing', desc: 'Text effects and appearance.',
				items: [
					{ type: 'group', items: appearance.filter(item => writingNames.has(item.name)) },
					{ type: 'page', name: 'Appearance and motion details', items: [
						{ type: 'group', items: appearance.filter(item => !writingNames.has(item.name)) }
					] }
				]
			},
			{
				type: 'page', name: 'Navigation', desc: 'Link transitions.',
				items: [{ type: 'group', items: [{
					name: 'Graph transitions', desc: 'Show a brief graph view when opening supported internal links.',
					control: { type: 'toggle', key: 'graphTransitions' }
				}, {
					name: 'Graph transition preview', desc: 'Preview the transition using example note names.',
					render: (setting: Setting) => { setting.addButton(button => button.setButtonText('Preview')
						.onClick(() => this.plugin.previewGraph(button.buttonEl.ownerDocument))); }
				}] }]
			},
			{
				type: 'page', name: 'Automation', desc: 'Automatic privacy protection.',
				items: [{ type: 'group', items: [...groupItems(3), {
					name: 'Privacy feedback', desc: 'Show a brief notice when masking is activated.',
					control: { type: 'toggle', key: 'privacyFeedback' }
				}] }]
			},
			{
				type: 'page', name: 'Advanced', desc: 'Platform controls and project information.',
				items: [
					{ type: 'group', heading: 'Mobile controls', items: [{
						name: 'Editor toolbar', desc: 'In Obsidian Settings → Interface → Editor toolbar, add Confitext commands for panic conceal, choosing a privacy profile and toggling masking.'
					}] },
					{ type: 'group', heading: 'Platform and rules', items: groupItems(4) },
					{ type: 'group', heading: 'About', items: groupItems(5) }
				]
			}
		];
		this.definitionsCache = { revision: this.plugin.settingsRevision, mode: this.plugin.currentMode, path, metadata, noteWordsKey, items };
		return items;
	}

	private buildTargetedWordsPageItems(
		activeNoteFile: TFile | null,
		activeNoteWords: string[]
	): SettingDefinitionItem[] {
		const globalItems: SettingGroupItem[] = this.plugin.settings.globalMaskedWords.map(word => ({
			name: word
		}));
		const noteItems: SettingGroupItem[] = activeNoteWords.map(word => ({
			name: word
		}));

		return [
			{
				type: 'group',
				heading: 'Targeting options',
				items: [
					{
						name: 'Match case sensitive',
						desc: 'When enabled, targeted words must match exact letter casing.',
						control: { type: 'toggle', key: 'caseSensitiveTargeting' }
					}
				]
			},
			{
				type: 'list',
				heading: 'Global remembered words',
				emptyState: 'No global words added yet. Use + to add one or right-click selected text in a note.',
				search: {
					placeholder: 'Filter global words...',
					match: (def, query) => def.name.toLowerCase().includes(query.trim().toLowerCase())
				},
				addItem: {
					name: 'Add global word',
					action: () => this.openAddWordModal('global')
				},
				extraButtons: [
					eb =>
						eb
							.setIcon('trash')
							.setTooltip('Clear all global words')
							.setDisabled(this.plugin.settings.globalMaskedWords.length === 0)
							.onClick(() => this.confirmClearGlobalWords())
				],
				onDelete: (index: number) => {
					const target = this.plugin.settings.globalMaskedWords[index];
					if (!target) return;
					void (async () => {
						await this.plugin.removeMaskedWordGlobally(target);
						this.refreshUi();
					})();
				},
				items: globalItems
			},
			{
				type: 'group',
				heading: 'Active note words',
				visible: () => !(this.app.workspace.getActiveFile() instanceof TFile),
				items: [
					{
						name: 'No active Markdown note',
						desc: 'Open any Markdown note to inspect and manage its confitext-masked-words frontmatter list.'
					}
				]
			},
			{
				type: 'list',
				heading: activeNoteFile ? `Active note words (${activeNoteFile.basename})` : 'Active note words',
				visible: () => this.app.workspace.getActiveFile() instanceof TFile,
				emptyState: activeNoteFile
					? `No note-specific words in "${activeNoteFile.basename}".`
					: 'No note-specific words.',
				addItem: {
					name: 'Add word to active note',
					action: () => {
						const file = this.app.workspace.getActiveFile();
						if (file instanceof TFile) {
							this.openAddWordModal('note', file);
						}
					}
				},
				onDelete: (index: number) => {
					const file = this.app.workspace.getActiveFile();
					if (!(file instanceof TFile)) return;
					const words = readNoteMaskedWords(this.app, file);
					const target = words[index];
					if (!target) return;
					void (async () => {
						await this.plugin.removeMaskedWordFromNote(file, target);
						this.refreshUi();
					})();
				},
				items: noteItems
			}
		];
	}

	private buildSensitivePatternsPageItems(): SettingDefinitionItem[] {
		const patternItems: SettingGroupItem[] = this.plugin.settings.customPatterns.map(
			(cp: SensitivePatternConfig) => ({
				name: cp.name,
				desc: `/${cp.pattern}/`,
				control: {
					type: 'toggle',
					key: `${PATTERN_KEY_PREFIX}${cp.id}`
				}
			})
		);

		return [
			{
				type: 'group',
				heading: 'Built-in pattern shield',
				items: [
					{
						name: 'Enable sensitive data shield',
						desc: 'Automatically detect and mask credentials, personal identifiers, and tokens.',
						control: { type: 'toggle', key: 'enablePatternMasking' }
					},
					{
						name: 'Email addresses',
						desc: 'Mask addresses like name@domain.com.',
						visible: () => this.plugin.settings.enablePatternMasking,
						control: { type: 'toggle', key: 'maskEmails' }
					},
					{
						name: 'API keys & developer secrets',
						desc: 'Shield OpenAI (sk-...), GitHub (ghp_...), AWS, and Bearer tokens.',
						visible: () => this.plugin.settings.enablePatternMasking,
						control: { type: 'toggle', key: 'maskApiKeys' }
					},
					{
						name: 'Payment card numbers',
						desc: 'Conceal 13–19 digit grouped card numbers.',
						visible: () => this.plugin.settings.enablePatternMasking,
						control: { type: 'toggle', key: 'maskCreditCards' }
					},
					{
						name: 'Phone numbers',
						desc: 'Shield domestic and international phone numbers.',
						visible: () => this.plugin.settings.enablePatternMasking,
						control: { type: 'toggle', key: 'maskPhoneNumbers' }
					},
					{
						name: 'IPv4 network addresses',
						desc: 'Mask internal and external IPv4 addresses.',
						visible: () => this.plugin.settings.enablePatternMasking,
						control: { type: 'toggle', key: 'maskIpAddresses' }
					}
				]
			},
			{
				type: 'list',
				heading: 'Custom regular expressions',
				visible: () => this.plugin.settings.enablePatternMasking,
				emptyState: 'No custom regular expressions defined.',
				addItem: {
					name: 'Add custom pattern',
					action: () => this.openAddRegexModal()
				},
				onDelete: (index: number) => {
					const target = this.plugin.settings.customPatterns[index];
					if (!target) return;
					void this.deleteCustomPattern(target.id);
				},
				items: patternItems
			}
		];
	}

	private attachStatusButtons(setting: Setting, onAfterAction: () => void): void {
		const isMasking = this.plugin.currentMode === 'masking';
		setting
			.addButton(btn =>
				btn
					.setButtonText(isMasking ? 'Reveal all' : 'Mask all')
					.onClick(() => {
						this.plugin.setMode(this.plugin.currentMode === 'masking' ? 'revealed' : 'masking');
						onAfterAction();
					})
			)
			.addButton((btn: ButtonComponent) => {
				btn
					.setButtonText('Panic conceal')
					.setTooltip('Instantly mask all text and clear active selections')
					.setDestructive()
					.onClick(() => {
						const internals = this.app as unknown as AppWithInternals;
						internals.setting?.close?.();
						this.plugin.panicHide();
						onAfterAction();
					});
			});
	}

	private getStatusLabel(): string {
		if (!this.plugin.settings.enabled) return 'Status: Disabled';
		if (this.plugin.currentMode === 'revealed') return 'Status: Revealed';
		if (this.plugin.currentMode === 'paused') return 'Status: Paused';
		return this.plugin.settings.maskingScope === 'targeted-only'
			? 'Status: Protected (Targeted)'
			: 'Status: Protected (Full Veil)';
	}

	private getStatusDesc(): string {
		if (!this.plugin.settings.enabled) return 'Enable Confitext below to activate visual privacy masking.';
		if (this.plugin.currentMode === 'revealed') return 'All text is temporarily revealed.';
		if (this.plugin.currentMode === 'paused') return 'Masking is paused until resumed.';
		return this.plugin.settings.maskingScope === 'targeted-only'
			? `Masking ${this.plugin.settings.globalMaskedWords.length} global words and active sensitive patterns.`
			: 'Continuous visual masking is active across completed words.';
	}

	private getEnabledPatternCount(): number {
		const s = this.plugin.settings;
		const builtIn = [
			s.maskEmails,
			s.maskApiKeys,
			s.maskCreditCards,
			s.maskPhoneNumbers,
			s.maskIpAddresses
		].filter(Boolean).length;
		const custom = s.customPatterns.filter(p => p.enabled).length;
		return builtIn + custom;
	}

	private isStyleSettingsInstalled(): boolean {
		const internals = this.app as unknown as AppWithInternals;
		return Boolean(
			internals.plugins?.enabledPlugins?.has('obsidian-style-settings') ||
				internals.plugins?.plugins?.['obsidian-style-settings']
		);
	}

	private openPluginSettingsTab(tabId: string): void {
		const internals = this.app as unknown as AppWithInternals;
		internals.setting?.open();
		internals.setting?.openTabById(tabId);
	}

	private openExternalUrl(url: string): void {
		this.containerEl.win.open(url, '_blank', 'noopener,noreferrer');
	}

	private openAddWordModal(target: 'global' | 'note', file?: TFile): void {
		const title = target === 'note' && file ? `Add word to "${file.basename}"` : 'Add global remembered word';
		const placeholder =
			target === 'note' && file ? `Word for ${file.basename}...` : 'e.g. client name, project codename...';

		new AddWordModal(this.app, title, placeholder, async word => {
			if (target === 'note' && file) {
				await this.plugin.addMaskedWordToNote(file, word);
			} else {
				await this.plugin.addMaskedWordGlobally(word);
			}
			this.refreshUi();
		}).open();
	}

	private confirmClearGlobalWords(): void {
		new ConfirmActionModal(
			this.app,
			'Clear all global words?',
			`Remove all ${this.plugin.settings.globalMaskedWords.length} globally remembered words from Confitext?`,
			'Clear all',
			async () => {
				await this.plugin.clearGlobalMaskedWords();
				new Notice('Confitext: Cleared all globally remembered words');
				this.refreshUi();
			}
		).open();
	}

	private openAddRegexModal(): void {
		new AddRegexModal(this.app, async (name, pattern) => {
			const newConfig: SensitivePatternConfig = {
				id: `custom_${Date.now()}`,
				name,
				desc: '',
				pattern,
				flags: 'gu',
				enabled: true
			};
			this.plugin.settings.customPatterns.push(newConfig);
			await this.plugin.saveSettings();
			this.plugin.dispatchSettingsToEditors();
			this.refreshUi();
		}).open();
	}

	private async deleteCustomPattern(id: string): Promise<void> {
		this.plugin.settings.customPatterns = this.plugin.settings.customPatterns.filter(p => p.id !== id);
		await this.plugin.saveSettings();
		this.plugin.dispatchSettingsToEditors();
		this.refreshUi();
	}

	private async saveAndDispatchExcludedFolders(): Promise<void> {
		await this.plugin.saveSettings();
		this.plugin.dispatchSettingsToEditors();
	}

	private async applySideEffects(key: string, value: unknown): Promise<void> {
		if (key === 'glyphStyle' || key === 'customGlyphs') {
			clearGlyphCache();
		}

		await this.plugin.saveSettings();

		switch (key) {
			case 'enabled':
				this.plugin.dispatchSettingsToEditors();
				this.plugin.updateStatusBar();
				this.plugin.updateRibbonIcon();
				this.refreshUi();
				break;
			case 'maskingScope':
				this.plugin.dispatchSettingsToEditors();
				this.plugin.updateStatusBar();
				this.plugin.updateRibbonIcon();
				this.refreshUi();
				break;
			case 'glyphStyle':
				this.plugin.applyCssVariables();
				this.plugin.dispatchSettingsToEditors();
				this.refreshUi();
				break;
			case 'maskColorTheme':
				this.plugin.applyCssVariables();
				this.refreshUi();
				break;
			case 'customColor':
			case 'subtleGlow':
			case 'maskOpacity':
			case 'enableFontLigatures':
			case 'batterySaverFps':
			case 'maskProperties':
			case 'protectPrintExport':
				this.plugin.applyCssVariables();
				break;
			case 'performanceMode':
				this.plugin.dispatchSettingsToEditors();
				this.plugin.applyCssVariables();
				break;
			case 'hideMarkdownFormatting':
				this.plugin.applyBodyClasses();
				this.plugin.dispatchSettingsToEditors();
				break;
			case 'enablePatternMasking':
			case 'enableHoverReveal':
			case 'enableAnimation':
			case 'idleAutoMask':
				this.plugin.dispatchSettingsToEditors();
				this.plugin.updateIdleManager();
				this.refreshUi();
				break;
			case 'multiMonitorBlur':
			case 'idleTimeoutMinutes':
			case 'autoMaskOnBlur':
			case 'maskOnAppSwitch':
				this.plugin.updateIdleManager();
				break;
			case 'showRibbonIcon':
				this.plugin.updateRibbonIcon();
				break;
			case 'showStatusIndicator':
				this.plugin.updateStatusBar();
				break;
			case 'showTabHeaderAction':
				if (value) {
					this.plugin.setupAllTabHeaderActions();
				} else {
					this.plugin.removeTabHeaderActions();
				}
				break;
			case 'maskReadingView':
				this.plugin.rerenderPreviewViews();
				break;
			case 'mobileHapticFeedback':
				if (value && Platform.isAndroidApp) {
					this.plugin.triggerHaptic(20);
				}
				break;
			default:
				this.plugin.dispatchSettingsToEditors();
				break;
		}
	}

	private refreshUi(): void {
		this.update();
	}
}
