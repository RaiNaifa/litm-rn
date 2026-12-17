import {
	fixedDirection,
	flipDirection,
	initialDirection,
} from "../system/common-roll.js";

/** One starting direction for every visible copy of this tag. */
export class RollDirection extends HTMLElement {
	static #visible = new Set();

	/** Register the control for all tag lists, including cloned ribbon cards. */
	static register() {
		let pending = false;
		const refresh = () => {
			if (pending || !RollDirection.#visible.size) return;
			pending = true;
			requestAnimationFrame(() => {
				pending = false;
				for (const control of RollDirection.#visible) control.#refresh();
			});
		};
		for (const event of [
			"updateActiveEffect",
			"updateActor",
			"updateItem",
			"updateChatMessage",
			"updateJournalEntry",
			"litmStoryTagsUpdated",
		])
			Hooks.on(event, refresh);
		customElements.define("litm-roll-direction", RollDirection);
		Handlebars.registerHelper(
			"litmRollDirection",
			(ref, id, type, hindering) => {
				if (!ref || !id || type === "limit" || fixedDirection(type)) return "";
				const control = document.createElement("litm-roll-direction");
				Object.assign(control.dataset, {
					source: ref,
					key: id,
					kind: type,
					hindering: !!hindering,
				});
				const button = document.createElement("button");
				button.type = "button";
				button.className = "litm--roll-tag-icon litm--tag-control";
				const icon = document.createElement("img");
				icon.alt = "";
				icon.draggable = false;
				button.append(icon);
				control.append(button);
				control.#refresh();
				return new Handlebars.SafeString(control.outerHTML);
			},
		);
	}

	constructor() {
		super();
		this.addEventListener("dblclick", (event) => event.stopPropagation());
		this.addEventListener("click", async (event) => {
			event.stopPropagation();
			const { source: ref, key: id, kind: type, hindering } = this.dataset;
			try {
				await flipDirection(ref, id, type, hindering === "true");
			} catch (error) {
				console.error(error);
				ui.notifications.error(error.message);
			}
		});
	}

	/** Track visible copies, including ribbon clones. */
	connectedCallback() {
		RollDirection.#visible.add(this);
		if (this.firstElementChild) this.#refresh();
	}

	/** Release closed sheets and discarded list rows. */
	disconnectedCallback() {
		RollDirection.#visible.delete(this);
	}

	#refresh() {
		const { source: ref, key: id, kind: type, hindering } = this.dataset;
		const negative =
			initialDirection(ref, id, type, hindering === "true") === "negative";
		const button = this.firstElementChild;
		if (!button?.firstElementChild) return;
		button.firstElementChild.src = `systems/litm-rn/assets/media/icons/weakness-marker-litm_${negative ? "active" : "inactive"}.svg`;
		const tooltip = game.i18n.localize(
			negative ? "Litm.ui.start-negative" : "Litm.ui.start-positive",
		);
		button.dataset.tooltip = tooltip.replace("\n", "<br>");
		button.setAttribute("aria-label", tooltip);
		button.setAttribute("aria-pressed", String(negative));
	}
}
