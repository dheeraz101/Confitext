import { describe, expect, it } from 'vitest';
import { ConfitextSettingTab } from '../src/settings';
import { DEFAULT_SETTINGS } from '../src/types';
import { TFile } from 'obsidian';

describe('settings definition cache', () => {
	it('reuses definitions until the revision, mode or active note changes', () => {
		let file: TFile | null = null;
		const metadata = { frontmatter: { 'confitext-masked-words': ['first'] } };
		const plugin = { settings: { ...DEFAULT_SETTINGS }, settingsRevision: 0, currentMode: 'masking', manifest: { version: '2.13.0' } };
		const tab = Object.assign(Object.create(ConfitextSettingTab.prototype) as ConfitextSettingTab, {
			plugin, app: { workspace: { getActiveFile: () => file }, metadataCache: { getFileCache: () => metadata } }
		});
		const first = tab.getSettingDefinitions();
		expect(tab.getSettingDefinitions()).toBe(first);
		plugin.settingsRevision++;
		const second = tab.getSettingDefinitions();
		expect(second).not.toBe(first);
		plugin.currentMode = 'revealed';
		expect(tab.getSettingDefinitions()).not.toBe(second);
		file = Object.assign(new TFile(), { path: 'Example.md' });
		const noteDefinitions = tab.getSettingDefinitions();
		expect(tab.getSettingDefinitions()).toBe(noteDefinitions);
		metadata.frontmatter['confitext-masked-words'].push('second');
		expect(tab.getSettingDefinitions()).not.toBe(noteDefinitions);
	});
});
