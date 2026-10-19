import { localize as t } from "../utils.js";

const FORMATS = [
	{ action: "tag", code: "t", key: "KeyT", label: "tag" },
	{ action: "weakness", code: "tw", key: "KeyW", label: "weakness" },
	{ action: "status", code: "s", key: "KeyS", label: "status" },
	{ action: "limit", code: "l", key: "KeyL", label: "limit" },
	{ action: "might", code: "m", key: "KeyM", label: "might" },
	{ action: "origin", code: "o", key: "KeyO", label: "origin" },
	{ action: "adventure", code: "a", key: "KeyA", label: "adventure" },
	{ action: "greatness", code: "g", key: "KeyG", label: "greatness" },
];

const asText = (value) => String(value ?? "").replace(/\r?\n/g, " ");

/** Build the literal notation and cursor offset for one editor action. */
export function formatSelectedText(action, selection = "", language = "en") {
	const selected = asText(selection);
	if (action === "special") {
		if (!selected) return { text: "[@sp : ]", cursor: 5 };
		const label = language.toLowerCase().startsWith("ru")
			? "Особенность"
			: "Special";
		const text = `[@sp ${label}: ${selected}]`;
		return { text, cursor: 5 + label.length };
	}
	const format = FORMATS.find((entry) => entry.action === action);
	if (!format) return null;
	const prefix = `[@${format.code} `;
	const suffix = action === "might" ? "-3]" : "]";
	return {
		text: `${prefix}${selected}${suffix}`,
		cursor: prefix.length + selected.length,
	};
}

function matchingAction(event) {
	if (event.repeat || event.getModifierState?.("AltGraph")) return null;
	for (const format of FORMATS) {
		const bindings = game.keybindings.get("litm-rn", `insert-${format.action}`);
		if (
			bindings?.some((binding) => {
				const modifiers = binding.modifiers || [];
				return (
					binding.key === event.code &&
					modifiers.includes("Alt") === event.altKey &&
					modifiers.includes("Control") === (event.ctrlKey || event.metaKey) &&
					modifiers.includes("Shift") === event.shiftKey
				);
			})
		)
			return format.action;
	}
	return null;
}

function insertIntoView(view, action) {
	const { from, to } = view.state.selection;
	const selected = view.state.doc.textBetween(from, to, " ");
	const result = formatSelectedText(action, selected, game.i18n.lang);
	if (!result) return false;
	const tr = view.state.tr.insertText(result.text, from, to);
	tr.setSelection(
		foundry.prosemirror.TextSelection.create(tr.doc, from + result.cursor),
	);
	view.dispatch(tr.scrollIntoView());
	view.focus();
	return true;
}

function insertIntoTextarea(event, action) {
	const field = event.target;
	if (!(field instanceof HTMLTextAreaElement)) return false;
	const isSacrificeAchievement =
		field.matches(
			'textarea[name="sacrificeAchievement"][data-sacrifice-input]',
		) && field.closest(".litm--roll");
	if (field.id !== "chat-message" && !isSacrificeAchievement) return false;
	const start = field.selectionStart;
	const end = field.selectionEnd;
	const result = formatSelectedText(
		action,
		field.value.slice(start, end),
		game.i18n.lang,
	);
	if (!result) return false;
	field.setRangeText(result.text, start, end, "end");
	field.setSelectionRange(start + result.cursor, start + result.cursor);
	field.dispatchEvent(new Event("input", { bubbles: true }));
	return true;
}

/** Register editor menu entries and focused-editor keyboard handling. */
export function registerTagFormatting() {
	Hooks.on("getProseMirrorMenuDropDowns", (_menu, menus) => {
		if (!menus.format?.entries) return;
		menus.format.entries.push({
			action: "litm-tags",
			title: t("Litm.editor.tags"),
			children: [
				...FORMATS.map(({ action, label }) => ({
					action: `litm-${action}`,
					title: t(`Litm.editor.${label}`),
					cmd: (_state, _dispatch, view) => insertIntoView(view, action),
				})),
				{
					action: "litm-special",
					title: t("Litm.editor.special"),
					cmd: (_state, _dispatch, view) => insertIntoView(view, "special"),
				},
			],
		});
	});

	Hooks.on("createProseMirrorEditor", (_uuid, plugins) => {
		plugins.litmTagFormatting = new foundry.prosemirror.Plugin({
			key: new foundry.prosemirror.PluginKey("litmTagFormatting"),
			props: {
				handleKeyDown: (view, event) => {
					const action = matchingAction(event);
					if (!action) return false;
					event.preventDefault();
					return insertIntoView(view, action);
				},
			},
		});
	});

	document.addEventListener(
		"keydown",
		(event) => {
			const action = matchingAction(event);
			if (action && insertIntoTextarea(event, action)) event.preventDefault();
		},
		{ capture: true },
	);
}

/** Register editable shortcuts for all explicit tag notation types. */
export function registerTagFormattingKeybindings() {
	for (const { action, key, label } of FORMATS) {
		game.keybindings.register("litm-rn", `insert-${action}`, {
			name: t(`Litm.editor.${label}`),
			hint: t("Litm.editor.keybinding-hint"),
			editable: [{ key, modifiers: ["Alt"] }],
			onDown: () => false,
			restricted: false,
		});
	}
}
