// Add each release once.
export const RELEASE_NOTES = {
	"13.1.1": {
		Added: [
			{
				ru: "Добавлена кнопка открытия Окна Броска в токен HUD персонажей.",
				en: "You can now open the roll dialog window from the character token HUD.",
			},
			{
				ru: "Добавлена настройка для отображения ранга статуса в его имени. По умолчанию включено.",
				en: "A new setting shows the status tier alongside its name. It is enabled by default.",
			},
			{
				ru: "Добавлена сортировка перетаскиванием для Замеченных тегов.",
				en: "You can now drag Noticed Tags to reorder them.",
			},
		],
		Changed: [
			{
				ru: "Теперь видимость актёров сцены в менеджере тегов привязана к видимости в сцене их токенов по умолчанию.",
				en: "By default, the Tag Manager now shows or hides scene actors based on the visibility of their tokens.",
			},
		],
		Fixed: [
			{
				ru: "Исправлен цвет текста выбранных в бросок токенов у игроков.",
				en: "Tags in the token HUD now keep their text color when a player selects them for a roll.",
			},
		],
	},
	13.1: {
		Added: [
			{
				ru: "Добавлена верхняя панель тегов для более компактного отслеживания и управления тегами. Можно отключить в настройках.",
				en: "A compact tag ribbon at the top of the screen lets you track and manage tags. You can turn it off in settings.",
			},
			{
				ru: "Добавлен токен HUD для выбранных в сцене персонажей и испытаний. Можно закрепить для отдельных актёров из меню их листа (даже если токен HUD отключён в настройках). Добавлена горячая клавиша (по умолчанию N) для быстрого переключения видимости HUD назначенного персонажа.",
				en: "Selecting a character or challenge token on the scene opens its HUD. You can pin an individual actor’s HUD from its sheet menu, even when the token HUD is disabled in settings. A keyboard shortcut (N by default) toggles your assigned character’s HUD.",
			},
			{
				ru: "Лист персонажа теперь можно переключить в компактный режим и выбрать этот режим по умолчанию в настройках.",
				en: "You can now switch a character sheet to compact mode and set it as the default in settings.",
			},
			{
				ru: "В Темы Истории теперь можно добавлять статусы, включив соответствующую настройку в мире.",
				en: "You can now add statuses to Story Themes when the corresponding world setting is enabled.",
			},
			{
				ru: "Теги теперь можно добавить актёру перетасиванием на его токен, даже если он не выбран на сцене.",
				en: "You can now add a tag to an actor by dragging it onto the actor’s token, even when the token is not selected.",
			},
			{
				ru: "Добавлена настройка для включения видимости тегов у добавляемых на сцену токенов.",
				en: "A new setting makes tags visible by default on tokens added to the scene.",
			},
		],
		Changed: [
			{
				ru: "Изменение состояния тегов в окне броска стало более интуитивно понятным.",
				en: "The controls for changing tag states in the roll window are now easier to use.",
			},
			{
				ru: "Совместное действие перенесено в собственную вкладку в окне броска, и теперь отображается у игроков только когда GM запросил Совместный бросок.",
				en: "Acting Together now has its own tab in the roll window. Players see it only when the GM requests a group roll.",
			},
		],
		Fixed: [
			{
				ru: "После Совместного броска игрока корректно зачёркиваются использованные теги отношений и Содружества и начисляется опыт за слабости.",
				en: "When a player makes a group roll, the system now correctly scratches the relationship and Fellowship tags used in the roll and awards experience for weaknesses.",
			},
			{
				ru: "Рефлексия во время простоя сохраняет накопленный опыт темы при получении Улучшения.",
				en: "Reflection during a Sojourn preserves the theme’s accumulated experience when it gains an Improvement.",
			},
			{
				ru: "После удаления Содружества окно броска обновляет состав участников.",
				en: "The roll window now updates its participant list when a Fellowship is deleted.",
			},
		],
	},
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
