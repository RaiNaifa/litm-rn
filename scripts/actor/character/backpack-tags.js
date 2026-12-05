import { cloneCollection } from "../../data/keyed-collections.js";

export async function createBackpackEffect(actor, tag) {
	if (actor.effects.has(tag.id)) return;
	await actor.createEmbeddedDocuments(
		"ActiveEffect",
		[
			{
				_id: tag.id,
				name: tag.name,
				disabled: false,
				transfer: false,
				flags: {
					"litm-rn": {
						type: "tag",
						values: Array(6).fill(null),
						value: "",
						isScratched: tag.isScratched ?? false,
						isHindering: false,
						isCrispy: false,
						isPrivate: tag.isPrivate ?? false,
						ownerType: "backpack",
						ownerId: "backpack",
					},
				},
			},
		],
		{ keepId: true },
	);
}

export async function deleteBackpackEffect(actor, tag) {
	const effect =
		actor.effects.get(tag.id) ??
		actor.effects.find((entry) => {
			const flags = entry.flags?.["litm-rn"];
			return flags?.ownerType === "backpack" && entry.name === tag.name;
		});
	if (effect) await actor.deleteEmbeddedDocuments("ActiveEffect", [effect.id]);
}

export async function moveBackpackTag(actor, id, toArchive) {
	const sourceField = toArchive ? "backpackTags" : "backpackArchive";
	const targetField = toArchive ? "backpackArchive" : "backpackTags";
	const source = cloneCollection(actor.system[sourceField] ?? []);
	const target = cloneCollection(actor.system[targetField] ?? []);
	const index = source.findIndex((tag) => tag.id === id);
	if (index < 0) return;
	const [tag] = source.splice(index, 1);
	target.push(tag);
	await actor.update(
		{
			[`system.${sourceField}`]: source,
			[`system.${targetField}`]: target,
		},
		{ validate: false },
	);
	if (toArchive) await deleteBackpackEffect(actor, tag);
	else await createBackpackEffect(actor, tag);
	Hooks.callAll("litmActorDataUpdated", actor.uuid);
	if (toArchive) game.litm?.removeTagFromAllRolls?.(id);
}
