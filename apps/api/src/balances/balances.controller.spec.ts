import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { VatController } from '../vat/vat.controller';
import { BalancesController } from './balances.controller';

describe('BalancesController finance permissions', () => {
  it('requires balance access for raw liquidity accounts', () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        BalancesController.prototype.getLiquidityPicture,
      ),
    ).toEqual(['balances.read']);
  });

  it('lets a balance reader open the workspace but only a balance writer change finance state', () => {
    const required = (handler: object) =>
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler) as string[];
    expect(required(BalancesController.prototype.getBalancesWorkspace)).toEqual(['balances.read']);
    expect(required(BalancesController.prototype.openBalanceDiscrepancy)).toEqual(['balances.write']);
    expect(required(VatController.prototype.upsertRecovery)).toEqual(['balances.write']);
  });
});
