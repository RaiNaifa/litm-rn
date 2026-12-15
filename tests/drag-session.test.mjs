import assert from "node:assert/strict";
import { test } from "node:test";
import { createDragSession } from "../scripts/components/drag-session.js";

let next = 0;
globalThis.foundry = {
	data: { fields: { TypedObjectField: class {} } },
	utils: { randomID: () => String(++next) },
};
globalThis.Hooks = { callAll() {} };
const { bindBackpackSorting } = await import(
	"../scripts/components/backpack-sorting.js"
);

function transfer() {
	const types = [];
	return {
		types,
		setData(type) {
			types.push(type);
		},
	};
}

test("a missing dragend cannot make the ribbon intercept an unrelated drop", async () => {
	const doc = new EventTarget();
	const owner = new AbortController();
	let cleared = 0;
	const drag = createDragSession(owner.signal, () => cleared++);
	const start = () => {
		const event = { target: { ownerDocument: doc }, dataTransfer: transfer() };
		drag.start(event);
		return event;
	};
	const first = start();
	assert.ok(drag.matches(first));
	assert.equal(drag.matches({ dataTransfer: transfer() }), false);
	assert.equal(cleared, 1);
	for (const type of ["dragstart", "pointerdown", "dragend", "keydown"]) {
		const event = start();
		doc.dispatchEvent(Object.assign(new Event(type), { key: "Escape" }));
		assert.equal(drag.matches(event), false);
	}
	const dropped = start();
	doc.dispatchEvent(new Event("drop"));
	assert.ok(drag.matches(dropped));
	const fresh = start();
	await new Promise((resolve) => setTimeout(resolve, 5));
	assert.ok(drag.matches(fresh));
	owner.abort();
	assert.equal(drag.matches(fresh), false);
});

test("backpack sorts its own transfer and lets an unrelated drag through after a lost dragend", async () => {
	const doc = new EventTarget();
	const root = new EventTarget();
	const rows = ["a", "b"].map((id) =>
		Object.assign(new EventTarget(), {
			ownerDocument: doc,
			dataset: { bagSort: "backpackTags", id },
			querySelector: () => null,
			closest: () => null,
			getBoundingClientRect: () => ({ top: 0, height: 20 }),
		}),
	);
	root.querySelectorAll = () => rows;
	const actor = {
		isOwner: true,
		uuid: "Actor.hero",
		system: { backpackTags: [{ id: "a" }, { id: "b" }] },
		async update(data) {
			this.system.backpackTags = data["system.backpackTags"];
		},
	};
	bindBackpackSorting(root, actor, new AbortController().signal);
	root.closest = () => rows[1];
	const send = (target, type, dataTransfer) =>
		target.dispatchEvent(
			Object.assign(new Event(type, { cancelable: true }), {
				dataTransfer,
				clientY: 19,
			}),
		);
	const lost = transfer();
	send(rows[0], "dragstart", lost);
	assert.equal(send(root, "dragover", lost), false);
	assert.equal(rows[1].dataset.bagInsert, "after");
	assert.equal(send(root, "drop", transfer()), true);
	assert.equal(rows[1].dataset.bagInsert, undefined);
	const valid = transfer();
	send(rows[0], "dragstart", valid);
	assert.equal(send(root, "drop", valid), false);
	assert.deepEqual(
		actor.system.backpackTags.map((t) => t.id),
		["b", "a"],
	);
});
