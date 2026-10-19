import {
	makeSpecialDragData,
	normalizeSpecialText,
} from "../../data/specials.js";
import { getChallengeAddonRatingMax } from "../../system/challenge-rating.js";
import { confirmDelete, localize as t } from "../../utils.js";
import { ChallengeAddonThreatSheet } from "./challenge-addon-threat-sheet.js";

const { HandlebarsApplicationMixin } = foundry.applications.api;
const { ItemSheetV2 } = foundry.applications.sheets;
const TextEditor = foundry.applications.ux.TextEditor.implementation;
const FilePicker = foundry.applications.apps.FilePicker.implementation;

/** Challenge-styled editor for reusable Challenge Add-Ons. */
export class ChallengeAddonSheet extends HandlebarsApplicationMixin(
	ItemSheetV2,
) {
	#scrollTop = 0;
	#focus = null;
	#menu = null;
	#menuOutside = null;
	#addEvents = null;
	#editingEffectIndex = null;
	#editingLimitIndex = null;
	#sortDragData = null;
	#resizeObserver = null;

	static DEFAULT_OPTIONS = {
		classes: ["litm", "litm--addon-challenge"],
		tag: "form",
		position: { width: 680, height: 520 },
		window: { resizable: true, title: (app) => app.document.name },
		form: { submitOnChange: true },
		actions: {
			editImage: ChallengeAddonSheet.#editImage,
			addConsequence: ChallengeAddonSheet.#addConsequence,
			increaseRating: ChallengeAddonSheet.#increaseRating,
			decreaseRating: ChallengeAddonSheet.#decreaseRating,
			editThreat: ChallengeAddonSheet.#editThreat,
		},
	};

	static PARTS = {
		main: { template: "systems/litm-rn/templates/item/challenge-addon.html" },
	};

	async _prepareContext(options) {
		const context = await super._prepareContext(options);
		const system = this.item.system.toObject();
		const enrich = (value) =>
			TextEditor.enrichHTML(value || "", {
				relativeTo: this.item,
				secrets: this.item.isOwner,
			});
		context.document = this.item;
		context.isEditable = this.isEditable;
		context.system = system;
		context.ratingMax = getChallengeAddonRatingMax();
		context.challengeTypes = CONFIG.litm.challenge_types;
		context.system.descriptionRaw = system.description || "";
		context.system.enrichedDescription = await enrich(system.description);
		const descriptionText = context.system.descriptionRaw
			.replace(/<[^>]*>/g, "")
			.replace(/&nbsp;|&#160;/gi, "")
			.trim();
		context.descriptionEmpty =
			!descriptionText &&
			!/<(?:img|video|audio|iframe|table)\b/i.test(
				context.system.descriptionRaw,
			);
		context.limits = await Promise.all(
			(system.limits ?? []).map(async (limit, index) => ({
				...limit,
				index,
				enrichedConsequence: await enrich(limit.consequence),
			})),
		);
		context.effects = (system.effects ?? []).map((effect, index) => ({
			...effect,
			index,
			mightLevel:
				effect.value === 0
					? "origin"
					: effect.value === 6
						? "greatness"
						: "adventure",
			values: this.#statusValues(effect),
		}));
		context.editingEffectIndex = this.#editingEffectIndex;
		context.editingLimitIndex = this.#editingLimitIndex;
		context.specials = await Promise.all(
			(system.specials ?? []).map(async (special, index) => ({
				...special,
				index,
				enrichedDescription: await enrich(special.description),
			})),
		);
		context.secrets = await Promise.all(
			(system.secrets ?? []).map(async (secret, index) => ({
				...secret,
				index,
				enrichedDescription: await enrich(secret.description),
			})),
		);
		context.threats = await Promise.all(
			(system.threats ?? []).map(async (threat, index) => ({
				...threat,
				index,
				enrichedConsequences: await Promise.all(
					(threat.consequences ?? []).map(enrich),
				),
			})),
		);
		return context;
	}

	_onRender(context, options) {
		super._onRender(context, options);
		this.#resizeObserver?.disconnect();
		const element = this.element;
		const applyLayout = (width) => {
			element.dataset.layout = width >= 550 ? "wide" : "compact";
		};
		applyLayout(
			element.getBoundingClientRect().width || this.position.width || 680,
		);
		this.#resizeObserver = new ResizeObserver((entries) => {
			const width =
				entries[0]?.borderBoxSize?.[0]?.inlineSize ??
				entries[0]?.contentRect.width ??
				element.getBoundingClientRect().width;
			applyLayout(width);
		});
		this.#resizeObserver.observe(element);
		this.element
			.querySelectorAll("[data-addon-size-input]")
			.forEach((input) => {
				const size = () => {
					input.style.width = `${Math.ceil(Math.max(input.value.length * 1.5, 6))}ch`;
				};
				size();
				input.addEventListener("input", size);
			});
		this.element.querySelectorAll("[data-tooltip]").forEach((el) => {
			el.dataset.tooltipDirection = "LEFT";
		});
		const content = this.element.querySelector(".window-content");
		if (content) {
			content.scrollTop = this.#scrollTop;
			content.addEventListener(
				"scroll",
				() => {
					this.#scrollTop = content.scrollTop;
				},
				{ passive: true },
			);
		}
		this.element
			.querySelector("[data-addon-name]")
			?.addEventListener("blur", async (event) => {
				const name = event.currentTarget.textContent.trim();
				if (name && name !== this.item.name) await this.item.update({ name });
			});
		const rating = this.element.querySelector("[data-rating-control]");
		rating?.addEventListener("click", () =>
			ChallengeAddonSheet.#increaseRating.call(this),
		);
		rating?.addEventListener("contextmenu", (event) => {
			event.preventDefault();
			ChallengeAddonSheet.#decreaseRating.call(this);
		});
		const addFromButton = (event) => {
			const button = event.target.closest?.(
				"[data-addon-add-entry], [data-addon-add-effect]",
			);
			if (!button || !this.element.contains(button)) return;
			if (event.type === "click" && event.detail !== 0) return;
			event.preventDefault();
			event.stopPropagation();
			const operation = button.hasAttribute("data-addon-add-entry")
				? this.#addEntry(button.dataset.section)
				: this.#addEffect(button.dataset.type);
			operation.catch((error) => {
				console.error("Challenge Add-On: failed to add an element", error);
				ui.notifications.error(error.message);
			});
		};
		this.#addEvents?.abort();
		this.#addEvents = new AbortController();
		this.element.addEventListener("pointerdown", addFromButton, {
			capture: true,
			signal: this.#addEvents.signal,
		});
		this.element.addEventListener("click", addFromButton, {
			capture: true,
			signal: this.#addEvents.signal,
		});
		this.element
			.querySelectorAll("[data-array][data-field]:not([data-edit-description])")
			.forEach((el) => {
				if (
					el.matches(
						".litm--addon-special-description-edit, .litm--addon-secret-description-edit",
					)
				)
					return;
				if (!el.matches(".litm--addon-limit-name, .litm--addon-tm-tag-name"))
					el.addEventListener("change", (event) =>
						this.#saveField(event.currentTarget),
					);
				if (el.isContentEditable || el.matches(".litm--addon-limit-name"))
					el.addEventListener("blur", async (event) => {
						await this.#saveField(event.currentTarget);
						if (el.matches(".litm--addon-limit-name"))
							this.#editingLimitIndex = null;
						if (el.matches(".litm--addon-tm-tag-name"))
							this.#editingEffectIndex = null;
						if (el.matches(".litm--addon-limit-name, .litm--addon-tm-tag-name"))
							await this.render({ force: true });
					});
				el.addEventListener("keydown", (event) => {
					if (event.key === "Enter" && !event.shiftKey) {
						event.preventDefault();
						event.currentTarget.blur();
					}
				});
			});
		this.element
			.querySelectorAll(
				".litm--addon-special-description-display, .litm--addon-secret-description-display",
			)
			.forEach((el) => {
				el.addEventListener("click", () => this.#showTextEditor(el));
			});
		this.element
			.querySelectorAll(
				".litm--addon-special-description-edit, .litm--addon-secret-description-edit",
			)
			.forEach((el) => {
				el.addEventListener("blur", () => this.#saveTextEditor(el));
				el.addEventListener("keydown", (event) => {
					if (event.key === "Enter" && !event.shiftKey) {
						event.preventDefault();
						el.blur();
					}
				});
			});
		this.element.querySelectorAll("[data-addon-drag]").forEach((el) => {
			el.addEventListener("dragstart", (event) => this.#onDragStart(event));
			el.addEventListener("dragend", () => {
				this.#sortDragData = null;
				this.#clearSortIndicator();
			});
		});
		this.element.addEventListener(
			"dragover",
			(event) => this.#onDragOver(event),
			{ signal: this.#addEvents.signal },
		);
		this.element.addEventListener(
			"drop",
			(event) => {
				if (this.#isEditorDropTarget(event.target)) return;
				event.preventDefault();
				event.stopImmediatePropagation();
				this._onDrop(event).catch((error) => {
					console.error("Challenge Add-On: failed to drop an element", error);
					ui.notifications.error(error.message);
				});
			},
			{ signal: this.#addEvents.signal },
		);
		this.element.addEventListener(
			"dragleave",
			(event) => {
				if (!this.element.contains(event.relatedTarget))
					this.#clearSortIndicator();
			},
			{ signal: this.#addEvents.signal },
		);
		this.element.querySelectorAll("[data-edit-description]").forEach((el) => {
			el.addEventListener("click", () => this.#beginDescriptionEdit(el));
			el.addEventListener("contextmenu", (event) => {
				if (el.dataset.field !== "consequences") return;
				event.preventDefault();
				event.stopPropagation();
				this.#showMenu(event, [
					{
						label: t("Litm.ui.remove"),
						action: () =>
							this.#removeConsequence(
								Number(el.dataset.index),
								Number(el.dataset.subindex),
							),
					},
				]);
			});
		});
		this.element.querySelectorAll("[data-context-entity]").forEach((el) => {
			el.addEventListener("contextmenu", (event) =>
				this.#entityMenu(event, el),
			);
		});
		this.element.querySelectorAll("[data-secret-torch]").forEach((el) => {
			el.addEventListener("click", () =>
				this.#toggleField("secrets", Number(el.dataset.index), "isRevealed"),
			);
		});
		if (this.#focus) {
			const selector = this.#focus;
			this.#focus = null;
			requestAnimationFrame(() => {
				const element = this.element.querySelector(selector);
				element?.focus();
				if (element?.isContentEditable)
					element.ownerDocument.getSelection()?.selectAllChildren(element);
				else element?.select?.();
			});
		}
	}

	async #saveField(el) {
		const section = el.dataset.array;
		const index = Number(el.dataset.index);
		const field = el.dataset.field;
		const values = this.item.system.toObject()[section];
		if (!Array.isArray(values) || !values[index]) return;
		const raw = el.isContentEditable ? el.textContent : el.value;
		const value =
			field === "value"
				? raw === ""
					? null
					: Number(raw)
				: section === "specials"
					? normalizeSpecialText(raw)
					: raw.trim();
		if (values[index][field] === value) return;
		values[index][field] = value;
		await this.item.update({ [`system.${section}`]: values });
	}

	#showTextEditor(display) {
		const wrapper = display.parentElement;
		const edit = wrapper.querySelector(
			".litm--addon-special-description-edit, .litm--addon-secret-description-edit",
		);
		if (!edit) return;
		display.style.display = "none";
		edit.style.display = "";
		edit.classList.remove("hidden");
		edit.focus();
		const range = edit.ownerDocument.createRange();
		range.selectNodeContents(edit);
		range.collapse(false);
		const selection = edit.ownerDocument.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
	}

	async #saveTextEditor(edit) {
		await this.#saveField(edit);
		edit.style.display = "none";
		edit.classList.add("hidden");
		edit.parentElement
			.querySelector(
				".litm--addon-special-description-display, .litm--addon-secret-description-display",
			)
			?.style.removeProperty("display");
	}

	#onDragStart(event) {
		const handle = event.currentTarget;
		const section = {
			limit: "limits",
			effect: "effects",
			special: "specials",
			threat: "threats",
		}[handle.dataset.addonDrag];
		const index = Number(handle.dataset.index);
		const entry = this.item.system.toObject()[section]?.[index];
		if (!entry) return;
		let data;
		if (section === "limits")
			data = { type: "limit", name: entry.name, value: entry.value };
		else if (section === "effects")
			data = {
				type: entry.type,
				name: entry.name,
				value: entry.value,
				values: entry.type === "status" ? this.#statusValues(entry) : [0, 3, 6],
				isCrispy: !!entry.isCrispy,
			};
		else if (section === "specials")
			data = makeSpecialDragData(
				{ ...entry, id: entry.id || String(index) },
				this.item.uuid,
				"system.specials",
			);
		else
			data = {
				type: "ChallengeAddonThreat",
				threat: {
					name: entry.name,
					threat: entry.threat,
					consequences: entry.consequences,
				},
			};
		Object.assign(data, {
			sourceAddonUuid: this.item.uuid,
			sourceSection: section,
			sourceIndex: index,
		});
		event.dataTransfer.setData("text/plain", JSON.stringify(data));
		if (section === "threats")
			event.dataTransfer.setData("application/x-litm-addon-threat", "1");
		event.dataTransfer.effectAllowed = "copyMove";
		this.#sortDragData = data;
	}

	#sortTarget(target) {
		return target.closest?.(
			"[data-context-entity='limit'], [data-context-entity='effect'], [data-context-entity='special'], [data-context-entity='threat']",
		);
	}

	#isEditorDropTarget(target) {
		return !!target.closest?.(
			'prose-mirror, .prosemirror, .editor-content, [contenteditable="true"], [contenteditable="plaintext-only"], input, textarea',
		);
	}

	#onDragOver(event) {
		if (this.#isEditorDropTarget(event.target)) {
			this.#clearSortIndicator();
			return;
		}
		const data = this.#sortDragData;
		const target = this.#sortTarget(event.target);
		const section = {
			limit: "limits",
			effect: "effects",
			special: "specials",
			threat: "threats",
		}[target?.dataset.contextEntity];
		if (
			!data ||
			data.sourceSection !== section ||
			data.sourceAddonUuid !== this.item.uuid
		) {
			this.#clearSortIndicator();
			event.preventDefault();
			event.dataTransfer.dropEffect = "copy";
			return;
		}
		if (
			section === "effects" &&
			this.item.system.effects[data.sourceIndex]?.type !==
				this.item.system.effects[Number(target.dataset.index)]?.type
		) {
			this.#clearSortIndicator();
			return;
		}
		event.preventDefault();
		event.dataTransfer.dropEffect = "move";
		const after =
			event.clientY >
			target.getBoundingClientRect().top +
				target.getBoundingClientRect().height / 2;
		this.#clearSortIndicator();
		target.classList.add(
			after ? "litm--addon-sort-after" : "litm--addon-sort-before",
		);
	}

	async #onDropSort(event) {
		let data;
		try {
			data = JSON.parse(event.dataTransfer.getData("text/plain"));
		} catch {
			return;
		}
		if (data?.sourceAddonUuid !== this.item.uuid) return;
		const target = this.#sortTarget(event.target);
		const section = {
			limit: "limits",
			effect: "effects",
			special: "specials",
			threat: "threats",
		}[target?.dataset.contextEntity];
		this.#sortDragData = null;
		this.#clearSortIndicator();
		if (!target || section !== data.sourceSection) return;
		event.preventDefault();
		event.stopPropagation();
		const values = this.item.system.toObject()[section] ?? [];
		const source = Number(data.sourceIndex);
		const targetIndex = Number(target.dataset.index);
		if (!values[source] || !values[targetIndex] || source === targetIndex)
			return;
		if (
			section === "effects" &&
			values[source].type !== values[targetIndex].type
		)
			return;
		const after =
			event.clientY >
			target.getBoundingClientRect().top +
				target.getBoundingClientRect().height / 2;
		const [moved] = values.splice(source, 1);
		values.splice(
			Math.min(
				values.length,
				targetIndex + (after ? 1 : 0) - (source < targetIndex ? 1 : 0),
			),
			0,
			moved,
		);
		await this.item.update({ [`system.${section}`]: values });
	}

	async _onDrop(event) {
		let data;
		try {
			data = JSON.parse(event.dataTransfer.getData("text/plain"));
		} catch {
			return;
		}
		if (data?.type === "Item") {
			let item;
			try {
				item = await CONFIG.Item.documentClass.fromDropData(data);
			} catch {
				return;
			}
			if (item?.type !== "threat") return;
			const source = item.system.toObject();
			const threats = this.item.system.toObject().threats ?? [];
			threats.push({
				id: foundry.utils.randomID(),
				name: String(item.name ?? ""),
				threat: String(source.threat ?? ""),
				consequences: Array.isArray(source.consequences)
					? source.consequences.map((value) => String(value ?? ""))
					: [],
			});
			await this.item.update({ "system.threats": threats });
			return;
		}
		if (data?.sourceAddonUuid === this.item.uuid)
			return this.#onDropSort(event);
		if (data?.type === "Special" && data.special) {
			const specials = this.item.system.toObject().specials ?? [];
			specials.push({
				id: foundry.utils.randomID(),
				name: normalizeSpecialText(data.special.name),
				description: normalizeSpecialText(data.special.description),
			});
			await this.item.update({ "system.specials": specials });
			return;
		}
		if (data?.type === "ChallengeAddonThreat" && data.threat) {
			const threats = this.item.system.toObject().threats ?? [];
			threats.push({
				id: foundry.utils.randomID(),
				name: String(data.threat.name ?? ""),
				threat: String(data.threat.threat ?? ""),
				consequences: Array.isArray(data.threat.consequences)
					? data.threat.consequences.map((value) => String(value ?? ""))
					: [],
			});
			await this.item.update({ "system.threats": threats });
			return;
		}
		if (data && ["tag", "status", "might", "limit"].includes(data.type)) {
			if (data.type === "limit") {
				const limits = this.item.system.toObject().limits ?? [];
				limits.push({
					name: data.name || "",
					value: data.value ?? null,
					consequence: data.consequence || "",
					isPrivate: false,
				});
				await this.item.update({ "system.limits": limits });
			} else {
				const effects = this.item.system.toObject().effects ?? [];
				const values =
					data.type === "status"
						? Array.isArray(data.values) && data.values.length === 6
							? data.values.map(Boolean)
							: Array.from({ length: 6 }, (_, i) => i < Number(data.value || 0))
						: [];
				effects.push({
					name: data.name || "",
					type: data.type,
					value:
						data.type === "status"
							? values.findLastIndex(Boolean) + 1
							: data.type === "might"
								? (data.value ?? 3)
								: 0,
					values,
					isPrivate: false,
					isCrispy: !!data.isCrispy,
				});
				await this.item.update({ "system.effects": effects });
			}
			return;
		}
		return;
	}

	#clearSortIndicator() {
		this.element
			?.querySelectorAll(".litm--addon-sort-before, .litm--addon-sort-after")
			.forEach((el) =>
				el.classList.remove(
					"litm--addon-sort-before",
					"litm--addon-sort-after",
				),
			);
	}

	#beginDescriptionEdit(el) {
		if (el.isContentEditable) return;
		const { array, index, field, subindex } = el.dataset;
		const entry = this.item.system.toObject()[array]?.[Number(index)];
		if (!entry) return;
		const original =
			subindex === undefined ? entry[field] : entry[field]?.[Number(subindex)];
		el.textContent = original ?? "";
		el.contentEditable = "true";
		el.focus();
		const selection = el.ownerDocument.getSelection();
		selection?.selectAllChildren(el);
		selection?.collapseToEnd();
		const onKeydown = (event) => {
			if (event.key === "Enter" && !event.shiftKey) {
				event.preventDefault();
				el.blur();
			}
		};
		el.addEventListener("keydown", onKeydown);
		el.addEventListener(
			"blur",
			async () => {
				el.removeEventListener("keydown", onKeydown);
				el.contentEditable = "false";
				const values = this.item.system.toObject()[array];
				const value = el.textContent.trim();
				if (subindex === undefined) values[Number(index)][field] = value;
				else values[Number(index)][field][Number(subindex)] = value;
				await this.item.update({ [`system.${array}`]: values });
				await this.render({ force: true });
			},
			{ once: true },
		);
	}

	#entityMenu(event, el) {
		event.preventDefault();
		event.stopPropagation();
		const section = {
			limit: "limits",
			effect: "effects",
			special: "specials",
			secret: "secrets",
			threat: "threats",
		}[el.dataset.contextEntity];
		const index = Number(el.dataset.index);
		if (!section || !Number.isInteger(index)) return;
		const actions = [];
		if (section === "limits") {
			const limit = this.item.system.limits[index];
			actions.push({
				label: t("Litm.ui.edit"),
				icon: "fa-solid fa-pen",
				action: () => this.#startNameEdit("limits", index),
			});
			actions.push({
				kind: "limits",
				values: [null, 1, 2, 3, 4, 5, 6].map((value) => ({
					value,
					label: value?.toString() || "~",
					active: value === (limit?.value ?? null),
				})),
				action: (value) => this.#setValue("limits", index, value),
			});
			actions.push({
				label: t(
					limit.consequence
						? "Litm.ui.remove-consequence"
						: "Litm.ui.add-consequence",
				),
				icon: limit.consequence
					? "fa-solid fa-arrow-rotate-left"
					: "fa-solid fa-arrow-right",
				action: () => this.#setLimitConsequence(index, !limit.consequence),
			});
		}
		if (section === "effects") {
			const effect = this.item.system.effects[index];
			actions.push({
				label: t("Litm.ui.edit"),
				icon: "fa-solid fa-pen",
				action: () => this.#startNameEdit("effects", index),
			});
			if (effect.type === "status") {
				actions.push({
					kind: "status",
					values: this.#statusValues(effect).map((filled, value) => ({
						value,
						label: "",
						tooltip: String(value + 1),
						filled,
					})),
					action: (value) => this.#toggleStatusValue(index, value),
				});
				actions.push({
					label: t("Litm.ui.decrease-status"),
					icon: "fa-solid fa-arrow-left",
					action: () => this.#decreaseStatus(index),
				});
			}
			if (effect.type === "might")
				actions.push({
					kind: "might",
					values: [0, 3, 6].map((value, i) => ({
						value,
						label: "",
						className: [
							"litm--addon-might-origin",
							"litm--addon-might-adventure",
							"litm--addon-might-greatness",
						][i],
						active: effect.value === value,
						tooltip: t(
							[
								"Litm.tags.origin-0",
								"Litm.tags.adventure-3",
								"Litm.tags.greatness-6",
							][i],
						),
					})),
					action: (value) => this.#setValue("effects", index, value),
				});
		}
		if (section === "threats") {
			actions.push({
				label: t("Litm.ui.edit-threat"),
				icon: "fa-solid fa-pen",
				action: () => this.#openThreat(index),
			});
		}
		actions.push({
			label: t("Litm.ui.remove"),
			icon: "fa-solid fa-trash",
			separator: actions.length > 0,
			action: async () => {
				if (["threats", "specials", "secrets"].includes(section)) {
					const label = {
						threats: "TYPES.Item.threat",
						specials: "Litm.other.special",
						secrets: "Litm.other.secret",
					}[section];
					if (!(await confirmDelete(label))) return;
				}
				await this.#removeEntry(section, index);
			},
		});
		this.#showMenu(event, actions, section, index);
	}

	#showMenu(event, actions, section = null, index = null) {
		const menu =
			this.#menu ?? event.currentTarget.ownerDocument.createElement("div");
		menu.replaceChildren();
		menu.className = "litm--addon-tag-menu";
		menu.setAttribute("role", "menu");
		menu.style.left = `${event.clientX}px`;
		menu.style.top = `${event.clientY}px`;
		for (const entry of actions) {
			if (entry.values) {
				const group = menu.ownerDocument.createElement("div");
				group.className = `litm--addon-tag-menu-values litm--addon-tm-popup-${entry.kind}`;
				for (const value of entry.values) {
					const button = menu.ownerDocument.createElement("button");
					button.type = "button";
					button.className =
						`litm--addon-tm-popup-${entry.kind === "limits" ? "limit" : entry.kind === "status" ? "status" : "might"}-btn ${value.className || ""}`.trim();
					button.classList.toggle("active", !!value.active);
					button.classList.toggle("filled", !!value.filled);
					button.dataset.tooltip = value.tooltip || value.label;
					button.textContent = value.label;
					button.addEventListener("click", async () => {
						await entry.action(value.value);
						await this.#reopenMenu(
							section,
							index,
							event.clientX,
							event.clientY,
						);
					});
					group.append(button);
				}
				menu.append(group);
				continue;
			}
			const button = menu.ownerDocument.createElement("button");
			button.type = "button";
			button.setAttribute("role", "menuitem");
			button.classList.toggle(
				"litm--addon-tag-menu-separator",
				!!entry.separator,
			);
			const icon = menu.ownerDocument.createElement("i");
			icon.className = entry.icon || "fa-solid fa-pen";
			icon.setAttribute("aria-hidden", "true");
			const label = menu.ownerDocument.createElement("span");
			label.textContent = entry.label;
			button.append(icon, label);
			button.addEventListener("click", async () => {
				const keepOpen =
					section === "effects" && entry.label === t("Litm.ui.decrease-status");
				if (!keepOpen) this.#closeMenu();
				const result = await entry.action();
				if (keepOpen) {
					if (result !== false)
						await this.#reopenMenu(
							section,
							index,
							event.clientX,
							event.clientY,
						);
					else this.#closeMenu();
				}
			});
			menu.append(button);
		}
		menu.ownerDocument.body.append(menu);
		this.#menu = menu;
		if (!this.#menuOutside) {
			this.#menuOutside = (pointerEvent) => {
				if (!this.#menu?.contains(pointerEvent.target)) this.#closeMenu();
			};
			menu.ownerDocument.addEventListener("pointerdown", this.#menuOutside);
		}
		requestAnimationFrame(() => {
			const rect = menu.getBoundingClientRect();
			const win = menu.ownerDocument.defaultView;
			if (rect.right > win.innerWidth)
				menu.style.left = `${Math.max(8, win.innerWidth - rect.width - 8)}px`;
			if (rect.bottom > win.innerHeight)
				menu.style.top = `${Math.max(8, win.innerHeight - rect.height - 8)}px`;
		});
	}

	#closeMenu() {
		if (this.#menuOutside)
			this.#menu?.ownerDocument.removeEventListener(
				"pointerdown",
				this.#menuOutside,
			);
		this.#menuOutside = null;
		this.#menu?.remove();
		this.#menu = null;
	}

	async #reopenMenu(section, index, x, y) {
		if (section == null || index == null) return;
		await this.render({ force: true });
		const kind = {
			limits: "limit",
			effects: "effect",
			threats: "threat",
			specials: "special",
			secrets: "secret",
		}[section];
		const trigger = [
			...this.element.querySelectorAll("[data-context-entity]"),
		].find(
			(el) =>
				el.dataset.contextEntity === kind && Number(el.dataset.index) === index,
		);
		if (trigger)
			this.#entityMenu(
				{
					preventDefault() {},
					stopPropagation() {},
					currentTarget: trigger,
					clientX: x,
					clientY: y,
				},
				trigger,
			);
	}

	async #startNameEdit(section, index) {
		if (section === "limits") this.#editingLimitIndex = index;
		else this.#editingEffectIndex = index;
		this.#focus = `[data-array="${section}"][data-index="${index}"][data-field="name"]`;
		await this.render({ force: true });
	}

	#statusValues(effect) {
		return Array.isArray(effect.values) && effect.values.length === 6
			? effect.values.map(Boolean)
			: Array.from(
					{ length: 6 },
					(_, index) => index < Number(effect.value || 0),
				);
	}

	async #toggleStatusValue(index, value) {
		const effects = this.item.system.toObject().effects ?? [];
		const effect = effects[index];
		if (effect?.type !== "status" || value < 0 || value >= 6) return;
		const values = this.#statusValues(effect);
		values[value] = !values[value];
		effect.values = values;
		effect.value = values.findLastIndex(Boolean) + 1;
		await this.item.update({ "system.effects": effects });
	}

	async #setValue(section, index, value) {
		const values = this.item.system.toObject()[section] ?? [];
		if (!values[index]) return;
		values[index].value = value;
		await this.item.update({ [`system.${section}`]: values });
	}

	async #removeEntry(section, index) {
		const values = this.item.system.toObject()[section] ?? [];
		if (!values[index]) return;
		values.splice(index, 1);
		await this.item.update({ [`system.${section}`]: values });
	}

	async #toggleField(section, index, field) {
		const values = this.item.system.toObject()[section] ?? [];
		if (!values[index]) return;
		values[index][field] = !values[index][field];
		await this.item.update({ [`system.${section}`]: values });
	}

	async #decreaseStatus(index) {
		const values = this.item.system.toObject().effects ?? [];
		if (values[index]?.type !== "status") return;
		const statusValues = this.#statusValues(values[index]);
		const highest = statusValues.findLastIndex(Boolean);
		if (highest <= 0) {
			values.splice(index, 1);
			await this.item.update({ "system.effects": values });
			return false;
		}
		values[index].values = statusValues.map(
			(_, position) => !!statusValues[position + 1],
		);
		values[index].value = highest;
		await this.item.update({ "system.effects": values });
		return true;
	}

	async #setLimitConsequence(index, add) {
		const values = this.item.system.toObject().limits ?? [];
		if (!values[index]) return;
		values[index].consequence = add ? t("Litm.ui.name-limit-consequence") : "";
		await this.item.update({ "system.limits": values });
	}

	async #appendConsequence(index) {
		const threats = this.item.system.toObject().threats ?? [];
		if (!threats[index]) return;
		threats[index].consequences.push(t("Litm.ui.name-consequence"));
		await this.item.update({ "system.threats": threats });
	}

	#openThreat(index, focusName = false) {
		const threat = this.item.system.threats?.[index];
		if (!threat) return;
		new ChallengeAddonThreatSheet({
			document: this.item,
			threatIndex: index,
			threatId: threat.id,
			focusName,
			id: `litm-addon-threat-${this.item.id}-${threat.id || index}`,
		}).render({ force: true });
	}

	async #removeConsequence(index, subindex) {
		const threats = this.item.system.toObject().threats ?? [];
		if (!threats[index]?.consequences?.[subindex]) return;
		threats[index].consequences.splice(subindex, 1);
		await this.item.update({ "system.threats": threats });
	}

	static #editImage() {
		new FilePicker({
			type: "image",
			current: this.item.img,
			callback: (path) => this.item.update({ img: path }),
		}).render();
	}

	async #addEntry(section) {
		const defaults = {
			limits: {
				name: t("Litm.ui.new-limit"),
				value: 6,
				consequence: "",
				isPrivate: false,
			},
			threats: {
				id: foundry.utils.randomID(),
				name: t("Litm.ui.new-threat"),
				threat: t("Litm.ui.name-threat"),
				consequences: [t("Litm.ui.name-consequence")],
			},
			secrets: {
				name: t("Litm.ui.new-secret"),
				description: t("Litm.ui.new-secret-description"),
				isRevealed: false,
			},
			specials: {
				id: foundry.utils.randomID(),
				name: t("Litm.ui.new-special"),
				description: t("Litm.ui.new-special-description"),
			},
		};
		if (!Object.hasOwn(defaults, section))
			throw new Error(`Unknown Challenge Add-On section: ${section}`);
		const values = this.item.system.toObject()[section] ?? [];
		const index = values.length;
		values.push(defaults[section]);
		if (section === "limits") this.#editingLimitIndex = index;
		await this.item.update({ [`system.${section}`]: values });
		this.#focus =
			section === "threats"
				? null
				: `[data-array="${section}"][data-index="${index}"][data-field="name"]`;
		await this.render({ force: true });
		if (section === "threats") this.#openThreat(index, true);
	}

	async #addEffect(type) {
		if (!["tag", "status", "might"].includes(type))
			throw new Error(`Unknown Challenge Add-On effect: ${type}`);
		const values = this.item.system.toObject().effects ?? [];
		const index = values.length;
		values.push({
			name: t(`Litm.ui.name-${type}`),
			type,
			value: type === "might" ? 3 : 0,
			values: type === "status" ? Array(6).fill(false) : [],
			isPrivate: false,
			isCrispy: false,
		});
		this.#editingEffectIndex = index;
		await this.item.update({ "system.effects": values });
		this.#focus = `[data-array="effects"][data-index="${index}"][data-field="name"]`;
		await this.render({ force: true });
	}

	static async #addConsequence(_event, target) {
		await this.#appendConsequence(Number(target.dataset.index));
	}
	static #editThreat(_event, target) {
		this.#openThreat(Number(target.dataset.index));
	}

	static async #increaseRating() {
		await this.item.update({
			"system.ratingBonus": Math.min(
				getChallengeAddonRatingMax(),
				this.item.system.ratingBonus + 1,
			),
		});
	}
	static async #decreaseRating() {
		await this.item.update({
			"system.ratingBonus": Math.max(0, this.item.system.ratingBonus - 1),
		});
	}

	_onClose(options) {
		this.#addEvents?.abort();
		this.#resizeObserver?.disconnect();
		this.#closeMenu();
		return super._onClose(options);
	}
}
