import { cloneCollection } from "../data/keyed-collections.js";
import { createDragSession } from "./drag-session.js";
import { writeTagDragData } from "./tag-drag-data.js";

/** Bind backpack sorting within one window while exposing standard Foundry drag data outside it. */
export function bindBackpackSorting(root, actor, signal) {
	if (!actor.isOwner) return;
	const selector = "[data-bag-sort]";
	const rows = root.querySelectorAll(selector);
	if (!rows.length) return;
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
	root.addEventListener(
		"dragleave",
		(event) => {
			if (marker && !marker.contains(event.relatedTarget)) clearMarker();
		},
		{ signal },
	);
	for (const row of rows) {
		row.draggable = !row.querySelector('[contenteditable="true"]');
		row.addEventListener(
			"dragstart",
			(event) => {
				const { bagSort: field, id } = row.dataset;
				const record =
					field === "story"
						? actor.items.get(id)
						: actor.system[field]?.find((tag) => tag.id === id);
				if (!record || event.target.isContentEditable || event.defaultPrevented)
					return;
				drag.start(event);
				source = row;
				if (field === "story") {
					event.dataTransfer.setData(
						"text/plain",
						JSON.stringify({ type: "Item", uuid: record.uuid }),
					);
					event.dataTransfer.effectAllowed = "copyMove";
				} else {
					writeTagDragData(event, record, {
						sourceActorUuid: actor.uuid,
						sourceTagId: id,
					});
				}
			},
			{ signal },
		);
		row.addEventListener("dragend", drag.clear, { signal });
	}
	const handle = async (event) => {
		if (!source || !drag.matches(event)) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		const target = event.target.closest(selector);
		const { bagSort: field, id } = source.dataset;
		if (!target || target === source || target.dataset.bagSort !== field) {
			clearMarker();
			event.dataTransfer.dropEffect = "none";
			return;
		}
		event.dataTransfer.dropEffect = "move";
		const rect = target.getBoundingClientRect();
		const before = target.closest(".hud-group-tags, .hud-story-themes")
			? event.clientX < rect.left + rect.width / 2
			: event.clientY < rect.top + rect.height / 2;
		if (marker !== target) clearMarker();
		if (event.type === "dragover") {
			marker = target;
			target.dataset.bagInsert = before ? "before" : "after";
			return;
		}
		drag.clear();
		if (field === "story") {
			const item = actor.items.get(id);
			const other = actor.items.get(target.dataset.id);
			if (!item || !other) return;
			const siblings = actor.itemTypes.story
				.filter(
					(entry) =>
						entry.id !== id &&
						entry.system.isArchived === other.system.isArchived,
				)
				.sort((a, b) => a.sort - b.sort);
			const updates = foundry.utils.performIntegerSort(item, {
				target: other,
				siblings,
				sortBefore: before,
			});
			await actor.updateEmbeddedDocuments(
				"Item",
				updates.map(({ target, update }) => ({ _id: target.id, ...update })),
			);
		} else {
			const tags = cloneCollection(actor.system[field]);
			const from = tags.findIndex((tag) => tag.id === id);
			if (from < 0 || !tags.some((tag) => tag.id === target.dataset.id)) return;
			const [tag] = tags.splice(from, 1);
			tags.splice(
				tags.findIndex((entry) => entry.id === target.dataset.id) +
					Number(!before),
				0,
				tag,
			);
			await actor.update({ [`system.${field}`]: tags }, { validate: false });
			Hooks.callAll("litmActorDataUpdated", actor.uuid);
		}
	};
	for (const type of ["dragover", "drop"])
		root.addEventListener(type, handle, { capture: true, signal });
}
