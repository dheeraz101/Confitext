/**
 * Confitext - Main Plugin Entrypoint
 */

import { Plugin, WorkspaceLeaf, MarkdownView, TFile, TFolder, Notice, View, Platform, Menu, setIcon } from 'obsidian';
import { EditorView } from '@codemirror/view';
import { ConfitextMode, ConfitextSettings, DEFAULT_SETTINGS, MaskTriggerMode } from './types';
import { ConfitextSettingTab } from './settings';
import { registerCommands } from './commands';
import { createConfitextExtension, getMountedEditorViews } from './editor-extension';
import {
	setModeEffect,
	setSettingsEffect,
	setFilePathEffect,
	confitextStateField,
	setInitialStateProvider
} from './state';
import { clearGlyphCache } from './glyphs';
import { clearRulesCache } from './rules';
import { clearTokenizerCache } from './tokenizer';
import { IdleManager } from './idle';
import { createPreviewMaskProcessor } from './preview';
import { WhatsNewModal } from './whats-new-view';

interface EditorWithCm {
	cm?: EditorView;
}

interface MarkdownPreviewWithRerender {
	rerender?(full?: boolean): void;
}

const DEAD_SETTING_KEYS = [
	'startAutomatically',
	'animationIntensity',
	'desktopQuickRevealHotkeyHint'
] as const;

const STATUS_CLASSES = [
	'confitext-status-off',
	'confitext-status-targeted',
	'confitext-status-masking',
	'confitext-status-revealed',
	'confitext-status-paused'
] as const;

const FRONTMATTER_FALSE_VALUES = new Set(['false', 'off', '0', 'no', 'disabled', 'none']);

function sanitizeLoadedSettings(raw: Record<string, unknown> | null): {
	settings: ConfitextSettings;
	hadDeadKeys: boolean;
} {
	if (!raw || typeof raw !== 'object') {
		return { settings: { ...DEFAULT_SETTINGS }, hadDeadKeys: false };
	}
	const copy: Record<string, unknown> = { ...raw };
	let hadDeadKeys = false;
	for (const deadKey of DEAD_SETTING_KEYS) {
		if (deadKey in copy) {
			delete copy[deadKey];
			hadDeadKeys = true;
		}
	}
	return {
		settings: Object.assign({}, DEFAULT_SETTINGS, copy as Partial<ConfitextSettings>),
		hadDeadKeys
	};
}

function getMajorMinor(version: string): string {
	const parts = version.split('.');
	return parts.length >= 2 ? `${parts[0]}.${parts[1]}` : version;
}

function isFrontmatterDisabledValue(val: unknown): boolean {
	if (val === false || val === 0) return true;
	if (typeof val === 'string') {
		return FRONTMATTER_FALSE_VALUES.has(val.trim().toLowerCase());
	}
	return false;
}

export default class ConfitextPlugin extends Plugin {
	settings: ConfitextSettings = DEFAULT_SETTINGS;
	currentMode: ConfitextMode = 'masking';
	statusBarItemEl: HTMLElement | null = null;
	ribbonIconEl: HTMLElement | null = null;
	idleManager: IdleManager | null = null;
	private viewsWithAction = new WeakSet<View>();
	private isEscPeeking = false;
	private popoutWindows = new Set<Window>();
	private escCleanupByWindow = new Map<Window, () => void>();
	private lastLoadedHadDeadKeys = false;

	async onload(): Promise<void> {
		// 0. Synchronous instant startup: read fast vault-unique cache to eliminate startup plain-text exposure
		let fastSettings: ConfitextSettings = { ...DEFAULT_SETTINGS };
		try {
			const vaultApp = this.app as unknown as {
				loadLocalStorage?: (key: string) => string | null;
			};
			const cached = typeof vaultApp.loadLocalStorage === 'function'
				? vaultApp.loadLocalStorage('confitext-cached-settings')
				: null;
			if (cached) {
				const parsed = JSON.parse(cached) as Record<string, unknown>;
				fastSettings = sanitizeLoadedSettings(parsed).settings;
			}
		} catch {
			fastSettings = { ...DEFAULT_SETTINGS };
		}
		this.settings = fastSettings;

		let hasCachedMode = false;
		let cachedMode: ConfitextMode = fastSettings.defaultMode || 'masking';
		try {
			const vaultApp = this.app as unknown as {
				loadLocalStorage?: (key: string) => string | null;
			};
			const m = typeof vaultApp.loadLocalStorage === 'function'
				? (vaultApp.loadLocalStorage('confitext-cached-mode') as ConfitextMode | null)
				: null;
			if (m && (m === 'masking' || m === 'revealed' || m === 'paused')) {
				cachedMode = m;
				hasCachedMode = true;
			}
		} catch {
			/* ignore mode cache read error */
		}
		this.currentMode = cachedMode;

		// Initialize StateField initial state provider SYNCHRONOUSLY before registering extensions
		setInitialStateProvider(() => ({
			mode: this.currentMode,
			settings: this.settings,
			filePath: this.app.workspace.getActiveFile()?.path || ''
		}));

		// 1. Register CodeMirror 6 Editor Extension SYNCHRONOUSLY (Live Preview, Source, Canvas, Embeds, Tables)
		this.registerEditorExtension(createConfitextExtension());

		// 2. Register Reading View Markdown Post-Processor SYNCHRONOUSLY (Preview Mode)
		this.registerMarkdownPostProcessor(createPreviewMaskProcessor(this));

		// Immediate pre-render visual privacy styling & cold-boot veil
		this.applyBodyClasses();
		this.applyCssVariables();
		if (this.currentMode === 'masking' && this.settings.enabled && typeof document !== 'undefined' && document.body) {
			document.body.classList.add('confitext-veil');
			// Failsafe timeout to ensure veil lifts even if no editor mounts
			const veilTimeoutMs = Platform.isMobile ? 1800 : 1000;
			const win = document.defaultView || (typeof window !== 'undefined' ? window : null);
			win?.setTimeout(() => {
				if (typeof document !== 'undefined' && document.body) {
					document.body.classList.remove('confitext-veil');
				}
			}, veilTimeoutMs);
		}

		// Immediate dispatch to any views already mounted during cold boot
		this.dispatchModeToEditors();
		this.dispatchSettingsToEditors();
		this.dispatchFilePathToEditors();
		this.rerenderPreviewViews();

		// Asynchronously load saved settings from Obsidian vault data.json
		const hasStoredData = await this.loadSettings();
		const isFirstLaunch = !hasStoredData && !this.settings.confitextMaskInit;
		let shouldShowWhatsNewOnReady = false;
		let needsInitSave = isFirstLaunch || !this.settings.confitextMaskInit || this.lastLoadedHadDeadKeys;

		if (isFirstLaunch) {
			this.settings.lastSeenVersion = this.manifest.version;
			this.runInitialMask();
			const noticeFragment = createFragment(frag => {
				frag.createSpan({
					text: 'Confitext is active — tap or click a masked word to peek, or use the ribbon/command to toggle. '
				});
				const settingsBtn = frag.createEl('button', {
					text: 'Open Settings',
					cls: 'mod-cta'
				});
				settingsBtn.addEventListener('click', () => {
					const settingApi = (this.app as unknown as {
						setting?: { open: () => void; openTabById: (id: string) => void };
					}).setting;
					settingApi?.open();
					settingApi?.openTabById(this.manifest.id);
				});
			});
			new Notice(noticeFragment, 8000);
		} else {
			if (this.settings.restoreStateOnStartup && hasCachedMode) {
				this.currentMode = cachedMode;
			} else {
				this.currentMode = this.settings.defaultMode;
			}

			const prevVersion = this.settings.lastSeenVersion;
			if (!prevVersion) {
				this.settings.lastSeenVersion = this.manifest.version;
				needsInitSave = true;
			} else if (getMajorMinor(prevVersion) !== getMajorMinor(this.manifest.version)) {
				this.settings.lastSeenVersion = this.manifest.version;
				needsInitSave = true;
				shouldShowWhatsNewOnReady = true;
			}
		}

		if (needsInitSave) {
			this.settings.confitextMaskInit = true;
			await this.saveData(this.settings);
		}
		this.cacheSettingsSynchronously();
		this.applyBodyClasses();
		this.applyCssVariables();
		this.dispatchModeToEditors();
		this.dispatchSettingsToEditors();
		this.dispatchFilePathToEditors();
		this.rerenderPreviewViews();

		// 3. Register Commands
		registerCommands(this);

		// 4. Register Settings Tab
		this.addSettingTab(new ConfitextSettingTab(this.app, this));

		// 5. Setup Visual Status & Ribbon Indicators
		this.updateRibbonIcon();
		this.updateStatusBar();
		this.applyCssVariables();

		// 6. Setup Idle & Window Blur Auto-Masking Manager
		this.idleManager = new IdleManager(
			() => this.settings,
			() => {
				if (this.currentMode !== 'masking' && this.settings.enabled) {
					this.setMode('masking');
				}
			},
			() => {
				if (this.currentMode !== 'masking' && this.settings.enabled) {
					this.setMode('masking');
				}
			}
		);
		this.updateIdleManager();

		// 7. Register Desktop / Hardware Keyboard "Hold Esc to Peek" Key Handler
		this.registerEscPeekHandler();

		// Listen to workspace layout changes to instantly decorate mounted leaves
		this.registerEvent(
			this.app.workspace.on('layout-change', () => {
				this.dispatchModeToEditors();
				this.dispatchSettingsToEditors();
				this.dispatchFilePathToEditors();
				this.rerenderPreviewViews();
			})
		);

		// Update CSS variables when user toggles light/dark theme
		this.registerEvent(
			this.app.workspace.on('css-change', () => {
				this.applyCssVariables();
			})
		);

		// Track active file path changes across editor views for folder exclusion rules
		this.registerEvent(
			this.app.workspace.on('file-open', () => {
				this.dispatchFilePathToEditors();
			})
		);

		// Setup tab header action and file path synchronization
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', leaf => {
				if (leaf?.view instanceof MarkdownView) {
					this.setupTabHeaderAction(leaf.view);
					const cmView = (leaf.view.editor as unknown as EditorWithCm)?.cm;
					const filePath = leaf.view.file?.path || '';
					if (cmView && typeof cmView.dispatch === 'function') {
						const currentState = cmView.state.field(confitextStateField, false);
						if (!currentState || currentState.mode !== this.currentMode || currentState.filePath !== filePath || currentState.settings !== this.settings) {
							try {
								cmView.dispatch({
									effects: [
										setModeEffect.of(this.currentMode),
										setSettingsEffect.of(this.settings),
										setFilePathEffect.of(filePath)
									]
								});
							} catch {
								// Guard against unmounted views
							}
						}
					}
					if (this.settings.maskReadingView) {
						const pv = leaf.view as unknown as { previewMode?: MarkdownPreviewWithRerender };
						pv.previewMode?.rerender?.(true);
					}
				}
			})
		);

		// Register native right-click editor context menu
		this.registerEvent(
			this.app.workspace.on('editor-menu', (menu, editor, view) => {
				menu.addSeparator();

				// Targeted word masking on current selection or word under cursor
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
					const displayWord = targetWord.length > 25 ? targetWord.slice(0, 22) + '...' : targetWord;
					const isGlobal = this.settings.globalMaskedWords.some(
						w => w.trim().toLowerCase() === targetWord.toLowerCase()
					);

					if (isGlobal) {
						menu.addItem(item => {
							item
								.setTitle(`Confitext: Unmask "${displayWord}" (remove from global)`)
								.setIcon('unlock')
								.onClick(async () => {
									await this.removeMaskedWordGlobally(targetWord);
									new Notice(`Confitext: "${displayWord}" removed from global masked words`);
								});
						});
					} else {
						menu.addItem(item => {
							item
								.setTitle(`Confitext: Mask "${displayWord}" globally`)
								.setIcon('globe')
								.onClick(async () => {
									await this.addMaskedWordGlobally(targetWord);
									new Notice(`Confitext: "${displayWord}" added to global masked words`);
								});
						});
					}

					const file = view.file;
					if (file) {
						const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
						const rawWords: unknown = fm?.['confitext-masked-words'] ?? fm?.['confitext_masked_words'] ?? fm?.['masked-words'];
						let noteWordsList: string[] = [];
						if (Array.isArray(rawWords)) {
							noteWordsList = (rawWords as unknown[]).map(x => String(x).trim().toLowerCase());
						} else if (typeof rawWords === 'string') {
							noteWordsList = rawWords.split(',').map(s => s.trim().toLowerCase());
						}
						const isLocal = noteWordsList.includes(targetWord.toLowerCase());

						if (isLocal) {
							menu.addItem(item => {
								item
									.setTitle(`Confitext: Unmask "${displayWord}" in active note`)
									.setIcon('file-minus')
									.onClick(async () => {
										await this.removeMaskedWordFromNote(file, targetWord);
										new Notice(`Confitext: "${displayWord}" removed from note masked words`);
									});
							});
						} else {
							menu.addItem(item => {
								item
									.setTitle(`Confitext: Mask "${displayWord}" in active note`)
									.setIcon('file-lock')
									.onClick(async () => {
										await this.addMaskedWordToNote(file, targetWord);
										new Notice(`Confitext: "${displayWord}" added to note masked words`);
									});
							});
						}
					}
					menu.addSeparator();
				}

				// Scope Toggle
				menu.addItem(item => {
					item
						.setTitle(
							this.settings.maskingScope === 'targeted-only'
								? 'Confitext: Scope is TARGETED (Switch to All Words)'
								: 'Confitext: Scope is ALL WORDS (Switch to Targeted Only)'
						)
						.setIcon('sliders')
						.onClick(async () => {
							this.settings.maskingScope =
								this.settings.maskingScope === 'targeted-only' ? 'all-words' : 'targeted-only';
							await this.saveSettings();
							this.dispatchSettingsToEditors();
							new Notice(
								`Confitext: Masking scope set to ${
									this.settings.maskingScope === 'targeted-only'
										? 'Targeted Words Only'
										: 'All Words'
								}`
							);
						});
				});

				menu.addItem(item => {
					item
						.setTitle(this.currentMode === 'masking' ? 'Confitext: Reveal all text' : 'Confitext: Mask all text')
						.setIcon('binary')
						.onClick(() => {
							if (this.currentMode === 'masking') {
								this.setMode('revealed');
							} else {
								this.setMode('masking');
							}
						});
				});

				menu.addItem(item => {
					item
						.setTitle('Confitext: Panic hide & mask all text')
						.setIcon('shield-alert')
						.onClick(() => {
							this.panicHide();
						});
				});

				const file = view.file;
				if (file) {
					menu.addItem(item => {
						item
							.setTitle('Confitext: Toggle note privacy (frontmatter)')
							.setIcon('shield')
							.onClick(() => {
								void this.toggleFileExclusion(file);
							});
					});
				}
			})
		);

		// Register Obsidian 1.16+ frontmatter property context menu (safe no-op on earlier versions)
		try {
			const workspaceAny = this.app.workspace as unknown as {
				on: (name: string, cb: (...args: unknown[]) => void) => ReturnType<Plugin['registerEvent']> extends void ? never : Parameters<Plugin['registerEvent']>[0];
			};
			this.registerEvent(
				workspaceAny.on('property-menu', (menuArg: unknown, propArg: unknown) => {
					const menu = menuArg as Menu | undefined;
					if (!menu || typeof menu.addItem !== 'function') return;
					const file = this.app.workspace.getActiveFile();
					const prop = propArg as { key?: string; value?: unknown } | undefined;
					const propValue = typeof prop?.value === 'string' ? prop.value.trim() : '';

					menu.addSeparator();
					if (propValue && prop?.key !== 'confitext') {
						const displayVal = propValue.length > 24 ? propValue.slice(0, 21) + '...' : propValue;
						menu.addItem(item => {
							item
								.setTitle(`Confitext: Mask "${displayVal}" globally`)
								.setIcon('globe')
								.onClick(() => {
									void this.addMaskedWordGlobally(propValue);
									new Notice(`Confitext: "${displayVal}" added to global masked words`);
								});
						});
					}
					if (file) {
						menu.addItem(item => {
							item
								.setTitle('Confitext: Toggle note privacy (frontmatter)')
								.setIcon('shield')
								.onClick(() => {
									void this.toggleFileExclusion(file);
								});
						});
					}
				})
			);
		} catch {
			/* ignore when property-menu event is unavailable */
		}

		// Register native right-click file explorer context menu
		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				if (file instanceof TFolder) {
					const folderPath = file.path;
					const isExcluded = this.settings.excludedFolders.includes(folderPath);
					menu.addSeparator();
					menu.addItem(item => {
						item
							.setTitle(isExcluded ? 'Confitext: Remove folder exclusion' : 'Confitext: Exclude folder from masking')
							.setIcon('folder')
							.onClick(async () => {
								if (isExcluded) {
									this.settings.excludedFolders = this.settings.excludedFolders.filter(p => p !== folderPath);
									new Notice(`Confitext: Masking enabled for folder "${file.name}"`);
								} else {
									this.settings.excludedFolders.push(folderPath);
									new Notice(`Confitext: Masking excluded for folder "${file.name}"`);
								}
								await this.saveSettings();
								this.dispatchSettingsToEditors();
							});
					});
				} else if (file instanceof TFile && file.extension === 'md') {
					menu.addSeparator();
					menu.addItem(item => {
						item
							.setTitle('Confitext: Toggle note privacy (frontmatter)')
							.setIcon('shield')
							.onClick(() => {
								void this.toggleFileExclusion(file);
							});
					});
				}
			})
		);

		this.registerEvent(
			this.app.vault.on('rename', () => {
				clearRulesCache();
				this.dispatchFilePathToEditors();
			})
		);

		// Multi-window popout support (Obsidian 0.15+)
		this.registerEvent(
			this.app.workspace.on('window-open', (_win, windowObj) => {
				this.registerPopoutWindow(windowObj);
			})
		);

		this.registerEvent(
			this.app.workspace.on('window-close', (_win, windowObj) => {
				this.unregisterPopoutWindow(windowObj);
			})
		);

		// Immediate dispatch to any editors already mounted on mobile/desktop startup
		this.dispatchModeToEditors();
		this.dispatchSettingsToEditors();
		this.dispatchFilePathToEditors();

		// Apply initial state and file paths to all already-loaded leaves & discover restored popouts
		this.app.workspace.onLayoutReady(() => {
			this.discoverOpenPopoutWindows();
			this.dispatchModeToEditors();
			this.dispatchSettingsToEditors();
			this.dispatchFilePathToEditors();
			this.rerenderPreviewViews();
			this.setupAllTabHeaderActions();
			this.app.workspace.trigger('parse-style-settings');
			if (shouldShowWhatsNewOnReady) {
				this.openWhatsNewModal();
			}
		});
	}

	onunload(): void {
		setInitialStateProvider(null);
		this.removeTabHeaderActions();

		if (this.idleManager) {
			this.idleManager.destroy();
			this.idleManager = null;
		}

		for (const cleanup of this.escCleanupByWindow.values()) {
			cleanup();
		}
		this.escCleanupByWindow.clear();

		clearGlyphCache();
		clearRulesCache();
		clearTokenizerCache();

		const docs = this.getActiveDocuments();
		for (const doc of docs) {
			if (doc.body) {
				doc.body.classList.remove(
					'confitext-veil',
					'confitext-active',
					'confitext-scope-all',
					'confitext-revealed',
					'confitext-paused',
					'confitext-battery-saver',
					'confitext-ligatures',
					'confitext-theme-accent',
					'confitext-theme-monochrome',
					'confitext-mask-properties',
					'confitext-protect-print'
				);
			}
			if (doc.documentElement) {
				doc.documentElement.style.removeProperty('--confitext-color');
				doc.documentElement.style.removeProperty('--confitext-bright');
				doc.documentElement.style.removeProperty('--confitext-glow');
				doc.documentElement.style.removeProperty('--confitext-opacity');
			}
		}
		this.popoutWindows.clear();

		if (this.statusBarItemEl) {
			this.statusBarItemEl.remove();
			this.statusBarItemEl = null;
		}
		if (this.ribbonIconEl) {
			this.ribbonIconEl.remove();
			this.ribbonIconEl = null;
		}
	}

	private getActiveDocuments(): Document[] {
		const docs: Document[] = [];
		const seen = new Set<Document>();
		if (typeof document !== 'undefined') {
			docs.push(document);
			seen.add(document);
		}
		for (const win of this.popoutWindows) {
			try {
				if (win?.document && !seen.has(win.document)) {
					docs.push(win.document);
					seen.add(win.document);
				}
			} catch {
				/* ignore closed popout */
			}
		}
		return docs;
	}

	private registerPopoutWindow(windowObj: Window): void {
		if (!windowObj) return;
		this.popoutWindows.add(windowObj);
		this.idleManager?.registerWindow(windowObj);
		this.applyCssVariables();
		this.registerEscPeekListeners(windowObj);
	}

	private unregisterPopoutWindow(windowObj: Window): void {
		if (!windowObj) return;
		this.popoutWindows.delete(windowObj);
		this.idleManager?.unregisterWindow(windowObj);
		const cleanup = this.escCleanupByWindow.get(windowObj);
		if (cleanup) {
			cleanup();
			this.escCleanupByWindow.delete(windowObj);
		}
	}

	private discoverOpenPopoutWindows(): void {
		const mainWin = typeof window !== 'undefined' ? window : null;
		this.app.workspace.iterateAllLeaves(leaf => {
			const win = leaf.view?.containerEl?.win;
			if (win && win !== mainWin && !this.popoutWindows.has(win)) {
				this.registerPopoutWindow(win);
			}
		});
	}

	async loadSettings(): Promise<boolean> {
		const data = (await this.loadData()) as Record<string, unknown> | null;
		const { settings, hadDeadKeys } = sanitizeLoadedSettings(data);
		this.settings = settings;
		this.lastLoadedHadDeadKeys = hadDeadKeys;
		return data !== null;
	}

	private runInitialMask(): void {
		this.settings.defaultMode = 'masking';
		this.currentMode = 'masking';
		this.cacheSettingsSynchronously();
		this.applyBodyClasses();
		this.dispatchModeToEditors();
		this.dispatchSettingsToEditors();
		this.rerenderPreviewViews();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.cacheSettingsSynchronously();
		this.applyBodyClasses();
		this.updateIdleManager();
	}

	/**
	 * Synchronously caches current settings and mode to vault storage for zero-latency startup
	 */
	cacheSettingsSynchronously(): void {
		try {
			const vaultApp = this.app as unknown as {
				saveLocalStorage?: (key: string, data: string) => void;
			};
			if (typeof vaultApp.saveLocalStorage === 'function') {
				vaultApp.saveLocalStorage('confitext-cached-settings', JSON.stringify(this.settings));
				vaultApp.saveLocalStorage('confitext-cached-mode', this.currentMode);
			}
		} catch {
			/* ignore cache write error */
		}
	}

	/**
	 * Fires subtle mobile haptic feedback on supported mobile runtimes (Android WebView)
	 */
	triggerHaptic(pattern: number | number[] = 15): void {
		if (!this.settings.mobileHapticFeedback || !Platform.isMobileApp) return;
		if (typeof navigator !== 'undefined' && 'vibrate' in navigator && typeof navigator.vibrate === 'function') {
			try {
				navigator.vibrate(pattern);
			} catch {
				/* ignore vibration error */
			}
		}
	}

	/**
	 * Updates the idle manager state when settings are modified
	 */
	updateIdleManager(): void {
		if (!this.idleManager) return;
		if (this.settings.idleAutoMask || this.settings.multiMonitorBlur || this.settings.maskOnAppSwitch) {
			this.idleManager.start();
		} else {
			this.idleManager.stop();
		}
	}

	/**
	 * Opens What's New release notes in a native Obsidian modal
	 */
	openWhatsNewModal(): void {
		new WhatsNewModal(this.app, this).open();
	}

	/**
	 * Sets the global masking mode and updates editors and indicators
	 */
	setMode(mode: ConfitextMode): void {
		this.currentMode = mode;
		this.triggerHaptic(mode === 'masking' ? [12, 20, 12] : 18);
		if (mode === 'masking' && !this.settings.enabled) {
			this.settings.enabled = true;
			void this.saveSettings();
			this.dispatchSettingsToEditors();
		}
		this.cacheSettingsSynchronously();
		this.applyBodyClasses();
		this.dispatchModeToEditors();
		this.rerenderPreviewViews();
		this.updateStatusBar();
		this.updateRibbonIcon();
	}

	/**
	 * Instant emergency panic hide: masks all text, deselects editors, and engages masking mode
	 */
	panicHide(): void {
		this.triggerHaptic([30, 40, 30]);
		this.setMode('masking');
		this.iterateEditorViews(view => {
			const head = view.state.selection.main.head;
			view.dispatch({
				selection: { anchor: head, head: head },
				scrollIntoView: false
			});
		});
		new Notice('Confitext: Panic hide engaged. All text masked.');
	}

	/**
	 * Toggles note frontmatter exclusion (confitext: false)
	 */
	async toggleFileExclusion(file: TFile): Promise<void> {
		await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			if (isFrontmatterDisabledValue(frontmatter['confitext'])) {
				delete frontmatter['confitext'];
				new Notice(`Confitext: Masking enabled for "${file.basename}"`);
			} else {
				frontmatter['confitext'] = false;
				new Notice(`Confitext: Masking disabled for "${file.basename}" (marked public)`);
			}
		});
		clearRulesCache();
		this.dispatchSettingsToEditors();
	}

	/**
	 * Dispatches mode change to all active CodeMirror 6 editor views
	 */
	dispatchModeToEditors(): void {
		this.iterateEditorViews(view => {
			view.dispatch({ effects: setModeEffect.of(this.currentMode) });
		});
	}

	/**
	 * Rerenders open Reading View preview modes when masking mode changes
	 */
	rerenderPreviewViews(): void {
		if (!this.settings.maskReadingView) return;
		this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
			const viewAny = leaf.view as unknown as {
				previewMode?: MarkdownPreviewWithRerender;
				canvas?: {
					nodes?: Map<string, { child?: { previewMode?: MarkdownPreviewWithRerender } }>;
				};
			};
			viewAny.previewMode?.rerender?.(true);
			if (viewAny.canvas?.nodes instanceof Map) {
				for (const node of viewAny.canvas.nodes.values()) {
					node.child?.previewMode?.rerender?.(true);
				}
			}
		});
	}

	/**
	 * Dispatches updated settings to all active CodeMirror 6 editor views
	 */
	dispatchSettingsToEditors(): void {
		clearRulesCache();
		clearTokenizerCache();
		this.iterateEditorViews((view, filePath) => {
			const effects = [setSettingsEffect.of(this.settings)];
			if (filePath !== undefined) {
				effects.push(setFilePathEffect.of(filePath) as unknown as typeof effects[number]);
			}
			view.dispatch({ effects });
		});
		this.rerenderPreviewViews();
	}

	/**
	 * Dispatches note file path to all open editor views for folder exclusion rules
	 */
	dispatchFilePathToEditors(): void {
		this.iterateEditorViews((view, filePath) => {
			if (filePath === undefined) return;
			const currentState = view.state.field(confitextStateField, false);
			if (currentState?.filePath !== filePath) {
				view.dispatch({ effects: setFilePathEffect.of(filePath) });
			}
		});
	}

	/**
	 * Configures privacy action button on a MarkdownView tab header
	 */
	setupTabHeaderAction(view: MarkdownView): void {
		if (Platform.isPhone || !this.settings.showTabHeaderAction) {
			// On phones (no tabs) or when disabled, ensure no stray action buttons exist
			view.containerEl?.querySelectorAll('.confitext-tab-action, .view-action[aria-label*="Confitext"]').forEach(btn => btn.remove());
			return;
		}

		// Prevent duplicate action buttons in DOM
		const existingAction = view.containerEl?.querySelector('.confitext-tab-action, .view-action[aria-label*="Confitext"]');
		if (existingAction) {
			this.viewsWithAction.add(view);
			return;
		}

		if (this.viewsWithAction.has(view)) return;
		this.viewsWithAction.add(view);

		const actionBtn = view.addAction('shield', 'Confitext: Toggle masking', () => {
			if (this.currentMode === 'masking') {
				this.setMode('revealed');
				new Notice('Confitext: All text revealed');
			} else {
				this.setMode('masking');
				new Notice('Confitext: Masking enabled');
			}
		});
		actionBtn.addClass('confitext-tab-action');
	}

	/**
	 * Sets up tab header actions across all currently open leaves
	 */
	setupAllTabHeaderActions(): void {
		if (Platform.isPhone || !this.settings.showTabHeaderAction) {
			this.removeTabHeaderActions();
			return;
		}
		this.app.workspace.iterateAllLeaves(leaf => {
			if (leaf.view instanceof MarkdownView) {
				this.setupTabHeaderAction(leaf.view);
			}
		});
	}

	/**
	 * Removes all active tab header action buttons from open views across all windows
	 */
	removeTabHeaderActions(): void {
		this.viewsWithAction = new WeakSet<View>();
		for (const doc of this.getActiveDocuments()) {
			const btns = doc.querySelectorAll('.confitext-tab-action, .view-action[aria-label*="Confitext"]');
			btns.forEach(btn => btn.remove());
		}
	}

	/**
	 * Iterates across all open CodeMirror 6 editor views (MarkdownView, Canvas cards, embeds, table cells, popouts)
	 */
	private iterateEditorViews(callback: (view: EditorView, filePath?: string) => void): void {
		const visited = new Set<EditorView>();

		this.app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
			if (leaf.view instanceof MarkdownView) {
				const cmView = (leaf.view.editor as unknown as EditorWithCm)?.cm;
				if (cmView && typeof cmView.dispatch === 'function' && !visited.has(cmView)) {
					visited.add(cmView);
					try {
						callback(cmView, leaf.view.file?.path || '');
					} catch {
						// Guard against destroyed or unmounted views
					}
				}
			}
		});

		for (const cmView of getMountedEditorViews()) {
			if (!visited.has(cmView) && typeof cmView.dispatch === 'function') {
				visited.add(cmView);
				try {
					callback(cmView, undefined);
				} catch {
					// Guard against destroyed or unmounted views
				}
			}
		}
	}

	/**
	 * Adds a word or phrase to global remembered masked words
	 */
	async addMaskedWordGlobally(word: string): Promise<void> {
		const clean = word.trim();
		if (!clean) return;
		if (!this.settings.globalMaskedWords.some(w => w.toLowerCase() === clean.toLowerCase())) {
			this.settings.globalMaskedWords.push(clean);
			await this.saveSettings();
			this.dispatchSettingsToEditors();
		}
	}

	/**
	 * Removes a word from global remembered masked words
	 */
	async removeMaskedWordGlobally(word: string): Promise<void> {
		const clean = word.trim().toLowerCase();
		this.settings.globalMaskedWords = this.settings.globalMaskedWords.filter(
			w => w.trim().toLowerCase() !== clean
		);
		await this.saveSettings();
		this.dispatchSettingsToEditors();
	}

	/**
	 * Clears all globally remembered masked words
	 */
	async clearGlobalMaskedWords(): Promise<void> {
		this.settings.globalMaskedWords = [];
		await this.saveSettings();
		this.dispatchSettingsToEditors();
	}

	/**
	 * Adds a word to the active note's frontmatter confitext-masked-words list
	 */
	async addMaskedWordToNote(file: TFile, word: string): Promise<void> {
		const clean = word.trim();
		if (!clean) return;
		await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			let list: string[] = [];
			const existing =
				frontmatter['confitext-masked-words'] ??
				frontmatter['confitext_masked_words'] ??
				frontmatter['masked-words'];
			if (Array.isArray(existing)) {
				list = existing.map(x => String(x).trim()).filter(Boolean);
			} else if (typeof existing === 'string') {
				list = existing.split(',').map(s => s.trim()).filter(Boolean);
			}
			if (!list.some(w => w.toLowerCase() === clean.toLowerCase())) {
				list.push(clean);
			}
			frontmatter['confitext-masked-words'] = list;
		});
		clearRulesCache();
		this.dispatchSettingsToEditors();
	}

	/**
	 * Removes a word from the active note's frontmatter confitext-masked-words list
	 */
	async removeMaskedWordFromNote(file: TFile, word: string): Promise<void> {
		const clean = word.trim().toLowerCase();
		await this.app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
			const existing =
				frontmatter['confitext-masked-words'] ??
				frontmatter['confitext_masked_words'] ??
				frontmatter['masked-words'];
			if (Array.isArray(existing)) {
				const updated = existing
					.map(x => String(x).trim())
					.filter(x => x && x.toLowerCase() !== clean);
				if (updated.length > 0) {
					frontmatter['confitext-masked-words'] = updated;
				} else {
					delete frontmatter['confitext-masked-words'];
					delete frontmatter['confitext_masked_words'];
					delete frontmatter['masked-words'];
				}
			}
		});
		clearRulesCache();
		this.dispatchSettingsToEditors();
	}

	private buildQuickActionMenu(): Menu {
		const menu = new Menu();

		menu.addItem(item => {
			item
				.setTitle('Mask all text')
				.setIcon('shield')
				.setChecked(this.settings.enabled && this.currentMode === 'masking' && this.settings.maskingScope === 'all-words')
				.onClick(async () => {
					this.settings.enabled = true;
					this.settings.maskingScope = 'all-words';
					await this.saveSettings();
					this.setMode('masking');
					this.dispatchSettingsToEditors();
				});
		});

		menu.addItem(item => {
			item
				.setTitle('Targeted words only')
				.setIcon('shield-alert')
				.setChecked(this.settings.enabled && this.currentMode === 'masking' && this.settings.maskingScope === 'targeted-only')
				.onClick(async () => {
					this.settings.enabled = true;
					this.settings.maskingScope = 'targeted-only';
					await this.saveSettings();
					this.setMode('masking');
					this.dispatchSettingsToEditors();
				});
		});

		menu.addItem(item => {
			item
				.setTitle('Reveal all text')
				.setIcon('eye')
				.setChecked(this.currentMode === 'revealed')
				.onClick(() => {
					this.setMode('revealed');
				});
		});

		menu.addItem(item => {
			item
				.setTitle('Pause masking')
				.setIcon('pause')
				.setChecked(this.currentMode === 'paused')
				.onClick(() => {
					this.setMode('paused');
				});
		});

		menu.addSeparator();

		menu.addItem(item => {
			item
				.setTitle('Panic conceal (instant veil)')
				.setIcon('zap')
				.onClick(() => {
					this.panicHide();
				});
		});

		menu.addSeparator();

		menu.addItem(item => {
			item
				.setTitle('Confitext settings')
				.setIcon('settings')
				.onClick(() => {
					const appWithSettings = this.app as unknown as {
						setting?: { open: () => void; openTabById: (id: string) => void };
					};
					if (appWithSettings.setting) {
						appWithSettings.setting.open();
						appWithSettings.setting.openTabById(this.manifest.id);
					}
				});
		});

		return menu;
	}

	/**
	 * Updates the ribbon icon with current state tooltip, click toggle, and right-click quick menu
	 */
	updateRibbonIcon(): void {
		if (!this.settings.showRibbonIcon) {
			if (this.ribbonIconEl) {
				const doc = this.ribbonIconEl.ownerDocument;
				this.ribbonIconEl.remove();
				this.ribbonIconEl = null;
				doc?.querySelectorAll('.confitext-ribbon-icon').forEach(el => el.remove());
			}
			return;
		}

		if (!this.ribbonIconEl) {
			this.ribbonIconEl = this.addRibbonIcon('binary', 'Confitext', () => {
				if (this.currentMode === 'masking') {
					this.setMode('revealed');
				} else {
					this.setMode('masking');
				}
			});
			this.ribbonIconEl.addClass('confitext-ribbon-icon');
			this.ribbonIconEl.addEventListener('contextmenu', (evt: MouseEvent) => {
				evt.preventDefault();
				this.buildQuickActionMenu().showAtMouseEvent(evt);
			});
		}

		// Ensure no stray duplicate ribbon icons exist in the ribbon container's document
		const ownerDoc = this.ribbonIconEl.ownerDocument;
		if (ownerDoc) {
			const ribbons = ownerDoc.querySelectorAll('.confitext-ribbon-icon');
			if (ribbons.length > 1) {
				ribbons.forEach(r => {
					if (r !== this.ribbonIconEl) {
						r.remove();
					}
				});
			}
		}

		const scopeLabel = this.settings.maskingScope === 'targeted-only' ? ' (Targeted)' : '';
		const tooltip =
			this.currentMode === 'masking'
				? `Confitext: Masking ON${scopeLabel} (Click to reveal, right-click for menu)`
				: this.currentMode === 'revealed'
					? 'Confitext: REVEALED (Click to mask, right-click for menu)'
					: 'Confitext: PAUSED (Click to resume, right-click for menu)';

		this.ribbonIconEl.setAttribute('aria-label', tooltip);
		this.ribbonIconEl.toggleClass('is-active', this.currentMode === 'masking');
	}

	/**
	 * Updates the status bar item badge (desktop only)
	 */
	updateStatusBar(): void {
		if (Platform.isMobile || !this.settings.showStatusIndicator) {
			if (this.statusBarItemEl) {
				this.statusBarItemEl.remove();
				this.statusBarItemEl = null;
			}
			return;
		}

		if (!this.statusBarItemEl) {
			this.statusBarItemEl = this.addStatusBarItem();
			this.statusBarItemEl.addClass('confitext-status-bar');
			this.statusBarItemEl.addEventListener('click', (evt: MouseEvent) => {
				this.buildQuickActionMenu().showAtMouseEvent(evt);
			});
		}

		let label = '';
		let statusClass = '';
		let lucideIcon = 'shield';

		if (!this.settings.enabled) {
			label = 'CONFITEXT: OFF';
			statusClass = 'confitext-status-off';
			lucideIcon = 'shield-off';
		} else if (this.currentMode === 'masking') {
			if (this.settings.maskingScope === 'targeted-only') {
				label = 'CONFITEXT: TARGETED';
				statusClass = 'confitext-status-targeted';
				lucideIcon = 'shield-alert';
			} else {
				label = 'CONFITEXT: ON';
				statusClass = 'confitext-status-masking';
				lucideIcon = 'shield';
			}
		} else if (this.currentMode === 'revealed') {
			label = 'CONFITEXT: REVEALED';
			statusClass = 'confitext-status-revealed';
			lucideIcon = 'eye';
		} else {
			label = 'CONFITEXT: PAUSED';
			statusClass = 'confitext-status-paused';
			lucideIcon = 'pause-circle';
		}

		this.statusBarItemEl.empty();
		const iconSpan = this.statusBarItemEl.createSpan({ cls: 'confitext-status-icon' });
		setIcon(iconSpan, lucideIcon);
		this.statusBarItemEl.createSpan({ text: ' ' + label });
		this.statusBarItemEl.addClass('confitext-status-bar');
		for (const cls of STATUS_CLASSES) {
			this.statusBarItemEl.removeClass(cls);
		}
		this.statusBarItemEl.addClass(statusClass);
		this.statusBarItemEl.setAttribute(
			'aria-label',
			`Confitext mode: ${this.currentMode.toUpperCase()}${this.settings.maskingScope === 'targeted-only' ? ' (TARGETED)' : ''}. Click for options.`
		);
	}

	/**
	 * Injects CSS custom properties only for custom mode; built-in themes and Style Settings use CSS classes
	 */
	applyCssVariables(): void {
		const docs = this.getActiveDocuments();
		const theme = this.settings.maskColorTheme;
		const isLight = docs[0]?.body?.classList.contains('theme-light') ?? false;
		const isBatterySaver =
			this.settings.performanceMode === 'battery-saver' ||
			(this.settings.performanceMode === 'auto' && Platform.isMobile) ||
			(this.settings.batterySaverFps && Platform.isMobile);

		for (const doc of docs) {
			const root = doc.documentElement;
			if (!root) continue;

			if (theme === 'style-settings') {
				root.style.removeProperty('--confitext-color');
				root.style.removeProperty('--confitext-bright');
				root.style.removeProperty('--confitext-glow');
				root.style.removeProperty('--confitext-opacity');
				continue;
			}

			if (theme === 'custom') {
				const customColor = this.settings.customColor || (isLight ? '#0b7a3e' : '#65F59A');
				const customGlow = !isBatterySaver && this.settings.subtleGlow && this.settings.customColor
					? `0 0 5px ${this.settings.customColor}66`
					: 'none';
				root.style.setProperty('--confitext-color', customColor);
				root.style.setProperty('--confitext-bright', customColor);
				root.style.setProperty('--confitext-glow', customGlow);
			} else {
				// Built-in themes ('matrix-green', 'theme-accent', 'monochrome') are styled in CSS so presets override cleanly
				root.style.removeProperty('--confitext-color');
				root.style.removeProperty('--confitext-bright');
				if (isBatterySaver || !this.settings.subtleGlow) {
					root.style.setProperty('--confitext-glow', 'none');
				} else {
					root.style.removeProperty('--confitext-glow');
				}
			}

			root.style.setProperty('--confitext-opacity', String(this.settings.maskOpacity));
		}

		this.applyBodyClasses();
	}

	/**
	 * Manages global body classes for privacy veil, themes, properties/print shields, and platform styling
	 */
	applyBodyClasses(): void {
		const isMaskingActive = this.currentMode === 'masking' && this.settings.enabled;
		const isScopeAll = isMaskingActive && this.settings.maskingScope === 'all-words';
		const isRevealed = this.currentMode === 'revealed';
		const isPaused = this.currentMode === 'paused';
		const isBatterySaver =
			this.settings.performanceMode === 'battery-saver' ||
			(this.settings.performanceMode === 'auto' && Platform.isMobile) ||
			(this.settings.batterySaverFps && Platform.isMobile);

		for (const doc of this.getActiveDocuments()) {
			if (!doc.body) continue;
			doc.body.classList.toggle('confitext-active', isMaskingActive);
			doc.body.classList.toggle('confitext-scope-all', isScopeAll);
			doc.body.classList.toggle('confitext-revealed', isRevealed);
			doc.body.classList.toggle('confitext-paused', isPaused);
			doc.body.classList.toggle('confitext-battery-saver', isBatterySaver);
			doc.body.classList.toggle('confitext-ligatures', !!this.settings.enableFontLigatures);
			doc.body.classList.toggle('confitext-theme-accent', this.settings.maskColorTheme === 'theme-accent');
			doc.body.classList.toggle('confitext-theme-monochrome', this.settings.maskColorTheme === 'monochrome');
			doc.body.classList.toggle('confitext-mask-properties', !!this.settings.maskProperties);
			doc.body.classList.toggle('confitext-protect-print', !!this.settings.protectPrintExport);
		}
	}

	/**
	 * Registers global keyboard listeners for "Hold Esc to Peek" cleartext glance.
	 * When user holds down Escape, text temporarily reveals; when released, masking instantly restores.
	 */
	registerEscPeekHandler(): void {
		if (typeof window !== 'undefined') {
			this.registerEscPeekListeners(window);
		}
	}

	private registerEscPeekListeners(targetWin: Window): void {
		if (this.escCleanupByWindow.has(targetWin)) return;

		const onKeyDown = (evt: KeyboardEvent): void => {
			if (evt.key !== 'Escape') return;
			if (!this.settings.enabled || !this.settings.holdEscToPeek) return;
			if (evt.repeat) return;

			const doc = targetWin.document;
			if (doc && doc.querySelector('.modal-container, .prompt, .suggestion-container')) return;

			const activeEl = doc?.activeElement;
			if (activeEl && (activeEl.tagName === 'INPUT' || (activeEl.tagName === 'TEXTAREA' && !activeEl.classList.contains('cm-content')))) {
				return;
			}

			if (this.currentMode === 'masking') {
				this.isEscPeeking = true;
				this.setMode('revealed');
			}
		};

		const onKeyUp = (evt: KeyboardEvent): void => {
			if (evt.key !== 'Escape') return;
			if (this.isEscPeeking) {
				this.isEscPeeking = false;
				this.setMode('masking');
			}
		};

		const onBlur = (): void => {
			if (this.isEscPeeking) {
				this.isEscPeeking = false;
				this.setMode('masking');
			}
		};

		targetWin.addEventListener('keydown', onKeyDown);
		targetWin.addEventListener('keyup', onKeyUp);
		targetWin.addEventListener('blur', onBlur);

		this.escCleanupByWindow.set(targetWin, () => {
			try {
				targetWin.removeEventListener('keydown', onKeyDown);
				targetWin.removeEventListener('keyup', onKeyUp);
				targetWin.removeEventListener('blur', onBlur);
			} catch {
				/* ignore detached popout cleanup errors */
			}
		});
	}
}
