const TAG_TYPES = new Set([
	"themeTag",
	"themeCrispy",
	"powerTag",
	"powerCrispy",
	"weaknessTag",
	"weaknessStoryTag",
	"backpack",
	"hero",
	"fulfillment",
]);
const validId = (id) => typeof id === "string" && /^[A-Za-z0-9]{16}$/.test(id);
const named = (value) => typeof value === "string" && Boolean(value.trim());

function keyId(key) {
	if (!/^r[\da-f]+(?:_[\da-f]+)*$/i.test(key)) return null;
	const points = key
		.slice(1)
		.split("_")
		.map((part) => Number.parseInt(part, 16));
	if (points.some((point) => point > 0x10ffff)) return null;
	const id = String.fromCodePoint(...points);
	return validId(id) ? id : null;
}

function indexNames(value, names, titles) {
	if (!value || typeof value !== "object") return;
	if (validId(value.id) && named(value.name)) names.set(value.id, value.name);
	if (typeof value.id === "string" && named(value.themeTag?.name))
		titles.set(value.id, value.themeTag.name);
	for (const child of Object.values(value)) indexNames(child, names, titles);
}

/**
 * Restore tag metadata before Foundry validates a saved document. Retain a copy
 * of its original system data and mark repairs for persistence by the active GM.
 * Existing names, flags, deleted records and tag content remain authoritative.
 * @param {object} source Raw Actor or Item source, mutated in place.
 * @param {string} documentName Actor or Item.
 * @param {object} [options] Recovery services and optional parent context.
 * @returns {{changed: boolean, aliases: Map<string, string>}} Recovery outcome.
 */
export function recoverDocumentTagRecords(source, documentName, options = {}) {
	if (
		!source ||
		typeof source !== "object" ||
		typeof source.toObject === "function"
	)
		return { changed: false, aliases: new Map() };
	const randomID = options.randomID ?? foundry.utils.randomID;
	const localize = options.localize ?? ((key) => game.i18n.localize(key));
	const clone = options.clone ?? foundry.utils.deepClone;
	const original = source.system && clone(source.system);
	const aliases = new Map();
	const fallbackNames = [];
	let changed = false;
	const savedNames = new Map();
	const savedTitles = new Map();
	const flags = source.flags?.["litm-rn"];
	indexNames(flags?.keyedCollectionsBackup, savedNames, savedTitles);
	indexNames(flags?.tagRecordsBackup?.system, savedNames, savedTitles);
	const ownerUuid =
		options.ownerUuid ??
		(source._id
			? `${documentName}.${source._id}`
			: source._stats?.exportSource?.uuid);
	const relatedItems = options.relatedItems ?? source.items ?? [];
	for (const item of relatedItems) {
		const link = item.flags?.["litm-rn"]?.roteLink;
		if (
			item.type === "rote" &&
			link?.tagId &&
			link.ownerUuid === ownerUuid &&
			named(item.name) &&
			!savedNames.has(link.tagId)
		)
			savedNames.set(link.tagId, item.name);
	}
	for (const effect of options.effects ?? source.effects ?? []) {
		if (
			validId(effect._id) &&
			named(effect.name) &&
			!savedNames.has(effect._id)
		)
			savedNames.set(effect._id, effect.name);
	}
	const put = (object, key, value) => {
		if (object[key] === value) return;
		object[key] = value;
		changed = true;
	};
	const records = (collection) => {
		if (Array.isArray(collection))
			return collection.map((value) => ({ value }));
		return Object.entries(collection ?? {}).flatMap(([key, record], index) => {
			if (
				!record ||
				typeof record !== "object" ||
				!Object.hasOwn(record, "value")
			)
				return [];
			const id = keyId(key) ?? (validId(record.id) ? record.id : null);
			if (id) put(record, "id", id);
			if (!Number.isFinite(record.order)) put(record, "order", index);
			if (typeof record.deleted !== "boolean") put(record, "deleted", false);
			return [{ value: record.value, id }];
		});
	};
	const tag = (value, type, path, canonicalId, title) => {
		if (!value || typeof value !== "object" || Array.isArray(value)) return;
		const oldId = value.id;
		const id = canonicalId ?? (validId(oldId) ? oldId : randomID());
		put(value, "id", id);
		if (validId(oldId) && oldId !== id) aliases.set(oldId, id);
		if (!TAG_TYPES.has(value.type)) put(value, "type", type);
		if (!named(value.name)) {
			const recovered = savedNames.get(id) ?? savedNames.get(oldId);
			const key = type.startsWith("weakness")
				? "weakness"
				: type.startsWith("power")
					? "power"
					: type === "backpack"
						? "tag"
						: "theme-tag";
			put(
				value,
				"name",
				recovered ?? (named(title) ? title : localize(`Litm.ui.name-${key}`)),
			);
			if (!recovered) fallbackNames.push(path);
		}
	};
	const tags = (collection, type, path) => {
		for (const entry of records(collection))
			tag(
				entry.value,
				type,
				`${path}.${entry.id ?? entry.value?.id ?? "new"}`,
				entry.id,
			);
	};
	const theme = (value, path) => {
		if (!value || typeof value !== "object") return;
		if (
			value.themeTag?.id &&
			savedTitles.has(value.id) &&
			!savedNames.has(value.themeTag.id)
		)
			savedNames.set(value.themeTag.id, savedTitles.get(value.id));
		if (value.themeTag)
			tag(value.themeTag, "themeTag", `${path}.themeTag`, null, value.name);
		tags(value.powerTags, "powerTag", `${path}.powerTags`);
		tags(value.weaknessTags, "weaknessTag", `${path}.weaknessTags`);
	};
	const system = source.system;
	if (system && source.type === "character" && documentName === "Actor") {
		for (const entry of records(system.themes)) {
			if (entry.value && entry.id) put(entry.value, "id", entry.id);
			theme(entry.value, `themes.${entry.id ?? entry.value?.id}`);
		}
		for (const entry of records(system.themeArchive))
			theme(
				entry.value?.theme,
				`themeArchive.${entry.id ?? entry.value?.id}.theme`,
			);
		tags(system.backpackTags, "backpack", "backpackTags");
		tags(system.backpackArchive, "backpack", "backpackArchive");
	} else if (
		system &&
		documentName === "Item" &&
		["story", "fellowship", "themekit"].includes(source.type)
	) {
		const fellowship = source.type === "fellowship";
		if (system.themeTag)
			tag(
				system.themeTag,
				fellowship ? "themeCrispy" : "themeTag",
				"themeTag",
				null,
				source.name,
			);
		tags(
			system.powerTags,
			fellowship ? "powerCrispy" : "powerTag",
			"powerTags",
		);
		tags(
			system.weaknessTags,
			source.type === "story" ? "weaknessStoryTag" : "weaknessTag",
			"weaknessTags",
		);
	}
	if (changed) {
		source.flags ??= {};
		source.flags["litm-rn"] ??= {};
		const nextFlags = source.flags["litm-rn"];
		nextFlags.tagRecordsBackup ??= { system: original };
		nextFlags.tagRecordRecovery = {
			version: 1,
			pending: true,
			fallbackNames: [
				...new Set([
					...(flags?.tagRecordRecovery?.fallbackNames ?? []),
					...fallbackNames,
				]),
			],
		};
	}
	const ownerAliases = new Map([[ownerUuid, aliases]]);
	if (documentName === "Actor") {
		for (const item of source.items ?? []) {
			const itemUuid = `${ownerUuid}.Item.${item._id}`;
			const result = recoverDocumentTagRecords(item, "Item", {
				...options,
				ownerUuid: itemUuid,
				relatedItems,
				effects: [],
			});
			ownerAliases.set(itemUuid, result.aliases);
			changed ||= result.changed;
		}
		for (const item of source.items ?? []) {
			if (item.type !== "rote") continue;
			const link = item.flags?.["litm-rn"]?.roteLink;
			const id = ownerAliases.get(link?.ownerUuid)?.get(link?.tagId);
			if (!id) continue;
			const itemFlags = item.flags["litm-rn"];
			itemFlags.tagRecordsBackup ??= { roteLink: clone(link) };
			itemFlags.tagRecordRecovery = {
				version: 1,
				pending: true,
				fallbackNames: [],
			};
			link.tagId = id;
			changed = true;
		}
	}
	return { changed, aliases };
}
