/** Return the selected mode, preserving manual visibility on older scene entries. */
export function sceneActorVisibility(entry) {
	return entry.visibility ?? (entry.hidden ? "hide" : "show");
}

/** Resolve player visibility across all matching tokens on this scene. */
export function isSceneActorHidden(entry, scene) {
	const mode = sceneActorVisibility(entry);
	if (mode !== "token") return mode === "hide";
	return !scene?.tokens?.some(
		(token) => !token.hidden && token.actor?.uuid === entry.ref,
	);
}
