/**
 * Confitext - Main Plugin Entrypoint
 */

import { Plugin, WorkspaceLeaf, MarkdownView, TFile, TFolder, Notice, View, Platform, Menu, setIcon, requireApiVersion } from 'obsidian';
import { EditorView } from '@codemirror/view';
import { ConfitextMode, ConfitextSettings, ConfitextProfile, ConfitextProfileSettings, DEFAULT_SETTINGS } from './types';
import { ConfitextSettingTab } from './settings';
import { registerCommands } from './commands';
import { createConfitextExtension, getMountedEditorDocuments, getMountedEditorViews, setStartupEditorReadyCallback } from './editor-extension';
import {
	setModeEffect,
	setSettingsEffect,
	setFilePathEffect,
	setPanicEffect,
	confitextStateField,
	setInitialStateProvider
} from './state';
import { clearGlyphCache } from './glyphs';
import { clearRulesCache } from './rules';
import { clearTokenizerCache } from './tokenizer';
import { IdleManager } from './idle';
import { createPreviewMaskProcessor, clearPreviewRegexCache } from './preview';
import { WhatsNewView, VIEW_TYPE_WHATS_NEW } from './whats-new-view';
import { GraphNavigation } from './graph-navigation';
import { QUICK_PRIVACY_PRESETS, QuickPrivacyPreset } from './privacy-presets';
import { resolveStoredSettings } from './settings-recovery';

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
	const settings = Object.assign({}, DEFAULT_SETTINGS, copy as Partial<ConfitextSettings>);
	if (!['subtle', 'balanced', 'cinematic'].includes(settings.writingIntensity)) {
		settings.writingIntensity = DEFAULT_SETTINGS.writingIntensity;
	}
	return {
		settings,
		hadDeadKeys
	};
}

function isFrontmatterDisabledValue(val: unknown): boolean {
	if (val === false || val === 0) return true;
	if (typeof val === 'string') {
		return FRONTMATTER_FALSE_VALUES.has(val.trim().toLowerCase());
	}
	return false;
}

export default class ConfitextPlugin extends Plugin {
	private graphNavigation: GraphNavigation | null = null;
	settings: ConfitextSettings = DEFAULT_SETTINGS;
	settingsRevision = 0;
	private settingsLoadBlocked = false;
	currentMode: ConfitextMode = 'masking';
	statusBarItemEl: HTMLElement | null = null;
	ribbonIconEl: HTMLElement | null = null;
	idleManager: IdleManager | null = null;
	private viewsWithAction = new WeakSet<View>();
	private isEscPeeking = false;
	private panicLocked = false;
	private whatsNewTimerId: number | null = null;
	private popoutWindows = new Set<Window>();
	private escCleanupByWindow = new Map<Window, () => void>();
	private lastLoadedHadDeadKeys = false;
	private contextProfileActive = false;
	private profileBeforeContext = '';
	private startupSettingsReady = false;
	private startupContentReady = false;
	private styledDocuments = new WeakSet<Document>();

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
		setStartupEditorReadyCallback(doc => {
			this.startupContentReady = true;
			if (!this.startupSettingsReady && this.currentMode === 'masking' && this.settings.enabled) {
				doc.body?.classList.add('confitext-veil');
			}
			if (!this.styledDocuments.has(doc)) {
				this.applyCssVariables();
			}
			this.releaseStartupVeil();
		});

		// Initialize StateField initial state provider SYNCHRONOUSLY before registering extensions
		setInitialStateProvider(() => ({
			mode: this.currentMode,
			settings: this.settings,
			filePath: this.app.workspace.getActiveFile()?.path || '',
			panicLocked: this.panicLocked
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
		}

		// Immediate dispatch to any views already mounted during cold boot (single batched transaction per view)
		this.dispatchAllToEditors();
		this.rerenderPreviewViews();

		// Asynchronously load saved settings from Obsidian vault data.json
		const hasStoredData = await this.loadSettings();
		const isFirstLaunch = !this.settingsLoadBlocked && !hasStoredData && !this.settings.confitextMaskInit;
		let shouldShowWhatsNewOnReady = false;
		let needsInitSave = isFirstLaunch || !this.settings.confitextMaskInit || this.lastLoadedHadDeadKeys;

		if (this.settingsLoadBlocked) {
			// Keep the screen concealed while the saved privacy configuration is unavailable.
			this.settings.enabled = true;
			this.settings.maskingScope = 'all-words';
			this.settings.excludedFolders = [];
			this.settings.respectFrontmatterExclusion = false;
			this.settings.maskReadingView = true;
			this.settings.maskProperties = true;
			this.currentMode = 'masking';
			this.panicLocked = true;
		} else if (isFirstLaunch) {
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
			if (!prevVersion || prevVersion !== this.manifest.version) {
				this.settings.lastSeenVersion = this.manifest.version;
				needsInitSave = true;
				shouldShowWhatsNewOnReady = true;
			}
		}

		if (needsInitSave && !this.settingsLoadBlocked) {
			this.settings.confitextMaskInit = true;
			await this.saveData(this.settings);
		}
		this.cacheSettingsSynchronously();
		this.applyCssVariables();
		this.dispatchAllToEditors();
		this.rerenderPreviewViews();
		this.startupSettingsReady = true;
		this.releaseStartupVeil();

		// 3. Register What's New View & Commands
		this.registerView(VIEW_TYPE_WHATS_NEW, leaf => new WhatsNewView(leaf, this));
		registerCommands(this);

		// 4. Register Settings Tab
		this.addSettingTab(new ConfitextSettingTab(this.app, this));
		this.graphNavigation = new GraphNavigation(
			this.app,
			() => this.settings.enabled && this.settings.graphTransitions,
			() => this.currentMode === 'masking' || this.panicLocked
		);
		for (const doc of this.getActiveDocuments()) this.graphNavigation.attach(doc);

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
				for (const doc of this.getActiveDocuments()) this.graphNavigation?.attach(doc);
				this.dispatchFilePathToEditors();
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
			this.app.workspace.on('file-open', file => {
				this.dispatchFilePathToEditors();
				if (file instanceof TFile) void this.autoActivateProfileForFile(file);
			})
		);

		// Setup tab header action and file path synchronization
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', leaf => {
				if (leaf?.view instanceof MarkdownView) {
					if (leaf.view.file) void this.autoActivateProfileForFile(leaf.view.file);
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

		// These events are available in Obsidian 1.16 and later.
		if (requireApiVersion('1.16.0')) {
			const workspace = this.app.workspace as unknown as {
				on: (name: string, callback: (...args: unknown[]) => void) => Parameters<Plugin['registerEvent']>[0];
			};
			this.registerEvent(workspace.on('property-menu', (menuArg, namesArg, sourceArg) => {
				if (!(menuArg instanceof Menu) || !Array.isArray(namesArg) || sourceArg !== 'property-editor') return;
				const names = namesArg.filter((name): name is string => typeof name === 'string' && !!name.trim());
				if (names.length) {
					menuArg.addItem(item => item.setTitle('Confitext: Mask property names globally').setIcon('shield').onClick(() => {
						void (async () => {
							for (const name of names) await this.addMaskedWordGlobally(name);
						})();
					}));
				}
				const file = this.app.workspace.getActiveFile();
				if (file) menuArg.addItem(item => item.setTitle('Confitext: Toggle active note privacy').setIcon('shield').onClick(() => {
					void this.toggleFileExclusion(file);
				}));
			}));
			this.registerEvent(workspace.on('link-menu', (menuArg, linkArg, sourceArg) => {
				if (!(menuArg instanceof Menu) || typeof linkArg !== 'string' || typeof sourceArg !== 'string') return;
				const path = linkArg.split('#')[0];
				const destination = path ? this.app.metadataCache.getFirstLinkpathDest(path, sourceArg) : this.app.vault.getAbstractFileByPath(sourceArg);
				if (!(destination instanceof TFile) || destination.extension !== 'md') return;
				menuArg.addItem(item => item.setTitle('Confitext: Open with graph transition').setIcon('git-fork').onClick(() => {
					const doc = this.app.workspace.getActiveViewOfType(MarkdownView)?.containerEl.ownerDocument ?? document;
					this.graphNavigation?.openFromMenu(doc, linkArg, sourceArg);
				}));
				if (path) menuArg.addItem(item => item.setTitle('Confitext: Mask link target globally').setIcon('shield').onClick(() => {
					void this.addMaskedWordGlobally(path);
				}));
			}));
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
		this.dispatchAllToEditors();

		// Apply initial state and file paths to all already-loaded leaves & discover restored popouts
		this.app.workspace.onLayoutReady(() => {
			this.discoverOpenPopoutWindows();
			this.dispatchAllToEditors();
			this.rerenderPreviewViews();
			if (getMountedEditorViews().length === 0) {
				const win = typeof window !== 'undefined' ? window : null;
				win?.requestAnimationFrame(() => win.requestAnimationFrame(() => {
					this.startupContentReady = true;
					this.releaseStartupVeil();
				}));
			} else {
				this.startupContentReady = true;
				this.releaseStartupVeil();
			}
			this.setupAllTabHeaderActions();
			this.app.workspace.trigger('parse-style-settings');
			if (shouldShowWhatsNewOnReady) {
				const win = typeof window !== 'undefined' ? window : null;
				const deferMs = Platform.isMobile ? 1950 : 1150;
				if (win) {
					this.whatsNewTimerId = win.setTimeout(() => {
						this.whatsNewTimerId = null;
						void this.openWhatsNewView();
					}, deferMs);
				} else {
					void this.openWhatsNewView();
				}
			}
		});
	}

	onunload(): void {
		this.graphNavigation?.destroy();
		this.graphNavigation = null;
		setInitialStateProvider(null);
		setStartupEditorReadyCallback(null);
		this.removeTabHeaderActions();

		if (this.whatsNewTimerId !== null && typeof window !== 'undefined') {
			window.clearTimeout(this.whatsNewTimerId);
			this.whatsNewTimerId = null;
		}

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
		clearPreviewRegexCache();

		const docs = this.getActiveDocuments();
		for (const doc of docs) {
			if (doc.body) {
				doc.body.classList.remove(
					'confitext-veil',
					'confitext-active',
					'confitext-scope-all',
					'confitext-revealed',
					'confitext-paused',
					'confitext-panic-active',
					'confitext-hide-formatting',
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

	private releaseStartupVeil(): void {
		if (!this.startupSettingsReady || !this.startupContentReady) return;
		for (const doc of this.getActiveDocuments()) {
			doc.body?.classList.remove('confitext-veil');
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
		for (const doc of getMountedEditorDocuments()) {
			if (!seen.has(doc)) {
				docs.push(doc);
				seen.add(doc);
			}
		}
		return docs;
	}

	private registerPopoutWindow(windowObj: Window): void {
		if (!windowObj) return;
		this.graphNavigation?.attach(windowObj.document);
		this.popoutWindows.add(windowObj);
		this.idleManager?.registerWindow(windowObj);
		this.applyCssVariables();
		this.registerEscPeekListeners(windowObj);
	}

	private unregisterPopoutWindow(windowObj: Window): void {
		if (!windowObj) return;
		this.graphNavigation?.detach(windowObj.document);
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
		try {
			const raw: unknown = await this.loadData();
			// loadData may return null after a failed read. Check the vault file before
			// treating that result as a new installation.
			const dir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
			const path = `${dir}/data.json`;
			const data = await resolveStoredSettings(raw, this.app.vault.adapter, path, this.settings.confitextMaskInit);
			const { settings, hadDeadKeys } = sanitizeLoadedSettings(data);
			this.settings = settings;
			this.settingsLoadBlocked = false;
			this.lastLoadedHadDeadKeys = hadDeadKeys;
			return data !== null;
		} catch {
			this.settingsLoadBlocked = true;
			this.lastLoadedHadDeadKeys = false;
			new Notice('Confitext could not read its settings. Changes will not be saved until the plugin is reloaded successfully.', 10000);
			console.error('Confitext: Failed to load settings; saving is blocked.');
			return false;
		}
	}

	get settingsReadOnly(): boolean { return this.settingsLoadBlocked; }
	get panicActive(): boolean { return this.panicLocked; }

	previewGraph(doc: Document): void { this.graphNavigation?.preview(doc); }

	async applyQuickPrivacyPreset(preset: QuickPrivacyPreset): Promise<void> {
		if (this.settingsLoadBlocked) {
			new Notice('Reload Confitext successfully before saving privacy settings.');
			return;
		}
		const choice = QUICK_PRIVACY_PRESETS[preset];
		this.contextProfileActive = false;
		this.profileBeforeContext = '';
		Object.assign(this.settings, choice.settings, { enabled: true, activeProfileId: '' });
		await this.saveSettings();
		this.dispatchSettingsToEditors();
		this.setMode(choice.mode, { skipHaptic: true });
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
		if (this.settingsLoadBlocked) {
			new Notice('Confitext settings are read-only after a failed load. Reload the plugin after checking data.json.');
			return;
		}
		this.settingsRevision++;
		this.graphNavigation?.cancel();
		await this.saveData(this.settings);
		this.cacheSettingsSynchronously();
		this.applyBodyClasses();
		this.updateIdleManager();
	}

	getCurrentProfileSettings(): ConfitextProfileSettings {
		const s = this.settings;
		return {
			maskingScope: s.maskingScope,
			maskTriggerMode: s.maskTriggerMode,
			globalMaskedWords: [...s.globalMaskedWords],
			caseSensitiveTargeting: s.caseSensitiveTargeting,
			enablePatternMasking: s.enablePatternMasking,
			maskEmails: s.maskEmails,
			maskApiKeys: s.maskApiKeys,
			maskCreditCards: s.maskCreditCards,
			maskPhoneNumbers: s.maskPhoneNumbers,
			maskIpAddresses: s.maskIpAddresses,
			customPatterns: s.customPatterns.map(pattern => ({ ...pattern }))
		};
	}

	async saveProfile(name: string): Promise<void> {
		const cleanName = name.trim();
		if (!cleanName) return;
		const existing = this.settings.profiles.find(profile => profile.id === this.settings.activeProfileId);
		const profile: ConfitextProfile = {
			id: existing?.id ?? `profile_${Date.now()}`,
			name: cleanName,
			folderPaths: existing?.folderPaths ?? [],
			settings: this.getCurrentProfileSettings()
		};
		this.settings.profiles = existing
			? this.settings.profiles.map(item => item.id === existing.id ? profile : item)
			: [...this.settings.profiles, profile];
		this.settings.activeProfileId = profile.id;
		await this.saveSettings();
		this.updateStatusBar();
	}

	async activateProfile(profileId: string, options?: { context?: boolean }): Promise<boolean> {
		const profile = this.settings.profiles.find(item => item.id === profileId);
		if (!profile) return false;
		if (!options?.context) {
			this.contextProfileActive = false;
			this.profileBeforeContext = '';
		}
		Object.assign(this.settings, {
			...profile.settings,
			globalMaskedWords: [...profile.settings.globalMaskedWords],
			customPatterns: profile.settings.customPatterns.map(pattern => ({ ...pattern }))
		});
		this.settings.activeProfileId = profile.id;
		await this.saveSettings();
		this.dispatchSettingsToEditors();
		this.rerenderPreviewViews();
		this.updateStatusBar();
		this.updateRibbonIcon();
		return true;
	}

	async autoActivateProfileForFile(file: TFile): Promise<void> {
		const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
		const explicit = frontmatter?.['confitext-profile'];
		const requested = typeof explicit === 'string' ? explicit.trim().toLowerCase() : '';
		let profile = requested
			? this.settings.profiles.find(item => item.id.toLowerCase() === requested || item.name.toLowerCase() === requested)
			: undefined;
		if (!profile) {
			const path = file.path.replace(/\\/g, '/').toLowerCase();
			profile = this.settings.profiles
				.flatMap(item => item.folderPaths.map(folder => ({ item, folder: folder.replace(/\\/g, '/').split('/').filter(Boolean).join('/').toLowerCase() })))
				.filter(candidate => candidate.folder && (path.startsWith(`${candidate.folder}/`) || path === candidate.folder))
				.sort((a, b) => b.folder.length - a.folder.length)[0]?.item;
		}
		if (profile && profile.id !== this.settings.activeProfileId) {
			if (!this.contextProfileActive) this.profileBeforeContext = this.settings.activeProfileId;
			this.contextProfileActive = true;
			await this.activateProfile(profile.id, { context: true });
		} else if (!profile && this.contextProfileActive) {
			const restoreId = this.profileBeforeContext;
			this.contextProfileActive = false;
			this.profileBeforeContext = '';
			if (restoreId) await this.activateProfile(restoreId);
		}
	}

	/**
	 * Synchronously caches current settings and mode to vault storage for zero-latency startup
	 */
	cacheSettingsSynchronously(): void {
		if (this.settingsLoadBlocked) return;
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
	 * Opens What's New release notes in a scrollable native Obsidian tab
	 */
	async openWhatsNewView(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_WHATS_NEW);
		if (existing.length > 0) {
			await this.app.workspace.revealLeaf(existing[0]);
			return;
		}
		const leaf = this.app.workspace.getLeaf('tab');
		await leaf.setViewState({
			type: VIEW_TYPE_WHATS_NEW,
			active: true
		});
		await this.app.workspace.revealLeaf(leaf);
	}

	/**
	 * Backwards-compatible alias for opening What's New
	 */
	openWhatsNewModal(): void {
		void this.openWhatsNewView();
	}

	/**
	 * Sets the global masking mode and updates editors and indicators
	 */
	setMode(mode: ConfitextMode, options?: { skipHaptic?: boolean; preservePanicLock?: boolean }): void {
		this.graphNavigation?.cancel();
		const previousMode = this.currentMode;
		this.currentMode = mode;
		if (previousMode !== mode && mode === 'masking' && this.settings.privacyFeedback) {
			new Notice('Confitext masking is active.', 1200);
		}
		if (!options?.preservePanicLock || mode !== 'masking') {
			this.panicLocked = false;
		}
		if (!options?.skipHaptic) {
			this.triggerHaptic(mode === 'masking' ? [12, 20, 12] : 18);
		}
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
	 * Instant emergency panic hide: blurs editor/IME focus, clears selection & active peeks,
	 * locks masking across all words/lines (even under caret), and engages panic veil.
	 */
	panicHide(): void {
		if (this.currentMode === 'masking' && this.settings.privacyFeedback) {
			new Notice('Confitext panic conceal is active.', 1200);
		}
		this.panicLocked = true;
		this.triggerHaptic([30, 40, 30]);
		this.setMode('masking', { skipHaptic: true, preservePanicLock: true });

		// Blur active DOM focus across all windows to dismiss Android/iOS soft keyboards & IME bars
		for (const doc of this.getActiveDocuments()) {
			const activeEl = doc.activeElement as HTMLElement | null;
			if (activeEl && typeof activeEl.blur === 'function') {
				activeEl.blur();
			}
			// Clear any temporary hover/touch reveals in preview or editor DOM
			doc.querySelectorAll('.confitext-hover-revealed, .confitext-preview-revealed').forEach(el => {
				el.classList.remove('confitext-hover-revealed', 'confitext-preview-revealed');
			});
		}

		this.iterateEditorViews(view => {
			view.contentDOM?.blur?.();
			view.dispatch({
				selection: { anchor: 0, head: 0 },
				scrollIntoView: false,
				effects: [setModeEffect.of('masking'), setPanicEffect.of(true)]
			});
		});

		this.applyBodyClasses();
		new Notice('Confitext: Panic conceal engaged. All text masked.');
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
	 * Dispatches mode and panic state change to all active CodeMirror 6 editor views
	 */
	dispatchModeToEditors(): void {
		this.iterateEditorViews(view => {
			view.dispatch({
				effects: [setModeEffect.of(this.currentMode), setPanicEffect.of(this.panicLocked)]
			});
		});
	}

	/**
	 * Batches mode, settings, panic state, and file path into a single transaction per editor view
	 */
	dispatchAllToEditors(): void {
		clearRulesCache();
		clearTokenizerCache();
		clearPreviewRegexCache();
		this.iterateEditorViews((view, filePath) => {
			const effects = [
				setModeEffect.of(this.currentMode) as ReturnType<typeof setModeEffect.of> | ReturnType<typeof setSettingsEffect.of> | ReturnType<typeof setFilePathEffect.of> | ReturnType<typeof setPanicEffect.of>,
				setSettingsEffect.of(this.settings),
				setPanicEffect.of(this.panicLocked)
			];
			if (filePath !== undefined) {
				effects.push(setFilePathEffect.of(filePath));
			}
			view.dispatch({ effects });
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
		clearPreviewRegexCache();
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
			let suppressNextClickUntil = 0;
			let longPressTimer: number | null = null;
			let pressX = 0;
			let pressY = 0;

			const cancelRibbonLongPress = (): void => {
				if (longPressTimer !== null) {
					const win = this.ribbonIconEl?.ownerDocument?.defaultView || window;
					win.clearTimeout(longPressTimer);
					longPressTimer = null;
				}
			};

			this.ribbonIconEl = this.addRibbonIcon('binary', 'Confitext', () => {
				if (Date.now() < suppressNextClickUntil) return;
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

			// Touch long-press fallback on mobile (Android/iOS) to open quick menu including Panic Conceal
			this.ribbonIconEl.addEventListener('pointerdown', (evt: PointerEvent) => {
				if (evt.pointerType !== 'touch' && !Platform.isMobile) return;
				cancelRibbonLongPress();
				pressX = evt.clientX;
				pressY = evt.clientY;
				const win = this.ribbonIconEl?.ownerDocument?.defaultView || window;
				longPressTimer = win.setTimeout(() => {
					longPressTimer = null;
					suppressNextClickUntil = Date.now() + 600;
					this.triggerHaptic(18);
					this.buildQuickActionMenu().showAtPosition({ x: pressX, y: pressY });
				}, 450);
			}, { passive: true });

			this.ribbonIconEl.addEventListener('pointermove', (evt: PointerEvent) => {
				if (!longPressTimer) return;
				if (Math.abs(evt.clientX - pressX) > 10 || Math.abs(evt.clientY - pressY) > 10) {
					cancelRibbonLongPress();
				}
			}, { passive: true });

			this.ribbonIconEl.addEventListener('pointerup', cancelRibbonLongPress, { passive: true });
			this.ribbonIconEl.addEventListener('pointercancel', cancelRibbonLongPress, { passive: true });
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
		const activeProfile = this.settings.profiles.find(profile => profile.id === this.settings.activeProfileId);
		this.statusBarItemEl.createSpan({ text: ' ' + label + (activeProfile ? ` · ${activeProfile.name}` : '') });
		this.statusBarItemEl.addClass('confitext-status-bar');
		for (const cls of STATUS_CLASSES) {
			this.statusBarItemEl.removeClass(cls);
		}
		this.statusBarItemEl.addClass(statusClass);
		this.statusBarItemEl.setAttribute(
			'aria-label',
			`Confitext mode: ${this.currentMode.toUpperCase()}${this.settings.maskingScope === 'targeted-only' ? ' (TARGETED)' : ''}${activeProfile ? `. Profile: ${activeProfile.name}` : ''}. Click for options.`
		);
	}

	/**
	 * Injects CSS custom properties only for custom mode; built-in themes and Style Settings use CSS classes
	 */
	applyCssVariables(): void {
		const docs = this.getActiveDocuments();
		const theme = this.settings.maskColorTheme;
		const isBatterySaver =
			this.settings.performanceMode === 'battery-saver' ||
			(this.settings.performanceMode === 'auto' && Platform.isMobile) ||
			(this.settings.batterySaverFps && Platform.isMobile);

		for (const doc of docs) {
			const root = doc.documentElement;
			if (!root) continue;
			this.styledDocuments.add(doc);
			const isLight = doc.body?.classList.contains('theme-light') ?? false;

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
				root.setCssProps({
					'--confitext-color': customColor,
					'--confitext-bright': customColor,
					'--confitext-glow': customGlow
				});
			} else {
				// Built-in themes ('matrix-green', 'theme-accent', 'monochrome') are styled in CSS so presets override cleanly
				root.style.removeProperty('--confitext-color');
				root.style.removeProperty('--confitext-bright');
				if (isBatterySaver || !this.settings.subtleGlow) {
					root.setCssProps({ '--confitext-glow': 'none' });
				} else {
					root.style.removeProperty('--confitext-glow');
				}
			}

			root.setCssProps({ '--confitext-opacity': String(this.settings.maskOpacity) });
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
			doc.body.classList.toggle('confitext-panic-active', isMaskingActive && this.panicLocked);
			doc.body.classList.toggle('confitext-hide-formatting', !!this.settings.hideMarkdownFormatting);
			doc.body.classList.toggle('confitext-battery-saver', isBatterySaver);
			doc.body.classList.toggle('confitext-mobile-glitch', Platform.isMobile);
			doc.body.classList.toggle('confitext-explicit-saver', this.settings.performanceMode === 'battery-saver');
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
