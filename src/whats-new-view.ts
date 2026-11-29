/**
 * Confitext - What's New & Release Notes Tab View
 * Opens natively in an Obsidian tab to display interactive release updates
 */

import { ItemView, WorkspaceLeaf } from 'obsidian';
import type ConfitextPlugin from './main';
import { createAppleIconEl } from './icons';

export const VIEW_TYPE_WHATS_NEW = 'confitext-whats-new';

export class WhatsNewView extends ItemView {
	plugin: ConfitextPlugin;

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
		return 'sparkles';
	}

	async onOpen(): Promise<void> {
		const container = this.contentEl;
		const version = this.plugin.manifest.version;
		container.empty();
		container.addClass('confitext-whats-new-container');

		// Header Hero Card
		const hero = container.createDiv({ cls: 'confitext-wn-hero' });
		const badgeRow = hero.createDiv({ cls: 'confitext-wn-badge-row' });
		badgeRow.createSpan({ cls: 'confitext-pill confitext-pill-active', text: `CONFITEXT v${version}` });
		badgeRow.createSpan({ cls: 'confitext-pill', text: 'RELEASE NOTES' });

		hero.createEl('h1', { text: `What's New in Confitext v${version}`, cls: 'confitext-wn-title' });
		hero.createEl('p', {
			cls: 'confitext-wn-subtitle',
			text: 'This update uses Obsidian’s platform API for mobile detection while retaining complete text-insertion animations and a cleaner, more native settings experience.'
		});

		// Feature Grid
		const grid = container.createDiv({ cls: 'confitext-wn-grid' });

		// Card 1: Obsidian Platform API Compliance
		const cardPlatform = grid.createDiv({ cls: 'confitext-wn-card' });
		const hPlatform = cardPlatform.createDiv({ cls: 'confitext-wn-card-header' });
		createAppleIconEl(hPlatform, 'iphone', 16, 'confitext-wn-card-icon');
		hPlatform.createEl('h3', { text: 'Obsidian Platform API Compatibility' });
		cardPlatform.createEl('p', {
			text: 'Mobile mask interactions now rely on Obsidian’s Platform API instead of browser user-agent detection, preserving touch protection while meeting the platform review requirement.'
		});

		// Native Settings UI
		const cardLayout = grid.createDiv({ cls: 'confitext-wn-card' });
		const hLayout = cardLayout.createDiv({ cls: 'confitext-wn-card-header' });
		createAppleIconEl(hLayout, 'iphone', 16, 'confitext-wn-card-icon');
		hLayout.createEl('h3', { text: 'A More Native Settings Experience' });
		cardLayout.createEl('p', {
			text: 'Settings now use clear Obsidian-native headings and separated rows instead of repeated nested cards. The privacy preview and security callout keep their visual emphasis, while About links wrap cleanly on mobile.'
		});

		// Card 2: Non-Destructive Click-to-Reveal
		const cardTrigger = grid.createDiv({ cls: 'confitext-wn-card' });
		const hTrigger = cardTrigger.createDiv({ cls: 'confitext-wn-card-header' });
		createAppleIconEl(hTrigger, 'shield-check', 16, 'confitext-wn-card-icon');
		hTrigger.createEl('h3', { text: 'Click-to-Reveal Without Editing' });
		cardTrigger.createEl('p', {
			text: 'Clicking a masked word moves the caret to its end and reveals it without changing the note text. Stale or detached mask widgets are ignored safely.'
		});

		// Card 3: Animation for Complete Text Insertions
		const cardSuggest = grid.createDiv({ cls: 'confitext-wn-card' });
		const hSuggest = cardSuggest.createDiv({ cls: 'confitext-wn-card-header' });
		createAppleIconEl(hSuggest, 'eye-slash', 16, 'confitext-wn-card-icon');
		hSuggest.createEl('h3', { text: 'Animation for All Text Insertions' });
		cardSuggest.createEl('p', {
			text: 'Every word in multi-character insertions animates, including long Gboard suggestions, phrases, multiline text, and voice dictation. In word mode, manually typed words animate after their delimiter; narrow screens add a per-character Matrix cascade.'
		});

		// Card 4: Apple HIG Vector Icons
		const cardIcons = grid.createDiv({ cls: 'confitext-wn-card' });
		const hIcons = cardIcons.createDiv({ cls: 'confitext-wn-card-header' });
		createAppleIconEl(hIcons, 'sparkles', 16, 'confitext-wn-card-icon');
		hIcons.createEl('h3', { text: 'Apple HIG Vector Iconography' });
		cardIcons.createEl('p', {
			text: 'Replaced all platform emojis across the plugin UI and website with crisp Apple SF Symbols-inspired vector SVGs — rendered safely through DOMParser for high-DPI clarity at every screen density.'
		});

		// Card 5: Website Responsive & Cupertino Polish
		const cardScroll = grid.createDiv({ cls: 'confitext-wn-card' });
		const hScroll = cardScroll.createDiv({ cls: 'confitext-wn-card-header' });
		createAppleIconEl(hScroll, 'globe', 16, 'confitext-wn-card-icon');
		hScroll.createEl('h3', { text: 'Website Responsive Improvements' });
		cardScroll.createEl('p', {
			text: 'Zero horizontal overflow on mobile, Cupertino loading spinner, fixed pill/text wrapping, improved link colors on Privacy and Terms pages, and an overall Apple HIG compliance review pass.'
		});

		// Card 6: First-Launch Masking Guard
		const cardWeb = grid.createDiv({ cls: 'confitext-wn-card' });
		const hWeb = cardWeb.createDiv({ cls: 'confitext-wn-card-header' });
		createAppleIconEl(hWeb, 'bolt', 16, 'confitext-wn-card-icon');
		hWeb.createEl('h3', { text: 'First-Launch Privacy Guard' });
		cardWeb.createEl('p', {
			text: 'Masking mode now activates automatically on first install — no manual toggle needed. A persistent flag ensures the plugin boots into protection immediately, before any note is opened.'
		});

		// Actions Bar
		const actionsBar = container.createDiv({ cls: 'confitext-wn-actions' });

		const settingsBtn = actionsBar.createEl('button', {
			cls: 'confitext-sandbox-btn confitext-btn-primary'
		});
		createAppleIconEl(settingsBtn, 'sliders', 14);
		settingsBtn.createSpan({ text: ' Open Confitext Settings' });
		settingsBtn.addEventListener('click', () => {
			const extendedApp = this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } };
			extendedApp.setting?.open();
			extendedApp.setting?.openTabById(this.plugin.manifest.id);
		});

		const closeBtn = actionsBar.createEl('button', {
			cls: 'confitext-sandbox-btn'
		});
		createAppleIconEl(closeBtn, 'xmark', 14);
		closeBtn.createSpan({ text: ' Close Tab' });
		closeBtn.addEventListener('click', () => {
			this.leaf.detach();
		});

		// YABP Footer & Legal Transparency
		const footer = container.createDiv({ cls: 'confitext-card confitext-footer-card' });
		const brandRow = footer.createDiv({ cls: 'confitext-footer-brand' });
		const yabpBadge = brandRow.createEl('a', {
			cls: 'confitext-footer-badge',
			href: 'https://yabp.netlify.app/'
		});
		yabpBadge.setAttribute('target', '_blank');
		yabpBadge.setAttribute('rel', 'noopener noreferrer');
		yabpBadge.createSpan({ cls: 'yabp-dot' });
		yabpBadge.createSpan({ text: 'AN YABP INITIATIVE' });

		brandRow.createEl('p', {
			cls: 'confitext-footer-tagline',
			text: 'Yet Another Boring Project • Thoughtful, distraction-free software.'
		});

		const creditRow = footer.createDiv({ cls: 'confitext-footer-credits' });
		creditRow.createSpan({ text: 'Crafted with care by ' });
		const authorLink = creditRow.createEl('a', {
			cls: 'confitext-footer-link author-link',
			text: 'Dheeraz',
			href: 'https://github.com/dheeraz101'
		});
		authorLink.setAttribute('target', '_blank');
		authorLink.setAttribute('rel', 'noopener noreferrer');

		const legalRow = footer.createDiv({ cls: 'confitext-footer-legal' });
		const privacyLink = legalRow.createEl('a', {
			cls: 'confitext-footer-link',
			text: 'Privacy Policy',
			href: 'https://github.com/dheeraz101/Confitext/blob/main/PRIVACY.md'
		});
		privacyLink.setAttribute('target', '_blank');
		privacyLink.setAttribute('rel', 'noopener noreferrer');

		legalRow.createSpan({ cls: 'footer-sep', text: '•' });

		const termsLink = legalRow.createEl('a', {
			cls: 'confitext-footer-link',
			text: 'Terms of Use',
			href: 'https://github.com/dheeraz101/Confitext/blob/main/TERMS.md'
		});
		termsLink.setAttribute('target', '_blank');
		termsLink.setAttribute('rel', 'noopener noreferrer');

		legalRow.createSpan({ cls: 'footer-sep', text: '•' });

		const githubLink = legalRow.createEl('a', {
			cls: 'confitext-footer-link',
			text: 'GitHub',
			href: 'https://github.com/dheeraz101/Confitext'
		});
		githubLink.setAttribute('target', '_blank');
		githubLink.setAttribute('rel', 'noopener noreferrer');
	}

	async onClose(): Promise<void> {
		// Cleanup if needed
	}
}
