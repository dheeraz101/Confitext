// Bounded timing samples contain no note text or paths.
const samples: number[] = [];

export function recordAnimationCost(milliseconds: number): void {
	if (!Number.isFinite(milliseconds) || milliseconds < 0) return;
	samples.push(milliseconds);
	if (samples.length > 120) samples.shift();
}

export function getAnimationDiagnostics(): { count: number; average: number; maximum: number } {
	return {
		count: samples.length,
		average: samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : 0,
		maximum: samples.length ? Math.max(...samples) : 0
	};
}
