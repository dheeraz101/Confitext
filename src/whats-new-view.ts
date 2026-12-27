/**
 * Confitext - What's New & Release Notes View
 * Scrollable native Obsidian ItemView tab presenting versioned release highlights.
 */

import { ButtonComponent, ItemView, Setting, WorkspaceLeaf, setIcon } from 'obsidian';
import type ConfitextPlugin from './main';

export const VIEW_TYPE_WHATS_NEW = 'confitext-whats-new';

interface AppWithSettings {
	setting?: {
		open: () => void;
		openTabById: (id: string) => void;
	};
}

interface ReleaseHighlight {
	icon: string;
	title: string;
	description: string;
}

interface ReleaseNotesEntry {
	subtitle: string;
	highlights: readonly ReleaseHighlight[];
}

const RELEASE_NOTES_BY_VERSION: Record<string, ReleaseNotesEntry> = {
	'2.14.0': {
		subtitle: 'Faster privacy controls, safer settings recovery, and deeper Obsidian 1.16 integration.',
		highlights: [
			{ icon: 'shield', title: 'Quick privacy presets', description: 'Choose Presentation, Personal, Shared screen, or Public workspace in Privacy settings. Saved profiles remain available.' },
			{ icon: 'activity', title: 'Privacy diagnostics', description: 'Inspect the active masking scope, profile, protection state, and measured writing-effect processing time.' },
			{ icon: 'git-fork', title: 'Native navigation actions', description: 'Use internal-link menus for graph transitions and preview the transition from Navigation settings.' },
			{ icon: 'sliders-horizontal', title: 'Native controls', description: 'Properties menus, searchable privacy commands, mobile toolbar icons, and numeric steppers integrate with Obsidian 1.16.' },
			{ icon: 'shield-check', title: 'Safer settings recovery', description: 'A failed settings read blocks writes and starts concealment. Settings pages also reuse definitions until their values change.' }
		]
	},
	'2.13.0': {
		subtitle: 'Immersive writing, smoother mobile glitch effects, and a simpler settings experience.',
		highlights: [
			{ icon: 'flame', title: 'Fire and water writing effects', description: 'Enable a brief highlight for newly typed text under Writing. Completion shimmer and privacy notices are also available.' },
			{ icon: 'git-fork', title: 'Graph transitions', description: 'Under Navigation, enable a local graph preview for supported rendered internal links.' },
			{ icon: 'smartphone', title: 'Mobile glitch effects', description: 'Glitch styling remains visible when mobile animation updates are throttled.' },
			{ icon: 'sliders-horizontal', title: 'Simpler settings', description: 'Find controls in five categories and adjust visual details with optional Style Settings.' },
			{ icon: 'file-json', title: 'Manual rule-pack export', description: 'Select exported JSON and use your device’s copy command. Existing profiles and settings carry forward.' }
		]
	},
	'2.12.0': {
		subtitle:
			'Obsidian 1.16.2 native-interface support, a searchable privacy-profile chooser, and stronger split-document handling.',
		highlights: [
			{
				icon: 'search-check',
				title: 'Choose a Privacy Profile',
				description:
					'Search and select a saved profile directly from the command palette or mobile Editor commands toolbar.'
			},
			{
				icon: 'shield-check',
				title: 'Native Interface Resilience',
				description:
					'Privacy and theme state now follows the owner document of mounted editors, including separate and popout editor contexts.'
			},
			{
				icon: 'file-check-2',
				title: 'Safer Rule-Pack Imports',
				description:
					'Imported profiles are checked for supported versions, complete settings, and valid custom regular expressions.'
			}
		]
	},
	'2.11.0': {
		subtitle:
			'ConfiText gains a unified Rule Studio, explainable masking, context-aware privacy profiles, portable rule packs, and a safer mobile startup veil.',
		highlights: [
			{
				icon: 'sliders-horizontal',
				title: 'Rule Studio',
				description:
					'Manage targeted words, built-in detectors, custom patterns, note-level targets, and folder exclusions together.'
			},
			{
				icon: 'search-check',
				title: 'Explain Masking',
				description:
					'Run “Explain masking at cursor or selection” to inspect the active rule behind a match.'
			},
			{
				icon: 'layers-3',
				title: 'Profiles & Rule Packs',
				description:
					'Switch privacy profiles, auto-apply by folder or confitext-profile frontmatter, and import or export profile JSON.'
			},
			{
				icon: 'shield-check',
				title: 'Safer Mobile Startup',
				description:
					'Keep note content concealed until saved settings load and the first editor masking pass is ready.'
			},
			{
				icon: 'eye',
				title: 'Rule Test Bench',
				description:
					'Test sample text locally and see which active rules would mask each match.'
			}
		]
	},
	'2.10.1': {
		subtitle:
			'Glitch + Matrix animations, reliable Android Panic Conceal, special character and formatting hiding, Style Settings scope isolation, and faster viewport rendering.',
		highlights: [
			{
				icon: 'zap',
				title: 'Glitch + Matrix Animations',
				description:
					'Choose Matrix scramble, Cyber glitch, or Matrix + Glitch combined transitions with chromatic scanline slicing and Style Settings controls.'
			},
			{
				icon: 'shield-alert',
				title: 'Reliable Android Panic Conceal',
				description:
					'Blurs editor focus to dismiss the mobile keyboard, prevents caret/line un-masking while locked, and adds a mobile ribbon long-press menu.'
			},
			{
				icon: 'eye-off',
				title: 'Special Characters & Hidden Formatting',
				description:
					'Optionally mask symbols and emojis alongside words, and conceal Markdown formatting markers while Confitext is actively masking.'
			},
			{
				icon: 'sliders-horizontal',
				title: 'Native Settings & Style Settings Isolation',
				description:
					'100% native Obsidian 1.13.1+ settings with sub-pages and Style Settings support, without masking settings UI markdown text.'
			},
			{
				icon: 'gauge',
				title: 'Faster Viewport-Only Rendering',
				description:
					'Eliminated per-frame full-document string allocations, switched to CodeMirror syntaxTree scanning, and moved What’s New into a scrollable tab.'
			}
		]
	},
	'2.9.0': {
		subtitle:
			'100% native Obsidian settings, Style Settings support, Properties and print protection, and cross-platform stability.',
		highlights: [
			{
				icon: 'sliders-horizontal',
				title: '100% Native Obsidian Settings',
				description:
					'Rebuilt with declarative getSettingDefinitions(), native lists, folder autocomplete, and search indexing.'
			},
			{
				icon: 'palette',
				title: 'Style Settings Integration',
				description:
					'Customize glyph colors, veil blur, typography, and built-in presets directly through the Style Settings plugin.'
			},
			{
				icon: 'shield-check',
				title: 'Properties, Print & Canvas Protection',
				description:
					'Extends visual masking to note Properties, print/PDF exports, Canvas cards, embedded notes, and Live Preview tables.'
			}
		]
	}
};

function resolveReleaseNotes(version: string): ReleaseNotesEntry {
	if (RELEASE_NOTES_BY_VERSION[version]) {
		return RELEASE_NOTES_BY_VERSION[version];
	}
	const majorMinor = version.split('.').slice(0, 2).join('.');
	const prefixMatch = Object.keys(RELEASE_NOTES_BY_VERSION).find(key => key.startsWith(`${majorMinor}.`));
	if (prefixMatch) {
		return RELEASE_NOTES_BY_VERSION[prefixMatch];
	}
	return RELEASE_NOTES_BY_VERSION['2.14.0'];
}

/**
 * Displays Confitext release notes in a native scrollable Obsidian tab.
 */
export class WhatsNewView extends ItemView {
	private plugin: ConfitextPlugin;

	constructor(leaf: WorkspaceLeaf, plugin: ConfitextPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_TYPE_WHATS_NEW;
	}

	getDisplayText(): string {
		return `What's New in Confitext v${this.plugin.manifest.version}`;
	}

	getIcon(): string {
		return 'shield';
	}

	async onOpen(): Promise<void> {
		const { contentEl } = this;
		const version = this.plugin.manifest.version;
		const release = resolveReleaseNotes(version);

		contentEl.empty();
		contentEl.addClass('confitext-whats-new-view');

		const container = contentEl.createDiv({ cls: 'confitext-whats-new-container' });

		new Setting(container).setName(`What's New in Confitext v${version}`).setHeading();

		container.createEl('p', {
			cls: 'confitext-whats-new-subtitle',
			text: release.subtitle
		});

		new Setting(container).setName('Highlights').setHeading();

		const listEl = container.createDiv({ cls: 'confitext-whats-new-list' });
		for (const item of release.highlights) {
			const row = listEl.createDiv({ cls: 'confitext-whats-new-row' });
			const iconEl = row.createSpan({ cls: 'confitext-whats-new-icon' });
			setIcon(iconEl, item.icon);

			const body = row.createDiv({ cls: 'confitext-whats-new-body' });
			body.createDiv({ cls: 'confitext-whats-new-title', text: item.title });
			body.createDiv({ cls: 'confitext-whats-new-desc', text: item.description });
		}

		const actionsEl = container.createDiv({ cls: 'confitext-whats-new-actions' });

		new ButtonComponent(actionsEl)
			.setButtonText('Open Settings')
			.setCta()
			.onClick(() => {
				const appWithSettings = this.app as unknown as AppWithSettings;
				appWithSettings.setting?.open();
				appWithSettings.setting?.openTabById(this.plugin.manifest.id);
			});

		new ButtonComponent(actionsEl)
			.setButtonText('Full Changelog')
			.onClick(() => {
				contentEl.win.open(
					'https://github.com/dheeraz101/Confitext/releases',
					'_blank',
					'noopener,noreferrer'
				);
			});

		new ButtonComponent(actionsEl)
			.setButtonText('Close')
			.onClick(() => {
				this.leaf.detach();
			});
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}
}
