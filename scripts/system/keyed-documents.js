import {
	KeyedCollectionField,
	collectionKey,
	decodeCollectionData,
	inferCollectionSnapshot,
	nestedSchema,
	trackCollection,
} from "../data/keyed-collections.js";
import { recoverDocumentTagRecords } from "./tag-record-recovery.js";

let validatingTagWrites = 0;

function hasArrayCollections(field, value) {
	if (!value || typeof value !== "object") return false;
	if (field instanceof KeyedCollectionField) {
		if (Array.isArray(value)) return true;
		return Object.values(value).some((entry) =>
			hasArrayCollections(field.collectionElement, entry?.value),
		);
	}
	const schema = nestedSchema(field);
	return Boolean(
		schema &&
			Object.entries(schema.fields).some(([name, child]) =>
				hasArrayCollections(child, value[name]),
			),
	);
}

function plain(value) {
	return value?.toObject instanceof Function ? value.toObject() : value;
}

function equal(left, right) {
	return JSON.stringify(left) === JSON.stringify(right);
}

function serialize(field, rawValue) {
	const value = plain(rawValue);
	if (field instanceof KeyedCollectionField) {
		const result = field._cast(value);
		for (const entry of Object.values(result)) {
			entry.value = serialize(field.collectionElement, entry.value);
		}
		return result;
	}
	const schema = nestedSchema(field);
	if (!schema || !value || typeof value !== "object")
		return foundry.utils.deepClone(value);
	const result = {};
	for (const [name, child] of Object.entries(value)) {
		result[name] = schema.fields[name]
			? serialize(schema.fields[name], child)
			: foundry.utils.deepClone(child);
	}
	return result;
}

function diffValue(field, before, rawNext, path, updates) {
	const next = plain(rawNext);
	if (
		field instanceof foundry.data.fields.StringField &&
		!field.blank &&
		(typeof next !== "string" || !next.trim())
	)
		return;
	if (field instanceof KeyedCollectionField && Array.isArray(next)) {
		if (!inferCollectionSnapshot(next)) {
			const used = new Set();
			const ids = next.map((value) => {
				const match = Object.entries(before ?? {}).find(
					([key, entry]) =>
						!used.has(key) && !entry.deleted && equal(entry.value, value),
				);
				if (match) used.add(match[0]);
				return (
					value?.id ??
					value?.actorId ??
					match?.[1].id ??
					foundry.utils.randomID()
				);
			});
			trackCollection(next, before ?? {}, ids);
		}
		diffCollection(field, next, path, updates, before);
		return;
	}
	const schema = nestedSchema(field);
	if (schema && before && next && typeof next === "object") {
		for (const [name, value] of Object.entries(next)) {
			const child = schema.fields[name];
			if (child)
				diffValue(child, before[name], value, `${path}.${name}`, updates);
			else if (!equal(before[name], value))
				updates[`${path}.${name}`] = foundry.utils.deepClone(value);
		}
		return;
	}
	const serialized = serialize(field, next);
	if (!equal(before, serialized)) updates[path] = serialized;
}

function diffCollection(field, next, path, updates, current = {}) {
	const snapshot = inferCollectionSnapshot(next);
	if (!snapshot && Object.keys(current ?? {}).length) {
		throw new Error(
			`LITM | Collection update ${path} has no original snapshot. Use a collection snapshot before editing.`,
		);
	}
	const before = snapshot?.source ?? {};
	const keyed = field._cast(next);
	const originalOrder = Object.values(before)
		.filter((entry) => !entry.deleted)
		.sort((left, right) => left.order - right.order)
		.map((entry) => entry.id);
	const remainingOrder = Object.values(keyed)
		.map((entry) => entry.id)
		.filter((id) => originalOrder.includes(id));
	const nextOrder = Object.values(keyed).map((entry) => entry.id);
	const reordered =
		!equal(
			remainingOrder,
			originalOrder.filter((id) => remainingOrder.includes(id)),
		) ||
		nextOrder.some(
			(id, index) =>
				!originalOrder.includes(id) &&
				nextOrder
					.slice(index + 1)
					.some((nextId) => originalOrder.includes(nextId)),
		);
	let lastOrder = Math.max(
		-1,
		...Object.values(before).map((entry) => Number(entry.order ?? 0)),
	);
	for (const [key, entry] of Object.entries(keyed)) {
		const previous = before[key];
		if (!previous || previous.deleted) {
			if (!reordered) entry.order = ++lastOrder;
			entry.value = serialize(field.collectionElement, entry.value);
			updates[`${path}.${key}`] = entry;
			continue;
		}
		if (reordered && entry.order !== previous.order)
			updates[`${path}.${key}.order`] = entry.order;
		diffValue(
			field.collectionElement,
			previous.value,
			entry.value,
			`${path}.${key}.value`,
			updates,
		);
	}
	for (const key of Object.keys(before)) {
		if (!(key in keyed) && !before[key].deleted)
			updates[`${path}.${key}.deleted`] = true;
	}
}

function rewriteNode(field, value, path, updates, current) {
	if (
		field instanceof foundry.data.fields.StringField &&
		!field.blank &&
		(typeof value !== "string" || !value.trim())
	)
		return;
	if (field instanceof KeyedCollectionField && Array.isArray(value)) {
		diffCollection(field, value, path, updates, current);
		return;
	}
	if (
		field instanceof KeyedCollectionField &&
		value &&
		typeof value === "object" &&
		Object.keys(value).every((key) => /^\d+$/.test(key))
	) {
		const entries = Object.entries(current ?? {})
			.filter(([, entry]) => !entry.deleted)
			.sort(([, left], [, right]) => left.order - right.order);
		for (const [index, record] of Object.entries(value)) {
			const entry = entries[Number(index)];
			if (!entry)
				throw new Error(
					`LITM | Missing collection record for ${path}.${index}`,
				);
			diffValue(
				field.collectionElement,
				entry[1].value,
				record,
				`${path}.${entry[0]}.value`,
				updates,
			);
		}
		return;
	}
	const schema = nestedSchema(field);
	if (schema && value && typeof value === "object" && !Array.isArray(value)) {
		for (const [name, child] of Object.entries(value)) {
			const childField = schema.fields[name];
			if (childField)
				rewriteNode(
					childField,
					child,
					`${path}.${name}`,
					updates,
					current?.[name],
				);
			else updates[`${path}.${name}`] = child;
		}
		return;
	}
	updates[path] = value;
}

/** Resolve a public collection index to its persistent record address. */
export function resolveKeyedPath(document, path) {
	const parts = path.split(".");
	if (parts.shift() !== "system") return null;
	let field = document.system.constructor.schema;
	let current = document._source.system;
	const resolved = ["system"];
	let collection = false;
	for (let index = 0; index < parts.length; index++) {
		let name = parts[index];
		if (field instanceof KeyedCollectionField) {
			collection = true;
			if (/^\d+$/.test(name)) {
				const ordered = Object.entries(current ?? {})
					.filter(([, entry]) => !entry.deleted)
					.sort(([, left], [, right]) => left.order - right.order);
				const entry = ordered[Number(name)];
				if (!entry)
					throw new Error(`LITM | Missing collection record for ${path}`);
				name = entry[0];
				resolved.push(name, "value");
				current = entry[1].value;
				field = field.collectionElement;
				continue;
			}
			// Resolve source-keyed updates too, so their leaf fields retain schema rules.
			if (!Object.hasOwn(current ?? {}, name))
				return { field: null, path, current: null, collection };
			resolved.push(name);
			current = current[name];
			field = field.element;
			continue;
		}
		const schema = nestedSchema(field);
		field = schema?.fields[name];
		current = current?.[name];
		resolved.push(name);
		if (!field)
			return {
				field: null,
				path: resolved.concat(parts.slice(index + 1)).join("."),
				current,
				collection,
			};
	}
	return { field, path: resolved.join("."), current, collection };
}

/** Translate legacy collection edits into updates to only changed IDs and fields. */
export function prepareKeyedDocumentUpdate(document, changes, options = {}) {
	if (options.litmCollectionMigration || !document.system?.constructor?.schema)
		return changes;
	const updates = {};
	for (const [path, value] of Object.entries(changes)) {
		const resolved = resolveKeyedPath(document, path);
		if (!resolved?.field) updates[resolved?.path ?? path] = value;
		// JSON imports replace supplied fields in full; their snapshots belong to
		// the imported document and cannot describe edits to the destination.
		else if (options.recursive === false)
			updates[resolved.path] = serialize(resolved.field, value);
		else
			rewriteNode(
				resolved.field,
				value,
				resolved.path,
				updates,
				resolved.current,
			);
	}
	return updates;
}

function KeyedDocumentMixin(Base) {
	return class extends Base {
		/** Recover damaged saved tag metadata before document validation runs. */
		_initializeSource(source, options) {
			if (!validatingTagWrites && !options?.litmSkipTagRecovery)
				recoverDocumentTagRecords(source, this.constructor.documentName);
			const schema =
				CONFIG[this.constructor.documentName]?.dataModels?.[source.type]
					?.schema;
			if (
				source.flags?.["litm-rn"]?.keyedCollectionsVersion === 1 &&
				schema &&
				hasArrayCollections(schema, source.system)
			) {
				source.flags ??= {};
				source.flags["litm-rn"] ??= {};
				source.flags["litm-rn"].keyedCollectionsPersistencePending = true;
			}
			return super._initializeSource(source, options);
		}

		/** Keep temporary clones intact and detach new world documents from live sessions. */
		clone(data = {}, context = {}) {
			if (context.keepId || !(context.addSource || context.save))
				return super.clone(data, context);
			const actor = this.documentName === "Actor";
			if (!actor && this.type !== "fellowship")
				return super.clone(data, context);

			const flags = { ...data.flags?.["litm-rn"] };
			if (this.flags?.["litm-rn"]?.groupRollRequest)
				flags["-=groupRollRequest"] = null;
			const system = { ...data.system };
			if (actor && this.type === "character") {
				system.relationships = [];
				system.fellowshipId = null;
				if (this.flags?.["litm-rn"]?.pendingThemeEffectCleanup)
					flags["-=pendingThemeEffectCleanup"] = null;
			} else if (!actor) {
				system.members = [];
				const source = this.system.toObject();
				const ids = new Map();
				const copyTag = (tag) => {
					const id = foundry.utils.randomID();
					ids.set(tag.id, id);
					return { ...tag, id };
				};
				system.themeTag = copyTag(source.themeTag);
				for (const field of ["powerTags", "weaknessTags", "draftTags"])
					system[field] = Array.from(source[field], copyTag);
				system.themebookAnswers = source.themebookAnswers.map((answer) => ({
					...answer,
					tagId: ids.get(answer.tagId) ?? answer.tagId,
				}));
			}
			return super.clone(
				{ ...data, system, flags: { ...data.flags, "litm-rn": flags } },
				context,
			);
		}

		/** Reconnect imported tag Rotes to this actor and its embedded Story Themes. */
		async importFromJSON(json) {
			if (this.documentName !== "Actor") return super.importFromJSON(json);
			const data = JSON.parse(json);
			recoverDocumentTagRecords(data, "Actor");
			const sourceUuid =
				data._stats?.exportSource?.uuid ??
				(data._id ? `Actor.${data._id}` : null);
			if (sourceUuid && sourceUuid !== this.uuid && Array.isArray(data.items)) {
				const owners = new Map([[sourceUuid, this.uuid]]);
				for (const item of data.items) {
					if (item.type !== "story" || !item._id) continue;
					owners.set(
						`${sourceUuid}.Item.${item._id}`,
						`${this.uuid}.Item.${item._id}`,
					);
				}
				for (const item of data.items) {
					if (item.type !== "rote") continue;
					const link = item.flags?.["litm-rn"]?.roteLink;
					if (link && owners.has(link.ownerUuid))
						link.ownerUuid = owners.get(link.ownerUuid);
				}
			}
			return super.importFromJSON(JSON.stringify(data));
		}

		/** Persist keyed storage immediately for new documents and legacy imports. */
		async _preCreate(data, options, user) {
			const allowed = await super._preCreate(data, options, user);
			if (allowed === false) return false;
			const source = migrateDocumentSource(
				this._source,
				this.constructor.documentName,
			);
			this.updateSource({
				system: source.system,
				"flags.litm-rn.keyedCollectionsVersion": 1,
				"flags.litm-rn.keyedCollectionsPersistencePending": false,
			});
			if (source.items) {
				this.updateSource({
					items: source.items.map((item) => ({
						...item,
						flags: {
							...item.flags,
							"litm-rn": {
								...item.flags?.["litm-rn"],
								keyedCollectionsVersion: 1,
								keyedCollectionsPersistencePending: false,
							},
						},
					})),
				});
			}
		}

		/** Return the established public array-shaped system-data API. */
		toObject(source = true) {
			const result = super.toObject(source);
			if (result.system && this.system?.constructor?.schema) {
				result.system = decodeCollectionData(
					this.system.constructor.schema,
					result.system,
				);
			}
			return result;
		}

		/** Send native keyed storage over sockets; toObject retains the public array API. */
		toJSON() {
			return foundry.utils.deepClone(this._source);
		}

		/** Translate collection operations before Foundry cleans their payloads. */
		update(changes = {}, options = {}) {
			const updates = prepareKeyedDocumentUpdate(this, changes, options);
			ensureCollectionMigration(this, updates, options);
			return super.update(updates, options);
		}

		/** Handle embedded and bulk updates through the same collection adapter. */
		static updateDocuments(changes = [], options = {}) {
			const translated = changes.map((change) => {
				const document =
					options.parent?.getEmbeddedDocument(this.documentName, change._id) ??
					(options.pack
						? game.packs.get(options.pack)?.get(change._id)
						: game.collections.get(this.documentName)?.get(change._id));
				if (!document) return change;
				const updates = prepareKeyedDocumentUpdate(document, change, options);
				ensureCollectionMigration(document, updates, options);
				return updates;
			});
			return super.updateDocuments(translated, options);
		}

		/** Reject incomplete tag records after the core has cleaned pending writes. */
		static async _preUpdateOperation(documents, operation, user) {
			const allowed = await super._preUpdateOperation(
				documents,
				operation,
				user,
			);
			if (allowed === false || operation.litmCollectionMigration)
				return allowed;
			const updates = new Map(
				operation.updates.map((change) => [change._id, change]),
			);
			for (const document of documents) {
				const change = updates.get(document.id);
				if (!change) continue;
				if (operation.recursive === false && change.system) {
					if (
						change.flags?.["litm-rn"]?.keyedCollectionsPersistencePending ||
						document.flags?.["litm-rn"]?.keyedCollectionsPersistencePending
					) {
						change.flags ??= {};
						change.flags["litm-rn"] ??= {};
						change.flags["litm-rn"].keyedCollectionsPersistencePending = false;
					}
					for (const item of change.items ?? []) {
						if (item.flags?.["litm-rn"]?.keyedCollectionsPersistencePending)
							item.flags["litm-rn"].keyedCollectionsPersistencePending = false;
					}
				}
				const paths = Object.keys(change);
				const tagSystemChanged =
					["character", "story", "fellowship", "themekit"].includes(
						document.type,
					) && paths.some((path) => /^(?:==|-=)?system(?:\.|$)/.test(path));
				const itemsChanged =
					document.documentName === "Actor" &&
					paths.some((path) => /^(?:==|-=)?items(?:\.|$)/.test(path));
				if (!tagSystemChanged && !itemsChanged) continue;
				validatingTagWrites += 1;
				try {
					const candidate = this.fromSource(
						foundry.utils.deepClone(document._source),
						{
							strict: true,
							parent: document.parent,
							pack: document.pack,
							litmSkipTagRecovery: true,
						},
					);
					// v14 can omit invalid embedded documents while applying a replacement.
					// Validate full records before merging, never partial item patches.
					if (itemsChanged) {
						const replacement =
							change["==items"] ??
							(operation.recursive === false ? change.items : null);
						if (Array.isArray(replacement)) {
							for (const source of replacement) {
								CONFIG.Item.documentClass.fromSource(
									foundry.utils.deepClone(source),
									{
										parent: candidate,
										strict: true,
										litmSkipTagRecovery: true,
									},
								);
							}
						}
					}
					candidate.updateSource(foundry.utils.deepClone(change), {
						...operation,
						dryRun: false,
					});
					candidate.system.validate?.({ strict: true });
					for (const item of candidate.items ?? [])
						item.system.validate?.({ strict: true });
				} finally {
					validatingTagWrites -= 1;
				}
			}
			return allowed;
		}
	};
}

function ensureCollectionMigration(document, changes, options) {
	if (
		document.flags?.["litm-rn"]?.keyedCollectionsPersistencePending &&
		!options.litmCollectionMigration &&
		options.recursive !== false &&
		Object.keys(changes).some(
			(path) => resolveKeyedPath(document, path)?.collection,
		)
	)
		throw new Error(
			game.i18n.localize("Litm.ui.collection-storage-repair-pending"),
		);
	if (
		options.litmCollectionMigration ||
		game.litm?.worldDataMigrationRunning ||
		document.flags?.["litm-rn"]?.keyedCollectionsVersion === 1
	)
		return;
	if (
		!Object.keys(changes).some(
			(path) => resolveKeyedPath(document, path)?.collection,
		)
	)
		return;
	throw new Error(
		`LITM | ${document.uuid ?? document.id} uses legacy collections. Import it into the world before editing its collections.`,
	);
}

/** Register native document subclasses that persist independent collection records. */
export function registerKeyedDocuments() {
	CONFIG.Actor.documentClass = KeyedDocumentMixin(CONFIG.Actor.documentClass);
	CONFIG.Item.documentClass = KeyedDocumentMixin(CONFIG.Item.documentClass);
	Hooks.on("preCreateToken", (token, data) => {
		if (data.actorLink || !data.delta) return;
		const source = migrateTokenSource(data);
		token.updateSource({ delta: source.delta });
	});
	Hooks.on("preCreateScene", (scene, data) => {
		if (data.tokens?.length)
			scene.updateSource({ tokens: data.tokens.map(migrateTokenSource) });
	});
}

/** Convert legacy synthetic-actor data when importing or creating tokens. */
export function migrateTokenSource(source) {
	const result = foundry.utils.deepClone(source);
	if (result.actorLink || !result.delta) return result;
	const type = result.delta.type ?? game.actors?.get(result.actorId)?.type;
	if (!type) return result;
	const delta = migrateDocumentSource({ ...result.delta, type }, "Actor");
	delete delta.type;
	if (source.delta.type) delta.type = source.delta.type;
	delta.flags ??= {};
	delta.flags["litm-rn"] = {
		...delta.flags["litm-rn"],
		keyedCollectionsVersion: 1,
	};
	if (delta.items)
		delta.items = delta.items.map((item) => ({
			...item,
			flags: {
				...item.flags,
				"litm-rn": { ...item.flags?.["litm-rn"], keyedCollectionsVersion: 1 },
			},
		}));
	result.delta = delta;
	return result;
}

/** Convert a legacy document source, including embedded Item sources, idempotently. */
export function migrateDocumentSource(source, documentName = "Actor") {
	const result = foundry.utils.deepClone(source);
	const model = CONFIG[documentName]?.dataModels?.[result.type];
	if (model && result.system)
		result.system = serialize(model.schema, result.system);
	if (documentName === "Actor" && result.items) {
		result.items = result.items.map((item) =>
			migrateDocumentSource(item, "Item"),
		);
	}
	return result;
}
