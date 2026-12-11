# Подключение Внешнего AI К Toplegen

Черновик прямой сделки сотрудник сохраняет через `POST /api/v1/direct-trade-drafts` с `Idempotency-Key`, режимом и строками сделки. Поставщика и закупочную валюту можно пропустить. Любая закупочная сумма или цена строки, включая ноль, требует валюты. Реестр `GET /api/v1/direct-trade-drafts?q=…` находит черновики по компании, номеру и строкам. Карточка открывается через `GET /api/v1/direct-trade-drafts/:id`. Передайте её `updatedAt` в поле `expectedUpdatedAt` и новый ключ при `PATCH /api/v1/direct-trade-drafts/:id`, чтобы дополнить закупочные реквизиты. Пропущенные поля сохраняются. Для проведения вызовите `POST /api/v1/direct-trade-drafts/:id/confirm` с актуальным `expectedUpdatedAt` и ключом. Проведённая запись получает тот же ID и доступна через `GET /api/v1/direct-trade-records/:id`. До проведения черновик исключён из оборота, склада и задолженности. Доступ к черновикам ограничен учётными записями сотрудников с правами закупок. Изменение скрытых закупочных сумм и проведение оценённой сделки требуют `pricing.cost.read`.

При проведении API повторно проверяет связанный договор и отгрузки. Если договор уже закрыт, отказ в проведении сохраняет черновик с тем же ID. Чтобы снять связь с договором и отгрузками, передайте в PATCH черновика `contractId: null` и `shipmentIds: []`, актуальный `expectedUpdatedAt` и новый `Idempotency-Key`. Для замены укажите действующий договор и подходящие для сделки отгрузки. Изменение связей требует `purchase_order.write`, `companies.read` и доступа к затронутым договорам. Если до или после изменения выбраны отгрузки, также требуется `shipment.read`.

## Справочник валют

Сотрудник с правом `dashboard.read` может получить справочник установки через `GET /api/v1/reference-data/currencies`. В MCP с подключением сотрудника по OAuth вызовите `list_currencies` без аргументов. Ответ содержит массив `currencies` с полями `code`, `name`, `symbol`. Если записей нет, массив пуст. Для выбора валюты в сделке используйте её `code`.

## Аналитика продаж без даты

В аналитике `coverage=missing_rate|missing_currency|missing_amount` фильтрует строки по отсутствующим данным. Для `missing_amount` можно указать `amountIssue` с причиной `missing_trd_price`, `missing_quantity`, `missing_line_amount` или `missing_document_amount`. Счётчики учитывают фильтры до разбивки на страницы. `missingAmountReasons` содержит разбивку, а строки содержат ссылку на документ. `rate` показывает число ILS за единицу исходной валюты, `rateDate` — дату курса, `rateSource` — источник, `rateBasis` — основание (`identity`, `same_day` или `prior_day`). Отчёт использует положительный прямой курс на дату операции UTC либо последний действительный предыдущий курс. Нулевая сумма не требует курса. Для новых курсов Банка Израиля различаются даты публикации и получения. Новые общие курсы open.er-api используют котировки одного датированного ответа в USD. Аналитика и справочник исключают старые общие ставки open.er-api с неподтверждённым происхождением и чужие ручные курсы.

В истории курсов для пары валют используются два доступных курса к ILS на выбранную дату или на ближайшие предыдущие даты. Курс исходной валюты делится на курс целевой. Если одного из курсов нет, результат отсутствует. Для одинаковых допустимых кодов курс равен 1.

Для прямой сделки с известной суммой и валютой передайте `saleTotalAmount` и `saleCurrencyCode` в `POST /api/v1/direct-trade-records` или инструмент `create_direct_trade_record`. Если в исходном документе нет даты продажи, пропустите `saleDate`. Сумма продажи, включая нулевую, требует явно указанной валюты. Поле даты сохраняется пустым. В `GET /api/v1/analytics/trade/sales` и инструменте `trade_analytics` на основе заказов такая продажа относится к календарному дню создания записи в UTC. Строки содержат `dateSource: "record_created_at"`. Счётчик `undatedSaleDocuments` показывает уникальные сделки выбранного периода и фильтров до разбивки на страницы. У каждой группы свой счётчик. `unassignedSaleCurrencyDocuments` учитывает видимые старые сделки без даты, исключённые из-за отсутствующей или неверной валюты. Это количество по всем датам в выбранной области компаний вне границ периода и группировки. Частота покупок и последующие действия используют даты из источника. Подтверждённая дата, внесённая позже, переносит продажу в её период. Аналитика выставленных счетов использует даты счетов.

## Проверенные PDF для портала — FEAT-106 U3 (независимо принято локально)

Tenant-инструменты `document_artifact_sources`, `document_artifact_candidates` и `document_artifact_get` возвращают разрешённые текущему пользователю документы, точные вложения и состояние публикации. `document_artifact_prepare` подготавливает выбранный PDF без публикации. После проверки документа, получателя и файла оператор явно разрешает `document_artifact_confirm`; снятие публикации выполняет `document_artifact_unpublish` с отдельным подтверждением.

Используются существующие вложения того же заказа или компании и те же права, что у сотрудника в интерфейсе. Portal-подключения не получают операции публикации. Источник файла проверяет сотрудник; API не подтверждает подлинность у фискального провайдера и не загружает произвольные `pdfUrl`.

До изменяющего запроса сохраните точный payload, ожидаемые версии и ID операции. При потере ответа прочитайте текущее состояние через `document_artifact_get`; автоматического повтора нет. Намеренный повтор использует исходные payload/ID и не восстанавливает старую снятую публикацию. Отказ, неизвестный результат и новая версия привязки — разные состояния. U3 независимо принят: реальные HTTP/PAT и OAuth/SDK сценарии, права и восстановление проверены. Общий выпуск ещё впереди; рабочая версия до выпуска этих инструментов не содержит.

## Товары и текущий складской остаток через агента

BUG-238 добавляет описанные ниже инструменты в инженерный кандидат. Независимая приёмка и общий выпуск волны — отдельные этапы; на прежней рабочей версии наличие инструментов не заявляется.

Начните с `inventory_capabilities`: он показывает поддерживаемые действия, необходимые права и недостающие разрешения текущего пользователя. Отсутствие инструмента в списке может означать старую версию подключения или сервера. Portal-подключения этих инструментов не получают. Внешний AI-клиент действует через tenant OAuth, связанный с человеком, либо человеческий developer PAT и использует актуальные права этого человека. Внутренние учётные записи с сохранённым `principalType=ai` по-прежнему отклоняются внешней bearer-авторизацией, включая OAuth; BUG-238 эту границу не меняет.

| Инструмент | REST | Права |
|---|---|---|
| `inventory_capabilities` | `GET /api/v1/inventory/capabilities` | Авторизованный tenant principal |
| `list_inventory_balances` | `GET /api/v1/inventory/balances` | `inventory.read` |
| `list_inventory_movements` | `GET /api/v1/inventory/movements` | `inventory.read` |
| `prepare_inventory_action` | `POST /api/v1/inventory/actions/prepare` | Товар: `products.read/write`; остаток: `products.read`, `inventory.read/write` |
| `confirm_inventory_action` | `POST /api/v1/inventory/actions/{actionId}/confirm` | Те же актуальные права записи; исходный автор |
| `get_inventory_action` | `GET /api/v1/inventory/actions/lookup` | Исходный автор и соответствующее право чтения |

Сначала ищите товар через `list_products`/`resolve_product`. Если его нет, подготовьте `kind=product.create` с точным кодом, названием, единицей, `isActive` и сохранённым UUID `operationId`. Подготовка создаёт только preview. После принятия пользователем передайте `actionId`, неизменный `previewHash`, `confirmed=true` и отдельный сохранённый UUID подтверждения. Квитанция возвращает канонический Product ID. Существующий или неоднозначный товар нужно сопоставить, а не дублировать. MCP preparation принимает `{ "command": ... }`; REST — само содержимое command.

Для остатка используйте `kind=inventory.current_balance`, `mode=current_balance`, `sourceReference`, дату физического наблюдения `observedAt` с часовым поясом и строки с Product UUID, единицей и **конечным посчитанным количеством**. `excludedProductIds` и `kits` обязательны, при отсутствии передавайте пустые массивы. Для товара без серийного/партионного учёта `wholeProductAcknowledged=true` означает остаток всего товара, а не только этой поставки. Для отслеживаемого товара обязательны соответствующие batch/serial. Preview показывает прежний остаток, результат и разницу; confirm атомарно записывает native stock count. Если изменений нет, возвращается квитанция без нового движения.

Разобранный комплект учитывается только подтверждёнными оставшимися компонентами. Нельзя одновременно записать полный комплект и его содержимое; неизвестный состав блокирует подтверждение. Уже выданные позиции исключаются, не возвращаются на склад. Нулевой подсчёт товара без tracked identity не принимается. Исторические приходы/выдачи через этот инструмент не восстанавливаются; фиктивные PO/SO/сделки/финансы не создаются. Дата наблюдения — не дата фактуры: она не может быть в будущем или раньше последующих движений. Движение действует с момента подтверждения. Изменение склада или существенных свойств товара требует нового preview.

При потере ответа сохраните исходные UUID и тело. Вызовите `get_inventory_action`: `by=action` и `operationId=actionId`, либо `by=prepare|confirm` и соответствующий UUID. Это только чтение; `missing`/`prepared` не доказывает откат. Автоматический повтор POST запрещён. Точный повтор возвращает прежнюю квитанцию; изменённое тело или второй ключ для уже применённого preview дают конфликт. Квитанция сохраняется после истечения preview и рестарта. Новые MCP inventory-вызовы ограничены 15 секундами для чтения и 30 для записи, включая ожидание тела ответа; таймаут записи означает неопределённый результат и предлагает read-only recovery.

Этот документ предназначен для пользователей и администраторов, которые подключают внешний AI-агент, скрипт или интеграционную платформу к Toplegen.

## Коротко

- Tenant users подключают внешний AI через удалённый MCP `https://api.toplegen.com/mcp` и OAuth Toplegen.
- Portal users подключаются через portal API token в `/portal/settings`.
- Пользователь не создаёт и не копирует токен: AI-клиент открывает экран Toplegen, пользователь входит и подтверждает доступ.
- Personal access token в `/app/settings/api-tokens` сохранён только для собственной REST-интеграции разработчика.
- OAuth grant и developer token работают строго от имени пользователя: те же роли, permissions и tenant-изоляция.
- Consent и создание/ротация человеческого PAT требуют актуальной браузерной сессии; PAT/MCP-токен не выдаёт себе новое подключение. Завершённый reset пароля, смена login, подтверждение email или деактивация окончательно отзывают личные PAT, MCP-гранты и неиспользованные коды. После завершения войдите заново; если учётная запись отключена, сначала дождитесь активации. Переподключите клиент и при необходимости создайте новый developer PAT. Повторная активация прежний доступ не возвращает. Служебные токены и portal-контур отдельны. Администратор с `users.manage` может просмотреть безопасный список и отозвать один credential другого human в своём tenant.
- Portal token ограничен активным membership портального пользователя: компания клиента, заказы, отгрузки, документы, баланс, RFQ и котировки.
- Public API описан в OpenAPI: `/api/v1/openapi.json`.
- Мутации от AI используют structured feedback и документированный контракт конкурентности/восстановления; бизнес-записи через idempotency ledger требуют `Idempotency-Key`.

## Подключение Внешнего AI

Для tenant user откройте **Настройки → ИИ и API**, выберите свой AI-клиент и выполните показанные для него шаги. Экран отдельно объясняет OpenClaw, Claude, ChatGPT и общий remote-MCP сценарий. Подключение считается завершённым только когда клиент появился ниже в списке **Подключённые ИИ-клиенты**.

Описание запроса согласия возвращает `redirectHost` (сервер и порт зарегистрированного `redirect_uri`), `redirectLoopback` (локальный HTTP-получатель `127.0.0.1`, `localhost` или `[::1]`) и `clientVerified: false`. Имя задаёт само приложение. Покажите получателя и предупреждение до подтверждения; при отсутствующих или несогласованных данных не предлагайте разрешить доступ.

Самый простой путь — нажать **Скопировать инструкцию для ИИ** и отправить готовый текст в чат с тем AI, который нужно подключить. Инструкция содержит MCP-адрес текущей установки. AI должен определить свой клиент и версию, самостоятельно открыть настройки интеграций, если это возможно, либо вести пользователя по точным шагам по одному. Пароль, одноразовый код, cookie и token остаются у пользователя: вход и OAuth-consent выполняются только в окне Toplegen.

- **OpenClaw**: Control UI → **Settings → MCP → Add server**; имя `Toplegen`, transport `Streamable HTTP`, URL `https://api.toplegen.com/mcp`, auth `OAuth`. Сохраните сервер и завершите предложенный вход. Если в установленной версии нет Settings → MCP или OAuth, её обновляет администратор.
- **Claude**: **Customize → Connectors → + → Add custom connector**; вставьте URL, нажмите **Add**, затем **Connect**. В Team/Enterprise коннектор сначала добавляет Owner, после чего сотрудники подключают его к своему аккаунту.
- **ChatGPT**: доступно для поддерживаемых Business и Enterprise/Edu workspaces. Администратор включает Developer mode; затем **Settings → Apps → Create**, URL MCP, **Scan tools**, OAuth-вход и **Create**. Отсутствие Create означает ограничение тарифа или роли ChatGPT.
- **Другой клиент**: он должен поддерживать remote MCP Streamable HTTP и OAuth discovery. Ручной Bearer-token не является пользовательским сценарием.

Toplegen использует authorization code с PKCE S256. Новые клиенты получают неизменяемый rotating_v2: refresh однократно расходует токен и выдаёт новую пару; повтор отзывает подключение. Refresh-запросы нужно сериализовать. Предыдущий access-token действует только до собственного исходного expiry. Существующие клиенты, включая новые grants, сохраняют legacy_stable_v1: стабильную пару и исходный абсолютный срок refresh 90 дней. Это исключение совместимости, а не полное соответствие OAuth 2.1; переход требует явного подключения нового клиента и consent. Потеря ответа rotating refresh требует переподключения, мутации автоматически не повторяются. Хранятся hashes; каждый вызов проверяет текущие permissions, resource и отзыв.

Официальные инструкции: [OpenClaw](https://docs.openclaw.ai/tools/mcp), [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), [ChatGPT](https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta). Не обходите несовместимый клиент добавлением literal PAT в MCP-конфигурацию.

## Personal API Token Для Собственной Интеграции

Если разработчику нужен прямой REST-доступ без MCP:

1. Откройте `/app/settings/api-tokens` и раскройте **Доступ для разработчиков**.
2. Создайте token с понятным именем и сроком действия.
3. Скопируйте raw token сразу: он показывается один раз.
4. Храните его только в secret manager интеграции.

Для portal user:

1. Откройте `/portal/settings`.
2. В блоке **API tokens** создайте токен, например `Codex portal helper`.
3. Скопируйте raw token сразу: он показывается один раз.
4. Сохраните токен в secret manager внешнего инструмента.

Toplegen хранит только hash токена и отображаемый prefix. При revoke, expiry, deactivated user или удалении прав запросы сразу перестают проходить.

## Администраторский отзыв личного credential

Текущий активный human с `users.manage` может прочитать безопасные PAT/MCP summaries другого human своего tenant через `GET /users/{userId}/credentials` и отозвать один credential через `DELETE /users/{userId}/credentials/{kind}/{credentialId}`, где `kind` — `personal-tokens` либо `mcp-connections`. Raw token, hash и refresh secret не возвращаются. Self получает 403 и использует личные настройки; service/AI/portal identities не допускаются. Audit хранит фактического администратора и отдельного владельца credential. Выдача и recovery не меняются.

Tenant MCP предоставляет `list_user_credentials({userId})` и `revoke_user_credential({userId,credentialId,kind,confirmed:true})`. Сначала прочитайте список и получите отдельное подтверждение точного отзыва. Мутация выполняет один DELETE без автоматического retry. При неопределённом ответе снова прочитайте список; отсутствующий, уже отозванный либо принадлежащий другому владельцу credential возвращает 404.

## Служебная учётная запись для внешнего агента

Для постоянного агента, который работает сам и не должен наследовать права человека. Учётная запись `principalType=service`: без пароля и входа, без invite и OAuth, в списке сотрудников и ответственных не появляется. Заводит и выпускает токен администратор с правом `users.manage` на экране `/app/settings/service-accounts` или через `/service-accounts`; это возможно только из его браузерной сессии, запрет выпуска токена токеном (`API_TOKEN_CHAINING_FORBIDDEN`) сохранён. Токен показывается один раз, живёт до 365 дней, сменить его можно там же.

Роль одна, `service_agent`, её нельзя выдать человеку и нельзя отредактировать. Цены закупки, маржа, закупочные документы и склад недоступны. Клиентский долг доступен только через узкую customer-balances проекцию ниже; поставщик как справочная компания не открывает закупочные сделки.

Всё закрыто по умолчанию, чтение тоже: `AuthGuard` пропускает служебную учётную запись только на маршруты с `@AllowServicePrincipal`; остальное отвечает `403 SERVICE_PRINCIPAL_ROUTE_FORBIDDEN`. Подтверждение заказа, отгрузка, оплата, согласование и отправка недоступны. Сырые вложения, документы поставщика, сравнение предложений, native `procurement/*`, общие отчёты и выгрузки закрыты. Узкие клиентские проекции документов, баланса и прямых сделок перечислены ниже; они не открывают эти широкие контуры.

Открыто, только под `/api/v1`. Предложение из запроса и правка строк черновика закрыты: там цену считает система, и без правила наценки она равна закупочной.

- чтение: компании, товары, запросы, предложения, заказы клиентов и их статус, заказы поставщикам, отгрузки, свои задачи, свои токены (`GET /api/v1/tokens`, там срок);
- опознание: `POST /api/v1/entities/resolve/{company,contact,product,phone}`;
- создание: `POST /api/v1/tasks`, `POST /api/v1/rfqs`, `POST /api/v1/quotations` (цену ставит сам агент, явно).

**Что видно в ответах.** Цены и суммы предложения видны только у отправленной редакции и у черновика, который создала сама эта служебная запись; у чужого черновика они `null`. Заказ поставщику отдаётся явным списком полей: номер, статус, связанный заказ, даты, подтверждён ли и вид исключения, количества по строкам; поиск `q` работает только по его номеру и номеру заказа клиента. Поиск отгрузок идёт по номеру, трекингу и номерам заказов, а `companyId` показывает только отгрузки заказов этой компании. По умолчанию глобальный перехватчик убирает из JSON поля с поставщиком, себестоимостью, маржой и закупочными данными, банковские реквизиты, долги, остатки на складе, причины согласования и `timeline`. У отгрузки, которая не исходящая, скрыты `fromLocation`, `routeLabel`, `portOfLoading` и `departureAirport`: они берутся у поставщика. Компании-поставщики как записи в справочнике видны: без этого не опознать знакомого поставщика. Связи с ценами и заказами у них нет, условия и заметки чистого поставщика скрыты. **Свободный текст очистить нельзя**: заметки и «следующий шаг», которые написал сотрудник, могут назвать поставщика. Передавать их клиенту напрямую нельзя.

**Как это согласуется с запретом для `principalType=ai`.** Запрет не изменён: внутренний AI-сотрудник по-прежнему не входит и не пользуется токеном. Служебная запись — другой субъект: это не сотрудник Toplegen, а внешняя система, которую администратор завёл и может отключить. Все пути входа людей (пароль, сессия, OAuth, сброс пароля, приглашение) теперь пропускают только `human`.

**Что отдаёт API агенту.**

- `GET /api/v1/sales-orders/:id/status` — стадия, что отгружено по строкам, где отгрузки (откуда, куда, таможня, текущая веха), чего ждём (незавершённые заказы поставщикам и отгрузки, задачи заказа, открытое количество без источника), что дальше, дата обновления данных. Цен в ответе нет. Название, имя и причина у задачи показываются, только если она ждёт клиента или кого-то внутри; иначе это может быть поставщик. У отгрузки, которая не исходящая, скрыта точка отправления. Раздел, который вызывающему нельзя читать, приходит с `available=false`, а не пустым. С `?companyId=` чужой заказ отвечает 404, как несуществующий.
- `GET /api/v1/sales-orders?q=` ищет и по номеру заказа клиента (`sourceReference`).
- В карточке заказа и в `get_sales_order` сотруднику доступны `order.notes` и `order.notesUpdatedAt`. Записать или очистить заметку можно через `PATCH /api/v1/sales-orders/:id/notes` или `update_sales_order_notes` с `{notes, expectedUpdatedAt}`. REST требует `sales_order.manage` и `Idempotency-Key`, MCP требует явного подтверждения сотрудника. Лимит заметки 30 000 символов. Устаревшая версия даёт `409` с `SALES_ORDER_CHANGED`. Клиентским учётным записям эти заметки недоступны.
- `POST /api/v1/entities/resolve/phone` с `{"phone": "..."}` — компания по номеру контакта (`phone`, `mobile`) или канала WhatsApp. Написание неважно: `+972…`, `00972…`, `050-…`; местный вид понимается по стране организации (`tenant.country`), для страны без правила сравнение идёт цифра в цифру. Номер на двух компаниях даёт `ambiguous` и никого не опознаёт, даже если вызывающему видна только одна из них. Две записи в одном поле не считаются номером.
- `POST /api/v1/tasks` с заголовком `Idempotency-Key` — задача на человека. Поля исполнителя `executorType`, `executorId`, `executorName` отвергаются кодом `AI_IDENTITY_IMPERSONATION_FORBIDDEN`, как и при правке.

## Авторизация

Передавайте токен в каждом запросе:

```bash
Authorization: Bearer tpl_pat_...
```

Для portal API:

```bash
Authorization: Bearer tpl_portal_pat_...
```

Не передавайте токен в URL, не храните его в prompt history и не коммитьте в репозиторий.

## Remote MCP Контракт

Remote endpoint использует MCP Streamable HTTP. Protected-resource metadata доступна по `/.well-known/oauth-protected-resource/mcp`, authorization-server metadata — по `/.well-known/oauth-authorization-server`. AI-клиенты могут зарегистрироваться как public clients через dynamic client registration; поддерживаются exact HTTPS redirects и loopback redirects native clients, только `authorization_code`/`refresh_token`, PKCE S256 и scope `mcp:tools`.

MCP оборачивает REST API в инструменты с понятными именами. Большинство mutation tools добавляют новый UUID `Idempotency-Key`, если caller его не передал. Для `create_sales_order_demand_inquiries` ключ намеренно обязателен: создайте и сохраните `idempotencyKey` до первого вызова, затем используйте тот же ключ после timeout или неизвестного ответа. Provenance `mcp` определяется OAuth grant, а не пользовательским названием PAT или недоверенным заголовком.

Portal mode для клиентов/дилеров:

```json
{
  "mcpServers": {
    "toplegen-portal": {
      "command": "pnpm",
      "args": ["--dir", "/path/to/OMS Delta", "--filter", "@toplegen/mcp", "start"],
      "env": {
        "TOPLEGEN_BASE_URL": "https://portal.toplegen.com",
        "TOPLEGEN_AUTH_MODE": "portal",
        "TOPLEGEN_PORTAL_TOKEN": "tpl_portal_pat_..."
      }
    }
  }
}
```

После подключения проверьте, что клиент видит `list_companies`, `create_company`, `list_my_tasks` и `prepare_rfq`. Portal mode пока остаётся отдельным bounded PAT-контуром и не входит в tenant remote OAuth endpoint.

Tenant MCP tools сгруппированы по рутинной работе:

- CRM: `list_companies`, `resolve_company`, `create_company`, `update_company`; обе мутации требуют `confirmed=true`, право `companies.write` и идемпотентный запрос;
- Для задач доступны `list_my_tasks`, `get_task`, `create_corrective_action_task` и `update_task`. Перед записью решения по корректирующему действию прочитайте текущую ревизию. [Порядок работы](WORKFLOWS.md#follow-a-nonconformity-through-verification)
- Inbox: `inbox_list`, `inbox_get`, `inbox_set_outcome`; последний требует `confirmed=true`, актуальную `expectedVersion` и меняет только Toplegen;
- quotations: `list_quotations`, `get_quotation`, `confirm_quotation_from_awarded_rfq`, `confirm_quotation`, `request_quotation_approval`, `approve_quotation`, `reject_quotation_approval`;
- execution status: `list_sales_orders`, `get_sales_order`, `list_purchase_orders`, `get_purchase_order`, `list_shipments`, `get_shipment`;
- finance и management reads: `get_balances`, `get_management_dashboard`;
- существующие CRM/catalog/RFQ tools остаются доступными.

Каждый remote tenant tool работает от имени пользователя, который подтвердил OAuth-доступ. Схемы не принимают identity AI employee, а API отклоняет поля имитации AI executor. AI principal не может войти в систему, владеть PAT-сессией или быть подключённым MCP-пользователем.

Portal MCP tools сгруппированы по bounded customer contract:

- customer reads: `portal_get_me`, list/detail заказов, отгрузок, документов, баланса, RFQ и котировок;
- mutations: `portal_create_rfq`, `portal_accept_quotation`, `portal_decline_quotation`, `portal_discuss_quotation`;
- каждая mutation company-scoped и идемпотентна; supplier self-service и customer delivery confirmation tools не предоставляются.

## Как AI Должен Читать Данные

Для чтения используйте stable REST endpoints:

Tenant user:

- `GET /api/v1/companies?q=...`
- `GET /api/v1/products?q=...`
- `GET /api/v1/rfqs?status=open`
- `GET /api/v1/tasks?includeCompleted=false`
- `GET /api/v1/inbox?status=new`
- `GET /api/v1/inbox/{threadId}`
- `GET /api/v1/quotations`
- `GET /api/v1/sales-orders`
- `GET /api/v1/procurement/demand-groups/{demandGroupId}/eligible-suppliers`
- `GET /api/v1/purchase-orders`
- `GET /api/v1/purchase-orders/{id}`
- `GET /api/v1/shipments?direction=incoming`
- `GET /api/v1/balances`
- `GET /api/v1/management/dashboard`
- `GET /api/v1/companies/{id}`
- `GET /api/v1/products/{id}`
- `GET /api/v1/rfqs/{id}`
- detail routes для tasks, quotations, sales orders, purchase orders и shipments по тому же шаблону `/api/v1/{resource}/{id}`.

Portal user:

- `GET /portal/api/v1/me`
- `GET /portal/api/v1/orders`
- `GET /portal/api/v1/orders/{id}`
- `GET /portal/api/v1/shipments`
- `GET /portal/api/v1/shipments/{id}`
- `GET /portal/api/v1/documents`
- `GET /portal/api/v1/balance`
- `GET /portal/api/v1/rfqs`
- `GET /portal/api/v1/quotations`
- `GET /portal/api/v1/quotations/{id}`

Ответ содержит только данные, доступные владельцу токена.

## Reviewed Customer PO Intake

Application API сохраняет существующий customer-import route и права текущего bearer actor:

- `POST /sales-orders/customer-po-import/preview`, `sales_order.read`: source facts, canonical customer/product decisions и 1–10 exact file descriptors; originals до 25 MiB каждый и 50 MiB суммарно.
- В предпросмотре активного заказа поле `promisedDate` принимает подтверждённую календарную дату поставки. При пропуске дата остаётся пустой. `deliveryPromiseRequiresConfirmation` показывает, что в предпросмотре нет подтверждённого срока. В заказе `promisedDateConfirmed` отличает подтверждённое значение `promisedDate` от пустого.
- `GET /sales-orders/customer-po-import/preview/{previewId}`, `sales_order.read`: собственный tenant/kind/actor snapshot, applying canonical IDs или ready receipt, с актуальной видимостью customer/SO.
- `POST /sales-orders/customer-po-import/apply`, `sales_order.manage`: `Idempotency-Key` 1–160 символов; multipart `payload` JSON только `{previewId,previewHash,acknowledgedLineIds}`, `files` и positional `fileIds` JSON.

Preview фиксирует immutable input, reconciliation, named unmatched lines и descriptors на 15 минут. Применение не принимает замену source facts, product mapping или metadata; изменение требует нового preview. Caller вычисляет SHA-256 неизменных bytes и передаёт точные name/MIME/size/hash; сервер проверяет весь пакет. Explicit acknowledgement неизвестной product line сохраняет `productId=null`, не создаёт продукт. Precision, которую native SO не сохраняет без округления, отклоняется.

Канон определяется по tenant/customer/source kind/normalized reference. Native create/replay и source checkpoint выполняются атомарно; совпадающий источник сходится к тому же draft, изменённые facts/original metadata дают conflict. Receipt содержит created/found/unmatched counts, canonical links и hashes проверенных originals. Partial original storage возвращает recoverable state; lookup и повтор того же reviewed request/key/files после 60-секундного lease восстанавливают его. Applied receipt повторяется без multipart, даже после preview TTL. Paid source assertion не создаёт AR/payment.

Customer backend поддерживает `executionAssessment=not_executed` для draft и `executed` для native архивного SO (`origin=external_history`, `status=historical_executed`). `unknown` не разрешает apply. Архив хранит literal source facts и originals, но не создаёт demand, AR/payment, задачи или складские движения; обычные изменения, отправка, документы и связанные operational writers заблокированы по любому history marker. Повтор с новыми временными line/file IDs возвращает тот же канон и originals; сохранённые literal IDs остаются неизменными. Это application routes, без новых `/api/v1` aliases или MCP tools. Полный DTO, error/recovery и literal source contract: `docs/EXTERNAL_DOCUMENT_INTAKE.ru.md`. Supplier/shipment, UI и HTTP/browser release acceptance остаются следующими этапами FEAT-136.

## Контракт RFQ И Котировок

Public detail reads: `GET /api/v1/rfqs/{id}` и `GET /api/v1/quotations/{id}`. В авторизованном application API `GET /rfqs/{id}` и `GET /quotations/{id}` возвращают полный workspace, как существующие `/{id}/workspace`, с теми же read permissions и видимостью цен для текущего actor. Отсутствующая или чужая запись возвращает 404.

Ручное создание КП принимает optional `linkedRfqId`; номер RFQ сервер получает из RFQ текущего tenant, а не из тела запроса. ID — непустая строка после trim, без ограничения только на UUID. Пропущенное поле создаёт несвязанное КП; переданные null, пустая строка, массив, объект или другой нестроковый тип отклоняются. Стабильный `requesterCompanyId` КП должен совпадать с RFQ: отсутствующий/несовпадающий клиент — 400, отсутствующий/чужой RFQ — 404, RFQ без стабильного клиента или в terminal status (`converted`, `lost`, `closed`, `cancelled`) — 409.

КП и summary/timeline связи в RFQ сохраняются одной транзакцией. Ручная связь сохраняет статус RFQ, next action и задачи; она не выбирает поставщика, не копирует закупочные цены, не отправляет КП и не заполняет исторические связи. Иначе валидный внутренний черновик через `POST /quotations` может остаться без цены. Public `POST /api/v1/quotations` и MCP `confirm_quotation` по-прежнему требуют явные положительные `unitPrice` строк либо `totalAmount` в document mode; MCP также требует `confirmed=true`. `confirm_quotation` передаёт optional link и сохраняет исходный `idempotencyKey` при retry. `POST /api/v1/quotations/from-rfq/{rfqId}` может вернуть уже связанное КП; новое создание через этот маршрут требует полного supplier award с ценовой основой.

Фильтр `linkedRfqId` доступен в `GET /quotations`, `GET /api/v1/quotations` и MCP `list_quotations`. Он также требует одну непустую строку после trim; пустое или повторное/массивное query-значение — 400. Валидный отсутствующий/чужой ID даёт пустой список текущего tenant. Фильтр пересекается с `companyId`, `status` и `q` до сортировки/пагинации. `q` — поиск подстроки без учёта регистра после trim по номеру КП, клиенту, номеру связанного RFQ, тексту строк и notes КП. Отдельного offer-number поля и поиска supplier offers нет.

### Исправление клиента в сохранённом RFQ

Сотрудник с правами `rfq.read` и `companies.read` читает `GET /api/v1/rfqs/{id}/participant-correction/impact` через REST или `get_rfq_participant_correction_impact` в MCP. Идентификатор RFQ — UUID. Проверьте `participantsVersion`, `portalRequesterEffect` и число доступных КП и заказов. Раздел содержит `draft`, `issued`, `unissued` либо статус `permission_required` без счётчиков. При смене заказчика доступ к самому RFQ в порталах обеих компаний закрывается навсегда, даже при обратной смене. При смене только конечного клиента доступ сохраняется.

После проверки влияния сотрудник с правами `rfq.read`, `rfq.write` и `companies.read` вызывает `PATCH /api/v1/rfqs/{id}/participant-correction`. Инструмент MCP — `confirm_rfq_participant_correction` с `confirmed=true`. Передайте одну роль в `role` (`requester` или `endCustomer`), UUID выбранной активной карточки в `companyId`, её точный налоговый номер строкой в `taxId`, непустую причину в `reason` и версию предпросмотра в `expectedVersion`. Обязателен `Idempotency-Key`. Если ответ потерян, перечитайте RFQ и повторите исходное тело с тем же ключом. В ответе приходит доступная сейчас карточка RFQ. Имя без CRM ID отображается как непривязанное. Попытка установить один из этих ID общим PATCH метаданных возвращает ошибку.

Отдельный `PATCH /api/v1/rfqs/{id}/participants` принимает схему и все шесть CRM ID: `dealer` — дилер, `endCustomer` — конечный клиент, `quoteRecipient` — получатель КП, `buyerPayer` — покупатель и плательщик, `shipTo` — грузополучатель, `pricingParty` — сторона, чьи условия определяют цену. Исправление одной роли записывает причину в историю и сохраняет существующую коммерческую схему и связанные документы.

При создании RFQ, включая prepare/confirm и клиентский портал, неизвестное количество передаётся отсутствующим полем `quantity` либо JSON `null`. Если количество известно, укажите положительное число до 1 000 000 000 с точностью до четырёх знаков. В черновике КП для товарной строки нужна явная цена продажи за единицу. При неизвестном количестве сумма строки и общий итог неопределённы. До согласования или выпуска КП сотрудник указывает подтверждённое количество в редакторе строк.

`PATCH /rfqs/{id}` и `PATCH /api/v1/rfqs/{id}` принимают только `dealerCompanyName`, `endCustomerCompanyName`, `responsibleUser`, `assignedPurchaser`, `targetResponseAt`, `incotermCode`, `incotermPlace`, `notes` и `nextAction`. Имена компаний служат для отображения. Если конечный клиент уже привязан или сохранена коммерческая схема, соответствующую компанию меняют в редакторе участников. Непустая строка записывается после trim, null или пробелы очищают имя, отсутствие поля сохраняет значение. Для срока ответа укажите корректную дату или пустую строку. Пустой объект возвращает 400 `RFQ_PATCH_EMPTY`. Любое неподдерживаемое поле, в том числе вместе с допустимыми, возвращает 400 `RFQ_PATCH_FIELD_UNSUPPORTED`. Недопустимое значение отклоняется до записи, изменения кеша, аудита или передачи задачи. Общего MCP-инструмента для изменения этих полей нет.

Если в PATCH метаданных передан `status`, отклоняется весь запрос, включая `notes`. Отправьте `{"status":"under_review"}` через `PATCH /rfqs/{id}/status` для сотрудника или `PATCH /api/v1/rfqs/{id}/status` для внешнего клиента. Сохраните `{"notes":"…"}` отдельно на соответствующем маршруте метаданных выше. Через MCP меняйте статус действием `update_rfq_status`.

Редактирование сохранённых строк RFQ не поддерживается. Любой переданный ключ `lines`, включая пустой массив, null или неверный тип, возвращает 400 с `code: RFQ_PATCH_FIELD_UNSUPPORTED` и `field: lines`; смешанный patch также отклоняет допустимые изменения notes/ответственного. Можно записать пояснение в `notes` или `nextAction`; это не исправляет сохранённую строку. Только действительно новые позиции добавляются через авторизованный внутренний `POST /rfqs/{id}/lines` с `{ expectedLineCount, lines: [{ requestedText, quantity, uom }] }` и обязательным `Idempotency-Key`. Public alias для добавления нет. Добавление не заменяет сохранённые строки и не переписывает КП или запросы поставщикам. Ранее завершённые public PATCH keys сохраняют свой записанный replay-ответ; новый запрос проверяется с новым ключом. При отказе новой операции её idempotency reservation удаляется: после исправления тела можно повторить тот же ключ.

Для поставщиков используйте application API: `GET /procurement/rfqs/{id}/eligible-suppliers`, затем `POST /procurement/rfqs/{id}/inquiries` с `selections: [{"supplierCompanyId":"supplier-id","rfqLineIds":["rfq-line-id"]}]`. Preferred-supplier поле RFQ не заменяет inquiry selections. Provenance исходного thread ведёт intake: `POST /rfqs/from-thread/{threadId}/preview` и `/confirm` создают RFQ из reviewed intake, а не переназначают источник существующего RFQ.

После загрузки вложения выполните обычный авторизованный entity list `GET /attachments/entity/rfq/{id}` или `GET /attachments/entity/quotation/{id}` **без** `Idempotency-Key`. Этот заголовок на entity list намеренно выбирает recovery результата одной загрузки вместо обычного списка вложений. Это application routes с существующими auth/permissions, а не новые `/api/v1` aliases или семейства MCP-инструментов.

## Частичное Обновление Компании

Внутренний PATCH /companies/{id} и public PATCH /api/v1/companies/{id} используют один частичный контракт. Объект должен содержать хотя бы одно поддерживаемое поле: legalName, displayName, countryCode, taxId, manager, city, notes, roles, isActive, creditLimit, creditLimitCurrency, defaultPaymentTerms, defaultIncoterm. Notes-only и display-name-only сохраняют все пропущенные значения, managerUserId, контакты, банковские счета и адреса. Неизвестные дополнительные поля полной web-формы игнорируются при наличии поддерживаемого поля; только неизвестные поля или пустой объект дают 400 COMPANY_UPDATE_EMPTY.

Строки сохраняются после trim; countryCode приводится к верхнему регистру. Пустые notes очищают заметку, явный false сохраняется. Null очищает только четыре существующих nullable commercial поля. Если одно результирующее имя пусто, оно зеркалирует второе непустое имя; оба пустых имени недопустимы. Roles требуют непустой нормализованный массив строк. Неверная форма JSON, тип поля или пустой/пробельный/отрицательный/нефинитный creditLimit отклоняют весь запрос с 400 до записи и изменения cache/audit; для очистки creditLimit передайте null. Канонический wire contract creditLimit остаётся decimal string/null; прежние конечные неотрицательные JSON numbers сохраняют runtime-совместимость, но не расширяют опубликованную schema.

Company fields, изменённые role relations и обязательная suspension active/invited portal memberships при снятии customer коммитятся одной guarded PostgreSQL transaction. Notes-only не переписывает неизменные role rows и memberships. Cache публикуется после commit; ошибка откатывает записи и не публикует candidate. Перекрывающиеся PATCH одного tenant/company последовательно выполняют merge, commit и cache publication; отказ освобождает следующую операцию.

GET /companies/{id} совпадает с /companies/{id}/workspace; public detail остаётся /api/v1/companies/{id}. Fresh detail/PATCH проверяют tenant и текущую manager assignment для restricted roles; недоступный ID возвращает 404. Детали и PATCH-ответы показывают sales/procurement/balances только по отдельным read permissions. Поиск q включает notes с существующим case/diacritic/German normalization и сохраняет tenant, assignment, roles и E2E-фильтры; отдельной alias entity нет.

Public PATCH сохраняет обязательный Idempotency-Key и fingerprint исходного тела. Завершённый replay возвращает сохранённый domain snapshot с idempotentReplay true, заново проецируя только aggregates по текущим permissions. Он не перечитывает компанию, не повторяет mutation и не подтверждает текущую assignment: это историческая квитанция того же actor/tenant. Другое исходное тело с тем же ключом возвращает 409.
## Рутинные Операционные Мутации

Routine MCP mutations используют стабильные ID и те же application services, что и web UI:

- `POST /api/v1/companies` создаёт компанию из явно подтверждённых данных; перед этим агент обязан вызвать `resolve_company`, чтобы не создавать дубликат;
- `PATCH /api/v1/companies/{id}` меняет только явно переданные поля и сохраняет остальные поля карточки;
- `PATCH /api/v1/tasks/{id}` обновляет разрешённые human task fields; поля AI executor запрещены;
- `POST /api/v1/inbox/{threadId}/outcome` фиксирует подтверждённый `no_action_required` с актуальной версией и `Idempotency-Key`; защищённую человеческую/бизнес-работу API не изменяет, исходный почтовый ящик не затрагивается;
- `POST /api/v1/quotations/from-rfq/{rfqId}` возвращает уже связанное КП либо создаёт новое после полного supplier award; новое создание без подтверждённой закупочной цены возвращает `QUOTATION_PRICING_BASIS_REQUIRED` и ничего не создаёт;
- `POST /api/v1/quotations` создаёт КП только из явно переданных клиентских цен: каждая строка требует положительный `unitPrice`, либо document mode требует положительный `totalAmount`; отсутствующую цену сервер не оценивает и не выдумывает;
- `POST /api/v1/quotations/{id}/request-approval` требует `revisionId`, `revisionNo` и `revisionSnapshotHash`;
- `POST /api/v1/quotations/{id}/approve` и `/reject-approval` требуют точные `revisionId` и `revisionNo` запрошенной ревизии.
- `POST /api/v1/procurement/demand-groups/{demandGroupId}/inquiries` создаёт supplier inquiry drafts для выбранных `demandItemIds`; в MCP это `create_sales_order_demand_inquiries`, а связанный read tool — `get_sales_order_demand_eligible_suppliers`.

Сотруднические `POST /companies` и `PATCH /companies/{id}`, их публичные аналоги под `/api/v1` и действия MCP `create_company` / `update_company` принимают массив `addresses`. Для каждого адреса обязательны строки `addressType`, `line1`, `city`, `countryCode`. Необязательные строки `line2` и `postalCode` сохраняют вторую строку и индекс с ведущими нулями. Чтобы добавить или изменить адрес, прочитайте карточку, измените список и отправьте его целиком. Пропуск `addresses` сохраняет список, `[]` очищает его. Ошибка в адресе возвращает HTTP 400 и отклоняет всю запись.

Для MCP создание и обновление компании выполняют `create_company` и `update_company`. Обе требуют `confirmed=true`; `update_company` принимает стабильный company id и patch-поля, поэтому пропущенные значения не обнуляются. Для котировок явно подтверждаемыми командами остаются `confirm_quotation_from_awarded_rfq` и `confirm_quotation`. Старая команда `prepare_quotation_from_rfq` удалена: её название скрывало необратимый побочный эффект.

Перечисленные выше бизнес-мутации требуют `Idempotency-Key`. Для создания demand inquiries MCP schema требует ключ явно и никогда не генерирует его скрыто. Сервер сериализует конкурентные отправки и по паре authenticated actor/key, и по demand group с помощью transaction-scoped advisory locks. Повтор того же нормализованного запроса с тем же ключом возвращает сохранённый результат; повторное использование ключа с другим demand group или payload возвращает `409 IDEMPOTENCY_CONFLICT`. Другой ключ не может открыть конкурирующий цикл, пока хотя бы один inquiry группы не перешёл в `answered`, `partially_answered`, `closed` или `cancelled`: сервер возвращает `409 DEMAND_ALREADY_ROUTED`. Когда все inquiries предыдущего цикла достигают одного из этих terminal statuses, новый цикл может обработать оставшийся outstanding demand. Permissions, revision fences, validation, audit и tenant scope проверяют те же сервисы, что обслуживают web application. Если пользователь дал свободный текст, а не стабильный entity/revision ID, сначала выполните resolve или clarification; не угадывайте.

## Создание Товара Через Application API

Authenticated endpoint приложения — `POST /products` (web proxy: `POST /api/proxy/products`), право `products.write`. Ответ — HTTP 201 и существующий `ProductWorkspace`, включая `product.id`. Форма использует `POST /api/products`, который преобразует ответ в `productId`. Это не добавляет `POST /api/v1/products` или MCP product-create tool; application endpoint не предоставляет idempotency replay contract.

```json
{"internalCode":"SKU-001","defaultName":"Тестовый товар","baseUom":"pcs","isActive":true}
```

Краткий эквивалент: `{"code":"SKU-001","name":"Тестовый товар","uom":"pcs","isActive":true}`. Название и UOM — непустые строки; `isActive` — boolean. Код необязателен и может быть пустым. Код обрезается по краям и переводится в uppercase, название — trim, UOM — trim и lowercase. Можно передать canonical и alias вместе, если нормализованные значения совпадают; конфликт возвращает HTTP 400 с указанием поля.

`brand`, `manufacturer`, `category`, `description` — необязательные строки; отсутствующее или null значение становится пустой строкой. `manufacturerPartNumber` — необязательная строка или null. `tracksSerial` и `tracksBatch` — необязательные boolean с default false. Неверное тело или тип поля возвращает HTTP 400 до persistence, публикации в cache и success audit. Tenant isolation и права записи сохраняются. Active товар доступен для Direct Sales Order; inactive товар нельзя использовать при создании прямого заказа.

## Как AI Должен Проверять Сущности Перед Мутацией

Если пользователь сказал "создай RFQ для компании Kestrel", агент не должен сам угадывать id. Сначала нужно вызвать resolver:

- `POST /api/v1/entities/resolve/company`
- `POST /api/v1/entities/resolve/contact`
- `POST /api/v1/entities/resolve/product`

Возможные результаты:

- `exact` - можно продолжать с найденным id.
- `ambiguous` - нужно показать candidates пользователю и попросить выбрать.
- `not_found` - нужно сказать пользователю, что сущность не найдена, и спросить, создавать ли ее.

Например, если пользователь написал `Кестрелб`, а в базе есть `Kestrel Technology`, API должен вернуть `AMBIGUOUS_MATCH` с кандидатом, а AI должен уточнить выбор.

## Создание RFQ

Есть два безопасных сценария.

### Free-text AI Workflow

Когда пользователь формулирует задачу естественным языком, используйте confirm-first endpoints:

1. `POST /api/v1/actions/rfqs/prepare` - возвращает план, resolved entities, ambiguities и `needs_confirmation` или `needs_clarification`.
2. AI показывает результат пользователю.
3. После явного подтверждения пользователя AI вызывает `POST /api/v1/actions/rfqs/confirm` с `confirmed=true`.
4. На confirm всегда передавайте `Idempotency-Key`.

`prepare` не создает данные. Это важно для ситуаций, когда компания отсутствует, совпадение неоднозначно или не хватает обязательных полей.

### Deterministic REST Workflow

Прямое создание используйте только тогда, когда скрипт уже знает стабильные ID текущего tenant, необходимые для reviewed intake. Если компания, контакт, товар, владелец, количество или единица неоднозначны, сначала вызывайте `actions/rfqs/prepare`: уточнение не создаёт частичный RFQ.

Optional строковые `notes` сохраняются отдельно от `sourceNotes`: явная пустая строка оставляет RFQ note пустым, omission включает прежний fallback на sourceNotes. `sourceNotes` сохраняется в detail/notes связанной controlled Task. Неверный тип notes возвращает существующий 409 clarification до создания.

```http
POST /api/v1/rfqs
Idempotency-Key: <stable-unique-key>
Authorization: Bearer tpl_pat_...
Content-Type: application/json
```

```json
{
  "requesterCompanyId": "11111111-1111-4111-8111-111111111111",
  "requesterContactId": "22222222-2222-4222-8222-222222222222",
  "responsibleUserId": "33333333-3333-4333-8333-333333333333",
  "responsibleRoleCode": "sales_manager",
  "nextAction": "Уточнить требуемый сплав и начать запрос поставщикам",
  "notes": "Звонок клиента 2026-07-11; запрошено письменное предложение",
  "lines": [
    {
      "requestedText": "Твердосплавная пластина CNMG 120408, сплав 4325",
      "productId": "44444444-4444-4444-8444-444444444444",
      "quantity": 100,
      "uom": "pcs"
    }
  ]
}
```

Сервер проверяет каждую переданную компанию, контакт, товар, пользователя и роль внутри аутентифицированного tenant. Контакт можно передать по `requesterContactId`, точному имени и/или email; если передано несколько полей, они должны точно указывать на одну запись выбранной компании. Отсутствующий или неоднозначный контакт возвращает `CONTACT_NOT_FOUND` либо `AMBIGUOUS_CONTACT` без создания RFQ. Отсутствующая, несогласованная или чужая ссылка также возвращает structured clarification без создания RFQ. Аутентифицированный пользователь и его первая назначенная роль подставляются только при отсутствии optional-полей ответственного.

Для обновления используйте:

- `PATCH /api/v1/rfqs/{id}`
- `PATCH /api/v1/rfqs/{id}/status`

На бизнес-записи, для которых это предусмотрено контрактом, отправляйте `Idempotency-Key`. Advisory extraction и typed policy используют отдельный generation/hash recovery contract ниже без гарантии replay через idempotency ledger. Для мутаций, которые обслуживает стандартный public API idempotency ledger, генерируйте один UUID на одну намеренную бизнес-отправку и сохраняйте его только для retry этой отправки; не выводите ключ из содержимого запроса. Повтор того же запроса с тем же ключом возвращает сохранённый результат; повтор того же ключа с другим body/path возвращает `409 IDEMPOTENCY_KEY_REUSED`. Reservation, чья операция ещё выполняется или чей исход неизвестен (crash, timeout, непредвиденная ошибка), сохраняет ключ и возвращает `409 IDEMPOTENCY_KEY_IN_PROGRESS`: проверьте ресурс, не повторяйте мутацию с новым ключом. Отказ, который доказуемо произошёл до любой записи и внешнего эффекта (проверка входа, права, отсутствующий объект, конфликт версии до записи), освобождает reservation: тот же ключ снова возвращает настоящую ошибку и пригоден после исправления запроса. Мутации со специализированной idempotency-моделью, включая demand inquiry sourcing, описывают точные replay и conflict semantics в соответствующем workflow выше.

### Portal RFQ Workflow

Portal AI не выбирает компанию: компания берется из portal membership. Для создания RFQ используйте:

```http
POST /portal/api/v1/rfqs
Idempotency-Key: <stable-unique-key>
Authorization: Bearer tpl_portal_pat_...
Content-Type: application/json
```

```json
{
  "notes": "Created by external portal AI",
  "lines": [
    {
      "requestedText": "DHP486 drill",
      "quantity": 2,
      "uomCode": "pcs"
    }
  ]
}
```

Если у portal membership выключен `canPlaceOrders`, API вернет `403`, а AI должен сказать пользователю обратиться к поставщику.

### Решение По Portal Quotation

Portal quotation decision применяется к точной котировке, видимой текущему membership:

```http
POST /portal/api/v1/quotations/{id}/accept
Idempotency-Key: <stable-unique-key>
Authorization: Bearer tpl_portal_pat_...
Content-Type: application/json
```

Для отказа используйте `/decline` с optional `{ "reason": "..." }`, для обсуждения — `/discuss` с обязательным `{ "message": "..." }`. Создавайте один ключ на одно намеренное решение и сохраняйте его только для retry этого решения. Replay возвращает исходный результат; тот же ключ с другим path или body возвращает `409`. Принятие создаёт не более одного Sales Order из точной принятой ревизии и сохраняет legal acceptance в той же конверсии.

Кроме создания RFQ и решений по КП portal data доступна только для чтения. Подтверждение доставки клиентом и supplier self-service отключены в reference release. `PORTAL_CAPABILITY_DISABLED` означает, что агент должен объяснить границу и продолжить по email или другому настроенному каналу, а не выдумывать альтернативную mutation.

## Карточка Purchase Order по ID

Внешний клиент использует `GET /api/v1/purchase-orders/{id}` с правом `purchase_order.read`. Внутренние запросы, включая UI карточки заказа, используют `GET /purchase-orders/{id}/workspace`. Оба маршрута возвращают существующую актуальную workspace projection: `purchaseOrder` со статусом и revision, нормализованные `lines`, `controlledWork` и остальные поля workspace. Чтение не меняет PO, склад, задачи или audit.

```http
GET /api/v1/purchase-orders/{id}
Authorization: Bearer <token>
```

Для валидного ID свой PO возвращает 200, отсутствующий или чужой tenant PO — 404. Без авторизации ответ 401, для авторизованного actor без `purchase_order.read` — 403. Внутренний plain-маршрут `GET /purchase-orders/{id}` не поддерживается и возвращает 404; это не URL публичной карточки.

После подтверждения приёмки, её отката или отмены заказа заново прочитайте detail, историю импортов и склад. Откат приёмки и отмена заказа — отдельные действия с разным результатом для задачи; контракт приёмки описан ниже.

Маршруты закупок `/api/v1` возвращают актуальную карточку для чтения. Внутреннее действие `POST /purchase-orders/{id}/cancel` требует `purchase_order.write`, `tasks.write`, `Idempotency-Key` и `{ expectedRevision, reason }`. Подтверждённый операционный заказ можно отменить до первой отгрузки или приёмки, если связанное обязательство сохранилось в исходном состоянии. Любая приёмка в истории, в том числе после её отката, блокирует такую отмену. Одна транзакция переводит заказ и обязательство в `cancelled`, обнуляет открытый остаток, сохраняет исходную и погашенную суммы и записывает `obligation_cancelled` в финансовую историю. Для просмотра результата заново прочитайте карточку. При потерянном ответе повторите точный запрос с тем же ключом.

## Отмена Excel-приёмки Purchase Order

Авторизованный tenant REST использует тот же receipt service, что UI заказа. Отдельный MCP tool для отмены этим контрактом не заявлен.

- `GET /purchase-orders/{id}/receipt-imports`: `purchase_order.read` и `inventory.read`.
- `POST /purchase-orders/{id}/receipt-imports/{importId}/reverse`: `purchase_order.read`, `purchase_order.write`, `inventory.read`, `inventory.write` и `Idempotency-Key`.

История возвращает `{ purchaseOrderId, purchaseOrderNo, revision, stateToken, imports }`. В каждом применённом импорте: `importId`, `fileName`, `attachmentId`, `appliedAt`, nullable `appliedByUserId`, Decimal-string `appliedQuantity`, `appliedRows`, `movements`, nullable `reversal`, `isLatestUnreversed`. Исходное движение содержит `id`, `movementNo`, nullable `purchaseOrderLineId`, `productId`, `productName`, Decimal-string `quantity`, `uom`, nullable `serialNumber` и `batchNumber`. Reversal evidence содержит `id`, `reversedAt`, `reason`, `actorUserId`, `compensationMovementIds`.

Прочитайте историю, выберите последний неотменённый импорт и получите явное подтверждение отмены всего указанного файла и количества:

```http
POST /purchase-orders/{id}/receipt-imports/{importId}/reverse
Authorization: Bearer <tenant-token>
Idempotency-Key: <один-UUID-на-эту-операцию>
Content-Type: application/json
```

```json
{
  "reason": "Применён ошибочный файл приёмки",
  "expectedRevision": 3,
  "expectedStateToken": "<stateToken-из-свежей-истории>"
}
```

При потерянном ответе сохраняйте тот же ключ и точный запрос. Другой subject/request с этим ключом даёт `409 IDEMPOTENCY_KEY_REUSED`. Повтор уже сохранённой отмены возвращает исходный результат с `replayed: true`; исходный импорт компенсируется только один раз.

Результат: `reversalId`, `importId`, `purchaseOrderId`, `purchaseOrderNo`, `status: "reversed"`, `replayed`, `reason`, `reversedAt`, `compensationMovementIds`, `purchaseOrder`, `stock`. В `purchaseOrder`: `status`, `nextAction`, `revision`, `stateToken`, `lines: [{ id, receivedQuantity: string }]`. В `stock`: `{ productId, serialNumber, batchNumber, onHandQuantity, reservedQuantity, availableQuantity }`, количества — Decimal strings. PO/stock в replay — исторический сохранённый ответ. Перед сообщением о текущих остатках или следующим действием заново прочитайте историю, `/purchase-orders/{id}/workspace`, permissions и `/inventory-movements/workspace`.

Отменяется только целый Excel-импорт, в обратном порядке применения. Workbook, исходные движения и application evidence сохраняются; повтор preview/confirm того же источника остаётся deduplicated и показывает отдельное reversal evidence. Для намеренной исправленной приёмки нужен другой исправленный файл. Последний импорт не гарантирует безопасное списание: transaction под общими locks заново проверяет aggregate free stock, точные identities, allocation/depletion и совместимое состояние PO. Последняя отмена восстанавливает записанный или доказанный non-receipt baseline; неизвестное или противоречивое старое состояние не угадывается.

Ошибки: неверный запрос → `400 PO_RECEIPT_REVERSAL_INVALID_REQUEST`; недоступный PO/import → `404`; права → `403`; `409`: `PO_RECEIPT_STATE_CHANGED`, `PO_RECEIPT_REVERSAL_LIFO_REQUIRED`, `PO_RECEIPT_SOURCE_INVALID`, `PO_RECEIPT_BASELINE_UNKNOWN`, `PO_RECEIPT_STOCK_UNAVAILABLE`, `PO_RECEIPT_WORKFLOW_CONFLICT`, `IDEMPOTENCY_KEY_REUSED`. При изменённом состоянии прочитайте свежую историю и сформируйте новую намеренную операцию. Stock/source/baseline conflict требует сверки, а не ручной коррекции для обхода отказа. Ошибка не меняет сохранённое состояние.

Отмена приёмки восстанавливает допустимое исходное состояние и сохраняет историю приёмки. Эта история блокирует отмену подтверждённого заказа. Если откат восстановил допустимый `sent` без обязательства, отмену заказа можно выполнить отдельно с актуальной ревизией, причиной и собственным ключом.

## Structured Feedback

AI и скрипты должны ветвиться по `code`, а не по тексту сообщения:

- `COMPANY_ID_REQUIRED` - прямой REST create требует `requesterCompanyId`; сначала вызовите resolver или используйте action prepare/confirm.
- `COMPANY_NOT_FOUND` - компания не найдена или недоступна владельцу токена.
- `CONTACT_NOT_FOUND` - переданные id, имя или email не совпали с контактом выбранной компании.
- `AMBIGUOUS_CONTACT` - точным полям соответствуют несколько контактов; повторите запрос с `requesterContactId`.
- `AMBIGUOUS_MATCH` - нужно показать candidates пользователю.
- `MISSING_PERMISSION` - у владельца токена нет нужного permission.
- `VALIDATION_ERROR` - исправьте payload.
- `AI_IDENTITY_IMPERSONATION_FORBIDDEN` - public/MCP task surface не позволяет назначить автономную AI identity.
- `IDEMPOTENCY_KEY_REQUIRED` - перед retry-safe mutation нужно создать submission key.
- `PORTAL_CAPABILITY_DISABLED` - запрошенная portal mutation намеренно не входит в reference release; продолжите через настроенный канал коммуникации.
- `CONFLICT` или `IDEMPOTENCY_KEY_REUSED` - retry использует неверный ключ или конфликтующее состояние.

В ответах есть `requestId`. Его нужно передавать support/admin-команде при разборе инцидента.

## Что Не Поддерживается В Phase 1.5

- Machine-to-machine OAuth через `client_credentials` или service-account grant. Интерактивный remote MCP использует authorization code с PKCE. Постоянному агенту подходит служебная учётная запись с токеном, см. раздел выше.
- Отдельные OAuth scopes на каждый tool. Grant `mcp:tools` всегда пересекается с текущими permissions подтвердившего пользователя; developer PAT наследует текущие permissions этого пользователя.
- Внутренний API/MCP для сотрудников Toplegen (`/internal`) оставлен на v2.
- Опасные customer-visible операции без отдельной policy и confirmation layer.

Если внешнему AI нужны более узкие права, но он работает через OAuth-подключение человека, создайте отдельного human integration user с минимальной ролью и подтвердите подключение, войдя под этой учётной записью. Если человека в цепочке нет, используйте служебную учётную запись.

U4 native PO/Shipment foundation: origin sourced/external_document/external_history; sourceOffer/linked SO могут отсутствовать, productId=null означает unmatched. Исторические и связанные operational mutations запрещены по любому history marker, а generic legacy status не активирует внешний PO. Валюта внешнего PO берётся из native PO. Supplier/shipment intake routes ещё не добавлены этим этапом. Протокол: tasks/verification/2026-10-08-feat136-u4.md.

U5 supplier PO intake: POST /purchase-orders/external-document-import/preview; GET /purchase-orders/external-document-import/preview/:previewId; POST /purchase-orders/external-document-import/apply. Preview/lookup требуют purchase_order.read, apply — purchase_order.write плюс read через service admission. Apply multipart содержит payload JSON {previewId,previewHash,acknowledgedLineIds}, files и fileIds JSON в том же порядке; обязательный Idempotency-Key. Ready receipt replay/lookup не требует повторной записи файлов. executionAssessment issued/historical/unknown, unknown блокирует apply; источник/байты/metadata/permissions проверяются снова. Нет автоматической confirmation/AP/payment/stock; historical native PO read-only. Подробный контракт docs/EXTERNAL_DOCUMENT_INTAKE.ru.md, actual proof tasks/verification/2026-10-08-feat136-u5.md.

U6 inbound intake: POST /shipments/external-document-import/preview; GET /shipments/external-document-import/preview/:previewId; POST /shipments/external-document-import/apply. Preview/lookup требуют shipment.read, apply — shipment.write плюс service read admission. Apply использует reviewed preview/hash, acknowledgedLineIds, точные multipart files/fileIds и Idempotency-Key по общему протоколу внешних документов. active/historical/unknown выбираются явно; unknown блокирует apply. Каждая строка содержит настоящий purchaseOrderId/sourceLineId; ordinary default-all не включается при импорте. Ready receipt описывает все native legs и оригиналы. Подробный контракт docs/EXTERNAL_INBOUND_INTAKE.ru.md; actual scoped proof tasks/verification/2026-10-08-feat136-u6.md.

## Разбор Письма И Политика Сопоставления Через API/MCP

| Public route | Tenant MCP tool | Права |
|---|---|---|
| GET /api/v1/inbox/{threadId}/messages/{messageId}/extraction | inbox_extraction_get | inbox.read + products.read |
| POST тот же extraction path | inbox_extraction_run | inbox.write + ai.use + products.read |
| GET /api/v1/settings/email-extraction | email_extraction_settings_get | settings.read |
| PATCH тот же settings path | email_extraction_settings_update | settings.manage |

Общие parser/service повторно проверяют текущие tenant/mailbox/canonical права; в portal mode этих tools нет. Обе записи MCP требуют `confirmed:true`. GET и неизменённый completed POST сохраняют IDs и не вызывают провайдер, даже при rerank:true. Новый анализ может расходовать платные extraction/OCR запросы; `rerank:true` отдельно разрешает дополнительное ранжирование, по умолчанию оно выключено. Ограничение POST:10 за600000ms. Рекомендации не выбирают, не создают и не связывают Product/Company/бизнес-документы; сохраняемая ручная проверка описана ниже.

Первый POST принимает `{}` или необязательный boolean `rerank`. Явный повтор всего письма требует `{mode:"refresh_sources",expectedGeneration,expectedSourceHash,rerank?}`: safe nonnegative integer и canonical64-character lowercase SHA256. Неполные/лишние поля отклоняются. Source stale и matching stale различаются. Sender proposals требуют текущих companies.read и canonical visibility; домен не определяет контакт. Старые результаты без дополнительной matching metadata читаются. Неизвестные/частичные usage и nullable cost не означают нулевой расход.

Policy GET возвращает `{schemaVersion:1,revision,confidenceThreshold,falseSkuPatterns,policyHash,patternsHash}`. PATCH полностью заменяет `{expectedPolicyHash,confidenceThreshold,falseSkuPatterns}`: конечный threshold0–1, до50 literals,1–160 normalized Unicode code points каждая и8000 суммарно. Нормализация сервера: NFC/trim/lower/NFC/deduplication; обычный буквальный текст, без regex. CAS conflict:409 EMAIL_EXTRACTION_POLICY_CONFLICT; unavailable/corrupt policy:503 EMAIL_EXTRACTION_POLICY_UNAVAILABLE. Сохранение не меняет provider configuration и не запускает AI.

Эти записи не дают Idempotency-Key replay или exactly-once billing. При409 или потере ответа сохраните намерение/черновик и вызовите соответствующий canonical GET до следующего осознанного действия. Не повторяйте POST/PATCH вслепую и не запускайте автоматический refresh. При неизвестном transport outcome MCP возвращает isError, WRITE_ACKNOWLEDGEMENT_UNKNOWN, outcome:"uncertain" и точный recovery GET/tool; попытка записи одна, автоматического retry нет. HTTP errors сохраняют status/payload. Исполняемые схемы: /api/v1/openapi.json. Локальный протокол: tasks/verification/2026-10-11-feat066-candidates-u6.md; live quality/billing, выпуск и приёмка постановщика отдельно.

## Сохраняемая Проверка Письма Через API/MCP

| Public route | Tenant MCP tool | Права |
|---|---|---|
| GET /api/v1/inbox/{threadId}/messages/{messageId}/extraction/review | inbox_extraction_review_get | inbox.read + products.read |
| POST тот же review path | inbox_extraction_review_update | те же + inbox.write |

Это те же originals, решения, предложения, история и quality, которые использует Inbox. Для просмотра и ручной проверки не требуется ai.use; модель не вызывается. Текущие mailbox/tenant права проверяются повторно, сведения компаний требуют companies.read и актуальной видимости. Portal credentials и portal MCP не получают этот доступ. Проверка не создаёт Product/Company или бизнес-документы.

GET поддерживает generation, beforeRevision, beforeGeneration, limit и operationId. Границы и строгие формы опубликованы в /api/v1/openapi.json; лишние/повторные selectors отклоняются. Недоступная текущая generation не скрывает разрешённые retained generations и operation recovery. Скрытое состояние контрагента содержит только status:withheld и reason:current_company_access_required; скрытая operation receipt содержит только status:withheld.

POST принимает одну строгую команду с operationId, source/generation/revision fences и нужными item/proposal/sender revisions; MCP дополнительно требует confirmed:true. Сохраните точный UUID и payload до отправки. HTTP201 означает сохранённый результат;403/409/503 сохраняют свой error payload. При потерянном ответе или WRITE_ACKNOWLEDGEMENT_UNKNOWN сначала выполните GET с прежним operationId. not_observed не доказывает откат. Допустим только осознанный повтор того же UUID и тела; изменённые source/revision/намерение требуют нового явного решения. MCP выполняет одну попытку записи без автоматического retry.

Локальные actual auth/HTTP/SDK/PostgreSQL проверки: [протокол U4](../tasks/verification/2026-10-12-feat066-reviewed-u4.md). Общий выпуск и приёмка постановщика отдельно.

DCR принимает `application_type`: `native` или `web`. Native сохраняет HTTPS/HTTP-loopback; явный web требует HTTPS и отклоняет loopback. Отсутствие поля сохраняет прежнюю redirect-политику, но не понижает refresh-профиль. Metadata объявляет `iss`; issuer возвращается и при согласии, и при отказе в consent. Клиент проверяет его до обмена кода.

### Явный переход старого подключения (FEAT-130, текущая волна)

В «Настройки → API-токены» собственные AI-подключения показывают режим и несекретный ID. Старый режим требует перехода; обновлённый использует ротацию. Отсутствующий или неизвестный режим не означает успешную миграцию. Одинаковое название, дата последнего обращения или новая строка сами по себе не доказывают замену старого подключения.

1. Во внешнем приложении создайте новую регистрацию клиента для того же MCP-адреса. Повторный consent старого client ID оставляет старый режим; если приложение повторно использует регистрацию, новую должен создать его администратор.
2. Выполните вход и подтвердите доступ. Убедитесь, что новое подключение показано с обновлённым режимом.
3. Во внешнем приложении выполните безопасное чтение и убедитесь, что оно работает через новое подключение.
4. Только после этого отдельно отключите старое подключение, сверив его точный ID в подтверждении. До отключения старое продолжает работать в пределах собственного срока и прав.

Экран не регистрирует, не связывает и не отзывает подключения автоматически. При неизвестном режиме сначала уточните состояние; не отключайте старое только из-за совпадения имён. Интерфейс независимо принят; общий выпуск этой волны ещё ожидается.
## Узкие клиентские чтения служебной записи — кандидат 2026-11-04

Независимая приёмка и production release этой волны учитываются отдельно; полный перечень routes/guards регенерируется в API map после интеграции.

| GET /api/v1 | Права | Разрешённый результат |
|---|---|---|
| `tasks/assignees` | tasks.read | Active tenant employees: только id, displayName и roles; выбранные ID/роль передаются существующему POST tasks. Автоматического распределения нет. |
| `companies/:id/customer-documents` | companies.read + sales_order.read | Документы iCount видимой CRM-компании с ролью customer: invoice/receipt/credit/proforma kinds, статус, документные cancellation/payment/remaining/paid и ссылки отмены. Без rawJSON/providerURL и документов поставщика. |
| `companies/:id/customer-balances` | companies.read + sales_order.read | Native receivable/advance_received без sourcePO: суммы по валютам, записи и payment events, source=toplegen_balance_ledger. Additive externalStatement — отдельная iCount summary за период в provider_base с неизвестной ISO валютой; native AR не сравнивается и не меняется. Human дополнительно требует balances.read. |
| `shipments/:id/documents`, `shipments/:id/documents/:documentId/pdf` | shipment.read + sales_order.read + companies.read; human дополнительно dashboard.read | Native shipment PDF invoice/packing_list/consignment_note/cmr/air_waybill/bill_of_lading и отдельно строгие существующие invoices текущего SO в relatedOrderDocuments. Только исходящая sourced отгрузка своего действительного operational customer SO; exact hash/size/render provenance проверяются заново. Draft/cancelled/historical/unlinked/inbound, сырые вложения, HTML и provider URLs закрыты. |

`externalStatement` использует текущую единственную точную связь видимой customer-компании `(tenantId, externalSource=icount, externalId=canonical client ID)`, без name/VAT/supplier fallback. Берётся последняя document-sync попытка, в том числе failed/running, без подстановки прежнего успеха. Mixed customer+supplier допустим только по этой client-связи; неоднозначная/невалидная связь не открывает выписку. Нет связи или попытки — `null`; missing/legacy/malformed child оставляет unavailable/incomplete/неизвестные факты, не0. Ответ содержит только summary этого клиента: период/окно наблюдения, opening/source/computed totals, counts/hash/outcome/reasons и состояние попытки. Нет raw entries/payload/free text, общих counts клиентов и чужих summary. `currencyCode=null`, единица `provider_base`, `nativeLedgerCompared=false`; внешний closing не равен native AR, точный общий as-of нескольких provider calls не установлен. Узкое исключение scrubber сохраняет только literal false по пути `root.externalStatement.nativeLedgerCompared`; true и другие формы финансовой проекции этим не разрешены.

`relatedOrderDocuments={scope:"sales_order",sourceSalesOrderId,shipmentCoverage:"unknown",items}` относится ко всему заказу. Даже при частичной отгрузке это не invoice её распределённых количеств/сумм. Items используют тот же `/shipments/:id/documents/:documentId/pdf`. Listing/download проверяют текущих клиента, продавца, строки и всех заполненных участников одного canonical customer; непустые notes, отдельная buying party, неизвестный layout, расхождение реквизитов или parent relink дают unavailable/404. Возвращаются неизменённые сохранённые native PDF bytes; генерации/перерасчёта нет. Native positive proof — RU; default EN/HE invoice templates отсутствуют, доступность этих языков не обещается. Пустой список не доказывает отсутствие иных документов, а разрешённый invoice не доказывает полноту customs/legal package.

Существующие `GET /api/v1/direct-trade-records` и detail читают явную customer-проекцию: номер, клиент, status/mode, ручная trackingStage, expectedArrivalDate, клиентская продажа, перевозчик/трек и даты. Сервисный аккаунт получает `customerPayment.status = "unknown"` для каждой сделки. Причина — `direct_trade_payment_not_disclosed` (ранее `direct_trade_payment_not_recorded`). Клиенты должны проверять статус. Проекция скрывает наличие платежей, их суммы, банковские реквизиты и разнесение. Поэтому платёжная часть FEAT-152 остаётся незавершённой. Без supplier/purchase/margin/notes/source IDs; поиск только по recordNo/customerCompanyName/saleReference/trackingRef, поэтому совпадение с секретным полем не раскрывает его косвенно. Native max200 и continuation применяются и здесь.

По решению Олега «Пусть видит» поля комиссии `commissionPct/commissionAmount/commissionSplit` доступны в разрешённых customer sales-order/list objects. Это узкое исключение перехватчика, а не разрешение произвольного вложенного financial payload.

В `/app/settings/service-accounts` Copy показывает успешный статус только после фактической записи буфера. Если браузер не даёт буфер, выделяется весь synthetic/one-time token для явного ручного копирования. Реальные токены не журналируются.

Токены проверяются при старте и раз в час: за30/7 дней durable in-app alert администратору, повтор после acknowledgement/restart не создаётся. Отозванные/истёкшие токены и inactive account не дают новую активную тревогу. Пользовательское отключение notification rule сохраняется. Реальные сообщения в ходе инженерной проверки не отправляются.


Уточнение TRD cost contract после интеграции upstream: native/public запросы сотрудника и native global search используют право pricing.cost.read также в q/count, поэтому скрытая purchase total/goods сумма не позволяет подобрать IDs или total. Видимая sale-сумма и разрешённые native supplier/reference поля сохраняют поиск; служебный scope всегда остаётся перечисленным customer-only, даже при cost permission, клиентский flag его не расширяет. В response закупочные суммы могут быть null; отдельная response-line schema допускает number|null для purchaseUnitPrice. Входная строка CreateDirectTradeRecordRequest остаётся numeric-only для purchaseUnitPrice с minimum0, saleUnitPrice и остальные input-ограничения/required не ослаблены. Null response означает ограничение видимости/отсутствие факта, не допустимый способ записать пустую закупочную цену.

### Рамочный договор прямой сделки

Для выбора действующего договора используйте `GET /api/v1/trade-contracts/eligible` с `supplierCompanyId` и/или `customerCompanyId`. Договор закупки соответствует поставщику, договор продажи — покупателю. Требуются `companies.read`, видимость контрагента и `purchase_order.write`. Выбор отгрузок через `GET /api/v1/trade-contracts/:id/eligible-shipments` дополнительно требует `shipment.read`.

Укажите `contractId` и необязательный массив `shipmentIds` при создании TRD. Для сохранённой сделки отправьте их вместе с точным `expectedUpdatedAt` через `PATCH /api/v1/trade-contracts/trades/:id/link`. Действие добавляет связи, повтор одинаковых связей сохраняет одну запись. После закрытия и аннулирования договора прежние связи доступны для чтения. Обратные списки `GET /api/v1/trade-contracts/:id/trades` и `GET /api/v1/trade-contracts/:id/shipments` требуют чтения компании и соответствующего реестра. В списках используйте `limit` до 200 и передавайте `nextOffset` как следующий `offset` до значения null.

Инструменты MCP: `list_eligible_trade_contracts`, `list_eligible_contract_shipments`, `create_direct_trade_record`, `link_direct_trade_contract`, `list_contract_documents`. [Порядок работы](WORKFLOWS.md#договор-прямой-сделки-и-связанные-отгрузки)

### Ответ поставщика с ценой от количества

Сотрудник записывает ответ для проверки через `POST /api/v1/supplier-inquiries/{id}/manual-responses` с заголовком `Idempotency-Key` или инструмент MCP `record_manual_supplier_response`. Команда требует прав записи Inbox, закупок и задач. Сетка в ответе доступна при наличии прав чтения себестоимости и условий поставщика.

В строке предложения указывают валюту, количество, срок и необязательную сетку `priceSchedule`. Пороги `fromQuantity` и цены `unitPrice` передаются десятичными строками. Порог включается в свою ступень. Способ `all_units` применяет достигнутую цену ко всему количеству, `graduated` — к целым единицам своей ступени. При USD 12,50 от одной и USD 11,00 от двадцати единиц 20 штук стоят соответственно USD 220,00 и USD 248,50. Если передана обычная цена, она должна совпадать с первой ступенью. Все обязательные сведения о канале и подтверждении источника перечислены в операции OpenAPI.
