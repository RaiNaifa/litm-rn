import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

const isNewerVersion = (left, right) => {
	const a = left.split(".").map(Number);
	const b = right.split(".").map(Number);
	for (let index = 0; index < 3; index++) {
		if (a[index] !== b[index]) return a[index] > b[index];
	}
	return false;
};

globalThis.foundry = {
	utils: { isNewerVersion, escapeHTML: (value) => value },
	applications: { api: { DialogV2: { wait: async () => {} } } },
};

const { ReleaseNotes, getPendingReleaseNotes } = await import(
	"../scripts/system/release-notes.js"
);

async function startWorld(version, initialSettings, afterSnapshot = () => {}) {
	const settings = new Map(Object.entries(initialSettings));
	const writes = [];
	let onReady;
	globalThis.Hooks = {
		once: (name, callback) => {
			assert.equal(name, "ready");
			onReady = callback;
		},
	};
	globalThis.game = {
		system: { version },
		user: { id: "gm", isGM: true },
		users: { activeGM: { id: "gm" } },
		settings: {
			get: (_system, key) => settings.get(key),
			set: async (_system, key, value) => {
				writes.push([key, value]);
				settings.set(key, value);
			},
		},
	};
	ReleaseNotes.register();
	onReady();
	afterSnapshot(settings);
	await setImmediate();
	return { settings, writes };
}

test("13.0.0 records the baseline without opening release notes", async () => {
	const { writes } = await startWorld("13.0.0", {
		lastSeenSystemVersion: "",
		welcomed: false,
	});
	assert.deepEqual(writes, [["lastSeenSystemVersion", "13.0.0"]]);
});

test("a new world on a later version records that version", async () => {
	const { writes } = await startWorld(
		"13.2.0",
		{ lastSeenSystemVersion: "", welcomed: false },
		(settings) => settings.set("welcomed", true),
	);
	assert.deepEqual(writes, [["lastSeenSystemVersion", "13.2.0"]]);
});

test("an older world that skipped 13.0.0 receives a current baseline", async () => {
	const { writes } = await startWorld("13.2.0", {
		lastSeenSystemVersion: "",
		welcomed: true,
	});
	assert.deepEqual(writes, [["lastSeenSystemVersion", "13.2.0"]]);
});

test("skipped releases are selected once, in catalog order", () => {
	const notes = ["13.1.0", "13.2.0", "13.3.0"].map((version) => ({
		version,
		changes: [version],
	}));
	assert.deepEqual(
		getPendingReleaseNotes("13.0.0", "13.2.0", notes).map(
			({ version }) => version,
		),
		["13.1.0", "13.2.0"],
	);
});
