import assert from "node:assert/strict";
import { test } from "node:test";
import {
	burnSelection,
	changeGroupTag,
	clearCommonSelection,
	commonRevision,
	commonSelection,
	commonState,
	flipDirection,
	initialDirection,
	personalRollTag,
	registerCommonRollSettings,
	setCommonState,
	toggleRollTag,
} from "../scripts/system/common-roll.js";

const values = new Map();
const callbacks = new Map();
const hooks = new Map();
let sequence = 0;
globalThis.Hooks = {
	on: (key, fn) => hooks.set(key, fn),
	once() {},
};
globalThis.foundry = {
	abstract: { DataModel: class {} },
	data: { fields: { TypedObjectField: class {} } },
	applications: {
		api: {
			ApplicationV2: class {
				async _prepareContext() {
					return {};
				}
				_onRender() {}
				render() {}
			},
			HandlebarsApplicationMixin: (base) => base,
		},
		ux: { TextEditor: { implementation: {} } },
	},
	utils: { randomID: () => String(++sequence), fromUuidSync: () => null },
};
const gm = { role: 4, isGM: true, id: "gm" };
globalThis.game = {
	user: gm,
	users: { activeGM: gm },
	i18n: { localize: (key) => key },
	messages: [],
	settings: {
		register: (_, key, options) => {
			values.set(key, options.default);
			callbacks.set(key, options.onChange);
		},
		get: (_, key) => values.get(key),
		set: async (_, key, value) => {
			values.set(key, value);
			callbacks.get(key)?.(value);
		},
	},
	keyboard: { downKeys: new Set() },
	keybindings: { get: () => [{ key: "ShiftLeft" }, { key: "ShiftRight" }] },
};
registerCommonRollSettings();

test("GM selections are always shared and respect fixed directions", async () => {
	assert.equal(values.has("commonRollEnabled"), false);
	const select = (tagType) =>
		toggleRollTag({ ref: "story", tagId: "x", tagType });
	await select("weaknessStoryTag");
	assert.equal(commonState("story", "x"), "negative");
	await select("weaknessStoryTag");
	assert.equal(commonSelection().size, 0);
	await select("powerCrispy");
	assert.equal(commonState("story", "x"), "positive");
	await select("powerCrispy");
	await select("tag");
	assert.equal(commonState("story", "x"), "negative");
	await select("tag");
	await select("might");
	assert.equal(commonState("story", "x"), "negative");
	await select("might");
});

test("players can select and deselect public tags from each source", async (t) => {
	const actor = { id: "hero" };
	const selected = new Map();
	const current = game.litm;
	t.after(() => {
		game.user = gm;
		game.litm = current;
	});
	game.user = { character: actor, isGM: false };
	game.litm = {
		isTagSelectedForActor: (owner, ref, id) =>
			selected.has([owner, ref, id].join(":")),
		addTagToRoll: (owner, ref, id, state) =>
			selected.set([owner, ref, id].join(":"), state),
		removeTagFromRoll: (owner, ref, id) =>
			selected.delete([owner, ref, id].join(":")),
	};
	const other = { id: "other", uuid: "Actor.other" };
	for (const ref of [other.uuid, "story-theme-Actor.other.Item.pack"]) {
		const click = () =>
			toggleRollTag({
				rollActor: other,
				ref,
				tagType: "powerTag",
				tagId: "personal",
			});
		await click();
		assert.equal(selected.get(`other:${ref}:personal`), "positive");
		await click();
		assert.equal(selected.size, 0);
	}
	for (const ref of [
		"Actor.challenge",
		"Actor.journey",
		"Actor.hero",
		"story",
		"scene:here",
		"story-theme-item",
		"fellowship",
	]) {
		for (const tagType of [
			"tag",
			"might",
			"status",
			"powerTag",
			"weaknessTag",
		]) {
			const click = () => toggleRollTag({ ref, tagType, tagId: "entry" });
			await click();
			assert.equal(
				selected.get(`hero:${ref}:entry`),
				tagType === "weaknessTag" ? "negative" : "positive",
			);
			await click();
			assert.equal(selected.size, 0);
		}
	}
});

test("shared selection replaces conflicting drafts and counts once in group rolls", async (t) => {
	const { LitmRollDialog } = await import("../scripts/apps/roll-dialog.js");
	const fellowship = {
		id: "party",
		type: "fellowship",
		getFlag: () => ({ id: "request" }),
		system: {
			members: [{ actorId: "a" }, { actorId: "b" }],
			allTags: [{ id: "bond", type: "powerCrispy", name: "Bond" }],
		},
	};
	game.items = new Map([["party", fellowship]]);
	game.actors = new Map(
		["a", "b"].map((id) => [
			id,
			{
				id,
				type: "character",
				isOwner: true,
				system: { fellowshipId: "party", fellowship },
			},
		]),
	);
	game.actors.set("fog", {
		id: "fog",
		documentName: "Actor",
		system: {
			storyTags: [{ id: "mist", name: "Mist", type: "tag" }],
		},
	});
	const personal = new Map([["mist", "burned"]]);
	game.litm = {
		rollSelection: new Map([
			["a", new Map([["fog", personal]])],
			["b", new Map([["fog", new Map([["mist", "positive"]])]])],
		]),
		gmRollSelection: new Map(),
	};
	t.mock.method(LitmRollDialog, "roll", async (data) => data);
	const dialog = new LitmRollDialog("a", { speaker: {} });
	const send = () =>
		dialog._processSubmitData({}, null, { object: { shouldRoll: true } });
	await setCommonState("fog", "mist", "negative");
	const previous = commonRevision();
	game.user = { isGM: false, id: "player" };

	assert.equal(dialog.basePower, -1);
	const resultTags = (await send()).tags;
	assert.equal(resultTags.length, 1);
	assert.equal(resultTags[0]._canRemove, true);
	assert.equal(personal.has("mist"), false);
	game.user = gm;
	await setCommonState("fellowship", "bond", "positive");
	await clearCommonSelection(previous);
	assert.equal(commonSelection().size, 2);
	dialog._currentTab = "group";
	const result = await send();
	assert.equal(result.tags.length, 2);
	assert.equal(
		result.participants.find((p) => p.isFellowship).tags[0].id,
		"bond",
	);
	assert.equal(result.participants.find((p) => p.isGM).tags[0].id, "mist");
	assert.equal(dialog.basePower, 0);
	await clearCommonSelection(commonRevision());
	game.litm.gmRollSelection.set(
		"party",
		new Map([["fellowship", new Map([["bond", "positive"]])]]),
	);
	const targeted = await send();
	assert.equal(
		targeted.participants.find((p) => p.isFellowship).tags[0].id,
		"bond",
	);
	assert.equal(
		targeted.participants.some((p) => p.isGM),
		false,
	);
	dialog._currentTab = "quick";
	assert.equal(dialog.basePower, 0);
	assert.equal(new LitmRollDialog("b", { speaker: {} }).basePower, 0);
});

test("offline completion expires the matching revision and preserves the next draft", async () => {
	game.user = gm;
	await setCommonState("story", "fog", "negative");
	const message = {
		rolls: [{ options: { commonRevision: commonRevision() } }],
	};
	game.users.activeGM = null;
	game.messages.push(message);
	hooks.get("createChatMessage")(message);
	assert.equal(commonSelection().size, 0);
	game.users.activeGM = gm;
	await setCommonState("story", "fog", "positive");
	await clearCommonSelection(message.rolls[0].options.commonRevision);
	assert.equal(commonState("story", "fog"), "positive");
	await clearCommonSelection();
});

test("approval follows the active roll, not catalog navigation or disabled copies", async (t) => {
	const { LitmRollDialog } = await import("../scripts/apps/roll-dialog.js");
	const { Sockets } = await import("../scripts/system/sockets.js");
	const dispatched = t.mock.method(Sockets, "dispatch", () => {});
	const rolls = t.mock.method(LitmRollDialog, "roll", async () => true);
	const selected = new Map([
		["one", "positive"],
		["two", ""],
	]);
	const hero = {
		id: "review",
		documentName: "Actor",
		isOwner: true,
		system: {
			storyTags: ["one", "two"].map((id) => ({ id, type: "tag", name: id })),
		},
	};
	game.actors = new Map([[hero.id, hero]]);
	game.items = { find: () => undefined, get: () => undefined };
	game.litm = {
		rollSelection: new Map([[hero.id, new Map([[hero.id, selected]])]]),
	};
	values.set("block_rolls_until_moderated", true);
	const dialog = new LitmRollDialog(hero.id, { speaker: {} });
	const button = (dataset) => ({
		dataset,
		addEventListener(event, fn) {
			if (event === "click") this.click = () => fn({ currentTarget: this });
		},
	});
	const quick = button({ tab: "quick" });
	const detailed = button({ tab: "detailed" });
	const reaction = button({ tab: "detailed", subtab: "reaction" });
	const story = button({ sourceTab: "story" });
	const approve = button({});
	dialog.form = {
		addEventListener() {},
		querySelector: (key) =>
			key === "[data-click='moderate-roll']" ? approve : null,
		querySelectorAll: (key) =>
			({
				"[data-tab]:not([data-subtab])": [quick, detailed],
				"[data-subtab]": [reaction],
				"[data-source-tab]": [story],
			})[key] ?? [],
	};
	dialog._onRender({}, {});
	const review = () => {
		game.user = gm;
		approve.click();
		game.user = { id: "player", isGM: false };
	};
	const submit = () =>
		dialog._processSubmitData({}, null, { object: { shouldRoll: true } });
	review();
	quick.click();
	story.click();
	selected.delete("two");
	await submit();
	assert.equal(rolls.mock.callCount(), 1);
	selected.clear();
	selected.set("two", "positive");
	await submit();
	assert.equal(rolls.mock.callCount(), 1);
	assert.equal(dispatched.mock.calls.at(-1).arguments[0], "clearRollApproval");
	review();
	detailed.click();
	quick.click();
	assert.equal(dialog._rollApproval.state, "draft");
	detailed.click();
	review();
	reaction.click();
	assert.equal(dialog._rollApproval.state, "draft");
	review();
	reaction.click();
	assert.equal(dialog._rollApproval.state, "approved");
	globalThis.CONFIG = {
		ChatMessage: { documentClass: { getSpeaker: () => ({}) } },
	};
	game.actors.set("other", { ...hero, id: "other" });
	game.user = gm;
	dialog.switchTab("other");
	quick.click();
	dialog.switchTab(hero.id);
	assert.equal(dialog._rollApproval.state, "approved");
	assert.equal(dialog.type, "reaction");
	quick.click();
	assert.equal(dialog._rollApproval.state, "draft");
	await setCommonState(hero.id, "two", "negative");
	review();
	selected.set("two", "burned");
	await submit();
	assert.equal(rolls.mock.callCount(), 2);
	game.user = gm;
	await setCommonState(hero.id, "two", "positive");
	game.user = { id: "player", isGM: false };
	await submit();
	assert.equal(rolls.mock.callCount(), 2);
	assert.equal(dialog._rollApproval.state, "draft");
	game.user = gm;
	await clearCommonSelection();
});

test("players can edit GM choices while direction changes only affect future selections", async () => {
	assert.equal(values.has("rollEditRole"), false);
	game.user = gm;
	await setCommonState("story", "rain", "negative");
	const rev = commonRevision();
	const player = { role: 1, isGM: false, id: "p" };
	game.user = player;
	assert.equal(initialDirection("story", "rain", "status"), "positive");
	assert.equal(flipDirection("story", "rain", "status"), "negative");
	assert.equal(flipDirection("story", "rain", "status"), "positive");
	assert.equal(commonState("story", "rain"), "negative");
	assert.equal(commonRevision(), rev);
	assert.equal(flipDirection("story", "rain", "powerTag"), undefined);
	assert.equal(initialDirection("story", "rain", "weaknessTag"), "negative");
	let request;
	game.litm.requestCommonChange = (data) => {
		request = data;
	};
	await burnSelection("hero", "story", "rain");
	assert.equal(request.state, "burned");
	game.user = gm;
	await setCommonState("story", "rain", request.state, player, rev);
	assert.equal(commonState("story", "rain"), "burned");
	await setCommonState("story", "rain", null, player, commonRevision());
	assert.equal(commonSelection().size, 0);
});
test("relayed edits respect fixed signs and single-use restrictions", async () => {
	const player = { role: 1 };
	for (const [tagType, state, forbidden] of [
		["powerTag", "positive", "negative"],
		["weaknessStoryTag", "negative", "positive"],
		["powerCrispy", "positive", "burned"],
		["status", "negative", "burned"],
	]) {
		await setCommonState("story", "x", state, gm, null, { tagType });

		await setCommonState("story", "x", forbidden, player, commonRevision());
		assert.equal(commonState("story", "x"), state);
		await setCommonState("story", "x", null);
	}
});

test("selected sections follow the tag source relative to the active hero", async () => {
	const { LitmRollDialog } = await import("../scripts/apps/roll-dialog.js");
	globalThis.CONFIG = { litm: {} };
	globalThis.canvas = { scene: null };
	const party = {
		id: "party",
		type: "fellowship",
		system: {
			members: [{ actorId: "a" }, { actorId: "b" }],
			allTags: [{ id: "bond", type: "powerCrispy", name: "Bond" }],
		},
		getFlag: () => null,
	};
	game.items = new Map([["party", party]]);
	game.actors = new Map(
		["a", "b", "fog"].map((id) => [
			id,
			{
				id,
				uuid: id,
				documentName: "Actor",
				type: "character",
				items: [],
				isOwner: true,
				system: {
					themes: [],
					fellowshipId: "party",
					fellowship: party,
					storyTags: [{ id, name: id, type: "tag" }],
				},
			},
		]),
	);
	game.litm = {
		rollSelection: new Map([
			[
				"a",
				new Map([
					["a", new Map([["a", "positive"]])],
					["fog", new Map([["fog", "negative"]])],
				]),
			],
		]),
		gmRollSelection: new Map(),
	};
	game.user = gm;
	await setCommonState("b", "b", "negative");
	await setCommonState("fellowship", "bond", "positive");
	const dialog = new LitmRollDialog("a", { speaker: {} });
	const context = await dialog._prepareContext({});
	assert.deepEqual(
		context.personalSelectedTags.map((t) => t.id),
		["a"],
	);
	assert.deepEqual(
		context.fellowshipTags.map((t) => t.id),
		["b", "bond"],
	);
	assert.deepEqual(
		context.historyTags.map((t) => t.id),
		["fog"],
	);
	assert.equal(context.fellowshipTags[0]._gmSelected, true);
	assert.equal(context.personalSelectedTags[0]._gmSelected, false);
	const other = await new LitmRollDialog("b", { speaker: {} })._prepareContext(
		{},
	);
	assert.deepEqual(
		other.personalSelectedTags.map((t) => t.id),
		["b"],
	);
	assert.deepEqual(
		other.fellowshipTags.map((t) => t.id),
		["bond"],
	);
	await clearCommonSelection();
});

test("a hero's leaf is shared even in their own HUD or roll and never reappears", async (t) => {
	const actor = {
		id: "hero",
		uuid: "Actor.hero",
		type: "character",
		system: { storyTags: [{ id: "leaf" }], statuses: [{ id: "wound" }] },
		effects: new Map([
			["power", { flags: { "litm-rn": { type: "tag", ownerType: "theme" } } }],
		]),
	};
	const ref = actor.uuid;
	const mine = new Map([
		["leaf", "positive"],
		["power", "positive"],
	]);
	const other = new Map([["leaf", "burned"]]);
	game.actors = new Map([[actor.id, actor]]);
	game.litm = {
		rollSelection: new Map([
			[actor.id, new Map([[ref, mine]])],
			["b", new Map([[ref, other]])],
		]),
		isTagSelectedForActor: (_, source, id) => mine.has(id),
		removeTagFromRoll: (_, source, id) => mine.delete(id),
	};
	game.user = gm;
	assert.equal(personalRollTag(actor, ref, "power"), true);
	assert.equal(personalRollTag(actor, ref, "wound"), false);
	assert.equal(personalRollTag(actor, "fellowship", "bond"), false);

	const click = (owner, tagId = "leaf") =>
		toggleRollTag({ actor: owner, ref, tagId, tagType: "tag" });
	await click(actor);
	assert.equal(commonState(ref, "leaf"), "negative");
	assert.equal(mine.has("leaf"), false);
	assert.equal(other.has("leaf"), false);
	await click(null);
	assert.equal(commonState(ref, "leaf"), undefined);
	assert.deepEqual([...mine], [["power", "positive"]]);
	await click(null);
	await click(actor);
	assert.equal(commonState(ref, "leaf"), undefined);
	assert.equal(mine.has("leaf"), false);
	await click(actor, "power");
	assert.equal(mine.size, 0);
});

test("a common choice replaces only matching group entries without restoring them", async () => {
	game.user = gm;
	const story = new Map([
		["fog", "positive"],
		["sun", "positive"],
	]);
	const scene = new Map([["fog", "negative"]]);
	game.litm = {
		rollSelection: new Map(),
		gmRollSelection: new Map([
			[
				"party",
				new Map([
					["story", story],
					["scene:here", scene],
				]),
			],
		]),
	};
	await toggleRollTag({ ref: "story", tagId: "fog", tagType: "tag" });
	assert.equal(commonState("story", "fog"), "negative");
	assert.equal(story.has("fog"), false);
	await toggleRollTag({ ref: "story", tagId: "fog", tagType: "tag" });
	assert.equal(commonState("story", "fog"), undefined);
	assert.deepEqual([...story], [["sun", "positive"]]);
	assert.equal(scene.get("fog"), "negative");
});

test("a pending render and delayed selection sync cannot cancel a newer approval", async (t) => {
	const { LitmRollDialog } = await import("../scripts/apps/roll-dialog.js");
	const { Sockets } = await import("../scripts/system/sockets.js");
	const messages = t.mock.method(Sockets, "dispatch", () => {});
	const rolls = t.mock.method(LitmRollDialog, "roll", async () => true);
	const id = "sync-review";
	const hero = {
		id,
		uuid: id,
		documentName: "Actor",
		type: "character",
		items: [],
		isOwner: true,
		system: {
			themes: [],
			storyTags: [{ id: "leaf", name: "Leaf", type: "tag" }],
		},
	};
	game.actors = new Map([[id, hero]]);
	game.items = { get: () => undefined, find: () => undefined };
	const tags = new Map([["leaf", "positive"]]);
	game.litm = {
		rollSelection: new Map([[id, new Map([[id, tags]])]]),
		gmRollSelection: new Map(),
	};
	values.set("block_rolls_until_moderated", true);
	game.user = gm;
	const dialog = new LitmRollDialog(id, { speaker: {} });
	let approve;
	dialog.form = {
		addEventListener() {},
		querySelectorAll: () => [],
		querySelector: (key) =>
			key === "[data-click='moderate-roll']"
				? {
						addEventListener(_, fn) {
							approve = fn;
						},
					}
				: null,
	};
	dialog._onRender({}, {});
	const rendering = dialog._prepareContext({});
	await Promise.resolve();
	await Promise.resolve();
	tags.set("leaf", "negative");
	approve();
	const data = messages.mock.calls.at(-1).arguments[1];
	await rendering;
	assert.equal(dialog._rollApproval.state, "approved");
	assert.ok(data.reviewId);
	await dialog.receiveUpdate({
		actorId: id,
		clearedReviewId: "older",
		rollApproval: { state: "draft" },
	});
	assert.equal(dialog._rollApproval.state, "approved");
	assert.equal((await dialog._prepareContext({})).rollApproved, true);
	const player = new LitmRollDialog(id, { speaker: {} });
	game.user = { id: "player", role: 1, isGM: false };
	tags.set("leaf", "positive");
	await player.receiveUpdate({
		...data,
		rollApproval: {
			state: "approved",
			signature: data.signature,
			power: data.power,
		},
	});
	assert.equal((await player._prepareContext({})).rollBlocked, true);
	assert.equal(messages.mock.callCount(), 1);
	tags.set("leaf", "negative");
	assert.equal((await player._prepareContext({})).rollApproved, true);
	tags.set("leaf", "positive");
	assert.equal((await player._prepareContext({})).rollBlocked, true);
	assert.equal(messages.mock.calls.at(-1).arguments[0], "clearRollApproval");
	await player._processSubmitData({}, null, { object: { shouldRoll: true } });
	assert.equal(rolls.mock.callCount(), 0);
	game.user = gm;
});

test("individual approval with common tags and a group request use independent reviews", async (t) => {
	const { LitmRollDialog } = await import("../scripts/apps/roll-dialog.js");
	const { Sockets } = await import("../scripts/system/sockets.js");
	const sent = t.mock.method(Sockets, "dispatch", () => {});
	const roll = t.mock.method(LitmRollDialog, "roll", async (data) => data);
	const id = "solo";
	const ref = "Actor.solo";
	let request = null;
	const party = {
		id: "party-live",
		type: "fellowship",
		system: { members: [{ actorId: id }], allTags: [] },
		getFlag: () => request,
		async setFlag(_, key, value) {
			request = structuredClone(value);
		},
	};
	const hero = {
		id,
		uuid: ref,
		documentName: "Actor",
		type: "character",
		isOwner: true,
		items: [],
		system: {
			themes: [],
			fellowship: party,
			fellowshipId: party.id,
			storyTags: [
				{ id: "hero", name: "Hero", type: "tag" },
				{ id: "leaf", name: "Wind", type: "tag" },
			],
		},
	};
	globalThis.CONFIG = { litm: {} };
	globalThis.canvas = { scene: null };
	game.user = gm;
	game.messages = [];
	game.items = new Map([[party.id, party]]);
	game.actors = new Map([
		[id, hero],
		[ref, hero],
	]);
	const personal = new Map([["hero", "positive"]]);
	game.litm = {
		rollSelection: new Map([[id, new Map([[ref, personal]])]]),
		gmRollSelection: new Map(),
	};
	values.set("block_rolls_until_moderated", true);
	const narrator = new LitmRollDialog(id, { speaker: {} });
	const player = new LitmRollDialog(id, { speaker: {} });
	const user = { role: 1, isGM: false, id: "player", character: hero };
	let approve;
	const group = {
		dataset: { tab: "group" },
		addEventListener(_, fn) {
			this.click = () => fn({ currentTarget: this });
		},
	};
	narrator.form = {
		addEventListener() {},
		querySelectorAll: (key) =>
			key === "[data-tab]:not([data-subtab])" ? [group] : [],
		querySelector: (key) =>
			key === "[data-click='moderate-roll']"
				? {
						addEventListener(_, fn) {
							approve = fn;
						},
					}
				: null,
	};
	narrator._onRender({}, {});
	const writing = setCommonState(ref, "leaf", "negative");
	approve();
	await writing;
	await Promise.resolve();
	assert.equal(
		(await narrator._prepareContext({})).rollApproved,
		true,
		"approval includes the queued common edit",
	);
	const data = structuredClone(sent.mock.calls.at(-1).arguments[1]);
	const receive = (review = data) =>
		player.receiveUpdate({
			...review,
			rollApproval: {
				state: "approved",
				reviewId: review.reviewId,
				power: review.power,
				signature: review.signature,
			},
		});
	game.user = user;
	await receive();
	assert.equal((await player._prepareContext({})).rollApproved, true);
	game.user = gm;
	group.click();
	assert.equal((await narrator._prepareContext({})).requestRoll, true);
	approve();
	await Promise.resolve();
	assert.equal(sent.mock.calls.at(-1).arguments[0], "requestGroupRoll");
	assert.equal(
		(await narrator._prepareContext({})).rollApproved,
		true,
		"opening the request must include prepared hero contributions",
	);
	game.user = user;
	player.rendered = true;
	LitmRollDialog.receiveGroupRequest(request);
	assert.equal(player._currentTab, "group");
	assert.equal((await player._prepareContext({})).rollApproved, true);
	player.rendered = false;
	await receive();
	await player.render({ force: true });
	assert.equal(
		player._currentTab,
		"quick",
		"explicit personal approval takes priority over restoring a group tab",
	);
	assert.equal((await player._prepareContext({})).rollBlocked, false);
	await player._processSubmitData({}, null, {
		object: { shouldRoll: true, actorId: id },
	});
	assert.equal(roll.mock.callCount(), 1);
	assert.equal(roll.mock.calls[0].arguments[0].isGroup, false);
	for (const type of ["tracked", "reaction"]) {
		game.user = gm;
		await narrator.receiveUpdate({
			actorId: id,
			currentTab: "detailed",
			type,
			subtab: type === "reaction" ? "reaction" : "",
		});
		const edit = setCommonState(
			ref,
			"leaf",
			type === "tracked" ? "positive" : "negative",
		);
		approve();
		await edit;
		await Promise.resolve();
		assert.equal(sent.mock.calls.at(-1).arguments[0], "approveRoll");
		game.user = user;
		await receive(structuredClone(sent.mock.calls.at(-1).arguments[1]));
		assert.equal((await player._prepareContext({})).rollBlocked, false);
		await player._processSubmitData({}, null, {
			object: { shouldRoll: true, actorId: id, modifier: 0, might: "0" },
		});
		assert.equal(roll.mock.calls.at(-1).arguments[0].type, type);
		assert.equal(roll.mock.calls.at(-1).arguments[0].tags.length, 2);
	}
	assert.equal(roll.mock.callCount(), 3);
	game.user = gm;
	await setCommonState(ref, "leaf", "positive");
	assert.equal((await player._prepareContext({})).rollApproved, false);
	await clearCommonSelection();
});

test("group GM choices stay marked and editable for players", async () => {
	const { LitmRollDialog } = await import("../scripts/apps/roll-dialog.js");
	const id = "joint-hero";
	const ref = "Actor.joint";
	const party = {
		id: "joint-party",
		type: "fellowship",
		system: {
			members: [{ actorId: id }],
			allTags: [{ id: "bond", type: "powerCrispy", name: "Bond" }],
		},
		getFlag: () => ({ id: "joint-request" }),
	};
	const hero = {
		id,
		uuid: ref,
		documentName: "Actor",
		type: "character",
		isOwner: true,
		items: [],
		system: {
			themes: [],
			fellowship: party,
			fellowshipId: party.id,
			storyTags: ["wind", "snow", "own"].map((id) => ({
				id,
				name: id,
				type: "tag",
			})),
		},
	};
	game.items = new Map([[party.id, party]]);
	game.actors = new Map([
		[id, hero],
		[ref, hero],
	]);
	game.messages = [];
	game.user = gm;
	globalThis.CONFIG = { litm: {} };
	globalThis.canvas = { scene: null };
	const individual = new Map([
		["wind", "positive"],
		["own", "positive"],
	]);
	const group = new Map([
		[ref, new Map([["wind", "negative"]])],
		["fellowship", new Map([["bond", "positive"]])],
	]);
	game.litm = {
		gmRollSelection: new Map([[party.id, group]]),
		rollSelection: new Map([[id, new Map([[ref, individual]])]]),
		getGmRefMap: (key, source) =>
			game.litm.gmRollSelection.get(key).get(source),
		_dispatchGmRollSelection() {},
		_finalizeRollSelectionChange() {},
	};

	await setCommonState(ref, "snow", "negative");
	const dialog = new LitmRollDialog(id, { speaker: {} });
	dialog._currentTab = "group";
	const view = () => dialog._prepareContext({});
	const tags = async () => {
		const { groupSelected } = await view();
		return Object.fromEntries(
			[
				...groupSelected.story,
				...groupSelected.fellowship,
				...groupSelected.heroes.flatMap((h) => h.tags),
			].map((tag) => [tag.id, tag]),
		);
	};
	const catalog = async () =>
		(await view()).fellowMembers
			.flatMap((member) => member.tags)
			.find((tag) => tag.id === "own");
	assert.equal((await catalog()).state, "");
	assert.deepEqual(
		(await catalog()).playerChoices.map((choice) => choice.id),
		[id],
	);
	party.system.members.push({ actorId: "second" });
	game.actors.set("second", {
		...hero,
		id: "second",
		name: "Second",
		uuid: "Actor.second",
	});
	game.litm.rollSelection.set(
		"second",
		new Map([[ref, new Map([["own", "negative"]])]]),
	);
	const mixed = await catalog();
	assert.equal(mixed.state, "");
	assert.deepEqual(
		mixed.playerChoices.map(({ id, state }) => [id, state]),
		[
			[id, "positive"],
			["second", "negative"],
		],
	);
	group.get(ref).set("own", "burned");
	const marked = await catalog();
	assert.equal(marked.state, "burned");
	assert.equal(marked._gmSelected, true);
	assert.equal(marked.playerChoices.length, 2);
	group.get(ref).delete("own");
	game.litm.rollSelection.delete("second");
	party.system.members.pop();
	game.actors.delete("second");
	assert.equal((await catalog())._gmSelected, false);
	individual.delete("own");
	assert.equal((await catalog()).playerChoices, undefined);
	assert.equal((await catalog()).state, "");
	individual.set("own", "positive");
	const gmTags = await tags();
	for (const key of ["wind", "bond", "snow"])
		assert.equal(gmTags[key]._gmSelected, true);
	assert.equal(gmTags.own._gmSelected, false);
	assert.equal((await view()).groupSelected.heroes[0].tags.length, 1);
	game.user = { role: 1, isGM: false };
	for (const key of ["wind", "bond", "snow"])
		assert.equal((await tags())[key]._canRemove, true);
	assert.equal(changeGroupTag(party.id, ref, "wind", "positive"), true);
	assert.equal(changeGroupTag(party.id, ref, "wind", null), true);
	assert.equal(changeGroupTag(party.id, ref, "wind", "negative"), false);
	game.user = gm;
	await clearCommonSelection();
});
