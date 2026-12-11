## Допуск поставщика к закупке

В карточке компании с ролью поставщика откройте вкладку закупок. Пользователь с правом `purchase_order.read` видит действующие области, решения и недавние проверки. Миграция создаёт пустой регистр. До включения первой области действующие закупки идут в обычном порядке.

1. Ответственный с `settings.manage` задаёт область для организации — все закупки, существующая категория каталога или конкретный товар. Указывает основание. Чтобы сначала оценить поставщиков, сохраняет область с выключенным контролем.
2. Ответственный с `compliance.manage` записывает первичную оценку, указывает критерии, номер поставки, претензии или другого подтверждения, основание решения и даты. Для допуска нужна дата пересмотра или окончания. Для временного исключения обязательна дата окончания. Следующая запись создаёт новую версию. В истории видны автор, доказательство и время начала действия. Плановая дата пересмотра отмечается отдельно от окончания допуска.
3. После включения области закупщик видит результат для каждой применимой позиции в матрице предложений. При выборе предложения, формировании и отправке заказа система ещё раз проверяет допуск. Все включённые области, применимые к позиции, должны разрешать закупку. Новая оценка действует с указанного времени. По окончании срока предыдущая оценка автоматически не возобновляется.
4. Если программа не может идентифицировать поставщика или товар для применимой проверки, закупщик сверяет исходные документы и привязку к CRM или каталогу. В старых заказах проверка охватывает и строки, которые сохранились только в исходном документе. Для такой строки система сверяет исходное предложение поставщика и проверяет допуск по предложенной замене и по заказанному товару. Если источник замены не удаётся подтвердить или замена указана одним названием, отправка при включённом контроле по товару или категории требует идентификации замены. Отрицательная оценка требует пересмотра или действующего исключения в соответствующей области.
5. При отправке передайте поставщику согласованные характеристики, комплект документов и критерии приёмки. Укажите канал, адресата, время и ссылку на отправленный заказ или приложенную спецификацию в существующей записи коммуникации. При новом внешнем документе, подтверждающем уже состоявшуюся операцию, зарегистрируйте фактическое событие. Система фиксирует результат применимой проверки операционного заказа на момент регистрации, включая выявленное отклонение.

## Договорённость о получении, допуск и OTIF

После сохранения карточка заказа сразу показывает номер ревизии и ссылку на договорённость из ответа сервера. При повторе той же операции сохраняется одна версия.

1. Откройте карточку подтверждённого заказа → «Обязательства по получению заказа». Сверьте клиента, состав, спецификацию и коммерческие условия с согласованным документом. Запишите ссылку или номер, дату согласия по документу, срок получения и часовой пояс клиента. Для строк с обязательной проверкой укажите критерии. Можно задать только критерии. Для пересмотра укажите основание и сохраните новую версию. Если состав успел измениться, сверьте новый состав и повторно подтвердите его. Прежнее поле «обещанная дата» служит планированию.
2. В карточке исходящей поставки откройте «Допуск к выдаче и подтверждения получения». Для контролируемой строки сотрудник с правом `shipment.authorize_release` сверяет партию или серийный номер, вводит результат, основание и количество. Физическая выдача расходует разрешённый объём. Удержание, его снятие, изменение идентичности или согласованной версии требуют нового осмотра. Для контролируемого прослеживаемого товара используйте исходящую поставку из резерва с указанной партией или серийным номером. Тот же путь нужен для прослеживаемого товара при карантинном остатке и выдаче из старой карточки поставки.
3. После документального подтверждения в карточке поставки выберите запись о доставке и укажите фактическую дату получения, получателя, количество и документ с номером строки. Регистрируйте только подтверждённую часть. Для следующей части укажите её собственную строку документа. Каждая новая запись видна в истории поставки. После обрыва связи сверьте историю и используйте кнопку повтора сохранённого запроса.
4. В «Отчёты → Аналитика → Поставки вовремя и в полном объёме» укажите период договорных сроков. После окончания местного дня получения заказ учитывается один раз. `P` означает полный подтверждённый объём в срок по каждой позиции, `F` — доказанный срыв, `U` — недостаточно данных. При подтверждённой поставке части вовремя и отсутствии доказательств по остатку результат неизвестен. Для действующего подтверждённого заказа без отгрузок с истёкшим сроком и нулевыми явными счётчиками учитывается срыв. Перевозка от поставщика на склад сама по себе не подтверждает отгрузку клиенту. Для исходящей поставки отчёт учитывает ссылку в документе, номер заказа и привязку строки отгрузки к резерву по заказу. Сам по себе резерв ещё не подтверждает отгрузку. Для вывода о сроке получения всё ещё требуется подтверждение доставки. Период определяется сроком действовавшего соглашения. Перенос, зарегистрированный после истечения срока, сохраняется в истории и сохраняет исходную группу для отчёта.

При `N=P+F+U` покрытие равно `(P+F)/N`. При неполном покрытии отчёт показывает интервал от `P/N` до `(P+U)/N`. Заказы без согласованного срока выводятся отдельно для сверки. Уточняйте источники непосредственно в карточках заказа и поставки. Старые обещанные даты, коммерческие статусы и время ввода сами по себе не подтверждают дату фактического получения.

## Склад и закупки в карточке товара

В карточке товара и `GET /api/v1/products/:id` остатки пересчитываются по складским движениям. Доступное количество равно годному остатку за вычетом резерва. Карантин показан отдельно. Партии и серийные номера используют ту же арифметику. Для просмотра склада нужно `inventory.read`, для числа открытых PO — `purchase_order.read`. В ответе API `null` означает недоступные данные, `0` — проверенное нулевое значение.

## Приёмка Excel по состоянию товара

Для смешанной поставки разбейте количество на строки с `OK` и `Damaged` в колонке `Condition` («Состояние»). Проверьте результат перед проведением. Повреждённые единицы увеличивают принятое количество PO и карантин. При выключенном обязательном осмотре пустое состояние или отсутствие колонки означает приёмку в годный остаток. При включённом обязательном осмотре все принятые строки попадают в карантин, включая помеченные поставщиком как годные. Подробнее см. «Осмотр и решение по карантину» ниже.

## Сопоставление входящих писем

Разбор почты сверяет компанию отправителя, ссылки в теме, тексте и именах вложений, состав позиций, количество, единицы, цену, валюту и срок. Проверяет заявки, КП, заказы, закупки, ответы поставщика, TRD, отгрузки и претензии. Проверяет приложенный оригинал заказа по хешу. Извлечение FEAT-066 дополняет проверку позиций. Непроверенный текст, неполное вложение или несколько подходящих документов оставляют письмо в работе.

В «Контроль входящих» выберите период и нажмите «Проверить период без закрытия писем». Предпросмотр сверяет открытые письма с датой получения в выбранном периоде по UTC, включая обе даты. Сводные числа охватывают организацию. Строки с причинами и ссылками видны для доступных сотруднику писем. Среди совпадений отдельно указаны письма, которые можно закрыть автоматически с учётом снятых пометок и действий сотрудника. Обычная перепроверка продолжает работать по текущей очереди. Если включено автоматическое закрытие, одно подтверждённое совпадение может закрыть письмо и нетронутую задачу. Раз в десять минут новые поступления проверяются повторно в пределах трёх рабочих дней (воскресенье–четверг). Задаче с действиями сотрудника добавляется связь в истории. В архивированном письме кнопка «Вернуть во входящие» восстанавливает задачу и запрещает повторное автоматическое закрытие.

Для извлечения артикулов из текста письма доступен ручной запуск. Фоновый разбор и массовый запуск для выбранного ящика требуют включения на установке, разрешения организации и дневного лимита токенов. Внутренний API показывает исход каждого сообщения и позволяет приостановить очередь.

## Аналитика продаж и закупок

Воронка отслеживает заявки по дате получения и только связанные отправленные КП и подтверждённые заказы, известные к концу периода. Для прошлого периода действует такой же срез. Сумма заявки без однозначной валютной оценки помечается неизвестной; оценка по единственному отправленному КП явно обозначена в отчёте.

Складской отчёт восстанавливает остаток на конец выбранной даты по журналу. Оценка использует скользящую среднюю цену поступлений по строкам PO и историческим курсам. Неоценённое поступление делает стоимость остатка неизвестной до обнуления. Учёт ведётся по основному складу. Дни оборачиваемости равны среднему остатку за окно, делённому на среднюю дневную отгрузку. Дозаказ учитывает доступный остаток, открытые PO на сегодня и срок поставки.

В отчёте «Деньги» возраст долга считается от срока платежа на сегодня. Календарь включает открытые суммы со сроком в ближайшие 56 дней, просроченные и бессрочные долги видны отдельно. Срок оплаты считается от открытия долга по платёжным событиям. Проверенная выписка iCount показывается по правилам FEAT-150 в валюте провайдера; её сальдо не прибавляется к балансу в шекелях.

В аналитике маржи итоговый процент равен суммарной марже, делённой на суммарную выручку после возвратов. Для SO используется полный снимок фактической маржи, для TRD — разница между продажей и закупкой по их курсам. В товарном разрезе маржа документа распределяется пропорционально выручке позиций. Неполные расчёты показаны отдельно.

Отчёт «Клиенты» сопоставляет дату последней покупки с обычным интервалом между датами покупок клиента. Множитель по умолчанию — 2. Для расчёта нужны хотя бы две даты. Доля топ-5 и топ-10 считается по обороту периода, при неполной оценке отображается прочерк. Кнопка в строке создаёт задачу активному менеджеру компании.

В закупках видны суммы в валюте поставщика, количество по единицам и открытые строки PO с остатком к приёмке и ETA на сегодня. Выберите товар в разрезе товаров для графика средней цены по месяцам. Цена в ILS взвешивается по количеству, единицы измерения считаются отдельно. Карточка поставщика показывает историю на вкладке закупок.

В отчёте продаж график по месяцам сравнивает продажи с тем же периодом прошлого года. На диаграмме клиентов после десятого места суммы объединяются в «Прочие». Столбцы обоих графиков открывают исходные записи за соответствующий период. В карточке компании на вкладке заказов видны последняя покупка, динамика и товары.

В разделе «Отчёты» выберите продажи или закупки, период и группировку. Сумма в ILS использует последний известный курс на дату операции. Для SO берётся дата подтверждения, для PO — подтверждение поставщика или отправка, для импортированной истории — дата исходного документа, для TRD — дата продажи или закупки. Если у TRD указаны сумма и валюта продажи, а дата отсутствует, отчёт по заказам относит продажу к календарному дню создания записи в UTC. Для перевода отчётной суммы применяется обычное правило курса на этот отчётный день. В деталях и Excel указан источник даты, а счётчик показывает уникальные сделки без даты после фильтров, в том числе в каждой строке группировки. Если позже внесена дата продажи, отчёт переносит сумму в соответствующий период. В карточке дата остаётся пустой до явного исправления. Дата покупки не служит датой продажи. Сумма продажи требует явно указанной валюты, даже если сумма равна нулю. Старые продажи без даты с отсутствующей или неверной валютой исключаются из оборота и показаны отдельным счётчиком по всей доступной выборке компаний вне границ периода и группировки. В отчёте «Клиенты» оборот и концентрация включают продажи по отчётной дате. Первая и последняя покупки, интервал, новые и ушедшие клиенты и действия по ним используют только даты из источника. При подключённом iCount для продаж доступна отдельная база по выставленным счетам, которая не добавляет такие TRD. Плоский отчёт по заказам использует другой охват и дату создания.

Для пересчёта используется положительный прямой курс на одну единицу исходной валюты в ILS. Отчёт берёт курс на дату операции по UTC, а если его нет — последний более ранний курс. Приоритет ручного курса своей организации действует на одну дату. Отчёт использует общие курсы Банка Израиля и новые квалифицированные курсы open.er-api. Для нового курса берётся дата публикации из ответа поставщика. Если Банк Израиля не передал дату, сохраняется и показывается дата получения. Для старых ставок Банка Израиля видна дата из сохранённой записи. Курсы open.er-api рассчитываются только из двух котировок одного опубликованного ответа в USD. Старые общие курсы open.er-api, для которых нельзя подтвердить источник, и ручные курсы из чужой области не показываются в справочнике для этой организации и не используются в отчёте. Для сумм в ILS применяется коэффициент 1. Известная нулевая сумма остаётся нулём и не требует курса.

В деталях и Excel видны дата операции, применённый курс, дата курса, источник и основание (на дату операции, предыдущий или ILS). Счётчики различают известную ненулевую сумму без курса, сумму без пригодной валюты и отсутствующую сумму. По каждому виду отсутствующих данных можно открыть отфильтрованные строки и перейти к документу. Разбивка отсутствующих сумм различает цену прямой сделки, количество для расчёта, сумму или цену строки и сумму документа.

Совпадение контрагента, валюты, суммы и уникальной ссылки на общий исходный документ учитывается один раз. При совпадении только суммы, валюты и контрагента обе записи входят в оборот. Отчёт показывает число возможных дублей и сумму для сверки. Выберите строку для просмотра документов или Excel для выгрузки. Неизвестные суммы и курсы отмечаются отдельно.

## Планёрка

В **Отчёты → Аналитика → Планёрка** выберите неделю, месяц, квартал или год, укажите дату внутри периода и нажмите **Показать отчёт**. Сравнение показывает непосредственно предыдущий календарный период той же длины в календаре. Неделя начинается в воскресенье. Границы событий определяются по времени Израиля. Учебные записи с явной меткой UAT или теста скрыты по умолчанию. Включите их переключателем для сверки. Метки «на проверку» остаются видны в отчёте и выгрузке.

- Закупки сгруппированы по поставщику. Для подтверждения поставщика и отправки PO сохраняется дата из отчёта закупок, для импортированной истории берётся дата исходного PO, для TRD — записанная дата закупки. Например, совпадение поставщика, суммы, валюты и уникальной ссылки на один документ PO/TRD учитывается один раз. Возможные совпадения без такой связи сохраняются для сверки. Для просмотра сумм нужно право на себестоимость.
- Фактические отгрузки клиенту учитываются по положительному количеству в событии `customer_dispatch` исходящей поставки. Для старых исходящих записей подходит датированное событие `dispatch` из журнала поставки с однозначной ссылкой на заказ клиента и без входящей привязки к PO. Представление события `customer_dispatch` с тем же идентификатором учитывается один раз. События старого журнала с другим временем остаются видны. Подозрительные совпадения разных идентификаторов с одинаковым временем, объёмом и строкой оставляются на сверку. Поставка с несколькими событиями считается одним документом на период, объём и суммы относятся к дням событий. Сумма требует однозначной строки заказа и цены, зафиксированной к моменту события. Переутверждённая цена учитывается, только если текущий снимок заказа уже существовал к моменту отгрузки и журнал подтверждает последнее согласование. Если снимок менялся позднее или история неоднозначна, сумма остаётся неизвестной. Оценка показывает известную стоимость отгруженного количества. Клиент и страна берутся из доступных карточек. Для собственной компании используется конечный клиент, если он указан.
- У прежних TRD дата продажи, стадия, трек-номер и ожидаемое прибытие не подтверждают день отгрузки. Похожие трек-номера не связывают TRD с исходящей поставкой. Такие записи и исходящие поставки со статусом отгрузки без события доступны среди кандидатов без даты за всё доступное время. Они не входят в суммы и количество выбранных периодов. Там же доступны закупки без подтверждённой даты.
- Суммы по валютам доступны по мере наличия документированных значений. Можно показывать исходные валюты, ILS или оба представления. Для оценки в ILS применяется курс на день оценки или последний доступный курс до этой даты. Счётчики и детали отдельно показывают строки без даты, суммы, валюты и курса. Excel сохраняет текущий и предыдущий периоды, суммы в обоих представлениях, разрезы и основания. Следуйте по ссылке из строки, чтобы проверить исходную запись. Ссылки и данные доступны в пределах ваших прав.
- В разделе счетов iCount показаны tax invoice и invrec за вычетом credit note. В разделе поступлений показаны receipt и invrec. Период определяется датой документа, покупатель и страна — доступной карточкой CRM. Аннулированные документы и документы сторнирования исключаются. При отключении iCount отчёт показывает «Источник не подключён». Для каждого периода нужен завершённый обмен с текущей настройкой, успешная сверка документов и выписок, покрытие всего периода и неизменное зеркало за эти даты. Для текущего незавершённого периода доступна сумма с первого дня периода по последнюю проверенную дату с явной пометкой «Неполный период». Для закрытого периода с пропущенными датами, при смене настройки, ошибке или изменении документа раздел показывает ожидание сверки. Данные из iCount относятся к фискальным документам.
- Строка входящих платежей по прямым сделкам показывает платежи по их собственным датам, в том числе частичные поступления. Сведения о банке и платёжные реквизиты доступны в исходной сделке. При однозначной связи с событием погашения той же суммы, валюты и стороны фискальная квитанция учитывается в платеже прямой сделки по его дате. При отсутствии доступа к прямой сделке в отчёте остаётся доступная квитанция. Строка iCount сохраняет полную сумму квитанций по дате выдачи. Ниже указаны сумма связанных квитанций, остаток iCount после вычета и общий итог по дате платежа. Если несвязанные записи двух источников могут описывать одно поступление, общий итог помечается как неизвестный. В Excel у связанной квитанции указан ID платежа. Каждый итог доступен по покупателям на экране и в Excel.
- Если указанные в прямой сделке исходящие поставки имеют доступные датированные события отгрузки, строка TRD с отслеживанием больше не попадает в список отгрузок без даты. Отгруженное количество и стоимость относятся к событиям в Shipments.

Правила этапов и определения клиента описаны в разделе [«Воронка на планёрке»](#воронка-на-планёрке). Сотрудники с доступом к отчётам могут читать те же срезы через `GET /api/v1/analytics/meeting`, `/rows` и `/excel`. MCP-инструменты `get_meeting_report` и `list_meeting_report_rows` используют одинаковые фильтры `period`, `anchor` и `includeUat`. Права на раздел и доступ к записи проверяются при каждом запросе.

### Воронка на планёрке

Запрос попадает в период по дате получения, КП по первой подтверждённой дате отправки, заказ клиента по дате подтверждения. Для точного времени используется календарь Иерусалима с учётом перехода на летнее время. Если в редакции КП записан только календарный день, сохраняется указанный день. Поэтому КП этой недели может относиться к запросу прошлого месяца. В каждой стадии отдельно показаны количество документов и суммы в исходных валютах и в ILS. Номер открывает исходный документ. Отправленные КП и подтверждённые заказы без даты доступны в списке строк без даты.

Для КП используется сумма последней отправленной редакции на конец выбранного периода. Если у старого КП сохранилась единственная редакция, можно использовать её документальную сумму. Для запроса берётся сумма единственного доступного связанного КП, отправленного с момента получения запроса и по конец периода. Если таких КП несколько или цены нет, запрос учитывается в количестве и счётчике недостающих сумм. Для пересчёта суммы запроса или КП используется курс на дату оценки КП, для заказа — на дату подтверждения.

Страна берётся из доступной CRM-карточки клиента. Если заказчик — собственная компания, используется конечный клиент запроса. Если он не указан, строка попадает в группу «Клиент не указан». У явно названного клиента без установленной страны своя группа. Из списка компаний без страны можно перейти в карточку для проверки. Записи и компании с явным признаком UAT исключены по умолчанию. При включении тестовых данных они помечены, как и карточки, требующие проверки.

## FEAT-103 — события и контекст RFQ (2026-10-25)
Обзор портала включает выдачу испытаний своей компании по сохранённому `issuedAt` и события «Расчёт учтён» из ledger за последние семь дней. Последние показываются только для подтверждённого выпущенного receipt/tax-invoice-receipt, связанного с тем же заказом, компанией, tenant и валютой; возвратный кредит и ручная корректировка не объявляются платежом. Лента сохраняет общий порядок по дате и пять последних событий. Ошибка чтения не становится пустым успешным результатом.

В списке RFQ канал показывается только из разрешённого источника своей компании; тема без опубликованного клиентского источника и неизвестный канал отображаются как «Не указано». Внутренние темы/содержимое переписки не раскрываются. Поиск по номеру, фильтры и права создания остаются прежними. Эти представления ничего не записывают в бизнес-данные.

## FEAT-058 U2: подтверждаемая смена email (API candidate)

## BUG-158 U14 — явный выбор остаточных данных (локальный кандидат)

В закрытой панели оставшихся данных доступны типы операций: связанные поля прежнего потока; сотрудники/контакты; portal user + membership; messenger identity/канал; текущие тексты/личные виды; локальные файлы. Каждая новая запись вводится по stable ID с явным подтверждением субъекта. Данные не выбираются по совпадению email; поля, диапазоны и private response caches по умолчанию не отмечены. Смена типа, семейства, страницы кандидатов или job очищает прежние ID/подтверждения/исходный текст.

| Путь | Выбор и результат |
|---|---|
| staff_contact/v1 | position или positionTitle/notes: только выбранные поля, без изменения доступа. Отдельное identity-erasure сотрудника показывает replacement login, поля личности, disable/session/password/invite/PAT/OAuth/reset и выбранные private caches до подтверждения. |
| portal_subject/v1 | Обязательны оба ID. Shared identity: suspend выбранного membership, локальные invitation/Telegram/token/cache/challenge/reset эффекты; global email/password/epoch и чужие memberships сохраняются. Exclusive identity допускает указанные в preview глобальные эффекты. |
| messenger_subject/v1 | Exact link/channel ID. Отдельное label-redaction сохраняет routing; identity-erasure показывает deactivate/tombstone/clear label. Delivery evidence сохраняется. |
| current_text/v1 | RFQ, unissued quotation notes/customerMessage, intake messages/threads, CRM activity, задачи, support tickets/messages, AI interaction; только server allowlist и Unicode-spans. Role names требуют stored role ID; native support/Inbox ограничения сохраняются. Private saved view удаляется вместе с фильтрами, shared/чужие виды сохраняются. |
| local_files/v2 | attachments, CRM attachments, Wiki; draft discovery для RFQ/КП/intake message отправляет store=attachments. Server проверяет parent evidence и общие aliases. `metadata_deleted` означает удаление только метаданных; `deleted` — локальных bytes; pending повторяется той же операцией. |

Review/preview не выполняют удаление. Финальное подтверждение связано с точным previewDigest. Сохранённый результат содержит серверные эффекты и причины; старые activity_files/field операции восстанавливаются без смены смысла. sessionStorage хранит только ID, kind/effect, диапазоны и digests, без исходного/маскированного содержимого. При потере ответа читается тот же receipt; новая операция не заменяет неизвестный исход. При отказе доступа исходный текст и предпросмотр скрываются. RU/EN/HE и RTL предусмотрены; независимый browser/PG proof и выпуск подтверждаются отдельным протоколом, автор их не запускал.

Assessment возвращает `supportedSelections` с точными adapters/fields/effects и без вымышленных counts для непроверенных семейств. Это перечень возможностей, а не доказательство удаления. Защищённые финансовые/выданные/юридические/audit-свидетельства, внешние провайдеры/backup и ещё не выбранный текст перечисляются отдельно. Пустые кандидаты не означают отсутствие PII.


Admin `users.manage` выбирает точного сотрудника, читает identityVersion, явно подтверждает login change либо запрос нового email с reason code. UI этого процесса ещё относится к U3. До подтверждения email старый адрес и независимый login сохраняются; новый адрес допускает только вход с существующим паролем, но не получение reset. Подтверждение — явный POST с секретом, не переход GET. Завершённая смена login или подтверждение email отзывают старые browser sessions, reset/recovery links, личные PAT/MCP-гранты и неиспользованные consent codes. Запрос нового email и его отмена сами по себе доступ не отзывают.
После неизвестного ответа сначала GET статуса с исходным ключом/видом операции, затем допустим только точный повтор body/key. Повтор не отправляет письмо заново. Для нового письма требуется явная замена запроса: старый секрет становится недействителен. Provider accepted не означает доставку; unknown/partial/not_started требуют честного сообщения оператору. Реальный mailbox check остаётся отдельным этапом.

## FEAT-058 U1: защита идентификаторов (candidate)

При подключённой БД создание/приглашение/SQL-запись сотрудника не может занять чужой login, email или pending email в том же tenant. Старые значения не переписываются; одинаковое значение одного пользователя допустимо, другой tenant независим. Существующая кнопка admin reset не меняется. U1 не добавляет форму смены email и не отправляет писем; интерфейс/подтверждение появятся в U2/U3 после независимой приёмки границы данных. Перед выпуском обязателен read-only collision preflight, без автоматического объединения пользователей.

## FEAT-131 U2: потребители участников сделки (candidate)

Ценовые расчёты используют pricingParty через существующий pricing service; ручная override-цена и уже закреплённая awarded basis сохраняются. Preview/confirm отправки и новые render snapshots берут quoteRecipient конкретной редакции; в новых стандартных КП и заказах печатаются шесть подписанных ролей RU/EN/HE. Сохранённые PDF не перегенерируются. BuyerPayer остаётся компанией заказа/дебитором; default назначения исходящей отгрузки — shipTo.name, не придуманный почтовый адрес.

Portal видит только выпущенную редакцию с точным ID получателя. Старый получатель сохраняет readonly доступ к собственной редакции и её PDF, без чужих revisions/связанных вложений/действий. Новые accept/decline/discussion для role-aware КП передают revision { revisionId, revisionNo, revisionSnapshotHash }; сервер повторно сверяет её и получателя внутри записи. Idempotency-Key привязан к этому payload. Dealer/endCustomer/shipTo/pricingParty сами по себе не дают доступ. Legacy требует точного companyId и сохранённой выпущенной редакции: имя компании не доказательство. Quotation metadata через заказ без точной связи с редакцией скрыты; доступ к КП идёт через quotation source. UI/MCP отправка нового proof — следующий U3, runtime доказательства U2 у независимого reviewer.

После выпуска редакции repricing, rows/VAT/role edits не возвращают её в draft: создаётся новая revision. Сохранение повторно проверяет persisted release evidence и JSON CAS, поэтому задержанная запись не переписывает уже отправленную редакцию. Portal acceptance также для legacy передаёт серверный revisionId/no/hash и сверяет его под quotation lock; internal legacy conversion не получает нового требования. Налоговый алгоритм и сохранённая VAT basis не изменены; pricingParty не означает новую налоговую политику, shipTo.name не является адресной книгой. Финансовые и provider-linked файлы без подтверждённого artifact по-прежнему имеют честное unavailable состояние.
## FEAT-131: участники дилерской сделки — U1 candidate

Backend добавляет PATCH `/rfqs/:id/participants` (expectedVersion) и `/quotations/:id/participants` (revisionId/revisionNo/baseSnapshotHash), оба с Idempotency-Key и текущими module/companies.read permissions. Payload participants: scheme + dealer/endCustomer/quoteRecipient/buyerPayer/shipTo/pricingParty — UUID компаний организации; имена определяет сервер. Старые записи с null snapshot не получают придуманных ролей.

Изменение отправленного КП выполняется через новую draft revision. Принятие role-aware КП требует revisionId/revisionNo/revisionSnapshotHash; конверсия `/sales-orders/from-quotation/:id` требует тот же triple и создаёт заказ из принятого снимка, включая покупателя/плательщика и цены. Более поздний черновик не подменяет принятые условия. Подтверждённые заказы автоматически не меняются.

U1 не является готовым пользовательским выпуском: pricing/delivery/portal ACL consumers и UI/MCP интегрируются U2/U3 после независимой проверки. Реальные документы и компании не менялись.
<!-- SYNC: This file is the primary source for the RAG knowledge base. Keep it updated when workflows change. -->

2026-10-16 — BUG-161 legacy recovery candidate: список privacy jobs отделяет сбой/отказ от успешного пустого результата. Legacy Execute и смена статуса предложения сохраняют маркер tenant/actor/resource перед запросом; при потере ответа управление больше не зависает, но повтор изменения закрыт и после reload. «Проверить текущий статус» выполняет только GET. Даже совпадающий статус не доказывает результат исходного запроса и не снимает unknown. Подтверждённый ответ исходного POST снимает маркер; иначе требуется явная административная сверка, встроенной кнопки обхода нет. Два BFF POST выполняются ровно одной попыткой с ограничением времени, без глобального изменения транспорта. Независимая проверка и выпуск ожидаются.

2026-10-16 — BUG-164 candidate: procurement workspace переводит сравнения, статусы запросов/предложений/заказов и кнопки проверки на RU/EN/HE; даты используют выбранную локаль. Privacy job shell переводит заголовки, статусы, области, даты и подтверждение выполнения; существующая область email_logs теперь подписана. Идентификаторы и email сохраняются без перевода/смены регистра и изолируются для RTL. Business transitions, execute/recovery и API не менялись. Независимые проверки и выпуск ожидаются.

2026-10-15 — BUG-161 (candidate, independent verification pending): AR, RFQ conversion, shipment delays и open obligations больше не заменяют сбой чтения пустым отчётом или нулевыми показателями. 403 показан как отсутствие доступа, 5xx/network/неожиданный 404 — недоступность данных; повтор читает тот же отчёт с сохранением фильтров, print/export доступны только после успешной загрузки. В карточке Direct Trade сбой проверки прав оставляет запись и документы доступными для чтения, но блокирует изменение сделки и загрузку/удаление вложений до успешного повтора. Успешная загрузка без прав записи сохраняет прежнюю модель доступа. Новые состояния доступны на RU/EN/HE; реальные данные не менялись.
<!-- Format: H2 = workflow, H3 = step group. Each section is one retrieval chunk. -->

# Toplegen — Workflow Guide

## Agent product creation and confirmed current stock

The tenant MCP inventory tools support an explicit current physical count. Start with `inventory_capabilities`: unsupported mode differs from missing permission or an absent tool on an older installation. Search `list_products`/`resolve_product`; if a product is missing, use `prepare_inventory_action` with `kind=product.create`, confirmed code/name/unit/active flag and one retained UUID. Preparation does not create the Product. The operator accepts the preview; `confirm_inventory_action` supplies its exact action ID/hash and explicit confirmation. Recover the canonical Product ID from the receipt.

Read `list_inventory_balances` and prepare `kind=inventory.current_balance`, `mode=current_balance`, source reference, observation date and final quantities. For an untracked product, explicitly acknowledge that the quantity covers the whole product, not only one lot. Supply tracked serial/batch identity when required. Declare issued/excluded products and any kit composition. A partly dismantled kit cannot be counted as both a complete kit and its components; unknown composition blocks the action. Already-issued units are not added back.

Preview shows current quantity, counted quantity and correction. Confirmation uses native stock-count rules and preserves reservation/tracking constraints. All lines and receipt commit together; unchanged counts produce no extra movement. Catalog/stock changes require a new preview. Observation dates older than relevant movements or in the future are refused; movements are effective when confirmed. This workflow does not reconstruct historical purchases/issues or create finance, PO, SO or Direct Trade records.

Product write requires products.read/write; stock write requires products.read and inventory.read/write. The external AI client acts through a human-linked tenant OAuth grant or human developer PAT with current human permissions. Internal persisted AI principals remain rejected by external bearer authentication; portal connections receive no tools. After an uncertain response, preserve the UUID/payload and read `get_inventory_action`; never automatically POST again. The original actor can recover a retained committed receipt after restart with current read permission. New tool requests bound reads to15seconds and writes to30seconds, including response-body waits. Preparation expiry does not remove a committed receipt.

## Follow links in an assistant answer

Documentation answers link to application paths or absolute HTTP/HTTPS pages. Unsupported schemes, protocol-relative addresses and destinations containing control characters or backslashes remain readable text. A local-looking suffix inside an unsupported address does not become a separate link. Ordinary Unicode labels, queries, fragments and safe application links keep their behavior in Russian, English and Hebrew.

## Recover access after repeated failed logins

If repeated attempts have temporarily locked your account, request a password-reset email and open its link in the same browser you will use to sign in. Set a new password, then use the ordinary login form on that same site. Resetting the password does not sign you in. The browser keeps a private recovery allowance for five minutes; it permits one credential attempt despite the account lock.

Enter the new password carefully: a submitted credential attempt uses this allowance even if the password is wrong. Other outstanding reset links become invalid after a successful reset. Requesting another email alone does not invalidate earlier links.

The separate limit for attempts from your client address still applies. If login is temporarily rate-limited before credentials are checked, wait for that limit to expire and retry within the five-minute recovery period. This response keeps the existing allowance without extending its expiry. If the allowance expires or an attempt has an uncertain outcome, request a fresh reset email. Staff and portal accounts have separate recovery flows.

## Retry portal authentication after too many attempts

Portal login and invitation activation allow five attempts per minute from the same client address. Password-reset requests and password-reset submissions each allow three. These are separate limits: exhausting password-reset requests does not consume the login or invitation allowance. Invalid credentials or tokens count as attempts. After a rate-limit response, wait for its retry interval before submitting again; changing an email or invitation token does not renew the allowance.

## Navigate long menus and pages

The application header stays visible. The sidebar and page content scroll independently within the browser height, including on small screens. A long navigation menu does not add blank space beneath dashboard cards.

Select a sidebar group heading or focus it and press Enter or Space to show or hide its links. The browser remembers each group's state. Following a link, opening a detail page, reloading, or moving through browser history opens the current group and highlights the closest matching link. Other groups keep their state. In the compact rail the group icons provide the same controls.

A compact row directly below the header displays the current section name while the page content scrolls. Detail pages inherit the section name (for example, an RFQ detail shows the RFQ section); the document number remains in the page heading. The row uses the same route labels as the sidebar and follows the selected language, including right-to-left Hebrew.

## Find or create a support ticket

Open **Support** to review your tickets. The list shows ticket number, subject, translated status and priority, unread-message count, and the last update date in the selected language (Russian, English, or Hebrew). Search the list before opening another ticket. If there are no tickets, check the linked manual first; if a filter yields no results, clear or change the filter. **New ticket** opens a form for subject, category, priority, and description. Unknown future server status codes are shown as an unknown state rather than raw internal identifiers.

## Create a claim with the correct company and currency

Choose an existing company and a responsible employee. When entering a claim amount, explicitly select its currency; there is no hidden USD default. Company selection sends its identity with the claim. A failed database save does not add a phantom row to the claim list. Concurrent creates are serialized per tenant so each committed claim receives its own number.

The claims list shows translated claim status, type and cause, with due dates in the selected Russian, English or Hebrew locale. An unrecognized future code is shown as unknown rather than exposed as a raw internal enum.

## Read portfolio freshness

The unshipped portfolio is read from PostgreSQL for each management-picture request. Its freshness describes that read, not the last time someone edited an order. An unchanged older order does not make a freshly loaded portfolio stale. Missing margin metadata remains a separate limitation on the affected order.

## Find a company with German characters

Company lookup accepts German transliterations: for example, Haldor finds Haldor. Select the existing company instead of creating another record. This normalization affects search only; stored names and company identities stay unchanged. Search also includes company notes, so an alternate spelling recorded in notes finds the existing card. Assignment, tenant, role and test-fixture visibility filters still apply.

## Enrich an existing company

Use the existing company card and save the fields that changed. A notes-only or display-name-only API update preserves omitted names, roles, active status, commercial defaults, contacts, bank accounts and addresses. Blank notes clear them; explicit false deactivates the company; null clears the existing nullable credit/payment/incoterm fields. A failed save leaves the stored card and visible card unchanged. Concurrent API saves to the same company preserve each committed partial edit.

A user needs companies.write to save and companies.read to open the card. Assigned sales managers and technologists can only open or edit their assigned companies. Detail and save responses show sales, procurement and balances only when the user has each corresponding read permission. Removing the customer role suspends active/invited customer portal memberships when the company update commits.

Files in a company's Activity tab follow the same company visibility. Reading the list or downloading a file requires companies.read; uploading or deleting requires companies.write. A manager can use these actions for an assigned company. A URL containing another company, activity or file does not grant access.

For a public API retry, keep the same Idempotency-Key and exact request body. A completed replay returns its historical saved card with the current user's permitted aggregates; it does not replace a later edit or establish current company assignment.

## Update or deactivate a product

Use authenticated `PATCH /products/:id` with the canonical fields that changed. Sending `{ "isActive": false }` deactivates the existing product; read `GET /products/:id/workspace` to confirm the saved state. The active catalog filter excludes an inactive product. Saving requires `products.write`; reading requires `products.read`.

Omitted fields retain their values, including tracking settings, identifiers, supplier links, packaging, prices, availability and procurement context. Name-only edits preserve active status and other metadata. A full canonical edit remains supported. A supplied name or base UOM must be nonblank; optional text can be cleared with an empty string, and `description: null` clears the description. Boolean fields accept only `true` or `false`. An empty or unknown-only update returns the unchanged workspace without a write or update audit.

The product update and its success audit commit together. A failed save leaves the stored product and cached reads unchanged. Concurrent partial edits of different fields preserve both edits. Deactivation can proceed while stock is held, but changing serial or batch tracking remains blocked until the product holds no stock.

## Finish or discard an RFQ intake draft

After the RFQ and all selected attachments finish saving, the intake dialog closes and clears its browser draft. Opening New RFQ starts a new submission. If the request or an attachment fails, keep the draft and retry: the same submission identity prevents a second RFQ. Discard draft clears the restored data; reopening an email intake fetches a fresh preview of its source thread.

To open a saved RFQ attachment, use the detail page's **Activity** tab and select the filename. Downloads preserve the uploaded file's bytes, including XLSX and other Office documents. If an upload response is lost after saving, retry from the retained intake draft: it uses the existing RFQ and attachment identity. Selecting the file again may be necessary after a browser reload.

Document previews keep their HTML sandbox and content-type protection through the application. PDF and Office downloads retain their original bytes and filenames. SVG remains available as an image or download; these delivery rules do not sanitize uploaded content.

For ordinary record attachments, company activity files, Wiki documents and customer PO application, the filename must end in an allowed extension and its declared file type must be compatible with that extension. The uploaded bytes must also match that format and size: renaming an executable, HTML or another format does not make it a PDF or image. Corrupt image data and truncated or excessive Office containers are refused before saving. A client that supplies no type or the generic binary type can still upload a valid allowed format. Office/PDF/text formats remain available, including supported legacy and encrypted Office attachments; image formats are available where the upload policy permits them. Original bytes, filenames and declared types are retained. Admission does not scan for malware or sanitize PDF/SVG. Supplier-response evidence has its separate stricter content checks.

Registering ordinary attachment metadata requires a supported record type, its UUID, a nonblank filename and an integer size from 1 byte to 25 MiB. Numeric strings and malformed types are rejected before storage or quota changes. An omitted type uses the existing generic binary default; omitted category uses **Other**. The server assigns ownership and storage fields. Registration requires the record's existing write permission and visibility; supplier-response and sales-intake evidence use their dedicated workflows.

Portal RFQ files use the same filename/type admission at the storage service. A portal membership may upload only for its current customer company's RFQ when order placement is allowed. Calling the service or retrying a keyed upload does not bypass the file policy or current company membership; invalid metadata is rejected before a stored operation or file is created.

Wiki uploads and metadata registration validate their filename, integer size (up to 50 MiB), locale and relative path before reserving storage. Safe locale aliases still normalize to the existing collection. Replacing a document keeps the previous row, download and quota until the new document commits; a failed replacement removes its new owned file and reservation. Deleting a locale requires an explicit nonblank valid locale and affects only that organization's collection.

## Correct a quotation line price

For a draft quotation revision, open the Internal tab and choose **Override price** on the existing line. Enter a positive price (up to two decimal places, in the quotation currency) and a reason, then Apply. The server saves the price and reason and recalculates totals, margins and approval requirements. Recalculate pricing preserves explicit overrides. Supplier-award pricing snapshots remain locked; sent or approved revisions require a new draft revision.

A stale revision error requires reloading the quotation. A lost response or server error keeps the entered values and allows retry with the same operation identity. Edit lines and XLSX import still handle row composition; XLSX appends rows and does not replace existing line prices.

> Structured around real tasks, not system modules.  
> Updated: 2026-07-15
> See also: [MANUAL.ru.md](MANUAL.ru.md) | [MANUAL.en.md](MANUAL.en.md) | [MANUAL.he.md](MANUAL.he.md) | [UAT_REFERENCE_INSTALLATION.ru.md](UAT_REFERENCE_INSTALLATION.ru.md)

---

## How to initialize a company installation

**When**: An operator prepares a new managed or self-hosted Toplegen runtime.

**Full path**: configure runtime → start API → sign in as bootstrap administrator → `/app` selects first-run setup or the dashboard

### Step 1 — Configure the runtime

Copy `.env.example`, keep `DEPLOYMENT_PROFILE=single_company`, and set:

- `SINGLE_COMPANY_TENANT_NAME` and `SINGLE_COMPANY_TENANT_SLUG`;
- country, locale, and currency values for the organization;
- `DATABASE_URL` with `DATABASE_AUTO_CONNECT=true`;
- strong session/integration secrets and `AUTH_BOOTSTRAP_*` credentials;
- `RESEND_API_KEY` and a verified, non-placeholder `EMAIL_FROM` sender for employee invitations and password recovery; reserved example/test domains are rejected.

Public `/register`, `/registration/apply`, `/internal`, and subscription/trial pages are unavailable in this profile. Employees are invited later by the company administrator.

For an existing database, back it up and inventory all `tenants` rows first. A database with more than one tenant is refused until non-selected organizations have been exported and removed. Set the optional `SINGLE_COMPANY_TENANT_ID` to require both UUID and slug to match.

### Step 2 — Start and sign in

On a clean database, startup creates exactly one active `self_hosted` organization and the first administrator. On an existing one-tenant database, startup verifies the configured selector and refuses any mismatch. It never chooses by creation date or record order.

Open `/login` and use `AUTH_BOOTSTRAP_LOGIN` / `AUTH_BOOTSTRAP_PASSWORD`.

For the reference Delta installation, a user may start at `https://toplegen.com` and choose **Sign In**; the public landing sends employee users to `https://northwind.toplegen.com/login`. **Customer Portal** remains a separate external-client entry at `https://portal.toplegen.com/portal/login` and must never replace the employee sign-in destination.

The employee login uses the Toplegen brand shell and a single credential form in RU/EN/HE, including RTL in Hebrew. The redesigned shell does not change the sign-in destination, `returnTo` validation, registration availability, or password-reset behavior. A self-hosted installation's public domain and registration policy remain installation-owned; this screen is not a public trial sign-up.

The active invitation, forgotten-password, reset-password, and error pages use the same Toplegen identity and theme-aware controls. A password-reset link remains a one-time credential flow; visual branding does not change its validity, delivery guarantee, or authorization. The supported single-company profile does not offer public registration; an installation administrator creates employee invitations.

Authentication source limits use the visitor address verified by the installation ingress, including requests forwarded by the web server. A missing or invalid ingress assertion blocks sensitive authentication requests before account changes; it does not clear identifier lockout or create a session. The BUG-167 rollout and live validation state are recorded separately in `tasks/verification/2026-10-04-bug167-login-abuse-planning.md`.

Inside the employee workspace, the expanded side navigation keeps long localized labels inside its column and truncates them before a notification badge. The full label remains available on hover; the badge must never overlap the page content.

If an employee forgets the password, open `/forgot-password`, enter the account email, and complete the security check when enabled. Submission remains unavailable while CAPTCHA configuration is loading or an enabled check is incomplete or failed. Configuration loading has an eight-second deadline, including response-body loading. If configuration, the Cloudflare script, or the challenge fails, the page shows **Retry security check** and retains the entered email. Persistent failures may require disabling a VPN/ad blocker or changing networks. A web-to-API/network failure remains a visible retryable error and never becomes the success screen; complete a fresh security check before retrying when CAPTCHA is enabled. An expired check also requires a fresh challenge.

The accepted request returns the same generic confirmation for known and unknown addresses so the page does not reveal whether an account exists. This acknowledgement does not confirm that a message was sent or received. Token creation and provider delivery run outside that public response path; the Resend call has a bounded timeout and logs provider acceptance only after `2xx`. Provider acceptance and an actual recipient receiving the email are separate outcomes. Delivery may take a few minutes; check spam before retrying.

The installation operator must treat missing configuration, persistence errors, provider rejection, timeout, and network failure as operational failures. Diagnostics use controlled failure descriptions and provider status without printing raw provider responses or exception text, credentials, reset tokens, reset links, or message HTML. Deployment validation requires the Resend key and a valid non-placeholder sender but does not verify ownership of that sender in Resend; confirm the sender with the provider and check provider delivery events separately from recipient receipt.

Changing or resetting a password signs out existing browser sessions for employee, customer-portal and internal-staff accounts at their next authenticated request. Sign in again with the new password. A completed employee password reset, login change, confirmed email change, or deactivation also permanently revokes that person's personal API tokens, MCP grants, and unused connection codes. Reactivation never restores those credentials. After completion, sign in again; if the account is disabled, first wait for reactivation. Then reconnect AI clients and issue new developer tokens as needed. Service-account tokens and portal credentials follow their own access rules. Administrators cannot yet list or individually revoke other people's personal tokens.

MCP consent can be submitted only from a human browser session. PAT/MCP credentials cannot approve a new connection.

The consent screen identifies the receiver by its host and port and labels local loopback receivers as apps on this computer. An **Unverified** badge means the app chose its own name; it does not establish the app's identity. Approve only a connection you initiated and a receiver you recognise. Missing or inconsistent receiver details prevent approval; return to the AI client and start again. The consent page cannot be framed by another site.

New passwords for employee, customer-portal, and internal-staff accounts must contain at least 15 Unicode characters and at most 72 UTF-8 bytes. Spaces are allowed and the password is used exactly as entered; no uppercase, digit, or symbol recipe is required. Registration, invitations, password resets/changes, and first-installation bootstrap enforce this on the server. Existing shorter passwords still work at sign-in until their owner changes or resets them; users accepting an already-established portal invitation with their existing password are not silently forced through a new-password rule. Employee and portal password forms explain the rule before submission; the older internal-staff forms still need matching hints (BUG-167).

Employee, customer-portal and legacy internal-staff sign-in reject invalid credentials with their existing generic message. Eligible password refusals complete the normal bcrypt work budget even for older low-cost or malformed stored hashes. Successful bcrypt sign-in retains the original hash; the employee service retains its existing transparent upgrade for SHA passwords. Password spaces remain significant, and portal/internal sign-in preserves existing short legacy passwords without changing their stored hashes. Account lockouts remain in force; valid portal credentials still require supplier access within this installation before a session can be issued.

The legacy non-production cross-customer internal portal requires `INTERNAL_ADMIN_PASSWORD` before it seeds its first administrator. If the value is absent or violates the new-password policy, startup fails without creating an account. Supply the value through protected deployment configuration; the API never prints a generated or configured administrator password in logs. This internal portal is disabled in the supported single-company installation.

### Step 3 — Complete the onboarding wizard

The wizard at `/app/setup` opens for an organization whose setup is incomplete. A successful bootstrap login performs one full navigation through `/app`, so the server can select setup or the dashboard from the persisted session and organization state. The wizard stores its current step in the URL. Users and Integrations open in the same tab as bounded setup tasks: the normal side navigation is hidden, a **Setup in progress** banner stays visible, and **Return to setup** returns to the exact unfinished step. Integration configuration pages linked from the Integrations task use the same setup shell. Dashboard and unrelated `/app/*` routes still return to `/app/setup` until step 4 marks onboarding complete.

**Step 1 — Company settings**: confirm or update company name, country, and active currencies.

**Step 2 — Invite your team**: open `/app/settings/users` to add users, then use **Return to setup**; or continue and do it later.

**Step 3 — Integrations**: open `/app/settings/integrations`, configure the required connector, then use **Return to setup**; or skip this step until the required connectors are known.

**Step 4 — Done**: mark setup complete and open the dashboard. The wizard no longer appears.

### Company logo and document stamp

Use `/app/settings/company` to select a company logo and `/app/settings/document-branding` to select a document stamp. The existing pickers offer PNG/SVG/WebP for the company logo and PNG/JPEG for the stamp; the browser normally converts the chosen image before saving it.

When saving newly supplied branding through the settings API, supported values are absolute HTTP(S) image URLs, single-slash local paths, and canonical base64 image data URLs. Raster data URLs must contain decodable PNG, JPEG, WebP or GIF bytes matching their declared type, with at most 20 million pixels in the decoded image. An invalid logo or stamp rejects the whole settings request before any of its fields are saved; retain the previous settings and correct the image. Omitted branding stays unchanged, `null` removes a stored image, and an empty string retains its existing distinct behavior.

SVG data remains supported for the existing passive image views. This does not promise SVG sanitization, inspection of remote URL content or additional animation frames, or rewriting of previously saved branding. HTTP JSON requests retain their existing 512KB limit; the separate settings-service value cap is 1,433,600 characters.

### Step 4 — Verify integrations

Go to `/app/settings/integrations` to check the status of Gmail, Telegram, and QuickBooks connections. Configure what is needed for your workflow.

### Runtime lifecycle

The organization runs with `status=active` and `plan=self_hosted`. Trial expiry, HTTP 402 subscription blocking, cross-customer administration, and automated tenant deletion are disabled. Backup, restore, upgrade, and rollback are installation-operator responsibilities documented by the deployment runbook.

The supported lifecycle is `validate config → verified backup when upgrading → guarded migrations → activate versioned API/web images → readiness/login smoke`. A failed health check restores the previous application images. Database restore is always performed into a new database and a new empty uploads volume. See [DEPLOYMENT_SELF_HOSTED.ru.md](DEPLOYMENT_SELF_HOSTED.ru.md).

---

## How long a signed-in session lasts

A browser session is valid for eight hours from sign-in, and **working inside `/app` extends it**: once less than half that window remains, the next navigation renews the session silently, with no password prompt. A normal working day therefore never stops for a forced login.

Renewal is bounded and is not a way around revocation:

- It stops at an **absolute deadline twelve hours after the original sign-in**, not twelve hours after the last renewal. Past that, a real login is required. The last renewal before the deadline is deliberately shorter than a full eight hours so no token outlives it.
- Every renewal re-verifies the token and revalidates the account against the database. A deactivated or deleted user, a changed password, or any change that advances the authorization epoch (role change, role-permission change) ends the session at the next request — renewing cannot outlive it.
- The session id is preserved across renewals, because in-flight flows are bound to it; the email OAuth connect compares the hashed session id and would break under a new one.

Before this, the eight-hour window was measured from sign-in and nothing anywhere re-issued the token or the cookie, so signing in at 08:00 forced a new password at 16:00 in the middle of work (BUG-207).

## How to roll out a workflow by role

**When**: Deterministic engineering gates are green and an organization is ready to make one workflow authoritative in daily operations.

Use the role cards and evidence forms in [UAT_REFERENCE_INSTALLATION.ru.md](UAT_REFERENCE_INSTALLATION.ru.md). Human acceptance is deliberately the final gate: do not ask employees to work around known test, permission, restore, browser, provider, or documentation failures.

For every wave, keep the same sequence:

1. Freeze the release artifact, disposable fixtures, permissions, expected result, baseline window, stop conditions, and rollback owner.
2. Run focused/API/web/MCP checks, production-like browser dogfood, denied-action, stale-data, retry, provider-outage, and rollback scenarios.
3. Correct every blocking defect and rerun the exact failing scenario plus adjacent regression coverage.
4. Let the named employee complete the normal and exception scenario without GM explanation or an undocumented workaround. Record only role, build, timestamps, result, intervention reason, and safe evidence references.
5. Enable only that workflow in production, observe the frozen measurement window, compare intervention causes with baseline, and either keep the wave enabled or execute the recorded rollback.

The Delta sequence is sales/RFQ and quotation → procurement → logistics and finance control → AI-assisted communication → GM management picture → bounded customer portal. A later wave does not excuse an incomplete earlier dependency. Failed human acceptance leaves the wave disabled; captured work and audit history must survive rollback.

---

## How to create and advance controlled work

**When**: A person, process, alert, or future AI executor identifies work that must have one accountable owner and an explicit next action.

**Full path**: My Work → create or activate task → execute / wait → resume → complete

### Step 1 — Establish responsibility

Open `/app/my-work` and create a task. Supply a title, current assignee, stable responsible role, concrete next action, process, and source. The responsible role owns the result even if the current executor later changes between human, AI, and hybrid.

Tasks created from entity panels retain their RFQ, quotation, order, shipment, company, or claim reference. A system alert links to an existing active task for that entity or creates one visible uncontrolled exception task; it does not become a second work item.

### Step 2 — Work from one register

The sidebar contains one **Tasks** entry backed by `/app/my-work`; `/app/my-tasks` remains only as a compatibility redirect. Use **My work** for assignments addressed to you. Users with `tasks.oversee` can use **All work**. Filter by process, responsible role/person, company, state, waiting party, due range, exception, stale state, or search text.

To finish routine work without opening every card, select controlled tasks in `open` or `in_progress` state on the current page and choose **Complete selected**. The confirmation applies the normal per-task transition and preserves each task's history. Waiting work and uncontrolled/legacy work cannot be selected: resume or activate those tasks individually first.

Overdue, stale, exception, and uncontrolled markers are explicit. The server reads the paginated register directly from tenant-scoped `Task` records; it does not rebuild synthetic work rows from alerts or domain caches.

When an email could not be classified because organization AI access was off, My Work shows the reason in the past tense. Repeated notices are grouped above the list. The notice describes the attempt that created the task. Current AI access and the last provider connection test are shown in Settings → AI.

A date-only deadline remains due throughout that calendar day and becomes overdue on the next UTC day. A linked alert may be acknowledged only by a user with `tasks.write` who is the task assignee, creator, current executor, or has `tasks.oversee`; acknowledgement cannot be used to clear another owner's exception.

### Step 3 — Record waiting and handoff correctly

Moving work to **Waiting** requires either a waiting party or an explicit waiting reason. Waiting work cannot move directly to **Done**: resume it to an active state first, record the result/next action, and then complete it.

Reassignment creates a handoff linked to the same task. Handoff acceptance and escalation, task changes, and linked alerts are visible in the task history. A handoff changes the current person/executor but does not silently change the accountable role.

### Step 4 — Activate legacy or alert-created work

Rows marked **Uncontrolled** are visible but cannot transition. Open the row and choose **Activate control**, then provide the responsible role, assignee, executor type, process, next action, and any waiting context. Activation is explicit and audit-visible; no automatic backfill guesses responsibility.

---

## How to capture phone, offline, or file-originated work

**When**: Work arrives outside a connected email, Telegram, portal, or MCP flow and must not remain in a notebook or chat.

**Full path**: Inbox → **Add manually** (`/app/inbox/manual`) → durable capture receipt → controlled Task → My Work

Inbox is the daily decision queue, not an intake-control dashboard. Its counters deliberately describe different sets: **Unread** means the current user has not opened the latest incoming message persisted in Toplegen; **Untriaged** means the thread still has no recorded outcome; **Action required** means an active Inbox task is assigned to, created by, or executed by the current user. Opening a thread changes only the personal unread state, never its triage outcome; any incoming message persisted later makes the thread unread again even when delayed provider sync carries an older provider timestamp. The read-tracking rollout marks retained pre-release threads read for existing active users, so installing the release never turns historical mail into a fresh unread queue and never opts pre-cutoff history into AI processing. Exact legacy `inbox-ai-classifier` failure tasks are repaired once from their durable Capture → Task → Inbox-thread relationship; unrelated tasks are untouched. My Work and task detail localize the system-generated classifier recovery title and next action to RU/EN/HE while preserving the original sender and subject as source context. Open a thread and choose a direct outcome: reply, create/link business work, open the linked task to record a wait, or **No action required**. The final choice requires confirmation, updates Toplegen only, and never deletes, archives, labels, or marks the provider message. Delivery failures and bounded automatic replies are classified deterministically without AI and do not create ordinary work. Every mail row, conversation header, and message shows the relevant **From** or **To** party; outgoing mail never appears as an unexplained message from the current employee. Long addresses and message content wrap inside the message card. Inbox does not invent a generic SLA: time targets appear only when an owning workflow has an authoritative deadline.

The Inbox badge in navigation is the **Untriaged** count, capped visually at `99+`; its accessible label retains the exact count. It is not the personal **Unread** count. Dashboard **What needs attention** and the default **My Work** scope both use active tasks involving the current user as assignee, creator, or executor. The dashboard shows the full personal queue total and only the first four preview rows; the preview badge and remaining count use that same full total rather than the fetched page size. Reports **Open work** uses the same active-task model with company-wide scope (`tasks.oversee`); **Exceptions** is a subset of that queue with an exception reason or open alert. Company, search, and waiting-party filters scope the reported work queue. Period filters apply to period-bound report sections, while the exception toggle narrows only the list and the overdue toggle belongs to the portfolio. These scopes are stated next to their counters in RU/EN/HE so the numbers can be reconciled without assuming that Inbox threads and Tasks are one population.

Clean, ready email attachments are listed directly under the exact message that carried them and download through the same mailbox grant as the message. Pending, quarantined, or failed files are not exposed as downloadable evidence.
New DOCX originals are accepted by Inbox after clean malware and bounded structure checks. Newly received binary `.doc` originals require canonical `application/msword`, the byte limit and CFB signature, then a clean scanner verdict and successful isolated Word conversion. Storage independently repeats conversion before reserving quota or writing files; original bytes are retained. Empty/image-only valid Word may be stored, without establishing complete coverage. Missing conversion or encrypted/corrupt/unsupported input refuses safely. Exact replay reuses ready storage; previously failed or quarantined originals retain their terminal result. Supplier-response supported formats remain unchanged. DOCX and binary Word item extraction require the existing explicit analysis action. Word native text supplies exact filename/quote evidence only when the whole quote is literal; image/note markers and separators are context, never evidence. Word coverage stays unknown, and empty/image-only/refused sources display incomplete results. Word refusal never starts external OCR; saved replay makes no new provider request. Admission alone does not establish extracted facts. A capture lease that expires during queued conversion cannot finalize stale storage.

1. Open `/app/inbox/manual` from **Inbox → Add manually**.
2. Select **Phone**, **Offline**, or **File**. Enter a stable submission ID. Reusing the same ID with the same payload is a safe retry and does not create a second task.
3. Record the source note as facts, then choose the current owner and stable responsible role. Set the next action and, when relevant, due date and waiting context.
4. Choose **Capture and place under control**. The system first reserves the durable capture and then links exactly one controlled task. If classification is ambiguous or processing fails, the Intake record remains visible with a distinct reason.
5. Work from `/app/my-work`. The task row links back to its capture trace; Intake is the source/evidence surface, not a second backlog.

Users with `inbox.read` see tenant-scoped captures available to their worker scope; capture mutations require `inbox.write`, while operations that create or activate a controlled Task additionally require `tasks.write`. Company baseline metrics and frozen baseline creation require `tasks.oversee`. Permission denial is shown separately from an empty or zero-valued metric.

### Baseline and evidence

Managers with `tasks.oversee` open **Reports → Intake control** (`/app/reports/intake-control`). **What came in** and **Processing quality** are kept there, away from the employee's daily Inbox. Historical cleanup is preview-first: the report freezes a watermark, exact eligible/protected counts, reasons, and samples for 15 minutes. Apply runs in bounded resumable pages, rechecks every dependency through the same single-item outcome service, and changes Toplegen only. Never apply a production cleanup until the owner accepts the preview. Every metric shows its availability (`available`, `partial`, or `unavailable`), window, denominator, sample size, and evidence capture IDs. See [CAPTURE_BASELINE.ru.md](CAPTURE_BASELINE.ru.md).

---

## How to connect an external AI client or developer script

**When**: A tenant user or portal user wants a script, automation, or external AI agent to work with Toplegen as that user.

**Full path for AI**: Settings → AI & API → either copy the ready-made instruction into the AI chat or select OpenClaw, Claude, ChatGPT, or Other → let the AI identify its client and guide the exact setup, or follow the on-screen client steps → sign in to Toplegen yourself → approve access → verify the client appears under Connected AI clients

The copied instruction includes the installation-specific MCP URL and explicitly prevents sharing passwords, one-time codes, cookies, or tokens with the AI. The AI may configure its own integration surface when the client allows it; otherwise it must guide the employee one exact step at a time and report a concrete plan, role, version, or protocol limitation instead of inventing menu paths.

### Step 1 — Connect a tenant AI client

The AI & API page provides separate, current paths for OpenClaw Control UI, Claude Connectors, ChatGPT Apps, and generic OAuth-capable remote-MCP clients. It shows `https://api.toplegen.com/mcp`, the exact client navigation, availability limitations, and the observable completion condition. The client discovers Toplegen OAuth, opens `/oauth/authorize`, and asks the user to sign in and approve access. No repository checkout, local command, or copied token is part of the ordinary employee flow.

The expected response to an unauthenticated MCP request is `401` with a `WWW-Authenticate` discovery challenge; the client must follow it and open Toplegen sign-in. If it stops at `401` and asks the user to paste a Bearer token, that client mode is not remote-MCP OAuth compatible. Do not work around it with a developer PAT; use an OAuth-capable MCP mode or client.

After the initial consent, access and refresh tokens remain stable for that connection. Refresh extends the one-hour access lease without invalidating the token an MCP client may still be using; refresh access itself lasts 90 days and disconnect revokes the grant immediately. A healthy client therefore refreshes silently and does not ask the employee to repeat consent after a fixed number of tool calls.

The connection runs as the approving user and reuses their current roles and permissions. Active connections are listed under `/app/settings/api-tokens` (**AI & API**) and can be disconnected there immediately.

### Service account for a permanent external agent

An administrator opens **Settings → Service accounts** (`/app/settings/service-accounts`), creates an account with a login and a name, issues a token, copies it once and stores it in the agent's secret store. The account has no password and cannot sign in. It reads companies, products, RFQs, quotations and orders, and purchase orders and shipments without prices or suppliers, and creates tasks and drafts. It cannot read documents, confirm an order, ship, pay, approve or send. **Disable** stops all its tokens at once; **Rotate** replaces one token. The same page shows when each token was last used and when it expires.

### Step 2 — Use a PAT only for a developer script or portal client

Tenant developers can expand **Developer access** in `/app/settings/api-tokens`. Portal users use the **API tokens** block in `/portal/settings`. Enter a clear token name and expiry, then create and store the raw token in the integration secret manager. Toplegen stores only a hash. Tenant PATs start with `tpl_pat_`; portal PATs start with `tpl_portal_pat_`.

Portal MCP remains the bounded local/self-managed mode:

```bash
TOPLEGEN_BASE_URL=https://portal.toplegen.com
TOPLEGEN_AUTH_MODE=portal
TOPLEGEN_PORTAL_TOKEN=tpl_portal_pat_...
```

Tenant remote MCP exposes Inbox parity (`inbox_list`, `inbox_get`, `inbox_set_outcome`), CRM reads plus confirmed `create_company` and patch-safe `update_company`, RFQ tools, controlled work (`list_my_tasks`, `get_task`, `update_task`), confirmed quotation creation from awarded supplier pricing or exact customer prices, exact-revision quotation approval, sales-order/purchase-order/shipment status, balances, and management dashboard reads. `inbox_set_outcome` requires explicit confirmation, the current thread version, `inbox.write`, and an idempotency key; protected work is refused and the source mailbox is untouched. Company mutations first resolve possible duplicates, require `confirmed=true`, `companies.write`, and `Idempotency-Key`; update changes only supplied fields. Portal mode exposes scoped customer reads plus `portal_create_rfq`, `portal_list_quotations`, `portal_get_quotation`, `portal_accept_quotation`, `portal_decline_quotation`, and `portal_discuss_quotation`.

### Step 3 — Call the REST API directly when needed

Send requests to the public API with:

```bash
Authorization: Bearer tpl_pat_...
```

Portal API requests use:

```bash
Authorization: Bearer tpl_portal_pat_...
```

The request runs as the token owner. Current roles, permissions, and membership state are checked on every request, so role or portal-access changes take effect without issuing a new token. If the user is inactive, the portal membership is inactive, the token is revoked, or the token is expired, the API returns `401`.

Stable tenant-user read endpoints use `/api/v1`:

- `GET /api/v1/companies?q=...`
- `GET /api/v1/products?q=...`
- `GET /api/v1/rfqs?status=open`
- `GET /api/v1/tasks?includeCompleted=false`
- `GET /api/v1/quotations`, `/sales-orders`, `/purchase-orders`, `/shipments`
- `GET /api/v1/procurement/demand-groups/{demandGroupId}/eligible-suppliers` for authoritative outstanding sales-order demand and eligible suppliers
- `GET /api/v1/balances`, `/management/dashboard`

Detail reads use `/api/v1/{resource}/{id}` for companies, products, RFQs, tasks, quotations, sales orders, purchase orders, and shipments.

Portal-user read endpoints use `/portal/api/v1`: `me`, `orders`, `shipments`, `documents`, `balance`, `rfqs`, and `quotations`. Portal RFQ create is `POST /portal/api/v1/rfqs` and is allowed only when `canPlaceOrders` is enabled for that portal membership. Quotation decisions use `POST /portal/api/v1/quotations/{id}/accept`, `/decline`, or `/discuss`; each mutation requires `Idempotency-Key`.

OpenAPI discovery is available at `/api/v1/openapi.json`. Tenant remote MCP uses authorization code with PKCE S256 and `mcp:tools`. New clients use atomic `rotating_v2` with spent-token reuse revocation; old access tokens retain their original expiry. Existing clients keep immutable `legacy_stable_v1` and their original 90-day refresh expiry. This compatibility profile is not full OAuth 2.1 compliance. Serialize refresh; lost rotating refresh replies require reconnect. Effective access remains the approving user's current permissions. Direct REST scripts use PAT. Portal access is constrained to the portal membership.

### Step 4 — Handle structured feedback

API errors include `requestId` and a machine-readable `code`. AI agents should not guess from free text. They should branch on codes such as:

- `MISSING_PERMISSION` — user cannot perform the action.
- `COMPANY_NOT_FOUND`, `CONTACT_NOT_FOUND`, `PRODUCT_NOT_FOUND` — ask whether to create the missing entity.
- `AMBIGUOUS_MATCH` — show candidates and ask the user to choose.
- `VALIDATION_ERROR` or `CONFLICT` — ask the user to correct the request.

Regular REST endpoints execute allowed mutations directly. Confirm-first AI workflows must use the action contract when available: `prepare` returns the plan and ambiguities, the user confirms, then `confirm` performs the mutation.

Routine deterministic MCP mutations require stable IDs and `Idempotency-Key`: confirmed company create/update, task update, confirmed quotation creation, exact-revision approval request, approval, rejection, and sales-order demand inquiry creation. `create_company` and `update_company` require `confirmed=true`; update is a patch and preserves omitted company data. `confirm_quotation_from_awarded_rfq` requires a complete awarded supplier basis; `confirm_quotation` requires exact positive customer prices from source evidence. Both require `confirmed=true`, and neither estimates a missing price. Public task updates cannot set `executorType`, `executorId`, or `executorName`; MCP always acts as the connected human and cannot impersonate an autonomous AI employee. Quotation approval actions require the exact current revision references returned by the quotation workspace. For `create_sales_order_demand_inquiries`, the caller must create and persist an explicit `idempotencyKey` before the first call; the tool does not silently generate one, so an unknown-response retry can safely reuse the exact key.

For entity lookup before a mutation, call:

- `POST /api/v1/entities/resolve/company` with `name`, `email`, or `taxId`.
- `POST /api/v1/entities/resolve/contact` with `companyId` plus `name` or `email`.
- `POST /api/v1/entities/resolve/product` with `query`, `sku`, or `manufacturerPartNo`.

If the response is `ambiguous`, show the returned `candidates` to the user and retry with the chosen id/name. If the response is `not_found`, ask whether to create the missing entity before proceeding.

For RFQ creation by an AI agent:

1. Call `POST /api/v1/actions/rfqs/prepare`.
2. If it returns `needs_clarification`, show the `code` and `candidates`/`suggestedActions` to the user.
3. If it returns `needs_confirmation`, show the plan to the user.
4. After explicit approval, call `POST /api/v1/actions/rfqs/confirm` with `confirmed=true` and an `Idempotency-Key` header.

For RFQ confirm, Toplegen stores the idempotency result for 24 hours. Generate one UUID for each intentional submission and reuse it only for retries of that submission; identical RFQ content submitted later must receive a new UUID. A retry with the same key and same request returns the original result; reusing the same key for a different body/path returns a structured conflict.

For deterministic scripts that already know the company id, direct RFQ writes are available:

- `POST /api/v1/rfqs` with `requesterCompanyId`, `lines`, and an `Idempotency-Key` header.
- `PATCH /api/v1/rfqs/{id}` with an `Idempotency-Key` header.
- `PATCH /api/v1/rfqs/{id}/status` with an `Idempotency-Key` header.

Do not use direct REST create when the user only supplied a company name. Resolve the company first, or use the RFQ action prepare/confirm flow. If `POST /api/v1/rfqs` is called without `requesterCompanyId`, the API returns `COMPANY_ID_REQUIRED`; if the company is not visible to the token owner, it returns `COMPANY_NOT_FOUND`.

For portal RFQ creation, the company is implicit from the portal membership. Send `POST /portal/api/v1/rfqs` with `lines`, optional `desiredDate`, optional `notes`, and an `Idempotency-Key` header. The portal form preserves its draft and submission key across network failures/reloads, so retry resumes the same business submission instead of creating another RFQ. If `canPlaceOrders` is disabled, show the user that they need supplier-side approval before creating RFQs from the portal.

Detailed setup and troubleshooting for external AI agents lives in `docs/API_EXTERNAL_AI.en.md` and `docs/API_EXTERNAL_AI.ru.md`; both files are included in the help/RAG index.

### Step 5 — Disconnect, rotate, or revoke

Tenant users return to **Settings → AI & API** to disconnect an AI client or manage developer PATs; portal users return to `/portal/settings`. Revocation takes effect immediately without an API restart. Human PAT issuance/rotation and OAuth consent require an interactive user session.

### Administrator revocation of an employee credential

In **Settings → Users**, a current active human with `users.manage` selects another human employee in the same company and opens their credentials. The list contains safe PAT/MCP metadata, never a token, hash or refresh secret. Select one exact credential and confirm its revocation; this disconnects only that credential. The administrator and credential owner are recorded separately in the audit. Service accounts, AI identities and portal users do not use this control. For your own credentials, use **AI & API**; the administrator route refuses self-management.

Tenant MCP follows the same boundary: read `list_user_credentials` with the employee's `userId`, then explicitly confirm `revoke_user_credential` with that ID, the exact `credentialId`, `kind=personal-tokens|mcp-connections` and `confirmed:true`. The tool attempts one DELETE. If acknowledgement is uncertain, read the list before another intentional attempt; a repeated, missing or wrong-owner credential returns 404.

---

## How to process an incoming customer request (RFQ flow)

**When**: A customer sends a request for products — by email, Telegram, or phone.

**Full path**: Capture/Inbox → controlled Task → RFQ → Quotation → Sales Order

### Step 1 — Find the message in Inbox

Go to `/app/inbox`. New messages appear here automatically from connected Gmail and Telegram. For a request received by phone, open `/app/rfqs` and choose **New RFQ**; the reviewed intake creates its capture trace, controlled task, and RFQ as one retry-safe submission. Use general **Manual capture** for non-RFQ phone, offline, and file work.
Click the thread to open it. Read the customer's request.

The FEAT-066 item-extraction slice offers **Items in email** beside each incoming email message to users with `inbox.read` and `products.read`. Opening it reads a previously saved result; only pressing **Detect items** explicitly POSTs `/inbox/threads/{threadId}/messages/{messageId}/extraction` (also requires `inbox.write` and `ai.use`). The local API analyzes that exact message's body and verified native PDF-text/XLSX/CSV/TXT/DOCX attachments, with bounded source windows and literal evidence; historical mail is not processed automatically. Admitted scanned PDF and PNG/JPEG/WebP can supply OCR transcription, with unknown visual coverage and no invented coordinates. OCR uses serial bounded requests within the same attempt and can consume additional AI tokens. An unchanged completed source reuses its saved result. An initially unavailable AI provider returns `disabled` before byte preparation; if the route becomes unavailable after preparation/OCR, no structured request starts, and the response reports the owned failed generation with old results hidden. Results show product mentions and tenant-scoped exact catalog candidates for human review. The panel labels adopted OCR transcription and uncertainty beside source coverage and its exact quote, using the source identity; its cost note discloses additional paid AI requests. After an attempted structured call returns a classified transient timeout/connection,429 or5xx, fixed regex can recover explicitly labelled SKU/MPN from the same included windows. It adds no provider call, preserves literal evidence and leaves other facts null. Unknown clipping boundaries cannot authorize shortened identifiers. An outage with no safe candidate records zero items with actual source coverage. Auth, permission, content, invalid response, source/DB and lease failures retain their failure paths. Binary `.doc`, batch runs, automatic triggers, product changes, price updates and email sending remain later work. Release, live model quality and owner verification remain separate from deterministic local proof.

GET returns the current generation/source hash, explicit complete/partial/unknown coverage and verified item quotes with real page/sheet/cell locations when available. Pending, failed, quarantined, missing, unsupported, OCR-required and resource-limited sources cannot silently imply complete coverage. A proven complete empty input returns `no_text`; incomplete empty input records zero items with its actual coverage. The panel shows coverage and attachment counts before the items, then the actual source filename/body label and escaped literal quote. DOCX native coverage also contributes to the aggregate when readable text is included or empty: omitted drawings/deletions/fields are partial, and unhandled content is unknown. Only proven complete empty content is `no_text`. Native DOCX quotes have UTF-16 offsets without fabricated page/sheet/cell locations. Legacy saved results disclose unknown attachment coverage. Processing/failed refresh responses hide retained old items.

**Analyze current sources** requires `inbox.write`, `ai.use` and the server's refresh permission. It explicitly submits `{mode:"refresh_sources",expectedGeneration,expectedSourceHash}` from the displayed receipt and warns that AI analysis may consume tokens. Source schema remains 2; `email-native-v4-ocr-evidence-v1` changes identity, so older policy results require an explicit version-bound refresh. Existing GET/ordinary empty POST still replay saved legacy receipts without parsing or charging automatically. Initial detection and a failed-attempt retry retain the existing empty POST. A conflict or lost POST acknowledgement causes one GET of canonical state; another POST needs another human action. Busy state and request identity prevent duplicate clicks or a late response from replacing a reopened panel/different message. Read-only users can inspect saved coverage/evidence but cannot launch analysis. RU/EN/HE copy, RTL, keyboard focus and narrow layouts are verified locally. On narrow screens the selected conversation column scrolls so message evidence, outcome actions and the reply composer remain reachable. Local U3 proof does not establish deployment or live model quality.

Each explicit single-message attempt now owns a distinct five-minute lease. A failed attempt can be retried explicitly; an expired processing attempt can be reclaimed through the same POST API. Existing completed results are reused, and legacy processing jobs without a lease become eligible only when their original update is five minutes old. Only the current unexpired attempt can atomically publish the completed status, provider metadata and complete item set. An older success or failure returns `409 EMAIL_EXTRACTION_ATTEMPT_LOST` and cannot change the successor's result; use **Refresh** to read the saved canonical state. The existing panel does not itself POST stale processing jobs, so this safety change adds no new UI reclaim control. Provider errors remain sanitized `502 EMAIL_EXTRACTION_FAILED` only when the caller still owns the job. A storage error or lost completion acknowledgement can leave the caller uncertain: GET and an explicit later POST recover the durable snapshot without another provider call if completion committed. Expiry/reclaim can cause more than one provider invocation; this is a storage ownership guarantee, not exactly-once provider billing. Automatic/background and bulk activation remain deferred until their separate PostgreSQL, provider, browser and rollout gates pass.

### Extraction matching policy (API foundation)

`GET /settings/email-extraction` requires `settings.read` and returns the organization's versioned threshold/literal-list policy plus its current hash. `PATCH` requires `settings.manage` and the observed `expectedPolicyHash`, `confidenceThreshold` and full `falseSkuPatterns` replacement. Reload after409 instead of overwriting a concurrent edit. Missing policy defaults to0.80/empty; malformed stored policy is explicitly unavailable. Patterns are bounded case-insensitive literals, never regular expressions. The generic settings endpoint cannot change this reserved policy. Extraction consumption and the policy settings UI are locally verified in FEAT-066 U4/U5; public API/MCP access is locally verified in U6.

### Advisory candidate retrieval (API foundation)

The locally verified product matcher preserves exact code/MPN100 and identifier90 scores, duplicate ambiguity and saturated-scan uncertainty. Only complete exact absence permits bounded Unicode description/brand retrieval. Fuzzy confidence is separate from extracted fact confidence; a unique leading proposal must clear the tenant threshold and0.08 margin without truncation. Literal false-SKU patterns suppress matching while preserving original facts/evidence. Limits are40 mentions,100 rows/group,1000 rows/message,5 proposals and a shared3s budget including connection acquisition; actual SQL statement timeout is at most1s. Missing anchors, interruption and saturation remain explicit unknown/coverage outcomes. Projection excludes commercial fields.

Sender lookup uses admitted single-mailbox metadata, exact active contact/email-channel evidence before strict domain suffix, actual companies.read and canonical company visibility in DB predicates before LIMIT. Unicode/ASCII domain representations are recognized; malformed URL-like domains and ambiguous display forms are refused. Exact duplicate contacts/shared domains remain ambiguous; domain evidence never selects a contact. No permission means no CRM data or hidden counts. These matchers are wired into explicit extraction and saved-result responses in local U4; atomic publication, read-time reauthorization and explicit reranking are implemented. The advisory UI is locally verified in U5; public/MCP integration is locally verified in U6. Engineering receipt: tasks/verification/2026-10-11-feat066-candidates-u2.md.

### Optional canonical-candidate rerank adapter (API foundation)

The locally verified adapter can reorder only the admitted first five fuzzy candidates per mention; exact groups, all original IDs, deterministic suffixes and extracted facts/confidence remain unchanged. It sends only allowlisted mention and canonical catalog fields, capped at500 code points each and12,000 for the complete JSON payload, with at most40 mentions. Whole groups that do not fit remain unranked. Native SDK output is limited to1,000 tokens and20 seconds inside the caller deadline, with retries0 and no tools. Strict complete per-group ID/rank membership and completed output are required; optional failure keeps deterministic proposals and a sanitized reason.

Fresh configuration is followed by the required caller authority callback immediately before dispatch. Late configuration/authority after cancellation cannot dispatch. Callback and unknown database failures propagate. Usage and estimated cost are separate from extraction/OCR; unknown/partial usage or missing price remains null, while explicit zero remains zero. Extraction now registers and calls this adapter only for an explicitly requested new/refresh analysis. Local U4 supplies actual tenant/mailbox/generation/token/DB-clock checks after fresh configuration, explicit rerank parsing, atomic receipt persistence and actor-aware saved-result projection. Actual native SDK proof is synthetic loopback HTTP, not live entitlement, billing or model-quality evidence. Receipt: tasks/verification/2026-10-11-feat066-candidates-u3.md.

### Fenced advisory receipts and saved-result access

The same 180-second preparation deadline covers deterministic matching and optional reranking. Each fixed-three-second matcher is admitted only when its budget fits. Missing/malformed policy and deadline-limited matching are explicit unknown outcomes; unknown database failures propagate. Regex outage fallback never starts an optional rerank. Ordinary completed POST with rerank=true still reuses unchanged results and performs no paid/source/binary work. Only a deliberate refresh with observed generation/current source hash reprocesses the whole message, potentially charging extraction/OCR and one optional rerank.

Applied policy revision/hash/threshold/patterns hash, matcher version, captured sender SHA and separate rerank usage/nullable cost persist with items in the existing fenced transaction. Sender hash is captured immutably and checked under the final message lock; source/manifest/native/OCR/Word consumed-byte fences remain. A late losing success/failure cannot publish or fail the winner; post-CAS failure rolls back all added JSON/items. Original extraction token columns retain their original meaning; unknown rerank usage or acknowledgement never proves zero cost or exactly-once billing.

Every saved response checks current companies.read, active tenant/canonical visibility and only saved candidate/evidence kinds. Lost channel evidence cannot be replaced by an uncaptured contact, empty evidence removes the proposal, and domain evidence exposes no contact identity. No company permission/changed sender produces no CRM fields. Public sender projection always omits historical scan counts/saturation, using generic uncertainty where coverage is incomplete; full original evidence remains private in the receipt. Policy/matcher changes mark matching stale separately from source evidence. GET/reuse never rediscovers, rematches or calls a model. Server canRefreshMatching advertises only explicit refresh eligibility; The U5 UI exposes that explicit control. Engineering receipt: tasks/verification/2026-10-11-feat066-candidates-u4.md.




### Advisory candidate UI and tenant controls

The existing email analysis panel displays exact/fuzzy/ambiguous, unknown and suppressed product outcomes, bounded coverage and separate fact/matching confidence. Sender proposals retain current actor visibility; domain evidence never identifies a contact. Old snapshots without additive metadata remain readable. These proposals do not select, link or create business records.

Optional AI rerank is explicitly unchecked on open, refresh and submission. It can be requested only with a new analysis or eligible whole-message refresh, which may incur extraction/OCR and optional rerank cost. Ordinary completed reuse remains paid-free. Unknown rerank usage/cost is labelled unknown rather than zero. Matching staleness and changed sources are distinct. A conflict or lost acknowledgement recovers with canonical GET, never an automatic second POST; busy actions and stale panel responses are fenced.

Settings → AI exposes the separate email-extraction policy panel through typed GET/PATCH BFF routes. It needs settings.read to view and settings.manage to save, independently of provider-administration access. Threshold is finite0–1; up to50 literal patterns,160 Unicode code points each and8000 total, normalize under the shared backend contract and are never regex. A concurrent edit or uncertain write preserves the draft, disables saving and requires an explicit reload before another deliberate write. BFF writes enforce same-origin HTTPS/session/no-store and do not retry.

Local U5 proof covers RU/EN/HE at390/1440px, keyboard controls, escaped long identifiers, current credentials and default light/dark/dusk button contrast. Whole-shell BUG-237 and arbitrary custom tenant accents remain separate. Engineering receipt: tasks/verification/2026-10-11-feat066-candidates-u5.md.

### Advisory extraction through public HTTP and MCP

Tenant external agents use the same saved result, source/generation fences and current actor projection as Inbox. GET/POST `/api/v1/inbox/{threadId}/messages/{messageId}/extraction` require inbox.read+products.read for reads and inbox.write+ai.use+products.read for runs. Runs are limited to10 per600000ms. GET/PATCH `/api/v1/settings/email-extraction` reuse the typed policy with settings.read/settings.manage, observed policy hash and atomic audit/CAS. Portal credentials have no access.

MCP exposes `inbox_extraction_get`, `inbox_extraction_run`, `email_extraction_settings_get`, `email_extraction_settings_update` in tenant mode only. Both writes require confirmed:true. Optional rerank is never selected by default; whole-message refresh requires mode:refresh_sources, the observed expectedGeneration and expectedSourceHash. GET and completed unchanged reuse make no provider call. Sender data is projected using current companies.read and canonical visibility; old results without additive matching metadata remain readable. Unknown usage/cost remains unknown/null.

These writes have no Idempotency-Key replay guarantee. On409 or a lost/unknown acknowledgement, preserve intent and read the canonical GET; never blindly retry POST/PATCH or automatically refresh. MCP transport failures return WRITE_ACKNOWLEDGEMENT_UNKNOWN and a concrete recovery read. Policy patterns are literal bounded text, never regex. Suggestions create/select/link no business records. See docs/API_EXTERNAL_AI.ru.md, docs/API_EXTERNAL_AI.en.md and tasks/verification/2026-10-11-feat066-candidates-u6.md. Durable operator review and controlled native actions remain subsequent units.

### Durable manual review (internal API foundation)

Internal GET/POST `/inbox/threads/{threadId}/messages/{messageId}/extraction/review` keeps immutable extracted originals beside operator decisions. Reads require inbox.read and products.read; explicit manual writes also require inbox.write, without ai.use. Current mailbox/role permissions and company visibility are checked again; product-only edits preserve withheld counterparty state. Exact nullable Decimal strings, catalog or unresolved choices, reject/reopen reasons and stable proposed Product/Company records remain evidence and intent, without creating canonical or business records. The Inbox review controls are locally verified in U3; public/MCP review wrappers follow in U4.

One operation UUID binds one actor and normalized command with observed source/generation/review/target revisions. Save, proposal, immutable history and durable audit commit atomically. Exact replay returns the original projected receipt. After an uncertain acknowledgement, preserve the original UUID/payload and read GET with operationId; not_observed does not prove rollback. A deliberate retry must retain the same identity. Revision/source conflicts require an explicit new decision against current data, never an automatic write or paid refresh.

GET exposes current or retained generations, bounded history and stable older-page cursors, including when current extraction is failed/processing. Quality uses current-generation latest-item counts with explicit denominators and null zero rates; it is not model accuracy or recall. Company state, history, proposal reasons and counts follow current CRM visibility. Legacy GET is read-only; only a valid explicit first review can establish a baseline from verified current evidence, preserving recognized saved provenance and leaving genuinely absent facts unknown. Local U2 is accepted by root after actual proof and independent final PASS with zero open findings. All four review findings are closed. See tasks/verification/2026-10-11-feat066-reviewed-u2.md. Release and originator acceptance remain separate.

### Durable manual review in Inbox

Open **Items in email** to read the saved generation, then explicitly edit an item or sender decision. Unknown facts remain nullable; decimal input is sent as exact strings. Original evidence stays visible beside corrections, catalog choices, rejection reasons and stable proposed records. Manual saving needs inbox.read/products.read/inbox.write, independently of paid AI run access. Current company visibility governs both present and cached historical CRM data; revocation removes private drafts and history from the view. Read-only actors have no save controls; product-only edits preserve withheld sender state.

A known revision conflict keeps the draft beside the new saved state. Explicit reconfirmation creates a new operation UUID against fresh revisions. A changed source/generation leaves the old draft historical and prevents reapplying it to the new source. An uncertain acknowledgement keeps its exact UUID/payload: use **Read saved state** to recover the canonical operation receipt before a deliberate exact retry. Reads, panel reopening, navigation and older-page loading never automatically save or call the AI provider.

The labeled generation selector and **Load older decisions** controls expose retained read-only generations and stable history pages. Returning to the current generation restores only its eligible controls. RU/EN/HE desktop/mobile keyboard and the three default themes are locally verified; arbitrary custom accents and shared shell BUG-237 remain separate. Counts describe reviewed items within one generation, not model accuracy or business creation. See tasks/verification/2026-10-11-feat066-reviewed-u3.md. Public/MCP review parity and controlled business actions remain subsequent units.

### Reviewed email items and draft sales orders

The internal reviewed-action service supports creating a draft sales order or adding reviewed items to an eligible direct draft. Each selected item needs an explicit selling price and reason; the server derives the actor and source evidence. Appending binds the exact current order version and content, preserves existing line IDs, and records a separate approval scope for the new lines. An earlier approver's decision does not authorize later additions. A changed source, target or permission requires a fresh review.

The order change, durable audit and operation receipt commit together. After an unknown response, recover the same operation instead of creating another one. Creating or appending a draft does not confirm it or create demand, receivables or stock movements. This describes the internal service contract; its employee controls and public/MCP entrypoints remain separate FEAT-066 units.

### Reviewed supplier purchase prices

The internal reviewed action can update the price and currency of one existing effective supplier-product link. The operator must explicitly identify the value as a supplier purchase price and confirm the exact link, previous price/currency and version. Decimal precision is preserved; missing, inactive, foreign or changed targets are rejected. The link's code, quantities, preferred flag, dates and notes, neighboring links, and the product's cost/MSRP remain unchanged. Ordinary database-backed link edits retain stable link IDs and reject stale edits instead of recreating every link.

The price update, audit and action receipt commit together. Procurement-owned inquiry/response sources remain in their existing workflow; this action does not create an offer, award or purchase order. Current source access and pricing permissions are rechecked before confirmation. Employee controls and public/MCP access remain separate FEAT-066 units.

### Internal HTTP recovery for reviewed actions

Organization sessions and permitted personal tokens use `/inbox/threads/{threadId}/messages/{messageId}/extraction/actions`: `POST /prepare`, `GET` with the strict action/operation selector, and `POST /confirm`. These routes call the same reviewed-action service. Reads require Inbox and product access; writes additionally require Inbox write access and the current permissions of the selected action. Source, customer and pricing visibility remain enforced. Portal credentials do not gain organization actions.

Keep the original operation UUID and exact body after an unknown response. Read the stored result before deciding whether to retry; a lookup never confirms an action. Do not automatically repeat a POST or replace its UUID. The Inbox controls and public/MCP routes are separate follow-up units.

### Step 2 — Create an RFQ

For email, choose **Review and create RFQ**. The preview has no RFQ side effect: resolve the company, contact, product/request text, unit, owner, responsible role, and next action before confirmation. Unresolved or ambiguous input remains a visible clarification and does not create a partial RFQ.

For phone, record the source note in **New RFQ** and complete the same normalized contract. Add due date, waiting context, target price, requested delivery, and attachments when they apply. **Create controlled RFQ** creates one source-linked Capture, one controlled Task, and one RFQ. The browser keeps the draft and submission identity until the RFQ and all attachments finish; retry the same draft after validation, attachment, or network failure instead of starting over.

Explicitly supplied string `notes` are kept as the RFQ note, including an intentionally blank string. `sourceNotes` remain the source context and controlled-task detail; only omitted `notes` use the legacy source-note fallback. A non-string note returns the existing 409 clarification before creation.

Changing the requester company or contact of an existing RFQ is unsupported. Internal/public PATCH explicitly rejects `requesterCompanyId` or `requesterContactId` with 400 `RFQ_PATCH_FIELD_UNSUPPORTED`. A mixed PATCH also leaves its otherwise allowed fields unchanged. Resolve the correct CRM identity before creating the RFQ; this response does not reassign it.

When the customer's request states a delivery condition, choose the Incoterms® 2020 rule and enter its named place or port together. The supported rules are EXW, FCA, CPT, CIP, DAP, DPU, DDP, FAS, FOB, CFR, and CIF. A code without a place, a place without a code, or an unrecognized code is rejected. The pair is optional when the request does not specify it, so older RFQs with no recorded condition remain valid. On an existing RFQ, the same pair can be added or corrected through **Edit**.

If an attachment fails after the RFQ was saved, the RFQ remains available and retrying the same draft does not create a second RFQ. After a browser reload, select the original file again to retry its upload. XLSX is an allowed attachment. A 403 upload error identifies missing `rfq.write` access when the server reports it; ask an administrator to review the user's access rather than bypassing the permission check.

For the shared attachment panel on an existing business record, one selected file and upload context keep the same idempotency key through an uncertain network result. Selecting the exact same file again first checks whether that upload already completed; if it did, the panel displays the saved attachment instead of posting a second copy. Do not switch to a different file to “retry” an unknown result. If the browser cannot retain the retry key or cannot check the prior result, upload stops with an explanation rather than blindly creating another attachment. The lookup is scoped to the current tenant, user, and entity.

Open the completed RFQ to verify its lines, owner, next action, source notes, files, and provenance. Email-origin RFQs provide **Open source thread**. MCP and other non-Inbox captures show their source type as provenance instead of sending the user to an unrelated Inbox view. A repeated submission with the same identity returns the original outcome and does not create duplicate RFQs, tasks, captures, or attachments.

### Step 3 — Build a Quotation from the RFQ

First finish supplier sourcing: record each supplier's response, compare them by RFQ line, and save awards covering every line that remains included in supplier sourcing. Different lines may be awarded to different suppliers, and a line may be split between suppliers as long as its full requested quantity is covered. Then open the RFQ and click **Create Quotation**. The system combines those awards into one customer quotation from their exact costs, currency, validity, and the applicable markup rule. A line intentionally excluded from supplier inquiries is shown separately in the quotation, customer portal, and quotation PDF as **Not offered**, with the recorded reason. It is not priced, counted in totals, or converted into a customer-order line. Check that the reason is appropriate to show the customer before creating supplier inquiries.
When the RFQ has an Incoterms code and named place, the new quotation revision carries them as one delivery term (for example, `FCA Haifa`). If the RFQ does not have a recorded pair, the existing quotation default still applies; confirm that term with the customer before sending.
If no quotation is already linked and there is no complete awarded supplier basis, Toplegen does not create a draft through the from-RFQ action and does not substitute a catalog/demo estimate. If a quotation is already linked, that action can return it without another creation or award. For a quotation already proven by an external customer-facing document, create it through the explicit-price route and enter the document currency plus every positive line price (or the document total in document mode).
Review the resulting prices and source evidence.
If any line has margin below the minimum threshold, the system will flag it for approval.

### Link and find a manually created quotation through the API

Pass optional `linkedRfqId` when creating a quotation through `POST /quotations`, `POST /api/v1/quotations`, or MCP `confirm_quotation`. Use the same stable `requesterCompanyId` as the RFQ. The RFQ must have a resolved customer and must not be `converted`, `lost`, `closed`, or `cancelled`. The server derives its RFQ number and commits the quotation plus RFQ summary/timeline together. The link preserves RFQ status, next action and tasks; it does not award a supplier, copy supplier prices, send the quotation, or backfill old links. A valid internal draft may be unpriced; public/MCP creation still requires explicit positive customer prices, and MCP requires `confirmed=true`. Preserve the original mutation key after an unknown response.

`GET /quotations`, `GET /api/v1/quotations`, and MCP `list_quotations` accept `linkedRfqId` together with customer, status and text filters before pagination. Text search includes quotation notes as well as quotation number, customer, RFQ number and line text. Link/filter IDs are trimmed nonempty opaque strings; omission leaves the existing behavior, while supplied null, blank or non-string values are rejected. A valid missing/foreign filter returns an empty tenant-local list. Authenticated `GET /rfqs/{id}` and `GET /quotations/{id}` return the same complete workspace as `/{id}/workspace`, including the existing permission and pricing boundaries; public details remain under `/api/v1`.

Authorized RFQ REST PATCH supports display names `dealerCompanyName` and `endCustomerCompanyName`: trim a string, clear with null/whitespace, preserve on omission. They do not reassign CRM companies. Invalid types or supplied `sourceThreadId` / `preferredSupplierCompanyId` / `lines` reject the entire patch before any side effect. `RFQ_PATCH_FIELD_UNSUPPORTED` explains recovery: source provenance comes from reviewed `POST /rfqs/from-thread/{threadId}/preview` then `/confirm` intake, which creates an RFQ rather than reassociating an existing source; supplier choice uses eligible-supplier reads and inquiry selections. No general RFQ metadata-update MCP tool is exposed.

Both `PATCH /rfqs/{id}` and `PATCH /api/v1/rfqs/{id}` reject any supplied `lines` key with 400 `RFQ_PATCH_FIELD_UNSUPPORTED`, `field: lines`, including empty/null/wrong-type input and mixed notes/owner updates. Saved-line editing is unsupported. `notes` / `nextAction` may annotate a correction request; they do not correct the saved line. Append only genuinely new lines via authenticated internal `POST /rfqs/{id}/lines`, with `{ expectedLineCount, lines: [{ requestedText, quantity, uom }] }` and mandatory `Idempotency-Key`; no public append alias exists. This does not replace saved lines or rewrite quotations or supplier inquiries. Completed public PATCH keys replay their stored response; fresh rejected operations release their reservation for same-key retry after correcting the body.

List attachments after an upload through `GET /attachments/entity/rfq/{id}` or `/attachments/entity/quotation/{id}` without `Idempotency-Key`. On these application routes that header selects upload-result recovery instead of the ordinary entity list. Supplier and attachment routes retain their existing authentication and permissions; they do not imply additional `/api/v1` aliases.

### VAT on a quotation

Every quotation states its VAT position, and states the reason for it.

The rule is chosen in this order: a rule pinned on the quotation itself, then one pinned on the customer's company record, then — if **seller and buyer are in the same country** — that country's rate from Settings → VAT. A sale to a different country is treated as a zero-rated export and labelled as such.

An employee with `quotation.manage` can open a **draft** quotation's **Internal → Quotation VAT rule** panel, choose an active saved rule, or return to automatic resolution. Each choice is tied to the exact loaded revision and snapshot hash and recalculates its VAT and total. A sent or pending-approval revision is immutable: create a new draft revision before changing its tax position. The picker reads active saved rules through quotation access, not Settings permission; built-in `default-*` suggestions cannot be pinned because they have no persistent rule ID. If the rule list is unavailable, the screen says so rather than presenting an empty choice as fact. On a lost or ambiguous mutation response, refresh and inspect the current quotation before acting again.

The built-in fallback for an Israeli tenant is 18% (raised from 17% on 1 January 2025). It only applies to a tenant that has no rules of its own: a tenant with a row in the VAT table keeps whatever it configured, and changes it under Settings → VAT.

When the customer has no country on record, or the tenant has not configured a rate for that country, the position is reported as **not determined** and the screen says so. It is deliberately not shown as 0%: to a customer, "VAT 0%" reads as "no VAT is due", which is the opposite of "we could not work it out". Fix it by setting the customer's country, or by adding the rate under Settings → VAT.

The rate is pinned to the revision when the quotation is created, not looked up fresh each time. VAT rules carry no effective dates, so a later rate change — Israel 17% to 18%, Russia 20% to 22% — would otherwise rewrite the tax on quotations customers were already given. A quotation created before this existed has its position worked out for display, and pins it the next time the quotation is written.

The workspace, newly generated PDF and customer portal use the pinned revision's VAT position. For a known position, they show the same subtotal, VAT amount and total due. The PDF states the pinned percentage and reason even if a saved rule's name omits the percentage or names an older rate. Export is explicitly zero-rated. When VAT is not determined, the PDF states that and prints the subtotal without a payable total; the portal also omits the VAT amount and payable total. Set the customer's country or select a valid rule before presenting a tax-inclusive offer. Previously issued PDF files are retained unchanged.

### Step 4 — Send the Quotation

Choose an explicitly authorized personal or organization sender, then click **Send** to email the quotation. The server rechecks that exact identity immediately before provider I/O.
Status changes to `sent`.

### Step 5 — Convert to Sales Order

When PostgreSQL is enabled, order lists and workspaces read the committed order rather than relying on a previously warmed copy. Saving an existing order checks the original persisted version and content under the order lock. If another operation has changed the order, reload and review the current order before retrying; an older edit must not replace newer lines. Confirmation reads the full order after acquiring the same lock. Database read/write errors are reported instead of a successful user mutation. Background shipment synchronization retains its logged-error behavior.

After the customer acceptance is recorded on the current quotation revision, click **Create Sales Order** inside the quotation. Only an accepted quotation can be converted. A retry or concurrent click returns the same order instead of creating a duplicate.

The new Sales Order is created in `draft` status and preserves the accepted quotation, exact revision, customer, lines, quantities, prices, currency, total, payment terms, incoterm, and customer-acceptance evidence.

If the Sales Orders list cannot load its tenant currency/profile data, it shows a service error rather than a false “orders not found” page. Treat that state as a loading failure and retry after the service is restored; a true 404 is reserved for a missing primary order resource.
Toplegen assigns its `SO-YYYY-NNNN` number inside the same database transaction for quotation, direct-commitment, and trial conversions. Concurrent creation of different orders therefore receives distinct numbers; existing order numbers are not renumbered.

### What an RFQ line means when a field is missing

A buyer may request a unit price before confirming the quantity. Leave the RFQ quantity blank. The saved quantity is unknown and an omitted unit defaults to `pcs`. The same rule applies in staff intake, portal submissions and public API requests. A supplied RFQ quantity must be positive, up to 1,000,000,000 and at most four decimal places. Unknown quantities contribute no units to reporting. Enter the confirmed quantity in the editable quotation rows before approval or issue. Incomplete line and document amounts remain undetermined.

To correct a requester or end customer, select one role in the RFQ, select the active CRM card using the exact tax ID, review the linked-document counts and portal effect, and confirm with a reason. The Request parties panel shows the saved companies as soon as the server confirms. Consult the RFQ history for the recorded correction. A change of requester permanently closes portal access to the live RFQ. Existing issued documents retain their own recipients. If parties change while you edit the separate commercial routing scheme, your selections stay visible. Review the current parties before opening a new routing draft. [RFQ customer and commercial roles](MANUAL.en.md#correcting-the-rfq-customer)

### Reading the RFQ and Quotation screens

Both detail screens are organized as documents with focused tabs. The tab lives in the URL, so a specific panel can be linked or bookmarked (`?tab=suppliers`, `?tab=comparison`, `?tab=internal`); the first tab is the default and is left out of the address.

**RFQ** (`/app/rfqs/<id>`):

- **Request** — the next action with its status controls, then every line in one table (line, request, product, quantity, target price, requested delivery), then the editable RFQ fields. Lines that are not in the catalog say so in their column and offer to create the product in place; they do not need to be matched for the request itself to be read or edited.
- **Compare quotation** — appears after a quotation is linked. If several quotations are linked, select the one to inspect. It compares RFQ lines only with that quotation's latest confirmed sent revision, never an unsent draft. New revisions retain each source RFQ line ID; an absent line can then be shown as not included. Historical or manually inserted quotation lines without that ID are marked as unconfirmed rather than matched by similar text. The panel requires `quotation.read`; a denied or failed quotation read is shown as such, not as an empty offer.
- **Suppliers** — supplier sourcing, for users who hold the procurement permissions. Hidden entirely for everyone else instead of being shown inactive.
- **Activity** — summary, tasks, alerts, linked documents, attachments, timeline.

The header carries the RFQ number, status, customer and at most three actions: create or open the quotation, compose an email, and open the source thread the request arrived on. The status tracker above the tabs shows the five-step path (new → under review → sourcing → quoted → converted); a sub-status such as _Waiting for customer_ is shown as the current step with its real name spelled out underneath, and a lost or cancelled request shows where it stopped rather than pretending it is still moving.

**Quotation** (`/app/quotations/<id>`):

- **Proposal** — what the customer receives. The lines appear exactly once, as the editable grid; below them the totals block states subtotal, total, validity, **payment terms** and **Incoterm**, plus the exchange rate when the revision carries one. The customer message and the send panel follow. Nothing on this tab exposes our cost or margin.
- **Internal** — our side of the same document: approval and its policy, conversion to a sales order, the per-line pricing table with cost baseline and margin, the price waterfall for each line, and the revision history.
- **Activity** — linked documents with their status forms, alerts, and the timeline.

The header stays on screen while the line grid scrolls and carries the quotation number, customer, validity, total, and the actions **Edit lines**, **PDF** and **Send**. The PDF action appears only when a PDF has actually been generated — until then, generate one from the **Documents** panel in the right rail rather than pressing a button that cannot do anything.

When sending is not possible, the delivery panel names **one** next step and lists whatever else remains beneath it, in the order the steps have to be cleared: resolve an in-flight or unknown send, get the quotation into a sendable status, get the current revision approved, generate the PDF, then settle customer, recipient and sender.

A quotation carries two different statuses and the screen keeps them apart. **Work stage** is the quotation's own lifecycle (draft, pending approval, approved, sent, accepted). **Document status** is what happened to the generated document (draft, issued, sent, accepted). Issuing a PDF from a draft is ordinary work. But a document marked _sent_ or _accepted_ while the quotation is still a draft or awaiting approval is a contradiction, and the right rail says so explicitly so it can be corrected, instead of displaying both badges as if they agreed.

### Generated quotation totals with unknown VAT (FEAT-138)

New built-in quotation previews use the current revision's VAT position supplied by the quotation workspace. When that generation context is undetermined or lacks VAT, the Russian, English and Hebrew previews keep the subtotal and show **НДС — Не определено**, **VAT — Not determined** or **מע״מ — לא נקבע**. They omit the payable-total row, matching the PDF's unknown-VAT state. A known domestic rate or export 0% keeps its tax amount and payable total. Legacy revisions without stored VAT may receive a resolved display position from the existing workspace resolver; this repair does not change that resolver or write a new tax position.

Persisted custom templates retain their layout and take precedence over built-in templates. For an unknown quotation, `quotationVatLabel` and `quotationVatDisplay` provide the localized state and `grandTotalDisplay` is absent. Custom authors should condition a payable row on that display value. Legacy raw `subtotal` and `totalAmount` remain available; a custom template that labels a raw amount as payable needs a separate correction to its own HTML. Invoice, specification and sales-order contracts are unchanged.

Generating a document creates a new version and may set its legal document status to **issued**. It does not send the quotation or the artifact. Preview and PDF reads return the stored artifact; earlier HTML/PDF bytes, revision identity and send status remain unchanged. Actual sending continues through the existing approved-revision delivery flow.

A retry with the same delivery request and key returns the original delivery without another email. Generating a new version after sending keeps the earlier artifact **sent** with its original timestamp; the new artifact remains **created** until separately sent. FEAT-138 verification covers the actual SMTP PDF attachment, replay and this history contract; the evidence is recorded in `tasks/verification/2026-10-07-feat138-136.md`.

### Direct customer commitment

For a contract, repeat order, or verified offline commitment that does not need a quotation, go to `/app/sales-orders`, choose **Create order**, then **Direct commitment**. Select the customer and responsible employee, record the source type and reference, commercial terms, approval decision and reason, and at least one valid line with a quantity and unit price greater than zero. **Create order** remains disabled until this required commitment evidence is complete. An optional supporting source file can be selected before creating the order; it is uploaded only after the record exists and appears in the order's **Original customer documents** panel. A real customer Purchase Order is not eligible for this generic route: use **Import customer PO** below, which requires the original file, source issue date, and trusted file hash before the order can be created.
If a retry opens an existing order, the form names any selected file that this attempt did not upload. Open the order, check **Original customer documents**, and attach the file there if it is missing.

The order number is assigned by Toplegen as part of saving, not entered by the employee; parallel creation of unrelated orders cannot reuse the same tenant/year number.

The form starts with the organization's default currency and offers only its active currencies. A direct order is saved as `draft` with its own source and approval evidence; the system does not fabricate a quotation.

If a required product is missing, create it in **Products** first and reopen the Direct Sales Order form to refresh its catalog. Product creation requires `products.write`, a non-blank name and UOM, and boolean `isActive`; optional brand, manufacturer, category and description may be empty. The application create endpoint accepts canonical `internalCode/defaultName/baseUom` and short `code/name/uom` fields. Conflicting aliases or invalid field types return 400 before a write. Use an active product: direct-order saving validates that every selected product is active and belongs to the current organization. Creating a product does not create an RFQ or order.

For the same customer, a repeated direct-order submission with the same normalized source reference and identical recorded details returns the existing order instead of creating another. A changed submission for that source is rejected with a conflict and points to the existing order; an older order without enough evidence to prove an exact replay is also rejected rather than silently duplicated. On replay, the browser does not upload the selected source file a second time. If the create response is lost after the order is saved but before its selected file is uploaded, retrying returns that order and does not upload the file. Open the canonical order and check its Original customer documents before treating the evidence as complete.

For a customer PO, the original file is the primary evidence; the entered source reference and parsed order lines are operational metadata and do not replace it. Additional source evidence uses the tenant-scoped attachment store and inherits `sales_order.read` / `sales_order.manage`, with a 25 MB limit per file. Originals committed through reviewed intake retain their exact name, MIME, size and hash and are protected from deletion; replacing them requires an explicit reconciliation of the source.

### Enter a customer PO issued outside Toplegen (FEAT-136 customer backend)

From `/app/sales-orders`, open **Import customer PO**. Select the customer and manually enter the original PO number, its issue date, commercial terms and lines; preserve the unchanged originals. The reviewed backend accepts 1–10 originals, up to 25 MB each and 50 MB for the package. The issue date is the date printed on the customer's PO, not Toplegen's order creation date or a promised delivery date. Leave an unknown product unmatched rather than guessing a catalog item, and acknowledge each unmatched line before applying.

Choose the execution assessment explicitly and preview the result before applying. The reviewed backend creates or resumes a **draft** Sales Order for **not yet executed** sources, or a native **historical executed** Sales Order for explicitly executed sources. Uncertain execution stops at preview. The reviewed historical form is delivered in U7; the current archival contract is available through the customer import API. Review requires `sales_order.read`; **Apply** requires `sales_order.manage`, the unexpired preview ID/hash, exact acknowledgements and unchanged originals. Editing facts or the original package requires a new preview. Unsupported price precision and conflicting facts are refused rather than rounded or repaired.

For a source that has yet to be executed, enter **Promised date in source** only when the original gives a confirmed delivery date. Otherwise the order shows **Delivery date not confirmed** and its promised date remains blank in operational reports. The order card can record an explicit promise later, including the day the order was imported. Older import-day defaults without confirmation appear as unconfirmed while their stored values are retained.

Preview shows a possible canonical order for the same customer and normalized source number. Apply returns a durable receipt with created/found/unmatched counts, canonical links and verified original hashes. Two authorized employees retrying the same reviewed source share the canonical draft or archive and originals, even with fresh preview-local line/file IDs. The agreed original package is bound atomically when the draft is saved, so a lost response before upload cannot allow another attempt to replace its metadata. A rejected parallel attempt does not override the facts of that committed source.

If original storage is interrupted, the operation remains recoverable and is not successful. Authorized preview lookup returns the saved input and canonical ID. After the 60-second apply lease expires, retry the same preview/hash/key and exact original files; a completed receipt can be retrieved without another upload even after the preview TTL. Current entity visibility still applies. The issue date remains separate from delivery promises. The reviewed form/reload experience is delivered in FEAT-136 U7; U2/U9 PostgreSQL composition verification does not establish HTTP, browser or production acceptance.

Customer selection and order persistence each verify that the selected company belongs to the active organization; a company ID from another organization is never accepted as a customer for this import.

#### Link the customer order to its RFQ or quotation

On the customer PO review, Toplegen looks for distinct quotation numbers across the originals with searchable PDF text. The check is bounded to ten files, 25 MiB in total and 18 seconds. If an original cannot be read, the check reaches a limit or there are more than ten distinct references, the review shows that it is incomplete. Check the originals and enter any missing quotation numbers yourself. Replacing the originals clears previous transcriptions and confirmation and checks the new PDFs on the next review. Reloading a saved review preserves its confirmation for the exact original files. A quotation must belong to an RFQ to be attached. If it has no RFQ, the review shows this and you can look up an RFQ separately. With a verified customer, exact catalog products, quantities and units can also suggest an RFQ. Review a proposed link before applying the import, or import the order without a link. A quotation can identify a source while customer verification is pending. Attaching it requires a verified customer and does not bind the company.

For a saved order, open **Related sales documents**, search by the exact RFQ or quotation number, select the document and give a reason. Use **Detach** with a reason to remove the link. The order, RFQ and optional quotation show the relationship, and the order preserves who changed it and when. Multiple orders can reference the same source. These links preserve the original conversion and accepted revision. If the source changes while import finishes, the receipt records that the link was skipped. Open the saved order to review and attach it separately.

The staff API uses `GET /sales-orders/:id/documentary-link` and `PATCH /sales-orders/:id/documentary-link` with `Idempotency-Key`, `expectedRevision`, `rfqId`, optional `quotationId` and `reason`. Set `rfqId` to null to detach. An unchanged link request returns 409 `DOCUMENTARY_LINK_UNCHANGED` and leaves history and the operation key unused. Read the latest revision before retrying a stale decision. The RFQ and quotation expose their reciprocal links through `GET /rfqs/:id/documentary-sales-orders` and `GET /quotations/:id/documentary-sales-orders`. Reading requires access to the records and changing a link additionally requires management rights for the involved records.

Historical customer orders preserve the source date, terms, prices and explicit payment/delivery assertions. Import creates no operational confirmation, commitment snapshot, promise, demand, receivable/payment, task or warehouse movement; active reports and portal pipeline exclude history. Source price history uses the original issue date. The archive remains visible with its originals and literal IDs, while both paired and individual history markers block ordinary SO changes and linked packaging/document writers.

Supplier PO, inbound shipment, reviewed UI/HTTP/browser acceptance and a live Corvex/MPP write remain open in FEAT-136. No OCR or automatic interpretation of the file is promised. The customer backend contract and recovery details are recorded in `docs/EXTERNAL_DOCUMENT_INTAKE.ru.md`.

---

## How to confirm a Sales Order

**When**: An accepted quotation or legitimate direct commitment has produced a complete draft order and you need to make it operationally authoritative.

Go to `/app/sales-orders`. Open the order.
Review the customer, owner, source evidence, commercial terms, lines, total, and promised date. Click **Confirm order**. Only a `draft` can be confirmed.

Staff with sales order read access can see **Notes** in the order card. Staff with `sales_order.manage` can replace or clear notes up to 30,000 characters. Each saved edit adds a timeline entry and an audit record with the editor and previous text. If another edit changes the order first, reload and review before saving. Notes stay internal to staff.

Confirmation is one atomic transition. It changes the order to `confirmed`, locks the line prices, records the confirming employee and audit event, and creates exactly once:

- a linked procurement demand group and demand lines;
- a linked customer receivable intent in the order currency;
- a controlled operational Task assigned to the responsible employee.

Repeated or concurrent confirmation does not duplicate demand, the receivable, or the Task. If any required write fails, the order remains a draft and no partial projection is retained. Future price changes use the separate approval boundary instead of silently changing the confirmed commitment.

Set the **Promised Date** (expected delivery date to the customer).
If the promised date is missed, the system automatically creates an alert.

**Mark completed** is available only when every ordered quantity has been delivered (`fulfilled`). An order still in progress or partially delivered cannot be completed, because completion shows the customer a delivered order and removes the remainder from procurement demand. **Cancel order** is refused for `fulfilled`, `completed`, `closed`, and already `cancelled` orders; a partially delivered order can still be cancelled when the remainder will not be delivered.

---

## How to create a Purchase Order (procurement flow)

**When**: You need to buy goods from a supplier to fulfill a sales order.

### Routing an RFQ to supplier inquiry drafts

Open the RFQ. The **Supplier sourcing** panel recommends active, same-company suppliers when a current supplier-product link exists and explains the link, preferred status, last known price, MOQ, quantity multiple, and lead time. An unmatched line can still be routed as free text to a supplier chosen by the buyer. The panel is visible only to users with the procurement read permissions; creating drafts additionally requires `purchase_order.write`.

For an authorized application API client, first read `GET /procurement/rfqs/{id}/eligible-suppliers`, then call `POST /procurement/rfqs/{id}/inquiries` with `selections: [{"supplierCompanyId":"supplier-id","rfqLineIds":["rfq-line-id"]}]` and a stable `Idempotency-Key`. `preferredSupplierCompanyId` is not an RFQ PATCH field or a substitute for line selections.

Select one or more eligible suppliers for every RFQ line, then choose **Review / create inquiry drafts**. The server re-reads the RFQ, suppliers, product links, quantities, units, and effective dates. It creates one demand group plus supplier inquiry headers and their selected line snapshots in a single audited transaction. A retry with the same `Idempotency-Key` returns the original result; concurrent different-key attempts leave one active sourcing cycle and return the existing demand group instead of duplicating inquiries.

This step creates drafts only. It does not send email or mark an inquiry as sent. Reopen the RFQ to recover the active cycle, or open `/app/procurement` to continue.

### Moving an RFQ along

The tracker across the top of the RFQ and the buttons below it are drawn from one model, so the buttons always move the tracker:

`new → under review → supplier quote received → quoted to customer → converted`, with **lost** as the other outcome of the final step.

At any live step the chain can also be ended as **cancelled**, or as **unresolved** when no supplier or answer was found. Losing is only offered once there is something to lose — from "supplier quote received" onwards.

Some statuses sit inside a stage rather than beside it: _sourcing_ and _in progress_ are what "under review" consists of, and _response sent_ and _waiting for customer_ follow quoting. The tracker shows the stage and spells the real status out underneath it, so "Waiting for Customer" is never displayed as plain "Quoted". Advancing from a sub-status moves to the next stage, not sideways to the stage it already belongs to.

A cancelled, closed or unresolved request is drawn with its earlier steps struck through rather than ticked: the status alone does not record how far the request had got, and showing completed steps we cannot justify would be a comfortable lie. A lost request is different — you can only lose a deal you quoted, so the path up to the quote is genuinely complete and is shown that way.

### Choosing the supplier for an RFQ

Open the RFQ, go to **Suppliers**, and assign a supplier to the whole list before correcting individual lines. There are two ways to assign for the list, and both apply to every line that can be asked for:

1. **Accept a suggestion.** The panel proposes suppliers with the reason attached — either the catalog already links that supplier to these products, or the request itself names the company (in the covering note or in a line, matched against the supplier names and aliases the tenant recorded). The matched word is shown, so a proposal can be checked before it is accepted. Nothing is applied until you press **Assign to all lines**.
2. **Pick one from the directory.** Search the supplier directory and assign that company to the whole list.

Afterwards each line lists who it is going to. Remove a supplier from one line with the × on its chip, or add another supplier to a single line from the per-line picker — a line may go to several suppliers, which is how competing offers are collected.

**A line that is not in the catalog does not block the request.** "Do you carry this?" is an ordinary question to put to a supplier, and a buyer who names the supplier has answered the only question the catalog could not. The panel says how many lines the catalog could match on its own and lets the rest go out as free text. When a line goes out without a catalog link, no supplier code, MOQ, lead time or last price is recorded against it — there is none to record — and the inquiry stores the supplier as chosen by hand, so a later audit can tell a catalog match from a buyer's own call.

A line that must not go to suppliers can be marked **Exclude from supplier mailing** with a required, customer-safe reason. This removes its supplier assignments, but keeps the original customer RFQ line unchanged. Restore the line to make it routable again. At least one included line must remain, every included line needs a supplier, and an included line with no quantity or unit of measure still blocks the drafts until the RFQ is corrected. The sourcing cycle retains the excluded line and reason for review, while inquiry and demand-group items contain only the included lines. If a quotation is then created from this sourcing cycle, the customer sees the excluded item and reason under **Not offered**; exclusion is not deletion or a change to the customer's request.

### Sourcing a confirmed sales-order demand group

A confirmed Sales Order already owns the authoritative demand group created during confirmation. Do not create another comparison group and do not create a zero-line placeholder inquiry. Open `/app/procurement`, follow the unsourced line to its original comparison group, and use **Supplier sourcing** there.

The panel derives eligible suppliers from the active same-company supplier links for every remaining product demand. Select suppliers until all outstanding lines are covered, then create inquiry drafts. The server re-reads the original Sales Order demand and creates snapshots only for `needQty - awardedQty`. An unfinished draft/sent cycle blocks a competing cycle. After every inquiry in the prior cycle has a reviewed answer (including no-bid or partial answer), is closed, or is cancelled, the same demand group may start one new cycle for the still-unawarded quantity. Same-key retry replays the first result; concurrent different-key attempts leave exactly one new active cycle, never create a second demand group, and cannot source more than the outstanding quantity.

### Sending a supplier inquiry

Open the inquiry from `/app/procurement` at `/app/procurement/inquiries/{inquiryId}`. Users with `purchase_order.read` and `companies.read` can inspect the immutable lines and delivery history. Sending or resolving an uncertain delivery additionally requires `purchase_order.write`, `email.send`, and `tasks.write`.

Select one of your own configured Google/Microsoft/SMTP identities, the server-authorized supplier recipient, and RU, EN, or HE. The server renders the subject, body, inquiry reference, and line facts; the buyer may add an optional note but cannot rewrite the authoritative line snapshot. Every message includes `[ref:INQ-…]`, which lets an incoming reply link back to the inquiry.

Choose **Send inquiry** once. Toplegen reserves an immutable delivery revision and persists its sender, recipient, payload, operation, and attempt before contacting the provider. A retry of the same browser submission reuses the same `Idempotency-Key`; a changed provider identity fails before submission. The inquiry is marked sent only after the provider accepts the message and the durable finalizer succeeds.

If failure is known to have happened before submission, choose **Prepare retry** to fill a new attempt from the failed delivery; the linked immutable revision is saved only when you choose **Send**. If the provider outcome is uncertain, Toplegen does not send again automatically. Verify the result outside Toplegen and record the evidence. **Confirmed delivered** finalizes the delivery and does not offer a resend. **Confirmed not delivered** allows **Prepare retry** only while no reviewed supplier response contradicts that decision; the later **Send** requires explicit duplicate-risk confirmation and saves a new linked revision. The same authoritative Task remains open while delivery failed or is uncertain, waits for the supplier after a confirmed send, and closes when a reviewed response is available.

### Reviewing a supplier response from email

Open the linked incoming supplier email in `/app/inbox` and choose **Review supplier response**. The action is available only when the thread is linked to the supplier company and the user has Inbox read/write, procurement read/write, and product read permissions. Select the matching active supplier inquiry, then start parsing. Toplegen atomically links the complete committed email body and attachment manifest, runs bounded extraction/OCR in attachment order, and stores the exact JSON parser input plus manifest, bundle, extraction and provider hashes. Retries never replace that evidence. For connected email, the controlled Task is keyed by this durable incoming message rather than by a transient capture or response record.

If attachment storage finishes with failed or pending parts, Intake keeps the message visible, links the thread to that same message-keyed controlled Task, and asks the operator to inspect the original mailbox message. Later body parsing and review advance or resolve the same Task instead of creating separate ingestion and parser work.

Review every inquiry line. Correct the line mapping, supplier code, quoted quantity and unit, price and currency, MOQ, quantity multiple, lead time, validity date, substitute product, no-bid decision, and commercial terms. Missing, duplicate, unresolved, invalid, or incomplete lines block approval. A correction creates a new immutable revision; it never rewrites the parser output. If another user has already changed the revision, the dialog reloads the latest revision instead of silently overwriting it.

Choose **Approve for comparison** only after saving a complete manual correction. The server re-reads the inquiry lines, supplier, products, currency rates, and latest revision, then atomically creates one canonical reviewed offer and its lines. The comparison receives a base-currency price snapshot and remains the authority for the later award. Repeated or concurrent approval returns the same offer rather than creating duplicates.

If parsing fails, the evidence remains stored and the message-keyed controlled recovery Task stays open with an owner, responsible role, next action, source, and exception. Repeating the same failed operation reproduces its result; choose the explicit retry action to start a new attempt. A successful parse advances that Task to review with a new next action; approving the reviewed response resolves it through the normal Task state machine and durable audit. Provider failure and post-provider transaction failure are kept separate, so a successful parse is never mislabeled as an empty or failed offer.

Supplier-response review accepts the immutable email body plus every supported attachment from the exact stored source-message manifest. Unsupported, unsafe or unavailable extraction is visible as waiting/manual/failed work; evidence is never silently truncated. A provider checkpoint can be reused only while the current manifest, source snapshots and inquiry lines still match. Drift marks that attempt `stale`, preserves its checkpoint, opens one recovery Task and requires a new idempotency key for a new parse. Review verifies the sealed parse binding and writes its hashes/provenance into the durable audit. In supported production Compose, PDF structure/text is parsed only by the isolated internal worker; an unavailable worker or exceeded resource/page limit preserves the source and leaves explicit manual work. OpenAI Responses OCR has a 120-second deadline and no hidden SDK retries: rate limit, conflict, server, network and timeout failures remain retryable; authentication, access, model capability, invalid input and output/content limits require manual intervention. Provider error text and keys are not persisted. Live image/PDF acceptance with the installation's real key and model remains a separate rollout gate.

### Uploading a supplier response file

Open `/app/procurement/inquiries/{inquiryId}` and expand **Supplier response files**. Users need `inbox.write`, `purchase_order.write`, and `tasks.write`; everyone else sees the section read-only. Record when and from whom the files were received, add an operator attestation, optionally preserve an external message/chat/portal ID, and select up to 10 PDF/XLSX/CSV/TXT/PNG/JPEG/WebP files (25 MB each, 50 MB total). The API streams the multipart body into disposable disk files and stops at the 50 MB aggregate limit before loading document bytes for validation; temporary files are removed after either success or failure.

The server checks extension and MIME together, validates the actual bytes, creates one `manual_upload` response and controlled Task, stores every file durably, then binds the exact `manual_attestation` + `uploaded_file` set to extraction and parser input. Native text/spreadsheet extraction or fail-closed OCR produces the same review workspace used for email. Review line mapping, SKU, quantity/UOM, currency, price, MOQ, multiple, lead time, validity, substitute, and no-bid state before approval; approval creates the canonical comparison offer and completes the Task.

The browser preserves source metadata, operation identities, parser result, pending correction, and review state. For security, it cannot preserve local file bytes after reload: select the same files again and retry with the preserved key. Same-key and cross-user retries converge on the existing response, evidence set, revision, and Task. A newly opened browser recovers the latest persisted manual/uploaded response, evidence, correction revision and reviewed offer from the server; this commercial recovery payload is tenant-, inquiry- and write-permission-scoped and is not exposed to read-only users. Before download or parsing, every file must receive a durable clean ClamAV verdict; malware is quarantined and scanner outage fails closed into the recovery Task. A parser/OCR failure keeps the files and recovery Task visible; use **New extraction attempt** only when you intentionally want a new parse operation against the unchanged clean evidence. After the immutable retention date, the raw file can no longer be downloaded or re-extracted: the scheduled sweep removes its bytes but preserves the reviewed response, normalized offer, comparison, hashes, and audit history.

### Recording a supplier response from phone or WhatsApp

Open the supplier inquiry at `/app/procurement/inquiries/{inquiryId}`. Users with `inbox.write`, `purchase_order.write`, and `tasks.write` can open **Record phone / WhatsApp response**; other users see the same section read-only. Select phone, WhatsApp, or another offline/manual source, record when the supplier replied, identify the sender, enter the original response text, and add an operator attestation explaining how the response was received. An external message/call reference is optional.

Saving creates one immutable operator-attested source, one sealed `manual_attestation` evidence artifact, a complete editable response revision, durable audit, and one controlled review Task. It does not pretend that the response came from email and does not run the email parser. Same-key retry and a duplicate capture of the same source converge on the existing response, evidence, revision, and Task. The browser preserves capture, pending correction, latest revision, and all operation identities across a lost network response or reload. If another device retries a source that is already reviewed, the API returns the durable reviewed offer and the UI restores the completed state and comparison link instead of reopening a dead-end form.

Resolve every line and save the correction before approval, using the same line-mapping, price, currency, lead-time, MOQ, multiple, validity, substitute, and no-bid rules as email review. The initial response must contain every inquiry line exactly once; a partial source snapshot is rejected instead of creating work the UI cannot complete. **Approve for comparison** verifies the current attestation and evidence manifest, creates one canonical offer with base-currency snapshots, advances the inquiry, and completes the response Task. A complete no-bid response also completes normally: it creates a reviewed zero-line record for traceability but no false comparison cells. The original response text and attestation remain unchanged; later corrections are separate revisions.

Migration 82 is the minimum initial-release database baseline for this pre-release project. It freezes a manual response to exactly one attestation artifact, including against concurrent or post-review inserts. Rolling back to a pre-v82 image is unsupported: restore a backup taken by that image instead. Compatibility with previous images is required only for future post-baseline migrations.

### Finding unsourced demand

Go to `/app/procurement`. The **Unsourced demand** section shows confirmed sales-order demand that is not yet covered by an active supplier inquiry. Open the linked comparison to continue in that Sales Order's original demand group. The same group remains authoritative through inquiry, reviewed offer, award, PO, receipt, landed cost, and actual margin.

### Reviewing and awarding supplier offers

Open the authoritative comparison group linked from the RFQ or confirmed Sales Order, approve the supplier response through the supported email/manual/upload review flow, then allocate the required quantity. The comparison accepts only reviewed, non-expired lines and enforces supplier MOQ and quantity multiples.

Click **Save supplier award** to persist the decision. Price, currency, validity, MOQ and multiple are read again from the reviewed server record; retrying the same request does not duplicate the award. This step records the immutable sourcing decision. It does not silently create a purchase order.

### Converting an award into purchase orders

After the award is saved, use **Create purchase orders from this award** in the comparison. This explicit action re-reads the awarded demand and creates separate PO buckets for each supplier, currency, payment-term and Incoterm combination. Every normalized PO line preserves the demand item, award, reviewed offer line, product and sales-order source. It cannot exceed the required demand quantity. A retry, concurrent click or lost response returns the same POs rather than creating duplicates.

The result lists every created PO. Open each PO to review its source offers, terms and line quantities. Users need `purchase_order.read` to view the workspace; send, amend, confirm, exception and cancellation actions require both `purchase_order.write` and `tasks.write`.

The `/app/purchase-orders` toolbar keeps these paths explicit. **Create through procurement** opens the sourcing workspace where a reviewed award can become a normalized operational PO. **Record historical trade** opens `/app/trade-records?create=historical_completed` with the evidence-only historical form already selected. The second action does not manufacture a PO or create stock, balance, shipment, task, or margin effects.

### Reading a purchase order by ID

The purchase-order UI reads `GET /purchase-orders/{id}/workspace`. External API clients use `GET /api/v1/purchase-orders/{id}`. Both require `purchase_order.read` and return the current workspace: `purchaseOrder` (including status and revision), normalized `lines`, and `controlledWork` with the source task's current state. These reads do not change the order, stock, tasks or audit evidence.

An existing order in the caller's tenant returns 200. A valid missing ID or an order belonging to another tenant returns 404; an authenticated actor without `purchase_order.read` receives 403, and an unauthenticated request receives 401. The internal plain path `GET /purchase-orders/{id}` is unsupported and returns 404; use the workspace route for internal requests.

After receipt confirmation, reversal or cancellation, refetch detail and inventory to report current quantities and task state. Reversal restores the proven receipt baseline and does not complete the controlled task. Cancellation is a separate eligible action using the freshly read revision; its successful completion resolves a controlled waiting task through resume and completion. Receipt history retains the original workbook, application and movements alongside compensation and audit evidence, as described below.

### Cancelling a supplier-confirmed purchase order

In the PO workspace, choose **Cancel PO**, enter a reason and confirm. After a successful cancellation of a supplier-confirmed PO, the page reloads to show the cancelled order and zero open payable. The native command is `POST /purchase-orders/{id}/cancel` with `{ expectedRevision, reason }`, `Idempotency-Key`, and both `purchase_order.write` and `tasks.write`. Use the current revision and preserve the exact request and key if you retry after a lost response.

An operational PO in `confirmed_by_supplier` can be cancelled before its first dispatch or receipt if its matching supplier payable is still in its original state. Recording an execution status such as `dispatched` on a sourced shipment also blocks cancellation, even before any stock movement posts. Closing that shipment preserves the execution history. Any receipt history, including a reversed receipt, blocks confirmed cancellation. The server checks the original open amount and creation event and looks for subsequent finance operations, reconciliation changes, disputes and linked VAT recovery evidence within the cancellation transaction. For an eligible draft, sent or supplier-exception PO, the existing cancellation action checks that there is no payable intent.

The transaction changes the PO and payable to `cancelled`, reduces the open payable to zero and records `obligation_cancelled` with the reason and actor. It preserves the original amount, settled amount and prior financial events. The controlled task is resolved and the audit links the cancellation to the financial event. A planned shipment remains visible for review. Before recording a shipment execution status or posting a dispatch, receipt or stock movement for damage, the server checks whether the linked PO was cancelled. The cancelled payable remains in history and is excluded from open payable reports. VAT recovery cannot be linked to the cancelled PO through the operational action.

Cancellation acknowledges any open supplier-payable alert. Its automatic task is cancelled before activation or resolved once work has started, including when someone previously acknowledged the alert. The alert and task remain in history. Other tasks linked to the alert keep their status.

### Importing a purchase-order receipt from Excel


For a normalized PO that has been sent or supplier-confirmed, open its workspace and choose **Import receipt**. This route is for a real warehouse receipt against existing PO lines; it is not a historical evidence import and does change on-hand stock after confirmation. Preview needs `purchase_order.read`, `purchase_order.write`, and `inventory.read`; confirmation additionally needs `inventory.write`.

The default director, purchaser, logistician and system-administrator roles can write inventory. Commercial directors, sales managers, accountants and technologists retain inventory viewing; adjustment and allocation controls are visible but disabled with an explanation. Inventory writing does not grant purchase-order access: the default logistician cannot import a PO receipt without the separate PO permissions.

For a manual adjustment, choose a catalog product and the movement type; products with no current stock are available for a first increase. Existing serial/batch rules apply. For allocation, choose a product with free stock, then its internal order number and eligible catalog line. The line quantity accounts for deliveries and outstanding reserves after releases; confirmation rechecks the current stock and demand. The manual product lookup and allocation order/line lookups show only product identity, unit, tracking and operational order reference, excluding customer identity, customer text and prices. Warehouse balances, movement-detail current balances and balance-backed allocation/PO-reversal selectors display the current same-tenant catalog product name. Movement descriptions remain as recorded. When the catalog product is unavailable, operational balances show its product ID. Catalog renaming is reflected on the next read; stock quantities and permissions are unchanged. Loading, failure, empty results and retry are shown explicitly in RU/EN/HE.

Upload one `.xlsx` workbook of at most 5 MB. Recognized RU/EN/HE headers select quantity, supplier code, internal SKU, serial and batch columns automatically; override a column letter only when the workbook uses another heading. Before ExcelJS sees the file, the service validates the archive directory and streams every compressed entry through hard actual-output limits; forged ZIP sizes cannot trigger an unbounded expansion. Quantities must fit Decimal(18,6), and inventory movements use the same Decimal(18,6) contract instead of Float. The preview resolves supplier codes only through links belonging to that PO's supplier and resolves internal SKUs only against products already present on the tenant-scoped PO. Every row is shown as **Ready**, **Unmatched**, **Duplicate**, or **Invalid**. No PO quantity or inventory movement is changed during preview. The source workbook, its hash, column mapping, row decisions, and audit event are retained as immutable evidence; normal deletion and retention purge are blocked.

Several rows can match the same serialized PO line when every row has quantity 1 and a distinct serial number. Reusing a serial, including in a different batch, is still excluded; repeated ordinary or batch-only rows remain duplicates. Confirmation checks the combined quantity against the remaining PO quantity and checks every active identity atomically.

An existing preview keeps its original row classifications. A new operation key with the same preview fingerprint returns that preview; to request a corrected preview, change the workbook bytes or the column mapping. Re-uploading identical bytes or changing the key alone does not recompute it. Applied-workbook deduplication remains stricter and follows the committed-result rule below.

The Excel preview classifies each included row by condition. Damaged goods go to quarantine. When mandatory inspection is enabled, every included row goes to quarantine. An inspection decision and its movement number are recorded separately.

Every public inventory-movement writer uses the same positive Decimal(18,6) validator before changing memory or starting persistence. Values with more than six decimal places or beyond the database range are rejected rather than rounded. A connected installation publishes the movement to its in-memory workspace only after the database create succeeds, preventing phantom cache rows after a persistence failure.

For one receipt covering the workbook, leave **Workbook rows** empty. When a load covers several customer orders, enter the worksheet row numbers for one order (for example, `2, 4, 5`), check the preview and confirm that group. Repeat with the **same original file** for the next group. Each partial receipt retains the full source attachment and identifies the rows posted to inventory. To split a single non-serialized row across orders, select its row number, enable **Split the quantity on one row**, and enter the part quantity and a distinct reference, such as the customer order number and part number. For a row of ten units, record six for the first order and four for the next. Confirmation checks the source quantity, PO line, unit, batch and condition against earlier parts. A reused part reference reopens the saved receipt, and the sum of all parts cannot exceed the source quantity. A serial number always identifies one indivisible unit.

In **Receiving document**, copy the actual receiver’s name, receipt date, carrier, customer name and customer’s order reference from the source. Leave unknown fields blank. Staff with `sales_order.read` can also search by order number or customer and select an internal sales order for this receipt. Confirm the storage location and acknowledge excluded rows. Reopen the PO’s **Receipt imports** history to check the source file, posted row numbers, document details, linked order, recording user and posting time.

Confirmation checks outstanding quantities under the PO lock and commits each group atomically. A retry of the same receipt returns its saved details. A changed header on an already confirmed import is rejected. A whole-workbook receipt retains the original file-level replay protection. Partial receipts can use disjoint rows from the same workbook. Whole-row overlap and over-allocation of split rows are rejected, including after reversal. In a partial receipt, an excluded row can be reviewed again in a later group with a corrected mapping. An inbound shipment and Excel receipt remain mutually exclusive. Serial and batch identifiers follow the posted movements and each serialized row receives one unit.

### Reversing an erroneous Excel receipt

Open the purchase order's **Receipt imports** section. Applied imports remain visible after reload without uploading the workbook again. The source download, posted quantities, movement links, serial/batch identities and any previous reversal remain available. Viewing requires `purchase_order.read` and `inventory.read`; reversal additionally requires `purchase_order.write` and `inventory.write`, independently of task permissions.

Choose **Reverse receipt** for the latest unreversed import, enter a reason and confirm the named workbook and whole quantity. The server checks current PO state and stock before withdrawing anything; being the latest import does not guarantee stock availability. The whole import is reversed atomically through compensating movements, exact received-quantity updates and retained reversal/audit evidence. The original workbook and movements stay unchanged. Reversal does not cancel the order, complete its task, reverse shipment receipts or reverse payments.

If the response is lost, use **Retry reversal** for the same submission. Its operation key and request stay unchanged. After success or replay, the UI reads fresh receipt history, PO state, permissions and inventory balances; the stored response of a replay is historical evidence, not a current stock report. A failed refresh remains visible and has a separate refresh action. Review the refreshed state before using **Cancel PO**. A reversed receipt remains part of the order's history and blocks supplier-confirmed cancellation. A reversal that restores an eligible `sent` PO with no payable intent can still be followed by a separate cancellation. A cancellation conflict leaves the successful reversal intact.

Older imports must be reversed in reverse application order. If stock was reserved, consumed, dispatched, quarantined or corrected, reconcile the physical stock and ledger before trying again. Both aggregate free stock and the exact serial/batch must allow the withdrawal. Unknown legacy pre-receipt state, ambiguous application order, contradictory evidence or incompatible later PO work blocks reversal and requires reconciliation; zero received quantity alone does not establish the prior status. The last reversal restores only a recorded or verified baseline. Re-uploading a reversed workbook still returns its original application with reversal evidence and cannot add stock again. The importer explicitly identifies that historical receipt as reversed, shows the reason and time, and links to the receipt history; an intentional corrected receipt uses a distinct corrected workbook through preview/confirm.

Supported business stock writers participate in the shared stock fence. Destructive seed/reset and administrator data-reset utilities are maintenance workflows outside this concurrency contract; they must not run concurrently with receipt reversal or other business stock operations.

### Recording a direct or historical trade

Use `/app/trade-records` when the source documents prove a real purchase that did not begin in Toplegen. This is the supported parallel route for historical backfill and exceptional direct purchases; do not create empty supplier inquiries, invented offers, or artificial awards merely to obtain a PO number. From the Purchase Orders list, **Record historical trade** opens this route with historical mode and the form already active.

Choose **Historical — already completed** for evidence-only backfill. Record the supplier, purchase document and date, currency and amounts, actual item lines, optional customer and sale document, Incoterm, carrier and tracking number, then upload the supplier invoice/order and the customer source document. The record is immutable operational evidence with normal attachment and audit controls. It intentionally creates no inventory movement, receivable/payable, shipment, task, sourcing event, or margin change.

Choose **Current direct purchase** when the purchase is active but began outside the sourcing workflow. The same source facts are preserved and the record is marked `needs_follow_up`; it still does not fabricate inquiry/offer/award records or silently move inventory and balances. Continue any required warehouse, finance, or canonical PO action explicitly. Carrier and tracking are first-class fields on the record, so an agent must include known values such as `UPS` and the shipment reference instead of hiding them in notes.

On an existing historical trade, choose **Move to Current**. The preview shows how many stock movements and balance entries the change will create (both zero under the Current follow-up rules). Enter the reason and confirm. Procurement and logistics can follow up immediately. The trade keeps its number, parties, lines, prices and attachments. Staff with procurement read and write access see the mode, reason, operator and time in **Mode change history**.

On a Current trade, a warehouse user with stock read/write access can choose **Record a linked stock movement** to open the usual inventory form with the trade number attached. Confirm the product, quantity, direction and tracking there. Finance users can separately record payments on the trade. **Return to Historical** checks for linked stock movements, including movements on explicitly linked shipments, balance postings and recorded payments. If any exist, the preview explains the refusal. The server checks again on confirmation. Free-text references to a trade in older warehouse notes do not establish a source link.

The internal API exposes `GET /direct-trade-records/:id/mode-preview` and `PATCH /direct-trade-records/:id/mode` to procurement staff with read/write access. Send the preview's `toMode` and `previewHash`, a reason and an `Idempotency-Key`. Reuse the same request and key after an uncertain response. A changed record requires another preview.

Create is protected twice: the browser locks the form before React can rerender, and the server replays a retry with the same `Idempotency-Key` instead of inserting a second record. Keep one key for the complete form attempt, including a retry after a lost response. A changed or newly generated key represents a new create operation; do not use another Create to correct an existing record.

The server also rejects a second live record for the same supplier invoice even when it arrives under a different idempotency key. A uniquely matching supplier display name and the supplier's company ID are treated as the same identity; if the name matches multiple companies or an older name-only record cannot be linked safely, select or resolve the intended supplier company instead of guessing. Legal names and aliases are not automatic identity keys. A confirmed duplicate response identifies the existing trade record, and the create form links to it without discarding the unsaved draft; an ambiguous response never links to a potentially unrelated record. Restoring a voided record is blocked while another live record occupies the same supplier invoice; resolve the duplicate first. A voided record still leaves the invoice number free for a correct replacement.

If an incorrect or duplicate record already exists, a user with `purchase_order.write` can open it and choose **Void record / Аннулировать запись**. Read-only users see the retained evidence but never see the mutation control. Enter a specific reason, preferably naming the authoritative record. Void never deletes the row, attachments, source links, or audit evidence. It records the reason, actor and timestamp, removes the record from the default working list and operational totals, and remains visible through **Show voided records**. The tenant-and-actor-scoped idempotency ledger hashes the normalized record id and reason: retrying the same Void with the same key returns the original result, while reusing that key for another record or reason returns `409`.

The tenant API and remote MCP expose list/get/create/void for this route at `/api/v1/direct-trade-records`. Create and Void require `purchase_order.write` and an `Idempotency-Key`; reads require `purchase_order.read`. Purchase amounts (goods, additional cost, total and line purchase prices) are returned only to actors with `pricing.cost.read`, on every internal and external direct-trade route; others get `null` and the sale side unchanged. Search and its row/count totals follow the same authenticated cost permission: hidden purchase totals/goods amounts cannot match `q` without `pricing.cost.read`; visible sale amounts, invoice references and native supplier names remain searchable. Service-principal search stays customer-only even with cost permission. Client query flags cannot widen this scope; the native global search forwards the authenticated actor and does not format protected numeric amounts. `includeVoided=true` is explicit and defaults to false. A source Inbox message can be linked by `sourceMessageId`/`sourceThreadId`, and an existing company activity can be referenced by `sourceActivityId`.

The register is paginated by the server. Its page count uses the response-wide `total`, never the number of rows in the current page. By default the client requests only live records. The same response also returns `voidedTotal` for the active search/mode filters, so **Show voided records** can state exactly how many rows are hidden without a second register load and without letting voided rows consume live-page slots. The page and both totals come from one repeatable-read database snapshot, and every supported sort includes a stable record-ID tie-breaker so offset pages do not reshuffle equal values. An older response that lacks `voidedTotal` remains readable, but the client omits the unverified hidden count rather than displaying a guess.

### Recording supplier commitment

Use **Record sending** only after payment terms and Incoterm are complete. Record the real channel, supplier contact, occurrence time, external message/reference ID and an optional note. Toplegen preserves that evidence and keeps one controlled Task waiting for the supplier.

Use **Record confirmation** to enter the confirmed quantity for every line, the supplier's payment terms, Incoterm and expected ship date, plus the inbound evidence. A complete confirmation with unchanged terms creates exactly one payable intent in the PO currency and emits the existing `new_payable` accountant alert. Repeated or concurrent confirmation cannot create a second payable. Reordering the same confirmed line quantities preserves the same confirmation evidence and does not create another payable; changing the retained quantities, payment terms, Incoterm or expected ship date returns `409` and requires the existing explicit amendment flow.

Partial quantities, changed terms and supplier non-response remain visible supplier exceptions. Changed terms require an explicit acceptance before they can become authoritative. **Amend PO** creates a new revision with a reason; **Cancel PO** requires a reason and resolves its controlled Task. A failed audit or persistence write rolls the whole operation back, leaving the previous state intact.

The coverage table on every normalized PO explains each source sales-order line: required, unsourced, ordered, supplier-confirmed, changed, received and still outstanding quantities, with links to every contributing PO. Receipt remains a Logistics/Inventory action; procurement status cannot be forced to received through the legacy generic status endpoint.

### Linking PO to Sales Order

Normalized award-backed POs keep direct database links to the source sales order, demand group, demand item, award, offer line and product. Legacy POs may still expose `linkedOrderNo`, but new procurement flow does not rely on that free-text field. Landed costs added to the PO flow into the margin calculation for the linked sales order.

---

## How to add landed costs to a Purchase Order or Shipment

**When**: You need to add freight, customs, insurance, or other costs to properly calculate actual margin.

Go to the Purchase Order or Shipment. Find the **Landed Cost** section.
Click **Add entry**.

Fill in:

- **Cost type**: freight / customs / insurance / handling / other
- **Amount** and **currency**. Both landed costs and the remaining balance on a settlement accept `12,50` or `12.50` for twelve and a half currency units. Grouped amounts such as `1,234.50` and `1.234,50` are also accepted. A single comma before three digits groups thousands, so `1,234` means 1234.
- **Distribution method**:
  - `equal` — split equally across all lines
  - `by_value` — split proportionally by line value
  - `by_weight` — split proportionally by weight (requires weight data on lines)

The system resolves the authoritative PO/shipment number and normalized source lines itself; a client-supplied display number is not trusted. One idempotent operation stores the entry, per-line allocations, the exact FX evidence used for base-currency conversion, audit history, and the refreshed sales-order margin snapshot. Native- and base-currency cents use deterministic largest-remainder allocation, so persisted line totals always reconcile exactly to the entry total even when FX rounding differs per line.

If `by_weight` or `by_value` has no usable basis, the system falls back to `equal` and shows the reason. If the required FX rate is missing, the native-currency entry remains recorded but base landed cost and dependent margin stay **Unavailable**; the system never substitutes zero or a 1:1 rate. Voiding an entry keeps its allocations and audit trail instead of deleting financial history.

---

## How to use warehouse forms on narrow screens

On the inventory page, manual adjustment and allocation forms expand beneath their action controls and reflow to the available width. Wide movement columns scroll inside the table; the surrounding page and navigation remain within the viewport. The shared header search keeps a single-line trigger, with the existing search dialog and keyboard shortcut. These layouts support RU/EN/HE, including Hebrew RTL; stock permissions and submission rules are unchanged.

## How to manage a Shipment

**When**: Supplier-confirmed goods must be received or allocated stock must be delivered to a customer.

Go to `/app/shipments`.

### Inbound flow

1. Create an incoming shipment from a PO in `confirmed_by_supplier`, `in_transit`, or `partially_received` state. The system uses normalized confirmed PO lines; it does not accept an uncommitted free-form quantity.
2. Post supplier dispatch for the selected shipment line. Partial dispatch leaves the remaining quantity available.
3. Post warehouse receipt only up to dispatched quantity. Receipt creates on-hand stock and updates the PO in the same transaction.
4. Report shortage when a dispatched quantity will not arrive. The short quantity becomes explicit replacement demand and may be placed on a new inbound shipment for the same PO line.
5. Report damaged received quantity to move it from free on-hand stock to quarantine.

### Allocation and outbound flow

1. Go to `/app/inventory-movements` and choose **Allocate stock**. Select a product with free stock, a confirmed customer order, its exact product line, and a quantity.
2. Return to `/app/shipments` and create an outgoing shipment from that customer order. Only unshipped allocations can become shipment lines.
3. Post customer dispatch from allocated stock, then post one or more customer deliveries. Partial delivery keeps the remaining quantity and next action visible on the order and shipment.
4. When all quantities are complete and all discrepancies are resolved, close the shipment. Normalized shipment status is derived from movement events and cannot be manually changed to an arbitrary state.

### Controlled exceptions and retry safety

- **Hold / Release** blocks one shipment line until the operational reason is resolved.
- **Damage, shortage, and document discrepancy** create explicit open exception records, controlled work, alert and audit history. Closure is blocked while any discrepancy remains open.
- Every create, allocation, movement, hold and discrepancy command requires `Idempotency-Key`; retrying the same request returns the committed result without duplicate stock or shipment movement.
- Normalized mutations may include `expectedRevision`; stale screens are rejected instead of overwriting later work.
- `shipment.write` controls shipment movement; source creation and discrepancy handling also require `tasks.write`; allocation requires `inventory.read` and `shipment.write`.

---

## How to set up pricing rules

**When**: You want to control how quotation prices are calculated automatically.

Go to `/app/settings/pricing` (or Settings → Pricing Rules).

### Rule types

- `markup_pct` — add a percentage on top of cost price (e.g. 25%)
- `fixed_margin` — target a specific gross margin percentage
- `fixed_price` — set a price directly, ignoring cost

### Rule scope (priority order, highest first)

1. **client** — applies to one specific customer company
2. **manufacturer** — applies to all products from one manufacturer
3. **category** — applies to a product category
4. **global** — applies to everything

The most specific matching rule wins. If a client rule and a global rule both match, the client rule applies.

### Approval thresholds

Go to Settings → Approval Rules.

- **min_margin_pct** is the default quotation margin floor. Each awarded supplier’s configured floor takes precedence for its share of the line. If the line margin falls below any applicable floor, the quotation needs approval before sending. The delivery service checks the current policy again when it reserves a send. Catalog edits remain independent.
- **price_change_approval_threshold_pct** — price changes after order confirmation above this % require approval

### Quotation approval safety contract

- A sales manager may prepare a quotation and request approval, but cannot decide it unless an administrator explicitly grants its role `quotation.approve`.
- Approval authority is determined by the resolved `quotation.approve` permission, including permissions assigned through configurable custom roles; the server does not hard-code approver role names. The default catalog grants this permission only to `system_admin`, `director`, and `commercial_director`.
- Every request, approval, or rejection must name the exact current revision and include an `Idempotency-Key`; an approval request must also include the SHA-256 `revisionSnapshotHash` returned by the loaded workspace. If the content changed while the operator was reviewing it, the server rejects the request with `409` before changing approval or audit state. Retrying the same command does not create another transition or audit event.
- Optional approval and decision reasons are plain text only, limited to 1000 characters; HTML, control characters, and oversized payloads are rejected before timeline or audit persistence.
- The approval record freezes the requester, reviewer, timestamps, reason, policy snapshot, revision number, and a hash of the commercial revision content.
- The requester cannot approve or reject their own request. A stale revision or changed commercial content must be submitted again.
- Rejection requires a reason and returns the revision to draft. A quotation that requires approval can be sent only while the approval still matches that exact unchanged revision.
- Quotation state, approval operation, and audit event commit in one database transaction. If persistence or audit fails, the visible state remains unchanged.
- The quotation page shows the server-recorded revision, requester, request time, reason, frozen commercial context, reviewer, and decision reason. A sales manager sees the request action but no decision controls; authorized approvers see approve/reject only for a pending request, and a requester with approval authority sees an explicit self-decision block.
- The browser creates one operation key per intentional request/approval/rejection and keeps it across a lost response or reload. Retrying the same action reuses that key; changing the revision or rejection reason creates a new operation identity. Send controls stay blocked until the server reports approval for the exact current revision.
- Quotation rows are mutated only through `PATCH /quotations/:id/rows` with the loaded revision id/no, base snapshot hash, ordered rows, and `Idempotency-Key`. The former public `PATCH /quotations/:id/lines` mutation is retired and returns `410 QUOTATION_ROWS_ENDPOINT_REQUIRED`; it never falls back to an unsafe last-write-wins save.

---

## How to connect email (Google, Microsoft 365, or SMTP/IMAP)

> **Implementation state (U25 engineering):** one OAuth-first surface manages personal and organization mailboxes. Google and Microsoft 365 are primary; protected SMTP/IMAP is collapsed under **Other mail server**. Organization read/send/manage grants are independent, every email-dependent business flow requires an explicit currently authorized sender, legacy credential readers are disabled/scrubbed, and supported backup/restore is credential-free with forced reauthorization. Northwind Supply production registrations and controlled non-human live-provider smoke remain rollout prerequisites before final employee UAT.

Once an authorized operator explicitly links or converts a captured email into an RFQ, supplier response, revision, or other controlled business record, that normalized record and its retained evidence follow the corresponding RFQ/procurement/task permissions rather than the live mailbox grant. This preserves operational history after grant revocation. It is not a raw-mail bypass: direct Inbox text, drafts, transport metadata, and user-facing inbound-attachment downloads remain behind the connector boundary; system-only evidence readers are callable only from the controlled workflow that already owns the derived record.

The API runs the provider-neutral Inbox sync once per minute. It discovers only active readable connectors outside tenant request scope, then enters the connector's explicit tenant context and delegates each mailbox to the generation-fenced coordinator. The coordinator owns the single `INBOX` lease, durable capture-before-checkpoint rule, provider cursor, health transition and credential-generation fence; overlapping scheduler ticks and per-connector failures cannot start an unleased second pull or stop other eligible mailboxes. Gmail history is an event log, so a message may be moved out of Inbox before its event is read. Such a message is skipped only after current metadata proves that it no longer has the `INBOX` label, and the durable cursor advances to later mail. A malformed message that is still in Inbox remains a visible fail-closed error.

On `/app/companies`, use **All**, **Customers**, or **Suppliers** to filter the full tenant company list on the server. Search, sort, pagination, and the selected role filter remain compatible; a company with both roles appears in both filtered lists. Shared links may use either canonical `?q=` or the legacy `?search=` alias; the server normalizes `search` to `q` without dropping the role, sort, page, saved-view, or other query state.

**When**: You want incoming emails to appear in your Inbox and send quotations by email.

An employee connects a personal work mailbox under **My Profile → My email**. An administrator connects company mailboxes during **Setup → Integrations** or later under **Settings → Email**. Skipping setup leaves email visibly **Not ready** and does not prevent the rest of onboarding; email-dependent actions remain blocked until a mailbox is connected.

The first readable activation establishes an immutable inbound cutoff. Mail received from that moment onward is processed automatically. Earlier mailbox history is not captured, classified, or sent to AI until a connector manager explicitly chooses **Process earlier mail** and confirms the AI-budget warning. Historical processing uses its own durable cursor and runs once in the background; reconnect, credential rotation, worker restart, and repeated confirmation do not reset either cursor or create a second import. The settings card shows queued, running, completed, or retryable failed state and the processed count.

Upgrade cleanup preserves legacy pre-cutoff messages and evidence but changes only their exact `inbox-ai-classifier` / `provider_error` outcomes to `history_deferred` and cancels the associated automatic open task. Nothing is reclassified merely because the release was installed. After explicit history opt-in, each deferred capture is resumed only when the provider actually replays that message; its canceled task can then be reactivated through the normal controlled-work path.

**Google:** Choose personal or organization ownership before authorization. The confidential Toplegen callback returns to the exact Setup, Email Settings, or My Profile context and shows a focused success, cancellation, denial, expiry, mismatch, or retry state. The browser never receives or exchanges the provider authorization code itself. Google organization mail requires authorization of the actual functional Workspace mailbox; Google Groups and domain-wide delegation are not supported.

**Microsoft 365:** Personal authorization targets the signed-in mailbox. Organization authorization requires the exact shared or user mailbox address before redirect and stores it separately from the authorizing employee. The installation accepts only its configured Entra tenant and callback. Exact Exchange `Send As`/`Send on Behalf` behavior is proven by the controlled U25 live-provider smoke, never by a side-effecting setup probe.

**SMTP/IMAP fallback:** Use this only when OAuth is unavailable for the mailbox provider. SMTP and IMAP logins must be email addresses and must match the declared sender address; an installation-owned verified-sender mapping is required before non-email usernames can be supported. Public servers must use SMTP 465 with implicit TLS or SMTP 587 with required STARTTLS, plus IMAP 993 with implicit TLS; TLS 1.2 or newer and a valid hostname certificate are mandatory. The server checks every A/AAAA/CNAME answer before each connection, pins the approved IP while preserving hostname verification, encrypts the passwords in the shared mailbox vault, and never returns them after save. Reauthorization can rotate credentials for the same immutable server/account identity; a different endpoint or login requires a new connector. Incoming MIME is decoded as a bounded stream: attachment count, per-file and aggregate limits are enforced while payloads are held in temporary server custody, then the payload is removed after durable capture or quarantine. Installation-owned private servers need an exact operator allowlist. Gmail and Microsoft users should prefer OAuth instead of app passwords.

Disconnect immediately fences read/send work, revokes grants and leases, and retains connector identity, captured messages, delivery evidence, and links. Google uses a bounded encrypted revocation job; success disconnects, while outage/expiry becomes an explicit provider action and destroys retry escrow. Microsoft requires explicit provider-side revocation acknowledgement because front-channel logout does not revoke delegated refresh tokens. SMTP/IMAP disconnects locally and a compromised app password must be changed at the provider. Historical Gmail/SMTP credential rows are scrubbed, write-blocked and no longer read by runtime; immutable aliases preserve only history resolution.

**Shared corporate mailbox:** An administrator grants **Incoming mail**, **Outgoing mail**, and **Manage** independently to a person or role. Removing a grant immediately removes new Inbox/sender access without deleting already linked operational history. Microsoft retains the delegated authorizer and exact shared target as different identities, allowing another authorized administrator to reauthorize the same durable connector without changing its mailbox identity.

If the Connect button is unavailable or reports that the provider is not configured, contact the installation administrator. The exact provider client and callback must be configured for this Toplegen installation; the browser cannot override them.

Operational replies from Inbox, generic compose, quotation and supplier-inquiry delivery, shipment notices, and email notification rules use the single outbound gateway. The sender must explicitly select a ready personal identity or a granted organization identity; the system never silently substitutes another mailbox. Each queued operation snapshots the actor, connector identity and generation, grant/capability version, and owning workflow reservation, then reauthorizes them immediately before provider I/O. Revocation or version drift blocks the call. A `failed_before_submission` result may be retried; `outcome_unknown` must be checked with the original provider identity and is never resent automatically.

To start a conversation that is not yet tied to an RFQ, order, claim, or another business object, open `/app/inbox` and choose **New email**. Enter the recipient, select one of the personal or granted organization sender identities, add a subject and message, then submit it through the same communication policy. Toplegen creates a standalone Inbox thread without a fake operational link; the thread can be linked to a real business object later. Repeating a lost-response submission with the same operation key reopens the same result instead of creating or sending a duplicate.

Automatic shipment-status transitions do not send customer email because no employee is present to choose and own the sender identity. Use **Notify customer** on the shipment and explicitly select the mailbox. That action keeps one `Idempotency-Key`, stable RFC Message-ID, identity/authorization snapshot, and durable delivery reservation. If provider acceptance cannot be proven, the result shows **outcome unknown** with the Message-ID and every new-key attempt for the same shipment/channel/recipient stays blocked even if another sender is selected; concurrent requests share the same active-scope fence and never become a blind retry. Non-email status channels may still run automatically. Background notification rules run in a detached system dispatch context and use only their configured employee and organization mailbox after the gateway reloads the employee's current active state, roles, permissions, and mailbox grant immediately before provider access.

An **Internal note** never crosses the external transport boundary and does not replace the customer-facing conversation preview. The browser keeps one operation key across a lost response or rapid repeated submit; the note, author identity, and audit event commit together, so a retry cannot create a duplicate and a persistence failure cannot leave a UI-only note.

The configured communication policy decides the result:

- **Read only** blocks both external preparation and sending.
- **Draft only** saves a linked draft in Inbox and never sends it externally.
- **Approval required** saves the exact revision for a user with `communication.approve`; any edit invalidates the approval.
- **Autonomous** allows the scoped role/channel/action/risk combination to send without a separate approval.

Configure this matrix under `/app/settings/messenger`. Empty policy scope uses the safe default; it must not be treated as permission to send.

---

## How to connect Telegram bot

**When**: You want customers or staff to send messages via Telegram.

Go to `/app/settings/messenger`.
Create a bot via @BotFather in Telegram. Copy the Bot Token.
Paste the token in the **Bot Token** field. Click **Save**.

For an employee using the shared bot, an administrator must link that person's Telegram user ID to the employee in **Settings → Messenger**. There is no self-service verification code or deep link yet. An unlinked chat receives a connection instruction, not company information. Once linked, `/start` explains the connection, supported use and notification purpose; `/help` and unknown commands show the available commands. `/status <order or RFQ number>` looks up a record only within the linked organization. The tenant bot uses the organization's default language; the shared employee bot uses the employee language preference when available (RU/EN/HE). An active customer-portal recipient of the shared bot is told that portal notifications are one-way; a reply is not accepted as an operational instruction.

The shared bot cannot choose between two active organization links for the same Telegram ID. In that case it refuses the message and asks an administrator to leave one active link; it does not read or write either organization's records. The supported self-hosted profile is one company per installation, not multiple tenant bots routed through one Telegram webhook.

The installation must also define a public HTTPS `TELEGRAM_WEBHOOK_URL` and a separate `TELEGRAM_WEBHOOK_SECRET`. This independent secret is sent to Telegram during webhook registration and then verified against `X-Telegram-Bot-Api-Secret-Token` on every incoming request. The saved bot token is encrypted at rest and is never returned by the settings API. A replacement credential and its accepted webhook URL are persisted together only after Telegram accepts registration; a rejected replacement leaves the working credential unchanged.

Incoming Telegram text appears in Inbox automatically. Voice, photo, and file updates are captured with their explicit content type and become a visible clarification/unsupported state when no controlled extraction is available; they do not disappear or silently become text. Provider retries are deduplicated before a business action is created.

To reply from a linked Inbox conversation, select Telegram in the composer or use its active chat binding. Email and Telegram attempts, authorship, approval, operational links, and old disabled bindings remain in the same conversation. WhatsApp/Max company-channel metadata may still be used by legacy notification rules, but they are not supported U7 operational-send transports.

---

## How to set the communication language for a client

**When**: You want documents (quotations, sales orders, shipment notices) and notifications to be sent in the client's language, not the operator's UI language.

Go to `/app/companies` → open the company → click **Edit**.
Set the **Communication Language** field (RU / EN / HE).

Optionally, set a per-contact override: open the contact → click **Edit** → set **Communication Language**.

**Priority order** when generating a document:

1. Operator's explicit language choice in the Generate dialog
2. Contact's communication language (if set)
3. Company's communication language (if set)
4. Tenant default document language (Settings → Company)

The document language is **never** derived from the operator's UI language.

---

## How to set up communication channels for a client

**When**: You want to send order updates, payment reminders, or other notifications to a customer via Telegram, WhatsApp, or email.

Go to `/app/companies` → open the company → scroll to **Communication Channels**.
Click **Add channel**.

Fill in:

- **Platform**: Telegram / WhatsApp / Max / Email
- **Identifier**: chat ID (Telegram), phone number with country code (WhatsApp), email address
- **Label**: optional description (e.g. "Main buyer", "Logistics")
- **Capabilities**: what can be sent via this channel
  - `order_status` — order status changes
  - `rfq_reply` — quotation replies
  - `rfq_incoming` — new RFQ from customer
  - `payment_due` — payment reminders
  - `general` — general notifications

Use **Disable** to temporarily stop notifications without deleting the channel.

---

## How to process a Claim

**When**: A customer reports a defect, shortage, or delivery error.

Go to `/app/claims`. Click **+ New claim** or open an existing one.

### Status flow

`open` → `under_review` → `accepted` or `rejected` → `resolved`.

An open claim can also be rejected directly. `resolved` is terminal; there is no separate `closed` status.

### Actions

- Take an open claim into review.
- Accept or reject a claim under review; add the decision reason. An open claim may be rejected without entering review.
- Finish an accepted or rejected claim with a reason; its status becomes `resolved`.

Only users with `claim.write` can submit these actions. The detail page shows actions for the current status and reloads authoritative state after saving. If another user has changed the claim, reload before making a new decision. After an uncertain response, check the current status instead of submitting a different decision. The status controls do not post inventory returns or create compensation/replacement documents; those workflows remain separate.

The Claimed items subtotal covers priced items only. An empty or zero item price means the price was not entered: the line shows **price not entered**, a subtotal that leaves such lines out carries the warning **K of N without a price: total is incomplete**, and when no item is priced the subtotal reads **prices not entered** instead of zero. The parent claim amount is never substituted. Different or unknown line currencies cannot be combined into one total; the page reports that the subtotal is unavailable. The parent claim amount remains separately labeled. Current UAT closure and release state: [BUG-223 / BUG-037 verification](../tasks/verification/2026-10-13-claims-uat-closure.md).

Integrations using the legacy acceptance request with `postInventoryReturn=true` still record the claim decision, timeline, audit and associated stock movements atomically. Customer goods received under a claim enter quarantine. A supplier return uses the available-stock checks. A line without a linked product records the absence of a movement. For partial customer receipts or lines that require a shipment source or tracked identity, use the physical-receipt action in the Claims workspace. The original atomicity contract is documented in [BUG-037](plans/2026-10-14-bug-037-inventory-atomicity.md).

Claims appear in My Work panel as `CLAIM PENDING` tasks.

---

## How to process a Trial (sample shipment)

**When**: You send product samples to a customer for testing before a full order.

Go to `/app/trials`. Click **+ New trial case**.
Fill in: customer, products, quantities, expected return date.
The trial list shows column headings, case status, and issue/due dates in the selected interface language (Russian, English, or Hebrew). Sorting still uses the underlying case data rather than the translated status label.

### Status flow

`open` → submit report (`submit_report`) → resolve outcome (`resolve_outcome`) → convert or return

- **Submit report** — record the customer's test results.
- **Convert to sale** — create a Sales Order directly from a successful trial.
- **Return from trial** — record that samples were returned.

---

## How to manage Balances (AR/AP)

**When**: You need to track what customers owe you (AR) or what you owe suppliers (AP).

Go to `/app/balances`.

### Actions on a balance entry

- **Settle** — apply an amount up to the current open balance and record an immutable ledger event. Repeating the same operation key does not apply the amount twice.
- **Reschedule** — move the due date.
- **Follow-up** — log a collection contact (call, email, meeting).
- **Confirm match** — match supporting evidence to a specific balance entry.
- **Open discrepancy** — record what does not reconcile, the responsible owner, revision, and later the evidence-backed closure decision.

AR/AP entries are source-backed: a confirmed customer order creates receivable intent, a fully supplier-confirmed purchase order creates payable intent, source fiscal documents link invoices/receipts, and a credited return reduces the relevant balance. These transitions and retries must not create duplicate obligations or payments.

The **Liquidity and VAT recovery** panel keeps bank/cash source, currency, capture time and freshness visible. Raw liquidity requires `balances.read`. A missing account snapshot, FX rate, or VAT amount is shown as **Unavailable**, never as zero; an API/database failure is shown as a load error and is not presented as an empty dataset. VAT recovery accepts only a supplier fiscal document and advances from calculated/claimable through submitted, confirmed, expected, and received with mandatory revision checks on updates while preserving source linkage, freshness, and evidence.

Overdue balances (due date < today) appear highlighted and create alerts.
They also appear in **My Work** as `PAYMENT DUE` tasks.

---

## How to import a supplier price list

**When**: A supplier sends you an Excel or CSV price list and you want to update your catalog pricing.

Go to `/app/price-lists/upload`. For a tiered supplier price, choose either quantity and price column pairs or one row per tier for the same supplier SKU. Map the columns and select the method the supplier specified. The first tier supplies the base unit price. All rows for one SKU share a currency, validity period and ordering conditions. An invalid tier keeps that SKU out of the import. Saved mappings, queued jobs and unmatched products preserve the selected method and thresholds. Importing a single price replaces the previous schedule.

1. Click **Choose file** and select an `.xlsx` or `.csv` file (up to 10 MB).
2. Map columns: which column contains the product code, description, price, etc.
3. The column mapping is saved per supplier — next time it loads automatically.
4. Click **Import**. The upload is streamed to a server-owned disk artifact and returns a durable queued job (`202`); the page polls its status and shows processed/total progress. Files larger than 1 MB are not previewed in browser memory. A worker leases the job, resumes from 1,000-row checkpoints after restart, and makes at most three visible attempts.

Mapping uses row numbers from 1 to 100,000 and columns A through XFD. Currency accepts either a one/two-letter column or a fixed three-letter code such as USD, EUR or ILS. Admission bounds CSV fields and the actual XLSX archive/model before queuing: at most one million populated fields/cells, merged or named-range cells and auxiliary model elements; archive expansion is bounded to 100 MiB, 2,000 entries and a ratio of 100. Invalid stored jobs fail once and remove only their owned artifact. Quoted CSV, BOMs, Unicode filenames and native XLSX containers keep their existing behavior; the advertised legacy XLS extension does not establish support for a genuine CFB XLS file.

The importer first verifies that the supplier belongs to the active organization, then matches the supplier code against that supplier's product links. Batches write only tenant/import-scoped staging prices and the durable **Unmatched items** queue. One final fenced transaction promotes all staged prices into live supplier links, activates the import, and makes the prior active import stale. A terminal parse/database failure removes staging and unmatched rows without changing live prices; queued or processing jobs cannot be archived and lose their artifact. Stream interruption and file-limit rejection remove partial disk files.

The unmatched screen:

- receives the supplier context from the import instead of asking the operator for a company UUID;
- loads 50 items per page and shows a database-filtered total, so a large catalog is never rendered in one browser response;
- filters unmatched rows on the server by supplier code or name with stable pagination;
- supports Russian, English, and Hebrew/RTL;
- can link a row to an existing catalog product or create and link a new product; product creation and unmatched-row claim commit in one transaction.

Migration 84 uses an expand/contract window: normalized rows are authoritative for pagination, while `unmatchedJson` is dual-written so the immediately previous API image can still read and process the queue during an image-only rollback. A later migration may remove the compatibility copy only after that rollback window closes.

The reproducible PostgreSQL 16 acceptance fixture imports and matches 20,000 CSV rows under a 30-second environment limit. Current local evidence completed the fully matched import in 1.267 seconds and a fully unmatched import, including normalized rows plus rollback copy and a 50-row page read, in 5.797 seconds. Separate comparison evidence built a 100-item × 5-supplier matrix (500 cells) on PostgreSQL 16 in 61 ms while resolving each distinct FX pair once. Production-standalone browser dogfood queued and completed a four-row Rhine Tools import with three matches, one searchable unmatched row, zero residual staging rows, and atomically updated EUR prices. These numbers describe the tested environment, not a production SLA.

---

## Copying operational tables to spreadsheets

When copying or exporting line-item, quotation, or procurement-comparison tables to a spreadsheet, descriptions that begin like formulas are emitted as text so they cannot run as spreadsheet commands. Ordinary signed quantities and prices stay numeric text. The original values are restored when the protected TSV is pasted back unchanged into Toplegen; external spreadsheet programs may transform their clipboard representation, so verify a round-trip before relying on it as the source record.

---

## How to import companies and products from Excel

**When**: Initial setup — you have existing data in Excel and want to load it into the system.

Go to `/app/settings/migration`.

**Order matters**:

1. Import **Companies** first (customers and suppliers)
2. Import **Products** second (needs companies for supplier links)
3. Import **Balances** last (needs companies for linking)

Each import accepts .xlsx files up to 10 MiB. Missing files, invalid column mappings and malformed or excessive workbooks are refused before any row imports. A small file can still be refused if its expansion or worksheet structure exceeds the import limits. Errors in individual rows are skipped and logged — a single bad row does not stop an admitted import.

Companies require mappings for name and role; products require name and base unit; balances require company, kind, amount and due date. Optional blank mappings remain unmapped. An unmapped balance currency keeps ILS and an unmapped reference keeps the existing empty reference behavior. Correct a refused file or mapping before retrying.

---

## How to generate a Quotation document (PDF)

**When**: You need a formatted PDF of the quotation to send to a customer.

Open the quotation. Click **Generate**.
Generating requires `quotation.manage`; listing, previewing, and downloading the result require `quotation.read`. Quotation documents do not expose the generic **Mark as sent** action: they become sent only through the durable **Delivery** workflow, which requires both `quotation.manage` and `email.send` and records the actual email attempt.
Select:

- **Document type**: Quotation / Specification / Invoice
- **Language** (optional): leave blank to use the client's language automatically, or select RU / EN / HE to override

The language is resolved automatically in this order: contact preference → company preference → tenant default. The document title adapts to the language (КП / QT / הצ״מ etc.).

The system fills in your company details (from Settings → Company) and customer details automatically. Generation freezes the exact quotation revision, language, customer/company details, lines, totals, terms, notes, preparer, timestamp, and document version before exposing the result.

The server stores both a sandboxed HTML preview and a real immutable PDF artifact. Select **Download PDF** to obtain the persisted file; **Open / Print** opens the HTML preview. If PDF persistence fails, the document is not added to the list and the quotation remains recoverable for another generation attempt. Re-generating creates a new version and never rewrites the previous revision-bound artifact.

The HTML preview is generated from a Handlebars template. The PDF uses the controlled RU/EN/HE print layout and embedded Unicode fonts so the downloadable artifact is reproducible on a self-hosted installation.

To customize the template: go to `/app/document-templates`.

Linked-document metadata follows the permission of its parent entity. `dashboard.read` permits listing, but changing a linked document's status, title, or file count requires `rfq.write`, `quotation.manage`, `sales_order.manage`, `shipment.write`, `balances.write`, or `purchase_order.write` according to the linked entity type. Unknown entity types are denied by default, and the permission check runs before persistence or audit creation.

---

## How to generate a Sales Order Confirmation document (PDF)

**When**: The customer has confirmed the order and you need to send them a formal sales order confirmation document.

Go to `/app/sales-orders`. Open the order.
Click **Generate**.
Select the language (RU / EN / HE).

The system creates a Sales Order Confirmation PDF using the template configured at `/app/document-templates`.

The document is pre-filled with:

- Your company details (from Settings → Company)
- Customer details
- Order number (`{{orderNo}}`), payment terms (`{{paymentTerms}}`), incoterm (`{{incoterm}}`)
- Order line items (`{{lines}}`)

To customize the template: go to `/app/document-templates` → select "Sales Order Confirmation" and the desired language.

The HTML preview uses the same Handlebars template system as quotations. The persisted PDF uses the controlled print layout and immutable generation snapshot.

---

## How to generate a Shipment Notice document (PDF)

**When**: Goods are being dispatched and you need to send the customer a formal shipment notice with logistics details.

Go to `/app/shipments`. Open the shipment.
Click **Generate**.
Select the language (RU / EN / HE).

The system creates a Shipment Notice PDF using the template configured at `/app/document-templates`.

The document is pre-filled with:

- Your company details
- Shipment number (`{{shipmentNo}}`), transport mode (`{{mode}}`), carrier (`{{carrierName}}`)
- Origin location (`{{fromLocation}}`), destination (`{{toLocation}}`)
- Estimated departure (`{{etd}}`), estimated arrival (`{{eta}}`)
- Cargo line items (`{{loads}}`)

To customize the HTML preview template: go to `/app/document-templates` → select "Shipment Notice" and the desired language. The persisted PDF uses the controlled print layout and immutable generation snapshot.

**Note**: document generation works regardless of shipment status. You can generate a shipment notice at any stage of the shipment lifecycle.

---

## How to set up QuickBooks account mapping

**When**: You export data to QuickBooks and want the CSV to use correct account codes from your Chart of Accounts.

Go to `/app/settings/qb-export`. Find the **Chart of Accounts / Account Mapping** section at the top of the page (above the CSV download area).

Enter the numeric account codes from your QuickBooks Chart of Accounts for each field:

| Field                  | What it maps to                          |
| ---------------------- | ---------------------------------------- |
| Sales Revenue          | Income account for sales (e.g. 4000)     |
| Accounts Receivable    | AR account (e.g. 1200)                   |
| Cost of Goods Sold     | COGS account (e.g. 5000)                 |
| Freight & Landed Costs | Freight/customs account (e.g. 5010)      |
| Accounts Payable       | AP account (e.g. 2000)                   |
| Customer Deposits      | Deposits/prepayments account (e.g. 2100) |

Click **Save**. From this point on, all CSV exports automatically use these account codes.

**If not configured**: the CSV export still works, but uses generic labels. You will need to manually map accounts in QuickBooks each time.

**Fault isolation**: wrong account codes only break the CSV export. Everything else in the system — orders, shipments, balances — continues to work normally. Fix the codes and re-export if needed.

---

## Follow a nonconformity through verification

In **My Work**, create a task and select the **Corrective action** process, or open an assigned manual task and choose **Start a nonconformity review**. Choose a claim, inventory movement or support ticket by typing part of its number, customer, product or ticket subject, as applicable. Select the matching record from the suggestions. The form sends its stable ID, and the corrective-action history shows the resolved reference. From a movement or support ticket, use its corrective-action section. From a claim, create a linked task. For an audit finding or software defect, enter the reference to the original record. The source keeps its own status.

1. Record the immediate correction and the consequences for the customer, including an explicit finding if no impact was observed.
2. Decide whether further action is needed. If the correction was sufficient, record why and close the assessment. Otherwise record the cause, the search for similar cases, the action taken, a measurable criterion and the verification deadline. The existing task assignee owns follow-up.
3. At verification, record the evidence actually observed against the criterion. An effective action closes the task. Insufficient observations keep it open with a new deadline. If the problem persists, enter the next deadline, revise the measure, and verify it again. The latest observation appears beside the deadline. When the assignee revises the measure, the form uses the date the reviewer set. Previous decisions and observations remain in the task history.

The human assignee or a human work overseer (`tasks.oversee`) records verification and the decision that no further action is needed. Both require `tasks.write`. For a claim, stock movement or support ticket, the reviewer needs current access to the original tenant record; a missing source or withdrawn permission leaves the task open. Restore legitimate access or reassign the task to an authorized reviewer. For a software defect or external audit, open the original record and confirm that you reviewed it. Programmatic clients provide `sourceReviewed: true` for that decision. External access is attested by the reviewer.

Filter the My Work register by **Corrective action** and status to find open, overdue or completed cases. An authorized task participant can record a decision with the normal task PATCH. The `correctiveAction` command carries the displayed `revision` for every action after `start`. For API/MCP callers, follow `start → plan → verify` or `start → not_required`. The tenant MCP tools are `create_corrective_action_task`, `get_task` and `update_task`. Read the task again on a conflict. Bulk completion and a plain terminal status cannot close a corrective action.

## How to check the My Work panel (daily task management)

**When**: Starting the day — what needs to be done today.

Go to `/app/my-work` or click **My Work** on the dashboard.

Task types:

- `ALERT` — system alert requiring attention
- `PAYMENT DUE` — payment overdue or due today
- `RFQ UNANSWERED` — customer request with no response
- `APPROVAL PENDING` — quotation waiting for your approval
- `CLAIM PENDING` — open claim

Overdue tasks (red border) always appear at the top.
Each task is a direct link to the relevant object.

Use **Day / Week / Month** view to plan ahead.

---

## How to manage users and roles

**When**: You need to add a new employee or change their access.

### Invite users

Go to `/app/settings/users`, click **Add user**, enter the employee email, optional display name, and roles, then click **Send invitation**. The employee receives a one-time link and sets their own password; the same link is shown to the administrator for manual delivery when needed.

After an invitation is created, choose **Add another user** to clear the completed invitation and immediately open a fresh form. Choose **Done** or **Close** to leave invite mode. Reopening the form always starts a new invitation instead of showing the previous link.

### Roles and permissions

Go to `/app/settings/roles`.
System roles (system_admin, director, manager) — read-only.
Custom roles — edit permissions via checkboxes.

### Deactivate user

Open the user. Click **Deactivate**. The user can no longer log in. Their personal mailbox connectors enter revocation pending, usable local credentials and sync/retry work are fenced, and their mailbox grants are revoked. Organization mailbox connectors and captured history remain; only this employee's grants are removed. Repeating deactivation is safe and reapplies the offboarding fence, so a grant attached after an earlier deactivation cannot remain usable.

User lifecycle actions require `users.manage`; the user administrator does not also need organization-mailbox administration. The already-authorized lifecycle path performs the mailbox cleanup internally. Direct organization mailbox setup and grant changes still require `email.connections.organization.manage`.

### Delete user

Delete permanently removes only a never-used account that has no retained audit or mailbox history. If an organization mailbox grant or personal connector still references the principal, the same request completes as a safe deactivation instead: password and pending invite access are cleared, grants are revoked, and the inactive principal plus mailbox history remain for attribution. The Users screen reports whether the result was deletion or retained-history deactivation.

---

## How to configure company details (for documents)

**When**: You need your company name, address, phone, tax ID, and bank details to appear correctly in generated documents.

Go to `/app/settings/company`.
Fill in all fields. Click **Save**.

These details are used in all generated PDFs (quotations, invoices, specifications).

**Important**: Company name cannot be left empty.

---

## How to check Reports

**When**: The general manager needs the current operating picture or a user needs a detailed sales, finance, logistics, or margin report.

Go to `/app/reports`. The landing page is the management-by-exception picture: it shows open controlled work, overdue/exception/waiting state, confirmed order intake, the unshipped portfolio, working-capital stages, receivables, VAT recovery, liquidity, margin, intervention causes, and control-coverage measurements without requiring a manual merge of separate reports.

- Period, customer, work/reference search, waiting-party, exception-only, and overdue-portfolio filters use the same server-side read model.
- Every section displays `available`, `partial`, or `unavailable`, its source, freshness/stale state, explicit missing-data reasons, and a drill-down link. Unavailable data is never rendered as a trustworthy zero.
- The Unshipped portfolio is available whenever its authoritative live sales-order rows can be read. Missing margin snapshots make the affected row's margin metadata `partial`; they do not make the sales-order portfolio unavailable. Freshness is reported independently from availability.
- **Picture readiness** shows both the percentage and its exact numerator/denominator. A section contributes to the numerator when its state is `available` or `partial`; `unavailable` sections do not. The same card names every partial, unavailable, or stale section, lists the contributing source labels, and shows the source timestamp for stale data. The report header always shows when the picture was generated and provides **Refresh report**, preserving the current filters.

### Recording a reconciliation-act correction

A counterparty reconciliation act often ends in a small write-off. Open `/app/balances` and use **Reconciliation-act corrections**: pick the counterparty, say whether the correction reduces receivables or payables, enter the amount and currency, the date on the act, its number if it has one, and the grounds. A reason of at least five characters is mandatory — a correction without one is indistinguishable from a mistake when someone reads it a quarter later.

Corrections are reported **beside** the AR/AP roll-up and never folded into it. This is the approved owner rule: recording or voiding a correction does not change AR/AP. Per-currency correction totals remain separate from the current financial balance.

This correction register is not a full reconciliation act for an arbitrary historical period. Legacy migration events do not reconstruct all earlier settlements, and event recording time is not necessarily the source-document date. A full act requires an agreed source for opening/closing balances, period basis and bilateral confirmation. Missing history must remain explicit; it must not be inferred by subtracting selected events from today's balance. See the FEAT-135 plan and current queue for the unresolved scope.

This exists so a write-off never has to be faked as a Historical Direct Trade. Trades are evidence of something that actually happened, and inventing one to carry a correction corrupts the register every other figure is read from.

A mistaken correction is voided with a reason, not deleted: the original figures, author and time survive as evidence, and a voided correction stops counting toward the totals. Both actions need `balances.write`; reading needs `balances.read`.

- Overdue is reported per queue, because the two are different populations: the controlled-work Overdue counts tasks whose due date has passed, while the portfolio Overdue counts open sales orders whose promised date is earlier than today. "Today" is the UTC calendar date of the picture's `generatedAt`, and the portfolio population excludes `fulfilled`, `closed`, and `cancelled` orders. The portfolio count covers the whole filtered portfolio, not the current page.
- Summary counters describe the queue a filter is applied to, not the filtered result. `exception` and `stale` are themselves summary columns, so they never scope the summary — otherwise "exceptions only" would make open work equal exceptions. Every other filter does scope it, and the result count beside the list is the filtered total.
- Open work and portfolio are paginated server-side. The manager needs `tasks.oversee` plus the relevant sales, procurement, logistics, inventory, balances, margin, and cost read permissions; a smaller role receives an explicit permission denial rather than a reduced picture that could be mistaken for the whole company.
- Working-capital stages reconcile supplier-confirmed PO quantities with shipment and inventory projections: ordered-not-shipped, in-transit, received-and-allocated, free stock, and slow/excess stock. Free and slow/excess stock are mutually exclusive in this picture, so an aged available balance is not counted twice. Native valuation remains explicitly partial where the inventory projection has no source-backed unit cost.
- Intervention attribution keeps product failure, missing automation, insufficient permissions, poor model output, and legitimate manager decision separate and traceable to Capture or AI execution evidence. A window that exceeds the bounded evidence read is marked `partial` with `intervention_window_truncated`; its visible count must not be interpreted as complete.
- `management_vat_enabled=false` in tenant `SystemSettings` hides VAT recovery when it is irrelevant; default is enabled.

The same page links to the detailed reports:

| Report           | Shows                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Sales            | Revenue by period, manager, customer                                                                                                                                                 |
| AR               | Accounts receivable by company and age                                                                                                                                               |
| AP               | Accounts payable by supplier                                                                                                                                                         |
| Shipment Delays  | Overdue shipments                                                                                                                                                                    |
| Open Obligations | Confirmed orders not yet shipped                                                                                                                                                     |
| RFQ Conversion   | RFQ → Quotation → Order conversion funnel                                                                                                                                            |
| Margin           | Planned vs expected vs actual margin by sales order, including normalized revenue/cost, landed cost, currency effect, return credits, calculation state and reasons when unavailable |

Detailed reports support date range filters. **Export Excel** downloads an .xlsx file. Margin visibility does not imply supplier cost visibility: JSON and Excel keep margin fields for `pricing.margin.read`, while planned/expected/actual/landed/currency cost components remain blank without the independent `pricing.cost.read` permission.

Sales and AP use consistent report chrome: generated timestamp, effective period, KPI summary, localized empty state, and a distinct retryable error state. Their current endpoints do not expose an authoritative source watermark, so snapshot freshness is shown as unavailable; the generated timestamp is kept separate and is not presented as source freshness. A failed request is never shown as an empty period.

For management review, reconcile the margin order number back to its customer order and balance source. A partial or unavailable calculation is a data-quality state, not a zero-margin result. Before acting on a margin deviation, check the listed unavailable reasons, FX evidence, landed-cost allocation, VAT/liquidity freshness, and any open reconciliation discrepancy.

---

## How to use the AI Agent

**When**: You want to automate a routine task — create an RFQ from an email, draft a quotation, get a shipment summary, or log a claim — without navigating between screens.

### Administrator setup — providers, routes, and AI identities

Open **Settings → AI**. The administration surface is available in English, Russian, and Hebrew with RTL layout. Enable organization AI access, then add an OpenAI or OpenAI-compatible provider. A credential is write-only: the UI can show only that a version exists. Saving verifies the candidate before replacing a working credential. GPT-5 model routes use their supported completion-token and minimal-reasoning controls without unsupported custom temperature values; earlier and third-party model names keep the legacy-compatible controls. Public endpoints require HTTPS. A private/local endpoint requires the explicit **Allow private/local network** policy; cloud metadata, link-local, multicast, reserved ranges, embedded URL credentials, query secrets, and redirects remain blocked.

Set a provider and model for each task class. Opening Settings → AI loads GPT text model suggestions for each connected, active OpenAI account. Use Refresh model list on a provider card to pick up newly released IDs. Both the provider form and the task routes preserve the current ID. Choose Enter another model ID to enter an ID directly, including during initial setup or a catalog outage. Saving a task route changes that class only. The list reflects account visibility, and individual models can differ in tool and output support. GPT-6 Luna supports email classification and Chat Completions tool calls with reasoning effort set to none. OpenAI-compatible endpoints retain an explicit model-ID field because self-hosted and third-party servers publish their own identifiers. The AI-employee template form shows the resolved provider and model before creation; existing employee cards show the same assignment alongside the task class and monthly budget. If a task route is not configured, the preview explicitly identifies the active provider's default model as a fallback.

Changing a route, an execution-affecting provider setting, or an employee's instructions/action/channel/autonomy envelope increments the evaluation-target revision, marks the state `stale`, and offers the exact evaluation suite. A completed run can unlock policy-gated autonomy only when it is still the latest active run and its suite version, employee revision, provider identity, model, and provider revision match the current target. Older or parallel runs remain auditable but cannot overwrite the current gate. Credential rotation alone is audit-visible but does not invalidate a capability evaluation. The recommendation is advisory unless that employee has **Require a passing evaluation** enabled; then autonomous work is blocked until the exact current target passes.

Create only the curated roles selected for this installation. Every created AI employee receives a distinct non-login identity plus explicit allowed actions, channels, autonomy mode, provider task class, optional monthly budget, and evaluation policy. AI identities cannot use ordinary login, password reset, invites, personal/API tokens, or the human Users role editor; activate, pause, and configure them only here. The six templates stay visible even when disabled so capability and evaluation requirements remain reviewable.

### Opening the agent

Click the **✦ (sparkle)** button in the top navigation bar. A floating panel opens on the right side of the screen.

If bounded AI employees are active, choose an **Executor** under the panel header. **Human assisted** keeps the signed-in user as both preparer and execution principal. Selecting an AI employee records that AI principal separately while preserving the human preparer; effective permissions are the intersection of both identities. Skills outside the selected role envelope are hidden or rejected server-side.

### Step 1 — Choose a skill

The panel shows tiles for the skills available to your user account. Select the task you want to perform:

| Skill tile             | Use when                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Email → RFQ**        | A customer sent a product request by email                                                                   |
| **Daily Digest**       | You want a summary of open tasks and priorities for today                                                    |
| **Receivables Digest** | You need a source-backed collection priority list without mixing currencies or inventing payment commitments |
| **Quotation Draft**    | You need a first draft for an open RFQ                                                                       |
| **Claim Intake**       | A customer sent a complaint and you need to log a claim                                                      |
| **Shipment Summary**   | You want to check the status of a specific shipment                                                          |

### Step 2 — Provide context

After selecting a skill, an input area appears:

- **Email → RFQ**, **Claim Intake**: paste the email or complaint text into the text area.
- **Quotation Draft**: enter the RFQ number (e.g. `RFQ-2026-0042`).
- **Shipment Summary**: enter the shipment ID (e.g. `SH-2026-0015`) or company name.
- **Daily Digest**, **Receivables Digest**: no input needed — click Send immediately. Receivables Digest is read-only, requires `balances.read`, and never promises a settlement, credit, discount, or write-off.

### Step 3 — Send and review

Click **Send**. A loading indicator (animated dots) shows while the agent is processing.

The agent replies with:

1. A **text summary** in the chat.
2. Optionally, one or more **draft cards** with a pre-filled form link.

### Step 4 — Confirm the draft

- **Violet card**: click **Open Form →** to open the pre-filled page. Review the fields, then submit the form yourself.
- **Amber card**: the action requires manager approval. Contact your manager before proceeding.

The agent **never saves anything automatically**. You always have the final say.

For roles configured as `approval_required`, every draft card remains approval-gated. A weak or hostile model cannot widen the selected skill's tool envelope, inherit permissions that either identity lacks, bypass an evaluation/budget gate, or suppress the audit record. Settings → AI shows outcome, intervention, correction, latency, and estimated-cost evidence by principal/provider/model.

### When the agent asks a clarifying question

If required context is missing (e.g., you chose Quotation Draft but didn't enter an RFQ number), the agent will ask for the missing information. Reply in the chat to continue.

### Resetting the session

Click **Reset** in the panel header to clear the chat history and start fresh. The agent has no memory between sessions.

---

## Glossary of trade terms used in the system

**Incoterm** — International trade term defining who pays for freight, insurance, and where risk transfers. Common values: EXW (Ex Works), FCA (Free Carrier), FOB (Free on Board), CIF (Cost Insurance Freight), DAP (Delivered at Place).

**RFQ** (Request for Quotation) — A customer's request asking for your price offer on specific products.

**Quotation / КП** — Your price offer in response to an RFQ. Can have multiple revisions.

**Sales Order / SO** — A confirmed order from a customer. Created from an accepted quotation.

**Purchase Order / PO** — An order to a supplier. Linked to a sales order for margin tracking.

**Landed Cost** — Additional costs (freight, customs, insurance) added on top of the supplier price to calculate true cost of goods.

**Margin** — (Selling price − Cost price) / Selling price × 100%. Shown as planned (from quotation) and actual (after landed costs).

**AR** (Accounts Receivable) — Money customers owe you.

**AP** (Accounts Payable) — Money you owe suppliers.

**Promised Date** — The date you committed to deliver to the customer. Missed promised dates generate alerts.

**HS Code** — Harmonized System code used for customs classification of goods.

---

## How to use and remove demo data

**When**: A new tenant wants to explore the system, or is ready to transition to real data.

### Loading demo data

On the dashboard (`/app`), click **Load demo data**. This inserts a pre-built set of sample companies, products, RFQs, quotations, sales orders, shipments, balances, and other records so you can see the system with realistic content.

### Critical warning: edits to demo data are discarded on removal

Demo records are identified by fixed internal IDs. When you click **Remove demo data**, ALL demo records are deleted — including any edits you made to them. If you renamed a demo company, changed a demo product price, or added notes to a demo order, those changes are gone.

**Do not treat demo records as templates or starting points for real work.** Always create your own companies, products, and orders from scratch.

### When the system suggests removing demo data

The system monitors whether real data exists (companies, RFQs, or sales orders that you created yourself). When real data is detected alongside demo data, the "Remove demo data" button turns amber with the prompt: **"You have real data — ready to remove demo data?"**

### After removing demo data

Once demo data is removed and real data exists, the Load/Remove buttons disappear permanently — they are no longer needed.

### If the buttons are not visible

This means demo data has already been removed and real data is present. Everything is working correctly.

---

## How to invite a client to the Customer Portal

**When**: A customer wants optional self-service for the supported interactions. The portal is not required: email and other configured communication channels remain valid and must lead to the same internal workflow.

### Step 1: Open the company card

Go to `/app/companies` → open the company record for your customer.

### Step 2: Send an invite

Click **Invite to Portal** → fill in: client name, email, and whether they can place RFQ orders. Click **Send invite**. The client receives an email with a one-time activation link.

### Step 3: Client accepts

The client clicks the link → sets a password → gains access to `https://portal.toplegen.com`.

### What the client can do on the portal

- Create an RFQ when `canPlaceOrders` is enabled. A retry reuses the same submission key and does not create a second RFQ or controlled task.
- Open a sent quotation and **Accept**, **Decline**, or **Discuss** it. Acceptance creates one sales order from the exact displayed revision; retries return the same result.
- Read orders, source-backed shipment contents/events, issued document metadata, and authoritative receivables.
- See explicit data state and freshness. An unavailable balance is shown as unavailable, never as zero; currencies are not combined without an exchange-rate source.
- Use EN, RU, or HE. HE uses RTL; on mobile, navigation moves to the scrollable bottom rail.
- Change portal settings and password, and create a portal API token when external automation is needed.

The reference portal does **not** let customers confirm delivery, edit internal operational records, or perform supplier self-service. A disabled capability returns an explicit error such as `PORTAL_CAPABILITY_DISABLED`; the customer should continue through the configured email or messenger channel.

### Scope and access failures

Every read and action is restricted to the active portal membership and its configured customer company. Suspended/inactive membership, expired invite, revoked/expired token, and foreign-company IDs fail explicitly. Do not interpret an empty or unavailable response as access to another company or as a zero business value.

On portal order, RFQ, quotation, shipment, document, balance, and invite pages, only a `404` for the primary page resource opens the not-found state. An auxiliary profile/capability request failure, server outage, or network failure opens the portal error screen with **Try again** instead of claiming that the customer's record disappeared. The portal shell and dashboard redirect to login only when the session is absent or `/portal/me` returns `401`; they do not display an invented zero-activity overview or an empty tenant switcher during an outage.

The same boundary applies to employee product, purchase-order, procurement, shipment, support-ticket, wiki, and alert screens: an unavailable API is an error to retry, not evidence that records were removed. A `404` from secondary documents, metrics, permissions, or reference-data endpoints is not a missing primary record. The procurement comparison list, internal application-review queue, and internal ticket queue are not shown as empty when their data requests fail. Employee and internal layouts offer a retry screen for server failure instead of redirecting to login; only an actual `401` on their identity requests redirects. Employee tenant-state lookup must succeed before the layout can treat the tenant as active; a `402` remains the subscription-expired route. Company-detail secondary tabs use a visible restricted state for an explicit permission denial and a retryable error for other failures; the unknown tab count is not shown as zero. Company workspace responses also omit sales, procurement, and balance metrics unless the current user has each metric's corresponding read permission; this applies to both internal and public API company-detail reads. The company slice passed independent security review (BUG-161), while the broader error-handling sweep remains open.

---

## Request a tenant employee password reset (FEAT-058, partial)

An administrator with `users.manage` can open **Settings → Users** and choose **Reset password** for an active employee with a configured email address. Confirm the named employee and destination address. The system creates a password-reset request for that exact user within the current tenant and queues the existing one-hour reset email; it does not display the reset link or the new password. A successful request is not proof that the email was delivered. If the result is uncertain, ask the employee to check mail before retrying. Changing an employee's email/login is not part of this partial feature.

## How to send an email from an RFQ or Order page

**When**: You want to write to a client directly from within a deal, without losing the thread linkage.

### Step 1: Open the entity

Go to the RFQ or Sales Order detail page.

### Step 2: Click ✉ Email

A compose form opens. The `[ref:RFQ-XXX]` or `[ref:SO-XXX]` marker is pre-applied to the subject.

### Step 3: Fill in To, Subject, Body and send

Choose one ready personal mailbox or an organization mailbox for which you currently have **Outgoing mail** access. Confirm the server-authorized recipient, subject and body, then send. The gateway rechecks your account, role, mailbox grant and connector generations immediately before provider submission; it never substitutes another sender.

### How replies are tracked

If the client replies to this email, their reply enters your Inbox and is automatically linked to the same RFQ or Sales Order (because the reply preserves the subject with the `[ref:...]` marker). You can open the thread from the entity page via **Entity Link Panel**.

### AI reply draft in Inbox (FEAT-063, partial)

In an Inbox conversation, **AI draft** prepares text for the current reply. For a thread linked to an RFQ, an operator with `rfq.read` can include the tenant-scoped RFQ number, requester, target response date, and up to 12 requested lines. Internal notes and prices are not supplied. Long messages or RFQ text are shortened before the AI call, and the composer warns when context was shortened. In that case, read the complete conversation and RFQ before sending. Switching to another thread resets the composer so a draft from the previous thread is not offered to the new recipient. The generated text is a saved draft only; the operator must review, edit, and explicitly send it. Other entity-specific drafting controls, recipient-language selection, subject generation, and tone/intent presets remain outside this partial implementation.

> **Prerequisite**: Connect Google/Microsoft under **My Profile → My email**, or ask an administrator for access to an organization mailbox under **Settings → Email**. Protected SMTP/IMAP is a fallback only.

### Дополнение сохранённого RFQ (BUG-220)

Для смены статуса RFQ используйте действие статуса в карточке или `update_rfq_status` в MCP. Передача `status` в PATCH метаданных отклоняет все поля, включая заметку. Повторите изменение статуса и сохранение заметки раздельно на маршрутах из ответа.

Изменить сохранённую строку через PATCH нельзя: ключ `lines` возвращает 400 `RFQ_PATCH_FIELD_UNSUPPORTED`, `field: lines`, и отклоняет весь запрос, включая изменения notes/ответственного. Пояснение в `notes` или `nextAction` фиксирует проблему, но не исправляет строку. Форма добавления и `POST /rfqs/:id/lines` предназначены только для действительно новых позиций; они не заменяют ошибочную строку и не переписывают КП или запросы поставщикам.

На вкладке запроса блок «Добавить позиции» доступен с rfq.write. Вставьте три колонки Excel без заголовка: описание, количество, единица. Можно вводить описания построчно; пустое количество сохраняется как неизвестное, единица по умолчанию — pcs. Предпросмотр обязателен. Всего допускается 500 строк; количество положительное, до 4 десятичных знаков. Добавляются только новые позиции: существующие строки, КП и запросы поставщикам не обновляются автоматически. Закрытые и преобразованные RFQ не дополняются.
В таблице позиций RFQ нажмите заголовок нужной колонки для сортировки по запросу, товару, количеству, целевой цене или сроку поставки; повторное нажатие меняет направление. Номер строки всегда остаётся номером в исходном запросе, даже после сортировки. Плановый срок ответа виден в закреплённой шапке RFQ, когда он задан.
При конкурентном добавлении обновите список и проверьте сохранённый ввод. Если ответ сервера потерян, повторите ту же отправку в открытой форме: ключ и набор строк сохраняются. Не открывайте новый RFQ для дополнения прежнего. API: POST /rfqs/:id/lines, { expectedLineCount, lines: [{ requestedText, quantity, uom }] }, обязательный Idempotency-Key. Аудит rfq.lines_appended хранит идентификаторы добавленных строк; mutation транзакционная. Готовые КП не пересчитываются; новые строки нужно отдельно включить в последующую коммерческую работу.

При создании КП из RFQ, создании отгрузки, переводе КП в заказ и изменении статуса, приоритета, корзины или удержания отгрузки сбой сети, 30-секундный таймаут либо 5xx показывают «результат неизвестен» и не дают сразу повторить операцию: она могла уже примениться. Обновите страницу, проверьте связанные КП или список/фактическое состояние отгрузок и лишь затем решайте, требуется ли новая попытка. Обычный подтверждённый отказ 4xx показывает ошибку и оставляет форму доступной для исправления. Экран обновляется автоматически только после подтверждённого успешного ответа.

При ручном уведомлении клиента об отгрузке каналы изначально не выбраны: оператор отмечает адресатов конкретной отправки. До POST диалог сохраняет точный запрос и ключ операции в текущей вкладке с привязкой к пользователю и компании. После потери ответа, ошибки сети или перезагрузки он читает сохранённый поканальный результат; автоматической повторной отправки нет. Подтверждённые каналы не отправляются повторно в рамках восстановления операции. Статус `sent` означает успешный возврат адаптера, а не доказанную доставку адресату. `outcome_unknown` требует сверки с провайдером и явного решения оператора; другой ключ не обходит блокировку неопределённой отправки. Только подтверждённый `failed_before_submission` позволяет явно повторить соответствующие неотправленные каналы с новым ключом. При смене учётной записи прежний pending-запрос скрывается; сервер также проверяет ожидаемого владельца до отправки. Изменившиеся текст, получатель или набор каналов не подтверждаются старым результатом. Этот контракт относится к ручному notify-customer; автоматические уведомления о смене статуса остаются отдельным путём.

### Письмо-источник прямой сделки

В форме создания или на карточке сделки выберите **Письмо-источник**. Для письма из «Входящих» введите часть темы или отправителя и выберите переписку, сообщение или оба значения. После выбора переписки список сообщений ограничится этой цепочкой. Рядом с похожими результатами показаны идентификаторы, у сообщений также указано время. Поиск учитывает права на переписку и конкретное сообщение. Для внешней ссылки выберите Gmail, Microsoft или IMAP, укажите полный адрес почтового ящика и точный ID письма. Gmail использует 16 шестнадцатеричных символов, Microsoft — ID сообщения Graph, а IMAP — `INBOX:UIDVALIDITY:UID` или полный ID с префиксом `imap:<UUID почтового подключения>:`.

Карточка открывает письмо во «Входящих», если у читателя есть доступ и найдено одно точное совпадение. Если доступного совпадения ещё нет, введённые реквизиты остаются у автора ссылки. Приложение не загружает письмо и не отправляет сообщения. Чтобы разрешить неоднозначность, укажите UUID конкретного сообщения из «Входящих». Добавление ссылки сохраняет примечания и остальные факты сделки.

При создании передайте `sourceMail` с `kind: "inbox"` и `threadId` или `messageId`, либо с `kind: "provider"`, `provider`, `mailbox` и `externalId`. Прежние верхнеуровневые `sourceThreadId` и `sourceMessageId` по-прежнему обозначают UUID Toplegen. Для добавления после создания доступны `PATCH /direct-trade-records/:id/source-mail`, публичный эквивалент под `/api/v1` и MCP `add_direct_trade_source_mail`. Передайте `sourceMail`, точный `expectedUpdatedAt` из текущей сделки и `Idempotency-Key`. При потере ответа повторите тот же запрос. Сохраняется один источник, а аудит фиксирует автора и тип ссылки.

### Исправление реквизитов Direct Trade (BUG-215)

На карточке живой сделки с purchase_order.write доступно «Исправить реквизиты». Можно исправить документ/дату покупки и продажи, условия поставки, перевозчика, tracking и примечание. Причина от 5 до 1000 символов обязательна. Номер остаётся прежним даже при смене года даты; это стабильный идентификатор. Уже заполненные суммы и валюты, стороны, строки и source links не заменяются этим действием; учётных проводок или новых сделок не возникает.

Для исторической сделки `historical_completed` со статусом `recorded` и пустой суммой продажи предусмотрено однократное заполнение продажи в той же форме. Укажите неотрицательную сумму с точностью до двух знаков после запятой и валюту продажи, если она отсутствует. Если даты в документе нет, оставьте поле пустым. Карточка покажет «Дата продажи не указана». Уже указанную валюту сохраните: смена валюты этой операцией не разрешена. Заполненная сумма, активная сделка `direct_active`, отменённая или аннулированная запись не подходят для этого действия. Закупка, номер, документы, стороны и строки сохраняются; аннулировать и пересоздавать запись не нужно.
Сохранение проверяет updatedAt. При чужом изменении форма блокирует отправку: закройте и откройте её снова с текущими данными. При потерянном ответе повторите отправку в той же форме. Аннулированная или отменённая запись read-only. Новый номер инвойса не должен дублировать живую запись того же поставщика; сообщение даёт ссылку на неё. Аудит procurement.direct_trade_details_updated хранит причину, автора, before/after изменённых полей. API PATCH /direct-trade-records/:id/details: { expectedUpdatedAt, reason, details }, обязательный Idempotency-Key.

### Восстановление результата создания Direct Trade (BUG-162)

Доработка текущей волны принята по независимой проверке; этап выпуска указан в [протоколе](../tasks/verification/2026-10-13-bug162-direct-trade-recovery.md).

Если ответ на сохранение потерян, это ещё не означает, что сделка не создана. Форма сохраняет исходную операцию в текущей вкладке и запрашивает её результат. После перезагрузки этой же вкладки поиск продолжается от имени того же пользователя и организации. Найденный результат даёт ссылку на сохранённую сделку; новый POST автоматически не отправляется.

Пока результат неизвестен, отсутствие найденной строки не разрешает создать новую операцию: прежний запрос ещё может выполняться. Явный повтор отправляет тот же ключ и исходные данные. Сохранённое ожидание не переносится на другую учётную запись. Файлы вложений после перезагрузки не восстанавливаются и автоматически не загружаются — их наличие нужно проверить в найденной сделке.

### Public assistant on the landing site

The public assistant answers questions about Toplegen and its workflows. If it cannot complete the topic check, it displays a temporary-unavailability message in the selected language; try again later. A question clearly outside the product topic receives the usual topic guidance. CAPTCHA and request limits also apply when the assistant refuses a question.

### Native external PO and shipment foundation (FEAT-136 U4)

Existing purchase orders retain sourced origin and their real offer/award relations. External-document and historical-native PO foundations preserve absent sourcing as absent, use the PO currency, and keep an unmatched product explicit. Generic status changes cannot activate external documents; evidence-backed confirmation/receipt remains authoritative. Historical PO, shipment and linked operational writers are read-only regardless of display status and are excluded from current operational projections. Legacy sourced received shipments with no PO reference retain their existing identity operations; a present missing/foreign parent is rejected, and external operations require their real parent.

This foundation does not provide supplier/incoming import forms yet. Populated predecessor migration was verified separately from fresh migration; U5/U6 adapters, U7 UI and complete U8 HTTP/browser/release proof follow separately. tasks/verification/2026-10-08-feat136-u4.md records actual scoped verification.

### Already-issued supplier PO intake (FEAT-136 U5)

Review literal supplier/reference/date/currency/line facts and original-file descriptors. Issued mode records one native sent PO and confirmation-waiting controlled work; it sends no mail and records no supplier confirmation, payable, payment or stock. Explicit native confirmation remains authoritative. Historical mode stores immutable archival source facts and originals, with no active work or financial/stock effects; unknown facts remain absent. Unknown products require a named acknowledgement and remain unmatched.

Replay and source-file recovery use the same durable preview/key and canonical supplier/reference identity. Changed facts or originals conflict; found unproven legacy PO/Direct Trade evidence is not silently rewritten. A ready receipt is returned only after exact original bytes/metadata are stored; pending source storage remains recoverable. Current actor, supplier, product and source authority are rechecked. Supplier/shipment forms and complete live workflow acceptance remain separate U6/U7/U8 gates. Evidence: tasks/verification/2026-10-08-feat136-u5.md.

### Find an imported supplier PO and resolve an unmatched line

The purchase-order list, global search and incoming-document PO selector show and search the original supplier reference. The internal PO number remains a secondary identifier; neither the original reference nor stored numbering is rewritten.

An active inbound document cannot reserve a PO line with no catalog product. The conflict explains which PO needs attention. Open that PO and explicitly select an active catalog product with the same unit of measure for the unmatched line, then provide a reason. This requires purchase-order write permission, supplier confirmation, an order in `confirmed_by_supplier`, `in_transit` or `partially_received`, and no received quantity on the selected line. Other received lines on a partially received PO do not prevent correcting that unreceived line. Historical POs and already mapped/received lines cannot use this correction.

If the catalog is empty, use the existing Products workflow when authorized or ask the catalog manager to add the product. No placeholder product or automatic stock exception is created. Mapping changes only the operational catalog link and records the correction; source documents, commercial values, supplier confirmation and related obligations remain unchanged.

Return to incoming-document entry, reselect the source and obtain a fresh preview before applying it. An old preview cannot authorize an operation against a changed parent. Preserve the same operation key when recovering an uncertain response; do not create another document merely because the acknowledgement was lost. Implementation and release evidence: [UAT closure](../tasks/verification/2026-10-13-feat136-uat-closure.md).

### External incoming document lifecycle (FEAT-136 U6)

Review the literal supplier/shipment reference, actual parent PO/source-line identities, selected quantities, source document numbers and exact originals. Active intake creates planned native legs only for the reviewed positive pairs; current native confirmation and free quantities remain authoritative. Ordinary native creation retains its existing default-all semantics. Historical intake creates read-only legs from actual immutable archival PO facts, with absent fields still absent and no reservation, active task/KPI, stock or finance effects. Source paid/received assertions remain evidence.

Same-source replay and partial-leg/file recovery converge on one canonical group and its complete legs/originals. Changed facts, bytes, metadata or current source authority conflict. Source costs/terms are projected for the current actor after shared-cache retrieval. Forms, full browser flow and the combined production release remain pending. Contract: docs/EXTERNAL_INBOUND_INTAKE.ru.md; actual scoped proof: tasks/verification/2026-10-08-feat136-u6.md.

### External document forms (FEAT-136 U7)
BUG-162 network recovery: the intake form bounds the entire response, including its body, to 15 seconds for reads and 30 seconds for submission. A timeout means the result is unconfirmed, not that the server rolled back. The form keeps the original tenant/actor operation pointer and key, releases busy, and offers a read-only result check or reload. It never automatically resubmits the document. After a submission, at most one automatic canonical lookup runs; a failed lookup is not automatically repeated. A late response cannot replace the timeout state. Once the canonical receipt is available, recovery shows the same saved operation.

Open /app/sales-orders/customer-po-import, /app/purchase-orders/external-document-import or /app/shipments/external-document-import. Choose the actual party, product/native PO lines and literal source facts, attach every original, then review the immutable preview and explicit unmatched acknowledgements. Editing facts requires a new preview. Apply uses current rights and the reviewed operation key; the receipt shows every native leg, original and created/found/conflict result.

Purchase-order details, the purchase-order list and the procurement overview show costs and supplier terms only with their respective current read permissions. Revoking rights invalidates the old session; a new login receives the restricted view, while restoring rights reveals the preserved source facts again. Hidden, missing or incomplete line totals display `—`; they do not become a monetary zero. A known explicit zero retains its currency and value. Sorting a restricted list also uses the permitted view.

A reload or lost response reads the authorized result before another write. A pending original-save operation keeps a minimal tenant/actor pointer; reselect the exact reviewed files and resume the same key after the server lease permits it. Changed files and current permission denials block effects. Historical native detail remains read-only, retaining absent facts; ordinary sourced documents keep their native workflow. RU/EN/HE and narrow keyboard flows were checked in real Chromium. Contract: docs/EXTERNAL_DOCUMENT_FORMS.ru.md; actual engineering proof: tasks/verification/2026-10-08-feat136-u7.md. U8 release wiring and the combined production release remain pending.

Независимые H1/M1/M2 исправлены после реального воспроизведения: supplier preview/receipt JSON проецируется по текущим раздельным cost/terms правам, opaque extensions при ограничении скрыты, immutable input/private cache сохранены; доказанный STALE до checkpoint и разрешённый lookup без эффекта позволяют новую сверку, uncertain/applying/denied сохраняют прежний ключ; свободные исходные значения выводятся буквально, перевод ограничен типизированными assessment-полями и собственными ключами словаря. При собственной проверке также исправлены TS2322 и регрессия terminal-expiry recovery: актуальный разрешённый expired lookup с прошедшим сроком и без canonical/receipt разрешает новую сверку только после durable release прежнего указателя; applying/applied/denial/future/malformed/checkpoint сохраняют защиту.

Same-source actual API correction proof: .local/feat136-u7-api-proof-r11; 67/67, 2 suites, receiptSHA256 d179f9c504fd3ccb27b45ac00be6f3cde90074a17c98876f2c8c04392a374426. Prior TEST-only actual RED/control evidence: .local/feat136-u7-api-proof-r8 (six H1 failures, 45 controls pass), .local/feat136-u7-web-red-r8 (six M2 failures, 26 controls pass), .local/feat136-u7-browser-proof-r8 (one real pre-checkpoint M1 failure, original14 pass). H1 actor matrix is service-level evidence; actual issued-session role revocation/DOM coverage remains U8 scope. All original test bodies retained.

## Review email evidence through an external agent

Tenant agents read the same saved originals, manual decisions, proposals and history as Inbox through inbox_extraction_review_get. Updating uses inbox_extraction_review_update with explicit confirmation, current source/generation/revisions and a caller-preserved operation UUID. Current mailbox and company visibility govern both operations; manual review needs no AI permission and calls no model. It creates no catalog or business record.

If the acknowledgement is lost, preserve the UUID and exact command, then read the operation receipt. not_observed does not prove rollback. Any retry is deliberate and uses the identical UUID and command. A revision conflict requires comparing current evidence before confirming a new decision. Detailed permission, strict-shape and recovery contract: [API/MCP](API_EXTERNAL_AI.en.md#durable-email-review-through-apimcp).
# Residual personal-data assessment (BUG-158)

## BUG-158 U9 — explicit staff/contact effects (local implementation; independent verification pending)

The existing residual `review`, `preview`, `operations/:id` and `operations/:id/confirm` endpoints accept the versioned `kind: "staff_contact/v1"`. Legacy U1–U8 payloads and receipts retain their previous interpretation. Review receives `{kind, family, id}`; families are `auth_users` and `crm_contacts`. Preview receives `{kind, idempotencyKey, targets}`. Each target requires an explicit stable ID, `subjectConfirmed: true`, `notEvidence: true` and an effect. No real subject is processed by this development change.

- `field-redaction`: select only staff `position` or contact `positionTitle`/`notes` with field source digests. Scalar fields require whole-field selection; notes also support exact Unicode code-point spans. Account state, login, credentials and replay caches remain unchanged. Contacts without email are supported through explicit ID assertion; contact IDs and operational links remain.
- Staff `identity-erasure`: supply the reviewed identity `sourceDigest`, empty `fields` and explicitly selected `privateCaches` entries `{id, sourceDigest, notEvidence: true}` (an empty selection is permitted). The preview and durable receipt name the replacement login, personal identity fields, account disable, password/invite/session/PAT/OAuth/auth-user reset revocation, and each selected cache outcome. Login is never an ordinary field edit. Finalized current-company workspace caches are supported; quote/order/financial/unknown mutation receipts are preserved with a named reason.

Every stage requires a human browser session, current compliance permission and native staff read/manage or company read/write visibility. Confirmation rechecks the job, source and effects, locks the native staff/contact fences, and commits mutations, anonymization audit and receipt together. Auth cache refresh reads committed state. Native profile updates patch submitted fields; erased positions cannot return from a stale form. Invite acceptance, invite resend, activation and PAT creation serialize against identity erasure. Receipt retry returns the same replacement identity without another epoch increment or duplicate audit.

The operator UI for this additional kind is a later U14 unit. Independent review must run the new identity unit/PG tests and affected native auth/contact regressions; the author did not execute tests. No provider action, schema migration or production operation is part of U9.

An operator with `compliance.manage` can call `GET /pii-erasure/jobs/:id/assessment` for a job in their organization. The response lists candidate record IDs, relation reasons, field names and remaining policy/targeting decisions. It returns at most 50 IDs per family, with counts and truncation notices; quotation traversal covers only the listed RFQ candidates. It contains no personal text or file contents and performs no erasure or job-state changes.

`direct` means a record has a subject-related link, not that all its contents belong to that person. Exact-email contact links still need identity confirmation, especially for shared addresses. Company activities, thread messages and uploaded files may contain other people's information. The approved owner policy preserves financial records, issued quotations, legal proof and audit evidence. Empty lists do not prove that personal data is absent: unlinked text, legacy lost contact links and unsupported file stores remain explicitly unassessed.

After native user anonymization, a matching anonymization-log entry from the same job confirms the stable user ID for remaining AI and legal records. An anonymized-looking email alone does not establish identity. Existing `completed` erasure jobs cover their requested legacy scopes, not complete removal across the system. The assessment is informational and cannot authorize deletion. The owner approved redaction of confirmed personal fields, preservation of evidence and explicit operator selection for mixed text/files. U3 implements the selected database operation described below; file execution and operator UI remain subsequent units. Periodic retention execution belongs to BUG-160.


### FEAT-106 — customer portal reads and stored PDF delivery (U1–U3)

The portal RFQ number opens `/portal/rfqs/{id}` with requested lines, dates and released quotations. Trials shows the current company's cases and issued items read-only. These projections omit supplier prices, internal notes, reports and employee attachments. Browser and public portal API share exact tenant/company ownership checks; matching a company name is insufficient for these new reads.

`GET /portal/api/v1/rfqs/{id}`, `GET /portal/api/v1/trials` and `GET /portal/api/v1/documents/{source}/{id}/download` use the current portal principal. The equivalent `/portal/*` endpoints serve the browser. `me.accountManager` and order detail resolve the current company manager from its active human user record; missing manager/contact information is shown as unavailable, without invented phone numbers or office hours.

A released generated document can download its stored PDF through `/api/portal/documents/{source}/{id}/download`. The API validates underlying order/quotation ownership, PDF signature and stored integrity metadata; the BFF forwards only private PDF bytes and never returns the session bearer. Loading and failure states allow a deliberate retry. Fiscal documents and linked-document metadata remain visible but do not claim a downloadable artifact: their provider/storage association is not implemented. No external PDF URL is fetched. Telegram verification belongs to the separate U4 slice; these changes do not verify existing Telegram links.

### FEAT-106 U4 — verified portal Telegram linking

Portal settings now uses a session-only connect flow: create a ten-minute challenge, open the bot and press Start, refresh status, inspect the Telegram identity, then confirm that exact candidate. Refresh and webhook delivery never confirm automatically. Expired or conflicting confirmation requires a fresh action. Disconnect clears verified delivery and revokes pending challenges. API tokens cannot perform linking; PATCH settings accepts language changes but rejects direct chat-ID assignment.

Old portal chat IDs remain stored but unverified: no portal notifications are sent until the user re-verifies. Employee messenger links are separate. The bound callback authenticates its own secret and bot generation; the legacy global-secret endpoint cannot consume portal start payloads. Notifications use the same current tenant bot and verified membership, rather than an independent environment-only sender.

This implementation requires independent synthetic review before acceptance. No real Telegram registration, recipient messaging or production data changes were performed during implementation.

## BUG-158 — selected residual redaction (U3 accepted)

The owner-approved policy removes only confirmed personal fields, preserves financial documents, quotations, legal proof and audit, and requires individual selection for mixed text/files. The internal session-human API adds `GET /pii-erasure/jobs/:jobId/residual/candidates/:family`, `POST .../review`, `POST .../preview`, `GET .../operations/:operationId` and `POST .../operations/:operationId/confirm`. These require `compliance.manage` plus the affected record permissions/access. PAT, OAuth and internal AI principals cannot execute this contour.

For a staff/contact or portal-identity review, search the job’s subject by name, account login, or company as applicable. Choosing a portal match fills the user and membership from the current organization together. For an RFQ, select the associated requester contact after identifying the RFQ. Search shows identities supported by the job evidence and the operator’s current record permissions. For an explicitly verified subject outside these suggestions, use the exact IDs from the evidence. The operator still reviews the fields and attests to the subject before preview and confirmation.

Candidate pages contain up to 50 IDs and a continuation cursor. Explicit field review returns only the supported scalar fields; it is sensitive, no-store content. Preview accepts up to 50 records and 200 nonoverlapping Unicode-code-point spans, explicit subject/non-evidence attestations, source digests and an idempotency key. Whole-field redaction requires a separate choice. Server-derived masked values appear only in the immediate preview; source text and masked text are not persisted in operation receipts.

Confirm the exact preview digest within 30 minutes. Changed source, subject, permissions or protection requires a new preview/key; repeat confirmation returns its durable receipt. After an ambiguous response, read the operation before retrying. The selected DB changes, anonymization logs, audit and result commit together. Existing legacy job status and four scopes are unchanged. Current reads refresh after commit; RFQ/Inbox cached writers carry a narrow erasure revision, and communication drafts use their existing revision.

Only unlinked new RFQ personal fields, unlinked unsent/unapproved intake draft fields, attested CRM activity text and explicitly selected same-user AI text are supported. Financial/quotation/legal/audit evidence, provider originals, linked content, nested JSON and file effects are preserved or rejected. Completion covers selected fields, never exhaustive personal-data removal. File execution and the operator panel are separate U4/U5 work. U3 was independently accepted at c0cf16d4; no production deletion occurred.

## BUG-158 — selected activity files (U4 candidate)

A human compliance operator with company read/write access selects each file ID and store (`attachments` or `crm_activity_attachments`) and explicitly confirms personal ownership and absence of an evidence requirement. `POST .../residual/files/preview` binds a 30-minute preview to the exact parent, file metadata and local bytes. Only an existing same-tenant CRM activity parent is eligible. Operational, company/product and unknown parents, protected references, shared storage and unsafe/missing files are preserved with a reason.

`POST .../residual/files/operations/:id/confirm` accepts the exact preview digest. It first commits an unavailable pending intent, then removes the reviewed bytes and atomically removes metadata, releases applicable Attachment quota, records audit and updates the per-file receipt. CRM activity attachments do not use Attachment quota. A filesystem or post-unlink DB failure leaves `files_pending`; read `GET .../residual/files/operations/:id` and explicitly retry `POST .../residual/operations/:id/retry-files`. The same operation can recover after restart, including missing bytes only after its durable intent. A different actor or operation cannot claim that intent.

Pending files cannot be downloaded, reparented, deleted by ordinary routes or attached as new evidence; parent edits/deletion are blocked until recovery completes. The file helper rejects traversal, symlinks, hardlinks, changed bytes and noncanonical storage identity. The receipt contains IDs/outcomes, not paths, filenames or bytes. This is selected-file removal, not exhaustive erasure; U5 operator UI and independent U4 acceptance remain pending. No production files were deleted.

Storage alias safety: before intent and again before unlink, the service normalizes both file stores against the configured uploads root. The metadata collision scan is capped at 10,000 records across tenants and fails closed above that bound. Storage writes share a short database fence with those checks. During pending erasure, a new relative/noncanonical storage identity is rejected as ambiguous; unrelated canonical absolute paths remain permitted. No legacy paths are rewritten. Native CRM uploads lock/check the activity before writing bytes and clean up only their newly created exclusive UUID file when metadata insertion fails.

## BUG-158 — operator selection (U5 candidate)

Open **Remaining personal data** inside an existing compliance erasure job. The panel starts closed and nothing is selected. Work on one record or file per operation: choose a candidate ID or an independently verified ID, deliberately reveal supported fields, then choose whole-field removal or highlight individual text ranges. Confirm subject ownership and absence of an evidence requirement before requesting the masked preview. A second unchecked acknowledgment and explicit irreversible-removal action confirm that exact preview. The file tab likewise starts with an empty file ID and its own two attestations. Protected outcomes and incomplete candidate coverage remain visible.

The RU/EN/HE panel uses the current human session through a no-store, allowlisted BFF. It stores only an actor/job-bound recovery pointer and the exact ID/digest/range selection in sessionStorage; source text and masked content are never persisted there. Closing or changing the selection clears source values. After a lost confirmation response, read the saved operation; no automatic confirmation or replacement operation runs. A restored field preview requires another deliberate source review before confirmation, checking the same source digests. Files left pending offer an explicit retry of the same operation.

U3 and U4 are independently accepted (c0cf16d4 / 41e110dc). U5 awaits independent browser/BFF verification; no real person or file was erased. The UI implements selected approved operations, not a certification that every trace of a person's data has disappeared.

2026-10-15 — BUG-160 consistency candidate: legacy audit erasure invalidates warm cache after committed redaction and on partial failure; asynchronous cache loads are fenced by generation and tenant. Terminal erasure events use job IDs instead of reintroducing the target email. Native contact writes persist only the selected contact, serialize with erasure and consult durable erased-field evidence; unrelated contacts are not recreated from a cached workspace. Position/primary changes remain available when erased fields remain unchanged. Independent verification and wave release are pending. No retention TTL or scheduler is added; automatic retention policy remains unresolved.

### BUG-160 — настройки сроков хранения

Экран `/app/compliance/retention` сохраняет сроки, событие отсчёта, выбранное основание и заметки организации. Сохранение не запускает общее автоматическое удаление или обезличивание. Встроенные строки помечены **Example — unapproved**: их сроки и основания являются неподтверждёнными примерами, а не утверждёнными правовыми нормами. **Custom** обозначает сохранённую строку организации, а не факт юридического согласования. Пользовательские значения и заметки сохраняются без изменений.

Автоматическая очистка raw supplier evidence работает отдельно по своему существующему контракту. Общий retention требует утверждения категорий, события отсчёта, срока, действия и исключений/hold. Финансовые документы, отправленные КП, legal evidence и аудит сохраняют исключения BUG-158; этот экран не разрешает их удаление. Тексты этого существующего экрана остаются на английском.

### FEAT-131 U3 — явные роли в рабочем интерфейсе и MCP

В созданном RFQ и текущем неотправленном черновике КП редактор участников требует точные компании для шести ролей и явную схему сделки. Исторические пустые роли не подставляются по названиям. Перед сохранением оператор просматривает выбор; изменение pricingParty пересчитывает черновик существующим алгоритмом. Отправленная редакция остаётся неизменной: сначала создаётся новая редакция. В заказе роли доступны только для чтения; перед отправкой КП показан итог участников.

Создание заказа сначала читает `/quotations/:id/conversion-preview`: это именно принятая редакция, её роли и сумма без НДС, а не более новый черновик. После отдельного подтверждения передаются revisionId/no/hash и сохранённый Idempotency-Key. Восстановление после потери ответа сначала читает состояние, затем допускает только явно выбранный повтор прежнего запроса с прежним ключом. Смена ролей RFQ/КП использует такой же ограниченный порядок восстановления; новый ключ автоматически не создаётся.

Действия портала accept/decline/discuss передают точную редакцию, показанную пользователю. При неизвестном результате изменение блокируется и после перезагрузки; чтение текущего статуса не доказывает исход конкретного запроса. Для потерянного ответа portal decision или ручного legal-status интерфейс требует сверки менеджером/администратором и не обещает несуществующую кнопку автоматической сверки. В sessionStorage этих действий хранится только маркер, без текста обсуждения/имени принявшего. RFQ/КП role update и conversion сохраняют только ID/proof/key.

MCP сотрудников: `confirm_rfq_participants`, `confirm_quotation_participants`, `get_quotation_conversion_preview`, `confirm_quotation_conversion`. Записывающие инструменты требуют `confirmed:true` и заданный вызывающим ключ. Portal decision tools требуют revision proof из `portal_get_quotation` и стабильный ключ. Все используют native tenant/permission/recipient проверки; роли не дают доступ к порталу или комиссии. Факт принятия пользователем и выпуск в production фиксируются отдельно от инженерной проверки.

### BUG-215 — исправление заполненных исторических финансовых фактов

Для `historical_completed` + `recorded` пользователь с `purchase_order.write` и `pricing.cost.read` открывает отдельный раздел «Исправить финансовые факты». Разрешены заполненные суммы закупки/продажи, обозначения валют, стороны и 1–200 строк. Сначала отображаются прежние/новые значения, затем требуется причина и подтверждение, что изменяются только исторические сведения. Итоги не вычисляются из строк, смена валюты не конвертирует суммы. Для изменения суммы продажи нужна указанная валюта. Дата продажи остаётся пустой, если в документе её нет. Изменение даты выполняется отдельным действием «Исправить реквизиты».

Связанная компания меняется только выбором точного tenant ID; её имя берётся из CRM. Имя без ID можно исправить только у уже несвязанной стороны; совпадение с названием CRM не создаёт связь. Unlink не поддерживается. Склад, оплаты, AR/AP, PO/SO, счета и отгрузки не изменяются; связанные операционные документы сверяются отдельно. Active/voided/cancelled недоступны.

PATCH `/direct-trade-records/:id/financial-correction` принимает expectedUpdatedAt/reason/evidenceOnly/facts и Idempotency-Key; он и чтение квитанции требуют `purchase_order.write` и `pricing.cost.read`, потому что форма заполняется закупочными суммами, скрытыми без права на себестоимость. GET того же пути с тем же ключом читает квитанцию только для текущего tenant/actor с актуальным правом записи. `not_observed` не доказывает откат. После неизвестного ответа форма сохраняет точные body/key в sessionStorage текущего пользователя, блокирует новый запрос и сначала читает квитанцию; явный повтор использует только прежний запрос. Успех очищает сохранённую операцию.

### FEAT-058 — управление логином и email (U3 candidate, 2026-10-16)

В «Настройки → Пользователи → Логин и email» администратор видит текущие данные, ожидающий адрес и срок подтверждения. Изменение требует причины и отдельного подтверждения. Новый email не заменяет самостоятельный логин. Смена логина и подтверждение email завершают прежние сеансы и отменяют ссылки сброса; существующая кнопка сброса пароля остаётся отдельным действием.

Ссылка подтверждения открывает страницу без изменения учётной записи. Только явное подтверждение выполняет POST; секрет из fragment сохраняется лишь в памяти страницы и удаляется из адресной строки. После перезагрузки нужно заново открыть исходную ссылку. После потери ответа можно явно повторить тот же token: backend возвращает существующий результат, не создавая новый запрос.

После неизвестного результата административного изменения форма блокирует новые действия. В sessionStorage остаются только scoped ID/key/kind операции, без предложенного логина/email или token. «Проверить статус» читает точный receipt без повторной отправки. Отсутствие receipt не доказывает отсутствие изменения: требуется административная сверка; автоматической разблокировки или новой mutation нет. Подтверждённый receipt восстанавливает текущие данные. Статус «принято провайдером» не означает доставку письма; failed/partial/unknown/suppressed отображаются отдельно.

### FEAT-063 U1 candidate — 2026-10-16

POST /communication/ai-email-draft prepares and saves a draft only. Required permissions: ai.use, inbox.write, communication.send and entity-specific read; current principal grants, sender mailbox and any supplied thread are checked before generation and before saving. Inputs: entityType (rfq, quotation, sales_order, supplier_inquiry, claim), entityId, recipient, senderIdentityId, lang (ru/en/he), intent (reply/request_information/follow_up/send_document), tone (neutral/friendly/formal), persona (sales/procurement/claims); optional selectedText (1200 chars), threadId. Quotation additionally requires exact revisionId/revisionNo/revisionSnapshotHash and recipient email belonging to a CRM contact of that revision's quoteRecipient company (legacy exact requesterCompanyId only).

Provider generation happens outside DB locks, with one attempt and a 30-second deadline. Facts are explicitly projected, up to 12 lines/240 chars, at most five messages/1200 chars; total input ceiling16000. Internal notes, cost, margin, balances and prices are not included. Mixed claim text is included only as an explicit operator-selected fragment. Missing financial facts remain placeholders; this is not a quotation calculator. Only an exact subject/body JSON result is accepted. Usage/cost are nullable; unknown cost is not zero.

Native CommunicationDraftWorkflow persists the draft and audit in the caller transaction; the draft-only method cannot call the sending branch even under autonomous policy. Without explicit threadId each generation creates a new linked draft thread owned by the operator; with threadId it preserves the existing subject and verifies exact entity/recipient/thread access. Repeated generation may incur another provider charge and creates another draft; no automatic retry or exactly-once provider billing claim. Existing send/approval/revision/idempotency contracts are unchanged. New entity UI awaits U2; Inbox keeps its existing body-only contract with the shared generator. Live provider/mailbox UAT is not established by stub tests.

### FEAT-063 — entity AI draft UI (U2 candidate, 2026-10-16)

RFQ/SO operational composers, Claims and separately labelled supplier-inquiry correspondence offer AI draft controls; native quotation delivery uses its exact current revision/recipient/sender and retains PDF selection and send confirmation. Choose recipient language, intent, tone and role, generate, review the saved draft, then explicitly Apply subject/body. Applying does not send. Changes to text/source/recipient/selectors while generation is pending make the response inapplicable; manual text remains intact. The supplier inquiry official delivery preview/send is unchanged.

Prices and internal notes are excluded; missing facts remain placeholders. Truncation and unknown cost are visible. Errors distinguish access, stale source, provider authentication/rate limit, invalid output and uncertain result. A lost reply may leave a saved draft and incur a charge: inspect Inbox before another deliberate generation; no automatic retry. No generated content or recipient is stored in browser storage. The existing Inbox thread AI workflow remains body-only with its prior UI/response contract; it shares the U1 generator, not the new subject/selectors UI. Generic unlinked Inbox compose has no entity AI context.
# Employee Telegram linking (FEAT-119)

Employee Telegram linking: Settings → Messenger accepts a previously confirmed numeric Telegram ID. An unlinked `/start` is rejected before Inbox creation; it does not reveal the ID in Inbox. The current settings screen has no automatic ID discovery. If the ID is unknown, obtain confirmation before making a manual link; portal self-service verification is a separate flow.

# Landing assistant: theme and keyboard (FEAT-128)

The legacy landing assistant follows the landing light/dark toggle independently of the signed-in app theme. It is reachable in isolated development `legacy_saas`; the supported production `single_company` profile redirects `/` to login and does not expose this chat. Production `legacy_saas` remains prohibited. Opening focuses the question field; Escape or Close returns focus to the launcher. The non-modal panel leaves the landing available, and closed controls are absent from keyboard navigation. Closing clears the captcha token when its widget is unmounted; a required captcha must be completed again. Existing 300-character limit, Enter to send and Shift+Enter for a new line remain. These interface changes do not demonstrate live AI availability or invite/reset email delivery.

# FEAT-103: обзор портала на узком экране

На узком экране приветствие и пояснение overview располагаются над кнопками; создание запроса по-прежнему зависит от canPlaceOrders, экспорт выписки остаётся недоступным действием. Состав ленты, RFQ list и financial projection не расширен: фильтры статуса/поиск по номеру работают с существующими данными. Отсутствие financial source отображается как недоступность, а не подтверждённый нулевой долг. Расширение payments/trials activity и subject/channel пока ожидает отдельного решения владельца.

## FEAT-104: оплата в этапах заказа

2026-10-25: владелец утвердил завершение этого сценария без онлайн-эквайринга. Для расчётов портал показывает сумму из ledger и существующий контакт назначенного менеджера (имя/email; отсутствие контакта обозначено явно). Интеграция платёжного провайдера — отдельное расширение, не скрытый незавершённый шаг текущего заказа. [Протокол решения](../tasks/verification/2026-10-25-feat104-no-acquiring.md).

Закрытие заказа не подтверждает оплату. В портале этап Paid завершён только при нулевом открытом остатке существующей записи finance ledger; без записи сведения об оплате недоступны. Для отменённого заказа operational этапы остаются pending, исторический заказ не получает такой pipeline. Суммы и просрочка читаются из прежнего PaymentSummary. Онлайн-оплата не включена; для обращения к менеджеру сохраняется текущая подсказка о почте/мессенджере.

На узком order detail подсказка для связи с менеджером располагается под номером/метаданными. Этапы заказа локализованы RU/EN/HE; при нехватке ширины их можно прокручивать внутри отдельной области, в том числе клавиатурой. Прокрутка не меняет статус или оплату.

## FEAT-105: граница существующих отгрузок и баланса

Shipment detail отражает сохранённые строки и события; частичные данные не дополняются предполагаемыми этапами. Получение клиентом здесь не подтверждается. Баланс показывает задолженность раздельно по валютам и зафиксированные погашения из журнала; эти записи не означают подключение банковского или carrier API. Без источника отображается unavailable, а не нулевой баланс. Новые сведения о получателе/окне доставки, доступном кредите и интеграциях пока не согласованы.

На узком shipment detail пояснение read-only располагается под номером отгрузки, маршрутом и ссылкой заказа, не закрывая их. Статус отгрузки этим изменением не редактируется.


## FEAT-106: мобильная таблица цен КП (candidate)

В портале описание позиции переносится полностью; количество, цена и сумма сохраняют собственные колонки. На узком экране прокручивается только таблица строк, доступная с клавиатуры и touch в RU/EN/HE. Итог и исключённые позиции остаются вне прокрутки. Коммерческие значения, PDF и действия клиента не изменены. Независимая проверка четырёх представлений ещё требуется; исправление не означает выпуск.

### BUG-158 U6 — поиск после обезличивания контакта (принято 2026-10-17)

Списки оставшихся записей используют точное совпадение email либо журнал удаления поля email у существующего контакта именно текущим заданием и tenant. Это только связь для поиска: оператор по-прежнему отдельно подтверждает запись, поля и принадлежность файла. Связь компании сама не разрешает удаление.

В панели «Проверить оставшиеся данные» оба файловых списка имеют «Следующая страница» (50 ID). Страницы доступны только human session с прежними разрешениями; company visibility и native Inbox access сохраняются. Кандидаты файлов — доступные activity-вложения, связанные с компанией контакта; general activity attachments также находят подтверждённого пользователя как uploader. Operational/unknown parents в этот исполнительный список не включаются и остаются защищёнными. Пустой список, ошибка загрузки и отказ доступа отображаются отдельно. Переход страницы не создаёт preview/confirm; новые ответы не заменяют список другого задания/хранилища.

Informational assessment остаётся отдельным compliance-wide отчётом, не разрешением native-чтения или удаления. Его КП охватывают все подходящие RFQ, а не первые 50; `sourceCoverage` перечисляет защищённые Wiki/provider/generated/linked документы, неподдержанную portal/Telegram identity и несканированные произвольные тексты/внешние хранилища без вымышленных нулевых счётчиков. `completeErasure=false`. U6 независимо принят; файловые изменения U7–U8 описаны ниже. Выпуск подтверждается отдельным протоколом.

### BUG-158 U7/U8: local file identity and recovery (independently accepted, 2026-10-17)

Selected activity-file deletion now uses the same native path meaning as Attachment/CRM readers: cwd-relative or absolute, then constrained to the configured absolute uploads root. Traversal, symlinks, hardlinks, escapes and unavailable identity are preserved. New intents pin the resolved absolute path and content hash; previous absolute intents retain recovery compatibility. Original metadata remains part of confirmation targeting.

The internal collision scan pages through Attachment.storageKey, CrmActivityAttachment.storagePath and WikiDocument.storagePath in batches of 256, including foreign-tenant references without exposing their identifiers. The former 10,000-reference cutoff is removed. Missing or unresolvable reference identities and incomplete scans never authorize unlink. One elapsed five-second budget covers each preview/confirm/retry, including locks, queries and file checks; confirm passes its remaining budget into retry. A timeout before durable intent performs no deletion; after intent, uncompleted files remain pending. Each retry repeats the complete scan.

Storage registration, identity changes and removal share a transaction-only advisory lock with scan/unlink/receipt. An idle pending intent does not block unrelated uploads or metadata edits. The selected row, its activity parent and protected attachment references retain their existing guards. Native Wiki and ordinary attachment registration validate bytes after acquiring the fence; keyed attachment reservation remains pending until its ready transition validates bytes under the fence. Ready keyed replay also rechecks its row under the fence before repairing missing bytes.

A known safety failure before intent preserves the file without a marker, quota change or erasure log. After intent, failure, changed content or interrupted receipt stays file-local pending: no automatic abort, administrator takeover or background deletion is added. Retry requires the same actor and current access. Restoring that access may be necessary. Reading a receipt never retries deletion. Protected finance, legal, provider and operational evidence stays preserved. Independent acceptance is recorded in tasks/verification/2026-10-17-bug158-remaining-coverage.md. Final release remains pending. This is not a claim of complete erasure or fulfilment of a real subject request.

### BUG-158 U10 — explicit Portal subject erasure (local candidate)

The existing residual review/preview/confirm/get endpoints accept the closed `portal_subject/v1` kind. Review requires exact `portalUserId` and `membershipId`; preview also requires `subjectConfirmed: true`, the reviewed `sourceDigest` and an idempotency key. Only a current human compliance session with company read/write permissions and native company visibility can use it. Ordinary text operations retain their existing credential behavior.

The preview states the exact effect. Every selected membership is suspended; its invite and Telegram fields, tenant response caches and challenge personal payloads are cleared, tenant tokens revoked and typed tenant reset grants removed. When the user has any other membership (including suspended/invited memberships), global email, name, password and authorization epoch remain unchanged. Only an exclusive identity receives an anonymous email/name, null password, one epoch increment and removal of all typed portal reset grants. Company relations, company names and business documents are retained. Other tenant IDs, names and credentials are not included in the receipt.

Confirm rechecks all memberships under the same global user fence used by invitation, credential and Telegram writers; a changed membership/source requires a new preview. Erased memberships cannot be reinvited from old forms. A late response-cache writer cannot publish or return its response after suspension. Effects, anonymization log, audit event and receipt commit atomically; repeated confirmation and GET recover the exact completed result without another epoch change. No new routes, automatic identity matching, provider calls or bot-configuration changes are introduced. U10 independent verification and release are separate gates.

## BUG-158 U11 — выбранные персональные Messenger-привязки (локальный кандидат)

В существующем human-session residual review → preview → confirm → receipt добавлен `messenger_subject/v1`: точный `messenger_user_links` либо `crm_company_channels` ID, `subjectConfirmed: true`, source digest и отдельный эффект. Email/username не служат доказательством принадлежности. Для привязки нужны текущие `settings.read` и `settings.manage`, для канала — `companies.read`/`companies.write` и видимость компании; в обоих случаях требуется `compliance.manage`.

`identity-erasure` делает выбранную персональную запись неактивной, заменяет адрес на немаршрутизируемый tombstone и очищает персональную метку. Для канала компании `field-redaction` меняет только выбранные Unicode-spans/whole-field label. Каналы с quotation/shipment delivery evidence возвращают `protected_reference`; bot tokens/webhooks, другие users/tenants и immutable audit сохраняются. Повторный confirm/get восстанавливает receipt.

Native bind не восстанавливает удалённый адрес; отправка сотруднику заново читает DB под блокировкой точного адреса. Logistics перед отправкой повторно проверяет точный ID и актуальный адрес активного канала. Инициация отправки сериализована с удалением, ожидание провайдера вынесено за DB-блокировку. Уже отправленное провайдеру сообщение не отзывается. Это локальный кандидат: автор тесты не запускал, независимая проверка и выпуск ещё не заявлены.

Logistics резервирует новое delivery evidence под той же row-блокировкой и проверкой активного адреса, поэтому поздний writer не записывает старый адрес из ранее загруженного списка каналов.
# BUG-158 U12: выбранный текущий текст (локальный кандидат)

Если операция удаляет собственный `CrmActivity.createdBy`, её автор может восстановить только exact completed receipt по actor-bound operation и подтверждённому erasure log. Свежие compliance/company permissions и видимость компании проверяются повторно; исключение не раскрывает source и не разрешает новый review/preview/edit после утраты native author label.

`current_text/v1` использует существующие residual review → preview → confirm → receipt. Перед review оператор явно подтверждает субъект; preview отдельно фиксирует поля, Unicode-spans либо очистку целого поля, exact source digests и эффект. Старый payload без kind сохраняет прежнюю семантику. Новые операции используют canonical JSON digest, устойчивый к порядку ключей PostgreSQL JSONB.

Доступны текущие RFQ/Inbox/CRM/AI поля, `SalesQuotation.notes/customerMessage` только у невыданного draft, текущие поля Task и SupportTicket/SupportTicketMessage. Личный span в AI-тексте другого автора допускается; целое поле такого автора сохраняется. `CrmActivity.createdBy` — свободная строка, поэтому обрабатывается явным выбором текста, без выдуманного ID автора. Task и Support role snapshots требуют точного stored role ID; статусы, назначения, SLA, TaskEvent и quotation revisions/timeline/acceptance не изменяются. Наличие generated/linked document, delivery либо issued/sent/accepted evidence защищает КП независимо от утверждения оператора. Staff-only support messages недоступны tenant operator.

`private-view-deletion` удаляет выбранную целиком private UserSavedView только при совпадении владельца с проверенным субъектом и native actor access: чужая private view не раскрывается даже compliance operator. Team/everyone остаются с `shared_view_preserved`; произвольного фильтра JSON scrub нет. После потерянного ответа используется тот же operation ID; повторный confirm/get возвращает receipt без повторного удаления.

Erasure обновляет native quotation version, сбрасывает кеш и исключает сохранение старого объекта; генерация документа проверяет исходную версию под блокировкой перед записью. Task writers используют CAS; support assignment сохраняет snapshot при неизменном assignedToId. Свежие обычные изменения после перечитывания остаются доступны. Автор проверки не запускал; independent verification, UI U14 и выпуск отдельно.


### BUG-158 U13 — selected local files (implementation; independent verification pending)

The existing file preview endpoint accepts `kind: local_files/v2` with explicit `{store,id,subjectConfirmed:true,notEvidence:true}` files. Stores are `attachments`, `crm_activity_attachments`, and `wiki_documents`. Omitting kind retains the legacy CRM-only `activity_files` contract and recovery. New payloads use canonical JSONB digests; IDs never authorize an action by themselves.

Wiki requires the current human compliance session plus `settings.manage`, without unrelated company permissions. Attachment draft parents are RFQ, quotation and Inbox message; their current native access and server evidence predicates are reused from current-text review. Issued/sent/provider/source/financial/unknown files remain preserved. The `draft_attachments` candidate selector returns native-access-filtered Attachment IDs associated with the selected uploader; Wiki candidates are tenant-local IDs requiring explicit subject confirmation. Candidate lists do not establish ownership.

Confirmation publishes durable pending intents before touching bytes. Pending Wiki documents are excluded from list/content/download/search/AI search, and native delete, locale deletion and replacement check the intent before any old-file effect. Recovery rechecks current access, parent evidence, the exact local identity and the complete paged three-store alias scan under the existing storage fence and common five-second deadline. Shared bytes, foreign aliases and replacement bytes are preserved without exposing other IDs. External URLs are never deleted remotely. Empty storage metadata has the separate `metadata_deleted` result; only stores that reserve quota refund it, once in the receipt transaction.

Native Wiki replacement/deletion commits row/quota changes before old-file cleanup. Cleanup holds the storage fence, verifies the captured bytes and requires zero remaining references; a rollback therefore retains old files. If postcommit cleanup cannot prove safety it preserves bytes and emits a storage-recovery warning. Locale deletion handles exact registered rows, never recursively deletes an upload directory. Compliance erasure itself continues to use durable pending recovery rather than claiming deletion of preserved bytes. U14 operator controls and independent proof/release remain separate.

U14 shared portal review: shared_global_identity_preserved is an informational constraint. The panel retains the explanation and allows evidence acknowledgement and preview of selected-membership effects; other protected or unknown review reasons still block preview.
# BUG-160: подготовка исполнения политики хранения (U1, кандидат)

Утверждённая политика `2026-10-22/v1` доступна в защищённом retention API отдельно от старых примеров. Оператор создаёт preview, видит неподключённые категории как `not_configured` с неизвестным числом кандидатов, задаёт hold с причиной/владельцем/пересмотром ≤90 суток. Просроченный hold остаётся действующим до явного release. Preview не разрешает очистку; в U1 активация отклоняется до готовности адаптеров и защиты восстановления. [Маршруты, ограничения и контракт](RETENTION_EXECUTION.ru.md). Изменение относится к API; операторская UI интеграция предусмотрена следующей единицей.



## BUG-160: получение старого результата после минимизации

Операция удаления сохраняет минимальное подтверждение и прежний ID. `payloadMinimized: true` означает, что исходный выбор и частные копии уже удалены; результат исполнения и исключения сохранены. Просроченный preview требует нового явного выбора. HTTP 409 `IDEMPOTENCY_RESPONSE_REDACTED` подтверждает отсутствие сохранённого частного ответа, а не необходимость повторить бизнес-действие: проверить текущий ресурс или обратиться к оператору. Истёкшая preparation извлечения возвращает `expired`; подтверждённые действия и source evidence сохраняются. Первая автоматическая очистка рабочих данных пока выключена до согласования кандидатов.

### BUG-160: проверенное ручное рассмотрение (U5)

Экран `/app/compliance/retention` показывает утверждённый каталог, версию, режим исполнения, отчёты кандидатов и запреты очистки. Ошибки доступа/загрузки не выдаются за отсутствие записей. Старый API индивидуальных настроек сохраняется, но его `isActive` не включает очистку и не переопределяет утверждённые правила.

Отключённые сотрудники рассматриваются через 90 дней от более поздней даты отключения и окончания обязательств; неактивные контакты, переписка/черновики и материалы — через 24 календарных месяца от более позднего подтверждённого события. Новое штатное отключение сотрудника фиксирует `disabledAt`; повторное отключение не сдвигает дату, включение её очищает. Для старых данных оператор явно указывает даты, подтверждение завершения отношений/гарантий/споров/расследований и причину. История этих подтверждений сохраняет автора, даты, ревизию и отпечаток источника; конкурентная или устаревшая правка отклоняется.

Система дополнительно проверяет текущие долги, заказы, RFQ, претензии и выданное на испытания оборудование через владельцев этих процессов. Новое деловое событие после проверки отменяет её актуальность. Неизвестные обязательства/связи, активная запись, ошибка проверки и действующий запрет исключают готовность. Успешный результат испытания не равен возврату/продаже оборудования. Для файлов без доказанной связи с компанией автоматическое определение завершения обязательств недоступно; это видно как исключение.

«Выбрать для отдельного рассмотрения» передаёт только точный тип и ID в существующий селективный интерфейс BUG-158 после выбора существующего задания. Поля, диапазоны текста, файлы и подтверждения оператор выбирает заново; удаление по общему email этим экраном не создаётся. Готовность к рассмотрению никогда не означает разрешение планировщику удалять запись. Финансовые документы, отправленные КП, юридические подтверждения и бизнес-аудит сохраняются и подлежат ежегодному пересмотру правил. Первое удаление рабочих данных остаётся за отдельным просмотром кандидатов владельцем.

Для отключённых доступов портала действует отдельный источник `portal_membership`: ID строки доступа остаётся в пределах текущего арендатора. Точная передача в BUG-158 включает одновременно `portalUserId` и `membershipId`; общая учётная запись не считается принадлежащей одному арендатору. Новый переход в `suspended`/`revoked` фиксирует `disabledAt` транзакционным триггером во всех штатных путях записи; изменение языка дату не сдвигает, восстановление доступа её очищает. Старые строки не получают искусственных дат. Готовность возникает только после отдельного подтверждения старых дат/обязательств; чужие членства и глобальная идентичность не изменяются предпросмотром.

2026-10-23 — BUG-160 U1–U7 independently accepted and released in 83756c7b. Bounded resumable reports, DB-fenced scheduled adapters and explicit report approval are available. Default preview_only; no production cleanup activated. Off-host journal enrollment, host diagnostics and owner review of the first actual candidate report remain pending. Contract and limits: [RETENTION_EXECUTION.ru.md](RETENTION_EXECUTION.ru.md).

### FEAT-066: действия после проверки письма (U7b, независимо принято локально)

Сначала сотрудник сохраняет проверку извлечённых данных письма. Затем выбирает действие: создать товар или компанию, создать либо дополнить RFQ, КП или заказ, обновить закупочную цену поставщика. Интерфейс использует сохранённую проверку и актуальную версию выбранного документа. Историческая проверка, изменившийся источник и несохранённые решения требуют актуализации перед действием.

Подготовка показывает источник, изменения и последствия. Запись выполняется только после отдельного подтверждения сотрудником; согласие изначально не отмечено. Новый товар или компанию сотрудник затем явно выбирает в проверке письма — создание само по себе не связывает их с извлечённой строкой. Если справочник ответственных недоступен, можно выбрать себя; назначение другого сотрудника требует доступа к штатному справочнику.

Перед отправкой подтверждения интерфейс сохраняет точный запрос и ID операции в рамках текущего пользователя и организации. После перезагрузки либо потери ответа он запрашивает результат, не повторяя запись автоматически. Явный повтор использует тот же запрос и ID. Подтверждение исходных строк заказа и подтверждение добавленных строк имеют отдельные области действия; старое согласие не распространяется на новые строки.

Независимая проверка U7b завершена: девять реальных действий, восстановление результата, representative RU/EN/HE и production build приняты. U8 public API/MCP также принят: агент использует ту же подготовку, отдельное подтверждение и восстановление результата по ID операции. Автоматическая обработка писем не включается. Выпуск новых частей ещё не выполнен.

### FEAT-106: публикация проверенного PDF в портале (U2, независимо принято локально)

В разделе «Документы» сотрудник с правами на публикацию выбирает точный фискальный или связанный документ, проверяет получателя и заказ/компанию. PDF должен быть загружен штатным способом во вложения этой же компании или заказа. Выбор и загрузка файла сами по себе его не публикуют.

После подготовки сотрудник проверяет документ, получателя и файл и отдельно подтверждает публикацию. Замена файла и снятие публикации также требуют подтверждения. Это проверка сотрудником, а не подтверждение подлинности через API фискального провайдера; произвольные ссылки провайдера не загружаются.

После неизвестного ответа экран восстанавливает текущее состояние через GET. Повторная запись не отправляется автоматически; намеренный повтор сохраняет тот же запрос и ID операции. Потеря прав, изменение документа или новой версии привязки требуют актуального просмотра.

В портале наличие опубликованной привязки означает возможность запросить скачивание с повторной проверкой. Удалённый, изменённый или недоступный файл не выдаётся; финансовые подтверждения продолжают защищаться существующими правилами PII. Серверная часть U1 и интерфейс U2 независимо приняты. Проверены реальные native uploads и портал для трёх источников, восстановление ответа, права и мобильные экраны. Public HTTP и шесть tenant MCP-инструментов U3 также независимо приняты: тот же сервис, явное согласие, текущие права и GET-восстановление без автоматического повтора записи. Общий выпуск ещё впереди.

### FEAT-130: явный переход OAuth-подключения (независимо принято локально)

Существующий список собственных AI-подключений показывает refresh policy понятным статусом и точный несекретный ID. Старый режим сопровождается последовательностью: новая регистрация во внешнем клиенте, вход/consent, проверка новой строки и безопасного чтения, затем отдельный отзыв старого по точному ID. Одинаковые имена и lastUsedAt не означают успешную замену; unknown/missing policy показываются как неизвестные. Открытие инструкции ничего не изменяет. Настоящие подключения в рамках инженерной проверки не отзываются. Независимая приёмка завершена; общий выпуск ожидается.

## FEAT-105 — сохранённый получатель и кредитный лимит

В деталях отгрузки получатель берётся только из versioned shipTo snapshot доступного заказа. Точный sourceSalesOrderId имеет приоритет; номер используется только при отсутствии ID и единственном собственном заказе. Адрес назначения и текущие контакты не подменяют сохранённого получателя. Без достоверного snapshot показывается «Не указан». ETA остаётся ожидаемой датой, не подтверждённым окном перевозчика.

На балансе отдельно показаны установленный кредитный лимит своей компании и его валюта, включая нулевой лимит. Эта настройка видна и при отсутствии ledger entries, но не превращает недоступный долг в нулевой. Нет расчёта available credit, конвертации валют или разрешения новых заказов по лимиту. Получатель, ETA и лимит доступны только для чтения; подтверждение доставки и платёжные интеграции не включены.
## Черновик прямой сделки (FEAT-181)

В «Прямых сделках» откройте форму, выберите тип сделки и добавьте позицию с количеством. Введите известные сведения о клиенте и документе, при необходимости укажите исходное письмо. Нажмите «Сохранить черновик». Неизвестного поставщика и валюту закупки можно оставить пустыми. Для закупочной цены или суммы, включая ноль, нужна подтверждённая валюта. Отдельные файлы можно приложить в карточке проведённой сделки.

В общем реестре используйте поиск по номеру черновика, реквизитам или клиенту и откройте результат в разделе «Черновики». После перезагрузки черновик сохраняет клиента, позиции и привязку к письму. Укажите поставщика и валюту, при необходимости добавьте закупочные цены, затем сохраните изменения. Когда реквизиты заполнены, нажмите «Провести сделку». Откроется обычная карточка с номером TRD и тем же идентификатором. Старая ссылка на черновик также откроет эту сделку. До проведения черновик не входит в оборот и не создаёт складских движений или задолженности.

# Рабочее уточнение 2026-11-04: прямые сделки и черновики

Эта часть описывает локальный кандидат волны Notion; независимая приёмка и выпуск фиксируются отдельно в `tasks/verification/2026-11-04-*.md`.

- Список прямых сделок сохраняет максимум200 записей на страницу. Клиент читает `items,total,limit,offset,hasMore,nextOffset` и продолжает по `nextOffset` до `hasMore=false`; одна большая `limit` не заменяет обход страниц. Набор в каждой странице читается в repeatable-read snapshot, стабильный sort имеет id tie-breaker. Между разными запросами snapshot всего меняющегося реестра не обещается.
- `expectedArrivalDate` — ожидаемое прибытие в компанию, не обещанная дата клиенту; date-only сравнения используют UTC день, как существующие ISO даты проекта. `arrival=overdue` означает дату раньше текущего UTC дня, `due_week` — следующие7 дней начиная сегодня. Записи с ручной стадией delivered/closed исключены из этих follow-up фильтров.
- `trackingStage` — ручная отметка quoted/client_confirmed/supplier_ordered/shipped/delivered/closed. Это не доказательство оплаты, складского движения или доставки и не замена status/mode; старые записи остаются без стадии и ETA. Изменение сохраняется через native details с причиной, current-version CAS и аудитом, повтор использует исходный ключ.
- Примечание TRD в create/details вмещает до30000 символов без автоматического обрезания. Лимит одинаков в API и формах; это расширение текста, не новый журнал комментариев.
- В текущей сделке (`direct_active`, «Требует продолжения») откройте «Исправить реквизиты», измените «Имя покупателя», укажите причину (5–1000 символов) и сохраните. Поле принимает до 300 символов и доступно, когда покупатель записан текстом или ещё не указан. Совпадение имени с карточкой CRM сохраняет текстовый способ ввода. В карточке раскройте «История имени покупателя» для просмотра старого и нового имени, причины, автора и времени.
- Внутренний `PATCH /direct-trade-records/:id/details` принимает `details.customerCompanyName`. Публичный `PATCH /api/v1/direct-trade-records/:id/buyer-name` принимает только `customerCompanyName`, `reason` и `expectedUpdatedAt`. Для обоих используйте заголовок `Idempotency-Key` и версию из карточки. Для MCP вызовите `get_direct_trade_record`, затем после подтверждения `correct_direct_trade_buyer_name` с тем же номером версии и ключом операции. Запись доступна сотруднику с `purchase_order.write`. Карточка GET показывает `buyerNameHistory` сотруднику с правами чтения и записи закупок. Совпадение после удаления крайних пробелов возвращает `400 DIRECT_TRADE_BUYER_NAME_UNCHANGED` для исправления только имени. При изменении других реквизитов в историю попадают только эти реквизиты. При конфликте версии перечитайте карточку и проверьте имя. Идентификатор клиента CRM, поставщик, суммы и документы сохраняются.
- Привязка клиента исторической recorded записи: пользователь с `purchase_order.write` и `pricing.cost.read` открывает существующую форму «Correct financial facts» / «Исправить финансовые факты» → CRM company → причина и evidence-only acknowledgement. API: `PATCH /direct-trade-records/:id/financial-correction`, `facts.customerCompanyId`, `expectedUpdatedAt`, `reason`, `evidenceOnly:true` и `Idempotency-Key`; чтение receipt требует тех же прав. Receipt показывает before/after; балансы и связанные документы не меняются и сверяются отдельно. Для такой исторической записи попытка изменить клиента через `/details` возвращает ссылку на этот контракт. Исправление активной операции этим историческим механизмом не разрешается.
- В SO `status=open` показывает подтверждённые незавершённые заказы; `status=draft` — черновики; `status=draft_overdue` — черновики с прошедшей обещанной датой. Сводка `summary.open/drafts/overdueDrafts` относится к той же поисковой строке и компании до pagination. Drafts не входят в open counters/dashboard. Сотрудник открывает черновик и явно подтверждает либо отменяет существующим действием; автоматического изменения бизнес-данных нет.

### Что делать, если договор закрыли до проведения черновика?

Откройте сохранённую запись в разделе «Черновики». Кнопка «Открыть договор» ведёт в связанную карточку. Если сделку нужно провести без этого договора, нажмите «Отвязать договор и отгрузки», затем «Сохранить черновик». До сохранения выбор можно отменить кнопкой «Отменить отвязку». Действие снимает связи только с черновика, сами документы сохраняются. После сохранения можно провести ту же сделку. Если другой сотрудник успел изменить запись, откройте актуальную версию и проверьте связи ещё раз.

## Рабочее уточнение 2026-11-04: iCount и возможности Эйлы

iCount читает полный проверенный snapshot через официальный doc/search, проходит bounded pages и обновляет существующие tenant fiscal documents без замены ID или native order links. Неполный источник не становится успешным пустым импортом; неизвестные cancellation/payment facts остаются unknown. FiscalDocument — зеркало документов провайдера, не источник native FinBalanceEntry: обновление импортированного invoice само по себе не записывает долг или оплату в native ledger.

Подключение выбирает один из двух режимов: Bearer API token с необязательным CID либо credential login с обязательными cid/user/pass. Замороженная авторская правка использует JSON POST на canonical HTTPS API, `auth/login` и только явный status=true с непустым строковым SID; Bearer token не используется как SID. Token mode проверяет read-only data capability и требует явного boolean status=true. HTTP200 без такого результата не подтверждает проверку/сохранение, неожиданный redirect отклоняется. Пароль сохраняет точные символы; secret fields другого режима не уходят на auth и не сохраняются. Срок действия зависит от конкретного токена/сессии. Авторские offline request/config/UI проверки и независимый AUTH-R1/R2 recheck приняты; FULL20/release и реальное подключение остаются отдельными этапами. [Официальный контракт](../tasks/verification/2026-11-04-icount-auth-contract-research.md), [авторский proof](../tasks/verification/2026-11-04-icount-sync.md). Минимальная read-only data capability реального аккаунта позднее подтверждена отдельным клиентским запросом; подключение/расписание не сохранялись и не активировались, sync не выполнялся. Live legacy billing issuance этим scope не подтверждается.

После обновления документов система сравнивает их источник с импортированным зеркалом за те же даты/клиента/валюту: identities, totals, cancellation/payment/credit pairs и remaining. Затем официальный `client/ledger(start_date,end_date)` даёт отдельную выписку клиента за период: начальный остаток, документы, `open_credit`, прочие движения, дебет/кредит и конечный остаток. Система проверяет каждую возвращённую строку и итог по единой формуле `opening − debit + credit`; не выводит клиентский долг только из неоплаченных invoices. В настройках iCount видны источник, пересчитанные итоги, период и полнота проверки. Сохраняется ограниченная summary до256KiB, без массива проводок и raw provider payload; повторная синхронизация создаёт новое наблюдение, а не финансовые записи.

В разделе миграции каждый тип данных показывает результат и счётчики. Непрочитанные клиентские записи остаются без изменений; их известное количество показано при частичном результате. Прерванная загрузка документов сохраняет уже подтверждённые изменения; неполные счётчики помечены как минимум, неизвестный остаток остаётся неизвестным. Ошибка или неподтверждённый итог не означают отсутствие прежних записей. Для полного успеха документов нужны подтверждённое сохранение и обе завершённые проверки — документов и выписок клиентов. История показывает начало и текущий статус; некорректный ответ показывается как ошибка, прежний результат запуска убирается. Перед повтором проверьте последний запуск.

Выписка обозначена как `provider_base`, ISO валюта неизвестна (`currencyCode=null`), `nativeLedgerCompared=false`. Это проверка возвращённой внешней выписки, а не сверка с native AR: FinBalanceEntry не меняется. Один общий момент состояния для нескольких provider calls не гарантирован; closing date не подменяется запрошенной конечной датой. Поддерживаемый объём:200 клиентов,2000 строк на клиента,10000 строк за запуск; превышение объёма/срока или неполные связи означает incomplete, не совпадение и не нулевой долг. [Точный контракт и лимиты](plans/2026-11-04-icount-client-ledger.md), [официальные источники](../tasks/verification/2026-11-04-icount-balance-contract-research.md).

На вкладке «Документы» компании разрешённому сотруднику отдельно показываются native баланс и external statement summary. Внешняя выписка доступна только для текущей единственной точной связи customer CRM-компании с iCount client ID в том же tenant; имя, VAT и supplier ID не заменяют эту связь. Используется последняя попытка document sync, включая failed/running; старая успешная сумма не подставляется. Нет связи/попытки — нет выписки; старый/неполный отчёт — unavailable/incomplete/unknown, не0. Last-run самого document import остаётся статусом интеграции и не доказывает полноту конкретного клиента.

Scheduler проверяет активные настроенные подключения раз в минуту, refresh interval по умолчанию60 минут, границы15–1440. Per-tenant exclusion общий для manual/scheduled path. Настройки показывают configured schedule, последнюю попытку, последнюю успешную синхронизацию и reconciliation. Успех и снятие собственного integration_sync предупреждения требуют подтверждённого сохранения и совпадения обеих проверок — документов и внешней выписки; failed/mismatch/incomplete не снимают тревогу и не обновляют last-success. Частота повторов ограничивается последней попыткой отдельно от успеха. ICOUNT_AUTO_SYNC_ENABLED=false по умолчанию означает staged code: FEAT-149 остаётся незавершённой до включения в принятом выпуске и наблюдения естественного scheduled run.

Эйла читает customer documents и native customer ledger разными узкими API; разница их происхождения видна в контракте. Прямые сделки доступны только в customer-facing projection; customerPayment остаётся unknown/direct_trade_payment_not_disclosed. Исполнителя задачи выбирает явно из минимального active-human directory. Комиссия клиентского заказа видна по решению Олега. Закупочные цены, маржа, supplier-linked data и raw attachments не открываются.

Для исходящей sourced отгрузки действительного customer SO доступны существующие native-generated PDF разрешённых видов с проверкой parent/tenant/provenance/hash/size. Отдельный раздел `relatedOrderDocuments` показывает подходящий существующий invoice её текущего заказа с `scope=sales_order`, `sourceSalesOrderId`, `shipmentCoverage=unknown`: цены и итог относятся ко всему заказу, распределение по частичной отгрузке не вычисляется. Список и скачивание повторно проверяют текущих клиента/продавца/заказ/продажные строки и native snapshot. Все заполненные participant roles должны указывать на одного текущего canonical customer; непустые notes, отдельные buying parties, неизвестный layout и устаревшие реквизиты исключают документ. Скачиваются точные сохранённые PDF bytes, без генерации на чтении. Реальный native positive proof выполнен для RU; default invoice templates EN/HE отсутствуют, их доступность не обещается. Это строгая часть существующих документов, без гарантии invoice или полного таможенного комплекта для каждой отгрузки. Произвольные uploaded/supplier файлы закрыты; для human дополнительно требуется dashboard.read.

Настройки service account показывают точное clipboard copied/fallback состояние; токены проверяются hourly/bootstrap, 30/7-day предупреждения durable и не повторяются после ack/restart. Все описанные изменения этой волны остаются локальным кандидатом до решения root, общих gates и отдельного выпуска; полный live customer/provider flow не проверялся.


TRD OpenAPI разделяет read и write: response line допускает null для скрытой purchaseUnitPrice, как уже скрываются purchase goods/additional/total суммы. Create/input line сохраняет numeric-only purchaseUnitPrice с minimum0; sale price, required поля и остальные input ограничения не менялись. Независимая приёмка combined cost-query/nullable-response пройдена; это не подтверждение production выпуска или оплаты клиента.

## Работа по системе менеджмента качества

Для согласования заказа, выпуска товара, оценки поставщика, разбора отклонения, внутреннего аудита и выпуска ПО используйте [регламент и формы записей](QUALITY_OPERATIONS.ru.md). Перед рабочим применением руководитель утверждает область действия и ответственных.

### Приём товара по претензии клиента

Порядок описывает кандидат FEAT-170. В карточке `/app/claims/:claimId` сотрудник с правами `claim.write` и `inventory.write` открывает форму физического возврата. Коммерческий статус может быть любым. По факту поступления сотрудник выбирает строку и вводит количество. Для претензии со ссылкой на заказ или отгрузку нужно выбрать предложенную строку фактической отгрузки. Её идентификация переносится автоматически. Для самостоятельной претензии сотрудник указывает фактические партию и серийный номер, когда это предусмотрено карточкой товара. Для серийной единицы количество равно одному. Единица претензии должна совпадать со складской единицей.

Можно принимать по частям в пределах остатка строки претензии и исходной отгрузки. Принятый товар попадает в карантин. В истории карточки проверьте количество, партию, серийный номер и фактический номер движения. С правом `inventory.read` номер открывает складскую карточку. Отсутствие привязанного товара исключает позицию из складского приёма. Для старого события без сведений о проводке история показывает, что результат неизвестен. Если старое движение невозможно сопоставить со строкой претензии, сверьте складской журнал до следующего поступления.

После обрыва ответа откройте ту же карточку в той же вкладке и повторите сохранённую операцию с исходными параметрами. Если локальная запись повреждена или система просит сверку, сопоставьте историю претензии и номера складских движений, затем очистите локальную отметку и при необходимости зарегистрируйте только оставшееся количество.

### Осмотр и решение по карантину

В карточке заказа поставщику откройте Excel-приёмку и проверьте состояние каждой строки в предпросмотре. Режим установки `PO_RECEIPT_INSPECTION_REQUIRED=true` направляет весь принятый объём в карантин до осмотра. Пустое значение помечается как ожидающее осмотра. Неизвестное непустое значение требует исправления. Если режим изменился после предпросмотра, повторите предпросмотр перед проведением. Переключение режима применяется к новым проводкам. У ранее проведённых строк сохраняются исходные состояния и остатки.

После осмотра откройте исходное поступление в `/app/inventory-movements`. Для решения нужны `inventory.read`, `inventory.write` и `inventory.dispose_quarantine`. В типовом составе последнее право выдано ролям `director` и `system_admin`. Руководитель устанавливает, кому на площадке разрешено принимать такое решение. Укажите фактически осмотренное количество, выберите выпуск в годный остаток, списание либо возврат поставщику и заполните основание. Можно обработать часть остатка. История исходного движения показывает номер каждой операции, количество, время, исполнителя и основание. Карточка решения ведёт обратно к поступлению. Списание и возврат поставщику уменьшают карантин; выпуск переносит количество в годный остаток. Доставку поставщику подтверждают отдельно по транспортному документу.

При отмене Excel-приёмки система проверяет исходные движения и доступность количества в исходном состоянии. После частичного использования карантинной позиции исходная полная проводка может оказаться недоступной для сторно. По историческому движению без однозначно прослеживаемого остатка сначала сверяют первичные документы и складской журнал. Если в старом расходе из карантина отсутствует партия или серийный номер и нельзя установить исходное поступление, карточка показывает нулевое количество для решения по затронутой позиции. Для сторно Excel система проверяет исходную Excel-приёмку, сверяет имеющиеся ссылки на импорт и заказ и учитывает все связанные расходы. Если расходы в сумме превышают поступление или происхождение товара остаётся неясным, требуется сверка до выпуска.

### Страна, город и ответственный в карточке компании

Откройте «Компании → Создать» или форму редактирования в карточке компании. В поле «Страна» начните вводить название и выберите страну. Затем введите часть названия города. Если в стране несколько городов с одним названием, проверьте уточнение рядом с названием. Оно сохраняется вместе с городом. При смене страны подтвердите город из нового списка либо очистите поле. Клавиши ↑ и ↓ перемещают выделение, Enter выбирает вариант, Esc закрывает список.

В поле «Менеджер» найдите активного сотрудника своей организации по имени. Для пользователя с доступом только к своим компаниям доступно собственное назначение. При создании оно применяется автоматически. Пользователь с правом записи и доступом ко всем компаниям может сменить или снять назначение. После передачи сотруднику с ограниченной видимостью карточка становится доступна по новому назначению.

Открытие карточки и сохранение других полей оставляет импортированные названия страны, города и прежнее имя менеджера в исходном виде. Для исправления выберите вариант из списка или нажмите «Очистить» у соответствующего поля. Текст поиска сам по себе не меняет карточку. Если справочник временно недоступен, повторите поиск или откройте список ещё раз. Географический справочник основан на [GeoNames](https://www.geonames.org/).

## Договор прямой сделки и связанные отгрузки

В карточке создания прямой сделки выберите поставщика или покупателя из CRM и выберите его договор. Договор закупки соответствует поставщику, договор продажи — покупателю. Для новой связи доступен действующий договор в пределах дат его действия на текущий день UTC. В карточке сохранённой сделки можно выбрать договор позже и добавить отгрузки по мере их появления.

Отметьте конкретные отгрузки по номеру. Для закупки список берёт поставщика из исходного PO отгрузки, для продажи — покупателя из исходного SO. В старых отгрузках принимаются сохранённый UUID или номер заказа, если все имеющиеся ссылки указывают на тот же документ. Для TRD с одним текстовым названием сначала укажите CRM-компанию соответствующей стороны. В исторической сделке компания выбирается в форме исправления финансовых данных. Одну сделку можно отгрузить частями. Одна сводная отгрузка может относиться к нескольким сделкам. Номер отслеживания из TRD виден в списке сделок договора отдельно от подтверждённых связей с логистикой.

Откройте договор из карточки сделки. Разделы «Прямые сделки» и «Отгрузки» показывают связанные записи с переходом к оригиналу и кнопкой «Загрузить ещё». После закрытия или аннулирования договора история связей доступна для чтения. Повторное сохранение той же связи сохраняет одну запись. Для привязки нужны права записи заказов поставщикам и чтения видимого договора компании. Для выбора и просмотра записей логистики дополнительно нужно право чтения отгрузок.

## Платежи прямой сделки

В карточке TRD откройте «Платежи» → «Записать платёж». Укажите направление, дату, положительную сумму, валюту, плательщика, получателя, банк и референс. Для подтверждения загрузите файл в «Подтверждающие документы» этой сделки, обновите список в разделе платежей и выберите файл. Карточка сделки показывает платежи по указанной дате оплаты. В «Балансах» погашение появляется в момент проведения, поэтому открытые остатки следуют в порядке проводок.

Входящий платёж относится к покупателю, исходящий — к поставщику. Укажите способ разнесения:

- **Погасить открытый долг.** Для текущей сделки выберите задолженность той же CRM-компании в валюте платежа. Проверьте номер документа, направление и открытый остаток. Система уменьшит остаток ровно на сумму платежа и запишет событие в «Балансы». Обновите данные, если остаток изменился до сохранения.
- **Привязать ранее проведённый платёж.** Если погашение уже отражено в «Балансах», выберите его по задолженности, сумме и дате. Подходят денежные погашения и поступления по фискальному документу. Запись использует существующее событие погашения. Одно событие можно связать с одним платежом.
- **Оставить без разнесения.** Сохраните факт платежа, если подходящая задолженность отсутствует, превышен её остаток или валюты отличаются. «Разнести» позволяет позже выбрать соответствующую задолженность или событие. Для исторической сделки доступны запись факта и привязка ранее проведённого платежа. Чтобы провести новое погашение, сначала переведите сделку в текущие.

Реестр показывает состояние входящих и исходящих платежей по отдельности. Фильтр учитывает все страницы реестра. Сумма записанных платежей в валюте продажи или закупки определяет состояния «Частично оплачено», «Полностью оплачено» и «Сверх суммы сделки». При отсутствии платежей отображается «Платёж не записан», при отсутствии суммы сделки или несовпадении валют — «Суммы несопоставимы». В сравнение включены также платежи без разнесения. Фактическое разнесение видно по номеру записи баланса в истории платежа.

Для просмотра нужны `purchase_order.read` и `balances.read`, для записи и разнесения также `purchase_order.write` и `balances.write`. Исходящие платежи и фильтр по ним требуют `pricing.cost.read`. Платёж сохраняется отдельно от суммы сделки. Закрытие долга применяет стандартные правила «Балансов». При ошибке доставки ответа повтор сохранения с тем же ключом не создаёт второй платёж.

На узком экране длинный номер в цепочке связанных документов переносится на несколько строк внутри ссылки или карточки.

В разделе сотрудника «Документы» заголовки, статусы, типы документов и даты отображаются на выбранном языке. Технический UUID номера можно раскрыть в строке. В предварительном просмотре применения письма к RFQ имя сотрудника берётся из доступного списка назначений, идентификатор доступен в подробностях.

### Choosing reference values in operational forms

In an employee form, type part of a company name, order number, SKU, manufacturer's part number or catalog value. Use the company details or product codes to distinguish matching names, then click a result or press the arrow keys and Enter. A shipment offers orders eligible for its direction. A sales order created from a quotation offers accepted quotations. Supplier qualification uses categories represented in the organization's product catalog.

For a document import, keep the source wording for a previously unknown party, unit or delivery term. In a direct trade, selecting a company links its CRM record. Typing a documentary name keeps that name on the trade. Select the Incoterms code and enter the named place separately. A saved historical value stays visible when the directory changes. Open the field again to retry a failed directory request.

The new portal RFQ reads only the units offered to members who can place orders. Unit codes chosen in the portal are stored on the submitted RFQ line. The employee and portal forms use their own sessions. The screen-by-screen acceptance procedure covers the 26 audited groups. [Reference field checks](../tasks/verification/feat-182-lookups.md)

### Supplier quantity pricing

In a supplier product link, supplier reply, or price-list import, select how the supplier applies its prices and enter the inclusive quantity thresholds in ascending order. Use **Reached price on all units** when a threshold reprices the entire order. Use **Price per band of units** when only the units in that band earn its price. The latter counts whole units. If an email quotes several prices without a method, its line stays unresolved for the reviewer. A single-price link or offer continues to use its existing currency, price and validity dates.

The RFQ or sales-order sourcing view evaluates a supplier link for the requested quantity. The offer matrix shows the next threshold and prices remaining demand consistently across suppliers. A split award uses the quantity assigned to that supplier. With USD 12.50 from one unit and USD 11.00 from twenty, the all-units totals at 19, 20 and 21 units are USD 237.50, 220.00 and 231.00. At twenty units the graduated total is USD 248.50.

The award records the schedule, mode, applied band, native total and conversion rate. Quotations and sourced purchase orders retain that evidence after a new price list arrives. Staff with both cost and supplier-terms access can see the saved basis and a warning for an expired agreement or a changed comparable catalog schedule. In a split award or a changed order quantity, **Calculate supplier price** prices the proposed quantity against the saved schedule. To apply a revised quantity to a draft, sent, or exception purchase order, open **Amend PO**, change the awarded line quantity, enter a reason and save the amendment. The PO returns to draft with its revised total. The award retains the original deal. The amendment respects the award ceiling, MOQ, pack size, expiry and inbound execution. In a split-supplier sales order, distribute a revised quantity across suppliers before calculating each share.
