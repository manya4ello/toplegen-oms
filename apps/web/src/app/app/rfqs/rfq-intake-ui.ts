import type { Locale } from "@/lib/i18n";

export interface RfqIntakeIssueLike {
  field: string;
  code?: string;
  message?: string;
}

export interface DraftOwner {
  tenantId: string;
  userId: string;
}

export interface StoredDraftEnvelope<T> {
  owner: DraftOwner;
  expiresAt: number;
  value: T;
}

export const RFQ_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function rfqDraftStorageKey(
  owner: DraftOwner,
  mode: "phone" | "email",
  sourceId: string,
): string {
  return `toplegen:rfq-intake:draft:v2:${encodeURIComponent(owner.tenantId)}:${encodeURIComponent(owner.userId)}:${mode}:${encodeURIComponent(sourceId)}`;
}

export function ownedDraftEnvelope<T>(
  owner: DraftOwner,
  value: T,
  now = Date.now(),
): StoredDraftEnvelope<T> {
  return { owner, expiresAt: now + RFQ_DRAFT_TTL_MS, value };
}

export function readOwnedDraft<T>(
  raw: string | null,
  owner: DraftOwner,
  now = Date.now(),
): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredDraftEnvelope<T>>;
    if (
      parsed.owner?.tenantId !== owner.tenantId ||
      parsed.owner?.userId !== owner.userId ||
      typeof parsed.expiresAt !== "number" ||
      parsed.expiresAt <= now ||
      !("value" in parsed)
    ) {
      return null;
    }
    return parsed.value ?? null;
  } catch {
    return null;
  }
}

export interface DraftStorageReader {
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

export function readOwnedDraftFromStorage<T>(
  storage: DraftStorageReader,
  key: string,
  owner: DraftOwner,
  now = Date.now(),
): T | null {
  const raw = storage.getItem(key);
  const value = readOwnedDraft<T>(raw, owner, now);
  if (raw !== null && value === null) storage.removeItem(key);
  return value;
}

export function draftPersistenceMarker(
  storageKey: string,
  value: unknown,
): string {
  return `${storageKey}:${JSON.stringify(value)}`;
}

export function isDraftPersistenceReady(
  currentMarker: string | null,
  savedMarker: string | null,
  saveFailed: boolean,
): boolean {
  return Boolean(currentMarker && currentMarker === savedMarker && !saveFailed);
}

export interface RfqIntakeCopy {
  newRfq: string;
  reviewCreate: string;
  dialogLabel: string;
  formLabel: string;
  phoneIntake: string;
  emailReview: string;
  heading: string;
  subtitle: string;
  close: string;
  source: string;
  phone: string;
  email: string;
  offline: string;
  sourceNote: string;
  sourcePlaceholder: string;
  company: string;
  contact: string;
  loadingCompanies: string;
  searchCompanies: string;
  loadingContacts: string;
  searchContacts: string;
  selectCompanyFirst: string;
  requestedLines: string;
  requestedLinesHint: string;
  addLine: string;
  lineLabel: (line: number) => string;
  productRequest: string;
  quantity: string;
  unit: string;
  remove: string;
  owner: string;
  loadingUsers: string;
  searchUsers: string;
  responsibleRole: string;
  selectRole: string;
  nextAction: string;
  dueDate: string;
  incotermCode: string;
  incotermPlace: string;
  incotermUnspecified: string;
  waitingFor: string;
  notWaiting: string;
  customer: string;
  supplier: string;
  internal: string;
  system: string;
  other: string;
  waitingReason: string;
  attachments: string;
  attachmentsHint: string;
  pending: string;
  reselectAttachments: string;
  clarificationRequired: string;
  retrySafeTitle: string;
  retrySafeBody: string;
  createdRetry: (id: string) => string;
  discard: string;
  discardConfirm: string;
  createControlled: string;
  confirmCreate: string;
  finishing: string;
  retry: string;
  savingDraft: string;
  draftSaveFailed: string;
  retrySave: string;
  identityLoadFailed: string;
  referenceLoadFailed: string;
  contactsLoadFailed: string;
  previewLoadFailed: string;
  submissionFailed: string;
  responseMissing: string;
  createdIdMissing: string;
  attachmentUploadFailed: string;
  attachmentForbidden: string;
  attachmentRfqPermissionMissing: string;
  clearSelection: string;
  loading: string;
  noResults: string;
  typeToSearch: string;
  moreResults: (count: number) => string;
  validationRequired: (field: string) => string;
  validationInvalid: (field: string) => string;
  validationUnavailable: (field: string) => string;
  validationPositive: (field: string) => string;
  validationRole: string;
  validationWaiting: string;
  validationIncotermPair: string;
  validationSource: string;
  validationGeneric: (field: string) => string;
  roles: Record<string, string>;
}

export const RFQ_INTAKE_COPY: Record<Locale, RfqIntakeCopy> = {
  ru: {
    newRfq: "Новый RFQ",
    reviewCreate: "Проверить и создать RFQ",
    dialogLabel: "Приём RFQ",
    formLabel: "Форма приёма RFQ",
    phoneIntake: "Запрос по телефону",
    emailReview: "Проверка письма",
    heading: "Зафиксируйте запрос как контролируемую работу по RFQ",
    subtitle:
      "Уточните источник, клиента, позиции и ответственность до создания операционной записи.",
    close: "Закрыть",
    source: "Источник",
    phone: "Телефон",
    email: "Email",
    offline: "Лично / офлайн",
    sourceNote: "Примечание к источнику",
    sourcePlaceholder:
      "Что запросил клиент: контекст звонка или письма без пересказа",
    company: "Компания",
    contact: "Контакт",
    loadingCompanies: "Загружаем компании…",
    searchCompanies: "Найти компанию…",
    loadingContacts: "Загружаем контакты…",
    searchContacts: "Найти контакт…",
    selectCompanyFirst: "Сначала выберите компанию",
    requestedLines: "Позиции запроса",
    requestedLinesHint:
      "Сохраните формулировку клиента; выбирайте товар каталога только при точном совпадении.",
    addLine: "Добавить позицию",
    lineLabel: (line) => `Позиция RFQ ${line}`,
    productRequest: "Товар или запрос",
    quantity: "Количество",
    unit: "Единица",
    remove: "Удалить",
    owner: "Ответственный",
    loadingUsers: "Загружаем сотрудников…",
    searchUsers: "Найти сотрудника…",
    responsibleRole: "Ответственная роль",
    selectRole: "Выберите роль…",
    nextAction: "Следующее действие",
    dueDate: "Срок",
    incotermCode: "Условие Incoterms® 2020",
    incotermPlace: "Указанное место / порт",
    incotermUnspecified: "Не выбрано",
    waitingFor: "Кого или что ждём",
    notWaiting: "Не ждём",
    customer: "Клиента",
    supplier: "Поставщика",
    internal: "Коллег",
    system: "Систему",
    other: "Другое",
    waitingReason: "Причина ожидания",
    attachments: "Вложения",
    attachmentsHint: "PDF, изображения и офисные документы, до 25 МБ каждый.",
    pending: "Ожидают загрузки",
    reselectAttachments:
      "После перезагрузки браузер не может восстановить выбранные файлы. Выберите их снова для повтора загрузки; сохранённый RFQ останется тем же.",
    clarificationRequired: "Нужно уточнение",
    retrySafeTitle: "Безопасный повтор",
    retrySafeBody:
      "Черновик и идентификатор отправки хранятся в этом браузере до завершения RFQ и вложений.",
    createdRetry: (id) =>
      `RFQ создан: ${id}. Повтор вложений не создаст второй RFQ.`,
    discard: "Удалить черновик",
    discardConfirm:
      "Удалить заполненный черновик RFQ? Восстановить его будет нельзя.",
    createControlled: "Создать контролируемый RFQ",
    confirmCreate: "Подтвердить и создать RFQ",
    finishing: "Завершаем…",
    retry: "Повторить",
    savingDraft: "Сохраняем защищённый черновик…",
    draftSaveFailed:
      "Не удалось сохранить защищённый черновик. Создание RFQ заблокировано до успешного сохранения.",
    retrySave: "Повторить сохранение",
    identityLoadFailed:
      "Не удалось определить пользователя для безопасного черновика.",
    referenceLoadFailed:
      "Не удалось загрузить компании или сотрудников.",
    contactsLoadFailed: "Не удалось загрузить контакты выбранной компании.",
    previewLoadFailed: "Не удалось подготовить письмо к проверке.",
    submissionFailed: "Не удалось завершить приём RFQ",
    responseMissing: "Ответ сервера не получен.",
    createdIdMissing: "RFQ создан, но сервер не вернул его идентификатор.",
    attachmentUploadFailed: "Не удалось загрузить вложение",
    attachmentForbidden:
      "Сервер запретил загрузку. Проверьте доступ к RFQ или попросите администратора проверить роль.",
    attachmentRfqPermissionMissing:
      "Для добавления файла нужна роль с правом rfq.write. Попросите администратора проверить ваши права и повторите загрузку.",
    clearSelection: "Очистить выбор",
    loading: "Загрузка…",
    noResults: "Ничего не найдено",
    typeToSearch: "Начните вводить для поиска",
    moreResults: (count) => `Ещё результатов: ${count}`,
    validationRequired: (field) => `Заполните поле «${field}».`,
    validationInvalid: (field) => `Проверьте значение поля «${field}».`,
    validationUnavailable: (field) =>
      `Значение поля «${field}» недоступно в этой организации.`,
    validationPositive: (field) =>
      `Поле «${field}» должно содержать положительное число.`,
    validationRole: "Выбранная роль должна быть назначена ответственному.",
    validationWaiting:
      "Для ожидания укажите причину либо тип и название ожидаемой стороны.",
    validationIncotermPair:
      "Выберите правило Incoterms® 2020 и укажите место или порт.",
    validationSource:
      "Сначала свяжите и возьмите под контроль исходное сообщение.",
    validationGeneric: (field) => `Уточните поле «${field}».`,
    roles: {
      sales_manager: "Менеджер по продажам",
      commercial_director: "Коммерческий директор",
      director: "Директор",
      system_admin: "Системный администратор",
    },
  },
  en: {
    newRfq: "New RFQ",
    reviewCreate: "Review and create RFQ",
    dialogLabel: "RFQ intake",
    formLabel: "RFQ intake form",
    phoneIntake: "Phone intake",
    emailReview: "Email review",
    heading: "Capture the request once, as controlled RFQ work",
    subtitle:
      "Resolve the source, customer, lines and ownership before creating the operational record.",
    close: "Close",
    source: "Source",
    phone: "Phone",
    email: "Email",
    offline: "In person / offline",
    sourceNote: "Source note",
    sourcePlaceholder:
      "What the customer asked: retain the call or email context verbatim",
    company: "Company",
    contact: "Contact",
    loadingCompanies: "Loading companies…",
    searchCompanies: "Search companies…",
    loadingContacts: "Loading contacts…",
    searchContacts: "Search contacts…",
    selectCompanyFirst: "Select company first",
    requestedLines: "Requested lines",
    requestedLinesHint:
      "Use the customer wording; select a catalog match only when it is exact.",
    addLine: "Add line",
    lineLabel: (line) => `RFQ line ${line}`,
    productRequest: "Product or request",
    quantity: "Quantity",
    unit: "Unit",
    remove: "Remove",
    owner: "Owner",
    loadingUsers: "Loading users…",
    searchUsers: "Search users…",
    responsibleRole: "Responsible role",
    selectRole: "Select role…",
    nextAction: "Next action",
    dueDate: "Due date",
    incotermCode: "Incoterms® 2020 rule",
    incotermPlace: "Named place / port",
    incotermUnspecified: "Not specified",
    waitingFor: "Waiting for",
    notWaiting: "Not waiting",
    customer: "Customer",
    supplier: "Supplier",
    internal: "Internal",
    system: "System",
    other: "Other",
    waitingReason: "Waiting reason",
    attachments: "Attachments",
    attachmentsHint: "PDF, images and office documents, up to 25 MB each.",
    pending: "Pending",
    reselectAttachments:
      "The browser cannot restore selected files after reload. Select them again to retry the upload; the saved RFQ will remain the same.",
    clarificationRequired: "Clarification required",
    retrySafeTitle: "Retry-safe intake",
    retrySafeBody:
      "This draft and submission identity stay in this browser until the RFQ and attachments finish.",
    createdRetry: (id) =>
      `RFQ created: ${id}. Retrying attachments will not create another RFQ.`,
    discard: "Discard draft",
    discardConfirm: "Discard this filled RFQ draft? It cannot be restored.",
    createControlled: "Create controlled RFQ",
    confirmCreate: "Confirm and create RFQ",
    finishing: "Finishing…",
    retry: "Retry",
    savingDraft: "Saving the protected draft…",
    draftSaveFailed:
      "The protected draft could not be saved. RFQ creation is blocked until saving succeeds.",
    retrySave: "Retry saving",
    identityLoadFailed: "Could not identify the user for safe draft storage.",
    referenceLoadFailed: "Could not load companies or users.",
    contactsLoadFailed: "Could not load contacts for the selected company.",
    previewLoadFailed: "Could not prepare the email for review.",
    submissionFailed: "RFQ intake could not finish",
    responseMissing: "The server response was not received.",
    createdIdMissing: "The RFQ was created but its id was not returned.",
    attachmentUploadFailed: "Attachment upload failed",
    attachmentForbidden:
      "The server denied the upload. Check access to this RFQ or ask an administrator to review your role.",
    attachmentRfqPermissionMissing:
      "Adding a file requires the rfq.write permission. Ask an administrator to review your access, then retry the upload.",
    clearSelection: "Clear selection",
    loading: "Loading…",
    noResults: "No results",
    typeToSearch: "Type to search",
    moreResults: (count) => `${count} more results`,
    validationRequired: (field) => `Complete “${field}”.`,
    validationInvalid: (field) => `Check the value of “${field}”.`,
    validationUnavailable: (field) =>
      `“${field}” is not available in this organization.`,
    validationPositive: (field) => `“${field}” must be a positive number.`,
    validationRole:
      "The responsible role must be assigned to the selected owner.",
    validationWaiting:
      "Waiting work needs a reason or both a party type and name.",
    validationIncotermPair:
      "Select an Incoterms® 2020 rule and provide its named place or port.",
    validationSource:
      "Link and control the source message before creating the RFQ.",
    validationGeneric: (field) => `Clarify “${field}”.`,
    roles: {
      sales_manager: "Sales manager",
      commercial_director: "Commercial director",
      director: "Director",
      system_admin: "System administrator",
    },
  },
  he: {
    newRfq: "RFQ חדש",
    reviewCreate: "בדוק וצור RFQ",
    dialogLabel: "קליטת RFQ",
    formLabel: "טופס קליטת RFQ",
    phoneIntake: "קליטה טלפונית",
    emailReview: "בדיקת דוא״ל",
    heading: "תיעוד הבקשה פעם אחת כעבודת RFQ מבוקרת",
    subtitle:
      "יש לאמת את המקור, הלקוח, השורות והאחריות לפני יצירת הרשומה התפעולית.",
    close: "סגור",
    source: "מקור",
    phone: "טלפון",
    email: "דוא״ל",
    offline: "אישי / לא מקוון",
    sourceNote: "הערת מקור",
    sourcePlaceholder: "מה הלקוח ביקש: שמרו את הקשר השיחה או הדוא״ל כלשונו",
    company: "חברה",
    contact: "איש קשר",
    loadingCompanies: "טוען חברות…",
    searchCompanies: "חיפוש חברות…",
    loadingContacts: "טוען אנשי קשר…",
    searchContacts: "חיפוש אנשי קשר…",
    selectCompanyFirst: "בחרו תחילה חברה",
    requestedLines: "שורות הבקשה",
    requestedLinesHint:
      "השתמשו בניסוח הלקוח; בחרו התאמה לקטלוג רק כאשר היא מדויקת.",
    addLine: "הוסף שורה",
    lineLabel: (line) => `שורת RFQ ${line}`,
    productRequest: "מוצר או בקשה",
    quantity: "כמות",
    unit: "יחידה",
    remove: "הסר",
    owner: "אחראי",
    loadingUsers: "טוען עובדים…",
    searchUsers: "חיפוש עובדים…",
    responsibleRole: "תפקיד אחראי",
    selectRole: "בחרו תפקיד…",
    nextAction: "הפעולה הבאה",
    dueDate: "מועד",
    incotermCode: "כלל Incoterms® 2020",
    incotermPlace: "מקום / נמל מוגדר",
    incotermUnspecified: "לא צוין",
    waitingFor: "ממתינים ל־",
    notWaiting: "לא ממתינים",
    customer: "לקוח",
    supplier: "ספק",
    internal: "גורם פנימי",
    system: "מערכת",
    other: "אחר",
    waitingReason: "סיבת ההמתנה",
    attachments: "קבצים מצורפים",
    attachmentsHint: "PDF, תמונות ומסמכי Office, עד 25 MB לקובץ.",
    pending: "ממתינים להעלאה",
    reselectAttachments:
      "הדפדפן אינו יכול לשחזר קבצים שנבחרו לאחר טעינה מחדש. בחרו אותם שוב כדי לנסות את ההעלאה; ה־RFQ שכבר נשמר יישאר ללא שינוי.",
    clarificationRequired: "נדרש בירור",
    retrySafeTitle: "קליטה בטוחה לניסיון חוזר",
    retrySafeBody: "הטיוטה וזהות השליחה נשמרות בדפדפן עד להשלמת ה־RFQ והקבצים.",
    createdRetry: (id) =>
      `ה־RFQ נוצר: ${id}. ניסיון חוזר להעלאת הקבצים לא ייצור RFQ נוסף.`,
    discard: "מחק טיוטה",
    discardConfirm: "למחוק את טיוטת ה־RFQ המלאה? לא ניתן יהיה לשחזר אותה.",
    createControlled: "צור RFQ מבוקר",
    confirmCreate: "אשר וצור RFQ",
    finishing: "מסיים…",
    retry: "נסה שוב",
    savingDraft: "שומר טיוטה מוגנת…",
    draftSaveFailed:
      "לא ניתן לשמור את הטיוטה המוגנת. יצירת ה־RFQ חסומה עד שהשמירה תצליח.",
    retrySave: "נסה לשמור שוב",
    identityLoadFailed: "לא ניתן לזהות את המשתמש לצורך שמירה בטוחה של הטיוטה.",
    referenceLoadFailed: "לא ניתן לטעון חברות או עובדים.",
    contactsLoadFailed: "לא ניתן לטעון אנשי קשר עבור החברה שנבחרה.",
    previewLoadFailed: "לא ניתן להכין את הדוא״ל לבדיקה.",
    submissionFailed: "לא ניתן להשלים את קליטת ה־RFQ",
    responseMissing: "תגובת השרת לא התקבלה.",
    createdIdMissing: "ה־RFQ נוצר אך השרת לא החזיר את המזהה שלו.",
    attachmentUploadFailed: "העלאת הקובץ נכשלה",
    attachmentForbidden:
      "השרת דחה את ההעלאה. בדקו את הגישה ל־RFQ או בקשו ממנהל לבדוק את התפקיד שלכם.",
    attachmentRfqPermissionMissing:
      "להוספת קובץ נדרשת הרשאת rfq.write. בקשו ממנהל לבדוק את ההרשאות שלכם ואז נסו להעלות שוב.",
    clearSelection: "נקה בחירה",
    loading: "טוען…",
    noResults: "לא נמצאו תוצאות",
    typeToSearch: "הקלידו כדי לחפש",
    moreResults: (count) => `${count} תוצאות נוספות`,
    validationRequired: (field) => `יש למלא את השדה „${field}”.`,
    validationInvalid: (field) => `יש לבדוק את הערך בשדה „${field}”.`,
    validationUnavailable: (field) => `השדה „${field}” אינו זמין בארגון זה.`,
    validationPositive: (field) => `השדה „${field}” חייב להיות מספר חיובי.`,
    validationRole: "התפקיד האחראי חייב להיות משויך לאחראי שנבחר.",
    validationWaiting: "עבודה בהמתנה דורשת סיבה או סוג ושם של הצד שממתינים לו.",
    validationIncotermPair:
      "יש לבחור כלל Incoterms® 2020 ולציין את המקום או הנמל המוגדר.",
    validationSource: "יש לקשר ולבקר את הודעת המקור לפני יצירת ה־RFQ.",
    validationGeneric: (field) => `יש לברר את השדה „${field}”.`,
    roles: {
      sales_manager: "מנהל מכירות",
      commercial_director: "מנהל מסחרי",
      director: "מנהל",
      system_admin: "מנהל מערכת",
    },
  },
};

export function rfqAttachmentUploadFailure(
  status: number,
  body: unknown,
  copy: RfqIntakeCopy,
): string {
  const payload =
    body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const message = typeof payload.message === "string" ? payload.message : "";
  const missingPermissions = Array.isArray(payload.missingPermissions)
    ? payload.missingPermissions.filter(
        (permission): permission is string => typeof permission === "string",
      )
    : [];
  const missingFromMessage = message.match(/^Missing permission:\s*(.+)$/i);
  const deniedPermissions = missingFromMessage
    ? missingFromMessage[1]!.split(",").map((permission) => permission.trim())
    : [];
  const rfqWriteMissing =
    missingPermissions.includes("rfq.write") ||
    deniedPermissions.includes("rfq.write");

  if (status === 403) {
    return rfqWriteMissing
      ? copy.attachmentRfqPermissionMissing
      : copy.attachmentForbidden;
  }

  return `${copy.attachmentUploadFailed} (${status})`;
}

export function intakeFieldLabel(copy: RfqIntakeCopy, field: string): string {
  if (field === "source" || field === "sourceNotes") return copy.sourceNote;
  if (field === "requesterCompanyId" || field === "company")
    return copy.company;
  if (field === "requesterContactId" || field === "contact")
    return copy.contact;
  if (field === "responsibleUserId" || field === "owner") return copy.owner;
  if (field === "responsibleRoleCode" || field === "role")
    return copy.responsibleRole;
  if (field === "nextAction") return copy.nextAction;
  if (field === "targetResponseAt") return copy.dueDate;
  if (field === "incotermCode") return copy.incotermCode;
  if (field === "incotermPlace") return copy.incotermPlace;
  if (field === "waitingReason") return copy.waitingReason;
  if (field === "attachments") return copy.attachments;
  const line = field.match(
    /lines(?:\.|\[)(\d+)(?:\]|\.)(requestedText|productId|product|quantity|uom|requestedDueDate|targetPrice)/,
  );
  if (line) {
    const part = line[2];
    const label =
      part === "quantity"
        ? copy.quantity
        : part === "uom"
          ? copy.unit
          : part === "requestedDueDate"
            ? copy.dueDate
            : copy.productRequest;
    return `${copy.lineLabel(Number(line[1]) + 1)}: ${label}`;
  }
  return copy.formLabel;
}

export function localizeIntakeIssue(
  copy: RfqIntakeCopy,
  issue: RfqIntakeIssueLike,
): string {
  const field = intakeFieldLabel(copy, issue.field);
  switch (issue.code) {
    case "REQUIRED":
      return copy.validationRequired(field);
    case "INVALID_UUID":
    case "INVALID_DATE":
    case "INCOTERM_CODE_INVALID":
    case "INCOTERM_PLACE_TOO_LONG":
      return copy.validationInvalid(field);
    case "NOT_FOUND_OR_FOREIGN_TENANT":
      return copy.validationUnavailable(field);
    case "POSITIVE_FINITE_REQUIRED":
    case "NON_NEGATIVE_NUMBER_REQUIRED":
      return copy.validationPositive(field);
    case "ROLE_NOT_ASSIGNED":
      return copy.validationRole;
    case "WAITING_CONTEXT_INCOMPLETE":
      return copy.validationWaiting;
    case "INCOTERM_PAIR_REQUIRED":
      return copy.validationIncotermPair;
    case "SOURCE_NOT_CONTROLLED":
    case "CAPTURE_UNAVAILABLE":
      return copy.validationSource;
    default:
      return copy.validationGeneric(field);
  }
}

export function roleLabel(copy: RfqIntakeCopy, role: string): string {
  return copy.roles[role] ?? role.replaceAll("_", " ");
}
