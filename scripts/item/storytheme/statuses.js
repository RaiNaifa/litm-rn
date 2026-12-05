const path = "flags.litm-rn.storyStatuses";

/** Resolve the world or embedded Story Theme referenced by a roll or menu. */
export function resolveStoryTheme(ref) {
	if (!ref?.startsWith("story-theme-")) return null;
	const key = ref.slice("story-theme-".length);
	const item = key.includes(".")
		? foundry.utils.fromUuidSync(key)
		: game.items.get(key);
	return item?.type === "story" ? item : null;
}

/** Return the visible statuses of a Story Theme in tier order within each track. */
export function storyStatuses(item) {
	if (!game.settings.get("litm-rn", "storyStatuses")) return [];
	return Object.values(item.getFlag("litm-rn", "storyStatuses") ?? {})
		.filter((status) => !status.isPrivate || item.isOwner)
		.map((status) => ({
			...status,
			type: "status",
			value: status.values.lastIndexOf(true) + 1,
		}));
}

/** Create an unmarked status, optionally opening its editor. */
export async function addStoryStatus(item, open = false) {
	if (!item?.isOwner || !game.settings.get("litm-rn", "storyStatuses")) return;
	const id = foundry.utils.randomID();
	await item.update({
		[`${path}.${id}`]: {
			id,
			name: game.i18n.localize("Litm.ui.name-status"),
			values: Array(6).fill(false),
			isPrivate: false,
		},
	});
	if (open) {
		await item.sheet.render({ force: true });
		item.sheet.element.querySelector(`[data-status-name="${id}"]`)?.select();
	}
}

/** Update one field without replacing sibling statuses. */
export function changeStoryStatus(item, id, field, value) {
	if (!item.isOwner || !storyStatuses(item).some((status) => status.id === id))
		return;
	return item.update(
		field
			? { [`${path}.${id}.${field}`]: value }
			: { [`${path}.-=${id}`]: null },
	);
}
