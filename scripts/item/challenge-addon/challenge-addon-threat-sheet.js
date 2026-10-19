import { registerDataInputSync } from "../../mixins/sheet-utils.js";
import { localize as t } from "../../utils.js";

const { HandlebarsApplicationMixin } = foundry.applications.api;
const { ItemSheetV2 } = foundry.applications.sheets;
const TextEditor = foundry.applications.ux.TextEditor.implementation;

/** Edit one Threat draft inside a Challenge Add-On using the Threat sheet layout. */
export class ChallengeAddonThreatSheet extends HandlebarsApplicationMixin(
	ItemSheetV2,
) {
	#scrollTop = 0;
	#pendingConsequenceIndex = null;
	#menu = null;
	#addEvents = null;
	#focusName = false;
	#initialThreatIndex = -1;
	#renderedThreatIndex = -1;
	threatId;

	get threatIndex() {
		if (!this.threatId) return this.#initialThreatIndex;
		return (
			this.item.system.threats?.findIndex(
				(threat) => threat.id === this.threatId,
			) ?? -1
		);
	}

	static DEFAULT_OPTIONS = {
		classes: ["litm", "litm--addon-threat"],
		tag: "form",
		position: { width: 450, height: 275 },
		window: {
			resizable: true,
			title: (app) =>
				`${t("TYPES.Item.threat")}: ${app.item.system.threats?.[app.threatIndex]?.name ?? ""}`,
		},
		form: { submitOnChange: true },
	};

	static PARTS = {
		main: {
			template: "systems/litm-rn/templates/item/challenge-addon-threat.html",
		},
	};

	constructor(options = {}) {
		super(options);
		this.#initialThreatIndex = options.threatIndex;
		this.threatId =
			options.threatId ?? this.item.system.threats?.[options.threatIndex]?.id;
		this.#focusName = !!options.focusName;
	}

	async _prepareContext(options) {
		const context = await super._prepareContext(options);
		this.#renderedThreatIndex = this.threatIndex;
		const threat =
			this.item.system.toObject().threats?.[this.#renderedThreatIndex];
		context.threat = threat ?? { name: "", threat: "", consequences: [] };
		context.index = this.#renderedThreatIndex;
		context.isEditable = this.isEditable;
		context.consequencesHTML = await Promise.all(
			context.threat.consequences.map((text) =>
				TextEditor.enrichHTML(text, {
					relativeTo: this.item,
					secrets: this.item.isOwner,
				}),
			),
		);
		return context;
	}

	_onRender(context, options) {
		super._onRender(context, options);
		const scroller = this.element.querySelector(".litm--addon-threat-sheet");
		if (scroller) {
			scroller.scrollTop = this.#scrollTop;
			scroller.addEventListener(
				"scroll",
				() => {
					this.#scrollTop = scroller.scrollTop;
				},
				{ passive: true },
			);
		}
		registerDataInputSync(this.element, this);
		this.element.querySelectorAll("[data-input]").forEach((el) =>
			el.addEventListener("keydown", (event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					el.blur();
				}
			}),
		);
		this.#addEvents?.abort();
		this.#addEvents = new AbortController();
		const addConsequence = (event) => {
			const button = event.target.closest?.("[data-addon-add-consequence]");
			if (!button || !this.element.contains(button)) return;
			if (event.type === "click" && event.detail !== 0) return;
			event.preventDefault();
			event.stopPropagation();
			this.#addConsequence().catch((error) => {
				console.error("Challenge Add-On: failed to add a consequence", error);
				ui.notifications.error(error.message);
			});
		};
		this.element.addEventListener("pointerdown", addConsequence, {
			capture: true,
			signal: this.#addEvents.signal,
		});
		this.element.addEventListener("click", addConsequence, {
			capture: true,
			signal: this.#addEvents.signal,
		});
		this.element
			.querySelectorAll("[data-context-consequence]")
			.forEach((row) =>
				row.addEventListener("contextmenu", (event) =>
					this.#openConsequenceMenu(event, row),
				),
			);
		if (this.#focusName) {
			this.#focusName = false;
			queueMicrotask(() => {
				const name = this.element.querySelector(
					"[data-input='addon-threat-name']",
				);
				name?.focus();
				if (name) name.ownerDocument.getSelection()?.selectAllChildren(name);
			});
		}
		if (this.#pendingConsequenceIndex !== null) {
			const index = this.#pendingConsequenceIndex;
			this.#pendingConsequenceIndex = null;
			queueMicrotask(() => {
				const row = this.element.querySelector(
					`[data-context-consequence][data-id="${index}"]`,
				);
				row?.querySelector("prose-mirror button.toggle")?.click();
				queueMicrotask(() =>
					row
						?.querySelector('.editor-content[contenteditable="true"]')
						?.focus(),
				);
			});
		}
	}

	_prepareSubmitData(event, form, formData, updateData) {
		const submitted = this._processFormData(event, form, formData);
		if (updateData) foundry.utils.mergeObject(submitted, updateData);
		const threats = this.item.system.toObject().threats ?? [];
		const threat = threats[this.threatIndex];
		if (!threat) return {};
		const prefix = `system.threats.${this.#renderedThreatIndex}.`;
		for (const [path, value] of Object.entries(
			foundry.utils.flattenObject(submitted),
		)) {
			if (!path.startsWith(prefix)) continue;
			const field = path.slice(prefix.length);
			if (field === "name" || field === "threat") threat[field] = value;
			else if (/^consequences\.\d+$/.test(field))
				threat.consequences[Number(field.slice(13))] = value;
		}
		return { "system.threats": threats };
	}

	async #addConsequence() {
		const save = this.element?.querySelector(
			'.litm--addon-consequence-editor.active button[data-action="save"]',
		);
		if (save) {
			save.click();
			await new Promise((resolve) => queueMicrotask(resolve));
		}
		await this.submit();
		const threats = this.item.system.toObject().threats ?? [];
		const threat = threats[this.threatIndex];
		if (!threat) return;
		this.#pendingConsequenceIndex = threat.consequences.length;
		threat.consequences.push(t("Litm.ui.name-consequence"));
		await this.item.update({ "system.threats": threats });
	}

	#openConsequenceMenu(event, row) {
		event.preventDefault();
		event.stopPropagation();
		this.#menu?.remove();
		const menu = row.ownerDocument.createElement("div");
		menu.className = "litm--addon-challenge-context-menu";
		menu.style.left = `${event.clientX}px`;
		menu.style.top = `${event.clientY}px`;
		const options = [
			{
				label: t("Litm.ui.edit"),
				icon: "fa-solid fa-pen",
				action: () => row.querySelector("prose-mirror button.toggle")?.click(),
			},
			{
				label: t("Litm.ui.remove"),
				icon: "fa-solid fa-trash",
				separator: true,
				action: () => this.#removeConsequence(Number(row.dataset.id)),
			},
		];
		for (const option of options) {
			const button = menu.ownerDocument.createElement("button");
			button.type = "button";
			button.classList.toggle(
				"litm--addon-challenge-context-menu-separator",
				!!option.separator,
			);
			const icon = menu.ownerDocument.createElement("i");
			icon.className = option.icon;
			icon.setAttribute("aria-hidden", "true");
			const label = menu.ownerDocument.createElement("span");
			label.textContent = option.label;
			button.append(icon, label);
			button.addEventListener("click", async () => {
				menu.remove();
				this.#menu = null;
				await option.action();
			});
			menu.append(button);
		}
		menu.ownerDocument.body.append(menu);
		this.#menu = menu;
		requestAnimationFrame(() => {
			const rect = menu.getBoundingClientRect();
			const win = menu.ownerDocument.defaultView;
			if (rect.right > win.innerWidth)
				menu.style.left = `${Math.max(8, win.innerWidth - rect.width - 8)}px`;
			if (rect.bottom > win.innerHeight)
				menu.style.top = `${Math.max(8, win.innerHeight - rect.height - 8)}px`;
		});
		setTimeout(
			() =>
				menu.ownerDocument.addEventListener(
					"pointerdown",
					(e) => {
						if (!menu.contains(e.target)) {
							menu.remove();
							if (this.#menu === menu) this.#menu = null;
						}
					},
					{ once: true },
				),
			0,
		);
	}

	async #removeConsequence(index) {
		const threats = this.item.system.toObject().threats ?? [];
		if (!threats[this.threatIndex]?.consequences?.[index]) return;
		threats[this.threatIndex].consequences.splice(index, 1);
		await this.item.update({ "system.threats": threats });
	}

	_onClose(options) {
		this.#addEvents?.abort();
		this.#menu?.remove();
		return super._onClose(options);
	}
}
