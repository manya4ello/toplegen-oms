import { BadRequestException, Body, Controller, Post } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { SkipTenantGuard } from '../common/tenant.guard';
import { DeploymentProfileService } from '../common/deployment-profile.service';

interface ApplyBody {
  email: string;
  companyName: string;
  country: string;
  locale?: string;
}

@Controller('registration')
@SkipTenantGuard()
export class RegistrationController {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly deploymentProfile: DeploymentProfileService,
  ) {}

  @Post('apply')
  async apply(@Body() body: ApplyBody) {
    this.deploymentProfile.assertPublicRegistrationAvailable();
    const email = (body.email ?? '').trim().toLowerCase();
    const companyName = (body.companyName ?? '').trim();
    const country = (body.country ?? '').trim();
    const locale = (body.locale ?? 'en').trim();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('Valid email is required');
    }
    if (!companyName) {
      throw new BadRequestException('Company name is required');
    }
    if (!country) {
      throw new BadRequestException('Country is required');
    }

    // Check for existing pending or approved application with the same email
    const existing = await this.prismaService.tenantApplication.findFirst({
      where: {
        email,
        status: { in: ['pending', 'approved'] },
      },
    });
    if (existing) {
      throw new BadRequestException('An application with this email already exists');
    }

    await this.prismaService.tenantApplication.create({
      data: { email, companyName, country, locale },
    });

    return { ok: true, message: 'Application submitted' };
  }
}
