import { error } from "../logger.js";

const SYSTEM_ID = "litm-rn";
const FIRST_TRACKED_VERSION = "13.0.0";

// Add entries for releases after 13.0.0, in ascending version order.
const RELEASE_NOTES = [];

/** Select release notes newer than the world's last seen version. */
export function getPendingReleaseNotes(
	lastSeenVersion,
	currentVersion,
	notes = RELEASE_NOTES,
) {
	const isNewer = foundry.utils.isNewerVersion;
	return notes.filter(
		({ version }) =>
			isNewer(version, lastSeenVersion) && !isNewer(version, currentVersion),
	);
}

/** Track system versions per world and show notes after future updates. */
export class ReleaseNotes {
	/** Read startup settings before the welcome screen changes them. */
	static register() {
		Hooks.once("ready", () => {
			if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;

			const lastSeenVersion = game.settings.get(
				SYSTEM_ID,
				"lastSeenSystemVersion",
			);
			const wasWelcomed = game.settings.get(SYSTEM_ID, "welcomed");
			ReleaseNotes.#handleStartup(lastSeenVersion, wasWelcomed).catch(
				(cause) => {
					error("Could not process system release notes.", cause);
				},
			);
		});
	}

	static async #handleStartup(lastSeenVersion, wasWelcomed) {
		const currentVersion = game.system.version;
		if (currentVersion === FIRST_TRACKED_VERSION) {
			if (!lastSeenVersion) {
				await game.settings.set(
					SYSTEM_ID,
					"lastSeenSystemVersion",
					currentVersion,
				);
			}
			return;
		}

		if (!lastSeenVersion && !wasWelcomed) {
			await game.settings.set(
				SYSTEM_ID,
				"lastSeenSystemVersion",
				currentVersion,
			);
			return;
		}

		const fromVersion = lastSeenVersion || FIRST_TRACKED_VERSION;
		if (!foundry.utils.isNewerVersion(currentVersion, fromVersion)) return;

		const pending = getPendingReleaseNotes(fromVersion, currentVersion);
		if (pending.length) await ReleaseNotes.#show(pending);
		await game.settings.set(SYSTEM_ID, "lastSeenSystemVersion", currentVersion);
	}

	static async #show(notes) {
		const escapeHtml = foundry.utils.escapeHTML;
		const content = notes
			.map(
				({ version, changes }) =>
					`<section><h2>${escapeHtml(version)}</h2><ul>${changes
						.map((change) => `<li>${escapeHtml(change)}</li>`)
						.join("")}</ul></section>`,
			)
			.join("");
		await foundry.applications.api.DialogV2.wait({
			window: { title: "Legend in the Mist — What's New" },
			content,
			buttons: [{ action: "close", label: "Close", default: true }],
			rejectClose: false,
		});
	}
}
