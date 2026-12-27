interface SettingsReader {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
}

/** Verify ambiguous null results before allowing defaults to be saved. */
export async function resolveStoredSettings(
	raw: unknown, adapter: SettingsReader, path: string, hadPreviousSettings: boolean
): Promise<Record<string, unknown> | null> {
	if (raw === null) {
		if (await adapter.exists(path)) {
			raw = JSON.parse(await adapter.read(path)) as unknown;
			if (raw === null) throw new Error('Saved settings are invalid.');
		} else if (hadPreviousSettings) {
			throw new Error('Previously saved settings are unavailable.');
		}
	}
	if (raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) {
		throw new Error('Settings could not be read.');
	}
	return raw as Record<string, unknown> | null;
}
