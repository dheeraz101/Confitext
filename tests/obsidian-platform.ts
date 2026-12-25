import { StateField } from '@codemirror/state';

export const Platform = {
	isDesktop: true,
	isMobile: false,
	isDesktopApp: true,
	isMobileApp: false,
	isIosApp: false,
	isAndroidApp: false,
	isPhone: false,
	isTablet: false,
	isMacOS: false,
	isWin: true,
	isLinux: false,
	isSafari: false
};

export class Modal {
	constructor(readonly app: unknown) {}

	open(): void {}

	close(): void {}

	setTitle(_title: string): void {}
}

export class Setting {}

export class SettingPage {}

export class PluginSettingTab {}

export class ButtonComponent {}

export class ExtraButtonComponent {}

export class TFile {}

export class FuzzySuggestModal<T> extends Modal {
	static lastOpened: FuzzySuggestModal<unknown> | null = null;

	setPlaceholder(_placeholder: string): void {}

	open(): void {
		FuzzySuggestModal.lastOpened = this as unknown as FuzzySuggestModal<unknown>;
	}

	getItems(): T[] {
		return [];
	}

	getItemText(item: T): string {
		return String(item);
	}

	onChooseItem(_item: T, _evt: MouseEvent | KeyboardEvent): void {}
}

export class Notice {
	static messages: string[] = [];

	constructor(message: string | DocumentFragment) {
		if (typeof message === 'string') Notice.messages.push(message);
	}
}

export const editorInfoField = StateField.define<{ file?: { path: string } | null }>({
	create() {
		return { file: null };
	},
	update(value) {
		return value;
	}
});
