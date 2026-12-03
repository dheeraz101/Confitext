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

export const editorInfoField = StateField.define<{ file?: { path: string } | null }>({
	create() {
		return { file: null };
	},
	update(value) {
		return value;
	}
});
