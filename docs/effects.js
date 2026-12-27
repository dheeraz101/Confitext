// A fixed, local illustration. This preview never reads the playground input.
(() => {
	const panel = document.getElementById('writing-preview');
	const canvas = document.getElementById('effect-canvas');
	const power = document.getElementById('effect-low-power');
	const replay = document.getElementById('writing-replay');
	const buttons = document.querySelectorAll('[data-writing-effect]');
	if (!panel || !canvas || !power || !replay) return;
	const ctx = canvas.getContext('2d');
	if (!ctx) return;
	const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
	const noiseGrid = new Float32Array(64 * 64);
	let seed = 1423;
	for (let i = 0; i < noiseGrid.length; i++) {
		seed = (seed * 16807) % 2147483647;
		noiseGrid[i] = seed / 2147483647;
	}
	function noise(x, y) {
		const ix = Math.floor(x), iy = Math.floor(y);
		let fx = x - ix, fy = y - iy;
		fx = fx * fx * (3 - 2 * fx);
		fy = fy * fy * (3 - 2 * fy);
		const at = (a, b) => noiseGrid[(a & 63) + ((b & 63) << 6)];
		return (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) +
			(at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
	}
	let effect = 'live-fire', visible = true, frame = 0, last = 0, start = 0, image, finish;
	function resize() {
		canvas.width = power.checked ? 160 : 320;
		canvas.height = power.checked ? 80 : 160;
		image = ctx.createImageData(canvas.width, canvas.height);
	}
	function draw(time) {
		frame = 0;
		if (!visible || document.hidden) return;
		const interval = power.checked ? 83 : 40;
		if (time - last >= interval || !last) {
			last = time;
			const t = reduced.matches ? 0 : (time - start) / 1000;
			const fire = effect.includes('fire');
			const w = canvas.width, h = canvas.height, pixels = image.data;
			for (let y = 0; y < h; y++) {
				for (let x = 0; x < w; x++) {
					const i = (y * w + x) * 4, u = x / w, v = y / h;
					if (fire) {
						const bend = Math.sin(v * 9 + t * 2) * 0.045;
						const n = noise((u + bend) * 12, v * 5 + t * 1.7) * 0.68 +
							noise(u * 27 - t * 0.2, v * 11 + t * 2.8) * 0.32;
						const heat = Math.max(0, Math.min(1, (n * 0.65 + v * 0.7 - 0.57) * 2.1));
						pixels[i] = 255;
						pixels[i + 1] = Math.min(245, 35 + heat * 215);
						pixels[i + 2] = heat * heat * 135;
						pixels[i + 3] = heat * 225;
					} else {
						const wave = Math.sin(u * 21 + v * 11 + t * 1.8) +
							Math.sin(u * 34 - v * 15 - t * 1.2) +
							Math.sin(u * 12 + v * 23 + t);
						const light = Math.max(0, 1 - Math.abs(wave) * 2.3);
						pixels[i] = 24 + light * 125;
						pixels[i + 1] = 110 + light * 125;
						pixels[i + 2] = 200 + light * 55;
						pixels[i + 3] = 35 + light * 175;
					}
				}
			}
			ctx.putImageData(image, 0, 0);
			const count = power.checked ? 8 : 28;
			for (let i = 0; i < count; i++) {
				const p = (i * 0.6180339 + t * (0.19 + (i % 5) * 0.035)) % 1;
				const x = ((i * 0.381966) % 1) * w + Math.sin(p * 8 + i) * 7;
				const y = fire ? h - p * h : p * h;
				ctx.globalAlpha = Math.sin(p * Math.PI) * 0.9;
				ctx.fillStyle = fire ? '#ffdb82' : '#bdefff';
				ctx.beginPath();
				ctx.ellipse(x, y, fire ? 1 : 1.6, fire ? 2 : 3.2, 0, 0, Math.PI * 2);
				ctx.fill();
			}
			ctx.globalAlpha = 1;
		}
		if (!reduced.matches && (effect.startsWith('live-') || time - start < 1500)) {
			frame = requestAnimationFrame(draw);
		}
	}
	function restart() {
		if (frame) cancelAnimationFrame(frame);
		clearTimeout(finish);
		panel.classList.remove('is-playing');
		// Restart the short typography animation on explicit replays.
		if (!effect.startsWith('live-')) void panel.offsetWidth;
		panel.classList.add('is-playing');
		if (!effect.startsWith('live-')) finish = setTimeout(() => panel.classList.remove('is-playing'), 1500);
		frame = 0;
		last = 0;
		start = performance.now();
		if (effect.startsWith('live-') && visible && !document.hidden) frame = requestAnimationFrame(draw);
	}
	function select(next) {
		effect = next;
		panel.dataset.effect = next;
		buttons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.writingEffect === next)));
		restart();
	}
	buttons.forEach(button => button.addEventListener('click', () => select(button.dataset.writingEffect)));
	replay.addEventListener('click', restart);
	power.addEventListener('change', () => { resize(); restart(); });
	reduced.addEventListener('change', restart);
	document.addEventListener('visibilitychange', restart);
	if ('IntersectionObserver' in window) {
		new IntersectionObserver(entries => {
			visible = entries[0].isIntersecting;
			restart();
		}).observe(panel);
	}
	resize();
	restart();
})();
