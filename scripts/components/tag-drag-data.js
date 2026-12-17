/** Identify a backpack transfer from this actor during protected dragover events. */
export function backpackEffectTransferType(actor) {
	return `application/x-litm-backpack-effect-${actor.uuid.toLowerCase()}`;
}

/** Read a theme row as a tag only at an actor destination. */
export function actorDropData(data) {
	if (data?.type === "litmStoryThemeTag" || data?.type === "weaknessTag")
		return { ...data, type: "tag" };
	return data;
}

/** Write the external drag payload used by enriched tags and statuses. */
export function writeTagDragData(event, record, source = {}) {
	const type = ["weaknessTag", "status"].includes(record.type)
		? record.type
		: "tag";
	const data = {
		id: foundry.utils.randomID(),
		name: record.name,
		type,
		isScratched: false,
		...source,
	};
	if (type === "status") {
		data.value = record.value;
		data.values = record.values?.map((marked, index) =>
			marked ? index + 1 : null,
		);
	} else {
		data.isHindering = source.isHindering ?? type === "weaknessTag";
	}
	event.dataTransfer.setData("text/plain", JSON.stringify(data));
	event.dataTransfer.setData("application/x-litm-tag", type);
	if (event.dataTransfer.effectAllowed === "uninitialized")
		event.dataTransfer.effectAllowed = "copyMove";
}
