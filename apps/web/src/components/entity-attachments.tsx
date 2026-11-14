"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/components/providers";
import { ConfirmDialog } from "@/components/confirm-dialog";
import type { Locale } from "@/lib/i18n";
import {
  EntityAttachmentUploadError,
  uploadEntityAttachment,
} from "./entity-attachments-upload";

export type AttachmentEntityType =
  | "rfq"
  | "quotation"
  | "sales_order"
  | "purchase_order"
  | "direct_trade_record"
  | "shipment"
  | "claim"
  | "return"
  | "company"
  | "product"
  | "activity"
  | "contract";

interface AttachmentRecord {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  category: string;
  notes: string | null;
  uploadedBy: string;
  uploadedAt: string;
}

interface Props {
  entityType: AttachmentEntityType;
  entityId: string;
  /** UI label (e.g. RFQ-2026-0042). Stored alongside, useful for cross-entity lists. */
  entityLabel?: string;
  /** Context-specific copy for high-value evidence panels. */
  title?: string;
  description?: string;
  emptyText?: string;
  uploadLabel?: string;
  defaultCategory?: string;
  defaultNotes?: string;
  /** Hide controls when the user has read-only access to the parent entity. */
  readOnly?: boolean;
  /**
   * Re-render the surrounding server page after an upload or a delete, so a
   * count it shows outside this panel (a tab badge) does not go stale.
   */
  refreshOnChange?: boolean;
  className?: string;
}

const MAX_SIZE_MB = 25;

// BUG-164: this shared panel was hardcoded Russian (ru-RU dates, native confirm),
// so en/he users saw Russian chrome. Localise all strings + the date + the
// delete confirmation.
const DATE_LOCALE: Record<Locale, string> = {
  en: "en-GB",
  ru: "ru-RU",
  he: "he-IL",
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function EntityAttachments({
  entityType,
  entityId,
  entityLabel,
  title,
  description,
  emptyText,
  uploadLabel,
  defaultCategory,
  defaultNotes,
  readOnly,
  refreshOnChange,
  className,
}: Props) {
  const { locale } = useLocale();
  const router = useRouter();
  const [items, setItems] = useState<AttachmentRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{
    id: string;
    fileName: string;
  } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadInFlightRef = useRef(false);

  const L = {
    title: { en: "Attachments", ru: "Вложения", he: "קבצים מצורפים" }[locale],
    upload: { en: "+ Upload", ru: "+ Загрузить", he: "+ העלאה" }[locale],
    uploading: { en: "Uploading…", ru: "Загрузка…", he: "מעלה…" }[locale],
    dropZone: {
      en: `Drop files here (up to ${MAX_SIZE_MB} MB) — PDF, images, documents`,
      ru: `Перетащите сюда файлы (до ${MAX_SIZE_MB} MB) — PDF, изображения, документы`,
      he: `גררו קבצים לכאן (עד ${MAX_SIZE_MB} MB) — PDF, תמונות, מסמכים`,
    }[locale],
    loading: { en: "Loading…", ru: "Загрузка…", he: "טוען…" }[locale],
    empty: { en: "No files yet", ru: "Файлов пока нет", he: "אין קבצים עדיין" }[
      locale
    ],
    download: { en: "download", ru: "скачать", he: "הורדה" }[locale],
    deleteAction: { en: "Delete", ru: "Удалить", he: "מחיקה" }[locale],
    cancel: { en: "Cancel", ru: "Отмена", he: "ביטול" }[locale],
    loadNetErr: {
      en: "Network error loading attachments",
      ru: "Сетевая ошибка при загрузке вложений",
      he: "שגיאת רשת בטעינת הקבצים",
    }[locale],
    deleteFailed: {
      en: "Failed to delete the file",
      ru: "Не удалось удалить файл",
      he: "מחיקת הקובץ נכשלה",
    }[locale],
    deleteNetErr: {
      en: "Network error while deleting",
      ru: "Сетевая ошибка при удалении",
      he: "שגיאת רשת במחיקה",
    }[locale],
    loadFailed: (status: number) =>
      ({
        en: `Failed to load (${status})`,
        ru: `Не удалось загрузить (${status})`,
        he: `הטעינה נכשלה (${status})`,
      })[locale],
    tooBig: (name: string) =>
      ({
        en: `"${name}" exceeds ${MAX_SIZE_MB} MB`,
        ru: `«${name}» больше ${MAX_SIZE_MB} MB`,
        he: `«${name}» גדול מ-${MAX_SIZE_MB} MB`,
      })[locale],
    uploadFailed: (name: string) =>
      ({
        en: `Failed to upload "${name}"`,
        ru: `Не удалось загрузить «${name}»`,
        he: `העלאת «${name}» נכשלה`,
      })[locale],
    uploadNetErr: (name: string) =>
      ({
        en: `Network error uploading "${name}"`,
        ru: `Сетевая ошибка при загрузке «${name}»`,
        he: `שגיאת רשת בהעלאת «${name}»`,
      })[locale],
    uploadCheckFailed: (name: string) =>
      ({
        en: `Could not confirm whether "${name}" uploaded. Select the same file again to retry safely.`,
        ru: `Не удалось проверить, загрузился ли файл «${name}». Выберите тот же файл ещё раз для безопасного повтора.`,
        he: `לא ניתן לאמת אם הקובץ «${name}» הועלה. בחרו שוב באותו קובץ כדי לנסות בבטחה.`,
      })[locale],
    uploadRecoveryUnavailable: {
      en: "This browser cannot save a safe upload retry key. Check its storage settings and try again.",
      ru: "Браузер не может сохранить ключ безопасного повтора. Проверьте настройки хранения данных и повторите загрузку.",
      he: "הדפדפן לא יכול לשמור מפתח לניסיון העלאה בטוח. בדקו את הגדרות האחסון ונסו שוב.",
    }[locale],
    confirmTitle: (name: string) =>
      ({
        en: `Delete "${name}"?`,
        ru: `Удалить «${name}»?`,
        he: `למחוק את «${name}»?`,
      })[locale],
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/proxy/attachments/entity/${entityType}/${entityId}`,
        { credentials: "include" },
      );
      if (!res.ok) {
        setError(L.loadFailed(res.status));
        return;
      }
      const data = (await res.json()) as { items?: AttachmentRecord[] };
      setItems(data.items ?? []);
    } catch {
      setError(L.loadNetErr);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entityType, entityId, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = useCallback(
    async (files: FileList | File[]) => {
      const fileArr = Array.from(files);
      if (fileArr.length === 0) return;
      if (uploadInFlightRef.current) return;
      uploadInFlightRef.current = true;
      setError(null);
      setUploading(true);
      let added = 0;
      try {
        for (const file of fileArr) {
          if (file.size > MAX_SIZE_MB * 1024 * 1024) {
            setError(L.tooBig(file.name));
            break;
          }

          try {
            await uploadEntityAttachment({
              file,
              entityType,
              entityId,
              entityLabel,
              category: defaultCategory,
              notes: defaultNotes,
            });
            added++;
          } catch (uploadError) {
            if (uploadError instanceof EntityAttachmentUploadError) {
              if (uploadError.stage === "prepare") {
                setError(L.uploadRecoveryUnavailable);
              } else if (uploadError.stage === "lookup") {
                setError(L.uploadCheckFailed(file.name));
              } else if (uploadError.status !== undefined) {
                setError(uploadError.message || L.uploadFailed(file.name));
              } else {
                setError(L.uploadNetErr(file.name));
              }
            } else {
              setError(L.uploadNetErr(file.name));
            }
            break;
          }
        }
      } finally {
        uploadInFlightRef.current = false;
        setUploading(false);
      }
      if (added > 0) {
        await load();
        if (refreshOnChange) router.refresh();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      defaultCategory,
      defaultNotes,
      entityType,
      entityId,
      entityLabel,
      load,
      locale,
      refreshOnChange,
      router,
    ],
  );

  const doDelete = useCallback(
    async (id: string) => {
      setError(null);
      try {
        const res = await fetch(`/api/proxy/attachments/${id}`, {
          method: "DELETE",
          credentials: "include",
        });
        if (!res.ok) {
          setError(L.deleteFailed);
          return;
        }
        setItems((prev) => prev.filter((a) => a.id !== id));
        if (refreshOnChange) router.refresh();
      } catch {
        setError(L.deleteNetErr);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, refreshOnChange, router],
  );

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      if (e.dataTransfer.files.length > 0) void upload(e.dataTransfer.files);
    },
    [upload],
  );

  return (
    <div
      className={`rounded-lg border border-border-1 bg-surface p-4 ${className ?? ""}`}
    >
      <div className="mb-3 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-text-1">
            {title ?? L.title}
            {items.length > 0 ? ` (${items.length})` : ""}
          </h3>
          {description ? (
            <p className="mt-1 text-xs leading-5 text-text-2">{description}</p>
          ) : null}
        </div>
        {!readOnly && (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="shrink-0 rounded-input border border-border-2 bg-surface px-3 py-1.5 text-xs font-medium text-text-1 transition hover:border-accent-border hover:bg-hover disabled:opacity-50"
          >
            {uploading ? L.uploading : (uploadLabel ?? L.upload)}
          </button>
        )}
      </div>

      {!readOnly && (
        <>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void upload(e.target.files);
                e.target.value = "";
              }
            }}
          />
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            className={`mb-3 rounded-lg border-2 border-dashed px-4 py-3 text-center text-xs transition ${
              dragOver
                ? "border-accent-border bg-accent-tint text-accent"
                : "border-border-1 text-text-3"
            }`}
          >
            {L.dropZone}
          </div>
        </>
      )}

      {error && (
        <div className="mb-3 rounded-lg border border-tone-critical-bd bg-tone-critical-bg px-3 py-2 text-xs text-tone-critical-fg">
          {error}
        </div>
      )}

      {loading && items.length === 0 ? (
        <p className="py-3 text-center text-xs text-text-3">{L.loading}</p>
      ) : items.length === 0 ? (
        <p className="py-3 text-center text-xs text-text-3">
          {emptyText ?? L.empty}
        </p>
      ) : (
        <ul className="grid gap-1.5">
          {items.map((a) => (
            <li
              key={a.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-border-1 bg-surface-2 px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <a
                  href={`/api/proxy/attachments/${a.id}/download`}
                  className="block truncate text-sm font-medium text-text-1 hover:text-accent"
                  title={`${a.fileName} — ${L.download}`}
                >
                  {a.fileName}
                </a>
                <p className="text-[11px] text-text-3">
                  {/* Each part is isolated: on a right-to-left page an
                      unisolated "1.9 MB" was split and read as "MB ... 1.9". */}
                  <bdi>{formatSize(a.fileSize)}</bdi> &middot;{" "}
                  <bdi>{a.uploadedBy}</bdi> &middot;{" "}
                  <bdi>
                    {new Date(a.uploadedAt).toLocaleDateString(
                      DATE_LOCALE[locale],
                    )}
                  </bdi>
                </p>
              </div>
              {!readOnly && (
                <button
                  type="button"
                  onClick={() =>
                    setPendingDelete({ id: a.id, fileName: a.fileName })
                  }
                  className="shrink-0 rounded-full p-1 text-text-3 transition hover:bg-tone-critical-bg hover:text-tone-critical-fg"
                  title={L.deleteAction}
                  aria-label={L.deleteAction}
                >
                  <svg
                    className="h-3.5 w-3.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M6 18L18 6M6 6l12 12"
                    />
                  </svg>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={!!pendingDelete}
        title={pendingDelete ? L.confirmTitle(pendingDelete.fileName) : ""}
        confirmLabel={L.deleteAction}
        cancelLabel={L.cancel}
        variant="danger"
        onConfirm={() => {
          const p = pendingDelete;
          setPendingDelete(null);
          if (p) void doDelete(p.id);
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
