import { noticeStack } from "../system/notice-stack.js";
import { cloneCollection } from "../data/keyed-collections.js";
import { SharedStorage } from "../system/shared-storage.js";
import { Sockets } from "../system/sockets.js";
import { ThemeAdvancement } from "../system/theme-advancement.js";
import { localize as t } from "../utils.js";

const { ApplicationV2, DialogV2, HandlebarsApplicationMixin } =
	foundry.applications.api;
const { fromUuid, fromUuidSync } = foundry.utils;
const TextEditor = foundry.applications.ux.TextEditor.implementation;

/** A synchronized, Narrator-authoritative Camp / Sojourn scene. */
export class CampDialog extends HandlebarsApplicationMixin(ApplicationV2) {
	static DEFAULT_OPTIONS = {
		classes: ["litm", "litm--camp", "litm--roll"],
		position: { width: 900, height: 700 },
		window: { resizable: true },
	};

	static PARTS = {
		main: { template: "systems/litm-rn/templates/apps/camp-dialog.html" },
	};

	static #instances = new Map();
	static #draftInstances = new Map();
	static #registered = false;
	static #activeSignature = "";
	static #mutationQueue = Promise.resolve();
	static #requests = new Map();
	static #approvals = new Map();

	constructor(fellowshipId, options = {}) {
		super(options);
		this.fellowshipId = fellowshipId;
		this._tab = options.tab || "setup";
		this._selectedActorId = options.actorId || game.user.character?.id || "";
		this._draftSession = options.draft || null;
		this._phaseKey = "";
		this._contextMenu = null;
		this._tabResizeObserver = null;
	}

	/** Register Camp socket listeners and restore active-session notices. */
	static register() {
		if (this.#registered) return;
		this.#registered = true;
		Sockets.on("campMutation", ({ data, senderId }) => {
			if (!game.user.isGM || !this.#isActiveGM()) return;
			this.#queueMutation(data.fellowshipId, data.mutation, senderId);
		});
		Sockets.on("campClaim", async ({ data, senderId }) => {
			if (!game.user.isGM || !this.#isActiveGM()) return;
			const ok = await this.#queueMutation(
				data.fellowshipId,
				data,
				senderId,
			).catch(() => false);
			Sockets.dispatch("campPermit", { token: data.token, ok: !!ok });
		});
		Sockets.on("campPermit", ({ data, senderId }) => {
			if (!game.users.get(senderId)?.isGM) return;
			const resolve = this.#requests.get(data.token);
			if (resolve) resolve(data.ok);
		});
		Sockets.on("approveRoll", ({ data, senderId }) => {
			if (data.camp && game.users.get(senderId)?.isGM) this.approveRoll(data);
		});
		Hooks.on("createChatMessage", (message) => this.#recordMessage(message));
		Sockets.on("campOpen", ({ data }) => this.open(data.fellowshipId));
		Sockets.on("campChanged", () => this.refreshAll());
		Hooks.once("ready", () => this.refreshAll());
		Hooks.on("userConnected", () => this.#resumeClaims());
		Hooks.on("renderChatMessageHTML", (message, html) => {
			const button = html.querySelector("[data-camp-history]");
			if (!button) return;
			const history = message?.flags?.["litm-rn"]?.campHistory;
			if (!history || !this.#canView(history)) {
				button.remove();
				return;
			}
			button.addEventListener("click", () => this.showHistory(message));
		});
		for (const hook of [
			"updateActor",
			"updateItem",
			"createActiveEffect",
			"updateActiveEffect",
			"deleteActiveEffect",
		]) {
			Hooks.on(hook, () => {
				for (const app of this.#instances.values())
					if (app.rendered) app.render();
			});
		}
	}

	/** Open an active Camp, or an unstarted Narrator-only setup draft. */
	static launch(fellowshipId) {
		return this.getSession(fellowshipId)
			? this.open(fellowshipId)
			: this.preview(fellowshipId);
	}

	/** Open a Narrator-only Camp setup draft without activating it. */
	static preview(fellowshipId) {
		if (!game.user.isGM) return null;
		const fellowship = game.items?.get(fellowshipId);
		if (!fellowship || fellowship.type !== "fellowship") return null;
		let app = this.#draftInstances.get(fellowshipId);
		if (!app) {
			const draft = this.#buildSession(fellowship, "draft");
			if (!draft) return null;
			app = new CampDialog(fellowshipId, { draft });
			this.#draftInstances.set(fellowshipId, app);
		}
		app.render({ force: true });
		return app;
	}

	/** Activate a prepared Camp and open it for every active Fellowship user. */
	static async start(fellowshipId, prepared = null) {
		if (!game.user.isGM) return;
		const fellowship = game.items?.get(fellowshipId);
		if (!fellowship || fellowship.type !== "fellowship") return;
		if (this.getSession(fellowshipId)) return this.open(fellowshipId);
		const session = prepared
			? foundry.utils.deepClone(prepared)
			: this.#buildSession(fellowship, "active");
		if (!session) return;
		session.state = "active";
		session.startedAt = Date.now();
		session.startedBy = game.user.id;
		await this.#saveSession(session, null);
		Sockets.dispatch("campOpen", { fellowshipId });
		return session;
	}

	static #buildSession(fellowship, state = "draft") {
		const fellowshipId = fellowship.id;
		const actors = game.actors.filter(
			(actor) =>
				actor.type === "character" &&
				actor.system?.fellowship?.id === fellowshipId,
		);
		if (!actors.length) {
			ui.notifications.warn(t("Litm.camp.no-members"));
			return null;
		}
		const heroes = {};
		for (const actor of actors) {
			heroes[actor.id] = {
				actorId: actor.id,
				preparationReady: false,
				activities: [
					this.#emptyActivity(),
					this.#emptyActivity(),
					this.#emptyActivity(),
				],
				quality: {
					type: "",
					tagId: "",
					relationshipActorId: "",
					relationshipName: "",
					submitted: false,
				},
			};
		}
		return {
			version: 1,
			id: foundry.utils.randomID(),
			fellowshipId,
			fellowshipName: fellowship.name,
			state,
			visitedPhases: ["setup"],
			phase: "setup",
			phaseIndex: 0,
			duration: "camp",
			bonus: 0,
			campsite: { name: "", description: "", tags: [] },
			preparation: {},
			heroes,
			thirdRequestedBy: [],
			thirdEnabled: false,
			consequence: { text: "", state: "pending" },
			startedAt: 0,
			startedBy: "",
		};
	}

	/** Open an active Camp window. */
	static open(fellowshipId) {
		const session = this.getSession(fellowshipId);
		if (!session || !this.#canView(session)) return null;
		let app = this.#instances.get(fellowshipId);
		if (!app) {
			app = new CampDialog(fellowshipId);
			this.#instances.set(fellowshipId, app);
		}
		app._tab = this.#tabForSession(session);
		app._phaseKey = `${session.phase}:${session.phaseIndex}`;
		app.render({ force: true });
		return app;
	}

	/** Return the active Camp session for a Fellowship. */
	static getSession(fellowshipId) {
		try {
			return (
				SharedStorage.readSetting("campSessions")?.active?.[fellowshipId] ??
				null
			);
		} catch (_) {
			return null;
		}
	}

	/** Whether the Fellowship currently has an active Camp. */
	static isActive(fellowshipId) {
		return !!this.getSession(fellowshipId);
	}

	// A chat message is the durable receipt even if the initiating client disconnects.
	static #recordMessage(message) {
		if (!game.user.isGM || !this.#isActiveGM()) return;
		const action = message.flags?.["litm-rn"]?.campAction;
		if (!action?.token || !action.camp) return;
		const { camp, actorId, token, method, power } = action;
		const roll = message.rolls?.[0];
		return this.recordAction(
			camp,
			actorId,
			{
				method,
				power: roll?.options?.totalPower ?? power,
				spendPower: roll?.power ?? action.spendPower ?? action.effects ?? null,
				messageId: message.id,
				total: roll?.total ?? null,
				at: Date.now(),
			},
			token,
		);
	}

	static #timers = new Set();

	static #resumeClaims() {
		if (!game.user.isGM || !this.#isActiveGM()) return;
		for (const session of Object.values(
			SharedStorage.readSetting("campSessions")?.active ?? {},
		)) {
			if (session.phase !== "activity") continue;
			const { id: sessionId, fellowshipId, phaseIndex } = session;
			for (const [actorId, hero] of Object.entries(session.heroes)) {
				const slot = hero.activities[phaseIndex - 1];
				const token = slot?.rollToken;
				if (!token || this.#timers.has(token)) continue;
				this.#timers.add(token);
				setTimeout(
					() => {
						this.#timers.delete(token);
						this.#recoverRoll(
							{ sessionId, fellowshipId, phaseIndex },
							actorId,
							token,
						);
					},
					Math.max(0, slot.rollExpires - Date.now()),
				);
			}
		}
	}

	static #recoverRoll(camp, actorId, token) {
		if (!game.user.isGM || !this.#isActiveGM()) return;
		const session = this.getSession(camp.fellowshipId);
		const slot = session?.heroes?.[actorId]?.activities?.[camp.phaseIndex - 1];
		if (!slot || slot.rollToken !== token || session.id !== camp.sessionId)
			return;
		const message = game.messages.find(
			(m) => m.flags?.["litm-rn"]?.campAction?.token === token,
		);
		if (message) return this.#recordMessage(message);
		return this.recordAction(camp, actorId, null, token);
	}

	/** Return the current playable slot for this hero, independent of the selected roll tab. */
	static rollContext(actorId) {
		const actor = game.actors.get(actorId);
		const session = this.getSession(actor?.system?.fellowship?.id);
		if (!session || session.state !== "active" || session.phase !== "activity")
			return null;
		if (!game.user.isGM && game.user.character?.id !== actorId) return null;
		const {
			id: sessionId,
			fellowshipId,
			phaseIndex,
			bonus,
			duration,
		} = session;
		const slot = session.heroes?.[actorId]?.activities?.[phaseIndex - 1];
		if (!slot || slot.submitted || slot.pending || slot.rollToken) return null;
		return { sessionId, fellowshipId, phaseIndex, bonus, duration };
	}

	/** Remember approval only for the actor, session, phase and power reviewed by a GM. */
	static approveRoll({ camp, actorId, power }) {
		if (!game.user.isGM || !camp) return;
		const current = this.rollContext(actorId);
		if (
			current &&
			current.sessionId === camp.sessionId &&
			current.phaseIndex === camp.phaseIndex
		)
			this.#approvals.set(actorId, { ...camp, power });
	}

	/** Reserve the turn through the active GM before spending resources or creating chat. */
	static async claimRoll(camp, actorId, power) {
		const current = this.rollContext(actorId);
		if (
			!current ||
			current.sessionId !== camp.sessionId ||
			current.phaseIndex !== camp.phaseIndex
		)
			return null;
		const token = foundry.utils.randomID();
		const data = { ...current, actorId, token, power, type: "claimRoll" };
		if (game.user.isGM && this.#isActiveGM())
			return (await this.#queueMutation(current.fellowshipId, data))
				? token
				: null;
		return new Promise((resolve) => {
			const finish = (ok) => {
				clearTimeout(timer);
				this.#requests.delete(token);
				resolve(ok ? token : null);
			};
			const timer = setTimeout(() => {
				finish(false);
				this.recordAction(camp, actorId, null, token);
			}, 15000);
			this.#requests.set(token, finish);
			Sockets.dispatch("campClaim", data);
		});
	}

	/** Finalize a reserved action or release it if message creation failed. */
	static recordAction(camp, actorId, result, token) {
		if (!camp?.sessionId || !token) return;
		const mutation = { ...camp, type: "finishRoll", actorId, result, token };
		if (game.user.isGM && this.#isActiveGM())
			return this.#queueMutation(camp.fellowshipId, mutation);
		Sockets.dispatch("campMutation", {
			fellowshipId: camp.fellowshipId,
			mutation,
		});
	}

	/** Remove one campsite tag through the authoritative Camp mutation queue. */
	static removeCampsiteTag(fellowshipId, tagId) {
		if (!fellowshipId || !tagId) return;
		const mutation = { type: "removeCampsiteTag", id: tagId };
		if (game.user.isGM) return this.#queueMutation(fellowshipId, mutation);
		Sockets.dispatch("campMutation", { fellowshipId, mutation });
	}

	/** Refresh open Camp windows and persistent launch notices. */
	static refreshAll() {
		this.#resumeClaims();
		game.litm?.LitmRollDialog?.refreshCampTabs?.();
		const activeSignature = Object.keys(
			SharedStorage.readSetting("campSessions")?.active ?? {},
		)
			.sort()
			.join("|");
		const activeChanged = activeSignature !== this.#activeSignature;
		this.#activeSignature = activeSignature;
		for (const [id, app] of this.#instances) {
			const session = this.getSession(id);
			if (!session) {
				if (app.rendered) app.close();
				this.#instances.delete(id);
			} else if (app.rendered) {
				const phaseKey = `${session.phase}:${session.phaseIndex}`;
				if (!game.user.isGM && app._phaseKey && app._phaseKey !== phaseKey)
					app._tab = this.#tabForSession(session);
				app._phaseKey = phaseKey;
				app.render();
			}
		}
		this.#renderNotices();
		if (activeChanged) {
			for (const item of game.items?.filter(
				(entry) => entry.type === "fellowship",
			) ?? []) {
				if (item.sheet?.rendered) item.sheet.render();
			}
			ui.combat?.render?.();
			game.litm?._tmPopOut?.render?.();
		}
	}

	static #tabForSession(session) {
		if (session.phase === "quality") return "quality";
		if (session.phase === "activity") return `activity-${session.phaseIndex}`;
		return "setup";
	}

	/** Open a permission-filtered, read-only history from the Camp chat message. */
	static showHistory(message) {
		const session = message?.flags?.["litm-rn"]?.campHistory;
		if (!session || !this.#canView(session)) return;
		const ownId = game.user.character?.id;
		const heroes = Object.values(session.heroes).filter(
			(hero) => game.user.isGM || hero.actorId === ownId,
		);
		const tabs =
			game.user.isGM && heroes.length > 1
				? `<nav class="litm--camp-history-tabs">${heroes.map((hero, index) => `<button type="button" data-history-tab="${hero.actorId}" class="${index === 0 ? "active" : ""}">${foundry.utils.escapeHTML(this.#historyActorName(hero))}</button>`).join("")}</nav>`
				: "";
		const rows = heroes
			.map((hero, index) => this.#renderHeroHistory(session, hero, index))
			.join("");
		const dialog = new DialogV2({
			window: { title: `${t("Litm.camp.history")}: ${session.fellowshipName}` },
			content: `<div class="litm litm--camp-history"><p><strong>${t("Litm.camp.campsite")}:</strong> ${foundry.utils.escapeHTML(session.campsite?.name || "—")}</p><p><strong>${t("Litm.camp.duration")}:</strong> ${foundry.utils.escapeHTML(this.#durationLabel(session.duration))}</p>${tabs}<div class="litm--camp-history-pages">${rows}</div></div>`,
			buttons: [
				{ action: "close", label: t("Litm.camp.close"), default: true },
			],
		});
		const hookId = Hooks.on("renderDialogV2", (app, element) => {
			if (app !== dialog) return;
			Hooks.off("renderDialogV2", hookId);
			for (const button of element.querySelectorAll("[data-camp-message]")) {
				button.addEventListener("click", () => {
					const id = button.dataset.campMessage;
					const row = document.querySelector(
						`[data-message-id="${CSS.escape(id)}"]`,
					);
					if (row) row.scrollIntoView({ block: "center" });
					else {
						const message = game.messages.get(id);
						if (message?.visible)
							new DialogV2({
								window: { title: t("Litm.camp.result") },
								content: message.content,
								buttons: [
									{
										action: "close",
										label: t("Litm.camp.close"),
										default: true,
									},
								],
							}).render({ force: true });
					}
				});
			}
			element.querySelectorAll("[data-history-tab]").forEach((button) =>
				button.addEventListener("click", (event) => {
					const actorId = event.currentTarget.dataset.historyTab;
					element.querySelector(".litm--camp-history")?.scrollTo(0, 0);
					element
						.querySelectorAll("[data-history-tab]")
						.forEach((entry) =>
							entry.classList.toggle("active", entry === event.currentTarget),
						);
					element
						.querySelectorAll("[data-history-actor]")
						.forEach((page) =>
							page.classList.toggle(
								"active",
								page.dataset.historyActor === actorId,
							),
						);
				}),
			);
		});
		dialog.render({ force: true });
	}

	static #historyActorName(hero) {
		return hero.actorName || game.actors.get(hero.actorId)?.name || "";
	}

	static #durationLabel(duration) {
		return t(
			`Litm.camp.duration-summary-${["camp", "days", "weeks", "months"].includes(duration) ? duration : "camp"}`,
		);
	}

	static #powerSummary(result) {
		if (!result) return "";
		if (result.method === "spend")
			return `${t("Litm.ui.total-power")} ${Number(result.power ?? 0)}`;
		const roll =
			result.messageId && game.messages?.get?.(result.messageId)?.rolls?.[0];
		const power = result.power ?? roll?.options?.totalPower;
		const spend = result.spendPower ?? roll?.power;
		const parts = [];
		if (power != null)
			parts.push(`${t("Litm.camp.roll-power")} ${Number(power)}`);
		if (spend != null)
			parts.push(`${t("Litm.ui.spend-power")} ${Number(spend)}`);
		return parts.join(" · ");
	}

	static #decisionDetails(decisions, phase) {
		const details = [];
		for (const decision of Object.values(decisions ?? {})) {
			if (!decision?.name || decision.applied === false) continue;
			let key = "";
			if (decision.action === "expire")
				key = decision.archive ? "history-archived" : "history-removed";
			else if (phase === "rest" && decision.action === "restore")
				key = "history-restored";
			else if (phase === "rest" && decision.action === "status")
				key = "history-decreased";
			if (!key) continue;
			let suffix =
				key === "history-decreased"
					? ` ${Math.max(0, Number(decision.decrease) || 0)}`
					: "";
			if (decision.beforeLevel != null)
				suffix = ` ${Math.max(0, Number(decision.decrease) || 0)} (${Number(decision.beforeLevel)} → ${Number(decision.afterLevel)})`;
			if (phase === "preparation" && decision.timing === "after")
				suffix += ` (${t("Litm.camp.remove-after")})`;
			const source = decision.sourceName
				? ` · ${foundry.utils.escapeHTML(decision.sourceName)}`
				: "";
			details.push(
				`${t(`Litm.camp.${key}`)}${suffix}: ${foundry.utils.escapeHTML(decision.name)}${source}`,
			);
		}
		return details;
	}

	static #renderHeroHistory(session, hero, index) {
		const list = (lines) =>
			`<ul>${lines.map((line) => `<li>${line}</li>`).join("")}</ul>`;
		const preparation =
			hero.preparationReady ||
			Object.values(session.preparation?.[hero.actorId] ?? {}).some(
				(d) => d.applied,
			)
				? this.#decisionDetails(
						session.preparation?.[hero.actorId],
						"preparation",
					)
				: [t("Litm.camp.skip-activity")];
		const sections = [
			`<section><h4>${t("Litm.camp.setup")}</h4>${list(preparation.length ? preparation : [t("Litm.camp.history-no-changes")])}</section>`,
		];
		for (const [activityIndex, activity] of (hero.activities ?? []).entries()) {
			if (activityIndex === 2 && session.thirdEnabled === false) continue;
			const heading = t("Litm.camp.activity-n").replace(
				"{number}",
				activityIndex + 1,
			);
			const details = [];
			if (
				!activity?.submitted ||
				!activity.type ||
				activity.type === "skip-activity"
			) {
				sections.push(
					`<section><h4>${heading}: ${t("Litm.camp.skip-activity")}</h4></section>`,
				);
				continue;
			}
			if (activity.type === "rest")
				details.push(...this.#decisionDetails(activity.choices, "rest"));
			else if (activity.type === "reflect") {
				const benefit =
					activity.result?.benefit === "improvement"
						? t("Litm.camp.history-improvement")
						: t("Litm.camp.history-experience");
				details.push(
					`${foundry.utils.escapeHTML(activity.result?.themeName || "—")} — ${benefit}`,
				);
				if (activity.result?.previous != null)
					details.push(
						[
							Number(activity.result.previous),
							Number(activity.result.previous) + 1,
						].join(" → "),
					);
			} else if (activity.type === "camp-action") {
				const method =
					activity.result?.method === "roll"
						? t("Litm.camp.history-with-roll")
						: t("Litm.camp.history-without-roll");
				const result = activity.result ?? {};
				details.push(
					[method, this.#powerSummary(result)].filter(Boolean).join(" · "),
				);
				if (result.total != null)
					details.push(`${t("Litm.camp.result")} ${Number(result.total)}`);
				if (result.messageId && game.messages.get(result.messageId)?.visible)
					details.push(
						`<button type="button" data-camp-message="${foundry.utils.escapeHTML(result.messageId)}">${t("Litm.camp.show-roll")}</button>`,
					);
			}
			if (activity?.order)
				details.unshift(`${t("Litm.camp.order")} ${Number(activity.order)}`);
			const activityName = foundry.utils.escapeHTML(
				t(`Litm.camp.${activity.type}`),
			);
			sections.push(
				`<section><h4>${heading}: ${activityName}</h4>${list(details.length ? details : [t("Litm.camp.history-no-changes")])}</section>`,
			);
		}
		const quality = [];
		if (!hero.quality?.submitted) quality.push(t("Litm.camp.skip-activity"));
		else if (hero.quality.type === "tag")
			quality.push(
				`${t("Litm.camp.history-fellowship-tag")}: ${foundry.utils.escapeHTML(hero.quality.tagName || "—")}`,
			);
		else if (hero.quality.type === "relationship")
			quality.push(
				`${t(hero.quality.created ? "Litm.camp.created" : "Litm.camp.history-relationship")}: ${foundry.utils.escapeHTML(hero.quality.relationshipName || "—")}`,
			);
		if (hero.quality?.order)
			quality.unshift(`${t("Litm.camp.order")} ${Number(hero.quality.order)}`);
		if (
			hero.quality?.submitted &&
			hero.quality.type === "relationship" &&
			hero.quality.fellowName
		)
			quality.push(foundry.utils.escapeHTML(hero.quality.fellowName));
		sections.push(
			`<section><h4>${t("Litm.camp.quality-time")}</h4>${list(quality.length ? quality : [t("Litm.camp.skip-activity")])}</section>`,
		);
		return `<article class="litm--camp-history-page${index === 0 ? " active" : ""}" data-history-actor="${hero.actorId}"><h3>${foundry.utils.escapeHTML(this.#historyActorName(hero))}</h3>${sections.join("")}</article>`;
	}

	static #emptyActivity() {
		return {
			type: "",
			submitted: false,
			choices: {},
			themeId: "",
			result: null,
		};
	}

	static #isActiveGM() {
		const active =
			game.users.activeGM ??
			game.users.find((user) => user.isGM && user.active);
		return !active || active.id === game.user.id;
	}

	static #canView(session) {
		if (game.user.isGM) return true;
		return !!session.heroes?.[game.user.character?.id];
	}

	static async #saveSession(session, before) {
		// Compare only this session with the snapshot from before the operation.
		// A later snapshot would make another client's changes look like ours.
		const previous = {
			version: 1,
			active: before ? { [session.fellowshipId]: before } : {},
		};
		const next = {
			version: 1,
			active: { [session.fellowshipId]: session },
		};
		await SharedStorage.updateSetting("campSessions", next, previous);
		Sockets.dispatch("campChanged", { fellowshipId: session.fellowshipId });
	}

	static async #deleteSession(fellowshipId) {
		const before = this.getSession(fellowshipId);
		if (!before) return;
		await SharedStorage.updateSetting(
			"campSessions",
			{ version: 1, active: {} },
			{ version: 1, active: { [fellowshipId]: before } },
		);
	}

	static #queueMutation(fellowshipId, mutation, senderId = game.user.id) {
		return this.#enqueue(() =>
			this.#applyMutation(fellowshipId, mutation, senderId),
		);
	}

	static #enqueue(task) {
		const operation = this.#mutationQueue.then(task);
		this.#mutationQueue = operation.catch((error) => {
			console.error("litm-rn | Camp mutation failed", error);
			globalThis.ui?.notifications?.error(t("Litm.camp.failed"));
		});
		return operation;
	}

	static async #applyMutation(fellowshipId, mutation, senderId = game.user.id) {
		const before = foundry.utils.deepClone(this.getSession(fellowshipId));
		const session = foundry.utils.deepClone(before);
		if (!session || session.state !== "active") return;
		if (mutation.sessionId && mutation.sessionId !== session.id) return;
		const sender = game.users.get(senderId);
		const senderActor = sender?.character;
		if (!sender) return;
		const isGM = sender.isGM;
		if (!isGM && senderActor?.system?.fellowship?.id !== fellowshipId) return;

		if (mutation.type === "claimRoll" || mutation.type === "finishRoll") {
			const { actorId, token, phaseIndex, sessionId, power } = mutation;
			if (!isGM && senderActor?.id !== actorId) return;
			if (
				!token ||
				session.id !== sessionId ||
				session.phase !== "activity" ||
				session.phaseIndex !== phaseIndex
			)
				return;
			const slot = session.heroes[actorId]?.activities?.[phaseIndex - 1];
			if (!slot || slot.pending || slot.submitted) return;
			if (mutation.type === "claimRoll") {
				if (
					slot.rollToken ||
					!Number.isFinite(power) ||
					game.actors.get(actorId)?.system?.fellowship?.id !== fellowshipId
				)
					return;
				const approved = this.#approvals.get(actorId);
				if (
					!isGM &&
					(approved?.sessionId !== sessionId ||
						approved.phaseIndex !== phaseIndex ||
						approved.power !== power)
				)
					return;
				slot.rollToken = token;
				slot.rollExpires = Date.now() + 60000;
				slot.type = "camp-action";
				this.#approvals.delete(actorId);
			} else {
				if (slot.rollToken !== token || (mutation.result && !isGM)) return;
				slot.rollToken = "";
				slot.rollExpires = 0;
				if (mutation.result) {
					slot.result = mutation.result;
					this.#completeChoice(session, slot);
				}
			}
			await this.#saveSession(session, before);
			return true;
		}
		if (mutation.type === "set") {
			if (!this.#canSetPath(mutation.path, senderActor?.id, isGM, session))
				return;
			this.#hydrateDecisionSnapshot(session, mutation.path);
			foundry.utils.setProperty(session, mutation.path, mutation.value);
			if (/\.quality\.(tagId|type)$/.test(mutation.path))
				session.heroes[mutation.path.split(".")[1]].quality.conflict = false;
			if (/\.(action|name|value|values)$/.test(mutation.path)) {
				const base = mutation.path.replace(/\.(action|name|value|values)$/, "");
				const decision = foundry.utils.getProperty(session, base) ?? {};
				if (!decision.timing)
					foundry.utils.setProperty(session, `${base}.timing`, "now");
				if (/\.(name|value|values)$/.test(mutation.path) && !decision.action)
					foundry.utils.setProperty(session, `${base}.action`, "status");
			}
			if (mutation.path === "duration") {
				session.bonus =
					{ camp: 0, days: 1, weeks: 2, months: 3 }[mutation.value] ?? 0;
			}
			const preparationActorId = mutation.path.match(
				/^preparation\.([^.]+)\./,
			)?.[1];
			if (preparationActorId && session.heroes[preparationActorId])
				session.heroes[preparationActorId].preparationReady = false;
		} else if (mutation.type === "setDecision") {
			if (
				!this.#canSetPath(
					`${mutation.path}.action`,
					senderActor?.id,
					isGM,
					session,
				)
			)
				return;
			this.#hydrateDecisionSnapshot(session, `${mutation.path}.action`);
			const current = foundry.utils.getProperty(session, mutation.path) ?? {};
			const next = { ...current, ...mutation.changes };
			next.timing ||= "now";
			foundry.utils.setProperty(session, mutation.path, next);
			const preparationActorId = mutation.path.match(
				/^preparation\.([^.]+)\./,
			)?.[1];
			if (preparationActorId && session.heroes[preparationActorId])
				session.heroes[preparationActorId].preparationReady = false;
		} else if (mutation.type === "addCampsiteTag") {
			if (!isGM) return;
			this.#addCampsiteTag(session, mutation.tag);
		} else if (mutation.type === "removeCampsiteTag") {
			if (!isGM) return;
			session.campsite.tags = session.campsite.tags.filter(
				(tag) => tag.id !== mutation.id,
			);
		} else if (mutation.type === "updateCampsiteTag") {
			if (!isGM) return;
			const tag = session.campsite.tags.find(
				(entry) => entry.id === mutation.id,
			);
			if (!tag) return;
			Object.assign(tag, mutation.changes ?? {});
			if (tag.type === "status") {
				tag.values = this.#statusValues(tag.values, tag.value);
				tag.value = tag.values.findLastIndex(Boolean) + 1;
			}
		} else if (mutation.type === "requestThird") {
			if (
				!senderActor ||
				session.phase !== "activity" ||
				session.phaseIndex !== 2
			)
				return;
			if (!session.thirdRequestedBy.includes(senderActor.id))
				session.thirdRequestedBy.push(senderActor.id);
		} else if (mutation.type === "togglePreparationReady") {
			if (isGM) return;
			const actorId = mutation.actorId || senderActor?.id;
			if (!actorId || session.phase !== "setup" || !session.heroes[actorId])
				return;
			if (!isGM && actorId !== senderActor?.id) return;
			const hero = session.heroes[actorId];
			if (hero.preparationReady) return;
			hero.preparationReady = true;
		} else if (
			[
				"submitActivity",
				"submitQuality",
				"acceptChoice",
				"returnChoice",
			].includes(mutation.type)
		) {
			const { actorId, index } = mutation;
			const sending = mutation.type.startsWith("submit");
			const quality = session.phase === "quality";
			if (sending ? isGM || actorId !== senderActor?.id : !isGM) return;
			if (sending && quality !== (mutation.type === "submitQuality")) return;
			if (!sending && session.phase !== mutation.phase) return;
			if (
				!quality &&
				(session.phase !== "activity" || index !== session.phaseIndex - 1)
			)
				return;
			const hero = session.heroes[actorId];
			const choice = quality ? hero?.quality : hero?.activities?.[index];
			if (!choice || choice.submitted || choice.rollToken) return;
			if (
				sending
					? choice.pending
					: !choice.pending || choice.pending !== mutation.requestId
			)
				return;
			if (mutation.expectedType && mutation.expectedType !== choice.type)
				return;
			if (mutation.type === "returnChoice") {
				choice.pending = "";
				delete choice.restSnapshot;
			} else {
				if (quality) {
					if (choice.type === "tag") {
						const system = game.items.get(fellowshipId)?.system;
						const tag = [system?.themeTag, ...(system?.powerTags ?? [])].find(
							(entry) => entry?.id === choice.tagId,
						);
						if (!tag?.isScratched) {
							choice.pending = "";
							choice.tagId = "";
							choice.conflict = true;
							return this.#saveSession(session, before);
						}
						choice.tagName = tag.name;
					} else if (
						choice.type !== "relationship" ||
						!session.heroes[choice.relationshipActorId] ||
						choice.relationshipActorId === actorId
					)
						return;
					choice.conflict = false;
				} else {
					if (!["rest", "reflect", "skip-activity"].includes(choice.type))
						return;
					if (choice.type === "reflect" && !choice.themeId) return;
					if (
						["rest", "reflect"].includes(choice.type) &&
						hero.activities
							.slice(0, index)
							.some((entry) => entry.submitted && entry.type === choice.type)
					)
						return;
					if (choice.type === "skip-activity" && index !== 2) return;
				}
				if (sending) {
					if (choice.type === "rest") {
						// Freeze the rows before applying removals or changing scratched state.
						const { statuses, expirable, scratched, storyThemes } =
							this.#collectResources(game.actors.get(actorId));
						choice.restSnapshot = {
							statuses,
							expirable,
							scratched,
							storyThemes,
						};
					}
					this.#approvals.delete(actorId);
					choice.pending = foundry.utils.randomID();
				} else {
					if (quality) {
						await this.#applyQuality(session, actorId);
						if (choice.type === "tag") {
							const updated = game.items.get(fellowshipId)?.system;
							const restored = [
								updated?.themeTag,
								...(updated?.powerTags ?? []),
							].find((tag) => tag?.id === choice.tagId);
							if (!restored || restored.isScratched)
								throw new Error("Fellowship tag was not restored");
							for (const other of Object.values(session.heroes)) {
								const q = other.quality;
								if (
									!q ||
									q === choice ||
									q.submitted ||
									q.type !== "tag" ||
									q.tagId !== choice.tagId
								)
									continue;
								q.pending = "";
								q.tagId = "";
								q.conflict = true;
							}
						}
					} else await this.#applyActivity(session, actorId, index);
					this.#completeChoice(session, choice);
				}
			}
		} else if (mutation.type === "chooseRelationship") {
			const actorId = mutation.actorId;
			const fellowActorId = mutation.fellowActorId;
			if (!actorId || !fellowActorId || actorId === fellowActorId) return;
			if (!isGM && actorId !== senderActor?.id) return;
			const hero = session.heroes?.[actorId];
			if (
				session.phase !== "quality" ||
				!hero ||
				hero.quality?.pending ||
				hero.quality?.submitted ||
				!session.heroes[fellowActorId]
			)
				return;
			const actor = game.actors.get(actorId);
			const existing = actor?.system?.relationships?.find(
				(entry) => entry.fellowActorId === fellowActorId,
			);
			hero.quality.relationshipActorId = fellowActorId;
			hero.quality.relationshipName =
				existing?.name ?? t("Litm.tags.relationship");
		} else if (mutation.type === "unlockChoice") {
			if (!isGM) return;
			const hero = session.heroes?.[mutation.actorId];
			if (!hero) return;
			if (mutation.phase === "setup" && session.phase === "setup")
				hero.preparationReady = false;
			else return;
		} else return;

		await this.#saveSession(session, before);
	}

	static #completeChoice(session, choice) {
		choice.pending = "";
		choice.submitted = true;
		session.acceptedCount = (session.acceptedCount ?? 0) + 1;
		choice.order = session.acceptedCount;
	}

	static #hydrateDecisionSnapshot(session, path) {
		const preparation = path.match(/^preparation\.([^.]+)\.([^.]+)\./);
		const activity = path.match(
			/^heroes\.([^.]+)\.activities\.(\d+)\.choices\.([^.]+)\./,
		);
		const actorId = preparation?.[1] ?? activity?.[1];
		const key = preparation?.[2] ?? activity?.[3];
		const base = preparation
			? `preparation.${actorId}.${key}`
			: activity
				? `heroes.${actorId}.activities.${activity[2]}.choices.${key}`
				: "";
		if (!actorId || !key || !base) return;
		const current = foundry.utils.getProperty(session, base) ?? {};
		if (current.originalValues) return;
		const actor = game.actors.get(actorId);
		if (!actor) return;
		const resources = this.#collectResources(actor);
		const resource = [
			resources.backpack,
			resources.tracking,
			resources.statuses,
			resources.scratched,
			resources.expirable,
			resources.storyThemes.flatMap((theme) => theme.tags),
		]
			.flat()
			.find((entry) => entry.key === key);
		if (!resource) return;
		foundry.utils.setProperty(session, base, {
			...current,
			name: resource.name,
			type: resource.type,
			value: resource.value,
			values: foundry.utils.deepClone(resource.values),
			originalValues: foundry.utils.deepClone(resource.values),
			isPrivate: resource.isPrivate,
			resourceGroup: resource.resourceGroup,
			preparationGroup: resource.preparationGroup,
		});
	}

	static async #applyActivity(session, actorId, index) {
		const hero = session.heroes?.[actorId];
		const activity = hero?.activities?.[index];
		if (!activity) return;
		if (activity.type === "rest") {
			await this.#applyDecisionSet(
				session,
				`heroes.${actorId}.activities.${index}.choices`,
				"now",
			);
		} else if (activity.type === "reflect" && activity.themeId) {
			const actor = game.actors.get(actorId);
			if (!actor) throw new Error("Missing Camp actor");
			const themes = cloneCollection(actor.system.themes ?? []);
			const theme = themes.find((entry) => entry.id === activity.themeId);
			if (!theme) throw new Error("Missing Camp theme");
			const isCamp = session.duration === "camp";
			const previous = Number(
				(isCamp ? theme.improve : theme.availableImprovements) ?? 0,
			);
			if (isCamp) theme.improve = Number(theme.improve ?? 0) + 1;
			else
				theme.availableImprovements =
					Number(theme.availableImprovements ?? 0) + 1;
			activity.result = {
				method: "reflect",
				previous,
				themeName: theme.name || "",
				benefit: isCamp ? "experience" : "improvement",
			};
			await actor.update({ "system.themes": themes });
			if (!isCamp)
				await ThemeAdvancement.notify(
					actor,
					theme,
					"improve",
					theme.availableImprovements,
				);
		}
	}

	static #canSetPath(path, actorId, isGM, session) {
		if (session.phase === "complete") return false;
		const preparationMatch = path.match(/^preparation\.([^.]+)\./);
		if (preparationMatch) {
			const targetActorId = preparationMatch[1];
			if (!isGM && targetActorId !== actorId) return false;
			return (
				session.phase === "setup" &&
				!session.heroes?.[targetActorId]?.preparationReady
			);
		}
		const activityMatch = path.match(/^heroes\.([^.]+)\.activities\.(\d+)\./);
		if (activityMatch) {
			const targetActorId = activityMatch[1];
			const index = Number(activityMatch[2]);
			const activity = session.heroes?.[targetActorId]?.activities?.[index];
			if (!activity || activity.pending || activity.rollToken) return false;
			if (
				!/^(type|themeId|choices\.[^.]+(?:\.[^.]+)?)$/.test(
					path.slice(activityMatch[0].length),
				)
			)
				return false;
			if (!isGM && targetActorId !== actorId) return false;
			return (
				session.phase === "activity" &&
				index === session.phaseIndex - 1 &&
				!session.heroes?.[targetActorId]?.activities?.[index]?.submitted
			);
		}
		const qualityMatch = path.match(/^heroes\.([^.]+)\.quality\./);
		if (qualityMatch) {
			const targetActorId = qualityMatch[1];
			if (session.heroes?.[targetActorId]?.quality?.pending) return false;
			if (!/\.quality\.(type|tagId|relationshipName)$/.test(path)) return false;
			if (!isGM && targetActorId !== actorId) return false;
			return (
				session.phase === "quality" &&
				!session.heroes?.[targetActorId]?.quality?.submitted
			);
		}
		if (isGM) return true;
		if (!actorId) return false;
		const prefix = `heroes.${actorId}.`;
		if (!path.startsWith(prefix)) return false;
		return false;
	}

	static #normalizeCampTag(source) {
		if (!source) return null;
		const flags = source.flags?.["litm-rn"] ?? source.flags ?? {};
		const type = source.type === "ActiveEffect" ? flags.type : source.type;
		if (
			!source.name ||
			![
				"tag",
				"status",
				"might",
				"powerTag",
				"weaknessTag",
				"backpack",
			].includes(type)
		)
			return null;
		return {
			id: foundry.utils.randomID(),
			name: source.name,
			type: type === "powerTag" || type === "backpack" ? "tag" : type,
			value: Number(source.value ?? flags.value) || 0,
			values: this.#statusValues(
				source.values ?? flags.values,
				Number(source.value ?? flags.value) || 0,
			),
			isHindering: !!(source.isHindering ?? flags.isHindering),
			isPrivate: !!(source.isPrivate ?? flags.isPrivate),
			isPermanent: !!(source.isPermanent ?? flags.isPermanent),
			sourceUuid: source.uuid || "",
		};
	}

	static #addCampsiteTag(session, source) {
		const tag = this.#normalizeCampTag(source);
		if (!tag) return;
		if (tag.type === "status") {
			const existing = session.campsite.tags.find(
				(entry) =>
					entry.type === "status" &&
					entry.name.trim().toLocaleLowerCase() ===
						tag.name.trim().toLocaleLowerCase(),
			);
			if (existing) {
				const values = this.#statusValues(existing.values, existing.value);
				const startIndex = Math.max(0, tag.value - 1);
				const freeIndex = values.findIndex(
					(value, index) => index >= startIndex && !value,
				);
				if (tag.value > 0 && freeIndex !== -1)
					values[freeIndex] = freeIndex + 1;
				existing.values = values;
				existing.value = values.findLastIndex(Boolean) + 1;
				return;
			}
		}
		session.campsite.tags.push(tag);
	}

	static #statusValues(values, value = 0) {
		if (Array.isArray(values) && values.length) {
			return Array.from({ length: 6 }, (_, index) =>
				values[index] ? index + 1 : false,
			);
		}
		return Array.from({ length: 6 }, (_, index) =>
			index + 1 === value ? index + 1 : false,
		);
	}

	static #renderNotices() {
		const sessions = Object.values(
			SharedStorage.readSetting("campSessions")?.active ?? {},
		).filter((session) => this.#canView(session));
		const doc = document;
		const visible = sessions.filter(
			(session) => !this.#instances.get(session.fellowshipId)?.rendered,
		);
		const previous = new Map(
			Array.from(doc.querySelectorAll("[data-camp-notice]"), (card) => [
				card.dataset.campNotice,
				card,
			]),
		);
		for (const session of visible) {
			const card = doc.createElement("div");
			card.className = "litm litm--sacrifice-proposal litm--camp-proposal";
			card.dataset.campNotice = session.fellowshipId;
			const label = doc.createElement("span");
			label.innerHTML = `<strong>${foundry.utils.escapeHTML(session.fellowshipName)}</strong><small>${foundry.utils.escapeHTML(this.#phaseLabel(session))}</small>`;
			const open = doc.createElement("button");
			open.type = "button";
			open.className = "litm--sacrifice-proposal-open";
			open.innerHTML = '<i class="fas fa-campground"></i>';
			open.dataset.tooltip = t("Litm.camp.open");
			open.addEventListener("click", () => this.open(session.fellowshipId));
			card.append(label, open);
			const old = previous.get(session.fellowshipId);
			if (old) old.replaceWith(card);
			else noticeStack().append(card);
			previous.delete(session.fellowshipId);
		}
		for (const card of previous.values()) card.remove();
	}

	static #phaseLabel(session) {
		if (session.phase === "setup") return t("Litm.camp.setup");
		if (session.phase === "quality") return t("Litm.camp.quality-time");
		return game.i18n.format("Litm.camp.activity-n", {
			number: session.phaseIndex,
		});
	}

	get session() {
		return this._draftSession ?? CampDialog.getSession(this.fellowshipId);
	}

	get title() {
		return `${t("Litm.camp.title")}: ${this.session?.fellowshipName ?? ""}`;
	}

	/** Render the Camp window without resetting its independently scrollable columns. */
	async render(options) {
		game.tooltip?.deactivate?.();
		const selectors = [
			".litm--camp-page",
			".litm--camp-overview",
			".litm--camp-phase-main",
		];
		const scroll = selectors
			.map((selector) => {
				const element = this.element?.querySelector(selector);
				return element
					? { selector, top: element.scrollTop, left: element.scrollLeft }
					: null;
			})
			.filter(Boolean);
		const result = await super.render(options);
		for (const saved of scroll) {
			const element = this.element?.querySelector(saved.selector);
			if (!element) continue;
			element.scrollTop = saved.top;
			element.scrollLeft = saved.left;
		}
		return result;
	}

	async close(options) {
		game.tooltip?.deactivate?.();
		this.#closeCampsiteTagMenu();
		this._tabResizeObserver?.disconnect();
		this._tabResizeObserver = null;
		const result = await super.close(options);
		if (this._draftSession)
			CampDialog.#draftInstances.delete(this.fellowshipId);
		queueMicrotask(() => CampDialog.refreshAll());
		return result;
	}

	async _prepareContext(options) {
		const context = await super._prepareContext(options);
		const isGM = game.user.isGM;
		const sourceSession = this.session;
		if (!sourceSession) return context;
		const session = foundry.utils.deepClone(sourceSession);
		for (const tag of session.campsite.tags ?? []) {
			if (tag.type === "status")
				tag.values = CampDialog.#statusValues(tag.values, tag.value);
		}
		if (!isGM)
			session.campsite.tags = session.campsite.tags.filter(
				(tag) => !tag.isPrivate,
			);
		const playerActorId = game.user.character?.id || "";
		const members = Object.keys(session.heroes)
			.map((actorId) => game.actors.get(actorId))
			.filter(Boolean);
		if (!isGM && playerActorId) {
			members.sort(
				(left, right) =>
					Number(right.id === playerActorId) -
					Number(left.id === playerActorId),
			);
		}
		const currentTabName =
			session.phase === "setup"
				? "setup"
				: session.phase === "quality"
					? "quality"
					: `activity-${session.phaseIndex}`;
		const visitedPhases = new Set(session.visitedPhases);
		if (this._tab !== "setup" && !visitedPhases.has(this._tab))
			this._tab = currentTabName;
		const viewedActivityIndex = this._tab.startsWith("activity-")
			? Math.max(0, Number(this._tab.slice(-1)) - 1)
			: Math.max(0, session.phaseIndex - 1);
		if (!isGM) this._selectedActorId = playerActorId;
		else if (!this._selectedActorId || !session.heroes[this._selectedActorId])
			this._selectedActorId = members[0]?.id;
		const fellowship = game.items.get(session.fellowshipId);
		const heroes = members.map((actor) => {
			const hero = session.heroes[actor.id];
			const currentActivity = hero.activities[viewedActivityIndex] ?? null;
			const mayShowType =
				isGM || actor.id === playerActorId || currentActivity?.submitted;
			let qualityLabel = t("Litm.camp.not-selected");
			if (hero.quality?.type === "tag" && hero.quality.tagId) {
				qualityLabel = t("Litm.camp.quality-tag-choice");
			} else if (hero.quality?.type === "relationship") {
				qualityLabel = t("Litm.camp.quality-relationship-choice");
			}
			return {
				id: actor.id,
				name: actor.name,
				img: actor.img,
				selected: actor.id === this._selectedActorId,
				canEdit: isGM || actor.id === playerActorId,
				preparationReady: !!hero.preparationReady,
				activityLabel:
					mayShowType && currentActivity?.type
						? t(`Litm.camp.${currentActivity.type}`)
						: t("Litm.camp.not-selected"),
				submitted: !!currentActivity?.submitted,
				pending: !!currentActivity?.pending,
				qualityPending: !!hero.quality?.pending,
				thirdRequested: session.thirdRequestedBy?.includes(actor.id) ?? false,
				qualitySubmitted: !!hero.quality?.submitted,
				qualityLabel,
			};
		});
		const selectedActor = game.actors.get(this._selectedActorId);
		const selectedHero = session.heroes[this._selectedActorId];
		const activityIndex = viewedActivityIndex;
		const activity = selectedHero?.activities?.[activityIndex] ?? null;
		const isRest =
			this._tab.startsWith("activity-") && activity?.type === "rest";
		const snapshot =
			isRest &&
			(activity.pending || activity.submitted) &&
			activity.restSnapshot;
		const selectedResources = snapshot
			? { ...snapshot, backpack: [], tracking: [] }
			: CampDialog.#collectResources(selectedActor);
		const preparationChoices =
			session.preparation?.[this._selectedActorId] ?? {};
		const standardResources = () =>
			[
				selectedResources.expirable,
				selectedResources.backpack,
				selectedResources.tracking,
				selectedResources.statuses,
				selectedResources.scratched,
			].flat();
		const storyThemeResources = selectedResources.storyThemes.flatMap(
			(theme) => theme.tags,
		);
		const allKeys = new Set(
			[...standardResources(), ...storyThemeResources].map(
				(resource) => resource.key,
			),
		);
		for (const [key, decision] of Object.entries(
			this._tab === "setup" ? preparationChoices : {},
		)) {
			if (allKeys.has(key) || !decision?.name || !decision.preparationGroup)
				continue;
			selectedResources[decision.preparationGroup]?.push({
				key,
				...foundry.utils.deepClone(decision),
			});
			allKeys.add(key);
		}
		for (const [key, decision] of Object.entries(
			isRest && !snapshot ? (activity.choices ?? {}) : {},
		)) {
			if (allKeys.has(key) || !decision?.name || !decision.resourceGroup)
				continue;
			if (decision.resourceGroup === "storyThemes") continue;
			selectedResources[decision.resourceGroup]?.push({
				key,
				...foundry.utils.deepClone(decision),
			});
			allKeys.add(key);
		}
		for (const resource of [...standardResources(), ...storyThemeResources]) {
			// Hero theme rows in saved Rest snapshots use the generic "tag" type.
			resource.isPowerTag =
				isRest &&
				(["powerTag", "themeTag", "powerCrispy", "themeCrispy"].includes(
					resource.type,
				) ||
					CampDialog.#decodeResourceKey(resource.key).startsWith(
						"actor:system.themes.",
					));
			const defaults = {
				action: "keep",
				timing: "now",
				name: resource.name,
				type: resource.type,
				value: resource.value,
				values: resource.values,
				isPrivate: resource.isPrivate,
			};
			resource.prep = {
				...defaults,
				...(preparationChoices[resource.key] ?? {}),
			};
			resource.rest = {
				...defaults,
				...(activity?.choices?.[resource.key] ?? {}),
			};
			resource.prep.values = CampDialog.#statusValues(
				resource.prep.values,
				resource.prep.value,
			);
			resource.rest.values = CampDialog.#statusValues(
				resource.rest.values,
				resource.rest.value,
			);
			resource.rest.decrease = Math.max(0, Number(resource.rest.decrease) || 0);
			resource.statusDisplay = {
				...resource.rest,
				values: foundry.utils.deepClone(
					resource.rest.originalValues ?? resource.values,
				),
			};
		}
		const usedTypes =
			selectedHero?.activities
				?.slice(0, activityIndex)
				.filter((entry) => entry.submitted)
				.map((entry) => entry.type) ?? [];
		const themes = (selectedActor?.system?.themes ?? [])
			.filter((theme) => !theme.isEmpty)
			.map((theme) => ({
				id: theme.id,
				name: theme.themeTag?.name || theme.name,
				selected: activity?.themeId === theme.id,
			}));
		const fellowshipTags = [
			fellowship?.system?.themeTag,
			...(fellowship?.system?.powerTags ?? []),
		]
			.filter(
				(tag) =>
					tag?.isScratched ||
					(tag &&
						selectedHero?.quality?.submitted &&
						tag.id === selectedHero.quality.tagId),
			)
			.map((tag) => ({
				id: tag.id,
				name: tag.name,
				selected: selectedHero?.quality?.tagId === tag.id,
				scratched: tag.isScratched,
			}));
		const storedRelationships = selectedActor?.system?.relationships ?? [];
		const selectedRelationshipActorId =
			selectedHero?.quality?.relationshipActorId || "";
		const qualityChoiceComplete =
			selectedHero?.quality?.type === "tag"
				? !!selectedHero.quality.tagId
				: selectedHero?.quality?.type === "relationship" &&
					!!selectedRelationshipActorId;
		const relationships = members
			.filter((member) => member.id !== this._selectedActorId)
			.map((member) => {
				const existing = storedRelationships.find(
					(rel) => rel.fellowActorId === member.id,
				);
				return {
					fellowActorId: member.id,
					fellowName: member.name,
					name: existing?.name ?? t("Litm.tags.relationship"),
					scratched: existing?.isScratched ?? true,
					selected: selectedRelationshipActorId === member.id,
				};
			});
		const playerOwnsSelected = this._selectedActorId === playerActorId;
		const selectedPreparationReady =
			!!session.heroes[this._selectedActorId]?.preparationReady;
		const review = this._tab === "quality" ? selectedHero?.quality : activity;
		const pending = this._tab !== "setup" && !!review?.pending;
		const selectedActivitySubmitted =
			!!activity?.submitted || !!activity?.rollToken;
		const activityChoiceComplete =
			!!activity?.type &&
			(activity.type !== "reflect" || !!activity.themeId) &&
			(activity.type !== "camp-action" || !!activity.result);
		const selectedChoiceLocked =
			pending ||
			(this._tab === "setup"
				? selectedPreparationReady
				: this._tab.startsWith("activity-")
					? selectedActivitySubmitted
					: this._tab === "quality" && !!selectedHero?.quality?.submitted);
		this._phaseKey ||= `${session.phase}:${session.phaseIndex}`;
		const playerPhaseEditable =
			(this._tab === "setup" && session.phase === "setup") ||
			(this._tab === "quality" && session.phase === "quality") ||
			(this._tab === `activity-${session.phaseIndex}` &&
				session.phase === "activity");
		return {
			...context,
			session,
			isGM,
			isDraft: session.state === "draft",
			isSetup: this._tab === "setup",
			isActivity1: this._tab === "activity-1",
			isActivity2: this._tab === "activity-2",
			isActivity3: this._tab === "activity-3",
			isActivity: this._tab.startsWith("activity-"),
			isQuality: this._tab === "quality",
			currentSetup: session.state !== "draft" && currentTabName === "setup",
			currentActivity1: currentTabName === "activity-1",
			currentActivity2: currentTabName === "activity-2",
			currentActivity3: currentTabName === "activity-3",
			currentQuality: currentTabName === "quality",
			canVisitActivity1: visitedPhases.has("activity-1"),
			canVisitActivity2: visitedPhases.has("activity-2"),
			canVisitActivity3: visitedPhases.has("activity-3"),
			canVisitQuality: visitedPhases.has("quality"),
			playerPreparationReady: !!session.heroes[playerActorId]?.preparationReady,
			playerActivitySubmitted:
				!!session.heroes[playerActorId]?.activities?.[activityIndex]?.submitted,
			playerQualitySubmitted:
				!!session.heroes[playerActorId]?.quality?.submitted,
			pending,
			review,
			activityChoiceComplete,
			qualityChoiceComplete,
			durationLabel: t(`Litm.camp.duration-${session.duration}`),
			heroes,
			selectedHero,
			selectedActor,
			resources: selectedResources,
			campPowerSummary:
				activity?.type === "camp-action"
					? CampDialog.#powerSummary(activity.result)
					: "",
			activity,
			activityIndex,
			setupEditable: isGM,
			selectedChoiceLocked,
			canEditSelected:
				playerPhaseEditable &&
				(isGM || playerOwnsSelected) &&
				!selectedChoiceLocked,
			phaseEditable:
				isGM ||
				(session.phase === "activity" &&
					session.phaseIndex - 1 === activityIndex),
			canChooseRest: !usedTypes.includes("rest"),
			canChooseReflect: !usedTypes.includes("reflect"),
			themes,
			fellowshipTags,
			relationships,
			hasSelectedRelationship: !!selectedRelationshipActorId,
			isSkippedThirdRevisit:
				this._tab === "activity-3" &&
				session.phase === "quality" &&
				!session.thirdEnabled,
			phaseLabel: CampDialog.#phaseLabel(session),
			tabIsCurrent: this._tab === currentTabName,
			viewedPhase: this._tab,
		};
	}

	static #collectResources(actor) {
		const result = {
			expirable: [],
			backpack: [],
			tracking: [],
			statuses: [],
			scratched: [],
			storyThemes: [],
		};
		if (!actor) return result;
		const seen = new Set();
		const addTag = (group, key, tag, extra = {}) => {
			if (!tag?.name || seen.has(key)) return;
			seen.add(key);
			result[group].push({
				key: this.#encodeResourceKey(key),
				name: tag.name,
				type: "tag",
				value: 0,
				values: CampDialog.#statusValues([], 0),
				isPrivate: !!tag.isPrivate,
				resourceGroup: group,
				...extra,
			});
		};
		for (const effect of actor.effects ?? []) {
			const flags = effect.flags?.["litm-rn"] ?? {};
			const value =
				Number(flags.value) || (flags.values?.findLastIndex(Boolean) ?? -1) + 1;
			const isStatus =
				flags.type === "status" ||
				(flags.type === "tag" && flags.values?.some(Boolean));
			if (isStatus) {
				const key = `effect:${effect.id}`;
				if (seen.has(key)) continue;
				seen.add(key);
				result.statuses.push({
					key: this.#encodeResourceKey(key),
					name: effect.name,
					type: "status",
					value,
					values: CampDialog.#statusValues(flags.values, value),
					isPrivate: !!flags.isPrivate,
					resourceGroup: "statuses",
				});
				continue;
			}
			if (flags.type !== "tag") continue;

			const isTrackingTag = !flags.ownerType;
			if (!isTrackingTag) continue;
			if (flags.isScratched)
				addTag("scratched", `effect:${effect.id}`, effect, {
					isPrivate: !!flags.isPrivate,
				});
			else {
				addTag("expirable", `effect:${effect.id}`, effect, {
					isPrivate: !!flags.isPrivate,
				});
				result.tracking.push({
					...result.expirable.at(-1),
					preparationGroup: "tracking",
				});
			}
		}

		for (const [index, tag] of (actor.system.backpackTags ?? []).entries()) {
			addTag(
				tag.isScratched ? "scratched" : "expirable",
				`actor:system.backpackTags.${index}|${tag.id}`,
				tag,
			);
			if (!tag.isScratched)
				result.backpack.push({
					...result.expirable.at(-1),
					preparationGroup: "backpack",
				});
		}
		for (const [themeIndex, theme] of (actor.system.themes ?? []).entries()) {
			if (theme.isEmpty) continue;
			for (const field of ["themeTag", "powerTags"]) {
				const tags =
					field === "themeTag" ? [theme.themeTag] : (theme.powerTags ?? []);
				for (const [tagIndex, tag] of tags.entries()) {
					if (!tag?.isScratched) continue;
					const suffix =
						field === "themeTag" ? "themeTag" : `powerTags.${tagIndex}`;
					addTag(
						"scratched",
						`actor:system.themes.${themeIndex}.${suffix}|${tag.id}`,
						tag,
					);
				}
			}
		}

		for (const item of actor.items.values()) {
			if (item.type !== "story" || item.system.isArchived) continue;
			const storyTheme = {
				id: item.id,
				name: item.name,
				img: item.img,
				level: item.system.level || "origin",
				tags: [],
			};
			for (const field of ["themeTag", "powerTags", "weaknessTags"]) {
				const tags =
					field === "themeTag"
						? [item.system.themeTag]
						: (item.system[field] ?? []);
				for (const [index, tag] of tags.entries()) {
					if (!tag?.isScratched) continue;
					const path = `item:${item.id}:system.${field}${field === "themeTag" ? "" : `.${index}`}|${tag.id}`;
					storyTheme.tags.push({
						key: this.#encodeResourceKey(path),
						name: tag.name,
						type:
							tag.type ||
							(field === "weaknessTags"
								? "weaknessTag"
								: field === "themeTag"
									? "themeTag"
									: "powerTag"),
						value: 0,
						values: CampDialog.#statusValues([], 0),
						isPrivate: !!tag.isPrivate,
						resourceGroup: "storyThemes",
					});
				}
			}
			if (storyTheme.tags.length) result.storyThemes.push(storyTheme);
		}
		return result;
	}

	static #encodeResourceKey(key) {
		return key.replaceAll(":", "__c__").replaceAll(".", "__d__");
	}

	static #decodeResourceKey(key) {
		return key.replaceAll("__d__", ".").replaceAll("__c__", ":");
	}

	_onRender(context, options) {
		super._onRender(context, options);
		this.#closeCampsiteTagMenu();
		document
			.querySelector(`[data-camp-notice="${this.fellowshipId}"]`)
			?.remove();
		const root = this.element;
		const tabs = root.querySelector(".litm--camp-tabs");
		this.#fitControlLabels();
		this._tabResizeObserver?.disconnect();
		if (tabs) {
			let observedWidth = tabs.clientWidth;
			this._tabResizeObserver = new ResizeObserver((entries) => {
				const width = entries[0]?.contentRect?.width ?? tabs.clientWidth;
				if (Math.abs(width - observedWidth) < 1) return;
				observedWidth = width;
				this.#fitControlLabels();
			});
			this._tabResizeObserver.observe(tabs);
		}
		root.querySelectorAll("[data-camp-tab]").forEach((button) =>
			button.addEventListener("click", (event) => {
				if (event.currentTarget.disabled) return;
				this._tab = event.currentTarget.dataset.campTab;
				this.render();
			}),
		);
		root.querySelectorAll("[data-actor-id]").forEach((button) =>
			button.addEventListener("click", (event) => {
				const actorId = event.currentTarget.dataset.actorId;
				if (!game.user.isGM && actorId !== game.user.character?.id) return;
				this._selectedActorId = actorId;
				this.render();
			}),
		);
		root.querySelectorAll("[data-set-path]").forEach((input) =>
			input.addEventListener("change", (event) => {
				const target = event.currentTarget;
				const value =
					target.type === "number" ? Number(target.value) : target.value;
				this.#mutate({ type: "set", path: target.dataset.setPath, value });
			}),
		);
		root.querySelectorAll("[data-set-button]").forEach((button) =>
			button.addEventListener("click", (event) => {
				const target = event.currentTarget;
				const raw = target.dataset.setValue;
				const value = raw === "true" ? true : raw === "false" ? false : raw;
				this.#mutate({ type: "set", path: target.dataset.setButton, value });
			}),
		);
		root.querySelectorAll("[data-set-decision]").forEach((button) =>
			button.addEventListener("click", (event) => {
				const target = event.currentTarget;
				this.#mutate({
					type: "setDecision",
					path: target.dataset.setDecision,
					changes: {
						action: target.dataset.decisionAction,
						...(target.dataset.decisionTiming
							? { timing: target.dataset.decisionTiming }
							: {}),
					},
				});
			}),
		);
		root.querySelectorAll("[data-choose-status-decrease]").forEach((button) =>
			button.addEventListener("click", (event) => {
				const target = event.currentTarget;
				const decrease = Math.min(
					6,
					(Number(target.dataset.currentDecrease) || 0) + 1,
				);
				this.#mutate({
					type: "setDecision",
					path: target.dataset.chooseStatusDecrease,
					changes: { action: "status", decrease },
				});
			}),
		);
		root.querySelectorAll("[data-content-path]").forEach((element) =>
			element.addEventListener("blur", (event) => {
				const target = event.currentTarget;
				this.#mutate({
					type: "set",
					path: target.dataset.contentPath,
					value: target.textContent.trim(),
				});
			}),
		);
		root
			.querySelectorAll("[data-camp-tag-context]")
			.forEach((element) =>
				element.addEventListener("contextmenu", (event) =>
					this.#openCampsiteTagMenu(event),
				),
			);
		root.querySelectorAll("[data-camp-tag-name]").forEach((element) =>
			element.addEventListener("blur", (event) => {
				const target = event.currentTarget;
				target.contentEditable = "false";
				const name = target.textContent.trim();
				if (name)
					this.#mutate({
						type: "updateCampsiteTag",
						id: target.dataset.campTagName,
						changes: { name },
					});
			}),
		);
		root.querySelectorAll("[data-status-values]").forEach((group) => {
			group.querySelectorAll("[data-status-index]").forEach((button) =>
				button.addEventListener("click", (event) => {
					const values = Array.from(
						group.querySelectorAll("[data-status-index]"),
						(dot, index) =>
							dot.classList.contains("filled") ? index + 1 : false,
					);
					const index = Number(event.currentTarget.dataset.statusIndex);
					values[index] = values[index] ? false : index + 1;
					this.#mutate({
						type: "set",
						path: `${group.dataset.statusValues}.values`,
						value: values,
					});
				}),
			);
		});
		root.querySelectorAll("[data-reset-status]").forEach((button) =>
			button.addEventListener("click", (event) => {
				const target = event.currentTarget;
				this.#mutate({
					type: "setDecision",
					path: target.dataset.resetStatus,
					changes: { action: "keep", decrease: 0 },
				});
			}),
		);
		root
			.querySelector("[data-campsite-name]")
			?.addEventListener("keydown", (event) => {
				if (event.key !== "Enter") return;
				event.preventDefault();
				this.#onAction({
					currentTarget: { dataset: { campAction: "add-campsite-tag" } },
				});
			});
		root
			.querySelectorAll("[data-camp-action]")
			.forEach((button) =>
				button.addEventListener("click", (event) => this.#onAction(event)),
			);
		const drop = root.querySelector("[data-campsite-drop]");
		if (drop) {
			drop.addEventListener("dragover", (event) => {
				event.preventDefault();
				drop.classList.add("dragover");
			});
			drop.addEventListener("dragleave", () =>
				drop.classList.remove("dragover"),
			);
			drop.addEventListener("drop", (event) => this.#onDrop(event));
		}
	}

	#fitControlLabels() {
		for (const label of this.element?.querySelectorAll(
			".litm--camp-tab-label, .litm--camp-option-label",
		) ?? []) {
			const button = label.closest("button");
			const content = label.parentElement;
			if (!button || !content) continue;
			label.style.width = "max-content";
			label.style.maxWidth = "none";
			const buttonStyle = getComputedStyle(button);
			const contentStyle = getComputedStyle(content);
			const padding =
				Number.parseFloat(buttonStyle.paddingLeft) +
				Number.parseFloat(buttonStyle.paddingRight);
			const siblings = [...content.children]
				.filter((child) => child !== label)
				.reduce(
					(width, child) => width + child.getBoundingClientRect().width,
					0,
				);
			const gaps =
				Math.max(0, content.children.length - 1) *
				(Number.parseFloat(contentStyle.columnGap) || 0);
			const reserve = button.classList.contains("current") ? 14 : 0;
			const available = Math.max(
				24,
				button.clientWidth - padding - siblings - gaps - reserve,
			);
			label.style.maxWidth = `${available}px`;
			const range = document.createRange();
			range.selectNodeContents(label);
			const lineWidths = [...range.getClientRects()]
				.map((rect) => rect.width)
				.filter(Boolean);
			range.detach();
			if (lineWidths.length > 1)
				label.style.width = `${Math.ceil(Math.max(...lineWidths)) + 1}px`;
		}
	}

	#openCampsiteTagMenu(event) {
		event.preventDefault();
		event.stopPropagation();
		if (!game.user.isGM) return;
		const id = event.currentTarget.dataset.campTagContext;
		const tag = this.session?.campsite?.tags?.find((entry) => entry.id === id);
		if (!tag) return;
		this.#closeCampsiteTagMenu();
		const menu = document.createElement("div");
		menu.className = "litm--character-tag-menu";
		menu.setAttribute("role", "menu");
		menu.style.left = `${event.clientX}px`;
		menu.style.top = `${event.clientY}px`;
		const addOption = (label, icon, callback, separator = false) => {
			const button = document.createElement("button");
			button.type = "button";
			button.setAttribute("role", "menuitem");
			button.classList.toggle("litm--character-tag-menu-separator", separator);
			button.innerHTML = `<i class="${icon}" aria-hidden="true"></i><span>${label}</span>`;
			button.addEventListener("click", () => {
				this.#closeCampsiteTagMenu();
				callback();
			});
			menu.append(button);
		};
		addOption(t("Litm.ui.edit"), "fa-solid fa-pen", () => {
			const name = this.element.querySelector(`[data-camp-tag-name="${id}"]`);
			if (!name) return;
			name.contentEditable = "true";
			name.focus();
			const selection = window.getSelection();
			selection?.selectAllChildren(name);
			selection?.collapseToEnd();
		});
		addOption(
			t(tag.isPrivate ? "Litm.ui.reveal-secret-tag" : "Litm.ui.make-secret"),
			"fa-solid fa-mask",
			() => {
				this.#mutate({
					type: "updateCampsiteTag",
					id,
					changes: { isPrivate: !tag.isPrivate },
				});
			},
		);
		if (tag.type === "tag") {
			addOption(
				t(tag.isPermanent ? "Litm.tags.isPermanent" : "Litm.tags.toPermanent"),
				"fa-solid fa-infinity",
				() => {
					this.#mutate({
						type: "updateCampsiteTag",
						id,
						changes: { isPermanent: !tag.isPermanent },
					});
				},
			);
		}
		if (tag.type === "status") {
			const values = CampDialog.#statusValues(tag.values, tag.value);
			const group = document.createElement("div");
			group.className = "litm--tag-menu-values litm--tm-popup-status";
			values.forEach((filled, index) => {
				const button = document.createElement("button");
				button.type = "button";
				button.className = `litm--tm-popup-status-btn${filled ? " filled" : ""}`;
				button.dataset.tooltip = String(index + 1);
				button.addEventListener("click", () => {
					const next = [...values];
					next[index] = next[index] ? false : index + 1;
					this.#closeCampsiteTagMenu();
					this.#mutate({
						type: "updateCampsiteTag",
						id,
						changes: { values: next },
					});
				});
				group.append(button);
			});
			menu.append(group);
			addOption(t("Litm.ui.decrease-status"), "fa-solid fa-arrow-left", () => {
				if (values.findLastIndex(Boolean) <= 0) {
					this.#mutate({ type: "removeCampsiteTag", id });
					return;
				}
				const shifted = Array.from({ length: 6 }, (_, index) =>
					values[index + 1] ? index + 1 : false,
				);
				this.#mutate({
					type: "updateCampsiteTag",
					id,
					changes: { values: shifted },
				});
			});
		}
		addOption(
			t("Litm.ui.remove"),
			"fa-solid fa-trash",
			() => this.#mutate({ type: "removeCampsiteTag", id }),
			true,
		);
		document.body.append(menu);
		this._contextMenu = menu;
		this._contextOutside = (pointerEvent) => {
			if (!menu.contains(pointerEvent.target)) this.#closeCampsiteTagMenu();
		};
		requestAnimationFrame(() => {
			const rect = menu.getBoundingClientRect();
			if (rect.right > window.innerWidth)
				menu.style.left = `${Math.max(8, window.innerWidth - rect.width - 8)}px`;
			if (rect.bottom > window.innerHeight)
				menu.style.top = `${Math.max(8, window.innerHeight - rect.height - 8)}px`;
		});
		setTimeout(
			() => document.addEventListener("pointerdown", this._contextOutside),
			0,
		);
	}

	#closeCampsiteTagMenu() {
		if (this._contextOutside)
			document.removeEventListener("pointerdown", this._contextOutside);
		this._contextMenu?.remove();
		this._contextMenu = null;
		this._contextOutside = null;
	}

	#mutate(mutation) {
		if (this._draftSession) {
			if (mutation.type === "set") {
				foundry.utils.setProperty(
					this._draftSession,
					mutation.path,
					mutation.value,
				);
				if (/\.(action|name|value|values)$/.test(mutation.path)) {
					const base = mutation.path.replace(
						/\.(action|name|value|values)$/,
						"",
					);
					const decision =
						foundry.utils.getProperty(this._draftSession, base) ?? {};
					if (!decision.timing)
						foundry.utils.setProperty(
							this._draftSession,
							`${base}.timing`,
							"now",
						);
					if (
						/\.(name|value|values)$/.test(mutation.path) &&
						!decision.action
					) {
						foundry.utils.setProperty(
							this._draftSession,
							`${base}.action`,
							"status",
						);
					}
				}
				if (mutation.path === "duration")
					this._draftSession.bonus =
						{ camp: 0, days: 1, weeks: 2, months: 3 }[mutation.value] ?? 0;
			} else if (mutation.type === "addCampsiteTag") {
				CampDialog.#addCampsiteTag(this._draftSession, mutation.tag);
			} else if (mutation.type === "removeCampsiteTag") {
				this._draftSession.campsite.tags =
					this._draftSession.campsite.tags.filter(
						(tag) => tag.id !== mutation.id,
					);
			} else if (mutation.type === "updateCampsiteTag") {
				const tag = this._draftSession.campsite.tags.find(
					(entry) => entry.id === mutation.id,
				);
				if (tag) {
					Object.assign(tag, mutation.changes ?? {});
					if (tag.type === "status") {
						tag.values = CampDialog.#statusValues(tag.values, tag.value);
						tag.value = tag.values.findLastIndex(Boolean) + 1;
					}
				}
			}
			return this.render();
		}
		mutation.sessionId = this.session?.id;
		if (game.user.isGM && CampDialog.#isActiveGM())
			return CampDialog.#queueMutation(this.fellowshipId, mutation);
		Sockets.dispatch("campMutation", {
			fellowshipId: this.fellowshipId,
			mutation,
		});
	}

	async #onAction(event) {
		const button = event.currentTarget;
		const action = button.dataset.campAction;
		if (action === "add-campsite-tag") {
			const input = this.element.querySelector("[data-campsite-name]");
			const raw = input?.value?.trim();
			if (!raw) return;
			const status = raw.match(/^(.+?)[\s:-]([0-6])$/u);
			const value = status ? Number(status[2]) : 0;
			const name = status?.[1]?.trim() || raw;
			this.#mutate({
				type: "addCampsiteTag",
				tag: {
					name,
					type: status ? "status" : "tag",
					value,
					values: CampDialog.#statusValues([], value),
					isPermanent: false,
				},
			});
			input.value = "";
		} else if (action === "remove-campsite-tag") {
			this.#mutate({ type: "removeCampsiteTag", id: button.dataset.id });
		} else if (action === "choose-activity") {
			const type = button.dataset.type;
			const index = Number(button.dataset.index);
			this.#mutate({
				type: "set",
				path: `heroes.${this._selectedActorId}.activities.${index}.type`,
				value: type,
			});
		} else if (action === "submit-activity") {
			this.#mutate({
				type: "submitActivity",
				expectedType: button.dataset.type,
				actorId: this._selectedActorId,
				index: Number(button.dataset.index),
			});
		} else if (action === "submit-quality") {
			this.#mutate({ type: "submitQuality", actorId: this._selectedActorId });
		} else if (action === "choose-relationship") {
			this.#mutate({
				type: "chooseRelationship",
				actorId: this._selectedActorId,
				fellowActorId: button.dataset.fellowActorId,
			});
		} else if (
			["accept-choice", "return-choice"].includes(action) &&
			game.user.isGM
		) {
			this.#mutate({
				type: action === "accept-choice" ? "acceptChoice" : "returnChoice",
				actorId: this._selectedActorId,
				phase: button.dataset.phase,
				index: Number(button.dataset.index),
				requestId: button.dataset.requestId,
			});
		} else if (action === "unlock-choice" && game.user.isGM) {
			const confirmed = await DialogV2.confirm({
				window: { title: t("Litm.camp.unlock-choice") },
				content: `<p>${t("Litm.camp.unlock-choice-warning")}</p>`,
			});
			if (confirmed)
				this.#mutate({
					type: "unlockChoice",
					actorId: this._selectedActorId,
					phase: button.dataset.phase,
					index: Number(button.dataset.index),
				});
		} else if (action === "open-camp-roll") {
			this.#openCampRoll(Number(button.dataset.index));
		} else if (action === "request-third") {
			this.#mutate({ type: "requestThird" });
		} else if (action === "toggle-preparation-ready") {
			this.#mutate({
				type: "togglePreparationReady",
				actorId: game.user.character?.id,
			});
		} else if (action === "advance-phase" && game.user.isGM) {
			await this.#queuePhase(() => this.#advancePhase());
		} else if (action === "skip-third" && game.user.isGM) {
			await this.#queuePhase(() => this.#skipThird());
		} else if (action === "start-third-late" && game.user.isGM) {
			await this.#queuePhase(() => this.#startThirdLate());
		} else if (action === "finish-camp" && game.user.isGM) {
			await this.#queuePhase(() => this.#finishCamp());
		} else if (
			action === "start-camp" &&
			game.user.isGM &&
			this._draftSession
		) {
			await CampDialog.start(this.fellowshipId, this._draftSession);
			this._draftSession = null;
			CampDialog.#draftInstances.delete(this.fellowshipId);
			CampDialog.#instances.set(this.fellowshipId, this);
			await this.render({ force: true });
		} else if (action === "cancel-camp" && game.user.isGM) {
			await this.#queuePhase(() => this.#cancelCamp());
		}
	}

	async #onDrop(event) {
		event.preventDefault();
		event.currentTarget.classList.remove("dragover");
		if (!game.user.isGM) return;
		let data;
		try {
			const internal = JSON.parse(
				event.dataTransfer.getData("application/litm-tag-manager"),
			);
			const resolved = this.#resolveDroppedTag(internal);
			if (resolved)
				return this.#mutate({ type: "addCampsiteTag", tag: resolved });
		} catch (_) {
			/* use generic drag data */
		}
		try {
			data = TextEditor.getDragEventData(event);
		} catch (_) {
			try {
				data = JSON.parse(event.dataTransfer.getData("text/plain"));
			} catch (_) {
				return;
			}
		}
		let source = data?.tag || data;
		if (data?.uuid) {
			try {
				const doc = await fromUuid(data.uuid);
				if (doc) source = { ...doc.toObject(), uuid: doc.uuid };
			} catch (_) {
				/* no-op */
			}
		}
		this.#mutate({ type: "addCampsiteTag", tag: source });
	}

	#resolveDroppedTag(data) {
		if (!data?.tagId || !data.ref) return null;
		if (data.ref === "story")
			return (
				(SharedStorage.readStoryConfig()?.tags ?? []).find(
					(tag) => tag.id === data.tagId,
				) ?? null
			);
		if (data.ref === "scene")
			return (
				(SharedStorage.readSceneConfig(canvas.scene)?.tags ?? []).find(
					(tag) => tag.id === data.tagId,
				) ?? null
			);
		if (data.ref === "fellowship") {
			const item = game.items.get(this.fellowshipId);
			const tag = item?.system?.allTags?.find(
				(entry) => entry.id === data.tagId,
			);
			return tag?.toObject?.() ?? (tag ? { ...tag } : null);
		}
		if (data.ref.startsWith("story-theme-")) {
			const item = game.items.get(data.ref.slice("story-theme-".length));
			const tag = item?.system?.allTags?.find(
				(entry) => entry.id === data.tagId,
			);
			return tag?.toObject?.() ?? (tag ? { ...tag } : null);
		}
		let actor = game.actors.get(data.ref);
		try {
			const document = actor ? null : fromUuidSync(data.ref);
			actor ||= document?.actor ?? document;
		} catch (_) {
			/* no-op */
		}
		const effect = actor?.effects?.get(data.tagId);
		if (!effect) return null;
		return {
			name: effect.name,
			type: effect.flags?.["litm-rn"]?.type || "tag",
			...effect.flags?.["litm-rn"],
		};
	}

	#openCampRoll(index) {
		const camp = CampDialog.rollContext(this._selectedActorId);
		if (!camp || camp.phaseIndex !== index + 1) return;
		if (game.user.isGM) {
			game.litm.LitmRollDialog.openForGm(this._selectedActorId, { camp });
			return;
		}
		const sheet = game.actors.get(this._selectedActorId)?.sheet;
		sheet?.rollDialog?.selectCamp();
		sheet?.renderRollDialog();
	}

	#queuePhase(task) {
		if (!CampDialog.#isActiveGM())
			return ui.notifications.warn(t("Litm.camp.active-gm"));
		const original = this.session;
		return CampDialog.#enqueue(() => {
			const session = this.session;
			if (
				!session ||
				session.id !== original.id ||
				session.phase !== original.phase ||
				session.phaseIndex !== original.phaseIndex
			)
				return;
			if (
				Object.values(session.heroes).some((hero) =>
					hero.activities.some((a) => a.rollToken),
				)
			)
				return ui.notifications.warn(t("Litm.camp.rolling"));
			return task();
		});
	}

	async #confirmIncomplete(session) {
		const waiting = [];
		const missing = [];
		for (const hero of Object.values(session.heroes)) {
			const choice =
				session.phase === "quality"
					? hero.quality
					: hero.activities[session.phaseIndex - 1];
			if (choice?.submitted) continue;
			const name = foundry.utils.escapeHTML(CampDialog.#historyActorName(hero));
			if (choice?.pending)
				waiting.push(
					`${name} · ${foundry.utils.escapeHTML(t(`Litm.camp.${session.phase === "quality" ? (choice.type === "tag" ? "recover-fellowship-tag" : "tend-relationship") : choice.type}`))}`,
				);
			else missing.push(name);
		}
		if (!waiting.length && !missing.length) return true;
		const rows = [
			waiting.length && [t("Litm.camp.waiting"), waiting],
			missing.length && [t("Litm.camp.not-sent"), missing],
		]
			.filter(Boolean)
			.map(([label, names]) => `<p><b>${label}</b> · ${names.join(", ")}</p>`);
		return DialogV2.confirm({
			window: { title: t("Litm.camp.incomplete-phase") },
			content: `${rows.join("")}<p>${t("Litm.camp.skip-warning")}</p>`,
		});
	}

	async #advancePhase() {
		const before = foundry.utils.deepClone(this.session);
		const session = foundry.utils.deepClone(before);
		if (
			session.phase === "activity" &&
			!(await this.#confirmIncomplete(session))
		)
			return;
		if (session.phase === "setup") {
			await CampDialog.#applyDecisionSet(session, "preparation", "now");
			session.phase = "activity";
			session.phaseIndex = 1;
			this.#markPhaseVisited(session, "activity-1");
			this._tab = "activity-1";
		} else if (session.phase === "activity") {
			if (session.phaseIndex === 1) {
				session.phaseIndex = 2;
				this.#markPhaseVisited(session, "activity-2");
				this._tab = "activity-2";
			} else if (session.phaseIndex === 2) {
				session.thirdEnabled = true;
				for (const hero of Object.values(session.heroes)) {
					if (
						!(session.thirdRequestedBy ?? []).includes(hero.actorId) &&
						!hero.activities[2].type
					) {
						hero.activities[2] = {
							...CampDialog.#emptyActivity(),
							type: "skip-activity",
						};
					}
				}
				session.phaseIndex = 3;
				this.#markPhaseVisited(session, "activity-3");
				this._tab = "activity-3";
			} else {
				session.phase = "quality";
				this.#markPhaseVisited(session, "quality");
				this._tab = "quality";
			}
		} else if (session.phase === "quality") {
			await this.#finishCamp();
			return;
		}
		await CampDialog.#saveSession(session, before);
	}

	#markPhaseVisited(session, phase) {
		session.visitedPhases = [...new Set([...session.visitedPhases, phase])];
	}

	async #skipThird() {
		const before = foundry.utils.deepClone(this.session);
		const session = foundry.utils.deepClone(before);
		if (session.phase !== "activity" || session.phaseIndex !== 2) return;
		if (!(await this.#confirmIncomplete(session))) return;
		session.thirdEnabled = false;
		session.phase = "quality";
		session.phaseIndex = 0;
		this.#markPhaseVisited(session, "activity-3");
		this.#markPhaseVisited(session, "quality");
		this._tab = "quality";
		await CampDialog.#saveSession(session, before);
	}

	async #startThirdLate() {
		const before = foundry.utils.deepClone(this.session);
		const session = foundry.utils.deepClone(before);
		if (session.phase !== "quality" || session.thirdEnabled) return;
		session.thirdEnabled = true;
		session.phase = "activity";
		session.phaseIndex = 3;
		for (const hero of Object.values(session.heroes)) {
			if (hero.activities[2]?.type === "skip-activity")
				hero.activities[2] = CampDialog.#emptyActivity();
		}
		this.#markPhaseVisited(session, "activity-3");
		this._tab = "activity-3";
		await CampDialog.#saveSession(session, before);
	}

	static async #applyDecisionSet(session, path, timing) {
		const decisions = foundry.utils.getProperty(session, path) ?? {};
		for (const [actorId, actorDecisions] of Object.entries(
			path === "preparation" ? decisions : { [path.split(".")[1]]: decisions },
		)) {
			const actor = game.actors.get(actorId);
			if (!actor && path !== "preparation")
				throw new Error("Missing Camp actor");
			if (!actor) continue;
			const entries = Object.entries(actorDecisions ?? {}).sort(
				([left], [right]) => {
					const l = this.#decodeResourceKey(left).match(/^(.*)\.(\d+)$/);
					const r = this.#decodeResourceKey(right).match(/^(.*)\.(\d+)$/);
					if (l && r && l[1] === r[1]) return Number(r[2]) - Number(l[2]);
					return left.localeCompare(right);
				},
			);
			for (const [key, decision] of entries) {
				if (
					!decision ||
					(decision.timing ?? "now") !== timing ||
					!decision.action ||
					decision.action === "keep"
				)
					continue;
				decision.applied = !!(await this.#applyResourceDecision(
					actor,
					key,
					decision,
				));
			}
		}
	}

	static async #applyResourceDecision(actor, key, decision) {
		const decodedKey = this.#decodeResourceKey(key);
		if (decodedKey.startsWith("effect:")) {
			const id = decodedKey.slice(7);
			const effect = actor.effects.get(id);
			if (!effect) return;
			if (decision.action === "expire") {
				if (decision.archive)
					await this.#archiveTag(actor, {
						id: foundry.utils.randomID(),
						name: effect.name,
						isPrivate: !!effect.flags?.["litm-rn"]?.isPrivate,
					});
				await actor.deleteEmbeddedDocuments("ActiveEffect", [id]);
			} else {
				const update = { _id: id };
				if (decision.action === "restore")
					update["flags.litm-rn.isScratched"] = false;
				if (decision.action === "status") {
					update.name = decision.name || effect.name;
					const original = CampDialog.#statusValues(
						decision.originalValues ?? effect.flags?.["litm-rn"]?.values,
						Number(decision.value ?? effect.flags?.["litm-rn"]?.value) || 0,
					);
					const decrease = Math.max(0, Number(decision.decrease) || 0);
					const values = Array.from({ length: 6 }, (_, index) =>
						original[index + decrease] ? index + 1 : false,
					);
					const value = values.findLastIndex(Boolean) + 1;
					decision.beforeLevel = original.findLastIndex(Boolean) + 1;
					decision.afterLevel = value;
					if (!value) {
						await actor.deleteEmbeddedDocuments("ActiveEffect", [id]);
						return true;
					}
					update["flags.litm-rn.value"] = value;
					update["flags.litm-rn.values"] = values;
				}
				await actor.updateEmbeddedDocuments("ActiveEffect", [update]);
			}
			return true;
		}
		// Prepared collections are arrays. The persisted source is keyed by record ID.
		const [kind, ...parts] = decodedKey.split(":");
		const document = kind === "item" ? actor.items.get(parts.shift()) : actor;
		if (!document || !["restore", "expire"].includes(decision.action)) return;
		const [path, tagId] = parts.join(":").split("|");
		const [, field, index, nested] =
			path.match(
				/^system\.(backpackTags|themes|powerTags|weaknessTags|themeTag)(?:\.(\d+))?(?:\.(themeTag|powerTags\.\d+))?$/,
			) ?? [];
		if (!field) return;
		const entries = cloneCollection(document.system[field]);
		if (!entries) return;
		let tags = entries;
		let position = Number(index);
		if (field === "themes") {
			const title = nested === "themeTag";
			const theme = tagId
				? entries.find((entry) =>
						title
							? entry.themeTag?.id === tagId
							: entry.powerTags?.some((tag) => tag.id === tagId),
					)
				: entries[position];
			if (!theme || !nested) return;
			decision.sourceName = theme.themeTag?.name || theme.name || "";
			tags = title ? theme.themeTag : theme.powerTags;
			position = Number(nested.split(".")[1]);
		}
		if (Array.isArray(tags) && tagId)
			position = tags.findIndex((entry) => entry.id === tagId);
		const tag = Array.isArray(tags) ? tags[position] : tags;
		if (!tag || (tagId && tag.id !== tagId)) return;
		if (kind === "item") decision.sourceName = document.name || "";
		if (field === "backpackTags") decision.sourceName = t("Litm.camp.bag");
		if (decision.action === "expire" && Array.isArray(tags)) {
			if (decision.archive) await this.#archiveTag(actor, tag);
			tags.splice(position, 1);
		} else tag.isScratched = decision.action === "expire";
		await document.update(
			{ [`system.${field}`]: entries },
			{ validate: false },
		);
		return true;
	}

	/** Add a removed story tag to the Hero's existing Backpack archive. */
	static async #archiveTag(actor, tag) {
		if (!tag?.name) return;
		const archive = cloneCollection(actor.system.backpackArchive ?? []);
		archive.push({
			id: foundry.utils.randomID(),
			name: tag.name,
			type: "backpack",
			isScratched: false,
			isPrivate: tag.isPrivate ?? false,
		});
		await actor.update(
			{ "system.backpackArchive": archive },
			{ validate: false },
		);
	}

	static async #applyQuality(session, actorId = null) {
		const fellowship = game.items.get(session.fellowshipId);
		for (const hero of Object.values(session.heroes)) {
			if (actorId && hero.actorId !== actorId) continue;
			if (hero.quality.type === "tag" && hero.quality.tagId && fellowship) {
				const sys = fellowship.system;
				if (sys.themeTag?.id === hero.quality.tagId) {
					await fellowship.update(
						{ "system.themeTag.isScratched": false },
						{ validate: false },
					);
				} else {
					const index = sys.powerTags.findIndex(
						(tag) => tag.id === hero.quality.tagId,
					);
					if (index >= 0) {
						const powerTags = cloneCollection(
							fellowship.system.powerTags ?? [],
						);
						powerTags[index].isScratched = false;
						await fellowship.update(
							{ "system.powerTags": powerTags },
							{ validate: false },
						);
					}
				}
			} else if (hero.quality.type === "relationship") {
				const actor = game.actors.get(hero.actorId);
				if (!actor) throw new Error("Missing Camp actor");
				const relationships = cloneCollection(actor.system.relationships ?? []);
				const fellowActorId = hero.quality.relationshipActorId;
				if (
					!fellowActorId ||
					!session.heroes[fellowActorId] ||
					fellowActorId === hero.actorId
				)
					continue;
				const relationship = relationships.find(
					(entry) => entry.fellowActorId === fellowActorId,
				);
				hero.quality.relationshipName ||=
					relationship?.name || t("Litm.tags.relationship");
				hero.quality.fellowName = game.actors.get(fellowActorId)?.name ?? "";
				hero.quality.created = !relationship;
				if (relationship) {
					relationship.name =
						hero.quality.relationshipName || relationship.name;
					relationship.isScratched = false;
				} else
					relationships.push({
						id: foundry.utils.randomID(),
						fellowActorId,
						name: hero.quality.relationshipName || t("Litm.tags.relationship"),
						isScratched: false,
						isPrivate: false,
					});
				await actor.update(
					{ "system.relationships": relationships },
					{ validate: false },
				);
			}
		}
	}

	async #finishCamp() {
		if (!(await this.#confirmIncomplete(this.session))) return;
		const confirmed = await DialogV2.confirm({
			window: { title: t("Litm.camp.finish") },
			content: `<p>${t("Litm.camp.finish-warning")}</p>`,
		});
		if (!confirmed) return;
		const session = foundry.utils.deepClone(this.session);
		await CampDialog.#applyDecisionSet(session, "preparation", "after");
		const fellowship = game.items.get(session.fellowshipId);
		for (const hero of Object.values(session.heroes)) {
			// The history uses decisions only. Do not publish unselected inventory.
			for (const activity of hero.activities) delete activity.restSnapshot;
			hero.actorName = game.actors.get(hero.actorId)?.name || "";
			if (hero.quality?.type === "tag" && hero.quality.tagId) {
				hero.quality.tagName ||=
					[
						fellowship?.system?.themeTag,
						...(fellowship?.system?.powerTags ?? []),
					].find((tag) => tag?.id === hero.quality.tagId)?.name || "";
			}
		}
		const summary = Object.values(session.heroes)
			.map((hero) => {
				const actor = game.actors.get(hero.actorId);
				const labels = hero.activities
					.slice(0, session.thirdEnabled === false ? 2 : 3)
					.map((activity) => {
						if (!activity?.submitted || !activity.type)
							return t("Litm.camp.skip-activity");
						const name = t(`Litm.camp.${activity.type}`);
						if (activity.type === "rest") {
							const changes = Object.values(activity.choices ?? {}).filter(
								(entry) => entry.applied,
							);
							const counts = ["restore", "expire", "status"].flatMap(
								(action) => {
									const count = changes.filter(
										(entry) => entry.action === action,
									).length;
									return count
										? [`${t(`Litm.camp.count-${action}`)} ${count}`]
										: [];
								},
							);
							return counts.length ? `${name} (${counts.join(", ")})` : name;
						}
						if (activity.type === "reflect")
							return `${name} · ${t(activity.result?.benefit === "improvement" ? "Litm.camp.history-improvement" : "Litm.camp.history-experience")}`;
						if (activity.type === "camp-action")
							return [name, CampDialog.#powerSummary(activity.result)]
								.filter(Boolean)
								.join(" · ");
						return name;
					});
				const stages = labels.map((label, index) => {
					const heading = t("Litm.camp.activity-n").replace(
						"{number}",
						index + 1,
					);
					return [heading, label];
				});
				const quality = !hero.quality?.submitted
					? "skip-activity"
					: hero.quality.type === "tag"
						? "history-fellowship-tag"
						: hero.quality.created
							? "created"
							: "history-relationship";
				const preparation = Object.values(
					session.preparation?.[hero.actorId] ?? {},
				);
				const removed = preparation.filter(
					(decision) => decision.applied && decision.action === "expire",
				).length;
				stages.unshift([
					t("Litm.camp.setup"),
					removed
						? `${t("Litm.camp.count-expire")} ${removed}`
						: t("Litm.camp.history-no-changes"),
				]);
				stages.push([t("Litm.camp.quality-time"), t(`Litm.camp.${quality}`)]);
				const escapeText = foundry.utils.escapeHTML;
				const rows = stages
					.map(
						([heading, label]) =>
							`<div>${escapeText(heading)}: ${escapeText(label)}</div>`,
					)
					.join("");
				return `<li><strong>${escapeText(actor?.name ?? "")}</strong>${rows}</li>`;
			})
			.join("");
		await CONFIG.ChatMessage.documentClass.create({
			content: `<div class="litm litm--camp-chat"><h3><i class="fas fa-campground"></i> ${t("Litm.camp.completed")}</h3><ul>${summary}</ul><p>${CampDialog.#durationLabel(session.duration)}</p><p>${t("Litm.camp.sojourn-bonus")}: +${session.bonus}</p><button type="button" data-camp-history><i class="fas fa-clock-rotate-left"></i> ${t("Litm.camp.view-history")}</button></div>`,
			flags: { "litm-rn": { campHistory: session } },
		});
		this.#clearCampSelections(session);
		await CampDialog.#deleteSession(this.fellowshipId);
		await this.close();
	}

	#clearCampSelections(session) {
		game.litm?.removeRollRefFromActors?.(Object.keys(session.heroes), "camp");
	}

	async #cancelCamp() {
		const confirmed = await DialogV2.confirm({
			window: { title: t("Litm.camp.cancel") },
			content: `<p>${t("Litm.camp.cancel-warning")}</p>`,
		});
		if (!confirmed) return;
		const session = this.session;
		this.#clearCampSelections(session);
		await CampDialog.#deleteSession(this.fellowshipId);
		await this.close();
	}
}
