let restrictions = new Map();
const keyOf = (ref, id) => JSON.stringify([ref, id]);

/** Display the hero’s own effects in Hero even when everyone can select them. */
export function heroRef(actor, ref) {
	if (!actor || !ref) return false;
	if (ref === actor.uuid || ref === actor.id || ref === "camp") return true;
	if (!ref.startsWith("story-theme-")) return false;
	const source = ref.slice("story-theme-".length);
	return (
		source.startsWith(`${actor.uuid}.Item.`) || !!actor.items?.has?.(source)
	);
}

/** Selection scope is independent of the heading used in the dialog. */
export function personalRollTag(actor, ref, id) {
	if (!actor) return false;
	if (ref === "fellowship")
		return !!game.litm?.getAcceptedSharedTag?.(actor.id, id);
	if (!heroRef(actor, ref)) return false;
	if (ref === "camp" || ref.startsWith("story-theme-")) return true;
	const effect = actor.effects?.get?.(id);
	const flags = effect?.flags?.["litm-rn"];
	if (flags?.ownerType) return true;
	if (flags && ["tag", "status", "might"].includes(flags.type)) return false;
	return ![actor.system?.storyTags, actor.system?.statuses].some((tags) =>
		tags?.some((tag) => tag.id === id),
	);
}

/** Toggle a tag from a sheet, the manager, HUD, ribbon or an individual roll. */
export async function toggleRollTag(options) {
	const { actor, ref, tagId: id, tagType, isHindering } = options;
	if (!ref || !id || tagType === "limit") return false;
	const gm = game.user.isGM;
	const owner = gm ? actor : (options.rollActor ?? game.user.character);
	if (!gm && !owner) return false;
	const direction = initialDirection(ref, id, tagType, isHindering);
	if (commonState(ref, id) !== undefined) {
		await setCommonState(ref, id, null);
	} else if (
		gm &&
		!(actor?.type === "character" && personalRollTag(actor, ref, id))
	) {
		await setCommonState(ref, id, direction, game.user, null, options);
	} else if (game.litm.isTagSelectedForActor(owner.id, ref, id)) {
		game.litm.removeTagFromRoll(owner.id, ref, id);
	} else {
		game.litm.addTagToRoll(owner.id, ref, id, direction);
	}
	return true;
}

/** A group-only selection is independent of the shared draft. */
export function groupSelected(fellowshipId, ref, id) {
	return (
		game.litm?.gmRollSelection?.get(fellowshipId)?.get(ref)?.has(id) ?? false
	);
}

/** Apply a single group change without replacing unrelated tags. */
export function changeGroupTag(fellowshipId, ref, id, state, user = game.user) {
	if (
		!fellowshipId ||
		!ref ||
		!id ||
		![null, "", "negative", "positive", "burned"].includes(state) ||
		commonState(ref, id) !== undefined
	)
		return false;
	const existing = groupSelected(fellowshipId, ref, id);
	if (!existing && (!user.isGM || state === null)) return false;
	const tags = game.litm.getGmRefMap(fellowshipId, ref);
	if (state === null) tags.delete(id);
	else tags.set(id, state);
	return true;
}

/** Check both personal and shared selections before offering a context-menu burn. */
export function canBurnSelection(actorId, ref, id) {
	return (
		(commonState(ref, id) ??
			game.litm?.rollSelection?.get(actorId)?.get(ref)?.get(id)) !== "burned"
	);
}

/** Apply a context-menu burn to the same selection as the dialog controls. */
export function burnSelection(actorId, ref, id) {
	if (!canBurnSelection(actorId, ref, id)) return;
	if (
		commonState(ref, id) !== undefined ||
		(game.user.isGM && !personalRollTag(game.actors.get(actorId), ref, id))
	)
		return setCommonState(ref, id, "burned");
	game.litm?.addTagToRoll?.(actorId, ref, id, "burned");
}

/** A shared selection permanently replaces every matching individual copy. */
export function pruneConflicts(selections = game.litm?.rollSelection) {
	let changed = false;
	const shared = commonSelection();
	if (!shared.size) return false;
	for (const selection of selections?.values() ?? []) {
		for (const [ref, tags] of selection) {
			const common = shared.get(ref);
			if (!common) continue;
			for (const id of common.keys()) changed = tags.delete(id) || changed;
			if (!tags.size) selection.delete(ref);
		}
	}
	return changed;
}

// A world setting keeps late joiners in sync. Only references and states are
// shared, never the text of private tags. Serialize rapid clicks on one client.
let pending = null;

/** Return the current write barrier only while the shared selection is being saved. */
export function pendingCommonEdit() {
	return pending;
}
let cachedValue;
let cachedSelection;
let revision;

/** Snapshot identifier so a delayed roll cannot clear the next draft. */
export function commonRevision() {
	commonSelection();
	return revision;
}

function usedBy(message) {
	return (
		revision &&
		message.rolls?.some((roll) => roll.options?.commonRevision === revision)
	);
}

/** Read the shared draft as ref → tag id → state. Treat the maps as read-only. */
export function commonSelection() {
	const value = game.settings.get("litm-rn", "commonRollDraft");
	if (value !== cachedValue) {
		const draft = JSON.parse(value);

		restrictions = new Map(draft.restrictions ?? []);
		revision = draft.id ?? null;
		cachedSelection = new Map(
			(draft.entries ?? []).map(([ref, entries]) => [ref, new Map(entries)]),
		);
		cachedValue = value;
		if (revision && game.messages?.some(usedBy)) {
			revision = null;
			cachedSelection.clear();
		}
	}
	return cachedSelection;
}

/** An empty state still reserves the tag until removal. */
export function commonState(ref, id) {
	const key = ref === "scene" ? `scene:${canvas.scene?.id}` : ref;
	return commonSelection().get(key)?.get(id);
}

function updateDraft(change) {
	if (!game.user.isGM) return;
	const write = (pending ?? Promise.resolve())
		.then(async () => {
			const draft = new Map();
			for (const [ref, tags] of commonSelection())
				draft.set(ref, new Map(tags));

			const limits = new Map(restrictions);
			if (change(draft, limits) === false) return;
			const entries = [];
			for (const [ref, tags] of draft) {
				if (tags.size) entries.push([ref, [...tags]]);
			}
			const present = (key) => {
				const [ref, id] = JSON.parse(key);
				return draft.get(ref)?.has(id);
			};
			const value = entries.length
				? JSON.stringify({
						id: foundry.utils.randomID(),
						entries,
						restrictions: [...limits].filter(([key]) => present(key)),
					})
				: "{}";
			if (value !== game.settings.get("litm-rn", "commonRollDraft"))
				await game.settings.set("litm-rn", "commonRollDraft", value);
		})
		.catch((error) => {
			console.error("LITM | Common selection", error);
			ui.notifications.error(error.message);
			return false;
		})
		.finally(() => {
			if (pending === write) pending = null;
		});
	pending = write;
	return write;
}

/** Fixed directions are also enforced on edits relayed by another client. */
export function fixedDirection(type) {
	if (["weaknessTag", "weaknessStoryTag"].includes(type)) return "negative";
	if (["powerTag", "themeTag", "themeCrispy", "powerCrispy"].includes(type))
		return "positive";
	return null;
}

// Only the next selection uses this preference. Never rewrite a live roll.
const directions = new Map();
function directionKey(ref, id) {
	return keyOf(ref === "scene" ? `scene:${canvas.scene?.id}` : ref, id);
}

/** Get the user's starting direction across sheets, HUD and roll catalogs. */
export function initialDirection(ref, id, type, hindering = false) {
	return (
		fixedDirection(type) ??
		directions.get(directionKey(ref, id)) ??
		(game.user.isGM || hindering ? "negative" : "positive")
	);
}

/** Flip the starting direction only for a variable tag on this client. */
export function flipDirection(ref, id, type, hindering = false) {
	if (!id || !ref || type === "limit" || fixedDirection(type)) return;
	const state =
		initialDirection(ref, id, type, hindering) === "negative"
			? "positive"
			: "negative";
	directions.set(directionKey(ref, id), state);
	return state;
}

/** Set a common state, or remove the entry when state is null. */
export function setCommonState(
	ref,
	id,
	state,
	user = game.user,
	expected = null,
	source = null,
) {
	if (!user || ![null, "", "negative", "positive", "burned"].includes(state))
		return;
	if (!game.user.isGM) {
		if (commonState(ref, id) === undefined) return;
		if (!game.users.activeGM)
			return ui.notifications.warn(game.i18n.localize("Litm.ui.roll-offline"));
		return game.litm.requestCommonChange({
			ref,
			id,
			state,
			expected: commonRevision(),
		});
	}
	return updateDraft((draft, limits) => {
		if (expected && expected !== revision) return false;
		const existing = draft.get(ref)?.has(id);
		if (!existing && (!user.isGM || expected || state == null)) return false;
		const key = keyOf(ref, id);
		if (!existing && source) {
			const fixed = fixedDirection(source.tagType);
			const noBurn =
				source.isCrispy ||
				["status", "might", "crispy", "themeCrispy", "powerCrispy"].includes(
					source.tagType,
				) ||
				fixed === "negative";
			if (fixed || noBurn) limits.set(key, { fixed, noBurn });
		}
		const limit = limits.get(key);
		if (
			state &&
			limit &&
			(state === "burned" ? limit.noBurn : limit.fixed && limit.fixed !== state)
		)
			return false;
		if (state == null) draft.get(ref)?.delete(id);
		else {
			if (!draft.has(ref)) draft.set(ref, new Map());
			draft.get(ref).set(id, state);
		}
	});
}

/** Forget deleted tags or normalize a burn when a tag becomes single-use. */
export function cleanCommonTag(id, normalizeBurn = false) {
	if (!commonSelection().size) return;
	return updateDraft((draft) => {
		let changed = false;
		for (const tags of draft.values()) {
			if (!normalizeBurn) changed = tags.delete(id) || changed;
			else if (tags.get(id) === "burned") {
				tags.set(id, "positive");
				changed = true;
			}
		}
		return changed;
	});
}

/** Clear after a completed roll, never on a cancelled request. */
export function clearCommonSelection(expected) {
	return updateDraft((draft) => {
		if (expected && expected !== revision) return false;
		draft.clear();
	});
}

/** Register the synchronized draft. */
export function registerCommonRollSettings() {
	const refresh = () => {
		if (pruneConflicts()) game.litm?._persistRollSelections?.();
		if (game.litm?.gmRollSelection && pruneConflicts(game.litm.gmRollSelection))
			game.litm._persistGmRollSelections?.();
		for (const app of foundry.applications.instances?.values() ?? []) {
			if (app.rendered) app.updateRollSelectionDisplay?.();
		}
		game.litm?._finalizeRollSelectionChange?.(
			{ scope: "gm", operation: "refresh" },
			{ persist: false },
		);
	};
	// Without a connected GM nobody can write world settings. The chat roll
	// provides the same expiry marker for current clients and late joiners.
	Hooks.on("createChatMessage", (message) => {
		if (!game.users.activeGM && usedBy(message)) {
			revision = null;
			cachedSelection = new Map();
			refresh();
		}
	});
	game.settings.register("litm-rn", "commonRollDraft", {
		scope: "world",
		config: false,
		type: String,
		default: "{}",
		onChange: refresh,
	});
}
