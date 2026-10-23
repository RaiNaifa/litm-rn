import assert from "node:assert/strict";
import { test } from "node:test";

let nextId = 0;
globalThis.foundry = {
	data: { fields: { TypedObjectField: class {} } },
	utils: { randomID: () => `new-${++nextId}` },
};
globalThis.CONFIG = { litm: { theme_levels: { origin: [] } } };
globalThis.game = { i18n: { localize: () => "Theme" } };

const {
	normalizeThemeSlots,
	repairCharacterThemeSlots,
	retryPendingThemeEffectCleanup,
} = await import("../scripts/system/theme-slots.js");

const theme = (index, isEmpty = false) => ({
	id: `theme-${index}`,
	name: `Theme ${index}`,
	isEmpty,
});

test("keeps the first four themes and archives only occupied overflow", () => {
	const themes = Array.from({ length: 8 }, (_, index) =>
		theme(index + 1, index !== 4 && index !== 6),
	);
	const normalized = normalizeThemeSlots(themes, [{ id: "old" }]);
	assert.deepEqual(
		normalized.themes.map((entry) => entry.id),
		["theme-1", "theme-2", "theme-3", "theme-4"],
	);
	assert.deepEqual(
		normalized.archive.map((entry) => entry.theme?.id ?? entry.id),
		["old", "theme-5", "theme-7"],
	);
	assert.ok(
		normalized.archive
			.slice(1)
			.every((entry) => entry.reason === "theme-limit-exceeded"),
	);
	assert.equal(themes.length, 8);
});

test("fills missing slots and leaves four existing themes unchanged", () => {
	const normalized = normalizeThemeSlots([theme(1)], []);
	assert.equal(normalized.themes.length, 4);
	assert.equal(normalized.themes[0].id, "theme-1");
	assert.ok(normalized.themes.slice(1).every((entry) => entry.isEmpty));
	assert.equal(
		normalizeThemeSlots(normalized.themes, normalized.archive),
		null,
	);
});

test("four themes need no document snapshot or update", async () => {
	const actor = {
		type: "character",
		system: { themes: [theme(1), theme(2), theme(3), theme(4)] },
		toObject() {
			throw new Error("Unnecessary document snapshot");
		},
	};
	assert.equal(await repairCharacterThemeSlots(actor), false);
});

test("saved character repair is idempotent and does not recurse", async () => {
	const actor = {
		type: "character",
		system: {
			themes: [theme(1), theme(2), theme(3), theme(4), theme(5)],
			themeArchive: [],
		},
		writes: 0,
		flags: { "litm-rn": {} },
		effects: [
			{
				id: "kept",
				flags: { "litm-rn": { ownerType: "theme", ownerId: "theme-1" } },
			},
			{
				id: "removed",
				flags: { "litm-rn": { ownerType: "theme", ownerId: "theme-5" } },
			},
		],
		async deleteEmbeddedDocuments(type, ids) {
			assert.equal(type, "ActiveEffect");
			this.effects = this.effects.filter((effect) => !ids.includes(effect.id));
		},
		toObject() {
			return { system: this.system };
		},
		async update(changes) {
			this.writes += 1;
			if (changes["system.themes"])
				this.system.themes = changes["system.themes"];
			if (changes["system.themeArchive"])
				this.system.themeArchive = changes["system.themeArchive"];
			if (changes["flags.litm-rn.pendingThemeEffectCleanup"])
				this.flags["litm-rn"].pendingThemeEffectCleanup =
					changes["flags.litm-rn.pendingThemeEffectCleanup"];
			if ("flags.litm-rn.-=pendingThemeEffectCleanup" in changes)
				delete this.flags["litm-rn"].pendingThemeEffectCleanup;
			assert.equal(await repairCharacterThemeSlots(this), false);
		},
	};
	assert.equal(await repairCharacterThemeSlots(actor), true);
	assert.equal(await repairCharacterThemeSlots(actor), false);
	assert.equal(actor.writes, 2);
	assert.equal(actor.system.themes.length, 4);
	assert.equal(actor.system.themeArchive[0].theme.id, "theme-5");
	assert.deepEqual(
		actor.effects.map((effect) => effect.id),
		["kept"],
	);
	assert.equal(actor.flags["litm-rn"].pendingThemeEffectCleanup, undefined);
});

test("failed effect deletion is retried after themes already have four slots", async () => {
	const actor = {
		type: "character",
		system: { themes: [1, 2, 3, 4, 5].map((n) => theme(n)), themeArchive: [] },
		flags: { "litm-rn": {} },
		effects: [
			{
				id: "stale",
				flags: { "litm-rn": { ownerType: "theme", ownerId: "theme-5" } },
			},
		],
		toObject() {
			return { system: this.system };
		},
		async update(changes) {
			if (changes["system.themes"])
				this.system.themes = changes["system.themes"];
			if (changes["system.themeArchive"])
				this.system.themeArchive = changes["system.themeArchive"];
			if (changes["flags.litm-rn.pendingThemeEffectCleanup"])
				this.flags["litm-rn"].pendingThemeEffectCleanup =
					changes["flags.litm-rn.pendingThemeEffectCleanup"];
			if ("flags.litm-rn.-=pendingThemeEffectCleanup" in changes)
				delete this.flags["litm-rn"].pendingThemeEffectCleanup;
		},
		async deleteEmbeddedDocuments(_type, ids) {
			if (this.failDeletion) throw new Error("Deletion failed");
			this.effects = this.effects.filter((effect) => !ids.includes(effect.id));
		},
		failDeletion: true,
	};
	await assert.rejects(repairCharacterThemeSlots(actor), /Deletion failed/);
	assert.equal(actor.system.themes.length, 4);
	assert.equal(actor.system.themeArchive.length, 1);
	assert.deepEqual(actor.flags["litm-rn"].pendingThemeEffectCleanup, ["stale"]);
	assert.equal(await repairCharacterThemeSlots(actor), false);
	actor.failDeletion = false;
	assert.equal(await retryPendingThemeEffectCleanup(actor), true);
	assert.equal(actor.effects.length, 0);
	assert.equal(actor.flags["litm-rn"].pendingThemeEffectCleanup, undefined);
	assert.equal(await retryPendingThemeEffectCleanup(actor), false);
});
