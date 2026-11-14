# Почтовые подключения: эксплуатационный контракт

Этот документ описывает поддерживаемый почтовый контур Toplegen для одной организации в одной установке. Пользовательский процесс описан в `docs/WORKFLOWS.md`; здесь зафиксированы внешняя регистрация провайдеров, хранение секретов, ротация, отзыв доступа, backup/restore и приёмка.

## Граница ответственности

- Установка обслуживает одну организацию. Google и Microsoft OAuth applications, keyring коннекторов, restore generation и SMTP/IMAP allowlist принадлежат оператору установки, а не сотруднику и не tenant UI.
- Сотрудник выбирает только ownership (`personal` или `organization`), разрешённый capability и, для Microsoft organization mailbox, точный адрес ящика. Он не задаёт issuer, OAuth endpoints, client ID, client secret, callback или ключ шифрования.
- Личный ящик доступен только его владельцу. Корпоративный ящик требует независимых read/send/manage grants сотруднику или роли.
- Google и Microsoft 365 — основные провайдеры. Защищённый SMTP/IMAP остаётся свёрнутым резервным путём.

## Внешняя конфигурация

Общие обязательные значения:

```dotenv
APP_URL=https://delta.example.com
EMAIL_CREDENTIAL_CURRENT_KEY_ID=mail-key-1
EMAIL_CREDENTIAL_KEYS_JSON={"mail-key-1":"<canonical-base64-32-bytes>"}
EMAIL_CREDENTIAL_PREVIOUS_KEY_IDS_JSON=[]
EMAIL_RESTORE_GENERATION=1
EMAIL_RESTORE_GENERATION_FILE=/absolute/operator/state/email-restore-generation
EMAIL_SMTP_IMAP_ENABLED=true
EMAIL_SMTP_IMAP_PRIVATE_ALLOWLIST_JSON=[]
```

Провайдер включается только явным флагом и только с полным набором внешних credentials:

```dotenv
EMAIL_GOOGLE_ENABLED=true
GOOGLE_CLIENT_ID=<installation-owned-client-id>
GOOGLE_CLIENT_SECRET=<installation-owned-client-secret>

EMAIL_MICROSOFT_ENABLED=true
MICROSOFT_CLIENT_ID=<installation-owned-client-id>
MICROSOFT_CLIENT_SECRET=<installation-owned-client-secret>
MICROSOFT_TENANT_ID=<one-explicit-entra-tenant-uuid>
```

При `false` карточка провайдера остаётся видимой как недоступная и направляет к оператору. Частично заданный tuple, неверный tenant UUID, HTTP `APP_URL`, browser-supplied endpoint или callback override блокируют preflight.

## Регистрация Google

1. Создайте отдельный production OAuth client установки и включите Gmail API.
2. Зарегистрируйте ровно один redirect URI, выведенный из `APP_URL`:

   `https://<installation-origin>/api/email/oauth/callback/google`

3. Настройте consent screen и разрешите controlled non-human test mailbox. Для read/send требуется `gmail.send` и restricted `gmail.readonly`; send-only не запрашивает чтение.
4. Используйте фактический Workspace mailbox. Google Group и domain-wide delegation не являются поддерживаемой заменой mailbox authorization.
5. Сохраните client ID/secret только в deployment secret store и включите `EMAIL_GOOGLE_ENABLED=true` после проверки точного callback.

## Регистрация Microsoft Entra

1. Создайте отдельную single-tenant app registration установки.
2. Зарегистрируйте ровно один Web redirect URI:

   `https://<installation-origin>/api/email/oauth/callback/microsoft`

3. Укажите точный directory UUID в `MICROSOFT_TENANT_ID`. `common`, `organizations` и browser-selected tenant не поддерживаются.
4. Делегированные permissions зависят от ownership/capability. Personal использует `User.Read`, `Mail.Send` и mail read permission. Organization/shared mailbox дополнительно использует shared mailbox permissions; точный target mailbox хранится отдельно от authorizing employee.
5. Exchange `Send As`/`Send on Behalf` подтверждается controlled live smoke, а не побочным setup-запросом.

## Проверка конфигурации

```bash
node scripts/deployment/validate-config.mjs .env.production
docker compose --env-file .env.production -f docker-compose.self-hosted.yml config --quiet
```

Вывод содержит только enabled/configured и точные callback URL. Secret values, authorization code, state, PKCE verifier, tokens и SMTP passwords не печатаются. Обычный startup дополнительно сверяет внешний restore generation с каждой tenant/security/connector записью, проверяет alias bijection, отсутствие legacy plaintext/активных readers, доверенные key IDs и расшифровываемость каждого активного envelope. Любой blocker останавливает API до provider I/O.

В рабочем состоянии входящая Gmail-синхронизация сохраняет безопасный этап сбоя в `readHealthCode`: credential read, cursor/provider read, content safety, quarantine persistence или Inbox capture persistence; provider read дополнительно различает profile, message list, history, metadata, MIME manifest, body и attachment. Код не содержит provider payload, адрес, тему, тело, token или исходный текст ошибки. `401` и `invalid_grant` переводят connector в `REAUTH_REQUIRED`; rate limit и временная недоступность сохраняют общие provider-neutral коды и остаются повторяемыми.

Gmail history может вернуть `messageAdded` для письма, которое уже удалено до чтения metadata или между чтением metadata и MIME manifest. Только подтверждённый provider `404` для конкретного `messages.get` считается исчезнувшим объектом: адаптер не создаёт пустое письмо, пропускает этот ID и возвращает checkpoint после него, чтобы один удалённый объект не блокировал весь mailbox. Невалидная history-запись, несовпадающий message ID, malformed metadata/MIME, content-safety failure и любой другой provider error по-прежнему fail closed и не продвигают checkpoint.

`sourceRunId` входящего envelope может ссылаться только на UUID реально сохранённого `CaptureSourceRun`. Google snapshot/history и Microsoft delta cursor являются provider checkpoint, а не Capture source-run: адаптеры не подставляют их в `sourceRunId`. Если отдельный provider batch предварительно не зарегистрирован, Capture создаёт собственный event-run при materialization письма.

Превью Inbox ограничивается по Unicode code points, а не по UTF-16 code units. Это не позволяет разрезать emoji и другую supplementary-plane букву на границе превью и передать в Prisma невалидный lone surrogate.

Fingerprint входящего письма использует стабильный attachment descriptor (`providerPartPath`, ordinal, имя, MIME, размер), но не provider attachment access token: Gmail может менять этот token при каждом повторном чтении одного message ID. Для captures, материализованных старым fingerprint до сбоя сохранения Inbox, разрешена одноразовая reconciliation в `email/v2` только пока capture остаётся orphan: без primary entity, operational links, disposition, controlled task и escape. Любой уже связанный или завершённый capture по-прежнему fail-closed отклоняет несовпадающий request.

## Keyring коннекторов

Каждая connector credential хранится как versioned AES-256-GCM envelope. Associated data включает tenant, connector, provider, credential type и purpose; перенос ciphertext в другой контекст не проходит аутентификацию.

Поддерживаемая ротация:

1. Сгенерируйте новый случайный 32-byte ключ и новый key ID.
2. Поместите новый и старый ключи в canonical `EMAIL_CREDENTIAL_KEYS_JSON`; сделайте новый ID текущим, а старый явно укажите в `EMAIL_CREDENTIAL_PREVIOUS_KEY_IDS_JSON`.
3. Запустите config validation и разверните совместимый API image.
4. Перепакуйте активные envelopes без изменения provider credentials:

   ```bash
   node scripts/deployment/rotate-email-credential-key.mjs .env.production
   ```

5. Команда должна завершиться с `remaining=0` по предыдущим key IDs. Повторите preflight/startup.
6. Удалите старый ключ из JSON и верните previous IDs к фактически оставшемуся набору; снова проверьте конфигурацию и startup.

При компрометации ключа одной перепаковки недостаточно: локально заблокируйте коннекторы, отзовите grants/passwords у провайдера, уничтожьте escrow, затем выполните новую авторизацию.

## Ротация Google/Entra client secret

1. Создайте второй действующий secret у того же provider application, не отзывая старый.
2. Обновите deployment secret store новым значением и выполните redacted preflight.
3. Разверните конфигурацию и пройдите connect/reauthorize controlled test mailbox, receive, send и evidence lookup.
4. Проверьте ingress/application/audit/APM/support artifacts на отсутствие secret и authorization material.
5. Отзовите старый secret у провайдера и отдельно докажите, что он отклоняется. Не передавайте его в CLI output или evidence.
6. Повторите connect/receive/send новым secret и зафиксируйте только provider application ID, время и PASS/FAIL.

Google и Entra допускают перекрытие активных client secrets на стороне провайдера; продукт использует один текущий secret и не хранит provider client credentials в БД.

## Disconnect и отзыв доступа

Disconnect немедленно блокирует read/send, отзывает grants, сбрасывает leases/checkpoints и сохраняет mailbox identity, историю, attachments, delivery evidence, links и audit.

- Google refresh token временно перепаковывается в отдельный purpose-bound `revocation_escrow`. Bounded job делает не более трёх попыток через жёстко заданный Google revocation endpoint. Успех уничтожает escrow и переводит connector в `DISCONNECTED`; outage/expiry переводит в `MANUAL_ACTION_REQUIRED` и также уничтожает escrow.
- Microsoft delegated refresh token не считается отозванным через front-channel logout. Локальная credential custody уничтожается, connector переходит в `MANUAL_ACTION_REQUIRED`, а оператор/администратор отзывает application consent/session у Microsoft и подтверждает действие в UI.
- SMTP/IMAP отключается локально без OAuth job. При подозрении на компрометацию app password обязательно отзывается/меняется у почтового провайдера.
- Любой restore generation или connector/lifecycle generation drift делает старый job неспособным вернуть read/send права.

## Legacy cutover

Migration `20260719010000_email_security_cutover` является forward-only границей `EMAIL_SECURITY_V1`:

1. Проверяет владельцев, адреса и отсутствие alias collision.
2. Создаёт secret-free connector metadata и immutable aliases для каждого legacy Gmail/SMTP идентификатора.
3. Проверяет полную bijection до scrub.
4. Переводит staged connectors в `REAUTH_REQUIRED`, останавливает pollers, завершает незакрытые OAuth transactions и очищает PKCE.
5. Делает legacy secret columns nullable, удаляет usable values и устанавливает DB triggers, запрещающие их повторное появление.
6. API image помечается `io.toplegen.email-security-boundary=v1`; rollback на образ, способный читать legacy credentials, блокируется.

Исторические UUID/aliases сохраняются для evidence/link resolution, но runtime больше не читает `email_connections` или `smtp_imap_connections` для отправки/получения.

## Credential-free backup и authorized restore

Поддерживается только manifest format 3. `pg_dump` не содержит table data для:

- `email_connector_credentials`;
- `email_oauth_authorizations`;
- `email_connections`;
- `smtp_imap_connections`.

Raw `pg_restore`, VM/volume snapshot и старые format 1/2 artifacts не являются production recovery path. Authorized restore:

1. Требует новый database target и новый empty uploads volume.
2. Проверяет checksums, полный row-count fingerprint и точный credential exclusion policy.
3. Сверяет внешний generation file, который не входит в DB/backup.
4. Увеличивает generation, очищает credential/PKCE custody, сбрасывает checkpoints и переводит каждый connector в `REAUTH_REQUIRED` до обычного startup.
5. Атомарно записывает новый generation во внешний файл и env.

Команды и destructive confirmations описаны в `docs/DEPLOYMENT_SELF_HOSTED.ru.md`. Перед U25/U13 каждый managed backup, host/VM snapshot, offsite copy и operator archive должен быть записан и закрыт в `docs/U25_EMAIL_CUTOVER_CLOSURE.ru.md`.

## Автоматизированная приёмка

Deterministic tests должны покрывать Google/Microsoft consent success/denial, replay, token refresh rotation, revoked grant, shared mailbox denial, rate limit, outage, invalid cursor, send/receive/evidence, disconnect/revocation и retry exhaustion. Browser tests отдельно проверяют disabled provider, безопасный возврат/повтор, pending authorization, ownership, grants и disconnect lifecycle.

Controlled live smoke выполняется только на неперсональных тестовых Google и Microsoft mailboxes и production registrations. Он включает connect, inbound receive, outbound send, evidence lookup, revoke/reauthorize и disconnect. Сотрудники Northwind Supply подключаются только после этого, в финальном U12.
