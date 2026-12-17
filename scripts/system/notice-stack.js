const margin = 12;
const gap = 6;
const maxVisible = 5;

function layout(stack, force = false) {
	const players = document.getElementById("players");
	const rect = players?.checkVisibility({
		opacityProperty: true,
		visibilityProperty: true,
	})
		? players.getBoundingClientRect()
		: null;
	const anchored =
		rect?.height &&
		rect.width &&
		rect.top > 0 &&
		rect.top < innerHeight &&
		rect.right > 0 &&
		rect.left < innerWidth;
	const bottom = anchored ? innerHeight - rect.top + gap : margin;
	const left = anchored
		? Math.min(rect.left, innerWidth - stack.offsetWidth - margin)
		: margin;
	const x = `${Math.max(margin, left)}px`;
	const y = `${bottom}px`;
	if (stack.style.left !== x) stack.style.left = x;
	const available = innerHeight - bottom - margin;
	if (
		!force &&
		stack.style.bottom === y &&
		stack.dataset.available === String(available)
	)
		return;
	stack.style.bottom = y;
	stack.dataset.available = String(available);

	// Keep older requests accessible. Hidden cards retain their measurable size.
	let remaining = available;
	const cards = Array.from(stack.children);
	const heights = cards.map((card) => card.getBoundingClientRect().height);
	for (const [index, card] of cards.entries()) {
		remaining -= heights[index];
		const hidden = index >= maxVisible || remaining < 0;
		if (card.inert !== hidden) card.inert = hidden;
		remaining -= gap;
	}
}

export function noticeStack() {
	const existing = document.getElementById("litm-notices");
	if (existing) return existing;

	const stack = document.createElement("div");
	stack.id = "litm-notices";
	document.body.append(stack);

	const update = () => layout(stack);
	const resize = new ResizeObserver((entries) => {
		layout(
			stack,
			entries.some(({ target }) => target === stack),
		);
	});
	resize.observe(stack);
	window.addEventListener("resize", update);

	// Foundry animates max-height, so the list itself reports each size change.
	let players;
	const visibility = new MutationObserver(update);
	const structure = new MutationObserver(() => {
		if (
			players !== document.getElementById("players") ||
			parents.some((node, i) => node.parentElement !== (parents[i + 1] ?? null))
		) {
			bindPlayers();
		}
	});
	const parents = [];

	function bindPlayers() {
		if (players) resize.unobserve(players);
		visibility.disconnect();
		structure.disconnect();
		parents.length = 0;
		players = document.getElementById("players");
		if (players) {
			resize.observe(players);
			for (let node = players; node; node = node.parentElement) {
				parents.push(node);
				visibility.observe(node, {
					attributeFilter: ["class", "style", "hidden"],
				});
				if (node.parentElement)
					structure.observe(node.parentElement, { childList: true });
			}
		} else {
			// Only search the whole tree while the player list is absent.
			structure.observe(document.body, { childList: true, subtree: true });
		}
		update();
	}
	bindPlayers();

	const changes = new MutationObserver((records) => {
		if (!stack.childElementCount) {
			window.removeEventListener("resize", update);
			structure.disconnect();
			visibility.disconnect();
			resize.disconnect();
			changes.disconnect();
			stack.remove();
			return;
		}

		layout(stack, true);
		// Camp refreshes replace existing nodes in place without a new alert.
		const arrived = records.some(
			({ addedNodes, removedNodes }) =>
				!removedNodes.length &&
				Array.from(addedNodes).some(
					(card) => card.parentNode === stack && !card.inert,
				),
		);
		if (!arrived) return;

		// Use Foundry's window order once. Even the previously active sheet
		// must be able to advance its z-index on the next bringToFront().
		stack.style.zIndex = String(++foundry.applications.api.ApplicationV2._maxZ);
		ui.activeWindow = null;
	});
	changes.observe(stack, { childList: true });
	return stack;
}
