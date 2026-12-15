import assert from "node:assert/strict";
import { test } from "node:test";

globalThis.window = { innerWidth: 1000 };
globalThis.foundry = {
	applications: { api: { DialogV2: {} } },
	utils: { escapeHTML: (text) => text.replaceAll("<", "&lt;") },
};
const { resolveFellowshipConflicts } = await import(
	"../scripts/system/fellowship-membership.js"
);

function setup(ids, answer) {
	const actors = new Map([
		[
			"known",
			{
				id: "known",
				name: "Hero",
				type: "character",
				system: { fellowshipId: "B" },
			},
		],
		[
			"hero",
			{
				id: "hero",
				name: "<Hero>",
				type: "character",
				system: { fellowshipId: "old" },
			},
		],
		["npc", { id: "npc", name: "NPC", type: "challenge", system: {} }],
	]);
	const items = ["A", "B", "C"].map((id) => ({
		id,
		name: "Group",
		type: "fellowship",
		system: {
			members: (id === "C" ? [] : ids).map((actorId) => ({ actorId })),
		},
	}));
	const gm = { id: "gm", isGM: true };
	globalThis.game = {
		actors,
		items,
		user: gm,
		users: { activeGM: gm },
		i18n: { localize: (key) => key },
	};
	const writes = [];
	const warnings = [];
	globalThis.ui = { notifications: { warn: (key) => warnings.push(key) } };
	globalThis.CONFIG = {
		Item: {
			documentClass: {
				async updateDocuments(updates) {
					writes.push(updates);
					for (const change of updates)
						items.find((item) => item.id === change._id).system.members =
							change["system.members"];
				},
			},
		},
		Actor: {
			documentClass: {
				async updateDocuments(updates) {
					writes.push(updates);
					for (const change of updates)
						actors.get(change._id).system.fellowshipId =
							change["system.fellowshipId"];
				},
			},
		},
	};
	foundry.applications.api.DialogV2.wait = (options) => {
		assert.ok(answer, "Unexpected prompt");
		const selected = answer(options.content);
		if (!selected) return null;
		const dialog = {
			element: {
				querySelector: (selector) => ({
					value: selected[Number(selector.split("-").pop())],
				}),
			},
		};
		return options.buttons
			.find((b) => b.action === "save")
			.callback(null, null, dialog);
	};
	const roster = (i) => items[i].system.members.map((member) => member.actorId);
	return { actors, items, writes, warnings, roster };
}

test("the saved membership wins only if the roster includes the hero", async () => {
	const { roster, writes } = setup(["known"]);
	await resolveFellowshipConflicts();
	assert.deepEqual(roster(0), []);
	assert.deepEqual(roster(1), ["known"]);
	await resolveFellowshipConflicts();
	assert.equal(writes.length, 1);
});

test("manual choices distinguish identically named groups and sync only heroes", async () => {
	const { actors, roster } = setup(["known", "hero", "npc"], (html) => {
		assert.match(html, /Group \(A\)/);
		assert.match(html, /&lt;Hero>/);
		return ["A", "B"];
	});
	await resolveFellowshipConflicts();
	assert.deepEqual(roster(0), ["hero"]);
	assert.deepEqual(roster(1), ["known", "npc"]);
	assert.equal(actors.get("hero").system.fellowshipId, "A");
	assert.deepEqual(actors.get("npc").system, {});
});

test("dismissal and skipped rows preserve undecided memberships", async () => {
	const { roster, writes } = setup(["hero", "npc"], () => null);
	await resolveFellowshipConflicts();
	assert.equal(writes.length, 0);
	foundry.applications.api.DialogV2.wait = async () => ["", "B"];
	await resolveFellowshipConflicts();
	assert.deepEqual(roster(0), ["hero"]);
	assert.deepEqual(roster(1), ["hero", "npc"]);
});

test("changed rosters and inactive GMs cannot apply stale decisions", async () => {
	const { items, warnings, writes } = setup(["hero"], () => {
		items[2].system.members.push({ actorId: "hero" });
		return ["A"];
	});
	await resolveFellowshipConflicts();
	assert.equal(warnings.length, 1);
	game.users.activeGM = { id: "another" };
	await resolveFellowshipConflicts();
	assert.equal(writes.length, 0);
});
