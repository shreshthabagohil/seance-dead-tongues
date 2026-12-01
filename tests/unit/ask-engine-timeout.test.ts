/**
 * ask.ts — an engine (re)load that never settles must not freeze the question.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import type { Note } from '../../src/types';

const { getEngine } = vi.hoisted(() => ({ getEngine: vi.fn() }));

vi.mock('../../src/llm/engine', () => ({
  getEngine: (...a: unknown[]) => getEngine(...a),
  resetEngine: vi.fn(),
}));

const notes: Note[] = JSON.parse(readFileSync('public/data/notes.json', 'utf-8'));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ask – engine load that never settles', () => {
  it('answers from the notes after 120 s and leaves no timer behind', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getEngine.mockReturnValue(new Promise(() => {})); // load stalls forever
    const { initPipeline, ask } = await import('../../src/brain/ask');
    initPipeline(notes);

    const p = ask('what does the SIZE function return');
    await vi.advanceTimersByTimeAsync(120_000);
    const r = await p;

    expect(r.message.content).toContain('The SIZE(s) function returns the length of string s');
    expect(warn.mock.calls.join('\n')).toMatch(/model engine unavailable.*engine load still running after 120000 ms/s);
    expect(vi.getTimerCount()).toBe(0);
  });
});
