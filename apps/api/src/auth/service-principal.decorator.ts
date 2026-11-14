import { SetMetadata } from '@nestjs/common';

export const SERVICE_PRINCIPAL_ALLOWED_KEY = 'service_principal_allowed';
export const SERVICE_CUSTOMER_COMMISSION_KEY = 'service_customer_commission';

/** Owner-approved customer-order commission; never a buying-data exemption. */
export const AllowCustomerOrderCommission = () =>
  SetMetadata(SERVICE_CUSTOMER_COMMISSION_KEY, true);

/**
 * A service account reaches a route only if it is marked here, for reads and
 * writes alike; the permission still applies. Many read routes return purchase
 * prices and suppliers under a broad permission, and new routes appear all the
 * time, so nothing opens by default. Before marking a route, check its response:
 * ServicePrincipalResponseInterceptor removes buying data by field name only.
 * Confirming an order, shipping, payment, approval and sending stay unmarked.
 */
export const AllowServicePrincipal = () =>
  SetMetadata(SERVICE_PRINCIPAL_ALLOWED_KEY, true);
