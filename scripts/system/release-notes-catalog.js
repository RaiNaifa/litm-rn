// Add each release once.
export const RELEASE_NOTES = {
	"13.1.2": {
		Added: [
			{
				ru: "В Окне Броска появилась вкладка «Лагерь», которая доступна персонажу при наличии у него свободной активности во время Лагеря.",
				en: "The Roll Dialog now has a Camp tab. It appears when your character has an activity left during Camp.",
			},
			{
				ru: "При переключении между активностями Лагеря теперь сохраняются выборы на других вкладках.",
				en: "Switching between Camp activities now preserves your choices on the other tabs.",
			},
			{
				ru: "Возвращена возможность задать начальное состояние тега (помогающий или мешающий). Изменение состояние тега в броске уже после добавления не влияет на его начальное состояние и наоборот.",
				en: "You can once again set whether a tag starts out as helping or hindering. Changing a tag's state after adding it to a roll leaves its starting state unchanged. Likewise, changing the starting state leaves the current roll unchanged.",
			},
			{
				ru: "GM теперь может отменить запрос Совместного броска.",
				en: "The GM can now cancel a request for an Acting Together roll.",
			},
			{
				ru: "Высота области выбранных тегов в Окне Броска теперь подстраивается под содержимое, а также её можно менять вручную, потянув за границу между блоком выбранных тегов и полным списком. Двойной щелчок по границе вернёт автоматический размер.",
				en: "The selected tags area in the Roll Dialog now adjusts to fit its contents. You can also resize it by dragging the divider between the selected tags and the full list. Double-click the divider to restore automatic sizing.",
			},
			{
				ru: "В Рюкзаке добавлена сортировка тегов и Тем Истории перетаскиванием.",
				en: "You can now drag tags and Story Themes to reorder them in the Backpack.",
			},
			{
				ru: "В листе персонажа и токен HUD теперь можно перетаскиванием менять порядок тегов силы и слабости внутри каждой Темы персонажа и Темы Истории.",
				en: "On the character sheet and in the token HUD, you can now drag power and weakness tags to reorder them within each character Theme and Story Theme.",
			},
			{
				ru: "Тему Истории теперь можно перетащить на токен персонажа во владении, чтобы скопировать эту тему в его рюкзак.",
				en: "You can now drag a Story Theme onto the token of a character you own to copy it into their Backpack.",
			},
			{
				ru: "В токен HUD теперь можно перетаскивать статусы в Лимиты и обратно, а также менять порядок самих Лимитов.",
				en: "You can now drag statuses into and out of Limits and reorder the Limits themselves in the token HUD.",
			},
		],
		Changed: [
			{
				ru: "Переработан выбор тегов для броска из-за избыточности кликов в предыдущей реализации. Теперь GM может выбирать общие для всех участников броска теги без необходимости указывать, к чьему броску их добавить. Такие теги отмечены отдельно в блоке выбранных тегов в окне броска. Игроки всё ещё могут управлять их состоянием самостоятельно.",
				en: "Selecting tags for a roll now takes fewer clicks. The GM can select shared tags for everyone without having to specify whose roll to add them to. These tags are marked in the selected tags area of the Roll Dialog. Players can still change their state themselves.",
			},
			{
				ru: "Теперь во время Лагеря после подтверждения игроков своего выбора изменения не принимаются автоматически, пока GM не подтвердит выбор или не вернёт его на исправление. После подтверждения GMа все эффекты сразу вступают в силу.",
				en: "During Camp, players now submit their choices for GM review. The GM can approve them or send them back for revision. All effects apply immediately upon approval.",
			},
			{
				ru: "Настройка мира «Теги новых токенов» теперь включена по умолчанию. При добавлении токена на сцену теги его актёра автоматически становятся видимыми на этой сцене.",
				en: "The Show Tags for New Tokens world setting is now enabled by default. When a token is added to a scene, its actor's tags automatically become visible on that scene.",
			},
			{
				ru: "В листе персонажа раздел «Активные Эффекты» теперь по умолчанию развёрнут.",
				en: "The Active Effects section on the character sheet is now expanded by default.",
			},
		],
		Fixed: [
			{
				ru: "Исправлена ошибка, из-за которой при копировании актёра его копия сохраняла принадлежность к Содружеству оригинала, а при копировании Темы Содружества копировался и состав её участников. Теперь копии актёров не состоят ни в одном Содружестве, а копии Тем Содружества создаются без участников.",
				en: "Fixed an issue where duplicating an actor also copied their Fellowship membership, and duplicating a Fellowship Theme also copied its member list. Duplicated actors now start without a Fellowship, and duplicated Fellowship Themes start with no members.",
			},
			{
				ru: "Теперь при удалении актёра он автоматически исключается из Содружества, а связанные с ним Отношения удаляются из листов остальных персонажей.",
				en: "Deleting an actor now automatically removes them from their Fellowship and clears the associated Relationships from other character sheets.",
			},
			{
				ru: "Теперь персонаж может состоять только в одном Содружестве. Если персонаж состоит сразу в нескольких, при загрузке мира GM будет предложено выбрать, в каком из них его оставить. Решение можно отложить до следующей загрузки мира.",
				en: "A character can now belong to only one Fellowship. If a character belongs to several Fellowships, the GM will be prompted to choose which one they should remain in when the world loads. This decision can be postponed until the next world load.",
			},
			{
				ru: "Исправлена ошибка, из-за которой игрок не мог подтвердить Отдых при восстановлении или удалении тегов Рюкзака.",
				en: "Fixed an issue that prevented players from confirming Rest when recovering or removing Backpack tags.",
			},
			{
				ru: "Исправлена ошибка, из-за которой тег Содружества мог остаться зачёркнутым, хотя в Истории лагеря он был отмечен как восстановленный.",
				en: "Fixed an issue where a Fellowship tag could remain scratched even though Camp History showed it as recovered.",
			},
			{
				ru: "В токен HUD статусы, добавленные в Лимит, теперь отображаются внутри него и не дублируются в общем списке.",
				en: "Statuses added to a Limit now appear inside it in the token HUD and are no longer duplicated in the main list.",
			},
			{
				ru: "При обновлении токен HUD Испытания раскрытые Угрозы больше не сворачиваются.",
				en: "Expanded Threats no longer collapse when the Challenge token HUD refreshes.",
			},
			{
				ru: "Исправлено отображение меню текстового редактора в листе Угрозы, из-за которого нельзя было редактировать одностроковые Последствия.",
				en: "Fixed an issue with the text editor menu on the Threat sheet that prevented editing single-line Consequences.",
			},
		],
	},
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
