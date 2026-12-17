import { cloneCollection } from "../data/keyed-collections.js";
import { createDragSession } from "./drag-session.js";
import { writeTagDragData } from "./tag-drag-data.js";

/** Sort power and weakness rows within their own theme on the character sheet or HUD. */
export function bindThemeTagSorting(root, actor, signal) {
	if (!actor.isOwner) return;
	let source;
	let marker;
	const clearMarker = () => {
		if (marker) delete marker.dataset.bagInsert;
		marker = null;
	};
	const drag = createDragSession(signal, () => {
		source = null;
		clearMarker();
	});
	for (const row of root.querySelectorAll("[data-theme-tag-sort]")) {
		const card = row.closest(
			".litm--backpack-story-item, .litm--character-theme, [data-hud-theme], [data-hud-story]",
		);
		if (!card) continue;
		const story = card.matches(".litm--backpack-story-item, [data-hud-story]");
		const themeId =
			card.dataset.hudTheme ?? card.dataset.hudStory ?? card.dataset.id;
		const field = row.dataset.themeTagSort;
		row.draggable = true;
		row.addEventListener(
			"dragstart",
			(event) => {
				if (event.defaultPrevented) return;
				if (story) {
					const item = actor.items.get(themeId);
					const tag = item?.system[field]?.find(
						(entry) => entry.id === row.dataset.id,
					);
					if (!tag) return;
					writeTagDragData(event, tag, {
						type: "litmStoryThemeTag",
						sourceActorUuid: actor.uuid,
						isHindering: field === "weaknessTags",
					});
					event.dataTransfer.effectAllowed = "copyMove";
				} else {
					const theme = actor.system.themes.find(
						(entry) => entry.id === themeId,
					);
					const tag = theme?.[field].find(
						(entry) => entry.id === row.dataset.id,
					);
					if (!tag) return;
					writeTagDragData(
						event,
						{
							name: tag.name,
							type: field === "weaknessTags" ? "weaknessTag" : "tag",
						},
						{ sourceActorUuid: actor.uuid },
					);
				}
				drag.start(event);
				source = { card, field, id: row.dataset.id };
			},
			{ signal },
		);
		row.addEventListener("dragend", drag.clear, { signal });
		row.addEventListener(
			"dragleave",
			(event) => {
				if (marker === row && !row.contains(event.relatedTarget)) clearMarker();
			},
			{ signal },
		);
		const handle = async (event) => {
			if (
				!drag.matches(event) ||
				source?.card !== card ||
				source.field !== field ||
				source.id === row.dataset.id
			)
				return;
			event.preventDefault();
			event.stopImmediatePropagation();
			const rect = row.getBoundingClientRect();
			const before = card.hasAttribute("data-hud-theme")
				? event.clientX < rect.left + rect.width / 2
				: event.clientY < rect.top + rect.height / 2;
			if (event.type === "dragover") {
				if (marker !== row) clearMarker();
				marker = row;
				row.dataset.bagInsert = before ? "before" : "after";
				event.dataTransfer.dropEffect = "move";
				return;
			}
			const id = source.id;
			drag.clear();
			const item = story ? actor.items.get(themeId) : null;
			const themes = story ? null : cloneCollection(actor.system.themes);
			const theme = themes?.find((entry) => entry.id === themeId);
			const tags = story
				? cloneCollection(item?.system[field])
				: theme?.[field];
			const from = tags?.findIndex((tag) => tag.id === id) ?? -1;
			if (from < 0 || !tags.some((tag) => tag.id === row.dataset.id)) return;
			const [tag] = tags.splice(from, 1);
			tags.splice(
				tags.findIndex((tag) => tag.id === row.dataset.id) + Number(!before),
				0,
				tag,
			);
			if (story) await item.update({ [`system.${field}`]: tags });
			else await actor.update({ "system.themes": themes });
		};
		for (const type of ["dragover", "drop"])
			row.addEventListener(type, handle, { signal });
	}
}
