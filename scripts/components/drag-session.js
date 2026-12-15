/** Limit a drag handler to the local operation that started it, even if dragend is lost. */
export function createDragSession(signal, onClear) {
	let active;
	function clear() {
		if (!active) return;
		active.controller.abort();
		active = null;
		onClear();
	}
	signal.addEventListener("abort", clear, { once: true });
	return {
		clear,
		start(event) {
			clear();
			if (event.defaultPrevented || signal.aborted) return;
			// Only types, not payload values, are readable during protected dragover.
			const type = `application/x-litm-drag-${foundry.utils.randomID().toLowerCase()}`;
			event.dataTransfer.setData(type, "1");
			const controller = new AbortController();
			active = { type, controller };
			const doc = event.target.ownerDocument;
			const options = { capture: true, signal: controller.signal };
			for (const name of ["dragstart", "dragend", "pointerdown"])
				doc.addEventListener(name, clear, options);
			doc.addEventListener(
				"keydown",
				(key) => {
					if (key.key === "Escape") clear();
				},
				options,
			);
			doc.addEventListener(
				"drop",
				() => {
					// Let the destination consume the drop before cleaning up.
					setTimeout(() => {
						if (active?.controller === controller) clear();
					}, 0);
				},
				options,
			);
			queueMicrotask(() => {
				if (event.defaultPrevented && active?.controller === controller)
					clear();
			});
		},
		matches(event) {
			if (active && event.dataTransfer?.types.includes(active.type))
				return true;
			clear();
			return false;
		},
	};
}
