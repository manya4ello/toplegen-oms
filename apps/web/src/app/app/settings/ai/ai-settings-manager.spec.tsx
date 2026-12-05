/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { dict } from '@/lib/i18n';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { AiSettingsManager } from './ai-settings-manager';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ t: dict.en, locale: 'en' }) }));

const user = userEvent.setup({ delay: null });

const provider = {
  id: 'provider-1',
  code: 'local-llm',
  displayName: 'Delta local model',
  kind: 'openai_compatible',
  baseUrl: 'http://model-server:11434/v1',
  defaultModel: 'qwen3:8b',
  networkPolicy: 'allow_private',
  supportsTools: true,
  inputCostPerMillionUsd: null,
  outputCostPerMillionUsd: null,
  isActive: true,
  credentialConfigured: true,
  credentialVersion: 3,
  configurationVersion: 1,
  lastTestedAt: '2026-07-15T08:00:00.000Z',
  lastTestOk: true,
  lastTestError: null,
  // A payload that wrongly carried secret material must still never reach the screen.
  apiKey: 'local-secret-token',
};
const route = { id: 'route-1', taskClass: 'assistant', providerProfileId: 'provider-1', providerCode: 'local-llm', providerDisplayName: 'Delta local model', model: 'qwen3:8b', updatedAt: '2026-07-15T08:00:00.000Z' };
const templateNames = ['RFQ specialist', 'Procurement coordinator', 'Logistics assistant', 'Secretary', 'Support coordinator', 'Receivables controller'];
const templates = templateNames.map((displayName) => ({
  code: displayName.toLowerCase().replaceAll(' ', '_'),
  displayName,
  description: `${displayName} bounded role`,
  allowedActions: ['ask_anything'],
  requiredPermissions: ['ai.use'],
  channels: ['internal'],
  defaultAutonomy: 'draft_only',
  capabilityNeeds: { taskClasses: ['assistant'], tools: true, structuredOutput: false },
  evaluationSuite: { code: 'suite', version: '1.0.0', cases: ['permission-boundary'] },
  version: '1.0.0',
}));
const employee = {
  id: 'employee-1', templateCode: 'rfq_specialist', templateName: 'RFQ specialist', principalUserId: 'principal-1', principalLogin: 'ai.rfq.1',
  displayName: 'Delta RFQ specialist', allowedActions: ['email_to_rfq'], channels: ['internal'], autonomyMode: 'autonomous',
  providerTaskClass: 'structured_extraction', requiredEvaluation: true, evaluationSuiteVersion: '1.0.0', evaluationState: 'stale',
  configurationVersion: 1, monthlyBudgetUsd: 25, isActive: true,
};
const metrics = {
  summary: { runs: 12, succeeded: 10, interventions: 2, corrected: 1, averageLatencyMs: 640, successRate: 0.8333, correctionRate: 0.0833, estimatedCostUsd: 0.042 },
  items: [],
};

describe('AI provider routing screen', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });

  async function open(routeResponse?: () => Response, profile = provider, modelList?: () => Response) {
    const fetcher = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') return routeResponse?.() ?? jsonResponse({});
      if (url.endsWith('/settings/ai')) return jsonResponse({ aiEnabled: true, aiConsentGivenAt: '2026-07-15T08:00:00.000Z' });
      if (url.endsWith('/ai/admin/providers')) return jsonResponse({ providers: [profile], routes: [route] });
      if (url.endsWith('/models') && modelList) return modelList();
      if (url.endsWith('/ai/admin/templates')) return jsonResponse(templates);
      if (url.endsWith('/ai/admin/employees')) return jsonResponse([employee]);
      if (url.includes('/ai/admin/metrics')) return jsonResponse(metrics);
      throw new Error(`unexpected request ${url}`);
    });
    global.fetch = fetcher as never;
    render(<AiSettingsManager />);
    await screen.findByText('Delta RFQ specialist');
    return fetcher;
  }
  const patches = (fetcher: jest.Mock) => fetcher.mock.calls.filter(([, init]) => init?.method === 'PATCH');
  const saveRoute = () => user.click(screen.getAllByRole('button', { name: 'Save route' })[0] as HTMLElement);

  it('refreshes account models and saves a newly published ID without changing other routes', async () => {
    let models = ['gpt-6-luna'];
    const calls = jest.fn(() => jsonResponse({ models }));
    const fetcher = await open(undefined, { ...provider, kind: 'openai' }, calls);
    await screen.findAllByRole('option', { name: 'GPT-6 Luna' });
    models = ['gpt-6-luna', 'gpt-7-example'];
    await user.click(screen.getByRole('button', { name: 'Refresh model list' }));
    const [option] = await screen.findAllByRole('option', { name: 'gpt-7-example' });
    await user.selectOptions(option!.parentElement!, 'gpt-7-example');
    await saveRoute();
    expect(JSON.parse(patches(fetcher)[0][1].body)).toEqual({providerProfileId: provider.id, model: 'gpt-7-example'});
    expect(calls.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('retains the saved model and accepts manual entry when discovery fails', async () => {
    const fetcher = await open(undefined, { ...provider, kind: 'openai' }, () => jsonResponse({}, 503));
    await screen.findByText('Could not load available models. You can enter a model ID.');
    const select = screen.getAllByDisplayValue('qwen3:8b')[0]!;
    await user.selectOptions(select, '');
    await user.type(screen.getByRole('textbox', { name: 'Model' }), 'gpt-new');
    await saveRoute();
    expect(JSON.parse(patches(fetcher)[0][1].body).model).toBe('gpt-new');
  });

  it('shows a provider only as redacted credential state, an employee whose evaluation went stale, the success rate and every role template', async () => {
    await open();

    const page = document.body.textContent ?? '';
    expect(page).toContain('Delta local model');
    expect(page).toContain('credential v3');
    expect(page).toContain('Stored securely');
    expect(page).not.toContain('local-secret-token');
    expect(page).toContain('Evaluation: Stale');
    expect(page).toContain('83%');
    const optionTexts = screen.getAllByRole('option').map((option) => option.textContent);
    for (const name of templateNames) expect(optionTexts.filter((text) => text === name)).toHaveLength(1);
  });

  it('saving a task route PATCHes the chosen provider and trimmed model for that task, then says how many employees need re-evaluation', async () => {
    const fetcher = await open(() => jsonResponse({ warning: '1 AI employee configuration requires re-evaluation.', affectedEmployees: [{ id: 'employee-1' }] }));

    const model = screen.getAllByDisplayValue('qwen3:8b')[0] as HTMLElement;
    await user.clear(model);
    await user.type(model, '  qwen3:14b  ');
    await saveRoute();

    expect((await screen.findByRole('status')).textContent).toMatch(/require re-evaluation/i);
    expect(patches(fetcher)).toHaveLength(1);
    const [url, init] = patches(fetcher)[0];
    expect(url).toBe('/api/proxy/ai/admin/routes/assistant');
    expect(JSON.parse(init.body)).toEqual({ providerProfileId: 'provider-1', model: 'qwen3:14b' });
  });

  it('shows the API refusal and no success notice when a route cannot be saved', async () => {
    await open(() => jsonResponse({ message: 'Provider is inactive' }, 400));
    await saveRoute();

    expect((await screen.findByRole('alert')).textContent).toBe('Provider is inactive');
    expect(screen.queryByRole('status')).toBeNull();
  });
});
