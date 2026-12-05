/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { apiFetch } from '@/lib/api';
import { SupplierQualification, type QualificationWorkspace } from './supplier-qualification';

const refresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
jest.mock('@/lib/api', () => ({ apiFetch: jest.fn() }));
const request = jest.mocked(apiFetch);
const scope = {id:'scope-1',kind:'category',value:'tools',label:'Tools',revision:2,enabled:true};
const base = { companyId:'supplier-1', locale:'ru', canAssess:false, canSetScope:false };
const workspace: QualificationWorkspace = { scopes:[scope], decisions:[], checks:[] };

describe('supplier qualification in the company procurement tab', () => {
  beforeEach(() => { jest.clearAllMocks(); request.mockResolvedValue({}); });
  it('shows the purchaser whether the supplier is eligible and keeps administrative controls out of the read-only view', () => {
    render(<SupplierQualification {...base} data={workspace}/>);
    expect(screen.getByText('Контроль включён')).toBeTruthy();
    expect(screen.getByText('Оценки ещё нет')).toBeTruthy();
    expect(screen.queryByText('Записать оценку')).toBeNull();
    expect(screen.queryByText('Настроить область закупок')).toBeNull();
  });
  it('submits a documented temporary exception against the displayed revision', async () => {
    render(<SupplierQualification {...base} canAssess data={{...workspace, decisions:[{
      id:'decision-1',scopeId:scope.id,revision:1,outcome:'blocked',actorName:'Reviewer',validFrom:'2020-01-01T00:00:00Z',
      validUntil:null,reviewDueAt:null,criteria:'Inspection',evidence:'Receipt R1',reason:'Claim C1',
    }]}}/>);
    fireEvent.click(screen.getByText('Записать оценку'));
    fireEvent.change(screen.getByLabelText('Решение'),{target:{value:'exception'}});
    fireEvent.change(screen.getByLabelText('Критерии оценки'),{target:{value:'Проверка каждой позиции'}});
    fireEvent.change(screen.getByLabelText('Подтверждение (номер поставки или претензии)'),{target:{value:'Q-14'}});
    fireEvent.change(screen.getByLabelText('Основание'),{target:{value:'Пробная поставка'}});
    fireEvent.change(screen.getByLabelText('Действует до'),{target:{value:'2099-01-01T09:00'}});
    fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(request.mock.calls[0]?.[0]).toBe('/procurement/supplier-qualifications/supplier-1/decisions');
    const body = JSON.parse(String(request.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({scopeId:scope.id,expectedRevision:1,outcome:'exception',evidence:'Q-14',reason:'Пробная поставка'});
    expect(new Date(body.validUntil).getTime()).toBe(new Date('2099-01-01T09:00').getTime());
  });
  it('creates an inactive scope by default and preserves typed input if the revision changed', async () => {
    request.mockRejectedValue(new Error('Scope changed; reload before updating'));
    render(<SupplierQualification {...base} canSetScope data={{scopes:[],decisions:[],checks:[]}}/>);
    fireEvent.click(screen.getByText('Настроить область закупок'));
    fireEvent.change(screen.getByLabelText('Основание'),{target:{value:'Подготовка первичных оценок'}});
    fireEvent.click(screen.getByRole('button',{name:'Сохранить'}));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Scope changed'));
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({kind:'all',enabled:false,expectedRevision:0});
    expect((screen.getByLabelText('Основание') as HTMLTextAreaElement).value).toBe('Подготовка первичных оценок');
    expect(refresh).not.toHaveBeenCalled();
  });
});
