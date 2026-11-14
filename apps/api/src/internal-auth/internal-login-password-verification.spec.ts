import { createHash } from 'node:crypto';
import { HttpException, Logger, UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { hashPassword } from '../auth/auth.seed';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { PrismaService } from '../database/prisma.service';
import { InternalAuthService } from './internal-auth.service';

// The password-check rules themselves (legacy hashes, low-cost hashes, synthetic work) are
// covered in auth/login-password-verification.spec.ts. This file pins how internal staff
// login uses them: which candidates count, what is recorded, what the caller receives.

const currentPassword = 'internal-current-fixture-password';
const currentHash = hashPassword(currentPassword);
const legacyPassword = '  short ';
const legacyHash = createHash('sha256').update(legacyPassword).digest('hex');
const dummyPassword = 'tenant-login-dummy-work-only';
const dummyHash =
  '$2b$12$7wx39d.6QH9pwj2x0xj3dupMTymcxENqD0LunsGiVrM9o6yCD9WYq';
const context = { ip: '192.0.2.20', userAgent: 'internal-login-fixture' };

type Staff = ReturnType<typeof staffRow>;
function staffRow(
  overrides: { passwordHash?: string | null; isActive?: boolean } = {},
) {
  return {
    id: 'internal-staff-1',
    login: 'operator',
    displayName: 'Internal Fixture',
    role: 'staff',
    isActive: true,
    passwordHash: currentHash as string | null,
    authorizationEpoch: 9,
    ...overrides,
  };
}

function fixture(staff: Staff | null, lock?: { retryAt: Date }) {
  const prisma = {
    internalStaff: {
      findUnique: jest.fn(async () => staff),
      update: jest.fn(async () => staff),
    },
  };
  const lockout = {
    check: jest.fn(async () =>
      lock
        ? { locked: true, failures: 5, retryAt: lock.retryAt }
        : { locked: false, failures: 0 },
    ),
    record: jest.fn(async (entry: { success: boolean }) => {
      events.push(entry.success ? 'success-recorded' : 'failure-recorded');
    }),
  };
  const events: string[] = [];
  const service = new InternalAuthService(
    prisma as unknown as PrismaService,
    lockout as never,
    new DeploymentProfileService({
      NODE_ENV: 'test',
      DEPLOYMENT_PROFILE: 'legacy_saas',
    }),
  );
  // Completed bcrypt comparisons are the observable "password work" of a login attempt.
  const work: Array<{ password: string; hash: string; matched: boolean }> = [];
  const realCompare = bcrypt.compareSync.bind(bcrypt);
  jest.spyOn(bcrypt, 'compareSync').mockImplementation((password, hash) => {
    const matched = realCompare(password, hash);
    work.push({ password, hash, matched });
    events.push('password-work-completed');
    return matched;
  });
  return { service, prisma, lockout, work, events };
}

async function rejection(promise: Promise<unknown>) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpException);
  return error as HttpException;
}

describe('internal staff login', () => {
  let previousSecret: string | undefined;
  let logs: jest.SpyInstance[];

  beforeEach(() => {
    previousSecret = process.env.INTERNAL_SESSION_SECRET;
    process.env.INTERNAL_SESSION_SECRET =
      'internal-login-work-test-secret-32-characters';
    logs = ['log', 'warn', 'error', 'debug', 'verbose'].map((method) =>
      jest
        .spyOn(Logger.prototype, method as 'log')
        .mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    try {
      const logged = JSON.stringify(logs.map((log) => log.mock.calls));
      for (const secret of [
        currentPassword,
        currentHash,
        legacyPassword,
        legacyHash,
        dummyPassword,
      ]) {
        expect(logged).not.toContain(secret);
      }
    } finally {
      jest.restoreAllMocks();
      if (previousSecret === undefined)
        delete process.env.INTERNAL_SESSION_SECRET;
      else process.env.INTERNAL_SESSION_SECRET = previousSecret;
    }
  });

  describe('refusals look identical and still cost one cost-12 comparison', () => {
    it.each([
      ['an unknown login', null, 'wrong-request-password'],
      [
        'a staff row without a password hash',
        staffRow({ passwordHash: null }),
        'wrong-request-password',
      ],
      [
        'a staff row with a blank password hash',
        staffRow({ passwordHash: '' }),
        'wrong-request-password',
      ],
      [
        'a deactivated staff member who gives the right password',
        staffRow({ isActive: false }),
        currentPassword,
      ],
      [
        'an unknown login who gives the public synthetic password',
        null,
        dummyPassword,
      ],
      [
        'a deactivated staff member who gives the public synthetic password',
        staffRow({ isActive: false }),
        dummyPassword,
      ],
    ])('for %s', async (_name, staff, password) => {
      const f = fixture(staff);
      const error = await rejection(
        f.service.login({ login: '  OpErAtOr ', password }, context),
      );

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect(error.getResponse()).toEqual({
        message: 'Invalid login or password',
        error: 'Unauthorized',
        statusCode: 401,
      });
      expect(f.work).toEqual([
        { password, hash: dummyHash, matched: password === dummyPassword },
      ]);
      expect(f.prisma.internalStaff.update).not.toHaveBeenCalled();
      expect(f.lockout.record).toHaveBeenCalledWith({
        identifier: 'internal:operator',
        userId: staff?.id ?? null,
        ip: context.ip,
        userAgent: context.userAgent,
        success: false,
      });
    });

    it('for a wrong password: only the real credential is compared', async () => {
      const f = fixture(staffRow());
      const error = await rejection(
        f.service.login(
          { login: 'operator', password: 'wrong-request-password' },
          context,
        ),
      );
      expect(error.getStatus()).toBe(401);
      expect(f.work).toEqual([
        {
          password: 'wrong-request-password',
          hash: currentHash,
          matched: false,
        },
      ]);
      expect(f.prisma.internalStaff.update).not.toHaveBeenCalled();
      expect(f.lockout.record).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'internal-staff-1', success: false }),
      );
    });

    it.each([
      ['a missing password', undefined],
      [
        'an object password',
        { toString: jest.fn(() => legacyPassword), password: currentPassword },
      ],
    ])(
      'for %s, which is never coerced to a string',
      async (_name, password) => {
        const f = fixture(staffRow());
        const error = await rejection(
          f.service.login(
            { login: 'operator', password: password as string },
            context,
          ),
        );
        expect(error.getStatus()).toBe(401);
        expect(f.work).toEqual([
          { password: '', hash: dummyHash, matched: false },
        ]);
        if (typeof password === 'object')
          expect(password.toString).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['an unknown login', null],
      ['a wrong password for a real account', staffRow()],
    ])(
      'for %s, the failure is recorded only after the password work has finished',
      async (_name, staff) => {
        const f = fixture(staff);
        await rejection(
          f.service.login(
            { login: 'operator', password: 'wrong-request-password' },
            context,
          ),
        );
        expect(f.events).toEqual([
          'password-work-completed',
          'failure-recorded',
        ]);
      },
    );

    it('records no request context when none was supplied', async () => {
      const f = fixture(null);
      await rejection(f.service.login({ login: 'operator', password: 'x' }));
      expect(f.lockout.record).toHaveBeenCalledWith({
        identifier: 'internal:operator',
        userId: null,
        ip: null,
        userAgent: null,
        success: false,
      });
    });
  });

  describe('a locked account', () => {
    it('answers 423 with the wait time before reading staff or comparing passwords', async () => {
      jest
        .spyOn(Date, 'now')
        .mockReturnValue(new Date('2030-01-01T00:00:00.000Z').getTime());
      const f = fixture(staffRow(), {
        retryAt: new Date('2030-01-01T00:01:30.000Z'),
      });
      const error = await rejection(
        f.service.login(
          { login: '  OpErAtOr ', password: currentPassword },
          context,
        ),
      );

      expect(error.getStatus()).toBe(423);
      expect(error.getResponse()).toEqual({
        message:
          'Account temporarily locked due to too many failed login attempts. Try again later.',
        code: 'ACCOUNT_LOCKED',
        retryAfterSeconds: 90,
      });
      expect(f.lockout.check).toHaveBeenCalledWith('internal:operator');
      expect(f.prisma.internalStaff.findUnique).not.toHaveBeenCalled();
      expect(f.lockout.record).not.toHaveBeenCalled();
      expect(f.work).toEqual([]);
    });
  });

  describe('a successful login', () => {
    it.each([
      [
        'a current bcrypt password',
        currentHash,
        currentPassword,
        [{ password: currentPassword, hash: currentHash, matched: true }],
      ],
      ['an untrimmed short legacy password', legacyHash, legacyPassword, []],
    ])(
      'with %s records the success and leaves the stored credential unchanged',
      async (_name, hash, password, expectedWork) => {
        const staff = staffRow({ passwordHash: hash });
        const f = fixture(staff);
        const result = await f.service.login(
          { login: '  OpErAtOr ', password },
          context,
        );

        expect(f.work).toEqual(expectedWork);
        expect(f.prisma.internalStaff.update).toHaveBeenCalledTimes(1);
        expect(f.prisma.internalStaff.update).toHaveBeenCalledWith({
          where: { id: staff.id },
          data: { lastLoginAt: expect.any(Date) },
        });
        expect(f.lockout.record).toHaveBeenCalledWith({
          identifier: 'internal:operator',
          userId: staff.id,
          ...context,
          success: true,
        });
        expect(result.user).toEqual({
          id: staff.id,
          login: 'operator',
          displayName: 'Internal Fixture',
          role: 'staff',
        });
        expect(
          JSON.parse(
            Buffer.from(result.token.split('.')[0]!, 'base64url').toString(
              'utf8',
            ),
          ),
        ).toMatchObject({
          sub: staff.id,
          login: 'operator',
          role: 'staff',
          aud: 'internal',
          authorizationEpoch: 9,
        });
        expect(staff.passwordHash).toBe(hash);
      },
    );
  });
});
