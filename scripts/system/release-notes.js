import { error } from "../logger.js";
import { RELEASE_NOTES } from "./release-notes-catalog.js";

const SYSTEM_ID = "litm-rn";
const FIRST_TRACKED_VERSION = "13.0.0";

const RU_HEADINGS = new Map([
	["Added", "Добавлено"],
	["Changed", "Изменено"],
	["Deprecated", "Устарело"],
	["Removed", "Удалено"],
	["Fixed", "Исправлено"],
	["Security", "Безопасность"],
]);

/** Build the localized, escaped content for one version. */
export function renderReleaseNote(note) {
	const escapeHtml = foundry.utils.escapeHTML;
	const language = game.i18n.lang === "ru" ? "ru" : "en";
	const heading = (key) =>
		language === "ru" ? (RU_HEADINGS.get(key) ?? key) : key;
	const sections = Object.entries(note.categories ?? {})
		.filter(([, changes]) => changes.length)
		.map(
			([category, changes]) =>
				`<section><h3>${escapeHtml(heading(category))}</h3><ul>${changes.map((change) => `<li>${escapeHtml(change[language] ?? change.en)}</li>`).join("")}</ul></section>`,
		)
		.join("");
	return `<section><h2>${escapeHtml(note.version)}</h2>${sections}</section>`;
}

function renderReleaseNotes(notes) {
	return `<div class="litm--release-notes">${notes.map(renderReleaseNote).join("")}</div><label class="litm--release-notes-checkbox"><input type="checkbox" name="dismissVersion"> ${foundry.utils.escapeHTML(game.i18n.localize("Litm.releaseNotes.dismiss-version"))}</label>`;
}

/** Select the full published history through the installed version, newest first. */
export function getReleaseHistory(currentVersion) {
	const isNewer = foundry.utils.isNewerVersion;
	return Object.entries(RELEASE_NOTES)
		.filter(([version]) => !isNewer(version, currentVersion))
		.sort(([a], [b]) => (isNewer(a, b) ? -1 : isNewer(b, a) ? 1 : 0))
		.map(([version, categories]) => ({ version, categories }));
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

		const history = getReleaseHistory(currentVersion);
		if (history.length && !(await ReleaseNotes.#show(history))) return;
		await game.settings.set(SYSTEM_ID, "lastSeenSystemVersion", currentVersion);
	}

	static async #show(notes) {
		let dismissVersion = false;
		return (
			(await foundry.applications.api.DialogV2.wait({
				classes: ["litm--release-notes-dialog"],
				window: {
					title: game.i18n.localize("Litm.releaseNotes.title"),
					resizable: true,
				},
				position: { width: 600 },
				content: renderReleaseNotes(notes),
				render: (_event, dialog) => {
					const checkbox = dialog.element.querySelector(
						".litm--release-notes-checkbox",
					);
					const footer = dialog.element.querySelector(".form-footer");
					if (checkbox && footer) footer.prepend(checkbox);
					checkbox
						?.querySelector("input")
						?.addEventListener("change", (event) => {
							dismissVersion = event.currentTarget.checked;
						});
				},
				buttons: [
					{
						action: "close",
						label: game.i18n.localize("Litm.releaseNotes.close"),
						default: true,
						callback: () => dismissVersion,
					},
				],
				close: () => dismissVersion,
				rejectClose: false,
			})) === true
		);
	}
}
