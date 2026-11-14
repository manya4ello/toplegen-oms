-- AlterTable
ALTER TABLE "price_list_import_staged_prices" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- RenameForeignKey
ALTER TABLE "ai_employees" RENAME CONSTRAINT "ai_employees_principal_fkey" TO "ai_employees_principalUserId_fkey";

-- RenameForeignKey
ALTER TABLE "ai_employees" RENAME CONSTRAINT "ai_employees_template_fkey" TO "ai_employees_templateCode_fkey";

-- RenameForeignKey
ALTER TABLE "ai_evaluation_runs" RENAME CONSTRAINT "ai_evaluation_runs_employee_fkey" TO "ai_evaluation_runs_aiEmployeeId_fkey";

-- RenameForeignKey
ALTER TABLE "ai_execution_metrics" RENAME CONSTRAINT "ai_execution_metrics_employee_fkey" TO "ai_execution_metrics_aiEmployeeId_fkey";

-- RenameForeignKey
ALTER TABLE "ai_provider_routes" RENAME CONSTRAINT "ai_provider_routes_provider_fkey" TO "ai_provider_routes_providerProfileId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_balance_discrepancies" RENAME CONSTRAINT "fin_balance_discrepancies_entry_fkey" TO "fin_balance_discrepancies_balanceEntryId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_balance_discrepancies" RENAME CONSTRAINT "fin_balance_discrepancies_open_op_fkey" TO "fin_balance_discrepancies_openedOperationId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_balance_discrepancies" RENAME CONSTRAINT "fin_balance_discrepancies_resolve_op_fkey" TO "fin_balance_discrepancies_resolvedOperationId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_balance_entries" RENAME CONSTRAINT "fin_balance_entries_source_sales_order_fkey" TO "fin_balance_entries_sourceSalesOrderId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_balance_events" RENAME CONSTRAINT "fin_balance_events_entry_fkey" TO "fin_balance_events_balanceEntryId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_balance_events" RENAME CONSTRAINT "fin_balance_events_fiscal_fkey" TO "fin_balance_events_sourceFiscalDocumentId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_balance_events" RENAME CONSTRAINT "fin_balance_events_operation_fkey" TO "fin_balance_events_operationId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_balance_events" RENAME CONSTRAINT "fin_balance_events_return_fkey" TO "fin_balance_events_sourceReturnId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_balance_operations" RENAME CONSTRAINT "fin_balance_operations_entry_fkey" TO "fin_balance_operations_balanceEntryId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_margin_snapshots" RENAME CONSTRAINT "fin_margin_snapshots_sales_order_fkey" TO "fin_margin_snapshots_salesOrderId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_vat_recoveries" RENAME CONSTRAINT "fin_vat_recoveries_fiscal_fkey" TO "fin_vat_recoveries_sourceFiscalDocumentId_fkey";

-- RenameForeignKey
ALTER TABLE "fin_vat_recoveries" RENAME CONSTRAINT "fin_vat_recoveries_purchase_order_fkey" TO "fin_vat_recoveries_sourcePurchaseOrderId_fkey";

-- RenameForeignKey
ALTER TABLE "fiscal_document_operations" RENAME CONSTRAINT "fiscal_document_operations_document_fkey" TO "fiscal_document_operations_fiscalDocumentId_fkey";

-- RenameForeignKey
ALTER TABLE "fiscal_document_operations" RENAME CONSTRAINT "fiscal_document_operations_order_fkey" TO "fiscal_document_operations_salesOrderId_fkey";

-- RenameForeignKey
ALTER TABLE "landed_cost_allocations" RENAME CONSTRAINT "landed_cost_allocations_entry_fkey" TO "landed_cost_allocations_landedCostEntryId_fkey";

-- RenameForeignKey
ALTER TABLE "landed_cost_allocations" RENAME CONSTRAINT "landed_cost_allocations_purchase_order_fkey" TO "landed_cost_allocations_purchaseOrderId_fkey";

-- RenameForeignKey
ALTER TABLE "landed_cost_allocations" RENAME CONSTRAINT "landed_cost_allocations_sales_order_fkey" TO "landed_cost_allocations_salesOrderId_fkey";

-- RenameForeignKey
ALTER TABLE "proc_demand_groups" RENAME CONSTRAINT "proc_demand_groups_source_sales_order_fkey" TO "proc_demand_groups_sourceSalesOrderId_fkey";

-- RenameForeignKey
ALTER TABLE "sales_quotation_deliveries" RENAME CONSTRAINT "sales_quotation_deliveries_channel_fkey" TO "sales_quotation_deliveries_customerCompanyId_recipientChan_fkey";

-- RenameForeignKey
ALTER TABLE "sales_quotation_deliveries" RENAME CONSTRAINT "sales_quotation_deliveries_company_fkey" TO "sales_quotation_deliveries_tenantId_customerCompanyId_fkey";

-- RenameForeignKey
ALTER TABLE "sales_quotation_deliveries" RENAME CONSTRAINT "sales_quotation_deliveries_contact_fkey" TO "sales_quotation_deliveries_customerCompanyId_recipientCont_fkey";

-- RenameForeignKey
ALTER TABLE "sales_quotation_deliveries" RENAME CONSTRAINT "sales_quotation_deliveries_document_fkey" TO "sales_quotation_deliveries_tenantId_documentId_fkey";

-- RenameForeignKey
ALTER TABLE "sales_quotation_deliveries" RENAME CONSTRAINT "sales_quotation_deliveries_quotation_fkey" TO "sales_quotation_deliveries_tenantId_quotationId_fkey";

-- RenameForeignKey
ALTER TABLE "sales_quotation_delivery_attempts" RENAME CONSTRAINT "sales_quotation_delivery_attempts_delivery_fkey" TO "sales_quotation_delivery_attempts_tenantId_deliveryId_fkey";

-- RenameForeignKey
ALTER TABLE "sales_quotation_delivery_operations" RENAME CONSTRAINT "sales_quotation_delivery_operations_delivery_fkey" TO "sales_quotation_delivery_operations_tenantId_deliveryId_fkey";

-- RenameForeignKey
ALTER TABLE "sales_quotation_delivery_operations" RENAME CONSTRAINT "sales_quotation_delivery_operations_quotation_fkey" TO "sales_quotation_delivery_operations_tenantId_quotationId_fkey";

-- RenameForeignKey
ALTER TABLE "sales_quotations" RENAME CONSTRAINT "sales_quotations_current_delivery_fkey" TO "sales_quotations_tenantId_currentDeliveryId_fkey";

-- RenameIndex
ALTER INDEX "ai_employees_active_idx" RENAME TO "ai_employees_tenantId_isActive_idx";

-- RenameIndex
ALTER INDEX "ai_employees_principal_user_key" RENAME TO "ai_employees_principalUserId_key";

-- RenameIndex
ALTER INDEX "ai_employees_template_idx" RENAME TO "ai_employees_tenantId_templateCode_idx";

-- RenameIndex
ALTER INDEX "ai_evaluation_runs_employee_idx" RENAME TO "ai_evaluation_runs_tenantId_aiEmployeeId_startedAt_idx";

-- RenameIndex
ALTER INDEX "ai_evaluation_runs_status_idx" RENAME TO "ai_evaluation_runs_tenantId_status_idx";

-- RenameIndex
ALTER INDEX "ai_execution_metrics_created_idx" RENAME TO "ai_execution_metrics_tenantId_createdAt_idx";

-- RenameIndex
ALTER INDEX "ai_execution_metrics_employee_idx" RENAME TO "ai_execution_metrics_tenantId_aiEmployeeId_createdAt_idx";

-- RenameIndex
ALTER INDEX "ai_execution_metrics_outcome_idx" RENAME TO "ai_execution_metrics_tenantId_outcome_idx";

-- RenameIndex
ALTER INDEX "ai_provider_profiles_active_idx" RENAME TO "ai_provider_profiles_tenantId_isActive_idx";

-- RenameIndex
ALTER INDEX "ai_provider_profiles_tenant_code_key" RENAME TO "ai_provider_profiles_tenantId_code_key";

-- RenameIndex
ALTER INDEX "ai_provider_profiles_tenant_integration_key" RENAME TO "ai_provider_profiles_tenantId_integrationProvider_key";

-- RenameIndex
ALTER INDEX "ai_provider_routes_provider_idx" RENAME TO "ai_provider_routes_tenantId_providerProfileId_idx";

-- RenameIndex
ALTER INDEX "ai_provider_routes_tenant_task_key" RENAME TO "ai_provider_routes_tenantId_taskClass_key";

-- RenameIndex
ALTER INDEX "catalog_supplier_product_links_supplierCompanyId_supplierProduc" RENAME TO "catalog_supplier_product_links_supplierCompanyId_supplierPr_idx";

-- RenameIndex
ALTER INDEX "fin_balance_discrepancy_entry_idx" RENAME TO "fin_balance_discrepancies_tenantId_balanceEntryId_status_idx";

-- RenameIndex
ALTER INDEX "fin_balance_discrepancy_open_op" RENAME TO "fin_balance_discrepancies_openedOperationId_key";

-- RenameIndex
ALTER INDEX "fin_balance_discrepancy_owner_idx" RENAME TO "fin_balance_discrepancies_tenantId_owner_status_idx";

-- RenameIndex
ALTER INDEX "fin_balance_discrepancy_resolve_op" RENAME TO "fin_balance_discrepancies_resolvedOperationId_key";

-- RenameIndex
ALTER INDEX "fin_balance_entries_source_sales_order_key" RENAME TO "fin_balance_entries_sourceSalesOrderId_key";

-- RenameIndex
ALTER INDEX "fin_balance_entries_tenant_source_sales_order_idx" RENAME TO "fin_balance_entries_tenantId_sourceSalesOrderId_idx";

-- RenameIndex
ALTER INDEX "fin_balance_events_entry_idx" RENAME TO "fin_balance_events_tenantId_balanceEntryId_occurredAt_idx";

-- RenameIndex
ALTER INDEX "fin_balance_events_fiscal_idx" RENAME TO "fin_balance_events_tenantId_sourceFiscalDocumentId_idx";

-- RenameIndex
ALTER INDEX "fin_balance_events_operation_key" RENAME TO "fin_balance_events_operationId_key";

-- RenameIndex
ALTER INDEX "fin_balance_events_return_idx" RENAME TO "fin_balance_events_tenantId_sourceReturnId_idx";

-- RenameIndex
ALTER INDEX "fin_balance_events_source_key" RENAME TO "fin_balance_events_tenantId_eventType_sourceType_sourceId_key";

-- RenameIndex
ALTER INDEX "fin_balance_operation_dedup" RENAME TO "fin_balance_operations_tenantId_actorUserId_balanceEntryId__key";

-- RenameIndex
ALTER INDEX "fin_balance_operation_entry_idx" RENAME TO "fin_balance_operations_tenantId_balanceEntryId_createdAt_idx";

-- RenameIndex
ALTER INDEX "fin_liquidity_snapshot_account_idx" RENAME TO "fin_liquidity_snapshots_tenantId_accountKey_capturedAt_idx";

-- RenameIndex
ALTER INDEX "fin_liquidity_snapshot_source_key" RENAME TO "fin_liquidity_snapshots_tenantId_source_sourceSnapshotKey_key";

-- RenameIndex
ALTER INDEX "fin_liquidity_snapshot_status_idx" RENAME TO "fin_liquidity_snapshots_tenantId_status_capturedAt_idx";

-- RenameIndex
ALTER INDEX "fin_margin_snapshots_calculated_idx" RENAME TO "fin_margin_snapshots_tenantId_calculatedAt_idx";

-- RenameIndex
ALTER INDEX "fin_margin_snapshots_sales_order_key" RENAME TO "fin_margin_snapshots_salesOrderId_key";

-- RenameIndex
ALTER INDEX "fin_margin_snapshots_state_idx" RENAME TO "fin_margin_snapshots_tenantId_calculationState_idx";

-- RenameIndex
ALTER INDEX "fin_vat_recoveries_company_idx" RENAME TO "fin_vat_recoveries_tenantId_companyId_idx";

-- RenameIndex
ALTER INDEX "fin_vat_recoveries_fiscal_key" RENAME TO "fin_vat_recoveries_sourceFiscalDocumentId_key";

-- RenameIndex
ALTER INDEX "fin_vat_recoveries_state_idx" RENAME TO "fin_vat_recoveries_tenantId_status_updatedAt_idx";

-- RenameIndex
ALTER INDEX "fiscal_document_operation_actor_key" RENAME TO "fiscal_document_operations_tenantId_actorUserId_operationKe_key";

-- RenameIndex
ALTER INDEX "fiscal_document_operation_document_key" RENAME TO "fiscal_document_operations_fiscalDocumentId_key";

-- RenameIndex
ALTER INDEX "fiscal_document_operation_order_doc_key" RENAME TO "fiscal_document_operations_tenantId_salesOrderId_docType_key";

-- RenameIndex
ALTER INDEX "fiscal_document_operation_status_idx" RENAME TO "fiscal_document_operations_tenantId_status_updatedAt_idx";

-- RenameIndex
ALTER INDEX "landed_cost_allocation_line_key" RENAME TO "landed_cost_allocations_tenantId_landedCostEntryId_lineKey_key";

-- RenameIndex
ALTER INDEX "landed_cost_allocation_order_idx" RENAME TO "landed_cost_allocations_tenantId_salesOrderId_idx";

-- RenameIndex
ALTER INDEX "landed_cost_allocation_po_idx" RENAME TO "landed_cost_allocations_tenantId_purchaseOrderId_purchaseOr_idx";

-- RenameIndex
ALTER INDEX "landed_cost_operation_dedup" RENAME TO "landed_cost_entries_tenantId_createdByUserId_operationKeyHa_key";

-- RenameIndex
ALTER INDEX "landed_cost_status_idx" RENAME TO "landed_cost_entries_tenantId_status_createdAt_idx";

-- RenameIndex
ALTER INDEX "log_shipment_operations_tenantId_actorUserId_kind_op_key" RENAME TO "log_shipment_operations_tenantId_actorUserId_kind_operation_key";

-- RenameIndex
ALTER INDEX "proc_demand_groups_source_sales_order_key" RENAME TO "proc_demand_groups_sourceSalesOrderId_key";

-- RenameIndex
ALTER INDEX "proc_demand_groups_tenant_source_sales_order_idx" RENAME TO "proc_demand_groups_tenantId_sourceSalesOrderId_idx";

-- RenameIndex
ALTER INDEX "proc_purchase_order_communications_tenantId_purchaseOrderId_occ" RENAME TO "proc_purchase_order_communications_tenantId_purchaseOrderId_idx";

-- RenameIndex
ALTER INDEX "proc_purchase_order_operations_tenantId_actorUserId_kind_operat" RENAME TO "proc_purchase_order_operations_tenantId_actorUserId_kind_op_key";

-- RenameIndex
ALTER INDEX "proc_purchase_order_operations_tenantId_purchaseOrderId_kind_id" RENAME TO "proc_purchase_order_operations_tenantId_purchaseOrderId_kin_idx";

-- RenameIndex
ALTER INDEX "proc_purchase_orders_tenantId_supplierCompanyId_currencyCode_id" RENAME TO "proc_purchase_orders_tenantId_supplierCompanyId_currencyCod_idx";

-- RenameIndex
ALTER INDEX "sales_orders_tenant_id_key" RENAME TO "sales_orders_tenantId_id_key";

-- RenameIndex
ALTER INDEX "sales_quotation_approval_operations_tenantId_actorUserId_operat" RENAME TO "sales_quotation_approval_operations_tenantId_actorUserId_op_key";

-- RenameIndex
ALTER INDEX "sales_quotation_approval_operations_tenantId_quotationId_create" RENAME TO "sales_quotation_approval_operations_tenantId_quotationId_cr_idx";

-- RenameIndex
ALTER INDEX "sales_quotation_approval_operations_tenantId_quotationId_revisi" RENAME TO "sales_quotation_approval_operations_tenantId_quotationId_re_idx";

-- RenameIndex
ALTER INDEX "sales_quotation_deliveries_tenant_document_idx" RENAME TO "sales_quotation_deliveries_tenantId_documentId_idx";

-- RenameIndex
ALTER INDEX "sales_quotation_deliveries_tenant_quotation_created_idx" RENAME TO "sales_quotation_deliveries_tenantId_quotationId_createdAt_idx";

-- RenameIndex
ALTER INDEX "sales_quotation_deliveries_tenant_status_idx" RENAME TO "sales_quotation_deliveries_tenantId_status_idx";

-- RenameIndex
ALTER INDEX "sales_quotation_delivery_attempts_delivery_attempt_key" RENAME TO "sales_quotation_delivery_attempts_deliveryId_attemptNo_key";

-- RenameIndex
ALTER INDEX "sales_quotation_delivery_attempts_identity_message_idx" RENAME TO "sales_quotation_delivery_attempts_tenantId_identityId_provi_idx";

-- RenameIndex
ALTER INDEX "sales_quotation_delivery_attempts_tenant_delivery_idx" RENAME TO "sales_quotation_delivery_attempts_tenantId_deliveryId_idx";

-- RenameIndex
ALTER INDEX "sales_quotation_delivery_attempts_tenant_status_lease_idx" RENAME TO "sales_quotation_delivery_attempts_tenantId_status_leaseUnti_idx";

-- RenameIndex
ALTER INDEX "sales_quotation_delivery_operations_tenant_quotation_idx" RENAME TO "sales_quotation_delivery_operations_tenantId_quotationId_ki_idx";

-- RenameIndex
ALTER INDEX "sales_quotation_delivery_operations_tenant_status_idx" RENAME TO "sales_quotation_delivery_operations_tenantId_status_idx";

-- RenameIndex
ALTER INDEX "sales_quotations_tenant_delivery_state_idx" RENAME TO "sales_quotations_tenantId_deliveryState_idx";
