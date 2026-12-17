import { createBackpackEffect } from "../actor/character/backpack-tags.js";
import { bindBackpackSorting } from "../components/backpack-sorting.js";
import { bindNoticedTagSorting } from "../components/noticed-tag-sorting.js";
import {
	backpackEffectTransferType,
	writeTagDragData,
} from "../components/tag-drag-data.js";
import { bindThemeTagSorting } from "../components/theme-tag-sorting.js";
import { cloneCollection } from "../data/keyed-collections.js";
import { bindRoteCards, getActorRotes } from "../item/rote/rote-launcher.js";
import { storyStatuses } from "../item/storytheme/statuses.js";
import { commonSelection } from "../system/common-roll.js";
import { createPrivate } from "../system/private-creation.js";
import { confirmDelete } from "../utils.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const sections = ["tags", "themes", "backpack", "hero", "notes", "rotes"];
const challengeSections = ["tags", "threats", "specials", "details"];
const challengeLabels = {
	threats: "Litm.hud.threats",
	specials: "Litm.other.specials",
};
const supportsHud = (actor) =>
	actor?.isOwner && ["character", "challenge"].includes(actor.type);
const windows = new Map();
const sharedHudId = "litm-token-hud";
const sharedSectionByActorType = new Map();
const key = (section) => `Litm.hud.${section}`;
const enrich = (html) =>
	foundry.applications.ux.TextEditor.implementation.enrichHTML(html || "");
const escapeText = (value) => foundry.utils.escapeHTML(value ?? "");

class CharacterHud extends HandlebarsApplicationMixin(ApplicationV2) {
	static DEFAULT_OPTIONS = {
		classes: ["litm", "litm--character-hud"],
		position: { width: 400, height: "auto" },
	};
	static PARTS = {
		main: { template: "systems/litm-rn/templates/apps/character-hud.html" },
	};

	section = "tags";
	openThreats = new Set();
	backpackArchive = false;
	#backpackListeners;

	get title() {
		return game.i18n.localize(
			key(this.actor?.type === "challenge" ? "challenge-title" : "title"),
		);
	}

	get storageKey() {
		return ["litm-hud", game.world.id, game.user.id, this.id].join("/");
	}

	async _prepareContext() {
		const actor = this.actor;
		if (!actor?.isOwner) return {};
		const system = actor.system;
		const section = this.section;
		const challenge = actor.type === "challenge";
		const groups = [];
		const add = (name, tags = [], specials = [], theme = null) =>
			groups.push({ name, tags, specials, theme });
		if (section === "specials") add("", [], system.specials);
		if (section === "backpack" && !this.backpackArchive)
			add("", system.backpackTags);
		if (section === "hero") {
			for (const tag of system.fellowRelationships)
				add(game.actors.get(tag.fellowActorId)?.name, [tag]);
			if (system.quintessences.length) add("", [], system.quintessences);
		}
		if (section === "themes") {
			for (const theme of system.themes.filter((theme) => !theme.isEmpty)) {
				const power = theme.powerTags.map((tag) => ({
					...tag,
					type: "powerTag",
					sortField: "powerTags",
				}));
				if (theme.themeTag)
					power.unshift({ ...theme.themeTag, type: "powerTag" });
				const weakness = theme.weaknessTags.map((tag) => ({
					...tag,
					type: "weaknessTag",
					sortField: "weaknessTags",
					isHindering: true,
				}));
				add(
					theme.themeTag?.name || theme.name,
					[...power, ...weakness],
					theme.specials,
					theme,
				);
			}
		}
		for (const group of groups) {
			if (group.theme) {
				const icons = CONFIG.litm.themeicon_src;
				group.theme = {
					id: group.theme.id,
					mightIcon: `${icons[group.theme.level] || icons.origin}-color_litm_icn.svg`,
					motivation: group.theme.motivation?.trim(),
					enrichedNote: await enrich(group.theme.note),
				};
			}
			group.specials = await Promise.all(
				group.specials.map(async (special) => ({
					id: special.id,
					name: special.name,
					description: special.description,
					enrichedDescription: await enrich(special.description),
				})),
			);
		}
		const rotes = section === "rotes" ? getActorRotes(actor) : [];
		const effects = section === "tags" ? ui.combat.getHudTags(actor) : [];
		const backpackStories =
			section === "backpack"
				? actor.itemTypes.story
						.filter(
							(item) =>
								Boolean(item.system.isArchived) === this.backpackArchive,
						)
						.sort((a, b) => a.sort - b.sort)
						.map((item) => ({
							ref: `story-theme-${item.uuid}`,
							id: item.id,
							name: item.name,
							img: item.img,
							level: item.system.level || "origin",
							tags: [
								{ ...item.system.themeTag.toObject(), type: "powerTag" },
								...item.system.powerTags.map((tag) => ({
									...tag.toObject(),
									type: "powerTag",
									sortField: "powerTags",
								})),
								...item.system.weaknessTags.map((tag) => ({
									...tag.toObject(),
									type: "weaknessTag",
									sortField: "weaknessTags",
								})),
								...storyStatuses(item),
							],
						}))
				: [];
		const selectionRefs = [
			actor.uuid,
			...backpackStories.map((story) => story.ref),
		];
		const effectSelections = {};
		const personal = ["hero", "themes", "backpack"].includes(section);
		for (const ref of selectionRefs) {
			for (const [id, state] of commonSelection().get(ref) ?? []) {
				effectSelections[id] = {
					common: true,
					burned: state === "burned",
					portraits: [],
				};
			}
		}
		for (const [actorId, refs] of game.litm.rollSelection) {
			if (personal && actorId !== actor.id) continue;
			if (!personal && !game.user.isGM && actorId !== game.user.character?.id)
				continue;
			for (const [id, state] of selectionRefs.flatMap((ref) => [
				...(refs.get(ref) ?? []),
			])) {
				effectSelections[id] ??= { portraits: [] };
				const selected = effectSelections[id];
				if (game.user.isGM && !personal) {
					const hero = game.actors.get(actorId);
					if (hero) selected.portraits.push({ img: hero.img, name: hero.name });
				} else if (!selected.common) {
					selected.active = true;
					selected.burned = state === "burned";
				}
			}
		}
		return {
			actor,
			effectSelections,
			section,
			groups,
			effects,
			rotes,
			backpackStories,
			backpackArchive: this.backpackArchive,
			archiveTags: system.backpackArchive,

			challenge,
			threats:
				section === "threats" &&
				(await Promise.all(
					actor.itemTypes.threat.map(async (item) => ({
						id: item.id,
						open: this.openThreats.has(item.id),
						name: item.name,
						description: item.system.threat,
						consequences: await Promise.all(
							item.system.consequences.map((text) =>
								foundry.applications.ux.TextEditor.implementation.enrichHTML(
									text,
									{ relativeTo: actor, secrets: actor.isOwner },
								),
							),
						),
					})),
				)),
			category: section === "details" && system.category?.trim(),
			challengeDescription:
				section === "details" &&
				(await foundry.applications.ux.TextEditor.implementation.enrichHTML(
					system.note || "",
					{ relativeTo: actor, secrets: actor.isOwner },
				)),
			secrets:
				section === "details" &&
				(await Promise.all(
					system.secrets.map(async (secret) => ({
						...secret,
						open: this.openSecrets?.has(secret.id),
						description:
							secret.isRevealed && (await enrich(secret.description)),
					})),
				)),
			buttons: (challenge ? challengeSections : sections).map((id) => ({
				id,
				label: challengeLabels[id] ?? key(id),
				active: section === id,
			})),
			note: section === "notes" && (await enrich(system.note)),
			noticed:
				section === "notes" &&
				(await Promise.all(
					system.noticedTags.map(async (tag) => ({
						id: tag.id,
						enrichedName:
							await foundry.applications.ux.TextEditor.implementation.enrichHTML(
								`{${escapeText(tag.name)}}`,
								{ inline: true },
							),
					})),
				)),
			bio: section === "hero" && (await enrich(system.bio)),
		};
	}

	_onRender(context, options) {
		super._onRender(context, options);
		const actor = context.actor;
		const root = this.element;
		root.hidden = Boolean(this.selectionHidden);
		const bind = (selector, event, fn) =>
			root
				.querySelectorAll(selector)
				.forEach((el) => el.addEventListener(event, fn));
		this.#backpackListeners?.abort();
		if (!actor?.isOwner) return;
		this.#backpackListeners = new AbortController();
		bindThemeTagSorting(root, actor, this.#backpackListeners.signal);
		if (context.section === "backpack") {
			bindBackpackSorting(root, actor, this.#backpackListeners.signal);
			bind("[data-drag-story]", "dragstart", (event) => {
				const item = actor.items.get(event.currentTarget.dataset.dragStory);
				if (!item) return;
				event.dataTransfer.setData(
					"text/plain",
					JSON.stringify(item.toDragData()),
				);
				event.dataTransfer.effectAllowed = "copyMove";
			});
			bind("[data-delete-story]", "click", async (event) => {
				const id = event.currentTarget.dataset.deleteStory;
				if (await confirmDelete("Litm.other.story-theme"))
					await actor.deleteEmbeddedDocuments("Item", [id]);
			});
		}
		bindNoticedTagSorting(root, actor);
		bind("[data-hud-grip]", "dblclick", () =>
			actor.sheet.render({ force: true }),
		);
		bind("[data-hud-roll]", "click", () => actor.sheet.renderRollDialog());
		bind("[data-hud-close]", "click", () => this.close());
		bind("[data-hud-grip]", "pointerdown", (event) => {
			if (event.button !== 0) return;
			event.preventDefault();
			const grip = event.currentTarget;
			const pointer = event.pointerId;
			const dx = event.clientX - this.position.left;
			const dy = event.clientY - this.position.top;
			const move = (e) => {
				if (e.pointerId !== pointer) return;
				this.setPosition({
					left: Math.max(
						0,
						Math.min(innerWidth - root.offsetWidth, e.clientX - dx),
					),
					top: Math.max(
						0,
						Math.min(innerHeight - root.offsetHeight, e.clientY - dy),
					),
				});
				this.#rememberEdge();
			};
			const end = (e) => {
				if (e.pointerId !== pointer) return;
				grip.removeEventListener("pointermove", move);
				grip.removeEventListener("lostpointercapture", end);
				this.#rememberEdge();
				localStorage.setItem(
					this.storageKey,
					JSON.stringify({
						left: this.position.left,
						top: this.position.top,
						bottomGap: this.bottomGap,
					}),
				);
			};
			grip.setPointerCapture(pointer);
			grip.addEventListener("pointermove", move);
			grip.addEventListener("lostpointercapture", end);
		});
		bind("[data-section]", "click", (e) => {
			this.backpackArchive = false;
			this.section = e.currentTarget.dataset.section;
			if (this.id === sharedHudId)
				sharedSectionByActorType.set(actor.type, this.section);
			this.render();
		});
		bind("details[data-threat]", "toggle", (event) => {
			const details = event.currentTarget;
			if (!details.isConnected || this.actor !== actor) return;
			if (details.open) this.openThreats.add(details.dataset.threat);
			else this.openThreats.delete(details.dataset.threat);
		});
		bind("details[data-secret]", "toggle", (event) => {
			if (!event.currentTarget.isConnected || this.actor !== actor) return;
			const details = event.currentTarget;
			this.openSecrets ??= new Set();
			if (details.open) this.openSecrets.add(details.dataset.secret);
			else this.openSecrets.delete(details.dataset.secret);
		});
		bind("[data-toggle-secret]", "click", async (event) => {
			const secrets = cloneCollection(actor.system.secrets);
			const secret = secrets.find(
				(entry) => entry.id === event.currentTarget.dataset.toggleSecret,
			);
			if (!secret) return;
			secret.isRevealed = !secret.isRevealed;
			await actor.update({ "system.secrets": secrets });
		});
		bind("[data-open-story]", "click", (e) =>
			actor.items
				.get(e.currentTarget.dataset.openStory)
				?.sheet.render({ force: true }),
		);
		bind("[data-backpack-view]", "click", (e) => {
			this.backpackArchive = e.currentTarget.dataset.backpackView === "archive";
			this.render();
		});
		const editBackpackTag = (event, row = null) => {
			const archived = this.backpackArchive;
			const field = archived ? "backpackArchive" : "backpackTags";
			const id = row?.dataset.id;
			const label = row?.querySelector(".litm--tm-tag-text");
			const isPrivate = !row && createPrivate(event);
			const editor = document.createElement("span");
			editor.className = "hud-backpack-editor";
			editor.contentEditable = "plaintext-only";
			if (label) {
				editor.textContent = label.textContent;
				label.replaceWith(editor);
			} else root.querySelector(".hud-group-tags").append(editor);
			editor.focus();
			editor.addEventListener("keydown", (e) => {
				if (e.isComposing || !["Enter", "Escape"].includes(e.key)) return;
				e.preventDefault();
				if (e.key === "Escape") editor.textContent = "";
				editor.blur();
			});
			editor.addEventListener(
				"blur",
				async () => {
					const name = editor.textContent.trim();
					if (label) editor.replaceWith(label);
					else editor.remove();
					if (!name) return;
					const tags = cloneCollection(actor.system[field]);
					if (id) {
						const tag = tags.find((entry) => entry.id === id);
						if (!tag || tag.name === name) return;
						const effect =
							!archived &&
							(actor.effects.get(id) ??
								actor.effects.find(
									(entry) =>
										entry.flags?.["litm-rn"]?.ownerType === "backpack" &&
										entry.name === tag.name,
								));
						tag.name = name;
						const changes = { [`system.${field}`]: tags };
						if (effect) changes.effects = [{ _id: effect.id, name }];
						await actor.update(changes, { validate: false });
						Hooks.callAll("litmActorDataUpdated", actor.uuid);
						return;
					}
					const tag = {
						id: foundry.utils.randomID(),
						name,
						type: "backpack",
						isPrivate,
						isScratched: false,
					};
					tags.push(tag);
					await actor.update(
						{ [`system.${field}`]: tags },
						{ validate: false },
					);
					if (!archived) await createBackpackEffect(actor, tag);
					Hooks.callAll("litmActorDataUpdated", actor.uuid);
				},
				{ once: true },
			);
		};
		bind("[data-add-backpack-tag]", "click", (event) => editBackpackTag(event));
		if (context.section === "rotes") bindRoteCards(root);
		const manager = ui.combat;
		const selectAction = game.user.isGM ? "select" : "player-select";
		const groupTags = new Map(
			context.groups.flatMap((group) => group.tags.map((tag) => [tag.id, tag])),
		);
		for (const row of root.querySelectorAll(
			".hud-group [data-roll]:not([data-bag-sort], [data-theme-tag-sort])",
		)) {
			row.draggable = true;
			row.addEventListener("dragstart", (event) => {
				const tag = groupTags.get(row.dataset.id);
				if (!tag) return;
				writeTagDragData(event, tag, {
					sourceActorUuid: actor.uuid,
					sourceTagId: tag.id,
				});
			});
		}
		const storiesByRef = new Map(
			context.backpackStories.map((story) => [story.ref, story]),
		);
		for (const row of root.querySelectorAll(
			"[data-hud-story] [data-roll]:not([data-theme-tag-sort])",
		)) {
			row.draggable = true;
			row.addEventListener("dragstart", (event) => {
				const tag = storiesByRef
					.get(row.dataset.ref)
					?.tags.find((entry) => entry.id === row.dataset.id);
				if (!tag) return;
				writeTagDragData(event, tag, {
					sourceActorUuid: actor.uuid,
					type: tag.type === "status" ? "status" : "litmStoryThemeTag",
				});
			});
		}
		bind(
			".hud-group [data-roll], [data-hud-story] [data-roll]",
			"click",
			(e) => {
				if (e.target.isContentEditable) return;
				const target = e.currentTarget;
				const { id, ref } = target.dataset;
				const story = storiesByRef.get(ref);
				const tag = story
					? story.tags.find((entry) => entry.id === id)
					: groupTags.get(id);
				// Embedded theme tags share the sheet's actor ref. Statuses use the item.
				const source = story && tag?.type !== "status" ? actor.uuid : ref;
				return manager[selectAction](
					e,
					target,
					{ ref: source, id },
					tag,
					actor,
				);
			},
		);
		bind(".hud-group [data-roll], [data-archive-tag]", "contextmenu", (e) => {
			e.preventDefault();
			const row = e.currentTarget;
			actor.sheet.openHudTagMenu(
				e,
				context.section === "backpack" ? () => editBackpackTag(e, row) : null,
			);
		});
		bind("[data-hud-story] [data-context-tag]", "contextmenu", (event) => {
			if (event.currentTarget.dataset.tagType === "status")
				return manager.handleRibbonTagEvent(event);
			event.preventDefault();
			event.stopPropagation();
			actor.sheet.openHudTagMenu(event);
		});
		for (const wrapper of root.querySelectorAll("[data-hud-story]")) {
			const card = wrapper.querySelector(".hud-limit-card");
			if (!card) continue;
			const show = () => {
				if (!card.isConnected || root.hidden) return;
				if (!card.matches(":popover-open")) card.showPopover();
				const rect = wrapper.getBoundingClientRect();
				card.style.left = `${Math.max(0, Math.min(rect.left, innerWidth - card.offsetWidth))}px`;
				card.style.top = `${rect.bottom + card.offsetHeight <= innerHeight ? rect.bottom : Math.max(0, rect.top - card.offsetHeight)}px`;
			};
			wrapper.addEventListener("pointerenter", show);
			let sorting = false;
			card.addEventListener(
				"dragstart",
				() => {
					sorting = true;
				},
				true,
			);
			card.addEventListener(
				"dragend",
				() => {
					sorting = false;
					if (!wrapper.matches(":hover")) card.hidePopover();
				},
				true,
			);
			wrapper.addEventListener("pointerleave", () => {
				if (!sorting) card.hidePopover();
			});
		}
		bind("[data-effect]", "click", (e) => {
			if (
				e.target.isContentEditable ||
				e.target.closest("litm-roll-direction") ||
				e.currentTarget.dataset.tagType === "limit"
			)
				return;
			const target = e.currentTarget.querySelector(".litm--tm-tag-name");
			// Shared effects go to the assigned hero, even when viewing another HUD.
			return manager[selectAction](e, target, target.dataset);
		});
		bind("[data-effect]", "contextmenu", (event) =>
			manager.handleRibbonTagEvent(event),
		);
		const backpackTransfer = backpackEffectTransferType(actor);
		const destinations = this.backpackArchive
			? '[data-section="backpack"]'
			: '[data-section="backpack"], .hud-body[data-panel="backpack"] .hud-content';
		for (const type of ["dragover", "dragleave", "drop"]) {
			bind(destinations, type, async (event) => {
				const target = event.currentTarget;
				if (type === "dragleave") {
					if (!target.contains(event.relatedTarget))
						target.classList.remove("hud-backpack-drop");
					return;
				}
				if (!event.dataTransfer.types.includes(backpackTransfer)) {
					// A status released on the tab should stay in its current limit.
					if (target.dataset.section === "backpack") event.stopPropagation();
					return;
				}
				event.stopPropagation();
				event.preventDefault();
				if (type === "dragover") {
					event.dataTransfer.dropEffect = "move";
					target.classList.add("hud-backpack-drop");
					return;
				}
				target.classList.remove("hud-backpack-drop");
				await actor.sheet.moveEffectToBackpack(
					event.dataTransfer.getData(backpackTransfer),
				);
			});
		}
		for (const type of ["dragstart", "dragend", "dragover", "drop"]) {
			bind(".hud-body", type, async (event) => {
				if (!event.target.closest(".hud-effects")) {
					if (type !== "dragover" && type !== "drop") return;
					if (
						!event.dataTransfer.types.includes("application/litm-tag-manager")
					)
						return;
					const source = event.currentTarget.querySelector(
						".hud-effects .litm--tm-limit-contents [data-effect].litm--tm-dragging",
					);
					if (!source) return;
					event.preventDefault();
					event.stopPropagation();
					if (type === "dragover") {
						event.dataTransfer.dropEffect = "copy";
						return;
					}
					await manager.detachRibbonStatus(
						actor.uuid,
						source.closest("[data-limit-id]").dataset.limitId,
						source.dataset.effect,
					);
					if (this.rendered) await this.render();
					return;
				}
				if (type !== "dragstart") event.stopPropagation();
				if (type === "dragstart" && actor.type === "character") {
					const row = event.target.closest("[data-effect]");
					if (row?.dataset.tagType === "tag") {
						const effect = actor.effects.get(row.dataset.effect);
						const flags = effect?.flags?.["litm-rn"];
						if (
							flags?.type === "tag" &&
							!flags.ownerType &&
							!flags.values?.some(Boolean)
						)
							event.dataTransfer.setData(backpackTransfer, effect.id);
					}
				}
				if (type === "dragstart" && !game.user.isGM) {
					const row = event.target.closest("[data-effect]");
					const effect = actor.effects.get(row?.dataset.effect);
					const flags = effect?.flags?.["litm-rn"];
					if (["tag", "status"].includes(flags?.type)) {
						writeTagDragData(
							event,
							{ ...flags, name: effect.name },
							{ sourceActorUuid: actor.uuid, sourceTagId: effect.id },
						);
						return;
					}
				}
				await manager.handleRibbonTagEvent(event);
				if (type === "drop" && this.rendered) await this.render();
			});
		}
		bind("[data-create]", "click", async (e) => {
			const button = e.currentTarget;
			if (this.creatingEffect) return;
			this.creatingEffect = true;
			try {
				let createdId;
				await manager[`add-${button.dataset.create}`](
					e,
					button,
					{ section: `actor-${actor.uuid}` },
					(id) => {
						createdId = id;
					},
				);
				if (
					this.actor !== actor ||
					!this.rendered ||
					this.selectionHidden ||
					this.section !== "tags"
				)
					return;
				await this.render();
				const row =
					createdId &&
					this.element.querySelector(
						`[data-effect="${CSS.escape(createdId)}"]`,
					);
				if (row && this.actor === actor && !this.selectionHidden) {
					this.bringToFront();
					manager.editRibbonTag(row);
				}
			} finally {
				this.creatingEffect = false;
			}
		});
		const saveNoticed = (tags) =>
			actor.update({ "system.noticedTags": tags }, { validate: false });
		const editNoticed = (editor, id) => {
			if (editor.isContentEditable) return;
			const original = actor.system.noticedTags.find((tag) => tag.id === id);
			editor.textContent = original?.name ?? "";
			editor.contentEditable = "plaintext-only";
			editor.focus();
			const controller = new AbortController();
			editor.addEventListener(
				"keydown",
				(event) => {
					if (event.key === "Enter" && !event.isComposing) {
						event.preventDefault();
						editor.blur();
					}
				},
				{ signal: controller.signal },
			);
			editor.addEventListener(
				"blur",
				async () => {
					controller.abort();
					editor.removeAttribute("contenteditable");
					const name = editor.textContent.trim();
					const tags = cloneCollection(actor.system.noticedTags);
					const index = tags.findIndex((tag) => tag.id === id);
					if (index >= 0 && !name) tags.splice(index, 1);
					else if (name && (index >= 0 || !original)) {
						const tag = index >= 0 ? tags[index] : { id };
						tag.name = name;
						tag.type = /-\d+$/.test(name) ? "status" : "tag";
						if (index < 0) tags.push(tag);
					} else {
						this.render();
						return;
					}
					await saveNoticed(tags);
					if (this.rendered && editor.isConnected) this.render();
				},
				{ once: true },
			);
		};
		bind("[data-notice]", "click", () => {
			const row = document.createElement("li");
			const editor = document.createElement("span");
			editor.className = "litm--noticed-tag-name";
			row.append(editor);
			root.querySelector(".litm--noticed-tags").append(row);
			editNoticed(editor, foundry.utils.randomID());
		});
		bind("[data-noticed-id]", "dblclick", (event) =>
			editNoticed(event.currentTarget, event.currentTarget.dataset.noticedId),
		);
		bind("[data-remove-noticed]", "click", (event) =>
			saveNoticed(
				cloneCollection(actor.system.noticedTags).filter(
					(tag) => tag.id !== event.currentTarget.dataset.removeNoticed,
				),
			),
		);
		bind(
			".hud-group [data-roll], [data-hud-story] [data-roll]",
			"keydown",
			(event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					event.currentTarget.click();
				}
			},
		);
		bind("[data-share]", "click", async (e) => {
			const id = e.currentTarget.dataset.share;
			const special = context.groups
				.flatMap((g) => g.specials)
				.find((s) => s.id === id);
			if (special)
				await CONFIG.ChatMessage.documentClass.create({
					speaker: CONFIG.ChatMessage.documentClass.getSpeaker({ actor }),
					content: `<strong>${escapeText(special.name)}</strong> ${await enrich(special.description)}`,
				});
		});
		if (options.isFirstRender) {
			const rect = document.querySelector("#hotbar")?.getBoundingClientRect();
			let pos;
			try {
				pos = JSON.parse(localStorage.getItem(this.storageKey));
			} catch {
				// Fall back to the hotbar when the saved position is unavailable.
			}
			this.setPosition({
				left: Math.max(
					0,
					Math.min(
						innerWidth - root.offsetWidth,
						pos?.left ?? rect?.left ?? 12,
					),
				),
				top: Math.max(
					26,
					Math.min(
						innerHeight - root.offsetHeight,
						(Number.isFinite(pos?.bottomGap)
							? innerHeight - pos.bottomGap - root.offsetHeight
							: pos?.top) ??
							(rect?.top || innerHeight - 64) - root.offsetHeight - 8,
					),
				),
			});
			this.#rememberEdge();
			this.onViewportResize = () => this.#rememberEdge();
			window.addEventListener("resize", this.onViewportResize);
		}
	}

	#rememberEdge() {
		const rect = this.element.getBoundingClientRect();
		this.bottomGap =
			rect.top + rect.height / 2 >= innerHeight / 2
				? Math.max(0, innerHeight - rect.bottom)
				: null;
		const above = this.bottomGap !== null;
		this.element.dataset.expand = above ? "up" : "down";
		this.element.style.setProperty(
			"--hud-room",
			`${Math.max(32, above ? rect.top - 28 : innerHeight - rect.bottom - 4)}px`,
		);
	}

	_onClose(options) {
		window.removeEventListener("resize", this.onViewportResize);
		windows.delete(this.id);
		super._onClose(options);
		if (
			this.id !== sharedHudId &&
			canvas.tokens?.controlled.some(
				(token) => token.actor?.uuid === this.actor.uuid,
			)
		)
			syncSelection();
	}
}

const personalHudId = (actor) => `litm-hud-${actor.uuid.replaceAll(".", "-")}`;

export function togglePersonalHud(actor) {
	const app = windows.get(personalHudId(actor));
	if (app) return app.close();
	return openCharacterHud(actor);
}

/** Open or refocus an actor-bound HUD or one of its content windows. */
export function openCharacterHud(actor, shared = false) {
	if (!supportsHud(actor)) return;
	const personalId = personalHudId(actor);
	if (shared && windows.has(personalId)) {
		hideSharedHud();
		return;
	}
	if (!shared && windows.get(sharedHudId)?.actor?.uuid === actor.uuid)
		hideSharedHud();
	const id = shared ? sharedHudId : personalId;
	const app = windows.get(id) ?? new CharacterHud({ id });

	if (shared) app.section = sharedSectionByActorType.get(actor.type) ?? "tags";
	if (app.actor !== actor) {
		app.openSecrets = null;
		app.openThreats.clear();
	}
	if (app.actor !== actor || app.selectionHidden) {
		app.backpackArchive = false;
	}
	app.selectionHidden = false;
	app.actor = actor;
	windows.set(id, app);
	if (app.element) app.element.hidden = false;
	app.render({ force: true });
	if (!shared && app.rendered) app.bringToFront();
}

let frame;
function hideSharedHud() {
	const app = windows.get(sharedHudId);
	if (!app) return;
	app.selectionHidden = true;
	if (app.element) app.element.hidden = true;
}

function syncSelection(token) {
	cancelAnimationFrame(frame);
	frame = requestAnimationFrame(() => {
		const selected = token?.controlled
			? token
			: canvas.tokens?.controlled.at(-1);
		if (
			!game.settings.get("litm-rn", "disableTokenHuds") &&
			supportsHud(selected?.actor)
		)
			openCharacterHud(selected.actor, true);
		else hideSharedHud();
	});
}
Hooks.on("controlToken", syncSelection);
Hooks.on("litmTokenHudSettingChanged", () => syncSelection());
Hooks.on("canvasReady", () => syncSelection());
Hooks.on("canvasTearDown", () => {
	cancelAnimationFrame(frame);
	windows.get("litm-token-hud")?.close();
});
for (const hook of [
	"updateActor",
	"createActiveEffect",
	"updateActiveEffect",
	"deleteActiveEffect",
	"createItem",
	"updateItem",
	"deleteItem",
	"litmActorDataUpdated",
]) {
	Hooks.on(hook, (doc) => {
		for (const app of windows.values()) {
			if (!app.actor.isOwner) {
				app.close();
				continue;
			}
			if (
				(doc?.type === "fellowship" && app.section === "hero") ||
				[doc?.uuid, doc?.parent?.uuid, doc].includes(app.actor.uuid)
			)
				refreshHud(app);
		}
	});
}
Hooks.on("deleteActor", (actor) => {
	for (const app of windows.values())
		if (app.actor.uuid === actor.uuid) app.close();
});

function refreshHud(app) {
	if (app.creatingEffect && app.section === "tags") return;
	const editor = app.element?.querySelector(
		'[contenteditable="plaintext-only"]',
	);
	if (editor)
		editor.addEventListener(
			"blur",
			() => {
				if (app.rendered) app.render();
			},
			{ once: true },
		);
	else app.render();
}

Hooks.on("litmRollSelectionUpdated", () => {
	for (const app of windows.values()) refreshHud(app);
});
