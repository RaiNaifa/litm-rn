import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const clone = (value) => structuredClone(value);
class Field {
	_cast(value) {
		return value;
	}
	initialize(value) {
		return value;
	}
}
class SchemaField extends Field {
	constructor(fields) {
		super();
		this.fields = fields;
	}
}
class TypedObjectField extends Field {}
globalThis.foundry = {
	data: {
		fields: {
			TypedObjectField,
			SchemaField,
			StringField: Field,
			NumberField: Field,
			BooleanField: Field,
		},
	},
	utils: {
		deepClone: clone,
		randomID: (() => {
			let id = 0;
			return () => `id${String(++id).padStart(14, "0")}`;
		})(),
		escapeHTML: (value) => String(value),
	},
};
const { KeyedCollectionField, decodeCollectionData, collectionKey } =
	await import("../scripts/data/keyed-collections.js");
const { migrateDocumentSource } = await import(
	"../scripts/system/keyed-documents.js"
);
const { ensureFellowshipTagRecords, restoreBlankTagNames } = await import(
	"../scripts/system/fellowship-tag-records.js"
);
const { recoverDocumentTagRecords } = await import(
	"../scripts/system/tag-record-recovery.js"
);
const { applyUpdate } = await import("../scripts/system/shared-storage.js");
const tagField = new SchemaField({ id: new Field(), name: new Field() });
const themeField = new SchemaField({
	id: new Field(),
	name: new Field(),
	powerTags: new KeyedCollectionField(tagField),
});
const characterSchema = new SchemaField({
	themes: new KeyedCollectionField(themeField),
	backpackTags: new KeyedCollectionField(tagField),
	relationships: new KeyedCollectionField(tagField),
});
const storySchema = new SchemaField({
	powerTags: new KeyedCollectionField(tagField),
});
const fellowshipSchema = new SchemaField({
	powerTags: new KeyedCollectionField(tagField),
	members: new KeyedCollectionField(
		new SchemaField({ actorId: new Field(), name: new Field() }),
	),
});

function collection(values = []) {
	values.contents = values;
	values.get = (id) => values.find((entry) => entry.id === id);
	values.has = (id) => Boolean(values.get(id));
	values.getInvalid = values.get;
	values.invalidDocumentIds = new Set();
	Object.defineProperty(values, "_source", {
		get: () => values.map((entry) => entry._source ?? entry),
	});
	return values;
}

const events = [];
class FakeDocument {
	constructor(id, type, system = {}, documentName = "Actor", flags = {}) {
		this.id = id;
		this.name = id;
		this.uuid = `${documentName}.${id}`;
		this.type = type;
		this.documentName = documentName;
		this._source = {
			_id: id,
			name: id,
			type,
			system: clone(system),
			flags: clone(flags),
		};
		this.items = collection();
		this.effects = collection();
		this.writes = [];
		this.inheritedFlags = null;
	}
	get schema() {
		return CONFIG[this.documentName].dataModels[this.type]?.schema;
	}
	get system() {
		return decodeCollectionData(this.schema, clone(this._source.system));
	}
	get flags() {
		return {
			"litm-rn": { ...this.inheritedFlags, ...this._source.flags?.["litm-rn"] },
		};
	}
	toObject() {
		return { ...clone(this._source), system: this.system };
	}
	async update(updates, options = {}) {
		if (this.fail) throw new Error("document write failed");
		events.push(`write:${this.id}`);
		this.writes.push({ updates: clone(updates), options: clone(options) });
		for (const [path, value] of Object.entries(updates))
			applyUpdate(this._source, path, value);
		if (this.isToken && this.token?.delta) {
			this.token.delta._source.flags = clone(this._source.flags);
		} else if (this.parent?.isToken && this.parent.token?.delta) {
			this.parent.token.delta._source.items ??= [];
			const deltaItems = this.parent.token.delta._source.items;
			const source = deltaItems.find((item) => item._id === this.id);
			if (source) source.flags = clone(this._source.flags);
			else deltaItems.push({ _id: this.id, flags: clone(this._source.flags) });
		}
	}
	async createEmbeddedDocuments(_type, data) {
		for (const source of data)
			this.effects.push({ ...clone(source), id: source._id });
	}
	async deleteEmbeddedDocuments(_type, ids) {
		this.effects = collection(
			this.effects.filter((effect) => !ids.includes(effect.id)),
		);
	}
	async updateEmbeddedDocuments(_type, updates) {
		for (const update of updates) {
			const effect = this.effects.get(update._id);
			for (const [path, value] of Object.entries(update))
				if (path !== "_id") applyUpdate(effect, path, value);
		}
	}
}

function world(
	version,
	{ actors = [], items = [], scenes = [], packs = [] } = {},
) {
	events.length = 0;
	const settings = new Map([
		["dataSchemaVersion", version],
		["storytags", { tags: [], actors: [], helpingTags: [] }],
		["storyProfiles", { version: 1, activeId: "", profiles: [] }],
		["referenceHandbook", {}],
	]);
	globalThis.game = {
		user: { id: "gm", isGM: true },
		actors: collection(actors),
		items: collection(items),
		scenes: collection(scenes),
		packs,
		i18n: { localize: (key) => key },
		settings: {
			get: (_scope, key) => clone(settings.get(key)),
			async set(_scope, key, value) {
				events.push(`setting:${key}:${value}`);
				settings.set(key, clone(value));
			},
		},
	};
	globalThis.CONFIG = {
		litm: { theme_levels: { origin: [] } },
		Actor: {
			dataModels: { character: { schema: characterSchema } },
			documentClass: {
				async updateDocuments(updates) {
					for (const update of updates)
						await game.actors.get(update._id).update(update);
				},
			},
		},
		Item: {
			dataModels: {
				story: { schema: storySchema },
				fellowship: { schema: fellowshipSchema },
			},
			documentClass: {
				async updateDocuments(updates, options = {}) {
					for (const update of updates)
						await (options.parent?.items ?? game.items)
							.get(update._id)
							.update(update);
				},
			},
		},
	};
	globalThis.ui = { notifications: { info() {} }, items: { render() {} } };
	return settings;
}

// Exercise the production runner and source serializer while replacing unrelated
// application/bootstrap services that require a running Foundry browser.
globalThis.__migrationServices = {
	ReferenceHandbook: {
		getStore: () => game.settings.get("litm-rn", "referenceHandbook"),
	},
	StoryProfileSettings: {
		async migrate() {
			events.push("legacy-profiles");
		},
	},
	error() {},
	info() {},
	getLegacyDefaultItemIconReplacement: () => null,
	ensureFellowshipTagRecords,
	migrateDocumentSource,
	restoreBlankTagNames,
	recoverDocumentTagRecords,
	LegacyItemMigration: {
		async archiveAndRemoveItems() {
			events.push("legacy-archive");
		},
	},
	SharedStorage: {
		async migrate() {
			events.push("shared-storage");
		},
	},
	ThemeAdvancement: {
		normalizeImproveTracks() {},
		promiseProgress: () => ({ promise: 0, availableFulfillments: 1 }),
	},
	ThemeSources: {
		async migrateCharacterThemes() {
			events.push("legacy-theme-sources");
		},
	},
	repairCharacterThemeSlots: async () => false,
	retryPendingThemeEffectCleanup: async () => false,
};
const migrationSource = await readFile(
	new URL("../scripts/system/migrations.js", import.meta.url),
	"utf8",
);
const source = migrationSource.replace(/^import[\s\S]*?;\r?\n/gm, "");
const bindings = `const { ${Object.keys(__migrationServices).join(", ")} } = globalThis.__migrationServices;\n`;
const { WorldMigrations } = await import(
	`data:text/javascript;base64,${Buffer.from(bindings + source).toString("base64")}`
);

test("schema 0 and 1 worlds run earlier migrations before the keyed storage checkpoint", async () => {
	for (const version of [0, 1]) {
		const actor = new FakeDocument("hero", "character", {
			themes: [],
			backpackTags: [],
			promise: 0,
		});
		const settings = world(version, { actors: [actor] });
		await WorldMigrations.run();
		assert.equal(settings.get("dataSchemaVersion"), 4);
		assert.ok(
			events.indexOf("shared-storage") <
				events.indexOf("setting:dataSchemaVersion:3"),
		);
		if (version === 0) {
			assert.ok(
				events.indexOf("legacy-profiles") < events.indexOf("shared-storage"),
			);
			assert.ok(
				events.indexOf("setting:dataSchemaVersion:1") <
					events.indexOf("setting:dataSchemaVersion:2"),
			);
		} else assert.ok(!events.includes("legacy-profiles"));
		assert.ok(
			events.indexOf("setting:dataSchemaVersion:2") <
				events.indexOf("shared-storage"),
		);
		const count = actor.writes.length;
		await WorldMigrations.run();
		assert.equal(actor.writes.length, count);
	}
});

test("schema 2 migration persists world and embedded collections with public backups", async () => {
	const actor = new FakeDocument("hero", "character", {
		themes: [
			{
				id: "theme",
				name: "Theme",
				powerTags: [
					{ id: "pppppppppppppppp", name: "Strong", type: "powerTag" },
				],
			},
		],
		backpackTags: [],
	});
	const embedded = new FakeDocument(
		"story",
		"story",
		{
			powerTags: [
				{
					id: "ssssssssssssssss",
					name: "Story",
					type: "powerTag",
				},
			],
		},
		"Item",
	);
	embedded.parent = actor;
	actor.items.push(embedded);
	const fellowship = new FakeDocument(
		"group",
		"fellowship",
		{
			powerTags: [
				{ id: "ffffffffffffffff", name: "Together", type: "powerCrispy" },
			],
			members: [],
		},
		"Item",
	);
	const settings = world(2, { actors: [actor], items: [fellowship] });
	const before = actor.toObject().system;
	await WorldMigrations.run();
	assert.equal(settings.get("dataSchemaVersion"), 4);
	assert.equal(Array.isArray(actor._source.system.themes), false);
	assert.equal(
		actor._source.system.themes[collectionKey("theme")].value.powerTags[
			collectionKey("pppppppppppppppp")
		].value.name,
		"Strong",
	);
	assert.deepEqual(actor.flags["litm-rn"].keyedCollectionsBackup, before);
	assert.equal(
		embedded._source.system.powerTags[collectionKey("ssssssssssssssss")].value
			.name,
		"Story",
	);
	assert.equal(
		fellowship._source.system.powerTags[collectionKey("ffffffffffffffff")].value
			.name,
		"Together",
	);
	assert.ok(actor.writes[0].options.litmCollectionMigration);
	assert.ok(
		events.indexOf("write:group") <
			events.indexOf("setting:dataSchemaVersion:3"),
	);
});

test("a failed schema 3 document write retains the schema checkpoint and successful backups on retry", async () => {
	const first = new FakeDocument("first", "character", {
		themes: [],
		backpackTags: [
			{ id: "tttttttttttttttt", name: "Original", type: "backpack" },
		],
	});
	const second = new FakeDocument("second", "character", {
		themes: [],
		backpackTags: [],
	});
	second.fail = true;
	const settings = world(2, { actors: [first, second] });
	await assert.rejects(WorldMigrations.run(), /document write failed/);
	assert.equal(settings.get("dataSchemaVersion"), 2);
	const backup = clone(first.flags["litm-rn"].keyedCollectionsBackup);
	first._source.system.backpackTags[
		collectionKey("tttttttttttttttt")
	].value.name = "After migration";
	second.fail = false;
	await WorldMigrations.run();
	assert.equal(settings.get("dataSchemaVersion"), 4);
	assert.equal(first.writes.length, 1);
	assert.deepEqual(first.flags["litm-rn"].keyedCollectionsBackup, backup);
	assert.equal(first.system.backpackTags[0].name, "After migration");
});

test("unlinked synthetic actors and their Items persist despite inherited migration markers", async () => {
	const actor = new FakeDocument(
		"base",
		"character",
		{ themes: [], backpackTags: [] },
		"Actor",
		{ "litm-rn": { keyedCollectionsVersion: 1 } },
	);
	const synthetic = new FakeDocument("token-hero", "character", {
		themes: [],
		backpackTags: [
			{ id: "vvvvvvvvvvvvvvvv", type: "backpack", name: "Token only" },
		],
	});
	synthetic.isToken = true;
	synthetic.token = synthetic.parent = { delta: { _source: { flags: {} } } };
	synthetic.inheritedFlags = {
		keyedCollectionsVersion: 1,
		keyedCollectionsBackup: {
			themes: [],
			backpackTags: [{ id: "base", name: "Base actor value" }],
		},
	};
	const embedded = new FakeDocument(
		"variant-story",
		"story",
		{
			powerTags: [
				{ id: "ssssssssssssssss", type: "powerTag", name: "Variant" },
			],
		},
		"Item",
	);
	embedded.parent = synthetic;
	embedded.inheritedFlags = {
		keyedCollectionsVersion: 1,
		keyedCollectionsBackup: {
			powerTags: [{ id: "base-story", name: "Base story" }],
		},
	};
	synthetic.items.push(embedded);
	const settings = world(2, {
		actors: [actor],
		scenes: [
			{
				tokens: [
					{ actorLink: false, actor: synthetic },
					{ actorLink: true, actor },
				],
			},
		],
	});
	await WorldMigrations.run();
	assert.equal(settings.get("dataSchemaVersion"), 4);
	assert.equal(
		synthetic._source.system.backpackTags[collectionKey("vvvvvvvvvvvvvvvv")]
			.value.name,
		"Token only",
	);
	assert.equal(
		embedded._source.system.powerTags[collectionKey("ssssssssssssssss")].value
			.name,
		"Variant",
	);
	assert.deepEqual(
		synthetic._source.flags["litm-rn"].keyedCollectionsBackup.backpackTags,
		[{ id: "vvvvvvvvvvvvvvvv", type: "backpack", name: "Token only" }],
	);
	assert.deepEqual(
		embedded._source.flags["litm-rn"].keyedCollectionsBackup.powerTags,
		[{ id: "ssssssssssssssss", type: "powerTag", name: "Variant" }],
	);
	assert.equal(actor.writes.length, 0);
});

test("retrying a partly migrated scene preserves the first synthetic actor backup", async () => {
	const first = new FakeDocument("first-token", "character", {
		themes: [],
		backpackTags: [
			{
				id: "vvvvvvvvvvvvvvvv",
				type: "backpack",
				name: "Original token value",
			},
		],
	});
	first.isToken = true;
	first.token = first.parent = { delta: { _source: { flags: {} } } };
	const second = new FakeDocument("second-token", "character", {
		themes: [],
		backpackTags: [],
	});
	second.isToken = true;
	second.token = second.parent = { delta: { _source: { flags: {} } } };
	second.fail = true;
	const settings = world(2, {
		scenes: [
			{
				tokens: [
					{ actorLink: false, actor: first },
					{ actorLink: false, actor: second },
				],
			},
		],
	});
	await assert.rejects(WorldMigrations.run(), /document write failed/);
	assert.equal(settings.get("dataSchemaVersion"), 2);
	const backup = clone(first.flags["litm-rn"].keyedCollectionsBackup);
	first._source.system.backpackTags[
		collectionKey("vvvvvvvvvvvvvvvv")
	].value.name = "New edit during retry";
	second.fail = false;
	await WorldMigrations.run();
	assert.deepEqual(first.flags["litm-rn"].keyedCollectionsBackup, backup);
	assert.equal(first.system.backpackTags[0].name, "New edit during retry");
	assert.equal(settings.get("dataSchemaVersion"), 4);
});

test("schema 4 repairs invalid tag documents without advancing the version", async () => {
	const actor = new FakeDocument("hero", "character", {
		backpackTags: [{ id: "tttttttttttttttt", type: "backpack", name: "" }],
	});
	const fellowship = new FakeDocument(
		"group",
		"fellowship",
		{
			themeTag: { id: "hhhhhhhhhhhhhhhh", type: "themeCrispy", name: "" },
			powerTags: {
				[collectionKey("pppppppppppppppp")]: {
					id: "pppppppppppppppp",
					order: 0,
					deleted: false,
					value: { id: "pppppppppppppppp", type: "powerCrispy", name: "" },
				},
			},
		},
		"Item",
	);
	const settings = world(4, { actors: [actor], items: [fellowship] });
	game.actors.invalidDocumentIds.add(actor.id);
	game.items.invalidDocumentIds.add(fellowship.id);
	await WorldMigrations.run();
	assert.equal(settings.get("dataSchemaVersion"), 4);
	assert.equal(actor._source.system.backpackTags[0].name, "Litm.ui.name-tag");
	assert.equal(fellowship._source.system.themeTag.name, "group");
	assert.equal(
		fellowship._source.system.powerTags[collectionKey("pppppppppppppppp")].value
			.name,
		"Litm.ui.name-power",
	);
	const writeCount = actor.writes.length + fellowship.writes.length;
	await WorldMigrations.run();
	assert.equal(actor.writes.length + fellowship.writes.length, writeCount);
});

test("repairs embedded items even when the parent actor is valid and persists a backup only once", async () => {
	const actor = new FakeDocument("hero", "character", { themes: [] });
	const item = new FakeDocument(
		"story",
		"story",
		{
			powerTags: {
				[collectionKey("pppppppppppppppp")]: {
					id: "",
					order: 0,
					deleted: false,
					value: { id: "qqqqqqqqqqqqqqqq", name: "Kept name" },
				},
			},
		},
		"Item",
	);
	actor.items.push(item);
	item.parent = actor;
	actor._source.items = [item._source];
	const before = clone(item._source.system);
	recoverDocumentTagRecords(item._source, "Item");
	assert.equal(item.flags["litm-rn"].tagRecordRecovery.pending, true);
	const settings = world(4, { actors: [actor] });
	assert.equal(game.actors.invalidDocumentIds.size, 0);
	await WorldMigrations.run();
	assert.equal(
		item._source.system.powerTags[collectionKey("pppppppppppppppp")].value.type,
		"powerTag",
	);
	assert.equal(
		item._source.system.powerTags[collectionKey("pppppppppppppppp")].value.id,
		"pppppppppppppppp",
	);
	assert.deepEqual(item.flags["litm-rn"].tagRecordsBackup.system, before);
	assert.equal(item.flags["litm-rn"].tagRecordRecovery.pending, false);
	const count = item.writes.length;
	await WorldMigrations.run();
	assert.equal(item.writes.length, count);
	assert.equal(settings.get("dataSchemaVersion"), 4);
});

test("schema 4 persists array storage even when its old migration marker incorrectly claims it is keyed", async () => {
	const actor = new FakeDocument(
		"hero",
		"character",
		{
			themes: Array.from({ length: 4 }, (_, index) => ({
				id: `theme${String(index).padStart(11, "0")}`,
				name: `Custom theme ${index}`,
				powerTags: [
					{
						id: `power${String(index).padStart(11, "0")}`,
						name: `Custom power ${index}`,
						type: "powerTag",
					},
				],
			})),
		},
		"Actor",
		{
			"litm-rn": {
				keyedCollectionsVersion: 1,
				keyedCollectionsPersistencePending: true,
			},
		},
	);
	const original = clone(actor._source.system);
	const settings = world(4, { actors: [actor] });
	await WorldMigrations.run();
	assert.equal(Array.isArray(actor._source.system.themes), false);
	assert.equal(actor.system.themes.length, 4);
	assert.equal(actor.system.themes[3].powerTags[0].name, "Custom power 3");
	assert.equal(
		actor.flags["litm-rn"].keyedCollectionsPersistencePending,
		false,
	);
	assert.deepEqual(actor.flags["litm-rn"].tagRecordsBackup.system, original);
	const writes = actor.writes.length;
	await WorldMigrations.run();
	assert.equal(actor.writes.length, writes);
	assert.equal(settings.get("dataSchemaVersion"), 4);
});

test("schema 4 repairs a synthetic Actor and embedded Story Theme in its token delta", async () => {
	const flags = {
		"litm-rn": {
			keyedCollectionsVersion: 1,
			keyedCollectionsPersistencePending: true,
		},
	};
	const base = new FakeDocument("base", "character", { themes: [] });
	const actor = new FakeDocument(
		"base",
		"character",
		{
			themes: [{ id: "tttttttttttttttt", name: "Token theme", powerTags: [] }],
		},
		"Actor",
		flags,
	);
	const item = new FakeDocument(
		"story",
		"story",
		{
			powerTags: [
				{ id: "pppppppppppppppp", name: "Token power", type: "powerTag" },
			],
		},
		"Item",
		flags,
	);
	actor.isToken = true;
	actor.items.push(item);
	item.parent = actor;
	actor._source.items = [item._source];
	const token = { actorLink: false, actor, delta: { _source: {} } };
	actor.token = token;
	world(4, { actors: [base], scenes: [{ tokens: [token] }] });
	const baseBefore = clone(base._source);
	await WorldMigrations.run();
	assert.deepEqual(base._source, baseBefore);
	assert.equal(Array.isArray(actor._source.system.themes), false);
	assert.equal(Array.isArray(item._source.system.powerTags), false);
	assert.equal(
		actor.flags["litm-rn"].keyedCollectionsPersistencePending,
		false,
	);
	assert.equal(
		token.delta._source.flags["litm-rn"].keyedCollectionsPersistencePending,
		false,
	);
	assert.equal(
		token.delta._source.items[0].flags["litm-rn"]
			.keyedCollectionsPersistencePending,
		false,
	);
	const backup = clone(actor.flags["litm-rn"].tagRecordsBackup);
	const writes = actor.writes.length + item.writes.length;
	await WorldMigrations.run();
	assert.equal(actor.writes.length + item.writes.length, writes);
	assert.deepEqual(actor.flags["litm-rn"].tagRecordsBackup, backup);
});

test("a failed repair can be retried without overwriting a saved backup or rewriting repaired items", async () => {
	const first = new FakeDocument(
		"first",
		"story",
		{ powerTags: [{ id: "pppppppppppppppp", name: "First" }] },
		"Item",
	);
	const second = new FakeDocument(
		"second",
		"story",
		{ powerTags: [{ id: "qqqqqqqqqqqqqqqq", name: "Second" }] },
		"Item",
	);
	const original = clone(first._source.system);
	second.fail = true;
	const settings = world(4, { items: [first, second] });
	await assert.rejects(WorldMigrations.run(), /document write failed/);
	assert.deepEqual(first.flags["litm-rn"].tagRecordsBackup.system, original);
	assert.equal(first.writes.length, 1);
	second.fail = false;
	await WorldMigrations.run();
	assert.equal(first.writes.length, 1);
	assert.equal(second.writes.length, 1);
	assert.equal(second._source.system.powerTags[0].type, "powerTag");
	assert.deepEqual(first.flags["litm-rn"].tagRecordsBackup.system, original);
	assert.equal(settings.get("dataSchemaVersion"), 4);
});
