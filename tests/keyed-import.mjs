import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Bootstrap the real Foundry data classes and run the collection regressions.
await import("./keyed-collections.mjs");
const common = process.argv[2];
const systemRoot = new URL("../", import.meta.url);
const load = (path) => import(pathToFileURL(resolve(common, path)).href);
const system = (path) => import(new URL(path, systemRoot).href);
const { default: Document } = await load("abstract/document.mjs");
foundry.abstract.Document = Document;
foundry.abstract.EmbeddedCollection = (
	await load("abstract/embedded-collection.mjs")
).default;
foundry.documents = await load("documents/_module.mjs");
foundry.packages = {
	BasePackage: (await load("packages/base-package.mjs")).default,
};
const { BaseActor, BaseItem } = foundry.documents;
const { CharacterData } = await system(
	"scripts/actor/character/character-data.js",
);
const { StoryThemeData } = await system(
	"scripts/item/storytheme/storytheme-data.js",
);
const { RoteData } = await system("scripts/item/rote/rote-data.js");
const modelImports = {
	Actor: {
		character: CharacterData,
		challenge: (await system("scripts/actor/challenge/challenge-data.js"))
			.ChallengeData,
		journey: (await system("scripts/actor/journey/journey-data.js"))
			.JourneyData,
	},
	Item: {
		story: StoryThemeData,
		rote: RoteData,
		fellowship: (await system("scripts/item/fellowship/fellowship-data.js"))
			.FellowshipThemeData,
		threat: (await system("scripts/item/threat/threat-data.js")).ThreatData,
		addon: (
			await system("scripts/item/challenge-addon/challenge-addon-data.js")
		).ChallengeAddonData,
		themebook: (await system("scripts/item/themebook/themebook-data.js"))
			.ThemebookData,
		themekit: (await system("scripts/item/themekit/themekit-data.js"))
			.ThemeKitData,
		trope: (await system("scripts/item/trope/trope-data.js")).TropeData,
	},
};
const { registerKeyedDocuments } = await system(
	"scripts/system/keyed-documents.js",
);
const { normalizeThemeSlots } = await system("scripts/system/theme-slots.js");
CONFIG.Actor.dataModels = modelImports.Actor;
CONFIG.Item.dataModels = modelImports.Item;
const manifest = JSON.parse(
	await readFile(new URL("system.json", systemRoot), "utf8"),
);
game.model = { ...manifest.documentTypes, ActiveEffect: { base: {} } };
CONFIG.litm.theme_levels = { origin: {}, adventure: {}, greatness: {} };
CONFIG.ActiveEffect = {
	dataModels: {},
	documentClass: foundry.documents.BaseActiveEffect,
};
game.system = {
	id: "litm-rn",
	version: "13.0.1",
	documentTypes: game.model,
};
game.modules = new Map();
game.user = { id: "aaaaaaaaaaaaaaaa", isGM: true };
game.users = new Map([[game.user.id, game.user]]);
const { release } = JSON.parse(
	await readFile(resolve(common, "../package.json"), "utf8"),
);
game.version = `${release.generation}.${release.build}`;
game.release = { version: game.version };
game.world = { id: "import-regression" };
game.settings.get = (_namespace, key) =>
	key === "prototypeTokenOverrides" ? { base: {} } : null;
CONFIG.Token = {};
globalThis.ui = {
	notifications: {
		info() {},
		error(message) {
			throw new Error(message);
		},
	},
};
globalThis.Hooks = {
	on() {},
	callAll() {},
	call() {
		return true;
	},
	onError(_context, error) {
		throw error;
	},
};
globalThis.logger = {
	error(error) {
		throw error;
	},
	warn(error) {
		throw error;
	},
};

// Read the installed client methods so the test follows Foundry's real JSON
// import and preflight workflows, rather than calling only our adapter.
const clientPath = resolve(
	common,
	"../client/documents/abstract/client-document.mjs",
);
const clientSource = await readFile(clientPath, "utf8");
function method(source, signature, indentation) {
	const start = source.indexOf(signature);
	assert.ok(start >= 0, `Missing core method ${signature}`);
	const end = source.indexOf(`\n${" ".repeat(indentation)}}`, start);
	return source.slice(start, end + indentation + 2);
}
const importMethods = [
	method(clientSource, "static async fromImport(source, context)", 4),
	method(clientSource, "async importFromJSON(json)", 4),
	method(clientSource, "exportToJSON(options=", 4),
	method(clientSource, "toCompendium(pack,", 4),
].join("\n");
const makeClientDocument = (BaseDocument) =>
	new Function(
		"BaseDocument",
		"PRIMARY_DOCUMENT_TYPES",
		"WORLD_DOCUMENT_TYPES",
		`return class ImportDocument extends BaseDocument {
		get collection() { return game.collections.get(this.documentName); }
		${importMethods}
	};`,
	)(BaseDocument, CONST.PRIMARY_DOCUMENT_TYPES, CONST.WORLD_DOCUMENT_TYPES);
CONFIG.Actor.documentClass = makeClientDocument(BaseActor);
CONFIG.Item.documentClass = makeClientDocument(BaseItem);
registerKeyedDocuments();

const worldSource = await readFile(
	resolve(common, "../client/documents/abstract/world-collection.mjs"),
	"utf8",
);
const WorldCollection = new Function(
	"CONST",
	`return class ImportCollection extends Map {
		constructor(documentName) { super(); this.documentName = documentName; }
		get documentClass() { return CONFIG[this.documentName].documentClass; }
		${method(worldSource, "fromCompendium(document, {", 2)}
	};`,
)(CONST);
game.actors = new WorldCollection("Actor");
game.items = new WorldCollection("Item");
game.collections = new Map([
	["Actor", game.actors],
	["Item", game.items],
]);

const backendSource = await readFile(
	resolve(common, "../client/data/client-backend.mjs"),
	"utf8",
);
const BackendPreflight = new Function(
	"CONST",
	`return class ClientDatabaseBackend {
		static #getCollection(documentClass) { return game.collections.get(documentClass.documentName); }
		static async #loadCompendiumDocuments() {}
		${method(backendSource, "static async #preUpdateDocumentArray(", 2)}
		static async run(documentClass, operation, user) {
			return this.#preUpdateDocumentArray(documentClass, operation, user);
		}
	};`,
)(CONST);
CONFIG.DatabaseBackend = {
	getFlagScopes() {
		return ["core", "litm-rn"];
	},
	async update(documentClass, operation) {
		operation.diff ??= true;
		operation.recursive ??= true;
		await BackendPreflight.run(documentClass, operation, game.user);
		assert.equal(operation.updates.length, 1, "Core must accept the import");
		// Round-trip through JSON as the socket transport does. Apply the response
		// to the live document, then reconstruct from its saved source below.
		const responses = JSON.parse(JSON.stringify(operation.updates));
		return responses.map((response) => {
			const actor = game.collections
				.get(documentClass.documentName)
				.get(response._id);
			if (globalThis.testServerWithoutSystemModels) {
				const models = CONFIG.Actor.dataModels;
				const typeField = foundry.data.fields.TypeDataField.prototype;
				const cleanType = typeField._cleanType;
				try {
					CONFIG.Actor.dataModels = {};
					if (Number(game.version.split(".")[0]) >= 14)
						typeField._cleanType = function (value, options, state) {
							return cleanType.call(
								this,
								value,
								{ ...options, expand: false },
								state,
							);
						};
					const serverActor = BaseActor.fromSource(
						JSON.parse(JSON.stringify(actor)),
					);
					const serverChanges = BaseActor.cleanData(
						structuredClone(response),
						{
							copy: false,
							migrate: false,
							partial: true,
							sanitize: false,
						},
						{
							creation: false,
							model: serverActor,
							source: serverActor._source,
						},
					);
					serverActor.updateSource(serverChanges, {
						...operation,
						clean: false,
					});
					globalThis.testPersistedServerSource = structuredClone(
						serverActor._source,
					);
				} finally {
					typeField._cleanType = cleanType;
					CONFIG.Actor.dataModels = models;
				}
			}
			actor.updateSource(response, {
				...operation,
				clean: { copy: false, migrate: false, sanitize: false },
			});
			return actor;
		});
	},
};

const theme = (index) => ({
	id: `import-theme-${index}`,
	name: `Imported theme ${index}`,
	isEmpty: false,
	themeTag: {
		id: `${index}aaaaaaaaaaaaaaa`,
		name: `Title ${index}`,
		type: "themeTag",
	},
	powerTags: [
		{ id: `${index}bbbbbbbbbbbbbbb`, name: `Power ${index}`, type: "powerTag" },
	],
	weaknessTags: [
		{
			id: `${index}ccccccccccccccc`,
			name: `Weakness ${index}`,
			type: "weaknessTag",
		},
	],
});
const id = () => foundry.utils.randomID();
const tag = (name, type = "powerTag") => ({
	id: id(),
	name,
	type,
	isScratched: true,
	isPrivate: true,
});
const special = () => ({
	id: id(),
	name: "Special",
	description: "Special description",
});
const statusId = id();
const effect = () => ({
	_id: statusId,
	name: "Injured",
	disabled: false,
	flags: {
		"litm-rn": {
			type: "status",
			values: [true, true, false, false, false, false],
			value: 2,
			isScratched: false,
			isHindering: true,
			isCrispy: false,
			isPrivate: true,
		},
	},
});
const itemSystems = {
	story: {
		level: "greatness",
		storyType: "Companion",
		isArchived: true,
		themeTag: tag("Story title", "themeTag"),
		powerTags: [tag("Story power")],
		weaknessTags: [tag("Story weakness", "weaknessStoryTag")],
		note: "<p>Story note</p>",
	},
	fellowship: {
		themebook: "Fellowship book",
		level: "adventure",
		themeTag: tag("Fellowship title", "themeCrispy"),
		members: [{ actorId: "bbbbbbbbbbbbbbbb", name: "Member" }],
		powerTags: [tag("Shared power", "powerCrispy")],
		weaknessTags: [tag("Shared weakness", "weaknessTag")],
		draftTags: [{ id: id(), name: "Draft", isWeakness: true }],
		specials: [special()],
		themebookAnswers: [
			{
				id: id(),
				questionId: "q1",
				question: "Question",
				answer: "Answer",
				role: "power",
				kind: "power",
				tagId: "tag",
			},
		],
		claimedSpecials: [
			{
				sourceUuid: "Item.source",
				specialId: "special",
				name: "Claimed",
				retired: true,
			},
		],
		improve: 2,
		abandon: 1,
		milestone: 2,
		availableImprovements: 3,
		note: "<p>Fellowship note</p>",
	},
	threat: {
		threat: "Threat description",
		consequences: ["First consequence", "Second consequence"],
		category: "Danger",
	},
	addon: {
		ratingBonus: 2,
		categories: "Danger",
		description: "<p>Addon description</p>",
		limits: [
			{ name: "Defeat", value: 5, consequence: "Defeated", isPrivate: true },
			{ name: "Unknown", value: null },
		],
		effects: [
			{
				name: "Status",
				type: "status",
				value: 3,
				values: [true, false, true],
				isPrivate: true,
				isCrispy: true,
			},
		],
		threats: [
			{
				id: id(),
				name: "Threat",
				threat: "Approach",
				consequences: ["One", "Two"],
			},
		],
		secrets: [
			{ name: "Secret", description: "Secret description", isRevealed: true },
		],
		specials: [special()],
	},
	rote: {
		isActive: false,
		description: "<p>Rote description</p>",
		practitioners: "Practitioner",
		powerHelping: "Help",
		powerHindering: "Hinder",
		effects: [{ id: id(), type: "attack", description: "<p>Effect</p>" }],
		consequences: ["<p>One</p>", "<p>Two</p>"],
	},
	themebook: {
		might: "variable",
		suggestedMight: "greatness",
		isFellowship: true,
		concept: "Concept",
		conceptOptions: [
			{ id: id(), text: "Concept one" },
			{ id: id(), text: "Concept two" },
		],
		description: "<p>Themebook description</p>",
		introductionQuestions: [{ id: id(), text: "Introduction?" }],
		powerQuestions: [{ id: id(), text: "Power?" }],
		weaknessQuestions: [{ id: id(), text: "Weakness?" }],
		questIdeas: [{ id: id(), text: "Quest?" }],
		specials: [special()],
		backgroundRotation: 25,
		backgroundFlipX: true,
		overlayOpacity: 0.6,
	},
	themekit: {
		themebookUuid: "Item.themebook",
		themebookName: "Themebook",
		mightOverride: "adventure",
		description: "<p>Kit description</p>",
		themeTag: tag("Kit title", "themeTag"),
		powerTags: [tag("Kit power")],
		weaknessTags: [tag("Kit weakness", "weaknessTag")],
		specials: [special()],
		quest: "Quest",
		backgroundScale: 1.4,
		backgroundFlipY: true,
	},
	trope: {
		description: "<p>Trope description</p>",
		artSide: "left",
		artAlign: "bottom",
		backpackChoices: 2,
		themeKitSlots: [
			{
				id: id(),
				mode: "choice",
				options: [
					{ uuid: "Item.kit1", name: "First kit", might: "origin" },
					{ uuid: "Item.kit2", name: "Second kit", might: "greatness" },
				],
			},
		],
		backpackTags: [
			{ id: id(), name: "First tool" },
			{ id: id(), name: "Second tool" },
		],
	},
	// Legacy item types have no system model and must retain their raw data.
	theme: {
		themeTag: tag("Legacy title", "themeTag"),
		powerTags: [tag("Legacy power")],
		custom: { preserved: true },
	},
	backpack: {
		contents: [tag("Legacy backpack", "backpack")],
		note: "Legacy backpack note",
	},
	hero: {
		relationships: [
			{
				id: id(),
				fellowActorId: "bbbbbbbbbbbbbbbb",
				name: "Legacy relationship",
			},
		],
		custom: [1, 2],
	},
};
const makeItem = (type) => ({
	_id: id(),
	name: `Imported ${type}`,
	type,
	system: modelImports.Item[type]
		? new modelImports.Item[type](structuredClone(itemSystems[type])).toObject()
		: structuredClone(itemSystems[type]),
	flags: { "litm-rn": { importMarker: type } },
	effects: [effect()],
	_stats: { coreVersion: game.version },
});
const fixtures = [
	{
		documentName: "Actor",
		data: {
			_id: "bbbbbbbbbbbbbbbb",
			name: "Imported character",
			type: "character",
			system: {
				themes: [1, 2, 3, 4].map(theme),
				themeArchive: [
					{
						id: "archived",
						archivedAt: 123,
						reason: "replacement",
						theme: theme(5),
					},
				],
				backpackTags: [tag("Backpack", "backpack")],
				backpackArchive: [tag("Archived backpack", "backpack")],
				backpackDraftTags: [{ id: id(), name: "Draft backpack" }],
				relationships: [
					{
						id: id(),
						fellowActorId: "eeeeeeeeeeeeeeee",
						name: "Relationship",
						isScratched: false,
					},
				],
				quintessences: [special()],
				fulfillment: ["First fulfillment", "Second fulfillment"],
				noticedTags: [{ id: id(), name: "Noticed", type: "tag" }],
			},
			items: [makeItem("story"), makeItem("rote")],
			effects: [effect()],
			_stats: { coreVersion: game.version },
		},
	},
	{
		documentName: "Actor",
		data: {
			_id: id(),
			name: "Imported challenge",
			type: "challenge",
			system: {
				rating: 3,
				category: "Danger",
				note: "<p>Challenge description</p>",
				limits: [
					{
						id: id(),
						name: "Defeat",
						value: 4,
						consequence: "Collapse",
						isPrivate: true,
						statusIds: [statusId],
					},
					{ id: id(), name: "Unknown threshold", value: null, statusIds: [] },
				],
				secrets: [
					{
						id: id(),
						name: "Secret",
						description: "Hidden detail",
						isRevealed: true,
					},
				],
				specials: [special()],
			},
			items: [makeItem("threat"), makeItem("addon")],
			effects: [effect()],
			_stats: { coreVersion: game.version },
		},
	},
	{
		documentName: "Actor",
		data: {
			_id: id(),
			name: "Imported journey",
			type: "journey",
			system: {
				category: "Mountains",
				note: "<p>Journey description</p>",
				consequences: ["Lose supplies", "Get lost", "Meet danger"],
				backgroundFit: "native",
				backgroundScale: 1.5,
				backgroundRotation: 30,
				backgroundOffsetX: 20,
				backgroundFlipX: true,
				backgroundShadeEnabled: true,
				backgroundShadeStrength: 70,
			},
			items: [makeItem("threat")],
			effects: [],
			_stats: { coreVersion: game.version },
		},
	},
	...Object.keys(itemSystems).map((type) => ({
		documentName: "Item",
		data: makeItem(type),
	})),
];

for (const documentName of ["Actor", "Item"]) {
	assert.deepEqual(
		fixtures
			.filter((fixture) => fixture.documentName === documentName)
			.map((fixture) => fixture.data.type)
			.sort(),
		Object.keys(manifest.documentTypes[documentName]).sort(),
		"Every declared document type must be tested",
	);
}
let exportedJSON;
foundry.utils = {
	...foundry.utils,
	saveDataToFile(data) {
		exportedJSON = data;
	},
};
const systemData = (document) =>
	document.system?.toObject ? document.system.toObject() : document.system;
function assertImported(actual, expected) {
	assert.deepEqual(
		systemData(actual),
		systemData(expected),
		`${expected.type}: system data`,
	);
	assert.deepEqual(actual.flags, expected.flags, `${expected.type}: flags`);
	assert.deepEqual(
		actual.effects.map((entry) => ({
			id: entry.id,
			name: entry.name,
			flags: entry.flags,
		})),
		expected.effects.map((entry) => ({
			id: entry.id,
			name: entry.name,
			flags: entry.flags,
		})),
		`${expected.type}: effects`,
	);
	if (actual.documentName === "Actor") {
		assert.deepEqual(
			actual.items.map((item) => ({
				id: item.id,
				type: item.type,
				system: systemData(item),
				flags: item.flags,
			})),
			expected.items.map((item) => ({
				id: item.id,
				type: item.type,
				system: systemData(item),
				flags: item.flags,
			})),
			`${expected.type}: embedded items`,
		);
	}
}
for (const { documentName, data } of fixtures) {
	const Doc = CONFIG[documentName].documentClass;
	const input = structuredClone(data);
	if (data.type === "fellowship")
		input.system.themebookAnswers[0].tagId = input.system.powerTags[0].id;
	const source = new Doc(input);
	if (["character", "fellowship"].includes(data.type)) {
		source.updateSource({
			"flags.litm-rn.groupRollRequest": { id: "pending" },
		});
	}
	const originalSource = structuredClone(source._source);
	if (data.type === "character") {
		const copy = source.clone({ name: "Copy" }, { addSource: true });
		assert.equal(copy.system.relationships.length, 0);
		assert.equal(copy.system.fellowshipId, null);
		assert.equal(copy.flags["litm-rn"].groupRollRequest, undefined);
		assert.ok(source.system.relationships.length);
		const other = source.system.relationships[0].fellowActorId;
		const fellowship = {
			id: id(),
			type: "fellowship",
			system: { members: [{ actorId: source.id }, { actorId: other }] },
		};
		const previous = game.actors.get(other);
		game.actors.set(other, { id: other });
		game.items.set(fellowship.id, fellowship);
		game.items.find = (predicate) =>
			Array.from(game.items.values()).find(predicate);
		assert.equal(source.system.fellowRelationships.length, 1);
		fellowship.system.members.pop();
		assert.equal(source.system.fellowRelationships.length, 0);
		assert.equal(source.system.relationships.length, 1);
		fellowship.system.members.push({ actorId: other });
		assert.equal(source.system.availableRelationships.length, 1);
		game.actors.delete(other);
		assert.equal(source.system.fellowRelationships.length, 0);
		if (previous) game.actors.set(other, previous);
		game.items.delete(fellowship.id);
		delete game.items.find;
	}
	if (data.type === "fellowship") {
		const copy = source.clone({ name: "Copy" }, { addSource: true });
		assert.equal(copy.system.members.length, 0, "Duplicate has no members");
		assert.deepEqual(copy._source.system.members, {});
		assert.equal(copy.flags["litm-rn"].groupRollRequest, undefined);
		const expected = systemData(source);
		expected.members = [];
		assert.notEqual(copy.system.themeTag.id, expected.themeTag.id);
		expected.themeTag.id = copy.system.themeTag.id;
		for (const field of ["powerTags", "weaknessTags", "draftTags"]) {
			assert.notEqual(copy.system[field][0].id, expected[field][0].id);
			expected[field][0].id = copy.system[field][0].id;
		}
		expected.themebookAnswers[0].tagId = copy.system.powerTags[0].id;
		assert.deepEqual(systemData(copy), expected);
		assert.equal(source.system.members.length, 1);
		assert.equal(source.clone({}, { keepId: true }).system.members.length, 1);
	}
	source.exportToJSON();
	assert.equal(typeof exportedJSON, "string");
	assert.deepEqual(
		source._source,
		originalSource,
		"Export must not mutate the source",
	);
	const json = exportedJSON;
	const destination = new Doc({
		_id: id(),
		name: "Empty destination",
		type: data.type,
	});
	if (data.type === "character") {
		const normalized = normalizeThemeSlots(
			destination.system.themes,
			destination.system.themeArchive,
		);
		destination.updateSource({ system: normalized });
	}
	game.collections.get(documentName).set(destination.id, destination);
	for (let round = 0; round < 2; round++) {
		await destination.importFromJSON(json);
		const reloaded = Doc.fromSource(structuredClone(destination._source), {
			strict: true,
		});
		assertImported(reloaded, source);
		reloaded.exportToJSON();
		const exportedAgain = JSON.parse(exportedJSON);
		assert.deepEqual(
			exportedAgain.system,
			JSON.parse(json).system,
			`${data.type}: re-export`,
		);
	}
	if (data.type === "challenge") {
		assert.equal(destination.system.limits[0].name, "Defeat");
		assert.equal(destination.system.limits[0].value, 4);
		assert.deepEqual([...destination.system.limits[0].statusIds], [statusId]);
		destination.updateSource({ "flags.litm-rn.keyedCollectionsVersion": 1 });
		assert.equal(destination.flags["litm-rn"]?.keyedCollectionsVersion, 1);
		await checkChallengeForm(destination);
	}
	console.log(
		`Core export/import verified: ${documentName}.${data.type}, including repeated import, embedded data and reload.`,
	);
}

async function checkChallengeForm(actor) {
	const { captureKeyedForm, KeyedSheetMixin } = await system(
		"scripts/mixins/keyed-sheet.js",
	);
	class SheetBase {
		constructor(document) {
			this.document = document;
			this.actor = document;
		}
		_processFormData(_event, _form, formData) {
			return foundry.utils.expandObject(formData.object);
		}
		async _processSubmitData(_event, _form, changes) {
			await this.document.update(changes);
		}
	}
	const sheetSource = (
		await readFile(
			new URL("scripts/actor/challenge/challenge-sheet.js", systemRoot),
			"utf8",
		)
	)
		.replace(/^import[\s\S]*?;\r?\n/gm, "")
		.replace("export class ChallengeSheet", "class ChallengeSheet");
	const ActualChallengeSheet = new Function(
		"foundry",
		"KeyedSheetMixin",
		`${sheetSource}\nreturn ChallengeSheet;`,
	)(
		{
			...foundry,
			applications: {
				api: { HandlebarsApplicationMixin: (Base) => Base },
				sheets: { ActorSheetV2: SheetBase },
				ux: { TextEditor: { implementation: {} } },
				apps: { FilePicker: { implementation: {} } },
			},
		},
		KeyedSheetMixin,
	);
	const inputs = [
		{ name: "system.limits.0.name", value: "Defeat", type: "text" },
		{ name: "system.limits.0.value", value: "4", type: "number" },
	];
	const form = { querySelectorAll: () => inputs };
	captureKeyedForm(form, actor);
	inputs[0].value = "Renamed limit";
	inputs[1].value = "6";
	const sheet = new ActualChallengeSheet(actor);
	const changes = sheet._prepareSubmitData(null, form, {
		object: Object.fromEntries(
			inputs.map((input) => [input.name, input.value]),
		),
	});
	await sheet._processSubmitData(null, form, changes);
	actor.exportToJSON();
	const exported = JSON.parse(exportedJSON);
	assert.equal(exported.system.limits[0].name, "Renamed limit");
	assert.equal(exported.system.limits[0].value, 6);
	await actor.importFromJSON(exportedJSON);
	assert.equal(actor.system.limits[0].name, "Renamed limit");
	assert.equal(actor.system.limits[0].value, 6);
	assert.deepEqual([...actor.system.limits[0].statusIds], [statusId]);
	console.log(
		"Actual Challenge sheet saves and exports a renamed limit and threshold without losing its linked status.",
	);
}

// Linked Rotes store their owner's UUID. Importing to a different Actor must
// reconnect them to the imported tags rather than to the original Actor.
const { getLinkedRote } = await system("scripts/item/rote/rote-links.js");
const Actor = CONFIG.Actor.documentClass;
const linkedSourceData = structuredClone(fixtures[0].data);
const linkedStory = makeItem("story");
const themeRote = makeItem("rote");
const storyRote = makeItem("rote");
const externalRote = makeItem("rote");
const externalOwner = "Actor.eeeeeeeeeeeeeeee";
externalRote.flags["litm-rn"].roteLink = {
	ownerUuid: externalOwner,
	tagId: id(),
};
const sourceActorUuid = `Actor.${linkedSourceData._id}`;
themeRote.flags["litm-rn"].roteLink = {
	ownerUuid: sourceActorUuid,
	tagId: linkedSourceData.system.themes[0].themeTag.id,
};
storyRote.flags["litm-rn"].roteLink = {
	ownerUuid: `${sourceActorUuid}.Item.${linkedStory._id}`,
	tagId: linkedStory.system.themeTag.id,
};
linkedSourceData.items = [linkedStory, themeRote, storyRote, externalRote];
const linkedSource = new Actor(linkedSourceData);
linkedSource.exportToJSON();
const linkedExport = exportedJSON;
linkedSource.exportToJSON({ keepId: true });
const legacyExport = JSON.parse(exportedJSON);
delete legacyExport._stats.exportSource;
const linkedDestination = new Actor({
	_id: id(),
	name: "Linked destination",
	type: "character",
});
game.actors.set(linkedDestination.id, linkedDestination);
for (const json of [linkedExport, linkedExport, JSON.stringify(legacyExport)]) {
	await linkedDestination.importFromJSON(json);
	const linkedReloaded = Actor.fromSource(
		structuredClone(linkedDestination._source),
		{ strict: true },
	);
	assert.equal(
		getLinkedRote(linkedReloaded, linkedReloaded.system.themes[0].themeTag.id)
			?.id,
		themeRote._id,
	);
	const importedStory = linkedReloaded.items.get(linkedStory._id);
	assert.equal(
		getLinkedRote(importedStory, importedStory.system.themeTag.id)?.id,
		storyRote._id,
	);
	assert.equal(
		linkedReloaded.items.get(externalRote._id).getFlag("litm-rn", "roteLink")
			.ownerUuid,
		externalOwner,
	);
}
assert.equal(
	linkedSource.items.get(themeRote._id).getFlag("litm-rn", "roteLink")
		.ownerUuid,
	sourceActorUuid,
);
console.log(
	"Imported character and embedded Story Theme Rotes remain linked to their new owners after reload.",
);

// Reproduce the missing required fields in the reported Actor and Item sources.
const damagedActor = structuredClone(linkedSource._source);
const firstThemeKey = Object.keys(damagedActor.system.themes)[0];
const title = damagedActor.system.themes[firstThemeKey].value.themeTag;
delete title.type;
delete title.name;
damagedActor.flags["litm-rn"] = {
	...damagedActor.flags["litm-rn"],
	keyedCollectionsBackup: linkedSource.system.toObject(),
};
const damagedStory = damagedActor.items.find((item) => item.type === "story");
const originalStory = structuredClone(damagedStory.system);
for (const collection of ["powerTags", "weaknessTags"]) {
	const entry = Object.values(damagedStory.system[collection])[0];
	delete entry.value.type;
	entry.id = "";
	entry.value.id = id();
}
const corruptSystem = structuredClone(damagedActor.system);
const recoveredActor = Actor.fromSource(damagedActor, { strict: true });
assert.equal(recoveredActor.system.themes[0].themeTag.type, "themeTag");
assert.equal(
	recoveredActor.system.themes[0].themeTag.name,
	linkedSource.system.themes[0].themeTag.name,
);
assert.deepEqual(
	recoveredActor.flags["litm-rn"].tagRecordsBackup.system,
	corruptSystem,
);
const recoveredStory = recoveredActor.items.get(damagedStory._id);
assert.equal(recoveredStory.flags["litm-rn"].tagRecordRecovery.pending, true);
assert.deepEqual(recoveredStory._source.system, originalStory);
console.log(
	"Corrupted Actor and embedded Story Theme sources load with restored types, IDs and backed-up names before validation.",
);

// Editing one theme must persist a patch, retaining every neighboring theme
// and all unedited metadata after transport and a fresh document load.
const editedActor = new Actor(structuredClone(linkedSource._source));
editedActor.updateSource({ "flags.litm-rn.keyedCollectionsVersion": 1 });
game.actors.set(editedActor.id, editedActor);
const uneditedThemes = JSON.stringify(
	editedActor.toObject().system.themes.slice(1),
);
const editedThemes = editedActor.toObject().system.themes;
editedThemes[0].themeTag.name = "Rascal renamed";
editedThemes[0].themeTag.isScratched = true;
globalThis.testServerWithoutSystemModels = true;
await editedActor.update({ "system.themes": editedThemes });
globalThis.testServerWithoutSystemModels = false;
const editedReload = Actor.fromSource(
	structuredClone(globalThis.testPersistedServerSource),
	{ strict: true },
);
assert.equal(editedReload.system.themes[0].themeTag.name, "Rascal renamed");
assert.equal(editedReload.system.themes[0].themeTag.type, "themeTag");
assert.equal(
	JSON.stringify(editedReload.toObject().system.themes.slice(1)),
	uneditedThemes,
);
console.log(
	"Editing the first theme retains all neighboring themes after persistence and reload.",
);

const legacyServerData = editedActor.toObject();
legacyServerData.flags["litm-rn"].keyedCollectionsVersion = 1;
const pendingStorageActor = Actor.fromSource(legacyServerData, {
	strict: true,
});
assert.equal(
	pendingStorageActor.flags["litm-rn"].keyedCollectionsPersistencePending,
	true,
);
const pendingEdit = pendingStorageActor.toObject().system.themes;
pendingEdit[0].themeTag.name = "Unsafe edit before storage repair";
assert.throws(
	() =>
		pendingStorageActor.update({
			"system.themes": pendingEdit,
		}),
	/collection-storage-repair-pending|storage repair is pending/,
);
assert.equal(
	Array.isArray(JSON.parse(JSON.stringify(pendingStorageActor)).system.themes),
	false,
);
assert.equal(
	Array.isArray(
		JSON.parse(JSON.stringify(pendingStorageActor)).items.find(
			(item) => item.type === "story",
		).system.powerTags,
	),
	false,
);
game.actors.set(pendingStorageActor.id, pendingStorageActor);
await pendingStorageActor.importFromJSON(linkedExport);
assert.equal(
	pendingStorageActor.flags["litm-rn"].keyedCollectionsPersistencePending,
	false,
);
console.log(
	"Native socket serialization preserves keyed storage, and legacy array storage cannot be edited before repair.",
);
if (process.argv.includes("--storage-only")) process.exit(0);

const outgoing = structuredClone(linkedSource._source.system);
delete outgoing.themes[firstThemeKey].value.themeTag.type;
const sourceBeforeRejectedWrite = structuredClone(linkedSource._source);
await assert.rejects(
	Actor._preUpdateOperation(
		[linkedSource],
		{
			updates: [{ _id: linkedSource.id, system: outgoing }],
			recursive: false,
			validate: false,
		},
		game.user,
	),
	/type/,
);
assert.deepEqual(linkedSource._source, sourceBeforeRejectedWrite);
const storyId = linkedSource._source.items.find(
	(item) => item.type === "story",
)._id;
await Actor._preUpdateOperation(
	[linkedSource],
	{
		updates: [
			{ _id: linkedSource.id, items: [{ _id: storyId, name: "Renamed" }] },
		],
		recursive: true,
	},
	game.user,
);
const outgoingItems = structuredClone(linkedSource._source.items);
delete Object.values(
	outgoingItems.find((item) => item.type === "story").system.powerTags,
)[0].value.type;
await assert.rejects(
	Actor._preUpdateOperation(
		[linkedSource],
		{
			updates: [{ _id: linkedSource.id, items: outgoingItems }],
			recursive: false,
			validate: false,
		},
		game.user,
	),
	/type/,
);
assert.deepEqual(linkedSource._source, sourceBeforeRejectedWrite);
assert.equal(
	Actor.fromSource(structuredClone(recoveredActor._source), { strict: true })
		.system.themes[0].themeTag.type,
	"themeTag",
);
console.log(
	"The final persistence check rejects an incomplete tag even when the caller disables validation.",
);

// Theme card forms must never overwrite structural tag IDs/types, even if an
// old or stale form submits empty hidden fields while the user renames a tag.
const cardSource = await readFile(
	new URL("scripts/apps/card-reader.js", systemRoot),
	"utf8",
);
const themeCardSource = cardSource.slice(
	cardSource.indexOf("export class ThemeCard"),
);
const cardMethod = (signature) => {
	const start = themeCardSource.indexOf(signature);
	assert.ok(start >= 0);
	return themeCardSource.slice(
		start,
		themeCardSource.indexOf("\n\t}", start) + 3,
	);
};
const { cloneCollection } = await system("scripts/data/keyed-collections.js");
const ActualThemeSubmission = new Function(
	"cloneCollection",
	`return class {
	constructor(actor) { this.actor = actor; this.themeIndex = 0; }
	get theme() { return this.actor.system.themes[0]; }
	render() {}
	${cardMethod("async _processSubmitData(")}
	${cardMethod("async #updateTheme(")}
};`,
)(cloneCollection);
const formActor = new Actor(structuredClone(linkedSource._source));
formActor.updateSource({ "flags.litm-rn.keyedCollectionsVersion": 1 });
game.actors.set(formActor.id, formActor);
const formTag = structuredClone(formActor.system.themes[0].themeTag.toObject());
foundry.applications.ux ??= {};
foundry.applications.ux.FormDataExtended = class {
	constructor() {
		this.object = {};
	}
};
const form = {
	elements: [
		{
			name: "system.themes.0.themeTag.name",
			value: "Renamed safely",
			type: "hidden",
		},
		{ name: "system.themes.0.themeTag.id", value: "", type: "hidden" },
		{ name: "system.themes.0.themeTag.type", value: "", type: "hidden" },
	],
};
await new ActualThemeSubmission(formActor)._processSubmitData(null, form, {});
assert.equal(formActor.system.themes[0].themeTag.name, "Renamed safely");
assert.equal(formActor.system.themes[0].themeTag.id, formTag.id);
assert.equal(formActor.system.themes[0].themeTag.type, formTag.type);
console.log(
	"Actual theme-card submission ignores stale hidden metadata and preserves tag identity and type.",
);

const damagedExport = JSON.parse(linkedExport);
delete damagedExport.system.themes[0].themeTag.name;
delete damagedExport.system.themes[0].themeTag.type;
await linkedDestination.importFromJSON(JSON.stringify(damagedExport));
assert.equal(linkedDestination.system.themes[0].themeTag.name, themeRote.name);
assert.equal(linkedDestination.system.themes[0].themeTag.type, "themeTag");
assert.equal(
	getLinkedRote(
		linkedDestination,
		linkedDestination.system.themes[0].themeTag.id,
	)?.id,
	themeRote._id,
);
console.log(
	"A damaged JSON export recovers its linked Rote name before ownership is transferred to the imported Actor.",
);
