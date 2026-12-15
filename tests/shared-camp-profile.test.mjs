import assert from "node:assert/strict";
import { test } from "node:test";

class TestApplication {
	async _prepareContext() {
		return {};
	}
	_onRender() {}
	render() {}
}

const clone = (value) => structuredClone(value);
const handlers = new Map();
let nextId = 0;
const settings = new Map();
const writes = [];
let confirmation = async () => true;
globalThis.foundry = {
	data: { fields: { TypedObjectField: class {} } },
	applications: {
		api: {
			ApplicationV2: TestApplication,
			DialogV2: { confirm: (...args) => confirmation(...args) },
			HandlebarsApplicationMixin: (base) => base,
		},
		ux: { TextEditor: { implementation: {} } },
	},
	utils: {
		deepClone: clone,
		randomID: () => `generated-${++nextId}`,
		fromUuid: async () => null,
		fromUuidSync: () => null,
		getProperty: (object, path) =>
			path.split(".").reduce((value, key) => value?.[key], object),
		setProperty: (object, path, value) => {
			const keys = path.split(".");
			const last = keys.pop();
			let target = object;
			for (const key of keys) target = target[key] ??= {};
			target[last] = value;
		},
	},
};
const hooks = new Map();
globalThis.Hooks = {
	on(key, fn) {
		hooks.set(key, fn);
	},
	once() {},
	callAll() {},
};
const gm = { id: "gm", isGM: true };
const player = {
	id: "player",
	isGM: false,
	character: {
		id: "hero-a",
		system: { fellowshipId: "group-a", fellowship: { id: "group-a" } },
	},
};
const users = [gm, player];
users.get = (id) => users.find((user) => user.id === id);
users.activeGM = gm;
globalThis.game = {
	ready: true,
	user: gm,
	users,
	i18n: { localize: (key) => key, format: (key) => key },
	actors: new Map(),
	settings: {
		get() {
			throw new Error("Migrated runtime must read shared storage");
		},
		set() {
			throw new Error("Migrated runtime must write shared storage");
		},
	},
	socket: { emit() {}, on() {} },
};

const { SharedStorage } = await import("../scripts/system/shared-storage.js");
SharedStorage.isMigrated = () => true;
SharedStorage.readSetting = (key) => clone(settings.get(key));
SharedStorage.updateSetting = async (key, next, before) => {
	writes.push({ key, next: clone(next), before: clone(before) });
};
const { Sockets } = await import("../scripts/system/sockets.js");
Sockets.on = (event, callback) => handlers.set(event, callback);
Sockets.dispatch = () => {};
const { CampDialog } = await import("../scripts/apps/camp-dialog.js");
const { StoryProfileSettings } = await import(
	"../scripts/apps/story-profile-settings.js"
);

function profileApp(action, id = "other", name = "Renamed") {
	const listeners = new Map();
	const button = {
		dataset: { profileId: id },
		addEventListener: (_event, callback) => listeners.set(action, callback),
	};
	const app = new StoryProfileSettings();
	app.element = {
		querySelector: (selector) =>
			selector === '[data-action="create-profile"]' ? null : { value: name },
		querySelectorAll: (selector) =>
			selector === `[data-action="${action}"]` ? [button] : [],
	};
	app._onRender({}, {});
	return {
		app,
		run: () =>
			listeners.get(action)({ preventDefault() {}, currentTarget: button }),
	};
}

function profiles() {
	return {
		version: 1,
		activeId: "main",
		profiles: [
			{
				id: "main",
				name: "Main",
				data: { tags: [{ id: "one", name: "One" }] },
			},
			{
				id: "other",
				name: "Other",
				data: { tags: [{ id: "two", name: "Two" }] },
			},
		],
	};
}

test("activating a migrated Story profile changes only its active pointer", async () => {
	settings.set("storyProfiles", profiles());
	writes.length = 0;
	await profileApp("activate-profile").run();
	assert.equal(writes.length, 1);
	assert.equal(writes[0].key, "storyProfiles");
	assert.equal(writes[0].next.activeId, "other");
	assert.deepEqual(writes[0].next.profiles, writes[0].before.profiles);
	await StoryProfileSettings.syncActiveProfile({ tags: [] });
	assert.equal(writes.length, 1);
});

test("renaming a Story profile keeps its contents outside the mutation", async () => {
	settings.set("storyProfiles", profiles());
	writes.length = 0;
	await profileApp("rename-profile").run();
	assert.equal(writes[0].next.profiles[1].name, "Renamed");
	assert.deepEqual(
		writes[0].next.profiles[1].data,
		writes[0].before.profiles[1].data,
	);
	assert.deepEqual(writes[0].next.profiles[0], writes[0].before.profiles[0]);
	const app = new StoryProfileSettings();
	assert.equal((await app._prepareContext({})).profiles[0].active, true);
});

test("a profile activated during delete confirmation cannot be deleted", async () => {
	settings.set("storyProfiles", profiles());
	writes.length = 0;
	confirmation = async () => {
		settings.get("storyProfiles").activeId = "other";
		return true;
	};
	await profileApp("delete-profile").run();
	assert.equal(writes.length, 0);
	confirmation = async () => true;
});

test("Camp save keeps the pre-operation baseline across an awaited actor update", async () => {
	const session = {
		id: "session-a",
		fellowshipId: "group-a",
		state: "active",
		phase: "activity",
		phaseIndex: 1,
		duration: "camp",
		heroes: {
			"hero-a": {
				activities: [
					{
						type: "reflect",
						themeId: "theme",
						submitted: false,
						pending: "review",
					},
				],
			},
			"hero-b": { quality: { relationshipName: "Before" } },
		},
	};
	settings.set("campSessions", {
		version: 1,
		active: { "group-a": session, "group-b": { id: "session-b" } },
	});
	game.actors.set("hero-a", {
		system: { themes: [{ id: "theme", name: "Theme", improve: 0 }] },
		async update() {
			// Another client edits an unrelated hero while reflection is saving.
			settings.get("campSessions").active["group-a"].heroes[
				"hero-b"
			].quality.relationshipName = "Remote";
		},
	});
	writes.length = 0;
	CampDialog.register();
	handlers.get("campMutation")({
		data: {
			fellowshipId: "group-a",
			mutation: {
				type: "acceptChoice",
				actorId: "hero-a",
				index: 0,
				phase: "activity",
				requestId: "review",
			},
		},
		senderId: "gm",
	});
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(writes.length, 1);
	const { before, next } = writes[0];
	assert.deepEqual(Object.keys(next.active), ["group-a"]);
	assert.deepEqual(Object.keys(before.active), ["group-a"]);
	assert.equal(
		before.active["group-a"].heroes["hero-a"].activities[0].submitted,
		false,
	);
	assert.equal(
		next.active["group-a"].heroes["hero-a"].activities[0].submitted,
		true,
	);
	assert.deepEqual(
		next.active["group-a"].heroes["hero-b"],
		before.active["group-a"].heroes["hero-b"],
	);
	assert.equal(
		settings.get("campSessions").active["group-a"].heroes["hero-b"].quality
			.relationshipName,
		"Remote",
	);
});

async function campMutation(mutation, senderId = "player") {
	CampDialog.register();
	writes.length = 0;
	handlers.get("campMutation")({
		data: { fellowshipId: "group-a", mutation },
		senderId,
	});
	await new Promise((resolve) => setImmediate(resolve));
	if (writes.length) settings.set("campSessions", writes[0].next);
	return settings.get("campSessions").active["group-a"].heroes["hero-a"]
		.activities[0];
}

function setupRest(choices) {
	const document = (system) => ({
		system,
		_source: { system: { backpackTags: {}, themes: {}, powerTags: {} } },
		async update(changes) {
			for (const [path, value] of Object.entries(changes))
				foundry.utils.setProperty(this, path, value);
		},
	});
	const tag = (id) => ({ id, name: id, isScratched: true });
	const actor = document({
		fellowshipId: "group-a",
		fellowship: { id: "group-a" },
		backpackTags: [tag("keep"), tag("restore"), tag("remove")],
		backpackArchive: [],
		themes: [
			{ id: "theme", themeTag: tag("title"), powerTags: [tag("power")] },
		],
	});
	actor.items = new Map([
		[
			"story",
			document({
				themeTag: tag("storyTitle"),
				powerTags: [tag("bonus")],
				weaknessTags: [tag("weak")],
			}),
		],
	]);
	actor.id = "hero-a";
	actor.effects = [];
	Object.assign(actor.items.get("story"), {
		type: "story",
		id: "story",
		name: "Journey",
	});
	game.actors.set("hero-a", actor);
	settings.set("campSessions", {
		version: 1,
		active: {
			"group-a": {
				id: "session-a",
				fellowshipId: "group-a",
				state: "active",
				phase: "activity",
				phaseIndex: 1,
				duration: "camp",
				campsite: { tags: [] },
				visitedPhases: ["setup", "activity-1"],
				heroes: {
					"hero-a": {
						activities: [
							{
								type: "rest",
								submitted: false,
								choices,
								themeId: "",
								result: null,
							},
						],
					},
				},
			},
		},
	});
	return actor;
}

const review = (requestId, type = "acceptChoice", phase = "activity") =>
	campMutation({ type, actorId: "hero-a", index: 0, phase, requestId }, "gm");

const confirmActivity = { type: "submitActivity", actorId: "hero-a", index: 0 };
const setActivity = (field, value, sender) =>
	campMutation(
		{
			type: "set",
			path: `heroes.hero-a.activities.0.${field}`,
			value,
		},
		sender,
	);

test("rest restores prepared tags by ID after reorder and archives a removed backpack tag", async () => {
	const restore = { action: "restore" };
	const actor = setupRest({
		"actor__c__system__d__backpackTags__d__0|restore": restore,
		"actor__c__system__d__backpackTags__d__1|remove": {
			action: "expire",
			archive: true,
		},
		"actor__c__system__d__themes__d__1__d__themeTag|title": restore,
		"actor__c__system__d__themes__d__1__d__powerTags__d__0|power": restore,
		"item__c__story__c__system__d__themeTag|storyTitle": restore,
		"item__c__story__c__system__d__powerTags__d__0|bonus": restore,
		"item__c__story__c__system__d__weaknessTags__d__0|weak": restore,
	});
	const pending = await campMutation(confirmActivity);
	assert.equal(pending.submitted, false);
	assert.equal(actor.system.backpackTags.length, 3);
	assert.equal((await review(pending.pending)).submitted, true);
	assert.deepEqual(
		actor.system.backpackTags.map((t) => [t.id, t.isScratched]),
		[
			["keep", true],
			["restore", false],
		],
	);
	assert.equal(actor.system.backpackArchive[0].name, "remove");
	const theme = actor.system.themes[0];
	const story = actor.items.get("story").system;
	for (const tag of [
		theme.themeTag,
		theme.powerTags[0],
		story.themeTag,
		story.powerTags[0],
		story.weaknessTags[0],
	])
		assert.equal(tag.isScratched, false);
});

test("GM and player can revisit choices, late results cannot confirm a different activity", async () => {
	const choices = {
		"actor__c__system__d__backpackTags__d__0|keep": { action: "expire" },
	};
	const actor = setupRest(choices);
	await setActivity("type", "rest", "gm");
	await setActivity("type", "reflect");
	await setActivity("themeId", "theme");
	await setActivity("type", "camp-action");
	await setActivity("type", "rest", "gm");
	const result = { method: "roll", power: 2 };
	const rest = await setActivity("result", result);
	assert.deepEqual(rest.choices, choices);
	assert.equal(rest.submitted, false);
	assert.equal((await setActivity("type", "camp-action")).result, null);
	assert.equal((await setActivity("type", "reflect")).themeId, "theme");
	assert.equal(
		(await campMutation({ ...confirmActivity, expectedType: "rest" }))
			.submitted,
		false,
	);
	const first = await campMutation(confirmActivity);
	assert.ok(first.pending);
	assert.equal(actor.system.themes[0].improve, undefined);
	assert.equal((await setActivity("type", "rest", "gm")).type, "reflect");
	assert.equal((await review(first.pending, "returnChoice")).themeId, "theme");
	const second = await campMutation(confirmActivity);
	assert.notEqual(first.pending, second.pending);
	assert.equal((await review(first.pending)).submitted, false);
	assert.equal((await review(second.pending)).submitted, true);
	assert.equal((await review(second.pending, "returnChoice")).submitted, true);
	await review(second.pending);
	assert.equal(actor.system.themes[0].improve, 1);
	assert.equal(actor.system.backpackTags.length, 3);
});

test("Fellowship tag is restored on acceptance only, returning a conflicting request", async () => {
	setupRest({});
	const session = settings.get("campSessions").active["group-a"];
	session.phase = "quality";
	const choice = { type: "tag", tagId: "tag", submitted: false };
	session.heroes["hero-a"].actorId = "hero-a";
	session.heroes["hero-a"].quality = choice;
	session.heroes["hero-b"] = {
		actorId: "hero-b",
		quality: { ...choice, pending: "other" },
	};
	const tag = { id: "tag", name: "Together", isScratched: true };
	const item = {
		system: { powerTags: [tag] },
		async update(data) {
			assert.equal(tag.isScratched, true);
			this.system.powerTags = data["system.powerTags"];
		},
	};
	game.items = new Map([["group-a", item]]);
	const heroes = () => settings.get("campSessions").active["group-a"].heroes;
	await campMutation({ type: "submitQuality", actorId: "hero-a" });
	const pending = heroes()["hero-a"].quality.pending;
	assert.ok(pending);
	assert.equal(item.system.powerTags[0].isScratched, true);
	await review(pending, "acceptChoice", "quality");
	assert.equal(item.system.powerTags[0].isScratched, false);
	assert.equal(heroes()["hero-a"].quality.submitted, true);
	assert.equal(heroes()["hero-b"].quality.pending, "");
	assert.equal(heroes()["hero-b"].quality.tagId, "");
	assert.equal(heroes()["hero-b"].quality.conflict, true);
});

test("camp rolls require approval and a current unused slot, including without dice", async () => {
	setupRest({});
	const actorId = "hero-a";
	const camp = CampDialog.rollContext(actorId);
	const claim = {
		...camp,
		type: "claimRoll",
		actorId,
		power: 3,
		token: "first",
	};
	assert.equal((await campMutation(claim)).rollToken, undefined);
	CampDialog.approveRoll({ camp, actorId, power: 3 });
	assert.equal(
		(await campMutation({ ...claim, phaseIndex: 2 })).rollToken,
		undefined,
	);
	assert.equal(
		(await campMutation({ ...claim, power: 4 })).rollToken,
		undefined,
	);
	assert.equal((await campMutation(claim)).rollToken, "first");
	assert.equal(CampDialog.rollContext(actorId), null);
	assert.equal(
		(await campMutation({ ...claim, token: "other" }, "gm")).rollToken,
		"first",
	);
	const finish = {
		...claim,
		type: "finishRoll",
		result: { method: "spend", effects: 2 },
	};
	assert.equal((await campMutation(finish)).submitted, false);
	const done = await campMutation(finish, "gm");
	assert.equal(done.submitted, true);
	assert.equal(done.order, 1);
	assert.equal((await campMutation(claim, "gm")).rollToken, "");
	assert.equal(CampDialog.rollContext(actorId), null);
	const session = settings.get("campSessions").active["group-a"];
	session.heroes[actorId].activities.push({ submitted: false });
	session.phaseIndex = 2;
	assert.equal(CampDialog.rollContext(actorId).phaseIndex, 2);
	assert.equal((await campMutation(claim, "gm")).order, 1);
	session.phase = "quality";
	assert.equal(CampDialog.rollContext(actorId), null);
});

test("the shared roll window needs Camp approval and consumes the turn only once", async (t) => {
	const { LitmRollDialog } = await import("../scripts/apps/roll-dialog.js");
	setupRest({});
	const actorId = "hero-a";
	const camp = CampDialog.rollContext(actorId);
	t.mock.method(game.settings, "get", () => false);
	game.litm = { CampDialog };
	game.messages = [];
	game.user = player;
	const dialog = new LitmRollDialog(actorId, { speaker: {} });
	const send = () =>
		dialog._processSubmitData({}, null, {
			object: { actorId, shouldRoll: true },
		});
	const roll = t.mock.method(LitmRollDialog, "roll", async ({ campAction }) => {
		const message = {
			id: "sent",
			rolls: [{ total: 9, options: { totalPower: 1 }, power: 3 }],
			flags: { "litm-rn": { campAction: { ...campAction, method: "roll" } } },
		};
		game.messages.push(message);
		return message;
	});
	t.mock.method(Sockets, "dispatch", (event, data) => {
		if (event === "campClaim") {
			setImmediate(() =>
				handlers.get("campPermit")({
					data: { token: data.token, ok: true },
					senderId: "gm",
				}),
			);
		}
	});
	try {
		assert.ok(dialog.selectCamp());
		await send();
		assert.equal(roll.mock.callCount(), 0);
		dialog.receiveUpdate({
			actorId,
			camp,
			rollApproval: { state: "approved", power: dialog.totalPower },
		});
		await Promise.all([send(), send()]);
		assert.equal(roll.mock.callCount(), 1);
		const message = game.messages[0];
		const { token, power } = message.flags["litm-rn"].campAction;
		game.user = gm;
		CampDialog.approveRoll({ camp, actorId, power });
		await campMutation({ ...camp, actorId, type: "claimRoll", token, power });
		writes.length = 0;
		await hooks.get("createChatMessage")(message);
		assert.equal(writes.length, 1);
		settings.set("campSessions", writes[0].next);
		await hooks.get("createChatMessage")(message);
		assert.equal(writes.length, 1);
		const choice =
			CampDialog.getSession("group-a").heroes[actorId].activities[0];
		assert.equal(choice.result.total, 9);
		assert.equal(choice.result.power, 1);
		assert.equal(choice.result.spendPower, 3);
		assert.equal(choice.submitted, true);
		assert.equal(dialog.selectCamp(), false);
	} finally {
		game.user = gm;
	}
});

test("accepted Rest retains the original statuses, backpack and Story Theme rows", async () => {
	const actor = setupRest({
		effect__c__fatigue: {
			action: "expire",
			name: "Fatigue",
			type: "status",
			resourceGroup: "statuses",
		},
		"actor__c__system__d__backpackTags__d__1|restore": { action: "restore" },
		"actor__c__system__d__backpackTags__d__2|remove": { action: "expire" },
		"item__c__story__c__system__d__powerTags__d__0|bonus": {
			action: "restore",
		},
	});
	actor.system.backpackTags[2].isScratched = false;
	actor.effects = [
		{
			id: "fatigue",
			name: "Fatigue",
			flags: { "litm-rn": { type: "status", value: 2 } },
		},
	];
	actor.effects.get = (id) => actor.effects.find((effect) => effect.id === id);
	actor.deleteEmbeddedDocuments = async () => {
		actor.effects = [];
	};
	game.items = new Map();
	const app = new CampDialog("group-a", {
		actorId: actor.id,
		tab: "activity-1",
	});
	const pending = await campMutation(confirmActivity);
	const preview = (await app._prepareContext({})).resources;
	await review(pending.pending);
	assert.equal(actor.effects.length, 0);
	assert.equal(actor.system.backpackTags.length, 2);
	assert.equal(actor.items.get("story").system.powerTags[0].isScratched, false);
	const { resources } = await app._prepareContext({});
	const rows = ({ statuses, expirable, scratched, storyThemes }) =>
		[
			...statuses,
			...expirable,
			...scratched,
			...storyThemes.flatMap((theme) => theme.tags),
		].map(({ name, key, rest, statusDisplay }) => [
			name,
			key,
			rest.action,
			rest.decrease,
			rest.archive,
			statusDisplay?.values,
		]);
	assert.deepEqual(rows(resources), rows(preview));
	assert.deepEqual(
		resources.scratched.filter((row) => row.isPowerTag).map((row) => row.name),
		["title", "power"],
	);
	assert.deepEqual(
		resources.storyThemes[0].tags
			.filter((row) => row.isPowerTag)
			.map((row) => row.name),
		["storyTitle", "bonus"],
	);
	assert.equal(resources.statuses[0].isPowerTag, false);
	assert.equal(resources.expirable[0].isPowerTag, false);
	assert.equal(resources.statuses[0].statusDisplay.name, "Fatigue");
	assert.equal(resources.statuses[0].statusDisplay.values[1], 2);
	assert.equal(resources.statuses[0].rest.action, "expire");
	assert.equal(resources.expirable[0].rest.action, "expire");
	assert.equal(resources.scratched[1].rest.action, "restore");
	assert.equal(
		resources.storyThemes[0].tags.find((tag) => tag.name === "bonus").rest
			.action,
		"restore",
	);
});

test("legacy Camp actions distinguish available Power, including zero and no-roll results", async () => {
	const actor = setupRest({});
	game.items = new Map();
	const app = new CampDialog("group-a", {
		actorId: actor.id,
		tab: "activity-1",
	});
	const activity =
		settings.get("campSessions").active["group-a"].heroes[actor.id]
			.activities[0];
	activity.type = "camp-action";
	activity.result = { method: "spend", power: 2, effects: 1 };
	assert.equal(
		(await app._prepareContext({})).campPowerSummary,
		"Litm.ui.total-power 2",
	);
	activity.result = { method: "spend", power: 1, spendPower: 1 };
	assert.equal(
		(await app._prepareContext({})).campPowerSummary,
		"Litm.ui.total-power 1",
	);
	activity.result = { method: "roll", power: 1, spendPower: 0 };
	assert.equal(
		(await app._prepareContext({})).campPowerSummary,
		"Litm.camp.roll-power 1 · Litm.ui.spend-power 0",
	);
});

test("group requests use live hero selections and cancellation preserves them", async (t) => {
	const { LitmRollDialog } = await import("../scripts/apps/roll-dialog.js");
	setupRest({});
	const hero = game.actors.get("hero-a");
	Object.assign(hero, {
		type: "character",
		documentName: "Actor",
		isOwner: true,
	});
	let request = null;
	const fellowship = {
		id: "group-a",
		type: "fellowship",
		system: { members: [{ actorId: hero.id }] },
		getFlag: () => request,
		async unsetFlag() {
			request = null;
		},
	};
	hero.system.fellowship = fellowship;
	game.items = new Map([[fellowship.id, fellowship]]);
	game.messages = [];
	game.user = gm;
	const tags = new Map([["power", "positive"]]);
	game.litm = {
		rollSelection: new Map([[hero.id, new Map([[hero.id, tags]])]]),
	};
	t.mock.method(game.settings, "get", () => false);
	const dispatch = t.mock.method(Sockets, "dispatch", () => {});
	t.mock.method(LitmRollDialog, "roll", async (data) => data);
	const dialog = new LitmRollDialog(hero.id, { speaker: {} });
	dialog._currentTab = "group";
	const send = () =>
		dialog._processSubmitData({}, null, {
			object: { actorId: hero.id, shouldRoll: true },
		});
	assert.deepEqual((await send()).tags, []);
	request = { id: "first" };
	assert.deepEqual(
		(await send()).tags.map((tag) => tag.id),
		["power"],
	);
	dialog._currentTab = "quick";
	tags.set("title", "positive");
	dialog._currentTab = "group";
	assert.equal((await send()).tags.length, 2);
	game.user = player;
	await LitmRollDialog.cancelGroupRequest(fellowship.id, "first");
	assert.equal(request.id, "first");
	game.user = gm;
	await LitmRollDialog.cancelGroupRequest(fellowship.id, "old");
	assert.equal(request.id, "first");
	await LitmRollDialog.cancelGroupRequest(fellowship.id, "first");
	assert.equal(request, null);
	assert.equal(dispatch.mock.calls.at(-1).arguments[0], "cancelGroupRoll");
	assert.deepEqual((await send()).tags, []);
	assert.equal(game.litm.rollSelection.get(hero.id).get(hero.id).size, 2);
	game.user = player;
	assert.equal(await send(), undefined);
	request = { id: "second" };
	assert.equal(LitmRollDialog.finishGroupRoll(fellowship.id, "first"), false);
	assert.equal((await send()).groupRequestId, "second");
	game.messages.push({ rolls: [{ options: { groupRequestId: "second" } }] });
	assert.equal(await send(), undefined);
});
