// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, MarkdownView, TFile } from 'obsidian';
import { EditorView } from '@codemirror/view';
import { GraphNavigation, linkAtPosition } from '../src/graph-navigation';

vi.mock('obsidian', () => ({
	MarkdownView: class {},
	TFile: class {},
	Notice: class {}
}));

describe('Graph navigation', () => {
	it('resolves editor wikilinks and Markdown links at the clicked position', () => {
		expect(linkAtPosition('See [[Project#Plan|the plan]] here', 12)).toBe('Project#Plan');
		expect(linkAtPosition('See [the plan](Project%20Notes#Plan)', 20)).toBe('Project Notes#Plan');
		expect(linkAtPosition('See [[#Heading]]', 9)).toBe('#Heading');
		expect(linkAtPosition('No link here', 4)).toBeNull();
	});

	let navigation: GraphNavigation;
	let link: HTMLAnchorElement;
	let open: ReturnType<typeof vi.fn>;
	let conceal: boolean;

	beforeEach(() => {
		vi.useFakeTimers();
		Object.defineProperty(HTMLElement.prototype, 'createDiv', {
			configurable: true,
			value(this: HTMLElement, options: { cls: string; text?: string; attr?: Record<string, string> }) {
				const el = document.createElement('div');
				el.className = options.cls;
				el.textContent = options.text || '';
				for (const [key, value] of Object.entries(options.attr || {})) el.setAttribute(key, value);
				this.appendChild(el);
				return el;
			}
		});
		const container = document.createElement('div');
		link = document.createElement('a');
		link.className = 'internal-link';
		link.setAttribute('data-href', 'Destination#Heading');
		container.appendChild(link);
		document.body.appendChild(container);
		const source = Object.assign(Object.create(TFile.prototype), { path: 'Source.md', name: 'Source.md', extension: 'md' });
		const destination = Object.assign(Object.create(TFile.prototype), { path: 'Destination.md', name: 'Destination.md', extension: 'md' });
		const view = Object.assign(Object.create(MarkdownView.prototype), { containerEl: container, file: source });
		open = vi.fn().mockResolvedValue(undefined);
		conceal = true;
		const app = {
			workspace: { getLeavesOfType: () => [{ view }], openLinkText: open },
			metadataCache: { getFirstLinkpathDest: () => destination, resolvedLinks: {} },
			vault: { getAbstractFileByPath: (path: string) => path === source.path ? source : destination }
		} as unknown as App;
		navigation = new GraphNavigation(app, () => true, () => conceal);
		navigation.attach(document);
	});

	afterEach(() => {
		navigation.destroy();
		document.body.replaceChildren();
		Reflect.deleteProperty(HTMLElement.prototype, 'createDiv');
		vi.useRealTimers();
	});

	it('conceals labels and opens the resolved link after the transition', () => {
		link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		const graph = document.querySelector('.confitext-graph-transition');
		expect(graph).not.toBeNull();
		expect(graph?.textContent).toBe('');
		expect(open).toHaveBeenCalledWith('Destination#Heading', 'Source.md', false);
		vi.advanceTimersByTime(360);
		expect(document.querySelector('.confitext-graph-transition')).toBeNull();
	});

	it('preserves new-tab clicks and cancels the visual overlay', () => {
		link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
		expect(document.querySelector('.confitext-graph-transition')).toBeNull();
		conceal = false;
		const modified = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
		link.dispatchEvent(modified);
		expect(modified.defaultPrevented).toBe(false);
		expect(open).not.toHaveBeenCalled();
		link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		expect(document.querySelector('.confitext-graph-transition')?.textContent).toContain('Destination.md');
		expect(open).toHaveBeenCalledWith('Destination#Heading', 'Source.md', false);
		navigation.cancel();
		vi.advanceTimersByTime(500);
		expect(open).toHaveBeenCalledTimes(1);
		expect(document.querySelector('.confitext-graph-transition')).toBeNull();
	});

	it('transitions from an editor link without delaying navigation', () => {
		const editor = new EditorView({ doc: '[[Destination#Heading]]', parent: link.parentElement! });
		try {
			const line = editor.dom.querySelector('.cm-line') as HTMLElement;
			line.classList.add('cm-hmd-internal-link');
			vi.spyOn(editor, 'posAtCoords').mockReturnValue(5);
			line.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
			expect(open).toHaveBeenCalledWith('Destination#Heading', 'Source.md', false);
			expect(document.querySelector('.confitext-graph-transition')).not.toBeNull();
		} finally {
			editor.destroy();
		}
	});
});
