// Small, dependency-free spinner component shared by the static website pages.
(function (global) {
	function create() {
		const loader = document.createElement('div');
		loader.className = 'cupertino-loader';
		loader.id = 'cupertino-loader';
		loader.setAttribute('role', 'status');
		loader.setAttribute('aria-label', 'Loading Confitext');

		const spinner = document.createElement('div');
		spinner.className = 'cupertino-spinner';
		spinner.setAttribute('aria-hidden', 'true');
		loader.appendChild(spinner);
		return loader;
	}

	function mount() {
		let loader = document.getElementById('cupertino-loader');
		if (!loader) {
			loader = create();
			document.body.prepend(loader);
		}
		return loader;
	}

	function dismiss() {
		const loader = document.getElementById('cupertino-loader');
		if (!loader) return;
		loader.classList.add('is-hidden');
		global.setTimeout(() => loader.remove(), 400);
	}

	global.ConfitextSpinner = { mount, dismiss };
	mount();
})(window);
