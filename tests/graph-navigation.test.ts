// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, MarkdownView, TFile } from 'obsidian';
import { GraphNavigation } from '../src/graph-navigation';

vi.mock('obsidian', () => ({
	MarkdownView: class {},
	TFile: class {},
	Notice: class {}
}));

describe('Graph navigation', () => {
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
		expect(open).not.toHaveBeenCalled();
		vi.advanceTimersByTime(440);
		expect(open).toHaveBeenCalledWith('Destination#Heading', 'Source.md', false);
		expect(document.querySelector('.confitext-graph-transition')).toBeNull();
	});

	it('leaves modified clicks alone and cancels pending navigation', () => {
		link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
		expect(document.querySelector('.confitext-graph-transition')).toBeNull();
		conceal = false;
		link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
		expect(document.querySelector('.confitext-graph-transition')?.textContent).toContain('Destination.md');
		navigation.cancel();
		vi.advanceTimersByTime(500);
		expect(open).not.toHaveBeenCalled();
	});
});
