/**
 * The capture metric layer speaks in stable machine codes. Both the management
 * picture and the intake-control workspace rendered them verbatim, so operators
 * met `uncontrolled_delay_p90_ms` and `no_uncontrolled_samples` as body copy
 * (BUG-190, BUG-192). These maps turn a code into something a manager can read
 * while keeping the code itself as the fallback for anything new.
 */
export type MetricCopyLocale = "ru" | "en" | "he";

const METRIC_LABELS: Record<MetricCopyLocale, Record<string, string>> = {
  ru: {
    capture_completeness_rate: "Полнота фиксации",
    control_coverage_rate: "Покрытие контролем",
    escaped_work_rate: "Работа мимо контроля",
    manager_intervention_rate: "Вмешательства руководителя",
    time_to_control_p50_ms: "Время до контроля (медиана)",
    uncontrolled_delay_p90_ms: "Задержка без ответственного (p90)",
  },
  en: {
    capture_completeness_rate: "Capture completeness",
    control_coverage_rate: "Control coverage",
    escaped_work_rate: "Work that escaped control",
    manager_intervention_rate: "Manager interventions",
    time_to_control_p50_ms: "Time to control (median)",
    uncontrolled_delay_p90_ms: "Delay without an owner (p90)",
  },
  he: {
    capture_completeness_rate: "שלמות הקליטה",
    control_coverage_rate: "כיסוי הבקרה",
    escaped_work_rate: "עבודה שחמקה מבקרה",
    manager_intervention_rate: "התערבויות מנהל",
    time_to_control_p50_ms: "זמן עד בקרה (חציון)",
    uncontrolled_delay_p90_ms: "עיכוב ללא אחראי (p90)",
  },
};

const UNAVAILABLE_REASONS: Record<MetricCopyLocale, Record<string, string>> = {
  ru: {
    no_actionable_records: "За период нет записей, требующих действия",
    no_controlled_samples: "За период нет взятых под контроль записей",
    no_eligible_measurement_data: "За период нечего измерять",
    no_traceable_source_coverage: "Источники за период не прослеживаются",
    no_uncontrolled_samples: "За период нет записей без ответственного",
  },
  en: {
    no_actionable_records: "Nothing in this period needed action",
    no_controlled_samples: "Nothing in this period was taken under control",
    no_eligible_measurement_data: "Nothing in this period can be measured",
    no_traceable_source_coverage: "Sources in this period are not traceable",
    no_uncontrolled_samples: "Nothing in this period was left without an owner",
  },
  he: {
    no_actionable_records: "אין רשומות שדרשו פעולה בתקופה",
    no_controlled_samples: "לא נלקחו רשומות לבקרה בתקופה",
    no_eligible_measurement_data: "אין מה למדוד בתקופה",
    no_traceable_source_coverage: "המקורות בתקופה אינם ניתנים למעקב",
    no_uncontrolled_samples: "לא נותרו רשומות ללא אחראי בתקופה",
  },
};

export function metricCodeLabel(code: string, locale: MetricCopyLocale): string {
  return METRIC_LABELS[locale][code] ?? code;
}

export function unavailableReasonText(
  reason: string | null | undefined,
  locale: MetricCopyLocale,
): string | null {
  const clean = reason?.trim();
  if (!clean) return null;
  return UNAVAILABLE_REASONS[locale][clean] ?? clean;
}
