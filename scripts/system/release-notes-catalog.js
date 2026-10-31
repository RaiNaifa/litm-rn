// Add each release once.
export const RELEASE_NOTES = {
	"13.0.2": {
		Fixed: [
			{
				ru: "Исправлено исчезновение тем персонажа после редактирования тегов и обновления страницы.",
				en: "Fixed character themes disappearing after editing tags and reloading.",
			},
			{
				ru: "Исправлены ошибки загрузки персонажей и Тем истории из-за повреждённых тегов. Добавлено автоматическое исправление повреждённых тегов.",
				en: "Fixed characters and Story Themes failing to load due to damaged tags. Added automatic repair of damaged tags.",
			},
			{
				ru: "Исправлен импорт персонажей и предметов: заполненные темы, архив и другие поля больше не сбрасываются.",
				en: "Fixed character and Item imports: populated themes, the archive, and other fields are no longer reset.",
			},
		],
	},
	"13.0.1": {
		Fixed: [
			{
				ru: "Исправлен баг, из-за которого лист персонажа при создании открывался без карточек тем персонажа.",
				en: "Fixed a bug that caused a newly created character sheet to open without character theme cards.",
			},
			{
				ru: 'Исправлен баг, при котором у персонажа могли оказаться недостающие или лишние темы. Отсутствующие темы восстановлены, лишние непустые темы сохранены в Архиве тем с пометкой "Превышен лимит тем".',
				en: 'Fixed a bug that could leave a character with too few or too many themes. Missing themes have been restored, and extra non-empty themes have been saved to the Theme Archive with the label "Theme Limit Exceeded."',
			},
		],
	},
};
