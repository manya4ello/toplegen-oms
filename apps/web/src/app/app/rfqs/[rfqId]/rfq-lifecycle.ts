import type { PathStep } from "@/components/path-stepper";

/**
 * The path an RFQ actually walks, as the business describes it (FEAT-140).
 *
 * The screen used to show two unrelated status systems at once: a five-step
 * tracker across the top, and below it every one of the thirteen statuses as an
 * equal chip in no particular order, in English, letting you jump anywhere.
 * Nothing said which chip moved the tracker, so neither could be trusted.
 *
 * There is one model now and both are drawn from it:
 *
 *   new → under review → supplier quote received → quoted to customer
 *        → converted, or lost
 *
 * and at any point the chain can stop as cancelled, or as unresolved when no
 * supplier or answer was found.
 */
const RFQ_LIFECYCLE = [
  "new",
  "under_review",
  "response_received",
  "quoted",
  "converted",
] as const;

type RfqStage = (typeof RFQ_LIFECYCLE)[number];

/**
 * The chain ended without reaching the end of the path. We do not know from the
 * status alone how far it had got, so these are never drawn as progress.
 */
const RFQ_ABANDONED = new Set(["cancelled", "closed", "unresolved"]);

/**
 * Losing is the other half of the final branch, not an abandonment: you can
 * only lose a deal you had quoted, so the path up to it is genuinely complete.
 */
const RFQ_LOST = "lost";

/**
 * Statuses that sit inside a stage rather than beside it. Sourcing and work in
 * progress are what "under review" consists of; a response sent and waiting on
 * the customer are what follows quoting.
 */
const RFQ_STAGE_ALIASES: Record<string, RfqStage> = {
  sourcing: "under_review",
  in_progress: "under_review",
  response_sent: "quoted",
  waiting_customer: "quoted",
};

function stageOf(status: string): RfqStage | null {
  const stage = RFQ_STAGE_ALIASES[status] ?? status;
  const index = RFQ_LIFECYCLE.indexOf(stage as RfqStage);
  return index < 0 ? null : (stage as RfqStage);
}

export function rfqLifecycleSteps(
  currentStatus: string,
  labels: Record<string, string>,
): PathStep[] {
  const label = (value: string) => labels[value] ?? value;

  if (RFQ_ABANDONED.has(currentStatus)) {
    // Skipped, not completed: the status does not say how far the request got,
    // and drawing ticks we cannot justify would be a comfortable lie.
    return [
      ...RFQ_LIFECYCLE.map((value) => ({
        id: value,
        label: label(value),
        state: "skipped" as const,
      })),
      { id: currentStatus, label: label(currentStatus), state: "current" },
    ];
  }

  if (currentStatus === RFQ_LOST) {
    // The whole path up to the quote did happen; only the outcome differs.
    return [
      ...RFQ_LIFECYCLE.slice(0, 4).map((value) => ({
        id: value,
        label: label(value),
        state: "completed" as const,
      })),
      { id: RFQ_LOST, label: label(RFQ_LOST), state: "current" },
    ];
  }

  const stage = stageOf(currentStatus);
  const currentIndex = stage === null ? -1 : RFQ_LIFECYCLE.indexOf(stage);

  return RFQ_LIFECYCLE.map((value, index) => ({
    id: value,
    label: label(value),
    // An unknown status leaves every step pending rather than guessing a
    // position and telling the operator something untrue.
    state:
      currentIndex < 0
        ? ("pending" as const)
        : index < currentIndex
          ? ("completed" as const)
          : index === currentIndex
            ? ("current" as const)
            : ("pending" as const),
    // Name the actual status when it sits inside a broader stage, so
    // "Waiting for Customer" is not silently displayed as "Quoted".
    meta:
      index === currentIndex && stage !== currentStatus
        ? label(currentStatus)
        : undefined,
  }));
}

/** Where the chain can go next: one step forward, or one of the ways it ends. */
export interface RfqStatusChoices {
  /** The single status that moves the tracker on. Null at the end of the path. */
  advance: string | null;
  /** Ways to stop here. Ordered from the most ordinary to the most final. */
  endings: string[];
}

/**
 * Advancing from a sub-status moves to the next stage, not to the stage the
 * sub-status belongs to — being "in progress" and then choosing "under review"
 * would be a step sideways dressed as progress.
 */
const ADVANCE_FROM_STAGE: Record<RfqStage, string | null> = {
  new: "under_review",
  under_review: "response_received",
  response_received: "quoted",
  quoted: "converted",
  converted: null,
};

export function rfqStatusChoices(currentStatus: string): RfqStatusChoices {
  if (RFQ_ABANDONED.has(currentStatus) || currentStatus === RFQ_LOST) {
    return { advance: null, endings: [] };
  }

  const stage = stageOf(currentStatus);
  if (stage === null) {
    // An unrecognised status: offer no forward move rather than invent one, but
    // still let the operator close the chain out.
    return { advance: null, endings: ["cancelled", "unresolved"] };
  }

  const advance = ADVANCE_FROM_STAGE[stage];
  const endings =
    stage === "converted"
      ? []
      : // A deal is only lost once it has been quoted; before that it was never
        // in play, and "unresolved" or "cancelled" is what actually happened.
        [
          ...(stage === "quoted" || stage === "response_received"
            ? [RFQ_LOST]
            : []),
          "unresolved",
          "cancelled",
        ];

  return { advance, endings };
}
