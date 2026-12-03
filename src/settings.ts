/**
 * Confitext - Native Obsidian Plugin Settings Tab
 * Uses declarative getSettingDefinitions() on Obsidian 1.13+ with a native
 * SettingGroup / Setting.setHeading() fallback for Obsidian 1.7.2–1.12.x.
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
	SettingGroup,
	SettingGroupItem,
	SettingPage,
	TFile,
	requireApiVersion
} from 'obsidian';
import type ConfitextPlugin from './main';
import {
	AnimationSpeed,
	ConfitextMode,
	ConfitextSettings,
	GlyphPaletteName,
	MaskColorTheme,
	MaskTriggerMode,
	MaskingScope,
	PerformanceMode,
	SensitivePatternConfig
} from './types';
import {
	GLYPH_PRESETS,
	clearGlyphCache,
	getScrambleGlyphs,
	getStableGlyphs,
	validateCustomGlyphs
} from './glyphs';
import { DURATION_MAP } from './animation';
import { WhatsNewModal } from './whats-new-view';

const PATTERN_KEY_PREFIX = 'customPatternEnabled:';
const FOLDER_KEY_PREFIX = 'excludedFolder:';
const CUSTOM_PRESET_KEY = 'customGlyphPreset';

interface AppWithInternals {
	setting?: {
		open: () => void;
		openTabById: (id: string) => void;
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
				if (requireApiVersion('1.13.0')) {
					inputSetting.setErrorMessage('Enter a word or phrase to mask.');
				} else {
					new Notice('Confitext: Enter a word or phrase to mask.');
				}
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
				if (requireApiVersion('1.13.0')) {
					inputSetting.setErrorMessage(null);
				}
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
					if (requireApiVersion('1.13.0')) {
						nameSetting.setErrorMessage(null);
					}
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
				if (requireApiVersion('1.13.0')) {
					nameSetting.setErrorMessage('Pattern name is required.');
				} else {
					new Notice('Confitext: Pattern name is required.');
				}
			}

			if (!cleanPattern) {
				valid = false;
				if (requireApiVersion('1.13.0')) {
					regexSetting.setErrorMessage('Regular expression is required.');
				} else {
					new Notice('Confitext: Regular expression is required.');
				}
			} else {
				try {
					new RegExp(cleanPattern);
				} catch {
					valid = false;
					if (requireApiVersion('1.13.0')) {
						regexSetting.setErrorMessage('Invalid regular expression syntax.');
					} else {
						new Notice('Confitext: Invalid regular expression syntax.');
					}
				}
			}

			if (!valid) return;
			await this.onSubmit(cleanName, cleanPattern);
			this.close();
		};

		regexSetting.addText(text => {
			text.setPlaceholder('EMP-\\d{6}').onChange(val => {
				this.patternSource = val;
				if (requireApiVersion('1.13.0')) {
					regexSetting.setErrorMessage(null);
				}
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
			.addButton(btn => {
				btn.setButtonText(this.confirmLabel);
				if (requireApiVersion('1.13.0')) {
					btn.setDestructive();
				} else {
					btn.setWarning();
				}
				btn.onClick(() => {
					void (async () => {
						await this.onConfirm();
						this.close();
					})();
				});
			})
			.addButton(btn => btn.setButtonText('Cancel').onClick(() => this.close()));
	}

	onClose(): void {
		this.contentEl.empty();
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
	private revealToggleBtn: ExtraButtonComponent | null = null;

	constructor(private plugin: ConfitextPlugin) {
		super();
		this.title = 'Preview & Test';
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName('Sample phrase')
			.setDesc('Type sample text and trigger a scramble animation or toggle preview reveal.')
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
		this.renderOutput();
	}

	hide(): void {
		if (this.animRaf !== null) {
			this.containerEl.win.cancelAnimationFrame(this.animRaf);
			this.animRaf = null;
		}
		this.outputEl = null;
		this.revealToggleBtn = null;
	}

	private syncRevealButton(): void {
		if (!this.revealToggleBtn) return;
		this.revealToggleBtn.setIcon(this.revealed ? 'lock' : 'eye');
		this.revealToggleBtn.setTooltip(this.revealed ? 'Mask preview' : 'Reveal preview');
	}

	private renderOutput(
		stage: 'stable' | 'scramble' | 'settling' = 'stable',
		progress = 1.0,
		frameSeed = 0
	): void {
		if (!this.outputEl) return;
		this.outputEl.empty();

		if (this.revealed) {
			this.outputEl.createSpan({ text: this.sampleText });
			return;
		}

		const parts = this.sampleText.split(/(\s+|[.,!?;:"“”()[\]{}]+)/u);
		for (const part of parts) {
			if (!part) continue;
			if (/^(\s+|[.,!?;:"“”()[\]{}]+)$/u.test(part)) {
				this.outputEl.createSpan({ text: part });
				continue;
			}
			const stable = getStableGlyphs(
				part,
				this.plugin.settings.glyphStyle,
				this.plugin.settings.customGlyphs
			);
			const glyphs =
				stage === 'stable'
					? stable
					: getScrambleGlyphs(
							part,
							stable,
							progress,
							frameSeed,
							this.plugin.settings.glyphStyle,
							this.plugin.settings.customGlyphs
						);
			const stageCls = stage !== 'stable' ? ` confitext-${stage}` : '';
			this.outputEl.createSpan({
				cls: `confitext-glyph${stageCls}`,
				text: glyphs
			});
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

		const duration = DURATION_MAP[this.plugin.settings.animationSpeed] || 280;
		const startTime = win.performance.now();

		const step = () => {
			const elapsed = win.performance.now() - startTime;
			const progress = Math.min(1.0, elapsed / duration);
			const frameSeed = Math.floor(elapsed / 30);
			const stage = progress < 0.55 ? 'scramble' : progress < 1.0 ? 'settling' : 'stable';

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

	constructor(app: App, plugin: ConfitextPlugin) {
		super(app, plugin);
		this.plugin = plugin;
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
				this.refreshDomStateSafe();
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
		const activeNoteWords = readNoteMaskedWords(this.app, activeNoteFile);
		const presetOptions = buildPresetOptions();

		return [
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
						control: {
							type: 'slider',
							key: 'hoverRevealDelayMs',
							min: 200,
							max: 2000,
							step: 100,
							displayFormat: value => `${value} ms`
						}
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
						desc: 'Customize glyph colors, veil blur, typography, and presets in Style Settings.',
						aliases: ['style settings', 'css', 'preset'],
						visible: () => this.isStyleSettingsInstalled(),
						render: (setting: Setting) => {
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
						desc: 'Play a brief glyph-scrambling animation when a word is masked.',
						control: { type: 'toggle', key: 'enableAnimation' }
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
						control: {
							type: 'slider',
							key: 'idleTimeoutMinutes',
							min: 1,
							max: 60,
							step: 1,
							displayFormat: value => `${value} min`
						}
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
									new WhatsNewModal(this.app, this.plugin).open();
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
	}

	/**
	 * Native fallback renderer for Obsidian 1.7.2–1.12.x (unused on 1.13.0+ when
	 * getSettingDefinitions returns items).
	 */
	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		const addTo = (heading: string) => this.createSectionAdder(containerEl, heading);

		// 1. Status & Quick Actions
		const statusGroup = addTo('Status & Quick Actions');
		statusGroup(setting => {
			setting.setName(this.getStatusLabel()).setDesc(this.getStatusDesc());
			this.attachStatusButtons(setting, () => this.refreshFallback());
		});

		// 2. Core Protection & Behavior
		const coreGroup = addTo('Core Protection & Behavior');
		this.addToggle(coreGroup, 'Enable Confitext', 'Master switch for real-time visual privacy masking.', 'enabled');
		this.addDropdown(coreGroup, 'Default mode', 'Mode engaged on startup when session restore is off.', 'defaultMode', MODE_OPTIONS);
		this.addToggle(coreGroup, 'Restore last mode on startup', 'Resume your previous mode across restarts.', 'restoreStateOnStartup');
		this.addDropdown(coreGroup, 'Masking scope', 'Mask all completed words or targeted terms only.', 'maskingScope', SCOPE_OPTIONS);
		this.addDropdown(coreGroup, 'Mask trigger rhythm', 'When masking triggers while typing.', 'maskTriggerMode', TRIGGER_OPTIONS);
		this.addToggle(coreGroup, 'Mask newly completed words', 'Automatically mask words after Space or punctuation.', 'maskNewlyCompletedWords');
		this.addToggle(coreGroup, 'Reveal selected text', 'Temporarily reveal masked words when highlighted.', 'revealSelectedText');
		this.addToggle(coreGroup, 'Reveal entire word on selection', 'Reveal the whole word when selection intersects it.', 'revealEntireWordOnSelection');
		this.addToggle(coreGroup, 'Re-mask after clearing selection', 'Play a re-masking transition on deselection.', 'restoreMaskingAfterSelection');
		this.addToggle(coreGroup, 'Reveal word under cursor', 'Reveal a masked word while the caret is inside it.', 'revealOnCursorInsideWord');
		if (Platform.isDesktop || Platform.isTablet) {
			this.addToggle(coreGroup, 'Quick peek on hover', 'Reveal masked words when resting the pointer over them.', 'enableHoverReveal');
			if (this.plugin.settings.enableHoverReveal) {
				this.addSlider(coreGroup, 'Hover reveal delay (ms)', 'Delay before hovered text reveals.', 'hoverRevealDelayMs', 200, 2000, 100);
			}
		}

		// 3. Targeted Words
		const wordsGroup = addTo('Targeted Words');
		this.addToggle(wordsGroup, 'Match case sensitive', 'Require exact letter casing for targeted words.', 'caseSensitiveTargeting');
		wordsGroup(setting => {
			setting
				.setName('Global remembered words')
				.setDesc(`${this.plugin.settings.globalMaskedWords.length} terms remembered across all notes.`)
				.addButton(btn =>
					btn.setButtonText('Add word').onClick(() => {
						this.openAddWordModal('global');
					})
				)
				.addButton(btn =>
					btn
						.setButtonText('Clear all')
						.setDisabled(this.plugin.settings.globalMaskedWords.length === 0)
						.onClick(() => this.confirmClearGlobalWords())
				);
		});
		for (const word of this.plugin.settings.globalMaskedWords) {
			wordsGroup(setting => {
				setting.setName(word).addExtraButton(eb =>
					eb
						.setIcon('trash')
						.setTooltip(`Remove "${word}"`)
						.onClick(() => {
							void (async () => {
								await this.plugin.removeMaskedWordGlobally(word);
								this.refreshFallback();
							})();
						})
				);
			});
		}

		// 4. Sensitive Data & Custom Regex
		const shieldGroup = addTo('Sensitive Data & Custom Regex');
		this.addToggle(shieldGroup, 'Enable sensitive data shield', 'Automatically detect and mask PII and secrets.', 'enablePatternMasking');
		if (this.plugin.settings.enablePatternMasking) {
			this.addToggle(shieldGroup, 'Email addresses', 'Mask addresses like name@domain.com.', 'maskEmails');
			this.addToggle(shieldGroup, 'API keys & developer secrets', 'Shield OpenAI, GitHub, AWS, and Bearer tokens.', 'maskApiKeys');
			this.addToggle(shieldGroup, 'Payment card numbers', 'Conceal 13–19 digit grouped card numbers.', 'maskCreditCards');
			this.addToggle(shieldGroup, 'Phone numbers', 'Shield domestic and international phone numbers.', 'maskPhoneNumbers');
			this.addToggle(shieldGroup, 'IPv4 network addresses', 'Mask internal and external IPv4 addresses.', 'maskIpAddresses');
			shieldGroup(setting => {
				setting
					.setName('Custom regular expressions')
					.setDesc('Manage custom regex rules.')
					.addButton(btn => btn.setButtonText('Add pattern').onClick(() => this.openAddRegexModal()));
			});
			for (const cp of this.plugin.settings.customPatterns) {
				shieldGroup(setting => {
					setting
						.setName(cp.name)
						.setDesc(`/${cp.pattern}/`)
						.addToggle(toggle =>
							toggle.setValue(cp.enabled).onChange(val => {
								void this.setControlValue(`${PATTERN_KEY_PREFIX}${cp.id}`, val);
							})
						)
						.addExtraButton(eb =>
							eb
								.setIcon('trash')
								.setTooltip(`Delete ${cp.name}`)
								.onClick(() => {
									void this.deleteCustomPattern(cp.id);
								})
						);
				});
			}
		}

		// 5. Appearance, Glyphs & Motion
		const appearanceGroup = addTo('Appearance, Glyphs & Motion');
		this.addDropdown(appearanceGroup, 'Glyph palette', 'Character set used to mask words.', 'glyphStyle', GLYPH_STYLE_OPTIONS);
		if (this.plugin.settings.glyphStyle === 'custom') {
			this.addDropdown(appearanceGroup, 'Load custom glyph preset', 'Populate the custom glyph field from a preset.', CUSTOM_PRESET_KEY, buildPresetOptions());
			appearanceGroup(setting => {
				setting
					.setName('Custom Unicode glyphs')
					.setDesc('Supply at least 2 unique non-whitespace Unicode symbols.')
					.addTextArea(text => {
						text
							.setPlaceholder('Paste Unicode symbols...')
							.setValue(this.plugin.settings.customGlyphs)
							.onChange(val => {
								void this.setControlValue('customGlyphs', val);
							});
						text.inputEl.rows = 3;
					});
			});
		}
		this.addDropdown(appearanceGroup, 'Color theme', 'Color palette applied to masked glyphs.', 'maskColorTheme', COLOR_THEME_OPTIONS);
		if (this.isStyleSettingsInstalled()) {
			appearanceGroup(setting => {
				setting
					.setName('Style Settings plugin')
					.setDesc('Customize Confitext colors, blur, typography, and presets in Style Settings.')
					.addButton(btn =>
						btn.setButtonText('Open Style Settings').onClick(() => {
							this.openPluginSettingsTab('obsidian-style-settings');
						})
					);
			});
		}
		if (this.plugin.settings.maskColorTheme === 'custom') {
			appearanceGroup(setting => {
				setting
					.setName('Custom accent color')
					.setDesc('Hex color used for masking.')
					.addColorPicker(cp =>
						cp.setValue(this.plugin.settings.customColor).onChange(val => {
							void this.setControlValue('customColor', val);
						})
					);
			});
		}
		if (this.plugin.settings.maskColorTheme !== 'style-settings') {
			this.addToggle(appearanceGroup, 'Subtle phosphor glow', 'Render soft luminescence around masked glyphs.', 'subtleGlow');
			this.addSlider(appearanceGroup, 'Mask opacity', 'Visual opacity of masked glyphs.', 'maskOpacity', 0.4, 1.0, 0.05);
		}
		this.addToggle(appearanceGroup, 'Enable scramble animation', 'Play a brief scramble animation on mask.', 'enableAnimation');
		if (this.plugin.settings.enableAnimation) {
			this.addDropdown(appearanceGroup, 'Animation speed', 'Scramble transition duration.', 'animationSpeed', ANIMATION_SPEED_OPTIONS);
		}
		this.addToggle(appearanceGroup, 'Respect reduced motion', 'Suppress animations when OS reduced motion is active.', 'respectReducedMotion');
		this.addDropdown(appearanceGroup, 'Performance & battery mode', 'Control animation frame rate and filter intensity.', 'performanceMode', PERFORMANCE_MODE_OPTIONS);

		// 6. Automation & Privacy Shield
		const autoGroup = addTo('Automation & Privacy Shield');
		this.addToggle(autoGroup, 'Idle auto-masking timer', 'Automatically engage Masking mode when idle.', 'idleAutoMask');
		if (this.plugin.settings.idleAutoMask) {
			this.addSlider(autoGroup, 'Idle timeout (minutes)', 'Minutes of inactivity before masking.', 'idleTimeoutMinutes', 1, 60, 1);
			this.addToggle(autoGroup, 'Auto-mask on window blur', 'Mask when Obsidian loses window focus.', 'autoMaskOnBlur');
		}
		this.addToggle(autoGroup, 'Auto-mask on app switch', 'Mask immediately when switching apps or hiding Obsidian.', 'maskOnAppSwitch');
		this.addToggle(autoGroup, 'Mask note Properties', 'Conceal native Obsidian frontmatter Properties while masking.', 'maskProperties');
		this.addToggle(autoGroup, 'Protect print & PDF export', 'Conceal active note content during print and PDF export.', 'protectPrintExport');

		// 7. Platform & Workspace Rules
		const rulesGroup = addTo('Platform & Workspace Rules');
		if (Platform.isDesktop || Platform.isTablet) {
			this.addToggle(rulesGroup, 'Hold Esc to peek cleartext', 'Hold Escape to peek; release to re-mask.', 'holdEscToPeek');
			if (Platform.isDesktop) {
				this.addToggle(rulesGroup, 'Multi-monitor edge blur', 'Mask when pointer leaves the Obsidian window.', 'multiMonitorBlur');
			}
			this.addToggle(rulesGroup, 'Monospace font ligatures', 'Enable OpenType ligatures on masked glyphs.', 'enableFontLigatures');
		}
		if (Platform.isMobile) {
			this.addToggle(rulesGroup, 'Haptic touch feedback', 'Subtle vibration feedback on supported Android devices.', 'mobileHapticFeedback');
			this.addToggle(rulesGroup, 'Battery-saver 30 FPS cap', 'Throttle animations to 30 FPS on mobile.', 'batterySaverFps');
			this.addToggle(rulesGroup, 'Long-press word to peek', 'Long-press masked words on touchscreens to reveal.', 'mobileSwipeGestureReveal');
		}
		this.addToggle(rulesGroup, 'Show ribbon icon', 'Quick-toggle icon in the Obsidian ribbon.', 'showRibbonIcon');
		if (Platform.isDesktop) {
			this.addToggle(rulesGroup, 'Show status bar indicator', 'Display mode in the bottom status bar.', 'showStatusIndicator');
		}
		if (!Platform.isPhone) {
			this.addToggle(rulesGroup, 'Show tab header shield button', 'Quick-toggle shield button in note tab headers.', 'showTabHeaderAction');
		}
		this.addToggle(rulesGroup, 'Mask in Reading View', 'Apply masking in Reading View.', 'maskReadingView');
		this.addToggle(rulesGroup, 'Respect YAML frontmatter exclusion', 'Disable masking when frontmatter sets confitext: false.', 'respectFrontmatterExclusion');
		this.addToggle(rulesGroup, 'Preserve Markdown syntax', 'Keep headings, lists, blockquotes, and checkboxes readable.', 'preserveMarkdownSyntax');
		this.addToggle(rulesGroup, 'Preserve code blocks', 'Do not mask fenced code blocks.', 'preserveCodeBlocks');
		this.addToggle(rulesGroup, 'Preserve inline code', 'Do not mask inline code spans.', 'preserveInlineCode');
		this.addToggle(rulesGroup, 'Preserve URLs & links', 'Keep URLs and link targets readable.', 'preserveUrls');
		rulesGroup(setting => {
			setting
				.setName('Excluded folder paths')
				.setDesc('Folders where masking is always disabled (one path per line).')
				.addTextArea(text => {
					text
						.setPlaceholder('Public\nShared/Team')
						.setValue(this.plugin.settings.excludedFolders.join('\n'))
						.onChange(val => {
							this.plugin.settings.excludedFolders = val
								.split('\n')
								.map(line => line.trim())
								.filter(Boolean);
							void this.saveAndDispatchExcludedFolders();
						});
					text.inputEl.rows = 4;
				});
		});

		// 8. About & Legal
		const aboutGroup = addTo('About & Legal');
		aboutGroup(setting => {
			setting
				.setName('Version & privacy')
				.setDesc(
					`Version ${this.plugin.manifest.version} — 100% local execution with zero telemetry. Visual shoulder-surfing deterrence, not cryptographic encryption.`
				);
		});
		aboutGroup(setting => {
			setting
				.setName('Release notes')
				.setDesc('View highlights from the latest release.')
				.addButton(btn =>
					btn.setButtonText("What's New").onClick(() => {
						new WhatsNewModal(this.app, this.plugin).open();
					})
				);
		});
		aboutGroup(setting => {
			setting
				.setName('Documentation')
				.setDesc('Read technical guides and configuration references.')
				.addButton(btn =>
					btn.setButtonText('Docs').onClick(() => {
						this.openExternalUrl('https://dheeraz101.github.io/Confitext/docs.html');
					})
				);
		});
		aboutGroup(setting => {
			setting
				.setName('Policies')
				.setDesc('Review privacy policy and terms of use.')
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
		});
		aboutGroup(setting => {
			setting
				.setName('Project')
				.setDesc('Visit the website or browse the source code on GitHub.')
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
		});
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

	private createSectionAdder(containerEl: HTMLElement, heading: string): (cb: (setting: Setting) => void) => void {
		if (requireApiVersion('1.11.0')) {
			const group = new SettingGroup(containerEl).setHeading(heading);
			return cb => {
				group.addSetting(cb);
			};
		}
		new Setting(containerEl).setName(heading).setHeading();
		return cb => {
			cb(new Setting(containerEl));
		};
	}

	private addToggle(
		add: (cb: (setting: Setting) => void) => void,
		name: string,
		desc: string,
		key: keyof ConfitextSettings
	): void {
		add(setting => {
			setting
				.setName(name)
				.setDesc(desc)
				.addToggle(toggle =>
					toggle.setValue(Boolean(this.getControlValue(String(key)))).onChange(val => {
						void this.setControlValue(String(key), val);
					})
				);
		});
	}

	private addDropdown(
		add: (cb: (setting: Setting) => void) => void,
		name: string,
		desc: string,
		key: string,
		options: Record<string, string>
	): void {
		add(setting => {
			setting
				.setName(name)
				.setDesc(desc)
				.addDropdown(drop =>
					drop
						.addOptions(options)
						.setValue(String(this.getControlValue(key) ?? ''))
						.onChange(val => {
							void this.setControlValue(key, val);
						})
				);
		});
	}

	private addSlider(
		add: (cb: (setting: Setting) => void) => void,
		name: string,
		desc: string,
		key: keyof ConfitextSettings,
		min: number,
		max: number,
		step: number
	): void {
		add(setting => {
			setting
				.setName(name)
				.setDesc(desc)
				.addSlider(slider =>
					slider
						.setLimits(min, max, step)
						.setValue(Number(this.getControlValue(String(key))))
						.setDynamicTooltip()
						.onChange(val => {
							void this.setControlValue(String(key), val);
						})
				);
		});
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
				btn.setButtonText('Panic conceal').setTooltip('Instantly mask all text and clear active selections');
				if (requireApiVersion('1.13.0')) {
					btn.setDestructive();
				} else {
					btn.setWarning();
				}
				btn.onClick(() => {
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

	private refreshDomStateSafe(): void {
		if (typeof (this as unknown as { refreshDomState?: () => void }).refreshDomState === 'function') {
			this.refreshDomState();
		}
	}

	private refreshUi(): void {
		if (requireApiVersion('1.13.0') && typeof this.update === 'function') {
			this.update();
		} else {
			this.refreshFallback();
		}
	}

	private refreshFallback(): void {
		const scrollParent = (this.containerEl.closest('.vertical-tab-content') as HTMLElement) || this.containerEl;
		const prevScroll = scrollParent ? scrollParent.scrollTop : 0;
		this.display();
		if (scrollParent) {
			this.containerEl.win.requestAnimationFrame(() => {
				scrollParent.scrollTop = prevScroll;
			});
		}
	}
}
