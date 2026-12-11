/**
 * Confitext - Command Registration
 */

import { Editor, MarkdownFileInfo, MarkdownView, Notice } from 'obsidian';
import type ConfitextPlugin from './main';
import { MaskTriggerMode } from './types';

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

export function registerCommands(plugin: ConfitextPlugin): void {
	// 1. Toggle masking
	plugin.addCommand({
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
	plugin.addCommand({
		id: 'reveal-all',
		name: 'Reveal all text',
		callback: () => {
			plugin.setMode('revealed');
			new Notice('Confitext: All text revealed');
		}
	});

	// 3. Hide all text
	plugin.addCommand({
		id: 'hide-all',
		name: 'Hide all text',
		callback: () => {
			plugin.setMode('masking');
			new Notice('Confitext: All text masked');
		}
	});

	// 4. Pause masking
	plugin.addCommand({
		id: 'pause-masking',
		name: 'Pause masking',
		callback: () => {
			plugin.setMode('paused');
			new Notice('Confitext: Masking paused');
		}
	});

	// 5. Resume masking
	plugin.addCommand({
		id: 'resume-masking',
		name: 'Resume masking',
		callback: () => {
			plugin.setMode('masking');
			new Notice('Confitext: Masking resumed');
		}
	});

	// 6. Toggle animation
	plugin.addCommand({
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
	plugin.addCommand({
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
	plugin.addCommand({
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
	plugin.addCommand({
		id: 'open-settings',
		name: 'Open settings',
		callback: () => {
			const extendedApp = plugin.app as unknown as AppWithSetting;
			extendedApp.setting?.open();
			extendedApp.setting?.openTabById(plugin.manifest.id);
		}
	});

	// 10. Panic: Instant hide & mask all text
	plugin.addCommand({
		id: 'panic-hide',
		name: 'Panic: Instant hide & mask all text',
		callback: () => {
			plugin.panicHide();
		}
	});

	// 11. Mask selected word/phrase globally
	plugin.addCommand({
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
	plugin.addCommand({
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
	plugin.addCommand({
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
	plugin.addCommand({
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
	plugin.addCommand({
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
	plugin.addCommand({
		id: 'clear-global-masked-words',
		name: 'Clear all globally masked words',
		callback: async () => {
			await plugin.clearGlobalMaskedWords();
			new Notice('Confitext: Cleared all globally masked words');
		}
	});

	// 17. Open What's New view
	plugin.addCommand({
		id: 'open-whats-new',
		name: "What's new (Release Notes)",
		callback: () => {
			void plugin.openWhatsNewView();
		}
	});

	// 18. Reveal or unmask word under cursor
	plugin.addCommand({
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
	plugin.addCommand({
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
	plugin.addCommand({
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
	plugin.addCommand({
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
}
