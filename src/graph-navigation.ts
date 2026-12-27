import { App, MarkdownView, Notice, TFile } from 'obsidian';
import { EditorView } from '@codemirror/view';

/** Resolve a link at a CodeMirror position, including aliases and headings. */
export function linkAtPosition(line: string, offset: number): string | null {
	const links = /\[\[([^\]\n]+)\]\]|\[[^\]\n]*\]\(([^)\s]+)\)/gu;
	for (const match of line.matchAll(links)) {
		const start = match.index ?? 0;
		if (offset < start || offset > start + match[0].length) continue;
		const text = (match[1] ?? match[2]).split('|')[0];
		try {
			return decodeURIComponent(text);
		} catch {
			return text;
		}
	}
	return null;
}

/** A short, local visualization for supported internal link clicks. */
export class GraphNavigation {
	private listeners = new Map<Document, (event: MouseEvent) => void>();
	private pending = new Map<Document, () => void>();

	constructor(private app: App, private enabled: () => boolean, private concealLabels: () => boolean) {}

	attach(doc: Document): void {
		if (this.listeners.has(doc)) return;
		const listener = (event: MouseEvent): void => {
			if (!this.enabled() || event.defaultPrevented || event.button !== 0 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
			const node = event.target as Node | null;
			const target = node?.nodeType === 1 ? node as Element : node?.parentElement;
			const link = target?.closest('a.internal-link');
			let linktext = link?.getAttribute('data-href') || link?.getAttribute('href') || null;
			if (!linktext && target?.closest('.cm-hmd-internal-link, .cm-link, .cm-underline')) {
				const editor = EditorView.findFromDOM(target as HTMLElement);
				if (editor) {
					try {
						const pos = editor.posAtCoords({ x: event.clientX, y: event.clientY }) ?? editor.posAtDOM(target);
						const line = editor.state.doc.lineAt(pos);
						linktext = linkAtPosition(line.text, pos - line.from);
					} catch {
						return;
					}
				}
			}
			if (!linktext || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(linktext)) return;
			const leaf = this.app.workspace.getLeavesOfType('markdown').find(item =>
				item.view instanceof MarkdownView && item.view.containerEl.contains(target ?? null)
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
			this.show(doc, source.path, destination.path);
			// Start navigation immediately so the transition never delays opening the note.
			void this.app.workspace.openLinkText(linktext, source.path, event.ctrlKey || event.metaKey).catch(() => {
				this.pending.get(doc)?.();
				new Notice('Confitext could not open the link.');
			});
		};
		doc.addEventListener('click', listener, true);
		this.listeners.set(doc, listener);
	}

	/** Preview uses fixed example names and never reads note contents. */
	preview(doc: Document): void {
		if (doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
			new Notice('Graph preview is paused by reduced-motion preferences.');
			return;
		}
		this.show(doc, 'Current note', 'Linked note', true);
	}

	openFromMenu(doc: Document, linktext: string, sourcePath: string): void {
		const path = linktext.split('#')[0];
		const destination = path ? this.app.metadataCache.getFirstLinkpathDest(path, sourcePath) : this.app.vault.getAbstractFileByPath(sourcePath);
		if (!(destination instanceof TFile) || destination.extension !== 'md') return;
		if (!doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) this.show(doc, sourcePath, destination.path);
		void this.app.workspace.openLinkText(linktext, sourcePath, false).catch(() => {
			this.pending.get(doc)?.();
			new Notice('Confitext could not open the link.');
		});
	}

	private show(doc: Document, sourcePath: string, destinationPath: string, sample = false): void {
		const win = doc.defaultView;
		if (!win) return;
		this.pending.get(doc)?.();
		const overlay = doc.body.createDiv({ cls: 'confitext-graph-transition', attr: { 'aria-hidden': 'true' } });
		if (sample) overlay.classList.add('confitext-graph-sample');
		const graph = overlay.createDiv({ cls: 'confitext-graph-scene' });
		const neighbors = (sample ? [] : Object.keys(this.app.metadataCache.resolvedLinks[destinationPath] || {}))
			.filter(p => p !== sourcePath && p !== destinationPath && p.endsWith('.md')).slice(0, 5);
		const paths = [destinationPath, sourcePath, ...neighbors];
		for (let index = 1; index < paths.length; index++) {
			graph.createDiv({ cls: `confitext-graph-edge confitext-graph-edge-${index}` });
		}
		const hidden = !sample && this.concealLabels();
		paths.forEach((path, index) => {
			const label = hidden ? '' : (sample ? path : (this.app.vault.getAbstractFileByPath(path)?.name || ''));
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
		timer = win.setTimeout(cleanup, sample ? 900 : 360);
		this.pending.set(doc, cleanup);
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
