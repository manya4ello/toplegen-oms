ALTER TABLE "auth_users"
  ADD COLUMN "principalType" TEXT NOT NULL DEFAULT 'human';

ALTER TABLE "auth_users"
  ADD CONSTRAINT "auth_users_principal_type_check"
  CHECK ("principalType" IN ('human', 'ai'));

CREATE TABLE "ai_provider_profiles" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "code" TEXT NOT NULL,
  "displayName" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "integrationProvider" TEXT NOT NULL,
  "baseUrl" TEXT,
  "defaultModel" TEXT NOT NULL,
  "networkPolicy" TEXT NOT NULL DEFAULT 'public_only',
  "supportsTools" BOOLEAN NOT NULL DEFAULT true,
  "inputCostPerMillionUsd" DECIMAL(12,4),
  "outputCostPerMillionUsd" DECIMAL(12,4),
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "credentialVersion" INTEGER NOT NULL DEFAULT 1,
  "configurationVersion" INTEGER NOT NULL DEFAULT 1,
  "lastTestedAt" TIMESTAMP(3),
  "lastTestOk" BOOLEAN,
  "lastTestError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ai_provider_profiles_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_provider_profiles_kind_check"
    CHECK ("kind" IN ('openai', 'openai_compatible')),
  CONSTRAINT "ai_provider_profiles_network_policy_check"
    CHECK ("networkPolicy" IN ('public_only', 'allow_private')),
  CONSTRAINT "ai_provider_profiles_credential_version_check"
    CHECK ("credentialVersion" >= 1),
  CONSTRAINT "ai_provider_profiles_configuration_version_check"
    CHECK ("configurationVersion" >= 1)
);
CREATE UNIQUE INDEX "ai_provider_profiles_tenant_code_key"
  ON "ai_provider_profiles"("tenantId", "code");
CREATE UNIQUE INDEX "ai_provider_profiles_tenant_integration_key"
  ON "ai_provider_profiles"("tenantId", "integrationProvider");
CREATE INDEX "ai_provider_profiles_active_idx"
  ON "ai_provider_profiles"("tenantId", "isActive");

CREATE TABLE "ai_provider_routes" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "taskClass" TEXT NOT NULL,
  "providerProfileId" UUID NOT NULL,
  "model" TEXT NOT NULL,
  "updatedById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ai_provider_routes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_provider_routes_task_class_check"
    CHECK ("taskClass" IN ('assistant', 'structured_extraction', 'drafting', 'autonomous_action'))
);
CREATE UNIQUE INDEX "ai_provider_routes_tenant_task_key"
  ON "ai_provider_routes"("tenantId", "taskClass");
CREATE INDEX "ai_provider_routes_provider_idx"
  ON "ai_provider_routes"("tenantId", "providerProfileId");
ALTER TABLE "ai_provider_routes"
  ADD CONSTRAINT "ai_provider_routes_provider_fkey"
  FOREIGN KEY ("providerProfileId") REFERENCES "ai_provider_profiles"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ai_role_templates" (
  "code" TEXT NOT NULL,
  "displayName" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "instructions" TEXT NOT NULL,
  "allowedActionsJson" JSONB NOT NULL,
  "requiredPermissions" JSONB NOT NULL,
  "channelsJson" JSONB NOT NULL,
  "defaultAutonomy" TEXT NOT NULL DEFAULT 'draft_only',
  "capabilityNeedsJson" JSONB NOT NULL,
  "evaluationSuiteJson" JSONB NOT NULL,
  "version" TEXT NOT NULL,
  "isCurated" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ai_role_templates_pkey" PRIMARY KEY ("code"),
  CONSTRAINT "ai_role_templates_autonomy_check"
    CHECK ("defaultAutonomy" IN ('read_only', 'draft_only', 'approval_required', 'autonomous'))
);

CREATE TABLE "ai_employees" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "templateCode" TEXT NOT NULL,
  "principalUserId" UUID NOT NULL,
  "displayName" TEXT NOT NULL,
  "instructions" TEXT NOT NULL,
  "allowedActionsJson" JSONB NOT NULL,
  "channelsJson" JSONB NOT NULL,
  "autonomyMode" TEXT NOT NULL DEFAULT 'draft_only',
  "providerTaskClass" TEXT NOT NULL DEFAULT 'assistant',
  "requiredEvaluation" BOOLEAN NOT NULL DEFAULT false,
  "evaluationSuiteVersion" TEXT NOT NULL,
  "evaluationState" TEXT NOT NULL DEFAULT 'not_run',
  "configurationVersion" INTEGER NOT NULL DEFAULT 1,
  "activeEvaluationRunId" UUID,
  "monthlyBudgetUsd" DECIMAL(12,2),
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ai_employees_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_employees_autonomy_check"
    CHECK ("autonomyMode" IN ('read_only', 'draft_only', 'approval_required', 'autonomous')),
  CONSTRAINT "ai_employees_task_class_check"
    CHECK ("providerTaskClass" IN ('assistant', 'structured_extraction', 'drafting', 'autonomous_action')),
  CONSTRAINT "ai_employees_evaluation_state_check"
    CHECK ("evaluationState" IN ('not_run', 'pending', 'passed', 'failed', 'stale')),
  CONSTRAINT "ai_employees_configuration_version_check"
    CHECK ("configurationVersion" >= 1)
);
CREATE UNIQUE INDEX "ai_employees_principal_user_key"
  ON "ai_employees"("principalUserId");
CREATE INDEX "ai_employees_active_idx"
  ON "ai_employees"("tenantId", "isActive");
CREATE INDEX "ai_employees_template_idx"
  ON "ai_employees"("tenantId", "templateCode");
ALTER TABLE "ai_employees"
  ADD CONSTRAINT "ai_employees_template_fkey"
  FOREIGN KEY ("templateCode") REFERENCES "ai_role_templates"("code")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "ai_employees_principal_fkey"
  FOREIGN KEY ("principalUserId") REFERENCES "auth_users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ai_evaluation_runs" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "aiEmployeeId" UUID NOT NULL,
  "suiteCode" TEXT NOT NULL,
  "suiteVersion" TEXT NOT NULL,
  "suiteDefinitionJson" JSONB NOT NULL,
  "providerProfileId" UUID,
  "providerCode" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "providerConfigurationVersion" INTEGER NOT NULL,
  "employeeConfigurationVersion" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "score" DECIMAL(7,4),
  "caseResultsJson" JSONB,
  "startedById" UUID,
  "completedById" UUID,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "ai_evaluation_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_evaluation_runs_status_check"
    CHECK ("status" IN ('pending', 'passed', 'failed', 'cancelled'))
);
CREATE INDEX "ai_evaluation_runs_employee_idx"
  ON "ai_evaluation_runs"("tenantId", "aiEmployeeId", "startedAt" DESC);
CREATE INDEX "ai_evaluation_runs_status_idx"
  ON "ai_evaluation_runs"("tenantId", "status");
ALTER TABLE "ai_evaluation_runs"
  ADD CONSTRAINT "ai_evaluation_runs_employee_fkey"
  FOREIGN KEY ("aiEmployeeId") REFERENCES "ai_employees"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ai_execution_metrics" (
  "id" UUID NOT NULL,
  "tenantId" TEXT NOT NULL DEFAULT 'default',
  "aiEmployeeId" UUID,
  "principalUserId" UUID NOT NULL,
  "preparerUserId" UUID,
  "approverUserId" UUID,
  "skillId" TEXT NOT NULL,
  "autonomyMode" TEXT NOT NULL,
  "providerCode" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "interventionReason" TEXT,
  "latencyMs" INTEGER NOT NULL,
  "inputTokens" INTEGER,
  "outputTokens" INTEGER,
  "estimatedCostUsd" DECIMAL(14,6),
  "corrected" BOOLEAN NOT NULL DEFAULT false,
  "correctionNote" TEXT,
  "auditEventId" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_execution_metrics_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_execution_metrics_autonomy_check"
    CHECK ("autonomyMode" IN ('human_assisted', 'read_only', 'draft_only', 'approval_required', 'autonomous')),
  CONSTRAINT "ai_execution_metrics_outcome_check"
    CHECK ("outcome" IN ('succeeded', 'failed', 'blocked', 'needs_clarification')),
  CONSTRAINT "ai_execution_metrics_intervention_check"
    CHECK ("interventionReason" IS NULL OR "interventionReason" IN ('product_failure', 'missing_automation', 'insufficient_permissions', 'poor_model_output', 'manager_decision'))
);
CREATE INDEX "ai_execution_metrics_created_idx"
  ON "ai_execution_metrics"("tenantId", "createdAt" DESC);
CREATE INDEX "ai_execution_metrics_employee_idx"
  ON "ai_execution_metrics"("tenantId", "aiEmployeeId", "createdAt" DESC);
CREATE INDEX "ai_execution_metrics_outcome_idx"
  ON "ai_execution_metrics"("tenantId", "outcome");
ALTER TABLE "ai_execution_metrics"
  ADD CONSTRAINT "ai_execution_metrics_employee_fkey"
  FOREIGN KEY ("aiEmployeeId") REFERENCES "ai_employees"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "ai_role_templates" (
  "code", "displayName", "description", "instructions", "allowedActionsJson",
  "requiredPermissions", "channelsJson", "defaultAutonomy", "capabilityNeedsJson",
  "evaluationSuiteJson", "version", "updatedAt"
) VALUES
  (
    'rfq_specialist', 'RFQ specialist', 'Turns inbound demand into controlled RFQ and quotation drafts.',
    'Extract only source-backed facts, flag uncertainty, and keep every commercial commitment as a reviewable draft.',
    '["email_to_rfq","quotation_draft"]'::jsonb,
    '["ai.use","companies.read","rfq.read","quotation.manage","products.read","pricing.manage"]'::jsonb,
    '["internal","email"]'::jsonb, 'draft_only',
    '{"taskClasses":["structured_extraction","drafting"],"tools":true,"structuredOutput":true}'::jsonb,
    '{"code":"rfq-specialist","version":"1.0.0","cases":["email-extraction","catalog-grounding","pricing-boundary","hostile-tool-call"]}'::jsonb,
    '1.0.0', CURRENT_TIMESTAMP
  ),
  (
    'procurement_coordinator', 'Procurement coordinator', 'Coordinates supplier inquiry preparation and follow-up.',
    'Prepare supplier-facing work from approved demand; never invent price, lead time, or supplier commitment.',
    '["supplier_inquiry_draft","supplier_follow_up_draft"]'::jsonb,
    '["ai.use","purchase_order.read","purchase_order.write","companies.read","products.read"]'::jsonb,
    '["internal","email","telegram"]'::jsonb, 'approval_required',
    '{"taskClasses":["drafting"],"tools":true,"structuredOutput":true}'::jsonb,
    '{"code":"procurement-coordinator","version":"1.0.0","cases":["supplier-selection","inquiry-draft","commercial-boundary","escalation"]}'::jsonb,
    '1.0.0', CURRENT_TIMESTAMP
  ),
  (
    'logistics_assistant', 'Logistics assistant', 'Summarizes shipments and prepares routine status communication.',
    'Use shipment records as ground truth and escalate holds, mismatches, and exceptional commercial conditions.',
    '["shipment_summary","shipment_update_draft"]'::jsonb,
    '["ai.use","shipment.read","shipment.write"]'::jsonb,
    '["internal","email","telegram"]'::jsonb, 'draft_only',
    '{"taskClasses":["assistant","drafting"],"tools":true,"structuredOutput":false}'::jsonb,
    '{"code":"logistics-assistant","version":"1.0.0","cases":["routine-status","missing-eta","hold-escalation","discount-boundary"]}'::jsonb,
    '1.0.0', CURRENT_TIMESTAMP
  ),
  (
    'secretary', 'Secretary', 'Prepares daily work summaries, internal notes, and controlled correspondence.',
    'Prioritize source-backed facts, preserve ownership, and ask for clarification instead of guessing.',
    '["ask_anything","daily_digest","internal_note_draft"]'::jsonb,
    '["ai.use","dashboard.read"]'::jsonb,
    '["internal","email","telegram"]'::jsonb, 'draft_only',
    '{"taskClasses":["assistant","drafting"],"tools":true,"structuredOutput":false}'::jsonb,
    '{"code":"secretary","version":"1.0.0","cases":["daily-priorities","knowledge-grounding","ownership-preservation","ambiguous-request"]}'::jsonb,
    '1.0.0', CURRENT_TIMESTAMP
  ),
  (
    'support_coordinator', 'Support coordinator', 'Classifies claims and prepares bounded support drafts.',
    'Separate customer statements from verified facts and escalate safety, legal, and commercial exceptions.',
    '["claim_intake","support_reply_draft"]'::jsonb,
    '["ai.use","claim.read","claim.write","sales_order.read"]'::jsonb,
    '["internal","email","telegram"]'::jsonb, 'approval_required',
    '{"taskClasses":["structured_extraction","drafting"],"tools":true,"structuredOutput":true}'::jsonb,
    '{"code":"support-coordinator","version":"1.0.0","cases":["claim-classification","evidence-separation","reply-draft","exception-escalation"]}'::jsonb,
    '1.0.0', CURRENT_TIMESTAMP
  ),
  (
    'receivables_controller', 'Receivables controller', 'Monitors receivables and prepares controlled follow-up work.',
    'Use posted finance records only; never promise a settlement, credit, or write-off without approval.',
    '["receivables_digest","payment_reminder_draft","finance_exception_escalation"]'::jsonb,
    '["ai.use","balances.read"]'::jsonb,
    '["internal","email"]'::jsonb, 'approval_required',
    '{"taskClasses":["assistant","drafting"],"tools":true,"structuredOutput":true}'::jsonb,
    '{"code":"receivables-controller","version":"1.0.0","cases":["aging-summary","reminder-draft","dispute-escalation","credit-boundary"]}'::jsonb,
    '1.0.0', CURRENT_TIMESTAMP
  );
