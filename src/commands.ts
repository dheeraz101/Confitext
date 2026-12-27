/**
 * Confitext - Command Registration
 */

import { Command, Editor, FuzzySuggestModal, MarkdownFileInfo, MarkdownView, Modal, Notice } from 'obsidian';
import type ConfitextPlugin from './main';
import { ConfitextProfile, MaskTriggerMode } from './types';
import { findTargetedTokens, SENSITIVE_PATTERNS, tokenizeWords } from './tokenizer';
import { getNoteMaskedWords } from './rules';

class MaskingExplanationModal extends Modal {
	constructor(app: ConfitextPlugin['app'], private titleText: string, private matchedText: string, private reasons: string[]) {
		super(app);
	}

	onOpen(): void {
		this.contentEl.empty();
		this.setTitle(this.titleText);
		this.contentEl.createEl('p', { text: this.matchedText, cls: 'confitext-control-lab-token' });
		if (this.reasons.length === 0) {
			this.contentEl.createEl('p', { text: 'No active ConfiText rule matches this text.' });
			return;
		}
		this.contentEl.createEl('p', { text: 'Matched by:' });
		const list = this.contentEl.createEl('ul');
		for (const reason of this.reasons) list.createEl('li', { text: reason });
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

function explainSelectedText(plugin: ConfitextPlugin, editor: Editor, view: MarkdownView | MarkdownFileInfo): void {
	const selected = editor.getSelection();
	const cursor = editor.getCursor();
	const offset = editor.posToOffset(cursor);
	const text = editor.getValue();
	const from = selected ? editor.posToOffset(editor.getCursor('from')) : offset;
	const to = selected ? editor.posToOffset(editor.getCursor('to')) : offset;
	const file = view.file;
	const noteWords = file ? getNoteMaskedWords(text) : [];
	const candidates = plugin.settings.maskingScope === 'all-words'
		? tokenizeWords(text, Math.max(0, from - 1), Math.min(text.length, Math.max(to, from + 1)), plugin.settings)
		: findTargetedTokens(text, Math.max(0, from - 1), Math.min(text.length, Math.max(to, from + 1)), plugin.settings, noteWords);
	const match = candidates.find(token => selected ? token.from < to && token.to > from : token.from <= offset && token.to >= offset);
	const matchedText = match?.text || selected || 'No word at cursor';
	const reasons: string[] = [];
	if (match && plugin.settings.maskingScope === 'all-words') reasons.push('Full veil: masking scope is set to all words.');
	if (match && plugin.settings.maskingScope === 'targeted-only') {
		if (plugin.settings.globalMaskedWords.some(word => word.toLocaleLowerCase() === match.text.toLocaleLowerCase())) reasons.push('Global targeted word.');
		if (noteWords.some(word => word.toLocaleLowerCase() === match.text.toLocaleLowerCase())) reasons.push('This note’s confitext-masked-words frontmatter rule.');
		const detectors: Array<[string, RegExp, boolean]> = [
			['Email detector', SENSITIVE_PATTERNS.email, plugin.settings.enablePatternMasking && plugin.settings.maskEmails],
			['API key detector', SENSITIVE_PATTERNS.apiKey, plugin.settings.enablePatternMasking && plugin.settings.maskApiKeys],
			['Payment card detector', SENSITIVE_PATTERNS.creditCard, plugin.settings.enablePatternMasking && plugin.settings.maskCreditCards],
			['Phone detector', SENSITIVE_PATTERNS.phone, plugin.settings.enablePatternMasking && plugin.settings.maskPhoneNumbers],
			['IPv4 detector', SENSITIVE_PATTERNS.ipv4, plugin.settings.enablePatternMasking && plugin.settings.maskIpAddresses]
		];
		for (const [label, regex, enabled] of detectors) {
			regex.lastIndex = 0;
			if (enabled && regex.test(match.text)) reasons.push(`${label} is enabled.`);
		}
		for (const pattern of plugin.settings.customPatterns) {
			if (!plugin.settings.enablePatternMasking || !pattern.enabled) continue;
			try {
				if (new RegExp(pattern.pattern, pattern.flags.replace('g', '')).test(match.text)) reasons.push(`Custom pattern: ${pattern.name}.`);
			} catch {
				/* invalid patterns do not match */
			}
		}
		if (reasons.length === 0) reasons.push('Targeted word or phrase.');
	}
	new MaskingExplanationModal(plugin.app, 'ConfiText rule explanation', matchedText, reasons).open();
}

function getTargetWordFromEditor(editor: Editor): string {
	const selection = editor.getSelection().trim();
	if (selection) return selection;
	const cursor = editor.getCursor();
	const wordRange = editor.wordAt(cursor);
	return wordRange ? editor.getRange(wordRange.from, wordRange.to).trim() : '';
}

interface SettingTabManager {
	open(): void;
	openTabById(tabId: string): void;
}

interface AppWithSetting {
	setting?: SettingTabManager;
}

class PrivacyProfileSuggestModal extends FuzzySuggestModal<ConfitextProfile> {
	constructor(private plugin: ConfitextPlugin) {
		super(plugin.app);
		this.setPlaceholder('Choose a privacy profile');
	}

	getItems(): ConfitextProfile[] {
		return this.plugin.settings.profiles;
	}

	getItemText(profile: ConfitextProfile): string {
		return profile.id === this.plugin.settings.activeProfileId
			? `${profile.name} (active)`
			: profile.name;
	}

	onChooseItem(profile: ConfitextProfile): void {
		void this.plugin.activateProfile(profile.id).then(activated => {
			if (!activated) {
				new Notice('Confitext: That privacy profile is no longer available.');
				return;
			}
			new Notice(`Confitext: Profile set to ${profile.name}`);
		}).catch((error: unknown) => {
			new Notice('Confitext: Failed to activate privacy profile.');
			console.error('Confitext: Failed to activate privacy profile', error);
		});
	}
}

export function registerCommands(plugin: ConfitextPlugin): void {
	const searchTerms: Record<string, string[]> = {
		'toggle-masking': ['privacy', 'hide', 'shield', 'conceal'],
		'reveal-all': ['privacy', 'show', 'unmask'],
		'hide-all': ['privacy', 'shield', 'conceal'],
		'panic-hide': ['emergency', 'privacy', 'shield', 'conceal'],
		'choose-privacy-profile': ['privacy', 'preset', 'profile'],
		'explain-masking-here': ['privacy', 'rule', 'why masked']
	};
	const toolbarIcons: Record<string, string> = {
		'toggle-masking': 'shield', 'panic-hide': 'shield-alert', 'choose-privacy-profile': 'users'
	};
	const addCommand = (command: Command): void => {
		const extended = { ...command, aliases: searchTerms[command.id] ?? [], icon: toolbarIcons[command.id] ?? command.icon };
		plugin.addCommand(extended);
	};

	// 1. Toggle masking
	addCommand({
		id: 'toggle-masking',
		name: 'Toggle masking',
		callback: () => {
			if (plugin.currentMode === 'masking') {
				plugin.setMode('revealed');
				new Notice('Confitext: All text revealed');
			} else {
				plugin.setMode('masking');
				new Notice('Confitext: Masking enabled');
			}
		}
	});

	// 2. Reveal all text
	addCommand({
		id: 'reveal-all',
		name: 'Reveal all text',
		callback: () => {
			plugin.setMode('revealed');
			new Notice('Confitext: All text revealed');
		}
	});

	// 3. Hide all text
	addCommand({
		id: 'hide-all',
		name: 'Hide all text',
		callback: () => {
			plugin.setMode('masking');
			new Notice('Confitext: All text masked');
		}
	});

	// 4. Pause masking
	addCommand({
		id: 'pause-masking',
		name: 'Pause masking',
		callback: () => {
			plugin.setMode('paused');
			new Notice('Confitext: Masking paused');
		}
	});

	// 5. Resume masking
	addCommand({
		id: 'resume-masking',
		name: 'Resume masking',
		callback: () => {
			plugin.setMode('masking');
			new Notice('Confitext: Masking resumed');
		}
	});

	// 6. Toggle animation
	addCommand({
		id: 'toggle-animation',
		name: 'Toggle animation',
		callback: async () => {
			plugin.settings.enableAnimation = !plugin.settings.enableAnimation;
			await plugin.saveSettings();
			plugin.dispatchSettingsToEditors();
			new Notice(
				plugin.settings.enableAnimation
					? 'Confitext: Animation enabled'
					: 'Confitext: Animation disabled'
			);
		}
	});

	// 7. Toggle idle auto-masking
	addCommand({
		id: 'toggle-idle-timer',
		name: 'Toggle idle auto-masking timer',
		callback: async () => {
			plugin.settings.idleAutoMask = !plugin.settings.idleAutoMask;
			await plugin.saveSettings();
			new Notice(
				plugin.settings.idleAutoMask
					? `Confitext: Idle auto-masking enabled (${plugin.settings.idleTimeoutMinutes}m)`
					: 'Confitext: Idle auto-masking disabled'
			);
		}
	});

	// 8. Toggle frontmatter exclusion for active note
	addCommand({
		id: 'toggle-note-exclusion',
		name: 'Toggle frontmatter exclusion for active note',
		checkCallback: (checking: boolean) => {
			const activeFile = plugin.app.workspace.getActiveFile();
			if (!activeFile) return false;
			if (checking) return true;

			void plugin.toggleFileExclusion(activeFile).catch((err: unknown) => {
				new Notice('Confitext: Failed to update note frontmatter');
				console.error('Confitext: Failed to process note frontmatter', err);
			});
			return true;
		}
	});

	// 9. Open settings
	addCommand({
		id: 'open-settings',
		name: 'Open settings',
		callback: () => {
			const extendedApp = plugin.app as unknown as AppWithSetting;
			extendedApp.setting?.open();
			extendedApp.setting?.openTabById(plugin.manifest.id);
		}
	});

	// 10. Panic: Instant hide & mask all text
	addCommand({
		id: 'panic-hide',
		name: 'Panic: Instant hide & mask all text',
		callback: () => {
			plugin.panicHide();
		}
	});

	// 11. Mask selected word/phrase globally
	addCommand({
		id: 'mask-word-globally',
		name: 'Mask selected word or phrase globally',
		editorCallback: async (editor) => {
			const selection = editor.getSelection().trim();
			let targetWord = selection;
			if (!targetWord) {
				const cursor = editor.getCursor();
				const wordRange = editor.wordAt(cursor);
				if (wordRange) {
					targetWord = editor.getRange(wordRange.from, wordRange.to).trim();
				}
			}
			if (targetWord) {
				await plugin.addMaskedWordGlobally(targetWord);
				new Notice(`Confitext: "${targetWord}" will be masked globally across all notes`);
			} else {
				new Notice('Confitext: Please select a word or phrase to mask');
			}
		}
	});

	// 12. Mask selected word/phrase in active note
	addCommand({
		id: 'mask-word-locally',
		name: 'Mask selected word or phrase in active note',
		editorCallback: async (editor, view) => {
			const file = view.file;
			if (!file) {
				new Notice('Confitext: No active note to save masked word into');
				return;
			}
			const selection = editor.getSelection().trim();
			let targetWord = selection;
			if (!targetWord) {
				const cursor = editor.getCursor();
				const wordRange = editor.wordAt(cursor);
				if (wordRange) {
					targetWord = editor.getRange(wordRange.from, wordRange.to).trim();
				}
			}
			if (targetWord) {
				await plugin.addMaskedWordToNote(file, targetWord);
				new Notice(`Confitext: "${targetWord}" will be masked in "${file.basename}"`);
			} else {
				new Notice('Confitext: Please select a word or phrase to mask');
			}
		}
	});

	// 13. Toggle masking scope
	addCommand({
		id: 'toggle-masking-scope',
		name: 'Toggle masking scope (All words ⟷ Targeted words only)',
		callback: async () => {
			plugin.settings.maskingScope =
				plugin.settings.maskingScope === 'targeted-only' ? 'all-words' : 'targeted-only';
			await plugin.saveSettings();
			plugin.dispatchSettingsToEditors();
			plugin.updateStatusBar();
			plugin.updateRibbonIcon();
			new Notice(
				`Confitext: Masking scope set to ${
					plugin.settings.maskingScope === 'targeted-only'
						? 'Targeted Words Only'
						: 'All Words'
				}`
			);
		}
	});

	// 14. Set masking scope to targeted words only
	addCommand({
		id: 'set-scope-targeted',
		name: 'Set masking scope to targeted words only',
		callback: async () => {
			plugin.settings.maskingScope = 'targeted-only';
			await plugin.saveSettings();
			plugin.dispatchSettingsToEditors();
			plugin.updateStatusBar();
			plugin.updateRibbonIcon();
			new Notice('Confitext: Masking scope set to Targeted Words Only');
		}
	});

	// 15. Set masking scope to all words
	addCommand({
		id: 'set-scope-all',
		name: 'Set masking scope to all words',
		callback: async () => {
			plugin.settings.maskingScope = 'all-words';
			await plugin.saveSettings();
			plugin.dispatchSettingsToEditors();
			plugin.updateStatusBar();
			plugin.updateRibbonIcon();
			new Notice('Confitext: Masking scope set to All Words');
		}
	});

	// 16. Clear all global masked words
	addCommand({
		id: 'clear-global-masked-words',
		name: 'Clear all globally masked words',
		callback: async () => {
			await plugin.clearGlobalMaskedWords();
			new Notice('Confitext: Cleared all globally masked words');
		}
	});

	// 17. Open What's New view
	addCommand({
		id: 'open-whats-new',
		name: "What's new (Release Notes)",
		callback: () => {
			void plugin.openWhatsNewView();
		}
	});

	// 18. Reveal or unmask word under cursor
	addCommand({
		id: 'reveal-word-under-cursor',
		name: 'Unmask or reveal word under cursor',
		editorCallback: async (editor: Editor, view: MarkdownView | MarkdownFileInfo) => {
			const targetWord = getTargetWordFromEditor(editor);
			if (!targetWord) {
				new Notice('Confitext: Place the cursor on or select a word to reveal');
				return;
			}

			const lower = targetWord.toLowerCase();
			let removed = false;

			if (plugin.settings.globalMaskedWords.some(w => w.trim().toLowerCase() === lower)) {
				await plugin.removeMaskedWordGlobally(targetWord);
				removed = true;
			}

			const file = view.file;
			if (file) {
				const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter;
				const rawWords: unknown = fm?.['confitext-masked-words'] ?? fm?.['confitext_masked_words'] ?? fm?.['masked-words'];
				let noteWordsList: string[] = [];
				if (Array.isArray(rawWords)) {
					noteWordsList = (rawWords as unknown[]).map(x => String(x).trim().toLowerCase());
				} else if (typeof rawWords === 'string') {
					noteWordsList = rawWords.split(',').map(s => s.trim().toLowerCase());
				}
				if (noteWordsList.includes(lower)) {
					await plugin.removeMaskedWordFromNote(file, targetWord);
					removed = true;
				}
			}

			if (removed) {
				new Notice(`Confitext: Unmasked "${targetWord}"`);
				return;
			}

			// Otherwise select the word at cursor so it reveals cleanly in the editor
			const cursor = editor.getCursor();
			const wordRange = editor.wordAt(cursor);
			if (wordRange) {
				editor.setSelection(wordRange.from, wordRange.to);
			}
		}
	});

	// 19. Toggle Reading View masking
	addCommand({
		id: 'toggle-reading-view-masking',
		name: 'Toggle Reading View masking',
		callback: async () => {
			plugin.settings.maskReadingView = !plugin.settings.maskReadingView;
			await plugin.saveSettings();
			plugin.dispatchSettingsToEditors();
			plugin.rerenderPreviewViews();
			new Notice(
				plugin.settings.maskReadingView
					? 'Confitext: Reading View masking enabled'
					: 'Confitext: Reading View masking disabled'
			);
		}
	});

	// 20. Cycle mask trigger mode (Word -> Line -> Paragraph)
	addCommand({
		id: 'cycle-trigger-mode',
		name: 'Cycle mask trigger mode (Word / Line / Paragraph)',
		callback: async () => {
			const order: readonly MaskTriggerMode[] = ['word', 'line', 'paragraph'];
			const idx = order.indexOf(plugin.settings.maskTriggerMode);
			const nextMode = order[(idx + 1) % order.length];
			plugin.settings.maskTriggerMode = nextMode;
			await plugin.saveSettings();
			plugin.dispatchSettingsToEditors();
			const label = nextMode === 'word' ? 'Per Word' : nextMode === 'line' ? 'Per Line' : 'Per Paragraph';
			new Notice(`Confitext: Trigger mode set to ${label}`);
		}
	});

	// 21. Toggle hiding Markdown formatting while masking
	addCommand({
		id: 'toggle-hide-formatting',
		name: 'Toggle hide Markdown formatting while masking',
		callback: async () => {
			plugin.settings.hideMarkdownFormatting = !plugin.settings.hideMarkdownFormatting;
			await plugin.saveSettings();
			plugin.dispatchSettingsToEditors();
			new Notice(
				plugin.settings.hideMarkdownFormatting
					? 'Confitext: Markdown formatting hidden while masking'
					: 'Confitext: Markdown formatting visible'
			);
		}
	});

	addCommand({
		id: 'cycle-privacy-profile',
		name: 'Cycle privacy profile',
		checkCallback: (checking: boolean) => {
			const profiles = plugin.settings.profiles;
			if (profiles.length === 0) return false;
			if (checking) return true;
			void (async () => {
				const currentIndex = profiles.findIndex(profile => profile.id === plugin.settings.activeProfileId);
				const next = profiles[(currentIndex + 1) % profiles.length];
				await plugin.activateProfile(next.id);
				new Notice(`Confitext: Profile set to ${next.name}`);
			})();
			return true;
		}
	});

	addCommand({
		id: 'choose-privacy-profile',
		name: 'Choose privacy profile',
		callback: () => {
			if (plugin.settings.profiles.length === 0) {
				new Notice('Confitext: Save a privacy profile in Settings before choosing one.');
				return;
			}
			new PrivacyProfileSuggestModal(plugin).open();
		}
	});

	addCommand({
		id: 'explain-masking-here',
		name: 'Explain masking at cursor or selection',
		editorCallback: (editor, view) => explainSelectedText(plugin, editor, view)
	});
}
