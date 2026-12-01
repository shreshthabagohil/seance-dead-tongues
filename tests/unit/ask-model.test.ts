/**
 * ask.ts — the model path (PASS route). The engine is faked, so this checks
 * verification, the retry rules, the watchdog, logging and engine reset.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import type { Note } from '../../src/types';

const { getEngine, resetEngine, create, interruptGenerate } = vi.hoisted(() => ({
  getEngine: vi.fn(),
  resetEngine: vi.fn(),
  create: vi.fn(),
  interruptGenerate: vi.fn(),
}));

vi.mock('../../src/llm/engine', () => ({
  getEngine: (...a: unknown[]) => getEngine(...a),
  resetEngine: () => resetEngine(),
}));

const notes: Note[] = JSON.parse(readFileSync('public/data/notes.json', 'utf-8'));
const Q = 'what does the SIZE function return'; // routes BM25_PASS to N2

const GOOD = 'The spirit recalls: The SIZE(s) function returns the length of string s as an integer.';
const BAD = 'The spirit recalls: Python handles strings better than the old tongue ever could.';
const reply = (content: string) => ({ choices: [{ message: { content } }] });

async function load() {
  vi.resetModules();
  const m = await import('../../src/brain/ask');
  m.initPipeline(notes);
  return m;
}

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  create.mockReset();
  getEngine.mockReset();
  resetEngine.mockReset();
  interruptGenerate.mockReset().mockResolvedValue(undefined);
  getEngine.mockResolvedValue({ chat: { completions: { create } }, interruptGenerate });
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ask – model path', () => {
  it('returns the verified model answer and leaves no timer behind', async () => {
    vi.useFakeTimers();
    create.mockResolvedValue(reply(`  ${GOOD}  `));
    const { ask } = await load();
    const r = await ask(Q);
    expect(r.message.content).toBe(GOOD);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].temperature).toBe(0.3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retries once at 0.15 when the verifier rejects, and logs the reason', async () => {
    create.mockResolvedValueOnce(reply(BAD)).mockResolvedValueOnce(reply(GOOD));
    const { ask } = await load();
    const r = await ask(Q);
    expect(r.message.content).toBe(GOOD);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0].temperature).toBe(0.15);
    expect(warn.mock.calls.join('\n')).toMatch(/verifier rejected the output \(novel proper noun: "Python"\)/);
  });

  it('falls back to the note text when both attempts are rejected', async () => {
    create.mockResolvedValue(reply(BAD));
    const { ask } = await load();
    const r = await ask(Q);
    expect(create).toHaveBeenCalledTimes(2);
    expect(r.message.content).toContain('The SIZE(s) function returns the length of string s');
    expect(r.message.content).not.toContain('Python');
    expect(resetEngine).not.toHaveBeenCalled(); // a rejection is not an engine failure
  });

  it('on a timeout: interrupts, does not retry, falls back, and clears every timer', async () => {
    vi.useFakeTimers();
    create.mockImplementation(() => new Promise(() => {})); // never answers
    const { ask } = await load();
    const p = ask(Q);
    await vi.advanceTimersByTimeAsync(25_000);
    const r = await p;
    expect(create).toHaveBeenCalledTimes(1);
    expect(interruptGenerate).toHaveBeenCalledTimes(1);
    expect(r.message.content).toContain('The SIZE(s) function returns the length of string s');
    expect(warn.mock.calls.join('\n')).toMatch(/timed out after 25000 ms/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('two thrown errors reset the engine once, log them, and fall back', async () => {
    create.mockRejectedValue(new Error('device lost'));
    const { ask } = await load();
    const r = await ask(Q);
    expect(create).toHaveBeenCalledTimes(2);
    expect(resetEngine).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(2);
    expect(r.message.content).toContain('The SIZE(s) function returns the length of string s');

    await ask(Q); // within the cooldown: no second reset
    expect(resetEngine).toHaveBeenCalledTimes(1);
  });

  it('one error followed by a good answer does not reset the engine', async () => {
    create.mockRejectedValueOnce(new Error('transient')).mockResolvedValueOnce(reply(GOOD));
    const { ask } = await load();
    const r = await ask(Q);
    expect(r.message.content).toBe(GOOD);
    expect(resetEngine).not.toHaveBeenCalled();
  });

  it('answers from the notes and logs when the engine cannot load', async () => {
    getEngine.mockRejectedValue(new Error('no gpu'));
    const { ask } = await load();
    const r = await ask(Q);
    expect(create).not.toHaveBeenCalled();
    expect(r.message.content).toContain('The SIZE(s) function returns the length of string s');
    expect(warn.mock.calls.join('\n')).toMatch(/model engine unavailable/);
  });
});
