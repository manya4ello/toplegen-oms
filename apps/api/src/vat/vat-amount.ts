import { Prisma } from '@prisma/client';

export function vatOnNet(net: Prisma.Decimal, rate: Prisma.Decimal.Value): Prisma.Decimal {
  return net.times(rate).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}
