import { togglePersonalHud } from "../apps/character-hud.js";
import { ReferenceHandbook } from "../apps/reference-handbook.js";
import { registerTagFormattingKeybindings } from "../prosemirror/litm-tag-formatting.js";
import { localize as t } from "../utils.js";
import { registerPrivateCreationKeybinding } from "./private-creation.js";

export class KeyBindings {
	static register() {
		registerPrivateCreationKeybinding();
		registerTagFormattingKeybindings();
		game.keybindings.register("litm-rn", "togglePersonalHud", {
			name: t("Litm.hud.toggle-personal"),
			editable: [{ key: "KeyN" }],
			onDown: () => {
				const actor = game.user.character;
				if (actor?.type === "character" && actor.isOwner)
					togglePersonalHud(actor);
				else ui.notifications.warn(t("Litm.ui.warn-no-character"));
				return true;
			},
			precedence: CONST.KEYBINDING_PRECEDENCE.PRIORITY,
		});
		game.keybindings.register("litm-rn", "openReferenceHandbook", {
			name: t("Litm.reference.open-keybinding"),
			hint: t("Litm.reference.open-keybinding-hint"),
			editable: [
				{
					key: "KeyI",
				},
			],
			onDown: () => {
				ReferenceHandbook.toggle();
				return true;
			},
			onUp: () => {},
			restricted: false,
			precedence: CONST.KEYBINDING_PRECEDENCE.PRIORITY,
		});

		game.keybindings.register("litm-rn", "openDiceRoller", {
			name: t("Litm.ui.dice-roller"),
			hint: t("Litm.ui.dice-roller-hint"),
			editable: [
				{
					key: "KeyR",
				},
			],
			onDown: () => {
				const actor = canvas?.tokens?.controlled?.find(
					(token) => token.actor?.type === "character",
				)?.actor;
				if (actor && (game.user.isGM || actor.isOwner)) {
					return actor.sheet.renderRollDialog({ toggle: true });
				}

				// GM fallback: open the GM roll dialog for the active fellowship
				if (game.user.isGM) {
					game.litm?.LitmRollDialog?.toggleGmDialog?.();
					return;
				}

				// Player fallback: try user-assigned character
				const sheet = game.user.character?.sheet;
				if (sheet) {
					return sheet.renderRollDialog({ toggle: true });
				}

				return ui.notifications.warn("Litm.ui.warn-no-character", {
					localize: true,
				});
			},
			onUp: () => {},
			restricted: false,
			precedence: CONST.KEYBINDING_PRECEDENCE.PRIORITY,
		});
		game.keybindings.register("litm-rn", "openRotesWindow", {
			name: t("Litm.rote.window-title"),
			hint: t("Litm.rote.window-keybinding-hint"),
			editable: [],
			onDown: () => {
				let actor = canvas?.tokens?.controlled?.[0]?.actor;
				if (actor?.type !== "character" || (!game.user.isGM && !actor.isOwner))
					actor = null;
				if (!actor && game.user.isGM && canvas?.mousePosition)
					actor =
						canvas.tokens?.placeables?.find(
							(token) =>
								token.hitArea?.contains(
									canvas.mousePosition.x,
									canvas.mousePosition.y,
								) && token.actor?.type === "character",
						)?.actor ?? null;
				if (!actor && game.user.isGM) {
					let fellowshipId = game.settings.get("litm-rn", "selectedFellowship");
					if (!fellowshipId)
						fellowshipId = game.actors.find(
							(entry) =>
								entry.type === "character" && entry.system.fellowship?.id,
						)?.system.fellowship?.id;
					actor =
						(fellowshipId &&
							game.actors.find(
								(entry) =>
									entry.type === "character" &&
									entry.system.fellowship?.id === fellowshipId,
							)) ??
						null;
				}
				if (!actor && !game.user.isGM) actor = game.user.character;
				if (actor) game.litm.RotesWindow.toggle(actor.id);
				else ui.notifications.warn(t("Litm.ui.warn-no-character"));
				return true;
			},
			onUp: () => {},
			restricted: false,
			precedence: CONST.KEYBINDING_PRECEDENCE.PRIORITY,
		});

		game.keybindings.register("litm-rn", "openTagManager", {
			name: t("Litm.ui.manage-tags"),
			hint: t("Litm.ui.manage-tags-hint"),
			editable: [
				{
					key: "KeyT",
				},
			],
			onDown: () => {
				const tab = ui.combat;
				if (!tab) return true;

				if (tab.popout?.rendered) {
					tab.popout.close().catch(() => {});
				} else {
					tab.renderPopout().catch(() => {});
				}
				return true;
			},
			onUp: () => {},
			restricted: false,
			precedence: CONST.KEYBINDING_PRECEDENCE.PRIORITY,
		});
	}
}
