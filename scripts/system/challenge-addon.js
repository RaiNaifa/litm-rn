import { getChallengeRatingMax } from "./challenge-rating.js";

/** Copy a Challenge Add-On's authored elements into an editable Challenge. */
export async function applyChallengeAddon(actor, addon) {
	if (actor.type !== "challenge" || addon.type !== "addon") return;
	const source = addon.system.toObject();
	const current = actor.system.toObject();
	const max = getChallengeRatingMax();
	const incomingTypes = source.categories
		.split(/[,;\n]/)
		.map((part) => part.trim())
		.filter(Boolean);
	const currentTypes = (current.category ?? "")
		.split(/[,;\n]/)
		.map((part) => part.trim())
		.filter(Boolean);
	const categories = [...currentTypes];
	for (const type of incomingTypes) {
		if (
			!categories.some(
				(existing) => existing.toLocaleLowerCase() === type.toLocaleLowerCase(),
			)
		)
			categories.push(type);
	}
	const description = source.description?.trim();
	const note = description
		? [
				current.note?.trim(),
				`<h4 class="litm--challenge-addon-heading">${foundry.utils.escapeHTML(addon.name)}</h4>${description}`,
			]
				.filter(Boolean)
				.join("\n")
		: current.note;
	const limits = (source.limits ?? [])
		.filter((v) => v.name?.trim())
		.map((v) => ({
			id: foundry.utils.randomID(),
			name: v.name,
			value: v.value,
			consequence: v.consequence ?? "",
			isPrivate: !!v.isPrivate,
			statusIds: [],
		}));
	const secrets = (source.secrets ?? [])
		.filter((v) => v.name?.trim() || v.description?.trim())
		.map((v) => ({
			id: foundry.utils.randomID(),
			name: v.name,
			description: v.description,
			isRevealed: !!v.isRevealed,
		}));
	const specials = (source.specials ?? [])
		.filter((v) => v.name?.trim() || v.description?.trim())
		.map((v) => ({
			id: foundry.utils.randomID(),
			name: v.name,
			description: v.description,
		}));
	// Preserve the keyed collections' original snapshots while appending records.
	current.limits.push(...limits);
	current.secrets.push(...secrets);
	current.specials.push(...specials);
	const threats = (source.threats ?? [])
		.filter((v) => v.name?.trim() || v.threat?.trim())
		.map((v) => ({
			name: v.name || v.threat,
			type: "threat",
			system: {
				threat: v.threat || v.name,
				consequences: (v.consequences ?? [])
					.map((s) => s.trim())
					.filter(Boolean),
			},
		}));
	const effects = (source.effects ?? [])
		.filter((v) => v.name?.trim())
		.map((v) => {
			const flags = {
				type: v.type,
				isScratched: false,
				isHindering: false,
				isPrivate: !!v.isPrivate,
			};
			if (v.type === "tag") flags.isCrispy = !!v.isCrispy;
			if (v.type === "status") {
				flags.values =
					Array.isArray(v.values) && v.values.length === 6
						? v.values.map(Boolean)
						: Array.from(
								{ length: 6 },
								(_, index) => index < Number(v.value || 0),
							);
				flags.value = flags.values.findLastIndex(Boolean) + 1;
			} else if (v.type === "might") {
				flags.values = [0, 3, 6];
				flags.value = Number(v.value ?? 3);
			}
			return { name: v.name, flags: { "litm-rn": flags } };
		});
	await actor.update({
		"system.rating": Math.min(
			max,
			Number(current.rating || 0) + Number(source.ratingBonus || 0),
		),
		"system.category": categories.join(", "),
		"system.note": note,
		"system.limits": current.limits,
		"system.secrets": current.secrets,
		"system.specials": current.specials,
	});
	if (threats.length) await actor.createEmbeddedDocuments("Item", threats);
	if (effects.length)
		await actor.createEmbeddedDocuments("ActiveEffect", effects);
}
