/**
 * Confitext - What's New & Release Notes Modal
 * Native Obsidian Modal presenting release highlights with built-in controls.
 */

import { App, Modal, Setting, setIcon } from 'obsidian';
import type ConfitextPlugin from './main';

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

const RELEASE_HIGHLIGHTS: readonly ReleaseHighlight[] = [
	{
		icon: 'sliders-horizontal',
		title: '100% Native Obsidian Settings',
		description:
			'Rebuilt with Obsidian SettingGroup, sub-pages, and declarative search indexing for seamless desktop and mobile navigation.'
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
	},
	{
		icon: 'zap',
		title: 'Faster Rendering & IME Safety',
		description:
			'Reduced widget DOM churn during typing and added composition guards for CJK IMEs and mobile virtual keyboards.'
	}
];

/**
 * Displays Confitext release notes in a native Obsidian modal.
 */
export class WhatsNewModal extends Modal {
	private plugin: ConfitextPlugin;

	constructor(app: App, plugin: ConfitextPlugin) {
		super(app);
		this.plugin = plugin;
	}

	onOpen(): void {
		const { contentEl } = this;
		const version = this.plugin.manifest.version;
		contentEl.empty();

		this.setTitle(`What's New in Confitext v${version}`);

		contentEl.createEl('p', {
			cls: 'setting-item-description',
			text: 'Native settings, Style Settings support, Properties and print protection, and cross-platform performance improvements.'
		});

		new Setting(contentEl).setName('Highlights').setHeading();

		for (const item of RELEASE_HIGHLIGHTS) {
			const row = new Setting(contentEl).setDesc(item.description);
			const iconSpan = row.nameEl.createSpan({ cls: 'setting-item-icon' });
			setIcon(iconSpan, item.icon);
			row.nameEl.createSpan({ text: ` ${item.title}` });
		}

		new Setting(contentEl)
			.addButton(btn =>
				btn
					.setButtonText('Open Settings')
					.setCta()
					.onClick(() => {
						this.close();
						const appWithSettings = this.app as unknown as AppWithSettings;
						appWithSettings.setting?.open();
						appWithSettings.setting?.openTabById(this.plugin.manifest.id);
					})
			)
			.addButton(btn =>
				btn.setButtonText('Close').onClick(() => {
					this.close();
				})
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
