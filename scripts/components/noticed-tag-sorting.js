import { cloneCollection } from "../data/keyed-collections.js";

/** Allow owners to reorder noticed tags within this view by dropping one onto another. */
export function bindNoticedTagSorting(root, actor, signal) {
	const list = root.querySelector(".litm--noticed-tags");
	if (!list || !actor.isOwner) return;
	let source;
	for (const row of list.querySelectorAll("[data-sort-noticed]")) {
		row.draggable = true;
		row.addEventListener(
			"pointerdown",
			(event) => {
				row.draggable = !event.target.closest(
					"button, [contenteditable=true], [contenteditable=plaintext-only]",
				);
			},
			{ signal },
		);
		row.addEventListener(
			"dragstart",
			(event) => {
				if (!row.draggable) return;
				source = row.dataset.sortNoticed;
				event.dataTransfer.setData("application/x-litm-noticed-tag", source);
				// Let the document drag handler attach the tag data for external drops.
				event.dataTransfer.effectAllowed = "copyMove";
			},
			{ signal },
		);
		row.addEventListener(
			"dragend",
			() => {
				source = null;
			},
			{ signal },
		);
		row.addEventListener(
			"dragover",
			(event) => {
				if (!source) return;
				event.preventDefault();
				event.stopPropagation();
				event.dataTransfer.dropEffect = "move";
			},
			{ signal },
		);
		row.addEventListener(
			"drop",
			async (event) => {
				if (!source) return;
				event.preventDefault();
				event.stopPropagation();
				const tags = cloneCollection(actor.system.noticedTags);
				const from = tags.findIndex((tag) => tag.id === source);
				const to = tags.findIndex((tag) => tag.id === row.dataset.sortNoticed);
				source = null;
				if (from < 0 || to < 0 || from === to) return;
				tags.splice(to, 0, ...tags.splice(from, 1));
				await actor.update({ "system.noticedTags": tags }, { validate: false });
				Hooks.callAll("litmActorDataUpdated", actor.uuid);
			},
			{ signal },
		);
	}
}
