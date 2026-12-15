import { SharedStorage } from "../system/shared-storage.js";
import {
	getFellowshipActors,
	getOwningDocument,
	getOwningWindow,
	isFellowshipMember,
} from "../utils.js";
const { fromUuidSync } = foundry.utils;

/**
 * RollTargetPopup — floating popup to pick a character for tag roll selection.
 *
 * Shows only characters from the active fellowship (selected in Tag Manager).
 * Usage:
 *   RollTargetPopup.show(event, { tagId, tagName, ref })
 *     .then(result => { if (result) game.litm.addTagToRoll(...) })
 */
export class RollTargetPopup {
	/** @type {HTMLElement|null} */
	static #popup = null;
	static #resolve = null;
	static #state = "negative";
	static #listeners = null;

	static #setStateButton(button, state) {
		const doc = button.ownerDocument;
		const icon = doc.createElement("img");
		icon.className = "litm--roll-target-state-icon";
		icon.alt = "";
		icon.src = `systems/litm-rn/assets/media/icons/weakness-marker-litm_${state === "positive" ? "inactive" : "active"}.svg`;
		const label = doc.createElement("span");
		label.textContent = game.i18n.localize(
			state === "positive" ? "Litm.ui.helping" : "Litm.ui.hindering",
		);
		button.dataset.state = state;
		button.replaceChildren(icon, label);
	}

	static #fixedState(type) {
		if (["weaknessTag", "weaknessStoryTag"].includes(type))
			return "negative";
		if (
			["powerTag", "themeTag", "themeCrispy", "powerCrispy"].includes(type)
		)
			return "positive";
		return null;
	}

	/** Default direction for a Narrator selecting a tag on a character sheet. */
	static gmState(type) {
		return this.#fixedState(type) ?? "negative";
	}

	/** Choose the sign of a player tag outside the roll dialog. */
	static async playerState(event, tag) {
		const fixedState = this.#fixedState(tag.type);
		if (fixedState) return fixedState;
		this.hide();
		const doc = getOwningDocument(event);
		const popup = doc.createElement("div");
		popup.className = "litm--roll-target-popup";
		popup.tabIndex = -1;
		for (const state of ["negative", "positive"]) {
			const button = doc.createElement("button");
			button.type = "button";
			button.className = "litm--roll-target-state-btn";
			this.#setStateButton(button, state);
			button.addEventListener("click", () => {
				this.#resolve?.(state);
				this.hide();
			});
			popup.append(button);
		}
		return this.#open(event, popup);
	}

	/** Toggle the tag only for the target chosen by the Narrator. */
	static async selectTarget(event, options) {
		const result = await this.show(event, options);
		if (!result) return false;
		const { actorId, group, state, action } = result;
		const { tagId } = options;
		const ref = result.selectedRef ?? options.ref;
		if (group) {
			if (action === "remove")
				game.litm.gmRemoveTagFromRoll(actorId, ref, tagId);
			else game.litm.gmAddTagToRoll(actorId, ref, tagId, state);
		} else if (action === "remove")
			game.litm.removeTagFromRoll(actorId, ref, tagId);
		else game.litm.addTagToRoll(actorId, ref, tagId, state);
		return true;
	}

	/**
	 * Show the popup near the event target.
	 * @param {PointerEvent} event
	 * @param {{ tagId: string, tagName: string, ref: string, tagType?: string }} options
	 * @returns {Promise<{ action: 'add'|'remove', actorId: string, state: string }|null>}
	 */
	static show(event, { tagId, tagName, ref, tagType } = {}) {
		this.hide();
		const doc = getOwningDocument(event);

		const characters = this.#getTargetActors();
		if (characters.length === 0) {
			ui.notifications.warn(
				game.i18n.localize("Litm.ui.no-characters-for-roll"),
			);
			return Promise.resolve(null);
		}

		// Check if the SOURCE actor (whose tag is being clicked) is in the tag manager
		// in either Story Tags or Scene Tags.
		const storyConfig = SharedStorage.readStoryConfig() || {
			actors: [],
		};
		const storyActorRefs = new Set(storyConfig.actors || []);
		const sceneConfig = SharedStorage.readSceneConfig(canvas.scene) || {
			actors: [],
		};
		const sceneActorRefs = new Set(
			(sceneConfig.actors || []).map((a) => a.ref),
		);
		const fellowshipId =
			game.settings.get("litm-rn", "selectedFellowship") || null;
		const sourceActor =
			ref?.includes(".") && !ref.startsWith("story-theme-")
				? fromUuidSync(ref)
				: null;
		const isFellowshipActor =
			!!fellowshipId && isFellowshipMember(fellowshipId, sourceActor?.id);
		const sourceInManager =
			ref === "story" ||
			ref === "scene" ||
			ref?.startsWith("scene:") ||
			ref === "fellowship" ||
			ref?.startsWith("story-theme-") ||
			storyActorRefs.has(ref) ||
			sceneActorRefs.has(ref) ||
			isFellowshipActor;

		// Create popup element
		const popup = doc.createElement("div");
		popup.className = "litm--roll-target-popup";
		popup.dataset.tagId = tagId;
		popup.dataset.ref = ref;
		popup.setAttribute("tabindex", "-1");

		// Warning if source actor is not in the tag manager
		if (!sourceInManager) {
			const actorName = sourceActor?.name || ref;
			const warning = doc.createElement("div");
			warning.className = "litm--roll-target-warning";
			warning.textContent = game.i18n.format("Litm.ui.not-in-tag-manager", {
				actor: actorName,
			});
			popup.appendChild(warning);
		}

		const fixedState = this.#fixedState(tagType);
		if (!fixedState) {
			const toggleRow = doc.createElement("div");
			toggleRow.className = "litm--roll-target-toggle";
			const toggleBtn = doc.createElement("button");
			toggleBtn.type = "button";
			toggleBtn.className = "litm--roll-target-state-btn";
			this.#setStateButton(toggleBtn, this.#state);
			toggleBtn.addEventListener("click", () => {
				this.#state = this.#state === "positive" ? "negative" : "positive";
				this.#setStateButton(toggleBtn, this.#state);
			});
			toggleRow.appendChild(toggleBtn);
			popup.appendChild(toggleRow);
		}

		// Label
		const label = doc.createElement("div");
		label.className = "litm--roll-target-label";
		label.textContent = game.i18n.format("Litm.ui.select-roll-target", {
			tag: tagName || "",
		});
		popup.appendChild(label);

		// Portraits row
		const portraits = doc.createElement("div");
		portraits.className = "litm--roll-target-portraits";
		const fellowship = game.items.get(fellowshipId);
		for (const actor of [fellowship, ...characters].filter(Boolean)) {
			const group = actor === fellowship;
			const name = group
				? `${actor.name} (${game.i18n.localize("Litm.ui.acting-together")})`
				: actor.name;
			const selections = (
				group ? game.litm.gmRollSelection : game.litm.rollSelection
			).get(actor.id);
			let selectedRef;
			if (selections?.get(ref)?.has(tagId)) selectedRef = ref;
			else {
				for (const [source, tags] of selections ?? []) {
					if (!tags.has(tagId)) continue;
					selectedRef = source;
					break;
				}
			}
			const isSelected = selectedRef !== undefined;
			const btn = doc.createElement("button");
			btn.type = "button";
			btn.className = `litm--roll-target-actor${isSelected ? " selected" : ""}`;
			btn.dataset.actorId = actor.id;
			btn.dataset.tooltip = name;
			const video = foundry.helpers.media.VideoHelper.hasVideoExtension(
				actor.img,
			);
			const portrait = doc.createElement(video ? "video" : "img");
			if (video) {
				portrait.muted = true;
				portrait.loop = true;
				portrait.autoplay = true;
				portrait.playsInline = true;
			} else portrait.alt = name;
			portrait.src = actor.img;
			btn.setAttribute("aria-label", name);
			btn.appendChild(portrait);
			btn.addEventListener("click", () => {
				this.#resolve?.({
					action: isSelected ? "remove" : "add",
					selectedRef,
					actorId: actor.id,
					group,
					state: fixedState ?? this.#state,
				});
				this.hide();
			});
			portraits.appendChild(btn);
		}
		popup.appendChild(portraits);

		return this.#open(event, popup);
	}

	static #open(event, popup) {
		const doc = getOwningDocument(event);
		const win = getOwningWindow(event);
		doc.body.appendChild(popup);
		if (event.target?.closest?.(":popover-open")) {
			popup.popover = "manual";
			popup.showPopover();
		}
		const listeners = new AbortController();
		this.#listeners = listeners;
		win.requestAnimationFrame(() => {
			if (listeners.signal.aborted) return;
			doc.addEventListener(
				"mousedown",
				(e) => {
					if (!popup.contains(e.target)) this.hide();
				},
				{ signal: listeners.signal },
			);
			popup.addEventListener(
				"blur",
				() => {
					win.requestAnimationFrame(() => {
						if (!listeners.signal.aborted && !popup.contains(doc.activeElement))
							this.hide();
					});
				},
				{ signal: listeners.signal },
			);
			popup.focus();
		});

		// Position near event
		const rect = event.target?.getBoundingClientRect?.();
		if (rect) {
			let top = rect.bottom + 4;
			let left = rect.left;
			const popupRect = popup.getBoundingClientRect();
			if (left + popupRect.width > win.innerWidth) {
				left = win.innerWidth - popupRect.width - 8;
			}
			if (top + popupRect.height > win.innerHeight) {
				top = rect.top - popupRect.height - 4;
			}
			top = Math.max(4, top);
			left = Math.max(4, left);
			// If popup still overflows viewport after clamping, enable scroll
			if (top + popupRect.height > win.innerHeight) {
				popup.style.overflowY = "auto";
				popup.style.maxHeight = `${win.innerHeight - top - 4}px`;
			}
			popup.style.top = `${top}px`;
			popup.style.left = `${left}px`;
		} else {
			popup.style.top = "50%";
			popup.style.left = "50%";
			popup.style.transform = "translate(-50%, -50%)";
		}

		this.#popup = popup;

		return new Promise((resolve) => {
			this.#resolve = resolve;
		});
	}

	/**
	 * Get characters that can receive tag roll selections:
	 * Only characters in the active fellowship (selected in Tag Manager).
	 */
	static #getTargetActors() {
		const fellowshipId =
			game.settings.get("litm-rn", "selectedFellowship") || null;
		if (!fellowshipId) return [];

		return getFellowshipActors(fellowshipId).filter(
			(actor) => actor.type === "character",
		);
	}

	/** Close the popup without selecting */
	static hide() {
		this.#listeners?.abort();
		this.#listeners = null;
		if (this.#popup) {
			this.#popup.remove();
			this.#popup = null;
		}
		if (this.#resolve) {
			this.#resolve(null);
			this.#resolve = null;
		}
		this.#state = "negative";
	}
}
