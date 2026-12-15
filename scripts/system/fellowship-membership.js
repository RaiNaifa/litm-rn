import { removeFellowshipMembers, localize as t } from "../utils.js";

function findConflicts() {
	const memberships = new Map();
	for (const item of game.items) {
		if (item.type !== "fellowship") continue;
		for (const { actorId } of item.system.members) {
			const actor = game.actors.get(actorId);
			if (!actor) continue;
			if (!memberships.has(actorId))
				memberships.set(actorId, { actor, choices: new Map() });
			memberships.get(actorId).choices.set(item.id, item);
		}
	}
	for (const [id, entry] of memberships) {
		if (entry.choices.size < 2) memberships.delete(id);
	}
	return memberships;
}

function label(document, siblings) {
	const duplicate = siblings.some(
		(other) => other.id !== document.id && other.name === document.name,
	);
	const name = duplicate ? `${document.name} (${document.id})` : document.name;
	return foundry.utils.escapeHTML(name);
}

async function askGM(rows) {
	const actors = rows.map((row) => row.actor);
	const fields = rows.map(({ actor, choices }, index) => {
		const items = [...choices.values()];
		const options = items.map(
			(item) => `<option value="${item.id}">${label(item, items)}</option>`,
		);
		return `<div class="form-group">
			<label for="litm-membership-${index}">${label(actor, actors)}</label>
			<div class="form-fields"><select id="litm-membership-${index}">
				<option value="">${t("Litm.ui.membership-skip")}</option>
				${options.join("")}
			</select></div>
		</div>`;
	});
	return foundry.applications.api.DialogV2.wait({
		window: { title: t("Litm.ui.membership-title") },
		position: { width: Math.min(560, window.innerWidth * 0.94) },
		content: `<p>${t("Litm.ui.membership-hint")}</p>
			<div class="standard-form litm--membership-conflicts">${fields.join("")}</div>`,
		rejectClose: false,
		buttons: [
			{ action: "cancel", label: t("Litm.ui.cancel"), callback: () => null },
			{
				action: "save",
				label: t("Litm.ui.membership-apply"),
				callback: (_event, _button, dialog) =>
					rows.map(
						(_, i) =>
							dialog.element.querySelector(`#litm-membership-${i}`).value,
					),
			},
		],
	});
}

/** Reconcile duplicate world memberships after migration, on the active GM only. */
export async function resolveFellowshipConflicts() {
	if (game.users.activeGM?.id !== game.user.id) return;
	const keep = new Map();
	const pending = [];
	for (const entry of findConflicts().values()) {
		const { actor, choices } = entry;
		const saved = actor.system.fellowshipId;
		if (actor.type === "character" && choices.has(saved))
			keep.set(actor.id, saved);
		else pending.push(entry);
	}
	const removeExtras = (id, itemId) => keep.has(id) && keep.get(id) !== itemId;
	if (keep.size) await removeFellowshipMembers(removeExtras);
	if (!pending.length || game.users.activeGM?.id !== game.user.id) return;

	const selected = await askGM(pending);
	if (!selected || game.users.activeGM?.id !== game.user.id) return;
	// A second GM may have changed a roster while this dialog was open.
	const current = findConflicts();
	keep.clear();
	const updates = [];
	let changed = false;
	for (const [index, { actor, choices }] of pending.entries()) {
		const chosen = selected[index];
		if (!choices.has(chosen)) continue;
		const live = current.get(actor.id);
		if (
			!live ||
			live.choices.size !== choices.size ||
			[...choices.keys()].some((id) => !live.choices.has(id)) ||
			(actor.type === "character" &&
				choices.has(live.actor.system.fellowshipId))
		) {
			changed = true;
			continue;
		}
		keep.set(actor.id, chosen);
		if (actor.type === "character")
			updates.push({ _id: actor.id, "system.fellowshipId": chosen });
	}
	if (changed) ui.notifications.warn(t("Litm.ui.membership-changed"));
	if (keep.size) await removeFellowshipMembers(removeExtras);
	if (updates.length) await CONFIG.Actor.documentClass.updateDocuments(updates);
}
