import { readFileSync } from 'node:fs';

const version = process.argv[2];
const lines = readFileSync('CHANGELOG.md', 'utf8').split(/\r?\n/);
const start = lines.findIndex(line => line.startsWith(`## [${version}] `));
if (!version || start < 0) {
	console.error('No changelog section found for the release version.');
	process.exit(1);
}
const next = lines.findIndex((line, index) => index > start && line.startsWith('## ['));
process.stdout.write(lines.slice(start, next < 0 ? undefined : next).join('\n').trim() + '\n');
