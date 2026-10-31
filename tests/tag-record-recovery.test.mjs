import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverDocumentTagRecords } from "../scripts/system/tag-record-recovery.js";

const options = {
	clone: structuredClone,
	randomID: () => "newtagidentifier",
	localize: (key) => `Restored ${key}`,
};
const key = (id) =>
	`r${Array.from(id, (char) => char.codePointAt(0).toString(16)).join("_")}`;
const record = (id, value, extra = {}) => ({
	[key(id)]: { id, order: 0, deleted: false, value, ...extra },
});

test("repairs the missing types and inconsistent identifiers shown in the Story Theme export", () => {
	const powerId = "gYx6OA550CoEnPqG";
	const weaknessId = "1q4M8HxsCoWjDmps";
	const source = {
		_id: "MYZMrzAhutEmT44O",
		type: "story",
		name: "Story",
		system: {
			themeTag: { id: "vcvs4eV5psLnRqlj", name: "Title", type: "themeTag" },
			powerTags: record(
				powerId,
				{ id: "Bnxwa2EMeGXXyL4q", name: "Power", isPrivate: true },
				{ id: "" },
			),
			weaknessTags: record(
				weaknessId,
				{ id: "77oAm40BHqaVKB52", name: "Weakness", isScratched: true },
				{ id: "" },
			),
			note: "Preserved description",
		},
	};
	const original = structuredClone(source.system);
	assert.equal(
		recoverDocumentTagRecords(source, "Item", options).changed,
		true,
	);
	const power = source.system.powerTags[key(powerId)];
	const weakness = source.system.weaknessTags[key(weaknessId)];
	assert.equal(power.id, powerId);
	assert.equal(power.value.id, powerId);
	assert.equal(power.value.type, "powerTag");
	assert.equal(power.value.name, "Power");
	assert.equal(power.value.isPrivate, true);
	assert.equal(weakness.id, weaknessId);
	assert.equal(weakness.value.id, weaknessId);
	assert.equal(weakness.value.type, "weaknessStoryTag");
	assert.equal(weakness.value.isScratched, true);
	assert.deepEqual(source.flags["litm-rn"].tagRecordsBackup.system, original);
	const first = structuredClone(source);
	assert.equal(
		recoverDocumentTagRecords(source, "Item", options).changed,
		false,
	);
	assert.deepEqual(source, first);
});

test("recovers names from the migration backup, Rote and effects before using a placeholder", () => {
	const source = {
		_id: "aaaaaaaaaaaaaaaa",
		type: "character",
		system: {
			themes: [
				{
					id: "bbbbbbbbbbbbbbbb",
					name: "Theme",
					themeTag: { id: "cccccccccccccccc" },
					powerTags: [{ id: "dddddddddddddddd" }, { id: "eeeeeeeeeeeeeeee" }],
					weaknessTags: [{ id: "ffffffffffffffff" }],
				},
			],
		},
		flags: {
			"litm-rn": {
				keyedCollectionsBackup: {
					themes: [
						{ themeTag: { id: "cccccccccccccccc", name: "Original title" } },
					],
				},
			},
		},
		items: [
			{
				type: "rote",
				name: "Rote name",
				flags: {
					"litm-rn": {
						roteLink: {
							ownerUuid: "Actor.aaaaaaaaaaaaaaaa",
							tagId: "dddddddddddddddd",
						},
					},
				},
			},
		],
		effects: [{ _id: "eeeeeeeeeeeeeeee", name: "Effect name" }],
	};
	recoverDocumentTagRecords(source, "Actor", options);
	const theme = source.system.themes[0];
	assert.equal(theme.themeTag.name, "Original title");
	assert.equal(theme.themeTag.type, "themeTag");
	assert.equal(theme.powerTags[0].name, "Rote name");
	assert.equal(theme.powerTags[1].name, "Effect name");
	assert.equal(theme.weaknessTags[0].name, "Restored Litm.ui.name-weakness");
	assert.deepEqual(source.flags["litm-rn"].tagRecordRecovery.fallbackNames, [
		"themes.bbbbbbbbbbbbbbbb.weaknessTags.ffffffffffffffff",
	]);
});

test("preserves deleted records and reconnects embedded Rotes when a damaged tag ID is recovered", () => {
	const canonicalId = "aaaaaaaaaaaaaaaa";
	const oldId = "bbbbbbbbbbbbbbbb";
	const source = {
		_id: "cccccccccccccccc",
		type: "character",
		system: {},
		items: [
			{
				_id: "dddddddddddddddd",
				type: "story",
				system: {
					powerTags: record(
						canonicalId,
						{ id: oldId, name: "Power" },
						{ deleted: true },
					),
				},
			},
			{
				_id: "eeeeeeeeeeeeeeee",
				type: "rote",
				flags: {
					"litm-rn": {
						roteLink: {
							ownerUuid: "Actor.cccccccccccccccc.Item.dddddddddddddddd",
							tagId: oldId,
						},
					},
				},
			},
		],
	};
	recoverDocumentTagRecords(source, "Actor", options);
	assert.equal(
		source.items[0].system.powerTags[key(canonicalId)].deleted,
		true,
	);
	assert.equal(source.items[1].flags["litm-rn"].roteLink.tagId, canonicalId);
	assert.equal(
		source.items[1].flags["litm-rn"].tagRecordsBackup.roteLink.tagId,
		oldId,
	);
});

test("leaves healthy records and unrelated object fields untouched", () => {
	const source = {
		type: "character",
		system: {
			themes: [
				{
					id: "aaaaaaaaaaaaaaaa",
					themeTag: {
						id: "bbbbbbbbbbbbbbbb",
						type: "themeTag",
						name: "Healthy title",
					},
				},
			],
			noticedTags: [{ name: "Unrelated" }],
		},
	};
	const original = structuredClone(source);
	assert.equal(
		recoverDocumentTagRecords(source, "Actor", options).changed,
		false,
	);
	assert.deepEqual(source, original);
});
