import { CompaniesController } from './companies.controller';

describe('CompaniesController', () => {
  it('resolves the async contact list before returning the response envelope', async () => {
    const contacts = [{ id: 'contact-1', fullName: 'Irina Volkova' }];
    const companiesService = {
      listContacts: jest.fn().mockResolvedValue(contacts),
    };
    const controller = new CompaniesController(companiesService as never);

    const actor = { id: 'manager-1', roles: ['sales_manager'] } as never;

    await expect(controller.listContacts('company-1', actor)).resolves.toEqual({
      items: contacts,
    });
    expect(companiesService.listContacts).toHaveBeenCalledWith('company-1', actor);
  });

  // #40: without the actor the service cannot apply company visibility.
  it('passes the authenticated actor to the documents and activities reads', async () => {
    const actor = { id: 'manager-1', roles: ['sales_manager'] } as never;
    const companiesService = {
      listDocuments: jest.fn().mockResolvedValue({ items: [] }),
      listActivities: jest.fn().mockResolvedValue({ items: [] }),
    };
    const controller = new CompaniesController(companiesService as never);

    await controller.listDocuments('company-1', actor);
    await controller.listActivities('company-1', actor);

    expect(companiesService.listDocuments).toHaveBeenCalledWith('company-1', actor);
    expect(companiesService.listActivities).toHaveBeenCalledWith('company-1', actor);
  });

  // getCompanyWorkspace(id) without an actor returns the full workspace including
  // balances; the actor is what lets the service hide cost and balance facts.
  it('passes the authenticated actor to the company workspace permission filter', async () => {
    const actor = {
      id: 'reader-1',
      tenantId: 'tenant-1',
      login: 'reader',
      displayName: 'Reader',
      roles: ['sales_manager'],
      permissions: ['companies.read', 'rfq.read'],
    };
    const workspace = { company: { id: 'company-1' } };
    const companiesService = {
      getCompanyWorkspace: jest.fn().mockResolvedValue(workspace),
    };
    const controller = new CompaniesController(companiesService as never);

    await expect(controller.getCompanyWorkspace('company-1', actor)).resolves.toBe(
      workspace,
    );
    expect(companiesService.getCompanyWorkspace).toHaveBeenCalledWith(
      'company-1',
      actor,
    );
  });
});
