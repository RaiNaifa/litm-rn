import { getRollRote } from "../item/rote/rote-roll.js";
import {
	resolveStoryTheme,
	storyStatuses,
} from "../item/storytheme/statuses.js";
import {
	clearCommonSelection,
	commonRevision,
	commonSelection,
	commonState,
	fixedDirection,
	groupSelected,
	heroRef,
	initialDirection,
	pendingCommonEdit,
	setCommonState,
	toggleRollTag,
} from "../system/common-roll.js";
import { isSceneActorHidden } from "../system/scene-actor-visibility.js";
import { SharedStorage } from "../system/shared-storage.js";
import { Sockets } from "../system/sockets.js";
import {
	dispatch,
	getActorFellowshipId,
	getActorTokenId,
	getFellowshipActors,
	getOwningDocument,
	getOwningWindow,
	localize as t,
} from "../utils.js";
import { requestBackgroundRender } from "./background-render.js";
const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const { fromUuidSync } = foundry.utils;

const isSceneSelectionRef = (ref) =>
	ref === "scene" || ref?.startsWith("scene:");
const getSceneForSelectionRef = (ref) => {
	if (ref?.startsWith("scene:"))
		return game.scenes?.get(ref.slice("scene:".length)) ?? null;
	return ref === "scene" ? canvas.scene : null;
};
const currentSceneSelectionRef = () =>
	canvas.scene?.id ? `scene:${canvas.scene.id}` : "scene";
const hasVisibleRoteHTML = (value) => {
	if (!value?.trim()) return false;
	const container = document.createElement("div");
	container.innerHTML = value;
	return Boolean(
		container.textContent?.trim() ||
			container.querySelector(
				"img, svg, video, audio, iframe, canvas, object, embed",
			),
	);
};

export class LitmRollDialog extends HandlebarsApplicationMixin(ApplicationV2) {
	static #instances = new Set();
	#executingCamp = false;
	#campApproval = { state: "draft", power: null, userId: "" };

	/** Refresh the conditional tab as soon as the shared session changes. */
	static refreshCampTabs() {
		for (const dialog of this.#instances)
			if (dialog.rendered && !dialog.#executingCamp)
				requestBackgroundRender(dialog);
	}

	/** Select the current hero's Camp tab in the normal roll window. */
	selectCamp() {
		const camp = game.litm.CampDialog.rollContext(this.actorId);
		if (!camp || this.#executingCamp) return false;
		this.#setCamp(camp);
		this._currentTab = "detailed";
		this._sourceTab = "hero";
		this.type = "tracked";
		this._subtab = "";
		return true;
	}

	#setCamp(camp) {
		if (
			camp?.sessionId !== this.camp?.sessionId ||
			camp?.phaseIndex !== this.camp?.phaseIndex
		)
			this.#campApproval = { state: "draft", power: null, userId: "" };
		this.camp = camp ?? null;
	}

	get #campBlocked() {
		return !game.user.isGM && !this.#matchesApproval();
	}

	async #executeCamp(execute) {
		if (this.#executingCamp || !this.camp || this.#campBlocked) return;
		const { camp, actorId, totalPower: power } = this;
		const service = game.litm.CampDialog;
		this.#executingCamp = true;
		let token;
		try {
			token = await service.claimRoll(camp, actorId, power);
			if (
				!token ||
				this.actorId !== actorId ||
				this.camp !== camp ||
				this.#campBlocked ||
				this.totalPower !== power
			) {
				ui.notifications.warn(t("Litm.camp.unavailable"));
				return;
			}
			const message = await execute({ token, camp, actorId, power });
			if (message?.id) token = null;
			return message;
		} finally {
			if (
				token &&
				!game.messages.some(
					(m) => m.flags?.["litm-rn"]?.campAction?.token === token,
				)
			)
				await service.recordAction(camp, actorId, null, token);
			this.#executingCamp = false;
			this.#setCamp(null);
			if (this.rendered) this.render();
		}
	}

	static #pendingGroupRequest(fellowshipId) {
		if (!fellowshipId) return null;
		const request = game.items
			.get(fellowshipId)
			?.getFlag("litm-rn", "groupRollRequest");
		if (!request) return null;
		// A player can complete the roll while the Narrator is offline.
		const completed = game.messages.some((message) =>
			message.rolls?.some(
				(roll) => roll.options?.groupRequestId === request.id,
			),
		);
		return completed ? null : request;
	}

	/** Close the requested group view on each participating client. */
	static finishGroupRoll(fellowshipId, requestId, { cancelled = false } = {}) {
		const fellowship = game.items.get(fellowshipId);
		const current = fellowship?.getFlag("litm-rn", "groupRollRequest");
		if (
			current &&
			current.id !== requestId &&
			this.#pendingGroupRequest(fellowshipId)
		)
			return false;
		if (
			!cancelled &&
			current &&
			current.id === requestId &&
			game.user.isGM &&
			game.users.activeGM?.id === game.user.id
		) {
			void fellowship.unsetFlag("litm-rn", "groupRollRequest");
		}
		for (const dialog of this.#instances) {
			if (getActorFellowshipId(dialog.actor) !== fellowshipId) continue;
			dialog._groupApproval = { state: "draft", power: null, userId: "" };
			if (dialog._currentTab === "group" && !(cancelled && game.user.isGM)) {
				dialog._currentTab = "quick";
				dialog._sourceTab = "hero";
				dialog._subtab = "";
				dialog.type = "quick";
				if (!cancelled && dialog.rendered) {
					void dialog.close();
					continue;
				}
			}
			if (dialog.rendered) void dialog.render();
		}
		return true;
	}

	/** Withdraw a pending request without clearing anyone's selected tags. */
	static async cancelGroupRequest(fellowshipId, requestId) {
		if (
			!game.user.isGM ||
			!requestId ||
			this.#pendingGroupRequest(fellowshipId)?.id !== requestId
		)
			return;
		await game.items.get(fellowshipId).unsetFlag("litm-rn", "groupRollRequest");
		this.finishGroupRoll(fellowshipId, requestId, { cancelled: true });
		Sockets.dispatch("cancelGroupRoll", { fellowshipId, requestId });
	}

	/** Apply shared group controls to the open fellowship roll on this client. */
	static updateGroupControls(data) {
		for (const dialog of this.#instances) {
			if (!dialog.rendered || dialog._currentTab !== "group") continue;
			if (getActorFellowshipId(dialog.actor) !== data.fellowshipId) continue;
			dialog.receiveUpdate({ ...data, actorId: dialog.actorId });
		}
	}

	/** Open a requested group roll for an owned fellowship hero. */
	static receiveGroupRequest(data) {
		if (
			game.user.isGM ||
			!data.id ||
			this.#pendingGroupRequest(data.fellowshipId)?.id !== data.id
		)
			return;
		const members = getFellowshipActors(data.fellowshipId).filter(
			(actor) => actor.type === "character" && actor.isOwner,
		);
		const opened = [...this.#instances].filter(
			(dialog) =>
				dialog.rendered &&
				!dialog.camp &&
				members.some((actor) => actor.id === dialog.actorId),
		);
		const actor =
			members.find((member) => member.id === game.user.character?.id) ??
			members[0];
		if (!actor) return;

		const update = {
			...data,
			currentTab: "group",
			subtab: "",
			type: "quick",
			rollApproval: {
				state: "approved",
				power: data.power,
				userId: data.userId,
			},
		};
		if (opened.length) {
			for (const dialog of opened) {
				dialog.receiveUpdate({ ...update, actorId: dialog.actorId });
				dialog.render({ force: true });
			}
		} else {
			actor.sheet.updateRollDialog({ ...update, actorId: actor.id });
			actor.sheet.renderRollDialog();
		}
	}

	static DEFAULT_OPTIONS = {
		classes: ["litm", "litm--roll"],
		position: { width: 830, height: 650 },
		window: {
			resizable: true,
		},
		form: { submitOnChange: false },
	};

	static PARTS = {
		main: {
			template: "systems/litm-rn/templates/apps/roll-dialog.html",
			scrollable: [
				".litm--roll-tab-body",
				".litm--roll-selected-tags",
				".litm--roll-group-selected",
				".litm--roll-columns",
			],
		},
	};

	static create({ actorId, speaker, shouldRoll, type, title, id }) {
		return new LitmRollDialog(actorId, {
			speaker,
			shouldRoll,
			type,
			title,
			id,
		});
	}

	// ── Preserve scroll across re-renders ──

	async render(renderOptions = {}, legacyOptions = {}) {
		if (!game.user.isGM && !this.camp && !this.rendered) {
			const request = LitmRollDialog.#pendingGroupRequest(
				getActorFellowshipId(this.actor),
			);
			if (
				request &&
				this.actor?.isOwner &&
				this._restoredRequestId !== request.id
			) {
				this._restoredRequestId = request.id;
				this.receiveUpdate({
					...request,
					actorId: this.actorId,
					currentTab: "group",
					subtab: "",
					type: "quick",
					rollApproval: {
						state: "approved",
						power: request.power,
						userId: request.userId,
					},
				});
			} else if (!request && this._currentTab === "group") {
				this._currentTab = "quick";
				this._groupApproval = { state: "draft", power: null, userId: "" };
			}
		}
		const options =
			typeof renderOptions === "boolean"
				? { ...legacyOptions, force: renderOptions }
				: renderOptions;
		if (this.rendered && !options.force && !options.litmScheduled)
			return requestBackgroundRender(this, options);
		LitmRollDialog.#instances.add(this);
		this.#registerUpdateHooks();
		game.tooltip?.deactivate?.();
		const result = await super.render(options);
		const titleElement = this.element?.querySelector(".window-title");
		if (titleElement) titleElement.textContent = this.title;
		return result;
	}

	/** Open the GM roll dialog with tabs for all fellowship characters, or toggle if already open */
	static toggleGmDialog(fellowshipId) {
		if (!game.user.isGM) return;
		const selected = canvas.tokens?.controlled?.find(
			(token) => token.actor?.type === "character",
		)?.actor;
		if (selected) return selected.sheet.renderRollDialog({ toggle: true });
		if (game.litm?.gmRollDialog?.rendered) {
			game.litm.gmRollDialog.close();
			game.litm.gmRollDialog = null;
			return;
		}
		const selectedId =
			fellowshipId || game.settings.get("litm-rn", "selectedFellowship");
		if (game.items.get(selectedId)?.type !== "fellowship") {
			const exists = game.items.some((item) => item.type === "fellowship");
			ui.notifications.warn(
				exists
					? "Litm.ui.select-fellowship-help"
					: "Litm.ui.create-fellowship-help",
				{ localize: true },
			);
			return;
		}
		const member = getFellowshipActors(selectedId).find(
			(actor) => actor.type === "character",
		);
		if (!member) {
			ui.notifications.warn("Litm.ui.add-heroes-for-rolls", { localize: true });
			return;
		}
		this.openForGm(member.id, { group: true });
	}

	static roll({
		actorId,
		tags = [],
		title,
		type,
		rollTypeLabel = "",
		speaker,
		modifier = 0,
		might = 0,
		tradeMode = "",
		participants = null,
		fellowshipId = null,
		sacrifice = null,
		isGroup = false,
		groupRequestId = null,
		campBonus = 0,
		campLabel = "",
		campFellowshipId = null,
		isCampAction = false,
		campAction = null,
		rote = null,
	}) {
		if (isCampAction && !campAction?.token) return;
		const {
			burntTags,
			powerTags,
			weaknessTags,
			positiveStatuses,
			negativeStatuses,
			crispyTags,
			heroWeaknessTags,
		} = LitmRollDialog.#filterTags(tags);
		const sharedActorNames = Object.fromEntries(
			tags
				.filter((tag) => tag.senderActorId)
				.map((tag) => [
					tag.senderActorId,
					game.actors.get(tag.senderActorId)?.name || tag.senderName || "",
				]),
		);

		const {
			burntValue,
			powerValue,
			weaknessValue,
			positiveStatusValue,
			negativeStatusValue,
			totalPower,
		} = game.litm.methods.calculatePower({
			burntTags,
			powerTags,
			weaknessTags,
			positiveStatuses,
			negativeStatuses,
			crispyTags,
			heroWeaknessTags,
			modifier: Number(modifier) || 0,
			might: Number(might) || 0,
		});

		let spendPower = totalPower;
		let rollPower = totalPower;
		let tradeModifier = 0;
		if (type === "tracked" && tradeMode === "caution") {
			tradeModifier = -1;
			rollPower = totalPower - 1;
			spendPower = Math.max(totalPower, 1) + 1;
		} else if (type === "tracked" && tradeMode === "hedge") {
			tradeModifier = 1;
			rollPower = totalPower + 1;
			spendPower = Math.max(totalPower - 1, 1);
		}

		const formula =
			type === "sacrifice"
				? "2d6 + @modifier"
				: typeof CONFIG.litm.roll.formula === "function"
					? CONFIG.litm.roll.formula({
							burntTags,
							powerTags,
							weaknessTags,
							positiveStatuses,
							negativeStatuses,
							crispyTags,
							heroWeaknessTags,
							burntValue,
							powerValue,
							weaknessValue,
							positiveStatusValue,
							negativeStatusValue,
							totalPower: rollPower,
							actorId,
							type,
							title,
							modifier,
							might,
							tradeMode,
							tradeModifier,
						})
					: CONFIG.litm.roll.formula ||
						"2d6 + (@burntValue + @powerValue + @positiveStatusValue - @weaknessValue - @negativeStatusValue + @modifier + @might + @tradeModifier)";

		// Calculate per-participant power breakdown
		if (participants) {
			for (const p of participants) {
				const pf = LitmRollDialog.#filterTags(p.tags);
				const pp = game.litm.methods.calculatePower({
					burntTags: pf.burntTags,
					powerTags: pf.powerTags,
					weaknessTags: pf.weaknessTags,
					positiveStatuses: pf.positiveStatuses,
					negativeStatuses: pf.negativeStatuses,
					crispyTags: pf.crispyTags,
					heroWeaknessTags: pf.heroWeaknessTags,
					modifier: 0,
					might: 0,
				});
				p.burntValue = pp.burntValue;
				p.powerValue = pp.powerValue;
				p.weaknessValue = pp.weaknessValue;
				p.positiveStatusValue = pp.positiveStatusValue;
				p.negativeStatusValue = pp.negativeStatusValue;
				p.subtotal = pp.totalPower;
				// Add categorized sub-arrays for display
				p.burntTags = pf.burntTags;
				p.powerTags = pf.powerTags;
				p.weaknessTags = pf.weaknessTags;
				p.positiveStatuses = pf.positiveStatuses;
				p.negativeStatuses = pf.negativeStatuses;
			}
		}

		const roll = new game.litm.LitmRoll(
			formula,
			{
				burntValue,
				powerValue,
				positiveStatusValue,
				weaknessValue,
				negativeStatusValue,
				modifier: Number(modifier) || 0,
				might: Number(might) || 0,
				tradeModifier,
				tradeMode,
			},
			{
				actorId,
				title,
				type,
				rollTypeLabel,
				burntTags,
				powerTags,
				weaknessTags,
				positiveStatuses,
				negativeStatuses,
				crispyTags,
				heroWeaknessTags,
				speaker,
				totalPower: rollPower,
				spendPower,
				modifier,
				displayModifier: (Number(modifier) || 0) - (Number(campBonus) || 0),
				campBonus: Number(campBonus) || 0,
				campLabel,
				campFellowshipId,
				isCampAction,
				might,
				tradeMode,
				participants,
				sharedActorNames,
				fellowshipId,
				sceneId: canvas.scene?.id ?? null,
				rollId: foundry.utils.randomID(),
				commonRevision: commonRevision(),
				tokenId: getActorTokenId(actorId, speaker?.token),
				targetIds: [...(game.user.targets ?? [])].map((token) => token.id),
				sacrifice,
				groupRequestId,
				isGroup,
				rote: isGroup ? null : rote,
			},
		);

		const flavor =
			rollTypeLabel ||
			(type === "sacrifice"
				? t("Litm.ui.subtab-sacrifice")
				: type === "reaction" || type === "mitigate"
					? t("Litm.ui.roll-reaction")
					: type === "tracked"
						? t("Litm.ui.roll-tracked")
						: t("Litm.ui.roll-quick"));

		return roll
			.toMessage({
				speaker:
					isGroup && game.user.isGM
						? { alias: game.user.name, actor: null, token: null, scene: null }
						: speaker,
				flavor,
				flags: {
					"litm-rn": {
						...(isCampAction
							? {
									campAction: {
										...campAction,
										method: "roll",
										power: rollPower,
									},
								}
							: {}),
						...(rote
							? {
									roteAutomation: {
										rollId: roll.litm.rollId,
										actorId,
										roteUuid: rote.uuid,
										ref: rote.ref,
										tagId: rote.tagId,
									},
								}
							: {}),
					},
				},
			})
			.then(async (res) => {
				if (!isGroup) Sockets.dispatch("clearRollApproval", { actorId });
				if (game.user.isGM) {
					if (roll.litm.commonRevision)
						await clearCommonSelection(roll.litm.commonRevision);
					const automation = await game.litm.runRoteAutomation?.({
						actorId,
						roteUuid: rote?.uuid,
						roteRef: rote?.ref,
						roteTagId: rote?.tagId,
						rollId: roll.litm.rollId,
						mode: "roll",
						rollType: type,
						outcome: roll.outcome?.label,
						totalPower: roll.litm.totalPower,
						isCampAction,
						sceneId: roll.litm.sceneId,
						initiatorId: game.user.id,
						messageId: res?.id,
						tokenId: roll.litm.tokenId,
						targetIds: roll.litm.targetIds,
					});
					const report = await game.litm.LitmRoll.postRollProcessing(roll);
					report.failed += automation?.failed ?? 0;
					if (report?.failed > 0) {
						ui.notifications.warn(t("Litm.ui.post-roll-partial-failure"));
					}
				} else {
					await Sockets.requestPostRollProcessing({
						...roll.litm,
						messageId: res?.id,
						_total: roll.total,
						_outcome: roll.outcome?.label ?? null,
					});
				}
				if (isGroup && fellowshipId) {
					game.litm.resetGroupRollSelections(fellowshipId, {
						requestId: groupRequestId,
					});
					return res;
				}
				const actor = res.rolls[0]?.actor ?? game.actors.get(actorId);
				actor?.sheet.resetRollDialog();
				const gmDialog = game.litm?.gmRollDialog;
				if (
					gmDialog instanceof LitmRollDialog &&
					gmDialog.actorId === actorId
				) {
					await gmDialog.reset();
				}
				Sockets.dispatch("resetRollDialog", { actorId });
				return res;
			});
	}

	static calculatePower(tags) {
		const burntValue = tags.burntTags.length * 3;
		const powerValue = tags.powerTags.length;
		const weaknessValue = tags.weaknessTags.length;

		const positiveStatusValue = tags.positiveStatuses.reduce(
			(a, t) => a + (Number.parseInt(t.value) || 0),
			0,
		);
		const negativeStatusValue = tags.negativeStatuses.reduce(
			(a, t) => a + (Number.parseInt(t.value) || 0),
			0,
		);
		const modifier = Number(tags.modifier) || 0;
		const might = Number(tags.might) || 0;

		const totalPower =
			burntValue +
			powerValue +
			positiveStatusValue -
			weaknessValue -
			negativeStatusValue +
			modifier +
			might;

		return {
			burntValue,
			powerValue,
			weaknessValue,
			positiveStatusValue,
			negativeStatusValue,
			totalPower,
			modifier,
			might,
		};
	}

	static #filterTags(entries) {
		const tags = entries.filter((tag) => tag.state);
		const burntTags = tags.filter((t) => t.state === "burned");
		const powerTags = tags.filter(
			(t) =>
				t.type &&
				t.type !== "crispy" &&
				t.type !== "status" &&
				t.type !== "might" &&
				t.type !== "limit" &&
				t.state === "positive",
		);
		const weaknessTags = tags.filter(
			(t) =>
				t.type !== "status" &&
				t.type !== "might" &&
				t.type !== "limit" &&
				t.state === "negative",
		);
		const crispyTags = tags.filter(
			(t) =>
				t.type === "crispy" ||
				t.type === "hero" ||
				t.type === "powerCrispy" ||
				t.type === "themeCrispy" ||
				t.isCrispy,
		);
		const heroWeaknessTags = tags.filter(
			(t) => t.type === "hero" && t.state === "negative",
		);
		const positiveStatuses = tags.filter(
			(t) =>
				(t.type === "status" || t.type === "might") && t.state === "positive",
		);
		const negativeStatuses = tags.filter(
			(t) =>
				(t.type === "status" || t.type === "might") && t.state === "negative",
		);

		return {
			burntTags,
			powerTags,
			weaknessTags,
			positiveStatuses,
			negativeStatuses,
			crispyTags,
			heroWeaknessTags,
		};
	}

	/** @type {Map<string, object>} Per-actor state (modifier, might, tradeMode); tabs/subtabs are global */
	static #actorStates = new Map();

	_modifier = 0;
	_might = 0;
	_tradeMode = "";
	_currentTab = "quick";
	_sourceTab = "hero";
	_tooltipEl = null;
	_roteTooltipEls = [];
	_sacrificeSyncTimeout = null;
	_sacrificeAchievementEditing = false;
	_storyTagsHookId = null;
	_subtab = ""; // "" | "sacrifice" | "reaction"
	_sacrifice = {
		level: "painful",
		themeId: "",
		statusName: "",
		achievement: "",
		state: "draft",
		proposerId: "",
	};
	_personalApproval = { state: "draft", power: null, userId: "" };
	_groupApproval = { state: "draft", power: null, userId: "" };

	get _rollApproval() {
		if (this.camp) return this.#campApproval;
		return this._currentTab === "group"
			? this._groupApproval
			: this._personalApproval;
	}

	set _rollApproval(value) {
		if (this.camp) {
			this.#campApproval = value;
			return;
		}
		if (this._currentTab === "group") this._groupApproval = value;
		else this._personalApproval = value;
	}
	_selectedRoteKey = "";
	_roteCandidates = [];

	constructor(actorId, options = {}) {
		const {
			speaker,
			shouldRoll,
			type,
			title: _legacyTitle,
			id,
			camp,
			...appOptions
		} = options;
		void _legacyTitle;
		super(appOptions);

		this.actorId = actorId;
		this.speaker =
			speaker ||
			CONFIG.ChatMessage.documentClass.getSpeaker({ actor: this.actor });
		this.type = type || "quick";
		this.camp = camp || null;
		LitmRollDialog.#instances.add(this);
		if (this.camp) {
			this._currentTab = "detailed";
			this._sourceTab = "hero";
		}

		this.#registerUpdateHooks();
	}

	#registerUpdateHooks() {
		this._membershipHookId ??= Hooks.on("updateItem", (item, changes) => {
			if (item.type === "fellowship" && changes.system?.members)
				requestBackgroundRender(this);
		});
		if (this._storyTagsHookId == null) {
			this._storyTagsHookId = Hooks.on("litmStoryTagsUpdated", () => {
				requestBackgroundRender(this);
			});
		}
		if (this._selectionHookId == null) {
			this._selectionHookId = Hooks.on("litmRollSelectionUpdated", () => {
				requestBackgroundRender(this);
			});
		}
		if (this._roteHookId == null) {
			this._roteHookId = Hooks.on("litmRoteRollUpdated", () => {
				requestBackgroundRender(this);
			});
		}
	}

	async close(options) {
		this.#saveState();
		clearTimeout(this._sacrificeSyncTimeout);
		game.tooltip?.deactivate?.();
		this._cleanupTooltip();
		this.#cleanupRoteTooltips();
		if (this._storyTagsHookId !== undefined) {
			Hooks.off("litmStoryTagsUpdated", this._storyTagsHookId);
			this._storyTagsHookId = undefined;
		}
		if (this._selectionHookId !== undefined) {
			Hooks.off("litmRollSelectionUpdated", this._selectionHookId);
			this._selectionHookId = undefined;
		}
		if (this._roteHookId !== undefined) {
			Hooks.off("litmRoteRollUpdated", this._roteHookId);
			this._roteHookId = undefined;
		}
		if (this._membershipHookId != null) {
			Hooks.off("updateItem", this._membershipHookId);
			this._membershipHookId = null;
		}
		LitmRollDialog.#instances.delete(this);
		return super.close(options);
	}

	/** Route a remote state update to every matching roll-dialog instance. */
	static receiveRemoteUpdate(data, { foreground = false } = {}) {
		let matched = 0;
		for (const dialog of this.#instances) {
			if (foreground && game.user.isGM && dialog !== game.litm?.gmRollDialog)
				continue;
			if (foreground && dialog.actorId !== data.actorId) continue;
			if (data.camp && dialog.actorId !== data.actorId) continue;
			if (dialog.actorId !== data.actorId && dialog !== game.litm?.gmRollDialog)
				continue;
			if (!foreground && Boolean(dialog.camp) !== Boolean(data.camp)) continue;
			if (
				!foreground &&
				data.camp &&
				(dialog.camp?.sessionId !== data.camp.sessionId ||
					dialog.camp?.phaseIndex !== data.camp.phaseIndex)
			)
				continue;
			dialog.receiveUpdate(data);
			if (foreground) dialog.render({ force: true });
			matched += 1;
		}
		return matched;
	}

	get title() {
		const base = t("Litm.ui.roll-title");
		return `${base}: ${this.rollTypeLabel}`;
	}

	/** Return the localized label for the currently selected roll type. */
	get rollTypeLabel() {
		if (this.camp) return t("Litm.camp.roll-label");
		if (this._subtab === "sacrifice") return t("Litm.ui.subtab-sacrifice");
		if (this._subtab === "reaction") return t("Litm.ui.subtab-reaction");
		if (this._currentTab === "group") return t("Litm.ui.roll-group");
		if (this._currentTab === "detailed" || this.type === "tracked")
			return t("Litm.ui.roll-tracked");
		return t("Litm.ui.roll-quick");
	}

	get actor() {
		return game.actors.get(this.actorId);
	}

	/** Returns the actor's selection Map: Map<ref, Map<tagId, string>> */
	#getSelection() {
		return game.litm?.rollSelection?.get(this.actorId) ?? new Map();
	}

	/** Returns the tagId→state Map for a given ref within this actor's selection */
	#getRefMap(ref) {
		return this.#getSelection().get(ref) ?? new Map();
	}

	/** Returns the GM's ref map: Map<tagId, string> */
	#getGmRefMap(ref) {
		if (!game.user.isGM || !game.litm?.gmRollSelection) return new Map();
		return (
			game.litm.gmRollSelection
				.get(getActorFellowshipId(this.actor))
				?.get(ref) ?? new Map()
		);
	}

	/** Gets state for a tag in its ref, or empty string */
	#tagState(id, ref) {
		return this.#getRefMap(ref).get(id) || "";
	}

	/** Gets GM's state for a tag in its ref, or empty string */
	#gmTagState(id, ref) {
		return this.#getGmRefMap(ref).get(id) || "";
	}

	/** Returns states string for a tag type (matches old #getTagStates) */
	#statesForType(type, toBurn, isHindering, isCrispy) {
		const stripBurned = (states) =>
			isCrispy ? states.replace(",burned", "") : states;
		switch (type) {
			case "themeCrispy":
			case "powerCrispy":
				return { state: "positive", states: ",positive" };
			case "powerTag":
			case "themeTag":
				return {
					state: toBurn ? "burned" : "positive",
					states: stripBurned(",positive,burned"),
				};
			case "weaknessTag":
			case "weaknessStoryTag":
				return { state: "negative", states: ",negative" };
			case "crispy":
			case "hero":
				return {
					state: game.user.isGM ? "negative" : "positive",
					states: ",negative,positive",
				};
			case "status":
			case "might":
				return {
					state: game.user.isGM || isHindering ? "negative" : "positive",
					states: ",negative,positive",
				};
			default:
				return {
					state:
						isHindering || (game.user.isGM && !toBurn)
							? "negative"
							: toBurn
								? "burned"
								: "positive",
					states: stripBurned(",negative,positive,burned"),
				};
		}
	}

	/** Enrich a tag with current roll state and states string */
	#enrichTag(tag, ref, toBurn, useGmSelection = false) {
		const state = useGmSelection
			? this.#gmTagState(tag.id, ref)
			: this.#tagState(tag.id, ref);
		const sharedState = commonState(ref, tag.id);
		const groupId =
			this._currentTab === "group" ? getActorFellowshipId(this.actor) : null;
		const groupState = groupId
			? game.litm?.gmRollSelection?.get(groupId)?.get(ref)?.get(tag.id)
			: undefined;
		const { states } = this.#statesForType(
			tag.type,
			toBurn,
			tag.isHindering,
			tag.isCrispy,
		);
		// Normalize status value
		let value = tag.value;
		if (tag.values && (tag.type === "status" || typeof value === "boolean")) {
			const lastIdx = tag.values.findLastIndex((v) => !!v);
			value = lastIdx >= 0 ? lastIdx + 1 : 0;
		}
		// Compute might value CSS class and icon URL
		let _mightValClass = "";
		let _mightIconUrl = "";
		if (tag.type === "might") {
			const mv = Number(value) || 0;
			if (mv === 0) {
				_mightValClass = "litm--might-val-origin";
				_mightIconUrl =
					"systems/litm-rn/assets/media/icons/origin-color_litm_btn_active.svg";
			} else if (mv === 6) {
				_mightValClass = "litm--might-val-greatness";
				_mightIconUrl =
					"systems/litm-rn/assets/media/icons/greatness-color_litm_btn_active.svg";
			} else {
				_mightValClass = "litm--might-val-adventure";
				_mightIconUrl =
					"systems/litm-rn/assets/media/icons/adventure-color_litm_btn_active.svg";
			}
		}
		return {
			...tag,
			value,
			state: sharedState ?? groupState ?? state,
			fixedDirection: fixedDirection(tag.type),
			states,
			_ref: ref,
			_gmSelected: groupState !== undefined || sharedState !== undefined,
			actorRef: tag.actorRef || ref,
			_mightValClass,
			_mightIconUrl,
		};
	}

	/** Resolve actor from a UUID-string ref */
	#resolveRefActor(ref) {
		let actor = game.actors.get(ref);
		if (!actor) {
			try {
				actor = fromUuidSync(ref);
			} catch (_) {
				/* no-op */
			}
		}
		if (!actor && ref.includes(":")) {
			const baseRef = ref.substring(0, ref.lastIndexOf(":"));
			try {
				actor = fromUuidSync(baseRef);
			} catch (_) {
				/* no-op */
			}
		}
		if (actor?.documentName === "Token") return actor.actor ?? null;
		return actor?.documentName === "Actor" ? actor : null;
	}

	/** Find a tag on a linked world Story Theme by its roll-selection ref. */
	#findStoryThemeTag(id, ref) {
		if (!ref?.startsWith("story-theme-")) return null;
		const item = resolveStoryTheme(ref);
		if (!item || item.type !== "story") return null;
		const status = storyStatuses(item).find((entry) => entry.id === id);
		if (status) return status;
		const system = item.system;
		const tag = system?.allTags?.find((t) => t.id === id);
		if (!tag) return null;
		const source =
			tag instanceof foundry.abstract.DataModel ? tag.toObject() : { ...tag };
		if (system.themeTag?.id === id)
			return { ...source, type: "themeTag", isHindering: false };
		if (system.powerTags?.some((t) => t.id === id))
			return { ...source, type: "powerTag", isHindering: false };
		return { ...source, type: "weaknessStoryTag", isHindering: true };
	}

	/** Find an accepted tag shared specifically with the target actor. */
	#getSharedTag(targetActorId, tagId) {
		return game.litm?.getAcceptedSharedTag?.(targetActorId, tagId) ?? null;
	}

	/** Get all selected tags from all participants for the group tab.
	 * Returns { tags: flatTag[], participants: participantEntry[] }
	 */
	#getAllGroupTags(includePrepared = false) {
		const fellowshipId = getActorFellowshipId(this.actor);
		const heroes =
			includePrepared || LitmRollDialog.#pendingGroupRequest(fellowshipId)
				? getFellowshipActors(fellowshipId).filter(
						(a) => a.type === "character",
					)
				: [];
		const selected = this.#buildGroupSelected(fellowshipId, heroes);
		const participants = [];
		const add = (entries, details) => {
			const tags = entries.filter((tag) => tag.state);
			if (tags.length)
				participants.push({ actorId: null, img: null, ...details, tags });
		};
		for (const hero of selected.heroes) {
			add(hero.tags, { actorId: hero.id, name: hero.name, img: hero.img });
		}
		add(selected.fellowship, {
			name: t("Litm.other.fellowship"),
			isFellowship: true,
		});
		add(selected.story, { name: t("Litm.ui.story-column"), isGM: true });
		return { tags: participants.flatMap((entry) => entry.tags), participants };
	}

	/** Show each shared tag once, including when its value is temporarily disabled. */
	#selectedEntries(sel, actor, kind) {
		const tags = this.#resolveSelection(sel, actor, kind === "common").filter(
			(tag) => kind === "common" || commonState(tag._ref, tag.id) === undefined,
		);
		for (const tag of tags) {
			tag._selectionKind = kind;
			tag._gmSelected = kind !== "actor";
			tag._canRemove = game.user.isGM || kind !== "actor" || actor.isOwner;
			tag.displayName = this.#maskTagName(tag);
			if (kind === "actor") {
				tag._selectionActorId = actor.id;
				tag.actorId = actor.id;
			} else if (
				tag._ref.includes(".") &&
				!tag._ref.startsWith("story-theme-")
			) {
				tag.actorId = this.#resolveRefActor(tag._ref)?.id;
			}
		}
		return tags;
	}

	#getAllSelectedTags() {
		return [
			...this.#selectedEntries(this.#getSelection(), this.actor, "actor"),
			...this.#selectedEntries(commonSelection(), this.actor, "common"),
		];
	}

	#resolveSelection(sel, actor, common) {
		const tags = [];
		if (!actor || !sel) return tags;

		for (const [ref, tagMap] of sel.entries()) {
			if (tagMap.size === 0) continue;

			if (ref === "fellowship") {
				const fellow = actor.system?.fellowship;
				const resolvedIds = new Set();
				for (const ft of fellow?.system?.allTags ?? []) {
					if (tagMap.has(ft.id)) {
						resolvedIds.add(ft.id);
						const enriched = this.#enrichTag(
							ft instanceof foundry.abstract.DataModel
								? ft.toObject()
								: { ...ft },
							ref,
						);
						enriched.state = tagMap.get(ft.id);
						tags.push(enriched);
					}
				}
				for (const [tagId, state] of tagMap) {
					if (resolvedIds.has(tagId)) continue;
					if (common) {
						// The rolling hero can belong to another fellowship.
						const source = game.items.find(
							(item) =>
								item.type === "fellowship" &&
								item.system.allTags.some((tag) => tag.id === tagId),
						);
						const tag = source?.system.allTags.find(
							(entry) => entry.id === tagId,
						);
						if (tag) {
							const entry = this.#enrichTag(
								tag.toObject?.() ?? { ...tag },
								ref,
							);
							entry.state = state;
							entry.sourceFellowshipId = source.id;
							tags.push(entry);
						}
						continue;
					}
					const sharedTag = this.#getSharedTag(actor.id, tagId);
					if (!sharedTag) continue;
					const enriched = this.#enrichTag(sharedTag, ref);
					enriched.state = state;
					enriched.displayName = this.#maskTagName(sharedTag);
					tags.push(enriched);
				}
			} else if (ref === "story") {
				try {
					const storyConfig = SharedStorage.readStoryConfig() || {};
					for (const st of storyConfig.tags || []) {
						if (tagMap.has(st.id)) {
							const e = this.#enrichTag({ ...st }, ref);
							e.state = tagMap.get(st.id);
							tags.push(e);
						}
					}
				} catch (_) {
					/* no-op */
				}
			} else if (isSceneSelectionRef(ref)) {
				try {
					const sceneConfig =
						SharedStorage.readSceneConfig(getSceneForSelectionRef(ref)) || {};
					for (const sc of sceneConfig.tags || []) {
						if (tagMap.has(sc.id)) {
							const e = this.#enrichTag({ ...sc }, ref);
							e.state = tagMap.get(sc.id);
							tags.push(e);
						}
					}
				} catch (_) {
					/* no-op */
				}
			} else if (ref === "camp" && this.camp) {
				const session = game.litm?.CampDialog?.getSession?.(
					this.camp.fellowshipId,
				);
				for (const [id, state] of tagMap.entries()) {
					const srcTag = session?.campsite?.tags?.find((tag) => tag.id === id);
					if (!srcTag) continue;
					const enriched = this.#enrichTag({ ...srcTag }, ref);
					enriched.state = state;
					tags.push(enriched);
				}
			} else if (ref.startsWith("story-theme-")) {
				for (const [id, state] of tagMap.entries()) {
					const srcTag = this.#findStoryThemeTag(id, ref);
					if (!srcTag) continue;
					const e = this.#enrichTag(srcTag, ref);
					e.state = state;
					tags.push(e);
				}
			} else {
				// Actor ref: search the resolved actor (self or another character)
				const refActor = this.#resolveRefActor(ref);
				if (!refActor) continue;
				for (const [id, state] of tagMap.entries()) {
					const srcTag = this.#findTagOnActor(id, refActor);
					if (srcTag) {
						const e = this.#enrichTag({ ...srcTag }, ref);
						e.state = state;
						tags.push(e);
					}
				}
			}
		}

		return tags;
	}

	async #rollRoteCandidates(tags, { fresh = false } = {}) {
		if (this._currentTab === "group" || this._subtab === "sacrifice") return [];
		const eligible = tags.filter(
			(tag) =>
				["themeTag", "powerTag"].includes(tag.type) &&
				["positive", "burned"].includes(tag.state) &&
				!tag.isScratched &&
				tag.id &&
				tag._ref,
		);
		const resolved = await Promise.all(
			eligible.map(async (tag) => {
				const rote = await getRollRote(tag._ref, tag.id, {
					fresh,
					actorId: this.actorId,
				});
				return rote
					? {
							...rote,
							tagId: tag.id,
							ref: tag._ref,
							key: `${tag._ref}::${tag.id}`,
						}
					: null;
			}),
		);
		return resolved.filter(Boolean);
	}

	async #displayRollRote(rote, { full = false } = {}) {
		const enrich = (html) =>
			foundry.applications.ux.TextEditor.implementation.enrichHTML(html || "", {
				secrets: false,
			});
		const descriptionHTML = await enrich(rote.description);
		const hasDescription = hasVisibleRoteHTML(descriptionHTML);
		const hasPowerHelping = Boolean(rote.powerHelping?.trim());
		const hasPowerHindering = Boolean(rote.powerHindering?.trim());
		const hasPower = hasPowerHelping || hasPowerHindering;
		let effects;
		let consequences;
		if (full) {
			effects = (
				await Promise.all(
					(rote.effects ?? []).map(async (effect) => ({
						...effect,
						typeLabel: t(`Litm.rote.types.${effect.type}`),
						descriptionHTML: await enrich(effect.description),
					})),
				)
			).filter((effect) => hasVisibleRoteHTML(effect.descriptionHTML));
			consequences = (
				await Promise.all(
					(rote.consequences ?? []).map((value) => enrich(value)),
				)
			).filter(hasVisibleRoteHTML);
		}
		return {
			...rote,
			selected: this._selectedRoteKey === rote.key,
			descriptionHTML: hasDescription ? descriptionHTML : "",
			...(full ? { effects, consequences } : {}),
			hasDescription,
			hasPractitioners: Boolean(rote.practitioners?.trim()),
			hasPower,
			hasPowerHelping,
			hasPowerHindering,
			hasPreview: hasDescription || hasPower,
			previewPowerHelping: hasPowerHelping ? rote.powerHelping : "—",
			previewPowerHindering: hasPowerHindering ? rote.powerHindering : "—",
		};
	}

	async #showRollRote(key) {
		const rote = this._roteCandidates.find((entry) => entry.key === key);
		if (!rote) return;
		const data = await this.#displayRollRote(rote, { full: true });
		const content = await foundry.applications.handlebars.renderTemplate(
			"systems/litm-rn/templates/apps/roll-rote-viewer.html",
			data,
		);
		const doc = getOwningDocument(this.element);
		const dark =
			doc.querySelector("#interface")?.classList.contains("theme-dark") ||
			doc.body.classList.contains("theme-dark");
		foundry.applications.api.DialogV2.wait({
			window: { title: rote.name },
			position: { width: 420 },
			classes: [
				"litm",
				"litm--roll-rote-viewer",
				dark ? "theme-dark" : "theme-light",
			],
			content,
			buttons: [
				{ action: "close", label: t("Litm.rote.close"), default: true },
			],
			rejectClose: false,
		});
	}

	async #openRollRote(key) {
		const roteData = this._roteCandidates.find((entry) => entry.key === key);
		if (!roteData) return;
		let rote = null;
		try {
			rote = await fromUuid(roteData.uuid);
		} catch (_error) {
			// The player may use a linked world Rote without Item access.
		}
		if (rote?.testUserPermission(game.user, "OWNER")) {
			rote.sheet.render({ force: true });
			return;
		}
		ui.notifications.warn(t("Litm.rote.roll-no-edit-access"));
	}

	get basePower() {
		const isGroup = this._currentTab === "group";
		const allSelected = isGroup
			? this.#getAllGroupTags().tags
			: this.#getAllSelectedTags();
		return this.#basePowerFor(allSelected);
	}

	#basePowerFor(tags) {
		const filtered = LitmRollDialog.#filterTags(tags);
		const { totalPower } = LitmRollDialog.calculatePower({
			...filtered,
			modifier: this._modifier,
			might: this._might,
		});
		return totalPower + (Number(this.camp?.bonus) || 0);
	}

	get rollPower() {
		return this.#rollPowerFor(this.basePower);
	}

	#rollPowerFor(base) {
		if (this._tradeMode === "caution") return base - 1;
		if (this._tradeMode === "hedge") return base + 1;
		return base;
	}

	get spendPower() {
		return this.#spendPowerFor(this.basePower);
	}

	#spendPowerFor(base) {
		if (this._tradeMode === "caution") return Math.max(base, 1) + 1;
		if (this._tradeMode === "hedge") return Math.max(base - 1, 1);
		return base;
	}

	get canThrowCaution() {
		return this.basePower <= 2;
	}

	get canHedgeRisks() {
		return this.basePower >= 2;
	}

	get totalPower() {
		return this.rollPower;
	}

	#maskTagName(tag) {
		if (!tag.isPrivate) return tag.name;
		if (game.user.isGM) return tag.name;
		const ref = tag.actorRef || tag.actorId;
		if (ref) {
			const id = typeof ref === "string" ? ref.replaceAll("___", ".") : ref;
			let actor = game.actors.get(id);
			if (!actor) {
				try {
					const doc = fromUuidSync(id);
					if (doc?.documentName === "Token") actor = doc.actor;
					else if (doc?.documentName === "Actor") actor = doc;
				} catch (_) {
					/* no-op */
				}
			}
			if (actor?.isOwner) return tag.name;
		}
		return "???";
	}

	/** Whether a private tag should be hidden entirely from this user */
	#shouldHidePrivateTag(tag, ownerActor) {
		if (!tag.isPrivate) return false;
		if (game.user.isGM) return false;
		if (ownerActor?.isOwner) return false;
		// Fallback: check tag's own actorRef/actorId (global story/scene tags)
		const ref = tag.actorRef || tag.actorId;
		if (ref) {
			const id = typeof ref === "string" ? ref.replaceAll("___", ".") : ref;
			let actor = game.actors.get(id);
			if (!actor) {
				try {
					actor = fromUuidSync(id);
				} catch (_) {
					/* no-op */
				}
			}
			if (actor?.isOwner) return false;
		}
		return true;
	}

	/** Whether a tag is selected for the current actor's roll */
	#isTagSelectedForRoll(tagId, ref) {
		const sel = this.#getSelection();
		return sel.get(ref)?.has(tagId) ?? false;
	}

	async _prepareContext(options) {
		const context = await super._prepareContext(options);
		const actor = this.actor;
		if (!actor) return context;
		const availableCamp = game.litm?.CampDialog?.rollContext?.(this.actorId);
		if (
			this.camp &&
			!this.#executingCamp &&
			(this.camp.sessionId !== availableCamp?.sessionId ||
				this.camp.phaseIndex !== availableCamp?.phaseIndex)
		) {
			this.#setCamp(null);
			this._currentTab = "quick";
			this.type = "quick";
			this._subtab = "";
		}
		const campSession = this.camp
			? game.litm?.CampDialog?.getSession?.(this.camp.fellowshipId)
			: null;
		if (this.#clearInvalidTradeMode()) this.#saveState();

		const heroGroups = [];
		const fellowGroups = [];
		const storyGroups = [];
		const storyThemeGroups = [];

		// ── HERO COLUMN ──

		// Themes
		const allThemes = (actor.system.themes || []).filter(
			(theme) => !theme.isEmpty,
		);
		for (const theme of allThemes) {
			const ref = actor.uuid;
			const level = theme.level || "origin";
			const themeIcon = `${
				CONFIG.litm.themeicon_src?.[level] ||
				"systems/litm-rn/assets/media/icons/origin"
			}-color_litm_icn.svg`;
			const themeTag = theme.themeTag
				? this.#enrichTag({ ...theme.themeTag, type: "themeTag" }, ref)
				: null;
			if (themeTag) {
				themeTag._themeIcon = themeIcon;
				themeTag.displayName = this.#maskTagName(themeTag);
			}
			const enrichCharacterTag = (tag, type) => {
				const enriched = this.#enrichTag(
					{ ...tag, type: tag.type || type },
					ref,
				);
				enriched.displayName = this.#maskTagName(enriched);
				return enriched;
			};
			const group = {
				type: "theme",
				name: theme.name,
				themeLevel: level,
				themeIcon,
				themeTag,
				powerTags: (theme.powerTags || []).map((t) =>
					enrichCharacterTag(t, "powerTag"),
				),
				weaknessTags: (theme.weaknessTags || []).map((t) =>
					enrichCharacterTag(t, "weaknessTag"),
				),
			};
			heroGroups.push(group);
		}

		// Backpack
		const heroTags = actor.system.backpackTags || [];
		if (heroTags.length > 0) {
			const tags = heroTags.map((t) => {
				const enriched = this.#enrichTag(
					{ ...t, type: t.type || "backpack" },
					actor.uuid,
				);
				enriched.displayName = this.#maskTagName(enriched);
				return enriched;
			});
			heroGroups.push({ type: "backpack", tags, hasItems: tags.length > 0 });
		}

		const relationships = (actor.system.fellowRelationships ?? []).map(
			(tag) => {
				const source =
					tag instanceof foundry.abstract.DataModel
						? tag.toObject()
						: { ...tag };
				const enriched = this.#enrichTag(
					{ ...source, type: "hero" },
					actor.uuid,
				);
				enriched.displayName = this.#maskTagName(enriched);
				return enriched;
			},
		);
		if (relationships.length > 0) {
			heroGroups.push({
				type: "relationships",
				tags: relationships,
				hasItems: true,
			});
		}

		// Story Themes
		const themeStatuses = (item, ref, group = false) =>
			storyStatuses(item).map((status) => {
				const tag = this.#enrichTag(status, ref, false, group);
				tag.displayName = this.#maskTagName(status);
				return tag;
			});
		const storyItems = actor.items
			.filter(
				(item) => item.type === "story" && item.system.isArchived !== true,
			)
			.sort((a, b) => a.sort - b.sort);
		for (const item of storyItems) {
			const sys = item.system;
			const level = sys.level || "origin";
			const themeIcon = `${
				CONFIG.litm.themeicon_src?.[level] ||
				"systems/litm-rn/assets/media/icons/origin"
			}-color_litm_icn.svg`;
			const themeTag = this.#enrichTag(
				{ ...sys.themeTag, type: "themeTag" },
				actor.uuid,
			);
			themeTag._themeIcon = themeIcon;
			const group = {
				type: "storyTheme",
				statuses: themeStatuses(item, `story-theme-${item.uuid}`),
				name: item.name,
				themeLevel: level,
				themeIcon,
				themeTag,
				powerTags: (sys.powerTags || []).map((t) =>
					this.#enrichTag({ ...t, type: t.type || "powerTag" }, actor.uuid),
				),
				weaknessTags: (sys.weaknessTags || []).map((t) =>
					this.#enrichTag({ ...t, type: t.type || "weaknessTag" }, actor.uuid),
				),
			};
			heroGroups.push(group);
		}

		// Personal story tags + statuses (ActiveEffects)
		const personalTags = [
			...(actor.system?.storyTags ?? [])
				.filter(
					(t) =>
						!this.#shouldHidePrivateTag(t, actor) ||
						this.#isTagSelectedForRoll(t.id, actor.uuid),
				)
				.map((t) => {
					const e = this.#enrichTag(
						{ ...t, type: t.type || "tag" },
						actor.uuid,
					);
					e.displayName = this.#shouldHidePrivateTag(t, actor)
						? this.#maskTagName(t)
						: t.name;
					return e;
				}),
			...(actor.system?.statuses ?? [])
				.filter(
					(t) =>
						!this.#shouldHidePrivateTag(t, actor) ||
						this.#isTagSelectedForRoll(t.id, actor.uuid),
				)
				.map((t) => {
					const e = this.#enrichTag(
						{ ...t, type: t.type || "status" },
						actor.uuid,
					);
					e.displayName = this.#shouldHidePrivateTag(t, actor)
						? this.#maskTagName(t)
						: t.name;
					return e;
				}),
		];
		if (personalTags.length > 0) {
			heroGroups.push({ type: "personal", tags: personalTags, hasItems: true });
		}

		// ── FELLOWSHIP COLUMN ──

		const fellowshipItem = actor.system?.fellowship;
		const gmGroup =
			game.user.isGM && !!fellowshipItem && this._currentTab === "group";
		if (fellowshipItem) {
			const sys = fellowshipItem.system;
			const allTags = sys?.allTags ?? [];
			const tagArr = allTags.map((t) => {
				const obj =
					t instanceof foundry.abstract.DataModel ? t.toObject() : { ...t };
				return this.#enrichTag(obj, "fellowship", false, gmGroup);
			});
			// Use the fellowship's themeTag as the section title
			const rawTheme = sys?.themeTag;
			const themeTag = rawTheme
				? this.#enrichTag(
						rawTheme instanceof foundry.abstract.DataModel
							? rawTheme.toObject()
							: { ...rawTheme },
						"fellowship",
						false,
						gmGroup,
					)
				: null;
			const fellowLevel = sys?.level || "origin";
			const fellowIcon = `${
				CONFIG.litm.themeicon_src?.[fellowLevel] ||
				"systems/litm-rn/assets/media/icons/origin"
			}-color_litm_icn.svg`;
			if (themeTag) themeTag._themeIcon = fellowIcon;
			const weaknessTags = tagArr.filter((t) => t.type === "weaknessTag");
			const powerTags = tagArr.filter(
				(t) => t.id !== themeTag?.id && t.type !== "weaknessTag",
			);
			fellowGroups.push({
				type: "fellowship",
				name: sys?.themebook?.trim() || t("Litm.other.fellowship"),
				themeLevel: fellowLevel,
				themeTag,
				powerTags,
				weaknessTags,
				fellowIcon,
				hasItems: tagArr.length > 0,
			});
		}

		const sharedSelection = this.#getSelection().get("fellowship");
		if (!gmGroup && sharedSelection?.size) {
			const powerTags = [];
			const weaknessTags = [];
			for (const [tagId, state] of sharedSelection) {
				const sharedTag = this.#getSharedTag(actor.id, tagId);
				if (!sharedTag) continue;
				const enriched = this.#enrichTag(sharedTag, "fellowship");
				enriched.state = state;
				enriched.displayName = this.#maskTagName(sharedTag);
				if (state === "negative") weaknessTags.push(enriched);
				else powerTags.push(enriched);
			}
			if (powerTags.length || weaknessTags.length) {
				fellowGroups.unshift({
					type: "shared",
					name: t("Litm.ui.shared-tags"),
					themeTag: null,
					powerTags,
					weaknessTags,
					hasItems: true,
				});
			}
		}

		// ── STORY TAGS COLUMN ──

		const sortTags = (arr) =>
			arr.sort((a, b) => {
				const cat = (t) =>
					t.type === "status" ? 0 : t.type === "might" ? 2 : 1;
				return cat(a) - cat(b);
			});

		try {
			const storyConfig = SharedStorage.readStoryConfig() || {};
			const storyTagArr = (storyConfig.tags || [])
				.filter(
					(t) =>
						!this.#shouldHidePrivateTag(t, null) ||
						this.#isTagSelectedForRoll(t.id, "story"),
				)
				.map((t) => {
					const e = this.#enrichTag({ ...t }, "story");
					e.displayName = this.#maskTagName(t);
					return e;
				})
				.filter((t) => !!t.name && t.type !== "limit");
			const sceneConfig = SharedStorage.readSceneConfig(canvas.scene) || {};
			const sceneRef = currentSceneSelectionRef();
			const sceneTagArr = (sceneConfig.tags || [])
				.filter(
					(t) =>
						!this.#shouldHidePrivateTag(t, null) ||
						this.#isTagSelectedForRoll(t.id, sceneRef),
				)
				.map((t) => {
					const e = this.#enrichTag({ ...t }, sceneRef);
					e.displayName = this.#maskTagName(t);
					return e;
				})
				.filter((t) => !!t.name && t.type !== "limit");
			const allTags = [...storyTagArr, ...sceneTagArr];
			if (allTags.length > 0) {
				allTags.sort((a, b) => {
					const cat = (t) =>
						t.type === "status" ? 0 : t.type === "might" ? 2 : 1;
					return cat(a) - cat(b);
				});
				storyGroups.push({ type: "storyTags", tags: allTags, hasItems: true });
			}
		} catch (_) {
			/* no-op */
		}

		try {
			const storyConfig = SharedStorage.readStoryConfig() || {};
			for (const itemId of storyConfig.storyThemeIds || []) {
				const item = game.items?.get(itemId);
				if (!item || item.type !== "story") continue;
				const ref = `story-theme-${item.id}`;
				const sys = item.system;
				const visible = (tag) => game.user.isGM || !tag.isPrivate;
				const level = sys.level || "origin";
				const themeIcon = `${
					CONFIG.litm.themeicon_src?.[level] ||
					"systems/litm-rn/assets/media/icons/origin"
				}-color_litm_icn.svg`;
				const enrichStoryThemeTag = (tag, type) => {
					if (!tag) return null;
					const source =
						tag instanceof foundry.abstract.DataModel
							? tag.toObject()
							: { ...tag };
					const normalizedType =
						type === "themeTag"
							? "themeTag"
							: type === "powerTag"
								? "powerTag"
								: "weaknessTag";
					const enriched = this.#enrichTag(
						{
							...source,
							type: normalizedType,
							isHindering: normalizedType === "weaknessTag",
						},
						ref,
					);
					enriched.displayName = this.#maskTagName(enriched);
					return enriched;
				};
				const themeTag =
					sys.themeTag && visible(sys.themeTag)
						? enrichStoryThemeTag(sys.themeTag, "themeTag")
						: null;
				if (themeTag) themeTag._themeIcon = themeIcon;
				storyThemeGroups.push({
					statuses: themeStatuses(item, ref),
					type: "storyTheme",
					name: item.name,
					themeLevel: level,
					themeIcon,
					themeTag,
					powerTags: (sys.powerTags || [])
						.filter(visible)
						.map((t) => enrichStoryThemeTag(t, "powerTag")),
					weaknessTags: (sys.weaknessTags || [])
						.filter(visible)
						.map((t) => enrichStoryThemeTag(t, "weaknessTag")),
				});
			}
		} catch (_) {
			/* no-op */
		}

		// ── FELLOWSHIP MEMBERS (in Fellowship column) ──
		const fellowshipId = getActorFellowshipId(actor);
		const fellowMembers = [];
		if (fellowshipId) {
			const members = getFellowshipActors(fellowshipId).filter(
				(member) => gmGroup || member.id !== actor.id,
			);
			for (const member of members) {
				const ref = member.uuid;
				const { storyTags, statuses } = this.#getActorEffects(member);
				const tags = sortTags([
					...storyTags
						.filter(
							(t) =>
								!this.#shouldHidePrivateTag(t, member) ||
								this.#isTagSelectedForRoll(t.id, ref),
						)
						.map((t) => {
							const e = this.#enrichTag(
								{ ...t, type: t.type || "tag" },
								ref,
								false,
								gmGroup,
							);
							e.displayName = this.#shouldHidePrivateTag(t, member)
								? this.#maskTagName(t)
								: t.name;
							return e;
						}),
					...statuses
						.filter(
							(t) =>
								!this.#shouldHidePrivateTag(t, member) ||
								this.#isTagSelectedForRoll(t.id, ref),
						)
						.map((t) => {
							const e = this.#enrichTag(
								{ ...t, type: t.type || "status" },
								ref,
								false,
								gmGroup,
							);
							e.displayName = this.#shouldHidePrivateTag(t, member)
								? this.#maskTagName(t)
								: t.name;
							return e;
						}),
				]);
				const relationship = (actor.system.fellowRelationships ?? []).find(
					(r) => r.fellowActorId === member.id,
				);
				let relationshipTag = null;
				if (relationship && !gmGroup) {
					const source =
						relationship instanceof foundry.abstract.DataModel
							? relationship.toObject()
							: { ...relationship };
					relationshipTag = this.#enrichTag(
						{ ...source, type: "hero" },
						actor.uuid,
					);
					relationshipTag.displayName = this.#maskTagName(relationshipTag);
				}
				fellowMembers.push({
					actorUuid: member.uuid,
					id: member.id,
					name: member.name,
					img: member.img,
					relationshipTag,
					tags,
				});
			}
		}

		// ── NON-FELLOWSHIP ACTORS (in Story Tags column) — from storyConfig.actors ──
		const fellowMemberIds = new Set(fellowMembers.map((m) => m.id));
		const storyMembers = [];
		try {
			const storyConfig = SharedStorage.readStoryConfig() || {};
			const hiddenRefs = new Set(storyConfig.hiddenActors || []);
			for (const ref of storyConfig.actors || []) {
				if (hiddenRefs.has(ref) && !game.user.isGM) continue;
				const refActor = this.#resolveRefActor(ref);
				if (!refActor) continue;
				if (refActor.id === actor.id) continue;
				if (fellowMemberIds.has(refActor.id)) continue;
				const refUuid = refActor.uuid;
				const { storyTags, statuses } = this.#getActorEffects(refActor);
				const tags = sortTags([
					...storyTags
						.filter(
							(t) =>
								!this.#shouldHidePrivateTag(t, refActor) ||
								this.#isTagSelectedForRoll(t.id, refUuid),
						)
						.map((t) => {
							const e = this.#enrichTag(
								{ ...t, type: t.type || "tag" },
								refUuid,
							);
							e.displayName = this.#shouldHidePrivateTag(t, refActor)
								? this.#maskTagName(t)
								: t.name;
							return e;
						}),
					...statuses
						.filter(
							(t) =>
								!this.#shouldHidePrivateTag(t, refActor) ||
								this.#isTagSelectedForRoll(t.id, refUuid),
						)
						.map((t) => {
							const e = this.#enrichTag(
								{ ...t, type: t.type || "status" },
								refUuid,
							);
							e.displayName = this.#shouldHidePrivateTag(t, refActor)
								? this.#maskTagName(t)
								: t.name;
							return e;
						}),
				]);
				if (tags.length > 0) {
					storyMembers.push({
						actorUuid: refActor.uuid,
						id: refActor.id,
						name: refActor.name,
						img: refActor.img,
						tags,
					});
				}
			}
		} catch (_) {
			/* no-op */
		}

		// ── SCENE ACTORS (in Story Tags column) — from sceneConfig.actors ──
		const sceneActors = [];
		try {
			const sceneConfig = SharedStorage.readSceneConfig(canvas.scene) || {};
			for (const entry of sceneConfig.actors || []) {
				if (!game.user.isGM && isSceneActorHidden(entry, canvas.scene))
					continue;
				const refActor = this.#resolveRefActor(entry.ref);
				if (!refActor) continue;
				if (refActor.id === actor.id) continue;
				if (fellowMemberIds.has(refActor.id)) continue;
				const ref = refActor.uuid;
				const { storyTags, statuses } = this.#getActorEffects(refActor);
				const tags = sortTags([
					...storyTags
						.filter(
							(t) =>
								!this.#shouldHidePrivateTag(t, refActor) ||
								this.#isTagSelectedForRoll(t.id, ref),
						)
						.map((t) => {
							const e = this.#enrichTag({ ...t, type: t.type || "tag" }, ref);
							e.displayName = this.#shouldHidePrivateTag(t, refActor)
								? this.#maskTagName(t)
								: t.name;
							return e;
						}),
					...statuses
						.filter(
							(t) =>
								!this.#shouldHidePrivateTag(t, refActor) ||
								this.#isTagSelectedForRoll(t.id, ref),
						)
						.map((t) => {
							const e = this.#enrichTag(
								{ ...t, type: t.type || "status" },
								ref,
							);
							e.displayName = this.#shouldHidePrivateTag(t, refActor)
								? this.#maskTagName(t)
								: t.name;
							return e;
						}),
				]);
				if (tags.length > 0) {
					sceneActors.push({
						actorUuid: refActor.uuid,
						id: refActor.id,
						name: refActor.name,
						img: refActor.img,
						tags,
					});
				}
			}
		} catch (_) {
			/* no-op */
		}

		// ── GM-enriched story/scene tags for Group tab (use gmRollSelection, not character's) ──
		const gmGroupStoryTags = [];
		if (game.user.isGM) {
			// Global story tags (flat)
			try {
				const storyConfig = SharedStorage.readStoryConfig() || {};
				const gmStoryTags = (storyConfig.tags || [])
					.filter((t) => !!t.name && t.type !== "limit")
					.map((t) => {
						const e = this.#enrichTag({ ...t }, "story", false, true);
						e.displayName = this.#maskTagName(t);
						return e;
					});
				gmGroupStoryTags.push(...gmStoryTags);
			} catch (_) {
				/* no-op */
			}
			// Scene tags (flat)
			try {
				const sceneConfig = SharedStorage.readSceneConfig(canvas.scene) || {};
				const sceneRef = currentSceneSelectionRef();
				const gmSceneTags = (sceneConfig.tags || [])
					.filter((t) => !!t.name && t.type !== "limit")
					.map((t) => {
						const e = this.#enrichTag({ ...t }, sceneRef, false, true);
						e.displayName = this.#maskTagName(t);
						return e;
					});
				gmGroupStoryTags.push(...gmSceneTags);
			} catch (_) {
				/* no-op */
			}
			// Linked world Story Themes (structured like Fellowship)
			try {
				const storyConfig = SharedStorage.readStoryConfig() || {};
				for (const itemId of storyConfig.storyThemeIds || []) {
					const item = game.items?.get(itemId);
					if (!item || item.type !== "story") continue;
					const ref = `story-theme-${item.id}`;
					const sys = item.system;
					const level = sys.level || "origin";
					const themeIcon = `${
						CONFIG.litm.themeicon_src?.[level] ||
						"systems/litm-rn/assets/media/icons/origin"
					}-color_litm_icn.svg`;
					const enrich = (tag, type) => {
						if (!tag) return null;
						const source =
							tag instanceof foundry.abstract.DataModel
								? tag.toObject()
								: { ...tag };
						const normalizedType =
							type === "themeTag"
								? "themeTag"
								: type === "powerTag"
									? "powerTag"
									: "weaknessTag";
						const result = this.#enrichTag(
							{
								...source,
								type: normalizedType,
								isHindering: normalizedType === "weaknessTag",
							},
							ref,
							false,
							true,
						);
						result.displayName = this.#maskTagName(result);
						return result;
					};
					const themeTag = enrich(sys.themeTag, "themeTag");
					if (themeTag) themeTag._themeIcon = themeIcon;
					gmGroupStoryTags.push({
						_isTheme: true,
						statuses: themeStatuses(item, ref, true),
						name: item.name,
						themeLevel: level,
						themeTag,
						powerTags: (sys.powerTags || []).map((t) => enrich(t, "powerTag")),
						weaknessTags: (sys.weaknessTags || []).map((t) =>
							enrich(t, "weaknessTag"),
						),
					});
				}
			} catch (_) {
				/* no-op */
			}
			// Non-fellowship story/scene actors (as member blocks)
			for (const m of storyMembers) {
				gmGroupStoryTags.push({
					_isMember: true,
					id: m.id,
					name: m.name,
					img: m.img,
					tags: m.tags,
				});
			}
			for (const m of sceneActors) {
				gmGroupStoryTags.push({
					_isMember: true,
					id: m.id,
					name: m.name,
					img: m.img,
					tags: m.tags,
				});
			}
			gmGroupStoryTags.sort((a, b) => {
				const groupRank = (entry) =>
					entry._isMember ? 2 : entry._isTheme ? 1 : 0;
				if (groupRank(a) !== groupRank(b)) return groupRank(a) - groupRank(b);
				if (a._isTheme || a._isMember) return 0;
				const cat = (t) =>
					t.type === "status" ? 0 : t.type === "might" ? 2 : 1;
				return cat(a) - cat(b);
			});
		}

		const gmStoryCatalogTags = gmGroupStoryTags.filter(
			(entry) => !entry._isMember,
		);
		const enrichGmMember = (member) => ({
			...member,
			tags: member.tags.map((tag) =>
				this.#enrichTag({ ...tag }, tag._ref, false, true),
			),
		});
		const gmStoryCatalogMembers = game.user.isGM
			? storyMembers.map(enrichGmMember)
			: [];
		const gmSceneCatalogActors = game.user.isGM
			? sceneActors.map(enrichGmMember)
			: [];

		// Show prepared player choices in the GM catalog without adding them to the roll.
		if (gmGroup && fellowshipId) {
			const members = getFellowshipActors(fellowshipId).filter(
				(member) =>
					member.type === "character" &&
					game.litm?.rollSelection?.has(member.id),
			);
			const labels = {
				positive: t("Litm.ui.helping"),
				negative: t("Litm.ui.hindering"),
				burned: t("Litm.ui.roll-tag-burned"),
			};
			const markChoice = (tag) => {
				if (!tag?._ref || !tag.id) return;
				const choices = [];
				for (const member of members) {
					const state = game.litm.rollSelection
						.get(member.id)
						?.get(tag._ref)
						?.get(tag.id);
					if (!state) continue;
					choices.push({
						id: member.id,
						img: member.img || "icons/svg/mystery-man.svg",
						state,
						tooltip: `${member.name} — ${labels[state]}`,
					});
				}
				if (choices.length) tag.playerChoices = choices;
			};
			for (const entry of [
				...fellowGroups,
				...gmStoryCatalogTags,
				...fellowMembers,
				...gmStoryCatalogMembers,
				...gmSceneCatalogActors,
			]) {
				markChoice(entry);
				markChoice(entry.themeTag);
				entry.powerTags?.forEach(markChoice);
				entry.weaknessTags?.forEach(markChoice);
				entry.tags?.forEach(markChoice);
				entry.statuses?.forEach(markChoice);
			}
		}

		// Entries remain in this list even with an empty state until explicitly removed.
		const approvalAtRead = this._rollApproval;
		const flatSelectedTags = this.#getAllSelectedTags();
		const personalSelectedTags = [];
		const fellowshipTags = [];
		const historyTags = [];
		const memberRefs = new Set(
			fellowshipId
				? getFellowshipActors(fellowshipId).flatMap((member) => [
						member.uuid,
						member.id,
					])
				: [],
		);
		for (const tag of flatSelectedTags) {
			if (heroRef(actor, tag._ref)) personalSelectedTags.push(tag);
			else if (tag._ref === "fellowship" || memberRefs.has(tag._ref))
				fellowshipTags.push(tag);
			else historyTags.push(tag);
		}
		const roteCandidates = await this.#rollRoteCandidates(flatSelectedTags);
		this._roteCandidates = roteCandidates;
		if (this._currentTab !== "group" && this._subtab !== "sacrifice") {
			await Promise.all(
				flatSelectedTags.map(async (tag) => {
					if (!["themeTag", "powerTag"].includes(tag.type) || tag.isScratched)
						return;
					tag.hasRollRote = Boolean(
						await getRollRote(tag._ref, tag.id, { actorId: this.actorId }),
					);
				}),
			);
		}
		if (
			this._currentTab !== "group" &&
			this._subtab !== "sacrifice" &&
			approvalAtRead === this._rollApproval &&
			this._selectedRoteKey &&
			!roteCandidates.some((rote) => rote.key === this._selectedRoteKey)
		) {
			this._selectedRoteKey = "";
			this.#revokeApproval();
			this.#saveState();
			this._dispatchUpdate();
		}
		const displayedRotes = await Promise.all(
			roteCandidates.map((rote) => this.#displayRollRote(rote)),
		);
		if (this._currentTab !== "group" && this._subtab !== "sacrifice") {
			const sharedGroups = fellowGroups.filter(
				(group) => group.type === "shared",
			);
			const catalogTags = [
				...heroGroups,
				...storyThemeGroups,
				...sharedGroups,
			].flatMap((group) => [group.themeTag, ...(group.powerTags ?? [])]);
			await Promise.all(
				catalogTags.map(async (tag) => {
					if (
						!tag?.id ||
						!tag._ref ||
						tag.isScratched ||
						!["themeTag", "powerTag"].includes(tag.type)
					)
						return;
					tag.hasRollRote = Boolean(
						await getRollRote(tag._ref, tag.id, { actorId: this.actorId }),
					);
				}),
			);
		}

		// ── GM actor tabs ──
		const actorTabs = [];
		const isGmDialog = game.user.isGM && fellowshipId;
		if (isGmDialog) {
			const members = getFellowshipActors(fellowshipId).filter(
				(member) => member.type === "character",
			);
			for (const m of members) {
				actorTabs.push({ id: m.id, name: m.name, img: m.img });
			}
		}

		// ── GROUP TAB selected tags block ──
		const groupRequest = LitmRollDialog.#pendingGroupRequest(fellowshipId);
		const groupHeroes = groupRequest
			? getFellowshipActors(fellowshipId).filter(
					(member) => member.type === "character",
				)
			: [];
		const groupSelected = this.#buildGroupSelected(fellowshipId, groupHeroes);
		const groupTags = [
			...groupSelected.heroes.flatMap((hero) => hero.tags),
			...groupSelected.fellowship,
			...groupSelected.story,
		];
		const displayedTags =
			this._currentTab === "group" ? groupTags : flatSelectedTags;
		const basePower = this.#basePowerFor(displayedTags);
		// An older asynchronous render must never revoke a newer review.
		const sameReview = approvalAtRead === this._rollApproval;
		if (sameReview) this.#invalidateRollApproval(false, displayedTags);
		const rollApproved =
			sameReview &&
			this._rollApproval.state === "approved" &&
			!this._rollApproval.awaitingSelection;
		for (const tag of [...flatSelectedTags, ...groupTags]) {
			const allowed = tag.states.split(",");
			const direction = tag.state === "burned" ? "positive" : tag.state;
			tag.nextDirection = direction === "negative" ? "positive" : "negative";
			tag.canSwitchDirection =
				tag._canRemove !== false &&
				!!direction &&
				allowed.includes(tag.nextDirection);
			tag.showBurn = direction === "positive" && allowed.includes("burned");
		}

		// ── Group tab warnings ──
		let groupWarning = "";
		if (groupRequest && game.litm?.rollSelection) {
			const actorIds = new Set(groupHeroes.map((a) => a.id));
			let maxSelections = 0;
			let maxBurned = 0;
			for (const [actorId, refMap] of game.litm.rollSelection) {
				if (!actorIds.has(actorId)) continue;
				let total = 0;
				let burned = 0;
				for (const [ref, tagMap] of refMap) {
					if (ref === "fellowship") continue;
					for (const [id, state] of tagMap) {
						if (
							!state ||
							commonState(ref, id) !== undefined ||
							game.litm.gmRollSelection?.get(fellowshipId)?.get(ref)?.has(id)
						)
							continue;
						total++;
						if (state === "burned") burned++;
					}
				}
				if (total > maxSelections) maxSelections = total;
				if (burned > maxBurned) maxBurned = burned;
			}
			const gmBurned = [
				...groupSelected.story,
				...groupSelected.fellowship,
			].filter(
				(tag) => tag._selectionKind !== "actor" && tag.state === "burned",
			);
			maxBurned = Math.max(maxBurned, gmBurned.length);
			if (maxBurned > 1) {
				groupWarning = t("Litm.ui.group-burn-warning");
			} else if (maxSelections > 1) {
				groupWarning = t("Litm.ui.group-tag-warning");
			}
		}

		return {
			...context,
			actorId: this.actorId,
			isCamp: !!this.camp,
			hasCamp: !!availableCamp || !!this.camp,
			campTags: (campSession?.campsite?.tags ?? [])
				.filter((tag) => game.user.isGM || !tag.isPrivate)
				.map((tag) => {
					const enriched = this.#enrichTag({ ...tag }, "camp");
					enriched.displayName = this.#maskTagName(tag);
					return enriched;
				}),
			campSpendPower: Math.ceil(basePower / 2),
			canCampSpend:
				basePower >= 1 &&
				(game.user.isGM || this.#campApproval.state === "approved"),
			campBonus: Number(this.camp?.bonus) || 0,
			campTypeLabel:
				this.camp?.duration === "camp"
					? t("Litm.camp.duration-camp")
					: t("Litm.camp.duration-sojourn"),
			currentTab: this._currentTab,
			subtab: this._subtab,
			sourceTab:
				gmGroup && this._sourceTab === "hero" ? "fellowship" : this._sourceTab,
			gmGroup,
			playerGroup: !game.user.isGM && this.actor.isOwner && !!groupRequest,
			cancelGroupRequestId: gmGroup ? groupRequest?.id : null,
			requestRoll: gmGroup
				? !groupRequest?.id
				: !flatSelectedTags.length &&
					!Number(this._modifier) &&
					!Number(this._might),
			fellowshipItem,
			flatSelectedTags,
			personalSelectedTags,
			fellowshipTags,
			historyTags,
			roteCandidates: displayedRotes,
			heroGroups,
			hasHeroStoryThemes: heroGroups.some(
				(group) => group.type === "storyTheme",
			),
			fellowGroups,
			fellowMembers,
			storyMembers,
			storyGroups,
			storyThemeGroups,
			sceneActors,
			type: this.type,
			modifier: this._modifier,
			might: this._might,
			tradeMode: this._tradeMode,
			rollApproved,
			rollBlocked:
				!game.user.isGM &&
				(this.camp ||
					game.settings.get("litm-rn", "block_rolls_until_moderated")) &&
				!rollApproved,
			isGM: game.user.isGM,
			isGmDialog,
			actorTabs,
			totalPower: this.#rollPowerFor(basePower),
			spendPower: this.#spendPowerFor(basePower),
			canThrowCaution: basePower <= 2,
			canHedgeRisks: basePower >= 2,
			groupSelected,
			groupWarning,
			groupEmpty:
				groupSelected.heroes.length === 0 &&
				groupSelected.fellowship.length === 0 &&
				groupSelected.story.length === 0,
			gmGroupStoryTags,
			gmStoryCatalogTags,
			gmStoryCatalogMembers,
			gmSceneCatalogActors,
			sacrifice: this.#sacrificeData(),
			sacrificeThemes: (actor.system.themes ?? []).map((theme) => ({
				id: theme.id,
				name: theme.themeTag?.name || theme.name,
				level: theme.level,
			})),
			isSacrifice: this._subtab === "sacrifice",
			sacrificePending: this._sacrifice.state === "pending",
			sacrificeApproved: this._sacrifice.state === "approved",
			sacrificeChanged: this._sacrifice.state === "changed",
			sacrificeRollBlocked:
				!game.user.isGM &&
				game.settings.get("litm-rn", "block_rolls_until_moderated") &&
				this._sacrifice.state !== "approved",
		};
	}

	#splitRatios = new Map();

	#bindTagSplitter(form) {
		const handle = form.querySelector(".litm--roll-splitter");
		if (!handle) return;
		const body = handle.parentElement;
		const selected = handle.previousElementSibling;
		const key = this._currentTab === "group" ? "group" : "personal";
		const apply = () => {
			const ratio = this.#splitRatios.get(key);
			selected.toggleAttribute("data-resized", ratio != null);
			if (ratio == null) selected.style.removeProperty("--selection-height");
			else selected.style.setProperty("--selection-height", `${ratio * 100}%`);
		};
		const resize = (height) => {
			if (!body.clientHeight) return;
			const min = Number.parseFloat(getComputedStyle(selected).minHeight);
			this.#splitRatios.set(
				key,
				Math.min(0.7, Math.max(min, height) / body.clientHeight),
			);
			apply();
		};
		const reset = () => {
			this.#splitRatios.delete(key);
			apply();
		};
		apply();

		let start;
		handle.addEventListener("pointerdown", (event) => {
			if (event.button !== 0 || !event.isPrimary || start) return;
			handle.setPointerCapture(event.pointerId);
			start = {
				y: event.clientY,
				height: selected.offsetHeight,
				scale: body.getBoundingClientRect().height / body.offsetHeight,
			};
			handle.classList.add("dragging");
		});
		handle.addEventListener("pointermove", (event) => {
			if (!start || !handle.hasPointerCapture(event.pointerId)) return;
			resize(start.height + (event.clientY - start.y) / start.scale);
		});
		handle.addEventListener("lostpointercapture", () => {
			start = null;
			handle.classList.remove("dragging");
		});
		handle.addEventListener("dblclick", reset);
	}

	_onRender(context, options) {
		super._onRender(context, options);
		const form = this.form ?? this.element?.querySelector("form");
		if (!form) return;
		this.#bindTagSplitter(form);

		form.addEventListener("submit", (event) => {
			event.preventDefault();
			const formData = new foundry.applications.ux.FormDataExtended(form);
			this._processSubmitData(event, form, formData);
		});
		form.querySelectorAll("[data-roll-rote-select]").forEach((button) => {
			button.addEventListener("click", () => {
				const key = button.dataset.rollRoteSelect;
				if (!this._roteCandidates.some((rote) => rote.key === key)) return;
				this._selectedRoteKey = this._selectedRoteKey === key ? "" : key;
				this.#revokeApproval();
				this.#saveState();
				this._dispatchUpdate();
				this.render();
			});
		});
		form.querySelectorAll("[data-roll-rote-view]").forEach((button) => {
			button.addEventListener("click", () =>
				this.#showRollRote(button.dataset.rollRoteView),
			);
		});
		form.querySelectorAll("[data-roll-rote-open]").forEach((button) => {
			button.addEventListener("click", () =>
				this.#openRollRote(button.dataset.rollRoteOpen),
			);
		});
		this.#cleanupRoteTooltips();
		for (const wrapper of form.querySelectorAll(
			".litm--roll-rote-image-wrap",
		)) {
			const button = wrapper.querySelector(".litm--roll-rote-image");
			const tooltip = wrapper.querySelector(".litm--roll-rote-tooltip");
			if (!button || !tooltip) continue;
			const doc = getOwningDocument(button);
			tooltip.classList.toggle(
				"theme-dark",
				doc.querySelector("#interface")?.classList.contains("theme-dark") ||
					doc.body.classList.contains("theme-dark"),
			);
			doc.body.appendChild(tooltip);
			this._roteTooltipEls.push(tooltip);
			button.addEventListener("mouseenter", () => {
				tooltip.style.display = "block";
				const rect = button.getBoundingClientRect();
				const width = tooltip.offsetWidth;
				const height = tooltip.offsetHeight;
				const win = getOwningWindow(button);
				tooltip.style.left = `${Math.max(12, Math.min(rect.left, win.innerWidth - width - 12))}px`;
				tooltip.style.top = `${rect.bottom + height + 8 < win.innerHeight ? rect.bottom + 8 : Math.max(12, rect.top - height - 8)}px`;
			});
			button.addEventListener("mouseleave", () => {
				tooltip.style.display = "none";
			});
		}

		// Tab switching (main tabs: clear subtab)
		form.querySelectorAll("[data-tab]:not([data-subtab])").forEach((el) => {
			el.addEventListener("click", (event) => {
				if (this.#executingCamp) return;
				const tab = event.currentTarget.dataset.tab;
				if (tab === "camp") {
					if (this.selectCamp()) this.render();
					return;
				}
				if (
					!this.camp &&
					this._currentTab !== "group" &&
					tab !== "group" &&
					(tab !== this._currentTab || this._subtab)
				)
					this.#revokeApproval();
				this.#setCamp(null);
				if (tab === "group" && game.user.isGM) this._sourceTab = "fellowship";
				this._currentTab = tab;
				this._subtab = "";
				if (tab === "quick") this.type = "quick";
				else if (tab === "detailed") this.type = "tracked";
				else if (tab === "group") this.type = "quick";
				this.#clearInvalidTradeMode();
				this.#saveState();
				this.render();
			});
		});

		// Subtabs (may also switch the main tab)
		form.querySelectorAll("[data-subtab]").forEach((el) => {
			el.addEventListener("click", (event) => {
				const target = event.currentTarget;
				if (this.#executingCamp) return;
				if (
					!this.camp &&
					this._currentTab !== "group" &&
					this._subtab !== target.dataset.subtab
				)
					this.#revokeApproval();
				this.#setCamp(null);
				const tab = target.dataset.tab;
				if (tab) {
					this.#saveState();
					this._currentTab = tab;
					if (tab === "quick") this.type = "quick";
					else if (tab === "detailed") this.type = "tracked";
				}
				this._subtab = target.dataset.subtab;
				if (this._subtab === "sacrifice") this.type = "sacrifice";
				else if (this._subtab === "reaction") this.type = "reaction";
				this.#clearInvalidTradeMode();
				this.#saveState();
				this.render();
			});
		});

		form
			.querySelector("[data-click='propose-sacrifice']")
			?.addEventListener("click", () => {
				if (game.user.isGM) this.#approveSacrifice(form);
				else this.#proposeSacrifice(form);
			});

		form
			.querySelector("[data-click='roll-sacrifice']")
			?.addEventListener("click", (event) => {
				const formData = new foundry.applications.ux.FormDataExtended(form);
				this._processSubmitData(event, form, formData);
			});

		form
			.querySelector("[data-click='cancel-group-roll']")
			?.addEventListener("click", (event) => {
				void LitmRollDialog.cancelGroupRequest(
					getActorFellowshipId(this.actor),
					event.currentTarget.dataset.requestId,
				);
			});

		form
			.querySelector("[data-click='moderate-roll']")
			?.addEventListener("click", () => {
				if (game.user.isGM) this.#approveRoll();
				else this.#requestRollApproval();
			});

		form
			.querySelector("[data-click='roll']")
			?.addEventListener("click", (event) => {
				const formData = new foundry.applications.ux.FormDataExtended(form);
				formData.object.shouldRoll = true;
				this._processSubmitData(event, form, formData);
			});

		form
			.querySelector("[data-click='camp-without-roll']")
			?.addEventListener("click", () => this.#resolveCampWithoutRoll());

		form.querySelectorAll("[data-sacrifice-input]").forEach((el) => {
			el.addEventListener("change", () => this.#syncSacrificeForm(form, true));
			if (el.matches("textarea, input[type='text']")) {
				el.addEventListener("input", () =>
					this.#syncSacrificeForm(form, false),
				);
			}
		});
		const achievementField = form.querySelector(
			'textarea[name="sacrificeAchievement"]',
		);
		const achievementPreview = form.querySelector(
			"[data-sacrifice-achievement-preview]",
		);
		if (achievementField && achievementPreview) {
			achievementField.addEventListener("focus", () => {
				this._sacrificeAchievementEditing = true;
			});
			achievementField.addEventListener("blur", () => {
				this._sacrificeAchievementEditing = false;
				void this.#showSacrificeAchievementPreview(
					achievementField,
					achievementPreview,
				);
			});
			const editAchievement = () => {
				achievementField.hidden = false;
				achievementPreview.hidden = true;
				achievementField.focus();
			};
			achievementPreview.addEventListener("click", editAchievement);
			achievementPreview.addEventListener("keydown", (event) => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				editAchievement();
			});
			if (!this._sacrificeAchievementEditing) {
				void this.#showSacrificeAchievementPreview(
					achievementField,
					achievementPreview,
				);
			}
		}

		form.querySelectorAll("[data-source-tab]").forEach((el) => {
			el.addEventListener("click", (event) => {
				this._sourceTab = event.currentTarget.dataset.sourceTab;
				this.render();
			});
		});

		form
			.querySelectorAll("[data-click='remove-selected-tag']")
			.forEach((el) => {
				el.addEventListener("click", (event) => {
					event.stopPropagation();
					const { id, ref, selectionActorId, selectionKind } =
						event.currentTarget.dataset;
					if (!id || !ref) return;
					if (selectionKind === "common") {
						void setCommonState(ref, id, null);
					} else if (selectionKind === "gm") {
						game.litm?.gmRemoveTagFromRoll?.(
							getActorFellowshipId(this.actor),
							ref,
							id,
						);
					} else {
						const actorId = selectionActorId || this.actorId;
						const actor = game.actors.get(actorId);
						if (!game.user.isGM && !actor?.isOwner) return;
						game.litm?.removeTagFromRoll?.(actorId, ref, id);
					}
				});
			});

		form.querySelectorAll("[data-tag-state]").forEach((button) => {
			button.addEventListener("click", () => {
				const tag = button.closest(".litm--roll-tag");
				const { id, ref, selectionActorId, selectionKind } = tag.dataset;
				// The starting direction may have changed since this row was rendered.
				const state =
					button.dataset.tagState === "initial"
						? initialDirection(
								ref,
								id,
								tag.dataset.tagType,
								tag.dataset.hindering === "true",
							)
						: button.dataset.tagState;
				if (selectionKind === "common") {
					void setCommonState(ref, id, state);
				} else if (selectionKind === "gm") {
					game.litm.gmAddTagToRoll(
						getActorFellowshipId(this.actor),
						ref,
						id,
						state,
					);
				} else {
					const actorId = selectionActorId || this.actorId;
					if (
						selectionActorId &&
						!game.user.isGM &&
						!game.actors.get(actorId)?.isOwner
					)
						return;
					game.litm.addTagToRoll(actorId, ref, id, state);
				}
			});
		});

		// Catalog clicks toggle membership. The selected rows edit the current state.
		form.querySelectorAll("[data-click='toggle-roll-tag']").forEach((el) => {
			el.addEventListener("click", () => {
				const { id, ref, tagType, crispy, hindering } = el.dataset;
				if (!id || !ref || tagType === "limit") return;
				if (
					this._currentTab === "group" &&
					commonState(ref, id) === undefined
				) {
					const fellowshipId = getActorFellowshipId(this.actor);
					if (groupSelected(fellowshipId, ref, id)) {
						game.litm.gmRemoveTagFromRoll(fellowshipId, ref, id);
						return;
					}
					if (game.user.isGM) {
						game.litm.gmAddTagToRoll(
							fellowshipId,
							ref,
							id,
							initialDirection(ref, id, tagType, hindering === "true"),
						);
						return;
					}
				}
				void toggleRollTag({
					actor: this.actor,
					rollActor: this.actor,
					ref,
					tagId: id,
					tagType,
					isCrispy: crispy === "true",
					isHindering: hindering === "true",
				});
			});
		});

		// Might radios
		form
			.querySelectorAll('input[name="might"]')
			.forEach((el) =>
				el.addEventListener("change", this.#handleMightChange.bind(this)),
			);

		// Modifier input
		form
			.querySelectorAll("[data-update='modifier']")
			.forEach((el) =>
				el.addEventListener("change", this.#handleModifierChange.bind(this)),
			);

		// Type radios
		form
			.querySelectorAll('input[name="type"]')
			.forEach((el) =>
				el.addEventListener("change", this.#handleTypeChange.bind(this)),
			);

		// Modifier +/- buttons
		form.querySelectorAll("[data-click='mod-inc']").forEach((el) => {
			el.addEventListener("click", () => {
				if (
					this._subtab === "sacrifice" &&
					this._sacrifice.state === "approved"
				) {
					this._sacrifice.state = "changed";
				}
				this._modifier += 1;
				const input = this.element.querySelector('[data-update="modifier"]');
				if (input) input.value = this._modifier;
				this.#saveState();
				this._updateTradeUI();
				this._dispatchUpdate();
				if (this._subtab === "sacrifice") this.#broadcastSacrifice();
			});
		});
		form.querySelectorAll("[data-click='mod-dec']").forEach((el) => {
			el.addEventListener("click", () => {
				if (
					this._subtab === "sacrifice" &&
					this._sacrifice.state === "approved"
				) {
					this._sacrifice.state = "changed";
				}
				this._modifier -= 1;
				const input = this.element.querySelector('[data-update="modifier"]');
				if (input) input.value = this._modifier;
				this.#saveState();
				this._updateTradeUI();
				this._dispatchUpdate();
				if (this._subtab === "sacrifice") this.#broadcastSacrifice();
			});
		});

		// Trade buttons
		form
			.querySelectorAll(
				"[data-click='trade-caution'], [data-click='trade-hedge']",
			)
			.forEach((el) => {
				el.addEventListener("click", this.#handleTrade.bind(this));
			});

		// Might tooltip
		this._cleanupTooltip();
		const wrapper = form.querySelector(".litm--might-name-wrapper");
		const tooltip = form.querySelector(".litm--might-tooltip");
		if (wrapper && tooltip) {
			this._bindMightTooltip(wrapper, tooltip);
		}

		// Switching actors replaces the portrait before the browser can deliver dblclick.
		let pendingTab;
		for (const portrait of form.querySelectorAll("[data-actor-portrait]")) {
			if (portrait.closest("[data-click='toggle-roll-tag']"))
				portrait.addEventListener("click", (event) => event.stopPropagation());
			const tab = portrait.closest("[data-actor-tab]");
			if (tab) {
				portrait.addEventListener("click", (event) => {
					event.stopPropagation();
					clearTimeout(pendingTab);
					if (event.detail < 2)
						pendingTab = setTimeout(() => {
							if (tab.isConnected) tab.click();
						}, 300);
				});
			}
			portrait.addEventListener("dblclick", (event) => {
				event.preventDefault();
				event.stopPropagation();
				clearTimeout(pendingTab);
				const actor = this.#resolveRefActor(portrait.dataset.actorPortrait);
				actor?.sheet?.render({ force: true });
			});
		}

		// GM actor tabs
		form.querySelectorAll("[data-actor-tab]").forEach((el) => {
			el.addEventListener("click", (event) => {
				if (this.#executingCamp) return;
				clearTimeout(pendingTab);
				const actorId = event.currentTarget.dataset.actorTab;
				if (this._currentTab === "group") {
					this._currentTab = this.type === "tracked" ? "detailed" : "quick";
					this._sourceTab = "hero";
					if (actorId === this.actorId) this.render();
				}
				if (actorId && actorId !== this.actorId) {
					this.#setCamp(null);
					this.#saveState();
					this.actorId = actorId;
					const newActor = game.actors.get(actorId);
					if (newActor)
						this.speaker = CONFIG.ChatMessage.documentClass.getSpeaker({
							actor: newActor,
						});
					this.#restoreState();
					this.render();
				}
			});
		});
	}

	/** Extract story tags and statuses from any actor (works for characters, challenges, etc.) */
	#getActorEffects(actor) {
		// Use DataModel getters if available (character actors)
		if (actor.system?.storyTags || actor.system?.statuses) {
			return {
				storyTags: [...(actor.system?.storyTags ?? [])],
				statuses: [...(actor.system?.statuses ?? [])],
			};
		}
		// Fallback: read from appliedEffects flags (challenge actors, etc.)
		const storyTags = [];
		const statuses = [];
		for (const effect of actor.appliedEffects ?? []) {
			const flags = effect.flags?.["litm-rn"];
			if (!flags) continue;
			if (flags.type === "status") {
				statuses.push({
					...flags,
					type: "status",
					value: flags.values?.findLast((v) => !!v) ?? 0,
					id: effect.id,
					name: effect.name,
				});
			} else if (flags.type === "might") {
				statuses.push({
					...flags,
					type: "might",
					value: flags.value ?? 0,
					id: effect.id,
					name: effect.name,
				});
			} else if (flags.type === "tag" || !flags.type) {
				storyTags.push({
					...flags,
					type: "tag",
					id: effect.id,
					name: effect.name,
				});
			}
		}
		return { storyTags, statuses };
	}

	/** Search all sources on a specific actor for a tag by id */
	#findTagOnActor(id, actor) {
		if (!actor) return null;
		// Structured tags take precedence over their mirrored ActiveEffects.
		for (const theme of actor.system.themes || []) {
			if (theme.themeTag?.id === id) return theme.themeTag;
			for (const t of theme.powerTags ?? []) {
				if (t.id === id) return t;
			}
			for (const t of theme.weaknessTags ?? []) {
				if (t.id === id) return t;
			}
		}
		// Embedded Story Themes use the actor's roll-selection ref as well.
		for (const story of actor.items ?? []) {
			if (story.type !== "story" || story.system.isArchived) continue;
			for (const tag of [
				story.system.themeTag,
				...(story.system.powerTags ?? []),
			]) {
				if (tag?.id === id) return tag;
			}
			for (const tag of story.system.weaknessTags ?? []) {
				if (tag.id === id) return tag;
			}
		}
		// Character backpack tags
		for (const t of actor.system.backpackTags ?? []) {
			if (t.id === id) return t;
		}
		for (const relationship of actor.system.fellowRelationships ?? []) {
			if (relationship.id !== id) continue;
			const source =
				relationship instanceof foundry.abstract.DataModel
					? relationship.toObject()
					: { ...relationship };
			return { ...source, type: "hero" };
		}
		// Effects (story tags and statuses)
		const { storyTags, statuses } = this.#getActorEffects(actor);

		for (const effect of [...storyTags, ...statuses]) {
			if (effect.id === id) return effect;
		}
		// Sheets and the manager also list effects absent from appliedEffects.
		const effect = actor.effects?.get?.(id);
		const flags = effect?.flags?.["litm-rn"];
		if (!flags?.ownerType && ["tag", "status", "might"].includes(flags?.type))
			return { ...flags, id, name: effect.name };
		// Fellowship
		if (actor.system?.fellowship) {
			for (const t of actor.system.fellowship.system.allTags ?? []) {
				if (t.id === id) return t;
			}
		}
		return null;
	}

	#handleMightChange(event) {
		const value = Number.parseInt(event.currentTarget.value);
		this._might = value || 0;
		this.#saveState();
		this._updateTradeUI();
		this._dispatchUpdate();
	}

	#handleModifierChange(event) {
		const input = event.currentTarget;
		if (
			this._subtab === "sacrifice" &&
			Number(input.value) !== this._modifier &&
			this._sacrifice.state === "approved"
		) {
			this._sacrifice.state = "changed";
		}
		this._modifier = Number(input.value) || 0;
		this.#saveState();
		this._updateTradeUI();
		this._dispatchUpdate();
		if (this._subtab === "sacrifice") this.#broadcastSacrifice();
	}

	#handleTypeChange(event) {
		this.type = event.currentTarget.value;
		this.#clearInvalidTradeMode();
		this.#saveState();
		this._dispatchUpdate();
		this.render();
	}

	#handleTrade(event) {
		const action = event.currentTarget.dataset.click;
		if (action === "trade-caution") {
			if (!this.canThrowCaution) return;
			this._tradeMode = this._tradeMode === "caution" ? "" : "caution";
		} else if (action === "trade-hedge") {
			if (!this.canHedgeRisks) return;
			this._tradeMode = this._tradeMode === "hedge" ? "" : "hedge";
		}
		this.#saveState();
		this._dispatchUpdate();
		this.render();
	}

	#clearInvalidTradeMode() {
		const unavailable =
			(!this.camp && this.type !== "tracked") ||
			this._currentTab !== "detailed" ||
			Boolean(this._subtab);
		const invalidCaution =
			this._tradeMode === "caution" && !this.canThrowCaution;
		const invalidHedge = this._tradeMode === "hedge" && !this.canHedgeRisks;
		if (!this._tradeMode || (!unavailable && !invalidCaution && !invalidHedge))
			return false;
		this._tradeMode = "";
		return true;
	}

	_updateTradeUI() {
		const el = this.element;
		if (!el) return;
		if (this.#clearInvalidTradeMode()) {
			this.#saveState();
			el.querySelector(".litm--roll-trade-info")?.classList.remove(
				"is-visible",
			);
			const tradeModeInput = el.querySelector('input[name="tradeMode"]');
			if (tradeModeInput) tradeModeInput.value = "";
		}
		const totalPowerEl = el.querySelector("[data-update='totalPower']");
		if (totalPowerEl) totalPowerEl.textContent = this.totalPower;
		this.#invalidateRollApproval();
		const spendPowerEl = el.querySelector("[data-update='spendPower']");
		if (spendPowerEl) spendPowerEl.textContent = this.spendPower;
		const campSpendPowerEl = el.querySelector("[data-update='campSpendPower']");
		if (campSpendPowerEl)
			campSpendPowerEl.textContent = Math.ceil(this.basePower / 2);
		const campWithoutRollButton = el.querySelector(
			"[data-click='camp-without-roll']",
		);
		if (campWithoutRollButton)
			campWithoutRollButton.disabled = this.basePower < 1 || this.#campBlocked;
		const cautionBtn = el.querySelector(".litm--trade-caution");
		const hedgeBtn = el.querySelector(".litm--trade-hedge");
		if (cautionBtn) {
			cautionBtn.disabled = !this.canThrowCaution;
			cautionBtn.classList.toggle("active", this._tradeMode === "caution");
		}
		if (hedgeBtn) {
			hedgeBtn.disabled = !this.canHedgeRisks;
			hedgeBtn.classList.toggle("active", this._tradeMode === "hedge");
		}
	}

	_bindMightTooltip(wrapper, tooltip) {
		const tooltipEl = tooltip;
		this._tooltipEl = tooltipEl;
		const doc = getOwningDocument(wrapper);
		const win = getOwningWindow(wrapper);
		doc.body.appendChild(tooltipEl);

		wrapper.addEventListener("mouseenter", () => {
			if (!tooltipEl.isConnected) return;
			const rect = wrapper.getBoundingClientRect();
			tooltipEl.style.display = "block";
			const tooltipRect = tooltipEl.getBoundingClientRect();
			let left = rect.left + rect.width / 2 - tooltipRect.width / 2;
			let top = rect.top - tooltipRect.height - 8;
			if (left < 4) left = 4;
			if (left + tooltipRect.width > win.innerWidth - 4) {
				left = win.innerWidth - tooltipRect.width - 4;
			}
			if (top < 4) {
				top = rect.bottom + 8;
				tooltipEl.classList.add("litm--might-tooltip-below");
			} else {
				tooltipEl.classList.remove("litm--might-tooltip-below");
			}
			tooltipEl.style.left = `${left}px`;
			tooltipEl.style.top = `${top}px`;
		});

		wrapper.addEventListener("mouseleave", () => {
			tooltipEl.style.display = "none";
		});
	}

	/** Programmatic add (called from character sheet) */
	addTag(tag, toBurn) {
		const ref = tag.actorId === this.actorId ? this.actor.uuid : "fellowship";
		const state = toBurn
			? this.#statesForType(tag.type, true, tag.isHindering).state
			: initialDirection(ref, tag.id, tag.type, tag.isHindering);
		game.litm?.addTagToRoll?.(this.actorId, ref, tag.id, state);
	}

	/** Programmatic remove (called from character sheet) */
	removeTag(tag) {
		game.litm?.removeTagFromActorRoll?.(this.actorId, tag.id);
	}

	async reset() {
		this._modifier = 0;
		this._might = 0;
		this._tradeMode = "";
		this._selectedRoteKey = "";
		this._sacrifice = {
			level: "painful",
			themeId: "",
			statusName: "",
			achievement: "",
			state: "draft",
			proposerId: "",
		};
		this._rollApproval = { state: "draft", power: null, userId: "" };
		this.#saveState();
		const hadSelection = game.litm?.rollSelection?.has(this.actorId);
		game.litm?.clearActorRollSelection?.(this.actorId);
		if (!hadSelection && this.rendered) this.render();
	}

	/** No-op — kept for external callers; _prepareContext reads fresh data each render */
	refreshTags() {}

	async _processSubmitData(event, form, formData) {
		if (this.#executingCamp) return;
		const originalCamp = this.camp;
		const originalActor = this.actorId;
		if (event?.currentTarget?.dataset?.campRoll && !originalCamp) return;
		const data = formData.object;
		const { actorId, type, shouldRoll, modifier, might, tradeMode } = data;
		if (this._subtab === "sacrifice") {
			this.#readSacrificeForm(formData.object);
			if (!this.#validateSacrifice()) return;
			if (
				!game.user.isGM &&
				game.settings.get("litm-rn", "block_rolls_until_moderated") &&
				this._sacrifice.state !== "approved"
			)
				return;
			const rollData = {
				actorId: actorId ?? this.actorId,
				type: "sacrifice",
				rollTypeLabel: this.rollTypeLabel,
				tags: [],
				title: t("Litm.ui.subtab-sacrifice"),
				speaker: this.speaker,
				modifier: modifier ?? this._modifier,
				might: 0,
				tradeMode: "",
				sacrifice: this.#sacrificeData(),
			};
			this.#clearSacrificeProposal(true);
			return LitmRollDialog.roll(rollData);
		}
		const isGroup = this._currentTab === "group";
		const groupRequest = isGroup
			? LitmRollDialog.#pendingGroupRequest(getActorFellowshipId(this.actor))
			: null;
		if (isGroup && !game.user.isGM && !groupRequest) return;
		const groupData = isGroup ? this.#getAllGroupTags() : null;
		const tags = isGroup ? groupData.tags : this.#getAllSelectedTags();
		let selectedRote = null;
		if (
			shouldRoll &&
			!isGroup &&
			this._subtab !== "sacrifice" &&
			this._selectedRoteKey
		) {
			const candidates = await this.#rollRoteCandidates(tags, { fresh: true });
			selectedRote = candidates.find(
				(rote) => rote.key === this._selectedRoteKey,
			);
			if (!selectedRote) {
				const selectedRoteKey = this._selectedRoteKey;
				const tagStillSelected = [...this.#getSelection()].some(
					([ref, tagMap]) =>
						[...tagMap].some(
							([tagId, state]) =>
								`${ref}::${tagId}` === selectedRoteKey &&
								["positive", "burned"].includes(state),
						),
				);
				this._selectedRoteKey = "";
				this.#revokeApproval();
				this.#saveState();
				this._dispatchUpdate();
				if (tagStillSelected) {
					this.render();
					ui.notifications.warn(t("Litm.rote.roll-unavailable"));
					return;
				}
			}
		}
		const rollType = isGroup
			? "quick"
			: this.camp
				? "tracked"
				: (type ?? this.type);
		const rollTypeLabel = this.rollTypeLabel;

		const rollData = {
			actorId: actorId ?? this.actorId,
			type: rollType,
			rollTypeLabel,
			tags,
			title: rollTypeLabel,
			speaker: this.speaker,
			modifier: (modifier ?? this._modifier) + (Number(this.camp?.bonus) || 0),
			might: might ?? this._might,
			tradeMode:
				this._currentTab === "detailed" &&
				!this._subtab &&
				(this.camp || (type ?? this.type) === "tracked")
					? tradeMode || ""
					: "",
			participants: groupData?.participants?.length
				? groupData.participants
				: null,
			groupRequestId: groupRequest?.id ?? null,
			fellowshipId: isGroup ? getActorFellowshipId(this.actor) : null,
			isGroup,
			campBonus: Number(this.camp?.bonus) || 0,
			campLabel: this.camp
				? this.camp.duration === "camp"
					? t("Litm.camp.duration-camp")
					: t("Litm.camp.duration-sojourn")
				: "",
			campFellowshipId: this.camp?.fellowshipId ?? null,
			isCampAction: !!this.camp,
			rote: selectedRote
				? {
						ref: selectedRote.ref,
						tagId: selectedRote.tagId,
						uuid: selectedRote.uuid,
						name: selectedRote.name,
						img: selectedRote.img,
						effects: selectedRote.effects,
						consequences: selectedRote.consequences,
					}
				: null,
		};

		if (shouldRoll) {
			this.#invalidateRollApproval(true, tags, rollData);
			const approved =
				this._rollApproval.state === "approved" &&
				!this._rollApproval.awaitingSelection;
			if (
				!game.user.isGM &&
				game.settings.get("litm-rn", "block_rolls_until_moderated") &&
				!approved
			)
				return;
			if (this.camp !== originalCamp || this.actorId !== originalActor) return;
			if (!this.camp) return LitmRollDialog.roll(rollData);
			if (rollData.actorId !== this.actorId) return;
			return this.#executeCamp((campAction) =>
				LitmRollDialog.roll({ ...rollData, campAction }),
			);
		}
	}

	async #resolveCampWithoutRoll() {
		if (!this.camp || this.basePower < 1 || this.#campBlocked) return;
		const originalCamp = this.camp;
		const originalPower = this.basePower;
		let selectedRote = null;
		if (this._selectedRoteKey) {
			const candidates = await this.#rollRoteCandidates(
				this.#getAllSelectedTags(),
				{ fresh: true },
			);
			selectedRote =
				candidates.find((rote) => rote.key === this._selectedRoteKey) ?? null;
			if (!selectedRote) {
				ui.notifications.warn(t("Litm.rote.roll-unavailable"));
				return;
			}
		}
		const safePower = this.basePower;
		const spendPower = Math.ceil(safePower / 2);
		const filtered = LitmRollDialog.#filterTags(this.#getAllSelectedTags());
		const preview = new game.litm.LitmRoll(
			"0",
			{},
			{
				actorId: this.actorId,
				rollId: foundry.utils.randomID(),
				tokenId: getActorTokenId(this.actorId, this.speaker?.token),
				targetIds: [...(game.user.targets ?? [])].map((token) => token.id),
				type: "tracked",
				rollTypeLabel: this.rollTypeLabel,
				...filtered,
				totalPower: safePower,
				spendPower,
				modifier: this._modifier + (Number(this.camp?.bonus) || 0),
				displayModifier: this._modifier,
				campBonus: Number(this.camp?.bonus) || 0,
				campLabel:
					this.camp.duration === "camp"
						? t("Litm.camp.duration-camp")
						: t("Litm.camp.duration-sojourn"),
				might: this._might,
				tradeMode: "",
				sceneId: canvas.scene?.id ?? null,
				campFellowshipId: this.camp.fellowshipId,
				isCampAction: true,
				rote: selectedRote
					? {
							uuid: selectedRote.uuid,
							ref: selectedRote.ref,
							tagId: selectedRote.tagId,
							name: selectedRote.name,
							img: selectedRote.img,
							effects: selectedRote.effects,
							consequences: selectedRote.consequences,
						}
					: null,
				safeCamp: true,
				_total: 0,
				_outcome: null,
			},
		);
		const enrich = (value) =>
			foundry.applications.ux.TextEditor.implementation.enrichHTML(
				value || "",
				{ secrets: false },
			);
		const chatRote = selectedRote
			? {
					uuid: selectedRote.uuid,
					name: selectedRote.name,
					img: selectedRote.img,
					effects: await Promise.all(
						(selectedRote.effects ?? [])
							.filter((effect) => effect.description?.trim())
							.map(async (effect) => ({
								label: t(`Litm.rote.types.${effect.type}`),
								html: await enrich(effect.description),
							})),
					),
					consequences: await Promise.all(
						(selectedRote.consequences ?? [])
							.filter((value) => value?.trim())
							.map(enrich),
					),
				}
			: null;
		const content = await foundry.applications.handlebars.renderTemplate(
			game.litm.LitmRoll.CHAT_TEMPLATE,
			{
				actor: this.actor,
				outcome: { label: "", description: "" },
				power: spendPower,
				tooltip: await preview.getTooltip(),
				total: safePower,
				type: "tracked",
				safeCamp: true,
				rote: chatRote,
				tradeMode: "",
			},
		);
		if (originalCamp !== this.camp || this.basePower !== originalPower) return;
		const message = await this.#executeCamp((action) =>
			CONFIG.ChatMessage.documentClass.create({
				content,
				speaker: this.speaker,
				flavor: this.rollTypeLabel,
				flags: {
					"litm-rn": {
						campAction: {
							...action,
							method: "spend",
							power: safePower,
							spendPower,
						},
						...(selectedRote
							? {
									roteAutomation: {
										rollId: preview.litm.rollId,
										actorId: this.actorId,
										roteUuid: selectedRote.uuid,
										ref: selectedRote.ref,
										tagId: selectedRote.tagId,
									},
								}
							: {}),
					},
				},
			}),
		);
		if (!message) return;
		try {
			if (game.user.isGM) {
				const automation = await game.litm.runRoteAutomation?.({
					actorId: this.actorId,
					roteUuid: selectedRote?.uuid,
					roteRef: selectedRote?.ref,
					roteTagId: selectedRote?.tagId,
					rollId: preview.litm.rollId,
					mode: "campNoRoll",
					rollType: "tracked",
					outcome: "success",
					totalPower: safePower,
					isCampAction: true,
					sceneId: preview.litm.sceneId,
					initiatorId: game.user.id,
					messageId: message?.id,
					tokenId: preview.litm.tokenId,
					targetIds: preview.litm.targetIds,
				});
				const report = await game.litm.LitmRoll.postRollProcessing(preview);
				report.failed += automation?.failed ?? 0;
				if (report?.failed > 0)
					ui.notifications.warn(t("Litm.ui.post-roll-partial-failure"));
			} else {
				await Sockets.requestPostRollProcessing({
					...preview.litm,
					messageId: message?.id,
					_total: 0,
					_outcome: null,
				});
			}
		} finally {
			await this.reset();
			await this.close();
		}
	}

	/** Send the current roll to every active Narrator for review. */
	#requestRollApproval() {
		if (!game.users.some((user) => user.isGM && user.active)) {
			ui.notifications.warn(t("Litm.ui.roll-no-active-gm"));
			return;
		}
		Sockets.dispatch("requestRollApproval", this.#rollModerationData());
		ui.notifications.info(t("Litm.ui.roll-approval-request-sent"));
	}

	/** Approve the active roll and synchronize it with actor owners. */
	async #approveRoll() {
		const actorId = this.actorId;
		const tab = this._currentTab;
		const subtab = this._subtab;
		const camp = this.camp;
		const unchanged = () =>
			actorId === this.actorId &&
			tab === this._currentTab &&
			subtab === this._subtab &&
			camp === this.camp;
		for (let write = pendingCommonEdit(); write; write = pendingCommonEdit()) {
			if ((await write) === false || !unchanged()) return;
		}
		const group = tab === "group";
		// Publishing the request immediately includes the heroes' prepared selections.
		const tags = group
			? this.#getAllGroupTags(true).tags
			: this.#getAllSelectedTags();
		const power = this.#rollPowerFor(this.#basePowerFor(tags));
		const approval = {
			reviewId: foundry.utils.randomID(),
			signature: group ? null : this.#approvalSignature(tags),
			view: this.#approvalView(),
			state: "approved",
			power,
			userId: this._rollApproval.userId || game.user.id,
		};
		const data = this.#rollModerationData(power);
		if (group) {
			const fellowship = this.actor.system.fellowship;
			const request = {
				...data,
				fellowshipId: fellowship.id,
				id: approval.reviewId,
			};
			await fellowship.setFlag("litm-rn", "groupRollRequest", request);
			if (LitmRollDialog.#pendingGroupRequest(fellowship.id)?.id !== request.id)
				return;
			if (getActorFellowshipId(this.actor) === fellowship.id)
				this._groupApproval = approval;
			Sockets.dispatch("requestGroupRoll", request);
		} else {
			this._rollApproval = approval;
			this.#saveState();
			const review = {
				...data,
				reviewId: approval.reviewId,
				signature: approval.signature,
			};
			if (review.camp) game.litm.CampDialog.approveRoll(review);
			Sockets.dispatch("approveRoll", review);
		}
		this.render();
	}

	/** Return the serializable state required to reopen this exact roll view. */
	#rollModerationData(power = this.totalPower) {
		return {
			actorId: this.actorId,
			userId: this._rollApproval.userId || game.user.id,
			power,
			modifier: this._modifier,
			might: this._might,
			tradeMode: this._tradeMode,
			selectedRoteKey: this._selectedRoteKey,
			currentTab: this._currentTab,
			subtab: this._subtab,
			type: this.type,
			camp: this.camp ? foundry.utils.deepClone(this.camp) : null,
		};
	}

	#approvalView() {
		return {
			type: this.type,
			_currentTab: this._currentTab,
			_subtab: this._subtab,
		};
	}

	/** Compare only active contributions. Order and local display labels do not matter. */
	#approvalSignature(tags = this.#getAllSelectedTags(), submitted = null) {
		const active = tags
			.filter((tag) => tag.state)
			.map((tag) => [
				tag._ref,
				tag.id,
				tag.type,
				tag.state,
				tag.type === "status" || tag.type === "might"
					? Number(tag.value) || 0
					: null,
				Boolean(tag.isCrispy),
			]);
		active.sort(([refA, idA], [refB, idB]) =>
			refA < refB ? -1 : refA > refB ? 1 : idA < idB ? -1 : idA > idB ? 1 : 0,
		);
		return JSON.stringify([
			submitted?.actorId ?? this.actorId,
			submitted?.type ?? this.type,
			this._currentTab,
			this._subtab,
			Number(
				submitted?.modifier ?? this._modifier + (Number(this.camp?.bonus) || 0),
			),
			Number(submitted?.might ?? this._might),
			submitted?.tradeMode ?? this._tradeMode,
			this._selectedRoteKey,
			active,
		]);
	}

	#matchesApproval(tags, submitted) {
		const approval = this._rollApproval;
		if (approval.state !== "approved") return false;
		// A group request intentionally starts before the heroes contribute.
		if (this._currentTab === "group")
			return (
				approval.power ===
				(tags ? this.#rollPowerFor(this.#basePowerFor(tags)) : this.totalPower)
			);
		return approval.signature === this.#approvalSignature(tags, submitted);
	}

	#revokeApproval() {
		if (this._rollApproval.state !== "approved") return;
		const { reviewId } = this._rollApproval;
		this._rollApproval = { state: "draft", power: null, userId: "" };
		this.#saveState();
		if (this._currentTab !== "group")
			Sockets.dispatch("clearRollApproval", {
				actorId: this.actorId,
				reviewId,
			});
	}

	#invalidateRollApproval(rerender = true, tags = undefined, submitted = null) {
		const approval = this._rollApproval;
		if (approval.state !== "approved") return;
		if (this.#matchesApproval(tags, submitted)) {
			if (approval.awaitingSelection) {
				delete approval.awaitingSelection;
				this.#saveState();
			}
			return;
		}
		// An approval can arrive before the corresponding selection update.
		// Keep the roll blocked locally without broadcasting a false revocation.
		if (approval.awaitingSelection && !submitted) return;
		this.#revokeApproval();
		if (rerender && this.rendered) this.render();
	}

	/** Save current per-actor state (modifier/might/tradeMode) to the static map */
	#saveState() {
		if (!this.actorId) return;
		LitmRollDialog.#actorStates.set(this.actorId, {
			modifier: this._modifier,
			might: this._might,
			tradeMode: this._tradeMode,
			selectedRoteKey: this._selectedRoteKey,
			sacrifice: { ...this._sacrifice },
			rollApproval: { ...this._personalApproval },
		});
	}

	/** Restore per-actor state from the static map (tab/subtab are global, not per-actor) */
	#restoreState() {
		if (!this.actorId) return;
		const state = LitmRollDialog.#actorStates.get(this.actorId);
		if (state) {
			this._modifier = state.modifier ?? 0;
			this._might = state.might ?? 0;
			this._tradeMode = state.tradeMode ?? "";
			this._selectedRoteKey = state.selectedRoteKey ?? "";
			this._sacrifice = { ...this._sacrifice, ...state.sacrifice };
			this._personalApproval = { ...state.rollApproval };
			if (
				this._personalApproval.state === "approved" &&
				this._personalApproval.view
			)
				Object.assign(this, this._personalApproval.view);
		} else {
			this._modifier = 0;
			this._might = 0;
			this._tradeMode = "";
			this._selectedRoteKey = "";
			this._sacrifice = {
				level: "painful",
				themeId: "",
				statusName: "",
				achievement: "",
				state: "draft",
				proposerId: "",
			};
			this._rollApproval = { state: "draft", power: null, userId: "" };
		}
	}

	_dispatchUpdate() {
		if (this._currentTab === "group") {
			Sockets.dispatch("updateGroupControls", {
				fellowshipId: getActorFellowshipId(this.actor),
				modifier: this._modifier,
				might: this._might,
			});
			return;
		}
		Sockets.dispatch("updateRollDialog", {
			actorId: this.actorId,
			modifier: this._modifier,
			might: this._might,
			tradeMode: this._tradeMode,
			selectedRoteKey: this._selectedRoteKey,
			camp: this.camp ? foundry.utils.deepClone(this.camp) : null,
		});
	}

	/** Return an existing roll dialog for the same actor and optional Camp activity. */
	static findOpen(actorId, camp = null) {
		return (
			[...this.#instances].find((dialog) => {
				if (dialog.actorId !== actorId) return false;
				if (!camp) return !dialog.camp;
				return (
					dialog.camp?.sessionId === camp.sessionId &&
					dialog.camp?.phaseIndex === camp.phaseIndex
				);
			}) ?? null
		);
	}

	/** Open or retarget the Narrator's single reusable roll dialog. */
	static openForGm(actorId, { camp = null, type = null, group = false } = {}) {
		if (!game.user.isGM || !actorId) return null;
		let dialog = game.litm?.gmRollDialog;
		if (!(dialog instanceof LitmRollDialog)) {
			dialog = new LitmRollDialog(actorId, {
				camp,
				type: type ?? (camp ? "tracked" : "quick"),
			});
			game.litm.gmRollDialog = dialog;
		} else if (dialog.actorId !== actorId) {
			dialog.switchTab(actorId);
		}
		const previousCamp = dialog.camp;
		const nextType = group
			? "quick"
			: (type ??
				(camp
					? "tracked"
					: previousCamp || dialog._currentTab === "group"
						? "quick"
						: dialog.type));
		dialog.receiveUpdate({
			actorId,
			camp,
			type: nextType,
			currentTab: group
				? "group"
				: camp || nextType === "tracked"
					? "detailed"
					: "quick",
			subtab: "",
		});
		dialog.render({ force: true });
		return dialog;
	}

	/** Return the serializable Sacrifice form data. */
	#sacrificeData() {
		return {
			level: this._sacrifice.level,
			themeId: this._sacrifice.themeId,
			statusName: this._sacrifice.statusName,
			achievement: this._sacrifice.achievement,
			state: this._sacrifice.state,
			proposerId: this._sacrifice.proposerId,
		};
	}

	/** Read the Sacrifice controls from submitted form data. */
	#readSacrificeForm(data) {
		const previous = JSON.stringify([
			this._sacrifice.level,
			this._sacrifice.themeId,
			this._sacrifice.statusName,
			this._sacrifice.achievement,
			Number(this._modifier) || 0,
		]);
		this._sacrifice.level = data.sacrificeLevel || this._sacrifice.level;
		this._sacrifice.themeId = data.sacrificeThemeId || "";
		this._sacrifice.statusName = String(data.sacrificeStatusName || "");
		this._sacrifice.achievement = String(data.sacrificeAchievement || "");
		if (data.modifier !== undefined)
			this._modifier = Number(data.modifier) || 0;
		const current = JSON.stringify([
			this._sacrifice.level,
			this._sacrifice.themeId,
			this._sacrifice.statusName,
			this._sacrifice.achievement,
			Number(data.modifier ?? this._modifier) || 0,
		]);
		if (previous !== current && this._sacrifice.state === "approved") {
			this._sacrifice.state = "changed";
		}
		return previous !== current;
	}

	/** Show enriched achievement text after editing, keeping the textarea as the form value. */
	async #showSacrificeAchievementPreview(field, preview) {
		const value = field.value.trim();
		if (!value) {
			field.hidden = false;
			preview.hidden = true;
			preview.replaceChildren();
			return;
		}
		const html =
			await foundry.applications.ux.TextEditor.implementation.enrichHTML(
				value,
				{
					secrets: false,
				},
			);
		if (
			!field.isConnected ||
			this._sacrificeAchievementEditing ||
			field.value.trim() !== value
		)
			return;
		preview.innerHTML = html;
		field.hidden = true;
		preview.hidden = false;
	}

	/** Synchronize Sacrifice controls; text fields are debounced to preserve typing. */
	#syncSacrificeForm(form, rerender) {
		const formData = new foundry.applications.ux.FormDataExtended(form);
		const wasApproved = this._sacrifice.state === "approved";
		if (!this.#readSacrificeForm(formData.object)) return;
		if (!this._sacrifice.proposerId && !game.user.isGM) {
			this._sacrifice.proposerId = game.user.id;
		}
		this.#saveState();
		clearTimeout(this._sacrificeSyncTimeout);
		const dispatchSync = () =>
			Sockets.dispatch("syncSacrifice", {
				actorId: this.actorId,
				modifier: this._modifier,
				sacrifice: this.#sacrificeData(),
			});
		if (rerender) {
			dispatchSync();
			this.render();
		} else {
			if (wasApproved && this._sacrifice.state === "changed") {
				const state = this.element?.querySelector(".litm--sacrifice-state");
				if (state) {
					state.className = "litm--sacrifice-state changed";
					state.innerHTML = `<i class="fas fa-triangle-exclamation"></i> ${t("Litm.ui.sacrifice-changed-indicator")}`;
				}
				const rollButton = this.element?.querySelector(
					"[data-click='roll-sacrifice']",
				);
				rollButton?.classList.remove("approved");
				if (
					rollButton &&
					!game.user.isGM &&
					game.settings.get("litm-rn", "block_rolls_until_moderated")
				) {
					rollButton.disabled = true;
				}
			}
			this._sacrificeSyncTimeout = setTimeout(dispatchSync, 250);
		}
	}

	/** Broadcast the current Sacrifice state after a non-text control changes. */
	#broadcastSacrifice() {
		this.#saveState();
		Sockets.dispatch("syncSacrifice", {
			actorId: this.actorId,
			modifier: this._modifier,
			sacrifice: this.#sacrificeData(),
		});
		if (this.rendered) this.render();
	}

	/** Validate the required Sacrifice choices before proposing or rolling. */
	#validateSacrifice() {
		if (!this._sacrifice.themeId) {
			ui.notifications.warn(t("Litm.ui.sacrifice-select-theme-warning"));
			return false;
		}
		if (
			this._sacrifice.level === "grave" &&
			!this._sacrifice.statusName.trim()
		) {
			ui.notifications.warn(t("Litm.ui.sacrifice-status-warning"));
			return false;
		}
		return true;
	}

	/** Send the current Sacrifice proposal to the active Narrator. */
	#proposeSacrifice(form) {
		const formData = new foundry.applications.ux.FormDataExtended(form);
		this.#readSacrificeForm(formData.object);
		if (!this.#validateSacrifice()) return;
		const activeGM =
			game.users.activeGM ??
			game.users.find((user) => user.isGM && user.active);
		if (!activeGM) {
			ui.notifications.warn(t("Litm.ui.sacrifice-no-active-gm"));
			return;
		}
		this._sacrifice.state = "pending";
		this._sacrifice.proposerId = game.user.id;
		Sockets.dispatch("proposeSacrifice", {
			actorId: this.actorId,
			userId: game.user.id,
			modifier: this._modifier,
			sacrifice: this.#sacrificeData(),
		});
		ui.notifications.info(t("Litm.ui.sacrifice-proposal-sent"));
		this.render();
	}

	/** Approve the proposal currently displayed in the Narrator's dialog. */
	#approveSacrifice(form) {
		const formData = new foundry.applications.ux.FormDataExtended(form);
		this.#readSacrificeForm(formData.object);
		if (!this.#validateSacrifice()) return;
		this._sacrifice.state = "approved";
		Sockets.dispatch("approveSacrifice", {
			actorId: this.actorId,
			userId: this._sacrifice.proposerId,
			modifier: this._modifier,
			sacrifice: this.#sacrificeData(),
		});
		ui.notifications.info(t("Litm.ui.sacrifice-approved"));
		this.render();
	}

	/** Clear local and remote proposal state after a Sacrifice roll. */
	#clearSacrificeProposal(dispatchRemote = false) {
		const userId = this._sacrifice.proposerId;
		this._sacrifice = {
			level: "painful",
			themeId: "",
			statusName: "",
			achievement: "",
			state: "draft",
			proposerId: "",
		};
		this.#saveState();
		if (this.rendered) this.render();
		if (dispatchRemote) {
			Sockets.dispatch("clearSacrifice", { actorId: this.actorId, userId });
		}
	}

	_cleanupTooltip() {
		this._tooltipEl?.remove();
		this._tooltipEl = null;
	}

	#cleanupRoteTooltips() {
		for (const tooltip of this._roteTooltipEls) tooltip.remove();
		this._roteTooltipEls = [];
	}

	/** Build the groupSelected object for the Group tab top block */
	#buildGroupSelected(fellowshipId, groupHeroes) {
		const result = { heroes: [], fellowship: [], story: [] };
		if (!game.litm) return result;

		const seen = new Set();
		const addFellowship = (tag) => {
			const key = tag.id;
			if (seen.has(key)) return;
			seen.add(key);
			result.fellowship.push(tag);
		};
		const group = this.#selectedEntries(
			game.litm.gmRollSelection?.get(fellowshipId),
			this.actor,
			"gm",
		);
		for (const tag of [
			...group,
			...this.#selectedEntries(commonSelection(), this.actor, "common"),
		]) {
			if (tag._ref === "fellowship") addFellowship(tag);
			else result.story.push(tag);
		}
		for (const char of groupHeroes) {
			const tags = [];
			for (const tag of this.#selectedEntries(
				game.litm.rollSelection.get(char.id),
				char,
				"actor",
			)) {
				if (
					game.litm.gmRollSelection
						?.get(fellowshipId)
						?.get(tag._ref)
						?.has(tag.id)
				)
					continue;
				if (tag._ref === "fellowship") addFellowship(tag);
				else tags.push(tag);
			}
			if (tags.length)
				result.heroes.push({
					id: char.id,
					name: char.name,
					img: char.img,
					tags,
				});
		}
		return result;
	}

	async receiveUpdate({
		actorId,
		clearedReviewId,
		modifier,
		might,
		tradeMode,
		selectedRoteKey,
		sacrifice,
		openSacrifice = false,
		rollApproval,
		currentTab,
		subtab,
		type,
		camp,
	}) {
		if (actorId !== this.actorId) {
			const state = LitmRollDialog.#actorStates.get(actorId) ?? {};
			if (clearedReviewId && clearedReviewId !== state.rollApproval?.reviewId)
				return;
			LitmRollDialog.#actorStates.set(actorId, {
				modifier: modifier ?? state.modifier ?? 0,
				might: might ?? state.might ?? 0,
				tradeMode: tradeMode ?? state.tradeMode ?? "",
				selectedRoteKey: selectedRoteKey ?? state.selectedRoteKey ?? "",
				sacrifice: sacrifice
					? { ...state.sacrifice, ...sacrifice }
					: state.sacrifice,
				rollApproval: rollApproval
					? { ...state.rollApproval, ...rollApproval }
					: state.rollApproval,
			});
			return;
		}
		if (this.#executingCamp) return;
		if (clearedReviewId && clearedReviewId !== this._rollApproval.reviewId)
			return;
		if (camp !== undefined || openSacrifice || currentTab === "group") {
			const current = camp && game.litm?.CampDialog?.rollContext?.(actorId);
			if (
				camp &&
				(current?.sessionId !== camp.sessionId ||
					current.phaseIndex !== camp.phaseIndex)
			)
				return;
			this.#setCamp(current);
		}
		if (modifier !== undefined) this._modifier = modifier;
		if (might !== undefined) this._might = might;
		if (tradeMode !== undefined) this._tradeMode = tradeMode;
		if (selectedRoteKey !== undefined) this._selectedRoteKey = selectedRoteKey;
		if (sacrifice) this._sacrifice = { ...this._sacrifice, ...sacrifice };
		if (
			currentTab === "group" &&
			(game.user.isGM ||
				LitmRollDialog.#pendingGroupRequest(getActorFellowshipId(this.actor)))
		) {
			this._currentTab = "group";
			this._sourceTab = game.user.isGM ? "fellowship" : "hero";
		} else if (currentTab && currentTab !== "group")
			this._currentTab = currentTab;
		if (rollApproval)
			this._rollApproval = { ...this._rollApproval, ...rollApproval };
		if (subtab !== undefined) this._subtab = subtab;
		if (type) this.type = type;
		if (camp !== undefined) {
			if (this.camp) {
				this._currentTab = "detailed";
				this._sourceTab = "hero";
			}
		}
		if (openSacrifice) {
			this._currentTab = "quick";
			this._subtab = "sacrifice";
			this.type = "sacrifice";
		}
		if (rollApproval?.state === "approved" && this._currentTab !== "group") {
			// An explicit review must not be replaced by a pending group request on first render.
			if (!this.camp)
				this._restoredRequestId = LitmRollDialog.#pendingGroupRequest(
					this.actor?.system?.fellowship?.id,
				)?.id;
			this._rollApproval.view = this.#approvalView();
			this._rollApproval.signature =
				rollApproval.signature ?? this.#approvalSignature();
			this._rollApproval.awaitingSelection = !this.#matchesApproval();
		}
		this.#saveState();
		if (this.rendered) this.render();
	}

	/** Switch to a different actor's tab in the dialog (preserves per-actor state) */
	switchTab(actorId) {
		if (this.#executingCamp) return;
		if (actorId !== this.actorId) this.#setCamp(null);
		if (this._currentTab === "group") {
			this._currentTab = "quick";
			this._sourceTab = "hero";
			this.type = "quick";
			if (this.rendered && actorId === this.actorId) this.render();
		}
		if (actorId === this.actorId) return;
		this.#saveState();
		this.actorId = actorId;
		const newActor = game.actors.get(actorId);
		if (newActor)
			this.speaker = CONFIG.ChatMessage.documentClass.getSpeaker({
				actor: newActor,
			});
		this.#restoreState();
		if (this.rendered) this.render();
	}
}
