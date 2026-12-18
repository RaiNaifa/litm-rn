import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

const isNewerVersion = (left, right) => {
	const a = left.split(".").map(Number);
	const b = right.split(".").map(Number);
	for (let index = 0; index < 3; index++) {
		const difference = (a[index] ?? 0) - (b[index] ?? 0);
		if (difference) return difference > 0;
	}
	return false;
};

globalThis.foundry = {
	utils: { isNewerVersion, escapeHTML: (value) => value },
	applications: { api: { DialogV2: { wait: async () => {} } } },
};

const { ReleaseNotes, getReleaseHistory, renderReleaseNote } = await import(
	"../scripts/system/release-notes.js"
);
const { RELEASE_NOTES } = await import(
	"../scripts/system/release-notes-catalog.js"
);

async function startWorld(
	version,
	initialSettings,
	afterSnapshot = () => {},
	show = async () => false,
) {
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
		i18n: { localize: (key) => key },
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
	globalThis.foundry.applications.api.DialogV2.wait = show;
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

test("13.0.1 shows Fixed notes", () => {
	globalThis.game = { i18n: { lang: "ru", localize: (key) => key } };
	const html = renderReleaseNote({
		version: "13.0.1",
		categories: RELEASE_NOTES["13.0.1"],
	});
	assert.match(html, /<h2>13\.0\.1<\/h2>/);
	assert.match(html, /<h3>Исправлено<\/h3>/);
	assert.match(html, /Исправлен баг/);
});

test("release headings follow the note language", () => {
	const note = { version: "13.1.1", categories: RELEASE_NOTES["13.1.1"] };
	for (const [lang, expected] of [
		["ru", ["Добавлено", "Изменено", "Исправлено"]],
		["en", ["Added", "Changed", "Fixed"]],
	]) {
		globalThis.game = { i18n: { lang } };
		assert.deepEqual(
			Array.from(
				renderReleaseNote(note).matchAll(/<h3>(.*?)<\/h3>/g),
				(match) => match[1],
			),
			expected,
		);
	}
});

test("upgrading from 13.0.1 shows the new 13.0.2 fixes", () => {
	globalThis.game = { i18n: { lang: "ru", localize: (key) => key } };
	const pending = getReleaseHistory("13.0.2");
	assert.deepEqual(
		pending.map(({ version }) => version),
		["13.0.2", "13.0.1"],
	);
	assert.match(
		renderReleaseNote(pending[0]),
		/Исправлено исчезновение тем персонажа/,
	);
});

test("each catalog entry has both translations and supported categories", () => {
	const categories = new Set([
		"Added",
		"Changed",
		"Deprecated",
		"Removed",
		"Fixed",
		"Security",
	]);
	for (const [version, sections] of Object.entries(RELEASE_NOTES)) {
		assert.match(version, /^\d+\.\d+(?:\.\d+)?$/);
		for (const [category, changes] of Object.entries(sections)) {
			assert.ok(categories.has(category));
			for (const change of changes) {
				assert.ok(change.ru?.trim());
				assert.ok(change.en?.trim());
			}
		}
	}
});

test("closing without the checkbox shows the release again next time", async () => {
	let shown = 0;
	const show = async (config) => {
		shown++;
		assert.match(config.content, /<h3>Fixed<\/h3>/);
		return config.close(null, { element: null });
	};
	const settings = { lastSeenSystemVersion: "13.0.0", welcomed: true };
	const first = await startWorld("13.0.1", settings, () => {}, show);
	assert.equal(first.settings.get("lastSeenSystemVersion"), "13.0.0");
	const second = await startWorld("13.0.1", settings, () => {}, show);
	assert.equal(second.settings.get("lastSeenSystemVersion"), "13.0.0");
	assert.equal(shown, 2);
});

test("checking the box marks 13.0.1 as seen", async () => {
	const show = async (config) => {
		let onChange;
		const input = {
			addEventListener: (_event, callback) => {
				onChange = callback;
			},
		};
		const checkbox = { querySelector: () => input };
		const footer = { prepend: () => {} };
		config.render(null, {
			element: {
				querySelector: (selector) =>
					selector === ".litm--release-notes-checkbox" ? checkbox : footer,
			},
		});
		onChange({ currentTarget: { checked: true } });
		assert.equal(config.buttons[0].callback(), true);
		return config.close(null, { element: null });
	};
	const { settings } = await startWorld(
		"13.0.1",
		{
			lastSeenSystemVersion: "13.0.0",
			welcomed: true,
		},
		() => {},
		show,
	);
	assert.equal(settings.get("lastSeenSystemVersion"), "13.0.1");
});

test("a new world on a later version records that version", async () => {
	const { writes } = await startWorld(
		"13.2.0",
		{ lastSeenSystemVersion: "", welcomed: false },
		(settings) => settings.set("welcomed", true),
	);
	assert.deepEqual(writes, [["lastSeenSystemVersion", "13.2.0"]]);
});

test("an older world without a baseline can review 13.0.1", async () => {
	const { writes } = await startWorld("13.2.0", {
		lastSeenSystemVersion: "",
		welcomed: true,
	});
	assert.deepEqual(writes, []);
});

test("one dialog includes the full history newest first and dismisses the installed version", async () => {
	let dialogs = 0;
	const { writes } = await startWorld(
		"13.1",
		{ lastSeenSystemVersion: "13.0.2", welcomed: true },
		() => {},
		async ({ content }) => {
			dialogs++;
			assert.deepEqual(
				Array.from(content.matchAll(/<h2>(.*?)<\/h2>/g), (match) => match[1]),
				["13.1", "13.0.2", "13.0.1"],
			);
			assert.equal(content.match(/type="checkbox"/g)?.length, 1);
			assert.doesNotMatch(content, /checked/);
			return true;
		},
	);
	assert.equal(dialogs, 1);
	assert.deepEqual(writes, [["lastSeenSystemVersion", "13.1"]]);
});
