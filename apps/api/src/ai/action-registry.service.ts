import { Injectable } from '@nestjs/common';
import type { ActionDef } from './ai-action.types';

@Injectable()
export class ActionRegistryService {
  private readonly actions: ActionDef[] = [
    {
      name: 'quotation.create',
      description: 'Create a new quotation (commercial offer) for a client',
      parameters: [
        {
          name: 'companyName',
          type: 'string',
          description: 'Name of the client company',
          required: false,
        },
        {
          name: 'productName',
          type: 'string',
          description: 'Name of the product or item',
          required: false,
        },
        {
          name: 'quantity',
          type: 'number',
          description: 'Quantity of units',
          required: false,
        },
        {
          name: 'price',
          type: 'number',
          description: 'Unit price',
          required: false,
        },
      ],
      requiredPermissions: ['quotation.manage'],
      riskLevel: 'low',
      requiresConfirmation: true,
      targetUrl: '/app/quotations/new',
      urlTemplate: '/app/quotations/new?company={{companyName}}&product={{productName}}&qty={{quantity}}&price={{price}}',
    },
    {
      name: 'rfq.create',
      description: 'Create a new Request for Quotation (RFQ) to send to suppliers',
      parameters: [
        {
          name: 'productName',
          type: 'string',
          description: 'Name of the product or item to source',
          required: false,
        },
        {
          name: 'quantity',
          type: 'number',
          description: 'Quantity of units needed',
          required: false,
        },
      ],
      requiredPermissions: ['quotation.manage'],
      riskLevel: 'low',
      requiresConfirmation: true,
      targetUrl: '/app/rfqs/new',
      urlTemplate: '/app/rfqs/new?product={{productName}}&qty={{quantity}}',
    },
    {
      name: 'salesOrder.view',
      description: 'View the status and details of a sales order',
      parameters: [
        {
          name: 'orderNo',
          type: 'string',
          description: 'Sales order number',
          required: false,
        },
      ],
      requiredPermissions: ['sales_order.manage'],
      riskLevel: 'low',
      requiresConfirmation: true,
      targetUrl: '/app/sales-orders',
      urlTemplate: '/app/sales-orders/{{orderNo}}',
    },
    {
      name: 'company.create',
      description: 'Add a new company or contact to the system',
      parameters: [
        {
          name: 'companyName',
          type: 'string',
          description: 'Name of the company to add',
          required: false,
        },
      ],
      requiredPermissions: ['companies.read'],
      riskLevel: 'low',
      requiresConfirmation: true,
      targetUrl: '/app/companies/new',
      urlTemplate: '/app/companies/new?name={{companyName}}',
    },
    {
      name: 'report.generate',
      description: 'Generate a report (sales, balance, shipment, etc.)',
      parameters: [
        {
          name: 'reportType',
          type: 'enum',
          description: 'Type of report to generate',
          required: false,
          enumValues: ['sales', 'balance', 'shipment', 'procurement', 'inventory'],
        },
      ],
      requiredPermissions: ['dashboard.read'],
      riskLevel: 'low',
      requiresConfirmation: true,
      targetUrl: '/app/reports',
      urlTemplate: '/app/reports?type={{reportType}}',
    },
    {
      name: 'shipment.view',
      description: 'View the status and details of a shipment',
      parameters: [
        {
          name: 'shipmentId',
          type: 'string',
          description: 'Shipment identifier or reference number',
          required: false,
        },
      ],
      requiredPermissions: ['shipment.read'],
      riskLevel: 'low',
      requiresConfirmation: true,
      targetUrl: '/app/shipments',
      urlTemplate: '/app/shipments/{{shipmentId}}',
    },
    {
      name: 'balance.view',
      description: 'View account balances, receivables, and payment status',
      parameters: [
        {
          name: 'companyName',
          type: 'string',
          description: 'Filter by company name',
          required: false,
        },
      ],
      requiredPermissions: ['balances.read'],
      riskLevel: 'low',
      requiresConfirmation: true,
      targetUrl: '/app/balances',
      urlTemplate: '/app/balances?company={{companyName}}',
    },
  ];

  getAll(): ActionDef[] {
    return this.actions;
  }

  getForUser(permissions: string[]): ActionDef[] {
    const permSet = new Set(permissions);
    return this.actions.filter((action) =>
      action.requiredPermissions.every((p) => permSet.has(p)),
    );
  }

  findByName(name: string): ActionDef | undefined {
    return this.actions.find((a) => a.name === name);
  }
}
