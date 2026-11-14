import type { InventoryMovementWorkspace } from './inventory.types';

export type InventoryMovementRecord = InventoryMovementWorkspace;

export const DEFAULT_INVENTORY_MOVEMENTS: InventoryMovementRecord[] = [
  {
    movement: {
      id: 'ffa00001-0000-0000-0000-000000000001',
      movementNo: 'IMV-2026-0001',
      movementType: 'opening_balance',
      productId: 'ff700003-0000-0000-0000-000000000001',
      productName: 'Northstar Cut Disc 125mm',
      quantity: 300,
      uom: 'pcs',
      serialNumber: null,
      batchNumber: null,
      fromBucket: null,
      toBucket: 'main_warehouse_on_hand',
      effectiveAt: '2026-03-31T08:00:00Z',
      referenceLabel: 'Opening stock baseline',
      note: 'Opening balance loaded for operational launch baseline.',
      actor: 'System migration',
      inventoryEffect: 'On-hand increased by 300 pcs in main warehouse.',
    },
    linkedShipment: null,
    linkedPurchaseOrder: null,
    linkedSalesOrder: null,
    productBalance: {
      productId: 'ff700003-0000-0000-0000-000000000001',
      productName: 'Northstar Cut Disc 125mm',
      onHandQty: 300,
      reservedQty: 300,
      availableQty: 0,
      inboundQty: 500,
      outboundQty: 0,
      quarantineQty: 0,
      identities: [],
      lastMovementAt: '2026-04-05T10:20:00Z',
    },
    timeline: [
      {
        at: '2026-03-31T08:00:00Z',
        label: 'Opening balance recorded',
        actor: 'System migration',
      },
    ],
  },
  {
    movement: {
      id: 'ffa00002-0000-0000-0000-000000000001',
      movementNo: 'IMV-2026-0002',
      movementType: 'reservation',
      productId: 'ff700003-0000-0000-0000-000000000001',
      productName: 'Northstar Cut Disc 125mm',
      quantity: 300,
      uom: 'pcs',
      serialNumber: null,
      batchNumber: null,
      fromBucket: 'main_warehouse_available',
      toBucket: 'sales_order_reserved',
      effectiveAt: '2026-04-01T11:20:00Z',
      referenceLabel: 'SO-2026-0001 reservation',
      note: 'Initial reservation created from confirmed sales order demand.',
      actor: 'Logistician',
      inventoryEffect:
        'Available stock decreased by 300 pcs and reserved stock increased by 300 pcs.',
    },
    linkedShipment: null,
    linkedPurchaseOrder: null,
    linkedSalesOrder: {
      id: 'ffe00001-0000-0000-0000-000000000001',
      orderNo: 'SO-2026-0001',
      status: 'confirmed',
    },
    productBalance: {
      productId: 'ff700003-0000-0000-0000-000000000001',
      productName: 'Northstar Cut Disc 125mm',
      onHandQty: 300,
      reservedQty: 300,
      availableQty: 0,
      inboundQty: 500,
      outboundQty: 0,
      quarantineQty: 0,
      identities: [],
      lastMovementAt: '2026-04-05T10:20:00Z',
    },
    timeline: [
      {
        at: '2026-04-01T11:00:00Z',
        label: 'Sales order confirmed',
        actor: 'Sales Manager',
      },
      {
        at: '2026-04-01T11:20:00Z',
        label: 'Reservation posted to ledger',
        actor: 'Logistician',
      },
    ],
  },
  {
    movement: {
      id: 'ffa00003-0000-0000-0000-000000000001',
      movementNo: 'IMV-2026-0003',
      movementType: 'inbound_in_transit',
      productId: 'ff700003-0000-0000-0000-000000000001',
      productName: 'Northstar Cut Disc 125mm',
      quantity: 500,
      uom: 'pcs',
      serialNumber: null,
      batchNumber: null,
      fromBucket: 'supplier_pipeline',
      toBucket: 'inbound_transit',
      effectiveAt: '2026-04-05T10:20:00Z',
      referenceLabel: 'SHP-2026-0001 in transit',
      note: 'Supplier shipment entered the in-transit state and became visible as inbound pipeline.',
      actor: 'Logistician',
      inventoryEffect:
        'Inbound pipeline increased by 500 pcs while on-hand stock remains unchanged until receipt.',
    },
    linkedShipment: {
      id: 'ffc00001-0000-0000-0000-000000000001',
      shipmentNo: 'SHP-2026-0001',
      status: 'in_transit',
    },
    linkedPurchaseOrder: {
      id: 'ffd00001-0000-0000-0000-000000000001',
      poNo: 'PO-2026-0001',
      status: 'sent',
    },
    linkedSalesOrder: {
      id: 'ffe00001-0000-0000-0000-000000000001',
      orderNo: 'SO-2026-0001',
      status: 'confirmed',
    },
    productBalance: {
      productId: 'ff700003-0000-0000-0000-000000000001',
      productName: 'Northstar Cut Disc 125mm',
      onHandQty: 300,
      reservedQty: 300,
      availableQty: 0,
      inboundQty: 500,
      outboundQty: 0,
      quarantineQty: 0,
      identities: [],
      lastMovementAt: '2026-04-05T10:20:00Z',
    },
    timeline: [
      {
        at: '2026-04-04T06:45:00Z',
        label: 'Carrier pickup confirmed',
        actor: 'Blue Levant Logistics',
      },
      {
        at: '2026-04-05T10:20:00Z',
        label: 'Inbound transit movement recorded',
        actor: 'Logistician',
      },
    ],
  },
];

export function cloneDefaultInventoryMovements(): InventoryMovementRecord[] {
  return structuredClone(DEFAULT_INVENTORY_MOVEMENTS);
}
