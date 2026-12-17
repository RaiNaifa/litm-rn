import { createDragSession } from "../components/drag-session.js";
import { ReferenceHandbook } from "./reference-handbook.js";

const tabs = {
	scene: "Litm.ui.ribbon-scene",
	story: "Litm.ui.ribbon-story",
	fellowship: "Litm.other.fellowship",
};

let ribbon;

function createRibbon(host, manager) {
	let tab = "scene";
	let collapsed = true;
	let expanded = false;
	let toolsOpen = false;
	let pendingEdit;
	let context;
	let version = 0;

	const root = document.createElement("section");
	root.className = "litm litm--tag-ribbon";
	const nav = document.createElement("nav");
	const body = document.createElement("div");
	const toolbar = document.createElement("div");
	toolbar.className = "litm--ribbon-tools litm--tm-btn-row";
	const popup = document.createElement("aside");
	popup.className = "litm--ribbon-popup";
	popup.hidden = true;
	const panel = document.createElement("div");
	panel.append(toolbar, body);
	root.append(nav, panel, popup);
	host.prepend(root);

	function button(label, handler) {
		const el = document.createElement("button");
		el.type = "button";
		el.textContent = label;
		el.addEventListener("click", handler);
		return el;
	}

	const roll = button("", () => {
		if (game.user.isGM) {
			const dialog = game.litm.gmRollDialog;
			if (dialog?.rendered) return dialog.bringToFront();
			return game.litm.LitmRollDialog.toggleGmDialog();
		}
		const sheet = game.user.character?.sheet;
		if (sheet?.renderRollDialog) return sheet.renderRollDialog();
		ui.notifications.warn("Litm.ui.warn-no-character", { localize: true });
	});
	roll.innerHTML = '<i class="fas fa-dice"></i>';
	roll.dataset.tooltipText = game.i18n.localize("Litm.ui.dice-roller");
	roll.setAttribute("aria-label", roll.dataset.tooltipText);
	const handbook = button("", () => ReferenceHandbook.open());
	handbook.innerHTML = '<i class="fas fa-clipboard-question"></i>';
	handbook.dataset.tooltipText = game.i18n.localize(
		"Litm.reference.short-title",
	);
	handbook.setAttribute("aria-label", handbook.dataset.tooltipText);
	nav.append(roll, handbook);
	for (const [id, key] of Object.entries(tabs)) {
		const el = button(game.i18n.localize(key), () => {
			pendingEdit = null;
			tab = id;
			expanded = false;
			render();
		});
		el.dataset.tab = id;
		el.dataset.section = id;
		nav.append(el);
	}
	const toolsButton = button("", () => {
		if (tab === "fellowship") return manager["open-camp"]();
		toolsOpen = !toolsOpen;
		updateTools();
	});
	nav.append(toolsButton);
	function tool(action, icon, key, show, actorGroup = false) {
		const el = button("", (event) => {
			const section = tab;
			const command = action.replace("{tab}", section);
			return manager[command](event, el, { section }, (id) => {
				pendingEdit = {
					section,
					id,
					source:
						section === "scene" ? context.sceneId : context.storyProfileId,
				};
			});
		});
		const mark = document.createElement("span");
		mark.className = icon;
		el.append(mark);
		el.dataset.show = show;
		el.dataset.key = key;
		if (actorGroup) el.classList.add("litm--ribbon-actor-tool");
		toolbar.append(el);
	}
	for (const type of ["tag", "status", "might", "limit", "story-theme"])
		tool(
			`add-${type}`,
			`litm--tm-add-icon litm--tm-add-icon-${type}`,
			`Litm.ui.add-${type}`,
			type === "story-theme" ? "story" : "all",
		);
	tool(
		"clear-{tab}-tags",
		"fas fa-eraser",
		"Litm.ui.ribbon-clear-{tab}-tags",
		"gm",
	);
	tool(
		"add-all-tokens",
		"fas fa-users",
		"Litm.ui.add-all-tokens",
		"scene-gm",
		true,
	);
	tool(
		"clear-{tab}-actors",
		"fas fa-eraser",
		"Litm.ui.ribbon-clear-{tab}-actors",
		"gm",
	);

	function updateTools() {
		const camp = tab === "fellowship";
		toolsButton.hidden =
			collapsed || (camp && context.isGM && !context.activeFellowship);
		toolsButton.innerHTML = camp
			? '<i class="fas fa-campground"></i>'
			: '<i class="fas fa-tools"></i>';
		const label = game.i18n.localize(
			camp
				? !context.isGM || context.activeFellowship?.campActive
					? "Litm.camp.open"
					: "Litm.camp.open-setup"
				: "Litm.ui.ribbon-tools",
		);
		toolsButton.dataset.tooltipText = label;
		toolsButton.setAttribute("aria-label", label);
		if (camp) toolsButton.removeAttribute("aria-expanded");
		else toolsButton.setAttribute("aria-expanded", String(toolsOpen));
		toolbar.hidden = collapsed || camp || !toolsOpen;
		for (const el of toolbar.children) {
			const show = el.dataset.show;
			el.hidden =
				(show.includes("gm") && !context.isGM) ||
				(show === "story" && tab !== "story") ||
				(show === "scene-gm" && tab !== "scene");
			const title = game.i18n.localize(el.dataset.key.replace("{tab}", tab));
			el.dataset.tooltipText = title;
			el.setAttribute("aria-label", title);
		}
	}

	const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
	let panelMotion;
	let opening = false;
	const folded = {
		opacity: 0,
		transform: "translateY(-4px)",
		clipPath: "inset(0 0 85% 0)",
	};
	const unfolded = {
		opacity: 1,
		transform: "translateY(0)",
		clipPath: "inset(0)",
	};

	const toggle = button("", () => {
		const width = panel.offsetWidth;
		const visible = getComputedStyle(panel);
		const start = {
			opacity: visible.opacity,
			transform: visible.transform,
			clipPath: visible.clipPath,
		};
		panelMotion?.cancel();
		panelMotion = null;
		panel.classList.remove("litm--ribbon-closing");
		collapsed = !collapsed;
		opening = !collapsed && !reducedMotion.matches;
		if (
			collapsed &&
			width &&
			body.childElementCount &&
			!reducedMotion.matches
		) {
			panel.style.setProperty("--ribbon-closing-width", `${width}px`);
			panel.classList.add("litm--ribbon-closing");
			panelMotion = panel.animate([start, folded], {
				duration: 95,
				easing: "ease-in",
			});
			panelMotion.onfinish = () => {
				panelMotion = null;
				panel.classList.remove("litm--ribbon-closing");
				panel.hidden = true;
				body.replaceChildren();
				updateTools();
			};
		}
		render();
	});
	nav.append(toggle);

	function layout() {
		const tags = body.querySelector(".litm--ribbon-tags");
		if (!tags) return;
		const items = [
			...tags.querySelectorAll(
				":scope > [data-tag-id], :scope > .litm--ribbon-theme",
			),
		];
		for (const item of items) item.hidden = false;
		const more = body.querySelector(".litm--ribbon-more");
		more.hidden = true;
		const lines = new Set();
		const overflow = items.filter((item) => {
			lines.add(item.offsetTop);
			return lines.size > 2;
		});
		if (!expanded) for (const item of overflow) item.hidden = true;
		if (overflow.length) {
			more.hidden = false;
			more.textContent = expanded
				? game.i18n.localize("Litm.ui.ribbon-collapse")
				: game.i18n.format("Litm.ui.ribbon-more", { count: overflow.length });
		}
	}

	const resize = new ResizeObserver(layout);
	resize.observe(root);
	const events = new AbortController();
	let cards = new Map();
	let currentKey;
	let pinnedKey;
	let draggedStatus;
	const statusDrag = createDragSession(events.signal, () => {
		draggedStatus = null;
	});
	let leaveTimer;
	function markPinnedAnchor() {
		for (const anchor of body.querySelectorAll("[data-ribbon-key]")) {
			anchor.toggleAttribute(
				"data-ribbon-pinned",
				anchor.dataset.ribbonKey === pinnedKey,
			);
		}
	}
	function closeCard() {
		clearTimeout(leaveTimer);
		pinnedKey = null;
		markPinnedAnchor();
		currentKey = null;
		popup.hidden = true;
		popup.replaceChildren();
	}
	function refreshCard() {
		const next = cards.get(currentKey)?.cloneNode(true);
		if (!next) return closeCard();
		popup.toggleAttribute(
			"data-private-actor",
			next.hasAttribute("data-private-actor"),
		);
		if (currentKey !== pinnedKey)
			next.querySelector(".litm--tm-btn-row")?.remove();
		else {
			next.querySelector("small").textContent = game.i18n.localize(
				next.hasAttribute("data-limit-id")
					? "Litm.ui.ribbon-limit-unpin-hint"
					: "Litm.ui.ribbon-card-unpin-hint",
			);
			const close = document.createElement("button");
			close.type = "button";
			close.innerHTML = '<i class="fas fa-xmark" aria-hidden="true"></i>';
			close.dataset.closeCard = "";
			close.dataset.tooltipText = game.i18n.localize("Close");
			close.setAttribute("aria-label", close.dataset.tooltipText);
			next.querySelector("strong").append(close);
		}
		const current = popup.firstElementChild;
		if (current?.dataset.cardKey === currentKey) {
			if (!manager.refreshRibbonEditor(current, next))
				current.replaceChildren(...next.children);
		} else popup.replaceChildren(next);
	}
	function showCard(anchor, togglePin) {
		clearTimeout(leaveTimer);
		currentKey = anchor.dataset.ribbonKey;
		if (togglePin) {
			pinnedKey = pinnedKey === currentKey ? null : currentKey;
			markPinnedAnchor();
		}
		popup.hidden = false;
		popup.classList.toggle("pinned", Boolean(pinnedKey));
		refreshCard();
		if (!pinnedKey) {
			const bounds = anchor.getBoundingClientRect();
			const parent = root.getBoundingClientRect();
			const left = Math.max(
				0,
				Math.min(bounds.left, innerWidth - popup.offsetWidth),
			);
			popup.style.setProperty("--preview-left", `${left - parent.left}px`);
			popup.style.setProperty(
				"--preview-top",
				`${bounds.bottom - parent.top}px`,
			);
		}
	}
	function scheduleClose() {
		clearTimeout(leaveTimer);
		leaveTimer = setTimeout(() => {
			if (
				!draggedStatus &&
				!popup.matches(":hover") &&
				!popup.querySelector('[contenteditable="plaintext-only"]:focus') &&
				!document.querySelector(".litm--character-tag-menu")
			) {
				if (pinnedKey && cards.has(pinnedKey)) {
					if (currentKey !== pinnedKey) {
						currentKey = pinnedKey;
						refreshCard();
					}
				} else closeCard();
			}
		}, 250);
	}
	body.addEventListener("pointerover", (event) => {
		const anchor = event.target.closest("[data-ribbon-key]");
		if (!anchor || draggedStatus) return;
		clearTimeout(leaveTimer);
		if (anchor.dataset.ribbonKey !== currentKey) showCard(anchor, false);
	});
	body.addEventListener("pointerout", (event) => {
		const anchor = event.target.closest("[data-ribbon-key]");
		if (anchor && !anchor.contains(event.relatedTarget)) scheduleClose();
	});
	popup.addEventListener("pointerenter", () => clearTimeout(leaveTimer));
	popup.addEventListener("pointerleave", scheduleClose);

	if (game.user.isGM)
		new foundry.applications.ux.ContextMenu(
			body,
			".litm--ribbon-theme",
			[
				{
					name: "Litm.ui.remove",
					icon: '<i class="fas fa-trash"></i>',
					callback: (el) => manager["remove-story-theme"](null, el, el.dataset),
				},
			],
			{ fixed: true, jQuery: false },
		);

	body.addEventListener(
		"contextmenu",
		(event) => {
			const anchor = event.target.closest("[data-ribbon-key]");
			if (!anchor || event.shiftKey || anchor.dataset.tagType === "limit")
				return;
			event.preventDefault();
			event.stopImmediatePropagation();
			showCard(anchor, true);
		},
		true,
	);
	function onSelect(event) {
		if (
			event.target.isContentEditable ||
			event.target.closest("litm-roll-direction")
		)
			return;
		const target = event.target
			.closest("[data-tag-id]")
			?.querySelector(".litm--tm-tag-name[data-action]");
		const action = target?.dataset.action;
		if (action === "select" || action === "player-select")
			manager[action](event, target, target.dataset);
	}
	body.addEventListener("click", (event) => {
		const anchor = event.target.closest("[data-ribbon-key]");
		if (anchor?.matches(".litm--ribbon-theme"))
			return manager["open-story-theme"](event, anchor, anchor.dataset);
		if (anchor?.matches(".litm--ribbon-portrait"))
			return manager["open-sheet"](event, anchor, anchor.dataset);
		if (anchor) return showCard(anchor, anchor.dataset.tagType === "limit");
		if (event.target.closest(".litm--ribbon-fellowship"))
			return manager["open-fellowship"]();
		onSelect(event);
	});
	popup.addEventListener("click", (event) => {
		if (event.target.closest("[data-close-card]")) return closeCard();
		const control = event.target.closest(
			".litm--tm-btn-row button[data-action]",
		);
		if (control && currentKey === pinnedKey) {
			const cardKey = currentKey;
			return manager[control.dataset.action](
				event,
				control,
				control.dataset,
				(id) => {
					pendingEdit = { cardKey, id };
				},
			);
		}
		onSelect(event);
	});

	let highlighted;
	function handleTagEvent(event) {
		const surface = event.target.closest(
			".litm--ribbon-card, .litm--tag-ribbon",
		);
		if (highlighted && ["dragover", "drop", "dragend"].includes(event.type)) {
			highlighted.classList.remove(
				"litm--tm-drag-over-before",
				"litm--tm-drag-over-after",
				"litm--tm-drag-over",
			);
			highlighted = null;
		}
		if (event.type === "dragend") {
			statusDrag.clear();
			event.target
				.closest("[data-tag-id]")
				?.classList.remove("litm--tm-dragging");
		}
		if (
			!surface ||
			(surface === root &&
				!event.target.closest(
					'.litm--ribbon-tags, .litm--ribbon-portrait, [data-tab][aria-pressed="true"]',
				))
		)
			return;
		if (
			["drop", "dragover"].includes(event.type) &&
			event.target.closest('[data-section="fellowship"]')
		)
			return;
		manager.handleRibbonTagEvent(event);
		if (event.type === "dragstart" && !event.defaultPrevented) {
			const row = event.target.closest('[data-tag-type="status"]');
			const limit = row?.closest(".litm--ribbon-card[data-limit-id]");
			if (limit) {
				event.dataTransfer.effectAllowed = "copyMove";
				statusDrag.start(event);
				draggedStatus = {
					ref: row.dataset.ref,
					id: row.dataset.tagId,
					limitId: limit.dataset.limitId,
				};
			}
		}
		if (event.type === "dragover")
			highlighted = surface.querySelector(
				".litm--tm-drag-over-before, .litm--tm-drag-over-after, .litm--tm-drag-over",
			);
	}
	for (const type of [
		"contextmenu",
		"dragstart",
		"dragend",
		"dragover",
		"drop",
	])
		document.addEventListener(type, handleTagEvent, { signal: events.signal });
	for (const type of ["dragover", "drop"]) {
		document.addEventListener(
			type,
			(event) => {
				if (
					!draggedStatus ||
					!statusDrag.matches(event) ||
					popup.contains(event.target)
				)
					return;
				const { left, right, top, bottom } = popup.getBoundingClientRect();
				if (
					event.clientX >= left &&
					event.clientX <= right &&
					event.clientY >= top &&
					event.clientY <= bottom
				)
					return;
				event.preventDefault();
				event.stopPropagation();
				event.dataTransfer.dropEffect = "move";
				if (type === "drop") {
					const { ref, limitId, id } = draggedStatus;
					statusDrag.clear();
					manager.detachRibbonStatus(ref, limitId, id);
					scheduleClose();
				}
			},
			{ capture: true, signal: events.signal },
		);
	}

	async function render() {
		const current = ++version;

		root.classList.toggle("collapsed", collapsed);
		for (const el of nav.querySelectorAll("[data-tab]")) {
			el.hidden = collapsed;
			el.setAttribute("aria-pressed", String(el.dataset.tab === tab));
		}
		toggle.innerHTML = collapsed
			? '<i class="fas fa-tags"></i><i class="fas fa-chevron-down"></i>'
			: '<i class="fas fa-chevron-up"></i>';
		toggle.dataset.tooltipText = game.i18n.localize(
			collapsed ? "Litm.ui.tag-manager" : "Litm.ui.ribbon-collapse",
		);
		toggle.setAttribute("aria-label", toggle.dataset.tooltipText);
		toggle.setAttribute("aria-expanded", String(!collapsed));
		panel.inert = collapsed;
		panel.hidden = collapsed && !panelMotion;
		if (collapsed) {
			toolsButton.hidden = true;
			if (!panelMotion) {
				updateTools();
				body.replaceChildren();
			}
			closeCard();
			return;
		}
		const groups = [];
		let actors;
		if (tab === "scene") {
			groups.push({ ref: "scene", tags: context.ribbonSceneTags });
			actors = context.sceneActors;
		} else if (tab === "story") {
			groups.push({ ref: "story", tags: context.ribbonStoryTags });
			actors = context.nonFellowshipActors;
		} else {
			const group = context.activeFellowship;
			if (group)
				groups.push({
					ref: "fellowship",
					tags: [...group.powerTags, ...group.weaknessTags],
					readonly: true,
				});
			actors = group?.actors;
		}
		const html = await foundry.applications.handlebars.renderTemplate(
			"systems/litm-rn/templates/apps/tag-manager.html",
			{
				...context,
				editingId: null,
				editingRef: null,
				ribbon: { groups, actors, tab },
			},
		);
		if (current !== version) return;
		updateTools();
		const nextBody = document.createElement("div");
		nextBody.innerHTML = html;
		cards = new Map();
		for (const template of nextBody.querySelectorAll("template")) {
			const card = template.content.firstElementChild;
			const anchor = template.hasAttribute("data-limit-card")
				? template.previousElementSibling
				: template.parentElement;
			const key = JSON.stringify([
				card.dataset.ref,
				anchor.dataset.sourceId,
				card.dataset.limitId,
			]);
			anchor.dataset.ribbonKey = key;
			card.dataset.cardKey = key;
			if (anchor.hasAttribute("data-private-actor"))
				card.setAttribute("data-private-actor", "");
			anchor.removeAttribute("data-tooltip");
			for (const el of card.querySelectorAll("[data-tooltip]")) {
				if (
					el.dataset.selected === "common" ||
					el.closest("litm-roll-direction")
				)
					continue;
				el.dataset.tooltipText = el.dataset.tooltip;
				if (el.matches("button"))
					el.setAttribute("aria-label", el.dataset.tooltipText);
				el.removeAttribute("data-tooltip");
			}
			const hint = document.createElement("small");
			hint.textContent = game.i18n.localize(
				card.hasAttribute("data-limit-id")
					? "Litm.ui.ribbon-limit-hint"
					: "Litm.ui.ribbon-card-hint",
			);
			card.prepend(hint);
			cards.set(key, card);
			template.remove();
		}
		if (pinnedKey && !cards.has(pinnedKey)) closeCard();
		else if (currentKey) {
			if (!cards.has(currentKey)) currentKey = pinnedKey;
			refreshCard();
		}
		const more = button("", () => {
			expanded = !expanded;
			layout();
		});
		more.className = "litm--ribbon-more";
		const nextTags = nextBody.querySelector(".litm--ribbon-tags");
		const currentTags = body.querySelector(".litm--ribbon-tags");
		if (currentTags && manager.refreshRibbonEditor(currentTags, nextTags)) {
			currentTags.append(more);
			body
				.querySelector(".litm--ribbon-actors")
				.replaceWith(nextBody.querySelector(".litm--ribbon-actors"));
		} else {
			nextTags.append(more);
			body.replaceChildren(...nextBody.children);
		}
		markPinnedAnchor();
		layout();
		if (opening) {
			opening = false;
			panelMotion = panel.animate([folded, unfolded], {
				duration: 125,
				easing: "ease-out",
			});
			panelMotion.onfinish = () => {
				panelMotion = null;
			};
		}
		if (pendingEdit?.cardKey) {
			const { cardKey, id } = pendingEdit;
			pendingEdit = null;
			const row =
				cardKey === currentKey &&
				[...popup.querySelectorAll("[data-tag-id]")].find(
					(el) => el.dataset.tagId === id,
				);
			if (row) manager.editRibbonTag(row);
		}
		if (pendingEdit?.section === tab) {
			const row = [...body.querySelectorAll("[data-tag-id]")].find(
				(el) =>
					el.dataset.tagId === pendingEdit.id &&
					el.dataset.sourceId === pendingEdit.source,
			);
			if (row) {
				pendingEdit = null;
				if (row.hidden) {
					expanded = true;
					layout();
				}
				manager.editRibbonTag(row);
			}
		}
	}

	return {
		root,
		update(next) {
			context = next;
			return render();
		},
		dispose() {
			version++;
			panelMotion?.cancel();
			resize.disconnect();
			events.abort();
			closeCard();
			root.remove();
		},
	};
}

/** Refresh the canvas ribbon from the sidebar manager's permission-filtered context. */
export function updateTagRibbon(manager, context) {
	if (game.settings.get("litm-rn", "hideTagRibbon")) {
		ribbon?.dispose();
		ribbon = undefined;
		return;
	}
	const host = document.querySelector("#ui-middle #ui-top");
	if (!host) return;
	if (ribbon?.root.parentElement !== host) {
		ribbon?.dispose();
		ribbon = createRibbon(host, manager);
	}
	return ribbon.update(context);
}
