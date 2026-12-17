import {
	resolveStoryTheme,
	storyStatuses,
} from "../item/storytheme/statuses.js";
import { isSceneActorHidden } from "./scene-actor-visibility.js";
import { SharedStorage } from "./shared-storage.js";

const system = "litm-rn";
const valid = (value) => value === "positive" || value === "negative";
const owners = (doc, user) =>
	user.isGM ||
	(doc?.testUserPermission?.(user, "OWNER") ??
		(user === game.user && doc?.isOwner));

/** Fixed tags never use a saved override. */
export function fixedDirection(type) {
	if (["weaknessTag", "weaknessStoryTag"].includes(type)) return "negative";
	if (["powerTag", "themeTag", "themeCrispy", "powerCrispy"].includes(type))
		return "positive";
	return null;
}

function sourceKey(ref) {
	if (ref === "scene") return `scene:${canvas.scene?.id}`;
	if (ref === "story")
		return `story:${SharedStorage.getActiveProfileId() ?? "main"}`;
	const clean = ref.replaceAll("___", ".");
	return game.actors?.get?.(clean)?.uuid ?? clean;
}

function sharedRecord(source, id) {
	const story = source.startsWith("story:");
	const key = source.slice(6);
	const scene = story ? null : game.scenes?.get?.(key);
	if (!story && !scene) return;
	const before = story
		? SharedStorage.readStoryConfig(key)
		: SharedStorage.readSceneConfig(scene);
	const tag = before.tags?.find((entry) => entry.id === id);
	if (!tag) return;
	return {
		tag,
		doc: scene ?? SharedStorage.document,
		visible: (user) =>
			!tag.isPrivate &&
			(story
				? source === sourceKey("story")
				: key === (user.viewedScene ?? game.scenes.active?.id)),
		write(state) {
			const tags = before.tags.map((entry) =>
				entry === tag ? { ...entry, initialDirection: state } : entry,
			);
			return story
				? SharedStorage.updateStoryConfig({ tags }, before, { profileId: key })
				: SharedStorage.updateSceneConfig(scene, { tags }, before);
		},
	};
}

function campRecord(id) {
	const before = SharedStorage.readSetting("campSessions");
	for (const session of Object.values(before.active ?? {})) {
		const tag = session.campsite?.tags?.find((entry) => entry.id === id);
		if (!tag) continue;
		return {
			tag,
			doc: SharedStorage.document,
			visible: (user) =>
				!tag.isPrivate && !!session.heroes?.[user.character?.id],
			write(state) {
				const next = structuredClone(before);
				next.active[session.fellowshipId].campsite.tags.find(
					(entry) => entry.id === id,
				).initialDirection = state;
				return SharedStorage.updateSetting("campSessions", next, before);
			},
		};
	}
}

function sharedMessage(id) {
	for (const message of game.messages ?? []) {
		const share = message.getFlag?.(system, "tagShare");
		if (share?.status !== "accepted" || share.shareId !== id) continue;
		return {
			tag: share.tag,
			doc: message,
			visible: (user) => owners(game.actors.get(share.targetActorId), user),
			write: (state) =>
				message.update({
					"flags.litm-rn.tagShare.tag.initialDirection": state,
				}),
		};
	}
}

function actorRecord(source, id) {
	if (!/^(Actor|Scene)\./.test(source)) return;
	const doc = /^Actor\.[^.]+$/.test(source)
		? game.actors?.get?.(source.slice(6))
		: foundry.utils.fromUuidSync(source);
	const actor = doc?.documentName === "Token" ? doc.actor : doc;
	if (actor?.documentName !== "Actor") return;
	const effect = actor.effects?.get(id);
	const tag = effect?.flags?.[system];
	if (tag)
		return {
			tag,
			doc: effect,
			visible(user) {
				if (owners(actor, user)) return true;
				if (tag.isPrivate || tag.ownerType) return false;
				const matches = (ref) =>
					ref === source || ref === actor.id || ref === actor.uuid;
				const story = SharedStorage.readStoryConfig();
				if (story.hiddenActors?.some(matches)) return false;
				if (
					story.actors?.some(matches) ||
					game.items?.some?.(
						(item) =>
							item.type === "fellowship" &&
							item.system.members?.some((m) => m.actorId === actor.id),
					)
				)
					return true;
				const scene = game.scenes.get(
					user.viewedScene ?? game.scenes.active?.id,
				);
				return (
					scene &&
					SharedStorage.readSceneConfig(scene).actors?.some(
						(entry) => matches(entry.ref) && !isSceneActorHidden(entry, scene),
					)
				);
			},
			write: (state) => effect.setFlag(system, "initialDirection", state),
		};
	for (const field of ["backpackTags", "relationships"]) {
		const entry = actor.system?.[field]?.find((row) => row.id === id);
		if (!entry) continue;
		return {
			tag: entry,
			doc: actor,
			visible: (user) => owners(actor, user),
			async write(state) {
				const { cloneCollection } = await import(
					"../data/keyed-collections.js"
				);
				const records = cloneCollection(actor.system[field]);
				const record = records.find((row) => row.id === id);
				if (!record) return;
				record.initialDirection = state;
				return actor.update({ [`system.${field}`]: records });
			},
		};
	}
}

// Resolve the live record again for each edit, never accept document paths from a socket.
function resolveRecord(source, id) {
	if (source.startsWith("story:") || source.startsWith("scene:"))
		return sharedRecord(source, id);
	if (source === "camp") return campRecord(id);
	if (source === "fellowship") return sharedMessage(id);
	if (source.startsWith("story-theme-")) {
		const item = resolveStoryTheme(source);
		if (!item) return;
		const tag = storyStatuses(item).find((status) => status.id === id);
		if (!tag) return;
		return {
			tag,
			doc: item,
			visible: (user) =>
				owners(item, user) ||
				(!tag.isPrivate &&
					SharedStorage.readStoryConfig().storyThemeIds?.includes(item.id)),
			write: (state) =>
				item.update({
					[`flags.litm-rn.storyStatuses.${id}.initialDirection`]: state,
				}),
		};
	}
	return actorRecord(source, id);
}

/** Read the persisted source, including when re-enabling a disabled selection. */
export function initialDirection(ref, id, type, hindering = false) {
	const fixed = fixedDirection(type);
	if (fixed) return fixed;
	if (!ref || !id) return hindering ? "negative" : "positive";
	const source = sourceKey(ref);
	const tag =
		source.startsWith("story:") || source.startsWith("scene:")
			? SharedStorage.readRollTag(source, id)
			: resolveRecord(source, id)?.tag;
	if (valid(tag?.initialDirection)) return tag.initialDirection;
	return (tag?.isHindering ?? hindering) ? "negative" : "positive";
}

/** Only delegate a visible tag when the current user cannot update its document. */
export function flipDirection(ref, id, type, hindering = false) {
	if (!id || !ref || type === "limit" || fixedDirection(type)) return;
	const source = sourceKey(ref);
	const state =
		initialDirection(ref, id, type, hindering) === "negative"
			? "positive"
			: "negative";
	return saveDirection({ source, id, state });
}

/** Apply an absolute sign to a single tag. Relayed actions always check the sender. */
export async function saveDirection({ source, id, state }, user = game.user) {
	if (
		typeof source !== "string" ||
		typeof id !== "string" ||
		!id ||
		!valid(state)
	)
		return;
	const record = resolveRecord(source, id);
	if (
		!record?.tag ||
		record.tag.type === "limit" ||
		fixedDirection(record.tag.type)
	)
		return;
	if (!user.isGM && !record.visible(user)) return;
	if (record.tag.initialDirection === state) return;
	if (
		user === game.user &&
		!user.isGM &&
		!(record.doc?.canUserModify?.(user, "update") ?? record.doc?.isOwner)
	) {
		if (!game.users.activeGM)
			return ui.notifications.warn(
				game.i18n.localize("Litm.ui.direction-offline"),
			);
		return game.litm.requestDirection({ source, id, state });
	}
	await record.write(state);
}
