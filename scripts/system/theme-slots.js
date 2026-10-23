import { cloneCollection } from "../data/keyed-collections.js";
import { THEME_SLOT_COUNT } from "./constants.js";

const repairs = new WeakSet();
const PENDING_EFFECTS_FLAG = "pendingThemeEffectCleanup";

/** Finish a previously interrupted cleanup of effects from overflow themes. */
export async function retryPendingThemeEffectCleanup(actor) {
	if (actor.type !== "character") return false;
	const pending = actor.flags?.["litm-rn"]?.[PENDING_EFFECTS_FLAG];
	if (!Array.isArray(pending) || !pending.length) return false;
	const existing = pending.filter((id) =>
		actor.effects?.some((effect) => effect.id === id),
	);
	if (existing.length)
		await actor.deleteEmbeddedDocuments("ActiveEffect", existing);
	await actor.update({ [`flags.litm-rn.-=${PENDING_EFFECTS_FLAG}`]: null });
	return true;
}

function emptyTheme(index) {
	const name = `${game.i18n.localize("TYPES.Item.theme")} ${index + 1}`;
	return {
		id: foundry.utils.randomID(),
		type: "theme",
		isEmpty: true,
		creationMode: "custom",
		name,
		themebook: "",
		themebookUuid: "",
		themebookCustom: true,
		themekitUuid: "",
		themekitName: "",
		level: Object.keys(CONFIG.litm.theme_levels)[0],
		themeTag: {
			id: foundry.utils.randomID(),
			name,
			type: "themeTag",
			isScratched: false,
		},
		powerTags: [],
		weaknessTags: [],
		draftTags: [],
		specials: [],
		improve: 0,
		abandon: 0,
		milestone: 0,
		motivation: "",
		note: "",
	};
}

/** Keep the first four themes and archive any occupied overflow slots. */
export function normalizeThemeSlots(themes = [], archive = []) {
	if (themes.length === THEME_SLOT_COUNT) return null;
	const nextThemes = themes.slice(0, THEME_SLOT_COUNT);
	const nextArchive = archive.slice();
	for (const theme of themes.slice(THEME_SLOT_COUNT)) {
		if (theme.isEmpty) continue;
		nextArchive.push({
			id: foundry.utils.randomID(),
			archivedAt: Date.now(),
			reason: "theme-limit-exceeded",
			theme: cloneCollection(theme),
		});
	}
	while (nextThemes.length < THEME_SLOT_COUNT)
		nextThemes.push(emptyTheme(nextThemes.length));
	return { themes: nextThemes, archive: nextArchive };
}

/** Repair a saved character without archiving the same overflow twice. */
export async function repairCharacterThemeSlots(actor) {
	if (
		actor.type !== "character" ||
		repairs.has(actor) ||
		actor.system.themes?.length === THEME_SLOT_COUNT
	)
		return false;
	const source = actor.toObject().system;
	const normalized = normalizeThemeSlots(
		source.themes ?? [],
		source.themeArchive ?? [],
	);
	if (!normalized) return false;
	const removedIds = new Set(
		(source.themes ?? []).slice(THEME_SLOT_COUNT).map((theme) => theme.id),
	);
	const effects =
		actor.effects
			?.filter((effect) => {
				const flags = effect.flags?.["litm-rn"];
				return flags?.ownerType === "theme" && removedIds.has(flags.ownerId);
			})
			.map((effect) => effect.id) ?? [];
	repairs.add(actor);
	try {
		const changes = {
			"system.themes": normalized.themes,
			"system.themeArchive": normalized.archive,
		};
		if (effects.length) {
			const pending = actor.flags?.["litm-rn"]?.[PENDING_EFFECTS_FLAG] ?? [];
			changes[`flags.litm-rn.${PENDING_EFFECTS_FLAG}`] = [
				...new Set([...pending, ...effects]),
			];
		}
		await actor.update(changes);
		if (effects.length) await retryPendingThemeEffectCleanup(actor);
		return true;
	} finally {
		repairs.delete(actor);
	}
}
