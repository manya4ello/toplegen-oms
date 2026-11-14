/** @jest-environment jsdom */
import { act, render } from '@testing-library/react';
import { TurnstileWidget } from './turnstile-widget';

// The only stand-in is Cloudflare's script: jsdom never loads it, so a test
// either fires the script's `error` event or registers `window.turnstile`.
type RenderOptions = {
  sitekey: string;
  callback: (token: string) => void;
  'expired-callback': () => void;
  'error-callback': (code?: string) => void;
};
type Runtime = { render: (container: unknown, options: RenderOptions) => string; remove: jest.Mock; reset: jest.Mock };

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const scripts = () => Array.from(document.head.querySelectorAll('script'));
const handlers = () => ({ onVerify: jest.fn(), onExpire: jest.fn(), onError: jest.fn() });
const register = (renderWidget: Runtime['render']): Runtime => {
  const runtime = { render: renderWidget, remove: jest.fn(), reset: jest.fn() };
  (window as unknown as { turnstile: Runtime }).turnstile = runtime;
  return runtime;
};
const elapse = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
  jest.useRealTimers();
  document.head.innerHTML = '';
  delete (window as { turnstile?: unknown }).turnstile;
});

describe('Turnstile security-check widget', () => {
  it('reports a blocked script and clears any verified token instead of waiting forever', () => {
    const fn = handlers();
    const widget = render(<TurnstileWidget siteKey="site" {...fn} />);
    expect(scripts().map(script => script.src)).toEqual([SCRIPT_SRC]);
    act(() => { scripts()[0]!.dispatchEvent(new Event('error')); });
    expect(fn.onExpire).toHaveBeenCalledTimes(1);
    expect(fn.onError).toHaveBeenCalledWith('script-load-failed');
    widget.unmount();
    expect(scripts()).toHaveLength(0);
  });

  it('reports a timeout when the script loads but the runtime never registers', async () => {
    const fn = handlers();
    render(<TurnstileWidget siteKey="site" {...fn} />);
    await elapse(7_999);
    expect(fn.onError).not.toHaveBeenCalled();
    await elapse(1);
    expect(fn.onError).toHaveBeenCalledWith('render-timeout');
    expect(fn.onExpire).toHaveBeenCalledTimes(1);
    expect(fn.onError).toHaveBeenCalledTimes(1);
  });

  it('renders once the runtime registers late and hands the verified token to the host', async () => {
    const fn = handlers();
    let options: RenderOptions | undefined;
    const widget = render(<TurnstileWidget siteKey="site" {...fn} />);
    const runtime = register((_container, given) => { options = given; return 'widget-1'; });
    await elapse(150);
    expect(options?.sitekey).toBe('site');
    act(() => options!.callback('token-1'));
    expect(fn.onVerify).toHaveBeenCalledWith('token-1');
    act(() => options!['expired-callback']());
    expect(fn.onExpire).toHaveBeenCalledTimes(1);
    await elapse(10_000);
    expect(fn.onError).not.toHaveBeenCalled();
    widget.unmount();
    expect(runtime.remove).toHaveBeenCalledWith('widget-1');
  });

  it('reports a provider error once, and a render that throws', () => {
    const fn = handlers();
    register((_container, given) => { given['error-callback']('600010'); given['error-callback']('600010'); return 'widget-1'; });
    render(<TurnstileWidget siteKey="site" {...fn} />).unmount();
    expect(fn.onError).toHaveBeenCalledTimes(1);
    expect(fn.onError).toHaveBeenCalledWith('600010');

    const failing = handlers();
    register(() => { throw new Error('render failed'); });
    render(<TurnstileWidget siteKey="site" {...failing} />);
    expect(failing.onError).toHaveBeenCalledWith('render-failed');
    expect(failing.onExpire).toHaveBeenCalledTimes(1);
  });

  it('lets a retry load the script again after a failed load removed it', async () => {
    const fn = handlers();
    const first = render(<TurnstileWidget siteKey="site" scriptRetryKey={0} {...fn} />);
    act(() => { scripts()[0]!.dispatchEvent(new Event('error')); });
    first.unmount();
    expect(scripts()).toHaveLength(0);

    let options: RenderOptions | undefined;
    render(<TurnstileWidget siteKey="site" scriptRetryKey={1} {...fn} />);
    expect(scripts()).toHaveLength(1);
    register((_container, given) => { options = given; return 'widget-2'; });
    await elapse(150);
    act(() => options!.callback('token-2'));
    expect(fn.onVerify).toHaveBeenCalledWith('token-2');
  });

  it('does nothing without a site key', async () => {
    const fn = handlers();
    render(<TurnstileWidget siteKey="" {...fn} />);
    await elapse(10_000);
    expect(scripts()).toHaveLength(0);
    expect(fn.onError).not.toHaveBeenCalled();
  });
});
