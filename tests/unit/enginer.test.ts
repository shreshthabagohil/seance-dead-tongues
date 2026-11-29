/**
 * engine.ts getEngine() — WebLLM and Worker are faked; this checks the
 * window-size override, the single shared load, and failure recovery.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { create, workers } = vi.hoisted(() => ({
  create: vi.fn(),
  workers: [] as Array<{ terminated: boolean; fire: (type: string, ev: unknown) => void }>,
}));

vi.mock('@mlc-ai/web-llm', () => ({
  CreateWebWorkerMLCEngine: (...args: unknown[]) => create(...args),
}));

class FakeWorker {
  terminated = false;
  private handlers: Record<string, Array<(ev: unknown) => void>> = {};
  constructor() { workers.push(this); }
  addEventListener(type: string, fn: (ev: unknown) => void) { (this.handlers[type] ??= []).push(fn); }
  terminate() { this.terminated = true; }
  fire(type: string, ev: unknown) { this.handlers[type]?.forEach((fn) => fn(ev)); }
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('Worker', FakeWorker);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  create.mockReset();
  workers.length = 0;
});

describe('getEngine', () => {
  it('sets sliding_window_size -1 so WebLLM does not throw WindowSizeConfigurationError', async () => {
    create.mockResolvedValue({ id: 'engine' });
    const { getEngine, MODEL_ID } = await import('../../src/llm/engine');
    await getEngine(() => {});
    const [, modelId, , chatOpts] = create.mock.calls[0];
    expect(modelId).toBe(MODEL_ID);
    expect(chatOpts).toEqual({ context_window_size: 4096, sliding_window_size: -1 });
  });

  it('two quick calls share one worker and one load', async () => {
    create.mockResolvedValue({ id: 'engine' });
    const { getEngine } = await import('../../src/llm/engine');
    const [a, b] = await Promise.all([getEngine(() => {}), getEngine(() => {})]);
    expect(a).toBe(b);
    expect(create).toHaveBeenCalledTimes(1);
    expect(workers).toHaveLength(1);
  });

  it('rejects, stops the worker and allows a retry when the load fails', async () => {
    create.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ id: 'engine' });
    const { getEngine } = await import('../../src/llm/engine');
    await expect(getEngine(() => {})).rejects.toThrow('boom');
    expect(workers[0].terminated).toBe(true);
    await expect(getEngine(() => {})).resolves.toEqual({ id: 'engine' });
    expect(workers).toHaveLength(2);
  });

  it('rejects instead of hanging when the worker script fails to start', async () => {
    create.mockReturnValue(new Promise(() => {})); // WebLLM waits forever
    const { getEngine } = await import('../../src/llm/engine');
    const p = getEngine(() => {});
    workers[0].fire('error', { message: 'Failed to load module script' });
    await expect(p).rejects.toThrow('LLM worker failed: Failed to load module script');
    expect(workers[0].terminated).toBe(true);
  });

  it('resetEngine() stops the worker so the next call starts a new one', async () => {
    create.mockResolvedValue({ id: 'engine' });
    const { getEngine, resetEngine } = await import('../../src/llm/engine');
    await getEngine(() => {});
    resetEngine();
    expect(workers[0].terminated).toBe(true);
    await getEngine(() => {});
    expect(workers).toHaveLength(2);
  });
});
