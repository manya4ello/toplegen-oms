import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard';
import { CurrentUser } from '../../auth/current-user.decorator';
import { RequirePermissions } from '../../auth/permissions.decorator';
import { PermissionsGuard } from '../../auth/permissions.guard';
import { AgentService } from './agent.service';
import { AiEmployeeService } from './ai-employee.service';
import { SkillCatalogService } from './skill-catalog.service';
import type { AgentInvokeRequest } from './agent.types';
import type { AuthUser } from '../../auth/auth.types';

@Controller('ai/agent')
@UseGuards(AuthGuard, PermissionsGuard)
export class AgentController {
  constructor(
    private readonly agentService: AgentService,
    private readonly skillCatalog: SkillCatalogService,
    private readonly aiEmployees: AiEmployeeService,
  ) {}

  @Get('skills')
  @RequirePermissions('ai.use')
  listSkills(@CurrentUser() user: AuthUser) {
    return this.skillCatalog.getForUser(user.permissions).map((s) => ({
      id: s.id,
      label: s.label,
      description: s.description,
      requiredInputs: s.requiredInputs.map((f) => ({ field: f.field, label: f.label, minLength: f.minLength })),
    }));
  }

  @Get('employees')
  @RequirePermissions('ai.use')
  listEmployees() {
    return this.aiEmployees.listRunnableEmployees();
  }

  @Post('invoke')
  @RequirePermissions('ai.use')
  async invoke(@Body() body: AgentInvokeRequest, @CurrentUser() user: AuthUser) {
    return this.agentService.invokeSkill(body, user);
  }
}
