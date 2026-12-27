import { App, MarkdownView, Notice, TFile } from 'obsidian';

/** A short, local visualization for supported internal link clicks. */
export class GraphNavigation {
	private listeners = new Map<Document, (event: MouseEvent) => void>();
	private pending = new Map<Document, () => void>();

	constructor(private app: App, private enabled: () => boolean, private concealLabels: () => boolean) {}

	attach(doc: Document): void {
		if (this.listeners.has(doc)) return;
		const listener = (event: MouseEvent): void => {
			if (!this.enabled() || event.defaultPrevented || event.button !== 0 ||
				event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
			const target = event.target as Element | null;
			const link = target?.closest?.('a.internal-link') as HTMLAnchorElement | null;
			if (!link) return;
			const linktext = link.getAttribute('data-href') || link.getAttribute('href');
			if (!linktext || /^(?:https?:|obsidian:|\/\/)/i.test(linktext)) return;
			const leaf = this.app.workspace.getLeavesOfType('markdown').find(item =>
				item.view instanceof MarkdownView && item.view.containerEl.contains(link)
			);
			if (!leaf || !(leaf.view instanceof MarkdownView) || !leaf.view.file) return;
			const source = leaf.view.file;
			const path = linktext.split('#')[0];
			const destination = path ? this.app.metadataCache.getFirstLinkpathDest(path, source.path) : source;
			if (!(destination instanceof TFile) || destination.extension !== 'md') return;
			const win = doc.defaultView;
			if (!win || win.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			this.pending.get(doc)?.();
			const overlay = doc.body.createDiv({ cls: 'confitext-graph-transition', attr: { 'aria-hidden': 'true' } });
			const graph = overlay.createDiv({ cls: 'confitext-graph-scene' });
			const neighbors = Object.keys(this.app.metadataCache.resolvedLinks[destination.path] || {})
				.filter(p => p !== source.path && p !== destination.path && p.endsWith('.md')).slice(0, 5);
			const paths = [destination.path, source.path, ...neighbors];
			for (let index = 1; index < paths.length; index++) {
				graph.createDiv({ cls: `confitext-graph-edge confitext-graph-edge-${index}` });
			}
			const hidden = this.concealLabels();
			paths.forEach((path, index) => {
				const label = hidden ? '' : (this.app.vault.getAbstractFileByPath(path)?.name || '');
				graph.createDiv({
					cls: `confitext-graph-node confitext-graph-node-${index}`,
					text: label
				});
			});
			let timer: number;
			const cleanup = (): void => {
				win.clearTimeout(timer);
				overlay.remove();
				doc.removeEventListener('keydown', onKey, true);
				this.pending.delete(doc);
			};
			const onKey = (key: KeyboardEvent): void => {
				if (key.key === 'Escape') cleanup();
			};
			doc.addEventListener('keydown', onKey, true);
			timer = win.setTimeout(() => {
				cleanup();
				void this.app.workspace.openLinkText(linktext, source.path, false).catch(() => {
					new Notice('Confitext could not open the link.');
				});
			}, 440);
			this.pending.set(doc, cleanup);
		};
		doc.addEventListener('click', listener, true);
		this.listeners.set(doc, listener);
	}

	detach(doc: Document): void {
		this.pending.get(doc)?.();
		const listener = this.listeners.get(doc);
		if (listener) doc.removeEventListener('click', listener, true);
		this.listeners.delete(doc);
	}

	destroy(): void {
		for (const doc of this.listeners.keys()) this.detach(doc);
	}

	cancel(): void {
		for (const cleanup of this.pending.values()) cleanup();
	}
}
