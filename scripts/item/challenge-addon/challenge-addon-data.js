import { getChallengeAddonRatingMax } from "../../system/challenge-rating.js";

/** Reusable elements that can be copied onto a Challenge. */
export class ChallengeAddonData extends foundry.abstract.DataModel {
	static defineSchema() {
		const f = foundry.data.fields;
		const text = () => new f.StringField({ initial: "" });
		const entry = (shape) =>
			new f.ArrayField(new f.SchemaField(shape), { initial: () => [] });
		return {
			ratingBonus: new f.NumberField({
				initial: 1,
				min: 0,
				max: getChallengeAddonRatingMax(),
				integer: true,
			}),
			categories: text(),
			description: new f.HTMLField({ initial: "" }),
			limits: entry({
				name: text(),
				value: new f.NumberField({
					min: 0,
					max: 6,
					nullable: true,
					initial: null,
				}),
				consequence: text(),
				isPrivate: new f.BooleanField({ initial: false }),
			}),
			effects: entry({
				name: text(),
				type: new f.StringField({
					choices: ["tag", "status", "might"],
					initial: "tag",
				}),
				value: new f.NumberField({ min: 0, max: 6, initial: 0 }),
				values: new f.ArrayField(new f.BooleanField({ initial: false }), {
					initial: () => [],
				}),
				isPrivate: new f.BooleanField({ initial: false }),
				isCrispy: new f.BooleanField({ initial: false }),
			}),
			threats: entry({
				id: new f.StringField({ initial: () => foundry.utils.randomID() }),
				name: text(),
				threat: text(),
				consequences: new f.ArrayField(text(), { initial: () => [] }),
			}),
			secrets: entry({
				name: text(),
				description: text(),
				isRevealed: new f.BooleanField({ initial: false }),
			}),
			specials: entry({
				id: new f.StringField({ initial: () => foundry.utils.randomID() }),
				name: text(),
				description: text(),
			}),
		};
	}
}
